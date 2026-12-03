/**
 * **设置面**（工具面）：偏好与键位在中心的一次露面。
 *
 * 两条口径：
 *   · **设置面不拥有数据**：主题走既有命令、键位覆盖写在设备偏好里（`prefs.keys`），
 *     这里只画与收手势——写路径全部经装配层给的回调，组件自己不落盘、不碰绑定表；
 *   · **一行一件事**：快捷键行读成「命令名 …… 键位」，改键位＝点键位、按新的。
 *     捕获期间整份按键归这一行（Esc 取消），别的命令不能被半路触发。
 */
import {
  eventKeyId,
  keyLabel,
  keymapSettingsRows,
  keyOwnerOf,
  validateUserKey,
} from '../../core/infra/bindings.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import {
  KIND_DECLS,
  addConnector,
  declOf,
  flatValues,
  removeConnector,
  updateConnector,
  validateConnector,
  type ConnectorRecord,
  type ConnectorState,
} from '../../core/connectors/connectors.ts'
import { renderIcon } from '../../view/icons.ts'
import type { SettingsSection } from '../../core/views/surface.ts'

/** 同步配置面板的最小接口（`SyncConfigPanel` 结构上满足；设置面不认识它的内部） */
export interface SettingsSyncPanel {
  readonly root: HTMLElement
  render: () => void
  refresh: () => Promise<void>
  dispose: () => void
}

/**
 * 面只消费的**两格偏好**（结构最小依赖：不 import 偏好层——组件不认识落盘形状，
 * 装配层给什么就是什么，主题三档与键位覆盖在这里就是全部）。
 */
interface SettingsPrefs {
  theme: 'system' | 'light' | 'dark'
  /** 界面语言（设备态）；null = 跟系统 */
  locale: 'zh' | 'en' | null
  /** 块下属性区的密度档 */
  propsDensity: 'summary' | 'list'
  keys: Record<string, string | null>
  /** 自动化投影的键位覆盖（库态）；按行的派生归属读写 */
  libraryKeys: Record<string, string | null>
  /** 连接器（设备态）：这台机器能连什么 */
  connectors: ConnectorState
  /** 这个库选中的连接器（库态；`undefined` ＝ 未选）；新建连接器时用它当前缀默认 */
  syncConnector?: string
  /** 打开关于页时是否自动检查更新（设备态） */
  updatesAuto: boolean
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

/** 更新桥（装配层给；web 演示版没有更新，不传就不画检查按钮） */
export interface SettingsUpdatesBridge {
  /** 静默拉状态（`force` 绕过 5 小时缓存）；不弹框 */
  status: (force: boolean) => Promise<SettingsUpdateStatus>
  /** 用户主动检查；结果与下载/安装询问仍走原生框 */
  check: () => Promise<SettingsUpdateStatus>
}

export interface SettingsFaceDeps {
  /** 现在的偏好（**活引用**：显示用现读，装配层写完不通知——面自己在动作后重画） */
  prefs: () => SettingsPrefs
  /** 应用身份：关于页在更新状态回来之前也要有东西可画 */
  identity: { version: string; platform: string; arch?: string }
  /** 更新桥（可选：没有就不画「检查更新」） */
  updates?: SettingsUpdatesBridge
  /** 写「打开关于页时自动检查」（设备态；装配层落盘） */
  patchUpdatesAuto: (auto: boolean) => void
  /** 命令面（主题直选走既有命令） */
  invoke: (name: string, args: Record<string, unknown>) => void
  /** 打开快捷键区前重建动作表（自动化可能新建/改名/删掉）；装配层给 */
  refreshKeyActions?: () => void
  /** 写键位覆盖（装配层：进对应那份偏好、注入绑定层、落盘；整表替换）；scope 派生自行的归属 */
  patchKeys: (scope: 'device' | 'library', next: Record<string, string | null>) => void
  /** 校验不过给一句实话（保留键／裸键／占用冲突） */
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  /**
   * **写连接器**：整份替换 ＋（若有）把密钥交给主进程钥匙串。
   *
   * 为什么密钥单独一个参数：`ConnectorState` 里没有装密钥的地方，
   * 所以「密钥该去哪」在调用点上是**显式**的——不会出现「顺手写进了设备状态」。
   */
  patchConnectors: (next: ConnectorState, secrets?: Record<string, string>, connectorId?: string) => void
  /** 测一条连接器（可选：主进程里发一次真请求；没有就不画「测试连接」） */
  testConnector?: (record: ConnectorRecord, secrets: Record<string, string>) => Promise<{ ok: boolean; reason?: string }>
  /**
   * 逻辑库 id（可选）：新建连接器时当前缀的默认值。
   * 同一个库的所有机器该用同一个前缀；默认成库 id 就无需用户手想。
   */
  libraryId?: () => string | undefined
  /** 造一份同步配置面板（装配层给；没有就不画同步节） */
  createSyncPanel?: (opts: { gotoConnectors: () => void }) => SettingsSyncPanel
}

/** 设置面的页：偏好、同步、连接、快捷键、关于各占一页（切法见 `renderBody`） */
export type SettingsTab = SettingsSection

const TABS: readonly { tab: SettingsSection; label: MsgId }[] = [
  { tab: 'interface', label: 'ui.settings.tab.interface' },
  { tab: 'sync', label: 'ui.settings.tab.sync' },
  { tab: 'connections', label: 'ui.settings.tab.connections' },
  { tab: 'keys', label: 'ui.settings.tab.keys' },
  { tab: 'about', label: 'ui.settings.tab.about' },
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
  /** 捕获冲突时已提示过的占用者（再按一遍才确认）；换行或取消即作废 */
  private confirmConflict: string | null = null
  private readonly isMac = /Mac|iPhone|iPad/.test(navigator.platform)
  /** 当前页：默认「界面」（最常用、最短的一页） */
  private activeTab: SettingsSection = 'interface'
  /** tab 条固定在上面（不随身体滚）；身体是唯一滚动区 */
  private readonly tabsEl: HTMLElement
  private readonly bodyEl: HTMLElement
  private readonly tabButtons = new Map<SettingsSection, HTMLButtonElement>()
  /** 同步配置面板：只在「连接」页活着；离开就收（恢复码不留在离开后的页里） */
  private syncPanel: SettingsSyncPanel | null = null
  /** 关于页的异步状态：换页/重建时用 token 丢弃过期回复 */
  private aboutToken = 0
  private aboutBusy = false
  /** 更新桥调用失败过：不能让「没查成」读成「还没查」 */
  private aboutFailed = false
  private aboutStatus: SettingsUpdateStatus | null = null
  private aboutStatusEl: HTMLElement | null = null
  private aboutBtnEl: HTMLButtonElement | null = null
  private aboutNotesEl: HTMLElement | null = null

  constructor(deps: SettingsFaceDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'settings-face'
    this.tabsEl = document.createElement('div')
    this.tabsEl.className = 'settings-tabs'
    this.tabsEl.setAttribute('role', 'tablist')
    this.bodyEl = document.createElement('div')
    this.bodyEl.className = 'settings-body'
    this.bodyEl.setAttribute('role', 'tabpanel')
    this.root.append(this.tabsEl, this.bodyEl)
  }

  mount(host: HTMLElement): void {
    host.replaceChildren(this.root)
    this.render()
  }

  /** 命令带页名进来时用（同步入口落「连接」页）；面没挂着也只是记下页名 */
  openSection(tab: SettingsSection): void {
    this.leaveSyncPanel(tab)
    this.activeTab = tab
    if (this.root.isConnected) this.render()
    this.bodyEl.scrollTop = 0
  }

  dispose(): void {
    this.capturingId = null
    this.confirmConflict = null
    this.syncPanel?.dispose()
    this.syncPanel = null
    // 关于页的异步回复到此作废（面已经拆了，不能再往里画）
    this.aboutToken += 1
    this.aboutBusy = false
    this.aboutStatusEl = null
    this.aboutBtnEl = null
    this.aboutNotesEl = null
    this.tabButtons.clear()
    this.root.replaceChildren()
  }

  render(): void {
    this.renderTabs()
    this.renderBody()
  }

  private renderTabs(): void {
    this.tabsEl.replaceChildren()
    this.tabButtons.clear()
    for (const { tab, label } of TABS) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'settings-tab'
      b.dataset.settingsTab = tab
      b.setAttribute('role', 'tab')
      b.textContent = t(label)
      b.addEventListener('click', () => this.selectTab(tab))
      this.tabsEl.append(b)
      this.tabButtons.set(tab, b)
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
  }

  private selectTab(tab: SettingsSection): void {
    if (tab === this.activeTab) return
    this.leaveSyncPanel(tab)
    this.activeTab = tab
    // 只换身体：tab 按钮原地更新，焦点不因切页丢掉
    this.paintTabs()
    this.renderBody()
    this.bodyEl.scrollTop = 0
  }

  /** 离开「同步」页就收掉同步面板：恢复码与解锁输入不跟着页带走 */
  private leaveSyncPanel(next: SettingsSection): void {
    if (this.activeTab === 'sync' && next !== 'sync') {
      this.syncPanel?.dispose()
      this.syncPanel = null
    }
  }

  private renderBody(): void {
    // 离开关于页：在途的静默检查/主动检查都不许再往已经换掉的身体里画
    if (this.activeTab !== 'about') {
      this.aboutToken += 1
      this.aboutBusy = false
      this.aboutStatusEl = null
      this.aboutBtnEl = null
      this.aboutNotesEl = null
    }
    switch (this.activeTab) {
      case 'interface':
        this.bodyEl.replaceChildren(this.sectionTheme(), this.sectionLanguage(), this.sectionPropsLine())
        return
      case 'keys':
        this.bodyEl.replaceChildren(this.bodyKeys())
        return
      case 'sync':
        this.bodyEl.replaceChildren(this.sectionSync())
        return
      case 'connections':
        this.bodyEl.replaceChildren(this.sectionConnectors())
        return
      case 'about':
        this.bodyEl.replaceChildren(this.sectionAbout())
        return
    }
  }

  /* ---------------------------------------------------------- 外观 */

  private sectionTheme(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    const title = document.createElement('h2')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.settings.appearance')
    sec.append(title)
    const row = document.createElement('div')
    row.className = 'settings-theme'
    row.dataset.settings = 'theme'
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
      row.append(b)
    }
    sec.append(row)
    return sec
  }

  /* ---------------------------------------------------------- 界面语言 */

  private sectionLanguage(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    const title = document.createElement('h2')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.settings.language')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.settings.languageHint')
    const row = document.createElement('div')
    row.className = 'settings-theme'
    row.dataset.settings = 'language'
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
      row.append(b)
    }
    sec.append(title, hint, row)
    return sec
  }

  /* ---------------------------------------------------------- 块下属性 */

  /**
   * **块下属性区的密度**（设备态）：一行摘要 / 一栏一行。
   *
   * 为什么这个开关在这里、不在属性定义页：它决定的是「**这一屏**读多密」，
   * 作用于所有块；放到某条属性的定义上就变成「这条占整行、那条挤半行」的混排，
   * 而且用户要为每一条属性回答同一个排版问题。定义页管的是值与格式。
   */
  private sectionPropsLine(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    const title = document.createElement('h2')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.settings.propsLine')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.settings.propsLineHint')
    const row = document.createElement('div')
    row.className = 'settings-theme'
    row.dataset.settings = 'props-line'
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
      row.append(b)
    }
    sec.append(title, hint, row)
    return sec
  }

  /* ---------------------------------------------------------- 快捷键 */

  private bodyKeys(): HTMLElement {
    // 自动化可能新建/改名/删掉：打开这一页时重建动作表，清单与解析都跟当前库一致
    this.deps.refreshKeyActions?.()
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    // 页名已经叫「快捷键」：正文不再重复一遍标题，只留操作提示
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.settings.keysHint')
    sec.append(hint)

    const list = document.createElement('div')
    list.className = 'settings-keys'
    list.dataset.settings = 'keys'
    for (const row of keymapSettingsRows()) list.append(this.keyRow(row))
    sec.append(list)
    return sec
  }

  private keyRow(row: ReturnType<typeof keymapSettingsRows>[number]): HTMLElement {
    const el = document.createElement('div')
    el.className = 'settings-key-row'
    el.dataset.settingsKey = row.id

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
      this.syncPanel = this.deps.createSyncPanel({
        // 没有连接器时直接跳到「连接」页（添加入口在那里，不复制第二个）
        gotoConnectors: () => this.selectTab('connections'),
      })
      this.syncPanel.render()
      // 钥匙状态是异步的：先画一帧（读不到就按「没有」画），问到再重画
      void this.syncPanel.refresh()
    } else {
      // 连接器增删/改名之后，同步面板的下拉要跟当前那份一致
      this.syncPanel.render()
    }
    sec.append(this.syncPanel.root)
    return sec
  }

  /* ---------------------------------------------------------- 连接器 */

  /**
   * **一条连接器一份配置，多处勾选**。
   *
   * 这一页只做两件事：列出／增删／改。**它不替别处选择**——
   * 「这个库同步到哪个桶」是同步页的事，这里只负责让被选的那条存在且可用。
   *
   * 表单由声明驱动（`KIND_DECLS`）：加一种连接器不改这个文件。
   */
  private sectionConnectors(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'connectors'
    const title = document.createElement('h2')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.settings.connectors')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.settings.connectorsHint')
    sec.append(title, hint)

    const state = this.connectorState()
    if (state.records.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'settings-hint settings-connectors-empty'
      empty.textContent = t('ui.settings.connectorsEmpty')
      sec.append(empty)
    } else {
      // 一组对象放一块 sunken 底里，条目之间用结构线分开——不各开一张卡片
      const list = document.createElement('div')
      list.className = 'settings-connectors'
      for (const rec of state.records) list.append(this.connectorCard(rec))
      sec.append(list)
    }

    // 添加：选一种类型（只列声明表里有的；没有可加的就整行不画）
    if (KIND_DECLS.length > 0) {
      const addRow = document.createElement('div')
      addRow.className = 'settings-connectors-add'
      for (const decl of KIND_DECLS) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'ui-btn'
        b.dataset.connectorAdd = decl.kind
        b.textContent = `${t('ui.settings.connectorsAdd')} · ${t(decl.label)}`
        b.addEventListener('click', () => {
          // 现取：上一次 blur 写回后这里可能已经不是渲染时的那一份
          /**
           * 前缀默认：**这个库已经在用的那个**（换了桶/重建连接器时不能悄悄换命名空间，
           * 否则旧数据看起来「消失」）；库还没连过 ⇒ 逻辑库 id（跨机可对齐）。
           */
          const selected = this.connectorOf(this.deps.prefs().syncConnector ?? '')
          const prefix = selected?.config.prefix || this.deps.libraryId?.()
          const next = addConnector(this.connectorState(), {
            kind: decl.kind,
            name: t(decl.label),
            ...(prefix ? { config: { prefix } } : {}),
          })
          this.deps.patchConnectors(next)
          this.render()
        })
        addRow.append(b)
      }
      sec.append(addRow)
    }
    return sec
  }

  /**
   * 一条连接器：抬头（类型 · 名字 · 删）＋ 声明驱动的字段 ＋ 密钥说明 ＋ 测试。
   *
   * **所有写回都现读 `prefs().connectors`**：卡片是渲染时快照，用户连着改两格时
   * 第二次读到的必须是第一次写回后的状态，否则前一格的修改会被旧快照盖掉。
   */
  private connectorCard(rec: ConnectorRecord): HTMLElement {
    const card = document.createElement('div')
    card.className = 'settings-connector'
    card.dataset.connector = rec.id

    const decl = declOf(rec.kind)
    const head = document.createElement('div')
    head.className = 'settings-connector-head'

    const badge = document.createElement('span')
    badge.className = 'settings-connector-kind'
    badge.textContent = decl ? t(decl.label) : rec.kind
    head.append(badge)

    const nameInput = document.createElement('input')
    nameInput.type = 'text'
    nameInput.className = 'ui-field settings-connector-name'
    nameInput.placeholder = t('ui.settings.connectorsNamePlaceholder')
    nameInput.value = rec.name
    nameInput.addEventListener('blur', () => this.commitConnectorName(rec.id, nameInput.value))
    head.append(nameInput)

    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'settings-connector-remove'
    del.textContent = t('ui.settings.connectorsRemove')
    del.addEventListener('click', () => {
      const cur = this.connectorOf(rec.id) ?? rec
      // 引用可能住在别处（同步、以后的 AI）；这一层不认识它们，所以只说清后果
      const ok = window.confirm(t('ui.settings.connectorsRemoveConfirm', { name: cur.name || cur.id }))
      if (!ok) return
      this.deps.patchConnectors(removeConnector(this.connectorState(), rec.id))
      this.render()
    })
    head.append(del)
    card.append(head)

    if (!decl) {
      // 更新版写的 kind：这台机器认不出。保留数据、说明原因，不给半截表单
      const note = document.createElement('p')
      note.className = 'settings-hint'
      note.textContent = t('connector.error.unknownKindNamed', { kind: rec.kind })
      card.append(note)
      return card
    }

    const state = this.connectorState()
    const values = flatValues(state, rec.id)
    const issues = validateConnector(rec)
    const bad = new Set(issues.map((i) => i.field))
    if (bad.has('name')) nameInput.dataset.bad = '1'

    const form = document.createElement('div')
    form.className = 'settings-connector-form'
    for (const f of decl.fields) {
      const row = document.createElement('label')
      row.className = 'settings-connector-field'
      row.dataset.connectorFieldRow = f.key
      if (bad.has(f.key)) row.classList.add('settings-connector-field--bad')

      const labelWrap = document.createElement('span')
      labelWrap.className = 'settings-connector-labelwrap'
      const label = document.createElement('span')
      label.className = 'settings-connector-label'
      label.textContent = t(f.label)
      labelWrap.append(label)
      if (f.hint) {
        // 解释是 chrome：退到 ⓘ＋tooltip，不占正文高度
        const info = document.createElement('span')
        info.className = 'settings-connector-info'
        info.dataset.tip = t(f.hint)
        info.setAttribute('aria-label', t(f.hint))
        info.setAttribute('role', 'img')
        info.tabIndex = 0
        renderIcon(info, 'lucide:info', 'info')
        labelWrap.append(info)
      }
      row.append(labelWrap)

      let input: HTMLInputElement | HTMLSelectElement
      if (f.type === 'select' && f.options) {
        const sel = document.createElement('select')
        sel.className = 'ui-field'
        for (const o of f.options) {
          const opt = document.createElement('option')
          opt.value = o.value
          opt.textContent = t(o.label)
          sel.append(opt)
        }
        sel.value = values[f.key] ?? f.default ?? f.options[0]?.value ?? ''
        sel.addEventListener('change', () => this.commitConnectorField(rec.id, f.key, sel.value))
        input = sel
      } else {
        const inp = document.createElement('input')
        inp.className = 'ui-field'
        inp.type = f.type === 'password' ? 'password' : 'text'
        /**
         * **密钥输入框永远渲染为空**：已保存的密钥不回显（不回显就没有「屏幕上的明文」
         * 这个泄漏面）。留空 ＝ 不改；想清空要在别处显式做。
         * 「有没有存过」读 `secretFields`（元信息在设备状态里），不读值。
         */
        inp.value = ''
        if (f.secret) {
          if (rec.secretFields?.includes(f.key)) inp.placeholder = '••••••••'
          else if (f.placeholder) inp.placeholder = f.placeholder
        } else {
          inp.value = values[f.key] ?? ''
          if (f.placeholder) inp.placeholder = f.placeholder
        }
        inp.addEventListener('blur', () => {
          if (f.secret && inp.value === '') return // 留空＝不改
          const typed = inp.value
          this.commitConnectorField(rec.id, f.key, typed)
          if (f.secret) {
            // 值已经交给钥匙串：不在渲染层的 DOM 里多留一份明文
            inp.value = ''
            inp.placeholder = '••••••••'
          }
        })
        input = inp
      }
      input.dataset.connectorField = f.key
      row.append(input)
      form.append(row)
    }
    card.append(form)

    if (decl.fields.some((f) => f.secret)) {
      const note = document.createElement('p')
      note.className = 'settings-hint settings-connector-secret-note'
      note.textContent = t('ui.settings.connectorsSecretNote')
      card.append(note)
    }

    // 校验信息有固定宿主：写回时就地刷新，不重画整张卡（否则正在输入的那一格会丢焦点）
    const issuesHost = document.createElement('div')
    issuesHost.className = 'settings-connector-issues-host'
    card.append(issuesHost)
    this.paintConnectorIssues(issuesHost, issues, rec)

    if (this.deps.testConnector) {
      const actions = document.createElement('div')
      actions.className = 'settings-connector-actions'
      const test = document.createElement('button')
      test.type = 'button'
      test.className = 'ui-btn settings-connector-test'
      test.textContent = t('ui.settings.connectorsTest')
      test.addEventListener('click', () => {
        const cur = this.connectorOf(rec.id)
        if (!cur) return
        test.disabled = true
        test.textContent = t('ui.settings.connectorsTesting')
        // 密钥由装配层从钥匙串取；面只递记录
        void this.deps.testConnector!(cur, {}).then((r) => {
          test.disabled = false
          test.textContent = t('ui.settings.connectorsTest')
          this.deps.toast?.(
            r.ok ? t('ui.settings.connectorsTestOk') : t('ui.settings.connectorsTestFail', { reason: r.reason ?? '' }),
            r.ok ? 'ok' : 'warn',
          )
        })
      })
      actions.append(test)
      card.append(actions)
    }
    return card
  }

  /** 现读这台机器上的连接器（卡片写回一律走这里，不用渲染时的快照） */
  private connectorState(): ConnectorState {
    return this.deps.prefs().connectors
  }

  private connectorOf(id: string): ConnectorRecord | undefined {
    return this.connectorState().records.find((r) => r.id === id)
  }

  /** 写名字：与字段写回同一条「现读」纪律 */
  private commitConnectorName(recId: string, value: string): void {
    const state = this.connectorState()
    const rec = state.records.find((r) => r.id === recId)
    if (!rec || value === rec.name) return
    const r = updateConnector(state, rec.id, flatValues(state, rec.id), value)
    this.deps.patchConnectors(r.state, r.secrets, rec.id)
    this.refreshConnectorCard(rec.id)
  }

  /** 写一格连接器字段（整份扁平值写回；密钥与配置由 `updateConnector` 分开） */
  private commitConnectorField(recId: string, key: string, value: string): void {
    const state = this.connectorState()
    const rec = state.records.find((r) => r.id === recId)
    if (!rec) return
    const flat = { ...flatValues(state, rec.id), [key]: value }
    const r = updateConnector(state, rec.id, flat, rec.name)
    this.deps.patchConnectors(r.state, r.secrets, rec.id)
    // 填入之后红框要当场消失：校验信息就地重算，不等切页重开
    this.refreshConnectorCard(rec.id)
  }

  /** 就地把这张卡的校验态刷新一遍（输入框不动，焦点不丢） */
  private refreshConnectorCard(recId: string): void {
    const card = [...this.bodyEl.querySelectorAll<HTMLElement>('.settings-connector')].find(
      (c) => c.dataset.connector === recId,
    )
    if (!card) return
    const rec = this.connectorOf(recId)
    if (!rec) {
      this.render()
      return
    }
    const issues = validateConnector(rec)
    const bad = new Set(issues.map((i) => i.field))
    const nameInput = card.querySelector<HTMLInputElement>('.settings-connector-name')
    if (nameInput) {
      if (bad.has('name')) nameInput.dataset.bad = '1'
      else delete nameInput.dataset.bad
    }
    for (const row of card.querySelectorAll<HTMLElement>('.settings-connector-field')) {
      row.classList.toggle('settings-connector-field--bad', bad.has(row.dataset.connectorFieldRow ?? ''))
    }
    // 刚存过密钥：那一格改为「有值」的占位（值本身不留）
    const decl = declOf(rec.kind)
    for (const f of decl?.fields ?? []) {
      if (!f.secret) continue
      const input = card.querySelector<HTMLInputElement>(`[data-connector-field="${f.key}"]`)
      if (!input) continue
      if (rec.secretFields?.includes(f.key)) input.placeholder = '••••••••'
      else if (f.placeholder) input.placeholder = f.placeholder
    }
    const host = card.querySelector<HTMLElement>('.settings-connector-issues-host')
    if (host) this.paintConnectorIssues(host, issues, rec)
  }

  private paintConnectorIssues(
    host: HTMLElement,
    issues: ReturnType<typeof validateConnector>,
    rec: ConnectorRecord,
  ): void {
    host.replaceChildren()
    host.hidden = issues.length === 0
    if (issues.length === 0) return
    const decl = declOf(rec.kind)
    const list = document.createElement('ul')
    list.className = 'settings-connector-issues'
    for (const i of issues) {
      const li = document.createElement('li')
      // 一句话要能指出是哪一格；只写「必填」×4 等于没说
      const field = i.field ? decl?.fields.find((f) => f.key === i.field)?.label : undefined
      li.textContent = field
        ? t('ui.settings.connectorIssue', { field: t(field), message: t(i.message) })
        : t(i.message)
      list.append(li)
    }
    host.append(list)
  }

  /* ---------------------------------------------------------- 关于 */

  /**
   * 关于 ＝「我在跑什么」＋「它从哪来」：身份、更新、来源。
   * 更新页是**拉取式**的：进来静默拉一次（5 小时缓存），点按钮才走原生检查/下载。
   */
  private sectionAbout(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'about'

    const name = document.createElement('div')
    name.className = 'settings-about-name'
    name.textContent = t('app.name')

    const meta = document.createElement('p')
    meta.className = 'settings-hint'
    meta.dataset.aboutMeta = ''
    const arch = this.deps.identity.arch ? ` ${this.deps.identity.arch}` : ''
    meta.textContent = `${t('ui.settings.about.version', { version: this.deps.identity.version })} · ${this.platformLabel()}${arch}`
    sec.append(name, meta)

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
    this.aboutStatusEl = line
    sec.append(update)

    const notes = document.createElement('div')
    notes.className = 'settings-about-notes'
    notes.dataset.aboutNotes = ''
    notes.hidden = true
    this.aboutNotesEl = notes
    sec.append(notes)

    if (this.deps.updates) {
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
      sec.append(auto)
    }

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
    const notesText = this.aboutStatus?.notes ?? ''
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
      if (notesText === '') notes.hidden = true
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
