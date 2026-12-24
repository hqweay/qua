/**
 * **设置面**（工具面）：偏好与键位在中心的一次露面。
 *
 * 两条口径：
 *   · **设置面不拥有数据**：主题走既有命令、键位覆盖写在设备偏好里（`prefs.keys`），
 *     这里只画与收手势——写路径全部经装配层给的回调，组件自己不落盘、不碰绑定表；
 *   · **一行一件事**：快捷键行读成「命令名 …… 键位」，改键位＝点键位、按新的。
 *     捕获期间整份按键归这一行（Esc 取消），别的命令不能被半路触发。
 */
import '../../styles/settings-mcp.css'
import {
  eventKeyId,
  keyLabel,
  keymapSettingsRows,
  keyOwnerOf,
  matchKeySettingsRow,
  validateUserKey,
} from '../../core/infra/bindings.ts'
import { DEFAULT_BOSS_KEY, validateBossKey } from '../../core/infra/boss-key.ts'
import { getLocale, t, type MsgId } from '../../core/infra/msg.ts'
import { datePatternIssue } from '../../core/infra/date-pattern.ts'
import { machineMcpUrl } from '../../core/api/addressing.ts'
import { journalDateLabelWith, todayISO } from '../../core/identity/journal.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import type { SettingsSection } from '../../core/views/surface.ts'
import { themeIssueText } from '../../core/infra/theme.ts'
import type { ThemeIssue, ThemeVariant } from '../../core/theme/definition.ts'
import type { ThemePluginApi, ThemePluginSnapshot } from '../../core/theme/plugin-api.ts'
import type { SnippetApi } from '../../core/snippets/api.ts'
import type { CalendarDisplayPrefs, CalendarWeekStart } from '../../core/infra/calendar-display.ts'
import type { LanAccessInfo } from '../../core/kernel/lan.ts'

/** 同步配置面板的最小接口（`SyncConfigPanel` 结构上满足；设置面不认识它的内部） */
export interface SettingsSyncPanel {
  readonly root: HTMLElement
  render: () => void
  refresh: () => Promise<void>
  dispose: () => void
}

/** AI 配置面板的最小接口（`AiConfigPanel` 结构上满足；同上） */
export type SettingsAiPanel = SettingsSyncPanel

/**
 * 面只消费的**两格偏好**（结构最小依赖：不 import 偏好层——组件不认识落盘形状，
 * 装配层给什么就是什么，主题三档与键位覆盖在这里就是全部）。
 */
interface SettingsPrefs {
  theme: 'system' | 'light' | 'dark'
  /** 界面语言（设备态）；null = 跟系统 */
  locale: 'zh' | 'en' | null
  /** 日记日期写法（设备态）；空串 = 跟随界面语言 */
  journalDateFormat: string
  /** 日历显示偏好（设备态） */
  calendar: CalendarDisplayPrefs
  /** 块下属性区的密度档 */
  propsDensity: 'summary' | 'list'
  /** Enter 拆块风格（设备态）：默认档 */
  enterStyle: 'roam' | 'logseq'
  /** 新导入静态图片压成 AVIF（设备态） */
  imageAvif: boolean
  /** 粘贴链接时自动获取网页标题（设备态） */
  linkTitleOnPaste: boolean
  /** 链接前显示站点图标（设备态） */
  linkFavicons: boolean
  /** 关闭最后一个窗口时隐藏到系统托盘驻留（设备态；默认关） */
  backgroundResident: boolean
  /** 右下角调试入口与状态诊断浮窗（设备态；默认关） */
  debugOverlay: boolean
  keys: Record<string, string | null>
  /** 自动化投影的键位覆盖（库态）；按行的派生归属读写 */
  libraryKeys: Record<string, string | null>
  /** 打开关于页时是否自动检查更新（设备态） */
  updatesAuto: boolean
  /** 老板键（设备态，canonical 键形） */
  bossKey: string
}

/** 「关于」页要的更新事实（与主进程 updater 的快照同形；面只读） */
export interface SettingsUpdateStatus {
  current: string
  platform: string
  arch: string
  state: 'idle' | 'checking' | 'uptodate' | 'available' | 'downloading' | 'ready' | 'unavailable'
  next?: string
  /** 这一版的发布说明（点击状态行时在页内展开） */
  notes?: string
  percent?: number
  checkedAt?: number
  error?: string
  /** 失败类型：限流要单独说，别把「等一会儿」说成「连不上」 */
  reason?: 'rate-limited' | 'network' | 'bad-payload' | 'no-release'
}

/** 本机接口的事实（主进程回执同形；面只读） */
export interface SettingsApiInfo {
  port: number
  running: boolean
  token: string | null
  /** 本窗口所属库（主进程按 sender 查；有则 MCP 端点 URL 带 `?library=<id>`） */
  libraryId?: string
}

/** 本机接口桥（装配层给；web 宿主没有就不画令牌行） */
export interface SettingsApiBridge {
  info: () => Promise<SettingsApiInfo | null>
  rotate: () => Promise<SettingsApiInfo | null>
}

/** 更新桥（装配层给；web 演示版没有更新，不传就不画检查按钮） */
export interface SettingsUpdatesBridge {
  /** 静默拉状态（`force` 绕过 5 小时缓存）；不弹框 */
  status: (force: boolean) => Promise<SettingsUpdateStatus>
  /** 用户主动检查；结果与下载/安装询问仍走原生框 */
  check: () => Promise<SettingsUpdateStatus>
}

export interface SettingsLanBridge {
  info(): Promise<LanAccessInfo | null>
  setEnabled(enabled: boolean): Promise<LanAccessInfo | null>
}

export interface SettingsFaceDeps {
  /** 现在的偏好（**活引用**：显示用现读，装配层写完不通知——面自己在动作后重画） */
  prefs: () => SettingsPrefs
  /** 应用身份：关于页在更新状态回来之前也要有东西可画 */
  identity: { version: string; platform: string; arch?: string }
  /** 更新桥（可选：没有就不画「检查更新」） */
  updates?: SettingsUpdatesBridge
  /** 本机接口桥（可选：没有就不画端点与令牌行） */
  api?: SettingsApiBridge
  /** 局域网访问桥（可选：只有桌面壳有） */
  lan?: SettingsLanBridge
  /** 写「运行期间自动检查更新」（设备态；装配层落盘并启停主进程定时器） */
  patchUpdatesAuto: (auto: boolean) => void
  /** 写「Enter 拆块风格」（设备态；装配层落盘，下次 Enter 生效） */
  patchEnterStyle: (style: 'roam' | 'logseq') => void
  /** 写「新导入静态图片压成 AVIF」（设备态；装配层落盘，下次导入生效） */
  patchImageAvif: (on: boolean) => void
  /** 写「粘贴链接时自动获取网页标题」（设备态；装配层落盘，下次粘贴生效） */
  patchLinkTitleOnPaste: (on: boolean) => void
  /** 写「在链接前显示站点图标」（设备态；装配层落盘并立即重扫当前链接） */
  patchLinkFavicons: (on: boolean) => void
  /** 写「关闭最后一个窗口时隐藏到系统托盘」（设备态；装配层经主进程建/收托盘，失败保留原值并 toast）；网页版不传 */
  patchBackgroundResident?: (on: boolean) => Promise<boolean>
  /** 写「调试浮窗」（设备态；装配层现开关右下角调试入口与状态角标并落盘） */
  patchDebugOverlay: (on: boolean) => void
  /** 把当前槽的主题设为库默认（库态；跟库同步，本机未覆盖时生效） */
  setLibraryThemeDefault?: (variant: 'light' | 'dark', themeId: string) => void
  /** 本机放弃显式覆盖，改回跟随库默认主题 */
  followLibraryTheme?: (variant: 'light' | 'dark') => void
  /** 关于页显示了一个没看过的版本：清掉顶栏红点（设备态） */
  markUpdateSeen?: (version: string) => void
  /** 命令面（主题直选走既有命令） */
  invoke: (name: string, args: Record<string, unknown>) => void
  /** 打开快捷键区前重建动作表（自动化可能新建/改名/删掉）；装配层给 */
  refreshKeyActions?: () => void
  /** 写键位覆盖（装配层：进对应那份偏好、注入绑定层、落盘；整表替换）；scope 派生自行的归属 */
  patchKeys: (scope: 'device' | 'library', next: Record<string, string | null>) => void
  /** 校验不过给一句实话（保留键／裸键／占用冲突） */
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  /** 写日记日期写法（设备态；装配层落盘并把屏幕上现存的日期投影重画一遍） */
  patchJournalDateFormat: (pattern: string) => void
  /** 写日历显示偏好（设备态；装配层同步模块级投影并刷新日历面） */
  patchCalendarDisplay: (patch: Partial<CalendarDisplayPrefs>) => void
  /** 写老板键（设备态；装配层让主进程注册 globalShortcut，失败保留旧键并 toast）；网页版不传 */
  patchBossKey?: (key: string) => Promise<boolean>
  /** 当前老板键注册失败？（主进程回执状态；设置面标出未生效） */
  bossKeyRegisterFailed?: () => boolean
  /** 造一份同步配置面板（装配层给；没有就不画同步节） */
  createSyncPanel?: () => SettingsSyncPanel
  /** 造一份 AI 配置面板（装配层给；没有就不画 AI 页） */
  createAiPanel?: () => SettingsAiPanel
  /** 主题插件（装配层给：插件注册/启停/卸载/载入、JS 运行态；面不碰宿主机/存储/Worker） */
  themePlugins?: ThemePluginApi
  /** 本机代码片段（设置入口展示摘要；实际操作走共享管理器弹窗） */
  snippets?: SnippetApi
  /** 打开共享代码片段管理器弹窗（装配层注入，设置面不持有实例） */
  openSnippets?: () => void
}

const TABS: readonly { tab: SettingsSection; label: MsgId; icon: IconName; group: 0 | 1 }[] = [
  { tab: 'interface', label: 'ui.settings.tab.interface', icon: 'sliders-horizontal', group: 0 },
  { tab: 'calendar', label: 'ui.settings.tab.calendar', icon: 'calendar', group: 0 },
  { tab: 'snippets', label: 'ui.settings.tab.snippets', icon: 'braces', group: 0 },
  { tab: 'keys', label: 'ui.settings.tab.keys', icon: 'keyboard', group: 0 },
  { tab: 'ai', label: 'ui.settings.tab.aiAssistant', icon: 'sparkles', group: 0 },
  { tab: 'sync', label: 'ui.settings.tab.sync', icon: 'cloud-sync', group: 1 },
  { tab: 'api', label: 'ui.settings.tab.api', icon: 'terminal', group: 1 },
  { tab: 'about', label: 'ui.settings.tab.about', icon: 'info', group: 1 },
]

/** 关于页的来源链接（应用事实，不随库走） */
const REPO_URL = 'https://github.com/hqweay/qua'
const RELEASES_URL = `${REPO_URL}/releases`
const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`

const THEME_MODES: readonly { mode: 'system' | 'light' | 'dark'; label: MsgId }[] = [
  { mode: 'system', label: 'ui.theme.mode.system' },
  { mode: 'light', label: 'ui.theme.mode.light' },
  { mode: 'dark', label: 'ui.theme.mode.dark' },
]

/** 一周起始三档（标签走字典：`ui.settings.calendarWeekStart.*`） */
const CALENDAR_WEEK_STARTS: readonly { value: CalendarWeekStart; label: MsgId }[] = [
  { value: 'auto', label: 'ui.settings.calendarWeekStart.auto' },
  { value: 'mon', label: 'ui.settings.calendarWeekStart.mon' },
  { value: 'sun', label: 'ui.settings.calendarWeekStart.sun' },
]

/** 块下属性密度的两档（标签走字典：`ui.props.density.*`） */
const DENSITIES: readonly { density: 'summary' | 'list'; label: MsgId }[] = [
  { density: 'summary', label: 'ui.props.density.summary' },
  { density: 'list', label: 'ui.props.density.list' },
]

export class SettingsFace {
  readonly root: HTMLElement
  private readonly deps: SettingsFaceDeps
  /** 正在捕获新键的行（同一时刻至多一行）；Esc 或失焦取消 */
  private capturingId: string | null = null
  /** 老板键的捕获/冲突确认（与命令键位分开：它的合法性判据与冲突口径不同） */
  private capturingBoss = false
  private confirmBossConflict: string | null = null
  /** 快捷键页检索词：活在这一台面内（面关即弃），切页回来还在 */
  private keysQuery = ''
  /** 深链进来的目标行：画一次高亮＋滚动后即消费（见 bodyKeys 的 paintList） */
  private keysHighlightId: string | null = null
  /** 深链落页后把焦点交给检索框一次（等输入框进文档再聚焦） */
  private keysFocusPending = false
  /** 捕获冲突时已提示过的占用者（再按一遍才确认）；换行或取消即作废 */
  private confirmConflict: string | null = null
  private readonly isMac = /Mac|iPhone|iPad/.test(navigator.platform)
  /** 当前页：默认「界面」（最常用、最短的一页） */
  private activeTab: SettingsSection = 'interface'
  /** 左侧导航 tablist（紧凑容器下横排滚动）；身体是唯一滚动区 */
  private readonly tabsEl: HTMLElement
  private readonly bodyEl: HTMLElement
  private readonly tabButtons = new Map<SettingsSection, HTMLButtonElement>()
  /** 同步配置面板：只在「同步」页活着；离开就收（恢复码不留在离开后的页里） */
  private syncPanel: SettingsSyncPanel | null = null
  /** AI 配置面板：同上，只在「AI」页活着 */
  private aiPanel: SettingsAiPanel | null = null
  /** 关于页的异步状态：换页/重建时用 token 丢弃过期回复 */
  /** 本机接口页在途读的序号（离开页面后旧回执不许往已换掉的身体里画） */
  private apiSeq = 0
  private lanSeq = 0
  /** MCP 配置复制按钮的「已复制」复位定时器（切页/重画/销毁都要收） */
  private apiMcpCopyTimer: number | null = null
  private aboutToken = 0
  private aboutBusy = false
  /** 更新桥调用失败过：不能让「没查成」读成「还没查」 */
  private aboutFailed = false
  private aboutStatus: SettingsUpdateStatus | null = null
  private aboutStatusEl: HTMLElement | null = null
  private aboutBtnEl: HTMLButtonElement | null = null
  private aboutNotesEl: HTMLElement | null = null
  /** 「查看更新说明」带过来的意图：说明一到就展开一次（随后清掉） */
  private wantNotesOpen = false
  /** 最近一次载入/卸载失败的错误（就地显示；成功后清空） */
  private themePluginErrors: ThemeIssue[] = []
  private themePluginsUnsub: (() => void) | null = null
  /** 上一次渲染时控制器是否仍在加载（初次扫描完成要补画下拉选项） */
  private themePluginsWasLoading = false
  /** 插件列表签名：只在不相关运行态变化（如 JS ready/error）时避免重建插件列表 */
  private themePluginsSig = ''

  constructor(deps: SettingsFaceDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'settings-face'
    const shell = document.createElement('div')
    shell.className = 'settings-shell'
    const nav = document.createElement('nav')
    nav.className = 'settings-nav'
    const head = document.createElement('div')
    head.className = 'settings-nav-head'
    const title = document.createElement('div')
    title.className = 'settings-nav-title'
    title.textContent = t('ui.surface.settings')
    head.append(title)
    this.tabsEl = document.createElement('div')
    this.tabsEl.className = 'settings-tabs'
    this.tabsEl.setAttribute('role', 'tablist')
    this.tabsEl.setAttribute('aria-orientation', 'vertical')
    this.tabsEl.addEventListener('keydown', (e) => this.onTabsKeydown(e))
    nav.append(head, this.tabsEl)
    this.bodyEl = document.createElement('div')
    this.bodyEl.className = 'settings-body'
    this.bodyEl.setAttribute('role', 'tabpanel')
    shell.append(nav, this.bodyEl)
    this.root.append(shell)
    this.renderTabs()
    this.themePluginsUnsub = deps.themePlugins?.subscribe(() => this.onThemePluginsChange()) ?? null
  }

  mount(host: HTMLElement): void {
    host.replaceChildren(this.root)
    this.render()
  }

  /**
   * 命令带页名进来时用（同步入口落「连接」页）；面没挂着也只是记下页名。
   * `expandNotes` ＝ 进来就把发布说明展开（「查看更新说明」这条入口用），
   * 不再让用户落到关于页后自己再点一次状态行。
   */
  openSection(
    tab: SettingsSection,
    opts?: { expandNotes?: boolean; keysQuery?: string; keysActionId?: string },
  ): void {
    this.leavePanels(tab)
    this.activeTab = tab
    this.capturingBoss = false
    this.confirmBossConflict = null
    this.wantNotesOpen = opts?.expandNotes === true
    // 深链意图（自动化卡键位格）：查询词预填、目标行高亮；焦点落在检索框，落页即可直接搜/改词
    if (opts?.keysQuery !== undefined) this.keysQuery = opts.keysQuery
    if (opts?.keysQuery !== undefined || opts?.keysActionId) this.keysFocusPending = true
    if (opts?.keysActionId) {
      this.keysHighlightId = opts.keysActionId
      this.capturingId = null
      this.confirmConflict = null
    }
    if (this.root.isConnected) this.render()
    this.bodyEl.scrollTop = 0
  }

  dispose(): void {
    this.capturingId = null
    this.confirmConflict = null
    this.keysFocusPending = false
    this.capturingBoss = false
    this.confirmBossConflict = null
    this.themePluginsUnsub?.()
    this.themePluginsUnsub = null
    this.themePluginErrors = []
    this.themePluginsSig = ''
    this.syncPanel?.dispose()
    this.syncPanel = null
    this.aiPanel?.dispose()
    this.aiPanel = null
    this.clearApiMcpCopyTimer()
    // 关于页的异步回复到此作废（面已经拆了，不能再往里画）
    this.aboutToken += 1
    this.aboutBusy = false
    this.aboutStatusEl = null
    this.aboutBtnEl = null
    this.aboutNotesEl = null
    this.wantNotesOpen = false
    this.tabButtons.clear()
    this.root.replaceChildren()
  }

  render(): void {
    this.renderTabs()
    this.renderBody()
  }

  private renderTabs(): void {
    if (this.tabButtons.size === 0) {
      this.tabsEl.replaceChildren()
      let groupEl: HTMLElement | null = null
      let currentGroup: number | null = null
      for (const def of TABS) {
        if (currentGroup !== def.group) {
          if (groupEl) {
            const sep = document.createElement('div')
            sep.className = 'settings-nav-sep'
            sep.setAttribute('role', 'presentation')
            this.tabsEl.append(sep)
          }
          groupEl = document.createElement('div')
          groupEl.className = 'settings-nav-group'
          groupEl.setAttribute('role', 'presentation')
          this.tabsEl.append(groupEl)
          currentGroup = def.group
        }
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'settings-tab'
        b.dataset.settingsTab = def.tab
        b.setAttribute('role', 'tab')
        const iconEl = document.createElement('span')
        iconEl.className = 'settings-tab-icon'
        renderIcon(iconEl, `lucide:${def.icon}`, def.icon, 'sm')
        const labelEl = document.createElement('span')
        labelEl.className = 'settings-tab-label ui-ellipsis'
        labelEl.textContent = t(def.label)
        b.append(iconEl, labelEl)
        b.addEventListener('click', () => this.selectTab(def.tab))
        groupEl!.append(b)
        this.tabButtons.set(def.tab, b)
      }
    }
    this.paintTabs()
  }

  private paintTabs(): void {
    for (const [tab, b] of this.tabButtons) {
      const on = tab === this.activeTab
      if (on) b.dataset.on = '1'
      else delete b.dataset.on
      b.setAttribute('aria-selected', String(on))
      b.tabIndex = on ? 0 : -1
    }
    const active = TABS.find((def) => def.tab === this.activeTab)
    if (active) this.bodyEl.setAttribute('aria-label', t(active.label))
  }

  private onTabsKeydown(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const order = TABS.map((def) => def.tab)
    const current = order.indexOf(this.activeTab)
    let next = -1
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (current + 1) % order.length
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = (current - 1 + order.length) % order.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = order.length - 1
    else return
    e.preventDefault()
    const tab = order[next]
    if (tab !== this.activeTab) this.selectTab(tab)
    this.tabButtons.get(tab)?.focus()
  }

  private selectTab(tab: SettingsSection): void {
    if (tab === this.activeTab) return
    this.leavePanels(tab)
    this.activeTab = tab
    this.capturingBoss = false
    this.confirmBossConflict = null
    // 只换身体：导航按钮原地更新，焦点不因切页丢掉
    this.paintTabs()
    this.renderBody()
    this.bodyEl.scrollTop = 0
  }

  /**
   * 离开某页就收掉那一页的**有状态面板**：同步页的恢复码与解锁输入、
   * AI 页正在填的密钥，都不跟着页带走。
   */
  private leavePanels(next: SettingsSection): void {
    if (this.activeTab === 'sync' && next !== 'sync') {
      this.syncPanel?.dispose()
      this.syncPanel = null
    }
    if (this.activeTab === 'ai' && next !== 'ai') {
      this.aiPanel?.dispose()
      this.aiPanel = null
    }
  }

  private pageHead(title: MsgId, desc?: MsgId): HTMLElement {
    const head = document.createElement('div')
    head.className = 'settings-page-head'
    const h1 = document.createElement('h1')
    h1.className = 'settings-page-title'
    h1.textContent = t(title)
    head.append(h1)
    if (desc) {
      const hint = document.createElement('p')
      hint.className = 'settings-hint'
      hint.textContent = t(desc)
      head.append(hint)
    }
    return head
  }

  private renderBody(): void {
    this.lanSeq += 1
    this.clearApiMcpCopyTimer()
    // 离开关于页：在途的静默检查/主动检查都不许再往已经换掉的身体里画
    if (this.activeTab !== 'about') {
      this.aboutToken += 1
      this.aboutBusy = false
      this.aboutStatusEl = null
      this.aboutBtnEl = null
      this.aboutNotesEl = null
      this.wantNotesOpen = false
    }
    const page = document.createElement('div')
    page.className = 'settings-page'
    page.dataset.settingsPage = this.activeTab
    switch (this.activeTab) {
      case 'interface':
        page.append(this.pageHead('ui.settings.tab.interface'), this.sectionInterface())
        if (this.deps.themePlugins) page.append(this.sectionThemePlugins())
        break
      case 'calendar':
        page.append(this.pageHead('ui.settings.tab.calendar'), this.sectionCalendar())
        break
      case 'snippets':
        page.append(this.pageHead('ui.settings.tab.snippets', 'ui.snippets.settingsLauncherHint'), this.sectionSnippets())
        break
      case 'keys':
        page.append(this.pageHead('ui.settings.tab.keys', 'ui.settings.keysHint'), this.bodyKeys())
        break
      case 'sync':
        page.append(this.pageHead('ui.settings.tab.sync'), this.sectionSync())
        break
      case 'ai':
        page.classList.add('settings-page--ai')
        page.append(this.pageHead('ui.settings.tab.aiAssistant'), this.sectionAi())
        break
      case 'api':
        page.append(this.pageHead('ui.settings.tab.api', 'ui.settings.api.hint'), this.sectionApi())
        if (this.deps.lan) page.append(this.sectionLan())
        break
      case 'about':
        page.append(this.pageHead('ui.settings.tab.about'), this.sectionAbout())
        break
    }
    this.bodyEl.replaceChildren(page)
  }

  /* ---------------------------------------------------------- 机器接口 */

  private clearApiMcpCopyTimer(): void {
    if (this.apiMcpCopyTimer === null) return
    window.clearTimeout(this.apiMcpCopyTimer)
    this.apiMcpCopyTimer = null
  }

  private flashApiMcpCopied(button: HTMLButtonElement): void {
    this.clearApiMcpCopyTimer()
    button.textContent = t('ui.settings.api.mcpCopied')
    this.apiMcpCopyTimer = window.setTimeout(() => {
      this.apiMcpCopyTimer = null
      button.textContent = t('ui.settings.api.mcpCopy')
    }, 1500)
  }

  /**
   * 本机 HTTP 接口的端点与令牌：面只读、轮换走桥（令牌住主进程，面拿到的只是显示副本）。
   * 一行一件事：端点（只读）、令牌（只读＋轮换钮）、MCP 端点（只读＋复制配置）、运行态（状态行）。
   */
  private sectionApi(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-rows'
    sec.dataset.settings = 'api'

    const api = this.deps.api
    if (!api) {
      const web = document.createElement('p')
      web.className = 'settings-hint'
      web.textContent = t('ui.settings.api.web')
      sec.append(web)
      return sec
    }

    const field = (labelKey: 'ui.settings.api.endpoint' | 'ui.settings.api.token', dataset: string): HTMLInputElement => {
      const lab = document.createElement('label')
      lab.className = 'settings-row-name'
      lab.textContent = t(labelKey)
      const inp = document.createElement('input')
      inp.className = 'ui-field'
      inp.type = 'text'
      inp.readOnly = true
      inp.spellcheck = false
      inp.dataset[dataset] = ''
      const row = document.createElement('div')
      row.className = 'settings-row settings-row--field'
      const main = document.createElement('div')
      main.className = 'settings-row-main'
      main.append(lab)
      const control = document.createElement('div')
      control.className = 'settings-row-control'
      control.append(inp)
      row.append(main, control)
      sec.append(row)
      return inp
    }
    const endpointEl = field('ui.settings.api.endpoint', 'apiEndpoint')
    const tokenEl = field('ui.settings.api.token', 'apiToken')

    const mcpRow = document.createElement('div')
    mcpRow.className = 'settings-row settings-row--field'
    const mcpMain = document.createElement('div')
    mcpMain.className = 'settings-row-main'
    const mcpLabel = document.createElement('label')
    mcpLabel.className = 'settings-row-name'
    mcpLabel.textContent = t('ui.settings.api.mcpLabel')
    const mcpHint = document.createElement('p')
    mcpHint.className = 'settings-hint'
    mcpHint.textContent = t('ui.settings.api.mcpHint')
    const mcpMeta = document.createElement('div')
    mcpMeta.className = 'settings-mcp-meta'
    const mcpAuto = document.createElement('span')
    mcpAuto.className = 'settings-mcp-pill'
    mcpAuto.dataset.apiMcpAuto = ''
    mcpAuto.textContent = t('ui.settings.api.mcpAuto')
    mcpMeta.append(mcpAuto)
    const mcpState = document.createElement('p')
    mcpState.className = 'settings-hint'
    mcpState.dataset.apiMcpState = ''
    mcpState.hidden = true
    mcpMain.append(mcpLabel, mcpHint, mcpMeta, mcpState)

    const mcpControl = document.createElement('div')
    mcpControl.className = 'settings-row-control settings-mcp-control'
    const mcpEndpointEl = document.createElement('input')
    mcpEndpointEl.className = 'ui-field'
    mcpEndpointEl.type = 'text'
    mcpEndpointEl.readOnly = true
    mcpEndpointEl.spellcheck = false
    mcpEndpointEl.dataset.apiMcpEndpoint = ''
    mcpEndpointEl.setAttribute('aria-label', t('ui.settings.api.mcpLabel'))
    const mcpCopy = document.createElement('button')
    mcpCopy.type = 'button'
    mcpCopy.className = 'ui-btn settings-mcp-copy'
    mcpCopy.dataset.apiMcpCopy = ''
    mcpCopy.textContent = t('ui.settings.api.mcpCopy')
    mcpCopy.disabled = true
    mcpControl.append(mcpEndpointEl, mcpCopy)
    mcpRow.append(mcpMain, mcpControl)
    sec.append(mcpRow)

    const status = document.createElement('p')
    status.className = 'settings-hint'
    status.dataset.apiStatus = ''
    status.textContent = t('ui.settings.api.loading')
    const rotate = document.createElement('button')
    rotate.type = 'button'
    rotate.className = 'ui-btn'
    rotate.dataset.apiRotate = ''
    rotate.textContent = t('ui.settings.api.rotate')
    const statusRow = document.createElement('div')
    statusRow.className = 'settings-row'
    const statusMain = document.createElement('div')
    statusMain.className = 'settings-row-main'
    statusMain.append(status)
    const statusControl = document.createElement('div')
    statusControl.className = 'settings-row-control'
    statusControl.append(rotate)
    statusRow.append(statusMain, statusControl)
    sec.append(statusRow)

    let current: SettingsApiInfo | null = null
    const seq = ++this.apiSeq
    const fill = (info: SettingsApiInfo | null): void => {
      if (seq !== this.apiSeq) return
      current = info
      endpointEl.value = info ? `http://127.0.0.1:${info.port}/v1/invoke` : ''
      mcpEndpointEl.value = info ? machineMcpUrl(info.port, info.libraryId) : ''
      tokenEl.value = info?.token ?? ''
      status.textContent = info?.running ? t('ui.settings.api.running') : t('ui.settings.api.unavailable')
      mcpCopy.disabled = !(info?.running && info.token && info.port)
      if (info?.running) {
        mcpState.hidden = true
        mcpState.textContent = ''
        delete mcpState.dataset.bad
      } else {
        mcpState.hidden = false
        mcpState.dataset.bad = '1'
        mcpState.textContent = t('ui.settings.api.unavailable')
      }
    }
    void api
      .info()
      .then(fill)
      .catch(() => fill(null))
    mcpCopy.addEventListener('click', () => {
      const token = current?.token
      const port = current?.port
      if (!token || !port) return
      const config = JSON.stringify(
        {
          mcpServers: {
            qua: {
              type: 'http',
              url: machineMcpUrl(port, current?.libraryId),
              headers: { Authorization: `Bearer ${token}` },
            },
          },
        },
        null,
        2,
      )
      const clipboard = navigator.clipboard
      if (!clipboard || typeof clipboard.writeText !== 'function') return
      void clipboard
        .writeText(config)
        .then(() => {
          if (seq !== this.apiSeq) return
          this.flashApiMcpCopied(mcpCopy)
        })
        .catch(() => {})
    })
    rotate.addEventListener('click', () => {
      void api
        .rotate()
        .then((info) => {
          fill(info)
          this.deps.toast?.(t('ui.settings.api.rotated'), 'ok')
        })
        .catch(() => {})
    })
    return sec
  }

  /* ---------------------------------------------------------- 局域网访问 */

  /**
   * LAN access lives beside the local API page: a desktop-only switch plus the
   * address and pairing code a phone needs. The server holds its own lifecycle;
   * this section only reflects `lanInfo` and forwards the toggle.
   */
  private sectionLan(): HTMLElement {
    const lan = this.deps.lan!
    const seq = ++this.lanSeq
    const sec = document.createElement('section')
    sec.className = 'settings-rows'
    sec.dataset.settings = 'lan'

    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.settings.lan.hint')

    const toggle = this.toggleInput('settingsLan', false, t('ui.settings.lan.toggle'), true, () => {})
    const status = document.createElement('p')
    status.className = 'settings-hint'
    status.dataset.lanStatus = ''
    status.textContent = t('ui.settings.lan.stopped')
    const statusRow = document.createElement('div')
    statusRow.className = 'settings-row'
    statusRow.dataset.settings = 'lan-status'
    const statusMain = document.createElement('div')
    statusMain.className = 'settings-row-main'
    statusMain.append(status)
    statusRow.append(statusMain)

    const urlInput = document.createElement('input')
    urlInput.className = 'ui-field'
    urlInput.type = 'text'
    urlInput.readOnly = true
    urlInput.spellcheck = false
    urlInput.dataset.lanUrl = ''
    const codeInput = document.createElement('input')
    codeInput.className = 'ui-field'
    codeInput.type = 'text'
    codeInput.readOnly = true
    codeInput.spellcheck = false
    codeInput.dataset.lanCode = ''
    const urlRow = this.settingRow('ui.settings.lan.url', urlInput, { settings: 'lan-url', modifier: 'settings-row--field' })
    const codeRow = this.settingRow('ui.settings.lan.code', codeInput, { settings: 'lan-code', modifier: 'settings-row--field' })
    urlRow.hidden = true
    codeRow.hidden = true

    sec.append(
      hint,
      this.settingRow('ui.settings.lan.toggle', toggle.label, {
        desc: 'ui.settings.lan.toggleHint',
        settings: 'lan-toggle',
        modifier: 'settings-row--toggle',
      }),
      statusRow,
      urlRow,
      codeRow,
    )

    const fill = (info: LanAccessInfo | null): void => {
      if (seq !== this.lanSeq) return
      toggle.input.disabled = false
      toggle.input.checked = info?.enabled === true
      const running = info?.running === true
      if (info?.error) {
        status.textContent = t('ui.settings.lan.failed', { error: info.error })
      } else if (running) {
        status.textContent = t('ui.settings.lan.running', { count: info.libraries.length })
      } else {
        status.textContent = t('ui.settings.lan.stopped')
      }
      if (info?.error) status.dataset.bad = '1'
      else delete status.dataset.bad
      urlInput.value = running ? info.urls[0] ?? t('ui.settings.lan.noUrl') : ''
      codeInput.value = running ? info.code : ''
      urlRow.hidden = !running
      codeRow.hidden = !running
    }

    toggle.input.addEventListener('change', () => {
      if (seq !== this.lanSeq) return
      const want = toggle.input.checked
      toggle.input.disabled = true
      void lan
        .setEnabled(want)
        .then((info) => {
          fill(info)
          if (want && info && (!info.running || info.error)) {
            this.deps.toast?.(t('ui.settings.lan.failed', { error: info.error ?? 'unknown' }), 'warn')
          }
        })
        .catch((e) => {
          fill(null)
          this.deps.toast?.(t('ui.settings.lan.failed', { error: e instanceof Error ? e.message : String(e) }), 'warn')
        })
    })

    void lan
      .info()
      .then(fill)
      .catch(() => fill(null))
    return sec
  }

  /* ---------------------------------------------------------- 界面 */

  private sectionInterface(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-rows'
    sec.dataset.settings = 'interface'
    sec.append(this.rowTheme())
    if (this.deps.themePlugins) sec.append(this.rowThemeSlot('light'), this.rowThemeSlot('dark'))
    sec.append(
      this.rowLanguage(),
      this.rowJournalDate(),
      this.rowPropsLine(),
      this.rowEnterStyle(),
      this.rowImageAvif(),
      this.rowLinkTitle(),
      this.rowLinkFavicons(),
      this.rowBackgroundResident(),
      this.rowDebugOverlay(),
    )
    return sec
  }

  /**
   * **日历设置**：周起始、周数、农历/节日开关（设备态），同一份驱动日历卡/日期选择器/查询日历。
   * 农历/节日行只在中文界面出现（英文日历按既有口径只留公历）。
   */
  private sectionCalendar(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-rows'
    sec.dataset.settings = 'calendar'
    const control = document.createElement('div')
    control.className = 'settings-theme'
    const current = this.deps.prefs().calendar.weekStart
    for (const opt of CALENDAR_WEEK_STARTS) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ui-btn settings-theme-opt'
      b.dataset.calendarWeekStart = opt.value
      b.textContent = t(opt.label)
      if (current === opt.value) b.classList.add('settings-theme-opt--on')
      b.addEventListener('click', () => {
        this.deps.patchCalendarDisplay({ weekStart: opt.value })
        this.render()
      })
      control.append(b)
    }
    sec.append(
      this.settingRow('ui.settings.calendarWeekStart', control, {
        desc: 'ui.settings.calendarWeekStartHint',
        settings: 'calendar-week-start',
      }),
    )
    const weekNumbers = this.toggleInput(
      'settingsCalendarWeekNumbers',
      this.deps.prefs().calendar.weekNumbers !== 'off',
      t('ui.settings.calendarWeekNumbers'),
      false,
      (on) => this.deps.patchCalendarDisplay({ weekNumbers: on ? 'auto' : 'off' }),
    )
    sec.append(
      this.settingRow('ui.settings.calendarWeekNumbers', weekNumbers.label, {
        desc: 'ui.settings.calendarWeekNumbersHint',
        settings: 'calendar-week-numbers',
        modifier: 'settings-row--toggle',
      }),
    )
    if (getLocale() === 'zh') {
      const lunar = this.toggleInput(
        'settingsCalendarLunar',
        this.deps.prefs().calendar.lunar,
        t('ui.settings.calendarLunar'),
        false,
        (on) => this.deps.patchCalendarDisplay({ lunar: on }),
      )
      const festivals = this.toggleInput(
        'settingsCalendarFestivals',
        this.deps.prefs().calendar.festivals,
        t('ui.settings.calendarFestivals'),
        false,
        (on) => this.deps.patchCalendarDisplay({ festivals: on }),
      )
      sec.append(
        this.settingRow('ui.settings.calendarLunar', lunar.label, {
          desc: 'ui.settings.calendarLunarHint',
          settings: 'calendar-lunar',
          modifier: 'settings-row--toggle',
        }),
        this.settingRow('ui.settings.calendarFestivals', festivals.label, {
          desc: 'ui.settings.calendarFestivalsHint',
          settings: 'calendar-festivals',
          modifier: 'settings-row--toggle',
        }),
      )
    }
    return sec
  }

  /** 普通设置行：左名+说明，右控件；行间由 CSS 的极淡分隔线分开，不套卡片 */
  private settingRow(
    name: MsgId,
    control: HTMLElement,
    opts?: { desc?: MsgId; settings?: string; modifier?: string },
  ): HTMLElement {
    const row = document.createElement('div')
    row.className = opts?.modifier ? `settings-row ${opts.modifier}` : 'settings-row'
    if (opts?.settings) row.dataset.settings = opts.settings
    const main = document.createElement('div')
    main.className = 'settings-row-main'
    const title = document.createElement('h2')
    title.className = 'settings-row-name'
    title.textContent = t(name)
    main.append(title)
    if (opts?.desc) {
      const desc = document.createElement('p')
      desc.className = 'settings-hint'
      desc.textContent = t(opts.desc)
      main.append(desc)
    }
    const ctrl = document.createElement('div')
    ctrl.className = 'settings-row-control'
    ctrl.append(control)
    row.append(main, ctrl)
    return row
  }

  private rowTheme(): HTMLElement {
    const control = document.createElement('div')
    control.className = 'settings-theme'
    const current = this.deps.prefs().theme
    for (const m of THEME_MODES) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ui-btn settings-theme-opt'
      b.dataset.settingsTheme = m.mode
      b.textContent = t(m.label)
      if (current === m.mode) b.classList.add('settings-theme-opt--on')
      b.addEventListener('click', () => {
        this.deps.invoke('core.view/set-theme', { mode: m.mode })
        this.render()
      })
      control.append(b)
    }
    return this.settingRow('ui.settings.appearance', control, {
      desc: 'ui.settings.themeModeHint',
      settings: 'theme',
    })
  }

  /** 亮 / 暗槽主题按钮列表：内置预设与已启用的主题插件都注册成一枚按钮，点一下即切换。 */
  private rowThemeSlot(variant: ThemeVariant): HTMLElement {
    const api = this.deps.themePlugins!
    const snap = api.snapshot()
    const options = variant === 'light' ? snap.lightOptions : snap.darkOptions
    const current = variant === 'light' ? snap.lightTheme : snap.darkTheme
    const control = document.createElement('div')
    control.className = 'settings-theme settings-theme-options'
    control.dataset.settingsThemeSlotButtons = variant
    control.setAttribute('role', 'group')
    control.setAttribute('aria-label', t(variant === 'light' ? 'ui.settings.themeLight' : 'ui.settings.themeDark'))
    for (const opt of options) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ui-btn settings-theme-opt'
      b.dataset.themeOption = opt.id
      b.dataset.source = opt.source
      b.textContent = opt.name
      const active = opt.id === current
      b.setAttribute('aria-pressed', String(active))
      if (active) b.classList.add('settings-theme-opt--on')
      b.addEventListener('click', () => {
        this.deps.invoke('core.view/set-theme-preset', { variant, themeId: opt.id })
        this.render()
      })
      control.append(b)
    }
    const actions = document.createElement('div')
    actions.className = 'settings-theme-actions'
    const setDefault = document.createElement('button')
    setDefault.type = 'button'
    setDefault.className = 'ui-btn'
    setDefault.dataset.themeLibraryDefault = variant
    setDefault.textContent = t('ui.settings.themeSetLibraryDefault')
    setDefault.addEventListener('click', () => {
      this.deps.setLibraryThemeDefault?.(variant, current)
      this.render()
    })
    actions.append(setDefault)
    if (snap.themeCustomized[variant]) {
      const follow = document.createElement('button')
      follow.type = 'button'
      follow.className = 'ui-btn'
      follow.dataset.themeFollowLibrary = variant
      follow.textContent = t('ui.settings.themeFollowLibrary')
      follow.addEventListener('click', () => {
        this.deps.followLibraryTheme?.(variant)
        this.render()
      })
      actions.append(follow)
    }
    control.append(actions)
    const row = this.settingRow(
      variant === 'light' ? 'ui.settings.themeLight' : 'ui.settings.themeDark',
      control,
      {
        desc: variant === 'light' ? 'ui.settings.themeLightHint' : 'ui.settings.themeDarkHint',
        settings: variant === 'light' ? 'theme-light' : 'theme-dark',
        modifier: 'settings-row--theme',
      },
    )
    if (snap.active.fallback && snap.active.variant === variant) {
      const main = row.querySelector('.settings-row-main')
      if (main) main.append(this.themeBadgeLine(t(`ui.theme.runtime.fallback.${snap.active.fallback}`)))
    }
    return row
  }

  /* ---------------------------------------------------------- 代码片段 */

  private sectionSnippets(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec snippets-settings-launcher'
    sec.dataset.settings = 'snippets'
    const api = this.deps.snippets
    const open = this.deps.openSnippets
    if (!api || !open) {
      const empty = document.createElement('p')
      empty.className = 'settings-hint'
      empty.textContent = t('ui.snippets.unavailable')
      sec.append(empty)
      return sec
    }
    const snap = api.snapshot()
    const row = document.createElement('div')
    row.className = 'snippets-settings-row'
    const summary = document.createElement('span')
    summary.className = 'settings-hint snippets-settings-summary'
    summary.textContent = t('ui.snippets.settingsSummary', {
      css: String(snap.snippets.filter((s) => s.type === 'css').length),
      js: String(snap.snippets.filter((s) => s.type === 'js').length),
      groups: String(snap.groups.length),
    })
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn snippets-save'
    btn.dataset.snippetsOpenDialog = ''
    btn.textContent = t('ui.snippets.openManager')
    btn.addEventListener('click', () => open())
    row.append(summary, btn)
    sec.append(row)
    return sec
  }

  /* ---------------------------------------------------------- 主题插件 */

  private themeBadgeLine(text: string): HTMLElement {
    const p = document.createElement('p')
    p.className = 'settings-hint'
    p.dataset.bad = '1'
    p.textContent = text
    return p
  }

  private themeRuntimeLines(snap: ThemePluginSnapshot): { text: string; bad: boolean }[] {
    const lines: { text: string; bad: boolean }[] = []
    const a = snap.active
    if (a.fallback) lines.push({ text: t(`ui.theme.runtime.fallback.${a.fallback}` as MsgId), bad: true })
    if (a.cssError) {
      lines.push({ text: t('ui.theme.runtime.cssError', { reason: themeIssueText(a.cssError) }), bad: true })
    }
    if (a.jsStatus === 'untrusted') lines.push({ text: t('ui.theme.runtime.jsUntrusted'), bad: false })
    else if (a.jsStatus === 'starting') lines.push({ text: t('ui.theme.runtime.jsStarting'), bad: false })
    else if (a.jsStatus === 'ready') lines.push({ text: t('ui.theme.runtime.jsReady'), bad: false })
    else if (a.jsStatus === 'error') {
      lines.push({
        text: t('ui.theme.runtime.jsError', { reason: themeIssueText(a.jsError ?? { code: 'unknown' }) }),
        bad: true,
      })
    }
    return lines
  }

  private paintThemeRuntime(snap?: ThemePluginSnapshot): void {
    const api = this.deps.themePlugins
    if (!api) return
    const cur = snap ?? api.snapshot()
    const host = this.root.querySelector<HTMLElement>('[data-settings-theme-runtime]')
    if (!host) return
    const lines = this.themeRuntimeLines(cur)
    host.replaceChildren(
      ...lines.map((line) => {
        const p = document.createElement('p')
        p.className = 'settings-hint'
        p.textContent = line.text
        if (line.bad) p.dataset.bad = '1'
        return p
      }),
    )
    host.hidden = lines.length === 0
  }

  private pluginSignature(snap: ThemePluginSnapshot): string {
    const plugins = snap.plugins
      .map((p) =>
        [
          p.id,
          p.sourceKey,
          p.origin,
          p.name,
          p.variant,
          p.version ?? '',
          p.description ?? '',
          p.author ?? '',
          p.hasJs ? 'j' : '',
          p.enabled ? 'e' : '',
          p.selected ? 's' : '',
          p.jsTrusted ? 't' : '',
        ].join('|'),
      )
      .join(';')
    const broken = snap.broken
      .map((b) => [b.sourceKey, b.origin, b.label, b.name ?? '', b.id ?? '', b.issues.map((i) => i.code).join(',')].join('|'))
      .join(';')
    return [
      snap.hostKind,
      snap.loading ? '1' : '0',
      snap.loadError ? `${snap.loadError.code}:${snap.loadError.detail ?? ''}` : '',
      plugins,
      broken,
      snap.pluginsDisabled ? Object.keys(snap.pluginsDisabled).sort().join(',') : '',
      snap.jsTrust ? Object.keys(snap.jsTrust).sort().join(',') : '',
    ].join('~')
  }

  private onThemePluginsChange(): void {
    if (!this.root.isConnected) return
    const api = this.deps.themePlugins
    if (!api) return
    const snap = api.snapshot()
    if (this.themePluginsWasLoading && !snap.loading) {
      this.themePluginsWasLoading = false
      this.render()
      return
    }
    this.themePluginsWasLoading = snap.loading
    const host = this.root.querySelector<HTMLElement>('[data-settings-theme-plugins-body]')
    if (!host) return
    const sig = this.pluginSignature(snap)
    if (sig !== this.themePluginsSig) {
      this.fillThemePluginsBody(host, snap)
      return
    }
    this.paintThemeRuntime(snap)
  }

  private pluginButton(label: MsgId, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn'
    b.textContent = t(label)
    b.addEventListener('click', onClick)
    return b
  }

  private pluginBadge(text: string, kind?: 'muted' | 'accent'): HTMLElement {
    const el = document.createElement('span')
    el.className = kind === 'accent' ? 'settings-theme-badge settings-theme-badge--on' : 'settings-theme-badge'
    if (kind === 'muted') el.dataset.muted = '1'
    el.textContent = text
    return el
  }

  private fillThemePluginsBody(host: HTMLElement, snap: ThemePluginSnapshot): void {
    const api = this.deps.themePlugins!
    this.themePluginsSig = this.pluginSignature(snap)
    host.replaceChildren()

    const runtimeEl = document.createElement('div')
    runtimeEl.className = 'settings-theme-runtime'
    runtimeEl.dataset.settingsThemeRuntime = ''
    const runtimeLines = this.themeRuntimeLines(snap)
    runtimeEl.replaceChildren(
      ...runtimeLines.map((line) => {
        const p = document.createElement('p')
        p.className = 'settings-hint'
        p.textContent = line.text
        if (line.bad) p.dataset.bad = '1'
        return p
      }),
    )
    runtimeEl.hidden = runtimeLines.length === 0
    host.append(runtimeEl)

    const actions = document.createElement('div')
    actions.className = 'settings-theme-actions'
    const fileInput = document.createElement('input')
    fileInput.type = 'file'
    fileInput.accept = '.json,.qua-theme.json,application/json'
    fileInput.multiple = true
    fileInput.hidden = true
    fileInput.dataset.settingsThemePluginFile = ''
    fileInput.addEventListener('change', () => {
      void this.onThemePluginFilesPicked(fileInput)
    })
    const importBtn = this.pluginButton('ui.theme.plugins.load', () => fileInput.click())
    importBtn.dataset.settingsThemePluginImport = ''
    actions.append(fileInput, importBtn)
    if (snap.hostKind === 'desktop') {
      const reveal = this.pluginButton('ui.theme.plugins.reveal', () => {
        void api.reveal().then((ok) => {
          if (!ok) this.deps.toast?.(t('ui.theme.plugins.revealFailed'), 'warn')
        })
      })
      reveal.dataset.settingsThemePluginReveal = ''
      actions.append(reveal)
    }
    const reload = this.pluginButton('ui.theme.plugins.reload', () => {
      void this.reloadThemePlugins()
    })
    reload.dataset.settingsThemePluginReload = ''
    reload.disabled = snap.loading
    actions.append(reload)
    host.append(actions)

    for (const issue of this.themePluginErrors) {
      host.append(this.themeBadgeLine(themeIssueText(issue)))
    }
    if (snap.loadError) {
      host.append(
        this.themeBadgeLine(t('ui.theme.plugins.loadFailed', { reason: themeIssueText(snap.loadError) })),
      )
    }
    if (snap.loading) {
      const loading = document.createElement('p')
      loading.className = 'settings-hint'
      loading.textContent = t('ui.theme.plugins.loading')
      host.append(loading)
    }

    const list = document.createElement('div')
    list.className = 'settings-theme-list'
    if (!snap.loading && snap.plugins.length === 0 && snap.broken.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'settings-hint'
      empty.textContent = t('ui.theme.plugins.empty')
      list.append(empty)
    }

    for (const item of snap.plugins) {
      const row = document.createElement('div')
      row.className = 'settings-theme-item'
      row.dataset.themePluginId = item.id
      const info = document.createElement('div')
      info.className = 'settings-theme-item-main'
      const name = document.createElement('span')
      name.className = 'settings-name settings-theme-item-name'
      name.textContent = item.name
      const badges = document.createElement('span')
      badges.className = 'settings-theme-badges'
      badges.append(
        this.pluginBadge(
          t(item.variant === 'light' ? 'ui.theme.plugins.variant.light' : 'ui.theme.plugins.variant.dark'),
        ),
      )
      if (item.selected) badges.append(this.pluginBadge(t('ui.theme.plugins.badge.active'), 'accent'))
      const meta = document.createElement('div')
      meta.className = 'settings-theme-plugin-info'
      meta.append(name, badges)
      info.append(meta)

      const side = document.createElement('div')
      side.className = 'settings-theme-plugin-side'
      if (item.hasJs) {
        const trustRow = document.createElement('label')
        trustRow.className = 'settings-toggle settings-theme-trust'
        const trustBox = document.createElement('input')
        trustBox.type = 'checkbox'
        trustBox.dataset.settingsThemePluginTrust = ''
        trustBox.checked = item.jsTrusted
        trustBox.disabled = !item.enabled
        trustBox.addEventListener('change', () => {
          const on = trustBox.checked
          api.setJsTrust(item.id, on)
          this.deps.toast?.(t(on ? 'ui.theme.plugins.jsTrusted' : 'ui.theme.plugins.jsUntrusted'), 'info')
        })
        const trustText = document.createElement('span')
        trustText.textContent = t('ui.theme.plugins.trustJs')
        trustRow.append(trustBox, trustText)
        side.append(trustRow)
      }
      const toggleLabel = document.createElement('label')
      toggleLabel.className = 'settings-toggle'
      const toggleBox = document.createElement('input')
      toggleBox.type = 'checkbox'
      toggleBox.dataset.settingsThemePluginToggle = ''
      toggleBox.checked = item.enabled
      toggleBox.setAttribute('aria-label', t(item.enabled ? 'ui.theme.plugins.disable' : 'ui.theme.plugins.enable'))
      toggleBox.addEventListener('change', () => {
        if (api.setEnabled(item.id, toggleBox.checked)) {
          this.themePluginErrors = []
          this.render()
        }
      })
      toggleLabel.append(toggleBox)
      const itemActions = document.createElement('div')
      itemActions.className = 'settings-theme-item-actions'
      const reloadOne = this.pluginButton('ui.theme.plugins.reload', () => {
        void this.reloadThemePlugins()
      })
      reloadOne.dataset.settingsThemePluginReloadOne = ''
      const remove = this.pluginButton('ui.theme.plugins.uninstall', () => {
        void this.uninstallThemePlugin(item.id)
      })
      remove.dataset.settingsThemePluginRemove = ''
      itemActions.append(toggleLabel, reloadOne, remove)
      side.append(itemActions)
      row.append(info, side)
      list.append(row)
    }

    for (const b of snap.broken) {
      const row = document.createElement('div')
      row.className = 'settings-theme-item settings-theme-item--broken'
      row.dataset.themePluginSourceKey = b.sourceKey
      const info = document.createElement('div')
      info.className = 'settings-theme-item-main'
      const name = document.createElement('span')
      name.className = 'settings-name settings-theme-item-name'
      name.textContent = b.name ?? b.label
      const badges = document.createElement('span')
      badges.className = 'settings-theme-badges'
      badges.append(this.pluginBadge(t('ui.theme.plugins.badge.broken'), 'muted'))
      const why = document.createElement('p')
      why.className = 'settings-hint'
      why.dataset.bad = '1'
      why.textContent = b.issues.map((i) => themeIssueText(i)).join(' / ')
      info.append(name, badges, why)
      const controls = document.createElement('div')
      controls.className = 'settings-theme-item-actions'
      const remove = this.pluginButton('ui.theme.plugins.uninstall', () => {
        void this.uninstallThemePlugin(b.sourceKey)
      })
      remove.dataset.settingsThemePluginRemoveBroken = ''
      controls.append(remove)
      row.append(info, controls)
      list.append(row)
    }
    host.append(list)
  }

  private sectionThemePlugins(): HTMLElement {
    const api = this.deps.themePlugins!
    const snap = api.snapshot()
    const sec = document.createElement('section')
    sec.className = 'settings-sec settings-theme-plugins'
    sec.dataset.settings = 'theme-plugins'

    const head = document.createElement('div')
    head.className = 'settings-theme-head'
    const title = document.createElement('h2')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.theme.plugins.title')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.theme.plugins.hint')
    head.append(title, hint)

    const body = document.createElement('div')
    body.className = 'settings-theme-plugins-body'
    body.dataset.settingsThemePluginsBody = ''
    this.fillThemePluginsBody(body, snap)
    this.themePluginsWasLoading = snap.loading
    sec.append(head, body)
    return sec
  }

  private async onThemePluginFilesPicked(input: HTMLInputElement): Promise<void> {
    const api = this.deps.themePlugins
    if (!api) return
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (files.length === 0) return
    const errors: ThemeIssue[] = []
    const names: string[] = []
    for (const file of files) {
      let text = ''
      try {
        text = await file.text()
      } catch {
        errors.push({ code: 'plugin-parse' })
        continue
      }
      const r = await api.importPluginFile(text)
      if (r.ok && r.id) names.push(r.name ?? r.id)
      else errors.push(...(r.issues ?? [{ code: 'plugin-install-failed' as const }]))
    }
    this.themePluginErrors = errors
    if (names.length === 1) {
      this.deps.toast?.(t('ui.theme.plugins.imported', { name: names[0]! }), 'ok')
    } else if (names.length > 1) {
      this.deps.toast?.(
        t('ui.theme.plugins.importedMany', { count: String(names.length), names: names.join(', ') }),
        'ok',
      )
    }
    this.render()
  }

  private async reloadThemePlugins(): Promise<void> {
    const api = this.deps.themePlugins
    if (!api) return
    const ok = await api.reload()
    if (!ok) {
      this.deps.toast?.(t('ui.theme.plugins.reloadFailed'), 'warn')
    } else {
      this.themePluginErrors = []
      this.deps.toast?.(t('ui.theme.plugins.reloadDone'), 'info')
    }
    this.render()
  }

  private async uninstallThemePlugin(idOrSourceKey: string): Promise<void> {
    const api = this.deps.themePlugins
    if (!api) return
    const ok = await api.uninstall(idOrSourceKey)
    if (!ok) {
      this.themePluginErrors = [{ code: 'plugin-remove-failed' }]
      this.deps.toast?.(t('ui.theme.plugins.uninstallFailed'), 'warn')
    } else {
      this.themePluginErrors = []
      this.deps.toast?.(t('ui.theme.plugins.uninstalled'), 'info')
    }
    this.render()
  }

  private rowLanguage(): HTMLElement {
    const control = document.createElement('div')
    control.className = 'settings-theme'
    const current = this.deps.prefs().locale
    const options: readonly { locale: 'zh' | 'en'; label: 'ui.locale.zh' | 'ui.locale.en' }[] = [
      { locale: 'zh', label: 'ui.locale.zh' },
      { locale: 'en', label: 'ui.locale.en' },
    ]
    for (const opt of options) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ui-btn settings-theme-opt'
      b.dataset.settingsLocale = opt.locale
      b.textContent = t(opt.label)
      if (current === opt.locale) b.classList.add('settings-theme-opt--on')
      b.addEventListener('click', () => {
        this.deps.invoke('core.view/set-locale', { locale: opt.locale })
      })
      control.append(b)
    }
    return this.settingRow('ui.settings.language', control, {
      desc: 'ui.settings.languageHint',
      settings: 'language',
    })
  }

  /**
   * **日记日期写法**（设备态）：输入占位符，下面同时给结果，不给「帮助文档」。
   *
   * 判据：写法是**拿来读的**——用户改的是「这一行长什么样」，不是学会一套语法。
   * 所以输入框旁边就是结果，错误也在同一处说；token 表只在提示行里列一次。
   * 落盘走装配层回调（与主题/语言同一类设备偏好，不进库、不进撤销栈）。
   */
  private rowJournalDate(): HTMLElement {
    const outer = document.createElement('div')
    outer.className = 'settings-row settings-row--format'
    const main = document.createElement('div')
    main.className = 'settings-row-main'
    const title = document.createElement('h2')
    title.className = 'settings-row-name'
    title.textContent = t('ui.settings.journalDate')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.settings.journalDateHint')
    main.append(title, hint)

    const control = document.createElement('div')
    control.className = 'settings-row-control'
    const row = document.createElement('div')
    row.className = 'settings-format'
    row.dataset.settings = 'journal-date'
    const input = document.createElement('input')
    input.className = 'ui-field'
    input.type = 'text'
    input.spellcheck = false
    input.autocomplete = 'off'
    input.dataset.settingsJournalDate = ''
    input.value = this.deps.prefs().journalDateFormat
    input.placeholder = journalDateLabelWith(todayISO(), '')
    input.setAttribute('aria-label', t('ui.settings.journalDate'))

    const reset = document.createElement('button')
    reset.type = 'button'
    reset.className = 'ui-btn settings-key-reset'
    reset.dataset.settingsJournalDateReset = ''
    reset.textContent = t('ui.settings.keysReset')
    reset.hidden = input.value === ''

    const preview = document.createElement('p')
    preview.className = 'settings-format-preview'
    preview.dataset.settingsJournalDatePreview = ''
    // 输入时结果在变：让读屏也听到，而不是只在视觉上闪
    preview.setAttribute('aria-live', 'polite')

    const paint = (): void => {
      const pattern = input.value.trim()
      const issue = datePatternIssue(pattern)
      row.classList.toggle('settings-format--bad', issue !== null)
      reset.hidden = pattern === ''
      if (issue) {
        preview.textContent =
          issue.code === 'time-not-allowed'
            ? t('ui.settings.journalDateTimeToken')
            : t('ui.settings.journalDateBadToken', { token: issue.token })
        preview.dataset.bad = '1'
        return
      }
      delete preview.dataset.bad
      preview.textContent = journalDateLabelWith(todayISO(), pattern)
    }

    /**
     * 输入即预览，**落盘延后 350ms**：每敲一个字母都重画正文/侧槽/标题，
     * 在长文档上是白花的时间；而失焦/回车（`change`）立即收口，不靠这一个窗口。
     */
    let timer: number | null = null
    const commit = (): void => {
      if (timer !== null) {
        window.clearTimeout(timer)
        timer = null
      }
      const pattern = input.value.trim()
      if (datePatternIssue(pattern) !== null) return
      if (pattern === this.deps.prefs().journalDateFormat) return
      this.deps.patchJournalDateFormat(pattern)
    }
    input.addEventListener('input', () => {
      paint()
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(commit, 350)
    })
    input.addEventListener('change', commit)
    input.addEventListener('blur', commit)
    reset.addEventListener('click', () => {
      input.value = ''
      paint()
      commit()
      input.focus()
    })

    paint()
    row.append(input, reset)
    control.append(row, preview)
    outer.append(main, control)
    return outer
  }

  /* ---------------------------------------------------------- 块下属性 */

  /**
   * **块下属性区的密度**（设备态）：一行摘要 / 一栏一行。
   *
   * 为什么这个开关在这里、不在属性定义页：它决定的是「**这一屏**读多密」，
   * 作用于所有块；放到某条属性的定义上就变成「这条占整行、那条挤半行」的混排，
   * 而且用户要为每一条属性回答同一个排版问题。定义页管的是值与格式。
   */
  private rowPropsLine(): HTMLElement {
    const control = document.createElement('div')
    control.className = 'settings-theme'
    const current = this.deps.prefs().propsDensity
    for (const opt of DENSITIES) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ui-btn settings-theme-opt'
      b.dataset.propsDensity = opt.density
      b.textContent = t(opt.label)
      if (current === opt.density) b.classList.add('settings-theme-opt--on')
      b.addEventListener('click', () => {
        this.deps.invoke('core.view/set-props-density', { density: opt.density })
        this.render()
      })
      control.append(b)
    }
    return this.settingRow('ui.settings.propsLine', control, {
      desc: 'ui.settings.propsLineHint',
      settings: 'props-line',
    })
  }

  /**
   * **Enter 拆块风格**（设备态）：默认档／原块留左档两档。
   *
   * 只影响段落中间按 Enter 的归属与落点；块尾、空块反缩进、块首与根块两档一致。
   */
  private rowEnterStyle(): HTMLElement {
    const control = document.createElement('div')
    control.className = 'settings-theme'
    const current = this.deps.prefs().enterStyle
    const opts: readonly { value: 'roam' | 'logseq'; label: MsgId }[] = [
      { value: 'roam', label: 'ui.settings.enterStyleRoam' },
      { value: 'logseq', label: 'ui.settings.enterStyleLogseq' },
    ]
    for (const opt of opts) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ui-btn settings-theme-opt'
      b.dataset.settingsEnterStyle = opt.value
      b.textContent = t(opt.label)
      if (current === opt.value) b.classList.add('settings-theme-opt--on')
      b.addEventListener('click', () => {
        this.deps.patchEnterStyle(opt.value)
        this.render()
      })
      control.append(b)
    }
    return this.settingRow('ui.settings.enterStyle', control, {
      desc: 'ui.settings.enterStyleHint',
      settings: 'enter-style',
    })
  }

  /** 设置开关本体：只画胶囊开关，说明归左侧行名/简短 hint，不再重复一段按钮文案。 */
  private toggleInput(
    datasetKey: string,
    checked: boolean,
    ariaLabel: string,
    disabled: boolean,
    onChange: (checked: boolean) => void,
  ): { label: HTMLLabelElement; input: HTMLInputElement } {
    const label = document.createElement('label')
    label.className = 'settings-toggle'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.dataset[datasetKey] = ''
    box.checked = checked
    box.disabled = disabled
    box.setAttribute('aria-label', ariaLabel)
    box.addEventListener('change', () => onChange(box.checked))
    label.append(box)
    return { label, input: box }
  }

  /* ---------------------------------------------------------- 图片导入 */

  /**
   * **导入静态图片压成 AVIF**（设备态开关）：默认关——有损改写字节，必须由用户显式开启。
   * 只在导入那一次看这一格；已有图片不回写，关掉也不影响已存 AVIF。
   */
  private rowImageAvif(): HTMLElement {
    const control = this.toggleInput(
      'settingsImageAvif',
      this.deps.prefs().imageAvif,
      t('ui.settings.imageAvif'),
      false,
      on => this.deps.patchImageAvif(on),
    )
    return this.settingRow('ui.settings.imageAvif', control.label, {
      desc: 'ui.settings.imageAvifHint',
      settings: 'image-avif',
      modifier: 'settings-row--toggle',
    })
  }

  /* ---------------------------------------------------------- 链接粘贴 */

  /**
   * **粘贴链接自动取标题**（设备态开关）：默认关——会发起网络请求并改写显示文字。
   * 只对「剪贴板本身是一枚链接」生效；正文里的 URL 沿用原有粘贴逻辑。
   */
  private rowLinkTitle(): HTMLElement {
    const control = this.toggleInput(
      'settingsLinkTitle',
      this.deps.prefs().linkTitleOnPaste,
      t('ui.settings.linkTitle'),
      false,
      on => this.deps.patchLinkTitleOnPaste(on),
    )
    return this.settingRow('ui.settings.linkTitle', control.label, {
      desc: 'ui.settings.linkTitleHint',
      settings: 'link-title',
      modifier: 'settings-row--toggle',
    })
  }

  /** 链接前站点图标（设备态开关）：默认关，开启后异步取图标并显示地球兜底。 */
  private rowLinkFavicons(): HTMLElement {
    const control = this.toggleInput(
      'settingsLinkFavicons',
      this.deps.prefs().linkFavicons,
      t('ui.settings.linkFavicon'),
      false,
      on => this.deps.patchLinkFavicons(on),
    )
    return this.settingRow('ui.settings.linkFavicon', control.label, {
      desc: 'ui.settings.linkFaviconHint',
      settings: 'link-favicons',
      modifier: 'settings-row--toggle',
    })
  }

  /* ---------------------------------------------------------- 后台常驻 */

  /**
   * **后台常驻**（设备态开关）：默认关、不随系统自启。
   * 先让主进程建好系统托盘再写偏好；托盘不可用则保持关闭并由装配层 toast，不静默藏窗。
   */
  private rowBackgroundResident(): HTMLElement {
    const patch = this.deps.patchBackgroundResident
    const control = this.toggleInput(
      'settingsBackgroundResident',
      this.deps.prefs().backgroundResident,
      t('ui.settings.backgroundResident'),
      !patch,
      () => {},
    )
    if (patch) {
      control.input.addEventListener('change', () => {
        const want = control.input.checked
        control.input.disabled = true
        void patch(want).then(
          () => this.render(),
          () => this.render(),
        )
      })
    }
    return this.settingRow('ui.settings.backgroundResident', control.label, {
      desc: patch ? 'ui.settings.backgroundResidentHint' : 'ui.settings.backgroundResidentWeb',
      settings: 'background-resident',
      modifier: 'settings-row--toggle',
    })
  }

  /* ---------------------------------------------------------- 调试浮窗 */

  /**
   * **调试浮窗**（设备态开关）：默认关，显式开启后才挂出右下角的调试入口与诊断状态浮窗。
   * 设置只留这台机器，不进库、不参与同步；关闭时面板与入口一起收起。
   */
  private rowDebugOverlay(): HTMLElement {
    const control = this.toggleInput(
      'settingsDebugOverlay',
      this.deps.prefs().debugOverlay,
      t('ui.settings.debugOverlay'),
      false,
      on => this.deps.patchDebugOverlay(on),
    )
    return this.settingRow('ui.settings.debugOverlay', control.label, {
      desc: 'ui.settings.debugOverlayHint',
      settings: 'debug-overlay',
      modifier: 'settings-row--toggle',
    })
  }

  /* ---------------------------------------------------------- 老板键（全局） */

  /**
   * **老板键**：放在快捷键页最上方但不是命令键位——
   * 它由桌面壳注册全局快捷键（应用外也生效），网页版没有这条桥。
   * 行形与下面的键位行同构；注册失败时状态行写明未生效（不静默）。
   */
  private bossKeySection(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'boss-key'
    const title = document.createElement('h2')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.settings.bossKeyGroup')
    sec.append(title)

    if (!this.deps.patchBossKey) {
      const hint = document.createElement('p')
      hint.className = 'settings-hint'
      hint.textContent = t('ui.settings.bossKeyWeb')
      sec.append(hint)
      return sec
    }

    const current = this.deps.prefs().bossKey
    const row = document.createElement('div')
    row.className = 'settings-key-row'
    row.dataset.settingsBossKey = ''

    const name = document.createElement('span')
    name.className = 'settings-key-name ui-ellipsis'
    name.textContent = t('ui.settings.bossKey')
    row.append(name)

    const scope = document.createElement('span')
    scope.className = 'settings-key-scope ui-ellipsis'
    scope.textContent = t('ui.settings.bossKeyScope')
    row.append(scope)

    const keys = document.createElement('span')
    keys.className = 'settings-key-keys'
    if (this.capturingBoss) {
      keys.append(this.bossCaptureChip())
    } else {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = 'settings-key-chip'
      chip.textContent = keyLabel(current, this.isMac)
      chip.dataset.tip = t('ui.settings.keysHint')
      chip.addEventListener('click', () => {
        this.capturingBoss = true
        this.confirmBossConflict = null
        this.render()
      })
      keys.append(chip)
    }
    row.append(keys)

    if (current !== DEFAULT_BOSS_KEY) {
      const reset = document.createElement('button')
      reset.type = 'button'
      reset.className = 'settings-key-reset'
      reset.dataset.tip = t('ui.settings.keysReset')
      reset.setAttribute('aria-label', t('ui.settings.keysReset'))
      renderIcon(reset, 'lucide:rotate-ccw', 'rotate-ccw')
      reset.addEventListener('click', () => {
        this.capturingBoss = false
        this.confirmBossConflict = null
        const patch = this.deps.patchBossKey
        if (!patch) return
        void patch(DEFAULT_BOSS_KEY).then(
          () => this.render(),
          () => this.render(),
        )
      })
      row.append(reset)
    }
    sec.append(row)

    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.settings.bossKeyHint', { key: keyLabel(DEFAULT_BOSS_KEY, this.isMac) })
    sec.append(hint)

    if (this.deps.bossKeyRegisterFailed?.()) {
      const bad = document.createElement('p')
      bad.className = 'settings-hint'
      bad.dataset.bad = '1'
      bad.textContent = t('ui.settings.bossKeyFailedHint', { key: keyLabel(current, this.isMac) })
      sec.append(bad)
    }
    return sec
  }

  private bossCaptureChip(): HTMLButtonElement {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'settings-key-chip settings-key-chip--capture'
    chip.dataset.settingsCapture = '1'
    chip.textContent = t('ui.settings.capture')
    chip.addEventListener('keydown', (e) => {
      if (e.key === 'Meta' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Shift') return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        this.capturingBoss = false
        this.confirmBossConflict = null
        this.render()
        return
      }
      const v = validateBossKey(eventKeyId(e, this.isMac))
      if (!v.ok) {
        const reason: MsgId =
          v.reason === 'modifier'
            ? 'ui.keys.needModifier'
            : v.reason === 'reserved'
              ? 'ui.keys.reserved'
              : 'ui.settings.bossKeyUnsupported'
        this.deps.toast?.(t(reason), 'warn')
        return
      }
      const owner = keyOwnerOf(v.key)
      if (owner !== null) {
        const target = keymapSettingsRows().find((r) => r.id === owner)
        const ownerName = target?.title ?? owner
        if (this.confirmBossConflict !== owner) {
          this.confirmBossConflict = owner
          this.deps.toast?.(
            t('ui.settings.bossKeyConflict', { key: keyLabel(v.key, this.isMac), name: ownerName }),
            'warn',
          )
          return
        }
      }
      const patch = this.deps.patchBossKey
      if (!patch) return
      this.capturingBoss = false
      this.confirmBossConflict = null
      const key = v.key
      void patch(key).then(
        () => this.render(),
        () => this.render(),
      )
      this.render()
    })
    chip.addEventListener('blur', () => {
      if (!this.capturingBoss) return
      this.capturingBoss = false
      this.confirmBossConflict = null
      this.render()
    })
    window.setTimeout(() => chip.focus())
    return chip
  }

  /* ---------------------------------------------------------- 快捷键 */

  private bodyKeys(): HTMLElement {
    // 自动化可能新建/改名/删掉：打开这一页时重建动作表，清单与解析都跟当前库一致
    this.deps.refreshKeyActions?.()
    const sec = document.createElement('section')
    sec.className = 'settings-sec settings-keys-section'
    // 页标题与操作提示由壳画在页头；检索行紧贴清单
    const list = document.createElement('div')
    list.className = 'settings-keys'
    list.dataset.settings = 'keys'

    /* 检索行：名字／命令／键位三形合一（判据在 bindings 的 matchKeySettingsRow）；
       录入钮让「⌘↵ 归谁」直接按 chord 问，不用先把字形拼出来。
       输入时只重画清单、不整面重画——整面重画会把输入框换掉、焦点与光标一起丢。 */
    const searchRow = document.createElement('div')
    searchRow.className = 'settings-keys-search-row'
    const input = document.createElement('input')
    input.className = 'ui-field settings-keys-search'
    input.type = 'text'
    input.spellcheck = false
    input.autocomplete = 'off'
    input.dataset.settingsKeysSearch = ''
    input.placeholder = t('ui.settings.keysSearch')
    input.setAttribute('aria-label', t('ui.settings.keysSearch'))
    input.value = this.keysQuery
    const recordBtn = document.createElement('button')
    recordBtn.type = 'button'
    recordBtn.className = 'settings-key-reset settings-keys-record'
    recordBtn.dataset.settingsKeysRecord = ''
    recordBtn.dataset.tip = t('ui.settings.keysRecord')
    recordBtn.setAttribute('aria-label', t('ui.settings.keysRecord'))
    recordBtn.setAttribute('aria-pressed', 'false')
    renderIcon(recordBtn, 'lucide:keyboard', 'keyboard')
    const count = document.createElement('span')
    count.className = 'settings-keys-count'
    count.dataset.settingsKeysCount = ''
    searchRow.append(input, recordBtn, count)
    sec.append(this.bossKeySection(), searchRow, list)

    let recording = false
    const paintList = (): void => {
      const rows = keymapSettingsRows()
      let filtered = rows.filter((r) => matchKeySettingsRow(r, this.keysQuery, this.isMac))
      // 深链目标行被查询词筛掉了（自动化被改名等）：意图优先于词——放开查询保住这一行
      if (
        this.keysHighlightId !== null &&
        rows.some((r) => r.id === this.keysHighlightId) &&
        !filtered.some((r) => r.id === this.keysHighlightId)
      ) {
        this.keysQuery = ''
        input.value = ''
        filtered = rows
      }
      list.replaceChildren()
      if (filtered.length === 0) {
        const empty = document.createElement('p')
        empty.className = 'settings-keys-empty'
        empty.dataset.settingsKeysEmpty = ''
        empty.textContent = t('ui.settings.keysNoMatch')
        list.append(empty)
      } else {
        for (const row of filtered) list.append(this.keyRow(row))
      }
      count.textContent = this.keysQuery.trim() === '' ? '' : `${filtered.length} / ${rows.length}`
      if (this.keysHighlightId !== null) {
        const target = [...list.children].find(
          (el) => el instanceof HTMLElement && el.dataset.settingsKey === this.keysHighlightId,
        )
        target?.scrollIntoView({ block: 'center' })
        this.keysHighlightId = null
      }
    }

    input.addEventListener('input', () => {
      this.keysQuery = input.value
      this.keysHighlightId = null
      paintList()
    })
    recordBtn.addEventListener('click', () => {
      recording = !recording
      recordBtn.setAttribute('aria-pressed', String(recording))
      if (recording) input.focus()
    })
    input.addEventListener('keydown', (e) => {
      if (recording) {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          recording = false
          recordBtn.setAttribute('aria-pressed', 'false')
          return
        }
        // 修饰键先于主键 keydown（⌘U 会先来一颗 key='Meta'）：忽略它，等真正的那颗（与捕获行同一判据）
        if (e.key === 'Meta' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Shift') return
        e.preventDefault()
        e.stopPropagation()
        if (!(e.metaKey || e.ctrlKey || e.altKey)) return
        this.keysQuery = eventKeyId(e, this.isMac)
        input.value = this.keysQuery
        this.keysHighlightId = null
        recording = false
        recordBtn.setAttribute('aria-pressed', 'false')
        paintList()
        return
      }
      if (e.key === 'Escape' && this.keysQuery !== '') {
        e.preventDefault()
        e.stopPropagation()
        this.keysQuery = ''
        input.value = ''
        this.keysHighlightId = null
        paintList()
      }
    })

    paintList()
    if (this.keysFocusPending) {
      this.keysFocusPending = false
      // 渲染在游离树里 focus 不到：等进文档再要焦点，并把预填词全选方便直接改写
      window.setTimeout(() => {
        if (!input.isConnected) return
        input.focus()
        input.select()
      })
    }
    return sec
  }

  private keyRow(row: ReturnType<typeof keymapSettingsRows>[number]): HTMLElement {
    const el = document.createElement('div')
    el.className = 'settings-key-row'
    el.dataset.settingsKey = row.id
    // 深链落点：这一行就是从自动化卡带过来的那条，落页那一帧先亮出来（消费后不再带）
    if (row.id === this.keysHighlightId) el.dataset.flash = '1'

    const name = document.createElement('span')
    name.className = 'settings-key-name ui-ellipsis'
    name.textContent = row.title
    el.append(name)

    // 归属是派生事实（引用了什么），不是开关：一行小字说明，用户改不了
    const scope = document.createElement('span')
    scope.className = 'settings-key-scope ui-ellipsis'
    scope.textContent = t(row.scope === 'library' ? 'ui.keys.scope.library' : 'ui.keys.scope.device')
    el.append(scope)

    if (row.override !== undefined) {
      const mark = document.createElement('span')
      mark.className = 'settings-key-mark'
      mark.textContent = t(row.override === null ? 'ui.settings.removed' : 'ui.settings.customized')
      el.append(mark)
    }

    const keys = document.createElement('span')
    keys.className = 'settings-key-keys'
    if (this.capturingId === row.id) {
      keys.append(this.captureChip(row.id))
    } else if (row.keys.length === 0) {
      const none = document.createElement('button')
      none.type = 'button'
      none.className = 'settings-key-chip settings-key-chip--empty'
      none.textContent = '—'
      none.dataset.tip = t('ui.settings.keysHint')
      none.addEventListener('click', () => {
        this.capturingId = row.id
        this.render()
      })
      keys.append(none)
    } else {
      for (const k of row.keys) keys.append(this.keyChip(row.id, k))
    }
    el.append(keys)

    if (row.override !== undefined) {
      const reset = document.createElement('button')
      reset.type = 'button'
      reset.className = 'settings-key-reset'
      reset.dataset.tip = t('ui.settings.keysReset')
      reset.setAttribute('aria-label', t('ui.settings.keysReset'))
      renderIcon(reset, 'lucide:rotate-ccw', 'rotate-ccw')
      reset.addEventListener('click', () => {
        const p = this.deps.prefs()
        const next = { ...(row.scope === 'library' ? p.libraryKeys : p.keys) }
        delete next[row.id]
        this.deps.patchKeys(row.scope, next)
        this.render()
      })
      el.append(reset)
    }
    return el
  }

  private keyChip(rowId: string, key: string): HTMLButtonElement {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'settings-key-chip'
    chip.textContent = keyLabel(key, this.isMac)
    chip.dataset.tip = t('ui.settings.keysHint')
    chip.addEventListener('click', () => {
      this.capturingId = rowId
      this.render()
    })
    return chip
  }

  /**
   * 捕获态的那颗：拿到焦点后**下一颗按键**就是新键位。
   *
   * ⚠️ 捕获期整份按键归这一行：`stopPropagation` 挡住全局派发（命令不会半路触发）；
   * Esc 只取消捕获、不写覆盖。校验不过给一句实话，捕获不退出（可以再按一次）。
   */
  private captureChip(rowId: string): HTMLButtonElement {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'settings-key-chip settings-key-chip--capture'
    chip.dataset.settingsCapture = '1'
    chip.textContent = t('ui.settings.capture')
    chip.addEventListener('keydown', (e) => {
      // 修饰键先于主键 keydown（⌘U 会先来一颗 key='Meta'）：忽略它，等真正的那颗
      if (e.key === 'Meta' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Shift') return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        this.capturingId = null
        this.confirmConflict = null
        this.render()
        return
      }
      const v = validateUserKey(eventKeyId(e, this.isMac))
      if (!v.ok) {
        this.deps.toast?.(t(v.reason), 'warn')
        return
      }
      // 冲突不硬拦：第一次按下先说清会盖掉谁，再按一遍才算确认（同键多义是允许的）
      const owner = keyOwnerOf(v.key)
      if (owner !== null && owner !== rowId) {
        const target = keymapSettingsRows().find((r) => r.id === owner)
        const name = target?.title ?? owner
        if (this.confirmConflict !== owner) {
          this.confirmConflict = owner
          this.deps.toast?.(t('ui.keys.conflict', { key: keyLabel(v.key, this.isMac), name }), 'warn')
          return
        }
      }
      const scope = keymapSettingsRows().find((r) => r.id === rowId)?.scope ?? 'device'
      const p = this.deps.prefs()
      this.deps.patchKeys(scope, { ...(scope === 'library' ? p.libraryKeys : p.keys), [rowId]: v.key })
      this.confirmConflict = null
      this.capturingId = null
      this.render()
    })
    chip.addEventListener('blur', () => {
      if (this.capturingId !== rowId) return
      this.capturingId = null
      this.confirmConflict = null
      this.render()
    })
    // 渲染在游离树里 focus 不到：等进文档再要焦点（与搜索面同一时刻差）
    window.setTimeout(() => chip.focus())
    return chip
  }

  /* ---------------------------------------------------------- 同步 */

  /**
   * **这个库的同步**（库态）单独一页。
   *
   * 「连接」页是**这台机器有哪些外部连接**（以后不只给同步用）；同步只消费其中一条，
   * 所以它是一页，不是连接页里的一节。
   *
   * 面板只管配置（选连接器、钥匙）；运行状态与「立即同步」在顶栏，不在这页重复一遍。
   */
  private sectionSync(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'sync'
    if (!this.deps.createSyncPanel) {
      const hint = document.createElement('p')
      hint.className = 'settings-hint'
      hint.textContent = t('ui.sync.status.off')
      sec.append(hint)
      return sec
    }

    if (!this.syncPanel) {
      this.syncPanel = this.deps.createSyncPanel()
      this.syncPanel.render()
      // 钥匙状态是异步的：先画一帧（读不到就按「没有」画），问到再重画
      void this.syncPanel.refresh()
    } else {
      // 面板只读事实，重进同步页时重画一次即可
      this.syncPanel.render()
    }
    sec.append(this.syncPanel.root)
    return sec
  }

  /* ---------------------------------------------------------- AI */

  /**
   * **模型配置**（设备态）单独一页。
   *
   * 为什么不是同步页里的一节：同步是**库**往哪个桶去，AI 是**这台机器**用谁的额度。
   * 两层混在一页，就是「配置与选择分居两层」那类 bug 的温床（同步页的 S3 曾经因此改过一轮）。
   */
  private sectionAi(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'ai'
    if (!this.deps.createAiPanel) {
      const hint = document.createElement('p')
      hint.className = 'settings-hint'
      hint.textContent = t('ui.ai.noBridge')
      sec.append(hint)
      return sec
    }
    if (!this.aiPanel) {
      this.aiPanel = this.deps.createAiPanel()
      this.aiPanel.render()
      // 密钥「有没有」是异步问主进程的：先画一帧，问到再重画
      void this.aiPanel.refresh()
    } else {
      this.aiPanel.render()
    }
    sec.append(this.aiPanel.root)
    return sec
  }

  /* ---------------------------------------------------------- 关于 */
  /**
   * 关于 ＝「我在跑什么」＋「它从哪来」：身份、更新、来源。
   * 更新页是**拉取式**的：进来静默拉一次（5 小时缓存），点按钮才走原生检查/下载。
   */
  private sectionAbout(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec settings-about'
    sec.dataset.settings = 'about'

    const identity = document.createElement('div')
    identity.className = 'settings-about-group'
    const name = document.createElement('div')
    name.className = 'settings-about-name'
    name.textContent = t('app.name')

    const meta = document.createElement('p')
    meta.className = 'settings-hint'
    meta.dataset.aboutMeta = ''
    const arch = this.deps.identity.arch ? ` ${this.deps.identity.arch}` : ''
    meta.textContent = `${t('ui.settings.about.version', { version: this.deps.identity.version })} · ${this.platformLabel()}${arch}`
    identity.append(name, meta)
    sec.append(identity)

    const updateGroup = document.createElement('div')
    updateGroup.className = 'settings-about-group'
    const update = document.createElement('div')
    update.className = 'settings-about-update'
    const line = document.createElement('p')
    line.className = 'settings-hint settings-about-status'
    line.dataset.aboutStatus = ''
    // 有发布说明时状态行本身可点：页内展开，不依赖原生框里那截断的说明
    line.addEventListener('click', () => this.toggleAboutNotes())
    line.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      if (!this.aboutStatus?.notes) return
      e.preventDefault()
      this.toggleAboutNotes()
    })
    update.append(line)
    if (this.deps.updates) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'ui-btn'
      btn.dataset.aboutCheck = ''
      btn.addEventListener('click', () => void this.checkAbout())
      update.append(btn)
      this.aboutBtnEl = btn
    } else {
      this.aboutBtnEl = null
    }
    const diag = document.createElement('button')
    diag.type = 'button'
    diag.className = 'ui-btn'
    diag.dataset.aboutDiag = ''
    diag.textContent = t('cmd.diagnostics.copy-report')
    diag.addEventListener('click', () => this.deps.invoke('core/diagnostics/copy-report', {}))
    update.append(diag)
    this.aboutStatusEl = line
    updateGroup.append(update)

    const notes = document.createElement('div')
    notes.className = 'settings-about-notes'
    notes.dataset.aboutNotes = ''
    notes.hidden = true
    this.aboutNotesEl = notes
    updateGroup.append(notes)
    sec.append(updateGroup)

    if (this.deps.updates) {
      const autoGroup = document.createElement('div')
      autoGroup.className = 'settings-about-group'
      const auto = document.createElement('label')
      auto.className = 'settings-about-auto'
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.dataset.aboutAuto = ''
      box.checked = this.deps.prefs().updatesAuto
      box.addEventListener('change', () => {
        this.deps.patchUpdatesAuto(box.checked)
        // 刚打开这一格就补一次：用户改了偏好，立刻能看到一次结果
        if (box.checked) void this.refreshAbout(false)
      })
      const text = document.createElement('span')
      text.textContent = t('ui.settings.about.autoCheck')
      auto.append(box, text)
      const hint = document.createElement('p')
      hint.className = 'settings-hint'
      hint.textContent = t('ui.settings.about.autoHint')
      autoGroup.append(auto, hint)
      sec.append(autoGroup)
    }

    const maintenance = document.createElement('div')
    maintenance.className = 'settings-about-group'
    maintenance.dataset.aboutMaintenance = ''
    const maintenanceTitle = document.createElement('p')
    maintenanceTitle.className = 'settings-label'
    maintenanceTitle.textContent = t('ui.settings.about.maintenance')
    const rebuildBtn = document.createElement('button')
    rebuildBtn.type = 'button'
    rebuildBtn.className = 'ui-btn'
    rebuildBtn.dataset.aboutRebuildIndexes = ''
    rebuildBtn.textContent = t('cmd.storage.rebuild-indexes')
    rebuildBtn.addEventListener('click', () => this.deps.invoke('core/storage/rebuild-indexes', {}))
    const rebuildHint = document.createElement('p')
    rebuildHint.className = 'settings-hint'
    rebuildHint.textContent = t('ui.settings.about.rebuildIndexesHint')
    maintenance.append(maintenanceTitle, rebuildBtn, rebuildHint)
    sec.append(maintenance)

    const source = document.createElement('p')
    source.className = 'settings-hint settings-about-links'
    source.append(`${t('ui.settings.about.source')} `)
    source.append(
      this.aboutLink(REPO_URL, t('ui.settings.about.repo')),
      ' · ',
      this.aboutLink(RELEASES_URL, t('ui.settings.about.releases')),
      ' · ',
      this.aboutLink(LICENSE_URL, t('ui.settings.about.license')),
    )
    sec.append(source)

    this.paintAbout()
    // 自动检查关掉时只画旧事实；要现在的事实就点按钮
    if (this.deps.updates && this.deps.prefs().updatesAuto) void this.refreshAbout(false)
    return sec
  }

  /** 状态行可点时展开/收起发布说明；没有说明时什么也不做 */
  private toggleAboutNotes(): void {
    const notes = this.aboutNotesEl
    if (!notes || !this.aboutStatus?.notes) return
    notes.hidden = !notes.hidden
    this.aboutStatusEl?.setAttribute('aria-expanded', String(!notes.hidden))
  }

  private platformLabel(): string {
    const p = this.deps.identity.platform
    if (p === 'darwin') return t('ui.settings.about.platform.mac')
    if (p === 'win32') return t('ui.settings.about.platform.win')
    if (p === 'linux') return t('ui.settings.about.platform.linux')
    return t('ui.settings.about.platform.web')
  }

  private aboutLink(href: string, text: string): HTMLAnchorElement {
    const a = document.createElement('a')
    a.href = href
    a.target = '_blank'
    a.rel = 'noreferrer'
    a.textContent = text
    return a
  }

  private aboutStatusText(): string {
    const s = this.aboutStatus
    if (!this.deps.updates) return t('ui.settings.about.web')
    if (this.aboutBusy || s?.state === 'checking') return t('ui.settings.about.working')
    if (s?.state === 'downloading') {
      return s.percent === undefined
        ? t('ui.settings.about.working')
        : `${t('ui.settings.about.working')} ${s.percent}%`
    }
    if (this.aboutFailed) return t('ui.settings.about.unavailable')
    if (!s || s.state === 'idle') return t('ui.settings.about.idle')
    if (s.state === 'uptodate') return t('ui.settings.about.uptodate', { version: s.current })
    if (s.state === 'available') return t('ui.settings.about.available', { version: s.next ?? '' })
    if (s.state === 'ready') return t('ui.settings.about.ready', { version: s.next ?? '' })
    if (s.reason === 'rate-limited') return t('ui.settings.about.rateLimited')
    return t('ui.settings.about.unavailable')
  }

  private paintAbout(): void {
    const line = this.aboutStatusEl
    if (!line) return
    const s = this.aboutStatus
    if (s?.next && (s.state === 'available' || s.state === 'ready')) this.deps.markUpdateSeen?.(s.next)
    const notesText = s?.notes ?? ''
    line.textContent = this.aboutStatusText()
    line.dataset.aboutState = this.aboutStatus?.state ?? 'idle'
    // 有说明才让状态行看起来可点；没说明时它只是状态文字
    line.dataset.aboutExpandable = notesText === '' ? '' : '1'
    line.tabIndex = notesText === '' ? -1 : 0
    if (notesText === '') line.removeAttribute('role')
    else line.setAttribute('role', 'button')
    const notes = this.aboutNotesEl
    if (notes) {
      notes.textContent = notesText
      if (notesText === '') {
        notes.hidden = true
        // 这一版真的没有说明（状态已经落地、不是「还没拉到」）：意图到此为止
        if (this.aboutStatus && this.aboutStatus.state !== 'idle' && this.aboutStatus.state !== 'checking') {
          this.wantNotesOpen = false
        }
      } else if (this.wantNotesOpen) {
        // 「查看更新说明」带过来的意图：说明一到位就展开，用完即弃
        //（只消费一次——之后用户收起来就是收起来了，不该被下一次重画再撑开）
        notes.hidden = false
        this.wantNotesOpen = false
      }
      line.setAttribute('aria-expanded', String(!notes.hidden))
    }
    const btn = this.aboutBtnEl
    if (!btn) return
    const busy = this.aboutBusy || this.aboutStatus?.state === 'checking' || this.aboutStatus?.state === 'downloading'
    btn.disabled = busy
    btn.textContent =
      this.aboutStatus?.state === 'ready'
        ? t('ui.settings.about.install')
        : this.aboutStatus && this.aboutStatus.state !== 'idle'
          ? t('ui.settings.about.recheck')
          : t('ui.settings.about.check')
  }

  /** 静默拉一次（不弹框）；换页后回复作废 */
  private async refreshAbout(force: boolean): Promise<void> {
    const updates = this.deps.updates
    if (!updates) return
    const token = ++this.aboutToken
    try {
      const s = await updates.status(force)
      if (token !== this.aboutToken) return
      this.aboutStatus = s
      this.aboutFailed = false
    } catch {
      // 拉不到就保持上一次的事实；但要让「没查成」与「还没查」区分开
      if (token !== this.aboutToken) return
      this.aboutFailed = true
    }
    this.paintAbout()
  }

  /** 用户主动检查：结果、下载与安装询问都由主进程弹原生框 */
  private async checkAbout(): Promise<void> {
    const updates = this.deps.updates
    if (!updates || this.aboutBusy) return
    this.aboutBusy = true
    const token = ++this.aboutToken
    this.paintAbout()
    try {
      const s = await updates.check()
      if (token !== this.aboutToken) return
      this.aboutStatus = s
      this.aboutFailed = false
    } catch {
      // IPC 不通（最常见：electron 主进程还是旧的）不能表现成「还没查」
      if (token !== this.aboutToken) return
      this.aboutFailed = true
    } finally {
      this.aboutBusy = false
      if (token === this.aboutToken) this.paintAbout()
    }
  }
}
