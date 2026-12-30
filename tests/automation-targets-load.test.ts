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
import { rowWritesFor } from '../src/core/storage/db-rows.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { Workset } from '../src/core/storage/workset.ts'
import { mkBlock } from '../src/core/model/model.ts'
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
 * 两页：PAGE_A 里一块（不带标签），PAGE_B 里 450 块、只有 b0 带 TAG。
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
  for (let i = 0; i < 450; i++) {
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
  let candidatePages = 0
  const base = readClient(db)
  const candidates = Array.from({ length: 450 }, (_, i) => `b${String(i).padStart(2, '0')}`)
  const client = { ...base, candidates: async (_plan: Parameters<LibraryClient['candidates']>[0], page: Parameters<LibraryClient['candidates']>[1]) => {
    candidatePages++
    const start = page.after === null ? 0 : candidates.indexOf(page.after) + 1
    const ids = candidates.slice(start, start + 400)
    return { status: 'ok' as const, value: { ids, next: start + ids.length < candidates.length ? ids.at(-1)! : null } }
  } } as unknown as LibraryClient

  const ids = await loadAutomationTargets({ ...depsOf(db, view), client }, [{ tag: 'TAG' }], ['rule'])
  assert.deepEqual(ids, ['b00'], '全库口径：命中的是别页那块')
  assert.equal(candidatePages, 2, '450 candidates are processed in two bounded pages')

  // ③ 解析只回答 id、不装载：两页共 449 块非命中候选判完后退回预算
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

test('候选页等待期间新建的未保存块不被预算淘汰，结构写仍能落库', async () => {
  const { db, close } = tmpDb()
  applyRowWrites(db, seed())
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const view = partialView(db)
  let entered!: () => void
  const waiting = new Promise<void>((resolve) => { entered = resolve })
  let release!: (value: { status: 'ok'; value: { ids: string[]; next: null } }) => void
  const delayedPage = new Promise<{ status: 'ok'; value: { ids: string[]; next: null } }>((resolve) => { release = resolve })
  const base = readClient(db)
  const client = { ...base, candidates: async () => { entered(); return delayedPage } } as unknown as LibraryClient
  const deps = { ...depsOf(db, view), client }

  const loading = loadAutomationTargets(deps, [{ tag: 'TAG' }], ['rule'])
  await waiting
  const child = mkBlock('typed while candidate page is pending')
  const edit = view.kb.tx((tx) => tx.insert(child, 'PAGE_A', 0))
  assert.ok(edit.ops.some((op) => op.e === 'block' && op.id === child.id && op.op === 'upsert'))
  release({ status: 'ok', value: { ids: [], next: null } })
  assert.deepEqual(await loading, [])

  assert.ok(view.store.find(child.id), 'the in-flight edit must remain in the current document')
  const writes = rowWritesFor({ blocks: view.store.blocks, activeId: 'PAGE_A', savedAt: 2 }, edit.ops)
  assert.ok(writes.some((write) => write.table === 'Block' && write.op === 'upsert' && write.key.id === child.id))
  assert.ok(!writes.some((write) => write.table === 'Block' && write.op === 'delete' && write.key.id === child.id))
  applyRowWrites(db, writes)
  assert.ok(readContentRows(db).blocks.some((row) => row.id === child.id), 'the pending structural write must survive a round trip')
  close()
})

test('页收据不摘掉混有旧分支的祖先，也不摘活跃根下被修改的候选', () => {
  const rows = {
    blocks: [
      { id: 'root', content: '[]', created: 1, modified: 1, parent: null, ord: 'a' },
      { id: 'keep', content: '[]', created: 1, modified: 1, parent: 'root', ord: 'a' },
      { id: 'batch', content: '[]', created: 1, modified: 1, parent: 'root', ord: 'b' },
      { id: 'old-child', content: '[]', created: 1, modified: 1, parent: 'batch', ord: 'a' },
      { id: 'new-child', content: '[]', created: 1, modified: 1, parent: 'batch', ord: 'b' },
    ],
    props: [], aliases: [], lists: [], meta: {},
  }
  const store = new BlockStore([])
  const workset = new Workset(store)
  workset.loadBlocks(rows, true)
  assert.equal(workset.trim(4, new Set(['batch', 'new-child'])), 1)
  assert.ok(store.find('root'))
  assert.ok(store.find('batch'), 'mixed old/new subtree root remains')
  assert.ok(store.find('old-child'), 'older child outside the page receipt remains')
  assert.equal(store.find('new-child'), undefined, 'safe page-owned leaf is released')

  const liveRootId = mkBlock('active root').id
  const liveStore = new BlockStore([])
  const liveWorkset = new Workset(liveStore)
  liveWorkset.loadBlocks({ blocks: [{ id: liveRootId, content: '[]', created: 1, modified: 1, parent: null, ord: liveRootId }], props: [], aliases: [], lists: [], meta: {} }, true)
  const liveRoot = liveStore.find(liveRootId)!
  liveWorkset.pin([liveRootId])
  const candidate = mkBlock('candidate')
  liveRoot.children.push(candidate)
  liveStore.indexLoaded([{ block: candidate, parent: liveRootId }])
  liveStore.markCreated([candidate.id])
  const kb = new MemoryKb(liveStore)
  kb.tx((tx) => tx.patch(candidate.id, (block) => { block.content = mkBlock('edited candidate').content }))
  assert.equal(liveWorkset.trim(1, new Set([candidate.id])), 0, 'pinned ancestor protects a changed candidate')
  assert.ok(liveStore.find(candidate.id))
})

test('候选页事务编辑保留本页对象，同时下一页仍按收据释放', async () => {
  const { db, close } = tmpDb()
  applyRowWrites(db, [...seed(), block('active-candidate', 'PAGE_A', 'z'), block('next-candidate', 'PAGE_A', 'zz')])
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const store = new BlockStore([])
  const workset = new Workset(store)
  workset.loadBlocks(readBlockTreeRows(db, ['PAGE_A'], false), true)
  const kb = new MemoryKb(store)
  let pathEntered!: () => void
  const waiting = new Promise<void>((resolve) => { pathEntered = resolve })
  let release!: () => void
  const delayedPath = new Promise<void>((resolve) => { release = resolve })
  let mainPages = 0
  let pathPages = 0
  const base = readClient(db)
  const client = {
    ...base,
    candidates: async (plan: Parameters<LibraryClient['candidates']>[0]) => {
      if (plan.k === 'tagPath') {
        pathPages++
        if (pathPages === 1) {
          pathEntered()
          await delayedPath
        }
        return { status: 'ok' as const, value: { ids: [], next: null } }
      }
      mainPages++
      return mainPages === 1
        ? { status: 'ok' as const, value: { ids: ['active-candidate'], next: 'after-first-page' } }
        : { status: 'ok' as const, value: { ids: ['next-candidate'], next: null } }
    },
  } as unknown as LibraryClient
  const loading = loadAutomationTargets({
    client,
    workset,
    store,
    matchIds: (when, ids, excludeIds) => kb.matchIds({ where: when }, ids, { excludeIds }).map((h) => h.blockId),
    query: (when) => kb.query({ where: when }).map((h) => h.blockId),
  }, [{ all: [{ tag: 'TAG' }, { related: { to: 'TAG', path: 'tagBacklinks' } }] }])
  await waiting
  assert.ok(store.find('active-candidate'), 'the delayed path request runs after candidate materialization')
  const edit = kb.tx((tx) => tx.patch('active-candidate', (candidate) => { candidate.content = mkBlock('edited during match').content }))
  release()
  await loading
  assert.ok(store.find('active-candidate'), 'a user transaction during the page keeps its candidate loaded')
  assert.equal(store.find('next-candidate'), undefined, 'a later untouched page still releases its own candidate')
  assert.ok(rowWritesFor({ blocks: store.blocks, activeId: 'PAGE_A', savedAt: 3 }, edit.ops).some(
    (write) => write.table === 'Block' && write.op === 'update' && write.key.id === 'active-candidate',
  ))
  close()
})

test('候选页中途读失败，只清理已由该页 materialize 的行', async () => {
  const { db, close } = tmpDb()
  applyRowWrites(db, seed())
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const store = new BlockStore([])
  const workset = new Workset(store)
  workset.loadDoc(readDocRows(db, ['PAGE_A']).rows, ['PAGE_A'])
  const kb = new MemoryKb(store)
  const base = readClient(db)
  const client = { ...base, candidates: async () => { throw new Error('synthetic candidate read failure') } } as unknown as LibraryClient
  await assert.rejects(
    () => loadAutomationTargets({
      client,
      workset,
      store,
      matchIds: (when, ids, excludeIds) => kb.matchIds({ where: when }, ids, { excludeIds }).map((h) => h.blockId),
      query: (when) => kb.query({ where: when }).map((h) => h.blockId),
    }, [{ tag: 'TAG' }]),
    /synthetic candidate read failure/,
  )
  assert.equal(store.find('TAG'), undefined, 'the named tag loaded before the failing page is reclaimed')
  assert.ok(store.find('PAGE_A'), 'pre-existing document remains')
  close()
})
