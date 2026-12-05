/**
 * 目录卡的面内过滤与显示排序判据（零 DOM）。
 *
 * 钉的是决策的形状：过滤只按块名、空白词放行；排序只按名/时间、同值按 id 稳定；
 * `default` 不改索引先序（归属树的顺序由调用方保留，不进这里）。
 * 行对象原样穿过——多父块在归属树里出现多次，按 id 重建会塌成一行。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import { mkBlock } from '../src/core/index.ts'
import { filterDirectoryRows, sortDirectoryRows } from '../src/core/views/directory-rows.ts'

const named = (id: string, name: string, created = 0): Block =>
  mkBlock('', { id, created, props: { _aliases: [name] } })
const rowOf = (b: Block) => ({ block: b, depth: 0 })


const ids = (rows: readonly { block: { id: string } }[]) => rows.map((r) => r.block.id)

const forest = [named('b1', 'Alpha'), named('b2', 'beta'), named('b3', 'Gamma'), named('b4', '阿尔法')].map(rowOf)
const find = (id: string) => forest.find((r) => r.block.id === id)?.block

test('目录过滤：空白词放行全部', () => {
  assert.deepEqual(ids(filterDirectoryRows(forest, '', find)), ['b1', 'b2', 'b3', 'b4'])
  assert.deepEqual(ids(filterDirectoryRows(forest, '   ', find)), ['b1', 'b2', 'b3', 'b4'])
})

test('目录过滤：只按块名、不区分大小写、命中子串', () => {
  assert.deepEqual(ids(filterDirectoryRows(forest, 'alp', find)), ['b1'])
  assert.deepEqual(ids(filterDirectoryRows(forest, 'ALP', find)), ['b1'], '大写词命中小写名')
  assert.deepEqual(ids(filterDirectoryRows(forest, '阿尔', find)), ['b4'])
})

test('目录过滤：不搜正文——正文命中而名字不含不算命中', () => {
  const bodyOnly = rowOf(mkBlock('needle in body', { id: 'bx', props: { _aliases: ['标题'] } }))
  assert.deepEqual(filterDirectoryRows([bodyOnly], 'needle', find), [])
})

test('目录过滤：行对象原样穿过，多父块的多行不塌成一行', () => {
  const b = named('multi', 'Shared')
  const rows = [{ block: b, depth: 0 }, { block: b, depth: 1 }]
  const out = filterDirectoryRows(rows, 'shared')
  assert.deepEqual(out.map((r) => r.depth), [0, 1])
  assert.equal(out[0], rows[0], '同一行引用')
  assert.equal(out[1], rows[1], '同一行引用')
})

test('目录排序：default 保持先序，不改数组', () => {
  const before = forest.slice()
  assert.deepEqual(ids(sortDirectoryRows(forest, 'default', find)), ['b1', 'b2', 'b3', 'b4'])
  assert.deepEqual(forest, before, '不就地改原数组')
})

test('目录排序：按名用块名，同值按 id 稳定', () => {
  const dup = [rowOf(named('z', 'Same')), rowOf(named('a', 'Same'))]
  assert.deepEqual(ids(sortDirectoryRows(dup, 'name')), ['a', 'z'])
  const mixed = [rowOf(named('1', 'beta')), rowOf(named('2', 'Alpha'))]
  assert.deepEqual(ids(sortDirectoryRows(mixed, 'name')), ['2', '1'])
})

test('目录排序：按时间用 created，同值按 id 稳定', () => {
  const timed = [rowOf(named('late', 'A', 200)), rowOf(named('early', 'B', 100)), rowOf(named('tie', 'C', 200))]
  assert.deepEqual(ids(sortDirectoryRows(timed, 'time')), ['early', 'late', 'tie'])
})
