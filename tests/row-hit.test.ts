/**
 * 指针 → 可见行的唯一映射：普通行、只读身份行、行间缝隙和越界。
 * 这些判据以前散在事件层与块选区里，属性块一次修了三次；这里用一张真值表钉住。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { textRuns, type Block, type VisibleRow } from '../src/core/index.ts'
import { caretTargetOf, rowHitById, rowHitByY, rowSelectable, type RowHost } from '../src/view/editor/row-hit.ts'

const block = (id: string, extra: Partial<Block> = {}): Block => ({
  id,
  content: textRuns(id),
  children: [],
  created: 1,
  modified: 1,
  ...extra,
})

function el(top: number, bottom: number, writable = false): HTMLElement {
  const tx = {
    isContentEditable: writable,
    closest: () => null,
  }
  return {
    getBoundingClientRect: () => ({ top, bottom, left: 0, right: 100 }),
    querySelector: (selector: string) => (selector === ':scope > .blk-flow > .tx' ? tx : null),
  } as unknown as HTMLElement
}

function host(rows: { block: Block; top: number; bottom: number; writable?: boolean }[]): RowHost {
  const visible: VisibleRow[] = rows.map((r) => ({ block: r.block, depth: r.block.id.startsWith('child') ? 1 : 0, hidden: false, hasChildren: false }))
  const els = new Map(rows.map((r) => [r.block.id, el(r.top, r.bottom, r.writable ?? true)]))
  return {
    rows: () => visible,
    rowOf: (id) => visible.find((r) => r.block.id === id),
    rowEl: (id) => els.get(id) ?? null,
  }
}

test('rowHitByY：命中行、行间缝隙、首行上方、末行下方都返回最近行', () => {
  const h = host([
    { block: block('a'), top: 0, bottom: 10 },
    { block: block('b'), top: 20, bottom: 30 },
  ])
  assert.equal(rowHitByY(h, 5)?.id, 'a')
  assert.equal(rowHitByY(h, 15)?.id, 'a')
  assert.equal(rowHitByY(h, 25)?.id, 'b')
  assert.equal(rowHitByY(h, -10)?.id, 'a')
  assert.equal(rowHitByY(h, 50)?.id, 'b')
})

test('rowHitByY(selectable)：跳过不可块选的日记/字段定义', () => {
  const h = host([
    { block: block('a'), top: 0, bottom: 10 },
    { block: block('journal', { props: { _date: '2026-12-03' } }), top: 10, bottom: 20 },
    { block: block('def', { props: { _kind: 'text' } }), top: 20, bottom: 30 },
    { block: block('b'), top: 30, bottom: 40 },
  ])
  assert.equal(rowSelectable(h.rows()[1]!.block), false)
  assert.equal(rowSelectable(h.rows()[2]!.block), false)
  assert.equal(rowHitByY(h, 15, 'selectable')?.id, 'a')
  assert.equal(rowHitByY(h, 35, 'selectable')?.id, 'b')
  assert.equal(rowHitById(h, 'journal', 'selectable'), undefined)
  assert.equal(rowHitById(h, 'b', 'selectable')?.id, 'b')
})

test('caretTargetOf：可写行落自己；journal/定义先落首个可写子内容', () => {
  const h = host([
    { block: block('journal', { props: { _date: '2026-12-03' } }), top: 0, bottom: 10, writable: false },
    { block: block('child-a'), top: 10, bottom: 20 },
    { block: block('def', { props: { _kind: 'text' } }), top: 20, bottom: 30, writable: false },
    { block: block('child-b'), top: 30, bottom: 40 },
  ])
  assert.deepEqual(caretTargetOf(h, rowHitById(h, 'journal')!), { kind: 'caret', id: 'child-a' })
  assert.deepEqual(caretTargetOf(h, rowHitById(h, 'def')!), { kind: 'caret', id: 'child-b' })
  assert.deepEqual(caretTargetOf(h, rowHitById(h, 'child-a')!), { kind: 'caret', id: 'child-a' })
})

test('caretTargetOf：定义无子内容才聚焦；日记保持旧行为', () => {
  const h = host([
    { block: block('journal', { props: { _date: '2026-12-03' } }), top: 0, bottom: 10, writable: false },
    { block: block('def', { props: { _kind: 'text' } }), top: 10, bottom: 20, writable: false },
  ])
  assert.deepEqual(caretTargetOf(h, rowHitById(h, 'def')!), { kind: 'focus', id: 'def' })
  assert.deepEqual(caretTargetOf(h, rowHitById(h, 'journal')!), { kind: 'caret', id: 'journal' })
})
