/** 插件管理面的能力契约（纯类型）：`app/wiring/plugins.ts` 实现，设置页只消费。 */
import type { BrokenPlugin, PluginManifest } from './manifest.ts'

export interface PluginItem {
  key: string
  manifest: PluginManifest
  /**
   * `off` 没启用；`changed` 启用过，但文件变了，要重新确认；
   * `starting`／`on` 正在跑；`error` 跑挂了（`error` 里是原因）
   */
  state: 'off' | 'changed' | 'starting' | 'on' | 'error'
  error?: string
  settings: Record<string, string | number | boolean>
  /** 有要运行的东西（脚本或面板）；只带主题的没有开关 */
  runs: boolean
  /** 自己在改的：存盘就生效 */
  dev: boolean
}

export interface PluginSnapshot {
  loading: boolean
  plugins: readonly PluginItem[]
  broken: readonly BrokenPlugin[]
}

export type PluginRowKind = 'slash' | 'menu'

/** 插件登记的一个菜单/斜杠行（管理面用；隐藏行也在列表里，方便重新打开） */
export interface PluginRowItem {
  id: string
  kind: PluginRowKind
  /** 插件文件夹名（`PluginItem.key`） */
  plugin: string
  title: string
  group: string
  hidden: boolean
}

export type PluginLogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug'

/** 最近一条运行输出：Worker 或面板的 console/错误，只留在本机内存里 */
export interface PluginLogEntry {
  source: 'worker' | 'panel'
  level: PluginLogLevel
  text: string
}

export type PluginInstallResult = { ok: true; id: string } | { ok: false; reason: string; id?: string }

export interface PluginAdminApi {
  snapshot(): PluginSnapshot
  /** 装一个 zip 包；同名已装时返回 `exists`，确认后带 `replace` 再来一次 */
  install(zip: Uint8Array, replace?: boolean): Promise<PluginInstallResult>
  /** 从模板建一个新插件：放进插件文件夹、换成没用过的 id、直接打开；以后存盘就生效 */
  create(): Promise<PluginInstallResult>
  setEnabled(key: string, on: boolean): void
  uninstall(key: string): Promise<boolean>
  setSetting(key: string, name: string, value: string | number | boolean): void
  reload(): Promise<void>
  reveal(): Promise<boolean>
  subscribe(cb: () => void): () => void
  /** 运行中的插件登记的斜杠/右键菜单行，按当前生效次序（含隐藏行） */
  rows(): readonly PluginRowItem[]
  setRowHidden(kind: PluginRowKind, id: string, hidden: boolean): void
  /** 在同一分组内移动一行：delta = -1 上移，+1 下移；越界不动 */
  moveRow(kind: PluginRowKind, id: string, delta: -1 | 1): void
  /** 该插件最近一轮运行的输出（最多几十条；停用后保留到下次启动） */
  logs(key: string): readonly PluginLogEntry[]
}
