/**
 * 粘贴路由：一份候选表，两个执行面（光标态 paste 事件、块选区态命令）共用。
 * 优先级（执行器按此顺序尝试）：引用味 ＞ 结构化 HTML ＞ 强信号 Markdown ＞ 行内记号 ＞ 字面。
 * 显式命令以 `force` 参与同一张表，不另走一套判据。
 */
import { markdownDocumentSignal, markdownInlineSignal, parseMarkdown, type ParsedBlock } from '../../core/index.ts'
import { gridTextOf, isMarkGridText, tableBlockOf } from '../../core/markdown/grid.ts'
import { parseStructuredHtml } from './clipboard-html.ts'
import { clipboardLinkCandidate, type PasteLinkCandidate } from './clipboard-link.ts'
import type { ClipboardRefs } from './clipboard-flavor.ts'

export interface PasteCandidates {
  refs: ClipboardRefs | null
  structured?: { blocks: ParsedBlock[]; unsupported: string[] }
  /** 剪贴板本质是一枚链接（浏览器复制链接的多格式味）：落成 link 原子并判断是否自动取标题 */
  link?: PasteLinkCandidate
  markdown?: { blocks: ParsedBlock[]; unsupported: string[] }
  /** 整段恰好一张表（TSV 味）：落成大纲表格容器，与结构化路同一份 `pasteParsed` 落点 */
  grid?: { blocks: ParsedBlock[]; unsupported: string[] }
  inline: boolean
}

/** TSV 表形文本 → 大纲表格描述块（格是显示值纯文本；富味由结构化 HTML 路先行认领） */
function gridCandidate(text: string): PasteCandidates['grid'] {
  const matrix = gridTextOf(text)
  // 只有表头没有数据不成表（与平表格内粘贴同口径），留字面路径处理这一行
  if (!matrix || matrix.length < 2) return undefined
  const rows = matrix.map((row) =>
    row.map((v) => ({ inline: v === '' ? [] : [{ t: 'text' as const, v }], children: [] })),
  )
  const { block, truncated } = tableBlockOf(rows)
  return { blocks: [block], unsupported: truncated > 0 ? ['table-truncated'] : [] }
}

export function clipboardCandidates(
  input: { refs: ClipboardRefs | null; text: string; html?: string; uriList?: string },
  force?: 'markdown' | 'plain',
): PasteCandidates {
  if (force === 'plain') return { refs: null, inline: false }
  if (force === 'markdown') {
    // 显式 Markdown 对 TSV 味同样转表；`|` 形交给 parseMarkdown 走映射表的行内格式
    if (input.text && !isMarkGridText(input.text)) {
      const grid = gridCandidate(input.text)
      if (grid) return { refs: null, grid, inline: false }
    }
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
  // 整段恰好一张 Markdown 表也是结构化成立：表行没有标题/列表信号，占比判据认不出它，
  // 而纯表整段不可能是散文。混排文档仍归强信号判据（表在 parse 时由映射表落表格）。
  const wholeMarkTable = !!input.text && isMarkGridText(input.text) && gridTextOf(input.text) !== null
  if (!refs && input.text && (markdownDocumentSignal(input.text) || wholeMarkTable)) {
    const p = parseMarkdown(input.text)
    if (p.blocks.length > 0) markdown = p
  }
  const grid = !refs && input.text && !structured && !markdown && !isMarkGridText(input.text) ? gridCandidate(input.text) : undefined
  const link = !refs && !structured ? (clipboardLinkCandidate({ text: input.text, html: input.html, uriList: input.uriList }) ?? undefined) : undefined
  return {
    refs,
    structured,
    ...(link ? { link } : {}),
    markdown,
    grid,
    inline: !link && !refs && !!input.text && markdownInlineSignal(input.text),
  }
}
