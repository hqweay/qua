/**
 * **两个名字、一件事**：把页／标签 A 并进 B。
 *
 * 合并后 A 不再是一个独立的块，它的一切归 B：
 *   · 名字：A 的全部地址接到 B 的地址后面 ⇒ `[[A]]`、`#A` 仍然找得到，落点是 B；
 *   · 内容：A 的子块接在 B 的末尾；
 *   · 指针：库里任何地方写着 A 的 id，都换成 B 的 id。
 *
 * 指针按「值恰好等于 A 的 id」整体替换，**不逐槽列举**：正文引用、`_tags`、归属、镜像、
 * 查询条件、自动化步骤、字段候选都存同一个 id，而这里要表达的正是「A 就是 B」——
 * 逐槽列会在下一次新增槽位时漏掉一处，留下指向已删块的死指针。
 *
 * 纯计划：不改输入、不碰事务。撤销由调用方的那一笔事务负责。
 */
import {
  ACTIVE_VIEW_PROP,
  ALIASES_PROP,
  aliasesOf,
  COLOR_PROP,
  DYE_PROP,
  FILL_PROP,
  ICON_PROP,
  isPropDefBlock,
  LISTS_PROP,
  listsOf,
  liveChildren,
  VIEWS_PROP,
  writeBlockContent,
  type Block,
  type BlockProps,
} from '../model/model.ts'
import { hasBody } from '../model/tree.ts'
import { isBlankContent, type Run } from '../model/runs.ts'
import { walkForest } from '../model/walk.ts'
import { ancestorIds, BELONGS_TO_PROP, buildAdjacency, parentIdsOf } from '../relations/hierarchy.ts'
import { normalizeAlias } from './address-key.ts'
import { isJournal } from './journal.ts'
import { TAGS_PROP, tagIdsOf } from './tags.ts'

export type MergeRefusal = 'self' | 'not-named' | 'has-body' | 'inside'

/** `from` 能不能并进 `into`；能 ⇒ `null` */
export function mergeRefusal(from: Block, into: Block, pathOfInto: readonly { id: string }[]): MergeRefusal | null {
  if (from.id === into.id) return 'self'
  const named = (b: Block): boolean => listsOf(b).length > 0 && !isJournal(b) && !isPropDefBlock(b)
  if (!named(from) || !named(into)) return 'not-named'
  // 书、图片、查询的身体没有第二个地方可放：并过去等于把它丢掉
  if (hasBody(from)) return 'has-body'
  // B 住在 A 里面：A 的子块搬进 B 就成环了
  if (pathOfInto.some((p) => p.id === from.id)) return 'inside'
  return null
}

export interface NameMergePlan {
  from: string
  into: string
  /** 改到的其他块（不含 A、B） */
  patches: readonly { id: string; textContent?: Run[]; props?: BlockProps }[]
  intoProps: BlockProps
  intoContent?: Run[]
  /** 要接到 B 末尾的子块，按原序 */
  children: readonly string[]
  /** B 只有一个空行时，把它让掉 */
  blank?: string
  /** 改指了多少处（给用户的那句话） */
  refs: number
  /** 两边都填了值、按 B 留下的字段数 */
  kept: number
}

/** 值里等于 `from` 的都换成 `to`；没有就原样返回同一个引用 */
function swapId(v: unknown, from: string, to: string): unknown {
  if (v === from) return to
  if (Array.isArray(v)) {
    let hit = false
    const next = v.map((x) => {
      const y = swapId(x, from, to)
      if (y !== x) hit = true
      return y
    })
    // 换完可能与已有的那一枚重复（一块同时打着 A 和 B）
    return hit ? next.filter((x, i) => typeof x !== 'string' || next.indexOf(x) === i) : v
  }
  if (v !== null && typeof v === 'object') {
    let hit = false
    const next: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) {
      const y = swapId(x, from, to)
      if (y !== x) hit = true
      next[k] = y
    }
    return hit ? next : v
  }
  return v
}

const countId = (v: unknown, id: string): number => {
  if (v === id) return 1
  if (v === null || typeof v !== 'object') return 0
  return Object.values(v).reduce<number>((n, x) => n + countId(x, id), 0)
}

/** B 没有才从 A 继承的几格外观；其余系统槽各有自己的归并规则，或者不该跟过来 */
const INHERIT = [ICON_PROP, COLOR_PROP, DYE_PROP, FILL_PROP, '_cover'] as const
/** 两边取并集的清单：标签声明的字段等 */
const UNION = ['_fieldDefs', '_fieldHidden', '_ownProps', '_childProps', '_mounts'] as const

const union = (a: unknown, b: unknown): unknown[] => {
  const out = Array.isArray(a) ? [...(a as unknown[])] : []
  const seen = new Set(out.map((x) => JSON.stringify(x)))
  for (const x of Array.isArray(b) ? (b as unknown[]) : []) if (!seen.has(JSON.stringify(x))) out.push(x)
  return out
}

/** `forest` 必须已经装齐所有提到 A 的块（调用方先问库） */
export function planMergeInto(from: Block, into: Block, forest: readonly Block[]): NameMergePlan {
  const swap = (v: unknown): unknown => swapId(v, from.id, into.id)
  const patches: { id: string; textContent?: Run[]; props?: BlockProps }[] = []
  let refs = 0
  let intoContent: Run[] | undefined
  walkForest(forest, (b) => {
    if (b.id === from.id) return
    const textContent = swap(b.content) as Run[]
    const props = swap(b.props) as BlockProps | undefined
    if (textContent === b.content && props === b.props) return
    refs += countId(b.content, from.id) + countId(b.props, from.id)
    if (b.id === into.id) {
      if (textContent !== b.content) intoContent = textContent
      return
    }
    patches.push({
      id: b.id,
      ...(textContent !== b.content ? { textContent } : {}),
      ...(props !== b.props && props ? { props } : {}),
    })
  })

  const a = (swap(from.props ?? {}) ?? {}) as Record<string, unknown>
  const b = (swap(into.props ?? {}) ?? {}) as Record<string, unknown>
  const props: Record<string, unknown> = { ...b }
  let kept = 0
  for (const [k, v] of Object.entries(a)) {
    if (k.startsWith('_')) continue
    if (!(k in props)) props[k] = v
    else if (Array.isArray(props[k]) && Array.isArray(v)) props[k] = union(props[k], v)
    else if (JSON.stringify(props[k]) !== JSON.stringify(v)) kept++
  }
  for (const k of INHERIT) if (!(k in props) && k in a) props[k] = a[k]
  for (const k of UNION) if (k in a) props[k] = union(props[k], a[k])
  if (!(VIEWS_PROP in props) && VIEWS_PROP in a) {
    props[VIEWS_PROP] = a[VIEWS_PROP]
    if (ACTIVE_VIEW_PROP in a) props[ACTIVE_VIEW_PROP] = a[ACTIVE_VIEW_PROP]
  }

  const names = [...aliasesOf(into)]
  const seen = new Set(names.map(normalizeAlias))
  for (const n of aliasesOf(from)) if (!seen.has(normalizeAlias(n))) names.push(n)
  props[ALIASES_PROP] = names
  props[LISTS_PROP] = union(listsOf(into), listsOf(from))

  const own = new Set([from.id, into.id])
  const list = (key: string, ids: readonly string[]): void => {
    if (ids.length > 0) props[key] = ids
    else delete props[key]
  }
  list(TAGS_PROP, (union(tagIdsOf(into), tagIdsOf(from)) as string[]).filter((id) => !own.has(id)))
  // 归属不许成环：A、B 合成一个点后，从某个上级往上走又回到它俩，这条上级就得放掉
  const adj = buildAdjacency(forest)
  list(
    BELONGS_TO_PROP,
    (union(parentIdsOf(into), parentIdsOf(from)) as string[]).filter((id) => {
      if (own.has(id)) return false
      const up = ancestorIds(id, adj)
      return !up.has(from.id) && !up.has(into.id)
    }),
  )

  // 首尾的空行是落笔位，不是内容；夹在中间的空行是用户留的段落间隔
  const kids = liveChildren(from)
  const blankRow = (x: Block): boolean => x.props === undefined && isBlankContent(x.content) && liveChildren(x).length === 0
  while (kids.length > 0 && blankRow(kids[0]!)) kids.shift()
  while (kids.length > 0 && blankRow(kids[kids.length - 1]!)) kids.pop()
  const mine = liveChildren(into)
  const blank = kids.length > 0 && mine.length === 1 && blankRow(mine[0]!) ? mine[0]!.id : undefined

  return {
    from: from.id,
    into: into.id,
    patches,
    intoProps: props as BlockProps,
    ...(intoContent !== undefined ? { intoContent } : {}),
    children: kids.map((x) => x.id),
    ...(blank !== undefined ? { blank } : {}),
    refs,
    kept,
  }
}

/** 把计划落进一笔事务。A 摘掉身份再软删：名字已经给了 B；正文（就是那个名字）留着，回收站里才认得出 */
export function applyNameMerge(
  plan: NameMergePlan,
  tx: {
    patch(id: string, fn: (b: Block) => void): void
    move(id: string, parentId: string | null, index: number): void
    remove(id: string): void
  },
): void {
  tx.patch(plan.from, (b) => {
    delete b.props
  })
  tx.patch(plan.into, (b) => {
    if (plan.intoContent) writeBlockContent(b, plan.intoContent)
    b.props = plan.intoProps
  })
  for (const p of plan.patches) {
    tx.patch(p.id, (b) => {
      if (p.textContent) writeBlockContent(b, p.textContent)
      if (p.props) b.props = p.props
    })
  }
  if (plan.blank !== undefined) tx.remove(plan.blank)
  for (const id of plan.children) tx.move(id, plan.into, Number.MAX_SAFE_INTEGER)
  tx.remove(plan.from)
}
