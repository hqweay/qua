/**
 * 中心页签导航的落点判据：钉住页签不换内容，目标另开/切到已有页签。
 *
 * 断言口径：`centerNavPlan` 的四种组合（块/表面 × 钉住/未钉住）与同一视图身份；
 * 装配层 `setActiveId` 只按这一个判据分流，不逐个入口打补丁。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { centerNavPlan, reorderTabIds, sameCenterView } from '../src/core/views/tabs.ts'

const block = (activeId: string, feed: boolean, pinned: boolean) => ({ kind: 'block' as const, activeId, feed, pinned })

test('未钉住的块页签：导航仍在当前页签里换内容（维持原有语义）', () => {
  assert.equal(centerNavPlan(block('page-a', false, false), { id: 'page-b', feed: false }), 'current')
  assert.equal(centerNavPlan(block('today', false, false), { id: 'today', feed: true }), 'current')
})

test('钉住的块页签导航到别的块/页面/日记形态：原页签不动，判 fork 另开或切到已有页签', () => {
  assert.equal(centerNavPlan(block('page-a', false, true), { id: 'page-b', feed: false }), 'fork')
  assert.equal(centerNavPlan(block('page-a', false, true), { id: 'page-a-child', feed: false }), 'fork')
  assert.equal(centerNavPlan(block('today', true, true), { id: 'today', feed: false }), 'fork', '日记流 ↔ 单日是两种视图形态')
  assert.equal(centerNavPlan(block('today', false, true), { id: 'today', feed: true }), 'fork')
})

test('钉住的块页签导航到它自己：同块刷新/定位留在原页签，不无谓另开 tab', () => {
  assert.equal(centerNavPlan(block('page-a', false, true), { id: 'page-a', feed: false }), 'current')
  assert.equal(centerNavPlan(block('today', true, true), { id: 'today', feed: true }), 'current')
})

test('表面页签：未钉住沿用先摘掉再落到相邻页签；钉住则不摘不换，判 fork', () => {
  assert.equal(centerNavPlan({ kind: 'surface', pinned: false }, { id: 'page-a', feed: false }), 'detach')
  assert.equal(centerNavPlan({ kind: 'surface', pinned: true }, { id: 'page-a', feed: false }), 'fork')
})

test('同一视图身份只看（块 id，日记流形态）：id 相同但 feed 不同不算同一个视图', () => {
  assert.equal(sameCenterView({ id: 'a' }, { id: 'a', feed: false }), true)
  assert.equal(sameCenterView({ id: 'a', feed: true }, { id: 'a' }), false)
  assert.equal(sameCenterView({ id: 'a', feed: true }, { id: 'a', feed: true }), true)
  assert.equal(sameCenterView({ id: 'a' }, { id: 'b' }), false)
})

test('页签拖动排序：before/after 重排为新数组，不改输入、不丢不重', () => {
  const ids = ['a', 'b', 'c', 'd']
  assert.deepEqual(reorderTabIds(ids, 'd', 'b', 'before'), ['a', 'd', 'b', 'c'])
  assert.deepEqual(reorderTabIds(ids, 'a', 'c', 'after'), ['b', 'c', 'a', 'd'])
  assert.deepEqual(reorderTabIds(ids, 'b', 'a', 'after'), ['a', 'b', 'c', 'd'], '原位移动保持原序')
  assert.deepEqual(ids, ['a', 'b', 'c', 'd'], '输入数组不被修改')
})

test('页签拖动排序：拖到自己或目标/源缺失时原顺序不变', () => {
  const ids = ['a', 'b', 'c']
  assert.deepEqual(reorderTabIds(ids, 'b', 'b', 'before'), ids)
  assert.deepEqual(reorderTabIds(ids, 'gone', 'a', 'before'), ids)
  assert.deepEqual(reorderTabIds(ids, 'a', 'gone', 'after'), ids)
})
