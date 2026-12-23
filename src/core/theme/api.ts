/** 主题设置页的能力契约（纯类型）：`app/wiring/themes.ts` 实现，页面只消费。 */
import type { ThemeMode } from '../storage/prefs.ts'
import type { ThemeCssCost } from './css.ts'
import type { ThemeDefinition, ThemeIssue, ThemeVariant } from './definition.ts'
import type { ThemeColorToken } from './palette.ts'
import type { ThemeFallbackReason } from './resolve.ts'

export interface ThemeAppearance {
  themeId: string
  variant: ThemeVariant
  source: 'builtin' | 'added'
  fallback?: ThemeFallbackReason
  definition?: ThemeDefinition
}

export interface ThemeItem {
  id: string
  name: string
  variant: ThemeVariant
  /** 插件带来的：那个插件的名字。自己调的没有这一格 */
  plugin?: string
  /** 主题里写明的颜色（画缩略图） */
  colors: Partial<Record<ThemeColorToken, string>>
  /** 会拖慢软件的写法 */
  costs: readonly ThemeCssCost[]
}

export interface ThemeSnapshot {
  mode: ThemeMode
  /** 生效的亮／暗选择（设备覆盖 > 库默认 > 内置） */
  lightTheme: string
  darkTheme: string
  /** 库默认主题；本机没自己选过时生效 */
  libraryTheme: Partial<Record<ThemeVariant, string>>
  /** 本机自己选过吗；false ＝ 跟着库默认 */
  themeCustomized: Record<ThemeVariant, boolean>
  themes: readonly ThemeItem[]
  active: Omit<ThemeAppearance, 'definition'>
}

/** 编辑器打开／保存一份主题要的全部内容 */
export interface ThemeSource {
  id?: string
  name: string
  variant: ThemeVariant
  css: string
}

export type ThemeSaveResult = { ok: true; id: string; name: string } | { ok: false; issues: ThemeIssue[] }

export interface ThemeApi {
  snapshot(): ThemeSnapshot
  /** 取一份主题的内容（内置主题没有源，返回 null） */
  source(id: string): ThemeSource | null
  /** 存一份自己调的主题：带 `id` 覆盖那一份，不带就新建 */
  save(source: ThemeSource): ThemeSaveResult
  /** 删掉自己调的一份 */
  remove(id: string): void
  /** 分享文件里的主题都收进来，返回收了哪些 */
  importFile(bytes: Uint8Array): Promise<{ names: string[]; issues: readonly ThemeIssue[] }>
  /** 打成可以分享的主题插件 */
  exportFile(id: string): Uint8Array | null
  /** 编辑时整个界面跟着变；传 null 收掉 */
  draft(css: string | null): void
  subscribe(cb: () => void): () => void
}
