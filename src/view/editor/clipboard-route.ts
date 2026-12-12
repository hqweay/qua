/**
 * 粘贴路由：一份候选表，两个执行面（光标态 paste 事件、块选区态命令）共用。
 * 优先级（执行器按此顺序尝试）：引用味 ＞ 结构化 HTML ＞ 强信号 Markdown ＞ 行内记号 ＞ 字面。
 * 显式命令以 `force` 参与同一张表，不另走一套判据。
 */
import { markdownDocumentSignal, markdownInlineSignal, parseMarkdown, type ParsedBlock } from '../../core/index.ts'
import { parseStructuredHtml } from './clipboard-html.ts'
import type { ClipboardRefs } from './clipboard-flavor.ts'

export interface PasteCandidates {
  refs: ClipboardRefs | null
  structured?: { blocks: ParsedBlock[]; unsupported: string[] }
  markdown?: { blocks: ParsedBlock[]; unsupported: string[] }
  inline: boolean
}

export function clipboardCandidates(
  input: { refs: ClipboardRefs | null; text: string; html?: string },
  force?: 'markdown' | 'plain',
): PasteCandidates {
  if (force === 'plain') return { refs: null, inline: false }
  if (force === 'markdown') {
    const parsed = input.text ? parseMarkdown(input.text) : null
    return { refs: null, markdown: parsed && parsed.blocks.length > 0 ? parsed : undefined, inline: false }
  }
  const refs = input.refs
  let structured: PasteCandidates['structured']
  if (!refs && input.html) {
    const p = parseStructuredHtml(input.html)
    if (p && p.blocks.length > 0) structured = p
  }
  let markdown: PasteCandidates['markdown']
  if (!refs && input.text && markdownDocumentSignal(input.text)) {
    const p = parseMarkdown(input.text)
    if (p.blocks.length > 0) markdown = p
  }
  return { refs, structured, markdown, inline: !refs && !!input.text && markdownInlineSignal(input.text) }
}
