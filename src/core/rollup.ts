/**
 * **汇总**：一个块的属性值从「一批块」折叠出来。
 *
 * 三层分开，别混：
 *   · **域**（对哪批块）—— `children`（直接子块）／`descendants`（全部后代）；
 *   · **谓词**（哪些算数）—— 复用 `QueryNode`，主语是**候选块**（被数的那个子块），
 *     不是持有属性的宿主块；
 *   · **度量**（数什么）—— `count`／`sum`／`avg`／`min`／`max`／`ratio`（两个同域统计的商）。
 *
 * 值不落盘：`readField` 遇到 `_rollup` 定义时调用这里的求值器。`ratio` 的
 * provenance（分子／分母）随结果一起返回，渲染层拿它画 `2/8`，不把两个数存进值里。
 *
 * **条件属于度量，不属于规格**：一个统计 ＝ 一个 part（数什么 ＋ 哪些算数）；
 * 比率 ＝ 两个 part 的商。共享过滤不需要单独一格——分母就是它：分子在分母集合内
 * 求值，分母条件自动也是分子的作用域。
 *
 * 为什么 `ratio` 是对称的两个 part、且分子在分母集合内求值：分子与分母是同一种
 * 「数什么」（`RollupPart`），各带条件；求值时**分子只在通过分母条件的块里数**，
 * `n ≤ d` 由构造保证，呈现层不需要夹逼——「9/8」在形状上不可能出现。
 * 分母不是「分子的一种配置」：`sum/sum`（工时进度）与 `count/count` 用同一个形状。
 */
import { isPropDefBlock, type Block } from './model/model.ts'
import type { QueryNode } from './query/query.ts'
import { readField, ROLLUP_PROP, type FieldTable } from './props/props.ts'
import { transparentRefHop, type RefLookup } from './relations/transparent-ref.ts'

/**
 * 域：直接子块／全部后代。
 *
 * `throughRefs` 是**正交的一档**：沿传递型引用把透传块换成一跳目标。透传块本身是门、
 * 不是内容——它不进候选，目标块的子块占它的位置（多跳沿链、环与已展开的目标安全跳过）。
 * 悬空引用不透传（门没有方向 ⇒ 按普通子块算）。
 */
export type RollupDomain = { throughRefs?: true } & (
  | { kind: 'children' }
  | { kind: 'descendants'; depth?: number }
)

/**
 * 一个统计的 **part**：数什么（度量）＋ 哪些算数（条件）。
 *
 * `count` 不需要源属性；其余四个对某个 `number` 属性折叠。条件复用查询条件语言
 * （`QueryNode`，主语是**候选块**），所以「完成」不需要一种专门的布尔词——它是
 * 「状态＝完成」这样的普通条件；复选框属性只是可用的条件之一，不是特例。
 */
export type RollupPart =
  | { kind: 'count'; where?: QueryNode }
  | { kind: 'sum' | 'avg' | 'min' | 'max'; prop: string; where?: QueryNode }

/**
 * 度量。`ratio` 是两个同域 part 的商；其余度量本身就是一个 part。
 */
export type RollupMeasure =
  | RollupPart
  | { kind: 'ratio'; numerator: RollupPart; denominator: RollupPart }

export interface RollupSpec {
  domain: RollupDomain
  measure: RollupMeasure
}

/** `ratio` 的 provenance：分子／分母。`total` 为 0 时值不可用（呈现「—」） */
export interface RollupDetail {
  done: number
  total: number
}

export interface RollupResult {
  /** `ratio` 是 0..1；`count`／`sum`／`avg`／`min`／`max` 是数；空域／失败是 `undefined` */
  value: number | undefined
  detail?: RollupDetail
  /** 失败原因：域太大／成环／度量不支持（例如对另一个汇总求和） */
  error?: 'too-large' | 'cycle' | 'unsupported'
}

/** 注入给 `FieldTable` 的求值器：原始 `_rollup` 值 → 结果（验形在 `parseRollup`） */
export type RollupEvaluator = (host: Block, raw: unknown) => RollupResult

export interface RollupContext {
  /** 查询引擎的判定函数（`createMatcher(...).matches`）；主语由调用方保证是候选块 */
  matches: (node: QueryNode, block: Block) => boolean
  /** 一个块的直接子块（可见树口径：调用方负责排除属性定义的子树） */
  childrenOf: (blockId: string) => readonly Block[]
  /** 按 id 取块：`throughRefs` 沿传递型引用走一跳要目标块本身 */
  blockOf: (id: string) => Block | undefined
  /** 读 `sum`／`avg` 的源属性；`rollups` 里的定义不参与（v1 不做汇总的汇总） */
  fields: FieldTable
  /** 域节点上限；超限返回 `too-large`，不静默算一半 */
  maxNodes?: number
}

const DEFAULT_MAX_NODES = 5000

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function readDomain(v: unknown): RollupDomain | undefined {
  if (!isRecord(v)) return undefined
  if (v.throughRefs !== undefined && typeof v.throughRefs !== 'boolean') return undefined
  // 缺省不落盘：只有 `true` 收进规格（`false` 与「没有这一格」同义）
  const through = v.throughRefs === true ? { throughRefs: true as const } : {}
  if (v.kind === 'children') return { kind: 'children', ...through }
  if (v.kind === 'descendants') {
    const depth = v.depth
    if (depth === undefined) return { kind: 'descendants', ...through }
    if (typeof depth === 'number' && Number.isInteger(depth) && depth >= 1) {
      return { kind: 'descendants', depth, ...through }
    }
    return undefined
  }
  return undefined
}

/** 一个 part：度量 ＋ 可选条件（形状错误的 `where` 让整条 part 失效） */
function readPart(v: unknown): RollupPart | undefined {
  if (!isRecord(v)) return undefined
  if (v.where !== undefined && !isRecord(v.where)) return undefined
  const where = v.where !== undefined ? { where: v.where as QueryNode } : {}
  if (v.kind === 'count') return { kind: 'count', ...where }
  if (v.kind === 'sum' || v.kind === 'avg' || v.kind === 'min' || v.kind === 'max') {
    return typeof v.prop === 'string' && v.prop !== '' ? { kind: v.kind, prop: v.prop, ...where } : undefined
  }
  return undefined
}

function readMeasure(v: unknown): RollupMeasure | undefined {
  if (!isRecord(v)) return undefined
  if (v.kind === 'ratio') {
    const numerator = readPart(v.numerator)
    const denominator = readPart(v.denominator)
    return numerator && denominator ? { kind: 'ratio', numerator, denominator } : undefined
  }
  return readPart(v)
}

/**
 * 原始 `_rollup` 值 → 规格。坏形状返回 `undefined`（读侧降级，不抛）：
 * 一个坏键只让这一栏不可用，不让整块打不开。
 */
export function parseRollup(raw: unknown): RollupSpec | undefined {
  if (!isRecord(raw)) return undefined
  const domain = readDomain(raw.domain)
  const measure = readMeasure(raw.measure)
  if (!domain || !measure) return undefined
  return { domain, measure }
}

/** 定义块上的 `_rollup` → 规格（便捷入口；与 `parseRollup` 同一份验形） */
export function readRollup(def: Block): RollupSpec | undefined {
  return parseRollup(def.props?.[ROLLUP_PROP])
}

/** `_rollup` 的形状判据（系统属性登记表用：能解析＝合法，坏形状在写侧就拒） */
export function isRollupValue(v: unknown): boolean {
  return parseRollup(v) !== undefined
}

/** 门的解析结果：开向哪个内容块 / 成环 / 目标已展开过 / 不是门（含悬空） */
type DoorResult =
  | { kind: 'open'; block: Block }
  | { kind: 'cycle' }
  | { kind: 'skip' }
  | { kind: 'plain' }

/** 域节点；属性定义块及其子树不是内容行 */
function domainBlocks(
  host: Block,
  domain: RollupDomain,
  ctx: RollupContext,
): { blocks: Block[]; error?: RollupResult['error'] } {
  const max = ctx.maxNodes ?? DEFAULT_MAX_NODES
  const out: Block[] = []
  /** 已输出的候选（去重） */
  const seen = new Set<string>()
  /** 已展开过「子族」的根：多扇门指向同一目标时只展开一次 */
  const expanded = new Set<string>()
  /** 当前路径：结构环与引用环都靠它 */
  const visiting = new Set<string>()
  let cycle = false
  const lookup: RefLookup = { get: ctx.blockOf }
  const limit = domain.kind === 'descendants' ? domain.depth : undefined

  /**
   * 门真正指向的内容块：沿透传链走到第一个「不是门」的块。
   *
   * 悬空引用不算门（`plain`：按普通子块数）；成环或目标已展开过都不贡献候选——
   * 门本身不是内容，重复展开会让同一个目标被数两遍。
   */
  const resolveDoor = (door: Block): DoorResult => {
    const first = transparentRefHop(door, lookup, { seen: visiting })
    if (first.kind === 'cycle') return { kind: 'cycle' }
    if (first.kind !== 'target') return { kind: 'plain' }
    let content = first.target
    const path = new Set(visiting).add(door.id)
    for (;;) {
      // 属性定义块及其子树不是内容行：门指向定义块时不展开（与 family 的同一条判据）
      if (isPropDefBlock(content) || expanded.has(content.id)) return { kind: 'skip' }
      const hop = transparentRefHop(content, lookup, { seen: path })
      if (hop.kind === 'cycle') return { kind: 'cycle' }
      if (hop.kind !== 'target') return { kind: 'open', block: content }
      path.add(hop.target.id)
      content = hop.target
    }
  }

  /**
   * 展开一个「子族」：`id` 的直接子块各算一个候选（`descendants` 递归下去）。
   * 门占的是它目标子族的位置——所以展开目标的子族用**同一个 depth**（门是透明的，
   * 不计一层）。
   */
  const family = (id: string, depth: number): void => {
    if (out.length >= max) return
    if (visiting.has(id)) {
      cycle = true
      return
    }
    if (expanded.has(id)) return
    expanded.add(id)
    visiting.add(id)
    for (const child of ctx.childrenOf(id)) {
      if (out.length >= max) break
      if (isPropDefBlock(child)) continue
      if (domain.throughRefs === true) {
        const door = resolveDoor(child)
        if (door.kind === 'cycle') {
          cycle = true
          continue
        }
        if (door.kind === 'skip') continue
        if (door.kind === 'open') {
          family(door.block.id, depth)
          continue
        }
        // `plain`：不是门（或悬空）⇒ 落到下面按普通子块数
      }
      if (visiting.has(child.id)) {
        cycle = true
        continue
      }
      if (seen.has(child.id)) continue
      seen.add(child.id)
      out.push(child)
      if (domain.kind === 'descendants' && (limit === undefined || depth + 1 < limit)) {
        family(child.id, depth + 1)
      }
    }
    visiting.delete(id)
  }
  /**
   * **宿主自己也可能是一扇门**（正文只有一枚引用）。透明是全程的：宿主是门时，
   * 它指向的块的子块就是它的子块。先解析根，再展开子族——不要先数宿主自己的
   * 结构子块再清掉，那条路会白走一趟、还可能把宿主子树里的结构环误报成错误。
   */
  let rootId = host.id
  if (domain.throughRefs === true) {
    const door = resolveDoor(host)
    if (door.kind === 'cycle') return { blocks: [], error: 'cycle' }
    if (door.kind === 'open') rootId = door.block.id
  }
  family(rootId, 0)
  if (cycle) return { blocks: out, error: 'cycle' }
  if (out.length >= max) return { blocks: out, error: 'too-large' }
  return { blocks: out }
}

/**
 * 求值一次汇总。**纯函数**：读面（`matches`／`childrenOf`／`fields`）由调用方注入。
 *
 * 一次遍历域，同时算 `total` 与 `done`：不数两遍，也不把中间结果落盘。
 *
 * `ratio` 的求值口径：分母集合 ＝ 域 ∩ 分母 part 的条件；
 * 分子**只在这个集合内**数（再叠自己的条件）。所以 `n ≤ d` 恒成立。
 * v1 只开 `count/count`（UI 也只有这一档）；`sum/sum` 形状保留、求值显式拒绝，
 * 不静默按计数处理一个工时进度。
 */
export function evaluateRollup(host: Block, spec: RollupSpec, ctx: RollupContext): RollupResult {
  const domain = domainBlocks(host, spec.domain, ctx)
  if (domain.error) return { value: undefined, error: domain.error }
  if (spec.measure.kind === 'ratio') {
    const { numerator, denominator } = spec.measure
    if (numerator.kind !== 'count' || denominator.kind !== 'count') {
      return { value: undefined, error: 'unsupported' }
    }
    let total = 0
    let done = 0
    for (const b of domain.blocks) {
      if (denominator.where && !ctx.matches(denominator.where, b)) continue
      total++
      if (!numerator.where || ctx.matches(numerator.where, b)) done++
    }
    return {
      value: total === 0 ? undefined : done / total,
      detail: { done, total },
    }
  }
  const measure = spec.measure
  // v1 不做汇总的汇总：源属性本身是汇总 ⇒ 显式失败，不递归
  if (measure.kind !== 'count' && ctx.fields.rollups.has(measure.prop)) {
    return { value: undefined, error: 'unsupported' }
  }
  let total = 0
  let sum = 0
  let min: number | undefined
  let max: number | undefined
  for (const b of domain.blocks) {
    if (measure.where && !ctx.matches(measure.where, b)) continue
    total++
    if (measure.kind === 'count') continue
    const { value } = readField(b, measure.prop, ctx.fields)
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    sum += value
    if (min === undefined || value < min) min = value
    if (max === undefined || value > max) max = value
  }
  if (measure.kind === 'count') return { value: total }
  if (measure.kind === 'sum') return { value: sum }
  if (measure.kind === 'avg') return { value: total === 0 ? undefined : sum / total }
  return { value: measure.kind === 'min' ? min : max }
}
