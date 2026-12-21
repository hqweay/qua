/**
 * `qua.db` 的版本与迁移（可判定验收，跑**真 SQLite**）。
 *
 * 这一组测试的判据只有四条：
 *   ① `user_version` 偏大 ⇒ **拒绝打开**（不是重 seed，不是猜着读）；
 *   ② `user_version` 偏小 ⇒ **走迁移**，且迁移后库可用（不是 `expired` 重 seed）；
 *   ③ 迁移与版本号在**同一事务**里（实测：`PRAGMA user_version` 随事务回滚）；
 *   ④ 负向断言：**任何** schema 变更路径下，seed 都不许覆盖用户数据。
 *
 * 为什么要一条 ④：这是「接库之后仍然清库」的唯一防线。前三条绿了而 ④ 红，
 * 说明我们把 localStorage 那条「升版即清库」的纪律原样搬进了 SQLite。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DB_CONTENT_TABLES, DB_SCHEMA_VERSION, DB_TABLES, META_KEYS } from '../src/core/identity/library.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { diff, forestFingerprint, replay } from '../src/core/kb/diff.ts'
import type { Op } from '../src/core/kb/types.ts'
import { rowWritesFor, rowsToWorkspace, workspaceToRowWrites, type StoredWorkspace } from '../src/core/storage/db-rows.ts'
import {
  appendOp,
  appendLocalOps,
  applyRowWrites,
  hasContent,
  openLibraryDb,
  readContentRows,
  readSeq,
  replaceContentRows,
  searchFts,
  type RowWrite,
} from '../electron/library/sqlite.ts'
import { MIGRATIONS, type Migration } from '../electron/library/migrations.ts'
import { readMeta, writeMeta } from '../electron/library/meta.ts'

const dirs: string[] = []
function tmpDb(): string {
  const d = mkdtempSync(join(tmpdir(), 'qua-db-'))
  dirs.push(d)
  return join(d, 'qua.db')
}
process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

/** 造一个「上一版代码留下的库」：给定版本号，只有它那一版的表（v1 是整份 blob） */
function legacyDb(file: string, userVersion: number): void {
  const db = new DatabaseSync(file)
  db.exec('pragma journal_mode=wal')
  db.exec('create table workspace (id integer primary key check (id = 1), json text not null, saved_at integer not null)')
  db.exec("insert into workspace values (1, '{\"blocks\":[]}', 1)")
  db.exec('create table settings (key text primary key, value text not null)')
  db.exec('create table meta (key text primary key, value text not null)')
  db.exec(`pragma user_version = ${userVersion}`)
  db.close()
}

/** 一行最小的块写入（编码层的事由 `tests/storage/db-rows.test.ts` 管） */
const blockRow = (id: string, extra: Record<string, string | number | null> = {}): RowWrite => ({
  table: 'Block',
  op: 'upsert',
  key: { id },
  values: { content: '[]', created: 1, modified: 1, parent: null, ord: id, ...extra },
})

/* ------------------------------------------------------------ ① 偏大 ⇒ 拒绝 */

test('user_version 偏大 ⇒ too-new：不建表、不写入、原样留给更新版', () => {
  const file = tmpDb()
  legacyDb(file, DB_SCHEMA_VERSION + 1)
  const r = openLibraryDb(file)
  assert.equal(r.status, 'too-new', `偏大必须拒绝打开，实际 ${r.status}`)
  assert.equal(r.db, undefined, 'too-new 不许把可写连接交出去')

  // 拒绝打开不能顺手改掉它的版本号 —— 那会让更新版误以为「已经迁移过了」
  const db = new DatabaseSync(file)
  const v = (db.prepare('pragma user_version').all()[0] as { user_version: number }).user_version
  db.close()
  assert.equal(v, DB_SCHEMA_VERSION + 1, '拒绝打开之后版本号必须原样')
})

/* ---------------------------------------------- ③ v3 → v4：只加表，不动内容 */

/**
 * v4（资产元信息回库）与其他几次形状变化**不是一类**：
 * 它不丢内容、不搬数据，只多一张 `assets` 表 —— 旧字节由 `reindex()` 从目录重建行。
 * 判据就一句：**升级之后用户的内容还在**（不像 v2/v3 那样按纪律清空重 seed）。
 */
test('v3 → v4：只建 assets 表，内容行原样留着（升级不该吞掉用户的块）', () => {
  const file = tmpDb()
  // 造一个「v3 的库」：内容表已经建好、有一行块
  const first = openLibraryDb(file, { migrations: MIGRATIONS, target: 3 })
  assert.equal(first.status, 'created')
  applyRowWrites(first.db!, [blockRow('b1')])
  assert.equal(hasContent(first.db!), true)
  first.db!.close()

  const r = openLibraryDb(file, { target: 4 })
  assert.equal(r.status, 'migrated', `v3 应当被迁移到 v4，实际 ${r.status}`)
  const db = r.db!
  const tables = (db.prepare("select name from sqlite_master where type='table'").all() as { name: string }[]).map((t) => t.name)
  assert.ok(tables.includes(DB_TABLES.assets), `v4 应当建出 assets 表：${tables.join(',')}`)
  assert.equal(hasContent(db), true, 'v4 不许像 v2/v3 那样清空内容')
  const n = (db.prepare(`select count(*) as c from ${DB_TABLES.block}`).all() as { c: number }[])[0].c
  assert.equal(n, 1, '那一行块应当还在')
  db.close()
})

test('v8 → v9：只加 FTS 表，内容行原样留着（第一次不丢内容的迁移）', () => {
  const file = tmpDb()
  const first = openLibraryDb(file, { target: 8 })
  assert.equal(first.status, 'created')
  applyRowWrites(first.db!, [blockRow('b1')])
  writeMeta(first.db!, META_KEYS.name, '我的库')
  assert.equal(hasContent(first.db!), true)
  first.db!.close()

  const r = openLibraryDb(file, { target: 9 })
  assert.equal(r.status, 'migrated', `v8 应当被迁移到 v9，实际 ${r.status}`)
  const db = r.db!
  const tables = (db.prepare("select name from sqlite_master where type='table'").all() as { name: string }[]).map((t) => t.name)
  assert.ok(tables.includes(DB_TABLES.blockFts), `迁移后应当建出 BlockFTS：${tables.join(',')}`)
  assert.ok(tables.includes(DB_TABLES.blockFtsMap), `迁移后应当建出 BlockFTSMap：${tables.join(',')}`)
  assert.equal(hasContent(db), true, '迁移不许清内容')
  assert.equal(readMeta(db, META_KEYS.name), '我的库', '库级 meta 也不许动')
  assert.equal(readMeta(db, META_KEYS.ftsState), 'pending', '索引状态必须是 pending（渲染层会重建）')
  db.close()
})

test('v9 → v10：索引行加来源维度＝两张派生表作废重建，内容与库级 meta 原样', () => {
  const file = tmpDb()
  const first = openLibraryDb(file, { target: 9 })
  assert.equal(first.status, 'created')
  applyRowWrites(first.db!, [blockRow('b1')])
  writeMeta(first.db!, META_KEYS.name, '我的库')
  // 建表 DDL 是共享的一份（永远当前形状）：要模拟「上一版代码留下的 v9 映射表」得手工换回去
  first.db!.exec(`drop table ${DB_TABLES.blockFtsMap}`)
  first.db!.exec(
    `create table ${DB_TABLES.blockFtsMap} (block_id text primary key, fts_rowid integer not null unique)`,
  )
  // v9 形状的映射行（没有来源列）与一段旧索引
  applyRowWrites(first.db!, [
    { table: 'BlockFTS', op: 'insert', key: { rowid: 3 }, values: { seg: '旧索引', chars: '旧 索 引', pinyin: 'jiu suo yin' } },
    { table: 'BlockFTSMap', op: 'upsert', key: { block_id: 'b1' }, values: { fts_rowid: 3 } },
  ])
  first.db!.close()

  const r = openLibraryDb(file, { target: 10 })
  assert.equal(r.status, 'migrated', `v9 应当被迁移到 v10，实际 ${r.status}`)
  const db = r.db!
  assert.equal(hasContent(db), true, '派生表作废不连累内容')
  assert.equal(readMeta(db, META_KEYS.name), '我的库', '库级 meta 不许动')
  assert.equal(readMeta(db, META_KEYS.ftsState), 'pending', '索引状态落回 pending（渲染层会重建）')
  assert.deepEqual(searchFts(db, 'seg : "旧索引"', 10), [], '旧索引行不再出现')
  assert.equal(readContentRows(db).ftsMap.length, 0, '旧映射行全部作废')
  // 新形状：映射行带来源才写得进去；查询把它带回来
  applyRowWrites(db, [
    { table: 'BlockFTS', op: 'insert', key: { rowid: 1 }, values: { seg: '笔记', chars: '笔 记', pinyin: 'bi ji' } },
    { table: 'BlockFTSMap', op: 'upsert', key: { block_id: 'b1', source: 'content' }, values: { fts_rowid: 1 } },
  ])
  const hits = searchFts(db, 'seg : "笔记"', 10)
  assert.deepEqual(hits.map((h) => h.blockId), ['b1'])
  assert.deepEqual(hits.map((h) => h.source), ['content'])
  db.close()
})

test('v17 → v18：检索文档多两路来源 ⇒ 只作废索引（含子串），内容与库级 meta 原样', () => {
  const file = tmpDb()
  const first = openLibraryDb(file, { target: 17 })
  assert.equal(first.status, 'created')
  applyRowWrites(first.db!, [blockRow('b1')])
  writeMeta(first.db!, META_KEYS.name, '我的库')
  writeMeta(first.db!, META_KEYS.ftsState, 'ready')
  applyRowWrites(first.db!, [
    { table: 'BlockFTS', op: 'insert', key: { rowid: 1 }, values: { seg: '旧索引', chars: '旧 索 引', pinyin: 'jiu suo yin' } },
    { table: 'BlockFTSMap', op: 'upsert', key: { block_id: 'b1', source: 'content' }, values: { fts_rowid: 1 } },
    { table: 'BlockGram', op: 'insert', key: { rowid: 1 }, values: { body: '旧索引' } },
  ])
  assert.equal(searchFts(first.db!, 'seg : "旧索引"', 10).length, 1)
  first.db!.close()

  const r = openLibraryDb(file, { target: 18 })
  assert.equal(r.status, 'migrated', `v17 应当被迁移到 v18，实际 ${r.status}`)
  const db = r.db!
  assert.equal(hasContent(db), true, '索引作废不连累内容')
  assert.equal(readMeta(db, META_KEYS.name), '我的库', '库级 meta 不许动')
  assert.equal(readMeta(db, META_KEYS.ftsState), 'pending', '索引状态落回 pending')
  assert.deepEqual(searchFts(db, 'seg : "旧索引"', 10), [], '旧全文行不再出现')
  const gram = (db.prepare(`select count(*) as c from ${DB_TABLES.blockGram}`).all() as { c: number }[])[0].c
  assert.equal(gram, 0, '子串索引与正文行同址，也必须一起作废')
  db.close()
})

/**
 * v18 → v19：兄弟序从 `left` 指针改成 `ord` 值。
 *
 * 判据：这是**值搬运**，不是作废旧形状——顺序能由旧读法完整求出，块一行都不许少。
 * 用一张手写的 v18 表钉住三件事：
 *   ① 内容/父指针原样，`left` 列消失、`ord` 列出现；
 *   ② 每层顺序等于旧装载器的 `chainOrder`（链头按 id、悬空与分叉当链头）；
 *   ③ `op_log` 丢掉（旧 op 带 `prev`，留着与新落盘形状对不上），派生层打回 pending。
 */
test('v18 → v19：`left` 链折成 `ord`，内容与库级 meta 原样（升级不许丢块）', () => {
  const file = tmpDb()
  // 先按真实建库路径造出 v18 的全套表（FTS/派生表都在，迁移会清它们），
  // 再把 `Block` 换回 v18 的 `left` 形状 —— 手写全套 DDL 会在「迁移要清哪些表」上失真。
  const first = openLibraryDb(file, { target: 18 })
  assert.equal(first.status, 'created')
  const db = first.db!
  db.exec(`alter table ${DB_TABLES.block} rename to ${DB_TABLES.block}_new`)
  db.exec(`create table ${DB_TABLES.block} (
    id text primary key,
    content text not null,
    annos text,
    parent text,
    left text,
    created integer not null,
    modified integer not null,
    deleted integer,
    display text,
    kind text,
    date text,
    query text,
    type text
  )`)
  const put = db.prepare(`insert into ${DB_TABLES.block} (id, content, parent, left, created, modified) values (?, ?, ?, ?, 1, 1)`)
  // 一层：c1←c2←c3 是链；c4 悬空（指向不存在的 gone）；c5 与 c2 都声称接在 c1 后 ⇒ 分叉当链头
  put.run('c1', '["c1"]', 'p', null)
  put.run('c2', '["c2"]', 'p', 'c1')
  put.run('c3', '["c3"]', 'p', 'c2')
  put.run('c4', '["c4"]', 'p', 'gone')
  put.run('c5', '["c5"]', 'p', 'c1')
  // 顶层：r1←r2
  put.run('r1', '["r1"]', null, null)
  put.run('r2', '["r2"]', null, 'r1')
  db.exec(`drop table ${DB_TABLES.block}_new`)
  writeMeta(db, META_KEYS.name, '我的库')
  db.prepare(`insert into ${DB_TABLES.opLog} (device_id, seq, at, op_json) values ('d', 1, 1, '{}')`).run()
  db.exec('pragma user_version = 18')
  db.close()

  const r = openLibraryDb(file)
  assert.equal(r.status, 'migrated', `v18 应当被迁移到 v19，实际 ${r.status}`)
  const out = r.db!
  const cols = (out.prepare(`pragma table_info(${DB_TABLES.block})`).all() as { name: string }[]).map((c) => c.name)
  assert.equal(cols.includes('left'), false, '`left` 列应当消失')
  assert.ok(cols.includes('ord'), '`ord` 列应当出现')
  assert.equal(hasContent(out), true, '迁移不许清内容')
  assert.equal(readMeta(out, META_KEYS.name), '我的库', '库级 meta 不许动')
  assert.equal(readMeta(out, META_KEYS.ftsState), 'pending', '派生层必须打回 pending')
  assert.equal(readMeta(out, META_KEYS.derivedState), 'pending', '派生层必须打回 pending')

  // 旧 `chainOrder`：链头按 id 升序，悬空/分叉的第二个也当链头，然后各自沿链走
  const lay = (parent: string | null): string[] =>
    (out.prepare(`select id from ${DB_TABLES.block} where parent is ? order by ord collate binary, id`).all(parent) as { id: string }[]).map((x) => x.id)
  assert.deepEqual(lay('p'), ['c1', 'c2', 'c3', 'c4', 'c5'], '层内顺序必须与旧读法一致')
  assert.deepEqual(lay(null), ['r1', 'r2'], '顶层顺序必须与旧读法一致')
  const opLog = out.prepare(`select name from sqlite_master where type='table' and name='${DB_TABLES.opLog}'`).all() as { name: string }[]
  assert.equal(opLog.length, 1, '旧 op_log 要作废，但表必须重建（否则第一次保存撞 no such table）')
  const opRows = out.prepare(`select count(*) as c from ${DB_TABLES.opLog}`).all() as { c: number }[]
  assert.equal(opRows[0]!.c, 0, '重建的 op_log 必须是空的（旧 op 已作废）')
  const seq = out.prepare(`select value from ${DB_TABLES.meta} where key = ?`).all(META_KEYS.seq) as { value: string }[]
  assert.equal(seq.length, 0, '序号水位必须清掉（旧 op 已作废）')
  out.close()
})

test('v27 → v29：RefRun 显式 tag/obj 口味只抬版本，内容行原样保留', () => {
  const file = tmpDb()
  const first = openLibraryDb(file, { target: 27 })
  assert.equal(first.status, 'created')
  const content = JSON.stringify([
    { id: 'r1', t: 'ref', to: 'x', flavor: '#' },
    { id: 'r2', t: 'ref', to: 'x', flavor: 'tag' },
    { id: 'r3', t: 'ref', to: 'x', flavor: 'obj' },
  ])
  applyRowWrites(first.db!, [blockRow('b1', { content })])
  first.db!.close()

  const r = openLibraryDb(file)
  assert.equal(r.status, 'migrated', `v27 应当被迁移到当前，实际 ${r.status}`)
  assert.equal(r.version, DB_SCHEMA_VERSION)
  const db = r.db!
  const kept = db.prepare(`select content from ${DB_TABLES.block} where id = 'b1'`).get() as { content: string }
  assert.equal(kept.content, content, '内容逐字节保留（历史 # 与显式 tag/obj 都不改写）')
  db.close()
})

test('v8 → v9：迁移前快照失败 ⇒ 中止迁移（保内容迁移没有回退面就不许动库）', () => {
  const file = tmpDb()
  const first = openLibraryDb(file, { target: 8 })
  assert.equal(first.status, 'created')
  applyRowWrites(first.db!, [blockRow('keep-me')])
  first.db!.close()

  const fixed = 1700000000000
  const realNow = Date.now
  Date.now = () => fixed
  try {
    const backupDir = join(dirname(file), 'backups')
    mkdirSync(backupDir, { recursive: true })
    const placeholder = join(backupDir, `${fixed}-before-migrate-v8.db`)
    writeFileSync(placeholder, 'not-a-db')

    const r = openLibraryDb(file, { target: 9 })
    assert.equal(r.status, 'migrate-failed', `快照失败必须中止，实际 ${r.status}`)
    assert.equal(r.version, 8, '失败后主库应当还是旧版本')

    const db = new DatabaseSync(file)
    const v = (db.prepare('pragma user_version').all()[0] as { user_version: number }).user_version
    const blocks = db.prepare(`select id from ${DB_TABLES.block}`).all() as { id: string }[]
    const tables = (db.prepare("select name from sqlite_master where type='table'").all() as { name: string }[]).map((t) => t.name)
    db.close()
    assert.equal(v, 8, '版本号不许前进')
    assert.deepEqual(blocks.map((b) => b.id), ['keep-me'], '内容必须还在')
    assert.equal(tables.includes(DB_TABLES.blockFts), false, '半迁移的 FTS 表不许留下')
    assert.equal(readFileSync(placeholder, 'utf8'), 'not-a-db', '占位文件不许被覆盖')
  } finally {
    Date.now = realNow
  }
})

test('v7 → v8：`QuerySpec.scope` 退场 ⇒ 旧条件形状作废（不能把子树查询静默读成整库）', () => {
  const file = tmpDb()
  const first = openLibraryDb(file, { target: 7 })
  assert.equal(first.status, 'created')
  applyRowWrites(first.db!, [blockRow('b1')])
  assert.equal(hasContent(first.db!), true)
  first.db!.close()

  const r = openLibraryDb(file, { target: 8 })
  assert.equal(r.status, 'migrated', `v7 应当被迁移到 v8，实际 ${r.status}`)
  assert.equal(hasContent(r.db!), false, '内容随旧范围形状一起作废（渲染层会重新 seed）')
  r.db!.close()
})

test('v4 → v5：查询条件换了形状 ⇒ 只丢内容（旧 `_query` 读不出来，不能留着静默空集）', () => {
  const file = tmpDb()
  const first = openLibraryDb(file, { target: 4 })
  assert.equal(first.status, 'created')
  applyRowWrites(first.db!, [blockRow('b1')])
  assert.equal(hasContent(first.db!), true)
  first.db!.close()

  const r = openLibraryDb(file, { target: 5 })
  assert.equal(r.status, 'migrated', `v4 应当被迁移到 v5，实际 ${r.status}`)
  assert.equal(hasContent(r.db!), false, '内容随旧条件形状一起作废（渲染层会重新 seed）')
  r.db!.close()
})

/* ------------------------------------------------------------ ② 偏小 ⇒ 迁移 */
/**
 * v15 → v16：**地址的归一化键一次补齐**。
 *
 * 这一格是「同名」判据的存储形态：老库只有原样拼写，迁移必须把 `norm` 按同一个
 * 归一化函数填好（分段 trim、丢空段、大小写折叠），否则按名点查会对这些名字一律
 * 答「没有」⇒ 下一次建同名块就是第二个身份。主键（原样拼写）与内容一个字节不动。
 */
test('v15 → v16：地址的归一化键一次回填，原样拼写与内容不动', () => {
  const file = tmpDb()
  const first = openLibraryDb(file, { target: 15 })
  assert.equal(first.status, 'created')
  applyRowWrites(first.db!, [blockRow('b1'), blockRow('b2')])
  applyRowWrites(first.db!, [
    { table: 'BlockAlias', op: 'upsert', key: { name: 'Project Plan' }, values: { block: 'b1', pos: 0, norm: '' } },
    { table: 'BlockAlias', op: 'upsert', key: { name: ' 甲 / 乙 ' }, values: { block: 'b2', pos: 0, norm: '' } },
  ])
  // 模拟 v15 留在盘上的行：那时没有这一列的值
  first.db!.exec(`update ${DB_TABLES.alias} set norm = null`)
  first.db!.close()

  const r = openLibraryDb(file, { target: 16 })
  assert.equal(r.status, 'migrated', `v15 应当被迁移到 v16，实际 ${r.status}`)
  const db = r.db!
  const rows = db.prepare(`select name, norm from ${DB_TABLES.alias} order by name`).all() as { name: string; norm: string }[]
  assert.deepEqual(
    rows.map((x) => [x.name, x.norm]),
    [
      [' 甲 / 乙 ', '甲/乙'],
      ['Project Plan', 'project plan'],
    ],
    '原样拼写留着（显示与主键），归一化键按同一份函数填好',
  )
  assert.equal(hasContent(db), true, '回填不碰内容')
  db.close()
})

test('v19 → v20：同步簿记两表被建出来，内容一个字节不动', () => {
  const file = tmpDb()
  // 先建到 v19（真实建库路径），塞一块，再升到 v20
  const first = openLibraryDb(file, { target: 19 })
  assert.equal(first.status, 'created')
  const db = first.db!
  applyRowWrites(db, [blockRow('keep', { content: JSON.stringify([{ t: 'text', v: '要保留' }]) })], { deviceId: 'dev' })
  db.close()

  const r = openLibraryDb(file)
  assert.equal(r.status, 'migrated', `偏小必须走迁移，实际 ${r.status}`)
  const db2 = r.db!
  const tables = (db2.prepare("select name from sqlite_master where type='table'").all() as { name: string }[]).map((t) => t.name)
  assert.ok(tables.includes(DB_TABLES.syncPackCtx), 'sync_pack_ctx 必须被建出来')
  assert.ok(tables.includes(DB_TABLES.syncClock), 'sync_clock 必须被建出来')

  // 内容原样：这两张表是**只加表**的迁移，不该碰块
  const kept = db2.prepare(`select content from ${DB_TABLES.block} where id = 'keep'`).get() as { content: string } | undefined
  assert.ok(kept, '块必须在')
  assert.deepEqual(JSON.parse(kept!.content), [{ t: 'text', v: '要保留' }], '内容一个字节不动')
  db2.close()
})

test('user_version 偏小 ⇒ migrate：旧形状退场、内容表建好、版本号升到当前', () => {
  const file = tmpDb()
  legacyDb(file, 1)
  const r = openLibraryDb(file)
  assert.equal(r.status, 'migrated', `偏小必须走迁移，实际 ${r.status}`)
  const db = r.db!
  // 旧形状（整份 blob）必须退场：一个库里只有一种形状
  const tables = (db.prepare("select name from sqlite_master where type='table'").all() as { name: string }[]).map((t) => t.name)
  assert.equal(tables.includes('workspace'), false, `v2 不该还留着 v1 的 blob 表：${tables.join(',')}`)
  for (const t of DB_CONTENT_TABLES) assert.ok(tables.includes(t), `内容表 ${t} 应当被迁移建出来：${tables.join(',')}`)
  assert.equal(r.version, DB_SCHEMA_VERSION)
  db.close()
})

test('迁移是一条条走的：中间版本也能升到当前（不是只认「上一版」）', () => {
  const file = tmpDb()
  legacyDb(file, 1)
  /** 合成两步迁移：证明机制支持多步（真实迁移表只有 v1→v2 一步，所以这里注入） */
  const steps: Migration[] = [
    { to: 2, up: (db) => void db.exec('create table t2 (a integer)') },
    { to: 3, up: (db) => void db.exec('create table t3 (a integer)') },
  ]
  const r = openLibraryDb(file, { migrations: steps, target: 3 })
  assert.equal(r.status, 'migrated')
  const db = r.db!
  const tables = (db.prepare("select name from sqlite_master where type='table' order by name").all() as { name: string }[]).map(
    (t) => t.name,
  )
  assert.ok(tables.includes('t2'), `t2 应当被第一步建出来：${tables.join(',')}`)
  assert.ok(tables.includes('t3'), `t3 应当被第二步建出来：${tables.join(',')}`)
  assert.equal(r.version, 3)
  db.close()
})

test('迁移缺一步 ⇒ 如实失败（不许「版本号升了、表没建」）', () => {
  const file = tmpDb()
  legacyDb(file, 1)
  // 目标 3 但只给到 2 那一步：跳过缺失的步骤会留下一个「能打开、但每次读写都撞 no such table」的库
  const r = openLibraryDb(file, { migrations: [{ to: 2, up: (db) => void db.exec('create table t2 (a integer)') }], target: 3 })
  assert.equal(r.status, 'migrate-failed', `缺步骤必须如实报，实际 ${r.status}`)

  const db = new DatabaseSync(file)
  const v = (db.prepare('pragma user_version').all()[0] as { user_version: number }).user_version
  db.close()
  assert.equal(v, 1, '失败之后版本号必须还是旧的')
})

/* ------------------------------------------------------------ ③ 原子性 */

test('迁移失败 ⇒ 版本号与表一起回滚（不许留半迁移库）', () => {
  const file = tmpDb()
  legacyDb(file, 1)
  const bad: Migration[] = [
    { to: 2, up: (db) => void db.exec('create table t2 (a integer)') },
    {
      to: 3,
      up: (db) => {
        db.exec('create table t3 (a integer)')
        throw new Error('synthetic migration failure')
      },
    },
  ]
  const r = openLibraryDb(file, { migrations: bad, target: 3 })
  assert.equal(r.status, 'migrate-failed', `迁移抛错必须如实报，实际 ${r.status}`)

  // 主库仍是旧版本、旧数据还在：可以只读打开，绝不能被写成新版本或空库
  const db = new DatabaseSync(file)
  const v = (db.prepare('pragma user_version').all()[0] as { user_version: number }).user_version
  const tables = (db.prepare("select name from sqlite_master where type='table'").all() as { name: string }[]).map((t) => t.name)
  const blob = db.prepare('select json from workspace where id = 1').all() as { json: string }[]
  db.close()
  assert.equal(v, 1, '失败之后版本号必须还是旧的')
  assert.equal(tables.includes('t2'), false, '第一步建的表也要一起回滚（事务边界）')
  assert.equal(blob.length, 1, '旧数据必须还在')
})

/* ------------------------------------------------------------ ⑤ 迁移前快照 */

test('迁移前快照：偏旧库打开 ⇒ backups/ 出现一份快照、主库升到当前、快照独立可开且仍是旧版本', () => {
  const file = tmpDb()
  legacyDb(file, 1)
  const r = openLibraryDb(file)
  assert.equal(r.status, 'migrated', `偏小必须走迁移，实际 ${r.status}`)
  assert.equal(r.version, DB_SCHEMA_VERSION)
  r.db!.close()

  const backupDir = join(dirname(file), 'backups')
  const snaps = existsSync(backupDir) ? readdirSync(backupDir) : []
  assert.equal(snaps.length, 1, `应当恰好一份迁移前快照：${JSON.stringify(snaps)}`)
  assert.match(snaps[0]!, /-before-migrate-v1\.db$/, `快照名要带上迁移前的旧版本号：${snaps[0]}`)

  // 快照必须**独立可开**：不是 wal 里的半截影子，也不是主库的符号链接
  const snap = new DatabaseSync(join(backupDir, snaps[0]!))
  const v = (snap.prepare('pragma user_version').all()[0] as { user_version: number }).user_version
  const blob = snap.prepare('select json from workspace where id = 1').all()
  snap.close()
  assert.equal(v, 1, `快照里的版本号应当还是迁移前的 1，实际 ${v}`)
  assert.equal(blob.length, 1, '快照里应当留着迁移前的旧形状数据')
})

test('迁移前快照：目标文件已存在（占位）⇒ 不 crash，迁移照常完成（best-effort 的反向验证）', () => {
  const file = tmpDb()
  legacyDb(file, 1)
  // 把时钟钉住，让快照目标的名字可预测，再占住那个位置
  const fixed = 1700000000000
  const realNow = Date.now
  Date.now = () => fixed
  try {
    const backupDir = join(dirname(file), 'backups')
    mkdirSync(backupDir, { recursive: true })
    const placeholder = join(backupDir, `${fixed}-before-migrate-v1.db`)
    writeFileSync(placeholder, 'not-a-db')
    const r = openLibraryDb(file)
    assert.equal(r.status, 'migrated', `快照失败不许挡迁移，实际 ${r.status}`)
    assert.equal(r.version, DB_SCHEMA_VERSION)
    r.db!.close()
    assert.equal(readFileSync(placeholder, 'utf8'), 'not-a-db', '占位文件不许被覆盖')
  } finally {
    Date.now = realNow
  }
})

test('迁移前快照：全新建库与版本正好 ⇒ 不产生快照（只在真的要动库时拍）', () => {
  const file = tmpDb()
  const first = openLibraryDb(file)
  assert.equal(first.status, 'created')
  first.db!.close()
  const second = openLibraryDb(file)
  assert.equal(second.status, 'ok')
  second.db!.close()
  assert.equal(existsSync(join(dirname(file), 'backups')), false, '没动库就不该有 backups/')
})

/* ------------------------------------------------------------ ④ 负向：seed 不覆盖 */

test('负向断言：库里有数据时，任何打开路径都不许 seed 覆盖', () => {
  const file = tmpDb()
  // 一个「用户已经写了东西」的库
  const first = openLibraryDb(file)
  assert.equal(first.status, 'created')
  const db = first.db!
  applyRowWrites(db, [blockRow('user-written'), { table: 'meta', op: 'upsert', key: { key: META_KEYS.name }, values: { value: '我的库' } }])
  db.close()

  // 再打开三次（模拟启动三次）：每次都必须是 ok，且**绝不**把 seed 写进去
  for (let i = 0; i < 3; i++) {
    const again = openLibraryDb(file)
    assert.equal(again.status, 'ok', `第 ${i + 1} 次打开应当是 ok，实际 ${again.status}`)
    const d = again.db!
    assert.deepEqual(readContentRows(d).blocks.map((b) => b.id), ['user-written'], '用户数据必须还在')
    assert.equal(readMeta(d, META_KEYS.name), '我的库')
    d.close()
  }
})

test('负向断言：`created` 只建空表，不写任何块行（seed 是调用方的事）', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  assert.equal(r.status, 'created')
  const db = r.db!
  assert.equal(hasContent(db), false, '建库不许顺手塞一份种子：种子一旦写进来，「用户数据」与「演示数据」就分不开了')
  db.close()
})

/* ------------------------------------------------------------ 形状：内容四张表 ＋ 库级三张 */

test('当前 schema 的表形状：四张内容表 ＋ settings／meta／op_log／assets ＋ FTS 两表 ＋ 子串索引 ＋ 派生三表 ＋ 同步簿记九表（没有 blob 表）', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  const tables = (db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not like 'BlockFTS\\_%' escape '\\' and name not like 'BlockGram\\_%' escape '\\'").all() as {
    name: string
  }[]).map((t) => t.name).sort()
  db.close()
  assert.deepEqual(
    tables,
    [
      DB_TABLES.alias,
      DB_TABLES.assets,
      DB_TABLES.block,
      DB_TABLES.blockFts,
      DB_TABLES.blockFtsMap,
      DB_TABLES.blockDateRef,
      DB_TABLES.blockGram,
      DB_TABLES.blockIndex,
      DB_TABLES.blockRelation,
      DB_TABLES.list,
      DB_TABLES.meta,
      DB_TABLES.opLog,
      DB_TABLES.property,
      DB_TABLES.settings,
      DB_TABLES.syncCellVersion,
      DB_TABLES.syncClock,
      DB_TABLES.syncDirty,
      DB_TABLES.syncPackCtx,
      DB_TABLES.syncCursors,
      DB_TABLES.syncSnapshotDirty,
      DB_TABLES.syncState,
      DB_TABLES.syncPurged,
      DB_TABLES.syncPurgePack,
    ].sort(),
    `实际：${tables.join(',')}`,
  )
})

test('Block 的列形状是契约：`parent`／`ord` 是落库编码，`deleted` 是软删时刻', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  const cols = (db.prepare(`pragma table_info(${DB_TABLES.block})`).all() as { name: string }[]).map((c) => c.name)
  db.close()
  for (const c of ['id', 'content', 'annos', 'parent', 'ord', 'created', 'modified', 'deleted']) {
    assert.ok(cols.includes(c), `Block 少了列 ${c}：${cols.join(',')}`)
  }
})

/* ------------------------------------------------------------ 行写入 */

test('行写入：一批一个事务，撞错整批回滚（不留半批）', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  assert.throws(
    () =>
      applyRowWrites(db, [
        blockRow('a'),
        // 表名不在白名单 ⇒ 拼 SQL 之前就被拦下（渲染层送来的表名是数据，不是代码）
        { table: 'NoSuchTable' as RowWrite['table'], op: 'upsert', key: { id: 'x' } },
      ]),
    /unknown table/,
  )
  assert.equal(hasContent(db), false, '整批失败之后一行都不许留下')
  db.close()
})

test('行写入：`delete` 只给一部分主键 ⇒ 删这一块的全部行', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  applyRowWrites(db, [
    blockRow('a'),
    { table: 'BlockProperty', op: 'upsert', key: { block: 'a', name: '_icon', pos: 0 }, values: { multi: 0, value: '"x"' } },
    { table: 'BlockProperty', op: 'upsert', key: { block: 'a', name: '_tags', pos: 0 }, values: { multi: 1, value: '"t1"' } },
    { table: 'BlockProperty', op: 'upsert', key: { block: 'a', name: '_tags', pos: 1 }, values: { multi: 1, value: '"t2"' } },
  ])
  applyRowWrites(db, [{ table: 'BlockProperty', op: 'delete', key: { block: 'a' } }])
  const left = db.prepare(`select count(*) as n from ${DB_TABLES.property}`).all() as { n: number }[]
  assert.equal(left[0]!.n, 0, '按块删必须把这块的每一格都删掉')
  db.close()
})

test('整份替换：先清四张内容表再写（换库/种子/撤销之后）', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  applyRowWrites(db, [blockRow('old')])
  replaceContentRows(db, [blockRow('new')])
  assert.deepEqual(readContentRows(db).blocks.map((b) => b.id), ['new'], '整份替换之后旧块必须不在')
  db.close()
})

/* ------------------------------------------------------------ FTS 行（v9） */

test('FTS 行：显式 rowid 插入、查询、按 rowid 删除（contentless_delete 可用）', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  applyRowWrites(db, [
    blockRow('b1'),
    { table: 'BlockFTS', op: 'insert', key: { rowid: 7 }, values: { seg: '笔记 应用', chars: '笔 记 应 用', pinyin: 'bi ji ying yong' } },
    { table: 'BlockFTSMap', op: 'upsert', key: { block_id: 'b1', source: 'content' }, values: { fts_rowid: 7 } },
  ])

  assert.deepEqual(searchFts(db, 'seg : "笔记"', 10).map((h) => h.blockId), ['b1'])
  assert.deepEqual(searchFts(db, 'chars : "笔 记"', 10).map((h) => h.blockId), ['b1'], '逐字 phrase 必须命中')
  assert.deepEqual(searchFts(db, 'chars : "笔记"', 10), [], '整词写法是静默 0 —— 查询编译器不许产这种写法')
  assert.deepEqual(searchFts(db, 'pinyin : "bi ji"*', 10).map((h) => h.blockId), ['b1'])

  applyRowWrites(db, [
    { table: 'BlockFTS', op: 'delete', key: { rowid: 7 } },
    { table: 'BlockFTSMap', op: 'delete', key: { block_id: 'b1', source: 'content' } },
  ])
  assert.deepEqual(searchFts(db, 'seg : "笔记"', 10), [])
  db.close()
})

test('FTS 行：来源是一等维度——同块多行互不干扰，查询可按来源过滤', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  applyRowWrites(db, [
    { table: 'BlockFTS', op: 'insert', key: { rowid: 1 }, values: { seg: '正文提到 设计', chars: '正 文 提 到 设 计', pinyin: 'zheng wen ti dao she ji' } },
    { table: 'BlockFTS', op: 'insert', key: { rowid: 2 }, values: { seg: '别名 设计', chars: '别 名 设 计', pinyin: 'bie ming she ji' } },
    { table: 'BlockFTSMap', op: 'upsert', key: { block_id: 'b1', source: 'content' }, values: { fts_rowid: 1 } },
    { table: 'BlockFTSMap', op: 'upsert', key: { block_id: 'b1', source: 'alias' }, values: { fts_rowid: 2 } },
  ])

  // 两个来源各一行，各带自己的来源标记
  const hits = searchFts(db, 'seg : "设计"', 10)
  assert.deepEqual(
    hits.map((h) => h.source),
    ['alias', 'content'],
    '同一块的两个来源行都命中（BM25 分数短的那行在前，不是巧合）',
  )
  // 独立过滤：只搜别名行，正文行不出
  assert.deepEqual(searchFts(db, 'seg : "设计"', 10, 0, 'alias').map((h) => h.source), ['alias'])
  assert.deepEqual(searchFts(db, 'seg : "设计"', 10, 0, 'content').map((h) => h.source), ['content'])
  assert.deepEqual(searchFts(db, 'seg : "设计"', 10, 0, 'tag'), [], '没有行属于这个来源就是空')

  // 摘掉别名行：正文行原样（一行一行的独立维护）
  applyRowWrites(db, [{ table: 'BlockFTSMap', op: 'delete', key: { block_id: 'b1', source: 'alias' } }])
  assert.deepEqual(searchFts(db, 'seg : "设计"', 10).map((h) => h.source), ['content'], '别的来源行不许被连坐')
  db.close()
})

test('FTS 行：clear 清空整表（重建索引的第一步），map 也一起清', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  applyRowWrites(db, [
    { table: 'BlockFTS', op: 'insert', key: { rowid: 1 }, values: { seg: 'a', chars: 'a', pinyin: 'a' } },
    { table: 'BlockFTSMap', op: 'upsert', key: { block_id: 'b1', source: 'content' }, values: { fts_rowid: 1 } },
  ])
  applyRowWrites(db, [
    { table: 'BlockFTS', op: 'clear', key: {} },
    { table: 'BlockFTSMap', op: 'clear', key: {} },
  ])
  assert.deepEqual(searchFts(db, 'seg : "a"', 10), [])
  assert.equal(readContentRows(db).ftsMap.length, 0)
  db.close()
})

/* ------------------------------------------------------------ A4：序号与幂等 */

test('A4：同一 (device_id, seq) 重放两次 ⇒ 一行、效果与一次相同（主键即幂等）', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  const dev = 'a'.repeat(32)
  const op = JSON.stringify({ e: 'block', id: 'b1', op: 'delete', at: 1 })

  appendOp(db, { deviceId: dev, seq: 1, at: 1, opJson: op })
  appendOp(db, { deviceId: dev, seq: 1, at: 1, opJson: op })

  const rows = db.prepare('select count(*) as n from op_log where device_id = ? and seq = ?').all(dev, 1) as { n: number }[]
  assert.equal(rows[0]!.n, 1, '同一 (device_id, seq) 只能有一行：重发天然幂等')
  db.close()
})

test('A4：seq 水位随写入推进，且落库不跳号（跳号会让对端水位出现空洞）', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  assert.equal(readSeq(db), 0, '新库的序号从 0 起')

  const n = appendLocalOps(db, 'a'.repeat(32), [{ at: 1, opJson: '{"e":"x"}' }, { at: 2, opJson: '{"e":"y"}' }])
  assert.equal(n, 2)
  assert.equal(readSeq(db), 2, '两批写入之后水位必须是 2')

  const seqs = (db.prepare('select seq from op_log order by seq').all() as { seq: number }[]).map((x) => x.seq)
  assert.deepEqual(seqs, [1, 2], `序号必须从 1 连续，实际：${seqs.join(',')}`)
  db.close()
})

test('A4：seq 与 op_log 在同一事务里 —— 撞主键时水位不许前进', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  const dev = 'a'.repeat(32)
  appendLocalOps(db, dev, [{ at: 1, opJson: '{"e":"ok"}' }])
  assert.equal(readSeq(db), 1)

  // 从 0 起算 ⇒ 下一条还是 seq=1 ⇒ 撞主键 ⇒ 整批不落、水位不动
  const n = appendLocalOps(db, dev, [{ at: 9, opJson: '{"e":"dup"}' }], { startSeq: 0 })
  assert.equal(n, 0, '撞主键的那一条必须整体不落')
  assert.equal(readSeq(db), 1, '水位不许因为一次失败的批而前进（跳号会让对端出现空洞）')
  db.close()
})

test('A4：op_log 的列形状是契约（device_id/seq/at/op_json，PK 两列）', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  const cols = (db.prepare('pragma table_info(op_log)').all() as { name: string; pk: number }[]).map((c) => `${c.name}:${c.pk}`)
  db.close()
  assert.deepEqual(cols, ['device_id:1', 'seq:2', 'at:0', 'op_json:0'], `op_log 的列与主键是契约，实际：${cols.join(' ')}`)
})

/* ------------------------------------------------------------ S4：变更流接了 */

/**
 * **每一批行写入都有对应的 op 行**（同一个事务）。
 *
 * 这是 `op_log` 接上生产写入之后的最小可判定验收：不是「表里有行」，
 * 而是「**每一批**落盘都有一条账」—— 前者在有空洞时照样绿。
 */
test('S4：一批行写入 ＋ 变更流 ⇒ 同一个事务，op_log 与水位一起前进', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  const dev = 'b'.repeat(32)

  const ops = [
    { at: 11, opJson: JSON.stringify({ e: 'block', id: 'b1', op: 'upsert', value: { content: [] }, at: 11 }) },
    { at: 12, opJson: JSON.stringify({ e: 'prop', block: 'b1', name: '_icon', op: 'set', value: 'x', at: 12 }) },
  ]
  applyRowWrites(db, [blockRow('b1')], { deviceId: dev, oplog: ops })

  const rows = db.prepare('select seq, at, op_json from op_log where device_id = ? order by seq').all(dev) as {
    seq: number
    at: number
    op_json: string
  }[]
  assert.equal(rows.length, 2, '两批 op ⇒ 两行账（每一批落盘都有对应记录）')
  assert.deepEqual(rows.map((x) => x.seq), [1, 2], '序号连续')
  assert.equal(readSeq(db), 2, '水位与 op_log 一起前进')
  assert.equal(JSON.parse(rows[0]!.op_json).id, 'b1', 'op_json 存的是那条 op 本身（不拆列）')
  db.close()
})

test('S4：行写入失败 ⇒ 变更流也不落（同一个事务，不能留半批）', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  const dev = 'c'.repeat(32)

  // 一条会失败的写入：update 匹配不到行 ⇒ 抛错（见 `runWrite`）
  const bad = { table: 'Block' as const, op: 'update' as const, key: { id: '不存在' }, values: { content: '[]' } }
  assert.throws(() =>
    applyRowWrites(db, [bad], { deviceId: dev, oplog: [{ at: 1, opJson: '{"e":"x"}' }] }),
  )

  const n = (db.prepare('select count(*) as n from op_log').all() as { n: number }[])[0]!.n
  assert.equal(n, 0, '行写入失败 ⇒ 变更流一行都不许留（半批历史比没有历史更糟）')
  assert.equal(readSeq(db), 0, '水位也不许前进')
  db.close()
})

test('整份替换＝新 genesis：清旧日志、序号归零，再把这一批 op 写进去', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  const dev = 'd'.repeat(32)

  // 先写一段旧历史
  applyRowWrites(db, [blockRow('old')], {
    deviceId: dev,
    oplog: [{ at: 1, opJson: JSON.stringify({ e: 'block', id: 'old', op: 'exist', state: 'deleted', at: 1 }) }],
  })
  assert.equal(readSeq(db), 1)

  // 整份替换 ＋ 新 genesis：旧日志必须被清掉，序号从 0 重新开始
  replaceContentRows(db, [blockRow('seed')], {
    deviceId: dev,
    oplog: [
      { at: 2, opJson: JSON.stringify({ e: 'block', id: 'seed', op: 'upsert', value: { parent: null, prev: null, created: 2, modified: 2, content: [] }, at: 2 }) },
    ],
  })
  const rows = db.prepare('select seq, op_json from op_log order by seq').all() as { seq: number; op_json: string }[]
  assert.equal(rows.length, 1, '旧历史被清掉，只剩新 genesis 这一条')
  assert.equal(rows[0]!.seq, 1, '序号从 0 重新走到 1')
  assert.equal(JSON.parse(rows[0]!.op_json).id, 'seed')
  assert.equal(readSeq(db), 1)
  db.close()
})

/* ------------------------------------------------------------ 日志即状态 */

test('撤销一次插入后重开 ⇒ 块不进回收站（purged 删行，不是写 deleted）', () => {
  const file = tmpDb()
  const r = openLibraryDb(file)
  const db = r.db!
  const dev = 'e'.repeat(32)

  const root = mkBlock('根', { created: 1, modified: 1 })
  const store = new BlockStore([root])
  const kb = new MemoryKb(store)
  const wsOf = (): StoredWorkspace => ({ blocks: store.blocks, activeId: root.id, savedAt: 1 })
  const log = (ops: readonly Op[]): { at: number; opJson: string }[] =>
    ops.map((op) => ({ at: op.at, opJson: JSON.stringify(op) }))

  // 种子：整份替换 ＝ 新 genesis
  const genesis = diff([], store.blocks)
  replaceContentRows(db, workspaceToRowWrites(wsOf()), { deviceId: dev, oplog: log(genesis) })

  // 插入一块并落盘
  const fresh = mkBlock('新', { created: 2, modified: 2 })
  const insTx = kb.tx((tx) => tx.insert(fresh, root.id, 0))
  const ins = insTx.ops
  applyRowWrites(db, rowWritesFor(wsOf(), ins), { deviceId: dev, oplog: log(ins) })

  // ⌘Z：撤销一次插入 ⇒ `exist{purged}`
  store.record(insTx.undo, null, 'other', 1)
  const undo = store.undo('me', null)!.ops
  applyRowWrites(db, rowWritesFor(wsOf(), undo), { deviceId: dev, oplog: log(undo) })

  const reloaded = rowsToWorkspace(readContentRows(db))
  const found = reloaded.blocks.flatMap(function walk(b) { return [b, ...b.children.flatMap(walk)] }).find((b) => b.id === fresh.id)
  assert.equal(found, undefined, '撤销后重开：块必须真的不在（连回收站也不该有）')

  // 日志与行必须说同一件事：从空森林重放 op_log ＝ 装载出来的库
  const rows = db.prepare('select op_json from op_log order by seq').all() as { op_json: string }[]
  const ops = rows.map((x) => JSON.parse(x.op_json) as Op)
  assert.equal(
    forestFingerprint(replay(ops)),
    forestFingerprint(reloaded.blocks),
    'replay(op_log) 必须等于装载出来的模型（日志是状态的事实源）',
  )
  db.close()
})
