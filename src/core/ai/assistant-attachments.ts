import { uuidv7Hex } from '../model/ids.ts'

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
export const ASSISTANT_ATTACHMENT_MAX_CHARS = 12000
export const ASSISTANT_ATTACHMENT_MAX_TOTAL_CHARS = 24000
export const ASSISTANT_ATTACHMENT_SOURCE_PREFIX = 'attachment:'

export const ASSISTANT_ATTACHMENT_ACCEPT = [
  '.txt', '.log', '.md', '.markdown', '.csv', '.tsv', '.json',
  'text/plain', 'text/markdown', 'text/csv', 'application/json',
].join(',')

export type AssistantAttachmentKind = 'text' | 'markdown' | 'csv' | 'json'

const EXTENSIONS: Readonly<Record<string, AssistantAttachmentKind>> = {
  txt: 'text',
  log: 'text',
  md: 'markdown',
  markdown: 'markdown',
  csv: 'csv',
  tsv: 'csv',
  json: 'json',
}

export type AssistantAttachment = {
  id: string
  name: string
  kind: AssistantAttachmentKind
  size: number
  text: string
}

export type AssistantAttachmentSummary = {
  id: string
  name: string
  kind: AssistantAttachmentKind
  size: number
}

export type AssistantAttachmentRawFile = {
  name: string
  size: number
  /** null means the file was not read (over the byte cap or read failed). */
  bytes: Uint8Array | null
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

/** Extension allowlist only: MIME types are caller-controlled and not proof of format. */
export function attachmentKindOf(name: string): AssistantAttachmentKind | null {
  const clean = sanitizeAttachmentName(name)
  const dot = clean.lastIndexOf('.')
  if (dot <= 0 || dot === clean.length - 1) return null
  return EXTENSIONS[clean.slice(dot + 1).toLowerCase()] ?? null
}

export function assistantAttachmentSourceId(id: string): string {
  return ASSISTANT_ATTACHMENT_SOURCE_PREFIX + id
}

export function isAttachmentSourceId(id: string): boolean {
  return id.startsWith(ASSISTANT_ATTACHMENT_SOURCE_PREFIX)
}

export function attachmentSummaries(list: readonly AssistantAttachment[]): AssistantAttachmentSummary[] {
  return list.map(({ id, name, kind, size }) => ({ id, name, kind, size }))
}

export function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(2)} MB`
}

export function attachmentMaterialKey(attachments: readonly AssistantAttachment[]): string {
  return JSON.stringify(attachments.map(({ id, name, kind, size, text }) => [id, name, kind, size, text]))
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
  for (const raw of files) {
    const name = sanitizeAttachmentName(raw.name)
    const kind = attachmentKindOf(name)
    if (!kind) return fail({ code: 'unsupported', name })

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
    added.push({
      id: makeId(),
      name,
      kind,
      size,
      text,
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
