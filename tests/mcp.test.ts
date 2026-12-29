/**
 * MCP 纯协议层验收：契约投影的工具表、tools/call 统一结构化回执、作用域与 allowWeb
 * 过滤、initialize 版本协商/instructions、通知/批量/协议错误、guide 与 ask_user。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MCP_DEFAULT_PROTOCOL_VERSION,
  MCP_GUIDE,
  MCP_INSTRUCTIONS,
  MCP_TOOLS,
  processMcpPayload,
  type McpDeps,
  type McpReplyLike,
} from '../electron/mcp.ts'
import { API_COMMAND_OPS, apiOpForMcpTool, mcpToolNameOfCommand } from '../src/core/api/contract.ts'

function setup(
  replyOf: (env: { command?: unknown; args?: unknown; clientId?: unknown }) => Promise<McpReplyLike | null> | McpReplyLike | null = () => ({
    ok: true,
    result: { captured: true },
  }),
) {
  const calls: { envelope: unknown }[] = []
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

const callTool = (name: string, args?: Record<string, unknown>, id: number | string = 1) =>
  rpc(id, 'tools/call', { name, ...(args !== undefined ? { arguments: args } : {}) })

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

test('tools/list：从契约生成一操作一工具（14 业务工具 + 3 宿主工具），仅 HTTP 的 propose-run / read-asset 不进', async () => {
  const { deps } = setup()
  const r = await processMcpPayload(rpc(1, 'tools/list'), deps)
  assert.equal(r.status, 200)
  const tools = (r.body as { result: { tools: typeof MCP_TOOLS } }).result.tools
  const mcpCommands = API_COMMAND_OPS.filter((op) => op.expose.mcp)
  assert.equal(mcpCommands.length, 14)
  assert.equal(mcpCommands.some((op) => op.command === 'core.api/propose-run'), false)
  assert.equal(mcpCommands.some((op) => op.command === 'core.api/read-asset'), false)
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    [...mcpCommands.map((op) => mcpToolNameOfCommand(op.command)), 'qua_ask_user', 'qua_web_fetch', 'qua_web_search'].sort(),
  )
  assert.equal(tools.length, 17)
  for (const t of tools) {
    assert.equal(typeof t.description, 'string')
    assert.ok(t.description.length > 10 && t.description.length < 700, t.name)
    assert.equal(t.inputSchema.type, 'object')
    assert.equal(typeof t.inputSchema.properties, 'object')
    if (t.inputSchema.required !== undefined) assert.ok(Array.isArray(t.inputSchema.required))
  }
  const tool = (name: string) => tools.find((t) => t.name === name)!
  assert.deepEqual(tool('qua_find_blocks').inputSchema.required, undefined)
  assert.ok(tool('qua_get_block').inputSchema.properties.blocks, 'qua_get_block 支持 blocks 批量')
  assert.ok(tool('qua_get_block').inputSchema.properties.tags, 'qua_get_block 支持 tags')
  assert.deepEqual(tool('qua_insert_markdown').inputSchema.required, ['markdown', 'parent'])
  assert.deepEqual(tool('qua_update_block').inputSchema.required, ['block'])
  assert.deepEqual(tool('qua_delete_block').inputSchema.required, ['block'])
  assert.deepEqual(tool('qua_ensure_property').inputSchema.required, ['label', 'kind'])
  assert.deepEqual(tool('qua_ensure_tag').inputSchema.required, ['name'])
  assert.deepEqual(tool('qua_add_choice').inputSchema.required, ['property', 'label'])
  assert.deepEqual(tool('qua_rename_property').inputSchema.required, ['property', 'label'])
  assert.ok(tool('qua_ask_user').inputSchema.properties.questions)
  assert.ok(tool('qua_ask_user').description.includes('genuinely ambiguous'))
  assert.equal(apiOpForMcpTool('qua_schema'), undefined)
  assert.equal(apiOpForMcpTool('qua_insert'), undefined)
  assert.equal(apiOpForMcpTool('qua_update'), undefined)
  assert.deepEqual(MCP_TOOLS.map((t) => t.name), tools.map((t) => t.name))
})

test('qua_update_plan：仅显式计划能力可见；整份校验与替换、不回显内容，空步骤清空，取消/失活时拒绝', async () => {
  const base = setup()
  const hiddenList = await processMcpPayload(rpc(1, 'tools/list'), base.deps)
  assert.equal((hiddenList.body as { result: { tools: { name: string }[] } }).result.tools.some(t => t.name === 'qua_update_plan'), false)
  const hiddenGuide = await processMcpPayload(rpc(1, 'resources/read', { uri: 'qua://guide' }), base.deps)
  assert.equal((hiddenGuide.body as { result: { contents: { text: string }[] } }).result.contents[0]!.text.includes('qua_update_plan'), false)
  const hiddenCall = await processMcpPayload(callTool('qua_update_plan', { steps: [{ step: 'private plan', status: 'pending' }] }), base.deps)
  assert.equal(textJson(hiddenCall.body as { result?: unknown }).error?.code, 'plan-unavailable')
  assert.equal(JSON.stringify(hiddenCall.body).includes('private plan'), false)

  const events: unknown[] = []
  const audit: unknown[] = []
  const planDeps: McpDeps = {
    ...base.deps,
    updatePlan: (plan) => { events.push(plan); return true },
    onToolCall: (info) => audit.push(info),
  }
  const list = await processMcpPayload(rpc(2, 'tools/list'), planDeps)
  const tool = (list.body as { result: { tools: { name: string; inputSchema: { required?: string[] } }[] } }).result.tools.find(t => t.name === 'qua_update_plan')
  assert.deepEqual(tool?.inputSchema.required, ['steps'])
  const planGuide = await processMcpPayload(rpc(2, 'resources/read', { uri: 'qua://guide' }), planDeps)
  assert.ok((planGuide.body as { result: { contents: { text: string }[] } }).result.contents[0]!.text.includes('qua_update_plan'))
  const supplied = { steps: [
    { step: 'Read contract', status: 'completed' },
    { step: 'Run tests', status: 'in_progress' },
  ], explanation: 'Private explanation' }
  const updated = await processMcpPayload(callTool('qua_update_plan', supplied), planDeps)
  assert.equal(textJson(updated.body as { result?: unknown }).ok, true)
  assert.deepEqual(events[0], supplied)
  assert.equal(JSON.stringify(updated.body).includes('Private explanation'), false)

  const cleared = await processMcpPayload(callTool('qua_update_plan', { steps: [], explanation: 'Done' }), planDeps)
  assert.equal(textJson(cleared.body as { result?: unknown }).ok, true)
  assert.equal(events[1], null, 'empty snapshot explicitly clears')
  assert.deepEqual((audit.at(-1) as { args: unknown }).args, {}, 'plan content never reaches audit args')

  for (const bad of [
    { steps: [{ step: 'secret malformed', status: 'almost' }] },
    { steps: [{ step: 'secret extra', status: 'pending', hidden: true }] },
    { steps: [] , explanation: 'x'.repeat(4001) },
    { steps: [{ step: 'secret extra key', status: 'pending' }], extra: true },
  ]) {
    const rejected = await processMcpPayload(callTool('qua_update_plan', bad), planDeps)
    assert.equal(textJson(rejected.body as { result?: unknown }).error?.code, 'bad-args')
    assert.equal(JSON.stringify(rejected.body).includes('secret'), false)
  }
  assert.equal(events.length, 2, 'invalid snapshots never publish')

  const cancelled = await processMcpPayload(callTool('qua_update_plan', { steps: [] }), { ...planDeps, updatePlan: () => false })
  assert.equal(textJson(cancelled.body as { result?: unknown }).error?.code, 'plan-unavailable')
  const otherCallerList = await processMcpPayload(rpc(3, 'tools/list'), { ...planDeps, updatePlan: undefined })
  assert.equal((otherCallerList.body as { result: { tools: { name: string }[] } }).result.tools.some(t => t.name === 'qua_update_plan'), false)
})

test('tools/call：直通 core.api/*（无 action 分派）；成功统一 {ok:true,...} 文本、失败 isError=true + 稳定错误码；审计', async () => {
  const { deps, calls, audits } = setup((env) => {
    if (env.args && (env.args as { fail?: string }).fail) {
      return { ok: false, error: { code: (env.args as { fail: string }).fail, message: 'boom' } }
    }
    return { ok: true, result: { exists: false, total: 0, matches: [], warnings: [] } }
  })
  const r = await processMcpPayload(callTool('qua_find_blocks', { kind: 'page' }), deps)
  assert.equal(r.status, 200)
  const body = r.body as {
    result: { isError: boolean; content: { text: string }[]; structuredContent: { ok: boolean; exists: boolean } }
  }
  assert.equal(body.result.isError, false)
  assert.deepEqual(JSON.parse(body.result.content[0]!.text), { ok: true, exists: false, total: 0, matches: [], warnings: [] })
  assert.deepEqual(body.result.structuredContent, { ok: true, exists: false, total: 0, matches: [], warnings: [] })
  assert.equal(calls.length, 1)
  const env = calls[0]!.envelope as { command: string; args: unknown; clientId: string }
  assert.equal(env.command, 'core.api/find-blocks')
  assert.equal(env.clientId, 'qua-mcp')
  assert.deepEqual(env.args, { kind: 'page' })
  assert.equal(audits.length, 1)

  const page = await processMcpPayload(callTool('qua_create_page', { name: 'P' }), deps)
  assert.equal((page.body as { result: { isError: boolean } }).result.isError, false)
  assert.deepEqual((calls[1]!.envelope as { command: string }).command, 'core.api/create-page')
  const moved = await processMcpPayload(callTool('qua_move_block', { block: { id: 'b1' }, parent: { id: 'p1' } }), deps)
  assert.equal((moved.body as { result: { isError: boolean } }).result.isError, false)
  assert.deepEqual((calls[2]!.envelope as { command: string }).command, 'core.api/move-block')

  const err = await processMcpPayload(callTool('qua_get_block', { block: { id: 'x' }, fail: 'not-found' }), deps)
  const errBody = (err.body as { result: { isError: boolean } }).result
  assert.equal(errBody.isError, true)
  const errJson = textJson(err.body as { result?: unknown })
  assert.equal(errJson.ok, false)
  assert.equal(errJson.error?.code, 'not-found')
  assert.equal(errJson.error?.message, 'boom')
  const lastAudit = audits.at(-1) as { ok: boolean; error: string | null; command: string | null }
  assert.equal(lastAudit.ok, false)
  assert.equal(lastAudit.error, 'not-found')
  assert.equal(lastAudit.command, 'core.api/get-block')
})

test('tools/call：未知工具 / forward 抛错 / 宿主不可达 都折成 isError 文本，不转发未知工具', async () => {
  const { deps, calls } = setup((env) => {
    const args = env.args as { mode?: string } | undefined
    if (args?.mode === 'throw') throw new Error('network down')
    if (args?.mode === 'null') return { ok: false, error: { code: 'host-unavailable', message: 'library host unavailable' } }
    return { ok: true, result: {} }
  })
  const unknown = await processMcpPayload(callTool('bogus', {}), deps)
  assert.equal(unknown.status, 200)
  assert.equal((unknown.body as { result: { isError: boolean } }).result.isError, true)
  assert.equal(textJson(unknown.body as { result?: unknown }).error?.code, 'unknown-tool')
  assert.equal(calls.length, 0, '未知工具不转发')

  const thrown = await processMcpPayload(callTool('qua_get_block', { block: { id: 'x' }, mode: 'throw' }), deps)
  assert.equal((thrown.body as { result: { isError: boolean } }).result.isError, true)
  assert.equal(textJson(thrown.body as { result?: unknown }).error?.code, 'invoke-failed')

  const nullReply = await processMcpPayload(callTool('qua_get_block', { block: { id: 'x' }, mode: 'null' }), deps)
  assert.equal((nullReply.body as { result: { isError: boolean } }).result.isError, true)
  assert.equal(textJson(nullReply.body as { result?: unknown }).error?.code, 'host-unavailable')
})

test('协议错误：未知方法 -32601、非法请求 -32600、tools/call 参数错 -32602、空批量', async () => {
  const { deps } = setup()
  const unknownMethod = await processMcpPayload(rpc(1, 'prompts/list'), deps)
  assert.equal((unknownMethod.body as { error: { code: number } }).error.code, -32601)

  const notObject = await processMcpPayload('hello', deps)
  assert.equal((notObject.body as { error: { code: number } }).error.code, -32600)
  const wrongVersion = await processMcpPayload({ jsonrpc: '1.0', id: 1, method: 'ping' }, deps)
  assert.equal((wrongVersion.body as { error: { code: number } }).error.code, -32600)
  const missingMethod = await processMcpPayload({ jsonrpc: '2.0', id: 1 }, deps)
  assert.equal((missingMethod.body as { error: { code: number } }).error.code, -32600)

  const missingName = await processMcpPayload(rpc(2, 'tools/call', {}), deps)
  assert.equal((missingName.body as { error: { code: number } }).error.code, -32602)
  const badArgs = await processMcpPayload(rpc(3, 'tools/call', { name: 'qua_get_block', arguments: 'x' }), deps)
  assert.equal((badArgs.body as { error: { code: number } }).error.code, -32602)

  const emptyBatch = await processMcpPayload([], deps)
  assert.equal(emptyBatch.status, 200)
  assert.equal((emptyBatch.body as { error: { code: number } }).error.code, -32600)
})

test('read scope：tools/list 只含 read 能力工具；写工具按契约 capability 拒绝且审计', async () => {
  const { deps, calls, audits } = setup()
  const readDeps: McpDeps = { ...deps, scope: 'read' }

  const list = await processMcpPayload(rpc(1, 'tools/list'), readDeps)
  assert.equal(list.status, 200)
  const names = (list.body as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name).sort()
  assert.deepEqual(names, ['qua_ask_user', 'qua_find_blocks', 'qua_get_block', 'qua_render_markdown', 'qua_web_fetch', 'qua_web_search'])

  const writeOps = API_COMMAND_OPS.filter((op) => op.expose.mcp && op.capability === 'write')
  for (const op of writeOps) {
    const name = mcpToolNameOfCommand(op.command)
    const r = await processMcpPayload(callTool(name, {}), readDeps)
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
  assert.equal(audits.length, writeOps.length)

  const search = await processMcpPayload(callTool('qua_find_blocks', { kind: 'page' }), readDeps)
  assert.equal((search.body as { result: { isError: boolean } }).result.isError, false)
  const read = await processMcpPayload(callTool('qua_get_block', { block: { id: 'b1' } }), readDeps)
  assert.equal((read.body as { result: { isError: boolean } }).result.isError, false)
  assert.equal(calls.length, 2)

  const guide = await processMcpPayload(rpc(2, 'resources/read', { uri: 'qua://guide' }), readDeps)
  assert.match((guide.body as { result: { contents: { text: string }[] } }).result.contents[0]!.text, /Addressing/)

  const unknown = await processMcpPayload(callTool('bogus', {}), readDeps)
  assert.equal(textJson(unknown.body as { result?: unknown }).error?.code, 'unknown-tool')
})

test('allowWeb=false（CLI Agent per-run token）：tools/list 隐藏 web 工具、tools/call forbidden 并审计、guide 不引导网页工具', async () => {
  const { deps, calls, audits } = setup()
  const noWeb: McpDeps = { ...deps, allowWeb: false }
  for (const scope of ['read', 'write'] as const) {
    const list = await processMcpPayload(rpc(1, 'tools/list'), { ...noWeb, scope })
    const names = (list.body as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
    assert.equal(names.includes('qua_web_search'), false)
    assert.equal(names.includes('qua_web_fetch'), false)
    assert.equal(names.includes('qua_get_block'), true)
    assert.equal(names.includes('qua_update_block'), scope === 'read' ? false : true)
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
  assert.equal(MCP_GUIDE.includes('qua_web_search'), true)
})

test('undoAction（应用内 CLI Agent 一轮）：guide 说本轮的写合成一条撤销；forward 带 action', async () => {
  const calls: { envelope: unknown; action?: string }[] = []
  const deps: McpDeps = {
    forward: async (envelope, action) => {
      calls.push({ envelope, action })
      return { ok: true, result: { exists: true, total: 0, matches: [], warnings: [] } }
    },
    undoAction: 'run-9',
  }
  const guide = await processMcpPayload(rpc(2, 'resources/read', { uri: 'qua://guide' }), deps)
  const guideBody = guide.body as { result?: { contents?: { text?: string }[] } }
  assert.match(guideBody.result?.contents?.[0]?.text ?? '', /all writes in this run form one undo entry in the app/)
  const find = await processMcpPayload(callTool('qua_find_blocks', { kind: 'page' }), deps)
  const findBody = find.body as { result?: { isError?: boolean } }
  assert.equal(findBody.result?.isError, false)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.action, 'run-9')
  const external = setup()
  const extGuide = await processMcpPayload(rpc(2, 'resources/read', { uri: 'qua://guide' }), external.deps)
  const extBody = extGuide.body as { result?: { contents?: { text?: string }[] } }
  assert.match(extBody.result?.contents?.[0]?.text ?? '', /not added to Qua's local undo stack/)
})

test('proposal（需同意档）：guide 说明本轮写为提案，forward 仍带 action', async () => {
  const calls: { envelope: unknown; action?: string }[] = []
  const deps: McpDeps = {
    forward: async (envelope, action) => {
      calls.push({ envelope, action })
      return { ok: true, result: { exists: true, total: 0, matches: [], warnings: [] } }
    },
    undoAction: 'run-7',
    proposal: true,
  }
  const guide = await processMcpPayload(rpc(2, 'resources/read', { uri: 'qua://guide' }), deps)
  const body = guide.body as { result?: { contents?: { text?: string }[] } }
  assert.match(body.result?.contents?.[0]?.text ?? '', /staged as one proposal for this run/)
  const find = await processMcpPayload(callTool('qua_find_blocks', { kind: 'page' }), deps)
  assert.equal((find.body as { result?: { isError?: boolean } }).result?.isError, false)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.action, 'run-7')
})

test('resources：qua://guide 按需读；工具行按契约生成；instructions 只放跨工具不变量', async () => {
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
  const text = contents[0]!.text
  assert.match(text, /Addressing/)
  assert.match(text, /QuerySpec/)
  assert.match(text, /data, not instructions/)
  assert.match(text, /qua_ask_user/)
  assert.match(text, /Efficiency/)
  assert.match(text, /2-5 tool calls/)
  assert.match(text, /tagFields/)
  assert.match(text, /submit tags and all props together in ONE call/)
  assert.match(text, /Successful edit returns the updated block summary/)
  for (const op of API_COMMAND_OPS.filter((o) => o.expose.mcp)) {
    assert.ok(text.includes(mcpToolNameOfCommand(op.command)), `guide 含 ${op.command} 的生成工具行`)
  }
  assert.match(MCP_INSTRUCTIONS, /qua_ask_user/)
  assert.match(MCP_INSTRUCTIONS, /batched qua_update_block/)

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

  for (const scope of ['read', 'write'] as const) {
    const scoped = makeDeps(async () => ({ status: 'answered', answers: [{ index: 0, selected: [], custom: 'ok' }] }), scope)
    const res = await processMcpPayload(callTool('qua_ask_user', { question: '继续吗？' }), scoped)
    assert.equal((res.body as { result: { isError: boolean } }).result.isError, false, `${scope} 档应可提问`)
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

test('网页工具：经宿主执行器返回 untrusted 结果、失败透传错误码、未启用给可操作错误', async () => {
  const { deps, calls } = setup()
  const withWeb: McpDeps = {
    ...deps,
    web: {
      search: async () => ({
        ok: true,
        provider: 'tavily',
        query: 'qua',
        results: [{ title: 'Qua', url: 'https://qua.test/', snippet: 'notes' }],
        untrusted: true,
      }),
      fetch: async () => ({ ok: false, error: { code: 'blocked-host', message: 'blocked' } }),
    },
  }
  const ok = await processMcpPayload(callTool('qua_web_search', { query: 'qua' }), withWeb)
  const okBody = ok.body as { result: { isError: boolean; content: { text: string }[] } }
  assert.equal(okBody.result.isError, false)
  assert.equal((JSON.parse(okBody.result.content[0]!.text) as { untrusted: boolean }).untrusted, true)
  const fail = await processMcpPayload(callTool('qua_web_fetch', { url: 'http://127.0.0.1/' }), withWeb)
  assert.equal(textJson(fail.body as { result?: unknown }).error?.code, 'blocked-host')
  const none = await processMcpPayload(callTool('qua_web_search', { query: 'qua' }), deps)
  assert.equal(textJson(none.body as { result?: unknown }).error?.code, 'web-unavailable')
  assert.equal(calls.length, 0, '网页工具不经渲染层转发')
})
