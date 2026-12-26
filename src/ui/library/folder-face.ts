/**
 * 资料库的卡片：卡片/列表两种排布、文件夹的开合弹簧、指针拖动（换位与放进去）。
 * 「我的资料库」那一页是它，带下级的文档正文旁边那一片也是它（`embedded`）。
 *
 * 只写各张卡自己的 transform 与路径，数据一律经 `deps`；`sync()` 按 id 对账，没变的卡不重建。
 */
import { openActionOf } from '../../core/index.ts'
import { FrameClock, ROW_SPRING, stepOffset, stepUnit, type SpringParams, type SpringState } from '../../core/infra/spring.ts'
import { Follower } from '../../view/follow.ts'
import { t } from '../../core/infra/msg.ts'
import { backPath, CARD_H, CARD_W, folderLift, frontPath, paperPose, PAPER_H, PAPER_W, pulled, type FolderPhase } from '../../core/library-proto/folder-pose.ts'
import { DIP_KICK, LIB_SPRINGS, REDUCED_MOTION_QUERY } from '../../core/library-proto/motion.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import type { FolderFaceDeps, LibraryFolderVM, LibraryItemVM } from './types.ts'

const DRAG_THRESHOLD = 5
const EDGE = 48
const EDGE_SPEED = 620
const PAPERS = 3

/* ------------------------------------------------------------------ 落点（纯函数） */

export interface SlotRect {
  left: number
  top: number
  width: number
  height: number
}

export interface DragTarget {
  /** 被拖项此刻占的序号 */
  k: number
  /** 要放进的文件夹序号（原始顺序里的）；不放进 ⇒ -1 */
  into: number
}

export interface DragTargetInput {
  /** 起拖时量下的静止位：动画中途的位置不参与命中，落点才不会来回跳 */
  slots: readonly SlotRect[]
  folders: readonly boolean[]
  source: number
  k: number
  x: number
  y: number
  list: boolean
  /** false ⇒ 别的卡不让位（减弱动效），按原始排布命中 */
  shifting: boolean
}

/** 原始顺序里，被拖项挪到 `k` 之后每个序号上坐着谁 */
export function arrange(length: number, source: number, k: number): number[] {
  const order = Array.from({ length }, (_, i) => i).filter((i) => i !== source)
  order.splice(k, 0, source)
  return order
}

export function dragTarget(input: DragTargetInput): DragTarget {
  const { slots, folders, source, k, x, y, list, shifting } = input
  const n = slots.findIndex((s) => x >= s.left && x < s.left + s.width && y >= s.top && y < s.top + s.height)
  if (n < 0) {
    const last = slots[slots.length - 1]
    // 末行右侧与整个网格下方都算「放到末尾」；缝隙里维持原落点
    const past = last !== undefined && (y >= last.top + last.height || (y >= last.top && x >= last.left + last.width))
    return { k: past ? slots.length - 1 : k, into: -1 }
  }
  const order = shifting ? arrange(slots.length, source, k) : slots.map((_, i) => i)
  const at = order[n]!
  if (at === source) return { k: shifting ? k : source, into: -1 }
  if (!folders[at]) return { k: n, into: -1 }
  const s = slots[n]!
  const fx = (x - s.left) / s.width
  const fy = (y - s.top) / s.height
  const inside = list ? fy >= 0.25 && fy <= 0.75 : fx >= 0.2 && fx <= 0.8 && fy >= 0.12 && fy <= 0.88
  if (inside) return { k, into: at }
  const before = (list ? fy : fx) < 0.5
  const rest = order.filter((i) => i !== source)
  return { k: rest.indexOf(at) + (before ? 0 : 1), into: -1 }
}

/* ------------------------------------------------------------------ 弹簧循环 */

interface Spring {
  s: SpringState
  target: number
  step: (s: SpringState, target: number, dt: number) => SpringState
  apply: (x: number) => void
  done: (() => void) | null
}

const unitStep = (p: SpringParams): Spring['step'] => (s, target, dt) => stepUnit(s, target, dt, p)
const pixelStep = (p: SpringParams): Spring['step'] => (s, target, dt) => stepOffset(s, target, dt, p)

class Motion {
  private readonly springs = new Map<string, Spring>()
  private readonly live = new Set<Spring>()
  private raf = 0
  private readonly clock = new FrameClock()
  private inFrame = false
  private readonly paints = new Map<object, () => void>()
  /** 拖动期间每帧要做的事（贴边自动滚）；返回 false 就不再续帧 */
  frameHook: ((dt: number) => boolean) | null = null

  constructor(private readonly reduced: () => boolean) {}

  value(key: string): number {
    return this.springs.get(key)?.s.x ?? 0
  }

  /** 当场定到某个值 */
  set(key: string, x: number, step: Spring['step'], apply: (x: number) => void): void {
    this.drop(key)
    this.springs.set(key, { s: { x, v: 0 }, target: x, step, apply, done: null })
    apply(x)
  }

  to(
    key: string,
    target: number,
    step: Spring['step'],
    apply: (x: number) => void,
    opts: { kick?: number; done?: () => void } = {},
  ): void {
    let sp = this.springs.get(key)
    if (!sp) {
      sp = { s: { x: 0, v: 0 }, target: 0, step, apply, done: null }
      this.springs.set(key, sp)
    }
    sp.target = target
    sp.step = step
    sp.apply = apply
    sp.done = opts.done ?? null
    if (this.reduced()) {
      this.live.delete(sp)
      sp.s = { x: target, v: 0 }
      apply(target)
      this.finish(sp)
      return
    }
    if (opts.kick !== undefined) sp.s = { x: sp.s.x, v: sp.s.v + opts.kick }
    if (sp.s.x === target && sp.s.v === 0) {
      this.live.delete(sp)
      this.finish(sp)
      return
    }
    this.live.add(sp)
    this.run()
  }

  drop(key: string): void {
    const sp = this.springs.get(key)
    if (sp) this.live.delete(sp)
    this.springs.delete(key)
  }

  clear(): void {
    if (this.raf !== 0) cancelAnimationFrame(this.raf)
    this.raf = 0
    this.live.clear()
    this.springs.clear()
    this.paints.clear()
    this.frameHook = null
  }

  /** 同一卡片多个弹簧共写一帧姿态，只在帧末画一次 SVG/纸叠。 */
  paint(key: object, apply: () => void): void {
    if (this.inFrame) this.paints.set(key, apply)
    else apply()
  }

  run(): void {
    if (this.raf !== 0 || this.inFrame) return
    this.clock.start()
    this.raf = requestAnimationFrame(this.frame)
  }

  private finish(sp: Spring): void {
    const done = sp.done
    sp.done = null
    done?.()
  }

  private readonly frame = (now: number): void => {
    this.raf = 0
    const dt = this.clock.tick(now)
    this.inFrame = true
    for (const sp of [...this.live]) {
      if (!this.live.has(sp)) continue
      sp.s = sp.step(sp.s, sp.target, dt)
      const settled = sp.s.v === 0 && sp.s.x === sp.target
      if (settled) this.live.delete(sp)
      sp.apply(sp.s.x)
      if (settled) this.finish(sp)
    }
    const more = this.frameHook?.(dt) ?? false
    this.inFrame = false
    for (const paint of this.paints.values()) paint()
    this.paints.clear()
    if ((this.live.size > 0 || more) && this.raf === 0) this.raf = requestAnimationFrame(this.frame)
  }
}

/* ------------------------------------------------------------------ DOM 小件 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function icon(name: string, fallback: IconName): HTMLSpanElement {
  const host = el('span', 'libf-ic')
  renderIcon(host, name, fallback)
  return host
}

function iconButton(name: string, fallback: IconName, label: string, run: () => void): HTMLButtonElement {
  const b = el('button', 'libf-btn')
  b.type = 'button'
  b.setAttribute('aria-label', label)
  b.dataset.tip = label
  b.appendChild(icon(name, fallback))
  b.addEventListener('click', run)
  return b
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const DEFS_ID = 'libf-defs'

function svg(cls: string, paths: readonly string[]): SVGSVGElement {
  const el = document.createElementNS(SVG_NS, 'svg')
  el.setAttribute('viewBox', `0 0 ${CARD_W} ${CARD_H}`)
  el.setAttribute('class', cls)
  el.setAttribute('aria-hidden', 'true')
  for (const name of paths) {
    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('class', name)
    el.appendChild(path)
  }
  return el
}

/** 玻璃与背板的渐变：全页面一份，样式表按固定 id 引用 */
function ensureDefs(): void {
  if (document.getElementById(DEFS_ID)) return
  const el = document.createElementNS(SVG_NS, 'svg')
  el.id = DEFS_ID
  el.setAttribute('class', 'libf-defs')
  el.setAttribute('aria-hidden', 'true')
  for (const [id, stops] of [['libf-fill-back', ['0', '1']], ['libf-fill-glass', ['0', '.42']], ['libf-fill-tint', ['0', '1']]] as const) {
    const fill = document.createElementNS(SVG_NS, 'linearGradient')
    fill.id = id
    for (const [k, v] of [['x2', '0'], ['y2', '1']] as const) fill.setAttribute(k, v)
    stops.forEach((at, i) => {
      const stop = document.createElementNS(SVG_NS, 'stop')
      stop.setAttribute('offset', at)
      stop.setAttribute('class', `${id}-${i}`)
      fill.appendChild(stop)
    })
    el.appendChild(fill)
  }
  document.body.appendChild(el)
}

const titleOf = (title: string): string => (title.trim() !== '' ? title : t('ui.lib.untitledDoc'))

function paperBody(title: string, excerpt: string): [HTMLElement, HTMLElement] {
  const body = el('p', 'libf-excerpt', excerpt.trim() === '' ? t('ui.lib.blank') : excerpt)
  if (excerpt.trim() === '') body.dataset.blank = '1'
  return [el('b', 'libf-title', titleOf(title)), body]
}

/* ------------------------------------------------------------------ 卡 */

interface Card {
  uid: number
  el: HTMLDivElement
  vm: LibraryItemVM
  sig: string
  hover: boolean
  focus: boolean
  x: number
  y: number
  /** 从手上的小纸长回一张卡：1 ＝ 原大 */
  scaleX: number
  scaleY: number
  phase: { open: number; mouth: number; dip: number; papers: [number, number, number] }
  /** 正在滑进这只文件夹的那张纸；在场时内容先不换，落定后再画新纸 */
  incoming: { el: HTMLElement; from: { x: number; y: number; sx: number; sy: number }; at: number } | null
}

interface Drag {
  pointerId: number
  card: Card
  startX: number
  startY: number
  x: number
  y: number
  /** 按着 ⌥：原处也留着 */
  copy: boolean
  lifted: null | {
    cards: Card[]
    slots: SlotRect[]
    source: number
    k: number
    into: number
    fly: HTMLElement
    size: { w: number; h: number }
    /** 按住的是卡上的哪一点（0–1）：拿在手上仍是那一点 */
    grab: { x: number; y: number }
    /** 飞纸零位时的视口坐标：祖先带 transform 时 fixed 的原点不在视口左上 */
    originX: number
    originY: number
    mark: HTMLElement | null
    scroller: HTMLElement | null
  }
}

export class FolderFace {
  readonly root: HTMLElement
  private readonly name = el('span', 'libf-heading')
  private readonly tools = el('div', 'libf-tools')
  private readonly input = el('input', 'libf-search')
  private readonly searchBtn: HTMLButtonElement
  private readonly viewBtn: HTMLButtonElement
  private readonly grid = el('div', 'libf-grid')
  private readonly empty = el('div', 'libf-empty')
  private readonly note = el('p', 'libf-note')
  private readonly cards = new Map<string, Card>()
  private readonly motion = new Motion(() => matchMedia(REDUCED_MOTION_QUERY).matches)
  private viewSig = ''
  private query = ''
  private drag: Drag | null = null
  /** 手上那张纸此刻的左上角（视口坐标） */
  private held = { x: 0, y: 0 }
  private readonly hand = new Follower((x, y) => {
    this.held = { x, y }
    if (this.drag) this.paintFly(this.drag)
  })
  private unswallow: (() => void) | null = null
  private serial = 0

  constructor(
    private readonly deps: FolderFaceDeps,
    private readonly folderId: string,
    private readonly embedded = false,
  ) {
    this.root = el('div', 'libf')
    if (embedded) {
      this.root.dataset.embedded = '1'
      // 住在编辑器里：卡片不是正文，光标、选区与编辑器的指针处理都不该进来
      this.root.contentEditable = 'false'
      for (const type of ['pointerdown', 'mousedown', 'click', 'keydown', 'dragover', 'contextmenu'] as const) this.root.addEventListener(type, (e) => e.stopPropagation())
    }
    const head = el('header', 'libf-head')
    this.input.type = 'text'
    this.input.hidden = true
    this.input.placeholder = t('ui.lib.search')
    this.input.setAttribute('aria-label', t('ui.lib.search'))
    this.input.addEventListener('input', (e) => {
      if (!(e as InputEvent).isComposing) this.search(this.input.value)
    })
    this.input.addEventListener('compositionend', () => this.search(this.input.value))
    this.input.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return
      e.preventDefault()
      e.stopPropagation()
      this.closeSearch()
      this.searchBtn.focus()
    })
    this.searchBtn = iconButton('lucide:search', 'search', t('ui.lib.search'), () => {
      if (!this.input.hidden) return this.closeSearch()
      this.input.hidden = false
      this.searchBtn.setAttribute('aria-pressed', 'true')
      this.input.focus()
    })
    this.searchBtn.setAttribute('aria-pressed', 'false')
    this.viewBtn = iconButton('lucide:list', 'list', t('ui.lib.viewList'), () => {
      this.deps.setViewMode(this.deps.viewMode() === 'card' ? 'list' : 'card')
      this.sync()
    })
    const newDoc = iconButton('lucide:plus', 'plus', t('ui.lib.newDoc'), () => this.deps.newDoc(this.folderId))
    newDoc.dataset.act = 'new-doc'
    this.viewBtn.dataset.act = 'view'
    this.searchBtn.dataset.act = 'search'
    this.tools.append(this.input, newDoc, this.viewBtn, this.searchBtn)
    head.append(this.name, this.tools)

    const make = el('button', 'libf-cta', t('ui.lib.newDoc'))
    make.type = 'button'
    make.addEventListener('click', () => this.deps.newDoc(this.folderId))
    this.empty.append(el('strong', 'libf-empty-title', t('ui.lib.emptyTitle')), el('span', 'libf-empty-hint', t('ui.lib.emptyHint')), make)
    this.empty.hidden = true
    this.note.hidden = true

    this.grid.addEventListener('keydown', this.onKey)
    this.root.append(head, this.grid, this.empty, this.note)
  }

  mount(host: HTMLElement, before: Node | null = null): void {
    ensureDefs()
    host.insertBefore(this.root, before)
    this.sync()
  }

  sync(): void {
    const vm = this.deps.read(this.folderId)
    this.tools.hidden = vm === null
    if (!vm) {
      this.endDrag(false, false)
      for (const card of [...this.cards.values()]) this.remove(card)
      this.empty.hidden = true
      this.grid.hidden = true
      this.note.hidden = false
      this.note.textContent = t('ui.lib.gone')
      return
    }
    const lifted = this.drag?.lifted
    if (lifted && (vm.items.length !== lifted.cards.length || vm.items.some((item, i) => lifted.cards[i]!.vm.id !== item.id))) {
      this.endDrag(false)
    } else if (!lifted && this.drag && !vm.items.some((item) => item.id === this.drag!.card.vm.id)) {
      this.endDrag(false)
    }
    this.name.textContent = this.embedded ? t('ui.lib.below') : vm.title
    this.syncItems(vm)
  }

  dispose(): void {
    this.endDrag(false, false)
    this.unswallow?.()
    this.motion.clear()
    for (const card of [...this.cards.values()]) this.remove(card)
    this.root.remove()
  }

  /* ---------------------------------------------------------------- 渲染 */

  private syncItems(vm: LibraryFolderVM): void {
    const mode = this.deps.viewMode()
    if (mode !== this.viewSig) {
      this.viewSig = mode
      this.endDrag(false)
      // 两种排布的 DOM 不同形：整批换
      for (const card of [...this.cards.values()]) this.remove(card)
      this.grid.dataset.mode = mode
      const label = t(mode === 'card' ? 'ui.lib.viewList' : 'ui.lib.viewCard')
      this.viewBtn.setAttribute('aria-label', label)
      this.viewBtn.dataset.tip = label
      this.viewBtn.replaceChildren(mode === 'card' ? icon('lucide:list', 'list') : icon('lucide:layout-grid', 'layout-grid'))
    }

    const focused = [...this.cards.values()].find((c) => c.el === document.activeElement)
    const focusedAt = focused ? [...this.grid.children].indexOf(focused.el) : -1
    const alive = new Set(vm.items.map((i) => i.id))
    for (const card of [...this.cards.values()]) if (!alive.has(card.vm.id)) this.remove(card)

    let cursor: ChildNode | null = this.grid.firstChild
    for (const item of vm.items) {
      let card = this.cards.get(item.id)
      if (card && card.vm.kind !== item.kind) {
        if (cursor === card.el) cursor = card.el.nextSibling
        this.remove(card)
        card = undefined
      }
      card ??= this.create(item)
      card.vm = item
      this.fill(card)
      if (card.el === cursor) cursor = cursor.nextSibling
      else this.grid.insertBefore(card.el, cursor)
    }

    // 挪节点会丢焦点；焦点那张没了就交给原位置上的下一张
    if (focused && document.activeElement !== focused.el) {
      const next = this.cards.get(focused.vm.id)?.el ?? (this.grid.children[Math.min(focusedAt, this.grid.children.length - 1)] as HTMLElement | undefined)
      next?.focus({ preventScroll: true })
    }
    this.filter()
  }

  private create(item: LibraryItemVM): Card {
    const node = el('div', 'libf-item')
    node.tabIndex = 0
    node.setAttribute('role', 'group')
    node.dataset.id = item.id
    node.dataset.kind = item.kind
    const card: Card = {
      uid: ++this.serial, el: node, vm: item, sig: '', hover: false, focus: false, x: 0, y: 0, scaleX: 1, scaleY: 1,
      phase: { open: 0, mouth: 0, dip: 0, papers: [0, 0, 0] }, incoming: null,
    }
    this.cards.set(item.id, card)

    const more = el('button', 'libf-more')
    more.type = 'button'
    more.tabIndex = -1
    more.setAttribute('aria-label', t('ui.lib.more'))
    more.appendChild(icon('lucide:ellipsis', 'ellipsis'))
    more.addEventListener('click', (e) => {
      e.stopPropagation()
      this.deps.menu(card.vm.id, more.getBoundingClientRect(), more)
    })

    if (this.viewSig === 'list') {
      node.append(
        item.kind === 'folder' ? icon('lucide:folder', 'file-text') : icon('lucide:file-text', 'file-text'),
        el('span', 'libf-name ui-ellipsis'),
        el('span', 'libf-meta ui-ellipsis'),
        el('time', 'libf-date ui-ellipsis'),
        more,
      )
    } else {
      const face = el('div', item.kind === 'folder' ? 'libf-face libf-folder' : 'libf-face libf-paper')
      if (item.kind === 'folder') {
        const add = el('button', 'libf-more')
        add.type = 'button'
        add.tabIndex = -1
        add.dataset.act = 'add'
        add.setAttribute('aria-label', t('ui.lib.newDocIn'))
        add.dataset.tip = t('ui.lib.newDocIn')
        add.appendChild(icon('lucide:plus', 'plus'))
        add.addEventListener('click', (e) => {
          e.stopPropagation()
          this.deps.newDoc(card.vm.id)
        })
        const text = el('div', 'libf-label-text')
        text.append(el('strong', 'libf-name ui-ellipsis'), el('small', 'libf-meta'))
        const label = el('div', 'libf-label')
        label.append(text, add, more)
        face.append(
          svg('libf-back', ['libf-back-fill']),
          el('div', 'libf-sheets'),
          el('div', 'libf-shade'),
          svg('libf-front', ['libf-glass', 'libf-tint', 'libf-hair', 'libf-lit']),
          label,
        )
        node.append(face)
      } else node.append(face, more)
    }

    node.addEventListener('click', (e) => this.deps.open(card.vm.id, openActionOf(e)))
    node.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      const keyboard = e.button !== 2
      this.deps.menu(card.vm.id, keyboard ? node.getBoundingClientRect() : new DOMRect(e.clientX, e.clientY, 0, 0), node)
    })
    node.addEventListener('pointerdown', (e) => this.press(e, card))
    node.addEventListener('pointerenter', () => {
      card.hover = true
      this.aimFolder(card)
    })
    node.addEventListener('pointerleave', () => {
      card.hover = false
      this.aimFolder(card)
    })
    this.paintFolder(card)
    node.addEventListener('focus', () => {
      card.focus = node.matches(':focus-visible')
      this.aimFolder(card)
    })
    node.addEventListener('blur', () => {
      card.focus = false
      this.aimFolder(card)
    })
    return card
  }

  private fill(card: Card): void {
    if (card.incoming) return
    const item = card.vm
    const folder = item.kind === 'folder'
    const sig = JSON.stringify([item.title, item.excerpt, item.updatedAt, item.count, item.papers, item.due, item.cards])
    if (sig === card.sig) return
    card.sig = sig
    const name = titleOf(item.title)
    const count = t('ui.lib.count', { n: item.count })
    card.el.setAttribute('aria-label', folder ? `${name} · ${count}` : name)
    const set = (selector: string, text: string): void => {
      const node = card.el.querySelector(selector)
      if (node) node.textContent = text
    }
    let due = card.el.querySelector<HTMLButtonElement>(':scope > .libf-due')
    if (item.cards > 0) {
      if (!due) {
        due = el('button', 'libf-due')
        due.type = 'button'
        due.addEventListener('click', (e) => {
          e.stopPropagation()
          this.deps.review(card.vm.id)
        })
        const more = this.viewSig === 'list' ? card.el.querySelector(':scope > .libf-more') : null
        card.el.insertBefore(due, more)
      }
      const tip = t('ui.card.libraryDot', { total: item.cards, due: item.due })
      due.dataset.tip = tip
      due.setAttribute('aria-label', tip)
    } else due?.remove()
    if (this.viewSig === 'list') {
      set('.libf-name', name)
      set('.libf-meta', folder ? count : item.excerpt.replace(/\s+/g, ' '))
      set('.libf-date', new Date(item.updatedAt).toLocaleDateString())
      return
    }
    const face = card.el.querySelector('.libf-face')!
    if (!folder) {
      face.replaceChildren(...paperBody(item.title, item.excerpt))
      return
    }
    set('.libf-name', name)
    set('.libf-meta', count)
    // 倒着放：第一篇叠在最上面
    const sheets = item.papers.slice(0, PAPERS).map((paper, i) => {
      const sheet = el('div', 'libf-sheet')
      sheet.dataset.s = String(i)
      sheet.append(...paperBody(paper.title, paper.excerpt))
      return sheet
    })
    card.el.querySelector('.libf-sheets')!.replaceChildren(...sheets.reverse())
    this.paintFolder(card)
  }

  private remove(card: Card): void {
    for (const channel of ['x', 'y', 'grow', 'open', 'mouth', 'dip', 'land', 'p0', 'p1', 'p2']) this.motion.drop(`${card.uid}:${channel}`)
    card.incoming?.el.remove()
    card.el.remove()
    this.cards.delete(card.vm.id)
  }

  private search(value: string): void {
    this.query = value.trim().toLowerCase()
    this.filter()
  }

  private closeSearch(): void {
    this.input.value = ''
    this.input.hidden = true
    this.searchBtn.setAttribute('aria-pressed', 'false')
    this.search('')
  }

  private filter(): void {
    let shown = 0
    for (const card of this.cards.values()) {
      const item = card.vm
      const hit = this.query === '' || `${titleOf(item.title)}\n${item.excerpt}`.toLowerCase().includes(this.query)
      card.el.hidden = !hit
      if (hit) shown++
    }
    this.grid.hidden = shown === 0
    this.empty.hidden = this.cards.size > 0
    this.note.hidden = !(this.cards.size > 0 && shown === 0)
    if (!this.note.hidden) this.note.textContent = t('ui.lib.searchEmpty', { q: this.input.value.trim() })
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    const node = e.target as HTMLElement
    if (!node.classList.contains('libf-item') || e.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      this.deps.open(node.dataset.id!, openActionOf(e))
      return
    }
    if (!e.key.startsWith('Arrow') || e.altKey || e.metaKey || e.ctrlKey) return
    const items = [...this.grid.querySelectorAll<HTMLElement>(':scope > .libf-item:not([hidden])')]
    const i = items.indexOf(node)
    const list = this.viewSig === 'list'
    let next: HTMLElement | undefined
    if (e.key === 'ArrowLeft' || (list && e.key === 'ArrowUp')) next = items[i - 1]
    else if (e.key === 'ArrowRight' || (list && e.key === 'ArrowDown')) next = items[i + 1]
    else {
      const down = e.key === 'ArrowDown'
      const rows = down ? items.slice(i + 1) : items.slice(0, i).reverse()
      const row = rows.find((o) => o.offsetTop !== node.offsetTop)?.offsetTop
      next = rows
        .filter((o) => o.offsetTop === row)
        .sort((a, b) => Math.abs(a.offsetLeft - node.offsetLeft) - Math.abs(b.offsetLeft - node.offsetLeft))[0]
    }
    e.preventDefault()
    next?.focus()
  }

  /* ---------------------------------------------------------------- 弹簧落到元素上 */

  /** 文件夹卡的一帧：背板、三张纸、前板都从同一组进度算出来 */
  private paintFolder(card: Card): void {
    const face = card.el.querySelector<HTMLElement>('.libf-folder')
    if (!face) return
    const p: FolderPhase = card.phase
    const lift = folderLift(p)
    const front = frontPath(p)
    const d = (cls: string, path: string): void => face.querySelector(cls)!.setAttribute('d', path)
    d('.libf-back-fill', backPath(lift))
    for (const cls of ['.libf-glass', '.libf-tint', '.libf-hair']) d(cls, front.face)
    d('.libf-lit', front.edge)
    for (const sheet of face.querySelectorAll<HTMLElement>('.libf-sheets > .libf-sheet')) {
      const at = paperPose(Number(sheet.dataset.s) as 0 | 1 | 2, p)
      sheet.style.transform = `translate(${unit(at.dx)}, ${unit(at.top)}) rotate(${at.deg.toFixed(3)}deg)`
    }
    if (card.incoming) this.paintIncoming(card)
    const label = face.querySelector<HTMLElement>('.libf-label')!
    label.style.transform = `translateY(${unit(lift)})`
    // 两颗按钮跟着悬停浮出来，手上拿着东西时不冒
    const reveal = Math.min(1, Math.max(0, p.open - p.mouth))
    for (const b of label.querySelectorAll<HTMLElement>('.libf-more')) {
      b.style.opacity = reveal.toFixed(3)
      b.style.transform = `scale(${(0.7 + 0.3 * reveal).toFixed(3)})`
    }
    const shade = face.querySelector<HTMLElement>('.libf-shade')!
    shade.style.transform = `translateY(${unit(lift)})`
    shade.style.opacity = (0.6 + 0.4 * Math.min(1, Math.max(0, p.open))).toFixed(3)
  }

  private aimFolder(card: Card): void {
    if (card.vm.kind !== 'folder' || this.viewSig !== 'card') return
    const lifted = this.drag?.lifted
    const drop = card.incoming !== null || (lifted !== undefined && lifted !== null && lifted.cards[lifted.into] === card)
    const open = drop || (!lifted && (card.hover || card.focus)) ? 1 : 0
    const mouth = drop ? 1 : 0
    const go = (key: string, target: number, spring: SpringParams, write: (v: number) => void): void =>
      this.motion.to(`${card.uid}:${key}`, target, unitStep(spring), (v) => {
        write(v)
        this.motion.paint(card, () => this.paintFolder(card))
      })
    go('open', open, LIB_SPRINGS.open, (v) => (card.phase.open = v))
    go('mouth', mouth, LIB_SPRINGS.mouth, (v) => (card.phase.mouth = v))
    LIB_SPRINGS.papers.forEach((spring, i) => go(`p${i}`, open + 0.35 * mouth, spring, (v) => (card.phase.papers[i] = v)))
  }

  /** 推前板一把，自己弹回来 */
  private dip(card: Card, kick: number): void {
    if (card.vm.kind !== 'folder' || this.viewSig !== 'card') return
    this.motion.to(`${card.uid}:dip`, 0, unitStep(LIB_SPRINGS.dip), (v) => {
      card.phase.dip = v
      this.motion.paint(card, () => this.paintFolder(card))
    }, { kick })
  }

  private paintOffset(card: Card): void {
    const move = card.x === 0 && card.y === 0 ? '' : `translate(${CSS.px(card.x).toString()}, ${CSS.px(card.y).toString()})`
    card.el.style.transform = card.scaleX === 1 && card.scaleY === 1 ? move : `${move} scale(${card.scaleX.toFixed(4)}, ${card.scaleY.toFixed(4)})`
    if (card.el.getAttribute('style') === '') card.el.removeAttribute('style')
  }

  private offsetApply(card: Card, axis: 'x' | 'y'): (v: number) => void {
    return (v) => {
      card[axis] = v
      this.paintOffset(card)
    }
  }

  private aimOffset(card: Card, x: number, y: number): void {
    this.motion.to(`${card.uid}:x`, x, pixelStep(ROW_SPRING), this.offsetApply(card, 'x'))
    this.motion.to(`${card.uid}:y`, y, pixelStep(ROW_SPRING), this.offsetApply(card, 'y'))
  }

  /** 从偏移处滑回布局位 */
  private glide(card: Card, x: number, y: number): void {
    this.motion.set(`${card.uid}:x`, x, pixelStep(ROW_SPRING), this.offsetApply(card, 'x'))
    this.motion.set(`${card.uid}:y`, y, pixelStep(ROW_SPRING), this.offsetApply(card, 'y'))
    this.aimOffset(card, 0, 0)
  }

  /** 手上那张小纸长回一张卡：从它停着的地方、那么大，滑回原位 */
  private grow(card: Card, from: DOMRect): void {
    this.settleNow(card)
    const home = card.el.getBoundingClientRect()
    if (home.width === 0 || home.height === 0) return
    const { left, top, width, height } = from
    const x = left - home.left, y = top - home.top, sx = width / home.width, sy = height / home.height
    const apply = (v: number): void => {
      card.x = x * (1 - v)
      card.y = y * (1 - v)
      card.scaleX = sx + (1 - sx) * v
      card.scaleY = sy + (1 - sy) * v
      this.paintOffset(card)
    }
    // 位置与宽高共用一个进度：首帧恰好是手中纸片的矩形。
    this.motion.set(`${card.uid}:grow`, 0, unitStep(ROW_SPRING), apply)
    this.motion.to(`${card.uid}:grow`, 1, unitStep(ROW_SPRING), apply)
  }

  private settleNow(card: Card): void {
    this.motion.drop(`${card.uid}:grow`)
    card.scaleX = card.scaleY = 1
    this.motion.drop(`${card.uid}:x`)
    this.motion.drop(`${card.uid}:y`)
    card.x = 0
    card.y = 0
    this.paintOffset(card)
  }

  /* ---------------------------------------------------------------- 拖动 */

  private press(e: PointerEvent, card: Card): void {
    if (e.button !== 0 || !e.isPrimary || this.drag || this.query !== '' || !this.input.hidden) return
    if ((e.target as Element).closest('.libf-more, .libf-due')) return
    this.drag = { pointerId: e.pointerId, card, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, copy: e.altKey, lifted: null }
    this.dip(card, DIP_KICK.press)
    window.addEventListener('pointermove', this.onMove)
    window.addEventListener('pointerup', this.onUp)
    window.addEventListener('pointercancel', this.onCancel)
    window.addEventListener('keydown', this.onDragKey, true)
    window.addEventListener('blur', this.onBlur)
  }

  private readonly onMove = (e: PointerEvent): void => {
    const drag = this.drag
    if (!drag || e.pointerId !== drag.pointerId) return
    drag.x = e.clientX
    drag.y = e.clientY
    drag.copy = e.altKey
    if (!drag.lifted) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < DRAG_THRESHOLD) return
      // 按下后在别处松手收不到 pointerup 时，别把悬停当拖动
      if ((e.buttons & 1) === 0) return this.endDrag(false)
      this.lift(drag)
    }
    e.preventDefault()
    this.track(drag)
    this.motion.run()
  }

  private readonly onUp = (e: PointerEvent): void => {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return
    this.drag.copy = e.altKey
    if (this.drag.lifted) {
      this.drag.x = e.clientX
      this.drag.y = e.clientY
      this.track(this.drag)
      this.swallowClick(false)
    }
    this.endDrag(true)
  }

  private readonly onCancel = (e: PointerEvent): void => {
    if (this.drag && e.pointerId === this.drag.pointerId) this.endDrag(false)
  }

  private readonly onBlur = (): void => this.endDrag(false)

  private readonly onDragKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.drag?.lifted) return
    e.preventDefault()
    e.stopPropagation()
    this.swallowClick(true)
    this.endDrag(false)
  }

  private readonly onScroll = (): void => {
    if (this.drag?.lifted) this.track(this.drag)
  }

  /** 松手后浏览器还会补一个 click：只吞这一个 */
  private swallowClick(stillDown: boolean): void {
    this.unswallow?.()
    const eat = (e: Event): void => {
      e.preventDefault()
      e.stopPropagation()
    }
    let timer = 0
    const later = (): void => {
      timer = window.setTimeout(off, 0)
    }
    const off = (): void => {
      window.clearTimeout(timer)
      window.removeEventListener('click', eat, true)
      window.removeEventListener('pointerup', later, true)
      window.removeEventListener('pointerdown', off, true)
      this.unswallow = null
    }
    window.addEventListener('click', eat, true)
    window.addEventListener('pointerdown', off, true)
    if (stillDown) window.addEventListener('pointerup', later, true)
    else later()
    this.unswallow = off
  }

  private lift(drag: Drag): void {
    const cards = [...this.grid.children].map((node) => this.cards.get((node as HTMLElement).dataset.id!)).filter((c): c is Card => c !== undefined)
    const source = cards.indexOf(drag.card)
    if (source < 0) {
      this.endDrag(false)
      return
    }
    for (const card of cards) this.settleNow(card)
    const base = this.grid.getBoundingClientRect()
    const rects = cards.map((c) => c.el.getBoundingClientRect())
    const item = drag.card.vm
    const fly = el('div', 'libf-fly')
    fly.setAttribute('aria-hidden', 'true')
    const chip = item.kind === 'folder' || this.viewSig === 'list'
    fly.dataset.kind = chip ? 'folder' : 'doc'
    if (chip) {
      fly.append(icon(item.kind === 'folder' ? 'lucide:folder' : 'lucide:file-text', 'file-text'), el('b', 'libf-title ui-ellipsis', titleOf(item.title)), el('small', 'libf-meta', t('ui.lib.count', { n: item.count })))
    } else {
      fly.append(...paperBody(item.title, item.excerpt))
    }
    this.root.appendChild(fly)
    const origin = fly.getBoundingClientRect()
    const reduced = matchMedia(REDUCED_MOTION_QUERY).matches
    const mark = reduced ? el('div', 'libf-mark') : null
    if (mark) {
      mark.hidden = true
      this.grid.after(mark)
    }
    drag.lifted = {
      cards,
      slots: rects.map((r) => ({ left: r.left - base.left, top: r.top - base.top, width: r.width, height: r.height })),
      source,
      k: source,
      into: -1,
      fly,
      size: { w: fly.offsetWidth, h: fly.offsetHeight },
      grab: { x: (drag.startX - rects[source]!.left) / rects[source]!.width, y: item.kind === 'folder' || this.viewSig === 'list' ? 0.5 : (drag.startY - rects[source]!.top) / rects[source]!.height },
      originX: origin.left,
      originY: origin.top,
      mark,
      scroller: scrollParentOf(this.root),
    }
    drag.card.el.classList.add('libf-away')
    this.root.classList.add('libf-dragging')
    for (const card of cards) this.aimFolder(card)
    window.getSelection()?.removeAllRanges()
    this.root.addEventListener('lostpointercapture', this.onCancel)
    this.root.setPointerCapture(drag.pointerId)
    document.addEventListener('scroll', this.onScroll, true)
    // 从原卡的位置与大小收成手上的小纸；之后一直由弹簧追着指针，不是贴死在指针上
    const from = rects[source]!
    const { w } = drag.lifted.size
    const paint = (): void => this.paintFly(drag)
    this.motion.set('fly:s', fly.dataset.kind === 'doc' ? from.width / w : 1, unitStep(ROW_SPRING), paint)
    this.hand.jump(from.left, from.top)
    this.motion.to('fly:s', 1, unitStep(ROW_SPRING), paint)
    this.aimFly(drag)
    this.motion.frameHook = (dt) => this.autoscroll(dt)
  }

  private aimFly(drag: Drag): void {
    const lifted = drag.lifted!
    const { size, grab } = lifted
    let at = { x: drag.x - Math.min(Math.max(grab.x * size.w, 16), size.w - 16), y: drag.y - grab.y * size.h }
    const over = this.viewSig === 'card' ? lifted.cards[lifted.into] : undefined
    if (over) at = pulled(at, size, over.el.getBoundingClientRect())
    this.hand.aim(at.x, at.y)
    // 贴边自动滚挂在这条帧循环上，手一动就让它看一眼
    this.motion.run()
  }

  private paintFly(drag: Drag): void {
    const lifted = drag.lifted
    if (!lifted) return
    lifted.fly.style.transform = `translate(${CSS.px(this.held.x - lifted.originX).toString()}, ${CSS.px(this.held.y - lifted.originY).toString()}) scale(${this.motion.value('fly:s').toFixed(4)})`
  }

  private track(drag: Drag): void {
    const lifted = drag.lifted
    if (!lifted) return
    lifted.fly.toggleAttribute('data-copy', drag.copy)
    this.aimFly(drag)
    const { cards, slots, source } = lifted
    const base = this.grid.getBoundingClientRect()
    const view = this.root.getBoundingClientRect()
    const inside = drag.x >= view.left && drag.x <= view.right && drag.y >= view.top && drag.y <= view.bottom
    const next = inside
      ? dragTarget({
          slots,
          folders: cards.map((c) => c.vm.kind === 'folder'),
          source,
          k: lifted.k,
          x: drag.x - base.left,
          y: drag.y - base.top,
          list: this.viewSig === 'list',
          shifting: !lifted.mark,
        })
      : { k: source, into: -1 }
    if (next.k === lifted.k && next.into === lifted.into) return
    const moved = next.k !== lifted.k
    const before = lifted.into
    lifted.k = next.k
    lifted.into = next.into
    if (before !== next.into) {
      if (next.into >= 0) this.dip(cards[next.into]!, DIP_KICK.over)
      for (const i of [before, next.into]) {
        const card = cards[i]
        if (!card) continue
        card.el.classList.toggle('libf-into', i === next.into)
        this.aimFolder(card)
      }
    }
    this.aimFly(drag)
    if (lifted.mark) this.paintMark(lifted)
    else if (moved) {
      arrange(cards.length, source, next.k).forEach((i, n) => {
        this.aimOffset(cards[i]!, slots[n]!.left - slots[i]!.left, slots[n]!.top - slots[i]!.top)
      })
    }
  }

  private paintMark(lifted: NonNullable<Drag['lifted']>): void {
    const { mark, slots, k, source, into } = lifted
    if (!mark) return
    mark.hidden = k === source || into >= 0
    if (mark.hidden) return
    const slot = slots[k]!
    const list = this.viewSig === 'list'
    const after = k > source
    const x = this.grid.offsetLeft + slot.left + (!list && after ? slot.width : 0)
    const y = this.grid.offsetTop + slot.top + (list && after ? slot.height : 0)
    mark.style.transform = `translate(${CSS.px(x).toString()}, ${CSS.px(y).toString()})`
    mark.style.width = CSS.px(list ? slot.width : 2).toString()
    mark.style.height = CSS.px(list ? 2 : slot.height).toString()
  }

  private autoscroll(dt: number): boolean {
    const drag = this.drag
    const scroller = drag?.lifted?.scroller
    if (!drag || !scroller) return false
    const r = scroller.getBoundingClientRect()
    const up = r.top + EDGE - drag.y
    const down = drag.y - (r.bottom - EDGE)
    const push = up > 0 ? -Math.min(1, up / EDGE) : down > 0 ? Math.min(1, down / EDGE) : 0
    if (push === 0) return false
    const before = scroller.scrollTop
    scroller.scrollTop += Math.sign(push) * Math.max(1, Math.abs(push) * EDGE_SPEED * dt)
    if (scroller.scrollTop === before) return false
    this.track(drag)
    return true
  }

  /** 唯一的收场口：松手、Esc、取消、卸载都走这里 */
  private endDrag(commit: boolean, animate = true): void {
    const drag = this.drag
    if (!drag) return
    this.drag = null
    window.removeEventListener('pointermove', this.onMove)
    window.removeEventListener('pointerup', this.onUp)
    window.removeEventListener('pointercancel', this.onCancel)
    window.removeEventListener('keydown', this.onDragKey, true)
    window.removeEventListener('blur', this.onBlur)
    const lifted = drag.lifted
    if (!lifted) return
    this.root.removeEventListener('lostpointercapture', this.onCancel)
    document.removeEventListener('scroll', this.onScroll, true)
    if (this.root.hasPointerCapture(drag.pointerId)) this.root.releasePointerCapture(drag.pointerId)
    this.motion.frameHook = null
    this.hand.stop()
    this.motion.drop('fly:s')
    const { cards, source, k, into, fly, mark } = lifted
    const card = drag.card
    const flyRect = fly.getBoundingClientRect()
    mark?.remove()
    this.root.classList.remove('libf-dragging')
    card.el.classList.remove('libf-away')
    const folder = commit && into >= 0 ? cards[into] : undefined
    folder?.el.classList.remove('libf-into')
    if (into >= 0) cards[into]!.el.classList.remove('libf-into')

    // 先记下每张画在哪，模型换序后从那里滑到新位
    const drawn = new Map(cards.map((c) => [c, c.el.getBoundingClientRect()]))
    drawn.set(card, flyRect)

    animate = animate && !matchMedia(REDUCED_MOTION_QUERY).matches
    let paper: HTMLElement | null = null
    if (folder && animate && this.viewSig === 'card') {
      // 连续落入同一盒时，先收掉上一张纸，避免残影/旧回调落到新纸上。
      if (folder.incoming) this.land(folder)
      paper = el('div', 'libf-sheet libf-incoming')
      paper.append(...paperBody(card.vm.title, card.vm.excerpt))
      folder.el.querySelector('.libf-shade')!.before(paper)
      const box = folder.el.querySelector('.libf-folder')!.getBoundingClientRect()
      const kx = CARD_W / box.width, ky = CARD_H / box.height
      // 首帧先画成手中纸片的完整矩形；不能只按宽度缩放，造成高度跳变。
      folder.incoming = { el: paper, from: { x: (flyRect.left - box.left) * kx, y: (flyRect.top - box.top) * ky, sx: (flyRect.width * kx) / PAPER_W, sy: (flyRect.height * ky) / PAPER_H }, at: 0 }
      this.paintIncoming(folder)
    }
    fly.remove()

    if (commit && (folder || k !== source)) {
      for (const c of cards) this.settleNow(c)
      let applied = false
      if (folder) applied = this.deps.moveInto(card.vm.id, folder.vm.id, drag.copy)
      else {
        const order = arrange(cards.length, source, k)
        const after = cards[order[k + 1] ?? -1]
        const near = after ?? cards[order[k - 1]!]!
        this.deps.reorder(card.vm.id, near.vm.id, after ? 'before' : 'after')
      }
      this.sync()
      if (animate) {
        const went = applied && folder !== undefined && (drag.copy || !this.cards.has(card.vm.id))
        // 没搬成（比如放进自己里面）：纸不滑了，卡从指针处回原位
        if (folder && paper && !went) this.land(folder)
        for (const c of cards) {
          if (this.cards.get(c.vm.id) !== c) continue
          const was = drawn.get(c)!
          const now = c.el.getBoundingClientRect()
          if (c === card && !(went && drag.copy)) this.grow(c, was)
          else if (c !== card) this.glide(c, was.left - now.left, was.top - now.top)
        }
        if (folder && paper && went) this.slideIn(folder)
      }
    } else if (animate) {
      for (const c of cards) {
        if (c === card) this.grow(c, flyRect)
        else this.aimOffset(c, 0, 0)
      }
    } else {
      for (const c of cards) this.settleNow(c)
    }
    for (const c of this.cards.values()) this.aimFolder(c)
  }

  /** 纸从手上滑到玻璃后面；目标是最前面那张纸此刻的位置，袋口还在动也对得上 */
  private slideIn(folder: Card): void {
    this.aimFolder(folder)
    this.dip(folder, DIP_KICK.press)
    const apply = (v: number): void => {
      if (folder.incoming) folder.incoming.at = v
      this.motion.paint(folder, () => this.paintFolder(folder))
    }
    const key = `${folder.uid}:land`
    this.motion.set(key, 0, unitStep(ROW_SPRING), apply)
    this.motion.to(key, 1, unitStep(ROW_SPRING), apply, { done: () => this.land(folder) })
  }

  private paintIncoming(card: Card): void {
    const { el: paper, from, at } = card.incoming!
    const to = paperPose(0, card.phase)
    const mix = (a: number, b: number): number => a + (b - a) * at
    paper.style.transform = `translate(${unit(mix(from.x, (CARD_W - PAPER_W) / 2 + to.dx))}, ${unit(mix(from.y, to.top))}) scale(${mix(from.sx, 1).toFixed(4)}, ${mix(from.sy, 1).toFixed(4)})`
  }

  private land(folder: Card): void {
    this.motion.drop(`${folder.uid}:land`)
    folder.incoming?.el.remove()
    folder.incoming = null
    this.fill(folder)
    this.aimFolder(folder)
  }
}

/** 卡坐标 → 随卡宽缩放的长度 */
const unit = (x: number): string => `${((x / CARD_W) * 100).toFixed(3)}cqw`

function scrollParentOf(from: HTMLElement): HTMLElement | null {
  for (let p: HTMLElement | null = from; p; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight && /(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p
  }
  return null
}
