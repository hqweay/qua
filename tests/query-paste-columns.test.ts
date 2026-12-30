import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore, liveChildren, mkBlock, mkJournalBlock, mkPropDef, plainText, setValue } from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { pasteColumnPlan, pasteTableCells } from '../src/ui/query/paste-columns.ts'

const TITLE = 'title'

function applyRow(
  header: readonly string[],
  defs: readonly ReturnType<typeof mkPropDef>[],
  labels: readonly string[],
  cols: readonly string[] = [TITLE],
) {
  const plan = pasteColumnPlan(header, 1, cols, defs, TITLE)
  const props = [...plan.props]
  for (const column of plan.create) props[column.index] = mkPropDef(column.label).id
  const row = mkBlock('')
  for (let j = 0; j < labels.length; j++) {
    const propId = props[j]
    assert.ok(propId, `column ${j} needs a property id`)
    setValue(row, propId, labels[j])
  }
  return { plan, props, row }
}

test('one existing definition plus duplicate TSV header preserves both values', () => {
  const existing = mkPropDef('Name', 'text', {}, 'name-prop')
  const { plan, props, row } = applyRow(['Name', 'Name'], [existing], ['Alice', 'Bob'], [TITLE, existing.id])
  assert.deepEqual(plan.create.map((column) => column.index), [1])
  assert.notEqual(props[0], props[1])
  assert.equal(row.props[props[0]!], 'Alice')
  assert.equal(row.props[props[1]!], 'Bob')
})

test('without an existing match, every duplicate header gets its own definition', () => {
  const { plan, props, row } = applyRow(['Name', 'Name'], [], ['Alice', 'Bob'])
  assert.deepEqual(plan.create.map((column) => column.index), [0, 1])
  assert.notEqual(props[0], props[1])
  assert.equal(row.props[props[0]!], 'Alice')
  assert.equal(row.props[props[1]!], 'Bob')
})

test('duplicate existing definitions are consumed once each before creating another', () => {
  const first = mkPropDef('Name', 'text', {}, 'name-1')
  const second = mkPropDef('Name', 'text', {}, 'name-2')
  const { plan, props, row } = applyRow(['Name', 'Name', 'Name'], [first, second], ['A', 'B', 'C'])
  assert.deepEqual(props.slice(0, 2), [first.id, second.id])
  assert.deepEqual(plan.create.map((column) => column.index), [2])
  assert.equal(new Set(props.slice(0, 3)).size, 3)
  assert.deepEqual(props.slice(0, 3).map((id) => row.props[id]), ['A', 'B', 'C'])
})

test('a pasted extra column cannot reuse an existing property outside the paste range', () => {
  const name = mkPropDef('Name', 'text', {}, 'name-prop')
  const age = mkPropDef('Age', 'text', {}, 'age-prop')
  const plan = pasteColumnPlan(['Age', 'Name'], 2, [TITLE, name.id, age.id], [name, age], TITLE)
  assert.deepEqual(plan.create, [{ index: 2, label: 'Name' }])

  const props = [...plan.props]
  props[2] = mkPropDef('Name').id
  const row = mkBlock('')
  setValue(row, name.id, 'keep this')
  setValue(row, age.id, 'old age')
  setValue(row, props[1]!, '42')
  setValue(row, props[2]!, 'new label')
  assert.equal(row.props[name.id], 'keep this')
  assert.equal(row.props[age.id], '42')
  assert.equal(row.props[props[2]!], 'new label')
})

function tableFixture() {
  const b = mkBlock('B')
  const hidden = mkBlock('hidden')
  const a = mkBlock('A')
  const parent = mkBlock('P', { children: [b, hidden, a] })
  const name = mkPropDef('Name')
  const store = new BlockStore([parent, name])
  const kb = new MemoryKb(store)
  const titles = () => liveChildren(parent).map((b) => plainText(b.content))
  const cols = [TITLE, name.id]
  return { a, b, hidden, parent, store, kb, titles, cols, name }
}

test('sorted and filtered paste keeps the displayed ids even when the first edit changes the sort key', () => {
  const { a, b, hidden, parent, store, kb, titles, cols, name } = tableFixture()
  const matrix = [['Title', 'Name'], ['Z', 'first'], ['Y', 'second']]
  const req = { rowIds: [a.id, b.id], col: 0, cols, matrix }
  kb.tx((tx) => pasteTableCells(tx, req, store, [name], parent))
  assert.deepEqual(titles(), ['Y', 'hidden', 'Z'])
  assert.equal(a.props?.[name.id], 'first')
  assert.equal(b.props?.[name.id], 'second')
  assert.equal(hidden.props?.[name.id], undefined)
})

test('pasting beyond a displayed group appends rows and undoes all rows and new columns together', () => {
  const { b, parent, store, kb, titles, cols, name } = tableFixture()
  const matrix = [['Name', 'Extra'], ['one', 'x'], ['two', 'y'], ['three', 'z']]
  const req = { rowIds: [b.id], col: 1, cols, matrix }
  const r = kb.tx((tx) => pasteTableCells(tx, req, store, [name], parent))
  const [extra] = r.result
  assert.ok(extra)
  assert.deepEqual(liveChildren(parent).map((row) => row.props?.[extra]), ['x', undefined, undefined, 'y', 'z'])
  assert.deepEqual(liveChildren(parent).map((row) => row.props?.[name.id]), ['one', undefined, undefined, 'two', 'three'])
  store.record(r.undo, null, 'other', 1)
  assert.ok(store.undo('test', null))
  assert.deepEqual(titles(), ['B', 'hidden', 'A'])
  assert.equal(store.find(extra), undefined)
  assert.equal(store.find(b.id)?.props?.[name.id], undefined)
  assert.ok(store.redo('test', null))
  assert.deepEqual(liveChildren(parent).map((row) => row.props?.[extra]), ['x', undefined, undefined, 'y', 'z'])
})

test('query and derived tables paste into existing cells only, with no new rows or definitions', () => {
  const { a, store, kb, titles, cols, name } = tableFixture()
  const matrix = [['Title', 'Name', 'Extra'], ['X', 'first', 'x'], ['Y', 'second', 'y']]
  const req = { rowIds: [a.id], col: 0, cols, matrix }
  const r = kb.tx((tx) => pasteTableCells(tx, req, store, [name], undefined))
  assert.deepEqual(r.result, [])
  assert.deepEqual(titles(), ['B', 'hidden', 'X'])
  assert.equal(a.props?.[name.id], 'first')
  assert.equal(store.blocks.length, 2)
})

test('a stale row aborts before creating columns or overwriting an unrelated row', () => {
  const { a, b, parent, store, kb, titles, cols, name } = tableFixture()
  const req = { rowIds: [a.id, b.id], col: 1, cols, matrix: [['Name', 'Extra'], ['first', 'x'], ['second', 'y']] }
  kb.tx((tx) => tx.move(b.id, null, 0))
  const r = kb.tx((tx) => pasteTableCells(tx, req, store, [name], parent))
  assert.deepEqual(r.ops, [])
  assert.deepEqual(titles(), ['hidden', 'A'])
  assert.equal(a.props?.[name.id], undefined)
})

test('pasting over a journal title preserves the protected text and keeps the next row aligned', () => {
  const day = mkJournalBlock('2026-12-30')
  const before = plainText(day.content)
  const next = mkBlock('next')
  const name = mkPropDef('Name')
  const store = new BlockStore([day, next, name])
  const kb = new MemoryKb(store)
  const matrix = [['Title', 'Name'], ['skip', 'one'], ['after', 'two']]
  const req = { rowIds: [day.id, next.id], col: 0, cols: [TITLE, name.id], matrix }
  kb.tx((tx) => pasteTableCells(tx, req, store, [name], undefined))
  assert.equal(plainText(day.content), before)
  assert.equal(plainText(next.content), 'after')
  assert.equal(next.props?.[name.id], 'two')
})
