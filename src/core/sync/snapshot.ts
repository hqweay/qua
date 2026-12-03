/**
 * **快照与截断**（纯函数，零 I/O）。
 *
 * ## 一句话
 *
 * 快照 ＝ 一个**全量包**：`cells` 装库里每一格的当前值，`cur` 是那一刻的游标向量。
 * 它不是第二种格式——同一个 `Pack` 类型、同一套编解码、同一套合并。
 *
 * ## 为什么快照必须带「每格版本」
 *
 * 普通包里的格都带版本（合并要它）。快照是**冷启动的唯一来源**，所以它也必须带——
 * 否则新设备应用完快照后，本地格全都没有版本，下一次合并会把所有格判成
 * 「本地是极旧状态」（`ANCIENT`），于是每收到一个包就把整库覆盖一遍。
 *
 * ## 截断的判据
 *
 * > **包 P 可删 ⟺ 存在快照 S，使 `S.cur[P.dev] ≥ P.seq`，且 S 已过宽限期。**
 *
 * 两条都要：
 *   · `S.cur[P.dev] ≥ P.seq`：P 的全部格都已在 S 里（否则删了就丢数据）；
 *   · 过宽限期：防「刚上传还没被任何人读到就被另一个客户端删掉」。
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
import type { Block } from '../model/model.ts'
import { walkForest } from '../model/walk.ts'
import type { CellValue, CellVersion } from './cells.ts'
import { cellsOfBlock, mergeCtx, PACK_FORMAT, type BlockPlace, type Pack } from './pack.ts'
import type { PackCtx } from './merge.ts'

/** 快照的名字前缀（与包的日志前缀分开：快照是**某个设备某一刻**的全量视图） */
export function snapshotPrefix(dev: string): string {
  return `dev/${dev}/snap/`
}

/** 快照的存储名（零填充，字典序即序号序） */
export function snapshotName(dev: string, seq: number): string {
  return `${snapshotPrefix(dev)}${String(seq).padStart(12, '0')}`
}

/** 快照名 → `{dev, seq}`；不是快照名 ⇒ `null`（与 `parsePackName` 同形） */
export function parseSnapshotName(name: string): { dev: string; seq: number } | null {
  const m = /^dev\/([^/]+)\/snap\/(\d{12})$/.exec(name)
  if (!m) return null
  const seq = Number(m[2])
  if (!Number.isInteger(seq) || seq < 1) return null
  return { dev: m[1]!, seq }
}

/**
 * **从一片森林造一个快照包**。
 *
 * `versions` 给出每格的当前版本（来自簿记）；缺的格用 `fallback`。
 * 为什么不用 `tick()` 给所有格统一打新版本：那会让快照看起来比实际新，
 * 于是一台只有旧数据的设备上传快照后，会覆盖掉别人后来的改动。
 * 快照**描述的是现状**，版本必须忠实于「这一格上次是什么时候变的」。
 */
export function snapshotOf(args: {
  forest: readonly Block[]
  places: ReadonlyMap<string, BlockPlace>
  versions: (cellKey: string) => CellVersion | undefined
  fallback: CellVersion
  dev: string
  seq: number
  cur: PackCtx
  schema: number
  at: number
}): Pack {
  const cells: CellValue[] = []
  walkForest(
    args.forest,
    (b) => {
      const place = args.places.get(b.id)
      const raw = cellsOfBlock(b, args.fallback, undefined, undefined, place)
      for (const c of raw) {
        const known = args.versions(c.key)
        cells.push(known ? { ...c, v: known } : c)
      }
    },
    { includeDeleted: true },
  )
  return {
    f: PACK_FORMAT,
    dev: args.dev,
    seq: args.seq,
    cur: args.cur,
    cells,
    schema: args.schema,
    at: args.at,
  }
}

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

/** 一个包的坐标 */
export interface PackCoord {
  dev: string
  seq: number
  at: number
}

/**
 * **哪些包可以被这个快照覆盖**。
 *
 * 判据（两条都要）：`cur[dev] ≥ seq` **且** 已过宽限期。
 *
 * 为什么宽限期按**包自己的 `at`** 而不是「现在减多久」：被删的是包，
 * 而「这个包有没有被充分读到」由它存在了多久决定。用快照的 `at` 会让
 * 「刚写完快照就立刻删掉刚上传的包」成为合法操作——那正是要防的。
 */
export function coveredBy(
  packs: readonly PackCoord[],
  snapshot: SnapshotCoverage,
  opts: { now: number; graceMs: number },
): PackCoord[] {
  if (opts.now - snapshot.at < opts.graceMs) return [] // 快照自己还在宽限期内：先别删任何东西
  return packs.filter((p) => {
    const covered = (snapshot.cur[p.dev] ?? 0) >= p.seq
    const old = opts.now - p.at >= opts.graceMs
    return covered && old
  })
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
 * **快照是否值得上传**：库里格数 × 平均格大小 与「它要替代的日志体积」比。
 *
 * 判据是**体积**不是数量：快照的意义是「让新设备不用重放全部日志」，
 * 若日志本来就很小（刚建的库），传一份快照只是多占一份空间。
 */
export function shouldSnapshot(args: {
  /** 日志区当前的字节数（各包大小之和） */
  logBytes: number
  /** 这份快照序列化后的字节数 */
  snapshotBytes: number
  /** 上一次快照之后新增的包数 */
  packsSinceSnapshot: number
}): boolean {
  // log 比快照还小 ⇒ 快照不省任何东西（新设备拉日志更便宜）
  if (args.logBytes <= args.snapshotBytes) return false
  // 包太少 ⇒ 快照的固定开销（一次全量传输）摊不薄
  return args.packsSinceSnapshot >= 16
}
