/**
 * 主题档位/主题目录/问题文案的**纯逻辑出口**（不碰 DOM；`darkQuery` 在非浏览器环境退化成默认值）。
 *
 * 三档（跟随系统 / 亮 / 暗）保留；颜色仍由 `styles.css` 的 `color-scheme` ＋ `light-dark()`
 * 与 tokens.css 里内置预设的 `--ui-*` 覆盖决定；JS 只记档位、选中的亮/暗主题 id，
 * 并写 `body[data-theme-preset]`/`body[data-theme-resolved]` 数据属性，不按主题切类。
 *
 * 主题目录 = 内置预设 ＋ 已启用的本机主题插件；插件包格式/校验在 `core/theme/plugin.ts`。
 */
import { t } from './msg.ts'
import { resolvedVariantOf } from '../theme/resolve.ts'
import type { ThemeIssue } from '../theme/definition.ts'

export type ThemeMode = 'system' | 'light' | 'dark'

/** 三档循环：跟随系统 → 亮 → 暗 → 跟随系统 */
const ORDER: ThemeMode[] = ['system', 'light', 'dark']

export function nextTheme(cur: ThemeMode): ThemeMode {
  return ORDER[(ORDER.indexOf(cur) + 1) % ORDER.length]!
}

/** 解析后的亮暗（用于诊断、文案与系统模式选槽；配色仍由 CSS 决定） */
export function resolveTheme(mode: ThemeMode, prefersDark: boolean): 'light' | 'dark' {
  return resolvedVariantOf(mode, prefersDark)
}

/**
 * 系统外观查询（一次创建，多处订阅）。
 * 非浏览器（单测）没有 window/matchMedia 时给一个永假的静态对象，纯逻辑仍可 import。
 */
export const darkQuery: MediaQueryList =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : ({ matches: false, media: '(prefers-color-scheme: dark)', addEventListener: () => {}, removeEventListener: () => {} } as unknown as MediaQueryList)

/** 主题不合格的原因 → 用户文案 */
export const themeIssueText = (issue: ThemeIssue): string => t(`ui.theme.issue.${issue.code}`)

export {
  BUILTIN_THEMES,
  DEFAULT_DARK_THEME_ID,
  DEFAULT_LIGHT_THEME_ID,
} from '../theme/builtin.ts'
export { builtinThemeOf, defaultThemeIdFor, isBuiltinThemeId } from '../theme/builtin.ts'
export {
  effectiveThemeSelection,
  resolveActiveTheme,
  resolvedVariantOf,
  selectedThemeIdOf,
} from '../theme/resolve.ts'
export type {
  ResolvedActiveTheme,
  ThemeFallbackReason,
  ThemePreferenceSource,
  ThemeSelection,
} from '../theme/resolve.ts'
export type { ThemeDefinition, ThemeVariant } from '../theme/definition.ts'
