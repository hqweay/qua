/**
 * 派生行流的回归：同一条 predicate 的计数与分页、只装本页来源、备注按来源块分页。
 * 同时用真实 SQLite 读面跑部分装载，钉住「页结果拼起来 == 整库口径」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLibraryDb, applyRowWrites, readContentRows, type RowWrite } from '../src/kernel/library/sqlite.ts'
import { readBlockTreeRows, readCandidatePage, readDocRows, readIdentityRows, readRelationsFor } from '../src/kernel/library/reads.ts'
import { rebuildDerivedWrites } from '../src/core/storage/derived-rows.ts'
import { rowsToWorkspace } from '../src/core/storage/db-rows.ts'
import type { QueryContext, QuerySpec } from '../src/core/query/query.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { Workset } from '../src/core/storage/workset.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { LibraryClient } from '../src/core/storage/library-client.ts'
import { createDerivedRowStream } from '../src/app/boot/derived-stream.ts'
import { countDerivedByScan } from '../src/app/wiring/derived-count.ts'
import { DerivedRowWindow, RowWindow } from '../src/core/views/row-stream.ts'
import { derivedRecordsOf } from '../src/core/views/mount.ts'
import type { Block } from '../src/core/model/model.ts'

const dirs: string[] = []
process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
type Db = NonNullable<ReturnType<typeof openLibraryDb>['db']>
function tmpDb(): { db: Db; close: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'qua-derived-stream-'))
  dirs.push(dir)
  const opened = openLibraryDb(join(dir, 'qua.db'))
  assert.ok(opened.db)
  return { db: opened.db, close: () => opened.db!.close() }
}
function row(id: string, parent: string | null, ord: string | null, extra: Record<string, string | number | null> = {}): RowWrite {
  return { table: 'Block', op: 'upsert', key: { id }, values: { content: '[]', created: 1, modified: 1, parent, ord, ...extra } }
}
const runs = (...rs: (string | { to: string })[]): string =>
  JSON.stringify(rs.map((r) => (typeof r === 'string' ? { t: 'text', v: r } : { t: 'ref', to: r.to, id: `run-${Math.random().toString(36).slice(2, 8)}` })))

function seed(): RowWrite[] {
  return [
    row('PAGE_A', null, null),
    row('a1', 'PAGE_A', null),
    row('PAGE_B', null, 'PAGE_A'),
    row('b1', 'PAGE_B', null),
    row('b2', 'PAGE_B', 'b1'),
    row('n1', 'PAGE_B', 'b2'),
    { table: 'Block', op: 'update', key: { id: 'a1' }, values: { content: runs('被引用的一段') } },
    { table: 'Block', op: 'update', key: { id: 'b1' }, values: { content: runs('看 ', { to: 'PAGE_A' }) } },
    { table: 'Block', op: 'update', key: { id: 'b2' }, values: { content: runs('再看 ', { to: 'PAGE_A' }) } },
    {
      table: 'BlockProperty',
      op: 'upsert',
      key: { block: 'n1', name: '_annotates', pos: 0 },
      values: { multi: 0, value: JSON.stringify([{ block: 'a1', anno: 'anno1' }]) },
    },
    row('PAGE_C', null, 'PAGE_B'),
    row('c1', 'PAGE_C', null),
    { table: 'Block', op: 'update', key: { id: 'c1' }, values: { content: runs('第三页引用 ', { to: 'PAGE_A' }) } },
  ]
}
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
    async relations(ids, notesInSubtrees) {
      const rows = readRelationsFor(db, ids, notesInSubtrees)
      const state = (db.prepare('select value from meta where key = ?').all('derived_state') as { value: string }[])[0]?.value
      return { status: 'ok', value: { rows, ready: state === 'ready' } }
    },
  } as unknown as LibraryClient
}
function partialView(db: Db): { store: BlockStore; workset: Workset; kb: MemoryKb } {
  const store = new BlockStore([])
  const workset = new Workset(store)
  workset.loadDoc(readDocRows(db, ['PAGE_A']).rows, ['PAGE_A'])
  workset.loadBlocks(readIdentityRows(db), true)
  return { store, workset, kb: new MemoryKb(store) }
}
function queryPageFor(db: Db) {
  const fullKb = new MemoryKb(new BlockStore(rowsToWorkspace(readContentRows(db)).blocks))
  return async (spec: QuerySpec, ctx: QueryContext, after: string | null, limit: number) =>
    fullKb.queryPage(spec, { ...ctx }, after, limit)
}

test('部分装载：引用栏按页装载，计数来自关系表且页拼起来等于整库', async () => {
  const { db, close } = tmpDb()
  applyRowWrites(db, seed())
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const { store, workset, kb } = partialView(db)
  const host = kb.get('PAGE_A')!
  const stream = createDerivedRowStream({ client: readClient(db), workset, store, kb, queryPage: queryPageFor(db) }, host, 'refs', { refKind: 'all' })
  assert.deepEqual(await stream.count(), { kind: 'exact', value: 3 })
  const first = await stream.page(null, 1)
  assert.deepEqual(first.rows.map((r) => r.block.id), ['b1'])
  assert.equal(first.next !== null, true, '还有下一页，不能一次把全部来源装进来')
  const second = await stream.page(first.next, 2)
  assert.deepEqual(second.rows.map((r) => r.block.id), ['b2', 'c1'])
  assert.equal(second.next, null)
  const full = partialView(db)
  full.workset.loadBlocks(readContentRows(db), true)
  assert.deepEqual(
    derivedRecordsOf(full.kb.get('PAGE_A')!, full.kb, 'refs').map((r) => r.block.id),
    ['b1', 'b2', 'c1'],
  )
  close()
})

test('部分装载：备注栏按来源块分页，缺子级的来源在展开时再补', async () => {
  const { db, close } = tmpDb()
  applyRowWrites(db, seed())
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const { store, workset, kb } = partialView(db)
  const host = kb.get('PAGE_A')!
  const stream = createDerivedRowStream({ client: readClient(db), workset, store, kb }, host, 'notes', { refKind: 'all' })
  assert.deepEqual(await stream.count(), { kind: 'exact', value: 1 })
  const page = await stream.page(null, 1)
  assert.deepEqual(page.rows.map((r) => r.block.id), ['n1'])
  assert.equal(page.next, null)
  assert.equal(await stream.children(['n1']), true)
  assert.equal(store.childrenKnown('n1'), true)
  close()
})

test('部分装载：备注多页只解析本页 chunk，第二页仍能追加', async () => {
  const { db, close } = tmpDb()
  applyRowWrites(db, seed())
  applyRowWrites(db, [
    row('n2', 'PAGE_B', 'n1'),
    {
      table: 'BlockProperty',
      op: 'upsert',
      key: { block: 'n2', name: '_annotates', pos: 0 },
      values: { multi: 0, value: JSON.stringify([{ block: 'a1', anno: 'anno2' }]) },
    },
  ])
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const { store, workset, kb } = partialView(db)
  const host = kb.get('PAGE_A')!
  const stream = createDerivedRowStream({ client: readClient(db), workset, store, kb }, host, 'notes', { refKind: 'all' })
  assert.deepEqual(await stream.count(), { kind: 'exact', value: 2 })
  const seen: string[] = []
  let after: string | null = null
  do {
    const page = await stream.page(after, 1)
    seen.push(...page.rows.map((r) => r.block.id))
    after = page.next
  } while (after !== null)
  assert.deepEqual(new Set(seen), new Set(['n1', 'n2']))
  close()
})

test('DerivedRowWindow：逐页追加、游标到底、计数与行不重复', async () => {
  const store = new BlockStore([])
  const kb = new MemoryKb(store)
  const b1: Block = { id: 'b1', content: [{ id: 'r1', t: 'ref', to: 'h' }], children: [], created: 1, modified: 1 }
  const b2: Block = { id: 'b2', content: [{ id: 'r2', t: 'ref', to: 'h' }], children: [], created: 1, modified: 1 }
  const host: Block = { id: 'h', content: [], children: [], created: 1, modified: 1 }
  store.blocks.push(host, b1, b2)
  const stream = createDerivedRowStream({ client: null, workset: null, store, kb }, host, 'refs', { refKind: 'all' })
  const win = new DerivedRowWindow(stream, 1)
  await win.open()
  assert.equal(win.snapshot().rows.length, 1)
  assert.equal(win.snapshot().next !== null, true)
  await win.more()
  assert.equal(win.snapshot().rows.length, 2)
  assert.equal(win.snapshot().next, null)
  assert.equal(new Set(win.snapshot().rows.map((r) => r.block.id)).size, 2)
  win.dispose()
})

test('内存行流：按页消费与整库 derivedRecordsOf 逐条相同，不先算全量', async () => {
  const store = new BlockStore([])
  const kb = new MemoryKb(store)
  const host: Block = { id: 'h', content: [], children: [], created: 1, modified: 1 }
  const mk = (id: string, parent: string | null, ref: boolean): Block => ({
    id,
    content: ref ? [{ id: `${id}-ref`, t: 'ref', to: 'h' }] : [],
    children: [],
    created: 1,
    modified: 1,
    ...(parent === null ? {} : { props: {} }),
  })
  const b1 = mk('b1', null, true)
  const b2 = mk('b2', null, true)
  const b3 = mk('b3', null, true)
  store.blocks.push(host, b1, b2, b3)
  const full = derivedRecordsOf(host, kb, 'refs').map((r) => r.block.id)
  const stream = createDerivedRowStream({ client: null, workset: null, store, kb }, host, 'refs', { refKind: 'all' })
  const got: string[] = []
  let after: string | null = null
  do {
    const page = await stream.page(after, 1)
    got.push(...page.rows.map((r) => r.block.id))
    after = page.next
  } while (after !== null)
  assert.deepEqual(got, full)
  stream.dispose()
})

test('RowWindow.refresh(anchor)：锚点仍在时保留旧前缀位置，不回到第一页', async () => {
  let data = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8']
  const stream = {
    async page(after: string | null, limit: number) {
      const start = after === null ? 0 : Number(after)
      const end = Math.min(data.length, start + limit)
      return {
        rows: data.slice(start, end),
        next: end >= data.length ? null : String(end),
        revision: 1,
      }
    },
    dispose() {},
  }
  const win = new RowWindow(stream, { pageSize: 2 })
  await win.open()
  await win.more()
  assert.deepEqual(win.snapshot().rows, ['r0', 'r1', 'r2', 'r3'])
  data = ['new', 'r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8']
  await win.refresh('r2')
  const snap = win.snapshot()
  assert.equal(snap.rows.some((r) => r === 'r2'), true)
  assert.equal(snap.rows[0], 'new')
  assert.equal(snap.complete, false)
  win.dispose()
})

test('RowWindow.swap：换排序时旧行一直在，新的装到同样多才一次换过去', async () => {
  const all = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6']
  const streamOf = (data: string[]) => ({
    async page(after: string | null, limit: number) {
      const start = after === null ? 0 : Number(after)
      const end = Math.min(data.length, start + limit)
      return { rows: data.slice(start, end), next: end >= data.length ? null : String(end), revision: 1 }
    },
    dispose() {},
  })
  const win = new RowWindow(streamOf(all), { pageSize: 2 })
  await win.open()
  await win.more()
  const seen: number[] = []
  win.subscribe(() => seen.push(win.snapshot().rows.length))
  const done = win.swap(streamOf([...all].reverse()))
  assert.deepEqual(win.snapshot().rows, ['r0', 'r1', 'r2', 'r3'], '还没装好：旧行原样')
  await done
  assert.deepEqual(win.snapshot().rows, ['r6', 'r5', 'r4', 'r3'])
  assert.deepEqual(seen, [4], '只通知一次，行数没有先掉再涨')
  win.dispose()
})

test('部分装载的精确计数：成员/同类/属性使用者/当日新建不走全量加载', async () => {
  const { db, close } = tmpDb()
  const day = '2026-12-16'
  const start = Date.parse(`${day}T00:00:00`)
  const rows: RowWrite[] = [
    row('TAG', null, null),
    { table: 'BlockList', op: 'upsert', key: { block: 'TAG', list: 'tag' } },
    row('HOST', null, null),
    { table: 'BlockProperty', op: 'upsert', key: { block: 'HOST', name: '_tags', pos: 0 }, values: { multi: 1, value: JSON.stringify('TAG') } },
    row('M1', null, null),
    { table: 'BlockProperty', op: 'upsert', key: { block: 'M1', name: '_tags', pos: 0 }, values: { multi: 1, value: JSON.stringify('TAG') } },
    row('M2', null, null),
    { table: 'BlockProperty', op: 'upsert', key: { block: 'M2', name: '_tags', pos: 0 }, values: { multi: 1, value: JSON.stringify('TAG') } },
    row('DEF', null, null, { kind: 'text' }),
    row('S', null, null),
    { table: 'BlockProperty', op: 'upsert', key: { block: 'S', name: 'DEF', pos: 0 }, values: { multi: 0, value: JSON.stringify('v') } },
    row('J', null, null, { date: day }),
    row('P', null, null, { created: start + 1000, modified: start + 1000 }),
    { table: 'BlockList', op: 'upsert', key: { block: 'P', list: 'page' } },
    row('MHOST', null, null),
    { table: 'Block', op: 'update', key: { id: 'MHOST' }, values: { content: runs('Needle') } },
    row('MENTION', null, null),
    { table: 'Block', op: 'update', key: { id: 'MENTION' }, values: { content: runs('Needle here') } },
    row('MREF', null, null),
    { table: 'Block', op: 'update', key: { id: 'MREF' }, values: { content: runs('Needle ', { to: 'MHOST' }) } },
    row('MREF_TAG', null, null),
    { table: 'Block', op: 'update', key: { id: 'MREF_TAG' }, values: { content: runs('看 ', { to: 'TAG' }) } },
  ]
  applyRowWrites(db, rows)
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const view = partialView(db)
  view.workset.loadDoc(readDocRows(db, ['TAG']).rows, ['TAG'])
  view.workset.loadDoc(readDocRows(db, ['HOST']).rows, ['HOST'])
  view.workset.loadDoc(readDocRows(db, ['DEF']).rows, ['DEF'])
  view.workset.loadDoc(readDocRows(db, ['J']).rows, ['J'])
  view.workset.loadDoc(readDocRows(db, ['MHOST']).rows, ['MHOST'])
  const client = readClient(db)
  const mk = (hostId: string, source: 'members' | 'membersRefs' | 'same' | 'usedBy' | 'created' | 'mentions') =>
    createDerivedRowStream(
      {
        client,
        workset: view.workset,
        store: view.store,
        kb: view.kb,
        queryPage: queryPageFor(db),
        countFallback: (h, src, lens) => countDerivedByScan(client, view.kb.roots(), h, src, lens),
      },
      view.kb.get(hostId)!,
      source,
      { refKind: 'all' },
    )
  for (const [hostId, source, expected] of [
    ['TAG', 'members', 3],
    ['TAG', 'membersRefs', 4],
    ['HOST', 'same', 2],
    ['DEF', 'usedBy', 1],
    ['J', 'created', 1],
    ['MHOST', 'mentions', 1],
  ] as const) {
    const stream = mk(hostId, source)
    assert.deepEqual(await stream.count(), { kind: 'exact', value: expected }, `${source} count`)
    stream.dispose()
  }
  close()
})

test('备注栏：超过 IPC 512 个正文块、未加载的后代、重复锚、独立页面与软删子树；同一数据源过滤/计数/分页', async () => {
  const { db, close } = tmpDb()
  try {
    applyRowWrites(db, [
      ...seed(),
      ...Array.from({length: 530}, (_, i) => row('wide' + i, 'PAGE_A', i === 0 ? 'a1' : 'wide' + (i - 1))),
      row('deep', 'wide529', null),
      row('hidden', 'PAGE_A', 'wide529', { deleted: 9 }),
      row('hidden-child', 'hidden', null),
      row('n2', 'PAGE_B', 'n1', { content: runs('目标 Bravo') }),
      row('n3', 'PAGE_B', 'n2', { content: runs('外页 Charlie') }),
      row('n4', 'PAGE_B', 'n3', { content: runs('已删 Delta') }),
      { table: 'BlockProperty', op: 'upsert', key: { block: 'n2', name: '_annotates', pos: 0 }, values: { multi: 0, value: JSON.stringify([{block:'deep',anno:'deep-anno'}, {block:'a1',anno:'also-here'}]) } },
      { table: 'BlockProperty', op: 'upsert', key: { block: 'n3', name: '_annotates', pos: 0 }, values: { multi: 0, value: JSON.stringify([{block:'c1',anno:'other-anno'}]) } },
      { table: 'BlockProperty', op: 'upsert', key: { block: 'n4', name: '_annotates', pos: 0 }, values: { multi: 0, value: JSON.stringify([{block:'hidden-child',anno:'deleted-anno'}]) } },
    ])
    applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
    const store = new BlockStore([])
    const workset = new Workset(store)
    // 模拟窗口化：当前页和首块已加载，尾部后代尚不在工作集。
    workset.loadBlocks(readBlockTreeRows(db, ['a1'], false), true)
    const kb = new MemoryKb(store)
    const host = kb.get('PAGE_A')!
    assert.equal(kb.get('deep'), undefined)
    const deps = { client: readClient(db), workset, store, kb }
    const stream = createDerivedRowStream(deps, host, 'notes')
    assert.deepEqual(await stream.count(), { kind: 'exact', value: 2 })
    const seen: string[] = []
    let after: string | null = null
    do {
      const page = await stream.page(after, 1)
      seen.push(...page.rows.map(r => r.block.id))
      after = page.next
    } while (after !== null)
    assert.deepEqual(new Set(seen), new Set(['n1','n2']))
    assert.equal(seen.length, 2)
    assert.deepEqual(new Set(derivedRecordsOf(host,kb,'notes').map(r=>r.block.id)),new Set(seen), '筛选候选使用同一份已装载备注')
    assert.equal(kb.get('wide0'), undefined, '不为备注开窗装满大文档')
    const filtered = createDerivedRowStream(deps, host, 'notes', { lens: { filter: { text: 'Bravo' } } })
    assert.deepEqual((await filtered.page(null, 10)).rows.map(r=>r.block.id), ['n2'])
    assert.deepEqual(await filtered.count(), { kind: 'exact', value: 1 })
    const elsewhere = readClient(db)
    assert.equal((await elsewhere.relations(['PAGE_A'],true)).status,'ok')
    assert.deepEqual(readRelationsFor(db,['PAGE_C'],true).map(r=>r.from_id),['n3'])
    assert.deepEqual(readRelationsFor(db,['wide0'],true),[])
  } finally { close() }
})

test('内核在线时派生流必须注入 queryPage，缺失时立即报错而不是静默本地求值', () => {
  const store = new BlockStore([])
  const kb = new MemoryKb(store)
  const host: Block = { id: 'host', content: [], children: [], created: 1, modified: 1 }
  store.blocks.push(host)
  assert.throws(
    () => createDerivedRowStream({ client: null, workset: null, store, kb, kernel: true }, host, 'refs'),
    /queryPage/,
  )
})
