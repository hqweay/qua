/**
 * **分栏的几何**（纯函数）：谁在哪一列、每列占几份、拖一下分隔线变成多少。
 *
 * 宽度存的是**份数**不是像素：窗口一缩放、换一台屏幕宽度不同的设备，比例仍然成立。
 * 没存过的列算 1 份，所以新加一列不用改配置就有一个正常的宽度。
 */

/** 每列一台编辑器，列数必须封顶；多出来的块接在最后一列下面，不藏 */
export const COLUMNS_MAX = 6
/** 一列窄到这个宽度以下，字就一行只剩几个：改成上下排 */
export const COLUMN_MIN_PX = 160

export type ColumnWidths = Readonly<Record<string, number>>

/** 每列装哪几块：一块一列，超出上限的并进最后一列 */
export function columnGroups<T>(items: readonly T[]): T[][] {
  const lone = items.length > COLUMNS_MAX ? COLUMNS_MAX - 1 : items.length
  const out = items.slice(0, lone).map((x) => [x])
  if (items.length > lone) out.push(items.slice(lone))
  return out
}

/** 各列的份数，平均值恒为 1（列宽记在这一列的第一块名下） */
export function columnShares(heads: readonly string[], widths: ColumnWidths | undefined): number[] {
  const raw = heads.map((id) => widths?.[id] ?? 1)
  const sum = raw.reduce((a, b) => a + b, 0)
  return raw.map((w) => (w * heads.length) / sum)
}

/** 拖第 `at` 条分隔线：只动它两边的两列，别的列不跟着挪 */
export function dragShares(shares: readonly number[], at: number, delta: number, min: number): number[] {
  const pair = (shares[at] ?? 0) + (shares[at + 1] ?? 0)
  const low = Math.min(min, pair / 2)
  const left = Math.min(pair - low, Math.max(low, (shares[at] ?? 0) + delta))
  return shares.map((s, i) => (i === at ? left : i === at + 1 ? pair - left : s))
}

/** 放不放得下：放不下就上下排 */
export const columnsStack = (width: number, count: number): boolean => width < count * COLUMN_MIN_PX

/** 读盘与写入共用的一道收：只留正数，三位小数；全是 1 份等于没设 */
export function canonicalWidths(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, number> = {}
  for (const [id, w] of Object.entries(raw)) {
    if (id !== '' && typeof w === 'number' && Number.isFinite(w) && w > 0) out[id] = Math.round(Math.min(COLUMNS_MAX, Math.max(0.05, w)) * 1000) / 1000
  }
  return Object.values(out).some((w) => w !== 1) ? out : undefined
}
