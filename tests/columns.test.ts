import test from 'node:test'
import assert from 'node:assert/strict'
import { cloneSubtree, columnGroups, columnShares, columnsStack, COLUMNS_MAX, dragShares, mkBlock, readViews } from '../src/core/index.ts'

const sum = (xs: readonly number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 1e6) / 1e6

test('一块一列；超出上限的接在最后一列，一块都不丢', () => {
  assert.deepEqual(columnGroups([]), [])
  assert.deepEqual(columnGroups(['a', 'b']), [['a'], ['b']])
  const full = Array.from({ length: COLUMNS_MAX }, (_, i) => i)
  assert.equal(columnGroups(full).length, COLUMNS_MAX)
  const many = columnGroups([...full, 6, 7])
  assert.equal(many.length, COLUMNS_MAX)
  assert.deepEqual(many.at(-1), [5, 6, 7])
  assert.deepEqual(many.flat(), [0, 1, 2, 3, 4, 5, 6, 7])
})

test('没记过宽度的列算 1 份，份数平均恒为 1', () => {
  assert.deepEqual(columnShares(['a', 'b'], undefined), [1, 1])
  const shares = columnShares(['a', 'b', 'new'], { a: 1.5, b: 0.5 })
  assert.deepEqual(shares, [1.5, 0.5, 1])
  assert.equal(sum(columnShares(['a'], { a: 3 })), 1, '删到只剩一列就占满')
})

test('拖分隔线只动两边的两列，拖过头停在最小宽度', () => {
  assert.deepEqual(dragShares([1, 1, 1], 0, 0.25, 0.3), [1.25, 0.75, 1])
  assert.deepEqual(dragShares([1, 1, 1], 1, 9, 0.25), [1, 1.75, 0.25])
  assert.deepEqual(dragShares([1, 1], 0, -9, 0.25), [0.25, 1.75])
  assert.deepEqual(dragShares([0.2, 0.2, 2.6], 0, 0.1, 0.5), [0.2, 0.2, 2.6], '两列都放不下最小宽度：平分，不出现负宽')
})

test('放不下就上下排，列越多要得越宽', () => {
  assert.equal(columnsStack(400, 2), false)
  assert.equal(columnsStack(400, 3), true)
})

test('复制带分栏的块：列宽跟着新的子块走', () => {
  const a = mkBlock('左')
  const b = mkBlock('右')
  const views = [{ id: 'v', kind: 'columns', columns: { widths: { [a.id]: 1.5, [b.id]: 0.5 } } }]
  const src = mkBlock('', { props: { _views: views, _activeView: 'v' } })
  src.children = [a, b]
  const { block, idMap } = cloneSubtree(src)
  assert.deepEqual(readViews(block)[0]!.columns, { widths: { [idMap.get(a.id)!]: 1.5, [idMap.get(b.id)!]: 0.5 } })
  assert.deepEqual(readViews(src)[0]!.columns, { widths: { [a.id]: 1.5, [b.id]: 0.5 } }, '原件不动')
})
