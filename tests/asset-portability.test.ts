/**
 * **资产跨电脑**（两设备 + 隔离库目录 + S3 fake/in-memory + 真加密）：
 * 设备 A 导入的 owned 资产引用（图片块身体／正文原子／asset 单值与多值属性／封面钉栏／
 * 子块／嵌入目标／软删块）必须被收集并上传；设备 B 收到块后算出同一组引用、
 * 拉回字节、写进自己的库目录且字节一致；snapshot bootstrap 也一样。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { applyOps } from '../src/core/kb/diff.ts'
import { pullWithAssets } from '../src/app/sync/read-face.ts'
import { ASSET_PROP, mkBlock } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { walkForest } from '../src/core/model/walk.ts'
import { ASSET_TYPE } from '../src/core/model/types.ts'
import { mkPropDef, propKindOf } from '../src/core/props/props.ts'
import { coverAssetOf } from '../src/core/views/cover.ts'
import { assetRefsOfForest } from '../src/core/sync/asset-refs.ts'
import { scanUnusedAssets } from '../src/core/storage/asset-gc.ts'
import { SyncEngine, type LocalLibrary, type RemoteStore, type Sealer, type SyncBlockEntry, type SyncBookkeeping, type BookkeepingDelta, type BookkeepingSnapshot } from '../src/core/sync/engine.ts'
import { HlcClock } from '../src/core/sync/hlc.ts'
import type { CellVersion } from '../src/core/sync/cells.ts'
import type { PackCtx } from '../src/core/sync/merge.ts'
import type { Block } from '../src/core/model/model.ts'
import type { Op } from '../src/core/kb/types.ts'
import { createFolderAssetStore, type AssetStore } from '../src/kernel/library/assets.ts'
import { openLibraryDb, type Db } from '../src/kernel/library/sqlite.ts'
import { syncAssets } from '../electron/sync/assets-sync.ts'
import { deriveSubkeys, initCrypto, newRootKey, open, sealContent, sealUnique } from '../electron/sync/envelope.ts'
import { allEntries } from './sync-fixtures.ts'

await initCrypto()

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
      const i = rest.indexOf('/')
      if (i > 0) out.add(prefix + rest.slice(0, i + 1))
    }
    return [...out].sort()
  }
  names(): string[] {
    return [...this.objects.keys()].sort()
  }
}

class MemoryBook implements SyncBookkeeping {
  private readonly ctx = new Map<string, PackCtx>()
  private readonly versions = new Map<string, CellVersion>()
  private readonly hashes = new Map<string, string>()
  private readonly purgedIds = new Set<string>()
  private readonly purgedPending = new Set<string>()
  private readonly purgePackCoords: { dev: string; seq: number }[] = []
  private own = 0
  private clock: { wall: number; counter: number } = { wall: 0, counter: 0 }
  async load(): Promise<BookkeepingSnapshot> {
    return {
      cursors: () => {
        const out: Record<string, number> = {}
        for (const key of this.ctx.keys()) {
          const [dev, seq] = key.split(':')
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
      const c = this.ctx.get(`${p.dev}:${p.seq}`)
      if (c) out.set(`${p.dev}:${p.seq}`, c)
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

type Scope = Map<string, Block>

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

function localOf(store: BlockStore, scope?: Scope): LocalLibrary {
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
      if (!scope) return
      const l = store.undoLookup()
      const seen = new Set<string>()
      for (const op of ops) {
        const id = op.e === 'block' ? op.id : op.block
        if (seen.has(id)) continue
        seen.add(id)
        const b = l.get(id)
        if (b) scope.set(b.id, b)
      }
    },
    blockPage: async (after, limit) => {
      const { blockIds, blocks } = allEntries(store)
      const start = after === null ? 0 : blockIds.indexOf(after) + 1
      const page = blockIds.slice(start, start + limit)
      const byId = new Map(blocks.map((e) => [e.block.id, e]))
      const entries = page.map((id) => byId.get(id)).filter((e): e is SyncBlockEntry => e !== undefined)
      return { entries, next: start + limit < blockIds.length ? (page[page.length - 1] ?? null) : null }
    },
    subtreeIds: async (ids) => {
      const l = store.undoLookup()
      const out = new Set<string>()
      for (const id of ids) {
        const b = l.get(id)
        if (b) walkForest([b], (x) => void out.add(x.id), { includeDeleted: true })
      }
      return [...out]
    },
    ensure: async () => {},
    flush: async () => true,
  }
}

function device(dev: string, remote: RemoteStore, rootKey: Uint8Array, store: BlockStore, scope?: Scope) {
  const clock = new HlcClock(dev, { wall: 0, counter: 0 })
  const engine = new SyncEngine({
    store: remote,
    sealer: realSealer(rootKey),
    book: new MemoryBook(),
    lib: localOf(store, scope),
    opts: { dev, schema: 19, epoch: 1, now: () => Date.now() },
  })
  return { engine, clock, store, kb: new MemoryKb(store) }
}

interface AssetLib {
  dir: string
  db: Db
  assetsDir: string
  store: AssetStore
  close(): void
}

function tmpAssetLib(): AssetLib {
  const dir = mkdtempSync(join(tmpdir(), 'qua-asset-portability-'))
  const r = openLibraryDb(join(dir, 'qua.db'))
  assert.equal(r.status, 'created')
  const assetsDir = join(dir, 'assets')
  mkdirSync(assetsDir, { recursive: true })
  const store = createFolderAssetStore(r.db!, assetsDir)
  return {
    dir,
    db: r.db!,
    assetsDir,
    store,
    close: () => {
      r.db!.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** 与主进程 `service.syncAssets` 同一套 deps：加密 manifest + CDC 块 + 本地库目录真实落盘 */
async function runAssetSync(args: {
  remote: RemoteStore
  sealer: Sealer
  lib: AssetLib
  referenced: readonly string[]
}) {
  const { remote, sealer, lib } = args
  return syncAssets({
    deps: {
      store: remote,
      sealer,
      epoch: 1,
      local: () => new Map(lib.store.rows().map((m) => [m.hash, m])),
      openRead: (hash) => lib.store.readStream(hash),
      writeFile: (hash, tmpPath, mime, dims) => lib.store.putByHashFile(hash, tmpPath, mime, dims),
      scratchPath: () => join(lib.assetsDir, `.dl-${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`),
      remoteAssetNames: async () => new Set((await remote.list('assets/')).map((n) => n.slice('assets/'.length))),
      readManifest: async (hash) => {
        const bytes = await remote.get(`assets/${hash}`)
        if (!bytes) return null
        const plain = await sealer.openContent('blob', 1, bytes)
        if (!plain) return null
        return JSON.parse(new TextDecoder().decode(plain))
      },
      writeManifest: async (manifest) => {
        const sealed = await sealer.sealContent('blob', 1, new TextEncoder().encode(JSON.stringify(manifest)))
        await remote.put(`assets/${manifest.hash}`, sealed.bytes)
      },
    },
    referenced: args.referenced,
  })
}

function isAssetPropOf(kb: MemoryKb): (name: string) => boolean {
  return (name) => {
    if (name.startsWith('_')) return false
    const def = kb.propDefs().find((d) => d.id === name) ?? kb.getIncludingDeleted(name)
    return def === undefined || propKindOf(def) === 'asset'
  }
}

function pngHead(w = 96, h = 60, seed = 0): Uint8Array {
  const b = new Uint8Array(33)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  b.set([0, 0, 0, 13], 8)
  b.set(new TextEncoder().encode('IHDR'), 12)
  const put = (o: number, v: number): void => {
    b[o] = (v >>> 24) & 0xff
    b[o + 1] = (v >>> 16) & 0xff
    b[o + 2] = (v >>> 8) & 0xff
    b[o + 3] = v & 0xff
  }
  put(16, w + seed)
  put(20, h + seed)
  b.set([8, 2, 0, 0, 0], 24)
  return b
}

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

async function pushAll(dev: ReturnType<typeof device>, scope: Scope): Promise<void> {
  const { blockIds, blocks } = allEntries(dev.store)
  await dev.engine.push(() => dev.clock.tick(), { blockIds, blocks })
  for (const e of blocks) scope.set(e.block.id, e.block)
}

test('两设备加密同步：页面图片块／行内图／asset 属性与封面／嵌入／回收站里的 owned 资产全部到 B 且字节一致', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const sealer = realSealer(rootKey)
  const libA = tmpAssetLib()
  const libB = tmpAssetLib()
  let sourceDir = ''
  try {
    sourceDir = join(libA.dir, '..', `qua-import-src-${process.pid}-${Date.now()}`)
    mkdirSync(sourceDir, { recursive: true })
    const importPath = join(sourceDir, '导入的图.png')
    writeFileSync(importPath, pngHead(120, 80, 1))
    const imgBytes = new Uint8Array(readFileSync(importPath))
    const img = await libA.store.putFromPath(importPath)
    const inlineBytes = pngHead(64, 40, 2)
    const inlineMeta = await libA.store.put(inlineBytes, 'image/png', { w: 64, h: 40 })
    const coverBytes = pngHead(48, 32, 3)
    const coverMeta = await libA.store.put(coverBytes, 'image/png', { w: 48, h: 32 })
    const fileBytes = new TextEncoder().encode('portable file bytes')
    const fileMeta = await libA.store.put(fileBytes, 'text/plain')
    const manyBytes = pngHead(20, 10, 4)
    const manyMeta = await libA.store.put(manyBytes, 'image/png', { w: 20, h: 10 })
    const embedBytes = pngHead(30, 15, 5)
    const embedMeta = await libA.store.put(embedBytes, 'image/png', { w: 30, h: 15 })
    const trashBytes = pngHead(10, 10, 6)
    const trashMeta = await libA.store.put(trashBytes, 'image/png', { w: 10, h: 10 })

    const coverDef = mkPropDef('封面图', 'asset', {}, 'def-cover')
    const filesDef = mkPropDef('附件', 'asset', { _cardinality: 'many' }, 'def-files')
    const page = mkBlock('简介板', { props: { _aliases: ['简介板'], _lists: ['page'] } })
    page.id = 'page1'
    const imgBlock = mkBlock('图片块', { props: { _type: ASSET_TYPE, [ASSET_PROP]: img.hash } })
    imgBlock.id = 'img1'
    const inline = mkBlock([{ id: 'r-inline', t: 'asset', asset: inlineMeta.hash }])
    inline.id = 'inline1'
    const holder = mkBlock('有属性的块', { props: { [coverDef.id]: coverMeta.hash, [filesDef.id]: [fileMeta.hash, manyMeta.hash] } })
    holder.id = 'holder1'
    const embedTarget = mkBlock('被嵌入的图', { props: { _type: ASSET_TYPE, [ASSET_PROP]: embedMeta.hash } })
    embedTarget.id = 'embed-target'
    const embed = mkBlock([{ id: 'r-embed', t: 'ref', to: embedTarget.id }])
    embed.id = 'embed1'
    const trashed = mkBlock('回收站里的图', { props: { _type: ASSET_TYPE, [ASSET_PROP]: trashMeta.hash, _deletedAt: 1234 } })
    trashed.id = 'trash1'
    page.children = [imgBlock, inline, holder, embed, embedTarget]
    const forest = [page, coverDef, filesDef, trashed]
    normalizeOrds(forest)

    assert.equal(coverAssetOf(holder, coverDef.id), coverMeta.hash, '封面钉栏读的就是 asset 属性')
    assert.equal(
      scanUnusedAssets(forest, libA.store.rows()).unusedCount,
      0,
      '资产 GC 的引用判据应与同步收集一致：图片块/原子/属性/封面/嵌入/回收站里的资产都不算无引用',
    )

    const storeA = new BlockStore(forest)
    const scopeA: Scope = new Map()
    const a = device('dev-a', remote, rootKey, storeA, scopeA)
    await pushAll(a, scopeA)
    const refsA = assetRefsOfForest([...scopeA.values()], { isAssetProp: isAssetPropOf(a.kb) })
    assert.deepEqual(
      [...refsA].sort(),
      [img.hash, inlineMeta.hash, coverMeta.hash, fileMeta.hash, manyMeta.hash, embedMeta.hash, trashMeta.hash].sort(),
      'A 的引用收集要覆盖全部 owned 引用面',
    )
    const up = await runAssetSync({ remote, sealer, lib: libA, referenced: refsA })
    assert.equal(up.uploaded > 0, true, `A 应上传资产：${JSON.stringify(up)}`)
    assert.deepEqual(up.missing, [])
    const manifests = (await remote.list('assets/')).map((n) => n.slice('assets/'.length)).sort()
    assert.deepEqual(manifests, [img.hash, inlineMeta.hash, coverMeta.hash, fileMeta.hash, manyMeta.hash, embedMeta.hash, trashMeta.hash].sort())

    const storeB = new BlockStore([])
    const scopeB: Scope = new Map()
    const b = device('dev-b', remote, rootKey, storeB, scopeB)
    await b.engine.pull()
    assert.ok(scopeB.has('page1') && scopeB.has('img1') && scopeB.has('holder1'), 'B 应收到块')
    const refsB = assetRefsOfForest([...scopeB.values()], { isAssetProp: isAssetPropOf(b.kb) })
    const down = await runAssetSync({ remote, sealer, lib: libB, referenced: refsB })
    assert.equal(down.downloaded, 7, `B 应拉回 7 份资产：${JSON.stringify(down)}`)
    assert.deepEqual(down.missing, [])
    assert.deepEqual(down.unreadable, [])

    const expectBytes: [string, Uint8Array][] = [
      [img.hash, imgBytes],
      [inlineMeta.hash, inlineBytes],
      [coverMeta.hash, coverBytes],
      [fileMeta.hash, fileBytes],
      [manyMeta.hash, manyBytes],
      [embedMeta.hash, embedBytes],
      [trashMeta.hash, trashBytes],
    ]
    for (const [hash, bytes] of expectBytes) {
      const got = libB.store.read(hash)
      assert.ok(got, `B 应能从自己的库目录读出 ${hash}`)
      assert.equal(sha(got), sha(bytes), `B 读出的字节应与 A 完全一致：${hash}`)
    }
    assert.equal(libB.store.locate(img.hash)?.mime, 'image/png')
    assert.equal(libB.store.rows().find((m) => m.hash === img.hash)?.w, img.w)
    assert.equal(
      scanUnusedAssets(storeB.blocks, libB.store.rows()).unusedCount,
      0,
      'B 拉到字节后，整库森林对资产 GC 同样全部引用',
    )
  } finally {
    if (sourceDir !== '') rmSync(sourceDir, { recursive: true, force: true })
    libA.close()
    libB.close()
  }
})

test('新设备 snapshot bootstrap：快照里的资产引用照样进 scope 并拉回字节', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const sealer = realSealer(rootKey)
  const libA = tmpAssetLib()
  const libC = tmpAssetLib()
  try {
    const bytes = pngHead(88, 44, 7)
    const meta = await libA.store.put(bytes, 'image/png', { w: 88, h: 44 })
    const page = mkBlock('快照页', { props: { _aliases: ['快照页'], _lists: ['page'] } })
    page.id = 'snap-page'
    const image = mkBlock('', { props: { _type: ASSET_TYPE, [ASSET_PROP]: meta.hash } })
    image.id = 'snap-img'
    page.children = [image]
    const forest = [page]
    normalizeOrds(forest)
    const storeA = new BlockStore(forest)
    const scopeA: Scope = new Map()
    const a = device('dev-a', remote, rootKey, storeA, scopeA)
    await pushAll(a, scopeA)
    const refsA = assetRefsOfForest([...scopeA.values()], { isAssetProp: isAssetPropOf(a.kb) })
    await runAssetSync({ remote, sealer, lib: libA, referenced: refsA })
    await a.engine.snapshot()
    for (const n of remote.names()) if (n.startsWith('logs/')) await remote.delete(n)

    const storeC = new BlockStore([])
    const scopeC: Scope = new Map()
    const c = device('dev-c', remote, rootKey, storeC, scopeC)
    const boot = await c.engine.bootstrap()
    assert.equal(boot.snapshot, true)
    assert.ok(scopeC.has('snap-page') && scopeC.has('snap-img'), `快照应用应把块交给引用收集：${[...scopeC.keys()]}`)
    const refsC = assetRefsOfForest([...scopeC.values()], { isAssetProp: isAssetPropOf(c.kb) })
    assert.deepEqual(refsC, [meta.hash])
    const down = await runAssetSync({ remote, sealer, lib: libC, referenced: refsC })
    assert.equal(down.downloaded, 1)
    const got = libC.store.read(meta.hash)
    assert.ok(got)
    assert.equal(sha(got), sha(bytes))
  } finally {
    libA.close()
    libC.close()
  }
})

test('已推送的附件引用不因另一方向 pull 拒绝而饿死：另一设备收到原件，原 pull 错误仍上报', async () => {
  const remote = new MemoryStore()
  const rootKey = newRootKey()
  const sealer = realSealer(rootKey)
  const libWin = tmpAssetLib()
  const libMac = tmpAssetLib()
  try {
    const bytes = pngHead(80, 50, 8)
    const meta = await libWin.store.put(bytes, 'image/png')
    const img = mkBlock('', { props: { _type: ASSET_TYPE, [ASSET_PROP]: meta.hash } })
    normalizeOrds([img])
    const scope: Scope = new Map()
    const win = device('a-win', remote, rootKey, new BlockStore([img]), scope)
    await pushAll(win, scope)
    // 模拟另一个设备推来真正非法、仍必须拒绝的包。
    const malformed = mkBlock('bad', { props: { _automation: { enabled: 'invalid', triggers: ['manual'], branches: [{ steps: [] }] } } })
    normalizeOrds([malformed])
    const bad = device('z-invalid', remote, rootKey, new BlockStore([malformed]))
    await pushAll(bad, new Map())
    // Mac 在 Win 上传完格、字节还未到时收到引用。
    const mac = device('z-invalid', remote, rootKey, new BlockStore([]))
    // 测试设备 id 与坏包一致，故正常 pull 跳过自己的坏包；只观察 Win 发布的引用。
    await mac.engine.pull()
    const refs = assetRefsOfForest(mac.store.blocks)
    const missing = await runAssetSync({ remote, sealer, lib: libMac, referenced: refs })
    assert.deepEqual(missing.missing, [meta.hash])
    let attempted = false
    await assert.rejects(pullWithAssets(() => win.engine.pull(), async () => {
      attempted = true
      const up = await runAssetSync({ remote, sealer, lib: libWin, referenced: [meta.hash] })
      assert.ok(up.uploaded > 0)
    }, (e) => assert.fail(String(e))), /invalid value for system prop "_automation"/)
    assert.equal(attempted, true)
    const down = await runAssetSync({ remote, sealer, lib: libMac, referenced: refs })
    assert.equal(down.downloaded, 1)
    assert.deepEqual(down.missing, [])
    assert.deepEqual(down.unreadable, [])
    assert.equal(sha(libMac.store.read(meta.hash)!), sha(bytes))
    await assert.rejects(win.engine.pull(), /invalid value for system prop "_automation"/)
    assert.equal(win.store.undoLookup().get(malformed.id), undefined, '坏批次未改本地，仍可重试')
  } finally {
    libWin.close()
    libMac.close()
  }
})

test('两方向都失败时仍报告原 pull 错误，资产失败独立可诊断', async () => {
  const reports: unknown[] = []
  const p = new Error('pull failed')
  const a = new Error('assets failed')
  await assert.rejects(pullWithAssets(async () => { throw p }, async () => { throw a }, (e) => reports.push(e)), (e) => e === p)
  assert.deepEqual(reports, [a])
  await assert.rejects(pullWithAssets(async () => 1, async () => { throw a }, () => assert.fail()), (e) => e === a)
})
