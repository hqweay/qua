/**
 * 终端 CLI（bin/qua.mjs）验收：只打本机 /mcp，走既有 Bearer/Host/作用域门禁；
 * list/call 输出与退出码、token 不泄露、stdio bridge 转发/初始化/错误。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApiServer } from '../electron/api-server.ts'
import { MachineGateway, type MachineResolveInput } from '../electron/machine-gateway.ts'

const LIB = 'a'.repeat(32)
const OTHER = 'b'.repeat(32)

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const BIN = join(ROOT, 'bin', 'qua.mjs')
const TOKEN = 'test-token-0123456789abcdef0123456789abcdef'
const READ_TOKEN = 'read-token-0123456789abcdef0123456789abcdef'

interface ForwardEnv {
  command?: string
  args?: Record<string, unknown>
  clientId?: string
}

interface CliResult {
  code: number
  stdout: string
  stderr: string
}

function baseEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.QUA_API_TOKEN
  delete env.QUA_MCP_URL
  delete env.QUA_USER_DATA_DIR
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  return env
}

function runCli(
  args: readonly string[],
  opts: { env?: NodeJS.ProcessEnv; input?: string } = {},
): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: ROOT,
      env: opts.env ?? baseEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', reject)
    child.on('close', (code) => {
      resolve({ code: code ?? -1, stdout, stderr })
    })
    if (opts.input !== undefined) child.stdin.end(opts.input)
    else child.stdin.end()
  })
}

async function withServer(
  fn: (ctx: {
    endpoint: string
    envelopes: ForwardEnv[]
    reads: number
    targets: string[]
    resolveInputs: MachineResolveInput[]
  }) => Promise<void>,
  opts: { mcpTokens?: Record<string, 'read' | 'write'> } = {},
): Promise<void> {
  const envelopes: ForwardEnv[] = []
  const targets: string[] = []
  const resolveInputs: MachineResolveInput[] = []
  let reads = 0
  const machine = new MachineGateway({
    registry: () => ({
      libraries: [
        { id: LIB, dir: `/libs/${LIB}`, name: 'A' },
        { id: OTHER, dir: `/libs/${OTHER}`, name: 'B' },
      ],
      lastOpenedId: LIB,
    }),
    hosts: {
      forwardApi: async (libraryId, envelope) => {
        targets.push(libraryId)
        const env = envelope as ForwardEnv
        envelopes.push(env)
        const args = env.args ?? {}
        if (args.mode === 'fail') return { ok: false, error: { code: 'not-found', message: 'missing block' } }
        reads += 1
        return { ok: true, result: { exists: true, total: 1, matches: [{ id: 'b1' }], saw: args } }
      },
      forwardAssetPut: async () => null,
    },
  })
  const observedResolve = machine.resolve.bind(machine)
  machine.resolve = (input) => {
    resolveInputs.push(input)
    return observedResolve(input)
  }
  const server = createApiServer({
    machine,
    token: () => TOKEN,
    audit: () => {},
    ...(opts.mcpTokens
      ? {
          mcpToken: (token: string) => {
            const scope = opts.mcpTokens?.[token]
            return scope === undefined ? null : { scope }
          },
        }
      : {}),
  })
  const port = await server.listen(0)
  try {
    await fn({ endpoint: `http://127.0.0.1:${port}/mcp`, envelopes, reads, targets, resolveInputs })
  } finally {
    await server.close()
  }
}

function tempUserData(token?: string): { dir: string; dispose: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'qua-mcp-cli-'))
  if (token !== undefined) writeFileSync(join(dir, 'qua-api.json'), JSON.stringify({ token }))
  return { dir, dispose: () => rmSync(dir, { recursive: true, force: true }) }
}

test('list：读取 qua-api.json token，输出工具表；--json 输出完整结果；token 不泄露', async () => {
  await withServer(async ({ endpoint, envelopes, reads }) => {
    const temp = tempUserData(TOKEN)
    try {
      const env = baseEnv({ QUA_MCP_URL: endpoint })
      const human = await runCli(['mcp', 'list', `--user-data-dir=${temp.dir}`], { env })
      assert.equal(human.code, 0, human.stderr)
      assert.equal(human.stderr, '')
      assert.match(human.stdout, /^qua_find_blocks\t/m)
      assert.ok(human.stdout.includes('qua_update_block'))
      assert.equal(human.stdout.includes(TOKEN), false, 'stdout 不得包含 token')
      assert.equal(human.stderr.includes(TOKEN), false, 'stderr 不得包含 token')

      const json = await runCli(['mcp', 'list', '--json', `--user-data-dir=${temp.dir}`], { env })
      assert.equal(json.code, 0, json.stderr)
      const parsed = JSON.parse(json.stdout) as { tools: { name: string }[] }
      assert.ok(parsed.tools.some((tool) => tool.name === 'qua_find_blocks'))
      assert.ok(parsed.tools.length >= 16)
      assert.equal(reads, 0, 'list 不触发 tools/call forward')
      assert.equal(envelopes.length, 0)
    } finally {
      temp.dispose()
    }
  })
})

test('call：JSON 参数与 stdin(-) 走既有 /mcp，结果单行 JSON、stdout 不含 token', async () => {
  await withServer(async ({ endpoint, envelopes }) => {
    const env = baseEnv({ QUA_MCP_URL: endpoint, QUA_API_TOKEN: TOKEN })
    const direct = await runCli(['mcp', 'call', 'qua_find_blocks', '{"text":"hi"}'], { env })
    assert.equal(direct.code, 0, direct.stderr)
    assert.equal(direct.stderr, '')
    assert.equal(direct.stdout.trim().split('\n').length, 1)
    const directBody = JSON.parse(direct.stdout) as {
      isError: boolean
      content: unknown[]
      structuredContent: { ok: boolean; saw: { text: string } }
    }
    assert.equal(directBody.isError, false)
    assert.deepEqual(directBody.content, [], '与 structuredContent 重复的文本块被去掉')
    assert.equal(directBody.structuredContent.ok, true)
    assert.equal(directBody.structuredContent.saw.text, 'hi')
    assert.equal(direct.stdout.includes(TOKEN), false)
    assert.equal(direct.stderr.includes(TOKEN), false)
    assert.equal(envelopes.length, 1)
    assert.equal(envelopes[0]!.command, 'core.api/find-blocks')
    assert.deepEqual(envelopes[0]!.args, { text: 'hi' })

    const piped = await runCli(['mcp', 'call', 'qua_find_blocks', '-'], {
      env,
      input: '{"text":"from-stdin"}\n',
    })
    assert.equal(piped.code, 0, piped.stderr)
    const pipedBody = JSON.parse(piped.stdout) as { structuredContent: { saw: { text: string } } }
    assert.equal(pipedBody.structuredContent.saw.text, 'from-stdin')
    assert.equal(envelopes.length, 2)
  })
})

test('错误：参数错/非本机端点/缺 token 退出 2，鉴权失败与工具错误退出 1 且 stderr 清晰', async () => {
  await withServer(async ({ endpoint, envelopes }) => {
    const validEnv = baseEnv({ QUA_MCP_URL: endpoint, QUA_API_TOKEN: TOKEN })

    const badJson = await runCli(['mcp', 'call', 'qua_find_blocks', '{bad'], { env: validEnv })
    assert.equal(badJson.code, 2)
    assert.equal(badJson.stdout, '')
    assert.match(badJson.stderr, /valid JSON/)

    const notObject = await runCli(['mcp', 'call', 'qua_find_blocks', '[]'], { env: validEnv })
    assert.equal(notObject.code, 2)
    assert.equal(notObject.stdout, '')
    assert.match(notObject.stderr, /JSON object/)

    const missingArg = await runCli(['mcp', 'call', 'qua_find_blocks'], { env: validEnv })
    assert.equal(missingArg.code, 2)
    assert.equal(missingArg.stdout, '')
    assert.match(missingArg.stderr, /requires <tool>/)

    const remote = await runCli(['mcp', 'list'], {
      env: baseEnv({ QUA_MCP_URL: 'http://example.com/mcp', QUA_API_TOKEN: TOKEN }),
    })
    assert.equal(remote.code, 2)
    assert.equal(remote.stdout, '')
    assert.match(remote.stderr, /loopback/)

    const empty = tempUserData()
    try {
      const noToken = await runCli(['mcp', 'list', `--user-data-dir=${empty.dir}`], {
        env: baseEnv({ QUA_MCP_URL: endpoint }),
      })
      assert.equal(noToken.code, 2)
      assert.equal(noToken.stdout, '')
      assert.match(noToken.stderr, /token not found/)
      assert.equal(existsSync(join(empty.dir, 'qua-api.json')), false, 'CLI 不得生成 token 文件')
    } finally {
      empty.dispose()
    }

    const wrongToken = 'wrong-token-0123456789abcdef0123456789abcdef'
    const unauthorized = await runCli(['mcp', 'list'], {
      env: baseEnv({ QUA_MCP_URL: endpoint, QUA_API_TOKEN: wrongToken }),
    })
    assert.equal(unauthorized.code, 1)
    assert.equal(unauthorized.stdout, '')
    assert.match(unauthorized.stderr, /unauthorized \(HTTP 401\)/)
    assert.equal(unauthorized.stderr.includes(wrongToken), false)

    const toolError = await runCli(['mcp', 'call', 'qua_find_blocks', '{"mode":"fail"}'], { env: validEnv })
    assert.equal(toolError.code, 1)
    const body = JSON.parse(toolError.stdout) as { isError: boolean; structuredContent: { error: { code: string } } }
    assert.equal(body.isError, true)
    assert.equal(body.structuredContent.error.code, 'not-found')
    assert.match(toolError.stderr, /not-found/)
    assert.equal(envelopes.length, 1)
  })
})

test('权限沿用原语义：read token 看不到写工具、写调用被拒，不绕过服务端作用域', async () => {
  await withServer(
    async ({ endpoint, envelopes, reads }) => {
      const env = baseEnv({ QUA_MCP_URL: endpoint, QUA_API_TOKEN: READ_TOKEN })
      const list = await runCli(['mcp', 'list'], { env })
      assert.equal(list.code, 0, list.stderr)
      assert.match(list.stdout, /^qua_find_blocks\t/m)
      assert.equal(list.stdout.includes('qua_update_block'), false)

      const write = await runCli(['mcp', 'call', 'qua_update_block', '{"block":{"id":"b1"},"text":"x"}'], { env })
      assert.equal(write.code, 1)
      const body = JSON.parse(write.stdout) as { isError: boolean; structuredContent: { error: { code: string } } }
      assert.equal(body.isError, true)
      assert.equal(body.structuredContent.error.code, 'forbidden')
      assert.match(write.stderr, /forbidden/)
      assert.equal(reads, 0)
      assert.equal(envelopes.length, 0)
    },
    { mcpTokens: { [READ_TOKEN]: 'read' } },
  )
})

test('serve --stdio：转发 initialize/tools/list/tools/call，解析错误回 -32700，stdout 仅 JSON-RPC', async () => {
  await withServer(async ({ endpoint, envelopes }) => {
    const env = baseEnv({ QUA_MCP_URL: endpoint, QUA_API_TOKEN: TOKEN })
    const input = [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent', version: '1' } },
      }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      '{not json',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'qua_find_blocks', arguments: { text: 'bridge' } },
      }),
    ].join('\n') + '\n'
    const result = await runCli(['mcp', 'serve', '--stdio'], { env, input })
    assert.equal(result.code, 0, result.stderr)
    const lines = result.stdout.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
    assert.equal(lines.length, 4)
    for (const line of lines) assert.equal(line.jsonrpc, '2.0')

    const init = lines.find((line) => line.id === 1) as { result: { protocolVersion: string; serverInfo: { name: string } } }
    assert.equal(init.result.protocolVersion, '2025-06-18')
    assert.equal(init.result.serverInfo.name, 'qua')

    const list = lines.find((line) => line.id === 2) as { result: { tools: { name: string }[] } }
    assert.ok(list.result.tools.some((tool) => tool.name === 'qua_find_blocks'))

    const parseError = lines.find((line) => line.id === null) as { error: { code: number } }
    assert.equal(parseError.error.code, -32700)

    const call = lines.find((line) => line.id === 3) as {
      result: { isError: boolean; structuredContent: { saw: { text: string } } }
    }
    assert.equal(call.result.isError, false)
    assert.equal(call.result.structuredContent.saw.text, 'bridge')
    assert.equal(envelopes.length, 1, '只有 tools/call 触发 forward')
    assert.equal(result.stdout.includes(TOKEN), false)
    assert.equal(result.stderr.includes(TOKEN), false)
  })
})

test('serve --stdio：启动配置错退出 2；鉴权/传输失败回 JSON-RPC error、stderr 清晰并退出 1', async () => {
  const missingFlag = await runCli(['mcp', 'serve'], {
    env: baseEnv({ QUA_API_TOKEN: TOKEN }),
  })
  assert.equal(missingFlag.code, 2)
  assert.equal(missingFlag.stdout, '')
  assert.match(missingFlag.stderr, /--stdio/)

  const empty = tempUserData()
  try {
    const noToken = await runCli(['mcp', 'serve', '--stdio', `--user-data-dir=${empty.dir}`], {
      env: baseEnv({ QUA_MCP_URL: 'http://127.0.0.1:31415/mcp' }),
    })
    assert.equal(noToken.code, 2)
    assert.equal(noToken.stdout, '')
    assert.match(noToken.stderr, /token not found/)
  } finally {
    empty.dispose()
  }

  await withServer(async ({ endpoint }) => {
    const wrongToken = 'wrong-serve-token-0123456789abcdef0123456789'
    const env = baseEnv({ QUA_MCP_URL: endpoint, QUA_API_TOKEN: wrongToken })
    const initLine = JSON.stringify({
      jsonrpc: '2.0',
      id: 'init-1',
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent', version: '1' } },
    }) + '\n'
    const result = await runCli(['mcp', 'serve', '--stdio'], { env, input: initLine })
    assert.equal(result.code, 1)
    const lines = result.stdout.trim().split('\n')
    assert.equal(lines.length, 1)
    const response = JSON.parse(lines[0]!) as { id: string; error: { code: number; message: string } }
    assert.equal(response.id, 'init-1')
    assert.equal(response.error.code, -32603)
    assert.match(response.error.message, /unauthorized \(HTTP 401\)/)
    assert.match(result.stderr, /initialize failed: unauthorized \(HTTP 401\)/)
    assert.equal(result.stdout.includes(wrongToken), false)
    assert.equal(result.stderr.includes(wrongToken), false)
  })
})

test('--library 与 QUA_MCP_URL ?library= 映射同一字段；冲突/未知 query/非法库明确失败', async () => {
  await withServer(async ({ endpoint, targets, resolveInputs }) => {
    const temp = tempUserData(TOKEN)
    try {
      const env = baseEnv({ QUA_MCP_URL: endpoint, QUA_API_TOKEN: TOKEN })
      const list = await runCli(['mcp', 'list', '--library', OTHER, `--user-data-dir=${temp.dir}`], { env })
      assert.equal(list.code, 0, list.stderr)
      assert.deepEqual(resolveInputs.at(-1), { library: OTHER })

      const call = await runCli(
        ['mcp', 'call', 'qua_find_blocks', '{"kind":"page"}', '--library', OTHER, `--user-data-dir=${temp.dir}`],
        { env },
      )
      assert.equal(call.code, 0, call.stderr)
      assert.equal(targets.at(-1), OTHER)

      const eqForm = await runCli(['mcp', 'list', `--library=${LIB}`, `--user-data-dir=${temp.dir}`], { env })
      assert.equal(eqForm.code, 0, eqForm.stderr)
      assert.deepEqual(resolveInputs.at(-1), { library: LIB })

      const envWithLib = baseEnv({ QUA_MCP_URL: `${endpoint}?library=${OTHER}`, QUA_API_TOKEN: TOKEN })
      const fromUrl = await runCli(['mcp', 'list', `--user-data-dir=${temp.dir}`], { env: envWithLib })
      assert.equal(fromUrl.code, 0, fromUrl.stderr)
      assert.deepEqual(resolveInputs.at(-1), { library: OTHER })

      const conflict = await runCli(['mcp', 'list', '--library', LIB, `--user-data-dir=${temp.dir}`], { env: envWithLib })
      assert.equal(conflict.code, 2)
      assert.match(conflict.stderr, /conflicts with QUA_MCP_URL/)

      const unknown = await runCli(['mcp', 'list'], {
        env: baseEnv({ QUA_MCP_URL: `${endpoint}?foo=1`, QUA_API_TOKEN: TOKEN }),
      })
      assert.equal(unknown.code, 2)
      assert.match(unknown.stderr, /unknown query parameter/)

      const bad = await runCli(['mcp', 'list', '--library', 'bad', `--user-data-dir=${temp.dir}`], { env })
      assert.equal(bad.code, 1)
      assert.match(bad.stderr, /no-library/)

      const missingValue = await runCli(['mcp', 'list', '--library'], { env })
      assert.equal(missingValue.code, 2)
      assert.match(missingValue.stderr, /--library requires <id>/)

      const initLine = JSON.stringify({
        jsonrpc: '2.0',
        id: 'init-lib',
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent', version: '1' } },
      }) + '\n'
      const serve = await runCli(
        ['mcp', 'serve', '--stdio', '--library', OTHER, `--user-data-dir=${temp.dir}`],
        { env, input: initLine },
      )
      assert.equal(serve.code, 0, serve.stderr)
      assert.deepEqual(resolveInputs.at(-1), { library: OTHER })
    } finally {
      temp.dispose()
    }
  })
})
