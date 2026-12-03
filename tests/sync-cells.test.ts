import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyElemCells,
  compareHlc,
  elemKey,
  expandSetProp,
  parseElemKey,
  scalarKey,
  type CellValue,
  type ElemValue,
} from '../src/core/sync/cells.ts'

const V = { hlc: { wall: 1000, counter: 0, dev: 'a' }, seq: 1 }

test('compareHlc：墙钟 → 计数 → 设备名，逐级定序', () => {
  assert.equal(compareHlc({ wall: 1, counter: 0, dev: 'z' }, { wall: 2, counter: 0, dev: 'a' }) < 0, true)
  assert.equal(compareHlc({ wall: 2, counter: 0, dev: 'z' }, { wall: 2, counter: 1, dev: 'a' }) < 0, true)
  assert.equal(compareHlc({ wall: 2, counter: 1, dev: 'a' }, { wall: 2, counter: 1, dev: 'b' }) < 0, true)
  assert.equal(compareHlc({ wall: 2, counter: 1, dev: 'a' }, { wall: 2, counter: 1, dev: 'a' }), 0)
})

test('格地址：标量与元素格可逆', () => {
  assert.equal(scalarKey('b1', 'content'), 'b:b1#content')
  const k = elemKey('b1', 'tag', 't1')
  assert.equal(k, 'b:b1#tag:t1')
  assert.deepEqual(parseElemKey(k), { id: 'b1', setName: 'tag', elem: 't1' })
  // 元素里带冒号也要能拆（只按第一个冒号分）
  assert.deepEqual(parseElemKey(elemKey('b1', 'tag', 'a:b')), { id: 'b1', setName: 'tag', elem: 'a:b' })
  // 标量格不是元素格
  assert.equal(parseElemKey('b:b1#content'), null)
  // 未登记的集合短名不是元素格
  assert.equal(parseElemKey('b:b1#bogus:x'), null)
})

test('expandSetProp：末尾追加只脏新元素，不重铺整层', () => {
  const before = ['t1', 't2']
  const after = ['t1', 't2', 't3']
  const cells = expandSetProp('b1', '_tags', before, after, V)
  assert.equal(cells.length, 1, '只应发一个新元素的格')
  assert.equal(cells[0]!.key, 'b:b1#tag:t3')
  assert.equal((cells[0]!.value as ElemValue).present, true)
})

test('expandSetProp：未变不发（完备性）', () => {
  assert.deepEqual(expandSetProp('b1', '_tags', ['t1'], ['t1'], V), [])
  assert.deepEqual(expandSetProp('b1', '_tags', undefined, [], V), [])
})

test('expandSetProp：摘掉元素发 absent 并留住原顺序键', () => {
  const before = ['t1', 't2', 't3']
  const after = ['t1', 't3']
  const cells = expandSetProp('b1', '_tags', before, after, V)
  const gone = cells.find((c) => c.key === 'b:b1#tag:t2')
  assert.ok(gone, '摘掉的元素必须发一条格，否则另一台设备的它永远留着')
  assert.equal((gone!.value as ElemValue).present, false)
})

test('expandSetProp：重排整层脏，但每个元素都在', () => {
  const cells = expandSetProp('b1', '_tags', ['t1', 't2'], ['t2', 't1'], V)
  assert.equal(cells.length, 2)
})

test('expandSetProp：非集合属性不展开', () => {
  assert.deepEqual(expandSetProp('b1', '_icon', ['x'] as never, ['y'] as never, V), [])
})

/* ---------------- 关键：并发加标签不丢 ---------------- */

const cell = (key: string, present: boolean, ord: string): CellValue => ({
  key,
  value: { present, ord } satisfies ElemValue,
  v: V,
})

test('并发：两台设备各加一个标签，两个都留下（这就是数组一格会丢的那一例）', () => {
  // A 在 [t1] 上加 t2；B 在 [t1] 上加 t3 —— 各自只看自己的前后态
  const fromA = expandSetProp('b1', '_tags', ['t1'], ['t1', 't2'], V)
  const fromB = expandSetProp('b1', '_tags', ['t1'], ['t1', 't3'], V)
  assert.equal(fromA.length, 1)
  assert.equal(fromB.length, 1)

  // 合并：两批格一起折回
  const merged = applyElemCells(['t1'], [...fromA, ...fromB])
  assert.deepEqual(new Set(merged), new Set(['t1', 't2', 't3']), '两个新增都必须在场')
})

test('折回：未被这批格碰到的元素保留（防止清空）', () => {
  // 本地已有 t1,t2；远端只带来 t3 这一个格
  const merged = applyElemCells(['t1', 't2'], [cell('b:b1#tag:t3', true, 'a5')])
  assert.deepEqual(new Set(merged), new Set(['t1', 't2', 't3']))
})

test('折回：顺序与到达顺序无关', () => {
  const cells = [cell('b:b1#tag:t1', true, 'a1'), cell('b:b1#tag:t2', true, 'a2'), cell('b:b1#tag:t3', true, 'a3')]
  const forward = applyElemCells([], cells)
  const backward = applyElemCells([], [...cells].reverse())
  assert.deepEqual(forward, backward)
  assert.deepEqual(forward, ['t1', 't2', 't3'])
})

test('折回：absent 真的把它摘掉', () => {
  const merged = applyElemCells(['t1', 't2'], [cell('b:b1#tag:t1', false, 'a1')])
  assert.deepEqual(merged, ['t2'])
})
