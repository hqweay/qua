/**
 * End-to-end HTTP protocol probe through the real renderer bridge and Electron main process.
 * Run after `pnpm build:test && pnpm build:electron`: `node checks/probe-assistant-http.mjs`.
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { withStreamingAssistant } from './assistant-stream-fixture.mjs'

const CONFIG = '7'.padStart(32, '0')
const protocols = ['anthropic', 'gemini', 'responses', 'chat-completions']
const encoder = new TextEncoder()
const records = []
let server
let baseUrl
let heldResponse
let finishCard

const json = (response, value, status = 200) => {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(value))
}
const data = value => 'data: ' + JSON.stringify(value) + '\r\n\r\n'
const event = (name, value) => 'event: ' + name + '\r\ndata: ' + JSON.stringify(value) + '\r\n\r\n'
const splitUtf8 = (response, text) => {
  const bytes = encoder.encode(text)
  const marker = encoder.encode('🌱')
  let at = -1
  for (let i = 0; i <= bytes.length - marker.length && at < 0; i++) {
    if (marker.every((byte, j) => bytes[i + j] === byte)) at = i
  }
  const split = at >= 0 ? at + 2 : Math.max(1, Math.floor(bytes.length / 2))
  response.write(bytes.subarray(0, split))
  setTimeout(() => response.write(bytes.subarray(split)), 5)
}

function route(protocol, pathname) {
  if (protocol === 'anthropic') return pathname === '/v1/models' ? 'models' : pathname === '/v1/messages' ? 'chat' : ''
  if (protocol === 'gemini') return pathname === '/v1beta/models' ? 'models' : /^\/v1beta\/models\/[^/]+:(?:generateContent|streamGenerateContent)$/.test(pathname) ? 'chat' : ''
  if (protocol === 'responses') return pathname === '/v1/models' ? 'models' : pathname === '/v1/responses' ? 'chat' : ''
  return pathname === '/v1/models' ? 'models' : pathname === '/v1/chat/completions' ? 'chat' : ''
}

function requestUser(protocol, body) {
  if (protocol === 'anthropic') return body?.messages?.at(-1)?.content
  if (protocol === 'responses') return body?.input?.at(-1)?.content?.[0]?.text
  if (protocol === 'gemini') return body?.contents?.at(-1)?.parts?.[0]?.text
  return body?.messages?.at(-1)?.content
}

function providerBase(protocol) {
  return `${baseUrl}/${protocol}${protocol === 'chat-completions' ? '/v1' : ''}`
}

function partialFrame(protocol, text) {
  if (protocol === 'anthropic') return event('content_block_delta', {
    type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text },
  })
  if (protocol === 'gemini') return data({ candidates: [{ content: { parts: [{ text }] } }] })
  if (protocol === 'responses') return event('response.output_text.delta', { type: 'response.output_text.delta', delta: text })
  return data({ choices: [{ delta: { content: text } }] })
}

function streamSuccess(protocol, response, card = false) {
  const usage = protocol === 'gemini'
    ? { promptTokenCount: 4, candidatesTokenCount: 3, totalTokenCount: 7, thoughtsTokenCount: 2 }
    : protocol === 'anthropic'
      ? { input_tokens: 4, output_tokens: 3 }
      : { input_tokens: 4, output_tokens: 3, total_tokens: 7 }
  let frames
  if (protocol === 'anthropic') frames = [
    event('message_start', { type: 'message_start', message: { usage: { input_tokens: 4 } } }),
    event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '考量' } }),
    event('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
    event('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'HTTP回答🌱' } }),
    event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }),
    event('message_stop', { type: 'message_stop' }),
  ]
  else if (protocol === 'gemini') frames = [
    data({ candidates: [{ content: { parts: [{ text: '考量', thought: true }] } }] }),
    data({ candidates: [{ content: { parts: [{ text: 'HTTP回答🌱' }] }, finishReason: 'STOP' }], usageMetadata: usage }),
  ]
  else if (protocol === 'responses') frames = [
    event('response.reasoning_summary_text.delta', { type: 'response.reasoning_summary_text.delta', delta: '考量' }),
    event('response.output_text.delta', { type: 'response.output_text.delta', delta: 'HTTP回答🌱' }),
    event('response.completed', { type: 'response.completed', response: { status: 'completed', usage, output: [] } }),
  ]
  else frames = [
    data({ choices: [{ delta: { reasoning_content: '考量' } }] }),
    data({ choices: [{ delta: { content: 'HTTP回答🌱' } }] }),
    data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage }),
    'data: [DONE]\r\n\r\n',
  ]
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  response.flushHeaders()
  if (card) {
    const terminal = frames.splice(-2).join('')
    finishCard = () => response.end(terminal)
    heldResponse = response
  }
  splitUtf8(response, frames.join(''))
  if (!card) setTimeout(() => response.end(), 15)
}

async function startServer() {
  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    const match = /^\/(anthropic|gemini|responses|chat-completions)(\/.*)$/.exec(url.pathname)
    if (!match) return response.writeHead(404).end()
    const [, protocol, pathname] = match
    let raw = ''
    if (request.method === 'POST') {
      request.setEncoding('utf8')
      for await (const part of request) raw += part
    }
    const body = raw ? JSON.parse(raw) : undefined
    records.push({ protocol, method: request.method, pathname: url.pathname, routePath: pathname, search: url.search, body, headers: request.headers })
    server.emit('captured', records.at(-1))
    const kind = route(protocol, pathname)
    if (!kind) return response.writeHead(404).end()
    if (kind === 'models') {
      if (protocol === 'gemini') return json(response, { models: [{ name: 'models/http-probe', supportedGenerationMethods: ['generateContent'] }] })
      return json(response, { data: [{ id: 'http-probe' }] })
    }
    const user = requestUser(protocol, body)
    if (user === 'probe-error') return json(response, { error: { message: 'simulated HTTP failure' } }, 503)
    if (user === 'probe-cancel') {
      heldResponse = response
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.flushHeaders()
      response.write(partialFrame(protocol, '取消前片段'))
      return
    }
    if (user === 'probe-incomplete') {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.flushHeaders()
      response.write(partialFrame(protocol, '无完整终态'))
      return response.end()
    }
    if (url.searchParams.has('alt') || body?.stream === true) return streamSuccess(protocol, response, protocol === 'anthropic' && body?.model === 'local-chat')
    if (protocol === 'anthropic') return json(response, { content: [{ type: 'text', text: '普通回答' }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 4 } })
    if (protocol === 'gemini') return json(response, { candidates: [{ content: { parts: [{ text: '普通回答' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 4, totalTokenCount: 9 } })
    if (protocol === 'responses') return json(response, { status: 'completed', output_text: '普通回答', usage: { input_tokens: 5, output_tokens: 4, total_tokens: 9 } })
    return json(response, { choices: [{ message: { content: '普通回答' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 } })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  baseUrl = 'http://127.0.0.1:' + server.address().port
}

await startServer()
try {
  await withStreamingAssistant(async ({ page, input, shot, live }) => {
    const call = (protocol, user, options = {}) => page.evaluate(async ({ CONFIG, targetBase, protocol, user, options }) => {
      const stream = []
      const runId = options.runId ?? `http-${protocol}-${user}`
      const stop = window.qua.onAiStream(payload => { if (payload.runId === runId) stream.push(payload.event) })
      try {
        const result = await window.qua.aiChat({
          runId, configId: CONFIG, baseUrl: targetBase, protocol, model: 'http-probe', user,
          stream: options.stream ?? false,
        })
        return { ...result, events: stream }
      } finally { stop?.() }
    }, { CONFIG, targetBase: providerBase(protocol), protocol, user, options })
    const waitCaptured = (protocol, user) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { server.off('captured', onCaptured); reject(new Error('timed out waiting for ' + protocol + ' ' + user)) }, 5000)
      const onCaptured = record => {
        if (record.protocol !== protocol || requestUser(protocol, record.body) !== user) return
        clearTimeout(timer)
        server.off('captured', onCaptured)
        resolve(record)
      }
      server.on('captured', onCaptured)
    })

    for (const protocol of protocols) {
      const probe = await page.evaluate(({ CONFIG, targetBase, protocol }) => window.qua.aiProbe({
        id: CONFIG, baseUrl: targetBase, model: 'http-probe', protocol,
      }), { CONFIG, targetBase: providerBase(protocol), protocol })
      assert.equal(probe.ok, true, `${protocol} model probe: ${probe.reason ?? 'failed'}`)
      assert.deepEqual(probe.models, ['http-probe'], `${protocol} model ids must be parsed from its native response`)
      const modelRecord = records.at(-1)
      assert.equal(modelRecord.protocol, protocol)
      assert.equal(modelRecord.method, 'GET')
      const modelPath = {
        anthropic: '/anthropic/v1/models',
        gemini: '/gemini/v1beta/models',
        responses: '/responses/v1/models',
        'chat-completions': '/chat-completions/v1/models',
      }[protocol]
      assert.equal(modelRecord.pathname, modelPath, `${protocol} model-list must use its native URL`)

      const ordinary = await call(protocol, 'probe-ordinary')
      assert.equal(ordinary.ok, true, `${protocol} ordinary request`)
      assert.equal(ordinary.text, '普通回答')
      assert.ok(ordinary.usage, `${protocol} ordinary usage should reach renderer result`)
      assert.equal(ordinary.usage.input, 5, `${protocol} normalizes input usage`)
      assert.equal(ordinary.usage.output, 4, `${protocol} normalizes output usage`)
      const ordinaryRecord = records.at(-1)
      assert.equal(ordinaryRecord.protocol, protocol, 'protocol must survive renderer → IPC → main process')
      assert.equal(ordinaryRecord.body.model, protocol === 'gemini' ? undefined : 'http-probe', 'model must survive renderer → IPC → HTTP')
      const chatPath = {
        anthropic: '/anthropic/v1/messages',
        gemini: '/gemini/v1beta/models/http-probe:generateContent',
        responses: '/responses/v1/responses',
        'chat-completions': '/chat-completions/v1/chat/completions',
      }[protocol]
      assert.equal(ordinaryRecord.pathname, chatPath, `${protocol} ordinary request must use its native URL`)

      const streaming = await call(protocol, 'probe-stream', { stream: true })
      assert.equal(streaming.ok, true, `${protocol} stream terminal`)
      assert.equal(streaming.text, 'HTTP回答🌱')
      assert.equal(streaming.events.filter(item => item.type === 'reasoning').map(item => item.delta).join(''), '考量')
      assert.equal(streaming.events.filter(item => item.type === 'text').map(item => item.delta).join(''), streaming.text)
      assert.ok(streaming.usage, `${protocol} streamed usage must reach result`)
      assert.equal(streaming.usage.input, 4, `${protocol} streamed input usage`)
      assert.equal(streaming.usage.output, 3, `${protocol} streamed output usage`)
      const streamRecord = records.at(-1)
      assert.equal(streamRecord.protocol, protocol)
      assert.equal(streamRecord.body.model, protocol === 'gemini' ? undefined : 'http-probe')
      assert.equal(streamRecord.pathname, protocol === 'gemini'
        ? '/gemini/v1beta/models/http-probe:streamGenerateContent'
        : chatPath, `${protocol} stream must use its native URL`)
      assert.equal(streamRecord.search, protocol === 'gemini' ? '?alt=sse' : '', `${protocol} stream query must match its wire protocol`)
      console.log('PASS', protocol, 'models, ordinary response, streamed reasoning/text/usage', { url: streamRecord.pathname + streamRecord.search })

      const errorCapture = waitCaptured(protocol, 'probe-error')
      const failedPromise = call(protocol, 'probe-error')
      await errorCapture
      const failed = await failedPromise
      assert.equal(failed.ok, false, `${protocol} HTTP error must fail closed`)
      assert.ok(typeof failed.reason === 'string' && failed.reason.length > 0, `${protocol} HTTP error must report a failure reason`)

      const incompleteCapture = waitCaptured(protocol, 'probe-incomplete')
      const incompletePromise = call(protocol, 'probe-incomplete', { stream: true })
      await incompleteCapture
      const incomplete = await incompletePromise
      assert.equal(incomplete.ok, false, `${protocol} stream without its terminal marker must not succeed`)

      const cancelRun = `cancel-${protocol}`
      const cancelCapture = waitCaptured(protocol, 'probe-cancel')
      const cancelling = call(protocol, 'probe-cancel', { runId: cancelRun, stream: true })
      await cancelCapture
      await page.evaluate(runId => window.qua.aiCancel(runId), cancelRun)
      const cancelled = await cancelling
      assert.equal(cancelled.ok, false, `${protocol} cancelled request must not succeed`)
      heldResponse?.destroy()
      heldResponse = undefined
    }

    await input.fill('通过原生 Anthropic 路由回答')
    await input.press('Enter')
    await page.locator(live).getByText('HTTP回答🌱').waitFor()
    assert.equal(typeof finishCard, 'function', 'partial text must be visible before the terminal frames')
    await shot('http-anthropic-partial')
    finishCard()
    heldResponse = undefined
    await page.locator('.ai-batch[data-view="dock"]:not([hidden])[data-state="input"] .batch-msg-answer').last().waitFor()
    const uiRecord = records.findLast(record => record.protocol === 'anthropic' && record.method === 'POST')
    assert.ok(uiRecord, 'card submission must reach the configured Anthropic loopback route')
    assert.equal(uiRecord.pathname, '/anthropic/v1/messages')
    assert.equal(uiRecord.body.model, 'local-chat')
    assert.match(await page.locator('.ai-batch[data-view="dock"]:not([hidden]) .batch-msg-answer').last().innerText(), /HTTP回答🌱/)
    await shot('http-anthropic-card')
    console.log('PASS Anthropic card submitted via renderer, IPC, main process, and loopback HTTP; answer rendered')
  }, undefined, { name: 'Anthropic', baseUrl: baseUrl + '/anthropic', protocol: 'anthropic' })
} finally {
  heldResponse?.destroy()
  server.close()
  server.closeAllConnections()
}
