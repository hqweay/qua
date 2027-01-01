/**
 * **假 S3 端到端**：两台设备、一个哑存储、真加密，跑完整收敛。
 *
 * 这是步 4 的验收判据（`待定-同步设计（第一性原理稿）` §12）。它证明的是
 * **协议是通的**——前四步各自的单元都绿了，但那不说明它们串起来能收敛：
 *   · 单元测的是「格代数对不对」「信封对不对」；
 *   · 这里测的是「A 写 → 打包 → 封 → 上传 → B 拉 → 解 → 合并 → 翻 op → 应用」整条链。
 *
 * 判据与既有决策的验收锚点同形：**双库收敛，指纹相等；名字不含块 id／别名**。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { DOC_TREE_BLOCK_ID, docTreeEntriesOf } from '../src/core/doctree/doc-tree.ts'
import { writeDocTreeInTx } from '../src/core/doctree/write.ts'
import { mkPageBlock } from '../src/core/identity/pages.ts'
import { canWriteText } from '../src/core/model/types.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { plainText } from '../src/core/model/runs.ts'
import { parseManifest, parseManifestName } from '../src/core/sync/snapshot-v2.ts'
import { walkForest } from '../src/core/model/walk.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { applyOps, forestFingerprint } from '../src/core/kb/diff.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { Op } from '../src/core/kb/types.ts'
import { validate } from '../src/core/kb/validate.ts'
import { readAutomation } from '../src/core/automation/automation.ts'
import type { CellVersion } from '../src/core/sync/cells.ts'
import { SyncEngine, parsePackName, type LocalLibrary, type RemoteStore, type Sealer, type SyncBookkeeping } from '../src/core/sync/engine.ts'
import { HlcClock } from '../src/core/sync/hlc.ts'
import type { Pack } from '../src/core/sync/pack.ts'
import { cellsOfBlock } from '../src/core/sync/pack.ts'
import { cellsToOps } from '../src/core/sync/translate.ts'
import type { BookkeepingDelta, BookkeepingSnapshot } from '../src/core/sync/engine.ts'
import type { BlockPlace } from '../src/core/sync/pack.ts'
import type { PackCtx } from '../src/core/sync/merge.ts'
import {
  deriveSubkeys,
  initCrypto,
  newRootKey,
  open,
  sealContent,
  sealUnique,
} from '../electron/sync/envelope.ts'
import { blockPageOf, checkAfterPropSync, pushAll } from './sync-fixtures.ts'

await initCrypto()

/* ------------------------------------------------------------ 三个假件 */

/** **内存哑存储**：S3 的三个动作（PUT / GET / LIST），零语义 */
class MemoryStore implements RemoteStore {
  private readonly objects = new Map<string, Uint8Array>()
  puts = 0
  gets = 0

  async put(name: string, bytes: Uint8Array): Promise<void> {
    this.puts++
    this.objects.set(name, bytes)
  }
  /**
   * 让 GET 的完成顺序与调用顺序相反：并发取包时，若应用也按完成序，
   * 「父先于子」就会破。用来钉住「并发取、按序应用」。
   */
  reverseGetDelay = false
  async get(name: string): Promise<Uint8Array | undefined> {
    this.gets++
    if (this.reverseGetDelay) {
      const seq = Number(/(\d{12})$/.exec(name)?.[1] ?? '0')
      // 序号越大，回得越快 ⇒ 完成序与 seq 序相反
      await new Promise<void>((r) => setTimeout(r, Math.max(0, 20 - seq * 10)))
    }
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
  /** 供断言用：存储里有什么名字（验证「名字不含明文」） */
  names(): string[] {
    return [...this.objects.keys()].sort()
  }
  /** 供断言用：某个对象的字节 */
  raw(name: string): Uint8Array | undefined {
    return this.objects.get(name)
  }
  /** 供断言用：包名（`logs/<设备>/<序号>`） */
  packs(): string[] {
    return this.names().filter((n) => /^logs\/[^/]+\/\d{12}$/.test(n))
  }
  /** 供断言用：总字节数 */
  size(): number {
    let n = 0
    for (const b of this.objects.values()) n += b.length
    return n
  }
}

/** **真加密**（libsodium）：把信封包成引擎要的端口 */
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

/** **内存簿记**（真实现落 SQLite；这里只要形状对） */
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
  /** 版本查询次数与每次的键数：用来断言「一轮 pull 只查一次」 */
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

/** **一台设备的本地库**（接真 BlockStore） */
function localOf(store: BlockStore): LocalLibrary & { ensureCalls: number[] } {
  const ensureCalls: number[] = []
  return {
    ensureCalls,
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
    /** 一棵子树的 id（含软删后代）：远端 purge 的级联读面 */
    subtreeIds: async (ids) => {
      const l = store.undoLookup()
      const out = new Set<string>()
      for (const id of ids) {
        const b = l.get(id)
        if (!b) continue
        walkForest([b], (x) => out.add(x.id), { includeDeleted: true })
      }
      return [...out]
    },
    /** 测试夹具的模型就是整库：预取是 no-op；落盘是内存，恒成功 */
    ensure: async (ids: readonly string[]) => {
      ensureCalls.push(ids.length)
    },
    flush: async () => true,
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

/* ------------------------------------------------------------ 夹具 */

function seed(): BlockStore {
  const tag = { ...mkBlock('', { created: 1, modified: 1, props: { _aliases: ['工作'], _lists: ['tag'] } }), id: 'tag1' }
  const a = { ...mkBlock('第一块', { created: 2, modified: 2, props: { _tags: ['tag1'] } }), id: 'b1' }
  const b = { ...mkBlock('第二块', { created: 3, modified: 3 }), id: 'b2' }
  const forest = [a, b, tag]
  normalizeOrds(forest)
  return new BlockStore(forest)
}

/**
 * **一个尽量“全形状”的库**：页＋三级子块、日记（正文受保护）、标签、软删块、自定义属性。
 * 它是同步契约的回归网：任何「某一类块/格发不出去或翻不回合法 op」的问题都应该在这里红。
 */
function kitchenSink(): BlockStore {
  const tag = { ...mkBlock('', { created: 1, modified: 1, props: { _aliases: ['工作'], _lists: ['tag'] } }), id: 'tag1' }
  const page = {
    ...mkBlock('项目页', { created: 2, modified: 2, props: { _aliases: ['项目'], _lists: ['page'], _icon: 'lucide:folder' } }),
    id: 'p1',
  }
  const grand = { ...mkBlock('孙块', { created: 4, modified: 4 }), id: 'c2' }
  const child = { ...mkBlock('子块', { created: 3, modified: 3, props: { _tags: ['tag1'], custom: { deep: [1] } } }), id: 'c1' }
  child.children = [grand]
  page.children = [child]
  const journal = { ...mkBlock('', { created: 5, modified: 5, props: { _date: '2026-12-04' } }), id: 'j1' }
  const dayChild = { ...mkBlock('今天的块', { created: 6, modified: 6 }), id: 'd1' }
  journal.children = [dayChild]
  const gone = { ...mkBlock('被删的块', { created: 7, modified: 7, props: { _deletedAt: 8 } }), id: 'x1' }
  const forest = [page, journal, tag, gone]
  normalizeOrds(forest)
  return new BlockStore(forest)
}

/** 造一台设备：库 ＋ 引擎（共享同一个存储与根钥匙） */
function device(args: {
  dev: string
  store: RemoteStore
  rootKey: Uint8Array
  forest: ReturnType<typeof seed>
  book?: MemoryBook
  /** 这台设备的墙钟偏移（毫秒）：用来造「一台快一天」这种偏斜 */
  wallSkew?: number
}) {
  const book = args.book ?? new MemoryBook()
  const clock = new HlcClock(args.dev, { wall: 0, counter: 0 })
  const lib = localOf(args.forest)
  const engine = new SyncEngine({
    store: args.store,
    sealer: realSealer(args.rootKey),
    book,
    lib,
    opts: { dev: args.dev, schema: 19, epoch: 1, now: () => Date.now() + (args.wallSkew ?? 0) },
  })
  return { engine, book, clock, store: args.forest, kb: new MemoryKb(args.forest), lib }
}

/* ------------------------------------------------------------ 判据 */

test('名字不含明文：存储里看不到块 id 与别名', () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })

  return pushAll(a.engine, a.store, () => a.clock.tick()).then(() => {
    const names = remote.names()
    assert.ok(names.length > 0, '必须真的写进去')
    for (const n of names) {
      assert.equal(n.includes('b1'), false, `名字不许含块 id：${n}`)
      assert.equal(n.includes('工作'), false, `名字不许含别名：${n}`)
      assert.equal(n.includes('第一块'), false, `名字不许含正文：${n}`)
    }
    // 字节里也不该有明文（加密生效）
    const bytes = remote.raw(names[0]!)!
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    assert.equal(text.includes('第一块'), false, '密文里不许有正文')
    assert.equal(text.includes('工作'), false, '密文里不许有别名')
  })
})

test('单设备：push 之后存储里有包，重拉不重复应用', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })

  const r1 = await pushAll(a.engine, a.store, () => a.clock.tick())
  assert.equal(r1.pushed, true)
  assert.ok(r1.cells > 0)

  // 没有新改动 ⇒ 第二次 push 不该发
  const r2 = await pushAll(a.engine, a.store, () => a.clock.tick())
  assert.equal(r2.pushed, false, '没有脏格就不该发包')
})

test('全形状库往返：空设备拉到页/三级子块/日记/标签/软删块后逐字节相同', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = kitchenSink()
  const forestB = new BlockStore([])
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  await pushAll(a.engine, a.store, () => a.clock.tick())
  const pulled = await b.engine.pull()
  assert.ok(pulled.ops > 0, '必须真的应用了 op')
  /**
   * 受保护正文（日记/只读类型）不发正文格，`modified` 只随正文格走 ⇒ 它在对端是新块
   * 的 genesis 时刻。这不是内容差异：比较时把这类块的 `modified` 归一。
   */
  const comparable = (store: BlockStore): string => {
    const clone = structuredClone(store.blocks) as Block[]
    walkForest(clone, (blk) => { if (!canWriteText(blk)) blk.modified = 0 }, { includeDeleted: true })
    return forestFingerprint(clone)
  }
  assert.equal(comparable(forestB), comparable(forestA), '整库逐字节相同（受保护块的 modified 除外）')
})

test('契约：每块发出的格翻回 op 之后都过收端校验（发送端不能产出非法流）', () => {
  const forest = kitchenSink()
  const lookup = forest.undoLookup()
  const places = placesOf(forest.blocks)
  const v = { hlc: { wall: 1000, counter: 0, dev: 'a' }, seq: 1 }
  walkForest(
    forest.blocks,
    (block) => {
      const cells = cellsOfBlock(block, v, undefined, undefined, places.get(block.id))
      const { ops } = cellsToOps(cells, (id) => ({ block: lookup.get(id), parent: lookup.parentOf(id) }))
      assert.deepEqual(validate(forest.blocks, ops), [], `块 ${block.id} 翻出的 op 被收端校验拒绝`)
    },
    { includeDeleted: true },
  )
})

test('双库收敛：A 改正文，B 拉下来后指纹相等', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()

  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  // A 打字
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 改过了'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())

  // B 拉
  const pulled = await b.engine.pull()
  assert.ok(pulled.packs >= 1, 'B 必须收到 A 的包')
  assert.ok(pulled.ops > 0, '必须真的应用了 op')

  assert.equal(forestFingerprint(forestB.blocks), forestFingerprint(forestA.blocks), 'B 必须与 A 逐字节相同')
})

test('并发取包时，应用仍按 seq 序（完成序反转也不乱）', async () => {
  /**
   * 并发取包之后，应用仍按 seq 序。这里让 GET 的完成顺序与 seq 相反，验证
   * 最终状态仍与源库一致。
   *
   * ⚠️ **它钉不住「中间态」**：三个包都改已有块，彼此没有父子依赖，所以即使
   * 反序应用，合并代数也会收敛到同一状态（实测：把应用改成反序，这条仍绿）。
   * 真正的中间态风险在「一个包里新建的父块与子块跨包」——那需要构造跨包父子，
   * 目前没有用例覆盖；这条测试只保证「并发取不会把最终结果搞乱」。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  // A 连做三次改动 ⇒ 三个包（seq 1/2/3）
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('第一次'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('第二次'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  a.kb.tx((tx) => tx.patch('b2', (blk) => writeBlockContent(blk, textRuns('第三次'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())

  remote.reverseGetDelay = true
  await b.engine.pull()
  assert.equal(
    forestFingerprint(forestB.blocks),
    forestFingerprint(forestA.blocks),
    '即使 GET 乱序返回，最终状态也必须与 A 相同（应用按 seq 序）',
  )
})

test('一轮 pull 只预取一次（预取也是跨进程读）', async () => {
  /**
   * `ensure` 把块从库里读进模型，生产是跨进程读。逐包预取 = 包数 × 一次 IPC，
   * 而它就在串行应用路径上。判据：多个包也只预取一次。
   *
   * 提前一次拿全集的 id 是逐包拿的超集——`isComplete` 会跳过已在工作集的块，
   * 所以不会多读；而包之间「前一个刚造出的父」本来就不在库里，不影响。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  for (const text of ['一', '二', '三']) {
    a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns(text))))
    await pushAll(a.engine, a.store, () => a.clock.tick())
  }

  b.lib.ensureCalls.length = 0
  const pulled = await b.engine.pull()
  assert.ok(pulled.packs >= 3, `必须收到至少 3 个包（实际 ${pulled.packs}）`)
  assert.equal(b.lib.ensureCalls.length, 1, `三个包只该预取一次，实际 ${b.lib.ensureCalls.length} 次`)
})

test('一轮 pull 只查一次版本表（成本与包数脱钩）', async () => {
  /**
   * `versionsOf` 在生产是一次跨进程查询。按包查就是「包数 × 一次往返」，
   * 而那一串恰好卡在串行应用路径上。判据：多个包也只查一次。
   *
   * 安全性的前提是「本轮已写下的版本优先于这份提前查到的」——由跨包父子那条覆盖。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  // 三个包
  for (const text of ['一', '二', '三']) {
    a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns(text))))
    await pushAll(a.engine, a.store, () => a.clock.tick())
  }

  b.book.versionCalls.length = 0
  const pulled = await b.engine.pull()
  assert.ok(pulled.packs >= 3, `必须收到至少 3 个包（实际 ${pulled.packs}）`)
  assert.equal(b.book.versionCalls.length, 1, `三个包只该查一次版本，实际 ${b.book.versionCalls.length} 次`)
})

test('设备时钟偏斜一天：慢钟设备后来写的仍能覆盖，快钟的旧写不冒充新', async () => {
  /**
   * 设备级偏斜从没测过——单元层测的是「同一组候选按 HLC 选」，而真实形状是
   * **整台设备的墙钟差一天**：一台快 24h，另一台正常。
   *
   * 判据是因果，不是墙钟：快钟设备先写、慢钟设备后写（看到过快钟的包），
   * 那么慢钟的写必须赢——它的墙钟数字更小，但它在因果上更晚。
   */
  const DAY = 24 * 60 * 60 * 1000
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestFast = seed()
  const forestSlow = seed()
  const fast = device({ dev: 'dev-fast', store: remote, rootKey, forest: forestFast, wallSkew: DAY })
  const slow = device({ dev: 'dev-slow', store: remote, rootKey, forest: forestSlow, wallSkew: 0 })

  // 快钟设备先写（墙钟数字比慢钟大一天）
  fast.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('快钟先写'))))
  await pushAll(fast.engine, fast.store, () => fast.clock.tick())

  // 慢钟设备拉到它，再写（因果上更晚，墙钟更小）
  await slow.engine.pull()
  slow.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('慢钟后写'))))
  await pushAll(slow.engine, slow.store, () => slow.clock.tick())

  // 快钟设备拉慢钟的包：慢钟的写是「看到过我之后写的」，必须赢
  await fast.engine.pull()
  const text = (f: typeof forestFast): string => plainText(f.blocks.find((x) => x.id === 'b1')!.content)
  assert.equal(text(forestFast), '慢钟后写', '因果上更晚的写必须赢，哪怕墙钟更小')
  assert.equal(text(forestSlow), '慢钟后写')
})

test('三设备收敛：并发写同一块 + 各改一块，三方最终一致', async () => {
  /**
   * 两台设备的并发早就有测试（冲突格、幂等），但**三台从没测过**。三台是「每台都
   * 可能看到不同的合并顺序」的最小形状：并发写同一格时按 HLC 判赢（同 wall 再按
   * dev 序），三台必须各自独立得出同一个赢家。
   *
   * ⚠️ 这条测试来自一个踩过的坑：写探针时 `lib.apply` 只调了 `store.apply(ops)`、
   * 漏了 `applyOps(blocks, ops, lookup)`——**模型根本没被改**，于是看起来「三台不收敛」，
   * 像是引擎 bug。生产的 apply 是两步：先改模型、再记 revision。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const forestC = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 写的'))))
  b.kb.tx((tx) => tx.patch('b2', (blk) => writeBlockContent(blk, textRuns('B 写的'))))
  c.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('C 写的'))))

  /** 只推被改过的块：生产按脏块推，整库推会让三份相同的基线格互相竞争 */
  const pushDirty = async (d: typeof a, ids: string[]) => {
    const lookup = d.store.undoLookup()
    const blocks = ids.map((id) => {
      const blk = lookup.get(id)!
      return { block: blk, place: { parent: lookup.parentOf(id), ord: blk.ord } }
    })
    return d.engine.push(() => d.clock.tick(), { blockIds: ids, blocks })
  }
  await pushDirty(a, ['b1'])
  await pushDirty(b, ['b2'])
  await pushDirty(c, ['b1'])

  for (const d of [a, b, c]) await d.engine.pull()

  const fa = forestFingerprint(forestA.blocks)
  assert.equal(forestFingerprint(forestB.blocks), fa, 'B 必须与 A 一致')
  assert.equal(forestFingerprint(forestC.blocks), fa, 'C 必须与 A 一致')
  // 赢家按 HLC 定：同一格并发写时三台各自独立得出同一个（不能各留各的）
  const b1Text = (f: typeof forestA): string => plainText(f.blocks.find((x) => x.id === 'b1')!.content)
  assert.equal(b1Text(forestB), b1Text(forestA))
  assert.equal(b1Text(forestC), b1Text(forestA))
})

test('跨包父子：父块在包 1、子块在包 2，反序完成仍建得出整棵树', async () => {
  /**
   * 这是「按 seq 序应用」真正保护的那一格：子块的 `place.parent` 指向一个
   * **更早的包里才出现**的父块。若应用按完成序（GET 乱序时可能后包先到），
   * 子块会找不到父 —— 而 `applyOps` 对「父不存在」是抛错，不是静默跳过。
   *
   * 判据：最终状态与源库逐字节相同，且过程中没有丢块。
   */
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = new BlockStore([])
  const kbA = new MemoryKb(forestA)
  const forestB = new BlockStore([])
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  // 包 1：新建父块（顶层）
  kbA.tx((tx) => tx.insert(mkBlock('父块', { created: 1, modified: 1 }), null, 0))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  const parentId = forestA.blocks[0]!.id

  // 包 2：在父块下建子块（place.parent 指向包 1 才出现的父）
  kbA.tx((tx) => tx.insert(mkBlock('子块', { created: 2, modified: 2 }), parentId, 0))
  await pushAll(a.engine, a.store, () => a.clock.tick())

  remote.reverseGetDelay = true
  await b.engine.pull()
  assert.equal(
    forestFingerprint(forestB.blocks),
    forestFingerprint(forestA.blocks),
    '跨包父子必须建得出整棵树',
  )
})

test('嵌套结构：子块的 place 也要发包，对端才造得出整棵树', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const page = { ...mkBlock('', { created: 1, modified: 1, props: { _aliases: ['页'], _lists: ['page'] } }), id: 'p1' }
  const child = { ...mkBlock('子块正文', { created: 2, modified: 2 }), id: 'c1' }
  page.children = [child]
  const forestA = new BlockStore([page])
  normalizeOrds(forestA.blocks)
  const forestB = new BlockStore([])

  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()

  assert.ok(forestB.undoLookup().get('p1'), '页面根要在')
  assert.ok(forestB.undoLookup().get('c1'), '子块必须被造出来：它的 place 格也在包里')
  assert.equal(forestFingerprint(forestB.blocks), forestFingerprint(forestA.blocks), '整棵树逐字节相同')
})

test('嵌套结构：改子块正文，增量 push 也要发出去', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const make = (): BlockStore => {
    const page = { ...mkBlock('', { created: 1, modified: 1, props: { _aliases: ['页'], _lists: ['page'] } }), id: 'p1' }
    const child = { ...mkBlock('子块正文', { created: 2, modified: 2 }), id: 'c1' }
    page.children = [child]
    const store = new BlockStore([page])
    normalizeOrds(store.blocks)
    return store
  }
  const forestA = make()
  const forestB = make()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  a.kb.tx((tx) => tx.patch('c1', (blk) => writeBlockContent(blk, textRuns('子块改过了'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()

  assert.equal(forestFingerprint(forestB.blocks), forestFingerprint(forestA.blocks), '子块的正文要跟着到对面')
})

test('双库收敛：A 加标签（含新标签块），B 拉到', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  const tag2 = { ...mkBlock('', { created: 9, modified: 9, props: { _aliases: ['阅读'], _lists: ['tag'] } }), id: 'tag2' }
  a.kb.tx((tx) => {
    tx.insert(structuredClone(tag2), null, 2)
    tx.setTags('b1', ['tag1', 'tag2'])
  })
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()

  const applied = forestB.undoLookup().get('b1')!
  assert.deepEqual(applied.props?._tags, ['tag1', 'tag2'])
  assert.ok(forestB.undoLookup().get('tag2'), '新标签块也必须过来')
  assert.equal(forestFingerprint(forestB.blocks), forestFingerprint(forestA.blocks))
})

test('真并发：两台各加一个标签，交换后两边都是三个（不丢）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  // 两边**各自**建一个新标签块并打上，彼此不知道
  const tagA = { ...mkBlock('', { created: 9, modified: 9, props: { _aliases: ['阅读'], _lists: ['tag'] } }), id: 'tag-a' }
  const tagB = { ...mkBlock('', { created: 10, modified: 10, props: { _aliases: ['生活'], _lists: ['tag'] } }), id: 'tag-b' }
  a.kb.tx((tx) => {
    tx.insert(structuredClone(tagA), null, 2)
    tx.setTags('b1', ['tag1', 'tag-a'])
  })
  b.kb.tx((tx) => {
    tx.insert(structuredClone(tagB), null, 2)
    tx.setTags('b1', ['tag1', 'tag-b'])
  })

  await pushAll(a.engine, a.store, () => a.clock.tick())
  await pushAll(b.engine, b.store, () => b.clock.tick())

  // 互换
  await a.engine.pull()
  await b.engine.pull()

  const tagsA = (forestA.undoLookup().get('b1')!.props?._tags ?? []).slice().sort()
  const tagsB = (forestB.undoLookup().get('b1')!.props?._tags ?? []).slice().sort()
  assert.deepEqual(tagsA, ['tag-a', 'tag-b', 'tag1'], 'A 上三个标签都在')
  assert.deepEqual(tagsB, ['tag-a', 'tag-b', 'tag1'], 'B 上三个标签都在')
  assert.equal(forestFingerprint(forestA.blocks), forestFingerprint(forestB.blocks), '两台必须收敛到同一份')
})

test('资料库：两端离线向同一笔记本各收一页，交换增量后两端保留所有入口与原页', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: seed() })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: seed() })
  const book = mkPageBlock('读书笔记')
  a.kb.tx(tx => {
    tx.insert(book, null, 0)
    writeDocTreeInTx(a.kb, tx, () => [{ id: 'book', parent: '', ref: book.id, ord: 'a0' }])
  })
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()
  const add = (d: typeof a, name: string) => {
    const page = mkPageBlock(name)
    d.kb.tx(tx => {
      tx.insert(page, null, 0)
      writeDocTreeInTx(d.kb, tx, entries => [...entries, { id: page.id, parent: 'book', ref: page.id, ord: 'a0' }])
    })
    return page.id
  }
  const left = add(a, '上册')
  const right = add(b, '下册')
  const check = checkAfterPropSync(a.store, b.store, DOC_TREE_BLOCK_ID)
  for (const d of [a, b]) await pushAll(d.engine, d.store, () => d.clock.tick())
  for (const d of [a, b]) {
    await d.engine.pull()
    const entries = docTreeEntriesOf(d.kb.get(DOC_TREE_BLOCK_ID))
    assert.equal(entries.length, 3)
    assert.deepEqual(entries.filter(e => e.parent === 'book').map(e => e.ref).sort(), [left, right].sort())
    for (const e of entries) assert.ok(d.kb.get(e.ref))
  }
  check()
})

test('幂等：重复拉同一批包，状态不变', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('只改一次'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())

  await b.engine.pull()
  const once = forestFingerprint(forestB.blocks)

  // 再拉一遍（游标已推进 ⇒ 应该什么都不做）
  const second = await b.engine.pull()
  assert.equal(second.packs, 0, '游标之后的包不该被重复应用')
  assert.equal(forestFingerprint(forestB.blocks), once, '重复拉不改变状态')
})

test('错钥：别人的库拉下来解不开，跳过而不是炸掉', async () => {
  const remote = new MemoryStore()
  const rootKeyA = newRootKey()
  const rootKeyB = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey: rootKeyA, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey: rootKeyB, forest: forestB })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('A 的内容'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())

  const before = forestFingerprint(forestB.blocks)
  const pulled = await b.engine.pull()
  assert.equal(pulled.packs, 0, '解不开的包必须被跳过')
  assert.equal(forestFingerprint(forestB.blocks), before, '本地状态一个字节不动')
})

test('包名解析：只认 logs/ 一层，别的跳过', () => {
  assert.deepEqual(parsePackName('logs/a/000000000007'), { dev: 'a', seq: 7 })
  assert.equal(parsePackName('snapshots/a/000000000007'), null)
  assert.equal(parsePackName('logs/a/7'), null, '必须零填充 12 位')
  assert.equal(parsePackName('lib/meta'), null)
})

test('软删：A 删块，B 拉到后也进回收站', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })

  a.kb.tx((tx) => tx.remove('b1'))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()

  const applied = forestB.undoLookup().get('b1')
  assert.ok(applied, 'B 必须有这块（在回收站里）')
  assert.ok(applied!.props?._deletedAt !== undefined, '必须也进了回收站')
})

/* ---------------- 因果证据：格的 seq 必须等于它所在包的 seq ---------------- */

test('格的 seq 等于包的 seq（否则「谁看到过谁」全错）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })

  a.kb.tx((tx) => tx.patch('b1', (blk) => writeBlockContent(blk, textRuns('第一轮'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())

  a.kb.tx((tx) => tx.patch('b2', (blk) => writeBlockContent(blk, textRuns('第二轮'))))
  await pushAll(a.engine, a.store, () => a.clock.tick())

  // 解出两个包，检查每个格里的 seq 与包自己的 seq 一致
  const names = remote.packs()
  assert.equal(names.length, 2, '两轮应产生两个包')
  const keys = deriveSubkeys(rootKey)
  const seen: number[] = []
  for (const name of names) {
    const parsed = parsePackName(name)!
    const bytes = remote.raw(name)!
    const r = open(keys, 'pack', 1, bytes, { dev: parsed.dev, seq: parsed.seq })
    assert.equal(r.ok, true)
    const pack = JSON.parse(new TextDecoder().decode((r as { plain: Uint8Array }).plain)) as Pack
    seen.push(pack.seq)
    for (const c of pack.cells) {
      /**
       * 这是那条 bug 的判据：所有格都写 `seq: 1` 时，别人见过任何一个包之后
       * 这些格就被判成「已被看到」⇒ 永远被遮蔽 ⇒ 静默丢改动。
       */
      assert.equal(c.v.seq, pack.seq, `格 ${c.key} 的 seq 必须等于包 ${pack.seq} 的 seq`)
    }
  }
  assert.deepEqual(seen.sort(), [1, 2], '两轮的包序号必须是 1 和 2')
})


/* ---------------- purge：彻底删除是库级事实（对端 / 恢复 / 冷启动 / 截断） ---------------- */

/** 解一个远端包（真加密） */
function decodedPack(remote: MemoryStore, rootKey: Uint8Array, name: string): Pack {
  const parsed = parsePackName(name)!
  const r = open(deriveSubkeys(rootKey), 'pack', 1, remote.raw(name)!, { dev: parsed.dev, seq: parsed.seq })
  assert.equal(r.ok, true)
  return JSON.parse(new TextDecoder().decode((r as { plain: Uint8Array }).plain)) as Pack
}

/** 直接改一台设备的模型并宣布（测试里不需要事务的编辑语义） */
function applyRaw(store: BlockStore, ops: readonly Op[]): void {
  applyOps(store.blocks, ops, store.undoLookup())
  store.apply(ops)
}

/** 在 A 上软删 `id`，同步到 B（B 得到「回收站里的鬼影」） */
async function ghostOnB(a: ReturnType<typeof device>, b: ReturnType<typeof device>): Promise<void> {
  a.kb.tx((tx) => tx.remove('b1'))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await b.engine.pull()
  assert.ok(b.store.undoLookup().get('b1'), '前置：B 上有一份可恢复的软删块')
}

/** 在 A 上清空回收站（不推）；墓碑进 A 的簿记 */
function purgeOnA(a: ReturnType<typeof device>): string[] {
  const ops = a.kb.purgeTrash(['b1'])
  const ids = ops.map((o) => o.id)
  assert.ok(ids.includes('b1'))
  a.book.notePurged(ids)
  return ids
}

test('purge：A 清空回收站 → B 拉后块消失；包里 cells 为空、带墓碑', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })
  await ghostOnB(a, b)
  purgeOnA(a)

  const pushed = await pushAll(a.engine, a.store, () => a.clock.tick())
  assert.equal(pushed.cells, 0, 'purge 之后没有要发的格')
  assert.equal(pushed.purged, 1)
  const pack = decodedPack(remote, rootKey, remote.packs().at(-1)!)
  assert.deepEqual(pack.purged, ['b1'])
  assert.deepEqual(pack.cells, [])

  await b.engine.pull()
  assert.equal(b.store.undoLookup().get('b1'), undefined, 'B 上不该再留下鬼影')
})

test('purge：B 先恢复并新建子块，A 拉 B 的包 ⇒ 不复活、不炸（S2/S5）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })
  await ghostOnB(a, b)
  purgeOnA(a)

  // B（还不知道被 purge）恢复 b1 并挂一个新子块
  applyRaw(b.store, [{ e: 'block', id: 'b1', op: 'exist', state: 'present', at: 2 }])
  const ghost = b.store.undoLookup().get('b1')!
  ghost.children.push({ ...mkBlock('新子块', { created: 5, modified: 5 }), id: 'new1' })
  await pushAll(b.engine, b.store, () => b.clock.tick())

  // A 拉：整包被墓碑过滤，不许抛、也不许复活
  const before = a.store.blocks.length
  const pulled = await a.engine.pull()
  assert.equal(pulled.ops, 0, '墓碑下的格应全部丢弃')
  assert.equal(a.store.undoLookup().get('b1'), undefined, '身份不许复活')
  assert.equal(a.store.undoLookup().get('new1'), undefined, '挂在新墓碑下的子块也不许出现')
  assert.equal(a.store.blocks.length, before, '模型规模不变')
})

test('purge：B 只恢复（不移动）再推，A 拉后不复活（S3）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const forestB = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  const b = device({ dev: 'dev-b', store: remote, rootKey, forest: forestB })
  await ghostOnB(a, b)
  purgeOnA(a)

  applyRaw(b.store, [{ e: 'block', id: 'b1', op: 'exist', state: 'present', at: 2 }])
  await pushAll(b.engine, b.store, () => b.clock.tick())

  const pulled = await a.engine.pull()
  assert.equal(pulled.ops, 0)
  assert.equal(a.store.undoLookup().get('b1'), undefined)
})

test('purge：新设备 bootstrap（快照 ＋ 尾巴）无鬼影；快照清单带墓碑', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  a.kb.tx((tx) => tx.remove('b1'))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  purgeOnA(a)
  await pushAll(a.engine, a.store, () => a.clock.tick())
  const snap = await a.engine.snapshot()

  const forestC = new BlockStore([])
  const c = device({ dev: 'dev-c', store: remote, rootKey, forest: forestC })
  const r = await c.engine.bootstrap()
  assert.equal(r.snapshot, true)
  assert.equal(forestC.undoLookup().get('b1'), undefined, '冷启动不许把已终结的 id 装回来')

  // 清单带全量墓碑与 purge 包坐标（截断靠它保住载体）
  const meta = parseManifestName(snap.name)!
  const opened = open(deriveSubkeys(rootKey), 'snapshot', 1, remote.raw(snap.name)!, { dev: meta.dev, seq: meta.seq })
  assert.equal(opened.ok, true)
  const m = parseManifest((opened as { plain: Uint8Array }).plain)!
  assert.ok(m, 'manifest 必须能解析')
  assert.deepEqual(m.purged, ['b1'])
  assert.equal(m.purgePacks?.length, 1, '清单要知道哪个包带着墓碑')
})

test('purge：截断保留含墓碑的包，删掉普通旧包', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  a.kb.tx((tx) => tx.remove('b1'))
  await pushAll(a.engine, a.store, () => a.clock.tick())
  purgeOnA(a)
  await pushAll(a.engine, a.store, () => a.clock.tick())
  await a.engine.snapshot()

  // 含墓碑的包：解开看哪个包的 `purged` 非空（不依赖簿记内部字段）
  const withPurged = remote.packs().filter((n) => (decodedPack(remote, rootKey, n).purged?.length ?? 0) > 0)
  assert.equal(withPurged.length, 1)
  const name = withPurged[0]!
  const r = await a.engine.collect({ graceMs: 0 })
  assert.ok(r.deleted.length > 0, '普通旧包该删')
  assert.equal(r.deleted.includes(name), false, '含墓碑的包永不截断')
  assert.ok(remote.packs().includes(name))
})

test('purge：没有脏块的 push 也要把墓碑发出去（空批次的判据）', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const forestA = seed()
  const a = device({ dev: 'dev-a', store: remote, rootKey, forest: forestA })
  a.kb.tx((tx) => tx.remove('b1'))
  const ops = a.kb.purgeTrash(['b1'])
  a.book.notePurged(ops.map((o) => o.id))

  // 编排层在 purge 之后会给出零脏块（墓碑 id 被 takeDirty 排除）——引擎仍须发一个包
  const r = await a.engine.push(() => a.clock.tick(), { blockIds: [], blocks: [] })
  assert.equal(r.pushed, true)
  assert.equal(r.cells, 0)
  assert.equal(r.purged, 1)
  const pack = decodedPack(remote, rootKey, remote.packs().at(-1)!)
  assert.deepEqual(pack.purged, ['b1'])
  assert.deepEqual(pack.cells, [])
})

test('同步历史自动化：旧定义与新版定义同包加密往返；宿主拒绝时游标不动，重试一次且不重复', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const legacy = { enabled: true, triggers: [{ kind: 'prop', prop: 'p1' }], steps: [{ cmd: 'old-command', args: { value: 'retained' } }] }
  const modern = { enabled: false, triggers: ['manual'], branches: [{ steps: [] }] }
  const old = mkBlock('legacy', { props: { _automation: legacy } })
  const fresh = mkBlock('modern', { props: { _automation: modern } })
  const forest = [old, fresh, mkBlock('other data')]
  normalizeOrds(forest)
  const a = device({ dev: 'dev-legacy', store: remote, rootKey, forest: new BlockStore(forest) })
  await pushAll(a.engine, a.store, () => a.clock.tick())
  const b = device({ dev: 'dev-new', store: remote, rootKey, forest: new BlockStore([]) })
  const apply = b.lib.apply.bind(b.lib)
  let fail = true
  b.lib.apply = async (ops, opts) => {
    await Promise.resolve()
    if (fail) { fail = false; throw new Error('synthetic host commit failure') }
    await apply(ops, opts)
  }
  await assert.rejects(b.engine.pull(), /synthetic host commit failure/)
  assert.equal(b.store.blocks.length, 0)
  assert.equal((await b.book.load()).cursors()['dev-legacy'] ?? 0, 0)
  const pulled = await b.engine.pull()
  assert.equal(pulled.packs, 1)
  assert.deepEqual(b.store.undoLookup().get(old.id)?.props?._automation, legacy)
  assert.equal(readAutomation(b.store.undoLookup().get(old.id)!), null)
  assert.deepEqual(readAutomation(b.store.undoLookup().get(fresh.id)!), modern)
  assert.equal(forestFingerprint(b.store.blocks), forestFingerprint(a.store.blocks))
  assert.equal((await b.engine.pull()).packs, 0)
  assert.equal((await b.book.load()).cursors()['dev-legacy'], 1)
})
