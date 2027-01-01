/**
 * **分屏舞台**：把布局树画成面板、分隔条与拖放落区。
 *
 * 面板全是绝对定位：换布局只改几何变量，**从不搬动面板的 DOM**——主面板里住着主编辑器，
 * 搬一次就丢一次滚动与焦点。副面板的内容由装配层放进 `scroller`，这里不认识编辑器。
 */
import { t } from '../../core/infra/msg.ts'
import {
  dropPreview,
  dropSideAt,
  layoutOf,
  MAIN_PANE,
  paneIds,
  type PaneId,
  type SplitDrop,
  type SplitNode,
} from '../../core/views/split-layout.ts'
import type { Block, FindBlock } from '../../core/index.ts'
import { renderIcon } from '../../view/icons.ts'
import { createCrumbBar, type ChromeHandlers, type CrumbBar } from './chrome.ts'
import { dragPane, movePanes, stopPaneMotion } from './split-motion.ts'
import { resizeSplit } from './split-resize.ts'

export interface SplitPaneInfo {
  title: string
  icon?: string
  picker?: boolean
  assistant?: boolean
  canBack: boolean
  canForward: boolean
}

export interface SplitViewDeps {
  stage: HTMLElement
  main: HTMLElement
  mainHead: HTMLElement
  /** 正在拖的页签（不是在拖页签 ⇒ null，舞台整个让路给正文自己的拖放） */
  draggedTab: () => string | null
  canDrop: (tabId: string, pane: PaneId, side: SplitDrop) => boolean
  drop: (tabId: string, pane: PaneId, side: SplitDrop) => void
  focus: (pane: PaneId) => void
  ratio: (path: string, ratio: number) => void
  equalize: () => void
  close: (pane: PaneId) => void
  history: (pane: PaneId, dir: 'back' | 'forward') => void
  menu: (pane: PaneId, trigger: HTMLElement) => void
  /** 抬头路径的点击落点（与主屏第二行同一份） */
  crumbs: ChromeHandlers
  minimize: (pane: PaneId) => void
  focusPane: (pane: PaneId) => void
  commitLayout: (next: SplitNode) => void
}

interface Controls {
  grip: HTMLButtonElement
  minimize: HTMLButtonElement
  close: HTMLButtonElement
}

interface PaneEls {
  root: HTMLElement
  controls: Controls
  more: HTMLButtonElement
  label: HTMLElement
  crumbs: CrumbBar
  back: HTMLButtonElement
  forward: HTMLButtonElement
  scroller: HTMLElement
}

function button(name: string, tip: string, run: (el: HTMLButtonElement, e: MouseEvent) => void): HTMLButtonElement {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = 'topbar-btn'
  renderIcon(el, `lucide:${name}`, 'circle')
  el.dataset.tip = tip
  el.setAttribute('aria-label', tip)
  el.addEventListener('click', (e) => run(el, e))
  return el
}

const setGeometry = (el: HTMLElement, r: { x: number; y: number; w: number; h: number }): void => {
  el.style.setProperty('--split-x', String(r.x))
  el.style.setProperty('--split-y', String(r.y))
  el.style.setProperty('--split-w', String(r.w))
  el.style.setProperty('--split-h', String(r.h))
}

export class SplitView {
  private readonly deps: SplitViewDeps
  private readonly panes = new Map<PaneId, PaneEls>()
  private readonly dividers = new Map<string, HTMLElement>()
  private readonly zone: HTMLElement
  private readonly mainControls: Controls
  private readonly surfaceHead = document.createElement('header')
  private readonly tray = document.createElement('div')
  private readonly pills = new Map<PaneId, HTMLButtonElement>()
  private minimized: ReadonlySet<PaneId> = new Set()
  private picking = false
  private cancelDrag?: () => void
  private root: SplitNode = { kind: 'pane', id: MAIN_PANE }

  constructor(deps: SplitViewDeps) {
    this.deps = deps
    this.zone = document.createElement('div')
    this.zone.className = 'split-drop'
    this.zone.hidden = true
    this.tray.className = 'split-tray'
    deps.stage.append(this.zone, this.tray)
    this.mainControls = this.controls(MAIN_PANE)
    this.mainControls.close.classList.add('split-main-close')
    this.surfaceHead.className = 'split-surface-head'
    new MutationObserver(() => this.placeMainControls()).observe(deps.mainHead, { attributes: true, attributeFilter: ['hidden'] })
    // 抬头按下时尚不能区分单击和拖动。抢先切屏会搬走工具条，还会让原编辑器失焦。
    const claim = (id: PaneId, el: HTMLElement, head: HTMLElement, controls: Controls): void => {
      const focus = (e: Event): void => {
        if (!(e.target instanceof Element && e.target.closest('.split-grip, .split-minimize, .split-close'))) deps.focus(id)
      }
      el.addEventListener('pointerdown', (e) => {
        const target = e.target
        const blank = target === head || target === this.surfaceHead ||
          (target instanceof Element && target.parentElement === head && target.classList.contains('topbar-pins'))
        const grip = controls.grip
        if (e.button === 0 && e.isPrimary && !e.defaultPrevented && grip.isConnected && !grip.hidden &&
          (blank || (target instanceof Node && grip.contains(target)))) {
          if (!this.cancelDrag) this.beginPaneDrag(id, e, blank ? undefined : grip)
          return
        }
        focus(e)
      }, true)
      el.addEventListener('focusin', focus, true)
    }
    claim(MAIN_PANE, deps.main, deps.mainHead, this.mainControls)
    this.claim = claim
    this.bindDrop()
  }

  private readonly claim: (id: PaneId, el: HTMLElement, head: HTMLElement, controls: Controls) => void

  private pane(id: PaneId): HTMLElement {
    return id === MAIN_PANE ? this.deps.main : this.ensurePane(id).root
  }

  private beginPaneDrag(id: PaneId, e: PointerEvent, grip?: HTMLButtonElement): void {
    this.cancelDrag = dragPane(e, id, {
      stage: this.deps.stage,
      root: this.root,
      minimized: this.minimized,
      element: (x) => this.pane(x),
      preview: (slot, neighbors) => {
        for (const rect of neighbors) setGeometry(this.pane(rect.id), rect)
        this.zone.hidden = !slot
        this.zone.toggleAttribute('data-reorder', !!slot)
        if (slot) setGeometry(this.zone, slot)
      },
      finish: (result) => {
        this.cancelDrag = undefined
        if (result.kind === 'move') this.deps.commitLayout(result.next)
        else if (result.kind === 'click') {
          if (grip) this.deps.menu(id, grip)
          else this.deps.focusPane(id)
        }
      },
    })
  }

  private controls(id: PaneId): Controls {
    const grip = button('grip-vertical', t('ui.split.reorder'), (el, e) => {
      if (e.detail === 0) this.deps.menu(id, el)
    })
    grip.classList.add('split-grip')
    const minimize = button('minus', t('ui.split.minimize'), () => this.toggle(id))
    minimize.classList.add('split-minimize')
    const close = button('x', t('ui.split.close'), () => this.deps.close(id))
    close.classList.add('split-close')
    for (const el of [minimize, close]) el.addEventListener('mousedown', (e) => e.preventDefault())
    return { grip, minimize, close }
  }

  private placeMainControls(): void {
    const { main, mainHead } = this.deps
    const { grip, minimize, close } = this.mainControls
    if (this.root.kind === 'pane') {
      grip.remove()
      minimize.remove()
      close.remove()
      this.surfaceHead.remove()
      return
    }
    if (grip.parentElement !== main) main.append(grip)
    const head = mainHead.hidden ? this.surfaceHead : mainHead
    if (!mainHead.hidden) this.surfaceHead.remove()
    else if (head.parentElement !== main) main.prepend(head)
    if (head.lastElementChild !== close) head.append(minimize, close)
  }

  private toggle(id: PaneId): void {
    const items = paneIds(this.root).filter((x) => x === id || !this.minimized.has(x))
    movePanes(items.map((x) => this.pane(x)), () => {
      if (this.minimized.has(id)) this.deps.focusPane(id)
      else this.deps.minimize(id)
    }, () => this.pills.get(id))
  }

  private showPill(id: PaneId, data: SplitPaneInfo): void {
    let pill = this.pills.get(id)
    if (!pill) {
      pill = document.createElement('button')
      pill.type = 'button'
      pill.className = 'split-restore'
      pill.dataset.pane = id
      pill.addEventListener('click', () => this.toggle(id))
      const title = document.createElement('span')
      title.className = 'ui-ellipsis'
      pill.append(document.createElement('span'), title)
      this.tray.append(pill)
      this.pills.set(id, pill)
    }
    const icon = pill.firstElementChild as HTMLElement
    if (icon.dataset.icon !== (data.icon ?? '')) renderIcon(icon, data.icon, 'file-text')
    pill.lastElementChild!.textContent = data.title
    pill.dataset.tip = t('ui.split.restore', { name: data.title })
    pill.setAttribute('aria-label', pill.dataset.tip)
  }

  /** 副面板的滚动容器（懒建）；装配层把内容放进来 */
  scroller(id: PaneId): HTMLElement {
    return this.ensurePane(id).scroller
  }

  /** 把抬头右侧那排接进这一屏（排在它自己的前进后退之前） */
  takeTools(id: PaneId, tools: readonly HTMLElement[]): void {
    const els = this.panes.get(id)
    if (!els || tools.every((el) => el.parentElement === els.back.parentElement)) return
    els.back.before(...tools)
    for (const pane of this.panes.values()) pane.crumbs.relayout()
  }

  /** 这一屏光标所在块的祖先路径；没有祖先时抬头左侧留空 */
  setCrumbs(id: PaneId, ancestors: readonly Block[], find: FindBlock, current: Block | null): void {
    this.panes.get(id)?.crumbs.render(ancestors, find, current)
  }

  render(root: SplitNode, focused: PaneId, info: (id: PaneId) => SplitPaneInfo | null, minimized: ReadonlySet<PaneId>): void {
    const ids = paneIds(root)
    if (root !== this.root || ids.some((id) => minimized.has(id) !== this.minimized.has(id))) this.cancelDrag?.()
    this.root = root
    this.minimized = new Set(minimized)
    const layout = layoutOf(root, minimized)
    const { panes, dividers } = layout
    const details = new Map(ids.map((id) => [id, info(id)]))
    this.picking = [...details.values()].some((data) => data?.picker)
    this.placeMainControls()
    for (const id of [...this.panes.keys()]) {
      if (ids.includes(id)) continue
      this.panes.get(id)!.root.remove()
      this.panes.delete(id)
    }
    for (const [id, pill] of this.pills) {
      if (ids.includes(id) && minimized.has(id)) continue
      pill.remove()
      this.pills.delete(id)
    }
    this.deps.stage.dataset.split = String(panes.length)
    for (const id of ids) {
      const els = id === MAIN_PANE ? null : this.ensurePane(id)
      const el = els?.root ?? this.deps.main
      const data = details.get(id)
      const rect = panes.find((r) => r.id === id)
      const controls = els?.controls ?? this.mainControls
      controls.grip.hidden = controls.minimize.hidden = this.picking || panes.length < 2
      controls.close.hidden = this.picking && !data?.picker
      el.hidden = el.inert = !rect
      if (!rect && data) this.showPill(id, data)
      if (panes.length > 1 && id === focused) el.dataset.focused = '1'
      else delete el.dataset.focused
      if (!els || !data) continue
      els.root.setAttribute('aria-label', data.title)
      els.label.textContent = data.picker || data.assistant ? data.title : ''
      els.more.hidden = data.picker === true
      els.back.hidden = data.picker === true || (!data.canBack && !data.canForward)
      els.forward.hidden = els.back.hidden
      els.back.disabled = !data.canBack
      els.forward.disabled = !data.canForward
    }
    const live = new Set(dividers.map((d) => d.path))
    for (const [path, el] of [...this.dividers]) {
      if (live.has(path)) continue
      el.remove()
      this.dividers.delete(path)
    }
    for (const d of dividers) {
      const el = this.ensureDivider(d.path)
      el.inert = this.picking
      el.dataset.dir = d.dir
      el.setAttribute('aria-orientation', d.dir === 'row' ? 'vertical' : 'horizontal')
    }
    // 标题和焦点也会触发 render，不能用尚未提交的旧比例覆盖手势预览。
    if (!this.cancelDrag) this.paintGeometry(layout)
  }

  private paintGeometry({ panes, dividers }: ReturnType<typeof layoutOf>): void {
    for (const pane of panes) setGeometry(this.pane(pane.id), pane)
    for (const d of dividers) {
      setGeometry(this.dividers.get(d.path)!, {
        x: d.x, y: d.y, w: d.dir === 'row' ? 0 : d.length, h: d.dir === 'row' ? d.length : 0,
      })
    }
  }

  private ensurePane(id: PaneId): PaneEls {
    const had = this.panes.get(id)
    if (had) return had
    const root = document.createElement('section')
    root.className = 'split-pane'
    root.dataset.pane = id
    const head = document.createElement('header')
    head.className = 'split-head'
    const label = document.createElement('span')
    label.className = 'split-label ui-ellipsis'
    const trail = document.createElement('div')
    trail.className = 'split-crumbs'
    trail.hidden = true
    const crumbs = createCrumbBar(trail, this.deps.crumbs)
    const back = button('chevron-left', t('cmd.history.back'), () => this.deps.history(id, 'back'))
    const forward = button('chevron-right', t('cmd.history.forward'), () => this.deps.history(id, 'forward'))
    back.classList.add('split-history')
    forward.classList.add('split-history')
    const more = button('ellipsis', t('ui.split.menu'), (el) => this.deps.menu(id, el))
    more.classList.add('split-more')
    const controls = this.controls(id)
    head.append(label, trail, back, forward, more, controls.minimize, controls.close)
    head.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      if (!more.hidden) this.deps.menu(id, head)
    })
    const scroller = document.createElement('div')
    scroller.className = 'split-scroll'
    root.append(head, scroller, controls.grip)
    this.deps.stage.insertBefore(root, this.zone)
    this.claim(id, root, head, controls)
    new ResizeObserver(() => crumbs.relayout()).observe(head)
    const els = { root, crumbs, back, forward, scroller, controls, more, label }
    this.panes.set(id, els)
    return els
  }

  private ensureDivider(path: string): HTMLElement {
    const had = this.dividers.get(path)
    if (had) return had
    const el = document.createElement('div')
    el.className = 'split-divider'
    el.setAttribute('role', 'separator')
    el.setAttribute('aria-label', t('ui.split.resize'))
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !e.isPrimary || this.cancelDrag || this.picking) return
      this.cancelDrag = resizeSplit(e, this.deps.stage, this.root, this.minimized, path,
        (layout, first) => {
          if (first) {
            for (const pane of layout.panes) stopPaneMotion(this.pane(pane.id))
          }
          this.paintGeometry(layout)
        },
        ratio => {
          this.cancelDrag = undefined
          if (ratio !== null) this.deps.ratio(path, ratio)
        },
      )
    })
    el.addEventListener('dblclick', () => {
      if (!this.cancelDrag && !this.picking) this.deps.equalize()
    })
    this.deps.stage.insertBefore(el, this.zone)
    this.dividers.set(path, el)
    return el
  }

  private hideZone(): void {
    this.zone.hidden = true
  }

  private hit(e: DragEvent): { pane: PaneId; side: SplitDrop; x: number; y: number; w: number; h: number } | null {
    if (this.picking) return null
    const box = this.deps.stage.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0) return null
    const x = (e.clientX - box.left) / box.width
    const y = (e.clientY - box.top) / box.height
    const p = layoutOf(this.root, this.minimized).panes.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h)
    if (!p) return null
    const side = dropSideAt((x - p.x) / p.w, (y - p.y) / p.h)
    const v = dropPreview(side)
    return { pane: p.id, side, x: p.x + v.x * p.w, y: p.y + v.y * p.h, w: v.w * p.w, h: v.h * p.h }
  }

  /**
   * 页签拖到舞台上由舞台整个接管（捕获阶段拦下）：正文自己的拖放认 `text/plain`，
   * 漏过去就会把页签 id 当文字插进笔记。
   */
  private bindDrop(): void {
    const { stage } = this.deps
    stage.addEventListener('dragover', (e) => {
      const tab = this.deps.draggedTab()
      if (tab === null) return
      e.stopPropagation()
      const hit = this.hit(e)
      if (!hit || !this.deps.canDrop(tab, hit.pane, hit.side)) {
        this.hideZone()
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
        return
      }
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
      setGeometry(this.zone, hit)
      this.zone.hidden = false
    }, true)
    stage.addEventListener('dragleave', (e) => {
      const to = e.relatedTarget
      if (!(to instanceof Node && stage.contains(to))) this.hideZone()
    })
    stage.addEventListener('drop', (e) => {
      const tab = this.deps.draggedTab()
      if (tab === null) return
      e.preventDefault()
      e.stopPropagation()
      this.hideZone()
      const hit = this.hit(e)
      if (hit && this.deps.canDrop(tab, hit.pane, hit.side)) this.deps.drop(tab, hit.pane, hit.side)
    }, true)
    // 拖着页签松在别处或按 Esc：落区不能留在屏上
    document.addEventListener('dragend', () => this.hideZone(), true)
  }
}
