/**
 * Side-slot tab strip: compact capsule tabs in front of a stack per tab.
 *
 * The strip is a view of state owned by the caller. Repaints are frequent, so
 * tab nodes are reused by id and every listener is attached exactly once;
 * callbacks are looked up at event time instead of captured from the first render.
 *
 * Leading icon + title, with the icon slot swapping to close on hover
 * (same family as `.center-tab`); focus alone never pins the close × in view.
 * The model decides closable/renamable/droppable so the virtual right-slot
 * assistant tab never needs special cases here.
 */
import { t } from '../../core/infra/msg.ts'
import type { SlotTabKind, SlotTabModel } from '../../core/views/slot-tabs.ts'
import { bindDropTarget, DOCK_TAB_MIME, hasDockTabPayload } from '../../view/dnd.ts'
import { renderIcon } from '../../view/icons.ts'

export interface SlotTabsHandlers {
  activate(id: string): void
  /** `+` 打开「添加面板」菜单；触发器用于锚定与再点收起 */
  create(trigger: HTMLElement): void
  close(id: string): void
  /** 请求改名：装配层弹共享页签重命名浮层，锚在这张页签上 */
  rename(id: string, anchor: HTMLElement, current: string, placeholder: string): void
  dropCard(tabId: string, cardId: string): void
  /** 拖动页签排序/跨侧移动：sourceSide 是拖起页签所在槽，place 相对目标页签 */
  reorderTab?(sourceSide: string, sourceTabId: string, targetTabId: string, place: 'before' | 'after'): void
}

interface TabDragPayload {
  id: string
  side: string
}

function parseTabDragPayload(raw: string): TabDragPayload | null {
  if (raw === '') return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const o = parsed as Record<string, unknown>
    if (typeof o.id !== 'string' || o.id === '') return null
    return { id: o.id, side: typeof o.side === 'string' ? o.side : '' }
  } catch {
    return null
  }
}

function clearTabDropMarks(root: HTMLElement): void {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('.dock-tab[data-tab-drop]'))) {
    delete el.dataset.tabDrop
  }
}

const boundTabs = new WeakSet<HTMLElement>()
const handlersOf = new WeakMap<HTMLElement, SlotTabsHandlers>()
/**
 * 上一次画出的当前页签 id。只有它变了才把视口滚过去——
 * 别的重画（点卡、改字、切卡）不能把用户手动横向滚动的位置抢回去。
 */
const lastActive = new WeakMap<HTMLElement, string>()
/** 当前拖起的是不是右槽虚拟助手页签（它只在右槽，不能跨到左槽） */
let draggedAssistantTab = false

/**
 * 页签**面上**的字：用户起过名就用它；没名字的只留序号。
 *
 * 为什么不是「未命名标签」：几个无名页签并排时读者需要能分开它们，
 * 而且「标签」已经是库里真正的 tag 实体——同一视野里一个词只能指一件事。
 * 也不写「页签 N」：窄槽里几张 tab 会把它截成「页…」，序号反而读不到；
 * 完整名与「双击改名」一起放在 hover 提示和 aria-label 里。
 */
function displayTitle(title: string, ordinal?: number): string {
  const text = title.trim()
  if (text !== '') return text
  return ordinal === undefined ? t('ui.dock.tabUntitled') : String(ordinal)
}

/** 完整页签名：面上的序号只是缩写，提示与读屏仍要说清它是「页签 N」。 */
function fullTitle(title: string, ordinal?: number): string {
  const text = title.trim()
  if (text !== '') return text
  return ordinal === undefined ? t('ui.dock.tabUntitled') : t('ui.dock.tabUntitledN', { n: String(ordinal) })
}

function iconButton(className: string, label: string, icon: string, fallback: 'plus' | 'x'): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = className
  btn.dataset.tip = label
  btn.setAttribute('aria-label', label)
  renderIcon(btn, icon, fallback, 'sm')
  return btn
}

function beginRename(root: HTMLElement, tabEl: HTMLElement, id: string): void {
  const current = tabEl.dataset.title ?? ''
  const ordinal = Number(tabEl.dataset.ordinal ?? '') || undefined
  // 无名页签改名时，输入框留一句默认名占位（「页签 2」）——否则空的输入框读作「名字丢了」
  handlersOf.get(root)?.rename(id, tabEl, current, fullTitle('', ordinal))
}

function bindTab(root: HTMLElement, tabEl: HTMLElement, id: string, kind: SlotTabKind): void {
  if (boundTabs.has(tabEl) || tabEl.dataset.tabBound === '1') return
  boundTabs.add(tabEl)
  tabEl.dataset.tabBound = '1'
  const title = tabEl.querySelector<HTMLElement>(':scope > .dock-tab-title')
  const close = tabEl.querySelector<HTMLButtonElement>(':scope > .dock-tab-lead > .dock-tab-close')
  if (!title || !close) return

  tabEl.addEventListener('click', (e) => {
    const target = e.target as Element
    if (target.closest('.dock-tab-close')) return
    handlersOf.get(root)?.activate(id)
  })
  tabEl.addEventListener('keydown', (e) => {
    if (e.target !== tabEl || (e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    handlersOf.get(root)?.activate(id)
  })
  if (kind !== 'assistant') {
    title.addEventListener('dblclick', (e) => {
      e.preventDefault()
      e.stopPropagation()
      beginRename(root, tabEl, id)
    })
    bindDropTarget(tabEl, {
      kind: 'card',
      effect: 'move', // 载荷只许 move；同侧复制一份摆放是落手处做的事
      targetId: () => id,
      accept: () => true,
      hint: () => t('ui.dock.tabDropCard'),
      onDrop: (cardId) => handlersOf.get(root)?.dropCard(id, cardId),
    })
  }
  tabEl.draggable = true
  tabEl.addEventListener('dragstart', (e) => {
    const targetEl = e.target instanceof Element ? e.target : null
    if (targetEl?.closest('.dock-tab-close')) {
      e.preventDefault()
      return
    }
    const tabId = tabEl.dataset.tabId ?? id
    if (!tabId || !e.dataTransfer) return
    e.stopPropagation()
    draggedAssistantTab = kind === 'assistant'
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData(DOCK_TAB_MIME, JSON.stringify({
      id: tabId,
      side: root.dataset.dockSide ?? '',
    } satisfies TabDragPayload))
    e.dataTransfer.setData('text/plain', tabEl.dataset.title || tabId)
    tabEl.dataset.dragging = '1'
  })
  tabEl.addEventListener('dragend', () => {
    draggedAssistantTab = false
    delete tabEl.dataset.dragging
    clearTabDropMarks(root)
  })
  tabEl.addEventListener('dragover', (e) => {
    if (!hasDockTabPayload(e.dataTransfer)) return
    // 助手虚拟页签只在右槽；往左槽拖不给落点，避免看起来能移过去却静默失败
    if (draggedAssistantTab && (root.dataset.dockSide ?? '') !== 'right') return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    const rect = tabEl.getBoundingClientRect()
    const place = e.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
    if (tabEl.dataset.tabDrop !== place) {
      clearTabDropMarks(root)
      tabEl.dataset.tabDrop = place
    }
  })
  tabEl.addEventListener('dragleave', (e) => {
    const next = e.relatedTarget
    if (next instanceof Node && tabEl.contains(next)) return
    delete tabEl.dataset.tabDrop
  })
  tabEl.addEventListener('drop', (e) => {
    if (!hasDockTabPayload(e.dataTransfer)) return
    if (draggedAssistantTab && (root.dataset.dockSide ?? '') !== 'right') return
    e.preventDefault()
    e.stopImmediatePropagation()
    const payload = parseTabDragPayload(e.dataTransfer?.getData(DOCK_TAB_MIME) ?? '')
    const drop = tabEl.dataset.tabDrop
    const place: 'before' | 'after' = drop === 'before' || drop === 'after' ? drop : 'before'
    clearTabDropMarks(root)
    if (!payload) return
    handlersOf.get(root)?.reorderTab?.(payload.side, payload.id, tabEl.dataset.tabId ?? id, place)
  })
  close.addEventListener('click', (e) => {
    e.stopPropagation()
    handlersOf.get(root)?.close(id)
  })
}

function createTab(root: HTMLElement, id: string, kind: SlotTabKind): HTMLElement {
  const el = document.createElement('div')
  el.className = 'dock-tab'
  el.dataset.tabId = id
  el.dataset.tabKind = kind
  el.setAttribute('role', 'tab')
  el.tabIndex = 0
  const lead = document.createElement('span')
  lead.className = 'dock-tab-lead'
  const icon = document.createElement('span')
  icon.className = 'dock-tab-icon'
  icon.setAttribute('aria-hidden', 'true')
  const close = iconButton('dock-tab-close', t('ui.dock.tabClose'), 'lucide:x', 'x')
  lead.append(icon, close)
  const title = document.createElement('span')
  title.className = 'dock-tab-title ui-ellipsis'
  title.dataset.tip = t('ui.dock.tabRename')
  el.append(lead, title)
  bindTab(root, el, id, kind)
  return el
}

function paintTab(el: HTMLElement, tab: SlotTabModel, ordinal?: number): void {
  el.dataset.tabId = tab.id
  el.dataset.tabKind = tab.kind
  el.dataset.title = tab.title
  if (ordinal === undefined) delete el.dataset.ordinal
  else el.dataset.ordinal = String(ordinal)
  el.dataset.closable = tab.closable ? '1' : '0'
  if (tab.active) el.dataset.active = '1'
  else delete el.dataset.active
  el.setAttribute('aria-selected', tab.active ? 'true' : 'false')
  const full = fullTitle(tab.title, ordinal)
  el.setAttribute('aria-label', full)
  const tip = tab.kind === 'assistant' ? full : `${full} · ${t('ui.dock.tabRename')}`
  if (el.dataset.tip !== tip) el.dataset.tip = tip
  const icon = el.querySelector<HTMLElement>(':scope > .dock-tab-lead > .dock-tab-icon')
  if (icon && icon.dataset.icon !== tab.icon) {
    renderIcon(icon, tab.icon, tab.kind === 'assistant' ? 'sparkles' : 'file-text', 'sm')
  }
  const title = el.querySelector<HTMLElement>(':scope > .dock-tab-title')
  if (title) {
    const text = displayTitle(tab.title, ordinal)
    if (title.textContent !== text) title.textContent = text
    if (title.dataset.tip !== tip) title.dataset.tip = tip
  }
  const close = el.querySelector<HTMLButtonElement>(':scope > .dock-tab-lead > .dock-tab-close')
  if (close) {
    const label = tab.kind === 'assistant' ? t('ui.ai.batch.collapse') : t('ui.dock.tabClose')
    if (close.dataset.tip !== label) close.dataset.tip = label
    close.setAttribute('aria-label', label)
  }
}

/** Paint the whole strip, keeping one node per tab id and stable listeners. */
export function renderSlotTabs(
  root: HTMLElement,
  tabs: readonly SlotTabModel[],
  handlers: SlotTabsHandlers,
): void {
  handlersOf.set(root, handlers)
  root.classList.add('dock-tabs')
  // 只有一个普通页签时没有「关闭」这个动作（状态层也拒绝关掉最后一张）：
  // 助手虚拟页签不计入普通页签张数，单独按自身 active 决定可关。
  const cardsCount = tabs.reduce((n, tab) => n + (tab.kind === 'assistant' ? 0 : 1), 0)
  root.dataset.single = cardsCount <= 1 ? '1' : '0'

  /*
   * 横向滚动只发生在 tab 视口里：`+` 是槽的入口，不能跟着最后一次滚动滚出视口。
   * 视口 `flex: 0 1 auto` ⇒ 少 tab 时 `+` 紧跟最后一张，多 tab 时视口收缩、`+` 留在右缘。
   */
  let view = root.querySelector<HTMLElement>(':scope > .dock-tabs-view')
  if (!view) {
    const created = document.createElement('div')
    created.className = 'dock-tabs-view'
    // 旧 DOM（视口还不存在时）里 tab 直接挂在 root 下：先收进视口，再插到最前
    for (const child of Array.from(root.children)) {
      if (child instanceof HTMLElement && child.classList.contains('dock-tab')) created.appendChild(child)
    }
    root.insertBefore(created, root.firstChild)
    view = created
  }
  const viewEl = view
  viewEl.setAttribute('role', 'tablist')
  root.removeAttribute('role')

  let add = root.querySelector<HTMLButtonElement>(':scope > .dock-tab-add')
  if (!add) {
    add = iconButton('dock-tab-add', t('ui.dock.addPanel'), 'lucide:plus', 'plus')
    root.appendChild(add)
  } else if (add.previousElementSibling !== viewEl) {
    // `+` 必须在视口之后：旧 DOM 里它跟着 tab 一起滚，或被别的东西隔开
    root.appendChild(add)
  }
  if (add.dataset.tabBound !== '1') {
    add.dataset.tabBound = '1'
    add.addEventListener('click', () => handlersOf.get(root)?.create(add!))
  }
  const label = t('ui.dock.addPanel')
  if (add.dataset.tip !== label) add.dataset.tip = label
  add.setAttribute('aria-label', label)

  const wanted = new Set(tabs.map((tab) => tab.id))
  for (const child of Array.from(viewEl.children)) {
    if (child instanceof HTMLElement && child.classList.contains('dock-tab') && !wanted.has(child.dataset.tabId ?? '')) {
      child.remove()
    }
  }

  const byId = new Map<string, HTMLElement>()
  for (const child of Array.from(viewEl.children)) {
    if (child instanceof HTMLElement && child.classList.contains('dock-tab') && child.dataset.tabId) {
      byId.set(child.dataset.tabId, child)
    }
  }

  let ordinal = 0
  tabs.forEach((tab, index) => {
    const tabOrdinal = tab.kind === 'assistant' ? undefined : ++ordinal
    const el = byId.get(tab.id) ?? createTab(root, tab.id, tab.kind)
    paintTab(el, tab, tabOrdinal)
    const at = viewEl.children[index] ?? null
    if (at !== el) viewEl.insertBefore(el, at)
  })

  // 切到／新建一个当前页签时把它带进视口；同一页签的重画不动滚动位。
  const active = viewEl.querySelector<HTMLElement>(':scope > .dock-tab[data-active="1"]')
  if (active) {
    const activeId = active.dataset.tabId ?? ''
    if (lastActive.get(root) !== activeId) {
      lastActive.set(root, activeId)
      const vr = viewEl.getBoundingClientRect()
      const ar = active.getBoundingClientRect()
      if (ar.left < vr.left) viewEl.scrollLeft -= vr.left - ar.left
      else if (ar.right > vr.right) viewEl.scrollLeft += ar.right - vr.right
    }
  }
}
