/**
 * **同步读面的本地半场**（跑真 SQLite）：标脏、取脏、确认水位、按块读哈希/版本。
 *
 * 判据：
 *   ① 四张内容表 → 块 id 的映射只有一份，且 `BlockAlias` 的 upsert 块 id 在 `values`；
 *   ② 标脏与行写入**同一事务**：坏写入让整批（含脏行）回滚；
 *   ③ ack 只删水位之前的行：push 期间被重新标脏的块留在表里；
 *   ④ 按块取哈希吃主键范围，不串到相邻 id（`b1` 不能读到 `b1x`）；
 *   ⑤ 整份替换 / 远端世代切换 ⇒ 清脏、清格哈希、置全量；
 *   ⑥ v22 迁移把升级库置成「需要一次全量」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyRowWrites, openLibraryDb, replaceContentRows } from '../src/kernel/library/sqlite.ts'
import {
  ackDirty,
  advanceFull,
  beginFull,
  dirtyBlockIdsOfWrites,
  finishFull,
  hashesOfBlocks,
  markDirty,
  readDirtyState,
  stateHashes,
  takeDirty,
  versionsOf,
} from '../src/kernel/library/dirty.ts'
import { clearBookkeeping } from '../src/kernel/library/sync-store.ts'
import { MIGRATIONS } from '../src/kernel/library/migrations.ts'
import { DB_TABLES } from '../src/core/identity/library.ts'
import type { RowWrite } from '../src/core/storage/db-rows.ts'
import type { Db } from '../src/kernel/library/sqlite.ts'

const dirs: string[] = []
function tmpDb(): string {
  const d = mkdtempSync(join(tmpdir(), 'qua-sync-dirty-'))
  dirs.push(d)
  return join(d, 'qua.db')
}
function opened(file: string): Db {
  const r = openLibraryDb(file)
  if (!('db' in r)) throw new Error(`openLibraryDb failed: ${r.status}`)
  return r.db
}
process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

function blockWrite(id: string): RowWrite {
  return { table: 'Block', op: 'upsert', key: { id }, values: { content: '[]', created: 1, modified: 1 } }
}

function insertVersion(db: Db, key: string, hash: string, wall = 1): void {
  db.prepare(
    `insert into ${DB_TABLES.syncCellVersion} (cell_key, wall, counter, dev, seq, value_hash) values (?, ?, 0, 'd', 1, ?)`,
  ).run(key, wall, hash)
}

test('四张内容表 → 块 id：映射只有一份，派生表/meta 不参与', () => {
  const ids = dirtyBlockIdsOfWrites([
    blockWrite('b1'),
    { table: 'BlockProperty', op: 'upsert', key: { block: 'b2', name: '_icon', pos: 0 }, values: { multi: 0, value: '"x"' } },
    { table: 'BlockList', op: 'upsert', key: { block: 'b3', list: 'page' } },
    // ⚠️ 地址 upsert 的主键是 name，块 id 在 values 里
    { table: 'BlockAlias', op: 'upsert', key: { name: '别名' }, values: { block: 'b4', pos: 0, norm: '别名' } },
    { table: 'BlockAlias', op: 'delete', key: { block: 'b5' } },
    { table: 'BlockIndex', op: 'upsert', key: { block: 'b6' }, values: { root: 'b6', path: '1', hidden: 0 } },
    { table: 'meta', op: 'upsert', key: { key: 'k' }, values: { value: 'v' } },
  ])
  assert.deepEqual(ids.sort(), ['b1', 'b2', 'b3', 'b4', 'b5'])
})

test('标脏与行写入同一事务：坏写入让整批回滚（含脏行）', () => {
  const db = opened(tmpDb())
  assert.throws(() =>
    applyRowWrites(db, [
      blockWrite('b1'),
      // update 匹配不到行 ⇒ runWrite 抛错，整批回滚
      { table: 'Block', op: 'update', key: { id: 'missing' }, values: { modified: 2 } },
    ]),
  )
  const dirty = db.prepare(`select count(*) as n from ${DB_TABLES.syncDirty}`).get() as { n: number }
  const blocks = db.prepare(`select count(*) as n from ${DB_TABLES.block}`).get() as { n: number }
  assert.equal(Number(dirty.n), 0, '脏行必须跟着回滚')
  assert.equal(Number(blocks.n), 0)
  assert.equal(readDirtyState(db).dirtySeq, 0, '水位也不动')
  db.close()
})

test('真写入路径：一批行写入把四张表的块标脏，meta 不标', () => {
  const db = opened(tmpDb())
  applyRowWrites(db, [
    blockWrite('b1'),
    { table: 'BlockProperty', op: 'upsert', key: { block: 'b2', name: '_icon', pos: 0 }, values: { multi: 0, value: '"x"' } },
    { table: 'BlockList', op: 'upsert', key: { block: 'b3', list: 'page' } },
    { table: 'BlockAlias', op: 'upsert', key: { name: '别名' }, values: { block: 'b4', pos: 0, norm: '别名' } },
    { table: 'meta', op: 'upsert', key: { key: 'saved_at' }, values: { value: '1' } },
  ])
  assert.deepEqual(takeDirty(db).ids.sort(), ['b1', 'b2', 'b3', 'b4'])
  db.close()
})

test('take/ack：ack 只删水位前的行；push 期间重新标脏的块留下', () => {
  const db = opened(tmpDb())
  markDirty(db, ['b1'], 1)
  const first = takeDirty(db)
  assert.deepEqual(first.ids, ['b1'])
  assert.equal(first.watermark, 1)
  assert.equal(first.all, false)

  // push 期间 b1 又被改了一次（更大的 seq）＋ 新增 b2
  markDirty(db, ['b1', 'b2'], 2)
  ackDirty(db, first.watermark)

  const second = takeDirty(db)
  assert.deepEqual(second.ids.sort(), ['b1', 'b2'], 'b1 的新改动不能被旧水位的 ack 删掉')
  assert.equal(second.watermark, 2)
  ackDirty(db, second.watermark)
  assert.deepEqual(takeDirty(db).ids, [])
  db.close()
})

test('全量开关：dirty_all 时 take 不给 id；begin/finish 只清扫描前的脏行', () => {
  const db = opened(tmpDb())
  markDirty(db, ['b1'], 1)
  const start = beginFull(db)
  assert.equal(start, 1)
  assert.equal(readDirtyState(db).fullAfter, '', '已开始、尚无页')
  advanceFull(db, 'b1')
  assert.equal(readDirtyState(db).fullAfter, 'b1')

  // 扫描期间改了 b2
  markDirty(db, ['b2'], 2)
  finishFull(db)
  const st = readDirtyState(db)
  assert.equal(st.dirtyAll, false)
  assert.equal(st.fullAfter, null)
  assert.deepEqual(takeDirty(db).ids, ['b2'], '扫描期间的新改动留着，交给增量支')
  db.close()
})

test('按块取哈希：范围不串到相邻 id', () => {
  const db = opened(tmpDb())
  insertVersion(db, 'b:b1#content', 'h1')
  insertVersion(db, 'b:b1#p:x', 'h2')
  insertVersion(db, 'b:b1x#content', 'h3')
  insertVersion(db, 'b:b10#content', 'h4')
  assert.deepEqual(hashesOfBlocks(db, ['b1']).map((r) => r.key).sort(), ['b:b1#content', 'b:b1#p:x'])
  assert.deepEqual(hashesOfBlocks(db, ['b1x']).map((r) => r.key), ['b:b1x#content'])
  assert.deepEqual(hashesOfBlocks(db, []), [])
  db.close()
})

test('库编排格哈希：只取 l: 前缀，不混块格', () => {
  const db = opened(tmpDb())
  insertVersion(db, 'b:b1#content', 'hb')
  insertVersion(db, 'l:dock', 'hd')
  insertVersion(db, 'l:folded:b1', 'hf')
  insertVersion(db, 'l:folded:b2', 'hf2')
  assert.deepEqual(stateHashes(db).map((r) => r.key).sort(), ['l:dock', 'l:folded:b1', 'l:folded:b2'])
  db.close()
})

test('按格取版本：只回存在的键', () => {
  const db = opened(tmpDb())
  insertVersion(db, 'b:b1#content', 'h1', 7)
  const rows = versionsOf(db, ['b:b1#content', 'b:b1#missing'])
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0], { key: 'b:b1#content', v: { hlc: { wall: 7, counter: 0, dev: 'd' }, seq: 1 } })
  db.close()
})

test('整份替换：清脏、清格哈希、置全量', () => {
  const db = opened(tmpDb())
  insertVersion(db, 'b:b1#content', 'h1')
  markDirty(db, ['b1'], 1)
  replaceContentRows(db, [blockWrite('b9')])
  const st = readDirtyState(db)
  assert.equal(st.dirtyAll, true)
  assert.deepEqual(takeDirty(db).ids, [])
  const versions = db.prepare(`select count(*) as n from ${DB_TABLES.syncCellVersion}`).get() as { n: number }
  assert.equal(Number(versions.n), 0)
  db.close()
})

test('远端世代切换：清簿记同时置全量', () => {
  const db = opened(tmpDb())
  insertVersion(db, 'b:b1#content', 'h1')
  markDirty(db, ['b1'], 1)
  clearBookkeeping(db)
  assert.equal(readDirtyState(db).dirtyAll, true)
  assert.deepEqual(takeDirty(db).ids, [])
  const versions = db.prepare(`select count(*) as n from ${DB_TABLES.syncCellVersion}`).get() as { n: number }
  assert.equal(Number(versions.n), 0)
  db.close()
})

test('v22 迁移：升级库置 dirty_all=1；新库是干净的', () => {
  const db = opened(tmpDb())
  assert.equal(readDirtyState(db).dirtyAll, false, '新库默认不要求全量')
  const m = MIGRATIONS.find((x) => x.to === 22)
  assert.ok(m, 'v22 迁移必须存在')
  m.up(db)
  assert.equal(readDirtyState(db).dirtyAll, true)
  db.close()
})
