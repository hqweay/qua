/**
 * **同步读面的行为契约**（引擎侧，真合并/真格编码）：
 *
 *   ① 只推一个脏块 ⇒ 包里只有它变了的格（不再全库扫）；
 *   ② 删属性 ⇒ 标量删除格（`undefined`）；摘标签 ⇒ 元素 `{present:false}`；
 *   ③ 首同步按「父先于子」分页成多包 ⇒ 收端能逐包装配（子 id 小于父也不行）。
 *
 * 生产里「哪些块脏」由 `sync_dirty` 给；这里直接给 scope，测的是**读面收窄之后
 * 协议行为不变**。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { applyOps, forestFingerprint } from '../src/core/kb/diff.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { walkForest } from '../src/core/model/walk.ts'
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
import type { Pack } from '../src/core/sync/pack.ts'
import type { CellVersion } from '../src/core/sync/cells.ts'
import type { PackCtx } from '../src/core/sync/merge.ts'
import type { Op } from '../src/core/kb/types.ts'
import { orderBlockIds } from '../src/core/storage/sync-order.ts'
import { allEntries, blockPageOf, pushAll } from './sync-fixtures.ts'

/* ------------------------------------------------------------ 假件 */

class MemoryStore implements RemoteStore {
  readonly objects = new Map<string, Uint8Array>()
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
  /** 供断言：所有包（按名字序） */
  packs(): Pack[] {
    return [...this.objects.entries()]
      .filter(([n]) => /^logs\/[^/]+\/\d{12}$/.test(n))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([, b]) => JSON.parse(new TextDecoder().decode(b)) as Pack)
  }
}

const plainSealer: Sealer = {
  async sealContent(_k, _e, plain) {
    return { name: 'c', bytes: plain }
  },
  async openContent() {
    return null
  },
  async sealUnique(_k, _e, _d, _s, plain) {
    return { name: 'u', bytes: plain }
  },
  async openUnique(_k, _e, bytes) {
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
  private clock = { wall: 0, counter: 0 }
  private bytes = 0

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
      ownSeq: () => this.own,
      hlc: () => ({ ...this.clock }),
      logBytes: () => this.bytes,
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
    if (delta.logBytes !== undefined) this.bytes = delta.logBytes
  }
}

function fullLibrary(store: BlockStore): LocalLibrary {
  return {
    place: (id) => {
      const l = store.undoLookup()
      const b = l.get(id)
      return b ? { parent: l.parentOf(id), ord: b.ord } : undefined
    },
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
    blockPage: blockPageOf(store),
  }
}

function engineOf(dev: string, store: BlockStore, remote: RemoteStore, book: SyncBookkeeping) {
  const clock = new HlcClock(dev, { wall: 0, counter: 0 }, () => 1000)
  const engine = new SyncEngine({
    store: remote,
    sealer: plainSealer,
    book,
    lib: fullLibrary(store),
    opts: { dev, schema: 22, epoch: 1, now: () => 1000 },
  })
  return { engine, clock }
}

/** 只推这几个块（生产里由 `sync_dirty` 给 scope） */
function pushScope(engine: SyncEngine, store: BlockStore, ids: readonly string[], clock: HlcClock) {
  const { blocks } = allEntries(store)
  const byId = new Map(blocks.map((e) => [e.block.id, e]))
  const picked = [...new Set(ids)].map((id) => byId.get(id)).filter((e): e is NonNullable<typeof e> => e !== undefined)
  return engine.push(() => clock.tick(), { blockIds: [...new Set(ids)], blocks: picked })
}

function seed(): BlockStore {
  const tag = { ...mkBlock('', { created: 1, modified: 1, props: { _aliases: ['工作'], _lists: ['tag'] } }), id: 't1' }
  const child = {
    ...mkBlock('甲', { created: 3, modified: 3, props: { _tags: ['t1'], _icon: 'lucide:file' } }),
    id: 'c1',
  }
  const page = { ...mkBlock('页', { created: 2, modified: 2 }), id: 'p1', children: [child] }
  const forest = [page, tag]
  normalizeOrds(forest)
  return new BlockStore(forest)
}

/* ------------------------------------------------------------ 判据 */

test('单块脏推：包里只有它变了的格', async () => {
  const remote = new MemoryStore()
  const store = seed()
  const book = new MemoryBook()
  const a = engineOf('dev-a', store, remote, book)
  await pushAll(a.engine, store, () => a.clock.tick())

  const child = store.undoLookup().get('c1')!
  child.content = textRuns('甲改')
  child.modified = 4
  // 生产形状：每轮一个新引擎（没有内存 base）
  const a2 = engineOf('dev-a', store, remote, book)
  const r = await pushScope(a2.engine, store, ['c1'], a2.clock)
  assert.equal(r.cells, 1, '只该发正文一格（created/place/exist/属性都没变）')
})

test('删属性：发标量删除格 undefined', async () => {
  const remote = new MemoryStore()
  const store = seed()
  const book = new MemoryBook()
  const a = engineOf('dev-a', store, remote, book)
  await pushAll(a.engine, store, () => a.clock.tick())

  const child = store.undoLookup().get('c1')!
  delete child.props!._icon
  const a2 = engineOf('dev-a', store, remote, book)
  const r = await pushScope(a2.engine, store, ['c1'], a2.clock)
  assert.equal(r.cells, 1)
  const cells = remote.packs().at(-1)!.cells
  assert.deepEqual(cells.map((c) => [c.key, c.value]), [['b:c1#p:_icon', undefined]])
})

test('摘标签：发元素格的 present:false', async () => {
  const remote = new MemoryStore()
  const store = seed()
  const book = new MemoryBook()
  const a = engineOf('dev-a', store, remote, book)
  await pushAll(a.engine, store, () => a.clock.tick())

  const child = store.undoLookup().get('c1')!
  child.props!._tags = []
  const a2 = engineOf('dev-a', store, remote, book)
  const r = await pushScope(a2.engine, store, ['c1'], a2.clock)
  assert.equal(r.cells, 1)
  const cells = remote.packs().at(-1)!.cells
  assert.deepEqual(cells.map((c) => [c.key, c.value]), [['b:c1#tag:t1', { present: false }]])
})

test('首同步分页（父先于子、子 id 小于父）⇒ 逐包拉取仍收敛', async () => {
  // 页 z ＞ 子 a ＞ 孙 b：按 id 序发会先发孙，收端造不出
  const grand = { ...mkBlock('孙', { created: 5, modified: 5 }), id: 'b' }
  const child = { ...mkBlock('子', { created: 4, modified: 4 }), id: 'a', children: [grand] }
  const page = { ...mkBlock('页', { created: 3, modified: 3 }), id: 'z', children: [child] }
  const forest = [page]
  normalizeOrds(forest)
  const senderStore = new BlockStore(forest)

  const rows: { id: string; parent: string | null }[] = []
  walkForest(
    senderStore.blocks,
    (b, ctx) => {
      rows.push({ id: b.id, parent: ctx.parent?.id ?? null })
    },
    { includeDeleted: true },
  )
  const order = orderBlockIds(rows)
  assert.deepEqual(order, ['z', 'a', 'b'], '结构序必须把父排在子前')

  const remote = new MemoryStore()
  const bookA = new MemoryBook()
  const a = engineOf('dev-a', senderStore, remote, bookA)
  const receiverStore = new BlockStore([])
  const b = engineOf('dev-b', receiverStore, remote, new MemoryBook())

  // 一页一块：每推一块就拉一次，装配必须一路成立
  for (const id of order) {
    await pushScope(a.engine, senderStore, [id], a.clock)
    await b.engine.pull()
  }
  assert.equal(forestFingerprint(receiverStore.blocks), forestFingerprint(senderStore.blocks))
})
