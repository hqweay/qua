import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeWire, encodeWire } from '../src/core/kernel/wire.ts'

test('kernel wire: 保留 Map/Set/二进制与特殊值，普通对象仍是普通对象', () => {
  const value = {
    text: '相',
    nested: { ok: true, empty: undefined, n: 1 },
    list: [1, null, 'x'],
    map: new Map<unknown, unknown>([['k', { a: 1 }], [2, new Set([3, 'v'])]]),
    set: new Set(['a', 1]),
    buffer: new Uint8Array([0, 1, 255]).buffer,
    bytes: new Uint8Array([9, 8, 7]),
    date: new Date('2026-01-02T03:04:05.000Z'),
    nan: Number.NaN,
    inf: Number.POSITIVE_INFINITY,
    escaped: { $qua: 'u', x: 1 },
  }
  const round = decodeWire(JSON.parse(JSON.stringify(encodeWire(value)))) as typeof value
  assert.equal(round.text, '相')
  assert.deepEqual(round.nested, { ok: true, empty: undefined, n: 1 })
  assert.ok(round.map instanceof Map)
  assert.deepEqual(round.map.get('k'), { a: 1 })
  assert.ok(round.map.get(2) instanceof Set)
  assert.deepEqual([...(round.map.get(2) as Set<unknown>)], [3, 'v'])
  assert.deepEqual([...round.set], ['a', 1])
  assert.ok(round.buffer instanceof ArrayBuffer)
  assert.deepEqual([...new Uint8Array(round.buffer)], [0, 1, 255])
  assert.ok(round.bytes instanceof Uint8Array)
  assert.deepEqual([...round.bytes], [9, 8, 7])
  assert.equal(round.date.toISOString(), '2026-01-02T03:04:05.000Z')
  assert.ok(Number.isNaN(round.nan))
  assert.equal(round.inf, Number.POSITIVE_INFINITY)
  assert.deepEqual(round.escaped, { $qua: 'u', x: 1 })
})

test('kernel wire: 每个值只编码一次，嵌套再深也不翻倍', () => {
  let reads = 0
  const leaf = {
    get v() {
      reads++
      return 1
    },
  }
  encodeWire({ a: { b: { c: { d: { e: leaf } } } } })
  // Object.entries 读一次；翻倍的实现这里是 2^6
  assert.equal(reads, 1)
})

test('kernel wire: ArrayBuffer 往返后长度与原来一致（不多带底层余量）', () => {
  for (const n of [0, 1, 2, 3, 70_001]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => i & 255)
    const back = decodeWire(JSON.parse(JSON.stringify(encodeWire(bytes.buffer)))) as ArrayBuffer
    assert.equal(back.byteLength, n)
    assert.deepEqual(new Uint8Array(back), bytes)
  }
})
