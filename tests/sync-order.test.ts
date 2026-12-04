/**
 * **结构序**（`orderBlockIds`）：首同步/快照拆包时，收端造块要求父先到。
 *
 * 三条判据都是真踩过的形状：
 *   ① 子块 id 可能小于父块（先建块、后建页、再搬进去）——按 id 序会先发子；
 *   ② 父已清除的孤儿：装载口径把它当顶层，所以它的子树也要父先于子；
 *   ③ 环（A 的父是 B、B 的父是 A）：不丢不重，按 id 当顶层补在末尾。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { orderBlockIds } from '../src/core/storage/sync-order.ts'

test('子 id 小于父：父仍排在子之前', () => {
  const order = orderBlockIds([
    { id: 'z', parent: null },
    { id: 'a', parent: 'z' },
    { id: 'b', parent: null },
  ])
  assert.deepEqual(order, ['b', 'z', 'a'], '同层按 id，子树父先于子')
})

test('孤儿（父已清除）当顶层：子树仍父先于子', () => {
  const order = orderBlockIds([
    { id: 'root', parent: null },
    { id: 'm', parent: 'gone' },
    { id: 'a', parent: 'm' },
  ])
  assert.equal(order.length, 3)
  assert.ok(order.indexOf('m') < order.indexOf('a'), '孤儿不是「被丢掉」，是当顶层并带出子树')
})

test('环：不丢不重，按 id 当顶层补在末尾', () => {
  const rows = [
    { id: 'root', parent: null },
    { id: 'n', parent: 'm' },
    { id: 'm', parent: 'n' },
  ]
  const order = orderBlockIds(rows)
  assert.equal(order.length, rows.length, '每个 id 恰好出现一次')
  assert.deepEqual(new Set(order), new Set(rows.map((r) => r.id)))
  assert.equal(order[0], 'root')
  assert.deepEqual(order.slice(1).sort(), ['m', 'n'])
})

test('深链：子永远在父之后', () => {
  const rows = [
    { id: 'd', parent: 'c' },
    { id: 'c', parent: 'b' },
    { id: 'b', parent: 'a' },
    { id: 'a', parent: null },
  ]
  assert.deepEqual(orderBlockIds(rows), ['a', 'b', 'c', 'd'])
})
