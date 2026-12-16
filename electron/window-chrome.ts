/**
 * `qua:window-chrome` 的纯判据（不 import electron，node 单测能直接跑）。
 *
 * 送的是主题**档位**而不是解析后的亮暗：只有原样保留 `system`，主进程
 * `nativeTheme.themeSource` 才能继续跟随系统外观；坏值一律当作没送。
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
