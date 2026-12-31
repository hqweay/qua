/**
 * 粘贴路由：一份候选表，两个执行面（光标态 paste 事件、块选区态命令）共用。
 * 优先级（执行器按此顺序尝试）：引用味 ＞ 结构化 HTML ＞ 强信号 Markdown ＞ 行内记号 ＞ 字面。
 * 显式命令以 `force` 参与同一张表，不另走一套判据。
 */
import { looksLikeCode, markdownInlineSignal, parseMarkdown, pasteDocumentSignal, type ParsedBlock } from '../../core/index.ts'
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
  /** 缩进从纯文本推断。文字选区收拢后若剩正文，仍要按原文逐行替换。 */
  outline?: { blocks: ParsedBlock[]; unsupported: string[] }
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

/** 单段悬挂缩进也可能只是折行。至少两处父子关系、同一种步长，才能把行首空白当作结构。 */
function outlineCandidate(text: string): PasteCandidates['outline'] {
  const roots: ParsedBlock[] = []
  const levels = [roots]
  let unit = ''
  let parents = 0
  for (const line of text.replace(/\r?\n$/, '').split(/\r\n?|\n/)) {
    const value = line.trimStart()
    const prefix = line.slice(0, line.length - value.length)
    if (!value || value.includes('\t') || looksLikeCode(value) || /[，。！？；、]|[,.!?;]\s*$/.test(value)) return
    if (prefix && !unit) unit = prefix.startsWith('\t') ? '\t' : '  '
    const depth = prefix ? prefix.length / unit.length : 0
    if (!Number.isInteger(depth) || prefix !== unit.repeat(depth)) return
    const siblings = levels[depth]
    if (!siblings) return
    if (depth && !siblings.length) parents++
    const block: ParsedBlock = { inline: [{ t: 'text', v: value }], children: [] }
    siblings.push(block)
    levels.length = depth + 1
    levels.push(block.children)
  }
  return parents >= 2 ? { blocks: roots, unsupported: [] } : undefined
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
  const signal = refs ? null : pasteDocumentSignal(input.text)
  if (!refs && (signal === 'markdown' || wholeMarkTable)) {
    const p = parseMarkdown(input.text)
    if (p.blocks.length > 0) markdown = p
  }
  const outline = signal === 'indent' && !structured && !markdown ? outlineCandidate(input.text) : undefined
  const grid = !refs && input.text && !structured && !markdown && !outline && !isMarkGridText(input.text) ? gridCandidate(input.text) : undefined
  const link = !refs && !structured ? (clipboardLinkCandidate({ text: input.text, html: input.html, uriList: input.uriList }) ?? undefined) : undefined
  return {
    refs,
    structured,
    ...(link ? { link } : {}),
    markdown,
    outline,
    grid,
    inline: !link && !refs && signal !== 'indent' && !!input.text && markdownInlineSignal(input.text),
  }
}
