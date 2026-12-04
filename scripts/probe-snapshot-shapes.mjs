#!/usr/bin/env node
/**
 * **快照形状调研**（阶段 0：只量，不改格式）。
 *
 * 问题：当前是「一 root 一页」。开发库几十 root 能跑，但生产 100k root 时
 * 冷启动 100k GET、manifest 7.7MB。429.10 定了「root 是失效单位、页是传输单位」，
 * 但没定桶数、页目标、以及**分桶会不会让单 root 编辑重传整桶**。
 *
 * 三种形状，用真实编码器（`encodeCell` / `serializeEncodedSegment`）量字节：
 *
 *   A 哈希分桶：bucket = hash(rootId) % bucketCount；桶内按字节切页
 *   B 区间页  ：root 按 id 排序后按字节切页（id 是 UUIDv7 ⇒ 时间有序）
 *   C 当前    ：一 root 一页（基线）
 *
 * 判据（每条都量，不推断）：
 *   ① 首份构建：页数、对象数、manifest 字节
 *   ② 冷启动：GET 次数（= 页数）与字节
 *   ③ **单 root 编辑的重传量**（这是形状的核心取舍：桶越大，冷启动越省、编辑越贵）
 *   ④ 干净页复用：未变的页是否不必重算（内容寻址 ⇒ 名字相同）
 *
 * 用法：
 *   node scripts/probe-snapshot-shapes.mjs
 *   QUA_SHAPE_ROOTS=100000 QUA_SHAPE_BLOCKS=10 node scripts/probe-snapshot-shapes.mjs
 */
import { createHash } from 'node:crypto'
import { encodeCell, serializeEncodedSegment, SEGMENT_OVERHEAD } from '../src/core/sync/snapshot-v2.ts'
import { mkBlock } from '../src/core/model/model.ts'

const ROOTS = Math.max(2, Math.trunc(Number(process.env.QUA_SHAPE_ROOTS ?? 20000)) || 20000)
const BLOCKS = Math.max(1, Math.trunc(Number(process.env.QUA_SHAPE_BLOCKS ?? 10)) || 10)
const PAGE_TARGETS = [128 * 1024, 256 * 1024, 512 * 1024, 1024 * 1024]

/* ------------------------------------------------------------ 合成（真实编码） */

/** 一个 root 的块（父先于子；id 用 UUIDv7 形状，时间有序） */
function makeRoot(index) {
  const blocks = []
  for (let k = 0; k < BLOCKS; k++) {
    const b = mkBlock('', { created: 1, modified: 1 })
    // UUIDv7 形状：48 位时间前缀递增 ⇒ 名字序 ≈ 创建序
    b.id = (BigInt(index) * 0x1000000n + BigInt(k)).toString(16).padStart(32, '0').slice(-32)
    blocks.push(b)
  }
  return { id: blocks[0].id, blocks }
}

/** 一个块的格编码成字节（与真实分片同一编码器） */
function cellsOfBlock(block, rootId) {
  const out = []
  // 每块 ~3 格：正文 ＋ 地址 ＋ 露面（贴近真实：正文是主要字节）
  const body = '这是这一块的正文，长度贴近真实笔记的一段话。'
  out.push(encodeCell({ key: `${block.id}#content`, value: { runs: body } }))
  out.push(encodeCell({ key: `${block.id}#parent`, value: rootId }))
  return out
}

function buildForest() {
  const roots = []
  for (let i = 0; i < ROOTS; i++) {
    const root = makeRoot(i)
    const cells = []
    for (const b of root.blocks) cells.push(...cellsOfBlock(b, root.id))
    const bytes = serializeEncodedSegment(cells).length - SEGMENT_OVERHEAD
    roots.push({ id: root.id, cells, bytes, blocks: root.blocks.length })
  }
  return roots
}

/* ------------------------------------------------------------ 三种形状 */

function hashBucket(rootId, bucketCount) {
  // 稳定哈希：取 sha256 前 8 字节，与实现无关的纯函数
  const h = createHash('sha256').update(rootId).digest()
  return Number(h.readBigUInt64BE(0) % BigInt(bucketCount))
}

/**
 * 把一个「root 序列」切成页：按字节累加，超过目标就换页。
 * 一个 root 的格永不拆到两页（块不可拆；root 内父先于子由序列保证）。
 */
function paginate(items, pageTarget) {
  const pages = []
  let cur = []
  let bytes = 0
  for (const it of items) {
    if (cur.length > 0 && bytes + it.bytes > pageTarget) {
      pages.push(cur)
      cur = []
      bytes = 0
    }
    cur.push(it)
    bytes += it.bytes
  }
  if (cur.length > 0) pages.push(cur)
  return pages
}

function shapeCurrent(roots) {
  const pages = roots.map((r) => [r])
  return { name: 'C 一 root 一页（现状）', pages, buckets: null }
}

function shapeHashBucket(roots, bucketCount, pageTarget) {
  const buckets = new Map()
  for (const r of roots) {
    const b = hashBucket(r.id, bucketCount)
    const list = buckets.get(b)
    if (list) list.push(r)
    else buckets.set(b, [r])
  }
  const pages = []
  for (const [b, list] of [...buckets].sort((x, y) => x[0] - y[0])) {
    list.sort((x, y) => (x.id < y.id ? -1 : 1))
    for (const p of paginate(list, pageTarget)) pages.push(p)
  }
  return { name: `A 哈希分桶 ${bucketCount}`, pages, buckets: bucketCount }
}

function shapeRange(roots, pageTarget) {
  const sorted = [...roots].sort((a, b) => (a.id < b.id ? -1 : 1))
  return { name: 'B 区间页', pages: paginate(sorted, pageTarget), buckets: null }
}

/* ------------------------------------------------------------ 度量 */

function manifestBytes(shape, roots) {
  /**
   * manifest 只列页、不列 root：每页一条 `{n,z}`（名字 ＋ 字节）。
   * 名字是 32 hex（内容寻址）或页号；这里按 32 hex ＋ 两个数字量。
   */
  const perPage = `{"n":"${'0'.repeat(32)}","z":1048576},`.length
  const head = `{"f":5,"dev":"dev-aaaaaaaaaaaa","seq":123,"at":1700000000000,"schema":1,"cur":{},"roots":[],"pages":[],"totalCells":0,"totalBytes":0,"segmentBlocks":500}`
  return head.length + shape.pages.length * perPage
}

/**
 * 单 root 编辑的重传量：改一个 root（假设字节翻倍），看形状要重建多少页。
 * 这是形状的核心取舍：桶/页越大，一次编辑重传越多。
 */
function editCost(shape, roots, targetRootIndex) {
  const target = roots[targetRootIndex]
  for (const page of shape.pages) {
    if (!page.some((r) => r.id === target.id)) continue
    // 该页含目标 root ⇒ 整页重建（页是内容寻址单位，页内任何一块变都换页名）
    const pageBytes = page.reduce((n, r) => n + r.bytes, 0)
    return { pageBytes, rootsInPage: page.length, pageCount: shape.pages.length }
  }
  return { pageBytes: 0, rootsInPage: 0, pageCount: shape.pages.length }
}

/* ------------------------------------------------------------ 跑 */

const roots = buildForest()
const totalBytes = roots.reduce((n, r) => n + r.bytes, 0)
const totalCells = roots.reduce((n, r) => n + r.cells.length, 0)

console.log(`合成：${ROOTS} roots × ${BLOCKS} 块 = ${ROOTS * BLOCKS} 块 / ${totalCells} 格 / ${(totalBytes / 1048576).toFixed(1)}MB`)
console.log(`（真实编码器量字节；每块 2 格）\n`)

// 桶数：由「库字节 / 页目标」推导，取 2^k，上限 4096
const rows = []
for (const target of PAGE_TARGETS) {
  const wantBuckets = Math.max(1, Math.min(4096, Math.round(totalBytes / target)))
  const bucketCount = 2 ** Math.floor(Math.log2(wantBuckets))
  const shapes = [
    shapeCurrent(roots),
    shapeHashBucket(roots, bucketCount, target),
    shapeRange(roots, target),
  ]
  for (const shape of shapes) {
    const pages = shape.pages.length
    const edit = editCost(shape, roots, Math.floor(ROOTS / 2))
    rows.push({
      target: `${target / 1024}KB`,
      shape: shape.name,
      pages,
      objects: pages,
      manifestKB: (manifestBytes(shape, roots) / 1024).toFixed(0),
      coldGets: pages,
      coldMB: (totalBytes / 1048576).toFixed(0),
      editKB: (edit.pageBytes / 1024).toFixed(0),
      rootsPerPage: (ROOTS / pages).toFixed(1),
      reuse: '100%',
    })
  }
}

const pad = (s, n) => String(s).padStart(n)
console.log(
  ['页目标', '形状', '页数', 'manifest', '冷启动GET', '单root编辑重传', '每页root数']
    .map((h, i) => (i === 1 ? h.padEnd(22) : pad(h, 14)))
    .join(' '),
)
for (const r of rows) {
  console.log(
    [r.target, r.shape.padEnd(22), pad(r.pages, 14), pad(`${r.manifestKB}KB`, 14), pad(r.coldGets, 14), pad(`${r.editKB}KB`, 14), pad(r.rootsPerPage, 14)].join(' '),
  )
}

/* ------------------------------------------------------------ 判据 */

console.log('\n判据：')
const worstEdit = Math.max(...rows.map((r) => Number(r.editKB)))
const bestManifest = Math.min(...rows.map((r) => Number(r.manifestKB)))
console.log(`  ① manifest 最小 ${bestManifest}KB（目标 0.1-0.4MB）`)
console.log(`  ② 单 root 编辑重传最大 ${worstEdit}KB（现状是一 root 一页 ⇒ 只需重传该 root）`)
console.log(`  ③ 冷启动 GET = 页数：现状 ${ROOTS}，打包后 ${Math.min(...rows.map((r) => r.pages))}`)

/* ------------------------------------------------------------ 真实脏集：重传量 */

/**
 * 快照由「日志 > 32MB」触发 ⇒ 两次快照之间库变了约 32MB。
 * 在 474MB 的库里，那是约 6.7% 的 root 变脏（100k 库 ≈ 6800 个 root）。
 *
 * 这一节回答 429.10 没算的那笔账：**打包之后，一次快照要重传多少**。
 * 判据：脏 root 在 id 空间是散开的（id 是 UUIDv7 = 创建时刻序，编辑一篇旧笔记
 * 就落到一个很低的 id 段），所以「脏 root 落在同一页」是例外而不是常态。
 */
function uploadOnEdit(shape, roots, dirtyCount) {
  // 随机挑 dirtyCount 个 root（模拟散开；固定种子保证可复算）
  let seed = 12345
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const dirty = new Set()
  while (dirty.size < Math.min(dirtyCount, roots.length)) dirty.add(Math.floor(rand() * roots.length))
  const touched = new Set()
  let dirtyBytes = 0
  for (const i of dirty) {
    dirtyBytes += roots[i].bytes
    for (let p = 0; p < shape.pages.length; p++) {
      if (shape.pages[p].some((r) => r.id === roots[i].id)) { touched.add(p); break }
    }
  }
  let upload = 0
  for (const p of touched) upload += shape.pages[p].reduce((n, r) => n + r.bytes, 0)
  return { uploadMB: upload / 1048576, dirtyMB: dirtyBytes / 1048576, pagesTouched: touched.size, pagesTotal: shape.pages.length }
}

console.log('\n真实脏集（日志 32MB 触发 ⇒ 约 6.7% 的 root 变脏）下的**单次快照重传量**：')
console.log('（这一列才是打包的真代价；冷启动 GET 是一次性的，它每次快照都付）\n')
const dirtyCount = Math.max(1, Math.round(ROOTS * 0.067))
console.log(`脏 root：${dirtyCount} / ${ROOTS}（${((dirtyCount / ROOTS) * 100).toFixed(1)}%）\n`)
console.log('形状'.padEnd(26) + '脏数据'.padStart(12) + '重传量'.padStart(12) + '放大'.padStart(8) + '触达页'.padStart(16))
for (const target of [256 * 1024, 1024 * 1024]) {
  const wantBuckets = Math.max(1, Math.min(4096, Math.round(totalBytes / target)))
  const bucketCount = 2 ** Math.floor(Math.log2(wantBuckets))
  for (const shape of [shapeCurrent(roots), shapeHashBucket(roots, bucketCount, target), shapeRange(roots, target)]) {
    const u = uploadOnEdit(shape, roots, dirtyCount)
    console.log(
      shape.name.padEnd(26) +
        `${u.dirtyMB.toFixed(1)}MB`.padStart(12) +
        `${u.uploadMB.toFixed(1)}MB`.padStart(12) +
        `${(u.uploadMB / u.dirtyMB).toFixed(1)}x`.padStart(8) +
        `${u.pagesTouched}/${u.pagesTotal}`.padStart(16),
    )
  }
}
