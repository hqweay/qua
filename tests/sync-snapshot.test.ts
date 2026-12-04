/**
 * **快照与截断**（跑真加密 ＋ 内存哑存储）。
 *
 * 判据（`待定-同步设计（第一性原理稿）` §12 步 5）：
 *   ① 新设备只拉「最新快照 ＋ 各设备尾巴」，指纹与源库相等；
 *   ② 被快照覆盖的包可删，且删了之后收敛仍然成立（离线设备回来能重基线）；
 *   ③ 没被覆盖的包**不能**删（否则丢数据）；
 *   ④ 宽限期内一个都不删（防「刚上传就被另一个客户端删掉」）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { applyOps, forestFingerprint } from '../src/core/kb/diff.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { Op } from '../src/core/kb/types.ts'
import type { CellVersion } from '../src/core/sync/cells.ts'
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
import { mergeCoverage, snapshotAged } from '../src/core/sync/snapshot.ts'
import { parseManifestName } from '../src/core/sync/snapshot-v2.ts'
import { deriveSubkeys, initCrypto, newRootKey, open, sealContent, sealUnique } from '../electron/sync/envelope.ts'
import { blockPageOf, pushAll, rootPageOf, rootsOf } from './sync-fixtures.ts'

await initCrypto()

class MemoryStore implements RemoteStore {
  private readonly objects = new Map<string, Uint8Array>()
  puts = 0
  async put(name: string, bytes: Uint8Array): Promise<void> {
    this.puts++
    this.objects.set(name, bytes)
  }
  readonly getNames: string[] = []
  async get(name: string): Promise<Uint8Array | undefined> {
    this.getNames.push(name)
    return this.objects.get(name)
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

/**
 * 内存簿记：**形状与真实现一致**（`load` 整份读、`flush` 增量写回）。
 * 真实现落 SQLite（`electron/library/sync-store.ts`），这里只是同一份语义的内存版。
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
  async versionsOf(keys: readonly string[]): Promise<Map<string, CellVersion>> {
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


function localOf(store: BlockStore): LocalLibrary & { rootPageCalls: string[] } {
  const rootPageCalls: string[] = []
  const lib: LocalLibrary & { rootPageCalls: string[] } = {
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
    rootPage: async (root, after, limit) => {
      rootPageCalls.push(root)
      return rootPageOf(store)(root, after, limit)
    },
    /** 测试夹具的模型就是整库：预取是 no-op；落盘是内存，恒成功 */
    ensure: async () => {},
    flush: async () => true,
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
  now?: () => number
}) {
  const book = args.book ?? new MemoryBook()
  const clock = new HlcClock(args.dev, { wall: 0, counter: 0 })
  const lib = localOf(args.forest)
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
  await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })

  now = 100_000
  remote.getNames.length = 0
  const r = await a.engine.truncate({ graceMs: 10_000 })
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
  await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })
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
  const snap = await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })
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
  await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })

  a.kb.tx((tx) => tx.patch('b2', (blk) => writeBlockContent(blk, textRuns('快照后'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())

  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC })
  const r = await c.engine.bootstrap()
  assert.equal(r.snapshot, true)
  assert.ok(r.packs >= 1, '快照之后的尾巴必须补上')
  assert.equal(forestFingerprint(forestC.blocks), forestFingerprint(forestA.blocks), '快照 ＋ 尾巴必须等于源库')
})

test('bootstrap 用 manifest.cur 起游标：不重放被快照覆盖的旧包', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('快照前'))))
  await pushAll(a.engine, a.forest, () => a.clock.tick())
  await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })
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
  await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })

  // 宽限期内：不删
  now += 100
  const early = await a.engine.truncate({ graceMs: 10_000 })
  assert.deepEqual(early.deleted, [], '宽限期内一个都不删')
  assert.ok(remote.packs().length > 0)

  // 过了宽限期：删（快照刚拍就删会让「还没读到它的设备」失去基线）
  now += 20_000
  remote.getNames.length = 0
  const late = await a.engine.truncate({ graceMs: 10_000 })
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
  await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })

  now += 100_000
  const r = await a.engine.truncate({ graceMs: 10_000 })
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
  await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })

  now += 100_000
  const first = await a.engine.truncate({ graceMs: 10_000 })
  const second = await a.engine.truncate({ graceMs: 10_000 })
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

  await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })
  assert.equal(a.engine.logBytesSinceLastSnapshot(), 0, '快照替掉了那段日志 ⇒ 累计归零')
})

/* ------------------------------------------------------------ v2 分页 */

test('v2 快照：分页上传；同一状态再快照只传 manifest（未变页不重传）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })

  const r1 = await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 }, { pageCells: 2 })
  assert.ok(r1.pages > 1, 'pageCells=2 必须切出多页')
  assert.ok(r1.cells > 0)
  assert.equal(remote.snaps().length, 1, 'manifest 已写')
  assert.equal(parseManifestName(remote.snaps()[0]!) !== null, true)

  const putsAfterFirst = remote.puts
  a.lib.rootPageCalls.length = 0
  const r2 = await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 }, { pageCells: 2 })
  assert.deepEqual(a.lib.rootPageCalls, [], '同一状态一个 root 都不重建')
  assert.equal(r2.pages, r1.pages, '同一状态页数相同')
  const pagePuts = remote.puts - putsAfterFirst - 1 // 减去新 manifest
  assert.equal(pagePuts, 0, '同一状态的所有页内容相同 ⇒ 一页都不重传')
  assert.equal(remote.snaps().length, 2, 'manifest 每次都写（它是快照的身份）')
})

test('v2 快照：改一块只重传它所在的那一页', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })

  const r1 = await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 }, { pageCells: 2 })
  const putsAfterFirst = remote.puts
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('改一处'))))
  a.book.setSnapshotDirty(['b1'])
  a.lib.rootPageCalls.length = 0
  const r2 = await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 }, { pageCells: 2 })
  assert.equal(r2.pages, r1.pages)
  assert.deepEqual(a.lib.rootPageCalls, ['b1'], '只重建脏 root；干净的 root 不读')
  const pagePuts = remote.puts - putsAfterFirst - 1
  assert.equal(pagePuts, 1, '只有 b1 所在页变了 ⇒ 只传一页')
})

test('bootstrap({ name })：从**指定的**那份 manifest 恢复，不回退到最新', async () => {
  let now = 1000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA, now: () => now })

  const at1 = forestFingerprint(forestA.blocks)
  const first = await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })

  now += 10_000
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('快照之后'))))
  const second = await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })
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
  await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })
  for (const n of remote.packs()) await remote.delete(n)

  // 恢复：新库从快照重建（fork 出来的新写入者）
  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC })
  await c.engine.bootstrap()

  /**
   * **判据**：把整库当脏块推一遍，一个格都不该重发。
   * 快照页应用时每格都记了值哈希；若漏记，恢复一个 1M 库就会把整库重传一遍。
   */
  const putsBefore = remote.puts
  const pushed = await pushAll(c.engine, c.forest, () => c.clock.tick())
  assert.equal(pushed.pushed, false, '恢复后首推不该产生新包（哈希已覆盖全部格）')
  assert.equal(remote.puts, putsBefore, '一个对象都不该上传')
})

test('deleteSnapshot：只删 manifest，页与其它快照不受影响', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })

  const first = await a.engine.snapshot({ hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 })
  const pagesBefore = remote.names().filter((n) => n.startsWith('blobs/'))
  assert.ok(pagesBefore.length > 0, '快照确实写了页（否则下面的断言是空的）')
  await a.engine.deleteSnapshot(first.name)
  assert.equal(remote.snaps().includes(first.name), false, 'manifest 被删')
  assert.deepEqual(
    remote.names().filter((n) => n.startsWith('blobs/')),
    pagesBefore,
    '页一个都不删（与资产共用命名空间；可达集 GC 才收得干净）',
  )
  assert.deepEqual(await a.engine.snapshots(), [], '列表里不再出现它')

  // 名字不是 manifest ⇒ 拒绝（调用方的名字来自列表，走到这里就是 bug）
  await assert.rejects(() => a.engine.deleteSnapshot('logs/dev-a/000000000001'), /not a snapshot manifest/)
})
