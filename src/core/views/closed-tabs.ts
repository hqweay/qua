/**
 * **最近关闭的页签**：一份按关闭时间倒序的名单（本机状态，跨重启保留）。
 *
 * 条目只记「去哪儿 ＋ 怎么摆」，不记文档：块可能在关掉之后被改名、移动或删除，
 * 重开时一律按 id 现取；`title`／`icon` 只供名单显示。
 * 同一个视图只留最近一次——页签本来就按视图去重，名单里出现两份只会重开到同一张。
 */
import { validSurfaceRef, type SurfaceRef } from './surface.ts'

export const CLOSED_TABS_MAX = 25

export type ClosedTabTarget =
  | { kind: 'block'; id: string; feed: boolean }
  | { kind: 'surface'; ref: SurfaceRef }

export interface ClosedTab {
  target: ClosedTabTarget
  /** 关闭时所在的库：设备状态跨库共用一份，别的库的块在这里打不开 */
  lib: string
  title: string
  icon: string
  /** 关闭前在条里的位置 */
  index: number
  at: number
  pinned?: true
  customTitle?: string
  /** 没有可见行时 blockId 为空，恢复时用 top 兜底。 */
  scroll?: { blockId: string; delta: number; top: number }
  /** 日记流关闭时视口所在的那一天：重开要先把窗口装到那天，锚点才在屏上 */
  anchorDate?: string
}

export function closedTabKey(entry: Pick<ClosedTab, 'target' | 'lib'>): string {
  const t = entry.target
  return t.kind === 'block'
    ? `${entry.lib}|${t.feed ? 'feed' : 'block'}:${t.id}`
    : t.ref.kind === 'derived'
      ? `${entry.lib}|derived:${t.ref.card}`
      : `${entry.lib}|utility:${t.ref.face}`
}

/** 记一批（`batch` 按页签条顺序）：最右边那张最后关，因此排在最前，连续恢复时从右往左回来 */
export function pushClosedTabs(list: readonly ClosedTab[], batch: readonly ClosedTab[]): ClosedTab[] {
  const seen = new Set<string>()
  const out: ClosedTab[] = []
  for (const entry of [...batch].reverse().concat(list)) {
    const key = closedTabKey(entry)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(entry)
    if (out.length === CLOSED_TABS_MAX) break
  }
  return out
}

export function dropClosedTab(list: readonly ClosedTab[], key: string): ClosedTab[] {
  return list.filter((entry) => closedTabKey(entry) !== key)
}

export function closedTabsOf(list: readonly ClosedTab[], lib: string): ClosedTab[] {
  return list.filter((entry) => entry.lib === lib)
}

/** 落盘形状归一：坏条目逐条丢弃，不拖累整份 */
export function normalizeClosedTabs(raw: unknown): ClosedTab[] {
  if (!Array.isArray(raw)) return []
  const out: ClosedTab[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const target = targetOf(o.target)
    if (!target) continue
    const scroll = scrollOf(o.scroll)
    out.push({
      target,
      lib: typeof o.lib === 'string' ? o.lib : '',
      title: typeof o.title === 'string' ? o.title : '',
      icon: typeof o.icon === 'string' ? o.icon : '',
      index: typeof o.index === 'number' && Number.isInteger(o.index) && o.index >= 0 ? o.index : 0,
      at: typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : 0,
      ...(o.pinned === true ? { pinned: true as const } : {}),
      ...(typeof o.customTitle === 'string' && o.customTitle !== '' ? { customTitle: o.customTitle } : {}),
      ...(scroll ? { scroll } : {}),
      ...(typeof o.anchorDate === 'string' && o.anchorDate !== '' ? { anchorDate: o.anchorDate } : {}),
    })
  }
  return pushClosedTabs(out, [])
}

function targetOf(raw: unknown): ClosedTabTarget | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (o.kind === 'block') {
    return typeof o.id === 'string' && o.id !== '' ? { kind: 'block', id: o.id, feed: o.feed === true } : null
  }
  if (o.kind !== 'surface' || !o.ref || typeof o.ref !== 'object') return null
  const r = o.ref as Record<string, unknown>
  const ref = validSurfaceRef({ kind: r.kind, id: r.kind === 'derived' ? r.card : r.face })
  return ref ? { kind: 'surface', ref } : null
}

function scrollOf(raw: unknown): ClosedTab['scroll'] | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  if (typeof o.blockId !== 'string' || !num(o.delta) || !num(o.top)) return null
  if (o.blockId === '' && (o.delta !== 0 || o.top <= 0)) return null
  return { blockId: o.blockId, delta: o.delta, top: o.top }
}
