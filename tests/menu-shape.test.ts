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
import { markCurrentShapeRows, markDocModeRows } from '../src/app/retrieval/menu-shape.ts'

const rows = (): Row[] => [
  { id: 'type-outline', label: '正文块', command: 'core.block/set-type', args: { type: 'outline' } },
  { id: 'type-code', label: '代码块', command: 'core.block/set-type', args: { type: 'core/code' } },
  { id: 'style-p', label: '段落', command: 'core.block/set-style', args: { style: 'p' } },
  { id: 'style-ul', label: '项目符号', command: 'core.block/set-style', args: { style: 'ul' } },
  { id: 'style-h', label: '标题', command: 'core.block/set-style', args: { style: 'h' } },
]

const checked = (out: Row[]): string[] => out.filter((r) => r.hint?.startsWith('✓')).map((r) => r.label)
const hintOf = (out: Row[], label: string): string | undefined => out.find((r) => r.label === label)?.hint

test('正文块 ＋ 段落：两轴同时有勾；标题行预告派生级别', () => {
  const b = mkBlock('x', { props: { _style: 'p' } })
  const out = markCurrentShapeRows(rows(), b, 2)
  assert.deepEqual(checked(out), ['正文块', '段落'])
  assert.equal(hintOf(out, '标题'), 'H2', '转换前就报会落到 H 几')
})

test('缺省大纲块：正文块 ＋ 项目符号（缺省 ul 也算当前）', () => {
  const b = mkBlock('x')
  const out = markCurrentShapeRows(rows(), b, 1)
  assert.deepEqual(checked(out), ['正文块', '项目符号'])
  assert.equal(hintOf(out, '标题'), 'H1')
})

test('标题：正文块 ＋ 标题，并显示派生级别', () => {
  const b = mkBlock('x', { props: { _style: 'h' } })
  const out = markCurrentShapeRows(rows(), b, 3)
  assert.deepEqual(checked(out), ['正文块', '标题'])
  assert.equal(hintOf(out, '标题'), '✓ H3')
})

test('代码块：只勾块类型，行样式不表态', () => {
  const b = mkBlock('x', { props: { _type: 'core/code' } })
  const out = markCurrentShapeRows(rows(), b, 2)
  assert.deepEqual(checked(out), ['代码块'])
  assert.equal(hintOf(out, '标题'), undefined)
})

test('没有目标块：一行都不勾（不猜）', () => {
  assert.deepEqual(checked(markCurrentShapeRows(rows(), undefined)), [])
})

const docMenuRows: Row[] = [
  { id: 'doc', label: '切换文档模式', command: 'core.block/toggle-doc-mode' },
  { id: 'other', label: '别的行', command: 'core.block/set-type', args: { type: 'outline' } },
]

test('文档模式行：关＝动词「以文档模式打开」，开＝「回到大纲」', () => {
  const off = markDocModeRows(docMenuRows, mkBlock('x')).find(
    (r) => r.command === 'core.block/toggle-doc-mode',
  )!
  assert.equal(off.label, '以文档模式打开')
  assert.notEqual(off.disabled, true)
  assert.equal(off.hint, '')

  const on = markDocModeRows(docMenuRows, mkBlock('x', { props: { _docMode: true } })).find(
    (r) => r.command === 'core.block/toggle-doc-mode',
  )!
  assert.equal(on.label, '回到大纲')
  assert.notEqual(on.disabled, true)
})

test('文档模式行：不能开的块禁用＋原因，且不碰别的行', () => {
  const out = markDocModeRows(docMenuRows, mkBlock('x', { props: { _style: 'p' } }))
  const row = out.find((r) => r.command === 'core.block/toggle-doc-mode')!
  assert.equal(row.disabled, true)
  assert.equal(row.hint, '段落不能当文档根：先转为列表项')
  assert.equal(out.find((r) => r.id === 'other')!.label, '别的行')
})
