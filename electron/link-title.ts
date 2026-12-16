/**
 * 网页标题抓取（显式动作的宿主一侧）：取 HTML → 解出 `<title>`。
 *
 * 只做「发 GET、封顶读字节、按 charset 解码、抽 title」；不认识块、命令与撤销。
 * 返回封闭 reason：原始异常与页面字节都不过桥，渲染层只按 reason 给人话。
 *
 * 限制都是这类抓取的硬边界：只认 http(s)（协议白名单）、拒绝 literal 私网/环回地址、
 * 手动跟最多 5 次重定向（每一跳都重新过同一份地址判据）、8s 总超时、512 KiB 响应上限、
 * 只收 HTML/XHTML（缺 Content-Type 时仍尝试解析）。私网 DNS 解析结果不在这里拦——
 * 这是用户显式点一枚已知链接触发的请求，不是可被远端驱动的探测器。
 */
import type { Transport } from './net/transport.ts'

const MAX_BYTES = 512 * 1024
const MAX_REDIRECTS = 5
const TIMEOUT_MS = 8000
const MAX_TITLE = 200

export type LinkTitleReason =
  | 'bad-url'
  | 'blocked'
  | 'redirect'
  | 'timeout'
  | 'network'
  | 'http'
  | 'content'
  | 'too-large'
  | 'no-title'

export type LinkTitleResult = { ok: true; title: string } | { ok: false; reason: LinkTitleReason }

/** literal 主机名是否指向本机/内网（URL 解析已经把十进制/十六进制 IPv4 归一成点分） */
export function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (h === '' || h === 'localhost' || h.endsWith('.localhost')) return true
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (m) {
    const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number]
    if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }
  if (h.includes(':')) {
    if (h === '::1' || h === '::') return true
    if (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true
    if (h.startsWith('::ffff:')) {
      const tail = h.slice(7)
      return /^\d+\./.test(tail) ? isBlockedHost(tail) : true
    }
  }
  return false
}

/** 取标题地址的唯一判据（初始 URL 与每一次重定向跳都过它） */
export function checkTitleUrl(raw: string): { ok: true; url: string } | { ok: false; reason: 'bad-url' | 'blocked' } {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return { ok: false, reason: 'bad-url' }
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'bad-url' }
  if (isBlockedHost(u.hostname)) return { ok: false, reason: 'blocked' }
  return { ok: true, url: u.toString() }
}

function charsetFromContentType(ct: string): string {
  const m = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(ct)
  return (m?.[1] ?? '').trim().toLowerCase()
}

function sniffMetaCharset(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048))
  const m = /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9._-]+)/i.exec(head)
  return (m?.[1] ?? '').toLowerCase()
}

/** 按 BOM / HTTP charset / `<meta charset>` 的顺序定编码，未知标签退回 utf-8 */
export function decodeHtml(bytes: Uint8Array, contentType: string): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes)
  }
  const label = charsetFromContentType(contentType) || sniffMetaCharset(bytes) || 'utf-8'
  try {
    return new TextDecoder(label).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  copy: '©',
  reg: '®',
  trade: '™',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X'
      const cp = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
        return String.fromCodePoint(cp)
      }
      return whole
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole
  })
}

/** 从整份 HTML 文本抽 `<title>`：解实体、折空白、按码点截到上限（HTML title 是 RCDATA，不剥内部尖括号） */
export function extractHtmlTitle(html: string): string {
  const m = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title\s*>/i.exec(html)
  if (!m) return ''
  const s = decodeEntities(m[1] ?? '').replace(/\s+/g, ' ').trim()
  if (s === '') return ''
  const cps = Array.from(s)
  return cps.length <= MAX_TITLE ? s : `${cps.slice(0, MAX_TITLE - 1).join('')}…`
}

async function readCapped(res: Response): Promise<Uint8Array | null> {
  const cl = res.headers.get('content-length')
  if (cl !== null) {
    const n = Number(cl)
    if (Number.isFinite(n) && n > MAX_BYTES) return null
  }
  if (!res.body) return new Uint8Array(0)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > MAX_BYTES) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* 已被取消的 reader 释放锁可能抛；流已经不要了 */
    }
  }
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.byteLength
  }
  return out
}

/**
 * 取一枚 http(s) 地址的网页标题。
 *
 * 重定向手动跟（`redirect:'manual'`）：只有每一跳都能再判一次协议/私网，才能把
 * 「外链跳到 `file:` 或 `http://127.0.0.1`」挡在发出请求之前。总超时用一个
 * `AbortSignal.timeout` 贯穿所有跳，不会把 8s 乘成跳数倍。
 */
export async function fetchLinkTitle(raw: string, fetchImpl: Transport): Promise<LinkTitleResult> {
  let cur = raw
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const chk = checkTitleUrl(cur)
    if (!chk.ok) return { ok: false, reason: chk.reason }
    let res: Response
    try {
      res = await fetchImpl(chk.url, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' },
      })
    } catch (e) {
      const name = e && typeof e === 'object' && 'name' in e ? String(e.name) : ''
      return { ok: false, reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network' }
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) {
        void res.body?.cancel().catch(() => {})
        return { ok: false, reason: 'http' }
      }
      if (hop === MAX_REDIRECTS) {
        void res.body?.cancel().catch(() => {})
        return { ok: false, reason: 'redirect' }
      }
      try {
        cur = new URL(loc, chk.url).toString()
      } catch {
        void res.body?.cancel().catch(() => {})
        return { ok: false, reason: 'redirect' }
      }
      void res.body?.cancel().catch(() => {})
      continue
    }
    if (res.status < 200 || res.status >= 300) {
      void res.body?.cancel().catch(() => {})
      return { ok: false, reason: 'http' }
    }
    const ct = (res.headers.get('content-type') ?? '').toLowerCase()
    if (ct !== '' && !ct.startsWith('text/html') && !ct.startsWith('application/xhtml+xml')) {
      void res.body?.cancel().catch(() => {})
      return { ok: false, reason: 'content' }
    }
    let bytes: Uint8Array | null
    try {
      bytes = await readCapped(res)
    } catch {
      return { ok: false, reason: 'network' }
    }
    if (!bytes) return { ok: false, reason: 'too-large' }
    const title = extractHtmlTitle(decodeHtml(bytes, ct))
    if (title === '') return { ok: false, reason: 'no-title' }
    return { ok: true, title }
  }
  return { ok: false, reason: 'redirect' }
}
