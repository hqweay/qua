/**
 * 视图层 —— **单一 contenteditable 容器 ＋ 块级 DOM** 的形状：单一 contenteditable 容器 ＋ **块级 DOM**（扁平 ＋ `data-depth`），
 * 行内原子用 `contenteditable=false`；没有被编辑的块不额外套 contenteditable。
 *
 * 两条实测逼出来的结论在此继续成立（不许破坏）：
 *  1. **缩进不用 DOM 层级，用扁平 ＋ data-depth ＋ padding**（DOM 层级与窗口化虚拟化互相打架）；
 *  2. **组合期（IME composing）不重渲染该块**，只改模型，`compositionend` 后再补渲染。
 *
 * 行内内容＝**run 序列**（`core/runs.ts`）：文本段带自己的格式，原子是序列里不可分的一枚。
 * ⇒ 正文没有「长度 1 的区间锚点」这回事：原子的位置由邻居携带，删原子一定是显式动作。
 * 折叠（收起的子树不挂 DOM；折叠态是**文档级视图状态**）、待办复选框、悬停左侧 gutter
 * （折叠箭头／圆点／拖拽把手）、拖拽重排（HTML5 DnD，before/after/inside 三区）。
 * 键盘**一个都不在这里处理**——全部交给绑定表。
 */
import { refreshCrumbTips } from '../crumb.ts'
import { ScrollPort } from '../scroll-port.ts'
import {
  BlockStore,
  CommandLog,
  UndoStack,
  activeView,
  blockLabel,
  blockMenuCtxOf,
  ensurePageInTx,
  flatten,
  descendants,
  locate,
  pathTo,
  runAtCell,
  blockSpanPlan,
  hasTag,
  hasList,
  hasBody,
  uuidv7Hex,
  bodyKindOf,
  hasLiveChildren,
  liveChildren,
  mkBlock,
  setBlockStyle,
  unstyledDirectChildren,
  applyDefaultStyle,
  applyFoldDeltaToDoc,
  effectiveFoldSnapshotOf,
  styleBlockReason,
  styleOf,
  docModeOf,
  DOC_MODE_PROP,
  trashOf,
  canRestoreAtOrigin,
  normSel,
  isCollapsed,
  tagIdsOf,
  typeDeclOf,
  selToTextRanges,
  isFolded,
  isBodyFolded,
  bodyVisible,
  isJournal,
  focusRootOf,
  headingOffsetForRoot,
  isEmbedBlock,
  ordinaryBlockRef,
  isMathBlock,
  MATH_TEXT_PROP,
  mathBodyOf,
  toggleChildrenCollapsed,
  toggleCollapsed,
  toggleBodyCollapsed,
  unfoldBlock,
  dropRefused,
  REFS_SETTLED_SOURCE,
  writeBlockContent,
  walkForest,
  selectionTargetsOf,
  gutterFieldsOf,
  relationsTo,
  reconcileRefEdges,
  refSourcesOf,
  fieldTableOf,
  setValue,
  clearValue,
  cleanableValues,
  canWriteText,
  canWriteRefAnchor,
  isOwnEdit,
  type Block,
  type BlockStyle,
  type DeriveStamp,
  type RelationDelta,
  type BodyKind,
  type CtxKeys,
  type Doc,
  type FoldDelta,
  type FieldTable,
  type BelowFields,
  type Sel,
  type UndoKind,
  type VisibleRow,
} from '../../core/index.ts'
import { indexPathOf } from '../../core/infra/index-port.ts'
import { isLibraryDoc } from '../../core/library/library.ts'
import type { KernelUndo } from '../../core/kernel/protocol.ts'
import { caretPlacementOf } from './caret-placement.ts'
import type { ClipboardTagPayload } from '../../core/infra/clipboard-payload.ts'
import { resolveRef } from '../../core/relations/ref.ts'
import type { RelationEdge } from '../../core/relations/relations.ts'
import type { RelationOrder, RelationSide } from './subject-relations.ts'
import { currentDraggedBlockIds, currentDraggedId } from '../dnd.ts'
import { withFoldMotion } from './fold-motion.ts'
import { withEditMotion, withHistoryMotion } from './edit-motion.ts'
import { plateRows } from './row-plate.ts'
import { inlineSelectionSnapshot } from './clipboard-selection.ts'
import { inputSession } from './input-session.ts'
import { RowProjection, type RowFilter } from './row-projection.ts'
import {
  clearMarks as clearRunsMarks,
  isEmptyContent,
  MARK_KINDS,
  CARD_ARROW,
  clozeOf,
  markDescriptors,
  marksInRange,
  mkAnno,
  plainLen,
  plainText,
  removeRunById,
  mathRunOf,
  runById,
  sameRuns,
  sliceRuns,
  spliceRuns,
  toggleMark as toggleRunMark,
  type LinkRun,
  type MarkPatch,
  type Marks,
  type MathRun,
  type RefRun,
  type Run as InlineRun,
  type RunWithId,
  type Anno,
} from '../../core/model/runs.ts'
import { refRunKind, type RefFlavor } from '../../core/model/ref-flavor.ts'
import { ensureNoteInTx } from '../../core/kb/ensure-note.ts'
import { applyBlockSpanPlan } from '../../core/kb/block-span.ts'
import type { NotePair } from '../../core/relations/annotates.ts'
import { type OpenAction, type SecLayout, type ShellCol } from '../../core/index.ts'
export type { SecLayout }

/**
 * **视口锚**：顶部那一块 ＋ 它相对滚动容器顶的偏移。
 *
 * `delta` 可为负（块顶已被滚出视口）；`top` 只在锚点块被删／找不到时兜底。
 * 不存纯像素：上方插入／删除后，同一像素会落到别的块上。
 */
export interface ScrollAnchor {
  blockId: string
  delta: number
  top: number
}

/**
 * 镜像一次摆放（按宿主块 id 区分）的焦点/框选态：
 *   · head/tail 是宿主边界输入格的光标；
 *   · element 是宿主单元素框选（细蓝框）；
 *   · title/source 是源内部编辑（页名光标偏移，或岛编辑器里的选区/子块光标）。
 * 记录目标 id 是为了跨装载不把旧状态套到已被改写/换目标/删除的镜像上。
 */
export type MirrorFocus =
  | { kind: 'element'; targetId?: string }
  | { kind: 'head'; targetId?: string }
  | { kind: 'tail'; targetId?: string }
  | { kind: 'title'; targetId?: string; offset: number; tagNav?: TagNavState }
  | { kind: 'source'; targetId?: string; sel: Sel; selBackward?: boolean; tagNav?: TagNavState }

/**
 * **一个视图的位置状态**（纯视图状态，不入库）：
 * 视口锚 ＋ 模型选区（为空＝用户只是浏览，没点块）。
 */
export interface ViewState {
  scroll: ScrollAnchor | null
  sel: Sel | null
  /**
   * 按宿主块 id 保存的镜像焦点/框选态（没有镜像焦点时省略）；
   * 随页签/历史/每屏位置一起捕获恢复，不改镜像模型本身。
   */
  mirrors?: Readonly<Record<string, MirrorFocus>>
  /**
   * 方向键选中的块标签 / 行内引用原子（普通行）；随页签、历史与每屏位置一起捕获恢复。
   * 镜像标题与镜像源内的选中另记在 `mirrors` 的对应焦点里。
   */
  tagNav?: TagNavState
  /**
   * DOM 选区的方向（anchor 在 focus 之后＝反向）；缺省＝正向。
   * 模型 `Sel` 始终按文档序存两端，方向只在恢复时补回，不改变既有选区语义。
   */
  selBackward?: boolean
}

function selectionKey(s: Sel): string {
  return `${s.aBlock}\0${s.aOff}\0${s.hBlock}\0${s.hOff}`
}

// 只取**类型**：`view` 拿不到实现，写入的落地方式归装配层（见 `Run`）
import type { Op, Tx } from '../../core/kb/types.ts'
import { mergeCapture, type UndoCapture } from '../../core/kb/scoped.ts'
import type { AssetView } from '../../core/infra/assets.ts'
// 标签块的「找到或创建」有两种落地（直写 / 事务），判据只有一份
import { ensureTagInTx, tagLookupOf } from '../../core/kb/ensure-tag.ts'
import { deferAliasGate, deferUnloadedAlias } from '../../core/kb/alias-gate.ts'
import { AliasClaimError } from '../../core/kb/unsupported.ts'
// 用户可见文案一律走 t
import { t } from '../../core/infra/msg.ts'
import { ALLOWED_ROW_CHILDREN, BODY_HIDDEN_LIFECYCLE, BODY_HOST_SELECTOR, EDIT_ISLAND_ATTR, isReadonlyBlock, makeCaretAnchor, patchRowRefBadge, rowHasEmbedViewBody, type BlockAction } from './block-dom.ts'
import type { TagActionControls } from './field-affordance.ts'
import { rowFlowEl, rowTxEl, txShown } from './row-dom.ts'
import { ReloadPolicy } from './reload-policy.ts'
import { spanAt, type PlainSpan } from './hit-paint.ts'
import { AnnoHover, type AnnoHitSpan } from './anno-hover.ts'
import { blockIdOf, isCaretAnchorText, isTagChip, offsetIn, readRuns, textEndOff } from './dom-text.ts'
import { Drag } from "./drag.ts"
import { registerStageEditor } from './drag-stage.ts'
import { EmbedBodies } from "./embed-bodies.ts"
import { BlockSelection } from "./block-selection.ts"
import { planSelectAll, selectAllFocusTarget } from './select-all-plan.ts'
import { ClipboardOps } from './clipboard-ops.ts'
import type { PasteLinkCandidate } from './clipboard-link.ts'
import { TriggerOps } from './trigger-ops.ts'
import { TagNav } from './tag-nav.ts'
import type { TagNavState } from './tag-nav-core.ts'
import { braceCloze, selectedClozes, tryCardMarker, withCardTagCleanup } from './card-ops.ts'
import { tryImmediateDividerMarker, tryQuoteMarker, tryStyleMarker } from './input-rules.ts'
import {
  axisSlotPos,
  caretInAnyMark,
  caretInMark,
  insidePosOf,
  outsidePosOf,
  runBoxAtCell,
  type DomPos,
  type MarkEdge,
} from './mark-caret.ts'
import { InsertOps } from './insert-ops.ts'
import { StructOps } from './structure-ops.ts'
import { RenderOps } from './render-ops.ts'
import { onCoverPreviewChange } from './cover-preview.ts'
import { bindEditorEvents, type AtomMenuHit, type EditorBridge, type RefClickHit, type RefClickMods, type TriggerQuery } from './editor-events.ts'

/**
 * **结构闸哨兵**（`ViewOpts.noStructure`）：单块编辑面的结构写（建块／移动／删除）在
 * 写漏斗被拒 —— 事务整笔回滚，`write` 回报「没写成」（调用方走 abort 分支）。
 */
const STRUCTURE_REFUSED: unique symbol = Symbol('structure-refused')

/**
 * 包住事务句柄：这一台只改内容 ⇒ `insert`/`move`/`remove`/`restore` 一律抛哨兵。
 * 其余（`patch`／属性／别名…）原样放行 —— 非结构写不受影响。
 */
function lockedTx(tx: Tx): Tx {
  const deny = (): never => {
    throw STRUCTURE_REFUSED
  }
  return new Proxy(tx, {
    get(target, prop, receiver) {
      if (prop === 'insert' || prop === 'move' || prop === 'remove' || prop === 'restore') return deny
      return Reflect.get(target, prop, receiver)
    },
  })
}

export interface Probe {
  isComposing: boolean
  compositionSeq: string[]
  lastKey: { key: string; isComposing: boolean; trusted: boolean } | null
  lastCommand: { name: string; at: number; via: string } | null
  /** 按键命中追踪（诊断）：这个键命中了哪条规则 / 为什么没命中 */
  keyTrace: { key: string; hit: string; when: string; ok: boolean }[]
  traced: boolean
}

/**
 * **开一个事务**：`view` 只知道「有这么个函数」，不知道它是 `kb.tx`。
 *
 * 为什么是函数形状而不是一个 `kb` 句柄：写入必须是**同步**的（模型改完就返回结果，
 * 方法内要拿新块的 id 去放光标），而「怎么开事务、失败怎么回滚、op 交给谁攒」
 * 都是装配层的决定。`view` 只 import **类型**，不 import 实现 —— 层向内，`core ← view` 成立。
 *
 * `source` ＝ 发起这次写的编辑器（**编辑器自己注入**，装配层的闭包只转发，缺省即没有）：
 * store 的订阅者据此判「发起的视图自己已经渲染过」，跳过自己的重画。
 *
 * ⚠️ 不能由装配层拿「活动编辑器」当 source：跨表面拖拽（从正文拖块进侧槽卡）落手时
 * 焦点从未进过那张卡，活动编辑器还是正文 —— 于是正文把这次通知当成自己写的，跳过
 * 重画，界面停在拖拽前（实测：模型已动、两个表面都不动，点一下别处才补画）。
 *
 * `opts.capture` ＝ 事务出口的撤销捕获（见下）；回报**结果**不变，调用点不必改形状。
 */
export type Run = <R>(
  fn: (tx: Tx) => R,
  source?: unknown,
  opts?: {
    /**
     * **事务出口的撤销捕获**（装配层在 `kb.tx` 返回后调）。
     *
     * 为什么是回调而不是让 `Run` 返回 `{result, undo}`：31 个写入口里有 8 个在用返回值，
     * 改返回类型会把「只是想拿个布尔」的地方全部改一遍；回调只多一个可选参数，
     * 收集器（一次动作可能拆成多笔写）也不必知道 `Run` 的形状。
     */
    capture?: (undo: UndoCapture) => void
    /** 库宿主的撤销归属（内核模式下由宿主账本记；web 本地模式不传） */
    undo?: KernelUndo
  },
) => R

/**
 * 引用角标的**全库口径只有这一份来源与缓存**（2026-11-25 实测：正文 16／窗口 12）。
 *
 * 正文、窗口、挂载区、查询视图共用同一台 store，但只有装配层拿得到派生表。
 * 早先 fetch 是正文编辑器的私有选项，其余编辑器退回工作集子集 ⇒ 同一块在两个表面
 * 报不同数。把 source 与 cache 放在模块层：每台编辑器照自己可见的 ids 触发批查，
 * 命中的答案所有表面共用；换库时由装配层清一次。返回 `null` 表示派生表还没就绪，
 * 此时仍退回工作集口径（半表不可信）。
 */
type RefBadgeSource = (ids: readonly string[]) => Promise<Map<string, readonly RelationEdge[]> | null>

export interface RemoteUndoResult {
  sel?: unknown
  kind?: string
  deviceToken?: string
}

export interface RemoteUndoBackend {
  begin(): string
  finish(action: string, kind: UndoKind, sel: Sel | null, opts: { standalone?: boolean }): void
  abort(action: string): void
  step(dir: 'undo' | 'redo', sel: Sel | null, done: (res: RemoteUndoResult | null) => void): void
}

let remoteUndoBackend: RemoteUndoBackend | null = null

export function setRemoteUndoBackend(backend: RemoteUndoBackend | null): void {
  remoteUndoBackend = backend
}
let refBadgeSource: RefBadgeSource | null = null
const refBadgeCache = new Map<string, readonly RelationEdge[]>()
/** 当前运行里本地事务改过的目标代数：在飞的旧批查回来时不能覆盖更新的本地值 */
const refBadgeTouchedAt = new Map<string, number>()
/** 本地先给即时值、待派生表落盘后还要再查一次的目标 */
const refBadgePendingRefresh = new Set<string>()
let refBadgeLocalRev = 0
let refBadgeFetch: Promise<void> | null = null
/** 派生表 ready 翻转/换库时加一：在飞的那次批查不能把旧答案写回新世界 */
let refBadgeEpoch = 0
/** 活编辑器登记表：全库口径变了要当场同刷，不能等用户下一次操作撞上重画 */
const liveEditors = new Set<BlockEditor>()

// 拖拽预览覆盖变了 ⇒ 让画着这块的编辑器只刷新封面节点（不换整行，行内正在拖的东西不被摘掉）
onCoverPreviewChange((blockId, propId) => {
  for (const ed of liveEditors) ed.refreshCoverPreview(blockId, propId)
})

/** 装配层只设一次；闭包读活引用，换库不需要重设 */
export function setRefBadgeSource(fn: RefBadgeSource): void {
  refBadgeSource = fn
}

/** 换库/作废派生表时清缓存：旧数字不能跟着块 id 过河 */
export function clearRefBadgeCache(): void {
  refBadgeEpoch++
  refBadgeCache.clear()
  refBadgeTouchedAt.clear()
  refBadgePendingRefresh.clear()
  refBadgeLocalRev = 0
}

/**
 * 派生表从 pending 翻到 ready 时由装配层调一次：清缓存并让每台活编辑器重查。
 * 不广播的话，窗口/挂载区那几台会停在「工作集子集」直到下一次渲染。
 */
export function refreshRefBadges(): void {
  clearRefBadgeCache()
  for (const ed of liveEditors) ed.refreshRefBadges()
}

/**
 * 一行可能在多台编辑器里同时露面（主屏、侧槽、查询面板）。
 * 只重画当前／主那两台会漏掉其余实例——属性脸变了，别的实例停在旧样子，
 * 要等下一次交互才跟上。这里让每台活编辑器各画各的那一行。
 */
export function repaintBlockInLiveEditors(id: string): void {
  for (const ed of liveEditors) ed.renderBlock(id)
}

/**
 * 一行的内容形状变了但**不换 DOM**（代码块折行开关）：每台画着它的编辑器
 * 重测这一行的高度并回写占位。与 `repaintBlockInLiveEditors` 分开——
 * 重画会把正在输入的岛摘下来，这里要的只是占位跟上。
 */
export function remeasureBlockInLiveEditors(id: string): void {
  for (const ed of liveEditors) if (ed.blockEl(id)) ed.render.remeasureRow(id)
}

/**
 * 外观（文档字体/字号/行高/段距/文档信息）变了：每台活编辑器都作废行高缓存并重画。
 * 只刷当前焦点那台会漏掉分屏、侧槽窗口与挂载区里还开着的编辑器。
 */
export function refreshAppearanceInLiveEditors(): void {
  for (const ed of liveEditors) ed.refreshAppearance()
}

export function refreshTagActionsInLiveEditors(tags: ReadonlySet<string>): void {
  if (!tags.size) return
  for (const ed of liveEditors) {
    const ids: string[] = []
    for (const id of ed.mounted) {
      const block = ed.store.find(id)
      if (block && tagIdsOf(block).some((tag) => tags.has(tag))) ids.push(id)
    }
    ed.renderLabelSources(ids)
  }
}

/**
 * **命令事务出口的可写槽兜底**：命令层绕过编辑器 `write`（批量删除、库级软删等）
 * 直接提交事务时，装在活编辑器里的 journal 天同样不能在写完后失去唯一可写子块。
 * 与编辑器写出口共用 `StructOps.keepWritableSlots` 一份判据；已在编辑器漏斗里补过
 * 的天在这里看到活子块即跳过（幂等）。
 */
export function keepWritableSlotsInLiveEditors(tx: Tx): void {
  for (const ed of liveEditors) ed.struct.keepWritableSlots(tx)
}

/** 并发的几台编辑器共用一次在飞的批查；没查到（未 ready）不写空缓存 */
async function loadRefBadges(ids: readonly string[]): Promise<void> {
  const source = refBadgeSource
  if (!source) return
  const epoch = refBadgeEpoch
  for (;;) {
    const missing = [...new Set(ids)].filter((id) => !refBadgeCache.has(id) || refBadgePendingRefresh.has(id))
    if (missing.length === 0) return
    if (refBadgeFetch) {
      // 等在飞的那次：它查的是别人的 id 清单，回来后自己这批未命中的必须补查——
      // 直接返回会让后来那台编辑器的徽标永远缺席，直到下一次 renderAll 偶然再触发预取
      // （新建查询首帧缺徽标、点刷新才补上，正是这条路）。
      const inFlight = refBadgeFetch
      await inFlight
      if (refBadgeFetch === inFlight) refBadgeFetch = null
      if (refBadgeEpoch !== epoch) return loadRefBadges(ids)
      continue
    }
    let applied = 0
    let skipped = 0
    const job = (async () => {
      const snapshot = refBadgeLocalRev
      const map = await source(missing)
      if (refBadgeEpoch !== epoch || !map) return
      for (const id of missing) {
        // 请求发出后本地又改过：保留本地即时值，交给下一次错峰批查
        if ((refBadgeTouchedAt.get(id) ?? 0) > snapshot) {
          skipped++
          continue
        }
        // 零引用的目标也要落一格，缓存才能区分「已查过是 0」与「还没查」
        refBadgeCache.set(id, map.get(id) ?? [])
        refBadgePendingRefresh.delete(id)
        applied++
      }
    })()
    refBadgeFetch = job
    try {
      await job
    } finally {
      if (refBadgeFetch === job) refBadgeFetch = null
    }
    if (refBadgeEpoch !== epoch) return loadRefBadges(ids)
    if (skipped > 0) return
    if (applied === 0) return
  }
}

export interface ViewOpts {
  container: HTMLElement
  // ⚠️ 加回调（装配层 → 事件层的通知）只有一条通道：本接口加字段 → 构造器赋值 →
  // `bind()` 桥接递给 editor-events。**塞进 ViewEvents 的构造 spread 不成立**——
  // events 初始为空、选项不展开进去，条件 spread 还能静默绕过类型检查（typecheck 绿 ≠ 接通）。
  // 2026-11-18 实测教训（组头折叠坏两轮），细节见 agent-backlink-breadcrumbs。
  /**
   * **写入事务入口**（`Run`）。装配层必须注入 —— 这不是可选参数。
   *
   * 为什么必需：模型变化的**宣布者只有一个**，就是事务的出口（`Kb.apply` 里补索引、
   * 通知订阅者）。编辑器若允许「没有事务时直改活块」，那条路径就没有宣布者：
   * 模型变了、别的视图与索引都不知道，而且**不报错**。
   * 曾经这里有一个「省略时直改」的兜底，理由写的是「迁移期」——迁移早结束了，
   * 剩下的是四条静默漏通知的路径（标签直写、页面直写、记录直写、撤销外直改）。
   */
  write: Run
  /**
   * **事件监听面**——通常比 `container` 大一圈（编辑器 ＋ 它下方那段文档尾缓冲）。
   *
   * 点击、拖拽落点都绑在它上面；空白本身不建块，但＋与挂载区可能在 `container`
   * 之外的滚动空隙里。⚠️ 省略时退化成 `container` 自己（2026-10-20 探针实测：
   * 事件目标落在 `#scroll` 上，监听器根本不触发）。装配层**应当显式传**。
   */
  blankArea?: HTMLElement
  doc: Doc
  /**
   * **共享 block store**（下一层）：多个视图读同一份块/marks/atoms/undo。
   * 省略时编辑器自建一个（单视图兼容；测试/独立实例用）。
   */
  store?: BlockStore
  /**
   * **宿主面的身体覆写**（见 `RowBodyOverrides`）：跟着编辑器实例走，`wireViewEditor`
   * 直接从实例读。为什么不做成 `wire(ed, change, bodies)` 的第三参：中间任何一层宿主
   * 重写 lambda 少写一个可选参，就静默丢（读态身体在、岛里没有）；实例字段绕不开。
   */
  rowBodies?: RowBodyOverrides
  /** 冷启动就要带的空天段（引用日期落进流的空天格子；用户还没切换过视图） */
  shells?: readonly ShellCol[]
  /** 是否画段边的插入标记（＋）；反链/查询记录视图设为 false（视图序不是真实兄弟序） */
  allowInsertMarks?: boolean
  /** 批量选择的选中态：只回答「这一行选中了吗」；点选、全选与批量动作归承载它的视图宿主 */
  rowSelection?: { has: (id: string) => boolean }
  /** 是否允许删除 section 根；反链视图设为 false（删源块走命令面） */
  allowRootRemove?: boolean
  /**
   * 删掉的段根是**最后一段**时，要不要补一个空块当落点（默认要：编辑器没有
   * 落点就没法打字）。**页签身体要关**：它一段恒一页，fill 会把「删这一页」
   * 变成「原地换一个空块」——页签的落点由视图层给（回落到别的页／空态）。
   */
  rootRemoveFill?: boolean
  /**
   * **结构动作能在哪一层寻址**（默认 `'document'`）。
   *
   * `'roots'`：这一屏的 `doc.roots` 是**结果集**（查询命中、镜像源）。每一棵根子树
   * 内部照常可编辑（改字、建子块、删子块），但**根的列表本身是派生的**：
   *   · 根不能被行首退格并进上一行（那会跨结果行合并，改坏数据）；
   *   · 根不能被缩进／反缩进／上下换位（那会把结果行搬出可见集）；
   *   · 移动的落点必须仍在当前 scope 内（窗口里 `locate` 得到）。
   *
   * 这不是「只读投影」：根自己的正文、属性、整棵子树都照常编辑 —— 只是不能把
   * 「结果里有哪几行」当成可编辑的容器。
   */
  structuralScope?: 'document' | 'roots'
  /**
   * **这一台只改内容、不做结构写**（默认 false）。
   *
   * 单块编辑面（导图节点这类编辑器）：它只画这一块，子块由外面画（导图上是
   * 别的节点）⇒ 在这里建子块／拆块／移动／删除会造出看不见的块。
   * 结构写（`insert`/`move`/`remove`/`restore`）在写漏斗整笔拒绝并回滚。
   */
  noStructure?: boolean
  /**
   * 是否跟随共享 store **自动重载**（默认 true）。
   *
   * 槽里的钉住块要自己控制节奏：外部每次 store 变化都重画会让侧槽跟着正文每个按键抖动，
   * 所以那一类实例关掉自动重载，改由承载它的组件防抖后显式 `reloadFromStore()`。
   */
  autoReload?: boolean
  /**
   * **点行首面包屑（普通点击）＝就地展开上下文**。
   * `rowId` 是这一格所在的行（原始命中或已展开的上下文根），用来算滚到哪。
   *
   * 省略 ⇒ 事件层退回 `focusBlock`（旧行为）：不是所有编辑器都有「一栏可装载的根」。
   * `⌘/Ctrl` 点与 Shift 点不走这里（仍是跳转／右槽）。
   */
  onExpandContext?: (ancestorId: string, rowId: string) => void
  /** 展开出来的上下文根行首的「收起上下文」＝收掉这一层，露出下一层 */
  onContextBack?: (rootId: string) => void
  /** 分段大纲的组头翻折叠（扣行重装是装载单位的知识，归装配层；编辑器只报组键） */
  onGroupToggle?: (key: string, all: boolean) => void
  /**
   * **这一份装载里要不要展开露面块的身体**（镜像／投影）。
   *
   * 默认 `true`。露面块自己的身体由装配层画；那一层再遇到露面块时**只画占位**——
   * 这是「深度 1」的**构造性截断**：不是运行时用 visited 集合拦（那会让渲染结果
   * 依赖从哪开始遍历），而是「下一层根本没有展开这个动作」。
   */
  embedBodies?: boolean
  /** 这一台编辑器是不是自动镜像的岛且宿主指向页根行（只影响 depth=0 页根行呈现） */
  autoMirrorAliasRoot?: boolean
  /** 这一台编辑器是不是自动镜像岛（depth=0 源行按镜像根行画块标） */
  mirrorIsland?: boolean
  /** 这一台编辑器是露面镜像（镜像源块身体岛）吗：Esc 正常退出时按它清选中 */
  mirrorBody?: boolean
  /** 折叠镜像源块内 Esc：还原外层同一宿主的元素框选（展开态返回 false，仅退出编辑） */
  returnEmbedMirror?: () => boolean
  /** 展开镜像岛的普通块边界导航：越出岛时交回外层摆放（返回 true = 已处理/停边界） */
  leaveEmbedEdge?: (dir: -1 | 1, horizontal?: boolean) => boolean
  /**
   * 这一台编辑器是不是「某一次露面的岛」：是则值为**露面宿主块 id**。
   *
   * 镜像岛根行的宿主操作按它判：根行删块删的是这一次露面宿主，
   * 普通子块仍按源子树自己的块操作。
   */
  embedHostId?: string
  /** 镜像岛所属的外层编辑器（宿主行住在那台 doc 里；仅镜像岛注入） */
  embedOwner?: BlockEditor
  /**
   * **这一面是不是「一屏就是这一块」的聚焦面**（缺省 `false`）。
   *
   * 只有中心槽是：那里「装载只剩一个根」意味着**整屏**就是这一块，
   * 把它收起来等于把整屏收成一行 ⇒ 它的折叠在这一屏不生效（见 `Doc.focusRootId`）。
   *
   * 侧槽窗口、挂载区、反链、查询结果不设：它们是「一个块装进一栏」，
   * 一栏里还有别的卡/别的行，块自己折起来是正常的显示
   * （槽卡的收起是**另一个轴**，走 `collapsedCards`，不是这张折叠表）。
   */
  focusSurface?: boolean
  /** 流的首屏可能只有一天，根数不能区分日记流与单日。 */
  isJournalFeed?: () => boolean
  /** 文档模式根标题下显示创建/最近修改时间；装配层读设备偏好 */
  showDocInfo?: () => boolean
  /**
   * **空块占位文案**（省略＝不挂占位，空行就是空行）。
   *
   * 只在**没有字**的空块上出现。抬头这类落点用它：那一行不是「一块空内容」，
   * 而是「这个名字还是空的」——普通正文空块没有这句话要说的。
   * ⚠️ 与虚拟化占位（`placeholder()` 那个方法）不是一件事，所以名字带 `empty`。
   */
  emptyPlaceholder?: string
  /**
   * **段的排列**（视图配置轴，不是导航）：`column`（单列流，缺省）｜`row`（段横排）｜`grid`（折行网格）。
   * 只改「段怎么摆」，不改「段是什么」——DOM 形状对所有 layout 一致（见 `renderRows` 的 `.sec`）。
   */
  layout?: SecLayout
}

/**
 * **行身体的覆写接线**：一台编辑岛可以不自己的缓存、改用**宿主面**的那一份。
 *
 * 为什么要它：卡片读态与卡片里的岛是**同一张卡的两个面**，查询体这类有状态
 * 的身体（冻结成员／stale／滚动）跨面必须活——岛用宿主面的缓存，身体实例
 * 就是「搬家收养」，不是重建。省略的键回落到编辑器自己的缓存（大纲/窗口照旧）。
 *
 * `codeBody` 不在这一组：写态必须经一台编辑器（`ed.write` ＋撤销条目），
 * 所以代码壳永远由「画它的那台编辑器」出——静态面拿到的代码壳是宿主面
 * 自己养的**只读**份（`interactive:false`），岛里点代码进 CM6 的路径不变。
 */
export interface RowBodyOverrides {
  viewBody?: (block: Block, into: HTMLElement) => (() => void) | void
  automationBody?: (block: Block, into: HTMLElement) => (() => void) | void
  defBody?: (block: Block, into: HTMLElement) => (() => void) | void
}

export interface ViewEvents {
  /** 任何模型变化（持久化 + 角标刷新）。格式/原子改动也是内容改动 ⇒ 归 `text` */
  change?: (kind: 'text' | 'struct' | 'view' | 'load') => void
  /** 清除这一屏的筛选（筛选空态的出口；没有筛选接缝的编辑器不设） */
  clearFilter?: () => void
  /** 光标前是不是在敲一个触发词（`/`／`#`／`@`）；`null` ＝ 这一段已经结束 */
  triggerQuery?: (hit: TriggerQuery | null, rect: DOMRect) => void
  /**
   * **点了一个「指向某块的露面」**：行内引用、行尾标签 chip 走同一条。
   *
   * 装配层据此决定去哪（左键开中心／Shift 开右槽／⌥ 看被指块的属性）。
   * `el` 只是浮层锚点。
   * ⚠️ 未接的实例什么都不做——不静默退化成某一种（那会让「缺入口」看起来像成功）。
   */
  refClick?: (ref: RefClickHit, mods: RefClickMods, el?: HTMLElement) => void
  /**
   * **点了行尾引用数徽标**：就地展开引用列表浮层。
   *
   * 与 `refClick` 分开：那是「点了一个指向别处的露面」，要导航；这是「点了一个
   * 关于本块的计数」，要留在原地展开。`el` 是浮层锚点，`mods` 决定列表行的落点。
   * ⚠️ 未接 ⇒ 什么都不做（缺入口看得见地缺，不退化成导航到别的块）。
   */
  refCountClick?: (hostId: string, mods: RefClickMods, el?: HTMLElement) => void
  /**
   * **点了行尾冲突徽章**：就地打开「这一块有哪几处两版」的对照浮层。
   *
   * 与 `refCountClick` 同族（关于本块的派生记号，留在原地展开），但不是同一件事：
   * 引用数是「谁提到我」，冲突是「这一格有两版要决」。
   * 只报块 id：浮层的锚点按 id 现找那一枚徽章（矩形快照记不住自己指向谁，
   * 而徽章随行重画是常态）。
   * ⚠️ 未接 ⇒ 徽章不生成点击面（`makeConflictBadgeEl` 的既有口径：不画点了没反应的件）。
   */
  conflictClick?: (blockId: string) => void
  /**
   * **点实例的字段手柄**（图标槽 hover 换手后的 chevron）：打开这条记录的字段卡。
   *
   * 与 `refClick` 分开：那是「去哪」，这是「就地改字段」。
   * ⚠️ 未接 ⇒ 什么都不做，不退化成导航。
   */
  refFields?: (runId: string, el: HTMLElement) => void
  /**
   * **点块标签 chip 的三角**：打开宿主块在这枚标签下的字段卡。
   *
   * `hostId` 是值的家，`tagId` 是字段声明的家；两个一起给，浮层才能只列这一枚标签的字段。
   * ⚠️ 未接 ⇒ 什么都不做，不退化成打开标签类。
   */
  tagFields?: (hostId: string, tagId: string, el: HTMLElement) => void
  tagActions?: TagActionControls
  subjectRelationOrder?: RelationOrder
  reorderSubjectRelations?: (id: string, side: RelationSide, ids: readonly string[]) => void
  /**
   * **右键落在被备注的文本上**：「对这一处做什么」的菜单（打开／侧栏／删除），
   * 与 `atomMenu` 同族——右键原子是对一枚原子做什么，右键标记是对这一处做什么。
   * ⚠️ 未接 ⇒ 退回块菜单（不是没反应）。
   */
  annoMenu?: (hit: { blockId: string; annoId: string }, rect: DOMRect) => void
  /**
   * **点了非引用的行内原子**（图片／将来的文件、外链）。
   *
   * 为什么与 `refClick` 分开：引用是「去哪」，行内原子是「看它自己」。
   * 合成一支之后，装配层只能靠「`to === ''` 就当图片」来分派 —— 每加一种行内原子
   * 就要在那条分支里再猜一次，猜错的表现是「点了没反应」或「点图跳到一个空页」。
   *
   * ⚠️ 未接 ⇒ 事件层退回详情浮层（旧行为），不让点击看起来像没发生。
   */
  onAtomClick?: (atom: { runId: string; kind: string; hash?: string }, el: HTMLElement, mods: RefClickMods) => void
  /** 写卡时顺手加的标签名；没开 ⇒ null */
  cardTags?: () => { both: string; under: string } | null
  /** 按住 Ctrl/⌘ 点了一处挖空 */
  clozePick?: (blockId: string, cloze: string) => void
  /**
   * **右键一枚行内原子**（引用／行内标签／外链／图片／标签 chip）。
   *
   * 与 `blockMenu` 分开：右键块标是「对这块做什么」，右键一枚原子是「对这一处做什么」。
   * 未接 ⇒ 事件层退回块菜单（不是没反应）。身份判据见 `AtomMenuHit`。
   */
  atomMenu?: (hit: AtomMenuHit, el: HTMLElement, rect: DOMRect) => void
  /**
   * **粘贴进来一份图片字节**（v1 只取第一张）。
   *
   * 落点由事件层在入库前捕获（`point`）；装配层负责：校验 → 入库 → 按落点插 run。
   * 为什么经事件表注入：`view` 不该知道资产库在哪（IDB／库目录／云端）。
   *
   * ⚠️ 未接 ⇒ 粘贴图片**什么都不做**，不退化成「把图当文本贴」——后者是另一种静默失败。
   */
  onPasteImage?: (
    files: File[],
    point: { blockId: string; offset: number } | null,
    opts?: { anchor?: { x: number; y: number } },
  ) => Promise<void>
  /** 拖入文件：与粘贴同一条入库路，落点是松手时鼠标所在行（事件层已捕获） */
  onDropFiles?: (
    files: File[],
    point: { blockId: string; offset: number } | null,
    opts?: { anchor?: { x: number; y: number } },
  ) => Promise<void>
  /**
   * **复制报告**：`ids` 是这次复制涉及的块，`text` 是剪贴板里那段纯文本。
   * 「粘贴为…」用它把「刚才复制的是哪一块」找回来（自定义剪贴板 MIME 在 Chromium 不可靠）。
   */
  onCopy?: (ids: readonly string[], text: string) => void
  /**
   * 剪贴板本身是一枚链接、落成显示文字仍为地址本身的 link 原子（run id）。
   * 装配层据此异步自动取网页标题；正文里的 URL、HTML/Markdown 自带链接文字不触发。
   */
  onPastedLinkTitle?: (runId: string) => void
  /**
   * 标准剪贴板候选只显示 URL 时，装配层补读浏览器私有带标题链接格式
   * （macOS Edge `titled-hyperlink` / `link-preview`）；未接 ⇒ 不做补读。
   */
  resolvePastedLink?: (link: PasteLinkCandidate) => Promise<PasteLinkCandidate>
  /**
   * 一份标签引用落地：目标集由事件层按选区目标解析（块选区 / 跨块文字覆盖，
   * 都没有才是光标那块），写仍归装配层（`core.tags/paste`）——视图不碰库、不碰剪贴板全局。
   */
  pasteTag?: (payload: ClipboardTagPayload, targetIds: readonly string[]) => void
  /** 拖拽提示用的标签显示名；未接就退回 id（不猜、不造名字） */
  tagLabel?: (tagId: string) => string
  /** 剪切味的源块已都不在（粘贴端已按正文降级）：装配层给一句实话 */
  clipboardNotice?: (kind: 'move-source-gone') => void
  /** 拖入文件被拒（v1 不做拖拽入图）：装配层给一句明确文案 */
  onDropFilesRejected?: () => void
  /**
   * 悬停把手/圆点或右键 → 块菜单。
   * `appearanceHost` ＝ 右键落在露面行上（见 `ViewEvents.onBlockMenu`）：菜单开在源上，
   * 装配层据此附「移除这次露面」。
   * `offset` ＝ 右键点击点的模型偏移（见 `EditorBridge.onBlockMenu`），量不到时缺席。
   */
  blockMenu?: (blockId: string, rect: DOMRect, appearanceHost?: string, trigger?: Element, offset?: number) => void
  /**
   * **给段落（`_style:'p'`）加子块被拒**：装配层问一次「转为列表项并继续」。
   *
   * 视图只报「哪个父块」与「确认后要继续的动作」；确认框住 `ui`，视图不 import 它。
   * 确认后装配层调用 `ed.convertParagraphAnd(parentId, retry)` —— 转换与继续在同一笔撤销里。
   * ⚠️ 未接 ⇒ 动作被拒绝（不静默把段落转成列表）。
   */
  paragraphAsParent?: (parentId: string, retry: () => void) => void
  /**
   * **标题井号数与派生级别不一致**（`### ` 打在页面顶层）：给一次提示，不落级别。
   * 派生级别由位置决定；视图不造文案，装配层用字典给。
   */
  styleNotice?: (kind: 'heading-level-mismatch', level: number) => void
  /**
   * **点身体块行头那颗动作**：上建块／下建块／删除。
   *
   * 与块菜单里的同名动作走同一条命令（这里只报意图与目标，命令归装配层）。
   * ⚠️ 未接 ⇒ 什么都不做（缺入口看得见地缺），不退化成聚焦或静默写入。
   */
  blockAction?: (act: BlockAction, blockId: string, owner: BlockEditor) => void
  /**
   * **图片工具条的「图内文字」**：复制已识别的文本；还没有文本就打开识别面板。
   * 判据归装配层（缓存有没有、识别是否可用），视图只报「点了哪一块」。
   */
  ocrAction?: (blockId: string) => void
  maskAction?: (blockId: string) => void
  /**
   * **点 gutter 上一条普通 `select` 图标**：装配层开选项菜单。
   *
   * 视图只报「点了谁的哪条属性」，选值与写值走命令（`core.props/set-value`）——
   * 撤销/落盘只有一条路，视图不需要知道命令名。
   * ⚠️ 未接 ⇒ 什么都不做；不静默退化成「聚焦这一行」。
   */
  pickChoice?: (blockId: string, propId: string, anchor: DOMRect) => void
  /** 左键点普通 select 的 gutter 图标：先试点击自动化，未处理再走取值菜单 */
  clickGutter?: (blockId: string, propId: string, anchor: DOMRect) => void
  /**
   * **左键点块标**：聚焦/zoom 到这个块。
   * 装配层把它接到 `core.block/focus-block`（面包屑那一格是同一个命令）。
   */
  focusBlock?: (blockId: string) => void
  /**
   * **打开一个块**：`place` 已把 Shift／⌘/Ctrl 翻译好（中心／右槽／新 tab）。
   *
   * 事件层只报落点，不认识「侧槽」「tab」这些具体语义；生产装配统一接到
   * `App.openBlock`，独立/测试实例未接时非中心落点什么都不做（不退化为中心 zoom）。
   */
  openBlock?: (blockId: string, place: OpenAction) => void
  /**
   * **点面屑分隔符 `›`**：展开前一块的直接子块（同级选择器）。
   * `nextId` 是分隔符后的那一格（用于在弹出列表里标出当前同级）。
   */
  crumbSiblings?: (parentId: string, nextId: string, anchor: DOMRect, trigger: HTMLElement) => void
  /**
   * **结构动作之后，光标落在了本视图看不见的块上**：把它送到能被看见的地方（源位置）。
   *
   * 判据是**按块**的，不是按表面：新块在当前编辑器的 `doc` 里找得到 ⇒ 留下（本地连续）；
   * 找不到 ⇒ 回源。所有编辑器共用装配层的同一份实现（去主编辑器找，找不到再开真实位置）。
   * ⚠️ 未接 ⇒ 不做任何兜底（光标留在看不见的块上——下次按键看起来像「没反应」）。
   */
  focusSource?: (blockId: string) => void
  /**
   * 模型选区变了（**划选气泡的驱动**，2026-10-19）。
   * 只有这里知道「选区到底变了没有」——气泡不能靠猜，否则每次按键都会重建 DOM。
   */
  selChange?: () => void
  /** 重新挂载窗口后（虚拟化）：`rootIds` 给出时只是追加了这几段（增量挂载），省略＝整屏重排 */
  mounted?: (rootIds?: readonly string[]) => void
  /**
   * **正文里露面块（镜像／投影）的身体**：由 UI 层画（`ui/embed-body.ts`）。
   *
   * `view` 只交代「这儿有身体、归你画」，不 import `ui`。
   * 返回一个卸载函数：身体里是另一台编辑器／一张表，**换 DOM 之前必须释放**
   * （否则每次重排都留一份订阅，页面越用越慢且不报错）。
   *
   * ⚠️ 未接 ⇒ 露面块只画抬头、身体留空（看得见地缺）；不退化成一行普通文字。
   */
  embedBody?: (block: Block, into: HTMLElement) => (() => void) | void
  /**
   * **代码块的编辑岛**（CM6）：与 `embedBody` 同一条生命周期纪律（换 DOM 前释放）。
   * 静态投影面不接这个回调，就不会为每个单元格起一台编辑器。
   */
  codeBody?: (block: Block, into: HTMLElement) => (() => void) | void
  /**
   * **图片块的身体**（那张图）：与 `codeBody` 同一条分工，但没有编辑器可释放 ——
   * 装配层按 `_asset` 拿地址画 `<img>`／失败占位，换 DOM 时不需要 dispose。
   */
  assetBody?: (block: Block, into: HTMLElement) => void
  /**
   * **数学块的身体**（`_math` 的 KaTeX 投影）：没有编辑器实例，换行时整块重画；
   * 点击进源浮层的动作由装配层在回调里接。
   */
  mathBody?: (block: Block, into: HTMLElement) => void
  /**
   * **代码块语言徽章的落点**：点它换语言（`anchor` 是徽章自己的矩形）。
   *
   * `view` 只画「这一行是什么语言」；换语言是一次写 `_lang` 的命令，由装配层接。
   * 不接 ⇒ 不画徽章（静态投影面没有可切换的东西）。
   */
  codeLangMenu?: (blockId: string, anchor: DOMRect, trigger: HTMLElement) => void
  /** 引述块变体徽章的落点：点它换 `_callout`（`view` 只画当前变体，`app` 接命令） */
  calloutMenu?: (blockId: string, anchor: DOMRect, trigger: HTMLElement) => void
  /**
   * **摘录出处 chip 的落点**：点它打开书的阅读面并跳到 `_cite.locator`。
   * `view` 只画「引自哪一页」；打开、定位、闪一下都是装配层的事。
   */
  openCite?: (blockId: string) => void
  /**
   * **正文里查询块的身体**：由装配层用同一台 `ViewHost` 画（surface＝`inline`）。
   *
   * 与 `embedBody` 同一条分工（`view` 不 import `ui`）与同一条生命周期纪律
   * （返回卸载函数，换 DOM 前必须释放）。段根不走这里 —— 它仍由段尾宿主画，
   * 否则同一块会挂两台视图宿主。
   */
  viewBody?: (block: Block, into: HTMLElement) => (() => void) | void
  /**
   * **正文里自动化块的身体**（三段式定义体）。与 `viewBody` 同一条分工与同一条
   * 生命周期纪律（返回卸载函数，换 DOM 前必须释放）。
   */
  automationBody?: (block: Block, into: HTMLElement) => (() => void) | void
  /**
   * **正文里属性定义块／标签的身体**（定义值配置／字段声明的就地投影）。
   *
   * 自描述判据：把「它是什么」的定义拿掉只剩名字 ⇒ 名字下面就该画定义——
   * 定义块画自己的值配置（格式／基数／候选域／选项），标签画自己的字段声明
   * （声明非空才画）。与 `viewBody` 同一条分工与同一条生命周期纪律。
   */
  defBody?: (block: Block, into: HTMLElement) => (() => void) | void
  /**
   * **块下属性区**：值文本、排布与「点值开属性面板」都在装配层。
   *
   * `view` 只负责「这一行有这一格」与高度；这里不返回卸载函数（行里没有订阅）。
   */
  propsLine?: (block: Block, data: BelowFields, into: HTMLElement) => void
  /**
   * **这一块的属性区占几行**（`0` ＝ 不画；`1` ＝ 一行摘要；`n` ＝ 一栏一行）。
   *
   * 为什么必须由装配层给、而不是 `view` 自己算：行数取决于**设备态的密度档**
   * 与「这块有没有就地展开」，那两样都不在 `view` 的视野里。
   * ⚠️ 它与 `propsLine` 必须吃同一份判据——两处各算一遍，滚动条就会系统性偏小，
   *    而那种偏差不会报错，只在滚到底部时露出来。
   */
  propsRows?: (id: string, data: BelowFields) => number
  /**
   * **主体行下的管理档**（单主体屏的根行）：值段 ＋ 声明段，可编辑。
   *
   * 与 `propsLine` 同一格的两个角色：根行管这一块（管理档），其余行读这一块
   * （一行投影）。**只给「块的真实位置」**（正文／侧槽窗口）：镜像、查询结果、
   * 挂载区、单元格在构造上就没有这个回调——所以「深度 1 截断」不靠运行时判 visited
   * （与 `viewBody` 同一条纪律）。
   */
  manageProps?: (block: Block, into: HTMLElement) => (() => void) | void
  /**
   * **主体根行的管理档占几行**（`0` ＝ 这一行不画管理档）。
   *
   * 与 `propsRows` 同一条契约：估高与渲染必须吃同一份判据。行数由装配层给
   * （有值行 ＋ `+N`／展开后的待填行 ＋ 段头），像素换算归 `view`
   * （`MANAGE_ROW_H`——它与一行小字投影不是同一档高度）。
   */
  manageRows?: (id: string) => number
  /** 自动镜像目标未装载（工作集）时的补装口；已装载/整库模式无动作 */
  mirrorTargetLoad?: (hostId: string, targetId: string) => void
  /**
   * **资产此刻的样子**（`view/asset-views.ts` 的 `assetViewOf`）。
   *
   * 为什么经事件表注入而不是让 `view` 直接拿资产库：`view` 不该知道字节存在哪
   * （IDB／库目录／云端），它只问「这份 hash 现在能不能画、URL 是什么」。
   * 装配层把同一个函数递给**所有**编辑器实例（正文／挂载区／查询／侧槽），
   * 于是「同一张图在四个视图里长得一样」是同一份答案的自然结果。
   *
   * ⚠️ 未接 ⇒ 行内资产一律画成 `unavailable` 占位（这是真相：这台宿主没有资产库），
   *    不退化成「缺失」——那会让用户去找一个根本没被查过的文件。
   */
  assetView?: (hash: string) => AssetView
  /**
   * **字节取不到时**（`<img>` 报错）的回落。默认直接问 `view/asset-views.ts`：
   * 索引里有一行不代表文件还在 —— 浏览器去取的那一刻才是真相。
   */
  onAssetError?: (hash: string) => void
  /**
   * **在空天格子里落笔**（复盘/单日/回收站）：装配层物化那一天并重装载。
   * 编辑器只报日期与空壳种类——「造块进库」是命令层的事，视图不写库。
   */
  shellWrite?: (date: string, place?: OpenAction, kind?: ShellCol['kind']) => void
  /**
   * **撤销/重做产出的 op**（装配层据此并进待落盘队列）。
   *
   * 为什么走事件表而不是让编辑器自己落盘：撤销的 op 与一次普通编辑的 op 是**同一种东西**
   * （都只是「每一格现在是什么」），而落盘的排期与批次归装配层
   * （`app/wiring/persistence.ts` 的 `pendingOps`）。
   *
   * ⚠️ 不接 ⇒ 撤销改了模型却没进盘（用户关掉应用、重开发现撤销没生效）。
   */
  undoOps?: (ops: readonly Op[]) => void
  /** 单主体屏根行封面：手势结束／键盘每步提交高度（装配层写回 `_cover.h`） */
  coverHeight?: (blockId: string, height: number) => void
  /** 单主体屏根行封面：手势结束／键盘每步提交垂直位置 0–100（装配层写回 `_cover.y`） */
  coverY?: (blockId: string, y: number) => void
  /** 封面来源不可用时的「设置封面」入口（装配层打开块配置） */
  coverConfigure?: (blockId: string, anchor: HTMLElement) => void
  /** 封面来源不可用时的「移除封面」入口（装配层清除 `_cover`） */
  coverClear?: (blockId: string) => void
}

/**
 * 一次编辑期开始前的快照（**只记正文**）。
 *
 * 地址不在这里：正文是描述，写它不改地址；地址只有「显式改名」一条写路径。
 * 旧实现连 `_alias` 一起记、在提交时改地址，于是每敲一次字都可能重命名一次。
 */
interface EditBase {
  id: string
}

/**
 * 浮层选中之后的**落点**（由触发字符那一栏决定，不由行决定）。
 *
 * · `ref`：正文里插一枚指向它的引用（缺省普通引用 / `'tag'` 行内标签 / `'obj'` 实例胶囊）；
 * · `newObj`：同一笔里建出标签块（缺则建）＋ 建一条住森林顶层的记录，再插指向记录的露面；
 * · `tag`：**只归类**——抹掉触发词、把标签写进本块的 `_tags`（行尾出 chip）。
 */
export type AcceptPick =
  /** `anchor` 只在别名点名时由浮层带上（见 `RowPick.page.anchor`）；主名路径不带，改名跟随。 */
  | { kind: 'ref'; to: string; label: string; flavor?: RefFlavor; anchor?: string }
  | { kind: 'newObj'; name: string; tagId: string }
  | { kind: 'newPage'; name: string }
  /** ⌥↵ 的另一条路：不建页，以查询词造一个普通块（宿主下一兄弟位）并插引用 */
  | { kind: 'newBlock'; name: string }
  /** 新标签是**目标**；三种键各给一个落点（默认 `assign` 块标签 / `⌥↵` `inline` 行内 / `⇧↵` `instance` 新实例） */
  | { kind: 'newTag'; name: string; action: 'inline' | 'assign' | 'instance' }
  /** 归类到已有对象：给 `id` 就直接按 id 写归属（页面/实例同笔补 `tag` 露面），不给才按名解析 */
  | { kind: 'tag'; name: string; id?: string }

/** 外层编辑器按宿主块寻址的镜像摆放控制器（ui 装配层注册，view 只读） */
export interface MirrorPlacementController {
  setReadOnly(on: boolean): void
  /** 当前镜像根是否收起（收起＝单元素框选态；展开＝普通块导航） */
  isCollapsed(): boolean
  /** 从外层邻行方向进入已展开镜像：1 来自上方落首行，-1 来自下方落末行；x 为原光标横坐标 */
  enterFrom(dir: -1 | 1, x?: number): boolean
  /** 捕获这一摆放此刻的焦点/框选态（没有焦点返回 null） */
  captureFocus?(): MirrorFocus | null
  /** 恢复这一摆放的焦点/框选态；失效目标返回 false */
  restoreFocus?(focus: MirrorFocus, opts: { focus: boolean }): boolean
  /** 清掉失焦时暂存的焦点快照（显式取消/离开后不再拿它） */
  forgetFocus?(): void
  /** 离开这一屏/页签时收掉瞬态视觉，不抢焦点 */
  suspendVisual?(): void
  /** 在镜像的最终源块下新建子块（供蓝框态 Shift+Enter 直接落到源块） */
  insertChildInSource?(): boolean
  /** 在这座岛的源子树里落光标（重做的落点在源里）；块不在这棵子树里返回 false */
  focusSource?(id: string, offset: number): boolean
}

export class BlockEditor {
  container: HTMLElement
  doc: Doc
  /** 共享数据 store；`marks`/`atoms`/`undo` 都是它的投影（getter 转发） */
  store: BlockStore
  /** 本视图装载的 root id（reload 时按 id 从 store 重新取；不持有拷贝） */
  viewRootIds: string[] = []
  /** 露面岛的宿主块 id（普通编辑器为空）；镜像宿主操作判据读它 */
  embedHostId?: string
  /** 镜像岛所属的外层编辑器（宿主行住在那台 doc 里） */
  embedOwner?: BlockEditor
  /** 展开镜像岛越界时交回外层摆放（只由自动镜像岛注入） */
  readonly leaveEmbedEdge?: (dir: -1 | 1, horizontal?: boolean) => boolean
  /** 外层编辑器按宿主块登记的镜像摆放控制器（同一 hostId 只在本编辑器内寻址） */
  private readonly mirrorPlacements = new Map<string, MirrorPlacementController>()
  /** 当前框选的自动镜像宿主 id（宿主内单个元素选中，非整行块选区） */
  mirrorSel: string | null = null
  /** 刚失焦时暂存的宿主 id：点页签/表面时浏览器先 blur 再 click，靠它带过那一下 */
  private mirrorSelRemembered: string | null = null
  /** 这次暂存是否来自指针手势（主动点走），用来区别于窗口/菜单失焦 */
  private mirrorRememberHadPointer = false
  private mirrorRememberCleanup: (() => void) | null = null
  /** 真实窗口失焦时暂存的蓝色元素框选（只等窗口重新激活恢复，应用内点走不算） */
  private mirrorWindowStash: Record<string, MirrorFocus> | null = null
  /** 宿主面的身体覆写（构造选项带走；不经各宿主 `wire` lambda 逐层转手） */
  readonly rowBodies?: RowBodyOverrides
  /** 这一份装载里要不要展开露面块的身体（默认 true；深度 1 镜像岛传 false） */
  readonly embedBodiesAllowed: boolean
  /** 这一台编辑器是不是自动镜像岛（只用于把 depth=0 页根行画成单行内联形态） */
  readonly autoMirrorAliasRoot: boolean
  /** 这一台编辑器是不是自动镜像岛（depth=0 源行块标只显式脸或圆点） */
  readonly mirrorIsland: boolean
  /** 这一台编辑器是不是露面镜像源块身体岛（Esc 正常退出清选中认它） */
  readonly mirrorBody: boolean
  /** 折叠镜像源块内 Esc：交回外层同一宿主的元素框选 */
  readonly returnEmbedMirror?: () => boolean
  log = new CommandLog()
  probe: Probe = {
    isComposing: false,
    compositionSeq: [],
    lastKey: null,
    lastCommand: null,
    keyTrace: [],
    traced: true,
  }
  /**
   * 行投影的调用计数（诊断探针）：`rowsCalls` 是调用次数，真正走没走
   * `visibleRows` 看 `treeProbe.visibleRowsCalls`——两者之间的差就是缓存命中的量。
   * 只有测试面读它（`window.__qua.perf`），产品逻辑不读。
   */
  readonly perfProbe = {
    rowsCalls: 0,
    rowsAllCalls: 0,
    /** 字段读取表重建次数（内容键入应为 0；标签声明/定义变更才 +1） */
    fieldTableBuilds: 0,
    /** `blockEl` 调用次数（每键应只随「问了几次」增长，不随库体量） */
    blockElCalls: 0,
    /** 行表全容器扫描次数（暖起来之后每键应为 0） */
    rowElScans: 0,
    /** 行表 miss 后的定向回退次数（只该在窗口外/里层岛行上出现） */
    blockElFallbacks: 0,
    /** `change` 回调总耗时/次数（装配层每次编辑通知都记一笔，诊断用） */
    changeCalls: 0,
    changeMs: 0,
    /** 其中 `renderDocks()` 占的毫秒数（回答「每键是不是还在重排侧槽」） */
    docksMs: 0,
    /** 滚动换窗回调（含换窗后的 scrollTop 还原/焦点还原）的总耗时 */
    scrollSyncCalls: 0,
    scrollSyncMs: 0,
  }

  /**
   * **可见行投影**（缓存/行索引/行位置/活块数）住 `./row-projection.ts`。
   *
   * 失效键与四个轴的判据见那里的模块注释；这里只持有并转发。
   * 抽成协作对象不是因为行数，而是因为「缝」：消费方只有渲染路径与上下文键，
   * 生命周期跟着装载的 Doc，且整块是 DOM-free 的——抽出来能直接单测。
   */
  readonly rowsProjection = new RowProjection({
    doc: () => this.doc,
    revisions: () => this.store,
    filter: () => this.rowFilter?.() ?? null,
    focused: () => this.ownFocus(),
    caret: () => this.caretBlock(),
    pinned: () => this.pinned,
    withBody: () =>
      this.events.viewBody !== undefined || this.events.automationBody !== undefined || this.events.defBody !== undefined,
    probe: this.perfProbe,
  })

  /** 当前装载的活块数（转发；诊断快照与上下文键读） */
  get docBlockCount(): number {
    return this.rowsProjection.blockCount
  }
  sel: Sel | null = null
  /**
   * 程序化选区投影的深度闸：>0 时 `syncSel` 不采纳 DOM 选区。
   *
   * 模型选区是权威，DOM Range 只是它在视窗内的表现。但 `container.focus()` 会让
   * 浏览器在正文里造一个临时光标（常在块首 0 位）并派发 selectionchange；若此刻
   * syncSel 把它读回模型，刚写好的模型选区就被覆盖 —— 单块页切回来光标跳到块首
   * 就是这一条（多块页因为紧随的落点把它盖回去而不显形）。
   * 用计数不用布尔：投影会嵌套（focusSelf → settleCaret → restoreSel → placeCaret）。
   */
  private selSyncGate = 0
  /** 最近一次 DOM 选区的方向，与模型选区两端绑定；换了选区键即失效 */
  private selDirection: { key: string; backward: boolean } | null = null
  /** 程序化把模型选区投影到 DOM 的这一段：DOM→模型同步让路，模型保持权威 */
  private projectingSel<T>(fn: () => T): T {
    this.selSyncGate++
    try {
      return fn()
    } finally {
      this.selSyncGate--
    }
  }
  /** 上一次被选中底色标记的行内原子（选区收起时逐个摘标记） */
  private selAtomEls = new Set<HTMLElement>()
  /** 引擎默认窗口化；仅诊断/对照可经 dev hook 临时关掉（不落盘） */
  virtualize = true
  radius = 12
  /** 这一屏已挂载的块 id（真字段在渲染协作对象里；装配层诊断与徽标读 size） */
  get mounted(): Set<string> {
    return this.render.mounted
  }

  /** 备注命中缓存（真字段在渲染协作对象里；AnnoHover 闭包读） */
  get annoSpans(): ReadonlyMap<string, readonly AnnoHitSpan[]> {
    return this.render.annoSpans
  }
  events: ViewEvents = {}

  /** 共享 undo 栈；depth/clear 与所有视图一致 */
  get undo(): UndoStack {
    return this.store.undoStack
  }


  /** 块拖拽：字段与落手逻辑在协作对象里，这里只是持有它 */
  readonly drag = new Drag(this)
  /** 剪贴板三味（正文／引用／剪切移动）与粘贴落点：没有自有状态，全部经本编辑器 */
  readonly clip = new ClipboardOps(this)
  /** 触发词三事（报浮层／抹字／落账）：没有自有状态，全部经本编辑器 */
  readonly triggers = new TriggerOps(this)
  /** 插入族（结构插入与行内原子插入）：没有自有状态，全部经本编辑器 */
  readonly insert = new InsertOps(this)
  /** 结构操作（拆/并/缩进/换位/多块拖/删/恢复/补空格）：见 `structure-ops.ts` */
  readonly struct = new StructOps(this)
  /** 块级选区（跨块整块选择）：字段与方法都在协作对象里，这里只是持有它 */
  readonly bsel = new BlockSelection(this)
  /** 块标签方向键导航：字段与 DOM 选中态都在协作对象里，这里只是持有它 */
  readonly tagNav = new TagNav(this)
  /** 渲染管线（画层＋备注画层）：字段与方法都在协作对象里；宿主保同名转发 */
  readonly render = new RenderOps(this)
  /** 换页／切视图（loadPage）代次：持续工作层（查找）据此在视图切换时清理 */
  viewEpoch = 0
  private viewListeners = new Set<() => void>()

  onViewChange(fn: () => void): () => void {
    this.viewListeners.add(fn)
    return () => {
      this.viewListeners.delete(fn)
    }
  }
  /**
   * **进入这次编辑时**那一行是什么（正文 ＋ 地址）。
   *
   * 为什么要有它：校验放在编辑边界，而离开那一刻正文已经被敲进去了 —— 要回滚就得知道
   * 「改名前」是什么。记在**第一次把 DOM 同步进模型之前**（`syncFromDom` 的第一笔），
   * 而不是聚焦那一刻：聚焦之后、第一次敲键之前，别处命令也可能合法地改过这一块，
   * 那不属于「这次编辑」，不该被回滚带走。
   */
  private editBase: EditBase | null = null
  /**
   * 这个编辑期里**有没有内容落进过模型**（见 `stampEdited`）。
   *
   * 为什么不在边界上「比内容」：编辑期的起点在**第一次落字之前**，落字那一刻
   * `syncFromDom` 会 `beginEdit` 重开一个编辑期 —— 等边界到来时「起点」早就等于
   * 此刻了，比较永远相等。真正要记的是「这段时间里写没写过」这一位。
   */
  /**
   * 这个编辑期里**被写过**的块：到边界时给它们记一次修改时间。
   *
   * ⚠️ 为什么是「按块 id 的集合」而不是一个布尔：编辑期会在**每一笔输入**上重开
   *    （`syncFromDom` → `beginEdit` → `rebase`），一个布尔标记会被那次重开清掉，
   *    于是边界永远看不到「写过」。块的粒度不受编辑期怎么切的影响。
   */
  private edited = new Set<string>()
  /**
   * 组合期写进模型、但当拍按规则不能重画的行。组合结束那一拍若 runs 已与模型相同，
   * 按这里补一次内容形状重画：不逐项列举空内容派生的 DOM 属性
   *（`data-hint`／`data-ph`／`data-divider-empty`／`marker-quiet`…），新增一种也不会漏。
   */
  private readonly contentRepaintPending = new Set<string>()
  /** 事件监听面：比 container 大一圈（点空白、拖拽落点都在它上面），见 `ViewOpts.blankArea` */
  blankArea: HTMLElement
  /** 真正露在屏幕上的那块：窗口化、换窗、定位都按它，不按 `blankArea` 的高度 */
  readonly port: ScrollPort
  /**
   * 这一面画不画段边的插入标记（＋）。
   * ⚠️ 公开：渲染层要按它决定**页/日记根行有没有标题-正文气口**（`data-title-gap`）
   *    与段尾槽里那颗＋，连离屏预量那条路径也要带上——否则量出来的行高会比真行短 16px。
   */
  readonly allowInsertMarks: boolean
  /** 行首选择槽（查询视图的批量面；省略＝不画） */
  readonly rowSelection?: { has: (id: string) => boolean }
  /** 关掉的实例不许删装载根；协作对象 `StructOps.remove` 也要读它 */
  allowRootRemove: boolean
  /** 删空窗口时补一块空块；协作对象 `StructOps.remove` 也要读它 */
  rootRemoveFill: boolean
  /** 结构动作的可寻址层（见 `ViewOpts.structuralScope`）；协作对象也读它挡结构粘贴（ClipboardOps.moveClipboardRun） */
  structuralScope: 'document' | 'roots'
  /** 只改内容、不做结构写（见 `ViewOpts.noStructure`） */
  readonly noStructure: boolean
  /** 段的排列（视图配置；`data-layout` 供 CSS 选择，见 `setLayout`）；装配层按它挡住只属单列的行为 */
  private _layout: SecLayout = 'column'
  /**
   * **这一屏的呈现**（`outline`／`document`）：只由「中心聚焦面 ＋ 单根」派生。
   *
   * 文档模式不是视图、不改 `_style`：它只换外壳、宽度、缩进与新块默认。
   * `data-presentation` 写在 `#editor` 上（离屏预量会复制这个属性，量到同一套 CSS）。
   */
  private _presentation: 'outline' | 'document' = 'outline'
  private _readOnly = false
  get presentation(): 'outline' | 'document' {
    return this._presentation
  }
  /** 只读呈现（侧槽焦点卡等）：宿主不可编辑，正文交互仍可点 */
  get readOnly(): boolean {
    return this._readOnly
  }
  setReadOnly(on: boolean): void {
    if (this._readOnly === on) return
    this._readOnly = on
    this.container.contentEditable = on ? 'false' : 'true'
    this.container.toggleAttribute('data-readonly', on)
    if (on) {
      const active = document.activeElement
      if (active instanceof HTMLElement && this.container.contains(active)) active.blur()
    }
    for (const placement of this.mirrorPlacements.values()) placement.setReadOnly(on)
  }
  /**
   * **正文标题的屏幕偏移**：H1 只属于聚焦根自己（根行 `_style:h` 时偏移 0，后代
   * 祖先计数已含根）；其余标题从 H2 起（偏移 1）。文档模式与大纲同一条规则。
   * 每次都从活块现读——根被改成／改离标题时偏移当场跟着翻，不留一份会过期的副本。
   */
  get headingOffset(): number {
    const root = this.doc.focusRootId
    return headingOffsetForRoot(root !== undefined ? this.store.find(root) : undefined)
  }
  /** 复盘的空天格子（纯视图兜底，不进库）；换页／换形态即清空。渲染协作对象画格子时读它 */
  shells: readonly ShellCol[] = []
  get layout(): SecLayout {
    return this._layout
  }
  /**
   * **写入事务入口**（装配层注入，见 `Run`）。
   *
   * 唯一的模型写入口：模型变化只有一个宣布者，就在事务的出口。
   * 这里不再是 `undefined` 可省——省掉就意味着那条路径没有宣布者（静默漏通知）。
   */
  write: Run
  /** 面包屑的就地展开／逐层收起；见 `ViewOpts` */
  private readonly onExpandContext: ViewOpts['onExpandContext']
  /** 展开根的「收起上下文」回调；渲染协作对象画那颗按钮与算行头时读它 */
  readonly onContextBack: ViewOpts['onContextBack']
  /** 分段大纲的组头翻折叠；见 `ViewOpts` */
  private readonly onGroupToggle: ViewOpts['onGroupToggle']
  /** 行身体（露面／查询）的挂载与回收，都在协作对象里 */
  readonly embeds: EmbedBodies
  /** 这一面是不是「一屏就是这一块」的聚焦面（见 `ViewOpts.focusSurface`） */
  readonly focusSurface: boolean
  readonly isJournalFeed?: () => boolean
  readonly showDocInfo?: () => boolean
  /** 空块占位（见 `ViewOpts.emptyPlaceholder`；省略＝默认）；渲染协作对象画行时读它 */
  readonly emptyPlaceholder: string | undefined
  /**
   * **字段读取表**（懒建）：判「这块有没有这一栏」要看标签声明，逐块现建要扫两趟森林。
   *
   * 失效凭据与行派生共用 `deriveStamp` 一份（含装载代次：不经事务的工作集补块
   * 也推进它）。**正文写入不失效**——它不改标签声明与定义；从前每次 `write` 都置空，
   * 等于每键重扫两趟全库（探针只数 flatten/locate，看不见这两趟）。
   */
  fieldTableCache: { stamp: DeriveStamp; table: FieldTable } | null = null
  /**
   * **本编辑器自己的行元素**（blockId → 这一行在这一屏的 `.blk`）。
   *
   * 渲染路径在挂行/换行时增量维护（`renderRows`／`renderBlock`／`rebuildWith`／
   * `applyWindow`），`blockEl` 从「每次 querySelectorAll 全容器」变成 O(1) 查表。
   * `null` ＝ 还没有人挂过（或刚 dispose）：第一次 `blockEl` 做一次全容器扫描，
   * 之后一直走表。
   *
   * 只收**本编辑器**的行：嵌入身体的里层行是另一台编辑器的岛，由那台自己维护。
   * 表里没有的 id 就是「这一行不在这一屏」——虚拟化下窗口外的块也就该是这个答案。
   */
  private rowEls: Map<string, HTMLElement> | null = null
  /** 当前动作的撤销捕获袋：`write` 的每个事务都会把出口捕获并进来（一次动作可能拆成多笔） */
  private entryCap: UndoCapture | null = null
  /** 当前动作开始时的选区（撤销后回到这里） */
  private entrySel: Sel | null = null
  /**
   * 撤销条目的**嵌套深度**：复合命令可以用 `App.runGroup` 包住一组编辑器方法，
   * 而后者自己也会 `begin/finish`。只有最外层真正开袋／落条目；内层并入外层。
   */
  private entryDepth = 0
  /**
   * **命令分组深度**（`runGroup` 开的嵌套）。它是 `entryDepth` 的授权来源：
   * 只有分组内层的 begin 才是合法的嵌套；分组外的 depth > 0 一律是「上一笔出口漏了
   * finish」——那是实现 bug，必须在下一次动作开始前收口，否则深度永久留下，
   * 此后所有编辑都记不进撤销栈（⌘Z 看着还能用，只是停在旧条目上）。
   */
  private entryGroupDepth = 0
  /** 内核模式下当前动作在宿主账本里的 action id（无则 null） */
  private remoteAction: string | null = null
  private relationsPending = false
  private relationsTimer: number | null = null
  /** store 订阅与事件绑定的卸载函数（`dispose` 用；视图被移除后不该继续收通知） */
  private readonly offStore: () => void
  private readonly unbind: () => void
  private readonly annoHover: AnnoHover

  constructor(o: ViewOpts) {
    liveEditors.add(this)
    this.container = o.container
    this.blankArea = o.blankArea ?? o.container
    this.port = new ScrollPort(o.container, () => this.blankArea)
    this.allowInsertMarks = o.allowInsertMarks !== false
    this.rowSelection = o.rowSelection
    this.allowRootRemove = o.allowRootRemove !== false
    this.rootRemoveFill = o.rootRemoveFill !== false
    this.rowBodies = o.rowBodies
    this.structuralScope = o.structuralScope ?? 'document'
    this.noStructure = o.noStructure === true
    // 写入口不再无条件作废字段表：正文写入不碰标签声明/定义，缓存键是修订号＋索引身份
    this.write = (fn, source, opts) => {
      // 发起写的编辑器就是自己（见 `Run` 的 source 口径）：不注入的话，装配层的
      // 「活动编辑器」兜底会把跨表面的一笔写记到别的编辑器头上，那台就跳过重画，
      // 界面停在拖拽前。
      const task = (tx: Tx) => {
        const edit = withCardTagCleanup(this, tx)
        const r = fn(this.noStructure ? lockedTx(edit) : edit)
        this.struct.keepWritableSlots(tx)
        return r
      }
      try {
        const undo: KernelUndo | undefined = remoteUndoBackend
          ? this.remoteAction
            ? { mode: 'action', action: this.remoteAction, ...(this.entrySel ? { sel: this.entrySel } : {}) }
            : { mode: 'entry', kind: 'other', ...(this.sel ? { sel: this.sel } : {}) }
          : undefined
        const r = o.write(task, source ?? this, {
          ...opts,
          ...(undo ? { undo } : {}),
          /**
           * 事务出口的捕获并进**当前动作**的袋子：一次结构动作可能拆成几笔写，
           * 而撤销要把它们当成一步（`mergeCapture`：before 留第一次、after 用最后一次）。
           */
          capture: (u) => {
            this.entryCap = this.entryCap ? mergeCapture(this.entryCap, u) : u
          },
        })
        // 模型写了 ⇒ 备注标记可能要跟上（内容变了锚跟着动、锚本身被增删）
        this.scheduleAnnoPaint()
        return r
      } catch (e) {
        // 结构闸：整笔回滚（`kb.tx` 已回滚）并回报「没写成」——调用方按 falsy 走 abort 分支
        if (e === STRUCTURE_REFUSED) return undefined as never
        throw e
      }
    }
    this.onExpandContext = o.onExpandContext
    this.onContextBack = o.onContextBack
    this.onGroupToggle = o.onGroupToggle
    this.embeds = new EmbedBodies(this, o.embedBodies !== false)
    this.embedBodiesAllowed = o.embedBodies !== false
    this.autoMirrorAliasRoot = o.autoMirrorAliasRoot === true
    this.mirrorIsland = o.mirrorIsland === true
    this.mirrorBody = o.mirrorBody === true
    this.returnEmbedMirror = o.returnEmbedMirror
    this.focusSurface = o.focusSurface === true
    this.isJournalFeed = o.isJournalFeed
    this.showDocInfo = o.showDocInfo
    this.emptyPlaceholder = o.emptyPlaceholder
    this.embedHostId = o.embedHostId
    this.embedOwner = o.embedOwner
    this.leaveEmbedEdge = o.leaveEmbedEdge
    this.doc = o.doc
    this.shells = o.shells ?? []
    this.setLayout(o.layout ?? 'column')
    /**
     * **冷启动也必须有 root id**。
     *
     * 冷启动走的是构造参数（`doc: { roots: bootRoots }`），不经过 `loadPage()`；
     * 空 id 列表会让第一次 `reloadFromStore()`（undo 或别的视图 `touch`）把
     * `doc.roots` 重载成空 ——正文看起来被清空了，而块其实还在 store 里。
     */
    this.viewRootIds = o.doc.roots.map((b) => b.id)
    this.store = o.store ?? new BlockStore(o.doc.roots)
    // 冷启动也是一次装载（走构造参数，不经过 `loadPage`）⇒ 聚焦位同样按形状给上
    this.syncFocusRoot()
    this.offStore =
      o.autoReload === false
        ? () => {}
        : this.store.subscribe((source?: unknown, ids?: readonly string[], structural?: boolean, relations?: RelationDelta, reacted?: boolean) => {
            /**
             * **引用目标的角标与反链读数**：事务出口已经算好了改前/改后差异。
             * 这一条必须先于「自己的编辑」早退——发起者同样需要重画目标行。
             */
            if (relations) {
              this.applyRelationDelta(relations)
              // 显示名传播先于「自己的编辑」早退：发起者/冻结态宿主同样要即时刷新依赖行；
              // 镜像/投影宿主行不换 DOM，岛内由标题订阅与行内补丁更新
              if (relations.labelSources && relations.labelSources.length > 0) this.renderLabelSources(relations.labelSources)
              if (
                relations.labelTargets &&
                relations.labelTargets.length > 0 &&
                (!isOwnEdit(source, this) || this.reloader.frozen())
              ) {
                this.renderLabelTargets(relations.labelTargets)
              }
            }
            /**
             * 发起编辑的视图自己已经渲染过；其他视图按 root id 从 store 重取（共享对象，不拷贝块数据）。
             *
             * 例外是**自动化反应**：规则与用户的写共用一笔事务，但规则写出的块／格子
             * 不是发起者画过的（例如挂标签触发「在目标下插模板」）。按 source 早退会让
             * 那些块停在模型里、屏幕上看不见，直到下一次重开。`reacted` 说的就是这件事。
             */
            if (isOwnEdit(source, this) && reacted !== true) return
            /**
             * **派生栏装载穷尽只宣布「待定已解」**：变化的只是这些宿主行的待定格
             * （汇总的「—」）。定点重画那几行，不整页重排——整页重排会换掉段壳、
             * 把段尾挂载区搬家并重播到达淡入，用户看到的就是面板闪好几下。
             */
            if (source === REFS_SETTLED_SOURCE) {
              if (ids && ids.length > 0) {
                const dom = document.getSelection()
                for (const id of ids) {
                  if (!this.rowOf(id)) continue
                  const rowEl = this.blockEl(id)
                  const active = document.activeElement
                  // 正在这几行里输入/划选的行不换 DOM（下一拍自然重画）
                  if (rowEl && ((active && rowEl.contains(active)) || (dom?.anchorNode && rowEl.contains(dom.anchorNode)))) continue
                  this.renderBlock(id)
                }
              }
              return
            }
            /**
             * **结构变化走保留锚点的整页重画**（见 `reloadStructural`）：树变了，行集合
             * 本身变了，「按 id 换几行」挂不上新行。它必须当场传播——别的露面停在旧形状
             * 的样子是「改了树，另一处不变，失焦才跳」。
             */
            if (structural) {
              /**
               * **里层编辑岛发起的结构写入**：岛只是本编辑器 DOM 里的一个渲染面，
               * 它自己已经把新行画好了。能按行增量归位（包括「本编辑器可见行根本没变」
               * ——变化藏在视图身体里）就不整页重建：整页清空会把正在编辑的岛连根摘下，
               * 焦点交给 body 再请回来、hover 断一帧，折叠三角和卡片动作都重播淡入。
               * 不能增量时才退回结构重载。
               */
              if (this.islandSource(source) && this.render.reconcileRows()) return
              this.reloadFromStore(true, ids, true)
              return
            }
            /**
             * **冻结时仍按 id 画那几行**：别的视图改的正是屏幕上这些行，整片重排会打断
             * 里层编辑岛里的事，但只换那一行不碰结构。组合期例外——连那一行也不换
             * （输入法的预编辑串挂在它的文本节点上）。
             */
            if (!this.probe.isComposing && !inputSession.isComposing && this.reloader.frozen() && ids && ids.length > 0) {
              for (const id of ids) this.renderBlock(id)
            }
            this.scheduleAnnoPaint()
            this.reloader.touch(ids)
          })
    this.container.setAttribute('contenteditable', 'true')
    this.container.setAttribute('spellcheck', 'false')
    const offEvents = this.bind()
    const offScroll = this.bindScrollSync()
    const offResize = this.bindViewportResize()
    this.unbind = () => {
      offEvents()
      offScroll()
      offResize()
    }
    this.annoHover = new AnnoHover({
      container: this.container,
      spans: () => this.annoSpans,
      quiet: () => this.composingNow() || this.reloader.pointerDownNow(),
      textOf: (blockId, annoId) => this.annoNoteText(blockId, annoId),
      onHot: (hit) => this.paintAnnoHot(hit),
    })
    this.renderAll()
  }

  /** 从文档里摘掉这个视图：退订 store、卸掉事件（否则游离容器还会继续被重画） */
  dispose(): void {
    this.viewEpoch++
    liveEditors.delete(this)
    this.clearMirrorSelection()
    this.tagNav.dispose()
    this.mirrorPlacements.clear()
    if (this.rowFilterRepaintTimer !== null) window.clearTimeout(this.rowFilterRepaintTimer)
    this.rowFilterRepaintTimer = null
    this.rowEls = null
    this.embeds.disposeAll()
    this.offStore()
    this.unbind()
    this.reloader.dispose()
    this.annoHover.dispose()
    this.render.disposeAnnoPaint()
    this.render.disposeMountObserver()
  }

  /**
   * **聚焦根随装载形状重算**。
   *
   * 为什么是「装载形状」而不是「哪个入口调的」：点块标 zoom、打开页、翻日单日、
   * 单根查询块都只是「把一批根塞进中心」，形状相同 ⇒ 行为该相同；日记流（多段）
   * 里收起某一天只是收起那一天，不该被这条豁免。
   *
   * @param keepChoice `true` ＝ 这一屏只是**重取同一批根**（`reloadFromStore` 那种）：
   *   根没变就保留用户刚才的折叠选择（否则他刚折的那一下会在下一次重画时被悄悄展开）；
   *   根变了（形状变了）仍然按新的装载给上。`false` ＝ 新的一次装载，一律重新给上。
   */
  private syncFocusRoot(keepChoice = false): void {
    if (!this.focusSurface) {
      delete this.doc.focusRootId
      delete this.doc.focusRootOpen
      this.syncPresentation()
      return
    }
    const root = focusRootOf(this.doc.roots)
    if (!root) {
      delete this.doc.focusRootId
      delete this.doc.focusRootOpen
      this.syncPresentation()
      return
    }
    const same = this.doc.focusRootId === root
    this.doc.focusRootId = root
    if (!keepChoice || !same) this.doc.focusRootOpen = true
    this.syncPresentation()
  }

  /**
   * **文档模式在这里派生**：中心聚焦面 ＋ 装载只有一个根 ＋ 这个根 `_docMode`
   * ＋ 它没有激活的非大纲视图。
   *
   * 只改 `#editor[data-presentation]`，不碰行数据；离屏预量的临时容器会复制
   * 这个属性，所以量到的行高与真行一致。父级大纲／侧槽／镜像／多根日记流没有
   * `focusSurface`，永远停在 `outline`。
   */
  private syncPresentation(): void {
    let next: 'outline' | 'document' = 'outline'
    const id = this.focusSurface ? this.doc.focusRootId : undefined
    const root = id !== undefined ? locate(this.doc, id)?.block : undefined
    if (root && docModeOf(root) && activeView(root) === null) next = 'document'
    this._presentation = next
    this.container.dataset.presentation = next
    // 聚焦到文中某一块时仍是资料库的文档
    const top = this.doc.roots.length === 1 ? indexPathOf(this.store.index, this.doc.roots[0]!.id)[0] : undefined
    if (isLibraryDoc(top)) this.container.dataset.library = '1'
    else delete this.container.dataset.library
  }

  /* ------------------------------------------------------------ 快照 */

  /**
   * **开始一个撤销条目**：清空捕获袋，并记下这一笔之前的选区。
   *
   * 之后的每次 `write` 都会把事务出口的捕获并进来 —— 不再有「取整片森林快照」这一步。
   *
   * ⚠️ **分组外出现未收口的上一笔** ⇒ 先把它收掉再开新的。这是实现 bug 的自愈：
   *    某个出口漏了 `finish` 时，若继续把深度留在 1，之后所有 begin/finish 都只
   *    在 1↔2 之间往返，`undo.record` 永远不再被调用。自愈会把它当作一条独立
   *    `other` 条目落下（写过的内容仍可撤销），并留一条开发期警告；正常路径不该看到它。
   */
  beginUndoEntry(entrySel?: Sel | null): void {
    if (this.entryDepth > 0 && this.entryGroupDepth === 0) {
      console.warn('[editor] previous undo entry was not finished; closing it before the next action')
      while (this.entryDepth > 0) this.finishUndoEntry('other')
    }
    this.entryDepth++
    // 内层并入外层：只有最外层能重置捕获袋（否则复合命令会把外层的 before 冲掉）
    if (this.entryDepth > 1) return
    this.entryCap = null
    // 块选区态动作前 `this.sel` 为空（没有文本光标）：调用方可显式给撤销后该还原的落点。
    this.entrySel = entrySel !== undefined ? entrySel : (this.mirrorEntryAnchor() ?? this.sel)
    this.remoteAction = remoteUndoBackend ? remoteUndoBackend.begin() : null
  }

  /**
   * 蓝框与首尾格没有文本选区，撤销条目却必须记得「从哪儿出发」：落点记成宿主行，
   * 撤销时由 `undoRedoStep` 还原成蓝框。镜像岛自己没有光标时（蓝框 ⇧↵ 在源里建子块）同理。
   */
  private mirrorEntryAnchor(): Sel | null {
    if (this.bsel.hasBlockSelection()) return null
    const host =
      this.mirrorSel !== null && this.isMirrorAtomicRow(this.mirrorSel)
        ? this.mirrorSel
        : (this.mirrorHostOfChromeFocus() ?? (this.mirrorBody && this.sel === null ? (this.embedHostId ?? null) : null))
    return host === null ? null : { aBlock: host, aOff: 0, hBlock: host, hOff: 0 }
  }

  /**
   * 当前的「一批目标」：块选区优先，其次跨块文字选区覆盖的可见块；没有选区返回空。
   * 单块/光标落点由调用方另取（`pasteTarget` 等）——这里只回答「多选」这一档。
   * 取**全部选中/覆盖的行**（含父子）：贴标签是逐块归属写，不能只落最上层根。
   */
  selectionTargetIds(): string[] {
    return selectionTargetsOf(this.bsel, '', { allRows: true })?.ids ?? []
  }

  /**
   * **开一个命令分组**：组内所有动作共用一个撤销条目（`runGroup` 用）。
   *
   * 与裸 `beginUndoEntry` 的区别只有一位：分组内的嵌套 begin 是合法的。
   * 非分组路径若开始嵌套，说明上一笔漏了 finish —— 见 `beginUndoEntry` 的自愈。
   */
  beginUndoGroup(): void {
    // 先按**顶层动作**开袋：若上一笔漏了 finish，这里必须先自愈；
    // 反过来先加分组深度会让自愈条件（groupDepth === 0）恒假，泄漏被带进新分组。
    this.beginUndoEntry()
    this.entryGroupDepth++
  }

  /** 收一个命令分组；最后一步落入组条目（与 `finishUndoEntry` 同语义） */
  endUndoGroup(kind: UndoKind): void {
    if (this.entryGroupDepth > 0) this.entryGroupDepth--
    this.finishUndoEntry(kind)
  }

  /**
   * 装配层事务入口（runTx / 属性写）产出的捕获，在显式分组内并进当前条目。
   * 返回 true＝已经接管，调用方不要再单独 record；不在分组内返回 false（保持单步语义）。
   */
  absorbGroupedCapture(u: UndoCapture): boolean {
    if (this.entryGroupDepth === 0 || this.entryDepth === 0) return false
    this.entryCap = this.entryCap ? mergeCapture(this.entryCap, u) : u
    return true
  }

  /** 放弃一个分组（候选取消：预编辑串已回滚，不该留下撤销步） */
  abortUndoGroup(): void {
    if (this.entryGroupDepth > 0) this.entryGroupDepth--
    this.abortUndoEntry()
  }

  /**
   * **放弃当前动作的撤销条目**：只退一层深度，不落条目。
   *
   * 用于「校验失败 / 零写」的出口：这些路径不该留下一条空条目，更不该让深度挂着。
   * 与 `finishUndoEntry` 的分工：finish 是「动作成功，收下捕获」；abort 是「动作没发生」。
   * 嵌套内层的 abort 只退一层（与外层共用捕获袋），到 0 时丢弃捕获。
   */
  abortUndoEntry(): void {
    if (this.entryDepth === 0) return
    this.entryDepth--
    if (this.entryDepth > 0) return
    if (remoteUndoBackend && this.remoteAction) {
      const action = this.remoteAction
      this.remoteAction = null
      remoteUndoBackend.abort(action)
    }
    this.entryCap = null
    this.entrySel = null
  }

  /**
   * **收尾一个撤销条目**：把这一动作里所有事务的捕获交给撤销栈。
   *
   * `capture === null`（这一段没有开过事务）⇒ 不新建条目；合并窗口由栈判。
   *
   * 配对规则：有 `begin` 就按深度退；**没有配对的 `finish`**（历史上有些行内编辑
   * 在调用方已经开袋的情况下只调 finish）按老行为直接落条目，不静默吞掉。
   *
   * `standalone` 见 `UndoEntry.standalone`：粘贴这类原子动作要独占一步，
   * 否则「打了几个字紧接着粘贴」会退成同一步。
   */
  finishUndoEntry(kind: UndoKind, at = Date.now(), opts: { standalone?: boolean } = {}): void {
    if (this.entryDepth > 0) {
      this.entryDepth--
      if (this.entryDepth > 0) return
    }
    if (remoteUndoBackend && this.remoteAction) {
      const action = this.remoteAction
      const sel = this.entrySel
      this.remoteAction = null
      this.entryCap = null
      this.entrySel = null
      remoteUndoBackend.finish(action, kind, sel, opts)
      return
    }
    this.undo.record(this.entryCap, this.entrySel, kind, at, opts)
    this.entryCap = null
  }

  /**
   * 字段读取表（懒建；失效轴见 `fieldTableCache`）。
   *
   * 判「这块是不是任务」要看**标签声明**（`#任务` 用 `declareField` 把这一栏给到成员），
   * 而逐块现建要扫两趟森林 ⇒ 一张表摊到整屏／整条命令上。
   */
  // 协作对象 `InsertOps` 插待办时也要判「是不是已经是任务」；可见性为它放宽
  fieldTable(): FieldTable {
    const store = this.store
    const c = this.fieldTableCache
    if (c !== null && store.matchesDeriveStamp(c.stamp)) return c.table
    const table = fieldTableOf(store.blocks)
    this.perfProbe.fieldTableBuilds++
    this.fieldTableCache = { stamp: store.deriveStamp(), table }
    return table
  }

  /**
   * 从 store 重取本视图的 roots（按 id），并重渲染。
   * 不拷贝块数据：`doc.roots` 里就是 store 里的活块。
   *
   * @param structural `true` ＝ 这批变化改了树的形状（插入/移动/删块）：走
   *   **保留锚点的整页重画**（`reloadStructural`）——行集合本身变了，「按 id 换几行」
   *   挂不上新行；并且**绕过「里层编辑岛有人」的冻结**：其他露面必须当场跟上，
   *   「改了树、另一处失焦才变」就是那条旧路径的样子。
   *
   * ⚠️ 其他视图收到 `touch` 时调用；不触发 `events.change`（否则会回写成“编辑”）。
   */
  reloadFromStore(restoreSelection = true, ids?: readonly string[], structural = false, force = false): void {
    if (structural) {
      this.reloadStructural(force)
      return
    }
    /**
     * **冻结时不换 DOM**：组合期，或里层的编辑岛里正在发生别的事。
     * 组合期连「按 id 画一行」也不做——预编辑串就挂在那一行的文本节点上（见 `deferWhileComposing`）；
     * 其余冻结情形可以按 id 换那几行，结构重排记成欠账。
     */
    if (this.reloader.frozen()) {
      if (!this.probe.isComposing && !inputSession.isComposing && ids && ids.length > 0) for (const id of ids) this.renderBlock(id)
      this.scheduleAnnoPaint()
      this.reloader.touch()
      return
    }
    this.applyFreshRoots()
    // 焦点只算**本视图自己的**（里层编辑器是独立编辑岛，不是「我在编辑」）
    const focused = restoreSelection && this.ownFocus()
    this.renderAll()
    if (focused) this.restoreSel()
  }

  /** 重取 roots ＋ 换 `doc`（折叠表／`viewRootId` 的口径与非结构路径一致；见 `reloadFromStore`） */
  private applyFreshRoots(force = false): void {
    const roots = this.viewRootIds
      .map((id) => this.store.find(id))
      .filter((b): b is Block => Boolean(b))
    /**
     * **根没变就复用同一份 doc**：后台装载／查询刷新这类重取，roots 与视图字段都
     * 没变——换一份新 doc 会让「保留行」的重画快路（`holdRows` 按 doc 同一性对账）
     * 把整屏当「装载形状变了」全量重建，读作一次无意义的闪。共享对象是同一份
     * （`store.find` 直达），序列相同就是同一棵树。
     *
     * ⚠️ 结构变化例外：插入/搬走子块后根 id 不变、但 `store.find` 给的是换了子树的
     * 新对象；只比 id 会把旧 doc 留在屏上，直到用户聚焦那一栏才换掉（真踩过：
     * 刚开右槽时 EPUB 摘录不在卡里，点一下才长出来）。结构口径一律 force 换 doc。
     */
    const same =
      roots.length === this.doc.roots.length && roots.every((b, i) => b.id === this.doc.roots[i]?.id)
    if (same && !force) return
    /**
     * 折叠表／面包屑属于**这一份文档**（视图各带各的），换 roots 时原样保留。
     *
     * `viewRootId` 不同：它是**从模型派生的**（`activeView(根)`），所以每次重取 roots 都重算一遍。
     * 不重算的后果是「撤销一次切视图，模型回到表格、屏幕还停在大纲」——
     * 而那正是 ⌘Z 最该表现对的地方。
     * ⚠️ 其余字段用展开带过去：逐字段列举漏过一次（漏的正是 `viewRootId`）。
     */
    const only = roots.length === 1 ? roots[0] : undefined
    this.doc = { ...this.doc, roots }
    /**
     * 露面块**从不**当整屏的视图根：它自己的身体由那一行画（见 `ViewEvents.embedBody`）。
     * 让它当视图根会得到两个宿主（段尾一个、身体一个）——同一张表画两遍。
     */
    if (only && activeView(only) && !isEmbedBlock(only)) this.doc.viewRootId = only.id
    else delete this.doc.viewRootId
    // 同一批根的重取：保留用户在聚焦期间显式折的那一下（否则每次 store 变动都会弹开）
    this.syncFocusRoot(true)
  }

  /**
   * **结构变化的重装：保留锚点行的整页重画。**
   *
   * 与文本路径的两处不同：
   *   · **绕过「里层编辑岛有人」的冻结**（`nestedEditorActive`）——镜像里建了一个块，
   *     源那一处要**当场**长出来；这正是旧路径的样子（冻结记欠账，失焦才补）要修的病。
     *   · 组合期／指针按下仍然尊重：预编辑串冻成正文、正被按的按钮被搬走，都是比
     *     「晚一拍重画」更糟的事故 ⇒ 记欠账（`pendingStructural`），解冻后按结构口径补。
   */
  private reloadStructural(force = false): void {
    if (!force && (this.probe.isComposing || inputSession.isComposing || this.reloader.pointerDownNow())) {
      this.reloader.touch(undefined, true)
      return
    }
    // 锚点要按**换 doc 之前**的那份树解析（要拿它旧的 parent 对比）
    const anchor = this.resolveAnchorRow()
    this.applyFreshRoots(true)
    this.render.renderAllPreservingAnchor(anchor)
    // 模型选区指向的块被这次结构变化删掉/移出本屏时作废——留着旧 id 会让后续命令
    // 对不存在的位置做替换，也会让跨块覆盖的淡底继续按旧范围算。
    if (this.sel) {
      const alive = new Set(flatten(this.doc).map((b) => b.id))
      if (!alive.has(this.sel.aBlock) || !alive.has(this.sel.hBlock)) {
        this.sel = null
        document.getSelection()?.removeAllRanges()
        this.events.selChange?.()
      }
    }
    if (this.ownFocus() && this.sel) this.restoreSel()
    this.scheduleAnnoPaint()
    /**
     * 可见性兜底：外部结构变化把光标块移出了本视图 ⇒ 回源。只对**正在这台编辑器里
     * 输入**的人兜底——别人留档的旧光标不该拖着屏幕跳。
     */
    this.ensureCaretVisible(undefined, true)
    this.settleCaret()
  }

  /**
   * **输入锚点所在的行**（本编辑器名下的那颗 `.blk`）的 id。
   *
   * 锚点来自输入会话（浮层/里层编辑器的锚点都可能嵌在本容器里）；从锚点向上找
   * 最近的行时，**只认「岛根与本编辑器相同」的那一颗**：露面行的身体是另一台编辑器
   * （另一个岛），里层的源行不属于本编辑器——保留它不会保住外层的宿主行。
   * 锚点解析不出行（锚点就是容器自己等）⇒ 退回光标所在的行。
   *
   * ⚠️ 只交 id，不交 parent：解析发生在**写入之后**，从模型拿到的 parent 必然是
   *    新位置——拿它判「锚点行自己被搬走了」永远判不出来（「旧位置」的唯一持有者
   *    是渲染层的上次渲染表，见 `renderAllPreservingAnchor`）。
   */
  private resolveAnchorRow(): string | null {
    const anchor = inputSession.anchorEl
    let el: HTMLElement | null = null
    if (anchor && this.container.contains(anchor)) {
      const own = this.container.closest<HTMLElement>(`[${EDIT_ISLAND_ATTR}]`)
      let node: HTMLElement | null = anchor
      while (node && node !== this.container) {
        if (node.classList.contains('blk') && node.dataset.blockId && node.closest(`[${EDIT_ISLAND_ATTR}]`) === own) {
          el = node
          break
        }
        node = node.parentElement
      }
    }
    if (!el) el = this.sel?.aBlock ? this.blockEl(this.sel.aBlock) : null
    const id = el?.dataset.blockId
    if (!id) return null
    return locate(this.doc, id) ? id : null
  }


  /**
   * **光标落在了本视图看不见的块上 ⇒ 回源**（`events.focusSource`，装配层接了才生效）。
   *
   * @param id 要查的那一块（缺省 ＝ 当前光标块）。
   * @param gated `true` ＝ 只对「正在这台编辑器里输入」的人生效：重装路径带来的检查
   *   不该被别的视图留档的旧光标触发（那会拖着屏幕乱跳）；结构动作自己的收尾
   *   （`structTail`／`loadPage` 带了落点）是无条件的——动作刚发生，光标就是用户的注意力。
   */
  private ensureCaretVisible(id?: string | null, gated = false): void {
    const target = id ?? this.caretBlock()
    if (!target || locate(this.doc, target)) return
    if (gated && inputSession.editor !== this && !this.ownFocus()) return
    this.events.focusSource?.(target)
  }

  /**
   * 焦点是不是落在**本实例的编辑宿主**上。
   *
   * ⚠️ 不能用 `container.contains(activeElement)`：挂载区／查询视图的编辑器是
   *    **独立的编辑岛**，它们的 DOM 也在这个容器里面。按「含在里面」算，
   *    本视图会以为自己有焦点，于是 `restoreSel()` 把光标从里层抢回来（实测：
   *    点挂载区里的行，插入点立刻跳回正文）。
   */
  /**
   * **键盘光标面**是不是在编辑区里（严格等于容器）。
   *
   * 与 `ownFocus()` 不是一回事：那个回答「焦点在不在这一屏里」（属性输入框、下拉、按钮、
   * 里层编辑岛都算），这个回答「这一键该不该按编辑器导航处理」。块选区是**全局**状态
   * （点进输入框它也还在），所以它会喂两处闸，因为两条路的 `when` 精度不同：
   * · 块选区的键（⌫／Tab／Esc／↑↓…）走 ctx `blockSelectionKeys`，闸在**派发**那一步；
   * · 文本态方向键还要在 `moveAdjacentBlock` 开场确认光标属于正文，不能从里层编辑岛抢走光标。
   * 两处读的是**同一个判据**（这个方法），不各算一份。
   */
  ownsCaretSurface(): boolean {
    return document.activeElement === this.container
  }

  ownFocus(): boolean {
    const active = document.activeElement as HTMLElement | null
    if (!active) return false
    if (active === this.container) return true
    if (!this.container.contains(active)) return false
    // 焦点在**另一个编辑宿主**的子树里（挂载区、露面行的身体）⇒ 不算「本视图在编辑」
    return !active.closest(`[${EDIT_ISLAND_ATTR}]`) && !active.isContentEditable
  }

  /**
   * 焦点是不是在本视图里那些**别的编辑宿主**上（挂载区／查询视图／露面行的身体）。
   *
   * ⚠️ 判据不能只是「焦点在里层编辑器上」：点一下挂载区抬头那颗刷新按钮，
   *    焦点落到按钮上——那一刻**也不是**本视图在编辑。只判可编辑元素的话，
   *    按钮按下与抬起之间本视图会重排一次，把按钮从指针下搬走 ⇒ 一次真点击变成「点了没反应」
   *    （实测：`page.mouse.click` 不触发，`.click()` 能触发）。
   *    ⇒ 里层可编辑宿主，或**里层宿主里的任何东西**（输入框、按钮）都算「不在我这」。
   *
   * 这也是正文那份冻结判据的全部（见 `reloader`）：焦点在本容器**自己的行**上时
   * 它可以随时重排，否则别的视图每改一次，正文就停在旧形状。
   */
  /** 发起者是不是嵌在本编辑器 DOM 里的里层编辑岛（如视图身体里的子树编辑器） */
  private islandSource(source: unknown): boolean {
    return source instanceof BlockEditor && source !== this && this.container.contains(source.container)
  }

  private nestedEditorActive(): boolean {
    /**
     * 自己的输入不算「里层」：本实例正在打字时，别的视图的变化该按 id 更新别的行，
     * 整屏冻结会让正文停在旧形状。
     */
    if (inputSession.editor === this) return false
    /**
     * **浮层的锚点也算「有人在这」**：编辑浮层挂在 `document.body` 上，
     * `container.contains(activeElement)` 对它恒为 false；不看锚点，父编辑器就会在
     * 打一个字时重排整片，把浮层依附的那一行换掉。
     */
    if (inputSession.isAnchorInside(this.container)) return true
    const active = document.activeElement as HTMLElement | null
    if (!active || active === this.container) return false
    if (!this.container.contains(active)) return false
    return active.isContentEditable || Boolean(active.closest(`[${EDIT_ISLAND_ATTR}]`))
  }

  /**
   * 排一次「补做被推迟的重排」。
   *
   * 为什么不是「等 focusout 再补」：点挂载区抬头那颗按钮时，焦点从头到尾没离开过
   * 本容器（只是从里层编辑器换到了按钮上）——`focusout` 那条路永远等不到，
   * 正文就会一直停在旧形状。用计时器补：在里层**编辑器**里打字时它会一直往后推
   * （那时重排会打断输入），一旦焦点离开编辑岛就补上。
   */
  private armFlush(): void {
    this.reloader.arm()
  }

  /** 当前是否处于指针按下手势中（失焦暂存用它区分主动点走与窗口失焦） */
  pointerDownNow(): boolean {
    return this.reloader.pointerDownNow()
  }

  setPointerDown(down: boolean): void {
    /**
     * 抬起后补做被推迟的装载/重排。
     * ⚠️ **不能**用 `setTimeout(…, 0)`：`click` 不是在 mouseup 的同一个任务里派发的，
     *    0 毫秒的定时器会抢在它前面把 DOM 换掉 ⇒ 那颗按钮的 `click` 又被弄丢了。
     *    走补做（200ms）：远在 `click` 之后，而在用户眼里仍是「立刻」。
     */
    this.reloader.setPointerDown(down)
    if (!down && this.caretClearPending) {
      this.caretClearPending = false
      this.markCaret()
    }
    if (!down && this.rowFilterRepaintDue && this.rowFilterRepaintTimer === null) this.scheduleRowFilterRepaint()
  }

  /**
   * **组合期不换 DOM：记一笔「欠一次」，等组合结束再补。**
   *
   * 为什么这是一条**渲染前置条件**而不是某个事件里的分支：
   * 输入法的预编辑串（拼音字母）由浏览器持有，它不是正文；承载它的节点一旦被换掉或
   * 被卸载，浏览器就把这段预编辑**当成已提交文本**冻结在原位 —— 表现为「打拼音时冒出
   * 一个字母，且取消候选也收不回去」（实测：`checks/probe-ime-dom.mjs` 的 C／D 两档）。
   *
   * 而「换 DOM」的入口不止 `input` 一条：属性写入（`repaintBlock`）、别的视图 `store.touch`
   * （`reloadFromStore`）、`armFlush` 的延时重排、`applyWindow` 的窗口重算都会走到这里。
   * 判据必须放在**渲染入口**才覆盖得住；放在事件回调里只能覆盖其中一条路径。
   *
   * @returns `true` ＝ 已经记下「欠一次」，调用方**必须跳过这次换 DOM**。
   *
   * ⚠️ 可见性是 public：渲染协作对象（`RenderOps`）的每个换 DOM 入口都从它过——
   * 口径仍然只有这一份，放宽只是让协作对象走同一个门。
   */
  deferWhileComposing(): boolean {
    if (!this.composingNow()) return false
    this.reloader.touch()
    return true
  }

  /** 只读判据：此刻是不是输入法组合期（不记欠账、不通知 reloader） */
  composingNow(): boolean {
    return this.probe.isComposing || inputSession.isComposing
  }

  /* ------------------------------------------------------------ 渲染 */

  /**
   * 这一行**归本编辑器**的元素。
   *
   * ⚠️ 为什么不能直接 `querySelector`：同一个块可能在同一屏出现两次（露面块把源装进自己
   * 的身体里，而源也可能就在这一屏的原位）。身体是**编辑岛**（另一台编辑器 / 另一张表），
   * 岛里的 `.blk` 也在这个容器里；按 id 取第一个会取到岛里那份，于是「改这一行」改到了
   * 另一个实例上——不报错，只是看起来没反应。
   *
   * 判据是**岛根**：元素最近的编辑岛必须与本编辑器的岛相同（主编辑器不在任何岛里 ⇒ `null`）。
   * 行表由渲染路径维护；表里没有 ⇒ 这一行不在这一屏（不是「需要再扫一遍 DOM」）。
   */
  blockEl(id: string): HTMLElement | null {
    this.perfProbe.blockElCalls++
    if (this.rowEls === null) this.rowEls = this.scanRowEls()
    const hit = this.rowEls.get(id)
    if (hit && hit.isConnected) return hit
    if (hit) this.rowEls.delete(id)
    /**
     * 表里没有 ≠ 这一块一定没有行：它可能在**里层编辑岛**里（查询结果／露面身体），
     * 那台编辑器自己维护行表；但旧口径允许外层编辑器按 id 找到「这一屏唯一的一行」。
     * 保留这次定向回退（只扫容器，不建表、不缓存岛行），热路径仍是 O(1)；
     * 窗口外的块也会走到这里，返回 null 还是「不在这一屏」。
     */
    return this.queryBlockEl(id)
  }

  /** 旧口径的定向查询：先找自己岛里的行，找不到退回第一个（含里层岛）。 */
  private queryBlockEl(id: string): HTMLElement | null {
    this.perfProbe.blockElFallbacks++
    const all = this.container.querySelectorAll<HTMLElement>(`.blk[data-block-id="${id}"]`)
    if (all.length === 0) return null
    /**
     * ⚠️ **只有一个匹配时也要过岛判据**：卡片/视图体这类外来岛里的只读行也带
     * `data-block-id`；本编辑器的这一行恰好不在 DOM 里（页面身体换成了视图）时，
     * 唯一匹配就是**别人的行**——早期这里直接 `return all[0]`，于是重画把这行
     * 从卡片里摘走、换进来一份编辑器行（实测：「卡里的图/行被吞」）。
     */
    const own = this.container.closest<HTMLElement>(`[${EDIT_ISLAND_ATTR}]`)
    for (const el of all) {
      if (el.closest(`[${EDIT_ISLAND_ATTR}]`) === own) return el
    }
    return null
  }

  /** 节点所属的本编辑器行：从内层镜像岛一路爬到宿主行，外来岛里的行不足以自己成行。 */
  ownRowAtNode(node: Element | null): HTMLElement | null {
    const own = this.container.closest<HTMLElement>(`[${EDIT_ISLAND_ATTR}]`)
    for (let el = node?.closest<HTMLElement>('.blk[data-block-id]') ?? null; el; ) {
      if (el.closest(`[${EDIT_ISLAND_ATTR}]`) === own) return el
      el = el.parentElement?.closest<HTMLElement>('.blk[data-block-id]') ?? null
    }
    return null
  }

  /**
   * **本编辑器自己的 `.blk` 行**（外来岛里的只读行不算）：容器扫描的唯一口径。
   *
   * 卡片/视图体这类外来岛里的行也带 `data-block-id`；任何一处漏了岛判据的容器级扫描
   * 都会把别人的行当成自己的（实测：容器级扫 `.blk` 曾把卡里的图/行摘走）。
   */
  ownRowEls(): HTMLElement[] {
    const own = this.container.closest<HTMLElement>(`[${EDIT_ISLAND_ATTR}]`)
    return [...this.container.querySelectorAll<HTMLElement>('.blk[data-block-id]')].filter(
      (el) => el.closest(`[${EDIT_ISLAND_ATTR}]`) === own,
    )
  }

  /** 一次全容器扫描建行表（只在表为空时走；扫描口径与 `blockEl` 的岛判据同一份） */
  private scanRowEls(): Map<string, HTMLElement> {
    this.perfProbe.rowElScans++
    const out = new Map<string, HTMLElement>()
    for (const el of this.ownRowEls()) {
      const id = el.dataset.blockId
      if (id && !out.has(id)) out.set(id, el)
    }
    return out
  }

  /** 渲染路径用：本屏行表换代（换窗/整页重排后由 `renderRows` 重新登记） */
  resetRowEls(): void {
    this.rowEls = new Map()
  }

  /** 渲染路径用：登记一行（占位节点没有 `data-block-id`，调用方只对真行调） */
  setRowEl(id: string, el: HTMLElement): void {
    this.rowEls?.set(id, el)
  }

  /** 渲染路径用：一行被摘掉/没有归位成功 */
  dropRowEl(id: string): void {
    this.rowEls?.delete(id)
  }


  /**
   * **这一屏的行筛选**：给「当前视图漏斗」用的接缝。
   *
   * 传的是**provider**而不是一份固定判据：它回答「此刻有没有筛选、判据是什么」，
   * 由装配层按「当前打开的是谁」现读（换页之后就自动是另一份/没有）。
   * 返回 `null` ⇒ 不筛（`rows()` 原样返回，不比「筛了一遍恰好全过」）。
   */
  setRowFilter(provider: (() => RowFilter | null) | null, repaint = true): void {
    this.rowFilter = provider
    if (repaint) this.renderAll()
  }

  /** 结果计数的分母：与当前筛选投影同一份基线（含传递型命中行的临时展开） */
  filterBaselineCount(): number {
    return this.rowsProjection.baselineCount()
  }

  private pinEdit(caret: { id: string } | null, ids?: readonly string[]): void {
    const next = new Set(this.pinned)
    // 动作前的光标块也算：Enter 拆块时另一半是它，新建块时源行是它
    const before = this.caretBlock()
    if (before !== null) next.add(before)
    if (caret !== null) next.add(caret.id)
    for (const id of ids ?? []) next.add(id)
    if (next.size !== this.pinned.size) this.pinned = next
  }

  /**
   * 筛选把所有行藏掉时的「在这里继续写」：在当前页根下建第一块。
   *
   * 走 `insertBlockAfter`（section 根 ⇒ 首个子块）而不是另造落点；新块经 `structTail`
   * 进入本次编辑会话的保护集，所以它不会立刻被同一副镜头藏掉。
   */
  startWritingUnderFilter(): void {
    const root = this.doc.roots[0]
    if (!root) return
    unfoldBlock(this.doc, root.id)
    this.insert.insertBlockAfter(root.id, '', { reuseBlank: false })
  }

  /**
   * 焦点变化后补一次行重画。
   *
   * 行筛选的判据是「主编辑区有没有焦点」：聚焦时保护编辑现场（光标链＋工作集），
   * 失焦后保护清空、镜头落回全部条件。焦点事件本身不改变模型，所以这里必须显式排一次重画；
   * 而焦点变化常发生在**按下**那一瞬，立刻重排会把正被点的按钮搬走 ⇒ 走 200ms
   * 补做（与 `reloader` 同一条时机纪律），指针按着时等抬起再排。
   */
  private scheduleRowFilterRepaint(): void {
    if (this.rowFilter === null || this.rowFilter() === null) {
      this.rowFilterRepaintDue = false
      return
    }
    this.rowFilterRepaintDue = true
    if (this.rowFilterRepaintTimer !== null) return
    if (this.reloader.pointerDownNow()) return
    this.rowFilterRepaintTimer = window.setTimeout(() => {
      this.rowFilterRepaintTimer = null
      if (this.reloader.pointerDownNow()) return
      if (!this.rowFilterRepaintDue) return
      /**
       * 组合期不能换 DOM（预编辑串挂在文本节点上）⇒ 留成欠账，下一拍再试。
       * 这里不用 `renderAll` 自己的守卫：它守卫后直接返回，欠账会被静默丢掉，
       * 焦点回来后的「编辑中不藏行」就永远不生效。
       */
      if (this.composingNow()) {
        this.scheduleRowFilterRepaint()
        return
      }
      const focused = this.ownFocus()
      this.rowFilterRepaintDue = false
      this.renderAll()
      // 全集 ↔ 筛选结果会换行集合；重建 DOM 后把光标按模型选区放回去
      if (focused && this.sel) this.restoreSel()
    }, 200)
  }

  /* —— 渲染管线在 `render-ops.ts`：下面是宿主转发，装配层与协作对象的调用点不变 —— */

  renderAll(): void {
    this.render.renderAll()
    this.settleCaret()
    this.tagNav.repaint()
    this.prefetchRefBadges()
  }

  /** 外观（文档字体/字号/行高/段距/文档信息）变了：作废行高实测与前缀索引后整屏重画 */
  refreshAppearance(): void {
    this.render.invalidateHeights()
    this.renderAll()
  }

  /**
   * **引用角标的全库口径**：工作集模式只认共享缓存——未命中 = 还没到齐，先不画角标，
   * 不拿工作集子集数冒充总数（先小后大的半截数比没有更坏；缓存只在派生表 ready 时填入，
   * source 回 null 就不填）。整库模式索引即全集，照直读（web 的派生表不 ready 也成立）。
   */
  badgeSourcesOf(id: string): readonly RelationEdge[] {
    // 整库模式索引即全集，照直读（web 的派生表不 ready 也成立；也不受本地缓存影响）
    if (!this.store.partial) return relationsTo(this.store.index, id)
    const cached = refBadgeCache.get(id)
    if (cached) return cached
    return []
  }

  /** 这一块的全库关系边此刻是否已知（整库模式恒真；工作集模式只认派生缓存命中） */
  badgeSourcesKnown(id: string): boolean {
    return !this.store.partial || refBadgeCache.has(id)
  }

  /** 全库口径变化后的强制重查：即便有一次批查在飞，也不能让 pending 挡住 */
  refreshRefBadges(): void {
    this.relationsPending = false
    this.prefetchRefBadges()
  }

  /**
   * **事务出口报来的引用目标变化**（store 的第四参）。
   *
   * 这是所有写路径（打字、删块、属性、撤销、自动化、清回收站）共用的唯一入口：
   * 写路径不再各自记得失效角标，store 在同一处对比改前/改后边表。
   * 每台活编辑器各自更新自己屏上的目标徽标——共享缓存，不共享 DOM。
   */
  private applyRelationDelta(delta: RelationDelta): void {
    if (delta.reset) {
      clearRefBadgeCache()
      this.relationsPending = false
      this.restartRefBadgePrefetch()
      // 关系表整体重算：可见行的角标都可能变，只补徽标格（不重建行）
      for (const b of flatten(this.doc)) this.paintRefBadge(b.id)
      return
    }
    if (delta.targets.length === 0) {
      // 还有目标等派生表落盘后复核：任何一笔写都可能推后落盘防抖，预取也要跟着后移
      if (refBadgePendingRefresh.size > 0) this.restartRefBadgePrefetch()
      return
    }
    const unresolved = this.reconcileRefBadges(delta.targets, delta.sources)
    if (unresolved.length > 0 || refBadgePendingRefresh.size > 0) this.restartRefBadgePrefetch()
    for (const id of delta.targets) this.paintRefBadge(id)
  }

  reorderSubjectRelations(id: string, side: RelationSide, ids: readonly string[]): void {
    this.events.reorderSubjectRelations?.(id, side, ids)
    for (const ed of liveEditors) if (ed.store === this.store) ed.render.refreshSubjectRelations(id)
  }

  private restartRefBadgePrefetch(): void {
    if (this.relationsTimer !== null) {
      window.clearTimeout(this.relationsTimer)
      this.relationsTimer = null
    }
    this.scheduleRefBadgePrefetch()
  }

  /**
   * 把本地事务改到的源块边合并进目标的全库边缓存（按源替换，未动的源块保留旧边）。
   * 缓存里还没有的目标（尚未批查过）先用工作集现值顶上、并排一次延迟重查，避免新增引用
   * 等下一次窗口才出现；已查过的目标是精确值，不必再触发整表查询。
   */
  private reconcileRefBadges(targets: readonly string[], sources: readonly string[]): string[] {
    if (!this.store.partial) return []
    const unresolved: string[] = []
    for (const id of targets) {
      const cached = refBadgeCache.get(id)
      if (cached === undefined) {
        unresolved.push(id)
        refBadgePendingRefresh.add(id)
      }
      const next = reconcileRefEdges(cached ?? relationsTo(this.store.index, id), id, sources, (from) =>
        this.store.index.outgoing.get(from),
      )
      refBadgeCache.set(id, next)
      refBadgeTouchedAt.set(id, ++refBadgeLocalRev)
    }
    return unresolved
  }

  private scheduleRefBadgePrefetch(): void {
    if (!refBadgeSource || this.relationsTimer !== null) return
    this.relationsTimer = window.setTimeout(() => {
      this.relationsTimer = null
      this.prefetchRefBadges()
    }, 500)
  }

  private prefetchRefBadges(): void {
    /**
     * **已排期的延迟批查优先**：本地写刚改了引用关系时，派生表要等落盘
     * （内容行与关系行同一批）之后才是新答案。`renderAll` 紧跟写之后立刻预取，
     * 读到的会是旧表 —— 撤销刚删掉的引用会以「角标又回来」的形式复活。
     * 延迟窗口由 `scheduleRefBadgePrefetch` 排（500ms），落盘防抖是 250ms。
     */
    if (this.relationsTimer !== null) return
    if (!refBadgeSource || this.relationsPending) return
    const ids = [...new Set(flatten(this.doc).map((b) => b.id))].filter(
      (id) => !refBadgeCache.has(id) || refBadgePendingRefresh.has(id),
    )
    if (ids.length === 0) return
    const epoch = this.viewEpoch
    this.relationsPending = true
    void loadRefBadges(ids)
      .then(() => {
        // 刚到齐的角标就是这一刻该出现的：就地补到对应行的徽标格（此前它们待定不画）
        for (const id of ids) {
          if (refBadgeCache.has(id)) this.paintRefBadge(id)
        }
      })
      .catch((e) => console.warn(`[editor] ref badge prefetch failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        this.relationsPending = false
        // 在途批次只覆盖旧视图，切栏后要补齐新结果的引用数。
        if (epoch !== this.viewEpoch && liveEditors.has(this)) this.prefetchRefBadges()
      })
  }

  /** 引用数徽标到位/变化：只补那一格，不换行 DOM（否则正在划选/输入的行会被打断） */
  paintRefBadge(id: string): void {
    const row = this.blockEl(id)
    if (!row) return
    patchRowRefBadge(row, id, refSourcesOf(this.badgeSourcesOf(id)))
    if (this.store.partial && row.dataset.subjectRoot) this.render.refreshSubjectRelations(id)
  }

  /**
   * @param keepGutter 打字时只改 content，gutter 的输入（属性／结构／折叠／身份）一个没变。
   *    换掉 `.left` 会让三角与块标的淡入过渡每键从 0 重来（悬停时读作抖动）。
   */
  renderBlock(id: string, keepGutter = false): void {
    this.render.renderBlock(id, keepGutter)
    // 换行 DOM 后立刻校准：若这一行正持有选区，按模型落点放回去；没有合法落点就不留假光标。
    this.settleCaret()
    this.tagNav.repaint()
  }

  /** 封面拖拽预览：只换这一行的 `.blk-cover`，保留行内其余 DOM（含正在拖的缩略图）。 */
  refreshCoverPreview(id: string, propId: string): void {
    this.render.refreshCoverPreview(id, propId)
  }

  /** 选择态变了：只改已渲染行的选中底色，不重排内容（光标/滚动/编辑岛都不动） */
  paintRowSelection(): void {
    const sel = this.rowSelection
    if (!sel) return
    for (const el of this.container.querySelectorAll<HTMLElement>('.blk[data-block-id]')) {
      // 只改**这台编辑器自己的行**：行内身体/嵌套岛里的 .blk 属于另一台，别拿这一份选择去覆盖
      if (el.closest('.blk[data-block-id]') !== el) continue
      const on = sel.has(el.dataset.blockId ?? '')
      if (on) el.dataset.rowSelected = '1'
      else delete el.dataset.rowSelected
      // 段根选中＝整张卡选中：卡的边框画在段上，由这里写一格，样式不必用 `:has()` 往里找
      if (el.dataset.depth === '0') el.closest('.sec')?.toggleAttribute('data-picked', on)
    }
  }

  applyWindow(centerId?: string, opts?: { resetViewport?: boolean }): void {
    this.render.applyWindow(centerId, opts)
    this.settleCaret()
    this.tagNav.repaint()
  }

  /** 当前视口顶部锚定的块 id（派生窗口刷新时用它重放锚点，不回到第一页顶部）。 */
  topRowId(): string | null {
    return this.render.topRowId()
  }

  /** 把某个已装载块重新滚回视口顶部（刷新/重放后保持阅读位置；不改变焦点）。 */
  restoreAnchor(id: string): void {
    if (!this.rowOf(id)) return
    this.applyWindow(id)
    const el = this.blockEl(id)
    if (!el) return
    const area = this.blankArea
    const delta = el.getBoundingClientRect().top - area.getBoundingClientRect().top
    if (delta !== 0) area.scrollTop += delta
  }

  /** 重建窗口但保住视口滚动位与焦点/选区：换窗、追加带上跨块引用的天、宽度落定共用这一条 */
  refreshWindow(anchor?: string): void {
    if (this.deferWhileComposing()) return
    const focused = this.container.contains(document.activeElement)
    const sel = this.sel
    const caretRow = sel ? this.blockEl(sel.aBlock) : null
    if (anchor === undefined || !this.render.reconcileRows(false, true, anchor)) this.applyWindow(anchor)
    // 光标那一行原样留着：选区没动过，写回去只会打断正在进行的滚动
    if (caretRow !== null && sel && this.blockEl(sel.aBlock) === caretRow) return
    if (focused && sel && this.render.mounted.has(sel.aBlock)) {
      this.sel = sel
      this.restoreSel()
    }
  }

  /** rAF 节流位：同一帧里的多次 scroll 只换一次窗 */
  private windowSyncQueued = false

  /**
   * **虚拟化的滚动联动**（rAF 节流）：视口顶部那一行贴到窗口边就换一次窗。
   *
   * 为什么必须有这一条：`applyWindow` 原先只在重画与跳块时算窗口，**滚动不换窗**，
   * 往下滚到的是占位块（高度对、但没有内容）——它因此只能当调试开关，当不了阅读模式。
   *
   * 换窗不跳：头尾占位用的是与窗口定位**同一份**行高（`RenderOps.rowHeight`），
   * 总高与估算一一对应；这里仍把滚动位置与选区按切换前的值写回，抵消子像素差。
   */
  private bindScrollSync(): () => void {
    const onScroll = (): void => {
      if (!this.virtualize || this.windowSyncQueued) return
      this.windowSyncQueued = true
      requestAnimationFrame(() => {
        this.windowSyncQueued = false
        this.syncWindowOnScroll()
      })
    }
    return this.port.onScroll(onScroll)
  }

  /**
   * **内容区尺寸变化**：宽度变了才作废行高（折行数随宽度变），但等拖动停下来
   * 再重算一次——按像素重算会每帧 O(N) 重建高度索引并重建窗口 DOM。
   * 高度变化不改行高，只确认窗口还盖得住新视口（更高时多挂几行）。
   *
   * 判据必须是内容区 `clientWidth`／`clientHeight`，不是 `window.innerWidth`：
   * 槽开合、右槽拖宽不发窗口 resize 事件。
   */
  private bindViewportResize(): () => void {
    if (typeof ResizeObserver === 'undefined') return () => {}
    const area = this.blankArea
    let lastW = area.clientWidth
    let lastH = area.clientHeight
    const ro = new ResizeObserver(() => {
      const w = area.clientWidth
      const h = area.clientHeight
      if (w !== lastW) {
        lastW = w
        lastH = h
        this.render.noteViewportWidth(w)
        return
      }
      if (h === lastH) return
      lastH = h
      this.render.noteViewportHeight()
    })
    ro.observe(area)
    return () => {
      ro.disconnect()
      this.render.cancelLayout()
    }
  }

  private syncWindowOnScroll(): void {
    if (!this.virtualize || this.layout !== 'column') return
    const t0 = performance.now()
    this.perfProbe.scrollSyncCalls++
    try {
    /**
     * ⚠️ **组合期不换窗**：换窗会重挂承载行的元素，输入法的组合锚点跟着丢
     *    （`checks/probe-ime-attrib.mjs` 的场景 4 量过）。滚到的地方先留占位，
     *    组合结束后的下一次滚动再补。
     */
    if (this.composingNow()) return
    if (this.render.coversAll() || (this.port.nested && !this.port.shown)) return
    const anchor = this.render.topRowId()
    if (anchor === null) return
    if (!this.render.needsRecenter(anchor)) return
    /**
     * 焦点只在**光标那一行仍挂着**时还回去：滚走了就不该把焦点按回一个不在窗口里的行
     * （`restoreSel` 会去滚它，等于和用户抢滚动）。模型选区 `this.sel` 不动，⌘A／命令仍按模型走。
     */
    this.refreshWindow(anchor)
    } finally {
      this.perfProbe.scrollSyncMs += performance.now() - t0
    }
  }

  markCaret(): void {
    this.render.markCaret()
  }

  /**
   * 划选底色给行内原子补位：原子盒 `user-select:none`，`::selection` 的底色够不着盒子本身 ⇒
   * 划过公式/图时两侧有底、原子像缺了一截（引用类有可选中字层才不露馅）。
   * 只挂标记、不改可选性（端点仍跳过原子，模型偏移映射不变）；底色在 CSS 里与
   * 正文选区同一档（`--ui-accent-soft`）。对全部原子生效，不按种类分——新加一种
   * 行内元素时不需要再想起这件事。
   */
  private paintSelAtoms(): void {
    const dom = document.getSelection()
    const range = dom && dom.rangeCount > 0 && !dom.isCollapsed ? dom.getRangeAt(0) : null
    const next = new Set<HTMLElement>()
    if (range) {
      // 数学身体同样够不着选区底色（标题有 `.tx`、身体没有）：一并补位
      for (const el of this.container.querySelectorAll<HTMLElement>('.atom, .blk-math-body')) {
        if (range.intersectsNode(el)) next.add(el)
      }
    }
    for (const el of this.selAtomEls) if (!next.has(el)) delete el.dataset.selAtom
    for (const el of next) el.dataset.selAtom = '1'
    this.selAtomEls = next
  }

  reveal(id: string): void {
    this.render.reveal(id)
  }

  /**
   * 把某一块**展开到可见、滚进视口，并在它真正进入视口后给一段落地闪光**。
   *
   * 「在父块中打开」的收尾：父块那一屏可能把目标藏在一个折起来的祖先里 ——
   * 只调 `reveal` 会静默找不到行（`blockEl` 为空），看起来像点了没反应。
   * 先沿索引的祖先链展开折叠，再滚到视口中央。
   *
   * ⚠️ **闪光不能跟滚动同时开始**：平滑滚动要几百毫秒，目标还没进视口时那 900ms
   *    已经烧掉大半，用户看到的是「到了但没闪」。这里等 IntersectionObserver
   *    报「已进入视口」再挂 `data-land`，CSS 侧把它拉长到 1.6s。
   *
   * 返回 `false` ＝ 这一块不在当前这一屏（父块或窗口边界之外）；调用方可以
   * 退回「打开目标本身」，不要假装定位成功。
   */
  landInContext(id: string): boolean {
    const path = indexPathOf(this.store.index, id)
    let unfolded = false
    for (const ancestor of path.slice(0, -1)) {
      if (!isFolded(this.doc, ancestor.id)) continue
      unfoldBlock(this.doc, ancestor.id)
      unfolded = true
    }
    if (unfolded) {
      this.renderAll()
      // 展开是折叠表变化，照常宣布：正文自己的持久化靠这一个出口
      this.emitChange('view')
    }
    const el = this.blockEl(id)
    if (!el) return false
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' })
    this.flashWhenVisible(el)
    return true
  }

  /**
   * 目标进入视口后再闪；环境没有 IntersectionObserver 时立即闪。
   * 兜底计时器防「元素已在视口里但观察器没回调」与隐藏元素（不闪也不算错）。
   */
  private flashWhenVisible(el: HTMLElement): void {
    let started = false
    const start = (): void => {
      if (started) return
      started = true
      if (!el.isConnected) return
      const rows = plateRows(this, el.dataset.blockId ?? '')
      for (const x of rows) x.dataset.land = '1'
      window.setTimeout(() => {
        for (const x of rows) delete x.dataset.land
      }, 1800)
    }
    if (typeof IntersectionObserver === 'undefined') {
      start()
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        io.disconnect()
        start()
      },
      { threshold: 0.6 },
    )
    io.observe(el)
    // 长滚动也应在观察器回调里先到；这里只兜底不回调的环境
    window.setTimeout(() => {
      io.disconnect()
      start()
    }, 1500)
  }

  pulseBlocks(ids: readonly string[]): void {
    this.render.pulseBlocks(ids)
  }

  txEl(id: string): HTMLElement | null {
    return this.render.txEl(id)
  }

  /** 被备注区间的屏幕矩形（备注浮窗定锚用；装配层经它取） */
  annoRect(blockId: string, annoId: string): DOMRect | null {
    return this.render.annoRect(blockId, annoId)
  }

  /** ⌥-click 命中判定（事件表经它问画层缓存） */
  annoHitAt(x: number, y: number): { blockId: string; annoId: string } | null {
    return this.render.annoHitAt(x, y)
  }

  /** 备注标记的重画排队（写出口与重载路径调；队列状态在渲染协作对象里） */
  scheduleAnnoPaint(): void {
    this.render.scheduleAnnoPaint()
  }

  /** 被备注区间的 tip 文本（AnnoHover 闭包读） */
  annoNoteText(blockId: string, annoId: string): string {
    return this.render.annoNoteText(blockId, annoId)
  }

  /** hover 命中段的加深画笔（AnnoHover 回报驱动） */
  paintAnnoHot(hit: { blockId: string; annoId: string } | null): void {
    this.render.paintAnnoHot(hit)
  }

  /** 全部可见行（**不筛**）：筛选的候选与计数读它（筛过的那份会让候选自己消失） */
  rowsAll(): VisibleRow[] {
    return this.rowsProjection.rowsAll()
  }

  /**
   * 这一块此刻的**可见行**（命中行索引 O(1)）。
   * 单行重画每键都要这一行；投影缓存与失效键见 `./row-projection.ts`。
   */
  rowOf(id: string): VisibleRow | undefined {
    return this.rowsProjection.rowOf(id)
  }

  /** 可见行（折叠的子树已排除；有筛选时只留命中行与它们的上下文） */
  rows(): VisibleRow[] {
    return this.rowsProjection.rows()
  }

  /** 这一块在**当前可见行**里的下标（不在这一屏/没有行 ⇒ undefined） */
  rowPosition(id: string): number | undefined {
    return this.rowsProjection.rowPosition(id)
  }


  /**
   * 切换段的排列。只动一个属性 ＋ 一个 DOM 属性：DOM 形状（`.sec` 包裹）对所有 layout
   * 一致，布局差异全部由 CSS（`#editor[data-layout]`）承担，不需要重渲染。
   */
  setLayout(mode: SecLayout): void {
    const prev = this._layout
    this._layout = mode
    this.container.dataset.layout = mode
    this.applySecCols()
    if (prev === mode || !this.store) return
    if (!this.virtualize || (prev !== 'column' && mode !== 'column')) return
    // 窗口化只作用于单列：切进/切出 column 时 DOM 的挂载范围会变，必须重排一次
    this.render.cancelLayout()
    this.render.invalidateHeights()
    this.renderAll()
  }

  /** grid 的列数由段数推导（`--sec-cols` 供 CSS 的 `repeat()`）；其余 layout 无意义，清掉 */
  private applySecCols(): void {
    if (this.layout === 'grid') this.container.style.setProperty('--sec-cols', String(Math.max(1, this.doc.roots.length)))
    else this.container.style.removeProperty('--sec-cols')
  }

  /**
   * 空天格子：复盘缺天（row/grid）、单日未写过的天、回收站里的天（后两者只在 column 单屏）。
   * 格子是纯 DOM（没有块），点进去 ⇒ `shellWrite(date, place, kind)`。
   */
  setShells(cols: readonly ShellCol[]): void {
    const same =
      cols.length === this.shells.length &&
      cols.every(
        (c, i) =>
          c.date === this.shells[i]?.date &&
          c.beforeRootId === this.shells[i]?.beforeRootId &&
          c.kind === this.shells[i]?.kind,
      )
    if (same) return
    this.shells = cols
    this.renderAll()
  }

  /** 所有模型变化统一出口：通知其他视图（共享 store），再通知装配层持久化/刷新 */
  /**
   * @param ids 这次**动过哪些块**（可选）。查询视图靠它判断「结果里的块变没变」，
   *            而不是靠「store 被碰过几次」——后者会把刷新顺带的重渲染也算成过期。
   *            ⚠️ 只给拿得到精确 id 的路径传（文本编辑、关闭态、删除）；结构操作先不传，
   *            订阅方必须容忍 `ids === undefined`（那就是「不知道，按整体处理」）。
   */
  /** 协作对象（块选区删块）也要广播同一件事；对外仍是编辑器的口径 */
  emitChange(kind: 'text' | 'struct' | 'view' | 'load', ids?: readonly string[]): void {
    /**
     * ⚠️ **这里不发通知**：宣布者是事务的出口（`Kb.tx` → `store.apply`），
     * 它知道「变了哪几格」并能按 op 增量修补索引。
     *
     * 这里曾经也调 `store.touch(this, ids)`，于是同一次按键有**两个宣布者**：
     * 事务出口刚按 op 修补完索引，`touch` 又无条件把它作废 ⇒ 每次按键后第一次读索引
     * 都整库重建；而且订阅者被通知两次 ⇒ 所有别的视图每键重载两次。
     * 两者都不报错，界面只是慢一点、抖一点 —— 这正是「同一件事两个宣布者」的形状。
     *
     * @param ids 这次动过哪些块（留给 `events.change` 的消费方；通知已由事务发出）
     */
    void ids
    this.events.change?.(kind)
  }


  /* ------------------------------------------------------- DOM → 文本 */

  offsetIn(root: HTMLElement, node: Node, off: number): number {
    return offsetIn(root, node, off)
  }

  /** 读回块内容（DOM → run 序列；原子按 `data-atom-id` 原样带回）。委托 `view/dom-text` */
  readRunsOf(id: string): InlineRun[] {
    const b = this.store.find(id)
    const el = this.blockEl(id)
    const tx = this.txEl(id) ?? (el ? this.recoverRowTx(el) : null)
    if (!tx || !b) return b ? b.content : []
    return readRuns(tx, b.content)
  }

  /**
   * **正文流缺 `.tx` 壳时就地收回**：Chrome 在删掉 `.tx` 最后一个字符时会把空壳摘掉，
   * 把 `<br>`／裸文本直接留在 `.blk-flow`。此时如果先让 `reclaimCaret` 清游离节点，
   * `<br>` 会被清掉、`.tx` 也找不回来；`readRunsOf` 又因为找不到 `.tx` 退回模型旧值，
   * 模型与 DOM 当场分叉（空行无法编辑/选中）。
   *
   * 修复节点形状而不是猜焦点：把流里除标签槽/徽章槽以外的节点收回一个新的 `.tx`，
   * 让选区锚点仍落在这些节点上（移动节点不改 Range），后续读写仍只认 `.tx`。
   */
  private recoverRowTx(blk: HTMLElement): HTMLElement | null {
    const flow = rowFlowEl(blk)
    if (!flow) return null
    const existing = rowTxEl(blk)
    if (existing) return existing
    const tx = document.createElement('span')
    tx.className = 'tx'
    const tags = flow.querySelector<HTMLElement>(':scope > .blk-tags')
    const meta = flow.querySelector<HTMLElement>(':scope > .blk-meta')
    for (const c of Array.from(flow.childNodes)) {
      if (
        c === tags ||
        c === meta ||
        (c instanceof HTMLElement &&
          (c.classList.contains('mirror-head') ||
            c.classList.contains('mirror-head-slot') ||
            c.classList.contains('mirror-tail') ||
            c.classList.contains('mirror-tail-slot') ||
            c.classList.contains('mirror-title') ||
            c.classList.contains('mirror-title-slot')))
      ) {
        continue
      }
      tx.appendChild(c)
    }
    // 空块锚点与渲染层同一份规则：有标签留在同一行时用零宽光标锚，否则用 `<br>`
    const blank =
      tx.childNodes.length === 0 ||
      (tx.childNodes.length === 1 && tx.firstChild?.nodeName === 'BR' && tags !== null)
    if (blank) tx.replaceChildren(tags !== null ? makeCaretAnchor() : document.createElement('br'))
    flow.insertBefore(tx, tags ?? meta)
    return tx
  }

  blockOf(node: Node | null): string | null {
    return blockIdOf(node, this.container)
  }

  /** 当前 DOM 选区 → 模型选区 */
  readSel(): Sel | null {
    const s = document.getSelection()
    if (!s || s.rangeCount === 0) return null
    const r = s.getRangeAt(0)
    const a = this.blockOf(r.startContainer)
    const b = this.blockOf(r.endContainer)
    if (!a || !b) return null
    const aTx = this.txEl(a)
    const bTx = this.txEl(b)
    if (!aTx || !bTx) return null
    return {
      aBlock: a,
      aOff: this.offsetIn(aTx, r.startContainer, r.startOffset),
      hBlock: b,
      hOff: this.offsetIn(bTx, r.endContainer, r.endOffset),
    }
  }

  /** 让模型选区跟上 DOM（**选区由模型持有**，DOM Range 只是它在视窗内的表现） */
  syncSel(): void {
    /**
     * 程序化投影期间不采纳 DOM 选区：模型刚写好，DOM 上是 `focus()` 造的临时光标，
     * 读回只会覆盖刚写的那一份（单块页切回跳块首）。这一次让路，随后由模型投影回 DOM。
     * 窗口只覆盖同步的投影段；用户手势（beforeinput／mouseup／selectionchange）到达时
     * 闸已归零，照常穿透。
     */
    if (this.selSyncGate > 0) return
    // 底色标记跟着活选区走：放在所有早退出口之前，选区一塌标记就摘干净
    this.paintSelAtoms()
    /**
     * **块选区在场 ⇒ 没有光标，一个字节都不留。**
     *
     * 块选区把 Range 清掉了（选区画在整行上），但浏览器会在拖选起手处、行重画、
     * 撤销之后继续派发 `selectionchange`，带着一个指向正文的活光标。这里若照旧采纳，
     * 模型就同时有了「块选区 ＋ 光标」两个选区：方向键从选区那行算邻居、`restoreSel`
     * 把残渣投影回去（缩进一次选区就没了）、而「光标所在的那一格」还能接着打字。
     *
     * 所以这一路不是「忽略」，是**维持**——发现残渣就清掉。与 `mouseup` 在块选区态
     * 做的事同一条规则，收在这里之后那边不用再各判一次。
     */
    if (this.bsel.hasBlockSelection() || this.mirrorSel !== null) {
      document.getSelection()?.removeAllRanges()
      return
    }
    /**
     * **投影丢了就把模型选区重新投影回来。**
     *
     * 模型是选区的权威（`this.sel`），DOM Range 只是它在视窗内的表现。两者会脱钩：
     * 焦点被别的覆盖层拿走时浏览器会把 Range 清掉（`rangeCount === 0`），
     * 而模型里的选区还在。此时焦点回到本容器、`activeElement` 看起来完全正常，
     * 但**打字一个字符都进不去**——按键需要一个存在的插入点。
     *
     * 实测：`⌘P` 开命令面板 → `Esc` 关掉 → 打字 ⇒ 焦点已回到编辑器、正文一字不变。
     * 这类脱钩只有在这里能修（本类持有模型选区与它的 DOM 映射，别处只会去猜）。
     */
    const dom = document.getSelection()
    if ((!dom || dom.rangeCount === 0) && this.sel && this.ownFocus()) {
      this.restoreSel()
      return
    }
    // 选区端点落在正文流边界（标签槽之后）时先收进正文槽：折叠＝落光标，扩选＝改端点
    this.normalizeFlowBoundarySelection()
    // 插入点跑到正文槽之外时先收回来（否则下面的读数会把一处「不存在的位置」当成偏移）
    if (this.reclaimCaret()) return
    const s = this.readSel()
    if (!s) {
      /**
       * **DOM 选区还在，但落在正文槽之外**（点了折叠键/块标/按钮这类不可编辑件）：
       * 浏览器不把选区放回 `.tx`，也没有 `focusout`。模型记忆留着供命令用，但视觉上
       * 没有活光标 ⇒ 撤掉标记，空标题的占位才会回来（用户报的就是这条路）。
       */
      this.render.clearCaretMark()
      return
    }
    /**
     * **光标换到另一块 ＝ 上一次编辑的结束。**
     *
     * 为什么不能只靠 `focusout`：整片编辑区是**一个** contenteditable 容器，
     * 在同一个容器里从父块点到子块（或反过来）**不会派发 `focusout`**，
     * 那个边界就永远不来了 —— 表现为「改完点进子块，修改时间不动」，
     * 而且不报错。光标换块这件事在这里能看见，它就是唯一可靠的落点。
     *
     * ⚠️ 判据是 `editBase` 那一块 vs 新光标块，不是 `this.sel`：`this.sel` 已经被
     *    各种路径改写过，拿它比会漏掉。`commitEdit` 幂等，重复调用无害。
     */
    if (this.editBase && this.editBase.id !== s.aBlock) this.commitEdit(this.editBase.id)
    // 不在这里清块选区：mouseup 前后浏览器会短暂恢复文本 Range，会误杀刚建好的块选区。
    // 块选区的退出来自显式动作（在 .tx 里 mousedown / Shift+拖 / Esc / Enter / 点空白 / 菜单）。
    // 只有**真的变了**才上报：否则气泡会在每次 selectionchange 上重建（打字时每帧一次）
    const same =
      this.sel !== null &&
      this.sel.aBlock === s.aBlock &&
      this.sel.aOff === s.aOff &&
      this.sel.hBlock === s.hBlock &&
      this.sel.hOff === s.hOff
    this.sel = s
    this.rememberSelDirection(s)
    this.markCaret()
    if (!same) {
      this.bsel.paintTextCoverage()
      this.events.selChange?.()
    }
  }

  /** DOM 选区是不是反向（anchor 在 focus 之后）；塌缩/外部选区不算 */
  private domSelectionBackward(sel: Selection | null = document.getSelection()): boolean {
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false
    const anchor = sel.anchorNode
    const focus = sel.focusNode
    if (!anchor || !focus || !this.container.contains(anchor) || !this.container.contains(focus)) return false
    if (anchor === focus) return sel.anchorOffset > sel.focusOffset
    try {
      const probe = document.createRange()
      probe.setStart(anchor, sel.anchorOffset)
      probe.collapse(true)
      return probe.comparePoint(focus, sel.focusOffset) < 0
    } catch {
      return false
    }
  }

  /** 把刚从 DOM 读到的方向与模型选区两端绑在一起记下（换选区自动失效） */
  private rememberSelDirection(s: Sel): void {
    if (isCollapsed(s)) {
      this.selDirection = null
      return
    }
    this.selDirection = { key: selectionKey(s), backward: this.domSelectionBackward() }
  }

  private selectionBackwardFor(s: Sel): boolean {
    if (isCollapsed(s)) return false
    return this.selDirection !== null && this.selDirection.key === selectionKey(s) && this.selDirection.backward
  }

  /**
   * **插入点现在落在可写正文槽（`.tx`）里吗** —— 这是唯一允许输入的地方。
   *
   * 为什么需要一个独立判据：整片编辑区是**一个** contenteditable 容器，行容器 `.blk`
   * 于是也可编辑。插入点一旦跑到 `.tx` 之外（行容器自己、gutter 与正文之间的缝、
   * 只读的日期行），打出来的字会变成**裸节点挂在 `.blk` 里**：`readRuns` 只读 `.tx`
   * ⇒ 模型里什么都没有，重渲染一过就消失（用户当场看到「字在块前面」，事后找不着）。
   */
  caretInWritableTx(): boolean {
    const s = document.getSelection()
    if (!s || s.rangeCount === 0) return false
    const n = s.anchorNode
    const el = n?.nodeType === Node.ELEMENT_NODE ? (n as HTMLElement) : n?.parentElement
    const tx = el?.closest<HTMLElement>('.tx')
    if (!tx || tx.closest('[data-readonly]')) return false
    // 行内原子是 contenteditable=false 的独立格：选区落在它的括号/显示名里不是正文插入点，
    // 必须让 reclaimCaret 按模型选区收回，否则后续输入会被吞进不可写子树。
    if (el?.closest('.atom')) return false
    // 只认**这台编辑器自己的**行：里层编辑岛的 `.tx` 也在外层容器里，不能算外层的插入点。
    const ownIsland = this.container.closest(`[${EDIT_ISLAND_ATTR}]`)
    if ((tx.closest(`[${EDIT_ISLAND_ATTR}]`) ?? null) !== ownIsland) return false
    const blk = tx.closest<HTMLElement>('.blk')
    const id = blk?.dataset.blockId
    if (!id || this.blockEl(id) !== blk) return false
    const b = this.store.find(id)
    return Boolean(b && canWriteText(b))
  }

  /**
   * **光标面不变量**：焦点在本容器上时，DOM 选区必须落在本编辑器的可写 `.tx` 里，
   * 否则就干脆没有选区——绝不许停在容器/`.sec`/`.blk`/只读行上（浏览器会在那儿
   * 画一条按首行行高算的假原生光标）。换焦点或换行 DOM 后都过这一句：模型有可用
   * 落点就重新投影，没有就清掉，并摘掉 `data-caret` 视觉标记。
   */
  settleCaret(): void {
    if (!this.ownsCaretSurface()) return
    if (this.drag.active || this.bsel.mouseSel?.active) return
    if (this.probe.isComposing || inputSession.isComposing) return
    if (this.bsel.hasBlockSelection() || this.mirrorSel !== null) {
      document.getSelection()?.removeAllRanges()
      return
    }
    if (this.caretInWritableTx()) return
    if (this.sel) {
      if (this.sel.aBlock !== this.sel.hBlock) this.reprojectSel()
      else this.restoreSel()
      if (this.caretInWritableTx()) return
    }
    const dom = document.getSelection()
    if (dom && dom.rangeCount > 0) dom.removeAllRanges()
    this.render.clearCaretMark()
  }

  /**
   * 焦点交给本编辑器后立刻校准光标面：不留下容器级假光标。
   *
   * `focus()` 会让浏览器自己在正文里落一个光标并派发 selectionchange；此刻模型里的
   * 选区才是权威（调用方刚写好），那段临时 DOM 选区不能被 syncSel 读回。整个聚焦段
   * 都在投影闸内，校准完再放闸，用户随后的手势照常采纳。
   */
  focusSelf(opts: { preventScroll?: boolean } = {}): void {
    this.projectingSel(() => {
      this.container.focus(opts)
      this.settleCaret()
    })
  }

  /**
   * **把跑到正文槽之外的插入点收回来**。
   *
   * 收法刻意**不重建这一行**：重建会把角色元素（块标／把手）整个换掉，
   * 而这条路径可能正发生在「按在把手上、还没开始拖」的那一瞬（`mousedown` 之后、
   * `dragstart` 之前）——换了元素，这一次拖拽就断了。
   * 所以只做两件事：清掉浏览器塞进 `.blk` 的游离节点，再把光标按模型选区放回去
   * （模型没有选区就干脆不留光标：一个不属于任何块的光标本来就是错的状态）。
   *
   * @returns 是否真的收回了一次（正常编辑一次都不会走到这里）
   */
  reclaimCaret(): boolean {
    // 拖拽 / 块拖选进行中：此刻的 DOM 选区不是「插入点」，别去动它
    if (this.drag.active || this.bsel.mouseSel?.active) return false
    /**
     * **焦点在表单控件里 ⇒ 那次输入不是正文**。
     *
     * `<input>`／`<textarea>`／`<select>` 有自己的编辑面，`document.getSelection()` 对它们
     * 返回的是控件**外面**那个位置（Chrome 实测：锚点落在父元素上）。不做这个豁免，
     * 「插入点不在 `.tx` 里」这条守卫会把控件里的每一个字符都吞掉 ——
     * 表现是「表格/面板里的输入框点得进去、打得出来看不见」，而且不报错。
     */
    const active = document.activeElement
    if (active instanceof HTMLElement && active.closest('input, textarea, select')) return false
    const s = document.getSelection()
    if (!s || s.rangeCount === 0) return false
    /** 非折叠范围是文本选区，不是跑丢的插入点：保留原生扩选（收起会吞掉 Shift+方向键） */
    if (!s.isCollapsed) return false
    const node = s.anchorNode
    if (!node || !this.container.contains(node)) return false
    if (this.caretInWritableTx()) return false
    // ① 清掉游离内容：`.blk` 的直接子节点只允许这几类（其余是浏览器顺手塞进来的）
    const host = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement
    const blk = host?.closest<HTMLElement>('.blk')
    if (blk) {
      for (const c of Array.from(blk.childNodes)) {
        if (c.nodeType === Node.TEXT_NODE) {
          if ((c.textContent ?? '').trim() !== '') blk.removeChild(c)
          continue
        }
        if (c.nodeType !== Node.ELEMENT_NODE) continue
        /**
         * 白名单按**类名集合**匹配，不按 `className` 全等。
         *
         * 渲染层放进去的节点会带状态类（例如正文槽上的修饰态）。全等匹配认不出
         * `"tx xxx"`，就会把**正文槽连同里面的整段字**当游离内容删掉。实测
         * （2026-11-12）：点「带状态的行」的块下属性行，正文整段消失，而模型一字未动
         * （⌘Z 无效、聚焦别处再回来又画出来）。
         *
         * 判据放宽到「有任一白名单类」不损原意：这一格本来就是「渲染层自己放的那几种」，
         * 加状态类不改它的身份。
         */
        if ([...(c as HTMLElement).classList].some((k) => ALLOWED_ROW_CHILDREN.has(k))) continue
        blk.removeChild(c)
      }
      /**
       * **行内文本流里也只许 `.tx`、`.blk-tags` 与自动镜像的尾部落点 `.mirror-tail`**：插入点被浏览器放到流容器里
       * （标签之后的空白）时，字会以裸文本挂在 `.blk-flow` 上；清理 `.blk` 直接子节点
       * 拦不到它。判据与 `.blk` 白名单同一条：渲染层自己放的那几种之外都清掉。
       */
      const flow = rowFlowEl(blk)
      if (flow) {
        // 先把可能被浏览器摘掉的 `.tx` 壳收回来，再清流内游离节点（否则删空后<br>先被清、壳也丢了）
        this.recoverRowTx(blk)
        for (const c of Array.from(flow.childNodes)) {
          if (c.nodeType === Node.TEXT_NODE) {
            if ((c.textContent ?? '').trim() !== '') flow.removeChild(c)
            continue
          }
          if (c.nodeType !== Node.ELEMENT_NODE) continue
          const cl = c as HTMLElement
          if (
            cl.classList.contains('tx') ||
            cl.classList.contains('blk-tags') ||
            cl.classList.contains('mirror-head') ||
            cl.classList.contains('mirror-head-slot') ||
            cl.classList.contains('mirror-tail') ||
            cl.classList.contains('mirror-tail-slot') ||
            cl.classList.contains('mirror-title') ||
            cl.classList.contains('mirror-title-slot')
          ) {
            continue
          }
          flow.removeChild(c)
        }
        /**
         * **原生行尾移动落在正文流边界（标签槽之后）⇒ 归一化回正文槽**。
         *
         * `⌘→`／行尾移动把折叠插入点放到不可编辑的标签槽之后时，Chrome 把锚点放在
         * `.blk-flow` 自己身上（偏移在 `.tx` 之外）。语义上这就是「正文末尾」，
         * 不是跑丢的插入点——按流边界换算回正文偏移落进 `.tx`，别按模型旧选区
         * 收回去（收回去表现为「挂了块标签之后 ⌘→ 不移动」）。
         */
        if (node === flow) {
          const hit = this.flowBoundaryPos(node, s.anchorOffset)
          if (hit) {
            this.placeCaret(hit.id, hit.offset)
            if (this.caretInWritableTx()) return true
          }
        }
      }
    }
    // ② 光标按模型选区放回去
    if (this.sel) this.restoreSel()
    else s.removeAllRanges()
    return true
  }


  /**
   * **本行正文流边界（标签槽之后/之前）→ 正文槽内的同一位置**。
   *
   * 浏览器原生移动/拖选落在不可编辑标签槽之后时，锚点或焦点在 `.blk-flow` 自己身上
   * （偏移在 `.tx` 之外）；语义上它仍是正文首/末偏移。只认本编辑器自己的、可写且
   * `.tx` 可见的行；其它行（露面槽、只读行、镜像岛）返回 null 交给原逻辑。
   */
  private flowBoundaryPos(
    node: Node,
    off: number,
  ): { id: string; offset: number; pos: { node: Node; off: number } } | null {
    if (node.nodeType !== Node.ELEMENT_NODE) return null
    const el = node as HTMLElement
    const blk = el.closest<HTMLElement>('.blk[data-block-id]')
    const id = blk?.dataset.blockId
    if (!blk || !id || this.blockEl(id) !== blk || rowFlowEl(blk) !== el) return null
    const b = this.store.find(id)
    const tx = rowTxEl(blk)
    if (!b || !tx || tx.dataset.embedSlot === '1' || isReadonlyBlock(b) || !canWriteText(b) || !txShown(tx)) {
      return null
    }
    const offset = Math.max(0, Math.min(this.offsetIn(tx, el, off), plainLen(b.content)))
    const pos = this.posAt(id, offset)
    return pos ? { id, offset, pos } : null
  }

  /**
   * **把落在正文流边界上的选区端点收进 `.tx`**（折叠与扩选同一条路）。
   *
   * 只改锚在流边界上的那个端点，方向与另一端点（可能跨块）原样保留。
   * 不收紧的话，选区替换/删除会把不可编辑的标签槽连同 `.tx` 壳一起删掉
   * （`Shift+⌘→` 或拖选越过标签后打字：模型不动、chip 消失）。
   */
  private normalizeFlowBoundarySelection(): boolean {
    const s = document.getSelection()
    if (!s || s.rangeCount === 0) return false
    const a = s.anchorNode
    const f = s.focusNode
    if (!a || !f || !this.container.contains(a) || !this.container.contains(f)) return false
    const na = a.nodeType === Node.ELEMENT_NODE ? this.flowBoundaryPos(a, s.anchorOffset) : null
    const nf = f.nodeType === Node.ELEMENT_NODE ? this.flowBoundaryPos(f, s.focusOffset) : null
    if (!na && !nf) return false
    s.setBaseAndExtent(
      na ? na.pos.node : a,
      na ? na.pos.off : s.anchorOffset,
      nf ? nf.pos.node : f,
      nf ? nf.pos.off : s.focusOffset,
    )
    return true
  }

  /** 这一屏的行筛选（provider；`null` ＝ 这个编辑器没有筛选接缝——里层编辑器就是这样） */
  private rowFilter: (() => RowFilter | null) | null = null
  /** 焦点变化欠下的行重画（见 `scheduleRowFilterRepaint`） */
  private rowFilterRepaintDue = false
  private rowFilterRepaintTimer: number | null = null
  /** 指针按下期间的失焦先不撤光标标记：根描述行收起会挪走指针下的按钮（click 丢） */
  private caretClearPending = false
  /**
   * **当前编辑会话的工作集**：光标链、结构动作前后的落点、刚建/刚动的块。
   * 行筛选把它们当命中，避免 Enter 拆出的另一半／新建块被自己的镜头藏掉；
   * 不豁免整页。按不可变替换（新 Set），行投影的缓存键才看得见变化。
   */
  private pinned: ReadonlySet<string> = new Set()

  /**
   * **外部变化之后要不要／什么时候重排**的那份状态机（欠账、合并、补做、指针）。
   *
   * 冻结判据在这里给：正文只在焦点落进**里层编辑岛**（挂载区／查询视图／露面体的
   * 编辑器是独立的编辑岛）、或输入法组合期时冻。本容器自己的行被换掉是安全的，
   * 所以那不是「有人在这」——判成冻结的话，别的视图每改一次，正文就停在旧形状。
   *
   * ⚠️ 结构变化的欠账补做时按 `frozenHard` 判（只有组合期挡得住）：结构必须当场传播，
   * 「里层编辑岛有人」挡不住它——「改了树、另一处失焦才变」正是要修的病。
   */
  private readonly reloader = new ReloadPolicy({
    frozen: () => this.nestedEditorActive() || this.probe.isComposing || inputSession.isComposing,
    frozenHard: () => this.probe.isComposing || inputSession.isComposing,
    debounceMs: 0,
    onReload: (ids, structural) => this.reloadFromStore(true, ids, structural === true),
  })


  /** 当前选区在屏幕上的矩形（划选气泡要锚在它上方；空选区给 null） */
  selectionRect(): DOMRect | null {
    const s = document.getSelection()
    if (!s || s.rangeCount === 0 || s.isCollapsed) return null
    const range = s.getRangeAt(0)
    // 选区必须落在本编辑器内：编辑器被隐藏/换面后浏览器仍可能留着旧 Range，
    // 拿它锚定气泡会让激不出选区变化的离开场景把气泡留在屏幕上。
    if (!this.container.contains(range.startContainer) || !this.container.contains(range.endContainer)) return null
    const r = range.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) return null
    return r
  }

  selectionBarRect(): DOMRect | null {
    if (this.drag.active) return null
    const selection = document.getSelection()
    if (!selection?.rangeCount || selection.isCollapsed) return null
    const range = selection.getRangeAt(0)
    if (!this.container.contains(range.commonAncestorContainer)) return null
    const port = this.port.box()
    const top = Math.max(0, port.top)
    const bottom = Math.min(window.innerHeight, port.bottom)
    if (bottom <= top) return null

    // 跨块 Range 的矩形包含整行容器和块标。只量选中的正文，同行格式片段合并后再居中。
    const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
    walker.currentNode = range.startContainer
    const part = document.createRange()
    let line: DOMRect | null = null
    let end = top
    for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
      if (!(node instanceof Text)) continue
      if (range.comparePoint(node, 0) > 0) break
      if (!range.intersectsNode(node) || !node.parentElement?.closest('.tx')) continue
      part.setStart(node, node === range.startContainer ? range.startOffset : 0)
      part.setEnd(node, node === range.endContainer ? range.endOffset : node.length)
      for (const r of part.getClientRects()) {
        if (!r.width || !r.height || r.bottom <= top || r.top >= bottom) continue
        end = Math.max(end, Math.min(bottom, r.bottom))
        if (!line) line = DOMRect.fromRect(r)
        else if (r.top < line.bottom && r.bottom > line.top) {
          const left = Math.min(line.left, r.left)
          line.width = Math.max(line.right, r.right) - left
          line.x = left
        }
      }
      if (node === range.endContainer) break
    }
    if (!line) return null
    const y = Math.max(top, line.top)
    return new DOMRect(line.left, y, line.width, end - y)
  }

  caretBlock(): string | null {
    return this.sel?.aBlock ?? null
  }

  /**
   * **这一下作用于哪一行（当前目标块，唯一判据）**：
   *   · 自动镜像元素框选（蓝框） ⇒ 本编辑器里的宿主行；
   *   · 首尾/标题 chrome 落点（仅当宿主行就在本编辑器里）；
   *   · 否则文本光标所在块；没有选择 ⇒ `null`。
   *
   * 为什么不各自写 `sel?.aBlock ?? rows()[0]`：镜像元素框选是第三种选中态（`sel` 为空）。
   * 每个消费方各自回退 `rows()[0]` ⇒ 静默作用到界面第一行（页根块）：复制整页、
   * 剪切把页根标成待移动、画面反馈落在看不见的行上（用户看到的是「按了没反应」）。
   * 目标解析只该有这一份；没有选择时由调用方显式决定退到哪，不在这里偷偷退。
   *
   * 也不含「岛里源根归并宿主」——那是宿主行语义命令的判据（见 `mirrorHostTargetId`）。
   */
  focusBlockId(): string | null {
    if (this.mirrorSel !== null && this.isMirrorAtomicRow(this.mirrorSel)) return this.mirrorSel
    const host = this.mirrorHostOfChromeFocus()
    if (host && this.blockEl(host)) return host
    return this.sel?.aBlock ?? null
  }

  caretOffset(): number {
    return this.sel?.aOff ?? 0
  }

  /** 在正文坐标上实时测量；表单拿走 DOM 焦点后，锚仍随原行滚动，而不是消失。 */
  caretRectAt(id: string, offset: number): DOMRect | null {
    const pos = this.posAt(id, offset)
    if (!pos) return null
    const range = document.createRange()
    range.setStart(pos.node, pos.off)
    range.collapse(true)
    const rect = range.getBoundingClientRect()
    return rect.width || rect.height ? rect : (this.txEl(id)?.getBoundingClientRect() ?? null)
  }

  caretRect(): DOMRect | null {
    const s = document.getSelection()
    if (!s || s.rangeCount === 0) return null
    const r = s.getRangeAt(0).cloneRange()
    /**
     * 选区在编辑器外（弹窗/模态关闭后焦点掉回 body）：不能拿整片滚动容器当锚点——
     * 几万像素高的矩形会把菜单夹成顶部一条缝并算错落位。
     */
    if (!this.container.contains(r.startContainer)) return null
    r.collapse(true)
    let rect = r.getBoundingClientRect()
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      const host = this.txEl(this.blockOf(r.startContainer) ?? '')
      rect = (host ?? this.container).getBoundingClientRect()
    }
    return rect
  }

  /**
   * (块 id, 块内偏移) → DOM 位置。`placeCaret` 与 `selectAll` 共用。
   * ⚠️ 空块没有文本节点（只有 `<br>`）⇒ 落到元素位置（`tx.childNodes.length`），
   *    这是空行唯一能放光标的地方（与 `fillBlockText` 的 trailing `<br>` 是同一招）。
   */
  private posAt(id: string, offset: number): { node: Node; off: number } | null {
    const tx = this.txEl(id)
    if (!tx) return null
    const target = { node: tx as Node, off: 0 }
    let acc = 0
    let done = false
    /** walk 有没有摸到过正文内容：空块与「offset 越过正文末尾」的落点不同 */
    let sawContent = false
    const walk = (n: Node): void => {
      if (done || isTagChip(n)) return
      if (n.nodeType === Node.TEXT_NODE) {
        sawContent = true
        // 光标锚的零宽空格不占模型格：锚只是行缘光标的站位件（0 长），
        // 落在它上面的模型偏移 = 行缘那个位置本身
        const len = isCaretAnchorText(n) ? 0 : (n.textContent ?? '').length
        if (acc + len >= offset) {
          target.node = n
          target.off = Math.max(0, offset - acc)
          done = true
          return
        }
        acc += len
        return
      }
      if (n.nodeType === Node.ELEMENT_NODE && (n as HTMLElement).dataset.atomId) {
        sawContent = true
        if (acc + 1 > offset) {
          target.node = n.parentNode ?? tx
          target.off = Array.from((n.parentNode ?? tx).childNodes).indexOf(n as ChildNode)
          done = true
          return
        }
        acc += 1
        return
      }
      for (const c of Array.from(n.childNodes)) walk(c)
    }
    walk(tx)
    if (!done) {
      target.node = tx
      /**
       * 有正文的落到「正文末尾、chip 之前」（textEndOff 的职责）。
       * **没有正文的一律落到元素 0 位**（`<br>` 之前）：
       * 「br 之后 / br 与 chip 之间」都不是 Chrome 认的稳定光标位。
       *
       * ⚠️ 除了上面那一条（下一次按键前 Chrome 会自己把光标挪走，随后的删除键
       *    按挪错的位置走原生删除，把整行的内联元素整段摘掉——`↵` 归类后的空行
       *    真踩过），它还有第二个后果：**输入法在 (tx, 1) 上组合不起来**。
       *    实测（`checks/probe-ime-live.mjs`）：空块里敲 `nihao`，第一个字母 `n`
       *    被冻结成正文，随后又起一次 `compositionstart`，结果成 `n你好`。
       *    Chrome 在 `<br>` 之后那个位置插入预编辑串时会把 `<br>` 摘掉，组合区间
       *    当场失焦 ⇒ 上一次组合被当作已提交。而 (tx, 0) 上同一串拼音干净
       *    （`probe-ime-matrix.mjs` 的假块对照）。新建的块**总是空的**，所以这条
       *    正好压在「↵ 建块后马上打中文」这条最常用的路上。
       */
      target.off = sawContent ? textEndOff(tx) : 0
    }
    return target
  }

  /**
   * **程序化落光标并接管焦点**：命令面／自动化运行完之后用。
   *
   * 只 `placeCaret` 不够：菜单/面板运行完时焦点还在浮层（或 body）上，选区写进去了
   * 但光标不画、打字也进不去——用户读到的就是「落点没生效」。焦点规则与结构动作同一条
   * （`takeFocusForCaret`：不抢里层编辑岛、不抢用户正打字别处）。
   */
  placeCaretAndFocus(id: string, offset: number): void {
    this.ensureCaretRowVisible(id)
    this.takeFocusForCaret(id)
    this.focusAt(id, offset)
  }

  /**
   * **落光标前把目标行叫出来**：虚拟化窗口外的行先换窗挂载，视口外的再滚进最近边。
   * 结构动作可能把新块插到当前子树之外（⌥↵ 落父级兄弟位），行不在窗口里时
   * `placeCaret` 找不到 `.tx` 会静默落空 —— 焦点与选区停在旧块，用户读作失焦。
   */
  private ensureCaretRowVisible(id: string): void {
    if (!this.blockEl(id) && this.virtualize && this.rowPosition(id) !== undefined) this.applyWindow(id)
    const el = this.blockEl(id)
    if (!el) return
    const area = this.port.box()
    const box = el.getBoundingClientRect()
    if (box.top < area.top || box.bottom > area.bottom) el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  /**
   * **跳到这一块**（用户意图的落点）：块选区到此为止，光标落过去。
   *
   * 两个选区不能同时活着：它们同时在场时，方向键从哪一行出发、⌫ 删谁都要再判一次。
   * 而「跳到某一块」是天然的结束点——点卡片的下一站、面板跳块、命令面聚焦都从这里进来。
   *
   * 为什么不是 `placeCaret` 自己收：那个是**写光标**的底层入口，块菜单要靠它在
   * **选区在场时**把光标放进目标块（菜单项按光标块执行，选区仍要多作用于整组）。
   * 语义分开——写光标不碰选区，跳过去才结束它。
   */
  focusAt(id: string, offset = 0): void {
    this.ensureCaretRowVisible(id)
    this.bsel.clearBlockSelection()
    this.placeCaret(id, offset)
  }

  placeCaret(id: string, offset: number, extend = false): void {
    this.clearMirrorSelection()
    if (!extend && this.isLiveAutoMirrorRow(id)) {
      if (this.selectMirrorElement(id)) return
      this.mirrorPlacementOf(id)?.enterFrom(offset > 0 ? -1 : 1)
      return
    }
    const b = this.store.find(id) ?? locate(this.doc, id)?.block
    if (!b || !canWriteText(b)) return
    const pos = this.posAt(id, offset)
    if (!pos) return
    const changed =
      this.sel?.aBlock !== id || this.sel?.aOff !== offset || this.sel?.hBlock !== id || this.sel?.hOff !== offset
    /**
     * **名字行藏起来时先把行叫出来再落 Range**：`display:none` 里的选区在 Chrome
     * 里不画光标。`data-caret` 是既有的“浏览器此刻在这一行”标记，CSS 同一格既
     * 控制占位显隐，也把藏起来的名字行临时叫出来；失焦由 `clearCaretMark` 收回。
     */
    const row = this.blockEl(id)
    if (row?.dataset.nameHidden === '1') row.dataset.caret = '1'
    const r = document.createRange()
    r.setStart(pos.node, pos.off)
    r.collapse(true)
    const s = document.getSelection()
    if (!s) return
    if (!extend) s.removeAllRanges()
    s.addRange(r)
    this.sel = { aBlock: id, aOff: offset, hBlock: id, hOff: offset }
    this.selDirection = null
    this.markCaret()
    /**
     * 写了模型选区就要宣布：这里先改 `sel`，随后到的 `selectionchange` 在 `syncSel`
     * 里比对会判「没变」而吞掉通知 ⇒ 原子边缘点击放光标后，划选气泡等不到
     * 「选区塌了」那一刻（与 ⌘A 第一档写完发 `selChange` 同一条口径）。
     */
    if (changed) {
      this.bsel.paintTextCoverage()
      this.events.selChange?.()
    }
  }

  /**
   * **原子边缘 6px 带的点击吸附**（editor-events 的 mousedown 先于原生放置调它）。
   *
   * 行内原子是 `contenteditable=false` 的整格：它的左右缝隙没有文本几何，
   * 原生点击放置会把光标吸到**另一侧**（点左缘落原子后——真机实测）。
   * 光标锚（行首/行尾的空文本节点）接得住**键盘**导航，接不住点击——锚零宽，
   * Chrome 的命中测不到它。⇒ 点击带内由编辑器自己放光标：`offsetIn` 把带内
   * 任意位置换算成原子前的模型偏移（原子占 1 格），`placeCaret` 走 `posAt`
   * 落进锚/文本节点——竖线画得出、按键落得进（行尾锚的同一条证据）。
   *
   * 带含原子盒**两端各 4px**：结构线款与正文齐平后，「点引用左侧」落的就是
   * 原子盒自己的左边缘（外面已经没有缝可点）。原子**内部**的点击照旧走
   * 原生放置＋click 导航——只有贴边 4px 例外，那已经是「点边缘放光标」的意图。
   * 返回认领原子的 run id（调用方用它豁免紧随的 click 导航）；不在带内 ⇒ null
   * （调用方照常走原生放置与拖选起手）。
   */
  caretAtAtomEdge(blockId: string, tx: HTMLElement, x: number, y: number): string | null {
    const BAND = 6
    const EDGE = 4
    for (const atom of tx.querySelectorAll<HTMLElement>('[data-atom-id]')) {
      const rects = [...atom.getClientRects()].filter((r) => r.width > 0 || r.height > 0)
      const before = this.offsetIn(tx, atom, 0)
      let off: number | null = null
      for (const r of rects.length ? rects : [atom.getBoundingClientRect()]) {
        if (y < r.top || y > r.bottom) continue
        if (x >= r.left - BAND && x < r.left + EDGE) { off = before; break }
        if (x > r.right - EDGE && x <= r.right + BAND) { off = before + 1; break }
      }
      if (off === null) continue
      this.focusSelf({ preventScroll: true })
      this.placeCaret(blockId, off)
      return atom.dataset.atomId ?? null
    }
    return null
  }

  /**
   * **点击落在原子内部 ⇒ 光标收到原子边**（显示名放开选中之后的补丁）。
   *
   * `.atom-label` 放开 `user-select:text`（划选要带上显示名）之后，原生放置会把
   * 选区落进 label 的文本节点——那是 `contenteditable=false` 盒子里的**不可编辑区**：
   * 焦点在编辑器上、选区却站不到可写槽里 ⇒ 之后打字既不走原生（Chrome 对不可编辑
   * 锚点丢弃输入）也不走接管（没有 beforeinput 可拦），静默丢字。
   * 吸附带（左右各 4px）只盖住边缘，点在原子**中间**（长显示名的日常落点）不受它保。
   * ⇒ mousedown 落进原子盒内部时收光标到**最近的原子边**：点哪半边收哪一侧，
   *   光标总在可写槽里；拖选起手不在这里判（mousemove 的选区更新自会接手）。
   *
   * @returns 收了 ⇒ 那枚原子的 id；没落在原子内部 ⇒ null（原生放置照旧）
   */
  caretInsideAtom(blockId: string, tx: HTMLElement, x: number, y: number): string | null {
    const atoms = [...tx.querySelectorAll<HTMLElement>('[data-atom-id]')]
    if (atoms.length === 0) return null
    /**
     * 落点在原子盒内 ⇒ 那一枚；落在行间 gap ⇒ y 距离最近的那枚——
     * 原生放置对 gap 的落点是「旁边行里最近的文本节点」，而显示名可选中后那
     * 正是 label 的不可编辑文本 ⇒ 打字从此丢。y 距离用「盒外的纵向距离」比。
     */
    let best: { atom: HTMLElement; r: DOMRect; d: number } | null = null
    for (const atom of atoms) {
      const r = atom.getBoundingClientRect()
      const insideY = y >= r.top && y <= r.bottom
      const dy = insideY ? 0 : y < r.top ? r.top - y : y - r.bottom
      if (!best || dy < best.d) best = { atom, r, d: dy }
    }
    if (!best) return null
    const r = best.r
    // x 在盒外横向太远 ⇒ 不是这行的原子（点击在空白天花板），交给原生路径
    if (x < r.left - 24 || x > r.right + 24) return null
    const before = this.offsetIn(tx, best.atom, 0)
    /**
     * 选**离起点还是离终点近**，不是拿整个盒子的中线分。
     * 长的引用显示名会折成多行：`getBoundingClientRect()` 是各行的并集，
     * 点最后一行末尾时 x 可能仍小于并集中线 ⇒ 旧写法把光标送回引用前面。
     * `getClientRects()` 的第一段/最后一段才分别是这一枚原子的视觉起点与终点。
     */
    const rects = [...best.atom.getClientRects()].filter((x) => x.width > 0 || x.height > 0)
    const first = rects[0] ?? r
    const last = rects[rects.length - 1] ?? r
    const dStart = (x - first.left) ** 2 + (y - (first.top + first.bottom) / 2) ** 2
    const dEnd = (x - last.right) ** 2 + (y - (last.top + last.bottom) / 2) ** 2
    const off = dEnd < dStart ? before + 1 : before
    this.focusSelf({ preventScroll: true })
    this.placeCaret(blockId, off)
    return best.atom.dataset.atomId ?? null
  }

  /**
   * **⌘A：渐进全选**。阶梯：当前块正文 → 同级层（含各自可见子树）→ 父块子树 →
   * 父级的同级层 → 祖父…… → 这一屏全部可见行。规划在 `select-all-plan.ts`，
   * 下一档由当前选区形态派生，不存阶段位。
   *
   * 为什么不是一次全选整屏：全选的爆炸半径必须由**按出来的次数**决定。
   * 旧实现第一次就把整屏交给浏览器（跨块文本选区），而跨块文本删除不支持
   * ⇒ 按删除只改 DOM、模型一块没少，刷新全回来（实测）。
   *
   * 为什么仍必须自己接管：编辑区含 `contenteditable=false` 子树时，
   * Chrome 原生全选会**退化成空选区**（实测：journal 只读后 231 字／4 块 → 0 字／1 块）。
   * 焦点在表单输入框／里层编辑宿主时例外：放回浏览器，不劫持它们自己的全选。
   *
   * 每一档都必须是**模型能执行的选区**：文本档限于单块（原生删除会走 input 同步）；
   * 再往上全部是块选区（删除走 `BlockSelection.deleteBlocks`）。这样没有任何一档
   * 把「跨块文本删除」这种 DOM 先改、模型不动的状态交出去。
   */
  selectAll(): boolean {
    const active = document.activeElement
    const container = this.container
    const editableHost = active instanceof HTMLElement ? active.closest('[contenteditable="true"]') : null
    const action = planSelectAll({
      doc: this.doc,
      rows: this.rows(),
      sel: this.sel,
      blockSelectionIds: this.bsel.blockSel ? this.bsel.blockSelectionIds() : null,
      caretBlockId: this.caretBlock(),
      focus: selectAllFocusTarget({
        onEditorContainer: active === container,
        formControl: active instanceof HTMLElement && Boolean(active.closest('input, textarea, select')),
        contentEditableHost: editableHost !== null && editableHost !== container,
      }),
    })
    if (action.kind === 'native') return false
    if (this.mirrorSel !== null) this.clearMirrorSelection()
    if (action.kind === 'swallow') return true
    if (action.kind === 'select-blocks') {
      if (!this.bsel.selectIds(action.ids, action.anchor)) this.bsel.selectAllBlocks()
      return true
    }
    const id = action.blockId
    const a = this.posAt(id, 0)
    const b = this.posAt(id, action.len)
    const sel = document.getSelection()
    if (!a || !b || !sel) return true
    const r = document.createRange()
    r.setStart(a.node, a.off)
    r.setEnd(b.node, b.off)
    sel.removeAllRanges()
    sel.addRange(r)
    this.sel = { aBlock: id, aOff: 0, hBlock: id, hOff: action.len }
    this.selDirection = null
    this.markCaret()
    this.events.selChange?.()
    return true
  }

  /* --------------------------------------------------------- 块选区 */

  /** 模型选区的两端都仍在当前文档、可写、偏移合法、正文槽已挂载 */
  private selEndpointsValid(s: Sel): boolean {
    const all = flatten(this.doc)
    const a = all.find((b) => b.id === s.aBlock)
    const h = all.find((b) => b.id === s.hBlock)
    if (!a || !h || !canWriteText(a) || !canWriteText(h)) return false
    if (s.aOff < 0 || s.hOff < 0 || s.aOff > plainLen(a.content) || s.hOff > plainLen(h.content)) return false
    const aTx = this.txEl(s.aBlock)
    const hTx = this.txEl(s.hBlock)
    if (!aTx || !hTx) return false
    return !aTx.closest('[data-readonly]') && !hTx.closest('[data-readonly]')
  }

  /** 把模型选区两端投回 DOM（保留 anchor/focus 方向）；调用方负责先校验 `selEndpointsValid` */
  private applySelRange(s: Sel, backward: boolean): void {
    const a = this.posAt(s.aBlock, s.aOff)
    const h = this.posAt(s.hBlock, s.hOff)
    if (!a || !h) return
    const sel = document.getSelection()
    if (!sel) return
    /**
     * 名字行藏起来时先把行叫出来再落 Range：`display:none` 里的选区在 Chrome
     * 里不画光标（与 `placeCaret` 同一条）。
     */
    for (const id of new Set([s.aBlock, s.hBlock])) {
      const row = this.blockEl(id)
      if (row?.dataset.nameHidden === '1') row.dataset.caret = '1'
    }
    /**
     * 用 `setBaseAndExtent` 而不是 Range/addRange：Range 只有文档序，反向划选会被
     * 掰成正向。模型的 a/h 是归一化的两端，方向另记在 `selDirection` / `ViewState`。
     */
    if (backward) sel.setBaseAndExtent(h.node, h.off, a.node, a.off)
    else sel.setBaseAndExtent(a.node, a.off, h.node, h.off)
  }

  private restoreSel(): void {
    const s = this.sel
    if (!s) return
    if (!this.selEndpointsValid(s)) {
      /**
       * 目标块不在/不可写/偏移越界/槽没挂：不动当前 DOM 选区（不覆盖用户刚落的
       * 新落点）；只有块结构本身失效才清掉模型记忆。
       */
      const all = flatten(this.doc)
      const a = all.find((b) => b.id === s.aBlock)
      const h = all.find((b) => b.id === s.hBlock)
      if (!a || !h || !canWriteText(a) || !canWriteText(h)) {
        this.sel = null
        this.selDirection = null
      }
      return
    }
    if (isCollapsed(s)) {
      this.placeCaret(s.aBlock, s.aOff)
      return
    }
    this.applySelRange(s, this.selectionBackwardFor(s))
    this.sel = s
    this.markCaret()
    this.bsel.paintTextCoverage()
    this.events.selChange?.()
  }

  /**
   * 把模型选区整段重新投回 DOM（含跨块 Range，保留方向）。
   *
   * 批量结构动作会重排行 DOM，原生 Range 随旧节点一起没掉；只按 `setSel` 的跨块
   * 那档落一个末块光标，用户划的那一段就消失了。
   */
  reprojectSel(): void {
    const s = this.sel
    if (!s || isCollapsed(s)) return
    if (!this.selEndpointsValid(s)) return
    this.applySelRange(s, this.selectionBackwardFor(s))
    this.sel = s
    this.markCaret()
    this.bsel.paintTextCoverage()
    this.events.selChange?.()
  }

  /**
   * **设置模型选区**（并尽量同步到 DOM）。
   *
   * 为什么要有公开入口：`⌘A` 是从 DOM 反推模型的，而**跨块删除**要从模型发起
   * （用户在块选区上按删除键时，DOM 选区已经被浏览器动过了）。
   * 给一个显式的设置点，测试与命令面都不用去手搓 Range。
   */
  setSel(s: Sel | null): void {
    this.bsel.clearBlockSelection()
    if (!s) {
      this.sel = null
      this.selDirection = null
      return
    }
    const a = this.store.find(s.aBlock) ?? locate(this.doc, s.aBlock)?.block
    const h = this.store.find(s.hBlock) ?? locate(this.doc, s.hBlock)?.block
    if (!a || !h || !canWriteText(a) || !canWriteText(h)) {
      this.sel = null
      this.selDirection = null
      return
    }
    const backward = this.selectionBackwardFor(s)
    this.placeRange(s, backward)
    this.sel = s
    this.selDirection = isCollapsed(s) ? null : { key: selectionKey(s), backward }
  }

  private placeRange(s: Sel, backward = this.selectionBackwardFor(s)): void {
    /**
     * ⚠️ **复用 `posAt`，不要在这里再抄一份「偏移 → DOM 位置」**：
     * 这一份漏了原子（`data-atom-id`），也不认「空块落到元素 0 位」那条
     * （见 `posAt` 的注释）——两处各判一次，空块上的输入法就会有一边仍然坏着。
     */
    this.applySelRange(s, backward)
    this.sel = s
  }

  /**
   * 原子边缘起拖的文字选区：锚在按下那一格，焦点跟指针落点。
   *
   * 不能用 `setSel`（它按模型归一化两端后再套存过的方向）：拖选方向必须由
   * 锚定在按下处给出，否则继续拖/松手后的 ⇧ 方向键会从另一端生长。
   * `setBaseAndExtent` 把方向留在 DOM 上，随后 `syncSel` 读回并记入 `selDirection`。
   */
  dragTextRange(anchor: { blockId: string; off: number }, focus: { blockId: string; off: number }): void {
    if (!this.selEndpointsValid({ aBlock: anchor.blockId, aOff: anchor.off, hBlock: focus.blockId, hOff: focus.off })) return
    const a = this.posAt(anchor.blockId, anchor.off)
    const h = this.posAt(focus.blockId, focus.off)
    const sel = document.getSelection()
    if (!a || !h || !sel) return
    for (const id of new Set([anchor.blockId, focus.blockId])) {
      const row = this.blockEl(id)
      if (row?.dataset.nameHidden === '1') row.dataset.caret = '1'
    }
    sel.setBaseAndExtent(a.node, a.off, h.node, h.off)
  }

  /* --------------------------------------------------------- 事务入口 */

  /**
   * 事务：**一次快照 ＋ 一次渲染**（「事务＝所有观察者的共同原子单位」的最小形态）。
   * 所有命令都经此改模型，没有第二条写入路径。
   */
  tx(kind: UndoKind, fn: () => void, rerender: 'all' | 'block' | 'none' = 'all'): void {
    this.beginUndoEntry()
    const caret = this.sel
    try {
      fn()
    } catch (e) {
      // 写抛错 ⇒ 这一次动作没有发生：丢弃捕获并退深度，别把 ⌘Z 永久留在半开状态
      this.abortUndoEntry()
      throw e
    }
    this.finishUndoEntry(kind)
    if (rerender === 'all') this.renderAll()
    else if (rerender === 'block' && caret) this.renderBlock(caret.aBlock)
    if (caret) this.placeCaret(caret.aBlock, caret.aOff)
    this.emitChange(kind === 'structural' ? 'struct' : 'text')
  }

  /**
   * 结构操作的**同一笔收尾**：记撤销 → 整树重排 → 落光标 → 广播。
   *
   * 与 `tx` 的分工：`tx` 管「原位改、光标不动」；结构操作把光标落到**新位置**
   * （新块、保留块、并合点），还常带「改动涉及哪些块」的提示——那两个自由度
   * 就是这里仅有的参数。捕获与 `write` 留在调用方：写前的校验与准备各不相同，
   * 硬收进来只是把分叉改成参数汤（run 级的 `commitContent` 是同一判据收的）。
   */
  /** （协作对象同用：剪贴板的整组移动以它收尾，与编辑器内的结构动作同一条不变量尾段） */
  structTail(caret?: { id: string; off: number } | null, ids?: readonly string[]): void {
    this.pinEdit(caret ?? null, ids)
    this.finishUndoEntry('structural')
    // 常态布局走 keyed 行对账：只换受影响的可见行，别的行一帧不离档（悬停淡入不重播）。
    if (!this.render.reconcileRows()) this.renderAll()
    if (caret) {
      if (this.isLiveAutoMirrorRow(caret.id)) {
        if (this.selectMirrorElement(caret.id)) this.focusSelf({ preventScroll: true })
        else this.mirrorPlacementOf(caret.id)?.enterFrom(caret.off > 0 ? -1 : 1)
      } else {
        this.ensureCaretRowVisible(caret.id)
        this.takeFocusForCaret(caret.id)
        this.placeCaret(caret.id, caret.off)
      }
    }
    this.emitChange('struct', ids)
    // 可见性兜底：这一步结构动作之后，光标落在了本视图看不见的块上 ⇒ 回源。
    // ⚠️ 看**该落的**那块，不是 `this.sel`：落点不可见时 `placeCaret` 落不下光标，
    //    `sel` 还停在旧块上（旧块当然可见，判它就永远验不出「落空」）。
    this.ensureCaretVisible(caret?.id)
  }

  /* ---------------------------------------------------------- 行样式 */

  /**
   * **改一行的行样式**（一条撤销条目、只重画这一行）。
   *
   * 拒绝路径（非正文骨架／身份块／有子块转 `p`）返回 `false`，一个字节都不改；
   * 命令面用 `styleBlockReason` 给一句实话。
   */
  setStyle(target: string | readonly string[], style: BlockStyle): boolean {
    const ids = typeof target === 'string' ? [target] : target
    const targets = [...new Set(ids)]
      .map((id) => this.store.find(id) ?? locate(this.doc, id)?.block)
      .filter((b): b is Block => b !== undefined && styleBlockReason(b, style) === null && styleOf(b) !== style)
    if (targets.length === 0) return false
    this.beginUndoEntry()
    const ok = this.write((tx) => {
      for (const b of targets) tx.patch(b.id, (x) => setBlockStyle(x, style))
      return true
    })
    if (!ok) {
      this.abortUndoEntry()
      return false
    }
    this.structTail(null, targets.map((b) => b.id))
    return true
  }

  /**
   * **切换文档模式**（写 `_docMode`，一条撤销条目）。
   *
   * 只写这一个布尔：`_style`／`children` 一个字节不动。切到文档不会自动把大纲
   * 转成段落——那走显式的「转为文档（这一层）」，可撤销、不静默改数据。
   * 这一屏正是这个根时，呈现立刻重算并整页重画（宽度与缩进换了）。
   */
  toggleDocMode(id?: string): boolean {
    const target = id ?? this.doc.focusRootId
    if (!target) return false
    const b = this.store.find(target) ?? locate(this.doc, target)?.block
    if (!b) return false
    const on = !docModeOf(b)
    this.beginUndoEntry()
    const ok = this.write((tx) => {
      if (on) tx.setProp(target, DOC_MODE_PROP, true)
      else tx.clearProp(target, DOC_MODE_PROP)
      return true
    })
    if (!ok) {
      this.abortUndoEntry()
      return false
    }
    this.syncPresentation()
    this.structTail(null, [target])
    return true
  }

  /**
   * **把段落转成列表项，并接着做原动作**（`paragraphAsParent` 的确认回调）。
   *
   * 转换与继续用**一个命令分组**收成一步撤销：先补 `ul`，再跑传进来的动作
   * （缩进／拖入／＋ 会自己开事务）。若转换写不进去（块已删）就什么都不做。
   */
  convertParagraphAnd(parentId: string, retry: () => void): void {
    const b = this.store.find(parentId) ?? locate(this.doc, parentId)?.block
    if (!b || styleOf(b) !== 'p') {
      retry()
      return
    }
    this.beginUndoGroup()
    const ok = this.write((tx) => {
      tx.patch(parentId, (x) => {
        setBlockStyle(x, 'ul')
      })
      return true
    })
    if (!ok) {
      this.abortUndoGroup()
      return
    }
    try {
      retry()
    } catch (e) {
      this.abortUndoGroup()
      throw e
    }
    this.endUndoGroup('structural')
  }

  /**
   * 给 `p` 加子块的动作走到这里：把「要不要转成列表项」交给装配层（确认框在 `ui`）。
   * 返回 `true` ＝ 已交给装配层，调用方**不要再继续**原动作。
   */
  requestParagraphParent(parent: Block | undefined, retry: () => void): boolean {
    if (!parent || styleOf(parent) !== 'p') return false
    this.events.paragraphAsParent?.(parent.id, retry)
    return true
  }

  /**
   * **「转为文档（这一层）」**：把当前容器（聚焦根；没有就取唯一装载根）的**直接子块**
   * 里没有显式 `_style` 的那些一次写成 `h`（有活子块）／`p`（叶子）。
   *
   * 显式 `ul`／`ol`／`p`／`h` 一律不动：用户写下的样式比「文档化」更具体。只这一层，
   * 不递归——子节里再跑一次。一条事务、一步撤销。返回改了几块。
   */
  toDocumentLayer(rootId?: string): number {
    const id = rootId ?? this.doc.focusRootId ?? (this.doc.roots.length === 1 ? this.doc.roots[0]!.id : undefined)
    if (!id) return 0
    const root = this.store.find(id) ?? locate(this.doc, id)?.block
    if (!root) return 0
    const targets = unstyledDirectChildren(root)
    if (targets.length === 0) return 0
    this.beginUndoEntry()
    const ok = this.write((tx) => {
      for (const k of targets) tx.patch(k.id, (b) => setBlockStyle(b, hasLiveChildren(b) ? 'h' : 'p'))
      return true
    })
    if (!ok) {
      this.abortUndoEntry()
      return 0
    }
    this.structTail(null, targets.map((k) => k.id))
    return targets.length
  }

  /**
   * **结构动作的焦点跟着光标走。**
   *
   * 结构动作常常从里层编辑岛发起（代码块里按 ⌘⇧↵／⌘⇧D／块末 ↓），而重排会把岛的 DOM
   * 搬走或摘掉 ⇒ 焦点落在 body，或还留在岛里。只搬 DOM Range 不够：竖线画在新块上，
   * 按键仍归岛或无人接收（实测：⌘⇧↵ 建了上一块，打的字进了代码；删块之后一个字打不进）。
   * 焦点在**别的编辑器**里则不动——那台的命令该它自己收尾。
   */
  private takeFocusForCaret(targetId: string): void {
    const active = document.activeElement as HTMLElement | null
    if (active && active !== document.body && !this.container.contains(active)) {
      /**
       * 不抢**另一处正在编辑的面**（另一台编辑器/输入框）与仍开着的浮层；
       * 按钮、顶栏等不可编辑 chrome 不算「用户正在打字」，命令产出了光标就该归正文。
       */
      if (active.closest?.('input, textarea, select, [contenteditable="true"], .layer, .popover')) return
    }
    const island = active?.closest?.(`[${EDIT_ISLAND_ATTR}]`)
    // 落点就在这座岛自己的那一行里 ⇒ 焦点归岛（岛内编辑期间外层不抢）
    if (island && this.blockEl(targetId)?.contains(island)) return
    this.focusSelf({ preventScroll: true })
  }

  undoStep(): void {
    this.undoRedoStep('undo')
  }

  redoStep(): void {
    this.undoRedoStep('redo')
  }

  /** 撤销/重做同一支：产出的 op 与一次普通编辑同路（交回装配层，并进待落盘队列） */
  private undoRedoStep(dir: 'undo' | 'redo'): void {
    this.editBase = null
    const prevCaretId = this.caretBlock()
    const prevParentId = prevCaretId ? (locate(this.doc, prevCaretId)?.parent?.id ?? null) : null
    const prevRow = prevCaretId ? this.rowPosition(prevCaretId) : undefined
    const applyResult = (selResult: Sel | null | undefined): void => {
      /**
       * 撤销改的是**模型**，不该顺手把块选区换成光标：选区是这次动作的主人（删了哪几块、
       * 缩进哪几块都按它记的），换掉等于把用户的选中态撤没了。两个选区不能同时活着 ⇒
       * 选区在场时只丢光标，不投影。
       */
      const nextSel = selResult ?? null
      this.sel = this.bsel.hasBlockSelection() ? null : nextSel
      const sameRow = prevCaretId && this.sel?.aBlock === prevCaretId && this.sel.hBlock === prevCaretId
      const before = sameRow ? this.blockEl(prevCaretId)?.getBoundingClientRect() : undefined
      this.reloadFromStore(false)
      const mirrorTarget =
        nextSel?.aBlock ??
        (prevCaretId && this.isLiveAutoMirrorRow(prevCaretId)
          ? prevCaretId
          : prevParentId && this.isLiveAutoMirrorRow(prevParentId)
            ? prevParentId
            : null)
      // 焦点在里层编辑岛（镜像标题/尾格）时撤销只刷数据，不把光标抢回宿主
      if (!this.nestedEditorActive()) {
        if (this.landAcrossMirror(nextSel)) {
          // 落点在镜像边界的另一侧，已由那一侧接管
        } else if (!this.bsel.hasBlockSelection() && mirrorTarget && this.isLiveAutoMirrorRow(mirrorTarget)) {
          if (this.selectMirrorElement(mirrorTarget)) this.focusSelf({ preventScroll: true })
          else this.restoreSel()
        } else {
          if (before && prevCaretId) this.render.keepInputVisible(prevCaretId, before)
          this.restoreSel()
          this.landAfterHistory(prevCaretId, prevRow)
        }
      }
      // 恢复的选区由 thunk 写回、restoreSel 只落端点：气泡要按新选区重算（开或关）
      this.events.selChange?.()
      this.emitChange('struct')
    }
    const backend = remoteUndoBackend
    if (backend) {
      backend.step(dir, this.sel, (res) => {
        if (!res) return
        applyResult((res.sel as Sel | null | undefined) ?? null)
      })
      return
    }
    const r = dir === 'undo' ? this.store.undo(this, this.sel) : this.store.redo(this, this.sel)
    if (!r) return
    withHistoryMotion(this, dir, r.ops, () => {
      this.events.undoOps?.(r.ops)
      applyResult(r.sel)
    })
  }

  /**
   * 撤销/重做的落点跨过镜像边界时交给另一侧：
   *   · 岛里撤销、条目从宿主蓝框出发 ⇒ 收回原子态并还给宿主蓝框；
   *   · 岛里撤销、这面镜像本身没了 ⇒ 光标落回外层那一行；
   *   · 宿主里重做、落点是源子树里的块 ⇒ 进那座岛落光标。
   */
  private landAcrossMirror(sel: Sel | null): boolean {
    if (!sel || this.bsel.hasBlockSelection()) return false
    if (this.mirrorBody && this.embedHostId === sel.aBlock) {
      const host = this.store.find(sel.aBlock)
      if (host && isEmbedBlock(host)) return this.returnMirrorToAtomic()
    }
    if (locate(this.doc, sel.aBlock)) return false
    // 这一步把镜像本身撤掉了：岛马上被拆，光标归外层编辑器
    const owner = this.embedOwner
    if (owner && owner !== this && locate(owner.doc, sel.aBlock)) {
      this.sel = null
      this.container.blur()
      owner.reloadFromStore(true)
      owner.placeCaretAndFocus(sel.aBlock, sel.aOff)
      return true
    }
    for (const placement of this.mirrorPlacements.values()) {
      if (placement.focusSource?.(sel.aBlock, sel.aOff)) {
        this.sel = null
        return true
      }
    }
    return false
  }

  /** 蓝框只在原子态成立：源有子块且正展开时先收起，再把焦点交回宿主 */
  private returnMirrorToAtomic(): boolean {
    const root = this.doc.roots[0]
    if (!root || !this.returnEmbedMirror) return false
    this.sel = null
    if (hasLiveChildren(root) && !isFolded(this.doc, root.id)) this.toggleCollapse(root.id)
    return this.returnEmbedMirror()
  }

  /** 光标所在块被这一步撤掉、条目又没记落点 ⇒ 落到原位置上方最近的可写行，键盘不许悬空 */
  private landAfterHistory(prevCaretId: string | null, prevRow: number | undefined): void {
    if (this.sel !== null || this.mirrorSel !== null || this.bsel.hasBlockSelection()) return
    if (prevCaretId === null || prevRow === undefined || locate(this.doc, prevCaretId)) return
    const rows = this.rows()
    for (let i = Math.min(prevRow - 1, rows.length - 1); i >= 0; i--) {
      const b = rows[i]!.block
      if (!canWriteText(b) && !this.isLiveAutoMirrorRow(b.id)) continue
      this.placeCaretAndFocus(b.id, plainLen(b.content))
      return
    }
  }

  /** 当前显式分组在宿主账本里的 action id（内核模式下供外部事务并入同一条撤销） */
  groupedRemoteAction(): string | null {
    return this.entryGroupDepth > 0 ? this.remoteAction : null
  }

  /** 登记/注销本编辑器的镜像摆放控制器（返回清理函数；清理只摘自己那一份） */
  registerMirrorPlacement(hostId: string, placement: MirrorPlacementController): () => void {
    this.mirrorPlacements.set(hostId, placement)
    placement.setReadOnly(this.readOnly)
    return () => {
      if (this.mirrorPlacements.get(hostId) === placement) this.mirrorPlacements.delete(hostId)
    }
  }

  mirrorPlacementOf(hostId: string): MirrorPlacementController | undefined {
    return this.mirrorPlacements.get(hostId)
  }

  /** 这一行此刻是不是「身体接管了 `.tx` 的活自动镜像宿主」 */
  isLiveAutoMirrorRow(id: string): boolean {
    const el = this.blockEl(id)
    return Boolean(el && el.dataset.mirror === 'auto' && el.dataset.embed === '1')
  }

  /**
   * 自动镜像此刻能不能作为**宿主中的单个元素**框选：收起或无子块才算。
   * 展开有子块时按普通块逻辑走（不建单元素框选区）。身体还没挂出根行时按默认收起算。
   */
  isMirrorAtomicRow(id: string): boolean {
    const el = this.blockEl(id)
    if (!el || el.dataset.mirror !== 'auto' || el.dataset.embed !== '1') return false
    const row = el.querySelector<HTMLElement>(
      ':scope > .blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"]',
    )
    if (!row) return true
    return row.dataset.hasChildren !== '1' || row.dataset.collapsed === '1'
  }

  /** 镜像宿主首尾/标题落点所在的宿主行；没有则 null */
  private mirrorHostOfChromeFocus(): string | null {
    const active = document.activeElement
    if (!(active instanceof HTMLElement)) return null
    if (!active.closest('.mirror-head, .mirror-tail, .mirror-title, .mirror-head-slot, .mirror-tail-slot, .mirror-title-slot')) {
      return null
    }
    const body = active.closest<HTMLElement>('.blk-embed-body')
    const hostId = body?.closest<HTMLElement>('.blk[data-block-id]')?.dataset.blockId ?? ''
    if (!hostId) return null
    if (this.embedHostId === hostId) return hostId
    const row = this.blockEl(hostId)
    return row?.dataset.mirror === 'auto' && this.container.contains(row) ? hostId : null
  }

  /**
   * 这一下作用在哪个镜像宿主行上（蓝框选中／首尾标题落点／展开根行）。
   * 子块与正文编辑返回 null，保留普通块语义。
   */
  mirrorHostTargetId(): string | null {
    if (this.mirrorSel !== null && this.isMirrorAtomicRow(this.mirrorSel)) return this.mirrorSel
    const byChrome = this.mirrorHostOfChromeFocus()
    if (byChrome) return byChrome
    if (this.mirrorBody && this.embedHostId) {
      const rootId = this.doc.roots[0]?.id
      const s = this.sel
      if (rootId && s && s.aBlock === rootId && s.hBlock === rootId && !this.bsel.hasBlockSelection()) {
        return this.embedHostId
      }
    }
    return null
  }

  /**
   * 移除镜像宿主的镜像引用元素：只动宿主正文里的那枚引用，保留块 id、层级、位置、
   * 其它属性；删完变成可立即输入的普通空行，光标落本行 0 位。单笔撤销。
   */
  removeMirrorReference(hostId: string): boolean {
    const loc = locate(this.doc, hostId)
    const b = loc?.block
    const ref = b ? ordinaryBlockRef(b) : null
    if (!b || !ref || !this.blockEl(hostId)) return false
    const next = removeRunById(b.content, ref.id)
    const anchor: Sel = { aBlock: hostId, aOff: 0, hBlock: hostId, hOff: 0 }
    if (this.mirrorSel === hostId) this.clearMirrorSelection()
    this.beginUndoEntry(anchor)
    this.write((tx) => tx.patch(hostId, (x) => writeBlockContent(x, next)))
    this.finishUndoEntry('delete')
    this.renderBlock(hostId)
    this.placeCaretAndFocus(hostId, 0)
    this.emitChange('text', [hostId])
    return true
  }

  /** 自动镜像元素框选是否成立（命令上下文与折叠路由共用这一份判据） */
  mirrorElementSelected(): boolean {
    return (
      this.ownsCaretSurface() &&
      this.mirrorSel !== null &&
      this.isMirrorAtomicRow(this.mirrorSel) &&
      !this.tagNav.active
    )
  }

  /** 把自动镜像当作宿主中的单个元素框选（非整行块选区，与文本光标/块选区互斥） */
  selectMirrorElement(id: string): boolean {
    if (!this.isMirrorAtomicRow(id)) return false
    // 元素框选与行内原子/标签选中互斥：旧 TagNav 状态若留到框选态会抢 Enter/左右键
    this.tagNav.clear()
    this.bsel.clearBlockSelection()
    this.mirrorSel = id
    this.mirrorSelRemembered = null
    this.mirrorRememberHadPointer = false
    this.mirrorWindowStash = null
    this.dropMirrorRememberCleanup()
    for (const placement of this.mirrorPlacements.values()) placement.forgetFocus?.()
    this.sel = null
    this.selDirection = null
    document.getSelection()?.removeAllRanges()
    this.markCaret()
    this.paintMirrorSelection()
    this.events.selChange?.()
    return true
  }

  private dropMirrorRememberCleanup(): void {
    this.mirrorRememberCleanup?.()
    this.mirrorRememberCleanup = null
  }

  private armMirrorRememberCleanup(): void {
    if (this.mirrorRememberCleanup) return
    const forget = (): void => {
      this.forgetMirrorRemembers()
      this.dropMirrorRememberCleanup()
    }
    /**
     * 点页签/侧栏导航会先 blur 再 click：导航在目标 click 里捕获这一屏的位置。
     * 必须在冒泡阶段等目标 click 处理完再判，不能微任务（每次事件监听回调后的微任务
     * 检查会在目标处理器之前就把暂存清掉）。主动点走没有导航捕获，click 冒泡结束即取消。
     */
    const afterClick = (): void => {
      if (this.mirrorSel === null) this.forgetMirrorRemembers()
      this.dropMirrorRememberCleanup()
    }
    document.addEventListener('pointerdown', forget, true)
    document.addEventListener('keydown', forget, true)
    document.addEventListener('click', afterClick)
    this.mirrorRememberCleanup = () => {
      document.removeEventListener('pointerdown', forget, true)
      document.removeEventListener('keydown', forget, true)
      document.removeEventListener('click', afterClick)
    }
  }

  /** 清掉外部暂存的失焦快照（显式取消/回到正文后不再拿旧焦点恢复） */
  forgetMirrorRemembers(): void {
    this.mirrorSelRemembered = null
    this.mirrorRememberHadPointer = false
    this.mirrorWindowStash = null
    this.dropMirrorRememberCleanup()
    for (const placement of this.mirrorPlacements.values()) placement.forgetFocus?.()
  }

  private mirrorElementFocusOf(hostId: string): Record<string, MirrorFocus> {
    const focus = this.mirrorPlacements.get(hostId)?.captureFocus?.()
    return { [hostId]: focus?.kind === 'element' ? focus : { kind: 'element' } }
  }

  /**
   * 真实窗口失焦：暂存蓝色元素框选。
   * 有的平台先让菜单/焦点从正文离开（容器已 blur，选中暂存进 remember），再发窗口 blur；
   * 两种顺序都要接住，但主动点走/按 Esc 时 remember 已清，不会进这里。
   */
  stashMirrorForWindow(): void {
    const hostId =
      this.mirrorSel ?? (this.mirrorRememberHadPointer ? null : this.mirrorSelRemembered)
    if (hostId === null) return
    this.mirrorWindowStash = this.mirrorElementFocusOf(hostId)
  }

  /** 这个宿主此刻是不是蓝色元素框选（含刚失焦暂存，用于跨装载校验目标身份） */
  mirrorHostSelected(id: string): boolean {
    return this.mirrorSel === id || (this.mirrorSel === null && this.mirrorSelRemembered === id)
  }

  /** 窗口重新激活：恢复蓝色元素框选；别的输入正持有焦点或目标已失效时不抢不复活 */
  restoreMirrorForWindow(): void {
    const stash = this.mirrorWindowStash
    this.mirrorWindowStash = null
    const hostId = this.mirrorSel === null && !this.mirrorRememberHadPointer ? this.mirrorSelRemembered : null
    const mirrors = stash ?? (hostId !== null ? this.mirrorElementFocusOf(hostId) : null)
    if (!mirrors || !this.container.isConnected) {
      this.forgetMirrorRemembers()
      return
    }
    const active = document.activeElement
    if (
      active !== null &&
      active !== document.body &&
      active !== document.documentElement &&
      active !== this.container
    ) {
      this.forgetMirrorRemembers()
      return
    }
    // 先清掉这一轮的暂存再恢复：focusSelf 会同步派发容器 focus，不能借旧 remember 重入一次
    this.forgetMirrorRemembers()
    this.restoreMirrorFocus(mirrors, true)
  }

  clearMirrorSelection(remember = false): void {
    if (remember) {
      if (this.mirrorSel !== null) {
        this.mirrorSelRemembered = this.mirrorSel
        this.mirrorRememberHadPointer = this.reloader.pointerDownNow()
        this.armMirrorRememberCleanup()
      }
    } else {
      this.forgetMirrorRemembers()
    }
    if (this.mirrorSel === null) return
    this.mirrorSel = null
    this.paintMirrorSelection()
    this.events.selChange?.()
  }

  /** 离开这一屏/页签前收掉镜像与标签导航的瞬态选中视觉；状态已由 `captureViewState` 记走，不抢焦点 */
  suspendMirrorVisuals(): void {
    if (this.mirrorSel !== null) this.clearMirrorSelection()
    else this.forgetMirrorRemembers()
    this.tagNav.clear()
    for (const placement of this.mirrorPlacements.values()) placement.suspendVisual?.()
  }

  /** 镜像源内 Esc：正常退出并清除选中残留（不造块选区；不自动交回蓝框） */
  exitMirrorEditing(): void {
    this.tagNav.clear()
    this.bsel.clearBlockSelection()
    this.forgetMirrorRemembers()
    if (this.mirrorSel !== null) {
      this.mirrorSel = null
      this.paintMirrorSelection()
    }
    this.sel = null
    this.selDirection = null
    const dom = document.getSelection()
    if (dom && dom.anchorNode && this.container.contains(dom.anchorNode)) dom.removeAllRanges()
    this.render.clearCaretMark()
    const active = document.activeElement
    if (active instanceof HTMLElement && (active === this.container || this.container.contains(active))) active.blur()
    this.events.selChange?.()
  }

  /** 镜像源块内 Esc：退出编辑；折叠态交回同一宿主的蓝框元素选中，展开态保持只清残留 */
  exitMirrorBodyEditing(): void {
    this.exitMirrorEditing()
    if (!this.mirrorBody) return
    this.returnEmbedMirror?.()
  }

  /** 镜像源块内普通 Enter：提交当前修改并退出编辑；折叠态回宿主蓝框，展开态/普通块返回 false 走原拆分 */
  commitMirrorBodyEditing(id?: string): boolean {
    if (!this.mirrorBody || !this.returnEmbedMirror) return false
    const root = this.doc.roots[0]
    if (!root) return false
    if (hasLiveChildren(root) && !isFolded(this.doc, root.id)) return false
    const target = id ?? this.caretBlock() ?? root.id
    this.commitEdit(target)
    this.exitMirrorBodyEditing()
    return true
  }

  /** 外部判断一个选区是否仍可投回本编辑器（两端存在/可写/偏移合法/槽已挂载） */
  selectionRestorable(s: Sel): boolean {
    return this.selEndpointsValid(s)
  }

  paintMirrorSelection(): void {
    const activeId = this.mirrorSel
    if (activeId && !this.isMirrorAtomicRow(activeId)) {
      this.mirrorSel = null
    }
    for (const el of this.container.querySelectorAll<HTMLElement>('.blk[data-mirror-selected="1"]')) {
      if (el.dataset.blockId !== this.mirrorSel) delete el.dataset.mirrorSelected
    }
    if (this.mirrorSel) {
      const el = this.blockEl(this.mirrorSel)
      if (el && el.dataset.mirror === 'auto' && this.isMirrorAtomicRow(this.mirrorSel)) el.dataset.mirrorSelected = '1'
      else this.mirrorSel = null
    }
  }

  /**
   * 块内替换（程序化编辑入口）：按 plain 偏移切内容，一次 content 写入。
   * 格式与原子随切片自然分家（相邻同段合并、区间盖住的原子整枚消失——都是序列语义）。
   */
  editBlock(id: string, from: number, to: number, insert: string, kind: 'insert' | 'delete' = 'insert'): void {
    const loc = locate(this.doc, id)
    if (!loc) return
    this.beginUndoEntry()
    const next = spliceRuns(loc.block.content, from, to, insert)
    this.write((tx) => tx.patch(id, (b) => writeBlockContent(b, next)))
    this.finishUndoEntry(kind, Date.now())
    this.renderBlock(id)
    this.emitChange('text')
  }

  /**
   * **处理一个跨块文本选区**：保留首块前缀与末块后缀，可在中间插入 replacement runs。
   *
   * `syncFromDom` 只同步「光标所在的那一块」。beforeinput 还能读到完整模型范围，
   * 所以替换内容与被选区覆盖的块必须在同一事务里写入。
   *
   * @param inputType 触发这次收拢的 inputType（删除时允许覆盖行回落）
   * @param replacement 选区替换内容；缺省或空数组表示删除
   * @param selection 可选的调用时选区快照，供异步粘贴使用
   * @returns 收拢之后光标应落到的块 id；`null` ＝ 这不是一个该在模型里收的选区
   */
  collapseSelection(
    inputType?: string,
    opts: { standalone?: boolean } = {},
    replacement: readonly InlineRun[] = [],
    selection: Sel | null = this.sel,
  ): string | null {
    const s = selection
    if (!s) return null
    const r = normSel(this.doc, s)
    if (r.startBlock === r.endBlock) return null
    const head = locate(this.doc, r.startBlock)?.block
    if (!head) return null
    const replacementRuns = inputType === 'insertText' || inputType === 'insertReplacementText' || inputType === 'insertFromComposition'
      ? replacement.map((run) => {
          if (run.t !== 'text' || run.marks !== undefined) return run
          const right = r.startOff < plainLen(head.content) ? runAtCell(head.content, r.startOff) : null
          const left = r.startOff > 0 ? runAtCell(head.content, r.startOff - 1) : null
          const marks = right?.t === 'text' ? right.marks : left?.t === 'text' ? left.marks : undefined
          return marks ? { ...run, marks } : run
        })
      : replacement
    const plan = blockSpanPlan(this.doc, r.startBlock, r.startOff, r.endBlock, r.endOff, replacementRuns)
    if (!plan) {
      /**
       * **拼不起来也要删干净**：跨父块（比如从页名选到孙块）或不许改正文的段根
       * 拼不出「首块前半 ＋ 末块后半」，但浏览器已经把 DOM 删了。
       * 按覆盖的可见行删——那一段本来就是要没掉的，只是必须经模型（否则刷新回来）。
       * 只在删除语义下回落：打字覆盖的输入类型不在这里猜，别把整行连同新字一起丢掉。
       */
      if (inputType?.startsWith('delete') && this.bsel.deleteCoveredRows(r.startBlock, r.endBlock, { startOff: r.startOff, endOff: r.endOff })) {
        return this.sel?.aBlock ?? null
      }
      return null
    }
    const caretId = plan.headId
    this.beginUndoEntry()
    /**
     * **经事务落**：旧实现直接 `writeBlockContent` ＋ `splice` 兄弟列表，
     * 靠整片森林快照兜底撤销。现在撤销只记 touched，直写会让这一次收拢整个丢掉。
     *
     * 被吃掉的块走**原位软删**（与合并同一口径），可恢复；正文先清空——
     * 末块的字已经搬进首块，留着就是库里有两份同一句话。身份块（查询/日记）不碰正文。
     */
    withEditMotion(this, () => {
      this.write((tx) => {
        applyBlockSpanPlan(tx, plan)
      })
      this.finishUndoEntry(inputType?.startsWith('insert') ? 'insert' : 'delete', Date.now(), opts)
      const loc = locate(this.doc, caretId)
      const caretOff = Math.min(r.startOff + plainLen(replacementRuns), loc ? plainLen(loc.block.content) : 0)
      this.sel = loc ? { aBlock: caretId, aOff: caretOff, hBlock: caretId, hOff: caretOff } : null
      this.renderAll()
      this.placeCaret(caretId, caretOff)
      // 先写 sel 再 placeCaret 同一位置时 placeCaret 的变更判定吞通知 ⇒ 这里直接宣布
      this.events.selChange?.()
      this.emitChange('struct')
    })
    return caretId
  }

  /**
   * 鼠标划选 ⌘X：模型内按选区删除（含原子整枚消失），一笔 delete 独立可撤销。
   * 跨块复用 `collapseSelection` 的拼块计划；同块直接切片替换，不走原生 DOM 删除。
   */
  deleteSelectionForCut(): boolean {
    const s = this.sel
    if (!s) return false
    const r = normSel(this.doc, s)
    if (r.startBlock !== r.endBlock) return this.collapseSelection('deleteByCut', { standalone: true }) !== null
    if (r.startOff === r.endOff) return false
    const loc = locate(this.doc, r.startBlock)
    if (!loc || !canWriteText(loc.block)) return false
    const len = plainLen(loc.block.content)
    const from = Math.min(r.startOff, len)
    const to = Math.min(r.endOff, len)
    if (from >= to) return false
    const next = spliceRuns(loc.block.content, from, to, [])
    this.beginUndoEntry()
    try {
      this.write((tx) => tx.patch(loc.block.id, (b) => writeBlockContent(b, next)))
    } catch (e) {
      this.abortUndoEntry()
      throw e
    }
    this.finishUndoEntry('delete', Date.now(), { standalone: true })
    this.sel = { aBlock: loc.block.id, aOff: from, hBlock: loc.block.id, hOff: from }
    this.renderAll()
    if (this.isLiveAutoMirrorRow(loc.block.id)) {
      if (this.selectMirrorElement(loc.block.id)) this.focusSelf({ preventScroll: true })
      else this.placeCaret(loc.block.id, from)
    } else {
      this.placeCaret(loc.block.id, from)
      this.events.selChange?.()
    }
    this.emitChange('text')
    return true
  }

  /* --------------------------------------------------------- 编辑边界 */

  /**
   * **编辑边界**：这次编辑结束（失焦 / Enter 拆块 / 聚焦换块），把快照挪到当前正文。
   *
   * ⚠️ **只认正文，不碰地址**：正文是描述。名字住在 `_aliases`，改名只有
   *    `renameAlias`／`setPrimaryAlias` 一条路；在这里「按正文改地址」会让
   *    写回正文的每一次边界都顺手重命名一次（旧实现就是这样，撞名时还会
   *    把地址钉回旧值，表现为「显示名先走、引用名滞后」）。
   *
   * 幂等：同一块可以在一串边界上各调一次（失焦之后紧接着 Enter、再点块标），
   * 重复提交必须无害。
   *
   * **这里也是「修改时间」唯一该更新的位置之一**：敲字过程中不动它，否则每敲一字都要
   * 多一条 op，而那个时间也只说明「最后一次按键」。边界才是一次「改动」的粒度。
   * 整块内容比较（不是「这一笔改了没有」）保证这件事**幂等**：没有边界外改动时，
   * 内容与时间都不动，一笔事务都不产生。
   */
  /**
   * 「离开这一行」的编辑边界：先把当前行的正文改动当改名交出去。
   * 点击 `contenteditable=false` 的元素（块标、引用、原子、按钮）不派发 `focusout`，
   * 不显式提交则修改时间停在上一处——六个入口（粘贴图片/引用/原子/聚焦/上下文展开与回退）
   * 走的是同一条边界，所以收成一处；`except` 供「点的是自己那一行」的调用方排除自己。
   */
  commitLeavingLine(except?: string): void {
    const from = this.caretBlock() ?? this.editBase?.id ?? null
    if (from && from !== except) this.commitEdit(from)
  }

  /**
   * **点冲突徽章**：先交出当前行的编辑期，再交给装配层开浮层。
   *
   * 为什么需要这个公开入口而不是在 `render-ops` 里直接调 `events.conflictClick`：
   * 徽章自己收下 click（`stopPropagation`，同语言徽章／折叠键），所以外层的事件表
   * 根本看不见这次点击——编辑边界得由**同一处**显式补上，否则「敲完字直接点徽章」
   * 这条路上修改时间会停在上一处（与 `onRefCountClick` 同一个坑）。
   */
  openConflictBadge(blockId: string): void {
    this.commitLeavingLine()
    this.events.conflictClick?.(blockId)
  }

  commitEdit(id: string): { ok: true } | { ok: false; conflict: Block } {
    const base = this.editBase
    if (!base || base.id !== id) return { ok: true }
    /**
     * 一次编辑期在这里结束：本次为它开出的临时豁免收回。光标链仍由行投影单独保护，
     * 所以「正在编辑的那一行」不会因为收回而消失；只是不再替刚动过的旁支撑场面。
     */
    this.pinned = new Set()
    /**
     * ⚠️ **以 `doc` 里的那一块为准，`store.find` 只作旁证**。
     *
     * 装载进来的 roots 未必在 store 的索引里（索引按库建，而视图拿到的可能是
     * 只属于这个视图的那一份）——早先这里只认 `store.find`，于是那些块上的边界
     * **一次都没执行过**：`#tag` 的「编辑边界才算敲完」与「修改时间」都静默失效，
     * 而且不报错（看起来像「边界逻辑没写」）。
     */
    const b = this.store.find(id) ?? locate(this.doc, id)?.block
    if (!b) {
      this.editBase = null
      return { ok: true }
    }
    // 组合期不提交：IME 的预编辑还不是这次编辑的结束
    if (this.probe.isComposing) return { ok: true }
    this.rebase(b)
    this.stampEdited(b)
    return { ok: true }
  }

  /**
   * 记下「这一块刚被显式改过」：内容没变就什么都不做。
   *
   * 判据是**整块内容**：`syncFromDom` 已经逐笔把字写进模型，边界的职责只剩「宣布到这里
   * 算一次改动」；拿「这次有没有写」当判据会把「只移动了光标」也算成改动。
   */
  private stampEdited(b: Block): void {
    // 判据是「这次编辑期里**真的写进过模型**」：`syncFromDom` 把新内容落进模型、
    // 又确实变了时才在这里记下这一块。
    if (!this.edited.has(b.id)) return
    this.edited.delete(b.id)
    const at = Date.now()
    this.write((tx) => tx.patch(b.id, (x) => (x.modified = at)))
  }

  /** 换一个编辑期：先把上一块交出去（换块就是上一次编辑的结束），再记下这一块此刻的样子 */
  private beginEdit(b: Block): void {
    const prev = this.editBase
    if (prev && prev.id !== b.id) this.commitEdit(prev.id)
    this.rebase(b)
  }

  private rebase(b: Block): void {
    this.editBase = { id: b.id }
  }

  /**
   * **给一个块挂标签**（块级露面：正文之后出 chip）。
   *
   * 只写归属、不碰正文 —— 正文里那枚 `#名` 是**另一个动作**（`#` 候选行 `⌥↵` 的提及），
   * 它不写 `_tags`；所以这里也不替用户删字、不替他造 run。
   * @returns 真的加上了才 `true`（已经有、名字为空 ⇒ `false`）
   */
  /** 镜像尾部 `#` 选择的落点（归类给源块／行内引用追加到宿主）：判据与物化在 TriggerOps，与正文共用 */
  acceptMirrorHashPick(hostId: string, targetId: string, pick: AcceptPick): boolean {
    return this.triggers.acceptMirrorHashPick(hostId, targetId, pick)
  }

  addTag(blockId: string, name: string): boolean {
    const b = this.store.find(blockId)
    if (!b) return false
    // 归属还没核定 ⇒ 先问一次库再重放（闸的语义见 `core/kb/alias-gate.ts`）
    if (deferAliasGate(this.store, name, () => this.addTag(blockId, name))) return true
    // 名字归一个未装载的块 ⇒ 先装它再重放（补标签露面要见着那块本身；只装块一行）
    if (deferUnloadedAlias(this.store, name, () => this.addTag(blockId, name), { light: true })) return true
    // 快照取在**建标签**之前：撤销这次挂标签时，顺手建出的标签块也该一起回滚
    this.beginUndoEntry()
    // 建标签块（可能）＋写归属是同一笔：拆开就会留下「只有标签、没有归属」的半批。
    // 名字为空／已挂 ⇒ 事务里什么都不写（零 op）
    let ok = false
    let addedTagId: string | null = null
    try {
      ok = this.write((tx) => {
        const tag = ensureTagInTx(tagLookupOf(this.store.blocks, this.store), name, tx)
        if (!tag || hasTag(b, tag.id)) return false
        tx.setTags(blockId, [...tagIdsOf(b), tag.id])
        addedTagId = tag.id
        return true
      })
    } catch (e) {
      // 名字被一个未装载的块占着 ⇒ 不新建（否则地址空间出现第二个同名身份）；留成纯文本
      this.abortUndoEntry()
      if (e instanceof AliasClaimError) {
        console.warn(`[editor] tag "${e.aliasName}" has a reserved alias; left as text`)
        return false
      }
      throw e
    }
    if (!ok) {
      this.abortUndoEntry()
      return false
    }
    this.finishUndoEntry('other', Date.now())
    this.renderTagHost(blockId)
    if (addedTagId) this.tagNav.markAdded(blockId, addedTagId)
    this.emitChange('text', [blockId])
    return true
  }

  /**
   * **按标签块 id 挂归属**：粘贴/拖拽这条路径专用，不把 id 再转成名字。
   *
   * 名字会改、别名会换；引用带着的是身份，落点就该按身份写。标签块不在、
   * 或已经没有 `tag` 露面 ⇒ 拒绝（不按名字新建第二个同名身份）。
   * 与按名字的 `addTag` 共用同一条 `setTags` 写口与撤销/重画收尾。
   */
  addTagById(blockId: string, tagId: string): boolean {
    const loc = locate(this.doc, blockId)
    const b = loc?.block ?? this.store.find(blockId)
    const tag = this.store.find(tagId)
    if (!b || !tag || !hasList(tag, 'tag') || hasTag(b, tagId)) return false
    this.beginUndoEntry()
    const ok = this.write((tx) => {
      tx.setTags(blockId, [...tagIdsOf(b), tagId])
      return true
    })
    if (!ok) {
      this.abortUndoEntry()
      return false
    }
    this.finishUndoEntry('other', Date.now())
    if (loc) this.renderTagHost(blockId)
    this.tagNav.markAdded(blockId, tagId)
    this.emitChange('text', [blockId])
    return true
  }

  /**
   * **摘掉一个标签的归属**：只写 `_tags`；正文里的 `#名` 是内容，不动。
   *
   * 归属与正文是两条轴：`#名` 是正文里的一次提及/原子，删它由正文的删除路径负责。
   * 早先连正文露面一起收，是把「归属没了、正文里还留着一枚标签」当成矛盾；现在口径是
   * 「标签 chip 是归属，正文里的 `#名` 是提及」——摘 chip 只摘归属，正文留作提及。
   *
   * `clearFields` 是同一个用户动作的第二档（chip 菜单的「摘除并清空」）：清掉这条标签
   * 为这一块声明、且没有别的标签声明的值；与摘归属同一笔事务、一次撤销。
   * 本块自有字段、标签自身的字段定义、其他成员、正文里的提及都不动。
   */
  removeTag(blockId: string, tagId: string, opts: { clearFields?: boolean } = {}): boolean {
    const loc = locate(this.doc, blockId)
    const b = loc?.block ?? this.store.find(blockId)
    if (!b || !hasTag(b, tagId)) return false
    const tag = this.store.find(tagId)
    const fields = opts.clearFields && tag ? cleanableValues(b, tag, this.store.blocks) : []
    this.beginUndoEntry()
    // 摘归属与清值是同一笔：⌘Z 一次全回来。
    this.write((tx) => {
      tx.setTags(blockId, tagIdsOf(b).filter((t) => t !== tagId))
      for (const pid of fields) tx.patch(blockId, (bb) => clearValue(bb, pid, { keepField: false }))
    })
    this.finishUndoEntry('delete')
    if (loc) this.renderAll()
    this.emitChange('text', [blockId])
    return true
  }

  /**
   * **归属变化后的重画范围：宿主行＋整棵子树**。
   * 归属序喂着块标借色与正文染色（第一枚供色标签说了算，级联还扩散到子孙），
   * 只画宿主那一行，子孙行会停在旧样子（实测：拖标签改序后父行变色、子行不跟）。
   */
  private renderTagHost(blockId: string): void {
    if (!locate(this.doc, blockId)) return
    this.renderBlock(blockId)
    const b = this.store.find(blockId)
    if (b) for (const d of descendants(b)) this.renderBlock(d.id)
  }

  /**
   * **重排一个块的归属序**（`_tags` 数组序）。
   *
   * 顺序喂着块标的借形/借色取「第一个」——它是用户可编辑的真实数据，
   * 不是打标先打的偶然；拖完 chips 的顺序写回这里。
   * 只许换序不许增删：传入集合与现状不一致就整笔拒绝（重排不是加/摘的第二入口，
   * 那两件事各有自己的门，混进来会出现「拖一下顺手挂上了别的标签」的暗写）。
   * @returns 真的换了序才 `true`（同序／集合不一致／块不存在 ⇒ `false`）
   */
  reorderTags(blockId: string, orderedIds: readonly string[]): boolean {
    const b = this.store.find(blockId)
    if (!b) return false
    const cur = tagIdsOf(b)
    if (cur.length !== orderedIds.length) return false
    const key = (ids: readonly string[]): string => [...ids].sort().join('\u0000')
    if (key(cur) !== key(orderedIds)) return false
    if (cur.every((id, i) => id === orderedIds[i])) return false
    this.beginUndoEntry()
    const ok = this.write((tx) => {
      tx.setTags(blockId, [...orderedIds])
      return true
    })
    this.finishUndoEntry('other')
    this.renderTagHost(blockId)
    this.emitChange('text', [blockId])
    return ok
  }

  /**
   * 从 DOM 输入事件同步模型（真实键入路径）。
   *
   * **DOM 重建 runs**：读回的是整段内容（文本段带格式、原子按 `data-atom-id`
   * 原样带回），模型侧整组替换。没有偏移映射——原子的存亡由「元素还在不在」决定，
   * 用户删掉那一格就是一次显式删除。
   *
   * ⚠️ **这里不认任何语法**：`#名字` 不再在敲到分隔符时静默变成标签。
   *    触发浮层与落点都在别的层（`emitTrigger` 报「在敲什么」，装配层按触发表弹浮层，
   *    选中之后才由 `acceptTrigger` 一次落账）。输入路径只做「把字同步进模型」这件事，
   *    否则同一串字会出现两套行为，而用户不知道刚才发生了哪一套。
   */
  syncFromDom(id: string, reRender: boolean): void {
    /**
     * 找块用 **store 的索引**（O(1)）：键入路径上每多一次 `locate(doc, id)`
     * 就是一次全树 DFS，而 store 里已经有增量维护的 byId 表。
     * 原来的 `!loc` 守卫仍由「找不到块」承担；DOM 行存在与否由调用方的事件源保证。
     */
    const block = this.store.find(id)
    if (!block) return
    // 这一块的第一笔输入 ＝ 一次编辑期的开始（此刻模型里还是改名前那个值）
    if (this.editBase?.id !== id) this.beginEdit(block)
    const next = this.readRunsOf(id)
    if (sameRuns(next, block.content)) {
      // 组合期写过的行在结束这一拍补一次内容形状重画（占位／提示／空锚都是内容派生的 DOM 形状）
      if (reRender && this.contentRepaintPending.delete(id)) {
        const caret = this.sel ? this.sel.aOff : null
        this.renderBlock(id, true)
        if (caret !== null) this.placeCaret(id, Math.min(caret, plainLen(block.content)))
      }
      return
    }
    // 这一块真的落过字 ⇒ 到边界时记一次「块被改过」（时刻只在边界写，见 `stampEdited`）
    this.edited.add(id)
    const prevLen = plainLen(block.content)
    const kind = plainLen(next) < prevLen ? 'delete' : 'insert'
    const at = Date.now()
    /**
     * **连续打字仍然是一步，但不再为它取整库快照**：捕获只含这一块（事务出口深拷），
     * 合并窗口由撤销栈判断（同一 `kind` 且 1200ms 内 ⇒ 只更新上一条的 `after`）。
     *
     * ⚠️ 顺序仍不许反：`beginUndoEntry` 要在 `write` **之前**调 ——
     *    它记的是「改动之前」的选区与这一动作的捕获袋。
     */
    const wasReference = isEmbedBlock(block)
    const propsRev = this.store.propsRevision
    this.beginUndoEntry()
    this.write((tx) => {
      tx.patch(id, (b) => writeBlockContent(b, next))
    })
    const caret = this.sel ? this.sel.aOff : null
    this.finishUndoEntry(kind, at)
    // 普通打字/退格不传 reRender，但「普通引用 ↔ 引用块」身份翻转时必须重画该行，
    // 否则删掉前后文字后 DOM 会停留在普通块引用，不会恢复为镜像块。
    const updatedBlock = this.store.find(id) ?? block
    const mirrorFlipped = wasReference !== isEmbedBlock(updatedBlock)
    if (reRender || mirrorFlipped) {
      this.contentRepaintPending.delete(id)
      // 镜像身份翻转会改变整行的 gutter、data-embed/data-mirror 属性与身体节点，
      // 必须整行重装（keepGutter=false），否则 patchRowText 快路会直接跳过并停留在普通引用。
      this.renderBlock(id, !mirrorFlipped && propsRev === this.store.propsRevision)
      if (!wasReference && this.isLiveAutoMirrorRow(id)) {
        // 删完附文恢复镜像时宿主 `.tx` 已隐藏：改为框选该镜像元素并聚焦容器，避免光标困死
        if (this.selectMirrorElement(id)) this.focusSelf({ preventScroll: true })
        else if (caret !== null) this.placeCaret(id, Math.min(caret, plainLen(updatedBlock.content)))
      } else if (caret !== null) {
        this.placeCaret(id, Math.min(caret, plainLen(updatedBlock.content)))
      }
    } else {
      // 组合期模型已跟上、DOM 不能换：记下这一行，组合结束后按形状补画
      this.contentRepaintPending.add(id)
    }
    // 文本改了哪一块是已知的：带上 id，查询视图据此判断「结果里的内容变没变」
    this.emitChange('text', [id])
  }

  /**
   * **镜像岛随源写入的即时刷新**：只重画/对账本岛已挂载的行（按 store 报出的改动 id），
   * 不写模型、不整页重排；源组合期也照画（本岛自身输入/组合由承载组件先挡）。
   * `null` ＝ 本次不接管（结构对账不支持或没有 id），交回防抖重载；`complete` 为真
   * 表示这批 id 全已落行，调用方不必再排定时重载。
   */
  refreshMirrorLive(
    ids: readonly string[] | undefined,
    structural: boolean,
  ): { handled: Set<string>; complete: boolean } | null {
    if (structural) {
      if (!this.render.reconcileRows(true)) return null
      return { handled: new Set(ids ?? []), complete: true }
    }
    if (!ids || ids.length === 0) return null
    const unique = [...new Set(ids)]
    const mounted = unique.filter((id) => this.blockEl(id) !== null)
    if (mounted.length === 0) return null
    for (const id of mounted) this.render.renderBlock(id, true, true)
    return { handled: new Set(mounted), complete: mounted.length === unique.length }
  }

  /**
   * **显示名变更的即时传播**：只对已挂载行按 id 修补（组合期让路，不扫全库）。
   * 事务出口沿入向关系索引算出 labelTargets/labelSources；镜像/投影宿主行不换 DOM，
   * 原地补丁保留正文与身体宿主（非活动行也走这条；仅属性同变才退回完整重画）。
   */
  renderLabelSources(ids: readonly string[]): void {
    if (ids.length === 0 || this.deferWhileComposing()) return
    const mounted = ids.filter((id) => this.blockEl(id) !== null)
    if (mounted.length === 0) return
    this.render.patchLabels(mounted)
    this.settleCaret()
    this.tagNav.repaint()
  }

  /** 显示名自身刚变了的已挂载行（冻结/外部写入时同步页头、别名头等） */
  renderLabelTargets(ids: readonly string[]): void {
    this.renderLabelSources(ids)
    this.refreshContextLabels(ids)
  }

  /** 行首上下文面包屑里引用的祖先名：只在真有上下文的装载里更新命中节点 */
  private refreshContextLabels(ids: readonly string[]): void {
    if (ids.length === 0 || this.deferWhileComposing()) return
    const contexts = this.doc.contexts
    if (!contexts || contexts.size === 0) return
    const own = this.container.closest(`[${EDIT_ISLAND_ATTR}]`)
    for (const id of ids) {
      const b = this.store.find(id)
      if (!b) continue
      const label = blockLabel(b, (x) => this.store.find(x))
      for (const cell of this.container.querySelectorAll<HTMLElement>(
        `.blk-context [data-crumb-for="${CSS.escape(id)}"]`,
      )) {
        if (cell.closest(`[${EDIT_ISLAND_ATTR}]`) !== own) continue
        const text = cell.querySelector<HTMLElement>('.crumb-label')
        if (text && text.textContent !== label) {
          text.textContent = label
          if (cell.parentElement) refreshCrumbTips(cell.parentElement)
        }
      }
    }
  }

  /** 兼容入口：按目标 id 查入向表并重画已挂载源行（新写路径走 store 的 labelSources） */
  renderRefSources(id: string): void {
    const sources = new Set<string>()
    for (const e of relationsTo(this.store.index, id)) {
      if (e.kind === 'inline' || e.kind === 'tagMention' || e.kind === 'tag' || e.kind === 'cites' || e.kind === 'property')
        sources.add(e.from)
    }
    sources.delete(id)
    this.renderLabelSources([...sources])
  }

  /* --------------------------------------------------------- 结构操作 */

  /**
   * Enter 的入口。
   *
   * 分支判定集中在 `core/tree.ts` 的 `enterPlan()`（风格/场景的唯一纯判据，有单测），
   * `StructOps.splitTx` 只执行计划（两档只在段中拆分岔，其余 Enter 场景共用同一套规则）：
   *   · `outdent` —— 空块且缩进 ≥ 2 层：**反缩进**（Enter 不建块）；
   *   · `head`    —— 块首非空：上方插空块，原块不动；
   *   · `tail`    —— 块尾/空顶层/有身份根：按 `site` 插空块（首子或下一同级）；
   *   · `split`   —— 段中拆：按风格决定两半归属（默认档左半上方／原块留左档原块留左半）。
   *
   * ⚠️ **任意 section 根**（页／天／查询记录）没有兄弟位（写回按 root id 走）⇒ 不走上面几支：
   *    · **无角色的内容根**（focus/zoom 的普通块）＋ 文本**中间**
   *      ⇒ 左半留根、右半成**首个子块**，光标到子块；
   *    · **有角色的根**（页/日记）或块首 / 空块 / 块尾 ⇒ 插一个**空的首个子块**
   *      （根文本是名字/投影，不拆，避免静默改名）。
   */

  /**
   * 折 / 展一块（点三角、`mod+.`）。
   *
   * ⚠️ **不进撤销栈**：折叠是「这一行此刻怎么显示」，不是内容改动。
   *    记快照会让 `⌘Z` 把折叠撤回去 —— 用户想撤销的是刚才那几个字，不是「我折了一行」。
   *    代价明写：展开/收起之后按 `⌘Z` 撤的是**上一次内容改动**（与折叠无关）。
   */
  /**
   * **折叠之后，光标不能留在被藏起来的行里。**
   *
   * 折叠改变可见行集合 ⇒ 光标所在那一行可能整行卸下。那一刻模型选区还指着它，
   * 而 DOM 选区被浏览器丢到容器上：插入点既不在任何 `.tx` 里，`reclaimCaret`
   * 也收不回来（目标行已经没有 DOM 可以放）——界面露出一条不属于任何块的竖线，
   * 接着打字既进不了模型也进不了 DOM。
   * 判据只看模型：`rowOf(aBlock)` 没了就是藏起来了（折叠位已改，缓存按
   * `doc.folded` 的新身份换代）。
   */
  private caretLostByFold(): boolean {
    const s = this.sel
    return Boolean(s && (!this.rowOf(s.aBlock) || !this.rowOf(s.hBlock)))
  }

  /**
   * 把光标落到折叠后这一屏还看得见、落得进去的地方：
   * **折叠块自己 → 向后 → 向前**，取最近的可写行。
   *
   * 折叠块排第一，因为它是用户刚点的那一行（视线在那儿，接着写就从那儿起）；
   * 向下找到的行落行首、向上找到的落行尾，都是「朝折叠处继续」的一端。
   * 一屏再没有可写行（整篇日记被收起来）⇒ 光标不存在：
   * 落一个不属于任何块的位置比没有光标更糟（它会在任意位置画出竖线、吞掉输入）。
   */
  private settleCaretAfterFold(foldId: string): void {
    const rows = this.rows()
    const at = rows.findIndex((r) => r.block.id === foldId)
    const writable = (id: string): boolean => {
      const tx = this.txEl(id)
      return Boolean(tx && !tx.closest('[data-readonly]'))
    }
    const land = (i: number): boolean => {
      const id = rows[i]!.block.id
      if (!writable(id)) return false
      const b = this.store.find(id)
      this.placeCaret(id, i > at ? 0 : b ? plainLen(b.content) : 0)
      this.events.selChange?.()
      return true
    }
    if (at >= 0) {
      if (land(at)) return
      for (let d = 1; d < rows.length; d++) {
        if (at + d < rows.length && land(at + d)) return
        if (at - d >= 0 && land(at - d)) return
      }
    }
    this.sel = null
    document.getSelection()?.removeAllRanges()
    this.markCaret()
    this.events.selChange?.()
  }

  toggleCollapse(id: string): void {
    const loc = locate(this.doc, id)
    if (!loc) return
    /**
     * 查询块没有子块 ⇒ 折的是**身体**（结果视图）；露面投影行同理（折的是源的结果
     * 视图那一格）。只有「这个表面真的画身体」时才允许折——否则点了没有任何可见效果。
     */
    const bodyOnly = !hasLiveChildren(loc.block)
    if (bodyOnly && !this.bodyFoldable(loc.block)) return
    if (!toggleCollapsed(this.doc, id)) return
    /**
     * 折叠是编辑边界：点的是 `contenteditable=false` 的线/三角，不派发 `focusout`，
     * 当前行的正文改动必须在这里交出去（与块标/原子/面包屑同一条纪律）。
     */
    this.commitLeavingLine()
    /** 折之前先记：折完 `rowOf(光标行)` 没了 ＝ 这一次折叠把它藏起来了 */
    const lostCaret = this.caretLostByFold()
    /**
     * 身体折起来**不重排整屏**：只改这一行的折叠标记与身体的 `data-folded`。
     * 重排会重建 ViewHost（冻结结果与滚动位置都丢），而折一下并没有改变可见行集合。
     *
     * ⚠️ 有子块的身体块走下面 `renderAll` 那条：`folded` 在那里表示「收起整个容器」，
     *    身体随子块一起藏；只折子块的入口是导轨／`toggleChildrenCollapsed`。
     */
    if (bodyOnly) {
      /**
       * 分流判据只有一份：`BODY_HIDDEN_LIFECYCLE`（住在种类定义处）。
       * `unmount` 的种类收起态不挂身体，两个方向都要重画这一行——折了要真卸
       * （不留已解码的图／第二台编辑器），展开要真挂（身体在收起态渲染时是空的，
       * 光删 data-folded 还是空白）。`keep` 的种类只藏不卸，快路改属性就够。
       */
      const kind = bodyKindOf(loc.block)
      if (kind !== null && (BODY_HIDDEN_LIFECYCLE[kind] === 'unmount' || (kind === 'embed' && !rowHasEmbedViewBody(loc.block, (id) => this.store.find(id))))) {
        /**
         * 代码块收起方向的例外只关乎**机制**（CM6 实例有注册表可卸）：行 DOM 留着、
         * paintFold 照写（它的壳在 `BODY_HOST_SELECTOR` 里）、实例卸掉；展开再重画。
         * 图片块没有可卸的实例，重画本身就是卸。
         */
        if (kind === 'code' && !bodyVisible(this.doc, id)) {
          withFoldMotion(this, () => {
            this.paintFold(id)
            this.embeds.disposeRow(id)
          })
        } else {
          withFoldMotion(this, () => this.renderBlock(id))
        }
      } else {
        withFoldMotion(this, () => this.paintFold(id))
      }
      this.emitChange('view')
      return
    }
    withFoldMotion(this, () => this.renderAll())
    this.bsel.pruneToVisible()
    if (lostCaret) this.settleCaretAfterFold(id)
    this.emitChange('view')
  }

  /**
   * 接收另一台同步视图的折叠差量（如正文 ↔ 反链等共享 foldSync 的表面）：
   * 落进本 doc 并重画；不广播、不落盘，调用方负责通知另一端与持久化。
   */
  applyExternalFoldDelta(delta: FoldDelta): boolean {
    if (!applyFoldDeltaToDoc(this.doc, delta)) return false
    const lostCaret = this.caretLostByFold()
    const s = this.sel
    const hiddenEndpoint = s && !this.rowOf(s.aBlock) ? s.aBlock : s && !this.rowOf(s.hBlock) ? s.hBlock : null
    const settleAt = lostCaret && hiddenEndpoint
      ? pathTo(this.doc, hiddenEndpoint)?.find((block) => delta.folded[block.id] && this.rowOf(block.id))?.id
      : undefined
    // 变化落在本屏的块上才重画：另一页/另一张卡的折叠只更新本 doc 的表，别闪这一屏
    const ids = new Set([...Object.keys(delta.folded), ...Object.keys(delta.bodyFolded)])
    if (flatten(this.doc).some((b) => ids.has(b.id))) {
      this.renderAll()
      this.bsel.pruneToVisible()
      if (lostCaret) {
        if (this.ownFocus()) this.settleCaretAfterFold(settleAt ?? '')
        else {
          this.sel = null
          this.selDirection = null
          this.events.selChange?.()
        }
      }
    }
    return true
  }

  /**
   * **只折 / 展这一块的身体**（行头那颗按钮的唯一动作）。
   *
   * 与 `toggleCollapse` 的分工（这是「两层」这件事的落点）：
   *   · `toggleCollapse`（左侧三角／`⌘.`）—— 折**整片**：身体与子块一起收；
   *   · 本方法（行头按钮）—— 只收**身体那一格**，子块照常在上面。
   *
   * 动作语义是「让身体可见」而不是「翻一位」（判据在 `core/tree.ts` 的
   * `toggleBodyCollapsed`）：身体已经看不见时，这一下把两个位一起清 —— 否则
   * 「被三角收起、再点行头按钮」会没反应。
   *
   * ⚠️ **不进撤销栈**：与 `toggleCollapse` 同一条理由 —— 折叠不是内容。
   */
  toggleBodyCollapse(id: string): void {
    const loc = locate(this.doc, id)
    if (!loc) return
    // 这个表面不画身体 ⇒ 折了没有任何可见效果，别白画一屏
    if (!this.bodyFoldable(loc.block)) return
    if (!toggleBodyCollapsed(this.doc, id)) return
    /**
     * **身体收起不重排整屏**：可见行集合没变（只藏身体那一格），重排会重建 ViewHost
     * （冻结结果与滚动位置都丢）。
     *
     * 分流判据只有一份（`BODY_HIDDEN_LIFECYCLE`，住在种类定义处）：`unmount` 的种类
     * 收起态不挂身体，两个方向都重画这一行；`keep` 的只藏不卸，快路改属性就够。
     */
    const kind = bodyKindOf(loc.block)
    if (kind !== null && (BODY_HIDDEN_LIFECYCLE[kind] === 'unmount' || (kind === 'embed' && !rowHasEmbedViewBody(loc.block, (id) => this.store.find(id)))))
      withFoldMotion(this, () => this.renderBlock(id))
    else withFoldMotion(this, () => this.paintFold(id))
    this.emitChange('view')
  }

  /** 把折叠态画到**已经挂着**的那一行上（不重建 DOM；查询身体折叠走这里） */
  private paintFold(id: string): void {
    const el = this.blockEl(id)
    if (!el) return
    const folded = isFolded(this.doc, id)
    const bodyOnlyFolded = !folded && isBodyFolded(this.doc, id)
    /**
     * **行上的「收起」标记看两层**，但写两位不同：
     *   · `data-collapsed` —— 整片收起（导轨段消失、块标浮底盘、左侧三角常驻）；
     *   · `data-body-collapsed` —— 只收身体（子块还在，上面那些信号都不能动）。
     * 合成一位会让「只收了身体」的行看起来连子块也收了。
     */
    if (folded) el.dataset.collapsed = '1'
    else delete el.dataset.collapsed
    if (bodyOnlyFolded) el.dataset.bodyCollapsed = '1'
    else delete el.dataset.bodyCollapsed
    const bodyHidden = folded || bodyOnlyFolded
    const fold = el.querySelector<HTMLElement>(':scope > .left > .fold')
    if (fold) {
      const label = folded ? t('ui.block.foldExpand') : t('ui.block.foldCollapse')
      fold.dataset.tip = label
      fold.setAttribute('aria-label', label)
      fold.setAttribute('aria-expanded', folded ? 'false' : 'true')
    }
    const act = el.querySelector<HTMLElement>(
      ':scope > .blk-acts > [data-block-act="body-fold"], :scope > .blk-alias > .blk-acts > [data-block-act="body-fold"]',
    )
    if (act) act.dataset.tip = bodyHidden ? t('ui.block.foldExpand') : t('ui.block.foldBody')
    // 身体壳清单住在 `BODY_HOST`（种类定义处），这里从它派生——手抄一份会在加种类时静默漏接
    const body = el.querySelector<HTMLElement>(BODY_HOST_SELECTOR)
    if (body) {
      if (bodyHidden) body.dataset.folded = '1'
      else delete body.dataset.folded
    }
    this.render.noteFoldPainted()
  }

  /**
   * **点导轨段 ⇒ 折 / 展该祖先的直接子块**。
   *
   * 与 `toggleCollapse`（点三角）分开：这条命令**不折那个祖先自己**。
   * 理由见 `core/tree.ts` 的 `toggleChildrenCollapsed`。
   *
   * ⚠️ **必须落在行所属的这台编辑器上**（桥里的直调）：折叠表（`doc.folded`）
   *    是**每台编辑器一份**的视图实例态——镜像岛与源同屏时是两个世界，
   *    走「活动编辑器」就会点了镜像的线、折了源的子块。
   * ⚠️ 必须 `renderAll()`（不是 `renderBlock`）：折子块会改变**可见行集合**
   *    ⇒ 祖先表与整棵 DOM 都要重建（与 `toggleCollapse` 同形）。
   * ⚠️ **不进撤销栈**：与 `toggleCollapse` 同一条理由 —— 折叠不是内容。
   */
  toggleChildrenCollapse(id: string): void {
    const loc = locate(this.doc, id)
    if (!loc) return
    /**
     * 查询块／投影行没有子块，它们的「下一层」是**身体**（结果视图）：
     * 点线与点三角同效——折身体，行自己不折（折完行还看得见，线也还在）。
     *
     * ⚠️ 走 `toggleBodyCollapse` 而不是 `toggleCollapse`：没有子块的块两层折叠
     * **等价**，而它的行头按钮写的是 `bodyFolded`。两条入口各写一位时，
     * 线折了、按钮的图标却还说「展开着」—— 同一个事实两个答案。
     */
    if (!hasLiveChildren(loc.block)) {
      if (this.bodyFoldable(loc.block)) this.toggleBodyCollapse(id)
      return
    }
    if (toggleChildrenCollapsed(this.doc, id) === null) return
    /**
     * 与 `toggleCollapse` 同一条编辑边界与同一个回收判据：这一下折的是 `id` 的
     * 直接子块，光标可能正住在其中一棵子树里。
     */
    this.commitLeavingLine()
    const lostCaret = this.caretLostByFold()
    withFoldMotion(this, () => this.renderAll())
    this.bsel.pruneToVisible()
    if (lostCaret) this.settleCaretAfterFold(id)
    this.emitChange('view')
  }

  /**
   * **这一台编辑器的表面接了哪些身体的挂载**（种类 → 这一屏画不画它）。
   *
   * 种类与分派顺序只有一份（`bodyKindOf`）；这张表只回答**接线**——查询结果列表里的
   * 命中行也是查询块，但那一层画的是结果行，没有画身体的回调。
   *
   * ⚠️ 每次现读：`events` 是构造之后由装配层赋值的，而且还有入口会往上补字段；
   *    缓存成一张表，某个表面换了接线就会读到过期的准入。
   */
  private get surfaceMounts(): Record<BodyKind, boolean> {
    const e = this.events
    return {
      view: e.viewBody !== undefined,
      automation: e.automationBody !== undefined,
      def: e.defBody !== undefined,
      embed: e.embedBody !== undefined,
      code: e.codeBody !== undefined,
      asset: e.assetBody !== undefined,
      math: e.mathBody !== undefined,
    }
  }

  /**
   * **这个表面会不会把这一块的身体画出来**（查询内联体，或露面的投影）。
   *
   * 折/展身体的所有入口（三角、导轨、菜单）都认这一份判据——查询结果列表里的
   * 命中行也是查询块，但那一层画的是结果行，给它折一下没有任何可见效果。
   * 「有身体」与「身体归谁画」同一份答案（`bodyKindOf`），别再抄一遍源清单。
   */
  private bodyFoldable(b: Block): boolean {
    const kind = bodyKindOf(b)
    if (kind === null || !this.surfaceMounts[kind]) return false
    /**
     * 露面的两种身体共用一台宿主回调，但只有**投影**是一块可折的面板：镜像的身体
     * 是源那棵子树（折它在岛内源行，折源就是折它）。给镜像再开一个折叠位，
     * 屏幕上没有可藏的下一层——那正是「画了控件按不动」的形状。
     */
    if (kind === 'embed') return isEmbedBlock(b)
    return true
  }

  /**
   * **gutter 上 select 类图标的取值菜单**：右键与兜底入口（总是开菜单）。
   */
  pickGutterValue(id: string, propId: string, anchor: DOMRect): void {
    if (!locate(this.doc, id)) return
    this.events.pickChoice?.(id, propId, anchor)
  }

  /** 左键点普通 select 图标：装配层先问点击自动化，没处理才打开取值菜单 */
  clickGutterValue(id: string, propId: string, anchor: DOMRect): void {
    if (!locate(this.doc, id)) return
    if (this.events.clickGutter) this.events.clickGutter(id, propId, anchor)
    else this.pickGutterValue(id, propId, anchor)
  }

  /**
   * **普通勾选框**（`checkbox` kind）：只翻自己的布尔值（未填按 false）。
   * 每个字段自己的 propId 从 gutter 带过来；一行上多个开关互不串台。
   */
  toggleCheck(id: string, propId: string): void {
    const loc = locate(this.doc, id)
    if (!loc) return
    const field = gutterFieldsOf(loc.block, this.store.blocks).find((f) => f.propId === propId)
    if (field?.kind !== 'checkbox') return
    this.beginUndoEntry()
    this.write((tx) => tx.patch(id, (b) => setValue(b, propId, field.value !== true)))
    this.structTail(null, [id])
  }

  /* ------------------------------------------------------- 区间格式 */

  /**
   * ⌘B/⌘I…：格式是 run 属性 ⇒ 改格式＝改内容。每个被选中的块一条 content 写入
   * （格式/原子改动＝一条 upsert{content}，落库与同步看到的都是整组替换）。
   */
  toggleMark(patch: MarkPatch): void {
    const s = this.sel
    if (!s) return
    const ranges = selToTextRanges(this.doc, s)
    if (ranges.length === 0) {
      this.toggleCaretMarkSide(patch)
      return
    }
    this.markTx(s, ranges, 'single', (next, r) => (r.start >= r.end ? next : toggleRunMark(next, patch, r.start, r.end)))
  }

  /**
   * **同一个格式键在格式段边界上的第二义：把「接下来打的字」放到格式里侧或外侧。**
   *
   * 为什么需要它：marks 是 run 的属性，打字继承邻位那一格——这是机构的默认（T4 钉住）。
   * 光标停在格式段末尾时，浏览器会把下一笔插进包装里，于是「高亮完接着说一句话」整句
   * 都被染上底色。默认不改（继续加粗/继续高亮同样是真实需求），缺的是一个**显式出口**：
   * 在边界上再按一次同一个格式键，下一笔落在段外；再按一次回到段内。
   *
   * 判据只认**格式段的边界**：两侧同一格格式（段中间）不猜——那让用户看不出按了有没有用。
   * 实现上真把 DOM 光标移到另一侧的插入点（不是记一个 pending 标志）：输入法、粘贴、
   * 撤销都走原生 DOM 写路径，只有「插入点本身在包装之外」对它们同时成立。
   */
  private toggleCaretMarkSide(patch: MarkPatch): void {
    this.syncSel()
    const s = this.sel
    if (!s || s.aBlock !== s.hBlock || s.aOff !== s.hOff) return
    const b = this.store.find(s.aBlock) ?? locate(this.doc, s.aBlock)?.block
    if (!b) return
    const key = MARK_KINDS.find((k) => patch[k] !== undefined)
    if (!key) return
    const v = patch[key]
    if (v === undefined) return
    const off = s.aOff
    const left = off > 0 ? runAtCell(b.content, off - 1) : null
    const right = off < plainLen(b.content) ? runAtCell(b.content, off) : null
    const leftIn = left?.t === 'text' && left.marks?.[key] === v
    const rightIn = right?.t === 'text' && right.marks?.[key] === v
    // 段中间（两侧同态）不是边界：格式键在这里没有第二义，交给默认的「无选区」语义
    if (leftIn === rightIn) return
    const edge: MarkEdge = leftIn ? 'right' : 'left'
    const tx = this.txEl(b.id)
    if (!tx) return
    const box = runBoxAtCell(tx, leftIn ? off - 1 : off)
    if (!box) return
    const cell = leftIn ? left : right
    const desired: Marks = { ...(cell?.t === 'text' ? cell.marks : undefined) }
    delete desired[key]
    // 读不到里外（选区锚在元素边界）⇒ 先送出去：这是这个手势唯一有意义的默认方向
    const pos = caretInMark(tx, key, v) === false ? insidePosOf(box, edge) : axisSlotPos(tx, box, desired, edge)
    if (pos) this.placeCaretDom(pos)
  }

  /**
   * **通用出口：塌缩光标上「接下来打的字不带任何行内格式」。**
   *
   * 入口有两处，语义同一份：`⌘E`（用户点名的通用出口——高亮键在光标上不再只是
   * 高亮）与 `⌘⇧M`（清格式键）。与逐轴格式键的「两态」不同，这是**单向**的：
   * 已经在格式外就无事可做（再按一次不会把用户送回格式里——「清」没有第二义）。
   *
   * 判据用**整段 marks 的签名**比较两侧：段中间（同签名）不猜，边界才动。
   * 覆盖每一格格式：下划线／删除线／文字色这些没有独立键位的轴也走同一条出口。
   *
   * @returns 吞了这个手势吗（塌缩光标才 true；有选区时调用方该走选区那条路）
   */
  exitCaretMarks(): boolean {
    this.syncSel()
    const s = this.sel
    if (!s || s.aBlock !== s.hBlock || s.aOff !== s.hOff) return false
    const b = this.store.find(s.aBlock) ?? locate(this.doc, s.aBlock)?.block
    if (!b) return true
    const off = s.aOff
    const left = off > 0 ? runAtCell(b.content, off - 1) : null
    const right = off < plainLen(b.content) ? runAtCell(b.content, off) : null
    const leftSig = left?.t === 'text' ? markDescriptors(left.marks).join('|') : ''
    const rightSig = right?.t === 'text' ? markDescriptors(right.marks).join('|') : ''
    // 光标处没有格式 / 段中间（两侧同签名）：手势消费掉，但不动光标
    if (leftSig === '' && rightSig === '') return true
    if (leftSig === rightSig) return true
    const edge: MarkEdge = leftSig !== '' ? 'right' : 'left'
    const tx = this.txEl(b.id)
    if (!tx) return true
    const box = runBoxAtCell(tx, leftSig !== '' ? off - 1 : off)
    if (!box) return true
    // 已经在格式外：清格式对「下一笔」没有第二义（单向，右边界不把人送回去）
    if (caretInAnyMark(tx) !== false) this.placeCaretDom(outsidePosOf(tx, box, edge))
    return true
  }

  /**
   * 把 DOM 选区落到**同一模型偏移的另一侧**，并刷新「浏览器此刻在这一行」的标记。
   *
   * 模型选区一个字节都不动：这是「同一个偏移站在哪一侧」，不是编辑。不入撤销栈、
   * 不广播内容变化；随后的原生打字会照常经 `syncFromDom` 落进模型。
   */
  placeCaretDom(pos: DomPos): void {
    this.focusSelf()
    const r = document.createRange()
    r.setStart(pos.node, pos.off)
    r.collapse(true)
    const sel = document.getSelection()
    if (!sel) return
    sel.removeAllRanges()
    sel.addRange(r)
    this.markCaret()
  }

  /**
   * 对选区命中的每段正文应用一次 run 级改动（加格式/清格式同一条骨架）：
   * 快照 → 逐块 patch content → 记撤销 → 重排 → 还原选区 → 广播。
   *
   * ⚠️ 还原的是**整段选区**（不是光标）：塌成光标的话「加完粗再点一次取消」
   *    做不到，划选气泡也会立刻消失。`rerender='single'` 给「只碰一段」的调用方
   *    省一次整树重排；多段与清格式一律整树。
   */
  private markTx(
    s: Sel,
    ranges: readonly { blockId: string; start: number; end: number }[],
    rerender: 'single' | 'all',
    op: (next: InlineRun[], r: { blockId: string; start: number; end: number }) => InlineRun[],
  ): void {
    this.beginUndoEntry()
    const apply = (blockId: string, content: readonly InlineRun[]): InlineRun[] => {
      let next: InlineRun[] = [...content]
      for (const r of ranges) {
        if (r.blockId !== blockId) continue
        next = op(next, r)
      }
      return next
    }
    const touched = [...new Set(ranges.map((r) => r.blockId))]
    // 选区格式（加粗/高亮/清格式…）是用户正对着这一行发起的直接编辑，与打字同档
    this.write((tx) => {
      for (const bid of touched) {
        const b = this.store.find(bid)
        if (b) tx.patch(bid, (bb) => writeBlockContent(bb, apply(bid, bb.content)))
      }
    })
    this.finishUndoEntry('mark')
    if (rerender === 'single' && ranges.length === 1) this.renderBlock(ranges[0]!.blockId)
    else this.renderAll()
    this.placeRange(s)
    this.emitChange('text')
  }

  /** 当前选区上**出现过**的格式描述符（诊断/划选气泡的按压态）：`'bold'` 或 `'ink:red'` */
  marksAtSel(): string[] {
    const s = this.sel
    if (!s) return []
    const ranges = selToTextRanges(this.doc, s)
    const out = new Set<string>()
    for (const r of ranges) {
      // 索引查表：这一段在每次按键的 `ctxKeys` 里都会过一遍
      const b = this.store.find(r.blockId)
      if (!b) continue
      for (const m of marksInRange(b.content, r.start, r.end)) out.add(m)
    }
    return [...out]
  }

  /**
   * 当前选区**能不能转成引用**：单块、非空、整段都是文本（原子占格不可被文字替换）。
   *
   * 两端空白剪掉：选中「 名字 」时，引用只该包住名字本身，不能把空格也吞进 chip。
   * 这是划选气泡那颗按钮的准入判据，也是命令执行时的复核口径 —— 两处不同就会出现
   * 「按钮在、点了却说没选区」。
   */
  selectionSpot(): { blockId: string; start: number; end: number; text: string } | null {
    const s = this.sel
    if (!s || s.aBlock !== s.hBlock) return null
    // 塌缩选区直接收工，不必为「有没有选区」先找一遍块（这一步在每次按键的上下文键里）
    const from = Math.min(s.aOff, s.hOff)
    const to = Math.max(s.aOff, s.hOff)
    if (from >= to) return null
    const b = this.store.find(s.aBlock)
    if (!b || !canWriteText(b)) return null
    const slice = sliceRuns(b.content, from, to)
    if (slice.length === 0 || slice.some((r) => r.t !== 'text')) return null
    const raw = plainText(slice)
    const start = from + (raw.length - raw.trimStart().length)
    const end = to - (raw.length - raw.trimEnd().length)
    const text = raw.slice(start - from, end - from)
    return text === '' ? null : { blockId: s.aBlock, start, end, text }
  }

  /**
   * 划选复制投影：把模型选区读成「贴到外部该出现的字」与原始 run 行切片。
   *
   * 为什么不读 `getSelection().toString()`：`.atom` 是 `user-select:none`，划选跨过
   * 引用时原生选区把那一格整段吞掉（真机实测 `…括号：。左键…`）。模型选区里原子
   * 占 1 格，`sliceRuns` 按 plain 偏移切片会把它整枚带出来，`copyTextOf` 读成显示名。
   *
   * 普通纯文字仍走原生复制；唯有选区碰到合成的零宽光标锚，也用模型投影，
   * 避免空标签行的 DOM 站位字符混入真实剪贴板。用户正文中的零宽字符不删。
   */
  copySelectionText(): { ids: string[]; text: string; lines: InlineRun[][] } | null {
    const s = this.sel
    if (!s) return null
    const snap = inlineSelectionSnapshot(this.doc, s, (id) => this.store.find(id))
    if (!snap) return null
    const dom = document.getSelection()
    const range = dom && !dom.isCollapsed && dom.rangeCount > 0 ? dom.getRangeAt(0) : null
    const hasAnchor = range && snap.ids.some((id) => {
      const anchor = this.txEl(id)?.querySelector('[data-caret-anchor="1"]')
      return Boolean(anchor?.textContent?.includes('\u200b') && range.intersectsNode(anchor))
    })
    return snap.hasAtom || hasAnchor ? { ids: snap.ids, text: snap.text, lines: snap.lines } : null
  }

  clearMarksAtSel(): void {
    const s = this.sel
    if (!s) return
    const ranges = selToTextRanges(this.doc, s)
    if (ranges.length === 0) {
      this.exitCaretMarks()
      return
    }
    this.markTx(s, ranges, 'all', (next, r) => clearRunsMarks(next, r.start, r.end))
  }

  /* --------------------------------------------------------- 行内原子 */

  /**
   * **落一次内容改写**（报快照 → 写 → 记撤销 → 重画 → 必要时放回光标）。
   *
   * 抽它的直接理由是「第三处」：引用、外链、资产三个插入口原先各自背着同样的五步，
   * 写第三遍时已经开始漂移（记哪一种撤销、要不要 `emitChange` 各有一套写法）。
   * 收成一支 ⇒ 加第四种 run 只需要给一枚形状，不会再漏掉「写完要重画」。
   *
   * ⚠️ **顺序不许改**：先在事务里写模型，再拿 `before` 记撤销（快照必须在写之前取，
   *    由调用方传进来），最后才重画 —— 重画会重建这一块的 DOM。
   * ⚠️ `caret` 省略 ⇒ **不动光标**：从浮层里改东西时，用户的注意力在浮层上，
   *    把光标甩到别处等于抢一次焦点。
   */
  // 协作对象 `InsertOps` 也走这里落内容（插引用/外链/资产）；可见性为它放宽
  commitContent(id: string, next: readonly InlineRun[], undo: UndoKind, caret?: number): void {
    const b = this.store.find(id)
    /**
     * **只读行不落内容，但仍要收口撤销条目**：日记／字段定义／只读类型的正文是名字或投影。
     * 写进去事务会抛 protected，而调用方已经 `beginUndoEntry` —— 一走了之会把
     * `entryDepth` 永久留在 1，此后所有编辑都记不进撤销栈（⌘Z 看着像坏了）。
     */
    if (!b || !canWriteText(b)) {
      this.finishUndoEntry(undo)
      return
    }
    // 这里是**行内 run 编辑**的统一落点（插引用/图片/外链、改锚文本、摘原子……）——
    // 全部是用户正对着这一行发起的直接编辑，与打字同档；结构写路径不走这里。
    this.write((tx) => tx.patch(id, (b) => writeBlockContent(b, next)))
    this.finishUndoEntry(undo)
    this.renderBlock(id)
    if (caret !== undefined) this.placeCaret(id, caret)
    this.emitChange('text')
  }


  /** 按 run id 找到它（诊断/popover 用；全库找，popover 的目标块不一定在本视图） */
  findRun(runId: string): { block: Block; run: RunWithId } | null {
    let hit: { block: Block; run: RunWithId } | null = null
    walkForest(this.store.blocks, (b) => {
      if (hit) return false
      const run = runById(b.content, runId)
      if (run) hit = { block: b, run }
      return hit === null
    })
    return hit
  }

  /**
   * **改一枚引用的锚文本**（⌥ 浮层的输入框是**唯一**入口）。
   *
   * 写空串 ⇒ **删掉这个键**：遵守「缺席与空值不并存」的既有口径 ——
   * 读侧只需判「有没有 anchor」，不必再判「有但是空的」（那种形状在一处漏判就显示成空白 Link）。
   *
   * ⚠️ 为什么入口不能在正文流里（让用户在原子上直接打字）：原子占 1 格的契约
   *    （plain 偏移核算、IME 组合、读回配对）全部建立在「这一格不可分割」之上；
   *    在流里改＝给一枚原子做一个内部编辑器，那三条约束会同时失效。
   *
   * ⚠️ 一次调用一轮撤销 ⇒ **一条** `block.upsert{content}`（内容整段改写，
   *    不新增任何第二份真相：名字仍住在目标的 `_aliases` 里）。
   *
   * @returns 真的改了才 `true`（run 不在了 / 已经是这个值 ⇒ `false`，一个字节都不写）
   */
  setRunAnchor(runId: string, anchor: string): boolean {
    const hit = this.findRun(runId)
    // 只有引用有锚文本。①外链与资产的显示名是它们自己的内容（`v`／`asset`），
    // 再给一枚 anchor 等于同一句话两个来源；②行内标签只允许**清空**（回到主名），
    // 不允许改成任意字——写入判据住在 `canWriteRefAnchor`，插入时的别名由选择器给。
    if (!hit || hit.run.t !== 'ref' || !canWriteRefAnchor(hit.run, anchor)) return false
    const text = anchor.trim()
    if ((hit.run.anchor ?? '') === text) return false
    const patch = (r: RefRun): RefRun => {
      const rest: RefRun = { ...r }
      delete rest.anchor
      return text === '' ? rest : { ...rest, anchor: text }
    }
    const next: InlineRun[] = hit.block.content.map((r) => (r.t === 'ref' && r.id === runId ? patch(r) : r))
    this.beginUndoEntry()
    // 不强迫光标：这个动作来自浮层，此刻用户的焦点在浮层里，抢回来就是一次焦点跳变
    this.commitContent(hit.block.id, next, 'other')
    return true
  }

  /**
   * **改一枚外链**（显示文字与地址一起写）。
   *
   * 为什么两个键一起收：它们都是这枚 run 的内容，用户在一次编辑里改完；
   * 分两条命令会让撤销栈出现「地址改了、文字没改」的半批。
   *
   * 显示文字留空 ⇒ 落回地址本身（与插入路径同一条口径：看不见的链接等于不存在）。
   * 地址的合法性**不在这里判**：白名单住在 `core/link.ts`，命令入口先过它。
   */
  setRunLink(runId: string, next: { url: string; text: string }): boolean {
    const hit = this.findRun(runId)
    if (!hit || hit.run.t !== 'link') return false
    const url = next.url.trim()
    const text = next.text.trim() === '' ? url : next.text.trim()
    if (hit.run.url === url && hit.run.v === text) return false
    const patched: LinkRun = { ...hit.run, url, v: text }
    const nextContent = hit.block.content.map((r) => (r.t === 'link' && r.id === runId ? patched : r))
    this.beginUndoEntry()
    this.commitContent(hit.block.id, nextContent, 'other')
    return true
  }

  /**
   * **把当前文本选区变成一枚行内数学式**：源就是选中的字（可带 `$…$` / `\(…\)` 定界符）。
   *
   * 为什么只收纯文本：选区里若夹着原子，替换哪一枚、保留哪些 marks 都没有单一答案；
   * 这不是「转换」，是「猜」。多块选区同理拒绝——一个 MathRun 只住一行。
   * 定界符是 Markdown/TeX 的写法，不是源的一部分；转成块级由行菜单另走。
   */
  selectionToMath(): boolean {
    const s = this.sel
    if (!s || s.aBlock !== s.hBlock || s.aOff === s.hOff) return false
    const loc = locate(this.doc, s.aBlock)
    if (!loc) return false
    const from = Math.min(s.aOff, s.hOff)
    const to = Math.max(s.aOff, s.hOff)
    const slice = sliceRuns(loc.block.content, from, to)
    if (slice.some((r) => r.t !== 'text')) return false
    const raw = plainText(slice).trim()
    if (raw === '') return false
    const tex = raw
      .replace(/^\$\$([\s\S]*)\$\$$/, '$1')
      .replace(/^\$([\s\S]*)\$$/, '$1')
      .replace(/^\\\(([\s\S]*)\\\)$/, '$1')
      .replace(/^\\\[([\s\S]*)\\\]$/, '$1')
      .trim()
    if (tex === '') return false
    const next = spliceRuns(loc.block.content, from, to, [mathRunOf(tex)])
    this.beginUndoEntry()
    this.commitContent(loc.block.id, next, 'other', from + 1)
    return true
  }

  /**
   * **改一枚数学式的 TeX 源**（浮层编辑器是唯一入口）。
   *
   * 一次调用一轮撤销：整枚 run 换一个 `tex`，不触碰 `display`（行内/块级是布局，
   * 不是源的一部分）。写空串合法——那表示「还没写」，渲染层给占位，渲染器给空壳；
   * 空源不是「删掉这一枚」，删原子仍走 `remove-atom`。
   */
  setRunMath(runId: string, tex: string): boolean {
    const hit = this.findRun(runId)
    if (!hit || hit.run.t !== 'math') return false
    const next = tex.trim()
    if (hit.run.tex === next) return false
    const patched: MathRun = { ...hit.run, tex: next }
    const nextContent = hit.block.content.map((r) => (r.t === 'math' && r.id === runId ? patched : r))
    this.beginUndoEntry()
    this.commitContent(hit.block.id, nextContent, 'other')
    /**
     * **程序化改原子不是「在行里打字」**：关浮层时 `commitEdit` 会把这次编辑期收口，
     * 若 `edited` 里还留着这一块，就会再写一条「只改 modified」的空条目——⌘Z
     * 先撤到它，看起来像公式没撤销。原子写入自己已经是完整的一笔；边界不再补账。
     */
    this.edited.delete(hit.block.id)
    return true
  }

  /**
   * **写数学块的公式身体**（`_math`）：源浮层的唯一落点。
   *
   * 与 `setRunMath` 同一档：一次调用一轮撤销、不碰标题 `content`；空串＝还没写，
   * 落盘摘键（读侧归空串）。身体不是行内 run，所以不走 `commitContent`。
   */
  setMathBody(blockId: string, tex: string): boolean {
    const b = this.store.find(blockId)
    if (!b || !isMathBlock(b)) return false
    const next = tex.trim()
    if (mathBodyOf(b) === next) return false
    this.beginUndoEntry()
    try {
      this.write((tx) =>
        tx.patch(blockId, (x) => {
          const props = { ...(x.props ?? {}) }
          if (next === '') delete props[MATH_TEXT_PROP]
          else props[MATH_TEXT_PROP] = next
          if (Object.keys(props).length === 0) delete x.props
          else x.props = props
        }),
      )
    } finally {
      this.finishUndoEntry('other')
    }
    this.renderBlock(blockId)
    this.emitChange('text')
    return true
  }

  /**
   * **把一枚行内原子变成纯文本**（取消引用／标签／链接，字留在原处）。
   *
   * 取的是**用户此刻看到的字**：普通引用＝解析后的名字、行内 `#`＝`#名字`
   * （`#` 是它此刻的写法，不是装饰）、外链＝显示文字、资产＝文件名快照。
   * 格式（粗体等）跟着搬过去——用户删掉的是「它是个对象」，不是「它的样式」。
   *
   * ⚠️ 一次调用一轮撤销（整段内容一条 `block.upsert`）；不做「先删再插」两笔，
   *    那样中间态会丢掉光标位置，也会让一次动作看起来像两次。
   */
  runToText(runId: string): boolean {
    const hit = this.findRun(runId)
    if (!hit) return false
    const run = hit.run
    let text = ''
    if (run.t === 'ref') {
      const view = resolveRef((id) => this.store.find(id), run)
      text = refRunKind(run) === 'tag' ? `#${view.label}` : view.label
    } else if (run.t === 'link') {
      text = run.v
    } else if (run.t === 'math') {
      text = run.display === true ? `$$${run.tex}$$` : `$${run.tex}$`
    } else if (run.t === 'card') {
      text = ` ${CARD_ARROW[run.dir]} `
    } else {
      text = run.label ?? run.asset.slice(0, 8)
    }
    if (text === '') return false
    const cloze = clozeOf(run)
    const next: InlineRun = {
      t: 'text',
      v: text,
      ...(cloze !== undefined ? { cloze } : {}),
      ...('marks' in run && run.marks && Object.keys(run.marks).length > 0 ? { marks: run.marks } : {}),
    }
    const nextContent = hit.block.content.map((r) => (r.t !== 'text' && r.id === runId ? next : r))
    this.beginUndoEntry()
    this.commitContent(hit.block.id, nextContent, 'other')
    return true
  }

  /**
   * **修一枚 dangling 引用**（块菜单/原子菜单的「恢复／重建」都走这里）。
   *
   * 引用按 **id** 指人，所以「修」有两条路，顺序不能反：
   *   · 目标还在**回收站且祖先可见** ⇒ 恢复那一块（同一 id 回来 ⇒ **所有**指向它的引用一起复原，
   *     内容也回来）；祖先也在回收站时不单独恢复目标，等祖先先恢复。
   *     这两种情况都不能改指同名新块：新块 id 不同，这一枚仍然指不到。
   *   · 目标真的没了（或被永久清除、或种子里的假地址）⇒ 按**可见名**找到或新建一块
   *     （`#` 建标签，其余建页），再把**这一枚**的 `to` 指过去。别的引用若也指着旧 id，
   *     下次修到它时会按同名收敛到同一块。
   *
   * @returns 修了什么；`none` ＝ 不是引用 / 已经能解析 / 连名字都没有（没有可用来重建的东西）
   */
  repairRef(runId: string): 'restored' | 'repointed' | 'none' {
    const hit = this.findRun(runId)
    if (!hit || hit.run.t !== 'ref') return 'none'
    const run = hit.run
    const to = run.to ?? ''
    if (to !== '' && this.store.find(to)) return 'none'
    const label = (run.anchor ?? run.label ?? '').trim()
    // 归属还没核定 ⇒ 先问一次库再重放（要按名字新建那条路用得上；目标在回收站那条不需要）
    if (deferAliasGate(this.store, label, () => this.repairRef(runId))) return 'none'
    // 名字归一个未装载的块 ⇒ 先装它再重放（ensure 那条路要补露面、见着目标本身；只装块一行）
    if (deferUnloadedAlias(this.store, label, () => void this.repairRef(runId), { light: true })) return 'none'
    this.beginUndoEntry()
    let mode: 'restored' | 'repointed' | 'none' = 'none'
    const ok = this.write((tx) => {
      if (to !== '' && trashOf(this.store.blocks).some((b) => b.id === to)) {
        if (!canRestoreAtOrigin(this.store.blocks, to)) return false
        tx.restore(to)
        mode = 'restored'
        return true
      }
      if (label === '') return false
      // 重建要改**宿主块**的 run（`to` 指过去）：只读行（journal 日期等）不写；
      // 可直接编辑的行（普通块／查询标题）都修——引用能进标题，修复就要跟得上
      if (!canWriteText(hit.block)) return false
      const lookup = tagLookupOf(this.store.blocks, this.store)
      let target: Block | null = null
      try {
        target = refRunKind(run) === 'tag' ? ensureTagInTx(lookup, label, tx) : ensurePageInTx(lookup, label, tx)
      } catch (e) {
        // 名字被一个未装载的块占着 ⇒ 不按名字新建（新 id 指不到原来的目标）；留作 dangling
        if (e instanceof AliasClaimError) {
          console.warn(`[editor] repair target "${e.aliasName}" has a reserved alias; not repointed`)
          return false
        }
        throw e
      }
      if (!target) return false
      tx.patch(hit.block.id, (b) =>
        writeBlockContent(
          b,
          b.content.map((r) => (r.t === 'ref' && r.id === runId ? { ...r, to: target.id } : r)),
        ),
      )
      mode = 'repointed'
      return true
    })
    if (!ok) {
      this.abortUndoEntry()
      return 'none'
    }
    this.finishUndoEntry('other', Date.now())
    this.renderAll()
    this.emitChange('struct')
    return mode
  }

  /**
   * **打字贴着原子的接管**（与 `deleteAdjacentAtom` 对称的那一半）：折叠光标的
   * 前一格或当前格是原子 ⇒ 这一笔插入走模型路径（`spliceRuns` 继承左邻格式），
   * 不放行给原生。
   *
   * 为什么接管：光标贴原子时 DOM 里常常没有文本节点可站（「块尾是原子」「整行
   * 只有原子」），原生插入按不稳定位乱放——实测「纯引用行打字进不去／位置乱」，
   * 字被塞进 DOM 的游离处再被读回，行为随 Chrome 心情。稳定位上原生打字本来也
   * 写得对，接管之后两条路同一结果、同一档打字撤销。
   *
   * ⚠️ 组合期（IME）不接——守卫在事件层（与删除接管同一条）。
   *
   * @returns 接管了才 `true`；非折叠／跨块／不贴原子 ⇒ `false`（照常走原生）
   */
  insertTextAtCaret(text: string): boolean {
    const s = this.sel
    if (!s || s.aBlock !== s.hBlock || s.aOff !== s.hOff) return false
    const loc = locate(this.doc, s.aBlock)
    if (!loc || !canWriteText(loc.block)) return false
    const content = loc.block.content
    const before = runAtCell(content, s.aOff - 1)
    const after = runAtCell(content, s.aOff)
    const nextToAtom = (before !== null && before.t !== 'text') || (after !== null && after.t !== 'text')
    if (!nextToAtom) return false
    this.beginUndoEntry()
    const next = spliceRuns(content, s.aOff, s.aOff, text)
    this.commitContent(loc.block.id, next, 'insert', s.aOff + text.length)
    // 这条路径 `preventDefault()` 掉原生 input，就没有 `input` 监听器替我们上报触发词；
    // 贴着引用/标签原子敲 `@`／`#` 时浮层会永远不弹。补一次与普通打字同口径的上报。
    this.triggers.emitTrigger(loc.block.id)
    return true
  }

  /**
   * **删除键贴着原子的接管**（⌫ 删前一格／Delete 删当前格）：那一格是原子 ⇒
   *
   * 为什么接管：光标贴着原子时 DOM 里常常**没有文本节点可站**（「块尾是原子」
   * 的插入点落在原子与 `<br>` 之间的元素位），那是 Chrome 的不稳定光标位——
   * 原生删除会按它自己挪错的位置走，把整行可编辑根从 DOM 摘掉而模型一字不动
   * （实测：插入引用后马上 ⌫，`.tx` 整个消失、行从此打不进字）。稳定位上原生
   * 删除本来也会摘原子，接管之后两条路同一个结果、同一档撤销（`'delete'`）。
   *
   * @returns 接管了才 `true`；非折叠选区／跨块／格上不是原子 ⇒ `false`（照常走原生）
   */
  deleteAdjacentAtom(dir: 'back' | 'forward'): boolean {
    const s = this.sel
    if (!s || s.aBlock !== s.hBlock || s.aOff !== s.hOff) return false
    const loc = locate(this.doc, s.aBlock)
    if (!loc || !canWriteText(loc.block)) return false
    const hit = runAtCell(loc.block.content, dir === 'back' ? s.aOff - 1 : s.aOff)
    if (!hit || hit.t === 'text') return false
    this.beginUndoEntry()
    const next = removeRunById(loc.block.content, hit.id)
    this.commitContent(loc.block.id, next, 'delete', dir === 'back' ? s.aOff - 1 : s.aOff)
    return true
  }

  /** 按 run id 删除行内原子（单笔 `'delete'` 撤销，光标落到原格位） */
  deleteAtomById(blockId: string, runId: string): boolean {
    const loc = locate(this.doc, blockId)
    if (!loc || !canWriteText(loc.block)) return false
    let cell = -1
    let acc = 0
    for (const r of loc.block.content) {
      if (r.t === 'text') {
        acc += r.v.length
        continue
      }
      if (r.id === runId) {
        cell = acc
        break
      }
      acc += 1
    }
    if (cell < 0) return false
    this.beginUndoEntry()
    const next = removeRunById(loc.block.content, runId)
    this.commitContent(blockId, next, 'delete', cell)
    return true
  }

  /**
   * **⌫ 落在零宽锚里时，删的是正文的最后一格，不是那个不可见站位件。**
   *
   * 格式段边界的「打字侧」出口把光标放进一枚零宽锚（`mark-caret.ts`）：锚里的
   * 零宽空格是站位件，模型里不存在。原生 ⌫ 会先把那枚不可见字符删掉——用户按一次
   * 什么也没发生，第二次才删到真正的字。判据收在这里而不是事件层：事件层不知道
   * 「锚后面那一格在模型里是什么」，而删除本身要走模型写入口（撤销、重画同档）。
   *
   * 只接**锚内部空格之后**的 backwards 删除；其余（普通文本、行缘锚、原子）照旧
   * 走原生或 `deleteAdjacentAtom`。forward 删除在锚尾本来就是删下一枚正文，无需接管。
   */
  deleteOverCaretAnchor(): boolean {
    const sel = document.getSelection()
    const n = sel?.anchorNode
    if (!sel?.isCollapsed || !n || !isCaretAnchorText(n) || sel.anchorOffset !== 1) return false
    const s = this.sel
    if (!s || s.aBlock !== s.hBlock || s.aOff !== s.hOff || s.aOff <= 0) return false
    const loc = locate(this.doc, s.aBlock)
    if (!loc || !canWriteText(loc.block)) return false
    const hit = runAtCell(loc.block.content, s.aOff - 1)
    if (!hit || hit.t !== 'text') return false
    this.beginUndoEntry()
    const next = spliceRuns(loc.block.content, s.aOff - 1, s.aOff, '')
    this.commitContent(loc.block.id, next, 'delete', s.aOff - 1)
    return true
  }

  /** 删掉一枚行内原子（显式动作；只动那一格，文本不受影响） */
  removeRun(runId: string): void {
    const hit = this.findRun(runId)
    if (!hit) return
    this.beginUndoEntry()
    const next = removeRunById(hit.block.content, runId)
    // 摘原子与插原子同档（都是这一行上的行内 run 编辑）
    this.write((tx) => tx.patch(hit.block.id, (b) => writeBlockContent(b, next)))
    this.finishUndoEntry('delete')
    this.renderAll()
    this.emitChange('text')
  }

  /**
   * 写备注：把当前选区物化成区间锚 ＋ 建一条备注块，**同一笔事务**
   * （拆开就是「宿主加了锚、备注块不在」的半批）。
   * 返回备注块 id 与指向对（浮窗定锚用）；没有可用选区 ⇒ null。
   */
  createNoteFromSelection(): { noteId: string; pairs: NotePair[] } | null {
    const spot = this.selectionSpot()
    if (!spot) return null
    const b = locate(this.doc, spot.blockId)?.block
    if (!b) return null
    const anno = mkAnno(b.content, spot.start, spot.end)
    if (!anno) return null
    return this.createNote([{ block: spot.blockId, anno: anno.id }], (tx) => {
      tx.setAnnos(spot.blockId, [...(b.annos ?? []), anno])
    })
  }

  /**
   * 写备注（块选区态）：每个选中的块整段一枚区间锚，**一条备注**带走全部——
   * 跨块备注＝一块（租客）对多枚（锚），锚侧不变（每枚只锚一个块内区间）。
   * 空块／纯原子块锚不出来 ⇒ 跳过；一个都锚不出来 ⇒ null（无事发生，不发空 op）。
   */
  createNoteFromBlockSelection(): { noteId: string; pairs: NotePair[] } | null {
    return this.createNoteOnBlocks(this.bsel.selectedRootIds())
  }

  /** 这一块整段的备注：写过就是那一条，没写过就新建（同一块点两次「写备注」不该冒出两条空的） */
  wholeNote(id: string): { noteId: string; pairs: NotePair[] } | null {
    const b = locate(this.doc, id)?.block
    if (!b) return null
    const len = plainLen(b.content)
    const whole = new Set((b.annos ?? []).filter((a) => a.range.start === 0 && a.range.end >= len).map((a) => a.id))
    const old = (this.store.index.relations.get(id) ?? []).find((e) => e.kind === 'annotates' && e.propId !== undefined && whole.has(e.propId))
    return old ? { noteId: old.from, pairs: [{ block: id, anno: old.propId! }] } : this.createNoteOnBlocks([id])
  }

  private createNoteOnBlocks(ids: readonly string[]): { noteId: string; pairs: NotePair[] } | null {
    const pairs: NotePair[] = []
    const hostAnnos: { blockId: string; annos: Anno[] }[] = []
    for (const id of ids) {
      const b = locate(this.doc, id)?.block
      if (!b) continue
      const len = plainLen(b.content)
      // 图片这类内容不在字里的块：没有引文可取，锚就是「这一整块」
      const anno: Anno | null = len > 0 ? mkAnno(b.content, 0, len) : hasBody(b) ? { id: uuidv7Hex(), range: { start: 0, end: 0 } } : null
      if (!anno) continue
      pairs.push({ block: id, anno: anno.id })
      hostAnnos.push({ blockId: id, annos: [...(b.annos ?? []), anno] })
    }
    if (pairs.length === 0) return null
    return this.createNote(pairs, (tx) => {
      for (const h of hostAnnos) tx.setAnnos(h.blockId, h.annos)
    })
  }

  /** 两个入口共用的落笔：锚写宿主＋备注块进顶层，一笔事务一条撤销。落焦点归浮窗（装配层） */
  private createNote(pairs: NotePair[], writeHosts: (tx: Tx) => void): { noteId: string; pairs: NotePair[] } | null {
    this.beginUndoEntry()
    let noteId: string | null = null
    this.write((tx) => {
      writeHosts(tx)
      noteId = ensureNoteInTx(this.store.blocks, pairs, tx).id
    })
    this.finishUndoEntry('other', Date.now())
    return noteId ? { noteId, pairs } : null
  }

  /* ------------------------------------------------------- 虚拟化 */

  setVirtualize(on: boolean, radius = this.radius): void {
    const wasVirtualize = this.virtualize
    this.virtualize = on
    this.radius = radius
    /**
     * 换档时作废实测高：关档期间不记账（全挂载不用占位），表里留着的是**上一次开档时**
     * 那个宽度下的数——不一定是现在的宽度。作废后第一窗重新量一遍，代价是一次布局读。
     */
    this.render.cancelLayout()
    this.render.invalidateHeights()
    // 从全挂载切进虚拟化：旧 DOM 里已经挂了全部段的挂载区，先把它们的高度带进新档。
    if (on && !wasVirtualize) this.render.captureMountedSectionMounts()
    this.renderAll()
    this.events.change?.('load')
  }


  /* ------------------------------------------------------- 段的边上建块 */

  /**
   * **点＋ ⇒ 在段的那一条边建/复用空块**（head＝第一个子块之前，tail＝末尾）。
   *
   * 这是插入的**唯一鼠标落点**：空白不再建块。空白同时承担「点走、取消选择」，
   * 让同一个手势既放弃又写库，会在一心想点开别处时多出空行；而插入要回答
   * 「插在哪个父块的哪一边」，这只有贴着边的＋能表达，坐标表达不了。
   *
   * ⚠️ **修订历史**：v1 建「最后一行之后的同级块」⇒ 在**空 journal** 上就是建到了
   *    `roots[1]`（死区），一下次保存即丢。之后改成「当前对象的子块」，只认**文档底部**；
   *    有 N 段（日记流）后按点击位置定段；2026-11-26 放宽成「段内不落在行上就算空白」，
   *    并补了页标题下的上边缘。2026-12-01 收起空白命中面：宽判据让行缝、段底、
   *    挂载区下方都成了入口，落点却常常不在指针旁 ⇒ 只留可见的＋。
   */
  insertAtSectionEdge(rootId: string, edge: 'head' | 'tail'): boolean {
    if (!this.allowInsertMarks) return false
    this.bsel.clearBlockSelection()
    const root = this.doc.roots.find((r) => r.id === rootId)
    if (!root) return false
    const head = edge === 'head'

    const wasFolded = isFolded(this.doc, root.id)
    this.beginUndoEntry()
    unfoldBlock(this.doc, root.id)
    /**
     * **复用边缘空块，不无中生有**：这一边若已经有一个空块（无正文、无子块、无身体），
     * 直接聚焦它，避免「点一次＋多一个空块」越点越多；只有边上没有空块时才新建。
     * ⚠️ 复用支**模型不动、撤销不记**（与 `insertBlockAfter` 的空块支同一条口径）：
     *    记了就会吃掉一次 ⌘Z——按一次「什么都不变」的动作，退一步却退到上一次改动之前。
     * ⚠️ 「边缘那块」只能从**活着的**子块里取：软删的块还在 `children` 里，按长度取会
     *    拿到一个屏幕上不存在的块 ⇒ `placeCaret` 找不到节点、静默返回 ⇒ 点了完全没反应。
     */
    const kids = liveChildren(root)
    const edgeBlock = head ? kids[0] : kids[kids.length - 1]
    /**
     * 「可复用的边缘空块」＝真是空行（无正文、无子块、**无身体**）。
     * 有身体的块（代码/查询/露面）不是空行：复用它等于把点＋当成「聚焦这一块」，
     * 而用户点的是「我还想在这里写」。
     */
    const reusable =
      edgeBlock &&
      isEmptyContent(edgeBlock.content) &&
      !hasLiveChildren(edgeBlock) &&
      !hasBody(edgeBlock)
        ? edgeBlock
        : null
    const child = reusable ?? mkBlock('')
    if (!reusable) applyDefaultStyle(child, { op: 'insert-child', parent: root, document: this.presentation === 'document' })
    if (!reusable) {
      this.write((tx) => tx.insert(child, root.id, head ? 0 : root.children.length))
      this.finishUndoEntry('structural', Date.now())
    } else {
      // 复用边缘空块：模型不动、撤销不记（与 `insertBlockAfter` 的空块支同一条口径）
      this.abortUndoEntry()
      /**
       * 只是把光标挪到已存在的空行 ⇒ 没有新行、模型没动。只有 `unfoldBlock` 真展开了
       * 根行（一批子行突然可见）才需要重画；常态连点「＋」走 keyed 对账的零 DOM 早退。
       */
      if (wasFolded) this.renderAll()
    }
    this.pinEdit({ id: child.id }, [child.id])
    if (!reusable) this.renderAll()
    this.placeCaret(child.id, 0)
    this.emitChange('struct')
    return true
  }

  /* ------------------------------------------------------------ 绑定 */

  /**
   * 事件接线：**全部委托给 `view/editor-events`**。
   * 这里只把编辑器的能力面递过去——事件逻辑不需要认识 `doc`／`undo`／`marks`。
   */
  /** 事件层认的能力面：落点可能归同一屏的另一台编辑器，那一台的也从这里取 */
  bridge!: EditorBridge

  private bind(): () => void {
    registerStageEditor(this)
    this.bridge = {
      container: this.container,
      blockOf: (n) => this.blockOf(n),
      dragFoldSnapshot: () => effectiveFoldSnapshotOf(this.doc),
      syncSel: () => this.syncSel(),
      tagNavKey: (e) => this.tagNav.handleKey(e),
      clearTagNav: (remember) => (remember ? this.tagNav.rememberAndClear() : this.tagNav.clear()),
      stashTagNavForWindow: () => this.tagNav.stashForWindow(),
      restoreTagNavForWindow: () => this.tagNav.restoreForWindow(),
      forgetTagNavRemembered: () => this.tagNav.forgetRemembered(),
      clearMirrorSelection: (remember) => this.clearMirrorSelection(remember),
      forgetMirrorRemembers: () => this.forgetMirrorRemembers(),
      stashMirrorForWindow: () => this.stashMirrorForWindow(),
      restoreMirrorForWindow: () => this.restoreMirrorForWindow(),
      caretBlock: () => this.caretBlock(),
      reclaimCaret: () => this.reclaimCaret(),
      deleteAdjacentAtom: (dir) => this.deleteAdjacentAtom(dir),
      deleteOverCaretAnchor: () => this.deleteOverCaretAnchor(),
      insertTextAtCaret: (text) => this.insertTextAtCaret(text),
      /**
       * 输入记号（空格边界认引述／行样式，逐字第三笔认分割线）：事件入口已同步选区，
       * 这里按同一份模型判据处理，不另做一次全量选区同步。
       * 哪一笔字符问哪条判据在编辑器里分：空白走空格边界，单字符 `-`／`*`／`_`
       * 才问分割线，其余字符在这里直接放行（不碰模型）。
       */
      inputMarker: (data) => {
        if (data.trim() === '') return tryQuoteMarker(this) || tryStyleMarker(this) || tryCardMarker(this, data)
        if ('>》＞}｝'.includes(data)) return tryCardMarker(this, data)
        if (data === '{' || data === '｛') return braceCloze(this)
        if (data === '-' || data === '*' || data === '_') return tryImmediateDividerMarker(this, data)
        return false
      },
      composedMarker: () => tryCardMarker(this, ''),
      commitEdit: (id) => {
        this.commitEdit(id)
      },
      collapseSelection: (inputType, opts, replacement, selection) => this.collapseSelection(inputType, opts, replacement, selection),
      selectionSnapshot: () => this.sel,
      restoreSelection: (selection, restoreCaret = true) => {
        const r = normSel(this.doc, selection)
        const rows = flatten(this.doc)
        const from = rows.findIndex((block) => block.id === r.startBlock)
        const to = rows.findIndex((block) => block.id === r.endBlock)
        const ids = from >= 0 && to >= from ? rows.slice(from, to + 1).map((block) => block.id) : [r.startBlock, r.endBlock]
        for (const id of ids) this.render.renderBlock(id, true)
        this.setSel(restoreCaret ? selection : null)
      },
      syncFromDom: (id, re) => this.syncFromDom(id, re),
      caretAtAtomEdge: (blockId, tx, x, y) => this.caretAtAtomEdge(blockId, tx, x, y),
      caretInsideAtom: (blockId, tx, x, y) => this.caretInsideAtom(blockId, tx, x, y),
      beginMouseSelect: (id, x, y, shift, blockIntent) => this.bsel.beginMouseSelect(id, x, y, shift, blockIntent),
      armAtomEdgeTextDrag: (x, y) => this.bsel.armAtomEdgeTextDrag(x, y),
      updateMouseSelect: (x, y) => this.bsel.updateMouseSelect(x, y),
      endMouseSelect: () => this.bsel.endMouseSelect(),
      hasBlockSelection: () => this.bsel.hasBlockSelection(),
      selectionTargetIds: () => this.selectionTargetIds(),
      moveHorizontalCaret: (dir) => this.bsel.moveHorizontalCaret(dir),
      onShellActivate: (date, place, kind) => this.events.shellWrite?.(date, place, kind),
      onGroupActivate: (key, all) => this.onGroupToggle?.(key, all),
      emitTrigger: (id) => this.triggers.emitTrigger(id),
      dropTrigger: (id) => this.triggers.dropTrigger(id),
      insertPlainText: (id, _off, text, cut, inlineMarkdown) => this.clip.pasteAt(id, _off, text, cut, inlineMarkdown ? { inlineMarkdown: true } : undefined),
      pasteLinkAt: (target, link) => this.clip.pasteLinkAt(target, link),
      resolvePastedLink: (link) => this.events.resolvePastedLink?.(link) ?? null,
      pasteRefsAt: (target, refs) => this.clip.pasteRefsAt(target, refs),
      pasteIntoSelection: (refs, text, html, opts) => this.clip.pasteIntoSelection(refs, text, html, opts),
      pasteParsedBlocks: (blocks, unsupported, targetId) => this.clip.pasteParsed(blocks, unsupported, { targetId }).applied,
      clipboardNotice: (kind) => this.events.clipboardNotice?.(kind),
      /**
       * 光标落点：**在浏览器改 DOM 之前**读（`paste` 处理器里第一件事就是捕获它）。
       * 入库是异步的，落点必须在那一刻定下来。
       */
      caretPoint: () => this.insert.caretPoint(),
      pasteTarget: () => this.clip.pasteTarget(),
      /**
       * 粘贴图片：事件层只报「有这么一份字节、落在哪」；入库与插 run 由装配层接
       * （`view` 不该知道资产库长什么样）。
       *
       * ⚠️ 没有接 `onPasteImage` 的实例（测试/独立编辑器）**什么都不做**，
       *    不退回「把图片当文本贴」——那是另一种静默失败。
       */
      onCopy: (ids, text) => this.events.onCopy?.(ids, text),
      pasteTag: (payload, ids) => this.events.pasteTag?.(payload, ids),
      tagLabel: (id) => this.events.tagLabel?.(id) ?? id,
      copySelectionText: () => this.copySelectionText(),
      deleteSelectionForCut: () => this.deleteSelectionForCut(),
      pasteInlineRuns: (target, lines) => this.clip.pasteInlineRuns(target, lines),
      annoHitAt: (x, y) => this.annoHitAt(x, y),
      onAnnoMenu: (hit, rect) => this.events.annoMenu?.(hit, rect),
      onPasteImage: async (files, point, opts) => {
        this.commitLeavingLine()
        await this.events.onPasteImage?.(files, point, opts)
      },
      onDropFiles: async (files, point, opts) => {
        this.commitLeavingLine()
        await this.events.onDropFiles?.(files, point, opts)
      },
      caretRect: () => {
        const sel = document.getSelection()
        if (!sel || sel.rangeCount === 0) return null
        const r = sel.getRangeAt(0).getBoundingClientRect()
        return r.height === 0 && r.width === 0 ? null : { x: r.x, y: r.y, width: r.width, height: r.height }
      },
      onDropFilesRejected: () => this.events.onDropFilesRejected?.(),
      acceptDrag: (id) => {
        const loc = locate(this.doc, id)
        // 本文档的内容块：段根（页／天／查询记录）不参与拖拽
        if (loc) return loc.parent !== null
        // 别的露面拖来的块（store 是共享的，任何露面的正文区都是结构落点）：
        // store 里存在即接——自环、类型不许有子块等守卫留在 `dropDrag`／`dropMoveExternal`
        return this.store.find(id) !== undefined
      },
      acceptTrashDrag: (id) => this.struct.isTrashBlock(id),
      dropRefused: (draggedId, targetId, zone) =>
        (draggedId === currentDraggedId() ? currentDraggedBlockIds() : [draggedId]).some((id) => {
          if (dropRefused(this.doc, id, targetId, zone)) return true
          if (targetId === null || locate(this.doc, id)) return false
          // 镜像里画着的可能正是被拖那一块的下级：落进去会成环
          const outside = this.store.find(id)
          return outside !== undefined && (id === targetId || descendants(outside).some((b) => b.id === targetId))
        }),
      acceptsChildren: (id) => {
        if (id === '') return false
        // 结构闸：这一台不做结构写 ⇒ 任何目标都没有「里面」这一区（悬停期就折算成后面）
        if (this.noStructure) return false
        // store 是共享的：目标行属于另一个露面（镜像／挂载区／槽里的卡）时也答得出来
        const b = this.store.find(id) ?? locate(this.doc, id)?.block
        return b ? typeDeclOf(b).children !== 'none' : false
      },
      dragRoots: (id, source) => this.drag.rootsFor(id, source),
      beginDrag: (id, source, origin) => this.drag.begin(id, source, origin),
      dragHit: (x, y) => this.drag.hit(x, y),
      showDropTarget: (el, zone) => this.drag.showDropTarget(el, zone),
      clearDropTarget: () => this.drag.clearDropTarget(),
      rowNeighbors: (id) => {
        const rows = this.rows()
        const i = this.rowPosition(id)
        const prev = i !== undefined && i > 0 ? rows[i - 1] : undefined
        const next = i !== undefined ? rows[i + 1] : undefined
        return {
          prev: prev ? { id: prev.block.id, depth: prev.depth } : null,
          next: next ? { id: next.block.id, depth: next.depth } : null,
        }
      },
      rowEl: (id) => this.blockEl(id),
      rows: () => this.rows(),
      rowOf: (id) => this.rowOf(id),
      /**
       * 落点报上来的块 id 是**载荷里那一个**（不是「我认得刚才那次拖拽」）——
       * 这样从侧槽／面板／任何组件拖过来的块都能落进正文。
       */
      dropDrag: (draggedId, targetId, zone, asRef) => this.drag.drop(draggedId, targetId, zone, asRef),
      dropTrashDrag: (draggedId, targetId, zone) => this.drag.dropTrash(draggedId, targetId, zone),
      acceptDocRef: (docRef, targetId) =>
        this.store.find(docRef) !== undefined && (targetId === null || locate(this.doc, targetId) !== undefined),
      dropDocRef: (docRef, targetId, zone) => this.drag.dropDocRef(docRef, targetId, zone),
      endDrag: () => this.drag.end(),

      /**
       * 输入法把预编辑串逐笔写进模型；从组合开始到终文并成一条撤销。
       * 否则终文比拼音短时那笔算 `delete`，跟预编辑的 `insert` 不合档，
       * 一次 ⌘Z 就会把中文撤回成拼音。
       */
      beginCompositionUndo: () => this.beginUndoGroup(),
      finishCompositionUndo: (cancelled) => {
        if (cancelled) this.abortUndoGroup()
        else this.endUndoGroup('other')
      },
      composing: () => this.probe.isComposing,
      noteComposition: (step) => {
        const was = this.probe.isComposing
        if (step === 'start') this.probe.isComposing = true
        if (step === 'end') this.probe.isComposing = false
        if (step === 'start' || step === 'end') inputSession.noteComposition(this, step === 'start')
        // 组合态接到 DOM（与 data-caret 同一口径）：CSS 据此在预编辑一起手就收起分割线的
        // 「添加说明」提示；只在起止跳变时写，compositionupdate 不反复动 DOM。
        if (was !== this.probe.isComposing) {
          if (this.probe.isComposing) this.container.dataset.composing = '1'
          else delete this.container.dataset.composing
        }
        this.probe.compositionSeq.push(step)
        /**
         * **组合结束 ⇒ 把欠下的那次重排补上。**
         *
         * 没有这一步，组合期的守卫就成了死锁：`renderBlock`／`renderAll`／`applyWindow`
         * 在组合期一律只记「欠一次」，而消费它的是补做计时器（200ms）——
         * 用户如果组合完就不再动，正文会**一直停在旧形状**（改了属性看不到、别的视图的改动
         * 也不显示）。所以「结束」这件事必须自己把账清掉。
         */
        if (was && !this.probe.isComposing) {
          this.armFlush()
          /**
           * 组合期被跳过的**非 DOM 欠账**在这里补：备注画层的 rAF 与滚动换窗
           * 只问 `composingNow()`（不记 reloader 欠账），否则每次中文提交都会
           * 被 `deferWhileComposing` 顺手记一笔整屏 reload，200ms 后重画全屏。
           * 换窗排到下一帧：此刻还在 `compositionend` 处理中，立刻换窗会把
           * 正在收尾的承载行换掉。
           */
          this.scheduleAnnoPaint()
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              if (!this.composingNow()) this.syncWindowOnScroll()
            })
          }
        }
      },
      blockContent: (id) => (this.store.find(id) ?? locate(this.doc, id)?.block)?.content ?? [],
      restoreBlockContent: (id, content) => {
        // 组合过程中另一扇窗口可能已经删了这行；取消候选不能回写墓碑。
        if (!this.store.find(id) || !locate(this.doc, id)) return
        this.beginUndoEntry()
        // 写回的是组合开始前模型里已有的那份正文（那次进入本身是直接编辑），同一档
        this.write((tx) => tx.patch(id, (b) => writeBlockContent(b, content)))
        this.finishUndoEntry('delete')
        this.emitChange('text', [id])
      },
      /**
       * 点了一个「指向某块的露面」。**先交出当前行的编辑期**，理由与 `focusBlock` 完全相同：
       * 点击 `contenteditable=false` 的元素不会派发 `focusout`（浏览器不认为焦点离开），
       * 所以不在这里显式 `commitEdit`，「敲完字直接点标签」这条路上修改时间与撞名校验
       * 就会停在上一处 —— 而那正是编辑边界该发生的地方。
       *
       * ⚠️ `runId` → 真的 run 在这一层换（它持有 store），事件层只认 DOM 上的字符串。
       */
      onRefClick: (ref, el, mods) => {
        this.commitLeavingLine()
        const run = ref.runId ? this.findRun(ref.runId)?.run : undefined
        this.events.refClick?.(
          { to: ref.to, ...(ref.date ? { date: ref.date } : {}), ...(run ? { run } : {}) },
          mods,
          el,
        )
      },
      /** 行尾引用数徽标：与 `onRefClick` 同一套编辑边界（chip 是 contenteditable=false，不派 focusout） */
      onRefCountClick: (id, el, mods) => {
        this.commitLeavingLine()
        this.events.refCountClick?.(id, mods, el)
      },
      /** 实例字段手柄：与 `onRefClick` 同一条编辑边界（contenteditable=false 不派 focusout） */
      onRefFields: (runId, el) => {
        this.commitLeavingLine()
        this.events.refFields?.(runId, el)
      },
      /** 块标签 chip 的三角：同一套编辑边界 */
      onTagFields: (hostId, tagId, el) => {
        this.commitLeavingLine()
        this.events.tagFields?.(hostId, tagId, el)
      },
      /**
       * 非引用的行内原子（图片/外链）。与 `onRefClick` 同一套编辑边界：
       * 点击 `contenteditable=false` 的元素不派发 `focusout`，不显式提交则修改时间停在上一处。
       */
      onAtomClick: (atom, el, mods) => {
        this.commitLeavingLine()
        this.events.onAtomClick?.(atom, el, mods)
      },
      onClozePick: (blockId, cloze) => this.events.clozePick?.(blockId, cloze),
      onBlockMenu: (id, rect, appearanceHost, trigger, offset) =>
        this.events.blockMenu?.(id, rect, appearanceHost, trigger, offset),
      onAtomMenu: (hit, el, rect) => this.events.atomMenu?.(hit, el, rect),
      // 左键点块标 ＝ 聚焦/zoom。这也是**离开这一行**：先把当前行的编辑交出去
      // （判据是「上一个块 ≠ 这个块」；点自己那一行的块标不算离开）
      focusBlock: (id) => {
        this.commitLeavingLine(id)
        this.events.focusBlock?.(id)
      },
      placeCaretAtEdge: (id, edge) => {
        const b = this.store.find(id)
        if (!b) return
        this.commitLeavingLine(id)
        this.focusSelf({ preventScroll: true })
        this.placeCaret(id, edge === 'start' ? 0 : plainLen(b.content))
      },
      /**
       * 双击行侧空白：整块选中这一行（与 Esc 的 `selectCurrentBlock` 同一口径）。
       * 只选这一行、不代选子树——删除本来就会级联，选区画的是「这一屏看得见的行」。
       */
      selectBlockRow: (id) => {
        this.commitLeavingLine(id)
        this.bsel.selectIds([id], id)
      },
      // 打开落点（Shift／⌘）由装配层分流；事件层只把 place 交上去
      // ⚠️ 没接就不做事（不再退化成中心 zoom：那会让缺入口看起来像成功）
      openBlock: (id, place) => this.events.openBlock?.(id, place),
      crumbSiblings: (parentId, nextId, anchor, trigger) =>
        this.events.crumbSiblings?.(parentId, nextId, anchor, trigger),
      /**
       * 面包屑普通点击 ＝ 这一栏就地展开上下文。也是一次编辑边界（与 focusBlock 同理）：
       * 点击 `contenteditable=false` 的按钮不会派发 `focusout`。
       */
      expandContext: this.onExpandContext
        ? (ancestorId, rowId) => {
            this.commitLeavingLine()
            this.onExpandContext?.(ancestorId, rowId)
          }
        : undefined,
      contextBack: this.onContextBack
        ? (rootId) => {
            this.commitLeavingLine()
            this.onContextBack?.(rootId)
          }
        : undefined,
      toggleCollapse: (id) => this.toggleCollapse(id),
      /**
       * **导轨点击直调行所属编辑器**：折叠表是每台编辑器一份的视图实例态。
       * 镜像岛与源同屏时是两个世界——若走「活动编辑器」（命令层的 `app.ed`），
       * 点镜像里的线就会折掉正文里源那一棵。命令
       * `core.editor/toggle-children-collapse` 仍留给面板／键位入口：那条路径
       * 本来就该作用于聚焦中的编辑器，语义不冲突。
       */
      toggleChildrenCollapse: (id) => this.toggleChildrenCollapse(id),
      toggleCheck: (id, propId) => this.toggleCheck(id, propId),
      pickGutterValue: (id, propId, anchor) => this.pickGutterValue(id, propId, anchor),
      clickGutterValue: (id, propId, anchor) => this.clickGutterValue(id, propId, anchor),
      blankArea: this.blankArea,
      insertAtSectionEdge: (rootId, side) => this.insertAtSectionEdge(rootId, side),
      onChange: () => this.emitChange('text'),
      onMounted: () => this.events.mounted?.(),
      flushPendingReload: () => this.reloader.flush(),
      armFlush: () => this.reloader.arm(),
      setPointerDown: (down) => this.setPointerDown(down),
      onFocusChanged: () => {
        // 焦点离开本容器的光标面 ⇒ 旧的自动镜像元素框选不再成立（不能靠失焦残存）
        if (document.activeElement !== this.container) this.clearMirrorSelection(true)
        // 焦点进出是编辑会话的边界：新会话从空工作集开始，离开时把所有临时豁免收回
        this.pinned = new Set()
        // 焦点离开本视图 ⇒ 没有活光标了，占位标记要重判（否则空标题的鬼影一直不回）
        // 指针按下中的失焦先记账：拔掉 data-caret 会让隐藏的根描述行收起、按钮在
        // mouseup 前挪走（click 不派发）；松开后、click 之后再由 setPointerDown 补。
        if (this.reloader.pointerDownNow()) this.caretClearPending = true
        else this.markCaret()
        this.scheduleRowFilterRepaint()
      },
    }
    return bindEditorEvents(this.bridge)
  }


  /* ------------------------------------------------------ 页面装载 */

  loadPage(doc: Doc, caret?: { blockId: string; off: number }, _collapseTargetId?: string, shells: readonly ShellCol[] = []): void {
    this.viewEpoch++
    this.tagNav.clear()
    /** 旧页上的划选气泡只能留在旧页：装载会清掉 DOM 选区，但没有别的事件再通知气泡 */
    const hadTextSelection = this.selectionRect() !== null
    /**
     * **换视图不再是「索引可能过期」的时机**。
     *
     * 这里曾经无条件 `store.invalidateIndex()`，理由是「命令改完森林之后」会调它，
     * 而那条路径不发通知 —— 那是**编辑面还能直改活块**时的形状。
     * 现在所有写都经事务，事务出口已经按 op 修补过索引 ⇒ 换视图只换「装载单位」，
     * 不碰库的形状，索引没有任何理由作废。
     */
    /**
     * **换视图也是一个编辑边界**：上一行的编辑期在这里结束。
     *
     * 必须先 `commitEdit` 再清 `editBase`：反过来的话，「敲完字直接点面包屑/引用/块标」
     * 这条路会**丢掉这次边界**——正文已经进模型，修改时间却停在上一处。
     * `commitEdit` 幂等，编辑期本来就是空的时候它什么都不做。
     */
    const ending = this.editBase?.id
    if (ending) this.commitEdit(ending)
    /**
     * **同一批根的重装**（切视图、撤销把装载形状换回来）不是一次新的「聚焦」：
     * 用户在聚焦期间显式折过这一块的话，那一下要留着 —— 否则每次重画都把它弹开。
     * 判据用根集合，不用调用方传什么标志：`reloadPage` 与「打开同一页」在根上是同一件事，
     * 而后者本来就该按「重新装载」给上。
     */
    const before = new Set(this.doc.roots.map((b) => b.id))
    const sameRoots = this.doc.roots.length === doc.roots.length && this.doc.roots.every((b, i) => b.id === doc.roots[i]!.id)
    this.doc = doc
    /**
     * **实测高只留给两批里都在的根**：同一块在另一份 `Doc` 里可能换了层级与可用宽度，
     * 旧高度没有参考价值；而重排、筛选换的只是次序和去留，留下的行还是那几行。
     */
    if (!sameRoots) this.render.retainHeights(doc.roots.filter((b) => before.has(b.id)))
    // 换视图 ＝ 换了一份装载单位：上一行那个编辑期在这里结束，不能带到新页上
    this.editBase = null
    this.pinned = new Set()
    this.bsel.blockSel = null
    this.bsel.mouseSel = null
    this.bsel.edgeTextDrag = null
    this.mirrorSel = null
    this.forgetMirrorRemembers()
    this.container.classList.remove('blocksel-drag')
    this.viewRootIds = doc.roots.map((b) => b.id)
    this.syncFocusRoot(sameRoots)
    // 空天格子随这次装载一起给（review 一次画齐，不再先画无壳再 setShells 补一遍）
    this.shells = shells
    this.applySecCols()
    // 行内内容住块上：换视图只换 roots，没有第二份锚点数组要替换。
    // **不清 undo**——undo 是 store 全局的，加载反链/查询视图不能清掉正文的撤销栈。
    const caretBlock = caret ? (this.store.find(caret.blockId) ?? locate(doc, caret.blockId)?.block) : undefined
    this.sel = caret && caretBlock && canWriteText(caretBlock)
      ? { aBlock: caret.blockId, aOff: caret.off, hBlock: caret.blockId, hOff: caret.off }
      : null
    this.selDirection = null
    /**
     * **没有落点就要把本编辑器自己的 DOM 选区一起清掉**：换装载时 `renderAll` 会把旧行摘掉，
     * 浏览器会把旧选区塌到 `#editor` 容器上（anchor = 容器、offset 0），Chrome 在那里画一条
     * 假光标竖线（页根描述行下方、标题气口 `＋` 附近）。模型已经没有光标了，DOM 上也不该留一条。
     * 但绝不能清别的编辑岛（挂载区／查询视图／露面身体）或浮层输入框里的选区：
     * 它们重载时会把主编辑器里正在划的字整个抹掉。
     */
    if (!caret) {
      const domSel = document.getSelection()
      const node = domSel?.anchorNode ?? null
      if (domSel && node && this.container.contains(node)) {
        const ownIsland = this.container.closest(`[${EDIT_ISLAND_ATTR}]`)
        const anchorEl = node.nodeType === 1 ? (node as Element) : node.parentElement
        if ((anchorEl?.closest(`[${EDIT_ISLAND_ATTR}]`) ?? null) === ownIsland) domSel.removeAllRanges()
      }
    }
    this.render.renderAll({ resetViewport: true })
    if (this.store.partial) this.prefetchRefBadges()
    // 装载之后光标块不在这一屏里（刷新把结果重算了、落点不在新装载）⇒ 回源
    this.ensureCaretVisible()
    this.events.change?.('load')
    // 换页/换视图后旧选区已清（或换成 caret）：只有确实划过字才需要让气泡自己退场
    if (hadTextSelection) this.events.selChange?.()
    for (const fn of [...this.viewListeners]) fn()
  }

  /**
   * **追加一列 root**（日记流的下滚加载， P2）。
   *
   * 与 `loadPage` 的区别：不清 undo、不换「当前对象」、只把新的一段接在后面。
   * 老段就地留在 DOM，只在末尾搭新段；不满足增量判据才退回整页，
   * 并还原滚动位置与选区（用户是滚到底触发加载的，不能被拽回顶部）。
   *
   * ⚠️ 入参应是**浅拷贝**（`rootsForMany`）——编辑器写 root 的正文，不能直接改森林里的块。
   * ⚠️ 还装不装更早的天由调用方的视口窗口判断；这里不做窗口判断（视图策略不塞进编辑器）。
   */
  appendRoots(blocks: readonly Block[], shells?: readonly ShellCol[]): void {
    if (blocks.length === 0 && (shells === undefined || shells.length === 0)) return
    /**
     * ⚠️ **组合期不追加**（见 `deferWhileComposing`）：这一句必须在改 `doc.roots` **之前**。
     *    放在 `renderAll` 里挡是不够的 —— 那时根已经 push 进去了，而渲染被推迟，
     *    于是「文档多了一天、屏幕还是旧的一天」，两个事实分叉。
     *    推迟到组合结束：调用方（下滚加载）会在下一次滚动时再试。
     */
    if (this.deferWhileComposing()) return
    /**
     * ⚠️ **换一份 `doc`**，不要原地 `roots.push`：可见行投影按 `doc`／`roots` 的身份
     * 缓存（结构修订号只覆盖经事务的结构变化，下滚加载没有事务）。原地追加会让
     * 「模型多了几天、屏幕还是旧的」——加载循环以为没装满，继续加到上限。
     */
    const prevDoc = this.doc
    const nextDoc = { ...prevDoc, roots: [...prevDoc.roots, ...blocks] }
    this.doc = nextDoc
    this.viewRootIds.push(...blocks.map((b) => b.id))
    // 传入完整壳表 ⇒ 替换（流的尾部空天段要被新追加的根重新锚位，不能机械追加）
    if (shells !== undefined) this.shells = shells
    const focused = this.container.contains(document.activeElement)
    const sel = this.sel
    const added = this.rowsProjection.appendRoots(prevDoc, nextDoc)
    const inPlace = added !== null && this.render.appendRows(prevDoc, added, blocks)
    if (!inPlace) {
      this.renderAll()
      if (focused && sel) {
        this.sel = sel
        this.restoreSel()
      }
    }
    this.events.change?.('load')
  }

  /**
   * **捕获这一屏的位置**：视口锚（顶部那一块 ＋ 它相对滚动容器顶的偏移）＋ 模型选区。
   *
   * 为什么存块锚点而不是 `scrollTop`：上方插入／删除／图片加载都会让同一像素落到别处；
   * 块 id ＋ 相对偏移在内容变化后仍指回「我当时看到的那一块」。
   * 只读：不改模型、不重排、不写库。
   */
  captureViewState(): ViewState {
    const sel = this.sel ? { ...this.sel } : null
    let selBackward = false
    if (sel && !isCollapsed(sel)) {
      const live = this.readSel()
      const liveMatches =
        live !== null &&
        live.aBlock === sel.aBlock &&
        live.aOff === sel.aOff &&
        live.hBlock === sel.hBlock &&
        live.hOff === sel.hOff
      selBackward = liveMatches ? this.domSelectionBackward() : this.selectionBackwardFor(sel)
    }
    const mirrors: Record<string, MirrorFocus> = {}
    for (const [hostId, placement] of this.mirrorPlacements) {
      const focus = placement.captureFocus?.()
      if (focus) mirrors[hostId] = focus
    }
    // 摆放控制器还没挂上时，元素框选仍是可恢复的宿主层状态
    if (this.mirrorSel && !mirrors[this.mirrorSel]) mirrors[this.mirrorSel] = { kind: 'element' }
    else if (!this.mirrorSel && this.mirrorSelRemembered && !mirrors[this.mirrorSelRemembered]) {
      mirrors[this.mirrorSelRemembered] = { kind: 'element' }
    }
    const tagNav = this.tagNav.captureSnapshot()
    return {
      scroll: this.captureScrollAnchor(),
      sel,
      ...(Object.keys(mirrors).length > 0 ? { mirrors } : {}),
      ...(selBackward ? { selBackward: true } : {}),
      ...(tagNav ? { tagNav } : {}),
    }
  }

  private captureScrollAnchor(): ScrollAnchor | null {
    const area = this.blankArea
    const top = area.getBoundingClientRect().top
    for (const r of this.rows()) {
      const el = this.blockEl(r.block.id)
      if (!el) continue
      const rect = el.getBoundingClientRect()
      // 顶部那一块＝第一个「底边还在视口内」的行；它可能有一部分被滚出视口（delta 可为负）
      if (rect.bottom <= top) continue
      return { blockId: r.block.id, delta: rect.top - top, top: area.scrollTop }
    }
    return area.scrollTop > 0 ? { blockId: '', delta: 0, top: area.scrollTop } : null
  }

  /**
   * **恢复这一屏的位置**。调用方必须在目标 `loadPage`／`renderAll` 之后调用。
   *
   * @param focus 是否把焦点交回正文（左槽打开页＝false；历史/面包屑＝true）
   * @param fallbackCaret 没有保存选区时，把光标放到锚点块的块首（切 tab 用；
   *   只滚没点的视图不该在返回时凭空造光标，所以默认 false）
   */
  restoreViewState(state: ViewState, opts: { focus?: boolean; fallbackCaret?: boolean } = {}): void {
    const focus = opts.focus === true
    // 先恢复滚动/窗口：虚拟化时 applyWindow 会整片重建行 DOM，若在落光标之后做会把 DOM 选区清掉，
    // 留下模型选区还在、屏幕却在容器起点画一条假光标。
    this.restoreScrollAnchor(state.scroll)
    this.tagNav.clear()
    // 镜像焦点/框选比普通正文光标先恢复；它是这一屏保存的完整焦点上下文，
    // 成功则不再跑下方的普通选区/兜底（否则会把蓝框或源内光标掰回外层）。
    const hadMirrors = Boolean(state.mirrors && Object.keys(state.mirrors).length > 0)
    if (this.restoreMirrorFocus(state.mirrors, focus)) {
      this.sel = null
      this.selDirection = null
      if (focus) this.settleCaret()
      this.restoreScrollAnchor(state.scroll)
      this.events.selChange?.()
      return
    }
    if (hadMirrors && !state.sel && !state.tagNav) {
      // 保存的只有镜像焦点且目标已失效（被删/换目标/展开）：不落兜底光标，也不抢焦点
      if (this.sel !== null || this.selDirection !== null) {
        this.sel = null
        this.selDirection = null
      }
      this.restoreScrollAnchor(state.scroll)
      this.events.selChange?.()
      return
    }
    const savedTagNav = state.tagNav ?? null
    const wantTagNav = savedTagNav !== null && this.tagNav.canRestore(savedTagNav)
    if (savedTagNav && !wantTagNav && !state.sel) {
      // 选中的标签/引用目标已删或已改动：不恢复假选中，也不落兜底光标
      if (this.sel !== null || this.selDirection !== null) {
        this.sel = null
        this.selDirection = null
      }
      this.restoreScrollAnchor(state.scroll)
      this.events.selChange?.()
      return
    }
    const sel = state.sel
    const selBlock = sel ? (this.store.find(sel.aBlock) ?? locate(this.doc, sel.aBlock)?.block) : undefined
    const selBlockEnd = sel ? (this.store.find(sel.hBlock) ?? locate(this.doc, sel.hBlock)?.block) : undefined
    // 保存的选区两端必须都落在**可写**块上：旧状态可能指过只读日期行，照着力只会留一条假光标。
    const known = Boolean(sel && selBlock && selBlockEnd && canWriteText(selBlock) && canWriteText(selBlockEnd))
    if (sel && known) {
      this.sel = { ...sel }
      this.selDirection = isCollapsed(sel)
        ? null
        : { key: selectionKey(sel), backward: state.selBackward === true }
      if (focus) {
        this.focusSelf()
        this.restoreSel()
        // 选区指向的行此刻不在 DOM（折叠/筛选/虚拟化窗口外）⇒ 收回第一条可写行
        if (!wantTagNav && !this.caretInWritableTx() && opts.fallbackCaret) {
          const target = this.writableCaretRowId(state.scroll?.blockId)
          if (target) this.placeCaret(target, 0)
        }
      }
    } else {
      this.selDirection = null
      if (focus) {
        this.focusSelf()
        if (!wantTagNav && opts.fallbackCaret) {
          const target = this.writableCaretRowId(state.scroll?.blockId)
          if (target) this.placeCaret(target, 0)
        }
      }
    }
    if (focus) this.settleCaret()
    if (wantTagNav && (focus || this.ownsCaretSurface())) {
      this.tagNav.restore(savedTagNav)
      if (focus && !this.ownsCaretSurface()) this.focusSelf({ preventScroll: true })
    }
    // 聚焦/落光标可能把视口带偏；窗口已经就位，这里只校回保存的滚动位（不会重建窗口）。
    this.restoreScrollAnchor(state.scroll)
    this.events.selChange?.()
  }

  /** 按宿主 id 恢复镜像焦点/框选；首个有效且仍成立的上下文胜出，失效目标直接跳过 */
  private restoreMirrorFocus(mirrors: ViewState['mirrors'], focus: boolean): boolean {
    if (!mirrors) return false
    for (const [hostId, state] of Object.entries(mirrors)) {
      const placement = this.mirrorPlacements.get(hostId)
      if (!placement?.restoreFocus) continue
      if (!this.blockEl(hostId) && this.virtualize) this.applyWindow(hostId)
      if (!this.blockEl(hostId)) continue
      if (placement.restoreFocus(state, { focus })) return true
    }
    return false
  }

  /**
   * 没有保存选区时从哪一行落光标：首选视口锚点那一行，但**只读行（日记日期／定义标题）
   * 不能接光标**——跳过它取后面第一条可写行，再退回前后第一条可写行。
   */
  writableCaretRowId(anchor?: string): string | null {
    const rows = this.rows().filter((r) => !r.hidden)
    /**
     * 可落光标＝模型可写且这一格 `.tx` 此刻可见、不是只读。
     * 只看 `canWriteText` 会把露面（镜像）行的隐藏 `.tx` 当落点：`placeCaret` 能把
     * Range 写进去，但屏幕上既没有光标也打不进字。
     */
    const at = anchor ? rows.findIndex((r) => r.block.id === anchor) : 0
    const caret = caretPlacementOf(rows, at, (r) => (this.caretRowWritable(r) ? 'caret' : null))
    return caret ? rows[caret.row]!.block.id : null
  }

  private caretRowWritable(r: VisibleRow): boolean {
    return canWriteText(r.block) && txShown(this.txEl(r.block.id))
  }

  /**
   * 删除后把光标交给删除点附近的可写行。`firstVisible` 是删前首个目标的位置；
   * 后方可见行不存在时，前方回落行落行尾。隐藏目标不改变当前光标。
   */
  settleCaretAfterDelete(firstVisible: number): void {
    if (firstVisible < 0) return
    const rows = this.rows().filter((r) => !r.hidden)
    if (rows.length === 0) {
      this.focusSelf({ preventScroll: true })
      return
    }
    const caret = caretPlacementOf(rows, firstVisible, (r) => {
      if (this.isMirrorAtomicRow(r.block.id) || this.mirrorPlacementOf(r.block.id)) return 'mirror'
      return this.caretRowWritable(r) ? 'caret' : null
    })
    if (!caret) {
      this.focusSelf({ preventScroll: true })
      return
    }
    const blockId = rows[caret.row]!.block.id
    if (caret.destination === 'mirror') {
      if (this.selectMirrorElement(blockId)) this.focusSelf({ preventScroll: true })
      else this.mirrorPlacementOf(blockId)?.enterFrom(caret.atEnd ? -1 : 1)
      return
    }
    const loc = locate(this.doc, blockId)
    const off = caret.atEnd && loc ? plainLen(loc.block.content) : 0
    this.placeCaretAndFocus(blockId, off)
  }

  /** 把焦点交给编辑器并落到第一条可写可见行；没有可写行就不造光标。 */
  focusFirstWritable(): void {
    const target = this.writableCaretRowId()
    this.focusSelf()
    if (target) this.placeCaret(target, 0)
    this.settleCaret()
  }

  private restoreScrollAnchor(s: ScrollAnchor | null): void {
    const area = this.blankArea
    if (!s) {
      // 保存的位置就是顶部（或新 tab 没有位置）⇒ 显式回到顶部；
      // 不写这一句会继承上一个视图的 scrollTop。
      area.scrollTop = 0
      return
    }
    if (s.blockId) {
      // 虚拟化：锚点可能在窗口外 ⇒ 先把窗口中心移过去，让它挂上
      if (this.virtualize && !this.blockEl(s.blockId)) this.applyWindow(s.blockId)
      const el = this.blockEl(s.blockId)
      if (el) {
        const top = area.getBoundingClientRect().top
        const cur = el.getBoundingClientRect().top - top
        area.scrollTop += cur - s.delta
        return
      }
    }
    // 锚点块被删／折叠／空屏：用捕获时的像素位置兜底，夹在合法范围内
    const max = Math.max(0, area.scrollHeight - area.clientHeight)
    area.scrollTop = Math.min(Math.max(0, s.top), max)
  }

  /** 复盘空天格子属于**这一份视图**，切 tab 时随 `Doc` 一起保存/恢复 */
  get shellCols(): readonly ShellCol[] {
    return this.shells
  }

  /**
   * 这一台编辑器上**命中高亮**的区间与目标，由画高亮的宿主设入（提及栏）。
   *
   * 内核不知道谁画了高亮，只回答「光标所在的这一格是不是命中」——⌥ 单击与块菜单
   * 的 `when` 都读这一份，判据不许有第二处。
   */
  private mentionHits: { to: string; spans: ReadonlyMap<string, readonly PlainSpan[]> } | null = null

  /** 换宿主/切栏时由宿主清掉（`null` ＝ 这台编辑器上没有命中） */
  setMentionHits(hits: { to: string; spans: ReadonlyMap<string, readonly PlainSpan[]> } | null): void {
    this.mentionHits = hits
  }

  /** 光标处落在命中区间里 ⇒ 目标与区间；否则 `null` */
  mentionHitAtCaret(): { to: string; start: number; end: number } | null {
    const hits = this.mentionHits
    const blockId = this.caretBlock()
    if (!hits || !blockId) return null
    const span = spanAt(hits.spans.get(blockId) ?? [], this.caretOffset())
    return span ? { to: hits.to, start: span.start, end: span.end } : null
  }

  /**
   * **这一天唯一活着的子块**所属的 journal 天；不是则 `null`。
   *
   * 判据必须与 `struct.keepWritableSlots` **同源**：那个不变量只在「这一天是**这一台**
   * 的装载根」时补块，所以这里也只认这一台的装载根。日期行是只读投影，一天没有子块就
   * 没有落点 ⇒ 写入漏斗会在**同一笔**事务里补一块空块。
   *
   * 谁用：删除入口拿它把非今天的「删最后一块」等价成删这一天；今天的唯一块有内容／
   * 子树／属性时照常删（写出口补回空槽＝清空今天），只有本来就是空槽时删除按空转拒绝。
   */
  soleDayOf(id: string): Block | null {
    const loc = locate(this.doc, id)
    if (!loc || !loc.parent || !isJournal(loc.parent)) return null
    if (!this.doc.roots.some((r) => r.id === loc.parent!.id)) return null
    const live = liveChildren(loc.parent)
    return live.length === 1 && live[0]!.id === id ? loc.parent : null
  }

  ctxKeys(): CtxKeys {
    const s = this.sel
    const id = this.mirrorHostTargetId() ?? s?.aBlock ?? null
    /**
     * **光标块走行索引**（O(1)）：`ctxKeys` 在每一次按键派发里都会被读。
     * 行索引命中时就地拿 depth；未命中（折叠隐藏／缓存还没建）才退回 `locate`，
     * 保证「在不在这一屏」的口径不变。
     */
    const row = id ? this.rowOf(id) : undefined
    let b = row?.block
    let isDocRoot = row !== undefined && row.depth === 0
    if (!b && id) {
      const at = locate(this.doc, id)
      b = at?.block ?? this.store.find(id)
      isDocRoot = at !== null && at.parent === null
    }
    /**
     * **森林根**不是「装载根」：一个嵌在天下面的页被单独打开时，`blockIsRoot` 也是 true，
     * 但它并不是森林顶层。`store.blocks` 是森林根数组，O(根数) 就能判。
     */
    const forestRoot = Boolean(id) && this.store.blocks.some((x) => x.id === id)
    /**
     * 块自己的判据只有一份（`core/identity/block-ctx.ts`）：身份/角色/能不能删/
     * 能不能提取/有没有视图。编辑器面与记录面读同一份。
     */
    const blockKeys = b
      ? blockMenuCtxOf(b, this.store.blocks, {
          isDocRoot,
          isForestRoot: forestRoot,
        })
      : {}
    const native = s && !isCollapsed(s) ? document.getSelection() : null
    const active = document.activeElement
    return {
      ...blockKeys,
      // 键盘转换只认真正持有焦点的正文选区；表单/代码岛不能借上一次的模型选区改字。
      editorRangeFocus: active === this.container && Boolean(native && !native.isCollapsed &&
        this.container.contains(native.anchorNode) && this.container.contains(native.focusNode)),
      focus: 'editor',
      // 容器里的原生控件也能持有焦点。把它们当成正文会让回车拆块、Tab 缩进。
      editorTextFocus: this.container.contains(active) && !active?.matches('button, input, select, textarea'),
      selectionEmpty: s ? s.aBlock === s.hBlock && s.aOff === s.hOff : true,
      /** 跨块划字：Esc 把它切成同批块（与 Tab 的结构作用域同一份派生） */
      textSelectionCrossesBlocks: !this.bsel.hasBlockSelection() && Boolean(s && s.aBlock !== s.hBlock),
      selectionCount: s && !(s.aBlock === s.hBlock && s.aOff === s.hOff) ? (s.aBlock === s.hBlock ? 1 : 2) : 0,
      /** 选区能不能转引用（单块纯文本）：与命令执行时同一份判据 */
      selectionRef: this.selectionSpot() !== null,
      /** 选中的字里有不止一处挖空：能合成一张卡 */
      selectionClozes: selectedClozes(this).length > 1,
      blockFocused: Boolean(id),
      blockMenuTarget: Boolean(id),
      blockId: id ?? '',
      blockIsRoot: isDocRoot,
      blockIsForestRoot: forestRoot,
      // 光标落在命中高亮里（块菜单「转为引用」的准入，与 ⌥ 单击同一份判据）
      mentionHit: this.mentionHitAtCaret() !== null,
      refNavSelected:
        this.tagNav.selectedTarget() !== null &&
        this.tagNav.surfaceFocused() &&
        !this.bsel.hasBlockSelection() &&
        !this.probe.isComposing,
      blockSelection: this.bsel.blockSel !== null,
      /**
       * **块选区的键盘上下文**：块选区在场**且**焦点在本编辑器的光标面上。
       *
       * 块选区是全局状态（点进输入框它也还在），所以「删/缩进/扩选」这些**会动模型**的键
       * 不能只认 `blockSelection`：焦点在输入框里时那一下属于输入框（实测：块选区活着时
       * 在输入框里按一次 ⌫，选中的块当场被删掉、焦点被抢回正文）。
       * 菜单的在场判据仍读 `blockSelection`（菜单是浮层，焦点本来就不在正文）。
       */
      blockSelectionKeys: this.ownsCaretSurface() && this.bsel.blockSel !== null,
      blockSelectionCount: this.bsel.blockSel?.ids.length ?? 0,
      mirrorElementSelected: this.mirrorElementSelected(),
      blockHasChildren: Boolean(b && hasLiveChildren(b)),
      /**
       * 这一行有没有可折的东西：子块，或**身体**（查询块的结果视图／露面投影）。
       *
       * 只在「这个表面真的画身体」时把身体算进来 —— 查询结果列表里的命中行
       * 不是它自己的位置，折它没有可见效果。
       */
      blockFoldable: Boolean(b && (hasLiveChildren(b) || this.bodyFoldable(b))),
      blockCollapsed: Boolean(b && isFolded(this.doc, b.id)),
      marking: b ? this.marksAtSel().join('+') : '',
      inTrash: false,
      composing: this.probe.isComposing,
      isMac: /Mac|iPhone|iPad/.test(navigator.platform),
      undoDepth: this.undo.depth(),
      redoDepth: this.undo.redoDepth(),
      blockCount: this.docBlockCount,
      mountedCount: this.mounted.size,
      virtualize: this.virtualize,
    }
  }

  /** 诊断：composing 为真时命令零触发 */
  guard(name: string, ctx: Record<string, unknown>): boolean {
    if (ctx.composing) return false
    this.log.run(name)
    return true
  }
}
