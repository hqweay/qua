/**
 * 统一空态（设计稿 05）：标题说清缺什么 ＋ 一句解释 ＋ 紫色主按钮（下一步）＋ 次入口。
 *
 * 为什么收成一个构造函数：空态此前每处手拼「一句话／一句话＋按钮」，
 * 有的只有灰字、有的按钮是白底次要样式，用户看不出下一步该点哪里。
 * 几何与语气只在 `.ui-empty*` 原语里有一份（primitives.css），这里只拼 DOM。
 */
import { renderIcon } from '../../view/icons.ts'

export interface EmptyAction {
  label: string
  onClick: () => void
}

export interface EmptyStateOpts {
  title: string
  hint?: string
  icon?: string
  primary?: EmptyAction
  secondary?: EmptyAction
  /** 额外类名（宿主沿用旧钩子时带上，例如搜索面的 `search-face-note`） */
  className?: string
}

export function emptyState(o: EmptyStateOpts): HTMLElement {
  const root = document.createElement('div')
  root.className = o.className ? `ui-empty ${o.className}` : 'ui-empty'
  if (o.icon) {
    const ico = document.createElement('span')
    ico.className = 'ui-empty-icon'
    ico.setAttribute('aria-hidden', 'true')
    renderIcon(ico, o.icon, 'inbox')
    root.appendChild(ico)
  }
  const title = document.createElement('p')
  title.className = 'ui-empty-title'
  title.textContent = o.title
  root.appendChild(title)
  if (o.hint) {
    const hint = document.createElement('p')
    hint.className = 'ui-empty-hint'
    hint.textContent = o.hint
    root.appendChild(hint)
  }
  if (o.primary || o.secondary) {
    const actions = document.createElement('div')
    actions.className = 'ui-empty-actions'
    const add = (action: EmptyAction, cls: string): void => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = cls
      btn.textContent = action.label
      btn.addEventListener('click', action.onClick)
      actions.appendChild(btn)
    }
    if (o.primary) add(o.primary, 'ui-empty-primary')
    if (o.secondary) add(o.secondary, 'ui-empty-secondary')
    root.appendChild(actions)
  }
  return root
}
