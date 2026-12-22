/**
 * **因果判定接真表**：`pack_ctx` 从 SQLite 来，合并判出「顺序编辑 / 真并发」。
 *
 * 这一条是步 2 的验收判据。它证明的不是「`merge.ts` 的代数对不对」（那已被
 * `tests/sync-merge.test.ts` 钉住），而是**「因果上下文从哪来」这条路是通的**：
 * 包写进 `sync_pack_ctx`、重启后仍读得出、合并据此判出正确结论。
 *
 * 为什么这一步不能只在内存里做：合并发生在**每次开库之后**。因果上下文只在内存的话，
 * 重启后所有历史包都变成「没看到」，于是每个顺序编辑都会被误报成冲突——
 * 用户会看到一堆本来不存在的冲突卡片。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkBlock } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import type { CellValue } from '../src/core/sync/cells.ts'
import { cellsOfBlock } from '../src/core/sync/pack.ts'
import { mergeCells } from '../src/core/sync/merge.ts'
import { HlcClock } from '../src/core/sync/hlc.ts'
import { openLibraryDb, type Db } from '../src/kernel/library/sqlite.ts'
import { packCtxLookup, writeClock, writePackCtx } from '../src/kernel/library/sync-store.ts'

const dirs: string[] = []
function tmpDb(): string {
  const d = mkdtempSync(join(tmpdir(), 'qua-sync-causal-'))
  dirs.push(d)
  return join(d, 'qua.db')
}
process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

function opened(file: string): Db {
  const r = openLibraryDb(file)
  if (!('db' in r)) throw new Error(`openLibraryDb failed: ${r.status}`)
  return r.db
}

/** 一块带正文的块（同步只需要它的 content 格） */
function block(id: string, text: string) {
  const b = { ...mkBlock(text, { created: 1, modified: 1 }), id }
  normalizeOrds([b])
  return b
}

test('顺序编辑：B 看到 A 之后改 —— 重启后仍不报冲突', () => {
  const file = tmpDb()

  // A 在 #1 写了 v1
  const aVersion = { hlc: { wall: 1000, counter: 0, dev: 'a' }, seq: 1 }
  const aCell: CellValue = { key: 'b:x#content', value: { runs: [], modified: 1000 }, v: aVersion }

  // B 在 #1 写了 v2，生产时已看到 a 的 #1
  const bVersion = { hlc: { wall: 2000, counter: 0, dev: 'b' }, seq: 1 }
  const bCell: CellValue = { key: 'b:x#content', value: { runs: [], modified: 2000 }, v: bVersion }

  const db1 = opened(file)
  writePackCtx(db1, 'a', 1, {}) // A 的包：没看到任何人
  writePackCtx(db1, 'b', 1, { a: 1 }) // B 的包：看到了 A 的 #1
  db1.close()

  // **重启**：这一步是关键 —— 因果上下文必须从盘上读得出来
  const db2 = opened(file)
  const ctxOf = packCtxLookup(db2)

  const merged = mergeCells([aCell], [bCell], ctxOf)
  assert.equal(merged.conflicts.size, 0, 'B 是在看到 A 的前提下改的 —— 这不是冲突')
  assert.equal(merged.winners.get('b:x#content'), bCell, 'B 的版本赢（它是后写的）')
  db2.close()
})

test('真并发：两边互没看到 —— 报冲突且两版都在', () => {
  const file = tmpDb()
  const aCell: CellValue = { key: 'b:x#content', value: { runs: [], modified: 1000 }, v: { hlc: { wall: 1000, counter: 0, dev: 'a' }, seq: 1 } }
  const bCell: CellValue = { key: 'b:x#content', value: { runs: [], modified: 2000 }, v: { hlc: { wall: 2000, counter: 0, dev: 'b' }, seq: 1 } }

  const db1 = opened(file)
  writePackCtx(db1, 'a', 1, {})
  writePackCtx(db1, 'b', 1, {}) // 两边都没看到对方
  db1.close()

  const db2 = opened(file)
  const merged = mergeCells([aCell], [bCell], packCtxLookup(db2))
  assert.equal(merged.conflicts.size, 1, '真并发必须报冲突')
  assert.equal(merged.conflicts.get('b:x#content')!.length, 2, '两版都要留着，不能静默丢')
  db2.close()
})

test('端到端：脏格 → 包 → 落库 → 重启 → 合并，顺序编辑不误报', () => {
  const file = tmpDb()

  // A 与 B 从同一基线出发
  const base = block('x', '原文')
  const places = { parent: null as string | null, ord: base.ord }

  // A 改成「A 版」
  const aAfter = block('x', 'A 版')
  const clockA = new HlcClock('a', { wall: 0, counter: 0 }, () => 1000)
  const cellsA = cellsOfBlock(aAfter, { hlc: clockA.tick(), seq: 1 }, base, undefined, places, places)

  // B **看到 A 之后**改成「B 版」
  const bAfter = block('x', 'B 版')
  const clockB = new HlcClock('b', { wall: 0, counter: 0 }, () => 2000)
  const cellsB = cellsOfBlock(bAfter, { hlc: clockB.tick(), seq: 1 }, aAfter, undefined, places, places)

  const db1 = opened(file)
  writePackCtx(db1, 'a', 1, {}) // A 的包
  writePackCtx(db1, 'b', 1, { a: 1 }) // B 的包：看到了 A 的 #1
  db1.close()

  const db2 = opened(file)
  const merged = mergeCells(cellsA, cellsB, packCtxLookup(db2))
  assert.equal(merged.conflicts.size, 0, 'B 看到了 A 的改动 ⇒ 顺序编辑，不是冲突')
  const content = merged.winners.get('b:x#content')!.value as { runs: { t: string; v: string }[]; modified: number }
  assert.equal(content.runs[0]?.v, 'B 版', 'B 的版本生效（它是后写的）')
  db2.close()
})

test('HLC 水位落库：重启后生成的版本比见过的远端新', () => {
  const file = tmpDb()
  const db1 = opened(file)
  const clock1 = new HlcClock('a', { wall: 0, counter: 0 }, () => 100)
  clock1.observe({ wall: 9000, counter: 3, dev: 'b' })
  writeClock(db1, clock1.snapshot())
  db1.close()

  const db2 = opened(file)
  const rows = db2.prepare('select wall, counter from sync_clock where id = 1').get() as { wall: number; counter: number }
  assert.equal(rows.wall, 9000, '水位必须落库 —— 否则重启后慢时钟设备又开始永远输')
  assert.equal(rows.counter, 4)
  db2.close()
})
