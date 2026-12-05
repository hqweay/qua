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
import { chunkOf, sliceOf, cutPoints, DEFAULT_CDC } from '../../src/core/sync/cdc.ts'
import type { AssetMeta } from '../../src/core/infra/assets.ts'
import { sniffImageDims } from '../../src/core/infra/assets.ts'
import type { RemoteStore, Sealer } from '../../src/core/sync/engine.ts'
import { mapBounded } from '../../src/core/sync/bounded.ts'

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
  store: RemoteStore
  sealer: Sealer
  epoch: number
  hash: string
  mime: string
  /** 本地行里的显示尺寸；缺省 ⇒ manifest 不带（下载侧按字节头补） */
  dims?: { w?: number; h?: number }
  bytes: Uint8Array
  /** 服务端已有的块名集合（来自 LIST）；缺省 ⇒ 现查一次 */
  known?: ReadonlySet<string>
}): Promise<{ uploaded: number; manifest: AssetManifest }> {
  const chunks = chunkOf(args.bytes, sha, DEFAULT_CDC)
  /**
   * 每块先算一次 `sealContent`：它同时给出**对象名**（去重用）与密文。
   * 名字是确定性的，所以算它不产生任何上传。
   */
  const sealedChunks = await Promise.all(
    chunks.map((c) => args.sealer.sealContent('blob', args.epoch, sliceOf(args.bytes, c))),
  )
  const manifest: AssetManifest = {
    hash: args.hash,
    mime: args.mime,
    size: args.bytes.byteLength,
    ...(args.dims?.w !== undefined ? { w: args.dims.w } : {}),
    ...(args.dims?.h !== undefined ? { h: args.dims.h } : {}),
    chunks: sealedChunks.map((s) => s.name),
    plainHashes: chunks.map((c) => c.hash),
  }

  /**
   * **比对的是「桶里的名字」，不是明文 hash**。
   *
   * 桶里的名字是 `HMAC(sha256(明文))`（`sealContent` 算的），而 manifest 里存的是
   * 明文 `sha256`（它要能自校验）。两者不是同一个值——直接比会永远「全缺」，
   * 于是每次上传都重传整份资产，而去重静默失效。
   *
   * 折法是：对每个块的**明文**先算一次 `sealContent` 拿到名字，再与已知集合比。
   * 名字是确定性的（同明文同名），所以这一步不产生任何上传。
   */
  const known = args.known ?? (await knownChunkNames(args.store))

  /**
   * **缺失的块并发上传（有上限）**：串行会让几十个 RTT 首尾相接，无界并发会被限流。
   * 写比读更容易撞限流，所以上限取得比 GET 保守。
   */
  const missing = sealedChunks.filter((sealed) => !known.has(sealed.name))
  const results = await mapBounded(missing, PUT_CONCURRENCY, (sealed) =>
    args.store.put(`${ASSET_PREFIX}${sealed.name}`, sealed.bytes),
  )
  const failed = results.find((r) => !r.ok)
  if (failed !== undefined && !failed.ok) throw failed.error
  return { uploaded: missing.length, manifest }
}

/**
 * **服务端已有的块名集合**（`HMAC` 那一段）。
 *
 * 为什么存的是 HMAC 而不是明文 hash：名字不可逆，服务器因此学不到
 * 「这两段明文是否相同」（除非它有你没见过的字典）。
 * 代价是比对时必须先算 HMAC——见 `uploadAsset` 里那段。
 */
export async function knownChunkNames(store: RemoteStore): Promise<Set<string>> {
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
export async function downloadAsset(args: {
  store: RemoteStore
  sealer: Sealer
  epoch: number
  manifest: AssetManifest
}): Promise<Uint8Array | null> {
  const { chunks, plainHashes } = args.manifest
  if (chunks.length !== plainHashes.length) return null // 坏 manifest
  /**
   * **并发取块、按序拼**：结果顺序由 `mapBounded` 保证（按输入下标），所以校验与拼接
   * 仍按 manifest 序。任一块缺/解不开/校验不过 ⇒ 整体 `null`（语义与串行时一致：
   * 半份资产不是资产）。
   */
  const fetched = await mapBounded(chunks, GET_CONCURRENCY, async (name, i) => {
    const bytes = await args.store.get(`${ASSET_PREFIX}${name}`)
    if (!bytes) throw new MissingChunk()
    const plain = await args.sealer.openContent('blob', args.epoch, bytes)
    if (!plain) throw new MissingChunk()
    if (sha(plain) !== plainHashes[i]) throw new MissingChunk()
    return plain
  })
  const parts: Uint8Array[] = []
  for (const r of fetched) {
    if (!r.ok) return null
    parts.push(r.value)
  }
  const total = parts.reduce((n, p) => n + p.byteLength, 0)
  // ③ 长度校验
  if (total !== args.manifest.size) return null
  const joined = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    joined.set(p, at)
    at += p.byteLength
  }
  // ② 整体校验
  if (sha(joined) !== args.manifest.hash) return null
  return joined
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
  store: RemoteStore
  sealer: Sealer
  epoch: number
  /** 本地有哪些资产（hash → 行；mime 与尺寸都从这一份读） */
  local: () => Map<string, AssetMeta>
  /** 读本地一份资产的字节；没有 ⇒ `null` */
  read: (hash: string) => Uint8Array | null
  /** 落一份远端资产到本地（含远端带来的尺寸），返回**落库后的那一行** */
  write: (hash: string, bytes: Uint8Array, mime: string, dims?: { w?: number; h?: number }) => AssetMeta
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
  /**
   * **远端还没有这个名字**的引用。多半是持有原件的那台还没同步，它一同步就补上；
   * 这些每一轮都重试，在界面上显示「资产缺失」。
   */
  missing: string[]
  /**
   * **远端有这个名字，却交不出内容**：manifest 读不出（对象坏了，或不是这把钥匙
   * 写的），或者块缺了、校验不过。这一类不会自己好——上传侧只看名字，名字在场
   * 就不重传。和 `missing` 分开报：合成一句「没拉全」，「等一等都好」就会一直
   * 掩盖「等不好」，而后者是唯一需要人动手的状态。
   */
  unreadable: string[]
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
    const bytes = deps.read(hash)
    if (!meta || !bytes) continue // 行在文件不在：跳过（那是本地的事，不是同步的）
    const r = await uploadAsset({
      store: deps.store,
      sealer: deps.sealer,
      epoch: deps.epoch,
      hash,
      mime: meta.mime,
      dims: meta.w !== undefined || meta.h !== undefined ? { w: meta.w, h: meta.h } : undefined,
      bytes,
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
    if (!manifest) {
      if (remoteNames.has(hash)) unreadable.push(hash) // 对象在、读不出：上传侧不会再传，不会自己好
      else missing.push(hash) // 名字不在：持有原件的那台还没同步，它一同步就补上
      continue
    }
    const bytes = await downloadAsset({ store: deps.store, sealer: deps.sealer, epoch: deps.epoch, manifest })
    if (!bytes) {
      unreadable.push(hash) // 块缺了／校验不过：manifest 在、内容交不出
      continue
    }
    /**
     * 尺寸优先用 manifest（上传机解码过，EXIF 已校正）。旧 manifest 没有这两格
     * 就从字节头补；补不到（AVIF 的 ispe 位置不固定）也不阻塞入库——尺寸是布局提示。
     */
    const dims =
      typeof manifest.w === 'number' &&
      typeof manifest.h === 'number' &&
      manifest.w > 0 &&
      manifest.h > 0
        ? { w: manifest.w, h: manifest.h }
        : (sniffImageDims(bytes) ?? undefined)
    fetched.push(deps.write(hash, bytes, manifest.mime, dims))
    downloaded++
  }

  return { uploaded, downloaded, fetched, missing, unreadable }
}
