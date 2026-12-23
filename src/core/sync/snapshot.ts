/**
 * **截断的判据**（纯函数，零 I/O）。
 *
 * 快照的**工件与构造**在 `snapshot-v2.ts`（manifest ＋ 内容寻址页）：一份快照不是
 * 一个「全量包」，而是一组页加一份提交记录。本文件只剩截断需要的两件事——
 * 「快照过没过宽限期」与「多份快照的覆盖怎么并」。
 *
 * ## 截断的判据
 *
 * > **包 P 可删 ⟺ 存在快照 S，使 `S.cur[P.dev] ≥ P.seq`，且 S 已过宽限期。**
 *
 * 两条都要：
 *   · `S.cur[P.dev] ≥ P.seq`：P 的全部格都已在 S 里（否则删了就丢数据）；
 *   · 过宽限期：防「刚上传还没被任何人读到就被另一个客户端删掉」。
 *
 * **宽限期按快照的 `at`，不按每个包的 `at`**：快照的 `cur` 是「我确实见过这些包」的
 * 证据——能覆盖 P 的快照，其作者必须先把 P 拉下来 ⇒ **S 在因果上晚于 P**。
 * 用 `now - S.at` 当「P 至少存在了多久」是**可靠的**；反过来，包的 `at` 由各设备
 * 的墙钟写，时钟偏快的设备可以把刚上传的包写成未来，读数只会**说谎**。
 * 代价：不读包体就知道覆盖（截断不再逐包 GET/解密，1M 库从几千次 GET 变成纯列举）。
 *
 * **不需要设备注册表、不需要 ack 水位**：一台离线设备回来发现自己的包没了，
 * 从快照重基线即可（只换读起点，不换写序号）。
 *
 * ## 为什么不需要「两阶段 fossil」
 *
 * 对象不可变且名字即地址 ⇒ **重删一次是幂等的**。所以 GC 不需要「先记候选、
 * 下轮再确认」那套状态机；它只需要一个宽限期参数。
 *
 * 零 DOM、零持久化、零 store：能直接单测。
 */
import { compareHlc, type CellValue } from './cells.ts'
import { mergeCtx } from './pack.ts'
import { saw, type PackCtx } from './merge.ts'

/** 一个快照对「哪些包可以删」的覆盖范围 */
export interface SnapshotCoverage {
  /** 快照所在设备 */
  dev: string
  /** 快照序号（它在 `dev` 的序列里的位置） */
  seq: number
  /** 快照那一刻的游标向量 */
  cur: PackCtx
  /** 快照的生产时刻（宽限期用） */
  at: number
}

/**
 * **快照是否已过宽限期**。
 *
 * 只按快照自己的 `at`：能被这份快照覆盖的包，快照作者一定先拉过它们 ⇒
 * 快照的年龄是「这些包至少存在了多久」的下界（见文件头）。
 */
export function snapshotAged(snapshot: SnapshotCoverage, opts: { now: number; graceMs: number }): boolean {
  return opts.now - snapshot.at >= opts.graceMs
}

/**
 * **合并多个快照的覆盖范围**：每设备取最大。
 *
 * 为什么不能只信「最新那个快照」：快照由各设备各自上传，最新那个可能只覆盖了
 * 一部分设备的水位（它自己离线久了）。取并集才是「我确实见过这些包」的完整证据。
 */
export function mergeCoverage(snapshots: readonly SnapshotCoverage[]): PackCtx {
  let out: PackCtx = {}
  for (const s of snapshots) out = mergeCtx(out, s.cur)
  return out
}

/**
 * **快照里的格对上本地已有的同一格**：先按「谁见过谁」去掉一边（就地改两个数组）。
 *
 * 快照只有一个总的 `cur`，它的格各自来自哪一包、那一包当时看到了什么，都不在快照里。
 * 照普通的包去判会得到「互不知情」，每一格都多出一条假冲突。能推出来的是：
 *   · 本地这一版 ≤ `cur` ⇒ 拍快照的人已经看过它、做过取舍 ⇒ 听快照的；
 *   · 快照这一版 ≤ `seen`（我见过那一包）⇒ 本地已经是取舍后的结果 ⇒ 听本地的
 *     （除非快照的更新：那是以前漏掉的，正好补上）；
 *   · 都不是 ⇒ 真的各写各的，留给正常的合并去报冲突。
 */
export function settleWithSnapshot(local: CellValue[], incoming: CellValue[], cur: PackCtx, seen: PackCtx): void {
  const mine = new Map(local.map((x) => [x.key, x]))
  const dropLocal = new Set<CellValue>()
  const keep = incoming.filter((theirs) => {
    const own = mine.get(theirs.key)
    if (own === undefined || own.v.hlc.dev === '') return true
    if (saw(own, cur)) {
      dropLocal.add(own)
      return true
    }
    if (!saw(theirs, seen)) return true
    if (compareHlc(theirs.v.hlc, own.v.hlc) <= 0) return false
    dropLocal.add(own)
    return true
  })
  incoming.splice(0, incoming.length, ...keep)
  if (dropLocal.size > 0) local.splice(0, local.length, ...local.filter((x) => !dropLocal.has(x)))
}

/* ------------------------------------------------------------ 分片 GC */

/** 桶里的一个分片对象：名字（`segments/` 之后那一段）与写入时刻 */
export interface StoredSegment {
  name: string
  /** 对象写入时刻（墙钟毫秒；来自 `ListObjectsV2` 的 `LastModified`） */
  at: number
}

/**
 * **哪些分片可以删**（纯函数）。
 *
 * > 分片 S 可删 ⟺ **没有任何 manifest 引用它**，且 **它已存在超过宽限期**。
 *
 * 两条都要，缺一不可：
 *
 * ① **不被引用**是「没有快照会需要它」。内容寻址的分片只被 manifest 的
 *    `roots[].p[].n` 引用；一份 manifest 落了就是一份可恢复的基线。没有被任何
 *    manifest 引用的分片，要么是被更新的快照取代的旧版本，要么是写到一半就失败的残留。
 *
 * ② **过宽限期**防的是**另一台设备正在写**：设备 B 写快照时先 PUT 分片、最后才 PUT
 *    manifest（顺序是判据的一部分——manifest 是提交记录）。在 B 的 manifest 落盘之前，
 *    A 看不到任何引用它；若 A 当场就删，B 的快照就会指向已消失的分片，**恢复时整份坏掉**。
 *    用「分片至少存在了多久」当闸门：`now - at >= graceMs`。
 *
 * ⚠️ **年龄只能来自对象时间，不能来自 manifest**：被引用的分片可能比 manifest 还老
 *    （增量快照复用干净 root 的旧分片），所以「manifest 的时间」不是分片年龄的上界，
 *    也不是下界——它根本不描述这个对象。只有存储层给的 `LastModified` 是真的。
 *
 * ⚠️ **保守方向是「少删」**：任何一处判不准（时间缺失、manifest 读不出来），都当成
 *    「还活着」。多留一版孤儿只是占空间，删错一份会让某台设备恢复失败。
 */
export function unreachableSegments(
  stored: readonly StoredSegment[],
  referenced: ReadonlySet<string>,
  opts: { now: number; graceMs: number },
): string[] {
  const doomed: string[] = []
  for (const s of stored) {
    if (referenced.has(s.name)) continue
    // 时间不可信（NaN／未来时钟）⇒ 不删：宽限期算不出来就不能证明它够老
    if (!Number.isFinite(s.at)) continue
    if (opts.now - s.at < opts.graceMs) continue
    doomed.push(s.name)
  }
  return doomed
}

/* ------------------------------------------------------------ 自动快照保留 */

/** 一份快照在保留判据里需要的字段 */
export interface SnapshotAge {
  /** 对象名（`deleteSnapshot` 的入参） */
  name: string
  /** 快照时刻（墙钟） */
  at: number
  /** 用户起的名字；非空 ⇒ 手动快照，永久保留 */
  label: string | null
}

/**
 * **哪些自动快照可以删**（纯函数）。
 *
 * 判据：**每台设备留最近 `keepPerDevice` 份自动快照**，手动命名的永久保留。
 *
 * ## 为什么按「份数」而不是「天数」
 *
 * 一份 manifest 的成本是 **O(root 数)**，不是常数：实测 20k root ≈ 1.5MB、
 * 100k root ≈ 7.5MB。按天保留（「180 天 × 每天 2 份」= 360 份）会让 manifest 总量
 * 随 root 数线性爆炸——100k root 时 **2.7GB**，比它要保护的快照分片还大，而且每次
 * GC 都要把这些 manifest 全部 GET + 解密一遍。按份数保留，总量是
 * `设备数 × 份数 × 单份大小`，与使用时长脱钩。
 *
 * ## 为什么每设备各留
 *
 * 快照按设备分目录（`snapshots/<dev>/<seq>/manifest`）。冷启动与增量快照的复用基
 * 都只读**本设备最新那份**；截断的覆盖证据需要**每设备**的水位。留一份旧的做恢复点，
 * 留最新一份做基线。
 *
 * ## 为什么不能全删到只剩一份
 *
 * 截断只认**过宽限期**的快照。只留最新一份时，它一旦被新快照取代就总是「太新」，
 * 截断永远等不到证据，日志会无界增长。留两份：较旧那份迟早过宽限期。
 *
 * ## 宽限期
 *
 * 删除仍要求 `now - at >= graceMs`：另一台设备可能正在读这份 manifest 做冷启动。
 */
export function expiredSnapshots(
  snapshots: readonly SnapshotAge[],
  opts: { now: number; keepPerDevice: number; graceMs: number },
): string[] {
  // 手动命名／pin：永久（名字是用户的意图，不能替他丢）
  const automatic = snapshots.filter((s) => s.label === null || s.label === '')
  const keep = Math.max(1, opts.keepPerDevice)

  // 每设备保留最近 `keep` 份；设备从名字里取（`snapshots/<dev>/<seq>/manifest`）
  const byDev = new Map<string, SnapshotAge[]>()
  for (const s of automatic) {
    if (!Number.isFinite(s.at)) continue // 时间不可信 ⇒ 不删（保守）
    const dev = s.name.split('/')[1] ?? ''
    const bucket = byDev.get(dev)
    if (bucket) bucket.push(s)
    else byDev.set(dev, [s])
  }

  const doomed: string[] = []
  for (const bucket of byDev.values()) {
    bucket.sort((a, b) => b.at - a.at) // 新 → 旧
    for (let i = keep; i < bucket.length; i++) {
      const s = bucket[i]!
      if (opts.now - s.at < opts.graceMs) continue // 对端可能正在读它
      doomed.push(s.name)
    }
  }
  return doomed
}
