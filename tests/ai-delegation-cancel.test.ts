import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDelegationService } from '../electron/ai/delegation.ts'
import type { DelegatedTaskRunResult } from '../electron/ai/delegation.ts'
import type { DelegatedTaskTarget } from '../src/core/ai/delegation.ts'

const TARGET: DelegatedTaskTarget = {
  configId: 'cfg', baseUrl: 'OpenCode CLI', model: 'opencode/m', agent: 'opencode',
  scope: 'write', proposal: false,
}
const OWNER = { sessionId: 's1', libraryId: 'lib-1', senderId: 7 }
const CALLER = { ...OWNER, delegation: true, target: TARGET, runId: 'run-1' }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

test('渲染层停止委派任务：仅原会话/原库/原窗口能取消运行中任务，复用既有取消状态机', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-subagent-cancel-'))
  const store = join(dir, 'tasks.json')
  try {
    const runners = new Map<string, ReturnType<typeof deferred<DelegatedTaskRunResult>>>()
    const service = createDelegationService({
      storePath: store,
      now: () => 1_000,
      newId: (() => { let n = 0; return () => `dt-${++n}` })(),
      runTask: (task) => {
        const d = deferred<DelegatedTaskRunResult>()
        runners.set(task.id, d)
        return d.promise
      },
    })
    await service.delegateTask(CALLER, { task: '整理目录' })
    const running = await service.listTasks(OWNER)
    const list = (running.result as { tasks: Array<{ taskId: string; model?: string; task?: string }> }).tasks
    assert.equal(list.length, 1)
    // 状态视图补齐真实 target.model 与原文，供面板展示（不造字段：来自任务记录）
    assert.equal(list[0]!.model, 'opencode/m')
    assert.equal(list[0]!.task, '整理目录')

    const wrongSession = await service.cancelTask({ ...OWNER, sessionId: 's2' }, { taskId: 'dt-1' })
    assert.equal(wrongSession.ok, false)
    const wrongLibrary = await service.cancelTask({ ...OWNER, libraryId: 'lib-2' }, { taskId: 'dt-1' })
    assert.equal(wrongLibrary.ok, false)
    const wrongSender = await service.cancelTask({ ...OWNER, senderId: 8 }, { taskId: 'dt-1' })
    assert.equal(wrongSender.ok, false)
    // 以上都不应取消
    const still = await service.listTasks(OWNER)
    assert.equal((still.result as { tasks: Array<{ status: string }> }).tasks[0]!.status, 'running')

    const canceled = await service.cancelTask(OWNER, { taskId: 'dt-1' })
    assert.equal(canceled.ok, true)
    assert.deepEqual(canceled.result, { taskId: 'dt-1', status: 'cancelled' })
    const after = await service.listTasks(OWNER)
    const view = (after.result as { tasks: Array<{ status: string; summary: string | null }> }).tasks[0]!
    assert.equal(view.status, 'cancelled')
    assert.equal(view.summary, null)

    // 迟到 runner 结果不覆盖终态
    runners.get('dt-1')!.resolve({ ok: true, text: 'late' })
    await Promise.resolve()
    await Promise.resolve()
    const final = await service.listTasks(OWNER)
    assert.equal((final.result as { tasks: Array<{ status: string; summary: string | null }> }).tasks[0]!.status, 'cancelled')
    assert.equal((final.result as { tasks: Array<{ summary: string | null }> }).tasks[0]!.summary, null)

    // 已终态再次取消幂等返回原状态
    const again = await service.cancelTask(OWNER, { taskId: 'dt-1' })
    assert.deepEqual(again.result, { taskId: 'dt-1', status: 'cancelled' })
    // 参数非法
    const bad = await service.cancelTask(OWNER, {})
    assert.equal(bad.ok, false)

    // 主进程/预加载/适配器只暴露窄取消 IPC；服务导出取消方法
    const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8')
    const preload = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf8')
    const adapter = readFileSync(new URL('../src/core/storage/ipc-adapter.ts', import.meta.url), 'utf8')
    const wiring = readFileSync(new URL('../src/app/wiring/ai-batch.ts', import.meta.url), 'utf8')
    const bridge = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
    assert.match(main, /qua:ai\/delegation\/cancel[\s\S]*?delegationService\.cancelTask\(caller, raw\)/, '主进程取消 handler 走 owner 校验后的 cancelTask')
    assert.match(preload, /aiDelegationCancel:[\s\S]*?qua:ai\/delegation\/cancel/, 'preload 暴露取消方法')
    assert.match(adapter, /aiDelegationCancel\?\(info: \{ taskId: string; sessionId: string; libraryId: string \}\)/, '桥接类型允许取消')
    assert.match(wiring, /cancelDelegatedTask: async taskId =>[\s\S]*?d\.cancelDelegatedTask\(\{ taskId, sessionId, libraryId \}\)/, '装配层按当前会话/库传取消')
    assert.match(bridge, /cancelDelegatedTask: async info =>[\s\S]*?aiDelegationCancel/, '渲染桥把取消窄请求转给主进程')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('委派任务列表存储文件不含凭据也能重建视图', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-subagent-store-'))
  const store = join(dir, 'tasks.json')
  try {
    writeFileSync(store, JSON.stringify({
      version: 1,
      tasks: [{
        id: 'dt-file', childSessionId: 'child-dt-file', title: '文件任务', task: '读取结果',
        owner: { sessionId: 's1', libraryId: 'lib-1' },
        parentRunId: 'run-1', target: TARGET, status: 'completed', result: '已完成',
        error: null, createdAt: 100, startedAt: 100, completedAt: 300, updatedAt: 300,
        completionDelivery: { state: 'acknowledged', generation: 0 },
      }],
    }))
    const service = createDelegationService({
      storePath: store,
      runTask: async () => ({ ok: true, text: '' }),
    })
    const reply = await service.listTasks(OWNER)
    const task = (reply.result as { tasks: Array<{ status: string; model?: string; summary: string | null }> }).tasks[0]!
    assert.equal(task.status, 'completed')
    assert.equal(task.model, 'opencode/m')
    assert.equal(task.summary, '已完成')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
