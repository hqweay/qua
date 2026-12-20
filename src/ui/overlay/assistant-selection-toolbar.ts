/**
 * 助手消息选区的浮动工具条（引用 / 侧聊提问）。
 *
 * 只捕获 `.batch-msg` 里的非空文本选区；工具条挂在 body 上、fixed 夹在消息区与视口内；
 * 不改写消息 DOM，不拦截复制按钮/链接/普通编辑区选区。所有文本只用 textContent 写出。
 */
import { t } from '../../core/infra/msg.ts'
import {
  ASSISTANT_QUOTE_MAX_CHARS, assistantQuoteChars, assistantQuoteTooLong, normalizeAssistantQuoteText,
} from '../../core/ai/assistant-quotes.ts'
import {
  resolveAssistantSelectionToolbarMaxWidth, resolveAssistantSelectionToolbarPosition,
} from '../../core/ai/assistant-selection.ts'
import { renderIcon } from '../../view/icons.ts'
import { registerOverlayRoot } from '../../view/overlay-roots.ts'

export interface AssistantSelectionToolbarOptions {
  /** 消息滚动容器：只认其中的消息选区 */
  body: HTMLElement
  isEnabled: () => boolean
  canQuote: () => boolean
  canAsk: () => boolean
  onQuote: (text: string) => boolean
  onAsk?: (text: string) => boolean
}

export interface AssistantSelectionToolbarHandle {
  dismiss(): void
  destroy(): void
}

interface CapturedSelection {
  text: string
  rect: { left: number; top: number; right: number; bottom: number }
}

const MESSAGE_SELECTOR = '.batch-msg'
const EXCLUDED_SELECTOR = [
  'button', 'input', 'textarea', 'select', '[role="button"]', '[aria-hidden="true"]', '[hidden]',
  '.batch-msg-actions', '.assistant-selbar', '.batch-cite', 'script', 'style', 'template', 'svg',
].join(', ')

function boundaryElement(node: Node): Element | null {
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
}

function isExcluded(node: Node, body: HTMLElement): boolean {
  const element = boundaryElement(node)
  if (!element || !body.contains(element)) return true
  const hit = element.closest(EXCLUDED_SELECTOR)
  return Boolean(hit && hit !== body && body.contains(hit))
}

function captureSelection(body: HTMLElement, selection: Selection | null): CapturedSelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null
  const range = selection.getRangeAt(0)
  if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return null
  if (isExcluded(range.startContainer, body) || isExcluded(range.endContainer, body)) return null
  const startEl = boundaryElement(range.startContainer)
  const endEl = boundaryElement(range.endContainer)
  if (!startEl?.closest(MESSAGE_SELECTOR) || !endEl?.closest(MESSAGE_SELECTOR)) return null
  const text = normalizeAssistantQuoteText(range.toString())
  if (text === '') return null
  const rect = range.getBoundingClientRect()
  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width + rect.height <= 0) return null
  return {
    text,
    rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
  }
}

export function bindAssistantSelectionToolbar(options: AssistantSelectionToolbarOptions): AssistantSelectionToolbarHandle {
  const doc = options.body.ownerDocument
  const win = doc.defaultView
  if (!win) return { dismiss() {}, destroy() {} }

  let bar: HTMLElement | null = null
  let quoteBtn: HTMLButtonElement | null = null
  let askBtn: HTMLButtonElement | null = null
  let hint: HTMLElement | null = null
  let current: CapturedSelection | null = null
  let pointerDown = false
  let destroyed = false

  const isVisible = () => Boolean(bar && !bar.hidden)
  const isInsideBar = (target: EventTarget | null) =>
    Boolean(bar && target instanceof Node && bar.contains(target))

  function dismiss(): void {
    current = null
    if (bar && !bar.hidden) bar.hidden = true
  }

  function finishAction(): void {
    win!.getSelection()?.removeAllRanges()
    dismiss()
  }

  function ensureBar(): HTMLElement {
    if (bar) return bar
    const el = doc.createElement('div')
    el.className = 'assistant-selbar'
    el.dataset.assistantSelectionToolbar = '1'
    el.setAttribute('role', 'toolbar')
    el.setAttribute('aria-label', t('ui.ai.selection.toolbar'))
    el.hidden = true

    const makeButton = (action: string, icon: 'quote' | 'messages-square', labelId: 'ui.ai.selection.quote' | 'ui.ai.selection.ask', tipId: 'ui.ai.selection.quoteTip' | 'ui.ai.selection.askTip') => {
      const btn = doc.createElement('button')
      btn.type = 'button'
      btn.className = 'assistant-selbar-btn'
      btn.dataset.action = action
      btn.setAttribute('aria-label', t(tipId))
      btn.dataset.tip = t(tipId)
      const ico = doc.createElement('span')
      ico.className = 'assistant-selbar-ico'
      ico.setAttribute('aria-hidden', 'true')
      renderIcon(ico, `lucide:${icon}`, icon, 'sm')
      btn.append(ico, doc.createElement('span'))
      btn.lastElementChild!.textContent = t(labelId)
      return btn
    }

    quoteBtn = makeButton('quote', 'quote', 'ui.ai.selection.quote', 'ui.ai.selection.quoteTip')
    askBtn = makeButton('ask', 'messages-square', 'ui.ai.selection.ask', 'ui.ai.selection.askTip')
    hint = doc.createElement('span')
    hint.className = 'assistant-selbar-hint'
    hint.hidden = true
    el.append(quoteBtn, askBtn, hint)

    el.addEventListener('pointerdown', event => event.preventDefault())
    el.addEventListener('mousedown', event => event.preventDefault())
    quoteBtn.addEventListener('click', () => {
      const captured = current
      if (!captured || assistantQuoteTooLong(captured.text)) return
      if (options.onQuote(captured.text) !== true) return
      finishAction()
    })
    askBtn.addEventListener('click', () => {
      const captured = current
      if (!captured || assistantQuoteTooLong(captured.text) || !options.onAsk) return
      if (options.onAsk(captured.text) !== true) return
      finishAction()
    })
    el.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      }
    })

    doc.body.append(el)
    bar = el
    return el
  }

  function sync(): void {
    if (destroyed) return
    if (!options.isEnabled()) {
      dismiss()
      return
    }
    const captured = captureSelection(options.body, win!.getSelection())
    if (!captured) {
      dismiss()
      return
    }
    const showQuote = options.canQuote()
    const showAsk = Boolean(options.onAsk) && options.canAsk()
    if (!showQuote && !showAsk) {
      dismiss()
      return
    }
    const el = ensureBar()
    const tooLong = assistantQuoteChars(captured.text) > ASSISTANT_QUOTE_MAX_CHARS
    quoteBtn!.hidden = !showQuote
    askBtn!.hidden = !showAsk
    quoteBtn!.disabled = tooLong
    askBtn!.disabled = tooLong
    el.dataset.tooLong = tooLong ? '1' : '0'
    hint!.hidden = !tooLong
    hint!.textContent = tooLong
      ? t('ui.ai.selection.tooLong', { count: assistantQuoteChars(captured.text), max: ASSISTANT_QUOTE_MAX_CHARS })
      : ''

    if (el.hidden) {
      el.hidden = false
      registerOverlayRoot(el)
    }
    el.style.left = CSS.px(0).toString()
    el.style.top = CSS.px(0).toString()
    const bodyRect = options.body.getBoundingClientRect()
    const bounds = { left: bodyRect.left, top: bodyRect.top, right: bodyRect.right, bottom: bodyRect.bottom }
    const viewport = { width: win!.innerWidth, height: win!.innerHeight }
    const maxWidth = resolveAssistantSelectionToolbarMaxWidth({ bounds, viewport })
    el.style.maxWidth = CSS.px(Math.max(0, Math.floor(maxWidth))).toString()
    const size = { width: el.offsetWidth, height: el.offsetHeight }
    const position = resolveAssistantSelectionToolbarPosition({
      bounds, selection: captured.rect, viewport, size,
    })
    el.style.left = CSS.px(Math.round(position.left)).toString()
    el.style.top = CSS.px(Math.round(position.top)).toString()
    current = captured
  }

  const onSelectionChange = () => {
    if (destroyed || pointerDown) return
    sync()
  }
  const onPointerDown = (event: PointerEvent) => {
    if (destroyed || isInsideBar(event.target)) return
    dismiss()
    const target = event.target instanceof Element ? event.target : null
    pointerDown = event.button === 0 && target !== null && options.body.contains(target)
      && !target.closest('button, [role="button"], input, textarea, select')
  }
  const onPointerUp = (event: PointerEvent) => {
    if (destroyed || event.button !== 0 || !pointerDown) return
    pointerDown = false
    sync()
  }
  const onPointerCancel = () => {
    pointerDown = false
  }
  const onScroll = () => {
    if (isVisible()) dismiss()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (destroyed || !isVisible() || event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
    if (event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    dismiss()
  }
  const onBlur = () => {
    pointerDown = false
    if (isVisible()) dismiss()
  }

  doc.addEventListener('selectionchange', onSelectionChange)
  doc.addEventListener('pointerdown', onPointerDown, true)
  win.addEventListener('pointerup', onPointerUp, true)
  win.addEventListener('pointercancel', onPointerCancel, true)
  win.addEventListener('scroll', onScroll, true)
  options.body.addEventListener('scroll', onScroll, { passive: true })
  win.addEventListener('resize', onBlur)
  win.addEventListener('blur', onBlur)
  doc.addEventListener('keydown', onKeyDown, true)

  return {
    dismiss,
    destroy() {
      if (destroyed) return
      destroyed = true
      current = null
      pointerDown = false
      doc.removeEventListener('selectionchange', onSelectionChange)
      doc.removeEventListener('pointerdown', onPointerDown, true)
      win.removeEventListener('pointerup', onPointerUp, true)
      win.removeEventListener('pointercancel', onPointerCancel, true)
      win.removeEventListener('scroll', onScroll, true)
      options.body.removeEventListener('scroll', onScroll)
      win.removeEventListener('resize', onBlur)
      win.removeEventListener('blur', onBlur)
      doc.removeEventListener('keydown', onKeyDown, true)
      bar?.remove()
      bar = null
      quoteBtn = null
      askBtn = null
      hint = null
    },
  }
}
