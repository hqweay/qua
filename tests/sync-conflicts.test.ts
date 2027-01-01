/**
 * **真并发的输家落成 `#conflict:*` 格**。
 *
 * 判据：
 *   **两台各改同一块正文 → 交换后两边都能看到两个版本，且各自的 `#conflict:*` 格相同。**
 *
 * 它证明的不是「合并代数对不对」（那已被 `sync-merge`／`sync-causal` 钉住），
 * 而是**「输家去哪」这条路是通的**：合并算出的输家不再停在返回值里，
 * 而是变成普通格 ⇒ 随普通格同步 ⇒ 所有设备都看得见，快照也带着它。
 *
 * 三条边界：
 *   ① 顺序编辑**不产生**冲突格（B 看到 A 之后改，那不是并发）；
 *   ② 重复交换**不增长**（两台会各算一次同一条冲突，必须按同一个格去重）；
 *   ③ 输家**不丢**（它成为格、进快照；而不是只留在输的那台的队列里）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDeleted, mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'
import { applyOps, forestFingerprint } from '../src/core/kb/diff.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { Op } from '../src/core/kb/types.ts'
import type { CellVersion } from '../src/core/sync/cells.ts'
import {
  SyncEngine,
  mergeCtx,
  type BookkeepingDelta,
  type BookkeepingSnapshot,
  type LocalLibrary,
  type RemoteStore,
  type Sealer,
  type SyncBookkeeping,
} from '../src/core/sync/engine.ts'
import type { PackCtx } from '../src/core/sync/merge.ts'
import { HlcClock } from '../src/core/sync/hlc.ts'
import {
  conflictCellKey,
  conflictCellOf,
  entriesOf,
  entryOfCell,
  foldConflictCells,
  isConflictEntries,
  type ConflictEntry,
} from '../src/core/sync/conflicts.ts'
import { encodeCell } from '../src/core/sync/snapshot-v2.ts'
import { applyResolution, forkPropsOf } from '../src/core/sync/resolve.ts'
import { blockPageOf, checkAfterPropSync, pushAll } from './sync-fixtures.ts'

/* ------------------------------------------------------------ 三个假件 */

/** 内存哑存储（S3 的三个动作 ＋ delete，零语义） */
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

/** 明文档封：只为让引擎跑起来（加密本身已被 `sync-envelope` 钉住） */
function plainSealer(): Sealer {
  /** 内容名必须由明文决定：v2 快照按页去重，所有页同名会互相覆盖 */
  const fnv = (bytes: Uint8Array): string => {
    let h = 0x811c9dc5
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i]!
      h = Math.imul(h, 0x01000193)
    }
    return (h >>> 0).toString(16).padStart(8, '0')
  }
  return {
    async sealContent(_kind, _epoch, plain) {
      return { name: `c${fnv(plain)}`, bytes: plain }
    },
    async openContent(_kind, _epoch, bytes) {
      return bytes
    },
    async sealUnique(_kind, _epoch, dev, seq, plain) {
      return { name: `u-${dev}-${seq}`, bytes: plain }
    },
    async openUnique(_kind, _epoch, bytes) {
      return bytes
    },
  }
}

/** 内存簿记（真实现落 SQLite） */
class MemoryBook implements SyncBookkeeping {
  private covered: PackCtx = {}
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
        return mergeCtx(this.covered, out)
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
    if (delta.cursors) this.covered = mergeCtx(this.covered, delta.cursors)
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


function localOf(store: BlockStore): LocalLibrary {
  return {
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
    /** 测试夹具的模型就是整库：预取是 no-op；落盘是内存，恒成功 */
    ensure: async () => {},
    flush: async () => true,
  }
}

/* ------------------------------------------------------------ 夹具 */

/** 两块：一块有正文，一块做邻居（让「只改这一块」可验证） */
function seed(): BlockStore {
  const a = { ...mkBlock('原文', { created: 2, modified: 2 }), id: 'b1' }
  const b = { ...mkBlock('邻居', { created: 3, modified: 3 }), id: 'b2' }
  const forest = [a, b]
  normalizeOrds(forest)
  return new BlockStore(forest)
}

function device(args: { dev: string; store: RemoteStore; forest: BlockStore; book?: MemoryBook; wall: number }) {
  const book = args.book ?? new MemoryBook()
  const clock = new HlcClock(args.dev, { wall: 0, counter: 0 }, () => args.wall)
  const engine = new SyncEngine({
    store: args.store,
    sealer: plainSealer(),
    book,
    lib: localOf(args.forest),
    opts: { dev: args.dev, schema: 19, epoch: 1, now: () => args.wall },
  })
  return { engine, clock, kb: new MemoryKb(args.forest), store: args.forest }
}

/** 一块的正文纯文本 */
function textOf(store: BlockStore, id: string): string {
  const b = store.undoLookup().get(id)
  return b ? plainText(b.content) : ''
}

/** 一块的冲突记录 */
function conflictsOf(store: BlockStore, id: string): ConflictEntry[] {
  return entriesOf(store.undoLookup().get(id))
}

/* ------------------------------------------------------------ 判据 */

test('两台各改同一块正文：交换后两边都看到两个版本', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  // A 的时钟更晚 ⇒ 它是赢家（同毫秒下按 dev 定序，这里刻意让两者不同）
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 2000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 1000 })

  // 两边**各自**改同一块，彼此不知道（都没有拉过对方的包）
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 的版本'))))
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 的版本'))))

  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())

  // 交换
  const pulledByA = await a.engine.pull()
  const pulledByB = await b.engine.pull()

  // ① 两边都判出了冲突（返回值里也带着——这是「这一轮有几条」的口径）
  assert.equal(pulledByA.conflicts.size, 1, 'A 拉 B 的包时判出 1 条冲突')
  assert.equal(pulledByB.conflicts.size, 1, 'B 拉 A 的包时判出 1 条冲突')

  // ② 赢家的正文是两边都看得到的现值
  assert.equal(textOf(forestA, 'b1'), 'A 的版本', 'A 的时钟更晚 ⇒ A 的版本赢')
  assert.equal(textOf(forestB, 'b1'), 'A 的版本', 'B 拉到 A 之后，现值也是 A 的版本')

  // ③ **输家成为格**：两边的 `_conflicts` 都非空，且内容相同
  const conflictsA = conflictsOf(forestA, 'b1')
  const conflictsB = conflictsOf(forestB, 'b1')
  assert.equal(conflictsA.length, 1, 'A 上这一块有一条冲突记录')
  assert.equal(conflictsB.length, 1, 'B 上这一块有一条冲突记录')
  assert.equal(conflictsA[0]!.cellKey, 'b:b1#content', '冲突指向正文格')
  assert.equal(plainText((conflictsA[0]!.value as { runs: Parameters<typeof plainText>[0] }).runs), 'B 的版本', '输家那一份原样保存')
  assert.deepEqual(conflictsA, conflictsB, '两边的冲突记录必须逐字节相同（同一条冲突）')

  // ④ 两台收敛到同一份状态
  assert.equal(forestFingerprint(forestA.blocks), forestFingerprint(forestB.blocks), '两台必须收敛到同一份')
})

test('顺序编辑不产生冲突格：B 看到 A 之后改', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 1000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 2000 })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 改'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())

  // B 先拉到 A 的包，再改（B 的包 cur 里带 a:1）
  await b.engine.pull()
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 接着改'))))
  await pushAll(b.engine, b.store, () => b.clock.tick())

  // A 拉 B 的包：B 是在看到 A 的前提下改的，不是并发
  const pulled = await a.engine.pull()
  assert.equal(pulled.conflicts.size, 0, '顺序编辑不是冲突')
  assert.equal(conflictsOf(forestA, 'b1').length, 0, 'A 上不该有冲突记录')
  assert.equal(conflictsOf(forestB, 'b1').length, 0, 'B 上也不该有')
  assert.equal(textOf(forestA, 'b1'), 'B 接着改')
})

test('幂等：重复交换不增长冲突（同一条冲突按同一个格去重）', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 2000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 1000 })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 版'))))
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 版'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())

  await a.engine.pull()
  await b.engine.pull()
  const once = conflictsOf(forestA, 'b1')
  assert.equal(once.length, 1)

  // 再换两轮（游标已推进 ⇒ 拉不到新包，但「重复应用同一批」也是要防的）
  await a.engine.pull()
  await b.engine.pull()
  await a.engine.pull()
  await b.engine.pull()
  assert.equal(conflictsOf(forestA, 'b1').length, 1, '重复交换不许让冲突增长')
  assert.equal(conflictsOf(forestB, 'b1').length, 1)
})

test('冲突格随普通格同步：新设备冷启动也能看到（不靠输家那台在线）', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 2000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 1000 })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 版'))))
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 版'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  await a.engine.pull()
  await b.engine.pull()

  // A 拍一份快照（带上冲突格），再从零冷启动一台新设备
  await a.engine.snapshot()
  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, forest: forestC, wall: 3000 })
  await c.engine.bootstrap()

  const conflicts = conflictsOf(forestC, 'b1')
    assert.equal(conflicts.length, 1, '新设备从快照里读到冲突记录 —— 输家不依赖原设备在线')
  assert.equal(plainText((conflicts[0]!.value as { runs: Parameters<typeof plainText>[0] }).runs), 'B 版')
})

test('冲突格形状：值是 {cellKey, value, hlc, carrier}，版本派生自输家', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 2000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 1000 })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 版'))))
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 版'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  await a.engine.pull()

  const entry = conflictsOf(forestA, 'b1')[0]!
  assert.equal(entry.cellKey, 'b:b1#content')
  // 输家是 B 的那一份 ⇒ 版本与 carrier 都指向 dev-b
  assert.equal(entry.hlc.dev, 'dev-b', '版本派生自输家，不是写下这条冲突的设备')
  assert.equal(entry.carrier.dev, 'dev-b')
  assert.equal(entry.carrier.seq, 1, 'carrier 指向输家所在的包')
  assert.ok(Array.isArray((entry.value as { runs: unknown }).runs))
})

test('冲突格地址是确定性哈希：不含正文，且两台设备算出同一个地址', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 2000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 1000 })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 的版本'))))
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 的版本'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  await a.engine.pull()
  await b.engine.pull()

  const entryA = conflictsOf(forestA, 'b1')[0]!
  const entryB = conflictsOf(forestB, 'b1')[0]!
  const keyA = conflictCellKey('b1', entryA)
  const keyB = conflictCellKey('b1', entryB)
  assert.equal(keyA, keyB, '同一条冲突在两台设备上必须是同一个格地址（否则会互报冲突）')
  assert.match(keyA, /^b:b1#conflict:[0-9a-f]{32}$/, '地址是 `b:<id>#conflict:<哈希>`')
  assert.equal(keyA.includes('A 的版本'), false, '地址里不含正文')
  assert.equal(keyA.includes('B 的版本'), false)
})

async function commonSnapshot() {
  const remote = new MemoryStore()
  const source = device({ dev: 'seed', store: remote, forest: seed(), wall: 10 })
  source.kb.tx((tx) => tx.patch('b1', (b) => { b.props = { _icon: 'lucide:star' } }))
  await source.engine.snapshot()
  const join = async (dev: string, wall: number) => {
    const book = new MemoryBook()
    const d = device({ dev, store: remote, forest: new BlockStore([]), book, wall })
    await d.engine.bootstrap()
    return { ...d, book, push: () => pushAll(d.engine, d.store, () => d.clock.tick()) }
  }
  return { remote, join }
}

test('离线清空与设值竞争：清空先后两种时钟，交换两轮、冷启和解决回传均收敛', async () => {
  for (const clearWins of [true, false]) {
    const { join } = await commonSnapshot()
    const a = await join('a', clearWins ? 300 : 100)
    const b = await join('b', 200)
    a.kb.tx((tx) => tx.clearProp('b1', '_icon'))
    b.kb.tx((tx) => tx.setProp('b1', '_icon', 'lucide:heart'))
    await a.push()
    await b.push()
    for (const d of [a, b]) assert.equal((await d.engine.pull()).conflicts.size, 1)
    const c = await join('c', 400)
    for (const d of [a, b, c]) {
      assert.equal((await d.push()).cells, 0)
      assert.equal((await d.engine.pull()).conflicts.size, 0)
      assert.equal(d.kb.get('b1')?.props?._icon, clearWins ? undefined : 'lucide:heart')
      const entries = conflictsOf(d.store, 'b1')
      assert.equal(entries.length, 1)
      assert.equal(entries[0]!.cellKey, 'b:b1#p:_icon')
      assert.equal(entries[0]!.value, clearWins ? 'lucide:heart' : undefined)
      assert.deepEqual(entries, conflictsOf(a.store, 'b1'))
    }
    const block = c.kb.get('b1')!
    c.kb.tx((tx) => applyResolution(tx, { block, entry: entriesOf(block)[0]!, action: 'take' }))
    await c.push()
    for (const d of [a, b, await join('d', 500)]) {
      assert.equal((await d.engine.pull()).conflicts.size, 0)
      assert.deepEqual(conflictsOf(d.store, 'b1'), [])
      assert.equal(d.kb.get('b1')?.props?._icon, clearWins ? 'lucide:heart' : undefined)
    }
  }
})

test('首次写入、普通清空、清空后顺序重填都没有冲突', async () => {
  const { join } = await commonSnapshot()
  const a = await join('a', 300)
  const b = await join('b', 100)
  for (const fill of ['blue', undefined, 'red']) {
    const [from, to] = fill === undefined ? [b, a] : [a, b]
    from.kb.tx((tx) => fill === undefined ? tx.clearProp('b1', '_fill') : tx.setProp('b1', '_fill', fill))
    assert.equal((await from.push()).cells, 1)
    assert.equal((await to.engine.pull()).conflicts.size, 0)
    assert.equal(to.kb.get('b1')?.props?._fill, fill)
    assert.deepEqual(conflictsOf(to.store, 'b1'), [])
  }
})

test('属性的本地时间各自保留，改正文时才随内容发出，单改时间不重发', async () => {
  const { join } = await commonSnapshot()
  const a = await join('a', 100)
  const b = await join('b', 200)
  a.kb.tx((tx) => {
    tx.setProp('b1', '_fill', 'blue')
    tx.patch('b1', (block) => { block.modified = 101 })
  })
  b.kb.tx((tx) => {
    tx.setProp('b1', '_icon', 'lucide:heart')
    tx.patch('b1', (block) => { block.modified = 202 })
  })
  const check = checkAfterPropSync(a.store, b.store, 'b1')
  await a.push()
  await b.push()
  await a.engine.pull()
  await b.engine.pull()
  check()
  a.kb.tx((tx) => tx.patch('b1', (block) => {
    writeBlockContent(block, textRuns('改过正文'))
    block.modified = 303
  }))
  assert.equal((await a.push()).cells, 1)
  await b.engine.pull()
  assert.equal(textOf(b.store, 'b1'), '改过正文')
  assert.equal(b.kb.get('b1')!.modified, 303)
  a.kb.tx((tx) => tx.patch('b1', (block) => { block.modified = 404 }))
  assert.equal((await a.push()).cells, 0)
})

test('属性名以 #content 结尾时仍按属性值比较', async () => {
  const { join } = await commonSnapshot()
  const a = await join('a', 100)
  const b = await join('b', 200)
  for (const value of ['初稿', '修订']) {
    a.kb.tx((tx) => tx.setProp('b1', 'note#content', value))
    assert.equal((await a.push()).cells, 1)
    await b.engine.pull()
    assert.equal(b.kb.get('b1')?.props?.['note#content'], value)
  }
})

test('离线改整块底色不发布旧正文，另一台的新正文和底色都保留', async () => {
  const { join } = await commonSnapshot()
  const a = await join('a', 300)
  const b = await join('b', 100)
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('新正文'))))
  await b.push()
  a.kb.tx((tx) => tx.setProp('b1', '_fill', 'blue'))
  assert.equal((await a.push()).cells, 1)
  for (const d of [a, b, await join('c', 400)]) {
    assert.equal((await d.engine.pull()).conflicts.size, 0)
    assert.equal(textOf(d.store, 'b1'), '新正文')
    assert.equal(d.kb.get('b1')?.props?._fill, 'blue')
    assert.deepEqual(conflictsOf(d.store, 'b1'), [])
  }
})

test('只含图标的包夹在两个正文包之间，不会抹掉原有的正文版本', async () => {
  const { join } = await commonSnapshot()
  const a = await join('a', 300)
  const b = await join('b', 200)
  const c = await join('c', 100)
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 版'))))
  b.kb.tx((tx) => tx.patch('b1', (blk) => { blk.props!._icon = 'lucide:heart' }))
  c.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('C 版'))))
  await a.push()
  assert.equal((await b.push()).cells, 1)
  await c.push()
  for (const d of [a, b, c, await join('d', 400)]) {
    await d.engine.pull()
    assert.equal(textOf(d.store, 'b1'), 'A 版')
    assert.equal(d.kb.get('b1')?.props?._icon, 'lucide:heart')
    assert.equal(conflictsOf(d.store, 'b1').length, 1)
    assert.deepEqual(conflictsOf(d.store, 'b1'), conflictsOf(a.store, 'b1'))
  }
})

test('冲突簿记读取失败时保留本机正文，重试后两版均可找回', async () => {
  const { remote, join } = await commonSnapshot()
  const a = await join('a', 300)
  const b = await join('b', 100)
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 版'))))
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 版'))))
  await a.push()
  await b.push()
  const readHashes = b.book.hashesOfBlocks
  b.book.hashesOfBlocks = async () => { throw new Error('read failed') }
  await assert.rejects(b.engine.pull(), /read failed/)
  assert.equal(textOf(b.store, 'b1'), 'B 版')
  b.book.hashesOfBlocks = readHashes
  const retry = device({ dev: 'b', store: remote, forest: b.store, book: b.book, wall: 400 })
  assert.equal((await retry.engine.pull()).conflicts.size, 1)
  assert.equal(textOf(b.store, 'b1'), 'A 版')
  const [entry] = conflictsOf(b.store, 'b1')
  assert.equal(plainText((entry!.value as { runs: Parameters<typeof plainText>[0] }).runs), 'B 版')
})

test('保留当前或两个都留后冷启动，迟到的原包不应重新生成已解决的冲突', async () => {
  for (const action of ['keep', 'both'] as const) {
    const { remote, join } = await commonSnapshot()
    const a = await join('a', 300)
    const b = await join('b', 100)
    a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 版'))))
    b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 版'))))
    await a.push()
    await b.push()
    await a.engine.pull()
    const block = a.kb.get('b1')!
    a.kb.tx((tx) => applyResolution(tx, { block, entry: entriesOf(block)[0]!, action, place: { parentId: null, index: 1 } }))
    await a.push()
    const c = await join('c', 400)
    const [name] = await remote.list('logs/b/')
    const bytes = await remote.get(name!)
    await remote.delete(name!)
    const d = await join('d', 500)
    await remote.put(name!, bytes!)
    for (const peer of [b, c, d]) {
      assert.equal((await peer.engine.pull()).conflicts.size, 0)
      assert.deepEqual(conflictsOf(peer.store, 'b1'), [])
      assert.deepEqual(peer.store.blocks.map((x) => [x.id, plainText(x.content)]), a.store.blocks.map((x) => [x.id, plainText(x.content)]))
    }
  }
})

test('并发清空属性落败：重载后仍可改用清空版本', async () => {
  const remote = new MemoryStore()
  const a = device({ dev: 'dev-a', store: remote, forest: seed(), wall: 1000 })
  const b = device({ dev: 'dev-b', store: remote, forest: seed(), wall: 2000 })
  a.kb.tx((tx) => tx.setProp('b1', '_icon', 'lucide:star'))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()
  a.kb.tx((tx) => tx.clearProp('b1', '_icon'))
  b.kb.tx((tx) => tx.setProp('b1', '_icon', 'lucide:heart'))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  await b.engine.pull()

  const block = b.kb.get('b1')!
  assert.equal(block.props?._icon, 'lucide:heart')
  assert.equal(entriesOf(block).length, 1)
  const reopened = new MemoryKb(new BlockStore(JSON.parse(JSON.stringify([block]))))
  const live = reopened.get('b1')!
  assert.ok(isConflictEntries(live.props?._conflicts))
  const [entry] = entriesOf(live)
  assert.ok(entry)
  assert.equal(entry.cellKey, 'b:b1#p:_icon')
  assert.equal(entry.value, undefined)
  await b.engine.snapshot()
  const c = device({ dev: 'dev-c', store: remote, forest: new BlockStore([]), wall: 3000 })
  // 只查快照本身，重放日志可能重新生成冲突，掩盖快照漏写。
  await c.engine.bootstrap({ tail: false })
  assert.deepEqual(conflictsOf(c.store, 'b1'), [entry])
  reopened.tx((tx) => applyResolution(tx, { block: live, entry, action: 'take' }))
  assert.equal(reopened.get('b1')!.props?._icon, undefined)
  assert.deepEqual(entriesOf(reopened.get('b1')!), [])
})

test('冲突格往返区分清空、显式 null 和解决冲突，缺值只允许标量属性格', () => {
  const source = {
    cellKey: 'b:b1#p:field',
    hlc: { wall: 1000, counter: 0, dev: 'dev-a' },
    carrier: { dev: 'dev-a', seq: 2 },
  }
  for (const value of [undefined, null, 'text']) {
    const entry = { ...source, value }
    const cell = conflictCellOf('b1', entry)
    assert.deepEqual(entryOfCell(JSON.parse(JSON.stringify(cell))), entry)
    assert.deepEqual(entryOfCell(JSON.parse(encodeCell(cell))), entry)
    assert.deepEqual(foldConflictCells([entry], [{ ...cell, value: undefined }]), [])
    assert.equal(entryOfCell({ ...cell, key: cell.key + '0' }), null)
  }
  for (const cellKey of ['b:b1#content', 'b:b1#exist', 'b:b1#tag:x', 'b:#p:field', 'b:b1#p:', 'x#p:field']) {
    const invalid = { ...source, cellKey }
    assert.equal(isConflictEntries([invalid]), false)
    assert.deepEqual(entriesOf({ props: { _conflicts: [invalid] } }), [])
    assert.equal(entryOfCell({ key: conflictCellKey('b1', invalid), value: invalid, v: { hlc: source.hlc, seq: 2 } }), null)
  }
  assert.equal(isConflictEntries([{ ...source, carrier: {} }]), false)
  assert.equal(isConflictEntries([{ ...source, hlc: {} }]), false)
})

test('集合属性删光：折回空集删键，两端指纹一致（不留 `[]` 空壳）', async () => {
  /**
   * 这条钉的是 `translate.ts` 的折回出口：本地 `setTags(id, [])` 摘键，
   * 折回若写 `_tags: []` 就一个「键在值是空数组」、一个「键不在」——功能等价、指纹不等。
   * 同一形状对 `_lists`／`_aliases`／`_conflicts` 都成立，所以断言选一条代表路径。
   */
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 1000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 2000 })

  // 先给这块挂一个标签，同步到两端（折回要有一个「非空的集合」才有删光的动作）
  a.kb.tx((tx) => tx.setTags('b1', ['t1']))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()
  assert.deepEqual(forestB.undoLookup().get('b1')!.props?._tags, ['t1'], '基线：两端都有这个标签')

  // 再删光：本地摘键，折回必须也发删除
  a.kb.tx((tx) => tx.setTags('b1', []))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()

  assert.equal(forestA.undoLookup().get('b1')!.props?._tags, undefined, 'A 上键被摘掉')
  assert.equal(forestB.undoLookup().get('b1')!.props?._tags, undefined, 'B 拉到的是删除，不是空数组')
  assert.equal(forestFingerprint(forestA.blocks), forestFingerprint(forestB.blocks), '两端指纹一致')
})

test('解决冲突：清掉 `_conflicts` 之后，另一台拉到也一并清掉（删除是同步的格）', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 2000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 1000 })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 版'))))
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 版'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  await a.engine.pull()
  await b.engine.pull()
  assert.equal(conflictsOf(forestA, 'b1').length, 1, '先确认冲突存在')

  // A 解决冲突（清空 `_conflicts`），再推一轮
  a.kb.tx((tx) => tx.setProp('b1', '_conflicts', []))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()

  assert.equal(conflictsOf(forestA, 'b1').length, 0, 'A 上冲突已清')
  assert.equal(conflictsOf(forestB, 'b1').length, 0, 'B 拉到「删除」之后也一并清掉')
})

test('非正文格也走同一条路：并发改同一属性各存一份', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 2000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 1000 })

  a.kb.tx((tx) => tx.setProp('b1', '_icon', 'lucide:star'))
  b.kb.tx((tx) => tx.setProp('b1', '_icon', 'lucide:heart'))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  await a.engine.pull()
  await b.engine.pull()

  const entryA = conflictsOf(forestA, 'b1')
  const entryB = conflictsOf(forestB, 'b1')
  assert.equal(entryA.length, 1, '属性并发也是冲突')
  assert.equal(entryA[0]!.cellKey, 'b:b1#p:_icon', '冲突指向属性格')
  assert.equal((entryA[0]!.value as string), 'lucide:heart', '输家是 B 的写法')
  assert.deepEqual(entryA, entryB)
  assert.equal(forestA.undoLookup().get('b1')!.props?._icon, 'lucide:star', '赢家生效')
})

test('相邻块不受牵连：只有被并发改的那块带冲突记录', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 2000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 1000 })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 版'))))
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 版'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  await a.engine.pull()
  await b.engine.pull()

  assert.equal(conflictsOf(forestA, 'b2').length, 0, '邻居块不该有冲突记录')
  assert.equal(textOf(forestA, 'b2'), '邻居', '邻居正文原样')
})

test('解决冲突（两个都留）跨设备收敛：条目清空，另一台也看见新兄弟块', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 2000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 1000 })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 版'))))
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 版'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  await a.engine.pull()
  await b.engine.pull()
  assert.equal(conflictsOf(forestA, 'b1').length, 1, '先确认冲突存在')

  // A 决定「两个都留」：新兄弟块插在原块之后，条目摘掉
  const live = forestA.undoLookup().get('b1')!
  const entry = entriesOf(live)[0]!
  const at = forestA.blocks.findIndex((x) => x.id === 'b1')
  a.kb.tx((tx) => applyResolution(tx, { block: live, entry, action: 'both', place: { parentId: null, index: at + 1 } }))

  assert.equal(conflictsOf(forestA, 'b1').length, 0, 'A 上冲突已解决')
  assert.equal(forestA.blocks.length, 3, 'A 多出一个兄弟块')

  // 推给 B：B 拉到的是「条目删除 ＋ 新块 genesis」两件事
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()

  assert.equal(conflictsOf(forestB, 'b1').length, 0, 'B 上的冲突也清掉了（删除是同步的格）')
  assert.equal(forestB.blocks.length, 3, 'B 也看见那个新兄弟块')
  const texts = forestB.blocks.map((x) => plainText(x.content)).sort()
  assert.deepEqual(texts, ['B 版', 'A 版', '邻居'].sort(), '两版都在，原块仍是赢家那份')
  /**
   * **不比整树指纹**：`modified` 是「最后一次改动时刻」，A 摘 `_conflicts` 时刷新了它，
   * 而按既有口径**属性写入不产生正文格**（`pack.ts` 的「正文格只看内容变没变」），
   * 这个时刻本来就不随格同步。收敛的是**内容与属性**：逐块比。
   */
  const shapeOf = (forest: typeof forestA) =>
    forest.blocks.map((b) => ({
      id: b.id,
      content: plainText(b.content),
      props: Object.fromEntries(Object.entries(b.props ?? {}).filter(([k]) => k !== '_conflicts')),
    }))
  assert.deepEqual(shapeOf(forestB), shapeOf(forestA), '两台收敛到同一份内容与属性')
})

test('两个都留：新块保留数据属性，但不复制地址／露面／身份／冲突记录', () => {
  const source = {
    ...mkBlock('原', {
      props: {
        _aliases: ['名字'],
        _lists: ['page'],
        _date: '2026-12-04',
        _kind: 'status',
        _automation: { trigger: 'x' },
        _conflicts: [{ cellKey: 'b:b1#content' }],
        _icon: 'lucide:star',
        _tags: ['t1'],
        custom: { deep: [1] },
      },
    }),
    id: 'b1',
  }
  const props = forkPropsOf(source)
  assert.equal(props._aliases, undefined, '地址不能复制（全局唯一）')
  assert.equal(props._lists, undefined, '露面不能复制（页/标签是身份）')
  assert.equal(props._date, undefined, '日记天不能复制')
  assert.equal(props._kind, undefined, '字段定义不能复制')
  assert.equal(props._automation, undefined, '自动化不能复制（否则跑两遍）')
  assert.equal(props._conflicts, undefined, '新块没有那条冲突')
  assert.equal(props._icon, 'lucide:star', '图标属于数据')
  assert.deepEqual(props._tags, ['t1'], '标签归属属于数据')
  assert.deepEqual(props.custom, { deep: [1] }, '自定义属性属于数据')
  assert.notEqual(props.custom, source.props!.custom, '深拷贝：两块不能共享同一个对象')
})

test('解决冲突后换新引擎 push：删除格照样发出去（生产形状：每轮一个新引擎）', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 2000 })
  const bookB = new MemoryBook()
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, book: bookB, wall: 1000 })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 版'))))
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 版'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  await b.engine.pull()
  assert.equal(conflictsOf(forestB, 'b1').length, 1)

  // B 解决：改用另一版（B 自己那份）
  const live = forestB.undoLookup().get('b1')!
  const entry = entriesOf(live)[0]!
  b.kb.tx((tx) => applyResolution(tx, { block: live, entry, action: 'take' }))
  assert.equal(conflictsOf(forestB, 'b1').length, 0)

  // 生产里每次同步都新建引擎（`base` 为空）——删除格只能靠持久簿记发现
  const engine2 = new SyncEngine({
    store: remote,
    sealer: plainSealer(),
    book: bookB,
    lib: localOf(forestB),
    opts: { dev: 'dev-b', schema: 19, epoch: 1, now: () => 1000 },
  })
  const clock2 = new HlcClock('dev-b', { wall: 0, counter: 0 }, () => 1000)
  await pushAll(engine2, forestB, () => clock2.tick())

  await a.engine.pull()
  assert.equal(conflictsOf(forestA, 'b1').length, 0, 'A 上的冲突必须被那条删除格带走')
  assert.equal(textOf(forestA, 'b1'), 'B 版', '「改用另一版」的结果也要到 A')
})

test('一边删、一边改：两边的编辑都以冲突条目保存，且「恢复」把它带回来', async () => {
  /**
   * 探针（2026-12-03）揭示的两个事实，这条一起钉住：
   *   ① A 删块、B 改正文 ⇒ 合并后块是 deleted，**B 的正文没丢**（在 content 冲突条目里），
   *      同时还有一条 exist 冲突 —— 两条都要在，否则用户无从知道「改的那份去哪了」；
   *   ② 块处于软删态时**属性写不了**（`Tx.require` 只认可见块）⇒ 解决必须先把块恢复，
   *      动作做完再按意图落回删除态。不这样的话条目永远摘不掉。
   */
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 2000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 1000 })

  a.kb.tx((tx) => tx.remove('b1'))
  b.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('B 改的'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  await a.engine.pull()
  await b.engine.pull()

  const live = forestA.undoLookup().get('b1')!
  assert.ok(isDeleted(live), '删除赢：块在回收站里')
  const keys = entriesOf(live).map((e) => e.cellKey).sort()
  assert.deepEqual(keys, ['b:b1#content', 'b:b1#exist'], '两条冲突都在：正文的与存在的')
  const contentEntry = entriesOf(live).find((e) => e.cellKey === 'b:b1#content')!
  assert.equal(
    plainText((contentEntry.value as { runs: Parameters<typeof plainText>[0] }).runs),
    'B 改的',
    'B 那一份正文原样保存（没丢）',
  )

  /**
   * **两个决定，两步**：`exist` 管「这块在不在」，`content` 管「正文是哪一版」——
   * 它们是两条独立冲突，一次解决一条（这正是「每条冲突一个格地址」的用途）。
   * 恢复只把块带回可见树，正文仍是赢家那份；要让 B 的版本生效得再点一次「改用另一版」。
   */
  const existEntry = entriesOf(live).find((e) => e.cellKey === 'b:b1#exist')!
  a.kb.tx((tx) => applyResolution(tx, { block: live, entry: existEntry, action: 'flip' }))
  const after = forestA.undoLookup().get('b1')!
  assert.equal(isDeleted(after), false, '块回到可见树里')
  assert.equal(plainText(after.content), '原文', '恢复不动正文：正文那条冲突还没决')
  assert.equal(entriesOf(after).length, 1, '只解决了 exist 那条，正文冲突还在')

  const contentRest = entriesOf(after)[0]!
  assert.equal(contentRest.cellKey, 'b:b1#content')
  a.kb.tx((tx) => applyResolution(tx, { block: after, entry: contentRest, action: 'take' }))
  assert.equal(plainText(forestA.undoLookup().get('b1')!.content), 'B 改的', '改用另一版 ⇒ B 的编辑拿回来')
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()
  assert.equal(entriesOf(forestB.undoLookup().get('b1')!).length, 0, 'B 也清空了')
  assert.equal(isDeleted(forestB.undoLookup().get('b1')!), false, 'B 上这块也回到可见树里')
})

/* ---------------- 多值属性跨设备收敛 ---------------- */

test('真并发：双端各往同一个多值属性加不同的值，交换后两边都在且无冲突', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 1000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 2000 })

  // 基线（含一个多值属性值）先同步到双方，让两台都有同一个起点与格簿
  a.kb.tx((tx) => tx.setProp('b1', 'p-multi', ['x']))
  b.kb.tx((tx) => tx.setProp('b1', 'p-multi', ['x']))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()

  // 两台在看不到对方的情况下各加一个值
  a.kb.tx((tx) => tx.setProp('b1', 'p-multi', ['x', 'a']))
  b.kb.tx((tx) => tx.setProp('b1', 'p-multi', ['x', 'b']))
  const check = checkAfterPropSync(forestA, forestB, 'b1')
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())

  const pulledByA = await a.engine.pull()
  const pulledByB = await b.engine.pull()

  assert.equal(pulledByA.conflicts.size, 0, '不同元素各自独立，不该判成整数组冲突')
  assert.equal(pulledByB.conflicts.size, 0)
  const valA = forestA.undoLookup().get('b1')!.props?.['p-multi'] as string[]
  const valB = forestB.undoLookup().get('b1')!.props?.['p-multi'] as string[]
  assert.deepEqual([...valA].sort(), ['a', 'b', 'x'], 'A 上两个新增都在')
  assert.deepEqual([...valB].sort(), ['a', 'b', 'x'], 'B 上两个新增都在')
  check()
})

test('真并发：一台删一个多值、另一台加另一个多值，交换后收敛', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 1000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 2000 })

  a.kb.tx((tx) => tx.setProp('b1', 'p-multi', ['x', 'y']))
  b.kb.tx((tx) => tx.setProp('b1', 'p-multi', ['x', 'y']))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()

  a.kb.tx((tx) => tx.setProp('b1', 'p-multi', ['y']))
  b.kb.tx((tx) => tx.setProp('b1', 'p-multi', ['x', 'y', 'z']))
  const check = checkAfterPropSync(forestA, forestB, 'b1')
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  await a.engine.pull()
  await b.engine.pull()

  assert.deepEqual(forestA.undoLookup().get('b1')!.props?.['p-multi'], ['y', 'z'])
  assert.deepEqual(forestB.undoLookup().get('b1')!.props?.['p-multi'], ['y', 'z'])
  check()
})

test('真并发：双端各加一个选项记录，交换后两个选项都在且收敛', async () => {
  const remote = new MemoryStore()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, forest: forestA, wall: 1000 })
  const b = device({ dev: 'dev-b', store: remote, forest: forestB, wall: 2000 })

  a.kb.tx((tx) => tx.setProp('b2', '_choices', [{ id: 'c1', label: '甲' }]))
  b.kb.tx((tx) => tx.setProp('b2', '_choices', [{ id: 'c1', label: '甲' }]))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()

  a.kb.tx((tx) => tx.setProp('b2', '_choices', [{ id: 'c1', label: '甲' }, { id: 'c2', label: '乙' }]))
  b.kb.tx((tx) => tx.setProp('b2', '_choices', [{ id: 'c1', label: '甲' }, { id: 'c3', label: '丙' }]))
  const check = checkAfterPropSync(forestA, forestB, 'b2')
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())
  const pulledByA = await a.engine.pull()
  const pulledByB = await b.engine.pull()

  assert.equal(pulledByA.conflicts.size, 0)
  assert.equal(pulledByB.conflicts.size, 0)
  const idsA = ((forestA.undoLookup().get('b2')!.props!._choices as { id: string }[]) ?? []).map((c) => c.id).sort()
  const idsB = ((forestB.undoLookup().get('b2')!.props!._choices as { id: string }[]) ?? []).map((c) => c.id).sort()
  assert.deepEqual(idsA, ['c1', 'c2', 'c3'])
  assert.deepEqual(idsB, ['c1', 'c2', 'c3'])
  check()
})
