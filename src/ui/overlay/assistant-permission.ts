import { t } from '../../core/infra/msg.ts'
import type { AssistantPermissionMode, AssistantPermissionState } from '../../core/ai/assistant-permission.ts'
import { fixedSpace } from '../../view/fixed-space.ts'
import { renderIcon } from '../../view/icons.ts'
import { registerOverlayRoot } from '../../view/overlay-roots.ts'

export interface AssistantPermissionSource {
  state: () => AssistantPermissionState
  select: (mode: AssistantPermissionMode) => void
}

export interface AssistantPermissionView {
  focus: () => void
  refresh: (disabled: boolean) => void
  close: () => void
  destroy: () => void
}

const MODES: readonly AssistantPermissionMode[] = ['read', 'approval', 'full']

const MODE_ICON: Record<AssistantPermissionMode, string> = {
  read: 'lucide:book-open',
  approval: 'lucide:shield',
  full: 'lucide:shield-off',
}

function modeLabel(mode: AssistantPermissionMode): string {
  return t(mode === 'read' ? 'ui.ai.permission.read' : mode === 'approval' ? 'ui.ai.permission.approval' : 'ui.ai.permission.full')
}

function modeDesc(mode: AssistantPermissionMode): string {
  return t(mode === 'read' ? 'ui.ai.permission.readDesc' : mode === 'approval' ? 'ui.ai.permission.approvalDesc' : 'ui.ai.permission.fullDesc')
}

let menuSeq = 0

/** 挂到 BatchCard 预留的 `[data-assistant-slot='permission']`；两档权限分段菜单自持 DOM 与键盘/外点关闭。 */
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
  const chevron = document.createElement('span')
  chevron.className = 'assistant-permission-chev'
  renderIcon(chevron, 'lucide:chevron-up', 'chevron-up', 'sm')
  trigger.append(icon, label, chevron)

  const popover = document.createElement('div')
  popover.className = 'assistant-permission-popover'
  popover.hidden = true

  const menu = document.createElement('div')
  menu.className = 'assistant-permission-menu'
  menu.id = menuId
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', t('ui.ai.permission.label'))
  menu.tabIndex = -1

  const heading = document.createElement('div')
  heading.className = 'assistant-permission-heading'
  heading.textContent = t('ui.ai.permission.label')

  const segmented = document.createElement('div')
  segmented.className = 'assistant-permission-segmented'
  segmented.setAttribute('role', 'radiogroup')
  segmented.setAttribute('aria-label', t('ui.ai.permission.label'))

  const options = new Map<AssistantPermissionMode, HTMLButtonElement>()
  for (const mode of MODES) {
    const option = document.createElement('button')
    option.type = 'button'
    option.className = 'assistant-permission-option'
    option.id = `${menuId}-${mode}`
    option.dataset.mode = mode
    option.setAttribute('role', 'radio')
    option.setAttribute('aria-checked', 'false')
    option.setAttribute('aria-label', modeLabel(mode))
    option.dataset.tip = modeDesc(mode)
    option.tabIndex = -1
    const optionIcon = document.createElement('span')
    optionIcon.className = 'assistant-permission-option-icon'
    renderIcon(optionIcon, MODE_ICON[mode], 'shield', 'sm')
    option.append(optionIcon)
    option.addEventListener('mouseenter', () => {
      if (open) {
        const index = MODES.indexOf(mode)
        if (index >= 0) setActive(index)
      }
    })
    option.addEventListener('mousedown', e => e.preventDefault())
    option.addEventListener('click', e => {
      e.preventDefault()
      e.stopPropagation()
      choose(mode)
    })
    options.set(mode, option)
    segmented.append(option)
  }

  const preview = document.createElement('div')
  preview.className = 'assistant-permission-preview'
  const previewName = document.createElement('div')
  previewName.className = 'assistant-permission-preview-name'
  const desc = document.createElement('p')
  desc.className = 'assistant-permission-option-desc'
  preview.append(previewName, desc)

  menu.append(heading, segmented, preview)
  popover.append(menu)
  root.append(trigger, popover)

  let open = false
  let locked = false
  let active = -1
  let renderedMode: AssistantPermissionMode | null = null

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

  function paintPreview(mode: AssistantPermissionMode): void {
    previewName.textContent = modeLabel(mode)
    desc.textContent = modeDesc(mode)
    preview.dataset.mode = mode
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
    paintPreview(MODES[next]!)
  }

  function positionPopover() {
    const space = fixedSpace(popover)
    const rect = space.rect(trigger.getBoundingClientRect())
    const margin = 8
    const gap = 6
    const host = trigger.closest('.batch-composer')
    const composer = host ? space.rect(host.getBoundingClientRect()) : undefined
    const viewportWidth = space.vw || 320
    const viewportHeight = space.vh || 320
    const composerFits = composer !== undefined && composer.width >= 220
    const width = Math.min(288, Math.max(0, (composerFits ? composer.width : viewportWidth) - margin * 2))
    popover.style.width = CSS.px(width).toString()
    const leftBound = composerFits ? Math.max(margin, composer.left + margin) : margin
    const rightBound = composerFits ? Math.min(viewportWidth - margin, composer.right - margin) : viewportWidth - margin
    const maxLeft = Math.max(leftBound, rightBound - width)
    const left = Math.min(Math.max(leftBound, rect.right - width), maxLeft)
    popover.style.left = CSS.px(left).toString()
    const ceiling = Math.max(120, viewportHeight - margin * 2)
    const above = rect.top - gap - margin
    const maxHeight = Math.max(Math.min(ceiling, 120), Math.min(360, ceiling, above > 0 ? above : ceiling))
    popover.style.maxHeight = CSS.px(Math.floor(maxHeight)).toString()
    const height = Math.min(popover.offsetHeight, maxHeight)
    const top = Math.max(margin, rect.top - gap - height)
    popover.style.top = CSS.px(Math.floor(top)).toString()
  }

  function openMenu(initial: 'selected' | 'last') {
    if (open || locked || trigger.disabled) return
    open = true
    popover.hidden = false
    registerOverlayRoot(popover)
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
    const same = mode === source.state().mode
    closeMenu(false)
    if (!same) {
      source.select(mode)
      refresh(locked)
    }
    if (trigger.isConnected && !trigger.disabled && !root.closest('[hidden]')) {
      trigger.focus({ preventScroll: true })
    }
  }

  const onMenuKeydown = (e: KeyboardEvent) => {
    if (!open) return
    if (e.isComposing || e.keyCode === 229) {
      e.stopPropagation()
      return
    }
    let next = -1
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = active < 0 ? 0 : (active + 1) % MODES.length
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = active < 0 ? MODES.length - 1 : (active - 1 + MODES.length) % MODES.length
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
      renderIcon(icon, MODE_ICON[mode], 'shield', 'md')
      trigger.setAttribute('aria-label', `${t('ui.ai.permission.label')} · ${modeLabel(mode)}`)
      trigger.dataset.tip = t('ui.ai.permission.triggerTip', { mode: modeLabel(mode), desc: modeDesc(mode) })
      for (const item of MODES) {
        const option = options.get(item)!
        const selected = item === mode
        option.setAttribute('aria-checked', String(selected))
        if (selected) option.dataset.selected = '1'
        else delete option.dataset.selected
      }
      if (!open) paintPreview(mode)
    }
  }

  window.addEventListener('resize', onResize)
  slot.replaceChildren(root)
  refresh(false)
  return {
    refresh,
    focus: () => trigger.focus({ preventScroll: true }),
    close: () => closeMenu(false),
    destroy: () => {
      closeMenu(false)
      window.removeEventListener('resize', onResize)
      root.remove()
    },
  }
}
