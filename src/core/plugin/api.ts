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
}
