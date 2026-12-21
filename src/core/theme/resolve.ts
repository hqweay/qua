/**
 * **主题选择解析**（纯函数，零 DOM）。
 *
 * 偏好里存三格：档位 `system|light|dark` ＋ 亮色槽主题 id ＋ 暗色槽主题 id。
 * 按档位/OS 定下变体，再从该变体的槽里选主题（内置预设或已启用的主题插件）；
 * 选中的是缺失/变体不符/损坏/停用的条目时回退该变体的默认内置主题，并带回原因。
 */
import type { ThemeMode } from '../storage/prefs.ts'
import { builtinThemeOf, defaultThemeIdFor, isBuiltinThemeId } from './builtin.ts'
import type { ThemeDefinition, ThemeVariant } from './definition.ts'

export interface ThemeSelection {
  mode: ThemeMode
  lightTheme: string
  darkTheme: string
}

export type ThemeFallbackReason = 'missing' | 'variant-mismatch' | 'invalid' | 'disabled'

export interface ResolvedActiveTheme {
  themeId: string
  variant: ThemeVariant
  source: 'builtin' | 'plugin'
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

/** `plugins` 只含**已启用且校验通过**的主题插件定义 */
export function resolveActiveTheme(
  selection: ThemeSelection,
  prefersDark: boolean,
  plugins: readonly ThemeDefinition[],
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
  const plugin = plugins.find((t) => t.id === chosen)
  if (!plugin) return fallbackDefault('missing')
  if (plugin.variant !== variant) return fallbackDefault('variant-mismatch')
  return { themeId: plugin.id, variant, source: 'plugin', definition: plugin }
}

/** 某个主题 id 当前是不是内置主题（设置面/诊断判断用） */
export function isBuiltinTheme(id: string): boolean {
  return isBuiltinThemeId(id)
}
