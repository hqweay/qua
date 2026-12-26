/**
 * 用户对某个面里绑定行的摆放：隐藏哪几行、按什么次序。
 *
 * 只存用户动过的面（`slash` / `menu`），身份是 `bindingIdOf`（命令＋参数）。
 * 未知 id 留给解析时忽略——插件停用、卸载或更新后，用户偏好不能变成报错源。
 */
export type RowSurface = 'slash' | 'menu'

export interface RowSurfacePrefs {
  hidden: string[]
  order: string[]
}

export type RowPrefs = Record<RowSurface, RowSurfacePrefs>

export const ROW_SURFACES: readonly RowSurface[] = ['slash', 'menu']

export const emptyRowPrefs = (): RowPrefs => ({
  slash: { hidden: [], order: [] },
  menu: { hidden: [], order: [] },
})

const stringList = (v: unknown): string[] => {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const x of v) {
    if (typeof x !== 'string' || x === '' || seen.has(x)) continue
    seen.add(x)
    out.push(x)
  }
  return out
}

export function normalizeRowPrefs(raw: unknown): RowPrefs {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const out = emptyRowPrefs()
  for (const surface of ROW_SURFACES) {
    const item = src[surface]
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const r = item as Record<string, unknown>
    out[surface] = { hidden: stringList(r.hidden), order: stringList(r.order) }
  }
  return out
}

export function withRowHidden(prefs: RowPrefs, surface: RowSurface, id: string, hidden: boolean): RowPrefs {
  const cur = prefs[surface].hidden.filter((x) => x !== id)
  return {
    ...prefs,
    [surface]: {
      hidden: hidden ? [...cur, id] : cur,
      order: [...prefs[surface].order],
    },
  }
}

export function withRowOrder(prefs: RowPrefs, surface: RowSurface, order: readonly string[]): RowPrefs {
  return {
    ...prefs,
    [surface]: {
      hidden: [...prefs[surface].hidden],
      order: stringList(order),
    },
  }
}

/** 按当前显示顺序排好的行里，把 id 在同组相邻行间移动一格后的 id 列表；没有可换的邻居返回 null */
export function moveRowOrder(rows: readonly { id: string; group: string }[], id: string, delta: -1 | 1): string[] | null {
  const at = rows.findIndex((r) => r.id === id)
  if (at < 0) return null
  const group = rows[at]!.group
  let to = -1
  for (let i = at + delta; i >= 0 && i < rows.length; i += delta) {
    if (rows[i]!.group === group) {
      to = i
      break
    }
  }
  if (to < 0) return null
  const order = rows.map((r) => r.id)
  ;[order[at], order[to]] = [order[to]!, order[at]!]
  return order
}
