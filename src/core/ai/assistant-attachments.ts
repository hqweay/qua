import { uuidv7Hex } from '../model/ids.ts'
import { t } from '../infra/msg.ts'
import { isImageMime } from '../infra/assets.ts'

/**
 * Local attachments for the assistant composer.
 *
 * Files are read by the renderer with the native File API and never leave the
 * app until the user confirms a specific send. Attachments are read-only
 * material: they carry only a sanitized display name and decoded text, never a
 * filesystem path or File.path.
 */
export const ASSISTANT_ATTACHMENT_MAX_FILES = 5
export const ASSISTANT_ATTACHMENT_MAX_BYTES = 256 * 1024
export const ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES = 2 * 1024 * 1024
export const ASSISTANT_ATTACHMENT_MAX_CHARS = 12000
export const ASSISTANT_ATTACHMENT_MAX_TOTAL_CHARS = 24000
export const ASSISTANT_ATTACHMENT_SOURCE_PREFIX = 'attachment:'

export const ASSISTANT_ATTACHMENT_ACCEPT = [
  '.txt', '.log', '.md', '.markdown', '.csv', '.tsv', '.json',
  '.png', '.jpg', '.jpeg', '.webp', '.gif',
  'text/plain', 'text/markdown', 'text/csv', 'application/json',
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
].join(',')

export type AssistantAttachmentKind = 'text' | 'markdown' | 'csv' | 'json' | 'image'

const EXTENSIONS: Readonly<Record<string, Exclude<AssistantAttachmentKind, 'image'>>> = {
  txt: 'text',
  log: 'text',
  md: 'markdown',
  markdown: 'markdown',
  csv: 'csv',
  tsv: 'csv',
  json: 'json',
}

const IMAGE_MIMES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

const SUPPORTED_IMAGE_MIME: Readonly<Record<string, string>> = {
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/webp': 'image/webp',
  'image/gif': 'image/gif',
}

export type AssistantAttachment = {
  id: string
  name: string
  kind: AssistantAttachmentKind
  size: number
  text: string
  /** Stable readable inline placeholder inserted at the paste cursor. */
  placeholder?: string
  mime?: string
  dataUrl?: string
}

export type AssistantAttachmentSummary = {
  id: string
  name: string
  kind: AssistantAttachmentKind
  size: number
  placeholder: string
  mime?: string
  dataUrl?: string
}

export type AssistantAttachmentRawFile = {
  name: string
  size: number
  /** null means the file was not read (over the byte cap or read failed). */
  bytes: Uint8Array | null
  mime?: string
}

export type AssistantAttachmentImportError =
  | { code: 'empty-selection' }
  | { code: 'too-many'; count: number; max: number }
  | { code: 'unreadable'; name: string }
  | { code: 'unsupported'; name: string }
  | { code: 'empty-file'; name: string }
  | { code: 'too-large'; name: string; size: number; maxBytes: number }
  | { code: 'not-utf8'; name: string }
  | { code: 'binary'; name: string }
  | { code: 'invalid-json'; name: string }
  | { code: 'too-long'; name: string; chars: number; maxChars: number }
  | { code: 'total-too-long'; chars: number; maxChars: number }

export type AssistantAttachmentImportResult =
  | { ok: true; attachments: AssistantAttachment[] }
  | { ok: false; error: AssistantAttachmentImportError }

/** Keep only a display leaf name: strip path parts, controls and drive prefixes. */
export function sanitizeAttachmentName(raw: string): string {
  const leaf = String(raw).replace(/\\/g, '/').split('/').pop() ?? ''
  const cleaned = leaf.replace(/^[A-Za-z]:/, '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim()
  return cleaned || 'file'
}

/**
 * Keep the original file name whenever the browser exposes one. Clipboard images
 * without a useful name fall back to a stable MIME-derived default instead of
 * inventing numbered names.
 */
export function defaultAttachmentFileName(rawName: string, mime?: string): string {
  const clean = rawName ? sanitizeAttachmentName(rawName) : ''
  if (clean && clean !== 'file') return clean
  const type = typeof mime === 'string' ? mime.trim().toLowerCase() : ''
  const image = isImageMime(type)
  const ext = type === 'image/png' ? 'png'
    : type === 'image/jpeg' || type === 'image/jpg' ? 'jpg'
      : type === 'image/webp' ? 'webp'
        : type === 'image/gif' ? 'gif'
          : type === 'text/markdown' ? 'md'
            : type === 'application/json' ? 'json'
              : type === 'text/csv' ? 'csv'
                : image ? '' : 'txt'
  const prefix = image ? 'image' : 'clipboard'
  return ext ? `${prefix}.${ext}` : prefix
}

export function assistantImageMime(name: string, mime?: string): string | null {
  const clean = sanitizeAttachmentName(name)
  const dot = clean.lastIndexOf('.')
  const ext = dot > 0 && dot < clean.length - 1 ? clean.slice(dot + 1).toLowerCase() : ''
  const fromExt = IMAGE_MIMES[ext]
  if (fromExt) return fromExt
  const declared = typeof mime === 'string' ? mime.trim().toLowerCase() : ''
  return SUPPORTED_IMAGE_MIME[declared] ?? null
}

/** Extension allowlist plus the image MIME/extension list; caller MIME only counts for supported images. */
export function attachmentKindOf(name: string, mime?: string): AssistantAttachmentKind | null {
  const clean = sanitizeAttachmentName(name)
  const dot = clean.lastIndexOf('.')
  if (dot > 0 && dot < clean.length - 1) {
    const ext = clean.slice(dot + 1).toLowerCase()
    const image = IMAGE_MIMES[ext]
    if (image) return 'image'
    const kind = EXTENSIONS[ext]
    if (kind) return kind
  }
  if (typeof mime === 'string' && SUPPORTED_IMAGE_MIME[mime.trim().toLowerCase()] !== undefined) return 'image'
  if (typeof mime === 'string' && /^text\/|application\/json|text\/plain/.test(mime.trim().toLowerCase())) {
    return 'text'
  }
  return null
}

export function assistantAttachmentSourceId(id: string): string {
  return ASSISTANT_ATTACHMENT_SOURCE_PREFIX + id
}

export function isAttachmentSourceId(id: string): boolean {
  return id.startsWith(ASSISTANT_ATTACHMENT_SOURCE_PREFIX)
}

export function defaultAttachmentPlaceholder(
  kind: AssistantAttachmentKind,
  name: string,
): string {
  return kind === 'image'
    ? t('ui.ai.attachments.placeholder.imageName', { name })
    : t('ui.ai.attachments.placeholder.file', { name })
}

export function attachmentPlaceholderOf(
  item: Pick<AssistantAttachment, 'kind' | 'name' | 'placeholder'>,
): string {
  const stored = typeof item.placeholder === 'string' ? item.placeholder.trim() : ''
  return stored || defaultAttachmentPlaceholder(item.kind, item.name)
}

export function attachmentSummaries(list: readonly AssistantAttachment[]): AssistantAttachmentSummary[] {
  return list.map(({ id, name, kind, size, placeholder, mime, dataUrl }) => ({
    id,
    name,
    kind,
    size,
    placeholder: attachmentPlaceholderOf({ kind, name, placeholder }),
    ...(kind === 'image' && mime ? { mime } : {}),
    ...(kind === 'image' && dataUrl ? { dataUrl } : {}),
  }))
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

export function assistantAttachmentImagePayload(attachment: Pick<AssistantAttachment, 'kind' | 'mime' | 'dataUrl'>): {
  mime: string
  dataUrl: string
} | null {
  if (attachment.kind !== 'image' || !attachment.mime || !attachment.dataUrl) return null
  if (!attachment.dataUrl.startsWith(`data:${attachment.mime};base64,`)) return null
  return { mime: attachment.mime, dataUrl: attachment.dataUrl }
}

export function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(2)} MB`
}

/** Short single-line preview for a text attachment card; never includes paths or markup. */
export function attachmentTextPreview(text: string, maxChars = 120): string {
  const compact = String(text).replace(/\s+/g, ' ').trim()
  if (compact === '') return ''
  const limit = Math.max(1, Math.floor(maxChars))
  if (compact.length <= limit) return compact
  let cut = limit - 1
  const last = compact.charCodeAt(cut - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1
  if (cut <= 0) return '…'
  return compact.slice(0, cut).replace(/\s+$/, '') + '…'
}

export function attachmentMaterialKey(attachments: readonly AssistantAttachment[]): string {
  return JSON.stringify(attachments.map(({ id, name, kind, size, text, placeholder, mime, dataUrl }) =>
    kind === 'image'
      ? [id, name, kind, size, placeholder ?? '', mime ?? '', dataUrl ?? '']
      : [id, name, kind, size, placeholder ?? '', text]))
}

function fail(error: AssistantAttachmentImportError): AssistantAttachmentImportResult {
  return { ok: false, error }
}

/**
 * Validate and decode an explicit user selection atomically against existing
 * attachments. Any invalid file rejects the whole selection; nothing is
 * truncated and existing attachments stay untouched.
 */
export function importAssistantAttachments(
  existing: readonly AssistantAttachment[],
  files: readonly AssistantAttachmentRawFile[],
  makeId: () => string = uuidv7Hex,
): AssistantAttachmentImportResult {
  if (!files.length) return fail({ code: 'empty-selection' })
  if (existing.length + files.length > ASSISTANT_ATTACHMENT_MAX_FILES) {
    return fail({
      code: 'too-many',
      count: existing.length + files.length,
      max: ASSISTANT_ATTACHMENT_MAX_FILES,
    })
  }

  const added: AssistantAttachment[] = []
  let totalChars = existing.reduce((sum, item) => sum + item.text.length, 0)
  const usedPlaceholders = new Set<string>()
  for (const item of existing) {
    const placeholder = typeof item.placeholder === 'string' ? item.placeholder.trim() : ''
    if (placeholder) usedPlaceholders.add(placeholder)
  }
  const takePlaceholder = (base: string, duplicate: (n: number) => string): string => {
    let placeholder = base
    let suffix = 2
    while (usedPlaceholders.has(placeholder)) {
      placeholder = duplicate(suffix)
      suffix += 1
    }
    usedPlaceholders.add(placeholder)
    return placeholder
  }
  for (const raw of files) {
    const name = sanitizeAttachmentName(raw.name)
    const kind = attachmentKindOf(name, raw.mime)
    if (!kind) return fail({ code: 'unsupported', name })

    if (kind === 'image') {
      const mime = assistantImageMime(name, raw.mime)
      if (!mime) return fail({ code: 'unsupported', name })
      if (!raw.bytes) {
        if (raw.size > ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES) {
          return fail({ code: 'too-large', name, size: raw.size, maxBytes: ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES })
        }
        return fail({ code: 'unreadable', name })
      }
      const size = raw.bytes.byteLength
      if (size > ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES) {
        return fail({ code: 'too-large', name, size, maxBytes: ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES })
      }
      if (size === 0) return fail({ code: 'empty-file', name })
      let dataUrl: string
      try {
        dataUrl = `data:${mime};base64,${bytesToBase64(raw.bytes)}`
      } catch {
        return fail({ code: 'unreadable', name })
      }
      const placeholder = takePlaceholder(
        defaultAttachmentPlaceholder('image', name),
        n => t('ui.ai.attachments.placeholder.imageDuplicate', { name, n }),
      )
      added.push({ id: makeId(), name, kind: 'image', size, text: '', placeholder, mime, dataUrl })
      continue
    }

    if (!raw.bytes) {
      if (raw.size > ASSISTANT_ATTACHMENT_MAX_BYTES) {
        return fail({
          code: 'too-large',
          name,
          size: raw.size,
          maxBytes: ASSISTANT_ATTACHMENT_MAX_BYTES,
        })
      }
      return fail({ code: 'unreadable', name })
    }

    const size = raw.bytes.byteLength
    if (size > ASSISTANT_ATTACHMENT_MAX_BYTES) {
      return fail({
        code: 'too-large',
        name,
        size,
        maxBytes: ASSISTANT_ATTACHMENT_MAX_BYTES,
      })
    }

    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw.bytes)
    } catch {
      return fail({ code: 'not-utf8', name })
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    // Binary controls other than tab/newline/CR mean this is not plain text.
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) {
      return fail({ code: 'binary', name })
    }
    if (text.trim() === '') return fail({ code: 'empty-file', name })
    if (text.length > ASSISTANT_ATTACHMENT_MAX_CHARS) {
      return fail({
        code: 'too-long',
        name,
        chars: text.length,
        maxChars: ASSISTANT_ATTACHMENT_MAX_CHARS,
      })
    }
    if (kind === 'json') {
      try {
        JSON.parse(text)
      } catch {
        return fail({ code: 'invalid-json', name })
      }
    }
    totalChars += text.length
    if (totalChars > ASSISTANT_ATTACHMENT_MAX_TOTAL_CHARS) {
      return fail({
        code: 'total-too-long',
        chars: totalChars,
        maxChars: ASSISTANT_ATTACHMENT_MAX_TOTAL_CHARS,
      })
    }
    const placeholder = takePlaceholder(
      defaultAttachmentPlaceholder(kind, name),
      n => t('ui.ai.attachments.placeholder.fileDuplicate', { name, n }),
    )
    added.push({
      id: makeId(),
      name,
      kind,
      size,
      text,
      placeholder,
    })
  }

  return { ok: true, attachments: [...existing, ...added] }
}

export type AssistantAttachmentRecipient = {
  model: string
  host: string
}

export type AssistantAttachmentSendSnapshot = {
  targetKey: string
  recipient: AssistantAttachmentRecipient
  question: string
  noteKey: string
  noteCount: number
  attachmentKey: string
  files: AssistantAttachmentSummary[]
}

export type AssistantAttachmentConsentState =
  | { status: 'idle' }
  | { status: 'pending'; snapshot: AssistantAttachmentSendSnapshot; key: string }

export const IDLE_ATTACHMENT_CONSENT: AssistantAttachmentConsentState = { status: 'idle' }

export function buildAttachmentSendSnapshot(input: {
  targetKey: string
  recipient: AssistantAttachmentRecipient
  question: string
  noteKey: string
  noteCount: number
  attachments: readonly AssistantAttachment[]
}): AssistantAttachmentSendSnapshot {
  return {
    targetKey: input.targetKey,
    recipient: { model: input.recipient.model, host: input.recipient.host },
    question: input.question,
    noteKey: input.noteKey,
    noteCount: input.noteCount,
    attachmentKey: attachmentMaterialKey(input.attachments),
    files: attachmentSummaries(input.attachments),
  }
}

export function attachmentConsentKey(snapshot: AssistantAttachmentSendSnapshot): string {
  return JSON.stringify([
    snapshot.targetKey,
    snapshot.recipient.model,
    snapshot.recipient.host,
    snapshot.question,
    snapshot.noteKey,
    snapshot.noteCount,
    snapshot.attachmentKey,
  ])
}

/** Queue a one-send confirmation; selecting files never calls this with a send right. */
export function requestAttachmentConsent(
  snapshot: AssistantAttachmentSendSnapshot,
): AssistantAttachmentConsentState {
  return { status: 'pending', snapshot, key: attachmentConsentKey(snapshot) }
}

/** Consume the confirmation only when the current recipient and material still match. */
export function confirmAttachmentConsent(
  state: AssistantAttachmentConsentState,
  currentKey: string,
): { state: AssistantAttachmentConsentState; allowed: boolean } {
  if (state.status !== 'pending' || state.key !== currentKey) {
    return { state: IDLE_ATTACHMENT_CONSENT, allowed: false }
  }
  return { state: IDLE_ATTACHMENT_CONSENT, allowed: true }
}

export function cancelAttachmentConsent(
  _state: AssistantAttachmentConsentState,
): AssistantAttachmentConsentState {
  return IDLE_ATTACHMENT_CONSENT
}

export function invalidateAttachmentConsent(
  _state: AssistantAttachmentConsentState,
): AssistantAttachmentConsentState {
  return IDLE_ATTACHMENT_CONSENT
}
