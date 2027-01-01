/**
 * **渲染管线**（画层 ＋ 备注画层）：全量重排、单行重画、虚拟化窗口、空天格子、
 * 备注标记的两层画笔。字段与方法都在这里，宿主（`BlockEditor`）保同名转发，
 * 装配层与协作对象的调用点不用动。
 *
 * 与重载路径（`reload-policy.ts`）的分工：policy 管**何时**可以换 DOM（冻结、欠账、
 * 补做），这里管**怎么画**——每个换 DOM 的入口先过 `ed.deferWhileComposing()`，
 * 这条接缝必须保持单向。
 *
 * 自有字段只有渲染自己的（祖先表／光标标记缓存／挂载集合／备注画笔）；
 * 森林、选区、事件表、折叠态全部经宿主。
 */
import {
  ancestorsByBlockId,
  belowFieldsFor,
  constrainBelowFields,
  depthOf,
  displayRowPropIds,
  focusRootOf,
  foldStateOf,
  gutterFieldsFor,
  hasAnyFieldOf,
  hasLiveChildren,
  bodyVisible,
  journalDate,
  journalDateLabel,
  shiftJournalDate,
  locate,
  relationsTo,
  locateOf,
  noteSourceCellsOf,
  refSourcesOf,
  statusIconOf,
  displayDeriveOf,
  displayNameOf,
  liveRollupFace,
  rowStyleMetaOf,
  listDepthAt,
  blockLabel,
  primaryAliasOf,
  tagIdsOf,
  mergeTagOrder,
  resolveTagIds,
  makeDyeResolver,
  resolveRef,
  resolveEmbed,
  embedRefOf,
  isAutoMirrorAliasRoot,
  isDeleted,
  isQueryBlock,
  walkForest,
  type Block,
  type DeriveStamp,
  type BelowFields,
  type FoldState,
  type GutterField,
  type NoteSourceCell,
  type RefView,
  type RowDerive,
  type ShellCol,
  type VisibleRow,
  blockTypeOf,
  CODE_TYPE,
  DIVIDER_TYPE,
  MATH_TYPE,
  coverConfigOf,
  automaticCoverPropOf,
  isJournalBlock,
  mountsAllowedFor,
  DEFAULT_BLOCK_TYPE,
  isPropDefBlock,
} from '../../core/index.ts'
import { refreshCrumbTips } from '../crumb.ts'
import { type GroupHead } from '../../core/model/model.ts'
import { linePlaceholderOf, nameRowHidden } from '../../core/relations/ref.ts'
import { assetNameKindOf } from '../asset-views.ts'
import { isEmptyContent, plainText } from '../../core/model/runs.ts'
import { createIcon, renderIcon } from '../icons.ts'
import { HeightCache } from './height-cache.ts'
import { RowHeightIndex } from './height-index.ts'
import type { PortBox } from '../scroll-port.ts'
import { answersBelow } from '../../core/cards/card.ts'
import { clozeOf } from '../../core/model/runs.ts'
import { whenRowsStill } from '../row-motion.ts'
import { needsRecenterWindow, windowAroundRow } from './virtual-window.ts'
import { citeChipOf } from '../../core/views/cite-chip.ts'
import { t } from '../../core/infra/msg.ts'
import { appendTouchesExisting } from './append-guard.ts'
import { LayoutEpoch } from './layout-epoch.ts'
import { refTargetLoader } from './ref-target-load.ts'
import {
  JOURNAL_SECTION_GAP_H,
  appendJournalSectionGaps,
  journalSectionGaps,
  type JournalSectionGaps,
} from './journal-section.ts'
import { appendRowMeta, cardScopeRows, rowMetaOf, sectionTailByRoot } from './row-meta.ts'
import { assetRefView, assetViewOf, markAssetMissing } from '../asset-views.ts'
import { makeCardBadgeEl, syncCardChip } from './card-badge.ts'
import { numberClozes } from './card-ops.ts'
import { LINE_H, SHELL_SECTION_HEIGHT, fillBlockText, inlineBodyKind, inlineDescription, isReadonlyBlock, makeBlockEl, makeCaretAnchor, makeConflictBadgeEl, makeInsertMark, makeRefBadgeEl, makeTagsEl, quoteCtxOf, rowHasEmbedViewBody, rowHasInlineViewBody, rowMarkerMetaOf, visibleRowHeight } from './block-dom.ts'
import { subjectRelationKey, subjectRelationsOf, syncSubjectRelations } from './subject-relations.ts'
import { applyTagChipColor, makeRunEl } from './run-dom.ts'
import { refreshMarkerIdentity } from './marker.ts'
import { rowFlowEl, rowTagsEl, rowTxEl } from './row-dom.ts'
import { coverRowHeightOf, previewCoverImageIn, type CoverDomHooks } from './cover-dom.ts'
import { coverDisplayForView } from './cover-preview.ts'
import { spanAt, offsetAtPoint, rangeAtSpan, paintHits, clearHits } from './hit-paint.ts'
import type { AnnoHitSpan } from './anno-hover.ts'
import { inputSession } from './input-session.ts'
import { plateRows } from './row-plate.ts'
import type { BlockEditor } from './editor.ts'
import { entriesOf } from '../../core/sync/conflicts.ts'
import { KeyedNodes, syncChildren } from '../reconcile.ts'
import { tagHasFields, tagChipColor, tagChipIcon, makeTaggedChip, withTagActions, wireTagChipDrag } from './field-affordance.ts'

/**
 * **行上「有/没有就得换一种结构」的件**：锚点旧行换回时的壳判据。
 *
 * 只列**身体/管理档宿主**——它们「出现」意味着这一行多了一块内容，旧行必须让位。
 * 不列折叠键、行首头：那两类是行的装饰/上下文，变化不该让锚点行连同里面的
 * 编辑岛一起被换掉（T226：镜像宿主行要原样保留、光标才留得住）。
 * 文本与普通属性由行内逐节点换，不靠整行换回。
 */
/** 未量过的段尾挂载区按折叠摘要一行占位（24 顶距 + 6×2 内距 + 小字行；量到后换实测） */
const SECTION_MOUNT_ESTIMATE_H = 56

/** 留用的窗口最多比该有的长出多少倍 */
const WINDOW_SLACK = 1.3

/** 全量重排前抓的「视口正看着哪一行、它距视口顶多少」；找回位置不靠裸像素 */
interface ViewportAnchor {
  blockId: string
  delta: number
  top: number
}

const ROW_CHROME_CLASSES = [
  'blk-cover',
  'blk-props-manage',
  'blk-view-body',
  'blk-embed-body',
  'blk-code-host',
  'blk-def-body',
] as const

/** 日记那一段自己有边界；写在段上，样式不必反过来用 `:has()` 问里面装着什么 */
function markJournalSec(sec: HTMLElement, head: Node | undefined): void {
  const role = head instanceof HTMLElement && head.dataset.depth === '0' ? (head.dataset.role ?? '') : ''
  if (role.split(' ').includes('journal')) sec.dataset.journal = '1'
  else delete sec.dataset.journal
}

function addJournalArrows(head: HTMLElement, tx: HTMLElement, date: string): void {
  const arrow = (step: -1 | 1): HTMLButtonElement => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'ui-btn journal-step'
    button.name = step < 0 ? 'journal-prev' : 'journal-next'
    button.contentEditable = 'false'
    const target = shiftJournalDate(date, step)
    if (target) button.dataset.journalTarget = target
    else button.disabled = true
    const label = t(step < 0 ? 'cmd.journal.prev' : 'cmd.journal.next')
    button.dataset.tip = target ? `${label} · ${target}` : label
    button.setAttribute('aria-label', button.dataset.tip)
    button.appendChild(createIcon(step < 0 ? 'arrow-left' : 'arrow-right', 'md'))
    return button
  }
  head.classList.add('journal-title')
  head.querySelector<HTMLElement>(':scope > .left')?.prepend(arrow(-1))
  const title = rowFlowEl(head) ?? tx
  tx.classList.add('ui-ellipsis')
  title.after(arrow(1))
}

/** 离屏预量一批最多占多久、最多几行 */
const OFFSCREEN_BUDGET_MS = 5
const MAX_IDLE_BATCH = 64

export class RenderOps {
  private readonly loadMissingRef: (id: string) => void
  private readonly epoch: LayoutEpoch
  private readonly mountObserver: ResizeObserver | null
  private readonly observedMountSlots = new Set<HTMLElement>()
  /** 量到过的段尾挂载区高度（按段根 id）；窗口外段之间靠它共享几何。 */
  private readonly mountHeights = new Map<string, number>()
  /** 量到过的空天段高度（按 kind:date）；空天段不是行，但仍占几何。 */
  private readonly shellHeights = new Map<string, number>()

  constructor(private readonly ed: BlockEditor) {
    this.loadMissingRef = refTargetLoader(ed)
    this.epoch = new LayoutEpoch({
      isActive: () => this.ed.virtualize && this.ed.layout === 'column',
      widthSettled: (width) => this.applyWidthChange(width),
      heightSettled: () => this.syncViewportHeight(),
      // 拖着、滑着的时候让路：这一批晚几百毫秒没人察觉，卡一帧看得见
      measureOffscreen: () => whenRowsStill(() => this.measureOffscreenBatch()),
    })
    this.mountObserver =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((entries) => {
            let changed = false
            for (const entry of entries) {
              const slot = entry.target as HTMLElement
              if (!slot.isConnected) continue
              const sec = slot.parentElement
              if (!sec || !sec.classList.contains('sec')) continue
              const one = sec.dataset.shell
                ? this.measureShellSec(sec)
                : this.measureSectionMount(sec, slot)
              if (one) changed = true
            }
            if (changed) this.refreshPlaceholderHeightsIfVirtual()
          })
  }

  /**
   * **可点导轨的祖先表**：`blockId → [祖先 id…]`（index = 层级 k）。
   *
   * ⚠️ 它对**全量可见行**算，不对 `applyWindow` 的 slice 算——否则窗口从中间开始时，
   *    第一行的祖先全丢。所以只在
   *    `renderAll` / `applyWindow` / `renderBlock` 入口重建，渲染单行时查表。
   */
  private ancestors = new Map<string, string[]>()

  /**
   * **引述组的组尾行**：与祖先表同一次全量行计算（同一份行数组就是同一代）。
   * 样式层靠 `data-quote-tail` 在组尾把竖线缩短一小段——不然相邻两组的线首尾相接，
   * 组边界的信号（面包屑、日期）会被一条贯穿线抹掉。
   */
  private quoteTails = new Set<string>()

  /**
   * **每一段（根）的尾块行**：空行也保留块标当写作落点提醒。
   * 与祖先表同一代全量行算出；行序一变就跟着换，增量路径另按它同步已挂载行。
   */
  private tailRows = new Set<string>()

  /** 这一屏已挂载的块 id（宿主 getter 转发给装配层的诊断与徽标） */
  mounted = new Set<string>()

  /**
   * 上一次渲染时每行的**外观输入签名**与**内容引用**：keyed 行对账的判据。
   * 只记非虚拟化（虚拟化仍走旧全量挂载）；签名或内容变了 ⇒ 只重建这一行。
   */
  private rowMeta = new Map<string, string>()
  private rowRefs = new Map<string, { content: unknown; props: unknown; propsJson: string }>()

  /** 段壳／空天壳／组头 chrome 的 keyed 节点池（`view/reconcile.ts` 对账原语） */
  private readonly secPool = new KeyedNodes<string, HTMLElement>()
  private readonly shellPool = new KeyedNodes<string, HTMLElement>()
  private readonly headPool = new KeyedNodes<string, HTMLElement>()

  private resetTopPools(): void {
    this.secPool.retain([])
    this.shellPool.retain([])
    this.headPool.retain([])
  }

  /** props 的值签名：props 可能被就地改（摘标签等），不能只比对象引用。 */
  private propsJsonOf(props: unknown): string {
    return JSON.stringify(props ?? null)
  }

  /**
   * 跨块派生**外观**的签名（字段定义／标签块的正文与属性）：这些变了，行上的 gutter
   * 图标、标签字段三角、颜色与名字都要重算；纯增删普通块不碰它们，行仍可原地复用。
   */
  private deriveLooksKey(): string {
    const store = this.ed.store
    const c = this.deriveLooksCache
    if (c !== null && store.matchesDeriveStamp(c.stamp)) return c.key
    const derive = this.deriveOf()
    const parts: string[] = []
    const add = (b: Block): void => {
      parts.push(`${b.id}:${JSON.stringify(b.props ?? null)}:${plainText(b.content)}`)
    }
    for (const b of derive.defs.values()) add(b)
    // RowDerive.tags 现在复用全库 byId（无别名块也可被用作标签），不能把普通空/正文块
    // 的增删签进所有行的外观。带属性的块（含父级声明）与真实被指向的目标仍是派生输入。
    for (const b of derive.tags.values()) {
      const keys = Object.keys(b.props ?? {})
      // 无名、无人引用的查询初始配置只影响自己的行/身体，不影响别处的外观。
      const localQuery = isQueryBlock(b) && isEmptyContent(b.content) &&
        keys.every((key) => key === '_query' || key === '_icon')
      if (relationsTo(store.index, b.id).length > 0 || (keys.length > 0 && !localQuery)) add(b)
    }
    parts.sort()
    const key = parts.join('|')
    this.deriveLooksCache = { stamp: store.deriveStamp(), key }
    return key
  }

  /** 行尾标签 chip 的派生外观（名字／字段三角／配色／自定义图标）：标签块改了这些，宿主行要重建。 */
  private tagChipsKey(block: Block): string {
    const ids = tagIdsOf(block)
    if (ids.length === 0) return ''
    const find = (id: string) => this.ed.store.find(id)
    const actions = this.ed.events.tagActions?.forBlock(block)
    const key = ids.map((id) => {
      const tag = find(id)
      if (!tag) return id
      return `${id}:${blockLabel(tag, find)}:${tagHasFields(tag) ? 1 : 0}:${tagChipColor(tag) ?? ''}:${tagChipIcon(tag) ?? ''}`
    }).join('|')
    return actions?.length ? key + JSON.stringify(actions) : key
  }

  /**
   * 跨块派生**呈现**的签名：行自己没变，但别处改了会让这一行的 DOM 必须重画——
   * 引用目标的解析态／名字／色／脸、露面源是否还在、摘录出处、行尾引用数与冲突数。
   * 只算这一行真正用到的派生（不是全库修订号）：普通行零引用时几乎零成本。
   */
  private crossBlockKey(block: Block): string {
    const find = (id: string) => this.ed.store.find(id)
    const parts: string[] = []
    for (const r of block.content) {
      if (r.t !== 'ref') continue
      const v = resolveRef(find, r)
      const meta = v.state === 'resolved' ? this.refMetaOf(r.to ?? '') : undefined
      parts.push(
        `r:${r.id}:${v.label}:${v.state}:${v.kind ?? ''}:${v.color ?? ''}:${v.icon ?? ''}:${v.statusIcon ?? ''}:${v.fields ? 1 : 0}:${meta?.fields ? 1 : 0}:${meta?.statusIcon ?? ''}`,
      )
    }
    const appearance = embedRefOf(block)
    if (appearance) {
      const res = resolveEmbed(block, find)
      const target = res.status === 'ok' ? res.target : find(appearance.block)
      const view = res.status === 'ok' ? res.view : appearance.view
      // 活跃镜像宿主行的 .tx 为空，标题由岛内 .mirror-title 自行订阅刷新；
      // 不把目标名编进 key：否则目标改名会触发整行替换、拆掉正在编辑/持有的镜像岛
      parts.push(
        `m:${res.status}:${view}:${appearance.block}:${target ? (isDeleted(target) ? 'd' : 'o') : 'x'}:${isAutoMirrorAliasRoot(target) ? 1 : 0}`,
      )
    }
    const cite = citeChipOf(block, this.ed.store.index)
    if (cite) parts.push(`c:${cite.blockId}:${cite.label}:${cite.context}:${cite.dangling ? 1 : 0}`)
    const refs = refSourcesOf(this.ed.badgeSourcesOf(block.id))
    if (refs.total > 0) {
      parts.push(
        `b:${refs.total}:${refs.rows.map((x) => `${x.from}:${x.count}:${x.kinds.join(',')}`).join(';')}`,
      )
    }
    const conflicts = entriesOf(block).length
    if (conflicts > 0) parts.push(`x:${conflicts}`)
    return parts.join('|')
  }

  /**
   * 这一行的渲染输入（决定 `.left`／编号／`data-has-children`／引述组尾／单块占位／
   * 折叠态／上下文与来源说明／跨块派生外观）。内容与 props 引用另记在 `rowRefs`。
   */
  /** 自动镜像页根行只在原子态（收起或无子块）画成紧凑单行；展开后按普通块行渲染 */
  private mirrorAliasCompact(r: VisibleRow): boolean {
    if (!this.ed.autoMirrorAliasRoot || r.depth !== 0 || !isAutoMirrorAliasRoot(r.block)) return false
    if (!r.hasChildren) return true
    return foldStateOf(this.ed.doc)[r.block.id] === true
  }

  private subjectLinks(block: Block) {
    const { store, events } = this.ed
    const incoming = relationsTo(store.index, block.id)
    // 工作集里已装载的块以活索引为准，避免持久层旧边让刚摘的归属复活。
    const unloaded = store.partial
      ? this.ed.badgeSourcesOf(block.id).filter((e) => e.kind === 'belongsTo' && !store.isLoaded(e.from))
      : []
    return subjectRelationsOf(
      block, (id) => store.find(id), unloaded.length ? [...incoming, ...unloaded] : incoming,
      events.subjectRelationOrder, (id) => locateOf(store.index, id)?.ranks,
      store.partial ? (id) => !store.isLoaded(id) : undefined,
    )
  }

  refreshSubjectRelations(id: string, row = this.ed.blockEl(id)): void {
    if (!row?.dataset.subjectRoot || !row.dataset.alias) return
    const { store } = this.ed
    const block = store.find(id)
    if (!block) return
    const refresh = () => this.refreshSubjectRelations(id)
    const changed = syncSubjectRelations(row, this.subjectLinks(block), {
      find: (target) => store.find(target),
      refresh,
      load: (missing) => {
        const pending = missing.filter((key) => !store.isLoaded(key))
        if (pending.length) store.ensureBlockLoaded(pending, () => {
          if (row.isConnected && pending.some((key) => store.isLoaded(key))) refresh()
        })
      },
      reorder: (side, order) => {
        const current = this.subjectLinks(block)?.[side]
        if (!current) return
        const next = mergeTagOrder(current, order)
        if (next && next.some((key, i) => key !== current[i])) this.ed.reorderSubjectRelations(id, side, next)
      },
    })
    if (changed && row.isConnected && this.ed.virtualize) this.remeasureRow(id)
  }

  private rowKey(r: VisibleRow): string {
    const id = r.block.id
    const doc = this.ed.doc
    const trail = r.depth === 0 && doc.paths !== false ? (doc.contexts?.get(id) ?? []) : []
    const context = trail
      .map((b) => `${b.id}:${plainText(b.content)}:${JSON.stringify((b.props as Record<string, unknown> | undefined)?._aliases ?? null)}`)
      .join('>')
    const note = r.depth === 0 ? (doc.rootNotes?.get(id) ?? '') : ''
    const noteSource = JSON.stringify(this.noteSourceOf(r.block, r.depth) ?? null)
    const contextBack = Boolean(this.ed.onContextBack) && r.depth === 0 && (doc.expandedRoots?.has(id) ?? false)
    const folded = foldStateOf(doc)[id] === true
    const bodyFolded = doc.bodyFolded?.[id] === true
    return [
      r.depth,
      r.hasChildren ? 1 : 0,
      r.style ?? '',
      r.headingLevel ?? 0,
      r.listDepth ?? 0,
      r.listNumber ?? 0,
      (r.listPath ?? []).join('.'),
      (this.ancestors.get(id) ?? []).join(','),
      this.quoteTails.has(id) ? 1 : 0,
      // `data-tail-row` 不进 key：它只是行的可覆写属性，`syncTailRowAttr` 就地改；
      // 放进 key 会让「在新尾块后面建一块」把旧尾块整行重建（`.sec-mount` 也被搬走）。
      this.isSubjectRoot(r) ? subjectRelationKey(this.subjectLinks(r.block), (id) => this.ed.store.find(id), this.ed.blockEl(id)) : '',
      this.isSingleJournal(r) ? 1 : 0,
      this.mirrorAliasCompact(r) ? 1 : 0,
      this.ed.mirrorIsland && r.depth === 0 ? 1 : 0,
      folded ? 1 : 0,
      bodyFolded ? 1 : 0,
      contextBack ? 1 : 0,
      context,
      note,
      noteSource,
      doc.paths === false ? 0 : 1,
      doc.displayProps?.join(',') ?? '',
      doc.noteSource === false ? 0 : 1,
      this.ed.layout,
      this.ed.presentation,
      this.ed.headingOffset,
      this.deriveLooksKey(),
      this.tagChipsKey(r.block),
      this.crossBlockKey(r.block),
    ].join('|')
  }

  private noteRowMeta(r: VisibleRow): void {
    this.rowMeta.set(r.block.id, this.rowKey(r))
    this.rowRefs.set(r.block.id, { content: r.block.content, props: r.block.props, propsJson: this.propsJsonOf(r.block.props) })
  }

  /**
   * 渲染探针（诊断用，不是产品状态）。
   *
   * `rows` 是**这一笔处理了多少行**（不是挂了多少 DOM）：虚拟化之后 DOM 只有窗口那几十个，
   * 但 `applyWindow` 仍要对全量行算占位高度——这两个数分开记，才能看出「虚拟化只省了
   * DOM、没省行投影」。只有测试面读它（`window.__qua.perf`）。
   */
  /**
   * **行派生的缓存**（定义块/标签块/父声明/选项表）。
   *
   * 这几张表只在「树形/存在」「属性」或「装载」变化时才变，**文本输入不碰它们**——
   * 逐键重扫整库（`allPropDefs` ＋ `tagsById`）是单行重画里最后两遍全库遍历。
   * 失效凭据是 store 的 `deriveStamp`（三代修订号＋索引对象身份），一份判据、不在这里拼。
   */
  private deriveCache: { stamp: DeriveStamp; derive: RowDerive } | null = null
  private deriveLooksCache: { stamp: DeriveStamp; key: string } | null = null

  /** 正文染色解析器（与 deriveCache 同一失效凭据：属性/结构/装载变了才重建） */
  private dyeCache: { stamp: DeriveStamp; of: (block: Block) => string | undefined } | null = null

  private deriveOf(): RowDerive {
    const store = this.ed.store
    const c = this.deriveCache
    if (c !== null && store.matchesDeriveStamp(c.stamp)) return c.derive
    const index = store.index
    const derive = displayDeriveOf(store.blocks, index.blocks, undefined, liveRollupFace(store))
    this.deriveCache = { stamp: store.deriveStamp(), derive }
    return derive
  }

  /**
   * 这一拍的正文染色解析器：按 `deriveStamp` 复用、内部按块记忆。
   * 每行问一次 O(1)，不逐行重走祖先链、不扫森林。
   */
  private dyeOf(): (block: Block) => string | undefined {
    const store = this.ed.store
    const c = this.dyeCache
    if (c !== null && store.matchesDeriveStamp(c.stamp)) return c.of
    const of = makeDyeResolver({
      get: (id) => store.find(id),
      parentOf: (id) => store.index.parentOf.get(id) ?? null,
    })
    this.dyeCache = { stamp: store.deriveStamp(), of }
    return of
  }

  readonly probe = {
    renderAllCalls: 0,
    renderAllRows: 0,
    renderBlockCalls: 0,
    renderRowsCalls: 0,
    renderRowsRendered: 0,
    applyWindowCalls: 0,
    applyWindowMs: 0,
    applyWindowRows: 0,
    topRowCalls: 0,
    topRowRows: 0,
    /** 离屏实测的批次数/行数（后台一次性成本，诊断用） */
    offscreenBatches: 0,
    offscreenRows: 0,
    /** 行高前缀索引重建次数 / `topRowId` 落进占位区的次数 */
    heightIndexBuilds: 0,
    topRowFallbacks: 0,
  }

  /**
   * **实测行高**：`blockId → 量到的高度`（只给「挂载过」的行记账）。
   *
   * 为什么必须有这一格：`visibleRowHeight` 是**纯估**（`LINE_H` ＋ 头 ＋ 属性行数），
   * 而正文 `.tx` 是 `pre-wrap` 且无 clamp ⇒ 长正文折行会把这一行撑高，估高对不上。
   * 实测（`checks/probe-row-height.mjs`）：一条折行块真高 107px、估 30px；文档总高
   * 虚拟化开 1709 vs 全挂载 1993。**短块估高偏 2px 恰好抵掉长块亏空**，所以总量上
   * 看不出来，只在「少数长块」时局部塌陷——滚到那一段落点才偏。
   *
   * 判据：**量到过就用实测**，没量过才退回估算。窗口外的行挂不到 DOM（量不到），
   * 所以估仍然是主路径；这张表只负责「滚过一次之后，回去的那一段高度是对的」。
   * 与既有登记（查询体／露面体估高偏小）同一条方向：按「已量过的实例」回填占位。
   *
   * ⚠️ **宽度变了必须作废**：折行数随可用宽度变，同一块在 1440 与 800 宽下高度不同。
   *    `invalidateHeights(width)` 由内容区宽度变化调（见 `editor.ts` 的 `bindWidthChange`）。
   *
   * ⚠️ **行被重画时也要作废那一格**：`renderBlock` 换掉整行 DOM 之后，表里那个数是
   *    「换之前」的。不删的话，改了正文（比如打长了一行）再滚走，占位用的还是旧高。
   */
  /**
   * **实测行高表**（判据与理由见 `./height-cache.ts` 的模块注释）。
   *
   * 这里只负责「什么时候量、量完怎么用」，表本身的存/查/作废判据在那个模块里——
   * 它是纯的，单测直接钉它（`tests/height-cache.test.ts`），不用起浏览器。
   */
  readonly heights = new HeightCache()

  /**
   * **行高前缀索引**：与可见行同一代。换窗时头/尾占位与落点都查它，
   * 不再把全量行 `slice().reduce()` 一遍（见 `./height-index.ts`）。
   *
   * 失效：`rows` 数组换代（结构/折叠/筛选）或 `propsRevision` 变（块下行行数是估算
   * 的输入）。内容改动不改估算口径——窗口内那一行的实测回填走点更新。
   */
  private heightIndex: {
    rows: readonly VisibleRow[]
    /** 行 id → 行下标（Fenwick 点更新与锚点定位用） */
    pos: Map<string, number>
    propsRev: number
    layout: string
    index: RowHeightIndex
    /** 段间留白记在段根行上（CSS 画在 `.sec`，虚拟化必须按行记账） */
    sectionGaps: JournalSectionGaps
    /** 段尾挂载区高度记在段尾行上（挂载面板接在段内容之后） */
    mountsAllowed: boolean
    tailOfRoot: Map<string, string>
    rootOfTail: Map<string, string>
    /** 空天段不是行：高度按定位记到目标行（其后的根行或最后一行）上 */
    shells: readonly ShellCol[]
    shellExtraByRow: Map<string, number>
    shellTargets: Map<string, string>
  } | null = null

  private ensureHeightIndex(): NonNullable<RenderOps['heightIndex']> {
    const rows = this.ed.rows()
    const propsRev = this.ed.store.propsRevision
    const layout = this.ed.layout
    const mountsAllowed = mountsAllowedFor(this.ed.doc.roots)
    const shells = this.ed.shells
    const c = this.heightIndex
    if (
      c !== null &&
      c.rows === rows &&
      c.propsRev === propsRev &&
      c.layout === layout &&
      c.mountsAllowed === mountsAllowed &&
      (c.shells === shells || (c.shells.length === 0 && shells.length === 0))
    ) {
      return c
    }
    /**
     * ⚠️ 建表是 **O(N) 一次性**（估算需要每行的块下行行数 ⇒ 整批 `belowOf`），
     *    但从此**不在换窗路径上**：滚动只做前缀和查询与窗口内实测的点更新。
     */
    const below = this.belowOf(rows.map((r) => r.block), this.deriveOf())
    const sectionGaps: JournalSectionGaps =
      layout === 'column' ? journalSectionGaps(rows) : { ids: new Set(), hasRoot: false }
    const pos = new Map(rows.map((r, i) => [r.block.id, i]))
    const tailOfRoot = sectionTailByRoot(rows)
    const rootOfTail = new Map<string, string>()
    if (mountsAllowed) for (const [root, tail] of tailOfRoot) rootOfTail.set(tail, root)
    const shellExtraByRow = new Map<string, number>()
    const shellTargets = new Map<string, string>()
    const lastRowId = rows[rows.length - 1]?.block.id
    for (const col of shells) {
      const key = `${col.kind}:${col.date}`
      const target = col.beforeRootId ?? lastRowId
      if (!target || !pos.has(target)) continue
      shellTargets.set(key, target)
      shellExtraByRow.set(target, (shellExtraByRow.get(target) ?? 0) + this.shellHeightOf(key))
    }
    const values = rows.map((r) => {
      const mountRoot = rootOfTail.get(r.block.id)
      return this.rowHeight(
        r,
        below,
        sectionGaps.ids.has(r.block.id),
        mountRoot !== undefined ? this.mountHeightOf(mountRoot) : 0,
        shellExtraByRow.get(r.block.id) ?? 0,
      )
    })
    this.probe.heightIndexBuilds++
    const entry = {
      rows,
      pos,
      propsRev,
      layout,
      index: new RowHeightIndex(values),
      sectionGaps,
      mountsAllowed,
      tailOfRoot,
      rootOfTail,
      shells,
      shellExtraByRow,
      shellTargets,
    }
    this.heightIndex = entry
    return entry
  }

  /** 记下这一行的实测高（`applyWindow` 挂完整窗之后量一次） */
  measureRows(ids: Iterable<string>): void {
    const hi = this.heightIndex
    // 索引必须对得上**此刻**的行数组：换过代就先不动它（下一次 ensure 会重建并读到实测表）
    const live =
      hi !== null && hi.rows === this.ed.rows() && hi.layout === this.ed.layout ? hi : null
    for (const id of ids) {
      const el = this.ed.blockEl(id)
      if (!el) continue
      /**
       * ⚠️ 只认**已挂载且未折叠**的行：`display:none` 的子树量出来是 0，
       *    记进去会把那一段的占位直接压成零高（`HeightCache.set` 自己也挡了这一条，
       *    这里再挡一次是因为「挂载了但量不到」的路径不止折叠一种）。
       */
      const h = el.getBoundingClientRect().height
      this.heights.set(id, h)
      const i = live?.pos.get(id)
      if (live && i !== undefined) {
        const mountRoot = live.mountsAllowed ? live.rootOfTail.get(id) : undefined
        live.index.set(
          i,
          h +
            (live.sectionGaps.ids.has(id) ? JOURNAL_SECTION_GAP_H : 0) +
            (mountRoot !== undefined ? this.mountHeightOf(mountRoot) : 0) +
            (live.shellExtraByRow.get(id) ?? 0),
        )
      }
    }
  }

  /** 宽度变了（或前提变了）⇒ 作废实测高与前缀索引；理由见 `HeightCache.invalidate` */
  invalidateHeights(width?: number): void {
    this.heights.invalidate(width)
    this.heightIndex = null
    this.measureQueueFor = null
    this.mountHeights.clear()
    this.shellHeights.clear()
  }

  /**
   * 换了一批根：两批里都在的那几棵，行还是原来的行，实测高接着用。
   * 整表清掉的话，列表只是重排一下，总高就会先塌成估算、再一帧帧长回来。
   */
  retainHeights(roots: readonly Block[]): void {
    const rows = new Set<string>()
    walkForest(roots, (b) => {
      rows.add(b.id)
    })
    const rootIds = new Set(roots.map((b) => b.id))
    this.heights.retain(rows)
    for (const id of this.mountHeights.keys()) if (!rootIds.has(id)) this.mountHeights.delete(id)
    this.heightIndex = null
    this.measureQueueFor = null
    this.shellHeights.clear()
  }

  /** 换虚拟化档前把当前全挂载 DOM 里量到的段尾挂载区高度带进新档 */
  captureMountedSectionMounts(): void {
    this.syncMountedSectionMounts()
  }

  private mountHeightOf(rootId: string): number {
    return this.mountHeights.get(rootId) ?? SECTION_MOUNT_ESTIMATE_H
  }

  private setSectionMountHeight(rootId: string, height: number): boolean {
    if (!Number.isFinite(height) || height < 0) return false
    const had = this.mountHeights.has(rootId)
    const old = had ? this.mountHeights.get(rootId)! : SECTION_MOUNT_ESTIMATE_H
    if (had && Math.abs(old - height) < 0.25) return false
    this.mountHeights.set(rootId, height)
    const hi = this.heightIndex
    if (!hi || !hi.mountsAllowed || !hi.tailOfRoot.has(rootId)) return false
    const pos = hi.pos.get(hi.tailOfRoot.get(rootId)!)
    if (pos === undefined) return false
    const delta = height - old
    if (delta !== 0) hi.index.set(pos, hi.index.get(pos) + delta)
    return delta !== 0
  }

  private shellHeightOf(key: string): number {
    return this.shellHeights.get(key) ?? SHELL_SECTION_HEIGHT
  }

  private setShellHeight(key: string, height: number): boolean {
    if (!Number.isFinite(height) || height < 0) return false
    const had = this.shellHeights.has(key)
    const old = had ? this.shellHeights.get(key)! : SHELL_SECTION_HEIGHT
    if (had && Math.abs(old - height) < 0.25) return false
    this.shellHeights.set(key, height)
    const hi = this.heightIndex
    if (!hi) return false
    const target = hi.shellTargets.get(key)
    if (!target) return false
    const pos = hi.pos.get(target)
    if (pos === undefined) return false
    const delta = height - old
    if (delta !== 0) {
      hi.shellExtraByRow.set(target, (hi.shellExtraByRow.get(target) ?? 0) + delta)
      hi.index.set(pos, hi.index.get(pos) + delta)
    }
    return delta !== 0
  }

  private measureShellSec(sec: HTMLElement): boolean {
    if (!sec.isConnected) return false
    const date = sec.dataset.shell ?? ''
    if (date === '') return false
    const style = getComputedStyle(sec)
    let height: number
    if (style.display !== 'contents') {
      const rect = sec.getBoundingClientRect()
      height =
        rect.height +
        (parseFloat(style.marginTop) || 0) +
        (parseFloat(style.marginBottom) || 0)
    } else {
      const children = [...sec.children].filter((c): c is HTMLElement => c instanceof HTMLElement)
      if (children.length === 0) return false
      height = Math.max(
        0,
        children[children.length - 1]!.getBoundingClientRect().bottom - children[0]!.getBoundingClientRect().top,
      )
    }
    return this.setShellHeight(`${sec.dataset.shellKind ?? ''}:${date}`, Math.max(0, height))
  }

  /**
   * 段尾挂载区是段的真实高度：从最后一个块行的底到槽底。
   * 用相邻几何而不是量 `.sec` 总高：窗口切片从段中间开始时 `.sec` 是
   * `display: contents`（矩形为 0），但槽仍是真实流内盒子。
   */
  private measureSectionMount(sec: HTMLElement, slot: HTMLElement): boolean {
    if (!slot.isConnected) return false
    const rootId = sec.dataset.sec || sec.dataset.secHost || ''
    if (rootId === '') return false
    let lastRow: HTMLElement | null = null
    for (const child of sec.children) {
      if (child instanceof HTMLElement && child.classList.contains('blk')) lastRow = child
    }
    if (!lastRow) return false
    const height = Math.max(0, slot.getBoundingClientRect().bottom - lastRow.getBoundingClientRect().bottom)
    return this.setSectionMountHeight(rootId, height)
  }

  private syncMountedSectionMounts(): void {
    this.pruneMountSlotObservers()
    let changed = false
    for (const sec of this.ed.container.querySelectorAll<HTMLElement>(':scope > .sec')) {
      if (sec.dataset.shell) {
        if (this.measureShellSec(sec)) changed = true
        continue
      }
      const slot = sec.querySelector<HTMLElement>(':scope > .sec-mount')
      if (!slot) continue
      if (this.measureSectionMount(sec, slot)) changed = true
    }
    if (changed) this.refreshPlaceholderHeightsIfVirtual()
  }

  private observeMountSlot(slot: HTMLElement): void {
    if (!this.mountObserver || this.observedMountSlots.has(slot)) return
    this.observedMountSlots.add(slot)
    this.mountObserver.observe(slot)
  }

  private pruneMountSlotObservers(): void {
    if (!this.mountObserver) return
    for (const slot of [...this.observedMountSlots]) {
      if (slot.isConnected) continue
      this.mountObserver.unobserve(slot)
      this.observedMountSlots.delete(slot)
    }
  }

  private resetMountSlotObservers(): void {
    if (!this.mountObserver) return
    for (const slot of this.observedMountSlots) this.mountObserver.unobserve(slot)
    this.observedMountSlots.clear()
  }

  private refreshPlaceholderHeightsIfVirtual(): void {
    if (!this.ed.virtualize || this.ed.layout !== 'column' || this.heightIndex === null) return
    this.refreshPlaceholderHeights()
  }

  noteViewportWidth(width: number): void {
    this.epoch.noteWidth(width)
  }

  noteViewportHeight(): void {
    this.epoch.noteHeight()
  }

  /** 编辑器卸载／切换虚拟化档时取消未提交的几何变化 */
  cancelLayout(): void {
    this.epoch.cancel()
  }

  /**
   * 宽度落定后才重算几何：按像素重算会每帧 O(N) 重建高度索引并重建窗口 DOM。
   * 这里只作废一次、重测当前已挂载行、刷新占位；窗口不够盖视口才换一次窗。
   */
  private applyWidthChange(width: number): void {
    if (!this.ed.virtualize || this.ed.layout !== 'column' || !(width > 0)) return
    this.invalidateHeights(width)
    this.syncMountedSectionMounts()
    if (!this.ed.port.shown) return
    this.measureRows(this.mounted)
    this.refreshPlaceholderHeights()
    this.syncWindowToViewport()
    this.scheduleOffscreenMeasure()
  }

  /** 竖直伸缩不改行高，只确认窗口仍盖得住新的视口高度 */
  private syncViewportHeight(): void {
    if (!this.ed.virtualize || this.ed.layout !== 'column') return
    if (this.heightIndex === null) {
      this.measureRows(this.mounted)
      this.refreshPlaceholderHeights()
    }
    this.syncWindowToViewport()
    this.scheduleOffscreenMeasure()
  }

  /** 视口顶行贴到窗口边（或下方已不够一屏）时换一次窗，保持滚动位不动 */
  private syncWindowToViewport(): void {
    if (this.ed.deferWhileComposing()) return
    const top = this.topRowId()
    if (top === null || !this.needsRecenter(top)) return
    this.ed.refreshWindow(top)
  }

  /**
   * **窗口外的行**：空闲时离屏量一遍，让「第一次打开」的总高就是对的。
   *
   * 为什么必须有这一步：`applyWindow` 只能量窗口内那几行，窗口外 33 行的占位仍按估算
   * ——一条折行块就亏 77px，几十条就是几百 px 的总高偏差（实测 284px）。用户不动手
   * 就永远看不到准的滚动条，而「滚动条长度可信」正是虚拟化档要买的东西之一。
   *
   * 做法：把行按 `LINE_H` 高的盒子挂进一个**离屏容器**（同一套 CSS、同一宽度），
   * 量完立刻拆掉。不碰真容器，所以不闪、不动滚动位、不影响焦点。
   * 分批（每批 `idleBatch` 行）＋ `requestIdleCallback`：万行文档不该在首帧后卡住。
   */
  private scheduleOffscreenMeasure(): void {
    this.epoch.scheduleOffscreen()
  }

  /**
   * 离屏测量的**待量队列**：行集合换代时建一次（O(N)），之后每批只取游标处的一段。
   * 旧写法每批都 `rows.filter(!measured)`——100k 行 × 1563 批就是 O(N²) 的空闲开销。
   */
  private measureQueue: VisibleRow[] = []
  private measureCursor = 0
  private measureQueueFor: readonly VisibleRow[] | null = null

  /** 一次空闲批次：把「还没量过」的行挂到离屏容器里量一遍，直到量完 */
  private measureOffscreenBatch(): void {
    if (!this.ed.virtualize || this.ed.layout !== 'column') return
    const rows = this.ed.rows()
    if (this.measureQueueFor !== rows) {
      /**
       * ⚠️ **预量有上限**：全量预量要替每一行建一次离屏 DOM，十万行量级实测
       * ~16ms/64 行（总共 25s 量级），与「滚动成本只跟窗口有关」直接冲突。
       * 超过上限的文档按「滚到哪量到哪」：窗口内的实测照常回填，前缀索引里的
       * 总高是估算——这是保留的已知误差，不再用后台 CPU 换。
       */
      this.measureQueue = rows.filter((r) => !this.heights.has(r.block.id)).slice(0, this.offscreenMaxRows)
      this.measureCursor = 0
      this.measureQueueFor = rows
    }
    if (this.measureCursor >= this.measureQueue.length) return
    // 行宽由编辑器盒子决定；滚动容器还带左右内边距，拿它当宽度会系统性少折行
    const width = this.ed.container.getBoundingClientRect().width
    if (width <= 0) return
    const slice = this.measureQueue.slice(this.measureCursor, this.measureCursor + this.idleBatch)
    this.measureCursor += slice.length
    /**
     * 屏上的行**就地量**，绝不另造一份：行身体（代码岛、露面镜像、嵌入视图）按块缓存、
     * 只有一份，离屏再造一行就把它从可见行里搬走了——刚插入、正在写的代码块当场被清空，
     * 焦点掉到 body，接着打的字全丢。
     */
    const batch: VisibleRow[] = []
    const onScreen: string[] = []
    const shown = new Set(this.ed.ownRowEls().map((el) => el.dataset.blockId))
    for (const r of slice) {
      if (shown.has(r.block.id)) onScreen.push(r.block.id)
      // 为量一个高把整张看板、整个镜像建出来，比滚到它时再量贵几百倍；先用估算
      else if (!this.hasLiveBody(r)) batch.push(r)
    }
    this.measureRows(onScreen)
    if (batch.length === 0) {
      this.refreshPlaceholderHeights()
      if (this.measureCursor < this.measureQueue.length) this.scheduleOffscreenMeasure()
      return
    }
    const began = performance.now()
    const host = document.createElement('div')
    /**
     * ⚠️ **必须同时带上 id 与类名**：行高的来源不只是 `.blk` 自己的 CSS——
     *    `#editor[data-layout='column'] .sec:has(> .blk[...journal])` 这类规则按
     *    **父链**选，缺了 `#editor` 与 `.sec`，日记段就量少了段间留白
     *    （实测：46 行累加 1296 vs 真 1376，差 80px 全是段间距）。
     */
    host.id = this.ed.container.id
    host.className = this.ed.container.className
    for (const attr of this.ed.container.attributes) {
      if (attr.name.startsWith('data-') && attr.name !== 'data-caret') host.setAttribute(attr.name, attr.value)
    }
    /**
     * ⚠️ 必须是**同一宽度**：折行数由可用宽度决定，换个宽度量出来的高就是错的。
     *    同时要 `position:absolute` ＋ 不可见，否则它会挤动真文档。
     */
    host.style.cssText = `position:absolute;left:-99999px;top:0;width:${width}px;visibility:hidden;pointer-events:none;`
    /**
     * 行必须包进 `.sec`：段是**几何的一层**（段间留白住在它上面），
     * 直接挂成 `#editor` 的子节点会丢掉那部分高度。
     */
    const sec = document.createElement('div')
    sec.className = 'sec'
    sec.dataset.sec = ''
    host.appendChild(sec)
    this.probe.offscreenBatches++
    this.probe.offscreenRows += batch.length
    // 与在线渲染同一条批级路径：扫库一次、单块判据一次
    const batchBlocks = batch.map((r) => r.block)
    const derive = this.deriveOf()
    const gutters = gutterFieldsFor(batchBlocks, this.ed.store.blocks, derive)
    const below = this.belowOf(batchBlocks, derive)
    const made: { id: string; el: HTMLElement }[] = []
    /**
     * ⚠️ **必须绕开 `makePlaceholderFor`**：那是同构重装给 `rebuildWith` 用的钩子，
     *    一旦有值，`makeBlockEl` 会返回一个**空占位节点**而不是真行——量出来是 0。
     *    离屏测量要的是真行。
     */
    const savedHook = this.makePlaceholderFor
    this.makePlaceholderFor = null
    try {
      for (const r of batch) {
        const el = this.makeBlockEl(r, gutters.get(r.block.id), below.get(r.block.id), false)
        sec.appendChild(el)
        made.push({ id: r.block.id, el })
      }
    } finally {
      this.makePlaceholderFor = savedHook
    }
    document.body.appendChild(host)
    const hi = this.heightIndex
    const live = hi !== null && hi.rows === rows && hi.layout === this.ed.layout ? hi : null
    for (const { id, el } of made) {
      const h = el.getBoundingClientRect().height
      this.heights.set(id, h)
      // 实测值点更新进前缀索引（O(log N)），占位随即可用前缀和重写
      const i = live?.pos.get(id)
      if (live && i !== undefined) {
        const mountRoot = live.mountsAllowed ? live.rootOfTail.get(id) : undefined
        live.index.set(
          i,
          h +
            (live.sectionGaps.ids.has(id) ? JOURNAL_SECTION_GAP_H : 0) +
            (mountRoot !== undefined ? this.mountHeightOf(mountRoot) : 0) +
            (live.shellExtraByRow.get(id) ?? 0),
        )
      }
    }
    host.remove()
    this.tuneIdleBatch(batch.length, performance.now() - began)
    /**
     * 量完要**回写占位**：头尾那两个 `.ph` 的高度是按旧表算的，不回写就还是旧数。
     * 只改样式高度，不重挂 DOM（不闪、不动滚动位）。
     */
    this.refreshPlaceholderHeights()
    if (this.measureCursor < this.measureQueue.length) this.scheduleOffscreenMeasure()
  }

  /** 按当前（可能刚更新过的）前缀索引重写头尾占位的高度 */
  private refreshPlaceholderHeights(): void {
    const rows = this.ed.rows()
    if (rows.length === 0) return
    const heights = this.ensureHeightIndex()
    const head = this.ed.container.querySelector<HTMLElement>('.ph[data-ph="head"]')
    const tail = this.ed.container.querySelector<HTMLElement>('.ph[data-ph="tail"]')
    const anchor = head || tail ? this.captureViewportAnchor() : null
    if (head && this.winFrom > 0) head.style.height = `${heights.index.prefix(this.winFrom)}px`
    if (tail && this.winTo < rows.length) {
      tail.style.height = `${heights.index.total - heights.index.prefix(this.winTo)}px`
    }
    // 后台量到窗口外的行会改头占位高度；头占位在视口上方，不改滚位正在看的行会自己漂走
    this.restoreViewportAnchor(anchor)
  }

  /**
   * 一次空闲批次量多少行，按上一批的耗时调：一行正文与一行带查询结果的块差几十倍，
   * 按行数定死，内容一重「空闲时」的活就占掉好几帧。
   */
  private idleBatch = 16
  private tuneIdleBatch(rows: number, ms: number): void {
    const fit = ms > 0 ? Math.floor((rows * OFFSCREEN_BUDGET_MS) / ms) : MAX_IDLE_BATCH
    this.idleBatch = Math.max(1, Math.min(MAX_IDLE_BATCH, this.idleBatch * 2, fit))
  }
  /** 每份文档最多预量多少行（超过就按「滚到哪量到哪」，见 `measureOffscreenBatch`） */
  private readonly offscreenMaxRows = 2000

  /** 这一行的高度不再可信（DOM 被换掉）：只删这一格，不动其余 */
  forgetHeight(id: string): void {
    this.heights.forget(id)
  }

  /**
   * 一行**内容形状**变了但 DOM 没换（代码块折行开关）：作废这一行的实测高，
   * 立刻重测并回写头尾占位。
   *
   * 不重画行是有意的：重画会把正在输入的那台 CM6 摘下来，光标与撤销栈全丢；
   * 折行只改这一行的高度，占位跟上就够。
   */
  remeasureRow(id: string): void {
    this.forgetHeight(id)
    this.measureRows([id])
    this.refreshPlaceholderHeights()
  }

  /**
   * 给**光标所在行**打 `data-caret="1"`。
   *
   * 为什么需要它：空块的占位符是 `::before` 生成内容（`data-ph`），浏览器把光标放在
   * 它**之后** ⇒ 用户看到「空块|」——像是「空块」两字是正文（2026-10-20 用户实机指出）。
   * 有了这个标记，CSS 就能在**这一行有光标时**把占位符藏掉（`.blk[data-caret] .tx[data-ph]::before`）。
   *
   * ⚠️ **判据是「这一行有活光标」**：`sel` 是光标**记忆**，焦点离开编辑器后仍然留着
   *    （命令还要用最后落点）。只读记忆会让空标题的占位被 CSS 一直藏住——焦点离开也不恢复
   *    （用户报「折叠的代码块，点进标题再点走，代码首行不回来」）。`ownFocus()` 已经把
   *    「焦点在本视图自己的行上」与「焦点在里层编辑岛/按钮上」分开，所以这里不是猜焦点。
   *
   * ⚠️ 只在**块 id 变了**时才动 DOM：`selectionchange` 在打字时很密，逐个块删属性会掉帧。
   */
  private caretMarks = ''

  /** 本实例的备注标记画笔 key（每台编辑器一份，互不覆盖；dispose 时摘掉） */
  private readonly annoKey = `anno-mark-${Math.random().toString(36).slice(2)}`
  /** hover 命中那一段的加深画笔（AnnoHover 回报驱动；与常显层分 key 才能两档样式） */
  private readonly annoHotKey = `anno-mark-hot-${Math.random().toString(36).slice(2)}`
  private annoPaintQueued = false
  /**
   * 活跃备注区间（与画层**同源**：paintAnnoMarks 每次重画时顺手缓存）。
   * hover 命中判定读它——判定与画亮的是同一处，两份口径必然漂。
   */
  /** 宿主经 getter 读（AnnoHover 闭包与装配层） */
  annoSpans: ReadonlyMap<string, readonly AnnoHitSpan[]> = new Map()

  /**
   * 折叠态的签名。折叠标志（行的 `data-collapsed`、身体的 `data-folded`）是**构造期**
   * 写进行元素的——保留行原样换回时带的是旧标志，所以只在「折叠态与上次渲染一致」时
   * 才允许保留；变了的这次（折一下／展开一组）整体退回全量重建。
   */
  private renderedFoldSig = ''
  private foldSig(): string {
    /**
     * **两张表都要进签名**：`folded`（整片收起）与 `bodyFolded`（只收身体）都会
     * 写进构造期的行标志与身体的 `data-folded`，只算一张就会让另一张的变更
     * 被「保留行原样换回」吞掉（点了行头按钮，行元素换回来还是旧态）。
     */
    const join = (t: FoldState | undefined): string =>
      Object.keys(t ?? {})
        .filter((k) => t![k] === true)
        .sort()
        .join(',')
    return `${join(foldStateOf(this.ed.doc))}|${join(this.ed.doc.bodyFolded)}`
  }

  /** 折叠标志被**就地**重画过（`paintFold`，不重建 DOM）⇒ DOM 与折叠态重新一致 */
  noteFoldPainted(): void {
    this.renderedFoldSig = this.foldSig()
  }

  /**
   * 上次渲染时**事件表接上了没有**。编辑器构造时就渲染首帧，而事件表是装配层
   * 之后才赋上的——「接上后再重画一次」是身体能画出来的唯一路径。那次重画
   * 模型没变，修订号看不见它；保留行把它变成空操作，身体就永远是破态壳。
   * 所以事件表的有无也参与保留判据：与上次渲染不一致 ⇒ 整体重建。
   */
  private renderedWithEvents = false
  private eventsPresent(): boolean {
    const ev = this.ed.events
    return Boolean(ev && (ev.viewBody || ev.automationBody || ev.embedBody || ev.codeBody || ev.assetBody || ev.mathBody || ev.propsLine || ev.assetView))
  }

  /**
   * 上次渲染用的**那份 doc**。装载形状（roots／paths／contexts／rootNotes／expandedRoots）
   * 都是行渲染的输入，却不是 store 变更——修订号看不见它们；`loadPage`／派生栏重配
   * 换的是新 doc 对象，同一性对账最便宜也最不会漏。
   */
  private renderedDoc: object | null = null

  /**
   * **把旧 DOM 里能对上 id 的行摘下来留用**；`null` ＝ 这一次不值得保留（退回全量重建）。
   *
   * 判据五条，任何一条不满足都整体放弃（不做「部分保留」——那要回答「哪几行深拷才对」，
   * 退化成逐行 diff，正是这条快路要躲开的复杂度）：
   *   · **新装载的行 id 全是旧 DOM 里有的**（刷新查询／对齐数据的典型形状：成员同、
   *     顺序同或近似）。新行一出现就说明成员变了，重建只多不少地覆盖它；
   *   · 行数对得上（防「同 id 不同位置」的树重构被误保留——depth/gutter 会全错）；
   *   · 没有虚拟化窗口（窗口切片行的 `data-depth` 属于窗口形状，不是全集形状）；
   *   · **id 无重复**（同一块在同一视图里出现两行——露面／镜像——时，保留表按 id 只
   *     认领得到一份元素，两个占位会抢同一个节点，重建把它们塌成一份；多实例只有
   *     全量重建的「逐行各建各的」天然支持）；
   *   · **折叠态与上次渲染一致**（签名见 `renderedFoldSig`）。
   *
   * 保留的行**连子树一起**（embed 身体、里层编辑岛、选中漆层都在行上）——这正是
   * 「不闪」的全部来源：那些行根本没被重建过。
   */
  private holdRows(): Map<string, { el: HTMLElement; depth: number }> | null {
    if (this.ed.virtualize && this.ed.layout === 'column') return null
    if (this.foldSig() !== this.renderedFoldSig) return null
    if (this.eventsPresent() !== this.renderedWithEvents) return null
    if (this.ed.doc !== this.renderedDoc) return null
    const rev = String(this.ed.store.revision)
    const rows = this.ed.rows()
    if (rows.length === 0) return null
    const kept = new Map<string, { el: HTMLElement; depth: number }>()
    for (const r of rows) {
      const el = this.ed.blockEl(r.block.id)
      if (!el) return null
      if (el.dataset.depth !== String(r.depth)) return null
      // 这行画下之后模型动过（内容／属性／结构——连打字也算）⇒ 行上的派生物
      // （块标、关闭态标记、chips、属性行）都可能是旧的。一票否决，整体重建。
      if (el.dataset.rev !== rev) return null
      kept.set(r.block.id, { el, depth: r.depth })
    }
    if (kept.size !== rows.length) return null
    return kept
  }

  /**
   * **带着保留行重建**：搭新的段结构（占位行先挂），再把旧行 `replaceWith` 归位。
   *
   * 归位是「整棵子树换入」：保留行从不需要重新渲染，`makeBlockEl` 只服务新出现的行。
   * 焦点与选区跟着 DOM 走（节点没换就不用抢）；`mounted`/祖先表/光标标记按重装后的
   * 形状重建（与全量重建同口径）。
   */
  private rebuildWith(kept: Map<string, { el: HTMLElement; depth: number }>): void {
    const detached = new Map<string, HTMLElement>()
    for (const [id, { el }] of kept) {
      el.remove()
      detached.set(id, el)
    }
    // 占位重建：保留行先以空节点占位（占位决定它在段里的位置），随后原样换入
    const rows = this.ed.rows()
    const placeholders = new Map<string, HTMLElement>()
    this.resetMountSlotObservers()
    this.ed.container.textContent = ''
    this.resetTopPools()
    this.ed.resetRowEls()
    this.mounted.clear()
    this.rebuildAncestors()
    this.caretMarks = ''
    const all = rows
    this.winFrom = 0
    this.winTo = all.length
    const savedMake = this.makePlaceholderFor
    this.makePlaceholderFor = (r) => {
      const old = detached.get(r.block.id)
      if (old) {
        placeholders.set(r.block.id, old)
        const ph = document.createElement('div')
        ph.dataset.keepId = r.block.id
        return ph
      }
      return null
    }
    try {
      this.renderRows(all)
    } finally {
      this.makePlaceholderFor = savedMake
    }
    for (const id of placeholders.keys()) {
      const el = detached.get(id)
      const fresh = this.ed.container.querySelector<HTMLElement>(`[data-keep-id="${CSS.escape(id)}"]`)
      if (!el || !fresh) {
        this.ed.dropRowEl(id)
        continue
      }
      fresh.replaceWith(el)
      this.ed.setRowEl(id, el)
    }
    /**
     * **把保留行的身体接回去**。`renderAll` 开头的 `disposeAll` 对身体是「延后一拍拆」：
     * 全量重建靠 `makeBlockEl` 的身体回调**在同一任务里重新 open** 取消拆卸；保留行走
     * 占位捷径、没人 open ⇒ 下一拍真拆——查询体／属性投影／嵌入体整片失联（折叠后查询面板
     * 不见、刷新后条件树空白、标签属性卡不再跟着 store 刷新都是它）。照同一套回调接回：
     * 缓存型的身体原样搬回（冻结结果与滚动位置还在），非缓存型的重挂一份新的。
     * 只碰归位成功的保留行（新画的行已经由 `renderRows` 挂过，再挂就是双份）。
     */
    for (const [id, { el }] of kept) {
      if (this.ed.blockEl(id) !== el) continue
      if (this.ed.embeds.isPinned(id)) continue
      const block = this.ed.store.find(id)
      if (!block) continue
      this.attachInlineBody(block, el)
      const embedShell = el.querySelector<HTMLElement>('.blk-embed-body[data-embed-body-for]')
      if (embedShell && this.ed.events.embedBody) this.ed.embeds.attach(block, embedShell)
      // 代码岛的身体也要接回：漏了它，`disposeAll` 的延后一拍会把 CM6 真拆掉
      // ——行还在、标题还在、语言徽章还在，就是代码面空了（不可见，不报错）。
      const codeHost = el.querySelector<HTMLElement>('.blk-code-host[data-code-body-for]')
      if (codeHost && codeHost.dataset.folded !== '1' && this.ed.events.codeBody) {
        this.ed.embeds.attachCodeBody(block, codeHost)
      }
      // 数学身体也要接回：没有实例、没有 dispose，但保留行不重画时也要重贴一次
      const mathHost = el.querySelector<HTMLElement>(':scope > .blk-math-body[data-math-body-for]')
      if (mathHost && mathHost.dataset.folded !== '1' && this.ed.events.mathBody) {
        this.ed.events.mathBody(block, mathHost)
      }
      // 管理档同理（主体根行的属性不是身体，回收却同一张表）：漏接的话它会在
      // 保留行重画后的下一拍被真拆掉——行还在，值段与声明段整片消失
      const manageHost = el.querySelector<HTMLElement>(':scope > .blk-props-manage')
      if (manageHost && this.ed.events.manageProps) this.ed.embeds.attachManageProps(block, manageHost)
    }
    this.mounted = new Set([...kept.keys()].filter((id) => Boolean(this.ed.blockEl(id))))
    this.markCaret()
    this.ed.bsel.paintBlockSel()
    this.ed.events.mounted?.()
    this.renderedFoldSig = this.foldSig()
    this.renderedWithEvents = this.eventsPresent()
    this.renderedDoc = this.ed.doc
  }

  /** `rebuildWith` 给 `renderRows` 的占位钩子：返回 `null` ＝ 按普通行画 */
  private makePlaceholderFor: ((r: VisibleRow) => HTMLElement | null) | null = null

  /**
   * **追加根的增量渲染**：只给新增行建 DOM，旧行的节点、签名与尾标原样不动。
   *
   * 返回 false ＝ 当前形状不适合增量（虚拟化／筛选／壳／组头／新块牵动已装行的引用
   * 或身份），调用方退回整页。判据全部是「旧行会不会因此变样」——变了就不该省。
   */
  appendRows(prevDoc: object, added: readonly VisibleRow[], roots: readonly Block[]): boolean {
    if (this.ed.virtualize) return this.appendRowsVirtual(prevDoc, added, roots)
    this.markRenderSettling()
    if (this.renderedDoc !== prevDoc) return false
    if (this.foldSig() !== this.renderedFoldSig) return false
    if (this.eventsPresent() !== this.renderedWithEvents) return false
    if (this.ed.layout !== 'column') return false
    if (this.ed.shells.length > 0) return false
    if ((this.ed.doc.groupHeads?.length ?? 0) > 0) return false
    if (added.length === 0) return false
    const addedIds = new Set<string>()
    for (const r of added) {
      const id = r.block.id
      if (addedIds.has(id) || this.ed.blockEl(id)) return false
      addedIds.add(id)
    }
    if (appendTouchesExisting(this.ed.store.index, roots)) return false
    this.appendDerivedRows(added)
    this.renderRows(added)
    this.ancestorsRows = null
    this.winFrom = 0
    this.winTo = this.ed.rows().length
    this.renderedDoc = this.ed.doc
    this.renderedFoldSig = this.foldSig()
    this.renderedWithEvents = this.eventsPresent()
    for (const r of added) {
      const el = this.ed.blockEl(r.block.id)
      if (!el) continue
      this.mounted.add(r.block.id)
      if (this.tailRows.has(r.block.id)) el.dataset.tailRow = '1'
      else delete el.dataset.tailRow
    }
    // 新行不可能已在块选区里：选区漆层只覆盖旧行、原样不动，不扫全屏 .blk
    // 备注画层是叠加在全文上的：新行没带区间锚就不必重走全屏；带了才重画一次
    if (added.some((r) => (r.block.annos?.length ?? 0) > 0)) this.paintAnnoMarks()
    this.ed.events.mounted?.(roots.map((b) => b.id))
    return true
  }

  /** 虚拟化下的追加：窗口里的行原样不动，只把新行记进高度索引并续上尾占位 */
  private appendRowsVirtual(prevDoc: object, added: readonly VisibleRow[], roots: readonly Block[]): boolean {
    this.markRenderSettling()
    if (this.ed.layout !== 'column') return false
    if (this.renderedDoc !== prevDoc) return false
    if (this.foldSig() !== this.renderedFoldSig) return false
    if (this.eventsPresent() !== this.renderedWithEvents) return false
    if (this.ed.shells.length > 0) return false
    if ((this.ed.doc.groupHeads?.length ?? 0) > 0) return false
    if (added.length === 0) return false
    const rows = this.ed.rows()
    const oldCount = rows.length - added.length
    if (oldCount < 0 || this.winTo <= 0 || this.winTo > oldCount) return false
    for (let i = 0; i < added.length; i++) if (rows[oldCount + i] !== added[i]) return false
    const addedIds = new Set<string>()
    for (const r of added) {
      const id = r.block.id
      if (addedIds.has(id) || this.ed.blockEl(id)) return false
      addedIds.add(id)
    }
    const touchesExisting = appendTouchesExisting(this.ed.store.index, roots)
    this.appendDerivedRows(added)
    const hi = this.heightIndex
    if (
      hi !== null &&
      hi.rows.length === oldCount &&
      hi.propsRev === this.ed.store.propsRevision &&
      hi.layout === this.ed.layout &&
      hi.mountsAllowed === mountsAllowedFor(this.ed.doc.roots) &&
      hi.shells.length === 0
    ) {
      const below = this.belowOf(added.map((r) => r.block), this.deriveOf())
      const addedGaps =
        this.ed.layout === 'column' ? appendJournalSectionGaps(hi.sectionGaps, added) : new Set<string>()
      const addedTails = sectionTailByRoot(added)
      const addedRootByTail = new Map<string, string>()
      if (hi.mountsAllowed) for (const [root, tail] of addedTails) addedRootByTail.set(tail, root)
      hi.index.append(
        added.map((r) => {
          const mountRoot = addedRootByTail.get(r.block.id)
          return this.rowHeight(
            r,
            below,
            addedGaps.has(r.block.id),
            mountRoot !== undefined ? this.mountHeightOf(mountRoot) : 0,
          )
        }),
      )
      for (const [root, tail] of addedTails) {
        hi.tailOfRoot.set(root, tail)
        if (hi.mountsAllowed) hi.rootOfTail.set(tail, root)
      }
      hi.rows = rows
      hi.shells = this.ed.shells
      for (let i = 0; i < added.length; i++) hi.pos.set(rows[oldCount + i]!.block.id, oldCount + i)
    } else if (hi !== null) {
      this.heightIndex = null
    }
    this.ancestorsRows = rows
    this.renderedDoc = this.ed.doc
    this.renderedFoldSig = this.foldSig()
    this.renderedWithEvents = this.eventsPresent()
    if (touchesExisting) {
      this.ed.refreshWindow(this.topRowId() ?? undefined)
      if (added.some((r) => (r.block.annos?.length ?? 0) > 0)) this.paintAnnoMarks()
      return true
    }
    const heights = this.ensureHeightIndex()
    const tailCount = rows.length - this.winTo
    const tailH = Math.max(0, heights.index.total - heights.index.prefix(this.winTo))
    let tailEl: HTMLElement | null = null
    for (const child of this.ed.container.children) {
      if (child instanceof HTMLElement && child.classList.contains('ph') && child.dataset.ph === 'tail') {
        tailEl = child
        break
      }
    }
    if (tailCount > 0) {
      if (tailEl === null) {
        tailEl = this.placeholder(tailCount, 'tail', tailH)
        this.ed.container.appendChild(tailEl)
      } else {
        tailEl.dataset.count = String(tailCount)
        tailEl.style.height = `${tailH}px`
      }
    } else if (tailEl !== null) {
      tailEl.remove()
    }
    this.syncTailRowAttr()
    this.repaintOverlays()
    if (added.some((r) => (r.block.annos?.length ?? 0) > 0)) this.paintAnnoMarks()
    this.ed.events.mounted?.()
    return true
  }

  /**
   * **保留行的行内身体接回原位**（按 `inlineBodyKind` 分派，与新画的行同一份判据）。
   *
   * ⚠️ 为什么不是「看见 `.blk-view-body` 就挂视图体」：这一格装的是三种身体
   * （视图／自动化定义体／属性投影），壳是同一个。按壳判会把视图宿主挂进一个装着
   * 属性投影的壳里——同一格两张卡，标签上还会冒出只属于看法视图的
   * 「N 项 · 大纲 · 新建一行」抬头（它没有激活看法，抬头既不能切也不能数）。
   * 反过来，属性投影／自动化体的回收器只在**重新 open** 时才取消「延后一拍拆」，
   * 跳过它们会让这两种身体在保留行重画后静默失联（内容不再跟着 store 刷新）。
   */
  private attachInlineBody(block: Block, el: HTMLElement): void {
    const shell = el.querySelector<HTMLElement>(':scope > .blk-view-body[data-view-body-for]')
    if (!shell) return
    const kind = inlineBodyKind(block)
    if (kind === 'automation') this.ed.embeds.attachAutomationBody(block, shell)
    else if (kind === 'def') this.ed.embeds.attachDefBody(block, shell)
    else if (kind === 'view' && this.ed.events.viewBody) this.ed.embeds.attachViewBody(block, shell)
  }

  /**
   * **整页重画，但把输入锚点的那一行原样换回去。**
   *
   * 为什么不增量挂新行：结构变化是低频的，整页重画 + 换回一行足够便宜；增量挂载
   * 要重新回答「插在哪、兄弟位怎么挪」这整组问题——性能真不够时再换，入口不变。
   *
   * 三种「不保留」（旧行的样子已经过期，硬保留只会把界面和模型继续分叉）：
   *   · 锚点块不在新装载里（被删/移出结果集）⇒ 不保留；输入 owner 是本编辑器的话回源；
   *   · **锚点行自己被这次变化搬走了**⇒ 旧行的 `data-depth`/导轨还是旧位置的
   *     （判据见 `anchorRowUnmoved`：唯一带「旧位置」的是上次渲染的祖先链表）；
   *   · 旧行不在 DOM 里（窗口化把它收走了等）⇒ 没有可保留的东西。
   */
  renderAllPreservingAnchor(anchorId: string | null): void {
    if (!anchorId) {
      this.renderAll()
      return
    }
    const loc = locate(this.ed.doc, anchorId)
    if (!loc) {
      if (inputSession.editor === this.ed) this.ed.events.focusSource?.(anchorId)
      this.renderAll()
      return
    }
    if (!this.anchorRowUnmoved(anchorId)) {
      this.renderAll()
      return
    }
    const oldEl = this.ed.blockEl(anchorId)
    if (!oldEl) {
      this.renderAll()
      return
    }
    const before = oldEl.getBoundingClientRect()
    // 重画会把旧行从树上摘下来一瞬（`textContent = ''`）：焦点若在旧行里（里层编辑岛
    // 正在输入），那一刻就被Chrome交给 body，插回去也不会自己回来 —— 正在输入的表面
    // 不能因为别人的一次结构编辑丢焦点 ⇒ 记下来，插回后原样请回去。
    const active = document.activeElement
    const focusInside = active !== null && oldEl.contains(active)
    // 身体（里层编辑器/表格）挂在行上：重画期间既不能摘、也不能先挂一份新的
    this.ed.embeds.pin(anchorId)
    /** 壳变了、决定留下新鲜行：解钉后要把身体补挂回来（pin 期间所有 attach 都跳过） */
    let keepFresh: HTMLElement | null = null
    try {
      this.renderAll()
      if (!this.ed.blockEl(anchorId) && this.ed.virtualize) this.ed.applyWindow(anchorId)
      const fresh = this.ed.blockEl(anchorId)
      /**
       * **旧行只有在结构壳与新鲜行一致时才能换回**。
       *
       * 换回的初衷是保住焦点/滚动（不是这一行的模型不变）：正在输入的行不该因为
       * 别处一次结构编辑被换掉。但若这一行**自己**刚长出了结构件——行下管理档、
       * 定义身体、查询体、折叠键——换回旧行等于把刚长出来的那一块扔掉。表现是
       * 「新建字段后管理档/声明段一直不出现，直到下一次整页重画」。
       *
       * 壳不一致时保留新鲜行：旧行在这一刻是**结构上错的**，焦点让位给正确形状。
       */
      if (fresh && fresh !== oldEl) {
        if (this.sameRowChrome(oldEl, fresh) && this.sameRowText(oldEl, fresh)) {
          fresh.replaceWith(oldEl)
          this.ed.setRowEl(anchorId, oldEl)
          this.mounted.add(anchorId)
          if (focusInside) (active as HTMLElement).focus({ preventScroll: true })
        } else {
          keepFresh = fresh
        }
      }
    } finally {
      this.ed.embeds.unpin()
    }
    /**
     * **保留新鲜行时补挂身体/管理档**：`pin` 期间所有 attach 都跳过了（它们只保护
     * 旧行的实例）——不补的话行是新的、管理档/正文身体里是空的。
     */
    if (keepFresh) {
      const block = this.ed.store.find(anchorId)
      if (block) {
        this.attachInlineBody(block, keepFresh)
        const manageHost = keepFresh.querySelector<HTMLElement>(':scope > .blk-props-manage')
        if (manageHost && this.ed.events.manageProps) this.ed.embeds.attachManageProps(block, manageHost)
      }
    }
    this.keepInputVisible(anchorId, before, focusInside)
    // 旧行是原样换回的：光标标记与块选区漆层按换回后的 DOM 重打一遍
    this.repaintOverlays()
  }

  // renderAll 已保住视口。再追着光标行滚会把撤回补回的行高算两次。
  // 只有行内控件正持有焦点，或原本可见的输入行被挤出视口，才保它的屏幕位置。
  keepInputVisible(id: string, before: DOMRect, focusInside = false): void {
    const after = this.ed.blockEl(id)?.getBoundingClientRect()
    if (!after) return
    const delta = after.top - before.top
    if (Math.abs(delta) < 0.5) return
    const { top, bottom } = this.ed.port.box()
    const displaced = before.top >= top && before.bottom <= bottom && (after.top < top || after.bottom > bottom)
    if (focusInside || displaced) this.ed.port.scrollBy(delta)
  }

  /**
   * **两行的结构壳是否一致**（锚点旧行能不能原样换回的判据之二）。
   *
   * 只判**身体/管理档宿主**在不在（见 `ROW_CHROME_CLASSES`）：这些件出现/消失时，
   * 旧行是结构上错的。折叠键/行首头不算——它们变了也要把旧行留回来（里面的
   * 编辑岛与焦点比一次装饰更新重要）。正文内容单独由 `sameRowText` 判。
   */
  private sameRowChrome(a: HTMLElement, b: HTMLElement): boolean {
    for (const cls of ROW_CHROME_CLASSES) {
      if ((a.querySelector(`.${cls}`) !== null) !== (b.querySelector(`.${cls}`) !== null)) return false
    }
    const tagsA = rowTagsEl(a)?.innerHTML ?? ''
    const tagsB = rowTagsEl(b)?.innerHTML ?? ''
    if (tagsA !== tagsB) return false
    if (a.dataset.subjectRoot && a.querySelector(':scope > .blk-belongs')?.innerHTML !== b.querySelector(':scope > .blk-belongs')?.innerHTML) return false
    return true
  }

  /**
   * **两行的正文是否一致**（锚点旧行能不能原样换回的判据之三）。
   *
   * 换回旧行的前提是「这一行自己没变，只是别处发生了结构变化」；若同批事务
   * 改了锚点行自己的正文（划选转引用建页：宿主行文本变引用、且同笔插入新页
   * 使整批成为结构变化），旧行换回等于把刚写好的内容盖掉——模型与屏幕分叉，
   * 直到下一次整页重画才自愈（用户读到的是「转了但还是文本」）。
   *
   * 比 `.tx` 的 innerHTML：同一台渲染器画的同一份正文逐字节相同；正在输入的
   * 那一行模型与 DOM 同步、组合期结构重载又被冻结在门外，这里比对不上时
   * 留新鲜行、由 `restoreSel` 按模型选区重投影——多一次换行，不丢字。
   */
  private sameRowText(a: HTMLElement, b: HTMLElement): boolean {
    const ta = rowTxEl(a)
    const tb = rowTxEl(b)
    if (!ta || !tb) return false
    // 正文染色住在 `.tx` 的行内变量上（不在 innerHTML 里）：标签序/色变了而字没变时，
    // 只比 HTML 会把旧色留在屏上——style 一起比，不一致就留新鲜行。
    return ta.innerHTML === tb.innerHTML && ta.getAttribute('style') === tb.getAttribute('style')
  }

  /**
   * 锚点行自上次渲染以来**位置没变**才可保留旧行。
   *
   * 两份链都取**同一条投影**（`ancestorsByBlockId(rows)`，扁平行的栈算链）：
   * 一份是上次渲染算好的表（`this.ancestors`），一份是现在的模型——
   * 不直接从 `locate` 往上走，是为了躲开上下文行（trail／展开根）那种
   * 「装载顺序 ≠ 树序」的表面在两份投影之间的口径差。
   *
   * ⚠️ 为什么不能比「锚点的 parent」：`reloadStructural` 在**写入之后**才解析锚点，
   *    两边都来自同一棵新树，比出来永远相等——那道门从没拦住过（真踩过：
   *    把聚焦着的行拖进侧槽窗口，旧行带着旧 depth 换回，正文停在旧层级）。
   *
   * 表里没这行（增量 renderBlock 只换单行、不重建表之后又没整页重画过——理论上
   * 不该发生）⇒ 保守不保留：新画的行是对的，焦点丢一拍，下一击自愈。
   */
  private anchorRowUnmoved(id: string): boolean {
    const rendered = this.ancestors.get(id)
    if (!rendered) return false
    const now = ancestorsByBlockId(this.ed.rows()).get(id)
    if (!now) return false
    return rendered.length === now.length && rendered.every((x, i) => x === now[i])
  }
  /**
   * 重画这一屏。重建会清空容器、把 scrollTop 归零，所以视口位置在这里统一按锚保回；
   * `resetViewport` 只给换视图的入口（`loadPage`）用：新视图从顶部开始，不继承旧视口。
   */
  renderAll(opts: { resetViewport?: boolean } = {}): void {
    /**
     * ⚠️ **组合期不换 DOM**（见 `deferWhileComposing`）。这条是全量重排的唯一入口，
     *    守卫放在这里才覆盖得住 `loadPage`／`reloadFromStore`／各命令路径。
     */
    if (this.ed.deferWhileComposing()) return
    this.probe.renderAllCalls++
    /**
     * 常态布局先走 keyed 行对账：结构写入（增删行/段壳/组头）默认不碰未变行的 DOM。
     * 只有重复行 id、筛选空态、窗口盖不住视口这些形状才落回旧全量挂载。
     */
    if (this.reconcileRows(false, opts.resetViewport !== true)) return
    this.markRenderSettling()
    // 虚拟化单列：清空/重建全交给 applyWindow（它自己抓/还视口锚，这里不能先清 DOM）
    if (this.ed.virtualize && this.ed.layout === 'column') {
      this.rowMeta.clear()
      this.rowRefs.clear()
      this.caretMarks = ''
      this.applyWindow(undefined, { resetViewport: opts.resetViewport })
      this.renderedDoc = this.ed.doc
      this.renderedFoldSig = this.foldSig()
      this.renderedWithEvents = this.eventsPresent()
      if (this.ed.rows().length === 0 && this.ed.rowsAll().length > 0) this.paintFilterEmpty()
      return
    }
    this.withViewportAnchor(opts.resetViewport === true, () => {
      this.resetTopPools()
      this.rowMeta.clear()
      this.rowRefs.clear()
      this.ed.embeds.disposeAll()
      /**
       * **同构重装**：旧 DOM 里能对上 id 的行**原样保留**，只搭新容器再把它们归位——
       * 清空重建会让「刷新一次查询」读作「整屏白一帧再长出来」。焦点行不在保留集
       * （成员真的换了、虚拟化窗口外）⇒ 退回全量重建。
       */
      const kept = this.holdRows()
      if (kept !== null) {
        // rebuildWith 已经管完两头的行：没进新集合的在开头就摘下了，进了新集合的刚归位成活行。
        // 这里不能再拆一遍——会把它刚归位的整屏行连根拔掉（正文消失、只剩挂载区）。
        this.rebuildWith(kept)
        return
      }
      this.resetMountSlotObservers()
      this.ed.container.textContent = ''
      this.resetTopPools()
      this.ed.resetRowEls()
      this.mounted.clear()
      this.rebuildAncestors()
      // DOM 重建 ⇒ `data-caret` 全丢，缓存也失效（否则 `markCaret` 会因为「id 没变」而跳过）
      this.caretMarks = ''
      const all = this.ed.rows()
      this.probe.renderAllRows += all.length
      this.winFrom = 0
      this.winTo = all.length
      this.renderRows(all)
      if (all.length === 0 && this.ed.rowsAll().length > 0) this.paintFilterEmpty()
      this.markCaret()
      this.ed.bsel.paintBlockSel()
      this.ed.events.mounted?.()
      this.paintAnnoMarks()
      this.renderedFoldSig = this.foldSig()
      this.renderedWithEvents = this.eventsPresent()
      this.renderedDoc = this.ed.doc
    })
  }

  /**
   * 重建窗口/整页的视口不变量：进入前抓锚，结束后按锚放回；`resetViewport` 显式归零。
   * 像素回写只留 `restoreViewportAnchor` 的兜底分支（锚行已不在新窗口时）。
   */
  private withViewportAnchor(resetViewport: boolean, rebuild: (anchor: ViewportAnchor | null) => void): void {
    const anchor = resetViewport ? null : this.captureViewportAnchor()
    rebuild(anchor)
    if (resetViewport) {
      this.ed.blankArea.scrollTop = 0
      return
    }
    this.restoreViewportAnchor(anchor)
  }

  /**
   * 全量重排前的视口锚：视口顶那一行仍在新行集合里就取它（删掉的行跳过，视口
   * 仍贴在下面那行）；整段落在占位区时按同一份高度索引反查行与偏移。
   */
  private captureViewportAnchor(): ViewportAnchor | null {
    const area = this.ed.blankArea
    const { port } = this.ed
    const rows = this.ed.rows()
    if (rows.length === 0 || (port.nested && !port.shown)) return null
    const box = port.box()
    if (!this.viewportTopInPlaceholder(box)) {
      for (const el of this.ed.ownRowEls()) {
        const id = el.dataset.blockId
        if (!id || this.ed.rowPosition(id) === undefined) continue
        const rect = el.getBoundingClientRect()
        if (rect.bottom <= box.top || rect.top >= box.bottom) continue
        return { blockId: id, delta: rect.top - box.top, top: area.scrollTop }
      }
    }
    const heights = this.ensureHeightIndex()
    const y = box.top - this.ed.container.getBoundingClientRect().top
    const i = heights.index.find(y)
    const row = rows[i]
    if (!row) return null
    return { blockId: row.block.id, delta: heights.index.prefix(i) - y, top: area.scrollTop }
  }

  /** 视口顶是否落在头/尾占位里（此时按高度索引反查行，不能拿窗口里碰巧露出的行当锚） */
  private viewportTopInPlaceholder(box: PortBox): boolean {
    const first = this.ed.container.firstElementChild
    const last = this.ed.container.lastElementChild
    for (const child of first === last ? [first] : [first, last]) {
      if (!(child instanceof HTMLElement) || !child.classList.contains('ph')) continue
      const rect = child.getBoundingClientRect()
      if (rect.height > 0 && rect.top <= box.top && rect.bottom >= box.top) return true
    }
    return false
  }

  /** 把重排后的视口按锚放回原处（锚行不在窗口里才退回像素坐标兜底） */
  private restoreViewportAnchor(anchor: ViewportAnchor | null): void {
    if (anchor === null) return
    const area = this.ed.blankArea
    const el = this.ed.blockEl(anchor.blockId)
    if (el) {
      const cur = el.getBoundingClientRect().top - this.ed.port.box().top
      // 不到半像素不写：写一次滚动位就会打断正在滑的滚轮
      if (Math.abs(cur - anchor.delta) >= 0.5) this.ed.port.scrollBy(cur - anchor.delta)
      return
    }
    // 像素坐标只对自己的滚动盒子有意义；外面那层滚到哪由外面说了算
    if (this.ed.port.nested) return
    const max = Math.max(0, area.scrollHeight - area.clientHeight)
    area.scrollTop = Math.min(Math.max(0, anchor.top), max)
  }

  /**
   * 筛选把所有行藏掉时的正文空态：不是「这一页空了」，是「镜头挡住了」。
   * 两个出口：建一块继续写（新块进编辑会话保护集）／清除筛选。
   */
  private paintFilterEmpty(): void {
    const box = document.createElement('div')
    box.className = 'filter-empty'
    box.dataset.filterEmpty = '1'
    const text = document.createElement('p')
    text.textContent = t('ui.filter.emptyEditor')
    const actions = document.createElement('div')
    actions.className = 'filter-empty-actions'
    const write = document.createElement('button')
    write.type = 'button'
    write.className = 'ui-btn'
    write.textContent = t('ui.filter.emptyWrite')
    write.addEventListener('click', (e) => {
      e.stopPropagation()
      this.ed.startWritingUnderFilter()
    })
    const clear = document.createElement('button')
    clear.type = 'button'
    clear.className = 'ui-btn ui-btn--ghost'
    clear.textContent = t('ui.filter.clear')
    clear.addEventListener('click', (e) => {
      e.stopPropagation()
      this.ed.events.clearFilter?.()
    })
    actions.append(write, clear)
    box.append(text, actions)
    this.ed.container.appendChild(box)
  }

  /**
   * 把某一行滚进视口并闪一下。
   *
   * 用途：上下文展开后命中行可能在屏幕外（展开了一整页祖先）——不滚过去，
   * 用户只看到一堆无关兄弟块，会以为「点了跳到别处」。
   * ⚠️ 虚拟化时目标可能不在窗口里：先把窗口中心移到它，再取元素。
   */
  reveal(id: string): void {
    if (this.ed.virtualize && !this.ed.blockEl(id)) {
      this.applyWindow(id)
      this.ed.settleCaret()
    }
    const el = this.ed.blockEl(id)
    if (!el) return
    // 跳块走平滑滚动：viewport 级瞬跳读作「换了一屏」，眼睛跟不上路；
    // 减动效偏好直接瞬移（flash 仍承担「到了哪里」的可达性反馈）。
    // ⚠️ 只在这一个跳转点选 smooth：打字时的滚动到光标必须瞬时，不走 CSS 全局 scroll-behavior。
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' })
    const rows = plateRows(this.ed, id)
    for (const x of rows) x.dataset.flash = '1'
    window.setTimeout(() => {
      for (const x of rows) delete x.dataset.flash
    }, 900)
  }

  private readonly pulseTimers = new WeakMap<HTMLElement, number>()

  /**
   * 剪切确认：被抓进剪贴板的行**抖一下**。⌘X 不改文档（移动发生在粘贴那一刻），
   * 屏幕上什么都没变——没有这一下，用户不知道按没按上。
   * 与 `reveal` 的 flash 同一挂法：data 属性 ＋ CSS keyframes，reduced-motion 由 CSS 关
   * （那里的可达性反馈由门面退回提示，不在这层造静态替身）。
   * 只对画得上的一行抖：虚拟化时看不见的块没有「看见的确认」可给。
   */
  pulseBlocks(ids: readonly string[]): void {
    for (const id of ids) {
      const el = this.ed.blockEl(id)
      if (!el) continue
      const prev = this.pulseTimers.get(el)
      if (prev !== undefined) {
        // 上一次还没抖完：摘掉标记并强制一次样式结算，否则同名动画不会重播
        window.clearTimeout(prev)
        delete el.dataset.pulse
        void el.offsetWidth
      }
      el.dataset.pulse = '1'
      this.pulseTimers.set(el, window.setTimeout(() => {
        this.pulseTimers.delete(el)
        delete el.dataset.pulse
      }, 400))
    }
  }

  txEl(id: string): HTMLElement | null {
    return rowTxEl(this.ed.blockEl(id))
  }

  /**
   * 重建祖先表（**全量可见行**）。
   * 每个改结构的入口都要调它——导轨画的是「此刻的树」，不是「上次渲染的树」。
   */
  private rebuildAncestors(): void {
    const rows = this.ed.rows()
    /**
     * **同一份行数组不重算**：`rows()` 已经是缓存投影，数组身份就是「这一代可见行」
     * 的身份。虚拟化每换一次窗都会走到这里，而换窗不改变行集合——旧写法会把
     * O(全量行) 的祖先表重算一遍，等于把缓存省下的又花回去。
     */
    if (this.ancestorsRows === rows) return
    const meta = rowMetaOf(rows)
    this.ancestors = meta.ancestors
    this.quoteTails = meta.quoteTails
    this.tailRows = meta.tailRows
    this.ancestorsRows = rows
  }

  /**
   * 增量路径只增删/改写部分行时，把 `data-tail-row` 对齐到最新的各段尾块：
   * 新尾块可能来自没重画的旧行（下滚追加、收成单日、段边插入），旧尾块也要摘掉。
   */
  private syncTailRowAttr(): void {
    const scope = cardScopeRows(this.ed.rows())
    for (const el of this.ed.ownRowEls()) {
      const id = el.dataset.blockId ?? ''
      if (scope.has(id)) el.dataset.cardScope = '1'
      else if (el.dataset.cardScope !== undefined) delete el.dataset.cardScope
      if (id !== '' && this.tailRows.has(id)) el.dataset.tailRow = '1'
      else delete el.dataset.tailRow
      const block = this.ed.store.find(id)
      if (block && answersBelow(block)) el.dataset.cardBelow = '1'
      else if (el.dataset.cardBelow !== undefined) delete el.dataset.cardBelow
      const tx = block?.content.some((r) => clozeOf(r) !== undefined) ? rowTxEl(el) : null
      if (tx) numberClozes(tx)
      if (block) syncCardChip(el, block, () => locate(this.ed.doc, id)?.parent?.children ?? this.ed.store.blocks)
    }
  }

  private appendDerivedRows(added: readonly VisibleRow[]): void {
    appendRowMeta({ ancestors: this.ancestors, quoteTails: this.quoteTails, tailRows: this.tailRows }, added)
  }

  /** 上次算祖先表用的是哪一份行数组（缓存身份） */
  private ancestorsRows: readonly VisibleRow[] | null = null

  /**
   * **分段大纲的组头**（chrome 行）：折叠箭头 ＋ 页名 ＋ 条数。
   *
   * 它不是块也不进段模型：`contentEditable=false` 断开编辑链（与 `.sec-mount` 同一条
   * 教训——chrome 嵌在 contenteditable 容器里必须自断，否则焦点被外层宿主吃掉）。
   * 点击路由归**事件层**（`data-grp-head`）：组名（`data-grp-open`）去那一页——
   * 与块标/备注来源格同一条路由（普通＝聚焦，修饰键＝别处）；其余（箭头/空白）翻折叠，
   * 装载单位的知识不在编辑器，`onGroupActivate` 只报组键。箭头与块折叠同一族
   * （`chevron-down`，收起转 -90°，省一个图标名也留出过渡）。
   */
  private makeGroupHead(h: GroupHead): HTMLElement {
    const el = document.createElement('div')
    el.className = 'grp-head'
    // 组键（折叠路由的身份），不是锚——锚只管插位，见 GroupHead.key 的说明
    el.dataset.grpHead = h.key
    el.contentEditable = 'false'
    this.paintGroupHead(el, h)
    return el
  }

  /**
   * 段尾挂载区槽：真实段与空天壳共用同一份 DOM 契约（类名、编辑岛标记、断开可编辑链）。
   * `tailRootId` 非空才挂段尾＋（空天壳没有真实段根，不该长出插入标记）。
   */
  private makeMountSlot(tailRootId: string | null, observe = true): HTMLElement {
    const slot = document.createElement('div')
    slot.className = 'sec-mount'
    if (tailRootId !== null && this.ed.allowInsertMarks) slot.appendChild(makeInsertMark(tailRootId, 'tail'))
    slot.dataset.editIsland = '1'
    slot.contentEditable = 'false'
    if (observe) this.observeMountSlot(slot)
    return slot
  }

  /** 造一列空壳：只读日期头 ＋ 一行可点的落笔位（与真实日期行同一个视觉形状） */
  private makeShellSec(col: ShellCol): HTMLElement {
    const sec = document.createElement('div')
    sec.className = 'sec'
    sec.dataset.shell = col.date
    sec.dataset.shellKind = col.kind
    sec.dataset.journal = '1'
    const head = document.createElement('div')
    head.className = 'blk'
    head.dataset.depth = '0'
    head.style.setProperty('--depth', '0')
    head.dataset.role = 'journal'
    const left = document.createElement('span')
    left.className = 'left'
    left.contentEditable = 'false'
    left.appendChild(createIcon('calendar', 'md'))
    const headTx = document.createElement('span')
    headTx.className = 'tx'
    headTx.contentEditable = 'false'
    headTx.dataset.readonly = '1'
    headTx.dataset.ph = journalDateLabel(col.date)
    headTx.dataset.phReadonly = '1'
    head.append(left, headTx)
    if (col.kind === 'day' || col.kind === 'trash') addJournalArrows(head, headTx, col.date)
    const write = document.createElement('div')
    write.className = 'blk shell-row'
    write.dataset.depth = '1'
    write.contentEditable = 'false'
    const writeTx = document.createElement('span')
    writeTx.className = 'tx'
    writeTx.dataset.ph = t(col.kind === 'trash' ? 'ui.feed.shellTrashHint' : 'ui.feed.shellHint')
    write.appendChild(writeTx)
    sec.append(head, write, this.makeMountSlot(null))
    return sec
  }

  /**
   * 挂一列可见行。
   *
   * gutter 字段在**循环外**按整批算一次：每行各自扫库会让整屏渲染退化成 O(n²)，
   * 而这种退化不报错、只是越用越慢。
   *
   * **段物质化**：连续的行按段包进 `.sec[data-sec]`——depth 0 的行开新段。
   * `.sec` 只表达段边界，不表达层级（行在段内仍是扁平的 ＋ `data-depth`）；
   * 缺省布局下它是 `display: contents`（零几何影响），`row`/`grid` 才由 CSS 给它盒子。
   * 例外：单列流的日记段要一个盒子承载段间留白（样式层决定，装配层不区分）。
   * ⚠️ 虚拟化的窗口切片可能从段中间开始：那一段的 `.sec` 没有段根行，
   *    `data-sec` 落空串（分割线与段边插入标记依赖段根在场）；宿主 id 另记在
   *    `data-sec-host` 上，段尾挂载区仍能按段根身份挂进去。
   *
   * **段尾空槽**（`.sec-mount`）：每段末尾留一个**空的** div，装配层把「块底的挂载区」
   * 挂进去。为什么空着而不是由这里建实例：渲染是纯的，实例的生命周期要有人管
   * （哪一段展开、哪个 tab 激活），那是装配层的知识。`view/` 只交代「这儿有个位置」。
   * ⚠️ 窗口切片从段中间开始时那段没有段根行，不给段边插入标记（`.blk-insert`）；
   *    但 `.sec-mount` 槽仍发：`data-sec-host` 让装配层认得出宿主，段尾挂载区不会
   *    在滚到段尾时凭空消失。
   * ⚠️ 最后一段只有在**它完整**时才发槽（`tailComplete`）：虚拟化窗口的下边界可能切在
   *    段中间，那时这一段还在往下长，槽会被后一行挤到中间去。

  /**
   * 行的**模型父块**（`_childProps` 显示声明的来源；父不在装载窗口 ⇒ null）。
   * 渲染是按树扁平成可见行的（`VisibleRow` 没有 parent 指针），但 doc 里有——
   * 「显示跟数据走」就靠这一步把模型父链接回来（嵌入岛装的是同一棵子树 ⇒ 自动跟随）。
   */
  private parentOfRow(id: string): Block | null {
    /**
     * 父链直接从**索引的树父表**取（O(1)）：`applyWindow` 会对全量行问这一格，
     * 逐块 `locate` 是 O(N²)，一次换窗就付一次。父块必须是活的（按 id 从
     * 可见表取）——渲染中的行不可能挂在软删父块下面。
     */
    const parentId = this.ed.store.index.parentOf.get(id)
    return parentId ? (this.ed.store.index.blocks.get(parentId) ?? null) : null
  }

  /**
   * 块下行的**唯一取值入口**：视图白名单在场时，行集由它覆写（空数组＝只标题）。
   *
   * 渲染与虚拟化估高都走这一份——两处各算一遍，滚动条会系统性地与内容不符，
   * 而那种偏差不报错，只在滚到底部时露出来。大纲有块标，归 gutter 的属性由
   * gutter 画，所以这里**不** `includeGutter`（并进块下行会画两遍）。
   */
  private belowOf(blocks: readonly Block[], derive: RowDerive): Map<string, BelowFields> {
    const allowed = displayRowPropIds(this.ed.doc.displayProps)
    // 父块查询走索引表（O(1)/行），整批不再有额外遍历
    const parentOf = (id: string) => this.parentOfRow(id)
    const below = belowFieldsFor(
      blocks,
      this.ed.store.blocks,
      parentOf,
      this.ed.store.index.blocks,
      { ...(allowed !== undefined ? { wanted: allowed } : {}) },
      derive,
    )
    return constrainBelowFields(below, allowed)
  }

  /**
   * 这一批行上**真正画成块下属性行**的数据（查找的文本投影用）。
   *
   * 判据与 `makeBlockEl` 一致：接线了 `propsLine`、有值/待填可画、而且不是
   * 主体根行的管理档（同一格的两个角色互斥）。读 `belowOf` 同一份缓存派生，
   * 不另算白名单。
   */
  visiblePropsFor(blocks: readonly Block[]): Map<string, BelowFields> {
    const out = new Map<string, BelowFields>()
    if (!this.ed.events.propsLine || blocks.length === 0) return out
    const below = this.belowOf(blocks, this.deriveOf())
    for (const b of blocks) {
      const data = below.get(b.id)
      if (!data) continue
      if (this.ed.events.manageProps && this.manageSlotsOf(b.id) > 0) continue
      if (data.rows.length === 0 && data.pendingRows.length === 0) continue
      out.set(b.id, data)
    }
    return out
  }

  /**
   * 行内原子的呈现元信息：目标有没有字段、块自己的状态图标。
   *
   * 为什么住渲染层而不是 `resolveRef`：字段声明要沿标签查，而 `core/ref.ts`
   * 只看块、不持有森林。目标不在当前森林 ⇒ `undefined`，原子退回普通引用。
   * 状态图标顺手在同一趟算掉（共用本批的 derive）：闲置槽显状态的地方还有
   * 投影面，判据同源住在 `statusIconOf`，这里只做合并。
   */
  private refMetaOf(id: string): Pick<RefView, 'fields' | 'statusIcon'> | undefined {
    const find = (x: string) => this.ed.store.find(x)
    const target = find(id)
    if (!target) return undefined
    return {
      fields: hasAnyFieldOf(target, find),
      statusIcon: statusIconOf(target, this.ed.store.blocks, this.deriveOf()),
    }
  }

  private renderRows(rows: readonly VisibleRow[], tailComplete = true): void {
    this.probe.renderRowsCalls++
    this.probe.renderRowsRendered += rows.length
    const blocks = rows.map((r) => r.block)
    // 一批只扫一次库：gutter 与块下行共用同一份定义/标签/选项表
    const derive = this.deriveOf()
    const gutters = gutterFieldsFor(blocks, this.ed.store.blocks, derive)
    const below = this.belowOf(blocks, derive)
    // 「这一屏只有一块」是整批的事实：在循环外算一次，别每行走一遍树
    let sec: HTMLElement | null = null
    /** 给上一段收尾：追加那个空槽（段根不在窗口里的切片用 `data-sec-host` 认宿主） */
    const closeSec = (): void => {
      const secId = sec?.dataset.sec ?? ''
      const hostId = secId || (sec?.dataset.secHost ?? '')
      if (!sec || hostId === '') return
      // 空槽契约（编辑岛标记 / 断开可编辑链 / 段尾＋）与空天壳共用 makeMountSlot
      sec.appendChild(this.makeMountSlot(secId !== '' ? secId : null))
    }
    const groupHeads = this.ed.doc.groupHeads ?? []
    for (const r of rows) {
      if (r.depth === 0 || sec === null) {
        // 新的一段之前，先摆锚到这一段的空天段（复盘缺天／日记流里被引用未物化的天）
        if (r.depth === 0) {
          closeSec()
          for (const col of this.ed.shells) if (col.beforeRootId === r.block.id) this.ed.container.appendChild(this.makeShellSec(col))
          // 分段大纲的组头：插在这一组第一行之前（chrome，不是块——行的编辑语义一个字不变）。
          // 折叠的组没有自己的行可锚，锚到下一组的头一行 ⇒ 同一锚可以叠多颗头，按声明序插。
          for (const head of groupHeads) if (head.beforeRootId === r.block.id) this.ed.container.appendChild(this.makeGroupHead(head))
        }
        sec = document.createElement('div')
        sec.className = 'sec'
        sec.dataset.sec = r.depth === 0 ? r.block.id : ''
        if (r.depth > 0) {
          const rootId = this.ancestors.get(r.block.id)?.[0] ?? ''
          if (rootId !== '') sec.dataset.secHost = rootId
        }
        this.ed.container.appendChild(sec)
      }
      const rowEl = this.makeBlockEl(r, gutters.get(r.block.id), below.get(r.block.id))
      this.noteRowMeta(r)
      sec.appendChild(rowEl)
      if (r.depth === 0) markJournalSec(sec, rowEl)
      // 行表只收真行：占位节点没有 `data-block-id`（rebuildWith 随后会换回真行并登记）
      if (rowEl.dataset.blockId === r.block.id) this.ed.setRowEl(r.block.id, rowEl)
    }
    // 哨兵组头（`beforeRootId: ''`）：折叠组排在最后时，后面没有行可锚 ⇒ 落在文档末尾
    for (const head of groupHeads) if (head.beforeRootId === '') this.ed.container.appendChild(this.makeGroupHead(head))
    this.ed.paintRowSelection()
    if (tailComplete) closeSec()
    // 尾部空天段（单日空白/回收站、复盘缺天、日记流里被引用但还没物化的天）都追加在末尾；
    // 有后继根的壳已在上面「新的一段之前」按 beforeRootId 插好了。窗口切片没到文档尾时
    // 不挂尾部壳：它们位于未挂载行的后面，高度由尾占位吃下。
    if (tailComplete) {
      for (const col of this.ed.shells) if (col.beforeRootId === null) this.ed.container.appendChild(this.makeShellSec(col))
    }
    // ⚠️ 实测高**不在这里记**：虚拟化路径必走 `applyWindow`（它在挂完头尾占位后量一次，
    //    那才是「整窗都在 DOM 里」的时刻）；非虚拟路径根本不用占位。在这里再量一遍
    //    等于每窗两次强制布局。
  }

  /**
   * **显示名变更的即时传播**：只对已挂载行做就地补丁，不扫全库、不换行。
   *
   * 活动行/选区行/镜像标题与尾格只改标签 DOM，不动正文与选区；其余行若仅正文变了
   * （无别名块的标题），再走 `patchRowText` 原地补正文——**绝不重建整行**，否则行身体
   * （iframe/查询体/媒体体）会被搬家（父节点变了 ⇒ iframe 重新加载）。属性也变的行
   * 只把标签部分原地补好，整行外观交给随后的常规对账（`rowRefs` 不提前登记新属性）。
   */
  patchLabels(ids: readonly string[]): void {
    if (ids.length === 0 || this.ed.deferWhileComposing()) return
    for (const id of new Set(ids)) {
      const el = this.ed.blockEl(id)
      if (!el) continue
      const block = this.ed.store.find(id)
      if (!block) continue
      // 露面宿主行（镜像/投影）的可见内容在身体里的岛编辑器/视图宿主；换宿主行会拆岛
      if (el.dataset.embed === '1') continue
      const row = this.ed.rowOf(id)
      if (!row) continue
      const active = document.activeElement
      const activeInRow = active !== null && el.contains(active)
      const sel = document.getSelection()
      const selInRow = Boolean(
        sel &&
          sel.rangeCount > 0 &&
          ((sel.anchorNode !== null && el.contains(sel.anchorNode)) ||
            (sel.focusNode !== null && el.contains(sel.focusNode))),
      )
      const mirrorRow = el.querySelector(':scope > .blk-flow > .mirror-title-slot, :scope > .blk-flow > .mirror-tail-slot') !== null
      const ref = this.rowRefs.get(id)
      const propsSame = ref !== undefined && ref.propsJson === this.propsJsonOf(block.props)
      const contentSame = ref !== undefined && ref.content === block.content
      this.patchRowLabelsInPlace(el, block)
      if (activeInRow || selInRow || mirrorRow) {
        el.dataset.rev = String(this.ed.store.revision)
        // 这里只换了标签：正文/属性也变了的行不许登记成「已画好」，否则随后的行对账会把它跳过
        // （镜像里打 `1. `：记号已从模型吃掉，屏上还留着 `1.`，下一笔打字又把它写回正文）
        if (ref && contentSame && propsSame) this.noteRowMeta(row)
        continue
      }
      // 属性同变（图标/色/样式/标签等）：标签部分已原地补，外观与身体交给常规重载对账；
      // 不能提前写 rowRefs，否则随后的 reconcileRows 会把属性差异当成已画过。
      if (!propsSame) continue
      if (!contentSame && !this.patchRowText(el, row)) continue
      if (!contentSame) {
        this.forgetHeight(id)
        if (this.ed.virtualize) this.measureRows([id])
        this.syncTailRowAttr()
        this.repaintOverlays()
      }
      el.dataset.rev = String(this.ed.store.revision)
      this.noteRowMeta(row)
    }
  }

  /** 原地补丁：只改标签/引用/标签槽的 DOM，保留活动选区、镜像标题槽与岛内焦点 */
  private patchRowLabelsInPlace(el: HTMLElement, block: Block): void {
    const find = (id: string) => this.ed.store.find(id)
    const swap = (old: HTMLElement, next: HTMLElement): void => {
      for (const a of [...old.attributes]) if (!next.hasAttribute(a.name)) old.removeAttribute(a.name)
      for (const a of [...next.attributes]) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value)
      old.replaceChildren(...Array.from(next.childNodes))
    }
    if (el.dataset.inlineAlias) el.dataset.inlineAlias = inlineDescription(block)
    const aliasName = el.querySelector<HTMLElement>(':scope > .blk-alias > .blk-alias-name, :scope > .blk-flow > .blk-alias > .blk-alias-name')
    if (aliasName) {
      const name = displayNameOf(block)
      if (aliasName.textContent !== name) aliasName.textContent = name
      const tip = t('ui.alias.fullName', { name: primaryAliasOf(block) })
      if (aliasName.dataset.tip !== tip) aliasName.dataset.tip = tip
      if (el.dataset.subjectRoot) this.refreshSubjectRelations(block.id, el)
    }
    // 显式标签脸/色是块标的输入；活动行不能靠整行重画来补回来。
    const marker = el.querySelector<HTMLElement>(':scope > .left > .marker')
    const row = this.ed.rowOf(block.id)
    if (marker && row && marker.dataset.focusFor === block.id && el.dataset.embed !== '1') {
      const mirrorRoot = (this.ed.mirrorIsland && row.depth === 0) || this.mirrorAliasCompact(row)
      const meta = rowMarkerMetaOf(block, row, this.ed.headingOffset, find, mirrorRoot)
      refreshMarkerIdentity(marker, block, {
        find,
        targetId: block.id,
        ...(mirrorRoot ? { mirrorRoot: true } : {}),
        ...(meta.markerText !== undefined ? { markerText: meta.markerText } : {}),
      })
      if (meta.markerQuiet) el.dataset.markerQuiet = '1'
      else delete el.dataset.markerQuiet
    }
    // 标签槽：有则逐枚更新（保留 chip 节点与拖拽监听），无而有则补挂
    const tags = resolveTagIds(block, { get: find })
    const oldTags = rowTagsEl(el)
    if (oldTags) {
      const byId = new Map<string, HTMLElement>()
      for (const chip of oldTags.querySelectorAll<HTMLElement>(':scope > .tag-chip[data-tag-id]')) {
        byId.set(chip.dataset.tagId!, chip)
      }
      const ordered: HTMLElement[] = []
      for (const tag of tags) {
        const tid = tag.id
        const name = blockLabel(tag, find)
        let chip = byId.get(tid)
        if (!chip) {
          chip = makeTaggedChip(block.id, tag, name)
          wireTagChipDrag(chip, block.id, tid, name)
        } else {
          swap(chip, makeTaggedChip(block.id, tag, name))
        }
        applyTagChipColor(chip, tagChipColor(tag))
        ordered.push(chip)
      }
      syncChildren(oldTags, withTagActions(block, ordered, this.ed.events.tagActions))
      if (ordered.length === 0) oldTags.remove()
    } else if (tags.length > 0) {
      const fresh = makeTagsEl(block, find, (ordered) => this.ed.reorderTags(block.id, ordered), this.ed.events.tagActions)
      if (fresh) {
        const flow = el.querySelector<HTMLElement>(':scope > .blk-flow')
        if (flow) {
          const tail = flow.querySelector<HTMLElement>(':scope > .mirror-tail-slot, :scope > .mirror-tail')
          flow.insertBefore(fresh, el.dataset.inlineAlias ? rowTxEl(el) : tail)
        } else {
          const alias = el.querySelector<HTMLElement>(':scope > .blk-alias')
          if (alias) alias.appendChild(fresh)
          else el.appendChild(fresh)
        }
      }
    }
    // 行内引用原子：按当前模型重算目标名/种类/色/字段入口（atom 节点身份保留，选区不丢）
    const tx = rowTxEl(el)
    if (tx) {
      const runById = new Map<string, Block['content'][number]>()
      for (const r of block.content) {
        if (r.t === 'ref' && 'id' in r && typeof r.id === 'string') runById.set(r.id, r)
      }
      for (const atom of tx.querySelectorAll<HTMLElement>('.atom[data-atom-id]')) {
        const run = runById.get(atom.dataset.atomId ?? '')
        if (!run || run.t !== 'ref' || !run.to) continue
        const base = resolveRef(find, run)
        const meta = base.state === 'resolved' ? this.refMetaOf(run.to) : undefined
        const view = meta ? { ...base, ...meta } : base
        swap(atom, makeRunEl(run, view))
      }
    }
    // 面包屑/来源说明里的祖先名
    for (const cell of el.querySelectorAll<HTMLElement>(':scope > .blk-context [data-crumb-for]')) {
      const id = cell.dataset.crumbFor ?? ''
      const b = find(id)
      const label = cell.querySelector<HTMLElement>('.crumb-label')
      if (b && label) label.textContent = blockLabel(b, find)
    }
    const crumbContext = el.querySelector(':scope > .blk-context')
    if (crumbContext) refreshCrumbTips(crumbContext)
    for (const cell of el.querySelectorAll<HTMLElement>(':scope > .blk-context [data-note-host]')) {
      const host = find(cell.dataset.noteHost ?? '')
      if (host) {
        const label = blockLabel(host, find)
        const tip = t('ui.note.sourceTip', { label })
        if (cell.dataset.tip !== tip) cell.dataset.tip = tip
      }
    }
  }

  renderBlock(id: string, keepGutter = false, live = false): void {
    this.probe.renderBlockCalls++
    /**
     * 找块用 **store 的索引**（O(1)），不用 `locate(doc, id)`（全树 DFS）。
     * 行能不能写由 `blockEl` 守：没有 DOM 行就没有可换的东西。
     */
    const block = this.ed.store.find(id)
    const el = this.ed.blockEl(id)
    if (!block || !el) return
    /**
     * **行重画不打断行内控件的键盘焦点**：封面帧/高度手柄按下即改 `_cover`，写回会
     * 同步重画整行——不把焦点交给新行里的同一控件，方向键连按一次就丢了落点。
     */
    const activeEl = document.activeElement
    const rowFocusKey =
      activeEl instanceof HTMLElement && el.contains(activeEl) ? (activeEl.dataset.rowFocus ?? '') : ''
    /**
     * ⚠️ **组合期不重画这一行**（见 `deferWhileComposing`）。这一条比 `renderAll` 更容易踩到：
     *    属性写入（`writeProps` → `repaintBlock`）、改名传播（`renderRefSources`）、
     *    以及 `syncFromDom` 的收尾都会调到它，而它们**都不看组合期**。
     *    它换的是 `.tx` 所在的那一行 ⇒ 输入法正持有的文本节点被换掉，预编辑串当场落成正文。
     */
    if (!live && this.ed.deferWhileComposing()) return
    /**
     * 行不在这一拍的可见行里时回落到 `depthOf(doc, id)`。但**块根本不在本编辑器的
     * 装载里**（`depthOf` 返 `-1`）时绝不能硬画：`--depth = -1` 会把 padding-left 算成
     * 负数 ⇒ 行左移出界（实测：反链面板点外面失焦那一刻，子行瞬跳一下再恢复）。
     * 这种行是「正在重装载」的中间态，交给紧随其后的整页重画收口。
     */
    let row = this.ed.rowOf(id)
    if (!row) {
      const depth = depthOf(this.ed.doc, id)
      if (depth < 0) return
      const meta = rowStyleMetaOf(this.ed.doc, id)
      row = {
        block,
        depth,
        hidden: false,
        hasChildren: hasLiveChildren(block),
        ...(meta ? {
          style: meta.style,
          headingLevel: meta.headingLevel,
          listNumber: meta.listNumber,
          ...(meta.listPath ? { listPath: [...meta.listPath] } : {}),
        } : {}),
        listDepth: listDepthAt(this.ed.doc, id),
      }
    }
    /**
     * 身体有无就是「这批子块归谁画」的开关：单行重画只能换这一行，翻开关时
     * 身体先挂上、旧子块行还在（反向则身体先没了、子块行还没回来）——两遍或缺一遍
     * 要等下一次整页重画才收口，肉眼就是闪一下。没有「只换一行」的答案，升级整页。
     */
    const hadBody = el.querySelector(':scope > .blk-view-body') !== null
    if (hasLiveChildren(block) && hadBody === row.hasChildren) {
      this.renderAll()
      return
    }
    /**
     * 打字只改正文：不再为这一行造一份新 DOM 再搬回来。`.tx`、`.blk-flow`、
     * `.left`（折叠三角）、行首 `.blk-insert`（标题气口）全部原节点保留，只把
     * `.tx` 里的文本/run 与内容派生属性（占位、静默块标）更新到新值。
     * 造新行会让指针下的 hover 目标被摘下，CSS 过渡从头播一遍——就是图标闪烁。
     */
    if (keepGutter && this.patchRowText(el, row)) {
      el.dataset.rev = String(this.ed.store.revision)
      this.forgetHeight(id)
      if (this.ed.virtualize) this.measureRows([id])
      this.syncTailRowAttr()
      this.repaintOverlays()
      this.noteRowMeta(row)
      return
    }
    // 单行重画也是「一批」：gutter 与块下行共用一份扫库结果
    const derive = this.deriveOf()
    this.ed.embeds.disposeRow(id)
    const nextEl = this.makeBlockEl(
      row,
      gutterFieldsFor([row.block], this.ed.store.blocks, derive).get(row.block.id),
      this.belowOf([row.block], derive).get(row.block.id),
    )
    /**
     * 打字只改 content，gutter 的输入（属性／结构／折叠／身份）一个没变。
     * 别用 `replaceWith` 把整行摘下来重装——那样 `.left` 会先离档再回来，三角与
     * 块标的 `:hover` 淡入过渡每键从 0 重来（悬停时读作抖动）。
     * 让 `el` 一直留在文档里，只换掉 content 派生的那些子节点，`.left` 原封不动。
     * 整行重装仍留给结构变化（折叠／换类型等）——那时 gutter 真的要重画。
     */
    if (keepGutter) {
      // 内容变、外观没变：原地换正文与身体（`.left` 不离档；具体归位见 adoptRowContent）。
      this.adoptRowContent(el, nextEl)
    } else {
      el.replaceWith(nextEl)
      this.ed.setRowEl(id, nextEl)
    }
    this.markRenderSettling([keepGutter ? el : nextEl])
    // 行内控件的键盘焦点交给新行里的同一控件（封面方向键每按一次会重画整行）
    if (rowFocusKey !== '') {
      this.ed
        .blockEl(id)
        ?.querySelector<HTMLElement>(`[data-row-focus="${CSS.escape(rowFocusKey)}"]`)
        ?.focus({ preventScroll: true })
    }
    /**
     * 这一行的 DOM 刚被换掉：表里那个实测高是**换之前**的（改长／改短都算），
     * 现在量一次；量不到（不在窗口里）就删掉，退回估算。
     */
    this.forgetHeight(id)
    if (this.ed.virtualize) this.measureRows([id])
    this.syncTailRowAttr()
    this.repaintOverlays()
    this.noteRowMeta(row)
  }
  /**
   * **行渲染的唯一 keyed 对账入口**（`view/reconcile.ts` 的 `syncChildren` ＋ keyed 池）。
   *
   * 结构写入不是整页重绘：按块 id 对账可见行，按根 id 对账段壳，按 shell／组头 id
   * 对账 chrome。可见行投影没变 ⇒ 一个节点不动；内容变只就地换正文（保留 `.left`）；
   * 删行只摘那一行；增行只插那一行；里层编辑岛发起的写入也不需要把头抬到外层重挂。
   *
   * 返回 `false` 表示这一种渲染模型（虚拟化窗口／重复行 id 的投影）还没接这条
   * 原语，调用方退回旧的全量挂载。
   */
  reconcileRows(live = false, keepWindow = true, slideTo?: string): boolean {
    if (!live && this.ed.deferWhileComposing()) return true
    const allRows = this.ed.rows()
    let from = 0
    let to = allRows.length
    /** 长文档只挂着中间一窗：头尾各有占位，对账只管窗里这一段 */
    let windowed: { anchor: ViewportAnchor; head: HTMLElement | null; tail: HTMLElement | null } | null = null
    const rowsAll = this.ed.rowsAll()
    /**
     * 虚拟化窗口一次只挂一窗行。两种形状走增量：
     *  · **窗口本来就覆盖全部可见行**（短文/单日）：没有头尾占位，形状与全挂载一致，
     *    删行可直接对账，增长控制在 1 行以内；
     *  · **长文档**：只对账窗里这一段，头尾占位按新行集改高度。改结构时窗口不挪；
     *    滚动时（`slideTo`）窗口跟着视口挪，两窗重叠的行原样留用，只搭新露出来的那几行。
     *    整窗拆掉重建要几十毫秒，松手、回车、缩进那一下就是肉眼看得见的一顿。
     * 其余形状（换页、窗口盖不住视口）退回 `applyWindow` 换窗。
     * 把已挂着的行（含 `.sec-mount`／`.blk-insert`／`.fold`）原样留下，不整片重建。
     */
    if (this.ed.virtualize) {
      if (this.ed.layout !== 'column' || this.renderedDoc !== this.ed.doc) return false
      const ph = (which: string): HTMLElement | null => this.ed.container.querySelector<HTMLElement>(`:scope > .ph[data-ph="${which}"]`)
      const head = ph('head')
      const tail = ph('tail')
      if (slideTo !== undefined || head || tail) {
        if (!keepWindow || this.ed.shells.length > 0 || (this.ed.doc.groupHeads?.length ?? 0) > 0) return false
        const before = this.winTo + Number(tail?.dataset.count ?? 0)
        from = this.winFrom
        to = tail ? this.winTo + allRows.length - before : allRows.length
        if (to <= from || (from > 0) !== (head !== null)) return false
        const anchor = this.captureViewportAnchor()
        const at = anchor ? this.ed.rowPosition(anchor.blockId) : undefined
        if (!anchor || at === undefined) return false
        // 窗里的行换过之后还盖得住视口才留用；盖不住就换窗
        const opts = { viewport: this.ed.port.height, radius: this.ed.radius }
        const { index } = this.ensureHeightIndex()
        const inRow = Math.max(0, -anchor.delta)
        const want = windowAroundRow(index, at, opts, inRow)
        if (slideTo !== undefined) ({ from, to } = want)
        else if (needsRecenterWindow(index, at, { from, to }, opts, inRow)) return false
        // 一直往里加行，窗口会越留越长，直到整篇都挂着：长出一截就换窗收回来
        else if (to - from > (want.to - want.from) * WINDOW_SLACK) return false
        windowed = { anchor, head, tail }
      } else {
        const mounted = this.ed.ownRowEls().length
        if (this.winFrom !== 0 || allRows.length > mounted + 1) return false
        const heights = this.ensureHeightIndex()
        const anchorId = this.ed.sel?.aBlock ?? allRows[0]?.block.id
        const anchor = anchorId !== undefined ? (this.ed.rowPosition(anchorId) ?? 0) : 0
        const coversAll = windowAroundRow(heights.index, anchor, {
          viewport: this.ed.port.height,
          radius: this.ed.radius,
        })
        if (coversAll.from !== 0 || coversAll.to < allRows.length) return false
      }
    }
    const rows = windowed ? allRows.slice(from, to) : allRows
    // 筛选空态是独立于行的 chrome，仍由整页那条路画。
    if (rows.length === 0 && rowsAll.length > 0) return false
    const oldRows = this.ed.ownRowEls()
    const oldById = new Map<string, HTMLElement>()
    for (const el of oldRows) {
      const id = el.dataset.blockId
      if (!id || oldById.has(id)) return false
      oldById.set(id, el)
    }
    const seenIds = new Set<string>()
    for (const r of rows) {
      const id = r.block.id
      if (seenIds.has(id)) return false
      seenIds.add(id)
    }
    this.rebuildAncestors()
    const forceAll = this.eventsPresent() !== this.renderedWithEvents
    type RowMode = 'keep' | 'refresh' | 'replace' | 'add'
    interface RowPlan {
      r: VisibleRow
      id: string
      key: string
      mode: RowMode
      oldEl: HTMLElement | null
      propsSame: boolean
    }
    const plans: RowPlan[] = []
    const painted = String(this.ed.store.revision)
    for (const r of rows) {
      const id = r.block.id
      const oldEl = oldById.get(id) ?? null
      const had = this.rowMeta.get(id)
      // 只是滚动，而这一行画完之后库没变过：不用再对一遍
      if (slideTo !== undefined && !forceAll && oldEl?.dataset.rev === painted && had !== undefined && this.rowRefs.has(id)) {
        plans.push({ r, id, key: had, mode: 'keep', oldEl, propsSame: true })
        continue
      }
      const key = this.rowKey(r)
      const oldMeta = this.rowMeta.get(id)
      const ref = this.rowRefs.get(id)
      let mode: RowMode = 'keep'
      let propsSame = false
      if (!oldEl) mode = 'add'
      else if (forceAll || oldMeta !== key || !ref) mode = 'replace'
      else {
        const propsNow = this.propsJsonOf(r.block.props)
        if (ref.content !== r.block.content || ref.props !== r.block.props || ref.propsJson !== propsNow) {
          const contentOnly =
            ref.content !== r.block.content && ref.props === r.block.props && ref.propsJson === propsNow
          if (contentOnly && this.patchRowText(oldEl, r)) {
            this.forgetHeight(id)
            mode = 'keep'
          } else {
            propsSame = ref.propsJson === propsNow
            const hadBody = oldEl.querySelector(':scope > .blk-view-body') !== null
            // 与 renderBlock 同一判据：身体有无翻转要重造整行，不能只换正文。
            mode = propsSame && !(hasLiveChildren(r.block) && hadBody === r.hasChildren) ? 'refresh' : 'replace'
          }
        }
      }
      plans.push({ r, id, key, mode, oldEl, propsSame })
    }
    const desiredIds = new Set(plans.map((p) => p.id))
    const removedIds: string[] = []
    for (const id of oldById.keys()) if (!desiredIds.has(id)) removedIds.push(id)
    const disposeOld = (id: string): void => {
      if (!this.ed.embeds.isPinned(id)) this.ed.embeds.disposeRow(id)
    }
    for (const id of removedIds) {
      disposeOld(id)
      // 只是滚出了窗口的行还在文档里：量过的高留着，占位才准，滚动条不跳
      if (this.ed.rowPosition(id) === undefined) this.forgetHeight(id)
      this.ed.dropRowEl(id)
    }
    for (const p of plans) {
      if (p.mode === 'replace' || p.mode === 'refresh') {
        disposeOld(p.id)
        this.forgetHeight(p.id)
      }
    }
    const buildPlans = plans.filter((p) => p.mode !== 'keep')
    const derive = this.deriveOf()
    const buildBlocks = buildPlans.map((p) => p.r.block)
    const gutters = gutterFieldsFor(buildBlocks, this.ed.store.blocks, derive)
    const below = this.belowOf(buildBlocks, derive)
    const rowElById = new Map<string, HTMLElement>()
    for (const p of plans) if (p.mode === 'keep' && p.oldEl) rowElById.set(p.id, p.oldEl)
    for (const p of buildPlans) {
      const nextEl = this.makeBlockEl(p.r, gutters.get(p.id), below.get(p.id))
      if (p.mode === 'refresh' && p.oldEl) {
        this.adoptRowContent(p.oldEl, nextEl)
        rowElById.set(p.id, p.oldEl)
      } else {
        rowElById.set(p.id, nextEl)
      }
    }
    // —— 段壳／chart chrome：keyed 池复用，只对账子序列（同序零 DOM 操作）——
    const oldSections = new Map<string, HTMLElement>()
    const oldShells = new Map<string, HTMLElement>()
    for (const child of this.ed.container.children) {
      if (!(child instanceof HTMLElement) || !child.classList.contains('sec')) continue
      if (child.dataset.shell !== undefined) {
        const key = `sh:${child.dataset.shellKind ?? ''}:${child.dataset.shell}`
        if (!oldShells.has(key)) oldShells.set(key, child)
      } else {
        const key = `sec:${child.dataset.sec ?? ''}`
        if (!oldSections.has(key)) oldSections.set(key, child)
      }
    }
    const top: Node[] = []
    const born: HTMLElement[] = []
    for (const p of buildPlans) born.push(rowElById.get(p.id)!)
    const liveSec = new Set<string>()
    const liveShell = new Set<string>()
    const liveHead = new Set<string>()
    interface SecPlan {
      key: string
      rootId: string
      el: HTMLElement
      children: Node[]
    }
    let cur: SecPlan | null = null
    // 段尾在窗口外的那一段不挂空槽：它的位置在尾占位里
    const closeSec = (sec: SecPlan, complete = true): void => {
      if (complete && (sec.rootId !== '' || sec.el.dataset.secHost)) {
        let slot = sec.el.querySelector<HTMLElement>(':scope > .sec-mount')
        if (!slot) born.push((slot = this.makeMountSlot(sec.rootId !== '' ? sec.rootId : null)))
        sec.children.push(slot)
      }
      markJournalSec(sec.el, sec.children[0])
      syncChildren(sec.el, sec.children)
    }
    const openSec = (rootId: string): SecPlan => {
      const key = rootId !== '' ? `sec:${rootId}` : 'sec:'
      const el = this.secPool.take(key, () => {
        const existing = oldSections.get(key)
        if (existing) return existing
        const made = document.createElement('div')
        made.className = 'sec'
        return made
      })
      el.className = 'sec'
      el.dataset.sec = rootId
      liveSec.add(key)
      return { key, rootId, el, children: [] }
    }
    const groupHeads = this.ed.doc.groupHeads ?? []
    const headOcc = new Map<string, number>()
    const pushHead = (h: GroupHead): void => {
      const base = `${h.key}@${h.beforeRootId}`
      const n = headOcc.get(base) ?? 0
      headOcc.set(base, n + 1)
      const key = `gh:${base}#${n}`
      const el = this.headPool.take(key, () => this.makeGroupHead(h))
      this.paintGroupHead(el, h)
      liveHead.add(key)
      top.push(el)
    }
    const pushShell = (col: ShellCol): void => {
      const key = `sh:${col.kind}:${col.date}`
      const el = this.shellPool.take(key, () => oldShells.get(key) ?? this.makeShellSec(col))
      liveShell.add(key)
      top.push(el)
    }
    for (const r of rows) {
      if (r.depth === 0 || cur === null) {
        if (r.depth === 0) {
          if (cur) closeSec(cur)
          for (const col of this.ed.shells) if (col.beforeRootId === r.block.id) pushShell(col)
          for (const head of groupHeads) if (head.beforeRootId === r.block.id) pushHead(head)
        }
        cur = openSec(r.depth === 0 ? r.block.id : '')
        // 段根在窗口外：空槽靠它认宿主（与 `renderRows` 同一条）
        const host = r.depth > 0 ? (this.ancestors.get(r.block.id)?.[0] ?? '') : ''
        if (windowed && host !== '') cur.el.dataset.secHost = host
        else delete cur.el.dataset.secHost
        top.push(cur.el)
      }
      const node = rowElById.get(r.block.id)
      if (!node) throw new Error('reconcileRows: row plan lost its DOM node')
      cur.children.push(node)
    }
    if (cur) closeSec(cur, to >= allRows.length)
    for (const head of groupHeads) if (head.beforeRootId === '') pushHead(head)
    for (const col of this.ed.shells) if (col.beforeRootId === null) pushShell(col)
    let headPh: HTMLElement | null = null
    let tailPh: HTMLElement | null = null
    if (windowed) {
      if (from > 0) {
        headPh = windowed.head ?? this.placeholder(from, 'head')
        headPh.dataset.count = String(from)
        top.unshift(headPh)
      }
      if (to < allRows.length) {
        tailPh = windowed.tail ?? this.placeholder(allRows.length - to, 'tail')
        tailPh.dataset.count = String(allRows.length - to)
        top.push(tailPh)
      }
    }
    syncChildren(this.ed.container, top)
    this.markRenderSettling([...born, ...this.underPointer()])
    this.pruneMountSlotObservers()
    this.secPool.retain(liveSec)
    this.shellPool.retain(liveShell)
    this.headPool.retain(liveHead)
    // —— 换代表与收尾 ——
    this.rowMeta = new Map()
    this.rowRefs = new Map()
    this.ed.resetRowEls()
    const mounted = new Set<string>()
    const rev = String(this.ed.store.revision)
    for (const p of plans) {
      const el = rowElById.get(p.id)
      if (!el) throw new Error('reconcileRows: row plan lost its DOM node')
      if (el.dataset.rev !== rev) el.dataset.rev = rev
      this.ed.setRowEl(p.id, el)
      mounted.add(p.id)
      this.rowMeta.set(p.id, p.key)
      this.rowRefs.set(p.id, { content: p.r.block.content, props: p.r.block.props, propsJson: this.propsJsonOf(p.r.block.props) })
    }
    this.mounted = mounted
    this.winFrom = from
    this.winTo = to
    // 新露出来的段要带上选中标记（段是复用的，旧标记也在这里对账）
    this.ed.paintRowSelection()
    this.renderedDoc = this.ed.doc
    this.renderedFoldSig = this.foldSig()
    this.renderedWithEvents = this.eventsPresent()
    if (windowed) {
      // 滚动时留用的行早量过了，只量新露出来的
      this.measureRows(slideTo === undefined ? this.mounted : buildPlans.map((p) => p.id))
      const { index } = this.ensureHeightIndex()
      if (headPh) headPh.style.height = CSS.px(index.prefix(from)).toString()
      if (tailPh) tailPh.style.height = CSS.px(index.total - index.prefix(to)).toString()
      this.scheduleOffscreenMeasure()
    }
    this.syncTailRowAttr()
    this.repaintOverlays()
    this.ed.events.mounted?.()
    this.paintAnnoMarks()
    if (windowed) {
      this.syncMountedSectionMounts()
      this.restoreViewportAnchor(windowed.anchor)
    } else if (this.ed.virtualize) {
      // 窗口内实测高回填缓存；行集换代后前缀索引丢弃，下一次查询按新 rows 重建
      this.measureRows(this.mounted)
      this.heightIndex = null
      this.syncMountedSectionMounts()
    }
    return true
  }

  /**
   * **只改正文时的原地补丁**：不造新行、不换 `.tx`、不换身体宿主，只更新正文节点、
   * 内容派生的占位/名字行属性与静默块标。返回 `false` ＝ 这种块不接这条快路，
   * 调用方退回重建（只读/定义行、引述头、分割线、露面行等）。
   *
   * ⚠️ 身体宿主必须在这条快路里原封不动：代码/HTML 块的 iframe、查询体、媒体体
   * 都挂在宿主下；换宿主就是把缓存的身体实例搬家，iframe 会因重新挂载而刷新。
   * 正文变化只动名字行与派生属性，不改变身体/管理档/别名头。
   */
  private patchRowText(el: HTMLElement, r: VisibleRow): boolean {
    const b = r.block
    if (isReadonlyBlock(b) || isPropDefBlock(b)) return false
    if (el.dataset.quoteHead !== undefined || el.dataset.quoteLine !== undefined) return false
    if (blockTypeOf(b) === DIVIDER_TYPE || embedRefOf(b) !== null) return false
    const tx = rowTxEl(el)
    if (!tx) return false
    const find = (id: string) => this.ed.store.find(id)
    if (el.dataset.inlineAlias) el.dataset.inlineAlias = inlineDescription(b)
    const next = b.content
    const only = next.length === 1 ? next[0] : undefined
    const plain = only && only.t === 'text' && only.marks === undefined && only.v !== '' ? only.v : null
    if (plain !== null && tx.childNodes.length === 1 && tx.firstChild?.nodeType === Node.TEXT_NODE) {
      const text = tx.firstChild as Text
      if (text.nodeValue !== plain) text.nodeValue = plain
    } else {
      const refMetaCache = new Map<string, Pick<RefView, 'fields' | 'statusIcon'> | undefined>()
      const refMeta = (id: string): Pick<RefView, 'fields' | 'statusIcon'> | undefined => {
        if (!refMetaCache.has(id)) refMetaCache.set(id, this.refMetaOf(id))
        return refMetaCache.get(id)
      }
      fillBlockText(
        tx,
        b,
        find,
        this.ed.events.assetView ?? assetViewOf,
        this.ed.events.onAssetError ?? markAssetMissing,
        refMeta,
        this.loadMissingRef,
      )
    }
    // 标签槽在同一 inline 流中，删空后的 br 会把它挤到下一行；与 makeBlockEl 的空行锚保持一致。
    if (tx.childNodes.length === 1 && tx.firstChild instanceof HTMLBRElement && tx.parentElement?.querySelector(':scope > .blk-tags')) {
      tx.replaceChildren(makeCaretAnchor())
    }
    const empty = isEmptyContent(b.content)
    const bodyHidden = el.dataset.bodyCollapsed === '1' || el.dataset.collapsed === '1'
    if (this.ed.presentation === 'document' && r.depth === 1 && empty) tx.dataset.hint = t('ui.doc.bodyHint')
    else delete tx.dataset.hint
    if (blockTypeOf(b) === DEFAULT_BLOCK_TYPE) {
      if (empty) {
        if (
          this.ed.presentation === 'document' &&
          r.depth === 0 &&
          el.dataset.alias !== '1' &&
          el.dataset.quoteHead === undefined
        ) {
          if (tx.dataset.ph === undefined) tx.dataset.ph = t('ui.doc.untitled')
        } else {
          delete tx.dataset.ph
        }
      } else {
        delete tx.dataset.ph
        delete tx.dataset.phReadonly
      }
    } else if (empty) {
      const ph = linePlaceholderOf(b, bodyHidden, assetNameKindOf(b))
      if (ph !== null) tx.dataset.ph = ph
      else delete tx.dataset.ph
    } else {
      delete tx.dataset.ph
      delete tx.dataset.phReadonly
    }
    const mirrorRoot = (this.ed.mirrorIsland && r.depth === 0) || this.mirrorAliasCompact(r)
    const meta = rowMarkerMetaOf(b, r, this.ed.headingOffset, find, mirrorRoot)
    if (meta.markerQuiet) el.dataset.markerQuiet = '1'
    else delete el.dataset.markerQuiet
    this.syncNameHidden(el, b)
    return true
  }

  /**
   * 内容变而外观没变时，把 `nextEl` 的正文与身体就地搬进 `el`：`.left`（折叠三角、
   * 块标）保持同一个节点，不被摘下来重装；`el` 自己也不离档。
   *
   * 子节点按**槽位/同形**对账，不整排重装：`.blk-insert`（标题气口）、`.rails`、
   * `.rail-self`、`.blk-flow`（含 `.tx`）等未变节点原样留用；`.tx` 即使正文变了
   * 也保留节点本身，只换/改里面的 run；身体宿主例外（makeBlockEl 已把缓存实例
   * 搬进新宿主，必须接新宿主）。
   */
  private adoptRowContent(el: HTMLElement, nextEl: HTMLElement): void {
    /**
     * 行根属性整批跟新鲜行对齐：内容变会翻转的不只正文（空名字图片行会藏起
     * `data-name-hidden`、`data-row-chrome` 跟着变），写死白名单漏一个就静默停在旧态。
     * `class` 由外层管理，`data-caret` 由 `markCaret` 每帧按焦点重打。
     */
    for (const a of [...el.attributes]) {
      if (a.name === 'class' || a.name === 'data-caret') continue
      if (!nextEl.hasAttribute(a.name)) el.removeAttribute(a.name)
    }
    for (const a of [...nextEl.attributes]) {
      if (a.name === 'class') continue
      if (el.getAttribute(a.name) !== a.value) el.setAttribute(a.name, a.value)
    }
    const bodyHost = (node: Element): boolean => {
      const c = node.classList
      return (
        c.contains('blk-view-body') ||
        c.contains('blk-embed-body') ||
        c.contains('blk-code-host') ||
        c.contains('blk-math-body') ||
        c.contains('blk-asset-body') ||
        c.contains('blk-props-manage') ||
        c.contains('blk-props-line') ||
        c.contains('blk-cover')
      )
    }
    const sigOf = (n: Node): string => {
      if (n.nodeType === Node.TEXT_NODE) return '#text'
      if (n instanceof Element) return `${n.tagName}|${n.className}`
      return `#${n.nodeType}`
    }
    const syncAttrs = (oldNode: Element, nextNode: Element): void => {
      for (const a of [...oldNode.attributes]) {
        if (!nextNode.hasAttribute(a.name)) oldNode.removeAttribute(a.name)
      }
      for (const a of [...nextNode.attributes]) {
        if (oldNode.getAttribute(a.name) !== a.value) oldNode.setAttribute(a.name, a.value)
      }
    }
    const adaptFlow = (oldFlow: HTMLElement, nextFlow: HTMLElement): HTMLElement => {
      syncAttrs(oldFlow, nextFlow)
      const oldKids = [...oldFlow.childNodes]
      const used = new Set<Node>()
      const oldTx = oldFlow.querySelector<HTMLElement>(':scope > .tx')
      const nextTx = nextFlow.querySelector<HTMLElement>(':scope > .tx')
      const out: Node[] = []
      for (const n of [...nextFlow.childNodes]) {
        if (nextTx !== null && n === nextTx && oldTx !== null) {
          syncAttrs(oldTx, nextTx)
          if (
            oldTx.childNodes.length === 1 &&
            nextTx.childNodes.length === 1 &&
            oldTx.firstChild?.nodeType === Node.TEXT_NODE &&
            nextTx.firstChild?.nodeType === Node.TEXT_NODE
          ) {
            const a = oldTx.firstChild as Text
            const b = nextTx.firstChild as Text
            if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue
          } else {
            while (oldTx.firstChild) oldTx.removeChild(oldTx.firstChild)
            while (nextTx.firstChild) oldTx.appendChild(nextTx.firstChild)
          }
          used.add(oldTx)
          out.push(oldTx)
          continue
        }
        const sig = sigOf(n)
        const hit = oldKids.find((x) => {
          if (used.has(x) || sigOf(x) !== sig) return false
          if (x.nodeType === Node.TEXT_NODE && n.nodeType === Node.TEXT_NODE) {
            return (x as Text).nodeValue === (n as Text).nodeValue
          }
          return x instanceof HTMLElement && n instanceof HTMLElement && x.outerHTML === n.outerHTML
        })
        if (hit) {
          used.add(hit)
          out.push(hit)
        } else out.push(n)
      }
      syncChildren(oldFlow, out)
      return oldFlow
    }
    const oldNodes = [...el.childNodes]
    const oldBySig = new Map<string, Node[]>()
    for (const n of oldNodes) {
      const sig = sigOf(n)
      const arr = oldBySig.get(sig)
      if (arr) arr.push(n)
      else oldBySig.set(sig, [n])
    }
    const usedOld = new Set<Node>()
    const takeOld = (sig: string, same: (old: Node) => boolean): Node | null => {
      const arr = oldBySig.get(sig)
      if (!arr) return null
      for (const n of arr) {
        if (usedOld.has(n) || !same(n)) continue
        usedOld.add(n)
        return n
      }
      return null
    }
    const desired: Node[] = []
    const oldLeft = el.querySelector<HTMLElement>(':scope > .left')
    const oldFlow = el.querySelector<HTMLElement>(':scope > .blk-flow')
    for (const n of [...nextEl.childNodes]) {
      if (!(n instanceof HTMLElement)) {
        const hit = takeOld(sigOf(n), (o) =>
          o.nodeType === Node.TEXT_NODE && n.nodeType === Node.TEXT_NODE
            ? (o as Text).nodeValue === (n as Text).nodeValue
            : false,
        )
        desired.push(hit ?? n)
        continue
      }
      if (n.classList.contains('left')) {
        if (oldLeft && !usedOld.has(oldLeft)) {
          usedOld.add(oldLeft)
          desired.push(oldLeft)
        } else desired.push(n)
        continue
      }
      if (n.classList.contains('blk-flow')) {
        if (oldFlow && !usedOld.has(oldFlow)) {
          usedOld.add(oldFlow)
          desired.push(adaptFlow(oldFlow, n))
        } else desired.push(n)
        continue
      }
      // 身体宿主由 makeBlockEl 重新挂过（缓存实例已搬进新宿主）：必须接新宿主
      if (bodyHost(n)) {
        desired.push(n)
        continue
      }
      const sig = sigOf(n)
      const hit = takeOld(sig, (o) => o instanceof HTMLElement && o.outerHTML === n.outerHTML)
      desired.push(hit ?? n)
    }
    syncChildren(el, desired)
    el.dataset.rev = nextEl.dataset.rev ?? ''
  }

  /** 组头 chrome 的原地更新（节点身份不变，只改文字与折叠画法） */
  private paintGroupHead(el: HTMLElement, h: GroupHead): void {
    el.className = 'grp-head'
    el.dataset.grpHead = h.key
    el.contentEditable = 'false'
    let caret = el.querySelector<HTMLElement>(':scope > .grp-caret')
    if (!caret) {
      caret = document.createElement('span')
      caret.className = 'grp-caret'
      renderIcon(caret, undefined, 'chevron-down', 'sm')
      el.append(caret)
    }
    if (h.collapsed) caret.dataset.collapsed = '1'
    else delete caret.dataset.collapsed
    let ico = el.querySelector<HTMLElement>(':scope > .grp-ico')
    if (h.icon && ico?.dataset.icon !== h.icon) {
      if (!ico) {
        ico = document.createElement('span')
        ico.className = 'grp-ico'
        caret.after(ico)
      }
      ico.replaceChildren()
      renderIcon(ico, h.icon, 'list', 'sm')
      ico.dataset.icon = h.icon
    } else if (!h.icon) ico?.remove()
    let name = el.querySelector<HTMLElement>(':scope > .grp-name')
    if (!name) {
      name = document.createElement('span')
      name.className = 'grp-name ui-ellipsis'
      el.append(name)
    }
    name.textContent = h.label
    if (h.openId) name.dataset.grpOpen = h.openId
    else delete name.dataset.grpOpen
    let count = el.querySelector<HTMLElement>(':scope > .grp-count')
    if (!count) {
      count = document.createElement('span')
      count.className = 'grp-count'
      el.append(count)
    }
    count.textContent = String(h.count)
    let all = el.querySelector<HTMLElement>(':scope > .grp-all')
    if (!h.foldAll) {
      all?.remove()
      return
    }
    if (!all) {
      all = document.createElement('button')
      all.setAttribute('type', 'button')
      all.className = 'grp-all'
      all.dataset.grpAll = ''
      el.append(all)
    }
    if (all.dataset.grpAll === h.foldAll) return
    all.dataset.grpAll = h.foldAll
    all.replaceChildren()
    renderIcon(all, h.foldAll === 'fold' ? 'lucide:chevrons-down-up' : 'lucide:chevrons-up-down', 'chevrons-up', 'sm')
    const tip = t(h.foldAll === 'fold' ? 'ui.view.arrange.fold' : 'ui.view.arrange.unfold')
    all.dataset.tip = tip
    all.setAttribute('aria-label', tip)
  }

  /**
   * @param gutter 这一行的 gutter 字段，**由调用方算好**：`block-dom` 是渲染层，没有森林；
   *               让它自己去扫一遍全库就等于「每画一行扫一次」。批量路径只扫一次库。
   */
  private makeBlockEl(
    r: VisibleRow,
    gutter: readonly GutterField[] | undefined,
    below: BelowFields | undefined,
    /**
     * 这一行是不是**真挂进这一屏**：只有真挂载才记 `mounted`。
     * 离屏预量也用这个函数建行（同一套 CSS/父链），但它挂在文档外的临时容器里——
     * 记进来的话 `mounted` 会把窗口外的行报成已挂载（虚拟化断言与焦点还原都会读错）。
     */
    trackMounted = true,
  ): HTMLElement {
    // 同构重装：这一行有保留的旧行 ⇒ 直接用占位（rebuildWith 随后整棵换回）
    const placeholder = this.makePlaceholderFor?.(r)
    if (placeholder) return placeholder
    // 引用解析走**共享 store** 的森林：引用目标可能在当前视图之外（另一页／另一天），
    // 只有整片森林能回答「它还在不在、现在叫什么」。
    const find = (id: string) => this.ed.store.find(id)
    /**
     * 同一行里同一目标可能出现多次：元信息按目标 id 缓存一次，避免重复读 FieldTable。
     * 缓存只活在这一行的构造里——模型一变就整行重画，不存在跨帧过期。
     */
    const refMetaCache = new Map<string, Pick<RefView, 'fields' | 'statusIcon'> | undefined>()
    const refMeta = (id: string): Pick<RefView, 'fields' | 'statusIcon'> | undefined => {
      if (!refMetaCache.has(id)) refMetaCache.set(id, this.refMetaOf(id))
      return refMetaCache.get(id)
    }
    const subjectRoot = this.isSubjectRoot(r)
    const cover = subjectRoot ? this.coverHooksOf(r.block.id) : undefined
    const el = makeBlockEl(
      r,
      /**
       * **资产此刻的样子**：默认直接问 `view/asset-views.ts`（它是进程级的一份缓存，
       * 不是某个视图的状态）。事件表只留一个**覆盖**入口 —— 测试/独立实例可以把
       * 它换成受控答案。
       *
       * ⚠️ 为什么不能只靠 `events.assetView`：编辑器**在构造时**就渲染首帧，
       *    而 `events` 是构造之后才赋上去的。只认事件表 ⇒ 首帧一律画成
       *    `unavailable`，之后没有任何人再重画（那一行已经"画完了"）——
       *    表现为「重开之后图全是库不可用」，而库里明明有字节。
       */
      (tx) =>
        fillBlockText(
          tx,
          r.block,
          find,
          this.ed.events.assetView ?? assetViewOf,
          this.ed.events.onAssetError ?? markAssetMissing,
          refMeta,
          trackMounted && !embedRefOf(r.block) ? this.loadMissingRef : undefined,
        ),
      {
        tailRow: this.tailRows.has(r.block.id),
        // 这一面接受打字：分割线的空态提示只挂在编辑面的光标锚上（静态投影不挂）。
        editable: true,
        /**
         * **标题-正文气口**：只有画段边插入标记的编辑面（主编辑面）才给。
         * 离屏预量也走这个 wrapper ⇒ 量到的行高与真行一致（含那 16px）。
         */
        titleGap: this.ed.allowInsertMarks,
        // 文档模式只由中心聚焦面派生（见 `syncPresentation`）；父级大纲里 doc 块带角标
        presentation: this.ed.presentation,
        headingOffset: this.ed.headingOffset,
        docBadge: this.ed.focusSurface,
        showDocInfo: this.ed.showDocInfo?.() === true,
        ancestors: this.ancestors.get(r.block.id) ?? [],
        dyeColor: this.dyeOf()(r.block),
        quoteCtx: quoteCtxOf(this.ancestors.get(r.block.id) ?? [], find),
        folded: foldStateOf(this.ed.doc),
        // 第二层：只收身体那张表（`bodyFolded`），与 `folded` 一起决定身体可不可见
        bodyFolded: this.ed.doc.bodyFolded,
        gutter,
        find,
        rowSelection: this.ed.rowSelection,
        /**
         * **行尾派生徽标**（同一格、按序）：引用数读共享 store 的入向边表（索引查表，
         * 不是全库扫描），与浮层列表、引用栏抬头共用 `core/views/ref-sources.ts` 那一份聚合；
         * 冲突数读块自己的 `_conflicts`（`entriesOf`，纯函数）。
         *
         * 放在构造渲染参数里而不是 `ViewEvents`：编辑器**构造时就画首帧**，
         * 事件表那时还没赋上（同 `assetView` 那条实测过的坑）。
         */
        trailing: [
          r.depth === 0 ? makeCardBadgeEl(r.block.id) : null,
          makeRefBadgeEl(r.block.id, refSourcesOf(this.ed.badgeSourcesOf(r.block.id))),
          // 冲突徽章只在「这一块真有未决冲突」时存在；点击经编辑器的公开入口（补编辑边界）
          makeConflictBadgeEl(r.block.id, entriesOf(r.block).length, (id) => this.ed.openConflictBadge(id)),
        ],
        // 行尾标签 chips 拖拽重排：写回走同一份 reorderTags（只许换序，一笔撤销）
        onReorderTags: (blockId, orderedIds) => {
          void this.ed.reorderTags(blockId, orderedIds)
        },
        tagActions: this.ed.events.tagActions,
        // 只有装载根会带上下文：子行的位置已经由缩进表达。装载声明 paths=false 时只关这一格的显示
        context: r.depth === 0 && this.ed.doc.paths !== false ? this.ed.doc.contexts?.get(r.block.id) : undefined,
        // 来源说明与面包屑同一格：都在说明「这一行为什么在这一屏里」
        note: r.depth === 0 ? this.ed.doc.rootNotes?.get(r.block.id) : undefined,
        // 备注根说明「在评论谁」；这一屏已经说明了宿主时（备注栏／浮窗）Doc 关掉它
        noteSource: this.noteSourceOf(r.block, r.depth),
        // 展开出来的根才有「收起上下文」；没接回调就不画一个点了没反应的按钮
        contextBack: Boolean(this.ed.onContextBack) && r.depth === 0 && (this.ed.doc.expandedRoots?.has(r.block.id) ?? false),
        // 露面块的身体：这一层只认「有没有展开」；画什么由装配层给（见 `ViewEvents.embedBody`）
        embedBody: (b, into) => this.ed.embeds.attach(b, into),
        autoMirrorAliasRoot: this.mirrorAliasCompact(r),
        mirrorRoot: this.ed.mirrorIsland && r.depth === 0,
        mirrorMark: this.ed.mirrorBody && r.depth === 0,
        ...(this.ed.events.mirrorTargetLoad ? { mirrorTargetLoad: this.ed.events.mirrorTargetLoad } : {}),
      // 代码块的 CM6 岛：与露面身体共用同一张登记/回收表
      codeBody: (b, into) => this.ed.embeds.attachCodeBody(b, into),
      /**
       * 图片块的身体：没有实例要回收（一张 `<img>` 随行换），直接转给装配层。
       * 装配层没接就不画身体（静态投影面不接，不会为每一格查一次资产索引）。
       */
      assetBody: (b, into) => this.ed.events.assetBody?.(b, into),
      /** 数学身体：没有实例要回收，直接转给装配层（点击进源浮层在回调里接）。 */
      mathBody: (b, into) => this.ed.events.mathBody?.(b, into),

        // 身体块行头的动作：行级 chrome 的点击 → 装配层同一个桥（不新增命令入口）
        bodyAction: (act, blockId) => this.ed.events.blockAction?.(act, blockId, this.ed),
        // 图片工具条的“图内文字”：复制/识别归装配层，视图只报目标
        ocrAction: (blockId) => this.ed.events.ocrAction?.(blockId),
        ...(this.ed.events.maskAction ? { maskAction: (blockId: string) => this.ed.events.maskAction?.(blockId) } : {}),
        /**
         * 摘录的出处 chip：`_cite` 现算（不在书下就带书名，书没了就灰着）。
         * 点击回到装配层——它开阅读面并 `goTo`，`view` 不认识引擎。
         */
        citeChip: citeChipOf(r.block, this.ed.store.index),
        openCite: (blockId: string) => this.ed.events.openCite?.(blockId),
        // 代码块的语言徽章：装配层没接「换语言」就不画（静态投影面不接）
        ...(this.ed.events.codeLangMenu
          ? {
              codeLangMenu: (blockId: string, anchor: DOMRect, trigger: HTMLElement) =>
                this.ed.events.codeLangMenu!(blockId, anchor, trigger),
            }
          : {}),
        // 引述徽章：装配层没接「换变体」就不画（静态投影面不接）
        ...(this.ed.events.calloutMenu
          ? {
              calloutMenu: (blockId: string, anchor: DOMRect, trigger: HTMLElement) =>
                this.ed.events.calloutMenu!(blockId, anchor, trigger),
            }
          : {}),
        ...(this.ed.emptyPlaceholder !== undefined ? { placeholder: this.ed.emptyPlaceholder } : {}),
        /**
         * **正文里的查询体**：只有装配层接了画法、且这一份装载允许展开时才给。
         * 「哪一行画」由 `block-dom` 的 `rowHasInlineViewBody` 判（按源分派，
         * 段根同此——聚焦后身体仍贴着自己那一行，不再让位段尾宿主）。
         */
        ...(this.ed.events.viewBody || this.ed.events.automationBody || this.ed.events.defBody
          ? {
              viewBody: (b: Block, into: HTMLElement) => this.ed.embeds.attachViewBody(b, into),
              automationBody: (b: Block, into: HTMLElement) => this.ed.embeds.attachAutomationBody(b, into),
              defBody: (b: Block, into: HTMLElement) => this.ed.embeds.attachDefBody(b, into),
            }
          : {}),
        // 块下属性行：值文本与点击都在装配层；`view` 只给位置与定高
        ...(below && this.ed.events.propsLine
          ? {
              below,
              propsLine: (b: Block, data: BelowFields, into: HTMLElement) => this.ed.events.propsLine!(b, data, into),
            }
          : {}),
        /**
         * **主体行下的管理档**：只给单主体屏的根行，且只在这台宿主真画得了的时候
         * （`manageProps` 由「块的真实位置」那一档事件表提供）。行数与渲染同一份判据：
         * `manageSlotsOf` 在 `rowHeight` 里算过，这里只问「大于 0 吗」。
         */
        ...(this.ed.events.manageProps && this.manageSlotsOf(r.block.id) > 0
          ? { manageProps: (b: Block, into: HTMLElement) => this.ed.embeds.attachManageProps(b, into) }
          : {}),
        ...(subjectRoot && cover ? { subjectRoot: true, cover } : {}),
      },
    )
    if (subjectRoot) this.refreshSubjectRelations(r.block.id, el)
    if (this.isSingleJournal(r)) {
      const tx = rowTxEl(el)
      if (tx) addJournalArrows(el, tx, journalDate(r.block))
    }
    if (trackMounted) this.mounted.add(r.block.id)
    /**
     * 引述组尾：同一组里只有最后一行带它（表由 `quoteTailIds` 对全量可见行算）。
     * 样式层靠这一格在竖线底部让出缺口——没有它，相邻两组的线首尾相接、读成一条。
     */
    if (this.quoteTails.has(r.block.id)) el.dataset.quoteTail = '1'
    // 行的派生物都是构造期写死的：盖章记下「画这行时的模型修订号」，保留行快路
    // （`holdRows`）据此判断「这行画下之后模型动过没有」——动过就整体退回全量重建。
    el.dataset.rev = String(this.ed.store.revision)
    return el
  }

  /** 行元素被换过 ⇒ `data-caret` 跟着旧元素丢了：缓存作废，光标标记与块选区漆层重打 */
  private repaintOverlays(): void {
    this.caretMarks = ''
    this.markCaret()
    this.ed.bsel.paintBlockSel()
    this.ed.paintMirrorSelection()
  }

  /** 供协作对象（块选区）在收掉模型选区时同步重打光标标记 */
  markCaret(): void {
    /**
     * 判据是「浏览器此刻有没有在这一行画光标」，所以读**活的 DOM 选区**：
     *   · 焦点不在本编辑视图（里层岛/按钮）⇒ 没有；
     *   · 选区落在正文槽之外（点折叠键/块标这类不可编辑件）⇒ 没有；
     *   · DOM 选区暂时丢了（rangeCount 0，覆盖层关闭/重画途中）⇒ 模型记忆仍是权威，
     *     按 `sel` 标（`syncSel` 的 restoreSel 分支会把它投影回来）。
     */
    if (!this.ed.ownFocus()) {
      this.paintCaretMark('')
      return
    }
    const dom = document.getSelection()
    if (dom && dom.rangeCount > 0) {
      const node = dom.anchorNode
      const el = node instanceof Element ? node : node?.parentElement ?? null
      const tx = el?.closest<HTMLElement>('.tx')
      if (!tx) {
        this.paintCaretMark('')
        return
      }
      const row = tx.closest<HTMLElement>('.blk[data-block-id]')
      if (row?.dataset.blockId) {
        this.paintCaretMark(row.dataset.blockId)
        return
      }
    }
    this.paintCaretMark(this.ed.sel?.aBlock ?? '')
  }

  /**
   * **没有活选区了**（焦点在非编辑件上，或 DOM 选区落到正文槽之外）⇒ 撤掉「这一行有光标」。
   *
   * 模型选区（`sel`）是命令的最后落点，必须留着；但视觉标记只回答「浏览器此刻有没有
   * 在这一行画光标」。点击折叠键/块标这类不可编辑件时浏览器可能既不清焦点、也不把
   * 选区放回 `.tx`——只读 `sel` 会让空标题的占位一直被藏住（用户报「点别的不可编辑
   * 区域，标题不恢复」）。
   */
  clearCaretMark(): void {
    this.paintCaretMark('')
  }

  private paintCaretMark(id: string): void {
    const prev = this.caretMarks
    /**
     * 同一行里打字时光标块不变，但**名字行该不该占位**会随内容空/非空翻转：
     * 不刷新这一格，写完一句说明再失焦，行会按旧的 `data-name-hidden` 藏回去。
     */
    if (id === prev) {
      this.refreshNameHidden(id)
      return
    }
    this.caretMarks = id
    for (const el of Array.from(this.ed.container.querySelectorAll<HTMLElement>('.blk'))) {
      if (el.dataset.blockId === id) el.dataset.caret = '1'
      else delete el.dataset.caret
    }
    this.refreshNameHidden(prev)
    this.refreshNameHidden(id)
  }

  /** 按**此刻的内容**重判这一行要不要藏名字行（编辑期、内容补丁与失焦走同一份）。 */
  private refreshNameHidden(id: string): void {
    if (id === '') return
    const el = this.ed.blockEl(id)
    const b = this.ed.store.find(id)
    if (!el || !b) return
    this.syncNameHidden(el, b)
  }

  /**
   * 名字行与行 chrome 有两个内容派生的格（`data-name-hidden`／`data-row-chrome`）：
   * 只改正文时必须原地更新，不能为它们换掉整行（身体宿主会跟着搬家）。
   */
  private syncNameHidden(el: HTMLElement, b: Block): void {
    const bodyHidden = el.dataset.bodyCollapsed === '1' || el.dataset.collapsed === '1'
    if (nameRowHidden(b, bodyHidden, assetNameKindOf(b))) {
      el.dataset.nameHidden = '1'
      const chrome = el.querySelector(
        ':scope > .blk-tags, :scope > .blk-code-lang, :scope > .blk-doc-badge, :scope > .blk-cite, :scope > .blk-kind, :scope > .blk-flow > .blk-tags',
      )
      el.dataset.rowChrome = chrome ? 'flow' : 'none'
    } else {
      delete el.dataset.nameHidden
      delete el.dataset.rowChrome
    }
  }

  /* ----------------------------------------------- 备注区间的常显标记 */

  /**
   * 被备注的区间在宿主正文里常显一层淡底（「这里有备注」的背景事实）。
   * 画的是**有活备注指向**的 anno：孤儿锚（备注删了）不画——读侧判活，
   * 删除路径零钩子，撤销也干净（删备注只删块，锚原样留着等备注回来）。
   *
   * 画笔与命中高亮同一机制（Custom Highlight，纯渲染层——往 `.tx` 里插标记
   * 会被 `readRuns` 当成内容，还会挪光标），底色淡一档（`--ui-anno-bg`）。
   */
  private paintAnnoMarks(): void {
    const idx = this.ed.store.index
    /**
     * **全库没有区间锚 ⇒ 不扫 doc、不查 DOM**。备注是少数派功能，绝大多数文档
     * 一个 anno 都没有；从前每次写都走整棵树＋一次全容器 `querySelectorAll`，
     * 等于给「没用到备注」的用户每帧付两笔 O(n)。
     */
    if (idx.annos.size === 0) {
      if (this.annoSpans.size > 0) {
        this.annoSpans = new Map()
        clearHits(this.annoKey)
      }
      return
    }
    const blocks = new Map<string, AnnoHitSpan[]>()
    walkForest(this.ed.doc.roots, (b) => {
      if (!b.annos || b.annos.length === 0) return
      const live = new Set<string>()
      for (const e of idx.relations.get(b.id) ?? []) {
        if (e.kind === 'annotates' && e.propId) live.add(e.propId)
      }
      if (live.size === 0) return
      const spans = b.annos
        .filter((a) => live.has(a.id))
        .map((a) => ({ annoId: a.id, ...a.range }))
      if (spans.length > 0) blocks.set(b.id, spans)
    })
    // 画层与命中判定同一份区间（hover tip 读它）——同帧同源，不会漂
    this.annoSpans = blocks
    paintHits(this.ed.container, blocks, this.annoKey, '--ui-anno-bg')
  }

  /**
   * hover 命中那一段的加深画笔（「这段可以点」的确认反馈）。
   * 常显层与 hot 层分 key 分 token：两档样式靠两把 highlight 叠出来。
   */
  paintAnnoHot(hit: { blockId: string; annoId: string } | null): void {
    if (!hit) {
      clearHits(this.annoHotKey)
      return
    }
    const anno = this.ed.store.find(hit.blockId)?.annos?.find((a) => a.id === hit.annoId)
    const blk = this.ed.container.querySelector<HTMLElement>(`.blk[data-block-id="${hit.blockId}"]`)
    const tx = rowTxEl(blk)
    if (!anno || !tx) {
      clearHits(this.annoHotKey)
      return
    }
    const r = rangeAtSpan(tx, anno.range)
    if (!r) {
      clearHits(this.annoHotKey)
      return
    }
    paintHits(this.ed.container, new Map([[hit.blockId, [anno.range]]]), this.annoHotKey, '--ui-anno-bg-hot')
  }

  /** 被备注区间的 tip 文本：备注块的正文投影（多条换行平铺） */
  annoNoteText(blockId: string, annoId: string): string {
    const notes: string[] = []
    for (const e of this.ed.store.index.relations.get(blockId) ?? []) {
      if (e.kind !== 'annotates' || e.propId !== annoId) continue
      const note = this.ed.store.find(e.from)
      if (note) notes.push(plainText(note.content))
    }
    return notes.join('\n')
  }

  /** 被备注区间的屏幕矩形（浮窗定锚用；区间不在这一屏 ⇒ null——浮层锚函数返回 null 即自动关） */
  annoRect(blockId: string, annoId: string): DOMRect | null {
    // 直接从块数据取区间：刚创建时画层缓存（rAF）还没建，不能依赖 annoSpans
    const anno = this.ed.store.find(blockId)?.annos?.find((a) => a.id === annoId)
    if (!anno) return null
    const blk = this.ed.container.querySelector<HTMLElement>(`.blk[data-block-id="${blockId}"]`)
    const tx = rowTxEl(blk)
    if (!tx) return null
    if (anno.range.start === anno.range.end) return (blk?.querySelector('.blk-asset-body') ?? tx).getBoundingClientRect()
    return rangeAtSpan(tx, anno.range)?.getBoundingClientRect() ?? null
  }

  /** ⌥-click 命中判定：坐标 → 被备注的（块，锚）。与 hover 同一份缓存，与画层同源 */
  annoHitAt(x: number, y: number): { blockId: string; annoId: string } | null {
    if (this.annoSpans.size === 0) return null
    const el = document.elementFromPoint(x, y)
    const blk = el?.closest<HTMLElement>('.blk')
    const blockId = blk?.dataset?.['blockId']
    if (!blk || !blockId || !this.ed.container.contains(blk)) return null
    const tx = rowTxEl(blk)
    if (!tx) return null
    const offset = offsetAtPoint(tx, x, y)
    if (offset === null) return null
    const span = spanAt(this.annoSpans.get(blockId) ?? [], offset)
    return span ? { blockId, annoId: span.annoId } : null
  }

  /** 重画排进下一帧（合并同一帧里的多笔写）；组合期不画（DOM 还没落定） */
  scheduleAnnoPaint(): void {
    if (this.annoPaintQueued || typeof requestAnimationFrame === 'undefined') return
    this.annoPaintQueued = true
    requestAnimationFrame(() => {
      this.annoPaintQueued = false
      /**
       * **这里只问「能不能画」，不能记一笔延迟重排**：备注画层只是叠在行上的
       * 一层漆，组合期跳过它不需要在组合结束后重做整屏 DOM（`deferWhileComposing`
       * 的欠账会让 reloader 在组合结束 200ms 后 `reloadFromStore → renderAll`）。
       * 组合结束时会由 `noteComposition` 主动再排一次这一笔（见 editor.ts）。
       */
      if (this.ed.composingNow()) return
      this.paintAnnoMarks()
    })
  }

  /** 当前窗口盖住的行区间（`renderAll` 的非虚拟路径是整段） */
  private winFrom = 0
  private winTo = 0

  /**
   * **渲染落定期**：这一拍正在换 DOM 时标在编辑器容器上，届时 CSS 对所有后代
   * 关掉过渡。理由：新挂出的节点若正好落在指针下，浏览器会把 `:hover` 的
   * `opacity 0 → 0.6` 当作一次状态变化播放——节点本来是带着 hover 状态出生的，
   * 不该淡入一次（后退/前进/新建块时整片图标「闪一下」就是它）。
   *
   * 只换了几行时只标那几行：标整个容器会让一屏的块标各重算两遍样式。
   * 只关这一拍，两帧后摘掉；节点存活之后的真实 hover 过渡不受影响。用 token
   * 而不是定时器：渲染密集时每次重排都刷新起点，不会在两次重排之间过早放开。
   */
  private settleToken = 0
  private settleQueued = false
  /** 行一增一减，指针没动、底下却换了行：悬停的那一行和它的邻居、段尾空槽也不播过渡 */
  private underPointer(): HTMLElement[] {
    const out = [...this.ed.container.querySelectorAll<HTMLElement>(':scope > .sec > .sec-mount')]
    const at = this.ed.container.querySelector<HTMLElement>(':scope > .sec > :hover')
    for (const dir of ['previousElementSibling', 'nextElementSibling'] as const) {
      let el: Element | null = at
      for (let i = 0; i < 4 && el instanceof HTMLElement; i++, el = el[dir]) out.push(el)
    }
    return out
  }

  private readonly settling = new Set<HTMLElement>()
  private markRenderSettling(targets: readonly HTMLElement[] = [this.ed.container]): void {
    for (const el of targets) {
      el.dataset.renderSettling = '1'
      this.settling.add(el)
    }
    if (this.settling.size === 0) return
    const release = (): void => {
      for (const el of this.settling) delete el.dataset.renderSettling
      this.settling.clear()
    }
    const token = ++this.settleToken
    if (this.settleQueued) return
    if (typeof requestAnimationFrame === 'undefined') {
      release()
      return
    }
    this.settleQueued = true
    const raf = (fn: FrameRequestCallback): void => {
      requestAnimationFrame(fn)
    }
    const step = (phase: number, seen: number): void => {
      raf(() => {
        if (!this.settleQueued) return
        const cur = this.settleToken
        // 刚又有一次渲染 ⇒ 从头保证这一版 DOM 至少带着「无过渡」错开一帧
        if (cur !== seen) {
          step(0, cur)
          return
        }
        if (phase < 1) {
          step(phase + 1, seen)
          return
        }
        this.settleQueued = false
        release()
      })
    }
    step(0, token)
  }

  /**
   * **这一行是不是单主体屏的根行**（`focusRootOf` 是唯一判据：装载形状只有一个根）。
   *
   * 判「角色」只在这里做一次：根行＝管理档（管这一块），其余行＝读值投影。
   * 行下管理档按这一个函数判根行；抽屉恒画完整属性，不再按聚焦路由。
   */
  private subjectRootRow(id: string): boolean {
    return id === focusRootOf(this.ed.doc.roots)
  }

  private isSingleJournal(r: VisibleRow): boolean {
    return this.ed.focusSurface && r.depth === 0 && isJournalBlock(r.block) && !this.ed.isJournalFeed?.()
  }

  /** 这一行是不是主编辑面的单主体屏根行（封面/大标题/估高共用这一份判据；日记日期根不走这一套） */
  private isSubjectRoot(r: VisibleRow): boolean {
    return this.ed.focusSurface && r.depth === 0 && this.subjectRootRow(r.block.id) && !isJournalBlock(r.block)
  }

  /** 单主体屏根行此刻封面的估高（与渲染同一份 `coverDisplayOf` / `coverRowHeightOf`） */
  private subjectCoverHeight(r: VisibleRow): number {
    if (!this.isSubjectRoot(r)) return 0
    const autoProp = automaticCoverPropOf(r.block, this.ed.store.blocks, this.deriveOf())
    const display = coverDisplayForView(r.block, (id) => this.ed.store.find(id), assetRefView, autoProp)
    return coverRowHeightOf(display)
  }

  /** 封面层钩子（整行渲染与预览局部刷新共用一份） */
  private coverHooksOf(id: string): Omit<CoverDomHooks, 'onOuterHeight'> {
    const block = this.ed.store.find(id)
    return {
      find: (x) => this.ed.store.find(x),
      refView: assetRefView,
      automaticProp: block ? automaticCoverPropOf(block, this.ed.store.blocks, this.deriveOf()) : '',
      onAssetError: this.ed.events.onAssetError ?? markAssetMissing,
      ...(this.ed.events.coverHeight
        ? { commitHeight: (height: number) => this.ed.events.coverHeight?.(id, height) }
        : {}),
      ...(this.ed.events.coverY ? { commitY: (y: number) => this.ed.events.coverY?.(id, y) } : {}),
      ...(this.ed.events.coverConfigure
        ? { configure: (anchor: HTMLElement) => this.ed.events.coverConfigure?.(id, anchor) }
        : {}),
      ...(this.ed.events.coverClear ? { clear: () => this.ed.events.coverClear?.(id) } : {}),
    }
  }

  /**
   * 拖拽预览变化：**原地只改已有封面的图源**，不换行也不换节点。
   * 行内管理档里正在拖的缩略图就住在这一行里——换行或换兄弟节点都会让浏览器中断原生拖拽。
   */
  refreshCoverPreview(id: string, propId: string): void {
    const block = this.ed.store.find(id)
    const el = this.ed.blockEl(id)
    const row = this.ed.rowOf(id)
    if (!block || !el || !row || !this.isSubjectRoot(row)) return
    const activeProp = coverConfigOf(block)?.prop ?? automaticCoverPropOf(block, this.ed.store.blocks, this.deriveOf())
    if (activeProp !== propId) return
    const old = el.querySelector<HTMLElement>(':scope > .blk-cover')
    if (!old) return
    previewCoverImageIn(old, block, this.coverHooksOf(id))
  }

  /**
   * **这一行的管理档占几行**（`0` ＝ 不画）。
   *
   * `manageRows` 由装配层算（有值行 ＋ `+N`／展开后的待填 ＋ 段头），与它挂载时
   * 用的那份 `planManageFields` 是同一个函数——这里只把「谁是主体根」叠上去。
   */
  private manageSlotsOf(id: string): number {
    const fn = this.ed.events.manageRows
    if (!fn || !this.subjectRootRow(id)) return 0
    return fn(id)
  }

  /**
   * **一行占多高**（窗口占位与视口定位共用这一份）。
   *
   * 两处必须同源：占位高度用哪套估法，按滚动位置反查行号就得用同一套——否则
   * 「拖滚动条跨过一整窗」之后换窗会跳几行。所以把原先在 `applyWindow` 里的局部
   * 闭包提出来，两边都调它。
   */
  private rowHeight(
    r: VisibleRow,
    below: Map<string, BelowFields> | undefined,
    sectionGap = false,
    mountExtra = 0,
    rowExtra = 0,
  ): number {
    const propsRows = (id: string, data: BelowFields | undefined): number => {
      if (!this.ed.events.propsLine || !this.ed.events.propsRows || !data) return 0
      return this.ed.events.propsRows(id, data)
    }
    /**
     * **同一格的两个角色互斥**：主体根行画管理档（装配层给的 `manageRows`），其余行
     * 画块下行投影（`propsRows`）。两者都算就会把那一格的高度算两遍——滚动条偏大
     * 是这一格最容易犯的错（不报错，只在滚到底部露出来）。
     */
    const manage = this.manageSlotsOf(r.block.id)
    /**
     * **量到过就用实测**（见 `height-cache.ts`）：折行正文让估高系统性偏小，
     * 而这一行挂载过就说明它的真实高已知——没有理由再猜。
     * 实测值是**整行高**（头／属性行／折行都已包含），所以直接返回，不再叠加。
     */
    const height = this.heights.heightOf(r.block.id, () =>
      visibleRowHeight(
      r.block,
      this.extraHeads(r),
      /**
       * 身体看得见才占高 —— 两层折叠位都要看（`bodyVisible`）：只判 `isFolded`
       * 会让「只收了身体」的行在虚拟化里仍按带身体算，滚动条系统性偏大。
       */
      this.hasLiveBody(r),
      // 行数由装配层给（密度档 ＋ 单块展开）；没有这一格 ⇒ 不画属性区
      manage > 0 ? 0 : propsRows(r.block.id, below?.get(r.block.id)),
      // 主体根行的那一档取代块下行（同一格的两个角色，装配层只给一个）
      manage,
      // 代码身体看得见才占高（挂载一律读态；两层折叠位都要看——与上面身体同一条判据）
      blockTypeOf(r.block) === CODE_TYPE &&
        Boolean(this.ed.events.codeBody) &&
        bodyVisible(this.ed.doc, r.block.id),
      blockTypeOf(r.block) === MATH_TYPE &&
        Boolean(this.ed.events.mathBody) &&
        bodyVisible(this.ed.doc, r.block.id),
      // 封面（含与标题行的间距）；只在单主体屏根行，与渲染同一份判据
      this.subjectCoverHeight(r),
      // 单主体屏根行：大标题行高与冗余正文行的隐藏（与渲染层 rootDescriptionHidden 同源）
      this.isSubjectRoot(r),
      this.isSubjectRoot(r) && this.subjectLinks(r.block) !== null,
      ),
    )
    return height + (sectionGap ? JOURNAL_SECTION_GAP_H : 0) + mountExtra + rowExtra
  }

  /** 行里装着另一张视图（查询结果、自动化、镜像），而且没收起 */
  private hasLiveBody(r: VisibleRow): boolean {
    const { events } = this.ed
    const inline = Boolean(events.viewBody || events.automationBody || events.defBody) && rowHasInlineViewBody(r)
    const embed = Boolean(events.embedBody) && rowHasEmbedViewBody(r.block, (id) => this.ed.store.find(id))
    return (inline || embed) && bodyVisible(this.ed.doc, r.block.id)
  }

  /** 全部行都挂着：怎么滚都不用换窗 */
  coversAll(): boolean {
    return this.winFrom === 0 && this.winTo >= this.ed.rows().length
  }

  /** 这一行是不是已经贴着窗口边（虚拟化的滚动联动据此决定换不换窗） */
  needsRecenter(blockId: string): boolean {
    // 行下标查表（O(1)）：滚动事件里每次都问，`rows().findIndex` 是 O(全量行)
    const i = this.ed.rowPosition(blockId)
    if (i === undefined) return false
    const heights = this.ensureHeightIndex()
    const viewport = this.ed.port.height
    let anchorOffset = 0
    if (viewport > 0 && i >= this.winFrom && i < this.winTo) {
      const el = this.ed.blockEl(blockId)
      if (el) {
        anchorOffset = Math.max(
          0,
          this.ed.port.box().top - el.getBoundingClientRect().top,
        )
      }
    }
    return needsRecenterWindow(
      heights.index,
      i,
      { from: this.winFrom, to: this.winTo },
      { viewport, radius: this.ed.radius },
      anchorOffset,
    )
  }

  /**
   * **视口顶部那一行**（换窗的锚）。
   *
   * 已挂载的行按**真实几何**找；视口落进占位区（拖滚动条一气跨过一整窗）时，按与占位
   * 高度**同一份** `rowHeight` 从上往下累加——两边同源，所以定位与占位不会打架。
   */
  topRowId(): string | null {
    const rows = this.ed.rows()
    this.probe.topRowCalls++
    if (rows.length === 0) return null
    const box = this.ed.port.box()
    /**
     * 只扫**已挂载的窗口**：窗口外的行没有 DOM，`blockEl` 对每一行都是一次
     * 全容器选择器查询——旧写法在滚动事件里对全量行做这件事，是滚动路径上的 O(N)。
     * 非虚拟化时 `winFrom/winTo` 覆盖全量，行为与原来一致。
     */
    const from = Math.max(0, Math.min(this.winFrom, rows.length))
    const to = Math.max(from, Math.min(this.winTo, rows.length))
    this.probe.topRowRows += to - from
    if (!this.viewportTopInPlaceholder(box)) {
      // 行从上到下排着，折半找第一条底边过了视口顶的：滚动每一帧都要问，逐行量是滚动里最贵的一项
      let lo = from
      let hi = to
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        const el = this.ed.blockEl(rows[mid]!.block.id)
        // 中间有没挂出来的行就没法折半，老实从头找
        if (!el) {
          lo = from
          break
        }
        if (el.getBoundingClientRect().bottom > box.top) hi = mid
        else lo = mid + 1
      }
      for (let i = lo; i < to; i++) {
        const r = rows[i]!
        const el = this.ed.blockEl(r.block.id)
        if (!el) continue
        const rect = el.getBoundingClientRect()
        /**
         * 只认**与视口相交**的行：只判「底边在视口顶之下」会把一整段挂在视口外的行
         * 也算成顶部那一行（滚动一步跨过整窗时正中这一枪）。
         */
        if (rect.bottom > box.top && rect.top < box.bottom) return r.block.id
      }
    }
    // 视口落进占位区：按同一份前缀索引反查行下标（O(log N)），不再从上往下累加
    this.probe.topRowFallbacks++
    const y = box.top - this.ed.container.getBoundingClientRect().top
    const heights = this.ensureHeightIndex()
    return rows[heights.index.find(y)]?.block.id ?? rows[rows.length - 1]?.block.id ?? null
  }

  /**
   * 窗口化挂载：围绕锚点按视口高度成窗，同时保证上下不少于 radius 行。
   * 视口位置由它自己统一拥有：进入前抓视口锚、重建后按锚放回；`resetViewport` 是唯一例外
   * （换视图入口经 `renderAll` 传入），其余调用方不要再自己存/还 scrollTop。
   */
  applyWindow(centerId?: string, opts: { resetViewport?: boolean } = {}): void {
    /**
     * ⚠️ **组合期不重算窗口**（见 `deferWhileComposing`）。
     *    这条不是可有可无的：`applyWindow` 会 `container.textContent = ''` 再按窗口重新挂，
     *    承载块因此换成**另一个元素**（即使 `virtualize=false`，判据 `before === after` 为假）——
     *    那一下就把输入法的组合锚点摘掉了。
     */
    if (this.ed.deferWhileComposing()) return
    const resetViewport = opts.resetViewport === true
    this.withViewportAnchor(resetViewport, (anchor) => {
      // 抓完锚再标：先标的话，抓锚那次读几何会替马上要拆掉的行白算一遍样式
      this.markRenderSettling()
      const t0 = performance.now()
      const rows = this.ed.rows()
      this.probe.applyWindowCalls++
      const cid = centerId ?? anchor?.blockId ?? this.ed.sel?.aBlock ?? rows[0]?.block.id
      // 行下标走行位置表（O(1)），不再每次换窗把可见行扫一遍找中心
      let ci = cid !== undefined ? (this.ed.rowPosition(cid) ?? 0) : 0
      if (ci < 0 || ci >= rows.length) ci = 0
      const heights = this.ensureHeightIndex()
      // 围绕当前视口顶成窗：锚点行可能是一条高行，视口只露出它的下半截。
      // 只有锚定在当前视口锚时才用它的偏移；显式指定别的行时从那一行顶算起。
      const anchorOffset = anchor && cid === anchor.blockId ? Math.max(0, -anchor.delta) : 0
      const { from, to } = windowAroundRow(
        heights.index,
        ci,
        {
          viewport: this.ed.port.height,
          radius: this.ed.radius,
        },
        anchorOffset,
      )
      // 这一笔真正处理的行数：窗口切片（头/尾只是 O(log N) 前缀查询，不按行算）
      this.probe.applyWindowRows += to - from
      this.ed.embeds.disposeAll()
      this.resetTopPools()
      this.resetMountSlotObservers()
      this.ed.container.textContent = ''
      this.ed.resetRowEls()
      this.mounted.clear()
      // ⚠️ 祖先表对**全量** rows 算（上面已经拿到的就是全量可见行），
      //    不对下面 slice 重建 —— 否则窗口第一行的祖先全丢。
      this.rebuildAncestors()
      // 占位高度按**实际行高**累加：带别名头的行是两行，按 LINE_H 算会让长文档的
      // 滚动条与落点系统性偏小（越靠后偏得越多）。
      /**
       * 这一行在窗口外的占位高度。
       *
       * 「有没有视图体」有两种：正文里查询块的行内体（折叠时不算身体），
       * 与**露面块里的投影**（源的结果视图）。两者高度都来自 `VIEW_BODY_H` ——
       * 少算一处，带这种行的文档滚动条就系统性偏小。
       */
      /**
       * 头/尾占位的高度来自**前缀索引**：建表是一次性的（见 `ensureHeightIndex`），
       * 换窗本身只付 O(log N) 的前缀查询——不再对全量行 `slice().reduce()`。
       */
      const headH = heights.index.prefix(from)
      const tailH = heights.index.total - heights.index.prefix(to)
      /** 换窗判据要读「现在窗口盖住哪一段」 */
      this.winFrom = from
      this.winTo = to
      let headEl: HTMLElement | null = null
      let tailEl: HTMLElement | null = null
      if (from > 0) {
        headEl = this.placeholder(from, 'head', headH)
        this.ed.container.appendChild(headEl)
      }
      this.renderRows(rows.slice(from, to), to >= rows.length)
      if (to < rows.length) {
        tailEl = this.placeholder(rows.length - to, 'tail', tailH)
        this.ed.container.appendChild(tailEl)
      }
      /**
       * **挂完立刻记实测高**：这一窗的行现在都在 DOM 里，量得到真高。
       * 下一次换窗时它们落到占位区，`rowHeight` 就会读到实测值而不是估算
       * （见 `height-cache.ts`）。
       */
      this.measureRows(this.mounted)
      /**
       * ⚠️ **首窗的占位必须在这一步之后重算**：占位是在 `renderRows` 之前算的，
       *    那时这一窗的行还没量过 ⇒ 头尾占位用的是纯估算。不补这一步，
       *    「第一次打开长文档」看到的仍是偏小的总高，得滚一次才自愈
       *    （探针第一次复验就是这么被骗过去的：修了却读数不变）。
       *    重算很便宜——只是把已经算过的和重写一遍，不碰 DOM 结构。
       */
      if (headEl || tailEl) {
        // 窗口内的实测已经回填进索引（`measureRows` 的点更新），这里只重查前缀
        if (headEl) headEl.style.height = `${heights.index.prefix(from)}px`
        if (tailEl) tailEl.style.height = `${heights.index.total - heights.index.prefix(to)}px`
      }
      /**
       * **窗口外的行排队离屏量**：量完 `rowHeight` 就有真值，占位随之变准
       * （见 `scheduleOffscreenMeasure`）。这里只排队，不阻塞这一帧。
       */
      this.scheduleOffscreenMeasure()
      this.syncTailRowAttr()
      this.repaintOverlays()
      this.renderedDoc = this.ed.doc
      this.renderedFoldSig = this.foldSig()
      this.renderedWithEvents = this.eventsPresent()
      this.ed.events.mounted?.()
      this.syncMountedSectionMounts()
      this.probe.applyWindowMs += performance.now() - t0
    })
  }

  /** 这一行除正文外还占几条「整行头」（面包屑／别名头／来源说明的高度由 block-dom 统一算） */
  private extraHeads(r: VisibleRow): number {
    if (r.depth !== 0) return 0
    // 与渲染同一份门：关掉路径的装载不再为它留一行（虚拟化占位高度跟着缩）
    const hasTrail = this.ed.doc.paths !== false && (this.ed.doc.contexts?.get(r.block.id)?.length ?? 0) > 0
    const hasBack = Boolean(this.ed.onContextBack) && (this.ed.doc.expandedRoots?.has(r.block.id) ?? false)
    // 来源说明与面包屑同住 `.blk-context` 那一行：都在时仍是**一条**头，不是两条
    const hasNote = (this.ed.doc.rootNotes?.get(r.block.id) ?? '') !== ''
    // 备注来源与它们同一个槽：有它也一样只多一条头
    const hasSource = this.noteSourceOf(r.block, r.depth) !== undefined
    return hasTrail || hasBack || hasNote || hasSource ? 1 : 0
  }

  /**
   * 备注根的来源格：`Doc.noteSource === false` 的屏（备注栏／浮窗）已经说明了宿主，
   * 不再重复；其余装载（中心／页签／侧栏／查询列）都带着来路。
   *
   * 每次渲染现算（与行尾引用徽标同一条口径）：它是块上的事实派生出来的，
   * 宿主或锚一删、下一次重画就该变样，没有第二份缓存要失效。
   */
  private noteSourceOf(b: Block, depth: number): NoteSourceCell[] | undefined {
    if (depth !== 0 || this.ed.doc.noteSource === false) return undefined
    const cells = noteSourceCellsOf(b, this.ed.store.index)
    return cells.length > 0 ? cells : undefined
  }

  private placeholder(count: number, which: string, height = count * LINE_H): HTMLElement {
    const d = document.createElement('div')
    d.className = 'ph'
    d.dataset.ph = which
    d.dataset.count = String(count)
    d.contentEditable = 'false'
    d.setAttribute('aria-hidden', 'true')
    d.style.height = `${height}px`
    return d
  }


  /** 宿主 dispose 时调：摘掉本实例的两把画笔、清命中缓存（游离容器不再被重画） */
  disposeAnnoPaint(): void {
    this.annoSpans = new Map()
    clearHits(this.annoKey)
    clearHits(this.annoHotKey)
  }

  disposeMountObserver(): void {
    this.resetMountSlotObservers()
    this.mountObserver?.disconnect()
  }
}
