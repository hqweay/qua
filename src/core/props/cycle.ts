/**
 * **循环一格值**：命令面与自动化步骤共用的纯判据。
 *
 * 语义（不绑标签、不绑两态）：
 *   · `checkbox`：翻布尔（未填按 false）；
 *   · `select` 单值：按 `_choices` 数组序循环**全部活选项**，末项回绕；
 *     未填／悬空／已删/不属于该属性的当前值 ⇒ 从第一项开始；
 *   · 多值、非 select/checkbox ⇒ 拒绝（保存步骤与执行前同一份判据）。
 *
 * ⚠️ 本文件零 DOM、零 store：定义块与当前值进来，新值出去。
 */
import type { Block } from '../model/model.ts'
import { cardinalityOf, choicesOf, propKindOf } from './props.ts'

/** 拒绝循环的原因（开发者面；命令层按它给用户一句话） */
export type CycleRefusal = 'unsupported-kind' | 'multi-value' | 'no-choices'

/** 这条定义能不能循环（不看当前值）：`null` ＝ 能 */
export function cycleRefusal(def: Block): Exclude<CycleRefusal, 'no-choices'> | null {
  const kind = propKindOf(def)
  if (kind === 'checkbox') return null
  if (kind !== 'select') return 'unsupported-kind'
  return cardinalityOf(def) === 'many' ? 'multi-value' : null
}

/** 循环结果：下一格值（checkbox 布尔／select 记录 id）或拒绝原因 */
export type CycleResult = { ok: true; value: boolean | string } | { ok: false; reason: CycleRefusal }

/**
 * 算下一格值。select 的当前值只认**可选集里的 id**：
 * 不在里面（未填、悬空、已删、别的属性、被白名单排除）都从第一项开始，不做猜测。
 *
 * `allowedIds` 是步骤自带的选项白名单（可选）：按 `_choices` 的**定义顺序**过滤活选项，
 * 删/摘选项让子集静默收缩；空子集 ⇒ `no-choices` 拒跑。没给白名单＝全部活选项。
 */
export function nextCycleValue(def: Block, current: unknown, allowedIds?: readonly string[]): CycleResult {
  const refusal = cycleRefusal(def)
  if (refusal) return { ok: false, reason: refusal }
  if (propKindOf(def) === 'checkbox') return { ok: true, value: !Boolean(current) }
  const live = choicesOf(def)
  const pool = allowedIds === undefined ? live : live.filter((c) => allowedIds.includes(c.id))
  if (pool.length === 0) return { ok: false, reason: 'no-choices' }
  const index = typeof current === 'string' ? pool.findIndex((c) => c.id === current) : -1
  const next = pool[(index + 1) % pool.length]!
  return { ok: true, value: next.id }
}
