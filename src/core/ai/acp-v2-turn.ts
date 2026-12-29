import { acpContentText, acpUpdateEvents, parseAcpObject } from './acp.ts'
import { acpPlanEvent, normalizeAiPlanUpdate } from './plan.ts'
import { normalizeAcpContextUpdate, type TokenUsageContextSnapshot } from './token-usage.ts'
import type { AiStreamEvent } from './stream.ts'

type MessageKind = 'text' | 'reasoning'
interface MessageText { kind: MessageKind; text: string }
type Foreground =
  | { state: 'waiting' }
  | { state: 'finished' }
  | { state: 'active'; afterReceipt: boolean }
  | { state: 'idle'; afterReceipt: boolean; update: Record<string, unknown> }

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function messageKey(kind: MessageKind, id: string): string {
  return `${kind}\0${id}`
}

function planEvent(raw: Record<string, unknown>): AiStreamEvent | undefined {
  const type = raw.type
  if (type === 'items') return acpPlanEvent(raw.entries)
  if (type === 'markdown' && typeof raw.content === 'string') {
    const content = raw.content
    if (content.trim() === '') return normalizeAiPlanUpdate({ steps: [] })
    const entries: { step: string; status: 'pending' | 'completed' }[] = []
    let fence: '`' | '~' | undefined
    for (const line of content.split(/\r?\n/)) {
      const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line)
      if (fenceMatch) {
        const marker = fenceMatch[1]![0] as '`' | '~'
        if (fence === undefined) fence = marker
        else if (marker === fence) fence = undefined
        continue
      }
      if (fence !== undefined) continue
      const checkbox = /^\s*[-*+]\s+\[([ xX])\]\s+(\S.*)$/.exec(line)
      const list = /^\s*(?:[-*+]\s+|\d+[.)]\s+)(\S.*)$/.exec(line)
      if (checkbox) entries.push({ step: checkbox[2]!.trim(), status: checkbox[1]!.trim() === '' ? 'pending' : 'completed' })
      else if (list) entries.push({ step: list[1]!.trim(), status: 'pending' })
    }
    return entries.length > 0 ? normalizeAiPlanUpdate({ steps: entries }) : undefined
  }
  return undefined
}

/** A small stateful adapter for one ACP v2 `session/prompt` foreground turn. */
export function createAcpV2Turn(sessionId: string): {
  update(raw: unknown): AiStreamEvent[]
  accepted(result: unknown): boolean
  finished: Promise<Record<string, unknown>>
  readonly contextUsage: ReturnType<typeof normalizeAcpContextUpdate>
} {
  const messages = new Map<string, MessageText>()
  const emitted = new Map<MessageKind, string>([['text', ''], ['reasoning', '']])
  const lastMessageKey = new Map<MessageKind, string>()
  const plans = new Map<string, AiStreamEvent>()
  const userMessageIds = new Set<string>()
  let usage: TokenUsageContextSnapshot | undefined
  let contextSize: number | undefined
  let acceptedId: string | undefined
  let foreground: Foreground = { state: 'waiting' }
  let resolveFinished!: (value: Record<string, unknown>) => void
  const finished = new Promise<Record<string, unknown>>(resolve => { resolveFinished = resolve })
  let fallbackToolId = 0

  const finishIfReady = (): void => {
    if (foreground.state !== 'idle' || !acceptedId) return
    if (userMessageIds.size && !userMessageIds.has(acceptedId) && !foreground.afterReceipt) return
    const { update } = foreground
    const reason = nonEmptyString(update.stopReason)
    const result: Record<string, unknown> = { stopReason: reason ?? null }
    if (reason === 'error' && update.error != null) result.error = update.error
    foreground = { state: 'finished' }
    resolveFinished(result)
  }

  const adapter = {
    update(raw: unknown): AiStreamEvent[] {
      const outer = parseAcpObject(raw)
      if (foreground.state === 'finished' || !outer) return []
      if (outer.sessionId !== undefined && outer.sessionId !== sessionId) return []
      const update = parseAcpObject(outer.update) ?? outer
      const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
      const events: AiStreamEvent[] = []

      if (kind === 'usage_update') {
        if (Object.hasOwn(update, 'size')) {
          if (update.size === null) contextSize = undefined
          else if (typeof update.size === 'number') {
            const normalizedSize = normalizeAcpContextUpdate({ used: 0, size: update.size })
            if (normalizedSize) contextSize = normalizedSize.size
          }
        }
        if (update.used === null) {
          usage = undefined
        } else if (Object.hasOwn(update, 'used') && typeof update.used === 'number') {
          const normalized = normalizeAcpContextUpdate({ used: update.used, ...(contextSize !== undefined ? { size: contextSize } : {}) })
          if (normalized) usage = normalized
          else if (usage && Object.hasOwn(update, 'size')) {
            usage = normalizeAcpContextUpdate({ used: usage.used, ...(contextSize !== undefined ? { size: contextSize } : {}) })
          }
        } else if (usage && Object.hasOwn(update, 'size')) {
          usage = normalizeAcpContextUpdate({ used: usage.used, ...(contextSize !== undefined ? { size: contextSize } : {}) })
        }
        return []
      }

      if (kind === 'state_update') {
        if (update.state === 'running' || update.state === 'requires_action') {
          const afterReceipt = (update.state === 'running' && !!acceptedId)
            || (foreground.state !== 'waiting' && foreground.afterReceipt)
          foreground = { state: 'active', afterReceipt }
        } else if (update.state === 'unknown' && foreground.state === 'idle') {
          foreground = { state: 'active', afterReceipt: foreground.afterReceipt }
        } else if (update.state === 'idle' && foreground.state !== 'waiting') {
          foreground = { state: 'idle', afterReceipt: foreground.afterReceipt, update }
          finishIfReady()
        }
        return []
      }

      if (kind === 'user_message' || kind === 'user_message_chunk') {
        const messageId = nonEmptyString(update.messageId)
        if (messageId) {
          userMessageIds.add(messageId)
          if (messageId === acceptedId) finishIfReady()
        }
        return []
      }

      const fullKind: MessageKind | undefined = kind === 'agent_message' || kind === 'agent_message_chunk'
        ? 'text'
        : kind === 'agent_thought' || kind === 'agent_thought_chunk' ? 'reasoning' : undefined
      if (fullKind) {
        if (!Object.hasOwn(update, 'content')) return []
        const id = nonEmptyString(update.messageId)
        if (!id) return []
        const key = messageKey(fullKind, id)
        const prior = messages.get(key)?.text ?? ''
        const chunk = kind.endsWith('_chunk')
        const content = acpContentText(update.content)
        const next = chunk ? prior + content : content
        if (next === prior) return []
        if (!messages.has(key)) lastMessageKey.set(fullKind, key)
        messages.set(key, { kind: fullKind, text: next })
        const previous = emitted.get(fullKind) ?? ''
        const isTailAppend = chunk && lastMessageKey.get(fullKind) === key
        const aggregate = isTailAppend
          ? previous + content
          : [...messages.values()].filter(message => message.kind === fullKind)
            .map(message => message.text).join('')
        if (aggregate === previous) return []
        emitted.set(fullKind, aggregate)
        events.push(isTailAppend
          ? { type: fullKind, delta: content }
          : aggregate.startsWith(previous)
          ? { type: fullKind, delta: aggregate.slice(previous.length) }
          : { type: fullKind, delta: aggregate, replace: true })
        return events
      }

      if (kind === 'plan_update') {
        const plan = parseAcpObject(update.plan)
        const id = plan ? nonEmptyString(plan.planId) : undefined
        const event = plan ? planEvent(plan) : undefined
        if (id && event) {
          plans.delete(id)
          plans.set(id, event)
          events.push(event)
        }
        return events
      }
      if (kind === 'plan_removed') {
        const id = nonEmptyString(update.planId)
        if (id && plans.delete(id)) {
          const remaining = [...plans.values()].at(-1)
          events.push(remaining ?? { type: 'plan', plan: null })
        }
        return events
      }
      return acpUpdateEvents(update, () => `acp-v2-tool-${++fallbackToolId}`, sessionId)
    },

    accepted(result: unknown): boolean {
      const response = parseAcpObject(result)
      const messageId = response ? nonEmptyString(response.messageId) : undefined
      if (!messageId) return false
      if (acceptedId) return acceptedId === messageId
      acceptedId = messageId
      // 恢复会话时，回执前的运行与空闲可能属于重放的旧问题。
      if (userMessageIds.size && !userMessageIds.has(messageId)) foreground = { state: 'waiting' }
      finishIfReady()
      return true
    },

    finished,
    get contextUsage(): ReturnType<typeof normalizeAcpContextUpdate> { return usage },
  }
  return adapter
}
