/**
 * **设置 · AI · Agent 工具**：本机 CLI Agent 的检测、登录与手动路径。
 *
 * 卡片状态全部来自主进程检测 + 官方配置解析；未安装/未登录的 Agent 不会生成
 * 可用模型配置。凭据永远留在官方工具和系统钥匙串，这里只显示状态、版本、路径、
 * 模型名与封闭错误码。
 */
import {
  CLI_AGENTS,
  agentDefinition,
  agentDetectionUsable,
  reduceAgentAction,
  type AgentActionState,
  type AgentDetection,
  type AgentErrorCode,
  type AgentLoginResult,
} from '../../core/ai/agents.ts'
import type { AiPrefs, CliAgentId } from '../../core/ai/config.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { renderAgentMark } from '../agent-icons.ts'
import {
  AgentDetectionStore,
  type AgentDetectionRefreshKind,
  type AiAgentsBridge,
} from './agent-detection.ts'

export type { AiAgentsBridge } from './agent-detection.ts'

export interface AiAgentsViewDeps extends AiAgentsBridge {
  ai: () => AiPrefs
  saveAi: (next: AiPrefs) => void
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
}

interface AgentCardRefs {
  card: HTMLElement
  icon: HTMLElement
  installBadge: HTMLElement
  loginBadge: HTMLElement
  desc: HTMLElement
  version: HTMLElement
  path: HTMLElement
  config: HTMLElement
  method: HTMLElement
  models: HTMLElement
  modelsLabel: HTMLElement
  commandInput: HTMLInputElement
  resetBtn: HTMLButtonElement
  loginBtn: HTMLButtonElement
  loginLabel: HTMLSpanElement
  detectBtn: HTMLButtonElement
  action: HTMLElement
  hint: HTMLElement
}

const IDLE: AgentActionState = { phase: 'idle' }

function errorText(code: AgentErrorCode | undefined): string {
  switch (code) {
    case 'not-installed':
      return t('ui.ai.agents.err.notInstalled')
    case 'timeout':
      return t('ui.ai.agents.err.timeout')
    case 'bad-output':
      return t('ui.ai.agents.err.badOutput')
    case 'login-failed':
      return t('ui.ai.agents.err.loginFailed')
    case 'open-terminal-failed':
      return t('ui.ai.agents.err.openTerminalFailed')
    case 'bad-args':
      return t('ui.ai.agents.err.badArgs')
    case 'unauthorized':
      return t('ui.ai.agents.err.unauthorized')
    case 'empty-output':
      return t('ui.ai.agents.err.emptyOutput')
    case 'aborted':
      return t('ui.ai.agents.err.aborted')
    default:
      return t('ui.ai.agents.err.spawnFailed')
  }
}

function loginMethodText(det: AgentDetection): string {
  switch (det.loginMethod) {
    case 'chatgpt':
      return t('ui.ai.agents.loginMethod.chatgpt')
    case 'oauth':
      return t('ui.ai.agents.loginMethod.oauth')
    case 'api-key':
      return t('ui.ai.agents.loginMethod.apiKey')
    case 'browser':
      return t('ui.ai.agents.loginMethod.browser')
    default:
      return ''
  }
}


export class AiAgentsView {
  private readonly deps: AiAgentsViewDeps
  private readonly store: AgentDetectionStore
  private readonly ownsStore: boolean
  private readonly actions = new Map<CliAgentId, AgentActionState>()
  private readonly cards = new Map<CliAgentId, AgentCardRefs>()
  private unsubscribe: (() => void) | null = null
  private host: HTMLElement | null = null
  private headStatus: HTMLElement | null = null
  private disposed = false

  private readonly onWindowFocus = (): void => {
    if (this.disposed || !this.host) return
    // 只有登录后等待回焦确认时才需要重检；starting/checking 已有在途流程，不得因焦点重复拉起检测
    if ([...this.actions.values()].some((a) => a.phase === 'waiting')) void this.refreshAll('silent', true)
  }

  constructor(deps: AiAgentsViewDeps, store?: AgentDetectionStore) {
    this.deps = deps
    this.store = store ?? new AgentDetectionStore(deps)
    this.ownsStore = store === undefined
    this.unsubscribe = this.store.subscribe((kind) => {
      this.onDetection(kind)
    })
  }

  mount(host: HTMLElement): void {
    this.host = host
    this.cards.clear()
    for (const def of CLI_AGENTS) {
      const cur = this.actions.get(def.id)
      if (cur?.phase === 'success') this.actions.delete(def.id)
    }
    this.build()
    window.removeEventListener('focus', this.onWindowFocus)
    window.addEventListener('focus', this.onWindowFocus)
    void this.store.ensure()
  }

  dispose(): void {
    this.disposed = true
    this.unsubscribe?.()
    this.unsubscribe = null
    window.removeEventListener('focus', this.onWindowFocus)
    this.host = null
    this.cards.clear()
    if (this.ownsStore) this.store.dispose()
  }

  private supported(): boolean {
    return this.store.supported()
  }

  private action(id: CliAgentId): AgentActionState {
    return this.actions.get(id) ?? IDLE
  }

  private setAction(id: CliAgentId, next: AgentActionState): void {
    this.actions.set(id, next)
    this.paintCard(id)
  }

  private build(): void {
    const host = this.host
    if (!host) return
    const wrap = document.createElement('div')
    wrap.className = 'ai-agents'
    wrap.dataset.aiAgents = ''

    const head = document.createElement('div')
    head.className = 'ai-agents-head'
    const intro = document.createElement('div')
    intro.className = 'ai-agents-intro'
    const title = document.createElement('h3')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.ai.agents.title')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.ai.agents.hint')
    intro.append(title, hint)

    const refresh = document.createElement('button')
    refresh.type = 'button'
    refresh.className = 'ui-btn ai-agents-refresh'
    refresh.dataset.aiAgentsRefresh = ''
    const refreshIcon = document.createElement('span')
    refreshIcon.className = 'ai-agents-btn-icon'
    renderIcon(refreshIcon, 'lucide:refresh-cw', 'refresh-cw', 'sm')
    refresh.append(refreshIcon, document.createTextNode(t('ui.ai.agents.refreshAll')))
    refresh.addEventListener('click', () => {
      void this.refreshAll('all')
    })
    head.append(intro, refresh)

    const headStatus = document.createElement('p')
    headStatus.className = 'settings-hint ai-agents-head-status'
    headStatus.dataset.aiAgentsStatus = ''
    headStatus.setAttribute('role', 'status')
    headStatus.setAttribute('aria-live', 'polite')
    headStatus.hidden = true
    this.headStatus = headStatus

    this.cards.clear()

    if (!this.supported()) {
      const unsupported = document.createElement('p')
      unsupported.className = 'settings-hint ai-agents-unsupported'
      unsupported.dataset.aiAgentsUnsupported = ''
      unsupported.textContent = t('ui.ai.agents.unsupported')
      wrap.append(head, headStatus, unsupported)
      host.replaceChildren(wrap)
      return
    }

    const mcpHint = document.createElement('p')
    mcpHint.className = 'settings-hint ai-agents-mcp-hint'
    mcpHint.dataset.aiAgentsMcpHint = ''
    mcpHint.textContent = `${t('ui.settings.api.mcpAuto')} · ${t('ui.ai.agents.mcpWhere', { tab: t('ui.settings.tab.api') })}`
    wrap.append(head, mcpHint, headStatus)

    const grid = document.createElement('div')
    grid.className = 'ai-agents-grid'
    for (const def of CLI_AGENTS) grid.append(this.buildCard(def.id))
    wrap.append(grid)
    host.replaceChildren(wrap)
    for (const def of CLI_AGENTS) this.paintCard(def.id)
  }

  private buildCard(id: CliAgentId): HTMLElement {
    const def = CLI_AGENTS.find((d) => d.id === id) ?? CLI_AGENTS[0]
    const card = document.createElement('article')
    card.className = 'ai-agent-card'
    card.dataset.aiAgent = id
    card.dataset.install = 'unknown'
    card.dataset.login = 'unknown'

    const top = document.createElement('div')
    top.className = 'ai-agent-card-head'
    const icon = document.createElement('span')
    icon.className = 'ai-agent-icon'
    icon.dataset.aiAgentIcon = id
    renderAgentMark(icon, id)
    const idBox = document.createElement('div')
    idBox.className = 'ai-agent-id'
    const nameRow = document.createElement('div')
    nameRow.className = 'ai-agent-name-row'
    const name = document.createElement('h4')
    name.className = 'ai-agent-name'
    name.textContent = def.name
    const cliBadge = document.createElement('span')
    cliBadge.className = 'ai-agent-cli-badge'
    cliBadge.textContent = 'CLI'
    const cmd = document.createElement('code')
    cmd.className = 'ai-agent-cmd'
    cmd.textContent = def.command
    nameRow.append(name, cliBadge, cmd)
    const desc = document.createElement('p')
    desc.className = 'settings-hint ai-agent-desc'
    desc.textContent = t(def.desc)
    idBox.append(nameRow, desc)
    top.append(icon, idBox)

    const badges = document.createElement('div')
    badges.className = 'ai-agent-badges'
    const installBadge = document.createElement('span')
    installBadge.className = 'ai-agent-badge ai-agent-install'
    installBadge.dataset.aiAgentInstall = ''
    const loginBadge = document.createElement('span')
    loginBadge.className = 'ai-agent-badge ai-agent-login'
    loginBadge.dataset.aiAgentLogin = ''
    badges.append(installBadge, loginBadge)
    top.append(badges)

    const hint = document.createElement('p')
    hint.className = 'settings-hint sync-hint--warn ai-agent-hint'
    hint.dataset.aiAgentHint = ''
    hint.hidden = true

    const meta = document.createElement('dl')
    meta.className = 'ai-agent-meta'
    const metaRow = (labelKey: MsgId): HTMLElement => {
      const row = document.createElement('div')
      row.className = 'ai-agent-meta-row'
      const dt = document.createElement('dt')
      dt.className = 'settings-label'
      dt.textContent = t(labelKey)
      const dd = document.createElement('dd')
      dd.className = 'ai-agent-meta-value'
      row.append(dt, dd)
      meta.append(row)
      return dd
    }
    const version = metaRow('ui.ai.agents.version')
    const path = metaRow('ui.ai.agents.path')
    const config = metaRow('ui.ai.agents.config')
    const method = metaRow('ui.ai.agents.loginMethod')

    const models = document.createElement('div')
    models.className = 'ai-agent-models'
    models.dataset.aiAgentModels = ''
    const modelsLabel = document.createElement('span')
    modelsLabel.className = 'settings-label'
    modelsLabel.textContent = t('ui.ai.agents.models')
    const modelsBody = document.createElement('div')
    modelsBody.className = 'ai-agent-models-body'
    models.append(modelsLabel, modelsBody)

    const commandRow = document.createElement('div')
    commandRow.className = 'ai-agent-command-row'
    const commandLabel = document.createElement('label')
    commandLabel.className = 'settings-label'
    const inputId = `ai-agent-command-${id}`
    commandLabel.htmlFor = inputId
    commandLabel.textContent = t('ui.ai.agents.command')
    const commandLine = document.createElement('div')
    commandLine.className = 'ai-agent-command-line'
    const commandInput = document.createElement('input')
    commandInput.className = 'ui-field'
    commandInput.type = 'text'
    commandInput.id = inputId
    commandInput.dataset.aiAgentCommand = ''
    commandInput.placeholder = t('ui.ai.agents.commandPlaceholder')
    commandInput.value = this.deps.ai().cliAgents?.[id]?.command ?? ''
    commandInput.setAttribute('aria-label', `${def.name} · ${t('ui.ai.agents.command')}`)
    const resetBtn = document.createElement('button')
    resetBtn.type = 'button'
    resetBtn.className = 'ui-btn ai-agent-reset'
    resetBtn.dataset.aiAgentReset = ''
    resetBtn.textContent = t('ui.ai.agents.commandReset')
    resetBtn.hidden = commandInput.value.trim() === ''
    commandLine.append(commandInput, resetBtn)
    commandRow.append(commandLabel, commandLine)

    const actions = document.createElement('div')
    actions.className = 'ai-agent-actions'
    const loginBtn = document.createElement('button')
    loginBtn.type = 'button'
    loginBtn.className = 'ui-btn ai-btn-primary ai-agent-login-btn'
    loginBtn.dataset.aiAgentLoginBtn = ''
    const loginIcon = document.createElement('span')
    loginIcon.className = 'ai-agents-btn-icon'
    renderIcon(loginIcon, 'lucide:log-in', 'log-in', 'sm')
    const loginLabel = document.createElement('span')
    loginLabel.className = 'ai-agent-login-label'
    loginLabel.textContent = t('ui.ai.agents.login')
    loginBtn.append(loginIcon, loginLabel)
    const detectBtn = document.createElement('button')
    detectBtn.type = 'button'
    detectBtn.className = 'ui-btn ai-agent-detect-btn'
    detectBtn.dataset.aiAgentDetect = ''
    const detectIcon = document.createElement('span')
    detectIcon.className = 'ai-agents-btn-icon'
    renderIcon(detectIcon, 'lucide:refresh-cw', 'refresh-cw', 'sm')
    detectBtn.append(detectIcon, document.createTextNode(t('ui.ai.agents.refreshAll')))
    actions.append(loginBtn, detectBtn)

    const action = document.createElement('p')
    action.className = 'ai-agent-action'
    action.dataset.aiAgentAction = ''
    action.setAttribute('role', 'status')
    action.setAttribute('aria-live', 'polite')
    action.hidden = true

    card.append(top, hint, meta, models, commandRow, actions, action)

    commandInput.addEventListener('blur', () => {
      if (commandInput.value.trim() === (this.deps.ai().cliAgents?.[id]?.command ?? '')) return
      this.saveCommand(id, commandInput.value)
    })
    commandInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      commandInput.blur()
    })
    resetBtn.addEventListener('click', () => {
      commandInput.value = ''
      this.saveCommand(id, '')
      commandInput.focus()
    })
    loginBtn.addEventListener('click', () => {
      void this.startLogin(id)
    })
    detectBtn.addEventListener('click', () => {
      void this.refreshAll(id)
    })

    const refs: AgentCardRefs = {
      card,
      icon,
      installBadge,
      loginBadge,
      desc,
      version,
      path,
      config,
      method,
      models: modelsBody,
      modelsLabel,
      commandInput,
      resetBtn,
      loginBtn,
      loginLabel,
      detectBtn,
      action,
      hint,
    }
    this.cards.set(id, refs)
    return card
  }

  private saveCommand(id: CliAgentId, raw: string): void {
    const command = raw.trim()
    const ai = this.deps.ai()
    const cliAgents = { ...(ai.cliAgents ?? {}) }
    if (command === '') delete cliAgents[id]
    else cliAgents[id] = { command }
    const next: AiPrefs = { ...ai }
    if (Object.keys(cliAgents).length > 0) next.cliAgents = cliAgents
    else delete next.cliAgents
    const changed =
      (ai.cliAgents?.[id]?.command ?? '') !== command ||
      Object.keys(ai.cliAgents ?? {}).length !== Object.keys(cliAgents).length
    if (changed) this.deps.saveAi(next)
    const refs = this.cards.get(id)
    if (refs) refs.resetBtn.hidden = command === ''
    void this.refreshAll('silent')
  }

  private setHeadStatus(text: string | null): void {
    const el = this.headStatus
    if (!el) return
    if (text === null || text === '') {
      el.hidden = true
      el.textContent = ''
      return
    }
    el.hidden = false
    el.textContent = text
  }

  private onDetection(kind: AgentDetectionRefreshKind): void {
    if (this.disposed) return
    this.setHeadStatus(null)
    for (const def of CLI_AGENTS) {
      const det = this.store.detection(def.id)
      const current = this.action(def.id)
      let next = current
      if (kind === 'silent') {
        if (current.phase === 'waiting' || current.phase === 'checking') {
          next = reduceAgentAction(current, { type: 'detection', detection: det })
        } else if (current.phase === 'success' && !agentDetectionUsable(det)) {
          next = reduceAgentAction(current, { type: 'detection', detection: det })
        }
      } else {
        next = reduceAgentAction(current, { type: 'detection', detection: det })
      }
      this.actions.set(def.id, next)
      this.paintCard(def.id)
    }
  }

  /** silent：不把初始检测算成「刚登录成功」；只推进等待/检查中的动作。force 绕过模型发现缓存。 */
  private async refreshAll(mode: 'silent' | 'all' | CliAgentId, force = false): Promise<void> {
    if (this.disposed || !this.supported()) return
    if (mode !== 'silent') {
      const ids: CliAgentId[] = mode === 'all' ? CLI_AGENTS.map((d) => d.id) : [mode]
      for (const id of ids) {
        const next = reduceAgentAction(this.action(id), { type: 'detect-start' })
        this.actions.set(id, next)
        this.paintCard(id)
      }
    }
    await this.store.refresh(mode === 'silent' ? 'silent' : 'explicit', force)
  }

  private async startLogin(id: CliAgentId): Promise<void> {
    if (this.disposed) return
    if (this.action(id).phase === 'starting') return
    this.setAction(id, reduceAgentAction(this.action(id), { type: 'login-start' }))
    const command = this.deps.ai().cliAgents?.[id]?.command?.trim() || undefined
    let result: AgentLoginResult
    try {
      result = this.deps.loginAgent
        ? await this.deps.loginAgent(id, command)
        : { ok: false, state: 'failed', reason: 'open-terminal-failed' }
    } catch {
      result = { ok: false, state: 'failed', reason: 'login-failed' }
    }
    if (this.disposed) return
    const next = reduceAgentAction(this.action(id), { type: 'login-result', result })
    this.actions.set(id, next)
    this.paintCard(id)
    if (result.ok) await this.refreshAll('silent', true)
  }

  private paintCard(id: CliAgentId): void {
    const refs = this.cards.get(id)
    if (!refs) return
    const def = agentDefinition(id)
    if (!this.store.isLoaded()) {
      refs.installBadge.dataset.state = 'loading'
      refs.installBadge.textContent = t('ui.ai.agents.checking')
      refs.loginBadge.dataset.state = 'unknown'
      refs.loginBadge.textContent = t('ui.ai.agents.login.unknown')
      refs.hint.hidden = true
      refs.models.replaceChildren()
      const busy = document.createElement('span')
      busy.className = 'settings-hint'
      busy.textContent = t('ui.ai.agents.checking')
      refs.models.append(busy)
      refs.loginBtn.dataset.busy = '0'
      refs.loginBtn.disabled = true
      refs.detectBtn.dataset.busy = '1'
      refs.detectBtn.setAttribute('aria-busy', 'true')
      refs.action.hidden = true
      return
    }
    const det = this.store.detection(id)
    const usable = agentDetectionUsable(det)
    const action = this.action(id)
    refs.card.dataset.install = det.install
    refs.card.dataset.login = det.login

    // 安装状态徽标
    refs.installBadge.dataset.state = det.install
    refs.installBadge.textContent =
      det.install === 'ready'
        ? t('ui.ai.agents.install.ready')
        : det.install === 'error'
          ? t('ui.ai.agents.install.error')
          : t('ui.ai.agents.install.missing')

    // 登录状态徽标
    refs.loginBadge.dataset.state = det.login
    refs.loginBadge.textContent =
      det.login === 'logged-in'
        ? t('ui.ai.agents.login.in')
        : det.login === 'logged-out'
          ? t('ui.ai.agents.login.out')
          : det.login === 'error'
            ? t('ui.ai.agents.login.error')
            : t('ui.ai.agents.login.unknown')

    refs.version.textContent = det.version ?? '—'
    refs.path.textContent = det.path ?? (det.command || '—')
    refs.path.dataset.tip = det.path ?? ''
    refs.config.textContent = det.configFound ? t('ui.ai.agents.configFound') : t('ui.ai.agents.configMissing')
    const methodText = loginMethodText(det)
    refs.method.textContent = methodText || '—'
    if (refs.method.parentElement) refs.method.parentElement.hidden = methodText === ''

    // 模型
    refs.models.replaceChildren()
    refs.modelsLabel.textContent = det.models.length > 0
      ? t('ui.ai.agents.modelsCount', { n: String(det.models.length) })
      : t('ui.ai.agents.models')
    if (!usable) {
      const note = document.createElement('span')
      note.className = 'settings-hint'
      note.textContent =
        det.install === 'ready' ? t('ui.ai.agents.modelsNeedLogin') : t('ui.ai.agents.installHint')
      refs.models.append(note)
    } else if (det.models.length === 0) {
      const note = document.createElement('span')
      note.className = 'settings-hint'
      note.textContent = t('ui.ai.agents.modelsDefault')
      refs.models.append(note)
    } else {
      const shown = det.models.slice(0, 12)
      for (const model of shown) {
        const chip = document.createElement('span')
        chip.className = 'ai-agent-model-chip'
        chip.textContent = model
        chip.dataset.tip = model
        refs.models.append(chip)
      }
      const rest = det.models.length - shown.length
      if (rest > 0) {
        const more = document.createElement('span')
        more.className = 'ai-agent-model-chip ai-agent-model-more'
        more.textContent = t('ui.ai.agents.modelsMore', { n: String(rest) })
        refs.models.append(more)
      }
    }

    // 未安装/错误提示
    if (det.install === 'missing') {
      refs.hint.hidden = false
      const manual = refs.commandInput.value.trim()
      refs.hint.textContent = manual !== ''
        ? `${t('ui.ai.builtin.status.configuredUnavailable')} · ${t(def.install)}`
        : `${t('ui.ai.agents.notInstalledHint')} ${t(def.install)}`
    } else if (det.install === 'error' || det.login === 'error') {
      refs.hint.hidden = false
      refs.hint.textContent = errorText(det.error)
    } else {
      refs.hint.hidden = true
      refs.hint.textContent = ''
    }

    // 按钮状态（不用 disabled 抢走进行中按钮的焦点）
    const starting = action.phase === 'starting'
    refs.loginBtn.dataset.busy = starting ? '1' : '0'
    refs.loginBtn.setAttribute('aria-busy', starting ? 'true' : 'false')
    refs.loginBtn.disabled = det.install === 'missing'
    if (det.install === 'missing') refs.loginBtn.dataset.tip = t('ui.ai.agents.err.notInstalled')
    else delete refs.loginBtn.dataset.tip
    const loginLabel = refs.loginLabel
    loginLabel.textContent = t(usable ? 'ui.ai.agents.relogin' : 'ui.ai.agents.login')
    refs.loginBtn.dataset.aiAgentLoginBtn = id
    refs.detectBtn.dataset.busy = action.phase === 'checking' ? '1' : '0'
    refs.detectBtn.setAttribute('aria-busy', action.phase === 'checking' ? 'true' : 'false')
    refs.resetBtn.hidden = refs.commandInput.value.trim() === ''

    // 登录/检测动作反馈
    refs.action.dataset.phase = action.phase
    refs.action.dataset.state = action.phase
    if (action.phase === 'idle') {
      refs.action.hidden = true
      refs.action.textContent = ''
      return
    }
    refs.action.hidden = false
    switch (action.phase) {
      case 'starting':
        refs.action.textContent = t('ui.ai.agents.loginStarting')
        break
      case 'waiting':
        refs.action.textContent = t('ui.ai.agents.loginWaiting')
        break
      case 'checking':
        refs.action.textContent = t('ui.ai.agents.checking')
        break
      case 'success':
        refs.action.textContent = t('ui.ai.agents.loginSuccess')
        break
      case 'failed':
        refs.action.textContent = t('ui.ai.agents.loginFailed', { reason: errorText(action.reason) })
        break
    }
  }
}

/* ------------------------------------------------------------ 内置 Agent 提供方摘要 */

export interface AiBuiltinAgentsViewDeps extends AiAgentsViewDeps {
  /** 点「管理」切到 Agent 页（装配层给；摘要只读展示） */
  openAgents?: () => void
}

interface BuiltinAgentStatus {
  state: 'ready' | 'warning' | 'error' | 'missing'
  label: string
}

function builtinAgentStatus(def: (typeof CLI_AGENTS)[number], det: AgentDetection, configured: boolean): BuiltinAgentStatus {
  if (agentDetectionUsable(det)) return { state: 'ready', label: t('ui.ai.builtin.status.available') }
  if (det.install === 'error') return { state: 'error', label: t('ui.ai.builtin.status.detectError') }
  if (det.login === 'error') return { state: 'error', label: t('ui.ai.builtin.status.loginError') }
  if (det.install === 'missing') {
    return configured
      ? { state: 'warning', label: t('ui.ai.builtin.status.configuredUnavailable') }
      : { state: 'missing', label: t(def.install) }
  }
  if (det.login === 'logged-out') {
    return {
      state: 'warning',
      label: configured ? t('ui.ai.builtin.status.configuredNeedsLogin') : t('ui.ai.builtin.status.needsLogin'),
    }
  }
  return { state: 'warning', label: t('ui.ai.builtin.status.unknown') }
}

/**
 * 打开 AI 设置（默认提供商页）就能看到的自动识别结果：只列真实检测到的内置
 * Agent 或已有手动配置的条目，复用 Agent 品牌 mark 与主题 token；不发起探测/模型调用。
 */
export class AiBuiltinAgentsView {
  private readonly deps: AiBuiltinAgentsViewDeps
  private readonly store: AgentDetectionStore
  private unsubscribe: (() => void) | null = null
  private host: HTMLElement | null = null
  private disposed = false

  constructor(deps: AiBuiltinAgentsViewDeps, store: AgentDetectionStore) {
    this.deps = deps
    this.store = store
    this.unsubscribe = store.subscribe(() => {
      if (this.host?.isConnected) this.render()
    })
  }

  mount(host: HTMLElement): void {
    this.host = host
    this.render()
    void this.store.ensure()
  }

  dispose(): void {
    this.disposed = true
    this.unsubscribe?.()
    this.unsubscribe = null
    this.host = null
  }

  private render(): void {
    const host = this.host
    if (!host || this.disposed) return
    const wrap = document.createElement('div')
    wrap.className = 'ai-builtin'
    wrap.dataset.aiBuiltin = ''

    const head = document.createElement('div')
    head.className = 'ai-builtin-head'
    const intro = document.createElement('div')
    intro.className = 'ai-agents-intro'
    const title = document.createElement('h3')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.ai.builtin.title')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.ai.builtin.hint')
    intro.append(title, hint)

    const headActions = document.createElement('div')
    headActions.className = 'ai-builtin-head-actions'
    const refresh = document.createElement('button')
    refresh.type = 'button'
    refresh.className = 'ui-btn ai-agents-refresh'
    refresh.dataset.aiBuiltinRefresh = ''
    const refreshIcon = document.createElement('span')
    refreshIcon.className = 'ai-agents-btn-icon'
    renderIcon(refreshIcon, 'lucide:refresh-cw', 'refresh-cw', 'sm')
    refresh.append(refreshIcon, document.createTextNode(t('ui.ai.agents.refreshAll')))
    refresh.addEventListener('click', () => {
      void this.store.refresh('explicit', true)
    })
    headActions.append(refresh)
    if (this.deps.openAgents) {
      const manage = document.createElement('button')
      manage.type = 'button'
      manage.className = 'ui-btn'
      manage.dataset.aiBuiltinOpen = ''
      manage.textContent = t('ui.ai.builtin.manage')
      manage.addEventListener('click', () => this.deps.openAgents?.())
      headActions.append(manage)
    }
    head.append(intro, headActions)
    wrap.append(head)

    if (!this.store.supported()) {
      const unsupported = document.createElement('p')
      unsupported.className = 'settings-hint ai-agents-unsupported'
      unsupported.textContent = t('ui.ai.agents.unsupported')
      wrap.append(unsupported)
      host.replaceChildren(wrap)
      return
    }

    if (!this.store.isLoaded()) {
      const loading = document.createElement('p')
      loading.className = 'settings-hint ai-builtin-status'
      loading.dataset.aiBuiltinStatus = ''
      loading.setAttribute('role', 'status')
      loading.textContent = t('ui.ai.agents.checking')
      wrap.append(loading)
      host.replaceChildren(wrap)
      return
    }

    const ai = this.deps.ai()
    const rows: { def: (typeof CLI_AGENTS)[number]; det: AgentDetection; configured: boolean; manual: string }[] = []
    const seen = new Set<CliAgentId>()
    for (const def of CLI_AGENTS) {
      if (seen.has(def.id)) continue
      seen.add(def.id)
      const det = this.store.detection(def.id)
      const manual = (ai.cliAgents?.[def.id]?.command ?? '').trim()
      const configured = manual !== '' || det.configFound || ai.configs.some((cfg) => cfg.agent === def.id)
      if (det.install === 'missing' && !configured) continue
      rows.push({ def, det, configured, manual })
    }

    const status = document.createElement('p')
    status.className = 'settings-hint ai-builtin-status'
    status.dataset.aiBuiltinStatus = ''
    status.setAttribute('role', 'status')
    status.textContent = rows.length > 0
      ? t('ui.ai.builtin.count', { n: String(rows.length) })
      : t('ui.ai.builtin.empty')
    wrap.append(status)

    if (rows.length > 0) {
      const grid = document.createElement('div')
      grid.className = 'ai-builtin-grid'
      for (const row of rows) grid.append(this.buildCard(row.def, row.det, row.configured, row.manual))
      wrap.append(grid)
    }
    host.replaceChildren(wrap)
  }

  private buildCard(
    def: (typeof CLI_AGENTS)[number],
    det: AgentDetection,
    configured: boolean,
    manual: string,
  ): HTMLElement {
    const status = builtinAgentStatus(def, det, configured)
    const card = document.createElement('article')
    card.className = 'ai-builtin-card'
    card.dataset.aiBuiltinCard = def.id
    card.dataset.state = status.state
    card.dataset.install = det.install
    card.dataset.login = det.login

    const top = document.createElement('div')
    top.className = 'ai-builtin-card-head'
    const icon = document.createElement('span')
    icon.className = 'ai-agent-icon ai-builtin-icon'
    icon.dataset.aiBuiltinIcon = def.id
    renderAgentMark(icon, def.id)
    const idBox = document.createElement('div')
    idBox.className = 'ai-agent-id'
    const nameRow = document.createElement('div')
    nameRow.className = 'ai-agent-name-row'
    const name = document.createElement('h4')
    name.className = 'ai-agent-name'
    name.textContent = def.name
    const cmd = document.createElement('code')
    cmd.className = 'ai-agent-cmd'
    cmd.textContent = manual || det.command || def.command
    nameRow.append(name, cmd)
    const desc = document.createElement('p')
    desc.className = 'settings-hint ai-agent-desc'
    desc.textContent = t(def.desc)
    idBox.append(nameRow, desc)
    const badge = document.createElement('span')
    badge.className = 'ai-agent-badge ai-builtin-badge'
    badge.dataset.state = status.state
    badge.textContent = status.label
    top.append(icon, idBox, badge)

    const meta = document.createElement('dl')
    meta.className = 'ai-agent-meta ai-builtin-meta'
    const addMeta = (labelKey: MsgId, value: string, tip?: string): void => {
      if (value === '') return
      const row = document.createElement('div')
      row.className = 'ai-agent-meta-row'
      const dt = document.createElement('dt')
      dt.className = 'settings-label'
      dt.textContent = t(labelKey)
      const dd = document.createElement('dd')
      dd.className = 'ai-agent-meta-value'
      dd.textContent = value
      if (tip !== undefined && tip !== '') dd.dataset.tip = tip
      row.append(dt, dd)
      meta.append(row)
    }
    if (det.version) addMeta('ui.ai.agents.version', det.version)
    if (det.path) addMeta('ui.ai.agents.path', det.path, det.path)
    else if (manual !== '') addMeta('ui.ai.builtin.manualCommand', manual, manual)
    addMeta(
      'ui.ai.agents.config',
      det.configFound ? t('ui.ai.agents.configFound') : t('ui.ai.agents.configMissing'),
    )
    const methodText = loginMethodText(det)
    if (methodText !== '') addMeta('ui.ai.agents.loginMethod', methodText)
    if (agentDetectionUsable(det) && det.models.length > 0) {
      const shown = det.models.slice(0, 4).join(' · ')
      const rest = det.models.length - 4
      addMeta(
        'ui.ai.builtin.models',
        rest > 0 ? `${shown} · ${t('ui.ai.agents.modelsMore', { n: String(rest) })}` : shown,
      )
    }

    const wrap = document.createElement('div')
    wrap.className = 'ai-builtin-card-body'
    wrap.append(top, meta)
    if (det.install === 'error' || det.login === 'error') {
      const err = document.createElement('p')
      err.className = 'settings-hint sync-hint--warn ai-builtin-error'
      err.textContent = errorText(det.error)
      wrap.append(err)
    }
    card.append(wrap)
    return card
  }
}
