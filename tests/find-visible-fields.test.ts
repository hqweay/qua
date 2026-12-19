import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blockTagChipsOf, blockTagLabelsOf, mkBlock, type BelowFields, type FieldRow } from '../src/core/index.ts'
import { setLocale } from '../src/core/infra/msg.ts'
import {
  propsLineRowsOf,
  propsLineValueSegmentsOf,
} from '../src/ui/block-ui/props-line.ts'
import { visibleWindowIndices } from '../src/ui/block-ui/field-value.ts'
import { progressVisibleTextOf } from '../src/ui/block-ui/progress-value.ts'

const row = (over: Partial<FieldRow> = {}): FieldRow => ({
  propId: 'p',
  label: '属性',
  kind: 'text',
  cardinality: 'one',
  value: '',
  filled: true,
  sources: [],
  order: 0,
  ...over,
})

test('块标签可见名：只跟当前能解析到的标签，顺序与块上的 _tags 一致', () => {
  const tagA = mkBlock('甲', { props: { _lists: ['tag'] } })
  const tagB = mkBlock('乙', { props: { _lists: ['tag'] } })
  const block = mkBlock('正文', { props: { _tags: [tagA.id, 'missing-tag', tagB.id] } })
  const find = (id: string) => (id === tagA.id ? tagA : id === tagB.id ? tagB : undefined)
  assert.deepEqual(blockTagLabelsOf(block, find), ['甲', '乙'])
  assert.deepEqual(blockTagChipsOf(block, find).map((t) => [t.id, t.label]), [
    [tagA.id, '甲'],
    [tagB.id, '乙'],
  ])
})

test('块下属性行：摘要档按 cap 截，清单档全画', () => {
  const rows = [row({ propId: 'a', value: '1' }), row({ propId: 'b', value: '2' }), row({ propId: 'c', value: '3' }), row({ propId: 'd', value: '4' })]
  const data: BelowFields = { rows, pending: 0, pendingRows: [] }
  assert.deepEqual(propsLineRowsOf(data, 'summary').map((r) => r.propId), ['a', 'b', 'c'])
  assert.deepEqual(propsLineRowsOf(data, 'list').map((r) => r.propId), ['a', 'b', 'c', 'd'])
})

test('原有可见窗口不因查找揭示改变：始终只取最前面的 cap 项', () => {
  assert.deepEqual(visibleWindowIndices(5, 2), [0, 1])
  assert.deepEqual(visibleWindowIndices(2, 2), [0, 1])
  assert.deepEqual(visibleWindowIndices(5, 3), [0, 1, 2])
  assert.deepEqual(visibleWindowIndices(5, 0), [])
  const rows = [row({ propId: 'a', value: '1' }), row({ propId: 'b', value: '2' }), row({ propId: 'c', value: '3' }), row({ propId: 'd', value: '4' })]
  assert.deepEqual(propsLineRowsOf({ rows, pending: 0, pendingRows: [] }, 'summary').map((r) => r.propId), ['a', 'b', 'c'])
})

test('属性值可见段：普通值、多值 chip 截断与条目下标', () => {
  setLocale('zh')
  assert.deepEqual(propsLineValueSegmentsOf(row({ kind: 'text', value: '张三' }), () => 'x'), [
    { part: 'value', text: '张三' },
  ])
  const many = row({
    kind: 'select',
    cardinality: 'many',
    value: ['a', 'b', 'c'],
    currentChoiceLabels: ['高', '中', '低'],
  })
  assert.deepEqual(propsLineValueSegmentsOf(many, () => 'x'), [
    { part: 'chip', index: 0, text: '高' },
    { part: 'chip', index: 1, text: '中' },
    { part: 'chip', index: 2, text: '低' },
  ])
})

test('属性值可见段：进度按各画法真实显示的字（点阵只显示分数）', () => {
  const dots = row({ kind: 'number', value: 3, target: 8, format: 'dots' })
  const bar = row({ kind: 'number', value: 3, target: 8, format: 'progress' })
  const bare = row({ kind: 'number', value: 0.5, format: 'progress' })
  assert.equal(progressVisibleTextOf(dots), '3/8')
  assert.equal(progressVisibleTextOf(bar), '3/8 · 38%')
  assert.equal(progressVisibleTextOf(bare), '50%')
  assert.deepEqual(propsLineValueSegmentsOf(dots, () => 'x'), [{ part: 'value', text: '3/8' }])
})

test('属性值可见段：多值引用走显示名，不暴露 id', () => {
  const refMany = row({
    kind: 'ref',
    cardinality: 'many',
    value: ['blk1', 'blk2', 'blk3'],
  })
  assert.deepEqual(propsLineValueSegmentsOf(refMany, (id) => `名:${id}`), [
    { part: 'chip', index: 0, text: '名:blk1' },
    { part: 'chip', index: 1, text: '名:blk2' },
    { part: 'chip', index: 2, text: '名:blk3' },
  ])
})

test('属性值可见段：多值资产全部进查找模型（截断只归渲染槽）', () => {
  setLocale('zh')
  const refs = ['a'.repeat(16), 'b'.repeat(16), 'c'.repeat(16), 'd'.repeat(16)]
  const segs = propsLineValueSegmentsOf(row({ kind: 'asset', value: refs }), () => 'x')
  assert.deepEqual(segs.map((s) => [s.part, s.index]), [
    ['asset', 0],
    ['asset', 1],
    ['asset', 2],
    ['asset', 3],
  ])
  assert.ok(segs.every((s) => s.text !== ''))
})
