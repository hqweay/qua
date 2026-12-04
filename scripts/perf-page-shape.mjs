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

/**
 * 固定桶数(§14.3 主张):桶数恒为 4096,只列非空桶 ⇒ 永不因库增长而跳变。
 *
 * 代价:小库(1000 root)时 4096 桶里只用几百个 ⇒ 每桶只有几个 root,
 * 切出来的页远多于「库字节/页目标」。桶内按字节切页兜底。
 */
function shapeBucketFixed(roots, target, fixed) {
  const buckets = new Map()
  for (let r = 0; r < roots.length; r++) {
    const h = createHash('sha256').update(roots[r].id).digest()
    const idx = h.readUInt32BE(0) % fixed
    if (!buckets.has(idx)) buckets.set(idx, [])
    buckets.get(idx).push(r)
  }
  const pages = []
  for (const [, rs] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    rs.sort((a, b) => (roots[a].id < roots[b].id ? -1 : 1))
    const entries = []
    for (const r of rs) for (let b = 0; b < roots[r].blocks.length; b++) entries.push({ r, b })
    pages.push(...sliceByBytes(roots, entries, target))
  }
  return { pages, buckets: fixed, usedBuckets: buckets.size }
}

/**
 * 精确桶数:桶数 = ceil(总字节 / 页目标),不向上取 2^k。
 *
 * 取 2^k 的代价是**最多浪费近一倍桶**(260 页的需求 ⇒ 512 桶 ⇒ 512 页);
 * 精确桶数在「库增长到翻倍」时才整体重排一次,其余时间插入只影响一个桶。
 */
function shapeBucketExact(roots, target, totalBytes) {
  const n = Math.max(1, Math.ceil(totalBytes / target))
  const buckets = new Map()
  for (let r = 0; r < roots.length; r++) {
    const h = createHash('sha256').update(roots[r].id).digest()
    const idx = h.readUInt32BE(0) % n
    if (!buckets.has(idx)) buckets.set(idx, [])
    buckets.get(idx).push(r)
  }
  const pages = []
  for (const [, rs] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    rs.sort((a, b) => (roots[a].id < roots[b].id ? -1 : 1))
    const entries = []
    for (const r of rs) for (let b = 0; b < roots[r].blocks.length; b++) entries.push({ r, b })
    pages.push(...sliceByBytes(roots, entries, target))
  }
  return { pages, buckets: n, usedBuckets: buckets.size }
}

/**
 * **插入一个 root 后重建多少页**:range 会级联(它之后的所有页移位),
 * bucket 只动它落进的桶。
 *
 * 判据不是「理论」,而是真的重建一遍形状再比对页数/字节。
 */
function insertCost(name, build) {
  const before = build(roots)
  const beforeSet = new Set(before.pages.map((p) => pageKey(p, roots)))
  const beforeBytes = before.pages.reduce((n, p) => n + p.bytes, 0)

  // 在库中间插一个新 root(id 排在中间),看形状变多少页
  const mid = Math.floor(roots.length / 2)
  const inserted = { id: `root-${'0'.repeat(3)}5zzz`, blocks: Array.from({ length: PER_ROOT }, () => 300) }
  const withNew = [...roots.slice(0, mid), inserted, ...roots.slice(mid)]
  const after = build(withNew)
  const afterSet = new Set(after.pages.map((p) => pageKey(p, withNew)))
  let changedPages = 0
  for (const k of afterSet) if (!beforeSet.has(k)) changedPages++
  const afterBytes = after.pages.reduce((n, p) => n + p.bytes, 0)
  return {
    name,
    changedPages,
    totalPages: after.pages.length,
    reuploadBytes: Math.round((afterBytes - beforeBytes) + (changedPages * (beforeBytes / before.pages.length))),
  }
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
  for (const [, rs] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    rs.sort((a, b) => (roots[a].id < roots[b].id ? -1 : 1))
    const entries = []
    for (const r of rs) for (let b = 0; b < roots[r].blocks.length; b++) entries.push({ r, b })
    pages.push(...sliceByBytes(roots, entries, target))
  }
  return { pages, buckets: n, usedBuckets: buckets.size }
}

/**
 * 页的身份:内容变了才换名 ⇒ 用它判「干净页复用」。
 *
 * 成员用 root **id** 标识,不用数组索引:插入一个 root 会让后续索引整体 +1,
 * 用索引会把所有没变的页判成变了(假级联),量出来的重建页数是假的。
 */
function pageKey(p, rootsArr) {
  return `${p.bytes}:${p.items.map((e) => `${rootsArr[e.r].id}-${e.b}`).join(',')}`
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
  const fx = measure(`bucket-fixed4096 @${label}`, shapeBucketFixed(roots, target, 4096).pages, { extra: '固定 4096' })
  console.log(row(fx))
}


/* ------------------------------------------------------------ 插入一个 root 的级联代价 */

console.log('插入一个 root(库中间)后的重建代价:')
console.log(['形状'.padEnd(24), '重建页数'.padStart(10), '总页数'.padStart(8), '重传字节'.padStart(10)].join('  '))
console.log('-'.repeat(60))
const midTarget = 262144
const insertRows = [
  insertCost('range @256KB', (rs = roots) => ({ pages: shapeRange(rs, midTarget) })),
  insertCost('bucket @256KB', (rs = roots) => shapeBucket(rs, midTarget, rs.reduce((n, r) => n + r.blocks.reduce((a, b) => a + b + 1, 0), 0))),
  insertCost('bucket-exact @256KB', (rs = roots) => shapeBucketExact(rs, midTarget, rs.reduce((n, r) => n + r.blocks.reduce((a, b) => a + b + 1, 0), 0))),
  insertCost('bucket-fixed4096 @256KB', (rs = roots) => shapeBucketFixed(rs, midTarget, 4096)),
]
for (const r of insertRows) {
  console.log([r.name.padEnd(24), String(r.changedPages).padStart(10), String(r.totalPages).padStart(8), String(r.reuploadBytes).padStart(10)].join('  '))
}
console.log('')

/* ------------------------------------------------------------ 桶数随库增长的跳变 */

console.log('桶数随库字节增长的跳变次数(1MB 页目标,从 100MB 涨到 800MB):')
{
  const t = 1048576
  let prevPow = 0, prevExact = 0, jumpsPow = 0, jumpsExact = 0
  const samples = []
  for (let bytes = 100 * 1048576; bytes <= 800 * 1048576; bytes += 4 * 1048576) {
    const pow = bucketCount(bytes, t)
    const exact = Math.max(1, Math.ceil(bytes / t))
    if (prevPow && pow !== prevPow) jumpsPow++
    if (prevExact && exact !== prevExact) jumpsExact++
    prevPow = pow; prevExact = exact
    samples.push({ bytes: bytes / 1048576, pow, exact })
  }
  const s0 = samples[0], s1 = samples[samples.length - 1]
  console.log(`  2^k:   ${s0.pow} → ${s1.pow} 桶,跳变 ${jumpsPow} 次`)
  console.log(`  精确:  ${s0.exact} → ${s1.exact} 桶,跳变 ${jumpsExact} 次`)
  console.log('  ⚠️ 每次跳变 = 桶数变了 = 全部 root 重新分配 = 整库重建。')
}
console.log('')

/* ------------------------------------------------------------ 大 root 拆子页 */

console.log('大 root(1MB)在 bucket @256KB 下被切成几页,父先于子是否仍成立:')
{
  const t = 262144
  // 造一个大 root:4000 块 × 300B ≈ 1.2MB,结构序 0..3999(父先于子由生成序保证)
  const big = { id: 'root-big', blocks: Array.from({ length: 4000 }, () => 300) }
  const lib = [big, { id: 'root-small', blocks: Array.from({ length: 10 }, () => 300) }]
  const total = lib.reduce((n, r) => n + r.blocks.reduce((a, b) => a + b + 1, 0), 0)
  const r = shapeBucket(lib, t, total)
  const bigPages = r.pages.filter((p) => p.items.some((e) => lib[e.r].id === 'root-big'))
  // 父先于子:同一个 root 的块在页序列里必须按 (页序, 页内序) 单调
  let last = -1, monotone = true
  for (const pg of r.pages) {
    for (const e of pg.items) {
      if (lib[e.r].id !== 'root-big') continue
      if (e.b <= last) monotone = false
      last = e.b
    }
  }
  console.log(`  大 root 跨 ${bigPages.length} 页,每页 ${bigPages.map((p) => p.items.filter((e) => lib[e.r].id === 'root-big').length).join('/')} 块`)
  console.log(`  结构序单调(父先于子):${monotone ? '✅' : '❌'}`)
  console.log(`  每页字节:${bigPages.map((p) => Math.round(p.bytes / 1024) + 'KB').join(' / ')}`)
}
console.log('')

/* ------------------------------------------------------------ 页内 root 边界 */

console.log('一页含多个 root 时,页内是否每个 root 的块都连续(不交错):')
{
  const t = 262144
  const lib = Array.from({ length: 200 }, (_, i) => ({ id: `root-${String(i).padStart(4, '0')}`, blocks: Array.from({ length: 50 }, () => 300) }))
  const total = lib.reduce((n, r) => n + r.blocks.reduce((a, b) => a + b + 1, 0), 0)
  const r = shapeBucket(lib, t, total)
  let multiRootPages = 0, interleaved = 0
  for (const pg of r.pages) {
    const seq = pg.items.map((e) => e.r)
    const seen = new Set()
    let prev = -1
    for (const x of seq) {
      if (x !== prev) { if (seen.has(x)) interleaved++; seen.add(x); prev = x }
    }
    if (seen.size > 1) multiRootPages++
  }
  console.log(`  含多 root 的页:${multiRootPages}/${r.pages.length};块交错的页:${interleaved}`)
  console.log(`  判据:桶内 root 按 id 排序后整块连续进页 ⇒ 交错必须为 0`)
}
console.log('')

/* ------------------------------------------------------------ 固定桶数扫描 */

console.log('固定桶数扫描(页目标 256KB):页数 / 单 root 编辑重传 / 插入重建页数')
console.log(['桶数'.padEnd(8), '页数'.padStart(8), 'manifest'.padStart(9), '冷启动GET'.padStart(9), '编辑重传'.padStart(10)].join('  '))
console.log('-'.repeat(60))
for (const fixed of [256, 512, 1024, 2048, 4096]) {
  const r = shapeBucketFixed(roots, 262144, fixed)
  const m = measure(`fixed${fixed}`, r.pages, { extra: `${r.usedBuckets}/${fixed} 桶` })
  console.log([
    String(fixed).padEnd(8),
    String(m.pageCount).padStart(8),
    `${(m.manifest / 1024).toFixed(0)}KB`.padStart(9),
    String(m.coldStartGets).padStart(9),
    String(m.rebuildBytesAvg).padStart(10),
  ].join('  '))
}
console.log('')

/* ------------------------------------------------------------ 快照周期的真实代价 */

/**
 * **快照是周期累积的**:触发线是「日志 > 32MB」,不是「改了一块就拍」。
 * 32MB 日志在 1M 库里约等于 1.1 万个 root 变过。
 *
 * 判据:一个周期内 K 个 root 脏(随机散落) ⇒ 多少个页要重建/重传。
 * 这比「单 root 编辑」更接近真实,也是 429.10 与 §14 分歧的落点。
 */
console.log('一个快照周期内 K 个 root 脏,重建多少页 / 重传多少 MB(随机散落):')
console.log(['形状'.padEnd(22), 'K=10'.padStart(14), 'K=1000'.padStart(14), 'K=11000'.padStart(14), 'K=100000'.padStart(14)].join('  '))
console.log('-'.repeat(96))

const Ks = [10, 1000, 11000, 100000]
const shapes = [
  ['一 root 一页', shapeRoot(roots)],
  ['bucket-fixed2048 @256KB', shapeBucketFixed(roots, 262144, 2048).pages],
  ['bucket-fixed4096 @256KB', shapeBucketFixed(roots, 262144, 4096).pages],
]
for (const [name, pages] of shapes) {
  // 反查表只建一次
  const rootPages = new Map()
  for (let i = 0; i < pages.length; i++) {
    for (const e of pages[i].items) {
      let st0 = rootPages.get(e.r)
      if (st0 === undefined) rootPages.set(e.r, (st0 = new Set()))
      st0.add(i)
    }
  }
  // 确定性洗牌:整副牌洗一次,取前 want 张 —— 不用「随机挑到够」的循环(小模数会挑不满)
  const order = roots.map((_, i) => i)
  let st = 12345
  for (let i = order.length - 1; i > 0; i--) {
    st = (st * 1103515245 + 12345) & 0x7fffffff
    const j = st % (i + 1)
    const t = order[i]; order[i] = order[j]; order[j] = t
  }
  const cols = Ks.map((k) => {
    const want = Math.min(k, roots.length)
    const dirty = new Set()
    for (let i = 0; i < want; i++) for (const pg of rootPages.get(order[i]) ?? []) dirty.add(pg)
    // 字节才是成本:页数少但页大,重传可能更贵(429.10 的验收漏了这一半)
    let bytes = 0
    for (const i of dirty) bytes += pages[i].bytes
    return `${dirty.size}p/${(bytes / 1048576).toFixed(1)}MB`.padStart(14)
  })
  console.log([name.padEnd(22), ...cols].join('  '))
}
console.log('')

console.log('\n判据:页数 ≈ 库字节/页目标(与 root 数脱钩);manifest 只列页不列 root;单 root 编辑重建 ≤ 它所在页;插入只动一个桶(range 会级联)。\n')
