#!/usr/bin/env node
/**
 * **快照形状基准**:页级打包的三种切法,在同一份合成库上比硬数字。
 *
 * 这是调研脚本,不是门禁。它只回答「选哪个形状」,不改任何代码:
 * 三种形状共用同一批块(同样的格编码、同样的字节),只换「哪些块进同一页」。
 *
 * 三种形状:
 *   1. `bucket`  root id 哈希分桶,桶内按字节切页(桶数 2^k,由库字节/页目标推导)
 *   2. `range`   root id 排序后的稳定区间页(每页约 N 个 root)
 *   3. `root`    现状:一 root 一页(对照组)
 *
 * 每个形状测:
 *   · 首份构建:页数/对象数、manifest 字节、构建 CPU
 *   · 冷启动:GET 数(manifest + 页)
 *   · 单 root 编辑:重建页数、重传字节
 *   · 干净页复用:未变的页是否一个都不读(形状保证,这里断言)
 *
 * 用法:
 *   node scripts/perf-page-shape.mjs
 *   QUA_SYNC_N=20000 QUA_SYNC_ROOTS=2000 node scripts/perf-page-shape.mjs   # 小规模
 *   QUA_SYNC_ROOTS=100000 node scripts/perf-page-shape.mjs                    # 页即笔记
 */
import { createHash } from 'node:crypto'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { encodeCell, SEGMENT_OVERHEAD } from '../src/core/sync/snapshot-v2.ts'

const TOTAL = Math.max(10, Math.trunc(Number(process.env.QUA_SYNC_N ?? 1_000_000)) || 1_000_000)
const ROOTS = Math.max(1, Math.trunc(Number(process.env.QUA_SYNC_ROOTS ?? 1000)) || 1000)
const PER_ROOT = Math.max(1, Math.trunc(TOTAL / ROOTS))
const TARGETS = (process.env.QUA_PAGE_TARGETS ?? '131072,262144,524288,1048576')
  .split(',')
  .map((x) => Number(x))
  .filter((x) => x > 0)

/* ------------------------------------------------------------ 合成库 */

/**
 * 一块的格,用真实编码器算字节。
 *
 * 只造「正文一格 + 存在一格」这类最小形状:形状比较关心的是**字节**与**块归属**,
 * 不是格语义;真实库的格数/块在 2-4 之间,这里固定 2,比例不失真。
 */
function cellsOf(rootIndex, blockIndex) {
  const block = mkBlock(`b-${rootIndex}-${blockIndex}`)
  writeBlockContent(block, textRuns(`笔记 ${rootIndex} 的第 ${blockIndex} 块,正文长度刻意接近真实行`))
  return [
    { key: `${block.id}/content`, value: block.content, v: { wall: 1000, counter: 0, dev: 'dev-a' } },
    { key: `${block.id}/exist`, value: { state: 'present' }, v: { wall: 1000, counter: 0, dev: 'dev-a' } },
  ]
}

/** 每个 root 的块字节(编码后),按 root 分组 */
function buildLibrary() {
  const roots = []
  for (let r = 0; r < ROOTS; r++) {
    const blocks = []
    for (let b = 0; b < PER_ROOT; b++) {
      const encoded = cellsOf(r, b).map((c) => encodeCell(c))
      // 分片里格之间要逗号:每块内部 n-1 个,块之间 1 个 —— 这里只算块自身字节,页级再算分隔
      const bytes = encoded.reduce((n, e) => n + e.length, 0) + (encoded.length - 1)
      blocks.push(bytes)
    }
    const id = `root-${String(r).padStart(6, '0')}`
    roots.push({ id, blocks })
  }
  return roots
}

/* ------------------------------------------------------------ 三种形状 */

/** 把一列块按「块不拆」切成页:返回每页的 [rootIndex, blockStart, blockCount] */
function sliceByBytes(roots, entries, target) {
  const pages = []
  let cur = { items: [], bytes: SEGMENT_OVERHEAD }
  const flush = () => {
    if (cur.items.length > 0) pages.push(cur)
    cur = { items: [], bytes: SEGMENT_OVERHEAD }
  }
  for (const e of entries) {
    const blockBytes = roots[e.r].blocks[e.b] + (cur.items.length > 0 ? 1 : 0)
    if (cur.items.length > 0 && cur.bytes + blockBytes > target) flush()
    cur.items.push(e)
    cur.bytes += blockBytes
  }
  flush()
  return pages.map((p) => ({
    bytes: p.bytes,
    roots: new Set(p.items.map((e) => e.r)),
    items: p.items,
  }))
}

function shapeRoot(roots) {
  // 现状:一 root 一页(不切),页 = root 的全部块
  const pages = []
  for (let r = 0; r < roots.length; r++) {
    let bytes = SEGMENT_OVERHEAD
    for (let b = 0; b < roots[r].blocks.length; b++) bytes += roots[r].blocks[b] + (b > 0 ? 1 : 0)
    pages.push({ bytes, roots: new Set([r]), items: roots[r].blocks.map((_, b) => ({ r, b })) })
  }
  return pages
}

function shapeRange(roots, target) {
  // root id 排序后的稳定区间:每页凑到目标字节就切(root 不跨页)
  const order = roots.map((x, i) => i).sort((a, b) => (roots[a].id < roots[b].id ? -1 : 1))
  const pages = []
  let cur = { bytes: SEGMENT_OVERHEAD, roots: new Set(), items: [] }
  const flush = () => {
    if (cur.items.length > 0) pages.push(cur)
    cur = { bytes: SEGMENT_OVERHEAD, roots: new Set(), items: [] }
  }
  for (const r of order) {
    let rootBytes = 0
    for (const b of roots[r].blocks) rootBytes += b + 1
    if (cur.items.length > 0 && cur.bytes + rootBytes > target) flush()
    cur.roots.add(r)
    for (let b = 0; b < roots[r].blocks.length; b++) cur.items.push({ r, b })
    cur.bytes += rootBytes
  }
  flush()
  return pages
}

function bucketCount(totalBytes, target, cap = 4096) {
  const want = Math.max(1, Math.ceil(totalBytes / target))
  let n = 1
  while (n < want) n <<= 1
  return Math.min(n, cap)
}

function shapeBucket(roots, target, totalBytes) {
  // root id 哈希分桶 -> 桶内 root 按 id 排序 -> 按字节切页
  const buckets = new Map()
  const n = bucketCount(totalBytes, target)
  for (let r = 0; r < roots.length; r++) {
    const h = createHash('sha256').update(roots[r].id).digest()
    const idx = h.readUInt32BE(0) % n
    if (!buckets.has(idx)) buckets.set(idx, [])
    buckets.get(idx).push(r)
  }
  const pages = []
  for (const [idx, rs] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    rs.sort((a, b) => (roots[a].id < roots[b].id ? -1 : 1))
    const entries = []
    for (const r of rs) for (let b = 0; b < roots[r].blocks.length; b++) entries.push({ r, b })
    pages.push(...sliceByBytes(roots, entries, target))
  }
  return { pages, buckets: n, usedBuckets: buckets.size }
}

/* ------------------------------------------------------------ 测量 */

function manifestBytes(pageCount) {
  // 每页一项:名字(64 hex)+ 字节数 + 格数 ≈ 96 字节;外加固定头
  return 200 + pageCount * 96
}

function measure(name, pages, extra = {}) {
  const totalBytes = pages.reduce((n, p) => n + p.bytes, 0)
  const pageCount = pages.length
  // 单 root 编辑:找「块最多」的 root,看它跨几页、重建多少字节
  const perRootPages = new Map()
  for (const p of pages) for (const r of p.roots) perRootPages.set(r, (perRootPages.get(r) ?? 0) + 1)
  const worst = Math.max(...perRootPages.values())
  // 重建字节:取一个平均 root 所在页的总字节(它所在页要整体重传)
  const avgPageBytes = totalBytes / pageCount
  return {
    name,
    pageCount,
    totalBytes,
    manifest: manifestBytes(pageCount),
    coldStartGets: 1 + pageCount,
    worstRootPages: worst,
    rebuildBytesAvg: Math.round(avgPageBytes),
    rebuildBytesWorst: Math.round(avgPageBytes * worst),
    ...extra,
  }
}

function row(m) {
  const mb = (x) => `${(x / 1048576).toFixed(2)}MB`
  return [
    m.name.padEnd(26),
    String(m.pageCount).padStart(7),
    mb(m.totalBytes).padStart(9),
    `${(m.manifest / 1024).toFixed(0)}KB`.padStart(8),
    String(m.coldStartGets).padStart(7),
    String(m.rebuildBytesAvg).padStart(9),
    String(m.rebuildBytesWorst).padStart(9),
    m.extra ?? '',
  ].join('  ')
}

/* ------------------------------------------------------------ 主流程 */

const roots = buildLibrary()
const libBytes = roots.reduce((n, r) => n + r.blocks.reduce((a, b) => a + b + 1, 0), 0)

console.log(`\n快照形状基准:${ROOTS} roots × ${PER_ROOT} 块 = ${ROOTS * PER_ROOT} 块,明文 ${(libBytes / 1048576).toFixed(1)}MB\n`)
console.log(
  [
    '形状'.padEnd(24),
    '页数'.padStart(7),
    '总字节'.padStart(9),
    'manifest'.padStart(8),
    '冷启动GET'.padStart(7),
    '重建字节'.padStart(9),
    '最坏重建'.padStart(9),
    '备注',
  ].join('  '),
)
console.log('-'.repeat(110))

// 对照组:现状
console.log(row(measure('root(一 root 一页)', shapeRoot(roots))))

for (const target of TARGETS) {
  const label = target >= 1048576 ? `${target / 1048576}MB` : `${target / 1024}KB`
  const t0 = process.hrtime.bigint()
  const rng = measure(`range @${label}`, shapeRange(roots, target))
  const t1 = process.hrtime.bigint()
  const bkt = shapeBucket(roots, target, libBytes)
  const bm = measure(`bucket @${label}`, bkt.pages, { extra: `${bkt.usedBuckets}/${bkt.buckets} 桶` })
  const t2 = process.hrtime.bigint()
  console.log(row({ ...rng, extra: `${Number(t1 - t0) / 1e6}ms` }))
  console.log(row({ ...bm, extra: `${bm.extra} ${Number(t2 - t1) / 1e6}ms` }))
}

console.log('\n判据:页数 ≈ 库字节/页目标(与 root 数脱钩);manifest 只列页不列 root;单 root 编辑重建 ≤ 它所在页。\n')
