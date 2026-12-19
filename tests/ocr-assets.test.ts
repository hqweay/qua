/**
 * **资产行上的 OCR 两列**（真文件系统 ＋ 真 SQLite）：
 *
 *   ① `ocrGapPage` 是缺口游标：没算过 / rev 不符 / 准入不过三件事在同一个 `where`；
 *   ② keyset 翻页不漏不重（`(added_at, hash)` 倒序，失败行不卡游标）；
 *   ③ `ocrTexts` / `ocrState` 是窄读：长文本不进 `AssetMeta`（开库不读它）；
 *   ④ 完成标记与它认证的 FTS 行**同一次写**（同一个事务）——这是「不会出现
 *      done 但搜不到」的机器证据。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFolderAssetStore } from '../electron/library/assets.ts'
import { readAssetBlockRefs } from '../electron/library/reads.ts'
import { applyRowWrites, openLibraryDb, type Db } from '../electron/library/sqlite.ts'
import { DB_TABLES } from '../src/core/identity/library.ts'

const dirs: string[] = []
function tmpLibrary(): { db: Db; store: ReturnType<typeof createFolderAssetStore> } {
  const d = mkdtempSync(join(tmpdir(), 'qua-ocr-assets-'))
  dirs.push(d)
  const r = openLibraryDb(join(d, 'qua.db'))
  assert.equal(r.status, 'created')
  const assets = join(d, 'assets')
  mkdirSync(assets, { recursive: true })
  return { db: r.db!, store: createFolderAssetStore(r.db!, assets) }
}
process.on('exit', () => {
  for (const d of dirs) {
    try {
      rmSync(d, { recursive: true, force: true })
    } catch {
      /* Windows 上未关闭的 SQLite 句柄会锁住临时目录，退出清理失败不应改变测试结论 */
    }
  }
})

/** 最小 PNG 头：够嗅类型、够读尺寸（不解码） */
function pngHead(w: number, h: number): Uint8Array {
  const b = new Uint8Array(33)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  b.set([0, 0, 0, 13], 8)
  b.set(new TextEncoder().encode('IHDR'), 12)
  const be32 = (o: number, v: number): void => {
    b[o] = (v >>> 24) & 0xff
    b[o + 1] = (v >>> 16) & 0xff
    b[o + 2] = (v >>> 8) & 0xff
    b[o + 3] = v & 0xff
  }
  be32(16, w)
  be32(20, h)
  return b
}

test('缺口游标：没算过的图片进、算完且 rev 相同的不进、rev 变了再进', async () => {
  const { db, store } = tmpLibrary()
  const meta = await store.put(pngHead(96, 60), 'image/png', { w: 96, h: 60 })

  const first = store.ocrGapPage({ rev: 7, limit: 10 })
  assert.deepEqual(
    first.rows.map((r) => r.hash),
    [meta.hash],
  )

  applyRowWrites(db, [], { ocr: [{ hash: meta.hash, text: '合同号 123', rev: 7 }] })
  assert.deepEqual(store.ocrGapPage({ rev: 7, limit: 10 }).rows, [])
  assert.deepEqual(
    store.ocrGapPage({ rev: 8, limit: 10 }).rows.map((r) => r.hash),
    [meta.hash],
    '引擎升级（rev 变）⇒ 整库待补算',
  )

  assert.deepEqual(store.ocrState(meta.hash), { text: '合同号 123', rev: 7 })
  assert.deepEqual(store.ocrTexts([meta.hash]), new Map([[meta.hash, '合同号 123']]))
})

test('准入：非图片不进游标（书不 OCR）', async () => {
  const { store } = tmpLibrary()
  const pdf = await store.put(new TextEncoder().encode('%PDF-1.7 fake'), 'application/pdf')
  assert.deepEqual(store.ocrGapPage({ rev: 1, limit: 10 }).rows.map((r) => r.hash), [])
  assert.ok(pdf.hash !== '')
})

test('keyset 翻页：limit=1 能把三张图逐页取完，不重不漏', async () => {
  const { store } = tmpLibrary()
  const metas = [
    await store.put(pngHead(32, 32), 'image/png', { w: 32, h: 32 }),
    await store.put(pngHead(64, 64), 'image/png', { w: 64, h: 64 }),
    await store.put(pngHead(96, 96), 'image/png', { w: 96, h: 96 }),
  ]
  const seen: string[] = []
  let cursor: { afterAt: number; afterHash: string } | undefined
  for (let i = 0; i < 5; i++) {
    const page = store.ocrGapPage({ rev: 3, limit: 1, ...(cursor ?? {}) })
    seen.push(...page.rows.map((r) => r.hash))
    if (!page.next) break
    cursor = page.next
  }
  assert.equal(seen.length, 3)
  assert.deepEqual(new Set(seen), new Set(metas.map((m) => m.hash)))
})

test('空串是 done：空白图不再进游标；批读仍说出「算过、没有字」', async () => {
  const { db, store } = tmpLibrary()
  const meta = await store.put(pngHead(96, 60), 'image/png', { w: 96, h: 60 })
  applyRowWrites(db, [], { ocr: [{ hash: meta.hash, text: '', rev: 2 }] })
  assert.deepEqual(store.ocrGapPage({ rev: 2, limit: 10 }).rows, [])
  // `null`（没算过）行不出现；`''` 出现——两者语义不同，读侧据此区分「没算」与「没字」
  assert.equal(store.ocrTexts([meta.hash]).get(meta.hash), '')
})

test('完成标记与同批 FTS 行一次写入（同事务 ⇒ 不存在「done 但搜不到」）', async () => {
  const { db, store } = tmpLibrary()
  const meta = await store.put(pngHead(96, 60), 'image/png', { w: 96, h: 60 })
  applyRowWrites(
    db,
    [
      {
        table: 'BlockFTS',
        op: 'insert',
        key: { rowid: 1 },
        values: { seg: '合同号', chars: '合同号', pinyin: 'hetonghao' },
      },
      { table: 'BlockFTSMap', op: 'upsert', key: { block_id: 'b1', source: 'ocr' }, values: { fts_rowid: 1 } },
    ],
    { ocr: [{ hash: meta.hash, text: '合同号 123', rev: 4 }] },
  )
  const fts = db.prepare(`select count(*) as n from ${DB_TABLES.blockFts}`).get() as { n: number }
  assert.equal(fts.n, 1)
  const mapped = db.prepare(`select source from ${DB_TABLES.blockFtsMap} where block_id = 'b1'`).get() as {
    source: string
  }
  assert.equal(mapped.source, 'ocr')
  assert.deepEqual(store.ocrState(meta.hash), { text: '合同号 123', rev: 4 })
})

test('反查引用块：正文子串与属性值两路合并（SQL 只给超集，判定在渲染层）', async () => {
  const { db, store } = tmpLibrary()
  const meta = await store.put(pngHead(96, 60), 'image/png', { w: 96, h: 60 })
  db.prepare(`insert into ${DB_TABLES.block} (id, content, created, modified) values (?, ?, ?, ?)`).run(
    'b1',
    JSON.stringify([{ id: 'r1', t: 'asset', asset: meta.hash }]),
    1,
    1,
  )
  db.prepare(`insert into ${DB_TABLES.block} (id, content, created, modified) values (?, ?, ?, ?)`).run(
    'b2',
    '无关',
    1,
    1,
  )
  // 属性值按**落库编码**存（JSON）：字符串带引号。按裸 hash 比 `value` 会一行都匹配不到。
  db.prepare(`insert into ${DB_TABLES.property} (block, name, pos, multi, value) values (?, ?, ?, ?, ?)`).run(
    'b2',
    '_asset',
    0,
    0,
    JSON.stringify(meta.hash),
  )
  assert.deepEqual(new Set(readAssetBlockRefs(db, [meta.hash])), new Set(['b1', 'b2']))
})
