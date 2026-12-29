/**
 * **设置面**（工具面）：偏好与键位在中心的一次露面。
 *
 * 两条口径：
 *   · **设置面不拥有数据**：主题走既有命令、键位覆盖写在设备偏好里（`prefs.keys`），
 *     这里只画与收手势——写路径全部经装配层给的回调，组件自己不落盘、不碰绑定表；
 *   · **一行一件事**：快捷键行读成「命令名 …… 键位」，改键位＝点键位、按新的。
 *     捕获期间整份按键归这一行（Esc 取消），别的命令不能被半路触发。
 */
import type { QuizRest } from '../../core/cards/masks.ts'
import type { LibraryDocPrefs } from '../../core/storage/prefs.ts'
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
import type { ThemeApi } from '../../core/theme/api.ts'
import { PluginPage } from './plugin-page.ts'
import { settingGroup, settingRow } from './setting-row.ts'
import { groupKeySettingsRows } from './keymap-groups.ts'
import { ThemePage, type AppearanceState, type ThemePageDeps } from './theme-page.ts'
import type { PluginAdminApi } from '../../core/plugin/api.ts'
import { CARD_RETENTIONS, type CardPrefs } from '../../core/cards/prefs.ts'
import { pickOne } from '../chrome/pick-one.ts'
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
export type SettingsAiPanel = SettingsSyncPanel & {
  /** 停在哪个子页；重建后用 `goTo` 回到那里 */
  place?(): string
  goTo?(place: string): void
}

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
  cardPrefs: CardPrefs
  /** 页签条的摆法（设备态） */
  tabBar: { side: 'top' | 'left' }
  /** 动效档位（设备态）：克制／丰富 */
  motion: 'low' | 'high'
  /** 界面 / 文档外观偏好（设备态） */
  uiFontFamily: string
  uiFontSize: 'small' | 'default' | 'large'
  docFontFamily: string
  codeFontFamily: string
  docFallbackFont: string
  docFontSize: number
  docLineHeight: number
  docParaGap: number
  docShowInfo: boolean
  libraryDoc: LibraryDocPrefs
  /** 侧槽窄条（设备态） */
  dockRail: 'auto' | 'on' | 'off'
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
  quickNoteKey: string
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
  patchCardPrefs: (p: Partial<CardPrefs>) => void
  /** 写「动效档位」（设备态；装配层落盘并写 body[data-motion]，系统减动效时强制 low） */
  patchMotion: (motion: 'low' | 'high') => void
  /** 写「界面 / 文档外观偏好」（设备态；装配层落盘并刷新 CSS 变量 / 重画文档） */
  patchAppearance: (patch: Partial<AppearanceState>) => void
  /** 桌面壳枚举本机字体族（只读 IPC）；网页版缺席 */
  listFonts?: () => Promise<string[]>
  /** 页签条摆在顶部还是左侧 */
  setTabBarSide: (side: 'top' | 'left') => void
  setDockRail: (mode: 'auto' | 'on' | 'off') => void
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
  /** 确认框（卸载主题等不可撤销的动作） */
  confirm?: ThemePageDeps['confirm']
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
  /** 便签呼出键：口径与老板键相同；缺席＝这个宿主没有便签小窗 */
  patchQuickNoteKey?: (key: string) => Promise<boolean>
  quickNoteRegisterFailed?: () => boolean
  /** 造一份同步配置面板（装配层给；没有就不画同步节） */
  createSyncPanel?: () => SettingsSyncPanel
  /** 造一份 AI 配置面板（装配层给；没有就不画 AI 页） */
  createAiPanel?: (openMachineSettings: () => void) => SettingsAiPanel
  /** 主题插件（装配层给：插件注册/启停/卸载/载入、JS 运行态；面不碰宿主机/存储/Worker） */
  themes?: ThemeApi
  /** 插件管理（桌面版才有；缺席就不显示这一页） */
  plugins?: PluginAdminApi
}

/**
 * 页内导航：按「常用 / 扩展与数据」两组排。组序与组内序就是界面上的顺序；
 * 每组有组标题，当前项由 `paintTabs` 标 `aria-current="page"`。
 */
const TABS: readonly { tab: SettingsSection; label: MsgId; icon: IconName; group: 0 | 1 }[] = [
  { tab: 'interface', label: 'ui.settings.tab.interface', icon: 'sliders-horizontal', group: 0 },
  { tab: 'theme', label: 'ui.settings.tab.theme', icon: 'palette', group: 0 },
  { tab: 'calendar', label: 'ui.settings.tab.calendar', icon: 'calendar', group: 0 },
  { tab: 'cards', label: 'ui.settings.tab.cards', icon: 'square-stack', group: 0 },
  { tab: 'keys', label: 'ui.settings.tab.keys', icon: 'keyboard', group: 0 },
  { tab: 'plugins', label: 'ui.settings.tab.plugins', icon: 'puzzle', group: 1 },
  { tab: 'ai', label: 'ui.settings.tab.aiAssistant', icon: 'sparkles', group: 1 },
  { tab: 'sync', label: 'ui.settings.tab.sync', icon: 'cloud-sync', group: 1 },
  { tab: 'api', label: 'ui.settings.tab.api', icon: 'terminal', group: 1 },
  { tab: 'about', label: 'ui.settings.tab.about', icon: 'info', group: 1 },
]

/** 导航分组的标题（与 TABS 的 group 编号一一对应） */
const NAV_GROUPS: readonly { group: 0 | 1; label: MsgId }[] = [
  { group: 0, label: 'ui.settings.nav.common' },
  { group: 1, label: 'ui.settings.nav.extended' },
]

/** 关于页的来源链接（应用事实，不随库走） */
const REPO_URL = 'https://github.com/hqweay/qua'
const RELEASES_URL = `${REPO_URL}/releases`
const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`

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

type GlobalKeyId = 'boss' | 'note'

/** 一颗系统级快捷键：两颗共用同一行界面与同一套录键 */
interface GlobalKeySpec {
  id: GlobalKeyId
  label: MsgId
  hint: MsgId
  current: string
  fallback: string
  /** 说明里给的那枚 */
  suggest: string
  patch: (key: string) => Promise<boolean>
  failed: boolean
}

export class SettingsFace {
  /** 这台宿主有的页：网页版没有插件 */
  private readonly tabs: typeof TABS
  readonly root: HTMLElement
  private readonly deps: SettingsFaceDeps
  /**
   * 键位录制状态（同一时刻至多一行；Esc／取消／失焦退出且不改键）。
   * 状态机：idle → capturing（已按出草稿键）→ conflict（草稿被别的行占用）→ confirmed（回车或再按一遍保存）。
   * `rowId`：命令键 ＝ bindings 行 id；全局键 ＝ `global:boss` / `global:note`。
   */
  private capture: {
    /** 本次录制会话号：每次重画（按出草稿/冲突/退格）换新号，旧录制框被摘除时的 blur 不误取消新会话 */
    seq: number
    rowId: string
    global: boolean
    /** 已按出的草稿键（canonical）；null ＝ 还没按 */
    draft: string | null
    /** 冲突时已再按一遍确认的占用者 id；换草稿键即清空 */
    confirmOwner: string | null
  } | null = null
  private captureSeq = 0
  /** 快捷键页检索词：活在这一台面内（页签关即弃），切页回来还在 */
  private keysQuery = ''
  private keysExpanded = new Set<string>()
  private keysSearchCollapsed = new Set<string>()
  private keysPaintedQuery = ''
  private keysPaint: (() => void) | null = null
  /** 深链进来的目标行：画一次高亮＋滚动后即消费（见 keysPage 的 paintList） */
  private keysHighlightId: string | null = null
  /** 深链落页后把焦点交给检索框一次（等输入框进文档再聚焦） */
  private keysFocusPending = false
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
  /** AI 页里停在哪一个子页：面板离开就拆，位置留在这里 */
  private aiPlace: string | null = null
  private parkedScroll = 0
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
  /** 主题页：编辑器草稿与订阅只在这一页活着 */
  private themePage: ThemePage | null = null
  private pluginPage: PluginPage | null = null

  constructor(deps: SettingsFaceDeps) {
    this.deps = deps
    this.tabs = TABS.filter((x) => x.tab !== 'plugins' || deps.plugins !== undefined)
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
  }

  mount(host: HTMLElement): void {
    host.replaceChildren(this.root)
    this.themePage?.resume()
    this.render()
    this.bodyEl.scrollTop = this.parkedScroll
    this.parkedScroll = 0
  }

  /**
   * 切到别的页签：这一台留着，回来还在原来那一栏、那个位置。
   * 恢复码、正在填的密钥不留在看不见的页里；改了一半的主题留着草稿，但不再染整个界面。
   */
  park(): void {
    if (!this.root.isConnected) return
    this.parkedScroll = this.bodyEl.scrollTop
    this.capture = null
    this.keysFocusPending = false
    this.themePage?.park()
    this.dropSecrets()
    this.clearApiMcpCopyTimer()
    this.aboutToken += 1
    this.aboutBusy = false
    this.root.remove()
  }

  private dropSecrets(): void {
    this.syncPanel?.dispose()
    this.syncPanel = null
    this.aiPlace = this.aiPanel?.place?.() ?? this.aiPlace
    this.aiPanel?.dispose()
    this.aiPanel = null
  }

  /** 现在停在哪一页（历史快照用：离开时把这一格记进历史点，回来落在同一页） */
  section(): SettingsSection {
    return this.activeTab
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
    this.capture = null
    this.wantNotesOpen = opts?.expandNotes === true
    // 深链意图（自动化卡键位格）：查询词预填、目标行高亮；焦点落在检索框，落页即可直接搜/改词
    if (opts?.keysQuery !== undefined) this.keysQuery = opts.keysQuery
    if (opts?.keysQuery !== undefined || opts?.keysActionId) this.keysFocusPending = true
    if (opts?.keysActionId) {
      this.keysHighlightId = opts.keysActionId
      this.capture = null
    }
    if (this.root.isConnected) this.render()
    this.bodyEl.scrollTop = 0
    this.parkedScroll = 0
  }

  dispose(): void {
    this.capture = null
    this.keysFocusPending = false
    this.themePage?.dispose()
    this.themePage = null
    this.pluginPage?.dispose()
    this.pluginPage = null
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
      for (const def of this.tabs) {
        if (currentGroup !== def.group) {
          const group = NAV_GROUPS.find((g) => g.group === def.group)
          const section = document.createElement('div')
          section.className = 'settings-nav-section'
          section.setAttribute('role', 'group')
          if (group) section.setAttribute('aria-label', t(group.label))
          const cap = document.createElement('div')
          cap.className = 'settings-nav-cap'
          cap.setAttribute('aria-hidden', 'true')
          if (group) cap.textContent = t(group.label)
          groupEl = document.createElement('div')
          groupEl.className = 'settings-nav-group'
          groupEl.setAttribute('role', 'presentation')
          section.append(cap, groupEl)
          this.tabsEl.append(section)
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
      if (on) {
        b.dataset.on = '1'
        b.setAttribute('aria-current', 'page')
      } else {
        delete b.dataset.on
        b.removeAttribute('aria-current')
      }
      b.setAttribute('aria-selected', String(on))
      b.tabIndex = on ? 0 : -1
    }
    const active = this.tabs.find((def) => def.tab === this.activeTab)
    if (active) this.bodyEl.setAttribute('aria-label', t(active.label))
  }

  private onTabsKeydown(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const order = this.tabs.map((def) => def.tab)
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
    this.capture = null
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
    if (next !== 'theme') {
      this.themePage?.dispose()
      this.themePage = null
    }
    if (next !== 'plugins') {
      this.pluginPage?.dispose()
      this.pluginPage = null
    }
    if (this.activeTab === 'sync' && next !== 'sync') {
      this.syncPanel?.dispose()
      this.syncPanel = null
    }
    if (this.activeTab === 'ai' && next !== 'ai') {
      this.aiPlace = this.aiPanel?.place?.() ?? this.aiPlace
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
        page.append(this.pageHead('ui.settings.tab.interface', 'ui.settings.desc.interface'), this.sectionInterface())
        break
      case 'theme':
        page.classList.add('settings-page--wide')
        page.append(this.pageHead('ui.settings.themePageTitle'))
        if (this.deps.themes) {
          this.themePage ??= new ThemePage({
            ...this.deps,
            api: this.deps.themes,
            motion: () => this.deps.prefs().motion,
            appearance: () => this.deps.prefs(),
          })
          page.append(this.themePage.root)
        }
        break
      case 'plugins':
        page.append(this.pageHead('ui.settings.tab.plugins'))
        if (this.deps.plugins) {
          this.pluginPage ??= new PluginPage({ ...this.deps, api: this.deps.plugins })
          page.append(this.pluginPage.root)
        }
        break
      case 'cards':
        page.append(this.pageHead('ui.settings.tab.cards'), this.sectionCards())
        break
      case 'calendar':
        page.append(this.pageHead('ui.settings.tab.calendar'), this.sectionCalendar())
        break
      case 'keys': {
        const [head, body] = this.keysPage()
        page.append(head, body)
        break
      }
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
    const keep = this.bodyEl.scrollTop
    this.bodyEl.replaceChildren(page)
    // 行内动作（切档/录制/重画）不丢滚动位置；切页/深链由调用方在 render 后显式归零
    this.bodyEl.scrollTop = keep
    // 录制框已经挂入 DOM，此刻交回焦点，避免下一个实际按键落到旧控件。
    const cap = this.activeTab === 'keys' ? this.capture : null
    const field = cap && page.querySelector<HTMLButtonElement>('[data-settings-capture="1"]')
    if (cap && field) {
      const focus = () => {
        if (field.isConnected && this.capture?.seq === cap.seq) field.focus({ preventScroll: true })
      }
      if (field.isConnected) focus()
      else window.setTimeout(focus)
    }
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
      row.className = 'settings-row'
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
    mcpRow.className = 'settings-row'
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
    if (this.deps.createAiPanel) {
      const tools = document.createElement('button')
      tools.type = 'button'
      tools.className = 'ui-btn'
      tools.dataset.aiTools = ''
      tools.textContent = t('ui.settings.api.externalTools')
      tools.addEventListener('click', () => {
        this.aiPlace = 'mcp'
        this.selectTab('ai')
        this.tabButtons.get('ai')?.focus()
      })
      mcpMeta.append(tools)
    }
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
    const urlRow = settingRow({ title: 'ui.settings.lan.url', control: urlInput, settings: 'lan-url' })
    const codeRow = settingRow({ title: 'ui.settings.lan.code', control: codeInput, settings: 'lan-code' })
    urlRow.hidden = true
    codeRow.hidden = true

    sec.append(
      hint,
      settingRow({ title: 'ui.settings.lan.toggle', desc: 'ui.settings.lan.toggleHint', control: toggle.label, settings: 'lan-toggle' }),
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
    const sec = document.createElement('div')
    sec.className = 'settings-groups'
    sec.dataset.settings = 'interface'
    sec.append(
      settingGroup({ title: 'ui.settings.sec.language', name: 'language' }, [this.rowLanguage(), this.rowJournalDate()]),
      settingGroup({ title: 'ui.settings.sec.layout', name: 'layout' }, [
        this.rowPropsLine(),
        this.rowTabBar(),
        this.rowDockRail(),
        this.rowEnterStyle(),
      ]),
      settingGroup({ title: 'ui.settings.sec.links', name: 'links' }, [
        this.rowImageAvif(),
        this.rowLinkTitle(),
        this.rowLinkFavicons(),
      ]),
      settingGroup({ title: 'ui.settings.sec.background', name: 'background' }, [
        this.rowBackgroundResident(),
        this.rowDebugOverlay(),
      ]),
    )
    return sec
  }

  /**
   * **日历设置**：周起始、周数、农历/节日开关（设备态），同一份驱动日历卡/日期选择器/查询日历。
   * 农历/节日行只在中文界面出现（英文日历按既有口径只留公历）。
   */
  private sectionCards(): HTMLElement {
    const sec = document.createElement('div')
    sec.className = 'settings-groups'
    sec.dataset.settings = 'cards'
    sec.append(
      settingGroup({ title: 'ui.settings.sec.cardPlan', name: 'card-plan' }, [this.rowCardNew(), this.rowCardRetention()]),
      settingGroup({ title: 'ui.settings.sec.cardWindow', name: 'card-window' }, [this.rowCardPlace(), this.rowCardNotes(), this.rowCardRest('maskRest', 'ui.settings.maskRest'), this.rowCardRest('clozeRest', 'ui.settings.clozeRest')]),
      settingGroup({ title: 'ui.settings.sec.cardTags', name: 'card-tags' }, [this.rowCardTags(), ...(this.deps.prefs().cardPrefs.autoTag ? [this.rowCardTagName('tagBoth'), this.rowCardTagName('tagUnder')] : [])]),
    )
    return sec
  }

  private sectionCalendar(): HTMLElement {
    const current = this.deps.prefs().calendar.weekStart
    const control = this.segmented(
      'calendarWeekStart',
      CALENDAR_WEEK_STARTS.map((o) => ({ value: o.value, label: o.label })),
      current,
      (weekStart) => {
        this.deps.patchCalendarDisplay({ weekStart })
        this.render()
      },
    )
    const rows: HTMLElement[] = [
      settingRow({ title: 'ui.settings.calendarWeekStart', desc: 'ui.settings.calendarWeekStartHint', control, settings: 'calendar-week-start' }),
    ]
    const weekNumbers = this.toggleInput(
      'settingsCalendarWeekNumbers',
      this.deps.prefs().calendar.weekNumbers !== 'off',
      t('ui.settings.calendarWeekNumbers'),
      false,
      (on) => this.deps.patchCalendarDisplay({ weekNumbers: on ? 'auto' : 'off' }),
    )
    rows.push(settingRow({ title: 'ui.settings.calendarWeekNumbers', desc: 'ui.settings.calendarWeekNumbersHint', control: weekNumbers.label, settings: 'calendar-week-numbers' }))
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
      rows.push(
        settingRow({ title: 'ui.settings.calendarLunar', desc: 'ui.settings.calendarLunarHint', control: lunar.label, settings: 'calendar-lunar' }),
        settingRow({ title: 'ui.settings.calendarFestivals', desc: 'ui.settings.calendarFestivalsHint', control: festivals.label, settings: 'calendar-festivals' }),
      )
    }
    const sec = document.createElement('div')
    sec.className = 'settings-groups'
    sec.dataset.settings = 'calendar'
    sec.append(settingGroup({ title: 'ui.settings.sec.calendar', name: 'calendar' }, rows))
    return sec
  }

  /** 分段控件：统一 36 高槽 + 28 高滑块，当前档 aria-pressed 与 --on 同时标 */
  private segmented<T extends string>(
    attr: string,
    opts: readonly { value: T; label: MsgId }[],
    current: T | null,
    onPick: (value: T) => void,
  ): HTMLElement {
    const control = document.createElement('div')
    control.className = 'settings-theme'
    control.setAttribute('role', 'group')
    for (const opt of opts) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'settings-theme-opt'
      b.dataset[attr] = opt.value
      b.textContent = t(opt.label)
      const on = current === opt.value
      b.setAttribute('aria-pressed', String(on))
      if (on) b.classList.add('settings-theme-opt--on')
      b.addEventListener('click', () => onPick(opt.value))
      control.append(b)
    }
    return control
  }

  private rowLanguage(): HTMLElement {
    const control = this.segmented<'zh' | 'en'>(
      'settingsLocale',
      [
        { value: 'zh', label: 'ui.locale.zh' },
        { value: 'en', label: 'ui.locale.en' },
      ],
      this.deps.prefs().locale,
      (locale) => this.deps.invoke('core.view/set-locale', { locale }),
    )
    return settingRow({ title: 'ui.settings.language', desc: 'ui.settings.languageHint', control, settings: 'language' })
  }

  /**
   * **日记日期写法**（设备态）：输入占位符，下面同时给结果，不给「帮助文档」。
   *
   * 判据：写法是**拿来读的**——用户改的是「这一行长什么样」，不是学会一套语法。
   * 所以输入框旁边就是结果，错误也在同一处说；token 表只在提示行里列一次。
   * 落盘走装配层回调（与主题/语言同一类设备偏好，不进库、不进撤销栈）。
   */
  private rowJournalDate(): HTMLElement {
    const line = document.createElement('div')
    line.className = 'settings-format'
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
      line.classList.toggle('settings-format--bad', issue !== null)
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
    line.append(input, reset)
    const stack = document.createElement('div')
    stack.className = 'settings-format-stack'
    stack.append(line, preview)
    return settingRow({
      title: 'ui.settings.journalDate',
      desc: 'ui.settings.journalDateHint',
      settings: 'journal-date',
      control: stack,
    })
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
    const control = this.segmented(
      'propsDensity',
      DENSITIES.map((o) => ({ value: o.density, label: o.label })),
      this.deps.prefs().propsDensity,
      (density) => {
        this.deps.invoke('core.view/set-props-density', { density })
        this.render()
      },
    )
    return settingRow({ title: 'ui.settings.propsLine', desc: 'ui.settings.propsLineHint', control, settings: 'props-line' })
  }

  /**
   * **Enter 拆块风格**（设备态）：默认档／原块留左档两档。
   *
   * 只影响段落中间按 Enter 的归属与落点；块尾、空块反缩进、块首与根块两档一致。
   */
  private rowEnterStyle(): HTMLElement {
    const control = this.segmented<'roam' | 'logseq'>(
      'settingsEnterStyle',
      [
        { value: 'roam', label: 'ui.settings.enterStyleRoam' },
        { value: 'logseq', label: 'ui.settings.enterStyleLogseq' },
      ],
      this.deps.prefs().enterStyle,
      (style) => {
        this.deps.patchEnterStyle(style)
        this.render()
      },
    )
    return settingRow({ title: 'ui.settings.enterStyle', desc: 'ui.settings.enterStyleHint', control, settings: 'enter-style' })
  }

  private rowCardNew(): HTMLElement {
    const control = document.createElement('input')
    control.type = 'number'
    control.className = 'ui-field'
    control.min = '0'
    control.max = '9999'
    control.inputMode = 'numeric'
    control.value = String(this.deps.prefs().cardPrefs.newPerDay)
    control.setAttribute('aria-label', t('ui.settings.cardNew'))
    control.addEventListener('change', () => {
      const n = Math.round(Number(control.value))
      if (control.value !== '' && n >= 0 && n <= 9999) this.deps.patchCardPrefs({ newPerDay: n })
      control.value = String(this.deps.prefs().cardPrefs.newPerDay)
    })
    return settingRow({ title: 'ui.settings.cardNew', desc: 'ui.settings.cardNewHint', control, settings: 'card-new' })
  }

  private rowCardRetention(): HTMLElement {
    const now = this.deps.prefs().cardPrefs.retention
    const control = pickOne({
      options: [...new Set([...CARD_RETENTIONS, now])].sort().map((v) => ({ value: String(v), label: `${Math.round(v * 100)}%` })),
      value: String(now),
      ariaLabel: t('ui.settings.cardRetention'),
      onChange: (v) => this.deps.patchCardPrefs({ retention: Number(v) }),
    })
    return settingRow({ title: 'ui.settings.cardRetention', desc: 'ui.settings.cardRetentionHint', control, settings: 'card-retention' })
  }

  private rowCardPlace(): HTMLElement {
    const control = this.segmented<'float' | 'tab'>(
      'settingsCardPlace',
      [
        { value: 'float', label: 'ui.settings.cardFloat' },
        { value: 'tab', label: 'ui.settings.cardTab' },
      ],
      this.deps.prefs().cardPrefs.place,
      (place) => {
        this.deps.patchCardPrefs({ place })
        this.render()
      },
    )
    return settingRow({ title: 'ui.settings.cardPlace', desc: 'ui.settings.cardPlaceHint', control, settings: 'card-place' })
  }

  private rowCardRest(key: 'maskRest' | 'clozeRest', title: 'ui.settings.maskRest' | 'ui.settings.clozeRest'): HTMLElement {
    const control = this.segmented<QuizRest>(
      'settingsCardRest',
      [
        { value: 'hide', label: 'ui.settings.restHide' },
        { value: 'show', label: 'ui.settings.restShow' },
      ],
      this.deps.prefs().cardPrefs[key],
      (rest) => {
        this.deps.patchCardPrefs({ [key]: rest })
        this.render()
      },
    )
    return settingRow({ title, desc: key === 'maskRest' ? 'ui.settings.maskRestHint' : 'ui.settings.clozeRestHint', control, settings: key })
  }

  private rowCardTags(): HTMLElement {
    const control = this.segmented<'off' | 'on'>(
      'settingsCardTags',
      [
        { value: 'off', label: 'ui.settings.cardTagsOff' },
        { value: 'on', label: 'ui.settings.cardTagsOn' },
      ],
      this.deps.prefs().cardPrefs.autoTag ? 'on' : 'off',
      (v) => {
        const { tagBoth, tagUnder } = this.deps.prefs().cardPrefs
        // 第一次打开给两个现成的名字；用户清空过的不再塞回来
        const first = v === 'on' && tagBoth === '' && tagUnder === ''
        this.deps.patchCardPrefs({ autoTag: v === 'on', ...(first ? { tagBoth: t('ui.card.tagBoth'), tagUnder: t('ui.card.tagUnder') } : {}) })
        this.render()
      },
    )
    return settingRow({ title: 'ui.settings.cardTags', desc: 'ui.settings.cardTagsHint', control, settings: 'card-tags' })
  }

  private rowCardTagName(key: 'tagBoth' | 'tagUnder'): HTMLElement {
    const title = key === 'tagBoth' ? 'ui.settings.cardTagBoth' : 'ui.settings.cardTagUnder'
    const control = document.createElement('input')
    control.type = 'text'
    control.className = 'ui-field'
    control.value = this.deps.prefs().cardPrefs[key]
    control.setAttribute('aria-label', t(title))
    control.addEventListener('change', () => {
      control.value = control.value.replace(/^#+/, '').trim()
      this.deps.patchCardPrefs({ [key]: control.value })
    })
    return settingRow({ title, desc: 'ui.settings.cardTagNameHint', control, settings: key })
  }

  private rowCardNotes(): HTMLElement {
    const control = this.segmented<'answer' | 'ask'>(
      'settingsCardNotes',
      [
        { value: 'answer', label: 'ui.settings.cardNotesAnswer' },
        { value: 'ask', label: 'ui.settings.cardNotesAsk' },
      ],
      this.deps.prefs().cardPrefs.notes,
      (notes) => {
        this.deps.patchCardPrefs({ notes })
        this.render()
      },
    )
    return settingRow({ title: 'ui.settings.cardNotes', desc: 'ui.settings.cardNotesHint', control, settings: 'card-notes' })
  }

  private rowTabBar(): HTMLElement {
    const control = this.segmented<'top' | 'left'>(
      'settingsTabBar',
      [
        { value: 'top', label: 'ui.settings.tabBarTop' },
        { value: 'left', label: 'ui.settings.tabBarLeft' },
      ],
      this.deps.prefs().tabBar.side,
      (side) => {
        this.deps.setTabBarSide(side)
        this.render()
      },
    )
    return settingRow({ title: 'ui.settings.tabBar', desc: 'ui.settings.tabBarHint', control, settings: 'tab-bar' })
  }

  private rowDockRail(): HTMLElement {
    const control = this.segmented<'auto' | 'on' | 'off'>(
      'settingsDockRail',
      [
        { value: 'auto', label: 'ui.settings.dockRailAuto' },
        { value: 'on', label: 'ui.settings.dockRailOn' },
        { value: 'off', label: 'ui.settings.dockRailOff' },
      ],
      this.deps.prefs().dockRail,
      (mode) => {
        this.deps.setDockRail(mode)
        this.render()
      },
    )
    return settingRow({ title: 'ui.settings.dockRail', desc: 'ui.settings.dockRailHint', control, settings: 'dock-rail' })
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
    return settingRow({ title: 'ui.settings.imageAvif', desc: 'ui.settings.imageAvifHint', control: control.label, settings: 'image-avif' })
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
    return settingRow({ title: 'ui.settings.linkTitle', desc: 'ui.settings.linkTitleHint', control: control.label, settings: 'link-title' })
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
    return settingRow({ title: 'ui.settings.linkFavicon', desc: 'ui.settings.linkFaviconHint', control: control.label, settings: 'link-favicons' })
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
    return settingRow({
      title: 'ui.settings.backgroundResident',
      desc: patch ? 'ui.settings.backgroundResidentHint' : 'ui.settings.backgroundResidentWeb',
      control: control.label,
      settings: 'background-resident',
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
    return settingRow({ title: 'ui.settings.debugOverlay', desc: 'ui.settings.debugOverlayHint', control: control.label, settings: 'debug-overlay' })
  }

  /* ---------------------------------------------------------- 老板键（全局） */

  /**
   * **老板键 / 便签键**：放在快捷键页最上方但不是命令键位——
   * 它们由桌面壳注册全局快捷键（应用外也生效），网页版没有这条桥。
   * 行形与下面的键位行同构（同一套录制态 / 冲突态）；注册失败时状态行写明未生效（不静默）。
   */
  private bossKeySection(): HTMLElement {
    if (!this.deps.patchBossKey) {
      const hint = document.createElement('p')
      hint.className = 'settings-hint settings-keys-global-hint'
      hint.textContent = t('ui.settings.bossKeyWeb')
      return hint
    }
    const rows: HTMLElement[] = []
    for (const spec of this.globalKeys()) this.globalKeyRow(rows, spec)
    return settingGroup({ title: 'ui.settings.bossKeyGroup', name: 'boss-key' }, rows)
  }

  private globalKeys(): GlobalKeySpec[] {
    const { patchBossKey, patchQuickNoteKey } = this.deps
    const prefs = this.deps.prefs()
    const out: GlobalKeySpec[] = []
    if (patchBossKey) {
      out.push({ id: 'boss', label: 'ui.settings.bossKey', hint: 'ui.settings.bossKeyHint', current: prefs.bossKey, fallback: DEFAULT_BOSS_KEY, suggest: DEFAULT_BOSS_KEY, patch: patchBossKey, failed: this.deps.bossKeyRegisterFailed?.() === true })
    }
    if (patchQuickNoteKey) {
      out.push({ id: 'note', label: 'ui.settings.noteKey', hint: 'ui.settings.noteKeyHint', current: prefs.quickNoteKey, fallback: '', suggest: 'mod+alt+n', patch: patchQuickNoteKey, failed: this.deps.quickNoteRegisterFailed?.() === true })
    }
    return out
  }

  private globalKeyRow(rows: HTMLElement[], spec: GlobalKeySpec): void {
    const rowId = `global:${spec.id}`
    const active = this.capture?.rowId === rowId
    const row = document.createElement('div')
    row.className = active ? 'settings-key-row settings-key-row--capturing' : 'settings-key-row'
    if (spec.id === 'boss') row.dataset.settingsBossKey = ''
    else row.dataset.settingsNoteKey = ''
    const top = active ? document.createElement('div') : row
    if (active) {
      top.className = 'settings-key-top'
      row.append(top)
    }

    const name = document.createElement('span')
    name.className = 'settings-key-name ui-ellipsis'
    name.textContent = t(spec.label)
    top.append(name)

    const scope = document.createElement('span')
    scope.className = 'settings-key-scope ui-ellipsis'
    scope.textContent = t('ui.settings.bossKeyScope')
    top.append(scope)

    if (!active && spec.current !== spec.fallback) {
      const reset = document.createElement('button')
      reset.type = 'button'
      reset.className = 'settings-key-reset'
      reset.dataset.tip = t('ui.settings.keysReset')
      reset.setAttribute('aria-label', t('ui.settings.keysReset'))
      renderIcon(reset, 'lucide:rotate-ccw', 'rotate-ccw')
      reset.addEventListener('click', () => {
        this.capture = null
        void spec.patch(spec.fallback).then(
          () => this.render(),
          () => this.render(),
        )
      })
      top.append(reset)
    }

    const keys = document.createElement('span')
    keys.className = 'settings-key-keys'
    if (active) {
      keys.append(this.captureField(rowId, true))
    } else {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = spec.current === '' ? 'settings-key-chip settings-key-chip--empty' : 'settings-key-chip'
      chip.dataset.tip = t('ui.settings.keysHint')
      if (spec.current === '') chip.textContent = t('ui.settings.keyNone')
      else chip.append(...this.keycapSpans(spec.current))
      chip.addEventListener('click', () => this.startCapture(rowId, true))
      keys.append(chip)
    }
    top.append(keys)
    if (active) row.append(this.capturePanel(rowId))
    rows.push(row)

    const hint = document.createElement('p')
    hint.className = 'settings-key-note settings-keys-global-note'
    hint.textContent = t(spec.hint, { key: keyLabel(spec.suggest, this.isMac) })
    rows.push(hint)

    if (spec.failed) {
      const bad = document.createElement('p')
      bad.className = 'settings-key-note settings-key-err'
      bad.setAttribute('role', 'alert')
      bad.textContent = t('ui.settings.bossKeyFailedHint', { key: keyLabel(spec.current, this.isMac) })
      rows.push(bad)
    }
  }

  /* ---------------------------------------------------------- 快捷键 */

  /**
   * 快捷键页：标题行（右挂搜索框 + 录制筛选钮）＋ 全局键卡片 ＋ 清单卡片（组标题旁报计数）。
   * 返回值是 `[页头, 正文]`：搜索框住在标题行右侧，不占正文第一行。
   */
  private keysPage(): [HTMLElement, HTMLElement] {
    // 自动化可能新建/改名/删掉：打开这一页时重建动作表，清单与解析都跟当前库一致
    this.deps.refreshKeyActions?.()

    const head = document.createElement('div')
    head.className = 'settings-page-head settings-keys-head'
    const h1 = document.createElement('h1')
    h1.className = 'settings-page-title'
    h1.textContent = t('ui.settings.tab.keys')
    head.append(h1)

    /* 检索：名字／命令／键位三形合一（判据在 bindings 的 matchKeySettingsRow）；
       录入钮让「⌘↵ 归谁」直接按 chord 问，不用先把字形拼出来。
       输入时只重画清单、不整面重画——整面重画会把输入框换掉、焦点与光标一起丢。 */
    const tools = document.createElement('div')
    tools.className = 'settings-keys-tools'
    const search = document.createElement('label')
    search.className = 'settings-search'
    const searchIcon = document.createElement('span')
    searchIcon.className = 'settings-search-icon'
    searchIcon.setAttribute('aria-hidden', 'true')
    renderIcon(searchIcon, 'lucide:search', 'search', 'sm')
    const input = document.createElement('input')
    input.className = 'settings-keys-search'
    input.type = 'text'
    input.spellcheck = false
    input.autocomplete = 'off'
    input.dataset.settingsKeysSearch = ''
    input.placeholder = t('ui.settings.keysSearch')
    input.setAttribute('aria-label', t('ui.settings.keysSearch'))
    input.value = this.keysQuery
    search.append(searchIcon, input)
    const recordBtn = document.createElement('button')
    recordBtn.type = 'button'
    recordBtn.className = 'settings-keys-record'
    recordBtn.dataset.settingsKeysRecord = ''
    recordBtn.dataset.tip = t('ui.settings.keysRecord')
    recordBtn.setAttribute('aria-label', t('ui.settings.keysRecord'))
    recordBtn.setAttribute('aria-pressed', 'false')
    renderIcon(recordBtn, 'lucide:keyboard', 'keyboard')
    tools.append(search, recordBtn)
    head.append(tools)

    const sec = document.createElement('section')
    sec.className = 'settings-sec settings-keys-section'
    sec.dataset.settings = 'keys'
    const count = document.createElement('span')
    count.className = 'settings-keys-count'
    count.dataset.settingsKeysCount = ''
    const groupHead = document.createElement('div')
    groupHead.className = 'settings-group-head'
    const cap = document.createElement('h2')
    cap.className = 'settings-sec-title'
    cap.textContent = t('ui.settings.keys')
    groupHead.append(cap, count)
    const list = document.createElement('div')
    list.className = 'settings-keys'
    const card = document.createElement('div')
    card.className = 'settings-card settings-keys-card'
    card.append(list)
    const group = document.createElement('div')
    group.className = 'settings-group'
    group.dataset.settingsGroup = 'keys'
    group.append(groupHead, card)
    sec.append(this.bossKeySection(), group)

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
      const query = this.keysQuery.trim()
      if (query !== this.keysPaintedQuery) {
        this.keysPaintedQuery = query
        this.keysSearchCollapsed.clear()
      }
      list.replaceChildren()
      if (filtered.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'settings-keys-empty'
        empty.dataset.settingsKeysEmpty = ''
        const text = document.createElement('p')
        text.className = 'settings-keys-empty-text'
        text.textContent = t('ui.settings.keysNoMatch')
        empty.append(text)
        if (this.keysQuery.trim() !== '') {
          const clear = document.createElement('button')
          clear.type = 'button'
          clear.className = 'ui-btn settings-keys-clear'
          clear.dataset.settingsKeysClear = ''
          clear.textContent = t('ui.settings.keysClearSearch')
          clear.addEventListener('click', () => {
            this.keysQuery = ''
            input.value = ''
            this.keysHighlightId = null
            paintList()
            input.focus()
          })
          empty.append(clear)
        }
        list.append(empty)
      } else {
        const shown = new Set(filtered.map((row) => row.id))
        for (const bucket of groupKeySettingsRows(rows)) {
          const items = bucket.items.filter((row) => shown.has(row.id))
          if (items.length === 0) continue
          const section = document.createElement('section')
          section.className = 'settings-key-category'
          section.dataset.settingsKeyGroup = bucket.id
          if (bucket.plugin) section.dataset.pluginGroup = '1'
          const h = document.createElement('h3')
          h.className = 'settings-key-category-head'
          const toggle = document.createElement('button')
          toggle.type = 'button'
          toggle.className = 'settings-key-category-toggle'
          toggle.dataset.settingsKeyToggle = bucket.id
          const icon = document.createElement('span')
          icon.className = 'settings-key-category-chevron'
          icon.setAttribute('aria-hidden', 'true')
          renderIcon(icon, 'lucide:chevron-right', 'chevron-right', 'sm')
          const label = document.createElement('span')
          label.className = 'settings-key-category-label ui-ellipsis'
          label.textContent = bucket.label
          const total = document.createElement('span')
          total.className = 'settings-key-category-count'
          total.textContent = String(items.length)
          const body = document.createElement('div')
          body.className = 'settings-key-category-body'
          body.id = `settings-keys-body-${list.children.length}`
          toggle.setAttribute('aria-controls', body.id)
          const forcedOpen = items.some((row) => row.id === this.keysHighlightId || row.id === this.capture?.rowId)
          if (forcedOpen) {
            if (query) this.keysSearchCollapsed.delete(bucket.id)
            else this.keysExpanded.add(bucket.id)
          }
          const setExpanded = (open: boolean): void => {
            body.hidden = !open
            toggle.setAttribute('aria-expanded', String(open))
          }
          setExpanded(query ? !this.keysSearchCollapsed.has(bucket.id) : this.keysExpanded.has(bucket.id))
          toggle.addEventListener('click', () => {
            const open = body.hidden
            if (query) {
              if (open) this.keysSearchCollapsed.delete(bucket.id)
              else this.keysSearchCollapsed.add(bucket.id)
            } else {
              if (open) this.keysExpanded.add(bucket.id)
              else this.keysExpanded.delete(bucket.id)
            }
            setExpanded(open)
          })
          toggle.append(icon, label, total)
          h.append(toggle)
          body.append(...items.map((row) => this.keyRow(row)))
          section.append(h, body)
          list.append(section)
        }
      }
      count.textContent = `${filtered.length} / ${rows.length}`
      if (this.keysHighlightId !== null) {
        const target = [...list.querySelectorAll<HTMLElement>('[data-settings-key]')].find(
          (el) => el.dataset.settingsKey === this.keysHighlightId,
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

    this.keysPaint = paintList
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
    return [head, sec]
  }

  /** 插件热注册/卸载后重画清单，不换输入框，录制中的键位草稿不丢。 */
  refreshKeys(): void {
    if (this.activeTab !== 'keys' || !this.root.isConnected) return
    if (this.capture) {
      if (!this.capture.global && !keymapSettingsRows().some((r) => r.id === this.capture?.rowId)) this.cancelCapture()
      return
    }
    const header = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.settingsKeyToggle : undefined
    this.keysPaint?.()
    if (header !== undefined) {
      const target = [...this.root.querySelectorAll<HTMLElement>('[data-settings-key-toggle]')].find((el) => el.dataset.settingsKeyToggle === header)
      ;(target ?? this.root.querySelector<HTMLElement>('[data-settings-keys-search]'))?.focus({ preventScroll: true })
    }
  }

  private keyRow(row: ReturnType<typeof keymapSettingsRows>[number]): HTMLElement {
    const el = document.createElement('div')
    const active = this.capture?.rowId === row.id
    el.className = active ? 'settings-key-row settings-key-row--capturing' : 'settings-key-row'
    el.dataset.settingsKey = row.id
    // 深链落点：这一行就是从自动化卡带过来的那条，落页那一帧先亮出来（消费后不再带）
    if (row.id === this.keysHighlightId) el.dataset.flash = '1'
    const top = active ? document.createElement('div') : el
    if (active) {
      top.className = 'settings-key-top'
      el.append(top)
    }

    const name = document.createElement('span')
    name.className = 'settings-key-name ui-ellipsis'
    name.textContent = row.title
    top.append(name)

    // 归属是派生事实（引用了什么），不是开关：一行小字说明，用户改不了
    const scope = document.createElement('span')
    scope.className = 'settings-key-scope ui-ellipsis'
    scope.textContent = t(row.scope === 'library' ? 'ui.keys.scope.library' : 'ui.keys.scope.device')
    top.append(scope)

    if (row.override !== undefined) {
      const mark = document.createElement('span')
      mark.className = 'settings-key-mark'
      mark.textContent = t(row.override === null ? 'ui.settings.removed' : 'ui.settings.customized')
      top.append(mark)
    }

    const keys = document.createElement('span')
    keys.className = 'settings-key-keys'
    if (active) {
      keys.append(this.captureField(row.id, false))
    } else if (row.keys.length === 0) {
      const none = document.createElement('button')
      none.type = 'button'
      none.className = 'settings-key-chip settings-key-chip--empty'
      none.textContent = '—'
      none.dataset.tip = t('ui.settings.keysHint')
      none.addEventListener('click', () => this.startCapture(row.id, false))
      keys.append(none)
    } else {
      for (const k of row.keys) keys.append(this.keyChip(row.id, k))
    }
    top.append(keys)

    if (!active && row.override !== undefined) {
      const reset = document.createElement('button')
      reset.type = 'button'
      reset.className = 'settings-key-reset'
      reset.dataset.tip = t('ui.settings.keysReset')
      reset.setAttribute('aria-label', t('ui.settings.keysReset'))
      renderIcon(reset, 'lucide:rotate-ccw', 'rotate-ccw')
      reset.addEventListener('click', () => {
        this.capture = null
        const p = this.deps.prefs()
        const next = { ...(row.scope === 'library' ? p.libraryKeys : p.keys) }
        delete next[row.id]
        this.deps.patchKeys(row.scope, next)
        this.render()
      })
      top.append(reset)
    }
    if (active) el.append(this.capturePanel(row.id))
    return el
  }

  private keyChip(rowId: string, key: string): HTMLButtonElement {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'settings-key-chip'
    chip.dataset.tip = t('ui.settings.keysHint')
    chip.append(...this.keycapSpans(key))
    chip.addEventListener('click', () => this.startCapture(rowId, false))
    return chip
  }

  /* ---------------------------------------------------------- 键位录制 */

  /**
   * 键帽逐颗画：Windows 写法 `Ctrl+Shift+Z` 按 `+` 拆、Mac 写法 `⌘⇧K` 按修饰符字形拆；
   * 单键（`Esc`/`↑`）就是一枚。每颗是一个 `.settings-kbd`。
   */
  private keycapSpans(key: string): HTMLElement[] {
    const tokens = keyLabel(key, this.isMac).match(/[⌘⇧⌥⌃]|[^⌘⇧⌥⌃+\s]+/g) ?? []
    return tokens.map((tok) => {
      const k = document.createElement('span')
      k.className = 'settings-kbd'
      k.textContent = tok
      return k
    })
  }

  private startCapture(rowId: string, global: boolean): void {
    this.captureSeq += 1
    this.capture = { seq: this.captureSeq, rowId, global, draft: null, confirmOwner: null }
    this.render()
  }

  private cancelCapture(): void {
    if (!this.capture) return
    this.capture = null
    this.render()
  }

  /** 草稿键的占用者（命令键不包括本行自己；全局键只要命令占着就算冲突） */
  private captureConflictOwner(rowId: string, global: boolean, key: string): string | null {
    const owner = keyOwnerOf(key)
    if (owner === null) return null
    if (!global && owner === rowId) return null
    return owner
  }

  private keyOwnerName(owner: string): string {
    return keymapSettingsRows().find((r) => r.id === owner)?.title ?? owner
  }

  /**
   * 录制框本体：焦点落在这里后**下一颗按键**就是草稿键。
   *
   * ⚠️ 捕获期整份按键归这一行：`stopPropagation` 挡住全局派发（命令不会半路触发）；
   * Esc 只取消、不改键；回车或「保存」才落盘；退格清掉草稿重输。
   */
  private captureField(rowId: string, global: boolean): HTMLButtonElement {
    const cap = this.capture
    const draft = cap?.draft ?? null
    const owner = cap && draft !== null ? this.captureConflictOwner(rowId, global, draft) : null
    const confirmed = owner !== null && cap?.confirmOwner === owner
    const conflict = owner !== null && !confirmed
    const field = document.createElement('button')
    field.type = 'button'
    field.className =
      draft === null
        ? 'settings-key-field'
        : conflict
          ? 'settings-key-field settings-key-field--bad'
          : 'settings-key-field settings-key-field--rec'
    field.dataset.settingsCapture = '1'
    field.setAttribute('aria-label', t('ui.settings.capture'))
    if (conflict) {
      field.dataset.conflict = '1'
      field.setAttribute('aria-invalid', 'true')
    }
    if (draft === null) field.textContent = t('ui.settings.capture')
    else field.append(...this.keycapSpans(draft))
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Meta' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Shift') return
      e.preventDefault()
      e.stopPropagation()
      const cur = this.capture
      if (!cur || cur.rowId !== rowId) return
      if (e.key === 'Escape') {
        this.cancelCapture()
        return
      }
      if (e.key === 'Enter') {
        if (cur.draft !== null) this.commitCapture()
        return
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && cur.draft !== null) {
        this.captureSeq += 1
        this.capture = { ...cur, seq: this.captureSeq, draft: null, confirmOwner: null }
        this.render()
        return
      }
      const raw = eventKeyId(e, this.isMac)
      if (global) {
        const v = validateBossKey(raw)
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
        this.applyDraft(cur, v.key, true)
        return
      }
      const v = validateUserKey(raw)
      if (!v.ok) {
        this.deps.toast?.(t(v.reason), 'warn')
        return
      }
      this.applyDraft(cur, v.key, false)
    })
    // 点保存/取消时按钮已 preventDefault 保住焦点；其余失焦（点到别处）= 取消录制且不改键。
    // ⚠️ 重画会摘掉旧录制框，摘除时同步来的 blur 仍带着旧会话号——不是用户离开，不能取消新会话
    const seq = cap?.seq ?? -1
    field.addEventListener('blur', (e) => {
      if (this.capture?.seq !== seq) return
      // 焦点落到快捷键页里的别的按钮/输入（点另一行键位、搜索框）交给它们自己接管；
      // 落到页外才取消，免得按下另一颗键位的瞬间整页重画把这次点击吞掉
      const to = e.relatedTarget
      if (to instanceof HTMLElement && to.closest('.settings-keys-section')) return
      this.capture = null
      this.render()
    })

    return field
  }

  /** 按下一颗合法组合：不冲突＝紫边草稿；冲突＝红边 + 行内红字 + toast，再按同一颗才算确认覆盖 */
  private applyDraft(cap: NonNullable<SettingsFace['capture']>, key: string, global: boolean): void {
    const owner = this.captureConflictOwner(cap.rowId, global, key)
    this.captureSeq += 1
    if (owner === null) {
      this.capture = { ...cap, seq: this.captureSeq, draft: key, confirmOwner: null }
      this.render()
      return
    }
    if (cap.draft === key && cap.confirmOwner === null) {
      this.capture = { ...cap, seq: this.captureSeq, draft: key, confirmOwner: owner }
      this.commitCapture()
      return
    }
    this.capture = { ...cap, seq: this.captureSeq, draft: key, confirmOwner: null }
    this.deps.toast?.(
      t(global ? 'ui.settings.bossKeyConflict' : 'ui.keys.conflict', {
        key: keyLabel(key, this.isMac),
        name: this.keyOwnerName(owner),
      }),
      'warn',
    )
    this.render()
  }

  /** 行内展开的第二行：草稿态＝说明 + 保存/取消；冲突态＝红字错误（role=alert） */
  private capturePanel(rowId: string): HTMLElement {
    const cap = this.capture
    const sub = document.createElement('div')
    sub.className = 'settings-key-sub'
    if (!cap) return sub
    const draft = cap.draft
    const owner = draft !== null ? this.captureConflictOwner(rowId, cap.global, draft) : null
    const confirmed = owner !== null && cap.confirmOwner === owner
    if (owner !== null && !confirmed && draft !== null) {
      const err = document.createElement('p')
      err.className = 'settings-key-err'
      err.setAttribute('role', 'alert')
      err.textContent = t('ui.settings.keysConflict', { key: keyLabel(draft, this.isMac), name: this.keyOwnerName(owner) })
      sub.append(err)
      return sub
    }
    const note = document.createElement('p')
    note.className = 'settings-key-note'
    note.textContent = t('ui.settings.keysNote')
    const save = this.captureAction('ui.settings.keysSave', 'save', () => {
      if (this.capture?.draft !== null) this.commitCapture()
    })
    save.disabled = draft === null
    const cancel = this.captureAction('ui.settings.keysCancel', 'cancel', () => this.cancelCapture())
    sub.append(note, save, cancel)
    return sub
  }

  private captureAction(label: MsgId, act: 'save' | 'cancel', run: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = act === 'save' ? 'settings-key-act settings-key-act--save' : 'settings-key-act'
    b.dataset.settingsCaptureAction = act
    b.textContent = t(label)
    // 保住录制框焦点：mousedown 一旦把焦点拿走，blur 会先取消录制、按钮还没等到 click 就被换掉
    b.addEventListener('mousedown', (e) => e.preventDefault())
    b.addEventListener('click', run)
    return b
  }

  /** 保存草稿键：命令键写对应归属的覆盖表；全局键经装配层注册（失败保留旧键并 toast） */
  private commitCapture(): void {
    const cap = this.capture
    if (!cap || cap.draft === null) return
    const { rowId, global, draft } = cap
    this.capture = null
    if (global) {
      const spec = this.globalKeys().find((s) => `global:${s.id}` === rowId)
      if (!spec) {
        this.render()
        return
      }
      void spec.patch(draft).then(
        () => this.render(),
        () => this.render(),
      )
      this.render()
      return
    }
    const target = keymapSettingsRows().find((r) => r.id === rowId)
    if (!target) {
      this.render()
      return
    }
    const p = this.deps.prefs()
    this.deps.patchKeys(target.scope, { ...(target.scope === 'library' ? p.libraryKeys : p.keys), [rowId]: draft })
    this.render()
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
      this.aiPanel = this.deps.createAiPanel(() => {
        this.selectTab('api')
        this.tabButtons.get('api')?.focus()
      })
      if (this.aiPlace !== null) this.aiPanel.goTo?.(this.aiPlace)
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
