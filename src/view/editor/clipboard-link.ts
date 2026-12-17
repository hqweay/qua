/**
 * 浏览器复制链接的多格式剪贴板：HTML 仅单个 `<a>`、`text/uri-list` 或纯 URL 伴随味。
 *
 * 只有「内容本质是地址」才自动取标题；HTML 里作者写下的链接文字一律保留。
 */
import { checkExternalUrl, externalUrlSpans, linkDisplayIsUrl } from '../../core/relations/link.ts'
import { parseSingleAnchorHtml } from './clipboard-html.ts'

export interface PasteLinkCandidate {
  url: string
  text: string
  /** 显示文字为空或就是地址本身 ⇒ 允许粘贴后自动取标题 */
  autoTitle: boolean
}

export function pasteLinkCandidateOf(url: string, text: string): PasteLinkCandidate | null {
  const chk = checkExternalUrl(url)
  if (!chk.ok) return null
  const shown = text.trim()
  return { url: chk.url, text: shown, autoTitle: shown === '' || linkDisplayIsUrl(chk.url, shown) }
}

/** RFC 2483 `text/uri-list`：跳过空行与 `#` 注释，只收 http(s) 地址。 */
export function uriListUrls(raw: string): string[] {
  const out: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim()
    if (s === '' || s.startsWith('#')) continue
    const chk = checkExternalUrl(s)
    if (chk.ok) out.push(chk.url)
  }
  return out
}

export function clipboardTextFallback(text: string, uriList?: string): string {
  if (text.trim() !== '') return text
  return uriList ? uriListUrls(uriList).join('\n') : text
}

/**
 * 读取标准 DOM 剪贴板看不到的浏览器私有链接格式（macOS Edge 复制链接时把
 * `<a>` 放在 `org.microsoft.titled-hyperlink`，把标题/地址放在
 * `org.microsoft.link-preview`，而不是 `public.html`）。
 *
 * 这是剪贴板自带的作者文字，不是联网抓来的标题：返回的候选 `autoTitle` 为假，
 * 粘贴开关与自动取标题都不应覆盖它。
 */
export function clipboardLinkFromExtras(raw: unknown): PasteLinkCandidate | null {
  if (raw === null || typeof raw !== 'object') return null
  const { html, preview } = raw as { html?: unknown; preview?: unknown }
  let htmlHit: PasteLinkCandidate | null = null
  if (typeof html === 'string' && html.trim() !== '') {
    const anchor = parseSingleAnchorHtml(html)
    if (anchor) htmlHit = pasteLinkCandidateOf(anchor.url, anchor.text)
  }
  let previewHit: PasteLinkCandidate | null = null
  if (typeof preview === 'string' && preview.trim() !== '') {
    try {
      const obj = JSON.parse(preview) as { url?: unknown; title?: unknown }
      if (obj !== null && typeof obj === 'object' && typeof obj.url === 'string') {
        previewHit = pasteLinkCandidateOf(obj.url, typeof obj.title === 'string' ? obj.title : '')
      }
    } catch {
      // 坏载荷不是链接证据；回退到标准剪贴板候选
    }
  }
  if (!htmlHit) return previewHit
  if (!previewHit) return htmlHit
  // 作者写的锚文字优先；若锚文字就是地址，而预览 JSON 给了同一链接的标题，用预览标题省一次联网。
  if (!htmlHit.autoTitle) return htmlHit
  if (!previewHit.autoTitle && previewHit.url === htmlHit.url) return previewHit
  return htmlHit
}

/** 把链接候选收成一份标准 HTML `<a>`，供块选区粘贴复用同一条 HTML 解析 */
export function pasteLinkAnchorHtml(link: PasteLinkCandidate): string {
  const escape = (s: string): string =>
    s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch)
  return `<a href="${escape(link.url)}">${escape(link.text)}</a>`
}

export function clipboardLinkCandidate(input: { text: string; html?: string; uriList?: string }): PasteLinkCandidate | null {
  const anchor = input.html ? parseSingleAnchorHtml(input.html) : null
  if (anchor) {
    const hit = pasteLinkCandidateOf(anchor.url, anchor.text)
    if (hit) return hit
  }
  const urls = input.uriList ? uriListUrls(input.uriList) : []
  if (urls.length === 0 && !input.uriList && !input.html) {
    const plain = input.text.trim()
    const chk = checkExternalUrl(plain)
    return chk.ok ? pasteLinkCandidateOf(chk.url, plain) : null
  }
  if (urls.length !== 1) return null
  const url = urls[0]!
  const plain = input.text.trim()
  if (plain === '') return pasteLinkCandidateOf(url, '')
  const chk = checkExternalUrl(plain)
  if (chk.ok) return chk.url === url ? pasteLinkCandidateOf(url, plain) : null
  if (externalUrlSpans(plain).length > 0) return null
  return pasteLinkCandidateOf(url, plain)
}
