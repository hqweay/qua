import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import {
  DELEGATED_TASK_ACTIVE_MAX,
  acceptDelegatedDelivery,
  acknowledgeDelegatedTask,
  activeDelegatedTaskCount,
  canDelegateTask,
  cancelDelegatedTask,
  childDelegationMcpScope,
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
  validateDelegatedTaskInput,
  type DelegatedTaskRecord,
  type DelegatedWakePayload,
} from '../src/core/ai/delegation.ts'
import {
  assistantQueueEnqueueWake,
  assistantQueueReadyHead,
  assistantQueueRemoveDelegationWakes,
  assistantQueueUpsertWake,
} from '../src/core/ai/assistant-queue.ts'
import { delegationAvailability } from '../src/core/ai/delegation.ts'
import { normalizeAiPrefs } from '../src/core/ai/config.ts'
import { createDelegationService, type DelegatedTaskRunResult } from '../electron/ai/delegation.ts'
import { MCP_TOOLS, processMcpPayload, type McpDeps } from '../electron/mcp.ts'
import { createApiServer } from '../electron/api-server.ts'

const TARGET = {
  configId: 'cfg-1',
  baseUrl: 'http://127.0.0.1:1',
  model: 'm',
  scope: 'write' as const,
  proposal: false,
}
const OWNER = { sessionId: 'session-1', libraryId: 'library-1', senderId: 11, runId: 'run-1' }
const CALLER = { ...OWNER, delegation: true, target: TARGET }

const rpc = (id: number, method: string, params?: unknown) => ({
  jsonrpc: '2.0',
  id,
  method,
  ...(params !== undefined ? { params } : {}),
})
const callTool = (name: string, args: Record<string, unknown>) =>
  rpc(1, 'tools/call', { name, arguments: args })
const toolJson = (body: unknown): { ok?: boolean; error?: { code?: string; message?: string }; [k: string]: unknown } => {
  const result = (body as { result?: { content?: { text?: string }[]; structuredContent?: Record<string, unknown> } }).result
  const text = result?.content?.[0]?.text
  assert.ok(typeof text === 'string', 'tool reply has text content')
  return JSON.parse(text) as { ok?: boolean; error?: { code?: string; message?: string }; [k: string]: unknown }
}

function tempStore(): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'qua-delegation-'))
  return { path: join(dir, 'delegated-tasks.json'), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

test('委派纯状态：入参校验、5 并发、终态一次、按父轮合并、领取/送达/确认、拒绝与恢复', () => {
  assert.equal(validateDelegatedTaskInput({ task: '' }).ok, false)
  assert.equal(validateDelegatedTaskInput({ task: 'x', title: 1 }).ok, false)
  assert.equal(validateDelegatedTaskInput({ task: 'x'.repeat(20_001) }).ok, false)
  const parsed = validateDelegatedTaskInput({ task: '  first line\nsecond line  ' })
  assert.deepEqual(parsed, { ok: true, value: { task: 'first line\nsecond line', title: 'first line' } })

  let tasks: DelegatedTaskRecord[] = []
  for (let i = 0; i < DELEGATED_TASK_ACTIVE_MAX; i += 1) {
    tasks.push(createDelegatedTask(
      { task: `task ${i}`, title: `T${i}` },
      { ...OWNER, target: TARGET },
      `dt-${i}`,
      100 + i,
    ))
  }
  assert.equal(activeDelegatedTaskCount(tasks), 5)
  assert.equal(canDelegateTask(tasks), false)
  assert.equal(canDelegateTask(tasks.slice(0, 4)), true)

  const first = tasks[0]!
  assert.equal(first.parentRunId, 'run-1')
  assert.deepEqual(first.target, TARGET)
  assert.equal(delegateOwnerMatches(first, OWNER), true)
  assert.equal(delegateOwnerMatches(first, { ...OWNER, sessionId: 'other' }), false)
  assert.equal(delegateOwnerMatches(first, { ...OWNER, libraryId: 'other' }), false)
  assert.equal(delegateOwnerMatches(first, { ...OWNER, senderId: 99 }), false)

  // 同一父轮的两个任务完成：合并为一条按 taskId 列出的唤醒
  tasks = finalizeDelegatedTask(tasks, first.id, { status: 'completed', result: 'done' }, 200).tasks
  tasks = finalizeDelegatedTask(tasks, 'dt-1', { status: 'failed', error: 'network' }, 201).tasks
  assert.equal(finalizeDelegatedTask(tasks, first.id, { status: 'failed', error: 'late' }, 202).changed, false)
  const plans = planDelegatedCompletionDeliveries(tasks)
  assert.equal(plans.length, 1)
  assert.deepEqual(plans[0]!.taskIds, ['dt-0', 'dt-1'])
  assert.match(plans[0]!.text, /Delegated tasks dt-0, dt-1 reached terminal states/)
  assert.match(plans[0]!.text, /task_status with each taskId/)

  const claimed = claimDelegatedDelivery(tasks, plans[0]!, 210)
  assert.equal(claimed.changed, true)
  tasks = claimed.tasks
  assert.equal(tasks[0]!.completionDelivery.state, 'claimed')
  assert.equal(tasks[1]!.completionDelivery.state, 'claimed')
  assert.equal(planDelegatedCompletionDeliveries(tasks).length, 0, '已领取但未确认的唤醒不作重复计划')
  // 迟到的同轮第三个任务合并进同一个 deliveryId
  tasks = finalizeDelegatedTask(tasks, 'dt-2', { status: 'completed', result: 'third' }, 211).tasks
  const merged = planDelegatedCompletionDeliveries(tasks)
  assert.equal(merged.length, 1)
  assert.equal(merged[0]!.deliveryId, plans[0]!.deliveryId)
  assert.deepEqual(merged[0]!.taskIds, ['dt-0', 'dt-1', 'dt-2'])
  tasks = claimDelegatedDelivery(tasks, merged[0]!, 212).tasks
  assert.equal(tasks[2]!.completionDelivery.state, 'claimed')

  // 模型实际接收（父轮开始）→ delivered；重复确认幂等
  const accepted = acceptDelegatedDelivery(tasks, plans[0]!.deliveryId, 220)
  assert.equal(accepted.changed, true)
  assert.equal(accepted.matched, 3)
  tasks = accepted.tasks
  assert.equal(tasks[0]!.completionDelivery.state, 'delivered')
  assert.equal(acceptDelegatedDelivery(tasks, plans[0]!.deliveryId, 221).changed, false)
  assert.equal(planDelegatedCompletionDeliveries(tasks).length, 0)

  // 模型调 task_status 读取 → acknowledged
  const ack = acknowledgeDelegatedTask(tasks, first.id, 230)
  assert.equal(ack.changed, true)
  tasks = ack.tasks
  assert.equal(tasks[0]!.completionDelivery.state, 'acknowledged')
  assert.equal(acknowledgeDelegatedTask(tasks, first.id, 231).changed, false)
  assert.equal(delegatedTaskStatusView(tasks[0]!).workState, 'result_available')
  assert.equal(delegatedTaskStatusView(tasks[0]!).summary, 'done')

  // 取消：不进入通知；终态不可改写
  const canceled = cancelDelegatedTask(tasks, 'dt-3', 240)
  assert.equal(canceled.changed, true)
  tasks = canceled.tasks
  assert.equal(canceled.task?.status, 'cancelled')
  assert.equal(canceled.task?.completionDelivery.state, 'disposed')
  assert.equal(planDelegatedCompletionDeliveries(tasks).some(plan => plan.taskIds.includes('dt-3')), false)
  assert.equal(cancelDelegatedTask(tasks, first.id, 241).changed, false)

  // 拒绝：误库可重试（保留 deliveryId），停用/停止才处置
  tasks = finalizeDelegatedTask(tasks, 'dt-4', { status: 'completed', result: 'fourth' }, 250).tasks
  const fourthPlan = planDelegatedCompletionDeliveries(tasks)[0]!
  tasks = claimDelegatedDelivery(tasks, fourthPlan, 251).tasks
  const retried = rejectDelegatedDelivery(tasks, fourthPlan.deliveryId, 'library-mismatch', 'retry', 252)
  assert.equal(retried.changed, true)
  tasks = retried.tasks
  assert.equal(tasks.find(task => task.id === 'dt-4')?.completionDelivery.state, 'pending')
  assert.equal(tasks.find(task => task.id === 'dt-4')?.completionDelivery.deliveryId, fourthPlan.deliveryId)
  const replanned = planDelegatedCompletionDeliveries(tasks)[0]!
  assert.equal(replanned.deliveryId, fourthPlan.deliveryId, '恢复重试保持同一 deliveryId')
  tasks = claimDelegatedDelivery(tasks, replanned, 253).tasks
  const disposed = rejectDelegatedDelivery(tasks, fourthPlan.deliveryId, 'stopped', 'dispose', 254)
  tasks = disposed.tasks
  assert.equal(tasks.find(task => task.id === 'dt-4')?.completionDelivery.state, 'disposed')

  // 重启恢复：运行中→interrupted；claimed 未接收→pending 保留原 identity；delivered 不重发
  tasks = [...tasks, createDelegatedTask(
    { task: 'fifth', title: 'Fifth' },
    { ...OWNER, target: TARGET },
    'dt-5',
    259,
  )]
  tasks = finalizeDelegatedTask(tasks, 'dt-5', { status: 'completed', result: 'fifth' }, 260).tasks
  const fifthPlan = planDelegatedCompletionDeliveries(tasks)[0]!
  tasks = claimDelegatedDelivery(tasks, fifthPlan, 261).tasks
  const recovered = recoverDelegatedTasks(tasks, 300)
  assert.equal(recovered.changed, true)
  tasks = recovered.tasks
  const interrupted = tasks.find(task => task.id === 'dt-2')
  assert.equal(interrupted?.status, 'completed', '已完成结果跨恢复保留')
  const claimedRecovered = tasks.find(task => task.id === 'dt-5')!
  assert.equal(claimedRecovered.status, 'completed')
  assert.equal(claimedRecovered.completionDelivery.state, 'pending')
  assert.equal(claimedRecovered.completionDelivery.deliveryId, fifthPlan.deliveryId)
  assert.equal(claimedRecovered.owner.senderId, undefined)
  assert.equal(tasks.find(task => task.id === 'dt-0')?.completionDelivery.state, 'acknowledged', '已读不重发')

  // 运行中任务恢复为 interrupted 并计划一次通知
  let runningTasks: DelegatedTaskRecord[] = [
    createDelegatedTask({ task: 'slow', title: 'Slow' }, { ...OWNER, runId: 'run-2', target: TARGET }, 'dt-run', 400),
  ]
  runningTasks = recoverDelegatedTasks(runningTasks, 401).tasks
  assert.equal(runningTasks[0]!.status, 'interrupted')
  assert.equal(runningTasks[0]!.error, 'interrupted')
  assert.equal(planDelegatedCompletionDeliveries(runningTasks).length, 1)

  // 关闭委派：未送达处置
  const off = disposeDelegatedDeliveries(tasks, { libraryId: 'library-1' }, 'delegation-off', 310)
  assert.equal(off.changed, true)
  assert.equal(off.tasks.every(task => ['disposed', 'acknowledged', 'delivered'].includes(task.completionDelivery.state)), true)

  // 规范化：坏条目丢弃，好条目保留；历史旧快照 shape 可读
  const normalized = normalizeDelegatedTasksSnapshot({ version: 1, tasks: [off.tasks[0], { id: '' }, null] })
  assert.equal(normalized.length, 1)
  assert.equal(normalized[0]!.id, 'dt-0')
})

test('子会话权限不提升 + 委派默认关闭（用户显式开关才为 true）', () => {
  assert.equal(childDelegationMcpScope({ scope: 'write', proposal: true }), 'read')
  assert.equal(childDelegationMcpScope({ scope: 'read', proposal: false }), 'read')
  assert.equal(childDelegationMcpScope({ scope: 'write', proposal: false }), 'write')
  assert.equal(normalizeAiPrefs({}).delegation, undefined)
  assert.equal(normalizeAiPrefs({ delegation: false }).delegation, undefined)
  assert.equal(normalizeAiPrefs({ delegation: true }).delegation, true)
})

test('委派可用性判据区分全局关闭/只读/非支持路由/不可嵌套', () => {
  const base = { enabled: true, permissionMode: 'approval' as const, agentBacked: true, nested: false }
  assert.deepEqual(delegationAvailability(base), { available: true })
  assert.deepEqual(delegationAvailability({ ...base, enabled: false }), { available: false, reason: 'delegation-off' })
  assert.deepEqual(delegationAvailability({ ...base, permissionMode: 'read' }), { available: false, reason: 'read-only' })
  assert.deepEqual(delegationAvailability({ ...base, agentBacked: false }), { available: false, reason: 'unsupported-route' })
  assert.deepEqual(delegationAvailability({ ...base, nested: true }), { available: false, reason: 'nested' })
})

test('委派服务：显式允许 + 归属隔离 + 5 并发 + 按任务合并 + 实际接收/读取确认 + 重启 + 取消', async () => {
  const store = tempStore()
  try {
    const notifications: { senderId: number; payload: DelegatedWakePayload }[] = []
    const runners = new Map<string, ReturnType<typeof deferred<DelegatedTaskRunResult>>>()
    const service = createDelegationService({
      storePath: store.path,
      now: () => 1000,
      newId: (() => {
        let n = 0
        return () => `dt-test-${++n}`
      })(),
      sendNotification: (senderId, payload) => {
        notifications.push({ senderId, payload })
        return true
      },
      runTask: (task) => {
        const d = deferred<DelegatedTaskRunResult>()
        runners.set(task.id, d)
        return d.promise
      },
    })

    const denied = await service.delegateTask({ ...OWNER, delegation: false, target: TARGET }, { task: 'x' })
    assert.equal(denied.ok, false)
    assert.equal(denied.error?.code, 'forbidden')

    for (let i = 0; i < DELEGATED_TASK_ACTIVE_MAX; i += 1) {
      const created = await service.delegateTask(CALLER, { task: `task ${i}`, title: `T${i}` })
      assert.equal(created.ok, true)
      assert.equal((created.result as { status: string }).status, 'running')
    }
    const limit = await service.delegateTask({ ...CALLER, runId: 'run-2' }, { task: 'overflow' })
    assert.equal(limit.ok, false)
    assert.equal(limit.error?.code, 'too_many_tasks')

    // 他人会话/库/窗口读不到也取消不了
    for (const caller of [
      { ...CALLER, sessionId: 'other' },
      { ...CALLER, libraryId: 'other' },
      { ...CALLER, senderId: 99 },
    ]) {
      const read = await service.taskStatus(caller, { taskId: 'dt-test-1' })
      assert.equal(read.ok, false)
      assert.equal(read.error?.code, 'task_not_found')
      assert.equal(JSON.stringify(read).includes('T0'), false, '不向无关实例泄漏任务内容')
    }

    // 同一父轮两个任务先后完成：第二条合并进同一 deliveryId，不复制唤醒
    runners.get('dt-test-1')!.resolve({ ok: true, text: 'result one' })
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(notifications.length, 1)
    const firstWake = notifications[0]!.payload
    assert.equal(firstWake.taskIds.length, 1)
    assert.match(firstWake.text, /task_status with taskId dt-test-1/)

    runners.get('dt-test-2')!.resolve({ ok: false, reason: 'network' })
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(notifications.length, 2)
    const mergedWake = notifications[1]!.payload
    assert.equal(mergedWake.deliveryId, firstWake.deliveryId)
    assert.deepEqual(mergedWake.taskIds, ['dt-test-1', 'dt-test-2'])
    assert.match(mergedWake.text, /Delegated tasks dt-test-1, dt-test-2/)

    const accepted = await service.acceptDelivery(OWNER, { deliveryId: mergedWake.deliveryId })
    assert.equal(accepted.ok, true)
    const acceptedAgain = await service.acceptDelivery(OWNER, { deliveryId: mergedWake.deliveryId })
    assert.equal(acceptedAgain.ok, true, '重复接收确认幂等')
    // 非归属窗口不能确认/拒绝
    const badAccept = await service.acceptDelivery({ ...OWNER, senderId: 99 }, { deliveryId: mergedWake.deliveryId })
    assert.equal(badAccept.ok, false)

    // 父模型收到 taskId 后调 task_status：读取即确认，不再重复唤醒
    const readDone = await service.taskStatus(CALLER, { taskId: 'dt-test-1' })
    assert.equal(readDone.ok, true)
    const view = readDone.result as { status: string; workState: string; summary: string }
    assert.equal(view.status, 'completed')
    assert.equal(view.workState, 'result_available')
    assert.equal(view.summary, 'result one')
    const readFailed = await service.taskStatus(CALLER, { taskId: 'dt-test-2' })
    assert.equal((readFailed.result as { status: string; error: string }).status, 'failed')
    assert.equal((readFailed.result as { error: string }).error, 'network')
    assert.equal(service.tasks().filter(task => task.id === 'dt-test-1' || task.id === 'dt-test-2')
      .every(task => task.completionDelivery.state === 'acknowledged'), true)

    // 取消：立即终结、不通知；迟到 runner 结果不覆盖
    const canceled = await service.taskCancel(CALLER, { taskId: 'dt-test-3' })
    assert.equal(canceled.ok, true)
    assert.equal((canceled.result as { status: string }).status, 'cancelled')
    runners.get('dt-test-3')!.resolve({ ok: true, text: 'late result' })
    await Promise.resolve()
    await Promise.resolve()
    const readCanceled = await service.taskStatus(CALLER, { taskId: 'dt-test-3' })
    assert.equal((readCanceled.result as { status: string }).status, 'cancelled')
    assert.equal((readCanceled.result as { summary: string | null }).summary, null)
    assert.equal(notifications.some(item => item.payload.taskIds.includes('dt-test-3')), false)

    // 列表复用任务记录：只看原会话原库（按 sender 过滤已绑定）
    const listed = await service.listTasks(OWNER)
    assert.equal(listed.ok, true)
    assert.equal((listed.result as { tasks: unknown[] }).tasks.length >= 3, true)
  } finally {
    store.cleanup()
  }
})

test('离线模拟：完成事件 → 父模型收到 taskId 并 task_status → 已读去重、重启恢复、取消不误发', async () => {
  const store = tempStore()
  try {
    const wakes: DelegatedWakePayload[] = []
    const runners = new Map<string, ReturnType<typeof deferred<DelegatedTaskRunResult>>>()
    const makeService = (path: string, sendOk = true, now = 1000) => createDelegationService({
      storePath: path,
      now: () => now,
      newId: (() => { let n = 0; return () => `dt-offline-${++n}` })(),
      sendNotification: (_senderId, payload) => {
        if (!sendOk) return false
        wakes.push(payload)
        return true
      },
      runTask: (task) => {
        const d = deferred<DelegatedTaskRunResult>()
        runners.set(task.id, d)
        return d.promise
      },
    })
    const service = makeService(store.path)

    // 父会话显式允许委派；子任务独立运行
    await service.delegateTask(CALLER, { task: 'inspect one' })
    await service.delegateTask(CALLER, { task: 'inspect two' })
    runners.get('dt-offline-1')!.resolve({ ok: true, text: 'alpha' })
    await Promise.resolve()
    await Promise.resolve()
    runners.get('dt-offline-2')!.resolve({ ok: true, text: 'beta' })
    await Promise.resolve()
    await Promise.resolve()

    // 父轮忙：第一次唤醒已被领取（claimed），第二条合并进同一 deliveryId；未接收不重复新建
    assert.equal(wakes.length, 2)
    assert.equal(wakes[0]!.deliveryId, wakes[1]!.deliveryId)
    assert.deepEqual(wakes[1]!.taskIds, ['dt-offline-1', 'dt-offline-2'])
    const wake = wakes[1]!
    const wakeTaskIds = [...new Set(wake.text.match(/dt-offline-\d+/g) ?? [])]
    assert.deepEqual(wakeTaskIds, ['dt-offline-1', 'dt-offline-2'])
    assert.equal(planDelegatedCompletionDeliveries(service.tasks()).length, 0)

    // 父模型真正开始（accept）→ delivered；模型经受限 MCP task_status 读取 → acknowledged
    assert.equal((await service.acceptDelivery(OWNER, { deliveryId: wake.deliveryId })).ok, true)
    const parentMcp: McpDeps = {
      forward: async () => ({ ok: true, result: {} }),
      delegation: {
        delegateTask: args => service.delegateTask(CALLER, args),
        taskStatus: args => service.taskStatus(CALLER, args),
        taskCancel: args => service.taskCancel(CALLER, args),
      },
    }
    for (const taskId of wakeTaskIds) {
      const toolReply = await processMcpPayload(callTool('task_status', { taskId }), parentMcp)
      const json = toolJson(toolReply.body)
      assert.equal(json.ok, true)
      assert.equal(json.status, 'completed')
      assert.equal(json.workState, 'result_available')
    }
    assert.equal(wakes.length, 2, '已读确认后不再重复唤醒')

    // 重启：completed/acknowledged 持久化；不再重发
    const restarted = makeService(store.path, true, 2000)
    restarted.recover()
    assert.equal(restarted.deliverPending({ ...OWNER, senderId: 22 }), 0)
    assert.equal(wakes.length, 2)
    assert.equal(restarted.tasks().every(task => task.completionDelivery.state === 'acknowledged'), true)

    // 重启恢复未接收 claimed：同一 deliveryId 重新投递一次
    const pendingStore = tempStore()
    try {
      const beforeCrash = makeService(pendingStore.path, true, 3000)
      await beforeCrash.delegateTask({ ...CALLER, runId: 'run-crash' }, { task: 'crash while claimed' })
      runners.get('dt-offline-1')!.resolve({ ok: true, text: 'persisted' })
      await Promise.resolve()
      await Promise.resolve()
      const crashWake = wakes.at(-1)!
      const crashId = crashWake.taskIds[0]!
      const afterRestart = createDelegationService({
        storePath: pendingStore.path,
        now: () => 3100,
        runTask: async () => ({ ok: true, text: 'unused' }),
        sendNotification: (_senderId, payload) => {
          wakes.push(payload)
          return true
        },
      })
      assert.equal(afterRestart.recover(), true)
      assert.equal(afterRestart.tasks()[0]!.completionDelivery.state, 'pending')
      assert.equal(afterRestart.tasks()[0]!.completionDelivery.deliveryId, crashWake.deliveryId)
      assert.equal(afterRestart.deliverPending({ ...OWNER, senderId: 22 }), 1)
      const replayed = wakes.at(-1)!
      assert.equal(replayed.deliveryId, crashWake.deliveryId, '重启恢复沿用同一 delivery identity')
      assert.equal(replayed.taskIds[0], crashId)
      // 已被别的窗口/库领走后，旧 sender 不再投递
      assert.equal(afterRestart.deliverPending({ ...OWNER, senderId: 23 }), 0)
      assert.equal((await afterRestart.taskStatus({ ...CALLER, senderId: 22 }, { taskId: crashId })).ok, true)
    } finally {
      pendingStore.cleanup()
    }

    // 用户停止/拒绝：disposed 后重启也不再投递
    const stopStore = tempStore()
    try {
      const beforeStop = makeService(stopStore.path, true, 4000)
      await beforeStop.delegateTask({ ...CALLER, runId: 'run-stop' }, { task: 'user stops wake' })
      runners.get('dt-offline-1')!.resolve({ ok: true, text: 'stopped result' })
      await Promise.resolve()
      await Promise.resolve()
      const stopWake = wakes.at(-1)!
      const rejected = await beforeStop.rejectDelivery(OWNER, {
        deliveryId: stopWake.deliveryId,
        reason: 'stopped',
      })
      assert.equal(rejected.ok, true)
      assert.equal(beforeStop.tasks()[0]!.completionDelivery.state, 'disposed')
      const afterRestart = createDelegationService({
        storePath: stopStore.path,
        now: () => 4100,
        runTask: async () => ({ ok: true, text: 'unused' }),
        sendNotification: () => { throw new Error('should not send') },
      })
      afterRestart.recover()
      assert.equal(afterRestart.deliverPending({ ...OWNER, senderId: 24 }), 0)
    } finally {
      stopStore.cleanup()
    }

    // 用户取消任务：不唤醒
    const cancelStore = tempStore()
    try {
      const beforeCancel = makeService(cancelStore.path, true, 5000)
      await beforeCancel.delegateTask({ ...CALLER, runId: 'run-cancel' }, { task: 'cancel me' })
      const countBefore = wakes.length
      await beforeCancel.taskCancel(CALLER, { taskId: beforeCancel.tasks()[0]!.id })
      runners.get('dt-offline-1')!.resolve({ ok: true, text: 'late' })
      await Promise.resolve()
      await Promise.resolve()
      assert.equal(wakes.length, countBefore)
    } finally {
      cancelStore.cleanup()
    }
  } finally {
    store.cleanup()
  }
})

test('senderId 重绑定安全：只有同库窗口在原 sender 释放后可领取，别的窗口不能抢领', async () => {
  const store = tempStore()
  try {
    const notifications: DelegatedWakePayload[] = []
    const service = createDelegationService({
      storePath: store.path,
      now: () => 1000,
      newId: () => 'dt-bind-1',
      sendNotification: (_senderId, payload) => {
        notifications.push(payload)
        return true
      },
      runTask: () => new Promise(() => {}),
    })
    await service.delegateTask(CALLER, { task: 'bound' })
    const task = service.tasks()[0]!
    assert.equal(task.owner.senderId, 11)
    // 另一个窗口同一会话/库不能绑定/读取/列表看已绑给活窗口的任务
    const otherList = await service.listTasks({ ...OWNER, senderId: 22 })
    assert.equal((otherList.result as { tasks: unknown[] }).tasks.length, 0)
    const otherRead = await service.taskStatus({ ...CALLER, senderId: 22 }, { taskId: 'dt-bind-1' })
    assert.equal(otherRead.ok, false)

    // 旧窗口销毁释放 sender；重启恢复也只清空该库/会话的窗口绑定
    const released = service.releaseSender(11)
    assert.equal(released, 1)
    assert.equal(service.tasks()[0]!.owner.senderId, undefined)
    // 其他会话/库窗口即使拿到同 sessionId 也领不到不同库任务
    assert.equal(service.deliverPending({ ...OWNER, libraryId: 'other', senderId: 22 }), 0)
    assert.equal(service.deliverPending({ ...OWNER, sessionId: 'other', senderId: 22 }), 0)
    // 允许同库同会话新窗口重绑定
    const read = await service.taskStatus({ ...CALLER, senderId: 22 }, { taskId: 'dt-bind-1' })
    assert.equal(read.ok, true)
    assert.equal(service.tasks()[0]!.owner.senderId, 22)
    assert.equal(readFileSync(store.path, 'utf8').includes('dt-bind-1'), true)
  } finally {
    store.cleanup()
  }
})

test('队列侧离线：暂停队列不被委派唤醒 arm；同 deliveryId 合并；停止移除即拒绝', () => {
  const paused = { items: [{ id: 'q1', text: 'user stopped item' }], status: 'paused' as const, pause: 'stopped' as const }
  const wake = { id: 'delegation:d1', text: 'wake text', delegation: { deliveryId: 'd1', taskIds: ['t1'] } }
  const queued = assistantQueueEnqueueWake(paused, wake)
  assert.equal(queued.status, 'paused', '暂停队列不因自动唤醒自动发送')
  assert.equal(assistantQueueReadyHead(queued), undefined)
  const merged = assistantQueueUpsertWake(queued, {
    id: 'delegation:d1',
    text: 'updated wake text',
    delegation: { deliveryId: 'd1', taskIds: ['t1', 't2'] },
  })
  assert.equal(merged.items.filter(item => item.id === 'delegation:d1').length, 1)
  assert.deepEqual(merged.items.find(item => item.id === 'delegation:d1')?.delegation?.taskIds, ['t1', 't2'])
  const removed = assistantQueueRemoveDelegationWakes(merged, 'd1')
  assert.equal(removed.removed.length, 1)
  assert.equal(removed.removed[0]!.id, 'delegation:d1')
  assert.equal(removed.state.items.some(item => item.id === 'delegation:d1'), false)
})

test('MCP 门禁：委派工具默认隐藏且拒绝；只有显式 delegation 桥可见可调', async () => {
  assert.equal(MCP_TOOLS.some(tool => tool.name === 'delegate_task'), false)
  const forwarded: unknown[] = []
  const baseDeps: McpDeps = {
    forward: async (envelope) => {
      forwarded.push(envelope)
      return { ok: true, result: {} }
    },
  }
  const list = await processMcpPayload(rpc(1, 'tools/list'), baseDeps)
  const names = (list.body as { result: { tools: { name: string }[] } }).result.tools.map(tool => tool.name)
  assert.equal(names.includes('delegate_task'), false)
  assert.equal(names.includes('task_status'), false)
  assert.equal(names.includes('task_cancel'), false)

  for (const name of ['delegate_task', 'task_status', 'task_cancel']) {
    const denied = await processMcpPayload(callTool(name, { task: 'x', taskId: 'dt-1' }), baseDeps)
    assert.equal(toolJson(denied.body).ok, false)
    assert.equal(toolJson(denied.body).error?.code, 'forbidden')
  }
  assert.equal(forwarded.length, 0)

  const toolkitCalls: unknown[] = []
  const delegatedDeps: McpDeps = {
    ...baseDeps,
    delegation: {
      delegateTask: async (args) => {
        toolkitCalls.push(['delegate', args])
        return { ok: true, result: { taskId: 'dt-1', status: 'running' } }
      },
      taskStatus: async (args) => {
        toolkitCalls.push(['status', args])
        return { ok: false, error: { code: 'task_not_found', message: 'nope' } }
      },
      taskCancel: async (args) => {
        toolkitCalls.push(['cancel', args])
        return { ok: true, result: { taskId: 'dt-1', status: 'cancelled' } }
      },
    } satisfies McpDeps['delegation'],
  }
  const allowedList = await processMcpPayload(rpc(2, 'tools/list'), delegatedDeps)
  const allowedNames = (allowedList.body as { result: { tools: { name: string }[] } }).result.tools.map(tool => tool.name)
  assert.equal(allowedNames.includes('delegate_task'), true)
  assert.equal(allowedNames.includes('task_status'), true)
  assert.equal(allowedNames.includes('task_cancel'), true)

  const ok = await processMcpPayload(callTool('delegate_task', { task: 'do' }), delegatedDeps)
  assert.equal(toolJson(ok.body).ok, true)
  assert.equal(toolJson(ok.body).taskId, 'dt-1')
  const missing = await processMcpPayload(callTool('task_status', { taskId: 'dt-1' }), delegatedDeps)
  assert.equal(toolJson(missing.body).ok, false)
  assert.equal(toolJson(missing.body).error?.code, 'task_not_found')
  const canceled = await processMcpPayload(callTool('task_cancel', { taskId: 'dt-1' }), delegatedDeps)
  assert.equal(toolJson(canceled.body).ok, true)
  assert.deepEqual(toolkitCalls.map(item => (item as string[])[0]), ['delegate', 'status', 'cancel'])

  const readList = await processMcpPayload(rpc(3, 'tools/list'), { ...delegatedDeps, scope: 'read' })
  const readNames = (readList.body as { result: { tools: { name: string }[] } }).result.tools.map(tool => tool.name)
  assert.equal(readNames.includes('task_status'), true)
  assert.equal(readNames.includes('delegate_task'), false)
  assert.equal(readNames.includes('task_cancel'), false)
})

test('本机 /mcp：全局 token 永不接入委派桥；显式 per-run token 才接入', async () => {
  const lookups: string[] = []
  const server = createApiServer({
    machine: {
      resolve: () => ({ ok: true, library: { id: 'lib-1', dir: '/tmp/lib-1' } }),
      invoke: async () => ({ ok: true, result: {} }),
    },
    token: () => 'global-token',
    mcpToken: (token) => (token === 'run-token' ? { scope: 'write' } : null),
    mcpDelegation: (token) => {
      lookups.push(token)
      return {
        delegateTask: async () => ({ ok: true, result: { taskId: 'dt-mcp' } }),
        taskStatus: async () => ({ ok: false, error: { code: 'task_not_found', message: 'nope' } }),
        taskCancel: async () => ({ ok: true, result: { taskId: 'dt-mcp', status: 'cancelled' } }),
      }
    },
  })
  const port = await server.listen(0)
  const post = (token: string, body: unknown): Promise<{ status: number; body: unknown }> =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/mcp',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
            } catch {
              resolve({ status: res.statusCode ?? 0, body: {} })
            }
          })
        },
      )
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })
  try {
    const globalList = await post('global-token', rpc(1, 'tools/list'))
    const globalNames = (globalList.body as { result: { tools: { name: string }[] } }).result.tools.map(tool => tool.name)
    assert.equal(globalNames.includes('delegate_task'), false)
    const globalCall = await post('global-token', callTool('delegate_task', { task: 'x' }))
    assert.equal(toolJson(globalCall.body).ok, false)
    assert.equal(toolJson(globalCall.body).error?.code, 'forbidden')
    assert.equal(lookups.length, 0, '全局 token 不查询委派桥')

    const runList = await post('run-token', rpc(2, 'tools/list'))
    const runNames = (runList.body as { result: { tools: { name: string }[] } }).result.tools.map(tool => tool.name)
    assert.equal(runNames.includes('delegate_task'), true)
    const runCall = await post('run-token', callTool('delegate_task', { task: 'x' }))
    assert.equal(toolJson(runCall.body).ok, true)
    assert.equal(toolJson(runCall.body).taskId, 'dt-mcp')
    assert.equal(lookups.length > 0, true)
    assert.equal(lookups.every(token => token === 'run-token'), true)
  } finally {
    await server.close()
  }
})

test('部分接收竞态：acceptDelivery 按 taskIds 推进，未包含兄弟回退 pending 并以新 generation 补发；不复用已消费 deliveryId', async () => {
  const store = tempStore()
  try {
    const wakes: DelegatedWakePayload[] = []
    const runners = new Map<string, ReturnType<typeof deferred<DelegatedTaskRunResult>>>()
    const service = createDelegationService({
      storePath: store.path,
      now: () => 1000,
      newId: (() => { let n = 0; return () => `dt-race-${++n}` })(),
      sendNotification: (_senderId, payload) => {
        wakes.push(payload)
        return true
      },
      runTask: (task) => {
        const d = deferred<DelegatedTaskRunResult>()
        runners.set(task.id, d)
        return d.promise
      },
    })

    const acpTarget = { ...TARGET, acpInstanceId: 'opencode-acp' }
    await service.delegateTask({ ...CALLER, target: acpTarget }, { task: 'first race task', title: 'Race 1' })
    await service.delegateTask({ ...CALLER, target: acpTarget }, { task: 'second race task', title: 'Race 2' })

    const view1 = (await service.taskStatus(CALLER, { taskId: 'dt-race-1' })).result as {
      parentRunId?: string
      provider?: string
    }
    assert.equal(view1.parentRunId, 'run-1')
    assert.equal(view1.provider, 'opencode-acp')
    assert.equal(
      delegatedTaskStatusView(createDelegatedTask(
        { task: 'plain', title: 'Plain' },
        { ...OWNER, target: TARGET },
        'dt-plain',
        1000,
      )).provider,
      undefined,
    )

    runners.get('dt-race-1')!.resolve({ ok: true, text: 'one' })
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(wakes.length, 1)
    const firstWake = wakes[0]!

    // dt-2 finishes and merges into firstWake.deliveryId before renderer accepts the snapshot with only dt-1.
    runners.get('dt-race-2')!.resolve({ ok: true, text: 'two' })
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(wakes.length, 2)
    assert.equal(wakes[1]!.deliveryId, firstWake.deliveryId)
    assert.deepEqual(wakes[1]!.taskIds, ['dt-race-1', 'dt-race-2'])

    // Bad/empty/unmatched taskIds fail closed and never release siblings.
    const empty = await service.acceptDelivery(OWNER, { deliveryId: firstWake.deliveryId, taskIds: [] })
    assert.equal(empty.ok, false)
    assert.equal(empty.error?.code, 'bad-args')
    const unmatched = await service.acceptDelivery(OWNER, { deliveryId: firstWake.deliveryId, taskIds: ['dt-other'] })
    assert.equal(unmatched.ok, false)
    assert.equal(unmatched.error?.code, 'task_not_found')
    assert.equal(service.tasks().every(task => task.completionDelivery.state === 'claimed'), true)

    // Renderer starts only dt-race-1: dt-race-1 is delivered, dt-race-2 immediately gets a new generation wake.
    const accepted = await service.acceptDelivery(OWNER, {
      deliveryId: firstWake.deliveryId,
      taskIds: ['dt-race-1'],
    })
    assert.equal(accepted.ok, true)
    assert.equal(wakes.length, 3)
    const nextWake = wakes[2]!
    assert.notEqual(nextWake.deliveryId, firstWake.deliveryId)
    assert.equal(nextWake.generation, firstWake.generation + 1)
    assert.deepEqual(nextWake.taskIds, ['dt-race-2'])
    assert.equal(service.tasks().find(task => task.id === 'dt-race-1')?.completionDelivery.state, 'delivered')
    assert.equal(service.tasks().find(task => task.id === 'dt-race-2')?.completionDelivery.state, 'claimed')

    // Re-accepting dt-race-1 is idempotent and does not touch dt-race-2's new delivery.
    const repeated = await service.acceptDelivery(OWNER, {
      deliveryId: firstWake.deliveryId,
      taskIds: ['dt-race-1'],
    })
    assert.equal(repeated.ok, true)
    assert.equal(wakes.length, 3)
    assert.equal(service.tasks().find(task => task.id === 'dt-race-2')?.completionDelivery.deliveryId, nextWake.deliveryId)

    // Pure guard: planDelegatedCompletionDeliveries never reuses a deliveryId already held by an acknowledged task.
    let pureTasks: DelegatedTaskRecord[] = [
      createDelegatedTask({ task: 'a', title: 'A' }, { ...OWNER, target: TARGET }, 'dt-a', 100),
      createDelegatedTask({ task: 'b', title: 'B' }, { ...OWNER, target: TARGET }, 'dt-b', 101),
    ]
    pureTasks = finalizeDelegatedTask(pureTasks, 'dt-a', { status: 'completed', result: 'A' }, 200).tasks
    pureTasks = finalizeDelegatedTask(pureTasks, 'dt-b', { status: 'completed', result: 'B' }, 201).tasks
    const sharedPlan = planDelegatedCompletionDeliveries(pureTasks)[0]!
    pureTasks = claimDelegatedDelivery(pureTasks, sharedPlan, 210).tasks
    pureTasks = acknowledgeDelegatedTask(pureTasks, 'dt-a', 220).tasks
    pureTasks = rejectDelegatedDelivery(pureTasks, sharedPlan.deliveryId, 'not-ready', 'retry', 221).tasks
    const replan = planDelegatedCompletionDeliveries(pureTasks)[0]!
    assert.notEqual(replan.deliveryId, sharedPlan.deliveryId)
    assert.equal(replan.generation, sharedPlan.generation + 1)
    assert.deepEqual(replan.taskIds, ['dt-b'])
  } finally {
    store.cleanup()
  }
})
