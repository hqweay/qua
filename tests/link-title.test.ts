/**
 * 网页标题抓取（`electron/link-title.ts`）：纯解析、地址白名单、封顶读取与重定向跟随后
 * 返回封闭 reason。网络全靠注入的 Transport，不碰真网。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  checkTitleUrl,
  decodeHtml,
  extractHtmlTitle,
  fetchLinkTitle,
  isBlockedHost,
  type LinkTitleResult,
} from '../electron/link-title.ts'
import type { Transport } from '../electron/net/transport.ts'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)

test('extractHtmlTitle：解实体、折空白、RCDATA 不剥内部尖括号、按码点截断', () => {
  assert.equal(
    extractHtmlTitle('<html><head><title>\n  Hello &amp; &lt;World&gt; \n</title></head></html>'),
    'Hello & <World>',
  )
  assert.equal(extractHtmlTitle('<TITLE lang="zh">标题 &#x4E2D;&#25991; &#20013; &copy;</TITLE>'), '标题 中文 中 ©')
  assert.equal(extractHtmlTitle('<title>a <b> c</title>'), 'a <b> c')
  assert.equal(extractHtmlTitle('<title>keep &unknown;</title>'), 'keep &unknown;')
  assert.equal(extractHtmlTitle('<html><body>no title</body></html>'), '')
  assert.equal(extractHtmlTitle('<title>   </title>'), '')
  const long = '字'.repeat(260)
  const cut = extractHtmlTitle(`<title>${long}</title>`)
  assert.equal(Array.from(cut).length, 200)
  assert.ok(cut.endsWith('…'))
})

test('decodeHtml：BOM → HTTP charset → meta charset → utf-8 回退', () => {
  // GBK 的「中文」＝ D6 D0 CE C4（GBK 不是 UTF-8，按错编码会变替换符）
  const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])
  assert.equal(decodeHtml(gbk, 'text/html; charset=gbk'), '中文')
  assert.equal(decodeHtml(gbk, ''), '\uFFFD\uFFFD\uFFFD\uFFFD') // 无任何编码线索 ⇒ utf-8
  const sniffed = new Uint8Array([...enc('<meta charset="gbk"><title>'), ...gbk, ...enc('</title>')])
  assert.ok(decodeHtml(sniffed, '').includes('中文'))
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc('hello')])
  assert.equal(decodeHtml(bom, 'text/html; charset=gbk'), 'hello')
  assert.equal(decodeHtml(enc('ok'), 'text/html; charset=bogus-charset'), 'ok')
})

test('isBlockedHost / checkTitleUrl：只认 http(s)，literal 本机与内网被拒', () => {
  for (const h of [
    'localhost',
    'localhost.',
    'x.localhost',
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.1.1',
    '0.0.0.0',
    '100.64.0.1',
    '[::1]',
    '[fe80::1]',
    '[fc00::1]',
    '[::ffff:127.0.0.1]',
  ]) {
    assert.equal(isBlockedHost(h), true, `${h} 应被拒`)
  }
  for (const h of ['example.com', '8.8.8.8', '172.32.0.1', '[2001:db8::1]']) {
    assert.equal(isBlockedHost(h), false, `${h} 应放行`)
  }
  assert.deepEqual(checkTitleUrl(' HTTPS://Example.com/a '), { ok: true, url: 'https://example.com/a' })
  assert.deepEqual(checkTitleUrl('ftp://example.com'), { ok: false, reason: 'bad-url' })
  assert.deepEqual(checkTitleUrl('javascript:alert(1)'), { ok: false, reason: 'bad-url' })
  assert.deepEqual(checkTitleUrl('not a url'), { ok: false, reason: 'bad-url' })
  assert.deepEqual(checkTitleUrl('http://127.0.0.1/x'), { ok: false, reason: 'blocked' })
})

function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fn: Transport = async (input, init) => {
    const url = String(input)
    calls.push({ url, init })
    return handler(url, init)
  }
  return { fn, calls }
}

const html = (title: string, headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' }) =>
  new Response(`<html><head><title>${title}</title></head></html>`, { status: 200, headers })

test('fetchLinkTitle：成功取 title，请求是带白名单与超时的 manual GET', async () => {
  const f = fakeFetch(() => html('Example Domain'))
  const r: LinkTitleResult = await fetchLinkTitle('https://example.com/a', f.fn)
  assert.deepEqual(r, { ok: true, title: 'Example Domain' })
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0]!.url, 'https://example.com/a')
  assert.equal(f.calls[0]!.init?.method, 'GET')
  assert.equal(f.calls[0]!.init?.redirect, 'manual')
  assert.ok(f.calls[0]!.init?.signal instanceof AbortSignal, '总超时要挂在请求上')
})

test('fetchLinkTitle：手动跟重定向，每一跳重新过同一份地址判据', async () => {
  const f = fakeFetch((url) =>
    url.endsWith('/start')
      ? new Response(null, { status: 302, headers: { location: '/next' } })
      : html('Second'),
  )
  assert.deepEqual(await fetchLinkTitle('https://example.com/start', f.fn), { ok: true, title: 'Second' })
  assert.deepEqual(f.calls.map((c) => c.url), ['https://example.com/start', 'https://example.com/next'])

  const blocked = fakeFetch((url) =>
    url.endsWith('/start')
      ? new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } })
      : html('不该走到这里'),
  )
  assert.deepEqual(await fetchLinkTitle('https://example.com/start', blocked.fn), { ok: false, reason: 'blocked' })
  assert.equal(blocked.calls.length, 1, '私网重定向必须在发出第二跳之前被拦下')
})

test('fetchLinkTitle：重定向上限、缺 location、非 2xx、非 HTML 各给封闭 reason', async () => {
  const loop = fakeFetch(() => new Response(null, { status: 301, headers: { location: '/again' } }))
  assert.deepEqual(await fetchLinkTitle('https://example.com/x', loop.fn), { ok: false, reason: 'redirect' })
  assert.equal(loop.calls.length, 6)

  const noLoc = fakeFetch(() => new Response(null, { status: 302 }))
  assert.deepEqual(await fetchLinkTitle('https://example.com/x', noLoc.fn), { ok: false, reason: 'http' })

  const httpErr = fakeFetch(() => new Response('nope', { status: 500, headers: { 'content-type': 'text/html' } }))
  assert.deepEqual(await fetchLinkTitle('https://example.com/x', httpErr.fn), { ok: false, reason: 'http' })

  const pdf = fakeFetch(() => new Response('pdf', { status: 200, headers: { 'content-type': 'application/pdf' } }))
  assert.deepEqual(await fetchLinkTitle('https://example.com/x', pdf.fn), { ok: false, reason: 'content' })

  const noTitle = fakeFetch(() => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
  assert.deepEqual(await fetchLinkTitle('https://example.com/x', noTitle.fn), { ok: false, reason: 'no-title' })
})

test('fetchLinkTitle：响应封顶、charset 解码、timeout/network、非法初始地址', async () => {
  const bigLen = fakeFetch(() => new Response('<title>x</title>', { status: 200, headers: { 'content-type': 'text/html', 'content-length': '600000' } }))
  assert.deepEqual(await fetchLinkTitle('https://example.com/x', bigLen.fn), { ok: false, reason: 'too-large' })

  // 没有 content-length 时按流式累计封顶
  const bigStream = fakeFetch(
    () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(400 * 1024))
            c.enqueue(new Uint8Array(200 * 1024))
            c.close()
          },
        }),
        { status: 200, headers: { 'content-type': 'text/html' } },
      ),
  )
  assert.deepEqual(await fetchLinkTitle('https://example.com/x', bigStream.fn), { ok: false, reason: 'too-large' })

  const gbk = new Uint8Array([...enc('<title>'), 0xd6, 0xd0, 0xce, 0xc4, ...enc('</title>')])
  const encoded = fakeFetch(() => new Response(gbk, { status: 200, headers: { 'content-type': 'text/html; charset=gbk' } }))
  assert.deepEqual(await fetchLinkTitle('https://example.com/x', encoded.fn), { ok: true, title: '中文' })

  const timeout = fakeFetch(() => {
    throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
  })
  assert.deepEqual(await fetchLinkTitle('https://example.com/x', timeout.fn), { ok: false, reason: 'timeout' })

  const netErr = fakeFetch(() => {
    throw new TypeError('fetch failed')
  })
  assert.deepEqual(await fetchLinkTitle('https://example.com/x', netErr.fn), { ok: false, reason: 'network' })

  const untouched = fakeFetch(() => html('不该调用'))
  assert.deepEqual(await fetchLinkTitle('ftp://example.com/x', untouched.fn), { ok: false, reason: 'bad-url' })
  assert.deepEqual(await fetchLinkTitle('http://localhost/x', untouched.fn), { ok: false, reason: 'blocked' })
  assert.equal(untouched.calls.length, 0)
})
