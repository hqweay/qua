/**
 * 引用批注编辑框（T3 式 popover）：挂在 `.ai-batch` 根下，由卡片定位在 composer 上方。
 *
 * 规则：Enter 保存（空批注即纯引用）、Ctrl/Cmd+Enter 保存并发送、Shift+Enter 换行、
 * Esc/取消丢弃本次草稿；新建引用取消时由宿主撤回刚加的引用，编辑已有引用取消不改原批注。
 * 点外/切视图由宿主调 `close()` 静默关闭：未保存批注不写入，引用本身保留。
 */
import { t } from '../../core/infra/msg.ts'
import {
  ASSISTANT_QUOTE_COMMENT_MAX_CHARS, assistantQuoteChars, assistantQuoteCommentTooLong,
  normalizeAssistantQuoteComment, resolveAssistantQuoteEditorKey, type AssistantQuote,
} from '../../core/ai/assistant-quotes.ts'
import { renderIcon } from '../../view/icons.ts'
import { registerOverlayRoot } from '../../view/overlay-roots.ts'

export type AssistantQuoteEditorSessionKind = 'create' | 'edit'

export interface AssistantQuoteEditorOptions {
  /** 写入批注；返回 false 表示未保存（保持编辑框打开） */
  onSave: (quote: AssistantQuote, comment: string) => boolean
  /** 取消：新建引用时宿主撤回刚加的 quote；编辑已有引用时保持原批注 */
  onCancel: (quote: AssistantQuote, kind: AssistantQuoteEditorSessionKind) => void
  /** 保存成功后：save 聚焦 composer，send 走既有发送入口 */
  onSaved: (quote: AssistantQuote, action: 'save' | 'send') => void
  canSaveAndSend: () => boolean
  isLocked: () => boolean
  /** 宿主按当前锚点/编辑框高度重新定位 */
  position: () => void
  /** 铅笔等触发按钮：点它先交给 click 切换编辑框，不当作外部关闭 */
  isTrigger?: (target: EventTarget | null) => boolean
}

export interface AssistantQuoteEditorHandle {
  readonly root: HTMLElement
  open(quote: AssistantQuote, kind: AssistantQuoteEditorSessionKind): void
  close(): void
  refresh(): void
  isOpen(): boolean
  editingId(): string | null
  sessionKind(): AssistantQuoteEditorSessionKind | null
  destroy(): void
}

interface EditorSession {
  quote: AssistantQuote
  kind: AssistantQuoteEditorSessionKind
}

export function createAssistantQuoteEditor(options: AssistantQuoteEditorOptions): AssistantQuoteEditorHandle {
  const doc = document
  const root = doc.createElement('div')
  root.className = 'batch-quote-editor'
  root.dataset.quoteCommentEditor = '1'
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', t('ui.ai.quotes.comment.editor'))
  root.hidden = true

  const preview = doc.createElement('div')
  preview.className = 'batch-quote-editor-quote'
  const previewIco = doc.createElement('span')
  previewIco.className = 'batch-quote-editor-quote-ico'
  previewIco.setAttribute('aria-hidden', 'true')
  const previewText = doc.createElement('span')
  previewText.className = 'batch-quote-editor-quote-text'
  preview.append(previewIco, previewText)

  const input = doc.createElement('textarea')
  input.className = 'batch-quote-editor-input'
  input.rows = 2
  input.placeholder = t('ui.ai.quotes.comment.placeholder')
  input.setAttribute('aria-label', t('ui.ai.quotes.comment.editor'))
  input.setAttribute('aria-description', t('ui.ai.quotes.comment.description'))

  const hint = doc.createElement('p')
  hint.className = 'batch-quote-editor-hint'
  hint.setAttribute('role', 'status')
  hint.hidden = true

  const actions = doc.createElement('div')
  actions.className = 'batch-quote-editor-actions'

  const cancelBtn = doc.createElement('button')
  cancelBtn.type = 'button'
  cancelBtn.className = 'ui-btn batch-quote-editor-btn batch-quote-editor-cancel'
  cancelBtn.textContent = t('ui.ai.quotes.comment.cancel')
  cancelBtn.setAttribute('aria-label', t('ui.ai.quotes.comment.cancel'))

  const saveBtn = doc.createElement('button')
  saveBtn.type = 'button'
  saveBtn.className = 'ui-btn batch-quote-editor-btn batch-quote-editor-save'
  saveBtn.dataset.active = '1'
  saveBtn.dataset.quoteSave = '1'
  saveBtn.textContent = t('ui.ai.quotes.comment.save')
  saveBtn.dataset.tip = t('ui.ai.quotes.comment.saveTip')
  saveBtn.setAttribute('aria-label', t('ui.ai.quotes.comment.saveTip'))

  const sendBtn = doc.createElement('button')
  sendBtn.type = 'button'
  sendBtn.className = 'ui-btn batch-quote-editor-btn batch-quote-editor-send'
  sendBtn.dataset.quoteSend = '1'
  sendBtn.textContent = t('ui.ai.quotes.comment.saveSend')
  sendBtn.dataset.tip = t('ui.ai.quotes.comment.saveSendTip')
  sendBtn.setAttribute('aria-label', t('ui.ai.quotes.comment.saveSendTip'))

  actions.append(cancelBtn, saveBtn, sendBtn)
  root.append(preview, input, hint, actions)

  let session: EditorSession | null = null
  let destroyed = false

  const onDocPointerDown = (event: Event): void => {
    if (!session) return
    const target = event.target
    if (target instanceof Node && root.contains(target)) return
    if (options.isTrigger?.(target)) return
    closeInternal()
  }

  function closeInternal(): void {
    if (!session && root.hidden) return
    session = null
    root.hidden = true
    delete root.dataset.quoteId
    delete root.dataset.sessionKind
    doc.removeEventListener('pointerdown', onDocPointerDown, true)
  }

  function submit(send: boolean): void {
    const current = session
    if (!current || destroyed) return
    if (options.isLocked()) return
    const raw = input.value
    if (assistantQuoteCommentTooLong(raw)) return
    if (send && !options.canSaveAndSend()) return
    if (!options.onSave(current.quote, raw)) return
    closeInternal()
    options.onSaved(current.quote, send ? 'send' : 'save')
  }

  function cancel(): void {
    const current = session
    if (!current) return
    closeInternal()
    options.onCancel(current.quote, current.kind)
  }

  function refresh(): void {
    if (!session || destroyed) return
    const locked = options.isLocked()
    input.readOnly = locked
    input.setAttribute('aria-readonly', String(locked))
    const tooLong = assistantQuoteCommentTooLong(input.value)
    const count = assistantQuoteChars(normalizeAssistantQuoteComment(input.value))
    input.setAttribute('aria-invalid', String(tooLong))
    hint.hidden = !tooLong
    hint.textContent = tooLong
      ? t('ui.ai.quotes.comment.tooLong', { max: ASSISTANT_QUOTE_COMMENT_MAX_CHARS, count })
      : ''
    cancelBtn.disabled = false
    saveBtn.disabled = locked || tooLong
    saveBtn.dataset.tip = tooLong ? t('ui.ai.quotes.comment.tooLong', { max: ASSISTANT_QUOTE_COMMENT_MAX_CHARS, count }) : t('ui.ai.quotes.comment.saveTip')
    const sendAllowed = !locked && !tooLong && options.canSaveAndSend()
    sendBtn.disabled = !sendAllowed
    const sendTip = sendAllowed ? t('ui.ai.quotes.comment.saveSendTip') : t('ui.ai.quotes.comment.sendUnavailable')
    sendBtn.dataset.tip = sendTip
    sendBtn.setAttribute('aria-label', sendTip)
    options.position()
  }

  root.addEventListener('keydown', event => {
    event.stopPropagation()
    if (!session) return
    const action = resolveAssistantQuoteEditorKey(event)
    if (action === null) return
    if (action === 'cancel') {
      event.preventDefault()
      cancel()
      return
    }
    if (event.target !== input) return
    event.preventDefault()
    submit(action === 'save-send')
  })
  input.addEventListener('input', () => refresh())
  cancelBtn.addEventListener('click', () => cancel())
  saveBtn.addEventListener('click', () => submit(false))
  sendBtn.addEventListener('click', () => submit(true))

  return {
    root,
    open(quote, kind) {
      if (destroyed) return
      session = { quote: { ...quote }, kind }
      root.dataset.quoteId = quote.id
      root.dataset.sessionKind = kind
      previewText.textContent = quote.text
      previewText.title = quote.text
      previewIco.replaceChildren()
      const reply = quote.kind === 'reply'
      renderIcon(previewIco, `lucide:${reply ? 'reply' : 'quote'}`, reply ? 'reply' : 'quote', 'sm')
      input.value = quote.comment ?? ''
      input.scrollTop = 0
      root.hidden = false
      registerOverlayRoot(root)
      refresh()
      doc.addEventListener('pointerdown', onDocPointerDown, true)
      input.focus({ preventScroll: true })
      const end = input.value.length
      input.setSelectionRange(end, end)
      input.scrollTop = input.scrollHeight
    },
    close() {
      closeInternal()
    },
    refresh() {
      refresh()
    },
    isOpen() {
      return session !== null
    },
    editingId() {
      return session?.quote.id ?? null
    },
    sessionKind() {
      return session?.kind ?? null
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      closeInternal()
      root.remove()
    },
  }
}
