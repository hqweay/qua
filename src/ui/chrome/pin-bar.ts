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
  /** 右上角的数字；0 或缺席不画 */
  count?: number
}

export interface PinBarHandlers {
  activate: (id: string, el: HTMLElement, e: MouseEvent) => void
  openTray: (id: string, el: HTMLElement) => void
  menu: (id: string, anchor: DOMRect, el: HTMLElement) => void
  add: (el: HTMLElement) => void
  more: (hiddenIds: readonly string[], el: HTMLElement) => void
  reorder: (draggedId: string, spot: PinDropSpot) => void
  dropCard: (cardId: string, spot: PinDropSpot) => void
}

/** 入口条渲染模式：红区/上行右端单段、下行左右两段；可配添加按钮图标 */
export interface PinBarOpts {
  split?: boolean
  /** 是否渲染添加按钮；缺省 true（红区/第二行显式关掉，不留占位、只靠第一行 `…` 或跨区拖入） */
  add?: boolean
  /** 添加按钮图标（缺省 lucide:plus；上行右端用 lucide:ellipsis 三点） */
  addIcon?: string
}

interface PinBarState {
  handlers: PinBarHandlers
  items: Map<string, PinBarItem>
  hidden: string[]
  split: boolean
  add: boolean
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
  let gap = gr ? { left: gr.left, right: gr.right } : null
  // 第二行没有 + 按钮后右段为空时整条命令条只剩左段宽；把最后一项右半区仍当作右段落点，
  // 这样拖到末尾仍能落到右段（助手星标左侧），与有右段项时的右缘语义一致。
  if (gap && items.length > 0 && !items.some((it) => it.align === 'right')) {
    const last = items.reduce((a, b) => (b.right > a.right ? b : a))
    gap = { left: last.left, right: Math.max(gr!.right, last.right) }
  }
  return resolvePinDropSpot({
    x: e.clientX,
    y: e.clientY,
    gap,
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
    // 下行命令条占满助手左侧整条后 root 左缘不再是图标簇左缘：空段落点线贴到实际插入处
    // （左段空、右段有按钮 ⇒ 落在右段前；整条空 ⇒ 落在靠右的图标簇尾），别画到窗口左缘。
    const anchor =
      spot.align === 'left'
        ? root.querySelector<HTMLElement>(
            ':scope > .pin-btn[data-align="right"]:not([hidden]), :scope > .pin-add:not([hidden]), :scope > .pin-more:not([hidden])',
          )
        : root.querySelector<HTMLElement>(':scope > .pin-add:not([hidden]), :scope > .pin-more:not([hidden])')
    placeDropCaret(root, anchor ? anchor.offsetLeft : root.clientWidth - 2)
    return
  }
  const el = root.querySelector<HTMLElement>(`.pin-btn[data-pin-id="${CSS.escape(spot.targetId)}"]`)
  if (!el) return
  el.dataset[spot.place === 'before' ? 'dropBefore' : 'dropAfter'] = '1'
  // 线是 root 的子元素（随顶栏 zoom 缩放），用 offsetLeft/offsetWidth 的本地 CSS 坐标；
  // getBoundingClientRect 是缩放后的视觉坐标，页面 zoom ≠ 100% 时会与 root.clientWidth 错位。
  placeDropCaret(root, spot.place === 'before' ? el.offsetLeft : el.offsetLeft + el.offsetWidth)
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
  if (item.count) el.dataset.count = item.count > 99 ? '99+' : String(item.count)
  else delete el.dataset.count
  el.setAttribute('aria-label', item.title)
  el.dataset.tip = item.title
  if (item.kind === 'tray') el.setAttribute('aria-haspopup', 'true')
  else el.removeAttribute('aria-haspopup')

  const icon = item.missing ? 'lucide:circle-help' : item.icon
  const iconEl = el.querySelector<HTMLElement>(':scope > .pin-btn-icon')
  if (iconEl && el.dataset.icon !== icon) {
    el.dataset.icon = icon
    // 入口条图标跟三档 token 走（同层级 md）；尺寸不靠容器整面覆盖，命中区由 .topbar-btn 给
    renderIcon(iconEl, icon, 'circle-help')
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
    else state.handlers.activate(cur.id, el, e)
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
  if (!moreBtn) return
  const list = itemButtons(root)
  for (const el of list) el.hidden = false
  // 先露出来量宽：隐藏元素的 offsetWidth 是 0（会少留「更多」那一格）
  moreBtn.hidden = false
  const total = root.clientWidth
  if (total <= 0) {
    // 抬头整行隐藏（非编辑面）时宽度为 0：不把刚才量宽时的全展开态留在 DOM 里
    const intended = new Set(state.hidden)
    for (const el of list) el.hidden = intended.has(el.dataset.pinId ?? '')
    moreBtn.hidden = state.hidden.length === 0
    return
  }
  const gap = Number.parseFloat(getComputedStyle(root).columnGap) || 0
  const addW = addBtn ? addBtn.offsetWidth : 0
  const addCount = addBtn ? 1 : 0
  const moreW = moreBtn.offsetWidth
  // root.clientWidth / offsetWidth / columnGap 都是顶栏本地 CSS 坐标（顶栏用反向 zoom 抵消页面缩放）；
  // 按钮宽度必须同单位，不能用 getBoundingClientRect().width（缩放后视觉宽），否则页面 zoom≠100% 时误判溢出。
  const widthOf = (el: HTMLButtonElement): number => el.offsetWidth
  const hidden: string[] = []
  const hide = (el: HTMLButtonElement): void => {
    el.hidden = true
    hidden.push(el.dataset.pinId ?? '')
  }
  if (!state.split) {
    // 红区单段：只渲染入口（有 add 时含添加）；放不下时保前缀并收进「更多」，没有空白带可落右段
    const sum = list.reduce((n, el) => n + widthOf(el), 0)
    const allGaps = Math.max(0, list.length + addCount - 1)
    if (sum + addW + gap * allGaps <= total + 0.5) {
      state.hidden = []
      moreBtn.hidden = true
      return
    }
    let keep = 0
    let sumKeep = 0
    for (const el of list) {
      const w = widthOf(el)
      // 可见顺序：保留的前缀项 +（可选 add）+ 更多；缝数 = keep + addCount
      if (sumKeep + w + addW + moreW + gap * (keep + 1 + addCount) > total + 0.5) break
      sumKeep += w
      keep++
    }
    for (let i = 0; i < list.length; i++) if (i >= keep) hide(list[i]!)
    state.hidden = hidden
    moreBtn.hidden = hidden.length === 0
    if (hidden.length > 0) {
      const label = t('ui.pin.more', { n: String(hidden.length) })
      moreBtn.dataset.tip = label
      moreBtn.setAttribute('aria-label', label)
    }
    return
  }
  const left = list.filter((el) => (el.dataset.align ?? 'left') === 'left')
  const right = list.filter((el) => el.dataset.align === 'right')
  const sumL = left.reduce((n, el) => n + widthOf(el), 0)
  const sumR = right.reduce((n, el) => n + widthOf(el), 0)
  // 子序列：左入口 + 空白带 + 右入口 +（可选 add）+ 更多
  const allWidth = sumL + sumR + addW + gap * (left.length + right.length + addCount)
  if (allWidth <= total + 0.5) {
    state.hidden = []
    moreBtn.hidden = true
    return
  }
  // 右段优先保（它贴右缘，是中段收窄时最不该消失的一列）
  let keepR = 0
  let used = addW + moreW + gap * (1 + addCount) // 空白带、可选 add、更多彼此的间缝
  for (const el of right) {
    const w = widthOf(el)
    if (used + w + gap > total + 0.5) break
    used += w + gap
    keepR++
  }
  let keepL = 0
  for (const el of left) {
    const w = widthOf(el)
    if (used + w + gap > total + 0.5) break
    used += w + gap
    keepL++
  }
  for (let i = 0; i < left.length; i++) if (i >= keepL) hide(left[i]!)
  for (let i = 0; i < right.length; i++) if (i >= keepR) hide(right[i]!)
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
  opts: PinBarOpts = {},
): void {
  ensureWired(root)
  const split = opts.split !== false
  const showAdd = opts.add !== false
  const state: PinBarState = {
    handlers,
    items: new Map(items.map((it) => [it.id, it])),
    hidden: states.get(root)?.hidden ?? [],
    split,
    add: showAdd,
  }
  states.set(root, state)

  let pool = buttons.get(root)
  if (!pool) {
    pool = new Map()
    buttons.set(root, pool)
  }
  for (const key of pool.keys()) if (!state.items.has(key)) pool.delete(key)

  let addBtn = root.querySelector<HTMLButtonElement>(':scope > .pin-add')
  if (showAdd && !addBtn) {
    addBtn = document.createElement('button')
    addBtn.type = 'button'
    addBtn.className = 'pin-add topbar-btn'
    addBtn.dataset.tip = t('ui.pin.add')
    addBtn.setAttribute('aria-label', t('ui.pin.add'))
    addBtn.addEventListener('click', () => states.get(root)?.handlers.add(addBtn!))
  }
  if (!showAdd && addBtn) {
    addBtn.remove()
    addBtn = null
  }
  if (addBtn) {
    const icon = opts.addIcon ?? 'lucide:plus'
    const fallback = icon === 'lucide:ellipsis' ? 'ellipsis' : 'plus'
    if (addBtn.dataset.icon !== icon) {
      addBtn.dataset.icon = icon
      renderIcon(addBtn, icon, fallback)
    }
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
  if (split && !gapEl) {
    gapEl = document.createElement('span')
    gapEl.className = 'pin-gap'
    gapEl.setAttribute('aria-hidden', 'true')
  }
  if (!split && gapEl) {
    gapEl.remove()
    gapEl = null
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
    if (split && item.align === 'right') right.push(el)
    else left.push(el)
  }
  if (split) {
    desired.push(...left, gapEl!, ...right, ...(addBtn ? [addBtn] : []), moreBtn, caretEl)
  } else {
    desired.push(...left, ...(addBtn ? [addBtn] : []), moreBtn, caretEl)
  }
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
