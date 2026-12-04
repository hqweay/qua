/**
 * **有界并发**：上限、顺序、失败隔离三条判据。
 *
 * 这三条都是「改一行就静默坏」的形状：去掉上限不会报错（只是被限流），
 * 按完成序返回不会报错（只是拼出乱序数据），失败中断其余不会报错
 * （只是少传几块）。所以要专门钉。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mapBounded, mapBoundedStrict } from '../electron/sync/bounded.ts'

/** 一个能观测「同时在飞几个」的任务：进入时 +1，退出时 -1 */
function tracker() {
  const state = { live: 0, peak: 0 }
  const run = async (ms: number) => {
    state.live++
    state.peak = Math.max(state.peak, state.live)
    await new Promise<void>((r) => setTimeout(r, ms))
    state.live--
  }
  return { state, run }
}

test('并发不超过上限', async () => {
  const { state, run } = tracker()
  await mapBounded([5, 5, 5, 5, 5, 5, 5, 5, 5, 5], 3, () => run(5))
  assert.ok(state.peak <= 3, `峰值并发 ${state.peak} 超过了上限 3`)
})

test('并发用满上限（不是退化成串行）', async () => {
  const { state, run } = tracker()
  await mapBounded([10, 10, 10, 10], 4, () => run(10))
  assert.equal(state.peak, 4, '应同时跑满 4 个')
})

test('结果按输入顺序返回，不按完成顺序', async () => {
  // 第一个最慢、后面的快：完成序与输入序相反
  const out = await mapBounded([30, 20, 10, 1], 4, async (ms) => {
    await new Promise<void>((r) => setTimeout(r, ms))
    return ms
  })
  assert.deepEqual(
    out.map((r) => (r.ok ? r.value : null)),
    [30, 20, 10, 1],
  )
})

test('一个失败不取消其余（失败项单独标记）', async () => {
  const out = await mapBounded([1, 2, 3, 4], 2, async (n) => {
    if (n === 2) throw new Error('boom')
    return n
  })
  assert.equal(out[0]!.ok, true)
  assert.equal(out[1]!.ok, false)
  assert.equal(out[2]!.ok, true)
  assert.equal(out[3]!.ok, true)
})

test('严格版：任一失败就整体抛错', async () => {
  await assert.rejects(
    () => mapBoundedStrict([1, 2, 3], 2, async (n) => {
      if (n === 2) throw new Error('boom')
      return n
    }),
    /boom/,
  )
})

test('严格版：全部成功时返回按序的值数组', async () => {
  assert.deepEqual(await mapBoundedStrict([3, 2, 1], 2, async (n) => n * 2), [6, 4, 2])
})

test('空输入返回空数组（不挂起）', async () => {
  assert.deepEqual(await mapBounded([], 4, async () => 1), [])
})

test('上限小于 1 时按 1 处理（不静默挂起）', async () => {
  const { state, run } = tracker()
  await mapBounded([5, 5], 0, () => run(5))
  assert.equal(state.peak, 1)
})
