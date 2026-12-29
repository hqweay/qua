import { test } from 'node:test'
import assert from 'node:assert/strict'
import { httpChatResult } from '../src/core/ai/http-protocol.ts'
import { createChatSseDecoder, type AiStreamEvent } from '../src/core/ai/stream.ts'

function frames(...objects: unknown[]): string {
  return objects.map(value => `data: ${JSON.stringify(value)}\n\n`).join('')
}

test('原生 API 在整包和流式场景一致区分正常空错误、输出上限、拒绝和未完成工具调用', () => {
  const completed = {
    status: 'completed', error: null, incomplete_details: null,
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'valid text' }] }],
  }
  assert.equal(httpChatResult(completed, 'responses').text, 'valid text')
  const streamed = createChatSseDecoder('responses')
  streamed.push(frames({ type: 'response.completed', response: completed }))
  assert.equal(streamed.result().text, 'valid text')
  const partial = { allowTruncated: true }
  for (const stop of ['refusal', 'pause_turn', 'tool_use']) {
    const decoder = createChatSseDecoder('anthropic')
    const content = [{ type: 'text', text: 'partial' }]
    const msg = { content, stop_reason: stop }
    assert.equal(httpChatResult(msg, 'anthropic', partial).text, null)
    decoder.push(frames(
      { type: 'content_block_start', content_block: content[0] },
      { type: 'message_delta', delta: { stop_reason: stop } }, { type: 'message_stop' },
    ))
    assert.equal(decoder.result(partial).text, null)
  }
  for (const finishReason of ['SAFETY', 'RECITATION', 'BLOCKLIST', 'MALFORMED_FUNCTION_CALL', 'PROHIBITED_CONTENT']) {
    const response = { candidates: [{ content: { parts: [{ text: 'partial' }] }, finishReason }] }
    assert.equal(httpChatResult(response, 'gemini', partial).text, null)
    const decoder = createChatSseDecoder('gemini')
    assert.deepEqual(decoder.push(frames(response)), [])
    assert.equal(decoder.result(partial).text, null)
  }
  for (const response of [
    { status: 'failed', error: { message: 'error' } },
    { status: 'cancelled' },
    { status: 'incomplete', incomplete_details: { reason: 'content_filter' } },
  ]) {
    const body = { ...response, output_text: 'unverified' }
    assert.equal(httpChatResult(body, 'responses', partial).text, null)
    const decoder = createChatSseDecoder('responses')
    decoder.push(frames(
      { type: 'response.output_text.delta', delta: 'partial' },
      { type: response.status === 'incomplete' ? 'response.incomplete' : 'response.completed', response },
    ))
    assert.equal(decoder.result(partial).text, null)
  }
})

test('HTTP SSE Responses: split semantic deltas, terminal snapshot does not repeat text, usage is retained', () => {
  const decoder = createChatSseDecoder('responses')
  const all: AiStreamEvent[] = []
  const wire = frames(
    { type: 'response.reasoning_summary_text.delta', delta: 'Public summary ' },
    { type: 'response.output_text.delta', delta: 'Answer ' },
    { type: 'response.output_text.delta', delta: 'complete.' },
    { type: 'response.output_text.done', text: 'Answer complete.' },
    {
      type: 'response.completed',
      response: {
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Answer complete.' }] }],
        usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20 },
      },
    },
  )
  for (let offset = 0; offset < wire.length; offset += 11) all.push(...decoder.push(wire.slice(offset, offset + 11)))
  all.push(...decoder.end())
  assert.deepEqual(all, [
    { type: 'reasoning', delta: 'Public summary ' },
    { type: 'text', delta: 'Answer ' },
    { type: 'text', delta: 'complete.' },
  ])
  assert.equal(decoder.complete(), true)
  assert.equal(decoder.result().text, 'Answer complete.')
  assert.equal(decoder.result().usage?.input, 12)
  assert.equal(decoder.result().usage?.output, 8)
  assert.equal(decoder.done(), true, 'response.completed lets the transport stop without waiting for EOF')

  const finalOnly = createChatSseDecoder('responses')
  finalOnly.push(frames({
    type: 'response.completed',
    response: { output_text: 'Terminal only' },
  }))
  assert.deepEqual(finalOnly.result().text, 'Terminal only', 'completed snapshot can supply text without deltas')
  assert.equal(finalOnly.done(), true)

  const privateReasoning = createChatSseDecoder('responses')
  privateReasoning.push(frames({
    type: 'response.completed',
    response: { output: [{ type: 'reasoning', encrypted_content: 'private blob', summary: [] }] },
  }))
  assert.equal(privateReasoning.result().text, null, 'private reasoning metadata cannot become answer text')

  const droppedTail = createChatSseDecoder('responses')
  const repair: AiStreamEvent[] = []
  repair.push(...droppedTail.push(frames({ type: 'response.output_text.delta', delta: 'Answer' })))
  repair.push(...droppedTail.push(frames({
    type: 'response.completed', response: { output_text: 'Answer with recovered tail' },
  })))
  assert.deepEqual(repair, [
    { type: 'text', delta: 'Answer' },
    { type: 'text', delta: ' with recovered tail' },
  ], 'completed snapshot recovers only text missing from deltas')
  assert.equal(droppedTail.result().text, 'Answer with recovered tail')

  const incomplete = createChatSseDecoder('responses')
  incomplete.push(frames({
    type: 'response.incomplete',
    response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output_text: '{"cut":' },
  }))
  assert.equal(incomplete.complete(), true)
  assert.equal(incomplete.result().text, null, 'incomplete JSON stays rejected under strict/default result policy')
  assert.equal(incomplete.result({ allowTruncated: true }).text, '{"cut":', 'known partial body remains available when truncation is allowed')
})

test('HTTP SSE Anthropic: text and thinking deltas stay separate; message_stop is terminal', () => {
  const decoder = createChatSseDecoder('anthropic')
  const all: AiStreamEvent[] = []
  const wire = frames(
    { type: 'message_start', message: { usage: { input_tokens: 4, cache_read_input_tokens: 2 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Reason ' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hi.' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
    { type: 'message_stop' },
  )
  all.push(...decoder.push(wire))
  all.push(...decoder.end())
  assert.deepEqual(all, [
    { type: 'reasoning', delta: 'Reason ' },
    { type: 'text', delta: 'Hi.' },
  ])
  assert.equal(decoder.complete(), true)
  assert.equal(decoder.result().text, 'Hi.')
  assert.equal(decoder.result().usage?.input, 6)
  assert.equal(decoder.result().usage?.output, 3)
})

test('HTTP SSE Gemini: candidate parts classify thought, finishReason ends, usageMetadata is retained', () => {
  const decoder = createChatSseDecoder('gemini')
  const all = decoder.push(frames({
    candidates: [
      { content: { parts: [{ text: 'Plan', thought: true }, { text: 'Result' }] }, finishReason: 'STOP' },
      { content: { parts: [{ text: 'second candidate must stay out' }] }, finishReason: 'STOP' },
    ],
    usageMetadata: {
      promptTokenCount: 9,
      candidatesTokenCount: 5,
      thoughtsTokenCount: 2,
      totalTokenCount: 14,
    },
  }))
  assert.deepEqual(all, [
    { type: 'reasoning', delta: 'Plan' },
    { type: 'text', delta: 'Result' },
  ])
  assert.equal(decoder.complete(), true)
  assert.equal(decoder.result().text, 'Result')
  assert.equal(decoder.result().usage?.input, 9)
  assert.equal(decoder.result().usage?.output, 5)
  assert.equal(decoder.result().usage?.extra?.detail.reasoningTokens, 2)

  const limited = createChatSseDecoder('gemini')
  limited.push(frames({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'partial' }] } }] }))
  limited.end()
  assert.equal(limited.complete(), true)
  assert.equal(limited.result().text, null, 'provider truncation remains rejected by default')
})

test('HTTP SSE native protocol selection leaves legacy Chat Completions default intact', () => {
  const oldDefault = createChatSseDecoder()
  oldDefault.push(frames({ choices: [{ delta: { content: 'legacy' }, finish_reason: 'stop' }] }))
  assert.equal(oldDefault.complete(), true)
  assert.equal(oldDefault.result().text, 'legacy')

  const wrongProtocol = createChatSseDecoder('anthropic')
  wrongProtocol.push(frames({ choices: [{ delta: { content: 'not a native event' }, finish_reason: 'stop' }] }))
  assert.equal(wrongProtocol.result().text, null, 'protocol selection prevents accidental cross-protocol decoding')

  const chatUsage = createChatSseDecoder('chat-completions')
  chatUsage.push('data: {"choices":[{"delta":{"content":"chat stream"}}],"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\n')
  chatUsage.push('data: [DONE]\n\n')
  assert.equal(chatUsage.result().usage?.input, 2, 'usage-only OpenAI fields survive the same event as text')

  for (const protocol of ['responses', 'anthropic', 'gemini'] as const) {
    const forged = createChatSseDecoder(protocol)
    forged.push('data: [DONE]\n\n')
    assert.equal(forged.complete(), false, `${protocol} cannot use a Chat Completions sentinel as terminal evidence`)
    assert.equal(forged.result().text, null)
  }
})
