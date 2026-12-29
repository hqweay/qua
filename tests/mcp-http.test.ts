/**
 * /mcp HTTP 端点传输层验收：同一端口/token/Host 门禁、CORS、202 通知、initialize/
 * tools/list/tools/call 转发与审计、错误折成 MCP isError、未知方法协议错误、
 * per-run token 作用域与网页工具可见性、qua_ask_user 提问通道。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { createApiServer } from '../electron/api-server.ts'
import { MachineGateway, type MachineResolveInput } from '../electron/machine-gateway.ts'

const LIB = 'a'.repeat(32)
const OTHER = 'b'.repeat(32)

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
  libraryId: string | null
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

interface ServerMeta {
  targets: string[]
  resolveInputs: MachineResolveInput[]
}

async function withServer(
  fn: (port: number, envelopes: ForwardEnv[], audits: AuditEntry[], actions: (string | undefined)[], meta: ServerMeta) => Promise<void>,
  opts?: {
    logArgs?: boolean
    lastOpenedId?: string | null
    mcpTokens?: Record<string, 'read' | 'write' | {
      scope: 'read' | 'write'
      action?: string
      proposal?: boolean
      libraryId?: string
      updatePlan?: (plan: import('../src/core/ai/plan.ts').AiPlan | null) => boolean
    }>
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
  const actions: (string | undefined)[] = []
  const targets: string[] = []
  const resolveInputs: MachineResolveInput[] = []
  const machine = new MachineGateway({
    registry: () => ({
      libraries: [
        { id: LIB, dir: `/libs/${LIB}`, name: 'A' },
        { id: OTHER, dir: `/libs/${OTHER}`, name: 'B' },
      ],
      lastOpenedId: opts?.lastOpenedId === undefined ? LIB : opts.lastOpenedId,
    }),
    hosts: {
      forwardApi: async (libraryId, envelope, action) => {
        targets.push(libraryId)
        const env = envelope as ForwardEnv
        envelopes.push(env)
        actions.push(action)
        const args = env.args ?? {}
        if (args.__null) return null
        if (typeof args.__err === 'string') return { ok: false, error: { code: args.__err, message: 'm' } }
        return { ok: true, result: { exists: true, total: 1, matches: [], warnings: [] } }
      },
      forwardAssetPut: async () => null,
    },
  })
  const server = createApiServer({
    machine,
    token: () => 'test-token',
    audit: (e) => void audits.push(e),
    ...(opts?.mcpTokens
      ? {
          mcpToken: (token: string) => {
            const v = opts.mcpTokens?.[token]
            if (v === undefined) return null
            return typeof v === 'string' ? { scope: v } : v
          },
        }
      : {}),
    ...(opts?.webTools ? { webTools: opts.webTools } : {}),
    ...(opts?.askMcpQuestion ? { askMcpQuestion: opts.askMcpQuestion } : {}),
    ...(opts?.logArgs ? { logArgs: () => true } : {}),
  })
  // 通过 fork 观察解析入口：真实网关的 resolve 是纯函数，机器请求的记录由 hosts 侧给。
  const observed = {
    resolve: machine.resolve.bind(machine),
  }
  machine.resolve = (input) => {
    resolveInputs.push(input)
    return observed.resolve(input)
  }
  const port = await server.listen(0)
  try {
    await fn(port, envelopes, audits, actions, { targets, resolveInputs })
  } finally {
    await server.close()
  }
}

const rpcBody = (method: string, params?: unknown, id: number | string = 1) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })

const toolBody = (name: string, args: Record<string, unknown> = {}) =>
  rpcBody('tools/call', { name, arguments: args })

function errorCodeOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || !('error' in body)) return null
  const error = body.error
  if (typeof error !== 'object' || error === null || !('code' in error)) return null
  return typeof error.code === 'string' ? error.code : null
}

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
    assert.equal(listBody.result.tools.length, 17)
    assert.ok(listBody.result.tools.some((t) => t.name === 'qua_find_blocks'))
    assert.ok(listBody.result.tools.some((t) => t.name === 'qua_update_block'))
    assert.ok(listBody.result.tools.every((t) => t.inputSchema.type === 'object'))

    const ping = await call(port, { headers: AUTH, body: rpcBody('ping', undefined, 3) })
    assert.equal(ping.status, 200)
    assert.deepEqual((ping.json() as { result: unknown }).result, {})
    assert.equal(envelopes.length, 0, '协议方法不触发 forward')
    assert.equal(audits.length, 0, '协议方法不写 tool 审计')
  })
})

test('tools/call：一操作一工具直通转发 + 统一成功文本 + 审计 clientId=qua-mcp', async () => {
  await withServer(
    async (port, envelopes, audits) => {
      const search = await call(port, { headers: AUTH, body: toolBody('qua_find_blocks', { kind: 'page' }) })
      assert.equal(search.status, 200)
      const sb = search.json() as { result: { isError: boolean; content: { type: string; text: string }[] } }
      assert.equal(sb.result.isError, false)
      assert.match(sb.result.content[0]!.text, /"ok":true/)
      assert.match(sb.result.content[0]!.text, /"exists":true/)
      assert.equal(envelopes[0]!.command, 'core.api/find-blocks')
      assert.equal(envelopes[0]!.clientId, 'qua-mcp')
      assert.deepEqual(envelopes[0]!.args, { kind: 'page' })

      const ins = await call(port, { headers: AUTH, body: toolBody('qua_create_page', { name: 'P' }) })
      assert.equal(ins.status, 200)
      assert.equal(envelopes[1]!.command, 'core.api/create-page')
      assert.deepEqual(envelopes[1]!.args, { name: 'P' })

      const upd = await call(port, {
        headers: AUTH,
        body: toolBody('qua_move_block', { block: { id: 'b1' }, parent: { id: 'p1' } }),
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
    const nf = await call(port, { headers: AUTH, body: toolBody('qua_get_block', { block: { id: 'x' }, __err: 'not-found' }) })
    assert.equal(nf.status, 200)
    const nfb = nf.json() as { result: { isError: boolean; content: { text: string }[] } }
    assert.equal(nfb.result.isError, true)
    const nfJson = JSON.parse(nfb.result.content[0]!.text) as { ok: boolean; error: { code: string } }
    assert.equal(nfJson.ok, false)
    assert.equal(nfJson.error.code, 'not-found')
    assert.equal(audits[0]!.ok, false)
    assert.equal(audits[0]!.error, 'not-found')
    assert.equal(audits[0]!.command, 'core.api/get-block')

    const none = await call(port, { headers: AUTH, body: toolBody('qua_get_block', { block: { id: 'x' }, __null: true }) })
    const nb = none.json() as { result: { isError: boolean; content: { text: string }[] } }
    assert.equal(nb.result.isError, true)
    assert.equal((JSON.parse(nb.result.content[0]!.text) as { error: { code: string } }).error.code, 'host-unavailable')
    assert.equal(audits[1]!.error, 'host-unavailable')

    const unknown = await call(port, { headers: AUTH, body: toolBody('no_such_tool', {}) })
    assert.equal(unknown.status, 200)
    const ub = unknown.json() as { result: { isError: boolean; content: { text: string }[] } }
    assert.equal(ub.result.isError, true)
    assert.equal((JSON.parse(ub.result.content[0]!.text) as { error: { code: string } }).error.code, 'unknown-tool')
    assert.equal(audits[2]!.command, 'no_such_tool')
    assert.equal(envelopes.length, 2, '未知工具不转发')
  })
})

test('per-run 临时 MCP token：read 只列只读工具并拒写；write 全量业务工具；都不能调 /v1/invoke；未知 token 401', async () => {
  await withServer(
    async (port, envelopes, audits) => {
      const readAuth = { authorization: 'Bearer run-read', 'content-type': 'application/json' }
      const writeAuth = { authorization: 'Bearer run-write', 'content-type': 'application/json' }

      const readList = await call(port, { headers: readAuth, body: rpcBody('tools/list', undefined, 2) })
      const readNames = (readList.json() as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name).sort()
      assert.deepEqual(readNames, ['qua_ask_user', 'qua_find_blocks', 'qua_get_block', 'qua_render_markdown'])

      const forbidden = await call(port, { headers: readAuth, body: toolBody('qua_create_page', { name: 'P' }) })
      const fb = forbidden.json() as { result: { isError: boolean; content: { text: string }[] } }
      assert.equal(fb.result.isError, true)
      assert.equal((JSON.parse(fb.result.content[0]!.text) as { error: { code: string } }).error.code, 'forbidden')
      assert.equal(envelopes.length, 0)
      assert.equal(audits.at(-1)!.ok, false)
      assert.equal(audits.at(-1)!.error, 'forbidden')

      const readCall = await call(port, { headers: readAuth, body: toolBody('qua_find_blocks', { kind: 'page' }) })
      assert.equal((readCall.json() as { result: { isError: boolean } }).result.isError, false)
      assert.equal(envelopes.length, 1)

      const writeList = await call(port, { headers: writeAuth, body: rpcBody('tools/list', undefined, 3) })
      const writeNames = (writeList.json() as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
      assert.equal(writeNames.length, 15, '14 条业务工具 + qua_ask_user；web 仍被 per-run 隐藏')
      assert.equal(writeNames.includes('qua_web_search'), false)
      assert.equal(writeNames.includes('qua_update_block'), true)
      const writeCall = await call(port, { headers: writeAuth, body: toolBody('qua_create_page', { name: 'P' }) })
      assert.equal((writeCall.json() as { result: { isError: boolean } }).result.isError, false)

      for (const auth of [readAuth, writeAuth]) {
        const invoke = await call(port, {
          path: '/v1/invoke',
          headers: auth,
          body: JSON.stringify({ command: 'core.api/find-blocks', args: { kind: 'page' } }),
        })
        assert.equal(invoke.status, 401, 'per-run token 只对 /mcp 有效')
      }
      const unknownToken = await call(port, {
        headers: { authorization: 'Bearer nope', 'content-type': 'application/json' },
        body: rpcBody('ping', undefined, 4),
      })
      assert.equal(unknownToken.status, 401)
    },
    { mcpTokens: { 'run-read': 'read', 'run-write': 'write' } },
  )
})

test('/mcp：per-run token 的 run 是本次写的撤销动作（随转发带给渲染层）；guide 口径为本轮一条撤销', async () => {
  await withServer(
    async (port, envelopes, _audits, actions) => {
      const auth = { authorization: 'Bearer run-write', 'content-type': 'application/json' }
      const find = await call(port, { headers: auth, body: toolBody('qua_find_blocks', { kind: 'page' }) })
      assert.equal((find.json() as { result: { isError: boolean } }).result.isError, false)
      assert.equal(envelopes.length, 1)
      assert.deepEqual(actions, ['run-42'])
      const guide = await call(port, { headers: auth, body: rpcBody('resources/read', { uri: 'qua://guide' }, 2) })
      const guideBody = guide.json() as { result?: { contents?: { text?: string }[] } }
      assert.match(guideBody.result?.contents?.[0]?.text ?? '', /all writes in this run form one undo entry in the app/)
      const ext = await call(port, { headers: AUTH, body: rpcBody('resources/read', { uri: 'qua://guide' }, 2) })
      const extBody = ext.json() as { result?: { contents?: { text?: string }[] } }
      assert.match(extBody.result?.contents?.[0]?.text ?? '', /not added to Qua's local undo stack/)
      assert.deepEqual(actions, ['run-42'], '读 guide 不转发')
    },
    { mcpTokens: { 'run-write': { scope: 'write', action: 'run-42' } } },
  )
})

test('/mcp：需同意档 token 的 guide 说明本轮写为提案（待用户审阅后应用）', async () => {
  await withServer(
    async (port, envelopes, _audits, actions) => {
      const auth = { authorization: 'Bearer run-propose', 'content-type': 'application/json' }
      const guide = await call(port, { headers: auth, body: rpcBody('resources/read', { uri: 'qua://guide' }, 1) })
      const body = guide.json() as { result?: { contents?: { text?: string }[] } }
      assert.match(body.result?.contents?.[0]?.text ?? '', /staged as one proposal for this run/)
      const find = await call(port, { headers: auth, body: toolBody('qua_find_blocks', { kind: 'page' }) })
      assert.equal((find.json() as { result?: { isError?: boolean } }).result?.isError, false)
      assert.equal(envelopes.length, 1)
      assert.deepEqual(actions, ['run-p'])
    },
    { mcpTokens: { 'run-propose': { scope: 'write', action: 'run-p', proposal: true } } },
  )
})

test('/mcp：?library= 选目标库；非法/未知库 404 no-library；未知 query 400', async () => {
  await withServer(async (port, _envelopes, audits, _actions, meta) => {
    const other = await call(port, { path: `/mcp?library=${OTHER}`, headers: AUTH, body: toolBody('qua_find_blocks', { kind: 'page' }) })
    assert.equal(other.status, 200)
    assert.deepEqual(meta.targets, [OTHER])
    assert.equal(audits[0]!.libraryId, OTHER)

    const badOnce = await call(port, { path: '/mcp?library=bad', headers: AUTH, body: rpcBody('ping', undefined, 2) })
    assert.equal(badOnce.status, 404)
    assert.equal(errorCodeOf(badOnce.json()), 'no-library')

    const badQuery = await call(port, { path: '/mcp?foo=bar', headers: AUTH, body: rpcBody('ping', undefined, 3) })
    assert.equal(badQuery.status, 400)
    assert.equal(errorCodeOf(badQuery.json()), 'bad-args')

    const dflt = await call(port, { headers: AUTH, body: rpcBody('tools/list', undefined, 4) })
    assert.equal(dflt.status, 200)
    assert.deepEqual(meta.resolveInputs.at(-1), {})
    assert.equal(audits.length, 3, '解析失败各记一条失败审计，不进入 MCP 转发')
    assert.equal(audits[1]!.error, 'no-library')
    assert.equal(audits[1]!.libraryId, null)
    assert.equal(audits[2]!.error, 'bad-args')
  })
})

test('/mcp：per-run token 绑定库优先于 lastOpenedId；显式别的库 403 forbidden', async () => {
  await withServer(
    async (port, _envelopes, _audits, actions, meta) => {
      const runAuth = { authorization: 'Bearer run-bound', 'content-type': 'application/json' }
      const noQuery = await call(port, { headers: runAuth, body: toolBody('qua_find_blocks', { kind: 'page' }) })
      assert.equal(noQuery.status, 200)
      assert.deepEqual(meta.resolveInputs[0], { boundLibraryId: LIB })
      assert.deepEqual(meta.targets, [LIB])

      const mismatch = await call(port, {
        path: `/mcp?library=${OTHER}`,
        headers: runAuth,
        body: toolBody('qua_find_blocks', { kind: 'page' }),
      })
      assert.equal(mismatch.status, 403)
      assert.equal(errorCodeOf(mismatch.json()), 'forbidden')
      assert.deepEqual(meta.targets, [LIB], 'forbidden 不触达宿主')

      const matching = await call(port, {
        path: `/mcp?library=${LIB}`,
        headers: runAuth,
        body: toolBody('qua_find_blocks', { kind: 'page' }),
      })
      assert.equal(matching.status, 200)
      assert.deepEqual(meta.targets, [LIB, LIB])
      assert.deepEqual(actions, [undefined, undefined])
    },
    { lastOpenedId: OTHER, mcpTokens: { 'run-bound': { scope: 'write', libraryId: LIB } } },
  )
})

test('/mcp：qua_update_plan 只随显式活跃流令牌发现/调用；全局调用隐藏且失活回绝', async () => {
  const plans: unknown[] = []
  let active = true
  await withServer(async (port) => {
    const globalList = await call(port, { headers: AUTH, body: rpcBody('tools/list') })
    const globalNames = (globalList.json() as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name)
    assert.equal(globalNames.includes('qua_update_plan'), false)
    const globalCall = await call(port, { headers: AUTH, body: toolBody('qua_update_plan', { steps: [] }) })
    assert.equal((globalCall.json() as { result: { isError: boolean; structuredContent: { error: { code: string } } } }).result.structuredContent.error.code, 'plan-unavailable')

    const runAuth = { authorization: 'Bearer run-stream', 'content-type': 'application/json' }
    const runList = await call(port, { headers: runAuth, body: rpcBody('tools/list') })
    const runNames = (runList.json() as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name)
    assert.equal(runNames.includes('qua_update_plan'), true)
    const runCall = await call(port, { headers: runAuth, body: toolBody('qua_update_plan', { steps: [{ step: 'private step', status: 'completed' }] }) })
    assert.equal((runCall.json() as { result: { structuredContent: { ok: boolean } } }).result.structuredContent.ok, true)
    assert.equal(runCall.text.includes('private step'), false)
    assert.deepEqual(plans[0], { steps: [{ step: 'private step', status: 'completed' }] })
    active = false
    const staleCall = await call(port, { headers: runAuth, body: toolBody('qua_update_plan', { steps: [] }) })
    assert.equal((staleCall.json() as { result: { structuredContent: { error: { code: string } } } }).result.structuredContent.error.code, 'plan-unavailable')
    assert.equal(plans.length, 1)
  }, {
    mcpTokens: {
      'run-stream': {
        scope: 'write',
        updatePlan: (plan) => { if (!active) return false; plans.push(plan); return true },
      },
    },
  })
})

test('/mcp：全局 token 仍可列/调网页工具；per-run token 隐藏且拒绝 qua_web_*，webTools 不按 run token 解析', async () => {
  const tokens: (string | undefined)[] = []
  await withServer(
    async (port, envelopes, audits) => {
      const globalAuth = { authorization: 'Bearer test-token', 'content-type': 'application/json' }
      const runAuth = { authorization: 'Bearer run-write', 'content-type': 'application/json' }
      const globalList = await call(port, { headers: globalAuth, body: rpcBody('tools/list', undefined, 2) })
      const globalNames = (globalList.json() as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
      assert.equal(globalNames.length, 17)
      assert.ok(globalNames.includes('qua_web_search'))
      const globalSearch = await call(port, { headers: globalAuth, body: toolBody('qua_web_search', { query: 'qua' }) })
      assert.equal((globalSearch.json() as { result: { isError: boolean } }).result.isError, false)

      const runList = await call(port, { headers: runAuth, body: rpcBody('tools/list', undefined, 3) })
      const runNames = (runList.json() as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
      assert.equal(runNames.length, 15)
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
        headers: { authorization: 'Bearer run-write', 'content-type': 'application/json' },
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
      assert.deepEqual(tokens, ['run-write'])
      assert.equal(seen[0]!.questions[0]!.header, '目标')
      assert.equal(envelopes.length, 0, '交互提问不转发渲染层命令')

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
      mcpTokens: { 'run-write': 'write' },
      askMcpQuestion: (token, request) => {
        tokens.push(token)
        if (token === 'test-token') return { status: 'unavailable', message: 'no active chat window' }
        seen.push(request)
        return { status: 'answered', answers: [{ index: 0, selected: ['A'], custom: '补充' }] }
      },
    },
  )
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
      params: { name: 'qua_insert_markdown', arguments: { markdown: 'x'.repeat(2 * 1024 * 1024 + 16), parent: { alias: 'P' } } },
    })
    const tooLarge = await call(port, { headers: AUTH, body: big })
    assert.equal(tooLarge.status, 413)
    assert.equal((tooLarge.json() as { error: { code: string } }).error.code, 'payload-too-large')
    assert.equal(envelopes.length, 0)
  })
})
