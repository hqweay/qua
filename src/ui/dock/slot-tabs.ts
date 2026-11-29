/**
 * Side-slot tab strip: one row of tabs, each tab naming a separate card stack.
 *
 * The strip is a view of state owned by the caller. Repaints are frequent, so
 * tab nodes are reused by id and every listener is attached exactly once;
 * callbacks are looked up at event time instead of captured from the first render.
 */
import { t } from '../../core/infra/msg.ts'
import { bindDropTarget } from '../../view/dnd.ts'
import { renderIcon } from '../../view/icons.ts'

export interface SlotTabView {
  id: string
  title: string
  active: boolean
}

export interface SlotTabsHandlers {
  activate(id: string): void
  create(): void
  close(id: string): void
  rename(id: string, title: string): void
  dropCard(tabId: string, cardId: string): void
}

const boundRoots = new WeakSet<HTMLElement>()
const boundTabs = new WeakSet<HTMLElement>()
const handlersOf = new WeakMap<HTMLElement, SlotTabsHandlers>()

function displayTitle(title: string): string {
  return title.trim() === '' ? t('ui.dock.tabUntitled') : title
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

function beginRename(root: HTMLElement, tabEl: HTMLElement, id: string, title: HTMLElement): void {
  if (tabEl.querySelector(':scope > .dock-tab-input')) return
  const original = tabEl.dataset.title ?? ''
  const input = document.createElement('input')
  input.className = 'dock-tab-input'
  input.type = 'text'
  input.value = original
  input.setAttribute('aria-label', t('ui.dock.tabRename'))
  let done = false
  const finish = (commit: boolean): void => {
    if (done) return
    done = true
    const value = commit ? input.value : original
    input.remove()
    title.hidden = false
    delete tabEl.dataset.renaming
    if (commit) tabEl.dataset.title = value
    title.textContent = displayTitle(value)
    if (commit) handlersOf.get(root)?.rename(id, value)
  }
  // The input lives inside the tab, so none of its events may reach activate().
  input.addEventListener('click', (e) => e.stopPropagation())
  input.addEventListener('dblclick', (e) => e.stopPropagation())
  input.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Enter') {
      e.preventDefault()
      finish(true)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      finish(false)
    }
  })
  input.addEventListener('blur', () => finish(true))
  title.hidden = true
  tabEl.dataset.renaming = '1'
  tabEl.insertBefore(input, title)
  input.focus()
  input.select()
}

function bindTab(root: HTMLElement, tabEl: HTMLElement, id: string): void {
  if (boundTabs.has(tabEl) || tabEl.dataset.tabBound === '1') return
  boundTabs.add(tabEl)
  tabEl.dataset.tabBound = '1'
  const title = tabEl.querySelector<HTMLElement>(':scope > .dock-tab-title')
  const close = tabEl.querySelector<HTMLButtonElement>(':scope > .dock-tab-close')
  if (!title || !close) return

  tabEl.addEventListener('click', (e) => {
    const target = e.target as Element
    if (target.closest('.dock-tab-close, .dock-tab-input')) return
    handlersOf.get(root)?.activate(id)
  })
  tabEl.addEventListener('keydown', (e) => {
    if (e.target !== tabEl || (e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    handlersOf.get(root)?.activate(id)
  })
  title.addEventListener('dblclick', (e) => {
    e.preventDefault()
    e.stopPropagation()
    beginRename(root, tabEl, id, title)
  })
  close.addEventListener('click', (e) => {
    e.stopPropagation()
    handlersOf.get(root)?.close(id)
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

function createTab(root: HTMLElement, id: string): HTMLElement {
  const el = document.createElement('div')
  el.className = 'dock-tab'
  el.dataset.tabId = id
  el.setAttribute('role', 'tab')
  el.tabIndex = 0
  const title = document.createElement('span')
  title.className = 'dock-tab-title ui-ellipsis ui-ellipsis-grow'
  title.dataset.tip = t('ui.dock.tabRename')
  const close = iconButton('dock-tab-close', t('ui.dock.tabClose'), 'lucide:x', 'x')
  el.append(title, close)
  bindTab(root, el, id)
  return el
}

function paintTab(el: HTMLElement, tab: SlotTabView): void {
  el.dataset.tabId = tab.id
  el.dataset.title = tab.title
  if (tab.active) el.dataset.active = '1'
  else delete el.dataset.active
  el.setAttribute('aria-selected', tab.active ? 'true' : 'false')
  el.setAttribute('aria-label', displayTitle(tab.title))
  const title = el.querySelector<HTMLElement>(':scope > .dock-tab-title')
  const close = el.querySelector<HTMLButtonElement>(':scope > .dock-tab-close')
  if (title) {
    title.dataset.tip = t('ui.dock.tabRename')
    if (el.dataset.renaming !== '1') title.textContent = displayTitle(tab.title)
  }
  if (close) {
    const label = t('ui.dock.tabClose')
    if (close.dataset.tip !== label) close.dataset.tip = label
    close.setAttribute('aria-label', label)
  }
}

/** Paint the whole strip, keeping one node per tab id and stable listeners. */
export function renderSlotTabs(
  root: HTMLElement,
  tabs: readonly SlotTabView[],
  handlers: SlotTabsHandlers,
): void {
  handlersOf.set(root, handlers)
  root.classList.add('dock-tabs')

  if (!boundRoots.has(root)) {
    boundRoots.add(root)
    root.setAttribute('role', 'tablist')
  }
  let add = root.querySelector<HTMLButtonElement>(':scope > .dock-tab-add')
  if (!add) {
    add = iconButton('dock-tab-add', t('ui.dock.tabNew'), 'lucide:plus', 'plus')
    root.appendChild(add)
  }
  if (add.dataset.tabBound !== '1') {
    add.dataset.tabBound = '1'
    add.addEventListener('click', () => handlersOf.get(root)?.create())
  }
  const label = t('ui.dock.tabNew')
  if (add.dataset.tip !== label) add.dataset.tip = label
  add.setAttribute('aria-label', label)

  const wanted = new Set(tabs.map((tab) => tab.id))
  for (const child of Array.from(root.children)) {
    if (child instanceof HTMLElement && child.classList.contains('dock-tab') && !wanted.has(child.dataset.tabId ?? '')) {
      child.remove()
    }
  }

  const byId = new Map<string, HTMLElement>()
  for (const child of Array.from(root.children)) {
    if (child instanceof HTMLElement && child.classList.contains('dock-tab') && child.dataset.tabId) {
      byId.set(child.dataset.tabId, child)
    }
  }

  tabs.forEach((tab, index) => {
    const el = byId.get(tab.id) ?? createTab(root, tab.id)
    paintTab(el, tab)
    const at = root.children[index]
    if (at !== el) root.insertBefore(el, at ?? add ?? null)
  })
}
