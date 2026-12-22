/**
 * App-owned delegated tasks (pure state machine, zero DOM/IO).
 *
 * A delegated task is an independent child run owned by one assistant session in one
 * library. Terminal results are persisted once; completion delivery is planned from
 * persisted state so notifications are deduplicated, merged by task ID and recoverable:
 *
 *   pending -> claimed -> delivered -> acknowledged
 *              |  \        \
 *              |   \        -> pending (renderer rejected retryable, e.g. wrong library)
 *              |    -> disposed (cancelled / disabled / session missing / stopped)
 *              -> pending (unaccepted claim recovered after restart)
 */
import type { AiSubagentStatus } from './subagents.ts'
import type { AssistantPermissionMode } from './assistant-permission.ts'
import { normalizeNativeSessionBinding, type AssistantNativeSessionBinding } from './native-sessions.ts'
import { normalizeAiUsage, type AiUsageTokens } from './output-speed.ts'

export const DELEGATED_TASK_ACTIVE_MAX = 5
export const DELEGATED_TASK_SNAPSHOT_MAX = 100
export const DELEGATED_TASK_TASK_MAX_CHARS = 20_000
export const DELEGATED_TASK_TITLE_MAX_CHARS = 120
export const DELEGATED_TASK_RESULT_MAX_CHARS = 50_000
export const DELEGATED_TASK_ERROR_MAX_CHARS = 1_000

const OWNER_ID_MAX = 200
const DELIVERY_ID_MAX = 300
const SAFE_TASK_ID = /^[A-Za-z0-9._:-]{1,120}$/

export type DelegatedTaskStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
export type DelegatedTaskWorkState = 'working' | 'result_available'
export type DelegatedDeliveryState = 'pending' | 'claimed' | 'delivered' | 'acknowledged' | 'disposed'

export interface DelegatedTaskOwner {
  sessionId: string
  libraryId: string
  /** Runtime window binding only; cleared on recovery so the same library/session can rebind. */
  senderId?: number
}

export interface DelegatedTaskDelivery {
  state: DelegatedDeliveryState
  generation: number
  deliveryId?: string
  claimedAt?: number
  deliveredAt?: number
  acknowledgedAt?: number
  disposedAt?: number
  disposeReason?: string
}

export interface DelegatedTaskRecord {
  id: string
  childSessionId: string
  title: string
  task: string
  owner: DelegatedTaskOwner
  /** Parent run that created this task; completion wakes merge per parent run. */
  parentRunId: string
  /** Original provider target; continuation only runs when this instance/model is still valid. */
  target: DelegatedTaskTarget
  status: DelegatedTaskStatus
  result: string | null
  error: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  updatedAt: number
  completionDelivery: DelegatedTaskDelivery
  /** Verified provider-native child session binding (no tokens/secrets). */
  nativeSession?: AssistantNativeSessionBinding
  /** Real provider-reported token usage for this child run (retained for token aggregation). */
  usage?: AiUsageTokens
}

export interface DelegatedTaskOwnerCaller {
  sessionId: string
  libraryId: string
  senderId?: number
}

export interface DelegatedTaskCreateCaller extends DelegatedTaskOwnerCaller {
  runId?: string
  target: DelegatedTaskTarget
}

export interface DelegatedTaskTarget {
  configId: string
  baseUrl: string
  model: string
  agent?: string
  command?: string
  acpInstanceId?: string
  reasoning?: string
  mode?: string
  scope: 'read' | 'write'
  proposal: boolean
}

export interface DelegatedTaskInput {
  task: string
  title: string
}

export type DelegatedTaskOutcome =
  | { status: 'completed'; result: string }
  | { status: 'failed'; error: string }
  | { status: 'cancelled' }
  | { status: 'interrupted'; error?: string }

export interface DelegatedTaskStatusView {
  taskId: string
  childSessionId: string
  title: string
  /** 原始任务文本（详情展示用；旧主进程缺省不补造） */
  task?: string
  /** 目标模型（详情/行元信息；旧主进程缺省不补造） */
  model?: string
  status: DelegatedTaskStatus
  workState: DelegatedTaskWorkState
  summary: string | null
  error: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  hasPendingChildRuns: false
  hasPendingQuestion: false
  pendingApproval: null
  waitTimedOut: boolean
  /** Original parent run that created this task (omitted by older main processes). */
  parentRunId?: string
  /** Provider or ACP instance identifier from target (omitted if unavailable). */
  provider?: string
  /** Original task MCP scope cap (used to prevent child-thread privilege escalation). */
  scope?: 'read' | 'write'
  /** Whether original task ran in proposal-only mode. */
  proposal?: boolean
  /** Verified native child session binding (omitted for legacy/unsupported runs). */
  nativeSession?: AssistantNativeSessionBinding
  /** Real provider-reported token usage for this child run (omitted if unavailable). */
  usage?: AiUsageTokens
}

export interface DelegatedCompletionPlan {
  deliveryId: string
  generation: number
  owner: DelegatedTaskOwner
  parentRunId: string
  target: DelegatedTaskTarget
  taskIds: string[]
  tasks: { taskId: string; title: string; status: DelegatedTaskStatus }[]
  text: string
}

export interface DelegatedWakePayload extends DelegatedCompletionPlan {
  type: 'delegated_task_wake'
  libraryId: string
  parentSessionId: string
}

export interface DelegatedTaskSnapshot {
  version: 1
  tasks: DelegatedTaskRecord[]
}

const STATUSES: readonly DelegatedTaskStatus[] = ['running', 'completed', 'failed', 'cancelled', 'interrupted']
const DELIVERY_STATES: readonly DelegatedDeliveryState[] = [
  'pending',
  'claimed',
  'delivered',
  'acknowledged',
  'disposed',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null
}

function safeOwnerId(value: unknown): string {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text === '' || text.length > OWNER_ID_MAX) return ''
  if (/[\u0000-\u001f\u007f]/.test(text)) return ''
  return text
}

function safeTaskId(value: unknown): string {
  return typeof value === 'string' && SAFE_TASK_ID.test(value) ? value : ''
}

function safeString(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text === '' || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) return ''
  return text
}

function safeDeliveryId(value: unknown): string {
  return safeString(value, DELIVERY_ID_MAX)
}

function sanitizeText(value: unknown, max: number): string {
  if (typeof value !== 'string' || value === '') return ''
  const clean = value
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
  return clean.length > max ? clean.slice(0, max) + '…' : clean
}

function sanitizeTitle(value: unknown): string {
  if (typeof value !== 'string') return ''
  const oneLine = value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return oneLine.length > DELEGATED_TASK_TITLE_MAX_CHARS
    ? oneLine.slice(0, DELEGATED_TASK_TITLE_MAX_CHARS - 1) + '…'
    : oneLine
}

function cloneTarget(target: DelegatedTaskTarget): DelegatedTaskTarget {
  return { ...target }
}

export function normalizeDelegatedTaskTarget(raw: unknown): DelegatedTaskTarget | null {
  if (!isRecord(raw)) return null
  const configId = safeString(raw.configId, 256)
  const baseUrl = typeof raw.baseUrl === 'string' && raw.baseUrl.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(raw.baseUrl)
    ? raw.baseUrl
    : ''
  const model = safeString(raw.model, 512)
  if (configId === '' || model === '' || baseUrl === '') return null
  let agent: string | undefined
  if (raw.agent !== undefined) {
    const value = safeString(raw.agent, 64)
    if (value === '') return null
    agent = value
  }
  let command: string | undefined
  if (raw.command !== undefined) {
    const value = safeString(raw.command, 1024)
    if (value === '') return null
    command = value
  }
  let acpInstanceId: string | undefined
  if (raw.acpInstanceId !== undefined) {
    const value = safeString(raw.acpInstanceId, 200)
    if (value === '') return null
    acpInstanceId = value
  }
  let reasoning: string | undefined
  if (raw.reasoning !== undefined) {
    const value = safeString(raw.reasoning, 512)
    if (value === '') return null
    reasoning = value
  }
  let mode: string | undefined
  if (raw.mode !== undefined) {
    const value = safeString(raw.mode, 128)
    if (value === '') return null
    mode = value
  }
  if (raw.scope !== 'read' && raw.scope !== 'write') return null
  if (typeof raw.proposal !== 'boolean') return null
  return {
    configId,
    baseUrl,
    model,
    ...(agent !== undefined ? { agent } : {}),
    ...(command !== undefined ? { command } : {}),
    ...(acpInstanceId !== undefined ? { acpInstanceId } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(mode !== undefined ? { mode } : {}),
    scope: raw.scope,
    proposal: raw.proposal,
  }
}

export function isTerminalDelegatedStatus(status: DelegatedTaskStatus): boolean {
  return status !== 'running'
}

export function activeDelegatedTaskCount(tasks: readonly DelegatedTaskRecord[]): number {
  let count = 0
  for (const task of tasks) if (task.status === 'running') count += 1
  return count
}

export function canDelegateTask(
  tasks: readonly DelegatedTaskRecord[],
  maxActive = DELEGATED_TASK_ACTIVE_MAX,
): boolean {
  return activeDelegatedTaskCount(tasks) < maxActive
}

export type DelegationBlockReason = 'nested' | 'unsupported-route' | 'delegation-off' | 'read-only'

export type DelegationAvailability =
  | { available: true }
  | { available: false; reason: DelegationBlockReason }

export interface DelegationAvailabilityInput {
  enabled: boolean
  permissionMode: AssistantPermissionMode
  agentBacked: boolean
  nested: boolean
}

/** 委派可用性与执行门禁共用一份判据；历史子对话续聊不经过此闸。 */
export function delegationAvailability(input: DelegationAvailabilityInput): DelegationAvailability {
  if (input.nested) return { available: false, reason: 'nested' }
  if (!input.agentBacked) return { available: false, reason: 'unsupported-route' }
  if (!input.enabled) return { available: false, reason: 'delegation-off' }
  if (input.permissionMode === 'read') return { available: false, reason: 'read-only' }
  return { available: true }
}

/** No nested delegation: only a direct caller with an explicit write-capable, non-proposal parent may get write. */
export function childDelegationMcpScope(
  parent: Pick<DelegatedTaskTarget, 'scope' | 'proposal'>,
): 'read' | 'write' {
  return parent.scope === 'write' && !parent.proposal ? 'write' : 'read'
}

export function validateDelegatedTaskInput(
  raw: unknown,
): { ok: true; value: DelegatedTaskInput } | { ok: false; error: { code: string; message: string } } {
  if (!isRecord(raw)) return { ok: false, error: { code: 'bad-args', message: 'arguments must be an object' } }
  if (typeof raw.task !== 'string' || raw.task.trim() === '') {
    return { ok: false, error: { code: 'bad-args', message: 'task must be a non-empty string' } }
  }
  const task = raw.task.trim()
  if (task.length > DELEGATED_TASK_TASK_MAX_CHARS) {
    return { ok: false, error: { code: 'bad-args', message: 'task is too long' } }
  }
  if (raw.title !== undefined && typeof raw.title !== 'string') {
    return { ok: false, error: { code: 'bad-args', message: 'title must be a string' } }
  }
  const firstLine = task.split('\n').find(line => line.trim() !== '')?.trim() ?? ''
  const title = sanitizeTitle(typeof raw.title === 'string' && raw.title.trim() !== '' ? raw.title : firstLine)
  return { ok: true, value: { task, title } }
}

export function validateDelegatedTaskId(raw: unknown): string | null {
  if (!isRecord(raw)) return null
  const id = safeTaskId(raw.taskId)
  return id === '' ? null : id
}

export function delegateOwnerMatches(task: DelegatedTaskRecord, caller: DelegatedTaskOwnerCaller): boolean {
  if (caller.sessionId !== task.owner.sessionId) return false
  if (caller.libraryId !== task.owner.libraryId) return false
  if (
    task.owner.senderId !== undefined &&
    caller.senderId !== undefined &&
    task.owner.senderId !== caller.senderId
  ) return false
  return true
}

function deliveryIdHash(key: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < key.length; i += 1) {
    const c = key.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

export function delegationDeliveryId(
  owner: Pick<DelegatedTaskOwner, 'sessionId' | 'libraryId'>,
  parentRunId: string,
  generation: number,
): string {
  return `delegation-${deliveryIdHash(`${owner.libraryId}\0${owner.sessionId}\0${parentRunId}`)}-${generation}`
}

export function createDelegatedTask(
  input: DelegatedTaskInput,
  caller: DelegatedTaskCreateCaller,
  id: string,
  now: number,
): DelegatedTaskRecord {
  const sessionId = safeOwnerId(caller.sessionId)
  const libraryId = safeOwnerId(caller.libraryId)
  const target = normalizeDelegatedTaskTarget(caller.target)
  if (sessionId === '' || libraryId === '' || safeTaskId(id) === '' || target === null) {
    throw new Error('invalid delegated task identity')
  }
  const at = Math.max(0, Math.floor(now))
  return {
    id,
    childSessionId: `child-${id}`,
    title: sanitizeTitle(input.title),
    task: sanitizeText(input.task, DELEGATED_TASK_TASK_MAX_CHARS),
    owner: {
      sessionId,
      libraryId,
      ...(typeof caller.senderId === 'number' && Number.isFinite(caller.senderId) && caller.senderId > 0
        ? { senderId: Math.floor(caller.senderId) }
        : {}),
    },
    parentRunId: safeOwnerId(caller.runId) || 'run',
    target: cloneTarget(target),
    status: 'running',
    result: null,
    error: null,
    createdAt: at,
    startedAt: at,
    completedAt: null,
    updatedAt: at,
    completionDelivery: { state: 'pending', generation: 0 },
  }
}

export function finalizeDelegatedTask(
  tasks: readonly DelegatedTaskRecord[],
  id: string,
  outcome: DelegatedTaskOutcome,
  now: number,
  meta?: { nativeSession?: AssistantNativeSessionBinding; usage?: AiUsageTokens },
): { tasks: DelegatedTaskRecord[]; task: DelegatedTaskRecord | null; changed: boolean } {
  const index = tasks.findIndex(task => task.id === id)
  if (index < 0) return { tasks: tasks as DelegatedTaskRecord[], task: null, changed: false }
  const current = tasks[index]!
  if (isTerminalDelegatedStatus(current.status)) {
    return { tasks: tasks as DelegatedTaskRecord[], task: current, changed: false }
  }
  const at = Math.max(0, Math.floor(now))
  const terminal = outcome.status
  const result = terminal === 'completed' ? sanitizeText(outcome.result, DELEGATED_TASK_RESULT_MAX_CHARS) : null
  const error = terminal === 'failed'
    ? sanitizeText(outcome.error, DELEGATED_TASK_ERROR_MAX_CHARS).trim() || 'delegated task failed'
    : terminal === 'interrupted'
      ? sanitizeText(outcome.error ?? 'interrupted', DELEGATED_TASK_ERROR_MAX_CHARS).trim() || 'interrupted'
      : null
  const delivery: DelegatedTaskDelivery = terminal === 'cancelled'
    ? { state: 'disposed', generation: current.completionDelivery.generation, disposedAt: at, disposeReason: 'cancelled' }
    : { state: 'pending', generation: current.completionDelivery.generation }
  const nativeRaw = meta?.nativeSession ? normalizeNativeSessionBinding(meta.nativeSession) : null
  const nativeSession = nativeRaw && nativeRaw.libraryId === current.owner.libraryId ? nativeRaw : current.nativeSession
  const usage = normalizeAiUsage(meta?.usage) ?? current.usage
  const next: DelegatedTaskRecord = {
    ...current,
    status: terminal,
    result,
    error,
    completedAt: at,
    updatedAt: at,
    completionDelivery: delivery,
    ...(nativeSession ? { nativeSession } : {}),
    ...(usage ? { usage } : {}),
  }
  const out = [...tasks]
  out[index] = next
  return { tasks: out, task: next, changed: true }
}

export function cancelDelegatedTask(
  tasks: readonly DelegatedTaskRecord[],
  id: string,
  now: number,
): { tasks: DelegatedTaskRecord[]; task: DelegatedTaskRecord | null; changed: boolean } {
  const index = tasks.findIndex(task => task.id === id)
  if (index < 0) return { tasks: tasks as DelegatedTaskRecord[], task: null, changed: false }
  const current = tasks[index]!
  if (isTerminalDelegatedStatus(current.status)) {
    return { tasks: tasks as DelegatedTaskRecord[], task: current, changed: false }
  }
  const at = Math.max(0, Math.floor(now))
  const next: DelegatedTaskRecord = {
    ...current,
    status: 'cancelled',
    result: null,
    error: null,
    completedAt: at,
    updatedAt: at,
    completionDelivery: {
      state: 'disposed',
      generation: current.completionDelivery.generation,
      ...(current.completionDelivery.deliveryId !== undefined ? { deliveryId: current.completionDelivery.deliveryId } : {}),
      disposedAt: at,
      disposeReason: 'cancelled',
    },
  }
  const out = [...tasks]
  out[index] = next
  return { tasks: out, task: next, changed: true }
}

export function delegatedTaskStatusView(
  task: DelegatedTaskRecord,
  waitTimedOut = false,
): DelegatedTaskStatusView {
  const provider = task.target.acpInstanceId ?? task.target.agent
  return {
    taskId: task.id,
    childSessionId: task.childSessionId,
    title: task.title,
    ...(task.task !== '' ? { task: task.task } : {}),
    ...(task.target.model !== '' ? { model: task.target.model } : {}),
    status: task.status,
    workState: isTerminalDelegatedStatus(task.status) ? 'result_available' : 'working',
    summary: task.result,
    error: task.error,
    createdAt: task.createdAt,
    startedAt: task.startedAt,
    completedAt: task.completedAt,
    hasPendingChildRuns: false,
    hasPendingQuestion: false,
    pendingApproval: null,
    waitTimedOut,
    ...(task.parentRunId !== '' ? { parentRunId: task.parentRunId } : {}),
    ...(provider ? { provider } : {}),
    scope: task.target.scope,
    proposal: task.target.proposal,
    ...(task.nativeSession ? { nativeSession: { ...task.nativeSession } } : {}),
    ...(task.usage ? { usage: { ...task.usage } } : {}),
  }
}

export function delegatedCompletionWakeText(taskIds: readonly string[]): string {
  const ids = [...new Set(taskIds.map(id => id.trim()).filter(id => id !== ''))]
  if (ids.length === 0) return ''
  if (ids.length === 1) {
    return `Delegated task ${ids[0]} reached a terminal state. Use task_status with taskId ${ids[0]} to read the result.`
  }
  return `Delegated tasks ${ids.join(', ')} reached terminal states. Use task_status with each taskId to read the results.`
}

/**
 * Group actionable terminal tasks by owner + parent run. Tasks that completed together
 * (or while a wake is still claimed and unaccepted) merge into one wake message.
 */
export function planDelegatedCompletionDeliveries(
  tasks: readonly DelegatedTaskRecord[],
): DelegatedCompletionPlan[] {
  const groups = new Map<string, DelegatedTaskRecord[]>()
  for (const task of tasks) {
    if (!isTerminalDelegatedStatus(task.status) || task.status === 'cancelled') continue
    const state = task.completionDelivery.state
    if (state !== 'pending' && state !== 'claimed') continue
    const key = `${task.owner.libraryId}\0${task.owner.sessionId}\0${task.parentRunId}`
    const list = groups.get(key)
    if (list) list.push(task)
    else groups.set(key, [task])
  }
  const out: DelegatedCompletionPlan[] = []
  for (const group of groups.values()) {
    if (!group.some(task => task.completionDelivery.state === 'pending')) continue
    const first = group[0]!
    const existing = group.find(task => task.completionDelivery.deliveryId !== undefined)
    const ordered = [...group].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    const existingId = existing?.completionDelivery.deliveryId
    const existingBlocked = existingId !== undefined && tasks.some(task =>
      task.completionDelivery.deliveryId === existingId
      && (
        task.completionDelivery.state === 'delivered'
        || task.completionDelivery.state === 'acknowledged'
        || task.completionDelivery.state === 'disposed'
      ))
    let generation: number
    let deliveryId: string
    if (existingId !== undefined && !existingBlocked) {
      generation = existing!.completionDelivery.generation
      deliveryId = existingId
    } else {
      let maxGeneration = 0
      for (const task of tasks) {
        if (task.owner.libraryId !== first.owner.libraryId) continue
        if (task.owner.sessionId !== first.owner.sessionId) continue
        if (task.parentRunId !== first.parentRunId) continue
        maxGeneration = Math.max(maxGeneration, task.completionDelivery.generation)
      }
      generation = maxGeneration + 1
      deliveryId = delegationDeliveryId(first.owner, first.parentRunId, generation)
    }
    const taskIds = ordered.map(task => task.id)
    out.push({
      deliveryId,
      generation,
      owner: { ...first.owner },
      parentRunId: first.parentRunId,
      target: cloneTarget(first.target),
      taskIds,
      tasks: ordered.map(task => ({ taskId: task.id, title: task.title, status: task.status })),
      text: delegatedCompletionWakeText(taskIds),
    })
  }
  return out
}

/** Plan used to consider both pending and claimed groups; keep singular alias for existing callers. */
export function planDelegatedCompletionDelivery(
  tasks: readonly DelegatedTaskRecord[],
): DelegatedCompletionPlan[] {
  return planDelegatedCompletionDeliveries(tasks)
}

/** Mark all tasks covered by a plan's wake as claimed (merged sibling tasks join the same delivery). */
export function claimDelegatedDelivery(
  tasks: readonly DelegatedTaskRecord[],
  plan: DelegatedCompletionPlan,
  now: number,
): { tasks: DelegatedTaskRecord[]; changed: boolean } {
  const at = Math.max(0, Math.floor(now))
  const ids = new Set(plan.taskIds)
  let changed = false
  const out = tasks.map(task => {
    if (!ids.has(task.id)) return task
    if (task.owner.sessionId !== plan.owner.sessionId || task.owner.libraryId !== plan.owner.libraryId) return task
    if (task.parentRunId !== plan.parentRunId) return task
    const current = task.completionDelivery
    if (current.state !== 'pending' && current.state !== 'claimed') return task
    if (
      current.state === 'claimed' &&
      current.deliveryId === plan.deliveryId &&
      current.generation === plan.generation
    ) return task
    changed = true
    return {
      ...task,
      updatedAt: Math.max(task.updatedAt, at),
      completionDelivery: {
        ...current,
        state: 'claimed' as const,
        generation: plan.generation,
        deliveryId: plan.deliveryId,
        claimedAt: at,
      },
    }
  })
  return { tasks: changed ? out : (tasks as DelegatedTaskRecord[]), changed }
}

export function acceptDelegatedDelivery(
  tasks: readonly DelegatedTaskRecord[],
  deliveryId: string,
  now: number,
  acceptedTaskIds?: readonly string[],
): { tasks: DelegatedTaskRecord[]; changed: boolean; matched: number } {
  const at = Math.max(0, Math.floor(now))
  const acceptedSet = acceptedTaskIds === undefined ? null : new Set(acceptedTaskIds)
  if (acceptedSet !== null && acceptedSet.size === 0) {
    return { tasks: tasks as DelegatedTaskRecord[], changed: false, matched: 0 }
  }
  let matched = 0
  for (const task of tasks) {
    if (task.completionDelivery.deliveryId !== deliveryId) continue
    if (task.completionDelivery.state !== 'claimed' && task.completionDelivery.state !== 'delivered') continue
    if (acceptedSet !== null && !acceptedSet.has(task.id)) continue
    matched += 1
  }
  if (matched === 0) {
    return { tasks: tasks as DelegatedTaskRecord[], changed: false, matched: 0 }
  }
  let changed = false
  const out = tasks.map(task => {
    if (task.completionDelivery.deliveryId !== deliveryId) return task
    const state = task.completionDelivery.state
    if (acceptedSet !== null && !acceptedSet.has(task.id)) {
      if (state !== 'claimed' && state !== 'pending') return task
      // Sibling finished after the wake snapshot was dispatched; release it for a new generation.
      changed = true
      const { deliveryId: _deliveryId, claimedAt: _claimedAt, deliveredAt: _deliveredAt, ...rest } = task.completionDelivery
      return {
        ...task,
        updatedAt: Math.max(task.updatedAt, at),
        completionDelivery: { ...rest, state: 'pending' as const },
      }
    }
    if (state !== 'claimed' && state !== 'delivered') return task
    if (state === 'delivered') return task
    changed = true
    return {
      ...task,
      updatedAt: Math.max(task.updatedAt, at),
      completionDelivery: {
        ...task.completionDelivery,
        state: 'delivered' as const,
        deliveredAt: at,
      },
    }
  })
  return { tasks: changed ? out : (tasks as DelegatedTaskRecord[]), changed, matched }
}

export function rejectDelegatedDelivery(
  tasks: readonly DelegatedTaskRecord[],
  deliveryId: string,
  reason: string,
  mode: 'retry' | 'dispose',
  now: number,
): { tasks: DelegatedTaskRecord[]; changed: boolean } {
  const at = Math.max(0, Math.floor(now))
  const cleanReason = sanitizeText(reason, 120).trim() || (mode === 'retry' ? 'retry' : 'rejected')
  let changed = false
  const out = tasks.map(task => {
    if (task.completionDelivery.deliveryId !== deliveryId) return task
    const state = task.completionDelivery.state
    if (state !== 'claimed' && state !== 'pending') return task
    changed = true
    if (mode === 'retry') {
      const { claimedAt: _claimedAt, deliveredAt: _deliveredAt, ...rest } = task.completionDelivery
      return {
        ...task,
        updatedAt: Math.max(task.updatedAt, at),
        completionDelivery: { ...rest, state: 'pending' as const },
      }
    }
    return {
      ...task,
      updatedAt: Math.max(task.updatedAt, at),
      completionDelivery: {
        ...task.completionDelivery,
        state: 'disposed' as const,
        disposedAt: at,
        disposeReason: cleanReason,
      },
    }
  })
  return { tasks: changed ? out : (tasks as DelegatedTaskRecord[]), changed }
}

/** Turn off auto-continuation for one owner/library: dispose all not-yet-delivered wakes. */
export function disposeDelegatedDeliveries(
  tasks: readonly DelegatedTaskRecord[],
  filter: { libraryId?: string; sessionId?: string },
  reason: string,
  now: number,
): { tasks: DelegatedTaskRecord[]; changed: boolean } {
  const at = Math.max(0, Math.floor(now))
  const cleanReason = sanitizeText(reason, 120).trim() || 'disposed'
  let changed = false
  const out = tasks.map(task => {
    if (filter.libraryId !== undefined && task.owner.libraryId !== filter.libraryId) return task
    if (filter.sessionId !== undefined && task.owner.sessionId !== filter.sessionId) return task
    if (!isTerminalDelegatedStatus(task.status)) return task
    const state = task.completionDelivery.state
    if (state !== 'pending' && state !== 'claimed') return task
    changed = true
    return {
      ...task,
      updatedAt: Math.max(task.updatedAt, at),
      completionDelivery: {
        ...task.completionDelivery,
        state: 'disposed' as const,
        disposedAt: at,
        disposeReason: cleanReason,
      },
    }
  })
  return { tasks: changed ? out : (tasks as DelegatedTaskRecord[]), changed }
}

/** Reading a terminal task marks its completion delivery acknowledged (read == delivered). */
export function acknowledgeDelegatedTask(
  tasks: readonly DelegatedTaskRecord[],
  id: string,
  now: number,
): { tasks: DelegatedTaskRecord[]; changed: boolean } {
  const index = tasks.findIndex(task => task.id === id)
  if (index < 0) return { tasks: tasks as DelegatedTaskRecord[], changed: false }
  const current = tasks[index]!
  if (!isTerminalDelegatedStatus(current.status)) {
    return { tasks: tasks as DelegatedTaskRecord[], changed: false }
  }
  const state = current.completionDelivery.state
  if (state === 'acknowledged' || state === 'disposed') {
    return { tasks: tasks as DelegatedTaskRecord[], changed: false }
  }
  const next: DelegatedTaskRecord = {
    ...current,
    updatedAt: Math.max(current.updatedAt, Math.floor(now)),
    completionDelivery: {
      ...current.completionDelivery,
      state: 'acknowledged',
      acknowledgedAt: Math.max(0, Math.floor(now)),
    },
  }
  const out = [...tasks]
  out[index] = next
  return { tasks: out, changed: true }
}

/**
 * Startup recovery:
 * - running tasks become interrupted (one pending completion);
 * - claimed wakes that were never accepted by the renderer go back to pending with the
 *   same delivery identity (re-offered once, not blindly duplicated);
 * - delivered/acknowledged tasks are not resent;
 * - runtime window bindings are cleared so the owning library/session can rebind safely.
 */
export function recoverDelegatedTasks(
  tasks: readonly DelegatedTaskRecord[],
  now: number,
): { tasks: DelegatedTaskRecord[]; changed: boolean } {
  const at = Math.max(0, Math.floor(now))
  let changed = false
  const out = tasks.map(task => {
    const { senderId: _senderId, ...owner } = task.owner
    const hadSender = task.owner.senderId !== undefined
    if (task.status === 'running') {
      changed = true
      return {
        ...task,
        owner,
        status: 'interrupted' as const,
        result: null,
        error: 'interrupted',
        completedAt: at,
        updatedAt: at,
        completionDelivery: {
          state: 'pending' as const,
          generation: task.completionDelivery.generation,
          ...(task.completionDelivery.deliveryId !== undefined
            ? { deliveryId: task.completionDelivery.deliveryId }
            : {}),
        },
      }
    }
    if (task.completionDelivery.state === 'claimed') {
      changed = true
      const { claimedAt: _claimedAt, deliveredAt: _deliveredAt, ...rest } = task.completionDelivery
      return {
        ...task,
        owner,
        updatedAt: at,
        completionDelivery: { ...rest, state: 'pending' as const },
      }
    }
    if (!hadSender) return task
    changed = true
    return { ...task, owner }
  })
  return { tasks: out, changed }
}

export function normalizeDelegatedTask(raw: unknown): DelegatedTaskRecord | null {
  if (!isRecord(raw)) return null
  const id = safeTaskId(raw.id)
  if (id === '') return null
  const ownerRaw = isRecord(raw.owner) ? raw.owner : null
  const sessionId = safeOwnerId(ownerRaw?.sessionId)
  const libraryId = safeOwnerId(ownerRaw?.libraryId)
  if (sessionId === '' || libraryId === '') return null
  const target = normalizeDelegatedTaskTarget(raw.target)
  if (target === null) return null
  const status = typeof raw.status === 'string' && (STATUSES as readonly string[]).includes(raw.status)
    ? (raw.status as DelegatedTaskStatus)
    : null
  if (status === null) return null
  const createdAt = finiteTime(raw.createdAt)
  if (createdAt === null) return null
  const updatedAt = finiteTime(raw.updatedAt) ?? createdAt
  const startedAt = raw.startedAt === null || raw.startedAt === undefined ? null : finiteTime(raw.startedAt)
  const completedAt = raw.completedAt === null || raw.completedAt === undefined ? null : finiteTime(raw.completedAt)
  const deliveryRaw = isRecord(raw.completionDelivery) ? raw.completionDelivery : null
  const deliveryState = typeof deliveryRaw?.state === 'string'
    && (DELIVERY_STATES as readonly string[]).includes(deliveryRaw.state)
    ? (deliveryRaw.state as DelegatedDeliveryState)
    : 'pending'
  const generationRaw = deliveryRaw?.generation
  const generation = typeof generationRaw === 'number' && Number.isFinite(generationRaw) && generationRaw >= 0
    ? Math.floor(generationRaw)
    : 0
  const deliveryId = deliveryRaw?.deliveryId === undefined ? undefined : safeDeliveryId(deliveryRaw.deliveryId) || undefined
  const senderIdRaw = ownerRaw?.senderId
  const senderId = typeof senderIdRaw === 'number' && Number.isFinite(senderIdRaw) && senderIdRaw > 0
    ? Math.floor(senderIdRaw)
    : undefined
  const notifiedAt = deliveryRaw?.claimedAt === undefined ? undefined : finiteTime(deliveryRaw.claimedAt) ?? undefined
  const deliveredAt = deliveryRaw?.deliveredAt === undefined ? undefined : finiteTime(deliveryRaw.deliveredAt) ?? undefined
  const acknowledgedAt = deliveryRaw?.acknowledgedAt === undefined
    ? undefined
    : finiteTime(deliveryRaw.acknowledgedAt) ?? undefined
  const disposedAt = deliveryRaw?.disposedAt === undefined ? undefined : finiteTime(deliveryRaw.disposedAt) ?? undefined
  const disposeReason = deliveryRaw?.disposeReason === undefined
    ? undefined
    : sanitizeText(deliveryRaw.disposeReason, 120).trim() || undefined
  const childSessionIdRaw = typeof raw.childSessionId === 'string' && SAFE_TASK_ID.test(raw.childSessionId)
    ? raw.childSessionId
    : `child-${id}`
  const result = raw.result === null || raw.result === undefined
    ? null
    : sanitizeText(raw.result, DELEGATED_TASK_RESULT_MAX_CHARS)
  const error = raw.error === null || raw.error === undefined
    ? null
    : sanitizeText(raw.error, DELEGATED_TASK_ERROR_MAX_CHARS).trim() || null
  const nativeRaw = normalizeNativeSessionBinding(raw.nativeSession)
  const nativeSession = nativeRaw && nativeRaw.libraryId === libraryId ? nativeRaw : undefined
  const usage = normalizeAiUsage(raw.usage)
  return {
    id,
    childSessionId: childSessionIdRaw,
    title: sanitizeTitle(raw.title),
    task: sanitizeText(raw.task, DELEGATED_TASK_TASK_MAX_CHARS),
    owner: {
      sessionId,
      libraryId,
      ...(senderId !== undefined ? { senderId } : {}),
    },
    parentRunId: safeOwnerId(raw.parentRunId) || 'run',
    target,
    status,
    result,
    error,
    createdAt,
    startedAt,
    completedAt,
    updatedAt,
    completionDelivery: {
      state: deliveryState,
      generation,
      ...(deliveryId !== undefined ? { deliveryId } : {}),
      ...(notifiedAt !== undefined ? { claimedAt: notifiedAt } : {}),
      ...(deliveredAt !== undefined ? { deliveredAt } : {}),
      ...(acknowledgedAt !== undefined ? { acknowledgedAt } : {}),
      ...(disposedAt !== undefined ? { disposedAt } : {}),
      ...(disposeReason !== undefined ? { disposeReason } : {}),
    },
    ...(nativeSession ? { nativeSession } : {}),
    ...(usage ? { usage } : {}),
  }
}

export function normalizeDelegatedTasksSnapshot(raw: unknown): DelegatedTaskRecord[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && raw.version === 1 && Array.isArray(raw.tasks)
      ? raw.tasks
      : []
  const byId = new Map<string, DelegatedTaskRecord>()
  for (const item of list) {
    const task = normalizeDelegatedTask(item)
    if (!task) continue
    byId.set(task.id, task)
  }
  const out = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  return out.length > DELEGATED_TASK_SNAPSHOT_MAX ? out.slice(out.length - DELEGATED_TASK_SNAPSHOT_MAX) : out
}

export function serializeDelegatedTasksSnapshot(tasks: readonly DelegatedTaskRecord[]): DelegatedTaskSnapshot {
  return {
    version: 1,
    tasks: tasks.slice(-DELEGATED_TASK_SNAPSHOT_MAX),
  }
}

/** Provider-native subagent status for showing an app-owned task in existing UI surfaces. */
export function delegatedTaskSubagentStatus(status: DelegatedTaskStatus): AiSubagentStatus {
  switch (status) {
    case 'running': return 'running'
    case 'completed': return 'completed'
    case 'cancelled': return 'cancelled'
    case 'failed':
    case 'interrupted':
      return 'failed'
  }
}
