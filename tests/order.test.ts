import test from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/model/model.ts'
import {
  compareOrd,
  insertAt,
  insertManyAt,
  moveWithin,
  normalizeOrds,
  ordBetween,
  ordsBetween,
} from '../src/core/model/order.ts'

test('ordBetween：生成的 key 严格夹在两侧，且字典序可用', () => {
  const first = ordBetween(null, null)
  assert.ok(first.length > 0)
  const before = ordBetween(null, first)
  const after = ordBetween(first, null)
  const between = ordBetween(before, after)
  assert.equal(compareOrd(before, first) < 0, true)
  assert.equal(compareOrd(first, after) < 0, true)
  assert.equal(compareOrd(before, between) < 0, true)
  assert.equal(compareOrd(between, after) < 0, true)
})

test('ordsBetween：一批 key 递增且都在区间内', () => {
  const keys = ordsBetween(null, null, 3)
  assert.equal(keys.length, 3)
  assert.equal(keys[0]! < keys[1]!, true)
  assert.equal(keys[1]! < keys[2]!, true)
  const a = ordBetween(null, null)
  const b = ordBetween(a, null)
  const mid = ordsBetween(a, b, 2)
  assert.equal(a < mid[0]!, true)
  assert.equal(mid[0]! < mid[1]!, true)
  assert.equal(mid[1]! < b, true)
})

test('insertAt：只给新块 key，邻居不动，顺序保持', () => {
  const a = mkBlock('a')
  const b = mkBlock('b')
  const list = [a, b]
  const c = mkBlock('c')
  insertAt(list, c, 1)
  assert.deepEqual(list.map((x) => x.id), [a.id, c.id, b.id])
  assert.equal(a.ord! < c.ord!, true)
  assert.equal(c.ord! < b.ord!, true)
})

test('insertManyAt：一批新块一次分配 key，顺序保持', () => {
  const a = mkBlock('a')
  const b = mkBlock('b')
  const list = [a, b]
  normalizeOrds(list)
  const x = mkBlock('x')
  const y = mkBlock('y')
  insertManyAt(list, [x, y], 1)
  assert.deepEqual(list.map((x) => x.id), [a.id, x.id, y.id, b.id])
  assert.equal(a.ord! < x.ord!, true)
  assert.equal(x.ord! < y.ord!, true)
  assert.equal(y.ord! < b.ord!, true)
})

test('normalizeOrds：补 key、保持顺序、幂等', () => {
  const root = mkBlock('root')
  const a = mkBlock('a')
  const b = mkBlock('b')
  root.children = [b, a] // 运行时顺序是 b、a；没有 ord
  normalizeOrds([root])
  assert.equal(typeof b.ord, 'string')
  assert.equal(typeof a.ord, 'string')
  assert.equal(b.ord! < a.ord!, true)
  const snapshot = { b: b.ord!, a: a.ord! }
  normalizeOrds([root])
  assert.deepEqual({ b: b.ord!, a: a.ord! }, snapshot, '已经有序时不该重铺')
})

test('moveWithin：同层移动只改被移块的 key', () => {
  const a = mkBlock('a')
  const b = mkBlock('b')
  const c = mkBlock('c')
  const list = [a, b, c]
  normalizeOrds(list)
  const aOrd = a.ord!
  const bOrd = b.ord!
  moveWithin(list, a, 2)
  assert.deepEqual(list.map((x) => x.id), [b.id, c.id, a.id])
  assert.equal(b.ord, bOrd, '没动的邻居 key 不变')
  assert.equal(c.ord! < a.ord!, true)
  assert.equal(a.ord! > aOrd, true)
})
