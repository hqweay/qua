/**
 * **资产在此刻长什么样** —— 把「正文里那个 hash」变成渲染需要的 `AssetView`。
 *
 * ## 这一层现在只做两件事
 *
 *   ① 把**随库装载一次的索引**（`AssetStorePort.index()`）变成一张表；
 *   ② 把「行在不在」「文件在不在」两件事合成一个 `state`。
 *
 * 上一版这里有一整套缓存：对象 URL、inflight 去重、订阅、回收 —— 那是「字节在渲染层
 * 没有一个可以名字的地址」的补偿。地址有了（`qua-asset://<hash>`），补偿就没了：
 * 地址是**同步**的字符串，字节由 `<img>` 自己去取。
 *
 * ## 三条纪律
 *
 *   1. **答案不落盘**：`state` 由索引与文件现算（`missing` / `unavailable` 是两种失败，
 *      给用户的建议不同）。写进 run 会在文件被清／还没同步时说谎。
 *   2. **`missing` 有三种来源，压成一个状态**：索引里没有这行（从没入库）、
 *      文件被删（`<img>` 报错 → `markAssetMissing`）、库打不开（`unavailable`，不是 missing）。
 *   3. **索引是唯一真相**：`mime/w/h` 都从这里来 —— 首帧就能画对，不靠「先画占位、
 *      等字节回来再重画」。
 */
import {
  assetFaceIcon,
  bookKindOf,
  assetViewUsable,
  externalFileUrl,
  isImageMime,
  mediaKindOfMime,
  MEDIA_FACE_ICON,
  type AssetMeta,
  type AssetView,
} from '../core/infra/assets.ts'
import { blockTypeOf, sourceKeyOf, assetSourceOf, remoteUrlOf, type AssetSource } from '../core/model/model.ts'
import { remoteMediaOf } from '../core/infra/remote-media.ts'
import { ASSET_TYPE } from '../core/model/types.ts'
import type { AssetNameKind } from '../core/relations/ref.ts'
import type { Block } from '../core/model/model.ts'
import type { AssetStorePort } from '../core/storage/asset-port.ts'
import { assetRefKindOf, isInternalAssetHash } from '../core/props/props.ts'
import { statusOf } from './source-status.ts'

/** 资产库打不开：所有资产都是 `unavailable`（不是「没有这份资产」）。 */
let store: AssetStorePort | null = null
let broken = false

/** 随库装载一次的索引：hash → 元信息。 */
const rows = new Map<string, AssetMeta>()
/** 行在、文件没了（`<img>` 报错过的 hash）。一次上锁，重开库时重来。 */
const gone = new Set<string>()
/** 外部来源取不到（`<img>`／`<video>` 报错）。键是 `sourceKeyOf`，不落盘。 */
const goneSources = new Set<string>()
/**
 * **同步声明过、这一轮字节还没落**的 hash。与 `gone` 分开：一个是「还没到」，
 * 一个是「到了但取不出」。前者有明确生命周期（同步出口登记/清除），后者只由 `<img>` 报错上锁。
 */
const pending = new Set<string>()
/** 需要重画的订阅者（地址就绪／文件判定缺失时）。**一批一次**：同步会一次到多份。 */
const listeners = new Set<(hashes: readonly string[]) => void>()
/** 与**实现**之间的那一条订阅（换库时要退掉，否则旧实现还会往新库的订阅者里打事件）。 */
let unsubPort: (() => void) | null = null

export function assetKeyOf(hash: string): string {
  return isInternalAssetHash(hash) ? hash.toLowerCase() : hash
}

function notify(hashes: readonly string[]): void {
  if (hashes.length === 0) return
  for (const fn of listeners) fn(hashes)
}

/**
 * 装上一个资产库并清空快照。`null` ⇒ 资产库不可用（web 里没开 IDB 也能跑）。
 *
 * ⚠️ 换库时把**实现的地址**一起放掉：订阅退掉、索引清空。上一版的清理逻辑在这里
 *    回收对象 URL；现在 URL 的生命周期归实现（它自己创建、自己回收），这层不再持有。
 */
export function useAssetStore(port: AssetStorePort | null): void {
  unsubPort?.()
  unsubPort = null
  store = port
  broken = false
  rows.clear()
  gone.clear()
  goneSources.clear()
  pending.clear()
  unsubPort = port?.onAddressChange((hash) => notify([assetKeyOf(hash)])) ?? null
}

/**
 * 拉一次全库索引。
 *
 * 读失败 ⇒ **整个资产库标成不可用**（`unavailable`），而不是「没有资产」：
 * 后者会让每一张图都显示「缺失」，用户会去找图，而真正要修的是存储。
 */
export async function loadAssetIndex(): Promise<void> {
  if (!store) {
    broken = true
    return
  }
  try {
    const list = await store.index()
    const next = new Map(
      list.map((meta) => {
        const hash = assetKeyOf(meta.hash)
        return [hash, hash === meta.hash ? meta : { ...meta, hash }] as const
      }),
    )
    const changed = new Set<string>()
    if (broken) {
      broken = false
      for (const hash of rows.keys()) changed.add(hash)
    }
    for (const [hash, meta] of next) {
      const prev = rows.get(hash)
      if (
        !prev ||
        prev.mime !== meta.mime ||
        prev.size !== meta.size ||
        prev.w !== meta.w ||
        prev.h !== meta.h
      ) {
        changed.add(hash)
        gone.delete(hash)
        pending.delete(hash)
      }
    }
    for (const hash of rows.keys()) if (!next.has(hash)) changed.add(hash)
    rows.clear()
    for (const [hash, meta] of next) rows.set(hash, meta)
    notify([...changed])
  } catch {
    broken = true
  }
}

function registerAsset(meta: AssetMeta, hash: string): void {
  rows.set(hash, hash === meta.hash ? meta : { ...meta, hash })
  gone.delete(hash)
  pending.delete(hash)
}

/** 本机插入命令只画新引用，旧的缺失或在途占位需要单独唤醒。 */
export function primeAsset(meta: AssetMeta, isReferenced?: (hash: string) => boolean): void {
  const hash = assetKeyOf(meta.hash)
  const repaint = gone.has(hash) || pending.has(hash) || (!rows.has(hash) && isReferenced?.(hash))
  registerAsset(meta, hash)
  if (repaint) notify([hash])
}

/** 同步下载没有本机插入命令，整批登记完再统一通知。 */
export function primeFetchedAssets(metas: readonly AssetMeta[]): void {
  const keys = new Set<string>()
  for (const meta of metas) {
    const hash = assetKeyOf(meta.hash)
    registerAsset(meta, hash)
    keys.add(hash)
  }
  notify([...keys])
}

/** 这份 hash 的元信息（详情浮层用）；没有就是 `null`。 */
export function assetMetaOf(hash: string): AssetMeta | null {
  return rows.get(assetKeyOf(hash)) ?? null
}

/**
 * 这份 hash 的字节取不到（`<img>` 报错）。
 *
 * 为什么由 `<img>` 来告诉我们：我们本来就不知道文件在不在 —— 直到浏览器去取。
 * 它正好会回答，而且只在这一份上回答一次（之后按 `missing` 画，不再重试）。
 */
export function markAssetMissing(hash: string): void {
  const key = assetKeyOf(hash)
  if (gone.has(key)) return
  gone.add(key)
  notify([key])
}

/** 资产库此刻可用吗（装配层判「能不能贴图」）。 */
export function assetsAvailable(): boolean {
  return store !== null && !broken
}

/**
 * 启动快照里有多少份资产。
 *
 * 为什么把它给诊断面：「图显示不出来」有两种原因——字节不在库（`missing`）、
 * 库本身打不开（`unavailable`）。只看得见 DOM 的话这两种长得一样，
 * 断言就必须能问到「库里有几份」才能分清。
 */
export function assetRowCount(): number {
  return rows.size
}

/**
 * 取一份资产**此刻**的样子。
 *
 * `missing` 与 `unavailable` 必须分开：前者「库里没有这份字节」（等同步／找回文件），
 * 后者「资产库本身打不开」（换环境／修存储）。两者给用户的动作不一样。
 *
 * 纯读：不发请求、不改状态 —— 地址由实现给（桌面版是个常量字符串）。
 */
export function assetViewOf(hash: string): AssetView {
  if (!store || broken) return { state: 'unavailable' }
  const key = assetKeyOf(hash)
  const meta = rows.get(key)
  if (!meta) return gone.has(key) ? { state: 'missing' } : pending.has(key) ? { state: 'pending' } : { state: 'missing' }
  if (gone.has(key)) return { state: 'missing' }
  const url = store.urlOf(key)
  return {
    state: 'ready',
    mime: meta.mime,
    ...(url ? { url } : {}),
    ...(meta.w !== undefined ? { w: meta.w } : {}),
    ...(meta.h !== undefined ? { h: meta.h } : {}),
    size: meta.size,
    source: 'owned',
  }
}

/**
 * **块级来源此刻的样子**：库内走资产索引，库外读设备探测到的状态。
 *
 * 外部来源的「在不在」由主进程探测回答（根离线 ≠ 文件缺失）；这一层不再自己
 * 猜。`unknown` 是「还没问」，画成固定几何的类型占位，由画身体的调用方触发一次探测。
 */
export function sourceViewOf(source: AssetSource): AssetView {
  if (source.kind === 'owned') return assetViewOf(source.hash)
  const ref = source.ref
  const key = sourceKeyOf(source)
  // 真正去取字节失败过（`<img>`/`<video>` 报错）比探测结果更硬：探测说在、取不出来，
  // 用户看到的仍是「不可用」。上锁到重开库，避免「报错 → 重画 → 再报错」的循环。
  if (goneSources.has(key)) {
    return { state: 'missing', mime: ref.mime, size: ref.size, source: 'external' }
  }
  const status = statusOf(source)
  const base = {
    mime: ref.mime,
    size: status.size ?? ref.size,
    mtime: status.mtime ?? ref.mtime,
    ...(status.checking === true ? { checking: true } : {}),
    source: 'external' as const,
  }
  switch (status.state) {
    case 'ready':
      return { ...base, state: 'ready', url: externalFileUrl(ref) }
    case 'changed':
      return {
        ...base,
        state: 'changed',
        url: externalFileUrl(ref, {
          size: status.size ?? ref.size,
          mtime: status.mtime ?? ref.mtime,
        }),
      }
    case 'offline':
      return { ...base, state: 'offline' }
    case 'missing':
      return { ...base, state: 'missing' }
    case 'unreadable':
      return { ...base, state: 'unreadable' }
    case 'pending':
      return { ...base, state: 'pending' }
    case 'unknown':
      return { ...base, state: 'unknown' }
  }
}

/**
 * 外部来源取不到：上锁一次并通知引用它的行。
 *
 * 这把锁比探测结果更硬（探测说在、取不出来，用户看到的仍是不可用），
 * 因此**恢复动作要先撤锁**：重试、重新链接、重新定位根都走下面的清理。
 */
export function markSourceMissing(source: AssetSource): void {
  if (source.kind === 'owned') {
    markAssetMissing(source.hash)
    return
  }
  const key = sourceKeyOf(source)
  if (goneSources.has(key)) return
  goneSources.add(key)
  notify([key])
}

/** 撤掉一格「取字节失败」的上锁（不通知：调用方紧接着会重画/重探）。 */
export function clearSourceMissing(source: AssetSource): void {
  if (source.kind === 'owned') {
    gone.delete(assetKeyOf(source.hash))
    return
  }
  goneSources.delete(sourceKeyOf(source))
}

/** 撤掉一个根下所有「取字节失败」的上锁（重新定位根之后）。 */
export function clearSourceMissingForRoot(rootId: string): void {
  const prefix = `x:${rootId}:`
  for (const key of goneSources) {
    if (key.startsWith(prefix)) goneSources.delete(key)
  }
}

/**
 * **这一块是图还是书**（名字政策用；不是“画什么身体”的判据）。
 *
 * 图片的空说明可以不占位（图就是脸）；书不行——书名必须有一行。两者共用
 * `core/asset` 骨架，只能按资产索引里的 MIME 分家。索引里没有这份字节时返回
 * `undefined`：保留图片那条旧政策（别把一张缺图的图误判成书）。
 */
export function assetNameKindOf(b: Block): AssetNameKind | undefined {
  if (blockTypeOf(b) !== ASSET_TYPE) return undefined
  const remote = remoteUrlOf(b)
  if (remote !== '') return remoteMediaOf(remote)?.media
  const source = assetSourceOf(b)
  if (!source) return undefined
  const mime = source.kind === 'external' ? source.ref.mime : assetMetaOf(source.hash)?.mime
  if (bookKindOf(mime) !== null) return 'book'
  const media = mediaKindOfMime(mime)
  if (media !== null) return media
  if (isImageMime(mime)) return 'image'
  return undefined
}

/** 媒体/文件块的块标图标：远程按站点、本地按 MIME；没有来源 ⇒ `undefined`。 */
export function assetFaceIconOf(b: Block): string | undefined {
  if (blockTypeOf(b) !== ASSET_TYPE) return undefined
  const remote = remoteUrlOf(b)
  if (remote !== '') {
    const media = remoteMediaOf(remote)?.media
    return media === undefined ? undefined : MEDIA_FACE_ICON[media]
  }
  const source = assetSourceOf(b)
  if (!source) return undefined
  const mime = source.kind === 'external' ? source.ref.mime : assetMetaOf(source.hash)?.mime
  return assetFaceIcon(mime)
}

/** 这一块来源的 MIME（外部看快照，库内看索引）；没有来源 ⇒ `undefined`。 */
export function sourceMimeOf(b: Block): string | undefined {
  const source = assetSourceOf(b)
  if (!source) return undefined
  return source.kind === 'external' ? source.ref.mime : assetMetaOf(source.hash)?.mime
}

/**
 * **同步声明一批资产在途**：引用已到、本轮的字节还没落。
 *
 * 生命周期由同步出口掌握：`syncAssetsNow` 在跑资产同步前登记整批引用，
 * 落盘的转 `ready`（`primeFetchedAssets`），仍缺的转 `missing`（`settlePendingAssets`）。
 * 登记与清除都通知订阅者：正在画的占位要从「缺」换成「在途」再换回真图。
 */
export function markAssetsPending(hashes: readonly string[]): void {
  let changed = false
  const hit: string[] = []
  for (const raw of hashes) {
    const hash = assetKeyOf(raw)
    if (rows.has(hash) || gone.has(hash) || pending.has(hash)) continue
    if (hash === '') continue
    pending.add(hash)
    hit.push(hash)
    changed = true
  }
  if (changed) notify(hit)
}

/**
 * **一轮资产同步结束**：在途的不再在途——落了盘的上一步已经进 `rows`，
 * 仍没有元信息的按缺失画。不在这里 `markAssetMissing`：那只归 `<img>` 报错，
 * 这里只是把「不知道」收敛成「事实」。
 */
export function settlePendingAssets(hashes: readonly string[]): void {
  const hit: string[] = []
  for (const raw of hashes) {
    const hash = assetKeyOf(raw)
    if (pending.delete(hash) && !rows.has(hash)) hit.push(hash)
  }
  if (hit.length > 0) notify(hit)
}

/**
 * **属性值那一侧的两态分派**：内态 hash 去查索引（web 的 Blob URL／桌面版的协议地址），
 * 外态 http(s) 链接本身就是要给 `<img src>` 的地址，不查索引。
 *
 * 为什么放在这一层而不在 UI：两种来源在渲染侧只有「能不能拿到一个地址」这一个差别，
 * 合并成一个 `AssetView` 之后，真图／缺失／不可用三态在正文与属性面就是同一套画法。
 * 外态的「腐烂」（外链取不到）由 `<img>` 的 error 现算，不落盘，与内态 missing 同归显示态。
 */
export function assetRefView(ref: string): AssetView {
  if (assetRefKindOf(ref) === 'external') return { state: 'ready', url: ref }
  return assetViewOf(ref)
}

/**
 * **一批资产地址就绪（或判定缺失）时回调**。返回取消订阅。
 *
 * 判据是「一批一次」：同步会一次落好几份字节，逐个 hash 通知会让每个订阅者
 * 各自把整片森林扫一遍（实测 2 万块 × 100 份 ≈ 112ms 主线程）——扫描的输入
 * 本来就是一组 hash，接口按组给。
 */
export function onAssetsChange(fn: (keys: readonly string[]) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/* ------------------------------------------------------------ 点一枚露面会发生什么 */

/** 字节数的人话形式（详情浮层与 lightbox 共用一份，免得两处各算一套） */
export function formatBytesOf(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** 点一枚资产引用的**默认动作**：它指向链接／图／文件，动作跟着指向走。 */
export type AssetClickAction =
  /** 没有图片语义的 http(s) 链接交给系统浏览器 */
  | { t: 'external'; url: string }
  /** 库内图片或图片入口的外链 */
  | { t: 'lightbox'; url: string; subtitle: string }
  /** 其余（内态非图／缺失／库打不开）：给详情，那里说清「这是什么、为什么看不了」 */
  | { t: 'details' }

/** 外链没有库内 MIME，只在图片入口预览；地址后缀不能证明它是图。 */
export function assetClickActionOf(ref: string, target: 'asset' | 'image' = 'asset'): AssetClickAction {
  const kind = assetRefKindOf(ref)
  if (kind === null) return { t: 'details' }
  if (kind === 'external') {
    return target === 'image'
      ? { t: 'lightbox', url: ref, subtitle: new URL(ref).host }
      : { t: 'external', url: ref }
  }
  const hash = assetKeyOf(ref)
  const view = assetViewOf(hash)
  if (assetViewUsable(view) && isImageMime(view.mime)) {
    const meta = assetMetaOf(hash)
    const dims = view.w && view.h ? `${view.w}×${view.h}` : ''
    const size = meta ? formatBytesOf(meta.size) : ''
    const subtitle = [dims, size, hash.slice(0, 8)].filter((x) => x !== '').join(' · ')
    return { t: 'lightbox', url: view.url, subtitle }
  }
  return { t: 'details' }
}
