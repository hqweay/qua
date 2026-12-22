/**
 * **全量索引重建的修复验收**：把派生表与 FTS 故意弄脏/漏/多出孤儿行，跑统一入口后
 * 必须等于从内容行重算的基准；内容/属性/地址/露面/设置一行不改；失败保持 pending。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cut } from 'jieba-wasm'
import { pinyin } from 'pinyin-pro'
import { applyRowWrites, openLibraryDb, readContentRows, searchFts, type Db } from '../src/kernel/library/sqlite.ts'
import { readBlockRows, readDocRows, readIndexChildren, readRootIds } from '../src/kernel/library/reads.ts'
import { rebuildAllIndexes } from '../src/app/boot/rebuild-indexes.ts'
import { rebuildFtsStreaming } from '../src/app/boot/fts-rebuild.ts'
import { SearchIndexer, tokenizeManyWith } from '../src/app/search/indexer.ts'
import { tokenizeText, type TokenizedText } from '../src/core/search/tokenizer.ts'
import { compileMatch } from '../src/core/search/query.ts'
import { FTS_TOKENIZER_VERSION } from '../src/core/search/tokenizer.ts'
import { DERIVED_PATH_VERSION, META_KEYS } from '../src/core/identity/library.ts'
import { journalId } from '../src/core/identity/journal.ts'
import { workspaceToRowWrites, type RowWrite } from '../src/core/storage/db-rows.ts'
import { derivedFingerprint, derivedRowsOf } from '../src/core/storage/derived-rows.ts'
import { rowsToWorkspace } from '../src/core/storage/db-rows.ts'
import type { Block } from '../src/core/model/model.ts'
import type { LibraryClient } from '../src/core/storage/library-client.ts'

const tokenize = (text: string): TokenizedText => tokenizeText(text, cut, pinyin as never)
const indexerOf = (): SearchIndexer => new SearchIndexer(undefined, tokenizeManyWith(tokenize))
const id = (c: string): string => c.repeat(32)

function makeForest(): Block[] {
  const tag: Block = {
    id: id('a'),
    content: [],
    children: [],
    created: 1,
    modified: 1,
    props: { _aliases: ['标签一'], _lists: ['tag'] },
  }
  const pageB: Block = {
    id: id('b'),
    content: [],
    children: [
      {
        id: id('c'),
        content: [{ id: 'c1', t: 'text', v: '目标页里的正文内容' }],
        children: [],
        created: 1,
        modified: 1,
      },
    ],
    created: 1,
    modified: 1,
    props: { _aliases: ['页二'], _lists: ['page'] },
  }
  const ref: Block = {
    id: id('d'),
    content: [
      { id: 'd1', t: 'text', v: '看这篇 ' },
      { id: 'd2', t: 'ref', to: id('b') },
      { id: 'd3', t: 'text', v: ' 还有 ' },
      { id: 'd4', t: 'ref', to: journalId('2026-01-02'), date: '2026-01-02' },
    ],
    children: [],
    created: 1,
    modified: 1,
    props: { _aliases: ['备注块'], _tags: [id('a')] },
  }
  const pageA: Block = {
    id: id('e'),
    content: [],
    children: [ref],
    created: 1,
    modified: 1,
    props: { _aliases: ['页一'], _lists: ['page'] },
  }
  return [pageA, pageB, tag]
}

function freshDb(forest: Block[]): { db: Db; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'qua-rebuild-indexes-'))
  const opened = openLibraryDb(join(dir, 'qua.db'))
  assert.ok(opened.status === 'created' || opened.status === 'ok', `open failed: ${opened.status}`)
  applyRowWrites(opened.db, workspaceToRowWrites({ blocks: forest, activeId: id('e'), savedAt: 1 }))
  return { db: opened.db, dir }
}

function cleanup(db: Db, dir: string): void {
  db.close()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // Windows 上偶发文件仍被释放中的句柄占着：临时目录留给系统清
  }
}

function dbClient(db: Db, failRoot?: string): LibraryClient & { calls: string[] } {
  const calls: string[] = []
  const ok = <T>(value: T): { status: 'ok'; value: T } => ({ status: 'ok', value })
  return {
    calls,
    async roots() {
      calls.push('roots')
      return ok(readRootIds(db))
    },
    async doc(roots: readonly string[]) {
      calls.push(`doc:${roots[0]}`)
      if (failRoot && roots.includes(failRoot)) return { status: 'error', error: 'boom' }
      return ok(readDocRows(db, roots))
    },
    async blocks(ids: readonly string[]) {
      calls.push('blocks')
      return ok(readBlockRows(db, ids))
    },
    async indexChildren(parent: string | null) {
      calls.push(`indexChildren:${String(parent)}`)
      return ok(readIndexChildren(db, parent))
    },
  } as unknown as LibraryClient & { calls: string[] }
}

function dbStore(db: Db): { store: never; tables: Set<string> } {
  const tables = new Set<string>()
  const store = {
    async commitRaw(writes: readonly RowWrite[]) {
      for (const w of writes) {
        tables.add(w.table)
        applyRowWrites(db, [w])
      }
      return { ok: true as const }
    },
  }
  return { store: store as never, tables }
}

function contentSnapshot(db: Db): string {
  const all = (table: string): unknown[] => db.prepare(`select * from ${table}`).all() as unknown[]
  const active = db.prepare('select value from meta where key = ?').get(META_KEYS.activeId) as
    | { value?: unknown }
    | undefined
  return JSON.stringify({
    blocks: all('Block'),
    props: all('BlockProperty'),
    aliases: all('BlockAlias'),
    lists: all('BlockList'),
    settings: all('settings'),
    activeId: active?.value ?? '',
  })
}

function derivedFromDb(db: Db): ReturnType<typeof derivedRowsOf> {
  const index = (db.prepare('select block, root, path, hidden from BlockIndex').all() as Record<string, unknown>[]).map(
    (r) => ({ block: String(r.block), root: String(r.root), path: String(r.path), hidden: r.hidden === 1 ? (1 as const) : null }),
  )
  const relations = (
    db.prepare('select from_id, to_id, kind, from_root, count from BlockRelation').all() as Record<string, unknown>[]
  ).map((r) => ({
    from_id: String(r.from_id),
    to_id: String(r.to_id),
    kind: String(r.kind) as never,
    from_root: String(r.from_root),
    count: r.count === null || r.count === undefined ? null : Number(r.count),
  }))
  const dateRefs = (db.prepare('select from_id, date from BlockDateRef').all() as Record<string, unknown>[]).map((r) => ({
    from_id: String(r.from_id),
    date: String(r.date),
  }))
  return { index, relations, dateRefs }
}

test('脏/漏/孤儿的派生表与 FTS 全量重建回到基准，内容与设置不变', async () => {
  const forest = makeForest()
  const { db, dir } = freshDb(forest)
  try {
    // 内容基线 + 用户状态
    db.prepare("insert or replace into meta(key, value) values (?, ?)").run(META_KEYS.activeId, id('e'))
    db.prepare("insert or replace into settings(key, value) values ('probe', 'keep')").run()
    const before = contentSnapshot(db)

    // 弄脏派生表：错 path/root/hidden、缺行、孤儿行、错边、孤儿日期引用
    applyRowWrites(db, [
      { table: 'BlockIndex', op: 'clear', key: {} },
      { table: 'BlockRelation', op: 'clear', key: {} },
      { table: 'BlockDateRef', op: 'clear', key: {} },
      {
        table: 'BlockIndex',
        op: 'upsert',
        key: { block: id('e') },
        values: { root: id('e'), path: '/1000000001024/', hidden: 1 },
      },
      {
        table: 'BlockIndex',
        op: 'upsert',
        key: { block: 'ghost' },
        values: { root: 'ghost', path: '/1000000001024/', hidden: null },
      },
      {
        table: 'BlockRelation',
        op: 'upsert',
        key: { from_id: 'ghost', to_id: id('e'), kind: 'inline' },
        values: { from_root: 'ghost', count: null },
      },
      {
        table: 'BlockDateRef',
        op: 'upsert',
        key: { from_id: 'ghost', date: '1999-01-01' },
        values: {},
      },
      { table: 'meta', op: 'upsert', key: { key: META_KEYS.derivedState }, values: { value: 'ready' } },
      { table: 'meta', op: 'upsert', key: { key: META_KEYS.derivedPathVersion }, values: { value: '' } },
      { table: 'meta', op: 'upsert', key: { key: META_KEYS.ftsState }, values: { value: 'ready' } },
      { table: 'meta', op: 'upsert', key: { key: META_KEYS.ftsTokenizer }, values: { value: 'old-tokenizer' } },
      {
        table: 'BlockFTSMap',
        op: 'insert',
        key: { block_id: 'ghost', source: 'content' },
        values: { fts_rowid: 424242 },
      },
    ])
    // 让 FTS 表也有旧残留可清
    applyRowWrites(db, [
      { table: 'BlockFTS', op: 'insert', key: { rowid: 424242 }, values: { seg: 'ghost', chars: 'ghost', pinyin: 'ghost' } },
    ])

    const client = dbClient(db)
    const { store, tables } = dbStore(db)
    const r = await rebuildAllIndexes({ persistent: true, client, store, indexer: indexerOf() })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(r.derived?.ok, true)
    assert.equal(r.fts?.ok, true)
    assert.ok(r.derived && r.derived.done === r.derived.total)
    assert.ok(r.fts && r.fts.done === r.fts.total)

    // 内容/属性/地址/露面/设置一字未改
    assert.equal(contentSnapshot(db), before, '重建不得改内容或用户状态')
    // 只写派生表与索引 meta
    for (const table of ['Block', 'BlockProperty', 'BlockAlias', 'BlockList', 'settings', 'assets', 'sync_state']) {
      assert.equal(tables.has(table), false, `不应写内容/同步表 ${table}`)
    }

    // 派生表 == 从内容行现算的基准（孤儿行/错边被清掉，缺行补齐）
    const expected = derivedRowsOf(rowsToWorkspace(readContentRows(db)).blocks)
    assert.equal(derivedFingerprint(derivedFromDb(db)), derivedFingerprint(expected))
    assert.ok(!(db.prepare("select 1 from BlockIndex where block = 'ghost'").get() as unknown))
    assert.ok(!(db.prepare("select 1 from BlockRelation where from_id = 'ghost'").get() as unknown))
    assert.ok(!(db.prepare("select 1 from BlockDateRef where from_id = 'ghost'").get() as unknown))
    assert.equal(
      db.prepare('select count(*) as n from BlockDateRef where from_id = ? and date = ?').get(id('d'), '2026-01-02')?.n,
      1,
      '日期引用按当前内容重建回来',
    )
    assert.equal(readDbMeta(db, META_KEYS.derivedState), 'ready')
    assert.equal(readDbMeta(db, META_KEYS.derivedPathVersion), DERIVED_PATH_VERSION)
    assert.equal(readDbMeta(db, META_KEYS.ftsState), 'ready')
    assert.equal(readDbMeta(db, META_KEYS.ftsTokenizer), FTS_TOKENIZER_VERSION)

    // FTS 旧映射/旧行清掉，内容可搜
    assert.equal(
      (db.prepare("select count(*) as n from BlockFTSMap where block_id = 'ghost'").get() as { n: number }).n,
      0,
    )
    assert.equal(
      (db.prepare('select count(*) as n from BlockFTS where rowid = 424242').get() as { n: number }).n,
      0,
      '旧 FTS 行被清掉',
    )
    const match = compileMatch('目标页里的正文内容')
    assert.ok(match)
    const hits = searchFts(db, match, 50)
    assert.ok(hits.some((h) => h.blockId === id('c')), '重建后正文命中')
    assert.ok(searchFts(db, compileMatch('标签一')!, 50).some((h) => h.blockId === id('d')), '标签名命中归属块')
  } finally {
    cleanup(db, dir)
  }
})

function readDbMeta(db: Db, key: string): string | undefined {
  const r = db.prepare('select value from meta where key = ?').get(key) as { value?: unknown } | undefined
  return typeof r?.value === 'string' ? r.value : undefined
}

test('任一根读失败：不写 ready，保持 pending，内容不变', async () => {
  const forest = makeForest()
  const { db, dir } = freshDb(forest)
  try {
    const before = contentSnapshot(db)
    db.prepare("insert or replace into meta(key, value) values (?, ?)").run(META_KEYS.derivedState, 'ready')
    db.prepare("insert or replace into meta(key, value) values (?, ?)").run(META_KEYS.ftsState, 'ready')
    const client = dbClient(db, id('b'))
    const { store } = dbStore(db)
    const r = await rebuildAllIndexes({ persistent: true, client, store, indexer: indexerOf() })
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'derived')
    assert.equal(r.derived?.ok, false)
    assert.equal(readDbMeta(db, META_KEYS.derivedState), 'pending')
    assert.notEqual(readDbMeta(db, META_KEYS.derivedState), 'ready')
    assert.equal(contentSnapshot(db), before)
    assert.ok(!db.prepare("select 1 from meta where key = ? and value = 'ready'").get(META_KEYS.derivedState))
  } finally {
    cleanup(db, dir)
  }
})

test('FTS 取消：不卡在 building，状态回 pending，不写 ready', async () => {
  const forest = makeForest()
  const { db, dir } = freshDb(forest)
  try {
    db.prepare('insert or replace into meta(key, value) values (?, ?)').run(META_KEYS.ftsState, 'ready')
    const client = dbClient(db)
    const { store } = dbStore(db)
    const indexer = indexerOf()
    const r = await rebuildFtsStreaming({
      client,
      store,
      indexer,
      shouldCancel: () => true,
    })
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'cancel')
    assert.equal(readDbMeta(db, META_KEYS.ftsState), 'pending')
    assert.equal(indexer.status, 'pending', '取消后不能卡在 building')
    assert.ok(!db.prepare("select 1 from meta where key = ? and value = 'ready'").get(META_KEYS.ftsState))
  } finally {
    cleanup(db, dir)
  }
})

test('浏览器单库没有持久索引：显式跳过，不碰内容/客户端', async () => {
  let touched = false
  const client = new Proxy({} as LibraryClient, {
    get: () => {
      touched = true
      throw new Error('should not be called')
    },
  })
  const store = {
    commitRaw: async () => {
      touched = true
      throw new Error('should not be called')
    },
  } as never
  const r = await rebuildAllIndexes({
    persistent: false,
    client,
    store,
    indexer: indexerOf(),
  })
  assert.equal(r.ok, true)
  assert.equal(r.skipped, true)
  assert.equal(touched, false)
})

test('并发编辑（修订号变化）：整轮作废重来，重试干净后才 ready', async () => {
  const forest = makeForest()
  const { db, dir } = freshDb(forest)
  try {
    const client = dbClient(db)
    const { store } = dbStore(db)
    let revisions = 0
    const r = await rebuildAllIndexes({
      persistent: true,
      client,
      store,
      indexer: indexerOf(),
      revision: () => (revisions++ === 0 ? 0 : 1),
    })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(r.derived?.ok, true)
    assert.equal(r.fts?.ok, true)
    assert.equal(
      client.calls.filter((c) => c === `doc:${id('e')}`).length,
      3,
      '派生脏轮重读一轮（两轮派生 + 一轮 FTS）',
    )
    assert.equal(readDbMeta(db, META_KEYS.derivedState), 'ready')
  } finally {
    cleanup(db, dir)
  }
})
