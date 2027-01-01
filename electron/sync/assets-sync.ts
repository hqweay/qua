/**
 * **资产同步**（主进程）：把本地的图片／文件按内容寻址传上桶、或从桶拉下来。
 *
 * ## 一句话
 *
 * 一个资产 ＝ 一份字节。上传时 CDC 切块、每块加密、按内容寻址只传缺的；
 * 下载时按 manifest 把块拼回来、校验、落本地。
 *
 * ## 为什么资产走「块」而正文走「格」
 *
 * | | 单位 | 为什么 |
 * |---|---|---|
 * | 正文 | 格 | 合并要按格判胜负；字节切片不承载语义 |
 * | 资产 | 内容块 | 字节没有「字段」，它只有「变没变」；切块让「改一处」只传一块 |
 *
 * 两者共用同一套加密（`sealContent`，内容寻址那套 AAD），所以去重成立：
 * 同一份字节永远得到同一个名字。
 *
 * ## 上传流程
 *
 * ```
 * 本地字节 → CDC 切块 → 每块算 sha256 → 只传服务端没有的 → 写 manifest
 * ```
 *
 * `missingChunks` 的判据是「服务端已有的块指纹集合」。那个集合靠 **LIST 前缀**
 * 得到（名字就是 HMAC(sha256)，所以列名字＝列指纹，不需要读任何对象内容）。
 *
 * ## 下载流程
 *
 * ```
 * 读 manifest → 按块名 GET → 拼接 → 校验整体 sha256 → 落本地
 * ```
 *
 * 拼接后**必须再校验一次整体 hash**：块级校验证明每一块没坏，整体校验证明
 * 「这些块确实拼成这一份资产」——少了它，块序错、块缺失都会静默产出一份错文件。
 */
import { createHash } from 'node:crypto'
import { closeSync, createWriteStream, mkdtempSync, openSync, readFileSync, readSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CdcCutter, cutPoints, DEFAULT_CDC } from '../../src/core/sync/cdc.ts'
import { sniffImageDims, type AssetMeta } from '../../src/core/infra/assets.ts'
import type { RemoteStore, Sealer } from '../../src/core/sync/engine.ts'

export type AssetObjects = Pick<RemoteStore, 'list' | 'get' | 'put'>

/** 资产块的上传/下载并发上限（写更容易撞限流，取得比读保守） */
const PUT_CONCURRENCY = 4
const GET_CONCURRENCY = 8

/** 内部哨兵：缺块/解不开/校验不过都归成「这一份拉不全」 */
class MissingChunk extends Error {}

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

/**
 * **一份资产的 manifest**。
 *
 * ## 为什么 `chunks` 存的是**对象名**而不是明文 hash
 *
 * 桶里的对象名是 `HMAC(sha256(明文))`，而算它**必须先有明文**。
 * 下载时明文在桶里，要知道名字才能 GET ⇒ 若 manifest 只存明文 hash，
 * 就形成一个死锁：**要拿明文得先有名字，要名字得先有明文**。
 *
 * ⇒ `chunks` 存**名字**（可直接 GET），`plainHashes` 存明文 hash（解开后校验）。
 * 两者一一对应，顺序相同。多存一份 32 字节的 hash 换掉一个死锁，值得。
 */
export interface AssetManifest {
  /** 资产的明文 hash（本地 `assets/<hash>` 的那个 hash；整体校验用） */
  hash: string
  mime: string
  size: number
  /**
   * **显示尺寸（布局提示，不是身份）**：正常入库时解码得到（EXIF 已校正）。
   *
   * 为什么随 manifest 走：下载侧写行时拿不到本地解码结果，不带上这一格，
   * 新设备上的行就是空的 ⇒ 图加载前没有 `aspect-ratio` 占位，行高先塌再弹。
   * 旧 manifest 没有这两格 ⇒ 下载侧从字节头补（PNG/GIF/JPEG/WebP；AVIF 不猜）。
   */
  w?: number
  h?: number
  /** 按序的**对象名**（`HMAC(sha256(明文))`；可直接拼成 `chunks/<name>` 去 GET） */
  chunks: string[]
  /** 按序的**明文 hash**（解开每块后校验它；与 `chunks` 同序同长） */
  plainHashes: string[]
}

/** 资产在桶里的前缀（与包／快照分开：它们是不可变对象，这套也是） */
const ASSET_PREFIX = 'chunks/'

/**
 * **manifest 的前缀**：`assets/<资产hash>`。
 *
 * 为什么 manifest 不放在 `chunks/` 下：`chunks/` 的名字由**内容**算（HMAC），
 * 不可逆 ⇒ 无法「按资产 hash 找到它的 manifest」。
 * 而下载时手里只有资产 hash（正文里引用的那个），所以 manifest 必须以它为名。
 *
 * 加密仍走内容寻址那套（AAD 不绑位置），所以同一份 manifest 永远同名同密文。
 */
export const ASSET_MANIFEST_PREFIX = 'assets/'

/**
 * **上传一份资产**（只传缺的块）。
 *
 * 返回「这次真正上传了几个块」——用于断言「改一处只传一块」。
 */
export async function uploadAsset(args: {
  store: AssetObjects
  sealer: Sealer
  epoch: number
  hash: string
  mime: string
  /** 本地行里的显示尺寸；缺省 ⇒ manifest 不带（下载侧按字节头补） */
  dims?: { w?: number; h?: number }
  /**
   * 字节来源（择一）：`source` 是流式源（生产路径：整份文件从不进内存，
   * 切块器逐块出块）；`bytes` 是小文件适配器（测试与小字节的直传）。
   * 两者走同一条切分与完整性校验（见 `CdcCutter` 与 `cutPoints` 的等价断言）。
   */
  source?: () => AsyncIterable<Uint8Array>
  bytes?: Uint8Array
  /** 服务端已有的块名集合（来自 LIST）；缺省 ⇒ 现查一次 */
  known?: ReadonlySet<string>
}): Promise<{ uploaded: number; manifest: AssetManifest }> {
  if (!args.source && !args.bytes) throw new Error('asset upload: source or bytes required')
  /**
   * **比对的是「桶里的名字」，不是明文 hash**（与上一版同一条理由，结论不变）：
   * 桶里的名字是 `HMAC(sha256(明文))`，manifest 里存明文 hash 自校验，两者直接比会
   * 永远「全缺」⇒ 每次重传整份。每块先算一次 `sealContent` 拿名字再与已知集合比，
   * 名字是确定性的，这一步不产生上传。
   */
  const known = args.known ?? (await knownChunkNames(args.store))
  const cutter = new CdcCutter(DEFAULT_CDC)
  const hasher = createHash('sha256')
  let total = 0
  let uploaded = 0
  const chunkNames: string[] = []
  const plainHashes: string[] = []
  /**
   * **缺失块并发上传（有上限）**：串行会让几十个 RTT 首尾相接，无界并发会被限流。
   * 写比读更保守。顺序由下标占位保住：先同步占位+算明文 hash，异步封存回填名字，
   * 所以并发不打乱 manifest 的块序（下载侧按序拼装）。
   */
  const inflight = new Set<Promise<void>>()
  let failure: { error: unknown } | undefined
  const emit = (plain: Uint8Array): void => {
    const idx = chunkNames.length
    chunkNames.push('')
    plainHashes.push(sha(plain))
    const task = (async (): Promise<void> => {
      const sealed = await args.sealer.sealContent('blob', args.epoch, plain)
      chunkNames[idx] = sealed.name
      if (!known.has(sealed.name)) {
        uploaded++
        await args.store.put(`${ASSET_PREFIX}${sealed.name}`, sealed.bytes)
      }
    })()
    // 流还在读时任务就可能失败。摘出在途集合前先接住最早的错误，不能等到收尾才订阅。
    const tracked = task.catch(error => {
      failure ??= { error }
    }).finally(() => {
      inflight.delete(tracked)
    })
    inflight.add(tracked)
  }
  const drain = async (remaining: number): Promise<void> => {
    while (!failure && inflight.size > remaining) await Promise.race(inflight)
    if (failure) throw failure.error
  }
  const feed = async (plain: Uint8Array): Promise<void> => {
    if (failure) throw failure.error
    emit(plain)
    await drain(PUT_CONCURRENCY - 1)
  }
  const iterable: AsyncIterable<Uint8Array> = args.source
    ? args.source()
    : (async function* () {
        if (args.bytes && args.bytes.byteLength > 0) yield args.bytes
      })()
  for await (const data of iterable) {
    hasher.update(data)
    total += data.byteLength
    for (const plain of cutter.push(data)) await feed(plain)
  }
  const tail = cutter.flush()
  if (tail !== null) await feed(tail)
  await drain(0)
  // 整体校验：流式算出的总 hash 必须等于调用方声明的资产 hash（读到一半文件被换掉在这里现形）
  if (hasher.digest('hex') !== args.hash) throw new Error('asset upload: overall hash mismatch')
  return {
    uploaded,
    manifest: {
      hash: args.hash,
      mime: args.mime,
      size: total,
      ...(args.dims?.w !== undefined ? { w: args.dims.w } : {}),
      ...(args.dims?.h !== undefined ? { h: args.dims.h } : {}),
      chunks: chunkNames,
      plainHashes,
    },
  }
}

/**
 * **服务端已有的块名集合**（`HMAC` 那一段）。
 *
 * 为什么存的是 HMAC 而不是明文 hash：名字不可逆，服务器因此学不到
 * 「这两段明文是否相同」（除非它有你没见过的字典）。
 * 代价是比对时必须先算 HMAC——见 `uploadAsset` 里那段。
 */
export async function knownChunkNames(store: AssetObjects): Promise<Set<string>> {
  const names = await store.list(ASSET_PREFIX)
  return new Set(names.map((n) => n.slice(ASSET_PREFIX.length)).filter((n) => n !== ''))
}

/**
 * **下载一份资产**（按 manifest 拼回来）。
 *
 * 三道校验，缺一不可：
 *   ① 每块解开后算 sha256，必须等于 `plainHashes[i]`（块级完整）；
 *   ② 拼完算整体 sha256，必须等于 `manifest.hash`（**这一份**资产完整）；
 *   ③ 长度必须等于 `manifest.size`（防「块都在但多了／少了」）。
 */
export async function downloadAssetToFile(args: {
  store: AssetObjects
  sealer: Sealer
  epoch: number
  manifest: AssetManifest
  /** 拼装输出（临时文件）：校验全过后由调用方落库消费；失败/不符时本函数删掉它 */
  tmpPath: string
}): Promise<number | null> {
  const { chunks, plainHashes } = args.manifest
  if (chunks.length !== plainHashes.length) return null // 坏 manifest
  const fetchOne = async (i: number): Promise<Uint8Array> => {
    const bytes = await args.store.get(`${ASSET_PREFIX}${chunks[i]}`)
    if (!bytes) throw new MissingChunk()
    const plain = await args.sealer.openContent('blob', args.epoch, bytes)
    if (!plain) throw new MissingChunk()
    if (sha(plain) !== plainHashes[i]) throw new MissingChunk()
    return plain
  }
  const hasher = createHash('sha256')
  let total = 0
  const ws = createWriteStream(args.tmpPath)
  const wsClosed = new Promise<void>((resolve) => ws.on('close', () => resolve()))
  try {
    /**
     * **窗口预取、按序落写**：同时在途 ≤ GET_CONCURRENCY（慢的块不挡快的），
     * 但写盘严格按 manifest 序。任一块缺/解不开/校验不过 ⇒ 整份作废（语义与
     * 并发整取一致：半份资产不是资产），临时文件删掉。
     */
    const pending = new Map<number, Promise<Uint8Array>>()
    let launched = 0
    const fill = (): void => {
      while (pending.size < GET_CONCURRENCY && launched < chunks.length) {
        const i = launched++
        const p = fetchOne(i)
        p.catch(() => {}) // 先占位防 unhandled；真正 await 时序点再抛
        pending.set(i, p)
      }
    }
    for (let i = 0; i < chunks.length; i++) {
      fill()
      const p = pending.get(i)!
      pending.delete(i)
      const plain = await p
      hasher.update(plain)
      total += plain.byteLength
      await new Promise<void>((resolve, reject) => {
        ws.write(plain, (e) => (e ? reject(e) : resolve()))
      })
    }
    await new Promise<void>((resolve, reject) => {
      ws.end((e: Error | undefined) => (e ? reject(e) : resolve()))
    })
  } catch (error) {
    // 先毁流再等它真的关：打开中的流在目录被删后会迟到 ENOENT（测试里表现为「用例结束后才冒错」）
    ws.destroy()
    await wsClosed
    rmSync(args.tmpPath, { force: true })
    if (error instanceof MissingChunk) return null
    throw error
  }
  // ③ 长度校验 ② 整体校验（都过才算数）
  if (total !== args.manifest.size || hasher.digest('hex') !== args.manifest.hash) {
    rmSync(args.tmpPath, { force: true })
    return null
  }
  return total
}

/**
 * **下载一份资产到内存**（按 manifest 拼回来）：流式核心的适配器，只供小文件与断言用；
 * 生产路径走 `downloadAssetToFile`（整份不进内存）。三道校验与流式版完全同源。
 */
export async function downloadAsset(args: {
  store: AssetObjects
  sealer: Sealer
  epoch: number
  manifest: AssetManifest
}): Promise<Uint8Array | null> {
  const dir = mkdtempSync(join(tmpdir(), 'qua-asset-dl-'))
  const tmpPath = join(dir, 'asset.bin')
  try {
    const size = await downloadAssetToFile({ ...args, tmpPath })
    return size === null ? null : new Uint8Array(readFileSync(tmpPath))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * **一次同步里要传哪些资产**：本地有、远端 manifest 里没有的。
 *
 * 判据是**内容 hash 的集合差**，与「什么时候加的」无关——
 * 同一份字节换个文件名、换个地方引用，都不该再传一次。
 */
export function assetsToUpload(localHashes: readonly string[], remoteHashes: ReadonlySet<string>): string[] {
  return [...new Set(localHashes)].filter((h) => !remoteHashes.has(h))
}

/**
 * **一次同步里要拉哪些资产**：正文引用到了、本地没有的。
 *
 * `referenced` 是「正文里出现的 asset hash」（由渲染层从格算出来）；
 * `local` 是本地 `assets` 表里有的。差集就是要拉的。
 *
 * 为什么按「被引用」而不是「远端有」：远端可能留着已经不用的资产（历史引用），
 * 全拉回来是浪费流量与磁盘。
 */
export function assetsToDownload(referenced: readonly string[], local: ReadonlySet<string>): string[] {
  return [...new Set(referenced)].filter((h) => !local.has(h))
}

/** 供断言用：切块数（与 `cdc.ts` 同一条算法，这里只是换个名字给同步层用） */
export function chunkCountOf(bytes: Uint8Array): number {
  return cutPoints(bytes, DEFAULT_CDC).length
}

/* ------------------------------------------------------------ 从内容收集引用 */

/**
 * **从一批格里的属性收集资产引用**。
 *
 * 资产引用住在块的 `_asset` 属性里（图片块的身体），值是资产 hash。
 * 为什么从**格**而不是从块：同步层手里只有格（那是它的传输单位），
 * 而 `_asset` 在格里是 `b:<id>#p:_asset` 这个标量格。
 *
 * 为什么不用「本地所有资产」：那样会把历史遗留的、已经没人引用的资产
 * 也一直传上去——远端留着它们就够了，新设备不需要拉。
 */
export function assetRefsInCells(cells: readonly { key: string; value: unknown }[]): string[] {
  const out = new Set<string>()
  for (const c of cells) {
    if (!c.key.endsWith('#p:_asset')) continue
    if (typeof c.value === 'string' && c.value !== '') out.add(c.value)
  }
  return [...out]
}

/**
 * **从正文的 run 序列收集资产引用**（图片可能作为行内原子出现）。
 *
 * run 的形状由 `core/model/runs.ts` 定；这里只认「有 `asset` 字段的 run」，
 * 不解释别的字段——资产同步不需要知道 run 的完整语义。
 */
export function assetRefsInRuns(runs: unknown): string[] {
  const out = new Set<string>()
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x)
      return
    }
    if (v === null || typeof v !== 'object') return
    const o = v as Record<string, unknown>
    if (typeof o.asset === 'string' && o.asset !== '') out.add(o.asset)
    for (const x of Object.values(o)) walk(x)
  }
  walk(runs)
  return [...out]
}

/* ------------------------------------------------------------ 一轮资产同步 */

/** 资产同步需要的两端（本地资产库 ＋ 远端） */
export interface AssetSyncDeps {
  store: AssetObjects
  sealer: Sealer
  epoch: number
  /** 本地有哪些资产（hash → 行；mime 与尺寸都从这一份读） */
  local: () => Map<string, AssetMeta>
  /** **流式读**本地一份资产的字节；行在文件不在 ⇒ `null`（整份文件不进同步层内存） */
  openRead: (hash: string) => AsyncIterable<Uint8Array> | null
  /**
   * **把已拼好的临时文件落进本地库**（含远端带来的尺寸），返回**落库后的那一行**。
   * 消费 `tmpPath`（成功 rename／冲突删除／校验失败删除都不留）；尺寸缺格时落库侧从文件头补。
   */
  writeFile: (hash: string, tmpPath: string, mime: string, dims?: { w?: number; h?: number }) => AssetMeta | Promise<AssetMeta>
  /** 下载拼装的临时文件路径（同步层自己删除用不着的残件；落库成功的已 consume） */
  scratchPath: () => string
  /**
   * **远端有哪些资产的名字**（一次 LIST `assets/`，不读内容）。
   *
   * 上传判据只需要「这个 hash 在不在远端」，而名字本身就是 hash——列名字就够，
   * 不需要 manifest 的正文（那是下载时才要的「怎么拼」）。
   */
  remoteAssetNames: () => Promise<Set<string>>
  /**
   * **读一份 manifest**；远端没有 ⇒ `null`。
   *
   * 只为**这一轮真要下载的 hash** 调：manifest 是下载的必需输入（块名与校验都在里面），
   * 与「远端一共有多少资产」无关。整份读回来会让每轮同步付 O(资产数) 次 GET。
   */
  readManifest: (hash: string) => Promise<AssetManifest | null>
  /**
   * **写一份 manifest 到远端**。
   *
   * 为什么它是必需的一步而不是可选：manifest 是「这份资产由哪些块组成」的唯一记录。
   * 不写它，块传上去了但**没人知道怎么拼回来**——另一台机器拉到的是
   * 「一堆孤儿块」，而资产本身永远显示缺失。
   */
  writeManifest: (manifest: AssetManifest) => Promise<void>
}

/** 一轮资产同步的结果 */
export interface AssetSyncResult {
  uploaded: number
  downloaded: number
  /**
   * **这一轮真正落进本地库的行**（不是 hash 名单：元信息是渲染层登记地址要用的）。
   *
   * 为什么随结果交回而不是让渲染层事后重读索引：主进程写库与渲染层的那份装载快照
   * 没有共享内存；重读是 O(全部资产)，而这一轮变了的只有这几行。
   */
  fetched: AssetMeta[]
  /** 远端尚未出现的引用。 */
  missing: string[]
  /** 名字在但清单或内容不可用；上传侧只看名字，无法据此自动重传。 */
  unreadable: string[]
  /** 未轮到的旧缺口只交回数量，尚不能断定缺失或不可读。 */
  deferredCount?: number
}

/** 没有存储／没有钥匙时的一轮：什么都没做，两个名单都是空的 */
export function noAssetSyncResult(): AssetSyncResult {
  return { uploaded: 0, downloaded: 0, fetched: [], missing: [], unreadable: [] }
}

/**
 * **跑一轮资产同步**。
 *
 * 两个方向：
 *   · 上传：本地有、远端 manifest 里没有的；
 *   · 下载：正文引用到、本地没有的。
 *
 * 判据都是**内容 hash 的集合差**，与「什么时候加的」无关。
 *
 * **manifest 与块一起传**：块是内容，manifest 是「怎么拼」。少了后者，
 * 块在桶里但没人能拼回来——那是最糟的一种「看起来传了」。
 */
export async function syncAssets(args: {
  deps: AssetSyncDeps
  /** 正文引用到的资产 hash（由格算出来） */
  referenced: readonly string[]
}): Promise<AssetSyncResult> {
  const { deps } = args
  const localMap = deps.local()
  let uploaded = 0
  let downloaded = 0
  const fetched: AssetMeta[] = []
  const missing: string[] = []
  const unreadable: string[] = []

  /**
   * **上传判据只要名字，不要 manifest 正文**。
   *
   * 名字就是资产 hash（内容寻址），所以「远端有没有这份资产」＝「这个名字在不在」。
   * 这里若整份读回 manifest，每轮同步要付「一个 LIST ＋ 每个资产一次 GET ＋ 解密」，
   * 而这条路径与「这一轮有没有新资产」无关——常态是一份都没有。
   */
  const remoteNames = await deps.remoteAssetNames()
  const uploadHashes = assetsToUpload([...localMap.keys()], remoteNames)
  /**
   * **没有要上传的资产就不列 `chunks/`**。
   *
   * `chunks/` 只装资产块（快照分片在 `segments/`）：一个前缀一个家族，这次 LIST
   * 只看见资产，不会被十万个快照分片拖成上百个请求。
   * 而「这一轮没有新资产」是常态（资产只在首次引用时上传一次）——不为一次空上传
   * 付整段列举。下载路径不依赖这个集合（它按 `assets/` manifest 拉）。
   */
  const knownChunks = uploadHashes.length > 0 ? await knownChunkNames(deps.store) : new Set<string>()
  for (const hash of uploadHashes) {
    const meta = localMap.get(hash)
    const src = deps.openRead(hash)
    if (!meta || !src) continue // 行在文件不在：跳过（那是本地的事，不是同步的）
    const r = await uploadAsset({
      store: deps.store,
      sealer: deps.sealer,
      epoch: deps.epoch,
      hash,
      mime: meta.mime,
      dims: meta.w !== undefined || meta.h !== undefined ? { w: meta.w, h: meta.h } : undefined,
      source: () => src,
      known: knownChunks,
    })
    uploaded += r.uploaded
    /**
     * **块传完就写 manifest**（顺序不可反）：先写 manifest 再传块，
     * 中途失败会留下「manifest 说有块、块还没到」——另一台机器会拉到半份。
     */
    await deps.writeManifest(r.manifest)
  }

  // ② 下载：被引用、本地没有的
  /**
   * **只为要下的那几份读 manifest**：`assetsToDownload` 已是「引用里本地缺的」，
   * 空集时连一次 GET 都不发——这是「另一台机器还没同步过资产」之外的常态。
   */
  for (const hash of assetsToDownload(args.referenced, new Set(localMap.keys()))) {
    const manifest = await deps.readManifest(hash)
    if (!manifest || manifest.hash !== hash) {
      if (manifest || remoteNames.has(hash)) unreadable.push(hash)
      else missing.push(hash) // 名字不在：持有原件的那台还没同步，它一同步就补上
      continue
    }
    const tmpPath = deps.scratchPath()
    const size = await downloadAssetToFile({ store: deps.store, sealer: deps.sealer, epoch: deps.epoch, manifest, tmpPath })
    if (size === null) {
      unreadable.push(hash) // 块缺了／校验不过：manifest 在、内容交不出
      continue
    }
    /**
     * 尺寸优先用 manifest（上传机解码过，EXIF 已校正）。旧 manifest 没有这两格
     * 就从临时文件头补（有界 256KB，与落库侧的只补空格口径一致；补不到不阻塞）。
     */
    let dims: { w: number; h: number } | undefined
    if (typeof manifest.w === 'number' && typeof manifest.h === 'number' && manifest.w > 0 && manifest.h > 0) {
      dims = { w: manifest.w, h: manifest.h }
    } else {
      try {
        const head = Buffer.alloc(Math.min(size, 256 * 1024))
        const fd = openSync(tmpPath, 'r')
        try {
          readSync(fd, head, 0, head.length, 0)
        } finally {
          closeSync(fd)
        }
        dims = sniffImageDims(head) ?? undefined
      } catch {
        dims = undefined
      }
    }
    try {
      fetched.push(await deps.writeFile(hash, tmpPath, manifest.mime, dims))
    } finally {
      rmSync(tmpPath, { force: true })
    }
    downloaded++
  }

  return { uploaded, downloaded, fetched, missing, unreadable }
}
