/**
 * /mcp HTTP 端点传输层验收：同一端口/token/Host 门禁、CORS、202 通知、initialize/
 * tools/list/tools/call 转发与审计、错误折成 MCP isError、未知方法协议错误。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { createApiServer, type ApiReplyLike } from '../electron/api-server.ts'

interface RawResp {
  status: number
  text: string
  headers: Record<string, string | string[] | undefined>
  json: () => unknown
}

function call(
  port: number,
  opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string },
): Promise<RawResp> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'POST',
        path: opts.path ?? '/mcp',
        headers: opts.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          resolve({
            status: res.statusCode ?? 0,
            text,
            headers: res.headers,
            json: () => (text === '' ? null : (JSON.parse(text) as unknown)),
          })
        })
      },
    )
    req.on('error', reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })
}

const AUTH = { authorization: 'Bearer test-token', 'content-type': 'application/json' }

interface AuditEntry {
  at: number
  clientId: string | null
  command: string | null
  ok: boolean
  error: string | null
  fp: string | null
  args?: string
}

interface ForwardEnv {
  command?: string
  args?: Record<string, unknown>
  clientId?: string
}

async function withServer(
  fn: (port: number, envelopes: ForwardEnv[], audits: AuditEntry[]) => Promise<void>,
  opts?: {
    logArgs?: boolean
    mcpTokens?: Record<string, 'read' | 'approval' | 'write'>
    approveMcpWrite?: (token: string, info: { tool: string; args: Record<string, unknown> }) => Promise<boolean>
    askMcpQuestion?: (
      token: string | undefined,
      request: import('../src/core/ai/question.ts').AiQuestionRequest,
    ) => Promise<import('../src/core/ai/question.ts').AiQuestionOutcome> | import('../src/core/ai/question.ts').AiQuestionOutcome
    webTools?: (token: string | undefined) => {
      search: (query: unknown) => Promise<{ ok: true; provider: 'tavily'; query: string; results: { title: string; url: string; snippet: string }[]; untrusted: true }>
      fetch: (url: unknown) => Promise<{ ok: false; error: { code: 'blocked-host'; message: string } }>
    } | null
  },
): Promise<void> {
  const envelopes: ForwardEnv[] = []
  const audits: AuditEntry[] = []
  const server = createApiServer({
    token: () => 'test-token',
    audit: (e) => void audits.push(e),
    ...(opts?.mcpTokens ? { mcpTokenScope: (token: string) => opts.mcpTokens?.[token] ?? null } : {}),
    ...(opts?.approveMcpWrite ? { approveMcpWrite: opts.approveMcpWrite } : {}),
    ...(opts?.webTools ? { webTools: opts.webTools } : {}),
    ...(opts?.askMcpQuestion ? { askMcpQuestion: opts.askMcpQuestion } : {}),
    ...(opts?.logArgs ? { logArgs: () => true } : {}),
    forward: async (envelope): Promise<ApiReplyLike | null> => {
      const env = envelope as ForwardEnv
      envelopes.push(env)
      const args = env.args ?? {}
      if (args.__null) return null
      if (typeof args.__err === 'string') return { ok: false, error: { code: args.__err, message: 'm' } }
      return { ok: true, result: { exists: true, total: 1, matches: [], warnings: [] } }
    },
  })
  const port = await server.listen(0)
  try {
    await fn(port, envelopes, audits)
  } finally {
    await server.close()
  }
}

const rpcBody = (method: string, params?: unknown, id: number | string = 1) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })

const toolBody = (name: string, args: Record<string, unknown> = {}) =>
  rpcBody('tools/call', { name, arguments: args })

test('/mcp：网页工具按请求 token 取主进程执行器，不经过渲染层转发，错误折成 isError + 审计', async () => {
  const tokens: (string | undefined)[] = []
  await withServer(
    async (port, envelopes, audits) => {
      const search = await call(port, { headers: AUTH, body: toolBody('qua_web_search', { query: 'qua' }) })
      assert.equal(search.status, 200)
      const sb = search.json() as { result: { isError: boolean; content: { text: string }[] } }
      assert.equal(sb.result.isError, false)
      assert.equal((JSON.parse(sb.result.content[0]!.text) as { untrusted: boolean }).untrusted, true)
      const fetched = await call(port, { headers: AUTH, body: toolBody('qua_web_fetch', { url: 'http://127.0.0.1/' }) })
      const fb = fetched.json() as { result: { isError: boolean; content: { text: string }[] } }
      assert.equal(fb.result.isError, true)
      assert.equal((JSON.parse(fb.result.content[0]!.text) as { error: { code: string } }).error.code, 'blocked-host')
      assert.equal(envelopes.length, 0)
      assert.deepEqual(tokens, ['test-token', 'test-token'])
      assert.equal(audits.length, 2)
      assert.equal(audits[0]!.command, 'qua_web_search')
      assert.equal(audits[0]!.ok, true)
      assert.equal(audits[1]!.command, 'qua_web_fetch')
      assert.equal(audits[1]!.error, 'blocked-host')
    },
    {
      webTools: (token) => {
        tokens.push(token)
        return {
          search: async (query) => ({
            ok: true,
            provider: 'tavily',
            query: String(query),
            results: [{ title: 'Qua', url: 'https://qua.test/', snippet: 'notes' }],
            untrusted: true,
          }),
          fetch: async () => ({ ok: false, error: { code: 'blocked-host', message: 'blocked' } }),
        }
      },
    },
  )
})

test('门禁：/mcp 走 Bearer + Host + CORS；GET 405 带 Allow；OPTIONS 204', async () => {
  await withServer(async (port, envelopes) => {
    const noAuth = await call(port, { body: rpcBody('ping') })
    assert.equal(noAuth.status, 401)
    assert.equal((noAuth.json() as { error: { code: string } }).error.code, 'unauthorized')
    const wrong = await call(port, { headers: { authorization: 'Bearer wrong' }, body: rpcBody('ping') })
    assert.equal(wrong.status, 401)
    const evil = await call(port, { headers: { ...AUTH, host: 'evil.example' }, body: rpcBody('ping') })
    assert.equal(evil.status, 403)
    assert.equal((evil.json() as { error: { code: string } }).error.code, 'forbidden-host')
    assert.equal(envelopes.length, 0)

    const get = await call(port, { method: 'GET', headers: AUTH })
    assert.equal(get.status, 405)
    assert.match(String(get.headers.allow ?? ''), /POST/)
    const opt = await call(port, { method: 'OPTIONS', headers: { origin: 'chrome-extension://abc' } })
    assert.equal(opt.status, 204)
    assert.equal(opt.headers['access-control-allow-origin'], '*')
  })
})

test('initialize / notifications 202 空响应 / tools/list / ping', async () => {
  await withServer(async (port, envelopes, audits) => {
    const init = await call(port, {
      headers: AUTH,
      body: rpcBody('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } }),
    })
    assert.equal(init.status, 200)
    const initBody = init.json() as { jsonrpc: string; id: number; result: { protocolVersion: string; serverInfo: { name: string }; instructions: string } }
    assert.equal(initBody.jsonrpc, '2.0')
    assert.equal(initBody.id, 1)
    assert.equal(initBody.result.protocolVersion, '2025-03-26')
    assert.equal(initBody.result.serverInfo.name, 'qua')
    assert.ok(initBody.result.instructions.length > 0)

    const note = await call(port, { headers: AUTH, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })
    assert.equal(note.status, 202)
    assert.equal(note.text, '')

    const list = await call(port, { headers: AUTH, body: rpcBody('tools/list', undefined, 2) })
    assert.equal(list.status, 200)
    const listBody = list.json() as { result: { tools: { name: string; inputSchema: { type: string } }[] } }
    assert.equal(listBody.result.tools.length, 9)
    assert.ok(listBody.result.tools.some((t) => t.name === 'qua_search'))
    assert.ok(listBody.result.tools.every((t) => t.inputSchema.type === 'object'))

    const ping = await call(port, { headers: AUTH, body: rpcBody('ping', undefined, 3) })
    assert.equal(ping.status, 200)
    assert.deepEqual((ping.json() as { result: unknown }).result, {})
    assert.equal(envelopes.length, 0, '协议方法不触发 forward')
    assert.equal(audits.length, 0, '协议方法不写 tool 审计')
  })
})

test('tools/call：动作映射转发 + 统一成功文本 + 审计 clientId=qua-mcp', async () => {
  await withServer(
    async (port, envelopes, audits) => {
      const search = await call(port, { headers: AUTH, body: toolBody('qua_search', { kind: 'page' }) })
      assert.equal(search.status, 200)
      const sb = search.json() as { result: { isError: boolean; content: { type: string; text: string }[] } }
      assert.equal(sb.result.isError, false)
      assert.match(sb.result.content[0]!.text, /"ok":true/)
      assert.match(sb.result.content[0]!.text, /"exists":true/)
      assert.equal(envelopes[0]!.command, 'core.api/find-blocks')
      assert.equal(envelopes[0]!.clientId, 'qua-mcp')
      assert.deepEqual(envelopes[0]!.args, { kind: 'page' })

      const ins = await call(port, { headers: AUTH, body: toolBody('qua_insert', { action: 'page', name: 'P' }) })
      assert.equal(ins.status, 200)
      assert.equal(envelopes[1]!.command, 'core.api/create-page')
      assert.deepEqual(envelopes[1]!.args, { name: 'P' })

      const upd = await call(port, {
        headers: AUTH,
        body: toolBody('qua_update', { action: 'move', block: { id: 'b1' }, parent: { id: 'p1' } }),
      })
      assert.equal(upd.status, 200)
      assert.equal(envelopes[2]!.command, 'core.api/move-block')
      assert.deepEqual(envelopes[2]!.args, { block: { id: 'b1' }, parent: { id: 'p1' } })

      assert.equal(audits.length, 3)
      for (const a of audits) {
        assert.equal(a.clientId, 'qua-mcp')
        assert.equal(a.ok, true)
        assert.equal(a.error, null)
        assert.ok(a.fp)
      }
      assert.equal(audits[0]!.command, 'core.api/find-blocks')
      assert.equal(audits[1]!.command, 'core.api/create-page')
      assert.equal(audits[2]!.command, 'core.api/move-block')
    },
    { logArgs: true },
  )
})

test('tools/call：转发错误 / 无渲染层 / 未知工具折成 isError 文本（HTTP 200）并审计', async () => {
  await withServer(async (port, envelopes, audits) => {
    const nf = await call(port, { headers: AUTH, body: toolBody('qua_read', { block: { id: 'x' }, __err: 'not-found' }) })
    assert.equal(nf.status, 200)
    const nfb = nf.json() as { result: { isError: boolean; content: { text: string }[] } }
    assert.equal(nfb.result.isError, true)
    const nfJson = JSON.parse(nfb.result.content[0]!.text) as { ok: boolean; error: { code: string } }
    assert.equal(nfJson.ok, false)
    assert.equal(nfJson.error.code, 'not-found')
    assert.equal(audits[0]!.ok, false)
    assert.equal(audits[0]!.error, 'not-found')
    assert.equal(audits[0]!.command, 'core.api/get-block')

    const none = await call(port, { headers: AUTH, body: toolBody('qua_read', { block: { id: 'x' }, __null: true }) })
    assert.equal(none.status, 200)
    const noneB = none.json() as { result: { isError: boolean; content: { text: string }[] } }
    assert.equal(noneB.result.isError, true)
    const noneJson = JSON.parse(noneB.result.content[0]!.text) as { error: { code: string } }
    assert.equal(noneJson.error.code, 'renderer-unavailable')
    assert.equal(audits[1]!.error, 'renderer-unavailable')

    const unknown = await call(port, { headers: AUTH, body: toolBody('no_such_tool') })
    assert.equal(unknown.status, 200)
    const uB = unknown.json() as { result: { isError: boolean; content: { text: string }[] } }
    assert.equal(uB.result.isError, true)
    assert.equal((JSON.parse(uB.result.content[0]!.text) as { error: { code: string } }).error.code, 'unknown-tool')
    assert.equal(audits[2]!.command, 'no_such_tool')
    assert.equal(audits[2]!.error, 'unknown-tool')
    assert.equal(envelopes.length, 2, '未知工具不转发')
  })
})

test('per-run 临时 MCP token：read 只列只读工具并拒写；write 全量；都不能调 /v1/invoke；未知 token 401', async () => {
  const mcpTokens: Record<string, 'read' | 'write'> = { 'ep-read': 'read', 'ep-write': 'write' }
  await withServer(
    async (port, envelopes, audits) => {
      const readAuth = { authorization: 'Bearer ep-read', 'content-type': 'application/json' }
      const writeAuth = { authorization: 'Bearer ep-write', 'content-type': 'application/json' }
      const invokeBody = JSON.stringify({ command: 'core.api/insert-markdown', args: { markdown: 'x' } })

      const readInvoke = await call(port, { path: '/v1/invoke', headers: readAuth, body: invokeBody })
      assert.equal(readInvoke.status, 401)
      const writeInvoke = await call(port, { path: '/v1/invoke', headers: writeAuth, body: invokeBody })
      assert.equal(writeInvoke.status, 401)
      const unknown = await call(port, { headers: { authorization: 'Bearer ep-unknown' }, body: rpcBody('ping') })
      assert.equal(unknown.status, 401)
      assert.equal(envelopes.length, 0)

      const readList = await call(port, { headers: readAuth, body: rpcBody('tools/list', undefined, 2) })
      assert.equal(readList.status, 200)
      const readNames = (readList.json() as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name).sort()
      assert.deepEqual(readNames, ['qua_ask_user', 'qua_read', 'qua_search'])

      const writeList = await call(port, { headers: writeAuth, body: rpcBody('tools/list', undefined, 3) })
      assert.equal(writeList.status, 200)
      const writeNames = (writeList.json() as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
      assert.equal(writeNames.length, 7)
      assert.equal(writeNames.includes('qua_web_search'), false)
      assert.equal(writeNames.includes('qua_web_fetch'), false)

      // per-run token 调网页工具一律 forbidden + 审计，不进 webTools、不转发
      const webCall = await call(port, { headers: writeAuth, body: toolBody('qua_web_search', { query: 'x' }) })
      assert.equal(webCall.status, 200)
      const webBody = webCall.json() as { result: { isError: boolean; content: { text: string }[] } }
      assert.equal(webBody.result.isError, true)
      assert.equal((JSON.parse(webBody.result.content[0]!.text) as { error: { code: string } }).error.code, 'forbidden')
      assert.equal(audits.at(-1)!.command, 'qua_web_search')
      assert.equal(audits.at(-1)!.error, 'forbidden')

      const auditsBefore = audits.length
      const forbidden = await call(port, { headers: readAuth, body: toolBody('qua_insert', { action: 'page', name: 'P' }) })
      assert.equal(forbidden.status, 200)
      const fb = forbidden.json() as { result: { isError: boolean; content: { text: string }[] } }
      assert.equal(fb.result.isError, true)
      assert.deepEqual(JSON.parse(fb.result.content[0]!.text), {
        ok: false,
        error: { code: 'forbidden', message: 'read-only MCP token cannot call write tool' },
      })
      assert.equal(audits.length, auditsBefore + 1)
      const forbiddenAudit = audits[auditsBefore]!
      assert.equal(forbiddenAudit.ok, false)
      assert.equal(forbiddenAudit.error, 'forbidden')
      assert.equal(forbiddenAudit.command, 'qua_insert')
      assert.equal(envelopes.length, 0, '只读 token 不转发写工具')

      const readCall = await call(port, { headers: readAuth, body: toolBody('qua_search', { kind: 'page' }) })
      assert.equal((readCall.json() as { result: { isError: boolean } }).result.isError, false)
      assert.equal(envelopes.length, 1)

      const writeCall = await call(port, { headers: writeAuth, body: toolBody('qua_ensure_bogus') })
      assert.equal((writeCall.json() as { result: { isError: boolean } }).result.isError, true)
      const writeInsert = await call(port, { headers: writeAuth, body: toolBody('qua_insert', { action: 'page', name: 'P' }) })
      assert.equal((writeInsert.json() as { result: { isError: boolean } }).result.isError, false)
      assert.equal(envelopes.length, 2)
    },
    { mcpTokens },
  )
})

test('per-run 临时 MCP token：approval 全量可见、写工具逐次审批；拒绝 approval-denied 不转发，只读免审且不能调 /v1/invoke', async () => {
  const approvals: { token: string; info: { tool: string; args: Record<string, unknown> } }[] = []
  let allow = false
  const mcpTokens: Record<string, 'read' | 'approval' | 'write'> = { 'ep-approval': 'approval' }
  await withServer(
    async (port, envelopes, audits) => {
      const auth = { authorization: 'Bearer ep-approval', 'content-type': 'application/json' }
      const invoke = await call(port, {
        path: '/v1/invoke', headers: auth,
        body: JSON.stringify({ command: 'core.api/insert-markdown', args: { markdown: 'x' } }),
      })
      assert.equal(invoke.status, 401)

      const list = await call(port, { headers: auth, body: rpcBody('tools/list', undefined, 2) })
      assert.equal(list.status, 200)
      const approvalNames = (list.json() as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
      assert.equal(approvalNames.length, 7)
      assert.equal(approvalNames.includes('qua_web_search'), false)
      assert.equal(approvalNames.includes('qua_web_fetch'), false)

      const read = await call(port, { headers: auth, body: toolBody('qua_search', { kind: 'page' }) })
      assert.equal((read.json() as { result: { isError: boolean } }).result.isError, false)
      assert.equal(approvals.length, 0, '只读工具免审')
      assert.equal(envelopes.length, 1)

      const denied = await call(port, { headers: auth, body: toolBody('qua_insert', { action: 'page', name: 'P' }) })
      const deniedBody = denied.json() as { result: { isError: boolean; content: { text: string }[] } }
      assert.equal(deniedBody.result.isError, true)
      assert.equal((JSON.parse(deniedBody.result.content[0]!.text) as { error: { code: string } }).error.code, 'approval-denied')
      assert.equal(envelopes.length, 1, '拒绝后不转发')
      assert.deepEqual(approvals, [{ token: 'ep-approval', info: { tool: 'qua_insert', args: { action: 'page', name: 'P' } } }])
      assert.equal(audits.at(-1)!.error, 'approval-denied')

      allow = true
      const allowed = await call(port, { headers: auth, body: toolBody('qua_insert', { action: 'page', name: 'P' }) })
      assert.equal((allowed.json() as { result: { isError: boolean } }).result.isError, false)
      assert.equal(envelopes.length, 2)
      assert.equal(approvals.length, 2)
      assert.equal(approvals[1]!.token, 'ep-approval')
    },
    {
      mcpTokens,
      approveMcpWrite: async (token, info) => {
        approvals.push({ token, info })
        return allow
      },
    },
  )
})

test('/mcp：全局 token 仍可列/调网页工具；per-run token 隐藏且拒绝 qua_web_*，webTools 不按 run token 解析', async () => {
  const tokens: (string | undefined)[] = []
  await withServer(
    async (port, envelopes, audits) => {
      const globalAuth = { authorization: 'Bearer test-token', 'content-type': 'application/json' }
      const runAuth = { authorization: 'Bearer run-write', 'content-type': 'application/json' }
      const globalList = await call(port, { headers: globalAuth, body: rpcBody('tools/list', undefined, 2) })
      const globalNames = (globalList.json() as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
      assert.equal(globalNames.length, 9)
      assert.ok(globalNames.includes('qua_web_search'))
      const globalSearch = await call(port, { headers: globalAuth, body: toolBody('qua_web_search', { query: 'qua' }) })
      assert.equal((globalSearch.json() as { result: { isError: boolean } }).result.isError, false)

      const runList = await call(port, { headers: runAuth, body: rpcBody('tools/list', undefined, 3) })
      const runNames = (runList.json() as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
      assert.equal(runNames.length, 7)
      assert.equal(runNames.includes('qua_web_search'), false)
      assert.equal(runNames.includes('qua_web_fetch'), false)
      const runFetch = await call(port, { headers: runAuth, body: toolBody('qua_web_fetch', { url: 'https://example.test/' }) })
      const runBody = runFetch.json() as { result: { isError: boolean; content: { text: string }[] } }
      assert.equal(runBody.result.isError, true)
      assert.equal((JSON.parse(runBody.result.content[0]!.text) as { error: { code: string } }).error.code, 'forbidden')
      assert.equal(envelopes.length, 0)
      assert.ok(tokens.length >= 1 && tokens.every((token) => token === 'test-token'), '只有全局 token 解析 webTools；run token 不碰网页执行器')
      assert.equal(audits.at(-1)!.command, 'qua_web_fetch')
      assert.equal(audits.at(-1)!.ok, false)
      assert.equal(audits.at(-1)!.error, 'forbidden')
    },
    {
      mcpTokens: { 'run-write': 'write' },
      webTools: (token) => {
        tokens.push(token)
        return {
          search: async (query) => ({
            ok: true, provider: 'tavily', query: String(query),
            results: [{ title: 'Qua', url: 'https://qua.test/', snippet: 'notes' }], untrusted: true,
          }),
          fetch: async () => ({ ok: false, error: { code: 'blocked-host', message: 'blocked' } }),
        }
      },
    },
  )
})

test('/mcp：qua_ask_user 走请求 token 的交互提问通道，成功/取消回结构化结果；无通道或全局 token 回 renderer-unavailable', async () => {
  const tokens: (string | undefined)[] = []
  const seen: import('../src/core/ai/question.ts').AiQuestionRequest[] = []
  await withServer(
    async (port, envelopes, audits) => {
      const ok = await call(port, {
        headers: { authorization: 'Bearer run-approval', 'content-type': 'application/json' },
        body: toolBody('qua_ask_user', {
          questions: [{
            header: '目标',
            question: '整理哪个页面？',
            options: [{ label: 'A' }, { label: 'B' }],
            multiple: false,
            custom: true,
          }],
        }),
      })
      const okBody = ok.json() as { result: { isError: boolean; content: { text: string }[]; structuredContent: Record<string, unknown> } }
      assert.equal(okBody.result.isError, false)
      assert.equal(okBody.result.structuredContent.status, 'answered')
      assert.deepEqual(JSON.parse(okBody.result.content[0]!.text), {
        ok: true,
        status: 'answered',
        untrusted: true,
        answers: [{ questionIndex: 0, selected: ['A'], custom: '补充' }],
      })
      assert.deepEqual(tokens, ['run-approval'])
      assert.equal(seen[0]!.questions[0]!.header, '目标')
      assert.equal(envelopes.length, 0, '交互提问不转发渲染层命令')

      // 全局 token 走 askMcpQuestion 返回 unavailable（主进程无绑定 chat 窗口）
      const globalCall = await call(port, { headers: AUTH, body: toolBody('qua_ask_user', { question: '继续吗？' }) })
      const gb = globalCall.json() as { result: { isError: boolean; content: { text: string }[] } }
      assert.equal(gb.result.isError, true)
      assert.equal((JSON.parse(gb.result.content[0]!.text) as { error: { code: string } }).error.code, 'renderer-unavailable')
      assert.equal(tokens.at(-1), 'test-token')
      assert.equal(audits[0]!.command, 'qua_ask_user')
      assert.equal(audits[0]!.ok, true)
      assert.equal(audits[1]!.error, 'renderer-unavailable')
    },
    {
      mcpTokens: { 'run-approval': 'approval' },
      askMcpQuestion: (token, request) => {
        tokens.push(token)
        if (token === 'test-token') return { status: 'unavailable', message: 'no active chat window' }
        seen.push(request)
        return { status: 'answered', answers: [{ index: 0, selected: ['A'], custom: '补充' }] }
      },
    },
  )
  // 没配 askMcpQuestion 时直接 renderer-unavailable，不挂起
  await withServer(async (port, envelopes) => {
    const res = await call(port, { headers: AUTH, body: toolBody('qua_ask_user', { question: '继续吗？' }) })
    const body = res.json() as { result: { isError: boolean; content: { text: string }[] } }
    assert.equal(body.result.isError, true)
    assert.equal((JSON.parse(body.result.content[0]!.text) as { error: { code: string } }).error.code, 'renderer-unavailable')
    assert.equal(envelopes.length, 0)
  })
})

test('未知方法 JSON-RPC error；批量混排；坏 JSON 400；超限 413', async () => {
  await withServer(async (port, envelopes) => {
    const unknown = await call(port, { headers: AUTH, body: rpcBody('prompts/list', undefined, 9) })
    assert.equal(unknown.status, 200)
    const ub = unknown.json() as { jsonrpc: string; id: number; error: { code: number } }
    assert.equal(ub.jsonrpc, '2.0')
    assert.equal(ub.id, 9)
    assert.equal(ub.error.code, -32601)

    const batch = await call(port, {
      headers: AUTH,
      body: JSON.stringify([
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 5, method: 'ping' },
      ]),
    })
    assert.equal(batch.status, 200)
    const body = batch.json() as unknown[]
    assert.equal(body.length, 1)
    assert.equal((body[0] as { id: number }).id, 5)

    const bad = await call(port, { headers: AUTH, body: '{not json' })
    assert.equal(bad.status, 400)
    assert.equal((bad.json() as { error: { code: string } }).error.code, 'bad-json')

    const big = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'qua_insert', arguments: { action: 'markdown', markdown: 'x'.repeat(2 * 1024 * 1024 + 16) } },
    })
    const tooLarge = await call(port, { headers: AUTH, body: big })
    assert.equal(tooLarge.status, 413)
    assert.equal((tooLarge.json() as { error: { code: string } }).error.code, 'payload-too-large')
    assert.equal(envelopes.length, 0)
  })
})
