import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import {
  DELEGATED_TASK_ACTIVE_MAX,
  acknowledgeDelegatedTask,
  activeDelegatedTaskCount,
  canDelegateTask,
  cancelDelegatedTask,
  childDelegationMcpScope,
  createDelegatedTask,
  delegateOwnerMatches,
  delegatedTaskStatusView,
  finalizeDelegatedTask,
  markDelegatedTaskNotified,
  normalizeDelegatedTasksSnapshot,
  planDelegatedCompletionDelivery,
  recoverDelegatedTasks,
  validateDelegatedTaskInput,
  type DelegatedTaskRecord,
} from '../src/core/ai/delegation.ts'
import { createDelegationService, type DelegatedTaskNotification, type DelegatedTaskRunResult } from '../electron/ai/delegation.ts'
import { MCP_TOOLS, processMcpPayload, type McpDeps, type McpReplyLike } from '../electron/mcp.ts'
import { createApiServer } from '../electron/api-server.ts'

const OWNER = { sessionId: 'session-1', libraryId: 'library-1', senderId: 11 }
const TARGET = {
  configId: 'cfg-1',
  baseUrl: 'http://127.0.0.1:1',
  model: 'm',
  scope: 'write' as const,
  proposal: false,
}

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

test('委派纯状态：入参校验、最多 5 并发、终态一次、去重通知、取消不通知、归属隔离、恢复', () => {
  assert.equal(validateDelegatedTaskInput({ task: '' }).ok, false)
  assert.equal(validateDelegatedTaskInput({ task: 'x', title: 1 }).ok, false)
  assert.equal(validateDelegatedTaskInput({ task: 'x'.repeat(20_001) }).ok, false)
  const parsed = validateDelegatedTaskInput({ task: '  first line\nsecond line  ' })
  assert.deepEqual(parsed, { ok: true, value: { task: 'first line\nsecond line', title: 'first line' } })

  let tasks: DelegatedTaskRecord[] = []
  for (let i = 0; i < DELEGATED_TASK_ACTIVE_MAX; i += 1) {
    tasks.push(createDelegatedTask({ task: `task ${i}`, title: `T${i}` }, OWNER, `dt-${i}`, 100 + i))
  }
  assert.equal(activeDelegatedTaskCount(tasks), 5)
  assert.equal(canDelegateTask(tasks), false)
  assert.equal(canDelegateTask(tasks.slice(0, 4)), true)

  const first = tasks[0]!
  assert.equal(delegateOwnerMatches(first, OWNER), true)
  assert.equal(delegateOwnerMatches(first, { ...OWNER, sessionId: 'other' }), false)
  assert.equal(delegateOwnerMatches(first, { ...OWNER, libraryId: 'other' }), false)
  assert.equal(delegateOwnerMatches(first, { ...OWNER, senderId: 99 }), false)

  const completed = finalizeDelegatedTask(tasks, first.id, { status: 'completed', result: 'done' }, 200)
  assert.equal(completed.changed, true)
  tasks = completed.tasks
  assert.equal(completed.task?.status, 'completed')
  assert.equal(completed.task?.result, 'done')
  assert.equal(completed.task?.completionDelivery.state, 'pending')
  // 终态之后重复完成不覆盖结果
  const again = finalizeDelegatedTask(tasks, first.id, { status: 'failed', error: 'late' }, 201)
  assert.equal(again.changed, false)
  assert.equal(again.task?.result, 'done')

  const plans = planDelegatedCompletionDelivery(tasks)
  assert.deepEqual(plans.map(plan => plan.taskId), ['dt-0'])
  assert.match(plans[0]!.text, /task_status with taskId dt-0/)
  const notified = markDelegatedTaskNotified(tasks, first.id, 210)
  assert.equal(notified.changed, true)
  tasks = notified.tasks
  assert.equal(planDelegatedCompletionDelivery(tasks).length, 0, '通知发出后不再重复计划')
  assert.equal(markDelegatedTaskNotified(tasks, first.id, 211).changed, false)

  const acknowledged = acknowledgeDelegatedTask(tasks, first.id, 220)
  assert.equal(acknowledged.changed, true)
  tasks = acknowledged.tasks
  assert.equal(tasks[0]!.completionDelivery.state, 'acknowledged')
  assert.equal(acknowledgeDelegatedTask(tasks, first.id, 221).changed, false)
  assert.equal(delegatedTaskStatusView(tasks[0]!).workState, 'result_available')
  assert.equal(delegatedTaskStatusView(tasks[0]!).summary, 'done')

  const canceled = cancelDelegatedTask(tasks, 'dt-1', 230)
  assert.equal(canceled.changed, true)
  tasks = canceled.tasks
  assert.equal(canceled.task?.status, 'cancelled')
  assert.equal(canceled.task?.completionDelivery.state, 'disposed')
  assert.equal(planDelegatedCompletionDelivery(tasks).some(plan => plan.taskId === 'dt-1'), false)
  // 终态任务不能再取消改写结果
  assert.equal(cancelDelegatedTask(tasks, first.id, 231).changed, false)

  const recovered = recoverDelegatedTasks(tasks, 300)
  assert.equal(recovered.changed, true)
  tasks = recovered.tasks
  const interrupted = tasks.find(task => task.id === 'dt-2')!
  assert.equal(interrupted.status, 'interrupted')
  assert.equal(interrupted.error, 'interrupted')
  assert.equal(interrupted.owner.senderId, undefined)
  assert.equal(planDelegatedCompletionDelivery(tasks).some(plan => plan.taskId === 'dt-2'), true)
  assert.equal(tasks.find(task => task.id === 'dt-0')?.result, 'done', '已完成结果跨恢复保留')

  // 规范化：坏条目丢弃，好条目保留
  const normalized = normalizeDelegatedTasksSnapshot({ version: 1, tasks: [tasks[0], { id: '' }, null] })
  assert.equal(normalized.length, 1)
  assert.equal(normalized[0]!.id, 'dt-0')
})

test('子会话权限不提升：需同意/只读父会话的子会话只能读工具', () => {
  assert.equal(childDelegationMcpScope({ scope: 'write', proposal: true }), 'read')
  assert.equal(childDelegationMcpScope({ scope: 'read', proposal: false }), 'read')
  assert.equal(childDelegationMcpScope({ scope: 'write', proposal: false }), 'write')
})

test('委派服务：显式允许 + 原子归属 + 5 并发 + 完成通知去重 + 取消 + 重启恢复', async () => {
  const store = tempStore()
  try {
    const notifications: { senderId: number; payload: DelegatedTaskNotification }[] = []
    const runners = new Map<string, ReturnType<typeof deferred<DelegatedTaskRunResult>>>()
    let sendOk = true
    const service = createDelegationService({
      storePath: store.path,
      now: () => 1000,
      newId: (() => {
        let n = 0
        return () => `dt-test-${++n}`
      })(),
      sendNotification: (senderId, payload) => {
        if (!sendOk) return false
        notifications.push({ senderId, payload })
        return true
      },
      runTask: (task) => {
        const d = deferred<DelegatedTaskRunResult>()
        runners.set(task.id, d)
        return d.promise
      },
    })

    const denied = await service.delegateTask(
      { ...OWNER, delegation: false, target: TARGET },
      { task: 'x' },
    )
    assert.equal(denied.ok, false)
    assert.equal(denied.error?.code, 'forbidden')

    for (let i = 0; i < DELEGATED_TASK_ACTIVE_MAX; i += 1) {
      const created = await service.delegateTask(
        { ...OWNER, delegation: true, target: TARGET },
        { task: `task ${i}`, title: `T${i}` },
      )
      assert.equal(created.ok, true)
      assert.equal((created.result as { status: string }).status, 'running')
    }
    const limit = await service.delegateTask(
      { ...OWNER, delegation: true, target: TARGET },
      { task: 'overflow' },
    )
    assert.equal(limit.ok, false)
    assert.equal(limit.error?.code, 'too_many_tasks')

    // 他人会话/库/窗口读不到也取消不了
    for (const caller of [
      { ...OWNER, sessionId: 'other', delegation: true, target: TARGET },
      { ...OWNER, libraryId: 'other', delegation: true, target: TARGET },
      { ...OWNER, senderId: 99, delegation: true, target: TARGET },
    ]) {
      const read = await service.taskStatus(caller, { taskId: 'dt-test-1' })
      assert.equal(read.ok, false)
      assert.equal(read.error?.code, 'task_not_found')
      assert.equal(JSON.stringify(read).includes('T0'), false, '不向无关实例泄漏任务内容')
    }

    // 完成 → 结果落盘 + 通知一次
    runners.get('dt-test-1')!.resolve({ ok: true, text: 'result one' })
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0]!.payload.taskId, 'dt-test-1')
    assert.equal(notifications[0]!.payload.status, 'completed')

    const readDone = await service.taskStatus({ ...OWNER, delegation: true, target: TARGET }, { taskId: 'dt-test-1' })
    assert.equal(readDone.ok, true)
    const view = readDone.result as { status: string; workState: string; summary: string }
    assert.equal(view.status, 'completed')
    assert.equal(view.workState, 'result_available')
    assert.equal(view.summary, 'result one')
    // 读取即确认通知；已确认任务不会重发
    const before = notifications.length
    assert.equal(before, 1)
    sendOk = false

    // 取消：立即终结、不通知；迟到 runner 结果不覆盖
    const canceled = await service.taskCancel({ ...OWNER, delegation: true, target: TARGET }, { taskId: 'dt-test-2' })
    assert.equal(canceled.ok, true)
    assert.equal((canceled.result as { status: string }).status, 'cancelled')
    runners.get('dt-test-2')!.resolve({ ok: true, text: 'late result' })
    await Promise.resolve()
    await Promise.resolve()
    const readCanceled = await service.taskStatus({ ...OWNER, delegation: true, target: TARGET }, { taskId: 'dt-test-2' })
    assert.equal((readCanceled.result as { status: string }).status, 'cancelled')
    assert.equal((readCanceled.result as { summary: string | null }).summary, null)
    assert.equal(notifications.some(item => item.payload.taskId === 'dt-test-2'), false)

    // 失败任务保留明确错误
    runners.get('dt-test-3')!.resolve({ ok: false, reason: 'network' })
    await Promise.resolve()
    await Promise.resolve()
    const failed = await service.taskStatus({ ...OWNER, delegation: true, target: TARGET }, { taskId: 'dt-test-3' })
    assert.equal((failed.result as { status: string; error: string }).status, 'failed')
    assert.equal((failed.result as { error: string }).error, 'network')

    // 重启恢复：运行中任务变 interrupted，发送失败保持 pending，下一次绑定只发一次
    const pendingStore = tempStore()
    try {
      const firstService = createDelegationService({
        storePath: pendingStore.path,
        now: () => 2000,
        newId: () => 'dt-recover-1',
        runTask: () => new Promise(() => {}),
      })
      await firstService.delegateTask({ ...OWNER, delegation: true, target: TARGET }, { task: 'recover me' })
      const restarted: DelegatedTaskNotification[] = []
      let allowSend = false
      const second = createDelegationService({
        storePath: pendingStore.path,
        now: () => 2100,
        runTask: async () => ({ ok: true, text: 'unused' }),
        sendNotification: (_senderId, payload) => {
          if (!allowSend) return false
          restarted.push(payload)
          return true
        },
      })
      assert.equal(second.recover(), true)
      assert.equal(second.tasks()[0]!.status, 'interrupted')
      assert.equal(second.deliverPending({ ...OWNER, senderId: 22 }), 0)
      allowSend = true
      assert.equal(second.deliverPending({ ...OWNER, senderId: 22 }), 1)
      assert.equal(restarted.length, 1)
      assert.equal(restarted[0]!.status, 'interrupted')
      assert.equal(second.deliverPending({ ...OWNER, senderId: 22 }), 0, '已通知任务不重复发送')
      const third = createDelegationService({
        storePath: pendingStore.path,
        now: () => 2200,
        runTask: async () => ({ ok: true, text: 'unused' }),
        sendNotification: (_senderId, payload) => {
          restarted.push(payload)
          return true
        },
      })
      assert.equal(third.deliverPending({ ...OWNER, senderId: 33 }), 0, '持久化去重跨重启生效')
      assert.equal(restarted.length, 1)
      assert.equal(readFileSync(pendingStore.path, 'utf8').includes('dt-recover-1'), true)
    } finally {
      pendingStore.cleanup()
    }
  } finally {
    store.cleanup()
  }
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
    forward: async (): Promise<McpReplyLike> => ({ ok: true, result: {} }),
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
