/**
 * 资料库的**文件夹页**：卡片/列表两种排布、开合弹簧、指针拖动（换位与放进文件夹）。
 *
 * 只写各张卡自己的 CSS 变量与 transform，数据一律经 `deps`；`sync()` 按 id 对账，没变的卡不重建。
 */
import { openActionOf } from '../../core/index.ts'
import { ROW_SPRING, stepOffset, stepSpring, type SpringParams, type SpringState } from '../../core/infra/spring.ts'
import { t } from '../../core/infra/msg.ts'
import { LIB_SPRINGS, REDUCED_MOTION_QUERY } from '../../core/library-proto/motion.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import type { FolderFaceDeps, LibraryFolderVM, LibraryItemVM } from './types.ts'

const DRAG_THRESHOLD = 4
/** 放进文件夹时它张得比悬停更开 */
const OPEN_DROP = 1.35
const PAPER_DELAY = 0.045
const DIP_KICK = 170
const EDGE = 48
const EDGE_SPEED = 620
/** 与 library-folder.css 里三张纸的排布一一对应 */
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
  wait: number
  step: (s: SpringState, target: number, dt: number) => SpringState
  apply: (x: number) => void
  done: (() => void) | null
}

/** 0..1 量级的进度弹簧：像素那套吸附阈值对它太粗 */
function unitStep(p: SpringParams): Spring['step'] {
  return (s, target, dtSec) => {
    const dt = Math.min(dtSec, 0.032) / 4
    let next = s
    for (let i = 0; i < 4; i++) next = stepSpring(next, target, p, dt)
    return Math.abs(next.x - target) < 0.002 && Math.abs(next.v) < 0.03 ? { x: target, v: 0 } : next
  }
}

const pixelStep = (p: SpringParams): Spring['step'] => (s, target, dt) => stepOffset(s, target, dt, p)

class Motion {
  private readonly springs = new Map<string, Spring>()
  private readonly live = new Set<Spring>()
  private raf = 0
  private last = 0
  /** 拖动期间每帧要做的事（贴边自动滚）；返回 false 就不再续帧 */
  frameHook: ((dt: number) => boolean) | null = null

  constructor(private readonly reduced: () => boolean) {}

  value(key: string): number {
    return this.springs.get(key)?.s.x ?? 0
  }

  /** 当场定到某个值 */
  set(key: string, x: number, step: Spring['step'], apply: (x: number) => void): void {
    this.drop(key)
    this.springs.set(key, { s: { x, v: 0 }, target: x, wait: 0, step, apply, done: null })
    apply(x)
  }

  to(
    key: string,
    target: number,
    step: Spring['step'],
    apply: (x: number) => void,
    opts: { delay?: number; kick?: number; done?: () => void } = {},
  ): void {
    let sp = this.springs.get(key)
    if (!sp) {
      sp = { s: { x: 0, v: 0 }, target: 0, wait: 0, step, apply, done: null }
      this.springs.set(key, sp)
    }
    if (sp.target !== target) sp.wait = opts.delay ?? 0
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
    this.frameHook = null
  }

  run(): void {
    if (this.raf !== 0) return
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.frame)
  }

  private finish(sp: Spring): void {
    const done = sp.done
    sp.done = null
    done?.()
  }

  private readonly frame = (now: number): void => {
    this.raf = 0
    const dt = Math.min(Math.max(0, (now - this.last) / 1000), 0.032)
    this.last = now
    for (const sp of [...this.live]) {
      if (!this.live.has(sp)) continue
      if (sp.wait > 0) {
        sp.wait -= dt
        continue
      }
      sp.s = sp.step(sp.s, sp.target, dt)
      const settled = sp.s.v === 0 && sp.s.x === sp.target
      if (settled) this.live.delete(sp)
      sp.apply(sp.s.x)
      if (settled) this.finish(sp)
    }
    const more = this.frameHook?.(dt) ?? false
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
const CLIP_ID = 'libf-front-clip'

function svgPath(viewBox: string, d: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('preserveAspectRatio', 'none')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', d)
  svg.appendChild(path)
  return svg
}

/** 前板玻璃的页签轮廓：全页面一份，样式表按固定 id 引用 */
function ensureClip(): void {
  if (document.getElementById(CLIP_ID)) return
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', 'libf-defs')
  svg.setAttribute('aria-hidden', 'true')
  const clip = document.createElementNS(SVG_NS, 'clipPath')
  clip.id = CLIP_ID
  clip.setAttribute('clipPathUnits', 'objectBoundingBox')
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute(
    'd',
    'M0,.11C0,.05 .04,0 .11,0H.34C.45,0 .46,.1 .58,.1H.89C.96,.1 1,.15 1,.21V.9C1,.96 .96,1 .89,1H.11C.04,1 0,.96 0,.9Z',
  )
  clip.appendChild(path)
  svg.appendChild(clip)
  document.body.appendChild(svg)
}

const titleOf = (title: string, folder: boolean): string =>
  title.trim() !== '' ? title : t(folder ? 'ui.lib.untitledFolder' : 'ui.lib.untitledDoc')

function paperBody(title: string, excerpt: string): [HTMLElement, HTMLElement] {
  return [el('b', 'libf-title ui-ellipsis', titleOf(title, false)), el('p', 'libf-excerpt', excerpt)]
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
  /** 正在滑进这只文件夹的那张纸；在场时内容先不换，落定后再画新纸 */
  incoming: HTMLElement | null
}

interface Drag {
  pointerId: number
  card: Card
  startX: number
  startY: number
  x: number
  y: number
  lifted: null | {
    cards: Card[]
    slots: SlotRect[]
    source: number
    k: number
    into: number
    fly: HTMLElement
    /** 飞纸零位时的视口坐标：祖先带 transform 时 fixed 的原点不在视口左上 */
    originX: number
    originY: number
    from: DOMRect
    mark: HTMLElement | null
    scroller: HTMLElement | null
  }
}

export class FolderFace {
  readonly root: HTMLElement
  private readonly crumbs = el('nav', 'libf-crumbs')
  private readonly tools = el('div', 'libf-tools')
  private readonly input = el('input', 'libf-search')
  private readonly searchBtn: HTMLButtonElement
  private readonly viewBtn: HTMLButtonElement
  private readonly grid = el('div', 'libf-grid')
  private readonly empty = el('div', 'libf-empty')
  private readonly note = el('p', 'libf-note')
  private readonly cards = new Map<string, Card>()
  private readonly motion = new Motion(() => matchMedia(REDUCED_MOTION_QUERY).matches)
  private crumbSig = ''
  private viewSig = ''
  private query = ''
  private drag: Drag | null = null
  private unswallow: (() => void) | null = null
  private serial = 0

  constructor(
    private readonly deps: FolderFaceDeps,
    private readonly folderId: string,
  ) {
    this.root = el('div', 'libf')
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
    const newFolder = iconButton('lucide:folder-plus', 'plus', t('ui.lib.newFolder'), () => this.deps.newFolder(this.folderId))
    newFolder.dataset.act = 'new-folder'
    this.viewBtn.dataset.act = 'view'
    this.searchBtn.dataset.act = 'search'
    this.tools.append(this.input, newDoc, newFolder, this.viewBtn, this.searchBtn)
    head.append(this.crumbs, this.tools)

    const make = el('button', 'libf-cta', t('ui.lib.newDoc'))
    make.type = 'button'
    make.addEventListener('click', () => this.deps.newDoc(this.folderId))
    this.empty.append(el('strong', 'libf-empty-title', t('ui.lib.emptyTitle')), el('span', 'libf-empty-hint', t('ui.lib.emptyHint')), make)
    this.empty.hidden = true
    this.note.hidden = true

    this.grid.addEventListener('keydown', this.onKey)
    this.root.append(head, this.grid, this.empty, this.note)
  }

  mount(host: HTMLElement): void {
    ensureClip()
    host.appendChild(this.root)
    this.sync()
  }

  sync(): void {
    const vm = this.deps.read(this.folderId)
    this.tools.hidden = vm === null
    this.crumbs.hidden = vm === null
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
    this.syncCrumbs(vm)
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

  private syncCrumbs(vm: LibraryFolderVM): void {
    const chain = [...vm.crumbs, { id: vm.id, title: vm.title }]
    const sig = JSON.stringify(chain)
    if (sig === this.crumbSig) return
    this.crumbSig = sig
    this.crumbs.replaceChildren()
    chain.forEach((crumb, i) => {
      if (i > 0) this.crumbs.appendChild(icon('lucide:chevron-right', 'chevron-right'))
      const b = el('button', 'libf-crumb', titleOf(crumb.title, true))
      b.type = 'button'
      if (i === chain.length - 1) b.setAttribute('aria-current', 'page')
      b.addEventListener('click', () => this.deps.open(crumb.id, 'center'))
      this.crumbs.appendChild(b)
    })
  }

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
    const card: Card = { uid: ++this.serial, el: node, vm: item, sig: '', hover: false, focus: false, x: 0, y: 0, incoming: null }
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
        const back = svgPath('0 0 200 232', 'M0 18Q0 3 17 3H66C80 3 82 20 98 20H183Q200 20 200 37V215Q200 232 183 232H17Q0 232 0 215Z')
        back.setAttribute('class', 'libf-back')
        const front = el('div', 'libf-front')
        const label = el('div', 'libf-label')
        label.append(el('strong', 'libf-name ui-ellipsis'), el('small', 'libf-meta'))
        front.appendChild(el('div', 'libf-glass'))
        face.append(back, el('div', 'libf-sheets'), front, label)
      }
      node.append(face, more)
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
    const sig = JSON.stringify([item.title, item.excerpt, item.updatedAt, item.count, item.papers])
    if (sig === card.sig) return
    card.sig = sig
    const name = titleOf(item.title, folder)
    const count = t('ui.lib.count', { n: item.count })
    card.el.setAttribute('aria-label', folder ? `${name} · ${count}` : name)
    const set = (selector: string, text: string): void => {
      const node = card.el.querySelector(selector)
      if (node) node.textContent = text
    }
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
  }

  private remove(card: Card): void {
    for (const channel of ['x', 'y', 'open', 'dip', 'land', 'p0', 'p1', 'p2']) this.motion.drop(`${card.uid}:${channel}`)
    card.incoming?.remove()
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
      const hit = this.query === '' || `${titleOf(item.title, item.kind === 'folder')}\n${item.excerpt}`.toLowerCase().includes(this.query)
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

  private paintVar(node: HTMLElement, name: string, value: number): void {
    if (value === 0) node.style.removeProperty(name)
    else node.style.setProperty(name, value.toFixed(4))
  }

  private aimFolder(card: Card): void {
    if (card.vm.kind !== 'folder' || this.viewSig !== 'card') return
    const lifted = this.drag?.lifted
    const drop = card.incoming !== null || (lifted !== undefined && lifted !== null && lifted.cards[lifted.into] === card)
    const open = drop ? OPEN_DROP : !lifted && (card.hover || card.focus) ? 1 : 0
    const front = (v: number): void => this.paintVar(card.el, '--libf-open', v)
    this.motion.to(`${card.uid}:open`, open, unitStep(LIB_SPRINGS.open), front)
    LIB_SPRINGS.papers.forEach((spring, i) => {
      this.motion.to(`${card.uid}:p${i}`, open, unitStep(spring), (v) => this.paintVar(card.el, `--libf-p${i}`, v), {
        delay: open > 0 ? i * PAPER_DELAY : 0,
      })
    })
  }

  private paintOffset(card: Card): void {
    card.el.style.transform =
      card.x === 0 && card.y === 0 ? '' : `translate(${CSS.px(card.x).toString()}, ${CSS.px(card.y).toString()})`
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

  private settleNow(card: Card): void {
    this.motion.drop(`${card.uid}:x`)
    this.motion.drop(`${card.uid}:y`)
    card.x = 0
    card.y = 0
    this.paintOffset(card)
  }

  /* ---------------------------------------------------------------- 拖动 */

  private press(e: PointerEvent, card: Card): void {
    if (e.button !== 0 || !e.isPrimary || this.drag || this.query !== '' || !this.input.hidden) return
    if ((e.target as Element).closest('.libf-more')) return
    this.drag = { pointerId: e.pointerId, card, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, lifted: null }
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
    if (this.drag.lifted) this.swallowClick(false)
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
    fly.dataset.kind = item.kind
    if (item.kind === 'folder') {
      fly.append(icon('lucide:folder', 'file-text'), el('b', 'libf-title ui-ellipsis', titleOf(item.title, true)), el('p', 'libf-excerpt', t('ui.lib.count', { n: item.count })))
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
      originX: origin.left,
      originY: origin.top,
      from: rects[source]!,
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
    this.motion.set('lift', 0, unitStep(ROW_SPRING), () => this.paintFly(drag))
    this.motion.to('lift', 1, unitStep(ROW_SPRING), () => this.paintFly(drag))
    this.motion.frameHook = (dt) => this.autoscroll(dt)
  }

  /** 从原卡的位置与大小收成指针下的小纸 */
  private paintFly(drag: Drag): void {
    const lifted = drag.lifted
    if (!lifted) return
    const { fly, from, originX, originY } = lifted
    const p = this.motion.value('lift')
    const w = fly.offsetWidth
    const startScale = Math.min(from.width / w, 1.6)
    const x = from.left + (drag.x - drag.startX) + (drag.x - w / 2 - from.left - (drag.x - drag.startX)) * p - originX
    const y = from.top + (drag.y - drag.startY) + (drag.y - 18 - from.top - (drag.y - drag.startY)) * p - originY
    const scale = startScale + (1 - startScale) * p
    fly.style.transform = `translate(${CSS.px(x).toString()}, ${CSS.px(y).toString()}) scale(${scale.toFixed(4)})`
  }

  private track(drag: Drag): void {
    const lifted = drag.lifted
    if (!lifted) return
    this.paintFly(drag)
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
      for (const i of [before, next.into]) {
        const card = cards[i]
        if (!card) continue
        card.el.classList.toggle('libf-into', i === next.into)
        this.aimFolder(card)
      }
    }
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
    this.motion.drop('lift')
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

    let paper: HTMLElement | null = null
    if (folder && animate && this.viewSig === 'card' && !matchMedia(REDUCED_MOTION_QUERY).matches) {
      paper = el('div', 'libf-sheet libf-incoming')
      paper.append(...paperBody(card.vm.title, card.vm.excerpt))
      folder.el.querySelector('.libf-front')!.before(paper)
      // 在模型换内容之前占住：count 与新纸等这张落定再画
      folder.incoming = paper
    }
    fly.remove()

    if (commit && (folder || k !== source)) {
      for (const c of cards) this.settleNow(c)
      if (folder) this.deps.moveInto(card.vm.id, folder.vm.id)
      else {
        const order = arrange(cards.length, source, k)
        const after = cards[order[k + 1] ?? -1]
        const near = after ?? cards[order[k - 1]!]!
        this.deps.reorder(card.vm.id, near.vm.id, after ? 'before' : 'after')
      }
      this.sync()
      if (animate) {
        const gone = !this.cards.has(card.vm.id)
        // 没搬成（比如放进自己里面）：纸不滑了，卡从指针处回原位
        if (folder && paper && !gone) this.land(folder, false)
        for (const c of cards) {
          if (this.cards.get(c.vm.id) !== c) continue
          const was = drawn.get(c)!
          const now = c.el.getBoundingClientRect()
          if (c === card) this.glide(c, was.left + was.width / 2 - now.left - now.width / 2, was.top - now.top)
          else this.glide(c, was.left - now.left, was.top - now.top)
        }
        if (folder && paper && gone) this.slideIn(folder, paper, flyRect)
      }
    } else if (animate) {
      for (const c of cards) {
        if (c === card) {
          const home = c.el.getBoundingClientRect()
          this.glide(c, flyRect.left + flyRect.width / 2 - home.left - home.width / 2 + c.x, flyRect.top - home.top + c.y)
        } else this.aimOffset(c, 0, 0)
      }
    } else {
      for (const c of cards) this.settleNow(c)
    }
    for (const c of this.cards.values()) this.aimFolder(c)
  }

  /** 纸从指针处滑到玻璃后面的纸位 */
  private slideIn(folder: Card, paper: HTMLElement, from: DOMRect): void {
    this.aimFolder(folder)
    const to = paper.getBoundingClientRect()
    const dx = from.left - to.left
    const dy = from.top - to.top
    const s = from.width / to.width
    const apply = (v: number): void => {
      const scale = s + (1 - s) * v
      paper.style.transform = `translate(${CSS.px(dx * (1 - v)).toString()}, ${CSS.px(dy * (1 - v)).toString()}) scale(${scale.toFixed(4)})`
    }
    const key = `${folder.uid}:land`
    this.motion.set(key, 0, unitStep(ROW_SPRING), apply)
    this.motion.to(key, 1, unitStep(ROW_SPRING), apply, { done: () => this.land(folder, true) })
  }

  private land(folder: Card, dip: boolean): void {
    this.motion.drop(`${folder.uid}:land`)
    folder.incoming?.remove()
    folder.incoming = null
    this.fill(folder)
    this.aimFolder(folder)
    if (!dip) return
    this.motion.to(`${folder.uid}:dip`, 0, pixelStep(LIB_SPRINGS.dip), (v) => this.paintVar(folder.el, '--libf-dip', v), {
      kick: DIP_KICK,
    })
  }
}

function scrollParentOf(from: HTMLElement): HTMLElement | null {
  for (let p: HTMLElement | null = from; p; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight && /(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p
  }
  return null
}
