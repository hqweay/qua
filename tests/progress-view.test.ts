/**
 * 进度读数（`progressViewOf`）的纯投影：detail 优先、target 回退、坏 target 与缺值。
 *
 * 钉的是三处渲染宿主（块下行／属性面板／表格格）共用的那一份判断：
 * 分数来自哪里、百分比怎么取、什么时候只能是「—」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DOTS_MAX, dotsViewOf, isProgressRow, progressStyleOf, progressTextOf, progressViewOf, ringGeometryOf } from '../src/ui/block-ui/progress-value.ts'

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

test('画法路由：格式值决定条/环/点阵，无目标无格式是裸数', () => {
  const base = { propId: 'p', label: 'P', kind: 'number' as const, cardinality: 'one' as const, value: 3, filled: true }
  assert.equal(progressStyleOf({ ...base, format: 'ring' }), 'ring')
  assert.equal(progressStyleOf({ ...base, format: 'dots' }), 'dots')
  assert.equal(progressStyleOf({ ...base, format: 'progress' }), 'progress')
  assert.equal(progressStyleOf({ ...base, target: 8 }), 'progress') // 配了目标没选画法⇒条
  assert.equal(progressStyleOf(base), undefined)
  // isProgressRow 三种画法都认
  assert.equal(isProgressRow({ ...base, format: 'ring' }), true)
  assert.equal(isProgressRow({ ...base, format: 'dots' }), true)
})

test('点阵：亮几个数几个；超额全亮；大目标降级成条', () => {
  const v3 = progressViewOf(3, undefined, 8)
  assert.deepEqual(dotsViewOf(v3), { on: 3, total: 8, fallback: false })
  const over = progressViewOf(10, undefined, 8)
  assert.deepEqual(dotsViewOf(over), { on: 8, total: 8, fallback: false }) // 超额全亮，同条的满格
  const big = progressViewOf(3, undefined, DOTS_MAX + 1)
  assert.equal(dotsViewOf(big).fallback, true) // 目标太大⇒降级
  assert.deepEqual(dotsViewOf(progressViewOf(undefined)), { on: 0, total: 0, fallback: false })
})

test('环几何：空态空环、满值满环、超额也满环（与条同口径）', () => {
  const r = 8.5
  const c = 2 * Math.PI * r
  const empty = ringGeometryOf(progressViewOf(undefined), r)
  assert.equal(empty.dash, `0.00 ${c.toFixed(2)}`)
  assert.equal(empty.arc, 0, '空态弧长为零（渲染层据此藏前景弧，防 round 线帽画出假点）')
  const full = ringGeometryOf(progressViewOf(10, undefined, 8), r) // 超额⇒ratio 夹到 1
  assert.equal(full.dash, `${c.toFixed(2)} 0.00`)
  const half = ringGeometryOf(progressViewOf(0.5), r)
  assert.equal(half.dash, `${(c / 2).toFixed(2)} ${(c / 2).toFixed(2)}`)
})
