/**
 * App-owned delegated task service (Electron main process).
 *
 * Pure state transitions and delivery planning live in core/ai/delegation.ts; this
 * module owns persistence, child-run lifecycle, cancellation and IPC notifications.
 * Child runs are independent sessions: they never receive parent history, never get
 * a token that can delegate again, and never receive a broader MCP scope than the
 * parent request explicitly held.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  DELEGATED_TASK_ACTIVE_MAX,
  acknowledgeDelegatedTask,
  canDelegateTask,
  cancelDelegatedTask,
  createDelegatedTask,
  delegateOwnerMatches,
  delegatedCompletionWakeText,
  delegatedTaskStatusView,
  finalizeDelegatedTask,
  markDelegatedTaskNotified,
  normalizeDelegatedTasksSnapshot,
  planDelegatedCompletionDelivery,
  recoverDelegatedTasks,
  serializeDelegatedTasksSnapshot,
  validateDelegatedTaskId,
  validateDelegatedTaskInput,
  type DelegatedTaskOutcome,
  type DelegatedTaskOwnerCaller,
  type DelegatedTaskRecord,
  type DelegatedTaskStatus,
  type DelegatedTaskTarget,
} from '../../src/core/ai/delegation.ts'

export type DelegationReply =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } }

export interface DelegatedTaskCaller extends DelegatedTaskOwnerCaller {
  /** Only true for an assistant run whose request explicitly allowed delegation. */
  delegation: boolean
  target?: DelegatedTaskTarget
}

export interface DelegatedTaskRunContext {
  signal: AbortSignal
  target: DelegatedTaskTarget
}

export type DelegatedTaskRunResult =
  | { ok: true; text: string }
  | { ok: false; reason: string }

export interface DelegatedTaskNotification {
  type: 'delegated_task'
  taskId: string
  parentSessionId: string
  libraryId: string
  title: string
  status: DelegatedTaskStatus
  generation: number
  text: string
}

export interface DelegationServiceDeps {
  storePath: string
  runTask: (
    task: DelegatedTaskRecord,
    context: DelegatedTaskRunContext,
  ) => Promise<DelegatedTaskRunResult>
  sendNotification?: (senderId: number, payload: DelegatedTaskNotification) => boolean
  now?: () => number
  newId?: () => string
  onPersistError?: (error: unknown) => void
}

export interface DelegationService {
  delegateTask: (caller: DelegatedTaskCaller, rawArgs: unknown) => Promise<DelegationReply>
  taskStatus: (caller: DelegatedTaskCaller, rawArgs: unknown) => Promise<DelegationReply>
  taskCancel: (caller: DelegatedTaskCaller, rawArgs: unknown) => Promise<DelegationReply>
  deliverPending: (caller: DelegatedTaskOwnerCaller) => number
  recover: () => boolean
  tasks: () => readonly DelegatedTaskRecord[]
  shutdown: () => void
}

const FAIL_FORBIDDEN = (): DelegationReply => ({
  ok: false,
  error: { code: 'forbidden', message: 'delegation tools are only available to explicitly allowed assistant requests' },
})

const fail = (code: string, message: string): DelegationReply => ({ ok: false, error: { code, message } })

function errorMessageOf(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return typeof error === 'string' && error.trim() !== '' ? error : 'delegated task failed'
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

  function bindSender(caller: DelegatedTaskCaller | DelegatedTaskOwnerCaller): boolean {
    const senderId = caller.senderId
    if (typeof senderId !== 'number' || !Number.isFinite(senderId) || senderId <= 0) return false
    let changed = false
    replace(records.map(task => {
      if (task.owner.senderId !== undefined) return task
      if (task.owner.sessionId !== caller.sessionId || task.owner.libraryId !== caller.libraryId) return task
      changed = true
      return { ...task, owner: { ...task.owner, senderId: Math.floor(senderId) } }
    }))
    return changed
  }

  function sendPendingFor(caller: DelegatedTaskOwnerCaller): number {
    if (typeof caller.senderId !== 'number' || !Number.isFinite(caller.senderId) || caller.senderId <= 0) return 0
    const senderId = Math.floor(caller.senderId)
    let delivered = 0
    for (const plan of planDelegatedCompletionDelivery(records)) {
      if (plan.owner.sessionId !== caller.sessionId || plan.owner.libraryId !== caller.libraryId) continue
      const task = records.find(candidate => candidate.id === plan.taskId)
      if (!task || task.owner.senderId !== senderId) continue
      const payload: DelegatedTaskNotification = {
        type: 'delegated_task',
        taskId: task.id,
        parentSessionId: task.owner.sessionId,
        libraryId: task.owner.libraryId,
        title: task.title,
        status: task.status,
        generation: plan.generation,
        text: plan.text || delegatedCompletionWakeText([task.id]),
      }
      let sent = false
      try {
        sent = deps.sendNotification?.(senderId, payload) === true
      } catch {
        sent = false
      }
      if (!sent) continue
      const marked = markDelegatedTaskNotified(records, task.id, now())
      if (marked.changed) replace(marked.tasks)
      delivered += 1
    }
    if (delivered > 0) save()
    return delivered
  }

  function deliverPending(caller: DelegatedTaskOwnerCaller): number {
    if (bindSender(caller)) save()
    return sendPendingFor(caller)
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
      task = createDelegatedTask(parsed.value, caller, id, now())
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
    if (!current || current.status !== 'running') return
    let outcome: DelegatedTaskOutcome
    if (controller.signal.aborted || (!result.ok && result.reason === 'cancelled')) {
      outcome = { status: 'cancelled' }
    } else if (result.ok) {
      outcome = { status: 'completed', result: result.text }
    } else {
      outcome = { status: 'failed', error: result.reason }
    }
    const applied = finalizeDelegatedTask(records, task.id, outcome, now())
    if (!applied.changed) return
    replace(applied.tasks)
    save()
    if (outcome.status !== 'cancelled' && applied.task) {
      sendPendingFor({
        sessionId: applied.task.owner.sessionId,
        libraryId: applied.task.owner.libraryId,
        ...(applied.task.owner.senderId !== undefined ? { senderId: applied.task.owner.senderId } : {}),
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
    recover,
    tasks: () => records,
    shutdown,
  }
}
