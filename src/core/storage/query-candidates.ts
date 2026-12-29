/**
 * **条件树 → 候选计划**：把「哪些块**可能**命中」编译成 SQL 计划（`library-reads.ts`
 * 的 `CandidatePlan`），候选从数据库收窄，matcher 仍是判定的唯一来源。
 *
 * ## 与 `candidateIdsOf`（内存候选）的关系
 *
 * 同一个问题（条件 → 候选超集）的两条投影：内存版从 `Index` 抽取，这一版从条件树
 * 编译 SQL。两者都受同一条铁律约束：**返回的集合必须 ⊇ 真命中**，否则候选迭代会
 * 静默丢行。收窄不了的形状（方向原子／`prop exists:false`／`not` 的子计划不精确时）
 * 给 `visible`（全部可见块）——宁可多装，不少装。
 *
 * ## matcher 环境需要的「点名块」
 *
 * 候选只装块自己（＋祖先链）；但 matcher 的环境要看**条件里点名的块**：
 * `{tag}` 的标签块（chip 显示名）、`{prop}` 的定义块（`readField` 的判据）。
 * 这些 id 由这里收集（`loadIds`），装载方在装候选时一并装上。
 *
 * ## `$self`
 *
 * 解析只有一份判据（`resolveSelfSpec`）：有宿主先解析，解析成 `NEVER` 的分支
 * 编译成空计划（`{k:'none'}`）——**不退回全库**：看不懂的指代不该变成大范围命中。
 */
import {
  isRoleKind,
  refKindsOf,
  relativeDaysOf,
  resolveSelfSpec,
  usesSelf,
  type QueryNode,
  type QuerySpec,
  type QueryContext,
  type PropOp,
  type RoleKind,
} from '../query/query.ts'
import { RELATION_PATHS, stepKinds } from '../query/relation-path.ts'
import { isTagPath } from '../query/tag-paths.ts'
import { shiftISO } from '../identity/journal.ts'
import { normMarks, type Marks } from '../model/runs.ts'
import { contentMatchTerms } from '../search/content-match.ts'
import { type Block } from '../model/model.ts'
import { ENGINE_CREATED, ENGINE_MODIFIED, systemFieldOf, type FieldStore, type SystemFieldDecl } from '../props/fields.ts'
import type { CandidatePlan } from './library-reads.ts'

const NONE: CandidatePlan = { k: 'none' }

/**
 * 身份值 → 候选计划的**穷尽表**。
 *
 * 为什么不是 if 链：旧写法的兜底是 `visible`（候选全域）——加一个值而忘了补分支时
 * **不报错**，结果仍然对，只是每次查询都退化成全库扫（等式测试只比结果，抓不到）。
 * 收成 `Record<RoleKind, …>` 后，漏一支是编译错误。
 *
 * 为什么是工厂而不是共享常量对象：计划对象下游目前只读，但没有 `readonly` 修饰，
 * 共享一份可变对象是将来要付利息的形状。
 */
const ROLE_PLANS: Record<RoleKind, () => CandidatePlan> = {
  journal: () => ({ k: 'journal' }),
  page: () => ({ k: 'list', list: 'page' }),
  tag: () => ({ k: 'list', list: 'tag' }),
  doc: () => ({ k: 'list', list: 'doc' }),
  note: () => ({ k: 'note' }),
  schema: () => ({ k: 'kind' }),
  query: () => ({ k: 'query' }),
  automation: () => ({ k: 'prop', name: '_automation' }),
}

type TagPathPlan = Extract<CandidatePlan, { k: 'tagPath' }>

export interface CandidateBuild {
  plan: CandidatePlan
  /** 条件里点名的标签块／字段定义（matcher 环境要它们在场） */
  loadIds: string[]
  /** 条件里有 `{children:true}` ⇒ 候选要连一层子级一起装（判定要看子块在不在） */
  children: boolean
  tagPaths?: TagPathPlan[]
}

/** 收集条件树里点名的块（标签 id、属性定义 id）与形状标记 */
function collect(
  node: QueryNode,
  out: { tags: Set<string>; fields: Set<string>; children: boolean; tagDesc: boolean; tagAllDesc: boolean; tagPaths: TagPathPlan[] },
): void {
  if ('all' in node) {
    for (const n of node.all) collect(n, out)
    return
  }
  if ('any' in node) {
    for (const n of node.any) collect(n, out)
    return
  }
  if ('not' in node) return collect(node.not, out)
  if ('up' in node) return collect(node.up, out)
  if ('down' in node) return collect(node.down, out)
  if ('near' in node) return collect(node.near, out)
  if ('tag' in node) {
    const id = typeof node.tag === 'string' ? node.tag : node.tag.id
    if (id !== '') out.tags.add(id)
    // 只要**有**一个分支要子标签，候选就得展开（并集是超集）；全是直接成员时才能不展开。
    // `tagAllDesc` 单独记「每个分支都要子标签」——只有它才让展开支成为精确集。
    if (typeof node.tag !== 'string' && node.tag.desc === true) out.tagDesc = true
    else out.tagAllDesc = false
    return
  }
  if ('prop' in node) {
    const id = node.prop.id
    // 系统槽（`_` 开头）与 `core/*` 不住在定义块上；定义 id 才要点名装载
    if (!id.startsWith('_') && !id.startsWith('core/')) out.fields.add(id)
    return
  }
  if ('related' in node) {
    const { to, path } = node.related
    if (isTagPath(path) && !out.tagPaths.some((x) => x.from === to && x.path === path)) {
      out.tagPaths.push({ k: 'tagPath', from: to, path })
    }
    if (to !== '') out.fields.add(to)
    return
  }
  if ('ref' in node) {
    const to = typeof node.ref === 'string' ? node.ref : node.ref.to
    // Pointed-to blocks need loading, but are not a tag predicate in this spec.
    if (to !== undefined && to !== '') out.fields.add(to)
    return
  }
  if ('children' in node) out.children = true
}

/** `Marks`（可选属性）→ 计划的线上形状（只留归一后仍在的轴，值都是布尔 `true`／字符串） */
function planMarks(m: Marks): Record<string, true | string> {
  const out: Record<string, true | string> = {}
  for (const [k, v] of Object.entries(normMarks(m) ?? {})) if (v !== undefined) out[k] = v
  return out
}

/**
 * 系统槽的候选计划：**按「值住在哪」穷尽分派**（声明上的 `store` 一格）。
 *
 * ⚠️ **候选读存储布局，matcher 读模型投影**（`readField`：补缺省、读升列、按类型声明）。
 * 「候选 ⊇ 命中」只在「存储读 ⊇ 模型读」时成立；有三处正好打破它，各自在这里收窄：
 *   · `_type` 是 `Block.type` 列，不在 `BlockProperty` —— 走 `type` 那一格；
 *   · 靠类型声明拥有这一栏的槽（引述类型／代码语言）缺键＝缺省值，只查行会漏掉
 *     —— `prop` 那一格并上「拥有该类型的块」；
 *   · `empty:true` 命中「没有这一栏」的块（`isEmptyValue(undefined)`），行存在性正好是反面
 *     —— 所有不是「必答槽／列」的落点都退 `visible`（`complementPlan`）。
 *
 * 为什么是 `Record<FieldStore, …>` 而不是 if 链：旧写法的兜底是 `visible`（候选全域）——
 * 加一种落点而忘了补分支时**不报错**，结果仍然对，只是每次查询都退化成全库扫
 * （等式测试只比结果，抓不到）。收成表之后，漏一格是编译错误。
 */
type PropCondition = { id: string } & PropOp

/**
 * 「没有这一栏」「值为空」是**补集**类：只有能精确收窄的落点才处理，其余退全域。
 *
 * ⚠️ 这两条必须留在各自的落点里（不能统一提到 `planOf` 前面）：`type` 是必答槽，
 *    `exists:false` 能精确到空集；其它落点答不了补集，只能给全域。
 */
function complementPlan(op: PropCondition): CandidatePlan | undefined {
  if ('exists' in op && op.exists === false) return { k: 'visible' }
  if ('empty' in op && op.empty === true) return { k: 'visible' }
  return undefined
}

type PlanEnv = { selfId?: string; today?: string }
const STORE_PLANS: Readonly<Record<FieldStore, (op: PropCondition, decl: SystemFieldDecl, env: PlanEnv) => CandidatePlan>> = {
  prop: (op, decl) => {
    /**
     * 恒声明的 props 槽（`_docMode`）：缺行＝`default`，不是「没有这一栏」。
     * 只有「比非缺省值」时行存在才是命中的必要条件；缺省值命中缺行 ⇒ 退全域。
     */
    if (decl.mandatory === true) {
      if ('exists' in op) return op.exists ? { k: 'visible' } : NONE
      if ('empty' in op) return { k: 'visible' }
      if (decl.default !== undefined) {
        if ('eq' in op && !Object.is(op.eq, decl.default)) return { k: 'prop', name: op.id }
        if ('neq' in op && Object.is(op.neq, decl.default)) return { k: 'prop', name: op.id }
      }
      return { k: 'visible' }
    }
    const complement = complementPlan(op)
    if (complement !== undefined) return complement
    // 靠类型声明拥有这一栏：缺键＝缺省值，候选＝属性行 ∪ **拥有该类型的全部块**
    if (decl.ownerType !== undefined) {
      return { k: 'any', plans: [{ k: 'prop', name: op.id }, { k: 'type', type: decl.ownerType, mode: 'eq' }] }
    }
    return { k: 'prop', name: op.id }
  },
  type: (op, decl) => {
    // 必答槽（缺键＝默认类型）：`exists:false` 不可能命中
    if ('exists' in op) return op.exists ? { k: 'visible' } : NONE
    // `empty` 会命中 `_type:''` 这类块（`isEmptyValue('')`），收窄不了
    if ('empty' in op) return { k: 'visible' }
    if (!('eq' in op) || typeof op.eq !== 'string') return { k: 'visible' }
    // 缺键＝默认类型：候选并上 visible 标明「不精确」，否则否定会把它当减数误删真命中
    if (op.eq === decl.default) return { k: 'all', plans: [{ k: 'type', type: op.eq, mode: 'eq', includeDefault: true }, { k: 'visible' }] }
    return { k: 'type', type: op.eq, mode: 'eq' }
  },
  journal: (op, _decl, env) => {
    const complement = complementPlan(op)
    if (complement !== undefined) return complement
    if ('eq' in op) {
      if (typeof op.eq === 'string' && op.eq !== '') return { k: 'journalDay', date: op.eq }
      const days = relativeDaysOf(op.eq)
      if (days !== undefined) return env.today === undefined ? NONE : { k: 'journalDay', date: shiftISO(env.today, days) }
    }
    return { k: 'journal' }
  },
  kind: (op) => complementPlan(op) ?? { k: 'kind' },
  aliases: (op) => complementPlan(op) ?? { k: 'aliased' },
  tags: (op) => complementPlan(op) ?? { k: 'tagged' },
  // 毫秒列：候选收窄不了（日期区间是判定的事），恒全域
  column: (op, decl) => {
    const column = decl.id === ENGINE_CREATED ? 'created' : decl.id === ENGINE_MODIFIED ? 'modified' : null
    if (column === null) return { k: 'visible' }
    const range: { gte?: number; gt?: number; lt?: number; lte?: number } = {}
    if ('gte' in op && typeof op.gte === 'number') range.gte = op.gte
    if ('gt' in op && typeof op.gt === 'number') range.gt = op.gt
    if ('lt' in op && typeof op.lt === 'number') range.lt = op.lt
    if ('lte' in op && typeof op.lte === 'number') range.lte = op.lte
    if ('eq' in op && typeof op.eq === 'number') {
      range.gte = op.eq
      range.lte = op.eq
    }
    if (Object.keys(range).length === 0) return { k: 'visible' }
    return { k: 'timeRange', column, ...range }
  },
}

/** 系统槽的候选计划（声明说它住在哪，计划族按那一格分派） */
function systemPlan(op: PropCondition, env: PlanEnv): CandidatePlan {
  const decl = systemFieldOf(op.id)
  if (decl !== undefined) return STORE_PLANS[decl.store](op, decl, env)
  const complement = complementPlan(op)
  if (complement !== undefined) return complement
  if ('exists' in op && op.exists === true) return { k: 'propExists', name: op.id }
  if ('eq' in op || 'neq' in op) {
    const key: 'eq' | 'neq' = 'eq' in op ? 'eq' : 'neq'
    const raw = 'eq' in op ? op.eq : op.neq
    // 只把可无损 JSON 编码的标量下推：对象按 JS 引用相等恒不命中，写进 SQL 会多给候选（超集可以，
    // 但会让运行时差集判断失真）；undefined/非有限数没有稳定的 JSON 表达。
    const scalar =
      raw === null ||
      typeof raw === 'string' ||
      typeof raw === 'boolean' ||
      (typeof raw === 'number' && Number.isFinite(raw) && !Object.is(raw, -0))
    if (scalar) {
      return {
        k: 'propValue',
        name: op.id,
        op: key,
        value: JSON.stringify(raw),
      }
    }
  }
  return { k: 'prop', name: op.id }
}

/**
 * `{search}` 的候选计划：每个词要求「同一来源行里集齐这些码点（或拼音字母）」。
 *
 * `contentMatches` 的三档命中（字面／拼音／漏字，词可跨来源）都必然让该词的全部字符
 * 落在某一来源文本里，或让拼音的全部字母落在该来源的拼音形态里；写侧 `BlockCand`
 * 的 `cand_chars`／`cand_pinyin` 已按来源行压成去重集合 token。于是候选只需做
 * FTS 的 `AND` 查询——不需要 `visible` 全库装载，也不依赖 token 顺序／词界。
 * 长词只取前若干唯一字符（少要求仍是超集）；不设退 `visible` 的分支。
 */
function searchPlanOf(m: { match: string; exact?: true }): CandidatePlan {
  const terms = contentMatchTerms(m)
  const out: { chars: string[]; pinyin?: string[] }[] = []
  for (const term of terms.slice(0, 32)) {
    const hex = (ch: string): string => ch.codePointAt(0)!.toString(16)
    const chars = [...new Set([...term].map(hex))].slice(0, 64)
    let pinyin: string[] | undefined
    if (m.exact !== true && /^[a-z]+$/.test(term)) {
      const parts: string[] = []
      if (term.length === 1) parts.push(term)
      else for (let i = 0; i + 1 < term.length; i++) parts.push(term.slice(i, i + 2))
      pinyin = [...new Set(parts)].slice(0, 32)
    }
    out.push(pinyin === undefined ? { chars } : { chars, pinyin })
  }
  if (out.length === 0) return { k: 'visible' }
  return { k: 'search', terms: out }
}

function planOf(
  node: QueryNode,
  env: { selfId?: string; today?: string },
  seen: { tags: Set<string>; fields: Set<string>; children: boolean; tagDesc: boolean; tagAllDesc: boolean },
): CandidatePlan {
  if ('all' in node) {
    if (node.all.length === 0) return { k: 'visible' } // 恒真
    const plans = node.all.map((n) => planOf(n, env, seen))
    if (plans.some((p) => p.k === 'none')) return NONE
    /**
     * `visible` 是交集的**单位元**（候选全域就是可见块）⇒ 直接丢掉。
     * 留着它没有任何语义增量，却会让分页退化成「每页物化一份全库候选」——
     * 宽条件与窄条件组合（`{all:[{prop exists:false},{tag:X}]}`）本来是窄的。
     */
    const kept = plans.filter((p) => p.k !== 'visible')
    return kept.length === 0 ? { k: 'visible' } : kept.length === 1 ? kept[0]! : { k: 'all', plans: kept }
  }
  if ('any' in node) {
    if (node.any.length === 0) return NONE // 恒假
    const plans = node.any.map((n) => planOf(n, env, seen))
    // `visible` 是并集的**吸收元**：并出来就是全域
    if (plans.some((p) => p.k === 'visible')) return { k: 'visible' }
    // `none` 是并集的**单位元**（空集不贡献成员）
    const kept = plans.filter((p) => p.k !== 'none')
    return kept.length === 0 ? NONE : kept.length === 1 ? kept[0]! : { k: 'any', plans: kept }
  }
  if ('not' in node) {
    /**
     * 否定：候选＝可见块减去子计划的**精确**集合（`notIn`）。
     * 子计划不精确时 SQL 那边会自己退化成 `visible`——这里的计划形状不必知道。
     *
     * ⚠️ **不能说** `¬visible ＝ ∅`：`visible` 同时是「收窄不了的形状」的落点
     * （`prop exists:false`／`text:''`…），它的**计划**是全域、但那个节点的**命中**不是。
     * 一侧是候选超集、一侧是判定集，两者不是同一个集合——恒等式只对 `none` 成立。
     */
    const inner = planOf(node.not, env, seen)
    if (inner.k === 'none') return { k: 'visible' }
    return { k: 'notIn', plan: inner }
  }
  if ('is' in node) return node.is === '' ? NONE : { k: 'ids', ids: [node.is] }
  if ('up' in node) return { k: 'descendantsOf', plan: planOf(node.up, env, seen) }
  if ('down' in node) return { k: 'ancestorsOf', plan: planOf(node.down, env, seen) }
  if ('near' in node) return { k: 'near', plan: planOf(node.near, env, seen) }
  if ('role' in node) {
    // 未知值：维持旧行为——候选多取，matcher 判空。不收窄读入校验（见 `roleMatches` 的说明）
    if (!isRoleKind(node.role)) return { k: 'visible' }
    return ROLE_PLANS[node.role]()
  }
  if ('related' in node) {
    const { to, path } = node.related
    if (to === '') return NONE
    if (isTagPath(path)) return { k: 'tagPath', from: to, path }
    return { k: 'path', from: to, steps: RELATION_PATHS[path].map((s) =>
      s === 'child' || s === 'tree' ? s : { incoming: [...stepKinds(s)] }) }
  }
  if ('ref' in node) {
    const to = typeof node.ref === 'string' ? node.ref : node.ref.to
    // kinds 进计划：「哪些 kind 算引用」是块语义，只能在这里给（SQL 只绑定参数）；
    // `{ref:{kind:'inline'}}` 与 `{ref: X}` 的候选面本来就不同
    return { k: 'ref', kinds: [...refKindsOf(node.ref)], ...(to !== undefined && to !== '' ? { to } : {}) }
  }
  if ('tag' in node) {
    // matcher 的 `{tag}` 读**整份 where 的标签并集**（文档化的已知语义）；
    // 候选也按并集给，否则交集条件会悄悄丢行。ids 由调用方用 seen.tags 填。
    return { k: 'tags', ids: [...seen.tags], expand: seen.tagDesc, allDesc: seen.tagAllDesc }
  }
  if ('search' in node) return searchPlanOf(node.search)
  if ('text' in node) {
    if (typeof node.text === 'string') {
      return node.text === '' ? { k: 'visible' } : { k: 'text', needle: node.text }
    }
    return { k: 'text', needle: '', nonempty: true }
  }
  if ('children' in node) return { k: 'parents' }
  if ('mark' in node) {
    // marks 先归一：未知轴／坏值在计划里就消失，SQL 只按已知轴问（与 matcher 同一份词汇）。
    // 空 marks（直接构造的 spec 才可能）⇒ 「有任何带格式的 run」。
    return { k: 'mark', marks: planMarks(node.mark) }
  }
  if ('link' in node) {
    // 带 url 时 SQL 不按 url 窄化（Unicode 折叠差异），但精确性随之降级 ⇒ url 进计划
    return node.link.url === undefined ? { k: 'link' } : { k: 'link', url: node.link.url }
  }
  // 属性条件：系统槽按声明上的 `store` 分派；用户定义的属性只有属性行一种落点
  // （它的补集类条件在 `systemPlan` 里退全域——有值行的反面没法用一张表答）。
  if ('prop' in node) return systemPlan(node.prop, env)
  // 不认识的形状：收窄不了 ⇒ 全部可见块（matcher 判）
  return { k: 'visible' }
}

/**
 * 编译一份候选计划。`host` 是 `$self` 的宿主（查询块／挂载宿主）；
 * 条件用了 `$self` 却没有宿主 ⇒ 空计划（与 matcher 的「不退回全库」同一条口径）。
 */
export function candidateBuildOf(
  spec: QuerySpec,
  host: Block | undefined,
  forest: readonly Block[],
  ctx: QueryContext,
): CandidateBuild {
  const seen = { tags: new Set<string>(), fields: new Set<string>(), children: false, tagDesc: false, tagAllDesc: true, tagPaths: [] as TagPathPlan[] }
  const empty: CandidateBuild = { plan: NONE, loadIds: [], children: false }
  let where = spec.where
  if (usesSelf(where)) {
    if (!host) return empty
    where = resolveSelfSpec(spec, host, forest).where
  }
  collect(where, seen)
  const env = { selfId: ctx.selfId, ...(ctx.today ? { today: ctx.today } : {}) }
  const plan = planOf(where, env, seen)
  return {
    plan,
    loadIds: [...seen.tags, ...seen.fields],
    children: seen.children,
    ...(seen.tagPaths.length ? { tagPaths: seen.tagPaths } : {}),
  }
}
