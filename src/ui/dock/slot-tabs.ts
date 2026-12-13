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

const boundTabs = new WeakSet<HTMLElement>()
const handlersOf = new WeakMap<HTMLElement, SlotTabsHandlers>()
/**
 * 上一次画出的当前页签 id。只有它变了才把视口滚过去——
 * 别的重画（点卡、改字、切卡）不能把用户手动横向滚动的位置抢回去。
 */
const lastActive = new WeakMap<HTMLElement, string>()

/**
 * 页签**面上**的字：用户起过名就用它；没名字的只留序号。
 *
 * 为什么不是「未命名标签」：几个无名页签并排时读者需要能分开它们，
 * 而且「标签」已经是库里真正的 tag 实体——同一视野里一个词只能指一件事。
 * 也不写「页签 N」：窄槽里四张 tab 会把它截成「页…」，序号反而读不到；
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

function beginRename(root: HTMLElement, tabEl: HTMLElement, id: string, title: HTMLElement): void {
  if (tabEl.querySelector(':scope > .dock-tab-input')) return
  const original = tabEl.dataset.title ?? ''
  const ordinal = Number(tabEl.dataset.ordinal ?? '') || undefined
  const input = document.createElement('input')
  input.className = 'dock-tab-input'
  input.type = 'text'
  input.value = original
  // 无名页签改名时，输入框留一句占位（「页签 2」）——否则空的输入框读作「名字丢了」
  input.placeholder = fullTitle(original, ordinal)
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
    title.textContent = displayTitle(value, ordinal)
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

function paintTab(el: HTMLElement, tab: SlotTabView, ordinal: number): void {
  el.dataset.tabId = tab.id
  el.dataset.title = tab.title
  el.dataset.ordinal = String(ordinal)
  if (tab.active) el.dataset.active = '1'
  else delete el.dataset.active
  el.setAttribute('aria-selected', tab.active ? 'true' : 'false')
  el.setAttribute('aria-label', fullTitle(tab.title, ordinal))
  const title = el.querySelector<HTMLElement>(':scope > .dock-tab-title')
  const close = el.querySelector<HTMLButtonElement>(':scope > .dock-tab-close')
  if (title) {
    title.dataset.tip = `${fullTitle(tab.title, ordinal)} · ${t('ui.dock.tabRename')}`
    if (el.dataset.renaming !== '1') title.textContent = displayTitle(tab.title, ordinal)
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
  // 只有一个页签时没有「关闭」这个动作（状态层也拒绝关掉最后一张）：连键都不画
  root.dataset.single = tabs.length <= 1 ? '1' : '0'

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
    add = iconButton('dock-tab-add', t('ui.dock.tabNew'), 'lucide:plus', 'plus')
    root.appendChild(add)
  } else if (add.previousElementSibling !== viewEl) {
    // `+` 必须在视口之后：旧 DOM 里它跟着 tab 一起滚，或被别的东西隔开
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

  tabs.forEach((tab, index) => {
    const el = byId.get(tab.id) ?? createTab(root, tab.id)
    paintTab(el, tab, index + 1)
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
