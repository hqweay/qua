/**
 * **卡片**：一批记录、一张卡；容器由**分组键**决定——不分组＝网格（画廊），分组＝列（看板）。
 *
 * 三条判据：
 *   · **卡片的身体就是这一块**：行（含身体）＋ 子块行 ＋ 块下属性行，全部由 `renderBlockRows`
 *     用正文那一份行渲染器画。读态与编辑态**同一份行**；聚焦时交给那一台子树编辑器
 *     （`SurfaceEditor.editSubtree`）——卡片不是第二个编辑器，是同一台编辑器的落点。
 *   · **拖卡＝写属性，不是 re-parent**。列布局画的是一批记录（命中／子块），它们的父子关系
 *     与这一列无关；把卡拖到另一列只该改「这一格的值」。改结构的入口只有一个（大纲里的缩进）。
 *   · **空列与「未设置」都在**。空列让「把这个状态的东西挪走」有落点；
 *     「未设置」那一列让「还没填」的东西看得见 —— 藏起来等于告诉用户「这些不存在」。
 *
 * ⚠️ 布局是从 `groupBy` 派生的（`cardLayoutOf`），不另存一格：存了就会允许
 *    「分组了但排成网格」这种没有消费者的组合，也会让「下拉选了分组、屏幕没变成列」再度发生。
 */
import {
  assetRefKindOf,
  belowFieldsFor,
  blockRefsAsset,
  cardLayoutOf,
  clickModsOf,
  constrainBelowFields,
  coverAssetOf,
  displayRowPropIds,
  dropMove,
  dropRefused,
  flatten,
  groupsByStructure,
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
  openActionOf,
  sortRecords,
  type BelowFields,
  type Block,
  type CardsGalleryConfig,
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
import { renderBlockRows } from '../block-ui/block-rows.ts'
import { PROP_VALUE_ASSETS_SHOWN, appendAssetThumbValue, fieldRowText, onPropsLineModeChange } from '../block-ui/props-line.ts'
import { EDIT_ISLAND_ATTR, makeTagsEl } from '../../view/editor/block-dom.ts'
import { rowActFrom, type RowAct } from '../../view/editor/row-acts.ts'
import { bindDropTarget, clearDragBlock, dropZone, isRefDrag, setDragBlock, zoneHint } from '../../view/dnd.ts'
import { assetViewUsable } from '../../core/infra/assets.ts'
import { assetRefView, markAssetMissing, onAssetsChange } from '../../view/asset-views.ts'
import { t } from '../../core/infra/msg.ts'
import { bucketize, bucketLabel, orderBuckets, recordsForGrouping, GROUP_UNSET, type BucketizeOptions, type GroupBucket } from './grouping.ts'
import { viewNote } from './view-note.ts'
import { flip } from '../motion.ts'

export interface ViewCardsDeps {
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
  /** 字段基数解析：多值字段不做列分组（拖卡写值没有唯一动作） */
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
   * **卡片选择**（查询/派生栏的批量目标集）；省略 ⇒ 不画勾选角标。
   * 角标只在 hover/已选时显形；选中态读 id 集，跨重画活着。
   */
  selection?: {
    has: (id: string) => boolean
    pick: (id: string, extend: boolean, order: readonly string[]) => void
  }
}

/** 「未设置」这一列的内部键与分桶口径都住在 `grouping.ts`（表格的分组共用） */
const UNSET = GROUP_UNSET

export class ViewCards {
  /** 引用解析用（呈现摘要现算名字）：组名与标签 chip 共用这一只箭头 */
  private readonly kbFind: FindBlock
  readonly root: HTMLElement
  private readonly deps: ViewCardsDeps
  private dragging = ''
  /** 读态正在拖的那一行（块标起拖；`null` ＝ 没有） */
  private draggingRow: HTMLElement | null = null
  /** 本次 render 的键是不是多值（决定拖拽面：多值键禁拖，写路径只有单值有唯一动作） */
  private multi = false
  /** 这一批记录各自的块下属性行（一次算一批，逐卡只查表） */
  private below: Map<string, BelowFields> = new Map()
  /** 结构分组的形状签名（组 id ＋ 每组的卡 id）：变了才整片重画 */
  private structureShape = ''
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
      if (this.root.querySelector(`.vcard[data-block-id="${blockId}"]`)) this.repaintCard(blockId)
    })
    this.offAsset = onAssetsChange((hashes) => {
      const ids = this.deps
        .records()
        .filter((r) => hashes.some((hash) => blockRefsAsset(r.block, hash)))
        .map((r) => r.block.id)
      if (ids.length > 0) this.sync(ids)
    })
  }

  dispose(): void {
    this.offAsset()
    this.offMode()
  }

  /** 一次整片画的形状签名：卡面（preset/封面）＋ 布局 ＋ 每张卡在哪一列（**不含显示排序**） */
  private shapeOf(view: ViewConfig | null): string {
    return `${this.faceKeyOf(view, true)}|${this.skeletonOf(view)}`
  }

  /** 骨架签名：布局 ＋ 每张卡在哪一列（不含卡面）。卡面只有白名单变时，骨架不变 ⇒ 走就地补丁不拆卡 */
  private skeletonOf(view: ViewConfig | null): string {
    const layout = cardLayoutOf(view)
    const key = view?.groupBy ?? ''
    if (layout !== 'columns' || key === '' || groupsByStructure(view)) {
      return `${layout}|${this.deps.records().map((r) => r.block.id).join(',')}`
    }
    const o = this.bucketOpts(view)
    const { buckets } = bucketize(this.deps.records(), key, o)
    return `${layout}|${key}|` + buckets
      .map((b) => `${b.id}:${b.records.map((r) => r.block.id).join(',')}`)
      .sort()
      .join('|')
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
    if (!this.isGallery(view)) {
      return `block:${view?.cards?.size ?? 'm'}:${cols}:${view?.cards?.showEmpty === true}:${display}`
    }
    const g = view?.cards?.gallery
    return `gallery:${g?.cover ?? 'own'}:${g?.coverProp ?? ''}:${g?.coverRatio ?? '16:9'}:${g?.title === false ? 'notitle' : 'title'}:${cols}:${display}`
  }

  /** 这一张看法画的是画廊卡吗（缺省＝块卡） */
  private isGallery(view: ViewConfig | null = this.deps.view()): boolean {
    return view?.kind === 'cards' && view.cards?.preset === 'gallery'
  }

  /** 画廊封面比例（缺省 16:9；由根上的 data 交给 CSS） */
  private coverRatioOf(view: ViewConfig | null): string {
    return view?.cards?.gallery?.coverRatio ?? '16:9'
  }

  /**
   * 显示排序只改顺序、不改这一屏的卡片集合与分组。此时把已有的卡片节点按新序
   * `appendChild` 搬一遍即可（DOM 节点不变 ⇒ 封面不重载、滚动与 hover 不丢），
   * 不做 `replaceChildren`——那会把整批卡拆掉重建，肉眼就是「消失又出现」。
   * 只处理网格与值分组的列内顺序；结构分组/animated 换列等复杂形状仍走整片重画。
   *
   * ⚠️ **同序不搬**：`appendChild` 就算目标位置和现在一样也会摘下重挂——节点身份
   * 没变、观感却是一整片闪（图层与悬停态全失效）。一次配置写入常常触发两次
   * `render()`，第二遍顺序已对，搬一遍纯属自闪；先比序、相等直接返回。
   */
  private reorderInPlace(view: ViewConfig | null): boolean {
    const layout = cardLayoutOf(view)
    if (layout !== 'columns') {
      const ids = sortRecords(this.deps.records(), view?.sort).map((r) => r.block.id)
      const byId = new Map([...this.root.querySelectorAll<HTMLElement>('.vcard[data-block-id]')]
        .map((el) => [el.dataset.blockId ?? '', el]))
      if (ids.length === 0 || ids.length !== byId.size || ids.some((id) => !byId.has(id))) return false
      const domOrder = [...byId.keys()]
      if (domOrder.every((id, i) => id === ids[i])) return true
      for (const id of ids) this.root.appendChild(byId.get(id)!)
      return true
    }
    const key = view?.groupBy ?? ''
    if (key === '' || groupsByStructure(view)) return false
    const o = this.bucketOpts(view)
    const records = recordsForGrouping(this.deps.records(), view)
    const { buckets } = bucketize(records, key, o)
    if (buckets.length === 0) return false
    const cols = [...this.root.querySelectorAll<HTMLElement>('.vcol')]
    const byValue = new Map(cols.map((col) => [col.dataset.unset === '1' ? UNSET : (col.dataset.value ?? ''), col]))
    const allIds = new Set(buckets.flatMap((b) => b.records.map((r) => r.block.id)))
    const existing = [...this.root.querySelectorAll<HTMLElement>('.vcard[data-block-id]')]
    if (existing.length !== allIds.size || existing.some((el) => !allIds.has(el.dataset.blockId ?? ''))) return false
    const byId = new Map(existing.map((el) => [el.dataset.blockId ?? '', el]))
    // 先把每列的目标序与现序对齐收集：全列同序 ⇒ 一根手指都不动（见头注）
    const plans: { list: HTMLElement; ids: string[]; same: boolean }[] = []
    for (const b of buckets) {
      const col = byValue.get(b.id)
      if (!col) return false
      const list = col.querySelector<HTMLElement>('.vcol-cards')
      if (!list) return false
      const ids = b.records.map((r) => r.block.id)
      const domIds = [...list.querySelectorAll<HTMLElement>(':scope > .vcard[data-block-id]')].map(
        (el) => el.dataset.blockId ?? '',
      )
      plans.push({ list, ids, same: domIds.length === ids.length && domIds.every((id, i) => id === ids[i]) })
    }
    if (plans.every((p) => p.same)) return true
    for (const p of plans) {
      if (p.same) continue
      for (const id of p.ids) {
        const el = byId.get(id)
        if (el) p.list.appendChild(el)
      }
    }
    return true
  }

  render(): void {
    // 整片重画会把正在编辑的那张卡的 DOM 换掉：先把这次编辑收尾
    this.deps.cell.commit()
    const view = this.deps.view()
    const layout = cardLayoutOf(view)
    this.root.dataset.layout = layout
    this.root.dataset.preset = this.isGallery(view) ? 'gallery' : 'block'
    this.root.dataset.coverRatio = this.coverRatioOf(view)
    const columns = view?.cards?.columns
    if (columns !== undefined) this.root.dataset.columns = String(columns)
    else delete this.root.dataset.columns
    const shape = this.shapeOf(view)
    // 形状没变（只有显示排序变了）⇒ 就地搬节点成新序，不拆卡
    if (shape === this.shapeSig && this.reorderInPlace(view)) return
    /**
     * **骨架没变、只有显示白名单变了** ⇒ 就地补每张卡的属性区，不拆卡。
     * 整片拆建时卡节点全换、封面重载、身体壳重开——同一批卡、只改了「显哪几栏」，
     * 肉眼就是整表闪一下。补丁只动 `.vcard-props`（画廊）／每行 `.blk-props-line`
     * （块卡），卡节点与身体原封不动。补不齐（有卡找不到）才退回整片重画。
     */
    const skeleton = this.skeletonOf(view)
    const faceNoDisplay = this.faceKeyOf(view, false)
    if (this.shapeSig !== '' && skeleton === this.skeletonSig && faceNoDisplay === this.faceKeyNoDisplaySig) {
      this.shapeSig = shape
      this.refreshRowFields(this.deps.records().map((r) => r.block))
      if (this.patchPropsInPlace(view)) {
        this.syncSelection()
        return
      }
    }
    this.shapeSig = shape
    this.skeletonSig = skeleton
    this.faceKeyNoDisplaySig = faceNoDisplay
    this.refreshRowFields(this.deps.records().map((r) => r.block))
    // 旧卡的身体先回收（缓存「延后一拍」真拆）：新画的卡重新 open 同一块的身体
    // 会取消拆卸——查询体/代码壳的冻结与滚动因此跨整片重画活下来
    for (const el of [...this.root.querySelectorAll<HTMLElement>('.vcard')]) this.discardCardBodies(el)
    this.root.replaceChildren()
    if (layout === 'columns') this.renderColumns(view)
    else this.renderGrid(view)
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
    if (this.shapeOf(view) !== this.shapeSig) {
      this.render()
      return
    }
    if (cardLayoutOf(view) !== this.root.dataset.layout) {
      this.render()
      return
    }
    const wanted = new Set(ids)
    /**
     * **子块的改动也要修到它的卡**：卡画的是记录的整棵子树，别处改了子块
     * （另一扇窗、命令层），按裸 id 修补只会命中「记录自己」⇒ 卡停在旧答案。
     * 改动 id 沿 parentOf 走到这一屏的某张卡为止，把它记成待修。
     */
    {
      const recordIds = new Set(this.deps.records().map((r) => r.block.id))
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
      for (const id of ids) {
        for (const row of this.root.querySelectorAll<HTMLElement>(
          `.vcard > .vcard-body > .block-rows .blk[data-block-id="${id}"]`,
        )) {
          const rootId = row.closest<HTMLElement>('.vcard')?.dataset.blockId
          if (rootId !== undefined) wanted.add(rootId)
        }
      }
    }
    /**
     * 结构分组：组块自己变了（改名）或结构变了（增删组／卡）⇒ 整片重画。
     * 卡的**内容**变化仍走下面的局部修补（那是高频路径）。
     */
    if (groupsByStructure(view)) {
      const groups = this.deps.structureGroups()
      if (groups.some((g) => wanted.has(g.block.id)) || this.structureShapeOf(groups) !== this.structureShape) {
        this.render()
        return
      }
    }
    /**
     * 值分组：改的那块**换了桶**（拖卡写值、面板改值）⇒ 整片重画。
     * 局部修补只会把卡**原地**换掉——列成员与计数不会跟着走，「值改了、
     * 卡还留在旧列」就是这条缝。内容变化（高频路径）仍走下面的就地修补。
     */
    const key = view?.groupBy ?? ''
    // 派生键没有列可换（上面已退回说明条）；别让「找不到列」被判成「换桶了」
    if (cardLayoutOf(view) === 'columns' && key !== '' && !isDerivedGroupKey(key)) {
      const o = this.bucketOpts(view)
      const colOf = new Map<string, string>()
      for (const b of bucketize(this.deps.records(), key, o).buckets) {
        for (const r of b.records) colOf.set(r.block.id, b.id)
      }
      const moved = [...wanted].some((id) => {
        // 正在打字的那张不判换列：它的桶要等编辑结束（afterEdit）再算
        if (this.deps.cell.editingId === id) return false
        const el = this.root.querySelector<HTMLElement>(`.vcard[data-block-id="${id}"]`)
        if (!el) return false
        const col = el.closest<HTMLElement>('.vcol')
        const cur = col?.dataset.unset === '1' ? UNSET : (col?.dataset.value ?? '')
        return (colOf.get(id) ?? UNSET) !== cur
      })
      if (moved) {
        this.render()
        return
      }
    }
    this.refreshRowFields(ids.map((id) => this.deps.store.find(id)).filter((b): b is Block => b !== undefined))
    const byId = new Map(this.deps.records().map((r) => [r.block.id, r]))
    let lost = false
    for (const el of [...this.root.querySelectorAll<HTMLElement>('.vcard[data-block-id]')]) {
      const id = el.dataset.blockId ?? ''
      if (!wanted.has(id)) continue
      // 正在打字的那张不动：它的值就是用户刚打进去的，重建会把焦点与 IME 串一起丢
      if (this.deps.cell.editingId === id) continue
      const r = byId.get(id)
      if (!r) {
        lost = true
        break
      }
      // 旧卡的身体先回收再换：新卡重新 open 同一块的身体会取消拆卸（收养不重建）
      this.discardCardBodies(el)
      el.replaceWith(this.card(r, this.cardOpts(view)))
    }
    if (lost) this.render()
  }

  /**
   * 一次就地编辑结束：**只重画那一张**（整片重排会丢滚动与 hover，也会把刚提交的卡换掉）。
   * 记录掉出结果集时退回整片重画（分桶与计数都得重算）。
   *
   * 两张折表都按岛交回的快照对齐：读态与编辑态是同一个视图，退出时哪怕全部展开
   * （快照里没有那一位）也要把旧状态清掉，否则「编辑里展开、读态还收着」。
   */
  afterEdit(blockId: string, fold?: RowFoldSnapshot): void {
    if (fold?.folded !== undefined) this.treeFolds.set(blockId, fold.folded)
    else this.treeFolds.delete(blockId)
    if (fold?.bodyFolded !== undefined) this.folds.set(blockId, fold.bodyFolded)
    else this.folds.delete(blockId)
    this.refreshRowFields([this.deps.store.find(blockId)].filter((b): b is Block => b !== undefined))
    this.repaintCard(blockId)
  }

  /** 只重画一张卡（折态/身体态变了）；卡已不在结果集 ⇒ 退回整片重画 */
  private repaintCard(blockId: string): void {
    const view = this.deps.view()
    const r = this.deps.records().find((x) => x.block.id === blockId)
    const el = this.root.querySelector<HTMLElement>(`.vcard[data-block-id="${blockId}"]`)
    if (!r || !el) {
      this.render()
      return
    }
    // 旧卡的身体先回收再换：新卡重新 open 同一块的身体会取消拆卸（收养不重建）——
    // 这一笔与岛 teardown 同任务（onClose 同步触发），是「编辑→读」回程的时序缝
    this.discardCardBodies(el)
    el.replaceWith(this.card(r, this.cardOpts(view)))
  }

  /**
   * **只补属性区，不拆卡**（调用方已保证骨架与卡面其他位没变、且 `below` 已按新
   * 白名单重算）：画廊换 `.vcard-props` 那一格，块卡换每行 `.blk-props-line` 那一格
   * （有线更新、缺线在身体之前补挂、没栏了摘线）。卡节点、封面、身体全程不动。
   * 任一张卡对不上记录就整批放弃（返回 false 由调用方整片重画）——半补半旧不算数。
   */
  private patchPropsInPlace(view: ViewConfig | null): boolean {
    const byId = new Map(this.deps.records().map((r) => [r.block.id, r]))
    const cards = [...this.root.querySelectorAll<HTMLElement>('.vcard[data-block-id]')]
    if (cards.length === 0 || cards.some((el) => !byId.has(el.dataset.blockId ?? ''))) return false
    if (this.isGallery(view)) {
      for (const el of cards) {
        const r = byId.get(el.dataset.blockId ?? '')!
        const fresh = this.galleryPropsOf(r, view)
        let summary = el.querySelector<HTMLElement>(':scope > .vcard-summary')
        const old = summary?.querySelector<HTMLElement>(':scope > .vcard-props') ?? null
        if (fresh.childElementCount > 0) {
          // 摘要可能整格缺席（之前标题与属性都没有）⇒ 补挂一格，与首画同一副形状
          if (!summary) {
            summary = document.createElement('div')
            summary.className = 'vcard-summary'
            const corner = el.querySelector<HTMLElement>(':scope > .vcard-corner')
            if (corner) el.insertBefore(summary, corner)
            else el.appendChild(summary)
          }
          if (old) old.replaceWith(fresh)
          else summary.appendChild(fresh)
        } else {
          old?.remove()
          // 只剩空摘要 ⇒ 整格摘掉，与首画「没东西不占位」同一条不变量
          if (summary && summary.childElementCount === 0) summary.remove()
        }
      }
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
    this.deps.pickGutter(act.blockId, act.propId, act.el.getBoundingClientRect())
  }

  /** 拖拽落点判定读的是整片森林（卡片里的记录在真实树里有真实父子位） */
  private forestDoc(): Doc {
    return { roots: this.deps.store.blocks }
  }

  /** 落到「里面」：把目标从所有卡的折表里展开（否则搬进去的块被折着看不见） */
  private unfoldEverywhere(blockId: string): void {
    for (const [cardId, fold] of [...this.treeFolds]) {
      if (fold[blockId] !== true) continue
      const next = { ...fold }
      delete next[blockId]
      if (Object.keys(next).length > 0) this.treeFolds.set(cardId, next)
      else this.treeFolds.delete(cardId)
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
    const doc: Doc = { roots: [root], folded: { ...(this.treeFolds.get(cardId) ?? {}) } }
    if (toggleChildrenCollapsed(doc, ancestorId) === null) return
    const folded = doc.folded ?? {}
    if (Object.keys(folded).length > 0) this.treeFolds.set(cardId, { ...folded })
    else this.treeFolds.delete(cardId)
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
    const next = { ...(this.treeFolds.get(cardId) ?? {}) }
    if (next[blockId] === true) delete next[blockId]
    else next[blockId] = true
    if (Object.keys(next).length > 0) this.treeFolds.set(cardId, next)
    else this.treeFolds.delete(cardId)
    this.repaintCard(cardId)
    this.deps.onFoldChange?.()
  }

  /**
   * 抬头的「全部收起」有没有可见效果：至少一张卡带子块。
   * 和 outline 的 `topFoldable` 同一条判据——没子块的卡收起来什么都不变。
   */
  canFold(): boolean {
    return this.deps.records().some((r) => hasLiveChildren(r.block))
  }

  /** 根行还有展开着的吗（抬头按钮文案随它翻面；只看卡根，与大纲「只作用顶层行」同一条） */
  anyExpanded(): boolean {
    return this.deps.records().some(
      (r) => hasLiveChildren(r.block) && this.treeFolds.get(r.block.id)?.[r.block.id] !== true,
    )
  }

  /**
   * 整片收起／展开：只动**每张卡根**那一位（嵌套折态保留，与大纲「全部」同一条口径）。
   * 折态不进形状签名 ⇒ 清签名强制整片重画；否则同形状会走 `reorderInPlace` 早退。
   */
  toggleAll(): void {
    const roots = [...new Set(this.deps.records().filter((r) => hasLiveChildren(r.block)).map((r) => r.block.id))]
    if (roots.length === 0) return
    const collapse = this.anyExpanded()
    for (const id of roots) {
      const next = { ...(this.treeFolds.get(id) ?? {}) }
      if (collapse) next[id] = true
      else delete next[id]
      if (Object.keys(next).length > 0) this.treeFolds.set(id, next)
      else this.treeFolds.delete(id)
    }
    this.shapeSig = ''
    this.render()
    this.deps.onFoldChange?.()
  }

  /** 这一屏卡片的样子（脸／可拖）——两副面孔共用一份 */
  private cardOpts(view: ViewConfig | null): { draggable: boolean } {
    return {
      // 只有列布局能拖：拖进某列＝写那格的值，网格里没有落点
      draggable: cardLayoutOf(view) === 'columns' && !this.multi,
    }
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
  private refreshRowFields(blocks: readonly Block[]): void {
    if (blocks.length === 0) return
    const scope = new Map<string, Block>()
    if (this.isGallery()) {
      // 画廊卡只画记录自己那一块（没有行、没有子树）：属性行按记录现算
      const recordIds = new Set(this.deps.records().map((r) => r.block.id))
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
    const gutters = gutterFieldsFor(rows, this.deps.store.blocks, derive)
    const below = belowFieldsFor(rows, this.deps.store.blocks, parentOf, this.deps.store.index.blocks, {
      ...(wanted !== undefined ? { wanted } : {}),
    })
    // 重算到的行先清掉旧答案：字段被摘掉时不能留一枚旧图标/旧属性行
    for (const id of scope.keys()) {
      this.gutters.delete(id)
      this.below.delete(id)
    }
    for (const [id, fields] of gutters) this.gutters.set(id, fields)
    for (const [id, data] of below) this.below.set(id, data)
    // 掉出结果集的块不再留着（卡片重画时就不会去找它）
    for (const id of [...this.gutters.keys()]) if (!this.deps.store.find(id)) this.gutters.delete(id)
    for (const id of [...this.below.keys()]) if (!this.deps.store.find(id)) this.below.delete(id)
    // 白名单在场＝覆写（空数组＝只标题）：rich 默认给出的行被筛过——
    // 「视图只要这几格」优先于声明链；这是 S′6 优先级（视图 > 声明）的落地点
    this.below = constrainBelowFields(this.below, wanted)
  }

  /**
   * 网格（画廊）：一格一张卡。
   *
   * 封面是**派生的**（正文第一张图），卡片不存「我选了哪张」；没有图也给一个首字位 ——
   * 「这张卡没图」不该看起来像「这张卡坏了」。
   */
  private renderGrid(view: ViewConfig | null): void {
    this.root.dataset.size = view?.cards?.size ?? 'm'
    const records = sortRecords(this.deps.records(), view?.sort)
    if (records.length === 0) {
      this.root.appendChild(viewNote(t('ui.cards.empty')))
      return
    }
    const o = this.cardOpts(view)
    for (const r of records) this.root.appendChild(this.card(r, o))
  }

  /** 列（看板）：按分组键把记录摆进「一个值一列」 */
  private renderColumns(view: ViewConfig | null): void {
    if (groupsByStructure(view)) {
      this.renderStructureColumns(view)
      return
    }
    const key = view?.groupBy ?? ''
    /**
     * **多值键不进列分组**：列的拖卡＝「写那格的值」，多值下没有唯一动作
     * （加一个还是换一个？别的组里那张卡怎么办）。分组下拉里多值候选**列成禁用项**
     * （理由写在选项上），配置里存着的多值键（从别处带过来）在这里如实说明，
     * 而不是静默 fan-out。
     */
    const o = this.bucketOpts(view)
    const { multi } = bucketize(this.deps.records(), key, o)
    /**
     * **派生键也不进列分组**：拖卡与列尾新建都是「写那格的值」，而所在页是
     * 位置的推论，没有可写的值（挪块是结构动作，回大纲做）。如实说明，不静默。
     */
    if (isDerivedGroupKey(key)) {
      this.multi = true
      this.root.appendChild(viewNote(t('ui.board.noDerivedGroup')))
      return
    }
    if (multi) {
      this.multi = true
      this.root.appendChild(viewNote(t('ui.board.noMultiGroup')))
      return
    }
    this.multi = false

    const records = recordsForGrouping(this.deps.records(), view)
    const { buckets, order } = bucketize(records, key, o)
    if (view?.cards?.showEmpty === true || buckets.length > 0) {
      for (const id of order) {
        if (buckets.some((b) => b.id === id)) continue
        // 空列也是「一个值一组」：raw 要给回原始值，列头才叫得出名字、
        // 拖卡写回才落的是那个值（写 undefined 等于把这格毁掉）
        buckets.push({ id, raw: id.startsWith('s:') ? id.slice(2) : undefined, records: [], unset: id === UNSET })
      }
    }

    for (const b of orderBuckets(buckets, order)) {
      this.root.appendChild(this.column(b, key, view, this.cardOpts(view)))
    }
  }

  /** 分桶口径一处声明：choices／组序／基数／值名解析（列头与换列判据同一份，不会各漂各的） */
  private bucketOpts(view: ViewConfig | null): BucketizeOptions {
    return {
      choices: (propId: string) => this.deps.choices(propId),
      groupOrder: view?.groupOrder,
      ...(this.deps.cardinalityOf ? { cardinalityOf: this.deps.cardinalityOf } : {}),
      ...(this.deps.valueLabel ? { valueLabel: this.deps.valueLabel } : {}),
    }
  }

  private column(b: GroupBucket, propId: string, view: ViewConfig | null, card: { draggable: boolean }): HTMLElement {
    const id = b.id
    const col = document.createElement('div')
    col.className = 'vcol'
    col.dataset.value = id === UNSET ? '' : id
    if (id === UNSET) col.dataset.unset = '1'

    const head = document.createElement('div')
    head.className = 'vcol-head'
    const name = document.createElement('span')
    name.className = 'vcol-name ui-ellipsis'
    name.textContent = bucketLabel(b, propId, this.bucketOpts(view))
    const count = document.createElement('span')
    count.className = 'vcol-count'
    count.textContent = String(b.records.length)
    head.append(name, count)
    col.appendChild(head)

    const list = document.createElement('div')
    list.className = 'vcol-cards'
    for (const r of b.records) list.appendChild(this.card(r, { ...card, draggable: !this.multi }))
    col.appendChild(list)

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
    if (!this.multi) {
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
    }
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
    // 结构分组永远单值：拖拽面全开
    this.multi = false
    const groups = this.deps.structureGroups()
    this.structureShape = this.structureShapeOf(groups)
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

    const list = document.createElement('div')
    list.className = 'vcol-cards'
    for (const r of g.records) list.appendChild(this.card(r, { ...card, draggable: true }))
    col.appendChild(list)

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
  private structureShapeOf(groups: readonly StructureGroup[] = this.deps.structureGroups()): string {
    return groups.map((g) => `${g.block.id}:${g.records.map((r) => r.block.id).join(',')}`).join('|')
  }


  /** 卡片的选择序：记录自身的顺序（网格/列都从这一份来；Shift 连选按它走） */
  private selectionOrder(): readonly string[] {
    return this.deps.records().map((r) => r.block.id)
  }

  /**
   * 卡角的选择框：只在 hover/已选时显形（与表格行同一判据——阅读是主任务）。
   * 它自己吞掉按下与点击：卡的主点击是「打开那一块」，不该被一次选择顺带触发。
   */
  private selectionCheckbox(id: string): HTMLElement | null {
    const sel = this.deps.selection
    if (!sel) return null
    const label = document.createElement('label')
    label.className = 'vcard-sel'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = sel.has(id)
    input.setAttribute('aria-label', t('ui.view.selectRow'))
    input.dataset.tip = t('ui.view.selectRow')
    input.addEventListener('pointerdown', (e) => e.stopPropagation())
    input.addEventListener('click', (e) => {
      e.stopPropagation()
      sel.pick(id, e.shiftKey, this.selectionOrder())
      this.syncSelection()
    })
    label.appendChild(input)
    return label
  }

  /**
   * **卡角只有一个槽位，里面是两件独立的件**：拖拽手柄是手势（静置就可见），选择框是
   * 状态（hover 才显形、选中就常显）。它们曾经各自声明 `top/right`，叠在同一格里——
   * 选择框 z 更高，手柄左半边点不动。
   *
   * 顺序固定为 `[选择框][手柄]`：容器贴右边锚定，最后一枚（手柄）永远贴着卡角；
   * 选择框显形只往左长，不推手柄，静置面与 hover 面的手柄位置逐像素相同。
   */
  private corner(r: ViewRecord, o: { draggable: boolean }): HTMLElement | null {
    const sel = this.selectionCheckbox(r.block.id)
    if (!sel && !o.draggable) return null
    const host = document.createElement('div')
    host.className = 'vcard-corner'
    if (sel) host.appendChild(sel)
    if (o.draggable) host.appendChild(this.grip(r))
    return host
  }

  /** 选择态变了：只改已渲染卡的勾选，不重画卡片 */
  syncSelection(): void {
    const sel = this.deps.selection
    if (!sel) return
    for (const card of this.root.querySelectorAll<HTMLElement>('.vcard[data-block-id]')) {
      const id = card.dataset.blockId ?? ''
      const on = sel.has(id)
      const box = card.querySelector<HTMLInputElement>('.vcard-sel > input')
      if (box) box.checked = on
      if (on) card.dataset.selected = '1'
      else delete card.dataset.selected
    }
  }

  private card(r: ViewRecord, o: { draggable: boolean }): HTMLElement {
    const el = this.isGallery() ? this.galleryCard(r, o) : this.blockCard(r, o)
    // 选中态是**卡的状态**：重画一张卡也要把它带回来（checkbox 的勾只在框里，卡自己的脸也在说）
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
    const cover = this.galleryCover(r, view?.cards?.gallery)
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
    if (view?.cards?.gallery?.title !== false && (titleText !== '' || !cover?.querySelector('.vcard-cover-img'))) {
      const title = document.createElement('div')
      title.className = 'vcard-title'
      title.textContent = titleText !== '' ? titleText : blockLabel(r.block, this.kbFind)
      summary.appendChild(title)
    }

    /**
     * 属性：值走 `fieldRowText`（与块下属性行同一个格式化点）。点击整行 ⇒ 打开属性抽屉
     * 并聚焦那一栏（不离开画廊）；引用值／外链值各保留自己的落点。
     * `below` 已按视图 `displayProps` 白名单约束过（空数组＝只标题）。
     *
     * **显式的待填行照画**（名字＋「待填」，与块下行清单档同一副形状）：显式点名了
     * 这一栏，没值也是在场，藏起来等于告诉用户「没选这一栏」。跟随模式不画——
     * 那时待填仍只进计数，画廊保持「扫一眼认出这块」的密度。
     */
    const props = this.galleryPropsOf(r, view)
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
      if (target?.closest('.vcard-grip') || target?.closest('.vcard-sel')) return
      e.preventDefault()
      e.stopPropagation()
      this.deps.openBlock(r.block.id, openActionOf(e))
    })
    return card
  }

  /**
   * 画廊卡的属性区（整块现拼）：首画与「只改显示白名单」的就地补丁共用这一份——
   * 补丁只换这一格，封面与标题节点原封不动（换卡＝封面重载＝肉眼的闪）。
   */
  private galleryPropsOf(r: ViewRecord, view: ViewConfig | null): HTMLElement {
    const props = document.createElement('div')
    props.className = 'vcard-props'
    const lineOf = (row: FieldRow, pending = false): HTMLElement | null => {
      const line = document.createElement('button')
      line.type = 'button'
      line.className = 'vcard-prop'
      line.dataset.propId = row.propId
      const name = document.createElement('span')
      name.className = 'vcard-prop-name ui-ellipsis'
      name.textContent = row.label
      const value = document.createElement('span')
      value.className = 'vcard-prop-value ui-ellipsis'
      if (pending) {
        value.textContent = t('ui.props.pending')
      } else if (
        appendAssetThumbValue(value, row, {
          blockId: r.block.id,
          inspect: this.deps.inspect,
          openUrl: this.deps.openUrl,
          size: 'card',
          cap: PROP_VALUE_ASSETS_SHOWN,
        })
      ) {
        // 图片值是缩略图不是文本：去掉单行省略，让计数徽章与缩略图并排
        value.classList.add('vcard-prop-value--assets')
      } else {
        const text = fieldRowText(row, (id) => this.deps.refLabel(id))
        if (text === '') return null
        value.textContent = text
        /**
         * 引用／外链是值自己的动作（与块下属性行同一条判据）：点名字或空白开抽屉，
         * 点值本身去它指向的地方。多值引用没有唯一落点 ⇒ 整行走抽屉。
         * 待填行没有值，这两支天然不进。
         */
        const refTarget =
          row.kind === 'ref' && row.cardinality !== 'many' && typeof row.value === 'string' ? row.value : ''
        const url = row.kind === 'text' && row.format === 'url' && typeof row.value === 'string' ? row.value : ''
        if (refTarget !== '') {
          value.dataset.refTo = refTarget
          value.classList.add('vcard-prop-link')
          value.addEventListener('click', (e) => {
            e.preventDefault()
            e.stopPropagation()
            this.deps.openBlock(refTarget, openActionOf(e))
          })
        } else if (url !== '') {
          value.dataset.openUrl = url
          value.classList.add('vcard-prop-link')
          value.addEventListener('click', (e) => {
            e.preventDefault()
            e.stopPropagation()
            this.deps.openUrl(url)
          })
        }
      }
      line.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        this.deps.inspect(r.block.id, row.propId)
      })
      line.append(name, value)
      return line
    }
    for (const row of this.below.get(r.block.id)?.rows ?? []) {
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

  /**
   * 画廊封面：**只要这一张视图开着封面，就占住封面位**。
   *
   * 有图＝图；没图/文件坏/钉的栏为空＝一个空的封面框，不把卡片缩回文字形。
   * 判据是扫一眼：同一批卡标题基线一致比每张按自己的内容长更重要；空位读作
   * 「这张没图」，而不是「这张卡坏了」。`cover:'none'` 才是纯文字卡（不占位）。
   *
   * 取哪张图是 `coverAssetOf` 的判据；比例四档：`native` 用资产索引的像素尺寸
   * 夹 [1/2, 12/5]，缺尺寸落回 16:9（空位同样按这一档占高）。
   */
  private galleryCover(r: ViewRecord, g?: CardsGalleryConfig): HTMLElement | null {
    if (g?.cover === 'none') return null
    const box = document.createElement('div')
    box.className = 'vcard-cover'
    const ref = coverAssetOf(r.block, g?.coverProp, this.kbFind)
    if (ref === '') {
      box.classList.add('vcard-cover-empty')
      return box
    }
    const asset = assetRefView(ref)
    if (!assetViewUsable(asset)) {
      // 在途与缺失都还用空封面位占版式，但给在途一枚自己的类：探针与样式能分清
      box.classList.add(asset.state === 'pending' ? 'vcard-cover-pending' : 'vcard-cover-empty')
      return box
    }
    if ((g?.coverRatio ?? '16:9') === 'native') {
      const ratio = nativeRatioOf(asset.w, asset.h)
      if (ratio !== '') box.style.aspectRatio = ratio
    }
    const img = document.createElement('img')
    img.className = 'vcard-cover-img'
    img.alt = ''
    img.src = asset.url
    /**
     * 字节不在由 `<img>` 回答：内态上锁后 `onAssetsChange` 重画这一张；这一格
     * 仍留着（封面位是版式的一部分），只把破图摘掉——不把整张卡缩回文字形。
     */
    img.addEventListener(
      'error',
      () => {
        if (assetRefKindOf(ref) === 'internal') markAssetMissing(ref)
        img.remove()
        box.classList.add('vcard-cover-empty')
      },
      { once: true },
    )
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

    /**
     * **卡片的分类在卡头**：块标签是这一块的身份，不是正文行的一截——行尾那一格
     * （`.blk-tags`）在窄卡里会占掉整行宽度，把每一行都压窄（实测：232 宽的卡，
     * 标签＋两侧 gap 吃掉 59px）。卡头只在根块有标签时出现；它住在身体**外面**，
     * 进编辑（岛替换身体）时不会跟着消失。
     */
    const headTags = makeTagsEl(r.block, this.kbFind)
    if (headTags) {
      const head = document.createElement('div')
      head.className = 'vcard-tags'
      head.appendChild(headTags)
      /**
       * 卡头的 chip 不在身体里，走不到行内那台「点击路由」——`data-ref-to` 的导航
       * 在这里自己接（字段入口的 `data-tag-fields-for` 由 document 的 capture 先认走）。
       */
      head.addEventListener('click', (e) => {
        const ref = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-ref-to]')
        const id = ref?.dataset.refTo ?? ''
        if (id === '') return
        e.preventDefault()
        e.stopPropagation()
        this.deps.openBlock(id, openActionOf(e))
      })
      card.appendChild(head)
    }

    /**
     * **卡片的身体就是这一块**：行、身体、子块、块下属性行，全由正文那一份行渲染器画
     * （`renderBlockRows`）——读态与编辑态因此是**同一份行**，点下去字不挪位。
     * 身体回调与岛吃同一份面级缓存：进编辑＝收养，退编辑＝搬回来。
     */
    const body = document.createElement('div')
    body.className = 'vcard-body'
    const rows = renderBlockRows(r.block, {
      project: (b, into) => this.deps.project(b, into),
      assetBody: (b, into) => this.deps.assetBody(b, into),
      find: this.kbFind,
      parentOf: (id) => this.deps.store.index.parentOf.get(id) ?? null,
      below: (id) => this.below.get(id),
      propsLine: (b, data, into) => this.renderProps(b, data, into),
      ...(this.folds.has(r.block.id) ? { bodyFolded: this.folds.get(r.block.id) } : {}),
      ...(this.treeFolds.has(r.block.id) ? { folded: this.treeFolds.get(r.block.id) } : {}),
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
          ...(this.treeFolds.has(r.block.id) ? { folded: this.treeFolds.get(r.block.id) } : {}),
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
      if (target?.closest('.blk-props-line, .vcard-grip, .vcard-sel, .vcard-tags')) return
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

/**
 * 原比例（`native`）：像素尺寸定比例，夹在 [1/2, 12/5]——一张长横幅或一张竖长图
 * 不该把整个网格拉歪。夹的只是盒高，图本身由 CSS `contain` 整张画进去不裁。
 * 尺寸缺一 ⇒ 空串（调用方落回 16:9）。
 */
function nativeRatioOf(w?: number, h?: number): string {
  if (w === undefined || h === undefined || w <= 0 || h <= 0) return ''
  const r = Math.min(2.4, Math.max(0.5, w / h))
  return String(Math.round(r * 1000) / 1000)
}

