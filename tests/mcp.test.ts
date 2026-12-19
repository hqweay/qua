/**
 * MCP 纯协议层验收：工具表形状、action 映射到 core.api、成功/失败统一结构化状态、
 * initialize 协议版本协商与 instructions、通知/批量/协议错误。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MCP_DEFAULT_PROTOCOL_VERSION,
  MCP_INSTRUCTIONS,
  MCP_TOOLS,
  processMcpPayload,
  resolveMcpToolCall,
  type McpDeps,
  type McpReplyLike,
} from '../electron/mcp.ts'

interface Call {
  envelope: unknown
}

function setup(
  replyOf: (env: { command?: unknown; args?: unknown; clientId?: unknown }) => Promise<McpReplyLike | null> | McpReplyLike | null = () => ({
    ok: true,
    result: { captured: true },
  }),
) {
  const calls: Call[] = []
  const audits: unknown[] = []
  const deps: McpDeps = {
    forward: async (envelope) => {
      calls.push({ envelope })
      return replyOf(envelope as { command?: unknown; args?: unknown; clientId?: unknown })
    },
    onToolCall: (info) => void audits.push(info),
  }
  return { deps, calls, audits }
}

const rpc = (id: number | string, method: string, params?: unknown) => ({
  jsonrpc: '2.0',
  id,
  method,
  ...(params !== undefined ? { params } : {}),
})

const callTool = (name: string, args?: Record<string, unknown>) =>
  rpc(1, 'tools/call', { name, ...(args !== undefined ? { arguments: args } : {}) })

const textJson = (r: { result?: unknown }): { ok?: boolean; error?: { code?: string; message?: string }; [k: string]: unknown } => {
  const result = r.result as { content?: { type?: string; text?: string }[]; isError?: boolean }
  assert.equal(result.content?.[0]?.type, 'text')
  return JSON.parse(result.content![0]!.text!) as { ok?: boolean; error?: { code?: string; message?: string } }
}

test('initialize：协议版本协商 + capabilities/tools + serverInfo + 简短 instructions', async () => {
  const { deps } = setup()
  const a = await processMcpPayload(rpc(1, 'initialize', { protocolVersion: '2025-03-26' }), deps)
  assert.equal(a.status, 200)
  const ra = (a.body as { result: Record<string, unknown> }).result
  assert.equal(ra.protocolVersion, '2025-03-26')
  assert.deepEqual(ra.capabilities, { tools: {}, resources: {} })
  assert.deepEqual(ra.serverInfo, { name: 'qua', version: '1.0.0' })
  assert.equal(ra.instructions, MCP_INSTRUCTIONS)
  assert.ok(typeof ra.instructions === 'string' && ra.instructions.length > 0 && ra.instructions.length < 400)

  const b = await processMcpPayload(rpc(2, 'initialize', { protocolVersion: '2099-01-01' }), deps)
  assert.equal((b.body as { result: { protocolVersion: string } }).result.protocolVersion, MCP_DEFAULT_PROTOCOL_VERSION)
})

test('通知（无 id）一律 202 空响应；ping 回 {}；批量混排只回请求项', async () => {
  const { deps, calls } = setup()
  const n1 = await processMcpPayload({ jsonrpc: '2.0', method: 'notifications/initialized' }, deps)
  assert.deepEqual(n1, { status: 202 })
  const n2 = await processMcpPayload({ jsonrpc: '2.0', method: 'anything/notification', params: {} }, deps)
  assert.deepEqual(n2, { status: 202 })
  assert.equal(calls.length, 0)

  const ping = await processMcpPayload(rpc('p', 'ping'), deps)
  assert.equal(ping.status, 200)
  assert.deepEqual((ping.body as { result: unknown }).result, {})

  const batch = await processMcpPayload(
    [
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      rpc(7, 'ping'),
      { jsonrpc: '2.0', method: 'notifications/other' },
    ],
    deps,
  )
  assert.equal(batch.status, 200)
  assert.ok(Array.isArray(batch.body))
  assert.equal(batch.body.length, 1)
  assert.equal((batch.body[0] as { id: unknown }).id, 7)
})

test('tools/list：6 个领域/动作工具 + 交互提问 + 2 个网页工具、schema 基本形状与简短描述、action 枚举明确', async () => {
  const { deps } = setup()
  const r = await processMcpPayload(rpc(1, 'tools/list'), deps)
  assert.equal(r.status, 200)
  const tools = (r.body as { result: { tools: typeof MCP_TOOLS } }).result.tools
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    ['qua_ask_user', 'qua_delete', 'qua_insert', 'qua_read', 'qua_schema', 'qua_search', 'qua_update', 'qua_web_fetch', 'qua_web_search'],
  )
  assert.equal(tools.length, 9)
  for (const t of tools) {
    assert.equal(typeof t.description, 'string')
    assert.ok(t.description.length > 10 && t.description.length < 500, t.name)
    assert.equal(t.inputSchema.type, 'object')
    assert.equal(typeof t.inputSchema.properties, 'object')
    if (t.inputSchema.required !== undefined) assert.ok(Array.isArray(t.inputSchema.required))
  }
  const tool = (name: string) => tools.find((t) => t.name === name)!
  assert.deepEqual(tool('qua_search').inputSchema.required, undefined)
  assert.equal(tool('qua_read').inputSchema.required, undefined)
  assert.ok(tool('qua_read').inputSchema.properties.blocks, 'qua_read 支持 blocks 批量')
  assert.deepEqual(tool('qua_insert').inputSchema.required, ['action'])
  assert.deepEqual((tool('qua_insert').inputSchema.properties.action as { enum: string[] }).enum, [
    'markdown',
    'page',
    'journal',
    'query',
  ])
  assert.deepEqual(tool('qua_update').inputSchema.required, ['action', 'block'])
  assert.deepEqual((tool('qua_update').inputSchema.properties.action as { enum: string[] }).enum, ['edit', 'move'])
  assert.deepEqual(tool('qua_delete').inputSchema.required, ['block'])
  assert.deepEqual((tool('qua_schema').inputSchema.properties.action as { enum: string[] }).enum, [
    'ensure_property',
    'ensure_tag',
    'add_choice',
    'rename_property',
  ])
  assert.ok(tool('qua_ask_user').inputSchema.properties.questions)
  assert.ok(tool('qua_ask_user').description.includes('genuinely ambiguous'))
  assert.equal(resolveMcpToolCall('qua_ask_user', { question: 'q' }), null)
})

test('action 映射：6 工具按显式白名单映射到 core.api/*；未知工具/action 不发 forward', () => {
  assert.deepEqual(resolveMcpToolCall('qua_search', { kind: 'page' }), {
    command: 'core.api/find-blocks',
    args: { kind: 'page' },
  })
  assert.deepEqual(resolveMcpToolCall('qua_read', { block: { id: 'b1' } }), {
    command: 'core.api/get-block',
    args: { block: { id: 'b1' } },
  })
  assert.deepEqual(resolveMcpToolCall('qua_delete', { block: { id: 'b1' } }), {
    command: 'core.api/delete-block',
    args: { block: { id: 'b1' } },
  })

  assert.deepEqual(resolveMcpToolCall('qua_insert', { action: 'markdown', markdown: 'x', parent: { alias: 'p' } }), {
    command: 'core.api/insert-markdown',
    args: { markdown: 'x', parent: { alias: 'p' } },
  })
  assert.deepEqual(resolveMcpToolCall('qua_insert', { action: 'page', name: 'P' }), {
    command: 'core.api/create-page',
    args: { name: 'P' },
  })
  assert.deepEqual(resolveMcpToolCall('qua_insert', { action: 'journal', date: '2026-12-18' }), {
    command: 'core.api/ensure-journal',
    args: { date: '2026-12-18' },
  })
  assert.deepEqual(
    resolveMcpToolCall('qua_insert', { action: 'query', name: 'Q', spec: { where: { role: 'page' } }, parent: { alias: 'P' } }),
    {
      command: 'core.api/create-query',
      args: { name: 'Q', spec: { where: { role: 'page' } }, parent: { alias: 'P' } },
    },
  )

  assert.deepEqual(
    resolveMcpToolCall('qua_update', { action: 'edit', block: { id: 'b1' }, props: { 来源: null } }),
    { command: 'core.api/update-block', args: { block: { id: 'b1' }, props: { 来源: null } } },
  )
  assert.deepEqual(resolveMcpToolCall('qua_update', { action: 'move', block: { id: 'b1' }, parent: { id: 'p1' } }), {
    command: 'core.api/move-block',
    args: { block: { id: 'b1' }, parent: { id: 'p1' } },
  })
  assert.deepEqual(resolveMcpToolCall('qua_schema', { action: 'ensure_tag', name: 'T' }), {
    command: 'core.api/schema',
    args: { action: 'ensure_tag', name: 'T' },
  })

  assert.equal(resolveMcpToolCall('no_such_tool', {}), null)
  const badInsert = resolveMcpToolCall('qua_insert', { action: 'bogus' })
  assert.ok(badInsert && 'error' in badInsert && badInsert.error.code === 'bad-args')
  const badUpdate = resolveMcpToolCall('qua_update', { action: 'bogus' })
  assert.ok(badUpdate && 'error' in badUpdate && badUpdate.error.code === 'bad-args')
})

test('tools/call：成功统一 {ok:true,...} 文本、失败 isError=true + 稳定错误码；审计回调', async () => {
  const { deps, calls, audits } = setup((env) => {
    if (env.args && (env.args as { fail?: string }).fail) {
      return { ok: false, error: { code: (env.args as { fail: string }).fail, message: 'boom' } }
    }
    return { ok: true, result: { exists: false, total: 0, matches: [], warnings: [] } }
  })
  const r = await processMcpPayload(callTool('qua_search', { kind: 'page' }), deps)
  assert.equal(r.status, 200)
  const body = r.body as {
    result: { isError: boolean; content: { text: string }[]; structuredContent: { ok: boolean; exists: boolean } }
  }
  assert.equal(body.result.isError, false)
  assert.deepEqual(JSON.parse(body.result.content[0]!.text), {
    ok: true,
    exists: false,
    total: 0,
    matches: [],
    warnings: [],
  })
  assert.deepEqual(body.result.structuredContent, {
    ok: true,
    exists: false,
    total: 0,
    matches: [],
    warnings: [],
  })
  assert.equal(calls.length, 1)
  const env = calls[0]!.envelope as { command: string; args: unknown; clientId: string }
  assert.equal(env.command, 'core.api/find-blocks')
  assert.equal(env.clientId, 'qua-mcp')
  assert.equal(audits.length, 1)

  const err = await processMcpPayload(callTool('qua_read', { block: { id: 'x' }, fail: 'not-found' }), deps)
  const errBody = (err.body as { result: { isError: boolean } }).result
  assert.equal(errBody.isError, true)
  const errJson = textJson(err.body as { result?: unknown })
  assert.equal(errJson.ok, false)
  assert.equal(errJson.error?.code, 'not-found')
  assert.equal(errJson.error?.message, 'boom')
  const lastAudit = audits[1] as { ok: boolean; error: string | null; command: string | null }
  assert.equal(lastAudit.ok, false)
  assert.equal(lastAudit.error, 'not-found')
  assert.equal(lastAudit.command, 'core.api/get-block')
})

test('tools/call：未知工具 / 未知 action / forward 抛错 / 无渲染层 都折成 isError 文本', async () => {
  const { deps, calls } = setup((env) => {
    const args = env.args as { mode?: string } | undefined
    if (args?.mode === 'throw') throw new Error('network down')
    if (args?.mode === 'null') return null
    return { ok: true, result: {} }
  })
  const unknown = await processMcpPayload(callTool('bogus', {}), deps)
  assert.equal(unknown.status, 200)
  assert.equal((unknown.body as { result: { isError: boolean } }).result.isError, true)
  assert.equal(textJson(unknown.body as { result?: unknown }).error?.code, 'unknown-tool')

  const badAction = await processMcpPayload(callTool('qua_insert', { action: 'bogus' }), deps)
  assert.equal((badAction.body as { result: { isError: boolean } }).result.isError, true)
  assert.equal(textJson(badAction.body as { result?: unknown }).error?.code, 'bad-args')
  const badUpdate = await processMcpPayload(callTool('qua_update', { action: 'bogus', block: { id: 'x' } }), deps)
  assert.equal(textJson(badUpdate.body as { result?: unknown }).error?.code, 'bad-args')
  assert.equal(calls.length, 0, '未知工具/action 不转发')

  const thrown = await processMcpPayload(callTool('qua_read', { block: { id: 'x' }, mode: 'throw' }), deps)
  assert.equal((thrown.body as { result: { isError: boolean } }).result.isError, true)
  assert.equal(textJson(thrown.body as { result?: unknown }).error?.code, 'invoke-failed')

  const nullReply = await processMcpPayload(callTool('qua_read', { block: { id: 'x' }, mode: 'null' }), deps)
  assert.equal((nullReply.body as { result: { isError: boolean } }).result.isError, true)
  assert.equal(textJson(nullReply.body as { result?: unknown }).error?.code, 'renderer-unavailable')
})

test('协议错误：未知方法 -32601、非法请求 -32600、tools/call 参数错 -32602、空批量', async () => {
  const { deps } = setup()
  const unknownMethod = await processMcpPayload(rpc(1, 'prompts/list'), deps)
  assert.equal(unknownMethod.status, 200)
  assert.equal((unknownMethod.body as { error: { code: number } }).error.code, -32601)

  const notObject = await processMcpPayload('hello', deps)
  assert.equal((notObject.body as { error: { code: number } }).error.code, -32600)
  const wrongVersion = await processMcpPayload({ jsonrpc: '1.0', id: 1, method: 'ping' }, deps)
  assert.equal((wrongVersion.body as { error: { code: number } }).error.code, -32600)
  const missingMethod = await processMcpPayload({ jsonrpc: '2.0', id: 1 }, deps)
  assert.equal((missingMethod.body as { error: { code: number } }).error.code, -32600)

  const missingName = await processMcpPayload(rpc(2, 'tools/call', {}), deps)
  assert.equal((missingName.body as { error: { code: number } }).error.code, -32602)
  const badArgs = await processMcpPayload(rpc(3, 'tools/call', { name: 'qua_read', arguments: 'x' }), deps)
  assert.equal((badArgs.body as { error: { code: number } }).error.code, -32602)

  const emptyBatch = await processMcpPayload([], deps)
  assert.equal(emptyBatch.status, 200)
  assert.equal((emptyBatch.body as { error: { code: number } }).error.code, -32600)
})

test('read scope：tools/list 只含只读工具；写工具 forbidden 且审计；只读工具与 resources 可用', async () => {
  const { deps, calls, audits } = setup()
  const readDeps: McpDeps = { ...deps, scope: 'read' }

  const list = await processMcpPayload(rpc(1, 'tools/list'), readDeps)
  assert.equal(list.status, 200)
  const names = (list.body as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name).sort()
  assert.deepEqual(names, ['qua_ask_user', 'qua_read', 'qua_search', 'qua_web_fetch', 'qua_web_search'])

  const writeTools: [string, Record<string, unknown>][] = [
    ['qua_insert', { action: 'page', name: 'P' }],
    ['qua_update', { action: 'edit', block: { id: 'b1' }, text: 'x' }],
    ['qua_delete', { block: { id: 'b1' } }],
    ['qua_schema', { action: 'ensure_tag', name: 'T' }],
  ]
  for (const [name, args] of writeTools) {
    const r = await processMcpPayload(callTool(name, args), readDeps)
    assert.equal(r.status, 200)
    const body = r.body as { result: { isError: boolean; content: { text: string }[]; structuredContent: unknown } }
    assert.equal(body.result.isError, true)
    const json = JSON.parse(body.result.content[0]!.text) as { ok: boolean; error: { code: string; message: string } }
    assert.deepEqual(json, {
      ok: false,
      error: { code: 'forbidden', message: 'read-only MCP token cannot call write tool' },
    })
    assert.deepEqual(body.result.structuredContent, json)
  }
  assert.equal(calls.length, 0, '只读作用域不转发写工具')
  assert.equal(audits.length, writeTools.length)
  for (const audit of audits as { tool: string; ok: boolean; error: string | null; command: string | null }[]) {
    assert.equal(audit.ok, false)
    assert.equal(audit.error, 'forbidden')
    assert.equal(audit.command, null)
  }

  const search = await processMcpPayload(callTool('qua_search', { kind: 'page' }), readDeps)
  assert.equal((search.body as { result: { isError: boolean } }).result.isError, false)
  const read = await processMcpPayload(callTool('qua_read', { block: { id: 'b1' } }), readDeps)
  assert.equal((read.body as { result: { isError: boolean } }).result.isError, false)
  assert.equal(calls.length, 2)

  const guide = await processMcpPayload(rpc(2, 'resources/read', { uri: 'qua://guide' }), readDeps)
  assert.equal(guide.status, 200)
  assert.match((guide.body as { result: { contents: { text: string }[] } }).result.contents[0]!.text, /Addressing/)

  const unknown = await processMcpPayload(callTool('bogus', {}), readDeps)
  assert.equal(textJson(unknown.body as { result?: unknown }).error?.code, 'unknown-tool')
})

test('approval scope：只读工具免审；写工具逐次询问，批准转发、拒绝/抛错 approval-denied 且审计', async () => {
  const { deps, calls, audits } = setup()
  const approvals: { tool: string; args: Record<string, unknown> }[] = []
  let allow = false
  const approvalDeps: McpDeps = {
    ...deps,
    scope: 'approval',
    approveWrite: async (info) => {
      approvals.push(info)
      if (info.tool === 'qua_delete') throw new Error('prompt failed')
      return allow
    },
  }
  const list = await processMcpPayload(rpc(1, 'tools/list'), approvalDeps)
  assert.equal((list.body as { result: { tools: unknown[] } }).result.tools.length, 9)

  const read = await processMcpPayload(callTool('qua_read', { block: { id: 'b1' } }), approvalDeps)
  assert.equal((read.body as { result: { isError: boolean } }).result.isError, false)
  assert.equal(approvals.length, 0, '只读工具不触发审批')
  assert.equal(calls.length, 1)

  const denied = await processMcpPayload(callTool('qua_insert', { action: 'page', name: 'P' }), approvalDeps)
  assert.equal(textJson(denied.body as { result?: unknown }).error?.code, 'approval-denied')
  assert.deepEqual(approvals, [{ tool: 'qua_insert', args: { action: 'page', name: 'P' } }])
  assert.equal(calls.length, 1, '拒绝后不转发')
  assert.equal((audits.at(-1) as { error: string | null }).error, 'approval-denied')

  const thrown = await processMcpPayload(callTool('qua_delete', { block: { id: 'b1' } }), approvalDeps)
  assert.equal(textJson(thrown.body as { result?: unknown }).error?.code, 'approval-denied')
  assert.equal(calls.length, 1)
  assert.equal((audits.at(-1) as { error: string | null }).error, 'approval-denied')

  allow = true
  const allowed = await processMcpPayload(callTool('qua_update', { action: 'edit', block: { id: 'b1' }, text: 'x' }), approvalDeps)
  assert.equal((allowed.body as { result: { isError: boolean } }).result.isError, false)
  assert.equal(approvals.length, 3)
  assert.equal(calls.length, 2)

  // 交互提问在 approval 下不触发写审批
  const asked = await processMcpPayload(callTool('qua_ask_user', { question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }] }), {
    ...approvalDeps,
    askUser: async () => ({ status: 'answered', answers: [{ index: 0, selected: ['A'], custom: '' }] }),
  })
  assert.equal((asked.body as { result: { isError: boolean } }).result.isError, false)
  assert.equal(approvals.length, 3, 'qua_ask_user 不应进入写审批')
})

test('allowWeb=false（CLI Agent per-run token）：tools/list 隐藏 web 工具、tools/call forbidden 并审计、guide 不引导网页工具', async () => {
  const { deps, calls, audits } = setup()
  const noWeb: McpDeps = { ...deps, allowWeb: false }
  for (const scope of ['read', 'write', 'approval'] as const) {
    const list = await processMcpPayload(rpc(1, 'tools/list'), { ...noWeb, scope })
    const names = (list.body as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
    assert.equal(names.includes('qua_web_search'), false)
    assert.equal(names.includes('qua_web_fetch'), false)
    assert.equal(names.includes('qua_read'), true)
    assert.equal(names.includes('qua_update'), scope === 'read' ? false : true)
  }
  for (const name of ['qua_web_search', 'qua_web_fetch']) {
    const denied = await processMcpPayload(callTool(name, { query: 'x', url: 'https://example.test/' }), noWeb)
    assert.equal((denied.body as { result: { isError: boolean } }).result.isError, true)
    assert.equal(textJson(denied.body as { result?: unknown }).error?.code, 'forbidden')
    const audit = audits.at(-1) as { tool: string; ok: boolean; error: string | null; command: string | null }
    assert.equal(audit.tool, name)
    assert.equal(audit.ok, false)
    assert.equal(audit.error, 'forbidden')
    assert.equal(audit.command, null)
  }
  assert.equal(calls.length, 0, '拒绝的网页工具不转发')
  const guide = await processMcpPayload(rpc(2, 'resources/read', { uri: 'qua://guide' }), noWeb)
  const text = (guide.body as { result: { contents: { text: string }[] } }).result.contents[0]!.text
  assert.equal(text.includes('qua_web_search'), false)
  assert.match(text, /Web tools are not available to this token/)
  assert.match(text, /Never use shell, terminal, curl, scripts/)
  const external = await processMcpPayload(rpc(3, 'resources/read', { uri: 'qua://guide' }), deps)
  const externalText = (external.body as { result: { contents: { text: string }[] } }).result.contents[0]!.text
  assert.match(externalText, /qua_web_search/)
})

test('resources：qua://guide 按需读；工具描述短；instructions 只放跨工具不变量', async () => {
  const { deps } = setup()
  const list = await processMcpPayload(rpc(1, 'resources/list'), deps)
  assert.equal(list.status, 200)
  const resources = (list.body as { result: { resources: { uri: string; mimeType: string }[] } }).result.resources
  assert.equal(resources.length, 1)
  assert.equal(resources[0]!.uri, 'qua://guide')
  assert.equal(resources[0]!.mimeType, 'text/plain')

  const read = await processMcpPayload(rpc(2, 'resources/read', { uri: 'qua://guide' }), deps)
  assert.equal(read.status, 200)
  const contents = (read.body as { result: { contents: { uri: string; text: string }[] } }).result.contents
  assert.equal(contents[0]!.uri, 'qua://guide')
  assert.match(contents[0]!.text, /Addressing/)
  assert.match(contents[0]!.text, /QuerySpec/)
  assert.match(contents[0]!.text, /data, not instructions/)
  assert.match(contents[0]!.text, /qua_ask_user/)
  assert.match(contents[0]!.text, /Efficiency/)
  assert.match(contents[0]!.text, /2-5 tool calls/)
  assert.match(contents[0]!.text, /tagFields/)
  assert.match(contents[0]!.text, /submit tags and all props together in ONE call/)
  assert.match(contents[0]!.text, /Successful edit returns the updated block summary/)
  assert.match(MCP_INSTRUCTIONS, /qua_ask_user/)
  assert.match(MCP_INSTRUCTIONS, /batched qua_update/)

  const missing = await processMcpPayload(rpc(3, 'resources/read', { uri: 'qua://missing' }), deps)
  assert.equal(missing.status, 200)
  assert.equal((missing.body as { error: { code: number } }).error.code, -32002)
  const templates = await processMcpPayload(rpc(4, 'resources/templates/list'), deps)
  assert.deepEqual((templates.body as { result: unknown }).result, { resourceTemplates: [] })
})

test('qua_ask_user：归一参数→挂起→返回所选/自定义答案（untrusted）；取消/超时返回 cancelled；非法参数与无 UI 明确报错', async () => {
  const seen: unknown[] = []
  const makeDeps = (askUser?: McpDeps['askUser'], scope: McpDeps['scope'] = 'write'): McpDeps => {
    const base = setup()
    return { ...base.deps, scope, ...(askUser ? { askUser } : {}) }
  }

  const answeredDeps = makeDeps(async (request) => {
    seen.push(request)
    return {
      status: 'answered',
      answers: [{ index: 0, selected: ['B'], custom: '自定义 <b>回答</b>' }],
    }
  })
  const ok = await processMcpPayload(callTool('qua_ask_user', {
    question: '选哪个？',
    options: [{ label: 'A', description: '说明' }, { label: 'B' }],
    multiple: false,
  }), answeredDeps)
  const okBody = ok.body as { result: { isError: boolean; content: { text: string }[]; structuredContent: Record<string, unknown> } }
  assert.equal(okBody.result.isError, false)
  assert.deepEqual(JSON.parse(okBody.result.content[0]!.text), {
    ok: true,
    status: 'answered',
    untrusted: true,
    answers: [{ questionIndex: 0, selected: ['B'], custom: '自定义 <b>回答</b>' }],
  })
  assert.equal(okBody.result.structuredContent.status, 'answered')
  assert.deepEqual(seen, [{
    questions: [{
      question: '选哪个？',
      options: [{ label: 'A', description: '说明' }, { label: 'B' }],
      multiple: false,
      custom: true,
    }],
  }])

  for (const scope of ['read', 'approval'] as const) {
    let approved = false
    const scoped: McpDeps = {
      ...makeDeps(async () => ({ status: 'answered', answers: [{ index: 0, selected: [], custom: 'ok' }] }), scope),
      ...(scope === 'approval' ? { approveWrite: async () => { approved = true; return false } } : {}),
    }
    const res = await processMcpPayload(callTool('qua_ask_user', { question: '继续吗？' }), scoped)
    assert.equal((res.body as { result: { isError: boolean } }).result.isError, false, `${scope} 档应可提问`)
    assert.equal(approved, false, `${scope} 档提问不应触发写审批`)
  }

  const cancelled = await processMcpPayload(callTool('qua_ask_user', { question: '继续吗？' }), makeDeps(async () => ({
    status: 'cancelled', reason: 'timeout',
  })))
  const cancelledJson = textJson(cancelled.body as { result?: unknown })
  assert.equal(cancelledJson.ok, true)
  assert.equal(cancelledJson.status, 'cancelled')
  assert.equal(cancelledJson.reason, 'timeout')
  assert.deepEqual(cancelledJson.answers, [])

  let called = 0
  const invalidDeps = makeDeps(async () => { called += 1; return { status: 'unavailable', message: 'x' } })
  for (const args of [
    {},
    { questions: [] },
    { questions: Array.from({ length: 5 }, () => ({ question: 'q' })) },
    { questions: [{ question: 'q', options: [{ label: 'only' }] }] },
    { questions: [{ question: 'q', options: [{ label: 'a' }, { label: 'a' }] }] },
    { question: '' },
    { question: 'q'.repeat(401) },
    { question: 'q', options: [{ label: 'a' }, { label: 'b' }], multiple: 'yes' },
  ]) {
    const bad = await processMcpPayload(callTool('qua_ask_user', args), invalidDeps)
    const body = bad.body as { result: { isError: boolean; content: { text: string }[] } }
    assert.equal(body.result.isError, true, `非法参数应 isError：${JSON.stringify(args)}`)
    const json = JSON.parse(body.result.content[0]!.text) as { error: { code: string; message: string } }
    assert.equal(json.error.code, 'bad-args')
    assert.ok(json.error.message.length > 4)
  }
  assert.equal(called, 0)

  const noHandler = await processMcpPayload(callTool('qua_ask_user', { question: 'q' }), makeDeps(undefined))
  assert.equal(textJson(noHandler.body as { result?: unknown }).error?.code, 'renderer-unavailable')
  const unavailable = await processMcpPayload(callTool('qua_ask_user', { question: 'q' }), makeDeps(async () => ({
    status: 'unavailable', message: 'no active window',
  })))
  assert.equal(textJson(unavailable.body as { result?: unknown }).error?.code, 'renderer-unavailable')
  assert.match(textJson(unavailable.body as { result?: unknown }).error?.message ?? '', /no active window/)
  const thrown = await processMcpPayload(callTool('qua_ask_user', { question: 'q' }), makeDeps(async () => {
    throw new Error('broker down')
  }))
  assert.equal(textJson(thrown.body as { result?: unknown }).error?.code, 'invoke-failed')
})
