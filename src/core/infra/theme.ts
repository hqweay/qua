/**
 * 主题档位/主题目录/问题文案的**纯逻辑出口**（不碰 DOM；`darkQuery` 在非浏览器环境退化成默认值）。
 *
 * 三档（跟随系统 / 亮 / 暗）保留；颜色仍由 `styles.css` 的 `color-scheme` ＋ `light-dark()`
 * 与 tokens.css 里内置预设的 `--ui-*` 覆盖决定；JS 只记档位、选中的亮/暗主题 id，
 * 并写 `body[data-theme-preset]`/`body[data-theme-resolved]` 数据属性，不按主题切类。
 *
 * 主题目录 = 内置预设 ＋ 已启用的本机主题插件；插件包格式/校验在 `core/theme/plugin.ts`。
 */
import { t, type MsgId } from './msg.ts'
import { builtinThemeOf, builtinThemesOf } from '../theme/builtin.ts'
import { resolvedVariantOf } from '../theme/resolve.ts'
import { themeHasJs } from '../theme/sandbox.ts'
import type { ThemeDefinition, ThemeVariant } from '../theme/definition.ts'

export type ThemeMode = 'system' | 'light' | 'dark'

/** 三档循环：跟随系统 → 亮 → 暗 → 跟随系统 */
const ORDER: ThemeMode[] = ['system', 'light', 'dark']

export const THEME_MODE_LABEL: Record<ThemeMode, MsgId> = {
  system: 'ui.theme.mode.system',
  light: 'ui.theme.mode.light',
  dark: 'ui.theme.mode.dark',
}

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

/** 主题按钮的 tooltip 文案 */
export function themeButtonTitle(mode: ThemeMode): string {
  return t('ui.theme.title', { toggle: t('ui.theme.toggle'), mode: t(THEME_MODE_LABEL[mode]) })
}

/** 下拉/列表里的一项主题（内置项本地化名字；插件项来自插件 manifest） */
export interface ThemeOption {
  id: string
  name: string
  description: string
  variant: ThemeVariant
  source: 'builtin' | 'plugin'
  js: boolean
  css: boolean
  definition?: ThemeDefinition
}

/** 某一变体下的全部可选主题：内置在前、已启用插件在后（插件按名字排序） */
export function themeOptionsOf(variant: ThemeVariant, pluginThemes: readonly ThemeDefinition[]): ThemeOption[] {
  const out: ThemeOption[] = builtinThemesOf(variant).map((b) => ({
    id: b.id,
    name: t(b.nameKey),
    description: t(b.descriptionKey),
    variant: b.variant,
    source: 'builtin',
    js: false,
    css: true,
  }))
  const plugins = pluginThemes
    .filter((theme) => theme.variant === variant && !builtinThemeOf(theme.id))
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const theme of plugins) {
    out.push({
      id: theme.id,
      name: theme.name,
      description: theme.description ?? '',
      variant: theme.variant,
      source: 'plugin',
      js: themeHasJs(theme),
      css: theme.css.trim() !== '',
      definition: theme,
    })
  }
  return out
}

const THEME_ISSUE_MSG: Record<string, MsgId> = {
  'not-object': 'ui.theme.issue.not-object',
  schema: 'ui.theme.issue.schema',
  id: 'ui.theme.issue.id',
  'id-reserved': 'ui.theme.issue.id-reserved',
  'plugin-duplicate': 'ui.theme.issue.plugin-duplicate',
  name: 'ui.theme.issue.name',
  'name-too-long': 'ui.theme.issue.name-too-long',
  variant: 'ui.theme.issue.variant',
  version: 'ui.theme.issue.version',
  description: 'ui.theme.issue.description',
  'description-too-long': 'ui.theme.issue.description-too-long',
  author: 'ui.theme.issue.author',
  'author-too-long': 'ui.theme.issue.author-too-long',
  'css-not-string': 'ui.theme.issue.css-not-string',
  'js-not-string': 'ui.theme.issue.js-not-string',
  'css-too-long': 'ui.theme.issue.css-too-long',
  'css-nul': 'ui.theme.issue.css-nul',
  'css-style-close': 'ui.theme.issue.css-style-close',
  'css-at-import': 'ui.theme.issue.css-at-import',
  'css-external-url': 'ui.theme.issue.css-external-url',
  'css-expression': 'ui.theme.issue.css-expression',
  'css-behavior': 'ui.theme.issue.css-behavior',
  'css-script-url': 'ui.theme.issue.css-script-url',
  'css-escape': 'ui.theme.issue.css-escape',
  'css-unbalanced': 'ui.theme.issue.css-unbalanced',
  'js-too-long': 'ui.theme.issue.js-too-long',
  'js-nul': 'ui.theme.issue.js-nul',
  'js-unbalanced': 'ui.theme.issue.js-unbalanced',
  'js-import': 'ui.theme.issue.js-import',
  'manifest-missing': 'ui.theme.issue.manifest-missing',
  'manifest-json': 'ui.theme.issue.manifest-json',
  'manifest-too-large': 'ui.theme.issue.manifest-too-large',
  'plugin-read': 'ui.theme.issue.plugin-read',
  'plugin-parse': 'ui.theme.issue.plugin-parse',
  'bundle-kind': 'ui.theme.issue.bundle-kind',
  'bundle-schema': 'ui.theme.issue.bundle-schema',
  'plugin-install-failed': 'ui.theme.issue.plugin-install-failed',
  'plugin-remove-failed': 'ui.theme.issue.plugin-remove-failed',
  'not-found': 'ui.theme.issue.not-found',
  'js-timeout': 'ui.theme.issue.js-timeout',
  'js-worker': 'ui.theme.issue.js-worker',
  'js-build': 'ui.theme.issue.js-build',
  'js-runtime': 'ui.theme.issue.js-runtime',
  'js-protocol': 'ui.theme.issue.js-protocol',
  'js-invalid-token': 'ui.theme.issue.js-invalid-token',
  'js-invalid-css': 'ui.theme.issue.js-invalid-css',
  'js-error': 'ui.theme.issue.js-error',
}

const DETAIL_ISSUES = new Set([
  'js-runtime',
  'js-error',
  'js-worker',
  'js-protocol',
  'js-invalid-token',
  'js-invalid-css',
  'plugin-read',
])

/** 主题校验/运行/安装错误码 → 用户文案（统一出口；未知码退回「未知错误」） */
export function themeIssueText(issue: { code: string; detail?: string }): string {
  const key = THEME_ISSUE_MSG[issue.code] ?? 'ui.theme.issue.unknown'
  const base = t(key)
  return DETAIL_ISSUES.has(issue.code) && issue.detail !== undefined && issue.detail !== ''
    ? `${base} (${issue.detail})`
    : base
}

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
