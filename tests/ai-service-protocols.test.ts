import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chat, probe, type AiDeps, type AiSecretAccess } from '../electron/ai/service.ts'
import type { Transport } from '../electron/net/transport.ts'
import type { AiHttpProtocol } from '../src/core/ai/config.ts'

const ID = '0192a0b1c2d3e4f50617283940a5b6c7'
const BASE = 'https://provider.example/v1'

type Call = { url: string; init?: RequestInit }

function secret(value = 'test-key'): AiSecretAccess {
  return { read: () => value, write: () => true }
}

function transport(reply: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = []
  const http: Transport = async (input, init) => {
    const url = String(input)
    calls.push({ url, ...(init ? { init } : {}) })
    return reply(url, init)
  }
  const deps: AiDeps = { userDataDir: 'unused-in-memory', http, secrets: secret() }
  return { calls, deps }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function headers(init?: RequestInit): Record<string, string> {
  const raw = init?.headers
  if (!raw) return {}
  if (raw instanceof Headers) return Object.fromEntries(raw.entries())
  if (Array.isArray(raw)) return Object.fromEntries(raw)
  return raw as Record<string, string>
}

function bodyOf(call: Call): Record<string, unknown> {
  return JSON.parse(String(call.init?.body)) as Record<string, unknown>
}

const cases: Array<{
  protocol: AiHttpProtocol
  modelsUrl: string
  chatUrl: string
  auth: string
  response: unknown
  expectedText: string
  usageInput: number
}> = [
  {
    protocol: 'chat-completions', modelsUrl: `${BASE}/models`, chatUrl: `${BASE}/chat/completions`,
    auth: 'bearer test-key', response: { choices: [{ message: { content: 'chat answer' } }], usage: { prompt_tokens: 4, completion_tokens: 3 } },
    expectedText: 'chat answer', usageInput: 4,
  },
  {
    protocol: 'responses', modelsUrl: `${BASE}/models`, chatUrl: `${BASE}/responses`,
    auth: 'bearer test-key', response: { output_text: 'responses answer', usage: { input_tokens: 5, output_tokens: 3 } },
    expectedText: 'responses answer', usageInput: 5,
  },
  {
    protocol: 'anthropic', modelsUrl: `${BASE}/models`, chatUrl: `${BASE}/messages`,
    auth: 'x-api-key test-key', response: { content: [{ type: 'text', text: 'anthropic answer' }], usage: { input_tokens: 6, output_tokens: 3 } },
    expectedText: 'anthropic answer', usageInput: 6,
  },
  {
    protocol: 'gemini', modelsUrl: 'https://provider.example/v1beta/models', chatUrl: 'https://provider.example/v1beta/models/gem:generateContent',
    auth: 'x-goog-api-key test-key', response: { candidates: [{ content: { parts: [{ text: 'gemini answer' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 } },
    expectedText: 'gemini answer', usageInput: 7,
  },
]

test('probe and non-stream chat use each selected native endpoint, body, auth, response and usage', async () => {
  for (const item of cases) {
    const f = transport((url) => url === item.modelsUrl
      ? json(item.protocol === 'gemini' ? { models: [{ name: 'models/gem', supportedGenerationMethods: ['generateContent'] }] } : { data: [{ id: 'gem' }] })
      : json(item.response))
    const found = await probe(f.deps, { id: ID, baseUrl: item.protocol === 'gemini' ? 'https://provider.example' : BASE, protocol: item.protocol })
    assert.equal(found.ok, true, item.protocol)
    assert.equal(f.calls[0]?.url, item.modelsUrl, `${item.protocol} model probe URL`)
    const auth = headers(f.calls[0]?.init)
    if (item.protocol === 'anthropic') assert.equal(auth['x-api-key'], 'test-key')
    else if (item.protocol === 'gemini') assert.equal(auth['x-goog-api-key'], 'test-key')
    else assert.equal(auth.authorization ?? auth.Authorization, 'Bearer test-key')

    const baseUrl = item.protocol === 'gemini' ? 'https://provider.example' : BASE
    const result = await chat(f.deps, {
      configId: ID, baseUrl, protocol: item.protocol, model: 'gem', system: 'system', context: 'context', user: 'hello', temperature: 0.2,
    })
    assert.deepEqual(result.ok && { text: result.text, input: result.usage?.input }, { text: item.expectedText, input: item.usageInput }, item.protocol)
    const call = f.calls[1]!
    assert.equal(call.url, item.chatUrl, `${item.protocol} chat URL`)
    assert.equal(call.init?.method, 'POST')
    assert.equal(call.init?.redirect, 'manual')
    const request = bodyOf(call)
    assert.equal(request.model, item.protocol === 'gemini' ? undefined : 'gem')
    if (item.protocol === 'gemini') assert.equal((request.generationConfig as { temperature?: number }).temperature, 0.2)
    else assert.equal(request.temperature, 0.2)
    if (item.protocol === 'chat-completions') {
      const messages = request.messages as Array<{ role: string; content: unknown }>
      assert.deepEqual(messages.map((message) => message.role), ['system', 'user', 'user'])
      assert.match(String(messages[1]?.content), /context$/)
      assert.equal(messages[2]?.content, 'hello')
    } else if (item.protocol === 'responses') {
      assert.ok(Array.isArray(request.input))
      assert.equal(request.reasoning, undefined)
    } else if (item.protocol === 'anthropic') {
      assert.equal(request.max_tokens, 4096)
      assert.equal(request.system, 'system')
      assert.equal(request.reasoning_effort, undefined)
      assert.equal(request.thinking, undefined)
    } else {
      assert.ok(Array.isArray(request.contents))
      assert.equal(request.systemInstruction !== undefined, true)
      assert.equal(request.reasoning_effort, undefined)
      assert.equal(request.reasoning, undefined)
    }
  }
})

test('200 model probes require a protocol list shape; valid empty lists stay successful', async () => {
  const malformed: Array<() => Response> = [
    () => new Response('<!doctype html><title>gateway</title>', { status: 200, headers: { 'content-type': 'text/html' } }),
    () => json({ error: { message: 'upstream error' } }),
    () => json({ type: 'error', message: 'upstream error' }),
    () => json({ status: 'error', data: [], message: 'upstream error' }),
    () => json({ status: 'healthy', version: '1' }),
  ]
  for (const reply of malformed) {
    const f = transport((url) => url.endsWith('/models') ? reply() : json({ choices: [{ message: { content: 'should not run' } }] }))
    assert.deepEqual(await probe(f.deps, { id: ID, baseUrl: BASE, model: 'gpt-test' }), { ok: false, reason: 'bad-response' })
    assert.equal(f.calls.length, 1, 'malformed 200 must not trigger a billable chat fallback')
  }

  const emptyCases: Array<{ protocol: AiHttpProtocol; baseUrl: string; body: unknown }> = [
    { protocol: 'chat-completions', baseUrl: BASE, body: { data: [] } },
    { protocol: 'responses', baseUrl: BASE, body: { data: [] } },
    { protocol: 'anthropic', baseUrl: BASE, body: { data: [] } },
    { protocol: 'gemini', baseUrl: 'https://provider.example', body: { models: [] } },
  ]
  for (const item of emptyCases) {
    const f = transport(() => json(item.body))
    assert.deepEqual(await probe(f.deps, { id: ID, baseUrl: item.baseUrl, protocol: item.protocol, model: 'candidate' }), { ok: true, models: [] }, item.protocol)
    assert.equal(f.calls.length, 1, `${item.protocol} empty list is a valid response`)
  }
})

test('only unsupported model-list statuses may cause the minimal explicit-model fallback', async () => {
  for (const status of [404, 405, 501]) {
    const f = transport((url) => url.endsWith('/models')
      ? new Response('model list unavailable', { status })
      : json({ choices: [{ message: { content: 'pong' } }] }))
    assert.deepEqual(await probe(f.deps, { id: ID, baseUrl: BASE, model: 'gpt-test' }), { ok: true, models: [] }, `${status}`)
    assert.equal(f.calls.length, 2, `${status} should run one fallback`)
    assert.equal(f.calls[1]?.url, `${BASE}/chat/completions`)
    const body = bodyOf(f.calls[1]!)
    assert.equal(body.model, 'gpt-test')
    assert.deepEqual(body.messages, [{ role: 'user', content: 'ping' }])
  }

  const failureCases: Array<{ status: number; reason: string }> = [
    { status: 400, reason: 'bad-response' },
    { status: 401, reason: 'auth' },
    { status: 403, reason: 'auth' },
    { status: 429, reason: 'rate-limited' },
    { status: 500, reason: 'bad-response' },
    { status: 503, reason: 'bad-response' },
  ]
  for (const item of failureCases) {
    const f = transport(() => new Response('do not retry as chat', { status: item.status }))
    assert.deepEqual(await probe(f.deps, { id: ID, baseUrl: BASE, model: 'gpt-test' }), { ok: false, reason: item.reason }, `${item.status}`)
    assert.equal(f.calls.length, 1, `${item.status} must not cause a second billable request`)
  }

  const noModel = transport(() => new Response('not implemented', { status: 404 }))
  assert.deepEqual(await probe(noModel.deps, { id: ID, baseUrl: BASE }), { ok: false, reason: 'network' })
  assert.equal(noModel.calls.length, 1, 'unsupported model list without an explicit model cannot fall back')
})

test('Gemini pagination follows pageToken only on the fixed models endpoint and retains every unique model', async () => {
  const endpoint = 'https://provider.example/v1beta/models'
  const f = transport((url) => {
    const parsed = new URL(url)
    assert.equal(`${parsed.origin}${parsed.pathname}`, endpoint)
    if (!parsed.searchParams.has('pageToken')) {
      return json({
        error: null,
        models: [{ name: 'models/alpha', supportedGenerationMethods: ['generateContent'] }, { name: 'models/beta', supportedGenerationMethods: ['generateContent'] }],
        nextPageToken: 'token-two/opaque?cursor',
        nextPageUrl: 'https://evil.example/collect-key',
      })
    }
    assert.equal(parsed.searchParams.get('pageToken'), 'token-two/opaque?cursor')
    return json({ error: null, models: [
      { name: 'models/beta', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gamma', supportedGenerationMethods: ['generateContent'] },
    ] })
  })
  const result = await probe(f.deps, { id: ID, baseUrl: 'https://provider.example', protocol: 'gemini' })
  assert.deepEqual(result, { ok: true, models: ['alpha', 'beta', 'gamma'] })
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[0]?.url, endpoint)
  assert.equal(headers(f.calls[0]?.init)['x-goog-api-key'], 'test-key')
  assert.equal(headers(f.calls[1]?.init)['x-goog-api-key'], 'test-key')
  assert.equal(f.calls[0]?.init?.signal, f.calls[1]?.init?.signal, 'all pages share one timeout budget')
})

test('Anthropic pagination uses after_id, deduplicates, and keeps the next page first item', async () => {
  const endpoint = `${BASE}/models`
  const f = transport((url) => {
    const parsed = new URL(url)
    assert.equal(`${parsed.origin}${parsed.pathname}`, endpoint)
    if (!parsed.searchParams.has('after_id')) {
      return json({ data: [{ id: 'claude-a' }, { id: 'claude-b' }], has_more: true, last_id: 'claude-b' })
    }
    assert.equal(parsed.searchParams.get('after_id'), 'claude-b')
    return json({ data: [{ id: 'claude-c' }, { id: 'claude-d' }, { id: 'claude-d' }], has_more: false, last_id: 'claude-d' })
  })
  const result = await probe(f.deps, { id: ID, baseUrl: BASE, protocol: 'anthropic' })
  assert.deepEqual(result, { ok: true, models: ['claude-a', 'claude-b', 'claude-c', 'claude-d'] })
  assert.equal(f.calls.length, 2)
  assert.equal(headers(f.calls[0]?.init)['x-api-key'], 'test-key')
  assert.equal(headers(f.calls[1]?.init)['x-api-key'], 'test-key')
  assert.equal(headers(f.calls[0]?.init)['anthropic-version'], headers(f.calls[1]?.init)['anthropic-version'])
  assert.equal(f.calls[0]?.init?.signal, f.calls[1]?.init?.signal)
})

test('pagination failure, repeated cursors, and item caps fail instead of returning a partial model list', async () => {
  let callCount = 0
  const failedPage = transport((url) => {
    callCount += 1
    if (callCount === 1) return json({ models: [{ name: 'models/alpha' }], nextPageToken: 'next' })
    assert.match(url, /pageToken=next/)
    return new Response('temporarily unavailable', { status: 503 })
  })
  assert.deepEqual(await probe(failedPage.deps, { id: ID, baseUrl: 'https://provider.example', protocol: 'gemini' }), { ok: false, reason: 'bad-response' })
  assert.equal(failedPage.calls.length, 2)

  let repeatedCalls = 0
  const repeated = transport(() => {
    repeatedCalls += 1
    return json({ models: [{ name: `models/page-${repeatedCalls}` }], nextPageToken: 'same-cursor' })
  })
  assert.deepEqual(await probe(repeated.deps, { id: ID, baseUrl: 'https://provider.example', protocol: 'gemini' }), { ok: false, reason: 'bad-response' })
  assert.equal(repeated.calls.length, 2, 'repeated cursor terminates without another fetch')

  const invalidGeminiCursor = transport(() => json({ models: [], nextPageToken: 42 }))
  assert.deepEqual(await probe(invalidGeminiCursor.deps, { id: ID, baseUrl: 'https://provider.example', protocol: 'gemini' }), { ok: false, reason: 'bad-response' })
  const invalidAnthropicCursor = transport(() => json({ data: [{ id: 'claude-a' }], has_more: true }))
  assert.deepEqual(await probe(invalidAnthropicCursor.deps, { id: ID, baseUrl: BASE, protocol: 'anthropic' }), { ok: false, reason: 'bad-response' })

  const oversized = transport(() => json({ models: Array.from({ length: 10_001 }, (_, i) => ({ name: `models/m-${i}` })) }))
  assert.deepEqual(await probe(oversized.deps, { id: ID, baseUrl: 'https://provider.example', protocol: 'gemini' }), { ok: false, reason: 'bad-response' })
  assert.equal(oversized.calls.length, 1)
})

test('native JSON result parsing accepts fallback JSON text and rejects truncated JSON output', async () => {
  const f = transport(() => new Response(JSON.stringify({ output_text: '{"ok":true}' }), { status: 200 }))
  const result = await chat(f.deps, { configId: ID, baseUrl: BASE, protocol: 'responses', model: 'gpt-test', user: 'json', json: true })
  assert.deepEqual(result, { ok: true, text: '{"ok":true}' })

  const truncated = transport(() => json({ output_text: '{"partial":', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }))
  assert.deepEqual(await chat(truncated.deps, { configId: ID, baseUrl: BASE, protocol: 'responses', model: 'gpt-test', user: 'json', json: true }), { ok: false, reason: 'bad-response' })
})

test('protocol errors preserve auth classification and do not infer or switch protocol', async () => {
  const f = transport(() => json({ error: { message: 'invalid api key' } }, 401))
  assert.deepEqual(await chat(f.deps, { configId: ID, baseUrl: BASE, protocol: 'anthropic', model: 'claude-test', user: 'hi' }), { ok: false, reason: 'auth' })
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0]?.url, `${BASE}/messages`)
})

test('loopback no-key exception stays narrow; remote protocols still require a key', async () => {
  const local = transport(() => json({ content: [{ type: 'text', text: 'ok' }] }))
  const noSecret: AiSecretAccess = { read: () => null, write: () => true }
  local.deps.secrets = noSecret
  assert.deepEqual(await chat(local.deps, { configId: ID, baseUrl: 'http://localhost:7777', protocol: 'anthropic', model: 'claude-test', user: 'hi' }), { ok: true, text: 'ok' })
  assert.equal(headers(local.calls[0]?.init)['x-api-key'], undefined)

  const remote = transport(() => { throw new Error('must not request without secret') })
  remote.deps.secrets = noSecret
  assert.deepEqual(await probe(remote.deps, { id: ID, baseUrl: BASE, protocol: 'gemini' }), { ok: false, reason: 'no-key' })
  assert.equal(remote.calls.length, 0)
})

test('unknown protocols and unsupported reasoning fail closed before transport', async () => {
  const f = transport(() => { throw new Error('must not dispatch') })
  assert.deepEqual(await chat(f.deps, { configId: ID, baseUrl: BASE, protocol: 'unknown' as AiHttpProtocol, model: 'm', user: 'hi' }), { ok: false, reason: 'bad-args' })
  assert.deepEqual(await chat(f.deps, { configId: ID, baseUrl: BASE, protocol: 'anthropic', model: 'm', user: 'hi', reasoning: 'high' }), { ok: false, reason: 'bad-args' })
  assert.deepEqual(await probe(f.deps, { id: ID, baseUrl: BASE, protocol: 'unknown' as AiHttpProtocol }), { ok: false, reason: 'bad-args' })
  assert.equal(f.calls.length, 0)
})

test('non-stream retry reports attempts and cancellation prevents retry', async () => {
  let attempts = 0
  const f = transport(() => {
    attempts += 1
    if (attempts === 1) throw new Error('socket hang up')
    return json({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } })
  })
  let stats = 0
  const result = await chat(f.deps, { configId: ID, baseUrl: BASE, protocol: 'anthropic', model: 'claude-test', user: 'hi', onStats: (value) => { stats = value.attempts } })
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.text, 'ok')
    assert.equal(result.usage?.input, 1)
    assert.equal(result.usage?.output, 1)
  }
  assert.equal(stats, 2)

  const abort = new AbortController()
  const cancelled = transport(() => {
    abort.abort()
    throw new Error('socket hang up')
  })
  assert.deepEqual(await chat(cancelled.deps, { configId: ID, baseUrl: BASE, protocol: 'anthropic', model: 'claude-test', user: 'hi' }, abort.signal), { ok: false, reason: 'cancelled' })
  assert.equal(cancelled.calls.length, 1)
})

test('protocol SSE decoders emit native text and preserve terminal usage', async () => {
  const streams: Array<{ protocol: AiHttpProtocol; baseUrl: string; model: string; chunks: string; expected: string; inputTokens: number }> = [
    { protocol: 'chat-completions', baseUrl: BASE, model: 'gpt-test', chunks: 'data: {"choices":[{"delta":{"content":"chat stream"}}],"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\ndata: [DONE]\n\n', expected: 'chat stream', inputTokens: 2 },
    { protocol: 'responses', baseUrl: BASE, model: 'gpt-test', chunks: 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"responses stream"}\n\nevent: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":3,"output_tokens":1}}}\n\n', expected: 'responses stream', inputTokens: 3 },
    { protocol: 'anthropic', baseUrl: BASE, model: 'claude-test', chunks: 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":4,"output_tokens":0}}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"anthropic stream"}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n', expected: 'anthropic stream', inputTokens: 4 },
    { protocol: 'gemini', baseUrl: 'https://provider.example', model: 'gemini-test', chunks: 'data: {"candidates":[{"content":{"parts":[{"text":"gemini stream"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":1}}\n\n', expected: 'gemini stream', inputTokens: 5 },
  ]
  for (const item of streams) {
    const f = transport(() => new Response(item.chunks, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    const events: Array<{ type: string; delta?: string }> = []
    const result = await chat(f.deps, { configId: ID, baseUrl: item.baseUrl, protocol: item.protocol, model: item.model, user: 'hi' }, undefined, (event) => events.push(event))
    assert.deepEqual(result.ok && { text: result.text, input: result.usage?.input }, { text: item.expected, input: item.inputTokens }, item.protocol)
    assert.ok(events.some((event) => event.type === 'text' && event.delta === item.expected), item.protocol)
    if (item.protocol === 'gemini') assert.match(f.calls[0]!.url, /:streamGenerateContent\?alt=sse$/)
    else assert.equal(bodyOf(f.calls[0]!).stream, true, `${item.protocol} stream flag`)
  }
})

test('stream retry only happens before text; cancellation while reading ends the call', async () => {
  let attempts = 0
  const retried = transport(() => {
    attempts += 1
    if (attempts === 1) throw new Error('socket hang up')
    return new Response('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"ok"}\n\nevent: response.completed\ndata: {"type":"response.completed","response":{}}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
  })
  assert.deepEqual(await chat(retried.deps, { configId: ID, baseUrl: BASE, protocol: 'responses', model: 'gpt-test', user: 'hi' }, undefined, () => {}), { ok: true, text: 'ok' })
  assert.equal(retried.calls.length, 2)

  const controller = new AbortController()
  const stalled = transport(() => new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  const pending = chat(stalled.deps, { configId: ID, baseUrl: BASE, protocol: 'responses', model: 'gpt-test', user: 'hi' }, controller.signal, () => {}, { connectMs: 1000, idleMs: 1000, totalMs: 2000 })
  controller.abort()
  assert.deepEqual(await pending, { ok: false, reason: 'cancelled' })
  assert.equal(stalled.calls.length, 1)
})
