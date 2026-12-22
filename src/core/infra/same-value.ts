/**
 * 结构化相等：属性值、同步格值、提案单元格、同步包比较共用这一份。
 *
 * `Object.is` 处理原始值与 `NaN`；对象按键集合比较并忽略值为 `undefined` 的键
 * （「缺键」与「显式 undefined」在模型里是同一态），数组逐位比较。
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false
    return true
  }
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  const keysA = Object.keys(ao).filter((k) => ao[k] !== undefined)
  const keysB = Object.keys(bo).filter((k) => bo[k] !== undefined)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(bo, key)) return false
    if (!sameValue(ao[key], bo[key])) return false
  }
  return true
}
