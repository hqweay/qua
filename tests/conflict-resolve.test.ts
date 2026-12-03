/**
 * **冲突解决**：一条冲突 → 一次决定 → 一笔本地写入。
 *
 * 判据（对应同步设计 18.4 的三条）：
 *   ① 解决 ⇒ 那条 `#conflict:*` 条目消失（整袋空了连键一起摘，属性袋不留空壳）；
 *   ② 「两个都留」⇒ 新兄弟块插在原块**之后**，原块 id／正文／位置一个字节都不动；
 *   ③ 「改用另一版」⇒ 那一格写成输家那份；写不了正文的块不给这颗按钮。
 *
 * 它证明的是「决定这条路是通的」：合并代数与落格已被 `sync-conflicts` 钉住，
 * 这里只管**决定**怎么落进模型——而且只经 `Tx`，撤销／落盘／索引全走上层那一条路。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, isDeleted, type Block } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { Tx } from '../src/core/kb/types.ts'
import { entriesOf, type ConflictEntry } from '../src/core/sync/conflicts.ts'
import {
  applyResolution,
  conflictActions,
  conflictKind,
  contentOf,
  propNameOfCellKey,
  type ConflictAction,
} from '../src/core/sync/resolve.ts'

/* ------------------------------------------------------------ 夹具 */

/** 一块带两条冲突：正文一条、`_icon` 一条 */
function blockWithConflicts(): Block {
  const b = mkBlock('当前的正文', { created: 2, modified: 2 })
  b.props = {
    _icon: 'lucide:star',
    _conflicts: [
      {
        cellKey: `b:${b.id}#content`,
        value: { runs: textRuns('另一版的正文'), modified: 1000 },
        hlc: { wall: 1000, counter: 0, dev: 'dev-b' },
        carrier: { dev: 'dev-b', seq: 1 },
      },
      {
        cellKey: `b:${b.id}#p:_icon`,
        value: 'lucide:heart',
        hlc: { wall: 1001, counter: 0, dev: 'dev-b' },
        carrier: { dev: 'dev-b', seq: 2 },
      },
    ],
  }
  return b
}

function setup(): { kb: MemoryKb; store: BlockStore; block: Block; entries: ConflictEntry[] } {
  const block = blockWithConflicts()
  const forest = [block]
  normalizeOrds(forest)
  const store = new BlockStore(forest)
  const kb = new MemoryKb(store, { now: () => 5000 })
  return { kb, store, block, entries: entriesOf(block) }
}

/** 跑一笔事务并返回 tx 结果 */
function run(kb: MemoryKb, fn: (tx: Tx) => void) {
  return kb.tx(fn)
}

/* ------------------------------------------------------------ 格分类 */

test('格地址 → 类别：正文／标量属性／存在／其余结构', () => {
  assert.equal(conflictKind('b:x#content'), 'content')
  assert.equal(conflictKind('b:x#p:_icon'), 'prop')
  assert.equal(conflictKind('b:x#exist'), 'exist')
  assert.equal(conflictKind('b:x#place'), 'struct')
  assert.equal(conflictKind('b:x#created'), 'struct')
  assert.equal(conflictKind('b:x#tag:t1'), 'struct', '元素格不是「两版可留」的那一族')
  assert.equal(propNameOfCellKey('b:x#p:_icon'), '_icon')
  assert.equal(propNameOfCellKey('b:x#content'), null)
})

test('动作表：正文三选一，属性二选一，存在二选一，结构只有保留；写不了正文就只剩保留', () => {
  assert.deepEqual(conflictActions('content', true), ['keep', 'take', 'both'])
  assert.deepEqual(conflictActions('content', false), ['keep'])
  assert.deepEqual(conflictActions('prop', true), ['keep', 'take'])
  assert.deepEqual(conflictActions('exist', true), ['keep', 'flip'])
  assert.deepEqual(conflictActions('struct', true), ['keep'])
})

/* ------------------------------------------------------------ 三种决定 */

test('保留当前：只摘条目，正文与属性一个字节都不动', () => {
  const { kb, store, block } = setup()
  const entry = entriesOf(block).find((e) => e.cellKey.endsWith('#content'))!
  run(kb, (tx) => applyResolution(tx, { block, entry, action: 'keep' }))

  const after = store.find(block.id)!
  assert.equal(plainText(after.content), '当前的正文', '正文原样')
  assert.equal(after.props?._icon, 'lucide:star', '属性原样')
  const rest = entriesOf(after)
  assert.equal(rest.length, 1, '只摘掉这一条')
  assert.ok(!rest.some((e) => e.cellKey.endsWith('#content')), '摘掉的正是正文那条')
})

test('改用另一版（正文）：正文写成输家那份，条目消失', () => {
  const { kb, store, block } = setup()
  const entry = entriesOf(block).find((e) => e.cellKey.endsWith('#content'))!
  run(kb, (tx) => applyResolution(tx, { block, entry, action: 'take' }))

  const after = store.find(block.id)!
  assert.equal(plainText(after.content), '另一版的正文')
  assert.ok(!entriesOf(after).some((e) => e.cellKey.endsWith('#content')))
})

test('改用另一版（属性）：属性写成输家那份', () => {
  const { kb, store, block } = setup()
  const entry = entriesOf(block).find((e) => e.cellKey.endsWith('#p:_icon'))!
  run(kb, (tx) => applyResolution(tx, { block, entry, action: 'take' }))

  const after = store.find(block.id)!
  assert.equal(after.props?._icon, 'lucide:heart')
  assert.ok(!entriesOf(after).some((e) => e.cellKey.endsWith('#p:_icon')))
})

test('「两个都留」：新兄弟块在原块之后，原块 id／正文／位置不动，run id 是新的', () => {
  const { kb, store, block } = setup()
  const entry = entriesOf(block).find((e) => e.cellKey.endsWith('#content'))!
  const beforeText = plainText(block.content)
  const beforeIndex = store.blocks.findIndex((b) => b.id === block.id)

  run(kb, (tx) =>
    applyResolution(tx, { block, entry, action: 'both', place: { parentId: null, index: beforeIndex + 1 } }),
  )

  const after = store.find(block.id)!
  assert.equal(after.id, block.id, '原块 id 不变')
  assert.equal(plainText(after.content), beforeText, '原块正文不变')
  assert.equal(store.blocks.findIndex((b) => b.id === block.id), beforeIndex, '原块位置不变')
  assert.equal(store.blocks.length, 2, '多出一块')
  const sibling = store.blocks[beforeIndex + 1]!
  assert.notEqual(sibling.id, block.id)
  assert.equal(plainText(sibling.content), '另一版的正文', '新块带的是另一版正文')
  assert.ok(!entriesOf(after).some((e) => e.cellKey.endsWith('#content')), '正文那条已解决')
  assert.equal(entriesOf(after).length, 1, '`_icon` 那条还在（一次只解决一条）')
})

test('「两个都留」的原子发新 id：两台同时点，两枚引用不撞', () => {
  const a = mkBlock('x')
  a.props = {
    _conflicts: [
      {
        cellKey: `b:${a.id}#content`,
        value: {
          runs: [{ id: 'run-1', t: 'ref', to: 'target', anchor: 'name' }],
          modified: 1000,
        },
        hlc: { wall: 1000, counter: 0, dev: 'dev-b' },
        carrier: { dev: 'dev-b', seq: 1 },
      },
    ],
  }
  const forest = [a]
  normalizeOrds(forest)
  const store = new BlockStore(forest)
  const kb = new MemoryKb(store)
  const entry = entriesOf(a)[0]!
  run(kb, (tx) => applyResolution(tx, { block: a, entry, action: 'both', place: { parentId: null, index: 1 } }))
  const sibling = store.blocks[1]!
  const run0 = sibling.content[0]!
  assert.equal(run0.t, 'ref')
  assert.notEqual((run0 as { id: string }).id, 'run-1', '复制出的原子必须换新 id')
})

/** 造一块带 `exist` 冲突的块；`deleted` 决定它此刻在不在 */
function existConflict(deleted: boolean): { kb: MemoryKb; store: BlockStore; block: Block } {
  const b = mkBlock('一边删一边改')
  b.props = {
    ...(deleted ? { _deletedAt: 900 } : {}),
    _conflicts: [
      {
        cellKey: `b:${b.id}#exist`,
        value: { state: deleted ? 'present' : 'deleted', at: 900 },
        hlc: { wall: 900, counter: 0, dev: 'dev-b' },
        carrier: { dev: 'dev-b', seq: 1 },
      },
    ],
  }
  const forest = [b]
  normalizeOrds(forest)
  const store = new BlockStore(forest)
  return { kb: new MemoryKb(store), store, block: b }
}

test('exist 翻转：块此刻不在 ⇒ 恢复，另一方改的内容跟着回来', () => {
  /**
   * 这是原先最缺的一条：块已经被删时，界面只给「保持删除 / 接受删除」——
   * 两颗按钮都通向同一个结果，另一边的编辑永久锁在冲突条目里（实测过：
   * A 删、B 改，两边都判出 content＋exist 两条冲突，而块是 deleted）。
   */
  const { kb, store, block } = existConflict(true)
  const entry = entriesOf(block)[0]!
  run(kb, (tx) => applyResolution(tx, { block, entry, action: 'flip' }))

  const after = store.undoLookup().get(block.id)!
  assert.equal(isDeleted(after), false, '块回到可见树里')
  assert.equal(plainText(after.content), '一边删一边改', '正文还在（恢复不是重建）')
  assert.equal(entriesOf(after).length, 0, '条目已摘')
})

test('exist 翻转：块此刻在 ⇒ 删掉（与「保留当前」配成两选一）', () => {
  const { kb, store, block } = existConflict(false)
  const entry = entriesOf(block)[0]!
  run(kb, (tx) => applyResolution(tx, { block, entry, action: 'flip' }))

  const after = store.undoLookup().get(block.id)!
  assert.equal(isDeleted(after), true, '块进回收站（可恢复）')
  assert.equal(entriesOf(after).length, 0)
})

/* ------------------------------------------------------------ 边界 */

test('最后一条解决 ⇒ 整袋连键摘掉（属性袋不留空壳）', () => {
  const { kb, store, block } = setup()
  const first = entriesOf(block)[0]!
  const second = entriesOf(block)[1]!
  run(kb, (tx) => applyResolution(tx, { block, entry: first, action: 'keep' }))
  // 第二次的 `block` 要用库里那一份（第一次之后 props 已经换了对象）
  const live = store.find(block.id)!
  const restEntry = entriesOf(live)[0]!
  assert.equal(restEntry.cellKey, second.cellKey)
  run(kb, (tx) => applyResolution(tx, { block: live, entry: restEntry, action: 'keep' }))

  const after = store.find(block.id)!
  assert.equal(after.props?._conflicts, undefined, '`_conflicts` 整键摘掉')
  assert.equal(after.props?._icon, 'lucide:star', '别的属性还在')
})

test('不可用的动作直接抛错（不静默写一半）', () => {
  const { kb, block } = setup()
  const entry = entriesOf(block).find((e) => e.cellKey.endsWith('#p:_icon'))!
  assert.throws(
    () => run(kb, (tx) => applyResolution(tx, { block, entry, action: 'both' as ConflictAction })),
    /not available/,
  )
})

test('正文冲突读不出 runs ⇒ 「改用另一版」抛错，而不是写一个空正文', () => {
  const b = mkBlock('x')
  b.props = {
    _conflicts: [
      {
        cellKey: `b:${b.id}#content`,
        value: { bad: true },
        hlc: { wall: 1, counter: 0, dev: 'd' },
        carrier: { dev: 'd', seq: 1 },
      },
    ],
  }
  const forest = [b]
  normalizeOrds(forest)
  const store = new BlockStore(forest)
  const kb = new MemoryKb(store)
  const entry = entriesOf(b)[0]!
  assert.equal(contentOf(entry), null)
  assert.throws(() => run(kb, (tx) => applyResolution(tx, { block: b, entry, action: 'take' })), /no runs/)
})

test('解决发得出 op（跨设备删除的形状前提）：整袋摘掉 ⇒ prop.delete', () => {
  const { kb, store, block } = setup()
  const entry = entriesOf(block).find((e) => e.cellKey.endsWith('#content'))!
  // 只留一条冲突，解决它 ⇒ 整袋空 ⇒ 应当发一条 `prop.delete`
  const live = store.find(block.id)!
  const iconEntry = entriesOf(live).find((e) => e.cellKey.endsWith('#p:_icon'))!
  run(kb, (tx) => applyResolution(tx, { block: live, entry: iconEntry, action: 'keep' }))
  const next = store.find(block.id)!
  const r = run(kb, (tx) => applyResolution(tx, { block: next, entry: entry.cellKey.endsWith('#content') ? entry : entriesOf(next)[0]!, action: 'keep' }))
  assert.ok(
    r.ops.some((o) => o.e === 'prop' && o.name === '_conflicts' && o.op === 'delete'),
    `应发一条 _conflicts 的删除 op：${JSON.stringify(r.ops.map((o) => [o.e, o.e === 'prop' ? o.name : '', o.e === 'prop' ? o.op : '']))}`,
  )
})
