/**
 * **同步簿记的读写**（跑**真 SQLite**）：游标向量与 HLC 水位。
 *
 * 判据三条：
 *   ① `sync_pack_ctx` 一次写、重启后仍读得出（合并要在开库之后读它）；
 *   ② `sync_clock` 单行 upsert，重启后接着计数（不撞号）；
 *   ③ 坏行当「没看到」——保守方向（多报冲突，不静默丢）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyRowWrites, openLibraryDb } from '../src/kernel/library/sqlite.ts'
import {
  cellVersionStore,
  clearBookkeeping,
  hasBookkeeping,
  markPurgePacks,
  markPurged,
  markPurgedPushed,
  packCtxLookup,
  packCtxOf,
  pendingPurged,
  prunePackCtx,
  purgedIds,
  purgedPacks,
  readClock,
  readCursors,
  readOwnSeq,
  writeClock,
  writeOwnSeq,
  writePackCtx,
} from '../src/kernel/library/sync-store.ts'
import { hashesOfBlocks, markDirty, resetDirty, takeDirty, versionsOf } from '../src/kernel/library/dirty.ts'
import { handleBookFlush, handleBookLoad } from '../electron/sync/ipc-handlers.ts'
import { HlcClock } from '../src/core/sync/hlc.ts'
import type { Db } from '../src/kernel/library/sqlite.ts'

const dirs: string[] = []
function tmpDb(): string {
  const d = mkdtempSync(join(tmpdir(), 'qua-sync-store-'))
  dirs.push(d)
  return join(d, 'qua.db')
}
/** 开库并拿到可写句柄（`openLibraryDb` 返回的是结果对象，句柄在 `db` 字段） */
function opened(file: string): Db {
  const r = openLibraryDb(file)
  if (!('db' in r)) throw new Error(`openLibraryDb failed: ${r.status}`)
  return r.db
}

process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

test('sync_pack_ctx：写一行、读回来形状一致', () => {
  const file = tmpDb()
  const db = opened(file)
  writePackCtx(db, 'a', 3, { b: 2, c: 7 })
  const ctxOf = packCtxLookup(db)
  assert.deepEqual(ctxOf('a', 3), { b: 2, c: 7 })
  assert.equal(ctxOf('a', 4), undefined, '没写过的包 ⇒ 没看到')
  db.close()
})

test('sync_pack_ctx：同一个包重发覆盖而不是追加（幂等）', () => {
  const file = tmpDb()
  const db = opened(file)
  writePackCtx(db, 'a', 3, { b: 1 })
  writePackCtx(db, 'a', 3, { b: 1 })
  const rows = db.prepare('select count(*) as n from sync_pack_ctx').get() as { n: number }
  assert.equal(rows.n, 1, '同一个 (dev, seq) 只能有一行')
  db.close()
})

test('sync_pack_ctx：重启后仍读得出（这是它必须落库的理由）', () => {
  const file = tmpDb()
  const db1 = opened(file)
  writePackCtx(db1, 'a', 3, { b: 2 })
  db1.close()

  const db2 = opened(file)
  const ctxOf = packCtxLookup(db2)
  assert.deepEqual(ctxOf('a', 3), { b: 2 }, '重启后「谁看到了谁」不能丢 —— 丢了顺序编辑会全变冲突')
  db2.close()
})

test('sync_pack_ctx：坏 JSON 当「没看到」（保守方向）', () => {
  const file = tmpDb()
  const db = opened(file)
  writePackCtx(db, 'a', 3, { b: 2 })
  // 手工写一行坏值
  db.prepare("update sync_pack_ctx set ctx_json = 'not json' where device_id = 'a' and seq = 3").run()
  const ctxOf = packCtxLookup(db)
  assert.equal(ctxOf('a', 3), undefined, '坏行不能当成空向量（空向量 = 确定没看到，语义不同）')
  db.close()
})

test('readCursors：每设备取最大水位', () => {
  const file = tmpDb()
  const db = opened(file)
  writePackCtx(db, 'a', 1, {})
  writePackCtx(db, 'a', 5, {})
  writePackCtx(db, 'b', 2, {})
  assert.deepEqual(readCursors(db), { a: 5, b: 2 })
  db.close()
})

test('sync_clock：单行 upsert，重启后接着计数', () => {
  const file = tmpDb()
  const db1 = opened(file)
  assert.deepEqual(readClock(db1), { wall: 0, counter: 0 }, '从没写过 ⇒ 零')
  writeClock(db1, { wall: 1000, counter: 4 })
  db1.close()

  const db2 = opened(file)
  assert.deepEqual(readClock(db2), { wall: 1000, counter: 4 })

  // 接着走：同一毫秒不撞号
  const clock = new HlcClock('a', readClock(db2), () => 1000)
  const next = clock.tick()
  assert.equal(next.counter, 5, '重启后必须接着计数')
  writeClock(db2, clock.snapshot())

  const rows = db2.prepare('select count(*) as n from sync_clock').get() as { n: number }
  assert.equal(rows.n, 1, '单行表：不许出现第二行')
  db2.close()
})

test('own_seq：写一行、重启后接着数（引擎每轮新建，靠它不回到 1）', () => {
  const file = tmpDb()
  const db1 = opened(file)
  assert.equal(readOwnSeq(db1), 0, '从没写过 ⇒ 0')
  writeOwnSeq(db1, 7)
  db1.close()
  const db2 = opened(file)
  assert.equal(readOwnSeq(db2), 7)
  writeOwnSeq(db2, 8)
  assert.equal(readOwnSeq(db2), 8)
  db2.close()
})

test('value_hash：随版本写回，重启后读得出；只更新版本时保留旧哈希', () => {
  const file = tmpDb()
  const db1 = opened(file)
  const vs1 = cellVersionStore(db1)
  assert.equal(vs1.hashOf('b:b1#content'), undefined)
  vs1.set('b:b1#content', { hlc: { wall: 1, counter: 0, dev: 'a' }, seq: 1 }, 'abc123')
  vs1.flush()
  db1.close()

  const db2 = opened(file)
  const vs2 = cellVersionStore(db2)
  assert.equal(vs2.hashOf('b:b1#content'), 'abc123', '重启后哈希跟着版本落库')
  vs2.set('b:b1#content', { hlc: { wall: 2, counter: 0, dev: 'b' }, seq: 2 })
  assert.equal(vs2.hashOf('b:b1#content'), 'abc123', 'pull 只更新版本时不能抹掉哈希')
  vs2.flush()
  db2.close()
})

test('book load/flush 往返：ownSeq / hlc / logBytes 经真 SQLite 不丢；格哈希/版本按需读', () => {
  const file = tmpDb()
  const db = opened(file)
  const deps = { db, store: () => null, rootKey: () => null, keyState: () => null }
  const delta = {
    packs: [{ dev: 'a', seq: 1, cur: { a: 1 } }],
    versions: [{ key: 'b:b1#content', v: { hlc: { wall: 5, counter: 2, dev: 'a' }, seq: 1 } }],
    valueHashes: [{ key: 'b:b1#content', hash: 'deadbeef' }],
    ownSeq: 3,
    hlc: { wall: 5000, counter: 9 },
    logBytes: 1234,
  }
  assert.equal((handleBookFlush(deps, delta) as { ok: boolean }).ok, true)
  const loaded = handleBookLoad(deps) as {
    ownSeq: number
    hlc: { wall: number; counter: number }
    logBytes: number
  }
  assert.equal(loaded.ownSeq, 3)
  assert.deepEqual(loaded.hlc, { wall: 5000, counter: 9 })
  assert.equal(loaded.logBytes, 1234, '快照判据的输入要跨引擎实例')

  // 格版本与值哈希不再随 load 整表读：按格/按块取
  assert.deepEqual(versionsOf(db, ['b:b1#content', 'b:b1#missing']), [
    { key: 'b:b1#content', v: { hlc: { wall: 5, counter: 2, dev: 'a' }, seq: 1 } },
  ])
  assert.deepEqual(hashesOfBlocks(db, ['b1']), [{ key: 'b:b1#content', hash: 'deadbeef' }])
  db.close()
})

test('hasBookkeeping：三张缓存表任一有内容就为真，清空后为假', () => {
  const file = tmpDb()
  const db = opened(file)
  assert.equal(hasBookkeeping(db), false, '全新库 ⇒ 空账')
  writeOwnSeq(db, 1)
  assert.equal(hasBookkeeping(db), true, '写过序号也算')
  clearBookkeeping(db)
  assert.equal(hasBookkeeping(db), false)
  writePackCtx(db, 'a', 1, {})
  assert.equal(hasBookkeeping(db), true, '收到过包也算')
  db.close()
})

test('世代切换：clearBookkeeping 一次清掉三张缓存表（清桶后不静默跳过 push）', () => {
  const file = tmpDb()
  const db = opened(file)
  writePackCtx(db, 'a', 1, { a: 1 })
  const vs = cellVersionStore(db)
  vs.set('b:b1#content', { hlc: { wall: 1, counter: 0, dev: 'a' }, seq: 1 }, 'hash1')
  vs.flush()
  writeClock(db, { wall: 5000, counter: 9 })
  writeOwnSeq(db, 7)

  clearBookkeeping(db)

  assert.equal(packCtxLookup(db)('a', 1), undefined, '游标清了')
  assert.equal(cellVersionStore(db).hashOf('b:b1#content'), undefined, '值哈希清了（下次 push 会全量发）')
  assert.deepEqual(readClock(db), { wall: 0, counter: 0 }, '时钟清了')
  assert.equal(readOwnSeq(db), 0, '序号水位清了')
  db.close()
})

test('packCtxOf：只读这一包 carrier 的游标（不整表读）', () => {
  const file = tmpDb()
  const db = opened(file)
  writePackCtx(db, 'a', 1, { b: 1 })
  writePackCtx(db, 'a', 2, { c: 3 })
  writePackCtx(db, 'b', 9, {})
  const rows = packCtxOf(db, [{ dev: 'a', seq: 2 }, { dev: 'a', seq: 7 }, { dev: '', seq: 0 }])
  assert.deepEqual(rows, [{ dev: 'a', seq: 2, ctx: { c: 3 } }], '没有的当「没看到」；空设备名不问')
  db.close()
})

test('prunePackCtx：没有活格版本引用的包行被删；水位先搬进 sync_cursors', () => {
  const file = tmpDb()
  const db = opened(file)
  writePackCtx(db, 'a', 1, {})
  writePackCtx(db, 'a', 2, {})
  writePackCtx(db, 'a', 3, {})
  writePackCtx(db, 'b', 4, {})
  // 只剩两条格版本：一格来自 a:2，一格来自 b:4
  const vs = cellVersionStore(db)
  vs.set('b:x#content', { hlc: { wall: 1, counter: 0, dev: 'a' }, seq: 2 }, 'h1')
  vs.set('b:y#content', { hlc: { wall: 1, counter: 0, dev: 'b' }, seq: 4 }, 'h2')
  vs.flush()

  assert.equal(prunePackCtx(db), 2, 'a:1 与 a:3 无人引用')
  const ctxOf = packCtxLookup(db)
  assert.deepEqual(ctxOf('a', 2), {}, '被引用的留着')
  assert.deepEqual(ctxOf('b', 4), {}, '被引用的留着')
  assert.equal(ctxOf('a', 1), undefined)
  assert.equal(ctxOf('a', 3), undefined, 'a 的水位行删了，但游标不能回退')
  assert.deepEqual(readCursors(db), { a: 3, b: 4 }, '水位搬进 sync_cursors 后再删 ctx')
  db.close()
})

test('book flush 带 snapshotDone ⇒ 顺带剪枝（同一事务）', () => {
  const file = tmpDb()
  const db = opened(file)
  writePackCtx(db, 'a', 1, {})
  writePackCtx(db, 'a', 2, {})
  const vs = cellVersionStore(db)
  vs.set('b:x#content', { hlc: { wall: 1, counter: 0, dev: 'a' }, seq: 2 }, 'h')
  vs.flush()
  const r = handleBookFlush({ db, store: () => null, rootKey: () => null, keyState: () => null }, { snapshotDone: true })
  assert.equal((r as { ok: boolean }).ok, true)
  assert.equal((r as { pruned: number }).pruned, 1)
  assert.equal(packCtxLookup(db)('a', 1), undefined, '快照成功后死重被清')
  assert.deepEqual(readCursors(db), { a: 2 })
  db.close()
})

test('purge 墓碑：清格版本、pending→pushed 单调、包坐标可查', () => {
  const file = tmpDb()
  const db = opened(file)
  const vs = cellVersionStore(db)
  vs.set('b:x#content', { hlc: { wall: 1, counter: 0, dev: 'a' }, seq: 1 }, 'h')
  vs.flush()

  markPurged(db, ['x'], 1000)
  assert.deepEqual(pendingPurged(db), ['x'], '还没发出去')
  assert.deepEqual(purgedIds(db), ['x'])
  assert.deepEqual(hashesOfBlocks(db, ['x']), [], '行没了，格版本/哈希也清掉')
  assert.deepEqual(versionsOf(db, ['b:x#content']), [])

  markPurgedPushed(db, ['x'])
  assert.deepEqual(pendingPurged(db), [], '发出去之后不再重发')

  // 单调：远端再报一次（pushed=1）或用更早的 at 写，都不会让它退回待发
  markPurged(db, ['x'], 500, 0)
  assert.deepEqual(pendingPurged(db), [], 'pushed 不能被普通写降回 0')

  markPurgePacks(db, [{ dev: 'a', seq: 3 }])
  assert.deepEqual(purgedPacks(db), [{ dev: 'a', seq: 3 }])
  db.close()
})

test('purge 墓碑：takeDirty 排除它；resetDirty/clearBookkeeping 清空它', () => {
  const file = tmpDb()
  const db = opened(file)
  markDirty(db, ['x', 'y'], 1000)
  markPurged(db, ['x'], 1000)
  const dirty = takeDirty(db)
  assert.deepEqual(dirty.ids, ['y'], '墓碑 id 的行已经没了，不进 push 考察集')

  resetDirty(db)
  assert.deepEqual(purgedIds(db), [])
  assert.deepEqual(purgedPacks(db), [])
  assert.equal(hasBookkeeping(db), false)
  db.close()
})

test('book flush：收到的墓碑记 pushed=1；purgeAck 置已发；包坐标进保留集', () => {
  const file = tmpDb()
  const db = opened(file)
  writePackCtx(db, 'a', 1, {})
  const r1 = handleBookFlush(
    { db, store: () => null, rootKey: () => null, keyState: () => null },
    { purged: ['x'], purgePacks: [{ dev: 'a', seq: 2 }] },
  )
  assert.equal((r1 as { ok: boolean }).ok, true)
  assert.deepEqual(purgedIds(db), ['x'])
  assert.deepEqual(pendingPurged(db), [], '收到即视为已发过')
  assert.deepEqual(purgedPacks(db), [{ dev: 'a', seq: 2 }])

  markPurged(db, ['z'], 1000, 0)
  assert.deepEqual(pendingPurged(db), ['z'])
  handleBookFlush({ db, store: () => null, rootKey: () => null, keyState: () => null }, { purgeAck: ['z'] })
  assert.deepEqual(pendingPurged(db), [])
  db.close()
})

test('行写入路径：purged 与行同一个事务（空行批也能落墓碑）', () => {
  const file = tmpDb()
  const db = opened(file)
  const vs = cellVersionStore(db)
  vs.set('b:z#content', { hlc: { wall: 1, counter: 0, dev: 'a' }, seq: 1 }, 'h')
  vs.flush()

  applyRowWrites(db, [], { purged: ['z'] })
  assert.deepEqual(pendingPurged(db), ['z'], '没有行写入也要落墓碑（清空回收站的一批通常就没有行）')
  assert.deepEqual(hashesOfBlocks(db, ['z']), [], '同事务清掉该块的格版本')
  db.close()
})
