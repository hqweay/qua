import type { PlaceRect } from './place.ts'

/** fixed 的 left、top 和 offsetWidth 属于浮层自身，锚点与指针来自页面视口。只在这里换算一次。 */
export function fixedSpace(box: HTMLElement, viewport = window) {
  const scale = box.currentCSSZoom || 1
  return {
    scale,
    vw: viewport.innerWidth / scale,
    vh: viewport.innerHeight / scale,
    rect: (r: PlaceRect) => ({
      left: r.left / scale,
      right: r.right / scale,
      top: r.top / scale,
      bottom: r.bottom / scale,
      width: (r.right - r.left) / scale,
      height: (r.bottom - r.top) / scale,
    }),
  }
}
