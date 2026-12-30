import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyAiStreamEvent,
  AI_STREAM_TEXT_MAX,
  createAssistantStreamState,
  createChatSseDecoder,
  createCliStreamDecoder,
  extractStreamingJsonAnswer,
  normalizeAiStreamEvent,
  parseAiStreamEnvelope,
  sanitizeAiStreamEventForIpc,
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

test('SSE 解码：CR/LF/CRLF 都是行边界；空 delta 不阻止整条 message 回填', () => {
  const decoder = createChatSseDecoder()
  const events: AiStreamEvent[] = []
  const payload = [
    'data: {"choices":[{"delta":{"content":""}}]}\r\r',
    'data: {"choices":[{"message":{"content":"最终正文"},"finish_reason":"stop"}]}\r\r',
    'data: [DONE]\r\n\r\n',
  ].join('')
  for (const chunk of [payload.slice(0, 42), payload.slice(42)]) events.push(...decoder.push(chunk))
  events.push(...decoder.end())
  assert.deepEqual(events, [{ type: 'text', delta: '最终正文' }])
  assert.deepEqual(decoder.result(), { text: '最终正文' })
  assert.equal(decoder.done(), true)

  const completion = createChatSseDecoder()
  const completionEvents = completion.push('data: {"choices":[{"text":"兼容正文","finish_reason":"stop"}]}\n\n')
  assert.deepEqual(completionEvents, [{ type: 'text', delta: '兼容正文' }])
  assert.deepEqual(completion.result(), { text: '兼容正文' })
})

test('SSE 解码：超大未终止行被封顶并拒绝作为完整回答', () => {
  const decoder = createChatSseDecoder()
  decoder.push('x'.repeat(2_500_000))
  decoder.end()
  assert.equal(decoder.result().text, null)
  assert.equal(decoder.complete(), false)
})

test('SSE 解码：传输上限之外失败，200k 预览上限之外仍完整结算', () => {
  const belowTransportLimit = createChatSseDecoder()
  const largeText = 'x'.repeat(250_000)
  belowTransportLimit.push(`data: ${JSON.stringify({ choices: [{ delta: { content: largeText } }] })}\n\n`)
  belowTransportLimit.push('data: [DONE]\n\n')
  assert.equal(belowTransportLimit.result()?.text?.length, largeText.length)
  assert.equal(belowTransportLimit.result()?.text?.endsWith('…'), false)

  const aboveTransportLimit = createChatSseDecoder()
  for (let i = 0; i < 9; i += 1) {
    aboveTransportLimit.push(`data: ${JSON.stringify({ choices: [{ delta: { content: 'x'.repeat(300_000) } }] })}\n\n`)
  }
  aboveTransportLimit.push('data: [DONE]\n\n')
  assert.equal(aboveTransportLimit.done(), true)
  assert.equal(aboveTransportLimit.complete(), false, '解码失败不是协议完结证据')
  assert.equal(aboveTransportLimit.result().text, null, '超限正文不可用预览片段授权成功')

  const wholeMessage = createChatSseDecoder()
  wholeMessage.push(`data: ${JSON.stringify({ choices: [{ message: { content: largeText }, finish_reason: 'stop' }] })}\n\n`)
  assert.equal(wholeMessage.result().text?.length, largeText.length, '整段回填也不能复用预览裁剪值')
})

test('SSE 解码：多行 data 事件把空 data 行计入有界预算', () => {
  const decoder = createChatSseDecoder()
  decoder.push(`${'data:\n'.repeat(16_385)}\n`)
  decoder.push('data: [DONE]\n\n')
  assert.equal(decoder.done(), true)
  assert.equal(decoder.complete(), false)
  assert.equal(decoder.result().text, null, '大量空 data 行不能绕过事件预算')
})

test('SSE 解码：CR 当下提交，CRLF 下一包不产生伪空行；malformed frame 阻止后续 DONE 成功', () => {
  const cr = createChatSseDecoder()
  cr.push('data: [DONE]\r\r')
  assert.equal(cr.done(), true, 'CR 是完整行边界，不应等下个 chunk')
  cr.push('\n')
  assert.equal(cr.done(), true)

  const malformed = createChatSseDecoder()
  malformed.push('data: {not json}\n\n')
  malformed.push('data: {"choices":[{"delta":{"content":"看似完整"}}]}\n\n')
  malformed.push('data: [DONE]\n\n')
  assert.equal(malformed.done(), true)
  assert.equal(malformed.complete(), false, '解码失败虽无需再读，但不构成协议成功终态')
  assert.equal(malformed.result().text, null, '坏帧不能夹在正文里后被 DONE 洗成成功')
})

test('SSE 解码：整段 message 快照替换时以最新权威内容结算', () => {
  const decoder = createChatSseDecoder()
  const events: AiStreamEvent[] = []
  events.push(...decoder.push('data: {"choices":[{"message":{"content":"旧快照"}}]}\n\n'))
  events.push(...decoder.push('data: {"choices":[{"message":{"content":"最新快照"},"finish_reason":"stop"}]}\n\n'))
  assert.deepEqual(events, [
    { type: 'text', delta: '旧快照' },
    { type: 'reset' },
    { type: 'text', delta: '最新快照' },
  ])
  assert.equal(decoder.result().text, '最新快照')

  const textSnapshots = createChatSseDecoder()
  textSnapshots.push('data: {"choices":[{"text":"之前"}]}\n\n')
  textSnapshots.push('data: {"choices":[{"text":"当前","finish_reason":"stop"}]}\n\n')
  assert.equal(textSnapshots.result().text, '当前')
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

test('HTTP SSE：UTF-8 字符跨字节 chunk 与 CRLF 仍按完整事件交付', async () => {
  const encoder = new TextEncoder()
  const payload = 'data: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\ndata: [DONE]\r\n\r\n'
  const bytes = encoder.encode(payload)
  const split = encoder.encode(payload.slice(0, payload.indexOf('好'))).length + 1
  const http: Transport = async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, split))
      controller.enqueue(bytes.slice(split))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  const events: AiStreamEvent[] = []
  const result = await chat({ userDataDir: 'unused', http, secrets: memSecrets }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, event => events.push(event))
  assert.deepEqual(result, { ok: true, text: '你好' })
  assert.deepEqual(events, [{ type: 'text', delta: '你好' }])
})

test('HTTP SSE：正文超传输上限立即取消 reader，不能等 EOF 或以截断预览成功', async () => {
  const frame = `data: ${JSON.stringify({ choices: [{ delta: { content: 'x'.repeat(300_000) } }] })}\n\n`
  let readerCancelled = false
  const http: Transport = async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < 7; i += 1) controller.enqueue(new TextEncoder().encode(frame))
    },
    cancel() {
      readerCancelled = true
      return new Promise<void>(() => {})
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  const started = Date.now()
  const result = await chat({ userDataDir: 'unused', http, secrets: memSecrets }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, () => {})
  assert.deepEqual(result, { ok: false, reason: 'bad-response' })
  assert.ok(Date.now() - started < 1000)
  assert.equal(readerCancelled, true)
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

test('长工具 ID 同前缀不合并，重放、子代理、历史和打断快照共用有界键', () => {
  const prefix = 'p'.repeat(120)
  const first = { id: prefix + 'a', name: 'read', args: '', status: 'failed', output: 'first' } as const
  const second = { ...first, id: prefix + 'b', status: 'success', output: 'second' } as const
  let stream = createAssistantStreamState()
  for (const call of [first, second, first]) stream = applyAiStreamEvent(stream, { type: 'tool', ...call })
  assert.deepEqual(stream.tools.map(tool => tool.output), ['first', 'second'])
  const ids = stream.tools.map(tool => tool.id)
  assert.ok(ids.every(id => id.length <= 120))
  assert.notEqual(ids[0], ids[1])
  const subagent = { id: 'worker', status: 'running', toolId: second.id } as const
  stream = applyAiStreamEvent(stream, { type: 'subagent', ...subagent })
  assert.equal(stream.subagents[0]?.toolId, ids[1])
  const tools = [first, second, first]
  const message = { question: 'q', text: 'a', tools, subagents: [subagent], steers: [{ text: 'more', tools }] }
  const normalized = normalizeAssistantSessions({ sessions: [{ id: 's', createdAt: 1, updatedAt: 2, messages: [message] }] })
  const saved = normalized.sessions[0]!.messages[0]!
  assert.deepEqual(saved.tools?.map(tool => tool.id), ids)
  assert.deepEqual(saved.steers?.[0]?.tools?.map(tool => tool.id), ids)
  assert.equal(saved.subagents?.[0]?.toolId, ids[1])
  assert.deepEqual(normalizeAssistantSessions(normalized), normalized)
})

test('长工具 ID 保持审批占位接管，脱敏后仍区分工具并关联子代理', () => {
  const redact = (text: string) => text.replace(/private-\w+/g, '***')
  let stream = createAssistantStreamState()
  const run = (event: AiStreamEvent) => {
    const safe = sanitizeAiStreamEventForIpc(event, redact)
    assert.doesNotMatch(JSON.stringify(safe), /private-/)
    stream = applyAiStreamEvent(stream, safe)
  }
  run({ type: 'tool', id: 'approval:' + 'p'.repeat(150), name: 'read', status: 'awaiting-approval' })
  run({ type: 'tool', id: 'private-one', name: 'read', status: 'success' })
  run({ type: 'tool', id: 'private-two', name: 'read', status: 'failed' })
  run({ type: 'subagent', id: 'worker', status: 'running', toolId: 'private-two' })
  assert.deepEqual(stream.tools.map(tool => tool.status), ['success', 'failed'])
  assert.equal(stream.subagents[0]?.toolId, stream.tools[1]?.id)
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
  s = applyAiStreamEvent(s, { type: 'tool', id: 'd1', status: 'failed', error: 'approval-denied' })
  assert.equal(s.tools[1]!.status, 'denied')
  assert.equal(s.tools[1]!.output, 'approval-denied', '拒绝后的同一失败事件重放不重复拼接')
  assert.equal(sanitizeToolText({ secret: '\x1b[31mred\u0000' }).includes('\x1b'), false)
})

test('失败工具事件按调用和错误文本幂等；保留不同失败与普通重复文本', () => {
  const failure = { type: 'tool', id: 'tool-a', name: 'read', status: 'failed', error: 'E' } as const
  const once = applyAiStreamEvent(createAssistantStreamState(), failure)
  assert.equal(once.tools[0]!.output, 'E')
  assert.deepEqual(applyAiStreamEvent(once, failure), once, '连续同一失败重放不重复拼接文本')

  const otherError = applyAiStreamEvent(once, { ...failure, error: 'F' })
  assert.equal(otherError.tools[0]!.output, 'E · F', '同一调用的不同错误均保留')
  assert.deepEqual(applyAiStreamEvent(otherError, { ...failure, error: 'F' }), otherError)

  const otherTool = applyAiStreamEvent(otherError, { ...failure, id: 'tool-b' })
  assert.deepEqual(otherTool.tools.map(tool => tool.output), ['E · F', 'E'], '不同工具的相同错误分别显示')

  const sameVisibleText = applyAiStreamEvent(createAssistantStreamState(), {
    type: 'tool', id: 'tool-c', status: 'running', output: 'E',
  })
  const repeatedAsFailure = applyAiStreamEvent(sameVisibleText, {
    type: 'tool', id: 'tool-c', status: 'failed', error: 'E',
  })
  assert.equal(repeatedAsFailure.tools[0]!.output, 'E · E', '普通 output 与 failure error 相同仍分别保留')

  const failureWithFields = applyAiStreamEvent(once, {
    type: 'tool', id: 'tool-a', name: 'read-again', args: '{"retry":true}', status: 'running', output: 'fresh', error: 'E',
  })
  assert.equal(failureWithFields.tools[0]!.name, 'read-again')
  assert.equal(failureWithFields.tools[0]!.args, '{"retry":true}')
  assert.equal(failureWithFields.tools[0]!.output, 'fresh · E', '同报错事件仍更新新 output，错误各保留一次')
  assert.equal(failureWithFields.tools[0]!.status, 'running', '同报错事件仍更新 status')

  const pairedFailure = { type: 'tool', id: 'tool-pair', status: 'failed', output: 'O', error: 'E' } as const
  let paired = applyAiStreamEvent(createAssistantStreamState(), pairedFailure)
  assert.equal(paired.tools[0]!.output, 'O · E', '同一事件的普通 output 与 error 都保留')
  paired = applyAiStreamEvent(paired, pairedFailure)
  assert.equal(paired.tools[0]!.output, 'O · E', '第二次完全重放保持同一显示')
  paired = applyAiStreamEvent(paired, pairedFailure)
  assert.equal(paired.tools[0]!.output, 'O · E', '第三次完全重放仍保持同一显示')

  let retried = applyAiStreamEvent(once, { type: 'tool', id: 'tool-a', status: 'running', output: 'retrying' })
  retried = applyAiStreamEvent(retried, { type: 'tool', id: 'tool-a', status: 'failed', error: 'E' })
  assert.equal(retried.tools[0]!.output, 'retrying · E', '失败→运行→相同失败仍记录新失败')

  const afterReplay = applyAiStreamEvent(once, { type: 'tool', id: 'tool-a', status: 'running', output: 'later output' })
  assert.equal(afterReplay.tools[0]!.output, 'later output', '重放后续普通 output 可更新')

  let normal = applyAiStreamEvent(createAssistantStreamState(), { type: 'tool', id: 'tool-d', status: 'running', output: 'partial' })
  normal = applyAiStreamEvent(normal, { type: 'tool', id: 'tool-d', status: 'success', output: 'done' })
  assert.equal(normal.tools[0]!.output, 'done')
  assert.equal(normal.tools[0]!.status, 'success')
})

test('Codex item.updated/item.completed 同一失败调用只呈现一次错误', () => {
  const decoder = createCliStreamDecoder('codex')
  const item = { id: 'tool-replay', type: 'function_call', name: 'qua_read', arguments: '{}', status: 'failed', error: 'E' }
  const events: AiStreamEvent[] = [
    ...decoder.push(`${JSON.stringify({ type: 'item.updated', item })}\n`),
    ...decoder.push(`${JSON.stringify({ type: 'item.completed', item })}\n`),
    ...decoder.end(),
  ]
  const toolEvents = events.filter((event): event is Extract<AiStreamEvent, { type: 'tool' }> => event.type === 'tool')
  assert.equal(toolEvents.length, 2, 'adapter 的两种终态事件都到达 reducer')
  const state = toolEvents.reduce(applyAiStreamEvent, createAssistantStreamState())
  assert.equal(state.tools[0]!.output, 'E')
  assert.equal(state.tools.length, 1)
})

test('流式 JSON 答案预览：只取 answer 字符串并正确处理转义与残缺 unicode', () => {
  assert.equal(extractStreamingJsonAnswer('{"answer":"你好\\n世'), '你好\n世')
  assert.equal(extractStreamingJsonAnswer('{"citations":[],"answer":"\\u4f60\\u597d","x":1}'), '你好')
  assert.equal(extractStreamingJsonAnswer('{"answer":"A\\"B\\\\C'), 'A"B\\C')
  assert.equal(extractStreamingJsonAnswer('{"foo":"bar"}'), '')
  assert.equal(extractStreamingJsonAnswer('not json'), '')
  assert.equal(extractStreamingJsonAnswer('{"answer":"\\u12'), '')
  assert.equal(extractStreamingJsonAnswer('{"citations":[{"answer":"nested leak"}],"answer":"root answer"}'), 'root answer')
  assert.equal(extractStreamingJsonAnswer('{"note":"literal \\"answer\\":\\"string leak\\"","answer":"safe"}'), 'safe')
  assert.equal(extractStreamingJsonAnswer('{"answer":{"answer":"nested value"}}'), '')
  assert.equal(extractStreamingJsonAnswer('{"error":{"answer":"error payload"}}'), '')
  assert.equal(extractStreamingJsonAnswer('{"answers":"wrong key"}'), '')
  assert.equal(extractStreamingJsonAnswer('{"\\u0061nswer":"escaped key"}'), 'escaped key')
  assert.equal(extractStreamingJsonAnswer('{"answer":"first","answer":"last"}'), 'last')
  assert.equal(extractStreamingJsonAnswer('{"answer":"\\uD83D'), '', '未配对的高代理项不能进入逐帧预览')
  assert.equal(extractStreamingJsonAnswer('{"answer":"\\uD83D\\uDE00"}'), '😀')
  assert.equal(extractStreamingJsonAnswer('{"answer":"\\uD83D"}').charCodeAt(0), 0xd83d, '闭合 JSON 字符串遵循 JSON.parse 的原值语义')

  const fragmented = '{"meta":{"answer":"nested","note":"fake \\"answer\\":\\"field\\""},"answer":"A\\"B\\\\C\\n\\u4f60\\uD83D\\uDE00"}'
  let prefix = ''
  let preview = ''
  for (const character of fragmented) {
    prefix += character
    preview = extractStreamingJsonAnswer(prefix)
    assert.equal(preview.includes('nested'), false)
    assert.equal(preview.includes('fake'), false)
    assert.equal(/[\uD800-\uDBFF]$/.test(preview), false, '任何分片边界都不输出孤立高代理项')
  }
  assert.equal(preview, 'A"B\\C\n你😀')
})

test('预览截断保留完整代理对和真实省略号，短增量不能穿过已截断的前缀', () => {
  const limit = AI_STREAM_TEXT_MAX
  for (const [count, tail, expected] of [
    [limit - 1, '😀', '…'],
    [limit - 2, '😀X', '😀…'],
    [limit - 2, '…😀', '……'],
    [limit - 2, '…tail', '……'],
    [limit - 1, 'xtail', '…'],
  ] as const) {
    const prefix = 'x'.repeat(count)
    const once = normalizeAiStreamEvent({ type: 'text', delta: prefix + tail })
    assert.ok(once?.type === 'text')
    assert.equal(once.delta, prefix + expected)
    const state = applyAiStreamEvent(createAssistantStreamState(), once)
    assert.equal(applyAiStreamEvent(state, { type: 'text', delta: 'z' }).text, prefix + expected)
  }
  assert.equal(sanitizeToolText('y'.repeat(119) + '😀', 120), 'y'.repeat(119) + '…')
  assert.equal(sanitizeToolText('y'.repeat(118) + '😀X', 120), 'y'.repeat(118) + '😀…')
})

test('SSE 整段快照的推理与回答同步处理相同、累进和回改', () => {
  const decoder = createChatSseDecoder()
  const stateEvents: AiStreamEvent[] = []
  const frame = (reasoning: string, text: string) => `data: ${JSON.stringify({
    choices: [{ message: { reasoning_content: reasoning, content: text } }],
  })}\n\n`
  stateEvents.push(...decoder.push(frame('先想', '答')))
  stateEvents.push(...decoder.push(frame('先想', '答')), ...decoder.push(frame('先想清楚', '答案')))
  stateEvents.push(...decoder.push(frame('改成这个思路', '修订答案')))

  let state = createAssistantStreamState()
  for (const event of stateEvents) state = applyAiStreamEvent(state, event)
  assert.equal(state.reasoning, '改成这个思路')
  assert.equal(state.text, '修订答案')

  const deltaPriority = createChatSseDecoder()
  const deltaEvents = deltaPriority.push('data: {"choices":[{"delta":{"reasoning_content":"实时思考"}}]}\n\n')
  deltaEvents.push(...deltaPriority.push(frame('整段推理不覆盖', '回答')))
  let deltaState = createAssistantStreamState()
  for (const event of deltaEvents) deltaState = applyAiStreamEvent(deltaState, event)
  assert.equal(deltaState.reasoning, '实时思考')
  assert.equal(deltaState.text, '回答')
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

test('Codex 子线程重连、推理与迟到结果不会中断或污染主回答', () => {
  const decoder = createCliStreamDecoder('codex')
  const lines = [
    { type: 'thread.started', thread_id: 'notes' },
    { type: 'item.completed', item: { type: 'collab_tool_call', tool: 'spawn_agent', id: 'spawn', status: 'completed',
      error: null, receiver_thread_ids: [' child ', 'unavailable'] } },
    { type: 'error', thread_id: 'child', message: 'Reconnecting... 1/5 (lost connection)' },
    { type: 'agent_reasoning', thread_id: 'child', text: 'child-only progress' },
    { type: 'reasoning', thread_id: 'unknown', text: 'other progress' },
    { type: 'turn.completed', thread_id: 'child' },
    { type: 'item.completed', item: { type: 'collab_tool_call', tool: 'wait', id: 'wait',
      agents_states: { child: { status: 'completed', message: '已核对三个来源' },
        unavailable: { status: 'failed', message: '未附上原文' }, unknown: { status: 'unrecognized' } } } },
    { type: 'item.completed', thread_id: 'notes', item: { type: 'agent_message', id: 'answer', text: '正文' } },
  ]
  const events = decoder.push(lines.map(line => JSON.stringify(line)).join('\n') + '\n')
  const state = events.reduce(applyAiStreamEvent, createAssistantStreamState())
  assert.equal(state.text, '正文')
  assert.equal(state.reasoning, '')
  assert.equal(state.subagents.length, 2)
  assert.deepEqual(state.subagents.map(item => [item.id, item.status, item.text, item.error]), [
    ['child', 'completed', '已核对三个来源', undefined],
    ['unavailable', 'failed', '', '未附上原文'],
  ])
})

test('Codex JSONL：snake_case todo 与 child 生命周期按 thread_id 归属；wrapper 不推断完成', () => {
  const decoder = createCliStreamDecoder('codex')
  const events: AiStreamEvent[] = []
  const push = (value: unknown) => events.push(...decoder.push(`${JSON.stringify(value)}\n`))
  push({ type: 'thread.started', thread_id: 'root-main' })
  push({
    type: 'item.completed',
    item: {
      id: 'spawn-1', type: 'collab_tool_call', tool: 'multi_agent_v1.spawn_agent',
      arguments: JSON.stringify({ task_name: 'fixture-child' }),
      prompt: '检查测试边界', model: 'gpt-6-luna',
      receiver_thread_ids: ['child-1'],
      agents_states: { 'child-1': { status: 'running' } },
    },
  })
  push({ type: 'item.completed', thread_id: 'child-1', item: { id: 'c1', type: 'agent_message', text: '子任务结果' } })
  push({
    type: 'item.updated', thread_id: 'child-1',
    item: { id: 'todo-child', type: 'todo_list', items: [{ text: '子任务步骤', completed: false }] },
  })
  push({
    type: 'item.updated', thread_id: 'root-main',
    item: { id: 'todo-parent', type: 'todo_list', items: [{ text: '父计划', completed: true }, { text: '后续', completed: false }] },
  })
  push({
    type: 'item.completed',
    item: { id: 'spawn-1', type: 'collab_tool_call', receiver_thread_ids: ['child-1'], agents_states: { 'child-1': { status: 'running' } } },
  })
  const wrapperEvents = events.filter((event): event is Extract<AiStreamEvent, { type: 'subagent' }> => event.type === 'subagent')
  assert.equal(wrapperEvents.some(event => event.id === 'child-1' && event.status === 'completed'), false, 'tool wrapper 完成不是 child 完成证据')
  push({ type: 'turn.completed', thread_id: 'child-1', usage: { input_tokens: 1, output_tokens: 2 } })
  push({ type: 'item.completed', thread_id: 'child-before-collab', item: { id: 'c2', type: 'agent_message', text: '先到达的 child 内容' } })
  assert.equal(decoder.text(), '', '已识别 child thread 的正文不能进入父回答')
  assert.equal(decoder.usage(), undefined, 'child usage 不应覆盖父线程统计')
  const child = events.filter((event): event is Extract<AiStreamEvent, { type: 'subagent' }> => event.type === 'subagent')
  assert.equal(child.some(event => event.id === 'child-1' && event.delta === '子任务结果'), true)
  assert.equal(child.some(event => event.id === 'child-1' && event.name === 'fixture-child' && event.task === '检查测试边界' && event.model === 'gpt-6-luna' && event.toolId === 'spawn-1'), true)
  assert.equal(child.some(event => event.id === 'child-1' && event.plan?.steps[0]?.step === '子任务步骤'), true)
  assert.equal(child.some(event => event.id === 'child-before-collab'), false,
    '有 root thread_id 时，未被 spawn/started 证实的其他线程既不能泄漏到父文，也不造 child 行')
  assert.equal(child.some(event => event.id === 'child-1' && event.status === 'completed'), true, 'child turn.completed 是明确完成证据')
  const plans = events.filter((event): event is Extract<AiStreamEvent, { type: 'plan' }> => event.type === 'plan')
  assert.deepEqual(plans, [{ type: 'plan', plan: { steps: [
    { step: '父计划', status: 'completed' }, { step: '后续', status: 'pending' },
  ] } }], '子线程 todo 只附到对应 child，父计划保留原状态')

  const root = applyAiStreamEvent(createAssistantStreamState(), plans[0]!)
  assert.equal(root.plan?.steps[0]?.status, 'completed')
  assert.equal(applyAiStreamEvent(root, plans[0]!), root, '相同快照不制造新状态')
  assert.equal(applyAiStreamEvent(root, { type: 'plan', plan: null }).plan, undefined, '明确空列表清除计划')
  const redacted = normalizeAiStreamEvent({ type: 'plan', plan: { steps: [{ step: '计划', status: 'pending' }] } })
  assert.deepEqual(redacted, { type: 'plan', plan: { steps: [{ step: '计划', status: 'pending' }] } })
  assert.deepEqual(sanitizeAiStreamEventForIpc({ type: 'plan', plan: { steps: [{ step: '用户 alice@example.test', status: 'pending' }] } }, text => text.replace('alice@example.test', '[email]')),
    { type: 'plan', plan: { steps: [{ step: '用户 [email]', status: 'pending' }] } })
  assert.deepEqual(sanitizeAiStreamEventForIpc({
    type: 'subagent', id: 'child-1', model: 'model alice@example.test', restart: true,
    plan: { steps: [{ step: '引用 alice@example.test', status: 'pending' }] },
  }, text => text.replace('alice@example.test', '[email]')), {
    type: 'subagent', id: 'child-1', model: 'model [email]', restart: true,
    plan: { steps: [{ step: '引用 [email]', status: 'pending' }] },
  })

  push({ type: 'item.completed', item: { id: 'activity-1', type: 'sub_agent_activity', agent_thread_id: 'child-2', kind: 'started', agent_path: 'root/reviewer' } })
  push({ type: 'turn.failed', thread_id: 'child-2', error: { message: 'child failed' } })
  push({
    type: 'item.completed',
    item: {
      id: 'followup-1', type: 'collab_tool_call', tool: 'multi_agent_v1.followup_task',
      arguments: JSON.stringify({ message: '再检查一处', model: 'gpt-6-luna' }),
      receiver_thread_ids: ['child-2'],
    },
  })
  const restarted = events.filter((event): event is Extract<AiStreamEvent, { type: 'subagent' }> => event.type === 'subagent')
    .find(event => event.id === 'child-2' && event.restart === true)
  assert.ok(restarted, '只有明确 followup 生命周期重新打开同一 child id')
  let childState = applyAiStreamEvent(createAssistantStreamState(), restarted!)
  assert.equal(childState.subagents[0]?.status, 'running')
  assert.equal(childState.subagents[0]?.task, '再检查一处')
  assert.equal(childState.subagents[0]?.model, 'gpt-6-luna')
  assert.equal(decoder.text(), '', 'child 失败与 followup 事件不污染父正文')
})

test('Codex child lifecycle：只对一次明确 followup 重开；wrapper 失败/控制事件不造成功', () => {
  const decoder = createCliStreamDecoder('codex')
  const events: AiStreamEvent[] = []
  const push = (value: unknown) => events.push(...decoder.push(`${JSON.stringify(value)}\n`))
  push({ type: 'thread.started', thread_id: 'root-life' })
  push({ type: 'item.completed', item: {
    id: 'bad-target', type: 'collab_tool_call', tool: 'followup_task', status: 'completed', receiver_thread_ids: ['root-life'],
  } })
  push({ type: 'item.completed', item: {
    id: 'spawn-cancelled', type: 'collab_tool_call', tool: 'spawn_agent', status: 'cancelled', receiver_thread_ids: ['child-cancelled'],
  } })
  push({ type: 'item.completed', item: {
    id: 'spawn-failed', type: 'collab_tool_call', tool: 'spawn_agent', status: 'failed', receiver_thread_ids: [],
  } })
  push({ type: 'item.completed', item: {
    id: 'spawn-real', type: 'collab_tool_call', tool: 'spawn_agent', status: 'completed', receiver_thread_ids: ['child-life'],
  } })
  push({ type: 'item.completed', item: {
    id: 'spawn-failed-with-id', type: 'collab_tool_call', tool: 'spawn_agent', status: 'errored', receiver_thread_ids: ['child-failed'],
  } })
  push({ type: 'item.completed', item: {
    id: 'start-child', type: 'sub_agent_activity', agent_thread_id: 'child-life', kind: 'started',
  } })
  push({ type: 'item.started', item: {
    id: 'followup-2', type: 'collab_tool_call', tool: 'followup_task', receiver_thread_ids: ['child-life'], prompt: '新任务',
  } })
  push({ type: 'item.completed', item: {
    id: 'followup-2', type: 'collab_tool_call', tool: 'followup_task', status: 'completed', receiver_thread_ids: ['child-life'], prompt: '新任务',
  } })
  push({ type: 'item.completed', item: {
    id: 'send-input', type: 'collab_tool_call', tool: 'send_input', status: 'completed', receiver_thread_ids: ['child-life'], prompt: '补充消息',
  } })
  push({ type: 'item.completed', item: {
    id: 'interrupt-failed', type: 'collab_tool_call', tool: 'interrupt_agent', status: 'failed', receiver_thread_ids: ['child-life'],
  } })
  const beforeClose = events.filter((event): event is Extract<AiStreamEvent, { type: 'subagent' }> => event.type === 'subagent')
  assert.equal(beforeClose.some(event => event.id === 'child-life' && event.status === 'cancelled'), false,
    'failed interrupt_agent does not report cancellation')
  for (const [id, tool] of [['send-message', 'send_message'], ['wait-child', 'wait'], ['list-child', 'list_agents']]) {
    push({ type: 'item.completed', item: {
      id, type: 'collab_tool_call', tool, status: 'completed', receiver_thread_ids: ['child-life'], prompt: '普通控制消息',
    } })
  }
  push({ type: 'item.completed', item: {
    id: 'close-success', type: 'collab_tool_call', tool: 'close_agent', status: 'completed', receiver_thread_ids: ['child-life'],
  } })
  push({ type: 'item.started', item: {
    id: 'camel-followup', type: 'collab_tool_call', tool: 'followupTask', receiver_thread_ids: ['child-life'], prompt: '新一轮任务',
  } })
  push({ type: 'item.completed', item: {
    id: 'camel-followup', type: 'collab_tool_call', tool: 'followupTask', status: 'completed', receiver_thread_ids: ['child-life'], prompt: '新一轮任务',
  } })
  push({ type: 'item.completed', item: {
    id: 'unknown-activity-1', type: 'sub_agent_activity', agent_thread_id: 'missing-child', kind: 'completed',
  } })
  push({ type: 'item.completed', item: {
    id: 'unknown-activity-2', type: 'sub_agent_activity', agent_thread_id: 'missing-child', kind: 'completed',
  } })
  push({ type: 'turn.completed', thread_id: 'untracked-thread', usage: { input_tokens: 90, output_tokens: 90 } })

  const subagents = events.filter((event): event is Extract<AiStreamEvent, { type: 'subagent' }> => event.type === 'subagent')
  const restartEvents = subagents.filter(event => event.id === 'child-life' && event.restart === true)
  assert.equal(restartEvents.filter(event => event.task === '新任务').length, 1,
    'item.started + item.completed for one followup emits one restart authorization')
  assert.equal(restartEvents.filter(event => event.task === '新一轮任务').length, 1,
    'camelCase followupTask also starts one explicit new task exactly once')
  assert.equal(subagents.some(event => event.id === 'child-life' && event.task === '补充消息' && event.restart), false,
    'send_input is communication, not a new task lifecycle')
  assert.equal(subagents.some(event => event.id === 'child-life' && event.status === 'cancelled'), true,
    'successful close_agent is explicit terminal control')
  assert.equal(subagents.some(event => event.id === 'child-life' && event.status === 'completed'), false,
    'tool wrapper completion never means child work completed')
  assert.equal(subagents.some(event => event.id === 'child-failed' && event.status === 'failed'), true,
    'failed spawn with a concrete receiver cannot appear successful')
  assert.equal(subagents.some(event => event.id === 'child-cancelled' && event.status === 'cancelled'), true,
    'cancelled spawn cannot appear successful')
  assert.equal(subagents.some(event => event.id === 'root-life'), false, 'root thread id is never routed into child state')
  assert.equal(subagents.some(event => event.id === 'missing-child'), false,
    'repeated completion activity without a known/started child cannot create a row')
  assert.equal(subagents.some(event => event.id === 'untracked-thread'), false,
    'a non-root thread id without child evidence is isolated without a synthetic row')
  assert.equal(decoder.usage(), undefined, 'untracked child completion cannot overwrite root usage')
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
  let doneBody: ReadableStream<Uint8Array> | undefined
  const doneEvents: AiStreamEvent[] = []
  const doneHttp: Transport = async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"<th"}}]}\n\n'))
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      },
      cancel() {
        readerCancelled = true
        return new Promise<void>(() => {})
      },
    })
    doneBody = body
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const started = Date.now()
  const result = await chat({
    userDataDir: 'unused', http: doneHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, event => doneEvents.push(event), { connectMs: 5000, idleMs: 5000, totalMs: 5000 })
  assert.deepEqual(result, { ok: true, text: '<th' })
  assert.deepEqual(doneEvents, [{ type: 'text', delta: '<th' }], '[DONE] 前缓存的字面尾巴只 flush 一次')
  assert.ok(Date.now() - started < 1000, '[DONE] 后不应等待 EOF/超时')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(readerCancelled, true, '[DONE] 后应取消 reader 释放响应体')
  assert.equal(doneBody?.locked, false, '结束后必须释放 reader 锁')

  const cancelAtTerminal = new AbortController()
  const cancelledAfterText = await chat({
    userDataDir: 'unused',
    http: async () => streamResponse([
      'data: {"choices":[{"delta":{"content":"正文"}}]}\n\n',
      'data: [DONE]\n\n',
    ]),
    secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, cancelAtTerminal.signal, () => cancelAtTerminal.abort(), { connectMs: 1000, idleMs: 1000, totalMs: 1000 })
  assert.deepEqual(cancelledAfterText, { ok: false, reason: 'cancelled' }, '取消优先于同一批次中的 DONE 成功')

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

  const uncooperativeBodyHttp: Transport = async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"正文"}}]}\n\n'))
    },
    cancel() {
      return new Promise<void>(() => {})
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  const bodyCancelController = new AbortController()
  const bodyCancelPending = chat({
    userDataDir: 'unused', http: uncooperativeBodyHttp, secrets: memSecrets,
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, bodyCancelController.signal, () => {}, { connectMs: 1000, idleMs: 1000, totalMs: 2000 })
  setTimeout(() => bodyCancelController.abort(), 20)
  assert.deepEqual(await bodyCancelPending, { ok: false, reason: 'cancelled' }, '不可合作的 body.cancel 不得挂住停止')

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
