/**
 * 同父兄弟块顺序的**增量持久化与冷重开**回归：
 *
 * `forestFingerprint` 忽略 `ord`、`workspaceToRowWrites` 会 `normalizeOrds`——
 * 两者都会掩盖「内存 `children` 对、盘上 `ord` 错」的故障。本测试用异序 id
 * （字典序故意与视觉序相反）＋ 真实临时 SQLite ＋ 只走 `rowWritesFor` 增量写 ＋
 * `rowsToWorkspace` 冷重开，钉住以下不变量：
 *   1. 撤销/重做（移动、插入）必须保留并还原 `ord`，不撞号、不退化为 `b.ord ?? b.id`；
 *   2. 层内已存在重复/缺失/乱序 `ord` 时，若 `insertAt` 触发重铺，所有 `ord` 改变的
 *      邻居必须进 `touched`／`rollback`／撤销捕获／增量 SQLite 写；
 *   3. 并发同键且按 `(ord, id)` 有序时，在有严格间隔的别处插入不重铺整层邻居；
 *   4. `Workset` 向已装父块补新子块时按 `(ord, id)` 落位，不盲目 push 到末尾；
 *   5. 直写路径 `applyMove` 同步维护 `ord`，与事务路径 `tx.move` 同口径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { Block } from '../src/core/model/model.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { applyMove } from '../src/core/model/tree.ts'
import { listHasOrder, normalizeOrds, ordsBetween } from '../src/core/model/order.ts'
import { rowWritesFor, rowsToWorkspace, workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { Workset } from '../src/core/storage/workset.ts'
import { applyOps } from '../src/core/kb/diff.ts'
import type { Op } from '../src/core/kb/types.ts'
import { applyRowWrites, openLibraryDb, readContentRows, replaceContentRows } from '../electron/library/sqlite.ts'

function mk(id: string, text = '', extra: Partial<Block> = {}): Block {
  return { id, content: textRuns(text), children: [], created: 100, modified: 100, ...extra }
}

function childIds(forest: readonly Block[], parentId: string): string[] {
  const stack: Block[] = [...forest]
  while (stack.length > 0) {
    const b = stack.pop()!
    if (b.id === parentId) return b.children.map((c) => c.id)
    for (const c of b.children) stack.push(c)
  }
  return []
}

function findBlock(forest: readonly Block[], id: string): Block | undefined {
  const stack: Block[] = [...forest]
  while (stack.length > 0) {
    const b = stack.pop()!
    if (b.id === id) return b
    for (const c of b.children) stack.push(c)
  }
  return undefined
}

function withTempDb(fn: (dbPath: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'qua-sib-order-'))
  try {
    fn(join(dir, 'qua.db'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function seedDb(dbPath: string, blocks: Block[]): void {
  const opened = openLibraryDb(dbPath)
  assert.ok(opened.status === 'created' || opened.status === 'ok')
  const writes = workspaceToRowWrites({ blocks, activeId: blocks[0]?.id ?? '', savedAt: 1 })
  replaceContentRows(opened.db, writes)
  opened.db.close()
}

function commitOps(dbPath: string, blocks: Block[], ops: readonly Op[]): void {
  const opened = openLibraryDb(dbPath)
  assert.equal(opened.status, 'ok')
  const writes = rowWritesFor({ blocks, activeId: blocks[0]?.id ?? '', savedAt: 2 }, ops)
  applyRowWrites(opened.db, writes)
  opened.db.close()
}

function reopen(dbPath: string): { store: BlockStore; kb: MemoryKb } {
  const opened = openLibraryDb(dbPath)
  assert.equal(opened.status, 'ok')
  const raw = readContentRows(opened.db)
  opened.db.close()
  const ws = rowsToWorkspace(raw)
  const store = new BlockStore(ws.blocks)
  const kb = new MemoryKb(store, { now: () => 5000 })
  return { store, kb }
}

function ordSnapshot(blocks: readonly Block[]): Record<string, string | undefined> {
  return Object.fromEntries(blocks.map((b) => [b.id, b.ord]))
}

/** 构造异序 ID 夹具：视觉序与字典序故意打乱，保证按 id 兜底会立刻暴露错行 */
function outOfOrderJournalFixture(): { roots: Block[]; parentId: string } {
  const parentId = '01900000-parent'
  const children = [
    mk('z-quote-1', 'quote-1', { children: [mk('z-q1-line', 'q1')] }),
    mk('0-task-1', 'task-1', { children: [mk('m-task-1-sub', 'sub')] }),
    mk('y-task-2', 'task-2'),
    mk('1-task-3', 'task-3'),
    mk('x-task-4', 'task-4', { children: [mk('k-code', 'code')] }),
    mk('2-task-5', 'task-5'),
    mk('w-task-6', 'task-6'),
    mk('3-task-7', 'task-7'),
    mk('v-quote-2', 'quote-2', { children: [mk('v-q2-line', 'q2')] }),
  ]
  const day = mk('01900000-day', '2026-12-20', {
    props: { _date: '2026-12-20' },
    children: [mk(parentId, 'section', { children })],
  })
  const roots = [day]
  normalizeOrds(roots)
  return { roots, parentId }
}

test('撤销移动必须还原 ord：不与目标层兄弟撞号，冷重开顺序与内存一致', () => {
  withTempDb((dbPath) => {
    const { roots, parentId } = outOfOrderJournalFixture()
    seedDb(dbPath, roots)

    const { store, kb } = reopen(dbPath)
    const beforeIds = childIds(store.blocks, parentId)
    const div = mk('a-divider', 'label')

    const ins = kb.tx((tx) => tx.insert(div, parentId, 8))
    store.record(ins.undo, null, 'structural', 1000)
    commitOps(dbPath, store.blocks, ins.ops)
    const afterInsertIds = childIds(store.blocks, parentId)
    const divOrdAfterInsert = findBlock(store.blocks, div.id)!.ord!

    // 缩进到 task-1 下再撤销（真实 op_log 中出现无 ord 的撤销 op）
    const mov = kb.tx((tx) => tx.move(div.id, '0-task-1', 1))
    store.record(mov.undo, null, 'structural', 2000)
    commitOps(dbPath, store.blocks, mov.ops)
    assert.notEqual(findBlock(store.blocks, div.id)!.ord, divOrdAfterInsert)

    const undone = store.undo('test', null)!
    commitOps(dbPath, store.blocks, undone.ops)
    assert.deepEqual(childIds(store.blocks, parentId), afterInsertIds)
    assert.equal(findBlock(store.blocks, div.id)!.ord, divOrdAfterInsert, '撤销移动必须把 ord 还原')

    const reopened1 = reopen(dbPath)
    assert.deepEqual(childIds(reopened1.store.blocks, parentId), afterInsertIds, '冷重开后撤销位置不能错')
    assert.equal(listHasOrder(findBlock(reopened1.store.blocks, parentId)!.children), true, '兄弟 ord 不能出现撞号')

    // 重做 → 冷重开也要稳定
    const redone = store.redo('test', null)!
    commitOps(dbPath, store.blocks, redone.ops)
    const reopened2 = reopen(dbPath)
    assert.deepEqual(childIds(reopened2.store.blocks, parentId), beforeIds)
    assert.deepEqual(
      childIds(reopened2.store.blocks, '0-task-1'),
      ['m-task-1-sub', div.id],
      '重做缩进并冷重开后，子块位置与顺序必须一致',
    )
  })
})

test('插入后撤销再重做：genesis 带回 ord，不退化为 b.id 导致冷重开跳到层首', () => {
  withTempDb((dbPath) => {
    const { roots, parentId } = outOfOrderJournalFixture()
    seedDb(dbPath, roots)

    const { store, kb } = reopen(dbPath)
    // 故意使用字典序极小的 id（模拟 uuidv7Hex `'019...' < 'a0'`）
    const fresh = mk('00000000-new-item', 'new')
    const ins = kb.tx((tx) => tx.insert(fresh, parentId, 2))
    store.record(ins.undo, null, 'structural', 1000)
    commitOps(dbPath, store.blocks, ins.ops)
    const expected = childIds(store.blocks, parentId)
    const expectedOrd = findBlock(store.blocks, fresh.id)!.ord!

    const undone = store.undo('test', null)!
    commitOps(dbPath, store.blocks, undone.ops)
    assert.equal(findBlock(store.blocks, fresh.id), undefined)

    const redone = store.redo('test', null)!
    commitOps(dbPath, store.blocks, redone.ops)
    assert.deepEqual(childIds(store.blocks, parentId), expected)
    assert.equal(findBlock(store.blocks, fresh.id)!.ord, expectedOrd, '重做插入必须保留原 ord')

    const reopened = reopen(dbPath)
    assert.deepEqual(childIds(reopened.store.blocks, parentId), expected, '冷重开不能把新块按 id 排到层首')
    assert.notEqual(findBlock(reopened.store.blocks, fresh.id)!.ord, fresh.id)
  })
})

test('并发同键且按 (ord,id) 有序时：在严格间隔处插入不重铺邻居', () => {
  withTempDb((dbPath) => {
    const parentId = 'p'
    const a = mk('a-id', 'a', { ord: 'a1' })
    const b = mk('b-id', 'b', { ord: 'a1' })
    const c = mk('c-id', 'c', { ord: 'a2' })
    const d = mk('d-id', 'd', { ord: 'a3' })
    const root = mk(parentId, 'root', { children: [a, b, c, d] })
    const opened = openLibraryDb(dbPath)
    assert.equal(opened.status, 'created')
    // 绕过 workspaceToRowWrites 的 normalizeOrds，直接模拟并发同键落盘
    applyRowWrites(
      opened.db,
      [root, a, b, c, d].map((x) => ({
        table: 'Block' as const,
        op: 'upsert' as const,
        key: { id: x.id },
        values: {
          content: JSON.stringify(x.content),
          parent: x.id === parentId ? null : parentId,
          ord: x.ord ?? 'a0',
          created: x.created,
          modified: x.modified,
        },
      })),
    )
    opened.db.close()

    const { store, kb } = reopen(dbPath)
    const x = mk('0-x', 'x')
    const res = kb.tx((tx) => tx.insert(x, parentId, 3))
    const posIds = res.ops
      .filter((o) => o.e === 'block' && o.op === 'upsert' && o.value.parent !== undefined)
      .map((o) => (o as { id: string }).id)
    assert.deepEqual(posIds, [x.id], '在严格间隔处插入只写新块，不重铺同键邻居')
    assert.equal(findBlock(store.blocks, 'a-id')!.ord, 'a1')
    assert.equal(findBlock(store.blocks, 'b-id')!.ord, 'a1')

    commitOps(dbPath, store.blocks, res.ops)
    const reopened = reopen(dbPath)
    assert.deepEqual(childIds(reopened.store.blocks, parentId), ['a-id', 'b-id', 'c-id', '0-x', 'd-id'])
  })
})

test('在同键两块之间插入（prev === next）触发重铺：所有改动邻居均落盘，撤销/重做/重开全一致', () => {
  withTempDb((dbPath) => {
    const parentId = 'p'
    const a = mk('a-id', 'a', { ord: 'a1' })
    const b = mk('b-id', 'b', { ord: 'a1' })
    const c = mk('c-id', 'c', { ord: 'a2' })
    const root = mk(parentId, 'root', { children: [a, b, c] })
    const opened = openLibraryDb(dbPath)
    assert.equal(opened.status, 'created')
    applyRowWrites(
      opened.db,
      [root, a, b, c].map((x) => ({
        table: 'Block' as const,
        op: 'upsert' as const,
        key: { id: x.id },
        values: {
          content: JSON.stringify(x.content),
          parent: x.id === parentId ? null : parentId,
          ord: x.ord ?? 'a0',
          created: x.created,
          modified: x.modified,
        },
      })),
    )
    opened.db.close()

    const { store, kb } = reopen(dbPath)
    const y = mk('0-y', 'y')
    const res = kb.tx((tx) => tx.insert(y, parentId, 1))
    store.record(res.undo, null, 'structural', 1000)
    commitOps(dbPath, store.blocks, res.ops)

    const memOrder = childIds(store.blocks, parentId)
    assert.deepEqual(memOrder, ['a-id', '0-y', 'b-id', 'c-id'])
    const reopened1 = reopen(dbPath)
    assert.deepEqual(childIds(reopened1.store.blocks, parentId), memOrder, '被重铺的邻居必须一起落盘')
    assert.equal(listHasOrder(findBlock(reopened1.store.blocks, parentId)!.children), true)

    // 撤销 → 回到原同键状态且冷重开一致
    const undone = store.undo('test', null)!
    commitOps(dbPath, store.blocks, undone.ops)
    const reopened2 = reopen(dbPath)
    assert.deepEqual(childIds(reopened2.store.blocks, parentId), ['a-id', 'b-id', 'c-id'])
    assert.equal(findBlock(reopened2.store.blocks, 'a-id')!.ord, 'a1')
    assert.equal(findBlock(reopened2.store.blocks, 'b-id')!.ord, 'a1')

    // 重做 → 冷重开仍一致
    const redone = store.redo('test', null)!
    commitOps(dbPath, store.blocks, redone.ops)
    const reopened3 = reopen(dbPath)
    assert.deepEqual(childIds(reopened3.store.blocks, parentId), memOrder)
  })
})

test('事务重铺后抛错：回滚必须恢复所有被重铺邻居的旧 ord', () => {
  const parentId = 'p'
  const a = mk('a-id', 'a', { ord: 'a1' })
  const b = mk('b-id', 'b', { ord: 'a1' })
  const c = mk('c-id', 'c', { ord: 'a2' })
  const root = mk(parentId, 'root', { children: [a, b, c] })
  const store = new BlockStore([root])
  const kb = new MemoryKb(store)
  const before = ordSnapshot(root.children)

  assert.throws(() => {
    kb.tx((tx) => {
      tx.insert(mk('0-y', 'y'), parentId, 1)
      throw new Error('boom')
    })
  }, /boom/)

  assert.deepEqual(root.children.map((x) => x.id), ['a-id', 'b-id', 'c-id'])
  assert.deepEqual(ordSnapshot(root.children), before, '回滚后邻居 ord 必须逐项还原')
})

test('模拟真实故障链（插入分割线→缩进→撤销→多块搬移→单块移动→再编辑→二次重开）全程稳定', () => {
  withTempDb((dbPath) => {
    const { roots, parentId } = outOfOrderJournalFixture()
    seedDb(dbPath, roots)

    const { store, kb } = reopen(dbPath)
    const div = mk('00-div-label', 'label')

    // 1. 插入分割线到 task-7 后，缩进到 task-1 下，再撤销缩进
    const ins = kb.tx((tx) => tx.insert(div, parentId, 8))
    store.record(ins.undo, null, 'structural', 1000)
    commitOps(dbPath, store.blocks, ins.ops)

    const indent = kb.tx((tx) => tx.move(div.id, '0-task-1', 1))
    store.record(indent.undo, null, 'structural', 2000)
    commitOps(dbPath, store.blocks, indent.ops)

    const undoIndent = store.undo('test', null)!
    commitOps(dbPath, store.blocks, undoIndent.ops)

    const r1 = reopen(dbPath)
    assert.deepEqual(childIds(r1.store.blocks, parentId), childIds(store.blocks, parentId), '第一次冷重开一致')

    // 2. 多块搬移（与 moveBlocksTo 同形：先原位 no-op，再追加，再逆序插回）
    const group = ['1-task-3', 'x-task-4', '2-task-5', 'w-task-6', '3-task-7']
    const batch = r1.kb.tx((tx) => {
      const parent = findBlock(r1.store.blocks, parentId)!
      for (const id of group) {
        const idx = parent.children.findIndex((c) => c.id === id)
        tx.move(id, parentId, idx)
      }
      for (const id of group) tx.move(id, parentId, Number.MAX_SAFE_INTEGER)
      for (let i = group.length - 1; i >= 0; i--) tx.move(group[i]!, parentId, 3)
    })
    commitOps(dbPath, r1.store.blocks, batch.ops)
    const r2 = reopen(dbPath)
    assert.deepEqual(childIds(r2.store.blocks, parentId), childIds(r1.store.blocks, parentId), '多块搬移冷重开一致')

    // 3. 单块移动 task-1 到 quote-1 后
    const mv = r2.kb.tx((tx) => tx.move('0-task-1', parentId, 1))
    commitOps(dbPath, r2.store.blocks, mv.ops)
    const r3 = reopen(dbPath)
    assert.deepEqual(childIds(r3.store.blocks, parentId), childIds(r2.store.blocks, parentId), '单块移动冷重开一致')

    // 4. 再编辑（插入新块）并二次冷重开
    const tail = mk('000-new-tail', 'tail')
    const ins2 = r3.kb.tx((tx) => tx.insert(tail, parentId, 0))
    commitOps(dbPath, r3.store.blocks, ins2.ops)
    const r4 = reopen(dbPath)
    assert.deepEqual(childIds(r4.store.blocks, parentId), childIds(r3.store.blocks, parentId), '再编辑并二次冷重开一致')
    assert.equal(listHasOrder(findBlock(r4.store.blocks, parentId)!.children), true)
  })
})

test('已存在重复 ord 的旧层：直接做 moveBlocksTo 多块移动并增量落盘，冷重开与内存一致', () => {
  withTempDb((dbPath) => {
    const parentId = 'p'
    const blocks = [
      mk('z-q1', 'q1', { ord: 'a0' }),
      mk('0-t1', 't1', { ord: 'a1' }),
      mk('y-d0', 'd0', { ord: 'a1' }), // 旧库撞号
      mk('1-t2', 't2', { ord: 'a2' }),
      mk('x-t3', 't3', { ord: 'a3' }),
      mk('2-t4', 't4', { ord: 'a4' }),
      mk('w-q2', 'q2', { ord: 'a5' }),
    ]
    const root = mk(parentId, 'root', { children: blocks })
    const opened = openLibraryDb(dbPath)
    assert.equal(opened.status, 'created')
    applyRowWrites(
      opened.db,
      [root, ...blocks].map((x) => ({
        table: 'Block' as const,
        op: 'upsert' as const,
        key: { id: x.id },
        values: {
          content: JSON.stringify(x.content),
          parent: x.id === parentId ? null : parentId,
          ord: x.ord ?? 'a0',
          created: x.created,
          modified: x.modified,
        },
      })),
    )
    opened.db.close()

    const { store, kb } = reopen(dbPath)
    const mv = kb.tx((tx) => tx.move('0-t1', parentId, 0))
    commitOps(dbPath, store.blocks, mv.ops)
    const memOrder = childIds(store.blocks, parentId)
    const r = reopen(dbPath)
    assert.deepEqual(childIds(r.store.blocks, parentId), memOrder, '旧层撞号后的移动必须保持内存与冷重开一致')
  })
})

test('Workset 向已装父块补新子块按 (ord,id) 落位，不 push 到末尾破坏有序性', () => {
  const store = new BlockStore([])
  const workset = new Workset(store)
  const keys = ordsBetween(null, null, 3)

  // 先装父块和第 3 个子块
  workset.loadBlocks({
    blocks: [
      { id: 'p', parent: null, ord: 'a0', content: '[]', created: 1, modified: 1 },
      { id: 'c3', parent: 'p', ord: keys[2]!, content: '[]', created: 1, modified: 1 },
    ],
    props: [],
    aliases: [],
    lists: [],
    meta: {},
  })
  // 再装同一个父块（已装）和更靠前的第 1 个子块
  workset.loadBlocks({
    blocks: [
      { id: 'p', parent: null, ord: 'a0', content: '[]', created: 1, modified: 1 },
      { id: 'c1', parent: 'p', ord: keys[0]!, content: '[]', created: 1, modified: 1 },
    ],
    props: [],
    aliases: [],
    lists: [],
    meta: {},
  })
  assert.deepEqual(childIds(store.blocks, 'p'), ['c1', 'c3'], '已装父块补缺子块必须按 (ord,id) 落位')
})

test('applyMove 直写路径同步更新 ord，不再留下旧 ord', () => {
  const a = mk('z-a', 'a')
  const b = mk('0-b', 'b')
  const c = mk('m-c', 'c')
  const doc = { roots: [a, b, c] }
  normalizeOrds(doc.roots)
  assert.equal(applyMove(doc, 'z-a', { parentId: null, index: 2 }), true)
  assert.deepEqual(doc.roots.map((x) => x.id), ['0-b', 'm-c', 'z-a'])
  assert.equal(listHasOrder(doc.roots), true, 'applyMove 后 ord 必须与 children 严格同序')
})

test('applyOps 回退 prev 分支时仍写入有效 ord，且空串 ord 不算合法键', () => {
  const a = mk('z-a', 'a', { ord: '' })
  const b = mk('0-b', 'b', { ord: 'a1' })
  const forest = [a, b]
  applyOps(forest, [
    { e: 'block', id: '0-b', op: 'upsert', value: { parent: null, prev: null, ord: 'a0' }, at: 1 },
  ])
  assert.deepEqual(forest.map((x) => x.id), ['0-b', 'z-a'])
  assert.equal(forest[0]!.ord, 'a0', '即使同层混有空串 ord 回退到 prev，也要同步写入 op 携带的 ord')
})

test('insertAt 遇到已有兄弟列表缺 ord 或逆序时，增量写覆盖全部被改写的邻居', () => {
  withTempDb((dbPath) => {
    const parentId = 'p'
    const root = mk(parentId, 'root', {
      children: [
        mk('z-1', '1', { ord: 'a5' }),
        mk('0-2', '2', { ord: 'a2' }), // 逆序！
        mk('m-3', '3', { ord: 'a9' }),
      ],
    })
    const opened = openLibraryDb(dbPath)
    assert.equal(opened.status, 'created')
    applyRowWrites(
      opened.db,
      [root, ...root.children].map((x) => ({
        table: 'Block' as const,
        op: 'upsert' as const,
        key: { id: x.id },
        values: {
          content: JSON.stringify(x.content),
          parent: x.id === parentId ? null : parentId,
          ord: x.ord ?? 'a0',
          created: x.created,
          modified: x.modified,
        },
      })),
    )
    opened.db.close()

    const store = new BlockStore([root])
    const kb = new MemoryKb(store)
    const fresh = mk('00-new', 'new')
    const r = kb.tx((tx) => tx.insert(fresh, parentId, 1))
    commitOps(dbPath, store.blocks, r.ops)
    const reopened = reopen(dbPath)
    assert.deepEqual(
      childIds(reopened.store.blocks, parentId),
      ['z-1', '00-new', '0-2', 'm-3'],
      '逆序层被重铺时，所有改写过的邻居必须落盘',
    )
  })
})
