import test from 'node:test'
import assert from 'node:assert/strict'
import type { CellValue } from '../src/core/sync/cells.ts'
import {
  existenceOf,
  mergeCells,
  mergePurged,
  resolveCell,
  resolveElems,
  type PackCtx,
} from '../src/core/sync/merge.ts'

/** 造一格：`dev` 是写它的设备，`seq` 是它所在包的序号 */
function c(key: string, value: unknown, dev: string, seq: number, wall: number, counter = 0): CellValue {
  return { key, value, v: { hlc: { wall, counter, dev }, seq } }
}

/** 一个游标向量查询器：`ctxs` 是「(dev,seq) → 游标向量」 */
function ctxTable(ctxs: Record<string, PackCtx>) {
  return (dev: string, seq: number): PackCtx | undefined => ctxs[`${dev}:${seq}`]
}

test('顺序编辑不报冲突：B 看到 A 后改，A 的值被遮蔽', () => {
  const a = c('k', 'v1', 'a', 1, 100)
  const b = c('k', 'v2', 'b', 5, 200)
  // B 的包 #5 在生产时已经看到 a 的 #1
  const ctxOf = ctxTable({ 'b:5': { a: 1 } })
  const r = resolveCell([a, b], ctxOf)
  assert.equal(r.winner, b)
  assert.deepEqual(r.conflicts, [], '顺序编辑不是冲突')
})

test('真并发报冲突：两边互不遮蔽，两版都在', () => {
  const a = c('k', 'v1', 'a', 1, 100)
  const b = c('k', 'v2', 'b', 5, 200)
  // 双方生产时都没看到对方的包
  const ctxOf = ctxTable({ 'a:1': {}, 'b:5': {} })
  const r = resolveCell([a, b], ctxOf)
  assert.equal(r.winner, b, 'HLC 大的仍是赢家')
  assert.equal(r.conflicts.length, 2, '但两份都进冲突表 —— 不静默丢')
})

test('时钟偏斜：离线久的设备写得更晚但时钟更慢，因果仍让它赢', () => {
  const a = c('k', 'old', 'a', 1, 5000) // 先写，时钟快
  const b = c('k', 'new', 'b', 9, 1000) // 后写（看到过 a），时钟慢
  const ctxOf = ctxTable({ 'b:9': { a: 1 } })
  const r = resolveCell([a, b], ctxOf)
  // 因果遮蔽先把 a 删掉 ⇒ 只剩 b ⇒ 赢
  assert.equal(r.winner, b, '只比 HLC 会误判 a 赢；因果救了它')
  assert.deepEqual(r.conflicts, [])
})

test('收敛：同一组候选，任意到达顺序得到同一个赢家', () => {
  const a = c('k', 'v1', 'a', 1, 100)
  const b = c('k', 'v2', 'b', 5, 200)
  const d = c('k', 'v3', 'd', 2, 150)
  const ctxOf = ctxTable({ 'a:1': {}, 'b:5': {}, 'd:2': {} })
  const orders = [
    [a, b, d],
    [d, b, a],
    [b, a, d],
    [a, d, b],
  ]
  const winners = orders.map((o) => resolveCell(o, ctxOf).winner)
  for (const w of winners) assert.equal(w, b, '无论顺序，赢家都是 HLC 最大的 b')
})

test('幂等：同一批候选应用两次，结果不变', () => {
  const a = c('k', 'v1', 'a', 1, 100)
  const b = c('k', 'v2', 'b', 5, 200)
  const ctxOf = ctxTable({ 'a:1': {}, 'b:5': {} })
  const once = mergeCells([a], [b], ctxOf)
  // 把赢家当本地，再并一次同一批远端
  const twice = mergeCells([...once.winners.values()], [b], ctxOf)
  assert.deepEqual([...twice.winners.keys()], [...once.winners.keys()])
  assert.equal(twice.winners.get('k'), b)
})

test('重复事件：同一候选重放不放大并发冲突', () => {
  const key = 'b:x#exist'
  const a = c(key, { state: 'deleted' }, 'a', 1, 100)
  const b = c(key, { state: 'present' }, 'b', 5, 200)
  const replayA = { ...a, v: { ...a.v, hlc: { ...a.v.hlc } } }
  const replayB = { ...b, v: { ...b.v, hlc: { ...b.v.hlc } } }
  const ctxOf = ctxTable({ 'a:1': {}, 'b:5': {} })
  const once = mergeCells([], [a, b], ctxOf)
  const carriers = (cells: readonly CellValue[] | undefined) =>
    cells?.map((cell) => `${cell.v.hlc.dev}:${cell.v.seq}`).sort()
  assert.deepEqual(carriers(once.conflicts.get(key)), ['a:1', 'b:5'], '前置：两份并发事件都在')

  const replayCases: CellValue[][] = [
    [a, replayA, b],
    [a, b, replayB],
    [b, replayA, a],
    [b, a, replayB, replayA],
  ]
  for (const replay of replayCases) {
    const replayed = mergeCells([], replay, ctxOf)
    assert.deepEqual(replayed.winners.get(key), once.winners.get(key))
    assert.deepEqual(
      carriers(replayed.conflicts.get(key)),
      carriers(once.conflicts.get(key)),
      '同一载体重放不能变成额外冲突版本',
    )
  }
})

test('传递：D 先收 w 后收 v 与先收 v 后收 w 得到同一状态', () => {
  const v = c('k', 'v', 'a', 1, 100)
  const w = c('k', 'w', 'b', 5, 200)
  const ctxOf = ctxTable({ 'a:1': {}, 'b:5': { a: 1 } })
  // 先 w 后 v
  const s1 = mergeCells([], [w], ctxOf)
  const s2 = mergeCells([...s1.winners.values()], [v], ctxOf)
  // 先 v 后 w
  const t1 = mergeCells([], [v], ctxOf)
  const t2 = mergeCells([...t1.winners.values()], [w], ctxOf)
  assert.equal(s2.winners.get('k'), t2.winners.get('k'))
  assert.equal(s2.winners.get('k'), w)
})

test('找不到 ctx 时保守处理：报冲突而不是静默丢', () => {
  const a = c('k', 'v1', 'a', 1, 100)
  const b = c('k', 'v2', 'b', 5, 200)
  const r = resolveCell([a, b], () => undefined)
  assert.equal(r.conflicts.length, 2, 'ctx 缺失 ⇒ 不敢判遮蔽 ⇒ 报冲突')
})

test('purge 单调：任何写入都不能让已清除的 id 复活', () => {
  const purged = mergePurged(new Set(['x']), [])
  const after = mergePurged(purged, ['x', 'y'])
  assert.deepEqual([...after].sort(), ['x', 'y'])
  // exist 判定里 purge 优先于 LWW
  assert.equal(existenceOf('x', after, 'present'), 'purged', '哪怕 LWW 说 present，purge 也不翻案')
  assert.equal(existenceOf('z', after, 'deleted'), 'deleted')
  assert.equal(existenceOf('z', after, undefined), 'present')
})

test('元素格：各加各的元素两存；同元素一加一删才冲突', () => {
  const addX = c('b:1#tag:x', { present: true, ord: 'a1' }, 'a', 1, 100)
  const addY = c('b:1#tag:y', { present: true, ord: 'a2' }, 'b', 2, 110)
  const ctxOf = ctxTable({ 'a:1': {}, 'b:2': {} })
  const r = resolveElems([addX, addY], ctxOf)
  assert.equal(r.size, 2, '两个不同的格，各自独立')
  assert.equal(r.get('b:1#tag:x')!.winner, addX)
  assert.equal(r.get('b:1#tag:y')!.winner, addY)

  // 同一个元素：A 加、B 删 —— 这才是同一个格的真并发
  const add = c('b:1#tag:x', { present: true, ord: 'a1' }, 'a', 1, 100)
  const del = c('b:1#tag:x', { present: false, ord: 'a1' }, 'b', 2, 110)
  const both = resolveElems([add, del], ctxTable({ 'a:1': {}, 'b:2': {} }))
  assert.equal(both.get('b:1#tag:x')!.conflicts.length, 2)
})
