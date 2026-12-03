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
