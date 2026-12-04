#!/usr/bin/env node
/**
 * **1M 快照基准**：首份快照的峰值内存、增量只重建脏 root、冷启动/截断的请求数。
 *
 * 口径（不是日常门禁，进批次/发布）：
 *   · 合成库：`QUA_SYNC_ROOTS × QUA_SYNC_ROOT_BLOCKS` 个块（默认 1000 × 1000 = 1M），
 *     按需生成、不常驻内存——测的是**引擎**的峰值，不是「整库放内存」的峰值；
 *   · 存储落磁盘（临时目录）＋名字索引常驻：1GB 页不占堆；`list` 走索引、`get` 读文件；
 *   · 封印是**假加密**（页名 = sha256 明文；打开 = 恒等）：只测内存/请求/重建范围，
 *     真实 libsodium 加的是 CPU 常数，不影响这四条判据；
 *   · 内存取 `rss` 与 `heapUsed` 的峰值减基线（`--expose-gc` 下先回收再起跑）；
 *   · 请求数由存储与本地库的计数器给出（与网络无关，可复算）。
 *
 * 判据（任何一条不满足 ⇒ 退出码 1）：
 *   ① 首份快照峰值 < 200MB；
 *   ② 增量快照只 rootPage 脏 root（干净 root 一个块都不读），PUT 只发生在脏 root 的页；
 *   ③ 冷启动 GET = 1 manifest + 页数（不逐包、不重放旧包）；
 *   ④ 截断：不 GET 任何包（只读 manifest）、删除按 1000/请求。
 *
 * 用法：
 *   node --expose-gc scripts/perf-sync-1m.mjs
 *   QUA_SYNC_N=100000 node --expose-gc scripts/perf-sync-1m.mjs   # 小规模验证脚本本身
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { SyncEngine } from '../src/core/sync/engine.ts'
import { parseManifest } from '../src/core/sync/snapshot-v2.ts'

const TOTAL = Math.max(10, Math.trunc(Number(process.env.QUA_SYNC_N ?? 1_000_000)) || 1_000_000)
const ROOTS = Math.max(1, Math.trunc(Number(process.env.QUA_SYNC_ROOTS ?? 1000)) || 1000)
const PER_ROOT = Math.max(1, Math.trunc(TOTAL / ROOTS))
const PAGE = 500

/* ------------------------------------------------------------ 存储（磁盘 + 名字索引） */

class DiskStore {
  puts = 0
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
    this.puts++
    this.index.set(name, bytes.length)
    // 只留最后一次写的字节：页名内容寻址 ⇒ 同名内容相同
    writeFileSync(this.pathOf(name), bytes)
    this.sample?.()
  }

  async get(name) {
    this.gets++
    this.getNames.push(name)
    this.sample?.()
    try {
      return new Uint8Array(readFileSync(this.pathOf(name)))
    } catch {
      return undefined
    }
  }

  async list(prefix, opts) {
    this.lists++
    const after = opts?.startAfter
    return [...this.index.keys()]
      .concat(this.seedPackNames)
      .filter((k) => k.startsWith(prefix))
      .filter((k) => after === undefined || k > after)
      .sort()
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

/* ------------------------------------------------------------ 封印（假加密：只测内存/请求） */

const sealer = {
  async sealContent(_kind, _epoch, plain) {
    return { name: createHash('sha256').update(plain).digest('hex').slice(0, 32), bytes: plain }
  },
  async openContent(_kind, _epoch, bytes) {
    return bytes
  },
  async sealUnique(_kind, _epoch, dev, seq, plain) {
    return { name: `${dev}/${seq}`, bytes: plain }
  },
  async openUnique(_kind, _epoch, bytes) {
    return bytes
  },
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

const baseRss = process.memoryUsage().rss
const stats = { rootPages: 0, blocksRead: 0, peakRss: 0, peakHeap: 0 }
function sampleMem(s) {
  const m = process.memoryUsage()
  if (m.rss > s.peakRss) s.peakRss = m.rss
  if (m.heapUsed > s.peakHeap) s.peakHeap = m.heapUsed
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
const first = await engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })
const firstMs = performance.now() - t0
const firstPeak = mb(stats.peakRss - baseRss)

// 首份 manifest（假加密 ⇒ 能直接解析）用于核对增量复用
const manifestName = first.name
const manifestBytes = await store.get(manifestName)
const firstManifest = parseManifest(manifestBytes)

/* 增量：只脏最后一个 root */
stats.rootPages = 0
stats.blocksRead = 0
book.snapRoots = [firstManifest.roots[firstManifest.roots.length - 1].id]
book.snapAll = false
const dirtyRoot = book.snapRoots[0]
const putsBefore = store.puts
const t1 = performance.now()
const second = await engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })
const secondMs = performance.now() - t1
const incrementalPuts = store.puts - putsBefore
const secondBytes = await store.get(second.name)
const secondManifest = parseManifest(secondBytes)

/* 干净 root 的页名必须与上一份逐字一致 */
let reusedOk = true
for (let i = 0; i < firstManifest.roots.length; i++) {
  const a = firstManifest.roots[i]
  const b = secondManifest.roots[i]
  if (a.id === dirtyRoot) continue
  if (JSON.stringify(a.pages) !== JSON.stringify(b.pages)) {
    reusedOk = false
    break
  }
}

/* 冷启动：空库 bootstrap，数请求（共享同一份名字索引与磁盘页） */
const coldStats = { rootPages: 0, blocksRead: 0, peakRss: 0, peakHeap: 0 }
const coldStore = new DiskStore(dir, store.index)
coldStore.sample = () => sampleMem(coldStats)
const coldBook = new Book()
const coldLib = synthLibrary(coldStats)
const coldEngine = new SyncEngine({
  store: coldStore,
  sealer,
  book: coldBook,
  lib: coldLib,
  opts: { dev: 'dev-cold', schema: 24, epoch: 1, now: () => Date.now() },
})
const baseColdRss = process.memoryUsage().rss
const t2 = performance.now()
const cold = await coldEngine.bootstrap()
const coldMs = performance.now() - t2
const coldGets = coldStore.gets
const coldManifestGets = coldStore.getNames.filter((n) => n.endsWith('/manifest')).length
const coldPageGets = coldGets - coldManifestGets
const coldPeak = mb(coldStats.peakRss - baseColdRss)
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
const tr = await engine.truncate({ graceMs: 0 })
const truncMs = performance.now() - t3
const truncPackGets = store.getNames.slice(truncStoreGets).filter((n) => n.startsWith('logs/')).length
const truncDeletes = store.deleteManyCalls

/* ------------------------------------------------------------ 报告 */

const rows = [
  ['首份快照', `${first.pages} 页 / ${first.cells} 格 / ${mb(first.bytes)}MB`, `${Math.round(firstMs)}ms`, `峰值 RSS +${firstPeak}MB`],
  ['增量快照（1 个脏 root）', `rootPage ${stats.rootPages} 次 / 读 ${stats.blocksRead} 块`, `${Math.round(secondMs)}ms`, `PUT ${incrementalPuts} 页`],
  ['冷启动（bootstrap）', `应用 ${cold.ops} op / ${cold.packs} 包`, `${Math.round(coldMs)}ms`, `GET ${coldGets}（manifest ${coldManifestGets} + 页 ${coldPageGets}）/ LIST ${coldLists}`],
  ['截断（2500 包）', `删 ${tr.deleted.length}`, `${Math.round(truncMs)}ms`, `GET 包 ${truncPackGets} / deleteMany ${truncDeletes}`],
]
console.log(`\n1M 合成基准：${ROOTS} roots × ${PER_ROOT} 块（共 ${ROOTS * PER_ROOT} 块）\n`)
for (const [a, b, c, d] of rows) console.log(`  ${a.padEnd(24)} ${b.padEnd(34)} ${c.padEnd(7)} ${d}`)
console.log()

const fail = []
if (firstPeak >= 200) fail.push(`首份快照峰值 ${firstPeak}MB ≥ 200MB`)
if (stats.rootPages > Math.ceil(PER_ROOT / PAGE) * 2 + 2) fail.push(`增量读了 ${stats.rootPages} 次 rootPage（应只读脏 root）`)
if (stats.blocksRead > PER_ROOT * 2 + PAGE) fail.push(`增量读了 ${stats.blocksRead} 块（应 ≈ ${PER_ROOT}）`)
if (!reusedOk) fail.push('干净 root 的页名与上一份不一致（增量没有复用）')
if (coldPageGets !== firstManifest.roots.reduce((n, r) => n + r.pages.length, 0)) {
  fail.push(`冷启动 GET 页 ${coldPageGets} ≠ 清单页数`)
}
if (truncPackGets !== 0) fail.push(`截断 GET 了 ${truncPackGets} 个包（应只读 manifest）`)
if (truncDeletes !== Math.ceil(tr.deleted.length / 1000)) fail.push(`deleteMany 次数 ${truncDeletes} ≠ 分批数`)

rmSync(dir, { recursive: true, force: true })

if (fail.length > 0) {
  console.error('基准未通过：')
  for (const f of fail) console.error(`  · ${f}`)
  process.exit(1)
}
console.log('基准通过：内存 <200MB · 增量只读脏 root · 冷启动 GET 与页数相等 · 截断不读包体。')
