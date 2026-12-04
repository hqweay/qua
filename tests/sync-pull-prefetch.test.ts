/**
 * **pull 的预取回归**：一个只含正文格的增量包，落在「块在盘上、但没装进模型」的
 * 设备上，必须能应用。
 *
 * 这条曾经是静默丢格：`cellsToOps` 拿不到本地块时，只有带 `place` 的格才能造出块；
 * 一条只改正文的包（place 未变、不发）会被直接跳过——整库装载把它掩盖了。
 * 引擎现在在合并前 `ensure(包碰到的块 ∪ place.parent)`，本文件钉住这条。
 *
 * 第二个用例钉「游标必须等落盘」：`flush` 失败 ⇒ pull 失败、包游标不动。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'
import { applyOps, forestFingerprint } from '../src/core/kb/diff.ts'
import { BlockStore } from '../src/core/model/store.ts'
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
import type { CellVersion } from '../src/core/sync/cells.ts'
import type { PackCtx } from '../src/core/sync/merge.ts'
import type { BlockPlace } from '../src/core/sync/pack.ts'
import type { Op } from '../src/core/kb/types.ts'
import { blockPageOf, pushAll } from './sync-fixtures.ts'

/* ------------------------------------------------------------ 假件 */

class MemoryStore implements RemoteStore {
  private readonly objects = new Map<string, Uint8Array>()
  async put(name: string, bytes: Uint8Array): Promise<void> {
    this.objects.set(name, bytes)
  }
  async get(name: string): Promise<Uint8Array | undefined> {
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
}

/** 不加密：本文件测的是读面与落盘顺序，与信封无关（信封有自己的一套测试） */
const plainSealer: Sealer = {
  async sealContent(_kind, _epoch, plain) {
    return { name: 'content', bytes: plain }
  },
  async openContent() {
    return null
  },
  async sealUnique(_kind, _epoch, _dev, _seq, plain) {
    return { name: 'unique', bytes: plain }
  },
  async openUnique(_kind, _epoch, bytes) {
    return bytes
  },
}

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

  async load(): Promise<BookkeepingSnapshot> {
    return {
      cursors: () => {
        const out: Record<string, number> = {}
        for (const k of this.ctx.keys()) {
          const [dev, seq] = k.split(':')
          const n = Number(seq)
          if ((out[dev!] ?? 0) < n) out[dev!] = n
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

function placesOf(forest: readonly ReturnType<typeof mkBlock>[]): Map<string, BlockPlace> {
  const out = new Map<string, BlockPlace>()
  const walk = (list: readonly ReturnType<typeof mkBlock>[], parent: string | null) => {
    for (const b of list) {
      out.set(b.id, { parent, ord: b.ord })
      walk(b.children, b.id)
    }
  }
  walk(forest, null)
  return out
}

/** 整库在模型里（push 侧用；它的读面不参与本回归） */
function fullLibrary(store: BlockStore): LocalLibrary {
  return {
    place: (id) => placesOf(store.blocks).get(id),
    blockPage: blockPageOf(store),
    ensure: async () => {},
    lookup: (id) => {
      const l = store.undoLookup()
      return { block: l.get(id), parent: l.parentOf(id) }
    },
    apply: (ops: readonly Op[]) => {
      applyOps(store.blocks, ops, store.undoLookup())
      store.apply(ops)
    },
    flush: async () => true,
  }
}

/**
 * **块在盘上、但没装进模型**：`lookup`/`place` 只认 `loaded` 集，`ensure` 才把它装进来。
 * 这正是桌面工作集的部分装载形状（`isLoaded` 假）。
 */
class PartialLibrary implements LocalLibrary {
  readonly loaded = new Set<string>()
  private readonly store: BlockStore
  private readonly flushOk: boolean

  constructor(store: BlockStore, flushOk = true) {
    this.store = store
    this.flushOk = flushOk
    this.blockPage = blockPageOf(store)
  }

  place(id: string): BlockPlace | undefined {
    if (!this.loaded.has(id)) return undefined
    return placesOf(this.store.blocks).get(id)
  }
  async ensure(ids: readonly string[]): Promise<void> {
    for (const id of ids) if (this.store.undoLookup().get(id)) this.loaded.add(id)
  }
  lookup(id: string): { block: ReturnType<typeof mkBlock> | undefined; parent: string | null } {
    if (!this.loaded.has(id)) return { block: undefined, parent: null }
    const l = this.store.undoLookup()
    return { block: l.get(id), parent: l.parentOf(id) }
  }
  apply(ops: readonly Op[]): void {
    applyOps(this.store.blocks, ops, this.store.undoLookup())
    this.store.apply(ops)
  }
  async flush(): Promise<boolean> {
    return this.flushOk
  }
  blockPage: ReturnType<typeof blockPageOf>
}

const B0 = 'b00000000000000000000000000000001'

function seedStore(text: string): BlockStore {
  const forest = [{ ...mkBlock(text, { created: 1, modified: 1 }), id: B0 }]
  normalizeOrds(forest)
  return new BlockStore(forest)
}

function engineOf(args: {
  dev: string
  remote: RemoteStore
  book: SyncBookkeeping
  lib: LocalLibrary
}): { engine: SyncEngine; clock: HlcClock } {
  const clock = new HlcClock(args.dev, { wall: 0, counter: 0 })
  const engine = new SyncEngine({
    store: args.remote,
    sealer: plainSealer,
    book: args.book,
    lib: args.lib,
    opts: { dev: args.dev, schema: 22, epoch: 1, now: () => 1000 },
  })
  return { engine, clock }
}

/* ------------------------------------------------------------ 判据 */

test('未装载的块收到只含正文的增量包：pull 先预取，正文必须落地', async () => {
  const remote = new MemoryStore()
  const bookA = new MemoryBook()
  const storeA = seedStore('原文')

  // A 第一次同步：全量包（含 place/created/exist）
  const a1 = engineOf({ dev: 'dev-a', remote, book: bookA, lib: fullLibrary(storeA) })
  const p1 = await pushAll(a1.engine, storeA, () => a1.clock.tick())
  assert.equal(p1.cells, 4, '首包应含 content/created/place/exist 四格')

  // A 改正文；新引擎（生产形状：每轮新建）⇒ base 为空，靠值哈希过滤
  storeA.blocks[0]!.content = textRuns('改过')
  storeA.blocks[0]!.modified = 2
  const a2 = engineOf({ dev: 'dev-a', remote, book: bookA, lib: fullLibrary(storeA) })
  const p2 = await pushAll(a2.engine, storeA, () => a2.clock.tick())
  assert.equal(p2.cells, 1, '第二次只应发正文一格（place/created/exist 未变）')

  // B：盘上已有 b1（原文），但工作集没装它；簿记已推进到 A:1 ⇒ 只拉第二包
  const storeB = seedStore('原文')
  const bookB = new MemoryBook()
  await bookB.flush({ packs: [{ dev: 'dev-a', seq: 1, cur: {} }], versions: [], valueHashes: [] })
  const libB = new PartialLibrary(storeB)
  assert.equal(libB.lookup(B0).block, undefined, '前提：合并前工作集里没有它')

  const b = engineOf({ dev: 'dev-b', remote, book: bookB, lib: libB })
  const pulled = await b.engine.pull()
  assert.equal(pulled.packs, 1)
  assert.equal(pulled.ops, 1)
  assert.equal(plainText(storeB.blocks[0]!.content), '改过', '预取后正文必须应用')
  assert.equal(forestFingerprint(storeB.blocks), forestFingerprint(storeA.blocks))
})

test('落盘失败：pull 必须失败，包游标不推进', async () => {
  const remote = new MemoryStore()
  const bookA = new MemoryBook()
  const storeA = seedStore('原文')
  const a = engineOf({ dev: 'dev-a', remote, book: bookA, lib: fullLibrary(storeA) })
  await pushAll(a.engine, storeA, () => a.clock.tick())

  const storeB = seedStore('原文')
  const bookB = new MemoryBook()
  const libB = new PartialLibrary(storeB, false) // flush 恒失败
  const b = engineOf({ dev: 'dev-b', remote, book: bookB, lib: libB })

  await assert.rejects(() => b.engine.pull(), /local save failed/)
  const after = await bookB.load()
  assert.equal(after.cursors()['dev-a'] ?? 0, 0, '游标必须停在 0：这一包没有可靠落盘')
})
