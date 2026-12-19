/**
 * `qua:window-chrome` 的纯判据（不 import electron，node 单测能直接跑）。
 *
 * 载荷同时回答两件事：
 *  · 主题档位原样保留 `system`／`light`／`dark`，主进程 `nativeTheme.themeSource`
 *    才能继续跟随系统外观；坏值一律当作没送；
 *  · 页面缩放用精确 zoomFactor 换算顶栏反向补偿的 CSS 变量，保持默认物理高与按钮尺寸。
 */
export type ChromeTheme = 'system' | 'light' | 'dark'

/** 封闭枚举校验：IPC 来自渲染层，非法档位不许写进 nativeTheme.themeSource */
export function parseChromeTheme(value: unknown): ChromeTheme | null {
  return value === 'system' || value === 'light' || value === 'dark' ? value : null
}

/** preload 的发送去重键：档位变了即使解析后的颜色相同也必须再送一次 */
export function chromePayloadKey(color: string, symbolColor: string, theme: ChromeTheme | null): string {
  return `${color}|${symbolColor}|${theme ?? ''}`
}

/** 网页顶栏与系统控件条同高（DIP）；必须与 `tokens.css` 的 `--ui-topbar-h` 同值 */
export const TITLEBAR_H = 42

/**
 * 原生 titleBarOverlay 背景透明（alpha 0）：Windows 右上角最小化/最大化/关闭按钮
 * 直接透出网页顶栏，随 data-theme/系统外观融合；符号颜色仍由主题顶栏文字色回送。
 */
export const TITLEBAR_OVERLAY_COLOR = 'rgba(0, 0, 0, 0)'

/** Electron `setZoomFactor` 允许的缩放范围（0.25–5.0） */
const MIN_ZOOM = 0.25
const MAX_ZOOM = 5

/** 把任意来源的 zoomFactor 收进有效范围；非法值按 100% 处理 */
export function normalizePageZoom(zoomFactor: unknown): number {
  return typeof zoomFactor === 'number' && Number.isFinite(zoomFactor) && zoomFactor > 0
    ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoomFactor))
    : 1
}

/**
 * 顶栏反向补偿用的两个无单位 CSS 变量值。
 *
 * 页面缩放只该改变正文：顶栏用 `zoom: 1/zoom` 抵消页面缩放、宽度与槽列按
 * `zoom` 换算回物理 DIP，控件条保持 `TITLEBAR_H`。100% 时两值都是 1。
 */
export function pageZoomCssVars(zoomFactor: unknown): { zoom: string; inverse: string } {
  const z = normalizePageZoom(zoomFactor)
  return { zoom: String(z), inverse: String(1 / z) }
}
