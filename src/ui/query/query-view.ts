/**
 * **视图宿主**：一个**拥有者**的「怎么看」这一层（center／mount 两种表面共用）。
 *
 * 三种源、一套壳（与 `core/view.ts` 的判据同一处）：
 *
 * | 源 | 抬头 | 正文 |
 * |---|---|---|
 * | **query**（查询块／local tab） | 名字 ＋ 条数 ＋ 「可能已过期」＋ 刷新 ＋ 视图切换 | 大纲＝一列命中；表格＝同一批命中 |
 * | **children**（普通块，激活了视图） | 条数 ＋ 视图切换 ＋ 新建一行 | 表格（直接子块＝行）；切回大纲就没有这一层 |
 * | **items**（收藏块） | 条数 ＋ 视图切换 ＋ 加一条 | 表格／卡片；没有大纲（它不是树） |
 *
 * 四条口径（为什么长这样）：
 *   · **配置在拥有者上**：这一层只经 `ViewOwnerStore` 读写，不知道配置住在
 *     `props._views` 还是 `_mounts` 还是 prefs —— 那正是本次重构要收口的东西。
 *   · **冻结只属于查询源，且冻结在**这一个实例**上**：成员与顺序只在「首次显示／条件变／
 *     上下文变／点刷新」时重算；内容按 id 现读（改字立即看得见）。**不写块、不进撤销。**
 *   · **它只出现在「被打开的那一段」**：查询块的命中、普通块的子块，都不在正文里再画一遍
 *     （正文那边由 `Doc.viewRootId` 让位）。
 *   · **同一个拥有者在两个表面各有一份冻结**：一个刷新，另一个仍是旧的 —— 那是表面状态，
 *     不是内容版本。
 *
 * ⚠️ 大纲分支的 DOM 类名（`.queryview-editor` 里一列 `.blk`）是既有断言的契约，不要改。
 */
import {
  openActionOf,
  aliasesOf,
  childrenRecords,
  evaluateQuerySpec,
  queryLimitOf,
  blockLabel,
  derivedPanelView,
  isDerivedTabId,
  resetTabSpec,
  displayNameOf,
  expandContexts,
  hasLiveChildren,
  axesFor,
  isEmptyWhere,
  isDeleted,
  isOwnEdit,
  isQueryBlock,
  flatten,
  belowFieldsFor,
  gutterFieldsFor,
  displayRowPropIds,
  listTableOf,
  propKindOf,
  propValueText,
  resolveRows,
  resolveFrozen,
  resolveBoundView,
  sourceOf,
  foldNewNamedRows,
  unfoldForContext,
  usesSelf,
  usesToday,
  needsForestWalk,
  resolveTodayBase,
  journalDate,
  journalDateLabel,
  isJournal,
  defaultDisplayPropsFor,
  propLabel,
  TAGS_COLUMN,
  CHILDREN_COLUMN,
  PAGE_COLUMN,
  viewsBroken,
  viewNameOf,
  VIEW_KIND_ICON,
  linePlaceholderOf,
  droppedFrom,
  freezeResult,
  frozenStale,
  specKeyOf,
  contextKey,
  viewOwnerKey,
  withRefFilter,
  readViewSet,
  mkBlock,
  setValue,
  todayISO,
  findByAlias,
  prop,
  COLOR_PROP,
  LANG_PROP,
  slicedSpec,
  maskIdsOf,
  quickFilterAtomId,
  quickFilterAtomText,
  quickFilterNodeLeafCount,
  systemQueryFieldLabel,
  filterNodeActive,
  filterOfSpec,
  groupsByStructure,
  quickFilterAtomIsUnder,
  fieldTableOf,
  readField,
  displayDeriveOf,
  liveRollupFace,
  type FieldTable,
  quickFilterCandidates,
  viewQuickFilterCandidates,
  structuralColumnsOf,
  structureGroupsOf,
  type StructureGroup,
  type Block,
  type BelowFields,
  type ClickMods,
  type FoldState,
  type RowDerive,
  type OpenAction,
  type BlockStore,
  type DeriveStamp,
  type CandidateLoadStep,
  type CandidateWindowRequest,
  type FrozenResult,
  type QueryContext,
  type QueryHit,
  type QueryNode,
  type QuerySpec,
  type QuickFilterAtom,
  type QuickFilterCandidates,
  type Source,
  storedKindsFor,
  type ViewBindingRef,
  type DerivedViewKind,
  type SortKey,
  type StoredViewKind,
  type ViewConfig,
  type ContextPlan,
  type GroupHead,
  type ViewOwnerData,
  type ViewOwnerRef,
  type ViewOwnerStore,
  type ViewRecord,
  type ViewSurface,
  type PropKind,
  RowWindow,
  type PagedRowStream,
  type RowPage,
} from '../../core/index.ts'
import { pasteTableCells } from './paste-columns.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { t } from '../../core/infra/msg.ts'
import { BlockEditor, type RowBodyOverrides, type Run } from '../../view/editor/editor.ts'
import { createRowBodyCache, type RowBody } from '../../view/editor/row-bodies.ts'
import { mountCodeBody } from '../../view/editor/code-body.ts'
import { mountCodeEditor, type CodeEditorHandle } from '../../view/editor/code-editor.ts'
import { chartKindLabel, type SqlPort } from './sql-port.ts'
import { isSqlQuerySpec } from '../../core/query/sql.ts'
import { CHART_KINDS, chartProblemsOf, readChartOptionValue, type ChartConfig, type ChartKind } from '../../core/query/sql-chart.ts'
import { chartSchemaOf, type ResultSchema } from '../../core/query/sql-schema.ts'
import { SqlQueryBody } from './sql-query-body.ts'
import type { WidgetPort } from '../../view/editor/code-projections/widget.ts'
import { inForeignIsland } from '../../view/editor/block-dom.ts'
import { withTagActions, type TagActionControls } from '../../view/editor/field-affordance.ts'
import { syncChildren } from '../../view/reconcile.ts'
import { DeferredFlush } from '../../view/editor/deferred-flush.ts'
import { renderIcon } from '../../view/icons.ts'
import { rowsMoving, whenRowsStill } from '../../view/row-motion.ts'
import { assetRefSummary, type AssetActivateDeps } from '../block-ui/asset-value.ts'
import { SurfaceEditor } from '../block-ui/surface-editor.ts'
import { EditableBlock } from '../block-ui/editable-block.ts'
import { mountTitleEditor, type TitleEditor } from '../block-ui/title-editor.ts'
import { renderBlockRows, type BlockRows } from '../block-ui/block-rows.ts'
import type { AssetSourceRequest, ConfirmRequest } from '../block-ui/properties.ts'
import { ViewSelection } from './view-selection.ts'
import { bindRowPick } from './row-pick.ts'
import { QueryTree, suggestRows, type ConditionDeps, type QueryTreeDeps, type TreeSuggestion } from './query-tree.ts'
import { PickBar, type PickAction } from './pick-bar.ts'
import { ContentHits, contentMatchesIn } from './content-hits.ts'
import { iconTool, paintIconTool, refreshTool } from '../chrome/icon-tool.ts'
import { RefFilterTool, type RefPage } from '../chrome/ref-filter-tool.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { renderArrange, type ArrangeModel } from '../views/arrange-panel.ts'
import { arrangeText, groupAxisOf, groupIcon, sortAxisOf } from '../views/arrange-model.ts'
import { groupedOrder, groupedPlan, outlineGroupsOf, toggleGroups } from '../views/outline-groups.ts'
import type { OptionsPart } from '../views/view-axes.ts'
import { foldAction, renderViewGrid, VIEW_CELLS, type ViewGridAction, type ViewGridSection } from '../views/view-grid.ts'
import { STRUCTURE_GROUP } from '../views/view-axes.ts'
import { scrollParentOf } from '../scroll.ts'
import { armArrivedIn } from '../motion.ts'
import {
  createViewOptionsPanel,
  makeViewOptionsDeps,
  type ViewOptionsArgs,
  type ViewOptionsPanel,
} from '../views/view-options.ts'
import { viewOptionsMenuRows } from '../views/view-options-menu.ts'
import { renderViewMenuPage } from '../views/view-menu-page.ts'
import { ViewCards } from '../views/view-cards.ts'
import { ViewColumns } from '../views/view-columns.ts'
import { ViewTabs } from '../views/view-tabs.ts'
import { ViewCalendar } from '../views/view-calendar.ts'
import { ViewMindmap, type MindmapRowsOpts } from '../views/view-mindmap.ts'
import { ViewListTable } from '../views/view-list-table.ts'
import { ViewTable, type TableNamePrompt, type TablePasteRequest } from '../views/view-table.ts'
import { ViewGrouped } from '../views/view-grouped.ts'
import type { OpenDirMenu } from '../chrome/dir-pick.ts'
import { datePicker } from '../overlay/date-picker.ts'
import { groupTitle } from '../overlay/group-titles.ts'
import type { Row } from '../overlay/layers.ts'

/**
 * 条件树开没开：**设备状态，不落盘、不进 KB**。
 *
 * 它回答「我此刻在看哪」，不是「这个查询是什么」——所以不进 `_query`/`_views`，
 * 也不为它造一格持久化。键按拥有者＋表面分：同一份查询在正文与侧窗可以各开各的。
 *
 * 默认只在**整屏打开一个查询**时展开：内联体／挂载栏／侧窗都是别人的身体，
 * 一进来就摊开条件会把正文或窄窗撑爆（结果区的「内容高、封顶一档」也会被条件树吃掉）。
 * 收起时只剩抬头那颗亮着的「筛选」，点它就地展开。
 */
const treeOpen = new Map<string, boolean>()

function surfaceDefaultsOpen(surface: ViewSurface, topLevel: boolean): boolean {
  // 整屏打开的查询（顶层、没有容器）⇒ 展开；内联体／挂载栏／侧窗都是别人的身体 ⇒ 收起
  return surface === 'center' || (surface === 'inline' && topLevel)
}

function treeKeyOf(owner: ViewOwnerRef, surface: ViewSurface): string {
  if (owner.kind === 'block') return `block:${owner.blockId}|${surface}`
  const host = owner.host.kind === 'block' ? owner.host.blockId : 'journal'
  return `tab:${host}:${owner.tabId}|${surface}`
}

function isTreeOpen(owner: ViewOwnerRef, surface: ViewSurface, topLevel: boolean): boolean {
  return treeOpen.get(treeKeyOf(owner, surface)) ?? surfaceDefaultsOpen(surface, topLevel)
}

/**
 * **外部把某一栏的条件树摊开**（挂载区「复制为查询栏」的手势：物化出新栏后
 * 直接进条件树，从「看条件」一步到「改条件」）。键与 ViewHost 同一份 store，
 * 所以新栏第一次画抬头时读到的就是摊开态。
 */
export function openQueryTreeFor(owner: ViewOwnerRef, surface: ViewSurface): void {
  treeOpen.set(treeKeyOf(owner, surface), true)
}

/**
 * **跨实例的冻结答案**：同一份条件＋上下文＋视图在这份库里的最后一次完整答案。
 *
 * 为什么需要：查询块／挂载栏一关一开就换一台 ViewHost；没有这份缓存就重新流候选，
 * 首帧只能是待定（或空）→ 真值，读起来就是闪一下。部分装载只缓存流到底的完整答案；
 * 键含换库代号，换库后旧条目不再命中（Map 有上限，旧条目顺带淘汰）。
 */
const FROZEN_CACHE_LIMIT = 32
const frozenCache = new Map<string, FrozenResult>()

function queryOptsOf(ctx: QueryContext): {
  selfId?: string
  excludeIds?: readonly string[]
  today?: string
} {
  return {
    ...(ctx.selfId !== undefined ? { selfId: ctx.selfId } : {}),
    ...(ctx.excludeIds !== undefined ? { excludeIds: ctx.excludeIds } : {}),
    ...(ctx.today !== undefined ? { today: ctx.today } : {}),
  }
}

function frozenKey(swapCount: number, spec: QuerySpec, ctx: QueryContext, viewKey: string): string {
  return `${swapCount}\u0000${specKeyOf(spec)}\u0000${viewKey}\u0000${contextKey(ctx)}`
}

function readFrozenCache(swapCount: number, spec: QuerySpec, ctx: QueryContext, viewKey: string): FrozenResult | undefined {
  const key = frozenKey(swapCount, spec, ctx, viewKey)
  const hit = frozenCache.get(key)
  if (!hit) return undefined
  frozenCache.delete(key)
  frozenCache.set(key, hit)
  return hit
}

function writeFrozenCache(swapCount: number, spec: QuerySpec, ctx: QueryContext, viewKey: string, frozen: FrozenResult): void {
  const key = frozenKey(swapCount, spec, ctx, viewKey)
  frozenCache.delete(key)
  frozenCache.set(key, frozen)
  while (frozenCache.size > FROZEN_CACHE_LIMIT) {
    const oldest = frozenCache.keys().next().value
    if (oldest === undefined) break
    frozenCache.delete(oldest)
  }
}

function sameHitIds(a: readonly QueryHit[], b: readonly QueryHit[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i]!.blockId !== b[i]!.blockId) return false
  return true
}

export interface ViewHostDeps {
  store: BlockStore
  tagActions?: TagActionControls
  /** 读门面：求值走 `kb.query`（索引），现读按 id（`kb.get`／`kb.pathOf`） */
  kb: KbClient
  /** 写入事务入口：执行者在装配层（见 `Run`） */
  write: Run
  /**
   * **视图配置的唯一接缝**。这一层不摸 `props._views`／`_mounts`／prefs，
   * 全部经它 —— 「配置住哪」只有一个答案。
   */
  owners: ViewOwnerStore
  /**
   * 拥有者：视图配置住在谁身上。
   *
   * ⚠️ 给了 `binding` 时**以绑定为准**（拥有者由绑定解析出来）——
   *    露面只存「指向谁 ＋ 选了哪张视图」，自己不拥有配置。
   */
  owner: ViewOwnerRef
  /** 绑定：这一次「在别处看一眼」的指针（露面／槽卡） */
  binding?: ViewBindingRef
  /**
   * 显示的宿主块（活引用）。
   *
   * 三处用到它，都不是配置：抬头上的名字、children/items 源的容器、
   * 以及「这一块是不是叶子块」（叶子没有可摊开的东西 ⇒ 不给视图切换器）。
   */
  host: () => Block
  /** 求值的上下文：`$self` 指谁、结果剔除谁 */
  context: QueryContext
  /**
   * **候选流分页装载**（工作集装载；装配层注入）：取**一页**候选装进工作集。
   *
   * 分页的单位是候选（候选是超集，判定在本视图）⇒ 本视图每取一页就重算一次冻结结果，
   * 直到「命中够一窗」或「到底」。`next: null` ＝ 到底。省略 ＝ 整库模式（求值天然完整）。
   */
  loadCandidateWindow?: (
    spec: QuerySpec,
    ctx: QueryContext,
    host: Block | undefined,
    req: CandidateWindowRequest,
    /** 候选连**一层子级**一起装（大纲要画命中块的子树）；记录看法不需要 */
    withChildren?: boolean,
  ) => Promise<CandidateLoadStep>
  /** 候选分页由内核给出精确命中（存在时渲染层只消费，不再跑第二套 matcher） */
  queryEvaluated?: boolean
  surface: ViewSurface
  /**
   * **名字画到哪**（只有投影给）。
   *
   * 投影跟正文里那个查询块**同一形状**：名字占一行（块标旁），结果面板折在下一行。
   * 给了它 ⇒ 名字画进这一格（那一行），`els.title` 藏起来（面板里不再重复一遍）。
   * 不给 ⇒ 名字仍画在面板抬头里（整屏／内联／侧窗的既有画法）。
   */
  titleInto?: HTMLElement
  /** 发生写入之后要落盘 / 重画别的视图 */
  onChange: () => void
  /** 焦点进来 ⇒ 装配层把「活动编辑器」切过来（键位走命令层） */
  onFocus: (editor: BlockEditor) => void
  /** 接上与正文同一套事件（引用跳转、右键菜单、`#` 补全） */
  wire: (editor: BlockEditor, change: (kind: string) => void) => void
  /**
   * 给「激活子块的真实位置」用的同一份接线（页签身体；`inlineViewBodies=true`）：
   * 页签里编辑的是那块的真实内容，查询/视图身体要像正文一样画在自己行下。
   * `wire` 给结果大纲与单元格——那不是块自己的位置，不挂行内身体。
   */
  wireBody: (editor: BlockEditor, change: (kind: string) => void) => void
  /**
   * **读态卡的块下属性行**：装配层给的**同一个**渲染器（编辑器用的那一份）——
   * 密度、「怎么排」入口、显示白名单都在那一层，视图这边不许再配一遍。
   */
  propsLine: (block: Block, data: BelowFields, into: HTMLElement) => void
  /** 提示（刷新失败、丢了几条、配置坏了） */
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  /** 命令面（切视图、排序、增删行、写一格的属性都走它：撤销/落盘只有一条路） */
  invoke: (name: string, args: Record<string, unknown>) => void
  /**
   * **选区批量菜单**（装配层画）：`ids` 是按下那一刻的目标集，`anchor` 是批量条按钮。
   * 菜单的行与动作归装配层（它认识命令与选择器），这一层只负责开。
   */
  openSelectionMenu?: (ids: readonly string[], anchor: DOMRect, trigger: HTMLElement, action: PickAction) => void
  /** 一批写合一步撤销：装配层给同一台编辑器的分组写入口 */
  batch: (fn: (ed: BlockEditor) => void) => void
  /**
   * **单行名字浮层**（表头建列／改名共用一台）：锚点是被点的按钮，确认后把名字交回这一层。
   */
  promptName?: (req: TableNamePrompt) => void
  /**
   * **打开「视图…」菜单**（下拉的落点）。
   *
   * `anchor` 只是浮层的落点：下拉要贴着那颗按钮，而不是居中。菜单的行仍由
   * 装配层现画（大纲／已有视图／新建…），这一层不复制一份视图清单。
   */
  openViewMenu?: (owner: ViewOwnerRef, anchor: DOMRect, trigger?: HTMLElement) => void
  /**
   * **视图菜单的行与落点**（与块菜单「视图…」同一份 `viewMenuModel`）：抬头那颗视图按钮
   * 把「当前视图的配置 / 新建视图」也摊在这里，不再只能靠右键或块菜单找。
   */
  viewMenuModel?: (owner: ViewOwnerRef) => { rows: readonly Row[]; pick: (row: Row) => void } | null
  /** 条件编辑要的选择器与名字（与反链面板同一份） */
  conditionDeps: () => ConditionDeps
  /**
   * **镜头面板的浮层外壳**（四轴一个面）。面板内容仍由这一层造，
   * 装配层只决定「画进哪、贴在哪」：宽面从图标下方开；窄面（右槽）向主内容一侧开，
   * 不盖住被调的那一列。关闭由 Layers 统一处理，`onClose` 只负责清这一层的引用。
   */
  openLens?: (opts: {
    render: (host: HTMLElement) => void
    /** 实时锚点：滚动/重排时每帧重取，矩形快照会停在原地 */
    anchor: () => DOMRect | null
    trigger: HTMLElement
    placement?: 'below' | 'left' | 'right'
    onClose?: () => void
  }) => void
  /** 关掉镜头浮层（宿主 dispose 时收自己的尾；不去关别人的层） */
  closeLens?: () => void
  /** 声明层选择器（选项面板显示节的「编辑默认」；`_childProps` 写口不变） */
  openChildProps?: (blockId: string) => void
  /** 标题列的投影（run/marks/引用/图片）——由装配层注入，`ui` 不拿整片森林 */
  project: (block: Block, into: HTMLElement) => void
  /** 图片块的身体（装配层给：查地址、画 `<img>`／缺字节的占位）——卡片读态用它 */
  assetBody: (block: Block, into: HTMLElement) => void
  /**
   * **面级身体的挂载**（实例归这一台 ViewHost，读态与岛共用）：
   * 查询体＝嵌一台 ViewHost（`source` 解析「当前编辑器」，取得到就给）；
   * 自动化体／定义体＝编辑器无关的挂载（装配层从同一份工厂给）。
   * 只搬实例自己的根，不能把行的折叠状态和身体宿主一起搬走。
   */
  mountViewBody?: (block: Block, into: HTMLElement, source: () => BlockEditor | undefined) => RowBody
  mountAutomationBody?: (block: Block, into: HTMLElement) => RowBody
  mountDefBody?: (block: Block, into: HTMLElement) => RowBody
  /** 代码块语言徽章的菜单（与岛内同一扇门；via 归这一面） */
  codeLangMenu?: (blockId: string, anchor: DOMRect, trigger: HTMLElement) => void
  /**
   * **这一块代码折不折行**（与正文同一份判据，装配层从设备偏好现取）：
   * 读态投影与写态岛都只问这一处，卡片与正文才不会两个答案。
   */
  codeWraps?: (blockId: string) => boolean
  /** SQL 查询块怎么跑（与正文同一份装配） */
  sql?: SqlPort
  widget?: WidgetPort
  /** 点标题里的引用/原子（与正文同一条口径） */
  refClick: (hit: { to: string; date?: string; runId?: string }, el: HTMLElement, mods: ClickMods) => void
  onAtomClick?: (atom: { runId: string; kind: string; hash?: string }, el: HTMLElement, mods: ClickMods) => void
  /** 打开一块（行首块标 / 紧凑列表） */
  openBlock: (blockId: string, place?: OpenAction) => void
  /**
   * **右键一块**（记录面的块菜单入口）。
   *
   * 记录视图的行/卡片不是编辑器，所以菜单不能借外层编辑器的事件；这一层只报
   * 「右键了谁、在什么矩形上」，菜单本身由装配层按 target 现开。
   */
  blockMenu?: (blockId: string, anchor: DOMRect, trigger?: HTMLElement) => void
  /** `ref` 值的选择器（与属性区同一份；`rootBlock` 让条件树多一枚「根块」候选） */
  pickRef?: (owner: Block | undefined, propId: string, current: string, onPick: (targetId: string) => void, anchor?: DOMRect, trigger?: HTMLElement, opts?: { rootBlock?: boolean }) => void
  /** 标签值选择器：只列已有标签、可搜；查询是读操作，不给新建 */
  pickTag?: (current: string, onPick: (name: string) => void, anchor?: DOMRect, trigger?: HTMLElement) => void
  /** 标签名还解析得到吗：按名存的条件改名后要显示悬空态，而不是静默空集 */
  tagLabel?: (tagId: string) => string
  /**
   * **gutter 取值菜单**（普通 select／多值／⌥+点状态标记）：与正文编辑器同一个浮层。
   * 卡片读态把它画出来的图标交给这一条——画了就必须能点。
   */
  pickGutter: (blockId: string, propId: string, anchor: DOMRect) => void
  /** 左键点状态图标：先走点击自动化，未命中再开取值菜单 */
  clickGutter: (blockId: string, propId: string, anchor: DOMRect) => void
  /** select 的选值浮层（与属性卡共用；省略 ⇒ 该列只读） */
  pickChoice?: (
    owner: Block,
    propId: string,
    current: string | readonly string[],
    onPick: (next: string | string[]) => void,
    anchor?: DOMRect,
    trigger?: HTMLElement,
  ) => void
  /** 开放目录取值（镜头面板排序/分组/日期列/封面列与条件树字段词/选项值）：装配层开可搜索菜单 */
  openDirMenu: OpenDirMenu
  /** `asset` 值选本地文件（与属性卡共用；省略 ⇒ 表格里的 asset 格只渲染、不给选文件按钮） */
  pickAsset?: (onPick: (hashes: string[]) => void, opts?: { multiple?: boolean }) => void
  /** `asset` 值直接粘贴图片（与属性卡共用；省略 ⇒ 表格里的 asset 格不接粘贴） */
  ingestAssetFiles?: (files: File[], onPick: (hashes: string[]) => void) => void
  /** `asset` 值的来源弹窗（上传/链接；省略 ⇒ 退回直接选文件） */
  openAssetSource?: (o: AssetSourceRequest) => void
  assetActivation?: AssetActivateDeps
  /** 移除资产前的确认框（省略 ⇒ 直接移除） */
  confirm?: (o: ConfirmRequest) => void
  refLabel: (targetId: string) => string
  /** 把外态地址交给系统浏览器（卡上的块下属性行里，链接与外态资产要能开） */
  openUrl: (url: string) => void
  /** 标签名解析（`select` 选项显示名里的 `#名`） */
  tagName?: (id: string) => string
  /**
   * 可选的属性定义（条件树的字段下拉；按显示名排好，`ui` 不扫森林）。
   * `batch` ＝ 字段覆盖率的分母（草稿里已圈出的那批块，条件树自己算好递过来）；
   * `undefined` ＝ 没有可数的结果 ⇒ 下拉回落全量。chip 与基数只认 label，给谁都一样。
   */
  fields: (batch: QuerySpec | undefined) => readonly { id: string; label: string; kind?: PropKind; cardinality?: 'one' | 'many'; count?: number; total?: number }[]
  /** 某一列的**选项**（`select` 的看板分组列；其余属性给空表） */
  choices?: (propId: string) => readonly { id: string; label: string }[]
  /** 今天（本地日）：日历的「今天描边」要钉得住 */
  today?: () => string
  /**
   * **派生栏模式**（引用／同类／提及）：没有拥有者，只借用这一层的渲染器。
   *
   * 三件事因此不同：
   *   · 看法来自设备状态（由装配层现读现传），不是 `_views`；
   *   · 数据是**现算**的（只读关系视图）：不冻结、不显示刷新、不标 stale；
   *   · 抬头由挂载区画（它要给出「这一栏是什么」的只读说明），这一层不画自己的抬头。
   */
  derived?: DerivedMode
}

export interface DerivedMode {
  /**
   * 这一次实例渲染的非大纲看法（大纲根本不会建 ViewHost，挂载区自己画）。
   * 配置不落盘：`derivedView()` 按它现造一份渲染要用的临时配置。
   */
  kind: DerivedViewKind
  /** 现算的一批记录（已带派生列） */
  records: () => ViewRecord[]
  /** 表格的显示白名单：**临时构造**，不落盘（不含标题列） */
  displayProps: string[]
  /** 镜头显式写的显示白名单；缺省＝按来源默认渲染（与上面的默认清单分开） */
  displayOverride?: string[]
  /** 这一栏的分组键（设备状态；'' ＝ 没分组）。与看法同层：派生栏没有可写的视图配置 */
  groupBy: string
  /** 这一栏此刻的排序。现读：烤进来的话，换一次排序就得把整张表拆掉重建，画面会闪 */
  sort: () => readonly SortKey[] | undefined
  /** 把选中的来源块改指到别处；只有反链与成员栏给 */
  retarget?: (ids: readonly string[], trigger: HTMLElement) => void
  /** 日历时间轴（条目上的镜头；派生栏没有可写的 `ViewConfig`） */
  calendar?: ViewConfig['calendar']
  /** 卡片形式（条目上的镜头） */
  cards?: ViewConfig['cards']
  /** 切看法写哪（设备状态；由装配层落地） */
  setKind: (kind: DerivedViewKind) => void
  /** 改排序（写这一栏条目的镜头；表头点击也走这里，不另立屏内瞬态） */
  setSort?: (sort: SortKey[]) => void
  /**
   * 改粒度（写这一栏条目的镜头日历格；格子/月份名钻取走这里）：
   * 派生栏没有可写的真实视图（伪 id 在 `_views` 里查不到，走 set-calendar 会静默拒绝）。
   */
  setCalendarMode?: (calendar: NonNullable<ViewConfig['calendar']>) => void
  /** 锚日会话盒：跨视图宿主重建存活（装配层持有），缺省用日历自己的字段 */
  calendarAnchor?: { date: string }
  /** 表头的只读说明（「指向这一块」这类） */
  explain: string
}

export interface ViewHostEls {
  root: HTMLElement
  /** 抬头整条（派生栏由挂载区画抬头，这一条要藏起来） */
  head: HTMLElement
  title: HTMLElement
  count: HTMLElement
  /** 大纲折叠时会少画几行：主数字仍是命中数，这里补一句「M 个顶层」 */
  topCount: HTMLElement
  /** 视图切换器（默认看法 ＋ 已有视图 ＋ 加一张） */
  views: HTMLElement
  /** SQL 查询块的结果动作（AI / 图表设置 / 编辑查询）：挂在右上角，不占结果区 */
  sqlActions: HTMLElement
  /** 筛选：开合下面那块条件编辑 */
  filterBtn: HTMLButtonElement
  /** 分组和排序 */
  arrangeBtn: HTMLButtonElement
  /** 「按本页日期」那颗锚（条件里有相对日期、宿主是日记时才有） */
  filters: HTMLElement
  /** 条件树（就地展开；与抬头同属这一段，不是浮层） */
  tree: HTMLElement
  /** 「已隐藏 N 项」（children 记录视图的掩码语义）：筛掉 ≠ 删除，点击清除 */
  hiddenNote: HTMLButtonElement
  refresh: HTMLButtonElement
  /** 「宽屏打开」：这一块的视图在新页签里占满中心（⌘⇧ 同款落点） */
  newRow: HTMLButtonElement
  /** 「结果可能已过期」标记：只提示、不改列表（自动移除会让人正在读的那行凭空消失） */
  stale: HTMLElement
  /** 大纲分支（查询源的命中列表；类名是既有断言的契约） */
  editor: HTMLElement
  /** 表格分支 */
  table: HTMLElement
  /** 待定占位（候选未装齐时代替空态/空白）：呼吸「正在载入…」，与真空结果分形 */
  pending: HTMLElement
  /** body 容器（大纲/表格/待定三格的父；到达淡入挂它） */
  body: HTMLElement
  /**
   * 空态的主动作（「还没有条件」才有）：点击就地展开条件树。
   * 不进装配序、由空态渲染按需挂进大纲分支的槽——挂早了会排在岛根上面。
   */
  emptyAdd: HTMLButtonElement
}

/**
 * 自建 DOM：视图宿主只出现在**某一段**里（被打开的那个块自己那一段），
 * 一个静态模板节点没法同时属于多段 —— 组件自己造自己那几格。
 */
export function createViewHostEls(): ViewHostEls {
  const root = document.createElement('section')
  root.className = 'queryview'
  root.hidden = true

  const head = document.createElement('div')
  head.className = 'queryview-head'
  /**
   * 抬头那一格是 `div` 而不是 `span`：投影的抬头里装的是**一台块编辑器**
   * （块级盒子）。块级盒子放进 inline 元素里，布局会按 inline 基线算，
   * 名字换行时与相邻的条数对不齐。
   */
  const title = document.createElement('div')
  title.className = 'queryview-title'
  const count = document.createElement('span')
  count.className = 'queryview-count'
  const topCount = document.createElement('span')
  topCount.className = 'queryview-topcount'
  topCount.hidden = true
  const stale = document.createElement('span')
  stale.className = 'queryview-stale'
  stale.hidden = true
  const filters = document.createElement('div')
  filters.className = 'queryview-filters'
  const views = document.createElement('div')
  views.className = 'queryview-views'
  const filterBtn = iconTool('queryview-filter')
  const arrangeBtn = iconTool('queryview-arrange')
  const refresh = refreshTool('queryview-refresh')
  const newRow = document.createElement('button')
  newRow.type = 'button'
  newRow.className = 'queryview-newrow'
  newRow.hidden = true
  const hiddenNote = document.createElement('button')
  hiddenNote.type = 'button'
  hiddenNote.className = 'queryview-hidden'
  hiddenNote.hidden = true
  const sqlActions = document.createElement('div')
  sqlActions.className = 'queryview-sql-actions'
  sqlActions.hidden = true
  head.append(title, count, topCount, stale, filters, hiddenNote, newRow, filterBtn, arrangeBtn, sqlActions, views, refresh)

  const tree = document.createElement('div')
  tree.className = 'queryview-tree'
  tree.hidden = true

  const body = document.createElement('div')
  body.className = 'queryview-body'
  /**
   * 大纲分支的**槽**（不是编辑宿主本身）。
   *
   * 为什么要多一层：`EditableBlock` 会把宿主节点**搬进**自己的岛根里
   * （`contenteditable=false` 的断链节点）。若把 `.queryview-editor` 直接当宿主，
   * 它就会被搬离这个槽 —— 再想把岛根放回槽里就是「把父节点塞进自己的孩子」
   * （浏览器直接抛 `appendChild … contains the parent`）。
   */
  const editor = document.createElement('div')
  editor.className = 'queryview-outline'
  editor.hidden = true
  const table = document.createElement('div')
  table.className = 'queryview-table'
  table.hidden = true
  const pending = document.createElement('p')
  // 区域占位走延迟显形（pending-in），不用行内值格的呼吸（prop-pending）：短装载不闪
  pending.className = 'queryview-pending pending-in'
  pending.hidden = true
  pending.setAttribute('aria-busy', 'true')
  body.append(editor, table, pending)

  const emptyAdd = document.createElement('button')
  emptyAdd.type = 'button'
  emptyAdd.className = 'queryview-empty-add'
  emptyAdd.hidden = true

  root.append(head, tree, body)
  return {
    root,
    head,
    tree,
    title,
    count,
    topCount,
    filters,
    views,
    sqlActions,
    filterBtn,
    arrangeBtn,
    refresh,
    newRow,
    stale,
    hiddenNote,
    editor,
    table,
    pending,
    body,
    emptyAdd,
  }
}

/** 一个「表面实例」的冻结结果（内存；不进 KB、不进撤销） */
/** 首屏与每次滚动各补到「约一窗命中」；候选命中率低时自动多取几页 */
const HITS_PER_WINDOW = 30
/** 距底部多少像素算「滚近底」 */
const PAGE_SCROLL_AHEAD = 400
/** 查询候选每页条数（与候选流的单页上限同档；RowWindow 只把它当提示）。 */
const QUERY_PAGE_SIZE = 400

class QueryCandidateStream implements PagedRowStream<string> {
  /** 本页内核已判定的精确命中（`undefined` ＝ 当前是候选超集 + 本地 matcher 路径） */
  private lastHits: readonly QueryHit[] | undefined
  constructor(
    private readonly deps: ViewHostDeps,
    private readonly spec: QuerySpec,
    private readonly ctx: QueryContext,
    private readonly host: Block | undefined,
    private readonly withChildren: boolean | undefined,
  ) {}

  async page(after: string | null, _limit: number): Promise<RowPage<string>> {
    const load = this.deps.loadCandidateWindow
    if (!load) {
      this.lastHits = undefined
      return { rows: [], next: null, revision: this.deps.store.revision }
    }
    const step = await load(this.spec, this.ctx, this.host, { after, target: 0, hits: () => 0 }, this.withChildren)
    this.lastHits = step.hits
    return { rows: step.ids, next: step.next, revision: this.deps.store.revision }
  }

  takeHits(): readonly QueryHit[] | undefined {
    const hits = this.lastHits
    this.lastHits = undefined
    return hits
  }

  dispose(): void {}
}

/** 每种看法画在哪个渲染器里；大纲走自己的编辑器，不在这张表 */
const BODY_OF_KIND = {
  table: 'table',
  'list-table': 'listTable',
  cards: 'cards',
  tabs: 'tabs',
  columns: 'columns',
  calendar: 'calendar',
  mindmap: 'mindmap',
} as const

/** 分组表格是包在表格外面的一层，没有自己的看法种类 */
type BodySlot = (typeof BODY_OF_KIND)[keyof typeof BODY_OF_KIND] | 'grouped'
const BODY_SLOTS: readonly BodySlot[] = [...Object.values(BODY_OF_KIND), 'grouped']

/** 活着的视图宿主：索引重建完成后由装配层逐个静默重取，不靠页面刷新 */
const liveViewHosts = new Set<ViewHost>()

/** 重建索引后刷新当前所有活着的查询/派生视图（静默：不逐条报“已刷新 N 条”） */
export function refreshLiveQueryViews(): void {
  for (const host of [...liveViewHosts]) host.refresh({ silent: true })
}

export function refreshLiveQueryTagActions(tagIds: ReadonlySet<string>): void {
  for (const host of liveViewHosts) host.refreshTagActions(tagIds)
}

export class ViewHost {
  private readonly els: ViewHostEls
  private readonly deps: ViewHostDeps
  /** 大纲分支（懒建：切到表格时 dispose，切回来重建 —— 不藏一台还在订阅的编辑器） */
  private outline: EditableBlock | null = null
  /** 表格分支 */
  private table: ViewTable | null = null
  /** 结构映射表分支（表头＝直接子块、一列＝那个子块的孩子） */
  private listTable: ViewListTable | null = null
  /** 卡片分支（看板／画廊是同一张看法的两副面孔，`cardLayoutOf` 决定画成列还是网格） */
  private cards: ViewCards | null = null
  /** 页签分支（一次只看一个子块；激活页是渲染器自己的实例状态） */
  private tabs: ViewTabs | null = null
  private columns: ViewColumns | null = null
  /** children 记录视图当前的显示掩码（命中 id 集；`null` ＝ 无掩码）。`paintChrome` 每次重画现算 */
  private maskIds: Set<string> | null = null
  /** 镜头面板（四轴一个面；懒建一台，切视图只换它读到的活配置） */
  private optionsUi: ViewOptionsPanel | null = null
  private optionsPart: OptionsPart = 'view'
  /** 面板现在挂在哪个浮层宿主里（`null` ＝ 没开；关层时由 `onClose` 清） */
  private optionsHost: HTMLElement | null = null
  /** 「分组和排序」「换视图」此刻开着的那张 */
  private popHost: HTMLElement | null = null
  private readonly refFilter = new RefFilterTool(
    () => JSON.stringify([viewOwnerKey(this.writeOwner), this.viewKey, this.source.kind]),
    (btn) => this.openRefFilter(btn),
  )
  private popRepaint: (() => void) | null = null
  private popWatch: IntersectionObserver | null = null
  /** 分了组的大纲：看得见的条，从上到下；没分组是 `null` */
  private groupOrder: readonly string[] | null = null
  private calendar: ViewCalendar | null = null
  private mindmap: ViewMindmap | null = null
  /** 分组包装（表格带 `groupBy` 时）：段头归它、段身仍是表格 */
  private grouped: ViewGrouped | null = null
  /** SQL 查询块的身体（查询源是 sql 时由这一台画） */
  private sqlBody: SqlQueryBody | null = null
  /** 上一次渲染时的视图配置快照：改自己标题/正文不算配置变化，不整片 sync/reload */
  private viewSyncKey = ''
  /** 这一次 body 实际按哪个分组键画（'' ＝ 未分组）：键变了 body 要重摆 */
  private renderedGroupKey = ''
  /** 这一屏现在画的是谁：`outline` 或激活视图的 id（变了才换分支） */
  private mode = ''
  /** **一台就地编辑器**（卡片标题格、表格标题格、大纲表格的格共用） */
  private readonly cell: SurfaceEditor
  /**
   * **面级身体缓存**（读态与岛**同一批实例**；跨「进编辑／退编辑」是搬家收养）。
   *
   * 卡片的读态行与卡片里开的岛都会为同一块请求身体：缓存按块 id 收着，
   * 编辑岛接管真身，跨组重复展示的卡片只补打开入口。代码壳的写态由岛自管。
   */
  private readonly viewBodiesCache = createRowBodyCache((block, into) =>
    this.deps.mountViewBody?.(block, into, () => this.currentEditor()),
  )
  private readonly automationBodiesCache = createRowBodyCache((block, into) => this.deps.mountAutomationBody?.(block, into))
  private readonly defBodiesCache = createRowBodyCache((block, into) => this.deps.mountDefBody?.(block, into))
  private readonly codeBodiesCache = createRowBodyCache(
    (block, into) =>
      mountCodeBody({
        store: this.deps.store,
        blockId: block.id,
        into,
        // 静态面纯读：写态必须经一台编辑器（岛里的代码壳才接写态手势）
        interactive: false,
        // 图里的内部链接按名字找目标：找不到给一句话，不「点了没反应」
        onInternalLink: (name) => {
          const target = findByAlias(this.deps.store.blocks, name)
          if (target) this.deps.invoke('core.block/focus-block', { blockId: target.id })
          else this.deps.toast?.(t('ui.code.diagram.linkMissing', { name }), 'warn')
        },
        onExternalLink: (url) => this.deps.openUrl(url),
        wrap: () => this.deps.codeWraps?.(block.id) ?? true,
        widget: this.deps.widget,
      }),
    (b) => `${b.id}\u0000${prop<string>(b, LANG_PROP) ?? ''}`,
  )

  private cardBodyLink(block: Block): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'queryview-chip'
    const label = document.createElement('span')
    label.className = 'ui-ellipsis'
    label.textContent = `${t('ui.view.openBlock')} · ${blockLabel(block, (id) => this.deps.kb.get(id))}`
    button.appendChild(label)
    button.addEventListener('click', (e) => {
      e.stopPropagation()
      this.cell.commit()
      this.deps.openBlock(block.id, openActionOf(e))
    })
    return button
  }

  /** **宿主面的身体覆写**（只收装配层真给了挂载的那几支；岛与静态行共用） */
  private get rowBodies(): RowBodyOverrides {
    const out: RowBodyOverrides = {}
    if (this.deps.mountViewBody) out.viewBody = (b, into) => this.viewBodiesCache(b, into)
    if (this.deps.mountAutomationBody) out.automationBody = (b, into) => this.automationBodiesCache(b, into)
    if (this.deps.mountDefBody) out.defBody = (b, into) => this.defBodiesCache(b, into)
    return out
  }

  /** 导图节点行也要的派生表（属性 gutter／块下属性行）：与卡片同一份判据，按修订号缓存 */
  private mindmapDeriveCache: { stamp: DeriveStamp; derive: RowDerive } | null = null
  private mindmapRowDerive(): RowDerive {
    const store = this.deps.store
    const c = this.mindmapDeriveCache
    if (c !== null && store.matchesDeriveStamp(c.stamp)) return c.derive
    const derive = displayDeriveOf(store.blocks, store.index.blocks, undefined, liveRollupFace(store))
    this.mindmapDeriveCache = { stamp: store.deriveStamp(), derive }
    return derive
  }

  /**
   * **导图节点的读态行**：与卡片读态同一份 `renderBlockRows`（字/marks/引用/图片/标签/
   * 块下属性行/身体都在）。节点不是第二套投影——点进去的编辑器与这里的行同构。
   *
   * `opts.single`：只画这一块自己（分支节点）；否则整棵子树成行（该节点显式选了「大纲」）。
   * `opts.suppressViewBody`：根节点不画自己的视图身体（它的视图就是当前这张导图，画了会自我嵌套）。
   */
  private renderMindmapRows(block: Block, opts: MindmapRowsOpts): BlockRows {
    const store = this.deps.store
    const parentOf = (id: string): Block | null => {
      const pid = store.index.parentOf.get(id) ?? null
      return pid ? (store.find(pid) ?? null) : null
    }
    const scope = opts.single ? [block] : flatten({ roots: [block] })
    const derive = this.mindmapRowDerive()
    const gutters = gutterFieldsFor(scope, store.blocks, derive)
    const wanted = displayRowPropIds(this.view?.displayProps)
    const below = belowFieldsFor(
      scope,
      store.blocks,
      parentOf,
      store.index.blocks,
      { ...(wanted !== undefined ? { wanted } : {}) },
      derive,
    )
    return renderBlockRows(block, {
      tagActions: this.deps.tagActions,
      project: (b, into) => this.deps.project(b, into),
      assetBody: (b, into) => this.deps.assetBody(b, into),
      find: (id) => store.find(id),
      parentOf: (id) => store.index.parentOf.get(id) ?? null,
      below: (id) => below.get(id),
      propsLine: this.deps.propsLine,
      gutter: (id) => gutters.get(id),
      ...(opts.single ? { viewRootId: block.id } : {}),
      folded: opts.folded,
      bodyFolded: opts.bodyFolded,
      codeBody: (b, into) => this.codeBodiesCache(b, into),
      // 根节点不接内联身体（三个回调任一在场都会让行渲染器造出身体宿主：
      // 空壳会多出一条缝，接上 viewBody 则是同一张导图在节点里自我嵌套）
      ...(opts.suppressViewBody
        ? {}
        : {
            viewBody: (b: Block, into: HTMLElement) => this.viewBodiesCache(b, into),
            automationBody: (b: Block, into: HTMLElement) => this.automationBodiesCache(b, into),
            defBody: (b: Block, into: HTMLElement) => this.defBodiesCache(b, into),
          }),
      ...(this.deps.codeLangMenu ? { codeLangMenu: this.deps.codeLangMenu } : {}),
      ocrAction: (blockId) => this.deps.invoke('core.image/ocr', { blockId }),
      bodyAction: (act, blockId) => opts.onBodyAct(act, blockId),
    })
  }

  /**
   * 导图节点「＋」：仍走唯一行创建命令（`viewInsertRow` → `tx.insert` 末尾、可撤销），
   * 只把容器换成节点自己；返回新子块 id（命令只回 bool，按前后差取）供导图定位/进编辑。
   */
  private addMindmapChild(parentId: string): string {
    const parent = this.deps.store.find(parentId)
    if (!parent || isQueryBlock(parent)) return ''
    const before = new Set((parent.children ?? []).map((c) => c.id))
    this.deps.invoke('core.view/new-row', { owner: this.writeOwner, blockId: parentId })
    const after = this.deps.store.find(parentId)?.children ?? []
    return after.find((c) => !before.has(c.id))?.id ?? ''
  }

  /** 这一面上「活着的编辑器」：面级身体的 `source` 按此刻真相解析（取不到＝无） */
  private currentEditor(): BlockEditor | undefined {
    return this.cell.ed ?? this.outline?.ed ?? undefined
  }
  /**
   * **投影抬头的常驻编辑器**（只有 `surface === 'embed'` 才有）。
   *
   * 它与 `cell` 是两种「改名字」的画法，各有各的落点：表格/卡片按需开、装进那一格；
   * 抬头只有一处、直接可写。抬头**不用** `cell` —— 同一台 `SurfaceEditor` 一次只编辑
   * 一处，而表格与抬头可能同屏。
   */
  private title: TitleEditor | null = null
  /** 查询视图自己的 stale 订阅（只点亮提示、不重排——冻结成员是 D4） */
  private readonly offStale: () => void
  private cancelStill = (): void => {}
  /** 记录面的块菜单委托（右键一行/一张卡；拆台时摘掉） */
  private readonly offContextMenu: () => void
  private offRowPick: (() => void) | null = null
  private readonly offMarkerClick: () => void
  /** 条件树（查询源；懒建，收起只隐藏不清空草稿） */
  /** 查询自己的条件 */
  private baseTree: QueryTree | null = null
  /** 只在这张视图里的那一层筛选；换视图就换一棵，草稿不带过去 */
  private sliceTree: { tree: QueryTree; host: HTMLElement; viewId: string } | null = null
  private pickBar: PickBar | null = null
  private readonly hits: ContentHits
  private groupKeys: readonly string[] = []
  /** chips 面板开着没有（就地展开；与排序面板同一种寿命） */
  private staleIds = new Set<string>()
  /** 上下文展开栈（祖先 id）；刷新时清空，外部编辑重画时保留 */
  private expanded = new Set<string>()
  /** 上次渲染的「上下文根 → 覆盖的命中行」：收起一层时滚回那一行 */
  private covers: ReadonlyMap<string, readonly string[]> = new Map()
  /** 配置坏了只提示一次（每次装载都弹一遍会盖住用户正在做的事） */
  private warned = false
  /** **这一个表面实例**的冻结结果；条件／视图／上下文变了才重算 */
  private frozen: FrozenResult | null = null
  /** 查询候选的共享窗口状态机（与派生栏同一份 RowWindow；游标/加载/失败都在里面）。 */
  private queryWindow: RowWindow<string> | null = null
  private queryStream: QueryCandidateStream | null = null
  /** 当前窗口已求值到第几行候选（增量求值只判新来的一页，不重扫已装工作集） */
  private evalRows = 0
  /** 这一轮窗口是否走了内核精确命中路径（`step.hits` 非空） */
  private remoteEvaluated = false
  /** 增量求值累积的命中；`null` ＝ 这份条件走全林回退，只能整域重算 */
  private evalHits: QueryHit[] | null = []
  /** 增量求值已收的命中 id（与 `evalHits` 同步维护，避免每页重建 Set） */
  private evalHitIds = new Set<string>()
  /** 上一次 sync 是否停在待定占位（→真值的边沿据此触发一次到达淡入） */
  private wasPanelPending = false
  /** 待定从哪一刻开始（只在真正露过面之后才做到达淡入） */
  private panelPendingAt = 0
  /** 补页调度串行闸：RowWindow 管分页状态，这里只防同一实例并发驱动补页循环。 */
  private filling = false
  /** 补页期间条件又变了：收尾后再补一轮（否则会停在旧条件的那一页上） */
  private fillAgain = false
  /**
   * 抑制中的刷新：存**刷新前的冻结结果**，流停后 `finishRefresh` 收口（唯一一次画）。
   * `null` ＝ 没有刷新在等；非空 ＝ 逐页画被抑制（`onPage` 照旧重算喂早停判据，只是不画）。
   */
  private pendingRefresh: FrozenResult | null = null
  /** 静默重验（挂载时从缓存接手答案后的后台重算）：不弹成功提示、结果未变不重画 */
  private refreshSilent = false
  /** 手动索引重建触发的静默刷新：只省吐司，不省重取与重画 */
  private quietRefresh = false
  /** 滚动容器（滚近底 ⇒ 再取一页）；只绑一次 */
  private scroller: HTMLElement | null = null
  /**
   * **这一屏自己新建的块**（看板列尾「新建」，落点住森林顶层）。
   *
   * 它们是**确定的候选**：出生就在内存里，但候选页是按装载时的树取的分页快照，
   * 游标停在它们出生之前 ⇒ `RowWindow.rows` 里不会有它们。并进求值域里，
   * 免得「未枚举」冒充「不命中」——那正是「按钮给了却没出现」的来源。
   * 下一次刷新从头重取候选页，这一格里的 id 照旧无害（求值仍按条件现判）。
   */
  private createdIds = new Set<string>()
  /**
   * 大纲里的**结构编辑**改过树：冻结结果与上下文展开栈都可能过期。
   *
   * 为什么不在每次按键上重算：查询结果是**冻结**的（不自动重算，否则打一个字
   * 结果集就跳一下）。但「新建/删除/移动一个块」改变了树，下一次装载（失焦或
   * 外部重画）必须按**刷新同一条口径**收口，否则屏幕会按旧结果解释新树
   * （例如新块被并进上一棵命中子树里显示成子块）。刷新一次按钮就恢复正常，
   * 说明差的正是这一步「按当前树重算」。
   */
  private structureDirty = false
  /** 派生栏的「整片重算」防抖（成员可能新增，局部修补不够） */
  private readonly derivedFlush = new DeferredFlush(() => this.sync(true), 120)
  /** 这一屏的**顶层行**（`render` 时存下来：「全部收起」要有东西可收才有意义） */
  private rows: readonly Block[] = []
  /**
   * 这一屏的**命中集合**（查询结果命中 id；大纲只给命中行画 checkbox）。
   * 与 `records()` 同一份结果；展开出来的上下文子块不在里面。
   */
  private hitSet = new Set<string>()
  /**
   * **这一面实例的选择态**（只对查询/派生栏开）。
   *
   * `null` ＝ 这一份源没有批量面（children/items：前者是另一个视图，后者删的是
   * 「收藏」不是块）。选择态与冻结结果同层：不进 KB、不进撤销、按实例存活。
   */
  private selection: ViewSelection | null = null

  constructor(els: ViewHostEls, deps: ViewHostDeps) {
    this.els = els
    this.deps = deps
    liveViewHosts.add(this)
    if (deps.derived || this.source.kind === 'query') {
      this.selection = new ViewSelection(() => this.paintSelection())
    }
    /**
     * 表面进 DOM：`inline` 与 `center` 的差别只在几何/抬头去重（行上已经有块名），
     * 渲染器、配置、冻结全是同一份。CSS 按这一格选「贴在这一行下面」。
     */
    this.els.root.dataset.surface = deps.surface
    /**
     * 记录面的块菜单入口：一条委托装在宿主根上，五个渲染器零改动
     * （行/卡片本来就带 `data-block-id`）。拆台时摘掉。
     */
    const onContextMenu = (e: MouseEvent): void => this.openRecordMenu(e)
    this.els.root.addEventListener('contextmenu', onContextMenu)
    if (this.selection) {
      const selection = this.selection
      const order = (): readonly string[] => this.selectionOrder()
      const visible = (): readonly string[] => this.groupOrder ?? this.selectionOrder()
      this.pickBar = new PickBar({
        selection,
        body: els.body,
        order,
        visible,
        can: () => deps.derived?.retarget !== undefined,
        run: (action, ids, el) => {
          if (action === 'retarget') deps.derived?.retarget?.(ids, el)
          else deps.openSelectionMenu?.(ids, el.getBoundingClientRect(), el, action)
        },
      })
      els.root.append(this.pickBar.root)
      this.offRowPick = bindRowPick(els.body, {
        picking: () => selection.picking && this.canPick(),
        canBegin: () => this.canPick(),
        targets: () => new Set(order()),
        focusBar: () => this.pickBar?.focus(),
        groupAt: (el) => this.grouped?.selectionGroup(el) ?? this.cards?.selectionGroup(el),
        pick: (id, extend, group) => {
          selection.pick(id, extend, visible(), group)
          // 点选不靠块选区投影：清掉残留的可见行高亮，别让两种视觉各说一套
          this.outline?.ed?.bsel.clearBlockSelection()
        },
      })
    }
    this.hits = new ContentHits(els.body)
    this.offContextMenu = () => this.els.root.removeEventListener('contextmenu', onContextMenu)
    /** 读态行点击先认标签和块标，避免随后进编辑。 */
    const onMarkerClick = (e: MouseEvent): void => this.onTableMarkerClick(e)
    this.els.root.addEventListener('click', onMarkerClick, true)
    this.offMarkerClick = () => this.els.root.removeEventListener('click', onMarkerClick, true)
    /**
     * 这一台宿主画的是**哪个拥有者**的身体。
     *
     * 用途只有一处：切视图之后，装配层要回答「此刻有没有表面在画它」——
     * 有就**就地重画**（每个 ViewHost 都订阅拥有者的配置），没有才把这一块打开。
     * 认 DOM 里这一格、不另建一张「哪些块正被画着」的登记表：登记表漏一次 dispose
     * 就会永远说「画着」，而它不报错，只表现为「切了视图，点了没反应」。
     */
    this.els.root.dataset.viewOwner = viewOwnerKey(deps.owner)
    /**
     * 派生栏的抬头由挂载区画（栏名／条数／说明／快速筛选都在那边），这一层只借渲染器
     * ——但**分组选择**留在这条抬头里：与自定义查询同一颗 select、同一份候选口径，
     * 单独抄一份到挂载区就是第二份会漂的候选逻辑。条数挂载区已有 ⇒ 藏掉。
     */
    if (deps.derived) this.els.count.hidden = true
    this.els.refresh.addEventListener('click', () => this.refresh())
    this.els.filterBtn.addEventListener('click', () => this.toggleConditions())
    this.els.arrangeBtn.addEventListener('click', () => this.openArrange())
    this.els.newRow.textContent = t('ui.view.newRow')
    this.els.newRow.dataset.tip = t('ui.view.newRowTitle')
    this.els.newRow.addEventListener('click', () => this.deps.invoke('core.view/new-row', { owner: this.writeOwner }))
    // 「已隐藏 N 项」点击＝清掉这张视图的显示掩码（筛掉 ≠ 删除，退路要一眼可及）
    this.els.hiddenNote.addEventListener('click', () => {
      this.deps.invoke('core.view/set-filter', { owner: this.writeOwner, viewId: this.view?.id ?? '', filter: null })
    })
    // 空态的主动作与条件树末尾的「＋」是同一条动作：就地展开条件树（不另开命令）
    this.els.emptyAdd.textContent = `＋ ${t('ui.query.tree.add')}`
    this.els.emptyAdd.addEventListener('click', () => {
      this.setConditionsOpen(true)
      this.baseTree?.startAdd()
    })
    /**
     * **一台就地编辑器**：一次只编辑一处，装进被点的那一格（不是浮层）。
     *
     * 卡片与表格共用它 —— 差别只在「那一格长什么样」，不在编辑器。
     * 冻结范围＝这一屏：正在打字的格不该因为别处的变化被重排。
     */
    this.cell = new SurfaceEditor({
      store: deps.store,
      write: deps.write,
      wire: (ed, change) => deps.wire(ed, change),
      // 卡片/大纲的岛吃这一面的身体缓存：读态与编辑态是同一批实例（收养不重建）
      rowBodies: this.rowBodies,
      onFocus: (ed) => deps.onFocus(ed),
      onChange: () => deps.onChange(),
      project: (b, into) => deps.project(b, into),
      refClick: (hit, el, mods) => deps.refClick(hit, el, mods),
      ...(deps.onAtomClick ? { onAtomClick: deps.onAtomClick } : {}),
      area: this.els.root,
      // 卡片里的子树编辑与读卡吃同一份显示白名单（属性行不能换一份行集：高度会跳）
      displayProps: () => this.view?.displayProps,
      // 编辑结束：让正在画那一格的渲染器把投影放回去（只有它在场时才做）
      onClose: (blockId, fold) => {
        this.table?.afterEdit(blockId)
        this.listTable?.afterEdit(blockId)
        this.cards?.afterEdit(blockId, fold)
        this.mindmap?.afterEdit(blockId)
      },
    })
    /**
     * **投影抬头是常驻可编辑的一行名字**（只有 `embed` 表面显示抬头名字）。
     *
     * 它不是「点一下开浮层」：露面行的正文槽是空的，抬头是名字**唯一**的落点，
     * 改个名不该先点一下。装载只有源块、子块不画（`viewRootId`）、↵ 是敲完
     * —— 那三条判据都在 `mountTitleEditor` 里。
     */
    if (deps.surface === 'embed' && deps.titleInto) {
      const owner = this.ownerBlock()
      this.title = mountTitleEditor({
        into: deps.titleInto,
        store: deps.store,
        write: deps.write,
        wire: (ed, change) => deps.wire(ed, change),
        onFocus: (ed) => deps.onFocus(ed),
        onChange: () => deps.onChange(),
        // 抬头画的是**源块**（拥有者）：露面块自己没有名字
        block: () => this.ownerBlock(),
        /**
         * 占位跟随**源块那一行**，不写死「未命名查询」：源是查询 ⇒ 添加名称，
         * 是代码 ⇒ 添加标题…；源是页/普通块（children 源）⇒ 那一行是描述，没有占位。
         * 抬头这一行始终是可见的名字行，所以按「身体可见」那一档取字段提示。
         */
        placeholder: owner ? (linePlaceholderOf(owner, false) ?? '') : '',
        ...(this.embedHostId ? { embedHostId: this.embedHostId } : {}),
      })
    }

    // ⚠️ 只点亮 stale，不重排列表（「不自动重算」）。
    // 拿不到「动过哪些块」就先不点亮：宁可少提示，也不要因为刷新顺带的重渲染误报。
    this.offStale = deps.store.subscribe((source, ids, structural, relations) => {
      // SQL 查询块：只跟拥有者自己的配置／宿主变化；库内容变化由 SQL worker 的 onChange 去抖通知
      if (this.source.kind === 'sql') {
        if (ids === undefined) {
          this.sync()
          return
        }
        const owner = this.bound.owner
        const host = this.deps.host()
        const touched = (owner.kind === 'block' && ids.includes(owner.blockId)) || ids.includes(host.id)
        if (!touched) return
        // 改标题只动正文，查源与视图配置都没变：不重装身体、不把条数打回 0
        if (structural !== true && this.viewSyncKey === this.viewConfigKey()) return
        this.sync()
        return
      }
      // 粘贴叠加的列跟着定义走：撤销摘掉定义后，这一屏的列也当场消失
      if (this.pastedProps.length > 0) {
        this.pastedProps = this.pastedProps.filter((id) => deps.kb.propDefs().some((d) => d.id === id))
      }
      const labelSources = relations?.labelSources ?? []
      const labelTargets = relations?.labelTargets ?? []
      const labelIds =
        labelSources.length > 0 || labelTargets.length > 0
          ? [...new Set([...labelSources, ...labelTargets])]
          : []
      const syncLabelViews = (targetIds: readonly string[], isStructural = false): void => {
        if (targetIds.length === 0) return
        if (this.maskIds || (isStructural && groupsByStructure(this.view))) {
          const view = this.view
          if (view && this.paintMask(this.source, view)) {
            this.showBody(view)
            return
          }
        }
        if (this.table) this.table.sync(targetIds)
        if (this.listTable) this.listTable.render(targetIds)
        if (this.cards) {
          this.cards.sync(targetIds, isStructural)
        }
        // 页签：成员数变了重建切换条；已有页签的正文变了就地改文案（重建会搬身体编辑器）
        if (this.tabs) this.tabs.sync(targetIds)
        // 分栏：各列的内容自己跟，这里只管加列、删列、换序
        if (this.columns && isStructural) this.columns.render()
        // 导图：碰到这棵树里的块才重铺（节点文字没有可局部改的格子）
        if (this.mindmap) this.mindmap.sync(targetIds)
        if (this.grouped) this.grouped.render()
        if (this.calendar) {
          const hit = new Set(targetIds)
          if (this.records().some((r) => hit.has(r.block.id)) && !this.calendar.root.contains(document.activeElement)) {
            this.calendar.render()
          }
        }
      }
      /**
       * **自己的编辑器发起的编辑**：正文行已经局部重画，这里不再整片重排。
       *
       * ⚠️ 例外是**撤销**：条件树的应用写在 `_query` 里，撤销时 `source` 正是
       *    这台大纲编辑器（`app.ed.undoStep()`）⇒ 若在这里直接 return，
       *    条件已经回滚、冻结结果却还是新的（「⌘Z 之后结果没变」）。
       *    判据不靠「是不是撤销」，而靠**条件真的变没变**：名字/正文的编辑不会让
       *    `frozenStale` 为真，所以正常打字仍然不重排。
       */
      if (isOwnEdit(source, this.outline?.ed)) {
        const spec = this.effective
        if (spec && frozenStale(this.frozen, spec, this.evalContext(spec), this.viewKey)) {
          this.sync()
        } else if (labelIds.length > 0) {
          syncLabelViews(labelIds)
        }
        return
      }
      /**
       * 派生栏是**只读关系视图**：新引用/新提及/新标签都可能让成员增减，
       * 只按 id 修补已有行不够 ⇒ 防抖整片重算（不冻结、不标 stale）。
       */
      if (this.deps.derived) {
        // 搬动子块不会改变成员序列，下一次整栏重算会复用旧卡，须先修补原父与新父。
        if (structural && ids?.length && this.cards && this.defaultView()?.kind === 'cards') {
          this.cards.sync(labelIds.length > 0 ? [...new Set([...ids, ...labelIds])] : ids, true)
        } else if (labelIds.length > 0) syncLabelViews(labelIds)
        // 只换计时器：重算语义不动（整片重算，不冻结、不标 stale）
        this.derivedFlush.arm()
        return
      }
      /**
       * **抬头那台编辑器自己的编辑**：它改的就是抬头正在显示的那份正文
       * （源块的名字），屏幕上已经是对的 —— 再 `sync()` 一次只会把身体那份结果
       * 整片重装一遍（每个字一次）。条件/视图的改动走命令层，`source` 不是它。
       */
      if (this.title && isOwnEdit(source, this.title.editor())) {
        if (labelIds.length > 0) syncLabelViews(labelIds)
        return
      }
      if (ids === undefined) {
        // **整库通知**（换库／诊断面的森林替换）：没有 id 集 ⇒ 全量重读。
        // 只认 id 的修补在这里收不到任何行——森林内容变了而身体还挂着旧的那份。
        this.sync()
        return
      }
      // 行正滑进落点：这里一次重算几十毫秒，等它停稳再做，动画不缺帧
      if (rowsMoving()) {
        this.noteTouched(ids)
        this.cancelStill()
        this.cancelStill = whenRowsStill(() => {
          this.sync()
          this.reconcileSelection()
          this.paintSelection()
        })
        return
      }
      if (ids.length > 0 || labelIds.length > 0) {
        /**
         * **拥有者自己的配置变了**（`_query`／`_views`／`_activeView`／名字）⇒ 重读重画。
         *
         * 段尾宿主原本靠装配层的 `renderMounts()` 补这一下；右槽窗口与正文内联体
         * 没有那条路径 —— 订阅是它们唯一的回声。`sync()` 只在条件／视图／上下文
         * 真变时重查：换视图（`viewKey` 变）与切片编辑都会重冻成员。
         */
        const owner = this.bound.owner
        const host = this.deps.host()
        // 拥有者自己的配置变了 ⇒ 重读重画。块拥有者的配置在块上；local tab 的配置在
        // 宿主 `_mounts` 里，所以认 host id——先前只认 block 拥有者，tab 那一栏改
        // 排序/筛选写进去了却不重画（「点了没生效」），只能靠整页 reload 兜，那会闪一下。
        const ownerTouched =
          (owner.kind === 'block' && ids.includes(owner.blockId)) ||
          (owner.kind === 'tab' && host && ids.includes(host.id))
        // 改自己标题/正文只动内容，查源、视图与抬头名字之外的配置都没变：不整片重装
        if (ownerTouched && (structural === true || this.viewSyncKey !== this.viewConfigKey())) {
          this.sync()
          return
        }
        // 只把真实改动的 ids 记进 stale 提示，不把纯显示名依赖源误标为结果过期
        if (ids.length > 0) this.noteTouched(ids)
        const patchIds = labelIds.length > 0 ? [...new Set([...ids, ...labelIds])] : ids
        // ⚠️ 每种视图种类在这里占一行：漏接不报错——配置写进去了、屏幕不动（「点了没生效」）。
        // 修补粒度按「重建会不会搬动编辑器 DOM」分：表格按行 patch；页签只认成员 id 签名
        // （切换条重建会搬身体编辑器，不能跟打字节奏走）。
        // children/items 源是活的：子块的正文/属性变了，那一行要跟着变（按 blockId 局部修补）
        syncLabelViews(patchIds, structural === true)
      }
      // 删除/移出结果集之后把选中集里的死人摘掉；勾选态跟着重画（不重排内容）
      this.reconcileSelection()
      this.paintSelection()
    })
  }

  /** 渲染器只认「这一块选没选」与「点一下怎么选」；全选/清空归抬头与批量条 */
  private selectionDeps():
    | {
        has: (id: string) => boolean
      }
    | undefined {
    const sel = this.selection
    if (!sel) return undefined
    return {
      has: (id) => sel.has(id),
    }
  }

  /** 全选/三态的作用域：查询结果命中集合（三个 tab 同一份；大纲展开的子块不是命中） */
  private selectionOrder(): readonly string[] {
    const view = this.defaultView()
    if (view?.kind === 'table') {
      if (this.table) return this.table.selectionOrder()
      if (this.grouped) return this.grouped.selectionOrder()
    }
    if (view?.kind === 'cards' && this.cards) return this.cards.selectionOrder()
    return this.records().map((r) => r.block.id)
  }

  /**
   * 结果集变了之后把选中集对齐：只留**当前这一屏还画得出的行**。
   * 块选区的替换/清空由编辑器回声推过来；这里只裁，不替换。
   */
  private reconcileSelection(): void {
    const sel = this.selection
    if (!sel) return
    sel.prune(new Set(this.selectionOrder()))
  }

  /**
   * 这张视图能不能逐条选：日历按天聚合、导图按节点展开，都没有「一条结果」可点，
   * 批量操作去大纲／表格／卡片里做。
   */
  canPick(): boolean {
    const kind = this.defaultView()?.kind
    return this.selection !== null && (kind === undefined || kind === 'table' || kind === 'cards') && this.selectionOrder().length > 0
  }

  endPick(): void {
    this.selection?.clear()
  }

  /** 选择态的可视投影：批量条、各渲染器与大纲行的选中底色（不重排内容） */
  private paintSelection(): void {
    const sel = this.selection
    const on = sel !== null && sel.picking && this.canPick()
    this.els.root.dataset.picking = on ? '1' : ''
    this.pickBar?.paint(on)
    if (!sel) return
    this.table?.syncSelection()
    this.grouped?.syncSelection()
    this.cards?.syncSelection()
    this.outline?.ed?.paintRowSelection()
  }

  /** 视图宿主的根（装配层把它放进挂载点：行内体的容器／窗口的身体格） */
  get root(): HTMLElement {
    return this.els.root
  }

  /** 大纲分支的编辑器（没有就在；表格分支下是 `null`） */
  get editor(): BlockEditor | null {
    return this.outline?.ed ?? null
  }

  /**
   * 记录面的右键：只认「这一屏里的一个记录行」，其余手势原样让路。
   *
   * 三道让路：
   *   · 输入控件（表格格子的 `input` 等）→ 原生菜单；
   *   · 标签走自己的菜单。行内原子、引用、属性图标保留自己的手势；
   *   · 里层编辑器（卡片/标题格正在编辑）→ 岛界规则：归里层。
   */
  private openRecordMenu(e: MouseEvent): void {
    const target = e.target
    if (!(target instanceof Element)) return
    const chip = target.closest<HTMLElement>('[data-tag-host] > .tag-chip[data-tag-id]')
    const hostId = chip?.parentElement?.dataset.tagHost
    if (this.deps.tagActions?.menu && hostId && chip?.dataset.tagId) {
      e.preventDefault()
      e.stopPropagation()
      this.deps.tagActions.menu(hostId, chip.dataset.tagId, chip, new DOMRect(e.clientX, e.clientY, 0, 0))
      return
    }
    if (!this.deps.blockMenu || target.closest('input, textarea, select')) return
    if (target.closest('[data-atom-id], [data-tag-id], [data-ref-to], [data-prop-id]')) return
    // 卡片正文平时是只读的行，虽然圈在岛里，却没有自己的菜单：右键仍归这张卡
    const readRow = target.closest('.block-rows') !== null && !(target as HTMLElement).isContentEditable
    if (!readRow && inForeignIsland(e, this.els.root)) return
    const el = target.closest<HTMLElement>('[data-block-id]')
    if (!el?.dataset.blockId || !this.els.root.contains(el)) return
    e.preventDefault()
    this.deps.blockMenu(el.dataset.blockId, new DOMRect(e.clientX, e.clientY, 0, 0), el)
  }

  private onTableMarkerClick(e: MouseEvent): void {
    const target = e.target
    if (!(target instanceof Element)) return
    const chip = target.closest<HTMLElement>('[data-tag-host] > .tag-chip[data-tag-id]')
    const marker = target.closest<HTMLElement>('[data-focus-for]')
    const blockId = chip?.dataset.tagId ?? marker?.dataset.focusFor
    const surface = chip ?? marker?.closest<HTMLElement>('.tv-row, .lt-cell, .lt-sub-item')
    if (!blockId || !surface || !this.els.root.contains(surface)) return
    // 格子的点击处理会把这一下当成「点正文进编辑」；捕获阶段先拦掉
    e.preventDefault()
    e.stopPropagation()
    this.cell.commit()
    this.deps.openBlock(blockId, openActionOf(e))
  }

  refreshTagActions(tagIds: ReadonlySet<string>): void {
    if (!this.deps.tagActions) return
    for (const slot of this.els.body.querySelectorAll<HTMLElement>('[data-tag-host]')) {
      const chips = [...slot.querySelectorAll<HTMLElement>(':scope > .tag-chip[data-tag-id]')]
      if (!chips.some((chip) => tagIds.has(chip.dataset.tagId!))) continue
      const block = this.deps.store.find(slot.dataset.tagHost!)
      if (block) syncChildren(slot, withTagActions(block, chips, this.deps.tagActions))
    }
  }

  dispose(): void {
    liveViewHosts.delete(this)
    this.offContextMenu()
    this.offRowPick?.()
    this.offMarkerClick()
    this.offStale()
    this.cancelStill()
    // 这一台宿主拆了，镜头浮层不能还挂着一份旧面板（关层会回调 onClose 清引用）
    if (this.optionsHost?.isConnected) this.deps.closeLens?.()
    this.optionsHost = null
    this.closePop()
    this.derivedFlush.dispose()
    this.dropQuerySources()
    this.baseTree = null
    this.sliceTree = null
    this.hits.dispose()
    this.outline?.dispose()
    this.outline = null
    this.dropBodies()
    this.title?.dispose()
    this.title = null
    this.cell.dispose()
    // 面拆了，面级身体缓存跟着拆（延后一拍：同一任务里被别的面重新 open 的会幸存）
    this.viewBodiesCache.dispose()
    this.automationBodiesCache.dispose()
    this.defBodiesCache.dispose()
    this.codeBodiesCache.dispose()
  }

  /**
   * 这次渲染实际读的是**谁的**配置、以及**哪一张**视图。
   *
   * 两条路：
   *   · 没有绑定 ⇒ 拥有者就是 `deps.owner`，视图就是它的默认激活项；
   *   · 有绑定 ⇒ 拥有者是绑定指向的那一块，视图按 `''`／`'outline'`／id 解出。
   *
   * ⚠️ 每次现读：配置可能被命令改过，缓存一份就等于承认「界面可以是旧的」。
   */
  private get bound(): {
    owner: ViewOwnerRef
    data: ViewOwnerData
    view: ViewConfig | null
    /** 目标还在，但它那张视图没了（要给用户一句实话） */
    degraded: boolean
    /** 目标块本身没了（悬空） */
    dangling: boolean
  } {
    const binding = this.deps.binding
    if (binding) {
      const target = this.deps.owners.readBinding(binding)
      if (!target) return { owner: this.deps.owner, data: { views: [] }, view: null, degraded: false, dangling: true }
      const data = this.deps.owners.read(target.owner) ?? { views: [] }
      const r = resolveBoundView(target, data)
      return { owner: target.owner, data, view: r.view, degraded: r.degraded, dangling: false }
    }
    const data = this.deps.owners.read(this.deps.owner) ?? { views: [] }
    return {
      owner: this.deps.owner,
      data,
      view: readViewSet(data).active,
      degraded: false,
      dangling: false,
    }
  }

  /** 这一份源（**派生**：query／children／items；派生栏走现算记录，不建源） */
  private get source(): Source {
    if (this.deps.derived) return { kind: 'children', blockId: this.deps.host().id }
    const { owner, data } = this.bound
    if (data.query) return isSqlQuerySpec(data.query) ? { kind: 'sql', spec: data.query } : { kind: 'query', spec: data.query }
    if (owner.kind === 'block') {
      const b = this.deps.kb.get(owner.blockId)
      if (b) return sourceOf(b, (id) => this.deps.kb.get(id))
      return { kind: 'children', blockId: owner.blockId }
    }
    return { kind: 'children', blockId: '' }
  }

  /**
   * **刷新重洗牌的种子**（会话态，不落盘）：
   * `displaySeed` 盖命名视图的显示序，`memberSeed` 盖查询成员序里 `random` 的种子。
   * 刷新是「再给我一批」，不是一次配置编辑——不写盘、不进撤销、不重装页面。
   */
  private displaySeed: number | undefined
  private memberSeed: number | undefined

  /** 当前这张视图（`null` ＝ 这一份源的默认看法） */
  private get view(): ViewConfig | null {
    if (this.deps.derived) return this.derivedView()
    const view = this.seededView(this.bound.view)
    // SQL 源没有“大纲”：没有激活视图时默认是一张平表；真正要加视图时再落盘
    if (view === null && this.source.kind === 'sql') return { id: '', kind: 'table' }
    return view
  }

  /** 把会话态的「刷新种子」盖到 `random` 键上（其余键原样；没有种子时返回原对象） */
  private seededView(v: ViewConfig | null): ViewConfig | null {
    if (!v?.sort?.some((k) => k.by === 'random') || this.displaySeed === undefined) return v
    return { ...v, sort: v.sort.map((k) => (k.by === 'random' ? { ...k, seed: this.displaySeed! } : k)) }
  }

  /**
   * 这一屏**生效的条件** ＝ 基础条件 ∩ 切片（AND 叠加，切片不替换基础条件）。
   *
   * 基础条件只有一份（`_query`，条件树编辑的就是它）；切片住在当前视图上。
   * 没有切片 ⇒ 原样返回，与只有基础条件时逐字相同。
   */
  private get effective(): QuerySpec | null {
    const src = this.source
    if (src.kind !== 'query') return null
    return this.seededSpec(slicedSpec(src.spec, withRefFilter(this.activeFilter, this.refFilter.current)))
  }

  /** 同 `seededView`：刷新种子盖到成员序的 `random` 键上 */
  private seededSpec(spec: QuerySpec): QuerySpec {
    if (!spec.sort?.some((k) => k.by === 'random') || this.memberSeed === undefined) return spec
    return { ...spec, sort: spec.sort.map((k) => (k.by === 'random' ? { ...k, seed: this.memberSeed! } : k)) }
  }

  /**
   * **此刻生效的切片**：激活了命名视图 ⇒ 它自己的 `filter`；否则是**默认看法**的
   * （拥有者那一格 `_defaultFilter`）。判据只有一条——**现在激活的是哪张视图**。
   *
   * 派生面没有拥有者 ⇒ 永远没有切片（它连基础条件都是现算的）。
   */
  private get activeFilter(): QueryNode | null {
    if (this.deps.derived) return null
    if (this.view) return this.view.filter ?? null
    const data = this.deps.owners.read(this.writeOwner)
    return data?.defaultFilter ?? null
  }

  /**
   * **行首路径关没关**：与 `activeFilter` 同一条读路——激活视图没有大纲（记录视图
   * 的路径走「路径」列），所以只有**默认看法**有这一格（拥有者的 `_defaultShowPaths`）。
   * 派生面自己带镜头格（挂载区装载时传），不走这里。
   */
  private get pathsHidden(): boolean {
    if (this.deps.derived) return false
    const data = this.deps.owners.read(this.writeOwner)
    return data?.defaultShowPaths === false
  }

  /** 分段大纲的折叠组（会话态；刷新回全开——密度出口不是结构） */
  private readonly groupCollapsed = new Set<string>()

  /** 组头名：日记天用日期，页/根用显示名（解析不到兜「无标题」，不露裸 id） */
  private pageGroupLabel(page: Block | undefined): string {
    if (!page) return t('ui.query.group.topLevel')
    if (isJournal(page)) return journalDateLabel(journalDate(page))
    return blockLabel(page, (id) => this.deps.kb.get(id))
  }

  /**
   * 冻结键里的视图位：切片住在视图上 ⇒ 换一张视图必须重算，
   * 哪怕两份条件串看起来一样（两张都无切片的视图也该各自冻各自的那一份）。
   */
  private get viewKey(): string {
    return this.view?.id ?? ''
  }

  /**
   * 派生栏的临时视图配置：**只有渲染需要的几样**（列／字段、分组键、这一屏的排序）。
   *
   * 不落盘、不复制：派生栏没有 `_views`。排序也只在这一次露面里活着（切走就回原序）——
   * 承认「派生栏的排序是设备状态」会顺手给它造一份配置，而它本来什么都没有。
   *
   * 卡片缺省画廊；日历的日期列用同一条兜底——第一个 `date` 定义，退到 `_date`。
   * 分组键是设备状态（挂载区抬头画的那颗下拉），卡片带键＝列（看板），表格带键＝分节。
   */
  private derivedView(): ViewConfig | null {
    const d = this.deps.derived!
    if (d.kind === 'outline') return null
    const sort = d.sort()
    const fallback = this.deps.kb.propDefs().find((def) => def.props?._kind === 'date')?.id ?? '_date'
    const base = derivedPanelView(
      d.kind,
      {
        ...(sort && sort.length > 0 ? { sort: [...sort] } : {}),
        ...(d.calendar ? { calendar: d.calendar } : {}),
        ...(d.cards ? { cards: d.cards } : {}),
        ...(d.displayOverride ? { displayProps: d.displayOverride } : {}),
      },
      { dateBy: fallback, groupBy: d.groupBy },
    )
    // 表格渲染必须拿到一份完整清单；面板另用「镜头显式值」判断是否自定义
    return d.kind === 'table' ? { ...base, displayProps: [...d.displayProps] } : base
  }

  /**
   * **这一份源这一屏实际要画的那张视图**（`null` ＝ 大纲）。
   *
   * 派生栏没有拥有者 ⇒ 它那份临时表格配置由这里现造（不落盘）；
   * 其余情形就是拥有者激活的那一张，没有就是大纲。
   */
  private defaultView(): ViewConfig | null {
    if (this.deps.derived) return this.derivedView()
    if (this.source.kind === 'sql') return this.bound.view ?? { id: '', kind: 'table' }
    return this.bound.view
  }

  /** 写配置时的拥有者（绑定 ⇒ 目标块；不是这一次的宿主） */
  private get writeOwner(): ViewOwnerRef {
    return this.bound.owner
  }

  /** 拥有者那一块（露面指的目标；local tab 没有块 ⇒ `undefined`） */
  private ownerBlock(): Block | undefined {
    const { owner } = this.bound
    return owner.kind === 'block' ? this.deps.kb.get(owner.blockId) : undefined
  }

  /** 这一次露面的宿主块 id（非 embed 绑定为空）；删除落点判据认它 */
  private get embedHostId(): string | undefined {
    const binding = this.deps.binding
    return binding?.kind === 'embed' ? binding.blockId : undefined
  }

  /* ---------------------------------------------------------- 装载 */

  /** 首次装载（或宿主换了） */
  mount(): void {
    this.staleIds.clear()
    this.warned = false
    this.frozen = null
    this.selection?.clear()
    this.sync(true)
  }

  // 同一拥有者能原地更换查询源。旧执行器仍会写共享的条数和刷新按钮，必须与源一起退场。
  private dropQuerySources(keep?: Source['kind']): void {
    if (keep !== 'sql' && this.sqlBody) {
      this.sqlBody.dispose()
      this.sqlBody = null
      this.els.refresh.disabled = this.filling
    }
    if (keep !== 'query' && (this.queryWindow || this.frozen)) {
      this.queryWindow?.dispose()
      this.queryWindow = null
      this.queryStream = null
      this.frozen = null
      this.pendingRefresh = null
      this.refreshSilent = false
      this.quietRefresh = false
      this.staleIds.clear()
      this.wasPanelPending = false
      this.els.pending.hidden = true
    }
  }

  /**
   * 装配层在每次装载之后叫一次：**画法变了就换分支**（激活视图被命令改过），
   * 没变就只把数据对齐（不整表重排 —— 那是「滚动一下整表重建」的来源）。
   */
  /**
   * **面板待定**：候选未装齐且屏上还没有可留住的答案（首开/换条件后零命中且流未到底）。
   *
   * 这一窗画待定占位而非空白/零条——空白在装载期读作「没有结果」，是谎报；
   * 到底或第一页带回命中后转正常画法（非排序逐页追加是流式，保留）。
   * 刷新中（`pendingRefresh`）旧答案在屏上，不算待定；流失败报过实话后退回真空态。
   */
  private panelPending(): boolean {
    if (this.deps.derived || !this.deps.loadCandidateWindow) return false
    // children 源从不起候选流；到底/失败与否只问当前这一个 RowWindow。
    if (this.source.kind !== 'query') return false
    const snap = this.queryWindow?.snapshot()
    if (!snap) return true
    if (snap.complete || snap.failed || this.pendingRefresh !== null) return false
    return (this.frozen?.hits.length ?? 0) === 0
  }

  sync(force = false): void {
    this.viewSyncKey = this.viewConfigKey()
    this.bindPageScroll()
    const b = this.deps.host()
    const view = this.defaultView()
    const sourceKind = this.source.kind
    this.dropQuerySources(sourceKind)
    const mode = view ? `${view.kind}:${view.id}` : `outline:${sourceKind}`
    if (this.warned === false && viewsBroken(this.ownerBlock())) {
      this.warned = true
      this.deps.toast?.(t('ui.view.broken'), 'warn')
    }
    /**
     * **这一次露面指的那张视图没了**：退回源的默认看法，但要说一句实话 ——
     * 静默退回等于「我选的表格怎么变成大纲了」，而用户没有任何线索能找回那次选择。
     */
    if (this.warned === false && this.bound.degraded) {
      this.warned = true
      this.deps.toast?.(t('ui.mount.viewGone'), 'warn')
    }
    // SQL 源：源在 `_query`、结果在只读 worker；不走块命中冻结与块视图渲染器
    if (sourceKind === 'sql') {
      this.syncSql(b, view)
      return
    }
    delete this.els.root.dataset.querySource
    this.els.sqlActions.hidden = true
    // 查询源：条件/上下文变了就重算冻结结果（不写块、不进撤销）
    // 派生栏是**只读关系视图**：不冻结、不标 stale —— 它每次都是现算的
    if (sourceKind === 'query') this.ensureFrozen()
    // 待定：候选未装齐且无答案可留 → 画占位（呼吸「正在载入…」＋条数待定），不画空白/零条
    if (this.panelPending()) {
      this.paintChrome(b, view)
      this.els.count.textContent = '—'
      this.els.count.classList.add('prop-pending')
      this.els.count.classList.add('pending-delay')
      this.els.count.setAttribute('aria-busy', 'true')
      this.els.pending.textContent = t('ui.query.loading')
      this.els.pending.hidden = false
      this.els.editor.hidden = true
      this.els.table.hidden = true
      if (!this.wasPanelPending) this.panelPendingAt = Date.now()
      this.wasPanelPending = true
      this.els.body.classList.remove('queryview-arrived')
      return
    }
    this.els.pending.hidden = true
    // 待定→真值的边沿：一次到达淡入（120ms、只动 opacity；逐帧 sync 不重播，
    // 播完即摘类——留着的话元素被搬一次家动画就重播，整面闪一次）
    if (this.wasPanelPending) {
      this.wasPanelPending = false
      if (Date.now() - this.panelPendingAt >= 120) armArrivedIn(this.els.body, 'queryview-arrived')
    }
    if (mode !== this.mode) this.selection?.clear()
    if (force || mode !== this.mode) {
      this.mode = mode
      this.paintChrome(b, view)
      const kind = view?.kind ?? 'outline'
      if (kind === 'outline') {
        this.showOutline()
        this.render()
      } else {
        this.showBody(view!)
      }
      this.reconcileSelection()
      this.paintSelection()
      return
    }
    this.paintChrome(b, view)
    // 分组键变了不换 mode（同一张视图）：body 得重摆成新分组
    const groupKey = view?.kind === 'table' ? (view.groupBy ?? '') : ''
    if (view && groupKey !== this.renderedGroupKey) {
      this.showBody(view)
      this.reconcileSelection()
      this.paintSelection()
      return
    }
    // 挂载面空态收口的恢复边：上轮零条藏了槽，记录回来时经 showBody 重建（实例已被卸掉）。
    // 大纲看法在 ViewHost 里是 view===null（kind 恒为非大纲五种才到这），不用单列排除。
    if (
      view &&
      this.deps.surface === 'mount' &&
      view.kind !== 'calendar' &&
      (this.records().length === 0 || this.els.table.hidden)
    ) {
      if (this.records().length === 0) this.suppressEmptyBody(view)
      else this.showBody(view)
      this.reconcileSelection()
      this.paintSelection()
      return
    }
    if (view?.kind === 'list-table') this.listTable?.render()
    else if (view?.kind === 'cards') {
      this.cards?.render()
    } else if (view?.kind === 'tabs') this.tabs?.render()
    else if (view?.kind === 'columns') this.columns?.render()
    else if (view?.kind === 'calendar') this.calendar?.render()
    else if (view?.kind === 'mindmap') this.mindmap?.render()
    else if (view?.kind === 'table') {
      if (this.grouped) this.grouped.render()
      else this.table?.sync()
    } else if (view) this.paintBodyFallback()
    else this.render()
    this.reconcileSelection()
    this.paintSelection()
  }

  /** SQL 源的同步：同一条拥有者/视图配置，身体交给 SqlQueryBody（只读执行 + 表/图渲染） */
  private syncSql(b: Block, view: ViewConfig | null): void {
    this.outline?.dispose()
    this.outline = null
    this.els.editor.replaceChildren()
    this.dropBodies()
    this.els.editor.hidden = true
    this.els.table.hidden = false
    if (!this.sqlBody) {
      this.sqlBody = new SqlQueryBody({
        blockId: () => this.ownerBlock()?.id ?? this.deps.host().id,
        spec: () => {
          const src = this.source
          return src.kind === 'sql' ? src.spec : null
        },
        view: () => this.view,
        ...(this.deps.sql ? { port: this.deps.sql } : {}),
        saveSpec: (spec, chart) => {
          const v = this.view
          if (chart && v && v.kind === 'chart' && v.id !== '') {
            this.deps.invoke('core.query/set-spec-chart', { owner: this.writeOwner, spec, viewId: v.id, chart })
            return
          }
          this.deps.invoke('core.query/set-spec', { owner: this.writeOwner, spec })
        },
        saveChart: (chart) => {
          const v = this.view
          if (!v || v.kind !== 'chart' || v.id === '') return
          this.deps.invoke('core.view/set-chart', { owner: this.writeOwner, viewId: v.id, chart })
        },
        openSource: (trigger) => this.openSqlSource(trigger),
        openChartOptions: (trigger, info) => this.openSqlChartOptions(trigger, info),
        openBlock: (id) => this.deps.openBlock(id),
        onState: ({ count, pending }) => {
          this.els.refresh.disabled = pending
          this.els.count.hidden = false
          this.els.count.textContent = count ?? '—'
          this.els.count.classList.toggle('prop-pending', pending)
          this.els.count.classList.toggle('pending-delay', pending)
          this.els.count.toggleAttribute('aria-busy', pending)
        },
        ...(this.deps.toast ? { toast: this.deps.toast } : {}),
      })
    }
    if (this.els.table.firstElementChild !== this.sqlBody.el) this.els.table.replaceChildren(this.sqlBody.el)
    this.els.root.dataset.querySource = 'sql'
    if (this.els.sqlActions.firstElementChild !== this.sqlBody.actions) this.els.sqlActions.replaceChildren(this.sqlBody.actions)
    this.els.sqlActions.hidden = false
    this.paintChrome(b, view)
    this.mode = `sql:${view?.id ?? view?.kind ?? ''}`
    this.els.stale.hidden = true
    this.sqlBody.update()
  }

  /** 视图配置快照（查询源＋视图配置＋拥有者/宿主）：不含块正文，改标题不算配置变化 */
  private viewConfigKey(): string {
    const { owner, data } = this.bound
    // 只有整屏面把名字画在自己抬头里；内联/投影/侧窗的名字在行上或自己的编辑器里
    const name =
      this.deps.surface === 'center' ? displayNameOf(this.ownerBlock() ?? this.deps.host()).trim() : ''
    return JSON.stringify([owner, data, this.view, this.deps.host().id, name])
  }

  /** 图表视图设置：基础语义配置与整份 ECharts 逃生口二选一；数据仍由查询结果填 */
  private openSqlChartOptions(trigger: HTMLElement, info: { schema: ResultSchema; auto: ChartConfig }): void {
    const view = this.view
    if (!view || view.kind !== 'chart' || view.id === '' || !this.deps.openLens) return
    const saved = view.chart
    const auto = info.auto
    const schema = chartSchemaOf(info.schema)
    const columns = schema.map((c) => c.name)
    const kinds = new Map(schema.map((c) => [c.name, c.kind]))
    const basic = saved?.echarts === undefined ? saved : undefined
    const cols = [
      ...new Set([
        ...columns,
        ...(basic?.x !== undefined ? [basic.x] : auto.x !== undefined ? [auto.x] : []),
        ...(basic?.y ?? auto.y ?? []),
      ]),
    ]
    const inResult = new Set(columns)
    const optionKind = (raw: unknown): ChartKind | null => {
      let option: unknown = raw
      if (typeof raw === 'string') {
        if (raw.trim() === '') return null
        try {
          option = JSON.parse(raw)
        } catch {
          return null
        }
      }
      if (!option || typeof option !== 'object' || Array.isArray(option)) return null
      const series = 'series' in option ? option.series : undefined
      const first = Array.isArray(series) ? series[0] : series
      if (!first || typeof first !== 'object' || Array.isArray(first)) return null
      const type = 'type' in first ? first.type : undefined
      if (type === 'line') return 'areaStyle' in first && first.areaStyle !== undefined ? 'area' : 'line'
      if (type === 'bar' || type === 'pie' || type === 'scatter') return type
      return null
    }
    const draft = {
      kind: (optionKind(saved?.echarts) ?? saved?.kind ?? auto.kind ?? 'bar') as ChartKind,
      x: basic?.x ?? auto.x ?? '',
      y: [...(basic?.y ?? auto.y ?? [])],
      horizontal: basic?.horizontal === true,
      stack: basic?.stack === true,
    }
    if (draft.kind === 'pie' && basic?.y === undefined && draft.y.length > 1) draft.y = draft.y.slice(0, 1)
    const box = document.createElement('div')
    box.className = 'sql-chart-editor'

    const types = document.createElement('div')
    types.className = 'sql-chart-types'
    const typeButtons = CHART_KINDS.map(kind => {
      const label = chartKindLabel(kind)
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'sql-chart-type'
      b.textContent = label
      b.dataset.chartType = kind
      b.addEventListener('click', () => {
        draft.kind = kind
        if (kind === 'pie' || kind === 'scatter') {
          draft.horizontal = false
          draft.stack = false
        }
        if (kind === 'pie' && draft.y.length > 1) draft.y = draft.y.slice(0, 1)
        syncTypeIntoOption(kind)
        syncYInputs()
        paintControls()
      })
      types.append(b)
      return b
    })

    box.append(types)

    const row = (labelText: string): { row: HTMLElement; label: HTMLElement } => {
      const r = document.createElement('div')
      r.className = 'sql-chart-row'
      const label = document.createElement('div')
      label.className = 'sql-chart-label'
      label.textContent = labelText
      r.append(label)
      box.append(r)
      return { row: r, label }
    }

    const xRow = row('')
    const xSelect = pickOne({
      className: 'sql-chart-select',
      options: cols.map((c) => ({ value: c, label: inResult.has(c) ? c : `${c}（${t('ui.sql.chartColumnMissing')}）` })),
      value: draft.x,
      placeholder: { value: '', label: t('ui.sql.chartAuto') },
      ariaLabel: t('ui.sql.chartCategory'),
    })
    xRow.row.append(xSelect)

    const yRow = row('')
    const yBox = document.createElement('div')
    yBox.className = 'sql-chart-cols'
    yRow.row.append(yBox)
    const yInputs = new Map<string, HTMLInputElement>()

    const toggles = document.createElement('div')
    toggles.className = 'sql-chart-toggles'
    const toggle = (labelText: string, checked: boolean, onChange: (on: boolean) => void): { wrap: HTMLElement; input: HTMLInputElement } => {
      const wrap = document.createElement('label')
      wrap.className = 'sql-chart-toggle'
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.checked = checked
      input.addEventListener('change', () => onChange(input.checked))
      const text = document.createElement('span')
      text.textContent = labelText
      wrap.append(input, text)
      toggles.append(wrap)
      return { wrap, input }
    }
    const horizontal = toggle(t('ui.sql.chartHorizontal'), draft.horizontal, (on) => {
      draft.horizontal = on
    })
    const stack = toggle(t('ui.sql.chartStack'), draft.stack, (on) => {
      draft.stack = on
    })
    box.append(toggles)

    const warn = document.createElement('div')
    warn.className = 'sql-chart-warn'
    warn.hidden = true
    box.append(warn)

    const advanced = document.createElement('details')
    advanced.className = 'sql-chart-advanced'
    advanced.open = false
    const summary = document.createElement('summary')
    summary.textContent = t('ui.sql.chartAdvanced')
    const ta = document.createElement('textarea')
    ta.className = 'ui-field sql-source-text sql-chart-json'
    ta.spellcheck = false
    ta.rows = 8
    ta.placeholder = t('ui.sql.chartJsonHelp')
    ta.value = saved?.echarts !== undefined ? JSON.stringify(saved.echarts, null, 2) : ''
    ta.setAttribute('aria-label', t('ui.sql.chartAdvanced'))
    advanced.append(summary, ta)
    box.append(advanced)
    const parsedOption = (): Record<string, unknown> | null => {
      if (ta.value.trim() === '') return null
      try {
        const value = JSON.parse(ta.value) as unknown
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
      } catch {
        return null
      }
    }
    const syncTypeIntoOption = (kind: ChartKind): void => {
      if (ta.value.trim() === '') return
      const option = parsedOption()
      if (!option) return
      const type = kind === 'area' ? 'line' : kind
      const patch = (raw: unknown): Record<string, unknown> => {
        const series = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {}
        series.type = type
        if (kind === 'area') series.areaStyle = series.areaStyle ?? {}
        else delete series.areaStyle
        return series
      }
      const raw = option.series
      const list = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : []
      option.series = list.length > 0 ? list.map(patch) : [patch(undefined)]
      ta.value = JSON.stringify(option, null, 2)
    }

    const bar = document.createElement('div')
    bar.className = 'sql-source-actions'
    const hint = document.createElement('span')
    hint.className = 'sql-source-hint'
    const backAdvanced = document.createElement('button')
    backAdvanced.type = 'button'
    backAdvanced.className = 'ui-btn sql-chart-basic'
    backAdvanced.textContent = t('ui.sql.chartBackBasic')
    backAdvanced.hidden = true
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'ui-btn'
    cancel.textContent = t('ui.props.cancel')
    const apply = document.createElement('button')
    apply.type = 'button'
    apply.className = 'ui-btn sql-source-save'
    apply.textContent = t('ui.sql.chartApply')
    bar.append(hint, backAdvanced, cancel, apply)
    box.append(bar)

    const isAdvanced = (): boolean => ta.value.trim() !== ''
    const syncYInputs = (): void => {
      for (const [col, input] of yInputs) {
        input.checked = draft.y.includes(col)
        input.disabled = kinds.get(col) === 'category' && !input.checked
      }
    }
    const basicConfig = (): ChartConfig => ({
      kind: draft.kind,
      ...(draft.x !== '' ? { x: draft.x } : {}),
      ...(draft.y.length > 0 ? { y: [...draft.y] } : {}),
      ...(draft.kind === 'bar' && horizontal.input.checked ? { horizontal: true } : {}),
      ...((draft.kind === 'bar' || draft.kind === 'line' || draft.kind === 'area') && stack.input.checked ? { stack: true } : {}),
    })
    const renderY = (): void => {
      yBox.replaceChildren()
      yInputs.clear()
      const options = cols.filter((c) => c !== draft.x)
      if (options.length === 0) {
        const empty = document.createElement('span')
        empty.className = 'sql-source-hint'
        empty.textContent = t('ui.sql.chartNoColumns')
        yBox.append(empty)
        return
      }
      for (const col of options) {
        const label = document.createElement('label')
        label.className = 'sql-chart-col'
        const input = document.createElement('input')
        input.type = 'checkbox'
        input.checked = draft.y.includes(col)
        const numeric = kinds.get(col) !== 'category'
        input.disabled = !numeric && !input.checked
        input.addEventListener('change', () => {
          if (input.checked) {
            if (draft.kind === 'pie') draft.y = [col]
            else if (!draft.y.includes(col)) draft.y.push(col)
          } else {
            draft.y = draft.y.filter((c) => c !== col)
          }
          if (draft.kind === 'pie') syncYInputs()
          else input.disabled = !numeric && !input.checked
          paintControls()
        })
        yInputs.set(col, input)
        const text = document.createElement('span')
        const colKind = kinds.get(col)
        text.textContent = inResult.has(col)
          ? colKind === 'category'
            ? `${col}（${t('ui.sql.chartNotNumeric')}）`
            : col
          : `${col}（${t('ui.sql.chartColumnMissing')}）`
        label.append(input, text)
        yBox.append(label)
      }
    }
    const paintControls = (): void => {
      const on = isAdvanced()
      box.dataset.advanced = on ? '1' : ''
      xRow.row.hidden = on
      yRow.row.hidden = on
      toggles.hidden = on
      backAdvanced.hidden = !on
      for (const b of typeButtons) {
        b.setAttribute('aria-pressed', b.dataset.chartType === draft.kind ? 'true' : 'false')
      }
      xRow.label.textContent = draft.kind === 'scatter' ? t('ui.sql.chartX') : t('ui.sql.chartCategory')
      yRow.label.textContent = draft.kind === 'scatter' ? t('ui.sql.chartY') : t('ui.sql.chartValues')
      xSelect.value = draft.x
      xSelect.setAttribute('aria-label', xRow.label.textContent)
      horizontal.wrap.hidden = draft.kind !== 'bar'
      stack.wrap.hidden = !(draft.kind === 'bar' || draft.kind === 'line' || draft.kind === 'area')
      hint.textContent = on ? t('ui.sql.chartAdvancedOn') : t('ui.sql.chartJsonHelp')
      if (on) {
        warn.hidden = true
        warn.textContent = ''
        return
      }
      const text = chartProblemsOf(basicConfig(), info.schema).map((problem) => t(problem.id, problem.params)).join('; ')
      warn.hidden = text === ''
      warn.textContent = text
    }
    xSelect.addEventListener('change', () => {
      draft.x = xSelect.value
      draft.y = draft.y.filter((c) => c !== draft.x)
      renderY()
      paintControls()
    })
    ta.addEventListener('input', () => {
      const kind = optionKind(ta.value)
      if (kind !== null) draft.kind = kind
      paintControls()
    })
    backAdvanced.addEventListener('click', () => {
      ta.value = ''
      advanced.open = false
      syncYInputs()
      paintControls()
      xSelect.focus()
    })
    renderY()
    paintControls()

    const close = (): void => this.deps.closeLens?.()
    const commit = (): void => {
      const rawAdvanced = ta.value.trim()
      let echarts: Record<string, unknown> | undefined
      if (rawAdvanced !== '') {
        let parsed: unknown
        try {
          parsed = JSON.parse(rawAdvanced)
        } catch (e) {
          hint.textContent = t('ui.sql.chartJson', { detail: e instanceof Error ? e.message : '' })
          return
        }
        const read = readChartOptionValue(parsed)
        if (!read.ok) {
          hint.textContent = t(read.id, read.params)
          return
        }
        echarts = read.option
      }
      const now = this.view
      if (!now || now.kind !== 'chart' || now.id === '') return close()
      const chart: ChartConfig = echarts ? { echarts } : basicConfig()
      this.deps.invoke('core.view/set-chart', { owner: this.writeOwner, viewId: now.id, chart })
      close()
    }
    cancel.addEventListener('click', close)
    apply.addEventListener('click', commit)
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        commit()
      }
    })
    this.deps.openLens({
      render: (host) => {
        host.classList.add('sql-chart-pop')
        host.replaceChildren(box)
        requestAnimationFrame(() => typeButtons[0]?.focus())
      },
      anchor: () => (trigger.isConnected ? trigger.getBoundingClientRect() : null),
      trigger,
      placement: 'below',
    })
  }

  /** SQL 源的手动编辑浮层：复用代码块写态同款 CM6（SQL 高亮/行号/折行），只改 `_query.sql` */
  private openSqlSource(trigger: HTMLElement): void {
    const src = this.source
    if (src.kind !== 'sql' || !this.deps.openLens) return
    const box = document.createElement('div')
    box.className = 'sql-source-editor'
    const bar = document.createElement('div')
    bar.className = 'sql-source-actions'
    const hint = document.createElement('span')
    hint.className = 'sql-source-hint'
    hint.textContent = t('ui.sql.editHint')
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'ui-btn'
    cancel.textContent = t('ui.props.cancel')
    const save = document.createElement('button')
    save.type = 'button'
    save.className = 'ui-btn sql-source-save'
    save.textContent = t('ui.sql.saveSource')
    bar.append(hint, cancel, save)
    let editor: CodeEditorHandle | null = null
    const close = (): void => this.deps.closeLens?.()
    const commit = (): void => {
      const now = this.source
      if (now.kind !== 'sql' || !editor) return close()
      this.deps.invoke('core.query/set-spec', { owner: this.writeOwner, spec: { ...now.spec, sql: editor.text() } })
      close()
    }
    cancel.addEventListener('click', close)
    save.addEventListener('click', commit)
    editor = mountCodeEditor({
      into: box,
      doc: src.spec.sql,
      lang: 'sql',
      className: 'sql-source-code',
      ariaLabel: t('ui.sql.editTitle'),
      history: true,
      onSave: commit,
      onCancel: close,
    })
    box.append(bar)
    this.deps.openLens({
      render: (host) => {
        host.classList.add('sql-source-pop')
        host.replaceChildren(box)
        requestAnimationFrame(() => editor?.focus())
      },
      anchor: () => (trigger.isConnected ? trigger.getBoundingClientRect() : null),
      trigger,
      placement: 'below',
      onClose: () => {
        editor?.dispose()
        editor = null
      },
    })
  }

  /**
   * 这一次求值的上下文：`$self`／剔除名单来自装配层；相对日期值位的基准**现算**。
   *
   * 为什么不随装配层一次性给：基准跟墙钟走（跨天要变），装一次就冻死了；
   * 也没有相对日期的查询不该带这一格——否则冻结键天天变，全库查询白白重算。
   */
  private evalContext(spec: QuerySpec): QueryContext {
    if (!usesToday(spec.where)) return this.deps.context
    const base = this.deps.today?.() ?? todayISO()
    return { ...this.deps.context, today: resolveTodayBase(spec, this.hostDate(), base) }
  }

  /** 宿主（`$self` 指的那一块）的日期；宿主不是日记块 ⇒ `undefined`（锚要藏起来） */
  private hostDate(): string | undefined {
    const selfId = this.deps.context.selfId
    if (selfId === undefined) return undefined
    const host = this.deps.kb.get(selfId)
    if (!host) return undefined
    const date = journalDate(host)
    return date === '' ? undefined : date
  }

  /**
   * 冻结结果：**只在五种情况下重算**。
   *
   *   · 还没有冻结（这一实例首次求值）；
   *   · 基础条件变了（编辑／撤销 ⇒ `specKey` 变）；
   *   · 切片变了（编辑这一张视图的 `filter` ⇒ `specKey` 也变，因为叠加在生效条件上）；
   *   · 换视图（`viewKey` 变 ⇒ 同一份条件不同看法，成员可能不同）；
   *   · 上下文变了（换宿主／换表面 ⇒ `contextKey` 变，`$self` 指向的根不同）。
   *
   * 于是不会出现「旧条件 ＋ 新结果」。⚠️ 这里**不写块**：结果与 `modified` 无关，
   * 也不进撤销栈。
   */
  /**
   * 求值域：有分页装载时＝已取的候选；整库模式下不传（求值天然完整）。
   *
   * ⚠️ **候选流一页都没装上时不能当过滤器**（空集会把全部命中滤掉）：
   * 整库模式（`store.partial` 为假）下 `loadCandidatePage` 每页早退、`next` 恒 null
   * ⇒ 流立刻「到底」而 `RowWindow.rows` 是空的。求值本身在整库上天然完整，
   * 这个空域只会把结果清零——「点刷新 0 条、再刷新还是 0 条」。判据是
   * **到底且没装过东西** ⇒ 域不存在（不过滤），而不是拿空集硬滤。
   */
  private domain(): ReadonlySet<string> | undefined {
    if (!this.deps.loadCandidateWindow) return undefined
    const snap = this.queryWindow?.snapshot()
    if (!snap) return new Set()
    if (snap.complete && snap.rows.length === 0) return undefined
    /**
     * **本屏自己新建的块也是候选**（看板列尾「新建」）：候选页是装载那一刻的快照，
     * 新块出生在游标之后、旧页里没有它；只按已取页过滤，会把「命中但还没枚举到」
     * 读成「不命中」（刷新按钮那条注释记的是同一个坑）。
     */
    return this.createdIds.size === 0 ? new Set(snap.rows) : new Set([...snap.rows, ...this.createdIds])
  }

  /**
   * **此刻（将要）画的是不是大纲**：报告给的记录看法只画命中那一行，读它的子级是白装；
   * 大纲会把命中块的子树摊在结果里 ⇒ 候选必须带**一层子级**，否则工作集里那些块
   * 是浅装进来的（`children` 空），展开箭头与「全部收起」都会消失——同一份查询在
   * 整库模式（全在内存）和大库（工作集）里长出两种样子。
   */
  private outlineKind(): boolean {
    return (this.defaultView()?.kind ?? 'outline') === 'outline'
  }

  /**
   * **候选要不要连一层子级一起装**：大纲摊子树要看；表格/卡片里只要出现「子块数」这一列
   * （显示或显示排序）也要——否则工作集下那一列恒为 0、排序也按 0 排。
   *
   * 传 `undefined`（而不是 false）给装载器：条件里有 `{children}` 时由它自己要求子级，
   * 不能在这里用假值把它盖掉。
   */
  private loadsChildren(): boolean | undefined {
    if (this.outlineKind()) return true
    const view = this.defaultView()
    if (!view) return undefined
    const keys = [...(view.displayProps ?? []), ...(view.sort?.map((s) => s.by) ?? [])]
    return keys.includes(CHILDREN_COLUMN) ? true : undefined
  }

  /** 换一份候选流窗口：条件 / 上下文 / 看法变化都从 RowWindow 的第一页重新开始。 */
  private resetQueryWindow(spec: QuerySpec, ctx: QueryContext): void {
    this.queryWindow?.dispose()
    const stream = this.deps.loadCandidateWindow
      ? new QueryCandidateStream(this.deps, spec, ctx, this.deps.host(), this.loadsChildren())
      : null
    this.queryStream = stream
    this.queryWindow = stream
      ? new RowWindow<string>(stream, { pageSize: QUERY_PAGE_SIZE, keyOf: (id) => id })
      : null
    this.evalRows = 0
    this.evalHits = []
    this.evalHitIds.clear()
    this.remoteEvaluated = false
  }

  /** 把内核本页精确命中并进当前结果（不再调本地 matcher） */
  private appendRemoteHits(spec: QuerySpec, ctx: QueryContext, fresh: readonly QueryHit[]): FrozenResult {
    this.remoteEvaluated = true
    this.evalHits ??= []
    const merged = this.evalHits.slice()
    for (const hit of fresh) {
      if (this.evalHitIds.has(hit.blockId)) continue
      this.evalHitIds.add(hit.blockId)
      merged.push(hit)
    }
    this.evalHits = merged
    return this.frozenOfHits(spec, ctx, merged)
  }

  /** 把一页新候选判进当前结果（严格批量判定，缺失事实时直接抛错而不是退回整域重算） */
  private appendPageHits(spec: QuerySpec, ctx: QueryContext, newIds: readonly string[]): FrozenResult {
    if (this.evalHits === null) this.evalHits = []
    /**
     * 逐页只判本页的新候选，不把已装工作集重跑一遍。排序条件不走这里；
     * `limit` 在这里收口（`matchIds` 拿无 limit 的条件，合并后才截断）。
     */
    const baseSpec = spec.limit !== undefined ? { ...spec, limit: undefined } : spec
    const fresh = this.deps.kb.matchIds(baseSpec, newIds, queryOptsOf(ctx))
    const merged = this.evalHits.slice()
    for (const hit of fresh) {
      if (this.evalHitIds.has(hit.blockId)) continue
      this.evalHitIds.add(hit.blockId)
      merged.push(hit)
    }
    const cap = queryLimitOf(spec.limit)
    const hits = merged.length > cap ? merged.slice(0, cap) : merged
    this.evalHits = hits
    return {
      specKey: specKeyOf(spec),
      viewKey: this.viewKey,
      contextKey: contextKey(ctx),
      hits,
    }
  }

  private frozenOfHits(spec: QuerySpec, ctx: QueryContext, hits: readonly QueryHit[]): FrozenResult {
    return {
      specKey: specKeyOf(spec),
      viewKey: this.viewKey,
      contextKey: contextKey(ctx),
      hits: [...hits],
    }
  }

  private ensureFrozen(): void {
    const spec = this.effective
    if (!spec) return
    const ctx = this.evalContext(spec)
    if (!frozenStale(this.frozen, spec, ctx, this.viewKey)) return
    /**
     * **拿到上一次完整答案就先画它，再后台重验**：新挂载（换块回来／重开查询栏）
     * 的首帧不该是待定或空。重验沿用刷新那条抑制中间态的路径，结果未变不重画。
     */
    if (this.queryCacheable()) {
      const cached = readFrozenCache(this.deps.store.swapCount, spec, ctx, this.viewKey)
      if (cached) {
        this.frozen = { ...cached }
        this.resetQueryWindow(spec, ctx)
        this.pendingRefresh = this.frozen
        this.refreshSilent = true
        if (this.deps.loadCandidateWindow) void this.fillPages()
        else this.finishRefresh()
        return
      }
    }
    /**
     * **候选流从头**：条件／视图／上下文变了，RowWindow 就换一代流。
     * 本帧先按已装载求值（可能少几行），随后一页页补——边装边出，不是静默少结果。
     */
    this.resetQueryWindow(spec, ctx)
    const before = this.frozen?.hits ?? []
    if (this.deps.queryEvaluated && this.deps.loadCandidateWindow) {
      // 内核负责真值：先保留旧答案/待定占位，候选页每回来一页就换成内核给出的精确命中
      this.frozen = {
        specKey: specKeyOf(spec),
        viewKey: this.viewKey,
        contextKey: contextKey(ctx),
        hits: before,
      }
      void this.fillPages()
      return
    }
    const sorted = (spec.sort?.length ?? 0) > 0
    const fullStream = sorted || needsForestWalk(spec.where)
    if (fullStream && this.deps.loadCandidateWindow && before.length > 0) {
      /**
       * **需要完整候选集的查询不在中途画**（排序要全集；`down`/`near`/`children`
       * 要等整树或子块装载齐）。
       * 但 `domain()` 此刻是刚清空的空集，拿它冻结得到的 0 条不是答案、只是流水线
       * 起点——直接画出来就是整屏空白，而且 `onPage` 为排序提前返回不会纠正它；
       * 装载一旦抛错 `catch` 也不碰 `frozen`，空白就一直留到重开。
       *
       * 留住上一答案的命中，只把三个键换成新 spec 的：屏幕停在旧行不是空白；
       * `frozenStale` 因键已更新而变假，期间别处打字不会再起一轮装载；而条件若
       * 真又变了（键对不上）仍会进这里、重 kick 候选流。排序的新序由 `fillPages`
       * 到底时按完整求值域重算并一次画出；装载失败则停在旧行、只报一句实话。
       */
      this.frozen = {
        specKey: specKeyOf(spec),
        viewKey: this.viewKey,
        contextKey: contextKey(ctx),
        hits: before,
      }
      void this.fillPages()
      return
    }
    void this.fillPages()
    this.frozen = freezeResult(spec, this.deps.kb, ctx, this.viewKey, this.domain())
    const dropped = droppedFrom(before, this.frozen.hits)
    if (dropped.length > 0 && before.length > 0) {
      this.deps.toast?.(t('ui.query.dropped', { count: dropped.length }), 'info')
    }
  }

  /**
   * **一页一页补候选**（候选流分页）：每取一页就重算一次冻结结果。
   *
   * 早停只有一条判据：**能增量判定且没有 `sort` 时**按命中数够一窗就停（文档序下
   * 「先出现的排在前面」，多取也不会改变已出行的位置）；有 `sort` 或需要整树/子块
   * 判定（`down`/`near`/`children`）必须取到底，再整域求值一次——逐页判既缺事实
   * 又会让成本随页数平方涨。
   *
   * 滚动触发的 `loadMore()` 只是再进一次这个循环——同一口径，没有第二条路。
   */
  private async fillPages(): Promise<void> {
    if (!this.deps.loadCandidateWindow) return
    if (this.filling) {
      this.fillAgain = true
      return
    }
    this.filling = true
    this.els.refresh.disabled = true
    try {
      do {
        this.fillAgain = false
        const win = this.queryWindow
        if (!win) break
        if (win.snapshot().complete) break
        const spec = this.effective
        if (!spec) return
        const ctx = this.evalContext(spec)
        const sorted = (spec.sort?.length ?? 0) > 0
        /**
         * 需要整棵树判定的形状（`down`/`near`/`children`）或后端没有批量判定接口时，
         * **必须取完整候选流再判一次**：逐页判会拿未装齐的子树/祖先做判定，而且每页
         * 重判已装工作集是平方成本。`up` 已由候选站祖先链增量判定，不在此列。
         */
        const fullStream = sorted || needsForestWalk(spec.where)
        const target = fullStream ? Infinity : this.windowTarget(spec, ctx)
        let grew = false
        for (let pages = 0; pages < 100_000; pages++) {
          const beforeCount = win.snapshot().rows.length
          const wasLoaded = win.snapshot().loadedOnce
          const snap = wasLoaded ? await win.more() : await win.open()
          if (this.queryWindow !== win) {
            this.fillAgain = true
            break
          }
          if (snap.failed) throw new Error(snap.error ?? 'query stream failed')
          const pageGrew = snap.rows.length > beforeCount
          grew = grew || pageGrew
          const remoteHits = this.queryStream?.takeHits()
          if (remoteHits !== undefined) {
            this.evalRows = snap.rows.length
            this.frozen = this.appendRemoteHits(spec, ctx, remoteHits)
            if (!fullStream && this.pendingRefresh === null) this.sync(true)
          } else if (!fullStream && pageGrew) {
            const fresh = snap.rows.slice(this.evalRows)
            this.evalRows = snap.rows.length
            /**
             * 逐页只判这一页的新候选：把已装工作集整份重判会让无命中/稀疏文本查询
             * 的求值成本随页数平方涨（页数 × 已装块数）。批量判定走严格 `matchIds`，
             * 不退回整域重算。
             */
            this.frozen = this.appendPageHits(spec, ctx, fresh)
            // 抑制中的刷新照旧重算（早停判据 `hits` 读的是它），只是不逐页画
            if (this.pendingRefresh === null) this.sync(true)
          }
          if (snap.complete || (this.frozen?.hits.length ?? 0) >= target) break
        }
        // 换窗时仍要经过循环尾的 fillAgain 判定，否则最新条件会一直等到滚动才首取。
        if (this.queryWindow !== win) continue
        const snap = win.snapshot()
        if (snap.complete || (fullStream && grew)) {
          this.frozen = this.remoteEvaluated && this.evalHits !== null
            ? this.frozenOfHits(spec, ctx, this.evalHits)
            : !fullStream && this.evalHits !== null
              ? this.frozenOfHits(spec, ctx, this.evalHits)
              : freezeResult(spec, this.deps.kb, ctx, this.viewKey, this.domain())
          this.rememberFrozen(spec, ctx, this.frozen)
          if (this.pendingRefresh === null) this.sync(true)
        }
      } while (this.fillAgain && !(this.queryWindow?.snapshot().complete ?? true))
    } catch (e) {
      // 流中途出错：回滚到刷新前的答案（屏幕本来就停在它上，不用画），说一句实话；
      // 待定占位随之退场（RowWindow 的 failed 也已置真），画真实空态。
      this.refreshSilent = false
      if (this.pendingRefresh !== null) {
        this.frozen = this.pendingRefresh
        this.pendingRefresh = null
      }
      this.deps.toast?.(t('ui.query.refreshFailed', { message: e instanceof Error ? e.message : String(e) }), 'warn')
    } finally {
      this.filling = false
      if (this.queryWindow) {
        this.els.refresh.disabled = false
        if (this.pendingRefresh !== null) this.finishRefresh()
        if (this.popHost?.isConnected) this.popRepaint?.()
      }
    }
  }

  private windowTarget(spec: QuerySpec, ctx: QueryContext): number {
    if (spec.limit !== undefined) return queryLimitOf(spec.limit)
    // 同一查询手动刷新保留已滚到的窗口；换条件不能背着旧命中数继续补页。
    const old = this.pendingRefresh
    if (old && !this.refreshSilent && !this.quietRefresh && !frozenStale(old, spec, ctx, this.viewKey)) {
      return Math.max(HITS_PER_WINDOW, old.hits.length)
    }
    return HITS_PER_WINDOW
  }

  private canLoadMore(): boolean {
    const snap = this.queryWindow?.snapshot()
    if (!snap || snap.complete) return false
    const spec = this.effective
    if (!spec) return false
    /**
     * **已经够数就别再取**：文档序 + 声明了 `limit` 时，再往后全是显示之外的行
     * （显示按 `limit` 截断）——继续取页只是白读。
     */
    return !(
      (spec.sort?.length ?? 0) === 0 &&
      spec.limit !== undefined &&
      (this.frozen?.hits.length ?? 0) >= queryLimitOf(spec.limit)
    )
  }

  /** 滚近底、引用面板继续统计：共享一份窗口和早停口径。 */
  private loadMore(): void {
    if (this.canLoadMore()) void this.fillPages()
  }

  /**
   * **滚近底 ⇒ 再取一页候选**：挂在这一屏自己的滚动容器上（最近的可滚动祖先）。
   *
   * 中心／右槽／浮层各是不同宿主，但没人需要知道是谁：谁的祖先在滚，就是谁在露面。
   * 只绑一次；绑不到（还没进 DOM／这一屏不滚）就下次 `sync` 再试。
   */
  private bindPageScroll(): void {
    if (this.scroller !== null) return
    const scroller = scrollParentOf(this.els.root)
    if (scroller === null) return
    this.scroller = scroller
    scroller.addEventListener(
      'scroll',
      () => {
        if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - PAGE_SCROLL_AHEAD) this.loadMore()
      },
      { passive: true },
    )
  }

  /**
   * 结构编辑的**编辑边界收口**：按当前树重算一次，并把上下文展开栈清掉。
   *
   * 与刷新按钮同一口径（少一句 toast）：树变了，旧的「哪些是命中、覆盖了哪几条」
   * 就不再描述这一屏。只在**自己**的结构编辑之后、下一次装载时做——打字途中不动，
   * 否则每敲一个字结果集都会重排。
   */
  private settleStructure(): void {
    if (!this.structureDirty) return
    this.structureDirty = false
    this.expanded = new Set()
    this.covers = new Map()
    this.staleIds.clear()
    // 与刷新同一条「按当前树重算」，但不报 toast：这是编辑边界的自动收口，
    // 不是用户按了刷新。被覆盖的命中仍会由祖先子树渲染出来，不该说「不再满足」。
    const spec = this.effective
    if (spec) {
      if (this.deps.queryEvaluated && this.deps.loadCandidateWindow) {
        this.refresh({ silent: true })
        return
      }
      const ctx = this.evalContext(spec)
      this.frozen = freezeResult(spec, this.deps.kb, ctx, this.viewKey, this.domain())
      this.evalRows = this.queryWindow?.snapshot().rows.length ?? 0
      this.evalHits = this.frozen.hits.slice()
      this.rememberFrozen(spec, ctx, this.frozen)
    }
  }

  /**
   * **刷新＝重新洗牌**：这一屏看得见的序里有 `random`，就换一个种子。
   *
   * 随机序的默认是「同一种子同一序」（刷新/重开不洗牌），而「刷新」正是用户要换一批的
   * 那一下——否则「随机」永远只有那一份固定序。种子住会话态（见 `displaySeed`）：
   * 一次点击不写盘、不产生撤销、不重装页面；重新打开这一屏回到配置里的种子。
   */
  private rerollRandom(): void {
    const seed = Date.now() % 2147483647
    const hasRandom = (keys: readonly SortKey[] | undefined): boolean => keys?.some((k) => k.by === 'random') === true
    if (hasRandom(this.view?.sort)) this.displaySeed = seed
    const src = this.source
    if (src.kind === 'query' && hasRandom(src.spec.sort)) this.memberSeed = seed
  }

  /**
   * 刷新按钮：**只重算这一个实例**（别的表面各自持有自己的那份，不受影响）。
   *
   * **流到底一次画**：刷新是问一次新答案，而旧答案还停在屏上——逐页补候选的中间态
   * 不是答案，画出来就是闪烁（每页一次整片拆建，页与页之间隔着 IPC＝独立帧）。
   * 候选流照旧逐页重算（喂早停判据），只是不逐页画；流停后 `finishRefresh`
   * 求值一次、报一次、画一次。「不在中途画」的判据与带排序的补页同一条，推广到显式刷新。
   */
  refresh(opts?: { silent?: boolean }): void {
    if (this.source.kind === 'sql') {
      this.sqlBody?.refresh()
      return
    }
    if (this.filling && !opts?.silent) return
    this.quietRefresh = opts?.silent === true
    try {
      this.rerollRandom()
      const spec = this.effective
      if (!spec) {
        this.quietRefresh = false
        return
      }
      /**
       * **候选流也从头**：新块可能还没被任一页装载过，只按旧求值域过滤会把
       * 新命中原样滤掉——「点刷新没反应」。求值挪到收口（`finishRefresh`）：
       * 重置瞬间求值域是空集，此刻算出的「0 条」是流水线的起点，不是答案。
       */
      this.resetQueryWindow(spec, this.evalContext(spec))
      // 刷新＝成员与顺序都换了：上一轮的上下文展开没有依据，从头来
      this.expanded = new Set()
      this.covers = new Map()
      this.staleIds.clear()
      this.structureDirty = false
      // 旧答案存住：收口时算「移除了几条」；流中途出错时回滚到它
      this.refreshSilent = false
      this.pendingRefresh = this.frozen
      if (this.deps.loadCandidateWindow) void this.fillPages()
      else this.finishRefresh()
    } catch (e) {
      this.quietRefresh = false
      this.pendingRefresh = null
      // 保留旧结果 + 明确告知（不静默清空）
      this.deps.toast?.(t('ui.query.refreshFailed', { message: e instanceof Error ? e.message : String(e) }), 'warn')
    }
  }

  /**
   * 刷新的唯一次收口：按**最终求值域**算一遍、报实话（移除了几条／刷新后几条）、画一次。
   * 抑制期间 `frozen` 可能停在中间域上（`onPage` 只为早停判据重算它），这里盖成最终答案。
   */
  private finishRefresh(): void {
    const old = this.pendingRefresh
    const silent = this.refreshSilent
    const quiet = this.quietRefresh
    this.refreshSilent = false
    this.quietRefresh = false
    this.pendingRefresh = null
    const spec = this.effective
    if (!spec) return
    const ctx = this.evalContext(spec)
    this.frozen = this.remoteEvaluated && this.evalHits !== null
      ? this.frozenOfHits(spec, ctx, this.evalHits)
      : freezeResult(spec, this.deps.kb, ctx, this.viewKey, this.domain())
    this.evalRows = this.queryWindow?.snapshot().rows.length ?? 0
    this.evalHits = this.frozen.hits.slice()
    this.evalHitIds = new Set(this.evalHits.map((h) => h.blockId))
    this.rememberFrozen(spec, ctx, this.frozen)
    if (silent) {
      // 后台重验：命中未变就不重画——首帧已经把旧答案画上去了，重排只会闪一下
      if (!old || !sameHitIds(old.hits, this.frozen.hits)) this.sync(true)
      return
    }
    if (old) {
      const dropped = droppedFrom(old.hits, this.frozen.hits)
      if (!quiet && dropped.length > 0) this.deps.toast?.(t('ui.query.dropped', { count: dropped.length }), 'info')
    }
    if (!quiet) this.deps.toast?.(t('ui.query.refreshed', { count: this.rowCount() }), 'ok')
    this.deps.onChange()
    this.sync(true)
  }

  /** 这一台配不配记跨实例冻结缓存：只有查询源、且走候选分页装载（部分装载） */
  private queryCacheable(): boolean {
    return !this.deps.derived && this.source.kind === 'query' && this.deps.loadCandidateWindow !== undefined
  }

  /** 完整答案（流到底）才进缓存：中途的域只是流水线起点，存了会把半截结果当答案 */
  private rememberFrozen(spec: QuerySpec, ctx: QueryContext, frozen: FrozenResult): void {
    if (!this.queryCacheable() || this.queryWindow?.snapshot().complete !== true) return
    writeFrozenCache(this.deps.store.swapCount, spec, ctx, this.viewKey, frozen)
  }

  private rowCount(): number {
    const src = this.source
    if (src.kind === 'sql') return 0
    if (src.kind === 'query') return (this.frozen?.hits ?? []).length
    // 结构映射表的行＝各列的第 j 项（表头不占一行），与渲染器同一份派生
    // 结构映射表只接 children 源（要对齐「第 k 个孩子」，查询命中不是树）
    if (this.view?.kind === 'list-table' && src.kind === 'children') {
      return listTableOf(src.blockId, this.deps.kb).rows.length
    }
    return src.kind === 'children' ? this.deps.kb.children(src.blockId).length : 0
  }

  /* ---------------------------------------------------------- 抬头 */

  private paintMask(src: Source, view: ViewConfig | null): boolean {
    const note = this.els.hiddenNote
    const kb = this.deps.kb
    const groups = !this.deps.derived && src.kind === 'children' && groupsByStructure(view)
      ? structuralColumnsOf(src.blockId, kb).flatMap((col) => col.items)
      : null
    // SQL 的条数由 worker 回报，派生栏由挂载区画；结构分组的记录是卡片，不是组。
    if (!this.deps.derived && src.kind !== 'sql') {
      const n = groups?.length ?? this.rowCount()
      const text = src.kind === 'query' ? t('ui.query.count', { count: n }) : t('ui.view.count', { count: n })
      if (this.els.count.textContent !== text) this.els.count.textContent = text
    }
    const prev = this.maskIds
    const rows = !this.deps.derived && src.kind === 'children' && view?.filter
      ? groups ?? kb.children(src.blockId).filter((b) => !isDeleted(b))
      : null
    const next = rows ? maskIdsOf(view?.filter, kb, rows.map((b) => b.id)) : null
    this.maskIds = next
    const hidden = rows && next ? rows.length - next.size : 0
    note.hidden = hidden === 0
    if (hidden > 0) {
      note.textContent = t('ui.view.hidden', { count: String(hidden) })
      note.dataset.tip = t('ui.view.hiddenClear')
    }
    return !!prev && !!next && (prev.size !== next.size || [...next].some((id) => !prev.has(id)))
  }

  private paintChrome(b: Block, view: ViewConfig | null): void {
    this.els.root.hidden = false
    const derived = this.deps.derived
    const src = this.source
    const query = !derived && (src.kind === 'query' || src.kind === 'sql')
    // 新命中不在旧结果里，不会点亮过期提示；是否能刷新只由源决定。
    this.els.refresh.hidden = !query
    const name = displayNameOf(b).trim()
    /**
     * 查询源保留名字（它自己就是这张视图的标题）；
     * children/items 源的根行就在上面，抬头再写一遍同一句就是重复。
     * **内联体也不写名字**：查询块那一行已经显示过它 —— 同一句话同屏两遍是噪声。
     */
    /**
     * **露面（投影）总是写名字**：那一行自己的正文槽是空的（露面块不写正文），
     * 名字没有第二处可显示 —— 不写的话这张表/这份结果就没有抬头。
     * 内联体与侧窗不写：那一行上已经有块名了（同一句话同屏两遍是噪声）。
     */
    const embed = this.deps.surface === 'embed'
    /**
     * 抬头写不写名字：
     *   · **挂载栏不写**：那一栏挂在块底下，栏的 tab 已经说明了它是谁；再写一遍块名
     *     只会让「块内容 ＋ 条数」读成两行标题（新查询尤其明显）。
     *   · **内联体／侧窗不写**：那一行上已经有块名了（同一句话同屏两遍是噪声）。
     *   · **投影写**：露面块自己的正文槽是空的，名字没有第二处可显示。
     */
    /**
     * **名字画在哪**：
     *   · 投影（`embed`）：画在**块标那一行**（`titleInto`，与正文里那个查询块同一形状）
     *     ⇒ 面板抬头不再写名字（同一句话同屏两遍是噪声）；
     *   · 内联体／侧窗／挂载栏：那一行上已经有块名 ⇒ 也不写；
     *   · 整屏：抬头就是这一屏的标题 ⇒ 写。
     */
    this.els.title.hidden =
      embed || !query || this.deps.surface === 'inline' || this.deps.surface === 'dock' || this.deps.surface === 'mount'
    /**
     * **投影的抬头不在这里写**：它是构造时挂上的常驻编辑器（`TitleEditor`）。
     * 这里再写一次 `textContent` 就会把那一台正在打字的岛整个清掉。
     * 名字为空时由那台编辑器的占位句说明，不另挂 `data-empty-text`。
     */
    if (!embed) this.els.title.textContent = query ? (name === '' ? t('ui.query.untitled') : name) : ''
    this.paintMask(src, view)
    if (!derived && src.kind !== 'sql') {
      // 待定样式只在 panelPending 分支挂上，正常画法每次从这里摘掉（count 元素长驻）
      this.els.count.classList.remove('prop-pending')
      this.els.count.classList.remove('pending-delay')
      this.els.count.removeAttribute('aria-busy')
    }
    // 分栏是排版，不是一批记录：「N 项」没有意义
    this.els.count.hidden = Boolean(derived) || view?.kind === 'columns'
    // 大纲折叠的次要文案由 `render()` 现算（它才知道这一屏画了几行）；其余分支没有折叠
    if (!query || view !== null) this.els.topCount.hidden = true
    this.paintTools()
    this.repaintPanels()
    // 派生栏是只读关系视图 ⇒ 不给新建/改名；
    // 导图的「新项」归到节点上（每个节点一颗＋新增子块），抬头再加一行只落到根末尾
    this.els.newRow.hidden = Boolean(derived) || query || view?.kind === 'mindmap'
    /**
     * 这一颗 `＋` 在两种表里长的是**不同的东西**：平表加一行（＝一个直接子块），
     * 结构映射表加一列（顶部多一个直接子块，它的孩子成为这一列的各项）。
     * 文案跟着视图走，不另开按钮。
     */
    const list = view?.kind === 'list-table'
    const columns = view?.kind === 'columns'
    const newRowLabel = list || columns ? t('ui.view.newColumn') : t('ui.view.newRow')
    const newRowIco = document.createElement('span')
    newRowIco.className = 'queryview-newrow-ico'
    newRowIco.setAttribute('aria-hidden', 'true')
    renderIcon(newRowIco, 'lucide:plus', 'plus', 'sm')
    const newRowText = document.createElement('span')
    newRowText.className = 'queryview-newrow-label'
    newRowText.textContent = newRowLabel
    this.els.newRow.replaceChildren(newRowIco, newRowText)
    this.els.newRow.setAttribute('aria-label', newRowLabel)
    this.els.newRow.dataset.tip = columns ? t('ui.columns.newTitle') : list ? t('ui.view.newColumnTitle') : t('ui.view.newRowTitle')
    this.paintStale()
    this.paintFilters()
    this.paintConditions()
    this.paintViews(b, view)
  }

  /** `_tags` 的组名解析：标签块的显示名（列头与选项都从这一份走；兜底只有「无标题」一种） */
  private tagChoices(): readonly { id: string; label: string }[] {
    return this.deps.kb.tags().map((b) => ({ id: b.id, label: blockLabel(b, (x) => this.deps.kb.get(x)) }))
  }

  /** 抬头上那颗「按本页日期」：只在条件编辑开着时出现，它改的也是条件 */
  private paintFilters(): void {
    const box = this.els.filters
    const spec = this.baseSpec()
    const anchor = spec && this.conditionsOpen() ? this.anchorEl(spec) : null
    box.replaceChildren(...(anchor ? [anchor] : []))
    box.hidden = anchor === null
  }

  /**
   * 抬头上的**锚**：「今天」相对哪一天。只有条件里真有相对日期、且宿主是日记块时才出现
   * （没有相对日期的查询给这颗开关是噪声；宿主没有日期时它也无处锚）。
   *
   * 它写的是**基础条件**的 `todayFrom`（与条件树同一个 `set-spec` 路径）：
   * 锚改变的是哪些块命中——查询语义，不是看法配置。
   */
  private anchorEl(spec: QuerySpec): HTMLElement | null {
    if (!usesToday(spec.where)) return null
    if (this.hostDate() === undefined) return null
    const label = document.createElement('label')
    label.className = 'queryview-chip queryview-chip--anchor'
    label.dataset.tip = t('ui.query.usePageDateHint')
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.dataset.queryChip = 'anchor'
    input.checked = spec.todayFrom === 'host'
    input.addEventListener('change', () => {
      const next: QuerySpec = { ...spec }
      if (input.checked) next.todayFrom = 'host'
      else delete next.todayFrom
      this.deps.invoke('core.query/set-spec', { owner: this.writeOwner, spec: next })
    })
    const text = document.createElement('span')
    text.textContent = t('ui.query.usePageDate')
    label.append(input, text)
    return label
  }

  private paintTools(): void {
    const src = this.source
    const view = this.view
    const axes = axesFor(src, view?.kind ?? 'outline')
    const derived = this.deps.derived !== undefined
    const base = this.baseSpec()
    this.els.filterBtn.hidden = derived || (base === null && !axes.includes('filter'))
    if (!this.els.filterBtn.hidden) {
      const count = (n: QueryNode | null): number => (filterNodeActive(n) ? (quickFilterNodeLeafCount(n) ?? 1) : 0)
      const n = count(base?.where ?? null) + count(this.activeFilter) + (src.kind === 'query' ? this.refFilter.paint() : 0)
      paintIconTool(this.els.filterBtn, {
        icon: 'lucide:list-filter',
        tip: n > 0 ? t('ui.view.tool.filterOn', { count: n }) : t('ui.view.tool.filter'),
        on: n > 0,
      })
      this.els.filterBtn.setAttribute('aria-expanded', this.conditionsOpen() ? 'true' : 'false')
    }
    const outline = view === null && src.kind === 'query'
    this.els.arrangeBtn.hidden = derived || (!outline && src.kind !== 'query' && !axes.includes('sort') && !axes.includes('group'))
    if (!this.els.arrangeBtn.hidden) {
      const group = view === null ? this.outlineGroup() : groupsByStructure(view) ? '' : (view.groupBy ?? '')
      const sort = (view ? view.sort : src.kind === 'query' ? src.spec.sort : undefined) ?? []
      const text = arrangeText(group, sort, (id) => this.fieldName(id))
      paintIconTool(this.els.arrangeBtn, {
        icon: 'lucide:arrow-down-up',
        tip: text === '' ? t('ui.view.tool.arrange') : t('ui.view.tool.arrangeOn', { text }),
        on: text !== '',
      })
      this.els.arrangeBtn.setAttribute('aria-haspopup', 'dialog')
    }
  }

  private fieldName(id: string): string {
    const def = this.deps.kb.get(id)
    return def ? blockLabel(def, (x) => this.deps.kb.get(x)) : (systemQueryFieldLabel(id) ?? t('ui.query.fieldMissing'))
  }

  private arrangeAxes(): Pick<ArrangeModel, 'group' | 'sort'> {
    const src = this.source
    const view = this.view
    const owner = this.writeOwner
    const axes = axesFor(src, view?.kind ?? 'outline')
    const outline = view === null && src.kind === 'query'
    const records = this.records()
    const fields = this.deps.fields(src.kind === 'query' ? src.spec : undefined)
    const sortable = outline || (view !== null && axes.includes('sort') && view.kind !== 'list-table')
    const structure = view?.kind === 'cards' && src.kind === 'children'
    return {
      ...(outline || (view !== null && axes.includes('group'))
        ? {
            group: groupAxisOf({
              current: view === null ? this.outlineGroup() : groupsByStructure(view) ? STRUCTURE_GROUP : (view.groupBy ?? ''),
              records,
              fields,
              cardinalityOf: (id) => this.cardinalityOf(id),
              multi: view === null ? 'first' : 'each',
              ...(structure ? { extra: [{ id: STRUCTURE_GROUP, label: t('ui.query.group.structure'), icon: 'lucide:list-tree' }] } : {}),
              pick: (key) =>
                this.deps.invoke('core.view/set-group', {
                  owner,
                  viewId: view?.id ?? '',
                  groupBy: key === STRUCTURE_GROUP ? '' : key,
                  ...(key === STRUCTURE_GROUP ? { structure: true } : {}),
                }),
            }),
          }
        : {}),
      ...(sortable
        ? {
            sort: sortAxisOf({
              keys: (view ? view.sort : src.kind === 'query' ? src.spec.sort : undefined) ?? [],
              fields,
              multi: () => this.openLens(this.els.arrangeBtn, 'sort'),
              write: (next) => {
                if (view) {
                  this.deps.invoke('core.view/set-sort', { owner, viewId: view.id, sort: next })
                  return
                }
                if (src.kind !== 'query') return
                const spec = { ...src.spec }
                if (next.length > 0) spec.sort = next
                else delete spec.sort
                this.deps.invoke('core.query/set-spec', { owner, spec })
              },
            }),
          }
        : {}),
    }
  }

  private openArrange(): void {
    const btn = this.els.arrangeBtn
    this.deps.openLens?.({
      render: (box) => {
        this.holdPop(box)
        this.popRepaint = renderArrange(
          box,
          () => {
            const src = this.source
            return {
              ...this.arrangeAxes(),
              ...(src.kind === 'query'
                ? {
                    limit: {
                      value: src.spec.limit ?? 0,
                      write: (n: number) => {
                        const spec = { ...src.spec }
                        if (n > 0) spec.limit = n
                        else delete spec.limit
                        this.deps.invoke('core.query/set-spec', { owner: this.writeOwner, spec })
                      },
                    },
                  }
                : {}),
            }
          },
        )
      },
      anchor: () => this.lensAnchor(btn),
      trigger: btn,
      placement: this.deps.surface === 'dock' ? 'left' : 'below',
    })
  }

  /**
   * 切走页面时这一台只是离屏、不销毁（行身体有缓存），所以按「还在不在屏上」关面板。
   * 整屏重画会先摘后挂，回调在那之后才到，不会误关。
   */
  private holdPop(box: HTMLElement): void {
    this.popWatch?.disconnect()
    this.popHost = box
    this.popRepaint = null
    this.popWatch = new IntersectionObserver(() => {
      if (!this.els.root.isConnected) this.closePop()
    })
    this.popWatch.observe(this.els.root)
  }

  /** 面板开着时换了视图、别处改了配置：照现状重画 */
  private repaintPanels(): void {
    this.repaintOptions()
    if (this.popHost?.isConnected) this.popRepaint?.()
  }

  /** 这一台拆了，它开着的面板跟着关：留在屏上点了只会写错地方 */
  private closePop(): void {
    if (this.popHost?.isConnected) this.deps.closeLens?.()
    this.releasePop()
  }

  private releasePop(): void {
    this.popWatch?.disconnect()
    this.popWatch = null
    this.popHost = null
    this.popRepaint = null
  }

  /** 默认大纲按什么分段（`''` ＝ 不分）；命名视图的分组在它自己身上 */
  private outlineGroup(): string {
    return this.deps.derived || this.view ? '' : (this.deps.owners.read(this.writeOwner)?.defaultGroup ?? '')
  }

  /* ---------------------------------------------------------- 快速筛选 */

  /**
   * 镜头面板的锚点：宽面贴图标；**右槽贴这一栏的左缘**。
   *
   * 右槽只有 320px（窄档 180px），拿图标矩形向左开仍会横跨整栏——面板会盖住
   * 下面的行。把锚点推到栏的左缘，面板整体落在主内容一侧，右槽的行保持可见。
   */
  private lensAnchor(btn: HTMLElement): DOMRect | null {
    if (!btn.isConnected) return null
    if (this.deps.surface !== 'dock') return btn.getBoundingClientRect()
    const shell = this.els.root.closest('.dock-card') ?? this.els.root
    if (!shell.isConnected) return null
    const box = shell.getBoundingClientRect()
    const rect = btn.getBoundingClientRect()
    return new DOMRect(box.left, rect.top, 0, rect.height)
  }

  /**
   * 显示哪些内容（`view`）与按多个属性排（`sort`）共用的浮层。宽面从图标下方开；右槽（`dock`）向主内容
   * 一侧开——320px 的列里放不下四节面板，弹层盖住结果就看不见「点一颗 chip 行怎么变」。
   */
  private openLens(btn: HTMLElement, part: OptionsPart): void {
    if (!this.deps.openLens) return
    // 每次打开都重建：候选只在打开时算一次，沿用旧的那台会一直是第一次打开时的结果
    this.optionsUi = null
    this.optionsPart = part
    this.deps.openLens({
      render: (host) => {
        // 旧断言按 `.queryview-optionspanel` 找面板；这个类只是浮层宿主的定位钩子，
        // 不带 `.queryview-sortpanel` 的边框/内距，样式仍由 `.vopt` 自己负责。
        host.classList.add('queryview-optionspanel', 'lenspop')
        this.optionsHost = host
        this.repaintOptions()
      },
      anchor: () => this.lensAnchor(btn),
      trigger: btn,
      placement: this.deps.surface === 'dock' ? 'left' : 'below',
      onClose: () => {
        this.optionsHost = null
      },
    })
  }

  /** 面板内容重画（配置一律现读；切视图/写配置后由 paintChrome 顺带调） */
  private repaintOptions(): void {
    const panel = this.optionsHost
    if (!panel) return
    if (!this.optionsUi) this.optionsUi = createViewOptionsPanel(this.viewOptionsArgs(this.optionsPart))
    if (this.optionsUi.root.parentElement !== panel) panel.replaceChildren(this.optionsUi.root)
    this.optionsUi.render()
  }

  /**
   * 视图选项的宿主面事实（面板与二级菜单共用）：读哪张视图、源是什么、候选怎么解析。
   * `part` 只给旧镜头面板用；菜单总是全轴（按矩阵过滤）。
   */
  private viewOptionsArgs(part?: OptionsPart): ViewOptionsArgs {
    type Cands = { records: readonly ViewRecord[]; chips: QuickFilterCandidates }
    let cached: Cands | null = null
    const candidates = (): Cands => {
      if (cached) return cached
      const src = this.source
      if (src.kind === 'query') {
        cached = this.filterCandidates()
        return cached
      }
      const records = this.records()
      const fields = this.deps.fields(undefined)
      const labelOfId = (id: string): string => {
        const b = this.deps.kb.get(id)
        return b ? blockLabel(b, (x) => this.deps.kb.get(x)) : ''
      }
      cached = {
        records,
        chips: viewQuickFilterCandidates(records, {
          table: fieldTableOf(this.deps.kb.roots()),
          fields,
          labelOfId,
          namesOfId: (id) => {
            const b = this.deps.kb.get(id)
            return b ? aliasesOf(b) : []
          },
        }),
      }
      return cached
    }
    return {
      ...(part ? { part } : {}),
      owner: this.writeOwner,
      viewId: () => this.view?.id ?? '',
      invoke: (name, args) => this.deps.invoke(name, args),
      openDirMenu: this.deps.openDirMenu,
      surface: {
        read: () => ({
          view: this.view,
          source: this.source,
          filter: this.activeFilter,
          display: this.view ? this.view.displayProps : this.deps.owners.read(this.writeOwner)?.defaultDisplayProps,
          // 行首路径／分段是缺省层的两个位：seg 现读；不接这两条就永远停在「显示／不分段」
          pathsHidden: this.pathsHidden,
          pathsGrouped: !this.view && this.deps.owners.read(this.writeOwner)?.defaultGroup === PAGE_COLUMN,
        }),
        fields: () => this.deps.fields(this.source.kind === 'query' ? this.source.spec : undefined),
        records: () => this.records(),
        filterCandidates: () => candidates().records,
        candidates: () => candidates().chips,
        atomLabel: (atom) => this.atomLabel(atom),
        atomColor: (atom) => this.atomColor(atom),
        cardinalityOf: (id) => this.cardinalityOf(id),
        // 自定义编辑态的预选基线：表格＝计算列；rich 看法＝这批记录里真有值的键
        displayDefaults: () => {
          if (this.view?.kind === 'table') {
            return defaultDisplayPropsFor(this.source, this.deps.kb, { hits: this.frozen?.hits ?? [] })
          }
          const keys = new Set<string>()
          for (const r of this.records()) {
            for (const [k, val] of Object.entries(r.values)) {
              // 系统槽（`_aliases`／`_lists`／`_tags`…）不是「这一面能露的属性」：
              // 它们会把首次勾选的基线带脏，写进白名单就是没人能画的键
              if (k.startsWith('_')) continue
              if (val !== undefined && val !== null && val !== '' && !(Array.isArray(val) && val.length === 0)) keys.add(k)
            }
            if (r.tags.length > 0) keys.add(TAGS_COLUMN)
          }
          return [...keys]
        },
      },
      ...(this.deps.openChildProps ? { openChildProps: this.deps.openChildProps } : {}),
    }
  }

  /**
   * 候选来自**未筛**的结果集（`this.effective` 是基础条件 ∩ 切片；这里只跑基础条件）。
   *
   * 为什么不用手里那份冻结结果：它是筛过的。用它当候选源，排除一颗 chip 会让它
   * 自己从候选里消失、计数也会随手指变化——「摘掉一颗一切回来」就没了参照。
   * 只在打开面板时算一次（一次查询，5 万块约 5ms），不进绘制路径。
   */
  private filterCandidates(): { records: readonly ViewRecord[]; chips: QuickFilterCandidates } {
    const src = this.source
    if (src.kind !== 'query') return { records: [], chips: quickFilterCandidates([]) }
    const records = resolveRows(evaluateQuerySpec(src.spec, this.deps.kb, this.evalContext(src.spec)), this.deps.kb)
    const fields = this.deps.fields(undefined)
    const labelOfId = (id: string): string => {
      const b = this.deps.kb.get(id)
      return b ? blockLabel(b, (x) => this.deps.kb.get(x)) : ''
    }
    return {
      records,
      chips: viewQuickFilterCandidates(records, {
        table: fieldTableOf(this.deps.kb.roots()),
        fields,
        labelOfId,
        namesOfId: (id) => {
          const b = this.deps.kb.get(id)
          return b ? aliasesOf(b) : []
        },
      }),
    }
  }

  /**
   * chip 的显示名：页与标签都按 **id 现解析**（条件语言里 `{tag}` 存标签块 id，
   * 不存名字——名字会随改名失配）。
   *
   * 旧库里可能还留着按名字写的 tag atom（238 早期形状）：`kb.get` 查不到就原样
   * 当名字显示，不把它丢掉，也不露裸 id。目标没了才说「无标题」。
   */
  private atomLabel(atom: QuickFilterAtom): string {
    const typed = quickFilterAtomText(atom)
    if (typed !== null) return t('ui.filter.textWord', { q: typed })
    if ('role' in atom) return t('ui.query.role.journal')
    const id = quickFilterAtomId(atom)
    const b = this.deps.kb.get(id)
    const label = b ? blockLabel(b, (x) => this.deps.kb.get(x)) : t('ui.page.untitled')
    return quickFilterAtomIsUnder(atom) ? `${label} ${t('ui.filter.underSuffix')}` : label
  }

  /** 筛选里指向一块的值染身份色：与 `atomLabel` 同一条按 id 现解析。 */
  private atomColor(atom: QuickFilterAtom): string | undefined {
    return this.targetColorOf(quickFilterAtomId(atom))
  }

  private targetColorOf(id: string): string | undefined {
    const b = this.deps.kb.get(id)
    return b ? prop<string>(b, COLOR_PROP) : undefined
  }

  /** 查询自己的条件；投影不给改（那是源块的，一扇窗里不该改所有人的查询），记录视图没有 */
  private baseSpec(): QuerySpec | null {
    if (this.deps.derived || this.deps.surface === 'embed' || this.source.kind !== 'query') return null
    return this.source.spec
  }

  /** 能在这张视图上再筛一层：没有自己条件的面全靠它；有条件的查询只在已经用了时露出来 */
  private hasSlice(): boolean {
    if (this.deps.derived || !axesFor(this.source, this.view?.kind ?? 'outline').includes('filter')) return false
    // 正在改的那一层改空了也先留着：换个词、换个属性的中途它就是空的
    return this.baseSpec() === null || filterNodeActive(this.activeFilter) || this.sliceTree?.viewId === (this.view?.id ?? '')
  }

  private conditionsOpen(): boolean {
    return (this.baseSpec() !== null || this.hasSlice()) && isTreeOpen(this.writeOwner, this.deps.surface, this.treeTopLevel() && this.baseSpec() !== null)
  }

  /**
   * 这块查询是不是**整屏的根**（没有容器）。
   *
   * 判据用求值上下文：`contextFor` 对顶层拥有者给 `selfId = undefined`，
   * 嵌在页面里的查询块给它的父页。与 `surface` 分开：内联体在两种落点用的是同一个
   * surface（几何相同），「默认展开」只属于前者。
   */
  private treeTopLevel(): boolean {
    return this.deps.context.selfId === undefined
  }

  private setConditionsOpen(open: boolean): void {
    if (!open) {
      this.baseTree?.flush()
      this.sliceTree?.tree.flush()
    }
    treeOpen.set(treeKeyOf(this.writeOwner, this.deps.surface), open)
    this.repaintChrome()
    // 撤销的键位挂在正文焦点上：收起之后焦点回正文，⌘Z 才撤得掉刚改的条件
    if (!open) this.refocusBody()
  }

  private toggleConditions(): void {
    this.setConditionsOpen(!this.conditionsOpen())
  }

  private openRefFilter(btn: HTMLButtonElement): void {
    this.deps.openLens?.({
      trigger: btn,
      anchor: () => this.lensAnchor(btn),
      placement: this.deps.surface === 'dock' ? 'left' : 'below',
      render: (box) => {
        this.holdPop(box)
        this.popRepaint = this.refFilter.mount(box, {
          kb: this.deps.kb,
          sync: () => this.sync(true),
          close: () => this.closePop(),
          source: () => this.refPage(),
        })
      },
      onClose: () => this.releasePop(),
    })
  }

  private refPage(): RefPage | null {
    if (!this.frozen || this.filling || this.pendingRefresh) return null
    const { hits } = this.frozen
    return {
      key: hits,
      ids: () => hits.map((h) => h.blockId),
      shown: hits.length,
      ...(this.canLoadMore() ? { more: () => this.loadMore() } : {}),
    }
  }

  /** 只重画抬头与条件树，不重建正文（打开/收起条件不该重置滚动与表格） */
  private repaintChrome(): void {
    this.paintChrome(this.deps.host(), this.defaultView())
  }

  private refocusBody(): void {
    this.outline?.ed?.focusSelf()
  }

  /**
   * 条件编辑：就地展开在抬头下一格，收起什么都不留。
   * 查询自己的条件一块；这张视图另外叠了一层筛选时，下面再来一块，说清「只在这个视图里」。
   */
  private paintConditions(): void {
    const box = this.els.tree
    const base = this.baseSpec()
    const slice = this.hasSlice()
    const open = this.conditionsOpen()
    this.hits.set(this.deps.derived ? [] : contentMatchesIn(base?.where, this.activeFilter))
    box.hidden = !open
    const viewId = this.view?.id ?? ''
    if (this.sliceTree && (!open || this.sliceTree.viewId !== viewId)) {
      const { tree, host } = this.sliceTree
      this.sliceTree = null
      host.remove()
      // 打了一半的字归原来那张视图；正在重画，等这一轮画完再写
      queueMicrotask(() => tree.flush())
    }
    if (!open) return
    const make = (o: Pick<QueryTreeDeps, 'spec' | 'apply' | 'note' | 'reset'>): { tree: QueryTree; host: HTMLElement } => {
      const host = document.createElement('div')
      box.append(host)
      const tree = new QueryTree(host, {
        ...this.deps.conditionDeps(),
        ...o,
        ...(this.deps.openLens && this.source.kind === 'query' && (!base || !this.baseTree)
          ? { refFilter: this.refFilter.button } : {}),
        live: true,
        showOptions: false,
        fields: (batch) => this.deps.fields(batch),
        openDirMenu: this.deps.openDirMenu,
        suggest: () => this.conditionSuggest(),
      })
      return { tree, host }
    }
    if (base && !this.baseTree) {
      const owner = this.writeOwner
      this.baseTree = make({
        spec: () => (this.source.kind === 'query' ? this.source.spec : { where: { any: [] } }),
        apply: (next) => this.deps.invoke('core.query/set-spec', { owner: this.writeOwner, spec: next }),
        ...(owner.kind === 'tab' && isDerivedTabId(owner.tabId) ? {
          reset: {
            run: () => {
              const spec = this.baseSpec()
              if (!spec) return
              const next = resetTabSpec(this.deps.host(), this.deps.kb.roots(), owner.tabId, spec)
              const refs = this.refFilter.current.size
              this.refFilter.clear()
              if (next && next !== spec) this.deps.invoke('core.query/set-spec', { owner, spec: next })
              else if (refs) this.sync(true)
            },
          },
        } : {}),
      }).tree
    }
    if (slice && !this.sliceTree) {
      const owner = this.writeOwner
      const made = make({
        ...(base ? { note: t('ui.query.tree.sliceNote') } : {}),
        spec: () => ({ where: this.activeFilter ?? { any: [] } }),
        apply: (next) =>
          this.deps.invoke('core.view/set-filter', { owner, viewId, filter: filterOfSpec(next) }),
      })
      this.sliceTree = { ...made, viewId }
    }
    this.baseTree?.setHidden(!base)
    if (base) this.baseTree?.render()
    if (slice) this.sliceTree?.tree.render()
  }

  /**
   * 现成的条件从「这块查询此刻的结果」里找。一条结果都没有就没有「现成的」——
   * 「标签」「身份」这些全库的维度走添加菜单的一级，不在这里补一张假的值层。
   */
  private conditionSuggest(): TreeSuggestion[] {
    const src = this.source
    const records = src.kind === 'children' ? childrenRecords(src.blockId, this.deps.kb) : this.filterCandidates().records
    const table = fieldTableOf(this.deps.kb.roots())
    const fields = this.deps.fields(undefined)
    const labelOfId = (id: string): string => {
      const b = this.deps.kb.get(id)
      return b ? blockLabel(b, (x) => this.deps.kb.get(x)) : ''
    }
    const candidates = viewQuickFilterCandidates(records, { table, fields, labelOfId })
    return suggestRows(records, candidates, table, fields, (id) => this.deps.choices?.(id) ?? [])
  }

  /** 换视图那颗：图标就是此刻这张看法 */
  private paintViews(b: Block, view: ViewConfig | null): void {
    const box = this.els.views
    // 派生栏的看法切换器在挂载区抬头（这一层没有拥有者，不该画「新建视图」）
    if (this.deps.derived) {
      box.replaceChildren()
      box.hidden = true
      return
    }
    /**
     * **露面（投影）只有一颗「看法」**，不是一排 tab。三条理由都在「tab 在这里必然错一半」：
     *   · tab 写的是**拥有者**（源块）的 `_activeView`（见 `writeOwner`），而这一次露面
     *     可能正钉在另一张视图上 ⇒ 点了没生效；
     *   · 就算没钉住，点一下也会连带改掉源的默认看法与所有「跟随」的露面 ——
     *     一扇窗不该有这么大的杀伤半径；
     *   · `_look` 是**三格**（跟随源／固定大纲／某张命名视图），tab 条只能表达「一组」。
     * 所以这里只给入口，三格由 `core.view/menu` 在引用块上翻成看法菜单。
     */
    if (this.deps.surface === 'embed') {
      box.replaceChildren()
      const embedId = this.deps.binding?.kind === 'embed' ? this.deps.binding.blockId : ''
      if (embedId === '') {
        box.hidden = true
        return
      }
      box.hidden = false
      const btn = iconTool('qv-embed-view', () =>
        this.deps.invoke('core.view/menu', { owner: { kind: 'block', blockId: embedId } }),
      )
      paintIconTool(btn, { icon: view === null ? 'lucide:list' : VIEW_KIND_ICON[view.kind], tip: t('ui.embed.viewChoiceHint') })
      box.appendChild(btn)
      return
    }
    const src = this.source
    if (src.kind !== 'query' && src.kind !== 'sql' && !hasLiveChildren(b) && !view) {
      // 叶子块没有可摊开的东西：不给入口（点了只会看到空表）
      box.replaceChildren()
      box.hidden = true
      return
    }
    box.hidden = false
    const current = view === null ? t('ui.view.outline') : viewNameOf(view, (k) => t(`ui.view.kind.${k}`))
    // 设置面板锚在这颗按钮上，修改当前看法的显示属性时也必须保住同一个 DOM 锚。
    let btn = box.querySelector<HTMLButtonElement>(':scope > .qv-view-current')
    if (!btn) {
      const created = iconTool('qv-view-current', (b) => this.openViews(b))
      created.setAttribute('aria-haspopup', 'dialog')
      // 改名、删除、建少见的看法不占这四格：右键这颗，或块菜单里的「视图…」
      created.addEventListener('contextmenu', (e) => {
        if (!this.deps.openViewMenu) return
        e.preventDefault()
        e.stopPropagation()
        this.deps.openViewMenu(this.writeOwner, created.getBoundingClientRect(), created)
      })
      box.replaceChildren(created)
      btn = created
    }
    btn.dataset.viewCurrent = view?.id ?? ''
    paintIconTool(btn, {
      icon: view === null ? 'lucide:list' : VIEW_KIND_ICON[view.kind],
      tip: `${t('ui.view.switchHint')}：${current}`,
    })
  }

  /** 和「长什么样」有关的动作：分了组时整批折叠在组标题上，这里就不再给一份 */
  private viewActions(): ViewGridAction[] {
    const fold = this.groupKeys.length > 0 ? null : this.foldAll()
    return fold ? [foldAction(fold)] : []
  }

  /** 换视图：大纲、卡片、表格、日历各一格；已有的直接切过去，没有的当场建一张 */
  private openViews(btn: HTMLElement): void {
    const owner = this.writeOwner
    this.deps.openLens?.({
      render: (box) => {
        this.holdPop(box)
        box.classList.add('viewgrid-inline')
        const panel = document.createElement('div')
        let current: string | undefined
        let path: string[] = []
        const paint = (focus?: string): void => {
          const active = this.view
          const nameOf = (v: ViewConfig): string => viewNameOf(v, (k) => t(`ui.view.kind.${k}`))
          const axes = axesFor(this.source, active?.kind ?? 'outline')
          const canOptions = axes.length > 0 && active?.kind !== 'list-table'
          const changed = current !== (active?.id ?? '')
          if (changed) {
            current = active?.id ?? ''
            path = []
            const views = this.deps.owners.read(owner)?.views ?? []
            const go = (viewId: string): void => {
              this.deps.invoke('core.view/set-active', { owner, viewId })
              this.deps.closeLens?.()
            }
            const isSql = this.source.kind === 'sql'
            const gridKinds: readonly StoredViewKind[] = isSql ? storedKindsFor(this.source) : VIEW_CELLS.filter((k) => k !== 'outline')
            const cells = gridKinds.map((kind) => {
              const own = active?.kind === kind ? active : views.find((v) => v.kind === kind)
              return {
                id: kind,
                // 用户给这张起过名字就用那个名字
                label: own ? nameOf(own) : t(`ui.view.kind.${kind}`),
                icon: VIEW_KIND_ICON[kind],
                on: active?.kind === kind,
                run: () => {
                  if (own) go(own.id)
                  else {
                    this.deps.invoke('core.view/add', { owner, kind })
                    this.deps.closeLens?.()
                  }
                },
                own: own?.id,
              }
            })
            const inCells = new Set(cells.map((c) => c.own))
            const rest = views.filter((v) => !inCells.has(v.id))
            const model = this.deps.viewMenuModel?.(owner)
            const byGroup = new Map<string, Row[]>()
            for (const row of model?.rows ?? []) {
              if (row.group === undefined || row.id === 'view/options') continue
              const list = byGroup.get(row.group)
              if (list) list.push(row)
              else byGroup.set(row.group, [row])
            }
            const groupOrder = ['view/6-layout', 'view/7-manage', 'view/8-sort', 'view/9-add']
            const groups = [...groupOrder.filter((g) => byGroup.has(g)), ...[...byGroup.keys()].filter((g) => !groupOrder.includes(g))]
            const sections: ViewGridSection[] = groups.map((group) => ({
              title: groupTitle(group),
              rows: (byGroup.get(group) ?? []).map((row) => ({
                id: row.id,
                label: row.label,
                icon: row.icon ?? '',
                ...(row.selected === true ? { selected: true } : {}),
                run: () => model?.pick(row),
              })),
            }))
            renderViewGrid(
              box,
              [...(this.source.kind === 'sql' ? [] : [{ id: 'outline', label: t('ui.view.outline'), icon: 'lucide:list', on: active === null, run: () => go('') }]), ...cells],
              rest.map((v) => ({ id: v.id, label: nameOf(v), icon: VIEW_KIND_ICON[v.kind], on: v.id === active?.id, run: () => go(v.id) })),
              this.viewActions(), () => this.deps.closeLens?.(), sections, panel,
            )
          }
          panel.hidden = !canOptions
          if (!canOptions) return
          const menu = makeViewOptionsDeps(this.viewOptionsArgs())
          const all = viewOptionsMenuRows(menu, {
            fieldLabel: (id) => this.fieldName(id),
            editFilter: () => this.setConditionsOpen(true),
          })
          // Present this view's display settings first; never make the user open a generic "what to show" row.
          const shared = (r: Row): boolean => ['viewopt/filter', 'viewopt/sort', 'viewopt/group'].includes(r.id)
          const displayRows = all.filter((r) => !shared(r))
            .flatMap((r) => ['viewopt/display', 'viewopt/time'].includes(r.id) && r.children
              ? r.children.map((child) => ({ ...child, ...(r.group ? { group: r.group } : {}) }))
              : [r])
          let rows: readonly Row[] = [...displayRows, ...all.filter(shared)]
          let title = active ? nameOf(active) : t('ui.view.outline')
          let depth = 0
          for (const id of path) {
            const row = rows.find((r) => r.id === id)
            if (!row?.children?.length) break
            rows = row.children
            title = row.label
            depth++
          }
          path = path.slice(0, depth)
          renderViewMenuPage(panel, {
            title, rows,
            ...(path.length ? { onBack: () => paint(path.pop()) } : {}),
            ...(focus ? { focus } : {}),
            onPick: (row) => {
              if (row.children?.length) {
                path.push(row.id)
                paint()
                return
              }
              const leavesPanel = row.id === 'viewopt/filter/edit' || row.id === 'viewopt/display/decl'
              if (leavesPanel) this.deps.closeLens?.()
              row.onActivate?.(row, { altKey: false, metaKey: false, ctrlKey: false, shiftKey: false })
              if (!leavesPanel) {
                const target = row.keepOpen ? row.id : (path[0] ?? row.id)
                if (!row.keepOpen) path = []
                paint(target)
              }
            },
          })
        }
        this.popRepaint = () => { if (current !== (this.view?.id ?? '')) paint() }
        paint()
      },
      anchor: () => this.lensAnchor(btn),
      trigger: btn,
      placement: this.deps.surface === 'dock' ? 'left' : 'below',
      onClose: () => { this.popRepaint = null },
    })
  }

  /* ---------------------------------------------------------- 分支 */

  private showOutline(): void {
    // 留着没拆的那一台已经离了文档，再切回去不会重新挂上：条数是对的，身体一片空白
    this.dropBodies()
    this.els.table.hidden = true
    this.els.table.replaceChildren()
    this.els.editor.hidden = false
    if (!this.outline) {
      const host = document.createElement('div')
      host.className = 'queryview-editor'
      host.spellcheck = false
      this.outline = new EditableBlock({
        host,
        store: this.deps.store,
        write: this.deps.write,
        // 冻结范围＝整片视图：焦点落在刷新/视图按钮上时，重画抬头会把正被按的那颗换掉
        area: this.els.root,
        // 查询结果的行是命中，不是「这一栏能长出块」：根只能往下长，不能并/搬出结果集
        structuralScope: 'roots',
        ...(this.embedHostId ? { embedHostId: this.embedHostId } : {}),
        // 与结果无关的变化不重装：别处敲字不该重排这一列（本视图对无关 ids 的
        // 可见回应只有「可能已过期」提示，由外层订阅点亮）。动到屏幕上的行时只换那几行，
        // 成员增减等刷新/条件变化路径负责。拿不到 ids（结构欠账补做）照旧整片装。
        load: (_ed, ids) => {
          if (ids && ids.length > 0) {
            const onScreen = new Set(this.rows.map((b) => b.id))
            const touched = ids.filter((id) => onScreen.has(id))
            if (touched.length === 0) return
            const ed = this.outline?.ed
            if (!ed) return
            for (const id of touched) ed.renderBlock(id)
            return
          }
          this.render()
        },
        wire: (editor, change) => this.deps.wire(editor, change),
        // 大纲吃这一面的身体缓存：行内查询体跨刷新/切视图活下来（与读态同一批实例）
        rowBodies: this.rowBodies,
        onChange: (kind) => {
          if (kind === 'struct') {
            this.structureDirty = true
            // 结构编辑换了成员/位置：上一批目标不再描述这一屏，别让批量条继续指着旧集合
            this.selection?.clear()
          }
          this.deps.onChange()
        },
        onFocus: (editor) => this.deps.onFocus(editor),
        // 点选与块选区都喂同一份选择态；块选区是加速器，不是第二个真相
        ...(this.selection
          ? {
              rowSelection: {
                has: (id: string) => this.selection!.has(id),
              },
            }
          : {}),
        // 块选区是**可见行**加速器：它推进命中的非空选择；清空/上下文子块不回写
        //（批量条有 × 作唯一清除入口，别让一次点击空白把抬头的目标清掉）
        onBlockSelection: (ids) => {
          const hits = ids.filter((id) => this.hitSet.has(id))
          if (hits.length > 0) this.selection?.setFromEditor(hits)
        },
        onExpandContext: (ancestorId, rowId) => this.expand(ancestorId, rowId),
        onContextBack: (rootId) => this.collapse(rootId),
        // 分段大纲的组头翻折叠（扣行重装走 render）
        onGroupToggle: (key, all) => {
          toggleGroups(this.groupCollapsed, this.groupKeys, key, all)
          this.render()
        },
      })
      this.outline.ensureEditor()
      this.els.editor.appendChild(this.outline.root)
    }
  }

  /** 大纲分支的编辑宿主（空态文案挂在它身上：`.queryview-editor[data-empty]`） */
  private get outlineHost(): HTMLElement | null {
    return this.outline?.host ?? null
  }

  /**
   * 挂载面空态统一收口（布局说话）：非日历看法零条时 body 不画骨架——
   * 与大纲真空同形（什么都不画），条数 0 已在抬头/簇里报空。日历是例外：
   * 时刻格/月格本身是脚手架（导航与落点），空着也留着展示。
   * 只限 mount 面：独立查询块的空骨架是它自己的脸（能加行、能落点），不跟着收。
   * 返回 true ＝ 已收口（调用方跳过本轮渲染器分发）；实例一并卸掉，记录回来时经
   * `showBody` 重建（sync 尾部的 `els.table.hidden` 检查认领这条路）。
   */
  private suppressEmptyBody(view: ViewConfig): boolean {
    if (this.deps.surface !== 'mount' || view.kind === 'calendar' || this.records().length > 0) return false
    this.dropBodies()
    this.els.table.replaceChildren()
    this.els.table.hidden = true
    // 派生栏的 ViewHost 抬头与 tab 行簇重复（条数/看法/镜头都在簇里），整根藏起才真空；
    // local 栏的抬头是唯一控件行（条数/看法/筛选），保留只藏 body 槽。
    // paintChrome 每轮 sync 开头都会 unhide 根——藏起在同一同步尾随其后落下，中间不绘画，不闪。
    if (this.deps.derived) this.els.root.hidden = true
    return true
  }

  /** 拆掉各种身体，`keep` 那一种留着。拆卸只有这一处：漏一种，它的编辑器就一直在后台听整库的改动 */
  private dropBodies(keep?: BodySlot): void {
    for (const slot of BODY_SLOTS) {
      if (slot === keep) continue
      this[slot]?.dispose()
      this[slot] = null
    }
  }

  private showBody(view: ViewConfig): void {
    if (view.kind === 'chart') return
    this.groupOrder = null
    this.outline?.dispose()
    this.outline = null
    this.els.editor.hidden = true
    this.els.editor.replaceChildren()
    /**
     * **分组对记录视图全量生效**：表格带 `groupBy` 时整批交给分组包装——
     * 「一个值一段」，段头是组名、段身还是那一 kind 自己的渲染器（表格分组＝一个
     * 属性值一张表）。多值键 fan-out（一块进每个所属组）；「未设置」收没有值的。
     */
    const want = view.kind
    const groupKey = want === 'table' ? (view.groupBy ?? '') : ''
    this.renderedGroupKey = groupKey
    this.dropBodies(groupKey !== '' ? 'grouped' : BODY_OF_KIND[want])
    if (this.suppressEmptyBody(view)) return
    this.els.table.hidden = false
    this.els.root.hidden = false
    if (groupKey !== '') {
      if (!this.grouped) {
        this.grouped = new ViewGrouped({
          view: () => this.view ?? view,
          records: () => this.records(),
          icon: (by) => groupIcon(by, this.deps.fields(undefined).find((f) => f.id === by)?.kind),
          empty: () => {
            const info = this.emptyState()
            return { text: info.text, ...(info.hint !== undefined ? { hint: info.hint } : {}) }
          },
          choices: (id) => (id === '_tags' ? this.tagChoices() : this.deps.choices?.(id) ?? []),
          cardinalityOf: (id) => this.cardinalityOf(id),
          valueLabel: (propId, raw) => this.groupValueLabel(propId, raw),
          makeBody: (records) => this.buildTable(records, view),
        })
        this.els.table.replaceChildren(this.grouped.root)
      }
      this.grouped.render()
      return
    }
    if (want === 'cards') {
      if (!this.cards) {
        this.cards = new ViewCards({
          tagActions: this.deps.tagActions,
          store: this.deps.store,
          project: (b, into) => this.deps.project(b, into),
          assetBody: (b, into) => this.deps.assetBody(b, into),
          propsLine: this.deps.propsLine,
          records: () => this.records(),
          view: () => this.view ?? view,
          empty: () => {
            const info = this.emptyState()
            return { text: info.text, ...(info.hint !== undefined ? { hint: info.hint } : {}) }
          },
          // 读态的身体＝岛的同一批面级实例（收养不重建）；代码壳是这一面养的只读份
          codeBody: (b, into) => this.codeBodiesCache(b, into, () => this.cardBodyLink(b)),
          viewBody: (b, into) => this.viewBodiesCache(b, into, () => this.cardBodyLink(b)),
          automationBody: (b, into) => this.automationBodiesCache(b, into, () => this.cardBodyLink(b)),
          defBody: (b, into) => this.defBodiesCache(b, into, () => this.cardBodyLink(b)),
          ocrAction: (blockId) => this.deps.invoke('core.image/ocr', { blockId }),
          ...(this.deps.codeLangMenu ? { codeLangMenu: this.deps.codeLangMenu } : {}),
          inspect: (blockId, propId) =>
            this.deps.invoke('core.block/inspect', { blockId, ...(propId ? { propId } : {}) }),
          pickGutter: this.deps.pickGutter,
          clickGutter: this.deps.clickGutter,
          focusBlock: (blockId) => this.deps.invoke('core.block/focus-block', { blockId }),
          ...(this.deps.blockMenu ? { blockMenu: this.deps.blockMenu } : {}),
          moveRow: (blockId, parentId, index) =>
            this.deps.invoke('core.tree/move', { blockId, parentId: parentId ?? '', position: index }),
          refLabel: (id: string) => this.deps.refLabel(id),
          openUrl: (u) => this.deps.openUrl(u),
          choices: (id) => (id === '_tags' ? this.tagChoices() : this.deps.choices?.(id) ?? []),
          cardinalityOf: (id) => this.cardinalityOf(id),
          valueLabel: (propId, raw) => this.groupValueLabel(propId, raw),
          setValue: (blockId, propId, value) => this.deps.invoke('core.props/set-value', { blockId, propId, value }),
          clearValue: (blockId, propId) => this.deps.invoke('core.props/clear-value', { blockId, propId }),
          // 列尾「新建」的**可用性判据**：children 源的家是真的，永远兑现；
          // 查询源用「出生形态」的假块（只有列值、无引用、无父块）试一遍生效条件——
          // 命中才给按钮，按钮出现即兑现；不命中就不给，而不是给了再道歉
          canCreateAt: (propId, raw) => {
            const src = this.source
            if (src.kind !== 'query') return true
            const spec = this.effective
            if (!spec) return false
            const probe = mkBlock('')
            if (raw !== undefined && raw !== null) setValue(probe, propId, raw)
            const ctx = this.evalContext(spec)
            return this.deps.kb.matchesSpec(spec, probe, {
              selfId: ctx.selfId,
              excludeIds: ctx.excludeIds,
              ...(ctx.today ? { today: ctx.today } : {}),
            })
          },
          /**
           * 列尾「新建」：children 源直接建；查询源建完把**这一笔新造的块**并进求值域
           * 再算一次——候选页是装载那一刻的快照，新块不在里面；拿旧域过滤会把
           * 「命中但还没枚举到」读成「不命中」（先弹一句假话、卡片也不画）。
           * 真的没进结果（出生块满足不了的面、`limit` 截断等）才直说。
           */
          insertValueCard: (propId, raw) => {
            const args = { owner: this.writeOwner, propId, ...(raw !== undefined && raw !== null ? { value: raw } : {}) }
            if (this.source.kind !== 'query') {
              this.deps.invoke('core.view/new-card', args)
              return
            }
            const spec = this.effective
            /** 查询源的新卡住森林顶层；命令面只回 true／false，靠顶层差分认出这一笔新造的块 */
            const rootsBefore = new Set(spec ? this.deps.kb.roots().map((b) => b.id) : [])
            this.deps.invoke('core.view/new-card', args)
            if (!spec) return
            const created = this.deps.kb.roots().filter((b) => !rootsBefore.has(b.id)).map((b) => b.id)
            // 命令被拒（坏值等）自己已经说过一句：没有新块就到此为止，别补一句假的「没命中」
            if (created.length === 0) return
            for (const id of created) this.createdIds.add(id)
            if (this.deps.queryEvaluated && this.deps.loadCandidateWindow) {
              this.refresh({ silent: true })
              return
            }
            const fresh = freezeResult(spec, this.deps.kb, this.evalContext(spec), this.viewKey, this.domain())
            this.frozen = fresh
            this.sync(true)
            if (!created.some((id) => fresh.hits.some((h) => h.blockId === id))) {
              this.deps.toast?.(t('ui.cards.createdOutsideQuery'), 'info')
            }
          },
          // 结构分组只接 children 源：组＝直接子块、记录＝它的孩子（query 命中是平的，没有一级）
          structureGroups: () => this.maskedGroups(),
          // 拖卡＝换父（结构与撤销都归命令层），不是写某个字段的值
          moveInto: (blockId, groupBlockId) =>
            this.deps.invoke('core.block/move-to', { blockId, targetId: groupBlockId }),
          // 加一张卡＝在组块末尾插一个子块（与大纲里 ↵＋Tab 同一条写路径）
          insertCard: (groupBlockId) =>
            this.deps.invoke('core.view/new-row', { owner: this.writeOwner, blockId: groupBlockId }),
          openBlock: (id, place) => this.deps.openBlock(id, place),
          cell: this.cell,
          ...(this.selection ? { selection: this.selectionDeps() } : {}),
        })
        this.els.table.replaceChildren(this.cards.root)
      }
      this.cards.render()
      return
    }
    if (want === 'tabs') {
      if (!this.tabs) {
        this.tabs = new ViewTabs({
          store: this.deps.store,
          write: this.deps.write,
          // 页签＝直接子块（复用结构派生的那一遍遍历；查询源命中是平的，建不了页签视图）
          tabs: () => this.maskedTabs(),
          view: () => this.view ?? view,
          wire: (editor, change) => this.deps.wireBody(editor, change),
          onChange: () => this.deps.onChange(),
          onFocus: (editor) => this.deps.onFocus(editor),
          openBlock: (id, place) => this.deps.openBlock(id, place),
        })
        this.els.table.replaceChildren(this.tabs.root)
      }
      this.tabs.render()
      return
    }
    if (want === 'columns') {
      if (!this.columns) {
        this.columns = new ViewColumns({
          store: this.deps.store,
          write: this.deps.write,
          columns: () => this.maskedTabs(),
          view: () => this.view ?? view,
          wire: (editor, change) => this.deps.wireBody(editor, change),
          onChange: () => this.deps.onChange(),
          onFocus: (editor) => this.deps.onFocus(editor),
          setWidths: (widths) => this.deps.invoke('core.view/set-column-widths', { owner: this.writeOwner, viewId: this.view?.id ?? view.id, widths }),
        })
        this.els.table.replaceChildren(this.columns.root)
      }
      this.columns.render()
      return
    }
    if (want === 'calendar') {
      if (!this.calendar) {
        this.calendar = new ViewCalendar({
          store: this.deps.store,
          records: () => this.records(),
          view: () => this.view ?? view,
          projectTitle: (r, into) => this.deps.project(r.block, into),
          openBlock: (id, place) => this.deps.openBlock(id, place),
          today: () => this.deps.today?.() ?? todayISO(),
          refLabel: (id) => this.deps.refLabel(id),
          anchorRef: this.deps.derived?.calendarAnchor,
          // 抬头快跳：共用日期选择弹窗原语（粒度段＋月网格），开关/定位走镜头浮层同一条路
          openDatePicker: (anchorEl, initialDate, initialMode, onPick, mark) => {
            this.deps.openLens?.({
              render: (host) => {
                // 弹窗外壳向日历卡看齐（见 .popover.datepick-pop）：紧凑宽、卡身节奏的内边距
                host.classList.add('datepick-pop')
                host.appendChild(
                  datePicker({
                    initial: initialDate,
                    scale: initialMode,
                    onPick: (date, pickedMode) => {
                      onPick(date, pickedMode ?? initialMode)
                      this.deps.closeLens?.()
                    },
                    ...(mark ? { mark } : {}),
                  }),
                )
              },
              anchor: () => (anchorEl.isConnected ? anchorEl.getBoundingClientRect() : null),
              trigger: anchorEl,
              placement: this.deps.surface === 'dock' ? 'left' : 'below',
            })
          },
          setMode: (mode) => {
            const cfg = this.view?.calendar
            if (!cfg) return
            // 派生栏：粒度写进镜头格（伪视图 id 走 set-calendar 查不到条目、静默拒绝，钻取全灭）；
            // 真实视图：命令落 `_views`（原路径）
            if (this.deps.derived?.setCalendarMode) {
              this.deps.derived.setCalendarMode({ ...cfg, mode })
              return
            }
            this.deps.invoke('core.view/set-calendar', {
              owner: this.writeOwner,
              viewId: this.view?.id ?? '',
              dateBy: cfg.dateBy,
              endBy: cfg.endBy ?? null,
              pointBy: cfg.pointBy ?? null,
              mode,
            })
          },
        })
        this.els.table.replaceChildren(this.calendar.root)
      }
      this.calendar.render()
      return
    }
    if (want === 'mindmap') {
      if (!this.mindmap) {
        this.mindmap = new ViewMindmap({
          store: this.deps.store,
          root: () => {
            const src = this.source
            return src.kind === 'children' ? this.deps.kb.get(src.blockId) : undefined
          },
          view: () => this.view ?? view,
          rows: (b, opts) => this.renderMindmapRows(b, opts),
          addChild: (parentId) => this.addMindmapChild(parentId),
          openBlock: (id, place) => this.deps.openBlock(id, place),
          focusBlock: (blockId) => this.deps.invoke('core.block/focus-block', { blockId }),
          refClick: (hit, el, mods) => this.deps.refClick(hit, el, mods),
          ...(this.deps.onAtomClick
            ? { onAtomClick: (atom, el, mods) => this.deps.onAtomClick!(atom, el, mods) }
            : {}),
          cell: this.cell,
          editingId: () => this.cell.editingId,
          gutter: (id) => {
            const b = this.deps.store.find(id)
            if (!b) return undefined
            return gutterFieldsFor([b], this.deps.store.blocks, this.mindmapRowDerive()).get(id)
          },
          setValue: (blockId, propId, value) =>
            this.deps.invoke('core.props/set-value', { blockId, propId, value }),
          pickGutter: (blockId, propId, anchor) => this.deps.pickGutter(blockId, propId, anchor),
          clickGutter: (blockId, propId, anchor) => this.deps.clickGutter(blockId, propId, anchor),
          ...(this.deps.blockMenu
            ? { blockMenu: (id, anchor, trigger) => this.deps.blockMenu!(id, anchor, trigger) }
            : {}),
          move: (blockId, parentId, index) =>
            this.deps.invoke('core.tree/move', { blockId, parentId: parentId ?? '', position: index }),
          setDirection: (direction) => {
            const v = this.view ?? view
            if (!v) return
            this.deps.invoke('core.view/set-mindmap-direction', {
              owner: this.writeOwner, viewId: v.id, direction,
            })
          },
        })
        this.els.table.replaceChildren(this.mindmap.root)
      }
      this.mindmap.render()
      return
    }
    if (want === 'list-table') {
      if (!this.listTable) {
        this.listTable = new ViewListTable({
          store: this.deps.store,
          host: () => this.deps.host(),
          view: () => this.view ?? view,
          kb: this.deps.kb,
          cell: this.cell,
          openBlock: (id, place) => this.deps.openBlock(id, place),
          // 「加一项」就是往那一列（表头块）末尾插一个子块：与大纲里 ↵＋Tab 同一条写路径
          insertItem: (columnId) => this.deps.invoke('core.view/new-row', { owner: this.writeOwner, blockId: columnId }),
          deleteBlock: (id) => this.deps.invoke('core.view/delete-row', { rowId: id }),
        })
        this.els.table.replaceChildren(this.listTable.root)
      }
      this.listTable.render()
      return
    }
    if (!this.table) {
      this.table = this.buildTable(() => this.records(), view)
      this.els.table.replaceChildren(this.table.root)
    }
    this.table.render()
  }

  /** 粘贴新建的列：这一屏的显示叠加，不写进视图配置（撤销后定义消失，列跟着消失） */
  private pastedProps: string[] = []
  /** 只有能写这一组行的源才给列/行结构动作；查询命中与派生栏只是投影 */
  private canWriteRows(): boolean {
    return this.source.kind !== 'query' && this.deps.derived === undefined
  }
  /** 表格的装配（同上：records 可换成某一组的；其余依赖与直连完全一致） */
  private buildTable(records: () => ViewRecord[], view: ViewConfig): ViewTable {
    return new ViewTable({
      tagActions: this.deps.tagActions,
      store: this.deps.store,
      host: () => this.deps.host(),
      view: () => this.view ?? view,
      records,
      defs: () => this.deps.kb.propDefs(),
      // 汇总列的读面（`_rollup` 不落盘）：与记录同一条派生读路径，按修订号缓存
      fields: () => this.fieldsForRecords(),
      defaults: () =>
        this.deps.derived?.displayProps ??
        defaultDisplayPropsFor(this.source, this.deps.kb, {
          hits: this.frozen?.hits ?? [],
        }),
      extraCols: () => this.pastedProps,
      setValue: (blockId, propId, value) => this.deps.invoke('core.props/set-value', { blockId, propId, value }),
      clearValue: (blockId, propId) => this.deps.invoke('core.props/clear-value', { blockId, propId }),
      // 列宽是布局元数据（`table.widths`）：拖完一次写、一条撤销；派生栏没有可写配置 ⇒ 不给拖
      setWidth: this.deps.derived
        ? undefined
        : (key, width) =>
            this.deps.invoke('core.view/set-width', { owner: this.writeOwner, viewId: this.view?.id ?? '', key, width }),
      // 表头排序写**视图的显示序**：不重查、不改 `_query.sort`（成员只由条件/上限决定）
      // 派生栏没有可写的配置：排序只在这一屏内生效（切走回原序，不留第二真相）
      sort: (by, dir) => {
        if (this.deps.derived) {
          // 表头点击写**这一栏的镜头**：与面板里的排序是同一份，不另立屏内瞬态
          this.deps.derived.setSort?.(dir === '' ? [] : [{ by, dir: dir === 'desc' ? 'desc' : 'asc' }])
          return
        }
        // 表头点击＝写**第一键**：整份多键在排序面板里编辑
        this.deps.invoke('core.view/set-sort', {
          owner: this.writeOwner,
          viewId: this.view?.id ?? '',
          sort: dir === '' ? [] : [{ by, dir: dir === 'desc' ? 'desc' : 'asc' }],
        })
      },
      empty: () => {
        const info = this.emptyState()
        return {
          text: info.text,
          ...(info.hint !== undefined ? { hint: info.hint } : {}),
          ...(info.canAdd
            ? { action: { label: t('ui.query.tree.add'), run: () => this.setConditionsOpen(true) } }
            : {}),
        }
      },
      insertRow: () => this.deps.invoke('core.view/new-row', { owner: this.writeOwner }),
      canInsertRow: () => this.source.kind !== 'query' && this.deps.derived === undefined,
      pasteCells: (req) => this.pasteCells(req),
      ...(this.deps.promptName ? { promptName: this.deps.promptName } : {}),
      createColumn: this.canWriteRows() ? (label) => this.addColumn(label) : undefined,
      renameColumn: this.canWriteRows() ? (key, label) => this.renameColumn(key, label) : undefined,
      moveRow: this.canWriteRows() ? (rowId, position) => this.moveRow(rowId, position) : undefined,
      canMoveRow: () => this.canWriteRows(),
      deleteRow: (rowId) => this.deps.invoke('core.view/delete-row', { rowId }),
      openBlock: (id, place) => this.deps.openBlock(id, place),
      convertMention: (blockId, spot) => this.convertMention(blockId, spot),
      cell: this.cell,
      ...(this.deps.pickRef ? { pickRef: this.deps.pickRef } : {}),
      openDirMenu: this.deps.openDirMenu,
      ...(this.deps.pickAsset ? { pickAsset: this.deps.pickAsset } : {}),
      ...(this.deps.ingestAssetFiles ? { ingestAssetFiles: this.deps.ingestAssetFiles } : {}),
      ...(this.deps.openAssetSource ? { openAssetSource: this.deps.openAssetSource } : {}),
      ...(this.deps.assetActivation ? { assetActivation: this.deps.assetActivation } : {}),
      ...(this.deps.confirm ? { confirm: this.deps.confirm } : {}),
      ...(this.deps.toast ? { toast: this.deps.toast } : {}),
      refLabel: this.deps.refLabel,
      ...(this.deps.tagName ? { tagName: this.deps.tagName } : {}),
      ...(this.selection ? { selection: this.selectionDeps() } : {}),
    })
  }

  /**
   * 粘贴 TSV/markdown 表：一次按键 = **一笔事务、一条撤销**。
   * 首行给列名；缺列按名字建定义（同名复用），缺行建行；标题列写正文，其余写属性值。
   * 新列挂在这一批的第一行 ⇒ 没有显示白名单时缺省列会自己跟上。
   */
  private pasteCells(req: TablePasteRequest): void {
    if (req.matrix.length < 2) return
    const source = this.source
    const containerId = !this.deps.derived && source.kind === 'children' ? source.blockId : undefined
    const container = containerId ? this.deps.store.find(containerId) : undefined
    if (containerId && !container) return
    const defs = this.deps.kb.propDefs()
    let made: string[] = []
    this.deps.batch((ed) => {
      made = ed.write((tx) => pasteTableCells(tx, req, this.deps.store, defs, container)) ?? []
    })
    if (made.length) {
      this.pastedProps.push(...made)
      this.table?.render()
      this.grouped?.render()
    }
    this.deps.onChange()
  }

  /** 表头「＋」：建定义 + 写显示白名单，一笔撤销（同名复用时不建新定义） */
  private addColumn(label: string): void {
    if (!this.canWriteRows()) return
    const before = new Set(this.deps.kb.propDefs().map((d) => d.id))
    this.deps.batch(() => {
      this.deps.invoke('core.props/create-def', { blockId: this.writeOwner, label, kind: 'text', target: 'own' })
      const def =
        this.deps.kb.propDefs().find((d) => !before.has(d.id)) ??
        this.deps.kb.propDefs().find((d) => propLabel(d) === label)
      if (!def) return
      const props = [...new Set([...this.displayKeys(), def.id])]
      this.deps.invoke('core.view/set-display', { owner: this.writeOwner, viewId: this.view?.id ?? '', props })
    })
  }

  private renameColumn(key: string, label: string): void {
    if (!this.canWriteRows()) return
    this.deps.invoke('core.props/rename-def', { defId: key, label })
  }

  private moveRow(rowId: string, position: number): void {
    if (!this.canWriteRows()) return
    this.deps.invoke('core.tree/move', { blockId: rowId, parentId: this.deps.host().id, position })
  }

  private displayKeys(): string[] {
    return this.view?.displayProps
      ? [...this.view.displayProps]
      : defaultDisplayPropsFor(this.source, this.deps.kb, { hits: this.frozen?.hits ?? [] })
  }

  /** 类型与数据形状先就位，渲染器随后（卡片/日历/导图）；这里给一句实话而不是空屏 */
  private paintBodyFallback(): void {
    this.els.table.replaceChildren()
    const p = document.createElement('p')
    p.className = 'tv-unsupported'
    p.textContent = t('ui.view.unsupported')
    this.els.table.appendChild(p)
  }

  private cardinalityOf(propId: string): 'one' | 'many' {
    return this.deps.fields(this.source.kind === 'query' ? this.source.spec : undefined).find((f) => f.id === propId)?.cardinality ?? 'one'
  }

  private groupValueLabel(propId: string, raw: unknown): string | undefined {
    // 所在页的值是页块 id：走 `refLabel` 一族（目标没了兜「已删除」，不露裸 id）
    if (propId === PAGE_COLUMN) return this.deps.refLabel(String(raw))
    const def = this.deps.kb.get(propId)
    const kind = def ? propKindOf(def) : undefined
    if (kind === 'asset' && typeof raw === 'string') return assetRefSummary(raw)
    return propValueText({ id: propId, ...(kind ? { kind } : {}) }, raw, {
      ...(this.deps.choices ? { choices: this.deps.choices } : {}),
      ...(this.deps.refLabel ? { refLabel: this.deps.refLabel } : {}),
    })
  }

  /**
   * 记录读面的字段表（children 源）：`fieldTableOf` 要扫两趟森林，按 `deriveStamp`
   * 缓存——与渲染批的 `RowDerive` 同一条失效判据（内容改动不推那三格 ⇒ 打字不重扫）。
   */
  private recordFields: { stamp: DeriveStamp; fields: FieldTable } | null = null

  private fieldsForRecords(): FieldTable {
    const store = this.deps.store
    const cached = this.recordFields
    if (cached && store.matchesDeriveStamp(cached.stamp)) return cached.fields
    const fields = displayDeriveOf(store.blocks, store.index.blocks, this.deps.today?.() ?? todayISO(), liveRollupFace(store)).fields
    this.recordFields = { stamp: store.deriveStamp(), fields }
    return fields
  }

  private records(): ViewRecord[] {
    if (this.deps.derived) return this.deps.derived.records()
    const src = this.source
    if (src.kind === 'query') return resolveRows(this.frozen?.hits ?? [], this.deps.kb)
    if (src.kind !== 'children') return []
    // children 记录视图的**显示掩码**（`paintChrome` 现算的命中集）：不匹配的行消失，
    // `children` 顺序一个字节不动；没有掩码时零开销
    const fields = this.fieldsForRecords()
    // 记录带派生读面：汇总值（`_rollup`）不住属性袋，表格文本与排序都从这里取
    const rows = childrenRecords(src.blockId, this.deps.kb, (block, key) => {
      const read = readField(block, key, fields)
      return read.declared ? read.value : undefined
    })
    // 结构分组的一级子块是组，只有组下的卡片受筛选；空组仍可接拖动。
    return this.maskIds && !groupsByStructure(this.view) ? rows.filter((r) => this.maskIds!.has(r.block.id)) : rows
  }

  /** 结构分组的组内记录过掩码（组是真实块，保留——空组还能拖卡进去） */
  private maskedGroups(): StructureGroup[] {
    const src = this.source
    const groups = src.kind === 'children' ? structureGroupsOf(src.blockId, this.deps.kb) : []
    if (!this.maskIds) return groups
    return groups.map((g): StructureGroup => ({ block: g.block, records: g.records.filter((r) => this.maskIds!.has(r.block.id)) }))
  }

  /** 页签过掩码：筛的是 **tab 自己**（那一个直接子块匹不匹配） */
  private maskedTabs(): StructureGroup[] {
    const src = this.source
    const groups = src.kind === 'children' ? structureGroupsOf(src.blockId, this.deps.kb) : []
    if (!this.maskIds) return groups
    return groups.filter((g) => this.maskIds!.has(g.block.id))
  }

  /**
   * 提及栏片段行的「转成引用」（表格的命中列）。
   *
   * 只在派生模式下有意义：派生栏的 host 就是提及的目标。走命令面——
   * 一条内容写、一次撤销；区间复核与「没转成」的实话都在命令那一步。
   */
  private convertMention(blockId: string, spot: { start: number; end: number }): void {
    if (!this.deps.derived) return
    this.deps.invoke('core.block/convert-mention', {
      blockId,
      to: this.deps.host().id,
      start: spot.start,
      end: spot.end,
    })
  }

  /* ---------------------------------------------------------- 大纲分支：查询结果 */

  /** 抬头上的「结果可能已过期」：只是提示，不改列表 */
  private paintStale(): void {
    const dirty = this.staleIds.size > 0
    this.els.stale.hidden = !dirty
    if (dirty) this.els.stale.textContent = t('ui.query.stale')
  }

  /**
   * 外部告诉视图「这些块变了」⇒ 若其中有当前结果里的成员，点亮「结果可能已过期」。
   *
   * ⚠️ 只点亮、**不重排**；真正移除发生在刷新时，并会 toast 说清移除了几条。
   */
  noteTouched(ids: readonly string[]): void {
    if (this.source.kind !== 'query') return
    const inResult = new Set((this.frozen?.hits ?? []).map((h) => h.blockId))
    let hit = false
    for (const id of ids) {
      if (inResult.has(id)) {
        this.staleIds.add(id)
        hit = true
      }
    }
    if (hit) this.paintStale()
  }

  /**
   * 这一屏零条时要说的实话：查询缺条件／缺宿主／没命中，与 children 空源各说各的下一步。
   * 记录视图（表格／卡片／分组）与大纲共用这一份，不能换一种看法就说不一样的话。
   */
  private emptyState(): { text: string; hint?: string; canAdd: boolean } {
    if (this.source.kind === 'query') {
      const spec = this.effective
      if (!spec || isEmptyWhere(spec.where)) {
        return { text: t('ui.query.noSpec'), hint: t('ui.query.tree.emptyHint'), canAdd: this.baseSpec() !== null }
      }
      if (usesSelf(spec.where)) return { text: t('ui.mount.needsHost'), canAdd: false }
      return { text: t('ui.query.empty'), canAdd: false }
    }
    if (this.maskIds && this.source.kind === 'children' && this.records().length === 0) {
      const raw = childrenRecords(this.source.blockId, this.deps.kb).length
      if (raw > 0) return { text: t('ui.view.emptyQuery'), hint: t('ui.view.hiddenClear'), canAdd: false }
    }
    return { text: t('ui.view.empty'), hint: t('ui.view.emptyHint'), canAdd: false }
  }

  /** 按冻结结果渲染**当前活块**（内容不冻） */
  private render(focusHint?: string): void {
    this.settleStructure()
    const b = this.deps.host()
    const src = this.source
    // children/items 源没有大纲分支（它们的默认看法不是大纲）
    if (src.kind !== 'query' && !isQueryBlock(b)) return
    if (src.kind !== 'query') return
    this.paintStale()
    if (!this.frozen) {
      const info = this.emptyState()
      this.renderEmpty(info.text, info.canAdd)
      return
    }
    const rows = resolveFrozen(this.frozen.hits, (id) => this.deps.kb.pathOf(id))
    this.els.root.hidden = false
    /**
     * **主数字永远是冻结结果（hits）的条数**，不是这一屏画出来的行数。
     *
     * 大纲会把「祖先与子孙同时命中」折叠成祖先一行（那是对的：同一块不该出现两遍），
     * 但折叠是**画法**，不是成员变了。曾经这里用 `rows.length` 覆盖抬头 ⇒
     * 同一个查询在大纲里写 1、在表格里写 2 —— 同一件事两个答案。
     * 折叠程度另给一句次要文案，主数字不动。
     */
    const hits = this.frozen.hits.length
    this.els.count.textContent = t('ui.query.count', { count: hits })
    if (rows.length !== hits) {
      // 挂载面不常驻第二段计数（布局说话）：「几个顶层」进条数 tip，抬头只剩主数字
      if (this.deps.surface === 'mount') {
        this.els.count.dataset.tip = t('ui.query.topCount', { count: rows.length })
        this.els.topCount.hidden = true
      } else {
        this.els.topCount.hidden = false
        this.els.topCount.textContent = t('ui.query.topCount', { count: rows.length })
      }
    } else {
      this.els.topCount.hidden = true
      delete this.els.count.dataset.tip
    }
    if (rows.length === 0) {
      // 空结果里没有可展开的东西：收起栈也一起清掉
      this.expanded = new Set()
      this.covers = new Map()
      this.rows = []
      this.hitSet.clear()
      // 空结果是**状态**不是错误：保留抬头（含刷新按钮），正文给一句实话。
      // 判据用**生效条件**（基础 ∩ 切片）：切片里有 `$self` 时「离开宿主为空」同样成立
      const info = this.emptyState()
      // 空结果也保留本视图的折叠态：它记的是「哪些行收着」，不是「这次有几行」
      this.outline?.ed?.loadPage({ roots: [], folded: this.outline.ed.doc.folded })
      const host = this.outlineHost
      if (host) {
        host.dataset.empty = '1'
        // 挂载面不画空态句（布局说话）：条数 0 已在抬头/簇里报空；独立查询块保留一句实话
        if (this.deps.surface !== 'mount') host.dataset.emptyText = info.text
        else delete host.dataset.emptyText
      }
      this.paintEmptyAction(info.canAdd)
      this.selection?.setFromEditor([])
      return
    }
    if (this.outlineHost) delete this.outlineHost.dataset.empty
    this.els.emptyAdd.hidden = true
    // 只装「最外层命中」：子树由编辑器自己展开，命中块的祖先链作为行首面包屑。
    const contexts = new Map<string, readonly Block[]>()
    for (const r of rows) if (r.path.length > 0) contexts.set(r.block.id, r.path)
    const base = { roots: rows.map((r) => r.block), contexts }
    // 分段大纲：缺省层的分组键是「所在页」⇒ 按住处分桶、组头随装载；
    // 命名视图没有大纲，不存在视图层的同名格。派生面走挂载区自己的分组（设备态），不走这里
    const by = this.outlineGroup()
    const expand = (b: { roots: Block[]; contexts: Map<string, readonly Block[]> }): ContextPlan =>
      expandContexts(b, this.expanded, (id) => this.deps.kb.pathOf(id), focusHint)
    let plan: ContextPlan
    let heads: GroupHead[] | undefined
    if (by !== '') {
      const groups = outlineGroupsOf(base, by, {
        records: this.records(),
        icon: groupIcon(by, this.deps.fields(undefined).find((f) => f.id === by)?.kind),
        pageLabel: (page) => this.pageGroupLabel(page),
        choices: (id) => (id === TAGS_COLUMN || id === '_tags' ? this.tagChoices() : (this.deps.choices?.(id) ?? [])),
        cardinalityOf: (id) => this.cardinalityOf(id),
        valueLabel: (id, raw) => this.groupValueLabel(id, raw),
      })
      this.groupKeys = groups.map((g) => g.key)
      this.groupOrder = groupedOrder(groups, this.records(), this.groupCollapsed)
      ;({ plan, heads } = groupedPlan(groups, this.groupCollapsed, expand))
    } else {
      this.groupKeys = []
      this.groupOrder = null
      plan = expand(base)
    }
    this.expanded = plan.expanded
    this.covers = plan.covers
    this.rows = plan.roots
    this.hitSet = new Set(this.records().map((r) => r.block.id))
    const initial = foldNewNamedRows(this.outline?.ed?.doc ?? { roots: [] }, plan.roots)
    const folded = unfoldForContext(initial, plan.covers, (id) => this.deps.kb.pathOf(id))
    // 默认看法的显示白名单（`_defaultDisplayProps`）：大纲的块下行由它覆写。
    // 命名视图没有大纲，这一格只属于「没有激活视图」的那一张
    const defaultDisplay = this.view === null ? this.deps.owners.read(this.writeOwner)?.defaultDisplayProps : undefined
    this.outline?.ed?.loadPage({
      roots: plan.roots,
      folded,
      contexts: plan.contexts,
      expandedRoots: plan.contextRoots,
      // 行首路径关掉的装载：只关显示——上下文照算，「收起上下文」照画，重开不丢
      ...(this.pathsHidden ? { paths: false as const } : {}),
      // 分段大纲的组头：chrome 随装载走；不分组时缺省（undefined）＝没有组头
      ...(heads !== undefined && heads.length > 0 ? { groupHeads: heads } : {}),
      ...(defaultDisplay !== undefined ? { displayProps: defaultDisplay } : {}),
    })
    if (plan.focusId) this.outline?.ed?.reveal(plan.focusId)
    this.paintSelection()
  }

  /** 普通点面包屑：把祖先装成这一栏的根（中心／历史不动） */
  private expand(ancestorId: string, rowId: string): void {
    if (!ancestorId) return
    this.expanded.add(ancestorId)
    this.render(rowId || undefined)
  }

  /** 收起一层：内层还留在栈里，下一次渲染会浮出来 */
  private collapse(rootId: string): void {
    if (!this.expanded.delete(rootId)) return
    this.render(this.covers.get(rootId)?.[0])
  }

  /* ------------------------------------------------------ 全部展开／全部收起 */

  /** 顶层行里**有子块**的那些：只有它们折起来才有可见效果 */
  private topFoldable(): string[] {
    return this.rows.filter((b) => hasLiveChildren(b)).map((b) => b.id)
  }

  /** 顶层行里还有展开着的吗（决定按钮此刻该说「收起」还是「展开」） */
  private anyTopExpanded(): boolean {
    const folded = this.outline?.ed?.doc.folded ?? {}
    return this.topFoldable().some((id) => !folded[id])
  }

  /** 整批折叠：分了组先折组，没分组折每条的下级，卡片折每张卡的子树；`null` ＝ 没有可折的 */
  foldAll(): { open: boolean; run: () => void } | null {
    const cards = this.defaultView()?.kind === 'cards' ? this.cards : null
    if (cards) return cards.canFold() ? { open: cards.anyExpanded(), run: () => cards.toggleAll() } : null
    const ed = this.outline?.ed
    if (this.els.editor.hidden || !ed) return null
    if (this.groupKeys.length > 0) {
      return {
        open: this.groupKeys.some((k) => !this.groupCollapsed.has(k)),
        run: () => {
          toggleGroups(this.groupCollapsed, this.groupKeys, '', true)
          this.render()
        },
      }
    }
    const ids = this.topFoldable()
    if (ids.length === 0) return null
    const open = this.anyTopExpanded()
    return {
      open,
      run: () => {
        // 写进持久的折叠表再重画：之后手动展开某一行仍叠加在上头
        const next: FoldState = { ...ed.doc.folded }
        for (const id of ids) {
          if (open) next[id] = true
          else delete next[id]
        }
        ed.doc.folded = next
        this.render()
      },
    }
  }

  private renderEmpty(text: string, canAdd = false): void {
    this.expanded = new Set()
    this.covers = new Map()
    // 空态没有行可折：顶层行清空，按钮随之隐藏
    this.rows = []
    this.els.root.hidden = false
    // 挂载面同 render() 空分支口径：不画空态句（标题本就藏着，不为它露面）
    const mountSurface = this.deps.surface === 'mount'
    this.els.title.hidden = mountSurface ? true : false
    /**
     * 投影的抬头是**常驻可编辑的源块名**（构造时挂的 `TitleEditor`）：空态文案放进
     * 条数那格说，不抢标题 —— 抢了它，源的名字就没地方显示、也没法写了。
     */
    if (!mountSurface && this.deps.surface !== 'embed') this.els.title.textContent = text
    this.els.count.textContent = this.deps.surface === 'embed' ? text : ''
    this.els.editor.hidden = false
    const host = this.outlineHost
    if (host) {
      host.dataset.empty = '1'
      if (mountSurface) delete host.dataset.emptyText
      else host.dataset.emptyText = text
    }
    this.paintEmptyAction(canAdd)
  }

  /**
   * 空态的主动作（「还没有条件」句下的那颗）：点击就地展开条件树。
   * 只有树开得了的面才显示——开不了树的面（投影／派生栏）挂一颗点了没反应的按钮，
   * 比不显示更糟。「没有匹配」「没有宿主」没有缺步可补，不显示；
   * 改条件的入口在抬头已有的条件 chip 上。
   */
  private paintEmptyAction(canAdd: boolean): void {
    const show = canAdd && this.baseSpec() !== null
    this.els.emptyAdd.hidden = !show
    if (show) this.els.editor.appendChild(this.els.emptyAdd)
  }
}
