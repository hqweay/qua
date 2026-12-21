/**
 * 助手输入区的 Agent / 原生模式选择：T3 ComposerControl + Menu/Radio 浮层。
 *
 * 状态由装配层给出：只列当前可选 Agent；失效选择以占位项明确提示重选，
 * 模式只列真实声明可选的项。发送中由调用方传 disabled 锁定。
 * 不新增状态：选中值仍只经 source.selectAgent / selectMode 回控制器。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { registerOverlayRoot } from '../../view/overlay-roots.ts'

export const ASSISTANT_AGENT_INVALID_VALUE = '__assistant_agent_invalid__'
export const ASSISTANT_AGENT_MODE_INVALID_VALUE = '__assistant_agent_mode_invalid__'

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

export interface AssistantAgentSource {
  state: () => AssistantAgentViewState
  selectAgent: (value: string) => void
  selectMode: (value: string) => void
}

export interface AssistantAgentView {
  refresh: (disabled: boolean) => void
  destroy: () => void
}

type MenuKind = 'agent' | 'mode'

interface MenuEntry {
  value: string
  label: string
  group?: string
  disabled?: boolean
}

interface MenuHandle {
  readonly trigger: HTMLButtonElement
  readonly popover: HTMLDivElement
  readonly menu: HTMLDivElement
  entries: MenuEntry[]
  open: boolean
  active: number
  label: HTMLSpanElement
}

function sameEntry(a: readonly MenuEntry[], b: readonly MenuEntry[]): boolean {
  return a.length === b.length && a.every((item, index) => {
    const other = b[index]
    return other !== undefined && item.value === other.value && item.label === other.label
      && item.group === other.group && item.disabled === other.disabled
  })
}

export function mountAssistantAgent(slot: HTMLElement, source: AssistantAgentSource): AssistantAgentView {
  const root = document.createElement('div')
  root.className = 'assistant-agent'
  root.dataset.assistantAgent = ''

  let disposed = false
  let locked = false
  let openKind: MenuKind | null = null
  let idSeq = 0

  const makeMenu = (kind: MenuKind): MenuHandle => {
    const uid = `assistant-agent-${kind}-${++idSeq}`
    const trigger = document.createElement('button')
    trigger.type = 'button'
    trigger.className = kind === 'agent' ? 'assistant-agent-trigger' : 'assistant-agent-mode-trigger'
    trigger.setAttribute('aria-haspopup', 'menu')
    trigger.setAttribute('aria-expanded', 'false')
    trigger.setAttribute('aria-controls', `${uid}-menu`)
    const ico = document.createElement('span')
    ico.className = 'assistant-agent-trigger-ico'
    ico.setAttribute('aria-hidden', 'true')
    renderIcon(ico, kind === 'agent' ? 'lucide:bot' : 'lucide:sliders-horizontal', kind === 'agent' ? 'bot' : 'sliders-horizontal', 'sm')
    const label = document.createElement('span')
    label.className = 'assistant-agent-trigger-label ui-ellipsis'
    const chev = document.createElement('span')
    chev.className = 'assistant-agent-trigger-chev'
    chev.setAttribute('aria-hidden', 'true')
    renderIcon(chev, 'lucide:chevron-down', 'chevron-down', 'sm')
    trigger.append(ico, label, chev)

    const popover = document.createElement('div')
    popover.className = 'assistant-agent-popover'
    popover.hidden = true
    const menu = document.createElement('div')
    menu.className = 'assistant-agent-menu'
    menu.id = `${uid}-menu`
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', t(kind === 'agent' ? 'ui.ai.agent.select' : 'ui.ai.agent.mode.label'))
    menu.tabIndex = -1
    popover.append(menu)

    return { trigger, popover, menu, entries: [], open: false, active: -1, label }
  }

  const agentMenu = makeMenu('agent')
  const modeMenu = makeMenu('mode')
  const error = document.createElement('span')
  error.className = 'assistant-agent-error ui-ellipsis'
  error.setAttribute('role', 'status')
  error.hidden = true
  root.append(agentMenu.trigger, modeMenu.trigger, agentMenu.popover, modeMenu.popover, error)
  slot.replaceChildren(root)

  const onOutside = (e: Event) => {
    if (openKind === null) return
    const target = e.target
    const current = openKind === 'agent' ? agentMenu : modeMenu
    if (target instanceof Node && current.popover.contains(target)) return
    if (target instanceof Node && current.trigger.contains(target)) return
    closeMenu(false)
  }
  const onFocusIn = (event: FocusEvent) => {
    if (openKind === null) return
    const current = openKind === 'agent' ? agentMenu : modeMenu
    const target = event.target
    if (target instanceof Node && (current.popover.contains(target) || current.trigger.contains(target))) return
    closeMenu(false)
  }
  const onResize = () => {
    if (openKind !== null) closeMenu(false)
  }

  function setMenuActive(menu: MenuHandle, index: number): void {
    if (menu.entries.length === 0) {
      menu.active = -1
      menu.menu.removeAttribute('aria-activedescendant')
      for (const item of menu.menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')) delete item.dataset.active
      return
    }
    const next = Math.min(Math.max(index, 0), menu.entries.length - 1)
    menu.active = next
    const items = menu.menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')
    for (let i = 0; i < items.length; i += 1) {
      if (i === next) items[i]!.dataset.active = '1'
      else delete items[i]!.dataset.active
    }
    const current = items[next]
    if (current) {
      menu.menu.setAttribute('aria-activedescendant', current.id)
      current.scrollIntoView?.({ block: 'nearest' })
    }
  }

  function renderMenu(menu: MenuHandle, entries: readonly MenuEntry[], selected: string): void {
    menu.entries = entries.map(entry => ({ ...entry }))
    menu.menu.replaceChildren()
    let groupName: string | undefined
    for (let index = 0; index < menu.entries.length; index += 1) {
      const entry = menu.entries[index]!
      if (entry.group !== undefined && entry.group !== groupName) {
        groupName = entry.group
        const heading = document.createElement('div')
        heading.className = 'assistant-agent-menu-group'
        heading.setAttribute('role', 'presentation')
        heading.textContent = entry.group
        menu.menu.append(heading)
      } else if (entry.group === undefined) {
        groupName = undefined
      }
      const item = document.createElement('button')
      item.type = 'button'
      item.id = `${menu.menu.id}-item-${index}`
      item.className = 'assistant-agent-option'
      item.dataset.value = entry.value
      item.setAttribute('role', 'menuitemradio')
      item.setAttribute('aria-checked', String(entry.value === selected && !entry.disabled))
      item.setAttribute('aria-label', entry.label)
      item.disabled = entry.disabled === true
      item.tabIndex = -1
      if (entry.value === selected && !entry.disabled) item.dataset.selected = '1'
      const mark = document.createElement('span')
      mark.className = 'assistant-agent-option-check'
      mark.setAttribute('aria-hidden', 'true')
      if (entry.value === selected && !entry.disabled) renderIcon(mark, 'lucide:check', 'check', 'sm')
      item.append(document.createTextNode(entry.label), mark)
      item.addEventListener('mouseenter', () => {
        if (openKind === currentKind(menu) && !item.disabled) setMenuActive(menu, index)
      })
      item.addEventListener('mousedown', event => event.preventDefault())
      item.addEventListener('click', event => {
        event.preventDefault()
        event.stopPropagation()
        choose(menu, entry)
      })
      menu.menu.append(item)
    }
  }

  function currentKind(menu: MenuHandle): MenuKind {
    return menu === agentMenu ? 'agent' : 'mode'
  }

  function positionMenu(menu: MenuHandle): void {
    const rect = menu.trigger.getBoundingClientRect()
    const viewportW = window.innerWidth || document.documentElement.clientWidth || 320
    const viewportH = window.innerHeight || document.documentElement.clientHeight || 320
    const margin = 8
    const gap = 6
    const composer = menu.trigger.closest('.batch-composer')?.getBoundingClientRect()
    const widthBound = composer !== undefined && composer.width >= 220 ? composer.width : viewportW
    const width = Math.min(260, Math.max(0, widthBound - margin * 2))
    menu.popover.style.width = CSS.px(width).toString()
    const leftBound = composer !== undefined ? Math.max(margin, composer.left + margin) : margin
    const rightBound = composer !== undefined ? Math.min(viewportW - margin, composer.right - margin) : viewportW - margin
    const maxLeft = Math.max(leftBound, rightBound - width)
    const left = Math.min(Math.max(leftBound, rect.left), maxLeft)
    menu.popover.style.left = CSS.px(left).toString()
    const ceiling = Math.max(120, viewportH - margin * 2)
    menu.popover.style.maxHeight = CSS.px(Math.floor(Math.min(320, ceiling))).toString()
    const height = Math.min(menu.popover.offsetHeight, Math.min(320, ceiling))
    const above = rect.top - gap - margin
    const below = viewportH - rect.bottom - gap - margin
    const top = above >= Math.min(height, 150) || above >= below
      ? Math.max(margin, rect.top - gap - height)
      : Math.min(viewportH - margin - height, rect.bottom + gap)
    menu.popover.style.top = CSS.px(Math.floor(Math.max(margin, top))).toString()
  }

  function openMenu(kind: MenuKind, initial: 'selected' | 'last'): void {
    if (locked || disposed) return
    const state = source.state()
    const menu = kind === 'agent' ? agentMenu : modeMenu
    if (kind === 'mode' && !state.mode.visible) return
    if (menu.trigger.disabled) return
    if (openKind !== null) closeMenu(false)
    const entries: MenuEntry[] = []
    let selected = ''
    if (kind === 'agent') {
      entries.push({ value: '', label: state.placeholder })
      for (const option of state.options) {
        entries.push({
          value: option.value,
          label: option.label,
          ...(option.group !== undefined
            ? { group: t(option.group === 'builtin' ? 'ui.ai.agent.group.builtin' : 'ui.ai.agent.group.acp') }
            : {}),
        })
      }
      selected = state.invalid ? ASSISTANT_AGENT_INVALID_VALUE : state.selected
    } else {
      const mode = state.mode
      entries.push({ value: '', label: mode.defaultLabel })
      for (const option of mode.options) entries.push({ value: option.value, label: option.label })
      selected = mode.invalid ? ASSISTANT_AGENT_MODE_INVALID_VALUE : mode.selected
    }
    renderMenu(menu, entries, selected)
    const selectedIndex = menu.entries.findIndex(entry => entry.value === selected && !entry.disabled)
    menu.active = -1
    openKind = kind
    menu.open = true
    menu.popover.hidden = false
    registerOverlayRoot(menu.popover)
    menu.trigger.setAttribute('aria-expanded', 'true')
    menu.trigger.dataset.open = '1'
    positionMenu(menu)
    setMenuActive(menu, initial === 'last' ? menu.entries.length - 1 : (selectedIndex >= 0 ? selectedIndex : 0))
    menu.menu.focus({ preventScroll: true })
    document.addEventListener('pointerdown', onOutside, true)
    document.addEventListener('mousedown', onOutside, true)
    document.addEventListener('focusin', onFocusIn, true)
  }

  function closeMenu(returnFocus = false): void {
    if (openKind === null) return
    const menu = openKind === 'agent' ? agentMenu : modeMenu
    openKind = null
    menu.open = false
    menu.popover.hidden = true
    menu.active = -1
    menu.trigger.setAttribute('aria-expanded', 'false')
    delete menu.trigger.dataset.open
    menu.menu.removeAttribute('aria-activedescendant')
    for (const item of menu.menu.querySelectorAll<HTMLElement>('[data-active]')) delete item.dataset.active
    document.removeEventListener('pointerdown', onOutside, true)
    document.removeEventListener('mousedown', onOutside, true)
    document.removeEventListener('focusin', onFocusIn, true)
    if (returnFocus && !menu.trigger.disabled && root.isConnected && !root.closest('[hidden]')) {
      menu.trigger.focus({ preventScroll: true })
    }
  }

  function choose(menu: MenuHandle, entry: MenuEntry): void {
    if (locked || entry.disabled) return
    const kind = currentKind(menu)
    closeMenu(true)
    const state = source.state()
    if (kind === 'agent') {
      if (entry.value === ASSISTANT_AGENT_INVALID_VALUE) return
      if (entry.value === (state.invalid ? ASSISTANT_AGENT_INVALID_VALUE : state.selected)) return
      source.selectAgent(entry.value)
    } else {
      if (entry.value === ASSISTANT_AGENT_MODE_INVALID_VALUE) return
      if (entry.value === (state.mode.invalid ? ASSISTANT_AGENT_MODE_INVALID_VALUE : state.mode.selected)) return
      source.selectMode(entry.value)
    }
    refresh(false)
  }

  function handleMenuKeydown(menu: MenuHandle, e: KeyboardEvent): void {
    if (openKind !== currentKind(menu)) return
    if (e.isComposing || e.keyCode === 229) {
      e.stopPropagation()
      return
    }
    const count = menu.entries.length
    let next = -1
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      next = menu.active < 0 ? 0 : (menu.active + 1) % count
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      next = menu.active < 0 ? count - 1 : (menu.active - 1 + count) % count
    } else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = count - 1
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      const entry = menu.entries[menu.active]
      if (entry) choose(menu, entry)
      return
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closeMenu(true)
      return
    } else if (e.key === 'Tab') {
      closeMenu(false)
      return
    }
    if (next >= 0) {
      e.preventDefault()
      e.stopPropagation()
      setMenuActive(menu, next)
    }
  }

  for (const menu of [agentMenu, modeMenu]) {
    menu.menu.addEventListener('keydown', e => handleMenuKeydown(menu, e))
    menu.trigger.addEventListener('click', () => {
      if (menu.trigger.disabled) return
      if (openKind === currentKind(menu)) closeMenu(true)
      else openMenu(currentKind(menu), 'selected')
    })
    menu.trigger.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        openMenu(currentKind(menu), e.key === 'ArrowUp' ? 'last' : 'selected')
      } else if (e.key === 'Escape' && openKind === currentKind(menu)) {
        e.preventDefault()
        e.stopPropagation()
        closeMenu(true)
      }
    })
  }

  function setMenuEntries(menu: MenuHandle, entries: readonly MenuEntry[], selected: string, summary: string, disabled: boolean): void {
    if (!sameEntry(menu.entries, entries) || menu.open) {
      if (menu.open) closeMenu(false)
      renderMenu(menu, entries, selected)
    }
    menu.label.textContent = summary
    menu.trigger.disabled = disabled
  }

  function refresh(disabled: boolean): void {
    if (disposed) return
    locked = disabled
    if (disabled && openKind !== null) closeMenu(false)
    const state = source.state()
    root.hidden = !state.visible
    if (!state.visible) {
      closeMenu(false)
      agentMenu.trigger.disabled = true
      modeMenu.trigger.disabled = true
      error.hidden = true
      return
    }
    const entries: MenuEntry[] = [{ value: '', label: state.placeholder }]
    for (const option of state.options) {
      entries.push({
        value: option.value,
        label: option.label,
        ...(option.group !== undefined
          ? { group: t(option.group === 'builtin' ? 'ui.ai.agent.group.builtin' : 'ui.ai.agent.group.acp') }
          : {}),
      })
    }
    const selected = state.invalid ? ASSISTANT_AGENT_INVALID_VALUE : state.selected
    const matched = state.options.find(option => option.value === state.selected)
    const summary = state.invalid
      ? (state.error || state.placeholder)
      : (matched?.label ?? state.placeholder)
    setMenuEntries(agentMenu, entries, selected, summary, disabled)
    agentMenu.trigger.dataset.invalid = state.invalid ? '1' : '0'
    const tip = state.invalid
      ? state.error
      : `${t('ui.ai.agent.select')} · ${matched?.label ?? state.placeholder}`
    agentMenu.trigger.setAttribute('aria-label', tip)
    agentMenu.trigger.dataset.tip = tip

    const mode = state.mode
    modeMenu.trigger.hidden = !mode.visible
    if (mode.visible) {
      const modeEntries: MenuEntry[] = [{ value: '', label: mode.defaultLabel }]
      for (const option of mode.options) modeEntries.push({ value: option.value, label: option.label })
      const selectedMode = mode.invalid ? ASSISTANT_AGENT_MODE_INVALID_VALUE : mode.selected
      const current = mode.options.find(option => option.value === mode.selected)
      const modeSummary = mode.invalid
        ? (mode.error || mode.defaultLabel)
        : (current?.label ?? mode.defaultLabel)
      setMenuEntries(modeMenu, modeEntries, selectedMode, modeSummary, disabled)
      modeMenu.trigger.dataset.invalid = mode.invalid ? '1' : '0'
      const modeTip = mode.invalid
        ? mode.error
        : `${t('ui.ai.agent.mode.label')} · ${current?.label ?? mode.defaultLabel}`
      modeMenu.trigger.setAttribute('aria-label', modeTip)
      modeMenu.trigger.dataset.tip = modeTip
    } else {
      closeMenu(false)
      modeMenu.trigger.disabled = true
      modeMenu.trigger.dataset.invalid = '0'
    }

    const message = state.error || (mode.visible ? mode.error : '')
    error.hidden = message === ''
    error.textContent = message
    error.title = message
    root.dataset.invalid = state.invalid || (mode.visible && mode.invalid) ? '1' : '0'
  }

  window.addEventListener('resize', onResize)
  refresh(false)
  return {
    refresh,
    destroy: () => {
      if (disposed) return
      disposed = true
      closeMenu(false)
      window.removeEventListener('resize', onResize)
      root.remove()
    },
  }
}
