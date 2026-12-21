import type { CliAgentId } from '../../core/ai/config.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { registerOverlayRoot } from '../../view/overlay-roots.ts'
import { renderAgentMark } from '../agent-icons.ts'
import type { AssistantReasoningState } from './assistant-reasoning.ts'
import { reasoningChoices, reasoningTip } from './assistant-reasoning.ts'

export interface AssistantModelChoice {
  value: string
  label: string
  providerKey?: string
  providerName?: string
  modelName?: string
  agent?: CliAgentId
  subProvider?: string
  disabled?: boolean
  favoriteable?: boolean
}

export interface AssistantModelItem {
  value: string
  label: string
  model: string
  rawModel: string
  providerKey: string
  providerName: string
  agent?: CliAgentId
  subProvider?: string
  disabled?: boolean
  favoriteable?: boolean
  leading?: boolean
}

export interface AssistantModelGroup {
  key: string
  name: string
  agent?: CliAgentId
  items: AssistantModelItem[]
}

export const FAVORITES_PROVIDER_KEY = '__favorites__'
export const RECENT_PROVIDER_KEY = '__recent__'

export function splitModelLabel(label: string): { model: string; provider: string } {
  const at = label.lastIndexOf(' · ')
  return at > 0 ? { model: label.slice(at + 3), provider: label.slice(0, at) } : { model: label, provider: '' }
}

/** 按 provider（配置）分组，保持 `models()` 原顺序；T3 左栏即这组 provider。 */
export function assistantModelGroups(models: readonly AssistantModelChoice[]): AssistantModelGroup[] {
  const groups: AssistantModelGroup[] = []
  const byKey = new Map<string, AssistantModelGroup>()
  for (const choice of models) {
    const parts = splitModelLabel(choice.label)
    const key = choice.providerKey ?? parts.provider
    const name = choice.providerName ?? (parts.provider || t('ui.ai.assistant.model'))
    const rawModel = parts.model
    let group = byKey.get(key)
    if (!group) {
      group = {
        key,
        name,
        ...(choice.agent !== undefined ? { agent: choice.agent } : {}),
        items: [],
      }
      byKey.set(key, group)
      groups.push(group)
    }
    group.items.push({
      value: choice.value,
      label: choice.label,
      model: choice.modelName ?? rawModel,
      rawModel,
      providerKey: key,
      providerName: name,
      ...(choice.agent !== undefined ? { agent: choice.agent } : {}),
      ...(choice.subProvider !== undefined ? { subProvider: choice.subProvider } : {}),
      ...(choice.disabled === true ? { disabled: true } : {}),
      ...(choice.favoriteable === false ? { favoriteable: false } : {}),
    })
  }
  return groups
}

function choiceToItem(choice: AssistantModelChoice): AssistantModelItem {
  const parts = splitModelLabel(choice.label)
  const providerKey = choice.providerKey ?? parts.provider
  return {
    value: choice.value,
    label: choice.label,
    model: choice.modelName ?? parts.model,
    rawModel: parts.model,
    providerKey,
    providerName: choice.providerName ?? (parts.provider || t('ui.ai.assistant.model')),
    ...(choice.agent !== undefined ? { agent: choice.agent } : {}),
    ...(choice.subProvider !== undefined ? { subProvider: choice.subProvider } : {}),
    ...(choice.disabled === true ? { disabled: true } : {}),
    ...(choice.favoriteable === false ? { favoriteable: false } : {}),
    leading: true,
  }
}

export function assistantProviderInitials(name: string): string {
  const chars = Array.from(name.trim())
  return chars.length ? chars[0]!.toUpperCase() : '?'
}

export function assistantProviderTone(index: number): number {
  const n = index % 6
  return n < 0 ? n + 6 : n
}

export interface AssistantAgentOptionView {
  value: string
  label: string
  group?: 'builtin' | 'acp'
}

export interface AssistantAgentModeView {
  visible: boolean
  options: readonly { value: string; label: string }[]
  selected: string
  defaultLabel: string
  invalid: boolean
  error: string
}

export interface AssistantAgentViewState {
  visible: boolean
  options: readonly AssistantAgentOptionView[]
  selected: string
  placeholder: string
  invalid: boolean
  error: string
  mode: AssistantAgentModeView
}

export interface AssistantModelPickerState {
  models: readonly AssistantModelChoice[]
  selected: string
  reasoning: AssistantReasoningState | null
  favorites?: readonly string[]
  recent?: readonly string[]
  /** 置顶项（如「自动」）：只出现在 provider 视图与搜索中，不进收藏/最近。 */
  leading?: readonly AssistantModelChoice[]
  /** 当前会话的 Agent/模式状态；设置页不传，仅助手菜单显示模式区与无效提示。 */
  agent?: AssistantAgentViewState | null
  /** 发送中/无控制面时锁定选择，但菜单仍可打开查看。 */
  locked?: boolean
}

export interface AssistantModelPickerCallbacks {
  state: () => AssistantModelPickerState
  chooseModel: (value: string) => void
  chooseReasoning: (value: string) => void
  chooseMode?: (value: string) => void
  toggleFavorite: (value: string) => void
  close: (returnFocus: boolean) => void
}

export interface AssistantPickerPositionOptions {
  maxWidth?: number
  maxHeight?: number
  /** 垂直优先方向；空间不足时翻到另一侧 */
  prefer?: 'above' | 'below'
  /** 水平对齐触发钮的方式；auto 靠左、右侧放不下再右对齐 */
  align?: 'start' | 'center' | 'end' | 'auto'
  gap?: number
  margin?: number
}

export interface AssistantPickerRect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface AssistantPickerPosition {
  left: number
  top: number
  width: number
  maxHeight: number
  layout: 'stacked' | 'columns'
  placement: 'above' | 'below'
}

/**
 * 模型选择器/设置页共用的锚定几何：贴触发钮上沿或下沿，水平按触发钮对齐并夹在视口内。
 * 纯函数便于单测；调用方按 width/maxHeight 落样式后量出高度，再带 contentHeight 调一次取 top。
 */
export function resolveAssistantPickerPosition(input: {
  trigger: AssistantPickerRect
  viewportWidth: number
  viewportHeight: number
  contentHeight?: number
  options?: AssistantPickerPositionOptions
}): AssistantPickerPosition {
  const options = input.options ?? {}
  const margin = Math.max(0, options.margin ?? 8)
  const gap = Math.max(0, options.gap ?? 6)
  const maxWidthLimit = Math.max(0, options.maxWidth ?? 480)
  const maxHeightLimit = Math.max(0, options.maxHeight ?? 420)
  const vw = Math.max(0, input.viewportWidth)
  const vh = Math.max(0, input.viewportHeight)
  const width = Math.max(0, Math.min(maxWidthLimit, vw - margin * 2))
  const layout = width < 360 ? 'stacked' : 'columns'
  const aboveSpace = input.trigger.top - gap - margin
  const belowSpace = vh - input.trigger.bottom - gap - margin
  const prefer = options.prefer ?? 'below'
  const preferredSpace = prefer === 'above' ? aboveSpace : belowSpace
  const otherSpace = prefer === 'above' ? belowSpace : aboveSpace
  const minPreferred = prefer === 'above' ? 180 : 220
  const placement = preferredSpace >= Math.min(minPreferred, maxHeightLimit) || preferredSpace >= otherSpace
    ? prefer
    : (prefer === 'above' ? 'below' : 'above')
  const space = placement === 'above' ? aboveSpace : belowSpace
  const ceiling = Math.max(120, vh - margin * 2)
  const maxHeight = Math.max(120, Math.min(maxHeightLimit, ceiling, Math.floor(space)))
  const align = options.align ?? 'auto'
  let desiredLeft: number
  if (align === 'end') desiredLeft = input.trigger.right - width
  else if (align === 'center') desiredLeft = (input.trigger.left + input.trigger.right) / 2 - width / 2
  else if (align === 'start') desiredLeft = input.trigger.left
  else desiredLeft = input.trigger.left + width > vw - margin ? input.trigger.right - width : input.trigger.left
  const maxLeft = Math.max(margin, vw - margin - width)
  const left = Math.min(Math.max(margin, desiredLeft), maxLeft)
  const height = Math.max(0, Math.min(Math.round(input.contentHeight ?? 0), maxHeight))
  let top: number
  if (placement === 'above') {
    top = Math.max(margin, input.trigger.top - gap - height)
  } else {
    top = Math.min(
      Math.max(margin, input.trigger.bottom + gap),
      Math.max(margin, vh - margin - height),
    )
  }
  return { left, top, width, maxHeight, layout, placement }
}

export interface AssistantModelPickerHandle {
  readonly element: HTMLDivElement
  open: (initial: 'selected' | 'last') => void
  close: () => void
  refresh: () => void
  positionNear: (trigger: HTMLElement, options?: AssistantPickerPositionOptions) => void
  destroy: () => void
}

type FocusSnapshot =
  | { kind: 'search' }
  | { kind: 'provider' | 'option' | 'mode'; value: string }
  | { kind: 'effort' }

const INVALID_MODE_VALUE = '__assistant_agent_mode_invalid__'

type ListEntry =
  | { kind: 'section'; key: string; name: string; count: number; expanded: boolean }
  | { kind: 'item'; item: AssistantModelItem; showProvider: boolean }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}

function sortFavoritesFirst(items: readonly AssistantModelItem[], favorites: ReadonlySet<string>): AssistantModelItem[] {
  const fav: AssistantModelItem[] = []
  const rest: AssistantModelItem[] = []
  for (const item of items) {
    if (favorites.has(item.value)) fav.push(item)
    else rest.push(item)
  }
  return [...fav, ...rest]
}

function renderProviderBadge(host: HTMLElement, group: AssistantModelGroup | undefined, toneIndex: number): void {
  host.replaceChildren()
  if (group?.agent !== undefined) {
    renderAgentMark(host, group.agent)
    return
  }
  host.textContent = assistantProviderInitials(group?.name ?? '?')
  host.dataset.tone = String(assistantProviderTone(toneIndex))
}

export function mountAssistantModelPicker(input: {
  id: string
  callbacks: AssistantModelPickerCallbacks
}): AssistantModelPickerHandle {
  const { id, callbacks } = input
  const listId = `${id}-list`
  let destroyed = false
  let open = false
  let anchor: { trigger: HTMLElement; options?: AssistantPickerPositionOptions } | null = null
  let positionObserver: ResizeObserver | null = null
  let query = ''
  let activeProviderKey = ''
  let activeIndex = -1
  let current: AssistantModelPickerState = { models: [], selected: '', reasoning: null, favorites: [], recent: [], leading: [] }
  let groups: AssistantModelGroup[] = []
  let groupByKey = new Map<string, AssistantModelGroup>()
  let favoritesSet = new Set<string>()
  let recentList: string[] = []
  let recentSet = new Set<string>()
  let leadingItems: AssistantModelItem[] = []
  let visibleItems: AssistantModelItem[] = []
  let entries: ListEntry[] = []
  let selectedValue = ''
  const expandedSubProviders = new Set<string>()

  const root = el('div', 'batch-model-menu')
  root.id = id
  root.hidden = true
  root.tabIndex = -1
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', t('ui.ai.assistant.model'))

  const layout = el('div', 'batch-picker-layout')
  const rail = el('div', 'batch-provider-rail')
  rail.setAttribute('role', 'group')
  rail.setAttribute('aria-label', t('ui.ai.picker.providers'))

  const modelPane = el('div', 'batch-model-pane')
  const search = el('div', 'batch-model-search')
  const searchIco = el('span', 'batch-model-search-ico')
  renderIcon(searchIco, 'lucide:search', 'search', 'sm')
  const searchInput = el('input', 'batch-model-search-input')
  searchInput.type = 'text'
  searchInput.setAttribute('role', 'combobox')
  searchInput.setAttribute('aria-autocomplete', 'list')
  searchInput.setAttribute('aria-expanded', 'true')
  searchInput.setAttribute('aria-controls', listId)
  searchInput.setAttribute('aria-label', t('ui.ai.picker.search'))
  searchInput.placeholder = t('ui.ai.picker.search')
  searchInput.autocomplete = 'off'
  searchInput.spellcheck = false
  search.append(searchIco, searchInput)

  const list = el('div', 'batch-model-list')
  list.id = listId
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', t('ui.ai.picker.models'))

  modelPane.append(search, list)

  const modeSide = el('div', 'batch-mode-side')
  modeSide.hidden = true
  const modePanel = el('div', 'batch-mode-panel')
  modePanel.hidden = true
  const modeHead = el('div', 'batch-mode-head')
  const modeTitle = el('span', 'batch-mode-title', t('ui.ai.agent.mode.label'))
  const modeValue = el('output', 'batch-mode-value')
  modeHead.append(modeTitle, modeValue)
  const modeList = el('div', 'batch-mode-list')
  modeList.setAttribute('role', 'radiogroup')
  modeList.setAttribute('aria-label', t('ui.ai.agent.mode.label'))
  const modeNote = el('p', 'batch-mode-note')
  modeNote.hidden = true
  modePanel.append(modeHead, modeList, modeNote)
  modeSide.append(modePanel)
  const reasoningPanel = el('div', 'batch-reasoning-panel')
  reasoningPanel.hidden = true
  const reasoningSection = el('div', 'batch-reasoning-section')
  const reasoningHead = el('div', 'batch-reasoning-head')
  const reasoningTitle = el('span', 'batch-reasoning-title', t('ui.ai.reasoning.pickerTitle'))
  const reasoningValue = el('output', 'batch-reasoning-value')
  reasoningHead.append(reasoningTitle, reasoningValue)
  const slider = el('input', 'batch-reasoning-slider')
  slider.type = 'range'
  slider.min = '0'
  slider.max = '0'
  slider.step = '1'
  slider.value = '0'
  slider.dataset.effortSlider = ''
  slider.setAttribute('aria-label', t('ui.ai.reasoning.label'))
  const reasoningNote = el('p', 'batch-reasoning-note')
  reasoningNote.hidden = true
  reasoningSection.append(reasoningHead, slider, reasoningNote)
  reasoningPanel.append(reasoningSection)

  const issue = el('div', 'batch-model-issue')
  issue.hidden = true
  issue.setAttribute('role', 'status')

  layout.append(rail, modelPane, modeSide)
  root.append(layout, reasoningPanel, issue)

  function refreshState(): void {
    current = callbacks.state()
    groups = assistantModelGroups(current.models)
    groupByKey = new Map(groups.map(group => [group.key, group]))
    favoritesSet = new Set(current.favorites ?? [])
    recentList = [...new Set((current.recent ?? []).filter(value => typeof value === 'string' && value !== ''))].slice(0, 12)
    recentSet = new Set(recentList)
    leadingItems = (current.leading ?? []).map(choiceToItem)
    selectedValue = current.selected
  }

  function allItems(): AssistantModelItem[] {
    return [...leadingItems, ...groups.flatMap(group => group.items)]
  }

  function itemByValue(value: string): AssistantModelItem | undefined {
    for (const group of groups) {
      const found = group.items.find(item => item.value === value)
      if (found) return found
    }
    return undefined
  }

  function subKey(providerKey: string, subProvider: string): string {
    return `${providerKey}\u0000${subProvider}`
  }

  function isFavorite(item: AssistantModelItem): boolean {
    return item.favoriteable !== false && favoritesSet.has(item.value)
  }

  function buildEntries(): void {
    const q = query.trim().toLowerCase()
    const all = allItems()
    if (q !== '') {
      const fav: AssistantModelItem[] = []
      const rest: AssistantModelItem[] = []
      for (const item of all) {
        if (!item.model.toLowerCase().includes(q) && !item.label.toLowerCase().includes(q)
          && !item.providerName.toLowerCase().includes(q) && !(item.subProvider ?? '').toLowerCase().includes(q)) continue
        if (isFavorite(item)) fav.push(item)
        else rest.push(item)
      }
      visibleItems = [...fav, ...rest]
      entries = visibleItems.map(item => ({ kind: 'item', item, showProvider: true }))
      return
    }
    if (activeProviderKey === FAVORITES_PROVIDER_KEY) {
      visibleItems = all.filter(item => isFavorite(item))
      entries = visibleItems.map(item => ({ kind: 'item', item, showProvider: true }))
      return
    }
    if (activeProviderKey === RECENT_PROVIDER_KEY) {
      const order = new Map(recentList.map((value, index) => [value, index]))
      visibleItems = all
        .filter(item => item.favoriteable !== false && recentSet.has(item.value))
        .sort((a, b) => (order.get(a.value) ?? 999) - (order.get(b.value) ?? 999))
      entries = visibleItems.map(item => ({ kind: 'item', item, showProvider: true }))
      return
    }
    const group = groupByKey.get(activeProviderKey)
    const pinned = leadingItems
    if (!group) {
      visibleItems = pinned
      entries = pinned.map(item => ({ kind: 'item', item, showProvider: false }))
      return
    }
    const hasSubProviders = group.items.some(item => item.subProvider !== undefined)
    if (!hasSubProviders) {
      const items = sortFavoritesFirst(group.items, favoritesSet)
      visibleItems = [...pinned, ...items]
      entries = visibleItems.map(item => ({ kind: 'item', item, showProvider: false }))
      return
    }
    const ungrouped = sortFavoritesFirst(group.items.filter(item => item.subProvider === undefined), favoritesSet)
    const order: string[] = []
    const bySub = new Map<string, AssistantModelItem[]>()
    for (const item of group.items) {
      const sub = item.subProvider
      if (sub === undefined) continue
      if (!bySub.has(sub)) {
        bySub.set(sub, [])
        order.push(sub)
      }
      bySub.get(sub)!.push(item)
    }
    const out: ListEntry[] = []
    const visible: AssistantModelItem[] = []
    for (const item of pinned) {
      out.push({ kind: 'item', item, showProvider: false })
      visible.push(item)
    }
    for (const item of ungrouped) {
      out.push({ kind: 'item', item, showProvider: false })
      visible.push(item)
    }
    for (const sub of order) {
      const key = subKey(group.key, sub)
      const expanded = expandedSubProviders.has(key)
      const items = sortFavoritesFirst(bySub.get(sub) ?? [], favoritesSet)
      out.push({ kind: 'section', key, name: sub, count: items.length, expanded })
      if (expanded) {
        for (const item of items) {
          out.push({ kind: 'item', item, showProvider: false })
          visible.push(item)
        }
      }
    }
    entries = out
    visibleItems = visible
  }

  function clampActive(): void {
    if (!visibleItems.length) {
      activeIndex = -1
    } else if (activeIndex < 0) {
      activeIndex = 0
    } else if (activeIndex >= visibleItems.length) {
      activeIndex = visibleItems.length - 1
    }
  }

  function updateModelActive(scroll: boolean): void {
    const options = Array.from(list.querySelectorAll<HTMLElement>('.batch-model-option'))
    for (let i = 0; i < options.length; i++) {
      const option = options[i]!
      if (i === activeIndex) option.dataset.active = '1'
      else delete option.dataset.active
    }
    const active = activeIndex >= 0 ? options[activeIndex] : undefined
    if (active) {
      searchInput.setAttribute('aria-activedescendant', active.id)
      if (scroll) active.scrollIntoView?.({ block: 'nearest' })
    } else {
      searchInput.removeAttribute('aria-activedescendant')
    }
  }

  function setModelActive(index: number, scroll = true): void {
    if (!visibleItems.length) {
      activeIndex = -1
      updateModelActive(false)
      return
    }
    activeIndex = Math.min(Math.max(index, 0), visibleItems.length - 1)
    updateModelActive(scroll)
  }

  function addProviderButton(group: AssistantModelGroup, index: number): HTMLElement {
    const btn = el('button', 'batch-provider-btn')
    btn.type = 'button'
    btn.dataset.providerKey = group.key
    btn.setAttribute('aria-label', group.name)
    btn.dataset.tip = group.name
    const badge = el('span', 'batch-provider-badge')
    renderProviderBadge(badge, group, index)
    btn.append(badge)
    btn.addEventListener('mousedown', e => e.preventDefault())
    btn.addEventListener('click', () => selectProvider(group.key))
    return btn
  }

  function railCount(host: HTMLElement, count: number): void {
    if (count <= 0) return
    const badge = el('span', 'batch-provider-count', String(count))
    badge.setAttribute('aria-hidden', 'true')
    host.append(badge)
  }

  function renderRail(): void {
    rail.replaceChildren()
    const favBtn = el('button', 'batch-provider-btn batch-provider-favorite')
    favBtn.type = 'button'
    favBtn.dataset.providerKey = FAVORITES_PROVIDER_KEY
    favBtn.setAttribute('aria-label', t('ui.ai.picker.favorites'))
    favBtn.dataset.tip = t('ui.ai.picker.favorites')
    const favIco = el('span', 'batch-provider-favorite-ico')
    renderIcon(favIco, 'lucide:star', 'star', 'md')
    favBtn.append(favIco)
    railCount(favBtn, favoritesSet.size)
    favBtn.addEventListener('mousedown', e => e.preventDefault())
    favBtn.addEventListener('click', () => selectProvider(FAVORITES_PROVIDER_KEY))
    rail.append(favBtn)
    if (recentList.length > 0) {
      const recentBtn = el('button', 'batch-provider-recent')
      recentBtn.type = 'button'
      recentBtn.dataset.providerKey = RECENT_PROVIDER_KEY
      recentBtn.setAttribute('aria-label', t('ui.ai.picker.recent'))
      recentBtn.dataset.tip = t('ui.ai.picker.recent')
      const recentIco = el('span', 'batch-provider-recent-ico')
      renderIcon(recentIco, 'lucide:history', 'history', 'sm')
      recentBtn.append(recentIco)
      railCount(recentBtn, recentList.length)
      recentBtn.addEventListener('mousedown', e => e.preventDefault())
      recentBtn.addEventListener('click', () => selectProvider(RECENT_PROVIDER_KEY))
      rail.append(recentBtn)
    }
    const sep = el('div', 'batch-provider-sep')
    sep.setAttribute('aria-hidden', 'true')
    rail.append(sep)
    groups.forEach((group, index) => rail.append(addProviderButton(group, index)))
    const searching = query.trim() !== ''
    rail.hidden = searching || (groups.length === 0 && favoritesSet.size === 0 && recentList.length === 0)
    for (const node of Array.from(rail.children)) {
      if (!(node instanceof HTMLButtonElement)) continue
      if (node.dataset.providerKey === activeProviderKey) {
        node.dataset.active = '1'
        node.setAttribute('aria-pressed', 'true')
      } else {
        delete node.dataset.active
        node.setAttribute('aria-pressed', 'false')
      }
    }
  }

  function renderModelOption(item: AssistantModelItem, index: number, showProvider: boolean): HTMLElement {
    const selected = item.value === selectedValue
    const favorite = isFavorite(item)
    const disabled = item.disabled === true || current.locked === true
    const favoriteable = item.favoriteable !== false
    const option = el('div', 'batch-model-option')
    option.id = `${listId}-option-${index}`
    option.tabIndex = -1
    option.dataset.value = item.value
    option.setAttribute('role', 'option')
    option.setAttribute('aria-selected', String(selected))
    option.setAttribute('aria-label', item.label)
    option.title = item.label
    option.dataset.tip = item.label
    if (selected) option.dataset.selected = '1'
    if (favorite) option.dataset.favorite = '1'
    if (disabled) {
      option.dataset.disabled = '1'
      option.setAttribute('aria-disabled', 'true')
    }
    if (item.leading === true) option.dataset.leading = '1'
    const group = groupByKey.get(item.providerKey)
    const badge = el('span', 'batch-model-option-badge batch-provider-badge')
    if (item.leading === true) {
      renderIcon(badge, 'lucide:sparkles', 'sparkles', 'sm')
    } else {
      renderProviderBadge(badge, group, groups.findIndex(g => g.key === item.providerKey))
    }
    const text = el('span', 'batch-model-option-text')
    const name = el('span', 'batch-model-option-name', item.model)
    name.title = item.label
    text.append(name)
    const sub = item.leading === true
      ? ''
      : showProvider
        ? [item.providerName, item.subProvider].filter((v): v is string => typeof v === 'string' && v !== '').join(' · ')
        : item.subProvider ?? ''
    if (sub !== '') text.append(el('span', 'batch-model-option-sub', sub))
    const check = el('span', 'batch-model-check')
    if (selected) renderIcon(check, 'lucide:check', 'check', 'sm')
    option.append(badge, text, check)
    if (favoriteable) {
      const star = el('button', 'batch-model-star')
      star.type = 'button'
      star.tabIndex = -1
      star.dataset.favorite = favorite ? '1' : '0'
      star.disabled = disabled
      star.setAttribute('aria-pressed', String(favorite))
      const starLabel = t(favorite ? 'ui.ai.picker.unfavorite' : 'ui.ai.picker.favorite', { model: item.model })
      star.setAttribute('aria-label', starLabel)
      star.dataset.tip = starLabel
      const starIco = el('span', 'batch-model-star-ico')
      renderIcon(starIco, 'lucide:star', 'star', 'sm')
      star.append(starIco)
      star.addEventListener('mousedown', e => {
        e.preventDefault()
        e.stopPropagation()
      })
      star.addEventListener('click', e => {
        e.preventDefault()
        e.stopPropagation()
        if (destroyed || disabled) return
        callbacks.toggleFavorite(item.value)
      })
      option.append(star)
    }
    option.addEventListener('mousedown', e => {
      if (e.target instanceof Element && e.target.closest('.batch-model-star')) return
      e.preventDefault()
    })
    option.addEventListener('mouseenter', () => setModelActive(index, false))
    option.addEventListener('click', e => {
      e.preventDefault()
      e.stopPropagation()
      if (destroyed || disabled) return
      callbacks.chooseModel(item.value)
      if (!destroyed) focusEffort()
    })
    return option
  }

  function renderModels(): void {
    list.replaceChildren()
    list.dataset.view = query.trim() !== ''
      ? 'search'
      : activeProviderKey === FAVORITES_PROVIDER_KEY
        ? 'favorites'
        : activeProviderKey === RECENT_PROVIDER_KEY
          ? 'recent'
          : 'provider'
    searchInput.removeAttribute('aria-activedescendant')
    if (!entries.length) {
      const empty = el('div', 'batch-model-empty')
      const searching = query.trim() !== ''
      const emptyIco = el('span', 'batch-model-empty-ico')
      if (!searching && activeProviderKey === FAVORITES_PROVIDER_KEY) renderIcon(emptyIco, 'lucide:star', 'star', 'md')
      else if (!searching && activeProviderKey === RECENT_PROVIDER_KEY) renderIcon(emptyIco, 'lucide:history', 'history', 'md')
      else renderIcon(emptyIco, 'lucide:search-x', 'search-x', 'md')
      const text = query.trim() !== ''
        ? t('ui.ai.picker.noMatch')
        : activeProviderKey === FAVORITES_PROVIDER_KEY
          ? t('ui.ai.picker.noFavorites')
          : activeProviderKey === RECENT_PROVIDER_KEY
            ? t('ui.ai.picker.noRecent')
            : t('ui.ai.picker.noMatch')
      const hint = !searching && activeProviderKey === FAVORITES_PROVIDER_KEY
        ? t('ui.ai.picker.favoritesHint')
        : !searching && activeProviderKey === RECENT_PROVIDER_KEY
          ? t('ui.ai.picker.recentHint')
          : ''
      empty.append(emptyIco, el('span', 'batch-model-empty-text', text))
      if (hint !== '') empty.append(el('span', 'batch-model-empty-hint', hint))
      list.append(empty)
      activeIndex = -1
      updateModelActive(false)
      return
    }
    const fragment = document.createDocumentFragment()
    if (query.trim() === '' && (activeProviderKey === FAVORITES_PROVIDER_KEY || activeProviderKey === RECENT_PROVIDER_KEY)) {
      const recentView = activeProviderKey === RECENT_PROVIDER_KEY
      const head = el('div', 'batch-model-view-head')
      head.append(
        el('span', 'batch-model-view-title', t(recentView ? 'ui.ai.picker.recent' : 'ui.ai.picker.favorites')),
        el('span', 'batch-model-view-count', String(visibleItems.length)),
        el('span', 'batch-model-view-hint', t(recentView ? 'ui.ai.picker.recentHint' : 'ui.ai.picker.favoritesHint')),
      )
      fragment.append(head)
    }
    const indexOf = new Map(visibleItems.map((item, index) => [item.value, index]))
    for (const entry of entries) {
      if (entry.kind === 'section') {
        const btn = el('button', 'batch-model-section')
        btn.type = 'button'
        btn.dataset.sectionKey = entry.key
        btn.dataset.subProvider = entry.name
        btn.setAttribute('aria-expanded', String(entry.expanded))
        btn.dataset.tip = entry.name
        const chev = el('span', 'batch-model-section-chev')
        renderIcon(chev, 'lucide:chevron-right', 'chevron-right', 'sm')
        btn.append(
          chev,
          el('span', 'batch-model-section-name', entry.name),
          el('span', 'batch-model-section-count', String(entry.count)),
        )
        btn.addEventListener('mousedown', e => e.preventDefault())
        btn.addEventListener('click', e => {
          e.preventDefault()
          e.stopPropagation()
          if (destroyed) return
          if (expandedSubProviders.has(entry.key)) expandedSubProviders.delete(entry.key)
          else expandedSubProviders.add(entry.key)
          buildEntries()
          clampActive()
          renderModels()
          const next = Array.from(list.querySelectorAll<HTMLButtonElement>('.batch-model-section'))
            .find(node => node.dataset.sectionKey === entry.key)
          next?.focus({ preventScroll: true })
        })
        fragment.append(btn)
        continue
      }
      const index = indexOf.get(entry.item.value)
      if (index === undefined) continue
      fragment.append(renderModelOption(entry.item, index, entry.showProvider))
    }
    list.append(fragment)
    updateModelActive(false)
  }

  function reasoningChoicesNow(): ReturnType<typeof reasoningChoices> {
    return current.reasoning ? reasoningChoices(current.reasoning) : []
  }

  function syncSidePanel(): void {
    modeSide.hidden = modePanel.hidden
    reasoningPanel.hidden = reasoningSection.hidden
  }

  function renderReasoning(): void {
    const reasoning = current.reasoning
    if (!reasoning || !reasoning.capability) {
      reasoningSection.hidden = true
      syncSidePanel()
      return
    }
    const choices = reasoningChoicesNow()
    if (!choices.length) {
      reasoningSection.hidden = false
      reasoningPanel.dataset.empty = '1'
      reasoningPanel.dataset.tip = reasoningTip(reasoning.capability)
      reasoningHead.hidden = false
      reasoningValue.hidden = true
      reasoningValue.textContent = ''
      slider.hidden = true
      reasoningNote.hidden = false
      reasoningNote.textContent = t(
        reasoning.capability.status === 'unknown' ? 'ui.ai.reasoning.unavailable' : 'ui.ai.reasoning.none',
      )
      syncSidePanel()
      return
    }
    delete reasoningPanel.dataset.empty
    reasoningSection.hidden = false
    reasoningHead.hidden = false
    reasoningValue.hidden = false
    slider.hidden = false
    reasoningNote.hidden = true
    reasoningNote.textContent = ''
    const selectedId = choices.some(choice => choice.value === reasoning.selected) ? reasoning.selected : ''
    let index = choices.findIndex(choice => choice.value === selectedId)
    if (index < 0) index = 0
    const choice = choices[index]!
    slider.min = '0'
    slider.max = String(choices.length - 1)
    slider.step = '1'
    slider.value = String(index)
    slider.disabled = current.locked === true
    slider.dataset.value = choice.value
    slider.setAttribute('aria-valuetext', choice.label)
    slider.title = choice.tip
    reasoningValue.textContent = choice.label
    reasoningPanel.dataset.value = choice.value
    reasoningPanel.dataset.tip = reasoningTip(reasoning.capability)
    const pct = choices.length <= 1 ? 0 : (index / (choices.length - 1)) * 100
    slider.style.setProperty('--batch-effort-progress', `${pct}%`)
    syncSidePanel()
  }

  function renderMode(): void {
    const mode = current.agent?.mode
    if (!mode || !mode.visible) {
      modePanel.hidden = true
      modeList.replaceChildren()
      syncSidePanel()
      return
    }
    modePanel.hidden = false
    const choices = [{ value: '', label: mode.defaultLabel }, ...mode.options]
    const selected = mode.invalid ? INVALID_MODE_VALUE : mode.selected
    const locked = current.locked === true
    modeList.replaceChildren()
    let selectedLabel = mode.defaultLabel
    for (const choice of choices) {
      const active = choice.value === selected
      if (active) selectedLabel = choice.label
      const option = el('button', 'batch-mode-option')
      option.type = 'button'
      option.dataset.value = choice.value
      option.setAttribute('role', 'radio')
      option.setAttribute('aria-checked', String(active))
      option.setAttribute('aria-label', choice.label)
      option.title = choice.label
      option.disabled = locked
      if (active) option.dataset.selected = '1'
      if (locked) option.dataset.disabled = '1'
      const mark = el('span', 'batch-mode-option-check')
      mark.setAttribute('aria-hidden', 'true')
      if (active) renderIcon(mark, 'lucide:check', 'check', 'sm')
      option.append(el('span', 'batch-mode-option-label ui-ellipsis', choice.label), mark)
      option.addEventListener('mousedown', e => e.preventDefault())
      option.addEventListener('click', e => {
        e.preventDefault()
        e.stopPropagation()
        if (destroyed || locked) return
        callbacks.chooseMode?.(choice.value)
      })
      modeList.append(option)
    }
    modeValue.hidden = mode.invalid
    modeValue.textContent = mode.invalid ? '' : selectedLabel
    modePanel.dataset.invalid = mode.invalid ? '1' : '0'
    modeNote.hidden = !mode.invalid && mode.error === ''
    modeNote.textContent = mode.error
    modeNote.title = mode.error
    syncSidePanel()
  }

  function renderIssue(): void {
    const agent = current.agent
    const text = agent ? (agent.error || (agent.mode.visible ? agent.mode.error : '')) : ''
    issue.hidden = text === ''
    issue.textContent = text
    issue.title = text
  }

  modeList.addEventListener('keydown', e => {
    if (!open || destroyed) return
    if (e.isComposing || e.keyCode === 229) return
    const options = Array.from(modeList.querySelectorAll<HTMLButtonElement>('.batch-mode-option'))
      .filter(option => !option.disabled)
    if (!options.length) return
    const currentIndex = options.indexOf(document.activeElement as HTMLButtonElement)
    let next = -1
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = currentIndex < 0 ? 0 : (currentIndex + 1) % options.length
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = currentIndex < 0 ? options.length - 1 : (currentIndex - 1 + options.length) % options.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = options.length - 1
    if (next >= 0) {
      e.preventDefault()
      e.stopPropagation()
      options[next]!.focus({ preventScroll: true })
    }
  })

  function focusEffort(): void {
    if (!reasoningSection.hidden && !slider.hidden && !slider.disabled) {
      slider.focus({ preventScroll: true })
    } else if (!searchInput.disabled) {
      searchInput.focus({ preventScroll: true })
    }
  }

  function captureFocus(active: Element | null): FocusSnapshot | null {
    if (!(active instanceof HTMLElement) || !root.contains(active)) return null
    if (active === searchInput) return { kind: 'search' }
    if (active === slider) return { kind: 'effort' }
    const modeOption = active.closest('.batch-mode-option')
    if (modeOption instanceof HTMLElement) return { kind: 'mode', value: modeOption.dataset.value ?? '' }
    const option = active.closest('.batch-model-option')
    if (option instanceof HTMLElement) return { kind: 'option', value: option.dataset.value ?? '' }
    const provider = active.closest('.batch-provider-btn')
    if (provider instanceof HTMLElement) return { kind: 'provider', value: provider.dataset.providerKey ?? '' }
    return null
  }

  function restoreFocus(snapshot: FocusSnapshot | null): void {
    if (!snapshot) return
    if (snapshot.kind === 'search') {
      searchInput.focus({ preventScroll: true })
      return
    }
    if (snapshot.kind === 'effort') {
      if (!reasoningSection.hidden && !slider.hidden && !slider.disabled) slider.focus({ preventScroll: true })
      else searchInput.focus({ preventScroll: true })
      return
    }
    if (snapshot.kind === 'mode') {
      const target = Array.from(modeList.querySelectorAll<HTMLButtonElement>('.batch-mode-option'))
        .find(node => (node.dataset.value ?? '') === snapshot.value && !node.disabled)
      if (target) target.focus({ preventScroll: true })
      else searchInput.focus({ preventScroll: true })
      return
    }
    if (snapshot.kind === 'provider') {
      const target = Array.from(rail.querySelectorAll<HTMLButtonElement>('.batch-provider-btn'))
        .find(node => (node.dataset.providerKey ?? '') === snapshot.value)
      target?.focus({ preventScroll: true })
      return
    }
    const target = Array.from(list.querySelectorAll<HTMLElement>('.batch-model-option'))
      .find(node => (node.dataset.value ?? '') === snapshot.value)
    if (target) target.focus({ preventScroll: true })
    else searchInput.focus({ preventScroll: true })
  }

  function renderAll(): void {
    const snapshot = captureFocus(document.activeElement)
    renderRail()
    renderModels()
    renderMode()
    renderReasoning()
    renderIssue()
    if (open) restoreFocus(snapshot)
  }

  function selectProvider(key: string): void {
    if (destroyed || key === activeProviderKey) return
    activeProviderKey = key
    query = ''
    searchInput.value = ''
    activeIndex = 0
    const group = groupByKey.get(key)
    if (group && group.items.some(item => item.subProvider !== undefined)) {
      const hasExpanded = group.items.some(item =>
        item.subProvider !== undefined && expandedSubProviders.has(subKey(group.key, item.subProvider)),
      )
      if (!hasExpanded) {
        const first = group.items.find(item => item.subProvider !== undefined)
        if (first?.subProvider !== undefined) expandedSubProviders.add(subKey(group.key, first.subProvider))
      }
    }
    buildEntries()
    const selectedIndex = visibleItems.findIndex(item => item.value === selectedValue)
    if (selectedIndex >= 0) activeIndex = selectedIndex
    renderRail()
    renderModels()
    renderMode()
    renderReasoning()
    renderIssue()
    searchInput.focus({ preventScroll: true })
  }

  function pickActive(): void {
    if (current.locked === true) return
    const item = activeIndex >= 0 ? visibleItems[activeIndex] : undefined
    if (!item || item.disabled === true) return
    callbacks.chooseModel(item.value)
    if (!destroyed) focusEffort()
  }

  searchInput.addEventListener('input', () => {
    if (destroyed || !open) return
    query = searchInput.value
    activeIndex = 0
    buildEntries()
    const selectedIndex = visibleItems.findIndex(item => item.value === selectedValue)
    if (selectedIndex >= 0) activeIndex = selectedIndex
    renderRail()
    renderModels()
  })

  searchInput.addEventListener('keydown', e => {
    if (!open || destroyed) return
    if (e.isComposing || e.keyCode === 229) {
      e.stopPropagation()
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      if (!visibleItems.length) return
      const step = e.key === 'ArrowDown' ? 1 : -1
      const next = activeIndex < 0 ? (step > 0 ? 0 : visibleItems.length - 1) : (activeIndex + step + visibleItems.length) % visibleItems.length
      setModelActive(next)
      return
    }
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      if (!visibleItems.length) return
      setModelActive(e.key === 'Home' ? 0 : visibleItems.length - 1)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      pickActive()
    }
  })

  slider.addEventListener('input', e => {
    e.stopPropagation()
    if (destroyed || !open || current.locked === true) return
    const choices = reasoningChoicesNow()
    const index = Number(slider.value)
    const choice = choices[Number.isInteger(index) ? index : -1]
    if (!choice) return
    callbacks.chooseReasoning(choice.value)
  })

  root.addEventListener('keydown', e => {
    if (!open || destroyed) return
    if (e.isComposing || e.keyCode === 229) {
      e.stopPropagation()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      callbacks.close(true)
    }
  })

  root.addEventListener('mousedown', e => {
    if (e.target === root) e.preventDefault()
  })

  function openPicker(initial: 'selected' | 'last'): void {
    if (destroyed) return
    refreshState()
    const selectedGroup = groups.find(group => group.items.some(item => item.value === selectedValue))
    const hasFavorite = current.models.some(choice => favoritesSet.has(choice.value))
    const fallbackKey = groups[0]?.key ?? (leadingItems.length > 0 ? '__leading__' : FAVORITES_PROVIDER_KEY)
    activeProviderKey = hasFavorite ? FAVORITES_PROVIDER_KEY : selectedGroup?.key ?? fallbackKey
    query = ''
    searchInput.value = ''
    activeIndex = 0
    expandedSubProviders.clear()
    const selectedItem = itemByValue(selectedValue)
    if (selectedItem?.subProvider !== undefined && selectedItem.providerKey) {
      expandedSubProviders.add(subKey(selectedItem.providerKey, selectedItem.subProvider))
    } else if (selectedGroup) {
      const firstSub = selectedGroup.items.find(item => item.subProvider !== undefined)
      if (firstSub?.subProvider !== undefined) expandedSubProviders.add(subKey(selectedGroup.key, firstSub.subProvider))
    }
    buildEntries()
    if (visibleItems.length) {
      const selectedIndex = visibleItems.findIndex(item => item.value === selectedValue)
      if (initial === 'last') activeIndex = visibleItems.length - 1
      else activeIndex = selectedIndex >= 0 ? selectedIndex : 0
    } else activeIndex = -1
    open = true
    root.hidden = false
    registerOverlayRoot(root)
    renderRail()
    renderModels()
    renderMode()
    renderReasoning()
    renderIssue()
    updateModelActive(false)
    searchInput.focus({ preventScroll: true })
  }

  function closePicker(): void {
    if (!open) return
    open = false
    query = ''
    searchInput.value = ''
    root.hidden = true
    searchInput.removeAttribute('aria-activedescendant')
  }

  function refreshPicker(): void {
    if (!open || destroyed) return
    refreshState()
    if (activeProviderKey === RECENT_PROVIDER_KEY && recentList.length === 0) {
      activeProviderKey = favoritesSet.size > 0
        ? FAVORITES_PROVIDER_KEY
        : groups[0]?.key ?? (leadingItems.length > 0 ? '__leading__' : FAVORITES_PROVIDER_KEY)
    }
    const fixedKey = activeProviderKey === FAVORITES_PROVIDER_KEY || activeProviderKey === RECENT_PROVIDER_KEY
    if (!fixedKey && !groupByKey.has(activeProviderKey) && !(activeProviderKey === '__leading__' && leadingItems.length > 0)) {
      const selectedItem = itemByValue(selectedValue)
      activeProviderKey = selectedItem?.providerKey
        ?? (favoritesSet.size > 0
          ? FAVORITES_PROVIDER_KEY
          : groups[0]?.key ?? (leadingItems.length > 0 ? '__leading__' : FAVORITES_PROVIDER_KEY))
    }
    buildEntries()
    clampActive()
    renderAll()
  }

  function positionNear(trigger: HTMLElement, options?: AssistantPickerPositionOptions): void {
    if (destroyed) return
    anchor = { trigger, ...(options ? { options } : {}) }
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0
    const raw = trigger.getBoundingClientRect()
    const triggerRect: AssistantPickerRect = { left: raw.left, top: raw.top, right: raw.right, bottom: raw.bottom }
    const base = resolveAssistantPickerPosition({ trigger: triggerRect, viewportWidth, viewportHeight, options })
    root.dataset.layout = base.layout
    const widthPx = CSS.px(base.width).toString()
    if (root.style.width !== widthPx) root.style.width = widthPx
    root.style.maxHeight = CSS.px(base.maxHeight).toString()
    root.style.minHeight = ''
    root.style.left = CSS.px(base.left).toString()
    const placed = resolveAssistantPickerPosition({
      trigger: triggerRect,
      viewportWidth,
      viewportHeight,
      contentHeight: root.offsetHeight,
      options,
    })
    root.style.top = CSS.px(placed.top).toString()
    root.dataset.placement = placed.placement
  }

  if (typeof ResizeObserver === 'function') {
    positionObserver = new ResizeObserver(() => {
      if (!open || destroyed || !anchor) return
      if (!anchor.trigger.isConnected || anchor.trigger.getClientRects().length === 0) return
      positionNear(anchor.trigger, anchor.options)
    })
    positionObserver.observe(root)
  }

  return {
    element: root,
    open: openPicker,
    close: closePicker,
    refresh: refreshPicker,
    positionNear,
    destroy: () => {
      if (destroyed) return
      destroyed = true
      open = false
      positionObserver?.disconnect()
      positionObserver = null
      root.remove()
    },
  }
}
