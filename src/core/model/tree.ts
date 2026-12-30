/**
 * 块树：只读查询（locate／flatten／pathTo…）与结构操作（split／merge／indent／move…）。
 * 所有操作只改传入的 `Doc`，返回新 id 或布尔；**不碰 DOM、不碰持久化**。
 */

import { uuidv7Hex } from './ids.ts'
import {
  ALIASES_PROP,
  ACTIVE_VIEW_PROP,
  CONFLICTS_PROP,
  DEFAULT_BLOCK_TYPE,
  DEFAULT_DISPLAY_PROPS_PROP,
  DEFAULT_FILTER_PROP,
  DELETED_AT_PROP,
  DISPLAY_PROP,
  LISTS_PROP,
  VIEWS_PROP,
  STYLE_PROP,
  startOf,
  styleOf,
  hasIdentity,
  hasLiveChildren,
  isDeleted,
  liveChildren,
  isAutomationBlock,
  isPropDefBlock,
  blockTypeOf,
  mkBlock,
  writeBlockContent,
  type Block,
  type BlockProps,
  type BlockStyle,
  type Doc,
  type FoldState,
  type Located,
} from './model.ts'
import { canWriteText, isLabelLine, MATH_TYPE, QUOTE_TYPE, typeDeclOf } from './types.ts'
import { isBlankContent, isEmptyContent, joinRuns, plainLen, sliceRuns, spliceRuns, splitRuns, cloneRunsNewIds, type Anno, type Run } from './runs.ts'
import { shiftAnnos, splitAnnos } from './annos.ts'
import { walkForest } from './walk.ts'
import { insertAt, insertManyAt, normalizeSubtreeOrds, removeAt } from './order.ts'
import { cloneMountEntries, MOUNTS_PROP } from '../views/mount.ts'
import { isEmbedBlock } from '../views/embed.ts'
import { hasChildrenViewBody, hasQueryBody } from '../views/view.ts'
import { ASSET_TYPE, CODE_TYPE } from './types.ts'
import { ASKS_PROP, cloneAsks } from '../cards/asks.ts'
import { MASKS_PROP, cloneMasks } from '../cards/masks.ts'
import { CARD_FLAGS_PROP, REVIEWS_PROP } from '../cards/record.ts'
import { hasDeclaredFields, splitPropsForEnter } from '../props/props.ts'

/**
 * **树读路径的计数器**（诊断探针用，不是产品状态）。
 *
 * 为什么放在唯一入口上：`flatten`／`visibleRows`／`locate` 被十几条读路径共享，
 * 只看某一个调用点推断「一次输入走了几遍树」会漏掉别的调用方。计数放在这里，
 * 探针才能回答「这一笔总共走了几遍」。
 * 只有测试面读它（`window.__qua.perf`），产品逻辑不读。
 */
export const treeProbe = {
  flattenCalls: 0,
  visibleRowsCalls: 0,
  locateCalls: 0,
  pathToCalls: 0,
  /** > 0 时记录接下来的 N 次 `flatten` 调用栈（诊断探针；产品路径恒为 0） */
  captureFlatten: 0,
  flattenStacks: [] as string[],
}

export function locate(doc: Doc, id: string): Located | null {
  treeProbe.locateCalls++
  let found: Located | null = null
  walkForest(doc.roots, (b, ctx) => {
    if (b.id !== id) return
    found = { parent: ctx.parent, index: ctx.index, block: b }
    return false
  })
  return found
}

/** 一趟走完整片森林建 id→落点表；批量拖拽/粘贴的守卫共用，不再按 id 逐个 `locate` */
export function locateAll(doc: Doc): Map<string, Located> {
  const out = new Map<string, Located>()
  walkForest(doc.roots, (b, ctx) => {
    out.set(b.id, { parent: ctx.parent, index: ctx.index, block: b })
  })
  return out
}

/** 沿父链判 child 是否在 ancestor 子树里；O(depth)，不逐块重走森林 */
export function isDescendantOf(childId: string, ancestorId: string, byId: ReadonlyMap<string, Located>): boolean {
  let p = byId.get(childId)?.parent?.id ?? null
  while (p !== null) {
    if (p === ancestorId) return true
    p = byId.get(p)?.parent?.id ?? null
  }
  return false
}

export function siblingsOf(doc: Doc, parent: Block | null): Block[] {
  return parent ? parent.children : doc.roots
}

/**
 * **活兄弟**里的前/后邻居。软删块不在可见序内，也不能当结构落点（事务层按
 * 可见索引找父块，拿它当父必报 `no such parent`）。`loc.index` 是含被删块的
 * 原始下标，所以要从它出发往回/往前扫过被删的，而不是直接取 `index ± 1`。
 */
export function prevLiveSibling(doc: Doc, loc: Located): Block | null {
  const list = siblingsOf(doc, loc.parent)
  for (let i = loc.index - 1; i >= 0; i--) {
    const b = list[i]!
    if (!isDeleted(b)) return b
  }
  return null
}

export function nextLiveSibling(doc: Doc, loc: Located): Block | null {
  const list = siblingsOf(doc, loc.parent)
  for (let i = loc.index + 1; i < list.length; i++) {
    const b = list[i]!
    if (!isDeleted(b)) return b
  }
  return null
}

/** 文档序（深度优先，**含折叠隐藏的块**） */
export function flatten(doc: Doc): Block[] {
  treeProbe.flattenCalls++
  if (treeProbe.captureFlatten > 0) {
    treeProbe.captureFlatten--
    treeProbe.flattenStacks.push((new Error().stack ?? '').split('\n').slice(1, 7).join('\n'))
  }
  const out: Block[] = []
  walkForest(doc.roots, (b) => {
    out.push(b)
  })
  return out
}

export interface VisibleRow {
  block: Block
  depth: number
  /** 该块自身处于折叠子树内（不挂 DOM） */
  hidden: boolean
  hasChildren: boolean
  /**
   * 行样式（`_style`，缺省 `ul`）。渲染层按它决定块标常驻/悬停、编号与标题级别。
   *
   * 可选只为兼容手工构造行（单行兜底、测试）；`visibleRows` 产出的行一定带上。
   */
  style?: BlockStyle
  /** 标题的派生级别（1 起；非标题 0）。由先序里「标题祖先数」一次算完。 */
  headingLevel?: number
  /**
   * **这一行之前的列表祖先数**（不含自己、不含这一屏的根）。
   *
   * 文档模式「只有列表吃缩进」按它算：正文行按列表祖先缩进，不按总树深；
   * 列表行自己在渲染层再 +1（列表项要相对正文缩进一格）。
   */
  listDepth?: number
  /** 有序列表的现算序号（非 `ol` 为 0）。同级连续 `ol` 的一段从 `_start` 或 1 起。 */
  listNumber?: number
  /**
   * **完整层级路径**（`ol` 才有）：`ol` 祖先的序号链 ＋ 自己的序号。
   * **不常驻 gutter**（那里只写同级序号）；随行携带，供悬停提示等按需读取。
   */
  listPath?: number[]
}

/**
 * 行投影（渲染用）：折叠块的**自己仍在**（`hidden` false），子树里的行也产出、带 `hidden: true`
 * ——**过滤由调用方做**（编辑器与卡片的行渲染器各自滤掉 `hidden` 行；不滤就等于没折）。
 * 折叠判定只在这里算一次，「DOM 里有哪些行」由调用方过滤后的集合决定。
 *
 * `doc.viewRootId`（非大纲视图的宿主）的子块也在这里被摘掉：它们由视图宿主渲染，
 * 正文再画一遍就是同一批块出现两次。那一行的 `hasChildren` 也判成 false ——
 * 折叠三角要回答「点它能收起子块吗」，而此刻子块在别处展开着。
 *
 * ⚠️ **属性定义的子块是内容，不是选项**：选项早已改成定义块上的记录
 *    （`props._choices`，不进森林），所以子树里留下的都是作者写的说明／约定／示例——
 *    与日记块同构（正文＝投影只读、children＝内容）。这里曾经把它们整棵摘掉，
 *    理由是「选项不该进大纲」；选项搬走之后那条理由就不成立了。
 *
 *    查询面仍不扫定义块子树（schema 子树在求值入口排除）：这一轮只开「能写、能看、能折」，
 *    「定义页的出边／内容进查询」另排轮。
 *
 * `opts.bodyHosts` 是调用方给的「这一屏真会画身体」的判据（容器型视图，如页签）：
 *    命中的块只画根行，子块行让位给身体。调用方必须**真的**会画身体才给——
 *    不画身体的编辑器（挂载区／镜像／查询结果自己）给了它，子块就哪儿都不画了。
 */
export function visibleRows(doc: Doc, opts: { bodyHosts?: (b: Block) => boolean } = {}): VisibleRow[] {
  treeProbe.visibleRowsCalls++
  const out: VisibleRow[] = []
  /**
   * 行样式的两个派生值（**一趟先序算完**，不逐行回溯）：
   *   · `headingCount[d]` = 深度 d 这一行到根之间（含自己）的标题数；
   *   · `lastStyle[d]`／`olNumber[d]` = 同一深度上**上一个兄弟**的样式与序号。
   * 同一深度的连续两次访问一定是兄弟（DFS 的父子节点深度不同），所以这两个游标
   * 就能回答「标题祖先数」与「连续 ol 从几开始」。
   */
  const headingCount: number[] = []
  const lastStyle: (BlockStyle | undefined)[] = []
  const olNumber: number[] = []
  /**
   * 深度 d 上**当前路径节点**的有序序号（不是 `ol` 则 undefined）。
   * DFS 保证访问深度 d 时，d 之前的每一格都还是祖先自己（没有别的兄弟插进来），
   * 所以从 0 走到 d−1、跳过 undefined，就得到这一行的层级编号前缀。
   */
  const olChain: (number | undefined)[] = []
  /** 深度 d 这一行到**这一屏的根之下**（不含根）的列表行数；用于文档模式的缩进 */
  const listCount: number[] = []
  /**
   * 判据**随节点现算**，不再先 `flatten(doc)` 建集合：那次预扫是整棵树的第一遍，
   * 而下面 `walkForest` 本来就会走到每一个节点。谓词同时供 `walkForest` 决定
   * 「不进这棵子树」与这里算 `hasChildren`。
   */
  const viewRootId = doc.viewRootId
  const bodyHosts = opts.bodyHosts
  const isChildless =
    bodyHosts !== undefined || viewRootId !== undefined
      ? (b: Block): boolean => b.id === viewRootId || bodyHosts?.(b) === true
      : undefined
  walkForest(
    doc.roots,
    (b, ctx) => {
      const depth = ctx.path.length - 1
      /**
       * **清掉更深层的游标**：同一深度的下一次访问只可能是兄弟，但更深的游标
       * 可能来自上一棵子树（`X > X1` 之后访问 `Y > Y1`，X1 与 Y1 不是兄弟）。
       * 截到 `depth + 1` 保留当前层的上一兄弟，同时让子树里的第一行重新起一段。
       */
      headingCount.length = depth + 1
      lastStyle.length = depth + 1
      olNumber.length = depth + 1
      olChain.length = depth + 1
      listCount.length = depth + 1
      const style = styleOf(b)
      const ancestorHeadings = depth > 0 ? (headingCount[depth - 1] ?? 0) : 0
      const headingLevel = style === 'h' ? 1 + ancestorHeadings : 0
      headingCount[depth] = ancestorHeadings + (style === 'h' ? 1 : 0)
      // 列表祖先数：这一屏的根（depth 0）自己不算；更深的行把祖先的列表数累下来
      const listDepth = depth > 0 ? (listCount[depth - 1] ?? 0) : 0
      listCount[depth] = listDepth + (depth > 0 && (style === 'ul' || style === 'ol') ? 1 : 0)
      let listNumber = 0
      let listPath: number[] | undefined
      if (style === 'ol') {
        // 同一段连续 ol 从上一项 +1；新起一段读 `_start`（缺省 1）
        listNumber = lastStyle[depth] === 'ol' ? (olNumber[depth] ?? 1) + 1 : (startOf(b) ?? 1)
        olNumber[depth] = listNumber
        listPath = []
        for (let d = 0; d < depth; d++) {
          const n = olChain[d]
          if (n !== undefined) listPath.push(n)
        }
        listPath.push(listNumber)
      }
      olChain[depth] = style === 'ol' ? listNumber : undefined
      lastStyle[depth] = style
      out.push({
        block: b,
        depth,
        hidden: ctx.hidden,
        hasChildren: hasLiveChildren(b) && isChildless?.(b) !== true,
        style,
        headingLevel,
        listDepth,
        listNumber,
        ...(listPath ? { listPath } : {}),
      })
    },
    { folded: foldStateOf(doc), ...(isChildless ? { childless: isChildless } : {}) },
  )
  return out
}

export function depthOf(doc: Doc, id: string): number {
  const path = pathTo(doc, id)
  return path ? path.length - 1 : -1
}

/**
 * 每个可见块的**祖先 id 链**（`index = 层级 k`，0 = 最外层祖先）。
 *
 * 用途：扁平 DOM 的**可点导轨**——深度 d 的行画 d 段线，
 * 每段对应一个祖先，点击就折叠那一层。它替代嵌套子树的 `border-left`：
 * 我们没有 children 容器（扁平 DOM），所以线只能按行画段、由段拼成整条。
 *
 * ⚠️ **必须对全量可见行算，不能对虚拟化窗口的 slice 算**：
 *    窗口从中间开始时，slice 的第一行祖先全丢。
 *    所以调用方在 `renderAll` / `applyWindow` 入口算一次，渲染单个 slice 时查表。
 *
 * 为什么不判 `hasChildren`：没有子块的块不会出现在任何人的祖先栈里
 * （它的子树没有可见行）⇒ 段天然消失，不需要额外过滤。
 */
export function ancestorsByBlockId(rows: readonly VisibleRow[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const stack: string[] = []
  for (const r of rows) {
    // 弹掉已经结束的兄弟/祖先：depth 变小 ⇒ 栈只保留前 depth 层
    stack.length = r.depth
    out.set(r.block.id, stack.slice())
    stack[r.depth] = r.block.id
  }
  return out
}

/**
 * **引述组的组尾行**（id 集合）。
 *
 * 引述竖线按行画段、行间无缝，组内才连成一条（扁平 DOM 没有子树容器）。
 * 代价是**相邻两组**——两个引述块贴在一起，或反链结果里两条结果上下相邻——
 * 两段正好首尾相接，读成一条贯穿整屏的线。⇒ 组尾那一行单独标记，
 * 样式层在那里把线缩短一小段，组与组之间才断得开。
 *
 * 组身份＝**最近的引述祖先（含自己）**；组尾＝「下一行不属于同一组」的那一行。
 * 与 `ancestorsByBlockId` 同一条深度栈、同一份**全量可见行**（虚拟化只切窗口，
 * 组尾的判定不许跟着窗口变）。
 */
export function quoteTailIds(rows: readonly VisibleRow[]): Set<string> {
  const out = new Set<string>()
  const stack: Block[] = []
  let group: string | null = null
  let last: string | null = null
  for (const r of rows) {
    stack.length = r.depth
    stack[r.depth] = r.block
    let g: string | null = null
    for (let k = r.depth; k >= 0; k--) {
      const b = stack[k]!
      if (blockTypeOf(b) === QUOTE_TYPE) {
        g = b.id
        break
      }
    }
    if (group !== null && g !== group && last !== null) out.add(last)
    group = g
    last = r.block.id
  }
  if (group !== null && last !== null) out.add(last)
  return out
}

/**
 * **每一段的尾块行**（id 集合）：一个根及其可见子树为一节，节内最后一行是这一节的尾块。
 *
 * 页面、日记单日都只有一段；日记流／多根屏按根分段后，**每一段的最后一个块**都该保留
 * 块标（空行也留写作落点提醒），不能只看全屏最后一行。与 `quoteTailIds` 同一份全量
 * 可见行口径：虚拟化只切窗口，尾块判定不跟着窗口变。
 */
export function sectionTailIds(rows: readonly VisibleRow[]): Set<string> {
  const out = new Set<string>()
  let last: string | null = null
  for (const r of rows) {
    if (r.depth === 0 && last !== null) out.add(last)
    last = r.block.id
  }
  if (last !== null) out.add(last)
  return out
}

/** 行筛选的三态：`drop` ＝ 这一行**连同整棵子树**一起去掉 */
export type RowVerdict = 'keep' | 'drop' | 'neutral'

/**
 * **行筛选**：只改「画哪些行」，不改树。
 *
 * 三态判定的语义（与快速筛选的 chips 同一份）：
 *   · `keep` —— 这一行本身命中；
 *   · `neutral` —— 不命中；只有在**它有命中后代**时留下当上下文（否则藏）；
 *   · `drop` —— 连同**整棵子树**藏掉（排除语义：孩子属于被排除的那一块）。
 *
 * `protect` 是**当前编辑会话的工作集**（光标链 ＋ 刚建/刚动的块，由编辑器给）：
 * 它们永远算命中，连同祖先链留下。它不是「整页豁免」——未参与编辑的行照常被筛掉，
 * 所以镜头不会因为点进正文就消失，也不会把刚拆出来的另一半藏掉。
 *
 * `context` 是**命中行的投影上下文**（传递型引用命中的子树）：这些行本来不命中，
 * 但因为住在展开根下面要画出来；它们**不覆盖显式 drop**——排除列仍然优先。
 *
 * `hasChildren` 跟着重算：子块全被筛掉的行不能画折叠三角（点了没有任何东西可折）。
 */
export function filterVisibleRows<R extends VisibleRow>(
  rows: readonly R[],
  verdict: (row: R, path: readonly Block[]) => RowVerdict,
  protect?: ReadonlySet<string>,
  context?: ReadonlySet<string>,
): R[] {
  const noProtect = protect === undefined || protect.size === 0
  const noContext = context === undefined || context.size === 0
  const visible = rows.map(() => false)
  const stack: number[] = []
  let dropDepth = -1
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!
    // 先弹出已结束的兄弟/祖先，再取祖先链：栈里此刻只剩 depth < r.depth 的那几层
    stack.length = r.depth
    const path = stack.map((j) => rows[j]!.block)
    const forced = !noProtect && protect.has(r.block.id)
    const raw = forced ? 'keep' : verdict(r, path)
    const v: RowVerdict = forced ? 'keep' : raw === 'drop' ? 'drop' : !noContext && context.has(r.block.id) ? 'keep' : raw
    stack[r.depth] = i
    if (r.depth <= dropDepth) dropDepth = -1
    // 被排除的子树里若有编辑现场的块，它和祖先链仍要画出来（否则光标下无行）
    if (dropDepth >= 0 && !forced) continue
    if (v === 'drop') {
      dropDepth = r.depth
      continue
    }
    if (v === 'keep') {
      visible[i] = true
      // 命中行的祖先链留作上下文：栈里每一层都算可见
      for (const j of stack) visible[j] = true
    }
  }
  const out: R[] = []
  for (let i = 0; i < rows.length; i++) {
    if (!visible[i]) continue
    const r = rows[i]!
    /**
     * 「还有可见孩子吗」要**跳到下一行可见行**再比深度：中间可能隔着被筛掉的兄弟，
     * 而孩子本身是可见的（命中行与它的祖先链都留）。只看 `i+1` 会把这种情况判成
     * 「没有孩子」——折叠三角消失，而子树其实还在屏幕上。
     */
    let j = i + 1
    while (j < rows.length && !visible[j]) j++
    const hasVisibleChild = j < rows.length && rows[j]!.depth > r.depth
    out.push(r.hasChildren === hasVisibleChild ? r : { ...r, hasChildren: hasVisibleChild })
  }
  return out
}

/** 从根到该块（含自身）的路径；`doc` 只是一个装载窗口，按它的 roots 走 */
export function pathTo(doc: Doc, id: string): Block[] | null {
  treeProbe.pathToCalls++
  return findPath(doc.roots, id)
}

/**
 * 在**整片森林**里找块：`zoom` 之后「当前对象」可能在任意深度，不能只在顶层找。
 *
 * ⚠️ 返回**活引用**（不是拷贝）：调用方若要改，必须走事务，别原地改。
 * ⚠️ 与 `pathTo(doc, id)` 的分工：那个吃 `Doc`（编辑器装载的子树），这个吃**整片森林**——
 *   zoom 之后 `ed.doc` 只是子树，而「当前对象」要按森林解析。
 */
export function findInForest(forest: readonly Block[], id: string): Block | undefined {
  let found: Block | undefined
  walkForest(forest, (b) => {
    if (b.id !== id) return
    found = b
    return false
  })
  return found
}

/**
 * 森林里到某块的**路径**（含它自己）：`[根, …, 它]`；找不到返回 null。
 *
 * ⚠️ zoom 的面包屑就是它去掉末尾 —— **派生、不物化、不入库**：
 *   层级本来就来自 `parent` 链，不需要再存一份「焦点栈」。
 * ⚠️ 本函数是给**编辑器自己装载的 `Doc`**（子树）用的，走这一份 roots。
 *   全库范围的面包屑走 `KbClient.pathOf`，它沿 `Index.parentOf` 向上 O(depth)；
 *   **不要**往 Block 上加 `parent`（`children` 是唯一真相，两份父子关系能静默分叉）。
 */
export function findPath(forest: readonly Block[], id: string): Block[] | null {
  let found: Block[] | null = null
  walkForest(forest, (b, ctx) => {
    if (b.id !== id) return
    found = ctx.path.slice()
    return false
  })
  return found
}

/** 上一块（文档序）；返回 null 表示是首块 */
export function prevBlock(doc: Doc, id: string): Block | null {
  const all = flatten(doc)
  const i = all.findIndex((b) => b.id === id)
  return i > 0 ? all[i - 1]! : null
}

/**
 * 上一块（**可见**文档序）：折叠子树里的块不参与。
 *
 * 与 `flatten` 取的文档序差别只在折叠：收起的子块**不在屏幕上**。行首退格拿它当
 * 「上一行」，就会把这一行的字接进一个看不见的块里——块消失、字进了一个不展开
 * 就找不到的地方（与 `⌫` 在根行首吞掉是同一族的坑）。
 */
export function prevVisibleBlock(doc: Doc, id: string): Block | null {
  const rows = visibleRows(doc)
  const i = rows.findIndex((r) => r.block.id === id)
  if (i < 0) return null
  for (let k = i - 1; k >= 0; k--) if (!rows[k]!.hidden) return rows[k]!.block
  return null
}

/**
 * 下一块（**可见**文档序）：折叠子树里的块不参与。
 *
 * `Delete` 往下一看：`flatten` 会把收起的整棵子树排在中间，照它取「下一块」，
 * 一次删除键就会把**看不见的子块**并进当前行。
 */
export function nextVisibleBlock(doc: Doc, id: string): Block | null {
  const rows = visibleRows(doc)
  const i = rows.findIndex((r) => r.block.id === id)
  if (i < 0) return null
  for (let k = i + 1; k < rows.length; k++) if (!rows[k]!.hidden) return rows[k]!.block
  return null
}

/** 子树里全部后代（先序，不含自己） */
export function descendants(b: Block): Block[] {
  const out: Block[] = []
  walkForest(b.children, (x) => {
    out.push(x)
  })
  return out
}

export function hasDescendant(doc: Doc, ancestorId: string, maybeChildId: string): boolean {
  const a = locate(doc, ancestorId)
  if (!a) return false
  return descendants(a.block).some((b) => b.id === maybeChildId)
}

/**
 * 副本要带走的属性：属性值照带，**身份位全部剔除**。
 *
 * 判据：复制的是**内容**，不是**身份**。身份指向的是「这一个」——
 * 两个块共用一个地址，`[[名字]]` 永远只能指到其中一个，另一个再也引用不到。
 * ⇒ 副本不带任何身份位；其余属性值照带（那些是这块自己的数据）。
 *
 * ⚠️ **地址、列表、显示模式三者一起剔**：它们是同一份身份的三种写法。
 *    只剔 `_aliases` 会留下「在页列表里、却没有名字」的副本；
 *    留下 `_display` 则是一个还没身份就先决定行头怎么显示的怪状态。
 *
 * ⚠️ **派生身份的载体也要剔除**（`_date`／`_kind`／`_query`／`_automation`）：它们与列表是同一件事的
 *    两种写法（列表收窄成两个「露面」之后，日记／定义／查询／自动化的身份**由数据派生**）。
 *    只剔 `_lists` 会漏掉这几条 ⇒ 复制日记得到第二个「同一天」，
 *    而 `journalDays` 按「先序第一个」去重 ⇒ 那个副本对日记流／索引／引用解析
 *    **完全不可见**：不报错、不崩，只是静静地多出一个引用不到的块。
 *    判据一句话：**凡是 `hasIdentity` 会认的，副本都不能是。**
 *
 * ⚠️ `_belongsTo` 也剔除：它是「这一块归在谁下面」，而那条关系属于原件。
 *    留着就是一个潜伏值 —— 副本此刻没有 `tag` 列表，用不上它；一旦副本被加进
 *    标签列表，它就会生效，而它指向的父标签关系是原件的。
 *
 * ⚠️ `_mounts` **随副本走**（曾经剔除）：它是这一块的看板配置，属于**内容**而不是身份
 *    ——副本带着原件配好的那几栏，正是「复制这块」该有的结果。
 *    复制时 local 栏的 spec/views 深拷成独立对象（两份从此各自演化）。
 *    注意它**不让块变成身份块**：`hasIdentity` 不认它，副本该是内容块还是内容块。
 *
 * ⚠️ 代价：复制一个页，副本**失去 `page` 列表与全部名字**，于是它不再出现在页列表里，
 *    只是一棵长得像页的普通子树；复制一个标签同理，副本不再被 `#` 补全找到。
 *    这是有意的：身份不可复制，副本只能是内容。
 */
const IDENTITY_PROPS: readonly string[] = [
  ALIASES_PROP,
  LISTS_PROP,
  DISPLAY_PROP,
  '_belongsTo',
  '_date',
  '_kind',
  '_query',
  '_automation',
  /**
   * 冲突记录不随副本走：它说的是「这一格在两台设备上各有一版」，指的是**原件这一块**
   * 的格。副本连 id 都换了，带着一批指向原块格的冲突只会让人点开一个解决不了的卡片。
   */
  CONFLICTS_PROP,
  // 复习进度属于原件那张卡；副本的卡换了新 id，从零学起
  REVIEWS_PROP,
  CARD_FLAGS_PROP,
]

/** 分栏的列宽按子块 id 记：副本的子块全是新 id，键要跟着换，否则复制一次列宽就丢 */
function viewsForCopy(raw: unknown, idMap: ReadonlyMap<string, string>): unknown {
  if (!Array.isArray(raw)) return raw
  return raw.map((v: { columns?: { widths?: Record<string, number> } } | null) => {
    const widths = v?.columns?.widths
    if (!widths) return v
    return { ...v, columns: { widths: Object.fromEntries(Object.entries(widths).map(([id, w]) => [idMap.get(id) ?? id, w])) } }
  })
}

function contentProps(props: BlockProps, idMap: ReadonlyMap<string, string>): BlockProps | undefined {
  const out = { ...props }
  for (const k of IDENTITY_PROPS) delete out[k]
  /**
   * **查询块的副本就连视图配置一起剔**：视图配置说的是「这批命中怎么看」，
   * 而副本的条件已经按 `IDENTITY_PROPS` 拿掉了 —— 没有源的视图配置没有意义。
   * 普通块正相反：副本的子块跟着复制，视图仍然成立，配置必须留着。
   */
  if ('_query' in props) {
    delete out[VIEWS_PROP]
    delete out[ACTIVE_VIEW_PROP]
    // 默认看法的切片同理：副本没有条件，那片镜头没有源可叠
    delete out[DEFAULT_FILTER_PROP]
    // 显示覆写同理：默认看法的两个位都随源走
    delete out[DEFAULT_DISPLAY_PROPS_PROP]
  }
  /**
   * 挂载区随块走，但**不能共享同一批条目对象**：浅拷 `props` 之后副本与原件
   * 指的是同一个 `MountEntry`，改一栏会动两处。local 的 spec/views 因此深拷。
   */
  if (MOUNTS_PROP in out) out[MOUNTS_PROP] = cloneMountEntries(out[MOUNTS_PROP] as Parameters<typeof cloneMountEntries>[0])
  if (VIEWS_PROP in out) out[VIEWS_PROP] = viewsForCopy(out[VIEWS_PROP], idMap)
  if (ASKS_PROP in out) out[ASKS_PROP] = cloneAsks(out[ASKS_PROP])
  if (MASKS_PROP in out) out[MASKS_PROP] = cloneMasks(out[MASKS_PROP])
  // 属性袋不留空壳：一块只有身份的块复制后不该留下 `{}`，否则「有没有属性」会有两份答案
  return Object.keys(out).length === 0 ? undefined : out
}

/**
 * 深拷贝子树，**所有块发新 id**；原子/mark 的 blockId 由调用方按 id 映射重建。
 *
 * ⚠️ **属性值要一起带走**：漏掉它们，复制一个查询块／带图标的块会得到一个
 *    「长得像、但不是」的普通内容块 —— 图标、日期、全部属性值静默消失。
 * ⚠️ **身份不带走**（见 `contentProps`）：地址与列表属于原件，副本只是内容。
 * ⚠️ 属性袋是**浅拷**：属性值由各自的写入口整份替换（没有原地改列表的路径），
 *    所以浅拷不会让原件与副本共享可变值。
 */
export function cloneSubtree(b: Block): { block: Block; idMap: Map<string, string> } {
  const idMap = new Map<string, string>()
  // 副本是**新块**，不是「同一份内容换了个位置」⇒ 时间戳取此刻，不是原件的值：
  // 沿用原件会让「这块何时诞生」指向原件的那一天，而两者此后各自独立演化。
  // 一次复制算一次「拿现有内容造出新块」，所以 created 与 modified 同值。
  const at = Date.now()
  const cp = (x: Block): Block => {
    const id = uuidv7Hex()
    idMap.set(x.id, id)
    return {
      id,
      created: at,
      modified: at,
      // 行内内容随副本走，但**原子发新 id**：复制的是内容不是身份，
      // 两枚同名引用是两个独立的行内原子（按 run id 删一枚不该删掉两枚）
      content: cloneRunsNewIds(x.content),
      children: x.children.map(cp),
      // ⚠️ 折叠态**不随副本走**：那是「这一行此刻收着」，不是这块的内容。
      ...(x.props ? { props: contentProps(x.props, idMap) } : {}),
    }
  }
  return { block: cp(b), idMap }
}

/* --------------------------------------------------------- 结构操作 */

/**
 * Enter 拆块风格（设备偏好）：
 *   · `roam`（默认）——段中拆：左半进上方新块，原块保 id/右半/子树；
 *   · `logseq`——段中拆：原块留左半/id/属性/子树，右半进新块（展开有子块⇒首子，否则下一同级）。
 * 其余 Enter 场景（块首／块尾／空块/根块/选区删后再断）两档共用同一套规则。
 */
export type EnterStyle = 'roam' | 'logseq'

/**
 * Enter 的一步结果（纯数据；由 `enterPlan` 一次算出）：
 *   · `outdent` —— 空块缩进 ≥ 2 层：不建块，整块退出这一层；
 *   · `head` —— 非空块块首：上方插空块，原块不动；
 *   · `tail` —— 块尾/空顶层/有身份根：按 `site` 新建一个空块；
 *   · `split` —— 段中拆：`kept` 指定哪一半留在原块，`site` 指定另一半新块落哪；
 *     只有这一格受风格影响（默认档：左半进上方；原块留左档：原块留左半，右半按 `site` 进首子/下一同级）。
 */
export type EnterPlan =
  | { kind: 'outdent' }
  | { kind: 'head' }
  | { kind: 'tail'; site: 'child' | 'sibling' }
  | { kind: 'split'; kept: 'right'; site: 'above' }
  | { kind: 'split'; kept: 'left'; site: 'child' | 'sibling' }

/**
 * Enter 拆块（块中：同级拆）。
 *
 * **左半进新块、插在原块之前（同级）**；原块保留 id、右半与子树，光标留在原块 0 位。
 * 即：视觉上是「左半在上 / 右半在下＋子块」，但**原块是下半**。
 *
 * **值属性随前半走**（判据在 `splitPropsForEnter`）：「是任务」这类值属性说的是
 * 前半那句话，下半是续文不继承；身份属性（`_` 开头）留在原块。前半没有字时
 * （offset = 0）没有「那句话」，属性原地不动 —— 上方空块不带任何属性。
 *
 * 为什么不选「右半成首个子块」：那样用户按一次 Enter 会**多出一层缩进**，
 * 而块内换行是很高频的动作，层数的意外增长会累积成难以整理的文档。
 * 页块是例外：页名是身份，不能拆，只能让右半成为首个子块。
 *
 * 唯一的隐式不变量：**子块永远留在原 id**（旧实现把子树搬到了新 id，已修正）。
 *
 * ⚠️ **只用于「光标在块中」**（`offset < 文本长度`）。offset = 0 时自然退化成
 *    「在上方插一个空块」。
 * ⚠️ 它此前**兼任**过「块尾建新块」，且把子树搬给右半；两处都已拆掉。
 */
export function splitBlockBefore(doc: Doc, id: string, offset: number): { kept: string; inserted: string } | null {
  const loc = locate(doc, id)
  if (!loc) return null
  const off = Math.max(0, Math.min(offset, plainLen(loc.block.content)))
  const [left, right] = splitRuns(loc.block.content, off)
  const parts = splitAnnos(loc.block.annos, off)
  const { moved, kept } = splitPropsForEnter(loc.block.props, off === 0)
  const b = mkBlock(left, moved ? { props: moved } : {})
  if (parts.left.length) b.annos = parts.left
  // 结构操作显式分配两侧，先摘掉再写：否则写入口会把「整段换右半」当成一次大替换去重定位
  loc.block.annos = undefined
  writeBlockContent(loc.block, right)
  loc.block.annos = parts.right.length ? parts.right : undefined
  loc.block.props = kept
  const list = siblingsOf(doc, loc.parent)
  insertAt(list, b, loc.index)
  return { kept: loc.block.id, inserted: b.id }
}

/**
 * **根块（section root）的 Enter 拆块**。
 *
 * 根块**没有兄弟位**（写回按 root id 走）⇒ 造不出同级，只能退而造子块：
 * **左半留在根里、右半成为首个子块**，光标到子块。子树不动（新子块插在最前）。
 *
 * 与 `splitBlockBefore` 的分工：
 *   · `splitBlockBefore` —— 有父块：左半成**上方同级新块**；
 *   · 本函数 —— 没有父块：左半留根、右半成**首个子块**。
 *
 * ⚠️ 调用方只对**无身份的内容根**（focus/zoom 的普通块）启用；页/日记的正文
 *    是描述/投影，拆它会把容器拆没（由 `editor.split` 的 `hasIdentity` 判据拦住）。
 * ⚠️ `offset <= 0` 返回 null：那会把根文本清空、把整条内容搬进子块。调用方（editor）
 *    在块首/空块仍走「插一个空首子块」，不调用本函数。
 */
export function splitBlockIntoFirstChild(doc: Doc, id: string, offset: number): { kept: string; inserted: string } | null {
  const loc = locate(doc, id)
  if (!loc) return null
  const off = Math.max(0, Math.min(offset, plainLen(loc.block.content)))
  const [left, right] = splitRuns(loc.block.content, off)
  if (left.length === 0 || right.length === 0) return null
  // 根（左半）与首子块（右半）恰好与 splitBlockBefore 的归属相反
  const parts = splitAnnos(loc.block.annos, off)
  const b = mkBlock(right)
  if (parts.right.length) b.annos = parts.right
  loc.block.annos = undefined
  writeBlockContent(loc.block, left)
  loc.block.annos = parts.left.length ? parts.left : undefined
  unfoldBlock(doc, loc.block.id)
  insertAt(loc.block.children, b, 0)
  return { kept: loc.block.id, inserted: b.id }
}

/**
 * **Enter 的唯一判据**（纯函数、只读）：光标位置 × 块状态 × 风格 ⇒ 这一步怎么落。
 *
 * 规则表（两档共用；唯一按风格分岔的是 `0 < offset < len` 的段中拆）：
 *   · **空块且缩进 ≥ 2 层** ⇒ `outdent`（Enter 退化成反缩进，不建新块；折叠/展开不改变这格）；
 *     唯一例外：原块留左档（`logseq`）下这一空块的同级上下都还有内容 ⇒ `tail sibling`，
 *     在当前空块下方插一个空同级并落光标（末行与上下缺一边时仍保持反缩进）
 *   · **空块在顶层** ⇒ `tail`（按展开有子块 ⇒ 首个子块，否则下一同级建空块）
 *   · **块首非空**（`offset === 0`）⇒ `head`（原块一字不动，上方插空块；两档相同）
 *   · **块尾**（`offset >= len`）⇒ `tail`（展开有子块 ⇒ 首个子块；折叠/无子块 ⇒ 下一同级）
 *   · **段中拆**（`0 < offset < len`）——
 *       - 默认档：`kept:'right', site:'above'`（左半成上方新块；原块留右半/子树，光标在原块）
 *       - 原块留左档：`kept:'left', site: 展开有子块 ? 'child' : 'sibling'`（原块留左半/属性/子树）
 *   · **根块**（无父）：无身份内容根段中 ⇒ `kept:'left', site:'child'`；其余（页/日记/块首尾/空）
 *     ⇒ `tail child`（只插空的首子块，不拆根正文）
 *
 * `textLen` 供「同块选区删后再断」：传删掉选区后的长度，判据仍读原块结构。
 * `offset` 越界按 `[0, len]` 夹紧；`site:'sibling'` 从不给根块（根没有兄弟位）。
 *
 * 「折叠 ⇒ 同级」尤其重要：折叠时子树看不见，再插子块会插进一个不可见的层。
 */
/** 同一父级下，空块前后是否都还有非空内容的活兄弟（含缩进层里的列表上下文） */
function hasContentOnBothSides(doc: Doc, loc: Located): boolean {
  const list = siblingsOf(doc, loc.parent)
  let before = false
  let after = false
  for (let i = 0; i < loc.index; i++) {
    const b = list[i]!
    if (!isDeleted(b) && plainLen(b.content) > 0) {
      before = true
      break
    }
  }
  if (!before) return false
  for (let i = loc.index + 1; i < list.length; i++) {
    const b = list[i]!
    if (!isDeleted(b) && plainLen(b.content) > 0) {
      after = true
      break
    }
  }
  return after
}

export function enterPlan(
  doc: Doc,
  id: string,
  offset: number,
  style: EnterStyle = 'roam',
  textLen?: number,
): EnterPlan | null {
  const loc = locate(doc, id)
  if (!loc) return null
  const len = Math.max(0, textLen ?? plainLen(loc.block.content))
  const off = Math.max(0, Math.min(offset, len))
  if (loc.parent === null) {
    if (!hasIdentity(loc.block) && off > 0 && off < len) return { kind: 'split', kept: 'left', site: 'child' }
    return { kind: 'tail', site: 'child' }
  }
  const site = hasLiveChildren(loc.block) && !isFolded(doc, loc.block.id) ? 'child' : 'sibling'
  if (len === 0) {
    if (canOutdent(doc, loc.parent)) {
      if (style === 'logseq' && hasContentOnBothSides(doc, loc)) return { kind: 'tail', site: 'sibling' }
      return { kind: 'outdent' }
    }
    return { kind: 'tail', site }
  }
  if (off === 0) return { kind: 'head' }
  if (off >= len) return { kind: 'tail', site }
  if (style === 'logseq') return { kind: 'split', kept: 'left', site }
  return { kind: 'split', kept: 'right', site: 'above' }
}

/**
 * 空块 Enter 能否反缩进（不建新块、只退一层）。
 *
 * **父块自己还有父块**才允许：顶层内容块（父 = 页/天/zoom 根）反缩进会离开当前 section
 * （写回按 root id 走 ⇒ 那个块没有家），必须拦住。
 */
function canOutdent(doc: Doc, parent: Block | null): boolean {
  if (!parent) return false
  const parentLoc = locate(doc, parent.id)
  return Boolean(parentLoc?.parent)
}

/**
 * **在 id 之后插入一个同级空块**（块尾 Enter 的 `sibling` 分支）。
 *
 * 与 `splitBlockBefore` 的分工（这条边界是 立的）：
 *   · `splitBlockBefore` —— 光标在块**中**，右半非空 ⇒ **同级拆**（左半成上方新块）；
 *   · 本函数 —— 光标在块**尾**且**无子块（或已折叠）** ⇒ 建一个**同级**空块（建）。
 *
 * ⚠️ 它**不判断**该不该建同级——那是 `enterPlan()` 的事。本函数只管「插」。
 * ⚠️ 子树**原地不动**：同级新块插在兄弟列表里，不碰 `children`。
 */
export function insertSiblingAfter(doc: Doc, id: string): Block | null {
  const loc = locate(doc, id)
  if (!loc) return null
  const b = mkBlock('')
  const list = siblingsOf(doc, loc.parent)
  insertAt(list, b, loc.index + 1)
  return b
}

/**
 * **「在这一块之后插一个新东西」落在哪** —— 插块类动作（`/待办`、`/分割线`、`/查询`、
 * 露面）的唯一判据。
 *
 * 三种落点：
 *   · `replace`：这一行是空块 ⇒ **原地改**（不新建）。用户在一行空白里选「待办／分割线／查询」，
 *     要的是那一行变成它，而不是「多出一个、原来那行还留在上面」；
 *   · `first-child`：这一块是 section 根（页／天／被放大成整屏的块）⇒ 它没有兄弟位，
 *     插成它的**首个子块**（视觉上「根行之后」就是第一个子块）；
 *   · `after`：其余 ⇒ 插在它的**下一个兄弟位**。
 *
 * `dir: 'before'` 把兄弟落点翻到**上一个兄弟位**（上方插入）：
 *   · section 根仍然没有「上方」——根行上方没有兄弟位可落，退化为 `first-child`
 *     （新块出现在根行正下方，不是正上方）。这是一处主动降标准：真正「根行上方」
 *     意味着要越过根去动上一棵树或根的父层，日记流多根下语义会分叉，先不做；
 *   · 空块在 before 下同样是 `replace`：「上方插一块」落在空白行上，意图已经满足。
 *     代价登记：回头看若「空块上方插一块」想表达「保留空白行」，才需要给 replace 加方向。
 *
 * 返回 `null` ＝ 这里放不下一个新块（声明了 `children:'none'` 的容器）。
 *
 * ⚠️ 只算落点，不判断「该不该建」，也不决定空块那一支改成什么 —— 那是调用方（编辑器）的事。
 *    放在 core 是因为「新块落在哪」只跟树有关，且这一条口径现在有三处调用点。
 *
 * ⚠️ **以后再加一种「插一块」的入口（新类型、新菜单项），落点一律走这里**，不要自己写
 *    `parent === null ? 0 : index + 1`：第二份判据会独立漂移，形态是「同一个斜杠动作
 *    在不同的行里落到不同的地方」。两件配套的事不属于这个纯函数、但要一起做：
 *      · 插的块**没有可写正文**（查询／分割线／露面）⇒ 同笔事务在它后面补一个空块当光标位；
 *      · 命令没带目标时，缺省取**光标所在块**（`caretBlock()`），不是「当前打开的那一屏」
 *        （`ws.activeId`）——日记流里那是**第一个根**，新块会飞到屏幕顶部而不是光标处。
 */
export type InsertSite =
  | { kind: 'replace' }
  | { kind: 'first-child'; parentId: string }
  | { kind: 'after'; parentId: string | null; index: number }
  | { kind: 'before'; parentId: string; index: number }

/**
 * **行下身体的种类**：这一块身体归谁画。
 *
 * 这是「有没有身体」「能不能折身体」「身体挂到哪」三条读路径的**唯一一份清单**——
 * 从前它抄在四处（模型的 `hasBody`／渲染层的 `inlineBodyKind`／编辑器的 `bodyFoldable`
 * 各列一遍），加一种身体要改六处，漏一处就是「按钮画了却按不动」。
 *
 * ⚠️ 表只回答**种类**。三件事不在这里，各归各处：
 *   · **表面接线**（这一屏接没接画它的回调）：结果列表里的命中行也是查询块，
 *     但那一层画的是结果行，给它折叠入口就是死控件；
 *   · 视图身体的冻结／stale／刷新（渲染器自己的生命周期）；
 *   · `folded` 与 `bodyFolded` 两位折叠态（视图实例态，不进库内容）。
 */
export const BODY_KINDS = ['view', 'automation', 'def', 'embed', 'code', 'asset', 'math'] as const
export type BodyKind = (typeof BODY_KINDS)[number]

/**
 * **这一块的行下身体归谁画**（顺序是分派顺序，不是随手排的）。
 *
 *   · 露面在行里自带宿主，先认它；
 *   · 代码块的行是标题、身体是代码文档；
 *   · 图片块的行是说明、身体是那张图（资产的 hash 在 `_asset`）；
 *   · 自动化块的三段式定义体；
 *   · **激活的 children 看法优先于属性投影**：看法已经让正文的子块行让位，
 *     身体若改画属性投影，子块与看法两样都落空；
 *   · 定义块（`_kind`）与声明了字段的标签画属性投影；
 *   · 查询块的结果视图。
 */
export function bodyKindOf(b: Block): BodyKind | null {
  // 引用块复用露面身体（镜像岛）：没有自有子块、正文一枚普通引用的块由内容派生
  if (isEmbedBlock(b)) return 'embed'
  if (blockTypeOf(b) === CODE_TYPE) return 'code'
  if (blockTypeOf(b) === ASSET_TYPE) return 'asset'
  if (blockTypeOf(b) === MATH_TYPE) return 'math'
  if (isAutomationBlock(b)) return 'automation'
  if (hasChildrenViewBody(b)) return 'view'
  if (isPropDefBlock(b) || hasDeclaredFields(b)) return 'def'
  if (hasQueryBody(b)) return 'view'
  return null
}

const PRIMARY_BODY: Record<BodyKind, boolean> = {
  view: true,
  embed: true,
  code: true,
  asset: true,
  math: true,
  automation: false,
  def: false,
}

/** 这个块有没有可当作「主要内容」独立展示的身体。 */
export function hasPrimaryBody(b: Block): boolean {
  const kind = bodyKindOf(b)
  return kind !== null && PRIMARY_BODY[kind]
}

/**
 * **这一块有没有「身体」**（正文之外的那一格）：查询条件、代码文档、自动化定义、
 * 露面目标、激活的看法、定义块与标签的属性投影。它们都由别的槽画在行下面，
 * 与这一行的字无关。
 *
 * 判据是 `bodyKindOf` 的派生：清单只有一份，别在这里再列一遍块类型。
 *
 * 判据要收在这里（而不是「行里有没有字」）：有身体的块即使行是空的，也不是
 * 「这一行可以放别的东西」——占它的行会把身体一起丢掉。
 */
export function hasBody(b: Block): boolean {
  return bodyKindOf(b) !== null
}

/**
 * **块标静息隐藏**：普通可写行、没有身份/身体/行样式图例/脸，正文只有空白或零宽字符。
 *
 * 块标对那些块回答的是「这是谁／哪类」（标题级别、页/标签的脸、引用徽章），空内容
 * 也照样要看见；只隐藏默认圆点这一档。尾块、光标行、选中行与悬停的显露由渲染层与
 * CSS 按既有状态叠回，不在这里再存一份「是否显示」。
 */
export function isQuietMarkerRow(
  b: Block,
  opts: { markerText?: string; hasFace?: boolean } = {},
): boolean {
  if (opts.markerText !== undefined || opts.hasFace === true) return false
  if (blockTypeOf(b) !== DEFAULT_BLOCK_TYPE) return false
  if (!canWriteText(b) || hasIdentity(b) || hasBody(b)) return false
  return isBlankContent(b.content)
}

/**
 * **空块占位**：没有正文、没有活子块、正文可写，**也没有身体**。
 *
 * 这一行只表示「这里可以放一块」，不是一块有内容的兄弟 ⇒ 往它这里插／搬时，
 * 来的块要**占它那一行**，而不是被塞到它前面或后面、把空行留在中间。
 * `insertSiteOf` 的 `replace` 与剪贴板移动的空块让位是同一份判据，别各写一遍。
 *
 * ⚠️ 身体那一格也参与判据：一个没有标题的代码块/查询块不是空行——占它的行会把
 *    代码文档或条件一起丢掉（实测过：空代码块被当成空行，「在下方新建」静默变成
 *    「把光标放回这一块」）。
 */
export function isBlankPlaceholder(b: Block): boolean {
  return isEmptyContent(b.content) && !hasLiveChildren(b) && canWriteText(b) && !hasBody(b)
}

/**
 * **删掉它等于没删的空可写槽**：空块占位，且不带身份／属性（行样式不算）。
 *
 * 写入漏斗会在 loaded 的 journal 天失去唯一子块时补回一个空槽 ⇒ 对「今天唯一子块」
 * 来说，删一个真正的空槽只是把它换成一个等价的空块。带子块、身体、身份或任何用户
 * 属性（标签／字段值等）的块都不算空转——删它是在清内容。
 */
export function isBlankWritableSlot(b: Block | undefined): boolean {
  if (!b || !isBlankPlaceholder(b) || hasIdentity(b)) return false
  const props = b.props
  if (!props) return true
  return Object.keys(props).every((k) => k === STYLE_PROP)
}

/**
 * 一条**空行**在「往这里插／搬一块」时算什么。只回答落点形态，不碰树。
 *
 *   · `placeholder` —— 没正文、没活子块：这一行只是「这里可以放一块」；
 *   · `container` —— 没正文但有活子块：这一行仍是占位，只是下面挂着一棵子树；
 *   · `null` —— 有正文的普通块、正文只读的身份块、声明不许有子块的类型 ⇒ 走兄弟位。
 *
 * 两档空行的落点**相同**：来的块占这一行，空行让位。区别只有一件 —— 容器档要把它
 * 的子树交给来的块接住，否则软删这一行会把整棵子树一起藏掉。空行能不能写正文是分水岭：
 * 能写 ⇒ 它就是普通一行，光标停在这里按粘贴，意图是填这一行，不是往组里加一项。
 */
export function blankRowKind(b: Block): 'placeholder' | 'container' | null {
  if (!isEmptyContent(b.content) || !canWriteText(b) || hasBody(b)) return null
  if (isBlankPlaceholder(b)) return 'placeholder'
  if (!hasLiveChildren(b) || typeDeclOf(b).children === 'none') return null
  return 'container'
}

export function insertSiteOf(loc: Located, opts: { blank: boolean; dir?: 'after' | 'before' }): InsertSite | null {
  if (opts.blank) return { kind: 'replace' }
  if (loc.parent === null) {
    if (typeDeclOf(loc.block).children === 'none') return null
    return { kind: 'first-child', parentId: loc.block.id }
  }
  if (opts.dir === 'before') return { kind: 'before', parentId: loc.parent.id, index: loc.index }
  return { kind: 'after', parentId: loc.parent.id, index: loc.index + 1 }
}

/**
 * 把 id 块的口径插成它的**首个子块**的 `child` 分支
 */
export function insertFirstChild(doc: Doc, id: string): Block | null {
  const loc = locate(doc, id)
  if (!loc) return null
  const b = mkBlock('')
  unfoldBlock(doc, loc.block.id)
  insertAt(loc.block.children, b, 0)
  return b
}

/**
 * 合并的**落点计划**：只算，不动。
 *
 * 上行写在上、下行写在下，粘接点 `at` 是**上行原来的长度**；上下行的子块都按原序
 * 接到保留块的那一头（`kidsAt` 说接在哪）。**谁活下来由身体决定**，不一定是上行：
 * 见 `pairMergePlan`。
 *
 * 上行或下行的正文不是内容（标签名／字段名／日期投影）⇒ 计划为空：合并的语义是
 * 「把两行的字接成一行」，有一头没有可写的正文，另一头的字无处可去 ——
 * 继续做只会静默丢掉它，或往只读的日期行里塞字。
 *
 * ⚠️ **折叠态不跟着搬**：被并掉的块曾收着还是开着，是「那一行当时怎么显示」，
 *    不是它的内容。把它写到保留块上，等于按一次键就顺手改掉了另一行的显示。
 *    折叠表里那条残留键读不到（块 id 已经不在树里），也不需要清。
 */
export interface MergePlan {
  kept: string
  removed: string
  /** 粘接点：**上行**原正文长度（合并后光标落在这） */
  at: number
  /** 合并后的行内内容（上行的字在前） */
  content: ReturnType<typeof joinRuns>
  /** 合并后的区间注释；与内容共用计划，事务写入时整体替换 */
  annos: Anno[]
  /** 被并掉的块的直接子块（按原序挂到保留块上 `kidsAt` 那一头） */
  children: string[]
  /** 保留块此刻已有几个子块：被并块的孩子依次落在它们之后（0 表示落在最前） */
  kidsAt: number
}

/**
 * **相邻两行合成一行**的计划（`⌫` 与 `Delete` 共用这一份判据）。
 *
 * 两个手势回答的是同一件事——「把这一对行接成一行」——只是触发的边界不同：
 * `⌫` 在下一行的行首，`Delete` 在上一行的行尾。所以落点只有一个答案。
 *
 * 谁活下来由**身体**决定：
 *   · 下行没有身体 ⇒ **上行**活下来（常规：下行并进上一块，字接在它后面）；
 *   · 下行有身体（查询条件／代码文档／自动化定义／激活看法）⇒ **下行**活下来，
 *     上行的字接到它的行首。身体没有别处可放：让上行活下来，那格 `_code`／`_query`
 *     就随空壳一起进回收站，而用户只按了一次删除键。身体那一行留在原位，
 *     丢掉的只是**上一行**的字（已经并进它的标题，⌘Z 一步回来）。
 *
 * 不成立（`null`）的几种，理由各不相同：
 *   · 下行是身份块（页／标签／日记／定义）：并掉它＝删掉一个名字；
 *   · 上行正文只读（日记投影／字段定义）或**露面行**（`.tx` 是 `display:none` 的空槽，
 *     并进去就是写进一个谁也看不见的格子）；
 *   · 两边都有身体：一份标题装不下两个身体，没有答案；
 *   · **有一头声明了 `mergeable:false`**（分割线）：它的那一行是标签不是段落，
 *     邻行的字并进来会静默造出一句从未被写过的标题；并出去会把一条线变成别的行的一部分；
 *   · 下行是上行的**首个子块**：让下行活下来会把它的祖先摘掉（移动成环）。
 */
function pairMergePlan(doc: Doc, upper: Block, lower: Block): MergePlan | null {
  const upperLoc = locate(doc, upper.id)
  const lowerLoc = locate(doc, lower.id)
  if (!upperLoc || !lowerLoc) return null
  // 两个方向共用一条：并进它、或被它并走，都是把「标签行」当成段落用。
  if (isLabelLine(upper) || isLabelLine(lower)) return null
  // 引用块的正文是那枚指针：把字并进去＝改掉指针（写进一行看不见的槽），不许。
  if (isEmbedBlock(upper) || isEmbedBlock(lower)) return null
  if (!hasBody(lower)) {
    // 身份块不能当被并掉的那一头：并掉它＝删掉一个名字／一次露面
    if (hasIdentity(lower)) return null
    if (!canWriteText(upper)) return null
    return {
      kept: upper.id,
      removed: lower.id,
      ...mergedLine(upper, lower),
      // 只搬活着的：删除是原位软删，已删块按 id 找不到，搬它会让整笔抛错回滚
      children: liveChildren(lower).map((b) => b.id),
      kidsAt: upper.children.length,
    }
  }
  // 身体那一行活下来：它自己的正文必须可写（露面行是隐藏空槽，写进去＝看不见）
  if (!canWriteText(lower)) return null
  if (hasBody(upper)) return null
  // 上行的字接进下行 ⇒ 上行的名字（身份）与身体都不能陪葬
  if (!canWriteText(upper) || hasIdentity(upper)) return null
  // 下行住在上行里面（上行是它的祖先）⇒ 移子块会成环
  if (hasDescendant(doc, upper.id, lower.id)) return null
  return {
    kept: lower.id,
    removed: upper.id,
    ...mergedLine(upper, lower),
    children: liveChildren(upper).map((b) => b.id),
    kidsAt: 0,
  }
}

function mergedLine(upper: Block, lower: Block) {
  const at = plainLen(upper.content)
  return {
    at,
    content: joinRuns(upper.content, lower.content),
    annos: [...shiftAnnos(upper.annos, 0), ...shiftAnnos(lower.annos, at)],
  }
}

/** `⌫`：把 id 块与**上一块**合成一行（上一块取可见行，收起的子块不参与） */
export function mergeIntoPrevPlan(doc: Doc, id: string): MergePlan | null {
  const loc = locate(doc, id)
  if (!loc) return null
  const prev = prevVisibleBlock(doc, id)
  if (!prev) return null
  return pairMergePlan(doc, prev, loc.block)
}

/**
 * `Delete`（正向删除）：把 id 块与**下一块**合成一行。
 *
 * 「下一块」取**可见**文档序：折叠起来的子块不参与——用户看不见那一行，
 * 一次删除键把当前的子块并进当前行，等于凭空改掉半个看不见的子树。
 *
 * 跨根不并：根是这一屏的装载单位（与 `⌫` 在根行首吞掉是同一条判据）。
 */
export function mergeIntoNextPlan(doc: Doc, id: string): MergePlan | null {
  const loc = locate(doc, id)
  if (!loc) return null
  const next = nextVisibleBlock(doc, id)
  if (!next) return null
  if (locate(doc, next.id)?.parent === null) return null
  return pairMergePlan(doc, loc.block, next)
}

/** 合并（直写路径）：把 id 块与**上一块**接成一行；保留块由计划决定（见 `pairMergePlan`） */
export function mergeIntoPrev(doc: Doc, id: string): { kept: string; removed: string; at: number } | null {
  const plan = mergeIntoPrevPlan(doc, id)
  if (!plan) return null
  const removedLoc = locate(doc, plan.removed)!
  const kept = locate(doc, plan.kept)!.block
  // 子块落在计划说的那一头：常规接在后面，身体块吞上一块时接在**最前**
  insertManyAt(kept.children, removedLoc.block.children, plan.kidsAt)
  writeBlockContent(kept, plan.content)
  kept.annos = plan.annos.length ? plan.annos : undefined
  // 被并块**原位标记**（不摘树，与 `removeBlock` 同一条口径）：内容已搬走，壳清空——
  // 留着内容就是库里有两份同一句话。annos 已搬走，同样先摘掉再写，别让映射层白重定位一次
  // 值属性**不搬进保留块**：合并把两行捏成一行，属性袋只有一个，保留块保自己的那份，
  // 被并块的随壳软删（⌘Z／回收站可回）。与拆块的「下半不继承值属性」是同一条答案——
  // 值属性只描述写它的那一行；被并块那句的属性没有可落的新行。
  removedLoc.block.annos = undefined
  writeBlockContent(removedLoc.block, [])
  removedLoc.block.props = { ...(removedLoc.block.props ?? {}), [DELETED_AT_PROP]: Date.now() }
  return { kept: plan.kept, removed: plan.removed, at: plan.at }
}

/**
 * 空行行首退格（紧跟标签行／分割线）：先删光标所在的这条空行，光标回到上一块末尾。
 *
 * 标签行不能并字（`pairMergePlan` 直接判无解），旧路径于是拿 `prevPlaceholder`
 * 反过来删上一条线——用户回车新起的那行没退，线先没了。一次退格只删这一行；
 * 有说明的线落在说明末尾，空线落 0。
 */
export interface BlankLineBackspacePlan {
  removed: string
  caret: { id: string; off: number }
}

export function blankLineAfterLabelPlan(doc: Doc, id: string): BlankLineBackspacePlan | null {
  const loc = locate(doc, id)
  if (!loc || !isBlankPlaceholder(loc.block)) return null
  const prev = prevVisibleBlock(doc, id)
  if (!prev || !isLabelLine(prev)) return null
  return { removed: id, caret: { id: prev.id, off: plainLen(prev.content) } }
}

/** 空标签行（空分割线）在行首退格：删掉它自己，光标落到上一块末尾 */
export function emptyLabelSelfBackspacePlan(doc: Doc, id: string): BlankLineBackspacePlan | null {
  const loc = locate(doc, id)
  if (!loc || !isLabelLine(loc.block) || !isEmptyContent(loc.block.content)) return null
  if (typeDeclOf(loc.block).deleteOnBackspace !== true) return null
  if (!isBlankPlaceholder(loc.block)) return null
  const prev = prevVisibleBlock(doc, id)
  if (!prev || !canWriteText(prev)) return null
  const prevLoc = locate(doc, prev.id)
  if (!prevLoc || prevLoc.parent === null) return null
  return { removed: id, caret: { id: prev.id, off: plainLen(prev.content) } }
}

/**
 * 旧占位线判据：当前块正文空、前一块也空且声明了 `deleteOnBackspace` 时，返回前一块。
 *
 * 常规新空行（紧跟标签行／分割线）已先由 `blankLineAfterLabelPlan` 接走，只删新行、
 * 不连带删线；本函数只兜底空内容但并非空文本行占位的情形（带子块／身体／只读等）。
 * 编辑器里它排在两条新判据之后（见 `structure-ops.ts` 的 `mergeBack`）。
 */
export function prevPlaceholder(doc: Doc, id: string): { removed: string } | null {
  const loc = locate(doc, id)
  if (!loc || !isEmptyContent(loc.block.content)) return null
  const prev = prevBlock(doc, id)
  if (!prev) return null
  if (!isEmptyContent(prev.content)) return null
  if (typeDeclOf(prev).deleteOnBackspace !== true) return null
  return { removed: prev.id }
}

/**
 * 跨块删除的**计划**（纯函数：**不改模型**）。
 *
 * 语义与文本编辑器一致：选区从「首块 off0」到「末块 off1」，
 * 中间的整块（含末块）连子树一起退场，剩下的**首尾拼成一块**（保首块的 id）。
 *
 * ```
 *   [AAAA]          ← 从第 2 个字起选
 *   [BBBB]          ← 整个没掉（连子树）
 *   [CCCC]          ← 选到第 2 个字
 *   ⇒ [AA + CC]     ← 一块，id ＝ 首块的 id
 * ```
 *
 * 为什么返回计划而不是直接改：这是**结构写**，必须经 `Tx` 才能进撤销条目、
 * 才能落盘。旧实现直接 `writeBlockContent` ＋ `list.splice`，整片森林快照把
 * 「没有 op」这件事盖住了 —— 换成按块记前态之后，那种直写会当场丢掉撤销。
 *
 * ⚠️ **首尾是同一块时不在这里处理**：那是普通块内删除，走 `editBlock`。
 * ⚠️ **段根不删**（`roots` 里的块）：它是视图装载单位，删它只是让视图看不见
 *    （库里还在，刷新就回来）。
 * ⚠️ `null` ＝ 这一处不该被当作跨块删除处理。
 */
export interface BlockSpanPlan {
  /** 拼接后的落点（保首块 id，撤销与锚点都靠它） */
  headId: string
  /** 首块前缀 ＋ replacement ＋ 末块后缀 */
  content: Run[]
  /** 末块后缀保留的注释，range 已移到合并后正文 */
  tailAnnos: Anno[]
  /** 要退场的块（**从前往后**，含末块）；子树随各自的操作根一起走 */
  removeIds: string[]
}

export function blockSpanPlan(
  doc: Doc,
  startId: string,
  startOff: number,
  endId: string,
  endOff: number,
  replacement: readonly Run[] = [],
): BlockSpanPlan | null {
  const all = flatten(doc)
  const i = all.findIndex((b) => b.id === startId)
  const j = all.findIndex((b) => b.id === endId)
  if (i < 0 || j < 0 || j < i) return null
  // 同一块 ⇒ 不是跨块删除（调用方自己做块内删除）
  if (i === j) return null

  const head = all[i]!
  const tail = all[j]!
  const headLoc = locate(doc, head.id)!
  const tailLoc = locate(doc, tail.id)!

  /**
   * ⚠️ **只处理同一层的兄弟**：范围跨到不同父块时（比如从某块选到它叔块），
   *    拼接语义就不成立了（拼给谁？拼完挂在哪？）。
   *    那种情况留给「块选区删除」（`deleteSelectedBlocks`），它不动兄弟结构。
   */
  if (headLoc.parent !== tailLoc.parent) return null

  const list = siblingsOf(doc, headLoc.parent)
  const from = headLoc.index
  const to = tailLoc.index
  if (to <= from) return null

  /**
   * **段根不删**：它是视图的装载单位（页／天／查询记录），删它只是让视图看不见，
   * 库里那块还在（刷新就回来）。判据是**身份**（`hasIdentity`），不是「位置在第一个」——
   * 后者会把一整页的普通首块也挡掉。
   */
  if (headLoc.parent === null && hasIdentity(head)) return null

  /**
   * **首块或末块不可写时，不能拿它当拼接的一端**。
   *
   * 拼接是「首块前半 ＋ 末块后半」；没有可编辑正文的块（`text: 'readonly'`）两头都是空的，
   * 拼出来的结果就是把尾块的字塞进一个看不见的格子。**标签行**（`line: 'label'`，
   * 例如分割线的说明）虽然显示得出来，但拼进去的字会把那条线读成一段正文 ——
   * 它不再是标签，而用户只按了一次删除。
   * ⇒ 这种选区不当作跨块删除处理，交给调用方按「块选区删除」整块删掉：
   *   用户选中的那一段本来就是要没掉的，不需要拼。
   */
  if (!canWriteText(head) || !canWriteText(tail) || isLabelLine(head) || isLabelLine(tail)) return null

  /**
   * 首块前半 ＋ 末块后半：原子的归属按切点自然分家（要么整枚在前半、要么整枚在后半）。
   * 首块的子树保留（选区不含它们）；被删掉的那些块连子树一起退场。
   */
  const headPrefix = sliceRuns(head.content, 0, startOff)
  const tailSuffix = sliceRuns(tail.content, endOff, plainLen(tail.content))
  const replacementRuns = [...replacement]
  const tailAnnoStart = Math.max(0, Math.min(endOff, plainLen(tail.content)))
  return {
    headId: head.id,
    content: joinRuns(joinRuns(headPrefix, replacementRuns), tailSuffix),
    tailAnnos: shiftAnnos(
      splitAnnos(tail.annos, tailAnnoStart).right,
      plainLen(headPrefix) + plainLen(replacementRuns),
    ),
    // 区间里早先删过的行已经不在了，再删一次找不到块
    removeIds: list.slice(from + 1, to + 1).filter((b) => !isDeleted(b)).map((b) => b.id),
  }
}

export interface CoveredEnds {
  startId: string
  startOff: number
  endId: string
  endOff: number
}

/**
 * 跨块选区／块选区覆盖到**无身份的装载根**（便签首行、聚焦块、预览里的普通根）时，
 * 根不能摘行，但它被选中的内容照样要删：返回需要改写的内容。
 *
 * `ends` 缺省＝整块选中，清空；给了端点就只切落在根里的那一段（首块留前缀、末块留后缀），
 * 这样拖选后删掉的范围与手里的选区一致。有身份的段根（页／标签／日记）不动正文。
 */
export function coveredRootClears(
  doc: Doc,
  ids: readonly string[],
  ends?: CoveredEnds,
): { id: string; content: Run[] }[] {
  const selected = new Set(ids)
  const out: { id: string; content: Run[] }[] = []
  for (const root of doc.roots) {
    if (!selected.has(root.id) || hasIdentity(root) || !canWriteText(root)) continue
    const len = plainLen(root.content)
    if (len === 0) continue
    let from = 0
    let to = len
    if (ends) {
      if (root.id === ends.startId) from = Math.max(0, Math.min(ends.startOff, len))
      else if (root.id === ends.endId) to = Math.max(0, Math.min(ends.endOff, len))
    }
    if (from >= to) continue
    out.push({ id: root.id, content: spliceRuns(root.content, from, to, []) })
  }
  return out
}

/**
 * 一次结构移动的**落点**：父块 ＋ 在目标兄弟列表里的**最终**下标。
 *
 * 下标口径定成「把自己摘掉之后的位置」，不是「摘之前它排第几个」：
 * 同列表内前后挪动时两种口径差一格，而落点只能有一个真相 ——
 * 缩进、反缩进、上下换位、拖拽四条入口都从这里取数（`applyMove` 与 `tx.move`
 * 按同一口径插），否则同一个动作在不同入口上会落到不同位置。
 */
export interface MovePlan {
  parentId: string | null
  index: number
}

/**
 * 按落点挪一块（**直写路径**；有事务入口时用 `tx.move`，落点同样由本文件的 `*Move` 算）。
 *
 * ⚠️ 先摘再插，且「摘之后才夹取下标」：`plan.index` 是最终位置，
 *    同列表里往后挪时不需要调用方自己减一。
 * ⚠️ **自己不能移进自己的子树**：先摘再找父块，会把父块跟着一起摘掉 ——
 *    摘完才发现找不到就太晚了，所以进门先判。
 */
export function applyMove(doc: Doc, id: string, plan: MovePlan): boolean {
  const loc = locate(doc, id)
  if (!loc) return false
  const parent = plan.parentId === null ? null : locate(doc, plan.parentId)?.block
  if (plan.parentId !== null && !parent) return false
  if (parent && (parent.id === id || hasDescendant(doc, id, parent.id))) return false
  const from = siblingsOf(doc, loc.parent)
  removeAt(from, loc.index)
  const to = parent ? parent.children : doc.roots
  insertAt(to, loc.block, plan.index)
  return true
}

/**
 * 缩进的落点：前兄弟的最后一个孩子（tab）。
 *
 * 前一块**声明不许有子块**（占位型块）⇒ 没有落点。
 * 判据落在写路径入口：只把 UI 上的「缩进」灰掉挡不住命令面板与拖拽的另一条路。
 */
export function indentMove(doc: Doc, id: string): MovePlan | null {
  const loc = locate(doc, id)
  if (!loc) return null
  // 前兄弟须是活块：段尾＋把新块插在原始末尾（可能在已删块之后），拿已删块当父会整笔抛错
  const prev = prevLiveSibling(doc, loc)
  if (!prev) return null
  if (typeDeclOf(prev).children === 'none') return null
  // 段落是叶子（Markdown 段落不能装块）：想缩进到它下面，须先显式「转为列表项」
  if (styleOf(prev) === 'p') return null
  return { parentId: prev.id, index: prev.children.length }
}

/** 缩进：变前兄弟的最后一个孩子（tab） */
export function indentBlock(doc: Doc, id: string): boolean {
  const plan = indentMove(doc, id)
  if (!plan || !applyMove(doc, id, plan)) return false
  // 刚缩进进去的那一块必须看得见，否则用户以为它被吞了
  unfoldBlock(doc, plan.parentId!)
  return true
}

/**
 * 「父块的下一兄弟位」：从这一块向上跳一层时该落的槽。
 *
 * 两件事共用它：在父块那一层插入新块（⌥↵）与反缩进搬当前块（shift+tab）——
 * 同一个层、同一个位置，区别只在前者 `tx.insert` 新块、后者 `tx.move` 自己。
 * 一条判据写一处，两个动作不许各算各的。
 *
 * ⚠️ 父块自己就是装载根时没有落点：窗口的 `roots` 不是森林的根，插/搬过去
 *    会得到「看得见、写不回去」的块——刷新就消失。与 `canOutdent` 同源。
 */
export function parentSiblingSlot(doc: Doc, id: string): MovePlan | null {
  const loc = locate(doc, id)
  if (!loc || !loc.parent) return null
  const parentLoc = locate(doc, loc.parent.id)
  if (!parentLoc || !parentLoc.parent) return null
  return { parentId: parentLoc.parent.id, index: parentLoc.index + 1 }
}

export function outdentMove(doc: Doc, id: string): MovePlan | null {
  return parentSiblingSlot(doc, id)
}

/** 取消缩进：变父的下一个兄弟（shift+tab） */
export function outdentBlock(doc: Doc, id: string): boolean {
  const plan = outdentMove(doc, id)
  return plan ? applyMove(doc, id, plan) : false
}

/** 上下换位的落点：同层相邻兄弟（mod+shift+↑/↓） */
export function siblingMove(doc: Doc, id: string, delta: -1 | 1): MovePlan | null {
  const loc = locate(doc, id)
  if (!loc) return null
  // 邻居须是活块（与缩进同一条判据）；落点下标仍是原始列表位——摘掉自己后插到
  // 邻居的原始位：向上正好落在它之前、向下正好落在它之后（两种落地语义一致）
  const target = delta < 0 ? prevLiveSibling(doc, loc) : nextLiveSibling(doc, loc)
  if (!target) return null
  return { parentId: loc.parent?.id ?? null, index: siblingsOf(doc, loc.parent).indexOf(target) }
}

/**
 * **一组同层相邻兄弟**整体上/下移一格时的落点邻块。
 *
 * 「上移/下移」只对兄弟序有定义：跨父的一批块没有共同的「上一格」，
 * 猜一个父会把它们从各自的家里拽出来——那是拖拽的语义，不是挪一格的语义。
 * ⇒ 只有「同一个父 ＋ 兄弟下标连续」才算一个 run；段根（没有父）不参与。
 *
 * 返回的是**落点**（邻块 ＋ before/after），搬移仍走 `moveBlocksTo` 那条 run 管道：
 * 同一份落点算法，不在这里发明第二套下标。
 */
export function runShiftTarget(
  doc: Doc,
  ids: readonly string[],
  dir: -1 | 1,
): { targetId: string; zone: 'before' | 'after' } | null {
  const uniq = [...new Set(ids)]
  if (uniq.length === 0) return null
  const locs = uniq.map((id) => locate(doc, id))
  if (locs.some((l) => !l)) return null
  const parent = locs[0]!.parent
  if (!parent) return null
  const pid = parent.id
  if (!locs.every((l) => l!.parent?.id === pid)) return null
  // 连续性与邻居都按活兄弟序：原始下标里夹着已删块时，一批可见连续的块不能判成不连续
  const live = siblingsOf(doc, parent).filter((b) => !isDeleted(b))
  const liveIndexOf = new Map(live.map((b, i) => [b.id, i]))
  const indices = uniq
    .map((id) => liveIndexOf.get(id))
    .sort((a, b) => (a ?? -1) - (b ?? -1))
  if (indices.some((i) => i === undefined)) return null
  for (let i = 1; i < indices.length; i++) {
    if (indices[i] !== indices[i - 1]! + 1) return null
  }
  if (dir < 0) {
    const prev = live[indices[0]! - 1]
    return prev ? { targetId: prev.id, zone: 'before' } : null
  }
  const next = live[indices[indices.length - 1]! + 1]
  return next ? { targetId: next.id, zone: 'after' } : null
}

/**
 * 结构移动的落点是否还在**这一份装载的文档**之内。
 *
 * 查询结果/镜像的 `doc.roots` 是**结果集**（命中／源块），不是整片森林：
 *   · 根本身不能搬（根列表是派生的，搬走/缩进/换位都会改变结果集）；
 *   · 落点必须能在本视图里找到（反缩进到根的父亲、移动到窗口外都会在这里失败）。
 *
 * **外部源**（跨编辑器拖来的块：store 里有、本 doc 里没有）不动本视图的序，
 * 守卫只剩落点：落点行在本 doc 里就是真实结构位——doc 根的兄弟位在
 * `dropMoveExternal` 已折成 inside，`tx.move` 写的是全局。拒它就是把
 * 「正文拖进窗口」变成提示照说、松手没反应；插引用那条门（`insertRefDrop`）
 * 对外部源早就是这个口径（只查落点），这里补齐同一份答案。
 *
 * 纯判据，不碰 DOM：编辑器在 `structuralScope === 'roots'` 时用它把门，
 * 命令层与拖拽共用同一个答案。
 */
export function moveStaysInside(doc: Doc, id: string, plan: MovePlan): boolean {
  const loc = locate(doc, id)
  if (!loc) return plan.parentId !== null && locate(doc, plan.parentId) !== null
  if (loc.parent === null) return false
  if (plan.parentId === null) return false
  return locate(doc, plan.parentId) !== null
}

/** 复制块（含子树）：返回新块 id */
export function duplicateBlock(doc: Doc, id: string): string | null {
  const loc = locate(doc, id)
  if (!loc) return null
  const { block } = cloneSubtree(loc.block)
  insertAt(siblingsOf(doc, loc.parent), block, loc.index + 1)
  normalizeSubtreeOrds(block)
  return block.id
}

/**
 * 删除块（含子树）—— **原位软删**：写 `_deletedAt` 标记，块带着整棵子树留在原位。
 *
 * 为什么不再「摘出去」：回收站若是第二个存放处，「树里一份、回收站一份」就是两处状态；
 * 落库时也变成两种行形状。标记留在块上，遍历（`walkForest`）默认不进被删子树，
 * 所有读路径一致地看不见它；恢复 ＝ 摘掉标记，块回到原位。
 *
 * ⚠️ 只标记**操作根**：子树跟着根一起不可见（继承），后代不各写一份标记——
 *    否则恢复时要逐个摘标记，漏一个就少一块。
 */
export function removeBlock(doc: Doc, id: string): boolean {
  const loc = locate(doc, id)
  if (!loc) return false
  loc.block.props = { ...(loc.block.props ?? {}), [DELETED_AT_PROP]: Date.now() }
  return true
}

/**
 * **派生回收站**：库里所有带删除标记的块（都是被删子树的**操作根**，先序）。
 *
 * 它不是一份存储：没有第二个「块的家」，这个清单每次从森林现算。
 * 恢复 ＝ 摘掉那块的标记（`Tx.restore`），块回到原位。
 */
export function trashOf(forest: readonly Block[]): Block[] {
  const out: Block[] = []
  walkForest(
    forest,
    (b) => {
      out.push(b)
    },
    { includeDeleted: true },
  )
  return out.filter(isDeleted)
}

/**
 * 拖拽落点的**原始坐标**：真实列表里的插入下标 ＋ 「移动时会摘掉自己」那一格。
 *
 * 同一个落点有两种消费，差别只有一处：
 *   · **移动**（普通拖）—— 先把自己摘掉再插，于是自己原来排在落点前时下标要减一格；
 *   · **新插**（⌥ 拖＝引用）—— 一个块都不摘，下标就是这里给的原始值。
 *
 * 为什么把差异收成一个位而不是各算一遍：`MovePlan.index` 是「摘掉自己之后」的口径
 * （缩进／反缩进／换位／拖拽四条入口共用），复制一份「不摘自己」的判据必然在
 * 自环、占位型块、段根这些守卫上漂移 —— 而漂移的表现是「落点和悬停高亮差一行」。
 */
interface DropAnchor {
  parentId: string | null
  /** 真实列表里的插入下标（还没摘掉自己） */
  index: number
  /** 移动时会摘掉自己、且这一摘让插入点前移一格 */
  removed: 0 | 1
}

/**
 * 拖拽落点的共同判据（before/after/inside；`targetId === null` 表示落在空白处）。
 *   · 空白处 ⇒ 放进**最后一个根**，不推到森林顶层 ——
 *     一个不属于任何 section 的根在视图里没有容身处（`roots` 是装载单位，不是兄弟位）；
 *   · 目标是**声明不许有子块**的类型（占位型块）⇒ 落进它里面不成立；
 *     before/after 仍允许：那只是插在它旁边，不需要它容纳任何东西。
 */
function dropAnchorOf(
  doc: Doc,
  id: string,
  targetId: string | null,
  pos: 'before' | 'after' | 'inside',
): DropAnchor | null {
  const loc = locate(doc, id)
  if (!loc) return null
  if (targetId === null) {
    const root = doc.roots[doc.roots.length - 1]
    if (!root || typeDeclOf(root).children === 'none') return null
    const same = loc.parent?.id === root.id
    return { parentId: root.id, index: root.children.length, removed: same ? 1 : 0 }
  }
  if (id === targetId) return null
  if (hasDescendant(doc, id, targetId)) return null
  const tgt = locate(doc, targetId)
  if (!tgt) return null
  if (pos === 'inside') {
    if (typeDeclOf(tgt.block).children === 'none') return null
    return { parentId: tgt.block.id, index: tgt.block.children.length, removed: 0 }
  }
  const sameList = (loc.parent?.id ?? null) === (tgt.parent?.id ?? null)
  const removed = sameList && loc.index < tgt.index ? 1 : 0
  return { parentId: tgt.parent?.id ?? null, index: tgt.index + (pos === 'after' ? 1 : 0), removed }
}

/**
 * 拖拽的落点（before/after/inside；`targetId === null` 表示落在空白处）。
 *
 * 拖拽与键盘移动共用 `applyMove`／`tx.move` 的**最终下标**口径；这里只算「落在哪」：
 * 同列表里自己排得比目标前 ⇒ 摘掉自己之后目标前移一格（`removed`）。
 */
export function dropMove(
  doc: Doc,
  id: string,
  targetId: string | null,
  pos: 'before' | 'after' | 'inside',
): MovePlan | null {
  const a = dropAnchorOf(doc, id, targetId, pos)
  if (!a) return null
  // 段落不装子块：落点最后落在 p 下就拒绝（入口会先问一次「转为列表项并继续」）
  const parent = a.parentId !== null ? locate(doc, a.parentId)?.block : undefined
  if (parent && styleOf(parent) === 'p') return null
  return { parentId: a.parentId, index: a.index - a.removed }
}

/**
 * 悬停期的**可落性预告**：这次落手会不会被落点判据拒绝。
 *
 * 为什么要有它：落手被拒是静默的（守卫返 false，一个块都不动），而悬停期已经把
 * 提示与高亮画出来了——「提示说能落、松手没反应」比「一开始就说落不了」伤得多。
 * ⇒ 悬停（提示／高亮／光标）与落手读**同一份判据**：这里返 true 的格子，悬停期
 *    就不当落点（不 preventDefault ⇒ 无提示、无高亮，浏览器自己画禁行光标）。
 *
 * 只回答**本 doc 内**的源；外部源（store 里有、doc 里没有）的守卫在
 * `dropMoveExternal`／插引用那支，这里不替它们表态。
 */
export function dropRefused(
  doc: Doc,
  id: string,
  targetId: string | null,
  pos: 'before' | 'after' | 'inside',
): boolean {
  // 目标不在这一份 doc 里 ⇒ 两支落手（doc 内／跨容器）都进不去（插引用的守卫同一条）：
  // 典型是拖到挂载区／镜像岛的地盘——那个编辑器接住了悬停，但它的 doc 里没有这一行。
  // 悬停期就不许诺，不然「提示照说、松手没反应」。
  if (targetId !== null && !locate(doc, targetId)) return true
  if (!locate(doc, id)) return false
  const a = dropAnchorOf(doc, id, targetId, pos)
  if (!a) return true
  // 段根（页／天）的 before/after 会造出一个没有家的兄弟：两支落手（移动／插引用）都拒
  return a.parentId === null
}

/**
 * **在拖拽落点新插一块**时的下标（⌥ 拖＝插一枚引用）。
 *
 * 与 `dropMove` 是同一份判据、同一个落点，只少「摘掉自己」那一格：这里一个块都不搬，
 * 所以原始坐标就是最终下标。被拖块自己仍留在原处 —— 它原来占的那一格不会让位。
 *
 * ⚠️ 不能拿 `dropMove` 的结果直接插：那个下标是「摘掉自己之后」的口径，
 *    同列表里自己排在落点前时，插出来的新块会落在**悬停高亮的上面**一行（差一格）。
 */
export function dropInsertSite(
  doc: Doc,
  id: string,
  targetId: string | null,
  pos: 'before' | 'after' | 'inside',
): MovePlan | null {
  const a = dropAnchorOf(doc, id, targetId, pos)
  if (!a) return null
  const parent = a.parentId !== null ? locate(doc, a.parentId)?.block : undefined
  if (parent && styleOf(parent) === 'p') return null
  return { parentId: a.parentId, index: a.index }
}

/**
 * 跨容器拖拽的落点：被拖块**不在这份 doc 里**（从正文拖进侧槽窗口、从一张卡拖进另一张）。
 *
 * store 是共享的，`tx.move` 按 id 写全局——所以这里只算「落在哪」，被拖块本体由
 * 调用方从 store 现取（`dragged`）。三条守卫与 doc 内路径各归各位：
 *   · 自环走**被拖块自己的子树**：目标可能是「显示着被拖块后代的卡」（卡根＝它的子块），
 *     doc 级查不到这条边，必须用 store 那份查；
 *   · 目标是 doc 根（窗口卡的根行）⇒ before/after 折算成「进它里面」——它的 doc 内
 *     父亲是 null 但真实父亲在别处，给它造兄弟会插到森林顶层；
 *   · 外部位移没有 shift：被拖块不在目标列表里，摘掉自己不会让目标前移。
 */
export function dropMoveExternal(
  doc: Doc,
  dragged: Block,
  targetId: string | null,
  pos: 'before' | 'after' | 'inside',
): MovePlan | null {
  if (targetId !== null) {
    if (dragged.id === targetId) return null
    if (descendants(dragged).some((b) => b.id === targetId)) return null
  }
  return dropInsertSiteExternal(doc, targetId, pos)
}

/**
 * 外部**引用**的落点：被引用的源不搬动，只按目标位置算。
 *
 * 与 `dropMoveExternal` 的差别只剩「不查源子树」——引用是一条边，不是包含结构；
 * 库文档正开着时把它的目录行拖回自己正文里，源就在这份 doc 的根上，不该被搬动守卫误杀。
 */
export function dropInsertSiteExternal(
  doc: Doc,
  targetId: string | null,
  pos: 'before' | 'after' | 'inside',
): MovePlan | null {
  if (targetId === null) {
    const root = doc.roots[doc.roots.length - 1]
    if (!root || typeDeclOf(root).children === 'none' || styleOf(root) === 'p') return null
    return { parentId: root.id, index: root.children.length }
  }
  const tgt = locate(doc, targetId)
  if (!tgt) return null
  if (pos === 'inside') {
    if (typeDeclOf(tgt.block).children === 'none' || styleOf(tgt.block) === 'p') return null
    return { parentId: tgt.block.id, index: tgt.block.children.length }
  }
  if (!tgt.parent) {
    // doc 根（如窗口卡的根行）没有「兄弟位」可给：before/after 的意图只能是「进它里面」。
    // 事件层对无孩子目标的 inside 也会折算成 after 传过来，这里一并收进 inside。
    if (typeDeclOf(tgt.block).children === 'none' || styleOf(tgt.block) === 'p') return null
    return { parentId: tgt.block.id, index: tgt.block.children.length }
  }
  if (styleOf(tgt.parent) === 'p') return null
  return { parentId: tgt.parent.id, index: tgt.index + (pos === 'after' ? 1 : 0) }
}

/** 含软删的树里找块与祖先态（拖拽恢复和原位恢复共用这份含删定位） */
type DeletedPlacement = {
  parentId: string | null
  index: number
  block: Block
  deletedAncestor: boolean
}

function placementIncludingDeleted(
  forest: readonly Block[],
  id: string,
): DeletedPlacement | null {
  let hit: DeletedPlacement | null = null
  walkForest(
    forest,
    (b, ctx) => {
      if (b.id !== id) return
      hit = {
        parentId: ctx.parent?.id ?? null,
        index: ctx.index,
        block: b,
        deletedAncestor: ctx.path.slice(0, -1).some(isDeleted),
      }
      return false
    },
    { includeDeleted: true },
  )
  return hit
}

/** 原位恢复只允许目标自带删除标记且祖先都可见。 */
export function canRestoreAtOrigin(forest: readonly Block[], id: string): boolean {
  const placement = placementIncludingDeleted(forest, id)
  return placement !== null && isDeleted(placement.block) && !placement.deletedAncestor
}

/**
 * 回收站拖拽的落点：**先恢复再移到落点**（被拖块此刻在树上、带删除标记）。
 *
 * 落点判据与跨容器拖拽共用 `dropMoveExternal`（同一套 before/after/inside、
 * 自环/子树、占位型类型守卫）；只多两条：
 *   · 它确实还在回收站里——普通块不能借这条路径，已恢复/已清除的 id 不悄悄退化成移动；
 *   · 被拖块仍在目标父的兄弟表里（原位软删）：恢复后再 `tx.move` 会先摘掉它，
 *     同列表且它排在落点前时下标要减一（与 `dropMove` 的 `removed` 同一格）。
 */
export function dropRestoreMove(
  doc: Doc,
  dragged: Block,
  targetId: string | null,
  pos: 'before' | 'after' | 'inside',
): MovePlan | null {
  if (!isDeleted(dragged)) return null
  const plan = dropMoveExternal(doc, dragged, targetId, pos)
  if (!plan) return null
  const from = placementIncludingDeleted(doc.roots, dragged.id)
  if (from && from.parentId === plan.parentId && from.index < plan.index) {
    return { parentId: plan.parentId, index: plan.index - 1 }
  }
  return plan
}

/** 拖拽挂载：把 id 挂到 target 的 before/after/inside（自带循环守卫） */
export function moveBlockTo(doc: Doc, id: string, targetId: string, pos: 'before' | 'after' | 'inside'): boolean {
  const plan = dropMove(doc, id, targetId, pos)
  if (!plan || !applyMove(doc, id, plan)) return false
  if (pos === 'inside') unfoldBlock(doc, targetId)
  return true
}

/**
 * 折叠态的读写都在 `doc.folded` 上（**折叠表属于文档，不属于块**）。
 *
 * 只记「收起的」：`true` 在表里、展开就是从表里删掉。这样默认态（全展开）不需要任何存储，
 * 而「块被删掉后残留的 id」只是一条没人读的键，不会让树显示错误。
 */
export function isFolded(doc: Doc, id: string): boolean {
  return focusExempt(doc, id) ? false : doc.folded?.[id] === true
}

/**
 * 这一块**在聚焦豁免里**吗：这一屏只剩它一个根，而且用户还没在聚焦期间显式折过它。
 *
 * 判据只在「这一屏真的只有它」时成立：`focusRootId` 是装载时记下的，
 * 而根集合可能之后变多（日记流下滚追加）——那时它已经不再是整屏的内容。
 */
function focusExempt(doc: Doc, id: string): boolean {
  const focus = doc.focusRootId
  return Boolean(focus) && focus === id && doc.focusRootOpen === true && doc.roots.length === 1 && doc.roots[0]!.id === focus
}

/**
 * **这一屏里真正生效的折叠表**（渲染、Enter 落点、可见行都读这一份，不直接读 `doc.folded`）。
 *
 * 只有一条差：`focusRootId`（这一屏的聚焦根）**自己不折** —— 聚焦就是「只看这一块」，
 * 把这一块收起来等于把整屏收成一行（而且折起来的块被聚焦时，子树不产出可见行，
 * 看起来像「点了没反应」）。退出聚焦（换成别的装载）时这一位自然不在，
 * 那一块回到原来的折叠态 ⇒ 不需要记快照。
 *
 * ⚠️ 这里**不改** `doc.folded`：聚焦只是「这一屏怎么看」，不是「用户改了折叠」。
 * ⚠️ 用户在聚焦期间显式折它 ⇒ `writeFold` 清掉 `focusRootOpen`，以这次为准。
 */
export function foldStateOf(doc: Doc): FoldState {
  const folded = doc.folded ?? {}
  const focus = doc.focusRootId
  if (!focus || !focusExempt(doc, focus) || folded[focus] !== true) return folded
  const next = { ...folded }
  delete next[focus]
  return next
}

/**
 * 这一屏的聚焦根（装载形状推出来的）：只有一个根 ⇒ 它就是整屏的内容。
 *
 * 判据落在**装载形状**上，不是某个入口的意图：点块标 zoom、打开页、翻日单日、
 * 单根查询块都归这一条；日记流（多段）不受影响（收起一天只是收起那一天）。
 */
export function focusRootOf(roots: readonly Block[]): string | undefined {
  return roots.length === 1 ? roots[0]!.id : undefined
}

/**
 * 这一行下面有没有**可收起的东西**：子块，或查询块的结果视图（身体），或露面行的身体。
 *
 * 查询块没有 `children`（命中不是子块），但它有身体；折叠它折的是**结果视图**。
 * 露面行同理——它的身体是「源在这一张看法下的身体」（镜像的子树／投影的结果视图），
 * 严格说「那格身体可不可折」是渲染层的事（这一表面画不画它）；写入口只要回答
 * 「下面有没有一格可藏的东西」，别让折叠表记一个不存在的事实。
 * 这条判据只回答「能不能折」，不回答「画在哪」（正文内联／段根／右槽窗口分别由渲染层决定）。
 */
export function hasFoldable(b: Block | undefined): boolean {
  // 折叠的意义是「把这一行下面的东西藏起来」：子块与身体都算。
  // 身体判据走 `hasBody`（它的清单在 `bodyKindOf`）——与渲染层 `bodyFoldable`
  // 同一份清单，否则会出现「视图说有身体、模型说不许折」。
  return Boolean(b && (hasLiveChildren(b) || hasBody(b)))
}

/**
 * 写折叠态 —— **只有有子块或身体（查询结果视图）的块才可能有折叠态**。
 *
 * 为什么这条判断放在写入口、而不是每次渲染再过滤一遍：
 * 折叠的意义是「把这一行下面的东西藏起来」。既没有子块也没有身体的块没有可藏的，
 * 标成折叠就是**记录了一个不存在的事实** —— 块标画出折叠环（「这里收着东西」），
 * 点开却什么都没有。而这条记录还会被存进设备状态的折叠表里，跟着跑到下一次打开。
 *
 * ⇒ 入口防：`v === true` 且既无子块也无身体 ⇒ 不记（保持「全展开」这个默认态）。
 *    `v === false` 永远放行：展开是用来**清**的，不该被同一条判断挡住。
 *
 * ⚠️ **显式折这一屏的聚焦根 ⇒ 以这次为准**：聚焦期间它默认展开（见 `foldStateOf`），
 *    用户偏要折它时不能既写折叠表又被豁免掉（那会「点了没反应」）。
 *    所以这里顺手清掉 `focusRootOpen`：这次折叠当场生效，同一屏之后的重装也保持。
 */
function writeFold(doc: Doc, id: string, v: boolean): void {
  if (v && !hasFoldable(locate(doc, id)?.block)) return
  if (v && doc.focusRootId === id) delete doc.focusRootOpen
  const folded = { ...(doc.folded ?? {}) }
  if (v) folded[id] = true
  else delete folded[id]
  doc.folded = folded
}

/** 展开一块（结构操作「顺手展开」的统一入口：拆块／插入子块／缩进／拖进去都要它） */
export function unfoldBlock(doc: Doc, id: string): void {
  if (isFolded(doc, id)) writeFold(doc, id, false)
}

export function setCollapsed(doc: Doc, id: string, v: boolean): boolean {
  const loc = locate(doc, id)
  if (!loc) return false
  writeFold(doc, id, v)
  return true
}

/**
 * 折 / 展**该块自己**（折叠三角、`mod+.`）。
 *
 * ⚠️ **既无子块也无身体 ⇒ `false`**（什么都没变）：折叠是「把这一行下面的东西藏起来」，
 *    查询块的身体是结果视图，同样可折；两样都没有就没有这个动作。
 *    返回 `false` 让调用方跳过重渲染 —— 否则点一下会白画一屏，而屏幕上没有任何变化。
 */
export function toggleCollapsed(doc: Doc, id: string): boolean {
  const loc = locate(doc, id)
  if (!loc || !hasFoldable(loc.block)) return false
  writeFold(doc, id, !isFolded(doc, id))
  return true
}

/* ------------------------------------------- 身体折叠（第二层） */

/**
 * **身体自己收起来了没有**（`bodyFolded` 那一张表）。
 *
 * 与 `isFolded` 分开：`folded` 说「这一行下面整片收起来」（身体 ＋ 子块），
 * 这一位只说「身体那一格收起来」。有身体的块下面有两层，一颗位表达不了两个事实。
 *
 * 聚焦豁免与 `isFolded` 同一条：这一屏只剩它一个根时，把身体收起来等于把整屏收成
 * 一行标题 —— 与「折了聚焦根」是同一种「点了没反应」。
 */
export function isBodyFolded(doc: Doc, id: string): boolean {
  return focusExempt(doc, id) ? false : doc.bodyFolded?.[id] === true
}

/**
 * **身体此刻看得见吗** —— 两个位都为假才看得见。
 *
 * 所有画身体的读路径都该问这一条，而不是各读一个位：整片收起当然也收起身体，
 * 只读 `bodyFolded` 会让「三角折了容器、身体还挂着」。
 */
export function bodyVisible(doc: Doc, id: string): boolean {
  return !isFolded(doc, id) && !isBodyFolded(doc, id)
}

/**
 * 写「只收身体」这一位 —— 与 `writeFold` 同一条入口防：
 * **没有身体的块不记这个事实**（记了就是一块永远点不开的空壳），`v === false` 永远放行。
 *
 * ⚠️ 显式收身体时同样清掉 `focusRootOpen`：聚焦期间这一位默认被豁免，
 *    不清就等于「点了没反应」（与 `writeFold` 同一条理由）。
 */
function writeBodyFold(doc: Doc, id: string, v: boolean): void {
  const b = locate(doc, id)?.block
  if (v && (!b || !hasBody(b))) return
  if (v && doc.focusRootId === id) delete doc.focusRootOpen
  const next = { ...(doc.bodyFolded ?? {}) }
  if (v) next[id] = true
  else delete next[id]
  doc.bodyFolded = next
}

export function setBodyCollapsed(doc: Doc, id: string, v: boolean): boolean {
  const loc = locate(doc, id)
  // 展开永远放行（展开是用来清的）；收起要求这一块真有身体
  if (!loc || (v && !hasBody(loc.block))) return false
  writeBodyFold(doc, id, v)
  return true
}

/**
 * **折 / 展这一块的身体**（行头那颗按钮的唯一动作）。
 *
 * 动作定义成「**让身体可见**」而不是「翻一位」：身体看得见 ⇒ 收起来（写 `bodyFolded`）；
 * 身体已经看不见（不论是被 `folded` 还是 `bodyFolded` 藏的）⇒ **两个位一起清**，
 * 一次点击就把身体拿回来。这样按钮的图标方向永远诚实，也不会出现「按了没反应」。
 *
 * ⚠️ 不碰子块：`folded` 只在「已经收着、这次要展开」时才被清 —— 收身体的这一下
 *    从不写 `folded`，所以有子块的代码块折身体时子块照常在上面。
 * ⚠️ **聚焦根豁免照 `writeFold` 那条**：聚焦期间它默认展开（`isBodyFolded` 恒假），
 *    但用户显式收它 ⇒ 以这次为准 —— `writeBodyFold` 顺手清掉 `focusRootOpen`，
 *    这一下当场生效。否则「点了没反应」。
 */
export function toggleBodyCollapsed(doc: Doc, id: string): boolean {
  const loc = locate(doc, id)
  if (!loc || !hasBody(loc.block)) return false
  if (bodyVisible(doc, id)) {
    writeBodyFold(doc, id, true)
  } else {
    // 两个位都清：身体可能是被「整片收起」藏起来的，只清一位等于没动
    writeFold(doc, id, false)
    writeBodyFold(doc, id, false)
  }
  return true
}

/**
 * **折 / 展一个块的全部直接子块**。
 *
 * 与 `toggleCollapsed` 的分工（这条边界是「点线 ≠ 点三角」的落点）：
 *   · `toggleCollapsed`        —— 折**该块自己**（折叠三角、`mod+.`）；
 *   · `toggleChildrenCollapsed` —— 折它的**直接子块**（点导轨段；**不递归、不动自己**）。
 *
 * 判据（为什么默认折「直接子块」而不是「自己」）：
 *   · **折子块，父块自己不折** ⇒ 父块的导轨段仍画在那些「已折叠但仍可见」的子块行上，
 *     同一 x 再点命中**同一个目标**，「再点展开」才成立；
 *   · 折自己则会让指向它的段随宿主行一起消失，同位置换成别的祖先 ⇒ 点第二下变成折别人。
 *   · 「折整棵子树」（递归）留作 `⌥+点线`，不占默认语义。
 *
 * ⚠️ **判定必须按整组**：一组里只要还有开着的，这次就是「折」。
 *    逐个取反会让「一半折一半开」的组点一次之后仍是半折半开。
 *
 * ⚠️ **整组只看「有子块的成员」**：叶子没有可折的东西，写不进折叠态（见 `writeFold`）。
 *    若把它们算进「还有开着的」，判定就会**永远**认为组没折完 —— 点一下之后再也展不开。
 *
 * ⚠️ **可折的判据与写入口共用同一份**（`hasFoldable`）：有子块**或**有身体（查询结果视图／
 *    露面身体）都算。曾经这里写的是 `hasLiveChildren` —— 于是「点父块的线」只折了有子块的
 *    兄弟，**查询块那一格不动**，而用户看到的是「同一组里有的折了、有的没折」。两份判据
 *    分开写必然漂移：`writeFold` 那边早就把身体算进去了。
 *
 * @returns 本次意图：`true` ＝ 折了，`false` ＝ 展了；
 *          **没有可折叠的成员 ⇒ `null`**（调用方据此拒绝：不记撤销、不重画）
 */
export function toggleChildrenCollapsed(doc: Doc, id: string): boolean | null {
  const loc = locate(doc, id)
  if (!loc) return null
  const foldable = liveChildren(loc.block).filter((c) => hasFoldable(c))
  if (foldable.length === 0) return null
  const anyOpen = foldable.some((c) => !isFolded(doc, c.id))
  for (const c of foldable) writeFold(doc, c.id, anyOpen)
  return anyOpen
}

/* ------------------------------------------- 文本变更 → 区间粘性映射 */
