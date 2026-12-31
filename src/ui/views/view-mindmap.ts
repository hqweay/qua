/**
 * **思维导图**：把一棵**子树**摊成「根在中间、分支向两侧铺开」的节点图。
 *
 * 六条判据：
 *   · **只接 children 源**：查询命中是一批平的行、收藏是一批引用 ——
 *     它们没有「根」可言，画成导图等于凭空指定谁是根。这件事由
 *     `STORED_KINDS_BY_SOURCE` 在**写入前**拦掉，不靠渲染器再判一次。
 *   · **节点就是卡片读态**：每一格由 `renderBlockRows` 画（字/marks/引用/图片/标签/
 *     块下属性行/身体都在），与点进去的编辑器、卡片视图共用同一份行渲染器。
 *   · **节点上的三种特殊形状都在行渲染器里长出来**，导图只决定「展开还是收拢」：
 *     配了视图的节点＝行＋视图身体（不再拆成子节点）；显式选了大纲的节点＝整棵子树成行；
 *     其余＝只投这一块、子块各自成节点。根节点不画自己的视图身体（那会自我嵌套）。
 *   · **HTML 画节点、SVG 画边**：节点里要能放文字与图标（并在窄宽下省略），
 *     那是 HTML 的事；连线只是一段三次贝塞尔，用 SVG 一次画完。
 *     ⚠️ 两者**必须同一坐标系**：节点按 px 定位，边也按同一份 px 画。
 *     旧版给 SVG 一个更小的 viewBox 靠 `preserveAspectRatio` 撑满 —— 线被缩放了、
 *     节点没有，于是每条线都落不到节点边上（实测截图的扇形乱线就是这个）。
 *   · **父居中于子**：纵向位置由「叶子按序占槽、父取首末孩子的中点」推出，
 *     不是按「第几层第几个」平铺 —— 平铺会把不同父的兄弟挤成一列、父子连线横穿别家。
 *     每一侧按列的最大宽度排横坐标（宽节点不会压到下一列）。
 *   · **节点上限是软的**：超过就只画前 N 个并**说出来**。
 *     静默截断会让用户以为「这棵树就这么大」，而那是最容易搞错的一件事。
 *   · **会话态不落盘**：缩放/平移/折叠/聚焦都只活在这一次渲染实例里；树上没有第二份边。
 */
import { walkForest } from '../../core/model/walk.ts'
import { t } from '../../core/infra/msg.ts'
import { viewNote } from './view-note.ts'
import {
  bodyKindOf,
  clickModsOf,
  hasDescendant,
  isQueryBlock,
  nextCycleValue,
  openActionOf,
  outlineChosen,
  toggleChildrenCollapsed,
  type Block,
  type BlockStore,
  type ClickMods,
  type FoldState,
  type GutterField,
  type OpenAction,
  type ViewConfig,
} from '../../core/index.ts'
import { bindDropTarget, dropZone, setDragBlock, zoneHint } from '../../view/dnd.ts'
import { routeCellClick, type SurfaceEditor } from '../block-ui/surface-editor.ts'
import { rowActFrom, type RowAct } from '../../view/editor/row-acts.ts'
import { createIcon, type IconName } from '../../view/icons.ts'
import type { BlockRows } from '../block-ui/block-rows.ts'

/** 导图节点行渲染的选项（行仍由 `renderBlockRows` 画，这里只是「画哪几行、给谁翻折表」） */
export interface MindmapRowsOpts {
  /** 只画这一块自己（分支节点／视图节点）；false＝连同子树的行（显式大纲节点） */
  single: boolean
  /** 根节点不画自己的视图身体：它的视图就是当前这张导图 */
  suppressViewBody: boolean
  folded: FoldState
  bodyFolded: FoldState
  /** 行头动作（只折身体／宽屏）：翻导图实例自己的折表 */
  onBodyAct: (act: 'body-fold' | 'wide', blockId: string) => void
}

export interface ViewMindmapDeps {
  store: BlockStore
  /** 根（children 源的容器） */
  root: () => Block | undefined
  view: () => ViewConfig | null
  /** 与卡片同一份行渲染器：一行/子树（标签、marks、块下属性行、身体都在） */
  rows: (block: Block, opts: MindmapRowsOpts) => BlockRows
  /** 在指定节点末尾新增一个子块；返回新 id（失败＝空串） */
  addChild: (parentId: string) => string
  openBlock: (blockId: string, place?: OpenAction) => void
  /** 块标普通点击＝聚焦/打开（与卡片同一条命令） */
  focusBlock: (blockId: string) => void
  refClick: (hit: { to: string; date?: string; runId?: string }, el: HTMLElement, mods: ClickMods) => void
  onAtomClick?: (atom: { runId: string; kind: string; hash?: string }, el: HTMLElement, mods: ClickMods) => void
  /** 与表格/卡片共用的那一台就地编辑器（单击节点进完整编辑） */
  cell: SurfaceEditor
  /** 正在编辑的块（导图在这期间不整图重铺，否则会摘掉编辑器宿主） */
  editingId: () => string | null
  gutter: (blockId: string) => readonly GutterField[] | undefined
  setValue: (blockId: string, propId: string, value: unknown) => void
  pickGutter: (blockId: string, propId: string, anchor: DOMRect) => void
  clickGutter: (blockId: string, propId: string, anchor: DOMRect) => void
  blockMenu?: (blockId: string, anchor: DOMRect, trigger?: HTMLElement) => void
  move: (blockId: string, parentId: string | null, index: number) => void
  setDirection: (direction: 'both' | 'right') => void
}

/** 节点上限：超过就只画这些（并说出来） */
export const MINDMAP_CAP = 500

/** 节点几何（px）：宽度、间距。CSS 的宽高都从这里来，只此一份。 */
const NODE_W = 200
/** 配了视图的节点要装得下一张表/一组卡：宽一档 */
const NODE_W_VIEW = 420
/** 显式大纲节点的树行要一层缩进：再宽一档 */
const NODE_W_OUTLINE = 300
/** 卡片最小高（单行）；实际高度量出来——三行的卡片本就该更高 */
const NODE_H_MIN = 32
const COL_GAP = 40
const ROW_GAP = 14
const PAD = 24
/** 手动缩放的边界。主动查看全图时允许缩得更小，窄栏也要能看到完整分支。 */
const SCALE_MIN = 0.25
const SCALE_MAX = 2

type NodeMode = 'nodes' | 'view' | 'outline'

interface Node {
  block: Block
  depth: number
  mode: NodeMode
  /** 实测（按模式取）宽度与高度：节点是卡片，宽高不该一样 */
  w: number
  h: number
  /** 分支方向：根的孩子分到两侧时，左边那侧的边要镜像 */
  dir: 1 | -1
  parent: Node | undefined
  children: Node[]
  /** 自己所属的一级分支（根的孩子之一）；根自己指向根。分侧布局按它归类 */
  side: Node | undefined
  /** 画布坐标：左上角 x、纵向中心 y */
  x: number
  y: number
}

interface NodeMeta {
  mode: NodeMode
  single: boolean
  suppressViewBody: boolean
  isRoot: boolean
}

/** 一次渲染的布局快照：节点高度会在挂载后变（进代码编辑/身体展开/view 异步长高），重排只读它 */
interface MindmapLayout {
  nodes: Node[]
  rootNode: Node
  rightSide: Set<Node>
  leftSide: Set<Node>
  svg: SVGSVGElement
  edges: Map<Node, SVGPathElement>
  /** 两侧对中根的纵向偏移。高度变化（编辑长高/身体展开）沿用旧偏移，节点顶不随对中上移，指针下的行不换 hover */
  rightShift: number
  leftShift: number
}

function widthOf(mode: NodeMode): number {
  if (mode === 'view') return NODE_W_VIEW
  if (mode === 'outline') return NODE_W_OUTLINE
  return NODE_W
}

export class ViewMindmap {
  readonly root: HTMLElement
  private readonly deps: ViewMindmapDeps
  /** 不滚动的外壳：工具条/看全貌钉在它上面，不随画布滚走；root 对外仍是它 */
  private readonly frame: HTMLElement
  /** 真正滚动的容器：滚轮/平移/scrollLeft 都在它身上 */
  private readonly scroller: HTMLElement
  /** 画布宽度变了才把横滚重新对中（否则用户拖到右边读分支，一次外来编辑就把他拽回原点） */
  private lastW = -1
  /** 当前这一张图的节点 DOM（`afterEdit` 只补一个，不整图重铺） */
  private readonly cards = new Map<string, HTMLElement>()
  private readonly bodies = new Map<string, HTMLElement>()
  private readonly meta = new Map<string, NodeMeta>()
  /** 每块读态行挂过的身体/行的回收函数（换 DOM 前收；缓存「延后一拍」真拆） */
  private readonly rowDispose = new Map<string, () => void>()
  /** 当前画布布局；卡片高度后变时按它重排（不重铺 DOM，不动焦点） */
  private layout: MindmapLayout | null = null
  /** 节点盒子尺寸观察：进代码编辑/展开身体/view 异步加载会让卡片长高 */
  private readonly nodeObs: ResizeObserver | null
  private relayoutRaf = 0
  /** 拖源（只认本树节点，拒绝正文/别处的块混进来） */
  private dragging = ''
  /** 节点落点的解绑函数（重铺前收掉，避免挂到被摘掉的旧节点上） */
  private readonly offDrops: (() => void)[] = []
  /** 当前缩放（会话态：不落盘、不进配置；实例重建就回 100%） */
  private scale = 1
  /** 内容的自然尺寸（fit 与缩放都要用；重铺时更新） */
  private naturalW = 0
  private naturalH = 0
  private readonly viewport: HTMLElement
  private readonly canvasEl: HTMLElement
  private readonly zoomLabel: HTMLElement
  /** 画布工具条（宽屏态常驻）：缩放／fit／方向；与「看全貌」共用同一个 fit */
  private readonly tools: HTMLElement
  /** 正文态角落的「看全貌」：主动 fit，不是默认缩小 */
  private readonly viewAllBtn: HTMLButtonElement
  /** 退出节点聚焦，回到整张导图 */
  private readonly focusExitBtn: HTMLButtonElement
  /** 拖拽空白平移（pan）：会话态，与 scale 一样不落盘；节点拖拽仍走 dnd 协议 */
  private pan: { id: number; x: number; y: number; left: number; top: number } | null = null
  /** 聚焦的节点（会话态）：根换成它，连同子树仍按导图画；`null`＝整张图 */
  private focusId: string | null = null
  /** 导图实例自己的折叠表（会话态）：大纲子树的「这一行收起整片」 */
  private folded: FoldState = {}
  /** 只收身体那张表（会话态）：节点里的视图/查询身体的折叠 */
  private bodyFolded: FoldState = {}

  constructor(deps: ViewMindmapDeps) {
    this.deps = deps
    this.nodeObs =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.scheduleRelayout())
    this.frame = document.createElement('section')
    this.frame.className = 'vm-frame'
    this.root = this.frame
    this.scroller = document.createElement('div')
    this.scroller.className = 'vm'
    // 不滚动外壳(.vm-frame) → 滚动容器(.vm) → 视口壳(尺寸=内容×scale) → 画布(transform scale)
    // 视口壳撑出正确的滚动区，否则缩放后滚动条还停在自然尺寸处。
    this.viewport = document.createElement('div')
    this.viewport.className = 'vm-viewport'
    this.canvasEl = document.createElement('div')
    this.canvasEl.className = 'vm-canvas'
    this.viewport.appendChild(this.canvasEl)
    this.scroller.appendChild(this.viewport)
    this.frame.appendChild(this.scroller)

    this.tools = document.createElement('div')
    this.tools.className = 'vm-tools'
    this.tools.append(
      this.toolBtn('zoom-out', 'minus', () => this.zoomBy(1 / 1.2)),
      this.zoomLabel = this.makeZoomLabel(),
      this.toolBtn('zoom-in', 'plus', () => this.zoomBy(1.2)),
      this.toolSep(),
      this.toolBtn('fit', 'maximize-2', () => this.fit()),
      this.toolSep(),
      this.toolBtn('dir-both', 'git-fork', () => this.deps.setDirection('both')),
      this.toolBtn('dir-right', 'list-tree', () => this.deps.setDirection('right')),
    )
    this.frame.appendChild(this.tools)

    this.viewAllBtn = document.createElement('button')
    this.viewAllBtn.type = 'button'
    this.viewAllBtn.className = 'vm-viewall'
    this.viewAllBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (this.scale === 1) this.fit()
      else {
        this.scale = 1
        this.applyScale()
        this.centerRoot()
      }
    })
    this.frame.appendChild(this.viewAllBtn)

    this.focusExitBtn = document.createElement('button')
    this.focusExitBtn.type = 'button'
    this.focusExitBtn.className = 'vm-focus-exit'
    this.focusExitBtn.hidden = true
    this.focusExitBtn.dataset.tip = t('ui.mindmap.focusExitTip')
    this.focusExitBtn.setAttribute('aria-label', t('ui.mindmap.focusExitTip'))
    this.focusExitBtn.append(createIcon('corner-up-left', 'sm'), document.createTextNode(t('ui.mindmap.focusExit')))
    this.focusExitBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.setFocus(null)
    })
    this.frame.appendChild(this.focusExitBtn)
    this.bindPan()
  }

  /**
   * 拖拽**空白**平移画布：正文态滚轮归正文（overflow:hidden），大树靠这个浏览；
   * 宽屏态滚轮归导图，但拖拽平移同样可用。两档共用这一处 scroll 偏移。
   * 命中节点/工具条/看全貌时不平移——节点拖拽走 dnd，按钮走自己的 click。
   */
  private bindPan(): void {
    const s = this.scroller
    s.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.deps.editingId() !== null) return
      if (e.target instanceof Element && e.target.closest('.vm-node, .vm-tools, .vm-viewall, .vm-focus-exit')) return
      this.pan = { id: e.pointerId, x: e.clientX, y: e.clientY, left: s.scrollLeft, top: s.scrollTop }
      s.setPointerCapture(e.pointerId)
      s.classList.add('vm-panning')
    })
    s.addEventListener('pointermove', (e) => {
      if (!this.pan || e.pointerId !== this.pan.id) return
      s.scrollLeft = this.pan.left - (e.clientX - this.pan.x)
      s.scrollTop = this.pan.top - (e.clientY - this.pan.y)
    })
    const end = (e: PointerEvent): void => {
      if (!this.pan || e.pointerId !== this.pan.id) return
      this.pan = null
      s.classList.remove('vm-panning')
      if (s.hasPointerCapture(e.pointerId)) s.releasePointerCapture(e.pointerId)
    }
    s.addEventListener('pointerup', end)
    s.addEventListener('pointercancel', end)
  }

  private makeZoomLabel(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'vm-zoom-pct'
    el.textContent = '100%'
    return el
  }

  private toolSep(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'vm-tool-sep'
    return el
  }

  private toolBtn(act: string, icon: IconName, onClick: () => void): HTMLElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'vm-tool'
    b.dataset.act = act
    b.dataset.tip = t(`ui.mindmap.tool.${act}` as 'ui.mindmap.tool.fit')
    b.setAttribute('aria-label', b.dataset.tip)
    b.appendChild(createIcon(icon, 'sm'))
    b.addEventListener('click', (e) => {
      e.stopPropagation()
      onClick()
    })
    return b
  }

  dispose(): void {
    this.deps.cell.commit()
    this.clearDrops()
    this.disposeAllRows()
    this.nodeObs?.disconnect()
    if (this.relayoutRaf !== 0) cancelAnimationFrame(this.relayoutRaf)
    this.relayoutRaf = 0
    this.layout = null
    this.cards.clear()
    this.bodies.clear()
    this.meta.clear()
  }

  private clearDrops(): void {
    for (const off of this.offDrops) off()
    this.offDrops.length = 0
  }

  /** 收掉一块节点读态行挂过的身体/回收袋（缓存「延后一拍」真拆；同任务重建会取消） */
  private disposeRows(blockId: string): void {
    const d = this.rowDispose.get(blockId)
    if (!d) return
    this.rowDispose.delete(blockId)
    d()
  }

  private disposeAllRows(): void {
    for (const d of this.rowDispose.values()) d()
    this.rowDispose.clear()
  }

  /** 把当前 scale 落到 DOM：视口壳撑出滚动区，画布按同一 scale 变换（节点与边同坐标系） */
  private applyScale(): void {
    const s = this.scale
    this.canvasEl.style.transform = `scale(${s})`
    this.viewport.style.width = CSS.px(this.naturalW * s).toString()
    this.viewport.style.height = CSS.px(this.naturalH * s).toString()
    this.zoomLabel.textContent = `${(s * 100).toFixed(s < 0.01 ? 1 : 0)}%`
    for (const button of this.tools.querySelectorAll<HTMLButtonElement>('[data-act^="zoom-"]')) {
      button.disabled = button.dataset.act === 'zoom-out' ? s <= SCALE_MIN : s >= SCALE_MAX
    }
    this.viewAllBtn.textContent = s === 1 ? t('ui.mindmap.viewAll') : t('menu.item.actualSize')
    this.viewAllBtn.dataset.tip = s === 1 ? t('ui.mindmap.viewAllTip') : t('menu.item.actualSize')
    this.viewAllBtn.hidden = s === 1 && this.naturalW <= this.scroller.clientWidth && this.naturalH <= this.scroller.clientHeight
  }

  private centerRoot(): void {
    const root = this.layout && this.cards.get(this.layout.rootNode.block.id)
    if (!root) return
    const s = this.scroller
    s.scrollTo({
      left: (root.offsetLeft + root.offsetWidth / 2) * this.scale - s.clientWidth / 2,
      top: (root.offsetTop + root.offsetHeight / 2) * this.scale - s.clientHeight / 2,
    })
  }

  /**
   * 缩放到「看得全」：纯函数算档位（可视区 ÷ 自然尺寸，取小的且不超过 100%），
   * 不落盘、不进配置。看全貌按钮与宽屏工具条共用这一处。
   */
  private fit(): void {
    if (!this.naturalW || !this.naturalH) return
    const availW = this.scroller.clientWidth
    const availH = this.scroller.clientHeight
    if (availW <= 0 || availH <= 0) return
    this.scale = Math.min(1, availW / this.naturalW, availH / this.naturalH)
    this.applyScale()
    this.centerRoot()
  }

  /** 以视口中心为不动点缩放：滚动补偿让指着的那一块留在原地 */
  private zoomBy(factor: number): void {
    const next = Math.max(SCALE_MIN, Math.min(SCALE_MAX, this.scale * factor))
    if (next === this.scale) return
    const s = this.scroller
    const cx = (s.scrollLeft + s.clientWidth / 2 - this.viewport.offsetLeft) / this.scale
    const cy = (s.scrollTop + s.clientHeight / 2 - this.viewport.offsetTop) / this.scale
    this.scale = next
    this.applyScale()
    s.scrollTo({ left: cx * next - s.clientWidth / 2, top: cy * next - s.clientHeight / 2 })
  }

  /** 聚焦一个节点（`null`＝退出回到整棵导图）：会话态，不落盘 */
  private setFocus(id: string | null): void {
    if (this.focusId === id) return
    this.focusId = id
    this.scale = 1
    this.lastW = -1
    this.scroller.scrollTop = 0
    this.render()
  }

  /**
   * 编辑结束后把那一个节点的读态行放回去。整图重铺会丢横滚位置、打断邻节点编辑，
   * 这里只重建这一张卡片的身体；高度变了才整图重排。
   */
  afterEdit(blockId: string): void {
    const card = this.cards.get(blockId)
    const body = this.bodies.get(blockId)
    const meta = this.meta.get(blockId)
    const block = this.deps.store.find(blockId)
    if (card) delete card.dataset.editing
    if (!card || !body || !meta || !block) {
      this.render()
      return
    }
    const prevH = card.offsetHeight
    const rows = this.buildRows(block, meta)
    body.replaceChildren(rows.el)
    this.rowDispose.set(blockId, rows.dispose)
    if (Math.abs(card.offsetHeight - prevH) > 0.5) this.render()
  }

  private buildRows(block: Block, meta: NodeMeta): BlockRows {
    return this.deps.rows(block, {
      single: meta.single,
      suppressViewBody: meta.suppressViewBody,
      folded: this.folded,
      bodyFolded: this.bodyFolded,
      onBodyAct: (act, blockId) => {
        if (act === 'wide') {
          this.deps.openBlock(blockId, 'tabWide')
          return
        }
        const next: FoldState = { ...this.bodyFolded }
        if (next[blockId]) delete next[blockId]
        else next[blockId] = true
        this.bodyFolded = next
        this.render()
      },
    })
  }

  /**
   * 一个节点画成什么：
   *   · 根＝节点＋分支（根自己的视图就是这张图；聚焦根也按导图画——聚焦语义优先）
   *   · 配了视图的块＝行＋视图身体（子块归身体画，不再拆成节点）
   *   · 显式选大纲的块＝整棵子树成行（树）
   *   · 其余＝只投这一块、子块各自成节点
   */
  private modeOf(block: Block, isRoot: boolean): NodeMode {
    if (isRoot) return 'nodes'
    if (bodyKindOf(block) === 'view') return 'view'
    if (outlineChosen(block)) return 'outline'
    return 'nodes'
  }

  /**
   * 逐块修补：**碰得到这棵树才重画**。
   *
   * 编辑期整图不重铺（会摘掉编辑器宿主），那一笔由 `afterEdit` 补回单个节点。
   */
  sync(ids: readonly string[]): void {
    const base = this.deps.root()
    if (!base) return
    if (this.deps.editingId()) return
    if (this.focusId !== null) {
      const fid = this.focusId
      if (fid === base.id || !hasDescendant({ roots: [base] }, base.id, fid)) {
        this.focusId = null
        this.render()
        return
      }
    }
    const hit = new Set(ids)
    if (hit.has(base.id)) {
      this.render()
      return
    }
    let touched = false
    // 视图身体自行订阅后代，外层重铺会摘掉正在输入的内层编辑器。大纲节点仍由本图更新。
    walkForest(
      [base],
      (b) => {
        if (hit.has(b.id)) {
          touched = true
          return false
        }
      },
      { childless: (b) => this.meta.get(b.id)?.mode === 'view' },
    )
    if (touched) this.render()
  }

  /**
   * 拖到某一节点的三区 → `(parent, index)`。与正文 `resolveDropPlace` 同一语义：
   * 拖到节点中间＝成为它的子块（末尾）；上四分之一＝到它前面；下四分之一＝到它后面。
   * 落点读树的当前父子关系（不是 DOM 邻居），所以左右分侧、折叠都不影响结果。
   */
  private dropAt(node: Node, card: HTMLElement, y: number): { parentId: string | null; index: number } {
    const zone = dropZone(card, y)
    if (zone === 'inside') return { parentId: node.block.id, index: Number.MAX_SAFE_INTEGER }
    const parent = node.parent
    const parentId = parent ? parent.block.id : null
    const siblings = parent ? parent.children : []
    const at = siblings.indexOf(node)
    return { parentId, index: zone === 'before' ? at : at + 1 }
  }

  /** 给节点接落点：悬停说清「移到这里/里面/后面」，松手走同一条 move 写路径 */
  private bindNodeDrop(card: HTMLElement, node: Node): void {
    const off = bindDropTarget(card, {
      accept: (id) => {
        if (this.dragging === '' || id !== this.dragging) return false
        // 不能拖进自己或自己的后代（成环）：沿目标的 parent 链回溯，遇到拖源就拒。
        // parent 来自 walkForest 的树，折叠/截断不影响判据。
        if (id === node.block.id) return false
        let cur: Node | undefined = node
        while (cur) {
          if (cur.block.id === id) return false
          cur = cur.parent
        }
        return true
      },
      targetId: () => node.block.id,
      hint: (_id, e) => zoneHint(dropZone(card, e.clientY)),
      onDrop: (draggedId, _targetId, e) => {
        const at = this.dropAt(node, card, e.clientY)
        this.dragging = ''
        this.deps.move(draggedId, at.parentId, at.index)
      },
    })
    this.offDrops.push(off)
  }

  /** 行 chrome 的动作：与卡片/编辑器同一套 `data-*` 契约，执行器换成导图自己的会话态/命令 */
  private applyRowAct(act: RowAct): void {
    if (act.kind === 'fold') {
      const next: FoldState = { ...this.folded }
      if (next[act.blockId]) delete next[act.blockId]
      else next[act.blockId] = true
      this.folded = next
      this.render()
      return
    }
    if (act.kind === 'group-fold') {
      const doc = { roots: this.deps.store.blocks, folded: { ...this.folded } }
      if (toggleChildrenCollapsed(doc, act.blockId) === null) return
      this.folded = { ...(doc.folded ?? {}) }
      this.render()
      return
    }
    if (act.kind === 'check') {
      const field = this.deps.gutter(act.blockId)?.find((f) => f.propId === act.propId)
      if (!field) return
      const next = nextCycleValue(field.def, field.value)
      if (next.ok) this.deps.setValue(act.blockId, act.propId, next.value)
      return
    }
    this.deps.clickGutter(act.blockId, act.propId, act.el.getBoundingClientRect())
  }

  private focusBtn(blockId: string): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'vm-node-focus'
    b.dataset.tip = t('ui.mindmap.focusNode')
    b.setAttribute('aria-label', t('ui.mindmap.focusNode'))
    b.appendChild(createIcon('crosshair', 'sm'))
    b.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (this.deps.editingId() !== null) this.deps.cell.commit()
      this.setFocus(blockId)
    })
    return b
  }

  /** 节点「＋」：每个可长行子的块一颗（查询节点的行是命中，不造子块） */
  private addChildBtn(block: Block): HTMLButtonElement | null {
    if (isQueryBlock(block)) return null
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'vm-node-add'
    b.dataset.tip = t('ui.mindmap.addChildTip')
    b.setAttribute('aria-label', t('ui.mindmap.addChildTip'))
    b.appendChild(createIcon('plus', 'sm'))
    // 按下那颗＋不要把焦点吸进里层编辑岛（主编辑器会据此记下结构欠账，
    // 200ms 后整片重排把刚开的编辑器连焦点一起换掉）
    b.addEventListener('mousedown', (e) => e.preventDefault())
    b.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.addChildNode(block.id)
    })
    return b
  }

  /** 新增子块：提交在编辑的那一格 → 复用行创建命令 → 定位新节点并直接进入原地编辑 */
  private addChildNode(parentId: string): void {
    if (this.deps.editingId() !== null) this.deps.cell.commit()
    // 写之前先让焦点离开里层编辑岛（按钮按下也不抢焦点，见 addChildBtn）
    const active = document.activeElement
    if (active instanceof HTMLElement && (active.isContentEditable || active.closest('[data-edit-island]'))) {
      active.blur()
    }
    /**
     * 推到下一宏任务再写：click 时 `pointerup` 的释放（`bindPressFreeze` 的
     * `setTimeout(0)`）还没跑，`pointerDownNow()` 仍为真 ⇒ 命令层结构写会把主编辑器
     * 记成「按下期间的欠账」，200ms 后补做整片重排、把刚打开的里层编辑器连同焦点换掉。
     * 等释放先落地，主编辑器当即重排完，再把新节点和编辑器挂上——不多等一拍动画。
     */
    window.setTimeout(() => {
      if (!this.root.isConnected) return
      const newId = this.deps.addChild(parentId)
      if (newId === '') return
      this.revealAdded(parentId, newId)
    }, 0)
  }

  /** 定位新子块：独立节点→滚进视野并单块编辑；大纲父行→子树编辑；视图父→父卡滚入 */
  private revealAdded(parentId: string, newId: string): void {
    const newCard = this.cards.get(newId)
    const newBody = this.bodies.get(newId)
    const newMeta = this.meta.get(newId)
    if (newCard && newBody && newMeta && this.deps.store.find(newId)) {
      newCard.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      this.beginSingleEdit(newId, newCard, newBody)
      return
    }
    const pcard = this.cards.get(parentId)
    const pbody = this.bodies.get(parentId)
    const pmeta = this.meta.get(parentId)
    if (!pcard || !pbody || !pmeta) return
    if (pmeta.mode === 'outline') {
      const row = pbody.querySelector<HTMLElement>(`.blk[data-block-id="${newId}"]`)
      if (!row) return
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      this.disposeRows(parentId)
      pcard.dataset.editing = '1'
      this.deps.cell.editSubtree(
        parentId,
        pbody,
        { blockId: newId },
        { folded: this.folded, bodyFolded: this.bodyFolded },
      )
      return
    }
    // 视图节点的子块由它自己的身体画（卡/表/日历）：父卡在指针下，滚进来即可
    pcard.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  /** 单块就地编辑的打开序：先放掉读态行回收袋，再挂同一台编辑器（与点击进入同一条） */
  private beginSingleEdit(
    blockId: string,
    card: HTMLElement,
    body: HTMLElement,
    point?: { x: number; y: number },
  ): void {
    this.disposeRows(blockId)
    card.dataset.editing = '1'
    this.deps.cell.editSingle(blockId, body, point ? { blockId, point } : { blockId })
  }

  /** 节点交互：与卡片读态同一套点击分工（引用/原子/行 chrome/身体/编辑），外加节点拖拽 */
  private bindNodeEvents(card: HTMLElement, body: HTMLElement, n: Node, meta: NodeMeta): void {
    const inner = (target: Element, sel: string): boolean => {
      const el = target.closest(sel)
      return Boolean(el && body.contains(el))
    }
    body.addEventListener('mousedown', (e) => {
      const target = e.target instanceof HTMLElement ? e.target : null
      if (!target) return
      const act = rowActFrom(target)
      if (act && body.contains(act.el)) {
        e.preventDefault()
        e.stopPropagation()
      }
    })
    body.addEventListener('click', (e) => {
      const target = e.target instanceof HTMLElement ? e.target : null
      if (!target) return
      if (this.deps.editingId() === n.block.id) {
        e.stopPropagation()
        return
      }
      // 嵌套身体（节点自己的视图/查询体、大纲子树里别人的身体）是它自己的交互面
      if (inner(target, '.blk-view-body')) return
      const marker = target.closest<HTMLElement>('[data-focus-for]')
      if (marker?.dataset.focusFor && body.contains(marker)) {
        e.preventDefault()
        e.stopPropagation()
        const place = openActionOf(clickModsOf(e))
        if (place === 'center') this.deps.focusBlock(marker.dataset.focusFor)
        else this.deps.openBlock(marker.dataset.focusFor, place)
        return
      }
      const act = rowActFrom(target)
      if (act && body.contains(act.el)) {
        e.preventDefault()
        e.stopPropagation()
        this.applyRowAct(act)
        return
      }
      if (target.closest('.blk-props-line')) return
      // 修饰键仍是「打开」（卡片级 click 管这一支，不因为正文可编辑就吞掉）
      if (e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return
      const mods = clickModsOf(e)
      const hit = routeCellClick(target)
      if (hit.kind !== 'none') {
        e.preventDefault()
        e.stopPropagation()
        if (hit.kind === 'ref') this.deps.refClick(hit.hit, hit.el, mods)
        else this.deps.onAtomClick?.(hit.atom, hit.el, mods)
        return
      }
      e.preventDefault()
      e.stopPropagation()
      const block = this.deps.store.find(n.block.id)
      if (!block) return
      const point = { x: e.clientX, y: e.clientY }
      if (meta.mode === 'outline') {
        // 大纲子树：整棵树在眼前，点任一行进同一台子树编辑器（结构写在这里是真实的）
        const rowEl = target.closest<HTMLElement>('.blk[data-block-id]')
        const rowId = rowEl && body.contains(rowEl) ? rowEl.dataset.blockId ?? n.block.id : n.block.id
        this.disposeRows(n.block.id)
        card.dataset.editing = '1'
        this.deps.cell.editSubtree(
          n.block.id,
          body,
          { blockId: rowId, point },
          { folded: this.folded, bodyFolded: this.bodyFolded },
        )
        return
      }
      // 分支节点/视图节点：只画当前这一块、不做结构写
      this.beginSingleEdit(n.block.id, card, body, point)
    })
    // 右键：块标＝这一块的菜单；取值图标＝取值菜单；卡身＝这一行所属块的菜单（视图/大纲入口在这）
    card.addEventListener('contextmenu', (e) => {
      const target = e.target instanceof HTMLElement ? e.target : null
      if (!target) return
      if (this.deps.editingId() === n.block.id) return
      if (inner(target, '.blk-view-body')) return
      const marker = target.closest<HTMLElement>('[data-focus-for]')
      if (marker?.dataset.focusFor && body.contains(marker)) {
        if (!this.deps.blockMenu) return
        e.preventDefault()
        e.stopPropagation()
        this.deps.blockMenu(marker.dataset.focusFor, marker.getBoundingClientRect(), marker)
        return
      }
      const act = rowActFrom(target)
      if (act && body.contains(act.el)) {
        if (act.kind !== 'pick') return
        e.preventDefault()
        e.stopPropagation()
        this.deps.pickGutter(act.blockId, act.propId, act.el.getBoundingClientRect())
        return
      }
      if (target.closest('.blk-props-line')) return
      if (!this.deps.blockMenu) return
      e.preventDefault()
      e.stopPropagation()
      const rowEl = target.closest<HTMLElement>('.blk[data-block-id]')
      const rowId = rowEl && body.contains(rowEl) ? rowEl.dataset.blockId ?? n.block.id : n.block.id
      this.deps.blockMenu(rowId, card.getBoundingClientRect(), target)
    })
    // 卡片级点击：吃下带修饰键的行内点击（普通点击已由 body 处理器进编辑）
    card.addEventListener('click', (e) => {
      const target = e.target instanceof HTMLElement ? e.target : null
      if (!target) return
      if (this.deps.editingId() === n.block.id) return
      if (target.closest('.vm-node-focus')) return
      if (inner(target, '.blk-view-body')) return
      if (target.closest('.blk-props-line')) return
      if (!target.closest('.vm-node-body')) return
      const mod = e.shiftKey || e.altKey || e.metaKey || e.ctrlKey
      if (!mod) return
      const rowEl = target.closest<HTMLElement>('.blk[data-block-id]')
      const rowId = rowEl && body.contains(rowEl) ? rowEl.dataset.blockId ?? n.block.id : n.block.id
      e.preventDefault()
      e.stopPropagation()
      this.deps.openBlock(rowId, openActionOf(clickModsOf(e)))
    })
    // 起拖：只认本树节点；载荷与正文/卡片共用同一份 dnd 协议（嵌套身体里的拖拽不抢）
    card.addEventListener('dragstart', (e) => {
      if (this.deps.editingId() !== null) {
        e.preventDefault()
        return
      }
      const target = e.target instanceof Element ? e.target : null
      // 标签自身有拖拽载荷（挂标签/重排），不能被节点拖拽抢走
      if (target?.closest('.tag-chip')) return
      // 只让「节点自己体内的嵌套视图/编辑器」的拖拽归它；导图本身整张也住在
      // 外层块的身体里，裸 closest('.blk-view-body') 会把所有节点拖拽都当成别人家的
      if (inner(target ?? card, '.blk-view-body')) return
      if (inner(target ?? card, '.inline-editor')) {
        e.preventDefault()
        return
      }
      this.dragging = n.block.id
      setDragBlock(e.dataTransfer, n.block.id)
    })
    card.addEventListener('dragend', () => {
      if (this.dragging === n.block.id) this.dragging = ''
    })
    this.bindNodeDrop(card, n)
  }

  render(): void {
    const base = this.deps.root()
    this.clearDrops()
    this.disposeAllRows()
    // 只清画布：工具条与视口壳是常驻的，整清 root 会把它们一起摘掉（那正是宽屏按钮消失过的坑）
    this.canvasEl.replaceChildren()
    this.canvasEl.style.transform = ''
    this.nodeObs?.disconnect()
    if (this.relayoutRaf !== 0) cancelAnimationFrame(this.relayoutRaf)
    this.relayoutRaf = 0
    this.layout = null
    this.cards.clear()
    this.bodies.clear()
    this.meta.clear()
    this.dragging = ''
    if (!base) {
      this.focusId = null
      this.focusExitBtn.hidden = true
      return
    }

    // 聚焦：根换成被聚焦的节点（它必须还活着且仍在 base 的子树里，否则静默退回整张图）
    let top = base
    if (this.focusId !== null) {
      const fid = this.focusId
      if (fid === base.id || !hasDescendant({ roots: [base] }, base.id, fid)) this.focusId = null
      else top = this.deps.store.find(fid) ?? base
      if (!top || top.id !== fid) {
        this.focusId = null
        top = base
      }
    }
    this.focusExitBtn.hidden = this.focusId === null
    const direction = this.deps.view()?.mindmap?.direction ?? 'both'
    for (const button of this.tools.querySelectorAll<HTMLButtonElement>('[data-act^="dir-"]')) {
      button.setAttribute('aria-pressed', String(button.dataset.act === `dir-${direction}`))
    }

    // 走树只经 `walkForest`（`arch-check [22]`）：自己写一份递归＝多一份「哪些块算活着」
    // 先序 ⇒ 父一定排在子之前，下面按 id 挂孩子不需要两遍。
    // 配了视图/显式大纲的节点在这里当「叶子」：它的子树由它自己的行渲染器画，不再拆成节点。
    const flat: { block: Block; depth: number; parentId: string | undefined }[] = []
    walkForest(
      [top],
      (b, ctx) => {
        if (flat.length >= MINDMAP_CAP * 2) return false
        flat.push({ block: b, depth: ctx.path.length - 1, parentId: ctx.parent?.id })
      },
      { childless: (b) => b.id !== top.id && this.modeOf(b, false) !== 'nodes' },
    )
    const empty = flat.length <= 1 && this.focusId === null
    this.tools.hidden = empty
    if (empty) {
      this.viewAllBtn.hidden = true
      this.scale = 1
      this.lastW = -1
      this.viewport.removeAttribute('style')
      this.canvasEl.removeAttribute('style')
      const note = viewNote(t('ui.mindmap.empty'))
      // 抬头的新建一行已退场 ⇒ 空图必须留首个入口，不然这一屏只有一句话、没有动作
      if (!isQueryBlock(base)) {
        const add = document.createElement('button')
        add.type = 'button'
        add.className = 'vm-empty-add ui-empty-secondary'
        add.setAttribute('aria-label', t('ui.mindmap.addChildTip'))
        add.append(createIcon('plus', 'sm'), document.createTextNode(t('ui.mindmap.addChild')))
        add.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          this.addChildNode(base.id)
        })
        note.appendChild(add)
      }
      this.canvasEl.appendChild(note)
      return
    }

    const capped = flat.slice(0, MINDMAP_CAP)
    if (flat.length > MINDMAP_CAP) {
      const note = document.createElement('p')
      note.className = 'vm-note'
      note.textContent = t('ui.mindmap.tooBig', { n: String(flat.length), cap: String(MINDMAP_CAP) })
      this.canvasEl.appendChild(note)
    }

    const made = new Map<string, Node>()
    for (const f of capped) {
      made.set(f.block.id, {
        block: f.block,
        depth: f.depth,
        mode: 'nodes',
        dir: 1,
        parent: undefined,
        children: [],
        side: undefined,
        w: NODE_W,
        h: NODE_H_MIN,
        x: 0,
        y: 0,
      })
    }
    const rootNode = made.get(top.id)
    if (!rootNode) return
    rootNode.side = rootNode
    for (const f of capped) {
      const node = made.get(f.block.id)!
      const parent = f.parentId ? made.get(f.parentId) : undefined
      if (!parent) continue
      node.parent = parent
      parent.children.push(node)
      // 先序 ⇒ 父的 side 已经定好；根的一级孩子各自成一侧
      node.side = parent === rootNode ? node : parent.side
    }

    // 根的孩子分到两侧（`direction: 'both'`，默认），按叶子数平分成两半：
    // 单侧会长成一条很宽的链，两侧铺开才像一张导图。`'right'` 时全部向右。
    const order = [...made.values()] // 先序：父在子前
    const weight = new Map<Node, number>()
    for (let i = order.length - 1; i >= 0; i--) {
      const n = order[i]!
      weight.set(n, n.children.length ? n.children.reduce((s, c) => s + (weight.get(c) ?? 1), 0) : 1)
    }
    const rightSide = new Set<Node>()
    const leftSide = new Set<Node>()
    if (direction === 'right') {
      for (const c of rootNode.children) rightSide.add(c)
    } else {
      const total = rootNode.children.reduce((s, c) => s + (weight.get(c) ?? 1), 0)
      let acc = 0
      for (const c of rootNode.children) {
        if (acc * 2 < total) {
          rightSide.add(c)
          acc += weight.get(c) ?? 1
        } else {
          leftSide.add(c)
        }
      }
    }

    // canvas 常驻 DOM（构造时挂载），量高时已在文档里：detached 子树 `offsetHeight` 恒为 0，
    // 那样多行卡片会按单行高度排槽而互相重叠（实测 detached=0 / attached=71）。
    // 绝对定位 ＋ 定宽 ⇒ 量高不受彼此位置影响。
    const canvas = this.canvasEl
    for (const n of order) {
      const isRoot = n === rootNode
      const mode = this.modeOf(n.block, isRoot)
      n.mode = mode
      n.w = widthOf(mode)
      const card = document.createElement('div')
      card.className = 'vm-node'
      card.dataset.blockId = n.block.id
      card.dataset.depth = String(n.depth)
      card.dataset.mode = mode
      card.draggable = true
      card.dataset.dragFor = n.block.id
      // 层级只影响文字轻重：根与一层是正文色，二层起退成次级
      card.dataset.tier = String(Math.min(n.depth, 2))
      card.style.width = CSS.px(n.w).toString()

      const body = document.createElement('div')
      body.className = 'vm-node-body'
      const meta: NodeMeta = { mode, single: mode !== 'outline', suppressViewBody: isRoot, isRoot }
      const rows = this.buildRows(n.block, meta)
      body.appendChild(rows.el)
      card.appendChild(body)
      const acts = document.createElement('div')
      acts.className = 'vm-node-actions'
      const addBtn = this.addChildBtn(n.block)
      if (addBtn) acts.appendChild(addBtn)
      if (!isRoot) acts.appendChild(this.focusBtn(n.block.id))
      if (acts.childElementCount > 0) card.appendChild(acts)
      this.bindNodeEvents(card, body, n, meta)
      canvas.appendChild(card)
      this.rowDispose.set(n.block.id, rows.dispose)
      this.cards.set(n.block.id, card)
      this.bodies.set(n.block.id, body)
      this.meta.set(n.block.id, meta)
    }

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('class', 'vm-edges')
    const edges = new Map<Node, SVGPathElement>()
    for (const n of made.values()) {
      if (!n.parent) continue
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.setAttribute('class', 'vm-edge')
      svg.appendChild(path)
      edges.set(n, path)
    }
    canvas.insertBefore(svg, canvas.firstChild)
    this.layout = { nodes: order, rootNode, rightSide, leftSide, svg, edges, rightShift: 0, leftShift: 0 }
    this.nodeObs?.disconnect()
    if (this.nodeObs) {
      this.nodeObs.observe(this.scroller)
      for (const card of this.cards.values()) this.nodeObs.observe(card)
    }
    this.applyLayout(true)
  }

  /** 卡片尺寸后变时（展开身体／进代码编辑／异步视图）排一次重排；一帧合并，不碰 DOM 结构 */
  private scheduleRelayout(): void {
    if (this.relayoutRaf !== 0) return
    this.relayoutRaf = requestAnimationFrame(() => {
      this.relayoutRaf = 0
      if (!this.layout || !this.root.isConnected) return
      this.applyLayout(false)
    })
  }

  /**
   * 布局重算：读当前卡片高度 → 两侧列宽/纵槽/父居中 → 更新节点坐标、边、画布与视口尺寸。
   * `fresh` ＝ 首铺（宽度变了要重新把横滚对到根）；后变高度只更新纵轴，不动用户横滚。
   */
  private applyLayout(fresh: boolean): void {
    const layout = this.layout
    if (!layout) return
    const { nodes: order, rootNode, rightSide, leftSide, svg, edges } = layout
    for (const n of order) {
      const card = this.cards.get(n.block.id)
      if (card) n.h = Math.max(NODE_H_MIN, card.offsetHeight)
    }
    rootNode.x = 0
    rootNode.y = 0
    const layoutSide = (side: Set<Node>, dir: 1 | -1, prevShift: number): number => {
      const nodes = order.filter((n) => n.side !== undefined && side.has(n.side))
      if (!nodes.length) return prevShift
      // 列宽＝该列最宽的节点；右侧按列左缘对齐，左侧按列右缘对齐（朝父的那条边贴齐）
      const colW: number[] = []
      for (const n of nodes) colW[n.depth] = Math.max(colW[n.depth] ?? 0, n.w)
      if (dir === 1) {
        const xAt: number[] = []
        let curRight = rootNode.x + rootNode.w
        for (let d = 1; d < colW.length; d++) {
          xAt[d] = curRight + COL_GAP
          curRight = xAt[d]! + (colW[d] ?? 0)
        }
        for (const n of nodes) {
          n.dir = 1
          n.x = xAt[n.depth] ?? 0
        }
      } else {
        const rightEdge: number[] = []
        let curLeft = rootNode.x
        for (let d = 1; d < colW.length; d++) {
          const re = curLeft - COL_GAP
          rightEdge[d] = re
          curLeft = re - (colW[d] ?? 0)
        }
        for (const n of nodes) {
          n.dir = -1
          n.x = (rightEdge[n.depth] ?? 0) - n.w
        }
      }
      // 父卡可能高于整组孩子。先逆序量子树，再按先序分槽，兄弟分支才不会互相覆盖。
      const heights = new Map<Node, number>()
      const groupHeight = (group: Node[]): number =>
        group.reduce((sum, n) => sum + heights.get(n)! + ROW_GAP, 0) - ROW_GAP
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i]!
        heights.set(n, Math.max(n.h, groupHeight(n.children)))
      }
      const place = (group: Node[], top: number): void => {
        for (const n of group) {
          const height = heights.get(n)!
          n.y = top + height / 2
          top += height + ROW_GAP
        }
      }
      const branches = [...side]
      const shift = fresh || !this.deps.editingId() ? -groupHeight(branches) / 2 : prevShift
      place(branches, shift)
      for (const n of nodes) {
        if (n.children.length) place(n.children, n.y - groupHeight(n.children) / 2)
      }
      return shift
    }
    layout.rightShift = layoutSide(rightSide, 1, layout.rightShift)
    layout.leftShift = layoutSide(leftSide, -1, layout.leftShift)

    // 画布尺寸＝全部节点的包围盒 ＋ 内边距；两边的负坐标统一平移进正区间
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const n of order) {
      minX = Math.min(minX, n.x)
      maxX = Math.max(maxX, n.x + n.w)
      minY = Math.min(minY, n.y - n.h / 2)
      maxY = Math.max(maxY, n.y + n.h / 2)
    }
    const width = maxX - minX + PAD * 2
    const height = maxY - minY + PAD * 2
    const dx = PAD - minX
    const dy = PAD - minY

    svg.setAttribute('width', String(width))
    svg.setAttribute('height', String(height))
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    for (const n of order) {
      const path = edges.get(n)
      const parent = n.parent
      if (!path || !parent) continue
      const x1 = parent.x + (n.dir === 1 ? parent.w : 0) + dx
      const y1 = parent.y + dy
      const x2 = n.x + (n.dir === 1 ? 0 : n.w) + dx
      const y2 = n.y + dy
      // 直角折线：水平出一段 → 竖直走到孩子的 y → 水平入。端点仍贴在卡片边缘，
      // 与节点同一 px 坐标系（T355 的 getScreenCTM 端点断言照旧成立）。
      const mid = (x1 + x2) / 2
      path.setAttribute('d', `M ${x1} ${y1} H ${mid} V ${y2} H ${x2}`)
    }

    for (const n of order) {
      const card = this.cards.get(n.block.id)
      if (!card) continue
      card.dataset.dir = n.dir === 1 ? 'right' : 'left'
      card.style.left = CSS.px(n.x + dx).toString()
      card.style.top = CSS.px(n.y - n.h / 2 + dy).toString()
    }
    this.canvasEl.style.width = CSS.px(width).toString()
    this.canvasEl.style.height = CSS.px(height).toString()
    // 自然尺寸供 fit/缩放用；重铺后把当前 scale 重新落到 DOM（视口壳＋画布）
    this.naturalW = width
    this.naturalH = height
    this.applyScale()
    // 首铺时行高、父面板宽度可能还未定，等首轮实测后再记宽度。之后重排保留手动平移。
    if (width !== this.lastW) {
      if (!fresh || !this.nodeObs) this.lastW = width
      this.centerRoot()
    }
  }
}
