/**
 * 网页搜索/抓取：配置清洗、请求与响应解析、SSRF/域名/重定向/超时/大小上限（全部 mock fetch 不联网），
 * 以及主进程 MCP 工具 qua_web_search / qua_web_fetch 的接入与错误语义。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildWebSearchRequest,
  checkWebFetchTarget,
  extractFetchContent,
  hostMatchesDomainRule,
  isPrivateHostname,
  isPrivateIp,
  normalizeDomainRules,
  normalizeWebPrefs,
  parseWebFetchUrl,
  parseWebSearchResponse,
  resolveWebConfig,
  validateWebFetchDraft,
  validateWebSearchDraft,
  webSearchSecretId,
  type AiWebPrefs,
} from '../src/core/ai/web.ts'
import { createWebToolkit, probeMcpServer, type WebToolDeps } from '../electron/ai/web.ts'
import type { Transport } from '../electron/net/transport.ts'
import { normalizeAiPrefs } from '../src/core/ai/config.ts'
import { processMcpPayload, type McpDeps } from '../electron/mcp.ts'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function depsWith(http: Transport, secrets: Record<string, string> = {}, resolveHost?: (host: string) => Promise<string[]>): WebToolDeps & { httpCalls: { url: string; init?: RequestInit }[] } {
  const httpCalls: { url: string; init?: RequestInit }[] = []
  return {
    httpCalls,
    http: async (url, init) => {
      httpCalls.push({ url: String(url), ...(init ? { init } : {}) })
      return http(url, init)
    },
    readSecret: (id) => secrets[id] ?? null,
    ...(resolveHost ? { resolveHost } : {}),
  }
}

test('网页配置：归一清洗非法值、默认未启用、validate 表单项返回同源错误码，向后兼容旧 AiPrefs', () => {
  assert.deepEqual(resolveWebConfig(undefined), {
    search: { enabled: false, provider: 'tavily', endpoint: '', maxResults: 5 },
    fetch: { enabled: false, timeoutMs: 10000, maxBytes: 262144, allowDomains: [], denyDomains: [], allowPrivate: false },
  })
  const clean = normalizeWebPrefs({
    search: { enabled: true, provider: 'nope', endpoint: 'file:///x', maxResults: 99 },
    fetch: { enabled: true, timeoutMs: 10, maxBytes: 99999999, allowDomains: ['Example.COM', '*.sub.example.com', 'bad domain'], denyDomains: 'x', allowPrivate: 'yes' },
  })
  assert.deepEqual(clean, {
    search: { enabled: true, maxResults: 10 },
    fetch: { enabled: true, timeoutMs: 1000, maxBytes: 1048576, allowDomains: ['example.com', '*.sub.example.com'] },
  })
  assert.equal(normalizeWebPrefs({}), undefined)
  assert.equal(normalizeAiPrefs({ configs: [], authMode: 'ask' }).web, undefined)
  assert.equal(normalizeAiPrefs({ configs: [], authMode: 'ask', web: { search: { enabled: true, provider: 'brave' } } }).web?.search?.provider, 'brave')

  assert.deepEqual(validateWebSearchDraft({ provider: 'tavily', endpoint: '', maxResults: '5' }), { provider: 'tavily', endpoint: '', maxResults: 5 })
  assert.deepEqual(validateWebSearchDraft({ provider: 'searxng', endpoint: '' }), { error: 'missingEndpoint' })
  assert.deepEqual(validateWebSearchDraft({ provider: 'custom', endpoint: 'ftp://x' }), { error: 'badEndpoint' })
  assert.deepEqual(validateWebSearchDraft({ provider: 'tavily', maxResults: '11' }), { error: 'badMaxResults' })
  assert.deepEqual(validateWebSearchDraft({ provider: 'bad' }), { error: 'badProvider' })
  assert.deepEqual(validateWebFetchDraft({ timeoutMs: '500', maxBytes: '4096', allowDomains: 'example.com, *.example.org', denyDomains: '' }), { error: 'badTimeout' })
  assert.deepEqual(validateWebFetchDraft({ timeoutMs: '1000', maxBytes: '4096', allowDomains: 'bad domain', denyDomains: '' }), { error: 'badDomain' })
  assert.deepEqual(validateWebFetchDraft({ timeoutMs: '1000', maxBytes: '4096', allowDomains: 'example.com\n*.example.org', denyDomains: '' }), {
    timeoutMs: 1000,
    maxBytes: 4096,
    allowDomains: ['example.com', '*.example.org'],
    denyDomains: [],
  })
  assert.equal(webSearchSecretId('tavily').length, 32)
})

test('搜索请求/响应解析：四家提供商形状与无 key/未启用错误，不把 key 放进 URL', () => {
  const tavily = buildWebSearchRequest({ enabled: true, provider: 'tavily', endpoint: '', maxResults: 3 }, 'tv-key', ' qua notes ')
  assert.equal(tavily.ok, true)
  if (tavily.ok) {
    assert.equal(tavily.query, 'qua notes')
    assert.equal(tavily.request.method, 'POST')
    assert.equal(tavily.request.headers.Authorization, 'Bearer tv-key')
    assert.equal(tavily.request.url.includes('tv-key'), false)
    assert.deepEqual(JSON.parse(tavily.request.body ?? '{}'), { query: 'qua notes', max_results: 3, search_depth: 'basic' })
  }
  const noKey = buildWebSearchRequest({ enabled: true, provider: 'brave', endpoint: '', maxResults: 5 }, null, 'x')
  assert.equal(noKey.ok, false)
  if (!noKey.ok) assert.equal(noKey.error.code, 'no-key')
  const disabled = buildWebSearchRequest({ enabled: false, provider: 'tavily', endpoint: '', maxResults: 5 }, 'k', 'x')
  assert.equal(disabled.ok, false)
  if (!disabled.ok) assert.equal(disabled.error.code, 'not-configured')
  const brave = buildWebSearchRequest({ enabled: true, provider: 'brave', endpoint: '', maxResults: 4 }, 'br-key', 'qua')
  assert.equal(brave.ok, true)
  if (brave.ok) {
    assert.equal(brave.request.method, 'GET')
    assert.equal(brave.request.headers['X-Subscription-Token'], 'br-key')
    const u = new URL(brave.request.url)
    assert.equal(u.searchParams.get('q'), 'qua')
    assert.equal(u.searchParams.get('count'), '4')
  }
  const searx = buildWebSearchRequest({ enabled: true, provider: 'searxng', endpoint: 'https://searx.example', maxResults: 2 }, null, 'qua')
  assert.equal(searx.ok, true)
  if (searx.ok) assert.match(searx.request.url, /^https:\/\/searx\.example\/search\?/)
  const custom = buildWebSearchRequest({ enabled: true, provider: 'custom', endpoint: 'https://search.example/api', maxResults: 2 }, 'ck', 'qua')
  assert.equal(custom.ok, true)
  if (custom.ok) assert.equal(custom.request.headers.Authorization, 'Bearer ck')

  assert.deepEqual(parseWebSearchResponse('tavily', { results: [{ title: 'T', url: 'https://a.test/x', content: '  hello   world ' }] }, 5), [
    { title: 'T', url: 'https://a.test/x', snippet: 'hello world' },
  ])
  assert.deepEqual(parseWebSearchResponse('brave', { web: { results: [{ title: 'B', url: 'https://b.test/', description: 'desc' }, { title: 'bad', url: 'javascript:alert(1)' }] } }, 5), [
    { title: 'B', url: 'https://b.test/', snippet: 'desc' },
  ])
  assert.deepEqual(parseWebSearchResponse('searxng', { results: [{ title: 'S', url: 'https://s.test/', content: 'c' }] }, 1), [
    { title: 'S', url: 'https://s.test/', snippet: 'c' },
  ])
  assert.deepEqual(parseWebSearchResponse('custom', { results: [{ title: 'C', url: 'https://c.test/', snippet: 'snip' }] }, 5), [
    { title: 'C', url: 'https://c.test/', snippet: 'snip' },
  ])
  assert.equal(parseWebSearchResponse('tavily', { nope: [] }, 5), null)
})

test('抓取安全判据：只收 http(s)、内网/回环/映射地址拦截、域名 allow/deny 规则、allowPrivate 例外', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', '::', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '[::1]']) {
    assert.equal(isPrivateIp(ip), true, ip)
  }
  assert.equal(isPrivateIp('8.8.8.8'), false)
  assert.equal(isPrivateIp('2606:4700:4700::1111'), false)
  assert.equal(isPrivateHostname('localhost'), true)
  assert.equal(isPrivateHostname('foo.localhost'), true)
  assert.equal(isPrivateHostname('intranet'), true)
  assert.equal(isPrivateHostname('example.com'), false)
  assert.equal(parseWebFetchUrl('file:///etc/passwd').ok, false)
  assert.equal(parseWebFetchUrl('http://user:pass@example.com').ok, false)
  assert.equal(parseWebFetchUrl('https://example.com/a b').ok, false)
  assert.equal(parseWebFetchUrl('https://example.com/path?q=1').ok, true)
  assert.equal(hostMatchesDomainRule('docs.example.com', 'example.com'), true)
  assert.equal(hostMatchesDomainRule('docs.example.com', '*.example.com'), true)
  assert.equal(hostMatchesDomainRule('example.com', '*.example.com'), false)
  assert.deepEqual(normalizeDomainRules(['Example.com', 'bad domain', 'example.com', '*.ok.test']), ['example.com', '*.ok.test'])

  const base = { allowDomains: [], denyDomains: [], allowPrivate: false, enabled: true }
  const blocked = checkWebFetchTarget('http://127.0.0.1/admin', base)
  assert.equal(blocked.ok, false)
  if (!blocked.ok) assert.equal(blocked.error.code, 'blocked-host')
  const dnsBlocked = checkWebFetchTarget('https://evil.test/', base, ['10.0.0.7'])
  assert.equal(dnsBlocked.ok, false)
  const denied = checkWebFetchTarget('https://docs.example.com/a', { ...base, denyDomains: ['*.example.com'] })
  assert.equal(denied.ok, false)
  const notAllowed = checkWebFetchTarget('https://other.test/a', { ...base, allowDomains: ['example.com'] })
  assert.equal(notAllowed.ok, false)
  const allowed = checkWebFetchTarget('https://docs.example.com/a', { ...base, allowDomains: ['example.com'] }, ['93.184.216.34'])
  assert.equal(allowed.ok, true)
  const privateAllowed = checkWebFetchTarget('http://127.0.0.1:8080/x', { ...base, allowPrivate: true })
  assert.equal(privateAllowed.ok, true)
  const disabled = checkWebFetchTarget('https://example.com/', { ...base, enabled: false })
  assert.equal(disabled.ok, false)
  if (!disabled.ok) assert.equal(disabled.error.code, 'not-configured')

  const html = extractFetchContent('text/html; charset=utf-8', '<html><head><title>T &amp; Title</title><style>x{}</style></head><body><script>alert(1)</script><p>Hello &lt;world&gt;</p><p>Second</p></body></html>')
  assert.equal(html?.title, 'T & Title')
  assert.equal(html?.text.includes('alert'), false)
  assert.match(html?.text ?? '', /Hello <world>/)
  assert.equal(extractFetchContent('application/pdf', '%PDF'), null)
})

test('主进程搜索执行：缺 key/成功/超时/重定向/错误状态都折成封闭结果，key 不回显', async () => {
  const disabled = await createWebToolkit(depsWith(async () => jsonResponse({})), undefined).search('qua')
  assert.equal(disabled.ok, false)
  if (!disabled.ok) assert.equal(disabled.error.code, 'not-configured')

  const prefs: AiWebPrefs = { search: { enabled: true, provider: 'tavily', maxResults: 2 } }
  const missing = await createWebToolkit(depsWith(async () => jsonResponse({})), prefs).search('qua')
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.error.code, 'no-key')

  const secret = 'tv-secret'
  const deps = depsWith(
    async () => jsonResponse({ results: [{ title: 'Qua', url: 'https://qua.test/', content: 'notes' }] }),
    { [webSearchSecretId('tavily')]: secret },
  )
  const ok = await createWebToolkit(deps, prefs).search(' qua ', 1)
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.untrusted, true)
    assert.equal(ok.results.length, 1)
    assert.equal(ok.results[0]!.title, 'Qua')
  }
  assert.equal(JSON.stringify(ok).includes(secret), false)
  assert.equal(deps.httpCalls[0]!.init?.redirect, 'manual')
  const searchHeaders = deps.httpCalls[0]!.init?.headers as Record<string, string>
  assert.equal(searchHeaders.Authorization, `Bearer ${secret}`)

  const timeout = await createWebToolkit(
    depsWith(async () => {
      const err = new Error('timeout')
      err.name = 'TimeoutError'
      throw err
    }, { [webSearchSecretId('tavily')]: secret }),
    prefs,
  ).search('qua')
  assert.equal(timeout.ok, false)
  if (!timeout.ok) assert.equal(timeout.error.code, 'timeout')

  const abortedTransport = await createWebToolkit(
    depsWith(async () => {
      const err = new Error('aborted')
      err.name = 'AbortError'
      throw err
    }, { [webSearchSecretId('tavily')]: secret }),
    prefs,
  ).search('qua')
  assert.equal(abortedTransport.ok, false)
  if (!abortedTransport.ok) assert.equal(abortedTransport.error.code, 'network')

  const redirected = await createWebToolkit(depsWith(async () => new Response('', { status: 302, headers: { location: 'https://elsewhere.test/' } }), { [webSearchSecretId('tavily')]: secret }), prefs).search('qua')
  assert.equal(redirected.ok, false)
  if (!redirected.ok) assert.equal(redirected.error.code, 'bad-response')

  const unauthorized = await createWebToolkit(depsWith(async () => jsonResponse({ error: 'nope' }, 401), { [webSearchSecretId('tavily')]: secret }), prefs).search('qua')
  assert.equal(unauthorized.ok, false)
  if (!unauthorized.ok) assert.equal(unauthorized.error.code, 'http')

  const bad = await createWebToolkit(depsWith(async () => jsonResponse('<html></html>', 200, { 'content-type': 'text/html' }), { [webSearchSecretId('tavily')]: secret }), prefs).search('qua')
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.error.code, 'bad-response')
})

test('主进程抓取执行：内网/解析结果拦截不发请求；大小上限截断；重定向逐跳校验与跳数上限；超时/不支持类型', async () => {
  const prefs: AiWebPrefs = { fetch: { enabled: true, timeoutMs: 1000, maxBytes: 4096, denyDomains: [], allowDomains: [], allowPrivate: false } }
  const noCall = depsWith(async () => jsonResponse({}))
  const privateTarget = await createWebToolkit(noCall, prefs).fetch('http://127.0.0.1:8080/secret')
  assert.equal(privateTarget.ok, false)
  if (!privateTarget.ok) assert.equal(privateTarget.error.code, 'blocked-host')
  assert.equal(noCall.httpCalls.length, 0)
  const dnsTarget = await createWebToolkit(depsWith(async () => jsonResponse({}), {}, async () => ['192.168.1.9']), prefs).fetch('https://internal-name.test/')
  assert.equal(dnsTarget.ok, false)
  if (!dnsTarget.ok) assert.equal(dnsTarget.error.code, 'blocked-host')

  const big = 'a'.repeat(9000)
  const bigDeps = depsWith(
    async () => new Response(big, { status: 200, headers: { 'content-type': 'text/plain' } }),
    {},
    async () => ['93.184.216.34'],
  )
  const capped = await createWebToolkit(bigDeps, prefs).fetch('https://example.com/big')
  assert.equal(capped.ok, true)
  if (capped.ok) {
    assert.equal(capped.truncated, true)
    assert.equal(capped.bytesRead, 4096)
    assert.match(capped.text, /\[truncated: response body exceeded the 4096-byte limit\]/)
    assert.equal(capped.untrusted, true)
  }
  const textCapped = await createWebToolkit(
    depsWith(async () => new Response('x'.repeat(25000), { status: 200, headers: { 'content-type': 'text/plain' } }), {}, async () => ['93.184.216.34']),
    { fetch: { ...prefs.fetch, maxBytes: 1_048_576 } },
  ).fetch('https://example.com/text')
  assert.equal(textCapped.ok, true)
  if (textCapped.ok) assert.match(textCapped.text, /\[truncated: showing 20000 of 25000 chars\]/)

  const html = await createWebToolkit(
    depsWith(async () => new Response('<html><head><title>Hi</title></head><body><p>Hello</p></body></html>', { status: 200, headers: { 'content-type': 'text/html' } }), {}, async () => ['93.184.216.34']),
    prefs,
  ).fetch('https://example.com/')
  assert.equal(html.ok, true)
  if (html.ok) {
    assert.equal(html.title, 'Hi')
    assert.match(html.text, /Hello/)
  }

  let hop = 0
  const redirectDeps = depsWith(
    async (input) => {
      hop += 1
      const url = String(input)
      if (url.startsWith('https://example.com/start')) return new Response('', { status: 302, headers: { location: 'https://example.com/next' } })
      if (url.startsWith('https://example.com/next')) return new Response('final', { status: 200, headers: { 'content-type': 'text/plain' } })
      return jsonResponse({})
    },
    {},
    async () => ['93.184.216.34'],
  )
  const followed = await createWebToolkit(redirectDeps, prefs).fetch('https://example.com/start')
  assert.equal(followed.ok, true)
  if (followed.ok) assert.equal(followed.url, 'https://example.com/next')
  assert.equal(hop, 2)

  const toPrivate = await createWebToolkit(
    depsWith(async () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1/secret' } }), {}, async () => ['93.184.216.34']),
    prefs,
  ).fetch('https://example.com/start')
  assert.equal(toPrivate.ok, false)
  if (!toPrivate.ok) assert.equal(toPrivate.error.code, 'blocked-host')

  const loopDeps = depsWith(
    async () => new Response('', { status: 302, headers: { location: 'https://example.com/loop' } }),
    {},
    async () => ['93.184.216.34'],
  )
  const loop = await createWebToolkit(loopDeps, prefs).fetch('https://example.com/loop')
  assert.equal(loop.ok, false)
  if (!loop.ok) assert.equal(loop.error.code, 'redirect-limit')
  assert.equal(loopDeps.httpCalls.length, 4)

  const timeout = await createWebToolkit(
    depsWith(async () => {
      const err = new Error('timeout')
      err.name = 'TimeoutError'
      throw err
    }, {}, async () => ['93.184.216.34']),
    prefs,
  ).fetch('https://example.com/')
  assert.equal(timeout.ok, false)
  if (!timeout.ok) assert.equal(timeout.error.code, 'timeout')

  const pdf = await createWebToolkit(
    depsWith(async () => new Response('%PDF-1.4', { status: 200, headers: { 'content-type': 'application/pdf' } }), {}, async () => ['93.184.216.34']),
    prefs,
  ).fetch('https://example.com/a.pdf')
  assert.equal(pdf.ok, false)
  if (!pdf.ok) assert.equal(pdf.error.code, 'unsupported')

  const disallowedScheme = await createWebToolkit(noCall, prefs).fetch('file:///etc/passwd')
  assert.equal(disallowedScheme.ok, false)
  if (!disallowedScheme.ok) assert.equal(disallowedScheme.error.code, 'bad-url')
})

test('外部 MCP 只读探测：HTTP JSON / Streamable HTTP SSE、鉴权失败/超时/非 2xx 都回封闭状态', async () => {
  const ok = await probeMcpServer(
    { http: async () => jsonResponse({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'demo' } } }) },
    { transport: 'http', url: 'https://mcp.example.test/mcp', token: 'secret' },
  )
  assert.deepEqual(ok, { ok: true, state: 'ok', status: 200, serverName: 'demo' })
  const sse = await probeMcpServer(
    { http: async () => new Response('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"s"}}}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } }) },
    { transport: 'http', url: 'https://mcp.example.test/mcp' },
  )
  assert.equal(sse.ok, true)
  const auth = await probeMcpServer({ http: async () => new Response('', { status: 401 }) }, { transport: 'http', url: 'https://mcp.example.test/mcp' })
  assert.equal(auth.state, 'auth')
  const httpErr = await probeMcpServer({ http: async () => new Response('', { status: 500 }) }, { transport: 'http', url: 'https://mcp.example.test/mcp' })
  assert.equal(httpErr.state, 'http')
  const timeout = await probeMcpServer(
    { http: async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e } },
    { transport: 'http', url: 'https://mcp.example.test/mcp' },
  )
  assert.equal(timeout.state, 'timeout')
  const bad = await probeMcpServer({ http: async () => new Response('not json', { status: 200 }) }, { transport: 'http', url: 'https://mcp.example.test/mcp' })
  assert.equal(bad.state, 'bad-response')
})

test('连接测试只接受匹配本次请求的 MCP 初始化结果，拒绝普通网页或过大的 JSON', async () => {
  for (const value of [
    { id: 1, result: { serverInfo: { name: 'not RPC' } } },
    { jsonrpc: '2.0', id: 2, result: { serverInfo: { name: 'other' } } },
    { jsonrpc: '2.0', id: 1, result: [] },
    { jsonrpc: '2.0', id: 1, result: { serverInfo: { name: ' ' } } },
    { jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'note' }, details: 'x'.repeat(70_000) } },
  ]) {
    const result = await probeMcpServer({ http: async () => jsonResponse(value) }, { transport: 'http', url: 'https://mcp.example.test/mcp' })
    assert.equal(result.state, 'bad-response')
  }
})

test('Streamable HTTP probe：分片 SSE 跳过心跳/无关 id，匹配后立即取消 reader', async () => {
  let cancelled = false
  const text = ': ping\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/initialized"}\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","id":8,"result":{"serverInfo":{"name":"other"}}}\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0",\r\ndata: "id":1,"result":{"serverInfo":{"name":"相"}}}\r\n\r\n'
  const bytes = new TextEncoder().encode(text)
  const splits = [bytes.indexOf(13) + 1, bytes.indexOf(0xe7) + 1].sort((a, b) => a - b)
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, splits[0]))
      controller.enqueue(bytes.slice(splits[0], splits[1]))
      controller.enqueue(bytes.slice(splits[1]))
    },
    cancel() { cancelled = true },
  }), { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
  let calls = 0
  const result = await probeMcpServer({ http: async (_url, init) => { calls++; assert.equal(init?.method, 'POST'); return response } }, {
    transport: 'http', url: 'https://mcp.example.test/mcp',
  })
  assert.deepEqual(result, { ok: true, state: 'ok', status: 200, serverName: '相' })
  assert.equal(calls, 1)
  assert.equal(cancelled, true)
})

test('传统 SSE probe：GET endpoint 后只 POST 同源地址，保留 session query 并从原流取 id=1', async () => {
  let cancelled = false
  const events = new TextEncoder().encode('event: endpoint\ndata: ./messages?sessionId=probe-1\n\nevent: message\nid: 1\ndata: {"jsonrpc":"2.0",\ndata: "id":1,"result":{"serverInfo":{"name":"loopback"}}}\n\n')
  const streamResponse = new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(events) },
    cancel() { cancelled = true },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  const calls: { url: string; init?: RequestInit }[] = []
  const result = await probeMcpServer({
    http: async (url, init) => {
      calls.push({ url: String(url), init })
      return init?.method === 'GET' ? streamResponse : new Response(null, { status: 202 })
    },
  }, {
    transport: 'sse',
    url: 'https://mcp.example.test/sse/events',
    headers: [{ name: 'X-Workspace', value: 'fixture' }],
    token: 'private-token',
  })
  assert.deepEqual(result, { ok: true, state: 'ok', status: 200, serverName: 'loopback' })
  assert.equal(calls.length, 2)
  assert.equal(calls[0]!.url, 'https://mcp.example.test/sse/events')
  assert.equal(calls[0]!.init?.method, 'GET')
  const postUrl = new URL(calls[1]!.url)
  assert.equal(postUrl.origin, 'https://mcp.example.test')
  assert.equal(postUrl.pathname, '/sse/messages')
  assert.equal(postUrl.searchParams.get('sessionId'), 'probe-1')
  assert.equal(calls[1]!.init?.method, 'POST')
  assert.equal(new Headers(calls[0]!.init?.headers).get('authorization'), 'Bearer private-token')
  assert.equal(new Headers(calls[1]!.init?.headers).get('x-workspace'), 'fixture')
  assert.equal(JSON.parse(String(calls[1]!.init?.body)).method, 'initialize')
  assert.equal(cancelled, true)
})

test('传统 SSE probe：拒绝跨源、userinfo、fragment 与重定向，不向其它 origin 带凭据', async () => {
  for (const url of ['https://mcp.example.test/sse/events?library=book-1', 'https://user:pass@mcp.example.test/events', 'https://mcp.example.test/events#fragment']) {
    let calls = 0
    const result = await probeMcpServer({ http: async () => { calls++; return new Response(null) } }, { transport: 'sse', url })
    assert.equal(result.state, 'bad-response')
    assert.equal(calls, 0)
  }
  for (const endpoint of [
    'https://other.example.test/message?token=private-token',
    'https://user:pass@mcp.example.test/message',
    'https://mcp.example.test/message#fragment',
  ]) {
    let calls = 0
    const stream = new Response(`event: endpoint\ndata: ${endpoint}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    const result = await probeMcpServer({ http: async (_url, init) => {
      calls++
      assert.equal(init?.method, 'GET')
      return stream
    } }, { transport: 'sse', url: 'https://mcp.example.test/events', token: 'private-token' })
    assert.equal(result.state, 'bad-response')
    assert.equal(calls, 1)
    assert.equal(JSON.stringify(result).includes('private-token'), false)
    assert.equal(JSON.stringify(result).includes(endpoint), false)
  }
  const redirect = await probeMcpServer({ http: async () => new Response(null, { status: 302, headers: { location: 'https://other.example.test/events' } }) }, {
    transport: 'sse', url: 'https://mcp.example.test/events', token: 'private-token',
  })
  assert.equal(redirect.state, 'http')
  assert.equal(JSON.stringify(redirect).includes('other.example.test'), false)
  let postRedirect: RequestInit | undefined
  const redirectedPost = await probeMcpServer({ http: async (_url, init) => {
    postRedirect = init
    return new Response(null, { status: 307, headers: { location: 'https://other.example.test/message' } })
  } }, { transport: 'http', url: 'https://mcp.example.test/message', token: 'private-token' })
  assert.equal(postRedirect?.redirect, 'manual')
  assert.equal(redirectedPost.state, 'http')
  assert.equal(JSON.stringify(redirectedPost).includes('other.example.test'), false)

  let unauthorizedCancelled = false
  const unauthorizedStream = new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode(': pending\n\n')) },
    cancel() { unauthorizedCancelled = true },
  }), { status: 401, headers: { 'content-type': 'text/event-stream' } })
  const unauthorized = await probeMcpServer({ http: async () => unauthorizedStream }, { transport: 'sse', url: 'https://mcp.example.test/events' })
  assert.equal(unauthorized.state, 'auth')
  assert.equal(unauthorizedCancelled, true)
})

test('MCP probe：限制 SSE 大小与总期限，JSON-RPC 错误不回显 URL/token', async () => {
  const large = new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(65_537).fill(32)) },
  }), { headers: { 'content-type': 'text/event-stream' } })
  const oversized = await probeMcpServer({ http: async () => large }, { transport: 'http', url: 'https://mcp.example.test/mcp' })
  assert.equal(oversized.state, 'bad-response')

  const privateUrl = 'https://mcp.example.test/private?token=private-token'
  const error = await probeMcpServer({ http: async () => jsonResponse({
    jsonrpc: '2.0', id: 1, error: { message: `failed ${privateUrl} private-token` },
  }) }, { transport: 'http', url: 'https://mcp.example.test/mcp', token: 'private-token' })
  assert.equal(error.status, 200, 'the test must reach the JSON-RPC error response')
  assert.equal(error.state, 'bad-response')
  assert.equal(JSON.stringify(error).includes(privateUrl), false)
  assert.equal(JSON.stringify(error).includes('private-token'), false)

  let cancelled = false
  const hanging = new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode(': heartbeat\n\n')) },
    cancel() { cancelled = true },
  }), { headers: { 'content-type': 'text/event-stream' } })
  const timeout = await probeMcpServer({ http: async () => hanging }, { transport: 'http', url: 'https://mcp.example.test/mcp' })
  assert.equal(timeout.state, 'timeout')
  assert.equal(cancelled, true)
})

test('MCP 工具接入：qua_web_search / qua_web_fetch 走主进程执行器；只读 scope 可用；未注入时返回可操作错误', async () => {
  const rpc = (name: string, args: Record<string, unknown>) => ({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })
  const bodyText = (payload: { body?: unknown }): { ok: boolean; error?: { code: string }; untrusted?: boolean; results?: unknown[] } => {
    const r = payload.body as { result: { content: { text: string }[]; isError: boolean } }
    return JSON.parse(r.result.content[0]!.text) as { ok: boolean; error?: { code: string }; untrusted?: boolean; results?: unknown[] }
  }
  const base: McpDeps = { forward: async () => ({ ok: true, result: {} }) }
  const noExec = bodyText(await processMcpPayload(rpc('qua_web_search', { query: 'x' }), base))
  assert.equal(noExec.ok, false)
  assert.equal(noExec.error?.code, 'web-unavailable')

  const seen: string[] = []
  const withWeb: McpDeps = {
    ...base,
    scope: 'read',
    web: {
      search: async (query) => {
        seen.push(String(query))
        return { ok: true, provider: 'tavily', query: String(query), results: [{ title: 'A', url: 'https://a.test', snippet: 's' }], untrusted: true }
      },
      fetch: async (url) => {
        seen.push(String(url))
        return { ok: false, error: { code: 'blocked-host', message: 'blocked' } }
      },
    },
  }
  const search = await processMcpPayload(rpc('qua_web_search', { query: 'hello' }), withWeb)
  const sb = bodyText(search)
  assert.equal(sb.ok, true)
  assert.equal(sb.untrusted, true)
  assert.equal(sb.results?.length, 1)
  const fetch = await processMcpPayload(rpc('qua_web_fetch', { url: 'http://127.0.0.1/' }), withWeb)
  const fb = bodyText(fetch)
  assert.equal(fb.ok, false)
  assert.equal(fb.error?.code, 'blocked-host')
  assert.deepEqual(seen, ['hello', 'http://127.0.0.1/'])
})
