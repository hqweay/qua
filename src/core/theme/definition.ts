/**
 * **主题运行时定义**（纯数据，零 DOM / 零 I/O）。
 *
 * 主题插件包经 `plugin.ts` 校验后统一折成这个形状供运行时使用：
 *   · `id` 是插件身份（选择偏好、JS 信任指纹都按它记）；
 *   · `variant` 声明亮色还是暗色槽；
 *   · `css` 是已校验的静态 CSS，`js` 是可选沙箱脚本（可空）。
 */
export type { ThemeIssue, ThemeIssueCode } from './issues.ts'

export type ThemeVariant = 'light' | 'dark'

export interface ThemeDefinition {
  schema: 1
  id: string
  name: string
  variant: ThemeVariant
  description?: string
  author?: string
  css: string
  js?: string
}

export const THEME_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/

export function isThemeVariant(v: unknown): v is ThemeVariant {
  return v === 'light' || v === 'dark'
}

export function isThemeId(v: unknown): v is string {
  return typeof v === 'string' && THEME_ID_RE.test(v)
}

export function normalizeThemeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
}

/** JS 内容的稳定指纹（本机「信任过哪段 JS」按它记；代码一改即失效） */
export function themeJsFingerprint(js: string | undefined): string {
  const s = js ?? ''
  if (s === '') return ''
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= c + i
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}-${s.length.toString(16)}`
}

export function isThemeJsTrusted(theme: Pick<ThemeDefinition, 'id' | 'js'>, trust: Record<string, string>): boolean {
  const fp = themeJsFingerprint(theme.js)
  return fp !== '' && trust[theme.id] === fp
}
