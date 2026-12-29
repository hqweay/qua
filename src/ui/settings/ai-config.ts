/**
 * **设置 · AI**：模型连接、路由、工作流与工具配置。
 *
 * ## 八个入口各答一件事
 *
 * 连接：这台机器的模型服务。
 * 模型：默认路由与额度；工作流：配方、上下文与事件触发授权。
 * 工具：本机 Agent、Skills、MCP 与网页搜索。
 *
 * ## 面不拥有数据
 *
 * 读 `deps.ai()`（活引用），写全部经 `deps.saveAi`；密钥不进这份偏好，走
 * `deps.setSecret`／`deps.hasSecret`（主进程钥匙串），输入框永不回显。
 *
 * ## 失焦即整份保存
 *
 * 字段失焦就把这一条配置整份写回（配置是整体，端点／模型要一起对）。
 * 成功无声——转下一个字段时不该被 toast 打断；失败才就地标红。
 */
import '../../styles/ai-providers.css'
import '../../styles/ai-agents.css'
import '../../styles/ai-quota.css'
import '../../styles/ai-config.css'
import {
  GLOBAL_SYSTEM_PROMPT_MAX_CHARS,
  isAiConfigEnabled,
  normalizeGlobalSystemPrompt,
  type AiConfig,
  type AiModelPick,
  type AiPrefs,
} from '../../core/ai/config.ts'
import type { QuotaSnapshot } from '../../core/ai/quota.ts'
import { assistantConfigModelNames, assistantConfigModels, assistantDefaultTarget, assistantTargetLabel, splitAgentModel, toggleFavoriteModel } from '../../core/ai/assistant.ts'
import { assistantAcpCapabilities } from '../../core/ai/assistant-agent.ts'
import { aiRecipeLabel, allAiRecipes, builtinAiRecipes, enabledAiRecipes, renderAiRecipePrompt, unknownRawVariables, validateAiRecipe, type AiRecipe, type AiRecipeValues } from '../../core/ai/recipe.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { sameValue } from '../../core/infra/same-value.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { dirPickButton, setDirPickLabel } from '../chrome/dir-pick.ts'
import { PROPOSABLE_COMMANDS } from '../../core/commands/capabilities.ts'
import { DECL_BY_NAME } from '../../core/commands/decls.ts'
import type { AssistantModelChoice } from '../overlay/assistant-model-picker.ts'

import { renderIcon, type IconName } from '../../view/icons.ts'
import type { Row } from '../overlay/layers.ts'
import { settingGroup, settingRow } from './setting-row.ts'
import { AiProvidersView, configTitle, type AiProviderDeps } from './ai-providers.ts'
import { AiAgentsView, type AiAgentsBridge } from './ai-agents.ts'
import { AgentDetectionStore } from './agent-detection.ts'
import { AiAcpView, type AiAcpBridge } from './ai-acp.ts'
import { AiQuotaView } from './ai-quota.ts'
import {
  AiMcpView,
  AiSkillsView,
  AiWebView,
  type AiCapabilitiesDeps,
  type McpProbeView,
} from './ai-capabilities.ts'
import type { AgentSkillsSnapshot } from '../../core/ai/skills.ts'
import { enabledExternalMcpServers, type ExternalMcpServer } from '../../core/ai/mcp-servers.ts'
import type { AiWebPrefs, WebSearchOutcome } from '../../core/ai/web.ts'
import { openSettingsModelPicker, type SettingsModelPickerHandle } from './model-choice-picker.ts'

type AiAuthMode = 'ask' | 'off'
type RecipeContextKey = 'blocks' | 'children' | 'candidates'
type RecipeBudgetKey = 'maxBlocks' | 'maxChildren' | 'maxChars'

const RECIPE_CONTEXT_FIELDS: readonly { key: RecipeContextKey; label: MsgId }[] = [
  { key: 'blocks', label: 'ui.ai.recipeContext.blocks' },
  { key: 'children', label: 'ui.ai.recipeContext.children' },
  { key: 'candidates', label: 'ui.ai.recipeContext.candidates' },
]

const RECIPE_BUDGET_FIELDS: readonly { key: RecipeBudgetKey; label: MsgId }[] = [
  { key: 'maxBlocks', label: 'ui.ai.recipeBudget.maxBlocks' },
  { key: 'maxChildren', label: 'ui.ai.recipeBudget.maxChildren' },
  { key: 'maxChars', label: 'ui.ai.recipeBudget.maxChars' },
]

function infoTip(id: MsgId): HTMLElement {
  const el = document.createElement('span')
  el.className = 'ai-info'
  el.dataset.tip = t(id)
  el.setAttribute('aria-label', t(id))
  el.tabIndex = 0
  renderIcon(el, 'lucide:info', 'info', 'sm')
  return el
}

function sectionHead(titleId: MsgId, tipId: MsgId, extra?: HTMLElement): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'ai-section-intro'
  const head = document.createElement('div')
  head.className = 'ai-sec-head'
  const title = document.createElement('h2')
  title.className = 'settings-sec-title'
  title.textContent = t(titleId)
  head.append(title, infoTip(tipId))
  if (extra) head.append(extra)
  const desc = document.createElement('p')
  desc.className = 'settings-hint ai-section-desc'
  desc.textContent = t(tipId)
  wrap.append(head, desc)
  return wrap
}

/** 面板要用的事实与动作（装配层给；面不认识存储与 IPC） */
export interface AiConfigDeps extends AiProviderDeps, AiAgentsBridge, AiAcpBridge {
  /** 这个宿主能不能调模型（web 没有桥） */
  available?: () => boolean
  /** 现在的自定义配方（内置配方由 allAiRecipes 并入） */
  aiRecipes: () => readonly AiRecipe[]
  /** 只写自定义配方 */
  saveAiRecipes: (next: readonly AiRecipe[]) => void
  /** 右键菜单里展示哪些 AI 配方（库态，配方卡头开关写）；缺省＝全部内置 */
  aiMenuRecipes: () => readonly string[] | undefined
  saveAiMenuRecipes: (ids: readonly string[]) => void
  /** 常开多选菜单：勾选即回写，菜单不关（与自动化步骤菜单同一条原语） */
  openMenu: (rows: Row[], onPick: (row: Row) => void, title: string, keepOpen?: boolean) => { setRows(rows: Row[]): void }
  /** 字段定义（配方「读哪些属性」的多选候选） */
  propertyDefs?: () => readonly { id: string; label: string }[]
  /** 图标选择器（配方自己的脸；与块脸/选项图标同一份目录） */
  pickIcon?: (anchor: DOMRect, current: string, onPick: (icon: string) => void, trigger?: HTMLElement) => void
  /** 配方级模型覆盖（设备态，按库态配方 id 索引） */
  recipeModel: (recipeId: string) => AiModelPick | undefined
  saveRecipeModel: (recipeId: string, pick: AiModelPick | undefined) => void
  /** 生成新配方 id（装配层给；组件不造 id） */
  newRecipeId: () => string
  /** 设备侧的问模型确认档（不进库） */
  aiAuthMode: () => AiAuthMode
  saveAiAuthMode: (next: AiAuthMode) => void
  /** 读取一条模型配置的实际额度（装配层走主进程；web 宿主回落为不支持） */
  readQuota?: (cfg: AiConfig) => Promise<QuotaSnapshot>
  /** Agent Skills / 外部 MCP / 网页工具三页的桥（装配层给） */
  skills?: () => AgentSkillsSnapshot
  refreshSkills?: () => Promise<AgentSkillsSnapshot | void>
  loadSkillBody?: (skill: import('../../core/ai/skills.ts').AgentSkill) => Promise<import('../../core/ai/skills.ts').SkillBodyResult | null> | import('../../core/ai/skills.ts').SkillBodyResult | null
  locateBlock?: (id: string) => void
  openMachineSettings?: () => void
  mcpProbe?: (server: ExternalMcpServer) => Promise<McpProbeView>
  webTest?: (cfg: AiWebPrefs, query: string) => Promise<WebSearchOutcome>
}

type AiTab = 'providers' | 'agents' | 'quota' | 'model' | 'recipes' | 'skills' | 'mcp' | 'web'

const AI_TABS: readonly { tab: AiTab; label: MsgId; icon: string }[] = [
  { tab: 'providers', label: 'ui.ai.tab.providers', icon: 'plug-zap' },
  { tab: 'model', label: 'ui.ai.tab.model', icon: 'sparkles' },
  { tab: 'agents', label: 'ui.ai.tab.agents', icon: 'bot' },
  { tab: 'quota', label: 'ui.ai.tab.quota', icon: 'chart-no-axes-column-increasing' },
  { tab: 'recipes', label: 'ui.ai.tab.recipes', icon: 'list-checks' },
  { tab: 'skills', label: 'ui.ai.tab.skills', icon: 'book-open' },
  { tab: 'mcp', label: 'ui.ai.tab.mcp', icon: 'cable' },
  { tab: 'web', label: 'ui.ai.tab.web', icon: 'globe' },
]

type RecipeDraft =
  | { kind: 'create'; recipe: AiRecipe; menu: boolean }
  | { kind: 'edit'; recipe: AiRecipe; base: AiRecipe; menu: boolean; baseMenu: boolean }

export class AiConfigPanel {
  readonly root: HTMLElement
  private readonly deps: AiConfigDeps
  private readonly providers: AiProvidersView
  private readonly agentStore: AgentDetectionStore
  private readonly agents: AiAgentsView
  private readonly acp: AiAcpView
  private readonly quota: AiQuotaView
  private readonly skillsView: AiSkillsView
  private readonly mcpView: AiMcpView
  private readonly webView: AiWebView
  private readonly overviewEl: HTMLElement
  private readonly tabsEl: HTMLElement
  private readonly bodyEl: HTMLElement
  private readonly tabButtons = new Map<AiTab, HTMLButtonElement>()
  private readonly overviewCards = new Map<string, { button: HTMLButtonElement; value: HTMLSpanElement }>()
  private activeTab: AiTab = 'providers'
  private openRecipeId: string | null = null
  private readonly recipeDrafts = new Map<string, RecipeDraft>()
  private modelPicker: SettingsModelPickerHandle | null = null
  private promptCard?: HTMLElement
  private disposed = false

  constructor(deps: AiConfigDeps) {
    this.deps = {
      ...deps,
      saveAi: (next) => {
        deps.saveAi(next)
        this.renderOverview()
      },
      saveDefaultModel: (next) => {
        deps.saveDefaultModel(next)
        this.renderOverview()
      },
      saveAiAuthMode: (next) => {
        deps.saveAiAuthMode(next)
        this.renderOverview()
      },
    }
    this.providers = new AiProvidersView(this.deps)
    this.agentStore = new AgentDetectionStore(deps)
    this.acp = new AiAcpView(this.deps)
    this.agents = new AiAgentsView({ ...this.deps, showMoreAgents: () => this.acp.focusPicker() }, this.agentStore)
    this.quota = new AiQuotaView(this.deps)
    const capDeps = this.deps as AiConfigDeps & AiCapabilitiesDeps
    this.skillsView = new AiSkillsView(capDeps)
    this.mcpView = new AiMcpView(capDeps)
    this.webView = new AiWebView(capDeps)
    this.root = document.createElement('div')
    this.root.className = 'ai-config'
    this.overviewEl = document.createElement('section')
    this.overviewEl.className = 'ai-config-overview'
    this.overviewEl.setAttribute('aria-label', t('ui.ai.overview.title'))
    this.tabsEl = document.createElement('div')
    this.tabsEl.className = 'ai-config-tabs'
    this.tabsEl.setAttribute('role', 'tablist')
    this.tabsEl.setAttribute('aria-label', t('ui.settings.tab.ai'))
    this.bodyEl = document.createElement('div')
    this.bodyEl.className = 'ai-config-tab-body'
    this.bodyEl.id = 'ai-config-tab-body'
    this.root.append(this.overviewEl, this.tabsEl, this.bodyEl)
    this.buildOverview()
    this.agentStore.subscribe(() => this.renderOverview())
    this.buildTabs()
  }

  mount(host: HTMLElement): void {
    host.replaceChildren(this.root)
    this.render()
  }

  /** 密钥状态是异步的：问到再按 id 更新当前编辑区，不重画整棵树 */
  async refresh(): Promise<void> {
    if (this.disposed) return
    await this.providers.refreshSecrets()
  }

  dispose(): void {
    this.disposed = true
    this.closeModelPicker()
    this.providers.dispose()
    this.agents.dispose()
    this.agentStore.dispose()
    this.acp.dispose()
    this.quota.dispose()
    this.skillsView.dispose()
    this.mcpView.dispose()
    this.webView.dispose()
    this.root.replaceChildren()
  }

  private buildTabs(): void {
    this.tabsEl.replaceChildren()
    this.tabButtons.clear()
    for (const { tab, label, icon: iconName } of AI_TABS) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ai-config-tab'
      b.id = `ai-config-tab-${tab}`
      b.dataset.aiTab = tab
      b.setAttribute('role', 'tab')
      b.setAttribute('aria-controls', this.bodyEl.id)
      const labelEl = document.createElement('span')
      labelEl.className = 'ai-config-tab-label ui-ellipsis'
      labelEl.textContent = t(label)
      b.title = t(label)
      const icon = document.createElement('span')
      icon.className = 'ai-config-tab-icon'
      icon.setAttribute('aria-hidden', 'true')
      renderIcon(icon, `lucide:${iconName}`, 'circle-help', 'sm')
      b.append(icon, labelEl)
      b.addEventListener('click', () => this.selectTab(tab))
      b.addEventListener('keydown', (e) => this.onTabKey(e))
      this.tabsEl.append(b)
      this.tabButtons.set(tab, b)
    }
  }

  private onTabKey(e: KeyboardEvent): void {
    const index = AI_TABS.findIndex((x) => x.tab === this.activeTab)
    let next = index
    if (e.key === 'ArrowRight') next = (index + 1) % AI_TABS.length
    else if (e.key === 'ArrowLeft') next = (index - 1 + AI_TABS.length) % AI_TABS.length
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const buttons = [...this.tabButtons.values()]
      const columns = buttons.findIndex(button => button.offsetTop !== buttons[0]!.offsetTop)
      if (columns < 1) return
      const delta = e.key === 'ArrowDown' ? columns : -columns
      next = (index + delta + AI_TABS.length) % AI_TABS.length
    } else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = AI_TABS.length - 1
    else return
    e.preventDefault()
    const target = AI_TABS[next]
    if (!target) return
    this.selectTab(target.tab)
    this.tabButtons.get(target.tab)?.focus()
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

  /** 停在哪个子页；面板每次离开都重建，位置由设置面记着 */
  place(): string {
    return this.activeTab
  }

  goTo(place: string): void {
    const tab = AI_TABS.find((x) => x.tab === place)?.tab
    if (tab) this.selectTab(tab)
  }

  private selectTab(tab: AiTab): void {
    if (tab === this.activeTab) return
    this.activeTab = tab
    this.paintTabs()
    this.renderBody()
  }

  render(): void {
    if (this.disposed) return
    if (this.deps.available && !this.deps.available()) {
      const hint = document.createElement('p')
      hint.className = 'sync-hint'
      hint.textContent = t('ui.ai.noBridge')
      this.root.replaceChildren(hint)
      return
    }
    if (this.root.childElementCount === 0) this.root.append(this.overviewEl, this.tabsEl, this.bodyEl)
    this.renderOverview()
    this.paintTabs()
    this.renderBody()
    void this.providers.refreshSecrets(true)
    void this.agentStore.ensure()
  }

  private renderOverview(): void {
    if (this.disposed || this.overviewCards.size === 0) return
    const ai = this.deps.ai()
    const target = assistantDefaultTarget(ai)
    const routeDetail = target ? assistantTargetLabel(ai, target) : t('ui.ai.overview.noRoute')
    const authMode = this.deps.aiAuthMode() === 'off' ? 'off' : 'ask'
    const supported = this.agentStore.supported()
    const loaded = this.agentStore.isLoaded()
    const readyCount = loaded
      ? this.agentStore.detectionsOf().filter((item) => item.install === 'ready' && item.login === 'logged-in').length
      : 0
    const enabledAcp = ai.acpInstances?.filter(instance => instance.enabled) ?? []
    const connected = enabledAcp.filter(instance => assistantAcpCapabilities(ai, instance)).length
    const totalReady = readyCount + connected
    let agentDetail = t('ui.ai.overview.agentNone')
    if (connected) agentDetail = t('ui.ai.overview.agentConnected', { count: totalReady })
    else if (!supported) agentDetail = t('ui.ai.overview.agentUnavailable')
    else if (!loaded) agentDetail = t('ui.ai.overview.agentLoading')
    else if (readyCount) agentDetail = t('ui.ai.overview.agentReady', { count: readyCount })
    else if (enabledAcp.length) agentDetail = t('ui.ai.overview.agentUnchecked', { count: enabledAcp.length })
    this.updateOverviewCard('route', routeDetail, target ? 'set' : 'missing')
    const servers = ai.mcpServers ?? []
    const enabled = enabledExternalMcpServers(servers).length
    const external = servers.length
      ? t('ui.ai.overview.mcpCount', { enabled, total: servers.length })
      : t('ui.ai.overview.mcpEmpty')
    this.updateOverviewCard('external', external, enabled ? 'set' : 'neutral')
    this.updateOverviewCard('auth', t(authMode === 'off' ? 'ui.ai.overview.off' : 'ui.ai.overview.ask'), authMode)
    this.updateOverviewCard('agents', agentDetail, totalReady > 0 ? 'set' : 'neutral')
  }

  private buildOverview(): void {
    const cards = document.createElement('div')
    cards.className = 'ai-config-overview-cards'
    cards.append(
      this.overviewCard('route', 'sparkles', 'ui.ai.overview.route', 'model'),
      this.overviewCard('agents', 'bot', 'ui.ai.overview.agentStatus', 'agents'),
      this.overviewCard('auth', 'shield-check', 'ui.ai.overview.eventAccess', 'recipes'),
      this.overviewCard('external', 'cable', 'ui.ai.overview.mcp', 'mcp'),
    )
    this.overviewEl.append(cards)
  }

  private updateOverviewCard(key: string, value: string, state: string): void {
    const refs = this.overviewCards.get(key)
    if (!refs) return
    const label = refs.button.querySelector<HTMLElement>('.ai-config-overview-label')?.textContent ?? ''
    refs.value.textContent = value
    refs.value.title = value
    refs.button.dataset.state = state
    refs.button.title = `${label}: ${value}`
    refs.button.setAttribute('aria-label', `${label}: ${value}`)
  }

  private overviewCard(key: string, iconName: string, labelId: MsgId, tab: AiTab): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'ai-config-overview-card'
    button.dataset.aiOverview = tab
    button.dataset.aiOverviewCard = key
    button.setAttribute('aria-label', t(labelId))
    const icon = document.createElement('span')
    icon.className = 'ai-config-overview-icon'
    icon.setAttribute('aria-hidden', 'true')
    renderIcon(icon, `lucide:${iconName}`, 'circle-help', 'sm')
    const text = document.createElement('span')
    text.className = 'ai-config-overview-text'
    const label = document.createElement('span')
    label.className = 'ai-config-overview-label'
    label.textContent = t(labelId)
    const detail = document.createElement('span')
    detail.className = 'ai-config-overview-value ui-ellipsis'
    text.append(label, detail)
    const jump = document.createElement('span')
    jump.className = 'ai-config-overview-jump'
    jump.setAttribute('aria-hidden', 'true')
    renderIcon(jump, 'lucide:chevron-right', 'chevron-right', 'sm')
    button.append(icon, text, jump)
    button.addEventListener('click', () => this.selectTab(tab))
    this.overviewCards.set(key, { button, value: detail })
    return button
  }

  private renderBody(): void {
    this.closeModelPicker()
    this.bodyEl.setAttribute('role', 'tabpanel')
    this.bodyEl.setAttribute('aria-labelledby', `ai-config-tab-${this.activeTab}`)
    switch (this.activeTab) {
      case 'providers': {
        const sec = document.createElement('section')
        sec.className = 'settings-sec ai-providers-sec'
        sec.dataset.settings = 'ai-configs'
        const host = document.createElement('div')
        host.className = 'ai-providers-host'
        // 先接上模型，别的才有意义
        sec.append(sectionHead('ui.ai.section', 'ui.ai.sectionHint'), host)
        this.bodyEl.replaceChildren(sec)
        this.providers.mount(host)
        break
      }
      case 'model':
        this.bodyEl.replaceChildren(this.sectionModel(this.deps.ai()))
        break
      case 'recipes':
        this.bodyEl.replaceChildren(this.sectionRecipes())
        break
      case 'agents': {
        const sec = document.createElement('section')
        sec.className = 'settings-sec ai-agents-sec'
        sec.dataset.settings = 'ai-agents'
        const agentsHost = document.createElement('div')
        agentsHost.className = 'ai-agents-host'
        const acpHost = document.createElement('div')
        acpHost.className = 'ai-acp-host'
        sec.append(agentsHost, acpHost)
        this.bodyEl.replaceChildren(sec)
        this.agents.mount(agentsHost)
        this.acp.mount(acpHost)
        break
      }
      case 'quota': {
        const sec = document.createElement('section')
        sec.className = 'settings-sec ai-quota-sec'
        sec.dataset.settings = 'ai-quota'
        const host = document.createElement('div')
        host.className = 'ai-quota-host'
        sec.append(host)
        this.bodyEl.replaceChildren(sec)
        this.quota.mount(host)
        break
      }
      case 'skills': {
        const sec = document.createElement('section')
        sec.className = 'settings-sec ai-cap-sec'
        sec.dataset.settings = 'ai-skills'
        const host = document.createElement('div')
        sec.append(host)
        this.bodyEl.replaceChildren(sec)
        this.skillsView.mount(host)
        break
      }
      case 'mcp': {
        const sec = document.createElement('section')
        sec.className = 'settings-sec ai-cap-sec'
        sec.dataset.settings = 'ai-mcp'
        const host = document.createElement('div')
        sec.append(host)
        this.bodyEl.replaceChildren(sec)
        this.mcpView.mount(host)
        break
      }
      case 'web': {
        const sec = document.createElement('section')
        sec.className = 'settings-sec ai-cap-sec'
        sec.dataset.settings = 'ai-web'
        const host = document.createElement('div')
        sec.append(host)
        this.bodyEl.replaceChildren(sec)
        this.webView.mount(host)
        break
      }
    }
  }

/* ---------------------------------------------------------- 全局系统提示词 */

  private globalPromptCard(): HTMLElement {
    const ai = this.deps.ai()
    const card = document.createElement('section')
    card.className = 'ai-cap-card ai-global-prompt'
    card.dataset.aiGlobalPrompt = ''
    const title = document.createElement('h3')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.ai.globalPrompt.title')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.ai.globalPrompt.hint')
    const label = document.createElement('label')
    label.className = 'settings-label'
    label.textContent = t('ui.ai.globalPrompt.label')
    const textarea = document.createElement('textarea')
    textarea.className = 'ui-field ai-cap-textarea'
    textarea.id = 'ai-global-system-prompt'
    textarea.rows = 4
    textarea.spellcheck = false
    textarea.dataset.aiGlobalPromptInput = ''
    textarea.placeholder = t('ui.ai.globalPrompt.placeholder')
    textarea.value = ai.globalSystemPrompt ?? ''
    label.htmlFor = textarea.id
    const fieldRow = document.createElement('div')
    fieldRow.className = 'ai-cap-field'
    fieldRow.append(label, textarea)
    const meta = document.createElement('p')
    meta.className = 'settings-hint ai-cap-meta'
    const syncMeta = (): void => {
      meta.textContent = t('ui.ai.globalPrompt.count', {
        n: String(textarea.value.length),
        max: String(GLOBAL_SYSTEM_PROMPT_MAX_CHARS),
      })
    }
    textarea.addEventListener('input', syncMeta)
    syncMeta()
    const actions = document.createElement('div')
    actions.className = 'ai-cap-actions'
    const save = document.createElement('button')
    save.type = 'button'
    save.className = 'ui-btn sync-primary'
    save.dataset.aiGlobalPromptSave = ''
    const icon = document.createElement('span')
    icon.className = 'ai-cap-btn-icon'
    renderIcon(icon, 'lucide:circle-check', 'circle-check', 'sm')
    save.append(icon, document.createTextNode(t('ui.ai.globalPrompt.save')))
    const persist = (): void => {
      const clean = normalizeGlobalSystemPrompt(textarea.value)
      const next: AiPrefs = { ...this.deps.ai() }
      if (clean !== '') next.globalSystemPrompt = clean
      else delete next.globalSystemPrompt
      this.deps.saveAi(next)
      textarea.value = clean
      syncMeta()
      this.deps.toast?.(t('ui.ai.globalPrompt.saved'), 'ok')
    }
    save.addEventListener('click', persist)
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        persist()
      }
    })
    actions.append(save)
    card.append(title, hint, fieldRow, meta, actions)
    return card
  }

  /** 一颗开关一行：`on` 现读，`set` 写回一份偏好 */
  private toggleRow(o: { name: string; label: MsgId; hint: MsgId; on: (ai: AiPrefs) => boolean; set: (ai: AiPrefs, on: boolean) => void }): HTMLElement {
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'ui-switch'
    toggle.dataset.aiToggle = o.name
    toggle.setAttribute('role', 'switch')
    toggle.setAttribute('aria-label', t(o.label))
    const paint = (): void => toggle.setAttribute('aria-checked', String(o.on(this.deps.ai())))
    paint()
    toggle.addEventListener('click', () => {
      const next: AiPrefs = { ...this.deps.ai() }
      o.set(next, !o.on(next))
      this.deps.saveAi(next)
      paint()
    })
    return settingRow({ title: o.label, desc: o.hint, control: toggle })
  }

  private assistantRows(): HTMLElement {
    const rows = document.createElement('div')
    rows.className = 'settings-rows'
    rows.append(
      this.toggleRow({
        name: 'page',
        label: 'ui.ai.page.label',
        hint: 'ui.ai.page.hint',
        on: (ai) => ai.startWithPage !== false,
        set: (ai, on) => {
          if (on) delete ai.startWithPage
          else ai.startWithPage = false
        },
      }),
    )
    return rows
  }

  private advancedSettings(): HTMLElement {
    const advanced = document.createElement('details')
    advanced.className = 'ai-config-advanced'
    const summary = document.createElement('summary')
    summary.textContent = t('ui.ai.advancedSettings')
    const toggle = this.toggleRow({
      name: 'delegation',
      label: 'ui.ai.delegation.toggleLabel',
      hint: 'ui.ai.delegation.hint',
      on: (ai) => ai.delegation === true,
      set: (ai, on) => {
        if (on) ai.delegation = true
        else delete ai.delegation
      },
    })
    toggle.dataset.settings = 'ai-delegation'
    advanced.append(summary, settingGroup({ title: 'ui.ai.delegation.title', name: 'ai-delegation' }, [toggle]))
    return advanced
  }

/* ---------------------------------------------------------- 模型 */

  private closeModelPicker(): void {
    this.modelPicker?.destroy()
    this.modelPicker = null
  }

  /** 设置页模型候选：按配置分组；停用配置保留但禁用；值统一为 `configId:model`（与收藏/最近同形） */
  private modelChoices(ai: AiPrefs): AssistantModelChoice[] {
    const out: AssistantModelChoice[] = []
    for (const cfg of ai.configs) {
      const providerName = configTitle(cfg)
      const enabled = isAiConfigEnabled(cfg)
      const models = assistantConfigModels(cfg)
      const names = assistantConfigModelNames(ai, cfg)
      const add = (model: string): void => {
        const split = splitAgentModel(cfg.agent, model)
        const name = model !== '' ? model : t('ui.ai.modelUnset')
        out.push({
          value: `${cfg.id}:${model}`,
          label: `${providerName} · ${name}${enabled ? '' : ` · ${t('ui.ai.providerDisabled')}`}`,
          providerKey: cfg.id,
          providerName,
          modelName: names?.get(model) || split.modelName,
          ...(cfg.agent !== undefined ? { agent: cfg.agent } : {}),
          ...(split.subProvider !== undefined ? { subProvider: split.subProvider } : {}),
          ...(!enabled ? { disabled: true } : {}),
          favoriteable: model !== '',
        })
      }
      if (models.length === 0) add('')
      else for (const model of models) add(model)
    }
    return out
  }

  private pickFromModelValue(v: string): AiModelPick | undefined {
    if (v === '') return undefined
    const at = v.indexOf(':')
    if (at <= 0) return undefined
    const configId = v.slice(0, at)
    const model = v.slice(at + 1)
    return configId ? { configId, ...(model ? { model } : {}) } : undefined
  }

  /** 把一条 pick 写成选项值；没写模型的 pick 用该配置的实际默认模型对照 */
  private modelValueOfPick(ai: AiPrefs, pick: AiModelPick | undefined): string {
    if (!pick) return ''
    const cfg = ai.configs.find((c) => c.id === pick.configId)
    if (!cfg) return ''
    if (pick.model !== undefined) return `${cfg.id}:${pick.model}`
    const model = cfg.defaultModel || cfg.models[0] || ''
    return `${cfg.id}:${model}`
  }

  /** 触发按钮上的人话：选项表里没有的旧选择（手填模型/停用配置/空模型）也要说真话，不冒充「自动」 */
  private modelLabelForPick(ai: AiPrefs, pick: AiModelPick | undefined, autoLabel: string): string {
    if (!pick) return autoLabel
    const cfg = ai.configs.find((c) => c.id === pick.configId)
    if (!cfg) return t('ui.ai.missingModelConfig')
    const model = pick.model ?? (cfg.defaultModel || cfg.models[0] || t('ui.ai.modelUnset'))
    const name = assistantConfigModelNames(ai, cfg)?.get(model) || model
    return `${configTitle(cfg)} · ${name}${isAiConfigEnabled(cfg) ? '' : ` · ${t('ui.ai.providerDisabled')}`}`
  }

  private openModelChoicePicker(args: {
    id: string
    trigger: HTMLElement
    autoLabel: string | null
    selected: string
    onChoose: (value: string) => void
  }): void {
    this.closeModelPicker()
    const ai = this.deps.ai()
    const leading: AssistantModelChoice[] = args.autoLabel === null
      ? []
      : [{
          value: '',
          label: args.autoLabel,
          providerKey: '__auto__',
          providerName: t('ui.ai.model'),
          modelName: args.autoLabel,
          favoriteable: false,
        }]
    this.modelPicker = openSettingsModelPicker({
      id: args.id,
      trigger: args.trigger,
      choices: this.modelChoices(ai),
      leading,
      selected: args.selected,
      favorites: () => this.deps.ai().favoriteModels ?? [],
      recent: () => this.deps.recentModels(),
      onChoose: value => {
        args.onChoose(value)
      },
      onToggleFavorite: value => {
        const cur = this.deps.ai()
        const favorites = toggleFavoriteModel(cur.favoriteModels, value)
        const next: AiPrefs = { ...cur }
        if (favorites.length > 0) next.favoriteModels = favorites
        else delete next.favoriteModels
        this.deps.saveAi(next)
      },
      onClose: () => {
        this.modelPicker = null
      },
    })
  }

  /** 多选原语：一行「标签 ＋ 已选摘要」，点开是常开勾选菜单（不改几何） */
  private multiRow(
    labelId: MsgId,
    options: readonly { value: string; label: string }[],
    initial: ReadonlySet<string>,
    onChange: (next: Set<string>) => void,
    dataAttr: string,
  ): HTMLElement {
    const row = document.createElement('div')
    row.className = 'sync-row ai-scene-row'
    const lab = document.createElement('span')
    lab.className = 'settings-label'
    lab.textContent = t(labelId)
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-field ai-multi'
    btn.dataset[dataAttr] = ''
    btn.setAttribute('aria-label', t(labelId))
    const text = document.createElement('span')
    text.className = 'ui-ellipsis'
    const chev = document.createElement('span')
    renderIcon(chev, 'lucide:chevron-down', 'chevron-down', 'sm')
    btn.append(text, chev)
    const set = new Set(initial)
    const sync = (): void => {
      const names = options.filter((o) => set.has(o.value)).map((o) => o.label)
      text.textContent = names.length > 0 ? names.join('、') : t('ui.ai.multiEmpty')
      lab.title = text.textContent
    }
    const rows = (): Row[] =>
      options.map((o) => ({
        id: o.value,
        label: o.label,
        icon: set.has(o.value) ? 'lucide:check' : 'lucide:circle',
      }))
    btn.addEventListener('click', () => {
      const handle = this.deps.openMenu(
        rows(),
        (picked) => {
          if (set.has(picked.id)) set.delete(picked.id)
          else set.add(picked.id)
          sync()
          onChange(new Set(set))
          handle.setRows(rows())
        },
        t(labelId),
        true,
      )
    })
    sync()
    row.append(lab, btn)
    return row
  }

  private sectionModel(ai: AiPrefs): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'ai-model'
    sec.append(sectionHead('ui.ai.tab.model', 'ui.ai.modelHint'))

    const row = document.createElement('div')
    row.className = 'sync-row ai-scene-row'
    const lab = document.createElement('span')
    lab.className = 'settings-label'
    lab.textContent = t('ui.ai.model')
    const pick = ai.defaultModel
    const autoLabel = t('ui.ai.modelAuto')
    const current = this.modelValueOfPick(ai, pick)
    const warning = document.createElement('p')
    warning.className = 'settings-hint sync-hint--warn'
    warning.dataset.aiDefaultWarning = ''
    warning.textContent = t('ui.ai.defaultDisabledHint')
    const explicitCfg = pick ? ai.configs.find((c) => c.id === pick.configId) : undefined
    warning.hidden = !(explicitCfg !== undefined && !isAiConfigEnabled(explicitCfg))

    const updateWarning = (nextPick: AiModelPick | undefined): void => {
      const live = this.deps.ai()
      const nextCfg = nextPick ? live.configs.find((c) => c.id === nextPick.configId) : undefined
      warning.hidden = !(nextCfg !== undefined && !isAiConfigEnabled(nextCfg))
    }

    const sel = dirPickButton({
      className: 'ui-field',
      ariaLabel: t('ui.ai.model'),
      label: this.modelLabelForPick(ai, pick, autoLabel),
      chevron: true,
      onOpen: (btn) => {
        const live = this.deps.ai()
        this.openModelChoicePicker({
          id: 'ai-default-model-picker',
          trigger: btn,
          autoLabel,
          selected: this.modelValueOfPick(live, live.defaultModel),
          onChoose: (v) => {
            const nextPick = this.pickFromModelValue(v)
            this.deps.saveDefaultModel(nextPick)
            btn.value = v
            setDirPickLabel(btn, this.modelLabelForPick(this.deps.ai(), nextPick, autoLabel))
            updateWarning(nextPick)
          },
        })
      },
    })
    sel.value = current
    sel.dataset.aiDefaultModel = ''
    row.append(lab, sel)
    sec.append(row, warning)

    if (ai.configs.length === 0) {
      const hint = document.createElement('p')
      hint.className = 'settings-hint'
      hint.textContent = t('ui.ai.modelNoConfig')
      sec.append(hint)
    } else if (!ai.configs.some((c) => isAiConfigEnabled(c))) {
      const hint = document.createElement('p')
      hint.className = 'settings-hint'
      hint.textContent = t('ui.ai.noEnabled')
      sec.append(hint)
    }

    this.promptCard ??= this.globalPromptCard()
    sec.append(this.assistantRows(), this.promptCard)

    const recipes = document.createElement('button')
    recipes.type = 'button'
    recipes.className = 'ui-btn'
    recipes.dataset.openAiRecipes = ''
    recipes.textContent = t('ui.ai.recipeOpen')
    recipes.addEventListener('click', () => {
      this.selectTab('recipes')
      this.tabButtons.get('recipes')?.focus()
    })
    sec.append(
      settingRow({ title: 'ui.ai.recipeOverrides', desc: 'ui.ai.recipeOverridesHint', control: recipes }),
      this.advancedSettings(),
    )
    return sec
  }

  /* ---------------------------------------------------------- 配方 */

  private sectionRecipes(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'ai-recipes'

    sec.append(sectionHead('ui.ai.recipes', 'ui.ai.recipesHint', this.recipeCreateButton()), this.recipeAuthRow())
    const saved = this.deps.aiRecipes()
    const enabled = new Set(enabledAiRecipes(saved, this.deps.aiMenuRecipes()).map((recipe) => recipe.id))
    const recipes = [...saved, ...builtinAiRecipes()]
    const visibleIds = new Set(recipes.map((recipe) => recipe.id))
    for (const draft of this.recipeDrafts.values()) {
      if (draft.kind === 'create' || !visibleIds.has(draft.recipe.id)) recipes.unshift(draft.recipe)
    }
    if (saved.length === 0 && this.recipeDrafts.size === 0) {
      const empty = document.createElement('p')
      empty.className = 'ai-recipe-empty'
      empty.textContent = t('ui.ai.recipeEmpty')
      sec.append(empty)
    }
    for (const recipe of recipes) {
      const draft = this.recipeDrafts.get(recipe.id)
      sec.append(this.recipeCard(draft?.recipe ?? recipe, draft ? draft.menu : enabled.has(recipe.id)))
    }
    return sec
  }

  private recipeCreateButton(): HTMLElement {
    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'ui-btn sync-primary ai-recipe-create'
    add.dataset.aiRecipeAdd = ''
    add.dataset.tip = t('ui.ai.recipeAddHint')
    add.setAttribute('aria-label', t('ui.ai.recipeAddHint'))
    renderIcon(add, 'lucide:plus', 'plus', 'sm')
    add.append(document.createTextNode(t('ui.ai.recipeAdd')))
    add.addEventListener('click', () => this.addRecipe())
    return add
  }

  private addRecipe(): void {
    const preset = builtinAiRecipes().find((r) => r.id === 'builtin/summarize')
    if (!preset) return
    const source: AiRecipe = { ...preset, instruction: '' }
    delete source.constraints
    this.startRecipeDraft(source, t('ui.ai.recipeNameNew'), false)
  }

  private startRecipeDraft(source: AiRecipe, name: string, menu: boolean): void {
    const id = this.deps.newRecipeId()
    const next = this.cloneRecipe(source)
    next.id = id
    next.name = name
    this.recipeDrafts.set(id, { kind: 'create', recipe: next, menu })
    this.showRecipe(id)
  }

  private cloneRecipe(recipe: AiRecipe): AiRecipe {
    const copy: AiRecipe = {
      ...recipe,
      context: { ...recipe.context, properties: [...recipe.context.properties] },
      budget: { ...recipe.budget },
    }
    if (recipe.allow !== undefined) copy.allow = [...recipe.allow]
    return copy
  }

  private recipeAuthRow(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.dataset.aiRecipeAuth = ''

    const row = document.createElement('div')
    row.className = 'sync-row ai-scene-row'
    const lab = document.createElement('label')
    lab.className = 'settings-label'
    lab.textContent = t('ui.ai.authMode')
    const sel = pickOne({
      options: [
        { value: 'ask', label: t('ui.ai.authMode.ask') },
        { value: 'off', label: t('ui.ai.authMode.off') },
      ],
      value: this.deps.aiAuthMode() === 'off' ? 'off' : 'ask',
      className: 'ui-field',
      ariaLabel: t('ui.ai.authMode'),
      onChange: (v) => {
        this.deps.saveAiAuthMode(v === 'off' ? 'off' : 'ask')
      },
    })
    sel.dataset.aiRecipeAuthMode = ''

    lab.append(infoTip('ui.ai.authModeHint'))
    row.append(lab, sel)
    wrap.append(row)
    return wrap
  }

  private setRecipeMenu(id: string, on: boolean): void {
    const recipes = this.deps.aiRecipes()
    const enabled = new Set(enabledAiRecipes(recipes, this.deps.aiMenuRecipes()).map((recipe) => recipe.id))
    if (on) enabled.add(id)
    else enabled.delete(id)
    this.deps.saveAiMenuRecipes(allAiRecipes(recipes).map((recipe) => recipe.id).filter((key) => enabled.has(key)))
  }

  private recipeMenuToggle(recipe: AiRecipe, on: boolean, trigger: HTMLElement): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-switch'
    btn.dataset.aiRecipeEnabled = recipe.id
    btn.setAttribute('role', 'switch')
    const draft = this.recipeDrafts.get(recipe.id)
    const paint = (enabled: boolean): void => {
      btn.dataset.on = enabled ? '1' : '0'
      btn.setAttribute('aria-checked', String(enabled))
      btn.dataset.tip = t(enabled ? 'ui.ai.recipeMenuOn' : 'ui.ai.recipeMenuOff')
      const pending = draft?.kind === 'create' || (draft?.kind === 'edit' && draft.menu !== draft.baseMenu)
      trigger.textContent = pending
        ? t(enabled ? 'ui.ai.recipeMenuAfterSave' : 'ui.ai.recipeSaveOnly')
        : t(enabled ? 'ui.ai.recipeTriggerMenu' : 'ui.ai.recipeTriggerDisabled')
      const card = btn.closest<HTMLElement>('[data-ai-recipe]')
      if (card) card.dataset.aiRecipeMenu = enabled ? 'enabled' : 'disabled'
    }
    paint(on)
    btn.addEventListener('click', () => {
      on = !on
      if (draft) draft.menu = on
      else this.setRecipeMenu(recipe.id, on)
      paint(on)
    })
    return btn
  }

  private recipeCard(recipe: AiRecipe, menuEnabled: boolean): HTMLElement {
    const card = document.createElement('div')
    card.className = 'ai-recipe-card'
    card.dataset.aiRecipe = recipe.id
    const storedDraft = this.recipeDrafts.get(recipe.id)
    const draft = storedDraft?.kind === 'create'
    const open = this.openRecipeId === recipe.id
    card.dataset.aiRecipeState = draft ? 'draft' : storedDraft?.kind === 'edit' ? 'editing' : 'saved'
    card.dataset.aiRecipeMenu = menuEnabled ? 'enabled' : 'disabled'

    const builtin = recipe.id.startsWith('builtin/')

    const head = document.createElement('div')
    head.className = 'ai-recipe-card-head'
    const identity = document.createElement('div')
    identity.className = 'ai-recipe-identity'
    const face = document.createElement('span')
    face.className = 'ai-recipe-face'
    renderIcon(face, recipe.icon, recipe.id === 'builtin/organize' ? 'wand-sparkles' : 'sparkles', 'sm')
    const title = document.createElement('span')
    title.className = 'settings-name ui-ellipsis ui-ellipsis-grow'
    identity.append(face, title)

    const badges = document.createElement('div')
    badges.className = 'ai-recipe-badges'
    if (builtin) {
      const owner = document.createElement('span')
      owner.className = 'ai-recipe-badge ai-recipe-state-badge'
      owner.textContent = t('ui.ai.recipeBuiltin')
      badges.append(owner)
    }
    const trigger = document.createElement('span')
    trigger.className = 'ai-recipe-menu-status'
    const product = document.createElement('span')
    product.className = 'ai-recipe-badge ai-recipe-state-badge'
    product.dataset.aiRecipeOutputSummary = ''
    const draftBadge = document.createElement('span')
    draftBadge.className = 'ai-recipe-badge ai-recipe-draft-badge'
    draftBadge.textContent = t('ui.ai.recipeDraft')
    badges.append(draftBadge)

    const actions = document.createElement('div')
    actions.className = 'ai-recipe-actions'
    const menu = document.createElement('div')
    menu.className = 'ai-recipe-menu-control'
    menu.append(trigger, this.recipeMenuToggle(recipe, menuEnabled, trigger))
    if (builtin) {
      actions.append(this.recipeAction('ui.ai.recipeCopy', 'edit', 'pencil', () => this.copyRecipe(recipe)))
    } else {
      const edit = this.recipeAction('ui.ai.recipeAction.edit', 'edit', 'pencil', () => {
        this.showRecipe(open ? null : recipe.id, recipe.id)
      })
      edit.setAttribute('aria-expanded', String(open))
      if (open) edit.setAttribute('aria-controls', `ai-recipe-editor-${recipe.id}`)
      actions.append(edit)
      if (!draft) {
        actions.append(this.recipeAction('ui.ai.recipeAction.copy', 'copy', 'copy', () => this.copyRecipe(recipe)))
        actions.append(this.recipeAction('ui.ai.recipeAction.delete', 'delete', 'trash-2', () => this.deleteRecipe(recipe)))
      }
    }

    identity.append(badges)
    head.append(identity)
    const meta = document.createElement('div')
    meta.className = 'ai-recipe-meta'
    meta.append(menu, actions)
    head.append(meta)
    card.append(head)
    const inputSummary = document.createElement('p')
    inputSummary.className = 'settings-hint ai-recipe-input-summary'
    inputSummary.dataset.aiRecipeInputSummary = ''
    const scope = document.createElement('div')
    scope.className = 'ai-recipe-scope'
    const arrow = document.createElement('span')
    arrow.setAttribute('aria-hidden', 'true')
    renderIcon(arrow, 'lucide:arrow-right', 'arrow-right', 'sm')
    scope.append(inputSummary, arrow, product)
    card.append(scope)
    this.syncRecipeCardSummary(card, recipe)
    if (!draft) card.append(this.recipeOverrideRow(recipe))
    if (open) card.append(this.recipeEditor(recipe, card))
    return card
  }

  private syncRecipeCardSummary(card: HTMLElement, recipe: AiRecipe): void {
    const name = card.querySelector<HTMLElement>('.ai-recipe-identity .settings-name')
    const label = aiRecipeLabel(recipe)
    if (name) name.textContent = label
    const badge = card.querySelector<HTMLElement>('.ai-recipe-draft-badge')
    if (badge) badge.hidden = !this.recipeDrafts.has(recipe.id)
    const toggle = card.querySelector<HTMLElement>('[data-ai-recipe-enabled]')
    toggle?.setAttribute('aria-label', t('ui.ai.recipeShowInMenu', { name: label }))
    const model = card.querySelector<HTMLElement>('[data-ai-recipe-model]')
    model?.setAttribute('aria-label', `${t('ui.ai.recipeModel')} · ${label}`)
    const output = recipe.raw === true || recipe.output === 'text' ? 'text' : 'steps'
    card.dataset.aiRecipeOutput = output
    const outputBadge = card.querySelector<HTMLElement>('[data-ai-recipe-output-summary]')
    if (outputBadge) outputBadge.textContent = t(output === 'text' ? 'ui.ai.outputText' : 'ui.ai.outputSteps')
    const contextInputs = RECIPE_CONTEXT_FIELDS.filter((field) => recipe.context[field.key] === true).map((field) => field.key)
    const propertyInputs = [...recipe.context.properties]
    card.dataset.aiRecipeInput = recipe.raw === true ? 'template' : [...contextInputs, ...propertyInputs].join(',')
    const propertyLabels = new Map((this.deps.propertyDefs?.() ?? []).map((item) => [item.id, item.label]))
    const labels = recipe.raw === true
      ? []
      : [
          ...RECIPE_CONTEXT_FIELDS.filter((field) => contextInputs.includes(field.key)).map((field) => t(field.label)),
          ...propertyInputs.map((id) => propertyLabels.get(id) ?? id),
        ]
    const summary = card.querySelector<HTMLElement>('[data-ai-recipe-input-summary]')
    if (summary) {
      summary.textContent = recipe.raw === true
        ? t('ui.ai.recipeInputTemplate')
        : labels.length > 0
          ? t('ui.ai.recipeInputLabel', { names: labels.join(' · ') })
          : t('ui.ai.recipeInputNone')
    }
  }

  /** 配方级模型覆盖保存在设备态；配方本身仍是库态共享内容。 */
  private recipeOverrideRow(recipe: AiRecipe): HTMLElement {
    const row = document.createElement('div')
    row.className = 'sync-row ai-scene-row ai-override-row ai-recipe-model-row'
    row.dataset.aiRecipeOverride = recipe.id
    const lab = document.createElement('span')
    lab.className = 'settings-label ai-override-name ui-ellipsis'
    lab.textContent = t('ui.ai.recipeModel')
    const ai = this.deps.ai()
    const override = this.deps.recipeModel(recipe.id)
    const autoLabel = t('ui.ai.recipeModelAuto')
    const current = override ? this.modelValueOfPick(ai, override) : ''
    const sel = dirPickButton({
      className: 'ui-field',
      ariaLabel: `${t('ui.ai.recipeModel')} · ${aiRecipeLabel(recipe)}`,
      label: this.modelLabelForPick(ai, override, autoLabel),
      chevron: true,
      onOpen: (btn) => {
        const live = this.deps.ai()
        const liveOverride = this.deps.recipeModel(recipe.id)
        this.openModelChoicePicker({
          id: `ai-recipe-model-picker-${recipe.id}`,
          trigger: btn,
          autoLabel,
          selected: liveOverride ? this.modelValueOfPick(live, liveOverride) : '',
          onChoose: (v) => {
            const pick = this.pickFromModelValue(v)
            this.deps.saveRecipeModel(recipe.id, pick)
            btn.value = v
            setDirPickLabel(btn, this.modelLabelForPick(this.deps.ai(), pick, autoLabel))
          },
        })
      },
    })
    sel.value = current
    sel.dataset.aiRecipeModel = recipe.id
    row.append(lab, sel)
    return row
  }

  private recipeAction(tipId: MsgId, act: string, icon: IconName, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn ai-icon-btn'
    btn.dataset.aiRecipeAction = act
    btn.dataset.tip = t(tipId)
    btn.setAttribute('aria-label', t(tipId))
    renderIcon(btn, `lucide:${icon}`, icon, 'sm')
    btn.addEventListener('click', onClick)
    return btn
  }

  private copyRecipe(recipe: AiRecipe): void {
    const source = this.recipeDrafts.get(recipe.id)?.recipe ?? recipe
    const label = aiRecipeLabel(source)
    this.startRecipeDraft(source, t('ui.ai.recipeCopyName', { name: label }), true)
  }

  private deleteRecipe(recipe: AiRecipe): void {
    const doDelete = (): void => {
      this.deps.saveAiRecipes(this.deps.aiRecipes().filter((r) => r.id !== recipe.id))
      this.recipeDrafts.delete(recipe.id)
      const menu = this.deps.aiMenuRecipes()
      if (menu?.includes(recipe.id) === true) this.deps.saveAiMenuRecipes(menu.filter((id) => id !== recipe.id))
      // 配方没了，设备态的覆盖也一起清掉（悬空 id 不留在偏好里）
      this.deps.saveRecipeModel(recipe.id, undefined)
      if (this.openRecipeId === recipe.id) this.openRecipeId = null
      this.renderBody()
    }
    if (this.deps.confirm) {
      this.deps.confirm({
        title: t('ui.ai.recipeDelete'),
        body: t('ui.ai.recipeDeleteConfirm'),
        confirmLabel: t('ui.ai.recipeDelete'),
        danger: true,
        onConfirm: doDelete,
      })
    } else doDelete()
  }

  private beginRecipeEdit(id: string): void {
    if (this.recipeDrafts.has(id)) return
    const recipe = this.deps.aiRecipes().find((item) => item.id === id)
    if (!recipe || recipe.id.startsWith('builtin/')) return
    const base = this.cloneRecipe(recipe)
    const menu = enabledAiRecipes(this.deps.aiRecipes(), this.deps.aiMenuRecipes()).some((item) => item.id === id)
    this.recipeDrafts.set(id, {
      kind: 'edit',
      recipe: this.cloneRecipe(base),
      base,
      menu,
      baseMenu: menu,
    })
  }

  private showRecipe(open: string | null, focus = open): void {
    if (open) this.beginRecipeEdit(open)
    this.openRecipeId = open
    this.renderBody()
    if (open) {
      const name = this.bodyEl.querySelector<HTMLInputElement>('input[data-ai-recipe-field="name"]')
      name?.focus()
      name?.select()
      return
    }
    const cards = this.bodyEl.querySelectorAll<HTMLElement>('[data-ai-recipe]')
    const card = [...cards].find((item) => item.dataset.aiRecipe === focus)
    const target = card?.querySelector<HTMLElement>('[data-ai-recipe-action="edit"]')
      ?? this.bodyEl.querySelector<HTMLElement>('[data-ai-recipe-add]')
    target?.focus()
  }

  private recipeField(label: string, control: HTMLElement, key: string): HTMLElement {
    const row = document.createElement('label')
    row.className = 'ai-recipe-field'
    row.dataset.aiRecipeField = key
    const span = document.createElement('span')
    span.className = 'settings-label'
    span.textContent = label
    row.append(span, control)
    return row
  }

  private recipeEditor(recipe: AiRecipe, card: HTMLElement): HTMLElement {
    const editor = document.createElement('div')
    editor.className = 'ai-recipe-editor'
    editor.id = `ai-recipe-editor-${recipe.id}`
    editor.dataset.aiRecipeEditor = recipe.id
    editor.dataset.open = ''

    const inner = document.createElement('div')
    inner.className = 'ai-recipe-editor-inner'
    editor.append(inner)

    let iconValue = recipe.icon ?? ''
    let raw = recipe.raw === true
    const iconBtn = document.createElement('button')
    iconBtn.type = 'button'
    iconBtn.className = 'ui-btn'
    iconBtn.dataset.aiRecipeIcon = ''
    const paintIcon = (): void => {
      iconBtn.replaceChildren()
      const ico = document.createElement('span')
      ico.className = 'ai-recipe-face'
      renderIcon(ico, iconValue, 'sparkles', 'sm')
      iconBtn.append(ico)
      iconBtn.dataset.tip = t('ui.ai.recipeIconHint')
      iconBtn.setAttribute('aria-label', t('ui.ai.recipeIconHint'))
    }
    paintIcon()
    iconBtn.addEventListener('click', () => {
      this.deps.pickIcon?.(iconBtn.getBoundingClientRect(), iconValue, (next) => {
        iconValue = next
        paintIcon()
        refreshPreview()
      }, iconBtn)
    })

    const name = document.createElement('input')
    name.className = 'ui-field'
    name.type = 'text'
    name.value = recipe.name
    name.dataset.aiRecipeField = 'name'

    const system = document.createElement('textarea')
    system.className = 'ui-field'
    system.rows = 3
    system.value = recipe.system ?? ''
    system.dataset.aiRecipeField = 'system'

    const constraints = document.createElement('textarea')
    constraints.className = 'ui-field'
    constraints.rows = 3
    constraints.value = recipe.constraints ?? ''
    constraints.dataset.aiRecipeField = 'constraints'

    const instruction = document.createElement('textarea')
    instruction.className = 'ui-field'
    instruction.rows = 3
    instruction.value = recipe.instruction
    instruction.placeholder = t('ui.ai.recipeInstructionExample')
    instruction.dataset.aiRecipeField = 'instruction'

    const instructionHint = document.createElement('p')
    instructionHint.className = 'settings-hint'

    const outputHint = document.createElement('p')
    outputHint.className = 'settings-hint'

    // 产物决定消费方：步骤会先审后写，文本只显示、由人决定复制或插入
    let outputKind: 'steps' | 'text' = recipe.output === 'text' ? 'text' : 'steps'
    const outputSel = pickOne({
      options: [
        { value: 'steps', label: t('ui.ai.outputSteps') },
        { value: 'text', label: t('ui.ai.outputText') },
      ],
      value: outputKind,
      className: 'ui-field',
      ariaLabel: t('ui.ai.recipeOutput'),
      onChange: (v) => {
        outputKind = v === 'text' ? 'text' : 'steps'
        // 完整提示词没有写侧合同，切回步骤时自动退回结构化，避免存出无效组合
        if (outputKind === 'steps' && raw) {
          raw = false
          promptMode.value = 'structured'
        }
        syncMode()
      },
    })
    outputSel.dataset.aiRecipeField = 'output'

    const instructionRow = this.recipeField(t('ui.ai.recipeUser'), instruction, 'instruction')
    const outputRow = this.recipeField(t('ui.ai.recipeOutput'), outputSel, 'output')
    const identity = document.createElement('div')
    identity.className = 'ai-recipe-name-row'
    identity.append(
      this.recipeField(t('ui.ai.recipeIcon'), iconBtn, 'icon'),
      this.recipeField(t('ui.ai.recipeName'), name, 'name'),
    )
    inner.append(
      identity,
      instructionRow,
      instructionHint,
      outputRow,
      outputHint,
    )

    // 读什么：结构化配方用多选；完整提示词由模板里的变量决定，这里收起
    let contextSet = new Set<RecipeContextKey>(
      RECIPE_CONTEXT_FIELDS.filter((f) => recipe.context[f.key] === true).map((f) => f.key),
    )
    const contextRow = this.multiRow(
      'ui.ai.recipeContext',
      RECIPE_CONTEXT_FIELDS.map((f) => ({ value: f.key, label: t(f.label) })),
      contextSet,
      (next) => {
        contextSet = next as Set<RecipeContextKey>
        refreshPreview()
        syncBudgetVisibility()
      },
      'aiRecipeContext',
    )
    contextRow.dataset.aiRecipeField = 'context'
    inner.append(contextRow)

    let propIds = new Set(recipe.context.properties)
    const defs = this.deps.propertyDefs?.() ?? []
    const propOptions = [
      ...defs.map((d) => ({ value: d.id, label: d.label })),
      ...[...propIds].filter((id) => !defs.some((d) => d.id === id)).map((id) => ({ value: id, label: id })),
    ]
    const propsRow = this.multiRow(
      'ui.ai.recipeProperties',
      propOptions,
      propIds,
      (next) => {
        propIds = next
        refreshPreview()
      },
      'aiRecipeProperties',
    )
    propsRow.dataset.aiRecipeField = 'properties'
    inner.append(propsRow)

    /**
     * 能力范围：这份配方最多能出哪几步。全选＝不写 allow（缺省全部）。
     * 只能收窄，不能超出注册表——验证层会拒收未知命令。
     */
    let allow = new Set(recipe.allow ?? PROPOSABLE_COMMANDS)
    const scopeRow = this.multiRow(
      'ui.ai.recipeScope',
      PROPOSABLE_COMMANDS.map((cmd) => ({ value: cmd, label: DECL_BY_NAME.get(cmd)?.title ?? cmd })),
      allow,
      (next) => {
        allow = next
        refreshPreview()
      },
      'aiRecipeAllow',
    )

    // 提示词模式：结构化由应用组装读取格式与输出合同；完整提示词由用户写系统与用户段。
    // 完整模式只对文本产物开放——步骤产物的合同是写侧校验的接口，不能交给配置。
    const promptMode = pickOne({
      options: [
        { value: 'structured', label: t('ui.ai.promptStructured') },
        { value: 'raw', label: t('ui.ai.promptRaw') },
      ],
      value: raw ? 'raw' : 'structured',
      className: 'ui-field',
      ariaLabel: t('ui.ai.recipePromptMode'),
      onChange: (v) => {
        raw = v === 'raw'
        syncMode()
      },
    })
    promptMode.dataset.aiRecipeField = 'promptMode'
    const promptModeRow = this.recipeField(t('ui.ai.recipePromptMode'), promptMode, 'promptMode')
    const promptModeHint = document.createElement('p')
    promptModeHint.className = 'settings-hint'

    // 预算是一个决定（最多读多少内容）里的三个单位，不是三张表单行：
    // 「最多 20 块 · 每块 6 行 / 每行 80 字」——字数按行截断，标签必须说清
    const budgetRow = document.createElement('div')
    budgetRow.className = 'ai-recipe-field ai-budget-row'
    const budgetLabel = document.createElement('span')
    budgetLabel.className = 'settings-label'
    budgetLabel.textContent = t('ui.ai.recipeBudget')
    budgetLabel.dataset.tip = t('ui.ai.recipeBudgetHint')
    budgetLabel.setAttribute('aria-label', budgetLabel.dataset.tip)
    const budgetLine = document.createElement('div')
    budgetLine.className = 'ai-budget'
    const nums: Record<RecipeBudgetKey, HTMLInputElement> = {
      maxBlocks: document.createElement('input'),
      maxChildren: document.createElement('input'),
      maxChars: document.createElement('input'),
    }
    const num = (key: RecipeBudgetKey): HTMLInputElement => {
      const el = nums[key]
      const f = RECIPE_BUDGET_FIELDS.find((x) => x.key === key)!
      el.className = 'ui-field ai-budget-num'
      el.type = 'number'
      el.min = '1'
      el.inputMode = 'numeric'
      el.value = String(recipe.budget[key])
      el.dataset.aiRecipeBudget = key
      el.setAttribute('aria-label', t(f.label))
      return el
    }
    const word = (text: string, cls = ''): HTMLElement => {
      const el = document.createElement('span')
      el.className = cls
      el.textContent = text
      return el
    }
    // 子块行数只在「读取子块」时有意义；没勾就藏掉，别留一个永远不生效的预算格
    const childBudget = document.createElement('span')
    childBudget.className = 'ai-budget-child'
    childBudget.append(
      num('maxChildren'),
      word(t('ui.ai.budget.lines')),
      word('/', 'ai-budget-sep'),
    )
    // 「每块 N 行」只在读子块时有意义；「每行 M 字」始终成立，不跟着藏
    const perBlockGroup = document.createElement('span')
    perBlockGroup.className = 'ai-budget-block'
    perBlockGroup.append(word(t('ui.ai.budget.perBlock')), childBudget)
    budgetLine.append(
      word(t('ui.ai.budget.max')),
      num('maxBlocks'),
      word(t('ui.ai.budget.blocks')),
      word('·', 'ai-budget-sep'),
      perBlockGroup,
      word(t('ui.ai.budget.perLine')),
      num('maxChars'),
      word(t('ui.ai.budget.chars')),
    )
    function syncBudgetVisibility(): void {
      // 完整提示词总是渲染子块（由 {{blocks}} 决定），行预算一直有意义
      perBlockGroup.hidden = !raw && !contextSet.has('children')
    }
    budgetRow.append(budgetLabel, budgetLine)

    const previewHead = document.createElement('div')
    previewHead.className = 'ai-recipe-field'
    const previewLabel = document.createElement('span')
    previewLabel.className = 'settings-label'
    previewLabel.textContent = t('ui.ai.recipePreview')
    previewHead.append(previewLabel)
    const preview = document.createElement('pre')
    preview.className = 'ai-recipe-preview'
    preview.dataset.aiRecipePreview = ''
    const previewSize = document.createElement('p')
    previewSize.className = 'settings-hint'
    previewSize.dataset.aiRecipePreviewSize = ''
    const previewHint = document.createElement('p')
    previewHint.className = 'settings-hint'
    previewHint.textContent = t('ui.ai.recipePreviewHint')

    // 高级面：角色、能力范围、预算、预览都是「可以不动」的决定；主面只留任务与读取
    const advanced = document.createElement('details')
    advanced.className = 'ai-recipe-advanced'
    const advancedHead = document.createElement('summary')
    const advancedCaret = document.createElement('span')
    advancedCaret.className = 'ai-adv-caret'
    renderIcon(advancedCaret, 'lucide:chevron-right', 'chevron-right', 'sm')
    advancedHead.append(advancedCaret, document.createTextNode(t('ui.ai.recipeAdvanced')))
    const systemRow = this.recipeField(t('ui.ai.recipeSystem'), system, 'system')
    const constraintsRow = this.recipeField(t('ui.ai.recipeConstraints'), constraints, 'constraints')
    advanced.append(
      advancedHead,
      promptModeRow,
      promptModeHint,
      systemRow,
      constraintsRow,
      scopeRow,
      budgetRow,
      previewHead,
      preview,
      previewSize,
      previewHint,
    )
    inner.append(advanced)

    /** 范围全勾＝缺省（全部可提案能力）；空集在保存前拦下 */
    const readAllow = (): readonly string[] => PROPOSABLE_COMMANDS.filter((cmd) => allow.has(cmd))
    const readRecipe = (): AiRecipe => {
      const next: AiRecipe = {
        ...recipe,
        name: name.value.trim(),
        instruction: instruction.value,
        context: {
          blocks: contextSet.has('blocks'),
          children: contextSet.has('children'),
          candidates: contextSet.has('candidates'),
          properties: propOptions.map((o) => o.value).filter((id) => propIds.has(id)),
        },
        budget: {
          maxBlocks: Number(nums.maxBlocks.value),
          maxChildren: Number(nums.maxChildren.value),
          maxChars: Number(nums.maxChars.value),
        },
      }
      // 角色/约束两格清空＝不写该节（缺省即不存在，与 allow/output 同一缺省口径）
      if (system.value.trim() === '') delete next.system
      else next.system = system.value
      if (constraints.value.trim() === '') delete next.constraints
      else next.constraints = constraints.value
      if (raw) {
        // 完整提示词只对文本产物成立；写侧合同（allow）不参与
        next.raw = true
        next.output = 'text'
        delete next.allow
      } else {
        delete next.raw
        if (outputKind === 'text') {
          next.output = 'text'
          delete next.allow
        } else {
          delete next.output
          const allowed = readAllow()
          if (allowed.length === PROPOSABLE_COMMANDS.length) delete next.allow
          else next.allow = allowed
        }
      }
      if (iconValue === '') delete next.icon
      else next.icon = iconValue
      return next
    }

    const error = document.createElement('p')
    error.className = 'settings-hint ai-recipe-error'
    error.dataset.aiRecipeError = ''
    error.setAttribute('role', 'alert')
    error.hidden = true
    const invalid = (message: string, field?: HTMLElement): void => {
      delete error.dataset.state
      error.textContent = message
      error.hidden = false
      field?.focus()
    }
    const refreshPreview = (changed = true): void => {
      if (changed) error.hidden = true
      try {
        const current = readRecipe()
        if (changed) {
          const draft = this.recipeDrafts.get(recipe.id)
          if (draft) draft.recipe = current
        }
        this.syncRecipeCardSummary(card, current)
        // 示例值：配方没有「当前选区」，但预览必须把「会读到什么」的形状演出来；
        // 真实调用时块/标签/属性会换成当前库里的实体。
        const sample: AiRecipeValues = {
          blocks: [{ id: 'blockId', text: t('ui.ai.recipe.sampleBlock'), children: [t('ui.ai.recipe.sampleChild')] }],
          candidates: {
            tags: [{ id: 'tagId', name: t('ui.ai.recipe.sampleTag') }],
            blockTags: [{ blockId: 'blockId', tags: [] }],
            properties: [{ id: 'propId', label: t('ui.ai.recipe.sampleProp'), kind: 'text', choices: [] }],
          },
          properties: Object.fromEntries(current.context.properties.map((id) => [id, t('ui.ai.recipe.sampleValue')])),
        }
        const rendered = renderAiRecipePrompt(current, sample)
        const text = `${rendered.system}\n\n${rendered.user}`
        preview.textContent = text
        previewSize.textContent = t('ui.ai.recipePreviewSize', { n: String(text.length) })
      } catch (err) {
        // 未知变量等错误就地显示：空白预览会被读成「配方没问题」
        preview.textContent = err instanceof Error ? err.message : String(err)
        previewSize.textContent = ''
      }
    }
    /**
     * 模式切换只改可见面，不搬字段：完整提示词与结构化共用同一份 system /
     * instruction / 预算；切回来值还在。唯一强制的是「完整 → 文本产物」。
     */
    const syncMode = (changed = true): void => {
      if (raw) {
        outputKind = 'text'
        outputSel.value = 'text'
      }
      const isRaw = raw
      outputHint.textContent = t(outputKind === 'steps' ? 'ui.ai.outputStepsHint' : 'ui.ai.outputHint')
      scopeRow.hidden = isRaw || outputKind === 'text'
      constraintsRow.hidden = isRaw
      contextRow.hidden = isRaw
      const systemLabel = systemRow.querySelector<HTMLElement>('.settings-label')
      if (systemLabel) systemLabel.textContent = t(isRaw ? 'ui.ai.recipeSystemRaw' : 'ui.ai.recipeSystem')
      const instructionLabel = instructionRow.querySelector<HTMLElement>('.settings-label')
      if (instructionLabel) {
        instructionLabel.textContent = t(isRaw ? 'ui.ai.recipeUserRaw' : 'ui.ai.recipeUser')
      }
      instructionHint.textContent = t(isRaw ? 'ui.ai.recipeInstructionHintRaw' : 'ui.ai.recipeInstructionHint')
      promptModeHint.textContent = t(isRaw ? 'ui.ai.promptModeHintRaw' : 'ui.ai.promptModeHintStructured')
      instruction.rows = isRaw ? 8 : 3
      system.rows = isRaw ? 6 : 3
      if (isRaw) advanced.open = true
      syncBudgetVisibility()
      refreshPreview(changed)
    }
    inner.addEventListener('input', () => refreshPreview())
    syncMode(false)

    const actions = document.createElement('div')
    actions.className = 'ai-recipe-actions ai-recipe-save-row'
    const save = this.recipeAction('ui.ai.recipeSave', 'save', 'circle-check', () => {
      if (!name.value.trim()) return invalid(t('ui.ai.recipeRequireName'), name)
      if (!instruction.value.trim() && (raw || !system.value.trim())) {
        return invalid(t('ui.ai.recipeRequireInstruction'), instruction)
      }
      if (outputKind !== 'text' && readAllow().length === 0) {
        advanced.open = true
        return invalid(t('ui.ai.recipeScopeEmpty'))
      }
      if (raw) {
        const unknown = unknownRawVariables(instruction.value)
        if (unknown.length > 0) {
          return invalid(t('ui.ai.recipeUnknownVar', { names: unknown.map((n) => `{{${n}}}`).join(', ') }), instruction)
        }
      }
      const candidate = readRecipe()
      const issues = validateAiRecipe(candidate)
      if (issues.length > 0) {
        advanced.open = true
        return invalid(t('ui.ai.recipeInvalid', { issues: issues.join(', ') }))
      }
      try {
        renderAiRecipePrompt(candidate, { blocks: [] })
      } catch (err) {
        return invalid(t('ui.ai.recipeInvalid', { issues: err instanceof Error ? err.message : String(err) }))
      }
      const draft = this.recipeDrafts.get(candidate.id)
      const recipes = this.deps.aiRecipes()
      if (draft?.kind === 'edit') {
        const latest = recipes.find((item) => item.id === candidate.id)
        if (!latest || !sameValue(latest, draft.base)) {
          invalid(t('ui.ai.recipeConflict'))
          error.dataset.state = 'conflict'
          return
        }
      }
      this.deps.saveAiRecipes(draft?.kind === 'create'
        ? [candidate, ...recipes]
        : recipes.map((item) => item.id === candidate.id ? candidate : item))
      if (draft?.kind === 'create' && draft.menu) this.setRecipeMenu(candidate.id, true)
      else if (draft?.kind === 'edit' && draft.menu !== draft.baseMenu) this.setRecipeMenu(candidate.id, draft.menu)
      this.recipeDrafts.delete(candidate.id)
      this.showRecipe(null, candidate.id)
    })
    const cancel = this.recipeAction('ui.ai.recipeCancel', 'cancel', 'x', () => {
      this.recipeDrafts.delete(recipe.id)
      this.showRecipe(null, recipe.id)
    })
    save.className = 'ui-btn sync-primary'
    cancel.className = 'ui-btn'
    save.append(document.createTextNode(t('ui.ai.recipeSave')))
    cancel.append(document.createTextNode(t('ui.ai.recipeCancel')))
    actions.append(cancel, save)
    inner.append(error, actions)

    return editor
  }
}
