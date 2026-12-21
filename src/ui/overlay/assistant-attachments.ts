import { t, type MsgId } from '../../core/infra/msg.ts'
import {
  ASSISTANT_ATTACHMENT_ACCEPT, ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES, ASSISTANT_ATTACHMENT_MAX_BYTES,
  attachmentKindOf, defaultAttachmentFileName, formatAttachmentBytes,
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

export function assistantAttachmentKindLabel(kind: AssistantAttachmentKind): string {
  return t(KIND_LABEL[kind])
}

export function assistantAttachmentMeta(kind: AssistantAttachmentKind, size: number): string {
  return `${assistantAttachmentKindLabel(kind)} · ${formatAttachmentBytes(size)}`
}

/** 图标只做类型提示，文件类型文字仍由 assistantAttachmentMeta 给出。 */
export function assistantAttachmentIcon(kind: AssistantAttachmentKind): 'file-text' | 'table' | 'file-json' | 'image' {
  switch (kind) {
    case 'image': return 'image'
    case 'csv': return 'table'
    case 'json': return 'file-json'
    default: return 'file-text'
  }
}

/** Read user-selected or pasted local files into attachment raw records; no filesystem path leaves here. */
export async function readAssistantAttachmentFiles(files: readonly File[]): Promise<AssistantAttachmentRawFile[]> {
  const raw: AssistantAttachmentRawFile[] = []
  for (const file of files) {
    const name = defaultAttachmentFileName(file.name, file.type)
    const mime = typeof file.type === 'string' && file.type !== '' ? file.type : undefined
    const size = typeof file.size === 'number' && Number.isFinite(file.size) ? file.size : 0
    const kind = attachmentKindOf(name, mime)
    const max = kind === 'image' ? ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES : ASSISTANT_ATTACHMENT_MAX_BYTES
    if (size > max) {
      raw.push({ name, size, bytes: null, ...(mime ? { mime } : {}) })
      continue
    }
    try {
      const buffer = await file.arrayBuffer()
      raw.push({ name, size: buffer.byteLength, bytes: new Uint8Array(buffer), ...(mime ? { mime } : {}) })
    } catch {
      raw.push({ name, size, bytes: null, ...(mime ? { mime } : {}) })
    }
  }
  return raw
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
  const mediaList = document.createElement('div')
  mediaList.className = 'assistant-attachments-list assistant-attachments-media'
  mediaList.setAttribute('role', 'group')
  const fileList = document.createElement('div')
  fileList.className = 'assistant-attachments-list assistant-attachments-files'
  fileList.setAttribute('role', 'group')
  const error = document.createElement('div')
  error.className = 'assistant-attachments-error'
  error.setAttribute('role', 'alert')
  error.hidden = true
  root.append(mediaList, fileList, error)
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
  renderIcon(addBtn, 'lucide:paperclip', 'paperclip', 'sm')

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
      meta.textContent = assistantAttachmentMeta(file.kind, file.size)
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
    mediaList.replaceChildren()
    fileList.replaceChildren()
    if (state.items.length) {
      const label = t('ui.ai.attachments.list', { n: state.items.length })
      mediaList.setAttribute('aria-label', label)
      fileList.setAttribute('aria-label', label)
      for (const item of state.items) {
        const chip = document.createElement('div')
        chip.className = 'batch-chip assistant-attachment-chip'
        chip.dataset.kind = item.kind
        chip.dataset.placeholder = item.placeholder
        const media = document.createElement('span')
        media.className = 'assistant-attachment-media'
        if (item.kind === 'image' && item.dataUrl) {
          const thumb = document.createElement('img')
          thumb.className = 'assistant-attachment-thumb'
          thumb.src = item.dataUrl
          thumb.alt = item.name
          thumb.draggable = false
          media.append(thumb)
        } else {
          const iconName = assistantAttachmentIcon(item.kind)
          media.className += ' assistant-attachment-ico'
          renderIcon(media, `lucide:${iconName}`, iconName, 'sm')
        }
        const info = document.createElement('span')
        info.className = 'assistant-attachment-info'
        const name = document.createElement('span')
        name.className = 'assistant-attachment-name ui-ellipsis'
        name.textContent = item.name
        const meta = document.createElement('span')
        meta.className = 'assistant-attachment-meta ui-ellipsis'
        meta.textContent = assistantAttachmentMeta(item.kind, item.size)
        const placeholder = document.createElement('span')
        placeholder.className = 'assistant-attachment-placeholder ui-ellipsis'
        placeholder.textContent = item.placeholder
        info.append(name, meta, placeholder)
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
        chip.append(media, info, remove)
        ;(item.kind === 'image' ? mediaList : fileList).append(chip)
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
      const raw = await readAssistantAttachmentFiles(files)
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
