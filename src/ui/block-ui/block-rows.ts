/**
 * **一行的读态投影**：把「一个块连同它的子树」画成正文行（`.blk`），不建编辑器。
 *
 * 为什么必须走 `makeBlockEl` 而不是自己拼「缩进＋文字」：行是一份 DOM 契约
 * （`data-depth`／`.left`／`--depth`／身体回调）。第二套行渲染器的下场实测过两次——
 * 图片块的身体画不出来（只填了行），点进编辑时字号/行高/缩进全跳一档。
 *
 * **读态与编辑态是同一份行、同一批身体**：这里给静态投影，焦点进来时由宿主把
 * 同一块交给那台岛（`SurfaceEditor.editSubtree`）——两态同构是「不跳」的构造性
 * 保证。身体回调与岛吃**同一份面级缓存**（查询/自动化/定义体），跨「进编辑／
 * 退编辑」是搬家收养不是重建；代码壳由宿主面养**只读**份（写态必须经一台
 * 编辑器，岛里的代码壳才接写态）。凡画出来的件都必须是活的：折叠钮翻宿主的
 * 折表、语言徽章点开语言单——不给点了没反应的件。
 *
 * ⚠️ 这一层是**外来岛**（`data-edit-island`）：卡片长在外层编辑器的 DOM 里，
 *    行又带 `data-block-id`；不标岛的话，外层编辑器按 id 找行时会把这些只读行
 *    当成自己的行（同屏两份 DOM 按 id 撞车），重建时把它们摘走/换掉。
 *    标岛之后，外层的 `queryBlockEl`／`scanRowEls` 一律按 `closest(岛)` 排除它。
 *
 * 不接的件就是「这张面没有的东西」：折叠三角与 gutter 件**照画**，点击由宿主接
 * （`data-fold-for`／`data-check-for` 是契约）；块标也是把手，起拖/落点归卡片层。
 * 块标照画（它只是「这一行是谁」，行为归宿主）；身体照画（身体是块的一部分）。
 */
import { hasChildrenViewBody, makeDyeResolver, visibleRows, type BelowFields, type Block, type FindBlock, type FoldState, type GutterField } from '../../core/index.ts'
import { EDIT_ISLAND_ATTR, makeBlockEl, quoteCtxOf, type BlockAction } from '../../view/editor/block-dom.ts'
import type { TagActionControls } from '../../view/editor/field-affordance.ts'
import { bindRailHot } from '../../view/editor/rail-hot.ts'
import { projectFilteredRows, type RowFilterInput } from '../../view/editor/row-projection.ts'
import { drawMathBody } from '../../view/math-body.ts'
import { t } from '../../core/infra/msg.ts'

/** 一张卡最多画几行：行数上限是卡高策略（身体照画，超出收成一句实话） */
const ROWS_CAP = 40
/** 导出面没有卡片高度这回事：不设上限（null）时整棵子树都画进图里 */
type RowsCap = number | null

/** 会挂身体的回调：可返回回收函数（缓存型身体用它登记「延后一拍」的拆卸） */
type BodyMount = (block: Block, into: HTMLElement) => (() => void) | void

export interface BlockRowsDeps {
  tagActions?: TagActionControls
  /** 一行正文的投影（run/marks/引用/行内图）：与正文同一条路 */
  project: (block: Block, into: HTMLElement) => void
  /** 图片块的身体（装配层给：查地址、画 `<img>`、缺字节的占位） */
  assetBody: (block: Block, into: HTMLElement) => void
  /** 标签名现算（不传 ⇒ 不画标签槽） */
  find: FindBlock
  /** 模型父指针（正文染色查有效祖先链用）；省略时只在本次行集内建局部父表 */
  parentOf?: (id: string) => string | null | undefined
  /** 块下属性行（只给这一份装载的根：子行暂不派生）。省略＝这一面不画属性行 */
  below?: (blockId: string) => BelowFields | undefined
  /** 与 `below` 成对：没有投影器就不画，不拿空函数兜底 */
  propsLine?: (block: Block, data: BelowFields, into: HTMLElement) => void
  /** 「只收身体」的那张表（卡片把编辑期折起的身体带回读态；缺省＝全展开） */
  bodyFolded?: FoldState
  /**
   * **子树折叠**的那张表（卡片批量收起时只给根块置位：只画记录自己那一行）。
   * 与 `bodyFolded` 是两根轴：这张表收子块，那张表只收块自己的身体。
   */
  folded?: FoldState
  /**
   * 这一行的 gutter 件（`_uiPosition: block-left` 的字段）：**与编辑器同一份派生**
   * （调用方按整批算好）。省略 ⇒ 不画（只有没有森林的面才这样）。
   */
  gutter?: (blockId: string) => readonly GutterField[] | undefined
  /** 只读代码壳（宿主面养；点击归所在行——写态只存在于岛里） */
  codeBody?: BodyMount
  /** 查询体／自动化体／定义体：与岛**同一份面级缓存**（收养不重建） */
  viewBody?: BodyMount
  automationBody?: BodyMount
  defBody?: BodyMount
  /** 语言徽章（活的：点它换语言，同一条命令） */
  codeLangMenu?: (blockId: string, anchor: DOMRect, trigger: HTMLElement) => void
  /** 身体折叠钮（读态的件必须活）：点击归宿主——卡片翻自己的折表 */
  bodyAction?: (act: BlockAction, blockId: string) => void
  /** 读态图片工具条的“图内文字”：宿主接命令面（复制已识别文本／未识别则开面板） */
  ocrAction?: (blockId: string) => void
  /** 行筛选输入（与编辑器同一份投影逻辑）：在场 ⇒ 行集先按筛选收窄，再按 `rowsCap` 截断 */
  rowFilter?: RowFilterInput
  /**
   * 最多画几行（默认 `ROWS_CAP`）。`null` ＝ 不设上限：导出面要的是整棵子树，
   * 卡片要的是卡高策略——两处共用一份行渲染器，差别只在这一个参数。
   */
  rowsCap?: RowsCap
  /**
   * 只画这一块自己（子块行由别处画／不画）：与编辑器 `viewRootId` 同一语义
   * （`visibleRows` 把这一块的子块摘掉、hasChildren 判假）。导图的分支节点靠它
   * 只投这一块、同时保留自己的身体（身体是块自己的内容，不属子块行）。
   */
  viewRootId?: string
}

export interface BlockRows {
  el: HTMLElement
  /**
   * 这一屏挂过的身体的回收函数：**换 DOM 前调用方调一次**。缓存按「延后一拍」
   * 真拆，同一任务里被下一屏重新 open 的会取消拆卸——读态与岛共用实例由此成立。
   */
  dispose: () => void
}

export function renderBlockRows(block: Block, deps: BlockRowsDeps): BlockRows {
  /**
   * 有筛选时走编辑器同一份纯投影（临时展开传递命中在里面，不改这里的 folded）；
   * 没有时照旧 `visibleRows`。两条路的输出都不含 `hidden` 行。
   */
  const doc = {
    roots: [block],
    ...(deps.folded !== undefined ? { folded: deps.folded } : {}),
    ...(deps.viewRootId !== undefined ? { viewRootId: deps.viewRootId } : {}),
  }
  /**
   * 子块行让位（与编辑器 `withBody` 同一判据）：这一面真接了身体才让位，
   * 免得调用方各写一遍配对、漏一处就身体与子块行一起画。
   */
  const bodyHosts = deps.viewBody || deps.automationBody || deps.defBody ? hasChildrenViewBody : undefined
  const visible = deps.rowFilter
    ? projectFilteredRows(doc, deps.rowFilter, bodyHosts).rows
    : visibleRows(doc, bodyHosts ? { bodyHosts } : {}).filter((r) => !r.hidden)
  const cap = deps.rowsCap === undefined ? ROWS_CAP : deps.rowsCap
  const shown = cap === null ? visible : visible.slice(0, cap)
  const box = document.createElement('div')
  box.className = 'block-rows'
  // 外来岛：外层编辑器不许把这些只读行当成自己的行（见文件头）
  box.setAttribute(EDIT_ISLAND_ATTR, '1')
  // 读态面没有编辑器事件表，跨段悬停得自己接：否则悬停只亮被指着的那一段
  const offRailHot = bindRailHot(box)
  // 挂载回调的回收函数收进袋子：与编辑器 `EmbedBodies` 同一条纪律
  const bag: Array<() => void> = []
  const collect = (mount: BodyMount | undefined): BodyMount | undefined =>
    mount
      ? (b, into) => {
          const d = mount(b, into)
          if (d) bag.push(d)
        }
      : undefined
  const codeBody = collect(deps.codeBody)
  const viewBody = collect(deps.viewBody)
  const automationBody = collect(deps.automationBody)
  const defBody = collect(deps.defBody)
  const path: string[] = []
  const localParent = new Map<string, string>()
  const parentOf = deps.parentOf ?? ((id: string) => localParent.get(id) ?? null)
  const dyeOf = makeDyeResolver({ get: deps.find, parentOf })
  for (const r of shown) {
    const below = deps.below?.(r.block.id)
    // 预序行＋depth ⇒ 祖先链（引述竖线与导轨要它；与编辑器的 `ancestors` 同一口径）
    path.length = r.depth
    const ancestors = path.slice()
    if (r.depth > 0 && path[r.depth - 1]) localParent.set(r.block.id, path[r.depth - 1]!)
    path.push(r.block.id)
    const dyeColor = dyeOf(r.block)
    const gutter = deps.gutter?.(r.block.id)
    box.appendChild(
      makeBlockEl(r, (tx) => deps.project(r.block, tx), {
        tagActions: deps.tagActions,
        find: deps.find,
        dyeColor,
        assetBody: deps.assetBody,
        // 静态投影里的公式身体：只读；点击走宿主（卡片不把源浮层塞进每一格）
        mathBody: (b, into) => drawMathBody(b, into),
        ...(deps.folded !== undefined ? { folded: deps.folded } : {}),
        ...(deps.bodyFolded !== undefined ? { bodyFolded: deps.bodyFolded } : {}),
        ...(gutter !== undefined ? { gutter } : {}),
        ...(ancestors.length > 0 ? { ancestors } : {}),
        quoteCtx: quoteCtxOf(ancestors, deps.find),
        ...(below && deps.propsLine ? { below, propsLine: deps.propsLine } : {}),
        ...(codeBody ? { codeBody } : {}),
        ...(viewBody ? { viewBody } : {}),
        ...(automationBody ? { automationBody } : {}),
        ...(defBody ? { defBody } : {}),
        ...(deps.codeLangMenu ? { codeLangMenu: deps.codeLangMenu } : {}),
        ...(deps.bodyAction ? { bodyAction: deps.bodyAction } : {}),
        ...(deps.ocrAction ? { ocrAction: deps.ocrAction } : {}),
      }),
    )
  }
  if (cap !== null && visible.length > shown.length) {
    const more = document.createElement('div')
    more.className = 'block-rows-more'
    more.textContent = t('ui.block.rowsMore', { n: visible.length - shown.length })
    box.appendChild(more)
  }
  return {
    el: box,
    dispose: () => {
      offRailHot()
      for (const d of bag) d()
      bag.length = 0
    },
  }
}
