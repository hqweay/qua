/**
 * **设置 · AI · Agent 工具**：本机 CLI Agent 的检测、登录与手动路径。
 *
 * 卡片状态全部来自主进程检测 + 官方配置解析；未安装/未登录的 Agent 不会生成
 * 可用模型配置。凭据永远留在官方工具和系统钥匙串，这里只显示状态、版本、路径、
 * 模型名与封闭错误码。
 */
import {
  CLI_AGENTS,
  agentDetectionUsable,
  reduceAgentAction,
  sanitizeAgentDetections,
  syncAgentConfigs,
  type AgentActionState,
  type AgentDetection,
  type AgentErrorCode,
  type AgentLoginResult,
} from '../../core/ai/agents.ts'
import type { AiPrefs, CliAgentId } from '../../core/ai/config.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { renderAgentMark } from '../agent-icons.ts'

export interface AiAgentsBridge {
  detectAgents?: (
    overrides?: Partial<Record<CliAgentId, string>>,
    options?: { force?: boolean },
  ) => Promise<AgentDetection[]>
  loginAgent?: (id: CliAgentId, command?: string) => Promise<AgentLoginResult>
  agentsSupported?: () => boolean
}

export interface AiAgentsViewDeps extends AiAgentsBridge {
  ai: () => AiPrefs
  saveAi: (next: AiPrefs) => void
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
}

interface AgentBit {
  desc: MsgId
  install: MsgId
}

const AGENT_BITS: Record<CliAgentId, AgentBit> = {
  codex: {
    desc: 'ui.ai.agents.desc.codex',
    install: 'ui.ai.agents.install.codex',
  },
  claude: {
    desc: 'ui.ai.agents.desc.claude',
    install: 'ui.ai.agents.install.claude',
  },
  opencode: {
    desc: 'ui.ai.agents.desc.opencode',
    install: 'ui.ai.agents.install.opencode',
  },
  'deepseek-harness': {
    desc: 'ui.ai.agents.desc.deepseekHarness',
    install: 'ui.ai.agents.install.deepseekHarness',
  },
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

function unknownDetection(id: CliAgentId, error?: AgentErrorCode): AgentDetection {
  const def = CLI_AGENTS.find((d) => d.id === id) ?? CLI_AGENTS[0]
  return {
    id,
    install: error ? 'error' : 'missing',
    command: def.command,
    login: 'unknown',
    models: [],
    configFound: false,
    ...(error ? { error } : {}),
  }
}

export class AiAgentsView {
  private readonly deps: AiAgentsViewDeps
  private readonly detections = new Map<CliAgentId, AgentDetection>()
  private readonly actions = new Map<CliAgentId, AgentActionState>()
  private readonly cards = new Map<CliAgentId, AgentCardRefs>()
  private host: HTMLElement | null = null
  private headStatus: HTMLElement | null = null
  private refreshing: Promise<void> | null = null
  private loaded = false
  private disposed = false

  private readonly onWindowFocus = (): void => {
    if (this.disposed || !this.host) return
    // 只有登录后等待回焦确认时才需要重检；starting/checking 已有在途流程，不得因焦点重复拉起检测
    if ([...this.actions.values()].some((a) => a.phase === 'waiting')) void this.refreshAll('silent', true)
  }

  constructor(deps: AiAgentsViewDeps) {
    this.deps = deps
  }

  mount(host: HTMLElement): void {
    this.host = host
    this.cards.clear()
    this.loaded = false
    for (const def of CLI_AGENTS) {
      const cur = this.actions.get(def.id)
      if (cur?.phase === 'success') this.actions.delete(def.id)
    }
    this.build()
    window.addEventListener('focus', this.onWindowFocus)
    if (!this.supported()) {
      this.loaded = true
      this.deps.saveAi(syncAgentConfigs(this.deps.ai(), []))
      return
    }
    void this.refreshAll('silent')
  }

  dispose(): void {
    this.disposed = true
    window.removeEventListener('focus', this.onWindowFocus)
    this.host = null
    this.cards.clear()
  }

  private supported(): boolean {
    return this.deps.agentsSupported ? this.deps.agentsSupported() : this.deps.detectAgents !== undefined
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
    const bit = AGENT_BITS[id]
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
    desc.textContent = t(bit.desc)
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

  private overrides(): Partial<Record<CliAgentId, string>> {
    const out: Partial<Record<CliAgentId, string>> = {}
    for (const def of CLI_AGENTS) {
      const cmd = this.deps.ai().cliAgents?.[def.id]?.command?.trim()
      if (cmd) out[def.id] = cmd
    }
    return out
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

  private setDetections(detections: readonly AgentDetection[]): void {
    const map = new Map<CliAgentId, AgentDetection>()
    for (const def of CLI_AGENTS) {
      const found = detections.find((d) => d.id === def.id)
      map.set(def.id, found ?? unknownDetection(def.id))
    }
    for (const def of CLI_AGENTS) this.detections.set(def.id, map.get(def.id)!)
    this.loaded = true
    const next = syncAgentConfigs(this.deps.ai(), [...map.values()])
    if (JSON.stringify(next.configs) !== JSON.stringify(this.deps.ai().configs)) {
      this.deps.saveAi(next)
    }
  }

  /** silent：不把初始检测算成「刚登录成功」；只推进等待/检查中的动作。force 绕过模型发现缓存。 */
  private async refreshAll(mode: 'silent' | 'all' | CliAgentId, force = false): Promise<void> {
    if (this.disposed || !this.supported()) return
    if (this.refreshing) {
      if (mode === 'silent') return this.refreshing
      await this.refreshing
    }
    if (this.disposed || !this.supported()) return
    if (mode !== 'silent') {
      const ids: CliAgentId[] = mode === 'all' ? CLI_AGENTS.map((d) => d.id) : [mode]
      for (const id of ids) {
        const next = reduceAgentAction(this.action(id), { type: 'detect-start' })
        this.actions.set(id, next)
        this.paintCard(id)
      }
    }
    const overrides = this.overrides()
    const detect = this.deps.detectAgents
    const task = (async () => {
      let detections: AgentDetection[]
      try {
        detections = detect
          ? sanitizeAgentDetections(await detect(
              Object.keys(overrides).length > 0 ? overrides : undefined,
              mode !== 'silent' || force ? { force: true } : undefined,
            ))
          : []
      } catch {
        detections = CLI_AGENTS.map((def) => unknownDetection(def.id, 'spawn-failed'))
      }
      if (this.disposed) return
      this.setDetections(detections)
      this.setHeadStatus(null)
      for (const def of CLI_AGENTS) {
        const det = this.detections.get(def.id)!
        const current = this.action(def.id)
        let next = current
        if (mode === 'silent') {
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
    })().finally(() => {
      this.refreshing = null
    })
    this.refreshing = task
    await task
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
    if (!this.loaded) {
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
    const det = this.detections.get(id) ?? unknownDetection(id)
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
      refs.hint.textContent = `${t('ui.ai.agents.notInstalledHint')} ${t(AGENT_BITS[id].install)}`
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
