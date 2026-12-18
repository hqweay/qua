/**
 * 顶栏入口条：两段有序的叶子入口（左段贴左、右段贴右），一枚组（tray）也是一个按钮，
 * 点开在浮层里排同一组图标。条只负责几何、排序与拖拽落点，点击/菜单/改模型归装配层。
 *
 * 顶栏里只画图标（名字在提示与 aria-label 里）；块类入口若要彼此区分靠目标块自己的
 * 显式图标（见 `pin-bar-model.ts` 的槽小卡规则）。
 *
 * 窄了就收：放不下的入口隐藏，出现「更多」，点击由装配层打开溢出层
 * （同 tab 条的「全部页签」思路：不画滚动条、不压缩命中区）。
 */
import { DOCK_TRAY_PREFIX, parseCardInstanceId } from '../../core/views/dock.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { bindDropTarget, setDragPin } from '../../view/dnd.ts'
import { resolvePinDropSpot, type PinAlign, type PinDropSpot, type PinSpotItem } from './pin-bar-geometry.ts'
import { syncChildren } from '../../view/reconcile.ts'

export type { PinAlign, PinDropSpot }

export interface PinBarItem {
  id: string
  kind: 'cmd' | 'shortcut' | 'tray'
  align: PinAlign
  title: string
  icon: string
  missing?: boolean
  disabled?: boolean
}

export interface PinBarHandlers {
  activate: (id: string, e: MouseEvent) => void
  openTray: (id: string, el: HTMLElement) => void
  menu: (id: string, anchor: DOMRect, el: HTMLElement) => void
  add: (el: HTMLElement) => void
  more: (hiddenIds: readonly string[], el: HTMLElement) => void
  reorder: (draggedId: string, spot: PinDropSpot) => void
  dropCard: (cardId: string, spot: PinDropSpot) => void
}

interface PinBarState {
  handlers: PinBarHandlers
  items: Map<string, PinBarItem>
  hidden: string[]
}

const states = new WeakMap<HTMLElement, PinBarState>()
const wired = new WeakSet<HTMLElement>()
const buttons = new WeakMap<HTMLElement, Map<string, HTMLButtonElement>>()

function ensureWired(root: HTMLElement): void {
  if (wired.has(root)) return
  wired.add(root)
  root.addEventListener('dragleave', (e) => {
    const next = e.relatedTarget as Node | null
    if (next && root.contains(next)) return
    clearDropMarks(root)
  })
  root.addEventListener('drop', () => clearDropMarks(root))
  root.addEventListener('dragend', () => clearDropMarks(root))

  bindDropTarget(root, {
    kind: 'pin',
    targetId: () => null,
    accept: (id) => id !== '',
    hint: (_id, e) => {
      const spot = spotOf(root, e, _id)
      return spot.kind === 'into' ? t('ui.pin.groupHint') : t('ui.pin.moveHint')
    },
    mark: (id, e) => paintDropMarks(root, spotOf(root, e, id)),
    unmark: () => clearDropMarks(root),
    onDrop: (id, _target, e) => {
      const state = states.get(root)
      clearDropMarks(root)
      state?.handlers.reorder(id, spotOf(root, e, id))
    },
  })
  bindDropTarget(root, {
    kind: 'card',
    targetId: () => null,
    accept: (id) => id !== '',
    hint: (_id, e) => {
      const spot = spotOf(root, e, '')
      return spot.kind === 'into' ? t('ui.pin.groupHint') : t('ui.pin.dropHint')
    },
    mark: (_id, e) => paintDropMarks(root, spotOf(root, e, '')),
    unmark: () => clearDropMarks(root),
    onDrop: (id, _target, e) => {
      const state = states.get(root)
      clearDropMarks(root)
      state?.handlers.dropCard(id, spotOf(root, e, ''))
    },
  })
  new ResizeObserver(() => fit(root)).observe(root)
}

/** 可见的入口按钮（不含 +、更多与两侧之间的空白带） */
function itemButtons(root: HTMLElement): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll<HTMLButtonElement>(':scope > .pin-btn'))
}

/** 指针落在哪：落到组上＝进组；否则按 X 落在该区最近两项之间 */
function spotOf(root: HTMLElement, e: DragEvent, draggedId: string): PinDropSpot {
  const state = states.get(root)
  const instance = parseCardInstanceId(draggedId)
  const draggedKind =
    state?.items.get(draggedId)?.kind ??
    (instance?.key.startsWith(DOCK_TRAY_PREFIX) ? 'tray' : undefined)
  const items: PinSpotItem[] = []
  for (const el of itemButtons(root)) {
    if (el.hidden || (draggedId !== '' && el.dataset.pinId === draggedId)) continue
    const r = el.getBoundingClientRect()
    items.push({
      id: el.dataset.pinId ?? '',
      align: el.dataset.align === 'right' ? 'right' : 'left',
      tray: el.dataset.tray === '1',
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
    })
  }
  const gapEl = root.querySelector<HTMLElement>(':scope > .pin-gap')
  const gr = gapEl?.getBoundingClientRect() ?? null
  return resolvePinDropSpot({
    x: e.clientX,
    y: e.clientY,
    gap: gr ? { left: gr.left, right: gr.right } : null,
    items,
    ...(draggedKind ? { draggedKind } : {}),
  })
}

function placeDropCaret(root: HTMLElement, x: number): void {
  const caret = root.querySelector<HTMLElement>(':scope > .pin-drop-caret')
  if (!caret) return
  const max = Math.max(0, root.clientWidth - 2)
  const at = Math.max(0, Math.min(max, x))
  caret.hidden = false
  caret.style.transform = `translate3d(${CSS.px(at).toString()}, 0, 0)`
}

function clearDropMarks(root: HTMLElement): void {
  delete root.dataset.dropEnd
  const caret = root.querySelector<HTMLElement>(':scope > .pin-drop-caret')
  if (caret) caret.hidden = true
  for (const el of itemButtons(root)) {
    delete el.dataset.dropBefore
    delete el.dataset.dropAfter
    delete el.dataset.dropInto
  }
}

function paintDropMarks(root: HTMLElement, spot: PinDropSpot): void {
  clearDropMarks(root)
  if (spot.kind === 'into') {
    const el = root.querySelector<HTMLElement>(`.pin-btn[data-pin-id="${CSS.escape(spot.trayId)}"]`)
    if (el) el.dataset.dropInto = '1'
    return
  }
  if (spot.targetId === null) {
    root.dataset.dropEnd = spot.align
    placeDropCaret(root, spot.align === 'left' ? 0 : root.clientWidth - 2)
    return
  }
  const el = root.querySelector<HTMLElement>(`.pin-btn[data-pin-id="${CSS.escape(spot.targetId)}"]`)
  if (!el) return
  el.dataset[spot.place === 'before' ? 'dropBefore' : 'dropAfter'] = '1'
  const rootRect = root.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  placeDropCaret(root, (spot.place === 'before' ? r.left : r.right) - rootRect.left)
}

function paintButton(el: HTMLButtonElement, item: PinBarItem): void {
  el.dataset.pinId = item.id
  el.dataset.kind = item.kind
  el.dataset.align = item.align
  if (item.kind === 'tray') el.dataset.tray = '1'
  else delete el.dataset.tray
  if (item.missing) el.dataset.missing = '1'
  else delete el.dataset.missing
  if (item.disabled) el.setAttribute('aria-disabled', 'true')
  else el.removeAttribute('aria-disabled')
  el.setAttribute('aria-label', item.title)
  el.dataset.tip = item.title
  if (item.kind === 'tray') el.setAttribute('aria-haspopup', 'true')
  else el.removeAttribute('aria-haspopup')

  const icon = item.missing ? 'lucide:circle-help' : item.icon
  const iconEl = el.querySelector<HTMLElement>(':scope > .pin-btn-icon')
  if (iconEl && el.dataset.icon !== icon) {
    el.dataset.icon = icon
    renderIcon(iconEl, icon, 'circle-help', 'sm')
  }
}

function makeButton(root: HTMLElement): HTMLButtonElement {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = 'pin-btn topbar-btn'
  el.draggable = true
  const iconEl = document.createElement('span')
  iconEl.className = 'pin-btn-icon'
  el.appendChild(iconEl)
  el.addEventListener('click', (e) => {
    const state = states.get(root)
    const cur = state?.items.get(el.dataset.pinId ?? '')
    if (!state || !cur || cur.disabled) return
    if (cur.kind === 'tray') state.handlers.openTray(cur.id, el)
    else state.handlers.activate(cur.id, e)
  })
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    const state = states.get(root)
    const cur = state?.items.get(el.dataset.pinId ?? '')
    if (state && cur) state.handlers.menu(cur.id, el.getBoundingClientRect(), el)
  })
  el.addEventListener('dragstart', (e) => {
    const id = el.dataset.pinId ?? ''
    if (id === '') return
    el.dataset.dragging = '1'
    setDragPin(e.dataTransfer, id)
  })
  el.addEventListener('dragend', () => {
    delete el.dataset.dragging
    clearDropMarks(root)
  })
  return el
}

function fit(root: HTMLElement): void {
  const state = states.get(root)
  if (!state) return
  const addBtn = root.querySelector<HTMLButtonElement>(':scope > .pin-add')
  const moreBtn = root.querySelector<HTMLButtonElement>(':scope > .pin-more')
  if (!addBtn || !moreBtn) return
  const list = itemButtons(root)
  for (const el of list) el.hidden = false
  // 先露出来量宽：隐藏元素的 offsetWidth 是 0（会少留「更多」那一格）
  moreBtn.hidden = false
  const total = root.clientWidth
  if (total <= 0) return
  const gap = Number.parseFloat(getComputedStyle(root).columnGap) || 0
  const addW = addBtn.offsetWidth
  const moreW = moreBtn.offsetWidth
  const left = list.filter((el) => (el.dataset.align ?? 'left') === 'left')
  const right = list.filter((el) => el.dataset.align === 'right')
  const widthOf = (el: HTMLButtonElement): number => el.getBoundingClientRect().width
  const sumL = left.reduce((n, el) => n + widthOf(el), 0)
  const sumR = right.reduce((n, el) => n + widthOf(el), 0)
  // 子序列：左入口 + 更多（可选） + 左入口 + 空白带 + 右入口；add/more 在空白带左侧
  const allWidth = sumL + sumR + addW + gap * (left.length + right.length + 1)
  if (allWidth <= total + 0.5) {
    state.hidden = []
    moreBtn.hidden = true
    return
  }
  // 右段优先保（它贴右缘，是中段收窄时最不该消失的一列）
  let keepR = 0
  let used = addW + moreW + gap * 2 // add、more、空白带各自的一条间缝
  let sumKeepR = 0
  for (const el of right) {
    const w = widthOf(el)
    if (used + w + gap > total + 0.5) break
    used += w + gap
    sumKeepR += w
    keepR++
  }
  let keepL = 0
  for (const el of left) {
    const w = widthOf(el)
    if (used + w + gap > total + 0.5) break
    used += w + gap
    keepL++
  }
  const hidden: string[] = []
  for (let i = 0; i < left.length; i++) {
    if (i < keepL) continue
    const el = left[i]!
    el.hidden = true
    hidden.push(el.dataset.pinId ?? '')
  }
  for (let i = 0; i < right.length; i++) {
    if (i < keepR) continue
    const el = right[i]!
    el.hidden = true
    hidden.push(el.dataset.pinId ?? '')
  }
  state.hidden = hidden
  moreBtn.hidden = hidden.length === 0
  if (hidden.length === 0) {
    for (const el of list) el.hidden = false
    return
  }
  const label = t('ui.pin.more', { n: String(hidden.length) })
  moreBtn.dataset.tip = label
  moreBtn.setAttribute('aria-label', label)
}

export function renderPinBar(
  root: HTMLElement,
  items: readonly PinBarItem[],
  handlers: PinBarHandlers,
): void {
  ensureWired(root)
  const state: PinBarState = {
    handlers,
    items: new Map(items.map((it) => [it.id, it])),
    hidden: states.get(root)?.hidden ?? [],
  }
  states.set(root, state)

  let pool = buttons.get(root)
  if (!pool) {
    pool = new Map()
    buttons.set(root, pool)
  }
  for (const key of pool.keys()) if (!state.items.has(key)) pool.delete(key)

  let addBtn = root.querySelector<HTMLButtonElement>(':scope > .pin-add')
  if (!addBtn) {
    addBtn = document.createElement('button')
    addBtn.type = 'button'
    addBtn.className = 'pin-add topbar-btn'
    renderIcon(addBtn, 'lucide:plus', 'plus')
    addBtn.dataset.tip = t('ui.pin.add')
    addBtn.setAttribute('aria-label', t('ui.pin.add'))
    addBtn.addEventListener('click', () => states.get(root)?.handlers.add(addBtn!))
  }
  let moreBtn = root.querySelector<HTMLButtonElement>(':scope > .pin-more')
  if (!moreBtn) {
    moreBtn = document.createElement('button')
    moreBtn.type = 'button'
    moreBtn.className = 'pin-more topbar-btn'
    moreBtn.dataset.tip = t('ui.pin.more', { n: '0' })
    renderIcon(moreBtn, 'lucide:ellipsis', 'ellipsis')
    moreBtn.hidden = true
    moreBtn.addEventListener('click', () => {
      const cur = states.get(root)
      if (cur && cur.hidden.length > 0) cur.handlers.more(cur.hidden, moreBtn!)
    })
  }
  let gapEl = root.querySelector<HTMLElement>(':scope > .pin-gap')
  if (!gapEl) {
    gapEl = document.createElement('span')
    gapEl.className = 'pin-gap'
    gapEl.setAttribute('aria-hidden', 'true')
  }
  let caretEl = root.querySelector<HTMLElement>(':scope > .pin-drop-caret')
  if (!caretEl) {
    caretEl = document.createElement('span')
    caretEl.className = 'pin-drop-caret'
    caretEl.setAttribute('aria-hidden', 'true')
    caretEl.hidden = true
  }

  const desired: Node[] = []
  const left: Node[] = []
  const right: Node[] = []
  for (const item of items) {
    let el = pool.get(item.id)
    if (!el) {
      el = makeButton(root)
      pool.set(item.id, el)
    }
    paintButton(el, item)
    if (item.align === 'right') right.push(el)
    else left.push(el)
  }
  desired.push(...left, addBtn, moreBtn, gapEl, ...right, caretEl)
  syncChildren(root, desired)
  fit(root)
}

/** 分组浮层的图标排（浮层内容由装配层用 Layers.openPopover 提供宿主） */
export function renderPinGroup(
  host: HTMLElement,
  items: readonly PinBarItem[],
  title: string,
  onPick: (id: string) => void,
): void {
  host.classList.add('pin-group-popover')
  const grid = document.createElement('div')
  grid.className = 'pin-group-grid'
  grid.setAttribute('role', 'group')
  grid.setAttribute('aria-label', title)
  for (const item of items) {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = 'pin-group-btn'
    el.dataset.pinId = item.id
    el.dataset.tip = item.title
    el.setAttribute('aria-label', item.title)
    el.draggable = true
    const iconEl = document.createElement('span')
    iconEl.className = 'pin-btn-icon'
    renderIcon(iconEl, item.missing ? 'lucide:circle-help' : item.icon, 'circle-help', 'sm')
    el.appendChild(iconEl)
    if (item.missing) el.dataset.missing = '1'
    if (item.disabled) el.setAttribute('aria-disabled', 'true')
    el.addEventListener('click', (e) => {
      e.stopPropagation()
      onPick(item.id)
    })
    el.addEventListener('dragstart', (e) => {
      el.dataset.dragging = '1'
      setDragPin(e.dataTransfer, item.id)
    })
    el.addEventListener('dragend', () => {
      delete el.dataset.dragging
    })
    grid.appendChild(el)
  }
  host.replaceChildren(grid)
}
