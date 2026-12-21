/**
 * 子代理迟到回复的 carryover（纯逻辑、零 DOM）。
 *
 * 父轮结束后，只有该轮「已声明的未完成子代理」仍可被订阅；订阅严格归属到
 * worker 实例 + 库 + 对话 + 原轮 runId + 根会话 + 子 ID。终态只接受一次，
 * 进程退出/用户取消只释放、不伪造完成；结果先作为普通子代理事件写回原对话
 * 历史，再由独立的 wake 闸门决定是否续接主模型。
 */
import {
  ACP_CHILD_UPDATE_METHOD,
  acpChildSessionUpdateEvents,
  acpChildUpdateEvents,
  acpChildUpdateParams,
  acpUpdateEvents,
  parseAcpObject,
  releaseAcpToolLinks,
} from './acp.ts'
import { isSafeNativeKey, isSafeNativeSessionId } from './native-sessions.ts'
import {
  applyAiSubagentEvent,
  normalizeAiSubagent,
  normalizeAiSubagentEvent,
  type AiSubagentEvent,
  type AiSubagentInfo,
  type AiSubagentStatus,
} from './subagents.ts'

const TARGET_MAX = 240
const WORKER_KEY_MAX = 2048
const ROOT_MAX = 512

export type AiLateSubagentReason =
  | 'process-exited'
  | 'cancelled'
  | 'stopped'
  | 'library-changed'
  | 'session-deleted'
  | 'released'
  | 'app-exit'
  | 'superseded'

const RELEASE_REASONS: readonly AiLateSubagentReason[] = [
  'process-exited', 'cancelled', 'stopped', 'library-changed', 'session-deleted',
  'released', 'app-exit', 'superseded',
]

export interface AiCarryoverTarget {
  libraryId: string
  conversationId: string
  turnId: string
  provider: string
  providerInstance: string
  owner?: string
}

/** 主进程在发起一轮对话时附加的 carryover 元数据（redact 只在主进程内使用，不过桥）。 */
export interface AgentCarryoverContext extends AiCarryoverTarget {
  redact?: (text: string) => string
}

interface AiLateSubagentBase {
  libraryId: string
  conversationId: string
  turnId: string
  provider: string
  providerInstance: string
  rootSessionId: string
  /** 仅主进程内部路由窗口用；渲染层归一化时会去掉 */
  owner?: string
}

export interface AiLateSubagentUpdateMessage extends AiLateSubagentBase {
  kind: 'update'
  childId: string
  event: AiSubagentEvent
  wake: boolean
}

export interface AiLateSubagentReleasedMessage extends AiLateSubagentBase {
  kind: 'released'
  reason: AiLateSubagentReason
  childId?: string
}

export type AiLateSubagentMessage = AiLateSubagentUpdateMessage | AiLateSubagentReleasedMessage

function safeToken(value: unknown, max = TARGET_MAX): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > max || trimmed !== value) return null
  if (!isSafeNativeKey(trimmed)) return null
  return trimmed
}

function safeRootSessionId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (value.length > ROOT_MAX || !isSafeNativeSessionId(value)) return null
  return value
}

function safeWorkerKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > WORKER_KEY_MAX || trimmed !== value) return null
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null
  return trimmed
}

export function normalizeAiCarryoverTarget(raw: unknown): AiCarryoverTarget | null {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : null
  if (!o) return null
  const libraryId = safeToken(o.libraryId)
  const conversationId = safeToken(o.conversationId)
  const turnId = safeToken(o.turnId)
  const provider = safeToken(o.provider)
  const providerInstance = safeToken(o.providerInstance)
  if (!libraryId || !conversationId || !turnId || !provider || !providerInstance) return null
  let owner: string | undefined
  if (o.owner !== undefined) {
    const parsed = safeToken(o.owner)
    if (!parsed) return null
    owner = parsed
  }
  return { libraryId, conversationId, turnId, provider, providerInstance, ...(owner ? { owner } : {}) }
}

function isTerminalStatus(status: AiSubagentStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

const TERMINAL_STATUSES: readonly AiSubagentStatus[] = ['completed', 'failed', 'cancelled']

function baseOf(target: AiCarryoverTarget, rootSessionId: string): AiLateSubagentBase {
  return {
    libraryId: target.libraryId,
    conversationId: target.conversationId,
    turnId: target.turnId,
    provider: target.provider,
    providerInstance: target.providerInstance,
    rootSessionId,
    ...(target.owner !== undefined ? { owner: target.owner } : {}),
  }
}

function rendererBase(target: AiCarryoverTarget, rootSessionId: string): AiLateSubagentBase {
  const { owner: _owner, ...base } = baseOf(target, rootSessionId)
  return base
}

function redactEvent(event: AiSubagentEvent, redact: (text: string) => string): AiSubagentEvent {
  // 子 ID 是归属键的一部分，不能因脱敏而丢失；正文/标题/任务/错误按当前 run 的令牌脱敏。
  return {
    type: 'subagent',
    id: event.id,
    ...(event.name !== undefined ? { name: redact(event.name) } : {}),
    ...(event.status !== undefined ? { status: event.status } : {}),
    ...(event.delta !== undefined ? { delta: redact(event.delta) } : {}),
    ...(event.text !== undefined ? { text: redact(event.text) } : {}),
    ...(event.error !== undefined ? { error: redact(event.error) } : {}),
    ...(event.task !== undefined ? { task: redact(event.task) } : {}),
    ...(event.childSessionId !== undefined ? { childSessionId: event.childSessionId } : {}),
    ...(event.toolId !== undefined ? { toolId: event.toolId } : {}),
    ...(event.provider !== undefined ? { provider: event.provider } : {}),
    ...(event.providerInstance !== undefined ? { providerInstance: event.providerInstance } : {}),
  }
}

interface CarryoverRecord {
  workerKey: string
  target: AiCarryoverTarget
  rootSessionId: string
  children: Map<string, { state: AiSubagentInfo; terminal: boolean }>
  redact?: (text: string) => string
}

const targetKey = (workerKey: string, target: AiCarryoverTarget, rootSessionId: string): string =>
  `${workerKey}\0${target.libraryId}\0${target.conversationId}\0${target.turnId}\0${rootSessionId}\0${target.provider}\0${target.providerInstance}`

function eventsForRecord(rawMsg: Record<string, unknown>, record: CarryoverRecord): AiSubagentEvent[] {
  const method = typeof rawMsg.method === 'string' ? rawMsg.method : ''
  if (method === ACP_CHILD_UPDATE_METHOD) {
    const params = acpChildUpdateParams(rawMsg.params)
    if (!params) return []
    if (params.rootSessionId !== record.rootSessionId) return []
    // 只认直接挂在根父会话下的已声明子代理；缺父字段或父不是根父会话都不收。
    if (params.parentSessionId !== undefined && params.parentSessionId !== record.rootSessionId) return []
    if (!record.children.has(params.childSessionId)) return []
    return acpChildUpdateEvents(rawMsg.params)
      .filter((event): event is AiSubagentEvent =>
        event.type === 'subagent' && event.id === params.childSessionId && record.children.has(event.id))
  }
  if (method === 'session/update') {
    const params = parseAcpObject(rawMsg.params)
    if (!params) return []
    const sid = typeof params.sessionId === 'string' ? params.sessionId.trim() : ''
    if (sid === record.rootSessionId) {
      return acpUpdateEvents(params.update, () => 'carryover-tool', record.rootSessionId)
        .filter((event): event is AiSubagentEvent =>
          event.type === 'subagent' && record.children.has(event.id))
    }
    // 标准 ACP 允许子会话直推 session/update；只有已声明的目标子会话可进入。
    const child = record.children.get(sid)
    if (!child) return []
    return acpChildSessionUpdateEvents(sid, child.state.name, params.update)
      .filter((event): event is AiSubagentEvent =>
        event.type === 'subagent' && event.id === sid)
  }
  return []
}

export interface AcpCarryoverRegistration {
  workerKey: string
  target: AgentCarryoverContext
  rootSessionId: string
  /** 本轮已观察到的子代理记录；只登记仍处 running 的已知未完成项 */
  subagents: readonly unknown[]
}

export interface AcpCarryoverReleaseFilter {
  workerKey?: string
  owner?: string
  providerInstance?: string
  libraryId?: string
  conversationId?: string
  turnId?: string
  rootSessionId?: string
}

function recordMatches(record: CarryoverRecord, filter: AcpCarryoverReleaseFilter): boolean {
  if (filter.workerKey !== undefined && record.workerKey !== filter.workerKey) return false
  if (filter.owner !== undefined && record.target.owner !== filter.owner) return false
  if (filter.providerInstance !== undefined && record.target.providerInstance !== filter.providerInstance) return false
  if (filter.libraryId !== undefined && record.target.libraryId !== filter.libraryId) return false
  if (filter.conversationId !== undefined && record.target.conversationId !== filter.conversationId) return false
  if (filter.turnId !== undefined && record.target.turnId !== filter.turnId) return false
  if (filter.rootSessionId !== undefined && record.rootSessionId !== filter.rootSessionId) return false
  return true
}

function hasFilter(filter: AcpCarryoverReleaseFilter): boolean {
  return filter.workerKey !== undefined || filter.owner !== undefined
    || filter.providerInstance !== undefined
    || filter.libraryId !== undefined || filter.conversationId !== undefined
    || filter.turnId !== undefined || filter.rootSessionId !== undefined
}

/** 常驻 ACP worker 共享的纯状态表：按 worker 实例 + 归属键保存已知未完成子代理订阅。 */
export class AcpCarryoverRegistry {
  private records = new Map<string, CarryoverRecord>()

  register(input: AcpCarryoverRegistration): boolean {
    const workerKey = safeWorkerKey(input.workerKey)
    const target = normalizeAiCarryoverTarget(input.target)
    const rootSessionId = safeRootSessionId(input.rootSessionId)
    if (!workerKey || !target || !rootSessionId) return false
    const children = new Map<string, { state: AiSubagentInfo; terminal: boolean }>()
    for (const raw of input.subagents) {
      const normalized = normalizeAiSubagent(raw)
      if (!normalized || normalized.status !== 'running') continue
      if (children.has(normalized.id)) continue
      children.set(normalized.id, { state: normalized, terminal: false })
    }
    if (children.size === 0) return false
    const key = targetKey(workerKey, target, rootSessionId)
    if (this.records.has(key)) return false
    const redact = typeof input.target.redact === 'function' ? input.target.redact : undefined
    this.records.set(key, {
      workerKey,
      target,
      rootSessionId,
      children,
      ...(redact ? { redact } : {}),
    })
    return true
  }

  hasActive(filter: AcpCarryoverReleaseFilter = {}): boolean {
    if (!hasFilter(filter)) return this.records.size > 0
    for (const record of this.records.values()) {
      if (recordMatches(record, filter)) return true
    }
    return false
  }

  activeCount(): number {
    return this.records.size
  }

  handleNotification(workerKeyRaw: unknown, rawMsg: unknown): AiLateSubagentMessage[] {
    const workerKey = safeWorkerKey(workerKeyRaw)
    if (!workerKey) return []
    if (!rawMsg || typeof rawMsg !== 'object' || Array.isArray(rawMsg)) return []
    const rawMsgObject = rawMsg as Record<string, unknown>
    const out: AiLateSubagentMessage[] = []
    const empty: Array<[string, CarryoverRecord]> = []
    for (const [key, record] of this.records) {
      if (record.workerKey !== workerKey) continue
      const events = eventsForRecord(rawMsgObject, record)
      if (events.length === 0) continue
      for (const event of events) {
        const child = record.children.get(event.id)
        if (!child || child.terminal) continue
        const normalized = normalizeAiSubagentEvent(event)
        if (!normalized) continue
        const previous = child.state
        const nextList = applyAiSubagentEvent([previous], normalized)
        const next = nextList[0]
        if (!next || next === previous) continue
        child.state = next
        let wake = false
        if (normalized.status !== undefined && isTerminalStatus(normalized.status)) {
          child.terminal = true
          wake = normalized.status !== 'cancelled'
        }
        const safeEvent = record.redact ? redactEvent(normalized, record.redact) : normalized
        out.push({
          kind: 'update',
          ...baseOf(record.target, record.rootSessionId),
          childId: normalized.id,
          event: safeEvent,
          wake,
        })
      }
      if ([...record.children.values()].every(child => child.terminal)) empty.push([key, record])
    }
    for (const [key, record] of empty) {
      this.records.delete(key)
      if (![...this.records.values()].some(other => other.rootSessionId === record.rootSessionId)) {
        releaseAcpToolLinks(record.rootSessionId)
      }
    }
    return out
  }

  releaseWhere(filter: AcpCarryoverReleaseFilter = {}, reason: AiLateSubagentReason = 'released'): AiLateSubagentMessage[] {
    const out: AiLateSubagentMessage[] = []
    const releasedRoots = new Set<string>()
    for (const [key, record] of [...this.records]) {
      if (hasFilter(filter) && !recordMatches(record, filter)) continue
      this.records.delete(key)
      releasedRoots.add(record.rootSessionId)
      out.push({
        kind: 'released',
        ...baseOf(record.target, record.rootSessionId),
        reason: RELEASE_REASONS.includes(reason) ? reason : 'released',
      })
    }
    for (const rootSessionId of releasedRoots) {
      if (![...this.records.values()].some(record => record.rootSessionId === rootSessionId)) {
        releaseAcpToolLinks(rootSessionId)
      }
    }
    return out
  }

  releaseWorker(workerKey: string, reason: AiLateSubagentReason = 'process-exited'): AiLateSubagentMessage[] {
    return this.releaseWhere({ workerKey }, reason)
  }
}

/** 渲染层收到的迟到事件归一化：坏字段/伪造 wake/未知子 ID 一律丢弃。 */
export function normalizeAiLateSubagentMessage(raw: unknown): AiLateSubagentMessage | null {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : null
  if (!o) return null
  const target = normalizeAiCarryoverTarget(o)
  const rootSessionId = safeRootSessionId(o.rootSessionId)
  if (!target || !rootSessionId) return null
  const base = rendererBase(target, rootSessionId)
  if (o.kind === 'released') {
    const reason = typeof o.reason === 'string' && (RELEASE_REASONS as readonly string[]).includes(o.reason)
      ? o.reason as AiLateSubagentReason
      : null
    if (!reason) return null
    if (o.childId !== undefined) {
      const childId = safeToken(o.childId, 120)
      if (!childId) return null
      return { kind: 'released', ...base, reason, childId }
    }
    return { kind: 'released', ...base, reason }
  }
  if (o.kind !== 'update') return null
  const childId = typeof o.childId === 'string' ? o.childId.trim() : ''
  if (childId === '' || childId.length > 120 || /[\u0000-\u001f\u007f]/.test(childId)) return null
  const rawEvent = o.event && typeof o.event === 'object' && !Array.isArray(o.event)
    ? { ...(o.event as Record<string, unknown>), type: 'subagent' }
    : null
  if (!rawEvent) return null
  const event = normalizeAiSubagentEvent(rawEvent)
  if (!event || event.id !== childId) return null
  const wake = o.wake === true
    && (event.status === 'completed' || event.status === 'failed')
  return { kind: 'update', ...base, childId, event, wake }
}

export interface LateSubagentTurnLike {
  runId?: string
  libraryId?: string
  subagents?: readonly AiSubagentInfo[]
}

/** 把迟到事件写回原对话历史里精确匹配运行轮次的那一条；子 ID 必须该轮已知。 */
export function applyLateSubagentToTurns<T extends LateSubagentTurnLike>(
  turns: readonly T[],
  message: AiLateSubagentMessage,
  at?: number,
): { turns: T[]; index: number; item: AiSubagentInfo; changed: boolean } | null {
  if (message.kind !== 'update') return null
  let index = -1
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    if (!turn || turn.runId !== message.turnId) continue
    if ((turn.libraryId ?? '') !== message.libraryId) continue
    index = i
    break
  }
  if (index < 0) return null
  const turn = turns[index]!
  const before = Array.isArray(turn.subagents) ? [...turn.subagents] : []
  if (!before.some(item => item.id === message.childId)) return null
  const event: AiSubagentEvent = {
    ...message.event,
    ...(message.event.provider === undefined ? { provider: message.provider } : {}),
    ...(message.event.providerInstance === undefined ? { providerInstance: message.providerInstance } : {}),
  }
  const prevItem = before.find(entry => entry.id === message.childId)
  const after = applyAiSubagentEvent(before, event)
  const nextItem = after.find(entry => entry.id === message.childId)
  if (!nextItem) return null
  let item = nextItem
  if (typeof at === 'number' && Number.isFinite(at) && at >= 0) {
    const time = Math.floor(at)
    const terminal = item.status === 'completed' || item.status === 'failed' || item.status === 'cancelled'
    const startedAt = item.startedAt ?? prevItem?.startedAt ?? time
    const completedAt = terminal ? (item.completedAt ?? time) : item.completedAt
    if (startedAt !== item.startedAt || completedAt !== item.completedAt) {
      item = {
        ...item,
        startedAt,
        ...(completedAt !== undefined ? { completedAt } : {}),
      }
    }
  }
  const changed = after !== before || item !== nextItem
  if (!changed) return { turns: [...turns], index, item, changed: false }
  const updatedTurn = {
    ...turn,
    subagents: after.map(entry => entry.id === message.childId ? item : { ...entry }),
    libraryId: message.libraryId,
  }
  const next = [...turns]
  next[index] = updatedTurn
  return {
    turns: next,
    index,
    item: updatedTurn.subagents!.find(entry => entry.id === message.childId)!,
    changed: true,
  }
}

/** 迟到订阅被释放（停止/删会话/断连/重启）：目标轮里仍在运行的子代理不可永远保持运行态。 */
export function applyLateSubagentReleaseToTurns<T extends LateSubagentTurnLike>(
  turns: readonly T[],
  message: Extract<AiLateSubagentMessage, { kind: 'released' }>,
  at?: number,
): { turns: T[]; changed: boolean } | null {
  let index = -1
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    if (!turn || turn.runId !== message.turnId) continue
    if ((turn.libraryId ?? '') !== message.libraryId) continue
    index = i
    break
  }
  if (index < 0) return null
  const turn = turns[index]!
  const before = Array.isArray(turn.subagents) ? [...turn.subagents] : []
  const status: AiSubagentStatus = message.reason === 'process-exited' ? 'failed' : 'cancelled'
  const time = typeof at === 'number' && Number.isFinite(at) && at >= 0 ? Math.floor(at) : undefined
  let changed = false
  const after = before.map(entry => {
    if (entry.status !== 'running') return entry
    if (message.childId !== undefined && entry.id !== message.childId) return entry
    changed = true
    return {
      ...entry,
      status,
      ...(time !== undefined && entry.completedAt === undefined ? { completedAt: time } : {}),
    }
  })
  if (!changed) return { turns: [...turns], changed: false }
  const updatedTurn = { ...turn, subagents: after }
  const next = [...turns]
  next[index] = updatedTurn
  return { turns: next, changed: true }
}

export function lateSubagentWakeKey(message: Pick<AiLateSubagentUpdateMessage, 'turnId' | 'childId'>): string {
  return `${message.turnId}\0${message.childId}`
}

/** 只有提供方真实终态且带正文/错误才算有可消费结果；无正文的 completed 不伪造内容。 */
export function hasLateSubagentResult(item: AiSubagentInfo): boolean {
  if (!TERMINAL_STATUSES.includes(item.status)) return false
  if (item.status === 'cancelled') return false
  return item.text.trim() !== '' || (item.error?.trim() ?? '') !== ''
}

export interface LateSubagentWakeGateInput {
  phase: 'input' | 'generating' | 'submitting' | 'review' | 'conflict' | 'proposal' | 'result' | 'closed'
  wake: boolean
  libraryMatches: boolean
  turnFound: boolean
  permissionMatches: boolean
  instanceMatches: boolean
  hasResult: boolean
  alreadyHandled: boolean
}

export type LateSubagentWakeDecision = 'start' | 'queue' | 'ignore'

/** T3 风格 continuation 闸门：去重、不跨实例/库/权限、忙时只合并排队不并发起流。 */
export function decideLateSubagentWake(input: LateSubagentWakeGateInput): LateSubagentWakeDecision {
  if (
    !input.wake || input.alreadyHandled || !input.libraryMatches || !input.turnFound
    || !input.permissionMatches || !input.instanceMatches || !input.hasResult
  ) return 'ignore'
  if (input.phase === 'closed') return 'ignore'
  if (input.phase === 'input') return 'start'
  if (input.phase === 'generating' || input.phase === 'submitting') return 'queue'
  return 'ignore'
}
