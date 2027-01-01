/**
 * 资产文件夹适配器（**真文件系统 ＋ 真 SQLite**）。
 *
 * 判据（新的四条不变量一一对应）：
 *   ① **一图一行一文件**：字节在 `assets/<hh>/<hash>.<ext>`，元信息在 `qua.db` 的
 *      `assets` 表里 —— 目录里**没有** `.json` 侧车（那是第二个 store，与正文没有事务关系）；
 *   ② 先发布字节再写行，重新导入会修复快照恢复后缺失或损坏的文件；
 *   ③ **后缀只写不读**：它是 `mime` 的投影，给 Finder／外部工具看；类型只从行里来；
 *   ④ **`reindex()` 是「外人给的字节」的唯一入口**：导入／修复／旧库迁移同一个动作 ——
 *      它会补后缀、会校验「名字与内容一致」（内容寻址的意义就在这里），
 *      也会把行里空着的尺寸从字节头补回来（只补空格，不覆盖已有值），
 *      正常启动**不**扫目录。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs, {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFolderAssetStore } from '../src/kernel/library/assets.ts'
import { openLibraryDb, type Db } from '../src/kernel/library/sqlite.ts'
import { DB_TABLES } from '../src/core/identity/library.ts'

const dirs: string[] = []
/** 一个「库目录」：`qua.db` ＋ 空的 `assets/` */
function tmpLibrary(): { db: Db; assets: string; close: () => void } {
  const d = mkdtempSync(join(tmpdir(), 'qua-assets-'))
  dirs.push(d)
  const r = openLibraryDb(join(d, 'qua.db'))
  assert.equal(r.status, 'created')
  const assets = join(d, 'assets')
  mkdirSync(assets, { recursive: true })
  const db = r.db!
  return { db, assets, close: () => db.close() }
}
process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)

/**
 * 一份最小 PNG 头（96×60）：够嗅类型、够读尺寸，不是能解码的图。
 *
 * 用它而不是随手一段文本，是因为尺寸只有字节头能给——`reindex` 那条路不解码。
 */
function pngHead(w = 96, h = 60): Uint8Array {
  const b = new Uint8Array(33)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  b.set([0, 0, 0, 13], 8) // IHDR 的载荷长
  b.set(new TextEncoder().encode('IHDR'), 12)
  const be32 = (o: number, v: number): void => {
    b[o] = (v >>> 24) & 0xff
    b[o + 1] = (v >>> 16) & 0xff
    b[o + 2] = (v >>> 8) & 0xff
    b[o + 3] = v & 0xff
  }
  be32(16, w)
  be32(20, h)
  b.set([8, 2, 0, 0, 0], 24) // 位深／颜色类型／压缩／滤波／隔行
  return b
}

test('put：内容寻址 —— 同一份字节两次入库只有一行、一个文件', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const a = await store.put(bytes('same bytes'), 'image/png')
  const b = await store.put(bytes('same bytes'), 'image/png')
  assert.equal(a.hash, b.hash, '同一份字节必须是同一个 hash')
  assert.match(a.hash, /^[0-9a-f]{64}$/, 'hash 是 SHA-256 的小写 hex')
  assert.equal(a.mime, 'image/png')
  assert.equal(a.size, 10)
  assert.equal(store.rows().length, 1, '一行')
  assert.deepEqual(readdirSync(join(lib.assets, a.hash.slice(0, 2))), [`${a.hash}.png`], '一个文件，没有侧车')
  lib.close()
})

for (const method of ['put', 'putByHash', 'putFromPath', 'putByHashFile'] as const) {
  test(`${method}：正常文件保留时间，重新导入修复缺失、截断和同长度损坏，保留首次元信息`, async (t) => {
    const lib = tmpLibrary()
    t.after(lib.close)
    const original = new Uint8Array(140_003)
    original.set(pngHead())
    original[130_000] = 1
    const mime = 'image/png'
    const first = await createFolderAssetStore(lib.db, lib.assets).put(original, mime, { w: 100, h: 90 })
    const store = createFolderAssetStore(lib.db, lib.assets)
    const { hash } = first
    const target = store.locate(hash)!.path
    const source = join(lib.assets, '..', 'source.png')
    const tmp = join(lib.assets, '..', 'download.tmp')
    writeFileSync(source, original)
    const reimport = async () => {
      switch (method) {
        case 'put': return store.put(original, mime)
        case 'putByHash': return store.putByHash(hash, original, mime)
        case 'putFromPath': return store.putFromPath(source)
        case 'putByHashFile':
          writeFileSync(tmp, original)
          return store.putByHashFile(hash, tmp, mime)
      }
    }
    utimesSync(target, 100, 100)
    const mtime = statSync(target).mtimeMs
    assert.deepEqual(await reimport(), first)
    assert.equal(statSync(target).mtimeMs, mtime)
    const altered = original.slice()
    altered[130_000] ^= 1
    for (const damage of [null, original.subarray(0, 33), altered]) {
      if (damage) writeFileSync(target, damage)
      else rmSync(target)
      assert.deepEqual(await reimport(), first)
      assert.ok(Buffer.from(store.read(hash)!).equals(original), `原件未修复，旧文件长度 ${damage?.length ?? 0}`)
      assert.deepEqual(store.rows(), [first])
      assert.equal(existsSync(tmp), false)
      assert.deepEqual(readdirSync(lib.assets), [hash.slice(0, 2)])
      assert.deepEqual(readdirSync(join(lib.assets, hash.slice(0, 2))), [`${hash}.png`])
    }
  })
}

test('原件校验失败、文件只读或校验短读时拒绝替换，旧文件和索引不动', async (t) => {
  const lib = tmpLibrary()
  t.after(lib.close)
  const store = createFolderAssetStore(lib.db, lib.assets)
  const original = bytes('original')
  const broken = bytes('damaged!')
  const meta = await store.put(original, 'text/plain')
  const dest = store.locate(meta.hash)!.path
  const tmp = join(lib.assets, '..', 'bad-download.tmp')
  writeFileSync(tmp, broken)
  assert.throws(() => store.putByHash(meta.hash, broken, meta.mime), /hash mismatch/)
  assert.throws(() => store.putByHashFile(meta.hash, tmp, meta.mime), /hash mismatch/)
  assert.equal(existsSync(tmp), false)
  assert.deepEqual(store.read(meta.hash), original)
  const read = t.mock.method(fs, 'readSync', () => 0)
  syncBuiltinESMExports()
  try {
    await assert.rejects(store.put(original, meta.mime), /short read|changed/i)
  } finally {
    read.mock.restore()
    syncBuiltinESMExports()
  }
  assert.deepEqual(store.read(meta.hash), original)
  writeFileSync(dest, broken)
  chmodSync(dest, 0o444)
  try {
    await assert.rejects(store.put(original, meta.mime))
  } finally {
    chmodSync(dest, 0o644)
  }
  assert.deepEqual(store.read(meta.hash), broken)
  assert.deepEqual(store.rows(), [meta])
})

test('重命名被占用时不破坏旧文件，路径与字节两类临时文件都清掉', async (t) => {
  const lib = tmpLibrary()
  t.after(lib.close)
  const store = createFolderAssetStore(lib.db, lib.assets)
  const original = pngHead()
  const broken = bytes('damaged')
  const meta = await store.put(original, 'image/png')
  const dest = store.locate(meta.hash)!.path
  const tmp = join(lib.assets, '..', 'download.tmp')
  writeFileSync(dest, broken)
  writeFileSync(tmp, original)
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('destination busy') })
  syncBuiltinESMExports()
  try {
    await assert.rejects(store.put(original, meta.mime), /destination busy/)
    await assert.rejects(store.putFromPath(tmp), /destination busy/)
    assert.throws(() => store.putByHashFile(meta.hash, tmp, meta.mime), /destination busy/)
  } finally {
    rename.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(existsSync(tmp), false)
  assert.deepEqual(store.read(meta.hash), broken)
  assert.deepEqual(store.rows(), [meta])
  assert.deepEqual(readdirSync(lib.assets), [meta.hash.slice(0, 2)])
  assert.deepEqual(readdirSync(join(lib.assets, meta.hash.slice(0, 2))), [`${meta.hash}.png`])
})

test('下载跨卷时先在目标卷校验副本，复制不完整保留旧文件，再试可修复', async (t) => {
  const lib = tmpLibrary()
  t.after(lib.close)
  const store = createFolderAssetStore(lib.db, lib.assets)
  const original = pngHead()
  const broken = bytes('broken')
  const meta = await store.put(original, 'image/png', { w: 96, h: 60 })
  const dest = store.locate(meta.hash)!.path
  const tmp = join(lib.assets, '..', 'download.tmp')
  writeFileSync(dest, broken)
  writeFileSync(tmp, original)
  const move = fs.renameSync
  const rename = t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (from === tmp) throw Object.assign(new Error('cross-device'), { code: 'EXDEV' })
    move(from, to)
  })
  const copy = t.mock.method(fs, 'copyFileSync', (_from: string, to: string) => writeFileSync(to, original.slice(0, 2)))
  syncBuiltinESMExports()
  try {
    assert.throws(() => store.putByHashFile(meta.hash, tmp, meta.mime), /hash mismatch/)
    assert.deepEqual(store.read(meta.hash), broken)
    assert.equal(existsSync(tmp), false)
    copy.mock.restore()
    syncBuiltinESMExports()
    writeFileSync(tmp, original)
    assert.deepEqual(store.putByHashFile(meta.hash, tmp, meta.mime), meta)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.ok(rename.mock.callCount() >= 2)
  assert.equal(existsSync(tmp), false)
  assert.deepEqual(store.read(meta.hash), original)
  assert.deepEqual(readdirSync(join(lib.assets, meta.hash.slice(0, 2))), [`${meta.hash}.png`])
})

test('put：按 hash 前两位分桶，文件名是 `<hash>.<ext>`（Finder 能预览）', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const meta = await store.put(bytes('bucket me'), 'image/webp')
  const bucket = join(lib.assets, meta.hash.slice(0, 2))
  assert.ok(existsSync(bucket), `应当落在 ${bucket}`)
  assert.deepEqual(readdirSync(bucket), [`${meta.hash}.webp`], '后缀是 mime 的投影（webp → .webp）')
  lib.close()
})

test('② 元信息在库里：重开库（新 store）之后 mime／尺寸仍然在，不靠侧车', async () => {
  const lib = tmpLibrary()
  const first = await createFolderAssetStore(lib.db, lib.assets)
  const meta = await first.put(bytes('hello'), 'image/webp', { w: 40, h: 20 })
  lib.close()

  // 同一个库再开一次：新连接、新 store —— 只有 DB 里那一行能回答「它是什么、多大」
  const reopened = openLibraryDb(join(lib.assets, '..', 'qua.db'))
  assert.equal(reopened.status, 'ok')
  const store = createFolderAssetStore(reopened.db!, lib.assets)
  const [row] = store.rows()
  assert.equal(row.hash, meta.hash)
  assert.equal(row.mime, 'image/webp')
  assert.equal(row.w, 40)
  assert.equal(row.h, 20)
  assert.deepEqual(store.locate(meta.hash), {
    path: join(lib.assets, meta.hash.slice(0, 2), `${meta.hash}.webp`),
    mime: 'image/webp',
  })
  assert.equal(store.locate('0'.repeat(64)), null, '没有这一行 ⇒ 没有地址（不是猜一个）')
  reopened.db!.close()
})

test('putFromPath：流式落库——内容/尺寸/去重都对，不留临时文件', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  // 一份带真实 PNG 头的源文件（96×60），放在库目录外模拟用户拖入的文件
  const src = join(lib.assets, '..', '拖入的图.png')
  writeFileSync(src, pngHead(96, 60))
  const meta = await store.putFromPath(src)
  assert.equal(meta.mime, 'image/png')
  assert.deepEqual([meta.w, meta.h], [96, 60])
  assert.equal(meta.size, pngHead().byteLength)
  assert.equal(store.locate(meta.hash)?.mime, 'image/png')
  // 源文件不动（复制语义，不是搬移）
  assert.ok(existsSync(src))
  // 第二次同一份字节：同一行、不重写、assets 根下不留 .putpath 临时文件
  const again = await store.putFromPath(src)
  assert.deepEqual(again, meta)
  const rootNames = readdirSync(lib.assets)
  assert.deepEqual(rootNames.filter((n) => n.includes('.putpath-')), [], `不该留下流式临时文件：${rootNames.join(',')}`)
  lib.close()
})

test('putFromPath：未知类型按后缀收成 octet-stream 之外的标签（docx），字节原样', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const src = join(lib.assets, '..', '报告.docx')
  const body = bytes('PK fake docx body 0123456789')
  writeFileSync(src, body)
  const meta = await store.putFromPath(src)
  assert.equal(meta.mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  assert.equal(meta.size, body.byteLength)
  assert.deepEqual(store.read(meta.hash), body)
  lib.close()
})

test('② 不留临时文件（写完目录里只有那份桶文件）', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const meta = await store.put(bytes('no tmp'), 'image/png')
  const names = readdirSync(join(lib.assets, meta.hash.slice(0, 2)))
  assert.deepEqual(names.filter((n) => n.includes('.tmp-')), [], `不该留下临时文件：${names.join(',')}`)
  lib.close()
})

test('putByHash：返回落库后的那一行，并带上尺寸（同步下载要靠它登记渲染层索引）', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const b = bytes('downloaded asset')
  const hash = createHash('sha256').update(b).digest('hex')

  const meta = store.putByHash(hash, b, 'application/octet-stream', { w: 320, h: 200 })
  assert.equal(meta.hash, hash)
  assert.equal(meta.mime, 'application/octet-stream')
  assert.equal(meta.size, b.byteLength)
  assert.deepEqual([meta.w, meta.h], [320, 200], '布局尺寸随行返回，首帧就能占位')
  assert.equal(store.locate(hash)?.mime, 'application/octet-stream')

  // 幂等：同一份字节第二次落不重写，返回的仍是同一行
  assert.deepEqual(store.putByHash(hash, b, 'application/octet-stream'), meta)
  // 已有尺寸不被后来的值覆盖（与 reindex 同一条「只补空格」方向）
  assert.deepEqual([store.putByHash(hash, b, 'application/octet-stream', { w: 9, h: 9 }).w], [320])

  // 旧行缺尺寸时，下一次带尺寸的落库把空格补上
  const old = await store.put(bytes('old row'), 'application/octet-stream')
  assert.equal(old.w, undefined)
  const filled = store.putByHash(old.hash, bytes('old row'), 'application/octet-stream', { w: 10, h: 20 })
  assert.deepEqual([filled.w, filled.h], [10, 20])
  lib.close()
})

test('历史后缀：行与字节都在、磁盘名是旧后缀 ⇒ locate 仍找得到，并顺手迁到当前后缀', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const b = bytes('%PDF-1.7 fake book')
  const meta = await store.put(b, 'application/pdf')
  const bucket = join(lib.assets, meta.hash.slice(0, 2))
  const canonical = join(bucket, `${meta.hash}.pdf`)
  const legacy = join(bucket, `${meta.hash}.bin`)
  // 模拟「上个版本把这个 mime 投影成 bin」：行与字节都没变，只有磁盘名旧
  renameSync(canonical, legacy)
  assert.ok(existsSync(legacy))

  const reopened = createFolderAssetStore(lib.db, lib.assets)
  const hit = reopened.locate(meta.hash)
  assert.equal(hit?.mime, 'application/pdf')
  assert.equal(hit?.path, canonical, '按当前后缀给路径')
  assert.ok(existsSync(canonical), '读路径把它迁到当前后缀（Finder 能预览）')
  assert.ok(!existsSync(legacy), '旧名不再留下')
  assert.equal(reopened.read(meta.hash)?.byteLength, b.byteLength)
  lib.close()
})

test('fillMissingDims：存量行缺的尺寸从字节头补回，且只补一次', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const meta = await store.put(pngHead(), 'image/png')
  assert.equal(meta.w, undefined, '升级前的行只有 mime／size')

  // 重开库（模拟升级后下一次启动）：行还在、尺寸还空着
  const reopened = createFolderAssetStore(lib.db, lib.assets)
  assert.equal(reopened.fillMissingDims().filled, 1)
  const [row] = reopened.rows()
  assert.deepEqual([row.w, row.h], [96, 60], '尺寸来自字节头，不需要侧车')
  assert.equal(reopened.fillMissingDims().filled, 0, '填过之后不再命中（启动只跑一趟判空）')
  lib.close()
})

test('④ reindex：行全丢了、字节还在 ⇒ 从目录重建（导入／修复同一入口）', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const meta = await store.put(bytes('orphan bytes'), 'image/png')
  // 模拟「DB 回滚到没有这一行」：行没了，文件还在
  lib.db.prepare(`delete from ${DB_TABLES.assets}`).run()

  const rebuilt = createFolderAssetStore(lib.db, lib.assets)
  assert.deepEqual(rebuilt.rows(), [], '新 store 只认行 —— 行没了就等于「库里没有这份资产」')
  assert.ok(existsSync(join(lib.assets, meta.hash.slice(0, 2), `${meta.hash}.png`)), '年龄文件仍在（只增）')

  const r = rebuilt.reindex()
  assert.equal(r.rows, 1, '从目录重建出一行')
  assert.equal(rebuilt.rows()[0].hash, meta.hash)
  assert.equal(rebuilt.locate(meta.hash)?.mime, 'application/octet-stream', '非图片字节：类型说「不知道」，不猜')
  lib.close()
})

test('④ reindex：旧版无后缀的文件就地在补后缀（那一次形状变化的唯一动作）', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const meta = await store.put(bytes('legacy'), 'image/gif')
  const bucket = join(lib.assets, meta.hash.slice(0, 2))
  renameSync(join(bucket, `${meta.hash}.gif`), join(bucket, meta.hash))
  lib.db.prepare(`delete from ${DB_TABLES.assets}`).run()

  const rebuilt = createFolderAssetStore(lib.db, lib.assets)
  const r = rebuilt.reindex()
  assert.equal(r.renamed, 1, '应把一个无后缀文件补成 `.bin`（嗅不出图片类型）')
  assert.deepEqual(readdirSync(bucket), [`${meta.hash}.bin`])
  lib.close()
})

test('④ reindex：名字与内容不符的文件不收（内容寻址的意义是可校验）', async () => {
  const lib = tmpLibrary()
  const stray = 'a'.repeat(64)
  mkdirSync(join(lib.assets, stray.slice(0, 2)), { recursive: true })
  writeFileSync(join(lib.assets, stray.slice(0, 2), `${stray}.png`), bytes('not that hash'))

  const store = createFolderAssetStore(lib.db, lib.assets)
  const r = store.reindex()
  assert.equal(r.rows, 0, '内容与名字对不上 ⇒ 不进索引（宁可它 missing，也不要「图显示成别人」）')
  assert.deepEqual(store.rows(), [])
  lib.close()
})

test('④ reindex：目录里的外人东西（非 hex 桶／杂物）不参与', async () => {
  const lib = tmpLibrary()
  mkdirSync(join(lib.assets, '未命名文件夹'), { recursive: true })
  writeFileSync(join(lib.assets, '.DS_Store'), 'junk')
  const store = createFolderAssetStore(lib.db, lib.assets)
  assert.equal(store.reindex().rows, 0)
  lib.close()
})

test('④ reindex：行里空着的尺寸从字节头补回（旧库的尺寸原本写在侧车里）', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const meta = await store.put(pngHead(), 'image/png')
  assert.equal(meta.w, undefined, '入库时没给尺寸 ⇒ 行里就是空的')

  const r = store.reindex()
  assert.equal(r.filled, 1, '补回一行的尺寸')
  const [row] = store.rows()
  assert.deepEqual([row.w, row.h], [96, 60], '尺寸来自字节头，不需要侧车')
  assert.equal(store.reindex().filled, 0, '已经填满 ⇒ 再跑一次无事可做（幂等）')
  lib.close()
})

test('④ reindex：行里已有的尺寸不被字节头覆盖（解码结果比读头更准）', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  // 40×20 是「解码后、EXIF 已校正」的尺寸：字节头里的 96×60 是原始像素，方向可能不同
  await store.put(pngHead(), 'image/png', { w: 40, h: 20 })
  assert.equal(store.reindex().filled, 0)
  const [row] = store.rows()
  assert.deepEqual([row.w, row.h], [40, 20], '补空格，不覆盖——否则一次 reindex 会把好数据改坏')
  lib.close()
})

test('deleteUnused：删一份资产的字节、行与随行 OCR，仍在用的资产不动', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const keep = await store.put(bytes('keep me'), 'image/png')
  const drop = await store.put(bytes('drop me'), 'image/png')
  lib.db.prepare(`update ${DB_TABLES.assets} set ocr_text = ?, ocr_rev = ? where hash = ?`).run('图内文字', 1, drop.hash)
  const r = store.deleteUnused([drop.hash])
  assert.deepEqual(r, { deleted: [drop.hash], failed: [] })
  assert.equal(store.locate(drop.hash), null, '行没了')
  assert.equal(store.ocrState(drop.hash), undefined, 'OCR 随行消失')
  assert.ok(!existsSync(join(lib.assets, drop.hash.slice(0, 2), `${drop.hash}.png`)), '字节文件删了')
  assert.ok(!existsSync(join(lib.assets, drop.hash.slice(0, 2))), '清空的桶目录收掉')
  assert.deepEqual(store.rows().map((m) => m.hash), [keep.hash], '仍在用的资产保留')
  assert.ok(existsSync(join(lib.assets, keep.hash.slice(0, 2), `${keep.hash}.png`)), '仍在用的字节还在')
  // 重开库确认删除也落盘了
  lib.close()
  const reopened = openLibraryDb(join(lib.assets, '..', 'qua.db'))
  assert.equal(reopened.status, 'ok')
  const store2 = createFolderAssetStore(reopened.db!, lib.assets)
  assert.deepEqual(store2.rows().map((m) => m.hash), [keep.hash])
  reopened.db!.close()
})

test('deleteUnused：幂等——重复删同一个 hash 与删除不存在的 hash 都报已删', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const meta = await store.put(bytes('idempotent'), 'image/png')
  const ghost = 'f'.repeat(64)
  assert.deepEqual(store.deleteUnused([meta.hash, ghost]), { deleted: [meta.hash, ghost], failed: [] })
  assert.deepEqual(store.deleteUnused([meta.hash, ghost]), { deleted: [meta.hash, ghost], failed: [] })
  assert.deepEqual(store.rows(), [])
  assert.equal(store.locate(meta.hash), null)
  lib.close()
})

test('deleteUnused：旧版无后缀文件也能删干净，不碰同桶的临时残件', async () => {
  const lib = tmpLibrary()
  const store = createFolderAssetStore(lib.db, lib.assets)
  const meta = await store.put(bytes('legacy delete'), 'image/png')
  const bucket = join(lib.assets, meta.hash.slice(0, 2))
  renameSync(join(bucket, `${meta.hash}.png`), join(bucket, meta.hash))
  const tmpName = `${meta.hash}.png.tmp-leftover`
  writeFileSync(join(bucket, tmpName), bytes('tmp'))
  const r = store.deleteUnused([meta.hash])
  assert.deepEqual(r, { deleted: [meta.hash], failed: [] })
  assert.ok(!existsSync(join(bucket, meta.hash)), '旧后缀/无后缀文件按 hash 前缀删掉')
  assert.ok(existsSync(join(bucket, tmpName)), '临时残件不归这里处理（不是已索引资产）')
  lib.close()
})
