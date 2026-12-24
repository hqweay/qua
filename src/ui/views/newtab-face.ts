/**
 * 中心新页签的空态：一列起步动作（图标 ＋ 名字 ＋ 键位提示）。
 *
 * 行视觉直接复用侧槽空页签启动器的 `.dock-launcher-*` 行类（一份 CSS，不复制规则）；
 * 本组件只负责居中容器、焦点默认落第一行与键盘上下行。动作表与执行由装配层给。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { menuKeyAction } from '../overlay/menu-key.ts'

export interface NewTabActionItem {
  id: string
  label: string
  icon: string
  keyHint?: string
}

export interface NewTabFaceDeps {
  actions: readonly NewTabActionItem[]
  choose: (id: string) => void
  /** 最近关闭的几张（空就不画这一段） */
  recent?: { title: string; items: readonly NewTabActionItem[]; open: (id: string) => void }
}

export class NewTabFace {
  readonly root: HTMLElement
  private readonly buttons: HTMLButtonElement[] = []

  constructor(deps: NewTabFaceDeps) {
    this.root = document.createElement('div')
    this.root.className = 'dock-launcher newtab-face'
    this.root.tabIndex = -1
    this.root.setAttribute('role', 'group')
    this.root.setAttribute('aria-label', t('ui.tabs.blankTitle'))

    this.root.append(this.section(deps.actions, deps.choose))
    if (deps.recent && deps.recent.items.length > 0) {
      const title = document.createElement('div')
      title.className = 'newtab-recent-title'
      title.textContent = deps.recent.title
      this.root.append(title, this.section(deps.recent.items, deps.recent.open))
    }

    this.root.addEventListener('keydown', (e) => {
      const action = menuKeyAction({ key: e.key, isComposing: e.isComposing, shiftKey: e.shiftKey })
      if (action !== 'down' && action !== 'up') return
      if (this.buttons.length === 0) return
      const at = this.buttons.indexOf(document.activeElement as HTMLButtonElement)
      const next = (at + (action === 'down' ? 1 : -1) + this.buttons.length) % this.buttons.length
      e.preventDefault()
      e.stopPropagation()
      this.buttons[next]!.focus({ preventScroll: true })
    })
  }

  private section(items: readonly NewTabActionItem[], choose: (id: string) => void): HTMLElement {
    const list = document.createElement('div')
    list.className = 'dock-launcher-list'
    for (const item of items) {
      const el = document.createElement('button')
      el.type = 'button'
      el.className = 'dock-launcher-item'
      el.dataset.action = item.id
      const icon = document.createElement('span')
      icon.className = 'dock-launcher-icon'
      icon.setAttribute('aria-hidden', 'true')
      renderIcon(icon, item.icon, 'file-text', 'md')
      const label = document.createElement('span')
      label.className = 'dock-launcher-label ui-ellipsis'
      label.textContent = item.label
      el.append(icon, label)
      if (item.keyHint) {
        const key = document.createElement('span')
        key.className = 'dock-launcher-key'
        key.textContent = item.keyHint
        el.append(key)
      }
      // 焦点＝高亮：共用启动器行的 [data-active='1'] 规则，不另写一套 focus 样式
      el.addEventListener('focus', () => el.setAttribute('data-active', '1'))
      el.addEventListener('blur', () => el.removeAttribute('data-active'))
      el.addEventListener('click', () => choose(item.id))
      this.buttons.push(el)
      list.append(el)
    }
    return list
  }

  /** 焦点落进空态：隐藏正文若还留着焦点，方向键／回车就会改到看不见的行 */
  focus(): void {
    const first = this.buttons[0]
    if (first) first.focus({ preventScroll: true })
    else this.root.focus({ preventScroll: true })
  }
}
