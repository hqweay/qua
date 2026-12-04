/**
 * **格的合并代数**：半格 join ＋ 因果遮蔽（纯函数，零 I/O）。
 *
 * ## 一句话
 *
 * ```
 * normalize(S) = S − { v ∈ S | ∃w ∈ S. shadowed(v, w) }
 * winner(key)  = max(normalize(S[key]), by (hlc, dev))
 * ```
 *
 * 两个函数就完了。`normalize` 幂等、交换、结合 ⇒ 任意到达顺序、任意重复应用，结果相同。
 * 这就是「收敛」的定义，不是额外要求。
 *
 * ## 为什么需要因果，不能只比 HLC
 *
 * 只有 HLC 会把**顺序编辑误报成冲突**：A 写 v，B 看到 v 后改成 w。若 w 的墙钟更高，
 * 就判 w 赢——这没错，但「v 与 w 并存」这个判断是错的：B 是在知道 v 的前提下改的，
 * v 不该作为冲突出现。反过来，若 B 的时钟慢了（离线久了），w 会输给 v——**真丢数据**。
 *
 * 判据是「w 的作者是否已经看到过 v」：
 *
 * ```
 * saw(v, w)      := ctx(w).dev[v.dev] >= v.seq
 * shadowed(v, w) := saw(v, w)
 * ```
 *
 * ## 为什么因果是「包级」而不是「格级」
 *
 * 每格存一个因果向量 ⇒ 成本 O(格数 × 设备数)，1M 块会爆。
 * 不存 ⇒ 误报冲突。
 * 中间点是：**一个包带一个游标向量**，包里所有格共享它。
 *
 * 它精确的前提是一条纪律：**收到远端包 ⇒ 先 flush 本地包**。
 * 于是同一个包里的格确实共享同一个「我开始写的时候已经看到哪」——不是近似。
 *
 * ## 三个集合代数（`cells.ts` 负责形状，本文件负责胜负）
 *
 * | 格 | 代数 | 并发语义 |
 * |---|---|---|
 * | 标量（content／place／p:*） | LWW | 一个赢家，输家进冲突 |
 * | 集合元素（tag／list／alias） | LWW-Element-Set | 每个元素独立判；各加各的元素两存 |
 * | `purge` | grow-only 集合 | 只增，任何写入不能翻案 |
 *
 * 零 DOM、零持久化、零 store：能直接单测。
 */
import { compareHlc, type CellValue, type ElemValue, type Hlc } from './cells.ts'

/** 一个包的游标向量：`{deviceId: seq}` ＝ 生产它时已应用到的各设备水位 */
export type PackCtx = Readonly<Record<string, number>>

/** 版本坐标：哪个设备、第几个包（`seq` 与 `hlc.dev` 一起定位 carrier） */
export function carrierOf(c: CellValue): { dev: string; seq: number } {
  return { dev: c.v.hlc.dev, seq: c.v.seq }
}

/** `w` 的作者是否已经看到过 `v`（`ctx` 是 w 所在包的游标向量） */
export function saw(v: CellValue, ctx: PackCtx): boolean {
  const c = carrierOf(v)
  return (ctx[c.dev] ?? 0) >= c.seq
}

/**
 * **一个格的两份值：谁是被覆盖的旧值、谁是并存的冲突。**
 *
 * 返回 `superseded` ＝ 「这一份可以丢」（另一份的作者是在看到它的前提下写的）。
 * 两边互不遮蔽 ⇒ 都返回 `false` ＝ 真并发。
 *
 * `ctxOf` 给出「某个 carrier 所在包的游标向量」——生产实现里它是 `sync_pack_ctx` 表的一行；
 * 测试里是一个 Map。**找不到 ctx 时按「没看到」处理**（保守：宁可报冲突也不静默丢）。
 */
export function relation(
  a: CellValue,
  b: CellValue,
  ctxOf: (dev: string, seq: number) => PackCtx | undefined,
): { aSuperseded: boolean; bSuperseded: boolean } {
  const cb = carrierOf(b)
  const ca = carrierOf(a)
  const ctxB = ctxOf(cb.dev, cb.seq)
  const ctxA = ctxOf(ca.dev, ca.seq)
  return {
    aSuperseded: ctxB !== undefined && saw(a, ctxB),
    bSuperseded: ctxA !== undefined && saw(b, ctxA),
  }
}

/** 一个格的合并结果 */
export interface CellResolution {
  /** 该格最终生效的值；`undefined` ＝ 这一格不存在 */
  winner: CellValue | undefined
  /** 并存的冲突（含 `winner` 在内，长度 ≥ 2 才有冲突）；无冲突时为空 */
  conflicts: CellValue[]
}

/**
 * **一格的全部候选值 → 胜负**。
 *
 * 步骤：
 * 1. 用因果遮蔽删掉「已被看到过」的旧值；
 * 2. 剩下的按 `(hlc, dev)` 取最大者为赢家；
 * 3. 剩下不止一个 ⇒ 它们互相都没看到对方 ⇒ **真冲突**，全部进 `conflicts`。
 *
 * ⚠️ 第 3 步是「不静默丢数据」的落点：输家不是丢掉，而是**留在冲突集合里**，
 *    由同步层写成 `#conflict:*` 格（于是所有设备都看得见，不只是输的那台）。
 */
export function resolveCell(
  candidates: readonly CellValue[],
  ctxOf: (dev: string, seq: number) => PackCtx | undefined,
): CellResolution {
  if (candidates.length === 0) return { winner: undefined, conflicts: [] }
  /**
   * **同一个版本 ⇒ 同一条格，不是并发**（先于一切判据）。
   *
   * 两个候选的 `(hlc, seq)` 完全相同，说明它们来自同一次写、只是被两台设备各自
   * 物化了一遍。冷启动时本地那份由 `cellsOfBlock` 从块重算、入站那份来自快照分片，
   * 两边值的键序可能不同，但**语义相同**。不先短路的话，`relation` 找不到 carrier
   * （`dev` 为空）⇒ 判「互不遮蔽」⇒ 每格造一条假冲突：实测 100 万块的冷启动里
   * 80 万条，纯属浪费（`fnv1a64` 占 27% 的 CPU）。
   *
   * 版本相同时取**第一个**候选：它们代表同一个状态。若值真的分叉（版本相同但内容
   * 不同），那也只可能是伪造或 bug，取哪个都改变不了用户看到的东西。
   */
  const sameVersion = candidates.every(
    (c) => c.v.seq === candidates[0]!.v.seq && compareHlc(c.v.hlc, candidates[0]!.v.hlc) === 0,
  )
  if (sameVersion) return { winner: candidates[0], conflicts: [] }
  // ① 因果遮蔽
  const live = candidates.filter((v) => {
    for (const w of candidates) {
      if (w === v) continue
      const r = relation(v, w, ctxOf)
      if (r.aSuperseded) return false
    }
    return true
  })
  // ② 取最大（`live` 非空：完全序里总有最大值）
  let winner = live[0]!
  for (const v of live) if (compareHlc(v.v.hlc, winner.v.hlc) > 0) winner = v
  // ③ 还剩多个 ⇒ 真并发
  return { winner, conflicts: live.length > 1 ? live : [] }
}

/** 一次合并的产出 */
export interface MergeResult {
  /** 每个格最终生效的值（键序稳定，便于比对指纹） */
  winners: Map<string, CellValue>
  /** 真冲突：`格地址 → 并存的候选值（含赢家）`；只有长度 ≥ 2 才在这里 */
  conflicts: Map<string, CellValue[]>
}

/**
 * **把一批远端格并入本地格集合**。
 *
 * 输入是「每个格的全部候选」（本地一份 ＋ 远端一份），输出是「每格一个赢家 ＋ 冲突表」。
 * 因为 `resolveCell` 只依赖候选集合，本函数与「远端批次的到达顺序」无关——
 * 这就是可判定的收敛性。
 */
export function mergeCells(
  local: readonly CellValue[],
  incoming: readonly CellValue[],
  ctxOf: (dev: string, seq: number) => PackCtx | undefined,
): MergeResult {
  const byKey = new Map<string, CellValue[]>()
  for (const c of [...local, ...incoming]) {
    const list = byKey.get(c.key)
    if (list) list.push(c)
    else byKey.set(c.key, [c])
  }
  const winners = new Map<string, CellValue>()
  const conflicts = new Map<string, CellValue[]>()
  for (const key of [...byKey.keys()].sort()) {
    const r = resolveCell(byKey.get(key)!, ctxOf)
    if (r.winner) winners.set(key, r.winner)
    if (r.conflicts.length > 1) conflicts.set(key, r.conflicts)
  }
  return { winners, conflicts }
}

/* ------------------------------------------------------------ purge 单调 */

/**
 * **purge 是只增集合**，不是 LWW 寄存器。
 *
 * 理由：LWW 意味着「更新的一次写能翻案」，而「这块被彻底清除」必须不可翻案——
 * 否则一台离线设备回来重发旧写入，就能让一个已清除的 id 复活，而另一台设备
 * 已经把它当墓碑处理了 ⇒ 永久分叉。
 *
 * 这是全系统唯一**不能**交给 LWW 的语义。
 */
export function mergePurged(local: ReadonlySet<string>, incoming: Iterable<string>): Set<string> {
  const out = new Set(local)
  for (const id of incoming) out.add(id)
  return out
}

/** `exist` 的判定：purge 优先于 LWW（两级的来源就在这里） */
export function existenceOf(
  id: string,
  purged: ReadonlySet<string>,
  lww: 'present' | 'deleted' | undefined,
): 'present' | 'deleted' | 'purged' {
  if (purged.has(id)) return 'purged'
  return lww ?? 'present'
}

/* ------------------------------------------------------------ 元素格的胜负 */

/**
 * **元素格按元素独立判胜负**（LWW-Element-Set）。
 *
 * 为什么不能把整个数组当一个格：两台设备各加一个标签，整组 LWW 会丢一个。
 * 拆成元素格后，「加 X」与「加 Y」是两个不同的格，各自判，两个都在。
 * 「加 X」与「删 X」才是同一个格的真并发。
 */
export function resolveElems(
  candidates: readonly CellValue[],
  ctxOf: (dev: string, seq: number) => PackCtx | undefined,
): Map<string, CellResolution> {
  const byElem = new Map<string, CellValue[]>()
  for (const c of candidates) {
    const list = byElem.get(c.key)
    if (list) list.push(c)
    else byElem.set(c.key, [c])
  }
  const out = new Map<string, CellResolution>()
  for (const [key, list] of byElem) out.set(key, resolveCell(list, ctxOf))
  return out
}

/** 元素格「在不在」：赢家的 `present` 位 */
export function elemPresent(r: CellResolution): boolean {
  return r.winner !== undefined && (r.winner.value as ElemValue).present === true
}

/** 供断言用：一格的 HLC（没有赢家 ⇒ `null`） */
export function hlcOf(c: CellValue | undefined): Hlc | null {
  return c ? c.v.hlc : null
}
