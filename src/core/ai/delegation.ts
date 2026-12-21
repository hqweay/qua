/**
 * App-owned delegated tasks (pure state machine, zero DOM/IO).
 *
 * A delegated task is an independent child run owned by one assistant session in one
 * library. Terminal results are persisted once; completion delivery is planned from
 * persisted state so notifications are deduplicated and can be recovered after restart.
 */
import type { AiSubagentStatus } from './subagents.ts'

export const DELEGATED_TASK_ACTIVE_MAX = 5
export const DELEGATED_TASK_SNAPSHOT_MAX = 100
export const DELEGATED_TASK_TASK_MAX_CHARS = 20_000
export const DELEGATED_TASK_TITLE_MAX_CHARS = 120
export const DELEGATED_TASK_RESULT_MAX_CHARS = 50_000
export const DELEGATED_TASK_ERROR_MAX_CHARS = 1_000

const OWNER_ID_MAX = 200
const SAFE_TASK_ID = /^[A-Za-z0-9._:-]{1,120}$/

export type DelegatedTaskStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
export type DelegatedTaskWorkState = 'working' | 'result_available'
export type DelegatedDeliveryState = 'pending' | 'notified' | 'acknowledged' | 'disposed'

export interface DelegatedTaskOwner {
  sessionId: string
  libraryId: string
  /** Runtime window binding only; cleared on recovery so the same session can rebind. */
  senderId?: number
}

export interface DelegatedTaskDelivery {
  state: DelegatedDeliveryState
  generation: number
  notifiedAt?: number
  acknowledgedAt?: number
}

export interface DelegatedTaskRecord {
  id: string
  childSessionId: string
  title: string
  task: string
  owner: DelegatedTaskOwner
  status: DelegatedTaskStatus
  result: string | null
  error: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  updatedAt: number
  completionDelivery: DelegatedTaskDelivery
}

export interface DelegatedTaskOwnerCaller {
  sessionId: string
  libraryId: string
  senderId?: number
}

export interface DelegatedTaskTarget {
  configId: string
  baseUrl: string
  model: string
  agent?: string
  command?: string
  acpInstanceId?: string
  reasoning?: string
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
}

export interface DelegatedCompletionPlan {
  taskId: string
  owner: DelegatedTaskOwner
  generation: number
  status: DelegatedTaskStatus
  text: string
}

export interface DelegatedTaskSnapshot {
  version: 1
  tasks: DelegatedTaskRecord[]
}

const STATUSES: readonly DelegatedTaskStatus[] = ['running', 'completed', 'failed', 'cancelled', 'interrupted']
const DELIVERY_STATES: readonly DelegatedDeliveryState[] = ['pending', 'notified', 'acknowledged', 'disposed']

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

export function createDelegatedTask(
  input: DelegatedTaskInput,
  owner: DelegatedTaskOwnerCaller,
  id: string,
  now: number,
): DelegatedTaskRecord {
  const sessionId = safeOwnerId(owner.sessionId)
  const libraryId = safeOwnerId(owner.libraryId)
  if (sessionId === '' || libraryId === '' || safeTaskId(id) === '') {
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
      ...(typeof owner.senderId === 'number' && Number.isFinite(owner.senderId) && owner.senderId > 0
        ? { senderId: Math.floor(owner.senderId) }
        : {}),
    },
    status: 'running',
    result: null,
    error: null,
    createdAt: at,
    startedAt: at,
    completedAt: null,
    updatedAt: at,
    completionDelivery: { state: 'pending', generation: 1 },
  }
}

export function finalizeDelegatedTask(
  tasks: readonly DelegatedTaskRecord[],
  id: string,
  outcome: DelegatedTaskOutcome,
  now: number,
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
    ? { state: 'disposed', generation: current.completionDelivery.generation }
    : { state: 'pending', generation: current.completionDelivery.generation }
  const next: DelegatedTaskRecord = {
    ...current,
    status: terminal,
    result,
    error,
    completedAt: at,
    updatedAt: at,
    completionDelivery: delivery,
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
    completionDelivery: { state: 'disposed', generation: current.completionDelivery.generation },
  }
  const out = [...tasks]
  out[index] = next
  return { tasks: out, task: next, changed: true }
}

export function delegatedTaskStatusView(
  task: DelegatedTaskRecord,
  waitTimedOut = false,
): DelegatedTaskStatusView {
  return {
    taskId: task.id,
    childSessionId: task.childSessionId,
    title: task.title,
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

/** Terminal, non-cancelled tasks whose completion has never been emitted. */
export function planDelegatedCompletionDelivery(
  tasks: readonly DelegatedTaskRecord[],
): DelegatedCompletionPlan[] {
  const out: DelegatedCompletionPlan[] = []
  for (const task of tasks) {
    if (!isTerminalDelegatedStatus(task.status)) continue
    if (task.status === 'cancelled') continue
    if (task.completionDelivery.state !== 'pending') continue
    out.push({
      taskId: task.id,
      owner: { ...task.owner },
      generation: task.completionDelivery.generation,
      status: task.status,
      text: delegatedCompletionWakeText([task.id]),
    })
  }
  return out
}

export function markDelegatedTaskNotified(
  tasks: readonly DelegatedTaskRecord[],
  id: string,
  now: number,
): { tasks: DelegatedTaskRecord[]; changed: boolean } {
  const index = tasks.findIndex(task => task.id === id)
  if (index < 0) return { tasks: tasks as DelegatedTaskRecord[], changed: false }
  const current = tasks[index]!
  if (current.completionDelivery.state !== 'pending') {
    return { tasks: tasks as DelegatedTaskRecord[], changed: false }
  }
  const next: DelegatedTaskRecord = {
    ...current,
    updatedAt: Math.max(current.updatedAt, Math.floor(now)),
    completionDelivery: {
      ...current.completionDelivery,
      state: 'notified',
      notifiedAt: Math.max(0, Math.floor(now)),
    },
  }
  const out = [...tasks]
  out[index] = next
  return { tasks: out, changed: true }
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
 * Startup recovery: a process that died mid-run cannot finish that run, so running tasks
 * become interrupted (with one pending completion), and runtime window bindings are cleared
 * so the owning session can rebind on its next request.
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
        completionDelivery: { state: 'pending' as const, generation: task.completionDelivery.generation },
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
  const generation = typeof generationRaw === 'number' && Number.isFinite(generationRaw) && generationRaw >= 1
    ? Math.floor(generationRaw)
    : 1
  const senderIdRaw = ownerRaw?.senderId
  const senderId = typeof senderIdRaw === 'number' && Number.isFinite(senderIdRaw) && senderIdRaw > 0
    ? Math.floor(senderIdRaw)
    : undefined
  const notifiedAt = deliveryRaw?.notifiedAt === undefined ? undefined : finiteTime(deliveryRaw.notifiedAt) ?? undefined
  const acknowledgedAt = deliveryRaw?.acknowledgedAt === undefined
    ? undefined
    : finiteTime(deliveryRaw.acknowledgedAt) ?? undefined
  const childSessionIdRaw = typeof raw.childSessionId === 'string' && SAFE_TASK_ID.test(raw.childSessionId)
    ? raw.childSessionId
    : `child-${id}`
  const result = raw.result === null || raw.result === undefined
    ? null
    : sanitizeText(raw.result, DELEGATED_TASK_RESULT_MAX_CHARS)
  const error = raw.error === null || raw.error === undefined
    ? null
    : sanitizeText(raw.error, DELEGATED_TASK_ERROR_MAX_CHARS).trim() || null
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
      ...(notifiedAt !== undefined ? { notifiedAt } : {}),
      ...(acknowledgedAt !== undefined ? { acknowledgedAt } : {}),
    },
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
