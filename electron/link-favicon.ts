/**
 * 链接站点图标（favicon）主进程抓取器：只读联网取图标，字节不出桥（转成受控 data URL）。
 *
 * 只接受 http(s)、拒绝本机/内网地址与重定向到非法协议；手动逐跳重定向并重新校验。
 * 缓存按 origin 存在主进程内存（LRU 上限 128，7 天过期）；抓取失败不缓存，
 * 渲染层下一次看到链接/联网时会重试。仅接受常见位图格式（PNG/JPEG/GIF/WEBP/ICO/BMP），
 * 拒绝 SVG（可能含脚本）与一切非图片内容。触发延迟由渲染层查缓存后再异步拉取，绝不阻塞编辑器。
 */
import type { Transport } from './net/transport.ts'
import { checkTitleUrl, decodeHtml } from './link-title.ts'
import { isImageMime } from '../src/core/infra/assets.ts'

const PAGE_MAX_BYTES = 256 * 1024
const ICON_MAX_BYTES = 64 * 1024
const MAX_REDIRECTS = 3
const TIMEOUT_MS = 4500
const CACHE_LIMIT = 128
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000

export type LinkFaviconReason =
  | 'bad-url'
  | 'blocked'
  | 'network'
  | 'timeout'
  | 'http'
  | 'content'
  | 'too-large'
  | 'no-icon'

export type LinkFaviconResult =
  | { ok: true; dataUrl: string }
  | { ok: false; reason: LinkFaviconReason }

interface CachedIcon {
  dataUrl: string
  at: number
}

const iconCache = new Map<string, CachedIcon>()

function cacheKeyOf(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null
  } catch {
    return null
  }
}

function remember(key: string, dataUrl: string): void {
  iconCache.delete(key)
  iconCache.set(key, { dataUrl, at: Date.now() })
  while (iconCache.size > CACHE_LIMIT) {
    const oldest = iconCache.keys().next().value
    if (oldest === undefined) break
    iconCache.delete(oldest)
  }
}

function cached(key: string): string | null {
  const hit = iconCache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    iconCache.delete(key)
    return null
  }
  iconCache.delete(key)
  iconCache.set(key, hit)
  return hit.dataUrl
}

/** 清空缓存（测试用） */
export function clearLinkFaviconCache(): void {
  iconCache.clear()
}

async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const lengthHeader = res.headers.get('content-length')
  if (lengthHeader !== null) {
    const length = Number(lengthHeader)
    if (Number.isFinite(length) && length > max) return null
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
      if (total > max) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* reader already released/cancelled */
    }
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

type FetchBytesResult =
  | { ok: true; bytes: Uint8Array; contentType: string; finalUrl: string }
  | { ok: false; reason: LinkFaviconReason }

async function fetchBytes(
  rawUrl: string,
  fetchImpl: Transport,
  signal: AbortSignal,
  maxBytes: number,
  accept: 'html' | 'image',
): Promise<FetchBytesResult> {
  let current = rawUrl
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const checked = checkTitleUrl(current)
    if (!checked.ok) return { ok: false, reason: checked.reason }
    let res: Response
    try {
      res = await fetchImpl(checked.url, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: accept === 'html'
          ? { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' }
          : { accept: 'image/avif,image/webp,image/apng,image/png,image/x-icon,image/*;q=0.8,*/*;q=0.1' },
      })
    } catch (error) {
      const name = error && typeof error === 'object' && 'name' in error ? String(error.name) : ''
      return { ok: false, reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network' }
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      void res.body?.cancel().catch(() => {})
      if (!location || hop === MAX_REDIRECTS) return { ok: false, reason: 'http' }
      try {
        current = new URL(location, checked.url).toString()
      } catch {
        return { ok: false, reason: 'http' }
      }
      continue
    }
    if (res.status < 200 || res.status >= 300) {
      void res.body?.cancel().catch(() => {})
      return { ok: false, reason: 'http' }
    }
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    if (accept === 'html') {
      if (contentType !== '' && !contentType.startsWith('text/html') && !contentType.startsWith('application/xhtml+xml')) {
        void res.body?.cancel().catch(() => {})
        return { ok: false, reason: 'content' }
      }
    } else {
      if (contentType.startsWith('image/svg') || contentType.includes('svg+xml')) {
        void res.body?.cancel().catch(() => {})
        return { ok: false, reason: 'content' }
      }
      if (contentType !== '' && !isImageMime(contentType) && !contentType.startsWith('application/octet-stream')) {
        void res.body?.cancel().catch(() => {})
        return { ok: false, reason: 'content' }
      }
    }
    let bytes: Uint8Array | null
    try {
      bytes = await readCapped(res, maxBytes)
    } catch {
      return { ok: false, reason: 'network' }
    }
    if (!bytes) return { ok: false, reason: 'too-large' }
    return { ok: true, bytes, contentType, finalUrl: checked.url }
  }
  return { ok: false, reason: 'http' }
}

function decodeAttr(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .trim()
}

/** 从 HTML 里挑一个最合适的图标链接（优先 rel=icon，其次 apple-touch-icon）。 */
export function extractIconHref(html: string): string {
  const base = html.match(/<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
  const baseHref = base ? decodeAttr(base[1] ?? base[2] ?? base[3] ?? '') : ''
  let fallback = ''
  const tagRe = /<link\b[^>]*>/gi
  for (let match = tagRe.exec(html); match; match = tagRe.exec(html)) {
    const tag = match[0]
    const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
    let rel = ''
    let href = ''
    for (let attr = attrRe.exec(tag); attr; attr = attrRe.exec(tag)) {
      const name = attr[1]!.toLowerCase()
      const value = decodeAttr(attr[2] ?? attr[3] ?? attr[4] ?? '')
      if (name === 'rel') rel = value.toLowerCase()
      else if (name === 'href') href = value
    }
    if (href === '') continue
    if (/(?:^|\s)(?:shortcut\s+)?icon(?:\s|$)/.test(rel)) {
      if (baseHref !== '') {
        try {
          return new URL(href, baseHref).toString()
        } catch {
          return href
        }
      }
      return href
    }
    if (fallback === '' && /(?:^|\s)apple-touch-icon(?:-precomposed)?(?:\s|$)/.test(rel)) fallback = href
  }
  return fallback
}

function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif'
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && (bytes[2] === 0x01 || bytes[2] === 0x02) && bytes[3] === 0x00) return 'image/x-icon'
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp'
  return null
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
}

function originOf(url: string): string {
  const u = new URL(url)
  return `${u.protocol}//${u.host}`
}

async function fetchFaviconFromNetwork(rawUrl: string, fetchImpl: Transport): Promise<LinkFaviconResult> {
  const checked = checkTitleUrl(rawUrl)
  if (!checked.ok) return { ok: false, reason: checked.reason }
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  let iconCandidate = ''
  const page = await fetchBytes(checked.url, fetchImpl, signal, PAGE_MAX_BYTES, 'html')
  if (page.ok) {
    const html = decodeHtml(page.bytes, page.contentType)
    const href = extractIconHref(html)
    if (href !== '') {
      try {
        iconCandidate = new URL(href, page.finalUrl).toString()
      } catch {
        iconCandidate = ''
      }
    }
    if (iconCandidate === '') {
      try {
        iconCandidate = new URL('/favicon.ico', checked.url).toString()
      } catch {
        iconCandidate = ''
      }
    }
  } else if (page.reason !== 'timeout' && page.reason !== 'network') {
    // 页面不是 HTML / HTTP 错误也仍尝试站点根 favicon.ico 的约定
    try {
      iconCandidate = new URL('/favicon.ico', checked.url).toString()
    } catch {
      iconCandidate = ''
    }
  } else {
    return { ok: false, reason: page.reason }
  }
  if (iconCandidate === '') return { ok: false, reason: 'no-icon' }
  const icon = await fetchBytes(iconCandidate, fetchImpl, signal, ICON_MAX_BYTES, 'image')
  if (!icon.ok) return { ok: false, reason: icon.reason }
  const mime = sniffImageMime(icon.bytes)
  if (mime === null) return { ok: false, reason: 'content' }
  const key = originOf(checked.url)
  const dataUrl = bytesToDataUrl(icon.bytes, mime)
  if (dataUrl.length > 96 * 1024) return { ok: false, reason: 'too-large' }
  remember(key, dataUrl)
  return { ok: true, dataUrl }
}

/** 取链接站点图标：命中内存缓存直接返回；否则联网抓取并写入有界缓存。 */
export async function fetchLinkFavicon(raw: string, fetchImpl: Transport): Promise<LinkFaviconResult> {
  const checked = checkTitleUrl(raw)
  if (!checked.ok) return { ok: false, reason: checked.reason }
  const key = cacheKeyOf(checked.url)
  if (key === null) return { ok: false, reason: 'bad-url' }
  const hit = cached(key)
  if (hit !== null) return { ok: true, dataUrl: hit }
  return fetchFaviconFromNetwork(checked.url, fetchImpl)
}
