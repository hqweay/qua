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
