import { test } from 'node:test'
import assert from 'node:assert/strict'
import { httpAuthHeaders, httpChatRequest, httpChatResult, httpModelIds, httpModelsUrl } from '../src/core/ai/http-protocol.ts'
import type { AiChatRequest } from '../src/core/ai/provider.ts'

const request = (patch: Partial<AiChatRequest> = {}): AiChatRequest => ({
  baseUrl: 'https://api.example.test', model: 'model-x', system: 'system prompt', user: 'user prompt', ...patch,
})

test('legacy Chat protocol keeps the existing URL and request body', () => {
  assert.deepEqual(httpChatRequest(request()), {
    url: 'https://api.example.test/chat/completions',
    body: { model: 'model-x', messages: [
      { role: 'system', content: 'system prompt' }, { role: 'user', content: 'user prompt' },
    ] },
  })
  assert.equal(httpModelsUrl('https://api.example.test/v1/', 'responses'), 'https://api.example.test/v1/models')
  assert.deepEqual(httpAuthHeaders('secret'), { Authorization: 'Bearer secret' })
})

test('Anthropic Messages uses versioned routes, x-api-key, system and image content', () => {
  const built = httpChatRequest(request({
    protocol: 'anthropic', baseUrl: 'https://api.anthropic.test/v1/', context: 'quoted note',
    images: [{ mime: 'image/png', dataUrl: 'data:image/png;base64,YWJj' }], json: true,
  }))
  assert.equal(built.url, 'https://api.anthropic.test/v1/messages')
  assert.deepEqual(httpModelsUrl('https://api.anthropic.test', 'anthropic'), 'https://api.anthropic.test/v1/models')
  assert.deepEqual(httpAuthHeaders('secret', 'anthropic'), { 'anthropic-version': '2023-06-01', 'x-api-key': 'secret' })
  assert.equal(built.body.model, 'model-x')
  assert.equal(built.body.max_tokens, 4096)
  assert.equal(built.body.system, 'system prompt')
  const messages = built.body.messages as Array<{ role: string; content: unknown }>
  assert.equal(messages.length, 2)
  assert.equal(messages[0]?.role, 'user')
  assert.match(String(messages[0]?.content), /quoted note/)
  assert.deepEqual(messages[1]?.content, [
    { type: 'text', text: 'user prompt' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YWJj' } },
  ])
})

test('Gemini uses generateContent, supported model ids, inline images, and API-key header', () => {
  const built = httpChatRequest(request({ protocol: 'gemini', model: 'models/gemini-flash', context: 'context', json: true, temperature: 0.2,
    images: [{ mime: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,YWJj' }] }))
  assert.equal(built.url, 'https://api.example.test/v1beta/models/gemini-flash:generateContent')
  assert.equal(httpModelsUrl('https://api.example.test/v1beta/', 'gemini'), 'https://api.example.test/v1beta/models')
  assert.deepEqual(httpAuthHeaders('secret', 'gemini'), { 'x-goog-api-key': 'secret' })
  assert.deepEqual((built.body.generationConfig as object), { temperature: 0.2, responseMimeType: 'application/json' })
  const contents = built.body.contents as Array<{ parts: unknown[] }>
  assert.equal(contents.length, 2)
  assert.deepEqual(contents[1]?.parts, [
    { text: 'user prompt' }, { inlineData: { mimeType: 'image/jpeg', data: 'YWJj' } },
  ])
  assert.deepEqual(httpModelIds({ models: [
    { name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/embed', supportedGenerationMethods: ['embedContent'] },
  ] }, 'gemini'), ['gemini-a'])
})

test('Responses uses input items and JSON output format; returns text and normalized usage', () => {
  const built = httpChatRequest(request({ protocol: 'responses', json: true, context: 'context' }))
  assert.equal(built.url, 'https://api.example.test/v1/responses')
  assert.deepEqual(built.body.text, { format: { type: 'json_object' } })
  const input = built.body.input as Array<{ role: string }>
  assert.deepEqual(input.map(item => item.role), ['system', 'user', 'user'])
  const result = httpChatResult({
    status: 'completed', output_text: '{"ok":true}', usage: { input_tokens: 11, output_tokens: 3, total_tokens: 14 },
  }, 'responses')
  assert.equal(result.text, '{"ok":true}')
  assert.equal(result.usage?.input, 11)
  assert.equal(result.usage?.output, 3)
  const geminiUsage = httpChatResult({ candidates: [{ content: { parts: [{ text: 'ok' }] } }], usageMetadata: {
    promptTokenCount: 20, candidatesTokenCount: 4, totalTokenCount: 24, cachedContentTokenCount: 5, thoughtsTokenCount: 2,
  } }, 'gemini').usage
  assert.equal(geminiUsage?.input, 20)
  assert.equal(geminiUsage?.output, 4)
  assert.equal(geminiUsage?.extra?.detail.cachedInputTokens, 5)
  assert.equal(geminiUsage?.extra?.detail.reasoningTokens, 2)
  assert.equal(httpChatResult({ status: 'incomplete', output_text: 'partial' }, 'responses').text, null)
  assert.equal(httpChatResult({ status: 'incomplete', output_text: 'partial' }, 'responses', { allowTruncated: true }).text, 'partial')
  for (const status of ['failed', 'cancelled', 'in_progress', 'queued']) {
    assert.equal(httpChatResult({ status, output_text: 'must not escape' }, 'responses', { allowTruncated: true }).text, null, status)
  }
})

test('native text extraction ignores thoughts, rejects failed and truncated responses by default', () => {
  assert.equal(httpChatResult({ content: [{ type: 'thinking', thinking: 'secret' }, { type: 'text', text: 'answer' }], stop_reason: 'end_turn' }, 'anthropic').text, 'answer')
  assert.equal(httpChatResult({ content: [{ type: 'text', text: 'partial' }], stop_reason: 'max_tokens' }, 'anthropic').text, null)
  assert.equal(httpChatResult({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'answer' }] } }] }, 'gemini').text, 'answer')
  assert.equal(httpChatResult({ candidates: [{ finishReason: 'STOP', content: { parts: [
    { text: 'hidden thought', thought: true }, { text: 'visible answer' },
  ] } }] }, 'gemini').text, 'visible answer')
  assert.equal(httpChatResult({ candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: 'blocked' }] } }] }, 'gemini', { allowTruncated: true }).text, null)
  assert.equal(httpChatResult({ error: { message: 'failed' } }, 'responses').text, null)
  assert.equal(httpChatResult({ choices: [{ message: { content: 'raw entity text' } }] }).text, 'raw entity text')
})

test('model identifiers are canonical and deduplicated', () => {
  assert.deepEqual(httpModelIds({ models: [
    { name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] },
    { name: 'gemini-a', supportedGenerationMethods: ['generateContent'] },
  ] }, 'gemini'), ['gemini-a'])
  assert.deepEqual(httpModelIds({ data: [{ id: 'm' }, { id: 'm' }] }, 'anthropic'), ['m'])
})
