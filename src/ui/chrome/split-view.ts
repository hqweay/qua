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

export interface SplitPaneInfo {
  /** 只给读屏：抬头里不画标题，正文第一行就是它 */
  title: string
  canBack: boolean
  canForward: boolean
}

export interface SplitViewDeps {
  stage: HTMLElement
  main: HTMLElement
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
  /** 从抬头拖起这一屏：返回它的页签 id 并登记成「正在拖」 */
  dragStart: (pane: PaneId, e: DragEvent) => void
  dragEnd: () => void
}

interface PaneEls {
  root: HTMLElement
  crumbs: CrumbBar
  back: HTMLButtonElement
  forward: HTMLButtonElement
  scroller: HTMLElement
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
  private root: SplitNode = { kind: 'pane', id: MAIN_PANE }

  constructor(deps: SplitViewDeps) {
    this.deps = deps
    this.zone = document.createElement('div')
    this.zone.className = 'split-drop'
    this.zone.hidden = true
    deps.stage.append(this.zone)
    // 捕获阶段认领：点进面板里任何东西（含嵌套编辑器、按钮）都先把这一屏记成当前屏
    const claim = (id: PaneId, el: HTMLElement): void => {
      el.addEventListener('pointerdown', () => deps.focus(id), true)
      el.addEventListener('focusin', () => deps.focus(id), true)
    }
    claim(MAIN_PANE, deps.main)
    this.claim = claim
    this.bindDrop()
  }

  private readonly claim: (id: PaneId, el: HTMLElement) => void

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

  render(root: SplitNode, focused: PaneId, info: (id: PaneId) => SplitPaneInfo | null): void {
    this.root = root
    const ids = paneIds(root)
    const { panes, dividers } = layoutOf(root)
    for (const id of [...this.panes.keys()]) {
      if (ids.includes(id)) continue
      this.panes.get(id)!.root.remove()
      this.panes.delete(id)
    }
    this.deps.stage.dataset.split = String(ids.length)
    for (const rect of panes) {
      const els = rect.id === MAIN_PANE ? null : this.ensurePane(rect.id)
      const el = els?.root ?? this.deps.main
      setGeometry(el, rect)
      if (ids.length > 1 && rect.id === focused) el.dataset.focused = '1'
      else delete el.dataset.focused
      const data = els ? info(rect.id) : null
      if (!els || !data) continue
      els.root.setAttribute('aria-label', data.title)
      els.back.hidden = !data.canBack && !data.canForward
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
      el.dataset.dir = d.dir
      el.setAttribute('aria-orientation', d.dir === 'row' ? 'vertical' : 'horizontal')
      setGeometry(el, { x: d.x, y: d.y, w: d.dir === 'row' ? 0 : d.length, h: d.dir === 'row' ? d.length : 0 })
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
    head.draggable = true
    const trail = document.createElement('div')
    trail.className = 'split-crumbs'
    trail.hidden = true
    const crumbs = createCrumbBar(trail, this.deps.crumbs)
    const button = (name: string, tip: string, run: (el: HTMLButtonElement) => void): HTMLButtonElement => {
      const el = document.createElement('button')
      el.type = 'button'
      el.className = 'topbar-btn'
      renderIcon(el, `lucide:${name}`, 'circle')
      el.dataset.tip = tip
      el.setAttribute('aria-label', tip)
      el.addEventListener('click', () => run(el))
      return el
    }
    const back = button('chevron-left', t('cmd.history.back'), () => this.deps.history(id, 'back'))
    const forward = button('chevron-right', t('cmd.history.forward'), () => this.deps.history(id, 'forward'))
    const more = button('ellipsis', t('ui.split.menu'), (el) => this.deps.menu(id, el))
    const close = button('x', t('ui.split.close'), () => this.deps.close(id))
    head.append(trail, back, forward, more, close)
    head.addEventListener('dragstart', (e) => {
      if (e.target instanceof Element && e.target.closest('button')) {
        e.preventDefault()
        return
      }
      this.deps.dragStart(id, e)
    })
    head.addEventListener('dragend', () => {
      this.hideZone()
      this.deps.dragEnd()
    })
    head.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.deps.menu(id, head)
    })
    const scroller = document.createElement('div')
    scroller.className = 'split-scroll'
    root.append(head, scroller)
    this.deps.stage.insertBefore(root, this.zone)
    this.claim(id, root)
    new ResizeObserver(() => crumbs.relayout()).observe(head)
    const els = { root, crumbs, back, forward, scroller }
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
      if (e.button !== 0) return
      e.preventDefault()
      el.setPointerCapture(e.pointerId)
      el.dataset.active = '1'
    })
    el.addEventListener('pointermove', (e) => {
      if (el.dataset.active !== '1') return
      const d = layoutOf(this.root).dividers.find((x) => x.path === path)
      if (!d) return
      const box = this.deps.stage.getBoundingClientRect()
      const at = d.dir === 'row' ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height
      this.deps.ratio(path, (at - d.from) / d.span)
    })
    const end = (): void => {
      delete el.dataset.active
    }
    el.addEventListener('pointerup', end)
    el.addEventListener('lostpointercapture', end)
    el.addEventListener('dblclick', () => this.deps.equalize())
    this.deps.stage.insertBefore(el, this.zone)
    this.dividers.set(path, el)
    return el
  }

  private hideZone(): void {
    this.zone.hidden = true
  }

  private hit(e: DragEvent): { pane: PaneId; side: SplitDrop; x: number; y: number; w: number; h: number } | null {
    const box = this.deps.stage.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0) return null
    const x = (e.clientX - box.left) / box.width
    const y = (e.clientY - box.top) / box.height
    const p = layoutOf(this.root).panes.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h)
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
