import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, mkPropDef, setValue } from '../src/core/index.ts'
import { pasteColumnPlan } from '../src/ui/query/paste-columns.ts'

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
