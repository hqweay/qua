/**
 * **自动化目标集的全库口径**：部分装载下，满足「如果」的块可能一块都没装进工作集。
 *
 * 判据三条：
 *   ① 只装了当前页时，别页里满足条件的块**在内存求值里看不见**——这就是要修的洞；
 *   ② `loadAutomationTargets` 之后，目标集与整库求值逐条相同（顺序也相同：分支序 → 文档序）；
 *   ③ 解析不把整库留在内存：候选页判完退回出发前的预算，留下的是命中块（连祖先链）。
 *
 * 走真实那一条路：真 SQLite ＋ 具名读面 ＋ 候选流分页（与查询视图同一个原语）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLibraryDb, applyRowWrites, readContentRows, type Db, type RowWrite } from '../src/kernel/library/sqlite.ts'
import { readBlockTreeRows, readCandidatePage, readDocRows, readIdentityRows } from '../src/kernel/library/reads.ts'
import { rebuildDerivedWrites } from '../src/core/storage/derived-rows.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { Workset } from '../src/core/storage/workset.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { LibraryClient } from '../src/core/storage/library-client.ts'
import type { QueryNode } from '../src/core/query/query.ts'
import { loadAutomationTargetBlocks, loadAutomationTargets } from '../src/app/boot/automation-targets.ts'

const dirs: string[] = []
process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

function block(id: string, parent: string | null, ord: string | null, extra: Record<string, string | number | null> = {}): RowWrite {
  return { table: 'Block', op: 'upsert', key: { id }, values: { content: '[]', created: 1, modified: 1, parent, ord, ...extra } }
}

function tmpDb(): { db: Db; close: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'qua-automation-targets-'))
  dirs.push(dir)
  const opened = openLibraryDb(join(dir, 'qua.db'))
  assert.ok(opened.db, `open failed: ${opened.status}`)
  return { db: opened.db, close: () => opened.db!.close() }
}

/**
 * 两页：PAGE_A 里一块（不带标签），PAGE_B 里 50 块、只有 b0 带 TAG。
 * `TAG` 按「标签」露面（`{tag}` 条件要有它）。
 */
function seed(): RowWrite[] {
  const rows: RowWrite[] = [
    block('PAGE_A', null, null),
    { table: 'Block', op: 'upsert', key: { id: 'a1' }, values: { content: '[]', created: 1, modified: 1, parent: 'PAGE_A', ord: null } },
    block('PAGE_B', null, 'PAGE_A'),
    block('TAG', null, 'PAGE_B'),
    { table: 'BlockList', op: 'upsert', key: { block: 'PAGE_A', list: 'page' } },
    { table: 'BlockList', op: 'upsert', key: { block: 'PAGE_B', list: 'page' } },
    { table: 'BlockList', op: 'upsert', key: { block: 'TAG', list: 'tag' } },
  ]
  let prev: string | null = null
  for (let i = 0; i < 50; i++) {
    const id = `b${String(i).padStart(2, '0')}`
    rows.push(block(id, 'PAGE_B', prev))
    prev = id
    if (i === 0) {
      rows.push({ table: 'BlockProperty', op: 'upsert', key: { block: id, name: '_tags', pos: 0 }, values: { multi: 1, value: JSON.stringify('TAG') } })
    }
  }
  return rows
}

/** 只走具名读面的库读端（本模块用到的那几格） */
function readClient(db: Db): LibraryClient {
  return {
    async doc(roots) {
      return { status: 'ok', value: readDocRows(db, roots) }
    },
    async blocks(ids) {
      return { status: 'ok', value: readBlockTreeRows(db, ids, false) }
    },
    async tree(ids, withChildren) {
      return { status: 'ok', value: readBlockTreeRows(db, ids, withChildren) }
    },
    async identity() {
      return { status: 'ok', value: readIdentityRows(db) }
    },
    async candidates(plan, page) {
      return { status: 'ok', value: readCandidatePage(db, plan, page) }
    },
  } as unknown as LibraryClient
}

/** 只装 PAGE_A（＋身份块）：工作集的真实首帧形状 */
function partialView(db: Db): { store: BlockStore; workset: Workset; kb: MemoryKb } {
  const store = new BlockStore([])
  const workset = new Workset(store)
  workset.loadDoc(readDocRows(db, ['PAGE_A']).rows, ['PAGE_A'])
  workset.loadBlocks(readIdentityRows(db), true)
  return { store, workset, kb: new MemoryKb(store) }
}

function depsOf(db: Db, view: { store: BlockStore; workset: Workset; kb: MemoryKb }) {
  return {
    client: readClient(db),
    workset: view.workset,
    store: view.store,
    matchIds: (when: QueryNode, ids: readonly string[], excludeIds: readonly string[]) =>
      view.kb.matchIds({ where: when }, ids, { excludeIds }).map((h) => h.blockId),
    query: (when: QueryNode) => view.kb.query({ where: when }).map((h) => h.blockId),
  }
}

test('部分装载：别页满足条件的块看不见；解析后目标集与整库相同，且不留整库', async () => {
  const { db, close } = tmpDb()
  applyRowWrites(db, seed())
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))

  const view = partialView(db)
  assert.equal(view.store.find('b00'), undefined, '只装了 PAGE_A：b00 不在内存里')
  assert.deepEqual(
    view.kb.query({ where: { tag: 'TAG' } }).map((h) => h.blockId),
    [],
    '内存求值看不到别页的命中（这就是要修的洞）',
  )
  const budget = view.store.loadedCount

  const ids = await loadAutomationTargets(depsOf(db, view), [{ tag: 'TAG' }], ['rule'])
  assert.deepEqual(ids, ['b00'], '全库口径：命中的是别页那块')

  // ③ 解析只回答 id、不装载：内存不随候选页长大（49 块非命中候选判完就退回预算）
  assert.equal(view.store.find('b00'), undefined, '解析本身不装命中块（列表只看前几行，开跑才装）')
  assert.ok(
    view.store.loadedCount <= budget,
    `解析后不该多留候选（budget=${budget}，实际 ${view.store.loadedCount}）`,
  )
  assert.equal(view.store.find('b01'), undefined, '非命中的候选不留')

  // 开跑前按目标装回来（连一层子级）：写与撤销都按块对象走
  await loadAutomationTargetBlocks(depsOf(db, view), ids)
  assert.ok(view.store.find('b00'), '命中块装回工作集（点它要能跑）')
  assert.ok(view.store.find('PAGE_B'), '祖先链一起装（派生格要真实父链）')
  close()
})

test('整库模式（没有工作集）：按内存求值，同一条出口', async () => {
  const { db, close } = tmpDb()
  applyRowWrites(db, seed())
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const store = new BlockStore([])
  new Workset(store).loadBlocks(readContentRows(db), true)
  const kb = new MemoryKb(store)
  const ids = await loadAutomationTargets(
    {
      client: readClient(db),
      workset: null,
      store,
      matchIds: (when, ids, excludeIds) =>
        kb.matchIds({ where: when }, ids, { excludeIds }).map((h) => h.blockId),
      query: (when) => kb.query({ where: when }).map((h) => h.blockId),
    },
    [{ tag: 'TAG' }],
    ['rule'],
  )
  assert.deepEqual(ids, ['b00'])
  close()
})
