/**
 * **属性条件的算子清单**（纯函数，零 DOM）：哪些算子这一行能问、按字段 kind 怎么收窄，
 * 以及「输入框里的一段文本」怎么读成字面量。
 *
 * 条件本身的模型是 `core/query-tree.ts` 的「组 ＋ 叶子行」树；这里只放**算子**这一点，
 * 因为它是编辑面与验形共用的一张表（树的值控件、`query-tree` 的拼装都读它）。
 *
 * ⚠️ 曾经这里还有一套「平铺草稿」（`draftOfSpec`／`specOfDraft`）：一层 `all`／`any` ＋ 叶子行。
 *    条件树接管编辑之后它只剩 chip 一个消费者，而它表达不了方向、`ref`／`is`／`role`／某一天 ——
 *    那些形状的 chip 一律退化成「复合条件」。chip 改读条件树之后（同一份模型），
 *    平铺草稿退役：两套投影必然分叉，留一份就够。
 */
import { type PropKind } from '../props/props.ts'
import type { FieldOp, SystemFieldDecl } from '../props/fields.ts'

/** 属性条件的算子（与 `PropOp` 一一对应；`empty` 与 `exists` 是两件事） */
export type DraftOp = FieldOp

export const DRAFT_OPS: readonly DraftOp[] = ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'exists', 'empty']

/**
 * 各 kind 的算子矩阵：每一档只给有意义的比较方式。
 * 多值字段的 `eq`/`neq` 已按包含判，不需要另开 `contains` 做伪操作。
 */
export const SELECT_OPS: readonly DraftOp[] = ['eq', 'neq', 'exists', 'empty']
const CHECKBOX_OPS: readonly DraftOp[] = ['eq', 'neq', 'exists']
const REF_OPS: readonly DraftOp[] = ['eq', 'neq', 'exists', 'empty']
const ASSET_OPS: readonly DraftOp[] = ['eq', 'neq', 'contains', 'exists', 'empty']
const ORDER_OPS: readonly DraftOp[] = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'exists', 'empty']
const KIND_OPS: Record<PropKind, readonly DraftOp[]> = {
  text: DRAFT_OPS,
  number: ORDER_OPS,
  date: ORDER_OPS,
  checkbox: CHECKBOX_OPS,
  select: SELECT_OPS,
  ref: REF_OPS,
  asset: ASSET_OPS,
}

/**
 * 这一行**能问**哪些算子（按字段 kind 收窄，再按字段声明上的两格收一遍）。
 *
 * - **布尔**：没有未填态，`empty` 与 `exists:false` 是同一个答案 ⇒ 不给 `empty`；
 * - **`select`**：只有「等于／不等于某一项」「有没有这一栏」「填了没填」这四个问法；
 * - **读法恒声明**（`mandatory`，如块类型）：`exists`／`empty` 都是死项
 *   （恒真或恒空），两个都不给；
 * - **靠类型声明拥有这一栏**（如引述类型／代码语言）：`empty` 恒等于 `exists:false`
 *   ——「不是这种块」就是「没填」，留两项只是让同一个问题有两种写法。
 *
 * 两格都来自字段声明（`fields.ts`），这里不再按字段 id 特判：**收窄规则只有一份**，
 * 加一个系统槽不用回来改算子表。
 *
 * ⚠️ 已经存下来的算子**永远留在下拉里**：收窄只决定「新加时不给什么」，
 *    不许打开一次就悄悄把用户的条件改掉。
 */
export function opsFor(
  kind: PropKind | undefined,
  current: DraftOp | undefined,
  decl?: Pick<SystemFieldDecl, 'mandatory' | 'ownerType' | 'ops'>,
): readonly DraftOp[] {
  const cur = current ?? 'eq'
  let allow: readonly DraftOp[] = kind === undefined ? DRAFT_OPS : KIND_OPS[kind]
  const declaredOps = decl?.ops
  if (declaredOps !== undefined) allow = allow.filter((o) => declaredOps.includes(o))
  if (decl?.mandatory === true) allow = allow.filter((o) => o !== 'exists' && o !== 'empty')
  else if (decl?.ownerType !== undefined) allow = allow.filter((o) => o !== 'empty')
  return allow.includes(cur) ? allow : [...allow, cur]
}

/**
 * 输入框里的文本 → 字面量。
 *
 * `true`／`false`／数字／带引号的 JSON 都按字面读，其余当字符串。
 * `""`（空输入框）表示「还没填」；要表达「等于空串」得写成 `""` 带引号。
 */
export function literalOf(text: string): unknown {
  const raw = text.trim()
  if (raw === 'true') return true
  if (raw === 'false') return false
  if (raw !== '' && !Number.isNaN(Number(raw)) && /^-?\d+(\.\d+)?$/.test(raw)) return Number(raw)
  if (raw.startsWith('"') || raw.startsWith('[') || raw.startsWith('{')) {
    try {
      return JSON.parse(raw) as unknown
    } catch {
      return text
    }
  }
  return text
}
