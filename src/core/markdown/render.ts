/**
 * **Markdown 序列化投影**：把一块（通常是一页）读成 Markdown 文本。
 *
 * 为什么住在 core：它是**单向投影**，不改存储、不进撤销、不认宿主；导出、复制、
 * 将来的发布通道共用同一份「块 → 文本」规则。网络、凭证、图床上传是工作流，
 * 留在 app／host，不在这里。
 *
 * 两种格式是**同一套块读取器**的两个走法：
 *   · `markdown-outline` —— 默认大纲：页标题 `#`，内容块嵌套 bullet，深度只是列表缩进；
 *   · `markdown-document` —— opt-in 发布投影：只有**有子块的节点**成标题（最多 6 层），
 *     叶子留 bullet；没有名字的父节点不硬造标题。
 *
 * 两条边界：
 *   · **标题从块名/别名取**，不从正文首行反解——那是 Markdown 的语法，不是块的模型；
 *   · 镜像（露面）只给源链接，不展开：展开会把同一份内容复制两遍，还可能成环。
 */
import { blockLabel } from '../relations/ref.ts'
import { displayTextOf, primaryAliasOf } from '../identity/alias.ts'
import {
  ASSET_PROP,
  codeTextOf,
  hasList,
  isAutomationBlock,
  isDeleted,
  isPropDefBlock,
  isQueryBlock,
  LANG_PROP,
  prop,
  blockTypeOf,
  type Block,
} from '../model/model.ts'
import { ASSET_TYPE, CODE_TYPE, DIVIDER_TYPE, isQuoteContainer } from '../model/types.ts'
import { isJournal, journalDateLabel } from '../identity/journal.ts'
import { readEmbed } from '../views/embed.ts'
import { resolveRef, type FindBlock } from '../relations/ref.ts'
import { buildBlockLink } from '../identity/block-link.ts'
import type { Content, Marks, Run } from '../model/runs.ts'

export const MARKDOWN_FORMATS = ['markdown-outline', 'markdown-document'] as const
export type MarkdownFormat = (typeof MARKDOWN_FORMATS)[number]

export interface MarkdownOptions {
  /** 按 id 找块；缺省 ⇒ 引用退回锚文本/快照名（不假装解析成功） */
  find?: FindBlock
  /**
   * 这个库的逻辑 id。有它 ⇒ 块链接带库身份，能跨库打开；
   * 没有（web 单库 / 测试瘦调用）⇒ 保持旧的块内链接，不假造一个跨库地址。
   */
  logicalLibraryId?: string
}

export function isMarkdownFormat(v: unknown): v is MarkdownFormat {
  return typeof v === 'string' && (MARKDOWN_FORMATS as readonly string[]).includes(v)
}

/** 格式注册表：**core 闭合清单**。插件注册等插件宿主落地再说，不先开空口。 */
const FORMATS: Record<MarkdownFormat, (root: Block, opts: MarkdownOptions) => string> = {
  'markdown-outline': markdownOutlineOf,
  'markdown-document': markdownDocumentOf,
}

export function renderMarkdown(format: MarkdownFormat, root: Block, opts: MarkdownOptions = {}): string {
  return FORMATS[format](root, opts)
}

/* ------------------------------------------------------------ 行内 */

/**
 * Markdown 的转义只做「会被读成语法」的那几个字符。
 * 中文标点与普通空格原样保留；`<` 也转义，避免用户正文被当成 HTML。
 */
function escapeMd(s: string): string {
  return s.replace(/([\\`*_[\]<>~])/g, '\\$1')
}

function codeSpan(v: string): string {
  const text = v.replace(/\n/g, ' ')
  const runs = text.match(/`+/g) ?? []
  const fence = '`'.repeat(Math.max(1, ...runs.map((r) => r.length + 1)))
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${text}${pad}${fence}`
}

function applyMarks(text: string, marks: Marks | undefined): string {
  if (!marks) return text
  let out = text
  if (marks.bold) out = `**${out}**`
  if (marks.italic) out = `*${out}*`
  if (marks.strike) out = `~~${out}~~`
  if (marks.underline) out = `<u>${out}</u>`
  // ink／bg 是界面色轴，Markdown 没有稳定对应物；不写 HTML style，
  // 否则同一份导出在别的主题/发布端读出来是另一套颜色。
  return out
}

function textMd(v: string, marks: Marks | undefined): string {
  if (marks?.code) return applyMarks(codeSpan(v), marks)
  return applyMarks(escapeMd(v), marks)
}

function refMd(r: Extract<Run, { t: 'ref' }>, find?: FindBlock): string {
  const view = find ? resolveRef(find, r, 1) : null
  const name = view?.label ?? r.anchor ?? r.label ?? ''
  const body = name === '' ? '' : escapeMd(name)
  // `#` 只属于标签类；实例（kind === 'obj'）在屏幕上没有它。
  const withFlavor = r.flavor === '#' && view?.kind !== 'obj' ? `#${body}` : body
  return applyMarks(withFlavor, r.marks)
}

function linkMd(r: Extract<Run, { t: 'link' }>): string {
  const text = escapeMd(r.v.trim() === '' ? r.url : r.v)
  return applyMarks(`[${text}](<${r.url}>)`, r.marks)
}

function assetMd(r: Extract<Run, { t: 'asset' }>): string {
  const alt = escapeMd(r.label ?? '')
  return `![${alt}](qua-asset://${r.asset})`
}

/** 一段行内 run → Markdown（marks、外链、引用、资产各按自己的形状） */
export function markdownInlineOf(content: Content, opts: MarkdownOptions = {}): string {
  let out = ''
  for (const r of content) {
    if (r.t === 'text') out += textMd(r.v, r.marks)
    else if (r.t === 'ref') out += refMd(r, opts.find)
    else if (r.t === 'link') out += linkMd(r)
    else if (r.t === 'asset') out += assetMd(r)
    else {
      // 新增一种 run 类型时**编译报错**，而不是从导出里静默消失。
      // 导出是用户拿去别处用的产物：少一枚原子不会报错，只会让人在别处发现丢了东西。
      const unhandled: never = r
      void unhandled
    }
  }
  return out
}

/* ------------------------------------------------------------ 块 */

function titleOf(b: Block, find?: FindBlock): string {
  const name = displayTextOf(b).trim()
  return name !== '' ? name : blockLabel(b, find)
}

function isSubpage(b: Block): boolean {
  return hasList(b, 'page')
}

function codeFence(code: string): string {
  const runs = code.match(/`+/g) ?? []
  return '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)))
}

function codeFenceOf(b: Block, indent: string): string[] {
  const code = codeTextOf(b)
  const raw = (prop<string>(b, LANG_PROP) ?? '').trim().toLowerCase()
  const lang = raw === '' || raw === 'plain' ? '' : raw
  const fence = codeFence(code)
  const body = code === '' ? [] : code.split('\n')
  return [`${indent}${fence}${lang}`, ...body.map((line) => `${indent}${line}`), `${indent}${fence}`]
}

function assetBlockMd(b: Block, find?: FindBlock): string {
  const hash = prop<string>(b, ASSET_PROP) ?? ''
  const caption = markdownInlineOf(b.content, { find })
  return `![${caption}](qua-asset://${hash})`
}

function linkToBlock(b: Block, find?: FindBlock, logicalLibraryId?: string): string {
  const name = escapeMd(titleOf(b, find))
  const href = logicalLibraryId ? buildBlockLink(logicalLibraryId, b.id) : `qua://block/${b.id}`
  return `[${name}](${href})`
}

/**
 * 一块的**特殊身体**（代码/引号/图片/分割线/露面/查询/自动化/定义）读成 Markdown 行。
 * 返回 `null` ＝ 普通文本块，交给 bullet/heading 走法。
 */
function specialBodyOf(b: Block, find: FindBlock | undefined, indent: string, logicalLibraryId?: string): string[] | null {
  if (blockTypeOf(b) === DIVIDER_TYPE) return [`${indent}---`]
  if (blockTypeOf(b) === CODE_TYPE) {
    const line = markdownInlineOf(b.content, { find })
    const head = line.trim() !== '' ? [`${indent}- ${line}`] : []
    return [...head, ...codeFenceOf(b, head.length > 0 ? `${indent}  ` : indent)]
  }
  if (blockTypeOf(b) === ASSET_TYPE) return [`${indent}- ${assetBlockMd(b, find)}`]
  if (isQuoteContainer(b)) {
    const inner: string[] = []
    const line = markdownInlineOf(b.content, { find })
    if (line.trim() !== '') inner.push(line)
    inner.push(...renderOutlineChildren(b.children, 0, find, logicalLibraryId))
    if (inner.length === 0) return []
    return inner.map((x) => `${indent}> ${x}`)
  }
  if (readEmbed(b)) {
    const ref = readEmbed(b)
    const source = ref && find ? find(ref.block) : undefined
    const name = source ? escapeMd(titleOf(source, find)) : escapeMd(titleOf(b, find))
    const target = ref?.block ?? b.id
    const href = logicalLibraryId ? buildBlockLink(logicalLibraryId, target) : `qua://block/${target}`
    return [`${indent}- [${name}](${href})`]
  }
  if (isQueryBlock(b) || isAutomationBlock(b) || isPropDefBlock(b)) return [`${indent}- ${linkToBlock(b, find, logicalLibraryId)}`]
  if (hasList(b, 'tag')) return [`${indent}- #${escapeMd(titleOf(b, find))}`]
  if (isJournal(b)) {
    const date = journalDateLabel(prop<string>(b, '_date') ?? '')
    return [`${indent}- ${escapeMd(date)}`]
  }
  return null
}

function childBlocks(b: Block): Block[] {
  return b.children.filter((c) => !isDeleted(c))
}

/* ------------------------------------------------------------ 大纲 */

function renderOutlineChildren(children: readonly Block[], depth: number, find?: FindBlock, logicalLibraryId?: string): string[] {
  const out: string[] = []
  const indent = '  '.repeat(depth)
  for (const b of children) {
    if (isDeleted(b)) continue
    if (isSubpage(b)) {
      // 页在这一行只露面成链接；**它的子块仍是内容**（页是容器），照常摊在下层。
      out.push(`${indent}- ${linkToBlock(b, find, logicalLibraryId)}`)
      out.push(...renderOutlineChildren(childBlocks(b), depth + 1, find, logicalLibraryId))
      continue
    }
    const special = specialBodyOf(b, find, indent, logicalLibraryId)
    if (special) {
      out.push(...special)
      /**
       * 特殊身体只决定**这一行**怎么读，不决定它有没有子块。
       * 以前这里按白名单（代码／图片）才摊子块，于是页、标签、镜像、查询、自动化、
       * 定义、日记这些根的子块整段消失——可见症状是「复制出来只有这一块自己」。
       * 判据改成结构性的：**除了引号容器（它已经在 `specialBodyOf` 里递归过子块），
       * 一律摊开自己的子树**。
       *
       * 分割线是行内语法、没有「它下面的子项」这回事（`---` 之后缩进列表在 Markdown 里
       * 读不回层级），它的子块按同级续写。
       */
      const childDepth = blockTypeOf(b) === DIVIDER_TYPE ? depth : depth + 1
      if (!isQuoteContainer(b)) out.push(...renderOutlineChildren(childBlocks(b), childDepth, find, logicalLibraryId))
      continue
    }
    const line = markdownInlineOf(b.content, { find })
    out.push(`${indent}- ${line}`.trimEnd())
    out.push(...renderOutlineChildren(childBlocks(b), depth + 1, find, logicalLibraryId))
  }
  return out
}

function pagePreamble(root: Block, find?: FindBlock): string[] {
  const lines: string[] = []
  const title = titleOf(root, find)
  if (isSubpage(root) || isJournal(root)) {
    lines.push(`# ${escapeMd(title)}`)
    // 页/日记的正文是描述；有别名时正文不是标题，单独成段。
    // 只有「有别名」时正文才是描述；没有别名时标题就是正文，别把同一句写两遍。
    if (isSubpage(root) && primaryAliasOf(root).trim() !== '' && markdownInlineOf(root.content, { find }).trim() !== '') {
      lines.push(markdownInlineOf(root.content, { find }))
    }
  } else {
    const line = markdownInlineOf(root.content, { find })
    if (line.trim() !== '') lines.push(`- ${line}`)
  }
  return lines
}

export function markdownOutlineOf(root: Block, opts: MarkdownOptions = {}): string {
  const find = opts.find
  const lines = pagePreamble(root, find)
  if (lines.length > 0) lines.push('')
  lines.push(...renderOutlineChildren(childBlocks(root), 0, find, opts.logicalLibraryId))
  return trimBlank(lines).join('\n')
}

/**
 * **多根大纲**：一条块序列读成 Markdown（每根带上自己的子树）。
 *
 * 与 `markdownOutlineOf` 的唯一差别是入口：那一个收一整页并替它写 `#` 页标题，
 * 这一个收一组块——「复制选中的块」要的正是一组，页面身份不在这次复制里。
 * 行的产生仍然只有 `renderOutlineChildren` 这一份（bullet、代码围栏、引用、
 * 图片、镜像、标签全在里面），所以复制出来的东西与「复制为 Markdown（大纲）」
 * 逐行同源，不存在第二套序列化规则。
 *
 * 调用方负责先按祖先关系归一到最上层根：同一棵树进两次会把子树抄两遍。
 */
export function markdownOutlineOfRoots(roots: readonly Block[], opts: MarkdownOptions = {}): string {
  return trimBlank(renderOutlineChildren(roots, 0, opts.find, opts.logicalLibraryId)).join('\n')
}

/* ------------------------------------------------------------ 文档 */

/**
 * 文档模式：**只有有子块的节点成标题**，深度上限 6。
 * 叶子留 bullet；没有名字的父节点直接展开子块，不硬造「无标题」标题。
 */
function renderDocumentChildren(children: readonly Block[], level: number, find?: FindBlock, logicalLibraryId?: string): string[] {
  const out: string[] = []
  for (const b of children) {
    if (isDeleted(b)) continue
    if (isSubpage(b)) {
      // 页只把自己读成一行链接；它的子块仍是内容，照常往下摊。
      out.push(linkToBlock(b, find, logicalLibraryId), '')
      out.push(...renderDocumentChildren(childBlocks(b), level, find, logicalLibraryId))
      continue
    }
    const kids = childBlocks(b)
    // 特殊身体只决定这一行怎么读，不决定它有没有子块；只有引号容器已在身体里递归过子树。
    const special = specialBodyOf(b, find, '', logicalLibraryId)
    if (special && blockTypeOf(b) !== CODE_TYPE) {
      out.push(...special, '')
      if (!isQuoteContainer(b)) {
        const childLevel = blockTypeOf(b) === DIVIDER_TYPE ? level : level + 1
        out.push(...renderDocumentChildren(kids, childLevel, find))
      }
      continue
    }
    const title = titleOf(b, find).trim()
    const isHeading = kids.length > 0 && level <= 6 && title !== ''
    if (isHeading) {
      out.push(`${'#'.repeat(level)} ${escapeMd(title)}`, '')
      if (blockTypeOf(b) === CODE_TYPE) {
        out.push(...codeFenceOf(b, ''), '')
      } else {
        const line = markdownInlineOf(b.content, { find })
        if (line.trim() !== '') out.push(line, '')
      }
      out.push(...renderDocumentChildren(kids, level + 1, find, logicalLibraryId))
      continue
    }
    // 叶子或第 7 层以下：保留 bullet，不再发标题。
    const line = special && blockTypeOf(b) === CODE_TYPE
      ? special
      : [`- ${markdownInlineOf(b.content, { find })}`.trimEnd()]
    out.push(...line)
    if (kids.length > 0) out.push(...renderDocumentChildren(kids, level, find, logicalLibraryId))
    out.push('')
  }
  return out
}

export function markdownDocumentOf(root: Block, opts: MarkdownOptions = {}): string {
  const find = opts.find
  const lines: string[] = []
  const title = titleOf(root, find)
  if (isSubpage(root) || isJournal(root)) {
    lines.push(`# ${escapeMd(title)}`, '')
    if (isSubpage(root) && primaryAliasOf(root).trim() !== '' && markdownInlineOf(root.content, { find }).trim() !== '') {
      lines.push(markdownInlineOf(root.content, { find }), '')
    }
  } else {
    const line = markdownInlineOf(root.content, { find })
    if (line.trim() !== '') lines.push(line, '')
  }
  lines.push(...renderDocumentChildren(childBlocks(root), 2, find, opts.logicalLibraryId))
  return trimBlank(lines).join('\n')
}

function trimBlank(lines: string[]): string[] {
  const out = [...lines]
  while (out.length > 0 && out[0]!.trim() === '') out.shift()
  while (out.length > 0 && out[out.length - 1]!.trim() === '') out.pop()
  return out
}
