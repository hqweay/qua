/** 分组决定卡片摆放。单值组拖卡写属性，结构组拖卡换父，多值与派生组只展示归属。 */
import {
  assetRefKindOf,
  assetRefsOf,
  belowFieldsFor,
  blockRefsAsset,
  cardCoverRatioOf,
  cardLayoutOf,
  clickModsOf,
  constrainBelowFields,
  coverAssetOf,
  coverConfigOf,
  displayRowPropIds,
  dropMove,
  dropRefused,
  flatten,
  firstImageAssetOf,
  fieldRowsWithParent,
  groupsByStructure,
  imagesFirst,
  gutterFieldsFor,
  hasLiveChildren,
  nextCycleValue,
  displayDeriveOf,
  liveRollupFace,
  toggleChildrenCollapsed,
  typeDeclOf,
  blockLabel,
  blockSummary,
  isDerivedGroupKey,
  isMultiValueKey,
  readFormula,
  readRollup,
  isDocTreeTarget,
  openActionOf,
  sortRecords,
  type BelowFields,
  type Block,
  type FindBlock,
  type BlockStore,
  type DeriveStamp,
  type Doc,
  type FieldRow,
  type FoldState,
  type GutterField,
  type OpenAction,
  type RowDerive,
  type StructureGroup,
  type ViewConfig,
  type ViewRecord,
} from '../../core/index.ts'
import type { RowFoldSnapshot, SurfaceEditor } from '../block-ui/surface-editor.ts'
import { previewAssetImage } from '../block-ui/asset-value.ts'
import { renderBlockRows } from '../block-ui/block-rows.ts'
import { onPropsLineModeChange } from '../block-ui/props-line.ts'
import { renderFieldValue } from '../block-ui/field-value.ts'
import { EDIT_ISLAND_ATTR } from '../../view/editor/block-dom.ts'
import type { TagActionControls } from '../../view/editor/field-affordance.ts'
import { rowActFrom, type RowAct } from '../../view/editor/row-acts.ts'
import { bindDropTarget, clearDragBlock, dropZone, isRefDrag, setDragBlock, zoneHint } from '../../view/dnd.ts'
import { assetViewUsable } from '../../core/infra/assets.ts'
import { assetRefView, markAssetMissing, onAssetsChange } from '../../view/asset-views.ts'
import { t } from '../../core/infra/msg.ts'
import { bucketize, bucketLabel, orderBuckets, recordsForGrouping, selectionGroupOf, GROUP_UNSET, type GroupBucket, type SelectionGroup } from './grouping.ts'
import { viewNote } from './view-note.ts'
import { mountCardMasonry } from './card-masonry.ts'
import { flip } from '../motion.ts'

export interface ViewCardsDeps {
  tagActions?: TagActionControls
  /**
   * **一台按需的就地编辑器**（与表格标题格同一台）：点卡片里任意一行才建，
   * 装进**这一张卡里**（不是浮层）——子树的那一棵也归它（`editSubtree`）。
   */
  cell: SurfaceEditor
  /** 一行正文的**投影**（与正文同一条路：run/marks/引用/行内图） */
  project: (block: Block, into: HTMLElement) => void
  /**
   * **块下属性行**：与编辑器/岛**同一个渲染器**（装配层注入）。
   * 密度、「怎么排」入口、显示白名单都在那一份里——这里再配一遍就会漂：
   * 读卡摘要、编辑态一栏一行，进编辑卡片高度跳一行。
   */
  propsLine: (block: Block, data: BelowFields, into: HTMLElement) => void
  /** 图片块的身体（装配层给画法：查地址、画 `<img>`／缺字节的占位） */
  assetBody: (block: Block, into: HTMLElement) => void
  /** 图片工具条的“图内文字”：接线到命令面（复制／识别） */
  ocrAction?: (blockId: string) => void
  /** 读门面：块下属性行要整片森林（`belowFieldsFor` 一次算一批） */
  store: BlockStore
  records: () => ViewRecord[]
  view: () => ViewConfig | null
  /** 这一列可选的值（`select` 的选项块 id → 名字；没有选项的属性给空表＝按现出现的值分组） */
  choices: (propId: string) => readonly { id: string; label: string }[]
  /** 多值字段可分组，拖卡写值没有唯一动作 */
  cardinalityOf?: (propId: string) => 'one' | 'many'
  /** 写一格属性（拖卡落点） */
  setValue: (blockId: string, propId: string, value: unknown) => void
  clearValue: (blockId: string, propId: string) => void
  /**
   * **结构分组**（`groupByStructure`）：组＝容器的直接子块、记录＝组里的直接子块。
   * 只有 children 源有；按值分组时这份是空的（渲染器不读）。
   */
  structureGroups: () => readonly StructureGroup[]
  /** 拖卡进另一组＝把那块搬到组下面（结构事务，不是写值） */
  moveInto: (blockId: string, groupBlockId: string) => void
  /** 给一组加一张卡＝在组块末尾插一个子块（与大纲里 ↵＋Tab 同一条写路径） */
  insertCard: (groupBlockId: string) => void
  /**
   * 值分组列尾的「新建」：插一块**并写上这一列的值**（落点跟源语义走，
   * 见 `core.view/new-card`）；「未设置」列不写值。结构分组不用它（组头有「＋」）。
   */
  insertValueCard: (propId: string, raw: unknown) => void
  /**
   * 「新建」的**可用性判据**（每列现问）：能不能兑现「新卡出现在这一列」。
   * children 源恒真；查询源按出生形态的假块试条件——命中才显示按钮，
   * 不命中就不给（按钮出现即兑现，不出现即「这里长不出块」）。
   */
  canCreateAt: (propId: string, raw: unknown) => boolean
  openBlock: (blockId: string, place?: OpenAction) => void
  /** 点卡上的属性行 ⇒ 打开属性面板并聚焦那一栏 */
  inspect: (blockId: string, propId?: string) => void
  /**
   * **gutter 取值菜单**（普通 select／多值）：与编辑器同一个浮层，装配层注入。
   * 卡片读态画了图标就接它——不给点了没反应的件。
   */
  pickGutter: (blockId: string, propId: string, anchor: DOMRect) => void
  /** 左键点取值图标：先走点击自动化，未命中再开取值菜单 */
  clickGutter: (blockId: string, propId: string, anchor: DOMRect) => void
  /** 这一屏的折态变了（抬头按钮的文案/可见性跟着翻） */
  onFoldChange?: () => void
  /** 块标普通点击＝聚焦/打开（与编辑器同一条命令） */
  focusBlock: (blockId: string) => void
  /** 块标右键＝这一块的菜单（与编辑器同一个浮层；省略 ⇒ 不接） */
  blockMenu?: (blockId: string, anchor: DOMRect, trigger?: HTMLElement) => void
  /** 行级拖拽的落手：parentId 为 null ＝ 顶层；index 是落点下标（core 的 dropMove 计划） */
  moveRow: (blockId: string, parentId: string | null, index: number) => void
  /** `ref` 值的显示名（块下属性行用） */
  refLabel: (targetId: string) => string
  /** 把外态地址交给系统浏览器（块下属性行里的链接／外态资产） */
  openUrl: (url: string) => void
  /** **列头的值名解析**（ref 等值是块 id 的字段）：列头不露裸 id（判据见 grouping.ts） */
  valueLabel?: (propId: string, raw: unknown) => string | undefined
  /**
   * **身体回调（读态＝编辑态的同一批）**：只读代码壳＋查询/自动化/定义体＋语言徽章。
   *
   * 与卡片岛吃**同一份面级缓存**（宿主装配注入）：跨「进编辑／退编辑」身体是
   * 搬家收养不是重建。可返回回收函数——卡片把它们记进回收袋，换 DOM 前调。
   */
  codeBody?: (block: Block, into: HTMLElement) => (() => void) | void
  viewBody?: (block: Block, into: HTMLElement) => (() => void) | void
  automationBody?: (block: Block, into: HTMLElement) => (() => void) | void
  defBody?: (block: Block, into: HTMLElement) => (() => void) | void
  /** 语言徽章（活的：点它换语言，与岛内同一扇门） */
  codeLangMenu?: (blockId: string, anchor: DOMRect, trigger: HTMLElement) => void
  /**
   * **卡片选择**（查询/派生栏的批量目标集）：只读选中态，点选由宿主统一接（`bindRowPick`）。
   * 读 id 集，跨重画活着。
   */
  selection?: { has: (id: string) => boolean }
  /** 空态实话（与大纲/表格共用宿主同一份判据；省略回落旧文案） */
  empty?: () => { text: string; hint?: string }
}

/** 「未设置」这一列的内部键与分桶口径都住在 `grouping.ts`（表格的分组共用） */
const UNSET = GROUP_UNSET
type ValueGroup = GroupBucket & { label: string }

/**
 * 把已经在文档里的节点挪到末尾，不经过「摘下来」那一步。
 *
 * 屏外的卡不排版，占位高度靠浏览器记着它上次多高；摘下重挂会把这份记忆清掉，
 * 整面高度先塌一下再长回来。跨父节点挪不了时才退回老办法。
 */
function moveToEnd(list: HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void }, el: HTMLElement): void {
  if (list.moveBefore && el.isConnected && list.isConnected) list.moveBefore(el, null)
  else list.appendChild(el)
}

export class ViewCards {
  /** 引用解析用（呈现摘要现算名字）：组名与标签 chip 共用这一只箭头 */
  private readonly kbFind: FindBlock
  readonly root: HTMLElement
  private readonly deps: ViewCardsDeps
  private dragging = ''
  /** 读态正在拖的那一行（块标起拖；`null` ＝ 没有） */
  private draggingRow: HTMLElement | null = null
  // 追加页只能复用已经同步到当前库修订的卡，未处理的旧块改动仍须重画。
  private gridRevision = -1
  /** 这一批记录各自的块下属性行（一次算一批，逐卡只查表） */
  private below: Map<string, BelowFields> = new Map()
  /** 属性定义顺序中的第一张图片；只缓存当前记录块的派生读数。 */
  private firstImageProps = new Map<string, string>()
  /**
   * 上一次整片画的「形状」：布局 ＋ 每张卡 id ＋ 它在哪一列。显示排序只改顺序、
   * 不改形状 ⇒ 命中时把已有卡片节点搬成新序，不 replaceChildren（那会让卡片闪一下）。
   */
  private shapeSig = ''
  /** 上一次整片画的骨架与「不含显示白名单的卡面」：只有白名单变时就地补属性区，不拆卡 */
  private skeletonSig = ''
  private faceKeyNoDisplaySig = ''
  /**
   * **资产地址就绪/缺失时重画那几张卡**。
   *
   * 浏览器端字节从 IndexedDB 读出来才有 Blob 地址：首帧拿到空串，`drawAssetBody`
   * 画「取不到字节」的占位。编辑器那边有 `repaintBlock`，卡片没有订阅就会永远停在
   * 占位。只重画引用了这个 hash 的卡（与装配层那份判据同形）。
   */
  private readonly offAsset: () => void
  /** 「属性行怎么排」变了：投影面不是编辑器，靠这一条重画受影响的卡 */
  private readonly offMode: () => void
  private offMasonry?: () => void
  /**
   * **每张卡「只收身体」的那张表**（`Doc.bodyFolded` 的快照）：读态与编辑态是同一张卡
   * 的两个面，编辑里折起的图片身体退出后读态也要按它画。键＝卡的根块 id。
   */
  private readonly folds = new Map<string, FoldState>()
  /**
   * **每张卡的子树折叠表**（`Doc.folded` 的快照）：读态逐行折、编辑态原样带进带出。
   * 表按卡根 id 存放，键是子树里任意一行的块 id（子块也能单独折）。
   */
  private readonly treeFolds = new Map<string, FoldState>()
  /** 每张卡子树里各行的 gutter 件（与编辑器同一份派生；见 `refreshRowFields`） */
  private readonly gutters = new Map<string, readonly GutterField[]>()
  /** `rowDeriveOf` 的缓存（失效凭据和编辑器共用 `deriveStamp` 一份） */
  private deriveCache: { stamp: DeriveStamp; derive: RowDerive } | null = null

  constructor(deps: ViewCardsDeps) {
    this.deps = deps
    this.kbFind = (id) => deps.store.find(id)
    this.root = document.createElement('section')
    this.root.className = 'vcards'
    this.offMode = onPropsLineModeChange((blockId) => {
      if (!this.root.isConnected) return
      if (blockId === null) {
        this.render()
        return
      }
      // 正在写的那张不动（岛里的那一行随下一次收尾重画）；其余按新档重画这一张
      if (this.deps.cell.editingId === blockId) return
      if (this.cardNodes(blockId).length) this.repaintCard(blockId)
    })
    this.offAsset = onAssetsChange((hashes) => {
      const ids = this.cardRecords()
        .filter((r) => hashes.some((hash) => blockRefsAsset(r.block, hash)))
        .map((r) => r.block.id)
      if (ids.length > 0) this.sync(ids)
    })
  }

  dispose(): void {
    this.offMasonry?.()
    for (const el of this.cardNodes()) this.discardCardBodies(el)
    this.offAsset()
    this.offMode()
  }

  private cardRecords(): readonly ViewRecord[] {
    return groupsByStructure(this.deps.view())
      ? this.deps.structureGroups().flatMap((group) => group.records)
      : this.deps.records()
  }

  // 嵌套的查询也可能在画卡片，外层的选择、回收、重画只认本层直接成员。
  private cardNodes(id?: string, column?: Element): NodeListOf<HTMLElement> {
    const card = id === undefined ? '.vcard[data-block-id]' : `.vcard[data-block-id="${id}"]`
    if (column) return column.querySelectorAll<HTMLElement>(`:scope > .vcol-cards > ${card}`)
    return this.root.querySelectorAll<HTMLElement>(`:scope > ${card}, :scope > .vcol > .vcol-cards > ${card}`)
  }

  private skeletonOf(view: ViewConfig | null, groups: ValueGroup[], records?: readonly ViewRecord[]): string {
    const layout = cardLayoutOf(view)
    if (groupsByStructure(view)) return `${layout}|structure|${this.structureShapeOf()}`
    records ??= this.deps.records()
    const empty = records.length === 0 ? this.deps.empty?.() : undefined
    const emptySig = empty ? `|empty:${empty.text}|${empty.hint ?? ''}` : ''
    if (layout === 'grid') return `grid|${records.map((r) => r.block.id).sort().join(',')}${emptySig}`
    // 同一块可出现在多个组，签名逐组保留成员，排序变动仍复用组内节点。
    return JSON.stringify([layout, view?.groupBy, this.cardOpts(view).draggable, emptySig,
      groups.map((b) => [b.id, b.label, b.records.map((r) => r.block.id).sort()])])
  }

  /**
   * 卡面签名：preset、卡宽/空列开关、画廊的脸、**显示白名单**。
   *
   * 显示白名单不是排序：它改变每张卡里画什么（`below`），所以必须进形状签名。
   * 只放进 `sortSignature` 那一类「顺序」会走到 `reorderInPlace` 早退——配置写了、
   * 卡还是旧字段。旧库/其它 kind 的无关键不进来，免得一次无关配置把整片卡拆掉。
   * `withDisplay=false` 是就地补丁的比对键：除白名单外的卡面变了就得整片重画。
   */
  private faceKeyOf(view: ViewConfig | null, withDisplay: boolean): string {
    const display = withDisplay ? JSON.stringify(view?.displayProps ?? null) : ''
    const cols = view?.cards?.columns ?? 'auto'
    const g = view?.cards?.gallery
    if (!this.isGallery(view)) {
      return `block:${view?.cards?.size ?? 'm'}:${cols}:${view?.cards?.showEmpty === true}:${g?.cover ?? 'own'}:${g?.coverProp ?? ''}:${cardCoverRatioOf(view)}:${display}`
    }
    return `gallery:${g?.cover ?? 'own'}:${g?.coverProp ?? ''}:${cardCoverRatioOf(view)}:${g?.title === false ? 'notitle' : 'title'}:${cols}:${display}`
  }

  /** 这一张看法画的是画廊卡吗（缺省＝块卡） */
  private isGallery(view: ViewConfig | null = this.deps.view()): boolean {
    return view?.kind === 'cards' && view.cards?.preset === 'gallery'
  }

  /** 空快照是用户已展开。页面和标签显示正文时仍有该身份，不能按别名是否可见决定折叠。 */
  private treeFoldOf(root: Block): FoldState {
    const saved = this.treeFolds.get(root.id)
    if (saved) return saved
    return this.root.dataset.layout !== 'columns' && hasLiveChildren(root) && isDocTreeTarget(root)
      ? { [root.id]: true }
      : {}
  }

  /** 手动 sort 是主序；没有配置时才把有封面的记录稳定放前。 */
  private orderedRecords(records: readonly ViewRecord[], view: ViewConfig | null): ViewRecord[] {
    if (view?.sort && view.sort.length > 0) return sortRecords(records, view.sort)
    return imagesFirst(records, (r) => this.coverRefOf(r, view) !== '')
  }

  private coverRefOf(r: ViewRecord, view: ViewConfig | null): string {
    if (view?.cards?.gallery?.cover === 'none') return ''
    return coverAssetOf(r.block, view?.cards?.gallery?.coverProp, this.kbFind, this.firstImageProps.get(r.block.id) ?? '')
  }

  private blockCoverRefOf(r: ViewRecord, view: ViewConfig | null): string {
    if (view?.cards?.gallery?.cover === 'none') return ''
    const pin = view?.cards?.gallery?.coverProp
    const config = coverConfigOf(r.block)
    if (pin !== undefined && pin !== '' || config?.prop) {
      return coverAssetOf(r.block, pin, this.kbFind, this.firstImageProps.get(r.block.id) ?? '')
    }
    if (config?.off === true) return ''
    return this.firstImageProps.get(r.block.id) ?? ''
  }

  /**
   * 显示排序只改顺序、不改这一屏的卡片集合与分组。此时把已有的卡片节点按新序
   * 搬一遍即可（DOM 节点不变 ⇒ 封面不重载、滚动与 hover 不丢），
   * 不做 `replaceChildren`——那会把整批卡拆掉重建，肉眼就是「消失又出现」。
   * 处理网格与分组列内顺序；组成员变化等复杂形状仍走整片重画。
   *
   * ⚠️ **同序不搬**：就算目标位置和现在一样也会摘下重挂——节点身份
   * 没变、观感却是一整片闪（图层与悬停态全失效）。一次配置写入常常触发两次
   * `render()`，第二遍顺序已对，搬一遍纯属自闪；先比序、相等直接返回。
   */
  private reorderInPlace(view: ViewConfig | null, groups: ValueGroup[]): boolean {
    const reorder = (list: HTMLElement, records: readonly ViewRecord[]): boolean => {
      const ids = this.orderedRecords(records, view).map((r) => r.block.id)
      const nodes = [...list.querySelectorAll<HTMLElement>(':scope > .vcard[data-block-id]')]
      if (nodes.length !== ids.length) return false
      if (nodes.every((el, i) => el.dataset.blockId === ids[i])) return true
      const byId = new Map(nodes.map((el) => [el.dataset.blockId, el]))
      if (ids.some((id) => !byId.has(id))) return false
      for (const id of ids) moveToEnd(list, byId.get(id)!)
      return true
    }
    if (cardLayoutOf(view) === 'grid') return reorder(this.root, this.deps.records())
    const buckets = groupsByStructure(view) ? this.deps.structureGroups() : groups
    const lists = this.root.querySelectorAll<HTMLElement>(':scope > .vcol > .vcol-cards')
    // 骨架签名已校验组序；相同 blockId 在别组是另一张卡，不能用全局 id 表搬。
    return buckets.length === lists.length && buckets.every((b, i) => reorder(lists[i]!, b.records))
  }

  private appendGrid(view: ViewConfig | null): boolean {
    if (this.root.dataset.layout !== 'grid' || cardLayoutOf(view) !== 'grid' ||
        this.gridRevision !== this.deps.store.revision || this.shapeSig !== `${this.faceKeyOf(view, true)}|${this.skeletonSig}`) return false
    const records = this.deps.records()
    if (records.length <= this.root.childElementCount) return false
    const nodes = [...this.root.children] as HTMLElement[]
    if (!nodes.length || nodes.some((el) => !el.classList.contains('vcard'))) return false
    const old = new Set(nodes.map((el) => el.dataset.blockId))
    const added = records.filter((r) => !old.has(r.block.id))
    if (added.length + old.size !== records.length) return false
    this.refreshRowFields(added.map((r) => r.block), records)
    const sorted = this.orderedRecords(records, view)
    const kept = sorted.filter((r) => old.has(r.block.id))
    if (kept.length !== nodes.length || kept.some((r, i) => r.block.id !== nodes[i]!.dataset.blockId)) return false
    // 追加页中的有图记录可能排在旧卡之前。只插新卡，编辑中的岛与原生选区都留在原处。
    const opts = this.cardOpts(view)
    let i = 0
    for (const r of sorted) {
      if (old.has(r.block.id)) i++
      else this.root.insertBefore(this.card(r, opts), nodes[i] ?? null)
    }
    this.syncMasonry(view)
    this.skeletonSig = this.skeletonOf(view, [], records)
    this.shapeSig = `${this.faceKeyOf(view, true)}|${this.skeletonSig}`
    return true
  }

  private syncMasonry(view: ViewConfig | null): void {
    const layout = cardLayoutOf(view)
    const enabled = layout !== 'columns' && view?.cards?.masonry === true
    if (enabled === !!this.offMasonry) return
    if (!enabled) {
      this.offMasonry?.()
      this.offMasonry = undefined
      return
    }
    if (layout === 'grid') {
      this.offMasonry = mountCardMasonry(this.root)
      return
    }
    // 单列、至多一排或两张以内都不会出现可填的空隙。
    const columns = view?.cards?.columns
    const grids = this.root.querySelectorAll<HTMLElement>(':scope > .vcol > .vcol-cards')
    const off = [...grids].filter((list) => columns !== 1 && list.childElementCount > (columns ?? 2)).map(mountCardMasonry)
    this.offMasonry = () => { for (const stop of off) stop() }
  }

  render(): void {
    if (this.appendGrid(this.deps.view())) return
    // 整片重画会把正在编辑的那张卡的 DOM 换掉：先把这次编辑收尾
    this.deps.cell.commit()
    const view = this.deps.view()
    const layout = cardLayoutOf(view)
    this.root.dataset.layout = layout
    this.root.dataset.size = view?.cards?.size ?? 'm'
    this.root.dataset.preset = this.isGallery(view) ? 'gallery' : 'block'
    this.root.dataset.coverRatio = cardCoverRatioOf(view)
    const columns = view?.cards?.columns
    if (columns !== undefined) this.root.dataset.columns = String(columns)
    else delete this.root.dataset.columns
    const groups = this.valueGroups(view)
    const skeleton = this.skeletonOf(view, groups)
    const shape = `${this.faceKeyOf(view, true)}|${skeleton}`
    // 形状没变（只有显示排序变了）⇒ 就地搬节点成新序，不拆卡
    if (shape === this.shapeSig && this.reorderInPlace(view, groups)) {
      this.syncMasonry(view)
      return
    }
    /**
     * **骨架没变、只有显示白名单变了** ⇒ 就地补每张卡的属性区，不拆卡。
     * 整片拆建时卡节点全换、封面重载、身体壳重开——同一批卡、只改了「显哪几栏」，
     * 肉眼就是整表闪一下。补丁只动 `.vcard-props`（画廊）／每行 `.blk-props-line`
     * （块卡），卡节点与身体原封不动。补不齐（有卡找不到）才退回整片重画。
     */
    const faceNoDisplay = this.faceKeyOf(view, false)
    if (this.shapeSig !== '' && skeleton === this.skeletonSig && faceNoDisplay === this.faceKeyNoDisplaySig) {
      this.shapeSig = shape
      this.refreshRowFields(this.cardRecords().map((r) => r.block))
      if (this.patchPropsInPlace(view)) {
        this.syncMasonry(view)
        this.syncSelection()
        return
      }
    }
    this.shapeSig = shape
    this.skeletonSig = skeleton
    this.faceKeyNoDisplaySig = faceNoDisplay
    this.refreshRowFields(this.cardRecords().map((r) => r.block))
    // 旧卡的身体先回收（缓存「延后一拍」真拆）：新画的卡重新 open 同一块的身体
    // 会取消拆卸——查询体/代码壳的冻结与滚动因此跨整片重画活下来
    this.offMasonry?.()
    this.offMasonry = undefined
    for (const el of this.cardNodes()) this.discardCardBodies(el)
    this.root.replaceChildren()
    if (layout === 'grid') {
      this.renderGrid(view)
      this.gridRevision = this.deps.store.revision
    } else this.renderColumns(view, groups)
    this.syncMasonry(view)
    this.syncSelection()
  }

  /**
   * **每张卡的身体的回收袋**：换 DOM 前调一次。回收是「延后一拍」的（缓存语义），
   * 同一任务里新卡重新 open 同一块的身体会取消拆卸——身体实例因此跨重画活下来。
   */
  private readonly bodyBags = new WeakMap<HTMLElement, () => void>()

  private discardCardBodies(el: HTMLElement): void {
    this.bodyBags.get(el)?.()
    this.bodyBags.delete(el)
  }

  /**
   * **局部修补**（外部改了某几块）：只重画受影响的那几张卡。
   *
   * 整片重画会摘掉正在编辑那张卡的锚点（那台浮层是贴在一格上的），
   * 也会把滚动位置与 hover 一起丢掉 —— 与表格的 `patchRow` 同一条口径。
   * 记录掉出结果集时退回整片重画：分桶计数与列成员都得重算。
   */
  sync(ids: readonly string[], structural = false): void {
    if (ids.length === 0) return
    const view = this.deps.view()
    /**
     * 成员集合变了（插入/删除/移动子块）⇒ 局部修补补不出还没长 DOM 的新成员：
     * 它只能替换已存在的 `.vcard`，签名里的成员 id 一变就必须整片重画。
     * 形状签名已含布局＋每张卡 id＋分桶，与表格的 sameSeq 同一条判据；
     * 内容变化不动签名，仍走下面的按 id 修补（不摘正在编辑那张卡的锚点）。
     */
    const groups = this.valueGroups(view)
    if (`${this.faceKeyOf(view, true)}|${this.skeletonOf(view, groups)}` !== this.shapeSig) {
      this.render()
      return
    }
    if (cardLayoutOf(view) !== this.root.dataset.layout) {
      this.render()
      return
    }
    const wanted = new Set<string>()
    const recordIds = new Set(this.cardRecords().map((r) => r.block.id))
    /**
     * **子块的改动也要修到它的卡**：卡画的是记录的整棵子树，别处改了子块
     * （另一扇窗、命令层），按裸 id 修补只会命中「记录自己」⇒ 卡停在旧答案。
     * 改动 id 沿 parentOf 走到这一屏的某张卡为止，把它记成待修。
     */
    {
      const parentOf = this.deps.store.index.parentOf
      for (const id of ids) {
        let cur = id
        for (let hop = 0; hop < 64; hop++) {
          if (recordIds.has(cur)) {
            wanted.add(cur)
            break
          }
          const p = parentOf.get(cur)
          if (!p) break
          cur = p
        }
      }
    }
    /**
     * **搬走的块不会出现在新父的祖先链上**：通知只带被搬的块自己（它的 `parentOf`
     * 已经是新父），旧卡却仍画着那一行。结构变化时按**当前 DOM** 找回旧卡，
     * 把卡根一起记进待修——这比在命令层猜旧父更稳：拖拽、命令、删除、
     * 从别的视图搬入都走同一条。
     *
     * 只找**读态直接行**（`.vcard-body > .block-rows`）：编辑中的岛自己跟随 store，
     * 嵌套身体的同名行也不该在外层卡上再修一次。
     */
    if (structural) {
      // 已折的旧父没有子行 DOM，搬走最后一个孩子时只剩父行上的旧折叠钮可供比对。
      for (const row of this.root.querySelectorAll<HTMLElement>(
        '.vcard > .vcard-body > .block-rows > .blk[data-has-children="1"][data-collapsed="1"]',
      )) {
        const block = this.deps.store.find(row.dataset.blockId ?? '')
        if (block && hasLiveChildren(block)) continue
        const rootId = row.closest<HTMLElement>('.vcard')?.dataset.blockId
        if (rootId) wanted.add(rootId)
      }
      for (const id of ids) {
        for (const row of this.root.querySelectorAll<HTMLElement>(
          `.vcard > .vcard-body > .block-rows .blk[data-block-id="${id}"]`,
        )) {
          const rootId = row.closest<HTMLElement>('.vcard')?.dataset.blockId
          if (rootId !== undefined) wanted.add(rootId)
        }
      }
    }
    if (wanted.size === 0) return
    this.refreshRowFields(ids.map((id) => this.deps.store.find(id)).filter((b): b is Block => b !== undefined))
    const byId = new Map(this.cardRecords().map((r) => [r.block.id, r]))
    let lost = false
    const card = this.cardOpts(view)
    for (const el of this.cardNodes()) {
      const id = el.dataset.blockId ?? ''
      if (!wanted.has(id)) continue
      // 正在打字的那张不动：它的值就是用户刚打进去的，重建会把焦点与 IME 串一起丢
      if (this.deps.cell.editingId === id && el.querySelector(':scope > .vcard-body[data-editing]')) continue
      const r = byId.get(id)
      if (!r) {
        lost = true
        break
      }
      // 旧卡的身体先回收再换：新卡重新 open 同一块的身体会取消拆卸（收养不重建）
      this.discardCardBodies(el)
      el.replaceWith(this.card(r, card))
    }
    if (lost || !this.reorderInPlace(view, groups)) this.render()
    else if (cardLayoutOf(view) === 'grid') this.gridRevision = this.deps.store.revision
  }

  /**
   * 一次就地编辑结束：**只重画那一块**（整片重排会丢滚动与 hover，也会把刚提交的卡换掉）。
   * 记录掉出结果集时退回整片重画（分桶与计数都得重算）。
   *
   * 两张折表都按岛交回的快照对齐：读态与编辑态是同一个视图，退出时哪怕全部展开
   * （快照里没有那一位）也要把旧状态清掉，否则「编辑里展开、读态还收着」。
   */
  afterEdit(blockId: string, fold?: RowFoldSnapshot): void {
    const root = this.deps.store.find(blockId)
    if (fold?.folded || (root && hasLiveChildren(root))) this.treeFolds.set(blockId, fold?.folded ?? {})
    else this.treeFolds.delete(blockId)
    if (fold?.bodyFolded !== undefined) this.folds.set(blockId, fold.bodyFolded)
    else this.folds.delete(blockId)
    this.refreshRowFields(root ? [root] : [])
    this.repaintCard(blockId)
  }

  /** 同块多组共享折态，编辑收尾必须重画所有副本，否则刚关岛的那张会留空。 */
  private repaintCard(blockId: string): void {
    const view = this.deps.view()
    const r = this.cardRecords().find((x) => x.block.id === blockId)
    const cards = this.cardNodes(blockId)
    const groups = this.valueGroups(view)
    if (!r || !cards.length || (view?.groupBy && this.skeletonOf(view, groups) !== this.skeletonSig)) {
      this.render()
      return
    }
    // 旧卡的身体先回收再换：新卡重新 open 同一块的身体会取消拆卸（收养不重建）——
    // 这一笔与岛 teardown 同任务（onClose 同步触发），是「编辑→读」回程的时序缝
    const opts = this.cardOpts(view)
    for (const el of cards) {
      this.discardCardBodies(el)
      el.replaceWith(this.card(r, opts))
    }
    if (!this.reorderInPlace(view, groups)) this.render()
    else if (cardLayoutOf(view) === 'grid') this.gridRevision = this.deps.store.revision
  }

  /**
   * **只补属性区，不拆卡**（调用方已保证骨架与卡面其他位没变、且 `below` 已按新
   * 白名单重算）：画廊换 `.vcard-props` 那一格，块卡换每行 `.blk-props-line` 那一格
   * （有线更新、缺线在身体之前补挂、没栏了摘线）。卡节点、封面、身体全程不动。
   * 任一张卡对不上记录就整批放弃（返回 false 由调用方整片重画）——半补半旧不算数。
   */
  private patchPropsInPlace(view: ViewConfig | null): boolean {
    const byId = new Map(this.cardRecords().map((r) => [r.block.id, r]))
    const cards = [...this.cardNodes()]
    if (cards.length === 0 || cards.some((el) => !byId.has(el.dataset.blockId ?? ''))) return false
    if (this.isGallery(view)) {
      for (const el of cards) this.patchGalleryProps(el, byId.get(el.dataset.blockId ?? '')!, view)
      return true
    }
    for (const el of cards) {
      const rowsBox = el.querySelector<HTMLElement>(':scope > .vcard-body .block-rows')
      if (!rowsBox) return false
      for (const rowEl of rowsBox.querySelectorAll<HTMLElement>(':scope > .blk[data-block-id]')) {
        const bid = rowEl.dataset.blockId ?? ''
        const block = this.deps.store.find(bid)
        if (!block) return false
        const data = this.below.get(bid)
        const line = rowEl.querySelector<HTMLElement>(':scope > .blk-props-line')
        const wanted = data !== undefined && (data.rows.length > 0 || data.pendingRows.length > 0)
        if (wanted) {
          if (line) {
            this.renderProps(block, data, line)
          } else {
            // 补挂与首画同一副形状（编辑岛标记、登记位），位置在正文之后、身体之前
            const fresh = document.createElement('div')
            fresh.className = 'blk-props-line'
            fresh.contentEditable = 'false'
            fresh.setAttribute(EDIT_ISLAND_ATTR, '1')
            fresh.dataset.propsLineFor = bid
            rowEl.dataset.propsLine = '1'
            const bodyEl = rowEl.querySelector<HTMLElement>(
              ':scope > .blk-view-body, :scope > .blk-embed-body, :scope > .blk-code-host',
            )
            if (bodyEl) rowEl.insertBefore(fresh, bodyEl)
            else rowEl.appendChild(fresh)
            this.renderProps(block, data, fresh)
          }
        } else if (line) {
          line.remove()
          delete rowEl.dataset.propsLine
        }
      }
    }
    return true
  }

  /**
   * 读态的行 chrome 动作：与编辑器同一套 `data-*` 契约，执行器换成命令/回调。
   *
   * 折叠只动这一张卡的折表（视图状态）；勾选/取值走写命令（与编辑器同一个事务入口）。
   */
  private applyRowAct(cardId: string, act: RowAct): void {
    if (act.kind === 'fold') {
      this.toggleFold(cardId, act.blockId)
      return
    }
    if (act.kind === 'group-fold') {
      this.toggleGroupFold(cardId, act.blockId)
      return
    }
    if (act.kind === 'check') {
      const field = this.gutters.get(act.blockId)?.find((f) => f.propId === act.propId)
      if (!field) return
      const next = nextCycleValue(field.def, field.value)
      if (next.ok) this.deps.setValue(act.blockId, act.propId, next.value)
      return
    }
    this.deps.clickGutter(act.blockId, act.propId, act.el.getBoundingClientRect())
  }

  /** 拖拽落点判定读的是整片森林（卡片里的记录在真实树里有真实父子位） */
  private forestDoc(): Doc {
    return { roots: this.deps.store.blocks }
  }

  /** 落到「里面」：把目标从所有卡的折表里展开（否则搬进去的块被折着看不见） */
  private unfoldEverywhere(blockId: string): void {
    if (!this.treeFolds.has(blockId) && this.cardRecords().some((r) => r.block.id === blockId)) {
      this.treeFolds.set(blockId, {})
    }
    for (const [cardId, fold] of [...this.treeFolds]) {
      if (fold[blockId] !== true) continue
      const next = { ...fold }
      delete next[blockId]
      this.treeFolds.set(cardId, next)
    }
    this.deps.onFoldChange?.()
  }

  private endRowDrag(): void {
    this.draggingRow?.classList.remove('drag-src')
    this.draggingRow = null
    clearDragBlock()
  }

  /**
   * 导轨段：折/展**那一段祖先的直接子块**（整组同向）——与正文编辑器的
   * `toggleChildrenCollapse` 同一份核心判据；卡片只换一张折表。
   */
  private toggleGroupFold(cardId: string, ancestorId: string): void {
    const root = this.deps.store.find(cardId)
    if (!root) return
    const doc: Doc = { roots: [root], folded: { ...this.treeFoldOf(root) } }
    if (toggleChildrenCollapsed(doc, ancestorId) === null) return
    this.treeFolds.set(cardId, { ...doc.folded })
    this.repaintCard(cardId)
    this.deps.onFoldChange?.()
  }

  /**
   * 读态行头的「只收身体」钮：只动 `bodyFolded`，不碰子树折叠。
   * （两个轴的语义不同：这张表只藏身体那一格，子树折叠表藏子块。）
   */
  private setBodyFold(blockId: string, bodyFolded?: FoldState): void {
    if (bodyFolded !== undefined) this.folds.set(blockId, bodyFolded)
    else this.folds.delete(blockId)
    this.repaintCard(blockId)
  }

  /**
   * 读态/编辑态共用的子树折叠钮：翻这一张卡的 `treeFolds`。
   * 表按**卡根**存放，但键是任意一行（子块也能单独折）。
   */
  private toggleFold(cardId: string, blockId: string): void {
    const root = this.deps.store.find(cardId)
    if (!root) return
    const next = { ...this.treeFoldOf(root) }
    if (next[blockId] === true) delete next[blockId]
    else next[blockId] = true
    this.treeFolds.set(cardId, next)
    this.repaintCard(cardId)
    this.deps.onFoldChange?.()
  }

  /**
   * 抬头的「全部收起」有没有可见效果：至少一张卡带子块。
   * 和 outline 的 `topFoldable` 同一条判据——没子块的卡收起来什么都不变。
   */
  canFold(): boolean {
    return this.cardRecords().some((r) => hasLiveChildren(r.block))
  }

  /** 根行还有展开着的吗（抬头按钮文案随它翻面；只看卡根，与大纲「只作用顶层行」同一条） */
  anyExpanded(): boolean {
    return this.cardRecords().some(
      (r) => hasLiveChildren(r.block) && this.treeFoldOf(r.block)[r.block.id] !== true,
    )
  }

  /**
   * 整片收起／展开：只动**每张卡根**那一位（嵌套折态保留，与大纲「全部」同一条口径）。
   * 折态不进形状签名 ⇒ 清签名强制整片重画；否则同形状会走 `reorderInPlace` 早退。
   */
  toggleAll(): void {
    const roots = [...new Set(this.cardRecords().filter((r) => hasLiveChildren(r.block)).map((r) => r.block.id))]
    if (roots.length === 0) return
    const collapse = this.anyExpanded()
    for (const id of roots) {
      const next = { ...(this.treeFolds.get(id) ?? {}) }
      if (collapse) next[id] = true
      else delete next[id]
      this.treeFolds.set(id, next)
    }
    this.shapeSig = ''
    this.render()
    this.deps.onFoldChange?.()
  }

  /** 只有能写回唯一值或能换父的组才提供跨组拖拽与新建。 */
  private cardOpts(view: ViewConfig | null): { draggable: boolean } {
    if (groupsByStructure(view)) return { draggable: true }
    const key = view?.groupBy
    if (!key || isDerivedGroupKey(key) || isMultiValueKey(key, this.deps.cardinalityOf)) return { draggable: false }
    const def = this.deps.store.find(key)
    return { draggable: !def || (!readFormula(def) && !readRollup(def)) }
  }

  /** 卡片与编辑器共用的行派生（一次算一批；失效凭据共用 `deriveStamp` 一份） */
  private rowDerive(): RowDerive {
    const store = this.deps.store
    const c = this.deriveCache
    if (c !== null && store.matchesDeriveStamp(c.stamp)) return c.derive
    const index = store.index
    const derive = displayDeriveOf(store.blocks, index.blocks, undefined, liveRollupFace(store))
    this.deriveCache = { stamp: store.deriveStamp(), derive }
    return derive
  }

  /**
   * **行派生一次算一批**：子树里的每一行都要 gutter（关闭态/勾选/取值）与块下属性行，
   * 与编辑器吃同一份 `gutterFieldsFor`／`belowFieldsFor`。
   *
   * 参数是「这一批卡的根」；这里连同它们的子树一起算（读态也画子行）。
   * 逐卡现算会退化成「每张卡扫一遍定义/标签表」——批量只扫一次。
   */
  private refreshRowFields(blocks: readonly Block[], records?: readonly ViewRecord[]): void {
    if (blocks.length === 0) return
    const scope = new Map<string, Block>()
    const recordIds = new Set((records ?? this.cardRecords()).map((r) => r.block.id))
    const gallery = this.isGallery()
    if (gallery) {
      // 画廊卡只画记录自己那一块（没有行、没有子树）：属性行按记录现算
      for (const b of blocks) if (recordIds.has(b.id)) scope.set(b.id, b)
    } else {
      for (const b of flatten({ roots: [...blocks] })) scope.set(b.id, b)
    }
    if (scope.size === 0) return
    const rows = [...scope.values()]
    const derive = this.rowDerive()
    const parentOf = (id: string): Block | null => {
      const pid = this.deps.store.index.parentOf.get(id) ?? null
      return pid ? (this.deps.store.find(pid) ?? null) : null
    }
    const whitelist = this.deps.view?.()?.displayProps
    const wanted = displayRowPropIds(whitelist)
    const below = belowFieldsFor(rows, this.deps.store.blocks, parentOf, this.deps.store.index.blocks, { wanted, includeGutter: gallery }, derive)
    // 重算到的行先清掉旧答案：字段被摘掉时不能留一枚旧图标/旧属性行
    for (const id of scope.keys()) {
      this.gutters.delete(id)
      this.below.delete(id)
    }
    if (!gallery) {
      for (const [id, fields] of gutterFieldsFor(rows, this.deps.store.blocks, derive)) this.gutters.set(id, fields)
    }
    for (const [id, data] of below) this.below.set(id, data)
    // 属性行可被显示清单隐藏，封面仍须与目录使用同一份未裁剪的字段顺序。
    for (const id of this.firstImageProps.keys()) if (!recordIds.has(id)) this.firstImageProps.delete(id)
    for (const [id, block] of scope) {
      if (!recordIds.has(id)) continue
      const fields = fieldRowsWithParent(block, this.deps.store.blocks, parentOf(id), this.deps.store.index.blocks, derive)
      this.firstImageProps.set(id, firstImageAssetOf(fields))
    }
    // 掉出结果集的块不再留着（卡片重画时就不会去找它）
    for (const id of [...this.gutters.keys()]) if (!this.deps.store.find(id)) this.gutters.delete(id)
    for (const id of [...this.below.keys()]) if (!this.deps.store.find(id)) this.below.delete(id)
    // 白名单在场＝覆写（空数组＝只标题）：rich 默认给出的行被筛过——
    // 「视图只要这几格」优先于声明链；这是 S′6 优先级（视图 > 声明）的落地点
    this.below = constrainBelowFields(this.below, wanted)
  }

  /**
   * 网格：一格一张卡。
   *
   * 封面是**派生的**（正文第一张图），卡片不存「我选了哪张」；没有图也给一个首字位 ——
   * 「这张卡没图」不该看起来像「这张卡坏了」。
   */
  private renderGrid(view: ViewConfig | null): void {
    const records = this.orderedRecords(this.deps.records(), view)
    if (records.length === 0) {
      this.root.appendChild(this.emptyNote())
      return
    }
    const o = this.cardOpts(view)
    for (const r of records) this.root.appendChild(this.card(r, o))
  }

  private valueGroups(view: ViewConfig | null): ValueGroup[] {
    const key = view?.groupBy
    if (!key || groupsByStructure(view)) return []
    const choices = this.deps.choices(key)
    const labels = new Map(choices.map((c) => [c.id, c.label]))
    const records = recordsForGrouping(this.deps.records(), view)
    const { buckets, order } = bucketize(records, key, {
      choices: () => choices,
      groupOrder: view?.groupOrder,
      cardinalityOf: this.deps.cardinalityOf,
    })
    // 空组是可写分组的拖放落点。多值与派生分组只展示实际成员，避免为整库标签造空列。
    if (this.cardOpts(view).draggable && (view?.cards?.showEmpty === true || buckets.length > 0)) {
      const present = new Set(buckets.map((b) => b.id))
      for (const id of order) {
        if (!present.has(id)) buckets.push({ id, raw: id.startsWith('s:') ? id.slice(2) : undefined, records: [], unset: id === UNSET })
      }
    }
    const fallback = { choices: () => [], valueLabel: this.deps.valueLabel }
    return orderBuckets(buckets, order).map((b) => ({
      ...b,
      label: (typeof b.raw === 'string' ? labels.get(b.raw) : undefined) ?? bucketLabel(b, key, fallback),
    }))
  }

  private renderColumns(view: ViewConfig | null, groups: ValueGroup[]): void {
    if (groupsByStructure(view)) {
      this.renderStructureColumns(view)
      return
    }
    const card = this.cardOpts(view)
    for (const group of groups) this.root.appendChild(this.column(group, view?.groupBy ?? '', card))
    if (groups.length === 0) this.root.appendChild(this.emptyNote())
  }

  private groupCards(records: readonly ViewRecord[], card: { draggable: boolean }): HTMLElement {
    const list = document.createElement('div')
    list.className = 'vcol-cards'
    if (this.root.dataset.layout === 'rows') {
      list.dataset.layout = 'grid'
      for (const key of ['size', 'columns', 'coverRatio', 'preset']) {
        const value = this.root.dataset[key]
        if (value !== undefined) list.dataset[key] = value
      }
    }
    for (const r of this.orderedRecords(records, this.deps.view())) list.appendChild(this.card(r, card))
    return list
  }

  /** 空态：文案由 ViewHost 按源/条件给；独立实例回落旧句 */
  private emptyNote(): HTMLElement {
    const info = this.deps.empty?.()
    return info ? viewNote(info.text, info.hint) : viewNote(t('ui.cards.empty'))
  }

  private column(b: ValueGroup, propId: string, card: { draggable: boolean }): HTMLElement {
    const id = b.id
    const col = document.createElement('div')
    col.className = 'vcol'
    col.dataset.value = id === UNSET ? '' : id
    if (id === UNSET) col.dataset.unset = '1'

    const head = document.createElement('div')
    head.className = 'vcol-head'
    const name = document.createElement('span')
    name.className = 'vcol-name ui-ellipsis'
    name.textContent = b.label
    const count = document.createElement('span')
    count.className = 'vcol-count'
    count.textContent = String(b.records.length)
    head.append(name, count)
    col.appendChild(head)

    col.appendChild(this.groupCards(b.records, card))
    if (!card.draggable) return col

    /**
     * 列尾「新建」（看板软件的标准动作）：新卡**带着这一列的值**出生。
     * 与结构分组的「＋」对称——组＝块 ⇒ ＋ 在表头（插子块）；组＝值 ⇒ 新建在列尾
     * （插块＋写值，一笔事务）。「未设置」列不写值，新卡就落进「未设置」。
     * 出不出这颗按钮由 `canCreateAt` 现问：兑现不了的列不给按钮。
     */
    if (this.deps.canCreateAt(propId, b.unset ? undefined : b.raw)) {
      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'vcol-new'
      add.textContent = t('ui.cards.newCard')
      add.dataset.tip = t('ui.cards.newCardTitle')
      add.setAttribute('aria-label', t('ui.cards.newCardTitle'))
      add.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        // 先结束正在进行的编辑：改动时刻不该落在马上重排的列上
        this.deps.cell.commit()
        this.deps.insertValueCard(propId, b.unset ? undefined : b.raw)
      })
      col.appendChild(add)
    }

    /**
     * 落点：整列接卡。`dragover` 必须 `preventDefault` 才有 `drop` ——
     * 少了它浏览器会把这次拖动当成「没有落点」，而用户看到的是「拖过去弹回去」。
     * ⚠️ 多值键**不接拖**：把卡拖进某组是「写那格的值」，多值下没有唯一动作。
     */
    col.addEventListener('dragover', (e) => {
      if (this.dragging === '') return
      e.preventDefault()
      col.dataset.dropTarget = '1'
    })
    col.addEventListener('dragleave', () => {
      delete col.dataset.dropTarget
    })
    col.addEventListener('drop', (e) => {
      delete col.dataset.dropTarget
      if (this.dragging === '') return
      e.preventDefault()
      const blockId = this.dragging
      this.dragging = ''
      // 拖卡落点＝「同一个东西换位置」：让位动画包住这一次写（命令面改值不走这里＝瞬移）
      flip(
        this.root,
        '.vcard[data-block-id]',
        (el) => el.dataset.blockId ?? '',
        () => {
          if (b.unset) this.deps.clearValue(blockId, propId)
          else this.deps.setValue(blockId, propId, b.raw)
        },
        { priority: blockId },
      )
    })
    return col
  }

  /**
   * **按一级子块分组**：组＝容器的直接子块（真实块），记录＝它的直接子块。
   *
   * 与按值分组的三处差别是语义，不是样式：
   *   · 组**有身份** —— 组名读那一块、点开就是那一块；没有合成键、没有「未设置」；
   *   · 拖卡＝**换父**（结构事务），不是写那格的值；
   *   · 空组保留：它就是一个真实子块，还能拖卡进去。
   */
  private renderStructureColumns(view: ViewConfig | null): void {
    const groups = this.deps.structureGroups()
    if (groups.length === 0) {
      this.root.appendChild(viewNote(t('ui.cards.noGroups')))
      return
    }
    const o = this.cardOpts(view)
    for (const g of groups) this.root.appendChild(this.structureColumn(g, o))
  }

  private structureColumn(g: StructureGroup, card: { draggable: boolean }): HTMLElement {
    const col = document.createElement('div')
    col.className = 'vcol'
    // 组＝一个真实子块：用它的块 id（不是 `groupBy` 的合成值键）
    col.dataset.groupBlockId = g.block.id

    const head = document.createElement('div')
    head.className = 'vcol-head'
    const name = document.createElement('button')
    name.type = 'button'
    name.className = 'vcol-name ui-ellipsis'
    name.textContent = blockLabel(g.block, this.kbFind)
    name.dataset.tip = t('ui.cards.openGroup')
    name.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.deps.openBlock(g.block.id, openActionOf(e))
    })
    const count = document.createElement('span')
    count.className = 'vcol-count'
    count.textContent = String(g.records.length)

    /**
     * 「加一张卡」：与结构映射表表头的 ＋ 同一条写路径（在组块末尾插一个子块）。
     * 常显、透明度压低——它是这一列唯一「能让它长大」的动作。
     */
    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'vcol-add'
    add.dataset.tip = t('ui.cards.addCardTitle')
    add.setAttribute('aria-label', t('ui.cards.addCard'))
    add.textContent = '＋'
    add.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      // 先结束正在进行的编辑：否则改动时刻会落在一个马上重排的块上
      this.deps.cell.commit()
      this.deps.insertCard(g.block.id)
    })
    head.append(name, count, add)
    col.appendChild(head)

    col.appendChild(this.groupCards(g.records, card))

    /**
     * 落点：整列接卡。拖进来＝把卡**搬**到这一组下面（结构写、一次撤销），
     * 不是改属性值——组的身份是块，不是某个字段的取值。
     */
    col.addEventListener('dragover', (e) => {
      if (this.dragging === '') return
      e.preventDefault()
      col.dataset.dropTarget = '1'
    })
    col.addEventListener('dragleave', () => {
      delete col.dataset.dropTarget
    })
    col.addEventListener('drop', (e) => {
      delete col.dataset.dropTarget
      if (this.dragging === '') return
      e.preventDefault()
      const blockId = this.dragging
      this.dragging = ''
      // 换父落点与写值落点同一条原语：让位动画只挂在手势上
      flip(this.root, '.vcard[data-block-id]', (el) => el.dataset.blockId ?? '', () => this.deps.moveInto(blockId, g.block.id), {
        priority: blockId,
      })
    })
    return col
  }

  /** 结构分组的形状签名：组 id ＋ 每组的卡 id（变了才整片重画） */
  private structureShapeOf(): string {
    return JSON.stringify(this.deps.structureGroups().map((g) => [g.block.id, blockLabel(g.block, this.kbFind), g.records.map((r) => r.block.id)]))
  }


  /** 卡角：看板的拖拽手柄；不能拖的面没有这一格 */
  private corner(r: ViewRecord, o: { draggable: boolean }): HTMLElement | null {
    if (!o.draggable) return null
    const host = document.createElement('div')
    host.className = 'vcard-corner'
    host.appendChild(this.grip(r))
    return host
  }

  /** 卡片全量挂载，键盘和全选每块只认首次出现的位置。 */
  selectionOrder(): readonly string[] {
    return [...new Set(Array.from(this.cardNodes(), (el) => el.dataset.blockId!))]
  }

  selectionGroup(target: Element): SelectionGroup | undefined {
    const view = this.deps.view()
    if (!view?.groupBy) return undefined
    const col = [...this.root.children].find((el) => el.contains(target))
    if (!col) return undefined
    const key = col.getAttribute('data-value')
    if (key === null) return undefined
    return selectionGroupOf(view, key, () => this.selectionGroups())
  }

  private *selectionGroups(): Iterable<[string, readonly string[]]> {
    for (const col of this.root.children) {
      const key = col.getAttribute('data-value')
      if (key !== null) yield [key, Array.from(this.cardNodes(undefined, col), (el) => el.dataset.blockId!)]
    }
  }

  /** 选择态变了：只改已渲染卡的选中底色，不重画卡片 */
  syncSelection(): void {
    const sel = this.deps.selection
    if (!sel) return
    for (const card of this.cardNodes()) {
      const id = card.dataset.blockId ?? ''
      const on = sel.has(id)
      if (on) card.dataset.selected = '1'
      else delete card.dataset.selected
    }
  }

  private card(r: ViewRecord, o: { draggable: boolean }): HTMLElement {
    const el = this.isGallery() ? this.galleryCard(r, o) : this.blockCard(r, o)
    // 选中态是**卡的状态**：重画一张卡也要把它带回来
    if (this.deps.selection?.has(r.block.id)) el.dataset.selected = '1'
    return el
  }

  /**
   * **画廊卡**：扫一眼、点哪一个。封面＋名字＋`displayProps` 的只读值。
   *
   * 它不是块的行：不画子树/身体/gutter，不挂 inline 编辑器；点卡＝打开/聚焦那一块。
   * 所以它不违反「读编同一份行」——那条只约束块卡（`blockCard`）。
   */
  private galleryCard(r: ViewRecord, o: { draggable: boolean }): HTMLElement {
    const card = document.createElement('article')
    card.className = 'vcard vcard-gallery'
    card.dataset.blockId = r.block.id

    const view = this.deps.view()
    const cover = this.galleryCover(r, view)
    if (cover) card.appendChild(cover)

    const summary = document.createElement('div')
    summary.className = 'vcard-summary'
    /**
     * 封面就是脸时，标题行只画作者写的字：没有说明的图块不补一句
     * 「未命名图片」——整屏卡都挂同一句、没有区分信息（与展开态名字行
     * 不占位同一条判据，见 `nameRowHidden`）。没有图可看的卡（没封面／
     * 纯文字卡／字节还没到）才退回 `blockLabel` 的兜底脸。
     * 视图配了隐藏标题（`gallery.title === false`）则恒不画——干净画廊，
     * 连作者说明一起藏。
     */
    const titleText = blockSummary(r.block, this.kbFind)
    if (view?.cards?.gallery?.title !== false && (titleText !== '' || !cover)) {
      const title = document.createElement('div')
      title.className = 'vcard-title'
      title.textContent = titleText !== '' ? titleText : blockLabel(r.block, this.kbFind)
      summary.appendChild(title)
    }

    /**
     * 属性：值走 `field-value.ts` 的共享读投影（与块下属性行同一份，只切密度档）。点击整行 ⇒ 打开属性抽屉
     * 并聚焦那一栏（不离开画廊）；引用值／外链值各保留自己的落点。
     * `below` 已按视图 `displayProps` 白名单约束过（空数组＝只标题）。
     *
     * **显式的待填行照画**（名字＋「待填」，与块下行清单档同一副形状）：显式点名了
     * 这一栏，没值也是在场，藏起来等于告诉用户「没选这一栏」。跟随模式不画——
     * 那时待填仍只进计数，画廊保持「扫一眼认出这块」的密度。
     */
    const props = this.galleryPropsOf(r, view, card)
    if (props.childElementCount > 0) summary.appendChild(props)
    // 标题与属性都没有 ⇒ 摘要整格不挂：空摘要的 padding/flex 只剩一条空白带
    if (summary.childElementCount > 0) card.appendChild(summary)

    const corner = this.corner(r, o)
    if (corner) card.appendChild(corner)

    /**
     * 点卡＝打开/聚焦那一块（普通中心／⇧ 右槽／⌘ 新页签）。
     * 卡上没有内联编辑器，也没有行 chrome——一次点击只有一个动作。
     */
    card.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.vcard-grip')) return
      e.preventDefault()
      e.stopPropagation()
      this.deps.openBlock(r.block.id, openActionOf(e))
    })
    return card
  }

  private patchGalleryProps(card: HTMLElement, r: ViewRecord, view: ViewConfig | null): void {
    const fresh = this.galleryPropsOf(r, view, card)
    let summary = card.querySelector<HTMLElement>(':scope > .vcard-summary')
    const old = summary?.querySelector<HTMLElement>(':scope > .vcard-props')
    if (fresh.childElementCount === 0) {
      old?.remove()
      if (summary?.childElementCount === 0) summary.remove()
      return
    }
    if (!summary) {
      summary = document.createElement('div')
      summary.className = 'vcard-summary'
      card.insertBefore(summary, card.querySelector(':scope > .vcard-corner'))
    }
    if (old) old.replaceWith(fresh)
    else summary.appendChild(fresh)
  }

  /**
   * 画廊卡的属性区（整块现拼）：首画与「只改显示白名单」的就地补丁共用这一份——
   * 补丁只换这一格，封面与标题节点原封不动（换卡＝封面重载＝肉眼的闪）。
   */
  private galleryPropsOf(r: ViewRecord, view: ViewConfig | null, card: HTMLElement): HTMLElement {
    const props = document.createElement('div')
    props.className = 'vcard-props'
    const lineOf = (row: FieldRow, pending = false): HTMLElement | null => {
      const line = document.createElement('button')
      line.type = 'button'
      line.className = 'vcard-prop'
      line.dataset.propId = row.propId
      const name = document.createElement('span')
      name.className = 'vcard-prop-name'
      name.textContent = row.label
      const value = document.createElement('span')
      value.className = 'vcard-prop-value'
      const visible = renderFieldValue(value, row, {
        blockId: r.block.id,
        refLabel: (id) => this.deps.refLabel(id),
        openUrl: this.deps.openUrl,
        inspect: this.deps.inspect,
        surface: 'card',
        openRef: (targetId, e) => this.deps.openBlock(targetId, openActionOf(e)),
        ...(pending ? { pending: true } : {}),
      })
      if (!visible) return null
      line.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        this.deps.inspect(r.block.id, row.propId)
      })
      line.append(name, value)
      return line
    }
    // 手选的图片栏仍是查看原图的入口。跟随模式只省略已经单独展示的同一张图。
    const cover = view?.displayProps === undefined && card.querySelector(':scope > .vcard-cover > .vcard-cover-img')
      ? this.coverRefOf(r, view) : ''
    for (const row of this.below.get(r.block.id)?.rows ?? []) {
      if (cover && row.kind === 'asset') {
        const refs = assetRefsOf(row.value)
        if (refs.length === 1 && refs[0] === cover) continue
      }
      const line = lineOf(row)
      if (line) props.appendChild(line)
    }
    if (view?.displayProps !== undefined) {
      for (const row of this.below.get(r.block.id)?.pendingRows ?? []) {
        const line = lineOf(row, true)
        if (!line) continue
        line.dataset.propPending = '1'
        line.classList.add('vcard-prop-pending')
        props.appendChild(line)
      }
    }
    return props
  }

  private galleryCover(r: ViewRecord, view: ViewConfig | null): HTMLElement | null {
    const gallery = this.isGallery(view)
    const ref = gallery ? this.coverRefOf(r, view) : this.blockCoverRefOf(r, view)
    if (ref === '') return null
    const asset = assetRefView(ref)
    if (!assetViewUsable(asset)) return null

    const box = document.createElement('button')
    box.type = 'button'
    box.className = 'vcard-cover ui-bare'
    box.setAttribute('aria-label', t('ui.props.assetOpen'))
    box.addEventListener('click', (e) => {
      e.stopPropagation()
      previewAssetImage(ref, blockLabel(r.block, this.kbFind))
    })
    const img = document.createElement('img')
    img.className = 'vcard-cover-img'
    img.alt = ''
    const ratio = cardCoverRatioOf(view)
    if (ratio !== 'native') {
      box.style.aspectRatio = ratio.replace(':', ' / ')
      img.style.height = '100%'
    } else if (asset.w && asset.h && asset.w > 0 && asset.h > 0) {
      // 索引可能过期。宽高属性只在解码前提示比例，加载后由图片自身的尺寸接管。
      img.width = asset.w
      img.height = asset.h
    }
    img.addEventListener('error', () => {
      const card = box.parentElement
      box.remove()
      if (assetRefKindOf(ref) === 'internal') markAssetMissing(ref)
      // 外链失败不会触发资产库重画；恢复被这张封面替代的属性，不重新发起请求。
      const current = this.deps.view()
      if (gallery && card && current?.displayProps === undefined) this.patchGalleryProps(card, r, current)
    }, { once: true })
    img.src = asset.url
    box.appendChild(img)
    return box
  }

  /**
   * **块卡**：这一块的行（读态与编辑态同一份），点一行进子树编辑器。
   */
  private blockCard(r: ViewRecord, o: { draggable: boolean }): HTMLElement {
    const card = document.createElement('article')
    card.className = 'vcard'
    card.dataset.blockId = r.block.id

    const cover = this.galleryCover(r, this.deps.view())
    if (cover) card.appendChild(cover)

    /**
     * **卡片的身体就是这一块**：行、身体、子块、块下属性行，全由正文那一份行渲染器画
     * （`renderBlockRows`）——读态与编辑态因此是**同一份行**，点下去字不挪位。
     * 身体回调与岛吃同一份面级缓存：进编辑＝收养，退编辑＝搬回来。
     */
    const body = document.createElement('div')
    body.className = 'vcard-body'
    const folded = this.treeFoldOf(r.block)
    const rows = renderBlockRows(r.block, {
      tagActions: this.deps.tagActions,
      project: (b, into) => this.deps.project(b, into),
      assetBody: (b, into) => this.deps.assetBody(b, into),
      find: this.kbFind,
      parentOf: (id) => this.deps.store.index.parentOf.get(id) ?? null,
      below: (id) => this.below.get(id),
      propsLine: (b, data, into) => this.renderProps(b, data, into),
      ...(this.folds.has(r.block.id) ? { bodyFolded: this.folds.get(r.block.id) } : {}),
      folded,
      gutter: (id) => this.gutters.get(id),
      ...(this.deps.codeBody ? { codeBody: (b, into) => this.deps.codeBody?.(b, into) } : {}),
      ...(this.deps.viewBody ? { viewBody: (b, into) => this.deps.viewBody?.(b, into) } : {}),
      ...(this.deps.automationBody
        ? { automationBody: (b, into) => this.deps.automationBody?.(b, into) }
        : {}),
      ...(this.deps.defBody ? { defBody: (b, into) => this.deps.defBody?.(b, into) } : {}),
      ...(this.deps.codeLangMenu ? { codeLangMenu: this.deps.codeLangMenu } : {}),
      /** 读态的折叠钮必须活：翻**这一张卡**的折表（与编辑期同一张），不进编辑器 */
      bodyAction: (act, blockId) => {
        if (act === 'wide') {
          this.deps.openBlock(blockId, 'tabWide')
          return
        }
        if (act !== 'body-fold') return
        const cur = this.folds.get(r.block.id)
        const next: FoldState = { ...(cur ?? {}) }
        if (next[blockId]) delete next[blockId]
        else next[blockId] = true
        this.setBodyFold(r.block.id, Object.keys(next).length > 0 ? next : undefined)
      },
      ...(this.deps.ocrAction ? { ocrAction: this.deps.ocrAction } : {}),
    })
    // 换 DOM 前回收这一卡挂过的身体（缓存「延后一拍」真拆，重新 open 会取消）
    this.bodyBags.set(card, rows.dispose)
    body.appendChild(rows.el)
    /**
     * 就地编辑：点这一张卡里的**任意一行**都进同一台**子树编辑器**。
     * 已被编辑器接管的那张卡（正在写）里，点击属于编辑器自己——必须 stopPropagation。
     */
    body.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (this.deps.cell.editingId === r.block.id) {
        e.stopPropagation()
        return
      }
      /**
       * **块标左键＝聚焦/打开**（与正文编辑器同一个手势与同一条命令）：
       * 普通点＝聚焦；⇧＝右槽、⌘＝新页签（`openActionOf` 唯一取法）。
       * 不再落进下面的「点行＝进编辑」——块标不是正文。
       */
      const marker = target.closest<HTMLElement>('[data-focus-for]')
      if (marker?.dataset.focusFor && rows.el.contains(marker)) {
        e.preventDefault()
        e.stopPropagation()
        const place = openActionOf(e)
        if (place === 'center') this.deps.focusBlock(marker.dataset.focusFor)
        else this.deps.openBlock(marker.dataset.focusFor, place)
        return
      }
      /**
       * **行 chrome 先在读态兑现**：折叠三角／勾选／取值图标与编辑器同一份
       * `data-*` 契约（`rowActFrom` 解析）。只认**本卡自己的行**——嵌套身体的
       * 交互面归它自己，不能在这里被外层卡拦下。
       */
      const act = rowActFrom(target)
      if (act && rows.el.contains(act.el)) {
        e.preventDefault()
        e.stopPropagation()
        this.applyRowAct(r.block.id, act)
        return
      }
      // 属性行自己开面板（那是它的点击语义）；卡片那一层也认这一格、不会打开块
      if (target.closest('.blk-props-line')) return
      // 查询/自动化/定义的身体是**自己的交互面**（它自己的行、表单、按钮）：
      // 点击归它，不进这张卡的子树岛。判据是「这块身体属于本卡的哪些行」——
      // 卡片自己也可能长在别人的 `.blk-view-body` 里（行内查询体），那只外层
      // 身体不属于本卡，不能拿它当让路理由；反过来，本卡行里的嵌套身体必须让。
      const nestedBody = target.closest<HTMLElement>('.blk-view-body')
      if (nestedBody && rows.el.contains(nestedBody)) return
      // 修饰键仍是「打开」（Shift＝右槽、⌘＝新页签）：不因为正文可编辑就吞掉
      if (e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return
      e.stopPropagation()
      this.deps.cell.handleTreeClick(
        r.block.id,
        target,
        clickModsOf(e),
        { x: e.clientX, y: e.clientY },
        body,
        {
          folded,
          ...(this.folds.has(r.block.id) ? { bodyFolded: this.folds.get(r.block.id) } : {}),
        },
      )
    })
    /**
     * 行 chrome 的按压不挪焦点、不起划选（与编辑器同一条理由：它是一次动作，
     * 不是把光标放进正文）。只拦本卡自己的行，嵌套身体照旧。
     */
    body.addEventListener('mousedown', (e) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      const act = rowActFrom(target)
      if (act && rows.el.contains(act.el)) {
        e.preventDefault()
        e.stopPropagation()
      }
    })
    /** 右键状态标记/取值图标：开同一条取值菜单（不落回块菜单） */
    body.addEventListener('contextmenu', (e) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      // 块标右键＝这一块的菜单（与编辑器同一个手势）
      const marker = target.closest<HTMLElement>('[data-focus-for]')
      if (marker?.dataset.focusFor && rows.el.contains(marker)) {
        e.preventDefault()
        e.stopPropagation()
        this.deps.blockMenu?.(marker.dataset.focusFor, marker.getBoundingClientRect(), marker)
        return
      }
      const act = rowActFrom(target)
      if (!act || !rows.el.contains(act.el)) return
      if (act.kind !== 'pick' || !act.propId) return
      e.preventDefault()
      e.stopPropagation()
      this.deps.pickGutter(act.blockId, act.propId, act.el.getBoundingClientRect())
    })
    /**
     * **块标也是这一行的把手**（与正文编辑器同一颗、同一套 `data-drag-for`）：
     * 起拖只报块 id；落在本卡/别卡的某一行＝core 的 `dropMove` 三区计划。
     * 卡片右上角的 grip 仍是「卡」的把手（看板写值/搬组），两者载荷相同、语义不同。
     */
    const rowOf = (e: DragEvent): HTMLElement | null => {
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('.blk[data-block-id]')
      return el && rows.el.contains(el) ? el : null
    }
    const zoneAt = (e: DragEvent): { el: HTMLElement; id: string; zone: 'before' | 'after' | 'inside' } | null => {
      const el = rowOf(e)
      const id = el?.dataset.blockId
      if (!el || !id) return null
      let zone = dropZone(el, e.clientY)
      const target = this.deps.store.find(id)
      // 「里面」只给允许有子块的类型；其余折成 after（与编辑器 zoneAt 同一条）
      if (zone === 'inside' && target && typeDeclOf(target).children === 'none') zone = 'after'
      return { el, id, zone }
    }
    const clearMarks = (): void => {
      for (const el of body.querySelectorAll<HTMLElement>('[data-drop]')) delete el.dataset.drop
    }
    body.addEventListener('dragstart', (e) => {
      const handle = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-drag-for]')
      if (!handle?.dataset.dragFor || !rows.el.contains(handle)) return
      e.stopPropagation()
      this.draggingRow = handle.closest<HTMLElement>('.blk')
      this.draggingRow?.classList.add('drag-src')
      setDragBlock(e.dataTransfer, handle.dataset.dragFor, false)
    })
    body.addEventListener('dragend', () => this.endRowDrag())
    bindDropTarget(body, {
      targetId: (e) => zoneAt(e)?.id ?? null,
      accept: (id, e) => {
        const at = zoneAt(e)
        // 卡片只接「移动」：⌥ 引用式拖拽的落手是插一枚引用，这里没有那条写路径，
        // 就不亮提示（编辑器那边照旧接）
        if (isRefDrag()) return false
        if (!at || at.id === id || !this.deps.store.find(id)) return false
        return !dropRefused(this.forestDoc(), id, at.id, at.zone)
      },
      hint: (_id, e) => {
        const at = zoneAt(e)
        return at ? zoneHint(at.zone) : ''
      },
      effect: 'move',
      mark: (_id, e) => {
        clearMarks()
        const at = zoneAt(e)
        if (at) at.el.dataset.drop = at.zone
      },
      unmark: clearMarks,
      onDrop: (id, targetId, e) => {
        const at = zoneAt(e)
        clearMarks()
        if (!at || !targetId) return
        const plan = dropMove(this.forestDoc(), id, targetId, at.zone)
        if (!plan) return
        // 搬进折着的目标 ⇒ 先展开（否则新子块看不见）；落点读的是同一份 zone
        if (at.zone === 'inside') this.unfoldEverywhere(targetId)
        this.endRowDrag()
        this.deps.moveRow(id, plan.parentId, plan.index)
      },
    })
    card.appendChild(body)

    const corner = this.corner(r, o)
    if (corner) card.appendChild(corner)

    card.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null
      // 属性行 / 拖拽手柄不触发「打开这一块」；行内的**普通**点击是编辑（body 已吞），
      // 但带修饰键的行内点击是「打开」（⇧ 右槽／⌘ 新页签）——不能被 `.blk` 挡掉
      if (target?.closest('.blk-props-line, .vcard-grip')) return
      const mod = e.shiftKey || e.altKey || e.metaKey || e.ctrlKey
      if (!mod && target?.closest('.blk')) return
      this.deps.openBlock(r.block.id, openActionOf(e))
    })
    return card
  }

  /** 块下属性行：**同一个渲染器 ＋ 同一份输入**（密度/「怎么排」/白名单都在装配层） */
  private renderProps(b: Block, data: BelowFields, into: HTMLElement): void {
    this.deps.propsLine(b, data, into)
  }

  /**
   * **拖拽手柄**：卡身现在是编辑器，从卡身拖会变成选字；拖卡只能从这里发起
   * （与列布局的「拖卡＝写那格的值」是同一条路）。
   */
  private grip(r: ViewRecord): HTMLElement {
    const grip = document.createElement('div')
    grip.className = 'vcard-grip'
    grip.draggable = true
    grip.dataset.dragFor = r.block.id
    grip.dataset.tip = t('ui.cards.drag')
    grip.setAttribute('aria-label', t('ui.cards.drag'))
    grip.textContent = '⠿'
    grip.addEventListener('dragstart', (e) => {
      this.dragging = r.block.id
      e.dataTransfer?.setData('text/plain', r.block.id)
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
    })
    grip.addEventListener('dragend', () => {
      this.dragging = ''
    })
    // 手柄点击不该被当成「点卡片打开」
    grip.addEventListener('click', (e) => e.stopPropagation())
    return grip
  }
}
