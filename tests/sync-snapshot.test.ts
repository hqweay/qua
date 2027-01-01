/**
 * **快照与截断**（跑真加密 ＋ 内存哑存储）。
 *
 * 判据（`待定-同步设计（第一性原理稿）` §12 步 5）：
 *   ① 新设备只拉「最新快照 ＋ 各设备尾巴」，指纹与源库相等；
 *   ② 被快照覆盖的包可删，且删了之后收敛仍然成立（离线设备回来能重基线）；
 *   ③ 没被覆盖的包**不能**删（否则丢数据）；
 *   ④ 宽限期内一个都不删（防「刚上传就被另一个客户端删掉」）。
 */
import { test, type TestContext } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pushFullPass } from '../src/app/sync/read-face.ts'
import { DB_TABLES } from '../src/core/identity/library.ts'
import { createIpcBookkeeping, type SyncBridge } from '../src/core/sync/ipc-ports.ts'
import { DDL } from '../src/kernel/library/schema.ts'
import { replaceContentRows } from '../src/kernel/library/sqlite.ts'
import { workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { DEFAULT_PREFS } from '../src/core/infra/workspace.ts'
import { libraryStateOf, type LibraryState } from '../src/core/storage/state-subject.ts'
import { STATE_SNAPSHOT_FALLBACK_VERSION } from '../src/core/sync/state-cells.ts'
import { bookFlush, bookLoad, changesTake, hashes, snapshotState, stateHashesRead, versions } from '../src/kernel/library/sync-book.ts'
import { clearBookkeeping, readOwnSeq, writeOwnSeq, writeStartCursors } from '../src/kernel/library/sync-store.ts'
import { beginFull, markDirty, markSnapshotDirty, orphanHashes, readDirtyState, setDirtyAll, takeDirty, takeSnapshotRoots } from '../src/kernel/library/dirty.ts'
import assert from 'node:assert/strict'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'
import { applyOps, forestFingerprint } from '../src/core/kb/diff.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { Op } from '../src/core/kb/types.ts'
import type { CellValue, CellVersion } from '../src/core/sync/cells.ts'
import {
  SyncEngine,
  type BookkeepingDelta,
  type BookkeepingSnapshot,
  type LocalLibrary,
  type RemoteStore,
  type Sealer,
  type SyncBookkeeping,
} from '../src/core/sync/engine.ts'
import { HlcClock } from '../src/core/sync/hlc.ts'
import type { PackCtx } from '../src/core/sync/merge.ts'
import { expiredSnapshots, mergeCoverage, snapshotAged, unreachableSegments } from '../src/core/sync/snapshot.ts'
import { parseManifest, parseManifestName } from '../src/core/sync/snapshot-v2.ts'
import { deriveSubkeys, initCrypto, newRootKey, open, sealContent, sealUnique } from '../electron/sync/envelope.ts'
import { allEntries, blockPageOf, pushAll, rootPageOf, rootsOf } from './sync-fixtures.ts'

await initCrypto()

class MemoryStore implements RemoteStore {
  private readonly objects = new Map<string, Uint8Array>()
  puts = 0
  /** PUT 的先后次序：用来断言「分片先于 manifest」 */
  readonly putOrder: string[] = []
  async put(name: string, bytes: Uint8Array): Promise<void> {
    this.puts++
    this.putOrder.push(name)
    this.objects.set(name, bytes)
  }
  readonly getNames: string[] = []
  /** 同时在飞的 GET 数（冷启动并发上限的观测点） */
  liveGets = 0
  peakGets = 0
  /** 每次 GET 的人为延迟：让并发真的能叠起来 */
  getDelayMs = 0
  async get(name: string): Promise<Uint8Array | undefined> {
    this.getNames.push(name)
    this.liveGets++
    this.peakGets = Math.max(this.peakGets, this.liveGets)
    try {
      if (this.getDelayMs > 0) await new Promise<void>((r) => setTimeout(r, this.getDelayMs))
      return this.objects.get(name)
    } finally {
      this.liveGets--
    }
  }
  async list(prefix: string, opts?: { startAfter?: string }): Promise<string[]> {
    const all = [...this.objects.keys()].filter((k) => k.startsWith(prefix))
    const after = opts?.startAfter
    return (after === undefined ? all : all.filter((k) => k > after)).sort()
  }
  async delete(name: string): Promise<void> {
    this.objects.delete(name)
  }
  async deleteMany(names: readonly string[]): Promise<void> {
    for (const n of names) this.objects.delete(n)
  }
  async listPrefixes(prefix: string): Promise<string[]> {
    const out = new Set<string>()
    for (const k of this.objects.keys()) {
      if (!k.startsWith(prefix)) continue
      const rest = k.slice(prefix.length)
      const i = rest.indexOf("/")
      if (i > 0) out.add(prefix + rest.slice(0, i + 1))
    }
    return [...out].sort()
  }
  /** 写入时刻：默认「很久以前」；`setTime` 覆盖单个对象（GC 测试用） */
  private readonly times = new Map<string, number>()
  setTime(name: string, at: number): void {
    this.times.set(name, at)
  }
  async listWithTime(prefix: string): Promise<{ name: string; at: number }[]> {
    const out: { name: string; at: number }[] = []
    for (const k of this.objects.keys()) {
      if (!k.startsWith(prefix)) continue
      out.push({ name: k, at: this.times.get(k) ?? 0 })
    }
    return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }
  /** 同步取回对象字节（测试断言用；`get` 是异步端口） */
  getSync(name: string): Uint8Array | undefined {
    return this.objects.get(name)
  }
  names(): string[] {
    return [...this.objects.keys()].sort()
  }
  packs(): string[] {
    return this.names().filter((n) => /^logs\/[^/]+\/\d{12}$/.test(n))
  }
  snaps(): string[] {
    return this.names().filter((n) => /^snapshots\/[^/]+\/\d{12}\/manifest$/.test(n))
  }
}

function realSealer(rootKey: Uint8Array): Sealer {
  const keys = deriveSubkeys(rootKey)
  return {
    async sealContent(kind, epoch, plain) {
      const s = sealContent(keys, kind, epoch, plain)
      return { name: s.name, bytes: s.bytes }
    },
    async openContent(kind, epoch, bytes, expectName) {
      const r = open(keys, kind, epoch, bytes, undefined, expectName)
      return r.ok ? r.plain : null
    },
    async sealUnique(kind, epoch, dev, seq, plain) {
      const s = sealUnique(keys, kind, epoch, dev, seq, plain)
      return { name: s.name, bytes: s.bytes }
    },
    async openUnique(kind, epoch, bytes, dev, seq) {
      const r = open(keys, kind, epoch, bytes, { dev, seq })
      return r.ok ? r.plain : null
    },
  }
}

/** 读回一份快照 manifest（真加密：按 dev/seq 解） */
function manifestOf(remote: MemoryStore, rootKey: Uint8Array, name: string) {
  const meta = parseManifestName(name)!
  const opened = open(deriveSubkeys(rootKey), 'snapshot', 1, remote.getSync(name)!, { dev: meta.dev, seq: meta.seq })
  assert.equal(opened.ok, true)
  const m = parseManifest((opened as { plain: Uint8Array }).plain)
  assert.ok(m)
  return m
}

/**
 * 内存簿记：**形状与真实现一致**（`load` 整份读、`flush` 增量写回）。
 * 真实现落 SQLite（`src/kernel/library/sync-store.ts`），这里只是同一份语义的内存版。
 */
class MemoryBook implements SyncBookkeeping {
  private readonly start = new Map<string, number>()
  private snapRoots: string[] = []
  private snapAll = false
  setSnapshotDirty(roots: string[], all = false): void {
    this.snapRoots = roots
    this.snapAll = all
  }
  async snapshotState(): Promise<{ roots: readonly string[]; all: boolean }> {
    return { roots: this.snapRoots, all: this.snapAll }
  }
  private readonly ctx = new Map<string, PackCtx>()
  private readonly versions = new Map<string, CellVersion>()
  private readonly hashes = new Map<string, string>()
  /** purge 墓碑（测试里的本地清空 / 远端学到的）：pushed 与 pending 分开，和真实现同形 */
  private readonly purgedIds = new Set<string>()
  private readonly purgedPending = new Set<string>()
  private readonly purgePackCoords: { dev: string; seq: number }[] = []
  /** 测试专用：模拟一次**本地**清空回收站（引擎从 `pendingPurged` 取它随包发） */
  notePurged(ids: readonly string[]): void {
    for (const id of ids) {
      this.purgedIds.add(id)
      this.purgedPending.add(id)
    }
  }
  private own = 0
  private clock: { wall: number; counter: number } = { wall: 0, counter: 0 }
  /** 测试专用：模拟本地簿记已有序号（新存储位置/远端清空后接着写） */
  setOwn(n: number): void {
    this.own = n
  }
  async load(): Promise<BookkeepingSnapshot> {
    return {
      cursors: () => {
        const out: Record<string, number> = {}
        for (const k of this.ctx.keys()) {
          const [dev, seq] = k.split(':')
          const n = Number(seq)
          if ((out[dev!] ?? 0) < n) out[dev!] = n
        }
        for (const [dev, n] of this.start) {
          if ((out[dev] ?? 0) < n) out[dev] = n
        }
        return out
      },
      versionOf: (key) => this.versions.get(key),
      valueHashOf: (key) => this.hashes.get(key),
      hashedKeys: () => this.hashes.keys(),
      ownSeq: () => this.own,
      hlc: () => ({ ...this.clock }),
      logBytes: () => 0,
      purged: () => new Set(this.purgedIds),
      pendingPurged: () => [...this.purgedPending].sort(),
      purgePacks: () => this.purgePackCoords.slice(),
    }
  }
  async ctxsOf(pairs: readonly { dev: string; seq: number }[]): Promise<Map<string, PackCtx>> {
    const out = new Map<string, PackCtx>()
    for (const p of pairs) {
      const key = `${p.dev}:${p.seq}`
      const c = this.ctx.get(key)
      if (c) out.set(key, c)
    }
    return out
  }
  /** 版本查询次数与每次键数：用来断言「构建期按窗口批量」 */
  versionCalls: number[] = []
  async versionsOf(keys: readonly string[]): Promise<Map<string, CellVersion>> {
    this.versionCalls.push(keys.length)
    const out = new Map<string, CellVersion>()
    for (const k of keys) {
      const v = this.versions.get(k)
      if (v) out.set(k, v)
    }
    return out
  }

  async hashesOfBlocks(ids: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    for (const id of ids) {
      const prefix = `b:${id}#`
      for (const [k, h] of this.hashes) if (k.startsWith(prefix)) out.set(k, h)
    }
    return out
  }

  async stateHashes() {
    return new Map([...this.hashes].filter(([key]) => key.startsWith('l:')))
  }

  async flush(delta: BookkeepingDelta): Promise<void> {
    for (const p of delta.packs) this.ctx.set(`${p.dev}:${p.seq}`, p.cur)
    for (const v of delta.versions) this.versions.set(v.key, v.v)
    for (const h of delta.valueHashes) this.hashes.set(h.key, h.hash)
    if (delta.ownSeq !== undefined) this.own = delta.ownSeq
    if (delta.hlc) this.clock = { ...delta.hlc }
    for (const id of delta.purged ?? []) {
      this.purgedIds.add(id)
      this.purgedPending.delete(id)
    }
    for (const id of delta.purgeAck ?? []) this.purgedPending.delete(id)
    for (const p of delta.purgePacks ?? []) {
      if (!this.purgePackCoords.some((x) => x.dev === p.dev && x.seq === p.seq)) this.purgePackCoords.push(p)
    }
    if (delta.cursors) {
      for (const [dev, n] of Object.entries(delta.cursors)) {
        this.start.set(dev, Math.max(this.start.get(dev) ?? 0, n))
      }
    }
    if (delta.snapshotDone === true) {
      this.snapRoots = []
      this.snapAll = false
    }
  }
}


function localOf(store: BlockStore, state?: LibraryState): LocalLibrary & { rootPageCalls: string[]; failFlush?: boolean; failFlushAfter?: number; flushCalls?: number } {
  const rootPageCalls: string[] = []
  const lib: LocalLibrary & { rootPageCalls: string[]; failFlush?: boolean; failFlushAfter?: number; flushCalls?: number } = {
    place: (id) => {
      const l = store.undoLookup()
      const b = l.get(id)
      return b ? { parent: l.parentOf(id), ord: b.ord } : undefined
    },
    lookup: (id) => {
      const l = store.undoLookup()
      return { block: l.get(id), parent: l.parentOf(id) }
    },
    apply: (ops: readonly Op[]) => {
      applyOps(store.blocks, ops, store.undoLookup())
      store.apply(ops)
    },
    blockPage: blockPageOf(store),
    roots: async () => rootsOf(store),
    blockCount: async () => allEntries(store).blockIds.length,
    rootPage: async (root, after, limit) => {
      rootPageCalls.push(root)
      return rootPageOf(store)(root, after, limit)
    },
    /** 测试夹具的模型就是整库：预取是 no-op */
    ensure: async () => {},
    /**
     * 落盘默认成功。`failFlush` 让某一次落盘失败——`bootstrap`／`pull` 的
     * 「先落盘再写游标」只有在落盘**可能失败**时才有可观察差异。
     */
    flush: async () => {
      const n = lib.flushCalls ?? 0
      lib.flushCalls = n + 1
      if (lib.failFlush && n >= (lib.failFlushAfter ?? 0)) return false
      return true
    },
  }
  if (state) {
    lib.libraryState = () => state
    lib.applyLibraryState = (next) => {
      Object.assign(state, next)
      for (const key of Object.keys(state)) if (!(key in next)) Reflect.deleteProperty(state, key)
    }
  }
  lib.rootPageCalls = rootPageCalls
  return lib
}

function seed(): BlockStore {
  const tag = { ...mkBlock('', { created: 1, modified: 1, props: { _aliases: ['工作'], _lists: ['tag'] } }), id: 'tag1' }
  const a = { ...mkBlock('第一块', { created: 2, modified: 2, props: { _tags: ['tag1'] } }), id: 'b1' }
  const b = { ...mkBlock('第二块', { created: 3, modified: 3 }), id: 'b2' }
  const forest = [a, b, tag]
  normalizeOrds(forest)
  return new BlockStore(forest)
}

function device(args: {
  dev: string
  store: RemoteStore
  rootKey: Uint8Array
  forest: BlockStore
  book?: MemoryBook
  state?: LibraryState
  now?: () => number
}) {
  const book = args.book ?? new MemoryBook()
  const clock = new HlcClock(args.dev, { wall: 0, counter: 0 })
  const lib = localOf(args.forest, args.state)
  const engine = new SyncEngine({
    store: args.store,
    sealer: realSealer(args.rootKey),
    book,
    lib,
    opts: { dev: args.dev, schema: 19, epoch: 1, now: args.now ?? (() => Date.now()) },
  })
  return { engine, book, clock, forest: args.forest, kb: new MemoryKb(args.forest), lib }
}

/* ------------------------------------------------------------ 纯函数判据 */

test('snapshotAged：宽限期内不删，过了才可删', () => {
  const snap = { dev: 'a', seq: 10, cur: { a: 5, b: 2 }, at: 1000 }
  assert.equal(snapshotAged(snap, { now: 1100, graceMs: 1000 }), false, '宽限期内（now - at = 100）')
  assert.equal(snapshotAged(snap, { now: 100_000, graceMs: 1000 }), true, '超过宽限期')
})

test('unreachableSegments：只有「不被引用」且「过了宽限期」才删', () => {
  const now = 10_000_000
  const grace = 1000
  const stored = [
    { name: 'referenced-old', at: now - 500_000 }, // 老，但被引用 ⇒ 留
    { name: 'orphan-old', at: now - 500_000 }, // 老、无引用 ⇒ 删
    { name: 'orphan-fresh', at: now - 100 }, // 无引用但太新 ⇒ 留（对端可能正在写）
    { name: 'orphan-bad-time', at: Number.NaN }, // 时间不可信 ⇒ 留（保守）
    { name: 'orphan-future', at: now + 100_000 }, // 未来时钟 ⇒ 留
  ]
  const referenced = new Set(['referenced-old'])
  const doomed = unreachableSegments(stored, referenced, { now, graceMs: grace })
  assert.deepEqual(doomed, ['orphan-old'])
})

test('unreachableSegments：宽限期边界（够久即删）', () => {
  const now = 10_000
  const stored = [{ name: 's', at: now - 1000 }]
  assert.deepEqual(unreachableSegments(stored, new Set(), { now, graceMs: 1000 }), ['s'], '恰好够久 ⇒ 删')
  assert.deepEqual(unreachableSegments(stored, new Set(), { now, graceMs: 1001 }), [], '差 1ms ⇒ 还不够久')
})

test('截断：不读包体 —— 包的 at 不参与判据，请求只有 manifest/列举/批量删', async () => {
  let now = 100_000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA, now: () => now })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('x'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick()) // 包 at = 100000（墙钟偏快的一侧）

  // 快照在「更早」的时刻拍下（覆盖了这个包：cur 里已有它）
  now = 1000
  await a.engine.snapshot()

  now = 100_000
  remote.getNames.length = 0
  const r = await a.engine.collect({ graceMs: 10_000 })
  assert.ok(r.deleted.length > 0, '快照已过宽限期 ⇒ 被它覆盖的包可删（不再看包自己的 at）')
  assert.equal(remote.getNames.filter((n) => n.startsWith('logs/')).length, 0, '截断不许逐包 GET')
  assert.equal(remote.getNames.length, 1, '只读了那一份 manifest')
})

test('mergeCoverage：多个快照取每设备最大（不能只信最新那个）', () => {
  const merged = mergeCoverage([
    { dev: 'a', seq: 10, cur: { a: 10, b: 1 }, at: 1 },
    { dev: 'b', seq: 20, cur: { a: 2, b: 20 }, at: 2 },
  ])
  assert.deepEqual(merged, { a: 10, b: 20 }, '并集才是我确实见过的完整证据')
})

function nestedSeed(): BlockStore {
  const page = { ...mkBlock('页', { created: 1, modified: 1 }), id: 'p1' }
  const child = { ...mkBlock('子', { created: 2, modified: 2 }), id: 'c1' }
  const leaf = { ...mkBlock('孙', { created: 3, modified: 3 }), id: 'g1' }
  child.children = [leaf]
  page.children = [child]
  const forest = [page]
  normalizeOrds(forest)
  return new BlockStore(forest)
}

test('v2 快照：嵌套页冷启动保留子树（父先于子不能靠 id 排序）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: nestedSeed() })
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  await a.engine.snapshot()
  for (const n of remote.packs()) await remote.delete(n)

  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC })
  const r = await c.engine.bootstrap()
  assert.equal(r.snapshot, true)
  assert.equal(forestFingerprint(forestC.blocks), forestFingerprint(a.forest.blocks))
  const page = forestC.blocks.find((b) => b.id === 'p1')
  assert.equal(page?.children[0]?.id, 'c1')
  assert.equal(page?.children[0]?.children[0]?.id, 'g1')
})

/* ------------------------------------------------------------ 端到端 */

test('冷启动：新设备只拉快照 ＋ 尾巴，指纹与源库相等', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })

  // A 先写两次，然后拍快照
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('第一次'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('第二次'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  const snap = await a.engine.snapshot()
  assert.ok(snap.cells > 0)

  // 新设备：只有快照，没有日志（模拟「日志被截断了」）
  for (const n of remote.packs()) await remote.delete(n)
  assert.equal(remote.packs().length, 0)
  assert.equal(remote.snaps().length, 1)

  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC })
  const r = await c.engine.bootstrap()
  assert.equal(r.snapshot, true, '必须用到快照')
  assert.equal(forestFingerprint(forestC.blocks), forestFingerprint(forestA.blocks), '从快照重建必须与源库相同')
})

test('快照 ＋ 尾巴：快照之后又写了新包，新设备两个都拉到', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('快照前'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  await a.engine.snapshot()

  a.kb.tx((tx) => tx.patch('b2', (blk) => writeBlockContent(blk, textRuns('快照后'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())

  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC })
  const r = await c.engine.bootstrap()
  assert.equal(r.snapshot, true)
  assert.ok(r.packs >= 1, '快照之后的尾巴必须补上')
  assert.equal(forestFingerprint(forestC.blocks), forestFingerprint(forestA.blocks), '快照 ＋ 尾巴必须等于源库')
})

test('快照里「从没同步过的格」带 ANCIENT ⇒ 两台设备各自拉到它时不能造出假冲突', async () => {
  /**
   * 这是真实冷启动的假冲突来源：快照的 `fallback` 版本是 `ANCIENT`（`{-1,-1,''}`）。
   * 一台设备新建的块、还没 push 过 ⇒ 它进快照时带 ANCIENT。
   * 另一台设备本地也有一份**同样 ANCIENT** 的格（它也是从快照来的），
   * 于是合并时两个候选 HLC 完全相同、`ctxOf('',0)` 又没有因果上下文 ⇒
   * `relation` 判「互不遮蔽」⇒ 每块造一条假冲突。
   *
   * 判据：两台设备各自从同一份快照冷启动，**冲突必须为零**。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  // 只改本地、不 push：这些格在快照里就是 ANCIENT
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('从没推过'))))
  await a.engine.snapshot()
  for (const n of remote.packs()) await remote.delete(n)

  // 两台设备各自从这份快照冷启动
  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC })
  const rc = await c.engine.bootstrap()
  assert.equal(rc.snapshot, true, '冷启动必须走快照')

  const forestD = new BlockStore([])
  const d = device({ dev: 'dev-d', store: remote, rootKey, forest: forestD })
  const rd = await d.engine.bootstrap()
  assert.equal(rd.snapshot, true, '第二个冷启动设备也必须走快照')

  // bootstrap 的返回里没有 conflicts 计数；用「快照里有没有 _conflicts」判
  const conflictCount = (forest: BlockStore) =>
    forest.blocks.reduce((n, b) => n + (Array.isArray(b.props?._conflicts) ? b.props._conflicts.length : 0), 0)
  assert.equal(conflictCount(forestC), 0, `第一台设备不该造冲突（实得 ${conflictCount(forestC)}）`)
  assert.equal(conflictCount(forestD), 0, `第二台设备不该造冲突（实得 ${conflictCount(forestD)}）`)
  assert.equal(forestFingerprint(forestC.blocks), forestFingerprint(forestD.blocks), '两台设备结果必须一致')
})

test('bootstrap 用 manifest.cur 起游标：不重放被快照覆盖的旧包', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('快照前'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  await a.engine.snapshot()
  a.kb.tx((tx) => tx.patch('b2', (blk) => writeBlockContent(blk, textRuns('快照后'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())

  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC })
  const r = await c.engine.bootstrap()
  assert.equal(r.snapshot, true)
  assert.equal(r.packs, 1, '只拉快照之后的尾巴；被覆盖的旧包不重放')
  assert.equal(forestFingerprint(forestC.blocks), forestFingerprint(forestA.blocks))
})

test('截断：被快照覆盖且过宽限期的包被删，收敛仍成立', async () => {
  let now = 1000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA, now: () => now })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB, now: () => now })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 改的'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  await b.engine.pull()
  assert.equal(forestFingerprint(forestB.blocks), forestFingerprint(forestA.blocks))

  // A 拍快照（覆盖到自己的 #1）
  await a.engine.snapshot()

  // 宽限期内：不删
  now += 100
  const early = await a.engine.collect({ graceMs: 10_000 })
  assert.deepEqual(early.deleted, [], '宽限期内一个都不删')
  assert.ok(remote.packs().length > 0)

  // 过了宽限期：删（快照刚拍就删会让「还没读到它的设备」失去基线）
  now += 20_000
  remote.getNames.length = 0
  const late = await a.engine.collect({ graceMs: 10_000 })
  assert.equal(remote.getNames.filter((n) => n.startsWith('logs/')).length, 0, '截断只读 manifest，不读包')
  assert.ok(late.deleted.length > 0, '过了宽限期该删')
  assert.equal(remote.packs().length, 0, '被覆盖的包都删了')
  assert.equal(remote.snaps().length, 1, '快照不能删')

  // 收敛仍成立：新设备只靠快照重建
  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC, now: () => now })
  await c.engine.bootstrap()
  assert.equal(forestFingerprint(forestC.blocks), forestFingerprint(forestA.blocks), '删了日志之后仍能从快照重建')
})

test('截断后离线设备回来：已同步过的设备再 pull 不会缺内容', async () => {
  /**
   * 上一条测的是「新设备从快照重建」。真实形状还有另一种：**B 已经同步过、
   * 游标停在旧包上，A 拍快照并截断了那些包**，B 隔天再 pull。
   *
   * 这时 B 的游标指向一个已经不存在的包。它不该报错，也不该缺内容——
   * 快照是完整基线，但 B 不是从零开始，所以这条路径和 bootstrap 不同。
   *
   * ⚠️ 实测：这条测试**抓不住「缺包就抛错」那种回归**——`list` 用 `startAfter`
   * 游标，已删的包根本不在结果里，`get` 压根不会被调用。它钉住的是「截断不会让
   * 已同步设备丢内容」这个结果，不是「缺包时怎么处理」这个分支（那个分支在
   * 正常流程里不可达）。要测分支得手造一个 list 里有、get 拿不到的形状。
   */
  let now = 1000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA, now: () => now })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB, now: () => now })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 改的'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  await b.engine.pull()
  assert.equal(forestFingerprint(forestB.blocks), forestFingerprint(forestA.blocks))

  // A 拍快照、过宽限期、截断掉 B 游标所指的包
  await a.engine.snapshot()
  now += 20_000
  const late = await a.engine.collect({ graceMs: 10_000 })
  assert.ok(late.deleted.length > 0, '该删的包要删掉')

  // B 再 pull：包没了，游标停在旧位置——不该报错，也不该把内容弄丢
  const again = await b.engine.pull()
  assert.equal(again.packs, 0, '包已被删，拉不到新包')
  assert.equal(
    forestFingerprint(forestB.blocks),
    forestFingerprint(forestA.blocks),
    'B 已经有的内容不该因为远端删包而消失',
  )
})

test('截断：没被快照覆盖的包不能删（否则丢数据）', async () => {
  let now = 1000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA, now: () => now })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB, now: () => now })

  // B 先写（A 的快照不会覆盖 B 的包）
  b.kb.tx((tx) => tx.patch('b2', (blk) => writeBlockContent(blk, textRuns('B 改的'))))
  await pushAll(b.engine, b.forest, () => b.clock.tick())

  // A 拍快照：A 从没收到过 B 的包 ⇒ cur 里没有 b
  await a.engine.snapshot()

  now += 100_000
  const r = await a.engine.collect({ graceMs: 10_000 })
  const bPacks = remote.packs().filter((n) => n.includes('/dev-b/'))
  assert.ok(bPacks.length > 0, 'B 的包没被快照覆盖 ⇒ 必须留着')
  assert.equal(r.deleted.some((n) => n.includes('/dev-b/')), false)
})

test('截断幂等：删两次结果相同', async () => {
  let now = 1000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA, now: () => now })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('x'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  await a.engine.snapshot()

  now += 100_000
  const first = await a.engine.collect({ graceMs: 10_000 })
  const second = await a.engine.collect({ graceMs: 10_000 })
  assert.ok(first.deleted.length > 0)
  assert.deepEqual(second.deleted, [], '第二次没有可删的（幂等）')
})

test('引擎累计自上次快照以来的包字节；快照之后归零', async () => {
  /**
   * 这是快照触发判据的 `logBytes` 输入。它必须由引擎自己累计：
   * 调用方只看得到「这轮推了几包」，看不到包多大；而为它加一个「列对象大小」的
   * 跨进程端口，成本远大于让引擎顺手记一笔（包在 `push` 里已经序列化好了）。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })

  assert.equal(a.engine.logBytesSinceLastSnapshot(), 0, '一开始没有待替代的日志')

  const r1 = await pushAll(a.engine, a.forest, () => a.clock.tick())
  assert.ok(r1.pushed)
  assert.ok(r1.bytes > 0, 'push 回报这个包多大')
  assert.equal(a.engine.logBytesSinceLastSnapshot(), r1.bytes, '累计等于刚推出去那一包')

  const r2 = await pushAll(a.engine, a.forest, () => a.clock.tick())
  const expected = r2.pushed ? r1.bytes + r2.bytes : r1.bytes
  assert.equal(a.engine.logBytesSinceLastSnapshot(), expected, '多推一包就多记一份')

  await a.engine.snapshot()
  assert.equal(a.engine.logBytesSinceLastSnapshot(), 0, '快照替掉了那段日志 ⇒ 累计归零')
})

/* ------------------------------------------------------------ 切片（root → 分片） */

test('快照：一个 root 一个分片；同一状态再快照只传 manifest（未变分片不重传）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })

  const r1 = await a.engine.snapshot()
  assert.equal(r1.segments, 3, '3 个 root ⇒ 3 个分片（分片永不跨 root）')
  assert.ok(r1.cells > 0)
  assert.equal(remote.snaps().length, 1, 'manifest 已写')
  const m1 = manifestOf(remote, rootKey, remote.snaps()[0]!)
  assert.deepEqual(m1.roots.map((r) => r.i).sort(), ['b1', 'b2', 'tag1'], '清单按 root 列分片')
  for (const r of m1.roots) assert.equal(r.p.length, 1, '小 root 一个分片')

  const putsAfterFirst = remote.puts
  a.lib.rootPageCalls.length = 0
  const r2 = await a.engine.snapshot()
  assert.deepEqual(a.lib.rootPageCalls, [], '同一状态一个 root 都不重建')
  assert.equal(r2.segments, r1.segments)
  assert.equal(remote.puts - putsAfterFirst - 1, 0, '同一状态所有分片字节相同 ⇒ 一片都不重传')
})

test('快照：改一块只重传它所在的 root 的那一个分片，其它 root 不读', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })

  const r1 = await a.engine.snapshot()
  const putsAfterFirst = remote.puts
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('改一处'))))
  a.book.setSnapshotDirty(['b1'])
  a.lib.rootPageCalls.length = 0
  const r2 = await a.engine.snapshot()
  assert.equal(r2.segments, r1.segments)
  assert.deepEqual(a.lib.rootPageCalls, ['b1'], '只重建脏 root；干净 root 一个块都不读')
  assert.equal(remote.puts - putsAfterFirst - 1, 1, '只有 b1 那一片变了 ⇒ 只传一片')
})

test('快照：大 root 按块数拆子分片；块不跨片、父先于子、分片字节有界', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const root = { ...mkBlock('根', { created: 1, modified: 1 }), id: 'big', children: [] as unknown[] }
  for (let i = 0; i < 12; i++) {
    root.children.push({ ...mkBlock('子块正文'.repeat(40), { created: 2, modified: 2 }), id: 'big.' + String(i).padStart(2, '0'), children: [] })
  }
  const forest = new BlockStore([root] as never[])
  normalizeOrds(forest.blocks)
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest })

  // 13 块 / 每片 4 块 ⇒ 4 片
  const r = await a.engine.snapshot({ segmentBlocks: 4 })
  assert.equal(r.segments, 4, '13 块按 4 块/片 ⇒ 4 片')
  const m = manifestOf(remote, rootKey, remote.snaps()[0]!)
  assert.equal(m.roots.length, 1, '只有一个 root')
  assert.equal(m.roots[0]!.p.length, 4, '该 root 4 片')

  /**
   * **每个分片记自己的字节，不是整个 root 的总量**。
   *
   * 冷启动按字节切并行窗口。若拿 root 总量冒充每片字节，一个拆成 4 片的 root
   * 会被记成 4 倍体量 ⇒ 窗口只剩 1/4 并行度，恰好打坏这个字段要服务的指标。
   */
  const perSegment = m.roots[0]!.p.map((seg) => seg.z)
  const rootTotal = perSegment.reduce((a, b) => a + b, 0)
  assert.ok(perSegment.every((z) => z > 0), '每片字节必须为正')
  assert.ok(
    Math.max(...perSegment) < rootTotal,
    `单片字节 ${Math.max(...perSegment)} 必须小于 root 总量 ${rootTotal}——不能拿总量冒充每片`,
  )

  // 冷启动：分片按序应用后指纹相等（父先于子）
  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC })
  await c.engine.bootstrap()
  assert.equal(forestFingerprint(forestC.blocks), forestFingerprint(a.forest.blocks), '大 root 子分片冷启动完整')
})

test('快照：改大 root 内部一块，只重传它所在的子分片（块数边界稳定）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const root = { ...mkBlock('根', { created: 1, modified: 1 }), id: 'big', children: [] as unknown[] }
  for (let i = 0; i < 12; i++) {
    root.children.push({ ...mkBlock('子块正文'.repeat(40), { created: 2, modified: 2 }), id: 'big.' + String(i).padStart(2, '0'), children: [] })
  }
  const other = { ...mkBlock('另一个 root', { created: 3, modified: 3 }), id: 'other', children: [] }
  const forest = new BlockStore([root, other] as never[])
  normalizeOrds(forest.blocks)
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest })

  const r1 = await a.engine.snapshot({ segmentBlocks: 4 })
  assert.ok(r1.segments >= 5, '大 root 4 片 ＋ other 1 片')
  const putsAfterFirst = remote.puts
  // 改大 root 的最后一个子块；正文变长不影响块数 ⇒ 分片边界不漂
  a.kb.tx((tx) => tx.patch('big.11', (blk) => writeBlockContent(blk, textRuns('改了而且更长'.repeat(20)))))
  a.book.setSnapshotDirty(['big'])
  a.lib.rootPageCalls.length = 0
  await a.engine.snapshot({ segmentBlocks: 4 })
  assert.deepEqual(a.lib.rootPageCalls, ['big'], '只重读脏 root')
  assert.equal(remote.puts - putsAfterFirst - 1, 1, '块数边界稳定 ⇒ 只有含改动那块的子分片变了，只传一片')
})

test('冷启动：版本查询按窗口批量，不按分片（边界成本不随分片数线性涨）', async () => {
  /**
   * 每片一次 `versionsOf` 在生产是**一次跨进程 DB 查询**：10 万分片就是 10 万次 IPC。
   * 这条断言钉住「按窗口批量」——它不看性能，只看调用次数与分片数的关系。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const roots: unknown[] = []
  for (let i = 0; i < 40; i++) {
    const root = { ...mkBlock(`根 ${i}`, { created: i + 1, modified: i + 1 }), id: `r${i}`, children: [] as unknown[] }
    for (let k = 0; k < 3; k++) {
      root.children.push({ ...mkBlock(`子 ${i}.${k}`, { created: 1, modified: 1 }), id: `r${i}.${k}`, children: [] })
    }
    roots.push(root)
  }
  const forest = new BlockStore(roots as never[])
  normalizeOrds(forest.blocks)
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest })
  const r = await a.engine.snapshot({ segmentBlocks: 2 })
  assert.ok(r.segments >= 40, '至少一个 root 一个分片')

  // 冷启动的簿记只读：数 `versionsOf` 调用次数
  const coldForest = new BlockStore([])
  let versionCalls = 0
  const coldBook = new MemoryBook()
  const origVersionsOf = coldBook.versionsOf.bind(coldBook)
  coldBook.versionsOf = async (keys: readonly string[]) => {
    versionCalls++
    return origVersionsOf(keys)
  }
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: coldForest, book: coldBook })
  await c.engine.bootstrap()
  assert.ok(versionCalls > 0, '确实查了版本')
  assert.ok(
    versionCalls < r.segments / 4,
    `版本查询 ${versionCalls} 次，分片 ${r.segments} 个——应按窗口批量，而不是每片一次`,
  )
  assert.equal(forestFingerprint(coldForest.blocks), forestFingerprint(a.forest.blocks), '批量不影响结果')
})

test('冷启动：同时在飞的分片请求有上限（不把对端打成限流）', async () => {
  /**
   * 字节窗口（8MB）只保内存；分片可以小到几 KB，一个窗口能装上千个。
   * 若只按字节封顶，`Promise.all` 会同时打出去 ⇒ 一片 503 ⇒ 重试层全在退避。
   * 这条钉住「请求数另有一个上限」。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  // 40 个顶层 root、每个 1 块：分片很小，字节窗口装得下全部 ⇒ 并发数会暴露
  const forest = new BlockStore([])
  const kb0 = new MemoryKb(forest)
  kb0.tx((tx) => {
    for (let i = 0; i < 80; i++) tx.insert(mkBlock(`root ${i}`, { created: 10 + i, modified: 10 + i }), null, i)
  })
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest })
  await a.engine.snapshot({ segmentBlocks: 1 })

  remote.getDelayMs = 5
  remote.peakGets = 0
  const coldForest = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: coldForest })
  await c.engine.bootstrap()
  /**
   * 两条一起钉：**用满**（峰值接近上限，证明不是退化成串行）与**不超**（上限真的生效）。
   * 只钉「不超」的话，把上限调小或退化成串行都不会红。
   */
  assert.ok(remote.peakGets > 16, `必须真的并发到接近上限，实际峰值 ${remote.peakGets}`)
  assert.ok(remote.peakGets <= 32, `峰值并发 ${remote.peakGets} 超过了上限 32`)
})

test('快照构建：版本查询按窗口批量，不按 root/页逐次查', async () => {
  /**
   * `versionsOf` 在生产是一次跨进程读。逐 root 查 = 「root 数 × 一次 IPC」，
   * 1M 库十万次，全在构建的串行路径上。判据：多个 root 只查一次（一个窗口内）。
   *
   * 窗口是 32 个 root；40 个 root ⇒ 2 次（32 + 8），而不是 40 次。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forest = new BlockStore([])
  const kb0 = new MemoryKb(forest)
  kb0.tx((tx) => {
    for (let i = 0; i < 40; i++) tx.insert(mkBlock(`root ${i}`, { created: 10 + i, modified: 10 + i }), null, i)
  })
  const book = new MemoryBook()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest, book })

  book.versionCalls.length = 0
  await a.engine.snapshot()
  assert.equal(book.versionCalls.length, 2, `40 个 root 应按窗口查 2 次，实际 ${book.versionCalls.length} 次`)
})

function initialSnapshot(t: TestContext, forest = seed(), persistent = false, state?: LibraryState) {
  const dir = persistent ? mkdtempSync(join(tmpdir(), 'qua-first-snapshot-')) : null
  const file = dir ? join(dir, 'test.db') : ':memory:'
  let db = new DatabaseSync(file)
  t.after(() => {
    db.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })
  const reopen = () => {
    db.close()
    db = new DatabaseSync(file)
  }
  const position = () => (changesTake(db) as { fullAfter: string | null }).fullAfter
  db.exec(DDL)
  setDirtyAll(db)
  if (forest.blocks.length) markDirty(db, [forest.blocks[0]!.id], 1)
  const batches: number[] = []
  const book = createIpcBookkeeping({
    syncBookLoad: async () => bookLoad(db),
    syncBookFlush: async (raw) => {
      const delta = raw as BookkeepingDelta
      if (delta.baseline?.kind === 'stage') batches.push(delta.baseline.rows.length)
      if (delta.baseline?.kind === 'adopt') {
        assert.equal(delta.versions.length, 0)
        assert.equal(delta.valueHashes.length, 0)
      }
      return bookFlush(db, raw)
    },
    syncHashes: async (ids) => hashes(db, ids),
    syncStateHashes: async () => stateHashesRead(db),
    syncVersions: async (keys) => versions(db, keys),
    syncSnapshotState: async () => snapshotState(db),
  } as SyncBridge)
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const engine = () => new SyncEngine({
    store: remote, sealer: realSealer(rootKey), lib: localOf(forest, state), book,
    opts: { dev: 'dev-a', schema: 19, epoch: 1, now: () => 1000 },
  })
  const publish = () => engine().snapshot({ ack: { dirtySeq: takeDirty(db).watermark, finishFull: true } })
  const count = () => Number(db.prepare(`select count(*) as n from ${DB_TABLES.syncCellVersion}`).get()!.n)
  return { book, batches, engine, forest, remote, rootKey, get db() { return db }, publish, count, reopen, position }
}

function pendingCounts(db: DatabaseSync) {
  return [DB_TABLES.syncBaselineBatch, DB_TABLES.syncBaselineCell]
    .map((table) => Number(db.prepare(`select count(*) as n from ${table}`).get()!.n))
}

function replaceFixture(f: ReturnType<typeof initialSnapshot>) {
  const writes = workspaceToRowWrites({ blocks: f.forest.blocks, activeId: f.forest.blocks[0]?.id ?? '', savedAt: 1 })
  replaceContentRows(f.db, writes.filter((w) => ['Block', 'BlockAlias', 'BlockList', 'BlockProperty'].includes(w.table)))
}

async function retryFullSync(f: ReturnType<typeof initialSnapshot>) {
  const { db, forest } = f
  const sender = f.engine()
  const plan = await sender.prepareFullPush(f.position())
  const all = allEntries(forest)
  const clock = new HlcClock('dev-a', { wall: Date.now() + 10_000, counter: 0 })
  const sent: number[] = []
  if (plan.emptyRemote) {
    await sender.snapshot({ ack: { finishFull: true, dirtySeq: takeDirty(db).watermark } })
  } else {
    await pushFullPass({
      order: async () => all.blockIds,
      readEntries: async (ids) => all.blocks.filter((entry) => ids.includes(entry.block.id)),
      beginFull: async () => {
        beginFull(db)
        return true
      },
      orphanHashes: async () => orphanHashes(db),
      push: async (tick, input) => {
        const result = await sender.push(tick, input)
        if (result.pushed) sent.push(result.cells)
        return result
      },
    }, () => clock.tick(), plan.fullAfter)
  }
  await sender.pull()
  return sent
}

for (const mode of ['旧序号', '旧游标', '清单被删', '后继快照', '只剩他机日志', '未发且他机另拍']) {
  test(`首拍断点重开（${mode}）三端保留正文、清空图标和新属性`, async (t) => {
    const f = initialSnapshot(t, seed(), true)
    const { remote, rootKey, forest } = f
    const kb = new MemoryKb(forest)
    kb.tx((tx) => tx.setProp('b1', '_icon', 'lucide:star'))
    if (mode === '旧序号') writeOwnSeq(f.db, 6)
    if (mode === '旧游标') writeStartCursors(f.db, { 'dev-old': 3 })
    replaceFixture(f)
    const unpublished = mode === '未发且他机另拍'
    const put = remote.put.bind(remote)
    if (unpublished) {
      remote.put = async (name, bytes) => {
        if (name.endsWith('/manifest')) throw new Error('manifest failed')
        await put(name, bytes)
      }
    } else {
      f.db.exec(`create temp trigger fail_ack before update on ${DB_TABLES.syncState}
        when new.dirty_all = 0 begin select raise(abort, 'ack failed'); end;`)
    }
    await assert.rejects(f.publish(), /failed/)
    remote.put = put
    f.reopen()
    const old = remote.snaps()[0]
    assert.equal(f.count(), 0)
    assert.equal(readOwnSeq(f.db), mode === '旧序号' ? 6 : 0)
    const fresh = { ...mkBlock('另一台的内容'), id: 'other' }
    normalizeOrds([fresh])
    const b = device({ dev: 'dev-b', store: remote, rootKey, forest: new BlockStore(unpublished ? [fresh] : []), now: () => 10000 })
    if (!unpublished) await b.engine.bootstrap()
    const edited = mode === '后继快照' || mode === '只剩他机日志'
    if (edited) {
      b.kb.tx((tx) => tx.patch('b1', (block) => writeBlockContent(block, textRuns('另一台改过正文'))))
      await pushAll(b.engine, b.forest, () => b.clock.tick())
    }
    if (mode === '后继快照' || unpublished) await b.engine.snapshot()
    if (mode === '清单被删' || edited) {
      await b.engine.deleteSnapshot(old!)
      await b.engine.collect({ graceMs: 0 })
    }
    kb.tx((tx) => {
      tx.clearProp('b1', '_icon')
      tx.setProp('b1', '_fill', 'blue')
    })
    markDirty(f.db, ['b1'], 2)
    const sent = await retryFullSync(f)
    await b.engine.pull()
    const c = device({ dev: 'dev-c', store: remote, rootKey, forest: new BlockStore([]) })
    await c.engine.bootstrap()
    const values = [kb, b.kb, c.kb].map((k) => {
      const block = k.get('b1')
      return [block && plainText(block.content), block?.props?._icon, block?.props?._fill]
    })
    t.diagnostic(JSON.stringify({ mode, sent, logs: remote.packs(), values }))
    assert.deepEqual(values, Array.from({ length: 3 }, () => [edited ? '另一台改过正文' : '第一块', undefined, 'blue']))
    if (unpublished) {
      for (const k of [kb, b.kb, c.kb]) assert.equal(plainText(k.get('other')!.content), '另一台的内容')
    }
    if (mode === '旧序号' || mode === '旧游标' || mode === '后继快照') assert.deepEqual(sent, [2])
    assert.ok(readOwnSeq(f.db) > (mode === '旧序号' ? 7 : 1))
    assert.equal(takeDirty(f.db).all, false)
    assert.deepEqual(pendingCounts(f.db), [0, 0])
  })
}

for (const size of [0, 201]) {
  test(`首拍重建库设置（${size} 块）首批送出搜索删除、保留他机新模式，续页不重发`, async (t) => {
    const state = () => libraryStateOf({ prefs: structuredClone(DEFAULT_PREFS), folded: {}, bodyFolded: {} })
    const a = state()
    a.savedSearches = [{ id: 's0', query: '写作' }]
    const blocks = Array.from({ length: size }, (_, i) => mkBlock(String(i), { created: 1, modified: 2 }))
    normalizeOrds(blocks)
    const f = initialSnapshot(t, new BlockStore(blocks), true, a)
    replaceFixture(f)
    const { remote, rootKey } = f
    f.db.exec(`create temp trigger fail_ack before update on ${DB_TABLES.syncState}
      when new.dirty_all = 0 begin select raise(abort, 'ack failed'); end;`)
    await assert.rejects(f.publish(), /failed/)
    f.reopen()
    const b = state()
    const second = device({ dev: 'dev-b', store: remote, rootKey, forest: new BlockStore([]), state: b })
    await second.engine.bootstrap()
    assert.deepEqual(b.savedSearches, a.savedSearches)
    await second.engine.deleteSnapshot(remote.snaps()[0]!)
    b.pageMode = 'document'
    assert.equal((await pushAll(second.engine, second.forest, () => second.clock.tick())).cells, 1)
    a.savedSearches = []
    if (size > 0) {
      const put = remote.put.bind(remote)
      remote.put = async (name, bytes) => {
        if (name.endsWith('000000000003')) throw new Error('page failed')
        await put(name, bytes)
      }
      await assert.rejects(retryFullSync(f), /page failed/)
      f.reopen()
      assert.equal(readOwnSeq(f.db), 2)
      assert.equal(takeDirty(f.db).all, true)
      remote.put = put
      assert.deepEqual(await retryFullSync(f), [4])
    } else {
      assert.equal((await retryFullSync(f)).length, 1)
    }
    const stateCells = remote.packs().filter((name) => name.startsWith('logs/dev-a/')).flatMap((name) => {
      const seq = Number(name.split('/').at(-1))
      const packet = open(deriveSubkeys(rootKey), 'pack', 1, remote.getSync(name)!, { dev: 'dev-a', seq })
      assert.ok(packet.ok)
      const { cells } = JSON.parse(new TextDecoder().decode(packet.plain)) as { cells: CellValue[] }
      return cells.filter((c) => c.key.startsWith('l:'))
    })
    const removed = stateCells.filter((c) => c.key === 'l:savedSearches:s0')
    assert.equal(removed.length, 1)
    assert.deepEqual(removed[0]!.value, { present: false })
    assert.equal(removed[0]!.v.seq, 2)
    assert.equal(removed[0]!.v.hlc.dev, 'dev-a')
    const modes = stateCells.filter((c) => c.key === 'l:pageMode')
    assert.equal(modes.length, 1)
    assert.deepEqual(modes[0]!.v, STATE_SNAPSHOT_FALLBACK_VERSION)
    assert.equal(takeDirty(f.db).all, false)
    assert.deepEqual(pendingCounts(f.db), [0, 0])
    await second.engine.pull()
    const c = state()
    const cold = device({ dev: 'dev-c', store: remote, rootKey, forest: new BlockStore([]), state: c })
    await cold.engine.bootstrap()
    for (const current of [a, b, c]) {
      assert.deepEqual(current.savedSearches, [])
      assert.equal(current.pageMode, 'document')
    }
  })
}

test('首拍重建发过一页后重开，后页清空与已移除块的孤儿属性都发出，最后才清暂存', async (t) => {
  const blocks = Array.from({ length: 402 }, (_, i) => ({
    ...mkBlock(String(i), { created: 1, modified: 2, props: { _icon: 'lucide:star' } }), id: 'item' + i,
  }))
  normalizeOrds(blocks)
  const f = initialSnapshot(t, new BlockStore(blocks), true)
  replaceFixture(f)
  const { remote, rootKey, forest } = f
  f.db.exec(`create temp trigger fail_ack before update on ${DB_TABLES.syncState}
    when new.dirty_all = 0 begin select raise(abort, 'ack failed'); end;`)
  await assert.rejects(f.publish(), /failed/)
  f.reopen()
  const reader = device({ dev: 'dev-b', store: remote, rootKey, forest: new BlockStore([]) })
  await reader.engine.bootstrap()
  await reader.engine.deleteSnapshot(remote.snaps()[0]!)
  new MemoryKb(forest).tx((tx) => tx.clearProp('item300', '_icon'))
  const ops: Op[] = [{ e: 'block', id: 'item401', op: 'exist', state: 'purged', at: 5 }]
  applyOps(forest.blocks, ops, forest.undoLookup())
  forest.apply(ops)
  f.db.prepare(`delete from ${DB_TABLES.block} where id = ?`).run('item401')
  const put = remote.put.bind(remote)
  remote.put = async (name, bytes) => {
    if (name.endsWith('000000000003')) throw new Error('page failed')
    await put(name, bytes)
  }
  await assert.rejects(retryFullSync(f), /page failed/)
  f.reopen()
  assert.equal(readOwnSeq(f.db), 2)
  assert.deepEqual(pendingCounts(f.db), [1, 2010])
  assert.equal(f.count(), 1000)
  assert.deepEqual(await f.engine().prepareFullPush(f.position()), { emptyRemote: false, fullAfter: 'item199' })
  remote.put = async (name, bytes) => {
    assert.deepEqual(pendingCounts(f.db), [1, 2010])
    await put(name, bytes)
  }
  assert.deepEqual(await retryFullSync(f), [1000, 5, 1])
  assert.deepEqual(pendingCounts(f.db), [0, 0])
  assert.equal(takeDirty(f.db).all, false)
  assert.equal(readOwnSeq(f.db), 5)
  await reader.engine.pull()
  assert.equal(reader.kb.get('item300')!.props?._icon, undefined)
  assert.equal(reader.kb.get('item401')!.props?._icon, undefined)
  const cold = device({ dev: 'dev-c', store: remote, rootKey, forest: new BlockStore([]) })
  await cold.engine.bootstrap()
  assert.equal(cold.kb.get('item300')!.props?._icon, undefined)
  assert.equal(cold.kb.get('item301')!.props?._icon, 'lucide:star')
  assert.equal(cold.forest.blocks.length, 401)
})

test('首拍重建第一页已上传、页确认失败，重开仍能发完首拍后的清空', async (t) => {
  const f = initialSnapshot(t, seed(), true)
  const kb = new MemoryKb(f.forest)
  kb.tx((tx) => tx.setProp('b1', '_icon', 'lucide:star'))
  replaceFixture(f)
  f.db.exec(`create temp trigger fail_ack before update on ${DB_TABLES.syncState}
    when new.dirty_all = 0 begin select raise(abort, 'ack failed'); end;`)
  await assert.rejects(f.publish(), /failed/)
  f.reopen()
  await f.remote.delete(f.remote.snaps()[0]!)
  kb.tx((tx) => tx.clearProp('b1', '_icon'))
  f.db.exec(`create temp trigger fail_page before insert on ${DB_TABLES.syncCellVersion}
    begin select raise(abort, 'page failed'); end;`)
  await assert.rejects(retryFullSync(f), /failed/)
  f.reopen()
  assert.equal(f.count(), 0)
  assert.deepEqual(pendingCounts(f.db), [1, 16])
  assert.deepEqual(f.remote.packs(), ['logs/dev-a/000000000002'])
  assert.deepEqual(await retryFullSync(f), [16])
  assert.equal(readOwnSeq(f.db), 3)
  assert.deepEqual(pendingCounts(f.db), [0, 0])
})

async function unconfirmedFirstSnapshot(t: TestContext, reopen = false, forest = seed()) {
  const f = initialSnapshot(t, forest, reopen)
  const kb = new MemoryKb(forest)
  if (kb.get('b1')) kb.tx((tx) => tx.setProp('b1', '_icon', 'lucide:star'))
  f.db.exec(`create temp trigger fail_ack before update on ${DB_TABLES.syncState}
    when new.dirty_all = 0 begin select raise(abort, 'ack failed'); end;`)
  await assert.rejects(f.publish(), /failed/)
  f.db.exec('drop trigger fail_ack')
  if (reopen) f.reopen()
  assert.equal(f.count(), 0)
  assert.equal(readOwnSeq(f.db), 0)
  assert.equal(takeDirty(f.db).all, true)
  const checkpoint = f.position()
  assert.ok(checkpoint && checkpoint !== 'b1', '已发布的首拍必须可与未开始、普通全量断点区分')
  return { ...f, kb, checkpoint }
}

for (const reopen of [false, true]) {
  test(`首拍已发布、本地确认失败，${reopen ? '关闭再开' : '同一连接'}重试只发清空和正文差异，第三端也能接上`, async (t) => {
    const { db, kb, forest, remote, rootKey, engine, checkpoint, count, position } = await unconfirmedFirstSnapshot(t, reopen)
    const b = device({ dev: 'dev-b', store: remote, rootKey, forest: new BlockStore([]) })
    await b.engine.bootstrap()
    assert.equal(b.kb.get('b1')?.props?._icon, 'lucide:star')
    kb.tx((tx) => {
      tx.clearProp('b1', '_icon')
      tx.patch('b1', (block) => writeBlockContent(block, textRuns('确认前的新正文')))
    })
    markDirty(db, ['b1'], 2)
    markSnapshotDirty(db, ['b1'], 2)
    const before = readDirtyState(db)
    const sender = engine()
    const { emptyRemote, fullAfter } = await sender.prepareFullPush(checkpoint)
    assert.equal(emptyRemote, false)
    assert.equal(fullAfter, '')
    assert.equal(position(), '')
    assert.equal(readOwnSeq(db), 1)
    assert.ok(count() > 0)
    assert.deepEqual(readDirtyState(db), { ...before, fullAfter: '' })
    assert.deepEqual(takeSnapshotRoots(db), ['b1'])
    assert.equal(kb.get('b1')?.props?._icon, undefined)
    assert.equal(plainText(kb.get('b1')!.content), '确认前的新正文')
    const clock = new HlcClock('dev-a', { wall: Date.now() + 1000, counter: 0 })
    const all = allEntries(forest)
    const sent: number[] = []
    const packs = await pushFullPass({
      order: async () => all.blockIds,
      readEntries: async (ids) => all.blocks.filter((entry) => ids.includes(entry.block.id)),
      beginFull: async () => assert.fail('恢复不能把扫描起点推进到首拍后编辑的水位'),
      orphanHashes: async () => ({ ids: [], rows: [] }),
      push: async (tick, input) => {
        const result = await sender.push(tick, input)
        sent.push(result.cells)
        return result
      },
    }, () => clock.tick(), fullAfter)
    assert.equal(packs, 1)
    assert.deepEqual(sent, [2, 0])
    assert.deepEqual(await remote.list('logs/'), ['logs/dev-a/000000000002'])
    assert.equal(remote.snaps().length, 1)
    assert.equal((await b.engine.pull()).packs, 1)
    const c = device({ dev: 'dev-c', store: remote, rootKey, forest: new BlockStore([]) })
    await c.engine.bootstrap()
    for (const k of [kb, b.kb, c.kb]) {
      assert.equal(k.get('b1')?.props?._icon, undefined)
      assert.equal(plainText(k.get('b1')!.content), '确认前的新正文')
    }
    assert.deepEqual(takeDirty(db), { all: false, fullAfter: null, watermark: 2, ids: ['b1'] })
    assert.equal((await pushAll(engine(), forest, () => clock.tick())).cells, 0)
  })
}

test('首拍清单 PUT 结果未知时补完整日志，普通分页断点不触发恢复', async (t) => {
  const f = initialSnapshot(t)
  replaceFixture(f)
  const { db, remote, publish, engine, position, count } = f
  const put = remote.put.bind(remote)
  remote.put = async (name, bytes) => {
    if (name.endsWith('/manifest')) {
      assert.ok(position())
      throw new Error('manifest failed')
    }
    assert.equal(position(), null)
    await put(name, bytes)
  }
  await assert.rejects(publish(), /manifest failed/)
  assert.ok(position())
  assert.equal(count(), 0)
  assert.deepEqual(await engine().prepareFullPush(position()), { emptyRemote: false, fullAfter: '' })
  assert.equal(readOwnSeq(db), 0)
  assert.equal(count(), 0)
  remote.put = put
  assert.deepEqual(await retryFullSync(f), [15])
  assert.equal(position(), null)
  assert.equal(readOwnSeq(db), 2)
  assert.deepEqual(pendingCounts(db), [0, 0])
  const gets = remote.getNames.length
  for (const fullAfter of [null, '', 'b1']) {
    assert.deepEqual(await engine().prepareFullPush(fullAfter), { emptyRemote: false, fullAfter })
  }
  assert.equal(remote.getNames.length, gets)
})

test('首拍清单确认失败后，坏片或缺片保留断点，补齐后可以再试', async (t) => {
  const { db, remote, engine, position, count } = await unconfirmedFirstSnapshot(t)
  const [segment] = await remote.list('segments/')
  const original = remote.getSync(segment!)!
  const before = readDirtyState(db)
  for (const damaged of [null, original.slice(0, 4)]) {
    if (damaged) await remote.put(segment!, damaged)
    else await remote.delete(segment!)
    await assert.rejects(engine().prepareFullPush(position()), /snapshot segment (missing|unreadable)/)
    assert.deepEqual(readDirtyState(db), before)
    assert.equal(readOwnSeq(db), 0)
    assert.equal(count(), 0)
  }
  await remote.put(segment!, original)
  await engine().prepareFullPush(position())
  assert.equal(readOwnSeq(db), 1)
  assert.ok(count() > 0)
})

test('全量断点只认自己的未确认首拍，重置、旧清单、已发日志、已记版本都不读分片', async (t) => {
  for (const mode of ['reset', 'paged', 'foreign', 'same-name', 'manual', 'log', 'version', 'cursor', 'seq']) {
    const { db, remote, engine, rootKey, count, position, book } = await unconfirmedFirstSnapshot(t)
    if (mode === 'reset') clearBookkeeping(db)
    if (mode === 'paged') beginFull(db)
    if (mode === 'log') await remote.put('logs/dev-a/000000000001', new Uint8Array([1]))
    if (mode === 'seq') writeOwnSeq(db, 2)
    if (mode === 'cursor') writeStartCursors(db, { 'dev-b': 1 })
    if (mode === 'version') {
      await book.flush({ packs: [], versions: [], valueHashes: [{ key: 'b:b1#p:_icon', hash: 'fresh' }] })
    }
    if (mode === 'foreign' || mode === 'same-name' || mode === 'manual') {
      await remote.delete(remote.snaps()[0]!)
      const d = device({ dev: mode === 'foreign' ? 'dev-b' : 'dev-a', store: remote, rootKey, forest: seed(), now: () => 1000 })
      await d.engine.snapshot(mode === 'manual' ? { label: '手工' } : {})
    }
    const before = readDirtyState(db)
    const n = count()
    remote.getNames.length = 0
    const result = await engine().prepareFullPush(position())
    assert.equal(result.emptyRemote, false, mode)
    assert.equal(result.fullAfter, mode === 'paged' || mode === 'foreign' ? '' : null, mode)
    if (mode === 'reset' || mode === 'paged') assert.deepEqual(pendingCounts(db), [0, 0])
    assert.deepEqual(readDirtyState(db), before, mode)
    assert.equal(count(), n, mode)
    assert.equal(readOwnSeq(db), mode === 'seq' ? 2 : 0, mode)
    assert.equal(remote.getNames.some((name) => name.startsWith('segments/')), false, mode)
  }
})

test('全量断点恢复事务最后一步失败、恢复中重置均不可误确认', async (t) => {
  for (const reset of [false, true]) {
    const { db, remote, engine, count, position } = await unconfirmedFirstSnapshot(t)
    const before = readDirtyState(db)
    if (reset) {
      const get = remote.get.bind(remote)
      remote.get = async (name) => {
        if (name.startsWith('segments/')) clearBookkeeping(db)
        return get(name)
      }
    } else {
      db.exec(`create temp trigger fail_recovery before update on ${DB_TABLES.syncState}
        when new.full_after = '' begin select raise(abort, 'recovery failed'); end;`)
    }
    await assert.rejects(engine().prepareFullPush(position()), /failed/)
    assert.equal(db.isTransaction, false)
    assert.equal(count(), 0)
    assert.equal(readOwnSeq(db), 0)
    assert.deepEqual(readDirtyState(db), reset ? { ...before, fullAfter: null, logBytes: 0 } : before)
    if (!reset) {
      db.exec('drop trigger fail_recovery')
      await engine().prepareFullPush(position())
      assert.equal(readOwnSeq(db), 1)
      assert.ok(count() > 0)
    }
  }
})

test('首拍万块重开按窗恢复，后窗失败不采纳前窗，不重新上传', async (t) => {
  const rows = Array.from({ length: 10_000 }, (_, i) => mkBlock('x'.repeat(512) + i, {
    created: 1, modified: 2, props: { _icon: 'lucide:star' },
  }))
  const roots = rows.slice(0, 1)
  roots[0]!.children = rows.slice(1)
  normalizeOrds(roots)
  const { db, engine, remote, rootKey, batches, count, position } = await unconfirmedFirstSnapshot(t, true, new BlockStore(roots))
  const puts = remote.puts
  const get = remote.get.bind(remote)
  const m = manifestOf(remote, rootKey, remote.snaps()[0]!)
  const segments = m.roots.flatMap((r) => r.p)
  assert.ok(segments.slice(0, -1).reduce((bytes, part) => bytes + part.z, 0) > 8 * 1024 * 1024)
  assert.deepEqual(pendingCounts(db), [1, 50_000])
  const pages = db.prepare('pragma page_count').get()!.page_count
  const pageSize = db.prepare('pragma page_size').get()!.page_size
  const stagedBytes = Number(pages) * Number(pageSize)
  assert.equal(batches.reduce((n, batch) => n + batch, 0), 50_000)
  assert.ok(Math.max(...batches) <= 4096)
  const originalBatches = batches.length
  remote.get = async (name) => {
    assert.equal(db.isTransaction, false)
    if (name === 'segments/' + segments.at(-1)!.n) return undefined
    return get(name)
  }
  await assert.rejects(engine().prepareFullPush(position()), /snapshot segment missing/)
  assert.deepEqual(pendingCounts(db), [1, 50_000])
  assert.equal(readOwnSeq(db), 0)
  assert.equal(count(), 0)
  remote.get = get
  await engine().prepareFullPush(position())
  assert.equal(count(), 50_000)
  assert.deepEqual(pendingCounts(db), [0, 0])
  assert.equal(readOwnSeq(db), 1)
  assert.equal(remote.puts, puts)
  assert.equal(batches.length, originalBatches, '重开不必重新暂存格')
  t.diagnostic(`10000 blocks, 50000 recovered cells, ${batches.length} batches, max ${Math.max(...batches)}, db ${stagedBytes} bytes, no PUT`)
})

test('全量断点重置后只避开本机旧快照的序号，保留更高本地位置，跨序号的包仍能接收', async (t) => {
  for (const [writer, ownSeq, expected] of [['dev-a', 0, 4], ['dev-a', 6, 7], ['dev-other', 0, 1]] as const) {
    const { db, engine, forest, remote, rootKey, count } = initialSnapshot(t)
    const old = device({ dev: writer, store: remote, rootKey, forest: seed() })
    for (let i = 0; i < 3; i++) await old.engine.snapshot({ label: '旧快照' })
    const reader = device({ dev: 'dev-c', store: remote, rootKey, forest: new BlockStore([]) })
    await reader.engine.bootstrap()
    if (ownSeq) writeOwnSeq(db, ownSeq)
    const sender = engine()
    const list = remote.list.bind(remote)
    const prefixes = remote.listPrefixes.bind(remote)
    const calls: string[] = []
    remote.list = async (prefix, opts) => {
      calls.push(prefix)
      return list(prefix, opts)
    }
    remote.listPrefixes = async (prefix) => {
      calls.push(prefix)
      return prefixes(prefix)
    }
    remote.getNames.length = 0
    assert.deepEqual(await sender.prepareFullPush(null), { emptyRemote: false, fullAfter: null })
    assert.deepEqual(calls.sort(), ['logs/', 'snapshots/'])
    assert.deepEqual(remote.getNames, [])
    assert.equal(readOwnSeq(db), ownSeq)
    assert.equal(count(), 0)
    new MemoryKb(forest).tx((tx) => tx.patch('b1', (b) => writeBlockContent(b, textRuns('重新同步'))))
    const clock = new HlcClock('dev-a', { wall: Date.now() + 1000, counter: 0 })
    assert.equal((await pushAll(sender, forest, () => clock.tick())).seq, expected)
    assert.equal(readOwnSeq(db), expected)
    const pulled = await reader.engine.pull()
    assert.equal(pulled.packs, 1)
    assert.deepEqual(pulled.waiting, [])
    assert.equal(plainText(reader.kb.get('b1')!.content), '重新同步')
  }
})

test('直接首拍后只有被清空的属性发格，接收端和冷启动端都能看见清空', async (t) => {
  const { forest, remote, rootKey, book, batches, engine, publish, count } = initialSnapshot(t)
  const kb = new MemoryKb(forest)
  kb.tx((tx) => tx.setProp('b1', '_icon', 'lucide:star'))
  const first = await publish()
  assert.equal(count(), first.cells)
  assert.equal((await book.versionsOf(['b:b1#p:_icon'])).get('b:b1#p:_icon')?.hlc.wall, kb.get('b1')!.modified)
  const clock = new HlcClock('dev-a', { wall: 0, counter: 0 })
  const push = () => pushAll(engine(), forest, () => clock.tick())
  assert.equal((await push()).cells, 0)
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: new BlockStore([]) })
  await b.engine.bootstrap()
  assert.equal(b.kb.get('b1')?.props?._icon, 'lucide:star')
  kb.tx((tx) => tx.clearProp('b1', '_icon'))
  assert.equal((await push()).cells, 1)
  await b.engine.pull()
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: new BlockStore([]) })
  await c.engine.bootstrap()
  for (const d of [b, c]) {
    assert.equal(plainText(d.kb.get('b1')!.content), '第一块')
    assert.equal(d.kb.get('b1')?.props?._icon, undefined)
  }
  const before = batches.length
  await engine().snapshot()
  assert.equal(batches.length, before, '常规快照不重做首拍暂存')
})

test('直接首拍按格数封顶暂存，空库、百块与万块都只在清单发布后确认', async (t) => {
  for (const n of [0, 100, 10_000]) {
    const rows = Array.from({ length: n }, (_, i) => mkBlock(String(i), { created: 1, modified: 2, props: { _icon: 'lucide:star' } }))
    const roots = rows.slice(0, 1)
    if (n) roots[0]!.children = rows.slice(1)
    normalizeOrds(roots)
    const { batches, remote, db, publish, count } = initialSnapshot(t, new BlockStore(roots))
    const put = remote.put.bind(remote)
    remote.put = async (name, bytes) => {
      assert.equal(db.isTransaction, false)
      assert.equal(count(), 0)
      assert.equal(takeDirty(db).all, true)
      await put(name, bytes)
    }
    const first = await publish()
    assert.equal(first.cells, n * 5)
    assert.equal(count(), first.cells)
    assert.equal(takeDirty(db).all, false)
    assert.equal(readOwnSeq(db), 1)
    assert.equal(batches.reduce((sum, x) => sum + x, 0), first.cells)
    assert.ok(batches.length >= 1 && Math.max(...batches) <= 4096)
    assert.equal(remote.getNames.length, 0)
    t.diagnostic(`${n} blocks, ${first.cells} cells, ${batches.length} batches, max ${Math.max(...batches)}`)
  }
})

test('直接首拍分片、清单或最终确认失败，不采纳半份簿记；重试仅采纳新一轮', async (t) => {
  for (const failAt of ['segment', 'manifest', 'commit']) {
    const f = initialSnapshot(t)
    replaceFixture(f)
    const { db, forest, remote, publish, count, book } = f
    const put = remote.put.bind(remote)
    remote.put = async (name, bytes) => {
      if (failAt === 'segment' && name.startsWith('segments/')) throw new Error('segment failed')
      if (failAt === 'manifest' && name.endsWith('/manifest')) throw new Error('manifest failed')
      await put(name, bytes)
    }
    if (failAt === 'commit') {
      db.exec(`create temp trigger fail_ack before update on ${DB_TABLES.syncState}
        when new.dirty_all = 0 begin select raise(abort, 'ack failed'); end;`)
    }
    await assert.rejects(publish(), /failed/)
    assert.equal(count(), 0)
    assert.equal(readOwnSeq(db), 0)
    assert.equal(takeDirty(db).all, true)
    assert.equal(db.isTransaction, false)
    if (failAt === 'commit') {
      assert.equal((await remote.list('snapshots/')).length, 1)
      db.exec('drop trigger fail_ack')
    }
    await book.flush({ packs: [], versions: [], valueHashes: [], logBytes: 12 })
    assert.equal(count(), 0, '普通提交不可采纳遗留暂存')
    remote.put = put
    new MemoryKb(forest).tx((tx) => tx.setProp('b1', '_fill', 'blue'))
    const sent = await retryFullSync(f)
    assert.deepEqual(sent, failAt === 'segment' ? [] : failAt === 'manifest' ? [16] : [1])
    assert.equal(count(), 16)
    assert.ok((await book.hashesOfBlocks(['b1'])).has('b:b1#p:_fill'))
    assert.equal(readOwnSeq(db), failAt === 'segment' ? 1 : 2)
    assert.equal(takeDirty(db).all, false)
    assert.deepEqual(pendingCounts(db), [0, 0])
  }
})

test('直接首拍发布后本地确认失败，同一引擎重试不得覆盖已发布的清单', async (t) => {
  const { db, engine, forest, remote, rootKey, count } = initialSnapshot(t)
  const sender = engine()
  const publish = () => sender.snapshot({ ack: { dirtySeq: takeDirty(db).watermark, finishFull: true } })
  db.exec(`create temp trigger fail_ack before update on ${DB_TABLES.syncState}
    when new.dirty_all = 0 begin select raise(abort, 'ack failed'); end;`)
  await assert.rejects(publish(), /failed/)
  const [first] = await remote.list('snapshots/')
  assert.deepEqual(parseManifestName(first!), { dev: 'dev-a', seq: 1 })
  const original = await remote.get(first!)
  db.exec('drop trigger fail_ack')
  await sender.commit()
  assert.equal(readOwnSeq(db), 0)
  assert.equal(count(), 0)
  new MemoryKb(forest).tx((tx) => tx.patch('b1', (block) => writeBlockContent(block, textRuns('重试前的新正文'))))
  const next = await publish()
  assert.deepEqual(parseManifestName(next.name), { dev: 'dev-a', seq: 2 })
  assert.equal(readOwnSeq(db), 2)
  assert.deepEqual(await remote.get(first!), original)
  for (const [name, text] of [[first!, '第一块'], [next.name, '重试前的新正文']] as const) {
    const reader = device({ dev: 'reader', store: remote, rootKey, forest: new BlockStore([]) })
    await reader.engine.bootstrap({ name, tail: false })
    assert.equal(plainText(reader.kb.get('b1')!.content), text)
  }
})

test('直接首拍上传期间又编辑，仍须保留新脏行并能增量补发', async (t) => {
  const { db, forest, remote, publish, engine } = initialSnapshot(t)
  const put = remote.put.bind(remote)
  remote.put = async (name, bytes) => {
    if (name.endsWith('/manifest')) {
      new MemoryKb(forest).tx((tx) => tx.setProp('b1', '_fill', 'blue'))
      markDirty(db, ['b1'], 2)
      markSnapshotDirty(db, ['b1'], 2)
    }
    await put(name, bytes)
  }
  await publish()
  assert.deepEqual(takeDirty(db).ids, ['b1'])
  assert.deepEqual(takeSnapshotRoots(db), ['b1'])
  const clock = new HlcClock('dev-a', { wall: 0, counter: 0 })
  assert.equal((await pushAll(engine(), forest, () => clock.tick())).cells, 1)
})

test('直接首拍未给出脏行水位时保留未确认的根和脏行', async (t) => {
  const { db, engine } = initialSnapshot(t)
  markSnapshotDirty(db, ['b1'], 1)
  await engine().snapshot({ ack: { finishFull: true } })
  assert.deepEqual(takeDirty(db).ids, ['b1'])
  assert.deepEqual(takeSnapshotRoots(db), ['b1'])
})

test('基线暂存断线、错批或缺行不能确认，正常完成后也不能重复采纳', async (t) => {
  const a = initialSnapshot(t)
  const b = initialSnapshot(t)
  const delta = { packs: [], versions: [], valueHashes: [] }
  const row = { key: 'b:b1#content', v: { hlc: { dev: '', wall: 3, counter: 0 }, seq: 0 }, hash: 'test' }
  const stage = { kind: 'stage', token: 'first', offset: 0, rows: [row] } as const
  const adopt = { kind: 'adopt', token: 'first', offset: 1 } as const
  const commit = { ...delta, baseline: adopt, snapshotDone: true, finishFull: true, ownSeq: 1, dirtyAck: 1 }
  await a.book.flush({ ...delta, baseline: stage })
  await assert.rejects(b.book.flush(commit), /failed/)
  await assert.rejects(a.book.flush({ ...delta, baseline: { ...stage, offset: 2 } }), /failed/)
  await assert.rejects(a.book.flush({ ...commit, baseline: { ...adopt, token: 'other' } }), /failed/)
  await assert.rejects(a.book.flush({ ...commit, baseline: { ...adopt, offset: 2 } }), /failed/)
  assert.equal(a.count(), 0)
  assert.equal(takeDirty(a.db).all, true)
  await a.book.flush(commit)
  assert.equal(a.count(), 1)
  await assert.rejects(a.book.flush(commit), /failed/)
})

test('快照：分片全部上传完才写 manifest（manifest 是提交记录）', async () => {
  /**
   * 判据：manifest 引用的分片必须已经在远端。否则冷启动会读到一个
   * 「manifest 在、分片缺」的半份快照——那正是 `bootstrap` 要抛错挡掉的形状。
   *
   * 构建改成「先攒、后并发传」之后，这条顺序靠的是 `flushSegments()` 在
   * 写 manifest 之前被调用；改掉那一行不会让任何行为测试变红，只会让崩溃窗口回来。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })
  await a.engine.snapshot()

  const order = remote.putOrder
  const manifestAt = order.findIndex((n) => n.endsWith('/manifest'))
  assert.ok(manifestAt >= 0, '必须写了 manifest')
  const segmentPuts = order.filter((n) => n.startsWith('segments/'))
  assert.ok(segmentPuts.length > 0, '必须有分片')
  assert.equal(manifestAt, order.length - 1, 'manifest 必须是最后一次写入（它提交了前面那些分片）')
  assert.ok(
    order.slice(0, manifestAt).every((n) => n.startsWith('segments/')),
    'manifest 之前只该有分片写入',
  )
})

test('bootstrap：分片缺失时整轮失败，且不留下半份快照的游标', async () => {
  /**
   * 「半份快照不是基线」这句注释需要一个断言。判据是**游标**：
   * 分片 2 缺失 ⇒ 抛错；此时若 manifest 的 `cur` 已写进簿记，下一轮 pull 会跳过
   * 它覆盖的旧包，而那些格有一半从没应用过 ⇒ 永久缺内容。
   *
   * 安全的方向是：先全部应用完、落盘、**再**写游标。这条测试钉住「失败时游标没动」。
   *
   * ⚠️ **它钉不住「先 commit 再 flush」那种顺序回归**：夹具的 `flush` 永远成功，
   * 顺序颠倒后游标照样在 `commit` 时写进去、测试照样绿。要钉住顺序需要「可失败的
   * flush 夹具」——那是另一个单元（`pull` 那条路径有同样的保护，也同样缺测）。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })
  await a.engine.snapshot({ segmentBlocks: 2 })
  const manifest = manifestOf(remote, rootKey, remote.snaps()[0]!)
  assert.ok(manifest.roots.reduce((n, r) => n + r.p.length, 0) >= 2, '需要至少两个分片才能制造「半份」')
  // 删掉第二个分片
  const segs = manifest.roots.flatMap((r) => r.p.map((x) => x.n))
  await remote.delete(`segments/${segs[1]}`)

  const coldForest = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: coldForest })
  await assert.rejects(() => c.engine.bootstrap(), /segment missing/)
  /**
   * 游标不能推进：manifest 的 `cur` 一旦写进簿记，下一轮 pull 会跳过它覆盖的旧包，
   * 而这一轮的格只应用了一半 ⇒ 永久缺内容。这里直接问簿记的起始游标。
   */
  const snap = await c.book.load()
  assert.equal(snap.cursors()['dev-a'] ?? 0, 0, '失败时 manifest.cur 不能写进簿记')
})

test('bootstrap：落盘失败时游标不推进（顺序保护的真正断言）', async () => {
  /**
   * 这是上一条测试钉不住的那一格：夹具的 `flush` 可以失败。
   *
   * 判据：快照的全部格**应用完但没落盘**时，manifest 的 `cur` 不能写进簿记。
   * 反过来的顺序（先写游标再落盘）在这里会红——因为游标已写、而格没落盘，
   * 下一轮 pull 会跳过那些包 ⇒ 永久缺内容。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })
  // 先推一个包，让 manifest 的 `cur` 非空——空 cur 写进去等于没写，测不出顺序
  a.kb.tx((tx) => tx.patch('b1', (b) => writeBlockContent(b, textRuns('游标要有值'))))
  await pushAll(a.engine, a.forest, () => ({ wall: 100, counter: 0, dev: 'dev-a' }))
  await a.engine.snapshot()

  const coldForest = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: coldForest })
  c.lib.failFlush = true
  c.lib.failFlushAfter = 0 // 快照落盘那次（第一处 flush）就失败
  await assert.rejects(() => c.engine.bootstrap(), /local save failed/)
  const snap = await c.book.load()
  assert.equal(snap.cursors()['dev-a'] ?? 0, 0, '落盘失败 ⇒ manifest.cur 不能写进簿记')
})

test('bootstrap({ name })：从**指定的**那份 manifest 恢复，不回退到最新', async () => {
  let now = 1000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA, now: () => now })

  const at1 = forestFingerprint(forestA.blocks)
  const first = await a.engine.snapshot()

  now += 10_000
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('快照之后'))))
  const second = await a.engine.snapshot()
  assert.notEqual(first.name, second.name)

  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC, now: () => now })
  const r = await c.engine.bootstrap({ name: first.name })
  assert.equal(r.snapshot, true)
  assert.equal(forestFingerprint(forestC.blocks), at1, '恢复的是选中的那一刻，不是最新')

  const forestD = new BlockStore([])
  const d = device({ dev: 'dev-d', store: remote, rootKey, forest: forestD, now: () => now })
  await assert.rejects(() => d.engine.bootstrap({ name: 'snapshots/dev-a/000000000099/manifest' }), /not found/)
})

test('pull：按游标 start-after 列举 —— 已应用过的包不再 GET', async () => {
  let now = 1000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA, now: () => now })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB, now: () => now })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('一'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  await b.engine.pull()
  assert.equal(forestFingerprint(forestB.blocks), forestFingerprint(forestA.blocks))

  // 第二轮：B 的游标已经到那个包 ⇒ 一个包都不该 GET
  remote.getNames.length = 0
  const again = await b.engine.pull()
  assert.equal(again.packs, 0)
  assert.equal(remote.getNames.filter((n) => n.startsWith('logs/')).length, 0, '游标之后的包才可读')

  // A 再写一包：B 只拉这一包
  now += 10
  a.kb.tx((tx) => tx.patch('b2', (blk) => writeBlockContent(blk, textRuns('二'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  remote.getNames.length = 0
  const third = await b.engine.pull()
  assert.equal(third.packs, 1)
  assert.equal(remote.getNames.filter((n) => n.startsWith('logs/')).length, 1, '只 GET 新增的那一个包')
})

test('恢复之后的首推不重传整库：快照格的哈希已在簿记里', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('基线'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  await a.engine.snapshot()
  for (const n of remote.packs()) await remote.delete(n)

  // 恢复：新库从快照重建（fork 出来的新写入者）
  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC })
  await c.engine.bootstrap()

  /**
   * **判据**：把整库当脏块推一遍，一个格都不该重发。
   * 快照分片应用时每格都记了值哈希；若漏记，恢复一个 1M 库就会把整库重传一遍。
   */
  const putsBefore = remote.puts
  const pushed = await pushAll(c.engine, c.forest, () => c.clock.tick())
  assert.equal(pushed.pushed, false, '恢复后首推不该产生新包（哈希已覆盖全部格）')
  assert.equal(remote.puts, putsBefore, '一个对象都不该上传')
})

test('expiredSnapshots：手动命名永久；每设备留最近 N 份；宽限期内不动', () => {
  const now = 1_000_000
  const name = (dev: string, seq: number) => `snapshots/${dev}/${String(seq).padStart(12, '0')}/manifest`
  const snaps = [
    { name: name('dev-a', 1), at: now - 90_000, label: null },
    { name: name('dev-a', 2), at: now - 60_000, label: null },
    { name: name('dev-a', 3), at: now - 30_000, label: null }, // 最新
    { name: name('dev-b', 1), at: now - 80_000, label: null }, // 别的设备，各自算
    { name: name('dev-c', 1), at: now - 100_000, label: '发布前' }, // 手动 ⇒ 永久
  ]
  const doomed = expiredSnapshots(snaps, { now, keepPerDevice: 2, graceMs: 0 })
  assert.ok(!doomed.includes(name('dev-a', 3)), '最新一份留')
  assert.ok(!doomed.includes(name('dev-a', 2)), '第二新留（keep 2）')
  assert.equal(doomed.includes(name('dev-a', 1)), true, '第三新删')
  assert.equal(doomed.includes(name('dev-b', 1)), false, '别的设备各自算额度，它只有一份')
  assert.equal(doomed.includes(name('dev-c', 1)), false, '手动命名永不删')
})

test('expiredSnapshots：宽限期挡住「刚写的」', () => {
  const now = 1_000_000
  const name = (seq: number) => `snapshots/dev-a/${String(seq).padStart(12, '0')}/manifest`
  const three = [
    { name: name(1), at: now - 3000, label: null },
    { name: name(2), at: now - 2000, label: null },
    { name: name(3), at: now - 1000, label: null },
  ]
  assert.deepEqual(
    expiredSnapshots(three, { now, keepPerDevice: 1, graceMs: 60_000 }),
    [],
    '宽限期 1 分钟内都不删（对端可能正在读）',
  )
  assert.deepEqual(
    expiredSnapshots(three, { now, keepPerDevice: 1, graceMs: 0 }),
    [name(2), name(1)],
    '过了宽限期，超出的两份可删（新 → 旧）',
  )
})

test('collect：连拍多份后 manifest 与分片都真的收敛（不是只删孤儿）', async () => {
  /**
   * 这条钉的是「GC 不是死代码」：manifest 是唯一对象、每份都引用自己的分片，
   * 所以只删「不被引用的分片」永远删不掉东西。必须先按保留期删 manifest。
   */
  let now = 1_000_000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed(), now: () => now })
  for (let i = 0; i < 6; i++) {
    now += 1000
    a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns(`第 ${i} 版`))))
    a.book.setSnapshotDirty(['b1'])
    await a.engine.snapshot()
  }
  const manifestsBefore = remote.names().filter((n) => n.startsWith('snapshots/')).length
  const segmentsBefore = remote.names().filter((n) => n.startsWith('segments/')).length
  assert.equal(manifestsBefore, 6, '六份自动快照')
  // 只有 b1 那个 root 在变：另两个 root 的分片内容不变、名字相同 ⇒ 六份快照共用一个
  assert.ok(segmentsBefore > 3, `六份快照累积了分片（${segmentsBefore}），旧版本没被回收`)

  // 同一天、额度 1 ⇒ 留最新一份，其余可删（宽限期 0）
  const r = await a.engine.collect({ graceMs: 0, keepPerDevice: 1 })
  assert.equal(r.expired.length, 5, '五份旧 manifest 过期')
  assert.equal(remote.names().filter((n) => n.startsWith('snapshots/')).length, 1, 'manifest 收敛到 1')
  const segmentsAfter = remote.names().filter((n) => n.startsWith('segments/')).length
  assert.equal(segmentsAfter, 3, '只剩最新那份的 3 个分片（3 个 root 各一个）')
  assert.ok(segmentsAfter < segmentsBefore, `分片必须真的减少（${segmentsBefore} → ${segmentsAfter}）`)
})

test('collect：删掉不可达且过宽限期的分片，引用中的与太新的一律留', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  let now = 1_000_000
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed(), now: () => now })
  const first = await a.engine.snapshot()
  const firstSegs = new Set(remote.names().filter((n) => n.startsWith('segments/')))
  assert.ok(firstSegs.size > 0)
  assert.ok(first.segments > 0, '首份快照必须写出分片')

  // 改一块 → 新快照，产生孤儿分片（旧版本那份不再被引用）
  now += 10_000
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('改过'))))
  a.book.setSnapshotDirty(['b1'])
  const second = await a.engine.snapshot()
  const afterSecond = new Set(remote.names().filter((n) => n.startsWith('segments/')))
  assert.ok(second.segments > 0, '第二份快照也要写分片')
  // 第一份快照的分片仍在：它自己的 manifest 还引用它们
  assert.ok([...firstSegs].every((n) => afterSecond.has(n)), '第一份快照的分片仍被它引用')

  // 造一个真正的孤儿：直接 PUT 一个没人引用的分片，时间设为「刚刚」（引擎的 now 也是 now）
  await remote.put('segments/deadbeef', new TextEncoder().encode('x'))
  remote.setTime('segments/deadbeef', now)

  // 宽限期很大 ⇒ 太新，什么都不删
  const noop = await a.engine.collect({ graceMs: 10 * 60 * 1000 })
  assert.deepEqual(noop.segments, [], '宽限期内不删分片')
  assert.ok(remote.names().includes('segments/deadbeef'), '孤儿还在')

  // 宽限期 0 ⇒ 孤儿被删；被引用的分片一个不动
  const r = await a.engine.collect({ graceMs: 0 })
  assert.ok(r.segments.includes('segments/deadbeef'), '孤儿被删')
  assert.equal(remote.names().includes('segments/deadbeef'), false)
  for (const n of afterSecond) assert.ok(remote.names().includes(n), `引用中的分片必须留：${n}`)
})

test('collect：保留量按设备各算 —— 两台设备连拍后各留 2 份，谁都不被对方挤掉', async () => {
  /**
   * 判据是「每设备留 N 份」而不是「全局留 N 份」：快照按设备分目录，冷启动与增量
   * 复用基只读本设备最新那份；按全局算会让一台勤快的设备把另一台的基线全挤掉。
   */
  let now = 1_000_000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed(), now: () => now })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: seed(), now: () => now })
  for (let i = 0; i < 6; i++) {
    now += 10_000
    a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns(`A${i}`))))
    a.book.setSnapshotDirty(['b1'])
    await a.engine.snapshot()
    now += 10_000
    b.kb.tx((tx) => tx.patch('b2', (blk) => writeBlockContent(blk, textRuns(`B${i}`))))
    b.book.setSnapshotDirty(['b2'])
    await b.engine.snapshot()
  }
  const count = (prefix: string) => remote.names().filter((n) => n.startsWith(prefix)).length
  assert.equal(count('snapshots/'), 12, '两台设备各 6 份')

  const r = await a.engine.collect({ graceMs: 0, keepPerDevice: 2 })
  assert.equal(r.expired.length, 8, '每台设备各删 4 份')
  assert.equal(count('snapshots/'), 4, '两台设备各留 2 份')
  // 每台设备的最新一份都还在 ⇒ 谁的冷启动基线与增量复用都没丢
  for (const dev of ['dev-a', 'dev-b']) {
    const names = remote.names().filter((n) => n.startsWith(`snapshots/${dev}/`))
    assert.ok(names.some((n) => n.includes('000000000006')), `${dev} 的最新一份必须留着`)
  }
  assert.ok(count('segments/') > 0, '分片没被清空（引用集还在）')
})

test('deleteSnapshot：只删 manifest，分片与其它快照不受影响', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })

  const first = await a.engine.snapshot()
  const segmentsBefore = remote.names().filter((n) => n.startsWith('segments/'))
  assert.ok(segmentsBefore.length > 0, '快照确实写了分片（否则下面的断言是空的）')
  await a.engine.deleteSnapshot(first.name)
  assert.equal(remote.snaps().includes(first.name), false, 'manifest 被删')
  assert.deepEqual(
    remote.names().filter((n) => n.startsWith('segments/')),
    segmentsBefore,
    '分片一个都不删（别的快照可能引用同一份；可达集 GC 才收得干净）',
  )
  assert.deepEqual(await a.engine.snapshots(), [], '列表里不再出现它')

  // 名字不是 manifest ⇒ 拒绝（调用方的名字来自列表，走到这里就是 bug）
  await assert.rejects(() => a.engine.deleteSnapshot('logs/dev-a/000000000001'), /not a snapshot manifest/)
})

/* ------------------------------------------------------------ 日志有缺口 */

/** A 改一块并推出去（一次一个包） */
async function editAndPush(d: ReturnType<typeof device>, id: string, text: string): Promise<void> {
  d.kb.tx((tx) => tx.patch(id, (blk) => writeBlockContent(blk, textRuns(text))))
  await pushAll(d.engine, d.forest, () => d.clock.tick())
}

test('缺口：长时间没开的设备回来，被快照替掉的那段也要补上', async () => {
  let now = 1000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed(), now: () => now })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: seed(), now: () => now })
  await editAndPush(a, 'b1', '第一版')
  await b.engine.pull()

  // B 关机。A 继续写了两包，拍快照，过宽限期把旧包删掉，再写一包
  await editAndPush(a, 'b1', 'B 没见过的一版')
  await editAndPush(a, 'b2', 'B 也没见过')
  await a.engine.snapshot()
  now += 20_000
  assert.ok((await a.engine.collect({ graceMs: 10_000 })).deleted.length > 0)
  await editAndPush(a, 'tag1', '最后一包')

  await b.engine.pull()
  assert.equal(forestFingerprint(b.forest.blocks), forestFingerprint(a.forest.blocks))
})

test('缺口：网盘把后写的包先送到时，等前一包到了再一起应用', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: seed() })
  await editAndPush(a, 'b1', '第一包')
  await editAndPush(a, 'b2', '第二包')
  await editAndPush(a, 'tag1', '第三包')
  const late = remote.packs()[1]!
  const bytes = remote.getSync(late)!
  await remote.delete(late)

  const first = await b.engine.pull()
  assert.equal(first.packs, 1, '只应用缺口之前的')
  assert.deepEqual(first.waiting, ['dev-a'], '说得出在等谁')

  // 到了一半（网盘的占位文件／写了一半）也不算到
  await remote.put(late, bytes.subarray(0, 40))
  assert.equal((await b.engine.pull()).packs, 0)

  await remote.put(late, bytes)
  const second = await b.engine.pull()
  assert.equal(second.packs, 2)
  assert.deepEqual(second.waiting, [])
  assert.equal(forestFingerprint(b.forest.blocks), forestFingerprint(a.forest.blocks))
})

test('缺口：对端明说没有更早的包（prev=0）时，序号跳号不当作缺口', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const book = new MemoryBook()
  book.setOwn(4)
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed(), book })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: seed() })
  await editAndPush(a, 'b1', '新桶首包')
  const pack = remote.packs()[0]!
  assert.ok(pack.endsWith('000000000005'), `前置：包序号应跳号：${pack}`)
  const r = await b.engine.pull()
  assert.deepEqual(r.waiting, [])
  assert.equal(r.packs, 1)
  assert.equal(plainText(b.forest.blocks.find((x) => x.id === 'b1')!.content), '新桶首包')
})

test('缺口：快照补一台设备时，另一台设备迟到的缺口不能被连带跳过', async () => {
  let now = 1000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed(), now: () => now })
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: seed(), now: () => now })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: seed(), now: () => now })
  await editAndPush(a, 'b1', 'A-1')
  await editAndPush(c, 'b2', 'C-1')
  await b.engine.pull()

  // A 连续写一包、拍快照、截断旧包，再写一包：B 的 A 游标落后，只能靠快照补
  await editAndPush(a, 'b1', 'A-2')
  await a.engine.snapshot()
  now += 20_000
  assert.ok((await a.engine.collect({ graceMs: 10_000 })).deleted.length > 0)
  await editAndPush(a, 'b1', 'A-3')

  // C 连写两包，扣住中间的包 2：B 只见过 C 的包 1
  await editAndPush(c, 'b2', 'C-2')
  await editAndPush(c, 'b2', 'C-3')
  const held = remote.packs().find((n) => n.startsWith('logs/dev-c/') && n.endsWith('000000000002'))!
  const heldBytes = remote.getSync(held)!
  await remote.delete(held)

  const r = await b.engine.pull()
  assert.ok(r.waiting.includes('dev-c'), `另一台设备仍应在等迟到缺口：${JSON.stringify(r.waiting)}`)
  assert.equal(plainText(b.forest.blocks.find((x) => x.id === 'b2')!.content), 'C-1', '缺口没补齐前不该应用 C-3')

  await remote.put(held, heldBytes)
  await b.engine.pull()
  assert.equal(plainText(b.forest.blocks.find((x) => x.id === 'b2')!.content), 'C-3')
  assert.equal(plainText(b.forest.blocks.find((x) => x.id === 'b1')!.content), 'A-3')
})

test('缺口：拍快照占掉的序号不是缺口', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: seed() })
  await editAndPush(a, 'b1', '第一包')
  await b.engine.pull()
  await a.engine.snapshot()
  await editAndPush(a, 'b2', '第二包')
  remote.getNames.length = 0
  const r = await b.engine.pull()
  assert.equal(r.packs, 1)
  assert.deepEqual(r.waiting, [])
  assert.equal(remote.getNames.filter((n) => n.startsWith('snapshots/')).length, 0, '看名字就够，不下载快照')
})

test('上传到了、回执没到：下次换一个序号，不覆盖已经被人拉走的包', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forest = seed()
  const book = new MemoryBook()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest, book })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: seed() })
  // 关窗的那一刻：包已经写到远端，本机的账没来得及记
  const flush = book.flush.bind(book)
  book.flush = async () => {
    throw new Error('window closed')
  }
  await assert.rejects(editAndPush(a, 'b1', '关窗前'))
  await b.engine.pull()
  book.flush = flush

  const again = device({ dev: 'dev-a', store: remote, rootKey, forest, book })
  await editAndPush(again, 'b2', '重开后')
  await b.engine.pull()
  assert.equal(forestFingerprint(b.forest.blocks), forestFingerprint(forest.blocks))
})

test('缺口：两边都改过同一块时，补缺口仍然报冲突，不悄悄丢一边', async () => {
  let now = 1000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed(), now: () => now })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: seed(), now: () => now })
  await editAndPush(a, 'b1', '第一版')
  await b.engine.pull()
  await editAndPush(a, 'b1', 'A 写的')
  await a.engine.snapshot()
  now += 20_000
  await a.engine.collect({ graceMs: 10_000 })
  await editAndPush(a, 'b2', '后来的')
  await editAndPush(b, 'b1', 'B 离线写的')
  const r = await b.engine.pull()
  const text = forestFingerprint(b.forest.blocks)
  assert.ok(text.includes('A 写的') && text.includes('B 离线写的'), '两份都还在')
  assert.ok(text.includes('后来的'))
  assert.ok(r.conflicts.size > 0 || text.includes('_conflicts'))
  await a.engine.pull()
  assert.equal(forestFingerprint(a.forest.blocks), text, '两边最终一样')
})

test('换了存储位置：对面只有一份基线快照时，也要把它合进来', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: seed() })
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('只在 A 有'))))
  await a.engine.snapshot()
  await b.engine.pull()
  assert.equal(forestFingerprint(b.forest.blocks), forestFingerprint(a.forest.blocks))
})

test('恢复某一份快照：拿到的是那一刻，不是最新', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })
  await editAndPush(a, 'b1', '那一刻')
  const snap = await a.engine.snapshot({ label: '改坏之前' })
  const then = forestFingerprint(a.forest.blocks)
  await editAndPush(a, 'b1', '改坏了')

  const copy = device({ dev: 'dev-copy', store: remote, rootKey, forest: new BlockStore([]) })
  await copy.engine.bootstrap({ name: snap.name, tail: false })
  assert.equal(forestFingerprint(copy.forest.blocks), then)
})
