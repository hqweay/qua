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
import { isQueryNode, type QueryNode } from './query/query.ts'
import { declaredFieldIds, ownPropIds, readField, ROLLUP_PROP, type FieldTable } from './props/props.ts'
import { tagIdsOf } from './identity/tags.ts'
import { passThroughRefTarget } from './relations/transparent-ref.ts'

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
  /** `ratio` 是 0..1；`count`／`sum` 空域返回 0；`avg`／`min`／`max` 无数值或求值失败时返回 `undefined` */
  value: number | undefined
  detail?: RollupDetail
  /**
   * **待定**：域还没装齐（工作集模式下沿引用域的门还没穷尽装载），值不可用不是「域空」。
   * 呈现层画「—」而不是现在这个数——先画错数再改对数是闪烁，先画「—」再出数是装载。
   * 只由显示面的求值器在入口判（纯函数 `evaluateRollup` 不知道装载状态）。
   */
  pending?: boolean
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
  /**
   * **指向这一块的正文引用来源**（按 id 取块）：`throughRefs` 反向找「门」用。
   * 只收正文引用边（`inline`）；属性引用／嵌入不是传递型引用。
   */
  referrersOf: (id: string) => readonly Block[]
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
  if (v.where !== undefined && !isQueryNode(v.where)) return undefined
  const where: { where?: QueryNode } = v.where !== undefined ? { where: v.where } : {}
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
  /** 已展开过「子族」的根（宿主与每扇门各展开一次） */
  const expanded = new Set<string>()
  /** 当前结构路径：结构环靠它 */
  const visiting = new Set<string>()
  let cycle = false
  let tooLarge = false
  const limit = domain.kind === 'descendants' ? domain.depth : undefined
  const through = domain.throughRefs === true

  /** 展开一个结构子族：`id` 的直接子块各算一个候选（`descendants` 递归下去） */
  const family = (id: string, depth: number): void => {
    if (tooLarge) return
    if (visiting.has(id)) {
      cycle = true
      return
    }
    if (expanded.has(id)) return
    expanded.add(id)
    visiting.add(id)
    for (const child of ctx.childrenOf(id)) {
      if (tooLarge) break
      if (isPropDefBlock(child)) continue
      if (visiting.has(child.id)) {
        cycle = true
        continue
      }
      /**
       * **门不是内容**：勾了 `throughRefs` 时，正文只有一枚引用的块自身不进候选
       * （它的结构子块在 `descendants` 下仍按原深度递归——父是门不改变子块的层）。
       */
      const door = through && passThroughRefTarget(child) !== null
      if (!door && !seen.has(child.id)) {
        if (out.length >= max) {
          tooLarge = true
          break
        }
        seen.add(child.id)
        out.push(child)
      }
      if (domain.kind === 'descendants' && (limit === undefined || depth + 1 < limit)) {
        family(child.id, depth + 1)
      }
    }
    visiting.delete(id)
  }

  /**
   * **宿主 ＋ 指向宿主的每一扇门**，各展开一支结构子族。
   *
   * 「传递型引用的子块」读的是**反方向**：不是跟出门去看目标有什么，而是把
   * 「正文只有 `[[宿主]]`」的那些块名下的子块收进来。判据与容纳链一致——门的目标
   * 在链上插在门与门的子块之间，所以门的子块就是宿主的子块（`children` 档）
   * ／宿主子树的一部分（`descendants` 档）。
   */
  const roots: Block[] = [host]
  if (through) {
    for (const ref of ctx.referrersOf(host.id)) {
      if (ref.id !== host.id && passThroughRefTarget(ref) === host.id) roots.push(ref)
    }
  }
  for (const root of roots) family(root.id, 0)
  if (cycle) return { blocks: out, error: 'cycle' }
  if (tooLarge) return { blocks: out, error: 'too-large' }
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
  let numeric = 0
  let sum = 0
  let min: number | undefined
  let max: number | undefined
  for (const b of domain.blocks) {
    if (measure.where && !ctx.matches(measure.where, b)) continue
    total++
    if (measure.kind === 'count') continue
    const { value } = readField(b, measure.prop, ctx.fields)
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    numeric++
    sum += value
    if (min === undefined || value < min) min = value
    if (max === undefined || value > max) max = value
  }
  if (measure.kind === 'count') return { value: total }
  if (measure.kind === 'sum') return { value: sum }
  // 平均的分母是**有数值的块**，不是通过条件的块：没填源值的块进分母会把平均压低（3/5 两块有数、第三块没填 ⇒ 4 不是 8/3）
  if (measure.kind === 'avg') return { value: numeric === 0 ? undefined : sum / numeric }
  return { value: measure.kind === 'min' ? min : max }
}

/* ------------------------------------------------------------ 失效范围（谁要重画） */

/** 宿主收集要的最小读面（`MemoryKb` 结构上满足；纯函数、零 DOM） */
export interface RollupHostDeps {
  get: (id: string) => Block | undefined
  /** 无父（顶层／没装载）回 null 或 undefined 都算走到头 */
  parentOf: (id: string) => Block | null | undefined
  propDefs: () => readonly Block[]
}

/** 库里全部汇总定义 id（没有定义就没有宿主，别的面不必再问） */
export function rollupDefIdsOf(defs: readonly Block[]): Set<string> {
  const out = new Set<string>()
  for (const d of defs) if (readRollup(d) !== undefined) out.add(d.id)
  return out
}

/**
 * 这一块的行面上有没有一条汇总属性（自有槽／值／标签声明三处，与 `fieldDeclared` 同源）。
 * `get` 只用来把标签 id 读成块（判声明）——读不到的标签不贡献。
 */
export function showsRollup(block: Block, rollups: ReadonlySet<string>, get: (id: string) => Block | undefined): boolean {
  for (const propId of ownPropIds(block)) if (rollups.has(propId)) return true
  for (const propId of rollups) if (block.props !== undefined && propId in block.props) return true
  for (const tagId of tagIdsOf(block)) {
    const tag = get(tagId)
    if (!tag) continue
    for (const propId of declaredFieldIds(tag)) if (rollups.has(propId)) return true
  }
  return false
}

/**
 * **一次改动／装载影响哪些画着汇总的行**（失效范围的唯一判据，写路径与装载唤醒共用）。
 *
 * 两个方向，判据都是「域能不能到达这一块」：
 *   · **树内**：祖先链（children／descendants 域）；
 *   · **进门**：这一块挂在某扇门（正文只有一枚引用）下面时，门的目标在容纳链上是
 *     它的虚拟祖先——目标的域包含门的子块。沿祖先链找门，收集门的目标。
 *
 * 返回**去重后**的宿主 id 清单：装载一批几百块时同一宿主被命中几百次，
 * 重画只该发生一次（收集与重画分开，装配层只管按清单画）。
 * 只收集真有汇总行的块：无条件沿链收集会连没关系的行一起换 DOM，正在输入的地方会丢焦点。
 */
export function rollupHostIdsOf(ids: readonly string[], deps: RollupHostDeps): string[] {
  const rollups = rollupDefIdsOf(deps.propDefs())
  if (rollups.size === 0) return []
  const hosts = new Set<string>()
  for (const id of ids) {
    // 树内：祖先链上画着汇总的行
    let cur: Block | null = deps.parentOf(id) ?? null
    const seen = new Set<string>([id])
    while (cur !== null && !seen.has(cur.id)) {
      seen.add(cur.id)
      if (showsRollup(cur, rollups, deps.get)) hosts.add(cur.id)
      cur = deps.parentOf(cur.id) ?? null
    }
    // 进门：沿祖先链找门，门的目标是虚拟祖先
    let node = deps.get(id)
    const seenDoor = new Set<string>()
    while (node !== undefined && !seenDoor.has(node.id)) {
      seenDoor.add(node.id)
      const targetId = passThroughRefTarget(node)
      if (targetId !== null) {
        const target = deps.get(targetId)
        if (target !== undefined && target.id !== id && showsRollup(target, rollups, deps.get)) hosts.add(target.id)
      }
      node = deps.parentOf(node.id) ?? undefined
    }
  }
  return [...hosts]
}
