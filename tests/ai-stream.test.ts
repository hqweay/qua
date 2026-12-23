import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyAiStreamEvent,
  createAssistantStreamState,
  createChatSseDecoder,
  createCliStreamDecoder,
  extractStreamingJsonAnswer,
  normalizeAiStreamEvent,
  parseAiStreamEnvelope,
  sanitizeToolText,
  type AiStreamEvent,
} from '../src/core/ai/stream.ts'
import { parseCliChatOutput, runAgentChat, type AgentHostOps, type AgentRunOptions, type AgentRunResult } from '../src/core/ai/agents.ts'
import { chat, type AiSecretAccess } from '../electron/ai/service.ts'
import type { Transport } from '../electron/net/transport.ts'
import type { AiRunStats } from '../src/core/ai/provider.ts'
import { normalizeAssistantSessions } from '../src/core/ai/assistant-sessions.ts'

const memSecrets: AiSecretAccess = { read: () => 'sk-test', write: () => true }

function streamResponse(chunks: string[], contentType = 'text/event-stream'): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': contentType } })
}

test('SSE 解码：跨 chunk 拆行、正文与思考分离、结束与截断判据', () => {
  const decoder = createChatSseDecoder()
  const events: AiStreamEvent[] = []
  const payload = [
    'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
    'data: {"choices":[{"delta":{"reasoning_content":"先想"}}]}\n\n',
    'data: {"choices":[{"delta":{"reasoning_content":"一下"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"**标"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"签**"}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":4}}\n\n',
    'data: [DONE]\n\n',
  ].join('')
  for (let i = 0; i < payload.length; i += 7) {
    events.push(...decoder.push(payload.slice(i, i + 7)))
  }
  events.push(...decoder.end())
  assert.deepEqual(events, [
    { type: 'reasoning', delta: '先想' },
    { type: 'reasoning', delta: '一下' },
    { type: 'text', delta: '**标' },
    { type: 'text', delta: '签**' },
  ])
  const sseResult = decoder.result()
  assert.equal(sseResult.text, '**标签**')
  assert.equal(sseResult.usage?.input, 3)
  assert.equal(sseResult.usage?.output, 4)
  assert.equal(sseResult.usage?.extra?.provider, 'http')
  const truncated = createChatSseDecoder()
  truncated.push('data: {"choices":[{"delta":{"content":"half"},"finish_reason":"length"}]}\n\n')
  truncated.end()
  assert.equal(truncated.result().text, null)
  assert.equal(truncated.result({ allowTruncated: true }).text, 'half')
  const reasoningOnly = createChatSseDecoder()
  reasoningOnly.push('data: {"choices":[{"delta":{"reasoning_content":"secret"}}]}\n\n')
  reasoningOnly.end()
  assert.equal(reasoningOnly.result().text, null, '只有思考字段时不能充当正文')
  const unfinished = createChatSseDecoder()
  unfinished.push('data: {"choices":[{"delta":{"content":"half"}}]}\n\n')
  unfinished.end()
  assert.equal(unfinished.done(), false)
  assert.equal(unfinished.complete(), false, '没有 [DONE] 也没有 finish_reason 的 EOF 不算完整')
  const finished = createChatSseDecoder()
  finished.push('data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\n')
  finished.end()
  assert.equal(finished.done(), false)
  assert.equal(finished.complete(), true, 'finish_reason 表示协议结束')
})

test('HTTP 流式 chat：请求体带 stream，增量事件回推，非流式请求体保持旧形状', async () => {
  const calls: { url: string; init?: RequestInit }[] = []
  const http: Transport = async (input, init) => {
    calls.push({ url: String(input), ...(init ? { init } : {}) })
    return streamResponse([
      'data: {"choices":[{"delta":{"reasoning_content":"思考"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"，世界"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ])
  }
  const deps: AiDeps = { userDataDir: 'unused', http, secrets: memSecrets }
  const events: AiStreamEvent[] = []
  const result = await chat(deps, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, (event) => events.push(event))
  assert.deepEqual(result, { ok: true, text: '你好，世界' })
  assert.deepEqual(events, [
    { type: 'reasoning', delta: '思考' },
    { type: 'text', delta: '你好' },
    { type: 'text', delta: '，世界' },
  ])
  const sent = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>
  assert.equal(sent.stream, true)
  assert.equal(JSON.stringify(result).includes('思考'), false)

  const plainCalls: RequestInit[] = []
  const plainHttp: Transport = async (_input, init) => {
    if (init) plainCalls.push(init)
    return new Response(JSON.stringify({ choices: [{ message: { content: 'done' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const plain = await chat({ userDataDir: 'unused', http: plainHttp, secrets: memSecrets }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  })
  assert.deepEqual(plain, { ok: true, text: 'done' })
  const plainBody = JSON.parse(String(plainCalls[0]?.body)) as Record<string, unknown>
  assert.equal('stream' in plainBody, false)
})

test('HTTP 流式 chat：端点忽略流式返回 JSON 时降级读取并补一条正文事件', async () => {
  const http: Transport = async () => new Response(JSON.stringify({
    choices: [{ message: { content: 'fallback answer' } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const deps: AiDeps = { userDataDir: 'unused', http, secrets: memSecrets }
  const events: AiStreamEvent[] = []
  const result = await chat(deps, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, (event) => events.push(event))
  assert.deepEqual(result, { ok: true, text: 'fallback answer' })
  assert.deepEqual(events, [{ type: 'text', delta: 'fallback answer' }])
})

test('SSE：思考字段与 streaming 模式请求体', async () => {
  assert.equal(normalizeAiStreamEvent({ type: 'text', delta: '' }), null)
  assert.deepEqual(normalizeAiStreamEvent({ type: 'tool', id: 't1', name: 'qua_update', status: 'success' }), {
    type: 'tool', id: 't1', name: 'qua_update', status: 'success',
  })
  assert.equal(normalizeAiStreamEvent({ type: 'tool', id: '' }), null)
  assert.equal(normalizeAiStreamEvent({ type: 'text', delta: 1 }), null)
  assert.equal(parseAiStreamEnvelope({ runId: 'r1', event: { type: 'text', delta: 'x' } })?.runId, 'r1')
  assert.equal(parseAiStreamEnvelope({ runId: '', event: { type: 'text', delta: 'x' } }), null)
})

test('增量归并：正文/思考追加，工具状态更新与审批占位接管，拒绝不被失败覆盖', () => {
  let s = createAssistantStreamState()
  s = applyAiStreamEvent(s, { type: 'text', delta: 'A' })
  s = applyAiStreamEvent(s, { type: 'text', delta: 'B' })
  s = applyAiStreamEvent(s, { type: 'reasoning', delta: '想' })
  assert.equal(s.text, 'AB')
  assert.equal(s.reasoning, '想')
  assert.equal(s.lastKind, 'reasoning')
  s = applyAiStreamEvent(s, { type: 'tool', id: 'approval:p1', name: 'qua_update', args: '{"a":1}', status: 'awaiting-approval' })
  assert.equal(s.approvalTool, 'qua_update')
  s = applyAiStreamEvent(s, { type: 'tool', id: 'approval:p1', status: 'running' })
  assert.equal(s.approvalTool, null)
  assert.equal(s.tools[0]!.status, 'running')
  s = applyAiStreamEvent(s, { type: 'tool', id: 'real-1', name: 'qua_update', status: 'success', output: 'ok' })
  assert.equal(s.tools.length, 1, '审批占位被真实工具事件接管，不重复建卡')
  assert.equal(s.tools[0]!.id, 'real-1')
  assert.equal(s.tools[0]!.status, 'success')
  assert.equal(s.tools[0]!.output, 'ok')
  s = applyAiStreamEvent(s, { type: 'tool', id: 'd1', name: 'qua_update', status: 'awaiting-approval' })
  s = applyAiStreamEvent(s, { type: 'tool', id: 'd1', status: 'denied' })
  s = applyAiStreamEvent(s, { type: 'tool', id: 'd1', status: 'failed', error: 'approval-denied' })
  assert.equal(s.tools[1]!.status, 'denied')
  assert.match(s.tools[1]!.output, /approval-denied/)
  assert.equal(sanitizeToolText({ secret: '\x1b[31mred\u0000' }).includes('\x1b'), false)
})

test('流式 JSON 答案预览：只取 answer 字符串并正确处理转义与残缺 unicode', () => {
  assert.equal(extractStreamingJsonAnswer('{"answer":"你好\\n世'), '你好\n世')
  assert.equal(extractStreamingJsonAnswer('{"citations":[],"answer":"\\u4f60\\u597d","x":1}'), '你好')
  assert.equal(extractStreamingJsonAnswer('{"answer":"A\\"B\\\\C'), 'A"B\\C')
  assert.equal(extractStreamingJsonAnswer('{"foo":"bar"}'), '')
  assert.equal(extractStreamingJsonAnswer('not json'), '')
  assert.equal(extractStreamingJsonAnswer('{"answer":"\\u12'), '')
})

test('CLI 解码：Codex JSONL 增量正文/思考/工具，不把工具 JSON 当回答', () => {
  const decoder = createCliStreamDecoder('codex')
  const events: AiStreamEvent[] = []
  const lines = [
    '{"type":"thread.started","thread_id":"t1"}\n',
    '{"type":"item.updated","item":{"id":"r1","type":"reasoning","text":"先"}}\n',
    '{"type":"item.completed","item":{"id":"r1","type":"reasoning","text":"先想清楚"}}\n',
    '{"type":"item.completed","item":{"id":"a1","type":"agent_message","text":"第一段"}}\n',
    '{"type":"item.completed","item":{"id":"m1","type":"mcp_tool_call","server":"qua","tool":"qua_update","arguments":{"action":"edit"},"status":"completed","result":{"content":[{"type":"text","text":"{\\"ok\\":true,\\"secret\\":\\"TOOL_ONLY\\"}"}]}}}\n',
    '{"type":"item.completed","item":{"id":"a2","type":"agent_message","text":"最终回答"}}\n',
  ]
  for (const line of lines) events.push(...decoder.push(line.slice(0, 17)), ...decoder.push(line.slice(17)))
  events.push(...decoder.end())
  assert.deepEqual(events.filter(e => e.type === 'text'), [
    { type: 'text', delta: '第一段' },
    { type: 'text', delta: '最终回答' },
  ])
  assert.deepEqual(events.filter(e => e.type === 'reasoning'), [
    { type: 'reasoning', delta: '先' },
    { type: 'reasoning', delta: '想清楚' },
  ])
  const tool = events.find(e => e.type === 'tool') as Extract<AiStreamEvent, { type: 'tool' }>
  assert.equal(tool.name, 'qua_update')
  assert.equal(tool.status, 'success')
  assert.match(tool.args ?? '', /action/)
  assert.match(tool.output ?? '', /TOOL_ONLY/)
  assert.equal(decoder.text(), '最终回答')
  assert.equal(parseCliChatOutput('codex', lines.join('')), '最终回答')
  const toolOnly = parseCliChatOutput('codex', [
    '{"type":"thread.started","thread_id":"t1"}',
    '{"type":"item.completed","item":{"id":"m1","type":"mcp_tool_call","server":"qua","tool":"qua_update","result":{"ok":true}}}',
    '{"type":"turn.completed"}',
  ].join('\n'))
  assert.equal(toolOnly, '', '只有工具事件时不能把工具 JSON 当回答')
})

test('CLI 解码：Claude stream-json 增量正文/思考/工具调用与结果，最终取 result', () => {
  const decoder = createCliStreamDecoder('claude')
  const events: AiStreamEvent[] = []
  const lines = [
    '{"type":"system","subtype":"init"}\n',
    '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"分析"}}}\n',
    '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"**标"}}}\n',
    '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"签**"}}}\n',
    '{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"分析"},{"type":"text","text":"**标签**"},{"type":"tool_use","id":"tu1","name":"mcp__qua__qua_read","input":{"block":{"id":"b1"}}}]}}\n',
    '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tu1","content":[{"type":"text","text":"读取成功"}],"is_error":false}]}}\n',
    '{"type":"result","subtype":"success","result":"**标签**"}\n',
  ]
  for (const line of lines) events.push(...decoder.push(line))
  events.push(...decoder.end())
  assert.deepEqual(events.filter(e => e.type === 'reasoning'), [{ type: 'reasoning', delta: '分析' }])
  assert.deepEqual(events.filter(e => e.type === 'text'), [
    { type: 'text', delta: '**标' },
    { type: 'text', delta: '签**' },
  ])
  const tools = events.filter(e => e.type === 'tool') as Extract<AiStreamEvent, { type: 'tool' }>[]
  assert.equal(tools[0]!.name, 'mcp__qua__qua_read')
  assert.equal(tools[0]!.status, 'running')
  assert.equal(tools[1]!.id, 'tu1')
  assert.equal(tools[1]!.status, 'success')
  assert.match(tools[1]!.output ?? '', /读取成功/)
  assert.equal(decoder.text(), '**标签**')
  assert.equal(parseCliChatOutput('claude', JSON.stringify({ type: 'result', subtype: 'success', result: 'claude wrapped' })), 'claude wrapped')
  assert.equal(parseCliChatOutput('claude', '{"answer":"not a wrapper"}'), '{"answer":"not a wrapper"}')
  assert.equal(parseCliChatOutput('claude', JSON.stringify({ type: 'tool_result', content: 'TOOL_ONLY' })), '')
  assert.equal(parseCliChatOutput('claude', '\u001b[1mclaude plain\u001b[0m\n'), 'claude plain')
})

test('CLI 解码：DSH NDJSON/纯文本回退与 OpenCode 逐块 stdout', () => {
  const dshEvents: AiStreamEvent[] = []
  const dsh = createCliStreamDecoder('deepseek-harness')
  for (const line of [
    '{"type":"session","sessionId":"s1"}\n',
    '{"type":"tool_result","output":"TOOL_ONLY"}\n',
    '{"type":"final","text":"dsh final"}\n',
  ]) dshEvents.push(...dsh.push(line))
  dshEvents.push(...dsh.end())
  assert.equal(dsh.text(), 'dsh final')
  assert.deepEqual(dshEvents.filter(e => e.type === 'text'), [{ type: 'text', delta: 'dsh final' }])
  assert.equal(dshEvents.some(e => e.type === 'tool'), true)
  assert.equal(parseCliChatOutput('deepseek-harness', '{"type":"tool_result","output":"TOOL_ONLY"}\n'), '')
  assert.equal(parseCliChatOutput('deepseek-harness', '\u001b[36mdsh plain\u001b[0m\n'), 'dsh plain')

  const dshPlainEvents: AiStreamEvent[] = []
  const dshPlain = createCliStreamDecoder('deepseek-harness')
  dshPlainEvents.push(...dshPlain.push('hello '))
  dshPlainEvents.push(...dshPlain.push('world'))
  dshPlainEvents.push(...dshPlain.end())
  assert.deepEqual(dshPlainEvents, [
    { type: 'text', delta: 'hello ' },
    { type: 'text', delta: 'world' },
  ])
  assert.equal(dshPlain.text(), 'hello world')

  const ocEvents: AiStreamEvent[] = []
  const oc = createCliStreamDecoder('opencode')
  ocEvents.push(...oc.push('\u001b[2m第一段\u001b[0m'))
  ocEvents.push(...oc.push('第二段'))
  ocEvents.push(...oc.end())
  assert.deepEqual(ocEvents, [
    { type: 'text', delta: '第一段' },
    { type: 'text', delta: '第二段' },
  ])
  assert.equal(oc.text(), '第一段第二段')
  assert.equal(parseCliChatOutput('opencode', '\u001b[2mopencode plain\u001b[0m\n'), 'opencode plain')
})

test('runAgentChat 流式回调：逐块 stdout 转事件，最终文本与旧口径一致', async () => {
  const log: string[] = []
  const ops: AgentHostOps = {
    platform: 'linux',
    home: '/home/u',
    env: {},
    join: (...parts) => parts.join('/'),
    exists: () => false,
    readText: () => undefined,
    resolveExecutable: () => '/opt/codex',
    run: async (_file, _args, opts: AgentRunOptions): Promise<AgentRunResult> => {
      const chunks = [
        '{"type":"item.completed","item":{"id":"a1","type":"agent_message","text":"分块回答"}}\n',
      ]
      for (const chunk of chunks) opts.onStdout?.(chunk)
      return { ok: true, code: 0, stdout: chunks.join(''), stderr: '' }
    },
    openTerminal: async () => ({ ok: true }),
  }
  const events: AiStreamEvent[] = []
  const result = await runAgentChat({
    agent: 'codex', model: 'gpt-5', user: 'hi',
    onEvent: (event) => { events.push(event); log.push(event.type) },
  }, ops)
  assert.deepEqual(result, { ok: true, text: '分块回答' })
  assert.deepEqual(events, [{ type: 'text', delta: '分块回答' }])
  assert.deepEqual(log, ['text'])
})

test('会话持久化：思考/工具/耗时字段归一可往返，旧会话无字段继续可读', () => {
  const raw = {
    id: 's1',
    title: '',
    createdAt: 1,
    updatedAt: 2,
    draft: '',
    materials: { kind: 'explicit', scope: [] },
    attachments: [],
    selectedModel: '',
    permission: 'full',
    reasoningTarget: '',
    reasoningSelected: '',
    messages: [
      { question: '旧问题', text: '旧回答', sources: [] },
      {
        question: '新问题', text: '**新回答**', sources: [],
        reasoning: '  想清楚了  ',
        workMs: 1234,
        tools: [
          { id: 't1', name: 'qua_update', args: '{"action":"edit"}', status: 'success', output: 'ok', ms: 250 },
          { id: 'bad' },
        ],
      },
    ],
  }
  const state = normalizeAssistantSessions({ sessions: [raw] })
  const [oldMsg, newMsg] = state.sessions[0]!.messages
  assert.equal(oldMsg!.reasoning, undefined)
  assert.equal(oldMsg!.tools, undefined)
  assert.equal(oldMsg!.workMs, undefined)
  assert.equal(newMsg!.reasoning, '想清楚了')
  assert.equal(newMsg!.workMs, 1234)
  assert.deepEqual(newMsg!.tools, [
    { id: 't1', name: 'qua_update', args: '{"action":"edit"}', status: 'success', output: 'ok', ms: 250 },
  ])
  const round = normalizeAssistantSessions({ sessions: state.sessions }).sessions[0]!.messages[1]
  assert.deepEqual(round, newMsg)
})

test('CLI 解码：OpenCode --format json --thinking 解出真实思考/工具/文本，错误与纯文本回退不泄露 JSON', () => {
  const encoder = JSON.stringify
  const lines = [
    encoder({ type: 'step_start', timestamp: 1, sessionID: 'ses_1', part: { id: 'prt_step', sessionID: 'ses_1', messageID: 'msg_1', type: 'step-start', snapshot: 'snap' } }),
    encoder({ type: 'reasoning', timestamp: 2, sessionID: 'ses_1', part: { id: 'prt_r', sessionID: 'ses_1', messageID: 'msg_1', type: 'reasoning', text: '先读笔记，', time: { start: 1, end: 2 } } }),
    encoder({ type: 'reasoning', timestamp: 3, sessionID: 'ses_1', part: { id: 'prt_r', sessionID: 'ses_1', messageID: 'msg_1', type: 'reasoning', text: '先读笔记，再核对标签', time: { start: 1, end: 3 } } }),
    encoder({
      type: 'tool_use', timestamp: 4, sessionID: 'ses_1',
      part: {
        partID: 'prt_tool', sessionID: 'ses_1', messageID: 'msg_1', type: 'tool', id: 'call_1', tool: 'qua_read',
        state: {
          status: 'completed', input: { block: { id: 'b1' } }, output: '读到\u001b[31m内容\u0000',
          title: 'qua_read', metadata: {}, time: { start: 2, end: 4 },
        },
      },
    }),
    encoder({
      type: 'tool_use', timestamp: 5, sessionID: 'ses_1',
      part: {
        partID: 'prt_tool2', sessionID: 'ses_1', messageID: 'msg_1', type: 'tool', id: 'call_2', tool: 'qua_update',
        state: {
          status: 'error', input: { action: 'edit' }, error: '权限不足',
          metadata: {}, time: { start: 4, end: 5 },
        },
      },
    }),
    encoder({ type: 'text', timestamp: 6, sessionID: 'ses_1', part: { id: 'prt_t', sessionID: 'ses_1', messageID: 'msg_1', type: 'text', text: '**答案**', time: { start: 1, end: 6 } } }),
    encoder({ type: 'step_finish', timestamp: 7, sessionID: 'ses_1', part: { id: 'prt_finish', sessionID: 'ses_1', messageID: 'msg_1', type: 'step-finish', reason: 'stop', snapshot: 'snap', cost: 0, tokens: { input: 1, output: 2 } } }),
  ]
  const decoder = createCliStreamDecoder('opencode')
  const events: AiStreamEvent[] = []
  for (const line of lines) {
    const chunk = `${line}\n`
    events.push(...decoder.push(chunk.slice(0, 17)), ...decoder.push(chunk.slice(17)))
  }
  events.push(...decoder.end())
  assert.deepEqual(events.filter(e => e.type === 'reasoning'), [
    { type: 'reasoning', delta: '先读笔记，' },
    { type: 'reasoning', delta: '再核对标签' },
  ])
  assert.deepEqual(events.filter(e => e.type === 'text'), [{ type: 'text', delta: '**答案**' }])
  const tools = events.filter(e => e.type === 'tool') as Extract<AiStreamEvent, { type: 'tool' }>[]
  assert.equal(tools.length, 2)
  assert.deepEqual(tools[0], {
    type: 'tool', id: 'call_1', name: 'qua_read', status: 'success',
    args: '{"block":{"id":"b1"}}', output: '读到内容',
  })
  assert.deepEqual(tools[1], {
    type: 'tool', id: 'call_2', name: 'qua_update', status: 'failed',
    args: '{"action":"edit"}', output: '权限不足',
  })
  assert.equal(decoder.text(), '**答案**')
  assert.equal(parseCliChatOutput('opencode', lines.join('\n')), '**答案**')

  const error = createCliStreamDecoder('opencode')
  error.push(`${encoder({ type: 'error', timestamp: 8, sessionID: 'ses_1', error: { type: 'provider.transport', message: 'ETIMEDOUT' } })}\n`)
  error.end()
  assert.equal(error.text(), '', 'OpenCode error 事件不得把 JSON 原文当回答')

  const toolOnly = parseCliChatOutput('opencode', `${lines[3]}\n${lines[6]}\n`)
  assert.equal(toolOnly, '', '只有工具/step 事件时应回空串而不是原始 JSONL')

  const delta = createCliStreamDecoder('opencode')
  const deltaEvents: AiStreamEvent[] = []
  deltaEvents.push(...delta.push(`${encoder({ type: 'text', timestamp: 1, sessionID: 's', part: { id: 'p', type: 'text', text: 'A' } })}\n`))
  deltaEvents.push(...delta.push(`${encoder({ type: 'text', timestamp: 2, sessionID: 's', part: { id: 'p', type: 'text', text: 'B' } })}\n`))
  deltaEvents.push(...delta.end())
  assert.deepEqual(deltaEvents, [{ type: 'text', delta: 'A' }, { type: 'text', delta: 'B' }])
  assert.equal(delta.text(), 'AB')

  assert.equal(parseCliChatOutput('opencode', '{"answer":"plain json"}\n'), '{"answer":"plain json"}', '旧纯文本输出即使是 JSON 对象也应原样回退')
})

test('CLI 解码：DSH headless --json 的 thinking/text/tool_call/tool_result/final 实时出事件且不重复', () => {
  const encoder = JSON.stringify
  const lines = [
    encoder({ type: 'session', sessionId: 's1', cwd: '/w' }),
    encoder({ type: 'status', phase: 'step_start', turn: 1, step: 1 }),
    encoder({ type: 'thinking', text: '先看需求' }),
    encoder({ type: 'text', text: '先查一下' }),
    encoder({ type: 'tool_call', callId: 'c1', tool: 'qua_read', input: { block: { id: 'b1' } } }),
    encoder({ type: 'tool_result', callId: 'c1', status: 'error', result: '读取失败' }),
    encoder({ type: 'final', text: '最终回答' }),
  ]
  const decoder = createCliStreamDecoder('deepseek-harness')
  const events: AiStreamEvent[] = []
  for (const line of lines) {
    const chunk = `${line}\n`
    events.push(...decoder.push(chunk.slice(0, 11)), ...decoder.push(chunk.slice(11)))
  }
  events.push(...decoder.end())
  assert.deepEqual(events.filter(e => e.type === 'reasoning'), [{ type: 'reasoning', delta: '先看需求' }])
  assert.deepEqual(events.filter(e => e.type === 'text'), [{ type: 'text', delta: '先查一下' }])
  const tools = events.filter(e => e.type === 'tool') as Extract<AiStreamEvent, { type: 'tool' }>[]
  assert.equal(tools.length, 2)
  assert.equal(tools[0]!.id, 'c1')
  assert.equal(tools[0]!.name, 'qua_read')
  assert.equal(tools[0]!.status, 'running')
  assert.match(tools[0]!.args ?? '', /"id":"b1"/)
  assert.equal(tools[1]!.id, 'c1')
  assert.equal(tools[1]!.status, 'failed')
  assert.equal(tools[1]!.output, '读取失败')
  assert.equal(decoder.text(), '最终回答')

  const same = createCliStreamDecoder('deepseek-harness')
  const sameEvents: AiStreamEvent[] = []
  sameEvents.push(...same.push(`${encoder({ type: 'text', text: '最终回答' })}\n`))
  sameEvents.push(...same.push(`${encoder({ type: 'final', text: '最终回答' })}\n`))
  sameEvents.push(...same.end())
  assert.deepEqual(sameEvents, [{ type: 'text', delta: '最终回答' }], 'text 与 final 相同不得重复追加')
  assert.equal(same.text(), '最终回答')

  const err = createCliStreamDecoder('deepseek-harness')
  err.push(`${encoder({ type: 'error', message: '失败' })}\n`)
  err.end()
  assert.equal(err.text(), '')
})

test('CLI 解码：Codex reasoning summary/content 与 Claude reasoning_delta 都能实时发出 reasoning', () => {
  const encoder = JSON.stringify
  const codex = createCliStreamDecoder('codex')
  const codexEvents: AiStreamEvent[] = []
  for (const line of [
    encoder({ type: 'item.updated', item: { id: 'r2', type: 'reasoning', summary: [{ type: 'summary_text', text: '先看' }], content: [{ type: 'reasoning_text', text: '先看' }] } }),
    encoder({ type: 'item.completed', item: { id: 'r2', type: 'reasoning', summary: [{ type: 'summary_text', text: '先看完整' }] } }),
  ]) codexEvents.push(...codex.push(`${line}\n`))
  codexEvents.push(...codex.end())
  assert.deepEqual(codexEvents, [
    { type: 'reasoning', delta: '先看' },
    { type: 'reasoning', delta: '完整' },
  ])

  const claude = createCliStreamDecoder('claude')
  const claudeEvents: AiStreamEvent[] = []
  claudeEvents.push(...claude.push(`${encoder({
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '想' } },
  })}\n`))
  claudeEvents.push(...claude.push(`${encoder({
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { type: 'reasoning_delta', reasoning: '法' } },
  })}\n`))
  claudeEvents.push(...claude.end())
  assert.deepEqual(claudeEvents, [
    { type: 'reasoning', delta: '想' },
    { type: 'reasoning', delta: '法' },
  ])
})

test('流状态：status 显示真实重连、reset 丢弃半截预览、后续真实事件清除状态', () => {
  assert.deepEqual(normalizeAiStreamEvent({ type: 'reset' }), { type: 'reset' })
  assert.deepEqual(normalizeAiStreamEvent({ type: 'status', state: 'reconnecting' }), {
    type: 'status', state: 'reconnecting',
  })
  assert.equal(normalizeAiStreamEvent({ type: 'status', state: 'other' }), null)
  let state = createAssistantStreamState()
  state = applyAiStreamEvent(state, { type: 'text', delta: '半截' })
  state = applyAiStreamEvent(state, { type: 'reasoning', delta: '旧思考' })
  state = applyAiStreamEvent(state, { type: 'status', state: 'reconnecting' })
  assert.equal(state.notice, 'reconnecting')
  assert.equal(state.text, '半截')
  state = applyAiStreamEvent(state, { type: 'reset' })
  assert.deepEqual(state, createAssistantStreamState(), 'reset 清掉失败尝试的文本/思考/工具/状态')
  state = applyAiStreamEvent(state, { type: 'status', state: 'reconnecting' })
  state = applyAiStreamEvent(state, { type: 'text', delta: '完整回答' })
  assert.equal(state.text, '完整回答')
  assert.equal(state.notice, null, '真实正文到达后清除重连状态')
})

test('Codex 解码：type:error / turn.failed / item error 不冒充正文，也不把回退警告当终态', () => {
  const transient = 'websocket_connection_limit_reached: No response.create frame arrived in time. Reconnect and send a full request.'
  const lines = [
    JSON.stringify({ type: 'item.completed', item: { id: 'a1', type: 'agent_message', text: '半截' } }),
    JSON.stringify({ type: 'error', message: 'Reconnecting... 2/5 (stream disconnected before completion: WebSocket protocol error)' }),
    JSON.stringify({ type: 'error', message: `{"error":{"message":"${transient}"}}` }),
    JSON.stringify({ type: 'turn.failed', error: { message: transient } }),
  ].join('\n')
  const decoder = createCliStreamDecoder('codex')
  const events: AiStreamEvent[] = []
  events.push(...decoder.push(lines))
  events.push(...decoder.end())
  assert.deepEqual(events.filter(e => e.type === 'text'), [{ type: 'text', delta: '半截' }])
  assert.equal(decoder.text(), '', '终止错误后不得把半截当成功回答')
  assert.match(decoder.errorText(), /websocket_connection_limit_reached/)
  assert.equal(parseCliChatOutput('codex', lines), '')

  const warningThenError = [
    JSON.stringify({ type: 'item.completed', item: { id: 'item_0', type: 'error', severity: 'warning', message: 'Falling back from WebSockets to HTTPS transport. stream disconnected before completion: WebSocket protocol error' } }),
    JSON.stringify({ type: 'error', message: '{"error":{"message":"local 400 invalid request"}}' }),
    JSON.stringify({ type: 'turn.failed', error: { message: 'local 400 invalid request' } }),
  ].join('\n')
  const fallback = createCliStreamDecoder('codex')
  fallback.push(warningThenError)
  fallback.end()
  assert.equal(fallback.text(), '')
  assert.match(fallback.errorText(), /local 400 invalid request/)
  assert.equal(/Falling back/.test(fallback.errorText()), false, '非终态 WebSocket 回退警告不能盖掉最终 400')

  const reconnectThenOk = [
    JSON.stringify({ type: 'error', message: 'Reconnecting... 1/5 (stream disconnected before completion)' }),
    JSON.stringify({ type: 'item.completed', item: { id: 'a2', type: 'agent_message', text: '重连后回答' } }),
  ].join('\n')
  assert.equal(parseCliChatOutput('codex', reconnectThenOk), '重连后回答')
})

test('SSE 解码：流内 error / response.failed 归失败并保留分类摘要，不当回答也不静默', () => {
  const transient = createChatSseDecoder()
  const events = transient.push(
    `data: ${JSON.stringify({ error: { code: 'websocket_connection_limit_reached', message: 'No response.create frame arrived in time. Reconnect and send a full request.' } })}\n\n`,
  )
  events.push(...transient.end())
  assert.deepEqual(events, [])
  assert.equal(transient.result().text, null)
  assert.match(transient.errorText(), /websocket_connection_limit_reached/)

  const failed = createChatSseDecoder()
  failed.push(`data: ${JSON.stringify({ type: 'response.failed', response: { error: { message: 'stream disconnected before completion' } } })}\n\n`)
  failed.end()
  assert.equal(failed.result().text, null)
  assert.match(failed.errorText(), /stream disconnected before completion/)
})

test('HTTP/SSE 自动重连：error 事件后完整重发一次成功；两次失败返回连接中断且不暴露原文', async () => {
  const transient = JSON.stringify({
    error: {
      code: 'websocket_connection_limit_reached',
      message: 'No response.create frame arrived in time. Reconnect and send a full request.',
    },
  })
  const calls: { url: string; init?: RequestInit }[] = []
  const http: Transport = async (input, init) => {
    calls.push({ url: String(input), ...(init ? { init } : {}) })
    if (calls.length === 1) {
      return streamResponse([
        `data: {"choices":[{"delta":{"reasoning_content":"旧思考"}}]}\n\n`,
        `data: ${transient}\n\n`,
      ])
    }
    return streamResponse([
      'data: {"choices":[{"delta":{"reasoning_content":"重连思考"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"最终回答"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ])
  }
  const events: AiStreamEvent[] = []
  const result = await chat({
    userDataDir: 'unused', http, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, event => events.push(event))
  assert.deepEqual(result, { ok: true, text: '最终回答' })
  assert.equal(calls.length, 2)
  assert.deepEqual(
    JSON.parse(String(calls[0]!.init?.body)),
    JSON.parse(String(calls[1]!.init?.body)),
    '重连必须重发完整请求体',
  )
  assert.deepEqual(events, [
    { type: 'reasoning', delta: '旧思考' },
    { type: 'reset' },
    { type: 'status', state: 'reconnecting' },
    { type: 'reasoning', delta: '重连思考' },
    { type: 'text', delta: '最终回答' },
  ])
  assert.equal(JSON.stringify(result).includes('websocket_connection_limit_reached'), false)

  let failedCalls = 0
  const alwaysFail: Transport = async () => {
    failedCalls += 1
    return streamResponse([`data: ${transient}\n\n`])
  }
  const failedEvents: AiStreamEvent[] = []
  const failed = await chat({
    userDataDir: 'unused', http: alwaysFail, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, event => failedEvents.push(event))
  assert.deepEqual(failed, { ok: false, reason: 'connection-interrupted' })
  assert.equal(failedCalls, 2, '只自动重连一次')
  assert.deepEqual(failedEvents, [
    { type: 'reset' },
    { type: 'status', state: 'reconnecting' },
  ])
})

test('HTTP/SSE 安全边界：已出正文不重试；网络错误重试；401/400/超时/取消不重试', async () => {
  // 流式已有正文后 error：不重试，返回稳定失败码
  let partialCalls = 0
  const partialHttp: Transport = async () => {
    partialCalls += 1
    return streamResponse([
      'data: {"choices":[{"delta":{"content":"半截"}}]}\n\n',
      `data: {"error":{"message":"websocket_connection_limit_reached"}}\n\n`,
    ])
  }
  const partialEvents: AiStreamEvent[] = []
  const partial = await chat({
    userDataDir: 'unused', http: partialHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, event => partialEvents.push(event))
  assert.deepEqual(partial, { ok: false, reason: 'connection-interrupted' })
  assert.equal(partialCalls, 1)
  assert.deepEqual(partialEvents, [{ type: 'text', delta: '半截' }])

  // 网络层抛错：重试一次并成功（无正文/工具副作用）
  let networkCalls = 0
  const networkHttp: Transport = async () => {
    networkCalls += 1
    if (networkCalls === 1) throw new TypeError('fetch failed')
    return streamResponse(['data: {"choices":[{"delta":{"content":"重连成功"}}]}\n\n', 'data: [DONE]\n\n'])
  }
  const networkEvents: AiStreamEvent[] = []
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: networkHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, event => networkEvents.push(event)), { ok: true, text: '重连成功' })
  assert.equal(networkCalls, 2)
  assert.deepEqual(networkEvents, [
    { type: 'reset' },
    { type: 'status', state: 'reconnecting' },
    { type: 'text', delta: '重连成功' },
  ])

  let networkFailCalls = 0
  const networkFailHttp: Transport = async () => {
    networkFailCalls += 1
    throw new TypeError('fetch failed')
  }
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: networkFailHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, () => {}), { ok: false, reason: 'connection-interrupted' })
  assert.equal(networkFailCalls, 2)

  // 401 / 400 不重试
  for (const [status, reason] of [[401, 'auth'], [400, 'bad-response']] as const) {
    let statusCalls = 0
    const statusHttp: Transport = async () => {
      statusCalls += 1
      return new Response('bad request', { status, headers: { 'content-type': 'text/plain' } })
    }
    const res = await chat({
      userDataDir: 'unused', http: statusHttp, secrets: memSecrets,
    }, {
      configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
    }, undefined, () => {})
    assert.equal(res.ok, false)
    assert.equal(res.ok === false ? res.reason : '', reason)
    assert.equal(statusCalls, 1, `${status} 不自动重试`)
  }

  // 超时不重试
  let timeoutCalls = 0
  const timeoutHttp: Transport = async () => {
    timeoutCalls += 1
    const err = new Error('timed out')
    err.name = 'TimeoutError'
    throw err
  }
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: timeoutHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, () => {}), { ok: false, reason: 'timeout' })
  assert.equal(timeoutCalls, 1)

  // 退避中取消：不发起第二次请求，返回 cancelled（不是 timeout）
  let abortCalls = 0
  const controller = new AbortController()
  const abortHttp: Transport = async () => {
    abortCalls += 1
    return streamResponse(['data: {"error":{"message":"websocket_connection_limit_reached"}}\n\n'])
  }
  const aborted = await chat({
    userDataDir: 'unused', http: abortHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, controller.signal, event => {
    if (event.type === 'status') controller.abort()
  })
  assert.deepEqual(aborted, { ok: false, reason: 'cancelled' })
  assert.equal(abortCalls, 1)
})

test('HTTP 非流式：网络失败完整重试一次；两次失败返回连接中断；401/400 不重试', async () => {
  let calls = 0
  const bodies: string[] = []
  const http: Transport = async (_input, init) => {
    calls += 1
    bodies.push(String(init?.body))
    if (calls === 1) throw new TypeError('fetch failed')
    return new Response(JSON.stringify({ choices: [{ message: { content: 'non-stream retry ok' } }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  assert.deepEqual(await chat({
    userDataDir: 'unused', http, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }), { ok: true, text: 'non-stream retry ok' })
  assert.equal(calls, 2)
  assert.equal(bodies[0], bodies[1])

  let failCalls = 0
  const failHttp: Transport = async () => {
    failCalls += 1
    throw new TypeError('fetch failed')
  }
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: failHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }), { ok: false, reason: 'connection-interrupted' })
  assert.equal(failCalls, 2)

  let authCalls = 0
  const authHttp: Transport = async () => {
    authCalls += 1
    return new Response(JSON.stringify({ error: { message: 'unauthorized' } }), { status: 401 })
  }
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: authHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }), { ok: false, reason: 'auth' })
  assert.equal(authCalls, 1)

  // HTTP 200 的 JSON error 体按错误分类，不一律折成 bad-response
  const timeoutBody: Transport = async () => new Response(JSON.stringify({
    error: { message: 'request timed out' },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: timeoutBody, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }), { ok: false, reason: 'timeout' })

  const gateway: Transport = async () => new Response('upstream timeout', { status: 504 })
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: gateway, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }), { ok: false, reason: 'timeout', detail: 'upstream timeout' })
})

test('HTTP 流式：[DONE] 后响应体不关闭也立即成功并取消 reader；无终止标记的 EOF 不静默当完整', async () => {
  const encoder = new TextEncoder()
  let readerCancelled = false
  const doneHttp: Transport = async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"完成"}}]}\n\n'))
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      },
      cancel() {
        readerCancelled = true
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const started = Date.now()
  const result = await chat({
    userDataDir: 'unused', http: doneHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, () => {}, { connectMs: 5000, idleMs: 5000, totalMs: 5000 })
  assert.deepEqual(result, { ok: true, text: '完成' })
  assert.ok(Date.now() - started < 1000, '[DONE] 后不应等待 EOF/超时')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(readerCancelled, true, '[DONE] 后应取消 reader 释放响应体')

  let eofCalls = 0
  const eofHttp: Transport = async () => {
    eofCalls += 1
    return streamResponse(['data: {"choices":[{"delta":{"content":"半截"}}]}\n\n'])
  }
  const eof = await chat({
    userDataDir: 'unused', http: eofHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, () => {}, { connectMs: 1000, idleMs: 1000, totalMs: 1000 })
  assert.deepEqual(eof, { ok: false, reason: 'connection-interrupted' })
  assert.equal(eofCalls, 1, '已输出正文的半截流不自动重试')

  const finishHttp: Transport = async () => streamResponse([
    'data: {"choices":[{"delta":{"content":"完整"}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
  ])
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: finishHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, () => {}, { connectMs: 1000, idleMs: 1000, totalMs: 1000 }), { ok: true, text: '完整' })
})

test('HTTP 流式空闲超时：持续输出续期不超时，停滞才 timeout；调用方取消独立为 cancelled', async () => {
  const encoder = new TextEncoder()
  const continuousHttp: Transport = async () => {
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let i = 0; i < 5; i += 1) {
          await new Promise(resolve => setTimeout(resolve, 25))
          controller.enqueue(encoder.encode(`data: {"choices":[{"delta":{"content":"${i}"}}]}\n\n`))
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const continuous = await chat({
    userDataDir: 'unused', http: continuousHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, () => {}, { connectMs: 500, idleMs: 300, totalMs: 3000 })
  assert.deepEqual(continuous, { ok: true, text: '01234' })

  let stallCalls = 0
  const stallHttp: Transport = async () => {
    stallCalls += 1
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"开头"}}]}\n\n'))
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const stalled = await chat({
    userDataDir: 'unused', http: stallHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, () => {}, { connectMs: 500, idleMs: 50, totalMs: 2000 })
  assert.deepEqual(stalled, { ok: false, reason: 'timeout' })
  assert.equal(stallCalls, 1)

  const neverSettles: Transport = async (_input, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'))
    }, { once: true })
  })
  const cancelController = new AbortController()
  const pending = chat({
    userDataDir: 'unused', http: neverSettles, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, cancelController.signal, () => {}, { connectMs: 1000, idleMs: 1000, totalMs: 2000 })
  setTimeout(() => cancelController.abort(), 20)
  assert.deepEqual(await pending, { ok: false, reason: 'cancelled' })

  const connectTimedOut = await chat({
    userDataDir: 'unused', http: neverSettles, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, () => {}, { connectMs: 30, idleMs: 1000, totalMs: 2000 })
  assert.deepEqual(connectTimedOut, { ok: false, reason: 'timeout' })

  const nonStreamTimedOut = await chat({
    userDataDir: 'unused', http: neverSettles, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, undefined, { chatMs: 30 })
  assert.deepEqual(nonStreamTimedOut, { ok: false, reason: 'timeout' })

  let sseBadArgsCalls = 0
  const sseBadArgs: Transport = async () => {
    sseBadArgsCalls += 1
    return streamResponse([`data: ${JSON.stringify({ error: { message: 'invalid option: --timeout-ms' } })}\n\n`])
  }
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: sseBadArgs, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, () => {}), { ok: false, reason: 'bad-response' })
  assert.equal(sseBadArgsCalls, 1)
})

test('OpenCode 首行 JSON 缺 timestamp/part/sessionID 仍按结构化事件解析，不把错误 JSON 当正文', () => {
  const failed = createCliStreamDecoder('opencode')
  failed.push(`${JSON.stringify({ type: 'error', message: 'provider rejected' })}\n`)
  failed.end()
  assert.equal(failed.text(), '')
  assert.match(failed.errorText(), /provider rejected/)
  const retryOnly = createCliStreamDecoder('opencode')
  retryOnly.push(`${JSON.stringify({ type: 'retry', message: 'timeout' })}\n`)
  retryOnly.end()
  assert.equal(retryOnly.text(), '')
  assert.equal(retryOnly.errorText(), '')
})

test('OpenCode/DSH 早期 error 可被后续有效回答接管；真实终止 error 与 Codex/Claude 仍失败', () => {
  const encoder = JSON.stringify
  const openCodeRecovered = createCliStreamDecoder('opencode')
  openCodeRecovered.push(`${encoder({ type: 'error', timestamp: 1, error: { type: 'provider.transport', message: 'ETIMEDOUT' } })}\n`)
  openCodeRecovered.push(`${encoder({ type: 'text', timestamp: 2, part: { id: 'p1', type: 'text', text: '恢复后的答案' } })}\n`)
  openCodeRecovered.end()
  assert.equal(openCodeRecovered.text(), '恢复后的答案')
  assert.equal(openCodeRecovered.errorText(), '')
  assert.equal(
    parseCliChatOutput('opencode', `${encoder({ type: 'error', message: 'early' })}\n${encoder({ type: 'text', part: { id: 'p', type: 'text', text: '最终答案' } })}`),
    '最终答案',
  )

  const openCodeTerminal = createCliStreamDecoder('opencode')
  openCodeTerminal.push(`${encoder({ type: 'text', part: { id: 'p', type: 'text', text: '半截' } })}\n`)
  openCodeTerminal.push(`${encoder({ type: 'error', message: 'provider rejected' })}\n`)
  openCodeTerminal.end()
  assert.equal(openCodeTerminal.text(), '', '错误之后没有后续有效回答时不得把半截当成功')
  assert.match(openCodeTerminal.errorText(), /provider rejected/)

  const openCodeErrorAfterRecover = createCliStreamDecoder('opencode')
  openCodeErrorAfterRecover.push(`${encoder({ type: 'error', message: '早期错误' })}\n`)
  openCodeErrorAfterRecover.push(`${encoder({ type: 'text', part: { id: 'p', type: 'text', text: '回答' } })}\n`)
  openCodeErrorAfterRecover.push(`${encoder({ type: 'error', message: '之后又失败' })}\n`)
  openCodeErrorAfterRecover.end()
  assert.equal(openCodeErrorAfterRecover.text(), '')
  assert.match(openCodeErrorAfterRecover.errorText(), /之后又失败/)
  assert.equal(openCodeErrorAfterRecover.errorText().includes('早期错误'), false)

  const dshRecovered = createCliStreamDecoder('deepseek-harness')
  dshRecovered.push(`${encoder({ type: 'error', message: '早期错误' })}\n`)
  dshRecovered.push(`${encoder({ type: 'final', text: 'DSH 最终回答' })}\n`)
  dshRecovered.end()
  assert.equal(dshRecovered.text(), 'DSH 最终回答')
  assert.equal(dshRecovered.errorText(), '')
  assert.equal(
    parseCliChatOutput('deepseek-harness', `${encoder({ type: 'error', message: 'early' })}\n${encoder({ type: 'final', text: '最终' })}`),
    '最终',
  )

  const dshTextOnly = createCliStreamDecoder('deepseek-harness')
  dshTextOnly.push(`${encoder({ type: 'error', message: 'terminal' })}\n`)
  dshTextOnly.push(`${encoder({ type: 'text', text: '半截流' })}\n`)
  dshTextOnly.end()
  assert.equal(dshTextOnly.text(), '', 'DSH 没有有效 final 时仍按失败处理')

  const dshEmptyFinal = createCliStreamDecoder('deepseek-harness')
  dshEmptyFinal.push(`${encoder({ type: 'error', message: 'terminal' })}\n`)
  dshEmptyFinal.push(`${encoder({ type: 'final', text: '   ' })}\n`)
  dshEmptyFinal.end()
  assert.equal(dshEmptyFinal.text(), '')

  const claudeTerminal = createCliStreamDecoder('claude')
  claudeTerminal.push(`${encoder({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '半截' } } })}\n`)
  claudeTerminal.push(`${encoder({ type: 'error', message: 'provider failed' })}\n`)
  claudeTerminal.push(`${encoder({ type: 'result', subtype: 'success', result: '半截' })}\n`)
  claudeTerminal.end()
  assert.equal(claudeTerminal.text(), '', 'Claude 终止错误后不得把半截/后续 result 当真')

  const codexTerminal = createCliStreamDecoder('codex')
  codexTerminal.push(`${encoder({ type: 'item.completed', item: { id: 'a1', type: 'agent_message', text: '半截' } })}\n`)
  codexTerminal.push(`${encoder({ type: 'turn.failed', error: { message: 'failed' } })}\n`)
  codexTerminal.push(`${encoder({ type: 'item.completed', item: { id: 'a2', type: 'agent_message', text: '后续' } })}\n`)
  codexTerminal.end()
  assert.equal(codexTerminal.text(), '')
})

test('chat 安全统计：connect/idle/total/chat 超时阶段与重试尝试次数只经 onStats 回调', async () => {
  const neverSettles: Transport = async (_input, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'))
    }, { once: true })
  })
  const collect = () => {
    const list: AiRunStats[] = []
    return { list, onStats: (stats: AiRunStats) => list.push(stats) }
  }

  const connect = collect()
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: neverSettles, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi', onStats: connect.onStats,
  }, undefined, () => {}, { connectMs: 20, idleMs: 1000, totalMs: 1000 }), { ok: false, reason: 'timeout' })
  assert.deepEqual(connect.list, [{ attempts: 1, timeoutPhase: 'connect' }])

  const chatTimeout = collect()
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: neverSettles, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi', onStats: chatTimeout.onStats,
  }, undefined, undefined, { chatMs: 20 }), { ok: false, reason: 'timeout' })
  assert.deepEqual(chatTimeout.list, [{ attempts: 1, timeoutPhase: 'chat' }])

  const encoder = new TextEncoder()
  const idleHttp: Transport = async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"开头"}}]}\n\n'))
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const idle = collect()
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: idleHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi', onStats: idle.onStats,
  }, undefined, () => {}, { connectMs: 500, idleMs: 30, totalMs: 1000 }), { ok: false, reason: 'timeout' })
  assert.deepEqual(idle.list, [{ attempts: 1, timeoutPhase: 'idle' }])

  const totalHttp: Transport = async () => {
    let timer: ReturnType<typeof setInterval> | null = null
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        timer = setInterval(() => {
          try {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"x"}}]}\n\n'))
          } catch {
            if (timer !== null) clearInterval(timer)
          }
        }, 10)
        ;(timer as { unref?: () => void }).unref?.()
      },
      cancel() {
        if (timer !== null) clearInterval(timer)
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const total = collect()
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: totalHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi', onStats: total.onStats,
  }, undefined, () => {}, { connectMs: 100, idleMs: 200, totalMs: 40 }), { ok: false, reason: 'timeout' })
  assert.deepEqual(total.list, [{ attempts: 1, timeoutPhase: 'total' }])

  let retryCalls = 0
  const retryHttp: Transport = async () => {
    retryCalls += 1
    if (retryCalls === 1) return streamResponse(['data: {"error":{"code":"websocket_connection_limit_reached"}}\n\n'])
    return streamResponse(['data: {"choices":[{"delta":{"content":"重连成功"}}]}\n\n', 'data: [DONE]\n\n'])
  }
  const retry = collect()
  assert.deepEqual(await chat({
    userDataDir: 'unused', http: retryHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi', onStats: retry.onStats,
  }, undefined, () => {}), { ok: true, text: '重连成功' })
  assert.deepEqual(retry.list, [{ attempts: 2 }])
})

test('正文开头的 <think> 段算思考：切在分片中间、没有闭合、只在中间出现都认得清', () => {
  const run = (pieces: string[]) => {
    const d = createChatSseDecoder()
    const events: AiStreamEvent[] = []
    for (const content of pieces) events.push(...d.push(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`))
    events.push(...d.end())
    const join = (type: 'text' | 'reasoning') => events.map((e) => (e.type === type ? e.delta : '')).join('')
    return { text: join('text'), reasoning: join('reasoning'), final: d.result().text }
  }
  assert.deepEqual(run(['<thi', 'nk>先想', '一想</th', 'ink>\n\n答案']), { text: '答案', reasoning: '先想一想', final: '答案' })
  assert.deepEqual(run(['<thinking>想</thinking>', '好']), { text: '好', reasoning: '想', final: '好' })
  assert.deepEqual(run(['<think>没说完']), { text: '', reasoning: '没说完', final: '' })
  assert.deepEqual(run(['标签 <think> 是什么', '？']), { text: '标签 <think> 是什么？', reasoning: '', final: '标签 <think> 是什么？' })
  assert.deepEqual(run(['<', 'b>粗</b>']), { text: '<b>粗</b>', reasoning: '', final: '<b>粗</b>' })
})
