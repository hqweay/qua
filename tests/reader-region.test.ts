/**
 * 区域框选的几何：指针拖动 → 页内归一化矩形。
 *
 * 钉住四件事：正向/反向拖同解、越界被夹到页内、过小拒绝、页面偏移参与换算。
 * 这些是「画出页外高亮」与「误摘一个点」的唯一防线——模型侧的 `_cite` 形状
 * 只校验有限/非零/非负，不校验 `x+w <= 1`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isCiteValue } from '../src/core/index.ts'
import { regionRectOf } from '../src/view/reader/region.ts'

const PAGE = { left: 100, top: 50, width: 200, height: 400 }

function near(actual: number, expected: number, message: string): void {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} ≠ ${expected}`)
}

test('区域框选：正向拖与反向拖得到同一个矩形', () => {
  const forward = regionRectOf(120, 70, 220, 270, PAGE)
  const backward = regionRectOf(220, 270, 120, 70, PAGE)
  assert.ok(forward && backward)
  for (const key of ['x', 'y', 'w', 'h'] as const) near(forward[key], backward[key], key)
  near(forward.x, 0.1, 'x')
  near(forward.y, 0.05, 'y')
  near(forward.w, 0.5, 'w')
  near(forward.h, 0.5, 'h')
})

test('区域框选：越界夹到页内，结果能被 `_cite` 接受且不溢出', () => {
  const rect = regionRectOf(0, 0, 999, 999, PAGE)
  assert.ok(rect)
  near(rect.x, 0, 'x')
  near(rect.y, 0, 'y')
  near(rect.w, 1, 'w')
  near(rect.h, 1, 'h')
  assert.ok(isCiteValue({ block: 'b1', locator: { kind: 'pdf', spans: [{ page: 1, rects: [rect] }] } }))
})

test('区域框选：过小/零面积拖拽拒绝，不产生一条摘录', () => {
  assert.equal(regionRectOf(120, 70, 126, 77, PAGE), null, '7px 见方 < 最小 8px')
  assert.equal(regionRectOf(120, 70, 120, 270, PAGE), null, '宽为零')
  assert.equal(regionRectOf(120, 70, 220, 70, PAGE), null, '高为零')
})

test('区域框选：页面偏移参与换算，没有尺寸的页拒绝', () => {
  const rect = regionRectOf(200, 50, 300, 250, PAGE)
  assert.ok(rect)
  near(rect.x, 0.5, 'x 相对页左')
  near(rect.y, 0, 'y 相对页顶')
  assert.equal(regionRectOf(0, 0, 10, 10, { left: 0, top: 0, width: 0, height: 100 }), null)
})
