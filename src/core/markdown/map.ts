/**
 * **一张映射表**：mdast 节点 ⇄ Qua 形状。进出两个方向挨着写，一行一个构造。
 *
 * 为什么只有一张表：粘贴、结构化 HTML、文件导入、复制导出、发布都走同一份
 * 「Markdown 构造 → 形状」判断。抄到第二处就会漂——而漂的那一刻不报错，
 * 只在某一条路径上悄悄丢东西。
 *
 * 读方向产出 `ParsedBlock`（构造侧 `build.ts` 的唯一输入）；写方向产出 mdast
 * （`encode.ts` 用规范书写器成文本）。`_style` 是这里唯一的行样式来源：
 * 读时由构造（标题／段落／列表）决定，写时决定这一行用哪种容器。
 */
import type { BlockContent, Blockquote, Code, DefinitionContent, Heading, Link, List, ListItem, Paragraph, PhrasingContent, Table, TableCell, TableRow } from 'mdast'
import type { Block, BlockStyle } from '../model/model.ts'
import {
  assetSourceOf,
  LANG_PROP,
  blockTypeOf,
  codeTextOf,
  hasList,
  isAutomationBlock,
  isDeleted,
  isPropDefBlock,
  isQueryBlock,
  mathBodyOf,
  remoteUrlOf,
  docModeOf,
  prop,
  startOf,
  styleOf,
} from '../model/model.ts'
import { ASSET_TYPE, CODE_TYPE, DIVIDER_TYPE, MATH_TYPE, isMathBlock, isQuoteContainer } from '../model/types.ts'
import { blockLabel, resolveRef, type FindBlock } from '../relations/ref.ts'
import { checkExternalUrl } from '../relations/link.ts'
import { refRunKind } from '../model/ref-flavor.ts'
import { displayTextOf, primaryAliasOf } from '../identity/alias.ts'
import { isJournal, journalDateLabel } from '../identity/journal.ts'
import { canonicalEmbedRef, embedRefOf } from '../views/embed.ts'
import { activeView } from '../views/view.ts'
import { tableBlockOf } from './grid.ts'
import { ASSET_SCHEME, isAssetHash } from '../infra/assets.ts'
import { buildBlockLink } from '../identity/block-link.ts'
import { checklistCheckedOf, isChecklistBlock } from '../props/props.ts'
import { taskMarkerOf } from './task-marker.ts'
import { CARD_ARROW, isBlankContent, isMarkable, type Content, type Marks, type Run } from '../model/runs.ts'
import type { DecodedBlock, DecodedInline, MdBlock, MdInline, MdRoot } from './decode.ts'
import type { MarkdownParse, ParsedBlock, ParsedInline } from './parsed.ts'

const CJK = /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/

/** decode 只产出封闭子集；mdast 的类型把子节点写成宽联合，这里一次收窄 */
function asMdInline(nodes: readonly PhrasingContent[]): DecodedInline[] {
  return nodes as MdInline[]
}

function asMdBlock(nodes: readonly (BlockContent | DefinitionContent)[]): MdBlock[] {
  return nodes as MdBlock[]
}

const textNode = (v: string, marks?: Marks): ParsedInline => (marks ? { t: 'text', v, marks } : { t: 'text', v })

/** marks 按固定键序重建（深比较与深相等都靠它；与 `runs.ts` 的 `MARK_KINDS` 同序） */
function withMarks(base: Marks | undefined, add: Marks): Marks {
  const out: Marks = {}
  const merged = { ...(base ?? {}), ...add }
  for (const key of ['bold', 'italic', 'underline', 'strike', 'code'] as const) {
    if (merged[key]) out[key] = true
  }
  if (merged.ink !== undefined) out.ink = merged.ink
  if (merged.bg !== undefined) out.bg = merged.bg
  return out
}

function sameMarks(a: Marks | undefined, b: Marks | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.code === b.code &&
    a.ink === b.ink &&
    a.bg === b.bg
  )
}

const REF_TOKEN = /\(\(([0-9a-fA-F]{16,64})\)\)/g

/** 正文里的 `((id))` 是 Qua 的引用记号：与构造侧同一条判据（代码段里不解析） */
function pushTextWithRefs(out: ParsedInline[], v: string, marks: Marks | undefined): void {
  if (v === '') return
  if (marks?.code) {
    pushText(out, v, marks)
    return
  }
  let at = 0
  for (const match of v.matchAll(REF_TOKEN)) {
    const index = match.index ?? 0
    if (index > at) pushText(out, v.slice(at, index), marks)
    out.push({ t: 'ref', id: match[1]! })
    at = index + match[0].length
  }
  if (at < v.length) pushText(out, v.slice(at), marks)
}

function pushText(out: ParsedInline[], v: string, marks: Marks | undefined): void {
  if (v === '') return
  const last = out[out.length - 1]
  if (last?.t === 'text' && sameMarks(last.marks, marks)) {
    last.v += v
    return
  }
  out.push(textNode(v, marks))
}

/* ======================================================================== */
/* 读方向：mdast → ParsedBlock                                              */
/* ======================================================================== */

type InlineAtom =
  | { k: 'text'; v: string; marks?: Marks }
  | { k: 'break' }
  | { k: 'link'; url: string; text: string; title?: string; marks?: Marks }
  | { k: 'literal'; v: string; marks?: Marks }
  | { k: 'math'; tex: string }
  | { k: 'asset'; asset: string; label?: string }

/** `qua-asset://<64 位 hash>` → hash；Qua 导出器写出的资产图片地址只认这一种形状。 */
function assetHashOfImageUrl(url: string): string | null {
  const prefix = `${ASSET_SCHEME}://`
  if (!url.startsWith(prefix)) return null
  const hash = url.slice(prefix.length)
  return isAssetHash(hash) ? hash : null
}

interface InlineState {
  atoms: InlineAtom[]
  unsupported: string[]
  underline: boolean
}

function note(list: string[], kind: string): void {
  if (!list.includes(kind)) list.push(kind)
}

interface FlattenFrame {
  nodes: readonly DecodedInline[]
  marks: Marks | undefined
  i: number
}

function flattenInline(nodes: readonly DecodedInline[], marks: Marks | undefined, state: InlineState): void {
  const stack: FlattenFrame[] = [{ nodes, marks, i: 0 }]
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!
    if (frame.i >= frame.nodes.length) {
      stack.pop()
      continue
    }
    const node = frame.nodes[frame.i++]!
    const marksFor = (): Marks | undefined => (state.underline ? withMarks(frame.marks, { underline: true }) : frame.marks)
    switch (node.type) {
      case 'text': {
        // mdast 把软换行写成文本里的 `\n`；映射层把它们还原成「换行并格」的边界
        const lines = node.value.split('\n')
        lines.forEach((line, i) => {
          if (i > 0) state.atoms.push({ k: 'break' })
          if (line !== '') {
            const marks = marksFor()
            state.atoms.push({ k: 'text', v: line, ...(marks ? { marks } : {}) })
          }
        })
        break
      }
      case 'break':
        note(state.unsupported, 'hardbreak')
        state.atoms.push({ k: 'break' })
        break
      case 'math':
        state.atoms.push({ k: 'math', tex: node.value })
        break
      case 'emphasis':
        stack.push({ nodes: asMdInline(node.children), marks: withMarks(frame.marks, { italic: true }), i: 0 })
        break
      case 'strong':
        stack.push({ nodes: asMdInline(node.children), marks: withMarks(frame.marks, { bold: true }), i: 0 })
        break
      case 'delete':
        stack.push({ nodes: asMdInline(node.children), marks: withMarks(frame.marks, { strike: true }), i: 0 })
        break
      case 'mark':
        // 高亮落到背景色轴上的黄槽（与编辑器 ⌘E、种子 DSL 的 `==` 同一份语义）
        stack.push({ nodes: node.children, marks: withMarks(marksFor(), { bg: 'yellow' }), i: 0 })
        break
      case 'inlineCode':
        state.atoms.push({ k: 'text', v: node.value, marks: withMarks(marksFor(), { code: true }) })
        break
      case 'link': {
        const text = inlineTextOf(asMdInline(node.children))
        if (checkExternalUrl(node.url).ok) {
          const marks = marksFor()
          const title = node.title ? { title: node.title } : {}
          state.atoms.push({ k: 'link', url: node.url, text, ...title, ...(marks ? { marks } : {}) })
        } else {
          // 非 http(s) 不造原子：Markdown 里的相对链接在 Qua 里没有落点，原样留原文
          const title = node.title ? ` "${node.title}"` : ''
          const marks = marksFor()
          state.atoms.push({ k: 'literal', v: `[${text}](${node.url}${title})`, ...(marks ? { marks } : {}) })
          note(state.unsupported, 'link')
        }
        break
      }
      case 'image': {
        const hash = assetHashOfImageUrl(node.url)
        if (hash !== null) {
          state.atoms.push({ k: 'asset', asset: hash, ...(node.alt ? { label: node.alt } : {}) })
          break
        }
        const marks = marksFor()
        state.atoms.push({ k: 'literal', v: `![${node.alt ?? ''}](${node.url})`, ...(marks ? { marks } : {}) })
        note(state.unsupported, 'image')
        break
      }
      case 'html': {
        const tag = node.value.trim().toLowerCase()
        if (tag === '<u>') {
          state.underline = true
          break
        }
        if (tag === '</u>') {
          state.underline = false
          break
        }
        const marks = marksFor()
        state.atoms.push({ k: 'literal', v: node.value, ...(marks ? { marks } : {}) })
        note(state.unsupported, 'html')
        break
      }
      default: {
        const unhandled: never = node
        void unhandled
      }
    }
  }
}

/** 行内节点的纯文本（链接文字、表头、HTML 降级用） */
function inlineTextOf(nodes: readonly DecodedInline[]): string {
  let out = ''
  const stack: DecodedInline[] = [...nodes].reverse()
  while (stack.length > 0) {
    const node = stack.pop()!
    switch (node.type) {
      case 'text':
      case 'inlineCode':
        out += node.value.replace(/\n/g, ' ')
        break
      case 'break':
        out += ' '
        break
      case 'emphasis':
      case 'strong':
      case 'delete':
      case 'link':
        stack.push(...asMdInline(node.children).slice().reverse())
        break
      case 'mark':
        stack.push(...[...node.children].reverse())
        break
      case 'image':
        out += node.alt ?? ''
        break
      case 'math':
        out += `$${node.value}$`
        break
      case 'html':
        break
      default: {
        const unhandled: never = node
        void unhandled
      }
    }
  }
  return out
}

function atomsToInline(state: InlineState): ParsedInline[] {
  const out: ParsedInline[] = []
  let pendingBreak = false
  for (const atom of state.atoms) {
    if (atom.k === 'break') {
      pendingBreak = true
      continue
    }
    if (atom.k === 'math') {
      if (pendingBreak) {
        pushText(out, joinBreak(out, '$'), undefined)
        pendingBreak = false
      }
      out.push({ t: 'math', tex: atom.tex })
      continue
    }
    if (atom.k === 'asset') {
      pendingBreak = false
      out.push({ t: 'asset', asset: atom.asset, ...(atom.label ? { label: atom.label } : {}) })
      continue
    }
    const marks = atom.marks
    if (atom.k === 'link') {
      if (pendingBreak) pushText(out, joinBreak(out, atom.text), undefined)
      pendingBreak = false
      out.push({
        t: 'link',
        url: atom.url,
        v: atom.text,
        ...(atom.title ? { title: atom.title } : {}),
        ...(marks ? { marks } : {}),
      })
      continue
    }
    const value = pendingBreak ? joinBreak(out, atom.v) + atom.v : atom.v
    pendingBreak = false
    pushTextWithRefs(out, value, marks)
  }
  return out
}

/** 换行并格：西文补空格，CJK 不补（Markdown 的软换行只是排版，不是空格）；
 *  上一行本就以空格结尾（行末空格已保真进块）时不另补——那空格就是作者写的分隔 */
function joinBreak(out: ParsedInline[], next: string): string {
  const last = out[out.length - 1]
  const prevChar = last?.t === 'text' ? last.v.slice(-1) : ''
  const nextChar = next.slice(0, 1)
  if (prevChar === '' || nextChar === '') return ''
  if (prevChar === ' ' || prevChar === '\t') return ''
  return CJK.test(prevChar) || CJK.test(nextChar) ? '' : ' '
}

function inlineOf(nodes: readonly DecodedInline[], unsupported: string[]): ParsedInline[] {
  const state: InlineState = { atoms: [], unsupported, underline: false }
  flattenInline(nodes, undefined, state)
  return atomsToInline(state)
}

/** 一个 mdast 块 → 一个或多个 Qua 描述块（列表一项一块、表／HTML 一行一块） */
function blockNodesOf(node: DecodedBlock, unsupported: string[]): ParsedBlock[] {
  switch (node.type) {
    case 'heading': {
      const b: ParsedBlock = { inline: inlineOf(asMdInline(node.children), unsupported), style: 'h', children: [] }
      return [b]
    }
    case 'paragraph': {
      const p: ParsedBlock = { inline: inlineOf(asMdInline(node.children), unsupported), style: 'p', children: [] }
      const text = inlineTextOf(asMdInline(node.children))
      if (/^\[\^/.test(text.trim())) note(unsupported, 'footnote')
      return [p]
    }
    case 'list':
      return listBlocksOf(node, unsupported)
    case 'blockquote':
      // 引文的子块＝Markdown 的块（不是源文行）：一个段落一块，样式随块走。
      // 不为「抬头」造第二种形状——否则段落在引文里会退化成默认项目符号（`> - 一句`）。
      return [{ inline: [], kind: 'quote', children: sectionBlocks(asMdBlock(node.children), unsupported) }]
    case 'thematicBreak':
      return [{ inline: [], kind: 'divider', children: [] }]
    case 'mathBlock':
      return [{ inline: [], kind: 'math', math: node.value, children: [] }]
    case 'code':
      return [
        {
          inline: [],
          kind: 'fence',
          code: node.value,
          ...(node.lang ? { lang: node.lang } : {}),
          children: [],
        },
      ]
    case 'html': {
      note(unsupported, 'html')
      return node.value
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => ({ inline: [textNode(line)], style: 'p' as const, children: [] }))
    }
    case 'table': {
      // 格是块：表头落成容器子块、格落成表头孩子的孩子（大纲表格形状，三味共用 grid.ts）。
      // 行内形状（粗体/链接/引用）原样带走——此前压成纯文本行是这份映射唯一的格式丢失点。
      const rows = node.children.map((row: TableRow) =>
        row.children.map((cell) => ({ inline: inlineOf(asMdInline(cell.children), unsupported), children: [] })),
      )
      const { block, truncated } = tableBlockOf(rows)
      if (truncated > 0) note(unsupported, 'table-truncated')
      return [block]
    }
    default: {
      const unhandled: never = node
      void unhandled
      return []
    }
  }
}

function listBlocksOf(list: List, unsupported: string[]): ParsedBlock[] {
  const out: ParsedBlock[] = []
  list.children.forEach((item, index) => {
    const b = listItemBlockOf(item, list.ordered ? 'ol' : 'ul', unsupported)
    const start = list.ordered ? list.start ?? undefined : undefined
    if (start !== undefined && start !== 1 && index === 0) b.start = start
    out.push(b)
  })
  return out
}

function listItemBlockOf(item: ListItem, style: BlockStyle, unsupported: string[]): ParsedBlock {
  const first = item.children[0]
  let inline: ParsedInline[] = []
  const children: ParsedBlock[] = []
  let checklist: boolean | undefined
  if (first?.type === 'paragraph') {
    inline = inlineOf(asMdInline(first.children), unsupported)
    const task = stripTaskMarker(inline)
    if (task) {
      inline = task.inline
      checklist = task.checked
    }
    children.push(...sectionBlocks(asMdBlock(item.children.slice(1)), unsupported))
  } else {
    children.push(...sectionBlocks(asMdBlock(item.children), unsupported))
  }
  return { inline, style, ...(checklist !== undefined ? { checklist } : {}), children }
}

/** 去掉行首 GFM 任务记号 `[ ] `／`[x] `；只认第一段纯文本开头。 */
function stripTaskMarker(inline: readonly ParsedInline[]): { checked: boolean; inline: ParsedInline[] } | null {
  const first = inline[0]
  if (!first || first.t !== 'text') return null
  const marker = taskMarkerOf(first.v)
  if (!marker) return null
  const rest = first.v.slice(marker.length)
  const next = inline.slice()
  if (rest === '') next.shift()
  else next[0] = { ...first, v: rest }
  return { checked: marker.checked, inline: next }
}

/** 格内全文（块连同子块逐行拍平）：只服务表格出口 `<br>` 拼接，不作正文投影 */
function cellLinesOf(b: Block, ctx: WriteCtx): MdInline[][] {
  const lines: MdInline[][] = [inlineToMdast(b.content, ctx)]
  for (const kid of liveChildren(b, ctx)) lines.push(...cellLinesOf(kid, ctx))
  return lines
}

/** 标题分节：后续块挂到最近的更深标题下（Markdown 的节模型） */
function sectionBlocks(nodes: readonly DecodedBlock[], unsupported: string[]): ParsedBlock[] {
  const roots: ParsedBlock[] = []
  const stack: Array<{ depth: number; block: ParsedBlock }> = []
  const attach = (b: ParsedBlock): void => {
    const top = stack[stack.length - 1]
    if (top) top.block.children.push(b)
    else roots.push(b)
  }
  for (const node of nodes) {
    if (node.type === 'heading') {
      while (stack.length > 0 && stack[stack.length - 1]!.depth >= node.depth) stack.pop()
      const b: ParsedBlock = { inline: inlineOf(asMdInline(node.children), unsupported), style: 'h', children: [] }
      attach(b)
      stack.push({ depth: node.depth, block: b })
      continue
    }
    for (const b of blockNodesOf(node, unsupported)) attach(b)
  }
  return roots
}

/** mdast → 解析描述树（粘贴／导入的唯一入口） */
export function blocksOfMdast(root: MdRoot): MarkdownParse {
  const unsupported: string[] = []
  return { blocks: sectionBlocks(root.children, unsupported), unsupported }
}

/* ======================================================================== */
/* 写方向：Block → mdast                                                    */
/* ======================================================================== */

export type MarkdownTextMode = 'literal' | 'raw'

export interface WriteOptions {
  pagePaths?: ReadonlyMap<string, string>
  assetPath?: (hash: string) => { url: string; image: boolean }
  find?: FindBlock
  logicalLibraryId?: string
  /** 输出不带根自己的标题行（发布：标题进 frontmatter）；普通内容根连同它自己那一行一起省，只留子块 */
  omitRootTitle?: boolean
  /** 文本 run 的出口方式：literal 保字面（默认转义）；raw 把正文当 Markdown 源（不转义） */
  textMode?: MarkdownTextMode
  /** 松排（文档投影）：列表项与块之间空一行 */
  spread: boolean
  /** 这一层标题的派生级（1 起；页面导出时内容从 2 起） */
  level: number
  /** 统一读取投影给出的子块集合；缺省退回块自己的 children（兼容直接调 writer 的测试） */
  childrenOf?: (blockId: string) => readonly Block[] | undefined
}

type WriteCtx = WriteOptions

const liveChildren = (b: Block, ctx: WriteCtx): readonly Block[] =>
  ctx.childrenOf?.(b.id) ?? b.children.filter((c) => !isDeleted(c))

function titleOf(b: Block, find?: FindBlock): string {
  const name = displayTextOf(b).trim()
  return name !== '' ? name : blockLabel(b, find)
}

function paragraphOf(children: MdInline[]): Paragraph {
  return { type: 'paragraph', children }
}

function linkNode(name: string, url: string): Link {
  return { type: 'link', url, title: null, children: [{ type: 'text', value: name }] }
}

function blockUrl(id: string, ctx: WriteCtx): string {
  return ctx.pagePaths?.get(id) ?? (ctx.logicalLibraryId ? buildBlockLink(ctx.logicalLibraryId, id) : `qua://block/${id}`)
}

function blockHref(b: Block, ctx: WriteCtx): Link {
  return linkNode(titleOf(b, ctx.find), blockUrl(b.id, ctx))
}

/** 格式包层（wrapMarksOf 按外层→内层顺序给出；code 是叶子） */
type WrapMark = 'highlight' | 'underline' | 'strike' | 'italic' | 'bold'

function wrapMarksOf(r: Run): readonly WrapMark[] {
  if (!isMarkable(r)) return []
  const m = r.marks
  if (!m) return []
  const out: WrapMark[] = []
  if (m.bg === 'yellow') out.push('highlight')
  if (m.underline) out.push('underline')
  if (m.strike) out.push('strike')
  if (m.italic) out.push('italic')
  if (m.bold) out.push('bold')
  return out
}

const EDGE_LEAD = /^[ \t\r\n]+/
const EDGE_TRAIL = /[ \t\r\n]+$/

function assetNode(hash: string, alt: string, ctx: WriteCtx): MdInline {
  const file = ctx.assetPath?.(hash)
  if (file && !file.image) return { type: 'link', url: file.url, title: null, children: [{ type: 'text', value: alt || file.url }] }
  return { type: 'image', url: file?.url ?? `qua-asset://${hash}`, alt, title: null }
}

function runLeaf(r: Run, ctx: WriteCtx): MdInline {
  if (r.t === 'text') {
    // 块的内容是一行：外部写进来的换行按空格压平（书写器会在换行两侧把空白编码成 &#x20;）
    const line = r.v.replace(/\r\n?|\n/g, ' ')
    return r.marks?.code ? { type: 'inlineCode', value: line } : { type: 'text', value: line }
  }
  if (r.t === 'ref') {
    const view = ctx.find ? resolveRef(ctx.find, r, 1) : null
    const name = view?.label ?? r.anchor ?? r.label ?? ''
    const withFlavor = refRunKind(r) === 'tag' ? `#${name}` : name
    const path = r.to && ctx.pagePaths?.get(r.to)
    return path ? linkNode(withFlavor, path) : { type: 'text', value: withFlavor }
  }
  if (r.t === 'link') {
    const text = r.v.trim() === '' ? r.url : r.v
    return { type: 'link', url: r.url, title: r.title ?? null, children: [{ type: 'text', value: text }] }
  }
  if (r.t === 'asset') return assetNode(r.asset, r.label ?? '', ctx)
  if (r.t === 'math') {
    // Markdown 的数学节点是**带定界符的源**：这里先按 text 原样带走，不发明
    // 一种 mdast 不认识的节点。导入端要把它读回 MathRun 时，判据在 decode/map 那一步。
    return { type: 'text', value: r.display === true ? `$$${r.tex}$$` : `$${r.tex}$` }
  }
  if (r.t === 'card') return { type: 'text', value: ` ${CARD_ARROW[r.dir]} ` }
  const unhandled: never = r
  void unhandled
  return { type: 'text', value: '' }
}

/** 去掉节点列最左的 ASCII 空白并返回它；只在首节点是文本时动手。 */
function stripLeading(nodes: MdInline[]): string {
  const first = nodes[0]
  if (first?.type !== 'text') return ''
  const m = EDGE_LEAD.exec(first.value)?.[0] ?? ''
  if (m === '') return ''
  const v = first.value.slice(m.length)
  if (v === '') nodes.shift()
  else nodes[0] = { ...first, value: v }
  return m
}

/** 去掉节点列最右的 ASCII 空白并返回它（与 `stripLeading` 对称）。 */
function stripTrailing(nodes: MdInline[]): string {
  const last = nodes[nodes.length - 1]
  if (last?.type !== 'text') return ''
  const m = EDGE_TRAIL.exec(last.value)?.[0] ?? ''
  if (m === '') return ''
  const v = last.value.slice(0, last.value.length - m.length)
  if (v === '') nodes.pop()
  else nodes[nodes.length - 1] = { ...last, value: v }
  return m
}

/**
 * 把包层内边界的 ASCII 空白移到包层外：强调记号紧贴空白时 CommonMark 的 flanking
 * 规则会让记号失效，规范书写器为此会连带把邻字编码成 `&#x20;`／`&#x78;` 等实体。
 * 内容全是空白时包层直接消失，只留空白文本。
 */
function wrapMarkSpan(kind: WrapMark, inner: MdInline[]): MdInline[] {
  const body = inner.slice()
  const lead = stripLeading(body)
  const tail = stripTrailing(body)
  const out: MdInline[] = []
  if (lead !== '') out.push({ type: 'text', value: lead })
  if (body.length > 0) {
    if (kind === 'highlight') out.push({ type: 'html', value: '==' }, ...body, { type: 'html', value: '==' })
    else if (kind === 'underline') out.push({ type: 'html', value: '<u>' }, ...body, { type: 'html', value: '</u>' })
    else if (kind === 'strike') out.push({ type: 'delete', children: body })
    else if (kind === 'italic') out.push({ type: 'emphasis', children: body })
    else out.push({ type: 'strong', children: body })
  }
  if (tail !== '') out.push({ type: 'text', value: tail })
  return out
}

/**
 * 行内 run → mdast：**一段连续持有同一记号的 run 合成一层包层**，不再逐 run 各包一次。
 *
 * 逐 run 包层会把 `**a *b* c**` 拆成三段强包层，记号边界贴空白时规范书写器只能
 * 编码字符引用来保 AST；合并成一层后包层内是完整文本（空格留在强调内部是合法的），
 * 出口就不需要 `&#x20;`。每层并列时取连续覆盖最长的记号作外层（并列沿用
 * underline＞strike＞italic＞bold 的旧顺序）。
 */
function buildRuns(runs: readonly Run[], consumed: ReadonlySet<WrapMark>, ctx: WriteCtx): MdInline[] {
  const out: MdInline[] = []
  let i = 0
  while (i < runs.length) {
    const available = wrapMarksOf(runs[i]!).filter((m) => !consumed.has(m))
    if (available.length === 0) {
      out.push(runLeaf(runs[i]!, ctx))
      i++
      continue
    }
    let pick = available[0]!
    let span = 1
    for (const m of available) {
      let j = i
      while (j < runs.length && wrapMarksOf(runs[j]!).includes(m)) j++
      if (j - i > span) {
        pick = m
        span = j - i
      }
    }
    const next = new Set(consumed)
    next.add(pick)
    out.push(...wrapMarkSpan(pick, buildRuns(runs.slice(i, i + span), next, ctx)))
    i += span
  }
  return out
}

/** 行尾收口：裁掉行首尾 ASCII 空白（与默认读入口径一致），相邻纯文本合并。 */
function finishLine(nodes: MdInline[]): MdInline[] {
  const out = nodes.slice()
  stripLeading(out)
  stripTrailing(out)
  const merged: MdInline[] = []
  for (const n of out) {
    const prev = merged[merged.length - 1]
    if (n.type === 'text' && prev?.type === 'text') merged[merged.length - 1] = { ...prev, value: prev.value + n.value }
    else merged.push(n)
  }
  return merged
}

/**
 * 行内内容 → mdast（出口规范形）。
 *
 * 规范书写器要保 AST 往返，行边空白、强调记号边界空白它只能编码成 `&#x20;` 等字符
 * 引用；块是一行，出口要的是可读的规范形，不是保真墨迹（代价：放弃行边空白的
 * 字面保真；需要字面保真的面走自己的开关，如模板的 `preserveTrailingSpaces`）。
 *   1. 视觉空块（只有空白/零宽字，且无行内代码）→ 无行内；
 *   2. 格式包层按连续记号合并，边界空白移到包层外；
 *   3. 行首尾 ASCII 空白裁掉；
 *   4. 行内代码是可见原子（反引号自带定界），里面的空白原样保留。
 */
export function inlineToMdast(content: Content, ctx: WriteCtx): MdInline[] {
  const hasCode = content.some((r) => r.t === 'text' && r.marks?.code === true)
  if (!hasCode && isBlankContent(content)) return []
  return finishLine(buildRuns(content, new Set(), ctx))
}

function existingLinkTarget(b: Block, ctx: WriteCtx): string | undefined {
  const ref = embedRefOf(b)
  if (!ref) return undefined
  return ctx.find ? canonicalEmbedRef(ref, ctx.find).block : ref.block
}

function isSpecialBlock(b: Block, ctx: WriteCtx): boolean {
  const type = blockTypeOf(b)
  return (
    type === DIVIDER_TYPE ||
    type === CODE_TYPE ||
    type === ASSET_TYPE ||
    type === MATH_TYPE ||
    isQuoteContainer(b) ||
    hasList(b, 'page') ||
    hasList(b, 'tag') ||
    isJournal(b) ||
    isQueryBlock(b) ||
    isAutomationBlock(b) ||
    isPropDefBlock(b) ||
    existingLinkTarget(b, ctx) !== undefined
  )
}

function itemWithChildren(children: Array<Paragraph | Code>, kids: MdBlock[], ctx: WriteCtx): List {
  const item: ListItem = {
    type: 'listItem',
    spread: ctx.spread,
    children: kids.length > 0 ? [...children, ...kids] : children,
  }
  return { type: 'list', ordered: false, spread: ctx.spread, children: [item] }
}

function specialNodes(b: Block, ctx: WriteCtx): MdBlock[] | null {
  const type = blockTypeOf(b)
  if (type === DIVIDER_TYPE) {
    /**
     * **说明是这一行的话，Markdown 的 hr 却没有文字槽** ⇒ 线照写，说明另起一行正文
     * （字不丢；回读成「线 ＋ 段落」两块，形状变了）。与分割线子块「按同级续写」
     * 同一条取舍：宁可丢形状，不生成回读时变成另一棵树、也不静默丢字。
     */
    const kids = blockNodes(liveChildren(b, ctx), ctx)
    const caption = inlineToMdast(b.content, ctx)
    return caption.length === 0
      ? [{ type: 'thematicBreak' }, ...kids]
      : [{ type: 'thematicBreak' }, paragraphOf(caption), ...kids]
  }
  if (type === CODE_TYPE) {
    const title = inlineToMdast(b.content, ctx)
    const code: Code = { type: 'code', lang: langOf(b), value: codeTextOf(b) }
    const kids = blockNodes(liveChildren(b, ctx), ctx)
    if (title.length === 0 && kids.length === 0) return [code]
    return [itemWithChildren([...(title.length > 0 ? [paragraphOf(title)] : []), code], kids, ctx)]
  }
  if (type === ASSET_TYPE) {
    const remote = remoteUrlOf(b)
    const caption = inlineToMdast(b.content, ctx)
    if (remote !== '') {
      // 远程媒体写成一条普通链接：别处打得开；读回来也只是链接，不替用户变成播放器
      const text = plainInlineText(caption)
      const line: MdInline[] = [
        { type: 'link', url: remote, title: null, children: [{ type: 'text', value: text === '' ? remote : text }] },
      ]
      const kids = blockNodes(liveChildren(b, ctx), ctx)
      return kids.length === 0 ? [paragraphOf(line)] : [itemWithChildren([paragraphOf(line)], kids, ctx)]
    }
    const source = assetSourceOf(b)
    // 外部挂接的文件留在原处，导出只带说明或文件名，避免把本机路径写进分享包。
    const file: MdInline = source?.kind === 'external'
      ? { type: 'text', value: plainInlineText(caption) || source.ref.path.split('/').at(-1) || '' }
      : assetNode(source?.hash ?? '', plainInlineText(caption), ctx)
    return [itemWithChildren([paragraphOf([file])], blockNodes(liveChildren(b, ctx), ctx), ctx)]
  }
  if (isMathBlock(b)) {
    /**
     * Markdown 没有 mdast 数学节点：身体用**带定界符的源**表达，decode 的 `$…$$`
     * 规则能读回。标题沿用代码块的「列表项＋身体」约定；标题是显示层，不是第二份源。
     * 空标题/空身体都不补空段落（空块不制造内容）。
     */
    const body = mathBodyOf(b).trim()
    const parts: Paragraph[] = []
    const title = inlineToMdast(b.content, ctx)
    if (title.length > 0) parts.push(paragraphOf(title))
    if (body !== '') parts.push(paragraphOf([{ type: 'text', value: `$$${body}$$` }]))
    const kids = blockNodes(liveChildren(b, ctx), ctx)
    if (parts.length === 0) return kids.length > 0 ? [itemWithChildren([], kids, ctx)] : [paragraphOf([])]
    if (kids.length === 0 && parts.length === 1) return parts
    return [itemWithChildren(parts, kids, ctx)]
  }
  if (isQuoteContainer(b)) {
    const head = inlineToMdast(b.content, ctx)
    const children: MdBlock[] = []
    if (head.length > 0) children.push(paragraphOf(head))
    children.push(...blockNodes(liveChildren(b, ctx), ctx))
    // 空引文也要留形状（`>` 往返回来仍是引文），不能因为没内容就静默丢掉
    const quote: Blockquote = { type: 'blockquote', children }
    return [quote]
  }
  const target = existingLinkTarget(b, ctx)
  if (target !== undefined) {
    const source = ctx.find ? ctx.find(target) : undefined
    const name = source ? titleOf(source, ctx.find) : titleOf(b, ctx.find)
    const href = blockUrl(target, ctx)
    return [itemWithChildren([paragraphOf([linkNode(name, href)])], blockNodes(liveChildren(b, ctx), ctx), ctx)]
  }
  if (isQueryBlock(b) || isAutomationBlock(b) || isPropDefBlock(b)) {
    return [itemWithChildren([paragraphOf([blockHref(b, ctx)])], blockNodes(liveChildren(b, ctx), ctx), ctx)]
  }
  if (hasList(b, 'tag')) {
    return [itemWithChildren([paragraphOf([{ type: 'text', value: `#${titleOf(b, ctx.find)}` }])], blockNodes(liveChildren(b, ctx), ctx), ctx)]
  }
  if (isJournal(b)) {
    const date = journalDateLabel(prop<string>(b, '_date') ?? '')
    return [itemWithChildren([paragraphOf([{ type: 'text', value: date }])], blockNodes(liveChildren(b, ctx), ctx), ctx)]
  }
  if (hasList(b, 'page')) {
    return [itemWithChildren([paragraphOf([blockHref(b, ctx)])], blockNodes(liveChildren(b, ctx), ctx), ctx)]
  }
  return null
}

/** 行内的「纯文本」投影只服务图片说明等需要字符串的出口；不是正文投影 */
function plainInlineText(nodes: MdInline[]): string {
  let out = ''
  const stack: DecodedInline[] = [...nodes].reverse()
  while (stack.length > 0) {
    const node = stack.pop()!
    switch (node.type) {
      case 'text':
      case 'inlineCode':
        out += node.value
        break
      case 'emphasis':
      case 'strong':
      case 'delete':
      case 'link':
        stack.push(...asMdInline(node.children).slice().reverse())
        break
      case 'mark':
        stack.push(...[...node.children].reverse())
        break
      default:
        break
    }
  }
  return out
}

function langOf(b: Block): string | null {
  const raw = (prop<string>(b, LANG_PROP) ?? '').trim().toLowerCase()
  return raw === '' || raw === 'plain' ? null : raw
}

function listNode(run: readonly Block[], style: 'ul' | 'ol', ctx: WriteCtx): List {
  const items: ListItem[] = run.map((b) => {
    const inline = inlineToMdast(b.content, ctx)
    const kids = blockNodes(liveChildren(b, ctx), ctx)
    // 空正文＋有子块时**不写空段落**：空段落后跟空行会让子块读回去变成同级
    const children: Array<Paragraph | MdBlock> = inline.length > 0 || kids.length === 0 ? [paragraphOf(inline), ...kids] : kids
    const checked = isChecklistBlock(b) ? checklistCheckedOf(b) : undefined
    return { type: 'listItem', spread: ctx.spread, children, ...(checked !== undefined ? { checked } : {}) }
  })
  const list: List = { type: 'list', ordered: style === 'ol', spread: ctx.spread, children: items }
  if (style === 'ol') {
    const start = startOf(run[0]!)
    if (start !== undefined && start !== 1) list.start = start
  }
  return list
}

/** 大纲表格容器 → GFM 表节点：列＝直接子块（表头取其正文），行＝各列第 j 项（缺项为空格） */
function tableNodeOf(b: Block, ctx: WriteCtx): Table | null {
    const columns = liveChildren(b, ctx)
  if (columns.length === 0) return null
  const cellOf = (kids: readonly Block[], j: number): TableCell => {
    const cell = kids[j]
    if (!cell) return { type: 'tableCell', children: [] }
    const lines = cellLinesOf(cell, ctx)
    const children: MdInline[] = []
    lines.forEach((line, k) => {
      if (k > 0) children.push({ type: 'html', value: '<br>' })
      children.push(...line)
    })
    return { type: 'tableCell', children }
  }
  const rowCount = Math.max(...columns.map((c) => liveChildren(c, ctx).length))
  const rows: TableRow[] = [
    {
      type: 'tableRow',
      children: columns.map((col): TableCell => ({ type: 'tableCell', children: inlineToMdast(col.content, ctx) })),
    },
    ...Array.from({ length: rowCount }, (_, j): TableRow => ({
      type: 'tableRow',
      children: columns.map((col) => cellOf(liveChildren(col, ctx), j)),
    })),
  ]
  return { type: 'table', align: columns.map(() => null), children: rows }
}

/** 一组块 → mdast 块序列（连续的同类列表合并成一个 list，保住「不隔空行」的大纲形态） */
export function blockNodes(blocks: readonly Block[], ctx: WriteCtx): MdBlock[] {
  const out: MdBlock[] = []
  let i = 0
  while (i < blocks.length) {
    const b = blocks[i]!
    if (isDeleted(b)) {
      i++
      continue
    }
    const special = isSpecialBlock(b, ctx) ? specialNodes(b, ctx) : null
    if (special) {
      out.push(...special)
      i++
      continue
    }
    // 激活看法是大纲表格 ⇒ 这一棵发 GFM 表（看法决定出口，与读方向同一判据的两面）。
    // 格块的子块逐行 `<br>` 拼接；再深的层级一并摊平（Markdown 格装不下块层级，
    // 这是整条表链路唯一有损处，且只在用户往格里加了块级内容时发生）。
    if (activeView(b)?.kind === 'list-table') {
      const table = tableNodeOf(b, ctx)
      if (table) {
        out.push(table)
        i++
        continue
      }
    }
    const style = styleOf(b)
    if (style === 'h') {
      const heading: Heading = {
        type: 'heading',
        depth: Math.min(6, Math.max(1, ctx.level)) as Heading['depth'],
        children: inlineToMdast(b.content, ctx),
      }
      out.push(heading)
      out.push(...blockNodes(liveChildren(b, ctx), { ...ctx, level: Math.min(7, ctx.level + 1) }))
      i++
      continue
    }
    if (style === 'p') {
      out.push(paragraphOf(inlineToMdast(b.content, ctx)))
      out.push(...blockNodes(liveChildren(b, ctx), ctx))
      i++
      continue
    }
    const run: Block[] = [b]
    let j = i + 1
    while (j < blocks.length) {
      const next = blocks[j]!
      if (isDeleted(next) || isSpecialBlock(next, ctx) || styleOf(next) !== style) break
      run.push(next)
      j++
    }
    out.push(listNode(run, style, ctx))
    i = j
  }
  return out
}

/**
 * **整篇文档的抬头**：页／日记／任意 `_docMode` 根都走这一条。
 *
 * 根占唯一的 H1（页用别名，普通块用正文/别名）；正文标题从 H2 起。
 * 根有没有标题不参与级别：空标题仍是「无标题文档」，不会把第一节升成 H1。
 */
function docRootNodes(root: Block, ctx: WriteCtx): MdBlock[] {
  const out: MdBlock[] = []
  if (!ctx.omitRootTitle) out.push({ type: 'heading', depth: 1, children: [{ type: 'text', value: titleOf(root, ctx.find) }] })
  if ((hasList(root, 'page') || docModeOf(root)) && primaryAliasOf(root).trim() !== '') {
    const description = inlineToMdast(root.content, ctx)
    if (plainInlineText(description).trim() !== '') out.push(paragraphOf(description))
  }
  out.push(...blockNodes(liveChildren(root, ctx), { ...ctx, level: 2 }))
  return out
}

/** 页面/日记/文档抬头：根 H1，正文标题从 H2 起 */
export function pageNodes(root: Block, ctx: WriteCtx): MdBlock[] {
  if (hasList(root, 'page') || isJournal(root) || docModeOf(root)) return docRootNodes(root, ctx)
  if (ctx.omitRootTitle) return blockNodes(liveChildren(root, ctx), { ...ctx, level: Math.min(7, ctx.level + 1) })
  return blockNodes([root], ctx)
}

/**
 * **一组根的出口**：文档根按整篇排（根 H1、正文 H2 起），其余根照旧按大纲投影。
 *
 * 复制一篇文档＝复制它的整篇文章；复制文档里的某一行（根不是 `_docMode`）
 * 仍是相对级别——上下文由「选中的是不是这一篇文档」决定。
 */
export function rootsNodes(roots: readonly Block[], ctx: WriteCtx): MdBlock[] {
  return roots.flatMap((r) => (docModeOf(r) ? docRootNodes(r, ctx) : blockNodes([r], ctx)))
}
