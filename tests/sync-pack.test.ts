import test from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/model/model.ts'
import type { CellValue, ElemValue } from '../src/core/sync/cells.ts'
import {
  advanceCtx,
  blockIdOf,
  cellsOfBlock,
  cellsOfForest,
  groupByBlock,
  isPack,
  mergeCtx,
  packId,
  PACK_FORMAT,
  type Pack,
} from '../src/core/sync/pack.ts'
import { mergeCells, type PackCtx } from '../src/core/sync/merge.ts'
import { cellsToOps } from '../src/core/sync/translate.ts'

const V = { hlc: { wall: 1000, counter: 0, dev: 'a' }, seq: 1 }

/** 造一块（`mkBlock` 的第一个参数是正文；id 由它自己生成，测试里显式覆盖） */
function block(id: string, props: Record<string, unknown> = {}) {
  return { ...mkBlock('', { created: 1, modified: 2, props }), id }
}

test('cellsOfBlock：标量格逐属性一格，集合属性拆元素格', () => {
  const b = block('b1', { _tags: ['t1', 't2'], _icon: 'lucide:x' })
  const cells = cellsOfBlock(b, V)
  const keys = cells.map((c) => c.key).sort()
  assert.ok(keys.includes('b:b1#content'))
  assert.ok(keys.includes('b:b1#created'))
  assert.ok(keys.includes('b:b1#p:_icon'), '普通属性是标量格')
  assert.ok(keys.includes('b:b1#tag:t1'), '标签拆成元素格')
  assert.ok(keys.includes('b:b1#tag:t2'))
  assert.ok(!keys.includes('b:b1#p:_tags'), '集合属性本身不作为一个格')
})

test('cellsOfBlock：删除标记不进同步', () => {
  const b = block('b1', { _deletedAt: 123 })
  const keys = cellsOfBlock(b, V).map((c) => c.key)
  assert.ok(!keys.some((k) => k.includes('_deletedAt')))
})

test('cellsOfBlock：日记不发正文格（正文是日期投影，收端会拒）', () => {
  const journal = block('j1', { _date: '2026-12-04' })
  const keys = cellsOfBlock(journal, V).map((c) => c.key)
  assert.ok(!keys.includes('b:j1#content'), '受保护的正文不进包')
  assert.ok(keys.includes('b:j1#p:_date'), '日期本身仍要同步')
})

test('cellsOfBlock：字段定义的正文（名字）仍发——收端允许整行改名', () => {
  const def = block('d1', { _kind: 'status' })
  assert.ok(cellsOfBlock(def, V).some((c) => c.key === 'b:d1#content'))
})

test('cellsToOps：本地是日记时跳过远端正文格（否则 applyOps 整批拒收）', () => {
  const journal = block('j1', { _date: '2026-12-04' })
  const cells: CellValue[] = [{ key: 'b:j1#content', value: { runs: [], modified: 2 }, v: V }]
  const { ops } = cellsToOps(cells, () => ({ block: journal, parent: null }))
  assert.equal(
    ops.filter((o) => o.e === 'block' && o.op === 'upsert').length,
    0,
    '正文 patch 不能发出去；发了会让整批 op 被 `content is protected` 拒绝',
  )
})

test('cellsOfBlock：给了 base ⇒ 只发变了的元素', () => {
  const before = block('b1', { _tags: ['t1'] })
  const after = block('b1', { _tags: ['t1', 't2'] })
  const cells = cellsOfBlock(after, V, before)
  const tagCells = cells.filter((c) => c.key.includes('#tag:'))
  assert.equal(tagCells.length, 1, '只有新增的 t2 变脏')
  assert.equal(tagCells[0]!.key, 'b:b1#tag:t2')
})

test('cellsOfBlock：base 有、现在没有的集合属性要发 absent', () => {
  const before = block('b1', { _tags: ['t1'] })
  const after = block('b1', {})
  const cells = cellsOfBlock(after, V, before)
  const gone = cells.find((c) => c.key === 'b:b1#tag:t1')
  assert.ok(gone, '整格摘掉时元素必须发 absent')
  assert.equal((gone!.value as ElemValue).present, false)
})

test('cellsOfForest：含软删块（它们的格也要同步，否则恢复不了）', () => {
  const live = block('live')
  const dead = block('dead', { _deletedAt: 99 })
  const cells = cellsOfForest([live, dead], V)
  const ids = new Set(cells.map((c) => blockIdOf(c.key)))
  assert.ok(ids.has('live'))
  assert.ok(ids.has('dead'))
})

test('groupByBlock：按块分组', () => {
  const cells: CellValue[] = [
    { key: 'b:a#content', value: [], v: V },
    { key: 'b:a#tag:t', value: { present: true, ord: 'a1' }, v: V },
    { key: 'b:b#content', value: [], v: V },
  ]
  const g = groupByBlock(cells)
  assert.equal(g.get('a')!.length, 2)
  assert.equal(g.get('b')!.length, 1)
})

test('blockIdOf：非块格返回 null', () => {
  assert.equal(blockIdOf('b:x#content'), 'x')
  assert.equal(blockIdOf('nonsense'), null)
  assert.equal(blockIdOf('b:no-hash'), null)
})

test('isPack：合法包通过，坏形状拒绝', () => {
  const good: Pack = { f: PACK_FORMAT, dev: 'a', seq: 1, cur: { b: 3 }, cells: [], schema: 19, at: 1000 }
  assert.equal(isPack(good), true)
  assert.equal(isPack({ ...good, seq: 0 }), false, 'seq 从 1 起')
  assert.equal(isPack({ ...good, dev: '' }), false)
  assert.equal(isPack({ ...good, cur: [] as never }), false)
  assert.equal(isPack({ ...good, cells: [{ key: '', v: { hlc: { wall: 1, counter: 0, dev: 'a' }, seq: 1 } }] as never }), false)
  assert.equal(isPack(null), false)
})

test('游标向量：合并取最大，收到包后推进', () => {
  assert.deepEqual(mergeCtx({ a: 1, b: 5 }, { b: 2, c: 7 }), { a: 1, b: 5, c: 7 })
  const after = advanceCtx({ a: 1 }, { dev: 'b', seq: 4, cur: { a: 2, c: 9 } })
  assert.deepEqual(after, { a: 2, b: 4, c: 9 })
})

test('packId：同设备同序号是同一个包', () => {
  assert.equal(packId({ dev: 'a', seq: 3 }), 'a:3')
})

/* ---------------- 端到端：两台设备各加一个标签，合并后两个都在 ---------------- */

test('端到端：两个包合并后，两边的标签都留下', () => {
  const base = block('b1', { _tags: ['t1'] })

  // A 从基线出发加 t2
  const aAfter = block('b1', { _tags: ['t1', 't2'] })
  const packA: Pack = {
    f: PACK_FORMAT, dev: 'a', seq: 1, cur: {}, at: 1000,
    cells: cellsOfBlock(aAfter, { hlc: { wall: 100, counter: 0, dev: 'a' }, seq: 1 }, base),
    schema: 19,
  }
  // B 从同一基线出发加 t3
  const bAfter = block('b1', { _tags: ['t1', 't3'] })
  const packB: Pack = {
    f: PACK_FORMAT, dev: 'b', seq: 1, cur: {}, at: 1000,
    cells: cellsOfBlock(bAfter, { hlc: { wall: 200, counter: 0, dev: 'b' }, seq: 1 }, base),
    schema: 19,
  }

  // 包只带**脏格**：t1 两边都没变，所以两个包里都没有它。
  // 合并必须把本地已应用的状态一起纳入（`local`），否则「只改了标签」会把原有元素清掉。
  const local = cellsOfBlock(base, { hlc: { wall: 50, counter: 0, dev: 'seed' }, seq: 1 })

  const ctxOf = (dev: string, seq: number): PackCtx | undefined =>
    dev === 'a' && seq === 1 ? packA.cur : dev === 'b' && seq === 1 ? packB.cur : dev === 'seed' && seq === 1 ? {} : undefined

  const merged = mergeCells(local, [...packA.cells, ...packB.cells], ctxOf)
  const tags = [...merged.winners.entries()]
    .filter(([k]) => k.includes('#tag:'))
    .map(([, c]) => k_elem(c.key))
    .sort()
  assert.deepEqual(tags, ['t1', 't2', 't3'], '三个标签都在 —— 数组一格会丢掉其中两个')
  assert.equal(merged.conflicts.size, 0, '不同元素的格不是冲突')
})

/** 从 `b:x#tag:t2` 取 `t2` */
function k_elem(key: string): string {
  return key.slice(key.indexOf(':', key.indexOf('#')) + 1)
}

/* ---------------- 多值属性：元素格（自定义字段与系统数组） ---------------- */

test('cellsOfBlock：自定义多值属性拆成元素格，不再整条数组一个标量格', () => {
  const b = block('b1', { 'p-multi': ['a', 'b'], 'p-num': [3, 1] })
  const cells = cellsOfBlock(b, V)
  assert.ok(!cells.some((c) => c.key === 'b:b1#p:p-multi'), '多值数组不该再占整值标量格')
  assert.ok(!cells.some((c) => c.key === 'b:b1#p:p-num'), '数字多值也不该占整值标量格')
  const multi = cells.filter((c) => c.key.startsWith('b:b1#m:'))
  assert.deepEqual(
    multi.map((c) => (c.value as ElemValue).item).sort(),
    [1, 3, 'a', 'b'].sort(),
    '每个值一个元素格，负载保留原值（数字不变成字符串）',
  )
})

test('cellsOfBlock：系统数组属性按元素身份拆格（字符串清单／记录数组）', () => {
  const b = block('b1', {
    _fieldDefs: ['f1', 'f2'],
    _choices: [
      { id: 'c1', label: '甲' },
      { id: 'c2', label: '乙' },
    ],
  })
  const cells = cellsOfBlock(b, V)
  assert.ok(!cells.some((c) => c.key === 'b:b1#p:_fieldDefs'))
  assert.ok(!cells.some((c) => c.key === 'b:b1#p:_choices'))
  assert.ok(cells.some((c) => c.key === 'b:b1#fieldDef:f1'))
  assert.ok(cells.some((c) => c.key === 'b:b1#fieldDef:f2'))
  const choices = cells.filter((c) => c.key.startsWith('b:b1#choice:'))
  assert.equal(choices.length, 2)
  assert.deepEqual(choices.map((c) => (c.value as ElemValue).item), [
    { id: 'c1', label: '甲' },
    { id: 'c2', label: '乙' },
  ])
})

test('cellsOfBlock：`_defaultDisplayProps` 空数组与缺席语义不同，仍是标量格', () => {
  const cells = cellsOfBlock(block('b1', { _defaultDisplayProps: [] }), V)
  const cell = cells.find((c) => c.key === 'b:b1#p:_defaultDisplayProps')
  assert.ok(cell, '空数组是「只显示标题」，不能与缺席折叠成同一形状')
  assert.deepEqual(cell.value, [])
})

test('端到端：两台各加一个自定义多值值，合并折回后两个都在', () => {
  const base = block('b1', { 'p-multi': ['x'], 'p-num': [1] })
  const aAfter = block('b1', { 'p-multi': ['x', 'a'], 'p-num': [1, 2] })
  const bAfter = block('b1', { 'p-multi': ['x', 'b'], 'p-num': [1, 3] })
  const VA = { hlc: { wall: 100, counter: 0, dev: 'a' }, seq: 1 }
  const VB = { hlc: { wall: 200, counter: 0, dev: 'b' }, seq: 1 }
  const local = cellsOfBlock(base, V)
  const incoming = [...cellsOfBlock(aAfter, VA, base), ...cellsOfBlock(bAfter, VB, base)]
  assert.equal(incoming.filter((c) => c.key.includes('#tag:')).length, 0)
  const merged = mergeCells(local, incoming, () => undefined)
  assert.equal(merged.conflicts.size, 0, '不同元素的并发不是冲突')
  const { ops } = cellsToOps(
    incoming.map((c) => merged.winners.get(c.key)!).filter(Boolean),
    () => ({ block: base, parent: null }),
  )
  const vals = new Map(ops.filter((o) => o.e === 'prop' && o.op === 'set').map((o) => [(o as { name: string }).name, (o as { value: unknown }).value]))
  assert.deepEqual([...(vals.get('p-multi') as string[])].sort(), ['a', 'b', 'x'])
  assert.deepEqual([...(vals.get('p-num') as number[])].sort(), [1, 2, 3])
})

test('端到端：两台各加一个选项记录，合并后两个选项都在', () => {
  const base = block('d1', { _choices: [{ id: 'c1', label: '甲' }] })
  const aAfter = block('d1', { _choices: [{ id: 'c1', label: '甲' }, { id: 'c2', label: '乙' }] })
  const bAfter = block('d1', { _choices: [{ id: 'c1', label: '甲' }, { id: 'c3', label: '丙' }] })
  const VA = { hlc: { wall: 100, counter: 0, dev: 'a' }, seq: 1 }
  const VB = { hlc: { wall: 200, counter: 0, dev: 'b' }, seq: 1 }
  const local = cellsOfBlock(base, V)
  const incoming = [...cellsOfBlock(aAfter, VA, base), ...cellsOfBlock(bAfter, VB, base)]
  const merged = mergeCells(local, incoming, () => undefined)
  assert.equal(merged.conflicts.size, 0)
  const { ops } = cellsToOps(
    incoming.map((c) => merged.winners.get(c.key)!).filter(Boolean),
    () => ({ block: base, parent: null }),
  )
  const set = ops.find((o) => o.e === 'prop' && o.op === 'set' && (o as { name: string }).name === '_choices') as { value: { id: string }[] } | undefined
  assert.ok(set)
  assert.deepEqual(set.value.map((c) => c.id).sort(), ['c1', 'c2', 'c3'])
})

test('折叠：标量格与元素格混批时两边到达顺序得到同一份数组（基数翻转并发）', () => {
  const VA = { hlc: { wall: 100, counter: 0, dev: 'a' }, seq: 1 }
  const elemOnly = cellsOfBlock(block('b1', { 'p-multi': ['e'] }), VA).filter((c) => c.key.startsWith('b:b1#m:'))
  const scalarOnly: CellValue[] = [{ key: 'b:b1#p:p-multi', value: 's', v: VA }]

  // 方向 1：本地是标量 's'，先收到元素 e
  const curScalar = block('b1', { 'p-multi': 's' })
  const { ops: ops1 } = cellsToOps(elemOnly, () => ({ block: curScalar, parent: null }))
  const set1 = ops1.find((o) => o.e === 'prop' && (o as { name: string }).name === 'p-multi') as { value: unknown }
  assert.deepEqual(set1.value, ['s', 'e'])

  // 方向 2：本地是数组 ['e']，先收到标量 's'
  const curArr = block('b1', { 'p-multi': ['e'] })
  const { ops: ops2 } = cellsToOps(scalarOnly, () => ({ block: curArr, parent: null }))
  const set2 = ops2.find((o) => o.e === 'prop' && (o as { name: string }).name === 'p-multi') as { value: unknown }
  assert.deepEqual(set2.value, ['s', 'e'], '两种顺序必须得到同一份数组')
})

test('折叠：旧标量删除格没有同批元素时清掉整格；带元素时元素说了算', () => {
  const V2 = { hlc: { wall: 100, counter: 0, dev: 'a' }, seq: 1 }
  const del: CellValue[] = [{ key: 'b:b1#p:p-multi', value: undefined, v: V2 }]
  const cur = block('b1', { 'p-multi': ['x'] })
  const { ops: ops1 } = cellsToOps(del, () => ({ block: cur, parent: null }))
  assert.ok(ops1.some((o) => o.e === 'prop' && o.op === 'delete' && (o as { name: string }).name === 'p-multi'))

  const elems = cellsOfBlock(block('b1', { 'p-multi': ['y'] }), V2).filter((c) => c.key.startsWith('b:b1#m:'))
  const scalarCur = block('b1', { 'p-multi': 'x' })
  const { ops: ops2 } = cellsToOps([...del, ...elems], () => ({ block: scalarCur, parent: null }))
  const set = ops2.find((o) => o.e === 'prop' && o.op === 'set' && (o as { name: string }).name === 'p-multi') as { value: unknown } | undefined
  assert.deepEqual(set?.value, ['y'], '旧标量退场不覆盖同批元素格')
})
