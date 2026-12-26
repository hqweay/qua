/**
 * **Markdown 序列化投影**：把一块（通常是一页）读成 Markdown 文本。
 *
 * 为什么住在 core：它是**单向投影**，不改存储、不进撤销、不认宿主；导出、复制、
 * 将来的发布通道共用同一份「块 → 文本」规则。网络、凭证、图床上传是工作流，
 * 留在 app／host，不在这里。
 *
 * 两种格式是**同一书写器**的两个排版参数：
 *   · `markdown-outline` —— 紧凑：连续同类列表不隔空行（今天的大纲外观）；
 *   · `markdown-document` —— 松排：块与列表项之间空一行。
 * 两者都**只按 `_style:h` 发标题**——不再按「有子块」猜。文档化是一次显式、
 * 可撤销的编辑动作，不是出口的启发式。
 */
import { type Block } from '../model/model.ts'
import { walkForest } from '../model/walk.ts'
import { type FindBlock } from '../relations/ref.ts'
import { blockReadEnv, readBlockTree, walkReadNodes, type ReadIncomplete, type ReadLimits, type ReadTruncated } from '../read/index.ts'
import type { Content } from '../model/runs.ts'
import type { MdRoot } from './decode.ts'
import { inlineToMdast, pageNodes, rootsNodes, type MarkdownTextMode, type WriteOptions } from './map.ts'
import { encodeMdast } from './encode.ts'

export const MARKDOWN_FORMATS = ['markdown-outline', 'markdown-document'] as const
export type MarkdownFormat = (typeof MARKDOWN_FORMATS)[number]

export interface MarkdownReadInfo {
  truncated?: ReadTruncated
  incomplete?: ReadIncomplete
}

export interface MarkdownOptions {
  pagePaths?: WriteOptions['pagePaths']
  assetPath?: WriteOptions['assetPath']
  /** 按 id 找块；缺省 ⇒ 引用退回锚文本/快照名（不假装解析成功） */
  find?: FindBlock
  /**
   * 这个库的逻辑 id。有它 ⇒ 块链接带库身份，能跨库打开；
   * 没有（web 单库 / 测试瘦调用）⇒ 保持旧的块内链接，不假造一个跨库地址。
   */
  logicalLibraryId?: string
  /** 根标题不进正文（发布时标题住 frontmatter）；普通内容根连同自己那一行一起省 */
  omitRootTitle?: boolean
  /** 读取预算：裁的是子树（节点数/子块数/深度）；缺省整棵 */
  limits?: ReadLimits
  /** 部分装载时问宿主这一块的子块集合是否已知；缺省当作完整 */
  childrenKnown?: (id: string) => boolean
  /** 文本 run 出口：literal 保字面（默认）；raw 按 Markdown 源原样写（不转义） */
  textMode?: MarkdownTextMode
  /** 一次读取的截断/不完整回执（出口要显式说不完整，不能假装导出全文） */
  onRead?: (info: MarkdownReadInfo) => void
}

/** 格式注册表：**core 闭合清单**。插件注册等插件宿主落地再说，不先开空口。 */
const FORMATS: Record<MarkdownFormat, (root: Block, opts: MarkdownOptions) => string> = {
  'markdown-outline': markdownOutlineOf,
  'markdown-document': markdownDocumentOf,
}

export function renderMarkdown(format: MarkdownFormat, root: Block, opts: MarkdownOptions = {}): string {
  return FORMATS[format](root, opts)
}

function readChildrenOf(
  roots: readonly Block[],
  find?: FindBlock,
  limits?: ReadLimits,
  onRead?: (info: MarkdownReadInfo) => void,
  childrenKnown?: (id: string) => boolean,
): (blockId: string) => readonly Block[] | undefined {
  const byId = new Map<string, Block>()
  walkForest(roots, (block) => {
    byId.set(block.id, block)
  })
  const env = blockReadEnv(roots, find ? { find } : {})
  if (childrenKnown) env.childrenKnown = childrenKnown
  const read = readBlockTree(env, roots, limits ?? {})
  onRead?.({
    ...(read.truncated ? { truncated: read.truncated } : {}),
    ...(read.incomplete ? { incomplete: read.incomplete } : {}),
  })
  const children = new Map<string, Block[]>()
  walkReadNodes(read.value, (node) => {
    const kids: Block[] = []
    for (const child of node.children) {
      const block = byId.get(child.view.id)
      if (block) kids.push(block)
    }
    children.set(node.view.id, kids)
  })
  return (blockId) => children.get(blockId)
}

const writeOptions = (
  opts: MarkdownOptions,
  spread: boolean,
  level: number,
  roots?: readonly Block[],
): WriteOptions => ({
  ...(opts.pagePaths ? { pagePaths: opts.pagePaths } : {}),
  ...(opts.assetPath ? { assetPath: opts.assetPath } : {}),
  ...(opts.find ? { find: opts.find } : {}),
  ...(opts.logicalLibraryId ? { logicalLibraryId: opts.logicalLibraryId } : {}),
  ...(opts.omitRootTitle ? { omitRootTitle: true } : {}),
  ...(opts.textMode ? { textMode: opts.textMode } : {}),
  spread,
  level,
  ...(roots ? { childrenOf: readChildrenOf(roots, opts.find, opts.limits, opts.onRead, opts.childrenKnown) } : {}),
})

/** 规范书写器收尾会留一个换行；出口投影不带首尾空行（与旧出口逐字一致） */
function tidy(md: string): string {
  return md.replace(/^\n+/, '').replace(/\n+$/, '')
}

/** 一段行内 run → Markdown（marks、外链、引用、资产各按自己的形状） */
export function markdownInlineOf(content: Content, opts: MarkdownOptions = {}): string {
  const tree: MdRoot = {
    type: 'root',
    children: [{ type: 'paragraph', children: inlineToMdast(content, writeOptions(opts, false, 1)) }],
  }
  return tidy(encodeMdast(tree, true, opts.textMode ? { textMode: opts.textMode } : undefined))
}

export function markdownOutlineOf(root: Block, opts: MarkdownOptions = {}): string {
  const tree: MdRoot = { type: 'root', children: pageNodes(root, writeOptions(opts, false, 1, [root])) }
  return tidy(encodeMdast(tree, true, opts.textMode ? { textMode: opts.textMode } : undefined))
}

/**
 * **多根大纲**：一条块序列读成 Markdown（每根带上自己的子树）。
 *
 * 与 `markdownOutlineOf` 的唯一差别是入口：那一个收一整页并替它写 `#` 页标题，
 * 这一个收一组块——「复制选中的块」要的正是一组，页面身份不在这次复制里。
 * 行的产生只有 `rootsNodes` 这一份，所以复制出来的东西与「复制为 Markdown（大纲）」
 * 逐行同源。调用方负责先按祖先关系归一到最上层根。
 */
export function markdownOutlineOfRoots(roots: readonly Block[], opts: MarkdownOptions = {}): string {
  const tree: MdRoot = { type: 'root', children: rootsNodes(roots, writeOptions(opts, false, 1, roots)) }
  return tidy(encodeMdast(tree, true, opts.textMode ? { textMode: opts.textMode } : undefined))
}

/**
 * **纯文本大纲**：一组块读成外部应用能直接读的文本——一块一行、两格一层缩进，
 * 引用读目标名、代码读原文、公式读源。逐块的文本口径与复制投影同一份
 * （`copyTextOf` ＋ 身体），这里只加树→行的布局，不另造第二套「纯文本语义」。
 * 给默认复制的 `text/plain` 用：Markdown 是交换格式，不占用纯文本槽。
 */
export function plainOutlineOfRoots(roots: readonly Block[], opts: MarkdownOptions = {}): string {
  const lines: string[] = []
  const tree = readBlockTree(blockReadEnv(roots, opts.find ? { find: opts.find } : {}), roots).value
  walkReadNodes(tree, (node, depth) => {
    const text = node.view.text
    lines.push(text === '' ? '' : '  '.repeat(depth) + text)
  })
  return lines.join('\n')
}

/** 松排文档投影：容器与列表项之间空一行；标题仍只由 `_style:h` 决定 */
export function markdownDocumentOf(root: Block, opts: MarkdownOptions = {}): string {
  const tree: MdRoot = { type: 'root', children: pageNodes(root, writeOptions(opts, true, 1, [root])) }
  return tidy(encodeMdast(tree, false, opts.textMode ? { textMode: opts.textMode } : undefined))
}
