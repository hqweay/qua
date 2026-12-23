/** 页签条的摆法（本机状态）：顶部横排，或中心槽左侧竖排（可折成一列图标、可调宽） */
export interface TabBarPrefs {
  side: 'top' | 'left'
  collapsed: boolean
  width: number
}

export const TAB_RAIL_MIN = 160
export const TAB_RAIL_MAX = 360
export const DEFAULT_TAB_BAR: TabBarPrefs = { side: 'top', collapsed: false, width: 212 }

export function clampTabRailWidth(width: number): number {
  return Math.round(Math.min(TAB_RAIL_MAX, Math.max(TAB_RAIL_MIN, width)))
}

export function normalizeTabBar(raw: unknown): TabBarPrefs {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    side: o.side === 'left' ? 'left' : 'top',
    collapsed: o.collapsed === true,
    width: typeof o.width === 'number' && Number.isFinite(o.width) ? clampTabRailWidth(o.width) : DEFAULT_TAB_BAR.width,
  }
}
