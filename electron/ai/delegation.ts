/**
 * App-owned delegated task service (Electron main process).
 *
 * Pure state transitions, grouping and delivery planning live in core/ai/delegation.ts;
 * this module owns persistence, child-run lifecycle, cancellation, parent wake offers
 * and receipt/read acknowledgements.
 *
 * Consent boundary:
 * - only an assistant run whose request explicitly set delegation=true carries a
 *   delegation caller; global MCP and child tokens never do;
 * - child runs get no parent history and no nested delegation;
 * - child MCP scope never exceeds the parent request's scope (approval mode -> read).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AiUsageTokens } from '../../src/core/ai/token-usage.ts'
import {
  DELEGATED_TASK_ACTIVE_MAX,
  acceptDelegatedDelivery,
  acknowledgeDelegatedTask,
  canDelegateTask,
  cancelDelegatedTask,
  claimDelegatedDelivery,
  createDelegatedTask,
  delegateOwnerMatches,
  delegatedTaskStatusView,
  disposeDelegatedDeliveries,
  finalizeDelegatedTask,
  normalizeDelegatedTasksSnapshot,
  planDelegatedCompletionDeliveries,
  recoverDelegatedTasks,
  rejectDelegatedDelivery,
  serializeDelegatedTasksSnapshot,
  validateDelegatedTaskId,
  validateDelegatedTaskInput,
  type DelegatedTaskOutcome,
  type DelegatedTaskOwnerCaller,
  type DelegatedTaskRecord,
  type DelegatedTaskTarget,
  type DelegatedWakePayload,
} from '../../src/core/ai/delegation.ts'
import type { AssistantNativeSessionBinding } from '../../src/core/ai/native-sessions.ts'
import type { AiUsageTokens } from '../../src/core/ai/output-speed.ts'

export type DelegationReply =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } }

export interface DelegatedTaskCaller extends DelegatedTaskOwnerCaller {
  /** Only true for an assistant run whose request explicitly allowed delegation. */
  delegation: boolean
  target?: DelegatedTaskTarget
  runId?: string
}

export interface DelegatedTaskRunContext {
  signal: AbortSignal
  target: DelegatedTaskTarget
}

export type DelegatedTaskRunResult =
  | { ok: true; text: string; nativeSession?: AssistantNativeSessionBinding; usage?: AiUsageTokens }
  | { ok: false; reason: string; nativeSession?: AssistantNativeSessionBinding; usage?: AiUsageTokens }

export interface DelegationServiceDeps {
  storePath: string
  runTask: (
    task: DelegatedTaskRecord,
    context: DelegatedTaskRunContext,
  ) => Promise<DelegatedTaskRunResult>
  onTaskUsage?: (
    task: DelegatedTaskRecord,
    target: DelegatedTaskTarget,
    usage: AiUsageTokens | undefined,
    completedAt: number,
  ) => void
  sendNotification?: (senderId: number, payload: DelegatedWakePayload) => boolean
  now?: () => number
  newId?: () => string
  onPersistError?: (error: unknown) => void
}

export interface DelegationService {
  delegateTask: (caller: DelegatedTaskCaller, rawArgs: unknown) => Promise<DelegationReply>
  taskStatus: (caller: DelegatedTaskCaller, rawArgs: unknown) => Promise<DelegationReply>
  taskCancel: (caller: DelegatedTaskCaller, rawArgs: unknown) => Promise<DelegationReply>
  deliverPending: (caller: DelegatedTaskOwnerCaller) => number
  acceptDelivery: (caller: DelegatedTaskOwnerCaller, rawArgs: unknown) => Promise<DelegationReply>
  rejectDelivery: (caller: DelegatedTaskOwnerCaller, rawArgs: unknown) => Promise<DelegationReply>
  listTasks: (caller: DelegatedTaskOwnerCaller) => Promise<DelegationReply>
  /** 渲染层停止自己会话的委派任务（owner 校验同 list；无需 MCP 令牌） */
  cancelTask: (caller: DelegatedTaskOwnerCaller, rawArgs: unknown) => Promise<DelegationReply>
  disableDeliveries: (libraryId: string, reason?: string) => number
  releaseSender: (senderId: number) => number
  recover: () => boolean
  tasks: () => readonly DelegatedTaskRecord[]
  shutdown: () => void
}

const FAIL_FORBIDDEN = (): DelegationReply => ({
  ok: false,
  error: { code: 'forbidden', message: 'delegation tools are only available to explicitly allowed assistant requests' },
})

const fail = (code: string, message: string): DelegationReply => ({ ok: false, error: { code, message } })

const RETRY_REASONS = new Set(['library-mismatch', 'not-ready'])

function errorMessageOf(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return typeof error === 'string' && error.trim() !== '' ? error : 'delegated task failed'
}

function safeDeliveryIdOf(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = (raw as Record<string, unknown>).deliveryId
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '' || text.length > 300 || /[\u0000-\u001f\u007f]/.test(text)) return null
  return text
}

function safeReasonOf(raw: unknown): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'rejected'
  const value = (raw as Record<string, unknown>).reason
  if (typeof value !== 'string') return 'rejected'
  const clean = value.trim().slice(0, 120)
  if (clean === '' || /[\u0000-\u001f\u007f]/.test(clean)) return 'rejected'
  return clean
}

function safeAcceptTaskIdsOf(raw: unknown): { ok: true; value: string[] | undefined } | { ok: false } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: true, value: undefined }
  const value = (raw as Record<string, unknown>).taskIds
  if (value === undefined) return { ok: true, value: undefined }
  if (!Array.isArray(value) || value.length === 0) return { ok: false }
  const ids: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const id = validateDelegatedTaskId({ taskId: item })
    if (id === null) return { ok: false }
    if (!seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  return { ok: true, value: ids }
}

export function createDelegationService(deps: DelegationServiceDeps): DelegationService {
  const now = deps.now ?? (() => Date.now())
  const newId = deps.newId ?? (() => `dt-${randomUUID()}`)
  let records: DelegatedTaskRecord[] = load()
  const controllers = new Map<string, AbortController>()
  const targets = new Map<string, DelegatedTaskTarget>()
  let shuttingDown = false

  function load(): DelegatedTaskRecord[] {
    try {
      if (!existsSync(deps.storePath)) return []
      const raw: unknown = JSON.parse(readFileSync(deps.storePath, 'utf8'))
      return normalizeDelegatedTasksSnapshot(raw)
    } catch {
      return []
    }
  }

  function save(): void {
    try {
      mkdirSync(dirname(deps.storePath), { recursive: true })
      const temp = `${deps.storePath}.${process.pid}.tmp`
      writeFileSync(temp, JSON.stringify(serializeDelegatedTasksSnapshot(records)), 'utf8')
      renameSync(temp, deps.storePath)
    } catch (error) {
      deps.onPersistError?.(error)
    }
  }

  function replace(next: readonly DelegatedTaskRecord[]): void {
    records = [...next]
  }

  function validSender(caller: DelegatedTaskOwnerCaller): number | null {
    const senderId = caller.senderId
    if (typeof senderId !== 'number' || !Number.isFinite(senderId) || senderId <= 0) return null
    return Math.floor(senderId)
  }

  /** Bind only unbound tasks of the exact owning session/library; never steal a live sender's task. */
  function bindSender(caller: DelegatedTaskOwnerCaller): boolean {
    const senderId = validSender(caller)
    if (senderId === null) return false
    let changed = false
    replace(records.map(task => {
      if (task.owner.senderId !== undefined) return task
      if (task.owner.sessionId !== caller.sessionId || task.owner.libraryId !== caller.libraryId) return task
      changed = true
      return { ...task, owner: { ...task.owner, senderId } }
    }))
    return changed
  }

  function offerPlansFor(caller: DelegatedTaskOwnerCaller): number {
    const senderId = validSender(caller)
    if (senderId === null) return 0
    let delivered = 0
    for (const plan of planDelegatedCompletionDeliveries(records)) {
      if (plan.owner.sessionId !== caller.sessionId || plan.owner.libraryId !== caller.libraryId) continue
      if (plan.owner.senderId !== senderId) continue
      const payload: DelegatedWakePayload = {
        ...plan,
        type: 'delegated_task_wake',
        libraryId: plan.owner.libraryId,
        parentSessionId: plan.owner.sessionId,
      }
      let sent = false
      try {
        sent = deps.sendNotification?.(senderId, payload) === true
      } catch {
        sent = false
      }
      if (!sent) continue
      const claimed = claimDelegatedDelivery(records, plan, now())
      if (claimed.changed) replace(claimed.tasks)
      delivered += 1
    }
    if (delivered > 0) save()
    return delivered
  }

  function deliverPending(caller: DelegatedTaskOwnerCaller): number {
    if (bindSender(caller)) save()
    return offerPlansFor(caller)
  }

  async function delegateTask(caller: DelegatedTaskCaller, rawArgs: unknown): Promise<DelegationReply> {
    if (!caller.delegation || !caller.target) return FAIL_FORBIDDEN()
    const parsed = validateDelegatedTaskInput(rawArgs)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    if (bindSender(caller)) save()
    if (!canDelegateTask(records, DELEGATED_TASK_ACTIVE_MAX)) {
      return fail(
        'too_many_tasks',
        `at most ${DELEGATED_TASK_ACTIVE_MAX} delegated tasks may run at once`,
      )
    }
    const id = newId()
    let task: DelegatedTaskRecord
    try {
      task = createDelegatedTask(parsed.value, {
        ...caller,
        target: caller.target,
        ...(caller.runId !== undefined ? { runId: caller.runId } : {}),
      }, id, now())
    } catch {
      return fail('bad-args', 'invalid delegated task identity')
    }
    replace([...records, task])
    save()
    const target = { ...caller.target }
    targets.set(task.id, target)
    const controller = new AbortController()
    controllers.set(task.id, controller)
    void execute(task, target, controller)
    return { ok: true, result: delegatedTaskStatusView(task) }
  }

  async function execute(
    task: DelegatedTaskRecord,
    target: DelegatedTaskTarget,
    controller: AbortController,
  ): Promise<void> {
    let result: DelegatedTaskRunResult
    try {
      result = await deps.runTask(task, { signal: controller.signal, target })
    } catch (error) {
      result = controller.signal.aborted
        ? { ok: false, reason: 'cancelled' }
        : { ok: false, reason: errorMessageOf(error) }
    }
    controllers.delete(task.id)
    targets.delete(task.id)
    if (shuttingDown) return
    const current = records.find(candidate => candidate.id === task.id)
    if (!current || current.status !== 'running' || current.completionDelivery.state === 'disposed') return
    let outcome: DelegatedTaskOutcome
    if (controller.signal.aborted || (!result.ok && result.reason === 'cancelled')) {
      outcome = { status: 'cancelled' }
    } else if (result.ok) {
      outcome = { status: 'completed', result: result.text }
    } else {
      outcome = { status: 'failed', error: result.reason }
    }
    const completedAt = now()
    const applied = finalizeDelegatedTask(records, task.id, outcome, completedAt, {
      ...(result.nativeSession ? { nativeSession: result.nativeSession } : {}),
      ...(result.usage ? { usage: result.usage } : {}),
    })
    if (!applied.changed) return
    replace(applied.tasks)
    save()
    if (outcome.status === 'completed') {
      try {
        deps.onTaskUsage?.(applied.task ?? task, target, result.ok ? result.usage : undefined, completedAt)
      } catch {
        /* 统计写入失败不影响委派结果 */
      }
    }
    if (outcome.status !== 'cancelled' && applied.task && applied.task.owner.senderId !== undefined) {
      offerPlansFor({
        sessionId: applied.task.owner.sessionId,
        libraryId: applied.task.owner.libraryId,
        senderId: applied.task.owner.senderId,
      })
    }
  }

  function ownedTask(caller: DelegatedTaskCaller, rawArgs: unknown): {
    task: DelegatedTaskRecord | null
    taskId: string | null
  } {
    const taskId = validateDelegatedTaskId(rawArgs)
    if (taskId === null) return { task: null, taskId: null }
    const task = records.find(candidate => candidate.id === taskId && delegateOwnerMatches(candidate, caller)) ?? null
    return { task, taskId }
  }

  async function taskStatus(caller: DelegatedTaskCaller, rawArgs: unknown): Promise<DelegationReply> {
    if (!caller.delegation) return FAIL_FORBIDDEN()
    const { task, taskId } = ownedTask(caller, rawArgs)
    if (taskId === null) return fail('bad-args', 'taskId must be a non-empty string')
    if (!task) return fail('task_not_found', `No delegated task with id ${taskId} exists for this session.`)
    const bound = bindSender(caller)
    const targetTask = bound ? records.find(candidate => candidate.id === task.id)! : task
    let acknowledged = false
    if (targetTask.status !== 'running') {
      const ack = acknowledgeDelegatedTask(records, targetTask.id, now())
      if (ack.changed) {
        replace(ack.tasks)
        acknowledged = true
      }
    }
    if (bound || acknowledged) save()
    const current = records.find(candidate => candidate.id === task.id) ?? targetTask
    return { ok: true, result: delegatedTaskStatusView(current) }
  }

  async function taskCancel(caller: DelegatedTaskCaller, rawArgs: unknown): Promise<DelegationReply> {
    if (!caller.delegation) return FAIL_FORBIDDEN()
    const { task, taskId } = ownedTask(caller, rawArgs)
    if (taskId === null) return fail('bad-args', 'taskId must be a non-empty string')
    if (!task) return fail('task_not_found', `No delegated task with id ${taskId} exists for this session.`)
    if (bindSender(caller)) save()
    if (task.status !== 'running') {
      return { ok: true, result: { taskId: task.id, status: task.status } }
    }
    const canceled = cancelDelegatedTask(records, task.id, now())
    if (canceled.changed) {
      replace(canceled.tasks)
      save()
    }
    controllers.get(task.id)?.abort()
    controllers.delete(task.id)
    targets.delete(task.id)
    return { ok: true, result: { taskId: task.id, status: 'cancelled' } }
  }

  function deliveryTasksFor(caller: DelegatedTaskOwnerCaller, deliveryId: string): DelegatedTaskRecord[] {
    return records.filter(task =>
      task.completionDelivery.deliveryId === deliveryId &&
      delegateOwnerMatches(task, caller))
  }

  async function acceptDelivery(caller: DelegatedTaskOwnerCaller, rawArgs: unknown): Promise<DelegationReply> {
    const deliveryId = safeDeliveryIdOf(rawArgs)
    if (deliveryId === null) return fail('bad-args', 'deliveryId must be a non-empty string')
    const taskIds = safeAcceptTaskIdsOf(rawArgs)
    if (!taskIds.ok) return fail('bad-args', 'taskIds must be a non-empty array of valid task ids')
    const tasks = deliveryTasksFor(caller, deliveryId)
    if (tasks.length === 0) return fail('task_not_found', 'delegated delivery not found for this session')
    if (tasks.some(task => task.completionDelivery.state === 'disposed')) {
      return fail('task_not_found', 'delegated delivery is no longer pending')
    }
    const accepted = acceptDelegatedDelivery(records, deliveryId, now(), taskIds.value)
    if (accepted.changed) {
      replace(accepted.tasks)
      save()
      if (taskIds.value !== undefined) offerPlansFor(caller)
    }
    if (accepted.matched === 0) return fail('task_not_found', 'delegated delivery is no longer claimable')
    return { ok: true, result: { deliveryId, accepted: true } }
  }

  async function rejectDelivery(caller: DelegatedTaskOwnerCaller, rawArgs: unknown): Promise<DelegationReply> {
    const deliveryId = safeDeliveryIdOf(rawArgs)
    if (deliveryId === null) return fail('bad-args', 'deliveryId must be a non-empty string')
    const reason = safeReasonOf(rawArgs)
    const tasks = deliveryTasksFor(caller, deliveryId)
    if (tasks.length === 0) return { ok: true, result: { deliveryId, rejected: false } }
    const mode = RETRY_REASONS.has(reason) ? 'retry' : 'dispose'
    const rejected = rejectDelegatedDelivery(records, deliveryId, reason, mode, now())
    if (rejected.changed) {
      replace(rejected.tasks)
      save()
    }
    return { ok: true, result: { deliveryId, rejected: rejected.changed, mode } }
  }

  async function listTasks(caller: DelegatedTaskOwnerCaller): Promise<DelegationReply> {
    const senderId = validSender(caller)
    const tasks = records
      .filter(task => task.owner.sessionId === caller.sessionId && task.owner.libraryId === caller.libraryId)
      .filter(task => task.owner.senderId === undefined || task.owner.senderId === senderId)
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
      .map(task => delegatedTaskStatusView(task))
    return { ok: true, result: { tasks } }
  }

  async function cancelTask(caller: DelegatedTaskOwnerCaller, rawArgs: unknown): Promise<DelegationReply> {
    const taskId = validateDelegatedTaskId(rawArgs)
    if (taskId === null) return fail('bad-args', 'taskId must be a non-empty string')
    const task = records.find(candidate => candidate.id === taskId && delegateOwnerMatches(candidate, caller))
    if (!task) return fail('task_not_found', `No delegated task with id ${taskId} exists for this session.`)
    if (bindSender(caller)) save()
    const current = records.find(candidate => candidate.id === task.id) ?? task
    if (current.status !== 'running') return { ok: true, result: { taskId: current.id, status: current.status } }
    const canceled = cancelDelegatedTask(records, current.id, now())
    if (canceled.changed) {
      replace(canceled.tasks)
      save()
    }
    controllers.get(current.id)?.abort()
    controllers.delete(current.id)
    targets.delete(current.id)
    return { ok: true, result: { taskId: current.id, status: 'cancelled' } }
  }

  function disableDeliveries(libraryId: string, reason = 'delegation-off'): number {
    const result = disposeDelegatedDeliveries(records, { libraryId }, reason, now())
    if (!result.changed) return 0
    replace(result.tasks)
    save()
    return 1
  }

  /**
   * A window disappeared before its wake was accepted: unbind its sender and return
   * unaccepted claims to pending with the same delivery identity so the reopened
   * library window can receive them once. Delivered tasks are not resent.
   */
  function releaseSender(senderId: number): number {
    let changed = false
    let released = 0
    const at = Math.max(0, Math.floor(now()))
    const out = records.map(task => {
      if (task.owner.senderId !== senderId) return task
      changed = true
      released += 1
      const { senderId: _senderId, ...owner } = task.owner
      if (task.completionDelivery.state === 'claimed') {
        const { claimedAt: _claimedAt, deliveredAt: _deliveredAt, ...rest } = task.completionDelivery
        return {
          ...task,
          owner,
          updatedAt: at,
          completionDelivery: { ...rest, state: 'pending' as const },
        }
      }
      return { ...task, owner }
    })
    if (changed) {
      replace(out)
      save()
    }
    return released
  }

  function recover(): boolean {
    const recovered = recoverDelegatedTasks(records, now())
    if (recovered.changed) {
      replace(recovered.tasks)
      save()
    }
    return recovered.changed
  }

  function shutdown(): void {
    shuttingDown = true
    for (const controller of controllers.values()) controller.abort()
    controllers.clear()
    targets.clear()
  }

  return {
    delegateTask,
    taskStatus,
    taskCancel,
    deliverPending,
    acceptDelivery,
    rejectDelivery,
    listTasks,
    cancelTask,
    disableDeliveries,
    releaseSender,
    recover,
    tasks: () => records,
    shutdown,
  }
}
