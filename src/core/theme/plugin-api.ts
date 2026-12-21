/**
 * 主题设置面/插件管理面的**能力契约**（纯类型，零实现、零 DOM）。
 * `app/wiring/themes.ts` 实现它，`ui/settings/settings-face.ts` 只消费它 ——
 * 与同步/AI 面板的接口同一条分层纪律：`ui` 不认识宿主机存储、偏好或 Worker。
 */
import type { ThemeOption } from '../infra/theme.ts'
import type { ThemeIssue, ThemeVariant } from './definition.ts'
import type { ThemeFallbackReason } from './resolve.ts'
import type { ThemeMode } from '../storage/prefs.ts'

export interface ThemeRuntimeError {
  code: string
  detail?: string
}

export interface ThemeRuntimeState {
  activeThemeId: string
  variant: ThemeVariant
  source: 'builtin' | 'plugin'
  fallback?: ThemeFallbackReason
  cssError?: ThemeRuntimeError
  jsStatus: 'off' | 'untrusted' | 'starting' | 'ready' | 'error'
  jsError?: ThemeRuntimeError
}

export interface ThemeAppearance {
  themeId: string
  variant: ThemeVariant
  source: 'builtin' | 'plugin'
  fallback?: ThemeFallbackReason
  definition?: import('./definition.ts').ThemeDefinition
}

export interface ThemePluginItem {
  id: string
  name: string
  variant: ThemeVariant
  version?: string
  description?: string
  author?: string
  sourceKey: string
  origin: 'folder' | 'browser'
  hasJs: boolean
  enabled: boolean
  /** 当前在亮色槽或暗色槽里被选中（且插件已启用） */
  selected: boolean
  jsTrusted: boolean
}

export interface BrokenThemePluginItem {
  sourceKey: string
  origin: 'folder' | 'browser'
  label: string
  name?: string
  id?: string
  issues: ThemeIssue[]
}

export interface ThemePluginSnapshot {
  hostKind: 'desktop' | 'browser'
  /** 宿主正在扫描插件目录/本机存储 */
  loading: boolean
  loadError?: ThemeIssue
  mode: ThemeMode
  /** 生效的亮/暗槽选择（设备覆盖 > 库默认 > 内置） */
  lightTheme: string
  darkTheme: string
  /** 库默认主题（库态）；本机未显式选择时生效 */
  libraryTheme: Partial<Record<'light' | 'dark', string>>
  /** 本机是否显式选过该槽主题（设备态）；false = 跟随库默认 */
  themeCustomized: { light: boolean; dark: boolean }
  lightOptions: ThemeOption[]
  darkOptions: ThemeOption[]
  plugins: ThemePluginItem[]
  broken: BrokenThemePluginItem[]
  active: ThemeRuntimeState
  jsTrust: Record<string, string>
  pluginsDisabled: Record<string, true>
}

export interface ThemeImportOutcome {
  ok: boolean
  id?: string
  name?: string
  issues?: ThemeIssue[]
}

/** 设置面消费的主题插件能力（装配层注入；组件自身不碰宿主机/偏好/Worker） */
export interface ThemePluginApi {
  snapshot(): ThemePluginSnapshot
  /** 从单文件分发包 `.qua-theme.json` 导入并安装（校验通过才写宿主存储） */
  importPluginFile(text: string): Promise<ThemeImportOutcome>
  /** 重新扫描/载入插件（桌面重读约定目录，浏览器重读本机存储） */
  reload(): Promise<boolean>
  /** 卸载插件（安装的或坏包均可按 id/sourceKey 移除） */
  uninstall(idOrSourceKey: string): Promise<boolean>
  /** 启用/停用插件（停用会从切换器移除；若正在使用则回退默认主题） */
  setEnabled(id: string, enabled: boolean): boolean
  /** 本机允许/撤销某插件 JS 的执行（按代码指纹记录；代码一改自动失效） */
  setJsTrust(id: string, trusted: boolean): boolean
  /** 桌面：打开约定插件目录；浏览器无此能力返回 false */
  reveal(): Promise<boolean>
  subscribe(cb: () => void): () => void
}
