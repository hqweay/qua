/**
 * **主题选择解析**（纯函数，零 DOM）。
 *
 * 偏好里存三格：档位 `system|light|dark` ＋ 亮色槽主题 id ＋ 暗色槽主题 id。
 * 按档位/OS 定下变体，再从该变体的槽里选主题；选中的不在了或亮暗不符时，
 * 回退该变体的默认内置主题，并带回原因。
 */
import type { ThemeMode } from '../storage/prefs.ts'
import { builtinThemeOf, defaultThemeIdFor } from './builtin.ts'
import type { ThemeDefinition, ThemeVariant } from './definition.ts'

export interface ThemeSelection {
  mode: ThemeMode
  lightTheme: string
  darkTheme: string
}

export type ThemeFallbackReason = 'missing' | 'variant-mismatch'

export interface ResolvedActiveTheme {
  themeId: string
  variant: ThemeVariant
  source: 'builtin' | 'added'
  definition?: ThemeDefinition
  /** 原选中的主题不可用时回退到默认内置主题；没有回退则缺省 */
  fallback?: ThemeFallbackReason
}

/** 档位＋OS 偏好 → 这次该用亮还是暗 */
export function resolvedVariantOf(mode: ThemeMode, prefersDark: boolean): ThemeVariant {
  return mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode
}

export function selectedThemeIdOf(selection: Pick<ThemeSelection, 'lightTheme' | 'darkTheme'>, variant: ThemeVariant): string {
  return variant === 'light' ? selection.lightTheme : selection.darkTheme
}

/** 计算生效主题选择时的偏好子集：设备覆盖 > 库默认 > 本机原值（内置默认） */
export interface ThemePreferenceSource {
  theme: ThemeMode
  lightTheme: string
  darkTheme: string
  libraryTheme: Partial<Record<'light' | 'dark', string>>
  themeCustomized: { light: boolean; dark: boolean }
}

export function effectiveThemeSelection(p: ThemePreferenceSource): ThemeSelection {
  return {
    mode: p.theme,
    lightTheme: p.themeCustomized.light ? p.lightTheme : (p.libraryTheme.light ?? p.lightTheme),
    darkTheme: p.themeCustomized.dark ? p.darkTheme : (p.libraryTheme.dark ?? p.darkTheme),
  }
}

/** `added`＝内置之外此刻能用的（自己调的、插件带来的），都校验过 */
export function resolveActiveTheme(
  selection: ThemeSelection,
  prefersDark: boolean,
  added: readonly ThemeDefinition[],
): ResolvedActiveTheme {
  const variant = resolvedVariantOf(selection.mode, prefersDark)
  const chosen = selectedThemeIdOf(selection, variant)
  const fallbackDefault = (fallback: ThemeFallbackReason): ResolvedActiveTheme => ({
    themeId: defaultThemeIdFor(variant),
    variant,
    source: 'builtin',
    fallback,
  })
  if (chosen === '') return fallbackDefault('missing')

  const builtin = builtinThemeOf(chosen)
  if (builtin) {
    if (builtin.variant !== variant) return fallbackDefault('variant-mismatch')
    return { themeId: builtin.id, variant, source: 'builtin' }
  }
  const theme = added.find((t) => t.id === chosen)
  if (!theme) return fallbackDefault('missing')
  if (theme.variant !== variant) return fallbackDefault('variant-mismatch')
  return { themeId: theme.id, variant, source: 'added', definition: theme }
}
