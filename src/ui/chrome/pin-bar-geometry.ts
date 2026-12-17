/**
 * 顶栏入口条拖拽落点的纯几何：指针坐标 → 语义落点。
 *
 * 空白带和空段没有按钮可挂伪元素，命中区也不能只看图标按钮；这里只按 X 比较矩形，
 * DOM 包装负责量尺寸，测试直接喂几何就能覆盖按钮间隙、空白带与无按钮的段。
 */
import type { BarAlign, BarDropSpot } from '../../core/views/dock.ts'

export type PinAlign = BarAlign
export type PinDropSpot = BarDropSpot

export interface PinSpotItem {
  id: string
  align: PinAlign
  tray: boolean
  left: number
  right: number
  top: number
  bottom: number
}

export interface PinSpotGeometry {
  x: number
  y: number
  /** 左右两段的空白带（分界）；缺失时只认左段 */
  gap: { left: number; right: number } | null
  items: readonly PinSpotItem[]
  draggedKind?: 'cmd' | 'shortcut' | 'tray'
}

export function resolvePinDropSpot(g: PinSpotGeometry): PinDropSpot {
  for (const it of g.items) {
    if (g.draggedKind === 'tray' || !it.tray) continue
    if (g.x >= it.left && g.x <= it.right && g.y >= it.top && g.y <= it.bottom) {
      return { kind: 'into', trayId: it.id }
    }
  }
  const center = g.gap ? g.gap.left + (g.gap.right - g.gap.left) / 2 : null
  const align: PinAlign = center !== null && g.x > center ? 'right' : 'left'
  const ordered = g.items.filter((it) => it.align === align).sort((a, b) => a.left - b.left)
  let lastId: string | null = null
  for (const it of ordered) {
    if (g.x < it.left + (it.right - it.left) / 2) {
      return { kind: 'order', align, targetId: it.id, place: 'before' }
    }
    lastId = it.id
  }
  return { kind: 'order', align, targetId: lastId, place: 'after' }
}
