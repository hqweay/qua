/**
 * **Markdown 文本 → mdast**：解析前端只做这一件事。
 *
 * 为什么用 markdown-it 而不是手写扫描：手写正则会把 `snake_case_name` 吃成斜体、
 * 把粗体里的嵌套丢掉——「支持的也会写坏」比「支持得少」更糟。markdown-it 在
 * CommonMark 652 条例句上与规范输出逐字一致（只差标签间空白）。
 *
 * 为什么中间表示是 mdast：书写器与映射表共用同一份节点词汇，一个构造才能
 * 一行写两个方向。markdown-it 的 token 树与 mdast 一一对应，适配是机械映射。
 *
 * ⚠️ **映射表只认这里产出的节点子集**（`MdBlock` / `MdInline`）：新增一种 token
 * 而不在适配器里处理，会当场抛错，而不是从树里静默消失。
 */
import MarkdownIt, { type Token } from 'markdown-it'
import { tex } from '@mdit/plugin-tex'
import { fenceOfLine } from './fence.ts'
import { normalizeOrderedMarkerChars } from './input-rule.ts'
import { taskMarkerOf } from './task-marker.ts'
import { SourcePositions } from './source-position.ts'
import type { SourceSegment } from './source-map.ts'
import { installPositionedParsing, shiftTokenSpans } from './token-spans.ts'
import type {
  Blockquote,
  Break,
  Code,
  Delete,
  Emphasis,
  Heading,
  Html,
  Image,
  InlineCode,
  Link,
  List,
  ListItem,
  Paragraph,
  Strong,
  Table,
  TableCell,
  TableRow,
  Text,
  ThematicBreak,
} from 'mdast'

/** 行内数学式：`$...$`（源是内容，渲染是投影） */
export interface MathInline { type: 'math'; value: string }
/** 块级数学：`$$...$$` */
export interface MathBlock { type: 'mathBlock'; value: string }
/**
 * 行内高亮：`==…==`（CommonMark 之外的通行扩展记号，许多大纲笔记工具都认）。
 * 模型里的落点是 `bg:'yellow'`（旧 `highlight` 退役成背景色轴上的一个槽），
 * 所以它是**记号**而不是新节点语义：解析这一层只保留「这截字被包过」。
 */
export interface Highlight { type: 'mark'; children: DecodedInline[] }
/** 行内节点子集（适配器可能产出的全部） */
export type MdInline = Text | Emphasis | Strong | Delete | InlineCode | Link | Image | Html | Break
/** 块级节点子集（适配器可能产出的全部） */
export type MdBlock = Heading | Paragraph | List | Blockquote | ThematicBreak | Code | Html | Table
/** 解析器实际产出的超集：mdast 子集 ＋ 数学节点（mdast 本身不认识数学）＋ 高亮 */
export type DecodedInline = MdInline | MathInline | Highlight
export type DecodedBlock = MdBlock | MathBlock
export interface MdRoot {
  type: 'root'
  children: DecodedBlock[]
}

const MD = new MarkdownIt({ html: true, linkify: false, typographer: false })
/** `$…$` / `$$…$$`：只做**分词**，渲染归 `view/math.ts` 的端口；这里不产 HTML。 */
MD.use(tex, { delimiters: 'dollars', render: (content) => content })

/**
 * `==高亮==`：CommonMark 没有这条行内记号，markdown-it 也没有内建。
 *
 * 为什么自己写一条规则而不是加依赖：记号只有一对定界符，规则不到 20 行；而「谁能进
 * 解析器」正是这个模块的边界（新增一种构造要在这里显式处理，缺了会当场抛错）。
 * 位置选在 `emphasis` 之前、`backticks` 之后：行内代码里的 `==` 已被反引号规则吃掉。
 * 内容为空或跨行 ⇒ 不是高亮，交回普通文本。
 */
MD.inline.ruler.before('emphasis', 'mark', (state, silent) => {
  const start = state.pos
  const src = state.src
  if (src.charCodeAt(start) !== 0x3d || src.charCodeAt(start + 1) !== 0x3d) return false
  let end = start + 2
  while (end + 1 < state.posMax && !src.startsWith('==', end)) {
    end += src[end] === '\\' ? 2 : 1
  }
  if (end + 1 >= state.posMax) return false
  const inner = src.slice(start + 2, end)
  if (inner.trim() === '' || inner.includes('\n')) return false
  if (!silent) {
    const token = state.push('mark', 'mark', 0)
    token.content = inner
    token.children = []
    state.md.inline.parse(inner, state.md, state.env, token.children)
    shiftTokenSpans(token.children, start + 2)
  }
  state.pos = end + 2
  return true
})

/**
 * 脚注定义 `[^x]: …` 在 CommonMark 里是**链接引用定义**，会被解析器整行吃掉。
 * 我们还没建模脚注，按「先当文字保留」处理：在 reference 规则之前把这一行截成段落，
 * 让内容进得来、出得去。引用式链接（`[x]: url`）仍走原规则。
 */
MD.block.ruler.before('reference', 'footnote_literal', (state, startLine, _endLine, silent) => {
  const start = state.bMarks[startLine]! + state.tShift[startLine]!
  const line = state.src.slice(start, state.eMarks[startLine]!)
  if (!/^\[\^[^\]]+\]:/.test(line)) return false
  if (silent) return true
  state.line = startLine + 1
  const open = state.push('paragraph_open', 'p', 1)
  open.map = [startLine, state.line]
  const inline = state.push('inline', '', 0)
  inline.content = line
  inline.map = [startLine, state.line]
  inline.children = []
  state.push('paragraph_close', 'p', -1)
  return true
})

installPositionedParsing(MD)

/** 无节点的分组标记：mdast 的表没有 thead／tbody，第一行就是表头 */
const GROUP_TOKENS: Readonly<Record<string, true>> = {
  thead_open: true,
  thead_close: true,
  tbody_open: true,
  tbody_close: true,
}

/** 解析结果与「下一个还没读的 token 下标」 */
interface Read<T> {
  nodes: T[]
  next: number
}

const attr = (token: Token, name: string): string | null => {
  const v = token.attrGet(name)
  return v === null || v === undefined ? null : String(v)
}

/**
 * **行末空格保真（opt-in）**：默认就是规范行为——markdown-it 按 CommonMark 吃掉行末
 * 空格（1 个随软换行消失、2+ 个成为硬换行记号、段尾/EOF 丢弃）。只有字面输入面
 * （自动化模板：作者打什么就插入什么）显式开启时，才把「非空白字符之后、行末或
 * EOF 之前」的空格逐个换成源文里没有的私有区字符过解析、再还原。哨兵字符从不由
 * 解析器产生，所以还原不会误伤用户内容；纯空白行不编码（仍是段落分隔符）；
 * 行末制表符不在保真范围（段尾制表可被解析器丢弃）。
 */
function pickSentinel(source: string): string | null {
  for (let cp = 0xe000; cp <= 0xf8ff; cp++) {
    const ch = String.fromCodePoint(cp)
    if (!source.includes(ch)) return ch
  }
  return null
}

function restoreSentinel(node: unknown, sentinel: string): void {
  if (Array.isArray(node)) {
    for (const item of node) restoreSentinel(item, sentinel)
    return
  }
  if (node === null || typeof node !== 'object') return
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'string') {
      if (value.includes(sentinel)) (node as Record<string, unknown>)[key] = value.split(sentinel).join(' ')
    } else {
      restoreSentinel(value, sentinel)
    }
  }
}

/** 纯符号行（setext 下划线／主题分隔）：行末空格是记号语法的一部分，编码会破坏识别，整行不动 */
const PUNCT_LINE = /^\s{0,3}(?:([-*_])(?:\s*\1){2,}|=+|-+)\s*$/

function encodeTrailingSpaces(src: string, sentinel: string): string {
  return src
    .split('\n')
    .map((line) => {
      if (PUNCT_LINE.test(line)) return line
      return line.replace(/([^\s])( +)$/, (_m, ch: string, spaces: string) => ch + sentinel.repeat(spaces.length))
    })
    .join('\n')
}

/**
 * **行首全角有序标记归一**：markdown-it 只认半角 `1.`／`1)`，全角写法的编号列表
 * （从全角输入法、Word、网页复制来的最常见形态）整段会落成普通段落。
 * 只归一行首内容位置的标记（缩进 ≤3＋可带引文前缀），归一后交给既有 ol 路径——
 * 模型里永远只有一种 ol 形状。围栏内是代码不是标记，逐行跳过；缩进超过 3 的行
 * 可能是缩进代码块，同样不动。段落中间行若不是列表（起始数 ≠1 不打断段落，
 * 与半角同语义），至多是字形半角化，不改变结构。
 */
const OL_LINE = /^([ \t]{0,3}(?:>[ \t]?)*)([0-9０-９]+)([.)）．、。])([ \t\u3000]|$|(?=.))/

function normalizeOrderedMarkerLines(src: string, insertAt?: number[]): string {
  let fence: { ch: string; min: number } | null = null
  const out: string[] = []
  let outPos = 0
  for (const line of src.split('\n')) {
    const bare = line.replace(/^[ \t]{0,3}(?:>[ \t]?)*/, '')
    const fl = fenceOfLine(bare)
    let next = line
    if (fence) {
      if (fl && fl.mark[0] === fence.ch && fl.mark.length >= fence.min && !fl.lang) fence = null
    } else if (fl) {
      fence = { ch: fl.mark[0]!, min: fl.min }
    } else {
      next = line.replace(OL_LINE, (m, prefix: string, digits: string, delim: string, sep: string, offset: number, whole: string) => {
        if (digits.length > 9) return m
        // 标记后的边界（判据就这一处）：空白／行末恒成立；无分隔时，只有「点号后跟数字」
        // 是小数（３．５）的形状，其余一律成立——中文编号本就不带空格（１．甲），
        // 空格要求是西文习惯，不该强加到中文文本上。小数形状原样不动（字形也保真）。
        const marker = normalizeOrderedMarkerChars(digits + delim)
        if (sep !== '') return prefix + marker + (sep === '\u3000' ? ' ' : sep)
        const nextChar = whole[offset + m.length]
        if (nextChar !== undefined && marker.endsWith('.') && /[0-9０-９]/.test(nextChar)) return m
        // 无分隔成立时补一个空格再交给解析器：markdown-it 的列表规则要求标记后有空白
        insertAt?.push(outPos + offset + prefix.length + marker.length)
        return prefix + marker + ' '
      })
    }
    out.push(next)
    outPos += next.length + 1
  }
  return out.join('\n')
}

export interface DecodeMarkdownOptions {
  /** 字面保真：行末空格原样进树（仅模板等字面输入面开启；默认关＝规范行为） */
  preserveTrailingSpaces?: boolean
}

/** 带源文区间的解析结果：`sourceOf(node)` 返回该节点文本的源文分段映射。 */
export interface DecodedSource {
  root: MdRoot
  sourceOf(node: object): readonly SourceSegment[] | undefined
  sourceLength: number
}

function countLess(sorted: readonly number[], value: number): number {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (sorted[mid]! < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function normalizeNewlinesMapped(source: string): { text: string; removedAt: number[] } {
  let out = ''
  const removedAt: number[] = []
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    if (ch !== '\r') {
      out += ch
      continue
    }
    if (source[i + 1] === '\n') {
      removedAt.push(out.length)
      out += '\n'
      i++
    } else {
      out += '\n'
    }
  }
  return { text: out, removedAt }
}

interface PreparedInput {
  sentinel: string | null
  guarded: string
  toRaw: (guardedOffset: number) => number
}

function prepareInput(source: string, opts?: DecodeMarkdownOptions): PreparedInput {
  const normalized = normalizeNewlinesMapped(source)
  const sentinel = opts?.preserveTrailingSpaces === true ? pickSentinel(normalized.text) : null
  const insertAt: number[] = []
  const marked = normalizeOrderedMarkerLines(normalized.text, insertAt)
  const guarded = sentinel === null ? marked : encodeTrailingSpaces(marked, sentinel)
  const toRaw = (p: number): number => {
    const norm = p - countLess(insertAt, p)
    return norm + countLess(normalized.removedAt, norm)
  }
  return { sentinel, guarded, toRaw }
}

/** 一组 token（已经过 markdown-it）→ 封闭的 mdast 子集 */
export function decodeMarkdown(source: string, opts?: DecodeMarkdownOptions): MdRoot {
  const prepared = prepareInput(source, opts)
  const tokens = MD.parse(prepared.guarded, {})
  const { nodes } = readBlocks(tokens, 0, prepared.sentinel ?? '')
  const root: MdRoot = { type: 'root', children: nodes }
  if (prepared.sentinel !== null) restoreSentinel(root, prepared.sentinel)
  return root
}

/**
 * 带源文区间的解析（阅读面用）：除 mdast 外给出每个文本节点的「渲染 → 源文」
 * 分段映射。`text_literal` 是定位模式下不被 `text_join` 并掉的转义/实体 token。
 */
export function decodeMarkdownWithSource(source: string, opts?: DecodeMarkdownOptions): DecodedSource {
  const prepared = prepareInput(source, opts)
  const positions = new SourcePositions(prepared.guarded, prepared.toRaw)
  const tokens = MD.parse(prepared.guarded, { mdPositions: true })
  const { nodes } = readBlocks(tokens, 0, prepared.sentinel ?? '', positions)
  const root: MdRoot = { type: 'root', children: nodes }
  if (prepared.sentinel !== null) restoreSentinel(root, prepared.sentinel)
  return { root, sourceOf: (node) => positions.get(node), sourceLength: source.length }
}

/**
 * 读到容器自己的闭合 token 为止（闭合 token 不消费，由调用方跳过）。
 * 层级由 token 的 `nesting` 表达，递归结构就是它的形状：不需要类型断言去猜
 * 「这个栈顶的 children 装的是什么」。
 */
function readBlocks(
  tokens: Token[],
  start: number,
  sentinel: string,
  positions?: SourcePositions,
): Read<DecodedBlock> {
  let i = start
  const nodes: DecodedBlock[] = []
  while (i < tokens.length) {
    const token = tokens[i]!
    if (token.nesting === -1) break
    if (GROUP_TOKENS[token.type]) {
      i++
      continue
    }
    const read = readBlock(tokens, i, sentinel, positions)
    nodes.push(read.node)
    i = read.next
  }
  return { nodes, next: i }
}

function inlineChildrenOf(
  inline: Token | undefined,
  positions?: SourcePositions,
): { nodes: DecodedInline[]; sources: Map<Token, readonly SourceSegment[]> | undefined } {
  if (inline?.type !== 'inline') return { nodes: [], sources: undefined }
  const sources = positions ? positions.inlineSources(inline) : undefined
  return { nodes: readInline(inline.children ?? [], 0, sources, positions).nodes, sources }
}

function readBlock(
  tokens: Token[],
  i: number,
  sentinel: string,
  positions?: SourcePositions,
): { node: DecodedBlock; next: number } {
  const token = tokens[i]!
  switch (token.type) {
    case 'heading_open': {
      const depth = Number(token.tag.slice(1))
      const inline = tokens[i + 1]
      const children = inlineChildrenOf(inline, positions).nodes as Paragraph['children']
      if (sentinel) {
        // 关闭式标题的行末空格被编码成哨兵，markdown-it 认不出闭合井号序列、把它留在正文尾。
        // 只处理尾部文本节点：哨兵换回空格后按 ATX 规则剥掉闭合序列（无闭合时原样保留行末空格）
        const last = children[children.length - 1]
        if (last?.type === 'text') {
          last.value = last.value.split(sentinel).join(' ').replace(/[ \t]+#+[ \t]*$/, '')
        }
      }
      const node: Heading = {
        type: 'heading',
        depth: headingDepth(depth),
        children,
      }
      return { node, next: i + 3 }
    }
    case 'paragraph_open': {
      const inline = tokens[i + 1]
      const node: Paragraph = {
        type: 'paragraph',
        children: inlineChildrenOf(inline, positions).nodes as Paragraph['children'],
      }
      return { node, next: i + 3 }
    }
    case 'bullet_list_open':
    case 'ordered_list_open':
      return readList(tokens, i, sentinel, positions)
    case 'blockquote_open': {
      const inner = readBlocks(tokens, i + 1, sentinel, positions)
      const node: Blockquote = { type: 'blockquote', children: inner.nodes as Blockquote['children'] }
      return { node, next: inner.next + 1 }
    }
    case 'table_open': {
      const table = readTable(tokens, i, positions)
      return { node: table.node, next: table.next }
    }
    case 'math_block':
      return { node: { type: 'mathBlock', value: token.content.trim() }, next: i + 1 }
    case 'fence': {
      // info string 的第一段是语言；后面的参数（`ruby startline=3`）不是模型里的一格。
      // 行末空格在解析前被编码成了哨兵：先换回空格再切分，否则语言名会带上哨兵尾巴
      const info = sentinel ? token.info.split(sentinel).join(' ') : token.info
      const lang = info.trim().split(/\s+/)[0] ?? ''
      const node: Code = { type: 'code', lang: lang === '' ? null : lang, value: token.content.replace(/\n$/, '') }
      if (positions) positions.set(node, positions.blockTextSegments(token, node.value))
      return { node, next: i + 1 }
    }
    case 'code_block': {
      const node: Code = { type: 'code', lang: null, value: token.content.replace(/\n$/, '') }
      if (positions) positions.set(node, positions.blockTextSegments(token, node.value))
      return { node, next: i + 1 }
    }
    case 'hr':
      return { node: { type: 'thematicBreak' }, next: i + 1 }
    case 'html_block': {
      const node: Html = { type: 'html', value: token.content.replace(/\n$/, '') }
      if (positions) positions.set(node, positions.blockTextSegments(token, node.value))
      return { node, next: i + 1 }
    }
    default:
      throw new Error(`unhandled markdown token: ${token.type}`)
  }
}

function headingDepth(n: number): Heading['depth'] {
  if (n === 1 || n === 2 || n === 3 || n === 4 || n === 5 || n === 6) return n
  return 1
}

function readList(
  tokens: Token[],
  start: number,
  sentinel: string,
  positions?: SourcePositions,
): { node: List; next: number } {
  const open = tokens[start]!
  const ordered = open.type === 'ordered_list_open'
  const close = ordered ? 'ordered_list_close' : 'bullet_list_close'
  const children: ListItem[] = []
  let i = start + 1
  while (i < tokens.length && tokens[i]!.type !== close) {
    const token = tokens[i]!
    if (token.type === 'list_item_open') {
      const inner = readBlocks(tokens, i + 1, sentinel, positions)
      // 转义或加粗的 [x] 解码后与任务长得一样，只有首段的原文能声明任务。
      const first = tokens[i + 1]?.type === 'paragraph_open' ? tokens[i + 2] : undefined
      const task = first?.type === 'inline' ? taskMarkerOf(first.content) : null
      children.push({
        type: 'listItem', spread: false, children: inner.nodes as ListItem['children'],
        ...(task ? { checked: task.checked } : {}),
      })
      i = inner.next + 1
      continue
    }
    i++
  }
  const node: List = { type: 'list', ordered, spread: false, children }
  if (ordered) {
    const raw = attr(open, 'start')
    const n = raw === null ? 1 : Number(raw)
    if (Number.isInteger(n) && n !== 1) node.start = n
  }
  return { node, next: i + 1 }
}

function readTable(
  tokens: Token[],
  start: number,
  positions?: SourcePositions,
): { node: Table; next: number } {
  const rows: TableRow[] = []
  const tableLine = tokens[start]?.map?.[0] ?? -1
  let rowIndex = 0
  let i = start + 1
  while (i < tokens.length && tokens[i]!.type !== 'table_close') {
    const token = tokens[i]!
    if (GROUP_TOKENS[token.type]) {
      i++
      continue
    }
    if (token.type === 'tr_open') {
      const cells: TableCell[] = []
      const rowCursor = { pos: 0 }
      const lineIndex = tableLine < 0 ? -1 : rowIndex === 0 ? tableLine : tableLine + 1 + rowIndex
      i++
      while (i < tokens.length && tokens[i]!.type !== 'tr_close') {
        const cellToken = tokens[i]!
        if (cellToken.type === 'th_open' || cellToken.type === 'td_open') {
          const inline = tokens[i + 1]
          const sources =
            positions && inline && lineIndex >= 0 ? positions.cellSources(inline, lineIndex, rowCursor) : undefined
          cells.push({
            type: 'tableCell',
            children: (inline?.type === 'inline'
              ? readInline(inline.children ?? [], 0, sources, positions).nodes
              : []) as Paragraph['children'],
          })
          i += 3
          continue
        }
        i++
      }
      rows.push({ type: 'tableRow', children: cells })
      rowIndex++
      i++
      continue
    }
    i++
  }
  const node: Table = { type: 'table', children: rows }
  return { node, next: i + 1 }
}

/** 读到闭合 token 为止（闭合 token 不消费） */
function readInline(
  tokens: Token[],
  start: number,
  sources?: Map<Token, readonly SourceSegment[]>,
  positions?: SourcePositions,
): Read<DecodedInline> {
  let i = start
  const nodes: DecodedInline[] = []
  const assign = (node: object, token: Token): void => {
    if (!positions || !sources) return
    const segments = sources.get(token)
    if (segments) positions.set(node, segments)
  }
  while (i < tokens.length) {
    const token = tokens[i]!
    if (token.nesting === -1) break
    switch (token.type) {
      case 'text':
      case 'text_literal': {
        const node: Text = { type: 'text', value: token.content }
        assign(node, token)
        nodes.push(node)
        i++
        continue
      }
      case 'softbreak': {
        const node: Text = { type: 'text', value: '\n' }
        assign(node, token)
        nodes.push(node)
        i++
        continue
      }
      case 'hardbreak':
        nodes.push({ type: 'break' })
        i++
        continue
      case 'code_inline': {
        const node: InlineCode = { type: 'inlineCode', value: token.content.replace(/\n/g, ' ') }
        assign(node, token)
        nodes.push(node)
        i++
        continue
      }
      case 'image':
        nodes.push({ type: 'image', url: attr(token, 'src') ?? '', title: attr(token, 'title'), alt: token.content })
        i++
        continue
      case 'math_inline':
        nodes.push({ type: 'math', value: token.content })
        i++
        continue
      case 'mark': {
        // 规则把 `==…==` 的内侧直接解析成子树（同 image 的形态），这里只接住它
        const inner = readInline(token.children ?? [], 0, sources, positions)
        nodes.push({ type: 'mark', children: inner.nodes })
        i++
        continue
      }
      case 'html_inline': {
        const node: Html = { type: 'html', value: token.content }
        assign(node, token)
        nodes.push(node)
        i++
        continue
      }
      case 'em_open':
      case 'strong_open':
      case 's_open': {
        const inner = readInline(tokens, i + 1, sources, positions)
        const children = inner.nodes as Emphasis['children']
        if (token.type === 'em_open') nodes.push({ type: 'emphasis', children })
        else if (token.type === 'strong_open') nodes.push({ type: 'strong', children })
        else nodes.push({ type: 'delete', children })
        i = inner.next + 1
        continue
      }
      case 'link_open': {
        const inner = readInline(tokens, i + 1, sources, positions)
        const node: Link = {
          type: 'link',
          url: attr(token, 'href') ?? '',
          title: attr(token, 'title'),
          children: inner.nodes as Link['children'],
        }
        nodes.push(node)
        i = inner.next + 1
        continue
      }
      default:
        throw new Error(`unhandled markdown inline token: ${token.type}`)
    }
  }
  return { nodes, next: i }
}
