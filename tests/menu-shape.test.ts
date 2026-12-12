/**
 * 「这一块是什么 / 这一行怎么读」子菜单的当前态：两轴各自打勾。
 *
 * 钉的是会静默退化的那一条：勾只有一枚、或勾在第二轴消失时，用户会把块类型与
 * 行样式读成一组互斥选项——「点『大纲』没反应」就是从这里来的。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/index.ts'
import type { Row } from '../src/ui/overlay/layers.ts'
import { markCurrentShapeRows } from '../src/app/retrieval/menu-shape.ts'

const rows = (): Row[] => [
  { id: 'type-outline', label: '正文块', command: 'core.block/set-type', args: { type: 'outline' } },
  { id: 'type-code', label: '代码块', command: 'core.block/set-type', args: { type: 'core/code' } },
  { id: 'style-p', label: '段落', command: 'core.block/set-style', args: { style: 'p' } },
  { id: 'style-ul', label: '项目符号', command: 'core.block/set-style', args: { style: 'ul' } },
  { id: 'style-h', label: '标题', command: 'core.block/set-style', args: { style: 'h' } },
]

const checked = (out: Row[]): string[] => out.filter((r) => r.hint === '✓').map((r) => r.label)

test('正文块 ＋ 段落：两轴同时有勾', () => {
  const b = mkBlock('x', { props: { _style: 'p' } })
  assert.deepEqual(checked(markCurrentShapeRows(rows(), b)), ['正文块', '段落'])
})

test('缺省大纲块：正文块 ＋ 项目符号（缺省 ul 也算当前）', () => {
  const b = mkBlock('x')
  assert.deepEqual(checked(markCurrentShapeRows(rows(), b)), ['正文块', '项目符号'])
})

test('标题：正文块 ＋ 标题', () => {
  const b = mkBlock('x', { props: { _style: 'h' } })
  assert.deepEqual(checked(markCurrentShapeRows(rows(), b)), ['正文块', '标题'])
})

test('代码块：只勾块类型，行样式不表态', () => {
  const b = mkBlock('x', { props: { _type: 'core/code' } })
  assert.deepEqual(checked(markCurrentShapeRows(rows(), b)), ['代码块'])
})

test('没有目标块：一行都不勾（不猜）', () => {
  assert.deepEqual(checked(markCurrentShapeRows(rows(), undefined)), [])
})
