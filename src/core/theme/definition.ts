/**
 * **一套主题**：名字、亮暗、一段 CSS。只有颜色和样式，没有代码。
 *
 * 三个来源，同一个形状：内置预设（`builtin.ts`，配色在 `tokens.css`）、自己调的（库里，
 * `custom.ts`，跟着库同步）、插件带来的（`plugin.json` 的 `themes`，只在这台机器上）。
 */
export type { ThemeIssue, ThemeIssueCode } from './issues.ts'

export type ThemeVariant = 'light' | 'dark'

export interface ThemeDefinition {
  id: string
  name: string
  variant: ThemeVariant
  css: string
  /** 插件带来的：那个插件的名字 */
  plugin?: string
}

/** 够放「插件 id--主题 id」 */
export const THEME_ID_RE = /^[a-z0-9][a-z0-9-]{1,127}$/

export function isThemeVariant(v: unknown): v is ThemeVariant {
  return v === 'light' || v === 'dark'
}

export function isThemeId(v: unknown): v is string {
  return typeof v === 'string' && THEME_ID_RE.test(v)
}

export function normalizeThemeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
}
