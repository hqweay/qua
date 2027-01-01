import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { BACKUPS_DIR, DB_TABLES, META_KEYS, SYNC_SCHEMA_VERSION } from '../../src/core/identity/library.ts'
import { applyOps } from '../../src/core/kb/diff.ts'
import { MemoryKb } from '../../src/core/kb/memory.ts'
import type { Tx } from '../../src/core/kb/types.ts'
import { mkBlock, writeBlockContent } from '../../src/core/model/model.ts'
import { plainText, textRuns } from '../../src/core/model/runs.ts'
import { BlockStore } from '../../src/core/model/store.ts'
import { rowsToWorkspace, rowWritesFor, workspaceToRowWrites } from '../../src/core/storage/db-rows.ts'
import { cellValueHash } from '../../src/core/sync/cells.ts'
import { SyncEngine } from '../../src/core/sync/engine.ts'
import { createIpcBookkeeping, createIpcSealer, createIpcStore, type SyncBridge } from '../../src/core/sync/ipc-ports.ts'
import { cellsOfBlock } from '../../src/core/sync/pack.ts'
import { markDirty, readDirtyState, takeDirty } from '../../src/kernel/library/dirty.ts'
import { writeMeta } from '../../src/kernel/library/meta.ts'
import { MIGRATIONS } from '../../src/kernel/library/migrations.ts'
import { applyRowWrites, openLibraryDb, readContentRows, readUserVersion } from '../../src/kernel/library/sqlite.ts'
import { bookCtxs, bookFlush, bookLoad, hashes, versions } from '../../src/kernel/library/sync-book.ts'
import { cellVersionStore } from '../../src/kernel/library/sync-store.ts'
import { blockPageOf, pushAll } from '../sync-fixtures.ts'

const original = { ...mkBlock('原文', { created: 1, modified: 2, props: { _icon: 'lucide:star' } }), id: 'b1' }
const key = 'b:b1#content'
const oldHash = cellValueHash({ runs: original.content, modified: original.modified })
const newHash = cellValueHash(original.content)
const v = { hlc: { wall: 10, counter: 2, dev: 'seed' }, seq: 1 }

function legacy(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'qua-content-hash-'))
  const file = join(dir, 'qua.db')
  const handles: DatabaseSync[] = []
  t.after(() => {
    for (const db of handles) if (db.isOpen) db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const open = (target?: number) => {
    const result = openLibraryDb(file, { target })
    assert.ok('db' in result, result.status === 'migrate-failed' ? String(result.error) : result.status)
    handles.push(result.db)
    return result
  }
  const { db } = open(40)
  // 低目标版本的新库也会执行当前基础 DDL。去掉新表，实际走 v40 旧库升级。
  db.exec(`drop table if exists ${DB_TABLES.syncBaselineBatch}; drop table if exists ${DB_TABLES.syncBaselineCell}`)
  const b = structuredClone(original)
  applyRowWrites(db, workspaceToRowWrites({ blocks: [b], activeId: b.id, savedAt: 1 }))
  const cells = cellsOfBlock(b, v, undefined, undefined, { parent: null, ord: b.ord! })
  assert.deepEqual(bookFlush(db, {
    packs: [{ dev: 'seed', seq: 1, cur: {} }],
    versions: cells.map(({ key, v }) => ({ key, v })),
    valueHashes: cells.map(({ key, value }) => ({ key, hash: cellValueHash(value) })),
    dirtyAck: takeDirty(db).watermark,
  }), { ok: true, pruned: 0 })
  assert.equal(cellVersionStore(db).hashOf(key), oldHash)
  return { db, dir, file, open }
}

test('v40 → v41 只转换正文格，保留原始内容、时间、属性、版本、脏水位、检索和独立旧快照', (t) => {
  const { db, dir, open } = legacy(t)
  const other = 'b:b1#p:note#content'
  const vs = cellVersionStore(db)
  vs.set(other, v, oldHash)
  vs.set('b:missing#content', v, oldHash)
  vs.flush()
  markDirty(db, ['b1'], 12)
  writeMeta(db, META_KEYS.ftsState, 'ready')
  writeMeta(db, META_KEYS.derivedState, 'ready')
  db.exec(`insert into ${DB_TABLES.blockFts}(rowid, seg) values (1, 'keep')`)
  const rows = readContentRows(db)
  const dirty = takeDirty(db)
  const state = readDirtyState(db)
  db.close()

  const up = open()
  assert.equal(up.status, 'migrated')
  assert.equal(readUserVersion(up.db), 41)
  for (const table of [DB_TABLES.syncBaselineBatch, DB_TABLES.syncBaselineCell]) {
    assert.equal(up.db.prepare(`select count(*) as n from ${table}`).get()?.n, 0)
  }
  const after = cellVersionStore(up.db)
  assert.equal(after.hashOf(key), newHash)
  assert.deepEqual(after.get(key), v)
  assert.equal(after.hashOf(other), oldHash)
  assert.equal(after.hashOf('b:missing#content'), oldHash)
  assert.deepEqual(readContentRows(up.db), rows)
  assert.deepEqual(takeDirty(up.db), dirty)
  assert.deepEqual(readDirtyState(up.db), state)
  assert.equal(up.db.prepare(`select rowid from ${DB_TABLES.blockFts} where seg match 'keep'`).get()?.rowid, 1)
  MIGRATIONS.find((step) => step.to === 41)!.up(up.db)
  assert.equal(after.hashOf(key), newHash)
  up.db.close()
  assert.equal(open().status, 'ok')
  const backups = join(dir, BACKUPS_DIR)
  const files = readdirSync(backups)
  assert.equal(files.length, 1)
  const snapshot = new DatabaseSync(join(backups, files[0]!), { readOnly: true })
  try {
    assert.equal(readUserVersion(snapshot), 40)
    assert.equal(cellVersionStore(snapshot).hashOf(key), oldHash)
    assert.deepEqual(readContentRows(snapshot), rows)
  } finally {
    snapshot.close()
  }
})

function peer(db: DatabaseSync, dev: string, remote: Map<string, ArrayBuffer>, wall: number) {
  const ws = rowsToWorkspace(readContentRows(db))
  const store = new BlockStore(ws.blocks)
  const kb = new MemoryKb(store)
  const bridge: SyncBridge = {
    syncSeal: async (kind, _epoch, _dev, _seq, bytes) => ({ ok: true, name: kind, bytes }),
    syncOpen: async (_kind, _epoch, _dev, _seq, bytes) => ({ ok: true, bytes }),
    syncStorePut: async (name, bytes) => {
      remote.set(name, bytes)
      return { ok: true }
    },
    syncStoreGet: async (name) => ({ ok: true, bytes: remote.get(name) }),
    syncStoreList: async (prefix, after = '') => ({ ok: true, names: [...remote.keys()].filter(k => k.startsWith(prefix) && k > after).sort() }),
    syncStoreDelete: async (name) => ({ ok: remote.delete(name) }),
    syncBookLoad: async () => bookLoad(db),
    syncBookCtxs: async (pairs) => bookCtxs(db, pairs),
    syncBookFlush: async (delta) => bookFlush(db, delta),
    syncHashes: async (ids) => hashes(db, ids),
    syncVersions: async (keys) => versions(db, keys),
  }
  const engine = new SyncEngine({
    store: createIpcStore(bridge), sealer: createIpcSealer(bridge), book: createIpcBookkeeping(bridge),
    opts: { dev, schema: SYNC_SCHEMA_VERSION, epoch: 1, now: () => wall },
    lib: {
      lookup: (id) => ({ block: kb.get(id), parent: null }),
      place: (id) => ({ parent: null, ord: kb.get(id)!.ord! }),
      blockPage: blockPageOf(store),
      ensure: async () => {},
      apply(ops) {
        applyOps(store.blocks, ops, store.undoLookup())
        store.apply(ops)
        applyRowWrites(db, rowWritesFor(ws, ops))
      },
      flush: async () => true,
    },
  })
  const edit = (fn: (tx: Tx) => void) => applyRowWrites(db, rowWritesFor(ws, kb.tx(fn).ops))
  return { db, kb, edit, engine, push: () => pushAll(engine, store, () => ({ dev, wall, counter: 0 })) }
}

test('升级后第一笔只改底色，另一端离线改正文，交换后两端均保留新正文和底色且不再重发', async (t) => {
  const remote = new Map<string, ArrayBuffer>()
  const a = legacy(t), b = legacy(t)
  a.db.close()
  b.db.close()
  const left = peer(a.open().db, 'a', remote, 300)
  const right = peer(b.open().db, 'b', remote, 100)
  right.edit(tx => tx.patch('b1', block => writeBlockContent(block, textRuns('新正文'))))
  assert.equal((await right.push()).cells, 1)
  left.edit(tx => tx.setProp('b1', '_fill', 'blue'))
  assert.equal((await left.push()).cells, 1)
  for (const side of [left, right]) {
    assert.equal((await side.engine.pull()).conflicts.size, 0)
    const block = rowsToWorkspace(readContentRows(side.db)).blocks[0]!
    assert.equal(plainText(block.content), '新正文')
    assert.equal(block.props?._fill, 'blue')
    assert.equal(block.props?._conflicts, undefined)
    assert.equal((await side.push()).cells, 0)
  }
})

test('升级前离线写过的正文仍可发，未改正文的旧库直接推送为零格', async (t) => {
  const a = legacy(t), b = legacy(t)
  const ws = rowsToWorkspace(readContentRows(a.db))
  const kb = new MemoryKb(new BlockStore(ws.blocks))
  const { ops } = kb.tx(tx => tx.patch('b1', block => writeBlockContent(block, textRuns('未发的内容'))))
  applyRowWrites(a.db, rowWritesFor(ws, ops))
  a.db.close()
  b.db.close()
  const db = a.open().db
  assert.equal(cellVersionStore(db).hashOf(key), oldHash)
  assert.deepEqual(takeDirty(db).ids, ['b1'])
  const remote = new Map<string, ArrayBuffer>()
  const left = peer(db, 'a', remote, 100)
  const right = peer(b.open().db, 'b', remote, 200)
  assert.equal((await right.push()).cells, 0)
  assert.equal((await left.push()).cells, 1)
  await right.engine.pull()
  assert.equal(plainText(right.kb.get('b1')!.content), '未发的内容')
})

test('正文格写回失败，版本号和旧哈希共同回滚，修正故障后可重新升级', (t) => {
  const { db, file, open } = legacy(t)
  db.exec(`create trigger fail_hash after update of value_hash on ${DB_TABLES.syncCellVersion}
           begin select raise(abort, 'fail hash write'); end`)
  db.close()
  const failed = openLibraryDb(file)
  assert.equal(failed.status, 'migrate-failed')
  assert.match(String(failed.error), /fail hash write/)
  const old = open(40)
  assert.equal(old.status, 'ok')
  assert.equal(readUserVersion(old.db), 40)
  for (const table of [DB_TABLES.syncBaselineBatch, DB_TABLES.syncBaselineCell]) {
    assert.equal(old.db.prepare('select 1 from sqlite_master where name = ?').get(table), undefined)
  }
  assert.equal(cellVersionStore(old.db).hashOf(key), oldHash)
  old.db.exec('drop trigger fail_hash')
  old.db.close()
  assert.equal(cellVersionStore(open().db).hashOf(key), newHash)
})

test('跨页迁移不漏格，旧值无法核对时保留离线改动的原账', (t) => {
  const { db, open } = legacy(t)
  db.prepare(`with recursive n(i) as (values(1) union all select i + 1 from n where i < 350)
    insert into ${DB_TABLES.block}(id, content, created, modified)
      select 'x' || i, ?, 1, 2 from n`).run(JSON.stringify(original.content))
  db.prepare(`insert into ${DB_TABLES.syncCellVersion}(cell_key, wall, counter, dev, seq, value_hash)
    select 'b:' || id || '#content', 10, 2, 'seed', 1, ? from ${DB_TABLES.block} where id like 'x%'`).run(oldHash)
  db.exec(`update ${DB_TABLES.block} set modified = 99 where id = 'x2';
           update ${DB_TABLES.block} set content = '[]' where id = 'x3'`)
  db.close()
  const up = open().db
  const count = up.prepare(`select count(*) as n from ${DB_TABLES.syncCellVersion} where value_hash = ?`)
  assert.equal(count.get(newHash)?.n, 349)
  assert.equal(count.get(oldHash)?.n, 2)
})
