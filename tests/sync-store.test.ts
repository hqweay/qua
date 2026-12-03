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
import { openLibraryDb } from '../electron/library/sqlite.ts'
import { packCtxLookup, readClock, readCursors, writeClock, writePackCtx } from '../electron/library/sync-store.ts'
import { HlcClock } from '../src/core/sync/hlc.ts'
import type { Db } from '../electron/library/sqlite.ts'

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
