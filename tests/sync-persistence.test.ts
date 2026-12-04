/**
 * **同步持久性回归**：修掉「每轮新建引擎后 seq 回到 1、每轮全量重发、
 * 重启后时钟回零、同 dev 互相跳过、一轮多包静默覆盖」这一族静默错误。
 *
 * 夹具用真引擎 ＋ 真加密 ＋ 内存 store/book；不碰 SQLite/S3，只验协议层。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SyncEngine, type LocalLibrary, type RemoteStore, type Sealer, type SyncBookkeeping, type BookkeepingSnapshot, type BookkeepingDelta } from '../src/core/sync/engine.ts'
import type { Op } from '../src/core/kb/types.ts'
import type { CellVersion } from '../src/core/sync/cells.ts'
import type { Pack } from '../src/core/sync/pack.ts'
import type { PackCtx } from '../src/core/sync/merge.ts'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { applyOps, forestFingerprint } from '../src/core/kb/diff.ts'
import { deriveSubkeys, initCrypto, newRootKey, open, sealContent, sealUnique } from '../electron/sync/envelope.ts'
import { blockPageOf, pushAll } from './sync-fixtures.ts'

await initCrypto()

/* ------------------------------------------------------------ 夹具 */

class MemoryStore implements RemoteStore {
  private readonly objects = new Map<string, Uint8Array>()
  async put(name: string, bytes: Uint8Array): Promise<void> { this.objects.set(name, bytes) }
  async get(name: string): Promise<Uint8Array | undefined> { return this.objects.get(name) }
  async list(prefix: string, opts?: { startAfter?: string }): Promise<string[]> {
    const all = [...this.objects.keys()].filter((k) => k.startsWith(prefix))
    const after = opts?.startAfter
    return (after === undefined ? all : all.filter((k) => k > after)).sort()
  }
  async delete(name: string): Promise<void> { this.objects.delete(name) }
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
  packNames(): string[] { return this.names().filter((n) => /^logs\/[^/]+\/\d{12}$/.test(n)) }
  names(): string[] { return [...this.objects.keys()].sort() }
  raw(name: string): Uint8Array | undefined { return this.objects.get(name) }
}

function realSealer(rootKey: Uint8Array): Sealer {
  const keys = deriveSubkeys(rootKey)
  return {
    async sealContent(_kind, _epoch, plain) {
      const s = sealContent(keys, 'blob', 1, plain)
      return { name: s.name, bytes: s.bytes }
    },
    async openContent(_kind, _epoch, bytes) {
      const r = open(keys, 'blob', 1, bytes)
      return r.ok ? r.plain : null
    },
    async sealUnique(kind, _epoch, dev, seq, plain) {
      const s = sealUnique(keys, kind, 1, dev, seq, plain)
      return { name: s.name, bytes: s.bytes }
    },
    async openUnique(kind, _epoch, bytes, dev, seq) {
      const r = open(keys, kind, 1, bytes, { dev, seq })
      return r.ok ? r.plain : null
    },
  }
}

/** 簿记：构造时传上一实例＝模拟从库重载（ownSeq / hash / clock 全带上） */
class MemoryBook implements SyncBookkeeping {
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
  constructor(prev?: MemoryBook) {
    if (prev) {
      for (const [k, v] of prev.ctx) this.ctx.set(k, v)
      for (const [k, v] of prev.versions) this.versions.set(k, v)
      for (const [k, v] of prev.hashes) this.hashes.set(k, v)
      this.own = prev.own
      this.clock = { ...prev.clock }
    }
  }
  async load(): Promise<BookkeepingSnapshot> {
    return {
      cursors: () => {
        const out: Record<string, number> = {}
        for (const k of this.ctx.keys()) {
          const [dev, seq] = k.split(':')
          if ((out[dev!] ?? 0) < Number(seq)) out[dev!] = Number(seq)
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
  }
}

function seed(): BlockStore {
  const forest = [
    { ...mkBlock('第一块', { created: 1, modified: 1 }), id: 'b1' },
    { ...mkBlock('第二块', { created: 2, modified: 2 }), id: 'b2' },
  ]
  normalizeOrds(forest)
  return new BlockStore(forest)
}

function localOf(store: BlockStore): LocalLibrary {
  return {
    place: (id) => {
      const l = store.undoLookup()
      const b = l.get(id)
      return b ? { parent: l.parentOf(id), ord: b.ord } : undefined
    },
    lookup: (id) => { const l = store.undoLookup(); return { block: l.get(id), parent: l.parentOf(id) } },
    apply: (ops: readonly Op[]) => { applyOps(store.blocks, ops, store.undoLookup()); store.apply(ops) },
    blockPage: blockPageOf(store),
    /** 测试夹具的模型就是整库：预取是 no-op；落盘是内存，恒成功 */
    ensure: async () => {},
    flush: async () => true,
  }
}

function device(args: { dev: string; store: RemoteStore; book: SyncBookkeeping; rootKey: Uint8Array; forest?: BlockStore }) {
  const forest = args.forest ?? seed()
  const engine = new SyncEngine({
    store: args.store,
    sealer: realSealer(args.rootKey),
    book: args.book,
    lib: localOf(forest),
    opts: { dev: args.dev, schema: 19, epoch: 1, now: () => 1000 },
  })
  return { engine, forest, kb: new MemoryKb(forest) }
}

function readPack(store: RemoteStore, rootKey: Uint8Array, name: string): Pack {
  const parsed = /^logs\/([^/]+)\/(\d{12})$/.exec(name)!
  const keys = deriveSubkeys(rootKey)
  const r = open(keys, 'pack', 1, store.raw(name)!, { dev: parsed[1]!, seq: Number(parsed[2]) })
  assert.equal(r.ok, true)
  return JSON.parse(new TextDecoder().decode((r as { plain: Uint8Array }).plain)) as Pack
}

/* ------------------------------------------------------------ 判据 */

test('每轮新建引擎：seq 递增，两个包不同名（D2/F2）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const book = new MemoryBook()
  const a = device({ dev: 'dev-a', store: remote, book, rootKey })
  a.kb.tx((tx) => tx.patch('b1', (b) => writeBlockContent(b, textRuns('第一轮'))))
  await pushAll(a.engine, a.forest, () => ({ wall: 100, counter: 0, dev: 'dev-a' }))

  const a2 = device({ dev: 'dev-a', store: remote, book: new MemoryBook(book), rootKey, forest: a.forest })
  a2.kb.tx((tx) => tx.patch('b2', (b) => writeBlockContent(b, textRuns('第二轮'))))
  const r2 = await pushAll(a2.engine, a2.forest, () => ({ wall: 200, counter: 0, dev: 'dev-a' }))

  assert.equal(r2.seq, 2, '第二轮必须从持久水位接上，不能又是 1')
  assert.equal(remote.packNames().length, 2, '两个包必须不同名，不能同名覆盖')
})

test('push 在 PUT 前失败：重跑用同一个 seq，不跳号也不丢格', async () => {
  /**
   * 判据是「seq 只在成功之后推进」（`engine.push` 的最后一行）。
   * 这条不变量此前没有断言保护——它靠代码顺序维持，改一行就破，而破了之后
   * 症状是「本地以为发出去了」：脏表已清、远端没有，那批格永久丢失。
   *
   * 这里让第一次 PUT 抛错，再正常推一次，验两件事：
   * ① 两次用的是**同一个 seq**（名字相同 ⇒ 覆盖，不是跳号留洞）；
   * ② 那一批格**还在脏表里**（没有因为「推过」而被清掉）。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const book = new MemoryBook()
  const a = device({ dev: 'dev-a', store: remote, book, rootKey })
  a.kb.tx((tx) => tx.patch('b1', (b) => writeBlockContent(b, textRuns('要发出去的'))))

  const put = remote.put.bind(remote)
  let fail = true
  remote.put = async (name: string, bytes: Uint8Array) => {
    if (fail) {
      fail = false
      throw new Error('network down')
    }
    await put(name, bytes)
  }
  await assert.rejects(() => pushAll(a.engine, a.forest, () => ({ wall: 100, counter: 0, dev: 'dev-a' })))

  const r = await pushAll(a.engine, a.forest, () => ({ wall: 100, counter: 0, dev: 'dev-a' }))
  assert.equal(r.seq, 1, '失败那轮没有推进 seq ⇒ 重跑仍是 1')
  assert.equal(remote.packNames().length, 1, '只留一个包（同名的被覆盖）')
  const pack = readPack(remote, rootKey, remote.packNames()[0]!)
  assert.ok(pack.cells.length > 0, '那一批格必须真的在包里，不能被「已推过」清掉')
})

test('重启后只发真实脏格，不重发全库（F3）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forest = seed()
  const book = new MemoryBook()
  const e1 = device({ dev: 'dev-a', store: remote, book, rootKey, forest })
  await pushAll(e1.engine, e1.forest, () => ({ wall: 100, counter: 0, dev: 'dev-a' }))

  const e2 = device({ dev: 'dev-a', store: remote, book: new MemoryBook(book), rootKey, forest })
  const r2 = await pushAll(e2.engine, e2.forest, () => ({ wall: 200, counter: 0, dev: 'dev-a' }))
  assert.equal(r2.cells, 0, '没有改动 ⇒ 一个格都不发')

  e2.kb.tx((tx) => tx.patch('b2', (b) => writeBlockContent(b, textRuns('改了'))))
  const e3 = device({ dev: 'dev-a', store: remote, book: new MemoryBook(book), rootKey, forest })
  const r3 = await pushAll(e3.engine, e3.forest, () => ({ wall: 300, counter: 0, dev: 'dev-a' }))
  const pack = readPack(remote, rootKey, remote.packNames().at(-1)!)
  assert.ok(r3.cells > 0 && r3.cells < 18, '只发改动那一块的格')
  assert.ok(pack.cells.every((c) => c.key.includes('b2')), `包里只能有 b2 的格，实得 ${pack.cells.map((c) => c.key)}`)
})

test('HLC 水位写回簿记（F4）：重启后能读到、且单调', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forest = seed()
  const book = new MemoryBook()
  const e1 = device({ dev: 'dev-a', store: remote, book, rootKey, forest })
  await pushAll(e1.engine, e1.forest, () => ({ wall: 5000, counter: 3, dev: 'dev-a' }))
  // 引擎把 tick 的水位写回簿记；装配层下次读它建 clock（见 main.ts）
  const restarted = new MemoryBook(book)
  const snap = await restarted.load()
  assert.equal(snap.hlc().wall, 5000, '水位必须落库，不能丢')
  assert.equal(snap.hlc().counter, 3)
})

test('bootstrap includeOwn：同 dev 也能拉到旧包（D1/F1b）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const source = device({ dev: 'dev-a', store: remote, book: new MemoryBook(), rootKey })
  await pushAll(source.engine, source.forest, () => ({ wall: 100, counter: 0, dev: 'dev-a' }))

  const joinForest = new BlockStore([])
  const join = device({ dev: 'dev-a', store: remote, book: new MemoryBook(), rootKey, forest: joinForest })
  const boot = await join.engine.bootstrap()
  assert.equal(boot.packs >= 1, true, '同 dev 的旧包也要拉，不能当自己的跳过')
  assert.equal(forestFingerprint(joinForest.blocks), forestFingerprint(source.forest.blocks))
})

test('一轮 pull 多包并发同格：报冲突不静默覆盖', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  // 两台设备各自从同一基线改 b1 成不同文本，同 wall 并发
  for (const [dev, text] of [['dev-a', 'A版'], ['dev-b', 'B版']]) {
    const d = device({ dev, store: remote, book: new MemoryBook(), rootKey })
    d.kb.tx((tx) => tx.patch('b1', (b) => writeBlockContent(b, textRuns(text))))
    await pushAll(d.engine, d.forest, () => ({ wall: 100, counter: 0, dev }))
  }
  const c = device({ dev: 'dev-c', store: remote, book: new MemoryBook(), rootKey })
  const pulled = await c.engine.pull()
  assert.equal(pulled.packs, 2, '两个包都要拉到')
  assert.equal(pulled.conflicts.size >= 1, true, '并发同格必须报冲突，不能静默丢一版')
})
