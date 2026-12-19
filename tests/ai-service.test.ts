/**
 * 宿主 AI 服务（probe/chat）的认证与地址边界：用伪造 transport，不碰真网络、Electron 或用户钥匙串。
 *
 * 钉四件事：
 *   ① 本机回环 http(s) 无密钥可省略 Authorization；
 *   ② 远端缺密钥不发请求；伪造的 localhost / 非严格地址同样拦下；
 *   ③ 已填密钥仍带 Bearer，不被本地特例吞掉；
 *   ④ 不跟随重定向，过期的重定向结果不会落到下一个地址。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  chat,
  hasSecret,
  probe,
  setSecret,
  type AiDeps,
  type AiSecretAccess,
} from '../electron/ai/service.ts'
import type { Transport } from '../electron/net/transport.ts'

const ID = '0192a0b1c2d3e4f50617283940a5b6c7'

function memorySecret(initial: string | null = null): AiSecretAccess {
  let value = initial
  return {
    read: () => value,
    write: (_configId, secret) => {
      value = secret === '' ? null : secret
      return true
    },
  }
}

function headerRecord(init?: RequestInit): Record<string, string> {
  const headers = init?.headers
  if (!headers) return {}
  if (headers instanceof Headers) return Object.fromEntries(headers.entries())
  if (Array.isArray(headers)) return Object.fromEntries(headers)
  return headers as Record<string, string>
}

function authOf(init?: RequestInit): string | undefined {
  const headers = headerRecord(init)
  const found = Object.keys(headers).find((k) => k.toLowerCase() === 'authorization')
  return found === undefined ? undefined : headers[found]
}

interface Call {
  url: string
  init?: RequestInit
}

function fakeTransport(
  reply: (url: string, init?: RequestInit) => Response | Promise<Response>,
): { http: Transport; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    http: async (input, init) => {
      const url = String(input)
      calls.push({ url, ...(init ? { init } : {}) })
      return reply(url, init)
    },
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function deps(http: Transport, secrets: AiSecretAccess): AiDeps {
  return { userDataDir: 'unused-in-memory', http, secrets }
}

test('本机回环：无密钥 probe/chat 省略 Authorization，严格解析后才放行', async () => {
  for (const baseUrl of ['http://localhost:11434/v1', 'http://127.0.0.1:11434/v1', 'http://[::1]:11434/v1']) {
    const probeHttp = fakeTransport(() => jsonResponse({ data: [{ id: 'm1' }] }))
    const probeResult = await probe(deps(probeHttp.http, memorySecret(null)), {
      id: ID,
      baseUrl,
      model: 'm1',
    })
    assert.deepEqual(probeResult, { ok: true, models: ['m1'] }, `${baseUrl} 应能无密钥获取模型`)
    assert.equal(probeHttp.calls.length, 1)
    assert.equal(probeHttp.calls[0]!.url, `${baseUrl}/models`)
    assert.equal(probeHttp.calls[0]!.init?.redirect, 'manual')
    assert.equal(authOf(probeHttp.calls[0]!.init), undefined, `${baseUrl} 无密钥不得带 Authorization`)

    const chatHttp = fakeTransport(() => jsonResponse({ choices: [{ message: { content: 'pong' } }] }))
    const chatResult = await chat(deps(chatHttp.http, memorySecret(null)), {
      configId: ID,
      baseUrl,
      model: 'm1',
      user: 'ping',
    })
    assert.deepEqual(chatResult, { ok: true, text: 'pong' }, `${baseUrl} 应能无密钥对话`)
    assert.equal(chatHttp.calls.length, 1)
    assert.equal(chatHttp.calls[0]!.url, `${baseUrl}/chat/completions`)
    assert.equal(chatHttp.calls[0]!.init?.method, 'POST')
    assert.equal(chatHttp.calls[0]!.init?.redirect, 'manual')
    assert.equal(authOf(chatHttp.calls[0]!.init), undefined, `${baseUrl} 无密钥不得带 Authorization`)
    assert.equal(headerRecord(chatHttp.calls[0]!.init)['Content-Type'], 'application/json')
  }
})

test('已填密钥保持：本机回环与远端 probe/chat 都带 Bearer', async () => {
  for (const baseUrl of ['http://localhost:11434/v1', 'https://api.example.test/v1']) {
    const secrets = memorySecret('sk-secret')
    const probeHttp = fakeTransport(() => jsonResponse({ data: [{ id: 'm1' }] }))
    const probeResult = await probe(deps(probeHttp.http, secrets), { id: ID, baseUrl })
    assert.equal(probeResult.ok, true)
    assert.equal(authOf(probeHttp.calls[0]!.init), 'Bearer sk-secret')

    const chatHttp = fakeTransport(() => jsonResponse({ choices: [{ message: { content: 'ok' } }] }))
    const chatResult = await chat(deps(chatHttp.http, secrets), {
      configId: ID,
      baseUrl,
      model: 'm1',
      user: 'hi',
    })
    assert.equal(chatResult.ok, true)
    assert.equal(authOf(chatHttp.calls[0]!.init), 'Bearer sk-secret')
  }
})

test('普通远端缺密钥：probe/chat 都不发请求', async () => {
  const http = fakeTransport(() => {
    throw new Error('不应发出请求')
  })
  const d = deps(http.http, memorySecret(null))
  const probeResult = await probe(d, { id: ID, baseUrl: 'https://api.example.test/v1', model: 'm1' })
  assert.deepEqual(probeResult, { ok: false, reason: 'no-key' })
  const chatResult = await chat(d, {
    configId: ID,
    baseUrl: 'https://api.example.test/v1',
    model: 'm1',
    user: 'hi',
  })
  assert.deepEqual(chatResult, { ok: false, reason: 'no-key' })
  assert.equal(http.calls.length, 0)
})

test('伪 localhost 与非严格地址：不许省略密钥，也不发请求', async () => {
  const badUrls = [
    'http://localhost.evil.test/v1',
    'http://evil.test/localhost',
    'http://localhost@evil.test/v1',
    'http://user:pass@localhost:11434/v1',
    'http://127.0.0.2:11434/v1',
    'http://0.0.0.0:11434/v1',
    'http://127.1:11434/v1',
    'http://2130706433:11434/v1',
    'http://[::ffff:127.0.0.1]:11434/v1',
    'http://localhost:11434/v1?x=1',
    'http://localhost:11434/v1#frag',
    'http://localhost\\@evil.test/v1',
    'ftp://localhost/v1',
    'localhost:11434',
  ]
  for (const baseUrl of badUrls) {
    const http = fakeTransport(() => {
      throw new Error(`不应发请求：${baseUrl}`)
    })
    const d = deps(http.http, memorySecret(null))
    assert.deepEqual(
      await probe(d, { id: ID, baseUrl }),
      { ok: false, reason: 'no-key' },
      `${baseUrl} 不得当作回环探测`,
    )
    assert.deepEqual(
      await chat(d, { configId: ID, baseUrl, model: 'm1', user: 'hi' }),
      { ok: false, reason: 'no-key' },
      `${baseUrl} 不得当作回环对话`,
    )
    assert.equal(http.calls.length, 0, `${baseUrl} 不得发出请求`)
  }
})

test('重定向：拒绝跟随（manual），3xx 折成 bad-response 且不触发探针兜底', async () => {
  const probeHttp = fakeTransport(
    () => new Response(null, { status: 302, headers: { location: 'https://evil.test/models' } }),
  )
  const probeResult = await probe(deps(probeHttp.http, memorySecret(null)), {
    id: ID,
    baseUrl: 'http://localhost:11434/v1',
    model: 'm1',
  })
  assert.deepEqual(probeResult, { ok: false, reason: 'bad-response' })
  assert.equal(probeHttp.calls.length, 1, '不得向重定向目标再发请求')
  assert.equal(probeHttp.calls[0]!.init?.redirect, 'manual')

  const chatHttp = fakeTransport(
    () => new Response(null, { status: 307, headers: { location: 'https://evil.test/chat' } }),
  )
  const chatResult = await chat(deps(chatHttp.http, memorySecret('sk-secret')), {
    configId: ID,
    baseUrl: 'https://api.example.test/v1',
    model: 'm1',
    user: 'hi',
  })
  assert.deepEqual(chatResult, { ok: false, reason: 'bad-response' })
  assert.equal(chatHttp.calls.length, 1)
  assert.equal(chatHttp.calls[0]!.init?.redirect, 'manual')
})

test('/models 不提供模型清单时，回环无密钥退回一次最小对话探测', async () => {
  const http = fakeTransport((url) => {
    if (url.endsWith('/models')) return new Response('not found', { status: 404 })
    return jsonResponse({ choices: [{ message: { content: 'pong' } }] })
  })
  const result = await probe(deps(http.http, memorySecret(null)), {
    id: ID,
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'm1',
  })
  assert.deepEqual(result, { ok: true, models: [] })
  assert.equal(http.calls.length, 2)
  assert.ok(http.calls.every((c) => authOf(c.init) === undefined), '兜底对话也不带认证头')
})

test('响应格式兼容：纯文本、SSE、内容数组都成功；自由聊天接受截断正文，批改 JSON 仍拒绝截断', async () => {
  const plainHttp = fakeTransport(() => new Response('plain pong\n', { status: 200, headers: { 'content-type': 'text/plain' } }))
  const plain = await chat(deps(plainHttp.http, memorySecret(null)), {
    configId: ID,
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'm1',
    user: 'ping',
    json: false,
  })
  assert.deepEqual(plain, { ok: true, text: 'plain pong' })

  const sseHttp = fakeTransport(() => new Response(
    'data: {"choices":[{"delta":{"content":"sse "}}]}\n\ndata: {"choices":[{"delta":{"content":"answer"}}]}\n\ndata: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  ))
  const sse = await chat(deps(sseHttp.http, memorySecret(null)), {
    configId: ID,
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'm1',
    user: 'ping',
    json: false,
  })
  assert.deepEqual(sse, { ok: true, text: 'sse answer' })

  const arrayHttp = fakeTransport(() => jsonResponse({
    choices: [{ message: { content: [{ type: 'text', text: 'array answer' }] } }],
  }))
  const array = await chat(deps(arrayHttp.http, memorySecret(null)), {
    configId: ID,
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'm1',
    user: 'ping',
    json: false,
  })
  assert.deepEqual(array, { ok: true, text: 'array answer' })

  const truncated = () => jsonResponse({
    choices: [{ message: { content: 'partial' }, finish_reason: 'length' }],
  })
  const chatTruncated = await chat(deps(fakeTransport(truncated).http, memorySecret(null)), {
    configId: ID,
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'm1',
    user: 'ping',
  })
  assert.deepEqual(chatTruncated, { ok: true, text: 'partial' })
  const jsonTruncated = await chat(deps(fakeTransport(truncated).http, memorySecret(null)), {
    configId: ID,
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'm1',
    user: 'ping',
    json: true,
  })
  assert.deepEqual(jsonTruncated, { ok: false, reason: 'bad-response' })
})

test('密钥注入缝：setSecret/hasSecret 与写出入一致，不拉起 Electron', () => {
  const secrets = memorySecret(null)
  const d = deps(fakeTransport(() => jsonResponse({})).http, secrets)
  assert.equal(hasSecret(d, ID), false)
  assert.deepEqual(setSecret(d, ID, 'sk-new'), { ok: true })
  assert.equal(hasSecret(d, ID), true)
  assert.deepEqual(setSecret(d, ID, ''), { ok: true })
  assert.equal(hasSecret(d, ID), false)
})

test('密钥读取抛错：hasSecret 不吞成 false，probe/chat 不当作缺钥免密且不联网', async () => {
  const secrets: AiSecretAccess = {
    read: () => {
      throw new Error('keychain unavailable')
    },
    write: () => false,
  }
  assert.throws(() => hasSecret(deps(fakeTransport(() => jsonResponse({})).http, secrets), ID))

  for (const baseUrl of ['http://localhost:11434/v1', 'http://127.0.0.1:11434/v1', 'https://api.example.test/v1']) {
    const http = fakeTransport(() => {
      throw new Error(`读取失败不得发出请求：${baseUrl}`)
    })
    const d = deps(http.http, secrets)
    assert.deepEqual(
      await probe(d, { id: ID, baseUrl, model: 'm1' }),
      { ok: false, reason: 'no-key' },
      `${baseUrl} 未确认密钥时探针必须失败`,
    )
    assert.deepEqual(
      await chat(d, { configId: ID, baseUrl, model: 'm1', user: 'ping' }),
      { ok: false, reason: 'no-key' },
      `${baseUrl} 未确认密钥时对话必须失败`,
    )
    assert.equal(http.calls.length, 0, `${baseUrl} 未确认密钥不得联网`)
  }
})
