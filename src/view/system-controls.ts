/**
 * 原生窗口控件（macOS 交通灯／非 macOS titleBarOverlay 右上按键）在视口里占的矩形。
 *
 * 这些由系统画在网页之上：说明层（tooltip、备注 hover、提及提示）若落进这些区域，
 * 会被原生控件盖住。只在 Electron 宿主（`body[data-platform]`）有原生控件，
 * 浏览器里返回空数组；坐标与 `getBoundingClientRect()` 同一个页面坐标系。
 */
import type { PlaceRect } from './place.ts'

/** 顶栏以下不再有原生控件：避让区只到顶栏底边为止。 */
function titlebarBottom(): number {
  return document.getElementById('topbar')?.getBoundingClientRect().bottom ?? 0
}

/** 页面缩放补偿：mac 交通灯安全区是固定 DIP，页面坐标要乘回 zoom 倒数。 */
function pageZoomInverse(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--qua-page-zoom-inv')
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) && n > 0 ? n : 1
}

/**
 * 非 mac 的右上控件占宽：直接量壳声明的 `titlebar-area-*`，不猜平台语言/DPI。
 * 探测元素无交互、读一次即摘，不留在 DOM 里。
 */
function overlayRightInset(): number {
  const probe = document.createElement('div')
  probe.className = 'system-control-probe'
  document.body.appendChild(probe)
  const width = probe.getBoundingClientRect().width
  probe.remove()
  return Number.isFinite(width) && width > 0 ? width : 0
}

export function systemControlZones(): PlaceRect[] {
  const platform = document.body.dataset.platform
  if (!platform) return []
  const bottom = titlebarBottom()
  if (bottom <= 0) return []
  if (platform === 'darwin') {
    const right = 78 * pageZoomInverse()
    return [{ left: 0, top: 0, right, bottom }]
  }
  const inset = overlayRightInset()
  if (inset <= 0) return []
  const vw = window.innerWidth
  return [{ left: Math.max(0, vw - inset), top: 0, right: vw, bottom }]
}
