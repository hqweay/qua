import test from 'node:test'
import assert from 'node:assert/strict'
import { caretPlacementOf } from '../src/view/editor/caret-placement.ts'

test('caretPlacementOf: the first surviving row after a noncontiguous delete gets the start', () => {
  const rows = ['a', 'c']
  assert.deepEqual(caretPlacementOf(rows, 1, () => 'caret'), { row: 1, atEnd: false, destination: 'caret' })
})

test('caretPlacementOf: a read-only next row with no writable successor falls back to the previous row end', () => {
  const rows = ['before', 'readonly']
  assert.deepEqual(caretPlacementOf(rows, 1, (id) => (id === 'before' ? 'caret' : null)), {
    row: 0,
    atEnd: true,
    destination: 'caret',
  })
})

test('caretPlacementOf: a later writable row wins over a writable row before a read-only neighbor', () => {
  const rows = ['before', 'readonly', 'after']
  assert.deepEqual(caretPlacementOf(rows, 1, (id) => (id === 'readonly' ? null : 'caret')), {
    row: 2,
    atEnd: false,
    destination: 'caret',
  })
})

test('caretPlacementOf: an anchor at the row count falls back to the last writable row end', () => {
  const rows = ['before', 'readonly-tail']
  assert.deepEqual(caretPlacementOf(rows, rows.length, (id) => (id === 'before' ? 'caret' : null)), {
    row: 0,
    atEnd: true,
    destination: 'caret',
  })
})

test('caretPlacementOf: an adjacent mirror is selected before a farther writable text row', () => {
  const rows = ['mirror-before', 'mirror-after', 'far-text']
  assert.deepEqual(
    caretPlacementOf(rows, 1, (id) => (id.startsWith('mirror') ? 'mirror' : 'caret')),
    { row: 1, atEnd: false, destination: 'mirror' },
  )
})

test('删到末尾优先回到能继续输入的行尾，只剩镜像时选最近的镜像', () => {
  const destination = (id: string) => id === 'text' ? 'caret' as const : 'mirror' as const
  assert.deepEqual(caretPlacementOf(['text', 'mirror'], 2, destination), { row: 0, atEnd: true, destination: 'caret' })
  assert.deepEqual(caretPlacementOf(['mirror', 'mirror'], 2, destination), { row: 1, atEnd: true, destination: 'mirror' })
})

test('caretPlacementOf: a surviving cleared root stays at its start', () => {
  const rows = ['root', 'next']
  assert.deepEqual(caretPlacementOf(rows, 0, () => 'caret'), { row: 0, atEnd: false, destination: 'caret' })
})

test('caretPlacementOf: a preferred writable row short-circuits without checking later rows', () => {
  const rows = ['preferred', 'later', 'last']
  let checks = 0
  const result = caretPlacementOf(rows, 1, (id) => {
    checks++
    return id === 'later' ? 'caret' : null
  })
  assert.deepEqual(result, { row: 1, atEnd: false, destination: 'caret' })
  assert.equal(checks, 1)
})

test('caretPlacementOf: no writable visible row returns no caret target', () => {
  assert.equal(caretPlacementOf(['readonly'], 0, () => null), null)
})
