import { t, type MsgId } from '../../core/infra/msg.ts'
import {
  ASSISTANT_ATTACHMENT_ACCEPT, ASSISTANT_ATTACHMENT_MAX_BYTES, formatAttachmentBytes,
  type AssistantAttachmentConsentState, type AssistantAttachmentKind, type AssistantAttachmentRawFile,
  type AssistantAttachmentSummary,
} from '../../core/ai/assistant-attachments.ts'
import { renderIcon } from '../../view/icons.ts'

export interface AssistantAttachmentsViewState {
  items: readonly AssistantAttachmentSummary[]
  error: string
  consent: AssistantAttachmentConsentState
}

export const EMPTY_ASSISTANT_ATTACHMENTS_VIEW: AssistantAttachmentsViewState = {
  items: [],
  error: '',
  consent: { status: 'idle' },
}

export interface AssistantAttachmentsSource {
  state: () => AssistantAttachmentsViewState
  importFiles: (files: readonly AssistantAttachmentRawFile[]) => void
  remove: (id: string) => void
  confirm: () => void
  cancel: () => void
}

export interface AssistantAttachmentsView {
  refresh: (disabled: boolean) => void
  destroy: () => void
}

const KIND_LABEL: Record<AssistantAttachmentKind, MsgId> = {
  text: 'ui.ai.attachments.kind.text',
  markdown: 'ui.ai.attachments.kind.markdown',
  csv: 'ui.ai.attachments.kind.csv',
  json: 'ui.ai.attachments.kind.json',
  image: 'ui.ai.attachments.kind.image',
}

function metaText(kind: AssistantAttachmentKind, size: number): string {
  return `${t(KIND_LABEL[kind])} · ${formatAttachmentBytes(size)}`
}

function childWithClass(parent: HTMLElement, cls: string): HTMLElement | undefined {
  for (const child of Array.from(parent.children)) {
    if (child instanceof HTMLElement && child.classList.contains(cls)) return child
  }
  return undefined
}

/**
 * Composer-left attachment picker plus local chip/confirm view.
 *
 * The native file input is the only file source: no drag paths, no IPC file
 * reads, no filesystem paths. File selection only adds local material; the
 * send path still needs the explicit one-shot confirmation rendered here.
 */
export function mountAssistantAttachments(
  composer: HTMLElement,
  slot: HTMLElement,
  source: AssistantAttachmentsSource,
): AssistantAttachmentsView {
  let destroyed = false
  let locked = true
  let reading = false

  const root = document.createElement('div')
  root.className = 'assistant-attachments'
  const list = document.createElement('div')
  list.className = 'assistant-attachments-list'
  list.setAttribute('role', 'group')
  const error = document.createElement('div')
  error.className = 'assistant-attachments-error'
  error.setAttribute('role', 'alert')
  error.hidden = true
  root.append(list, error)
  const materials = childWithClass(composer, 'batch-materials')
  if (materials) materials.after(root)
  else composer.prepend(root)

  const confirmBox = document.createElement('div')
  confirmBox.className = 'assistant-attachment-confirm'
  confirmBox.hidden = true
  const bottom = childWithClass(composer, 'batch-composer-bottom')
  if (bottom) composer.insertBefore(confirmBox, bottom)
  else composer.append(confirmBox)

  const addLabel = t('ui.ai.attachments.add')
  const addBtn = document.createElement('button')
  addBtn.type = 'button'
  addBtn.className = 'batch-icon-btn assistant-attachment-add'
  addBtn.setAttribute('aria-label', addLabel)
  addBtn.dataset.tip = addLabel
  renderIcon(addBtn, 'lucide:plus', 'plus', 'sm')

  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.accept = ASSISTANT_ATTACHMENT_ACCEPT
  input.hidden = true
  input.tabIndex = -1
  input.setAttribute('aria-hidden', 'true')
  slot.append(addBtn, input)

  const paintConfirm = (state: AssistantAttachmentsViewState, disabled: boolean): void => {
    const consent = state.consent
    if (disabled || consent.status !== 'pending') {
      confirmBox.hidden = true
      confirmBox.replaceChildren()
      return
    }
    const { snapshot } = consent
    confirmBox.hidden = false
    confirmBox.replaceChildren()

    const title = document.createElement('p')
    title.className = 'assistant-attachment-confirm-title'
    title.textContent = t('ui.ai.attachments.confirmTitle', {
      model: snapshot.recipient.model,
      host: snapshot.recipient.host,
    })
    confirmBox.append(title)

    if (snapshot.noteCount > 0) {
      const note = document.createElement('p')
      note.className = 'assistant-attachment-confirm-note'
      note.textContent = t('ui.ai.attachments.confirmNotes', { n: snapshot.noteCount })
      confirmBox.append(note)
    }

    const files = document.createElement('ul')
    files.className = 'assistant-attachment-confirm-files'
    files.setAttribute('aria-label', t('ui.ai.attachments.confirmFiles'))
    for (const file of snapshot.files) {
      const item = document.createElement('li')
      const name = document.createElement('span')
      name.className = 'assistant-attachment-confirm-name ui-ellipsis'
      name.textContent = file.name
      const meta = document.createElement('span')
      meta.className = 'assistant-attachment-confirm-meta'
      meta.textContent = metaText(file.kind, file.size)
      item.append(name, meta)
      files.append(item)
    }
    const hint = document.createElement('p')
    hint.className = 'assistant-attachment-confirm-hint'
    hint.textContent = t('ui.ai.attachments.confirmHint')
    confirmBox.append(files, hint)

    const actions = document.createElement('div')
    actions.className = 'assistant-attachment-confirm-actions'
    const ok = document.createElement('button')
    ok.type = 'button'
    ok.className = 'ui-btn'
    ok.dataset.active = '1'
    ok.textContent = t('ui.ai.attachments.confirmSend')
    ok.disabled = disabled
    ok.onclick = () => {
      if (!ok.disabled) source.confirm()
    }
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'ui-btn'
    cancel.textContent = t('ui.ai.attachments.cancel')
    cancel.disabled = disabled
    cancel.onclick = () => {
      if (!cancel.disabled) source.cancel()
    }
    actions.append(ok, cancel)
    confirmBox.append(actions)
  }

  const paint = (state: AssistantAttachmentsViewState, disabled: boolean): void => {
    const off = disabled || reading
    addBtn.disabled = off
    list.replaceChildren()
    if (state.items.length) {
      list.setAttribute('aria-label', t('ui.ai.attachments.list', { n: state.items.length }))
      for (const item of state.items) {
        const chip = document.createElement('span')
        chip.className = 'batch-chip assistant-attachment-chip'
        chip.dataset.kind = 'attachment'
        const name = document.createElement('span')
        name.className = 'assistant-attachment-name ui-ellipsis'
        name.textContent = item.name
        const meta = document.createElement('span')
        meta.className = 'assistant-attachment-meta'
        meta.textContent = metaText(item.kind, item.size)
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'batch-icon-btn batch-chip-remove batch-remove'
        const label = t('ui.ai.attachments.remove', { name: item.name })
        remove.setAttribute('aria-label', label)
        remove.dataset.tip = label
        renderIcon(remove, 'lucide:x', 'x', 'sm')
        remove.disabled = off
        remove.onclick = () => {
          if (!remove.disabled) source.remove(item.id)
        }
        chip.append(name, meta, remove)
        list.append(chip)
      }
    }
    error.textContent = state.error
    error.hidden = !state.error
    root.hidden = state.items.length === 0 && !state.error
    paintConfirm(state, off)
  }

  addBtn.addEventListener('click', () => {
    if (destroyed || locked || reading || addBtn.disabled) return
    input.click()
  })

  input.addEventListener('change', () => {
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (destroyed || !files.length) return
    reading = true
    paint(source.state(), locked)
    void (async () => {
      const raw: AssistantAttachmentRawFile[] = []
      for (const file of files) {
        const name = file.name
        const size = file.size
        if (size > ASSISTANT_ATTACHMENT_MAX_BYTES) {
          raw.push({ name, size, bytes: null })
          continue
        }
        try {
          const buffer = await file.arrayBuffer()
          raw.push({ name, size, bytes: new Uint8Array(buffer) })
        } catch {
          raw.push({ name, size, bytes: null })
        }
      }
      if (destroyed) return
      reading = false
      source.importFiles(raw)
    })()
  })

  paint(source.state(), locked)
  return {
    refresh: (disabled: boolean) => {
      if (destroyed) return
      locked = disabled
      paint(source.state(), locked)
    },
    destroy: () => {
      if (destroyed) return
      destroyed = true
      addBtn.remove()
      input.remove()
      root.remove()
      confirmBox.remove()
    },
  }
}
