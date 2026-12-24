import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coverSubtrees, stepHead } from '../src/view/editor/subtree-cover.ts'
import type { VisibleRow } from '../src/core/model/tree.ts'

/** 'a1' ＝ 名字 a、第 1 层 */
const rows = (...spec: string[]): VisibleRow[] =>
  spec.map((s) => ({ block: { id: s.slice(0, -1), content: [], children: [], props: {} }, depth: Number(s.at(-1)), hidden: false, hasChildren: false }) as unknown as VisibleRow)
const page = rows('页0', 'a1', '父1', '子1x2', '孙3', '子2x2', 'b1', 'c1')
const at = (id: string): number => page.findIndex((r) => r.block.id === id)
const range = (a: string, b: string): string[] => {
  const [lo, hi] = [at(a), at(b)].sort((x, y) => x - y) as [number, number]
  return coverSubtrees(page, page.slice(lo, hi + 1).map((r) => r.block.id))
}

test('选中父块就带上看得见的整棵子树，不带后面的同级', () => {
  assert.deepEqual(coverSubtrees(page, ['父']), ['父', '子1x', '孙', '子2x'])
  assert.deepEqual(coverSubtrees(page, ['子1x']), ['子1x', '孙'])
  assert.deepEqual(coverSubtrees(page, ['b']), ['b'])
})

test('从父块往下只拖过一个子块，剩下的子块也选中', () => {
  assert.deepEqual(range('父', '子1x'), ['父', '子1x', '孙', '子2x'])
})

test('从子块往上拖到父块，父块的其余子块也选中', () => {
  assert.deepEqual(range('子1x', '父'), ['父', '子1x', '孙', '子2x'])
})

test('隔着选的几块各带各的子树，顺序按屏上来', () => {
  assert.deepEqual(coverSubtrees(page, ['c', '子1x']), ['子1x', '孙', 'c'])
})

test('选中页标题不等于选中整页', () => {
  assert.deepEqual(coverSubtrees(page, ['页']), ['页'])
})

const step = (anchor: string, head: string, dir: -1 | 1): string | null => {
  const i = stepHead(page, at(anchor), at(head), dir)
  return i === null ? null : page[i]!.block.id
}

test('⇧↓ 从父块出发，一下就跨过已经选中的子树', () => {
  assert.equal(step('父', '父', 1), 'b')
  assert.equal(step('a', 'a', 1), '父')
})

test('⇧↑ 原路缩回：先去掉后面的同级，再按才往上长，没有一下是空按', () => {
  const back = step('父', 'b', -1)!
  assert.deepEqual(range('父', back), ['父', '子1x', '孙', '子2x'])
  assert.equal(step('父', back, -1), 'a')
})

test('到头不动', () => {
  assert.equal(step('b', 'c', 1), null)
})
