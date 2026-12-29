import { normalizeAiQuestionRequest, type AiQuestionOutcome, type AiQuestionRequest } from './question.ts'
import { t } from '../infra/msg.ts'
import { parseAcpObject, acpPermissionAllowOption } from './acp.ts'
import { ACP_REGISTRY_MAX_NAME } from './acp-registry.ts'

const ACP_PERMISSION_TITLE_MAX = 200
const ACP_PERMISSION_PENDING_MAX = 16
const CONTROL = /[\u0000-\u001f\u007f]/

/** ACP v1 nests the tool call; v2 carries the same display title at the top level. */
export function acpPermissionTitle(raw: unknown): string | null {
  const params = parseAcpObject(raw)
  if (!params) return null
  const toolCall = parseAcpObject(params.toolCall)
  const candidate = toolCall?.title ?? params.title
  if (typeof candidate !== 'string') return null
  const title = candidate.trim()
  if (title === '' || title.length > ACP_PERMISSION_TITLE_MAX || CONTROL.test(title)) return null
  return title
}

function safeSingleLine(raw: string, max: number): boolean {
  return raw.trim() !== '' && raw.length <= max && !CONTROL.test(raw)
}

export async function askAcpPermission(
  agentName: string,
  title: string,
  ask: (request: AiQuestionRequest) => Promise<AiQuestionOutcome>,
): Promise<boolean> {
  if (typeof agentName !== 'string' || !safeSingleLine(agentName, ACP_REGISTRY_MAX_NAME)
    || typeof title !== 'string' || !safeSingleLine(title, ACP_PERMISSION_TITLE_MAX)
    || typeof ask !== 'function') return false
  const deny = t('ui.ai.acp.permission.deny')
  const allow = t('ui.ai.acp.permission.allow')
  const parsed = normalizeAiQuestionRequest({
    questions: [{
      header: t('ui.ai.acp.permission.header'),
      question: t('ui.ai.acp.permission.question', { agent: agentName.trim(), title: title.trim() }),
      options: [{ label: deny }, { label: allow }],
      multiple: false,
      custom: false,
    }],
  })
  if (!parsed.ok || deny === allow) return false
  try {
    const outcome = await ask(parsed.value)
    if (!outcome || outcome.status !== 'answered' || !Array.isArray(outcome.answers) || outcome.answers.length !== 1) return false
    const answer = outcome.answers[0]
    return answer?.index === 0 && answer.selected.length === 1 && answer.selected[0] === allow && answer.custom === ''
  } catch {
    return false
  }
}

export type AcpPermissionRequest = (title: string, signal: AbortSignal) => Promise<boolean>

const cancelledReply = (id: string | number): unknown => ({
  jsonrpc: '2.0',
  id,
  result: { outcome: { outcome: 'cancelled' } },
})

export function createAcpPermissions(
  ask: AcpPermissionRequest | undefined,
  send: (message: unknown) => void,
): {
  request(id: string | number, raw: unknown, owned: boolean): void
  cancel(id: unknown): void
  dispose(): void
} {
  const pending = new Map<string | number, AbortController>()
  let disposed = false
  const replyCancelled = (id: string | number): void => {
    try {
      send(cancelledReply(id))
    } catch {
      /* The transport may already be closed. */
    }
  }
  const cancelPending = (id: string | number, entry: AbortController): void => {
    if (pending.get(id) !== entry) return
    pending.delete(id)
    entry.abort()
    replyCancelled(id)
  }
  const settle = (id: string | number, entry: AbortController, allowed: boolean, optionId: string): void => {
    if (pending.get(id) !== entry) return
    pending.delete(id)
    try {
      send(allowed
        ? { jsonrpc: '2.0', id, result: { outcome: { outcome: 'selected', optionId } } }
        : cancelledReply(id))
    } catch {
      /* The transport may already be closed. */
    }
  }
  return {
    request(id, raw, owned) {
      if (disposed || !owned || pending.has(id)) {
        if (!disposed && !pending.has(id)) replyCancelled(id)
        return
      }
      const title = acpPermissionTitle(raw)
      const optionId = acpPermissionAllowOption(raw)
      if (!ask || title === null || optionId === null || pending.size >= ACP_PERMISSION_PENDING_MAX) {
        replyCancelled(id)
        return
      }
      const entry = new AbortController()
      pending.set(id, entry)
      let decision: Promise<boolean>
      try {
        decision = Promise.resolve(ask(title, entry.signal))
      } catch {
        settle(id, entry, false, optionId)
        return
      }
      void decision.then(
        (allowed) => settle(id, entry, allowed === true, optionId),
        () => settle(id, entry, false, optionId),
      )
    },
    cancel(id) {
      if ((typeof id !== 'string' && typeof id !== 'number') || (typeof id === 'number' && !Number.isFinite(id))) return
      const entry = pending.get(id)
      if (entry) cancelPending(id, entry)
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const [id, entry] of pending) cancelPending(id, entry)
    },
  }
}
