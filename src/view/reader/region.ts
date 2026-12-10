/**
 * 区域框选的几何：页面上一段指针拖动 → 归一化矩形。
 *
 * 纯函数（不碰 DOM、不碰引擎）：反向拖、越界、零面积都在这里收口。
 * 坐标系与文本选区一致——相对**显示页**的父窗矩形，不是 PDF 点坐标；
 * 裁图与回跳高亮都按同一份归一化矩形走。
 */
import type { CiteRect } from '../../core/relations/cite.ts'

/** 页面在父窗里的盒子（`getBoundingClientRect()` 的形状，只用这四个数） */
export interface RegionPageBox {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 两个指针点 → 页内归一化矩形；拖得太小/页面没尺寸 ⇒ `null`。
 *
 * 结果保证 `x,y >= 0`、`w,h > 0`、`x+w / y+h <= 1`：模型侧只校验「有限、非零、
 * 非负」，越界不会报错，但画出来会溢页——夹取必须在这里做。
 */
export function regionRectOf(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  page: RegionPageBox,
  minPx = 8,
): CiteRect | null {
  if (!(page.width > 0) || !(page.height > 0)) return null
  const left = Math.max(page.left, Math.min(startX, endX))
  const top = Math.max(page.top, Math.min(startY, endY))
  const right = Math.min(page.left + page.width, Math.max(startX, endX))
  const bottom = Math.min(page.top + page.height, Math.max(startY, endY))
  const pxW = right - left
  const pxH = bottom - top
  if (pxW < minPx || pxH < minPx) return null
  return {
    x: (left - page.left) / page.width,
    y: (top - page.top) / page.height,
    w: pxW / page.width,
    h: pxH / page.height,
  }
}
