/**
 * 侧聊面板外壳：覆盖在助手卡片内的右侧 sheet（窄槽占满），只提供标题栏、
 * 关闭/另存为新会话入口与卡片宿主；消息流与输入框复用独立的 BatchCard。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'

export interface AssistantSideChatPanelOptions {
  onClose: () => void
  onPromote?: () => void
}

export interface AssistantSideChatPanelHandle {
  root: HTMLElement
  cardHost: HTMLElement
  setPromoteEnabled(enabled: boolean): void
  destroy(): void
}

export function createAssistantSideChatPanel(options: AssistantSideChatPanelOptions): AssistantSideChatPanelHandle {
  const doc = document
  const root = doc.createElement('aside')
  root.className = 'batch-side'
  root.dataset.sideChat = '1'
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', t('ui.ai.side.title'))

  const head = doc.createElement('header')
  head.className = 'batch-side-head'
  const heading = doc.createElement('div')
  heading.className = 'batch-side-heading'
  const mark = doc.createElement('span')
  mark.className = 'batch-side-ico'
  mark.setAttribute('aria-hidden', 'true')
  renderIcon(mark, 'lucide:messages-square', 'messages-square', 'sm')
  const titles = doc.createElement('div')
  titles.className = 'batch-side-titles'
  const title = doc.createElement('strong')
  title.className = 'batch-side-title ui-ellipsis'
  title.textContent = t('ui.ai.side.title')
  const sub = doc.createElement('span')
  sub.className = 'batch-side-sub ui-ellipsis'
  sub.textContent = t('ui.ai.side.sub')
  sub.dataset.tip = t('ui.ai.side.sub')
  titles.append(title, sub)
  heading.append(mark, titles)

  const actions = doc.createElement('div')
  actions.className = 'batch-side-actions'
  let promote: HTMLButtonElement | null = null
  if (options.onPromote) {
    promote = doc.createElement('button')
    promote.type = 'button'
    promote.className = 'batch-side-promote'
    promote.textContent = t('ui.ai.side.promote')
    promote.setAttribute('aria-label', t('ui.ai.side.promote'))
    promote.dataset.tip = t('ui.ai.side.promoteTip')
    promote.disabled = true
    promote.onclick = () => {
      if (!promote?.disabled) options.onPromote?.()
    }
    actions.append(promote)
  }
  const close = doc.createElement('button')
  close.type = 'button'
  close.className = 'batch-icon-btn batch-side-close'
  close.setAttribute('aria-label', t('ui.ai.side.close'))
  close.dataset.tip = t('ui.ai.side.close')
  renderIcon(close, 'lucide:x', 'x', 'sm')
  close.onclick = () => options.onClose()
  actions.append(close)
  head.append(heading, actions)

  const cardHost = doc.createElement('div')
  cardHost.className = 'batch-side-card'
  root.append(head, cardHost)

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      options.onClose()
      return
    }
    if (event.key !== 'Tab' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
    const focusable = [...root.querySelectorAll<HTMLElement>(
      'button, select, textarea, input, summary, [tabindex]:not([tabindex="-1"])',
    )].filter(el => !el.hidden && !el.closest('[hidden]') && !(el as HTMLButtonElement).disabled
      && el.tabIndex >= 0 && el.getClientRects().length > 0)
    if (!focusable.length) return
    const first = focusable[0]!
    const last = focusable[focusable.length - 1]!
    const active = doc.activeElement
    if (active === last || !root.contains(active)) {
      event.preventDefault()
      event.stopPropagation()
      first.focus()
    }
  }
  root.addEventListener('keydown', onKeyDown)

  return {
    root,
    cardHost,
    setPromoteEnabled(enabled: boolean) {
      if (!promote) return
      promote.disabled = !enabled
      promote.dataset.enabled = String(enabled)
    },
    destroy() {
      root.removeEventListener('keydown', onKeyDown)
      root.remove()
    },
  }
}
