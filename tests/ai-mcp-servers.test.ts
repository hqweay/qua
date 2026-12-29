/**
 * 外部 MCP 配置的校验/清洗、安全作用域，以及注入四家 CLI 时与原 Qua MCP 共存、
 * token/header 只进 env（不进 argv 或临时文件原文）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EXTERNAL_MCP_MAX_HEADERS,
  externalMcpForScope,
  externalMcpTokenAction,
  externalMcpSlug,
  normalizeExternalMcpServersPrefs,
  parseExternalMcpUrl,
  sameExternalMcpServer,
  toAgentExternalMcpServers,
  validateExternalMcpServer,
  type ExternalMcpServer,
} from '../src/core/ai/mcp-servers.ts'
import { agentChatArgs } from '../src/core/ai/agents.ts'
import { normalizeAiPrefs } from '../src/core/ai/config.ts'

const ID_A = '0192a0b1c2d3e4f50617283940a5b701'
const ID_B = '0192a0b1c2d3e4f50617283940a5b702'
const URL_A = 'https://mcp.example.test/mcp'

test('MCP 凭据仅在同源保存时沿用，跨站必须明确移除或重新填写', () => {
  const saved = server({ auth: 'bearer' })
  const action = (url: string, token = '', remove = false) => externalMcpTokenAction(saved, url, token, remove)
  assert.equal(action('https://MCP.example.test:443/new-path'), 'keep')
  for (const url of ['http://mcp.example.test/mcp', 'https://mcp.example.test:8443/mcp', 'https://other.example.test/mcp']) {
    assert.equal(action(url), 'different-origin')
    assert.equal(action(url, '', true), 'clear')
    assert.equal(action(url, 'new-value'), 'set')
  }
  assert.equal(action(URL_A, 'bad value'), 'invalid')
  assert.equal(action(URL_A, 'x'.repeat(4097)), 'invalid')
  assert.equal(externalMcpTokenAction(null, URL_A, '', false), 'none')
  assert.equal(externalMcpTokenAction(null, URL_A, 'new-value', false), 'set')
})

const server = (over: Partial<ExternalMcpServer> = {}): ExternalMcpServer => ({
  id: ID_A,
  name: 'My Tool',
  transport: 'http',
  url: URL_A,
  ...over,
})

test('外部 MCP 配置变化判据覆盖启停、地址、协议、令牌状态与高级请求头', () => {
  const saved = server({ headers: [{ name: 'X-Workspace', value: 'notes' }] })
  assert.equal(sameExternalMcpServer(saved, { ...saved, headers: [...saved.headers!] }), true)
  assert.equal(sameExternalMcpServer(saved, { ...saved, enabled: false }), false)
  assert.equal(sameExternalMcpServer(saved, { ...saved, url: 'https://other.example.test/mcp' }), false)
  assert.equal(sameExternalMcpServer(saved, { ...saved, transport: 'sse' }), false)
  assert.equal(sameExternalMcpServer(saved, { ...saved, auth: 'bearer' }), false)
  assert.equal(sameExternalMcpServer(saved, { ...saved, headers: [{ name: 'X-Workspace', value: 'other' }] }), false)
})

test('外部 MCP 校验：URL 只收 http(s) 且无 userinfo/query/#/空白；名称必填且不重名；保留头禁用', () => {
  assert.ok(parseExternalMcpUrl('https://mcp.example.test/mcp'))
  assert.ok(parseExternalMcpUrl('http://127.0.0.1:3000/mcp'))
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://x.test/mcp', 'https://u:p@x.test/mcp', 'https://x.test/mcp?token=1', 'https://x.test/mcp#a', 'https://a b.test/mcp', 'not a url']) {
    assert.equal(parseExternalMcpUrl(bad), null, bad)
  }
  assert.deepEqual(validateExternalMcpServer(server(), []), [])
  const missing = validateExternalMcpServer({ id: 'bad', name: '', transport: 'http', url: '' }, [])
  assert.deepEqual(missing.map((i) => `${i.field}:${i.code}`).sort(), ['id:badId', 'name:required', 'url:required'])
  assert.ok(validateExternalMcpServer(server({ id: ID_B, name: 'my tool' }), [server()]).some((i) => i.field === 'name' && i.code === 'duplicate'))
  assert.ok(validateExternalMcpServer({ ...server(), url: 'javascript:alert(1)' }, []).some((i) => i.code === 'badUrl'))
  assert.ok(validateExternalMcpServer({ ...server(), transport: 'sse' }, []).length === 0)
  assert.ok(validateExternalMcpServer({ ...server(), headers: [{ name: 'Authorization', value: 'Bearer x' }] }, []).some((i) => i.code === 'badHeader'))
  assert.ok(validateExternalMcpServer({ ...server(), headers: [{ name: 'X-Test', value: 'ok' }] }, []).length === 0)
  assert.ok(validateExternalMcpServer({ ...server(), headers: Array.from({ length: EXTERNAL_MCP_MAX_HEADERS + 1 }, (_, i) => ({ name: `X-H${i}`, value: 'v' })) }, []).some((i) => i.code === 'tooMany'))
})

test('外部 MCP 归一清洗非法项、按 id/名称去重，向后兼容旧 AiPrefs（无 mcpServers 字段）', () => {
  const cleaned = normalizeExternalMcpServersPrefs([
    server({ headers: [{ name: 'X-Workspace', value: 'notes' }], auth: 'bearer' }),
    server({ id: ID_B, name: 'my tool' }),
    server({ id: 'bad-id', name: 'Bad' }),
    { id: '0192a0b1c2d3e4f50617283940a5b709', name: 'BadUrl', transport: 'http', url: 'file:///x' },
    { id: '0192a0b1c2d3e4f50617283940a5b70a', name: 'Disabled', transport: 'sse', url: URL_A, enabled: false },
  ])
  assert.deepEqual(cleaned?.map((s) => s.name), ['My Tool', 'Disabled'])
  assert.equal(cleaned?.[0]!.headers?.[0]?.name, 'X-Workspace')
  assert.equal(cleaned?.[1]!.enabled, false)
  assert.equal(cleaned?.[1]!.transport, 'sse')
  assert.equal(normalizeExternalMcpServersPrefs([]), undefined)
  const prefs = normalizeAiPrefs({ configs: [], authMode: 'ask', mcpServers: [server()] })
  assert.equal(prefs.mcpServers?.length, 1)
  assert.equal(normalizeAiPrefs({ configs: [], authMode: 'ask' }).mcpServers, undefined)
})

test('外部 MCP 作用域：只有完整权限(write)才注入启用服务器；read/none 一律清空', () => {
  const list = [server(), server({ id: ID_B, name: 'Off', enabled: false })]
  assert.deepEqual(externalMcpForScope('write', list).map((s) => s.name), ['My Tool'])
  assert.deepEqual(externalMcpForScope('read', list), [])
  assert.deepEqual(externalMcpForScope('none', list), [])
  assert.deepEqual(externalMcpForScope(null, list), [])
  const agented = toAgentExternalMcpServers([server({ auth: 'bearer' }), server({ id: ID_B, name: 'NoToken', auth: 'bearer' }), server({ id: '0192a0b1c2d3e4f50617283940a5b703', name: 'Plain' })], (s) => (s.id === ID_A ? 'tok' : null))
  assert.deepEqual(agented.map((s) => s.name), ['My Tool', 'Plain'])
  assert.equal(agented[0]!.token, 'tok')
  assert.equal(externalMcpSlug('My Tool', 0), 'ext_my_tool')
  const used = new Set<string>()
  assert.equal(externalMcpSlug('A B', 0, used), 'ext_a_b')
  assert.equal(externalMcpSlug('a-b', 1, used), 'ext_a_b_1')
})

test('注入 Codex / Claude / OpenCode / DSH：与原 Qua MCP 共存，token 与 header 值只进 env', () => {
  const qua = { url: 'http://127.0.0.1:31415/mcp', token: 'qua-token-secret' }
  const ext = {
    name: 'My Tool',
    transport: 'http' as const,
    url: URL_A,
    headers: [{ name: 'X-Workspace', value: 'notes' }],
    token: 'ext-token-secret',
  }
  const codex = agentChatArgs('codex', 'default', { mcp: qua, externalMcp: [ext] })!
  assert.ok(codex.args.includes('mcp_servers.qua.url=http://127.0.0.1:31415/mcp'))
  assert.ok(codex.args.includes('mcp_servers.ext_my_tool.url=https://mcp.example.test/mcp'))
  assert.ok(codex.args.includes('mcp_servers.ext_my_tool.bearer_token_env_var=QUA_EXT_MCP_0_TOKEN'))
  assert.ok(codex.args.includes('mcp_servers.ext_my_tool.env_http_headers.X-Workspace=QUA_EXT_MCP_0_HDR_0'))
  assert.deepEqual(codex.env, {
    QUA_API_TOKEN: 'qua-token-secret',
    QUA_EXT_MCP_0_TOKEN: 'ext-token-secret',
    QUA_EXT_MCP_0_HDR_0: 'notes',
  })
  assert.equal(codex.args.some((a) => a.includes('ext-token-secret') || a.includes('qua-token-secret') || a.includes('notes')), false)

  const claude = agentChatArgs('claude', 'default', { mcp: qua, externalMcp: [ext] })!
  assert.deepEqual(claude.args.slice(-3), ['--allowedTools', 'mcp__qua__*', 'mcp__ext_my_tool__*'])
  assert.ok(claude.args.includes('--strict-mcp-config'))
  assert.ok(claude.args.includes('WebSearch'))
  assert.ok(claude.args.includes('WebFetch'))
  assert.equal(claude.args[claude.args.indexOf('--tools') + 1], '')
  assert.equal(claude.mcpConfig?.content.includes('ext-token-secret'), false)
  assert.equal(claude.mcpConfig?.content.includes('notes'), false)
  const claudeCfg = JSON.parse(claude.mcpConfig?.content ?? '{}') as { mcpServers: Record<string, { type: string; url: string; headers?: Record<string, string> }> }
  assert.equal(claudeCfg.mcpServers.qua!.url, 'http://127.0.0.1:31415/mcp')
  assert.deepEqual(claudeCfg.mcpServers.ext_my_tool, {
    type: 'http',
    url: URL_A,
    headers: { 'X-Workspace': '${QUA_EXT_MCP_0_HDR_0}', Authorization: 'Bearer ${QUA_EXT_MCP_0_TOKEN}' },
  })
  assert.deepEqual(claude.env, {
    QUA_API_TOKEN: 'qua-token-secret',
    QUA_EXT_MCP_0_TOKEN: 'ext-token-secret',
    QUA_EXT_MCP_0_HDR_0: 'notes',
  })
  assert.equal(claude.args.some((a) => a.includes('ext-token-secret') || a.includes('qua-token-secret')), false)

  const opencode = agentChatArgs('opencode', 'default', { mcp: qua, externalMcp: [ext] })!
  const ocContent = opencode.env?.OPENCODE_CONFIG_CONTENT ?? ''
  assert.equal(ocContent.includes('ext-token-secret'), false)
  assert.equal(ocContent.includes('notes'), false)
  const ocCfg = JSON.parse(ocContent) as { mcp: { servers: Record<string, { type: string; url: string; headers?: Record<string, string> }> } }
  assert.equal(ocCfg.mcp.servers.qua!.url, 'http://127.0.0.1:31415/mcp')
  assert.deepEqual(ocCfg.mcp.servers.ext_my_tool, {
    type: 'remote',
    url: URL_A,
    headers: { 'X-Workspace': '{env:QUA_EXT_MCP_0_HDR_0}', Authorization: 'Bearer {env:QUA_EXT_MCP_0_TOKEN}' },
    oauth: false,
    disabled: false,
    codemode: false,
  })
  assert.equal(opencode.env?.QUA_EXT_MCP_0_TOKEN, 'ext-token-secret')
  assert.equal(opencode.env?.QUA_EXT_MCP_0_HDR_0, 'notes')

  const dsh = agentChatArgs('deepseek-harness', 'default', { mcp: qua, externalMcp: [ext] })!
  assert.ok(dsh.mcpPatch)
  const patch = dsh.mcpPatch ?? ''
  assert.equal(patch.includes('ext-token-secret'), false)
  assert.equal(patch.includes('notes'), false)
  assert.match(patch, /id: qua-mcp/)
  assert.match(patch, /serverName: qua/)
  assert.match(patch, /id: ext-mcp-ext_my_tool/)
  assert.match(patch, /serverName: ext_my_tool/)
  assert.ok(patch.includes('url: "https://mcp.example.test/mcp"'))
  assert.ok(patch.includes("X-Workspace: !!js '`${process.env.QUA_EXT_MCP_0_HDR_0}`'"))
  assert.ok(patch.includes("Authorization: !!js '`Bearer ${process.env.QUA_EXT_MCP_0_TOKEN}`'"))
  assert.equal(dsh.env?.QUA_API_TOKEN, 'qua-token-secret')
  assert.equal(dsh.env?.QUA_EXT_MCP_0_TOKEN, 'ext-token-secret')
  assert.equal(dsh.env?.QUA_EXT_MCP_0_HDR_0, 'notes')
})

test('外部 MCP SSE 与坏值：SSE 映射为 sse；坏 URL/保留头/换行 token 整条丢弃不降级匿名', () => {
  const sse = { name: 'Sse Server', transport: 'sse' as const, url: 'https://sse.example.test/events' }
  const claude = agentChatArgs('claude', 'default', { externalMcp: [sse] })!
  const cfg = JSON.parse(claude.mcpConfig?.content ?? '{}') as { mcpServers: Record<string, { type: string; url: string; headers?: Record<string, string> }> }
  assert.deepEqual(cfg.mcpServers.ext_sse_server, { type: 'sse', url: 'https://sse.example.test/events' })
  assert.deepEqual(claude.args.slice(-2), ['--allowedTools', 'mcp__ext_sse_server__*'])
  assert.equal(agentChatArgs('codex', 'default', { externalMcp: [sse] })!.args.includes('mcp_servers.ext_sse_server.url=https://sse.example.test/events'), true)

  const bad = [
    { ...sse, url: 'file:///x' },
    { ...sse, headers: [{ name: 'Authorization', value: 'Bearer x' }] },
    { ...sse, token: 'bad\ntoken' },
  ]
  for (const b of bad) {
    const codex = agentChatArgs('codex', 'default', { externalMcp: [b] })!
    assert.deepEqual(codex.args, ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--json', '-c', 'web_search=disabled', '-'])
    assert.equal(codex.env, undefined)
    const claudeBad = agentChatArgs('claude', 'default', { externalMcp: [b] })!
    assert.ok(claudeBad.args.includes('--tools'))
    assert.ok(claudeBad.args.includes('--strict-mcp-config'))
    assert.equal(claudeBad.args.includes('--allowedTools'), false)
    assert.deepEqual(JSON.parse(claudeBad.mcpConfig?.content ?? '{}'), { mcpServers: {} }, '坏外部 MCP 不留用，且严格忽略其他 MCP 配置')
  }
})
