/**
 * Empty-tab launcher: the "open a panel" list T3-style adapted to Qua.
 *
 * Pure UI: items/callbacks come from the assembly layer; the launcher only paints
 * icon + name + hint/reason, tracks hover/keyboard highlight and reports the picked
 * panel id. Esc is deliberately not consumed so outer Esc handlers keep working.
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { menuKeyAction } from '../overlay/menu-key.ts'

export interface DockLauncherItem {
  id: string
  label: string
  icon: string
  hint?: string
  keyHint?: string
  disabled: boolean
}

interface RowRef {
  item: DockLauncherItem
  el: HTMLButtonElement
}

export class DockLauncher {
  readonly el: HTMLElement
  private readonly listEl: HTMLElement
  private readonly rows = new Map<string, RowRef>()
  private signature = ''
  private choose: (id: string) => void = () => {}
  private activeId: string | null = null

  constructor() {
    this.el = document.createElement('div')
    this.el.className = 'dock-launcher'
    this.el.tabIndex = 0
    this.el.setAttribute('role', 'group')
    this.el.setAttribute('aria-label', t('ui.dock.launcherTitle'))

    const inner = document.createElement('div')
    inner.className = 'dock-launcher-inner'
    const title = document.createElement('h3')
    title.className = 'dock-launcher-title'
    title.textContent = t('ui.dock.launcherTitle')
    this.listEl = document.createElement('div')
    this.listEl.className = 'dock-launcher-list'
    inner.append(title, this.listEl)
    this.el.append(inner)
    // 指针离开启动器即撤掉悬停高亮：否则指针扫过再移开，旧高亮会冒充键盘当前项
    this.el.addEventListener('mouseleave', () => this.setActive(null))

    this.el.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return
      const action = menuKeyAction({ key: e.key, isComposing: e.isComposing, shiftKey: e.shiftKey })
      if (action === 'down') {
        e.preventDefault()
        e.stopPropagation()
        this.move(1)
      } else if (action === 'up') {
        e.preventDefault()
        e.stopPropagation()
        this.move(-1)
      } else if (action === 'pick') {
        const row = this.activeId ? this.rows.get(this.activeId) : undefined
        if (!row || row.item.disabled) return
        e.preventDefault()
        e.stopPropagation()
        this.pick(row.item.id)
      }
      // Escape 与其它键不拦：交回外层/全局（例如收起助手、焦点迁回）。
    })
  }

  sync(items: readonly DockLauncherItem[], choose: (id: string) => void): void {
    this.choose = choose
    const signature = JSON.stringify(items)
    if (signature === this.signature) return
    this.signature = signature
    const enabled = new Set(items.filter((item) => !item.disabled).map((item) => item.id))
    if (this.activeId !== null && !enabled.has(this.activeId)) this.activeId = null

    const live = new Set(items.map((item) => item.id))
    for (const [id, row] of this.rows) {
      if (live.has(id)) continue
      row.el.remove()
      this.rows.delete(id)
    }

    for (const item of items) {
      let row = this.rows.get(item.id)
      if (!row) {
        const el = document.createElement('button')
        el.type = 'button'
        el.className = 'dock-launcher-item'
        el.tabIndex = -1
        el.dataset.panelId = item.id
        el.addEventListener('click', () => {
          const current = this.rows.get(item.id)
          if (!current || current.item.disabled) return
          this.pick(item.id)
        })
        el.addEventListener('mouseenter', () => {
          const current = this.rows.get(item.id)
          if (!current || current.item.disabled) return
          this.setActive(item.id)
        })
        row = { item, el }
        this.rows.set(item.id, row)
        this.listEl.appendChild(el)
      }
      this.paintRow(row, item)
    }
    // 保持数据顺序（tab 顺序变化时只搬已存在节点）
    items.forEach((item, index) => {
      const row = this.rows.get(item.id)
      if (!row) return
      const at = this.listEl.children[index] ?? null
      if (at !== row.el) this.listEl.insertBefore(row.el, at)
    })
    this.paintActive()
  }

  private paintRow(row: RowRef, item: DockLauncherItem): void {
    row.item = item
    const el = row.el
    el.disabled = item.disabled
    el.dataset.disabled = item.disabled ? '1' : '0'
    const tip = item.hint ? `${item.label} · ${item.hint}` : item.label
    el.dataset.tip = tip
    el.setAttribute('aria-label', tip)
    const icon = document.createElement('span')
    icon.className = 'dock-launcher-icon'
    icon.setAttribute('aria-hidden', 'true')
    renderIcon(icon, item.icon, 'file-text', 'md')
    const label = document.createElement('span')
    label.className = 'dock-launcher-label ui-ellipsis'
    label.textContent = item.label
    const children: HTMLElement[] = [icon, label]
    if (item.hint) {
      const hint = document.createElement('span')
      hint.className = 'dock-launcher-hint ui-ellipsis'
      hint.textContent = item.hint
      children.push(hint)
    }
    if (item.keyHint) {
      const key = document.createElement('span')
      key.className = 'dock-launcher-key'
      key.textContent = item.keyHint
      children.push(key)
    }
    el.replaceChildren(...children)
  }

  private enabledRows(): RowRef[] {
    return [...this.rows.values()].filter((row) => !row.item.disabled)
  }

  private move(delta: number): void {
    const enabled = this.enabledRows()
    if (enabled.length === 0) return
    const current = this.activeId === null ? -1 : enabled.findIndex((row) => row.item.id === this.activeId)
    const next =
      current < 0
        ? delta > 0
          ? 0
          : enabled.length - 1
        : (current + delta + enabled.length) % enabled.length
    this.setActive(enabled[next]!.item.id)
    enabled[next]!.el.scrollIntoView({ block: 'nearest' })
  }

  private setActive(id: string | null): void {
    this.activeId = id
    this.paintActive()
  }

  private paintActive(): void {
    for (const [id, row] of this.rows) {
      if (id === this.activeId) row.el.dataset.active = '1'
      else delete row.el.dataset.active
    }
  }

  private pick(id: string): void {
    this.choose(id)
  }
}
