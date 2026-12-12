/**
 * **行样式**（`_style`）的写入口与派生判据。
 *
 * 数据形状与读法在 `model.ts`（`STYLE_PROP`／`styleOf`／`startOf`）。这里只回答三件
 * 树推不出来的事：
 *
 *   1. **这一行能不能改成某个样式**——`p` 是叶子（Markdown 段落不能装块），已有子块的
 *      块不许转 `p`；行样式只对正文骨架有意义（页／标签／查询／自动化／定义／日记的
 *      抬头不是「兄弟里的一行」）。
 *   2. **新建的块默认是什么样式**——`defaultStyleFor` 是 Enter／＋／命令面板／纯文本
 *      粘贴／空块补位的**唯一入口**。每个入口各写一遍「文档模式就 p」是 81 处
 *      `.insert(` 的老教训：默认值不是 UI 细节，是写路径。
 *   3. **层级与编号不落盘**——`visibleRows` 里一次算完（`headingLevel`／`listNumber`），
 *      这里只提供单行回溯版给渲染的兜底路径。
 *
 * ⚠️ `defaultStyleFor` 的 `document` 参数由文档模式传（S3）；S2 恒为假。
 *    不要在这里读 `_docMode`：那是呈现，不是每一块自己的样式。
 */
import {
  DEFAULT_BLOCK_TYPE,
  blockTypeOf,
  hasList,
  hasLiveChildren,
  liveChildren,
  isAutomationBlock,
  isDeleted,
  isJournalBlock,
  isPropDefBlock,
  isQueryBlock,
  startOf,
  styleOf,
  STYLE_PROP,
  START_PROP,
  type Block,
  type BlockStyle,
  type Doc,
} from './model.ts'
import { ASSET_TYPE, typeDeclOf } from './types.ts'
import { plainText } from './runs.ts'
import { pathTo } from './tree.ts'

/** 新块从哪个动作出生——决定默认样式，不决定内容 */
export type NewBlockOp = 'enter' | 'insert' | 'insert-child' | 'paste' | 'blank'

export interface DefaultStyleArgs {
  op: NewBlockOp
  /** Enter 所在的那一行 */
  current?: Block
  /** 新块在目标层里的上一个兄弟（`＋` 的「继承」按它） */
  prev?: Block
  /** 新块的父块 */
  parent?: Block
  /** 文档模式（S3）：缺省 false */
  document?: boolean
  /**
   * Enter 所在的这一行是**这一屏的根**。文档模式里根自己的行样式不参与
   * （它是整篇的标题，不是正文里的一个列表项）⇒ 新块回段落。
   */
  root?: boolean
}

function isList(style: BlockStyle | undefined): style is 'ul' | 'ol' {
  return style === 'ul' || style === 'ol'
}

/** 空列表项（无子块）＝ Enter 结束列表的判据。
 *
 * ⚠️ **只认显式列表**：`_style` 有键（`ul`／`ol`）才算「用户在列表里」。
 * 大纲的缺省块（无键＝ul）按 Enter 必须继续出项目符号——否则在空行上按一次
 * Enter 就掉进 `p`，此后每行都是段落、块标全没了（实机反馈）。
 */
function isBlankList(b: Block | undefined): boolean {
  if (!b) return false
  const raw = b.props?.[STYLE_PROP]
  if (raw !== 'ul' && raw !== 'ol') return false
  return plainText(b.content).trim() === '' && !hasLiveChildren(b)
}

/**
 * **新块的缺省样式**（纯函数）。
 *
 * 取舍只保留会改变行为的几格：
 *
 *   · `h` 后 ↵ 是 `p`——标题是这一行的样式，不是后续行的容器（不让格式续写，
 *     否则长文里会不断长出意外标题）；
 *   · `ul/ol` 后 ↵ 续同一种列表；空列表项 ↵ 结束列表回 `p`；
 *   · 显式插入／纯文本粘贴／空块补位不猜上一个兄弟，缺省回 `ul`（文档模式 `p`）；
 *   · `＋` 继承上一个兄弟；没有兄弟时大纲回 `ul`，文档模式父是列表则同列表、否则 `p`。
 */
export function defaultStyleFor(a: DefaultStyleArgs): BlockStyle {
  const doc = a.document === true
  switch (a.op) {
    case 'enter': {
      if (doc && a.root === true) return 'p'
      const style = a.current ? styleOf(a.current) : undefined
      if (style === 'h' || style === 'p') return 'p'
      if (isList(style)) return isBlankList(a.current) ? 'p' : style
      return doc ? 'p' : 'ul'
    }
    case 'insert':
    case 'paste':
    case 'blank':
      return doc ? 'p' : 'ul'
    case 'insert-child': {
      if (a.prev) return styleOf(a.prev)
      const parent = a.parent ? styleOf(a.parent) : undefined
      if (doc && isList(parent)) return parent
      return doc ? 'p' : 'ul'
    }
  }
}

/** 把一个**新造出来的块**写成给定样式：`ul` 是缺省，不落键 */
export function applyStyle(b: Block, style: BlockStyle, start?: number): void {
  const props = { ...(b.props ?? {}) }
  if (style === 'ul') delete props[STYLE_PROP]
  else props[STYLE_PROP] = style
  if (style !== 'ol') delete props[START_PROP]
  if (style === 'ol' && start !== undefined && start !== 1) props[START_PROP] = start
  if (Object.keys(props).length === 0) delete b.props
  else b.props = props
}

/** 新块按缺省判据写样式（返回选中的样式，便于调用方解释） */
export function applyDefaultStyle(b: Block, a: DefaultStyleArgs): BlockStyle {
  const style = defaultStyleFor(a)
  applyStyle(b, style)
  return style
}

/**
 * 拆行时把同一行的样式带到两半：左半保持原样式；`_start` 属于**这一组的头**，
 * 拆的是第一项时它跟着左半走（否则编号会从 1 重新开始）。
 */
export function copyStyleToNewBlock(from: Block, to: Block, carryStart = false): void {
  const style = styleOf(from)
  applyStyle(to, style, carryStart && style === 'ol' ? startOf(from) : undefined)
}

/**
 * 这一行能不能挂 `_style`：正文骨架、无身份列表、不是查询／自动化／定义／日记。
 *
 * 页与标签的正文是描述，不是「兄弟里的一行」；引文／代码／图片的抬头也不是。
 * 与 `canConvertBlockType` 分开：换骨架管的是 `_type`，这里管的是同一骨架下的读法。
 */
export function canSetBlockStyle(b: Block): boolean {
  if (blockTypeOf(b) !== DEFAULT_BLOCK_TYPE) return false
  if (hasList(b, 'page') || hasList(b, 'tag')) return false
  if (isPropDefBlock(b) || isQueryBlock(b) || isAutomationBlock(b)) return false
  // 日记日期行的正文是投影（`_date`），不是可排版的一行
  return !(b.props?.['_date'] !== undefined)
}

/**
 * **「转为文档（这一层）」要落笔的直接子块**：没有显式行样式、且这一行本来就能排版。
 *
 * 两个读者：编辑器执行转换、命令层判断要不要给「还有大纲项」的提示。
 * 同一份判据，不分叉——提示说有 N 行、点下去却改 M 行，是最难解释的那种不一致。
 */
export function unstyledDirectChildren(root: Block): Block[] {
  return liveChildren(root).filter((k) => k.props?.[STYLE_PROP] === undefined && canSetBlockStyle(k))
}

/* ---------------------------------------------------------------- 文档模式：能否作为文档根 */

export type DocModeUnavailableReason = 'deleted' | 'paragraph' | 'identity' | 'body'

export interface DocModeAvailability {
  available: boolean
  reason?: DocModeUnavailableReason
}

/**
 * **这一块能不能作为「文档根」**（聚焦成整屏时按文档排版）。
 *
 * 一个判据同时喂菜单行（禁用 + 原因）与命令 handler（拒绝 + 同一句文案）：
 * 「控件出现」与「动作可用」不再各答一次，否则会出现「按钮可点、点下去才说不行」。
 *
 * 允许的是**能装正文子块行的容器**：普通内容块、页。排除四类：
 *   · `p` 是叶子（Markdown 段落不装块，作为根没有正文行）；
 *   · tag／字段定义／日记日期行是身份，名字不是一排可排版正文；
 *   · query／automation／embed 的身体不是子块行，文档模式无处生效；
 *   · 图片块的身体是图，行只是说明。
 */
export function docModeAvailability(b: Block | undefined): DocModeAvailability {
  if (!b || isDeleted(b)) return { available: false, reason: 'deleted' }
  // 页可以兼 tag；兼位时页是容器，优先按页判。
  if (hasList(b, 'tag') && !hasList(b, 'page')) return { available: false, reason: 'identity' }
  if (isPropDefBlock(b) || isJournalBlock(b)) return { available: false, reason: 'identity' }
  if (isQueryBlock(b) || isAutomationBlock(b)) return { available: false, reason: 'body' }
  if (typeDeclOf(b).children === 'none') return { available: false, reason: 'body' }
  if (blockTypeOf(b) === ASSET_TYPE) return { available: false, reason: 'body' }
  if (styleOf(b) === 'p') return { available: false, reason: 'paragraph' }
  return { available: true }
}

export type StyleBlockReason = 'type' | 'identity' | 'children'

/** 为什么不能改：给命令面一句能说清拒绝原因的判据（不静默失败） */
export function styleBlockReason(b: Block, style: BlockStyle): StyleBlockReason | null {
  if (!canSetBlockStyle(b)) return blockTypeOf(b) !== DEFAULT_BLOCK_TYPE ? 'type' : 'identity'
  // 反向闸：已有子块的块不能转 `p`。不静默搬子块——那是另一件事，要用户显式做。
  if (style === 'p' && hasLiveChildren(b)) return 'children'
  return null
}

/** 改一行样式（幂等）。拒绝路径返回 `false`，原因用 `styleBlockReason` 问。 */
export function setBlockStyle(b: Block, style: BlockStyle): boolean {
  if (styleBlockReason(b, style) !== null) return false
  if (styleOf(b) === style) return false
  applyStyle(b, style)
  return true
}

/* ---------------------------------------------------------------- 派生：级别与编号 */

export interface RowStyleMeta {
  style: BlockStyle
  /** 标题的派生级别（1 起；非标题为 0） */
  headingLevel: number
  /** 有序列表的现算序号（非 `ol` 为 0）；`ol` 时是最后一段 */
  listNumber: number
  /**
   * **层级序号**：`ol` 祖先的序号链 ＋ 自己的序号（非 `ol` 不出现）。
   * 顶层 `[3]`、嵌套 `[1, 2]`——gutter 里写 `3.`／`1.2.`，不落盘。
   */
  listPath?: readonly number[]
}

/** 层级编号在 gutter 里的显示形状：祖先段与叶子分开排版，超长时前置省略 */
export interface ListMarkerLabel {
  /** 祖先段（含每段后的点；顶层没有） */
  prefix?: string
  /** 叶子段（含尾点）；被省略时带前置 `…` */
  text: string
  /** 完整路径（含尾点）；被省略时给提示用 */
  full: string
}

/**
 * **编号能长多长**：行给横向空间按每级 `indent`（24px）长，路径按每级 ~11–18px 长
 * ⇒ 正常的 1–2 位段在缩进栈里永远装得下；只有 4 位以上的段才会撞到行左界。
 * 撞上时前置省略：叶子与最后两段永远可见——编号是位置，不是可以随便截断的装饰。
 */
const LIST_LABEL_FULL_MAX = 18

export function listMarkerLabel(path: readonly number[]): ListMarkerLabel {
  const full = `${path.join('.')}.`
  if (path.length > 1 && full.length > LIST_LABEL_FULL_MAX) {
    return { text: `…${path.slice(-3).join('.')}.`, full }
  }
  if (path.length > 1) {
    return {
      prefix: `${path.slice(0, -1).join('.')}.`,
      text: `${path[path.length - 1]!}.`,
      full,
    }
  }
  return { text: full, full }
}

/**
 * **gutter 里那个槽写什么**：`ul` 用圆点（不写文字）、`ol` 写层级序号、`p` 写段落记号、
 * `h` 写派生级别 `H1`…`H6`。
 *
 * 有序列表按缩进派生层级编号：顶层 `1.`，嵌套 `1.1.`、`1.2.`——编号不落盘，
 * 由 `listPath`（`ol` 祖先序号链 ＋ 自己）现算。只拼 `ol` 祖先：中间夹项目符号／
 * 段落时，层级仍按「最近的有序祖先」接下去，不会因为夹层跳号。
 *
 * 这是**大纲的行样式图例**：段落与项目符号靠 `¶`/`•` 分开，标题级别常显，
 * 用户不用打开菜单也能看到「级别由位置派生」。`undefined` ＝ 画默认圆点。
 */
export function rowMarkerTextOf(
  meta: Pick<RowStyleMeta, 'style' | 'headingLevel' | 'listNumber' | 'listPath'>,
): string | undefined {
  switch (meta.style) {
    case 'ol': {
      const path = meta.listPath && meta.listPath.length > 0
        ? meta.listPath
        : meta.listNumber > 0 ? [meta.listNumber] : []
      if (path.length === 0) return undefined
      const label = listMarkerLabel(path)
      return `${label.prefix ?? ''}${label.text}`
    }
    case 'p':
      return '¶'
    case 'h':
      return `H${Math.max(1, meta.headingLevel)}`
    case 'ul':
      return undefined
  }
}

/**
 * 单行回溯版（渲染兜底用：`renderBlock` 拿到一行不在当前可见行里时）。
 *
 * 全量渲染不要用它——`visibleRows` 已经用一趟先序把级别与编号算完；
 * 逐行调用会退化成 O(n·depth)。
 */
export function rowStyleMetaOf(doc: Doc, id: string): RowStyleMeta | null {
  const path = pathTo(doc, id)
  if (!path) return null
  const b = path[path.length - 1]!
  const style = styleOf(b)
  const headingLevel = style === 'h' ? headingLevelOfPath(path) : 0
  let listNumber = 0
  let listPath: number[] | undefined
  if (style === 'ol') {
    listPath = []
    // 祖先链上每个 `ol` 贡献一段；非 `ol` 祖先（项目符号／段落）不吃层级
    for (let i = 0; i < path.length; i++) {
      if (styleOf(path[i]!) !== 'ol') continue
      const parent = i >= 1 ? path[i - 1]! : null
      const siblings = parent ? parent.children : doc.roots
      listPath.push(olNumberIn(siblings, path[i]!.id))
    }
    listNumber = listPath[listPath.length - 1]!
  }
  return { style, headingLevel, listNumber, ...(listPath ? { listPath } : {}) }
}

/** 一段连续同级 `ol` 里某一项的序号：段首读 `_start`，缺省 1，段内逐项 +1 */
function olNumberIn(siblings: readonly Block[], id: string): number {
  const at = siblings.findIndex((x) => x.id === id)
  if (at < 0) return 1
  let start = at
  while (start > 0 && styleOf(siblings[start - 1]!) === 'ol') start--
  return (startOf(siblings[start]!) ?? 1) + (at - start)
}

/** 这一行若成为标题，派生级别是多少（1 起）；用于井号数与位置不一致时的提示 */
export function headingLevelAt(doc: Doc, id: string): number {
  const path = pathTo(doc, id)
  return path ? headingLevelOfPath(path) : 1
}

/**
 * **呈现级别**：同一行在「大纲／文档」两种呈现里会落到的标题级别。
 *
 * 文档模式只有一个 H1——聚焦根；正文标题整体 +1，封顶 H6。根有没有正文/别名
 * **不参与**：空标题的文档仍是「无标题文档」，不会把第一节升成 H1。
 *
 * 渲染、行样式菜单、井号数提示都读这一份；CSS 不再按级别重映射字号。
 */
export function presentedHeadingLevelAt(doc: Doc, id: string, document: boolean, rootId?: string): number {
  const root = rootId ?? doc.focusRootId ?? (doc.roots.length === 1 ? doc.roots[0]!.id : undefined)
  const base = headingLevelAt(doc, id)
  if (!document) return base
  // 根是唯一的 H1；它自己的行样式不参与正文级别（祖先数里可能已经算了它）
  if (root === id) return 1
  const rootPath = root !== undefined ? pathTo(doc, root) : undefined
  const rootIsHeading = rootPath ? styleOf(rootPath[rootPath.length - 1]!) === 'h' : false
  return Math.min(6, base + (rootIsHeading ? 0 : 1))
}

/**
 * 单行回溯版的**列表祖先数**（不含这一屏的根、不含自己）。
 *
 * 全量渲染读 `visibleRows` 一次算好的 `listDepth`；这条只服务 `renderBlock`
 * 拿到一行不在当前可见行里时的兜底（否则单行重画会把文档模式里的缩进归零）。
 */
export function listDepthAt(doc: Doc, id: string): number {
  const path = pathTo(doc, id)
  if (!path) return 0
  let n = 0
  for (let i = 1; i < path.length - 1; i++) {
    const s = styleOf(path[i]!)
    if (s === 'ul' || s === 'ol') n++
  }
  return n
}

function headingLevelOfPath(path: readonly Block[]): number {
  let level = 1
  for (let i = 0; i < path.length - 1; i++) if (styleOf(path[i]!) === 'h') level++
  return level
}
