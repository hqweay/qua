/**
 * **汇总**：一个块的属性值从「一批块」折叠出来。
 *
 * 三层分开，别混：
 *   · **域**（对哪批块）—— `children`（直接子块）／`descendants`（全部后代）；
 *   · **谓词**（哪些算数）—— 复用 `QueryNode`，主语是**候选块**（被数的那个子块），
 *     不是持有属性的宿主块；
 *   · **度量**（数什么）—— `count`／`sum`／`avg`／`ratio`。
 *
 * 值不落盘：`readField` 遇到 `_rollup` 定义时调用这里的求值器。`ratio` 的
 * provenance（`done`／`total`）随结果一起返回，渲染层拿它画 `2/8`，不把两个数
 * 存进值里。
 *
 * 为什么 `ratio` 的分子在分母内求值：`done` 自动被 `where` 约束，`n ≤ d` 恒成立，
 * 呈现层不需要夹逼；「9/8」在形状上不可能出现。
 */
import { isPropDefBlock, type Block } from './model/model.ts'
import type { QueryNode } from './query/query.ts'
import { readField, ROLLUP_PROP, type FieldTable } from './props/props.ts'

/** 域：直接子块／全部后代（`depth` 缺省＝不限层数，1 等价于 `children`） */
export type RollupDomain =
  | { kind: 'children' }
  | { kind: 'descendants'; depth?: number }

/**
 * 度量。`ratio` 是唯一需要两个谓词的成员：`where` 是分母作用域，`done` 是分子条件；
 * 其余度量只用一个可选的 `where`。
 */
export type RollupMeasure =
  | { kind: 'count' }
  | { kind: 'sum' | 'avg'; prop: string }
  | { kind: 'ratio'; done: QueryNode }

export interface RollupSpec {
  domain: RollupDomain
  where?: QueryNode
  measure: RollupMeasure
}

/** `ratio` 的 provenance：分子／分母。`total` 为 0 时值不可用（呈现「—」） */
export interface RollupDetail {
  done: number
  total: number
}

export interface RollupResult {
  /** `ratio` 是 0..1；`count`／`sum`／`avg` 是数；空域／失败是 `undefined` */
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
  if (v.kind === 'children') return { kind: 'children' }
  if (v.kind === 'descendants') {
    const depth = v.depth
    if (depth === undefined) return { kind: 'descendants' }
    if (typeof depth === 'number' && Number.isInteger(depth) && depth >= 1) {
      return { kind: 'descendants', depth }
    }
    return undefined
  }
  return undefined
}

function readMeasure(v: unknown): RollupMeasure | undefined {
  if (!isRecord(v)) return undefined
  if (v.kind === 'count') return { kind: 'count' }
  if (v.kind === 'sum' || v.kind === 'avg') {
    return typeof v.prop === 'string' && v.prop !== '' ? { kind: v.kind, prop: v.prop } : undefined
  }
  if (v.kind === 'ratio') {
    return isRecord(v.done) ? { kind: 'ratio', done: v.done as QueryNode } : undefined
  }
  return undefined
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
  if (raw.where !== undefined && !isRecord(raw.where)) return undefined
  return { domain, ...(raw.where !== undefined ? { where: raw.where as QueryNode } : {}), measure }
}

/** 定义块上的 `_rollup` → 规格（便捷入口；与 `parseRollup` 同一份验形） */
export function readRollup(def: Block): RollupSpec | undefined {
  return parseRollup(def.props?.[ROLLUP_PROP])
}

/** 域节点；属性定义块及其子树不是内容行 */
function domainBlocks(
  host: Block,
  domain: RollupDomain,
  ctx: RollupContext,
): { blocks: Block[]; error?: RollupResult['error'] } {
  const max = ctx.maxNodes ?? DEFAULT_MAX_NODES
  const out: Block[] = []
  const seen = new Set<string>()
  const visiting = new Set<string>()
  let cycle = false
  const visit = (id: string, depth: number): void => {
    if (out.length >= max) return
    if (visiting.has(id)) {
      cycle = true
      return
    }
    visiting.add(id)
    for (const child of ctx.childrenOf(id)) {
      if (isPropDefBlock(child)) continue
      if (visiting.has(child.id)) {
        cycle = true
        continue
      }
      if (seen.has(child.id)) continue
      seen.add(child.id)
      out.push(child)
      if (domain.kind === 'descendants' && (domain.depth === undefined || depth + 1 < domain.depth)) {
        visit(child.id, depth + 1)
      }
      if (out.length >= max) break
    }
    visiting.delete(id)
  }
  visit(host.id, 0)
  if (cycle) return { blocks: out, error: 'cycle' }
  if (out.length >= max) return { blocks: out, error: 'too-large' }
  return { blocks: out }
}

/**
 * 求值一次汇总。**纯函数**：读面（`matches`／`childrenOf`／`fields`）由调用方注入。
 *
 * 一次遍历域，同时算 `total` 与 `done`：不数两遍，也不把中间结果落盘。
 */
export function evaluateRollup(host: Block, spec: RollupSpec, ctx: RollupContext): RollupResult {
  const domain = domainBlocks(host, spec.domain, ctx)
  if (domain.error) return { value: undefined, error: domain.error }
  const totalNode = spec.where
  const doneNode = spec.measure.kind === 'ratio' ? spec.measure.done : undefined
  let total = 0
  let done = 0
  let sum = 0
  for (const b of domain.blocks) {
    if (totalNode && !ctx.matches(totalNode, b)) continue
    total++
    if (doneNode && ctx.matches(doneNode, b)) done++
    if (spec.measure.kind === 'sum' || spec.measure.kind === 'avg') {
      // v1 不做汇总的汇总：源属性本身是汇总 ⇒ 显式失败，不递归
      if (ctx.fields.rollups.has(spec.measure.prop)) return { value: undefined, error: 'unsupported' }
      const { value } = readField(b, spec.measure.prop, ctx.fields)
      if (typeof value === 'number' && Number.isFinite(value)) sum += value
    }
  }
  if (spec.measure.kind === 'count') return { value: total }
  if (spec.measure.kind === 'sum') return { value: sum }
  if (spec.measure.kind === 'avg') return { value: total === 0 ? undefined : sum / total }
  return {
    value: total === 0 ? undefined : done / total,
    detail: { done, total },
  }
}
