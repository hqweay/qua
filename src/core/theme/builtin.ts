/**
 * **内置主题预设目录**（纯元数据，零 DOM）。
 *
 * 预设的 token 覆盖住在 `styles/tokens.css` 的 token 段（`body[data-theme-preset='<id>']`）——
 * 颜色字面量仍然只有那一处；这里只声明「有哪些预设、亮还是暗、叫什么」。
 * 每个预设都是单一变体；亮/暗槽分别选一个，系统模式由 OS 亮暗决定取哪一槽。
 */
import type { MsgId } from '../infra/msg.ts'
import type { ThemeVariant } from './definition.ts'

export interface BuiltinTheme {
  id: string
  variant: ThemeVariant
  nameKey: MsgId
  descriptionKey: MsgId
}

export const DEFAULT_LIGHT_THEME_ID = 'qua-light'
export const DEFAULT_DARK_THEME_ID = 'qua-dark'

export const BUILTIN_THEMES: readonly BuiltinTheme[] = [
  {
    id: DEFAULT_LIGHT_THEME_ID,
    variant: 'light',
    nameKey: 'ui.theme.builtin.qua-light.name',
    descriptionKey: 'ui.theme.builtin.qua-light.desc',
  },
  {
    id: 'paper-light',
    variant: 'light',
    nameKey: 'ui.theme.builtin.paper-light.name',
    descriptionKey: 'ui.theme.builtin.paper-light.desc',
  },
  {
    id: 'mint-light',
    variant: 'light',
    nameKey: 'ui.theme.builtin.mint-light.name',
    descriptionKey: 'ui.theme.builtin.mint-light.desc',
  },
  {
    id: 'ocean-light',
    variant: 'light',
    nameKey: 'ui.theme.builtin.ocean-light.name',
    descriptionKey: 'ui.theme.builtin.ocean-light.desc',
  },
  {
    id: DEFAULT_DARK_THEME_ID,
    variant: 'dark',
    nameKey: 'ui.theme.builtin.qua-dark.name',
    descriptionKey: 'ui.theme.builtin.qua-dark.desc',
  },
  {
    id: 'midnight-dark',
    variant: 'dark',
    nameKey: 'ui.theme.builtin.midnight-dark.name',
    descriptionKey: 'ui.theme.builtin.midnight-dark.desc',
  },
  {
    id: 'ember-dark',
    variant: 'dark',
    nameKey: 'ui.theme.builtin.ember-dark.name',
    descriptionKey: 'ui.theme.builtin.ember-dark.desc',
  },
  {
    id: 'forest-dark',
    variant: 'dark',
    nameKey: 'ui.theme.builtin.forest-dark.name',
    descriptionKey: 'ui.theme.builtin.forest-dark.desc',
  },
]

const BY_ID = new Map(BUILTIN_THEMES.map((t) => [t.id, t]))

export function builtinThemeOf(id: string): BuiltinTheme | undefined {
  return BY_ID.get(id)
}

export function isBuiltinThemeId(id: string): boolean {
  return BY_ID.has(id)
}

export function builtinThemesOf(variant: ThemeVariant): readonly BuiltinTheme[] {
  return BUILTIN_THEMES.filter((t) => t.variant === variant)
}

export function defaultThemeIdFor(variant: ThemeVariant): string {
  return variant === 'light' ? DEFAULT_LIGHT_THEME_ID : DEFAULT_DARK_THEME_ID
}
