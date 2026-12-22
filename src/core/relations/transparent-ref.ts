/**
 * **传递型引用**（transparent reference）：正文只有一枚引用、没有可见文字的块——
 * 它不是一个内容行，而是「指到那个块的一跳」。显示声明、自动化祖先链、汇总域都
 * 认这一跳；判据与走法只在这里一份，各消费者只提供**每跳策略**与**方向**。
 *
 * 三个词分工：
 *   · **判据** `passThroughRefTarget`：这一块是不是一跳、跳向谁；
 *   · **走一步** `nextTransparentRef`：判据 ＋ 目标解析 ＋ 环守卫 ＋ 每跳策略；
 *   · **走一条链** `transparentRefChain`：从某块一直走（含每跳目标、不含起点）。
 *
 * 方向归消费者：显示声明与自动化从祖先往上走；汇总域从子块往下走（把透传块换成
 * 一跳目标的子块）。本模块只管「这一跳」的判定与安全走法，不管消费者拿这条链
 * 去做什么——那个差异进签名（`follow`），不进实现。
 *
 * 判据从严：**投影无可见文字** ＋ 恰一枚 `ref` run（空白 run 不算字——真机踩过
 * 「引用后跟一个空格」被判掉）；正文里有非空白字 ⇒ 引用只是提及（「今天看了
 * LifeLog 的设计」不该让子块长出时间戳）；悬空引用（`to` 缺）⇒ 不透传——
 * 身份没了就没有透传的方向。
 */
import type { Block } from '../model/model.ts'
import { hasRefFlavor } from '../model/ref-flavor.ts'
import { plainText, type RefRun } from '../model/runs.ts'

/** 目标解析：按 id 取块。调用方各有一条便宜的读面（kb／索引表／测试的 Map） */
export interface RefLookup {
  get(id: string): Block | undefined
}

/** 透传判据：正文无可见文字且恰好一枚引用 ⇒ 目标 id；否则 `null` */
export function passThroughRefTarget(block: Block): string | null {
  return passThroughRefRun(block)?.to ?? null
}

export function passThroughRefRun(block: Block): RefRun | null {
  if (plainText(block.content).trim() !== '') return null
  let ref: RefRun | null = null
  for (const r of block.content) {
    if (r.t === 'text') continue
    if (r.t !== 'ref' || ref) return null
    ref = r
  }
  return ref
}

/**
 * **普通块引用**：传播型引用里再排除行内标签/实例提及（`#`／`tag`／`obj`）
 * 与日期引用，并要求有目标 id。镜像与反链首行默认折叠共用这一份判据。
 */
export function ordinaryBlockRef(block: Block): RefRun | null {
  const ref = passThroughRefRun(block)
  if (!ref || hasRefFlavor(ref) || ref.date !== undefined) return null
  if (typeof ref.to !== 'string' || ref.to === '') return null
  return ref
}

export interface TransparentRefStep {
  /** 已经走过的块（含起点）：目标在其中 ⇒ 成环，停 */
  seen?: ReadonlySet<string>
  /**
   * 这一跳透不透——**消费者自己的策略**：显示声明的是 `_refDisplayFollow` 两级判据、
   * 自动化是触发器开关、汇总域恒真。缺省恒真。
   */
  follow?: (ref: Block, target: Block) => boolean
}

/** 走一跳的结果：拿到了目标／不是透传／目标不在／成环／策略拒绝 */
export type TransparentRefHop =
  | { kind: 'target'; target: Block }
  | { kind: 'none' }
  | { kind: 'dangling' }
  | { kind: 'cycle' }
  | { kind: 'blocked' }

/**
 * 走一跳的**唯一判据**：判据 ＋ 目标解析 ＋ 环守卫 ＋ 每跳策略。
 *
 * 把「为什么没走成」也交出去（而不是只给 `Block | null`）：域展开要区分
 * 「悬空 ⇒ 当普通子块」与「成环 ⇒ 报 cycle」；两条路各猜一次就会有两种答案。
 */
export function transparentRefHop(
  block: Block,
  lookup: RefLookup,
  opts: TransparentRefStep = {},
): TransparentRefHop {
  const targetId = passThroughRefTarget(block)
  if (!targetId) return { kind: 'none' }
  const target = lookup.get(targetId)
  if (!target) return { kind: 'dangling' }
  if (opts.seen?.has(target.id)) return { kind: 'cycle' }
  if (opts.follow && !opts.follow(block, target)) return { kind: 'blocked' }
  return { kind: 'target', target }
}

/** 沿透传走一步：只有拿到目标才算走成（其余原因见 `transparentRefHop`） */
export function nextTransparentRef(
  block: Block,
  lookup: RefLookup,
  opts: TransparentRefStep = {},
): Block | null {
  const hop = transparentRefHop(block, lookup, opts)
  return hop.kind === 'target' ? hop.target : null
}

/**
 * 从 `start` 沿透传链走到头：按跳序返回**每跳的目标**（不含 `start`）。
 *
 * 环与断链处停；`seen` 由这里维护（调用方给的 seen 只读并入）。一条链上每块
 * 至多一枚引用 ⇒ 链是线性的，不需要树形去重。
 */
export function transparentRefChain(
  start: Block,
  lookup: RefLookup,
  opts: TransparentRefStep = {},
): readonly Block[] {
  const seen = new Set(opts.seen ?? [])
  seen.add(start.id)
  const chain: Block[] = []
  let cur: Block = start
  for (;;) {
    const next = nextTransparentRef(cur, lookup, {
      seen,
      ...(opts.follow ? { follow: opts.follow } : {}),
    })
    if (!next) break
    chain.push(next)
    seen.add(next.id)
    cur = next
  }
  return chain
}

/** 沿透传链能不能到达 `id`（含起点自己）：反向失效范围的「语法可达」判据 */
export function transparentRefReaches(
  start: Block,
  id: string,
  lookup: RefLookup,
  opts: TransparentRefStep = {},
): boolean {
  if (start.id === id) return true
  return transparentRefChain(start, lookup, opts).some((b) => b.id === id)
}
