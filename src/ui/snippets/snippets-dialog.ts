/**
 * 代码片段独立管理弹窗：一个 backdrop/dialog 外壳，内容由共享 `SnippetsManager` 提供。
 *
 * 大屏 min(1000px, 92vw) × 80vh；窄屏由管理器的容器查询分层（列表 ↔ 编辑）。
 * 焦点圈定（Tab 循环）、Esc/遮罩关闭（未保存先确认）、关闭归还焦点均在此实现；
 * Esc 经 Layers.captureEscape 参与统一浮层分层（确认框优先于弹窗）。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { captureFocus, type FocusReturn } from '../overlay/focus-return.ts'
import type { SnippetsManager } from './snippets-manager.ts'

export interface SnippetsDialogDeps {
  manager: SnippetsManager
  /** 经 Layers.captureEscape 注册；未提供时退回弹窗自己的 document 监听 */
  registerEscape?: (close: () => void) => () => void
}

export class SnippetsDialog {
  private readonly deps: SnippetsDialogDeps
  private backdrop: HTMLElement | null = null
  private dialog: HTMLElement | null = null
  private openState = false
  private closing = false
  private focusReturn: FocusReturn | null = null
  private releaseEscape: (() => void) | null = null
  private fallbackKeydown: ((e: KeyboardEvent) => void) | null = null

  constructor(deps: SnippetsDialogDeps) {
    this.deps = deps
  }

  isOpen(): boolean {
    return this.openState
  }

  open(): void {
    if (this.openState) {
      this.dialog?.focus()
      return
    }
    this.focusReturn = captureFocus()
    const backdrop = document.createElement('div')
    backdrop.className = 'snippets-backdrop'
    backdrop.dataset.snippetsBackdrop = ''
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) void this.requestClose()
    })

    const dialog = document.createElement('div')
    dialog.className = 'snippets-dialog'
    dialog.dataset.snippetsDialog = ''
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.setAttribute('aria-label', t('ui.snippets.managerTitle'))
    dialog.tabIndex = -1

    const head = document.createElement('header')
    head.className = 'snippets-dialog-head'
    const title = document.createElement('h1')
    title.className = 'snippets-dialog-title'
    title.textContent = t('ui.snippets.managerTitle')
    const actions = document.createElement('div')
    actions.className = 'snippets-dialog-actions'
    const more = document.createElement('button')
    more.type = 'button'
    more.className = 'ui-btn snippets-icon-btn'
    more.dataset.snippetsMore = ''
    more.dataset.tip = t('ui.snippets.moreTitle')
    more.setAttribute('aria-label', t('ui.snippets.moreTitle'))
    renderIcon(more, 'lucide:ellipsis', 'ellipsis', 'sm')
    more.addEventListener('click', () => this.deps.manager.openMore(more))
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'ui-btn snippets-icon-btn'
    close.dataset.snippetsDialogClose = ''
    close.dataset.tip = t('ui.snippets.closeDialog')
    close.setAttribute('aria-label', t('ui.snippets.closeDialog'))
    renderIcon(close, 'lucide:x', 'x', 'sm')
    close.addEventListener('click', () => void this.requestClose())
    actions.append(more, close)
    head.append(title, actions)

    const body = document.createElement('div')
    body.className = 'snippets-dialog-body'
    dialog.append(head, body)
    backdrop.append(dialog)

    dialog.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') this.trapTab(e)
    })

    this.backdrop = backdrop
    this.dialog = dialog
    this.openState = true
    this.closing = false
    document.body.append(backdrop)
    this.deps.manager.mount(body)
    this.deps.manager.focusInitial()

    const closeByEsc = (): void => {
      void this.requestClose()
    }
    if (this.deps.registerEscape) this.releaseEscape = this.deps.registerEscape(closeByEsc)
    else {
      const onKey = (e: KeyboardEvent): void => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.preventDefault()
        closeByEsc()
      }
      this.fallbackKeydown = onKey
      document.addEventListener('keydown', onKey, true)
    }
  }

  async requestClose(): Promise<void> {
    if (!this.openState || this.closing) return
    this.closing = true
    const ok = await this.deps.manager.prepareClose()
    if (!ok) {
      this.closing = false
      return
    }
    const backdrop = this.backdrop
    const fr = this.focusReturn
    this.releaseEscape?.()
    this.releaseEscape = null
    if (this.fallbackKeydown) {
      document.removeEventListener('keydown', this.fallbackKeydown, true)
      this.fallbackKeydown = null
    }
    this.deps.manager.unmount()
    backdrop?.remove()
    this.backdrop = null
    this.dialog = null
    this.openState = false
    this.closing = false
    this.focusReturn = null
    fr?.restore(backdrop)
  }

  private trapTab(e: KeyboardEvent): void {
    const dialog = this.dialog
    if (!dialog) return
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]',
      ),
    ).filter((el) => el.hidden !== true && el.getClientRects().length > 0)
    if (focusables.length === 0) {
      e.preventDefault()
      dialog.focus()
      return
    }
    const first = focusables[0]!
    const last = focusables[focusables.length - 1]!
    const active = document.activeElement
    if (e.shiftKey) {
      if (active === first || !(active instanceof Node) || !dialog.contains(active)) {
        e.preventDefault()
        last.focus()
      }
    } else if (active === last || !(active instanceof Node) || !dialog.contains(active)) {
      e.preventDefault()
      first.focus()
    }
  }
}
