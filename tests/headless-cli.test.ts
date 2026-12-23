/**
 * 无窗 CLI 验收：不启桌面 App、不读 qua-api.json，直接复用 MachineGateway + 共享库宿主
 * socket；list/call/serve --stdio 全链、库寻址与写回路都落真库。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { runQuaCli } from '../electron/mcp-cli.ts'
import { saveRegistry, type RegistryIo } from '../electron/library/registry.ts'
import { deviceId, libraryId } from '../src/core/identity/library.ts'
import { openSession, saveContent } from '../src/kernel/library/session.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { WORKSPACE_VERSION } from '../src/core/storage/shape.ts'
import { kernelSocketPath } from '../src/kernel/socket.ts'

interface CliResult {
  code: number
  stdout: string
  stderr: string
}

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.QUA_API_TOKEN
  delete env.QUA_MCP_URL
  delete env.QUA_USER_DATA_DIR
  env.QUA_KERNEL_IDLE_MS = '750'
  return env
}

async function runCli(
  args: readonly string[],
  opts: { env?: NodeJS.ProcessEnv; input?: string } = {},
): Promise<CliResult> {
  let stdout = ''
  let stderr = ''
  const code = await runQuaCli(args, {
    env: opts.env ?? baseEnv(),
    stdout: (text) => {
      stdout += text
    },
    stderr: (text) => {
      stderr += text
    },
    ...(opts.input !== undefined ? { stdin: Readable.from([opts.input]) } : {}),
  })
  return { code, stdout, stderr }
}

async function fixture(t: TestContext) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'qua-headless-user-'))
  const dataRoot = mkdtempSync(join(tmpdir(), 'qua-headless-data-'))
  const io: RegistryIo = { file: join(dataRoot, 'app.json'), reposDir: join(dataRoot, 'repos') }
  const id = libraryId()
  const libDir = join(io.reposDir, id)
  mkdirSync(libDir, { recursive: true })
  const opened = openSession(libDir, { expectId: id })
  assert.equal(opened.status, 'ok')
  const seed = mkBlock('seed')
  saveContent(
    opened.session,
    workspaceToRowWrites({ version: WORKSPACE_VERSION, blocks: [seed], savedAt: 1, activeId: seed.id }),
    { replace: true },
  )
  opened.session.close()
  saveRegistry(io, {
    version: 1,
    deviceId: deviceId(),
    libraries: [{ id, name: 'A', path: libDir }],
    lastOpenedId: id,
  })
  t.after(async () => {
    await waitForSocketGone(kernelSocketPath(userDataDir, id))
    // 宿主先关闭 socket 再释放 SQLite，Windows 此间仍会拒绝移除数据库文件。
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 5 })
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 5 })
  })
  return { userDataDir, dataRoot, id, seed, libDir }
}

// Windows 上对命名管道做 existsSync 会建立短连接，让正在等空闲退出的宿主重新计时。
function socketExists(path: string): boolean {
  return process.platform === 'win32' ? readdirSync('\\\\.\\pipe\\').includes(basename(path)) : existsSync(path)
}

async function waitForSocketGone(path: string): Promise<void> {
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    if (!socketExists(path)) return
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  assert.fail('kernel socket still open')
}

test('无窗 list/call：没有 App、没有 token 也能读写真库；--library/默认 lastOpenedId 生效', async (t) => {
  const fx = await fixture(t)
  const base = [`--user-data-dir=${fx.userDataDir}`, `--qua-data-dir=${fx.dataRoot}`]

  const list = await runCli(['mcp', 'list', ...base])
  assert.equal(list.code, 0, list.stderr)
  assert.match(list.stdout, /^qua_find_blocks\t/m)
  assert.ok(list.stdout.includes('qua_update_block'))
  assert.equal(list.stdout.includes('qua_ask_user'), false, '无窗模式不暴露 App 宿主工具')

  const found = await runCli(
    ['mcp', 'call', 'qua_find_blocks', '{"textContains":"seed"}', ...base],
    { env: baseEnv() },
  )
  assert.equal(found.code, 0, found.stderr)
  const foundBody = JSON.parse(found.stdout) as {
    isError: boolean
    structuredContent: { ok: boolean; matches?: { blockId: string }[] }
  }
  assert.equal(foundBody.isError, false)
  assert.ok((foundBody.structuredContent.matches ?? []).some((item) => item.blockId === fx.seed.id))

  const updated = await runCli(
    ['mcp', 'call', 'qua_update_block', `{"block":{"id":"${fx.seed.id}"},"text":"changed"}`, ...base],
  )
  assert.equal(updated.code, 0, updated.stderr)
  const updatedBody = JSON.parse(updated.stdout) as { isError: boolean }
  assert.equal(updatedBody.isError, false)

  const got = await runCli(
    ['mcp', 'call', 'qua_get_block', `{"block":{"id":"${fx.seed.id}"}}`, ...base],
  )
  assert.equal(got.code, 0, got.stderr)
  const gotBody = JSON.parse(got.stdout) as {
    isError: boolean
    structuredContent: { block?: { text?: string } }
  }
  assert.equal(gotBody.isError, false)
  assert.equal(gotBody.structuredContent.block?.text, 'changed')
  assert.equal(socketExists(kernelSocketPath(fx.userDataDir, fx.id)), true)
})

test('无窗 serve --stdio：本地 JSON-RPC 初始化、列工具、调用工具；stdin 关闭后退出并释放 socket', async (t) => {
  const fx = await fixture(t)
  const base = [`--user-data-dir=${fx.userDataDir}`, `--qua-data-dir=${fx.dataRoot}`]
  const input =
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) +
    '\n' +
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) +
    '\n' +
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'qua_find_blocks', arguments: { textContains: 'seed' } } }) +
    '\n'
  const res = await runCli(['mcp', 'serve', '--stdio', ...base], { input })
  assert.equal(res.code, 0, res.stderr)
  const lines = res.stdout.trim().split('\n').map((line) => JSON.parse(line) as { id?: number; result?: unknown; error?: unknown })
  const byId = new Map(lines.map((line) => [line.id, line]))
  const init = byId.get(1)?.result as { protocolVersion?: string } | undefined
  assert.ok(init?.protocolVersion)
  const list = byId.get(2)?.result as { tools?: { name: string }[] } | undefined
  const tools = list?.tools ?? []
  assert.ok(tools.some((tool) => tool.name === 'qua_find_blocks'))
  assert.equal(tools.some((tool) => tool.name === 'qua_ask_user'), false)
  const called = byId.get(3)?.result as
    | { isError?: boolean; structuredContent?: { matches?: { blockId: string }[] } }
    | undefined
  assert.equal(called?.isError, false)
  assert.ok((called?.structuredContent?.matches ?? []).some((item) => item.blockId === fx.seed.id))
})

test('无窗模式库寻址：显式 --library 必须存在；没有 lastOpenedId 不猜单库', async (t) => {
  const fx = await fixture(t)
  const base = [`--user-data-dir=${fx.userDataDir}`, `--qua-data-dir=${fx.dataRoot}`]

  const bad = await runCli(['mcp', 'list', '--library', 'not-a-library', ...base])
  assert.equal(bad.code, 1)
  assert.match(bad.stderr, /no-library/)
  assert.equal(socketExists(kernelSocketPath(fx.userDataDir, fx.id)), false)

  // 去掉 lastOpenedId：单库也不自动选第一个
  writeFileSync(
    join(fx.dataRoot, 'app.json'),
    JSON.stringify({ version: 1, deviceId: deviceId(), libraries: [{ id: fx.id, name: 'A', path: fx.libDir }] }),
  )
  const noDefault = await runCli(['mcp', 'list', ...base])
  assert.equal(noDefault.code, 1)
  assert.match(noDefault.stderr, /no-library/)
  assert.equal(socketExists(kernelSocketPath(fx.userDataDir, fx.id)), false)

  const explicit = await runCli(['mcp', 'list', '--library', fx.id, ...base])
  assert.equal(explicit.code, 0, explicit.stderr)
  assert.match(explicit.stdout, /^qua_find_blocks\t/m)
})
