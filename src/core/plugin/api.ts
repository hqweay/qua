/** 插件管理面的能力契约（纯类型）：`app/wiring/plugins.ts` 实现，设置页只消费。 */
import type { BrokenPlugin, PluginManifest, PluginSource } from './manifest.ts'
import type { MarketRelease, MarketRepo, PermissionDiff } from './market.ts'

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
  /** 从市集装的：出处（仓库、tag、资产 sha256）；手工/本地装的没有 */
  source?: PluginSource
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

/** 市集仓库详情（Release ＋ 发布版清单）算出来的待确认安装计划；确认之前不下载 */
export interface PluginInstallPlan {
  repo: MarketRepo
  release: MarketRelease
  /** 发布 tag 上的根 `plugin.json` 解析结果（读不到／不合法时没有） */
  manifest?: PluginManifest
  /** 清单读不到／不合法的原因码；有它时确认框说明「权限以内里安装的为准」 */
  manifestIssue?: string
  /** 已装的同 id 插件（坏包也算占着这个 id） */
  installed?: { key: string; version: string; source?: PluginSource }
  /** 与已装同 id 插件来自同一个 GitHub 仓库（数字 id 相同） */
  sameSource: boolean
  /** 相对已装清单的权限与联网名单差（有已装清单时才有） */
  diff?: PermissionDiff
}

export type MarketPlanResult = { ok: true; plan: PluginInstallPlan } | { ok: false; reason: string }

export interface MarketSearchState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  repos: readonly MarketRepo[]
  fetchedAt?: number
  /** 本次显示的是过期缓存（刷新失败/限流时的退路） */
  stale?: boolean
  error?: string
}

export interface MarketUpdate {
  key: string
  repo: MarketRepo
  version: string
  tag: string
  notes?: string
  manifest?: PluginManifest
  diff?: PermissionDiff
}

export interface MarketUpdateState {
  status: 'idle' | 'loading' | 'ready'
  updates: Readonly<Record<string, MarketUpdate>>
  error?: string
}

/** 市集：查列表、算安装计划（不下载）、确认后下载安装、给已装插件查更新 */
export interface PluginMarketApi {
  search(force?: boolean): Promise<MarketSearchState>
  plan(input: string): Promise<MarketPlanResult>
  install(plan: PluginInstallPlan): Promise<PluginInstallResult>
  checkUpdates(force?: boolean): Promise<MarketUpdateState>
}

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
  /** 插件市集（GitHub）；没有桌面网络桥时调用会得到失败回执，不抛 */
  market: PluginMarketApi
}
