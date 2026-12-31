/**
 * **平表视图**：把一个容器的直接子块渲染成一张表。
 *
 * 三条口径（为什么长这样）：
 *   · **不用 `<table>`**：`<tr>` 是 internal table box，`content-visibility` 在它上面实测是
 *     no-op ⇒ 窗口化那档直接失效。用 **div 行 ＋ 每行 `display:grid` ＋ 共享 `--qv-cols`**：
 *     列宽只在一个变量里，行是普通块级盒，`content-visibility` / 绝对定位都能用。
 *   · **标题列是块本身**：投影成 run（marks/引用/图片都在），点文字才换成一台单块编辑器
 *     （见 `surface-editor.ts`）。所以「改正文」和「改属性」是同一批块，没有第二份数据。
 *   · **编辑期行高让给内容**：密度是阅读期的约束，不是书写期的。正在编辑的那一行
 *     `height:auto`，提交后回到固定行高（窗口化仍按固定行高算，只有这一行是特例）。
 *   · **行按 blockId 局部修补**：整表 `textContent=''` 重挂会重演「按下的按钮被换掉 ⇒ click
 *     不派发」「正在输入的单元格被换掉 ⇒ IME 断掉」。结构变了（增/删/排序）才整体重排。
 *
 * 三档规模（按行数选渲染策略，不按「看起来会不会卡」猜）：
 *   `< 300` 全量挂；`300–2000` 全量挂但行上 `content-visibility: auto`；
 *   `>= 2000` **窗口化**（只挂可视范围 ± 若干行，用上下留白撑出滚动高度）。
 *
 * **窄容器不降级**：列宽是固定 px，列永远不会被压碎；容器装不下时横向滚动就是答案，
 * 被裁的列缘＋滚动条本身说明「右边还有」，不需要换形态再挂文案解释。
 * 标题列钉在左侧（CSS），滚到多右都知道这一行是谁。不替用户换视图——他在选择器里点的是「表格」。
 */
import type { Block, BlockStore, OpenAction, ViewConfig, ViewRecord } from '../../core/index.ts'
import { clickModsOf, dropMove } from '../../core/index.ts'
import {
  blockRefsAsset,
  cardinalityOf,
  choicesOf,
  displayNameOf,
  formatOf,
  hasValue,
  liveChildren,
  propDisplayLabels,
  propKindOf,
  propLabel,
  readField,
  readRollup,
  readFormula,
  effectiveUnitOf,
  hasReadValue,
  targetValueOf,
  stampTimeMs,
  type FieldTable,
} from '../../core/index.ts'
import { choiceCells, ChoiceLookupIndex, type ChoiceLookup, type FieldRow } from '../../core/props/props.ts'
import { gridTextOf } from '../../core/markdown/grid.ts'
import { t } from '../../core/infra/msg.ts'
import { sameValue } from '../../core/infra/same-value.ts'
import { makeTaggedChip, withTagActions, type TagActionControls } from '../../view/editor/field-affordance.ts'
import { bindCellBrowseKeys, bindCellKeys, type CellNav, type SurfaceEditor } from '../block-ui/surface-editor.ts'
import { buildMarker } from '../../view/editor/marker.ts'
import { createIcon } from '../../view/icons.ts'
import { clipboardAssetFiles } from '../../view/clipboard-files.ts'
import { makeCellEditor, pasteAssetFiles, syncAssetCell } from '../block-ui/properties.ts'
import type { AssetActivateDeps } from '../block-ui/asset-value.ts'
import type { OpenDirMenu } from '../chrome/dir-pick.ts'
import { onAssetsChange } from '../../view/asset-views.ts'
import { trackPointerResize } from './pointer-resize.ts'
import type { AssetSourceRequest, ConfirmRequest } from '../block-ui/properties.ts'
import { clearDragBlock, currentDraggedId, draggedBlockId, setDragBlock } from '../../view/dnd.ts'
import { mentionDerivedOf, renderMentionField } from './mention-field.ts'
import {
  CHILDREN_COLUMN,
  CREATED_COLUMN,
  MATCHED_COLUMN,
  MODIFIED_COLUMN,
  PATH_COLUMN,
  REF_COUNT_COLUMN,
  REL_KINDS_COLUMN,
  SHARED_TAGS_COLUMN,
  TAGS_COLUMN,
  VIA_COLUMN,
  TITLE_COLUMN,
  defaultWidthOf,
  fieldTextOf,
  isSortableColumn,
  sortRecords,
  sortValueOf,
} from '../../core/views/view.ts'


/** 一次表格粘贴的载荷：落点、当前列键、首行表头＋数据行 */
export interface TablePasteRequest {
  rowIds: readonly string[]
  col: number
  cols: readonly string[]
  matrix: readonly (readonly string[])[]
}

/** 表头建列／改名要的名字：浮层由装配层给，这一层只说要什么 */
export interface TableNamePrompt {
  anchor: () => DOMRect | null
  trigger?: HTMLElement
  title: string
  value: string
  placeholder: string
  submitText: string
  cancelText: string
  onSubmit: (name: string) => void
}
export interface ViewTableDeps {
  tagActions?: TagActionControls
  store: BlockStore
  /** 容器块（活引用）：行是它的直接子块（查询源则由装配层给命中） */
  host: () => Block
  /** 当前激活的视图配置（活引用） */
  view: () => ViewConfig
  /** 行（**派生**，由装配层按源算好：children＝直接子块；query＝命中） */
  records: () => ViewRecord[]
  /** 属性定义（列头文案与类型） */
  defs: () => readonly Block[]
  /**
   * 字段读取表（汇总值 `_rollup` 不落盘，只有它读得到）。
   * 省略 ⇒ 汇总列只显示「—」；其余列仍按属性袋读（与既有口径一致）。
   */
  fields?: () => FieldTable
  /** 白名单缺省时的**计算显示键**（不含标题列；装配层按 `defaultDisplayPropsFor` 给） */
  defaults: () => string[]
  setValue: (blockId: string, propId: string, value: unknown) => void
  clearValue: (blockId: string, propId: string) => void
  /** 表头排序：`dir === ''` 取消（children 源只改显示序；查询源由装配层转成重查） */
  sort: (by: string, dir: string) => void
  /** 列宽拖完的一次写（布局元数据 `table.widths`）；省略 ＝ 不给拖（派生栏没有可写配置） */
  setWidth?: (key: string, width: number | null) => void
  insertRow: () => void
  /** 查询源／派生栏没有可写容器 ⇒ 不给表尾＋行 */
  canInsertRow?: () => boolean
  /** 一批写、一条撤销：建列／建行／写值都归装配层 */
  pasteCells?: (req: TablePasteRequest) => void
  /** 本次粘贴新建、尚未写进显示白名单的列（撤销后随定义消失） */
  extraCols?: () => readonly string[]
  deleteRow: (rowId: string) => void
  /** 表头「＋」建列：建定义 ＋ 写显示白名单，一笔撤销；查询源／派生栏不给 */
  createColumn?: (label: string) => void
  /** 列头改名：改的是定义块的正文，值存 id ⇒ 零值迁移 */
  renameColumn?: (key: string, label: string) => void
  /** 名字浮层（建列／改名共用一台输入框） */
  promptName?: (req: TableNamePrompt) => void
  /** 行把手拖动：有显示排序时禁拖，查询源／派生栏不给 */
  moveRow?: (rowId: string, position: number) => void
  canMoveRow?: () => boolean
  openBlock: (blockId: string, place?: OpenAction) => void
  /** 提及栏片段行的「转成引用」（命中列有候选片段时用；省略 ⇒ 命中列只读） */
  convertMention?: (blockId: string, spot: { start: number; end: number }) => void
  /** 标题格（投影 ＋ 就地单块编辑器；一台实例，跟着焦点走） */
  cell: SurfaceEditor
  /** `ref` 值的选择器（属性区那一份复用；省略 ＝ ref 列只读） */
  pickRef?: (owner: Block, propId: string, current: string, onPick: (targetId: string) => void, anchor?: DOMRect) => void
  /** select 的选值浮层（与属性卡共用；省略 ⇒ 该列只读） */
  pickChoice?: (
    owner: Block,
    propId: string,
    current: string | readonly string[],
    onPick: (next: string | string[]) => void,
    anchor?: DOMRect,
    trigger?: HTMLElement,
  ) => void
  /** 开放目录菜单（pickChoice 缺席时格内单选走它；省略 ⇒ 回落原生下拉） */
  openDirMenu?: OpenDirMenu
  /** `asset` 值选本地文件（与属性卡共用；省略 ⇒ asset 格不给选文件按钮） */
  pickAsset?: (onPick: (hashes: string[]) => void, opts?: { multiple?: boolean }) => void
  /** `asset` 值直接粘贴图片（与属性卡共用；省略 ⇒ asset 格不接粘贴） */
  ingestAssetFiles?: (files: File[], onPick: (hashes: string[]) => void) => void
  /** `asset` 值的来源弹窗（上传/链接；省略 ⇒ 退回直接选文件） */
  openAssetSource?: (o: AssetSourceRequest) => void
  assetActivation?: AssetActivateDeps
  /** 移除资产前的确认框（省略 ⇒ 直接移除） */
  confirm?: (o: ConfirmRequest) => void
  /** 单值格收到多张图时的提示（省略 ⇒ 静默取第一张） */
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  refLabel: (targetId: string) => string
  /** 标签名解析（`select` 选项显示名里的 `#名`）；省略时显示短 id */
  tagName?: (id: string) => string
  /**
   * **行选择**（查询/派生栏的批量目标集）：只读选中态，点选由宿主统一接（`bindRowPick`）。
   * 读 id 集，不读 DOM——窗口化只画一窗行，状态仍在整张表上。
   */
  selection?: { has: (id: string) => boolean }
  /**
   * 分组表里「全选」的作用域：完整记录序（省略 ⇒ 本表行序）。
   * 每个组的表只画自己那一段；没有这一格时表头全选会只选一组，读起来像坏了。
   */
  selectionOrder?: () => readonly string[]
  /** 空表时的实话（宿主按源/条件给出，与大纲共用同一份；省略回落旧文案） */
  empty?: () => {
    text: string
    hint?: string
    action?: { label: string; run: () => void }
  }
}

/** 一列的绘制参数：键 ＋ 宽度（宽度＝布局元数据，住在 `view.table.widths`） */
interface TableCol {
  key: string
  width: number
}

/** 行高（px）：三档密度；窗口化按它算，所以必须固定 */
const ROW_H: Record<'compact' | 'cozy' | 'comfortable', number> = { compact: 28, cozy: 36, comfortable: 44 }
/** 窗口外的缓冲行数：滚动时不留白，也不多挂 */
const OVERSCAN = 8
/** 窗口化的门槛：再往下全挂也不会卡，全挂反而更简单（编辑/选区不用管窗口） */
const VIRTUAL_FROM = 2000

interface RowEls {
  row: HTMLElement
  title: HTMLElement
  cells: Map<string, HTMLElement>
}

export class ViewTable {
  readonly root: HTMLElement
  private readonly scroll: HTMLElement
  private readonly head: HTMLElement
  private readonly body: HTMLElement
  private readonly foot: HTMLElement
  private readonly deps: ViewTableDeps
  private cancelResize: (() => void) | null = null
  /** 当前列（标题列恒在第一位；其余按显示白名单／计算缺省） */
  private cols: TableCol[] = []
  /** 当前行（已按视图排序） */
  private rows: ViewRecord[] = []
  private rendered = new Map<string, RowEls>()
  /** 列/行高/虚拟/行身份**集合**的签名（**不含显示排序顺序**）：变了就整表重排，没变就只 patch 行/就地搬序 */
  private shape = ''
  private virtual = false
  private rowH = ROW_H.cozy
  private winFrom = -1
  private winTo = -1
  /** 表头排序状态的形状（点第三次取消，所以要记住当前是升还是降） */
  private sortSig = ''
  private footSig = ''
  private endRowDrag: (() => void) | null = null
  /**
   * `select` 列的排序键：`propId → (choiceId → 兄弟顺序下标)`。
   *
   * 选项值的排序必须是「选项在定义里的顺序」，按 id 字典序排没有意义。
   * 每次整表重排前算一次：逐次比较里只查表。
   */
  private choiceRanks = new Map<string, Map<string, number>>()
  /** 列头文案（一次算好：同名属性带声明来源；仍重名带短 id） */
  private propLabels = new Map<string, string>()
  /**
   * 资产就绪时补画引用了这些 hash 的行。
   *
   * 表格是**缓存型**视图体（跨行重画搬回不重建），不吃编辑器的行重画；
   * 而单元格里的缩略图是资产索引的投影。不订阅，同步下来的图会停在「缺失」，
   * 直到下一次因别的原因整表重排（与主屏图片块的症状相同，只是慢一步显形）。
   */
  private readonly offAssets: () => void
  /** 虚拟窗口按滚动盒当前几何取样；隐藏/重显与槽宽高变化未必伴随 scroll。 */
  private readonly viewportResize: ResizeObserver
  /**
   * 一格里要用的查找（**一次算好，不逐格扫库**）。
   *
   * 含软删的块与标签：当前值可能指向一个已删的选项，控件要显示它的旧名。
   */
  private readonly lookupIndex = new ChoiceLookupIndex()
  private readonly onScroll = (): void => this.windowIfNeeded()

  constructor(deps: ViewTableDeps) {
    this.deps = deps
    this.offAssets = onAssetsChange((hashes) => {
      for (const r of this.rows) {
        if (hashes.some((hash) => blockRefsAsset(r.block, hash))) this.patch(r.block.id)
      }
    })
    this.root = document.createElement('div')
    this.root.className = 'tv'
    this.scroll = document.createElement('div')
    this.scroll.className = 'tv-scroll'
    this.scroll.addEventListener('scroll', this.onScroll, { passive: true })
    this.viewportResize = new ResizeObserver(() => this.windowIfNeeded())
    this.viewportResize.observe(this.scroll)
    this.head = document.createElement('div')
    this.head.className = 'tv-head'
    this.body = document.createElement('div')
    this.body.className = 'tv-rows'
    this.foot = document.createElement('div')
    this.foot.className = 'tv-foot'
    this.scroll.append(this.head, this.body, this.foot)
    this.root.appendChild(this.scroll)
    /**
     * 表格粘贴只接管**表形文本**（TSV／带分隔行的 markdown 表）：普通句子照常交给
     * 输入框或块编辑器。建列／建行／写值在装配层一批完成，一次 ⌘Z 整体回退。
     */
    this.root.addEventListener(
      'paste',
      (e: ClipboardEvent) => {
        /**
         * 图片粘贴归资产格：表格根只接管表形文本，别把一张图的空 text/plain
         * 当成普通粘贴吞掉（格子的委托监听在冒泡阶段接）。
         */
        if (clipboardAssetFiles(e.clipboardData).length > 0) return
        const el = e.target
        if (!(el instanceof HTMLElement)) return
        const cell = el.closest<HTMLElement>('.tv-cell[data-col]')
        if (!cell || !cell.closest('.tv-row')) return
        const text = e.clipboardData?.getData('text/plain') ?? ''
        const matrix = gridTextOf(text)
        if (!matrix) return
        e.preventDefault()
        e.stopPropagation()
        const pos = this.navFor(cell).at()
        if (pos) {
          // 排序、筛选和分组都只改显示序，树中同一行号可能是另一块。
          const rowIds = this.rows.slice(pos.row, pos.row + matrix.length - 1).map((r) => r.block.id)
          this.deps.pasteCells?.({ rowIds, col: pos.col, cols: this.cols.map((c) => c.key), matrix })
        }
      },
      true,
    )
  }

  dispose(): void {
    this.endRowDrag?.()
    this.cancelResize?.()
    this.cancelResize = null
    this.offAssets()
    this.foot.remove()
    this.scroll.removeEventListener('scroll', this.onScroll)
    this.viewportResize.disconnect()
    this.root.remove()
  }

  /** 单元格里的 Esc：把控件还原成**模型里的值**（浏览器只在「值与聚焦时不同」时才发 change） */
  private revertCell(el: HTMLElement): void {
    const cell = el.closest<HTMLElement>('.tv-cell[data-prop]')
    const blockId = el.closest<HTMLElement>('.tv-row')?.dataset.blockId ?? ''
    const propId = cell?.dataset.prop ?? ''
    const block = blockId ? this.deps.store.find(blockId) : undefined
    if (!block || propId === '') return
    const value = block.props?.[propId]
    /**
     * 多值格：控件是 chips ＋ 一枚「加一个值」的输入框，Esc 只该把**那一枚输入框**清空。
     * `String(value)` 会把数组压成 `a,b` 塞进输入框（按 Esc 反而给它填了一句假值）。
     */
    const text = Array.isArray(value) ? '' : value === undefined || value === null ? '' : String(value)
    if (el instanceof HTMLInputElement) {
      if (el.type === 'checkbox') el.checked = value === true
      else el.value = text
    } else if (el instanceof HTMLSelectElement) {
      el.value = text
    }
  }

  /** 表尾/空表的 ＋ 行：走既有命令，新行落点并聚焦标题格 */
  private addRow(): void {
    this.deps.cell.commit()
    const before = new Set(liveChildren(this.deps.host()).map((b) => b.id))
    this.deps.insertRow()
    const added = liveChildren(this.deps.host()).find((b) => !before.has(b.id))
    if (!added) return
    // 命令的 store 通知同步重排过表；焦点等这一帧 DOM 就位再落
    window.setTimeout(() => this.focusCell(added.id, TITLE_COLUMN), 0)
  }

  /**
   * 焦点落到某一行某一格。`browse` ＝ 方向键的浏览态（不打开编辑器），
   * 缺省仍是提交后落点：标题格开就地编辑器，属性格直接聚焦控件。
   */
  private focusCell(blockId: string, colKey: string, browse = false): void {
    if (!this.rendered.has(blockId)) {
      this.scroll.scrollTop = this.scroll.scrollHeight
      this.renderWindow(true)
    }
    const cell = this.rendered.get(blockId)?.cells.get(colKey)
    if (!cell) return
    cell.tabIndex = -1
    if (browse) {
      cell.focus()
      return
    }
    if (colKey === TITLE_COLUMN) {
      const inner = cell.querySelector<HTMLElement>('.tv-title-inner')
      if (inner) this.deps.cell.edit(blockId, inner, undefined, this.navFor(inner))
      return
    }
    const input = cell.querySelector<HTMLElement>('.prop-input, select, textarea, [contenteditable="true"]')
    if (input) input.focus()
    else {
      // 只读列也要接得住焦点：它是 Tab 轴上的一格，也是粘贴的落点
      cell.focus()
    }
  }

  /** 一份几何喂两态：坐标在按键那一刻现算（属性格绑监听时还没挂进行） */
  private navFor(el: HTMLElement): CellNav {
    const rowIdOf = (): string => el.closest<HTMLElement>('.tv-row')?.dataset.blockId ?? ''
    const colKeyOf = (): string => el.closest<HTMLElement>('.tv-cell[data-col]')?.dataset.col ?? ''
    const at = (): { row: number; col: number } | null => {
      const row = this.rows.findIndex((r) => r.block.id === rowIdOf())
      const col = this.cols.findIndex((c) => c.key === colKeyOf())
      return row < 0 || col < 0 ? null : { row, col }
    }
    return {
      at,
      size: () => ({ rows: this.rows.length, cols: this.cols.length }),
      move: (row, col) => {
        const target = this.rows[row]
        const key = this.cols[col]?.key
        if (target && key) this.focusCell(target.block.id, key)
      },
      browse: (row, col) => {
        const target = this.rows[row]
        const key = this.cols[col]?.key
        if (target && key) this.focusCell(target.block.id, key, true)
      },
      appendRow: () => {
        this.addRow()
        return true
      },
    }
  }

  /** 表尾 ＋ 行：空表时连「怎么开始」一起给；标记只在形态变化时重建 */
  private renderFoot(): void {
    const canInsert = this.deps.canInsertRow?.() ?? true
    const empty = this.rows.length === 0 ? this.deps.empty?.() : undefined
    const emptyText = empty?.text ?? t(canInsert ? 'ui.view.emptyHint' : 'ui.view.emptyQuery')
    const sig = `${this.rows.length === 0}|${canInsert}|${emptyText}|${empty?.hint ?? ''}|${empty?.action?.label ?? ''}`
    if (sig === this.footSig) return
    this.footSig = sig
    this.foot.replaceChildren()
    this.foot.hidden = !canInsert && this.rows.length > 0
    if (this.rows.length === 0) {
      const hint = document.createElement('div')
      hint.className = 'tv-empty'
      hint.textContent = emptyText
      this.foot.appendChild(hint)
      if (empty?.hint) {
        const sub = document.createElement('div')
        sub.className = 'tv-empty-hint'
        sub.textContent = empty.hint
        this.foot.appendChild(sub)
      }
      if (!canInsert && empty?.action) {
        const action = document.createElement('button')
        action.type = 'button'
        action.className = 'tv-add-row tv-empty-action'
        action.textContent = `＋ ${empty.action.label}`
        action.addEventListener('click', () => empty.action?.run())
        this.foot.appendChild(action)
      }
    }
    if (!canInsert) return
    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'tv-add-row'
    add.append(createIcon('plus', 'sm'), t('ui.view.newRow'))
    add.dataset.tip = t('ui.view.newRowTitle')
    add.addEventListener('click', () => this.addRow())
    this.foot.appendChild(add)
  }

  /** 整表渲染：列/行成员/窗口形态变了就重排；只有显示排序变了就就地搬节点成新序 */
  render(): void {
    /**
     * 表自己能滚（`.tv-scroll` 有 `max-height`）：重排/换窗都不能把读者甩回表头。
     * 只有这个实例自己的重建才需要保；换视图会新建另一台，不会继承这里的 scrollTop。
     */
    const top = this.scroll.scrollTop
    this.renderBody()
    if (this.scroll.scrollTop !== top) this.scroll.scrollTop = top
  }

  private renderBody(): void {
    // 整表重排会把正在编辑的格摘掉：先把这次编辑收尾（回调会把那一格重画一遍）
    this.deps.cell.commit()
    const host = this.deps.host()
    const view = this.deps.view()
    this.rowH = ROW_H[view.table?.rowHeight ?? 'cozy'] ?? ROW_H.cozy
    this.cols = this.colsOf(view)
    this.rebuildChoiceRanks()
    this.rebuildLookups()
    this.rows = this.sorted()
    void host
    this.virtual = this.rows.length >= VIRTUAL_FROM
    const nextShape = this.shapeOf()
    // 形状没变（只有显示排序变了）⇒ 就地搬节点/重画窗口，不拆整表
    if (nextShape === this.shape && this.reorderInPlace()) {
      const sig = this.sortSignature(view)
      if (sig !== this.sortSig) {
        this.sortSig = sig
        this.paintHeadState()
      }
      return
    }
    this.shape = nextShape
    this.applyShape()
    this.buildAll()
  }

  /**
   * 形状签名：列集/行高/虚拟/行的身份**集合**（**不含显示排序顺序**）。
   * 只有列、行成员或窗口形态真变了才整表重排；单纯排序变化走 `reorderInPlace`。
   */
  private shapeOf(): string {
    return JSON.stringify({
      cols: this.cols,
      rowH: this.rowH,
      virtual: this.virtual,
      ids: this.rows.map((r) => r.block.id).sort(),
    })
  }

  /**
   * 显示排序只改顺序、不改这一屏的行成员与列：把已有的行节点按新序 `appendChild`
   * 搬一遍即可（DOM 节点不变 ⇒ 编辑焦点/IME、hover、滚动都不丢），不 `replaceChildren`。
   * 窗口化时可见行随排序整体换人，就地搬不适用：只重画窗口（不拆表头、不重装整表）。
   */
  private reorderInPlace(): boolean {
    if (this.virtual) {
      this.renderWindow(true)
      return true
    }
    const ids = this.rows.map((r) => r.block.id)
    if (this.rendered.size !== ids.length || ids.some((id) => !this.rendered.has(id))) return false
    // 同序不搬：逐个 appendChild 就算位置没变也要摘下重挂，整表会闪一帧
    // （与卡片/list-table 的 reorderInPlace 同一条：先比序、相等直接修补内容）
    const domIds = [...this.body.children]
      .filter((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.blockId !== undefined)
      .map((el) => el.dataset.blockId ?? '')
    if (domIds.length !== ids.length || domIds.some((id, i) => id !== ids[i])) {
      for (const id of ids) this.body.appendChild(this.rendered.get(id)!.row)
    }
    this.patchAll()
    return true
  }

  /** 只按 blockId 修补动过的那几行（内容/属性变化走这条） */
  sync(ids?: readonly string[]): void {
    const view = this.deps.view()
    // 列头文案是定义块正文的投影：改名只动块内容，列键没变 ⇒ 增量修补不会碰表头
    const labels = propDisplayLabels(this.deps.store.blocks)
    const labelSig = (m: ReadonlyMap<string, string>): string => JSON.stringify([...m.entries()].sort())
    if (labelSig(labels) !== labelSig(this.propLabels)) {
      this.propLabels = labels
      this.buildHead()
    }
    /**
     * **视图配置变了也可能带着 ids**：显示白名单写的是拥有者块，通知里的 id 就是它——
     * 不能因为「有 id 可修补」就跳过列检查。列/行高与上次不同 ⇒ 整表重排
     * （否则 `patchAll` 会拿旧 `this.cols` 补出一张旧表：配置已写、屏幕不动）。
     * 这条检查与 id 集无关，必须走在增量修补前面。
     */
    const cols = this.colsOf(view)
    const rowH = ROW_H[view.table?.rowHeight ?? 'cozy'] ?? ROW_H.cozy
    if (!sameValue(cols, this.cols) || rowH !== this.rowH) {
      this.render()
      return
    }
    /**
     * 查找表按**增量**修补：块的 id 稳定、对象是活引用 ⇒ 内容/删除都原地可见。
     * 整库扫只在「没有 ids 的整批修补」与整表重排时做 —— 逐键重扫会把打字变成 O(整库)。
     */
    if (ids === undefined || ids.length === 0) {
      this.rebuildChoiceRanks()
      this.rebuildLookups()
    } else {
      for (const id of ids) this.rememberBlock(id)
    }
    const sorted = this.sorted()
    const sameSeq =
      sorted.length === this.rows.length && sorted.every((r, i) => r.block.id === this.rows[i]!.block.id)
    if (!sameSeq) {
      const oldLength = this.rows.length
      const isPrefixAppend =
        !this.virtual &&
        oldLength > 0 &&
        this.sortSignature(view) === this.sortSig &&
        sorted.length > oldLength &&
        sorted.length < VIRTUAL_FROM &&
        this.rendered.size === oldLength &&
        this.rows.every((row, i) => row.block.id === sorted[i]?.block.id)
      if (isPrefixAppend) {
        // 分页只在尾部添命中时保留旧行节点；仍修补旧行，接住同批普通值更新。
        this.rows = sorted
        this.applyShape()
        this.patchAll()
        for (const row of sorted.slice(oldLength)) this.body.appendChild(this.makeRow(row))
        this.shape = this.shapeOf()
        this.renderFoot()
        this.applyDragLock()
        this.syncSelection()
        return
      }
      this.render()
      return
    }
    this.rows = sorted
    const sig = this.sortSignature(view)
    if (sig !== this.sortSig) {
      this.sortSig = sig
      this.paintHeadState()
    }
    if (ids === undefined || ids.length === 0) {
      this.patchAll()
      return
    }
    /**
     * **汇总列的失效范围不止被改的那一行**：
     *   · 被改的是某一行下面的子块 ⇒ 那一行的汇总值过期（沿父链把落在表里的祖先行补一遍）；
     *   · 被改的是汇总定义本身（`_rollup` 变了）⇒ 每一行的读法都变了，整表重画。
     * 没有汇总列时零额外开销；这块判断与行内块下属性行的祖先重画同一条判据。
     */
    const rollupCols = this.cols.filter((c) => {
      const def = this.deps.defs().find((d) => d.id === c.key)
      return def !== undefined && readRollup(def) !== undefined
    })
    // 派生定义本身变了（汇总或公式）⇒ 每一行的读法都变了，整表重画——
    // 公式列不在 rollupCols 里（只依赖本行源属性），但定义变更这一路它同样适用，
    // 所以问在门外：只有公式列的表也得在这里拦住，否则定义改了屏幕不动。
    const derivedDefChanged = ids.some((id) => {
      const def = this.deps.defs().find((d) => d.id === id)
      return def !== undefined && (readRollup(def) !== undefined || readFormula(def) !== null)
    })
    if (derivedDefChanged) {
      this.patchAll()
      return
    }
    if (rollupCols.length > 0) {
      const touched = new Set(ids)
      for (const id of ids) {
        let cur = this.deps.store.parentIdInTree(id)
        while (cur !== undefined && cur !== null && !touched.has(cur)) {
          touched.add(cur)
          cur = this.deps.store.parentIdInTree(cur)
        }
      }
      for (const id of touched) this.patch(id)
      return
    }
    for (const id of ids) this.patch(id)
  }

  /** 竖直滚动：窗口化时才需要重算挂载范围 */
  private windowIfNeeded(): void {
    if (!this.virtual) return
    // 正在编辑的行不能被卸载：宁可这一帧不换窗口，也不要打断输入
    if (this.deps.cell.editingId) return
    this.renderWindow(false)
  }

  private applyShape(): void {
    this.root.dataset.virtual = this.virtual ? '1' : '0'
    // 300 行以上才让浏览器跳过屏幕外的行；窗口化那档不用它（DOM 里根本没有屏外的行）
    this.root.dataset.cv = !this.virtual && this.rows.length >= 300 ? '1' : '0'
    this.root.style.setProperty('--tv-row-h', CSS.px(this.rowH).toString())
    const [title, ...props] = this.cols.map((c) => CSS.px(c.width).toString())
    this.root.style.setProperty('--tv-title-w', title ?? CSS.px(defaultWidthOf(TITLE_COLUMN)).toString())
    this.root.style.setProperty('--qv-cols', ['var(--tv-title-w)', ...props].join(' '))
  }

  private sortSignature(view: ViewConfig): string {
    return JSON.stringify(view.sort ?? [])
  }

  /**
   * 这一列从显示配置算出来（**唯一入口**，render 与 sync 共用）：
   * 白名单在场＝按它（**空数组＝只标题**），缺省＝装配层给的计算显示键。
   * 宽度是布局元数据（`view.table.widths`），不在白名单里——隐藏过的列再显示，宽度还在。
   */
  private colsOf(view: ViewConfig): TableCol[] {
    const widths = view.table?.widths ?? {}
    const keys = [...new Set([...(view.displayProps ?? this.deps.defaults()), ...(this.deps.extraCols?.() ?? [])])]
    return [
      { key: TITLE_COLUMN, width: widths[TITLE_COLUMN] ?? defaultWidthOf(TITLE_COLUMN) },
      ...keys.map((key) => ({ key, width: widths[key] ?? defaultWidthOf(key) })),
    ]
  }

  /** `select` 列的「选项 id → 兄弟顺序」；别的列不进这张表（排序仍走默认取值） */
  private rebuildChoiceRanks(): void {
    this.choiceRanks.clear()
    for (const def of this.deps.defs()) {
      if (propKindOf(def) !== 'select') continue
      const ranks = new Map<string, number>()
      choicesOf(def).forEach((choice, i) => ranks.set(choice.id, i))
      this.choiceRanks.set(def.id, ranks)
    }
  }

  /** 格子里要用的查找：整片森林扫一次（含软删），之后每格只查表 */
  private rebuildLookups(): void {
    this.lookupIndex.rebuild(this.deps.store.blocks)
  }

  /** 一格 `select` 的查找（`find` 含软删；名字走同一份标签表） */
  private lookup(): ChoiceLookup {
    return this.lookupIndex.lookup()
  }

  /** 增量修补：软删的旧对象留着（显示旧名），purge 的摘掉（不拿旧对象当「还在」） */
  private rememberBlock(id: string): void {
    this.lookupIndex.remember(id, (x) => this.deps.store.find(x))
  }

  /**
   * 记录排序：`select` 列按**选项在定义里的顺序**，不按选项 id 的字典序。
   *
   * 不在列表里的值（选项被删 / 来自另一个库）按空值处理，排最后 ——
   * 它没有「第几个」可言，硬给它一个位置会让读者以为那是它的顺序。
   */
  private sorted(): ViewRecord[] {
    const sort = this.deps.view().sort
    if (this.choiceRanks.size === 0) return sortRecords(this.deps.records(), sort)
    const ranks = this.choiceRanks
    return sortRecords(this.deps.records(), sort, (r, key) => {
      const map = ranks.get(key)
      if (!map) return sortValueOf(r, key)
      const value = r.values[key]
      if (typeof value !== 'string' || value === '') return null
      return map.get(value) ?? null
    })
  }

  /* ---------------------------------------------------------- 搭 */

  private buildAll(): void {
    this.rendered.clear()
    this.winFrom = -1
    this.winTo = -1
    this.buildHead()
    this.body.replaceChildren()
    this.renderWindow(true)
  }

  private buildHead(): void {
    this.head.hidden = false
    this.head.replaceChildren()
    this.propLabels = propDisplayLabels(this.deps.store.blocks)
    const cell = (cls: string): HTMLElement => {
      const el = document.createElement('div')
      el.className = `tv-cell ${cls}`
      return el
    }
    const gutter = cell('tv-gutter')
    this.head.appendChild(gutter)
    for (const col of this.cols) {
      const title = col.key === TITLE_COLUMN
      const el = cell(`tv-h ${title ? 'tv-title' : 'tv-prop'}`)
      el.dataset.col = col.key
      const label = document.createElement('span')
      label.className = 'ui-ellipsis'
      label.textContent = this.labelOf(col.key)
      el.appendChild(label)
      el.dataset.tip = label.textContent
      if (isSortableColumn(col.key)) {
        el.dataset.sortable = '1'
        el.dataset.tip += ' · ' + t('ui.view.sortHint')
        el.addEventListener('click', () => this.toggleSort(col.key))
      }
      if (!title && this.deps.renameColumn && this.deps.promptName && this.deps.defs().some((d) => d.id === col.key)) {
        el.appendChild(this.renameHandle(col))
      }
      if (this.deps.setWidth) el.appendChild(this.resizeHandle(col))
      this.head.appendChild(el)
    }
    const actions = cell('tv-actions')
    if (this.deps.createColumn && this.deps.promptName) actions.appendChild(this.addColumnButton())
    this.head.appendChild(actions)
    this.sortSig = this.sortSignature(this.deps.view())
    this.paintHeadState()
  }

  /** 全选/连选的作用域：分组表用完整记录序；平表用当前显示序（排序后的 `this.rows`） */
  selectionOrder(): readonly string[] {
    return this.deps.selectionOrder?.() ?? this.rows.map((r) => r.block.id)
  }

  /**
   * 选择态变了：只改**已渲染行**的选中底色，不重排整表。
   * 窗口外行没有 DOM 无妨——它们滚进来时 `makeRow` 按同一份 id 集画。
   */
  syncSelection(): void {
    const sel = this.deps.selection
    if (!sel) return
    for (const [id, els] of this.rendered) {
      const on = sel.has(id)
      els.row.dataset.selected = on ? '1' : '0'
    }
  }

  private paintHeadState(): void {
    const sort = this.deps.view().sort ?? []
    for (const el of this.head.querySelectorAll<HTMLElement>('[data-col]')) {
      const dir = sort.find((s) => s.by === el.dataset.col)?.dir
      delete el.dataset.sort
      el.querySelector('.tv-sort')?.remove()
      if (!dir) continue
      el.dataset.sort = dir
      const mark = createIcon(dir === 'desc' ? 'arrow-down' : 'arrow-up', 'sm')
      mark.classList.add('tv-sort')
      el.firstElementChild?.after(mark)
    }
    this.applyDragLock()
  }

  /** 有显示排序时行序不归我：块标不再可拖（点击打开照旧），免得拖完又被视图排序摆回去 */
  private applyDragLock(): void {
    const locked = !this.deps.canMoveRow?.() || (this.deps.view().sort?.length ?? 0) > 0
    this.root.dataset.rowDrag = locked ? '0' : '1'
    for (const els of this.rendered.values()) {
      const marker = els.row.querySelector<HTMLElement>('.cell-left .marker')
      if (marker) marker.draggable = !locked
    }
  }

  private clearDropMarks(): void {
    for (const el of this.body.querySelectorAll<HTMLElement>('[data-drop]')) delete el.dataset.drop
  }

  /** 点表头：升 → 降 → 取消（第三次点击回到「原样」） */
  private toggleSort(key: string): void {
    const cur = (this.deps.view().sort ?? []).find((s) => s.by === key)?.dir
    this.deps.sort(key, cur === undefined ? 'asc' : cur === 'asc' ? 'desc' : '')
  }

  /**
   * 列缘的拖拽把手：按下起记、拖动只改**本地的**预期宽（格子宽度跟着指针走），
   * 松手才写一次 `setWidth`（配置写一条撤销，拖动过程零写）。
   * 宽度夹档在读路径（`withWidth`），这里只管把指针位移换算成 px。
   */
  private resizeHandle(col: TableCol): HTMLElement {
    const handle = document.createElement('span')
    handle.className = 'tv-resize'
    handle.addEventListener('click', (e) => e.stopPropagation())
    handle.addEventListener('pointerdown', (e) => {
      if (this.cancelResize) return
      e.preventDefault()
      e.stopPropagation()
      const startX = e.clientX
      const startW = col.width
      this.cancelResize = trackPointerResize(window, e.pointerId, startX, startW, (width) => {
        col.width = width
        this.applyShape()
      }, (width) => {
        this.cancelResize = null
        if (width !== null) this.deps.setWidth?.(col.key, width)
      })
    })
    return handle
  }

  /** 列头改名：名字是定义块自己的正文，不是排序键；独立按钮免得和点表头排序抢单击 */
  private renameHandle(col: TableCol): HTMLElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'tv-rename'
    btn.appendChild(createIcon('pencil', 'sm'))
    btn.dataset.tip = t('ui.view.table.renameField')
    btn.setAttribute('aria-label', t('ui.view.table.renameField'))
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.deps.promptName?.({
        anchor: () => (btn.isConnected ? btn.getBoundingClientRect() : null),
        trigger: btn,
        title: t('ui.view.table.renameFieldTitle'),
        value: this.labelOf(col.key),
        placeholder: t('ui.view.table.fieldPlaceholder'),
        submitText: t('ui.view.renameApply'),
        cancelText: t('ui.view.renameCancel'),
        onSubmit: (name) => this.deps.renameColumn?.(col.key, name),
      })
    })
    return btn
  }

  /** 表头「＋」：建定义并把这一列写进显示白名单，名字走与改名同一台浮层 */
  private addColumnButton(): HTMLElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'tv-add-col'
    btn.appendChild(createIcon('plus', 'sm'))
    btn.dataset.tip = t('ui.view.table.addField')
    btn.setAttribute('aria-label', t('ui.view.table.addField'))
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.deps.promptName?.({
        anchor: () => (btn.isConnected ? btn.getBoundingClientRect() : null),
        trigger: btn,
        title: t('ui.view.table.addFieldTitle'),
        value: '',
        placeholder: t('ui.view.table.fieldPlaceholder'),
        submitText: t('ui.view.table.addFieldApply'),
        cancelText: t('ui.view.table.addFieldCancel'),
        onSubmit: (name) => this.deps.createColumn?.(name),
      })
    })
    return btn
  }

  private labelOf(key: string): string {
    if (key === TITLE_COLUMN) return t('ui.view.col.title')
    if (key === TAGS_COLUMN) return t('ui.props.tagsTitle')
    if (key === CHILDREN_COLUMN) return t('ui.view.col.children')
    if (key === CREATED_COLUMN) return t('ui.props.createdAt')
    if (key === MODIFIED_COLUMN) return t('ui.props.modifiedAt')
    if (key === PATH_COLUMN) return t('ui.view.col.path')
    if (key === REF_COUNT_COLUMN) return t('ui.view.col.refCount')
    if (key === REL_KINDS_COLUMN) return t('ui.view.col.relKinds')
    if (key === VIA_COLUMN) return t('ui.view.col.via')
    if (key === MATCHED_COLUMN) return t('ui.view.col.matched')
    if (key === SHARED_TAGS_COLUMN) return t('ui.view.col.sharedTags')
    const shown = this.propLabels.get(key)
    if (shown) return shown
    const def = this.deps.defs().find((d) => d.id === key)
    return def ? propLabel(def) : t('ui.view.columnMissing')
  }

  /* ---------------------------------------------------------- 画行 */

  /**
   * 渲染窗口（`from` 之前的行用上留白撑开、`to` 之后用下留白撑开）。
   * 非窗口化时一次画全量。
   */
  private renderWindow(reset: boolean): void {
    const total = this.rows.length
    let from = 0
    let to = total
    if (this.virtual) {
      const headH = this.head.getBoundingClientRect().height || this.rowH
      const top = Math.max(0, this.scroll.scrollTop - headH)
      const viewH = this.scroll.clientHeight || 600
      from = Math.max(0, Math.floor(top / this.rowH) - OVERSCAN)
      to = Math.min(total, Math.ceil((top + viewH) / this.rowH) + OVERSCAN)
      if (!reset && from === this.winFrom && to === this.winTo) return
    }
    this.winFrom = from
    this.winTo = to
    this.rendered.clear()
    const frag = document.createDocumentFragment()
    for (let i = from; i < to; i++) frag.appendChild(this.makeRow(this.rows[i]!))
    this.body.replaceChildren()
    this.body.style.paddingTop = this.virtual ? CSS.px(from * this.rowH).toString() : ''
    this.body.appendChild(frag)
    if (this.virtual && to < total) {
      const tail = document.createElement('div')
      tail.className = 'tv-tail'
      tail.style.height = CSS.px((total - to) * this.rowH).toString()
      this.body.appendChild(tail)
    }
    this.renderFoot()
    this.applyDragLock()
    this.syncSelection()
  }

  private makeRow(r: ViewRecord): HTMLElement {
    const row = document.createElement('div')
    row.className = 'tv-row'
    row.dataset.blockId = r.block.id
    row.dataset.depth = '0'
    row.dataset.selected = this.deps.selection?.has(r.block.id) ? '1' : '0'

    const gutter = document.createElement('div')
    gutter.className = 'tv-cell tv-gutter'
    const left = document.createElement('span')
    left.className = 'cell-left'
    // 平表的块标兼行把手：左键打开／右键菜单／拖动搬这一行，与大纲行同一颗 `buildMarker`
    const marker = buildMarker(r.block, {
      targetId: r.block.id,
      find: (id) => this.deps.store.find(id),
      handle: true,
    })
    marker.addEventListener('dragstart', (e) => {
      if (this.root.dataset.rowDrag !== '1') return
      e.stopPropagation()
      this.endRowDrag?.()
      setDragBlock(e.dataTransfer, r.block.id)
      // 滚动换窗会摘掉把手，取消时 dragend 可能改发到 body。
      const end = (): void => {
        window.removeEventListener('dragend', end, { capture: true })
        this.endRowDrag = null
        if (currentDraggedId() === r.block.id) clearDragBlock()
        this.clearDropMarks()
      }
      this.endRowDrag = end
      window.addEventListener('dragend', end, { capture: true, once: true })
    })
    left.appendChild(marker)
    gutter.appendChild(left)
    row.appendChild(gutter)
    row.addEventListener('dragover', (e) => {
      if (!this.endRowDrag || this.root.dataset.rowDrag !== '1' || !currentDraggedId()) return
      e.preventDefault()
      e.stopPropagation()
      const rect = row.getBoundingClientRect()
      this.clearDropMarks()
      row.dataset.drop = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    })
    row.addEventListener('dragleave', () => {
      if (row.dataset.drop) delete row.dataset.drop
    })
    row.addEventListener('drop', (e) => {
      if (!this.endRowDrag || this.root.dataset.rowDrag !== '1') return
      const from = draggedBlockId(e.dataTransfer)
      if (!from || from !== currentDraggedId()) return
      e.preventDefault()
      e.stopPropagation()
      const place = row.dataset.drop === 'before' ? 'before' : 'after'
      this.endRowDrag()
      const host = this.deps.host()
      if (this.deps.store.parentIdInTree(from) !== host.id) return
      const plan = dropMove({ roots: [host] }, from, r.block.id, place)
      if (plan?.parentId !== host.id || host.children[plan.index]?.id === from) return
      this.deps.moveRow?.(from, plan.index)
    })

    const cells = new Map<string, HTMLElement>()
    for (const col of this.cols) {
      const cell = document.createElement('div')
      // 标题格不套 `ui-ellipsis`：那一格在编辑期要能长高换行（省略号在内层文字上）
      cell.className = `tv-cell ${col.key === TITLE_COLUMN ? 'tv-title' : 'tv-prop ui-ellipsis'}`
      cell.dataset.col = col.key
      if (col.key !== TITLE_COLUMN) cell.dataset.prop = col.key
      cell.tabIndex = -1
      bindCellBrowseKeys(cell, this.navFor(cell))
      cell.appendChild(col.key === TITLE_COLUMN ? this.titleInner(r) : this.cellContent(r, col.key))
      if (col.key !== TITLE_COLUMN) {
        // 契约绑在**整格**（不只是 .tv-editor）：只读列也是 Tab 轴上的一格
        bindCellKeys(cell, this.navFor(cell), {
          commit: () => {
            const active = document.activeElement
            if (active instanceof HTMLElement && active !== cell && cell.contains(active)) {
              active.dispatchEvent(new Event('change', { bubbles: true }))
            }
          },
          revert: () => {
            const active = document.activeElement
            if (active instanceof HTMLElement && active !== cell) this.revertCell(active)
          },
          clear: () => {
            const rowId = cell.closest<HTMLElement>('.tv-row')?.dataset.blockId ?? ''
            const colKey = cell.dataset.col ?? ''
            if (colKey !== TITLE_COLUMN) this.deps.clearValue(rowId, colKey)
          },
          composing: () => false,
        })
        /**
         * 焦点可能在整格（`tabindex=-1`）而不是 .prop-asset：图片粘贴在这里
         * 委托给格里的资产控件；文本/表格粘贴仍归根上的 TSV 处理。
         */
        cell.addEventListener('paste', (e) => {
          const files = clipboardAssetFiles(e.clipboardData)
          if (files.length === 0) return
          if (!pasteAssetFiles(cell, files)) return
          e.preventDefault()
          e.stopPropagation()
        })
      }
      cells.set(col.key, cell)
      row.appendChild(cell)
    }

    const actions = document.createElement('div')
    actions.className = 'tv-cell tv-actions'
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'tv-del edit-secondary'
    del.dataset.tip = t('ui.view.deleteRow')
    del.setAttribute('aria-label', del.dataset.tip)
    del.appendChild(createIcon('x', 'sm'))
    del.addEventListener('click', (e) => {
      e.preventDefault()
      // 先结束正在进行的标题编辑，否则那条「改动时刻」的边界会落在一个已经看不见的块上
      this.deps.cell.commit()
      this.deps.deleteRow(r.block.id)
    })
    actions.appendChild(del)
    row.appendChild(actions)

    this.rendered.set(r.block.id, { row, title: cells.get(TITLE_COLUMN)!, cells })
    return row
  }

  private titleInner(r: ViewRecord): HTMLElement {
    const box = document.createElement('div')
    box.className = 'tv-title-inner'
    this.deps.cell.render(r.block, box)
    box.addEventListener('click', (e) => {
      // 引用/原子先导航：只认「点到的是谁」，不认「点在格子里」——否则点 `[[某页]]` 会进编辑
      const target = e.target as HTMLElement | null
      if (!target) return
      this.deps.cell.handleClick(r.block.id, target, clickModsOf(e), { x: e.clientX, y: e.clientY }, box, this.navFor(box))
    })
    return box
  }

  /** 一次就地编辑结束：只重画那一行（整表重排会丢滚动与 hover） */
  afterEdit(blockId: string): void {
    this.patch(blockId)
  }

  private cellContent(r: ViewRecord, key: string): HTMLElement {
    if (key === TAGS_COLUMN) {
      const box = document.createElement('div')
      box.className = 'tv-tags'
      if (this.deps.tagActions?.menu) box.dataset.tagHost = r.block.id
      const chips = r.tags.map((tag) => makeTaggedChip(r.block.id, tag, displayNameOf(tag)))
      box.append(...withTagActions(r.block, chips, this.deps.tagActions))
      if (r.tags.length === 0) box.dataset.empty = '1'
      return box
    }
    if (key === CHILDREN_COLUMN) {
      const box = document.createElement('div')
      box.className = 'tv-count'
      box.textContent = String(liveChildren(r.block).length)
      return box
    }
    if (key === CREATED_COLUMN || key === MODIFIED_COLUMN) {
      const box = document.createElement('div')
      box.className = 'tv-time'
      box.textContent = stampTimeMs(key === CREATED_COLUMN ? r.block.created : r.block.modified)
      return box
    }
    /**
     * **保留键**里的只读列：路径与派生值（引用次数/命中词/共同标签）。
     * 它们不是属性槽，走到 `propEditor` 只会拿到「已删除的属性」那一个空控件。
     */
    if (
      key === PATH_COLUMN ||
      key === REF_COUNT_COLUMN ||
      key === REL_KINDS_COLUMN ||
      key === VIA_COLUMN ||
      key === MATCHED_COLUMN ||
      key === SHARED_TAGS_COLUMN
    ) {
      const box = document.createElement('div')
      box.className = 'tv-plain ui-ellipsis'
      // 提及栏的命中列画「片段 ＋ 每处转换按钮」；其余只读列仍是纯文本
      if (key === MATCHED_COLUMN) {
        const m = mentionDerivedOf(r)
        if (m && this.deps.convertMention) {
          renderMentionField(box, m, (spot) => this.deps.convertMention!(r.block.id, spot))
          return box
        }
      }
      box.textContent = fieldTextOf(r, key)
      if (box.textContent === '') box.dataset.empty = '1'
      return box
    }
    return this.propEditor(r, key)
  }

  /**
   * 属性格：一个控件，一次提交一条 op。
   *
   * 控件与属性区**共用** `makeCellEditor`（`ui/properties.ts`）：两处各写一套，
   * 迟早在某个类型上分叉（例如数字在面板里是 number、在表里是字符串）。
   */
  private propEditor(r: ViewRecord, propId: string): HTMLElement {
    const box = document.createElement('div')
    box.className = 'tv-editor'
    if (!r.block) return box
    const def = this.deps.defs().find((d) => d.id === propId)
    const row = cellRow(r, propId, def, this.deps.store.blocks, this.lookup(), this.deps.fields?.())
    const deps = {
      pickRef: this.deps.pickRef,
      pickChoice: this.deps.pickChoice,
      openDirMenu: this.deps.openDirMenu,
      pickAsset: this.deps.pickAsset,
      ingestAssetFiles: this.deps.ingestAssetFiles,
      openAssetSource: this.deps.openAssetSource,
      assetActivation: this.deps.assetActivation,
      confirm: this.deps.confirm,
      toast: this.deps.toast,
      refLabel: this.deps.refLabel,
      tagName: this.deps.tagName,
    }
    box.appendChild(
      makeCellEditor(
        row,
        (v) => {
          if (v === undefined) this.deps.clearValue(r.block.id, propId)
          else this.deps.setValue(r.block.id, propId, v)
        },
        deps,
        r.block,
        'cell',
      ),
    )
    return box
  }

  /* ---------------------------------------------------------- 修补 */

  private patchAll(): void {
    for (const r of this.rows) this.patchRow(r)
  }

  private patch(id: string): void {
    const r = this.rows.find((x) => x.block.id === id)
    if (!r) return
    this.patchRow(r)
  }

  /**
   * 修补一行：标题重新投影、值格重建。
   *
   * ⚠️ **正在输入的格子不碰**：重建会把焦点与 IME 的预编辑串一起弄丢。
   *    它的值本来就是这个格子的用户刚打的东西，不需要别人替他刷新。
   */
  private patchRow(r: ViewRecord): void {
    const els = this.rendered.get(r.block.id)
    if (!els) return
    const editing = this.deps.cell.editingId === r.block.id
    if (!editing && !els.title.contains(document.activeElement)) {
      els.title.replaceChildren(this.titleInner(r))
    }
    for (const [key, cell] of els.cells) {
      if (key === TITLE_COLUMN) continue
      /**
       * **正在打字的格子不碰**：重建会把焦点与 IME 的预编辑串一起弄丢。
       * 判据收窄到「焦点在输入框／可编辑区里」——只是按过格子里的按钮（多值 chips 的
       * `×`、下拉）不算：那种焦点本来就随控件一起消失，而把它算进来会让
       * 「刚摘掉一项、格子还画着旧项」变成一次静默的无反应。
       *
       * 资产格例外：焦点在它的任何一件上（地址框／摘要／选文件）都原地同步、不重建。
       * 粘贴回来时输入框收成摘要、摘要把焦点交给摘要按钮——下一次 ⌘V 还得落在这格；
       * 重建会把那个按钮换掉，焦点掉到 body，第二次粘贴就进不来了。
       */
      if (isTypingIn(cell) || isAssetControlFocused(cell)) {
        syncAssetCell(cell, r.block.props?.[key])
        continue
      }
      cell.replaceChildren(this.cellContent(r, key))
    }
  }
}

/** 一个格子里现在有人**在打字**吗（输入框／可编辑区持焦；按钮持焦不算） */
function isTypingIn(cell: HTMLElement): boolean {
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || !cell.contains(el)) return false
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable
}

/** 焦点在资产控件的任何一件上（地址框／摘要／选文件）：这一格只能原地同步，不能重建 */
function isAssetControlFocused(cell: HTMLElement): boolean {
  const el = document.activeElement
  return el instanceof HTMLElement && cell.contains(el) && el.closest('.prop-asset') !== null
}

/**
 * 一格属性需要的 `FieldRow`（派生不落库；与属性区同一份形状，只少来源与顺序）。
 *
 * 汇总值（`_rollup`）不住属性袋：有字段表时走 `readField` 取「值 ＋ provenance」，
 * 交给只读值件画条；其余列仍读属性袋（与表格既有口径一致——声明未填的布尔
 * 在格子里仍是「未点」，不额外兜成 `false`）。
 */
function cellRow(
  record: ViewRecord,
  propId: string,
  def: Block | undefined,
  forest: readonly Block[],
  lookup: ChoiceLookup,
  fields?: FieldTable,
): FieldRow {
  const block = record.block
  const rollup = def !== undefined && readRollup(def) !== undefined
  const formula = def !== undefined && readFormula(def) !== null
  const read = (rollup || formula) && fields ? readField(block, propId, fields) : undefined
  const value = read ? read.value : record.values[propId]
  const kind = def ? propKindOf(def) : 'text'
  const fmt = def ? formatOf(def) : undefined
  const target = fields ? targetValueOf(block, propId, fields) : undefined
  const effUnit = fields ? effectiveUnitOf(def, fields, propId) : {}
  const row: FieldRow = {
    propId,
    label: def ? propLabel(def) || propId : propId,
    kind,
    ...(fmt !== undefined ? { format: fmt } : {}),
    cardinality: def ? cardinalityOf(def) : 'one',
    value,
    ...(read?.detail ? { detail: read.detail } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(effUnit.duration ? { duration: true as const } : {}),
    ...(effUnit.unit !== undefined ? { unit: effUnit.unit } : {}),
    ...(rollup ? { rollup: true as const } : {}),
    ...(formula ? { formula: true as const } : {}),
    // filled 与面板行同一判据：派生格按读出的值判有无（声明过但算不出数 = 没值），
    // 不按声明判——否则空公式/空域汇总在表格里也占着「有值」的样子。
    filled: read ? hasReadValue(read.value) : hasValue(block, propId),
    def,
    sources: [],
    order: 0,
  }
  /**
   * `select` 的派生与 `fieldRows` 走**同一个** `choiceCells`：
   * 表格与属性面板各算一套的话，同一条属性会在两处给出不同的可选项。
   */
  if (def && kind === 'select') {
    const cells = choiceCells(block, propId, def, forest, lookup)
    row.choices = cells.choices
    if (cells.currentChoiceLabel !== undefined) row.currentChoiceLabel = cells.currentChoiceLabel
    if (cells.currentChoiceDeleted === true) row.currentChoiceDeleted = true
    if (cells.currentChoiceLabels !== undefined) row.currentChoiceLabels = cells.currentChoiceLabels
    if (cells.currentChoices !== undefined) row.currentChoices = cells.currentChoices
    if (cells.currentChoiceIds !== undefined) row.currentChoiceIds = cells.currentChoiceIds
  }
  return row
}
