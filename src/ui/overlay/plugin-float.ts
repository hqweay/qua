/**
 * **插件面板的浮窗**：居中的任务窗口，host 自己画 chrome 与隔离页面。
 *
 * 与侧槽卡的区别只有外壳：同一份面板 body（iframe／未启用提示）搬进来，
 * 不改变插件的权限、消息与生命周期。关闭是显式动作（✕／Esc／点背板）；
 * 背板点击只在按下与松开都落在空白处时生效，拖选文字滑出去不关窗。
 */
import { renderIcon } from '../../view/icons.ts'
import { registerOverlayRoot } from '../../view/overlay-roots.ts'
import { captureFocus } from './focus-return.ts'
import type { Layers } from './layers.ts'
import { dismissFloating } from './overlay-dismiss.ts'

export interface FloatingPanelOpen {
  title: string
  icon?: string
  body: HTMLElement
  layers: Layers
  closeLabel: string
  onClose?: () => void
}

export interface FloatingPanelHandle {
  close(): void
  focus(): void
  isOpen(): boolean
}

export function openFloatingPanel(o: FloatingPanelOpen): FloatingPanelHandle {
  const back = captureFocus()
  const veil = document.createElement('div')
  veil.className = 'plugin-float-backdrop'
  veil.dataset.pluginFloat = '1'
  const win = document.createElement('div')
  win.className = 'plugin-float'
  win.tabIndex = -1
  win.setAttribute('role', 'dialog')
  win.setAttribute('aria-modal', 'true')
  win.setAttribute('aria-label', o.title)

  const head = document.createElement('header')
  head.className = 'plugin-float-head'
  const ico = document.createElement('span')
  ico.className = 'plugin-float-icon'
  ico.setAttribute('aria-hidden', 'true')
  renderIcon(ico, o.icon, 'puzzle', 'sm')
  const title = document.createElement('span')
  title.className = 'plugin-float-title ui-ellipsis ui-ellipsis-grow'
  title.textContent = o.title
  title.title = o.title
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'plugin-float-close'
  closeBtn.textContent = '✕'
  closeBtn.setAttribute('aria-label', o.closeLabel)
  closeBtn.dataset.tip = o.closeLabel
  closeBtn.addEventListener('click', () => close())

  const body = document.createElement('div')
  body.className = 'plugin-float-body'
  body.append(o.body)
  head.append(ico, title, closeBtn)
  win.append(head, body)
  veil.append(win)

  let closed = false
  let offEsc: (() => void) | null = null
  function close(): void {
    if (closed) return
    closed = true
    offEsc?.()
    offEsc = null
    o.onClose?.()
    back.restore(veil)
    dismissFloating(veil)
  }

  let downOnBackdrop = false
  veil.addEventListener('pointerdown', (e) => {
    downOnBackdrop = e.target === veil
  })
  veil.addEventListener('click', (e) => {
    if (downOnBackdrop && e.target === veil) close()
    downOnBackdrop = false
  })

  document.body.append(veil)
  registerOverlayRoot(veil)
  offEsc = o.layers.captureEscape(() => close())
  requestAnimationFrame(() => {
    if (!closed) win.focus({ preventScroll: true })
  })

  return {
    close,
    focus: () => {
      if (!closed) win.focus({ preventScroll: true })
    },
    isOpen: () => !closed,
  }
}
