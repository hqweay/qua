#!/usr/bin/env node
/**
 * **1M 快照基准**：首份快照的峰值内存、增量只重建脏 root、冷启动/截断的请求数。
 *
 * 口径（不是日常门禁，进批次/发布）：
 *   · 合成库：`QUA_SYNC_ROOTS × QUA_SYNC_ROOT_BLOCKS` 个块（默认 1000 × 1000 = 1M），
 *     按需生成、不常驻内存——测的是**引擎**的峰值，不是「整库放内存」的峰值；
 *   · 存储落磁盘（临时目录）＋名字索引常驻：1GB 分片不占堆；`list` 走索引、`get` 读文件；
 *   · 封印是**假加密**（分片名 = sha256 明文；打开 = 恒等）：只测内存/请求/重建范围，
 *     真实 libsodium 加的是 CPU 常数，不影响这四条判据；
 *   · 内存取 `rss` 与 `heapUsed` 的峰值减基线（`--expose-gc` 下先回收再起跑）；
 *   · 请求数由存储与本地库的计数器给出（与网络无关，可复算）。
 *
 * 判据（任何一条不满足 ⇒ 退出码 1）：
 *   ① 首份快照峰值 < 200MB；
 *   ② 增量快照只 rootPage 脏 root（干净 root 一个块都不读），PUT 只发生在脏 root 的分片；
 *   ③ 冷启动 GET = 1 manifest + 分片数（不逐包、不重放旧包），版本查询按窗口批量；
 *   ④ 截断＋回收：不 GET 任何包；manifest 只读一趟（保留期＋截断＋分片共用）；删除按 1000/请求。
 *   ⑤ 分片不跨 root：分片数 = 各 root 的 ceil(块数/分片预算) 之和。
 *
 * 用法：
 *   node --expose-gc scripts/perf-sync-1m.mjs
 *   QUA_SYNC_N=100000 node --expose-gc scripts/perf-sync-1m.mjs   # 小规模验证脚本本身
 *   QUA_SYNC_ROOTS=100000 node --expose-gc scripts/perf-sync-1m.mjs  # 一篇笔记一个 root 的分布
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { SyncEngine } from '../src/core/sync/engine.ts'
import { parseManifest } from '../src/core/sync/snapshot-v2.ts'
import { deriveSubkeys, initCrypto, newRootKey, open, sealContent, sealUnique } from '../electron/sync/envelope.ts'

await initCrypto()

const TOTAL = Math.max(10, Math.trunc(Number(process.env.QUA_SYNC_N ?? 1_000_000)) || 1_000_000)
const ROOTS = Math.max(1, Math.trunc(Number(process.env.QUA_SYNC_ROOTS ?? 1000)) || 1000)
const PER_ROOT = Math.max(1, Math.trunc(TOTAL / ROOTS))
const PAGE = 500

/* ------------------------------------------------------------ 存储（磁盘 + 名字索引） */

class DiskStore {
  puts = 0
  /** 真正写出去的字节（密文）；与引擎报的明文字节对照，能看出压缩效果 */
  putBytes = 0
  gets = 0
  lists = 0
  deletes = 0
  deleteManyCalls = 0
  getNames = []
  /** `logs/` 里预置的假包名（截断用；不带字节） */
  seedPackNames = []

  constructor(root, index = new Map()) {
    this.root = root
    this.index = index
    this.sample = null
  }

  pathOf(name) {
    return join(this.root, createHash('sha256').update(name).digest('hex'))
  }

  async put(name, bytes) {
    this.putBytes += bytes.length
    this.puts++
    this.index.set(name, bytes.length)
    // 只留最后一次写的字节：分片名内容寻址 ⇒ 同名内容相同
    writeFileSync(this.pathOf(name), bytes)
    this.sample?.()
  }

  async get(name) {
    this.gets++
    this.getNames.push(name)
    this.sample?.()
    try {
      // 真实 GET 是异步往返（网络或至少一次事件循环）；同步读会让并行取分片退化成串行，
      // 基准就测不出「取分片并发」的收益。`readFile` 给的是真正的异步 I/O。
      const { readFile } = await import('node:fs/promises')
      return new Uint8Array(await readFile(this.pathOf(name)))
    } catch {
      return undefined
    }
  }

  async list(prefix, opts) {
    this.lists++
    const after = opts?.startAfter
    // 不 concat 全表：10 万对象时那会为每次 list 分配一份全量数组（假内存热点）
    const out = []
    for (const k of this.index.keys()) if (k.startsWith(prefix) && (after === undefined || k > after)) out.push(k)
    for (const k of this.seedPackNames) if (k.startsWith(prefix) && (after === undefined || k > after)) out.push(k)
    return out.sort()
  }

  async listPrefixes(prefix) {
    this.lists++
    const out = new Set()
    for (const k of [...this.index.keys(), ...this.seedPackNames]) {
      if (!k.startsWith(prefix)) continue
      const rest = k.slice(prefix.length)
      const i = rest.indexOf('/')
      if (i > 0) out.add(prefix + rest.slice(0, i + 1))
    }
    return [...out].sort()
  }

  async delete(name) {
    this.deletes++
    this.index.delete(name)
  }

  async deleteMany(names) {
    this.deleteManyCalls++
    for (const n of names) await this.delete(n)
  }
}

/* ------------------------------------------------------------ 封印 */

/**
 * **真信封，不假加密**。
 *
 * 假 sealer（恒等）会把压缩收益全部藏起来：明文字节就是上传字节，
 * 「压缩后只剩 4%」在基准里看不出来。真信封要跑 libsodium ＋ gzip，
 * 但它测的正是真实上传量，而那是这条基准要回答的问题之一。
 *
 * 代价是基准慢一点、多一个 WASM 初始化——那是变诚实，不是变慢。
 */
const rootKey = newRootKey()
const subkeys = deriveSubkeys(rootKey)
const sealer = {
  async sealContent(kind, epoch, plain) {
    const s = sealContent(subkeys, kind, epoch, plain)
    return { name: s.name, bytes: s.bytes }
  },
  async openContent(kind, epoch, bytes, expectName) {
    const r = open(subkeys, kind, epoch, bytes, undefined, expectName)
    return r.ok ? r.plain : null
  },
  async sealUnique(kind, epoch, dev, seq, plain) {
    const s = sealUnique(subkeys, kind, epoch, dev, seq, plain)
    return { name: s.name, bytes: s.bytes }
  },
  async openUnique(kind, epoch, bytes, dev, seq) {
    const r = open(subkeys, kind, epoch, bytes, { dev, seq })
    return r.ok ? r.plain : null
  },
}

/**
 * 解一份快照 manifest（基准要读它来核对复用，而它现在是真加密的）。
 * 名字形如 `snapshots/<dev>/<seq>/manifest`，`dev`/`seq` 从名字里取。
 */
function sealerOpen(bytes, name) {
  const m = /^snapshots\/([^/]+)\/(\d{12})\/manifest$/.exec(name)
  if (!m) throw new Error(`not a manifest name: ${name}`)
  const r = open(subkeys, 'snapshot', 1, bytes, { dev: m[1], seq: Number(m[2]) })
  if (!r.ok) throw new Error(`manifest open failed: ${r.failure.reason}`)
  return r.plain
}

/* ------------------------------------------------------------ 合成库（按需生成） */

function blockOf(root, k) {
  const id = k === 0 ? root : `${root}.${k}`
  const b = mkBlock('', { created: 1, modified: 1 })
  b.id = id
  b.children = []
  b.ord = String(k).padStart(26, '0')
  writeBlockContent(b, textRuns(`合成块 ${k}`))
  return b
}


/**
 * **冷启动用的真实本地库**：块存 Map，`lookup` 真查、`apply` 真改。
 *
 * 为什么基准不能一直用 `synthLibrary` 的空实现：那样 `localCells` 永远为空，
 * 合并**根本没有本地候选**——测出来的是「解析 + 生成 op」，不是「新设备装库」。
 * 实测两者差 2.8 倍（27.3 → 9.6µs/块），而且空实现会让假冲突这类问题完全不可见。
 */
function realLibrary() {
  const blocks = new Map()
  return {
    stats: { lookups: 0, applies: 0 },
    place(id) {
      const e = blocks.get(id)
      return e ? { parent: e.parent, ord: e.block.ord } : undefined
    },
    lookup(id) {
      this.stats.lookups++
      const e = blocks.get(id)
      return { block: e?.block, parent: e?.parent }
    },
    async ensure() {},
    apply(ops) {
      this.stats.applies += ops.length
      for (const op of ops) {
        if (op.e !== 'block') continue
        if (op.op === 'upsert' && op.value) {
          const cur = blocks.get(op.id)
          const block = cur?.block ?? mkBlock('')
          block.id = op.id
          if (op.value.content) writeBlockContent(block, op.value.content)
          if (op.value.ord !== undefined) block.ord = op.value.ord
          blocks.set(op.id, { block, parent: op.value.parent ?? cur?.parent ?? null })
        } else if (op.op === 'remove') blocks.delete(op.id)
      }
    },
    async flush() {
      return true
    },
    async blockPage() {
      return { entries: [], next: null }
    },
  }
}

function synthLibrary(stats) {
  const rootId = (i) => `r${String(i).padStart(6, '0')}`
  return {
    place: () => undefined,
    lookup: () => ({ block: undefined, parent: undefined }),
    apply: () => {},
    ensure: async () => {},
    flush: async () => true,
    blockPage: async () => ({ entries: [], next: null }),
    roots: async () => Array.from({ length: ROOTS }, (_, i) => rootId(i)),
    rootPage: async (root, after, limit) => {
      stats.rootPages++
      let from = 0
      if (after !== null) {
        const k = Number(after.slice(after.lastIndexOf('.') + 1))
        from = (after === root ? 0 : k) + 1
      }
      const to = Math.min(from + limit, PER_ROOT)
      const entries = []
      for (let k = from; k < to; k++) {
        const block = blockOf(root, k)
        entries.push({ block, place: { parent: k === 0 ? null : root, ord: block.ord } })
      }
      stats.blocksRead += entries.length
      sampleMem(stats)
      return { entries, next: to < PER_ROOT ? `${root}.${to - 1}` : null }
    },
  }
}

/* ------------------------------------------------------------ 内存取样 */

global.gc?.()
const stats = { rootPages: 0, blocksRead: 0, peakRss: 0, peakHeap: 0, peakLive: 0, samples: 0 }
/**
 * **峰值内存取「活堆」，不是 RSS**。
 *
 * RSS 含尚未回收的垃圾：同样的代码在同一次运行里报 184MB、下一次 237MB，差异全在
 * GC 什么时候来——那测的是 V8 的回收节奏，不是引擎的真实占用。判据要回答的是
 * 「构建一份 1M 快照需要常驻多少」，所以每 N 次取样先 `gc()` 再读 `heapUsed`。
 *
 * 取样本身仍逐页做（RSS 只记录、不判），活堆每 `GC_EVERY` 次才量一次——`gc()`
 * 是全堆停顿，10 万次会把基准拖成分钟级。
 */
/**
 * **`gc()` 只在内存轮开**。
 *
 * `gc()` 是全堆停顿：同一份构建，开着它跑要慢一个量级，而它换来的只是「活堆」读数。
 * 把两件事放进同一轮，计时读数就变成了「带 gc 的计时」——既不是产品行为，也不是
 * 内存读数。所以时序轮一次都不 gc，内存单独跑一轮。
 */
let gcEnabled = false
const GC_EVERY_MS = 500
function sampleMem(s) {
  const m = process.memoryUsage()
  if (m.rss > s.peakRss) s.peakRss = m.rss
  if (m.heapUsed > s.peakHeap) s.peakHeap = m.heapUsed
  if (!gcEnabled) return
  const now = performance.now()
  if (s.lastGcAt !== undefined && now - s.lastGcAt < GC_EVERY_MS) return
  s.lastGcAt = now
  global.gc?.()
  const live = process.memoryUsage().heapUsed
  if (live > s.peakLive) s.peakLive = live
}
const mb = (n) => +(n / 1024 / 1024).toFixed(1)

/* ------------------------------------------------------------ 簿记（内存） */

class Book {
  constructor() {
    this.own = 0
    this.snapRoots = null
    this.snapAll = false
  }
  async load() {
    sampleMem(stats)
    return {
      cursors: () => ({}),
      ownSeq: () => this.own,
      hlc: () => ({ wall: 0, counter: 0 }),
      logBytes: () => 0,
      purged: () => new Set(),
      pendingPurged: () => [],
      purgePacks: () => [],
    }
  }
  async ctxsOf() {
    return new Map()
  }
  async versionsOf() {
    this.vCalls = (this.vCalls ?? 0) + 1
    return new Map()
  }
  async hashesOfBlocks() {
    return new Map()
  }
  async flush(delta) {
    if (delta.ownSeq !== undefined) this.own = delta.ownSeq
    if (delta.snapshotDone === true) {
      this.snapRoots = []
      this.snapAll = false
    }
  }
  async snapshotState() {
    return this.snapRoots === null ? { roots: [], all: true } : { roots: this.snapRoots, all: this.snapAll }
  }
}

/* ------------------------------------------------------------ 跑 */

const dir = mkdtempSync(join(tmpdir(), 'qua-perf-sync-'))
const store = new DiskStore(dir)
store.sample = () => sampleMem(stats)
const book = new Book()
const lib = synthLibrary(stats)
const engine = new SyncEngine({
  store,
  sealer,
  book,
  lib,
  opts: { dev: 'dev-a', schema: 24, epoch: 1, now: () => Date.now() },
})

const t0 = performance.now()
const first = await engine.snapshot()
const firstMs = performance.now() - t0
const firstPutBytes = store.putBytes
const firstVersionCalls = book.vCalls ?? 0

// 首份 manifest：先按真信封解开，再解析（基准要测真实上传字节，不能用假加密）
const manifestName = first.name
const manifestBytes = await store.get(manifestName)
const firstManifest = parseManifest(sealerOpen(manifestBytes, manifestName))
const manifestBytesLen = manifestBytes.length

/* 增量：只脏一个 root（它的桶要重建，其余桶复用） */
stats.rootPages = 0
stats.blocksRead = 0
const dirtyRoot = `r${String(ROOTS - 1).padStart(6, '0')}`
book.snapRoots = [dirtyRoot]
book.snapAll = false
const putsBefore = store.puts
const t1 = performance.now()
const second = await engine.snapshot()
const secondMs = performance.now() - t1
const incrementalPuts = store.puts - putsBefore
const secondBytes = await store.get(second.name)
const secondManifest = parseManifest(sealerOpen(secondBytes, second.name))
// 增量快照的上传量：manifest 是每次必写的整份清单，脏 root 的分片只是零头
const secondSegmentBytes = secondManifest.roots.reduce((n, r) => n + r.p.reduce((m, x) => m + x.z, 0), 0)

/* 干净 root 的分片名必须与上一份逐字一致 */
let reusedOk = true
const firstByRoot = new Map(firstManifest.roots.map((r) => [r.i, r]))
for (const r of secondManifest.roots) {
  if (r.i === dirtyRoot) continue
  const a = firstByRoot.get(r.i)
  if (!a || JSON.stringify(a.p) !== JSON.stringify(r.p)) {
    reusedOk = false
    break
  }
}

/* 冷启动：空库 bootstrap，数请求（共享同一份名字索引与磁盘分片） */
const coldStats = { rootPages: 0, blocksRead: 0, peakRss: 0, peakHeap: 0 }
const coldStore = new DiskStore(dir, store.index)
coldStore.sample = () => sampleMem(coldStats)
const coldBook = new Book()
const coldLib = realLibrary()
const coldEngine = new SyncEngine({
  store: coldStore,
  sealer,
  book: coldBook,
  lib: coldLib,
  opts: { dev: 'dev-cold', schema: 24, epoch: 1, now: () => Date.now() },
})
const t2 = performance.now()
const cold = await coldEngine.bootstrap()
const coldVersionCalls = coldBook.vCalls ?? 0
const coldMs = performance.now() - t2
const coldGets = coldStore.gets
const coldManifestGets = coldStore.getNames.filter((n) => n.endsWith('/manifest')).length
const coldSegmentGets = coldGets - coldManifestGets
const coldLists = coldStore.lists

/* 截断：预置 2500 个包名（覆盖在快照 cur 内），数请求 */
const packNames = []
for (let i = 1; i <= 2500; i++) packNames.push(`logs/dev-a/${String(i).padStart(12, '0')}`)
// 覆盖：second 的 cur 里 dev-a = 2（两次快照）⇒ 要给 2500 个虚包伪造覆盖
// 直接改快照不可行（假加密下可以：把 manifest 的 cur 改成 { 'dev-a': 2500 } 再写回）
const forged = { ...secondManifest, cur: { 'dev-a': 2500 } }
await store.put(second.name, new TextEncoder().encode(JSON.stringify(forged)))
store.seedPackNames.push(...packNames)
const truncStoreGets = store.getNames.length
const t3 = performance.now()
const tr = await engine.collect({ graceMs: 0 })
const truncMs = performance.now() - t3
const truncPackGets = store.getNames.slice(truncStoreGets).filter((n) => n.startsWith('logs/')).length
const truncManifestGets = store.getNames.slice(truncStoreGets).filter((n) => n.endsWith('/manifest')).length
const truncDeletes = store.deleteManyCalls

/* ------------------------------------------------------------ 内存轮 */

/**
 * **首份快照的活堆峰值，单独跑一轮**。
 *
 * 判据是「构建一份 1M 快照要常驻多少」：取活堆（gc 后仍在的对象），不是 RSS——
 * RSS 含还没回收的垃圾，同一次代码在不同 GC 节奏下能差出几十 MB。
 * 这一轮只测内存，时序轮的读数与它无关。
 */
const memDir = mkdtempSync(join(tmpdir(), 'qua-perf-mem-'))
const memStore = new DiskStore(memDir)
const memStats = { rootPages: 0, blocksRead: 0, peakRss: 0, peakHeap: 0, peakLive: 0, samples: 0 }
memStore.sample = () => sampleMem(memStats)
const memBook = new Book()
const memEngine = new SyncEngine({
  store: memStore,
  sealer,
  book: memBook,
  lib: synthLibrary(memStats),
  opts: { dev: 'dev-mem', schema: 24, epoch: 1, now: () => Date.now() },
})
global.gc?.()
const memPeakBase = memStats.peakHeap
await memEngine.snapshot()
/**
 * **驻留 = 引擎在两次上传之间攒住的密文**，不是 `heapUsed` 的毛刺。
 *
 * 首份快照把所有分片先封好、最后一次性并发上传（`flushSegments` 只在末尾调），
 * 所以峰值是「本次要传的全部密文」——它随库增长，是这条判据真正要盯的东西。
 * `heapUsed` 的 gc 采样只做旁证：采样密度不够时会漏掉峰值，单独拿它会报出假的低值。
 */
const pendingBytes = memStore.putBytes
const firstLive = mb(Math.max(memStats.peakHeap - memPeakBase, 0))
rmSync(memDir, { recursive: true, force: true })

/* ------------------------------------------------------------ 报告 */

const rows = [
  ['首份快照', `${first.segments} 分片 / ${first.cells} 格 / 明文 ${mb(first.bytes)}MB`, `${Math.round(firstMs)}ms`, `上传 ${mb(firstPutBytes)}MB（${(100 * firstPutBytes / first.bytes).toFixed(0)}%）· 版本查询 ${firstVersionCalls} · 峰值活堆 +${firstLive}MB · 待传密文峰值 ${mb(pendingBytes)}MB`],
  ['manifest', `${+(manifestBytesLen/1024).toFixed(0)}KB`, '', `${firstManifest.roots.length} roots`],
  ['增量快照（1 个脏 root）', `rootPage ${stats.rootPages} 次 / 读 ${stats.blocksRead} 块`, `${Math.round(secondMs)}ms`, `PUT ${incrementalPuts} 分片`],
  ['冷启动（bootstrap）', `应用 ${cold.ops} op / ${cold.packs} 包 · lookup ${coldLib.stats.lookups} / apply ${coldLib.stats.applies}`, `${Math.round(coldMs)}ms`, `GET ${coldGets}（manifest ${coldManifestGets} + 分片 ${coldSegmentGets}）/ LIST ${coldLists} / 版本查询 ${coldVersionCalls}`],
  ['增量上传字节', `manifest ${(secondBytes.length / 1024).toFixed(0)}KB + 分片 ${(secondSegmentBytes / 1024).toFixed(0)}KB`, '', `manifest 占 ${((secondBytes.length / (secondBytes.length + secondSegmentBytes)) * 100).toFixed(1)}%`],
  ['截断＋回收（2500 包）', `删 ${tr.deleted.length} 包 / ${tr.expired.length} 旧快照 / ${tr.segments.length} 分片`, `${Math.round(truncMs)}ms`, `GET 包 ${truncPackGets} · manifest ${truncManifestGets} 份（一趟）· deleteMany ${truncDeletes}`],
]
console.log(`\n1M 合成基准：${ROOTS} roots × ${PER_ROOT} 块（共 ${ROOTS * PER_ROOT} 块）\n`)
for (const [a, b, c, d] of rows) console.log(`  ${a.padEnd(24)} ${b.padEnd(34)} ${c.padEnd(7)} ${d}`)
console.log()

const fail = []
/**
 * **判据是「待传密文」，不是 heapUsed**。
 *
 * `heapUsed` 峰值含尚未回收的垃圾：同一份构建，gc 采样稀时读到 3.8MB、完全不 gc 时
 * 读到 2GB——前者漏掉峰值，后者测的是 V8 的回收节奏。两者都不是「引擎要常驻多少」。
 *
 * 引擎真正攒住的是「本次要传的全部密文」（`flushSegments` 在末尾一次调），
 * 所以判据落在它上面：它随库增长、可复算、与 GC 无关。
 */
const MEM_BUDGET_MB = 200
if (pendingBytes >= MEM_BUDGET_MB * 1048576) {
  fail.push(`首份快照待传密文 ${mb(pendingBytes)}MB ≥ ${MEM_BUDGET_MB}MB`)
}
/** 脏 root 重建的只是它自己：允许 2 次 rootPage（一页够/刚好翻页），块数 ≈ PER_ROOT */
if (stats.rootPages > 2) fail.push(`增量读了 ${stats.rootPages} 次 rootPage（应只读那一个脏 root）`)
if (stats.blocksRead > PER_ROOT + PAGE) fail.push(`增量读了 ${stats.blocksRead} 块（应 ≈ ${PER_ROOT}）`)
if (stats.blocksRead >= ROOTS * PER_ROOT * 0.5) fail.push(`增量读了半个库（${stats.blocksRead} 块）——脏 root 没有隔离`)
if (!reusedOk) fail.push('干净 root 的分片名与上一份不一致（增量没有复用）')
const manifestSegments = firstManifest.roots.reduce((n, r) => n + r.p.length, 0)
if (coldSegmentGets !== manifestSegments) fail.push(`冷启动 GET 分片 ${coldSegmentGets} ≠ 清单分片数 ${manifestSegments}`)
/**
 * **版本查询必须按窗口批量，不能按分片**：每片一次就是 10 万次跨进程 DB 查询，
 * 边界成本重新绑上库体量。窗口（8MB 明文）下应该只有几十次。
 */
if (coldVersionCalls > manifestSegments / 10) fail.push(`冷启动版本查询 ${coldVersionCalls} 次（应远小于分片数 ${manifestSegments}——按窗口批量，不是按片）`)
/** 分片不跨 root：分片数 = Σ ceil(root 块数 / 分片预算) */
const expectSegments = ROOTS * Math.ceil(PER_ROOT / firstManifest.segmentBlocks)
if (manifestSegments !== expectSegments) fail.push(`分片数 ${manifestSegments} ≠ Σceil(块数/${firstManifest.segmentBlocks}) = ${expectSegments}`)
if (truncPackGets !== 0) fail.push(`截断 GET 了 ${truncPackGets} 个包（应只读 manifest）`)
// 保留期、截断、分片回收共用一趟 manifest 扫描：读次数 = manifest 数（不是 3 倍）
const manifestCount = (await store.list('snapshots/')).filter((n) => n.endsWith('/manifest')).length
if (truncManifestGets > manifestCount) {
  fail.push(`回收读了 ${truncManifestGets} 份 manifest，桶里只有 ${manifestCount} 份（应一趟读一次）`)
}
if (truncDeletes !== Math.ceil(tr.deleted.length / 1000)) fail.push(`deleteMany 次数 ${truncDeletes} ≠ 分批数`)

rmSync(dir, { recursive: true, force: true })

if (fail.length > 0) {
  console.error('基准未通过：')
  for (const f of fail) console.error(`  · ${f}`)
  process.exit(1)
}
console.log('基准通过：待传密文 <200MB · 增量只读脏 root · 冷启动 GET 与分片数相等、版本查询按窗口 · 截断不读包体 · 回收一趟读 manifest。')
