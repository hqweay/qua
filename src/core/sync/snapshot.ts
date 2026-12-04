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
import { mergeCtx } from './pack.ts'
import type { PackCtx } from './merge.ts'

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
