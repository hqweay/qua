import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clearLinkFaviconCache, extractIconHref, fetchLinkFavicon } from '../electron/link-favicon.ts'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
const ICO = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x01, 0x00])

const responseOf = (body: Uint8Array | string, type: string, status = 200): Response =>
  new Response(typeof body === 'string' ? body : new Uint8Array(body), {
    status,
    headers: type === '' ? {} : { 'content-type': type },
  })

test('extractIconHref：优先 rel=icon、支持 shortcut icon 与 apple-touch-icon 兜底', () => {
  assert.equal(
    extractIconHref('<html><head><link rel="apple-touch-icon" href="/apple.png"><link rel="shortcut icon" href="/fav.ico"></head></html>'),
    '/fav.ico',
  )
  assert.equal(extractIconHref('<link href="/a.png" rel="icon"><link rel="icon" href="/b.png">'), '/a.png')
  assert.equal(extractIconHref('<link rel="apple-touch-icon" href="https://cdn.test/i.png">'), 'https://cdn.test/i.png')
  assert.equal(extractIconHref('<link rel="stylesheet" href="/x.css">'), '')
})

test('fetchLinkFavicon：拦截本机/内网与非法协议且不发请求', async () => {
  let calls = 0
  const transport = async (): Promise<Response> => {
    calls += 1
    return responseOf('', 'text/plain')
  }
  for (const url of ['http://127.0.0.1/a', 'http://localhost/a', 'http://10.0.0.1/', 'ftp://example.com/a', 'not-a-url']) {
    const result = await fetchLinkFavicon(url, transport)
    assert.equal(result.ok, false, `${url} 应被拒绝`)
  }
  assert.equal(calls, 0, '拒绝发生在联网之前')
})

test('fetchLinkFavicon：取页面声明的 icon（PNG）并转 data URL，再按 origin 命中缓存', async () => {
  clearLinkFaviconCache()
  const calls: string[] = []
  const transport = async (input: string | URL): Promise<Response> => {
    const url = String(input)
    calls.push(url)
    if (url === 'https://example.com/page') {
      return responseOf('<html><head><link rel="icon" href="/static/icon.png"></head></html>', 'text/html')
    }
    if (url === 'https://example.com/static/icon.png') return responseOf(PNG, 'image/png')
    return responseOf('missing', 'text/plain', 404)
  }
  const first = await fetchLinkFavicon('https://example.com/page', transport)
  assert.equal(first.ok, true)
  assert.ok(first.ok && first.dataUrl.startsWith('data:image/png;base64,'))
  assert.deepEqual(calls, ['https://example.com/page', 'https://example.com/static/icon.png'])
  const second = await fetchLinkFavicon('https://example.com/other', transport)
  assert.deepEqual(second, first, '同 origin 命中主进程内存缓存')
  assert.equal(calls.length, 2, '缓存命中不再联网')
})

test('fetchLinkFavicon：页面没有声明 icon 时回退 /favicon.ico；非图片/SVG/超大均拒绝', async () => {
  clearLinkFaviconCache()
  const seen: string[] = []
  const transport = async (input: string | URL): Promise<Response> => {
    const url = String(input)
    seen.push(url)
    if (url === 'https://noicon.example/') return responseOf('<html><head></head></html>', 'text/html')
    if (url === 'https://noicon.example/favicon.ico') return responseOf(ICO, 'image/x-icon')
    if (url === 'https://svg.example/') return responseOf('<link rel="icon" href="/i.svg">', 'text/html')
    if (url === 'https://svg.example/i.svg') return responseOf('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'image/svg+xml')
    if (url === 'https://html.example/') return responseOf('<link rel="icon" href="/fake.png">', 'text/html')
    if (url === 'https://html.example/fake.png') return responseOf('<html>not an image</html>', 'image/png')
    if (url === 'https://big.example/') return responseOf('<link rel="icon" href="/big.png">', 'text/html')
    if (url === 'https://big.example/big.png') return responseOf(new Uint8Array(70_000).fill(0), 'image/png')
    return responseOf('nope', 'text/plain', 404)
  }
  const fallback = await fetchLinkFavicon('https://noicon.example/', transport)
  assert.equal(fallback.ok, true)
  assert.ok(fallback.ok && fallback.dataUrl.startsWith('data:image/x-icon;base64,'))
  assert.ok(seen.includes('https://noicon.example/favicon.ico'))

  assert.equal((await fetchLinkFavicon('https://svg.example/', transport)).ok, false, '拒绝 SVG')
  assert.equal((await fetchLinkFavicon('https://html.example/', transport)).ok, false, '伪造图片字节被拒')
  assert.equal((await fetchLinkFavicon('https://big.example/', transport)).ok, false, '超过图标字节上限')
})

test('fetchLinkFavicon：页面抓取失败为网络错误时不缓存也不伪造图标', async () => {
  clearLinkFaviconCache()
  const result = await fetchLinkFavicon('https://offline.example/', async () => {
    throw new TypeError('fetch failed')
  })
  assert.deepEqual(result, { ok: false, reason: 'network' })
})

test('chat SSE 解码：reasoning_details / 对象型 reasoning 字段也能流式出思考增量', async () => {
  const { createChatSseDecoder } = await import('../src/core/ai/stream.ts')
  const decoder = createChatSseDecoder()
  const events = decoder.push([
    'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"先看"}]}}]}',
    '',
    'data: {"choices":[{"delta":{"reasoning":{"text":"再看"}}}]}',
    '',
    'data: {"choices":[{"delta":{"content":"答案"}}]}',
    '',
    'data: [DONE]',
    '',
    '',
  ].join('\n'))
  assert.deepEqual(events.filter(event => event.type === 'reasoning'), [
    { type: 'reasoning', delta: '先看' },
    { type: 'reasoning', delta: '再看' },
  ])
  assert.equal(decoder.done(), true)
})
