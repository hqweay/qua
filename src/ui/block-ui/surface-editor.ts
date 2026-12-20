/**
 * **就地单块编辑器**：把「一格的正文」画成**那一格自身**可编辑的样子。
 *
 * 一台实例、一处编辑、零模式。三条判据：
 *   · **编辑器不是浮层**：它装进被点的那一格，格子就是编辑器的盒子（位置、宽度、字体、
 *     内边距全部继承），所以「点下去」和「能打字」之间没有一次可看见的模式切换。
 *   · **成本与结果条数无关**：一台实例跟着焦点走；N 行/N 张卡常驻一台是量级错误。
 *     换一格＝把岛根挪过去并装另一块（一次 `loadPage`），与大纲换页同一条路径。
 *   · **布局承诺归槽位**：卡片随内容长高（它本来就该），表格行在**编辑期**长高、
 *     提交后回到密度档（密度是阅读期的约束，不是书写期的）。
 *
 * 三条会静默出错的地方：
 *   · **↵ 是敲完了，不是拆一块**：capture 拦下，否则会在格子里拆出一块看不见的块；
 *   · **Esc 要把打开那一刻的内容写回去**：编辑器是边打边写模型的，取消只能显式写回；
 *   · **组合期不提交**：输入法的 ↵ 是选词。
 */
import { flatten, writeBlockContent, type Block, type BlockStore, type ClickMods, type FoldState } from '../../core/index.ts'
import { plainLen } from '../../core/model/runs.ts'
import { t } from '../../core/infra/msg.ts'
import type { BlockEditor, RowBodyOverrides, Run } from '../../view/editor/editor.ts'
import { offsetIn } from '../../view/editor/dom-text.ts'
import { rowTxEl } from '../../view/editor/row-dom.ts'
import { EditableBlock } from './editable-block.ts'

export interface RefHit {
  to: string
  /** 日期引用尚未物化时的日期（`data-ref-date`）；其余引用没有 */
  date?: string
  runId?: string
}

export interface AtomHit {
  runId: string
  kind: string
  hash?: string
}

/** 点格子里的东西：与正文用**同一份**修饰键结构 */
export type CellClickMods = ClickMods

/**
 * 网格给格子的几何与落点：只问「当前格在哪、下一格去哪」。清值是属性格自己的行为，不塞进几何契约。
 * 卡片不提供——那里没有行列，键盘仍归编辑器自己（现状不变）。
 */
export interface CellNav {
  /** 当前格的行列（0 起；标题列是 0）；格子已经不在表里就返回 null */
  at(): { row: number; col: number } | null
  /** 这一屏的行列数（列含标题列） */
  size(): { rows: number; cols: number }
  /** 提交之后把焦点落到指定格；末行由 `appendRow` 先建 */
  move(row: number, col: number): void
  /** 方向键浏览：只把焦点移到那一格，不打开编辑器（与 `move` 的「提交后接着写」分开） */
  browse(row: number, col: number): void
  /** 末尾建一行并聚焦其标题格；建不了返回 false */
  appendRow(): boolean
}

/** 提交后挪格：↵/Tab 只要坐标、大小和落点，不要「清值」 */
export type CellCommitNav = Pick<CellNav, 'at' | 'size' | 'move' | 'appendRow'>

/** 浏览态只要坐标与落点：方向键绑定不依赖提交/清值能力 */
export type CellBrowseNav = Pick<CellNav, 'at' | 'size' | 'browse'>

/** 一份键盘契约喂两态：表格标题岛与属性格共用，别在格子层各写一套 */
export interface CellKeyHooks {
  commit(): void
  revert(): void
  composing(): boolean
  /** 只有「格是值」的面提供；块格没有清格语义，缺它时 Backspace/Delete 归原生 */
  clear?(): void
}

/** 文本控件保留原生退格逐字删；只有没有逐字删除语义的控件才接管为「清格」 */
function isTextEntry(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) {
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(target.type)
  }
  return target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)
}

/**
 * 格内键盘契约（capture ＋ stopPropagation：按键表挂在 document 上，不拦就会拆根块）。
 * ↵ 提交并下移、⇧↵ 换行、Tab/⇧Tab 横移（行末跨行、末格追加）、Esc 还原、Backspace/Delete 清值（仅提供 clear 的面）。
 */
export function bindCellKeys(root: HTMLElement, nav: CellCommitNav, hooks: CellKeyHooks): () => void {
  const handler = (e: KeyboardEvent): void => {
    // 组合期是输入法的选词那一下，任何一格都不许把中间态提交出去
    if (e.isComposing || hooks.composing()) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      hooks.revert()
      return
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      if (e.key === 'Enter' && e.shiftKey) return
      const pos = nav.at()
      if (!pos) return
      e.preventDefault()
      e.stopPropagation()
      hooks.commit()
      const { rows, cols } = nav.size()
      if (e.key === 'Enter') {
        if (pos.row + 1 < rows) nav.move(pos.row + 1, pos.col)
        else nav.appendRow()
        return
      }
      const next = e.shiftKey ? pos.col - 1 : pos.col + 1
      if (!e.shiftKey && next >= cols) {
        if (pos.row + 1 < rows) nav.move(pos.row + 1, 0)
        else nav.appendRow()
      } else if (e.shiftKey && next < 0) {
        nav.move(pos.row > 0 ? pos.row - 1 : 0, pos.row > 0 ? cols - 1 : 0)
      } else {
        nav.move(pos.row, next)
      }
      return
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      if (isTextEntry(e.target) || !hooks.clear) return
      e.preventDefault()
      e.stopPropagation()
      hooks.clear()
    }
  }
  root.addEventListener('keydown', handler, true)
  return () => root.removeEventListener('keydown', handler, true)
}

/** 不可编辑的格子里，方向键只挪焦点；输入框／按钮里的方向键归控件自己 */
export function bindCellBrowseKeys(root: HTMLElement, nav: CellBrowseNav): () => void {
  const handler = (e: KeyboardEvent): void => {
    if (e.isComposing) return
    const target = e.target
    if (isTextEntry(target) || target instanceof HTMLButtonElement || target instanceof HTMLSelectElement) return
    const pos = nav.at()
    if (!pos) return
    const { rows, cols } = nav.size()
    let { row, col } = pos
    if (e.key === 'ArrowUp') row = Math.max(0, row - 1)
    else if (e.key === 'ArrowDown') row = Math.min(rows - 1, row + 1)
    else if (e.key === 'ArrowLeft') col = Math.max(0, col - 1)
    else if (e.key === 'ArrowRight') col = Math.min(cols - 1, col + 1)
    else return
    if (row === pos.row && col === pos.col) return
    e.preventDefault()
    e.stopPropagation()
    nav.browse(row, col)
  }
  root.addEventListener('keydown', handler)
  return () => root.removeEventListener('keydown', handler)
}

/**
 * 一次子树编辑结束交回的**视图状态快照**（两张折表）。
 *
 * 卡片把读态与编辑态当同一个视图：读态按它画，进编辑原样交给岛，退出再收回来。
 * 两张表各自回答一件事，不为「一张卡一个状态」合并成一个形状。
 */
export interface RowFoldSnapshot {
  folded?: FoldState
  bodyFolded?: FoldState
}

export interface SurfaceEditorDeps {
  store: BlockStore
  /** 写入事务入口（撤销条目与落盘归装配层） */
  write: Run
  /** 与正文**同一份**事件表（引用跳转、右键菜单、`#` 补全都在里面） */
  wire: (ed: BlockEditor, change: (kind: string) => void) => void
  /**
   * **宿主面的身体覆写**（查询/自动化/定义体用宿主面的缓存）：只跟**子树编辑**
   * （卡片/大纲的记录面）——单格编辑（`edit`）是一格一块，身体画在别处，
   * 格子里长出查询体是错的。
   */
  rowBodies?: RowBodyOverrides
  onFocus: (ed: BlockEditor) => void
  onChange: (kind: string) => void
  /** 投影：把一块的正文画进一个容器（装配层注入，`ui` 不拿整片森林） */
  project: (block: Block, into: HTMLElement) => void
  /** 点标题里的引用/原子（与正文同一条口径） */
  refClick: (hit: RefHit, el: HTMLElement, mods: CellClickMods) => void
  onAtomClick?: (atom: AtomHit, el: HTMLElement, mods: CellClickMods) => void
  /**
   * 冻结范围：正在编辑时，这一片里的外部变化**不重排**。
   * 与 `EditableBlock` 的 `area` 是同一个东西（换 DOM 会打断正在发生的事）。
   */
  area: HTMLElement
  /**
   * 这一次编辑结束（提交或取消）之后：调用方把那一格还原成投影。
   *
   * 第二个参数是**编辑期间的折态快照**（子树折叠 ＋ 只收身体两张表）：卡片把读态与
   * 编辑态当同一个视图，退出编辑后读态按同一张表画。
   */
  onClose: (blockId: string, fold?: RowFoldSnapshot) => void
  /**
   * **这一面此刻的显示白名单**（视图的 `displayProps`）。子树编辑（卡片）与读态投影
   * 吃同一份：读卡按白名单画块下属性行（可能含引擎的创建/修改时间，也可能是一栏
   * 待填），编辑态拿不到就只能退回「声明/自有」那一份——属性行会换内容甚至整行消失，
   * 卡片高度跟着跳。单格编辑（`edit`）不吃它：格子外已经有那一行。
   */
  displayProps?: () => readonly string[] | undefined
}

export class SurfaceEditor {
  private readonly deps: SurfaceEditorDeps
  private cur: {
    island: EditableBlock
    blockId: string
    slot: HTMLElement
    /**
     * 这一格装的是什么：`cell` ＝ 这一块的那一行（↵ 提交、Esc 写回）；
     * `subtree` ＝ 这一块连同子块（↵/Tab 是编辑器的，Esc 只结束编辑、不写回）；
     * `single` ＝ 这一块、不画子块、不做结构写（单块编辑面：导图节点这类）。
     */
    mode: 'cell' | 'subtree' | 'single'
    /** 打开那一刻的样子：Esc 取消要写回它（只对 `cell` 成立） */
    content: readonly unknown[]
    modified: number
    /** 网格键盘契约的监听（`close` 时收掉，别让旧岛抢下一格的按键） */
    unbindKeys?: () => void
  } | null = null

  constructor(deps: SurfaceEditorDeps) {
    this.deps = deps
  }

  /** 现在编辑的是哪一块（`null` ＝ 没在编辑） */
  get editingId(): string | null {
    return this.cur?.blockId ?? null
  }

  /** 这台面上**活着的编辑器**（`null` ＝ 没在编辑）：宿主面解析「当前编辑器」用它 */
  get ed(): BlockEditor | null {
    return this.cur?.island.ed ?? null
  }

  /**
   * 画一个**投影格**（不是输入框）：点它才换成编辑器。
   *
   * 投影与编辑器的文字都走同一份 `project`（run/marks/引用/图片都在），
   * 所以「点下去」时看到的内容就是刚才读到的内容。
   */
  render(block: Block, into: HTMLElement): void {
    into.replaceChildren()
    into.dataset.titleFor = block.id
    into.dataset.tip = t('ui.view.editTitle')
    const inner = document.createElement('span')
    // `tv-title-text` 是表格既有断言与样式的契约名；`surface-text` 是新的一层语义名
    inner.className = 'surface-text ui-ellipsis tv-title-text'
    this.deps.project(block, inner)
    into.appendChild(inner)
    // 空块也要有可见的落点（否则那一格看起来是「没有内容」，而不是「可以写」）
    if (inner.childNodes.length === 0) inner.appendChild(document.createElement('br'))
  }

  /**
   * 点一格：先看是不是引用/原子（导航），不是才进编辑。
   *
   * `slot` 由调用方给（它才知道自己那一格的元素）：卡片是卡片标题格，
   * 表格是标题格的内层。判据用 `closest('[data-ref-to]')` 而不是「点在文字里」——
   * 格子里除了文字还有原子与 chip，它们的职责是「指向别处」。
   */
  handleClick(
    blockId: string,
    target: HTMLElement,
    mods: CellClickMods,
    point?: { x: number; y: number },
    slot?: HTMLElement | null,
    nav?: CellCommitNav,
  ): void {
    const hit = routeCellClick(target)
    if (hit.kind === 'ref') {
      this.deps.refClick(hit.hit, hit.el, mods)
      return
    }
    if (hit.kind === 'atom') {
      this.deps.onAtomClick?.(hit.atom, hit.el, mods)
      return
    }
    if (!slot) return
    this.edit(blockId, slot, point, nav)
  }

  /**
   * 点卡片里的任意一行（标题或子块）：引用/原子仍是导航，其余进**子树编辑**。
   *
   * 与 `handleClick` 的差别只有「装什么」：这里有子块的行也在格子里，
   * 落点读 `data-row-id`；进的是同一台编辑器（`editSubtree`）。
   */
  handleTreeClick(
    rootId: string,
    target: HTMLElement,
    mods: CellClickMods,
    point?: { x: number; y: number },
    slot?: HTMLElement | null,
    fold?: RowFoldSnapshot,
  ): void {
    const hit = routeCellClick(target)
    if (hit.kind === 'ref') {
      this.deps.refClick(hit.hit, hit.el, mods)
      return
    }
    if (hit.kind === 'atom') {
      this.deps.onAtomClick?.(hit.atom, hit.el, mods)
      return
    }
    if (!slot) return
    /**
     * 落点只认**这一格里**的 `.blk`。卡片/格子外面还套着正文的行（页面块），
     * `closest` 会先摸到那一层：把点卡面空白当成点页块 ⇒ 编辑器去聚焦一个
     * 不在这张卡里的块，光标落不下去（图片的 title 行也就叫不出来）。
     */
    const rowEl = target.closest<HTMLElement>('.blk[data-block-id]')
    const rowId = rowEl && slot.contains(rowEl) ? rowEl.dataset.blockId ?? rootId : rootId
    this.editSubtree(
      rootId,
      slot,
      {
        blockId: rowId,
        ...(point !== undefined ? { point } : {}),
      },
      fold,
    )
  }

  /**
   * 在**这一格**里打开这一块的编辑器。
   *
   * 打开＝把投影换成编辑器（同一个盒子、同一个位置），关掉＝把编辑器摘掉、
   * 由调用方重画投影。编辑器会自己 `focus`。
   */
  edit(blockId: string, slot: HTMLElement, point?: { x: number; y: number }, nav?: CellCommitNav): void {
    if (this.cur?.blockId === blockId && this.cur.slot === slot && slot.isConnected) return
    this.commit()
    const block = this.deps.store.find(blockId)
    if (!block) return
    const host = document.createElement('div')
    host.className = 'inline-editor'
    // 单格：外壳格子已经给了行盒/字体，这一台只借正文那一行
    host.dataset.inlineMode = 'cell'
    const island = new EditableBlock({
      host,
      store: this.deps.store,
      write: this.deps.write,
      // 一格 ＝ 一块：它的 children 不归这里画（它们本来就不在格子里）
      initialRoots: [block],
      viewRootId: blockId,
      structuralScope: 'roots',
      // 岛与块 id 绑定（load 不跟随 store，提交路径假定块存在）：删根＝岛失去对象，
      // 删除显式关——格子的收尾由看板/卡片层决定
      allowRootRemove: false,
      // 卡片/格子里再出现露面块也只画占位（深度 1）
      embedBodies: false,
      // 编辑器自己跟随 store 时会把正在打的字换掉；这里只由本组件决定「何时重装」，
      // 而这次编辑只有一次，根本不需要重装
      load: () => {},
      wire: (ed, change) => this.deps.wire(ed, change),
      onChange: (kind) => this.deps.onChange(kind),
      onFocus: (ed) => this.deps.onFocus(ed),
      area: this.deps.area,
      // 单格＝一块：查询/自动化/定义身体画在别处，格子里不接宿主面的身体
    })
    // 先把岛根接进文档再建编辑器：编辑器构造时会量 DOM
    slot.replaceChildren(island.root)
    const ed = island.ensureEditor()
    this.cur = { island, blockId, slot, mode: 'cell', content: block.content, modified: block.modified }
    // 槽位与它所在的行进入「编辑期」：行高让给内容（密度是阅读期的约束）
    slot.dataset.editing = '1'
    const row = slot.closest<HTMLElement>('.tv-row, .lt-row')
    if (row) row.dataset.editing = '1'
    const cell = slot.closest<HTMLElement>('.tv-cell')
    if (cell) cell.dataset.editing = '1'
    this.bindKeys(island.root, ed, blockId, 'cell', nav)
    /**
     * **焦点必须落到里层的可编辑宿主上**：只调 `placeCaret` 不会搬焦点，
     * 键盘事件仍打在原来那个编辑器上（实测：浮层开着，字母进了正文那一行）。
     */
    ed.focusSelf({ preventScroll: true })
    const textEl = rowTxEl(host.querySelector<HTMLElement>(`.blk[data-block-id="${blockId}"]`))
    const off = point && textEl ? caretOffsetAt(this.deps.store, blockId, textEl, point) : plainLen(block.content)
    ed.focusAt(blockId, off)
  }

  /**
   * 在**这一格**里打开这一块的**子树**（一行 ＋ 它的子块），一台编辑器、跟焦点走。
   *
   * 与 `edit` 的差别只有三处，都是「装什么、怎么收尾」：
   *   · **不摘子块**（不传 `viewRootId`）：格子里画的就是这一块的树；
   *   · **岛跟随 store**：子块可能从别处改（正文、另一面），跟随才是同一份；
   *   · **收尾不是「敲完了」**：↵/Tab 归编辑器（拆块、缩进），Esc 只结束编辑（不写回——
   *     子树编辑已经边打边写，回滚一整棵树不是一次「取消」）。
   *
   * `at` 是点击落点：`blockId` 定位到哪一行，`point` 定位到那一行的哪个字。
   */
  editSubtree(
    rootId: string,
    slot: HTMLElement,
    at?: { blockId?: string; point?: { x: number; y: number } },
    fold?: RowFoldSnapshot,
  ): void {
    this.openTreeEditor('subtree', rootId, slot, at, fold)
  }

  /**
   * 在**这一格**里打开这一块的**单块完整编辑器**（导图节点这类）：与 `editSubtree`
   * 同一台完整编辑器（完整键盘、marks、跟随 store），差别有两处，都是「装什么、能改什么」：
   *
   *   · **只画这一块**（`viewRootId`）：它自己的子块由外面画（导图上是别的节点）；
   *   · **不做结构写**（`noStructure`）：在这一块下建子块／拆块／移动／删除都会造出
   *     看不见的块 —— 整笔事务被拒并回滚（回车由 `bindKeys` 收成「敲完了」）。
   *
   * `load` 走 `loadPage` 并显式带 `viewRootId`：`reloadFromStore` 会按「有没有激活视图」
   * 重算 `viewRootId`，而这一面**永远**不画子块 —— 判据不随看法变（title-editor 同一个坑）。
   */
  editSingle(
    blockId: string,
    slot: HTMLElement,
    at?: { blockId?: string; point?: { x: number; y: number } },
  ): void {
    this.openTreeEditor('single', blockId, slot, at)
  }

  /** `editSubtree`（`subtree`）与 `editSingle`（`single`）共用的装配：只差 `viewRootId`／结构闸／载入方式 */
  private openTreeEditor(
    mode: 'subtree' | 'single',
    rootId: string,
    slot: HTMLElement,
    at?: { blockId?: string; point?: { x: number; y: number } },
    fold?: RowFoldSnapshot,
  ): void {
    const single = mode === 'single'
    if (this.cur?.mode === mode && this.cur.blockId === rootId && this.cur.slot === slot && slot.isConnected) return
    this.commit()
    const root = this.deps.store.find(rootId)
    if (!root) return
    const host = document.createElement('div')
    host.className = 'inline-editor'
    // 子树/单块：这一格装的是一棵树或一块，行就是投影行本身（不归零行盒/字体/块标）
    host.dataset.inlineMode = 'subtree'
    // 属性行的**行集**与读态同一份：白名单在编辑一开始取一次（改视图配置会重画这一面）
    const displayProps = this.deps.displayProps?.()
    const island = new EditableBlock({
      host,
      store: this.deps.store,
      write: this.deps.write,
      // 这一格装的是「这一块的树」（子树）或只这一块（single）
      initialRoots: [root],
      ...(single ? { viewRootId: rootId, noStructure: true } : {}),
      ...(displayProps !== undefined ? { displayProps } : {}),
      // 读态的折态原样带进来（同一张卡的两个态是同一个视图）
      ...(fold?.bodyFolded !== undefined ? { initialBodyFolded: fold.bodyFolded } : {}),
      ...(fold?.folded !== undefined ? { initialFolded: fold.folded } : {}),
      structuralScope: 'roots',
      // 岛与块 id 绑定：删根＝岛失去对象，删除显式关——收尾由卡片层决定
      allowRootRemove: false,
      embedBodies: false,
      ...(single
        ? {
            // 只画这一块：每次重取都带显式 viewRootId（不从「有没有激活视图」重算）
            load: (ed: BlockEditor | null, ids?: readonly string[]): void => {
              if (!ed) return
              const b = this.deps.store.find(rootId)
              if (b && ids && ids.length > 0 && !ids.includes(b.id)) return
              ed.loadPage({ roots: b ? [b] : [], folded: ed.doc.folded, ...(b ? { viewRootId: b.id } : {}) })
            },
          }
        : {
            // 跟随 store（与侧槽窗口同一条）：子块在别处被改，这一格也要跟上；
            // 正在打字/组合期由 `EditableBlock` 的冻结策略兜住，不会换掉手下的 DOM
            load: (ed: BlockEditor | null, ids?: readonly string[]) => {
              if (!ed) return
              if (ids && !ids.some((i) => flatten(ed.doc).some((b) => b.id === i))) return
              ed.reloadFromStore()
            },
          }),
      wire: (ed, change) => this.deps.wire(ed, change),
      // 子树面接宿主面的身体缓存：读态与编辑态是同一批实例（收养不重建）。
      // 单块面（`single`）不接：它只画这一块自己的行（子块本来就不在这些行里），
      // 接上视图/查询身会让节点自己的视图在编辑器里再画一遍（实测根节点递归出 6 行）。
      ...(this.deps.rowBodies && !single ? { rowBodies: this.deps.rowBodies } : {}),
      onChange: (kind) => this.deps.onChange(kind),
      onFocus: (ed) => this.deps.onFocus(ed),
      area: this.deps.area,
    })
    slot.replaceChildren(island.root)
    const ed = island.ensureEditor()
    this.cur = { island, blockId: rootId, slot, mode, content: root.content, modified: root.modified }
    slot.dataset.editing = '1'
    this.bindKeys(island.root, ed, rootId, mode)
    ed.focusSelf({ preventScroll: true })
    const targetId = at?.blockId && this.deps.store.find(at.blockId) ? at.blockId : rootId
    const target = this.deps.store.find(targetId)
    const textEl = rowTxEl(host.querySelector<HTMLElement>(`.blk[data-block-id="${targetId}"]`))
    const off = at?.point && textEl ? caretOffsetAt(this.deps.store, targetId, textEl, at.point) : plainLen(target?.content ?? [])
    ed.focusAt(targetId, off)
  }

  /**
   * 提交＝结束这次编辑。
   *
   * ⚠️ 顺序不能反：`close()` 会 dispose 里层编辑器（`island.ed` 变 null），
   *    先关再 `commitEdit` 就什么也不会发生——表现是「改完正文，修改时间停在上一处」。
   */
  commit(): void {
    const cur = this.cur
    if (!cur) return
    const ed = cur.island.ed
    // 子树里正在写的那一行才是这次编辑的对象：根只在「没选区」时兜底
    const target = cur.mode === 'subtree' ? (ed?.sel?.aBlock ?? cur.blockId) : cur.blockId
    this.close()
    ed?.commitEdit(target)
    this.deps.onChange('text')
  }

  /** 取消＝把打开那一刻的内容写回去，然后关掉（只对一格成立；子树已经边打边写） */
  cancel(): void {
    const cur = this.cur
    if (!cur) return
    // 子树与单块编辑器都边打边写，取消只结束编辑（写回只服务 `cell`）
    if (cur.mode !== 'cell') {
      this.commit()
      return
    }
    this.close()
    const block = this.deps.store.find(cur.blockId)
    if (!block) return
    const content = cur.content as Block['content']
    const modified = cur.modified
    this.deps.write((tx) =>
      tx.patch(cur.blockId, (b) => {
        writeBlockContent(b, content)
        b.modified = modified
      }),
    )
    this.deps.onChange('text')
  }

  /** 从文档里摘掉（宿主销毁时）：不回调 `onClose`，那个格子已经跟着一起没了 */
  dispose(): void {
    const cur = this.cur
    if (!cur) return
    cur.unbindKeys?.()
    this.cur = null
    cur.island.dispose()
    cur.island.root.remove()
  }

  /**
   * 一格：Enter 提交、Esc 取消；子树：↵/Tab 归编辑器，Esc 只结束编辑（不写回）。
   *
   * ⚠️ 必须 capture + stopPropagation：按键走的是 `document` 上的绑定表（bubble），
   *    不拦的话 Enter 会命中「拆块」命令——在格子里拆出一块**看不见**的块。
   *    ⚠️ 但子树里的 Esc 不能抢代码岛的那一档：焦点在 CM6 里时让编辑器自己收。
   */
  private bindKeys(
    root: HTMLElement,
    ed: BlockEditor,
    blockId: string,
    mode: 'cell' | 'subtree' | 'single',
    nav?: CellCommitNav,
  ): void {
    if (mode === 'cell' && nav) {
      this.cur?.unbindKeys?.()
      const unbind = bindCellKeys(root, nav, {
        commit: () => this.commit(),
        revert: () => this.cancel(),
        composing: () => ed.probe.isComposing,
      })
      if (this.cur) this.cur.unbindKeys = unbind
      else unbind()
    }
    root.addEventListener(
      'keydown',
      (e) => {
        if (mode === 'cell' && nav) return
        // 代码岛（CM6）自己拥有 Enter 换行 / Esc 退写态：子树与单块面都先让位，
        // 否则单块面的「敲完了」会把 Enter 抢成关闭编辑，代码一行都换不了。
        const inCodeIsland = (e.target as HTMLElement | null)?.closest?.('.cm-editor') != null
        if (e.key === 'Escape') {
          if (mode !== 'cell' && inCodeIsland) return
          e.preventDefault()
          e.stopPropagation()
          if (mode === 'subtree') this.commit()
          else this.cancel()
          return
        }
        if (e.key === 'Enter') {
          if (mode === 'subtree') return
          if (mode === 'single' && inCodeIsland) return
          if (e.isComposing || ed.probe.isComposing) return
          // ⇧↵ 换行（与正文一致）；其余 ↵ 是「敲完了」
          // 单块编辑器（single）也走这一支：结构写被 `noStructure` 拒，不拦这里↵就成了按了没反应
          if (e.shiftKey) return
          e.preventDefault()
          e.stopPropagation()
          this.commit()
        }
      },
      true,
    )
    // 失焦提交：焦点挪到这一格之外（点别处 / 点另一张卡）就算编辑结束
    root.addEventListener('focusout', () => {
      window.setTimeout(() => {
        if (this.cur?.blockId !== blockId) return
        const active = document.activeElement
        if (active && root.contains(active)) return
        this.commit()
      }, 0)
    })
  }

  private close(): void {
    const cur = this.cur
    if (!cur) return
    cur.unbindKeys?.()
    this.cur = null
    // 折态是这一张卡的视图状态：岛要拆了，先把两张表取出来交给调用方
    const tree = cur.island.ed?.doc.folded
    const body = cur.island.ed?.doc.bodyFolded
    const folded = tree && Object.keys(tree).length > 0 ? { ...tree } : undefined
    const bodyFolded = body && Object.keys(body).length > 0 ? { ...body } : undefined
    const fold =
      folded !== undefined || bodyFolded !== undefined
        ? {
            ...(folded !== undefined ? { folded } : {}),
            ...(bodyFolded !== undefined ? { bodyFolded } : {}),
          }
        : undefined
    delete cur.slot.dataset.editing
    const row = cur.slot.closest<HTMLElement>('.tv-row, .lt-row')
    if (row) delete row.dataset.editing
    const cell = cur.slot.closest<HTMLElement>('.tv-cell')
    if (cell) delete cell.dataset.editing
    cur.island.dispose()
    cur.island.root.remove()
    this.deps.onClose(cur.blockId, fold)
  }
}

/**
 * 一次点击落在谁身上：引用／原子／其余。
 *
 * **其余**由调用方决定是编辑还是打开——表格是「点在标题格上就编辑」，
 * 卡片还要先看修饰键。
 */
export type CellClickHit =
  | { kind: 'ref'; hit: RefHit; el: HTMLElement }
  | { kind: 'atom'; atom: AtomHit; el: HTMLElement }
  | { kind: 'none' }

export function routeCellClick(target: HTMLElement): CellClickHit {
  const ref = target.closest<HTMLElement>('[data-ref-to]')
  if (ref?.dataset.refTo) {
    return {
      kind: 'ref',
      hit: {
        to: ref.dataset.refTo,
        ...(ref.dataset.refDate ? { date: ref.dataset.refDate } : {}),
        ...(ref.dataset.atomId ? { runId: ref.dataset.atomId } : {}),
      },
      el: ref,
    }
  }
  const atom = target.closest<HTMLElement>('.atom')
  if (atom?.dataset.atomId) {
    return {
      kind: 'atom',
      atom: {
        runId: atom.dataset.atomId,
        kind: atom.dataset.atomKind ?? '',
        ...(atom.dataset.assetHash ? { hash: atom.dataset.assetHash } : {}),
      },
      el: atom,
    }
  }
  return { kind: 'none' }
}

/**
 * 把屏幕坐标翻成块内偏移（落在原子/引用上就退回末尾）。
 *
 * 表格格与卡片共用：两处各写一遍，「点到的那个字」在两边会不一样，
 * 而这种差异只在手快时看出来。
 */
export function caretOffsetAt(
  store: BlockStore,
  blockId: string,
  tx: HTMLElement,
  point: { x: number; y: number },
): number {
  const end = plainLen(store.find(blockId)?.content ?? [])
  const range = document.caretRangeFromPoint?.(point.x, point.y) ?? null
  if (!range || !tx.contains(range.startContainer)) return end
  const target = range.startContainer
  if (target.nodeType === Node.ELEMENT_NODE && (target as HTMLElement).dataset?.atomId) return end
  return offsetIn(tx, target, range.startOffset)
}

