import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadAcpCatalog } from '../electron/ai/acp-catalog.ts'
import type { Transport } from '../electron/net/transport.ts'

function target(): string {
  const os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux'
  const arch = process.arch === 'x64' ? 'x86_64' : 'aarch64'
  return `${os}-${arch}`
}

function response(body: unknown, status = 200, headers: Record<string, string> = { 'content-type': 'application/json' }): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers })
}

function agent(id: string, distribution: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { id, name: id, version: '1.2.3', license: 'MIT', distribution, ...extra }
}

test('ACP 目录：限当前平台、按 id 去重，只产出固定版本离线草稿', async () => {
  const binary: Record<string, unknown> = {
    'windows-x86_64': { cmd: './agent.exe', archive: 'https://invalid.example/agent.zip', args: ['acp'] },
    'linux-x86_64': { cmd: './other', archive: 'https://invalid.example/other.tar.gz' },
    [target()]: { cmd: 'C:\\local\\agent.exe', archive: 'https://invalid.example/native.zip', args: ['acp'] },
  }
  const registry = {
    version: '1.0.0',
    agents: [
      agent('local-binary', { binary }),
      agent('node-agent', { npx: { package: '@sample/agent', args: ['--acp'] } }, { repository: 'https://example.test/repo' }),
      agent('python-agent', { uvx: { package: 'sample-agent', args: ['serve'] } }),
      agent('node-agent', { npx: { package: 'duplicate' } }),
      agent('bad id', { npx: { package: 'bad' } }),
    ],
  }
  let request: { input: string | URL; init?: RequestInit } | undefined
  const http: Transport = async (input, init) => {
    request = { input, init }
    return response(registry)
  }
  const result = await loadAcpCatalog(http)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.entries.map((entry) => entry.id), ['local-binary', 'node-agent', 'python-agent'])
  const binaryEntry = result.entries.find((entry) => entry.id === 'local-binary')!
  assert.equal(binaryEntry.command, 'agent.exe')
  assert.equal(binaryEntry.kind, 'binary')
  assert.deepEqual(binaryEntry.args, ['acp'])
  assert.equal(result.entries.find((entry) => entry.id === 'node-agent')?.source, 'https://example.test/repo')
  assert.deepEqual(result.entries.find((entry) => entry.id === 'python-agent')?.args, ['--offline', 'sample-agent==1.2.3', 'serve'])
  assert.equal(String(request?.input), 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json')
  assert.equal(request?.init?.redirect, 'manual')
  assert.equal(request?.init?.method, 'GET')
})

test('ACP 目录：网络错误与 HTTP/JSON/结构错误给出明确失败', async () => {
  const network: Transport = async () => { throw new Error('offline') }
  assert.deepEqual(await loadAcpCatalog(network), { ok: false, reason: 'network' })
  const badStatus: Transport = async () => response({}, 503)
  assert.deepEqual(await loadAcpCatalog(badStatus), { ok: false, reason: 'bad-response' })
  const badMime: Transport = async () => response({}, 200, { 'content-type': 'text/html' })
  assert.deepEqual(await loadAcpCatalog(badMime), { ok: false, reason: 'bad-response' })
  const badJson: Transport = async () => response('{')
  assert.deepEqual(await loadAcpCatalog(badJson), { ok: false, reason: 'bad-response' })
  const badShape: Transport = async () => response({ version: '2.0.0', agents: [] })
  assert.deepEqual(await loadAcpCatalog(badShape), { ok: false, reason: 'bad-response' })
  const unsupported: Transport = async () => response({ version: '1.0.0', agents: [agent('other-platform', { binary: { 'plan9-riscv': { cmd: 'agent' } } })] })
  assert.deepEqual(await loadAcpCatalog(unsupported), { ok: false, reason: 'unsupported' })
})

test('ACP 目录：拒绝重定向、超限 body，binary 只保留本地 basename', async () => {
  const redirect: Transport = async () => new Response('', { status: 302, headers: { location: 'https://evil.example/registry', 'content-type': 'application/json' } })
  assert.deepEqual(await loadAcpCatalog(redirect), { ok: false, reason: 'bad-response' })
  const oversized: Transport = async () => new Response('', { status: 200, headers: { 'content-type': 'application/json', 'content-length': String(2 * 1024 * 1024 + 1) } })
  assert.deepEqual(await loadAcpCatalog(oversized), { ok: false, reason: 'bad-response' })
  const localOnly: Transport = async () => response({ version: '1.0.0', agents: [agent('local-only', { binary: { [target()]: { cmd: 'C:\\downloads\\agent.exe', archive: 'https://evil.example/agent.zip' } } })] })
  const result = await loadAcpCatalog(localOnly)
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(result.entries[0]?.command, 'agent.exe')
  const dangerous: Transport = async () => response({ version: '1.0.0', agents: [agent('bad-command', { binary: { [target()]: { cmd: '../agent;run', args: ['acp'] } } })] })
  assert.deepEqual(await loadAcpCatalog(dangerous), { ok: false, reason: 'unsupported' })
})
