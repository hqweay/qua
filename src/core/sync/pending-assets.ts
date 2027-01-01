/**
 * **资产重试列表的纯判据**（零依赖：只有字符串与 JSON）。
 *
 * 为什么单列一个叶子而不是放在 `asset-refs.ts`：后者为了收集引用会拖进块模型
 * （`model/model`、`props`、`walk`），而主进程要读/写这个列表——它不能 import 块语义。
 * 两进程共用同一份「解析/并集」判据，且都只碰字符串。
 */

/** 库设置里「上轮没到齐的资产」的键（重试名单；跟库走，不跟设备走） */
export const PENDING_ASSETS_SETTING = 'sync-missing-assets'

/** 无效设置不参与重试；Set 保留轮转次序。 */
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
 * 本轮没碰到 ≠ 全库已无引用，不能据此丢掉上轮缺口。
 */
export function mergeAssetRefs(referenced: readonly string[], pending: readonly string[]): string[] {
  return [...new Set([...pending, ...referenced])]
}

/** 只限制每轮附带的旧重试数。截断持久化列表会让未再编辑的块永远缺附件。 */
export const PENDING_ASSETS_LIMIT = 200

export function assetRetryBatch(
  queue: readonly string[],
  current: ReadonlySet<string>,
  names: ReadonlySet<string>,
): { retry: string[]; deferred: string[] } {
  const pending = queue.filter(hash => !current.has(hash))
  // 队首必试，防止 LIST 暂时漏名时被其它对象一直挤掉；其余名额优先留给已出现的对象。
  const retry = new Set(pending.slice(0, 1))
  for (const hash of pending) {
    if (retry.size === PENDING_ASSETS_LIMIT) break
    if (names.has(hash)) retry.add(hash)
  }
  for (const hash of pending) {
    if (retry.size === PENDING_ASSETS_LIMIT) break
    retry.add(hash)
  }
  // 名单只决定入选，不能越过上轮因错误中断、尚未读取的引用。
  return {
    retry: queue.filter(hash => current.has(hash) || retry.has(hash)),
    deferred: pending.filter(hash => !retry.has(hash)),
  }
}

/**
 * **这一轮结束后仍要重试的资产**：还不在桶里的 ＋ 在桶里却读不出的。
 *
 * 「读不出」也留下重试：它可能是瞬时的（刚写完还列不到、网络抖动），
 * 不重试就是把一次抖动当成永久缺失。
 *
 * 一个 hash 只会落进其中一边（判据是「名字在不在远端」），所以拼接即并集。
 */
export function pendingAssetsOf(gaps: { missing: readonly string[]; unreadable: readonly string[] }): string[] {
  return [...gaps.missing, ...gaps.unreadable]
}
