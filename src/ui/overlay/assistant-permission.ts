import { t } from '../../core/infra/msg.ts'
import type { AssistantPermissionMode, AssistantPermissionState } from '../../core/ai/assistant-permission.ts'
import { renderIcon } from '../../view/icons.ts'

export interface AssistantPermissionSource {
  state: () => AssistantPermissionState
  select: (mode: AssistantPermissionMode) => void
  /** 当前选定模型标签；没有时说明文本用通用措辞。 */
  modelLabel: () => string
}

export interface AssistantPermissionView {
  refresh: (disabled: boolean) => void
  close: () => void
  destroy: () => void
}

const MODES: readonly AssistantPermissionMode[] = ['read', 'collab']

function modeLabel(mode: AssistantPermissionMode): string {
  return t(mode === 'read' ? 'ui.ai.permission.read' : 'ui.ai.permission.collab')
}

function modeDesc(mode: AssistantPermissionMode): string {
  return t(mode === 'read' ? 'ui.ai.permission.readDesc' : 'ui.ai.permission.collabDesc')
}

let menuSeq = 0

/** 挂到 BatchCard 预留的 `[data-assistant-slot='permission']`；盾牌菜单自持 DOM 与键盘/外点关闭。 */
export function mountAssistantPermission(slot: HTMLElement, source: AssistantPermissionSource): AssistantPermissionView {
  const root = document.createElement('div')
  root.className = 'assistant-permission'
  const menuId = `assistant-permission-menu-${++menuSeq}`

  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'assistant-permission-trigger'
  trigger.setAttribute('aria-haspopup', 'menu')
  trigger.setAttribute('aria-expanded', 'false')
  trigger.setAttribute('aria-controls', menuId)
  const icon = document.createElement('span')
  icon.className = 'assistant-permission-icon'
  const label = document.createElement('span')
  label.className = 'assistant-permission-label ui-ellipsis'
  const chev = document.createElement('span')
  chev.className = 'assistant-permission-chev'
  renderIcon(chev, 'lucide:chevron-down', 'chevron-down', 'sm')
  trigger.append(icon, label, chev)

  const popover = document.createElement('div')
  popover.className = 'assistant-permission-popover'
  popover.hidden = true

  const menu = document.createElement('div')
  menu.className = 'assistant-permission-menu'
  menu.id = menuId
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', t('ui.ai.permission.label'))
  menu.tabIndex = -1

  const options = new Map<AssistantPermissionMode, HTMLButtonElement>()
  const checks = new Map<AssistantPermissionMode, HTMLElement>()
  for (const mode of MODES) {
    const option = document.createElement('button')
    option.type = 'button'
    option.className = 'assistant-permission-option'
    option.id = `${menuId}-${mode}`
    option.dataset.mode = mode
    option.setAttribute('role', 'menuitemradio')
    option.setAttribute('aria-checked', 'false')
    option.tabIndex = -1
    const check = document.createElement('span')
    check.className = 'assistant-permission-check'
    const text = document.createElement('span')
    text.className = 'assistant-permission-option-text'
    const name = document.createElement('span')
    name.className = 'assistant-permission-option-name ui-ellipsis'
    name.textContent = modeLabel(mode)
    const desc = document.createElement('span')
    desc.className = 'assistant-permission-option-desc'
    desc.textContent = modeDesc(mode)
    text.append(name, desc)
    option.append(check, text)
    option.addEventListener('mouseenter', () => {
      if (open) setActive(MODES.indexOf(mode))
    })
    option.addEventListener('mousedown', e => e.preventDefault())
    option.addEventListener('click', e => {
      e.preventDefault()
      e.stopPropagation()
      choose(mode)
    })
    options.set(mode, option)
    checks.set(mode, check)
    menu.append(option)
  }

  const note = document.createElement('p')
  note.className = 'assistant-permission-note'
  const keys = document.createElement('p')
  keys.className = 'assistant-permission-keys'
  keys.textContent = t('ui.ai.permission.keys')
  popover.append(menu, note, keys)
  root.append(trigger, popover)

  let open = false
  let locked = false
  let active = -1
  let renderedMode: AssistantPermissionMode | null = null
  let renderedModel = ''

  const onOutside = (e: Event) => {
    if (!open) return
    const target = e.target
    if (target instanceof Node && root.contains(target)) return
    closeMenu(false)
  }
  const onFocusIn = (e: FocusEvent) => {
    if (!open) return
    const target = e.target
    if (target instanceof Node && root.contains(target)) return
    closeMenu(false)
  }
  const onResize = () => {
    if (open) closeMenu(false)
  }

  function closeMenu(returnFocus = false) {
    if (!open) return
    open = false
    popover.hidden = true
    delete root.dataset.open
    trigger.setAttribute('aria-expanded', 'false')
    menu.removeAttribute('aria-activedescendant')
    active = -1
    for (const option of options.values()) delete option.dataset.active
    document.removeEventListener('pointerdown', onOutside, true)
    document.removeEventListener('mousedown', onOutside, true)
    document.removeEventListener('focusin', onFocusIn, true)
    if (returnFocus && !trigger.disabled && root.isConnected && !root.closest('[hidden]')) {
      trigger.focus({ preventScroll: true })
    }
  }

  function setActive(index: number) {
    const items = MODES.map(mode => options.get(mode)!)
    const next = Math.min(Math.max(index, 0), items.length - 1)
    active = next
    for (let i = 0; i < items.length; i++) {
      if (i === next) items[i]!.dataset.active = '1'
      else delete items[i]!.dataset.active
    }
    const current = items[next]!
    menu.setAttribute('aria-activedescendant', current.id)
    current.scrollIntoView?.({ block: 'nearest' })
  }

  function positionPopover() {
    popover.style.left = CSS.px(0).toString()
    const rect = root.getBoundingClientRect()
    const composerRect = root.closest('.batch-composer')?.getBoundingClientRect()
    const hasComposer = composerRect !== undefined && composerRect.width > 0
    const viewport = window.innerWidth || document.documentElement.clientWidth || 0
    const margin = 8
    const available = hasComposer ? composerRect.width - margin * 2 : (viewport || 320) - margin * 2
    const width = Math.max(200, Math.min(280, available))
    popover.style.width = CSS.px(width).toString()
    const leftBound = hasComposer ? Math.max(margin, composerRect.left + margin) : margin
    const rightBound = hasComposer ? Math.min(viewport || 340, composerRect.right) : (viewport || 340)
    const maxLeft = Math.max(leftBound, rightBound - margin - width)
    const left = Math.min(Math.max(rect.left, leftBound), maxLeft)
    popover.style.left = CSS.px(Number.isFinite(left - rect.left) ? left - rect.left : 0).toString()
  }

  function openMenu(initial: 'selected' | 'last') {
    if (open || locked || trigger.disabled) return
    open = true
    popover.hidden = false
    root.dataset.open = '1'
    trigger.setAttribute('aria-expanded', 'true')
    positionPopover()
    const selected = MODES.indexOf(source.state().mode)
    const index = initial === 'last' ? MODES.length - 1 : (selected >= 0 ? selected : 0)
    setActive(index)
    menu.focus({ preventScroll: true })
    document.addEventListener('pointerdown', onOutside, true)
    document.addEventListener('mousedown', onOutside, true)
    document.addEventListener('focusin', onFocusIn, true)
  }

  function choose(mode: AssistantPermissionMode) {
    if (locked || trigger.disabled) return
    closeMenu(true)
    if (mode === source.state().mode) return
    source.select(mode)
    refresh(locked)
  }

  const onMenuKeydown = (e: KeyboardEvent) => {
    if (!open) return
    if (e.isComposing || e.keyCode === 229) {
      e.stopPropagation()
      return
    }
    let next = -1
    if (e.key === 'ArrowDown') next = active < 0 ? 0 : (active + 1) % MODES.length
    else if (e.key === 'ArrowUp') next = active < 0 ? MODES.length - 1 : (active - 1 + MODES.length) % MODES.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = MODES.length - 1
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      const mode = MODES[active]
      if (mode) choose(mode)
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
      setActive(next)
    }
  }

  trigger.addEventListener('click', () => {
    if (trigger.disabled) return
    if (open) closeMenu(true)
    else openMenu('selected')
  })
  trigger.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      openMenu(e.key === 'ArrowUp' ? 'last' : 'selected')
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      e.stopPropagation()
      closeMenu(true)
    }
  })
  menu.addEventListener('keydown', onMenuKeydown)

  function refresh(disabled: boolean) {
    locked = disabled
    trigger.disabled = disabled
    if (disabled && open) closeMenu(false)
    const { mode } = source.state()
    if (mode !== renderedMode) {
      renderedMode = mode
      root.dataset.mode = mode
      label.textContent = modeLabel(mode)
      renderIcon(icon, mode === 'collab' ? 'lucide:shield-check' : 'lucide:shield', 'shield', 'sm')
      trigger.setAttribute('aria-label', `${t('ui.ai.permission.label')} · ${modeLabel(mode)}`)
      trigger.dataset.tip = t('ui.ai.permission.tip', { mode: modeLabel(mode) })
      for (const item of MODES) {
        const option = options.get(item)!
        const selected = item === mode
        option.setAttribute('aria-checked', String(selected))
        if (selected) option.dataset.selected = '1'
        else delete option.dataset.selected
        const check = checks.get(item)!
        check.replaceChildren()
        if (selected) renderIcon(check, 'lucide:check', 'check', 'sm')
      }
    }
    const model = source.modelLabel().trim()
    if (model !== renderedModel) {
      renderedModel = model
      note.textContent = model ? t('ui.ai.permission.noteModel', { model }) : t('ui.ai.permission.note')
    }
  }

  window.addEventListener('resize', onResize)
  slot.replaceChildren(root)
  refresh(false)
  return {
    refresh,
    close: () => closeMenu(false),
    destroy: () => {
      closeMenu(false)
      window.removeEventListener('resize', onResize)
      root.remove()
    },
  }
}
