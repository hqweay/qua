/**
 * 进度读数（`progressViewOf`）的纯投影：detail 优先、target 回退、坏 target 与缺值。
 *
 * 钉的是三处渲染宿主（块下行／属性面板／表格格）共用的那一份判断：
 * 分数来自哪里、百分比怎么取、什么时候只能是「—」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isProgressRow, progressTextOf, progressViewOf } from '../src/ui/block-ui/progress-value.ts'

test('有 detail：分数取 detail，target 不参与', () => {
  const v = progressViewOf(4, { done: 3, total: 4 }, 8)
  assert.equal(v.unavailable, false)
  assert.equal(v.ratio, 0.75)
  assert.equal(v.done, 3)
  assert.equal(v.total, 4)
  assert.equal(v.pct, 75)
  assert.equal(progressTextOf(v), '3/4 · 75%')
})

test('无 detail 有 target：分数是 value/target', () => {
  const v = progressViewOf(3, undefined, 8)
  assert.equal(v.unavailable, false)
  assert.equal(v.ratio, 0.375)
  assert.equal(v.done, 3)
  assert.equal(v.total, 8)
  // 百分比取整（条宽／文本都吃 pct）；0.375 仍完整保留在 ratio 上
  assert.equal(v.pct, 38)
  assert.equal(progressTextOf(v), '3/8 · 38%')
})

test('target 为 0／负数／NaN：当作没有 target，走裸 ratio', () => {
  for (const bad of [0, -8, Number.NaN]) {
    const v = progressViewOf(0.5, undefined, bad)
    assert.equal(v.unavailable, false)
    assert.equal(v.ratio, 0.5)
    assert.equal(v.done, undefined)
    assert.equal(v.total, undefined)
    assert.equal(v.pct, 50)
    assert.equal(progressTextOf(v), '50%')
  }
})

test('值缺失（或 detail 空域）：unavailable，文本是「—」', () => {
  for (const value of [undefined, null, Number.NaN, '3', Infinity]) {
    const v = progressViewOf(value)
    assert.equal(v.unavailable, true)
    assert.equal(progressTextOf(v), '—')
  }
  const empty = progressViewOf(3, { done: 0, total: 0 }, 8)
  assert.equal(empty.unavailable, true)
  assert.equal(progressTextOf(empty), '—')
})

test('分派：配了目标值的统计行走进度，没配目标的统计仍是裸数', () => {
  const base = { propId: 'drinks', label: '喝水', kind: 'number' as const, cardinality: 'one' as const, value: 3, filled: true }
  // 统计来源写 `_format: undefined`，但配了 target ⇒ 仍要画 3/8
  assert.equal(isProgressRow({ ...base, target: 8 }), true)
  // 没配 target 的统计（如「平均耗时 3.2 天」）不能画成进度，否则会显示 320%
  assert.equal(isProgressRow(base), false)
  // 比率来源（progress 格式）仍走进度，target 不影响
  assert.equal(isProgressRow({ ...base, format: 'progress' }), true)
})
