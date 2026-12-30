/**
 * Clipboard HTML → the same block description Markdown paste consumes.
 *
 * Only self-declaring structure triggers conversion: lists, headings, quotes,
 * preformatted blocks and dividers. Paragraphs and line breaks are flattened,
 * so copying ordinary rich text still lands as plain text.
 */
import type { ParsedBlock, ParsedInline } from '../../core/markdown/parse.ts'
import { tableBlockOf } from '../../core/markdown/grid.ts'
import { checkExternalUrl } from '../../core/relations/link.ts'
import type { Marks } from '../../core/model/runs.ts'

export interface HtmlPasteParse {
  blocks: ParsedBlock[]
  unsupported: string[]
}

type HtmlChild = HtmlNode | string

interface HtmlNode {
  tag: string
  attrs: Record<string, string>
  kids: HtmlChild[]
}

interface Section {
  block: ParsedBlock
  level: number
}

const VOID_TAGS: Record<string, true> = {
  area: true, base: true, br: true, col: true, embed: true, hr: true, img: true, input: true,
  link: true, meta: true, param: true, source: true, track: true, wbr: true,
}
const STRUCTURE_TAGS: Record<string, true> = {
  ul: true, ol: true, blockquote: true, pre: true, hr: true, table: true,
  h1: true, h2: true, h3: true, h4: true, h5: true, h6: true,
}
const HEADING = /^h([1-6])$/
const LIST = /^(ul|ol)$/
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', copy: '©', reg: '®', trade: '™',
}
const MARK_KEYS: Array<keyof Marks> = ['bold', 'italic', 'underline', 'strike', 'code', 'ink', 'bg']

const text = (v: string, marks?: Marks): ParsedInline =>
  marks === undefined ? { t: 'text', v } : { t: 'text', v, marks }

const hasMarks = (marks?: Marks): boolean =>
  marks !== undefined && MARK_KEYS.some((k) => Boolean(marks[k]))

function decodeEntities(src: string): string {
  return src.replace(/&(#x[0-9a-f]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);?/gi, (whole, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole
    const n = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
    return Number.isFinite(n) ? String.fromCodePoint(n) : whole
  })
}

function findTagEnd(src: string, from: number): number {
  let quote = ''
  for (let i = from; i < src.length; i++) {
    const ch = src[i]!
    if (quote !== '') {
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '>') return i
  }
  return -1
}

function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  for (const m of src.matchAll(re)) {
    const name = m[1]!.toLowerCase()
    out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '')
  }
  return out
}

/** A deliberately small HTML reader: enough for clipboard markup, not a general DOM. */
function parseNodes(html: string): HtmlChild[] {
  const root: HtmlChild[] = []
  const stack: HtmlNode[] = []
  const addText = (value: string) => {
    if (value === '') return
    const target = stack[stack.length - 1]?.kids ?? root
    const last = target[target.length - 1]
    if (typeof last === 'string') target[target.length - 1] = last + value
    else target.push(value)
  }
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt < 0) { addText(decodeEntities(html.slice(i))); break }
    if (lt > i) addText(decodeEntities(html.slice(i, lt)))
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      i = end < 0 ? html.length : end + 3
      continue
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = html.indexOf('>', lt + 2)
      i = end < 0 ? html.length : end + 1
      continue
    }
    const gt = findTagEnd(html, lt + 1)
    if (gt < 0) { addText(decodeEntities(html.slice(lt))); break }
    const raw = html.slice(lt + 1, gt).trim()
    i = gt + 1
    if (raw === '') continue
    const name = /^\/?\s*([A-Za-z][A-Za-z0-9:-]*)/.exec(raw)
    if (!name) continue
    const tag = name[1]!.toLowerCase()
    if (raw.startsWith('/')) {
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k]!.tag === tag) { stack.length = k; break }
      }
      continue
    }
    if (tag === 'script' || tag === 'style') {
      const close = html.toLowerCase().indexOf(`</${tag}`, i)
      if (close < 0) break
      const end = html.indexOf('>', close)
      i = end < 0 ? html.length : end + 1
      continue
    }
    const node: HtmlNode = {
      tag,
      attrs: parseAttrs(raw.slice(name[0].length).replace(/\/$/, '')),
      kids: [],
    }
    const parent = stack[stack.length - 1]
    if (parent) parent.kids.push(node)
    else root.push(node)
    if (!raw.endsWith('/') && VOID_TAGS[tag] !== true) stack.push(node)
  }
  return root
}

function hasStructure(nodes: readonly HtmlChild[]): boolean {
  for (const node of nodes) {
    if (typeof node === 'string') continue
    if (STRUCTURE_TAGS[node.tag] === true) return true
    if (hasStructure(node.kids)) return true
  }
  return false
}


function textOfNodes(nodes: readonly HtmlChild[], pre = false): string {
  let out = ''
  for (const node of nodes) {
    if (typeof node === 'string') out += node
    else if (node.tag === 'br') out += pre ? '\n' : ' '
    else if (node.tag === 'script' || node.tag === 'style') continue
    else out += textOfNodes(node.kids, pre)
  }
  return out
}

function pushInline(out: ParsedInline[], v: string, marks?: Marks): void {
  if (v === '') return
  const last = out[out.length - 1]
  if (last?.t === 'text' && MARK_KEYS.every((k) => last.marks?.[k] === marks?.[k])) {
    last.v += v
    return
  }
  out.push(hasMarks(marks) ? text(v, marks) : text(v))
}

function inlineOfNodes(
  nodes: readonly HtmlChild[],
  marks: Marks = {},
  out: ParsedInline[] = [],
  note?: (kind: string) => void,
): ParsedInline[] {
  for (const node of nodes) {
    if (typeof node === 'string') { pushInline(out, node, hasMarks(marks) ? marks : undefined); continue }
    if (node.tag === 'br') { pushInline(out, ' ', hasMarks(marks) ? marks : undefined); continue }
    if (node.tag === 'script' || node.tag === 'style') continue
    if (node.tag === 'a') {
      const url = node.attrs.href ?? ''
      if (checkExternalUrl(url).ok) out.push({ t: 'link', url, v: textOfNodes(node.kids) })
      else inlineOfNodes(node.kids, marks, out, note)
      continue
    }
    if (node.tag === 'img') {
      note?.('image')
      const alt = node.attrs.alt
      if (alt) pushInline(out, ` ${alt}`, hasMarks(marks) ? marks : undefined)
      continue
    }
    if (node.tag === 'table') {
      note?.('table')
      const value = textOfNodes(node.kids).trim()
      if (value) pushInline(out, ` ${value}`, hasMarks(marks) ? marks : undefined)
      continue
    }
    const next: Marks =
      node.tag === 'strong' || node.tag === 'b' ? { ...marks, bold: true } :
      node.tag === 'em' || node.tag === 'i' ? { ...marks, italic: true } :
      node.tag === 'del' || node.tag === 's' || node.tag === 'strike' ? { ...marks, strike: true } :
      node.tag === 'code' ? { ...marks, code: true } : marks
    inlineOfNodes(node.kids, next, out, note)
  }
  return out
}

const CELL_BLOCK_TAGS: Record<string, true> = {
  p: true, div: true, li: true, blockquote: true,
  h1: true, h2: true, h3: true, h4: true, h5: true, h6: true,
}

/** 一格的各行行内内容：`<br>` 与块级标签是行界，第一行是格正文，其余落成格的子块 */
function cellLines(nodes: readonly HtmlChild[], note?: (kind: string) => void): ParsedInline[][] {
  const lines: ParsedInline[][] = []
  let cur: ParsedInline[] = []
  /** `<br>` 是显式行界（空行也算一行）；块标签边界只在已有内容时落行（`</p><p>` 不造空行） */
  const flush = (): void => {
    lines.push(cur)
    cur = []
  }
  const flushBlock = (): void => {
    if (cur.length > 0) flush()
  }
  const walk = (list: readonly HtmlChild[]): void => {
    for (const node of list) {
      if (typeof node === 'string') {
        pushInline(cur, node)
        continue
      }
      if (node.tag === 'br') {
        flush()
        continue
      }
      if (node.tag === 'script' || node.tag === 'style') continue
      if (node.tag === 'table') {
        note?.('table')
        const value = textOfNodes(node.kids).trim()
        if (value) pushInline(cur, ` ${value}`)
        continue
      }
      if (node.tag === 'img') {
        note?.('image')
        const alt = node.attrs.alt
        if (alt) pushInline(cur, ` ${alt}`)
        continue
      }
      if (node.tag === 'ul' || node.tag === 'ol') {
        flushBlock()
        for (const kid of node.kids) {
          if (typeof kid !== 'string' && kid.tag === 'li') {
            flushBlock()
            walk(kid.kids)
            flushBlock()
          } else {
            walk([kid])
          }
        }
        continue
      }
      if (CELL_BLOCK_TAGS[node.tag] === true) {
        flushBlock()
        walk(node.kids)
        flushBlock()
        continue
      }
      inlineOfNodes([node], {}, cur, note)
    }
  }
  walk(nodes)
  if (cur.length > 0 || lines.length === 0) flush()
  while (lines.length > 1 && lines[lines.length - 1]!.length === 0) lines.pop()
  return lines
}

function cellBlockOf(cell: HtmlNode, note?: (kind: string) => void): ParsedBlock {
  const lines = cellLines(cell.kids, note)
  return {
    inline: lines[0] ?? [],
    children: lines.slice(1).map((inline) => ({ inline, children: [] })),
  }
}

const spanOf = (raw: string | undefined): number => {
  const n = Number.parseInt(raw ?? '', 10)
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 100) : 1
}

/** `<table>` → 规范网格：合并格左上留内容、其余留空位并计数（位置对齐是硬要求，不展开会错行） */
function tableRowsOf(node: HtmlNode, note?: (kind: string) => void): ParsedBlock[][] {
  const trs: HtmlNode[] = []
  const collect = (list: readonly HtmlChild[]): void => {
    for (const n of list) {
      if (typeof n === 'string') continue
      if (n.tag === 'tr') trs.push(n)
      else if (n.tag === 'thead' || n.tag === 'tbody' || n.tag === 'tfoot' || n.tag === 'div' || n.tag === 'span') collect(n.kids)
    }
  }
  collect(node.kids)
  const empty = (): ParsedBlock => ({ inline: [], children: [] })
  const carry = new Map<number, number>()
  let merged = false
  const rows = trs.map((tr) => {
    const cells: ParsedBlock[] = []
    const fresh: Array<[number, number]> = []
    let col = 0
    for (const td of tr.kids) {
      if (typeof td === 'string' || (td.tag !== 'td' && td.tag !== 'th')) continue
      while ((carry.get(col) ?? 0) > 0) {
        cells.push(empty())
        col++
      }
      const colspan = spanOf(td.attrs.colspan)
      const rowspan = spanOf(td.attrs.rowspan)
      if (colspan > 1 || rowspan > 1) merged = true
      cells.push(cellBlockOf(td, note))
      if (rowspan > 1) for (let k = 0; k < colspan; k++) fresh.push([col + k, rowspan - 1])
      for (let k = 1; k < colspan; k++) cells.push(empty())
      col += colspan
    }
    while ((carry.get(col) ?? 0) > 0) {
      cells.push(empty())
      col++
    }
    for (const [c, left] of [...carry]) {
      if (left <= 1) carry.delete(c)
      else carry.set(c, left - 1)
    }
    for (const [c, left] of fresh) carry.set(c, left)
    return cells
  })
  if (merged) note?.('table-merged')
  return rows
}

function listBlocks(node: HtmlNode, note: (kind: string) => void): ParsedBlock[] {
  const out: ParsedBlock[] = []
  const items = node.kids.filter((c): c is HtmlNode => typeof c !== 'string' && c.tag === 'li')
  items.forEach((item, index) => {
    const inline: ParsedInline[] = node.tag === 'ol' ? [text(`${index + 1}. `)] : []
    const children: ParsedBlock[] = []
    let afterStructure = false
    let segment: ParsedInline[] = []
    const flushSegment = () => {
      if (segment.length === 0) return
      if (afterStructure) children.push({ inline: segment, children: [] })
      else inline.push(...segment)
      segment = []
    }
    for (const child of item.kids) {
      if (typeof child === 'string') pushInline(segment, child)
      // 表格嵌在行内位置没有容器落点：沿既有口径压成行内文本（顶层表格在 convert 里成容器）
      else if (STRUCTURE_TAGS[child.tag] !== true || child.tag === 'table') inlineOfNodes([child], {}, segment, note)
      else {
        flushSegment()
        afterStructure = true
        if (LIST.test(child.tag)) children.push(...listBlocks(child, note))
        else convert([child], children, [], note)
      }
    }
    const block: ParsedBlock = { inline, children: [] }
    flushSegment()
    block.children = children
    out.push(block)
  })
  return out
}

function convert(
  nodes: readonly HtmlChild[],
  blocks: ParsedBlock[],
  sections: Section[],
  note: (kind: string) => void,
): void {
  const attach = (block: ParsedBlock) => {
    const top = sections[sections.length - 1]
    if (top) top.block.children.push(block)
    else blocks.push(block)
  }
  for (const node of nodes) {
    if (typeof node === 'string') {
      const v = node.trim()
      if (v !== '') attach({ inline: [text(v)], children: [] })
      continue
    }
    const tag = node.tag
    if (tag === 'script' || tag === 'style') continue
    const heading = HEADING.exec(tag)
    if (heading) {
      const level = Number(heading[1])
      while (sections.length > 0 && sections[sections.length - 1]!.level >= level) sections.pop()
      const block: ParsedBlock = { inline: inlineOfNodes(node.kids, {}, [], note), children: [] }
      attach(block)
      sections.push({ block, level })
      continue
    }
    if (LIST.test(tag)) {
      for (const block of listBlocks(node, note)) attach(block)
      continue
    }
    if (tag === 'blockquote') {
      const inlineNodes = node.kids.filter((c) => typeof c === 'string' || STRUCTURE_TAGS[c.tag] !== true)
      const block: ParsedBlock = {
        kind: 'quote',
        inline: inlineOfNodes(inlineNodes, {}, [], note),
        children: [],
      }
      attach(block)
      const nested = node.kids.filter((c): c is HtmlNode => typeof c !== 'string' && STRUCTURE_TAGS[c.tag] === true)
      const quoteChildren = block.children
      convert(nested, quoteChildren, [], note)
      continue
    }
    if (tag === 'pre') {
      const codeKid = node.kids.find((c): c is HtmlNode => typeof c !== 'string' && c.tag === 'code')
      const cls = node.attrs.class ?? codeKid?.attrs.class ?? ''
      const lang = /language-([\w+#.-]+)/.exec(cls)?.[1] ?? /lang-([\w+#.-]+)/.exec(cls)?.[1]
      const block: ParsedBlock = {
        kind: 'fence',
        inline: [],
        code: textOfNodes(node.kids, true),
        ...(lang ? { lang } : {}),
        children: [],
      }
      attach(block)
      continue
    }
    if (tag === 'hr') {
      attach({ inline: [], kind: 'divider', children: [] })
      continue
    }
    if (tag === 'table') {
      const { block, truncated } = tableBlockOf(tableRowsOf(node, note))
      if (truncated > 0) note?.('table-truncated')
      attach(block)
      continue
    }
    if (hasStructure(node.kids)) {
      convert(node.kids, blocks, sections, note)
      continue
    }
    const inline = inlineOfNodes(node.kids, {}, [], note)
    if (inline.length > 0) attach({ inline, children: [] })
  }
}

/** 浏览器经 CF_HTML 读回的头部（Version/StartHTML/…）不是页面内容，只取片段或头部之后的部分。 */
function htmlFragmentOf(html: string): string {
  const start = html.indexOf('<!--StartFragment-->')
  if (start >= 0) {
    const end = html.indexOf('<!--EndFragment-->', start)
    if (end > start) return html.slice(start + '<!--StartFragment-->'.length, end)
  }
  if (/^\s*(?:Version|StartHTML):/.test(html)) {
    const first = html.search(/<[a-z!/]/i)
    if (first > 0) return html.slice(first)
  }
  return html
}

/**
 * Returns null when the clipboard HTML carries no self-declared block structure.
 * Callers then keep the existing plain-text path instead of guessing intent.
 */
export function parseStructuredHtml(html: string): HtmlPasteParse | null {
  const fragment = htmlFragmentOf(html)
  if (!/<[a-z]/i.test(fragment)) return null
  const nodes = parseNodes(fragment)
  if (!hasStructure(nodes)) return null
  const blocks: ParsedBlock[] = []
  const unsupported: string[] = []
  const note = (kind: string) => {
    if (!unsupported.includes(kind)) unsupported.push(kind)
  }
  convert(nodes, blocks, [], note)
  if (blocks.length === 0) return null
  return { blocks, unsupported }
}

export interface HtmlSingleAnchor {
  url: string
  text: string
}

/**
 * 剪贴板 HTML 只承载一枚外链（含空壳 html/body/meta 包装）时取出它：
 * 浏览器复制链接的导出形态；带其它正文或结构时返回 null，仍走既有路由。
 */
export function parseSingleAnchorHtml(html: string): HtmlSingleAnchor | null {
  const fragment = htmlFragmentOf(html)
  if (!/<a[\s>]/i.test(fragment)) return null
  const nodes = parseNodes(fragment)
  const anchors: HtmlNode[] = []
  let other = false
  const walk = (list: readonly HtmlChild[]): void => {
    for (const node of list) {
      if (typeof node === 'string') {
        if (node.trim() !== '') other = true
        continue
      }
      const tag = node.tag
      if (tag === 'head' || tag === 'meta' || tag === 'title' || tag === 'link' || tag === 'style' || tag === 'script') continue
      if (tag === 'html' || tag === 'body' || tag === 'div' || tag === 'p' || tag === 'span') {
        walk(node.kids)
        continue
      }
      if (tag === 'a') {
        anchors.push(node)
        continue
      }
      other = true
    }
  }
  walk(nodes)
  if (other || anchors.length !== 1) return null
  const anchor = anchors[0]!
  const chk = checkExternalUrl(anchor.attrs.href ?? '')
  if (!chk.ok) return null
  return { url: chk.url, text: textOfNodes(anchor.kids).trim() }
}
