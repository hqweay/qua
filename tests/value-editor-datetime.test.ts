import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isJournalDate, localDateTimeInputValue } from '../src/core/index.ts'

test('local datetime editor keeps a DST-gap wall time unchanged', () => {
  assert.equal(localDateTimeInputValue('2026-03-08T02:30'), '2026-03-08T02:30')
})

test('zoned datetime editor converts the instant to local wall time', () => {
  const raw = '2026-03-08T07:30:00Z'
  const d = new Date(Date.parse(raw))
  const pad = (n: number): string => String(n).padStart(2, '0')
  const expected = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  assert.equal(localDateTimeInputValue(raw), expected)
})

test('offset datetime editor converts the instant to local wall time', () => {
  const raw = '2026-03-08T09:30:00+02:00'
  const d = new Date(Date.parse(raw))
  const pad = (n: number): string => String(n).padStart(2, '0')
  const expected = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  assert.equal(localDateTimeInputValue(raw), expected)
})

test('invalid date and clock fields are not normalized through Date.parse', () => {
  assert.equal(localDateTimeInputValue('2026-02-31T02:30'), '2026-02-31T02:30')
  assert.equal(localDateTimeInputValue('2026-02-31T02:30Z'), '2026-02-31T02:30Z')
  assert.equal(localDateTimeInputValue('2026-03-08T24:30Z'), '2026-03-08T24:30Z')
  assert.equal(localDateTimeInputValue('2026-03-08T02:60+02:00'), '2026-03-08T02:60+02:00')
})

test('valid local, Z, offset, and second-precision datetime shapes stay supported', () => {
  assert.equal(localDateTimeInputValue('2024-02-29T12:34:56.789'), '2024-02-29T12:34')
  assert.equal(localDateTimeInputValue('2024-02-29T12:34:56Z'), localDateTimeInputValue('2024-02-29T12:34Z'))
  assert.equal(localDateTimeInputValue('2024-02-29T12:34:56+02:00'), localDateTimeInputValue('2024-02-29T12:34+02:00'))
})

test('early years remain four digits after explicit-zone conversion', () => {
  for (const raw of ['0001-01-01T12:34:56Z', '0099-12-31T23:45:12+02:00']) {
    const date = new Date(Date.parse(raw))
    const pad = (n: number): string => String(n).padStart(2, '0')
    const expected = `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
    assert.equal(localDateTimeInputValue(raw), expected)
  }
})

test('explicit-zone projection preserves representable year bounds', () => {
  const localFields = (raw: string): string => {
    const date = new Date(Date.parse(raw))
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
  }
  const lower = localFields('0001-01-01T00:30Z')
  assert.equal(localDateTimeInputValue('0001-01-01T00:30Z'), lower)
  assert.ok(isJournalDate(lower.slice(0, 10)), 'crossing into year 0000 remains within the model range')

  const upperRaw = '9999-12-31T12:00Z'
  const upper = localFields(upperRaw)
  assert.equal(localDateTimeInputValue(upperRaw), isJournalDate(upper.slice(0, 10)) ? upper : upperRaw)
})
