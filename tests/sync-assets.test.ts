/**
 * **资产同步的判据**：改一处只传一块、校验挡得住坏数据。
 *
 * 这一组跑真加密 ＋ 内存哑存储。最要紧的一条是「改一处只传一块」——
 * 它是 CDC 与内容寻址存在的**全部理由**，退化成全量传时没有任何别的东西会红。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assetsToDownload,
  assetsToUpload,
  downloadAsset,
  knownChunkNames,
  syncAssets,
  uploadAsset,
  type AssetManifest,
} from '../electron/sync/assets-sync.ts'
import { deriveSubkeys, initCrypto, newRootKey, open, sealContent } from '../electron/sync/envelope.ts'
import type { RemoteStore, Sealer } from '../src/core/sync/engine.ts'
import { DEFAULT_CDC } from '../src/core/sync/cdc.ts'
import type { AssetMeta } from '../src/core/infra/assets.ts'
import { PENDING_ASSETS_LIMIT, PENDING_ASSETS_SETTING, mergeAssetRefs, parsePendingAssets, pendingAssetsOf } from '../src/core/sync/pending-assets.ts'

await initCrypto()

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

/** 整份字节的流式源替身（同步层生产路径只吃异步迭代器） */
async function* streamOf(b: Uint8Array): AsyncIterable<Uint8Array> {
  yield b
}

/** 下载拼装的临时路径替身（真 tmp 文件，writeFile 替身同步读走它） */
let scratchSeq = 0
const scratchPath = (): string => join(tmpdir(), `qua-sync-test-${process.pid}-${scratchSeq++}.tmp`)

/** 本地行（同步只读 mime 与尺寸；size/createdAt 这组测试不判） */
const localMeta = (hash: string, mime = 'image/png', dims?: { w: number; h: number }): AssetMeta => ({
  hash,
  mime,
  size: 1,
  createdAt: 1,
  ...dims,
})

/** 内存哑存储（只三个动作 ＋ delete） */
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
  names(): string[] {
    return [...this.objects.keys()].sort()
  }
  size(): number {
    let n = 0
    for (const b of this.objects.values()) n += b.byteLength
    return n
  }
}

/** 真加密 */
function realSealer(rootKey: Uint8Array): Sealer {
  const keys = deriveSubkeys(rootKey)
  return {
    async sealContent(kind, epoch, plain) {
      const s = sealContent(keys, kind, epoch, plain)
      return { name: s.name, bytes: s.bytes }
    },
    async openContent(kind, epoch, bytes) {
      const r = open(keys, kind, epoch, bytes)
      return r.ok ? r.plain : null
    },
    async sealUnique() {
      throw new Error('not used')
    },
    async openUnique() {
      throw new Error('not used')
    },
  }
}

/**
 * 造一段资产字节。
 *
 * ⚠️ **必须用满 8 位熵**：早期版本用 `& 0x0f`（只有 16 种值）模拟「图片的重复区域」，
 * 结果滚动哈希在这种输入上碰撞严重，前置插入后 0% 复用——
 * 那测的是语料的病，不是算法的能力。真实图片编码后的字节是接近满熵的。
 */
function imageBytes(n: number, seed = 1): Uint8Array {
  const out = new Uint8Array(n)
  let s = seed
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0 // 普通乘法会丢精度，很快落进短循环
    out[i] = (s >>> 16) & 0xff
  }
  return out
}

/** 一份最小 PNG 头（96×60）：够 `sniffImageDims` 读尺寸，不是能解码的图 */
function pngBytes(w = 96, h = 60): Uint8Array {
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
  put(16, w)
  put(20, h)
  b.set([8, 2, 0, 0, 0], 24)
  return b
}

/* ------------------------------------------------------------ 上传 */

test('流式上传先完成的分块已失败，不能摘掉错误后报成功，并发拒绝保留最早的原错', async t => {
  const store = new MemoryStore()
  const bytes = new Uint8Array(DEFAULT_CDC.maxSize * 2)
  const firstError = new Error('second chunk failed first')
  const later = Promise.withResolvers<void>()
  let writes = 0
  t.mock.method(store, 'put', async () => {
    if (++writes === 1) {
      await later.promise
      throw new Error('first chunk failed later')
    }
    throw firstError
  })
  await assert.rejects(uploadAsset({
    store, sealer: realSealer(newRootKey()), epoch: 1, hash: sha(bytes), mime: 'application/octet-stream',
    source: async function* () {
      yield bytes
      await new Promise<void>(resolve => setImmediate(resolve))
      later.resolve()
      await new Promise<void>(resolve => setImmediate(resolve))
    },
  }), e => e === firstError)
  assert.equal(writes, 2)
})

test('上传：首次传全部块，manifest 记下顺序', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = imageBytes(3_600_000)
  const hash = sha(bytes)

  const r = await uploadAsset({
    store,
    sealer,
    epoch: 1,
    hash,
    mime: 'image/png',
    dims: { w: 800, h: 600 },
    bytes,
  })
  assert.ok(r.uploaded > 1, '几 MB 应当切出多块')
  assert.equal(r.manifest.hash, hash)
  assert.equal(r.manifest.size, bytes.byteLength)
  assert.deepEqual([r.manifest.w, r.manifest.h], [800, 600], '尺寸随 manifest 走：下载侧不重新解码也能占位')
  assert.equal(r.manifest.chunks.length, r.uploaded, '首次全传：块数 = 上传数')
  assert.equal(r.manifest.plainHashes.length, r.manifest.chunks.length, '名字与明文 hash 一一对应')
  // 桶里只有 chunks/ 前缀的对象（快照分片在 segments/）
  for (const n of store.names()) assert.ok(n.startsWith('chunks/'), `名字必须在 chunks/ 下：${n}`)
})

test('上传：同一份字节再传一次 ⇒ 一个块都不传（内容寻址去重）', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = imageBytes(2_400_000)
  const hash = sha(bytes)

  await uploadAsset({ store, sealer, epoch: 1, hash, mime: 'image/png', bytes })
  const before = store.size()
  const second = await uploadAsset({ store, sealer, epoch: 1, hash, mime: 'image/png', bytes })

  assert.equal(second.uploaded, 0, '同样的字节一个块都不该再传')
  assert.equal(store.size(), before, '存储字节数不变')
})

test('上传：改一处只传变化块（不是整份）', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const original = imageBytes(6_000_000, 7)

  await uploadAsset({ store, sealer, epoch: 1, hash: sha(original), mime: 'image/png', bytes: original })
  const beforeSize = store.size()

  // 改中间一段（模拟「图片某处变了」）
  const edited = new Uint8Array(original)
  const at = Math.floor(edited.length / 2)
  for (let i = 0; i < 512; i++) edited[at + i] = (edited[at + i]! + 7) & 0xff

  const r = await uploadAsset({ store, sealer, epoch: 1, hash: sha(edited), mime: 'image/png', bytes: edited })
  const grew = store.size() - beforeSize

  /**
   * 判据：**上传的字节少于整份**。
   *
   * 不取「只传一块」：本实现是**无窗口**的滚动哈希（见 `cdc.ts` 的边界登记），
   * 改中间一段会让之后的切点重新对齐，所以是「传一部分」而不是「传一块」。
   * 退化成全量时会是 100%，那才是要拦的。
   */
  assert.ok(r.uploaded >= 1, '至少有一个块变了')
  assert.ok(
    grew < edited.byteLength * 0.8,
    `改 512 字节不该重传整份：上传 ${grew} / 整份 ${edited.byteLength}`,
  )
})

test('上传：在开头插入时部分块可复用（不是定长切块的 0%）', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const original = imageBytes(4_800_000, 11)
  await uploadAsset({ store, sealer, epoch: 1, hash: sha(original), mime: 'image/png', bytes: original })

  // 在开头插 1KB
  const inserted = new Uint8Array(original.byteLength + 1024)
  inserted.set(imageBytes(1024, 99), 0)
  inserted.set(original, 1024)

  const r = await uploadAsset({ store, sealer, epoch: 1, hash: sha(inserted), mime: 'image/png', bytes: inserted })

  /**
   * 判据：**有块被复用**，且不是全部。
   *
   * 无窗口实现下前置插入会部分错位（实测约 35% 复用）；
   * 定长切块在这个场景下是 **0%**（每个边界都错位）——那才是要拦的。
   */
  const totalChunks = r.manifest.chunks.length
  assert.ok(r.uploaded < totalChunks, `前置插入不该重传整份：上传 ${r.uploaded} / 共 ${totalChunks} 块`)
  assert.ok(r.uploaded > 0, '至少有一个块变了')
})

/* ------------------------------------------------------------ 下载 */

test('下载：拼回来与原文逐字节相同', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = imageBytes(3_000_000)
  const hash = sha(bytes)
  const { manifest } = await uploadAsset({ store, sealer, epoch: 1, hash, mime: 'image/png', bytes })

  const back = await downloadAsset({ store, sealer, epoch: 1, manifest })
  assert.ok(back)
  assert.deepEqual(back, bytes, '往返必须逐字节相同')
})

test('下载：缺一块 ⇒ null（不产出半份资产）', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = imageBytes(2_400_000)
  const { manifest } = await uploadAsset({ store, sealer, epoch: 1, hash: sha(bytes), mime: 'image/png', bytes })

  // 删掉中间一块（chunks 存的是对象名）
  const victim = manifest.chunks[Math.floor(manifest.chunks.length / 2)]!
  await store.delete(`chunks/${victim}`)

  assert.equal(await downloadAsset({ store, sealer, epoch: 1, manifest }), null, '缺块必须给 null，不能拼半份')
})

test('下载：块内容被换 ⇒ null（块级校验挡住）', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = imageBytes(2_400_000)
  const { manifest } = await uploadAsset({ store, sealer, epoch: 1, hash: sha(bytes), mime: 'image/png', bytes })

  // 把第一块的密文换成另一份内容的密文（名字仍是原来的）
  const victim = manifest.chunks[0]!
  const other = await sealer.sealContent('blob', 1, imageBytes(1000, 42))
  await store.put(`chunks/${victim}`, other.bytes)

  assert.equal(await downloadAsset({ store, sealer, epoch: 1, manifest }), null, '块内容与名字不符必须被发现')
})

test('下载：manifest 的 hash 与拼出来的不符 ⇒ null（整体校验挡住）', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = imageBytes(1_800_000)
  const { manifest } = await uploadAsset({ store, sealer, epoch: 1, hash: sha(bytes), mime: 'image/png', bytes })

  // 篡改 manifest：块都对，但声称这是另一份资产
  const lying: AssetManifest = { ...manifest, hash: sha(new Uint8Array([1, 2, 3])) }
  assert.equal(await downloadAsset({ store, sealer, epoch: 1, manifest: lying }), null, '整体 hash 不符必须被发现')
})

test('下载：epoch 不对 ⇒ null（解不开）', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = imageBytes(1_200_000)
  const { manifest } = await uploadAsset({ store, sealer, epoch: 1, hash: sha(bytes), mime: 'image/png', bytes })

  assert.equal(await downloadAsset({ store, sealer, epoch: 2, manifest }), null)
})

/* ------------------------------------------------------------ 集合差 */

test('assetsToUpload：只报远端没有的（内容 hash 集合差）', () => {
  assert.deepEqual(assetsToUpload(['a', 'b', 'c'], new Set(['b'])), ['a', 'c'])
  assert.deepEqual(assetsToUpload(['a', 'a', 'b'], new Set()), ['a', 'b'], '重复的只报一次')
  assert.deepEqual(assetsToUpload(['a'], new Set(['a'])), [])
})

test('assetsToDownload：只拉被引用且本地没有的', () => {
  assert.deepEqual(assetsToDownload(['a', 'b', 'c'], new Set(['b'])), ['a', 'c'])
  // 远端有但没被引用 ⇒ 不拉（省流量与磁盘）
  assert.deepEqual(assetsToDownload([], new Set()), [])
})

test('knownChunkNames：从 LIST 得到块名集合（列名字即列指纹）', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = imageBytes(1_440_000)
  const { manifest } = await uploadAsset({ store, sealer, epoch: 1, hash: sha(bytes), mime: 'image/png', bytes })

  const known = await knownChunkNames(store)
  // manifest.chunks 存的就是对象名（HMAC），所以直接可比
  for (const c of manifest.chunks) assert.ok(known.has(c), `块 ${c} 必须在已知集合里`)
})

/* ------------------------------------------------------------ manifest 必须落桶 */

test('syncAssets：上传之后 manifest 必须写进桶（否则块是孤儿）', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = imageBytes(2_400_000, 5)
  const hash = sha(bytes)

  const manifests = new Map<string, AssetManifest>()
  const local = new Map([[hash, localMeta(hash)]])
  const r = await syncAssets({
    deps: {
      store,
      sealer,
      epoch: 1,
      local: () => local,
      openRead: (h) => (h === hash ? streamOf(bytes) : null),
      writeFile: () => ({ hash: '', mime: '', size: 0, createdAt: 0 }),
      scratchPath,
      remoteAssetNames: async () => new Set(manifests.keys()),
      readManifest: async (h) => manifests.get(h) ?? null,
      writeManifest: async (m) => {
        manifests.set(m.hash, m)
        // 真的落桶（与主进程实现同形）
        const sealed = await sealer.sealContent('blob', 1, new TextEncoder().encode(JSON.stringify(m)))
        await store.put(`assets/${m.hash}`, sealed.bytes)
      },
    },
    referenced: [],
  })

  assert.ok(r.uploaded > 0)
  assert.ok(manifests.has(hash), 'manifest 必须被写')
  assert.ok(store.names().some((n) => n === `assets/${hash}`), 'manifest 必须在桶里（不是只在内存）')
})

test('syncAssets：另一台机器靠 manifest 能把资产拉回来（闭环）', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = imageBytes(2_160_000, 9)
  const hash = sha(bytes)

  // ① A 机器上传（块 ＋ manifest）
  const manifests = new Map<string, AssetManifest>()
  await syncAssets({
    deps: {
      store,
      sealer,
      epoch: 1,
      local: () => new Map([[hash, localMeta(hash, 'image/png', { w: 1024, h: 768 })]]),
      openRead: () => streamOf(bytes),
      writeFile: () => ({ hash: '', mime: '', size: 0, createdAt: 0 }),
      scratchPath,
      remoteAssetNames: async () => new Set(manifests.keys()),
      readManifest: async (h) => manifests.get(h) ?? null,
      writeManifest: async (m) => {
        manifests.set(m.hash, m)
        const sealed = await sealer.sealContent('blob', 1, new TextEncoder().encode(JSON.stringify(m)))
        await store.put(`assets/${m.hash}`, sealed.bytes)
      },
    },
    referenced: [],
  })

  // ② B 机器：本地空，正文引用了这份资产
  const landed = new Map<string, Uint8Array>()
  const r = await syncAssets({
    deps: {
      store,
      sealer,
      epoch: 1,
      local: () => new Map(),
      openRead: () => null,
      writeFile: (h, tmpPath, m, d) => {
        const b = new Uint8Array(readFileSync(tmpPath))
        landed.set(h, b)
        return { hash: h, mime: m, size: b.byteLength, ...d, createdAt: 1 }
      },
      scratchPath,
      remoteAssetNames: async () => new Set(manifests.keys()),
      readManifest: async (h) => manifests.get(h) ?? null,
      writeManifest: async () => {},
    },
    referenced: [hash],
  })

  assert.equal(r.downloaded, 1, 'B 必须拉回来')
  assert.deepEqual(landed.get(hash), bytes, '拉回来的字节必须与原文相同')
  assert.deepEqual(
    r.fetched.map((m) => m.hash),
    [hash],
    '落库后的行必须交回调用方：渲染层的资产索引是装载快照，不共享主进程的表',
  )
  assert.deepEqual(
    [r.fetched[0]?.w, r.fetched[0]?.h],
    [1024, 768],
    '尺寸随 manifest 落到下载端：首帧行高不该先塌再弹',
  )
  assert.deepEqual(r.missing, [], '不该有缺失')
})

test('下载旧 manifest（没有尺寸）：从字节头补，首帧仍有占位', async () => {
  /**
   * 升级前上传的图片没有尺寸那两格。若下载侧只信 manifest，已同步过的存量图
   * 在新设备上永远没有 `aspect-ratio`（行高先塌再弹）；补空格的方向只此一条：
   * 有就用，没有就从字节头读（读不出也不阻塞入库）。
   */
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = pngBytes(96, 60)
  const hash = sha(bytes)
  const manifests = new Map<string, AssetManifest>()

  // ① 旧版上传：本地行没有尺寸 ⇒ manifest 也没有
  await syncAssets({
    deps: {
      store,
      sealer,
      epoch: 1,
      local: () => new Map([[hash, localMeta(hash)]]),
      openRead: () => streamOf(bytes),
      writeFile: () => ({ hash: '', mime: '', size: 0, createdAt: 0 }),
      scratchPath,
      remoteAssetNames: async () => new Set(manifests.keys()),
      readManifest: async (h) => manifests.get(h) ?? null,
      writeManifest: async (m) => {
        manifests.set(m.hash, m)
        const sealed = await sealer.sealContent('blob', 1, new TextEncoder().encode(JSON.stringify(m)))
        await store.put(`assets/${m.hash}`, sealed.bytes)
      },
    },
    referenced: [],
  })
  assert.equal(manifests.get(hash)?.w, undefined, '旧 manifest 确实没有尺寸')

  // ② 新设备下载：尺寸从字节头补（PNG 可读）
  let got: { w?: number; h?: number } | undefined
  const r = await syncAssets({
    deps: {
      store,
      sealer,
      epoch: 1,
      local: () => new Map(),
      openRead: () => null,
      writeFile: (h, tmpPath, m, d) => {
        got = d
        return { hash: h, mime: m, size: new Uint8Array(readFileSync(tmpPath)).byteLength, ...d, createdAt: 1 }
      },
      scratchPath,
      remoteAssetNames: async () => new Set(manifests.keys()),
      readManifest: async (h) => manifests.get(h) ?? null,
      writeManifest: async () => {},
    },
    referenced: [hash],
  })
  assert.equal(r.downloaded, 1)
  assert.deepEqual(got, { w: 96, h: 60 }, '旧 manifest 缺的尺寸从字节头补回来')
})

/* ------------------------------------------------------------ 常态成本：不读用不到的 manifest */

test('syncAssets：没有新资产、没有引用时，一次 manifest 都不读', async () => {
  /**
   * **判据是「远端有 N 份资产时，一轮空同步读几次 manifest」**。
   *
   * 上传判据只需要名字（hash 即名字），下载判据只需要「引用里本地缺的」——
   * 两边都不需要「远端全部 manifest 的正文」。这条若退化成整份读回，
   * 每轮同步就要付 O(资产数) 次 GET（实测 2000 份 ≈ 2.8s 本地、10ms RTT 下 23s），
   * 而这条路径与「这一轮有没有新资产」无关，常态是一份都没有。
   */
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  let manifestReads = 0
  const remoteNames = new Set<string>()
  for (let i = 0; i < 200; i++) remoteNames.add(`h${i}`)

  const local = new Map<string, AssetMeta>()
  for (const h of remoteNames) local.set(h, localMeta(h))

  const r = await syncAssets({
    deps: {
      store,
      sealer,
      epoch: 1,
      local: () => local,
      openRead: () => null,
      writeFile: () => ({ hash: '', mime: '', size: 0, createdAt: 0 }),
      scratchPath,
      remoteAssetNames: async () => remoteNames,
      readManifest: async () => {
        manifestReads++
        return null
      },
      writeManifest: async () => {},
    },
    referenced: [],
  })

  assert.equal(r.uploaded, 0, '远端已有的不该重传')
  assert.equal(r.downloaded, 0, '没有引用就不下载')
  assert.equal(manifestReads, 0, '空同步不该读任何 manifest')
})

/* ------------------------------------------------------------ 重试列表（missing 不丢） */
test('pending 列表：坏值和非数组当空，保留唯一且非空的字符串', () => {
  assert.deepEqual(parsePendingAssets(undefined), [])
  assert.deepEqual(parsePendingAssets(''), [])
  assert.deepEqual(parsePendingAssets('not json'), [])
  assert.deepEqual(parsePendingAssets('{"a":1}'), [])
  assert.deepEqual(parsePendingAssets('["a","a","","b",3,null]'), ['a', 'b'])
})

test('本轮引用并上轮缺口：重复触及不改排队次序，新项排在原队列后', () => {
  assert.deepEqual(mergeAssetRefs(['b', 'a'], ['c', 'a']), ['c', 'a', 'b'])
  assert.deepEqual(mergeAssetRefs([], []), [])
  assert.deepEqual(mergeAssetRefs(['x'], []), ['x'], '没有缺口时只发本轮引用')
})

test('重试列表：两类缺口都留下，超过一轮预算也不丢', () => {
  /**
   * **判据是「还欠着的都重试」，不分前途**。
   *
   * 「读不出」可能是瞬时的（刚写完还列不到、网络抖动），不重试就是把一次抖动
   * 当成永久缺失；真读不出的那些重试也拉不到，留着只为下一次分类时再报一遍。
   */
  assert.deepEqual(pendingAssetsOf({ missing: ['a', 'b'], unreadable: ['x'] }), ['a', 'b', 'x'])
  assert.deepEqual(pendingAssetsOf({ missing: [], unreadable: ['x'] }), ['x'], '读不出的不能被当成「不用再试」')
  const many = Array.from({ length: PENDING_ASSETS_LIMIT + 100 }, (_, i) => `h${i}`)
  assert.deepEqual(pendingAssetsOf({ missing: many, unreadable: ['x'] }), [...many, 'x'])
})

async function retryFixture(t: TestContext) {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'electron') return { url: 'data:text/javascript,export const safeStorage = {}', shortCircuit: true }
      return next(specifier, context)
    },
  })
  const { SyncService, syncAssetIndexOf } = await import('../electron/sync/service.ts').finally(() => hook.deregister())
  const dir = mkdtempSync(join(tmpdir(), 'qua-asset-retry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const settings = new Map<string, string>()
  const service = new SyncService({
    libraryDir: dir, userDataDir: dir, libraryId: 'retry',
    getSetting: key => settings.get(key) ?? null,
    setSetting: (key, value) => settings.set(key, value),
    resetBookkeeping() {}, hasBookkeeping: () => false,
  })
  assert.ok('recoveryCode' in await service.createKey(1))
  const store = new MemoryStore()
  t.mock.method(service, 'currentStore', () => store)
  const files = new Map<string, Uint8Array>()
  const live = new Set<string>()
  const index = async () => ({
    local: new Map([...files.keys()].map(h => [h, localMeta(h)] as const)),
    referenced: [...live],
  })
  const request = (referenced: string[], assets = index) => service.syncAssets({
    referenced, scratchPath,
    assertCurrent() {},
    assets,
    openRead: h => streamOf(files.get(h)!),
    writeFile: async (hash, path) => {
      const bytes = new Uint8Array(readFileSync(path))
      assert.equal(sha(bytes), hash)
      files.set(hash, bytes)
      return localMeta(hash)
    },
  })
  const sync = (referenced: string[], assets = index) => {
    for (const hash of referenced) live.add(hash)
    return request(referenced, assets)
  }
  const pending = () => parsePendingAssets(settings.get(PENDING_ASSETS_SETTING))
  return { store, sync, files, pending, service, index, live, request, syncAssetIndexOf }
}

test('宿主仍持有引用时空提示不清队，删除最后一处后过时提示不能复活，恢复后无需再编辑', async t => {
  const { store, sync, pending, request, live } = await retryFixture(t)
  const hash = sha(imageBytes(512))
  await sync([hash])
  assert.deepEqual((await request([])).missing, [hash])
  live.clear()
  const reads = t.mock.method(store, 'get')
  assert.deepEqual((await request([hash])).missing, [])
  assert.deepEqual(pending(), [])
  assert.equal(reads.mock.callCount(), 0)
  live.add(hash)
  assert.deepEqual((await request([])).missing, [hash])
  assert.deepEqual(pending(), [hash])
})

test('宿主补回旧队列截掉的第 201 项，空提示可下载，旧项 200 上限仍有效', async t => {
  const { sync, pending, request, live, files } = await retryFixture(t)
  const bytes = imageBytes(512)
  const hash = sha(bytes)
  files.set(hash, bytes)
  await sync([])
  files.clear()
  const old = Array.from({ length: PENDING_ASSETS_LIMIT }, (_, i) => i.toString(16).padStart(64, '0'))
  await sync(old)
  live.add(hash)
  assert.deepEqual(pending(), old)
  const result = await request([])
  assert.equal(result.downloaded, 1)
  assert.deepEqual(files.get(hash), bytes)
  assert.equal(result.missing.length, PENDING_ASSETS_LIMIT - 1)
  assert.equal(result.deferredCount, 1)
  assert.deepEqual(new Set(pending()), new Set(old))
})

test('宿主摘要未就绪或有坏行时不能当空库，保留新旧待办，不请求远端', async t => {
  const { store, sync, pending, index, syncAssetIndexOf } = await retryFixture(t)
  const old = sha(imageBytes(512))
  const next = sha(imageBytes(256))
  await sync([old])
  const lists = t.mock.method(store, 'list')
  for (const reply of [
    null, { status: 'pending', rows: [], referenced: [] }, { status: 'ok', rows: [] },
    { status: 'ok', rows: [], referenced: [old, null] },
    { status: 'ok', rows: [], referenced: ['bad'] },
    { status: 'ok', rows: [null], referenced: [] },
    { status: 'ok', rows: [localMeta('bad')], referenced: [] },
  ]) {
    await assert.rejects(sync([next], async () => {
      const { referenced } = syncAssetIndexOf(reply)
      return { ...await index(), referenced }
    }), /asset index unavailable|invalid asset/)
    assert.deepEqual(pending(), [old, next])
  }
  assert.equal(lists.mock.callCount(), 0)
  assert.deepEqual(syncAssetIndexOf({ status: 'ok', rows: [], referenced: [] }), { rows: [], referenced: [] })
  assert.deepEqual((await sync([])).missing, [old, next])
})

test('同库重载的索引在前轮落库后才读取，同一附件只下载一次', async t => {
  const { store, sync, files, pending, index } = await retryFixture(t)
  const bytes = imageBytes(512)
  const hash = sha(bytes)
  files.set(hash, bytes)
  await sync([])
  files.clear()
  const start = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const get = store.get.bind(store)
  let manifests = 0
  t.mock.method(store, 'get', async (name: string) => {
    if (name === `assets/${hash}`) {
      manifests++
      start.resolve()
      await release.promise
    }
    return get(name)
  })
  const first = sync([hash])
  await start.promise
  const later = sync([hash], async () => {
    assert.deepEqual(files.get(hash), bytes)
    return index()
  })
  release.resolve()
  const result = await Promise.all([first, later])
  assert.deepEqual(result.map(r => r.downloaded), [1, 0])
  assert.equal(manifests, 1)
  assert.deepEqual(pending(), [])
})

test('索引读到一半库关闭，保留新旧待办并上报原错误，重开后空引用可重试', async t => {
  const { store, sync, pending } = await retryFixture(t)
  await sync(['old'])
  const closed = new Error('no-library')
  const lists = t.mock.method(store, 'list')
  await assert.rejects(sync(['new'], async () => { throw closed }), e => e === closed)
  assert.equal(lists.mock.callCount(), 0)
  assert.deepEqual(pending(), ['old', 'new'])
  assert.deepEqual((await sync([])).missing, ['old', 'new'])
})

test('A 库等索引不阻塞 B 库，等待时锁定 A 不再请求原存储', async t => {
  const a = await retryFixture(t)
  const b = await retryFixture(t)
  const start = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const lists = t.mock.method(a.store, 'list')
  const first = a.sync(['a'], async () => {
    start.resolve()
    await release.promise
    return a.index()
  })
  await start.promise
  try {
    assert.deepEqual((await b.sync(['b'])).missing, ['b'])
  } finally {
    a.service.lock()
    release.resolve()
  }
  await assert.rejects(first, /asset sync target changed/)
  assert.equal(lists.mock.callCount(), 0)
  assert.deepEqual(a.pending(), ['a'])
  assert.deepEqual(b.pending(), ['b'])
})

test('同库重载时旧轮迟到不能覆盖后轮新增待办，前轮失败也不让同一附件重新欠着', async (t) => {
  const { store, sync, files, pending } = await retryFixture(t)
  const bytes = imageBytes(512)
  const hash = sha(bytes)
  files.set(hash, bytes)
  await sync([])
  files.clear()
  const get = store.get.bind(store)
  const start = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const events: string[] = []
  t.mock.method(store, 'get', async (name: string) => {
    if (name === `assets/${hash}`) {
      if (events.length === 0) {
        events.push('first')
        start.resolve()
        await release.promise
        events.push('failed')
        throw new Error('first interrupted')
      }
      events.push('retry')
    }
    return get(name)
  })
  const first = assert.rejects(sync([hash]), /first interrupted/)
  await start.promise
  const later = sync([hash, 'later'])
  await new Promise<void>(resolve => setImmediate(resolve))
  release.resolve()
  await first
  assert.deepEqual((await later).fetched.map(m => m.hash), [hash])
  assert.deepEqual(events, ['first', 'failed', 'retry'])
  assert.deepEqual(pending(), ['later'])
  assert.deepEqual(files.get(hash), bytes)
})

test('排队期间锁库，首轮 LIST 返回后停止并保留待办，后轮不能再拿旧密钥同步', async (t) => {
  const { store, sync, service, pending } = await retryFixture(t)
  const start = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const listing = t.mock.method(store, 'list', async () => {
    start.resolve()
    await release.promise
    return []
  })
  const first = sync(['a'])
  await start.promise
  const later = sync(['b'])
  service.lock()
  release.resolve()
  await assert.rejects(first, /asset sync target changed/)
  assert.deepEqual((await later).missing, [])
  assert.deepEqual(pending(), ['a'])
  assert.equal(listing.mock.callCount(), 1)
})

test('重试有界且轮转：队尾补齐可见，重复新旧引用只传一次，本地已补回的不再排队', async (t) => {
  const { store, sync, files, pending } = await retryFixture(t)
  const bytes = imageBytes(512)
  const hash = sha(bytes)
  files.set(hash, bytes)
  await sync([])
  const saved = await store.get(`assets/${hash}`)
  files.clear()
  await store.delete(`assets/${hash}`)
  const old = Array.from({ length: PENDING_ASSETS_LIMIT + 2 }, (_, i) => i.toString(16).padStart(64, '0'))
  const first = await sync([...old, hash])
  assert.equal(first.missing.length, old.length + 1)
  assert.equal(pending().length, old.length + 1)
  await store.put(`assets/${hash}`, saved!)
  const repaired = await sync([])
  assert.equal(repaired.downloaded, 1)
  assert.equal(repaired.deferredCount, old.length + 1 - PENDING_ASSETS_LIMIT)
  assert.equal(repaired.missing.length + repaired.deferredCount!, old.length)
  assert.deepEqual(files.get(hash), bytes)
  assert.ok(!pending().includes(hash))
  const reads = t.mock.method(store, 'get')
  const localBytes = imageBytes(97)
  const next = sha(localBytes)
  await sync([old[0]!, old[0]!, next, next])
  const tried = () => reads.mock.calls.map(c => c.arguments[0])
  assert.equal(new Set(tried()).size, PENDING_ASSETS_LIMIT + 2)
  assert.equal(tried().length, PENDING_ASSETS_LIMIT + 2)
  await sync([])
  assert.ok(old.every(h => tried().includes(`assets/${h}`)))
  assert.ok(!tried().includes(`assets/${hash}`))
  assert.equal(pending().length, old.length + 1)
  files.set(next, localBytes)
  await sync([])
  assert.ok(!pending().includes(next))
})

test('一份 manifest 放错名只报该附件不可读，其余字节正常落库，修复后不用再改引用', async (t) => {
  const { store, sync, files, pending } = await retryFixture(t)
  for (const bytes of [imageBytes(512), imageBytes(256)]) files.set(sha(bytes), bytes)
  const original = [...files.keys()].sort()
  await sync([])
  files.clear()
  const [bad, good] = original
  const saved = await store.get(`assets/${bad}`)
  await store.put(`assets/${bad}`, (await store.get(`assets/${good}`))!)
  const first = await sync(original)
  assert.ok(!('deferredCount' in first))
  assert.deepEqual(first.unreadable, [bad])
  assert.deepEqual(first.fetched.map(m => m.hash), [good])
  assert.deepEqual(pending(), [bad])
  await store.put(`assets/${bad}`, saved!)
  assert.deepEqual((await sync([])).fetched.map(m => m.hash), [bad])
  assert.deepEqual(pending(), [])
  assert.equal((await sync([])).downloaded, 0)
})

test('分块上传失败不发布 manifest，保留下载待办，重试后可凭同一引用取回原件', async t => {
  const { store, sync, files, pending } = await retryFixture(t)
  const bytes = new Uint8Array(DEFAULT_CDC.maxSize)
  const hash = sha(bytes)
  const other = sha(imageBytes(512))
  files.set(hash, bytes)
  const offline = new Error('first chunk upload failed')
  const put = t.mock.method(store, 'put', async (name: string) => {
    assert.match(name, /^chunks\//)
    throw offline
  })
  await assert.rejects(sync([hash, other]), e => e === offline)
  assert.equal(put.mock.callCount(), 1)
  assert.deepEqual(store.names(), [])
  assert.deepEqual(pending(), [other])
  put.mock.restore()
  const retry = await sync([])
  assert.equal(retry.uploaded, 1)
  assert.deepEqual(retry.missing, [other])
  assert.ok(store.names().includes(`assets/${hash}`))
  files.clear()
  assert.equal((await sync([])).downloaded, 1)
  assert.deepEqual(files.get(hash), bytes)
  assert.deepEqual(pending(), [other])
})

test('同步在 LIST、上传或下载中断，未轮到的旧项和新增引用都保留', async (t) => {
  const { store, sync, files, pending } = await retryFixture(t)
  const all = Array.from({ length: PENDING_ASSETS_LIMIT + 1 }, (_, i) => String(i))
  await sync(all)
  const bytes = imageBytes(512)
  files.set(sha(bytes), bytes)
  for (const method of ['list', 'put', 'get'] as const) {
    const failure = t.mock.method(store, method, async () => { throw new Error('interrupted') })
    await assert.rejects(sync([method]), /interrupted/)
    failure.mock.restore()
    all.push(method)
    assert.deepEqual(new Set(pending()), new Set(all))
  }
})

for (const part of ['manifest', 'chunk']) {
  test(`${part} GET 持续超时仍报原错，每轮重复提交同一组引用也能先取回健康文件`, async (t) => {
    const { store, sync, files, pending } = await retryFixture(t)
    for (const bytes of [imageBytes(512), imageBytes(256)]) files.set(sha(bytes), bytes)
    const [bad, good] = [...files.keys()].sort()
    const original = files.get(good!)!
    await sync([])
    files.clear()
    const reads: string[] = []
    const get = store.get.bind(store)
    const timeout = new Error('GET timed out')
    const broken = t.mock.method(store, 'get', async (name: string) => {
      const manifest = name.startsWith('assets/')
      if (manifest) reads.push(name.slice('assets/'.length))
      if (reads.at(-1) === bad && manifest === (part === 'manifest')) throw timeout
      return get(name)
    })
    const repeated = [bad!, good!, bad!]
    await assert.rejects(sync(repeated), (e) => e === timeout)
    assert.deepEqual(reads, [bad], '第一次网络错误立即结束本轮')
    assert.deepEqual(pending(), [good, bad])
    await assert.rejects(sync(repeated), (e) => e === timeout)
    assert.deepEqual(reads, [bad, good, bad])
    assert.deepEqual(files.get(good!), original)
    broken.mock.restore()
    assert.deepEqual((await sync([])).fetched.map(m => m.hash), [bad])
    assert.deepEqual(pending(), [])
  })
}

test('每个 GET 都失败时一轮只尝试一项，不让未尝试的同批引用排到后来的新项之后', async (t) => {
  const { store, sync, pending } = await retryFixture(t)
  const old = Array.from({ length: PENDING_ASSETS_LIMIT + 3 }, (_, i) => String(i))
  await sync(old)
  const reads = t.mock.method(store, 'get', async () => { throw new Error('offline') })
  for (let i = 0; i < 3; i++) {
    await assert.rejects(sync([old[0]!, 'same', `new-${i}`]), /offline/)
    assert.equal(reads.mock.callCount(), i + 1)
    assert.equal(reads.mock.calls[i]!.arguments[0], `assets/${old[i]}`)
    assert.equal(pending().length, old.length + 2 + i)
  }
})

/* ------------------------------------------------------------ 缺口分类：等得到 ／ 等不到 */
test('syncAssets：名字不在远端 ⇒ missing；名字在却读不出 ⇒ unreadable', async () => {
  /**
   * **判据是「名字在不在远端」，不是「这一轮拉没拉到」**。
   *
   * 两类的前途不同：还不在桶里的，持有原件的那台一同步就补上；在桶里却读不出的，
   * 上传侧只看名字、不会重传，等不好。合成一个列表，界面就只能一律说「等一等」。
   */
  const r = await syncAssets({
    deps: {
      store: new MemoryStore(),
      sealer: realSealer(newRootKey()),
      epoch: 1,
      local: () => new Map(),
      openRead: () => null,
      writeFile: () => ({ hash: '', mime: '', size: 0, createdAt: 0 }),
      scratchPath,
      remoteAssetNames: async () => new Set(['present-but-broken']),
      readManifest: async () => null,
      writeManifest: async () => {},
    },
    referenced: ['not-there-yet', 'present-but-broken'],
  })
  assert.deepEqual(r.missing, ['not-there-yet'])
  assert.deepEqual(r.unreadable, ['present-but-broken'])
  assert.equal(r.downloaded, 0)
})

test('syncAssets：manifest 读得出、块缺了 ⇒ unreadable（不是「远端还没有」）', async () => {
  const store = new MemoryStore()
  const sealer = realSealer(newRootKey())
  const bytes = imageBytes(2_400_000, 11)
  const hash = sha(bytes)
  const manifests = new Map<string, AssetManifest>()

  // ① A 机器上传（块 ＋ manifest 进桶）
  await syncAssets({
    deps: {
      store,
      sealer,
      epoch: 1,
      local: () => new Map([[hash, localMeta(hash, 'image/png', { w: 1024, h: 768 })]]),
      openRead: () => streamOf(bytes),
      writeFile: () => ({ hash: '', mime: '', size: 0, createdAt: 0 }),
      scratchPath,
      remoteAssetNames: async () => new Set(manifests.keys()),
      readManifest: async (h) => manifests.get(h) ?? null,
      writeManifest: async (m) => {
        manifests.set(m.hash, m)
        const sealed = await sealer.sealContent('blob', 1, new TextEncoder().encode(JSON.stringify(m)))
        await store.put(`assets/${m.hash}`, sealed.bytes)
      },
    },
    referenced: [],
  })
  const manifest = manifests.get(hash)
  assert.ok(manifest, 'A 必须写下 manifest')
  await store.delete(`chunks/${manifest.chunks[0]!}`)

  // ② B 机器：manifest 读得到，但有一块取不回来
  const r = await syncAssets({
    deps: {
      store,
      sealer,
      epoch: 1,
      local: () => new Map(),
      openRead: () => null,
      writeFile: () => ({ hash: '', mime: '', size: 0, createdAt: 0 }),
      scratchPath,
      remoteAssetNames: async () => new Set(manifests.keys()),
      readManifest: async (h) => manifests.get(h) ?? null,
      writeManifest: async () => {},
    },
    referenced: [hash],
  })
  assert.deepEqual(r.unreadable, [hash], '名字在、内容交不出 ⇒ 读不出')
  assert.deepEqual(r.missing, [], '名字在远端，不能报成「还没到」')
})
