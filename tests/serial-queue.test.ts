/**
 * **串行队列合同**（`core/storage/queue.ts`，四层存储共用）：入队严格串行、
 * `settle` 等到静止而不是调用时刻的那一截、前批失败不堵后批。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSerialQueue } from '../src/core/storage/queue.ts'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

test('严格串行：后入队的快批也不能越过先入队的慢批', async () => {
  const q = createSerialQueue()
  const gate = deferred()
  const order: string[] = []
  const slow = q.run(async () => {
    order.push('slow-start')
    await gate.promise
    order.push('slow-end')
    return 'slow'
  })
  const fast = q.run(async () => {
    order.push('fast')
    return 'fast'
  })
  gate.resolve()
  assert.equal(await slow, 'slow')
  assert.equal(await fast, 'fast')
  assert.deepEqual(order, ['slow-start', 'slow-end', 'fast'])
})

test('settle 等静止：等待期间在微任务里才入队的批次也等到', async () => {
  const q = createSerialQueue()
  const gate = deferred()
  let secondDone = false
  let settleReturned = false
  void q.run(async () => {
    await gate.promise
  })
  const settling = q.settle().then(() => {
    settleReturned = true
  })
  // 装配层 `Promise.resolve().then(persist)` 的形状：settle 调用后才真正入队
  queueMicrotask(() => {
    void q.run(async () => {
      secondDone = true
    })
  })
  gate.resolve()
  await settling
  assert.equal(secondDone, true, 'settle 返回时微任务里入队的那批还没跑完')
  assert.equal(settleReturned, true)
})

test('空队列与已排空的队列 settle 立即返回', async () => {
  const q = createSerialQueue()
  await q.settle()
  await q.run(async () => 'x')
  await q.settle()
})

test('前批失败不堵后批：失败如实抛给该批的调用方，后批照常跑', async () => {
  const q = createSerialQueue()
  const first = q.run(async () => {
    throw new Error('boom')
  })
  const second = q.run(async () => 'second')
  await assert.rejects(first, /boom/)
  assert.equal(await second, 'second')
  await q.settle()
})
