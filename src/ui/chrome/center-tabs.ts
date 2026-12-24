/**
 * 顶栏的页签：**能放得下就平铺，放不下的收进集合**。
 *
 * 顶栏中段有确定的宽度，tab 集合却没有上限：全平铺 ⇒ 名字一长／数量一多就挤到
 * 要横向滚；全收成一个数字 ⇒ 明明放得下的几屏也不让人直接点，白白空着一大段。
 * ⇒ 按可用宽度自然平铺，溢出部分交给「全部页签」集合入口（`Layers`，qua 里
 * 「从集合里选一项」的统一组件），两端用渐隐说明还有内容。
 *
 * ⚠️ **同一个块不会有多张 tab**：状态层按视图去重（`openInNewTab`／`newTab`），
 *    所以这里不需要合并同名、编号「第 N 屏」之类的显示层补丁。
 *
 * 它是**纯 UI**：tab 的状态全在装配层。所有 tab 都留在 DOM 里（可聚焦、可数），
 * 裁切只改渐隐与滚动位置，不删节点。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { TabRoom } from './tab-room.ts'

export interface CenterTabInfo {
  id: string
  title: string
  /** 状态层算好的真实块标／表面图标（UI 只负责画） */
  icon: string
  active: boolean
  pinned?: boolean
  /** 分屏时露在别的面板里（不是键盘所在那一屏） */
  shown?: boolean
}

export interface CenterTabsHandlers {
  activate: (id: string) => void
  close: (id: string) => void
  create: () => void
  /** 右键这张页签：装配层在它上面开对象菜单（批量关闭/钉住/复制） */
  openMenu?: (id: string, el: HTMLElement) => void
  /** 双击页签标题：装配层打开重命名浮层（与右键菜单同一入口） */
  rename?: (id: string, el: HTMLElement) => void
  /** 拖动页签排序：只把状态层唯一顺序改掉（before/after 目标页签） */
  reorder?: (draggedId: string, targetId: string, place: 'before' | 'after') => void
  /** 打开「全部页签」集合（装配层用 Layers 列出，回调回来 activate） */
  openList: (trigger: HTMLElement) => void
}

/** 根容器只接一次滚动/尺寸监听 */
const wired = new WeakSet<HTMLElement>()
/** 行只装一次监听；回调读下面这份最新规格，不指着上一帧的 tab */
const rowWired = new WeakSet<HTMLElement>()
type RowSpec = { id: string; active: boolean; handlers: CenterTabsHandlers }
const rowSpecs = new WeakMap<HTMLElement, RowSpec>()
const pulseTimers = new WeakMap<HTMLElement, number>()
let draggedTabId: string | null = null

/** 正在拖的页签 id（舞台的分屏落区与页签条的拖排共用这一份） */
export function draggedCenterTab(): string | null {
  return draggedTabId
}
/** 从别处拖起一张页签（副面板抬头）：登记之后，页签条与舞台都照常接 */
export function setDraggedCenterTab(id: string | null): void {
  if (id === null) endDrag()
  else draggedTabId = id
}

function clearDropMarks(root: HTMLElement): void {
  for (const row of root.querySelectorAll<HTMLElement>('.center-tab')) {
    delete row.dataset.dropBefore
    delete row.dataset.dropAfter
  }
}

/** 去重命中当前屏：闪一下那张 tab，让「+」不是看起来没反应 */
function pulseActive(root: HTMLElement): void {
  const active = root.querySelector<HTMLElement>('.center-tab[data-active="1"]')
  if (!active) return
  const prev = pulseTimers.get(root)
  if (prev !== undefined) window.clearTimeout(prev)
  active.dataset.pulse = '1'
  pulseTimers.set(
    root,
    window.setTimeout(() => {
      delete active.dataset.pulse
      pulseTimers.delete(root)
    }, 280),
  )
}

/** 哪一侧还有没露出来的 tab：渐隐代替滚动条，不占高度 */
const isVertical = (root: HTMLElement): boolean => root.dataset.orient === 'v'

function paintFade(root: HTMLElement): void {
  const [size, view, at] = isVertical(root)
    ? [root.scrollHeight, root.clientHeight, root.scrollTop]
    : [root.scrollWidth, root.clientWidth, root.scrollLeft]
  if (size <= view + 1) {
    delete root.dataset.fade
    return
  }
  const atStart = at <= 1
  const atEnd = at + view >= size - 1
  root.dataset.fade = atStart && atEnd ? 'none' : atStart ? 'end' : atEnd ? 'start' : 'both'
}

/** 当前屏永远要完整露出来；窗口变窄后被裁到边上就把它滚回来 */
function fitToActive(root: HTMLElement): void {
  const active = root.querySelector<HTMLElement>('.center-tab[data-active="1"]')
  if (isVertical(root)) {
    if (active) {
      const a = active.getBoundingClientRect()
      const s = root.getBoundingClientRect()
      if (a.top < s.top) root.scrollTop -= s.top - a.top
      else if (a.bottom > s.bottom) root.scrollTop += a.bottom - s.bottom
    }
    paintFade(root)
    return
  }
  if (active) {
    const a = active.getBoundingClientRect()
    const s = root.getBoundingClientRect()
    if (a.left < s.left) root.scrollLeft -= s.left - a.left
    else if (a.right > s.right) root.scrollLeft += a.right - s.right
    // 当前屏是最后一张时把紧跟其右的 `+` 一起带进视口，否则条尾只露 tab、新建按钮被裁掉
    const add = active.nextElementSibling
    if (add instanceof HTMLElement && add.classList.contains('center-tab-add')) {
      const ar = add.getBoundingClientRect()
      const sr = root.getBoundingClientRect()
      if (ar.right > sr.right) root.scrollLeft += ar.right - sr.right
    }
  }
  paintFade(root)
}

let room: { root: HTMLElement; id: string; at: TabRoom } | null = null

function roomOf(root: HTMLElement, id: string): TabRoom | null {
  if (room?.root === root && room.id === id) return room.at
  room?.at.finish()
  const at = TabRoom.open(root, id, isVertical(root))
  room = at && { root, id, at }
  return at
}

function endDrag(el?: HTMLElement): void {
  draggedTabId = null
  room?.at.finish()
  room = null
  if (!el) return
  delete el.dataset.dragging
  if (el.parentElement) clearDropMarks(el.parentElement)
}

/** 减弱动态时没有让位：指针压着谁，就在谁的那一侧画插入线 */
function lineTarget(root: HTMLElement, e: DragEvent): { id: string; place: 'before' | 'after'; el: HTMLElement } | null {
  const el = e.target instanceof Element ? e.target.closest<HTMLElement>('.center-tab') : null
  if (!el?.dataset.tabId || el.dataset.tabId === draggedTabId) return null
  const r = el.getBoundingClientRect()
  const before = isVertical(root) ? e.clientY < r.top + r.height / 2 : e.clientX < r.left + r.width / 2
  return { id: el.dataset.tabId, place: before ? 'before' : 'after', el }
}

/** 页签拖动排序：接在条上而不是每张页签上——页签让开以后，指针底下常常是空位 */
function wireReorder(root: HTMLElement): void {
  const reorder = (): CenterTabsHandlers['reorder'] => {
    const any = root.querySelector<HTMLElement>('.center-tab')
    return any ? rowSpecs.get(any)?.handlers.reorder : undefined
  }
  root.addEventListener('dragover', (e) => {
    if (!draggedTabId || !reorder()) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    const at = roomOf(root, draggedTabId)
    if (at) return at.aim(e)
    clearDropMarks(root)
    const line = lineTarget(root, e)
    if (line) line.el.dataset[line.place === 'before' ? 'dropBefore' : 'dropAfter'] = '1'
  })
  root.addEventListener('dragleave', (e) => {
    if (e.relatedTarget instanceof Node && root.contains(e.relatedTarget)) return
    if (room?.root === root) room.at.release()
    clearDropMarks(root)
  })
  root.addEventListener('drop', (e) => {
    const from = draggedTabId
    const run = reorder()
    if (!from || !run) return
    e.preventDefault()
    const at = roomOf(root, from)
    const to = at ? at.target() : lineTarget(root, e)
    draggedTabId = null
    room = null
    clearDropMarks(root)
    const apply = (): void => {
      if (to) run(from, to.id, to.place)
    }
    if (at) at.finish(apply, e)
    else apply()
  })
}

function ensureWired(root: HTMLElement): void {
  if (wired.has(root)) return
  wired.add(root)
  wireReorder(root)
  root.onscroll = () => paintFade(root)
  // 窗口变窄／侧槽宽度变化都会改这条的可用宽度；只观察元素自身
  new ResizeObserver(() => fitToActive(root)).observe(root)
}

/** 就地更新一行（只写真的变了的那格）；监听只在造行时装一次 */
function syncRow(el: HTMLElement, tab: CenterTabInfo, handlers: CenterTabsHandlers): void {
  el.dataset.tabId = tab.id
  el.dataset.active = tab.active ? '1' : '0'
  el.dataset.pinned = tab.pinned === true ? '1' : '0'
  if (tab.shown === true) el.dataset.shown = '1'
  else delete el.dataset.shown
  el.setAttribute('aria-selected', String(tab.active))
  el.tabIndex = tab.active ? 0 : -1
  if (el.dataset.tip !== tab.title) el.dataset.tip = tab.title
  if (el.getAttribute('aria-label') !== tab.title) el.setAttribute('aria-label', tab.title)
  const label = el.querySelector<HTMLElement>('.center-tab-title')
  if (label && label.textContent !== tab.title) label.textContent = tab.title
  const icon = el.querySelector<HTMLElement>('.center-tab-icon')
  if (icon && icon.dataset.icon !== tab.icon) renderIcon(icon, tab.icon, 'file')
  rowSpecs.set(el, { id: tab.id, active: tab.active, handlers })
  if (rowWired.has(el)) return
  rowWired.add(el)
  el.draggable = true
  el.addEventListener('click', () => {
    // 已经是当前屏就别再切一次（重复 activate 会白写一次历史）
    const spec = rowSpecs.get(el)
    if (spec && !spec.active) spec.handlers.activate(spec.id)
  })
  label?.addEventListener('dblclick', (e) => {
    const spec = rowSpecs.get(el)
    if (!spec?.handlers.rename) return
    e.preventDefault()
    e.stopPropagation()
    spec.handlers.rename(spec.id, el)
  })
  const close = el.querySelector<HTMLButtonElement>('.center-tab-close')!
  close.addEventListener('click', (e) => {
    e.stopPropagation()
    const spec = rowSpecs.get(el)
    if (spec) spec.handlers.close(spec.id)
  })
  // 右键：开这张页签的对象菜单（装配层）；没有装配回调就不拦原生右键
  el.addEventListener('contextmenu', (e) => {
    const spec = rowSpecs.get(el)
    if (!spec?.handlers.openMenu) return
    e.preventDefault()
    spec.handlers.openMenu(spec.id, el)
  })
  // 中键关闭（浏览器肌肉记忆）；钉住的页签不认这个手势——它认显式菜单关闭，不认顺手一击
  el.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return
    const spec = rowSpecs.get(el)
    if (spec && el.dataset.pinned !== '1') spec.handlers.close(spec.id)
  })
  // 页签拖动排序：原生 HTML5 DnD（顶部按钮都在 no-drag 区，事件能正常起）
  el.addEventListener('dragstart', (e) => {
    if (e.target instanceof Element && e.target.closest('.center-tab-close')) {
      e.preventDefault()
      return
    }
    const spec = rowSpecs.get(el)
    if (!spec) return
    draggedTabId = spec.id
    el.dataset.dragging = '1'
    // 拖动中被关掉的那张收不到自己的 dragend 冒泡，挂在 window 上才一定收场
    window.addEventListener('dragend', () => endDrag(el), { once: true, capture: true })
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', spec.id)
    }
  })
}

function makeRow(tab: CenterTabInfo, handlers: CenterTabsHandlers): HTMLElement {
  const el = document.createElement('div')
  el.className = 'center-tab'
  el.setAttribute('role', 'tab')
  const lead = document.createElement('span')
  lead.className = 'center-tab-lead'
  const icon = document.createElement('span')
  icon.className = 'center-tab-icon'
  icon.setAttribute('aria-hidden', 'true')
  const pin = document.createElement('span')
  pin.className = 'center-tab-pin'
  pin.setAttribute('aria-hidden', 'true')
  renderIcon(pin, 'lucide:pin', 'pin')
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'center-tab-close'
  close.dataset.tip = t('ui.tabs.close')
  close.setAttribute('aria-label', t('ui.tabs.close'))
  renderIcon(close, 'lucide:x', 'x')
  lead.append(icon, pin, close)
  const label = document.createElement('span')
  label.className = 'center-tab-title ui-ellipsis'
  el.append(lead, label)
  syncRow(el, tab, handlers)
  return el
}

export function renderCenterTabs(
  root: HTMLElement,
  tabs: readonly CenterTabInfo[],
  handlers: CenterTabsHandlers,
  addEl: HTMLButtonElement,
  listEl: HTMLButtonElement,
): void {
  // 按 tab id 对账：同一张 tab 留在原位、只更新变的格；整片 replaceChildren 会让
  // hover 的 × 从透明重淡一遍（关最后一张时连续两次 emit ⇒ 用户看到闪几下）。
  const existing = new Map<string, HTMLElement>()
  for (const el of Array.from(root.children)) {
    if (el instanceof HTMLElement && el.dataset.tabId) existing.set(el.dataset.tabId, el)
  }
  let cursor: ChildNode | null = root.firstChild
  for (const tab of tabs) {
    let el = existing.get(tab.id)
    if (el) syncRow(el, tab, handlers)
    else {
      el = makeRow(tab, handlers)
      existing.set(tab.id, el)
    }
    // 相同节点停在文档里；只有新增/换序才 insertBefore（摘挂即闪，不能省）
    if (el === cursor) cursor = cursor.nextSibling
    else root.insertBefore(el, cursor)
  }
  while (cursor) {
    const next = cursor.nextSibling
    if (cursor !== addEl) cursor.remove()
    cursor = next
  }
  // `+` 永远排在最后一张 tab 之后；没有 tab 时它就是条内第一颗（落在条首）
  if (root.lastChild !== addEl) root.appendChild(addEl)

  // `+` 与集合入口都是静态节点：每次重画只覆盖文案/回调，不累积监听；图标只画一次，免得整条 emit 重造 SVG
  if (addEl.dataset.icon !== 'lucide:plus') renderIcon(addEl, 'lucide:plus', 'plus')
  // 竖排里「新建」是清单的一行、带字；横排由样式收成一枚图标
  let addLabel = addEl.querySelector<HTMLElement>('.center-tab-add-label')
  if (!addLabel) {
    addLabel = document.createElement('span')
    addLabel.className = 'center-tab-add-label ui-ellipsis'
    // 文案随语言走，而换语言会整窗重载：只写这一次，重画不碰条内节点
    addLabel.textContent = t('ui.tabs.new')
    addEl.appendChild(addLabel)
  }
  addEl.dataset.tip = t('ui.tabs.new')
  addEl.setAttribute('aria-label', t('ui.tabs.new'))
  addEl.onclick = () => {
    // 命令照常返回 handled（⌘T 不能被当成没处理、把按键放给浏览器）；
    // 这里只读画出来的结果：张数与当前屏都没变 ⇒ 去重命中，闪一下作答复
    const before = {
      n: root.querySelectorAll('.center-tab').length,
      active: root.querySelector<HTMLElement>('.center-tab[data-active="1"]')?.dataset.tabId ?? '',
    }
    handlers.create()
    const after = {
      n: root.querySelectorAll('.center-tab').length,
      active: root.querySelector<HTMLElement>('.center-tab[data-active="1"]')?.dataset.tabId ?? '',
    }
    if (after.n === before.n && after.active === before.active) pulseActive(root)
  }

  listEl.textContent = String(tabs.length)
  listEl.dataset.tip = t('ui.tabs.all', { n: tabs.length })
  listEl.setAttribute('aria-label', t('ui.tabs.all', { n: tabs.length }))
  // 只有一屏时不需要集合入口（不为一屏加一颗没用的按钮）
  listEl.hidden = tabs.length <= 1
  listEl.onclick = () => handlers.openList(listEl)

  ensureWired(root)
  fitToActive(root)
}
