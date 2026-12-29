/**
 * **HTML 小工具**的共享契约：语言名、装它的页面、能对应用说什么话。
 *
 * 它是代码块的一种语言（源在 `_code`），不新增块类型。代码可能来自别人的笔记或剪藏，
 * 所以：没点过「允许」不跑；跑也跑在单独的会话里，断网靠那个会话（`electron/widget.ts`），
 * 不靠在页面里删接口——页面里总有漏网的写法。
 */
import type { PanelTheme } from '../plugin/panel.ts'

export const HTML_BLOCK_LANG = 'qua-html'
export const WIDGET_SCHEME = 'qua-widget'
/** 不带 `persist:`：关掉应用就什么都不剩 */
export const WIDGET_PARTITION = 'qua-widget'
export const WIDGET_CHANNEL = 'widget'
export const WIDGET_MAX_SOURCE = 200_000

export const WIDGET_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

/** `:where` 零权重：小工具自己写的任何样式都盖得过 */
const BASE_CSS =
  ':where(html,body){margin:0;background:var(--ui-surface);color:var(--ui-text);font-family:var(--ui-font-body);font-size:var(--ui-fs-sm)}' +
  ':where(body){padding:var(--ui-gap-5)}' +
  ':where(button,input,select,textarea){font:inherit;color:inherit;background:var(--ui-surface);border:thin solid var(--ui-border);border-radius:var(--ui-radius-md);padding:var(--ui-gap-2) var(--ui-gap-4)}' +
  ':where(button){cursor:pointer}'

/** 外观跟着页面一起给，第一帧就是对的颜色 */
export function widgetPage(code: string, theme: PanelTheme, mode: 'run' | 'preview' = 'run'): string {
  const policy = mode === 'preview'
    ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`
    : ''
  const safe = (s: string): string => s.replace(/[<>{};]/g, '')
  const vars = Object.entries(theme.tokens).map(([k, v]) => `${safe(k)}:${safe(v)}`).join(';')
  return `<!doctype html><html><head><meta charset="utf-8">${policy}<style>:root{color-scheme:${safe(theme.scheme)};${vars}}${BASE_CSS}</style></head><body>${code}</body></html>`
}

export type WidgetMessage =
  | { type: 'call'; id: number; method: 'query' | 'open'; args: readonly unknown[] }
  | { type: 'size'; height: number }
  | { type: 'wheel'; dy: number }
  | { type: 'pong' }

/** 小工具说来的话一律当不可信：形状不对就当没听见 */
export function parseWidgetMessage(raw: unknown): WidgetMessage | null {
  if (raw === null || typeof raw !== 'object') return null
  const m = raw as Record<string, unknown>
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  if (m.type === 'pong') return { type: 'pong' }
  if (m.type === 'size' && num(m.height)) return { type: 'size', height: m.height }
  if (m.type === 'wheel' && num(m.dy)) return { type: 'wheel', dy: m.dy }
  if (m.type === 'call' && num(m.id) && (m.method === 'query' || m.method === 'open') && Array.isArray(m.args)) {
    return { type: 'call', id: m.id, method: m.method, args: m.args }
  }
  return null
}

export const WIDGET_MIN_H = 48
export const WIDGET_MAX_H = 1200
export const widgetHeight = (h: number): number => Math.min(WIDGET_MAX_H, Math.max(WIDGET_MIN_H, Math.ceil(h)))
