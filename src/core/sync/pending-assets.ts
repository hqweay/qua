/**
 * **资产重试列表的纯判据**（零依赖：只有字符串与 JSON）。
 *
 * 为什么单列一个叶子而不是放在 `asset-refs.ts`：后者为了收集引用会拖进块模型
 * （`model/model`、`props`、`walk`），而主进程要读/写这个列表——它不能 import 块语义。
 * 两进程共用同一份「解析/并集」判据，且都只碰字符串。
 */

/** 库设置里「上轮没到齐的资产」的键（重试名单；跟库走，不跟设备走） */
export const PENDING_ASSETS_SETTING = 'sync-missing-assets'

/**
 * **解析库设置里的 pending 列表**：坏值/旧形状一律当空——重试列表丢了只会少一次
 * 重试，不会丢内容；反过来把野值当 hash 去拉会把协议层弄脏。
 */
export function parsePendingAssets(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string' || raw === '') return []
  try {
    const v = JSON.parse(raw) as unknown
    if (!Array.isArray(v)) return []
    return [...new Set(v.filter((x): x is string => typeof x === 'string' && x !== ''))]
  } catch {
    return []
  }
}

/**
 * **本轮要下载的资产引用** ＝ 本轮碰到的 ∪ 上轮没到齐的。
 *
 * 为什么要并上 pending：`referenced` 只收「本轮同步碰到的块」，一块不再改动就不会
 * 再被碰到；一次下载失败（网络/远端缺块）若只靠下一轮的 `referenced`，就永远不重试。
 * 并集让「失败」变成「下一轮再试」，直到成功或用户删掉引用。
 */
export function mergeAssetRefs(referenced: readonly string[], pending: readonly string[]): string[] {
  return [...new Set([...referenced, ...pending])].sort()
}

/** pending 列表的持久化上限（防御性：只增不减的失败引用不该无限长） */
export const PENDING_ASSETS_LIMIT = 200

/**
 * **这一轮结束后仍要重试的资产**：还不在桶里的 ＋ 在桶里却读不出的。
 *
 * 「读不出」也留下重试：它可能是瞬时的（刚写完还列不到、网络抖动），
 * 不重试就是把一次抖动当成永久缺失。
 *
 * 一个 hash 只会落进其中一边（判据是「名字在不在远端」），所以拼接即并集。
 */
export function pendingAssetsOf(gaps: { missing: readonly string[]; unreadable: readonly string[] }): string[] {
  return [...gaps.missing, ...gaps.unreadable].slice(0, PENDING_ASSETS_LIMIT)
}
