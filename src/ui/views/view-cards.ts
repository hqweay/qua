/**
 * **卡片**：一批记录、一张卡；容器由**分组键**决定——不分组＝网格（画廊），分组＝列（看板）。
 *
 * 三条判据：
 *   · **卡片的身体就是那一块**（首行 ＋ 子块行 ＋ 块下属性行 ＋ 可选封面）。两副面孔各写一份的
 *     下场是「看板上加了属性、画廊里没有」，而两边读的是同一份模型（不是两张字段表）。
 *     读态画子块、聚焦时交给那一台子树编辑器（`SurfaceEditor.editSubtree`）——卡片不是
 *     第二个编辑器，是同一台编辑器的落点。
 *   · **拖卡＝写属性，不是 re-parent**。列布局画的是一批记录（命中／子块），它们的父子关系
 *     与这一列无关；把卡拖到另一列只该改「这一格的值」。改结构的入口只有一个（大纲里的缩进）。
 *   · **空列与「未设置」都在**。空列让「把这个状态的东西挪走」有落点；
 *     「未设置」那一列让「还没填」的东西看得见 —— 藏起来等于告诉用户「这些不存在」。
 *
 * ⚠️ 布局是从 `groupBy` 派生的（`cardLayoutOf`），不另存一格：存了就会允许
 *    「分组了但排成网格」这种没有消费者的组合，也会让「下拉选了分组、屏幕没变成列」再度发生。
 */
import {
  belowFieldsFor,
  cardLayoutOf,
  clickModsOf,
  coverAssetOf,
  blockLabel,
  constrainBelowFields,
  displayRowPropIds,
  groupsByStructure,
  isDerivedGroupKey,
  walkForest,
  openActionOf,
  sortRecords,
  TAGS_COLUMN,
  type BelowFields,
  type Block,
  type FindBlock,
  type BlockStore,
  type CoverRatioOf,
  type OpenAction,
  type StructureGroup,
  type ViewConfig,
  type ViewRecord,
} from '../../core/index.ts'
import type { SurfaceEditor } from '../block-ui/surface-editor.ts'
import { renderPropsLine } from '../block-ui/props-line.ts'
import { makeTaggedChip } from '../../view/editor/field-affordance.ts'
import { t } from '../../core/infra/msg.ts'
import { assetRefView } from '../../view/asset-views.ts'
import { bucketize, bucketLabel, orderBuckets, recordsForGrouping, GROUP_UNSET, type BucketizeOptions, type GroupBucket } from './grouping.ts'
import { viewNote } from './view-note.ts'
import { flip } from '../motion.ts'

export interface ViewCardsDeps {
  /**
   * **一台按需的就地编辑器**（与表格标题格同一台）：点卡片上的文字才建，
   * 装进**这一张卡里**（不是浮层），失焦/Enter 提交、Esc 回滚。
   */
  cell: SurfaceEditor
  /**
   * 一行正文的**投影**（与正文同一条路：run/marks/引用/行内图）——卡里的子块行用它。
   * 卡片自己的首行不用它（那走 `cell.render`，只换一块）。
   */
  project: (block: Block, into: HTMLElement) => void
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
  /** `ref` 值的显示名（块下属性行用） */
  refLabel: (targetId: string) => string
  /** 把外态地址交给系统浏览器（块下属性行里的链接／外态资产） */
  openUrl: (url: string) => void
  /** **列头的值名解析**（ref 等值是块 id 的字段）：列头不露裸 id（判据见 grouping.ts） */
  valueLabel?: (propId: string, raw: unknown) => string | undefined
}

/** 「未设置」这一列的内部键与分桶口径都住在 `grouping.ts`（表格的分组共用） */
const UNSET = GROUP_UNSET

export class ViewCards {
  /** 引用解析用（呈现摘要现算名字）：组名与标签 chip 共用这一只箭头 */
  private readonly kbFind: FindBlock
  readonly root: HTMLElement
  private readonly deps: ViewCardsDeps
  private dragging = ''
  /** 本次 render 的键是不是多值（决定拖拽面：多值键禁拖，写路径只有单值有唯一动作） */
  private multi = false
  /** 这一批记录各自的块下属性行（一次算一批，逐卡只查表） */
  private below: ReadonlyMap<string, BelowFields> = new Map()
  /** 结构分组的形状签名（组 id ＋ 每组的卡 id）：变了才整片重画 */
  private structureShape = ''
  /**
   * 上一次整片画的「形状」：布局 ＋ 每张卡 id ＋ 它在哪一列。显示排序只改顺序、
   * 不改形状 ⇒ 命中时把已有卡片节点搬成新序，不 replaceChildren（那会让卡片闪一下）。
   */
  private shapeSig = ''

  constructor(deps: ViewCardsDeps) {
    this.deps = deps
    this.kbFind = (id) => deps.store.find(id)
    this.root = document.createElement('section')
    this.root.className = 'vcards'
  }

  dispose(): void {}

  /**
   * 一次整片画的形状签名：**脸**（开关／钉的栏／比例）＋ 布局 ＋ 每张卡在哪一列
   * （**不含显示排序**）。
   *
   * 脸也进签名：改封面配置时不能走「就地搬节点」那条路——卡片的封面位与盒子比例
   * 是造卡时定的，搬一遍节点就不会重算。
   */
  private shapeOf(view: ViewConfig | null): string {
    const layout = cardLayoutOf(view)
    const c = view?.cards
    const face = `face:${c?.cover ?? 'first-asset'}:${c?.coverProp ?? ''}:${c?.coverRatio ?? '16:9'}:${c?.title ?? 'line'}`
    const key = view?.groupBy ?? ''
    if (layout !== 'columns' || key === '' || groupsByStructure(view)) {
      return `${face}|${layout}|${this.deps.records().map((r) => r.block.id).join(',')}`
    }
    const o = this.bucketOpts(view)
    const { buckets } = bucketize(this.deps.records(), key, o)
    return `${face}|${layout}|${key}|` + buckets
      .map((b) => `${b.id}:${b.records.map((r) => r.block.id).join(',')}`)
      .sort()
      .join('|')
  }

  /**
   * 显示排序只改顺序、不改这一屏的卡片集合与分组。此时把已有的卡片节点按新序
   * `appendChild` 搬一遍即可（DOM 节点不变 ⇒ 封面不重载、滚动与 hover 不丢），
   * 不做 `replaceChildren`——那会把整批卡拆掉重建，肉眼就是「消失又出现」。
   * 只处理网格与值分组的列内顺序；结构分组/animated 换列等复杂形状仍走整片重画。
   */
  private reorderInPlace(view: ViewConfig | null): boolean {
    const layout = cardLayoutOf(view)
    if (layout !== 'columns') {
      const ids = sortRecords(this.deps.records(), view?.sort).map((r) => r.block.id)
      const byId = new Map([...this.root.querySelectorAll<HTMLElement>('.vcard[data-block-id]')]
        .map((el) => [el.dataset.blockId ?? '', el]))
      if (ids.length === 0 || ids.length !== byId.size || ids.some((id) => !byId.has(id))) return false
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
    for (const b of buckets) {
      const col = byValue.get(b.id)
      if (!col) return false
      const list = col.querySelector<HTMLElement>('.vcol-cards')
      if (!list) return false
      for (const r of b.records) {
        const el = byId.get(r.block.id)
        if (el) list.appendChild(el)
      }
    }
    return true
  }

  render(): void {
    // 整片重画会把正在编辑的那张卡的 DOM 换掉：先把这次编辑收尾
    this.deps.cell.commit()
    const view = this.deps.view()
    const layout = cardLayoutOf(view)
    // 盒子的比例挂在容器上（CSS 按它选 aspect-ratio）；先写再判早退——
    // 只改比例时这一屏仍要跟上，哪怕节点一棵都不重造
    this.root.dataset.layout = layout
    this.root.dataset.coverRatio = view?.cards?.coverRatio ?? '16:9'
    const shape = this.shapeOf(view)
    // 形状没变（只有显示排序变了）⇒ 就地搬节点成新序，不拆卡
    if (shape === this.shapeSig && this.reorderInPlace(view)) return
    this.shapeSig = shape
    this.refreshBelow(this.deps.records().map((r) => r.block))
    this.root.replaceChildren()
    if (layout === 'columns') this.renderColumns(view)
    else this.renderGrid(view)
  }

  /**
   * **局部修补**（外部改了某几块）：只重画受影响的那几张卡。
   *
   * 整片重画会摘掉正在编辑那张卡的锚点（那台浮层是贴在一格上的），
   * 也会把滚动位置与 hover 一起丢掉 —— 与表格的 `patchRow` 同一条口径。
   * 记录掉出结果集时退回整片重画：分桶计数与列成员都得重算。
   */
  sync(ids: readonly string[]): void {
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
    this.refreshBelow(ids.map((id) => this.deps.store.find(id)).filter((b): b is Block => b !== undefined))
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
      el.replaceWith(this.card(r, this.cardOpts(view)))
    }
    if (lost) this.render()
  }

  /**
   * 一次就地编辑结束：**只重画那一张**（整片重排会丢滚动与 hover，也会把刚提交的卡换掉）。
   * 记录掉出结果集时退回整片重画（分桶与计数都得重算）。
   */
  afterEdit(blockId: string): void {
    const view = this.deps.view()
    this.refreshBelow([this.deps.store.find(blockId)].filter((b): b is Block => b !== undefined))
    const r = this.deps.records().find((x) => x.block.id === blockId)
    const el = this.root.querySelector<HTMLElement>(`.vcard[data-block-id="${blockId}"]`)
    if (!r || !el) {
      this.render()
      return
    }
    el.replaceWith(this.card(r, this.cardOpts(view)))
  }

  /** 这一屏卡片的样子（脸／可拖）——两副面孔共用一份 */
  private cardOpts(view: ViewConfig | null): CardFace {
    const c = view?.cards
    return {
      cover: c?.cover !== 'none',
      pin: c?.coverProp ?? '',
      ratio: c?.coverRatio ?? '16:9',
      title: c?.title !== 'none',
      // 只有列布局能拖：拖进某列＝写那格的值，网格里没有落点
      draggable: cardLayoutOf(view) === 'columns' && !this.multi,
    }
  }

  /**
   * 块下属性行：**一批一次**（`belowFieldsFor` 会扫森林，逐卡各算一次是量级错误）。
   *
   * **显示白名单是卡片这一面的唯一权威**（视图白名单在场 ⇒ 它说了算）：
   *   · 标签 chips 是单独一行，不进属性行（见 `card()`）；
   *   · 归 gutter 的属性在卡片上**没有第二条露面**（卡片无块标／无 gutter）
   *     ⇒ 白名单要它，就把它并进属性行；
   *   · `created`／`modified` 是引擎属性，列键要过 `displayRowPropId` 那座桥；
   *   · `children`／`path` 在卡片上没有对应物件（表格的列才有），候选里已不放它们。
   */
  private refreshBelow(blocks: readonly Block[]): void {
    if (blocks.length === 0) return
    const next = new Map(this.below)
    // 卡片与大纲同一口径：记录的模型父块声明了 `_childProps` ⇒ 卡上也显示（显示跟数据走）
    const parentOf = (id: string): Block | null => {
      const pid = this.deps.store.index.parentOf.get(id) ?? null
      return pid ? (this.deps.store.find(pid) ?? null) : null
    }
    const whitelist = this.deps.view?.()?.displayProps
    const wanted = displayRowPropIds(whitelist)
    for (const [id, data] of belowFieldsFor(blocks, this.deps.store.blocks, parentOf, this.deps.store.index.blocks, {
      ...(wanted !== undefined ? { wanted } : {}),
      ...(whitelist !== undefined ? { includeGutter: true } : {}),
    }))
      next.set(id, data)
    // 掉出结果集的块不再留着（卡片重画时就不会去找它）
    for (const id of [...next.keys()]) {
      if (!this.deps.store.find(id)) next.delete(id)
    }
    // 白名单在场＝覆写（空数组＝只标题）：rich 默认给出的行被筛过——
    // 「视图只要这几格」优先于声明链；这是 S′6 优先级（视图 > 声明）的落地点
    this.below = constrainBelowFields(next, wanted)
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
     * （加一个还是换一个？别的组里那张卡怎么办）。分组下拉也不提供多值候选——
     * 配置里存着的多值键（从别处带过来）在这里如实说明，而不是静默 fan-out。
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

  private column(b: GroupBucket, propId: string, view: ViewConfig | null, card: CardFace): HTMLElement {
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

  private structureColumn(g: StructureGroup, card: CardFace): HTMLElement {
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


  private card(r: ViewRecord, o: CardFace): HTMLElement {
    const card = document.createElement('article')
    card.className = 'vcard'
    card.dataset.blockId = r.block.id

    // 封面是**派生**的：有图才有横幅，没图就不占位（不拿首字充数）
    const cover = o.cover ? this.cover(r, o) : null
    if (cover) card.appendChild(cover)

    /**
     * **卡片的身体就是这一块的投影**：首行（run）＋ 块下属性行（有值的、未上 gutter 的）。
     *
     * 编辑时整格换成编辑器 —— 编辑器自己会画同一块与同一行属性，所以「所见即所编」，
     * 属性也顺手可改；不再有「卡片专用字段列表」这第二份格式。
     */
    const body = document.createElement('div')
    body.className = 'vcard-body'
    /**
     * 卡片的**元信息**贴在卡底：标签 chips ＋ 属性行。
     *
     * 分组两件都不存在时整块不画（空着比画一条空行好）；有它们时贴在底部，
     * 标题与元信息之间的留白看起来是「一张卡」而不是「没写完的格子」。
     */
    const meta = document.createElement('div')
    meta.className = 'vcard-meta'
    /**
     * 显示白名单是卡片这一面的唯一权威：标签 chips 也是「这条记录露不露它」的一格。
     * 白名单缺省（rich 默认）时有标签就画；白名单在场则**勾了才画**（空选＝只标题）。
     */
    const whitelist = this.deps.view?.()?.displayProps
    const showTags = whitelist === undefined || whitelist.includes(TAGS_COLUMN)
    if (showTags && r.tags.length > 0) {
      const tags = document.createElement('div')
      tags.className = 'vcard-tags'
      for (const tag of r.tags) {
        tags.appendChild(makeTaggedChip(r.block.id, tag, blockLabel(tag, this.kbFind)))
      }
      meta.appendChild(tags)
    }
    const below = this.below.get(r.block.id)
    if (below) {
      const line = document.createElement('div')
      line.className = 'vcard-props blk-props-line'
      renderPropsLine(r.block.id, below, line, {
        inspect: (id, propId) => this.deps.inspect(id, propId),
        refLabel: (id) => this.deps.refLabel(id),
        openUrl: (u) => this.deps.openUrl(u),
        // 显式白名单不再按 3 条截断：勾了几条就画几条——卡片上没有「展开」的路，
        // 被 cap 挡住的那几条等于勾了看不见
        ...(whitelist !== undefined ? { cap: below.rows.length } : {}),
      })
      meta.appendChild(line)
    }
    /**
     * **首行显不显**：视图说「藏」，但这一张既没有脸、也没有元信息 ⇒ **仍画**。
     *
     * 藏的是版面，不是身份。一张认不出是哪一块的卡不是卡片，只是一个点击区；
     * 冲突时不变量（可辨认）赢——与「文件丢了就收掉封面」同一条：偏好让位于事实。
     */
    const showLine = o.title || (cover === null && meta.childNodes.length === 0)
    const rows = this.outline(r)
    if (showLine) this.deps.cell.render(r.block, body)
    if (rows) body.appendChild(rows)
    if (meta.childNodes.length > 0) body.appendChild(meta)
    /**
     * 就地编辑：点这一张卡里的**任意一行**（首行或子块）都进同一台**子树编辑器**。
     * 藏了首行又没有子块行 ⇒ 卡上没有落点（点卡＝打开块）；不给看不见的可点区。
     */
    if (showLine || rows) body.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      /**
       * **已经在编辑这一张**：点击属于编辑器自己（放光标、选词、点引用）。
       * ⚠️ 必须 `stopPropagation`：否则冒泡到卡片那一层会被当成「点卡片」——
       *    用户看到的是「点第二下就跳到那一块去了」（真踩过）。
       */
      if (this.deps.cell.editingId === r.block.id) {
        e.stopPropagation()
        return
      }
      // 属性行自己开面板（那是它的点击语义），不进编辑；卡片那一层也认这一格、不会打开块
      if (target.closest('.blk-props-line')) return
      // 修饰键仍是「打开」（Shift＝右槽、⌘＝新页签）：不因为正文可编辑就吞掉
      if (e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return
      e.stopPropagation()
      this.deps.cell.handleTreeClick(r.block.id, target, clickModsOf(e), { x: e.clientX, y: e.clientY }, body)
    })
    card.appendChild(body)

    if (o.draggable) card.appendChild(this.grip(r))

    card.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null
      // 属性行 / 拖拽手柄不触发「打开这一块」
      if (target?.closest('.blk-props-line, .vcard-grip')) return
      this.deps.openBlock(r.block.id, openActionOf(e))
    })
    return card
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

  /**
   * 封面：这一块的**脸**。取哪张图是判据（`coverAssetOf`）的事——身体槽（图片块）→
   * 行内首图；钉了栏就只认那一栏。这里只管怎么画。
   *
   * **没有图就没有封面位**——不拿首字占位充数：一个空框会让「一张文字卡」
   * 看起来像「一张坏掉的图卡」。文件丢了也不留框（移除元素，卡片回到文字卡的形状）。
   *
   * `native` 用资产索引里的像素尺寸定比例（不裁、不跳版）；索引没给尺寸
   * （外链，或字节还没登记）就落回 16:9——一个会自己塌掉的盒子比裁一刀更难看。
   */
  private cover(r: ViewRecord, face: CardFace): HTMLElement | null {
    const ref = coverAssetOf(r.block, face.pin)
    if (ref === '') return null
    const view = assetRefView(ref)
    const box = document.createElement('div')
    box.className = 'vcard-cover'
    if (face.ratio === 'native') {
      const ratio = nativeRatioOf(view.w, view.h)
      if (ratio !== '') box.style.aspectRatio = ratio
    }
    const img = document.createElement('img')
    img.className = 'vcard-cover-img'
    img.alt = ''
    img.src = view.url ?? ''
    img.addEventListener('error', () => box.remove())
    box.appendChild(img)
    return box
  }

  /**
   * 卡里画的**子树**（这一块的子块，前 `CARD_ROWS` 行）。
   *
   * 只画**已装载**的子树：工作集里查询命中的块可能只装了一行，`children` 为空
   * 不代表没有子块（与封面不扫未读子树同一条：宁可没有，也不要画一棵假树）。
   *
   * 行是**读态**：点任意一行进子树编辑（同一台岛）。超出上限的部分收成一行
   * 实话（「还有 N 行」），不静默截断——被吞掉的行用户会以为不存在。
   */
  private outline(r: ViewRecord): HTMLElement | null {
    if (!this.deps.store.childrenKnown(r.block.id)) return null
    const rows: { b: Block; d: number }[] = []
    let rest = 0
    // 递归只在 `walkForest` 一处（软删的子树默认不进）；这里只挑前 `CARD_ROWS` 行
    walkForest(r.block.children, (b, ctx) => {
      if (rows.length >= CARD_ROWS) {
        rest += 1
        return
      }
      rows.push({ b, d: ctx.path.length - 1 })
    })
    if (rows.length === 0) return null
    const box = document.createElement('div')
    box.className = 'vcard-outline'
    for (const { b, d } of rows) {
      const row = document.createElement('div')
      row.className = 'vcard-outline-row'
      row.dataset.rowId = b.id
      row.style.setProperty('--depth', String(d))
      const marker = document.createElement('span')
      marker.className = 'vcard-outline-marker'
      const text = document.createElement('span')
      text.className = 'vcard-outline-text ui-ellipsis'
      this.deps.project(b, text)
      // 空块也要有可见的一行（否则那一行看起来像「不存在」）
      if (text.childNodes.length === 0) text.appendChild(document.createElement('br'))
      row.append(marker, text)
      box.appendChild(row)
    }
    if (rest > 0) {
      const more = document.createElement('div')
      more.className = 'vcard-outline-more'
      more.textContent = t('ui.cards.rowsMore', { n: rest })
      box.appendChild(more)
    }
    return box
  }
}

/** 一张卡最多画几行子树（超出的收成一句实话）：卡片是「扫一眼」，不是整页编辑器 */
const CARD_ROWS = 40

/** 这张卡的脸长什么样（两副面孔共用；`pin` 空 ＝ 自动取图） */
interface CardFace {
  cover: boolean
  pin: string
  ratio: CoverRatioOf
  /** 画不画首行（视图说藏，但这一张没别的身份投影可读时仍画，判据在 `card()`） */
  title: boolean
  draggable: boolean
}

/**
 * 原比例（`native`）：像素尺寸定比例，夹在 [1/2, 12/5]——一张长横幅或一张竖长图
 * 不该把整个网格拉歪。尺寸缺一 ⇒ 空串（调用方落回 16:9）。
 */
function nativeRatioOf(w?: number, h?: number): string {
  if (w === undefined || h === undefined || w <= 0 || h <= 0) return ''
  const r = Math.min(2.4, Math.max(0.5, w / h))
  return String(Math.round(r * 1000) / 1000)
}
