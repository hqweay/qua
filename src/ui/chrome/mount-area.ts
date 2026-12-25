/**
 * **块的挂载区**：块底那一栏「引用／同类／提及 ＋ 用户挂的查询」，一条 tab 条 ＋ 一个 body。
 *
 * 三条口径落在这一层：
 *   · **一个编辑器，N 个 loader**：切 tab 只换 `loadPage` 的 roots。编辑器不重建，
 *     所以撤销栈与选区都不丢（重建一次，用户按 ⌘Z 就只能撤到「刚切过 tab」）。
 *   · **tab 不是块**：`local` 栏自己拥有条件与视图（不建块、也不指向块），
 *     `derived` 栏每次现算。增删交给装配层的命令
 *     （「写到哪一格」是模型层的事：块宿主写 `_mounts`、日记宿主写设备状态）。
 *   · **空栏仍在、但不画字**：栏在（tab 条不消失），body 真空/待定时什么都不画——
 *     条数已在 tab 行右簇报空或待定（布局说话，不写说明句、不留占位行）。
 *
 * ## 稳定 id
 *
 * 每栏有一个稳定 `id`（内置栏 `d-<source>`、用户栏 `t-<hex>`）；数组位只表示顺序。
 * 激活项／展开栈／视图体都按 `id` 记 —— 用**数组下标**当下标的后果是
 * 摘掉第一栏之后 active 与展开栈全体漂到别一栏上，而不报错。
 *
 * 编辑器装配（建实例、订阅、防抖重载、聚焦冻结、离焦补做、事件表）全部在
 * `EditableBlock` 里；这一层只决定**装哪些根**（哪一栏、展开到哪层、面包屑怎么给）。
 *
 * ⚠️ **两个表面，一台组件**：中心段尾（宿主固定为段根）与右槽卡（宿主＝当前对象，
 *    随导航换一次装载）都挂这一台，写路径与判据是同一份；差异（via／展开／行内结果）
 *    收在装配层的表面 spec 里，不在这一层分叉。激活页签每个表面各记自己的。
 * ⚠️ 这里不碰命令、不认识浮层：`＋`／`×` 只回调装配层。
 */
import {
  blockLabel,
  canEditMounts,
  cardinalityOf,
  chipsOfFilter,
  DERIVED_VIEW_KINDS,
  derivedDisplayProps,
  derivedLensOf,
  derivedPanelView,
  derivedRecordsOf,
  derivedSpecOf,
  DerivedRowWindow,
  type DerivedRowStream,
  type RowCountState,
  type DerivedRowWindowSnapshot,
  rowStreamRevision,
  diffFoldSnapshots,
  foldNewNamedRows,
  firstLineFoldKey,
  foldSnapshotOf,
  hasFoldDelta,
  mergeOutlineFirstLineFolds,
  splitFoldDeltaByFirstLine,
  withoutFoldIds,
  flatten,
  displayTextOf,
  expandContexts,
  aliasesOf,
  hasLiveChildren,
  isJournal,
  isRefKind,
  journalDate,
  journalDateLabel,
  PAGE_COLUMN,
  mentionSpotsOf,
  mountEntriesOf,
  outermostHits,
  readViewSet,
  fieldTableOf,
  fieldCoverageOfForest,
  queryFieldsOf,
  systemQueryFieldLabel,
  quickFilterNodeLeafCount,
  filterOfSpec,
  type FieldTable,
  type QuickFilterCandidates,
  unfoldForContext,
  EMPTY_QUICK_FILTER,
  filterNodeActive,
  COLOR_PROP,
  prop,
  quickFilterAtomId,
  quickFilterAtomText,
  quickFilterAtomIsUnder,
  viewQuickFilterCandidates,
  type Block,
  type BlockStore,
  type ContextPlan,
  type DerivedLens,
  type DerivedSource,
  type FoldDelta,
  type FoldSnapshot,
  type FoldSyncPort,
  VIEW_KIND_ICON,
  type DerivedViewKind,
  type GroupHead,
  type MountEntry,
  type MountHost,
  type QueryNode,
  type QuickFilterAtom,
  type QuickFilterState,
  type RefKind,
  type SortKey,
  type Source,
  type ViewOwnerStore,
  type ViewConfig,
  type ViewRecord,
  type ViewSurface,
} from '../../core/index.ts'
import { firstLineDefaultFolded, type FoldState } from '../../core/index.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { onOverlayRootOpen, topOverlayRoot } from '../../view/overlay-roots.ts'
import { type BlockEditor, type Run } from '../../view/editor/editor.ts'
import { EditableBlock } from '../block-ui/editable-block.ts'
import { clearHits, offsetAtPoint, paintHits, rangeAtSpan, spanAt, type PlainSpan } from '../../view/editor/hit-paint.ts'
import { rowTxEl } from '../../view/editor/row-dom.ts'
import { claimHighlightKey, releaseHighlightKey } from '../search/highlight-key.ts'
import { bindDropTarget, setDragTab } from '../../view/dnd.ts'
import { ViewSelection } from '../query/view-selection.ts'
import { bindRowPick } from '../query/row-pick.ts'
import { PickBar, type PickAction } from '../query/pick-bar.ts'
import { ContentHits, contentMatchesIn } from '../query/content-hits.ts'
import { QueryTree, suggestRows, type ConditionDeps } from '../query/query-tree.ts'
import { iconTool, paintIconTool } from './icon-tool.ts'
import { renderArrange, type ArrangeModel } from '../views/arrange-panel.ts'
import { arrangeText, groupAxisOf, groupIcon, sortAxisOf } from '../views/arrange-model.ts'
import { groupedOrder, groupedPlan, outlineGroupsOf, toggleGroups } from '../views/outline-groups.ts'
import { renderViewGrid, VIEW_CELLS } from '../views/view-grid.ts'
import { repaintPanel } from './quick-filter.ts'
import { placeNear } from '../../view/place.ts'
import { systemControlZones } from '../../view/system-controls.ts'
import { keepScrollWhile, scrollParentOf } from '../scroll.ts'
import { ViewAxesPanel } from '../views/view-axes.ts'
import type { OpenDirMenu } from './dir-pick.ts'

/** 一处浮层锚点（只读的矩形形状；`DOMRect` 与普通对象都能喂） */
type AnchorRect = { left: number; top: number; right: number; bottom: number }

/** 非大纲那一栏的**视图体**（由装配层造：只有那里有完整依赖） */
export interface ViewBodyHost {
  root: HTMLElement
  mount(): void
  sync(): void
  dispose(): void
  /** 进入批量选择（这张看法没有一条条的结果时什么都不做） */
  beginPick(): void
  endPick(): void
  canPick(): boolean
  /** 能不能整批折叠：`null` ＝ 这张看法没有可折的东西 */
  foldAll(): { open: boolean; run: () => void } | null
}

/**
 * 改指向的范围（装配层只消费、不重算）：面板「看得见的」那批。
 * 镜头条件按源块收窄、kind chip 按边种类收窄，两轴独立取交；
 * 都不在时整条回调不带范围 = 全量，与无筛选时完全一致。
 */
export interface RetargetScope {
  /** 当前镜头条件；装配层按同一 predicate 走完整行流取源块，不拿已装载前缀冒充全集。 */
  filter?: QueryNode
  /** 当前 kind chip（仅引用栏大纲看法）；'cites' 选无可改指类，装配层交集后为空 */
  refKind?: RefKind
}

export interface MountAreaDeps {
  store: BlockStore
  /** 写入事务入口：执行者在装配层，这里只原样转给编辑器（见 `Run`） */
  write: Run
  /** 读门面：三栏的数据都按 id 取（反链查表、查询走索引、祖先链按 id 现读） */
  kb: KbClient
  /** 视图配置的唯一接缝（读拥有者/绑定） */
  owners: ViewOwnerStore
  /** 日记宿主的那一组（设备状态；由装配层从 prefs 取） */
  journalMounts: () => readonly MountEntry[]
  /** 宿主块（＝这一段段根）。段被换掉/收掉时由装配层丢弃实例 */
  host: () => Block | undefined
  /** 编辑器里的编辑：落盘 */
  onChange: (kind: string) => void
  /** 获得焦点（编辑器已建好才可能发生）：装配层把「活动编辑器」切过来 */
  onFocus: (editor: BlockEditor) => void
  /** 派生大纲（成员/引用/提及…）选中后开同一份批量菜单（装配层持有） */
  openSelectionMenu?: (ids: readonly string[], anchor: DOMRect, trigger: HTMLElement, action: PickAction) => void
  /**
   * **这一面接不接批量选择**（缺省接）。hover 预览不接：它只回答「谁引用了这一块」，
   * 行首勾选与批量条属于坐得住的工作面——预览连派生抬头（全选入口）都裁掉了，
   * 只留逐行勾选是半个能力。批量去点徽标后的底部反链栏／右槽窗口。
   */
  selectable?: boolean
  /**
   * **这一面永远按默认视图呈现**（原生大纲、默认镜头、不分组）。预览面传 true：
   * 看法与镜头是设备/条目状态，工作面切到表格、筛掉几行，预览面跟着读却**没有
   * 任何入口**改回来，也没有抬头解释——这是「静默少画」。预览的职业是「完整的一组引用」。
   */
  defaultView?: boolean
  /**
   * **接上与正文同一套编辑器事件**（点引用/点块标/右键块菜单/`#`·`@` 补全…）。
   *
   * 为什么是「接一份」而不是在这里一项一项写：这些编辑器是同一种东西，
   * 差别只在装载谁。分散着接就会漏（漏了也不报错：面板里点引用不跳、右键没菜单）。
   * 事件表本身在装配层只有一份（`viewEvents`）。
   */
  wire: (editor: BlockEditor, change: (kind: string) => void) => void
  /** 「＋」：由装配层弹一个选择器（本层不知道浮层长什么样） */
  onAddTab?: (hostId: string) => void
  /**
   * **「复制为查询栏」**：把一栏内置项的条件物化成 local 栏（可改条件、可加视图）。
   *
   * 模板（条件＋默认视图）在 core 的 `derivedTemplateOf`；这一层只报
   * 「哪个宿主的哪个来源、锚点在哪」，写与激活都在装配层。
   * `openTree`：物化完直接摊开新栏的条件树（手势承诺「改条件」就一步够到）。
   */
  onMaterializeTab?: (
    hostId: string,
    source: DerivedSource,
    anchor: DOMRect,
    opts?: { openTree?: boolean; lens?: DerivedLens },
  ) => void
  /** 「×」：摘掉一栏（`tabId` 是**稳定 id**，不是数组下标） */
  onRemoveTab?: (host: MountHost, tabId: string) => void
  /**
   * **这一栏的候选先装载**（与查询视图同一条管道：候选从库里来、超集，判定仍在本层）。
   *
   * 为什么是「报出哪一格的哪个来源」而不是自己读库：读库归装配层，这一层只回答
   * 「现在显示的是哪一栏」。返回 `true` ＝ 真装进了新块 ⇒ 装载完成后重画一次；
   * 没装（已齐 / 派生表没建好 / 没有库面）⇒ 不重画。
   */
  /** 一栏的行流工厂：同一条 predicate 负责计数与分页（内存/工作集后端由装配层选）。 */
  createDerivedStream: (host: Block, source: DerivedSource, lens: DerivedLens, refKind: 'all' | RefKind) => DerivedRowStream
  /**
   * 首帧激活哪一栏（稳定 id）。缺省为第一栏。
   * 浮层钉死「反链」时必须给：先画第一栏再 activateTab，页宿主会先闪一屏「成员」。
   */
  initialTab?: string
  /**
   * **双击改名**（只有 local 栏有名字；派生栏的名字由来源字典给）。
   *
   * 输入框在装配层弹：这一层不认识浮层、也不碰命令。`anchor` 是那一栏的矩形
   * —— 浮层贴着用户点的那个 tab，而不是屏幕中央（「改的是哪一个」由位置回答）。
   */
  onRenameTab?: (host: MountHost, tabId: string, anchor: DOMRect) => void
  /**
   * **拖拽换序**：把 `tabId` 挪到 `targetId` 的前／后。
   *
   * 顺序＝那一格数组的位次（`_mounts` / `Prefs.journalMounts`），写内容、可撤销。
   * 派生栏与用户栏可以互相越位（派生栏落进去的只是一条位置标记）。
   * 与改名同一个形状：这一层只报「谁挪到了谁旁边」，写哪一格与命令都在装配层。
   */
  onMoveTab?: (host: MountHost, tabId: string, targetId: string, place: 'before' | 'after') => void
  /**
   * 派生栏现在选了什么看法（**设备状态**：没有拥有者）。
   *
   * 由装配层现读 `Prefs`；这一层不碰偏好，也不写它 —— 写走 `setDerivedKind`。
   */
  derivedKind?: (host: Block, source: DerivedSource) => DerivedViewKind
  /** 切派生栏的看法（装配层写设备状态并重画这一栏） */
  setDerivedKind?: (host: Block, source: DerivedSource, kind: DerivedViewKind) => void
  /** 这一栏现在的分组键（设备状态，与看法同层；'' ＝ 没分组） */
  derivedGroup?: (host: Block, source: DerivedSource) => string
  /** 换分组键（同上：装配层落设备状态并重画） */
  setDerivedGroup?: (host: Block, source: DerivedSource, key: string) => void
  /**
   * **派生栏的镜头**：把叠加条件/排序写回这一栏的条目（块宿主 `_mounts`／
   * 日记宿主 prefs）。`null` 是清掉；基条件不在这条路上。
   */
  setDerivedLens?: (
    host: MountHost,
    source: DerivedSource,
    patch: {
      filter?: QueryNode | null
      sort?: SortKey[] | null
      showPaths?: boolean | null
      calendar?: DerivedLens['calendar'] | null
      displayProps?: string[] | null
      cards?: DerivedLens['cards'] | null
    },
  ) => boolean
  /** 条件编辑要的选择器与名字（标签、块、属性选项）；不给就不出「筛选」 */
  conditionDeps?: (host: Block) => ConditionDeps
  /**
   * 浮层外壳（镜头面板住在这里面）。装配层持有浮层实例，这一层
   * 不认识它的落位与生命周期——窄接口只收「画进哪、锚在哪、往哪开」，够用。
   */
  openPopover?: (
    render: (host: HTMLElement) => void,
    anchor: DOMRect | null | (() => DOMRect | null),
    /** 这次打开的触发者；给了它，同一触发者再点一次＝收起（toggle，见 `layers.openPopover`） */
    trigger?: { el?: HTMLElement; key?: string },
    /** `left`／`right`：窄容器按「主内容在哪一侧」外开；缺省 `below` */
    placement?: 'below' | 'left' | 'right',
    onClose?: () => void,
  ) => void
  /** 关掉当前浮层（宿主拆栏时收自己的尾） */
  closePopover?: () => void
  /** 开放目录取值（派生栏镜头面板的排序/分组/日期列/封面列）：装配层开可搜索菜单 */
  openDirMenu: OpenDirMenu
  /**
   * 改指向：反链栏（refs）／成员栏（members）抬头各一颗。
   * UI 只报「哪个面、锚点、触发者、当前筛选范围」，选目标与写库归装配层。
   */
  onRetarget?: (
    source: 'refs' | 'members',
    anchor: DOMRect,
    trigger: HTMLElement,
    scope?: RetargetScope,
  ) => void
  /**
   * 这一台挂载区所在的表面（`dock` 是右槽窄列：镜头面板要向主内容一侧开）。
   * 只影响浮层落位，不影响数据与写路径。
   */
  surface?: ViewSurface
  /**
   * 这一栏非大纲时用的视图体（local 栏可以有表格等看法）。
   *
   * 返回 `null` ⇒ 这一栏画大纲。由装配层造，因为「求值的上下文」与「写事务的 source」
   * 只有那一层答得出来。
   */
  createView?: (host: Block, entry: MountEntry, records?: () => ViewRecord[]) => ViewBodyHost | null
  /**
   * **命令面**：⌥ 单击命中字要「转为引用」，走的仍是 `core.block/convert-mention`
   * （一次内容写、可撤销）。这一层不认识命令表，只报「谁、哪一段、指向谁」。
   */
  invoke: (name: string, args: Record<string, unknown>) => void
  /** 提示（镜头重置后说一句「已清除；⌘Z 可撤销」） */
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  /**
   * 初始是否展开。日记流里只有今天展开，更早的天是一行摘要（一行 DOM ＋ 不建编辑器）。
   */
  expanded?: boolean
  /**
   * 折叠摘要是否只留「展开」入口、不报第一栏的条数。
   *
   * 瀑布流（row/grid）里每一天的折叠摘要都是「反链 0 条」——那不是状态，是重复占位的噪音；
   * 行尾徽标本来就是 0 不画（`makeRefBadgeEl`），这里是同一条口径的最后一处。
   * 入口位置不动：图标＋tip 仍在原位，展开后 tab 条与自定义栏照旧。
   * 由装配层按「中心 ＋ 日记 ＋ 非单列」给，右槽与聚焦面保持原样。
   */
  plainSummary?: () => boolean
  /**
   * 这一面**没有折叠态**：header 恒在，不画收起钮，`setOpen(false)` 直接拒绝。
   *
   * 摘要档的面（日记流过去的天、右槽窗口）不给这一档，照旧收起只剩摘要行——
   * 那是渲染密度档（扫读面/窄卡），不是用户对面板的开合状态。今天、聚焦整天、
   * 普通块段尾与 hover 预览给 true。动态求值：同一台实例进出聚焦整天时档位跟着翻。
   */
  foldless?: () => boolean
  /** 首行折叠会话记忆的库作用域（重启清空） */
  repoId?: () => string
  /** 这一台面板在本次运行中的位置（页面/侧槽卡），不同位置互不共享首行状态 */
  foldScope?: () => string
  /** 第二层起与正文双向同步的折叠桥 */
  folds?: FoldSyncPort
  /** 实例被摘掉：装配层把这台从「按宿主同刷」的注册表里退掉 */
  onDispose?: () => void
}

/** 一栏装载什么：根块 ＋ 每个根行的面包屑（祖先链，不含自己） */
interface MountRoots {
  roots: Block[]
  contexts: Map<string, readonly Block[]>
}

/**
 * 文档尾缓冲的**设计档**（`center.css` 里 `#editor::after` 的 min-height 兜底值）：
 * 尾巴模式钉出的加高低于它时，不写变量、退回 CSS 兜底——改 CSS 侧的兜底值要同步这里。
 */
const DOC_TAIL_IDLE = 200

/** 反链／成员首行的手动折叠：本次软件运行期间按位置保留，重启清空（不落盘） */
const firstLineFoldMemory = new Map<string, boolean>()

export const BUILTIN_LABEL: Record<DerivedSource, MsgId> = {
  usedBy: 'ui.mount.usedBy',
  refs: 'ui.mount.refs',
  created: 'ui.mount.created',
  notes: 'ui.mount.notes',
  members: 'ui.mount.members',
  membersRefs: 'ui.mount.membersRefs',
  same: 'ui.mount.same',
  mentions: 'ui.mount.mentions',
}

/** 派生栏的**只读**条件说明（它没有条件可编辑，也没有构建器落点） */
const DERIVED_WHY: Record<DerivedSource, MsgId> = {
  usedBy: 'ui.mount.why.usedBy',
  refs: 'ui.mount.why.refs',
  created: 'ui.mount.why.created',
  notes: 'ui.mount.why.notes',
  members: 'ui.mount.why.members',
  membersRefs: 'ui.mount.why.membersRefs',
  same: 'ui.mount.why.same',
  mentions: 'ui.mount.why.mentions',
}

/**
 * 提及栏的命中区间：从**派生记录**里原样搬出来。
 *
 * 为什么不再按词重搜：`derivedRecordsOf` 已经为每条记录算过 `mentionSpots`
 * （纯文本段、可切引用的那几处）。按词重搜会得到「看起来一样、但不是能转的那一处」的一批区间——
 * 高亮与「转引用」必须认同一处。
 */
function mentionSpansOf(records: readonly ViewRecord[]): ReadonlyMap<string, readonly PlainSpan[]> {
  const out = new Map<string, readonly PlainSpan[]>()
  for (const r of records) {
    const spots = r.derived?.['mentionSpots'] as readonly PlainSpan[] | undefined
    if (spots && spots.length > 0) out.set(r.block.id, spots)
  }
  return out
}

export class MountArea {
  readonly root: HTMLElement
  private readonly deps: MountAreaDeps
  /** tab 条（展开时可见） */
  private readonly tabsEl: HTMLElement
  /**
   * tab 横滚槽：栏多时槽内横滚，右侧簇（`derivedHeadEl`）不跟着滚走。
   * 换行会把簇挤到第二行、header 忽高忽低；横滚只动这一槽的 `scrollLeft`。
   */
  private readonly tabScrollEl: HTMLElement
  private readonly bodyEl: HTMLElement
  private readonly editorEl: HTMLElement
  /** 非大纲那一栏的视图体槽 */
  private readonly viewEl: HTMLElement
  private readonly emptyEl: HTMLElement
  /**
   * 派生栏的抬头簇：`12 条  [改指向] [大纲▾]  ⋯`，住在 tab 行右侧（`margin-left:auto`）。
   *
   * 为什么要它（而不是复用视图宿主那条抬头）：派生栏没有拥有者 —— 「切看法」写的是
   * 设备状态。它与 tab 条同一行：栏再多也只横滚 tab 槽，这一簇不走位。
   * local 栏激活时整簇藏起（条数/看法在 ViewHost 自己的抬头里，body 内第二行）。
   */
  private readonly derivedHeadEl: HTMLElement
  /** 派生大纲的批量条；表格/卡片那半边归 ViewHost */
  private readonly pickBar: PickBar
  private readonly offRowPick: () => void
  /** 条件编辑：住在抬头与结果之间，收起不占位 */
  private readonly condEl: HTMLElement
  private condUi: { key: string; tree: QueryTree } | null = null
  /** 哪几栏的条件编辑开着（会话态：重开回到收起） */
  private readonly condOpen = new Set<string>()
  private readonly hits: ContentHits
  private readonly toolsEl: HTMLElement
  private readonly filterTool: HTMLButtonElement
  private readonly arrangeTool: HTMLButtonElement
  private readonly viewTool: HTMLButtonElement
  /** 抬头此刻说的是哪一栏：三颗图标的点击都现读它 */
  private headOf: { host: Block; entry: Extract<MountEntry, { kind: 'derived' }>; kind: DerivedViewKind } | null = null
  /**
   * 抬头这一份 DOM 是按什么画的（条数/看法/批量折叠状态/镜头状态…）。
   * 只有这份读数变了才重建：**store 每动一下（含打字、新建子块）都重建抬头**，
   * 会把条数与动作簇整行拆了重贴 —— 屏幕上是闪一下，且完全没有理由。
   */
  private derivedHeadKey = ''
  private readonly selection: ViewSelection = new ViewSelection(() => this.paintSelection())
  private derivedRecordIds = new Set<string>()
  private derivedRecordOrder: string[] = []
  private derivedWindow: DerivedRowWindow | null = null
  private derivedWindowKey = ''
  private derivedWindowHost = ''
  private readonly derivedChildrenRequested = new Set<string>()
  private summaryKey = ''
  private summaryState: { source: DerivedSource | null; count: number; pending: boolean } | null = null
  private selectionKey = ''
  /** 折叠时那一行摘要（只有「引用 N」——同类／提及的计数要现算，折叠时不值得算） */
  private readonly summaryEl: HTMLButtonElement
  /**
   * 那**一个**编辑器装配。懒建由它自己管：折叠的天、空的栏不建实例（多天 feed
   * 只该有一个编辑器），建了就一直复用（切 tab 不重建 ⇒ 撤销栈与选区都不丢）。
   */
  private readonly block: EditableBlock
  private entries: MountEntry[] = []
  /** 当前激活那一栏的 **id**；找不到（栏被摘掉了）就回落到第一栏 */
  private active: string
  private open: boolean
  /**
   * 这一台**展开过没有**（构造即展开、或 `setOpen(true)` 过）。
   *
   * 折叠摘要在派生全空时连壳一起藏（日记流扫读面的口径），但那只对**从未展开过**的
   * 折叠天成立：展开过又亲手收起的面板若也藏根，收起即消失、再无入口（今日块实测）。
   * 故全空时按这一位分叉：没展开过 ⇒ 藏根；展开过 ⇒ 留一行展开入口。
   */
  private everOpened: boolean
  /**
   * **离开屏 ≠ 销毁**：不在当前段根上时只 park（摘 DOM、停重画、记 dirty），
   * 回到同一块时 resume 同一实例。这样激活栏、展开栈、各栏视图宿主与已装载标记
   * 都跟着块走，而不是跟着 DOM 挂载期走。
   */
  private parked = false
  private dirty = false
  /**
   * 每栏的**上下文展开栈**（祖先 id），按 `id` 记。视图状态，不落盘。
   * 每栏各记各的：在「引用」里展开的上下文不会突然出现在「同类」。
   */
  private readonly expandedByTab = new Map<string, Set<string>>()
  /** 上次装载的「上下文根 → 覆盖的命中行」；收起一层时用它算滚回哪 */
  private covers: ReadonlyMap<string, readonly string[]> = new Map()
  /**
   * 哪些派生栏已经播过「关联型默认折叠」（**按栏记**：一个编辑器 N 个 loader，
   * 切 tab 只换 roots、编辑器不重建，所以 `doc.folded` 是几栏共用的）。
   */
  private readonly foldSeeded = new Set<string>()
  /** 当前大纲是否在跑「首行会话记忆 + 第二层同步正文」；空＝别的栏沿用旧折叠 */
  private firstLineFold: { source: 'refs' | 'members' | 'membersRefs'; rootIds: ReadonlySet<string> } | null = null
  /** 上一次对过帐的折叠快照（编辑器的 doc 与外部差量对账用） */
  private mountFoldSnap: FoldSnapshot = { folded: {}, bodyFolded: {} }
  private readonly offFolds: (() => void) | null = null
  /** 这一段是谁；段落换人时清空展开状态 */
  private hostId = ''
  /** 现挂在视图槽里的那一个（local 栏按栏缓存；派生栏现造现弃） */
  private view: ViewBodyHost | null = null
  /** 现造现弃的那一个（派生栏）：detach 时要 dispose；local 的在缓存里，只摘不弃 */
  private ownedView: ViewBodyHost | null = null
  /** 现挂在视图槽里的那一栏（派生视图重建时用它找回自己的滚动位） */
  private viewTabId = ''
  /**
   * 派生栏视图体的滚动位（按栏）。派生视图是现造现弃的，表格/列表表格自己滚，
   * 重建一次不搬回来就会回表头；local 栏的实例缓存着，滚动位跟着实例走，不记这里。
   */
  private readonly viewScroll = new Map<string, number>()
  /**
   * **local 栏的视图宿主，按栏缓存**（含大纲）。
   *
   * 大纲归了视图宿主之后，一栏一个实例：切 tab 不重建 ⇒ 面包屑展开栈、冻结结果、
   * 条件树草稿各栏各持，来回切不丢；同一栏里切看法也不换实例
   * （`mount()` ⇒ `sync()` 自会按激活视图换分支）。段落换人／栏被摘掉时成批弃。
   */
  private readonly tabViews = new Map<string, ViewBodyHost>()
  /**
   * local 栏已搬进 tab 行簇的 ViewHost 抬头（按栏 id）：搬过一次之后它就不再在视图根里，
   * 再 adopt 只能按这份记账找回（在视图根里 querySelector 会落空、簇留 hidden 的假象）。
   */
  private readonly localHeadOf = new Map<string, HTMLElement>()
  /**
   * 派生栏视图体的「按什么画」键（连同 `tabViews` 一起缓存）。
   *
   * 派生栏没有拥有者：看法、切片、显示、日历摆法全是**设备态快照**，
   * 进了 `createView` 就被烤进这一份模式里。数据变了只 `sync()`；
   * 这几格快照变了才重建实例（否则会读出上一份切片/看法）。
   */
  private readonly derivedViewKeys = new Map<string, string>()
  /** 引用栏的 kind 过滤（大纲专用设备状态；切到表格时由「类型」列承担同一件事） */
  private refKind: 'all' | RefKind = 'all'
  /** 派生栏镜头面板现在挂在哪个浮层宿主里（`null` ＝ 没开） */
  private lensHost: HTMLElement | null = null
  /** 「分组和排序」「换视图」此刻开着的那张，和它说的是哪一栏 */
  private pop: { box: HTMLElement; key: string; repaint?: () => void } | null = null
  /**
   * **提及栏的高亮**：块 id → plain 区间（`derived.mentionSpots` 原样搬来）。
   * 派生值，不落盘；切栏时清空。
   *
   * ⚠️ 装载时算出来的那一份只是起点：用户可能在「提及」这一栏里**直接编辑**那一行
   *    （与竞品一致——点进命中字里打字时，高亮应随正文走，而不是钉在旧偏移上）。
   *    区间因此按**此刻的正文**重算，见 `liveMentionSpans`。
   */
  private hitSpans: ReadonlyMap<string, readonly PlainSpan[]> = new Map()
  /** 命中点到的是谁（这一栏的来源块：页/标签）；换栏清空 */
  private mentionTo: string | null = null
  /** 这一栏冻结下来的成员（块 id，装载时的派生记录顺序）：高亮随内容重算，成员不重算 */
  private mentionRecordIds: readonly string[] = []
  /** 装载时目标的名字：高亮认的还是这串字（名字改了要等这一栏重载，不追改名） */
  private mentionWord = ''
  /** 高亮 key：第一次真的画时才领（没人看提及栏就不占一条 key），拆掉时归还 */
  private hitKey: string | null = null
  /**
   * 重画会让 Range 失效（块行是整行替换的，见 `hit-paint` 的注释），所以不在装载时
   * 缓存 Range，而是在 DOM 变化后重找。观测器兜住两条本地重画路径：编辑器自己打字后的
   * 行内重排，以及 `EditableBlock` 欠账后的重载。
   */
  private readonly hitObserver: MutationObserver
  private hitFrame = 0
  /**
   * **命中字上的 hover 提示**：`::highlight` 只是画笔、没有可命中的元素，
   * 所以「光标现在压着哪一处命中」只能靠指针坐标反算。
   * 提示挂在 `body`（不挂在编辑器里）：挂进去会被行重画一起摘掉，还会被滚动容器裁掉。
   *
   * ⚠️ 提示**本身是转换按钮**（与竞品同形）：点它才转换；点命中字是「把光标放进去编辑」。
   *    两者必须是两个落点——同一枪只能有一个意思。提示锚在**高亮文本的上方**（放不下翻到下方），
   *    不跟指针跑：跟着鼠标跑的目标永远追不上；
   *    从正文移到提示上要留一点宽限（`tipHideTimer`），否则 `mouseleave` 会先把提示收掉。
   */
  private tipEl: HTMLButtonElement | null = null
  private readonly offOverlayTip: () => void
  /** 提示此刻指向哪一处命中：它被按下时转的就是这一处（不是「光标现在在哪」） */
  private tipAt: { blockId: string; span: PlainSpan } | null = null
  /** 悬停**停留**一小会儿才浮出：路过命中不算（否则每次划过都闪一下，还可能挡下一次点击） */
  private tipShowTimer = 0
  /** 离开正文到指针挪上提示之间的宽限；进入提示就取消 */
  private tipHideTimer = 0
  private tipWant: { blockId: string; span: PlainSpan; at: AnchorRect } | null = null
  private hoverFrame = 0
  private hoverPoint: { x: number; y: number } | null = null
  /**
   * **不可持久化的表面上**的派生镜头（会话瞬态）：只有过去的日记天走这一档——
   * 那一格的真正配置在 `Prefs.journalMounts` 里、与今天共用一条，写进去会串到别天。
   * 可编辑的宿主一律读条目上的 `filter`/`sort`，这里不参与。
   */
  private readonly sessionLenses = new Map<DerivedSource, DerivedLens>()
  /** 「自定义显示」编辑态：镜头面板每次重画会重建，状态放外面才不丢 */
  private readonly lensDisplayState = { editing: false }
  /** 上一次读到的那组条目的串（`refreshEntries` 用它判「要不要重排」） */
  private entrySig = ''
  /** 上一次画出的页签条签名：条目/激活/动作钮构成没变就整条不动（写入常触发两次 render，第二次纯属自闪） */
  private tabsSig = ''
  /**
   * 已经问过候选装载的「宿主 + 栏」（`refreshEntries` 不会清它）。
   *
   * 候选补的是**没装载**的内容；已装载的内容本来就在内存索引里、编辑后立刻可见。
   * ⇒ 同一个宿主的同一栏不必每次重画都回库问一遍（那会把打字变成一次次查询）。
   * 换宿主时清空——那是另一份事实。
   */

  constructor(deps: MountAreaDeps) {
    this.deps = deps
    this.offFolds = deps.folds?.subscribe((delta) => this.applyMainFoldDelta(delta)) ?? null
    this.open = deps.expanded ?? true
    this.everOpened = this.open
    // 首帧就站在指定栏：先 render 首栏再 activateTab 会画两遍（页宿主的「成员」→「引用」）
    this.active = deps.initialTab ?? ''

    this.root = document.createElement('section')
    this.root.className = 'mount'

    this.summaryEl = document.createElement('button')
    this.summaryEl.type = 'button'
    this.summaryEl.className = 'mount-summary'
    this.summaryEl.addEventListener('click', () => this.setOpen(true))

    this.tabsEl = document.createElement('div')
    this.tabsEl.className = 'mount-tabs'
    this.tabsEl.setAttribute('role', 'tablist')

    this.tabScrollEl = document.createElement('div')
    this.tabScrollEl.className = 'mount-tabscroll'

    this.bodyEl = document.createElement('div')
    this.bodyEl.className = 'mount-body'

    this.editorEl = document.createElement('div')
    this.editorEl.className = 'mount-editor'
    this.editorEl.spellcheck = false

    this.viewEl = document.createElement('div')
    this.viewEl.className = 'mount-view'
    this.viewEl.hidden = true

    this.emptyEl = document.createElement('p')
    this.emptyEl.className = 'mount-empty'
    this.emptyEl.hidden = true

    this.derivedHeadEl = document.createElement('div')
    this.derivedHeadEl.className = 'mount-derived-head'
    this.derivedHeadEl.hidden = true

    this.pickBar = new PickBar({
      selection: this.selection,
      body: this.editorEl,
      order: () => this.derivedRecordOrder,
      visible: () => this.groupOrder ?? this.derivedRecordOrder,
      run: (action, ids, el) => this.deps.openSelectionMenu?.(ids, el.getBoundingClientRect(), el, action),
    })
    this.offRowPick = bindRowPick(this.editorEl, {
      picking: () => this.canPickOutline() && this.selection.picking,
      canBegin: () => this.canPickOutline(),
      targets: () => this.derivedRecordIds,
      pick: (id, extend) => {
        this.selection.pick(id, extend, this.groupOrder ?? this.derivedRecordOrder)
        this.block.ed?.bsel.clearBlockSelection()
      },
    })
    this.toolsEl = document.createElement('div')
    this.toolsEl.className = 'mount-derived-actions'
    this.filterTool = iconTool('mount-derived-lens', () => this.toggleConditions())
    this.arrangeTool = iconTool('mount-derived-arrange', (b) => this.openArrange(b))
    this.viewTool = iconTool('mount-derived-view-btn', (b) => this.openViews(b))
    this.toolsEl.append(this.filterTool, this.arrangeTool, this.viewTool)
    this.derivedHeadEl.append(this.toolsEl)
    this.hits = new ContentHits(this.bodyEl)

    this.block = new EditableBlock({
      host: this.editorEl,
      store: deps.store,
      write: deps.write,
      // 重查比窗口贵一档（要跑查询），防抖放长一点；焦点/按下/组合期的冻结在组件里
      debounceMs: 200,
      // 冻结范围＝整片挂载区：焦点落在 tab 按钮上时，重排 tab 条同样会把正被按的那颗换掉
      area: this.root,
      // 与当前栏无关的变化不重画：别处敲字不该重排 tab 条与这一栏（判据见 `loadsFor`）。
      // 拿不到 ids（结构欠账/整库通知）才整片重画——栏的出现条件读维度存在性，欠账可能动它。
      // ⚠️ 跳过整片重排 ≠ 抬头也可以不刷：计数读的是全库现算，成员的变化不必来自宿主
      // （任何块的一枚新引用都算）——只刷计数那一格，不动表格实例（滚动/列宽都在）。
      load: (_ed, ids) => {
        // 挂着的时候只记账：回到这一屏时一次重排，不跟隐藏期间每一条 store 通知走
        if (this.parked) {
          this.dirty = true
          return
        }
        if (ids && ids.length > 0 && !this.loadsFor(ids)) {
          this.refreshDerivedHead()
          return
        }
        this.render()
      },
      ...(this.deps.selectable === false
        ? {}
        : {
            rowSelection: {
              has: (id) => this.selection.has(id),
            },
          }),
      // 挂载区的一行是查询/派生结果：根是派生的，只能往下编辑，不能当兄弟序搬
      structuralScope: 'roots',
      wire: (editor, change) => deps.wire(editor, change),
      onChange: (kind) => this.handleEditorChange(kind),
      onFocus: (editor) => deps.onFocus(editor),
      // 面包屑：普通点＝就地展开；展开根行首的「收起上下文」＝逐层退回
      onExpandContext: (ancestorId, rowId) => this.expand(ancestorId, rowId),
      onContextBack: (rootId) => this.collapse(rootId),
      // 分段大纲的组头翻折叠（扣行重装走 render）；此刻装着哪一栏由 groupEntryId 记
      onGroupToggle: (key, all) => {
        const set = this.groupCollapsed.get(this.groupEntryId) ?? new Set<string>()
        toggleGroups(set, this.groupKeys, key, all)
        this.groupCollapsed.set(this.groupEntryId, set)
        this.render()
      },
    })

    this.bodyEl.append(this.emptyEl, this.block.root, this.viewEl)
    // tab 条 = 横滚槽 + 派生抬头簇；簇不进 body（栏多时只滚槽，簇恒在右侧同一行）
    this.tabsEl.append(this.tabScrollEl, this.derivedHeadEl)

    this.hitObserver = new MutationObserver(() => this.scheduleHitPaint())
    this.hitObserver.observe(this.editorEl, { subtree: true, childList: true, characterData: true })
    this.editorEl.addEventListener('click', this.onHitClick)
    this.editorEl.addEventListener('mousemove', this.onHitHover)
    this.editorEl.addEventListener('mouseleave', this.onHitLeave)
    this.editorEl.addEventListener('mousedown', this.onHitDown)
    // 捕获阶段听滚动：正文的滚动发生在祖先容器上，冒泡不会经过这一台编辑器
    window.addEventListener('scroll', this.onHitScroll, true)
    window.addEventListener('scroll', this.onDerivedScroll, true)
    this.condEl = document.createElement('div')
    this.condEl.className = 'queryview-tree'
    this.condEl.hidden = true
    this.root.append(this.summaryEl, this.tabsEl, this.condEl, this.bodyEl, this.pickBar.root)
    this.offOverlayTip = onOverlayRootOpen(() => this.hideTip())

    this.render()
  }

  /** 编辑器实例（折叠／空栏时可能还没有）。装配层用它判「活动编辑器」 */
  get blockEditor(): BlockEditor | null {
    return this.block.ed
  }

  /**
   * 这批变化**碰得到当前激活栏吗**。三条分界面：
   *
   * · **视图形态**（local 栏 / 派生栏的列表表格）：条目配置读宿主的 `_mounts`/维度，
   *   宿主块变了才整片重排；否则交给视图宿主自己的 store 订阅按 id 修补。
   * · **大纲形态**：变更块不在屏幕的行树里就不动；在 ⇒ 只换那几行（`renderBlock`）。
   *   成员增减（引用/标签边）不在这批 ids 里能表达——那条走 `kickDerived` 的
   *   `derivedIdsOf` 对比重画，不靠这里。
   * · **空态 / 折叠摘要**：与正文行同一条判据，无关不重画。
   */
  private loadsFor(ids: readonly string[]): boolean {
    const host = this.deps.host()
    if (!host) return false
    const entry = this.entries.find((e) => e.id === this.active)
    if (!entry) return true
    if (this.viewEl.hidden === false) {
      // 视图形态：宿主块自己的属性/正文变化影响条目与配置 ⇒ 重排；行内容交给视图宿主
      return ids.includes(host.id)
    }
    if (this.emptyEl.hidden === false) {
      // 空态不跳：成员的出现常常是**别的块**的内容/属性变化（第一个反链＝源块写了一枚
      // 引用 run，ids 里是源块不是宿主），这里没有任何便宜的判据能排除它——而空态
      // 本身只有一句话，整片重画是所有分支里最便宜的一条。
      return true
    }
    const ed = this.block.ed
    if (!ed) return true
    const onScreen = new Set(flatten(ed.doc).map((b) => b.id))
    return ids.some((id) => onScreen.has(id))
  }

  /** 跳过整片重排时刷新派生抬头：计数与类型分布读全库现算，与表格实例分开保鲜 */
  private refreshDerivedHead(): void {
    const host = this.deps.host()
    if (!host) return
    const entry = this.entries.find((e) => e.id === this.active)
    if (!entry || entry.kind !== 'derived') return
    const kind = this.kindOf(host, entry.source)
    const win = this.derivedWindow
    const snap = win?.snapshot() ?? null
    if (win && snap && snap.loadedOnce && !snap.loading && snap.revision !== this.storeRevision()) {
      void win.refresh(this.derivedRefreshAnchor())
      return
    }
    const count = snap?.count ?? { kind: 'pending' as const }
    if (count.kind === 'pending' && snap?.loadedOnce) {
      const win = this.derivedWindow
      void win?.fetchCount().then((next) => {
        if (next.kind === 'exact' && this.derivedWindow === win && !this.parked) this.render()
      })
    }
    this.renderDerivedHead(host, entry, kind, count)
    this.paintSelection()
  }

  /**
   * 派生大纲的选择投影：批量条与选中底色。
   *
   * 表格/卡片那半边已经归 `ViewHost`（它自己有同一条）；这里只服务**大纲**
   * ——与查询视图大纲同一套样式与菜单，成员/引用/提及都能批量（预览面除外，见 `selectable`）。
   */
  private paintSelection(): void {
    const on = this.canPickOutline() && this.selection.picking
    this.editorEl.dataset.picking = on ? '1' : ''
    this.pickBar.paint(on)
    this.block.ed?.paintRowSelection()
  }

  /** 进入批量选择：大纲归这里，表格／卡片归那一台视图宿主 */
  private beginPick(): void {
    if (!this.canPickOutline()) {
      this.tabViews.get(this.active)?.beginPick()
      return
    }
    this.selection.begin()
    this.pickBar.focus()
  }

  private canPickOutline(): boolean {
    /**
     * 「能不能逐条选」当场从镜头现算，不读缓存字段：切镜头途中旧结论会残留一拍，
     * 点日历格子就变成了选它。判据与 `loadDerived`
     * 同一份现算（viewOf===null 且 kind==='outline' 即派生大纲编辑器）——
     * 表格/卡片的批量归 ViewHost 自己，日历/导图没有逐条选择入口，批量面不该出现。
     */
    const hostNow = this.deps.host()
    const entryNow = hostNow ? this.entries.find((e) => e.id === this.active) : undefined
    return (
      !!hostNow &&
      !!entryNow &&
      entryNow.kind === 'derived' &&
      this.viewOf(entryNow) === null &&
      this.kindOf(hostNow, entryNow.source) === 'outline' &&
      this.deps.selectable !== false &&
      this.derivedRecordOrder.length > 0
    )
  }

  /** 编辑器里的折叠变化先对账：首行进会话记忆，第二层起交正文；其他变化照旧上报 */
  private handleEditorChange(kind: string): void {
    if (kind === 'view' || kind === 'struct') this.reportMountFolds()
    this.deps.onChange(kind)
  }

  /** 这一台面板在本次运行里的位置（中心段根 / 侧槽 tab+块 / 预览目标） */
  private foldLocation(): string {
    return this.deps.foldScope?.() ?? `host:${this.hostId}`
  }

  private firstLineKey(column: string, blockId: string): string {
    return firstLineFoldKey(this.deps.repoId?.() ?? '', this.foldLocation(), column, blockId)
  }

  private rememberedFirstLine(column: string, blockId: string): boolean | undefined {
    return firstLineFoldMemory.get(this.firstLineKey(column, blockId))
  }

  private rememberFirstLine(column: string, blockId: string, folded: boolean): void {
    firstLineFoldMemory.set(this.firstLineKey(column, blockId), folded)
  }

  /** 正文改了折叠：首行不动，第二层起落进挂载区编辑器并重画 */
  private applyMainFoldDelta(delta: FoldDelta): void {
    const active = this.firstLineFold
    if (!active) return
    if (this.parked) {
      this.dirty = true
      return
    }
    const ed = this.block.ed
    if (!ed) return
    const shared = splitFoldDeltaByFirstLine(delta, active.rootIds).shared
    if (!hasFoldDelta(shared)) return
    if (ed.applyExternalFoldDelta(shared)) this.mountFoldSnap = foldSnapshotOf(ed.doc)
  }

  /** 挂载区编辑器自己翻了折叠：首行只记本次运行的会话；第二层起把差量交给正文 */
  private reportMountFolds(): void {
    const ed = this.block.ed
    const active = this.firstLineFold
    if (!ed || !active) return
    const next = foldSnapshotOf(ed.doc)
    const delta = diffFoldSnapshots(this.mountFoldSnap, next)
    this.mountFoldSnap = next
    if (!hasFoldDelta(delta)) return
    const { firstLine, shared } = splitFoldDeltaByFirstLine(delta, active.rootIds)
    for (const [id, folded] of Object.entries(firstLine)) this.rememberFirstLine(active.source, id, folded)
    if (hasFoldDelta(shared)) this.deps.folds?.commit(shared)
  }

  /** 摘掉实例（装配层在段根换人时调）：退订 store、卸事件，别让游离容器继续被重画 */
  dispose(): void {
    this.offFolds?.()
    // 这一台拆了，镜头浮层不能还挂着一份旧面板
    if (this.lensHost?.isConnected) this.deps.closePopover?.()
    this.lensHost = null
    this.disposeDerivedWindow()
    // 钉过的文档尾加高也是这一台的：退回设计档，别让游离的加高留在页尾
    this.clearTailHold()
    this.hitObserver.disconnect()
    this.editorEl.removeEventListener('click', this.onHitClick)
    this.editorEl.removeEventListener('mousemove', this.onHitHover)
    this.editorEl.removeEventListener('mouseleave', this.onHitLeave)
    this.editorEl.removeEventListener('mousedown', this.onHitDown)
    window.removeEventListener('scroll', this.onHitScroll, true)
    window.removeEventListener('scroll', this.onDerivedScroll, true)
    this.offOverlayTip()
    this.closePop()
    this.offRowPick()
    this.hits.dispose()
    this.hideTip()
    if (this.hoverFrame) cancelAnimationFrame(this.hoverFrame)
    this.block.ed?.setMentionHits(null)
    if (this.hitFrame) cancelAnimationFrame(this.hitFrame)
    if (this.hitKey) {
      clearHits(this.hitKey)
      releaseHighlightKey(this.hitKey)
      this.hitKey = null
    }
    this.detachView()
    for (const v of this.tabViews.values()) v.dispose()
    this.tabViews.clear()
    this.derivedViewKeys.clear()
    this.block.dispose()
    this.deps.onDispose?.()
  }

  /**
   * 折叠摘要那一行。单独成方法是因为换排列（column ↔ 瀑布流）只改这一行的口径，
   * 不该重建 tab 条与 body、也不该把焦点从用户正按着的按钮上抽走。
   */
  private paintSummary(host: Block): void {
    const first = this.entries[0]
    // 同一实例换排列会走另一支：先清掉上一支留下的痕迹
    this.summaryEl.removeAttribute('aria-label')
    delete this.summaryEl.dataset.tip
    this.summaryEl.classList.remove('prop-pending')
    this.summaryEl.classList.remove('pending-delay')
    this.summaryEl.removeAttribute('aria-busy')
    const derived = this.entries.filter((e): e is Extract<MountEntry, { kind: 'derived' }> => e.kind === 'derived')
    const plain = this.deps.plainSummary?.() === true
    const sources = plain ? derived.map((e) => e.source) : first?.kind === 'derived' ? [first.source] : []
    if (sources.length === 0) {
      this.summaryEl.textContent = t('ui.mount.expand')
      return
    }
    this.ensureSummary(host, sources)
    const state = this.summaryState
    const pending = state === null || state.pending
    if (plain) {
      if (pending) {
        if (!this.everOpened) {
          this.root.hidden = true
          return
        }
        this.root.hidden = false
        this.summaryEl.classList.add('prop-pending')
        this.summaryEl.classList.add('pending-delay')
        this.summaryEl.setAttribute('aria-busy', 'true')
        this.summaryEl.textContent = `${t(BUILTIN_LABEL[derived[0]!.source])} —`
        return
      }
      if (state.source === null) {
        if (!this.everOpened) {
          this.root.hidden = true
          return
        }
        this.root.hidden = false
        this.summaryEl.textContent = `${t(BUILTIN_LABEL[derived[0]!.source])} ${t('ui.mount.count', { count: 0 })}`
        return
      }
      this.root.hidden = false
      this.summaryEl.textContent = `${t(BUILTIN_LABEL[state.source])} ${t('ui.mount.count', { count: state.count })}`
      return
    }
    if (first?.kind === 'derived') {
      this.summaryEl.classList.toggle('prop-pending', pending)
      this.summaryEl.classList.toggle('pending-delay', pending)
      if (pending) this.summaryEl.setAttribute('aria-busy', 'true')
      this.summaryEl.textContent = pending
        ? `${t(BUILTIN_LABEL[first.source])} —`
        : `${t(BUILTIN_LABEL[first.source])} ${t('ui.mount.count', { count: state?.source ? state.count : 0 })}`
    } else {
      this.summaryEl.textContent = t('ui.mount.expand')
    }
  }

  /** 换排列之后只重算折叠摘要那一行（装配层在 applyLayout 后调） */
  refreshSummary(): void {
    const host = this.deps.host()
    if (!host || this.open || this.parked) return
    this.paintSummary(host)
  }

  /**
   * **栏集合可能变了**（加/摘/改名/换视图/设备状态里的日记栏）：变了才重排。
   *
   * 为什么不直接 `render()`：那是整条 tab 条重建，会把焦点从用户正按的那颗按钮上
   * 抽走（而这几件事多半正是点击触发的）。判据是**这一组条目本身**的串 ——
   * 它比「上一次是谁在读」更接近事实：内容没变就不该动 DOM。
   */
  refreshEntries(): void {
    const host = this.deps.host()
    if (!host) return
    const next = this.entriesFor(host)
    const sig = JSON.stringify(next)
    if (sig === this.entrySig) return
    this.entrySig = sig
    if (this.parked) {
      this.dirty = true
      return
    }
    this.render()
  }

  /** 这一台现在是不是被会话缓存摘下来的（DOM 不在屏幕上，状态还在） */
  isParked(): boolean {
    return this.parked
  }

  /** 休眠期间外部改了配置（看法／分组等）：回来时重排一次 */
  markDirty(): void {
    if (this.parked) this.dirty = true
  }

  /**
   * **摘下这一屏，但不要销毁**：DOM 从文档里摘掉、事件暂停、store 通知只记 dirty。
   * 编辑器实例、撤销栈、各栏视图宿主、展开栈全部原样留着。
   */
  park(): void {
    if (this.parked) return
    this.parked = true
    this.dirty = false
    if (this.lensHost?.isConnected) this.deps.closePopover?.()
    this.lensHost = null
    this.closePop()
    this.hideTip()
  }

  /**
   * 挂回文档之后调用：干净的就一个字节都不动；休眠期间有过变化才重排一次。
   *
   * 重排只读内存里的 store 与已装载的工作集——`kickedDerived` 还在，
   * 不会因为「重新画一遍」再问一次 SQL 候选。
   */
  resume(): void {
    if (!this.parked) return
    this.parked = false
    if (!this.dirty) return
    this.dirty = false
    this.render()
  }

  /** 这一面此刻是不是无折叠档（动态求值：进出聚焦整天时同一台实例跟着翻） */
  private foldlessNow(): boolean {
    return this.deps.foldless?.() ?? false
  }

  /** 展开/收起（视图状态，不进库）。无折叠档拒绝收起：header 恒在，没有可关的面 */
  setOpen(open: boolean): void {
    if (open) this.everOpened = true
    if (!open && this.foldlessNow()) return
    if (this.open === open) return
    this.open = open
    this.render()
  }

  /**
   * 从装配层点名激活某一栏（新建栏之后跳过去看它）。
   * 栏不在这份条目里就什么都不做 —— 那是「这一栏已经不在了」，不是静默失败。
   */
  activateTab(tabId: string, focusHint?: string): void {
    if (!this.entries.some((e) => e.id === tabId)) return
    this.activate(tabId, focusHint)
  }

  /** 这一段的宿主（`MountHost` 是「这一栏写哪」的唯一判别器） */
  private mountHost(): MountHost {
    const host = this.deps.host()
    if (!host) return { kind: 'block', blockId: '' }
    return isJournal(host) ? { kind: 'journal' } : { kind: 'block', blockId: host.id }
  }

  /**
   * 这一屏该有哪些栏：内置（按宿主类型＋设备顺序）在前，存下来的用户栏在后。
   *
   * 两处读者（`render` 与重排比较）必须同一份判据，否则 `entrySig` 会和实际画的
   * 不是同一份东西——「顺序变了但签名没变」会静默不重画。
   */
  private entriesFor(host: Block): MountEntry[] {
    return mountEntriesOf(host, { journalMounts: this.deps.journalMounts() })
  }

  render(focusHint?: string): void {
    if (this.parked) {
      this.dirty = true
      return
    }
    const host = this.deps.host()
    if (!host) {
      this.root.hidden = true
      return
    }
    // 段落换人：上一段的展开栈与各栏的视图宿主都没有意义
    if (this.hostId !== host.id) {
      this.hostId = host.id
      this.tabsSig = ''
      this.expandedByTab.clear()
      this.covers = new Map()
      this.refKind = 'all'
      this.sessionLenses.clear()
      this.disposeDerivedWindow()
      // 折叠播种也跟着宿主走：中心段尾一台实例只服务一个宿主，感知不到这条；
      // 右槽卡一台实例跟着导航换宿主，播种标记不清就会让第二位宿主永远摊开
      this.foldSeeded.clear()
      this.firstLineFold = null
      // 「展开过」也跟着宿主走：换人后按当前开合重记，别把上一个宿主的展开带进来
      this.everOpened = this.open
      this.viewScroll.clear()
      this.viewTabId = ''
      for (const v of this.tabViews.values()) v.dispose()
      this.tabViews.clear()
      for (const h of this.localHeadOf.values()) h.remove()
      this.localHeadOf.clear()
      this.derivedViewKeys.clear()
      this.condOpen.clear()
      this.dropConditions()
      this.groupCollapsed.clear()
      this.groupKeys = []
    }
    this.root.hidden = false
    this.entries = this.entriesFor(host)
    this.entrySig = JSON.stringify(this.entries)
    // 栏被摘掉：它的滚动位也一起退（同 id 回来时不该继承旧位置）
    if (this.viewScroll.size > 0) {
      const alive = new Set(this.entries.map((e) => e.id))
      for (const id of this.viewScroll.keys()) if (!alive.has(id)) this.viewScroll.delete(id)
    }
    // 栏被摘掉：它的视图宿主一起退（订阅还挂着的话，游离容器会被白重画）
    if (this.tabViews.size > 0) {
      const alive = new Set(this.entries.map((e) => e.id))
      for (const [id, v] of this.tabViews) {
        if (alive.has(id)) continue
        v.dispose()
        this.tabViews.delete(id)
        this.localHeadOf.get(id)?.remove()
        this.localHeadOf.delete(id)
        this.derivedViewKeys.delete(id)
      }
    }

    // 栏可能被摘掉：激活项不在了就回落到第一栏，而不是留一个空 body
    if (!this.entries.some((e) => e.id === this.active)) this.active = this.entries[0]?.id ?? ''
    if (this.pop?.key !== this.popKey()) this.closePop()
    const activeAt = this.entries.findIndex((e) => e.id === this.active)

    // 无折叠档不允许停在收起态：实例在流里建折叠、进聚焦后档位翻转时，当场展开（不靠外部 setOpen 先到）
    if (!this.open && this.foldlessNow()) {
      this.open = true
      this.everOpened = true
    }
    this.root.dataset.open = this.open ? '1' : '0'
    // 折叠且整块派生全空时 paintSummary 会把整条壳藏掉；展开/重画时先复位
    this.root.hidden = false
    this.summaryEl.hidden = this.open
    this.tabsEl.hidden = !this.open
    this.bodyEl.hidden = !this.open

    if (!this.open) {
      this.condEl.hidden = true
      this.hits.set([])
      this.paintSummary(host)
      return
    }

    this.renderTabs(host, activeAt)
    if (activeAt < 0) {
      this.hideBodyEmpty()
      return
    }
    this.load(host, this.entries[activeAt]!, focusHint)
    this.repaintPanels()
  }

  /* ------------------------------------------------------------ tab 条 */

  private renderTabs(host: Block, activeAt: number): void {
    // 构成签名没变就整条不动：一次配置写入会沿两条路各叫一次 render()，
    // 第二遍把整条页签摘掉重建就是肉眼的闪（焦点还会被抽走）
    const sig = [
      String(activeAt),
      this.entries.map((e) => `${e.id}:${e.kind}:${this.labelOf(e)}`).join('|'),
      this.deps.onAddTab && canEditMounts(host) ? '+' : '',
      this.deps.onRemoveTab ? 'x' : '',
      this.deps.onMoveTab && canEditMounts(host) ? 'd' : '',
      // 无折叠档翻转（进出聚焦整天）时收起钮要跟着增减，签名必须带上
      this.foldlessNow() ? 'f' : '',
    ].join('/')
    if (sig === this.tabsSig && this.tabScrollEl.childElementCount > 0) return
    this.tabsSig = sig
    // 只清横滚槽：派生抬头簇与收起钮是 tabsEl 的常驻子件（renderDerivedHead 自己管簇内容）
    this.tabScrollEl.textContent = ''
    const hostRef = this.mountHost()
    this.entries.forEach((entry, i) => {
      const wrap = document.createElement('div')
      wrap.className = 'mount-tabwrap'
      wrap.dataset.tab = entry.id
      wrap.dataset.kind = entry.kind

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'mount-tab'
      btn.setAttribute('role', 'tab')
      btn.dataset.tab = entry.id
      btn.textContent = this.labelOf(entry)
      if (entry.kind === 'derived') btn.dataset.tip = t(DERIVED_WHY[entry.source])
      btn.addEventListener('click', () => this.activate(entry.id))
      /**
       * 改名只有 local 栏有：双击就地弹输入框（与浏览器标签页、其它编辑器同一套手势）。
       * `title` 是给「不知道能双击」的人的唯一提示 —— 不另立一颗铅笔图标：
       * 那一栏的 chrome 已经有两件（名字、×），再加一件会把 4 个字的宽度吃掉。
       */
      if (entry.kind === 'local' && this.deps.onRenameTab) {
        btn.dataset.tip = t('ui.mount.renameHint')
        btn.addEventListener('dblclick', (e) => {
          e.preventDefault()
          this.deps.onRenameTab?.(hostRef, entry.id, btn.getBoundingClientRect())
        })
      }
      /**
       * **拖拽换序**：整条 tab 条一条顺序，所以派生栏与用户栏互为落点（可以互相越位）。
       * 写哪一格由命令层按宿主判；这一层只报「谁挪到了谁旁边」。
       * 过去的日记天不给拖：那一格是共享配置，改了会影响今天。
       */
      const canDrag = Boolean(this.deps.onMoveTab) && canEditMounts(host)
      if (canDrag) {
        btn.draggable = true
        btn.addEventListener('dragstart', (e) => {
          setDragTab(e.dataTransfer, entry.id)
          wrap.dataset.dragging = '1'
        })
        btn.addEventListener('dragend', () => {
          delete wrap.dataset.dragging
        })
        const placeOf = (e: DragEvent): 'before' | 'after' => {
          const r = wrap.getBoundingClientRect()
          return e.clientX < r.left + r.width / 2 ? 'before' : 'after'
        }
        bindDropTarget(wrap, {
          kind: 'tab',
          effect: 'move',
          targetId: () => entry.id,
          // 拖到自己那格没有意义（模型层也会拒），这里连高亮都不亮。
          accept: (id) => id !== entry.id,
          hint: () => t('ui.dnd.moveTab'),
          mark: (_id, e) => {
            wrap.dataset[placeOf(e) === 'before' ? 'dropBefore' : 'dropAfter'] = '1'
          },
          unmark: () => {
            delete wrap.dataset.dropBefore
            delete wrap.dataset.dropAfter
          },
          onDrop: (id, _target, e) => {
            if (id === entry.id) return
            this.deps.onMoveTab?.(hostRef, id, entry.id, placeOf(e))
          },
        })
      }
      wrap.appendChild(btn)

      // 内置派生栏不可摘：它们不落盘，摘了也没有「摘掉」的落点；local 才有 ×
      if (entry.kind === 'local' && this.deps.onRemoveTab) {
        const x = document.createElement('button')
        x.type = 'button'
        x.className = 'mount-x'
        x.textContent = '×'
        x.dataset.tip = t('ui.mount.remove')
        x.dataset.tab = entry.id
        x.addEventListener('click', (e) => {
          e.stopPropagation()
          this.deps.onRemoveTab?.(hostRef, entry.id)
          /**
           * 当场重画：焦点在这颗 × 上，而 store 订阅在「焦点在本视图里」时会**跳过**
           * （那是「打字时别把行抽走」的保护）。不补这一次，用户会看到「点了 × 没反应」。
           *
           * ⚠️ 不再整批清展开栈：键是**稳定 id**，摘掉一栏之后其余栏的键一个都不漂。
           */
          this.render()
        })
        wrap.appendChild(x)
      }
      if (i === activeAt) wrap.dataset.active = '1'
      this.tabScrollEl.appendChild(wrap)
    })

    // 「＋」只给能配用户栏的宿主（过去的日记天不给：那一栏没有落点）
    if (this.deps.onAddTab && canEditMounts(host)) {
      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'mount-add'
      add.textContent = '＋'
      add.dataset.tip = t('ui.mount.addLocalHint')
      add.addEventListener('click', () => this.deps.onAddTab?.(host.id))
      this.tabScrollEl.appendChild(add)
    }

    // 收起：只在摘要档（过去天/右槽）出现——无折叠档没有可关的面。折叠态之后只剩一行摘要。
    // 它是 tabsEl 的常驻尾件（排在派生簇之后）；重建 tab 条时先摘掉旧的，避免叠加。
    this.tabsEl.querySelector(':scope > .mount-collapse')?.remove()
    if (!this.foldlessNow()) {
      const collapse = document.createElement('button')
      collapse.type = 'button'
      collapse.className = 'mount-collapse'
      collapse.textContent = t('ui.mount.collapse')
      collapse.dataset.tip = t('ui.mount.collapse')
      collapse.addEventListener('click', () => this.setOpen(false))
      this.tabsEl.appendChild(collapse)
    }

    // 栏多时激活项可能滚出槽外：只调槽自己的 scrollLeft（不走 scrollIntoView，免得拖动整页滚动位）
    const activeWrap = this.tabScrollEl.querySelector<HTMLElement>(':scope > [data-active="1"]')
    if (activeWrap) {
      const c = this.tabScrollEl
      const cr = c.getBoundingClientRect()
      const wr = activeWrap.getBoundingClientRect()
      const left = wr.left - cr.left + c.scrollLeft
      if (left < c.scrollLeft) c.scrollLeft = left
      else if (left + wr.width > c.scrollLeft + cr.width) c.scrollLeft = left + wr.width - cr.width
    }
  }

  /** 一栏的 tab 文案：local 用它自己的 label，derived 由来源字典给 */
  private labelOf(entry: MountEntry): string {
    return entry.kind === 'derived' ? t(BUILTIN_LABEL[entry.source]) : entry.label
  }

  private activate(id: string, focusHint?: string): void {
    if (this.active === id && focusHint === undefined) return
    // 换栏：上一栏的镜头面板没有意义了，关掉再换身体
    if (this.lensHost) {
      this.deps.closePopover?.()
      this.lensHost = null
    }
    this.tabViews.get(this.active)?.endPick()
    this.active = id
    const host = this.deps.host()
    if (host) this.renderTabs(host, this.entries.findIndex((e) => e.id === this.active))
    const entry = this.entries.find((e) => e.id === this.active)
    if (host && entry) {
      // 钉盒只服务真换体：编辑/打字触发的 render 也走 load，但那不是换栏，不碰滚动补偿
      this.holdBodyAgainstCollapse()
      this.load(host, entry, focusHint)
    }
  }

  /* ------------------------------------------------------------ body */

  /**
   * 把这一栏的命中区间画成高亮。
   *
   * key 懒领：没人停在提及栏时不该占一条 `CSS.highlights` 的 key。
   * 没有命中 ⇒ 只摘旧的、不领新的。
   */
  private paintMentionHits(): void {
    if (this.parked) return
    // 重画会让行整体换掉 ⇒ 提示锚着的那一处矩形已经过期，收掉，等指针再停上来
    this.hideTip()
    /**
     * **区间随正文重算，成员不重算**：这一栏里点进命中字就能改（与竞品一致），
     * 改一个字就可能让「这一串名字」不再连续。装载时那份区间钉在旧偏移上，
     * 继续画只会盖住旁边的字（不是「高亮消失」）。所以每次重画都按此刻的正文再找一遍：
     * 改坏 ⇒ 没有区间（高亮消失）、改回来 ⇒ 区间又出现；这一行本身留到离开这片区域再重载。
     */
    if (this.mentionTo && this.mentionWord !== '') {
      this.hitSpans = this.liveMentionSpans()
      this.syncMentionHits(this.block.ed)
    }
    // 这一栏此刻画的不是大纲（列表/表格/空态）：老的行还留在 DOM 里但已经不可见，
    // 在上面画 Range 只会得到几条指向隐藏节点的区间
    if (this.hitSpans.size === 0 || this.editorEl.hidden) {
      if (this.hitKey) clearHits(this.hitKey)
      return
    }
    this.hitKey ??= claimHighlightKey('mention-hit')
    paintHits(this.editorEl, this.hitSpans, this.hitKey)
  }

  /**
   * 按**冻结的成员 ＋ 此刻的正文**重算命中区间。
   *
   * 成员是装载那一刻的派生记录（编辑途中不重查：行被抽走会让正在打字的 DOM 消失，
   * 那正是「编辑时块不见了」）；区间是纯函数、读当前内容，改字/改回来立刻反映。
   */
  private liveMentionSpans(): Map<string, readonly PlainSpan[]> {
    const out = new Map<string, readonly PlainSpan[]>()
    const word = this.mentionWord
    for (const id of this.mentionRecordIds) {
      const b = this.deps.kb.get(id)
      if (!b) continue
      const spots = mentionSpotsOf(b.content, word)
      if (spots.length > 0) out.set(id, spots.map((s) => ({ start: s.start, end: s.end })))
    }
    return out
  }

  /** DOM 变化合并到下一帧：一次重画（整行替换）会连发十几条 mutation，逐条重算纯属浪费 */
  private scheduleHitPaint(): void {
    if (this.parked) return
    if (this.hitFrame) return
    this.hitFrame = requestAnimationFrame(() => {
      this.hitFrame = 0
      this.paintMentionHits()
    })
  }

  /**
   * 把「这一栏的命中」交给编辑器：⌥ 单击与块菜单的 `when` 都读它，
   * 判据只有 `spanAt` 一处。没有命中（别的栏／别的视图）就交回 `null`。
   */
  private syncMentionHits(ed: BlockEditor | null | undefined): void {
    ed?.setMentionHits(
      this.mentionTo && this.hitSpans.size > 0 ? { to: this.mentionTo, spans: this.hitSpans } : null,
    )
  }

  /**
   * **⌥ + 单击命中字 = 转为引用。**
   *
   * 为什么只认 ⌥、而不是「悬停后单击」：点命中字最常见的意思是**把光标放进去编辑**。
   * 这一栏的行就是源块本身，编辑是它最主要的能力（改一个字，高亮随正文消失；
   * 改回来，高亮又出现——派生高亮的语义）。把单击让给「转换」就等于用户点不进去。
   *
   * 为什么是 ⌥：命中永远是**纯文本**（`mentionSpotsOf` 会把含原子的切片剔掉），
   * 而 ⌥ 单击在编辑器里只对原子/引用有意义（「看被指块的属性，而不是默认动作」）——
   * 打在文本上它本来是空的，不会和 ⌘ 新 tab、Shift 进右槽撞。
   * 落点用 `caretRangeFromPoint` 换算回 plain 偏移：高亮只是画层，没有可点的元素。
   */
  private readonly onHitClick = (e: MouseEvent): void => {
    if (!this.mentionTo || !e.altKey) return
    /**
     * **拖选不是点击**：按住 ⌥ 拖过一段文本，释放在同一行时浏览器仍会派发一次 `click`。
     * 那时落点可能正好停在命中字上，于是「选了一段」变成「把一段转成引用」。
     * 拖选结束时选区非空且未折叠，据此把这一枪挡掉（单击落下的光标永远是折叠的）。
     */
    const sel = document.getSelection()
    if (sel && !sel.isCollapsed) return
    const target = e.target instanceof Element ? e.target : null
    const blk = target?.closest<HTMLElement>('.blk')
    const blockId = blk?.dataset?.['blockId']
    if (!blk || !blockId || !this.editorEl.contains(blk)) return
    const tx = rowTxEl(blk)
    if (!tx) return
    const offset = offsetAtPoint(tx, e.clientX, e.clientY)
    // 没命中就**原样放行**：光标照常落下，一个字节都不写
    const span = offset === null ? null : spanAt(this.hitSpans.get(blockId) ?? [], offset)
    if (!span) return
    e.preventDefault()
    e.stopPropagation()
    this.hideTip()
    this.deps.invoke('core.block/convert-mention', {
      blockId,
      to: this.mentionTo,
      start: span.start,
      end: span.end,
    })
  }

  /**
   * **鼠标停在命中字上 ⇒ 浮出「转为引用」按钮。**
   *
   * 提示是一个独立的小按钮，**固定在高亮文本上方**（放不下翻到下方，不跟指针跑）：
   * 点它才转换；点命中字本身只是落光标编辑。从正文挪到提示上的那一小段留了宽限
   * （`scheduleHideTip`），否则 `mouseleave` 会先把提示收掉、按钮点不到。
   * 判定仍然复用 `offsetAtPoint` ＋ `spanAt`，与画高亮是同一份区间。
   */
  private readonly onHitHover = (e: MouseEvent): void => {
    this.hoverPoint = { x: e.clientX, y: e.clientY }
    if (this.hoverFrame) return
    this.hoverFrame = requestAnimationFrame(() => {
      this.hoverFrame = 0
      this.pickHover()
    })
  }

  /** 指针离开整片正文：先留一点宽限，让人能挪上提示按钮；没进去就收 */
  private readonly onHitLeave = (): void => {
    this.hoverPoint = null
    this.scheduleHideTip()
  }

  /** 按下就收掉提示：它锚着的那一处马上就会被光标/选区改变，留着只会说谎 */
  private readonly onHitDown = (): void => {
    this.hideTip()
  }

  private readonly onHitScroll = (): void => {
    if (this.parked) return
    this.hideTip()
  }

  private readonly onDerivedScroll = (): void => {
    if (this.parked || !this.open || this.derivedWindow === null) return
    const host = this.deps.host()
    if (!host) return
    const snap = this.derivedWindow.snapshot()
    if (!snap.loadedOnce || snap.loading || snap.next === null) return
    const viewScroll = this.viewEl.hidden
      ? null
      : this.viewEl.querySelector<HTMLElement>('.tv-scroll, .lt-scroll')
    const scroller = viewScroll ?? scrollParentOf(this.root)
    if (!scroller) return
    if (scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 320) return
    const win = this.derivedWindow
    void win.more().then(() => {
      if (this.derivedWindow !== win || this.parked) return
      this.render()
    })
  }

  private pickHover(): void {
    const p = this.hoverPoint
    if (!p) return
    if (this.hitSpans.size === 0 || !this.mentionTo || this.editorEl.hidden) {
      this.hideTip()
      return
    }
    const el = document.elementFromPoint(p.x, p.y)
    const top = topOverlayRoot()
    if (top && !(el && top.contains(el))) {
      this.scheduleHideTip()
      return
    }
    /**
     * **指针已经压在提示按钮上**：那正是用户要去点的目标，不是「离开了命中」。
     * 提示是 `position: fixed` 挂在 `body` 上的，但指针往上挪的那几步仍可能落在
     * 编辑器盒子里 ⇒ `mousemove` 会跑到这里；不先认它，就会在点中之前把按钮收掉。
     */
    if (el && this.tipEl && (el === this.tipEl || this.tipEl.contains(el))) {
      this.cancelHideTip()
      return
    }
    const blk = el?.closest<HTMLElement>('.blk')
    const blockId = blk?.dataset?.['blockId']
    if (!blk || !blockId || !this.editorEl.contains(blk)) {
      this.scheduleHideTip()
      return
    }
    const tx = rowTxEl(blk)
    if (!tx) {
      this.scheduleHideTip()
      return
    }
    const offset = offsetAtPoint(tx, p.x, p.y)
    const span = offset === null ? null : spanAt(this.hitSpans.get(blockId) ?? [], offset)
    if (!span) {
      this.scheduleHideTip()
      return
    }
    /**
     * `caretRangeFromPoint` 会把行的空白处「贴」到最近的字符上——只靠 clear offset
     * 判定的话，命中字右边那一大片空白都会弹出提示。所以再要求指针真的压在
     * 这一处的某个矩形里（±2px 容差：字的边缘本来就有半像素误差）。
     */
    const rects = rangeAtSpan(tx, span)?.getClientRects() ?? []
    const rect = Array.from(rects).find(
      (r) => p.x >= r.left - 2 && p.x <= r.right + 2 && p.y >= r.top - 2 && p.y <= r.bottom + 2,
    )
    if (!rect) {
      this.scheduleHideTip()
      return
    }
    this.scheduleTip(blockId, span, rect)
  }

  /** 同一处命中：已在显示就只挪位置；换了一处：已显示的直接换，没显示的等停留 */
  private scheduleTip(blockId: string, span: PlainSpan, at: AnchorRect): void {
    this.cancelHideTip()
    const shown = this.tipAt
    if (this.tipEl && shown && shown.blockId === blockId && shown.span.start === span.start && shown.span.end === span.end) {
      this.placeTip(at)
      return
    }
    this.tipWant = { blockId, span, at }
    if (this.tipEl) {
      this.showTip(blockId, span, at)
      return
    }
    if (this.tipShowTimer) return
    this.tipShowTimer = window.setTimeout(() => {
      this.tipShowTimer = 0
      const want = this.tipWant
      if (want) this.showTip(want.blockId, want.span, want.at)
    }, 150)
  }

  private showTip(blockId: string, span: PlainSpan, at: AnchorRect): void {
    this.tipWant = null
    let tip = this.tipEl
    if (!tip) {
      tip = document.createElement('button')
      tip.type = 'button'
      tip.className = 'mention-tip'
      tip.textContent = t('ui.mount.mention.hoverHint')
      // 进入提示就取消「离开正文」那条宽限；离开提示则收掉（回到正文会重新浮出）
      tip.addEventListener('mouseenter', () => this.cancelHideTip())
      tip.addEventListener('mouseleave', () => this.hideTip())
      tip.addEventListener('click', this.onTipClick)
      document.body.appendChild(tip)
      this.tipEl = tip
    }
    this.cancelHideTip()
    this.tipAt = { blockId, span }
    this.placeTip(at)
  }

  /** 点提示＝转它指着的那一处（与命中字本身分开：点字是编辑） */
  private readonly onTipClick = (e: MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const at = this.tipAt
    const to = this.mentionTo
    if (!at || !to) return
    this.hideTip()
    this.deps.invoke('core.block/convert-mention', {
      blockId: at.blockId,
      to,
      start: at.span.start,
      end: at.span.end,
    })
  }

  /** 指针离开正文到「挪上提示」之间的宽限；进入提示或重新命中都会取消 */
  private scheduleHideTip(): void {
    this.cancelHideTip()
    this.tipHideTimer = window.setTimeout(() => {
      this.tipHideTimer = 0
      this.hideTip()
    }, 240)
  }

  private cancelHideTip(): void {
    if (this.tipHideTimer) {
      window.clearTimeout(this.tipHideTimer)
      this.tipHideTimer = 0
    }
  }

  /**
   * 锚在**命中字的矩形**上（不是指针）：提示浮在那一处高亮的上方，不跟着鼠标跑——
   * 跟着跑的目标永远追不上。上方放不下时 `placeNear` 会翻到下方。
   */
  private placeTip(anchor: AnchorRect): void {
    const tip = this.tipEl
    if (!tip) return
    const at = placeNear({
      boxW: tip.offsetWidth,
      boxH: tip.offsetHeight,
      vw: window.innerWidth,
      vh: window.innerHeight,
      anchor,
      side: 'above',
      align: 'left',
      gap: 6,
      pad: 8,
      avoid: systemControlZones(),
    })
    tip.style.left = `${at.left}px`
    tip.style.top = `${at.top}px`
  }

  private hideTip(): void {
    if (this.tipShowTimer) {
      window.clearTimeout(this.tipShowTimer)
      this.tipShowTimer = 0
    }
    this.cancelHideTip()
    this.tipWant = null
    this.tipEl?.remove()
    this.tipEl = null
    this.tipAt = null
  }

  private load(host: Block, entry: MountEntry, focusHint?: string): void {
    // 换栏：上一栏的命中高亮先摘掉，再由这一栏自己决定要不要画
    this.hitSpans = new Map()
    this.mentionTo = null
    this.mentionRecordIds = []
    this.mentionWord = ''
    this.hideTip()
    this.block.ed?.setMentionHits(null)
    this.paintMentionHits()
    const swap = (): void => {
      this.firstLineFold = null
      if (entry.kind === 'derived') {
        this.loadDerived(host, entry, focusHint)
        return
      }
      /**
       * local 栏**整台都归视图宿主**（大纲也不例外）：抬头（条数/条件/切换/刷新）
       * 由宿主统一画在右侧，条件 chip 与条件树处处可改。
       * 过去大纲走挂载区自己的编辑器，「大纲改不了条件」与「切换下拉忽左忽右」
       * 是同一个根因——两台身体各画各的。
       */
      this.derivedHeadEl.hidden = true
      this.condEl.hidden = true
      this.hits.set([])
      this.selection.clear()
      this.selectionKey = ''
      this.derivedRecordOrder = []
      this.derivedRecordIds.clear()
      this.paintSelection()
      this.showView(host, entry)
    }
    /**
     * 换体期间保住滚动位：`keepScrollWhile` 换体前记下、换完写回（换体途中任何几何读取
     * 都会让浏览器按中间态收走 scrollTop）。**变矮的钉盒不在这里**——它只在真换栏时由
     * `activate` 调 `holdBodyAgainstCollapse`；编辑/打字触发的 `render` 也走这里，但那
     * 不是换栏，不该碰滚动补偿。带落点的装载例外：落点行的 reveal 要滚到位，不被写回盖掉。
     */
    if (focusHint === undefined) keepScrollWhile(this.root, swap)
    else swap()
  }

  /**
   * **换体前把滚动位钉住**：补的只是「身体塌到 0 时文档还差多少」这个缺口，不多留。
   *
   * 设当前滚动位 `S`、视口高 `V`、文档高 `H`、身体高 `h`。换体瞬间旧身体摘下、新身体
   * 还没填满，最坏按身体塌到 0 算，文档剩 `H − h`。要继续装得下滚动位，缺口就是
   *
   * ```
   * D = max(0, S + V − (H − h)) + 2
   * ```
   *
   * 两条好性质都从定义来：① `H ≥ S + V` 恒成立 ⇒ `D ≤ h`，钉盒永不超过身体自己那点高，
   * 位置无关（身体在视口上方/下方都不改变 `H − h`）；② 文档本就装得下时 `D = 0`，一分不留。
   * 旧身体模式用 `V − tail − pad − (身体顶 − 视口顶)`，它默认「身体下面只剩尾巴和内距」——
   * 日记流下面还有过去几天，那一截被漏算，于是算出上千 px。缺口式用现量 `H` 天然接住。
   *
   * **钉在哪一格**按面板位置分两档（观感，用户拍过）：段尾钉文档尾缓冲，空白落到页底色；
   * 下面还有内容（日记流过去几天）钉回身体，避开尾巴补页高把下方块滑进视野。
   */
  private holdBodyAgainstCollapse(): void {
    const scroller = scrollParentOf(this.root)
    if (!scroller || scroller.scrollTop <= 0) {
      this.bodyEl.style.minHeight = ''
      this.clearTailHold()
      return
    }
    const sRect = scroller.getBoundingClientRect()
    const sTop = scroller.scrollTop
    const bodyH = this.bodyEl.getBoundingClientRect().height
    const tailCur = this.tailBuffer()
    const editor = this.root.closest<HTMLElement>('#editor')
    // 我是最后一块内容吗：我的底边与滚动内容末尾之间只剩文档尾缓冲
    const mountBottomDoc = this.root.getBoundingClientRect().bottom + sTop
    const isLast = editor !== null && scroller.scrollHeight - tailCur - mountBottomDoc <= 4
    // 身体塌到 0 后，文档要装下当前滚动位还缺多少；+2 抵矩形取整，贴下界不被收敛吃掉
    const deficit = Math.max(0, Math.ceil(sTop + sRect.height - (scroller.scrollHeight - bodyH)) + 2)
    if (isLast) {
      // 尾巴模式：缺口加在现有缓冲上（现缓冲算在 H 里，要先扣再加，别重复计）
      this.bodyEl.style.minHeight = ''
      const tailNeeded = deficit + tailCur
      if (tailNeeded > DOC_TAIL_IDLE) editor!.style.setProperty('--doc-tail-h', `${tailNeeded}px`)
      else editor!.style.removeProperty('--doc-tail-h')
      return
    }
    this.clearTailHold()
    this.bodyEl.style.minHeight = `${deficit}px`
  }

  /**
   * 文档尾的生长缓冲**现高**（center.css 的 `#editor::after`，走 `--doc-tail-h`
   * 变量）：它在面板下面托着一段页高——尾巴模式钉它、身体模式扣掉它。
   */
  private tailBuffer(): number {
    const editor = this.root.closest<HTMLElement>('#editor')
    if (!editor) return 0
    return parseFloat(getComputedStyle(editor, '::after').minHeight) || 0
  }

  /** 尾巴的钉盒退回设计档（200px）：身体模式不占尾巴，换人/回顶不留陈旧加高 */
  private clearTailHold(): void {
    this.root.closest<HTMLElement>('#editor')?.style.removeProperty('--doc-tail-h')
  }

  /** 派生窗口刷新时取当前视口顶部行作锚点；顶部是上下文子行时向上找命中的记录根。 */
  private derivedRefreshAnchor(): string | null {
    const ed = this.block.ed
    const top = ed?.topRowId() ?? null
    if (top !== null && this.derivedRecordIds.has(top)) return top
    if (top !== null && ed) {
      let el: HTMLElement | null = ed.blockEl(top)
      while (el) {
        const id = el.dataset.blockId
        if (id && this.derivedRecordIds.has(id)) return id
        el = el.parentElement
      }
    }
    return this.derivedRecordOrder[0] ?? null
  }

  private loadDerived(host: Block, entry: Extract<MountEntry, { kind: 'derived' }>, focusHint?: string): void {
    const kind = this.kindOf(host, entry.source)
    const view = this.viewOf(entry)
    const key = `${host.id}:${entry.id}:${kind}:${view ? 'view' : 'outline'}`
    if (this.selectionKey !== key) {
      this.selectionKey = key
      this.selection.clear()
    }
    /**
     * **维度不存在**（这一块没有标签 ⇒ 同类；没有可读文本 ⇒ 提及）：tab 常驻，
     * body 不画字——簇里条数 0 已经说了「空」，原因在镜头弹层的条件段（DERIVED_WHY）。
     * 也不建视图宿主：列表/表格在这个维度上同样没有东西可画。
     */
    if (
      entry.source !== 'notes' &&
      derivedSpecOf(host, this.deps.kb.roots(), entry.source) === null
    ) {
      this.disposeDerivedWindow()
      this.derivedRecordOrder = []
      this.derivedRecordIds.clear()
      this.selection.clear()
      this.detachView()
      this.renderDerivedHead(host, entry, kind, { kind: 'exact', value: 0 })
      this.paintSelection()
      this.hideBodyEmpty()
      return
    }
    const win = this.derivedWindowFor(host, entry, kind)
    const snap = win.snapshot()
    if (snap.loadedOnce && !snap.loading && snap.revision !== this.storeRevision()) {
      void win.refresh(this.derivedRefreshAnchor())
      return
    }
    /**
     * 首屏未到 ⇒ 只画待定（条数「—」、body 留白），不把「正在分页」画成真空态。
     * 第一页到后行按页出现；后续页只在滚动接近尾部时追加。
     */
    this.groupKeys = []
    this.groupOrder = null
    if (!snap.loadedOnce || this.derivedPending(host, entry.source)) {
      this.derivedRecordOrder = []
      this.derivedRecordIds.clear()
      this.selection.clear()
      this.detachView()
      this.renderDerivedHead(host, entry, kind, { kind: 'pending' })
      this.paintSelection()
      this.hideBodyEmpty()
      this.block.ed?.loadPage({ roots: [], folded: this.block.ed.doc.folded })
      return
    }
    const { records } = this.displayedDerivedRecords(host, entry.source)
    this.derivedRecordOrder = records.map((r) => r.block.id)
    this.derivedRecordIds = new Set(this.derivedRecordOrder)
    this.selection.prune(this.derivedRecordIds)
    this.renderDerivedHead(host, entry, kind, snap.count)
    if (kind === 'outline') this.ensureDerivedChildren(win, records)
    /**
     * 提及栏的命中区间：**同一份派生记录**里已经算好了（`derived.mentionSpots`），
     * 这里只搬过来，不再按词重搜一遍——画高亮与「之后切成引用」必须认同一处命中。
     */
    if (entry.source === 'mentions') {
      this.hitSpans = mentionSpansOf(records)
      // 命中属于**这一栏的来源块**（页/标签），转引用时目标就是它
      this.mentionTo = host.id
      // 成员与词都冻结在装载这一刻；区间由 paintMentionHits 按当前正文重算
      this.mentionRecordIds = records.map((r) => r.block.id)
      this.mentionWord = displayTextOf(host)
      this.syncMentionHits(this.block.ed)
    }
    if (view) {
      this.showView(host, entry)
      this.paintSelection()
      return
    }
    this.detachView()
    // 大纲只画顶层：计数仍按记录条数（与列表/表格同一个数字）
    const { roots, contexts } = outermostHits(records)
    // 分段大纲（镜头选了「所在页」）：按住处分段装载——组头 chrome ＋ 折叠组扣行
    const by = kind === 'outline' ? this.groupOf(host, entry.source) : ''
    if (by !== '') {
      const prepared = this.prepareGroupedOutline(host, entry, by, { roots, contexts }, records, focusHint)
      this.loadOutline(entry, { roots, contexts }, focusHint, prepared)
      this.paintSelection()
      return
    }
    this.loadOutline(entry, { roots, contexts }, focusHint)
    this.paintSelection()
  }

  /** 分段的折叠组（会话态，按栏记；刷新回全开——密度出口不是结构） */
  private readonly groupCollapsed = new Map<string, Set<string>>()
  /** 此刻装在编辑器里的栏（组头点击路由用；点击落在 chrome 上，事件里没有栏上下文） */
  private groupEntryId = ''
  private groupKeys: readonly string[] = []
  /** 分了组的大纲：看得见的条，从上到下；没分组是 `null` */
  private groupOrder: readonly string[] | null = null

  private prepareGroupedOutline(
    host: Block,
    entry: Extract<MountEntry, { kind: 'derived' }>,
    by: string,
    base: MountRoots,
    records: readonly ViewRecord[],
    focusHint?: string,
  ): { plan: ContextPlan; heads: GroupHead[] } {
    const pick = this.deps.conditionDeps?.(host)
    const kind = queryFieldsOf(this.deps.kb.roots()).find((f) => f.id === by)?.kind
    const groups = outlineGroupsOf(base, by, {
      records,
      // 标签页里人人都带这一页自己的标签：先看别的标签，剩下的才归到它
      last: host.id,
      icon: groupIcon(by, kind),
      pageLabel: (page) => this.pageGroupLabel(page),
      choices: (id) => pick?.choices?.(id) ?? [],
      cardinalityOf: (id) => this.cardinalityOf(id),
      valueLabel: (id, raw) => (kind === 'ref' && typeof raw === 'string' && id === by ? pick?.refLabel(raw) : undefined),
    })
    this.groupKeys = groups.map((g) => g.key)
    this.groupOrder = groupedOrder(groups, records, this.groupCollapsed.get(entry.id))
    return groupedPlan(groups, this.groupCollapsed.get(entry.id) ?? new Set(), (g) =>
      expandContexts(g, this.expandedFor(entry.id), (id) => this.deps.kb.pathOf(id), focusHint),
    )
  }

  /** 组头名：日记天用日期，页用显示名，无页归属的组给一句实话 */
  private pageGroupLabel(page: Block | undefined): string {
    if (!page) return t('ui.query.group.topLevel')
    if (isJournal(page)) return journalDateLabel(journalDate(page))
    return blockLabel(page, (id) => this.deps.kb.get(id))
  }

  /** 只为本页已装载的行补一层子级；子级不是行，不为它扩大结果集。 */
  private ensureDerivedChildren(win: DerivedRowWindow, records: readonly ViewRecord[]): void {
    const need = records
      .map((r) => r.block.id)
      .filter((id) => !this.derivedChildrenRequested.has(id))
    if (need.length === 0) return
    for (const id of need) this.derivedChildrenRequested.add(id)
    void win.children(need).then((changed) => {
      if (!changed || this.derivedWindow !== win || this.parked || this.hostId === '') return
      this.render()
    })
  }

  /**
   * 派生栏此刻显示的记录：快速筛选先落，类型过滤再落（仅引用的大纲看法）。
   * 装载与一键折/展同源——批量动作动的是「此刻看得见的那些根」，不能另算一批。
   */
  private displayedDerivedRecords(
    host: Block,
    _source: DerivedSource,
  ): { filtered: ViewRecord[]; records: ViewRecord[] } {
    const snap = this.derivedSnapshot(host)
    const records = [...(snap?.rows ?? [])]
    // 流已经按 lens / refKind 过滤并在同一 predicate 上计数；这里不再另算一份。
    return { filtered: records, records }
  }

  /** 改指向是否被筛选收窄（按钮文案与抬头重绘键读这一格；装载未穷尽时集不全，不算收窄） */
  private retargetScopeActive(host: Block, source: DerivedSource, kind: DerivedViewKind): boolean {
    return (
      this.filterActive(host, source) ||
      (source === 'refs' && kind === 'outline' && this.refKind !== 'all')
    )
  }

  /**
   * 改指向此刻的范围：镜头条件（筛出的源块）∩ kind chip（边种类），与「看得见的记录」同一批。
   * 点击时现算（筛选可能刚变过），口径与一键折/展同一条；两轴都不在返回 undefined = 全量。
   */
  private retargetScopeOf(
    host: Block,
    source: DerivedSource,
    kind: DerivedViewKind,
  ): RetargetScope | undefined {
    if (!this.retargetScopeActive(host, source, kind)) return undefined
    const byFilter = this.filterActive(host, source)
    const refKind = this.refKind
    const byKind = source === 'refs' && kind === 'outline' && refKind !== 'all'
    return {
      ...(byFilter ? { filter: this.lensOf(host, source).filter } : {}),
      ...(byKind ? { refKind } : {}),
    }
  }

  /** 整批折叠：分了组先折组，没分组折每条的下级；`null` ＝ 没有可折的 */
  private foldAll(host: Block, entry: Extract<MountEntry, { kind: 'derived' }>, kind: DerivedViewKind): { open: boolean; run: () => void } | null {
    if (kind !== 'outline') return this.tabViews.get(entry.id)?.foldAll() ?? null
    if (this.groupOf(host, entry.source) !== '' && this.groupKeys.length > 0) {
      const set = this.groupCollapsed.get(entry.id) ?? new Set<string>()
      return {
        open: this.groupKeys.some((k) => !set.has(k)),
        run: () => {
          toggleGroups(set, this.groupKeys, '', true)
          this.groupCollapsed.set(entry.id, set)
          this.render()
        },
      }
    }
    const ed = this.block.ed
    // 引用栏里只有引用的那种行，内容全在下级：折了就只剩一个光链接，所以不动它
    const ids = outermostHits(this.displayedDerivedRecords(host, entry.source).records)
      .roots.filter((b) => hasLiveChildren(b) && (entry.source !== 'refs' || firstLineDefaultFolded(b)))
      .map((b) => b.id)
    if (!ed || ids.length === 0) return null
    const folded: FoldState = ed.doc.folded ?? {}
    const open = ids.some((id) => folded[id] !== true)
    return {
      open,
      run: () => {
        const source = this.firstLineFold?.source
        if (source) for (const id of ids) this.rememberFirstLine(source, id, open)
        else {
          const next: FoldState = { ...folded }
          for (const id of ids) {
            if (open) next[id] = true
            else delete next[id]
          }
          ed.doc.folded = next
        }
        this.render()
      },
    }
  }

  /** 大纲装载（local／派生共用的那一支） */
  private loadOutline(
    entry: MountEntry,
    base: MountRoots,
    focusHint?: string,
    /** 分段大纲的预备计划：给了就跳过基础展开，组头随装载下去 */
    prepared?: { plan: ContextPlan; heads: readonly GroupHead[] },
  ): void {
    const plan = prepared?.plan ?? expandContexts(base, this.expandedFor(entry.id), (id) => this.deps.kb.pathOf(id), focusHint)
    const heads = prepared?.heads
    this.groupEntryId = entry.id
    // 过期的展开 id 当场剪掉：下次再出现同 id 时不该「自己又展开」
    this.expandedByTab.set(entry.id, plan.expanded)
    this.covers = plan.covers
    if (plan.roots.length === 0 && (heads === undefined || heads.length === 0)) {
      // 装载未穷尽时先画待定（呼吸「正在载入…」），不画空态文案——「还没有引用」在装载中
      // 是谎报；穷尽登记后由宣布触发重画，变真空态或真行。
      // 真空不画字（布局说话）：簇里条数 0 已报空，筛选在不在看镜头钮状态点。
      // 待定同样不占位行（占位先撑高、装齐再塌掉即闪烁）：信号只留簇里条数「—」。
      this.hideBodyEmpty()
      this.firstLineFold = null
      // 空结果也保留这份视图的折叠态：它记的是「哪些行收着」，不是「这次有几行」
      this.block.ed?.loadPage({ roots: [], folded: this.block.ed.doc.folded })
      if (this.block.ed) this.mountFoldSnap = foldSnapshotOf(this.block.ed.doc)
      return
    }
    const ed = this.block.ensureEditor()
    this.emptyEl.hidden = true
    this.editorEl.hidden = false
    delete this.editorEl.dataset.empty
    const firstLineSource: 'refs' | 'members' | 'membersRefs' | null =
      entry.kind === 'derived' &&
      (entry.source === 'refs' || entry.source === 'members' || entry.source === 'membersRefs')
        ? entry.source
        : null
    let folded: FoldState | undefined
    let bodyFolded: FoldState | undefined
    if (firstLineSource !== null) {
      /**
       * 成员／反链／关联栏：首行默认折，正文只有一枚块引用（可附块标签）时默认展开
       * （传递型引用在并集栏同样展开）；手动翻过的首行只在本次运行按〔库／位置／栏／块〕记。
       * 第二层起用正文那份折叠表，并在 `reportMountFolds`／`applyMainFoldDelta` 两边同步。
       */
      const rootIds = new Set(plan.roots.map((b) => b.id))
      const main = this.deps.folds?.read() ?? { folded: {}, bodyFolded: {} }
      const merged = mergeOutlineFirstLineFolds(main.folded, plan.roots, (id) =>
        this.rememberedFirstLine(firstLineSource, id),
      )
      folded = unfoldForContext(merged, plan.covers, (id) => this.deps.kb.pathOf(id))
      bodyFolded = withoutFoldIds(main.bodyFolded, rootIds)
      this.firstLineFold = { source: firstLineSource, rootIds }
    } else {
      this.firstLineFold = null
      // 其余派生栏只在首次装载时设默认值，避免重画覆盖手动展开。
      if (entry.kind === 'derived' && !this.foldSeeded.has(entry.id)) {
        this.foldSeeded.add(entry.id)
        const seeded: FoldState = { ...(ed.doc.folded ?? {}) }
        for (const b of plan.roots) {
          if (hasLiveChildren(b)) seeded[b.id] = true
        }
        ed.doc.folded = seeded
      }
      folded = unfoldForContext(foldNewNamedRows(ed.doc, plan.roots), plan.covers, (id) => this.deps.kb.pathOf(id))
    }
    const viewAnchor = ed.topRowId()
    ed.loadPage({
      roots: plan.roots,
      folded,
      ...(bodyFolded !== undefined ? { bodyFolded } : {}),
      contexts: plan.contexts,
      expandedRoots: plan.contextRoots,
      // 备注栏的每一行本来就是这个宿主的备注：行首再写一遍「评论 · 本页」是同义反复
      ...(entry.kind === 'derived' && entry.source === 'notes' ? { noteSource: false } : {}),
      // 行首路径关掉的装载：只关显示——上下文照算，「收起上下文」照画，重开不丢
      ...(entry.kind === 'derived' && !this.showPathsOf(entry) ? { paths: false as const } : {}),
      // 分段大纲的组头：chrome 随装载走；不分组时缺省（undefined）＝没有组头
      ...(heads !== undefined && heads.length > 0 ? { groupHeads: heads } : {}),
    })
    this.mountFoldSnap = foldSnapshotOf(ed.doc)
    // 装载刚换了整片 DOM：立刻画一次（不等观测器那一帧，避免「先无高亮再补上」的闪动）
    this.paintMentionHits()
    // 编辑器第一次建出来才可能设命中（旧的一台已经在 `load` 里清过了）
    this.syncMentionHits(ed)
    if (plan.focusId) ed.reveal(plan.focusId)
    else if (viewAnchor !== null) ed.restoreAnchor(viewAnchor)
  }

  /**
   * 这一栏**现在选的是哪张视图**；`null` ＝ 大纲。
   *
   * `derived` 栏没有配置：它的看法是设备状态（`derivedKind`），缺省大纲。
   * 非大纲的看法仍然走视图宿主的渲染器，只是那一台不画抬头、也没有「＋」。
   */
  private viewOf(entry: MountEntry): ViewConfig | null {
    if (entry.kind === 'derived') {
      const host = this.deps.host()
      if (!host) return null
      const kind = this.kindOf(host, entry.source)
      return kind === 'outline' ? null : { id: `derived:${kind}`, kind }
    }
    const hostRef = this.mountHost()
    const data = this.deps.owners.read({ kind: 'tab', host: hostRef, tabId: entry.id })
    return data ? readViewSet(data).active : null
  }

  /**
   * 派生栏抬头：条数跟在标签名后面，右边三颗图标——筛选、分组排序、换视图。
   * 每条库通知都会来，所以三颗按钮是常驻的，只在读数真变了时换图标。
   */
  private renderDerivedHead(
    host: Block,
    entry: Extract<MountEntry, { kind: 'derived' }>,
    kind: DerivedViewKind,
    count: RowCountState,
  ): void {
    const head = this.derivedHeadEl
    head.hidden = false
    this.headOf = { host, entry, kind }
    if (this.toolsEl.parentElement !== head) head.replaceChildren(this.toolsEl)
    // 预览面恒按默认画：这几颗改的是工作面那一份，预览自己不变，等于点了没反应
    this.toolsEl.hidden = this.deps.defaultView === true
    this.paintTools()
    this.paintConditions(host, entry)
    const pending = count.kind !== 'exact'
    const value = count.kind === 'exact' ? count.value : 0
    const key = `${entry.source}|${pending ? '…' : value}`
    if (this.derivedHeadKey !== key || !this.countPlaced()) {
      this.derivedHeadKey = key
      const num = document.createElement('span')
      num.className = 'mount-derived-count'
      // 总数未定（装载未穷尽）时画待定「—」，不挂半截计数冒充总数
      if (pending) {
        num.textContent = '—'
        num.classList.add('prop-pending', 'pending-delay')
        num.setAttribute('aria-busy', 'true')
      } else {
        num.textContent = String(value)
        num.setAttribute('aria-label', t('ui.mount.count', { count: value }))
      }
      this.placeCount(num)
    }
    this.paintSelection()
  }

  private paintTools(): void {
    const at = this.headOf
    if (!at) return
    const { host, entry, kind } = at
    const filter = this.lensOf(host, entry.source).filter ?? null
    const n = filterNodeActive(filter) ? (quickFilterNodeLeafCount(filter) ?? 1) : 0
    const on = n > 0 || (entry.source === 'refs' && kind === 'outline' && this.refKind !== 'all')
    this.filterTool.hidden = this.deps.conditionDeps === undefined
    paintIconTool(this.filterTool, {
      icon: 'lucide:list-filter',
      tip: n > 0 ? t('ui.view.tool.filterOn', { count: n }) : t('ui.view.tool.filter'),
      on,
    })
    this.filterTool.setAttribute('aria-expanded', this.condOpen.has(entry.id) ? 'true' : 'false')
    const text = arrangeText(kind === 'calendar' ? '' : this.groupOf(host, entry.source), this.lensOf(host, entry.source).sort ?? [], (id) => this.fieldName(id))
    paintIconTool(this.arrangeTool, {
      icon: 'lucide:arrow-down-up',
      tip: text === '' ? t('ui.view.tool.arrange') : t('ui.view.tool.arrangeOn', { text }),
      on: text !== '',
    })
    paintIconTool(this.viewTool, {
      icon: kind === 'outline' ? 'lucide:list' : VIEW_KIND_ICON[kind],
      tip: `${t('ui.view.switchHint')}：${this.derivedKindLabel(kind)}`,
    })
    this.viewTool.setAttribute('aria-haspopup', 'dialog')
    this.arrangeTool.setAttribute('aria-haspopup', 'dialog')
  }

  /**
   * 条数跟在当前标签页的名字后面。只有当前这一栏显示：提及这类来源要扫全库才数得出，
   * 给每一栏都数一遍，打开一页就要扫好几次。
   */
  private placeCount(num: HTMLElement): void {
    this.tabScrollEl.querySelector('.mount-derived-count')?.remove()
    this.tabScrollEl.querySelector(':scope > [data-active="1"] > .mount-tab')?.append(num)
  }

  private countPlaced(): boolean {
    return this.tabScrollEl.querySelector(':scope > [data-active="1"] > .mount-tab > .mount-derived-count') !== null
  }

  /** 条件编辑那一块；收起时什么都不留，只有「筛选」那颗亮着 */
  private paintConditions(host: Block, entry: Extract<MountEntry, { kind: 'derived' }>): void {
    const filter = this.deps.defaultView ? null : (this.lensOf(host, entry.source).filter ?? null)
    this.hits.set(contentMatchesIn(filter))
    const pick = this.deps.defaultView ? undefined : this.deps.conditionDeps?.(host)
    const open = pick !== undefined && this.condOpen.has(entry.id)
    this.condEl.hidden = !open
    if (!open || !pick) return
    const key = `${host.id}:${entry.id}`
    if (this.condUi?.key !== key) {
      this.dropConditions()
      const box = document.createElement('div')
      this.condEl.replaceChildren(box)
      this.condUi = {
        key,
        tree: new QueryTree(box, {
          ...pick,
          live: true,
          showOptions: false,
          spec: () => ({ where: this.lensOf(host, entry.source).filter ?? { any: [] } }),
          fields: () => this.lensFields(host, entry.source),
          openDirMenu: this.deps.openDirMenu,
          suggest: () => {
            const m = this.filterMaterial(host, entry.source)
            return suggestRows(m.records, m.candidates, m.table, m.fields, (id) => pick.choices?.(id) ?? [])
          },
          apply: (spec) => this.setLens(host, entry.source, { filter: filterOfSpec(spec) }),
          ...(this.deps.onMaterializeTab && derivedSpecOf(host, this.deps.kb.roots(), entry.source) !== null
            ? { onSave: (el: HTMLElement) => this.saveAsQuery(host, entry, el) }
            : {}),
        }),
      }
    }
    this.condUi.tree.render()
  }

  /** 换栏、换页：打了一半的字归原来那一栏；正在重画，等这一轮画完再写 */
  private dropConditions(): void {
    const tree = this.condUi?.tree
    this.condUi = null
    if (tree) queueMicrotask(() => tree.flush())
  }

  private toggleConditions(): void {
    const at = this.headOf
    if (!at) return
    const id = at.entry.id
    if (this.condOpen.delete(id)) this.condUi?.tree.flush()
    else this.condOpen.add(id)
    this.paintConditions(at.host, at.entry)
    this.paintTools()
    // 还没有条件：展开就是要加一条，直接能打字
    if (this.condOpen.has(id) && !this.filterActive(at.host, at.entry.source)) this.condUi?.tree.openAdd()
  }

  private fieldName(id: string): string {
    const def = this.deps.kb.get(id)
    return def ? blockLabel(def, (x) => this.deps.kb.get(x)) : (systemQueryFieldLabel(id) ?? t('ui.query.fieldMissing'))
  }

  private lensFields(host: Block, source: DerivedSource): ReturnType<typeof queryFieldsOf> {
    const roots = this.deps.kb.roots()
    return queryFieldsOf(roots, fieldCoverageOfForest(roots, this.displayedDerivedRecords(host, source).filtered))
  }

  private cardinalityOf(id: string): 'one' | 'many' {
    const def = this.deps.kb.get(id)
    return def ? cardinalityOf(def) : 'one'
  }

  /** 筛选候选的材料：**未套镜头**的完整一批，加了条件之后候选不缩水 */
  private filterMaterial(host: Block, source: DerivedSource): {
    records: readonly ViewRecord[]
    fields: ReturnType<typeof queryFieldsOf>
    table: FieldTable
    candidates: QuickFilterCandidates
  } {
    const roots = this.deps.kb.roots()
    const records = derivedRecordsOf(host, this.deps.kb, source)
    const fields = queryFieldsOf(roots, fieldCoverageOfForest(roots, records))
    const table = this.deps.kb.fieldTableOf?.() ?? fieldTableOf(roots)
    const candidates = viewQuickFilterCandidates(records, {
      table,
      fields,
      labelOfId: (id) => {
        const b = this.deps.kb.get(id)
        return b ? blockLabel(b, (x) => this.deps.kb.get(x)) : ''
      },
      namesOfId: (id) => {
        const b = this.deps.kb.get(id)
        return b ? aliasesOf(b) : []
      },
    })
    return { records, fields, table, candidates }
  }

  private saveAsQuery(host: Block, entry: Extract<MountEntry, { kind: 'derived' }>, anchor: HTMLElement): void {
    const at = anchor.getBoundingClientRect()
    this.deps.closePopover?.()
    this.deps.onMaterializeTab?.(host.id, entry.source, at, { openTree: true, lens: this.lensOf(host, entry.source) })
  }

  /** 派生看法的人话名（与镜头弹层、视图菜单同一份字典） */
  private derivedKindLabel(kind: DerivedViewKind): string {
    const labels: Record<DerivedViewKind, MsgId> = {
      outline: 'ui.view.outline',
      table: 'ui.view.kind.table',
      cards: 'ui.view.kind.cards',
      calendar: 'ui.view.kind.calendar',
    }
    return t(labels[kind])
  }

  /** 面板开着时别处改了这一栏的配置：照现状重画 */
  private repaintPanels(): void {
    if (this.pop?.box.isConnected) this.pop.repaint?.()
  }

  private popKey(): string {
    return this.open ? `${this.hostId}|${this.active}` : ''
  }

  /** 换了页、换了栏、收起了：开着的面板说的已经不是眼前这一栏 */
  private closePop(): void {
    if (this.pop?.box.isConnected) this.deps.closePopover?.()
    this.pop = null
  }

  /** 右上角「换视图」：四种看法各一格 */
  private openViews(btn: HTMLElement): void {
    const at = this.headOf
    if (!at) return
    this.deps.openPopover?.(
      (box) => {
        this.pop = { box, key: this.popKey() }
        renderViewGrid(
          box,
          VIEW_CELLS.filter((k) => DERIVED_VIEW_KINDS.includes(k)).map((k) => ({
            id: k,
            label: this.derivedKindLabel(k),
            icon: k === 'outline' ? 'lucide:list' : VIEW_KIND_ICON[k],
            on: k === at.kind,
            run: () => this.deps.setDerivedKind?.(at.host, at.entry.source, k),
          })),
          [],
          () => this.deps.closePopover?.(),
        )
      },
      () => btn.getBoundingClientRect(),
      { el: btn },
      this.deps.surface === 'dock' ? 'left' : 'below',
    )
  }

  private arrangeAxes(at: NonNullable<MountArea['headOf']>): Pick<ArrangeModel, 'group' | 'sort'> {
    const { host, entry, kind } = at
    const source = entry.source
    const fields = this.lensFields(host, source)
    return {
      ...(kind === 'calendar'
        ? {}
        : {
            group: groupAxisOf({
              current: this.groupOf(host, source),
              records: this.displayedDerivedRecords(host, source).records,
              fields,
              cardinalityOf: (id) => this.cardinalityOf(id),
              multi: kind === 'outline' ? 'first' : kind === 'cards' ? 'off' : 'each',
              pick: (key) => this.deps.setDerivedGroup?.(host, source, key),
            }),
          }),
      sort: sortAxisOf({
        keys: this.lensOf(host, source).sort ?? [],
        fields,
        write: (next) => this.setLens(host, source, { sort: next.length > 0 ? next : null }),
      }),
    }
  }

  /** 「分组和排序」面板；折叠、多选、改指向这些不常按的动作收在它最下面一行 */
  private openArrange(btn: HTMLElement): void {
    const open = this.headOf
    if (!open) return
    const close = (): void => this.deps.closePopover?.()
    this.deps.openPopover?.(
      (box) => {
        const key = this.popKey()
        const repaint = renderArrange(
          box,
          () => {
            const at = this.headOf ?? open
            const { host, entry, kind } = at
            const fold = this.foldAll(host, entry, kind)
            const canPick = this.canPickOutline() || this.tabViews.get(entry.id)?.canPick() === true
            const retarget = entry.source === 'refs' || entry.source === 'members' ? entry.source : null
            return {
              ...this.arrangeAxes(at),
              actions: [
                ...(fold
                  ? [{
                      id: 'fold',
                      icon: fold.open ? 'lucide:chevrons-down-up' : 'lucide:chevrons-up-down',
                      label: t(fold.open ? 'ui.view.arrange.fold' : 'ui.view.arrange.unfold'),
                      stay: true,
                      run: fold.run,
                    }]
                  : []),
                ...(canPick
                  ? [{ id: 'pick', icon: 'lucide:list-checks', label: t('ui.view.arrange.pick'), hint: t('ui.view.arrange.pickHint'), run: () => this.beginPick() }]
                  : []),
                ...(this.deps.onRetarget && retarget
                  ? [{
                      id: 'retarget',
                      icon: 'lucide:replace',
                      label: t(this.retargetScopeActive(host, entry.source, kind) ? 'ui.mount.retargetScoped' : 'ui.mount.retarget'),
                      run: () => this.deps.onRetarget!(retarget, btn.getBoundingClientRect(), btn, this.retargetScopeOf(host, entry.source, kind)),
                    }]
                  : []),
                { id: 'options', icon: 'lucide:sliders-horizontal', label: t('ui.view.arrange.options'), run: () => this.openDerivedLens(host, entry, btn) },
              ],
            }
          },
          close,
        )
        this.pop = { box, key, repaint }
      },
      () => btn.getBoundingClientRect(),
      { el: btn },
      this.deps.surface === 'dock' ? 'left' : 'below',
    )
  }

  /**
   * 镜头面板的锚点：宽面贴图标；**右槽贴这一栏的左缘**。
   *
   * 右槽只有 320px（窄档 180px），拿图标矩形向左开仍会横跨整栏——面板是会盖住
   * 下面的行的。把锚点推到栏的左缘，面板整体落在主内容一侧，右槽的行保持可见，
   * 调的仍是这一栏（位置贴着栏边界，不贴着屏幕中央）。
   */
  private lensAnchor(): DOMRect | null {
    const lens = this.arrangeTool.getBoundingClientRect()
    if (this.deps.surface !== 'dock') return lens
    const shell = this.root.closest('.dock-card') ?? this.root
    const box = shell.getBoundingClientRect()
    return new DOMRect(box.left, lens.top, 0, lens.height)
  }

  /**
   * 派生栏的镜头面板：**同一台面板、窄宿主外开**。
   *
   * 它不写拥有者配置（派生栏没有 owner）：筛选是会话态、看法/分组是设备态；
   * 「提取为查询」是唯一会物化的动作，因此显式放在弹层里，不占默认单击。
   */
  private openDerivedLens(
    host: Block,
    entry: Extract<MountEntry, { kind: 'derived' }>,
    trigger: HTMLElement,
  ): void {
    if (!this.deps.openPopover) return
    this.deps.openPopover(
      (box) => {
        box.classList.add('lenspop')
        this.lensHost = box
        this.lensDisplayState.editing = false
        this.renderDerivedLens(box, host, entry)
      },
      // 手势会重画抬头、换掉触发按钮：锚点每次现查，矩形快照会指向已不存在的元素
      () => this.lensAnchor(),
      { el: trigger },
      this.deps.surface === 'dock' ? 'left' : 'below',
      () => {
        this.lensHost = null
      },
    )
  }

  /** 派生栏镜头面板的内容重画（配置一律现读；切看法/分组/类型后重调） */
  private renderDerivedLens(
    box: HTMLElement,
    host: Block,
    entry: Extract<MountEntry, { kind: 'derived' }>,
  ): HTMLElement {
    let root = box
    repaintPanel(box, () => {
      root = this.paintDerivedLens(box, host, entry)
    })
    return root
  }

  private paintDerivedLens(
    box: HTMLElement,
    host: Block,
    entry: Extract<MountEntry, { kind: 'derived' }>,
  ): HTMLElement {
    box.replaceChildren()
    const kind = this.kindOf(host, entry.source)
    const { filtered: all } = this.displayedDerivedRecords(host, entry.source)
    const repaint = (): HTMLElement => this.renderDerivedLens(box, host, entry)
    const editable = canEditMounts(host)
    const baseFields = queryFieldsOf(this.deps.kb.roots())
    const { records, fields, candidates } = this.filterMaterial(host, entry.source)
    const groupBy = this.groupOf(host, entry.source)
    // 缺省日期列按库序取，不随候选的覆盖率软排序漂：排序只影响下拉的推荐位，
    // 不该顺手改掉派生日历的默认列。
    const dateBy = baseFields.find((f) => f.kind === 'date')?.id ?? '_date'
    const sourceSpec = derivedSpecOf(host, this.deps.kb.roots(), entry.source) ?? { where: { any: [] } }
    const view = kind === 'outline' ? null : derivedPanelView(kind, this.lensOf(host, entry.source), { dateBy, groupBy })

    const axes = new ViewAxesPanel({
      part: 'view',
      read: () => {
        const lens = this.lensOf(host, entry.source)
        const source: Extract<Source, { kind: 'query' }> = { kind: 'query', spec: sourceSpec }
        const common = {
          filter: lens.filter ?? null,
          ...(lens.displayProps ? { display: lens.displayProps } : {}),
          ...(kind === 'outline'
            ? { pathsHidden: lens.showPaths === false, pathsGrouped: groupBy === PAGE_COLUMN }
            : {}),
        }
        // 大纲没有 view.sort：成员顺序住镜头；命名看法的视图轴位都在 view 上
        return view === null ? { ...common, source, view, memberSort: lens.sort ?? [] } : { ...common, source, view }
      },
      write: {
        filter: (next) => {
          this.setLens(host, entry.source, { filter: next })
        },
        sort: (next) => {
          this.setLens(host, entry.source, { sort: next.length > 0 ? next : null })
        },
        memberSort: (next) => {
          this.setLens(host, entry.source, { sort: next.length > 0 ? next : null })
        },
        group: ({ groupBy: next }) => {
          this.deps.setDerivedGroup?.(host, entry.source, next)
        },
        display: (props) => {
          this.setLens(host, entry.source, { displayProps: props })
        },
        paths: (showPaths) => {
          this.setLens(host, entry.source, { showPaths })
        },
        time: (next) => {
          this.setLens(host, entry.source, { calendar: next })
        },
        cards: (patch) => {
          const base = this.lensOf(host, entry.source).cards ?? {}
          const cards: NonNullable<DerivedLens['cards']> = {
            ...base,
            ...(base.gallery ? { gallery: { ...base.gallery } } : {}),
          }
          if (patch.preset !== undefined) cards.preset = patch.preset
          if (patch.columns !== undefined) {
            if (patch.columns === null) delete cards.columns
            else cards.columns = patch.columns
          }
          const gallery = { ...(cards.gallery ?? {}) }
          if (patch.cover !== undefined) gallery.cover = patch.cover
          if (patch.coverProp !== undefined) {
            if (patch.coverProp === '') delete gallery.coverProp
            else gallery.coverProp = patch.coverProp
          }
          if (patch.coverRatio !== undefined) {
            gallery.coverRatio = patch.coverRatio as NonNullable<typeof gallery.coverRatio>
          }
          if (patch.title !== undefined) {
            if (patch.title) delete gallery.title
            else gallery.title = false
          }
          if (Object.keys(gallery).length > 0) cards.gallery = gallery
          else delete cards.gallery
          this.setLens(host, entry.source, { cards })
        },
      },
      refresh: () => repaint(),
      openDirMenu: this.deps.openDirMenu,
      fields: () => fields,
      records: () => records,
      filterCandidates: () => records,
      candidates: () => candidates,
      atomLabel: (atom) => this.atomLabel(atom),
      atomColor: (atom) => this.atomColor(atom),
      cardinalityOf: (id) => {
        const def = this.deps.kb.propDefs().find((d) => d.id === id)
        return def ? cardinalityOf(def) : 'one'
      },
      displayDefaults: () => derivedDisplayProps(entry.source),
      displayState: this.lensDisplayState,
    })
    axes.root.classList.add('lens-panel')
    box.append(axes.root)
    const root = axes.root
    axes.render()
    if (!editable) {
      const note = document.createElement('p')
      note.className = 'vopt-note'
      note.textContent = t('ui.mount.lensReadonlyDay')
      root.appendChild(note)
    }

    /* 类型：只在引用栏的大纲看法里——表格用「类型」列承担同一件事 */
    if (entry.source === 'refs' && kind === 'outline' && all.length > 0) {
      const body = this.lensSection(root, 'ui.mount.kindTitle')
      const counts = new Map<RefKind, number>()
      for (const r of all) {
        const keys = r.derived?.relKindKeys
        if (!Array.isArray(keys)) continue
        for (const k of keys) {
          if (!isRefKind(k)) continue
          counts.set(k, (counts.get(k) ?? 0) + 1)
        }
      }
      const kinds = document.createElement('div')
      kinds.className = 'mount-derived-kinds'
      const add = (key: 'all' | RefKind, label: string, n: number): void => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'ui-btn mount-derived-kind'
        b.dataset.kind = key
        if (this.refKind === key) b.dataset.active = '1'
        b.textContent = n > 0 ? `${label} ${n}` : label
        b.addEventListener('click', () => {
          if (this.refKind === key) return
          this.refKind = key
          this.render()
          repaint()
        })
        kinds.appendChild(b)
      }
      add('all', t('ui.mount.kind.all'), all.length)
      // 顺序是用户已经熟悉的那一列；cites 排最后（它是较晚加入的第五类）。
      // 标签按 RefKind 穷举：新增 kind 忘给字典键＝编译错。
      const chipLabel: Readonly<Record<RefKind, MsgId>> = {
        inline: 'ui.mount.kind.inline',
        property: 'ui.mount.kind.property',
        tagMention: 'ui.mount.kind.tagMention',
        embed: 'ui.mount.kind.embed',
        cites: 'ui.mount.kind.cites',
      }
      const order: readonly RefKind[] = ['inline', 'property', 'tagMention', 'embed', 'cites']
      for (const k of order) add(k, t(chipLabel[k]), counts.get(k) ?? 0)
      body.appendChild(kinds)
    }
    return root
  }

  /** 面板一节：与查询的 `ViewOptionsPanel` 同一套标题/留白，不另造一套卡片语言 */
  private lensSection(root: HTMLElement, title: MsgId): HTMLElement {
    const box = document.createElement('div')
    box.className = 'vopt-section'
    const head = document.createElement('div')
    head.className = 'vopt-title'
    head.textContent = t(title)
    const body = document.createElement('div')
    body.className = 'vopt-body'
    box.append(head, body)
    root.appendChild(box)
    return body
  }

  /* ---------------------------------------------------------- 快速筛选 */

  /**
   * 这一面看到的看法／分组。预览面恒按默认：它没有切看法、开镜头、分组的入口，
   * 跟随工作面的设备状态只会变成「看不到、也改不了」的隐藏状态（表格/卡片/日历
   * 在它的小盒子里也没有表头、镜头来承载）。
   */
  private kindOf(host: Block, source: DerivedSource): DerivedViewKind {
    return this.deps.defaultView ? 'outline' : (this.deps.derivedKind?.(host, source) ?? 'outline')
  }

  private groupOf(host: Block, source: DerivedSource): string {
    return this.deps.defaultView ? '' : (this.deps.derivedGroup?.(host, source) ?? '')
  }

  /** 这一栏的镜头：可编辑宿主读条目；过去的日记天读会话态（不与今天共用一格） */
  private lensOf(host: Block, source: DerivedSource): DerivedLens {
    if (this.deps.defaultView) return {}
    if (!canEditMounts(host)) return this.sessionLenses.get(source) ?? {}
    const entry = this.entries.find(
      (e): e is Extract<MountEntry, { kind: 'derived' }> => e.kind === 'derived' && e.source === source,
    )
    return derivedLensOf(entry)
  }

  /** 这一栏的行首路径开没开（缺省开；关是镜头里显式登记的那一位） */
  private showPathsOf(entry: MountEntry): boolean {
    if (entry.kind !== 'derived') return true
    const host = this.deps.host()
    if (!host) return true
    return this.lensOf(host, entry.source).showPaths !== false
  }

  /** 写镜头：可编辑宿主走命令（条目上落）；否则写会话态 */
  private setLens(
    host: Block,
    source: DerivedSource,
    patch: {
      filter?: QueryNode | null
      sort?: SortKey[] | null
      showPaths?: boolean | null
      calendar?: DerivedLens['calendar'] | null
      displayProps?: string[] | null
      cards?: DerivedLens['cards'] | null
    },
  ): boolean {
    if (!canEditMounts(host)) {
      const cur = this.sessionLenses.get(source) ?? {}
      const next: DerivedLens = { ...cur }
      if (patch.filter !== undefined) {
        if (patch.filter) next.filter = patch.filter
        else delete next.filter
      }
      if (patch.sort !== undefined) {
        if (patch.sort && patch.sort.length > 0) next.sort = patch.sort
        else delete next.sort
      }
      if (patch.showPaths !== undefined) {
        // 与 withDerivedLens 同一条笔法：缺省就是显示，字段只在关掉时落笔
        if (patch.showPaths === false) next.showPaths = false
        else delete next.showPaths
      }
      if (patch.calendar !== undefined) {
        if (patch.calendar) next.calendar = { ...patch.calendar }
        else delete next.calendar
      }
      if (patch.displayProps !== undefined) {
        if (patch.displayProps) next.displayProps = [...patch.displayProps]
        else delete next.displayProps
      }
      if (patch.cards !== undefined) {
        if (patch.cards && Object.keys(patch.cards).length > 0) next.cards = { ...patch.cards }
        else delete next.cards
      }
      this.sessionLenses.set(source, next)
      this.render()
      return true
    }
    const hostRef: MountHost = isJournal(host) ? { kind: 'journal' } : { kind: 'block', blockId: host.id }
    // 装配层的写入自己会重画**这一面**（`renderSurface`）；这里不再叠第二遍
    return this.deps.setDerivedLens?.(hostRef, source, patch) ?? false
  }

  /**
   * 这一栏现在能投影成 chips 的那份筛选（装配层的列表/表格记录源也读这一份）。
   *
   * `null`（复合条件）与 `EMPTY`（没有条件）在调用方要分开说：前者要一句
   * 「用条件树改」，后者是「没有筛选」。
   */
  filterOf(host: Block, source: DerivedSource): QuickFilterState | null {
    const filter = this.lensOf(host, source).filter
    if (!filter) return EMPTY_QUICK_FILTER
    return chipsOfFilter(filter)
  }

  private filterActive(host: Block, source: DerivedSource): boolean {
    const filter = this.lensOf(host, source).filter
    return filter !== undefined && filterNodeActive(filter)
  }

  /**
   * chip 的显示名：页按 id 经读门面现解析；**标签的原子本来就是名字**
   * （条件语言的 `{tag}` 按名解析，chips 与它同形，不再存 id）。
   */
  /**
   * chip 的显示名：页与标签都按 **id 现解析**（`{tag}` 存标签块 id，不存名字）。
   * 旧库若留着按名字写的 tag atom，`kb.get` 查不到就原样当名字；目标没了才说「无标题」。
   */
  private atomLabel(atom: QuickFilterAtom): string {
    const typed = quickFilterAtomText(atom)
    if (typed !== null) return t('ui.filter.textWord', { q: typed })
    const id = quickFilterAtomId(atom)
    const block = this.deps.kb.get(id)
    const label = block ? blockLabel(block, (x) => this.deps.kb.get(x)) : t('ui.page.untitled')
    return quickFilterAtomIsUnder(atom) ? `${label} ${t('ui.filter.underSuffix')}` : label
  }

  /** 筛选里指向一块的值染身份色：与 `atomLabel` 同一条按 id 现解析。 */
  private atomColor(atom: QuickFilterAtom): string | undefined {
    const block = this.deps.kb.get(quickFilterAtomId(atom))
    return block ? prop<string>(block, COLOR_PROP) : undefined
  }

  /**
   * **抬头收为一件**（布局说话）：不管哪一类栏，tab 行右侧永远只有一簇抬头。
   * local 栏的 ViewHost 抬头整件搬进簇槽（条数/看法/镜头/刷新…与派生簇同一行、
   * 同一套几何），条件条（`.queryview-filters`）留回视图根顶部作条件行、条件树紧随其后；
   * 派生栏非大纲看法时 ViewHost 那条抬头与簇重复（条数/看法/镜头都在簇里），
   * 只在选择态显形承载批量条（CSS[data-mount-derived]），常态藏起。
   * 搬家只动 DOM 父子（ViewHost 按引用更新各件，显形由各件自己的 hidden 管）；切回派生栏时
   * `renderDerivedHead` 的 `replaceChildren` 把它摘下、切回 local 再 `appendChild` 挂回。
   */
  private adoptViewHead(made: ViewBodyHost, entry: MountEntry): void {
    const head =
      (entry.kind === 'local' ? this.localHeadOf.get(entry.id) : undefined) ??
      made.root.querySelector<HTMLElement>(':scope > .queryview-head')
    if (!head) return
    if (entry.kind === 'local') this.localHeadOf.set(entry.id, head)
    if (entry.kind === 'derived') {
      // 不整行藏死：批量条住在这行里（已选数/操作/清除），藏死 = 多选在表格/卡片里没了入口。
      // 改「非选择态藏、选择态显」（CSS[data-mount-derived]）：常态簇已报条数/看法/镜头，
      // 这一行只在勾选后出现；进入选择的入口是行/卡自身的勾选框。
      head.dataset.mountDerived = '1'
      head.hidden = false
      return
    }
    const filters = head.querySelector<HTMLElement>(':scope > .queryview-filters')
    const tree = made.root.querySelector<HTMLElement>(':scope > .queryview-tree')
    if (filters && filters.parentElement === head) made.root.insertBefore(filters, tree)
    // 顺序与派生簇对齐（同一条簇序）：全选框 → 条数 → 隐藏项 → 看法 → 镜头 → 刷新 → 折叠 → 新建。
    // ViewHost 原生序里隐藏项在镜头之后，这里只挪这一格到看法之前，其余原生序已合。
    const hiddenNote = head.querySelector<HTMLElement>(':scope > .queryview-hidden')
    const views = head.querySelector<HTMLElement>(':scope > .queryview-views')
    if (hiddenNote && views && hiddenNote.parentElement === head) head.insertBefore(hiddenNote, views)
    this.derivedHeadEl.replaceChildren(head)
    this.derivedHeadEl.hidden = false
    head.hidden = false
  }

  private showView(host: Block, entry: MountEntry): void {
    /**
     * 大纲的岛根要**从文档里摘掉**，不能 dispose：
     * `EditableBlock.dispose()` 是终态（退订＋卸事件），而摘掉只是为了让同一块
     * 不在这一屏出现两份 `data-block-id`。切回大纲时再挂回去，撤销栈还在。
     */
    this.block.root.remove()
    this.editorEl.hidden = true
    this.emptyEl.hidden = true
    this.viewEl.hidden = false
    if (entry.kind === 'local') {
      // 按栏缓存：切 tab／切看法都不换实例。只有**新建**那一台要 mount()（首次装载）；
      // 缓存命中时调用 mount() 会把 frozen 清成 null，带排序的查询于是从空集重新装载
      // ——卡片先消失再出现，点一次「应用」闪一下。已有实例只 sync()：它订阅了拥有者
      // 配置，就地重读重画；切看法由 sync 内的 mode 判据换分支。
      let made = this.tabViews.get(entry.id) ?? null
      const fresh = made === null
      if (!made) {
        made = this.deps.createView?.(host, entry) ?? null
        if (made) this.tabViews.set(entry.id, made)
      }
      // 从派生视图切到 local：旧那台现造现弃，先把滚动位收下再释放
      this.captureViewScroll()
      this.ownedView?.dispose()
      this.ownedView = null
      this.view = made
      this.viewTabId = entry.id
      if (made) {
        if (made.root.parentElement !== this.viewEl) this.viewEl.replaceChildren(made.root)
        if (fresh) made.mount()
        else made.sync()
        this.adoptViewHead(made, entry)
        return
      }
    } else {
      /**
       * **派生栏的视图体也按栏缓存**：一条结构变化（新建子块）会让挂载区整片重排，
       * 现造现弃就等于每敲一次结构动作都把表格/卡片拆了重贴。与 local 栏同一条：
       * 缓存命中只 `sync()`，只有「看法/切片/显示/日历摆法」这几格快照变了才重建
       * ——它们是烤进实例的构造输入，不能靠同步追上。
       */
      const derivedKey = JSON.stringify({
        kind: this.kindOf(host, entry.source),
        group: this.groupOf(host, entry.source),
        filter: entry.filter ?? null,
        sort: entry.sort ?? null,
        showPaths: entry.showPaths ?? null,
        calendar: entry.calendar ?? null,
        displayProps: entry.displayProps ?? null,
        cards: entry.cards ?? null,
      })
      let made = this.tabViews.get(entry.id) ?? null
      if (made && this.derivedViewKeys.get(entry.id) !== derivedKey) {
        made.dispose()
        this.tabViews.delete(entry.id)
        this.derivedViewKeys.delete(entry.id)
        made = null
      }
      const fresh = made === null
      if (!made) {
        made = this.deps.createView?.(host, entry, () => this.displayedDerivedRecords(host, entry.source).records) ?? null
        if (made) {
          this.tabViews.set(entry.id, made)
          this.derivedViewKeys.set(entry.id, derivedKey)
        }
      }
      if (made) {
        // 已经挂着的就是这一台 ⇒ 一个节点都不动（摘了再挂同样会掉 hover/闪）
        const attached = this.view === made && made.root.parentElement === this.viewEl
        if (!attached) {
          this.detachView()
          this.viewEl.hidden = false
          this.viewEl.replaceChildren(made.root)
        }
        this.view = made
        this.ownedView = null
        this.viewTabId = entry.id
        if (fresh) made.mount()
        else made.sync()
        this.adoptViewHead(made, entry)
        this.restoreViewScroll()
        return
      }
    }
    // 装配层没给视图体（这一档还没做渲染器）⇒ 给一句实话而不是空屏
    this.viewEl.replaceChildren()
    const p = document.createElement('p')
    p.className = 'tv-unsupported'
    p.textContent = t('ui.view.unsupported')
    this.viewEl.appendChild(p)
  }

  /** 现造现弃的派生视图才有第二层滚动要搬；local 栏的滚动位跟着缓存实例走 */
  private captureViewScroll(): void {
    if (!this.ownedView || this.viewTabId === '') return
    const el = this.viewEl.querySelector<HTMLElement>('.tv-scroll, .lt-scroll')
    if (el) this.viewScroll.set(this.viewTabId, el.scrollTop)
  }

  private restoreViewScroll(): void {
    if (this.viewTabId === '') return
    const top = this.viewScroll.get(this.viewTabId)
    if (top === undefined) return
    const el = this.viewEl.querySelector<HTMLElement>('.tv-scroll, .lt-scroll')
    if (el && el.scrollTop !== top) el.scrollTop = top
  }

  private detachView(): void {
    // 派生栏的实例是现造现弃的；local 栏的实例按栏缓存着，摘下来就行
    this.captureViewScroll()
    this.ownedView?.dispose()
    this.ownedView = null
    if (this.view) this.view.root.remove()
    this.view = null
    this.viewTabId = ''
    this.viewEl.hidden = true
    this.viewEl.replaceChildren()
    // 摘掉视图体之后把大纲的岛根挂回去（编辑器实例一直还在）
    if (this.block.root.parentElement !== this.bodyEl) this.bodyEl.insertBefore(this.block.root, this.viewEl)
  }

  /** 当前栏的展开栈（懒建；每栏一份，按稳定 id 记） */
  private expandedFor(id: string): Set<string> {
    let set = this.expandedByTab.get(id)
    if (!set) {
      set = new Set()
      this.expandedByTab.set(id, set)
    }
    return set
  }

  /**
   * 普通点面包屑：把那个祖先装成这一栏的根，**中心／历史不动**。
   * `rowId` 是点击那一格所在的行；`expandContexts` 用它算展开后滚到哪条命中。
   */
  private expand(ancestorId: string, rowId: string): void {
    if (!ancestorId) return
    this.expandedFor(this.active).add(ancestorId)
    this.render(rowId || undefined)
  }

  /** 「收起上下文」：只收这一层；内层还留在栈里，下一次渲染会浮出来 */
  private collapse(rootId: string): void {
    const set = this.expandedFor(this.active)
    if (!set.delete(rootId)) return
    this.render(this.covers.get(rootId)?.[0])
  }

  /** 真空/待定：body 什么都不画（空态句整行退场），editor 照旧清空行集合防残留 */
  private hideBodyEmpty(): void {
    this.detachView()
    this.emptyEl.hidden = true
    this.emptyEl.textContent = ''
    this.emptyEl.classList.remove('pending-in')
    this.emptyEl.removeAttribute('aria-busy')
    this.bodyEl.classList.remove('mount-arrived')
    this.editorEl.hidden = true
    this.editorEl.dataset.empty = '1'
  }

  /** 模型版本：只有写让行集合/装饰过期；读页补子级不触发整窗重取。 */
  private storeRevision(): number {
    return rowStreamRevision(this.deps.store)
  }

  private derivedWindowKeyOf(host: Block, entry: Extract<MountEntry, { kind: 'derived' }>, kind: DerivedViewKind): string {
    return JSON.stringify({
      host: host.id,
      source: entry.source,
      lens: this.lensOf(host, entry.source),
      refKind: kind === 'outline' ? this.refKind : 'all',
    })
  }

  private disposeDerivedWindow(): void {
    this.derivedWindow?.dispose()
    this.derivedWindow = null
    this.derivedWindowKey = ''
    this.derivedWindowHost = ''
    this.derivedChildrenRequested.clear()
    this.summaryKey = ''
    this.summaryState = null
  }

  private derivedWindowFor(
    host: Block,
    entry: Extract<MountEntry, { kind: 'derived' }>,
    kind: DerivedViewKind,
  ): DerivedRowWindow {
    const key = this.derivedWindowKeyOf(host, entry, kind)
    if (this.derivedWindow && this.derivedWindowKey === key && this.derivedWindowHost === host.id) {
      return this.derivedWindow
    }
    this.disposeDerivedWindow()
    const lens = this.lensOf(host, entry.source)
    const refKind = kind === 'outline' ? this.refKind : 'all'
    const win = new DerivedRowWindow(this.deps.createDerivedStream(host, entry.source, lens, refKind))
    this.derivedWindow = win
    this.derivedWindowKey = key
    this.derivedWindowHost = host.id
    const settle = (): void => {
      if (this.derivedWindow !== win) return
      if (this.parked) {
        this.dirty = true
        return
      }
      if (this.hostId !== host.id) return
      this.render()
    }
    win.subscribe(settle)
    void Promise.all([win.open(), win.fetchCount()])
    return win
  }

  /** 一栏的当前快照；不是当前宿主/窗口时返回 `null`。 */
  private derivedSnapshot(host: Block): DerivedRowWindowSnapshot | null {
    if (!this.derivedWindow || this.derivedWindowHost !== host.id) return null
    return this.derivedWindow.snapshot()
  }

  /** 折叠摘要用的轻量计数：只问 count，不把行全部搬进来。 */
  private ensureSummary(host: Block, sources: readonly DerivedSource[]): void {
    const key = `${host.id}|${sources.join(',')}|${this.storeRevision()}`
    if (this.summaryKey === key && this.summaryState !== null) return
    this.summaryKey = key
    // 已有摘要时保留旧值等重算：每次键入 storeRevision 都会变，要是把它重置成 pending，
    // 折叠天会瞬时 root.hidden（整段塌掉 55.8px），下面的正文跟着上下跳一帧。
    if (this.summaryState === null) this.summaryState = { source: null, count: 0, pending: true }
    void Promise.all(
      sources.map(async (source) => {
        const stream = this.deps.createDerivedStream(host, source, this.lensOf(host, source), 'all')
        try {
          return { source, state: await stream.count() }
        } finally {
          stream.dispose()
        }
      }),
    )
      .then((results) => {
        if (this.summaryKey !== key) return
        const hit = results.find((r) => r.state.kind === 'exact' && r.state.value > 0)
        const pending = !hit && results.some((r) => r.state.kind === 'pending')
        this.summaryState = hit
          ? { source: hit.source, count: hit.state.kind === 'exact' ? hit.state.value : 0, pending: false }
          : { source: null, count: 0, pending }
        if (this.parked) {
          this.dirty = true
          return
        }
        if (this.hostId === host.id) this.refreshSummary()
      })
      .catch(() => {
        if (this.summaryKey === key) this.summaryState = { source: null, count: 0, pending: false }
        if (this.hostId === host.id) this.refreshSummary()
      })
  }

  /** 这一栏的派生数据装齐了没有（pending 画法与条数占位的唯一判据） */
  private derivedPending(host: Block, source: DerivedSource): boolean {
    // 整库模式没有分页装载；旧设备/测试仍可用 derivedSettled 模拟「派生表未齐」。
    if (!this.deps.store.partial && !this.deps.store.derivedSettled(host.id, source)) return true
    const s = this.derivedSnapshot(host)
    return s === null || !s.loadedOnce
  }


  /* ------------------------------------------------------------ 数据 */

}


