import {
  ACP_NATIVE_PRESETS,
  ACP_REGISTRY_MAX_ARG,
  ACP_REGISTRY_MAX_ARGS,
  ACP_REGISTRY_MAX_COMMAND,
  ACP_REGISTRY_MAX_INSTANCES,
  ACP_REGISTRY_MAX_NAME,
  acpInstanceFingerprint,
  normalizeAcpInstance,
  type AcpRegistryInstance,
} from '../../core/ai/acp-registry.ts'
import { parseAcpLaunchJson } from '../../core/ai/acp-import.ts'
import type { AcpCatalogEntry, AcpCatalogResult } from '../../core/ai/acp-catalog.ts'
import type { AcpProbeResult } from '../../core/ai/acp-probe.ts'
import { isAcpAgentAuthMethod } from '../../core/ai/acp-probe.ts'
import { acpNoteToolsAllowed, assistantAcpCapabilities, withAcpCapabilities } from '../../core/ai/assistant-agent.ts'
import { syncAcpConfigs, type AiPrefs } from '../../core/ai/config.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { renderAgentMark } from '../agent-icons.ts'
import '../../styles/ai-connections.css'

function acpProbeProblem(result: AcpProbeResult): MsgId {
  switch (result.error) {
    case 'executable-not-found': return 'ui.ai.acp.problem.missing'
    case 'spawn': return 'ui.ai.acp.problem.spawn'
    case 'unsupported': return 'ui.ai.agents.unsupported'
    case 'bad-args': return 'ui.ai.errBadArgs'
    case 'timeout': return 'ui.ai.errTimeout'
    case 'unsupported-protocol-version': return 'ui.ai.acp.problem.version'
    case 'bad-initialize-response':
    case 'bad-session-response':
    case 'bad-auth-response':
    case 'bad-output': return 'ui.ai.acp.problem.invalid'
    case 'auth-failed': return 'ui.ai.agents.err.loginFailed'
    case 'auth_required':
    case 'auth-method-unavailable': return 'ui.ai.acp.problem.auth'
  }
  if (/^-32000\s+connection closed/.test(result.error)) return 'ui.ai.acp.problem.closed'
  if (/^-32000\b/.test(result.error) && result.capabilities.authMethods.length) return 'ui.ai.acp.problem.auth'
  return result.phase === 'session' ? 'ui.ai.acp.cap.errorSession' : 'ui.ai.acp.cap.errorInit'
}

function capabilityNames(items: readonly { id: string; name: string }[], currentId?: string): string {
  const current = items.find(item => item.id === currentId)
  const ordered = current ? [current, ...items.filter(item => item !== current)] : items
  const names = ordered.slice(0, 8).map(item => item.name)
  if (ordered.length > names.length) names.push('+' + (ordered.length - names.length))
  return names.join(' · ')
}

function acpIconMark(instance: AcpRegistryInstance): 'opencode' | null {
  const name = instance.command.trim().toLowerCase().split(/[\\/]/).pop()?.replace(/\.(exe|cmd|bat|ps1)$/, '') ?? ''
  if (name === 'opencode') return 'opencode'
  return null
}

function renderAcpIcon(host: HTMLElement, instance: AcpRegistryInstance): void {
  const mark = acpIconMark(instance)
  if (mark) renderAgentMark(host, mark)
  else renderIcon(host, 'lucide:bot', 'bot', 'sm')
}

export interface AiAcpBridge {
  probeAcpInstance?: (instance: AcpRegistryInstance) => Promise<AcpProbeResult>
  loadAcpCatalog?: () => Promise<AcpCatalogResult>
  authenticateAcpInstance?: (instance: AcpRegistryInstance, methodId: string) => Promise<AcpProbeResult>
}

export interface AiAcpViewDeps extends AiAcpBridge {
  ai: () => AiPrefs
  saveAi: (next: AiPrefs) => void
}

const FAIL: AcpProbeResult = {
  ok: false,
  phase: 'initialize',
  error: 'bad-output',
  capabilities: {
    protocolVersion: 0,
    agent: null,
    authMethods: [],
    sessions: { load: false, resume: false, list: false },
    tools: { acpToolCalls: true, mcpStdio: true, mcpHttp: false, mcpSse: false },
    prompt: { image: false, audio: false, embeddedContext: false },
    modes: { available: [], currentId: '', canSelect: false },
    models: null,
  },
}

function newId(): string {
  const raw = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `acp-${raw}`
}

type AcpCheck =
  | { state: 'checking'; fingerprint: string }
  | { state: 'checked'; fingerprint: string; result: AcpProbeResult }

export class AiAcpView {
  private readonly deps: AiAcpViewDeps
  private readonly checks = new Map<string, AcpCheck>()
  private host: HTMLElement | null = null
  private source: 'common' | 'catalog' = 'common'
  private query = ''
  private selectedCandidate = ''
  private catalog: 'idle' | 'loading' | 'failed' | AcpCatalogEntry[] = 'idle'
  private searchComposing = false
  private draft: { id?: string; name: string; command: string; args: string[]; tools?: 'none' } | null = null

  constructor(deps: AiAcpViewDeps) {
    this.deps = deps
  }

  mount(host: HTMLElement): void {
    this.host = host
    this.render()
  }

  dispose(): void {
    this.checks.clear()
    this.host = null
  }

  focusPicker(): void {
    const search = this.host?.querySelector<HTMLInputElement>('[data-ai-acp-search]')
    if (!search) return
    search.scrollIntoView?.({ block: 'nearest' })
    search.focus()
  }

  private instances(): AcpRegistryInstance[] {
    return this.deps.ai().acpInstances ?? []
  }

  private save(instances: AcpRegistryInstance[], selectedId?: string): void {
    const ai = this.deps.ai()
    for (const previous of ai.acpInstances ?? []) {
      const nextInstance = instances.find((instance) => instance.id === previous.id)
      if (!nextInstance || !nextInstance.enabled || acpInstanceFingerprint(previous) !== acpInstanceFingerprint(nextInstance)) {
        this.checks.delete(previous.id)
      }
    }
    const next: AiPrefs = { ...ai }
    if (instances.length > 0) next.acpInstances = instances
    else delete next.acpInstances
    const chosen = selectedId !== undefined ? selectedId : ai.acpSelectedId
    if (chosen !== undefined && chosen !== '') {
      next.acpSelectedId = chosen
    } else {
      delete next.acpSelectedId
    }
    this.deps.saveAi(syncAcpConfigs(next))
  }

  private replaceInstance(id: string, patch: Partial<AcpRegistryInstance>): void {
    const next = this.instances().map((item) => {
      if (item.id !== id) return item
      return normalizeAcpInstance({ ...item, ...patch }) ?? item
    })
    this.save(next)
  }

  private openDraft(candidate?: { name: string; command: string; args: readonly string[]; tools?: 'none' }, instanceId?: string): void {
    this.draft = candidate
      ? { ...(instanceId ? { id: instanceId } : {}), name: candidate.name, command: candidate.command, args: [...candidate.args], ...(candidate.tools === 'none' ? { tools: 'none' } : {}) }
      : { name: '', command: '', args: [], tools: 'none' }
    this.render()
    this.host?.querySelector<HTMLInputElement>('[data-ai-acp-draft-name]')?.focus()
  }

  private saveDraft(): void {
    const draft = this.draft
    if (!draft || this.draftError(draft) !== undefined) return
    let savedId = draft.id
    if (draft.id) {
      this.replaceInstance(draft.id, { name: draft.name.trim(), command: draft.command.trim(), args: draft.args, tools: draft.tools })
    } else {
      const existing = this.instances()
      const baseName = draft.name.trim()
      let name = baseName
      for (let n = 2; existing.some((item) => item.name === name); n += 1) {
        const suffix = ` ${n}`
        name = `${baseName.slice(0, ACP_REGISTRY_MAX_NAME - suffix.length)}${suffix}`
      }
      const instance = normalizeAcpInstance({
        id: newId(),
        name,
        command: draft.command.trim(),
        args: draft.args,
        enabled: false,
        ...(draft.tools === 'none' ? { tools: 'none' } : {}),
      })
      if (!instance) return
      savedId = instance.id
      this.save([...existing, instance])
    }
    this.draft = null
    this.selectedCandidate = ''
    this.render(savedId)
  }

  private draftError(draft: { id?: string; name: string; command: string; args: string[] }): { key: MsgId; values?: Record<string, string> } | undefined {
    const name = draft.name.trim()
    const command = draft.command.trim()
    if (name === '') return { key: 'ui.ai.acp.draft.error.nameRequired' }
    if (name.length > ACP_REGISTRY_MAX_NAME) return { key: 'ui.ai.acp.draft.error.nameTooLong', values: { max: String(ACP_REGISTRY_MAX_NAME) } }
    if (command === '') return { key: 'ui.ai.acp.draft.error.commandRequired' }
    if (command.length > ACP_REGISTRY_MAX_COMMAND) return { key: 'ui.ai.acp.draft.error.commandTooLong', values: { max: String(ACP_REGISTRY_MAX_COMMAND) } }
    if (/[\u0000-\u001f\u007f]/.test(name)) return { key: 'ui.ai.acp.draft.error.invalidText', values: { field: t('ui.ai.acp.name') } }
    if (/[\u0000-\u001f\u007f]/.test(command)) return { key: 'ui.ai.acp.draft.error.invalidText', values: { field: t('ui.ai.acp.command') } }
    if (draft.args.length > ACP_REGISTRY_MAX_ARGS) return { key: 'ui.ai.acp.draft.error.tooManyArgs', values: { max: String(ACP_REGISTRY_MAX_ARGS) } }
    if (draft.args.some((arg) => arg.length > ACP_REGISTRY_MAX_ARG)) return { key: 'ui.ai.acp.draft.error.argTooLong', values: { max: String(ACP_REGISTRY_MAX_ARG) } }
    if (draft.args.some((arg) => /[\u0000-\u001f\u007f]/.test(arg))) return { key: 'ui.ai.acp.draft.error.invalidText', values: { field: t('ui.ai.acp.args') } }
    if (!draft.id && this.instances().length >= ACP_REGISTRY_MAX_INSTANCES) return { key: 'ui.ai.acp.draft.error.tooManyInstances', values: { max: String(ACP_REGISTRY_MAX_INSTANCES) } }
    return undefined
  }

  private focusSavedInstance(id: string): void {
    if (!this.host) return
    const card = Array.from(this.host.querySelectorAll<HTMLElement>('[data-ai-acp-instance]'))
      .find((item) => item.dataset.aiAcpInstance === id)
    if (!card) return
    const details = card.querySelector<HTMLDetailsElement>('.ai-acp-details')
    if (details) details.open = true
    card.scrollIntoView?.({ block: 'nearest' })
    card.querySelector<HTMLInputElement>(`[data-ai-acp-enabled="${CSS.escape(id)}"]`)?.focus()
  }

  private removeInstance(id: string): void {
    const selected = this.deps.ai().acpSelectedId === id ? id : undefined
    this.save(this.instances().filter((item) => item.id !== id), selected)
    this.render()
  }

  private async probe(id: string): Promise<void> {
    await this.runCheck(id)
  }

  private checkFor(instance: AcpRegistryInstance): AcpCheck | undefined {
    const check = this.checks.get(instance.id)
    return check && instance.enabled && check.fingerprint === acpInstanceFingerprint(instance) ? check : undefined
  }

  private async runCheck(id: string, methodId?: string): Promise<void> {
    const instance = this.instances().find((item) => item.id === id)
    if (!instance || !instance.enabled || this.checkFor(instance)?.state === 'checking') return
    const run = methodId === undefined
      ? this.deps.probeAcpInstance && (() => this.deps.probeAcpInstance!(instance))
      : this.deps.authenticateAcpInstance && (() => this.deps.authenticateAcpInstance!(instance, methodId))
    const fingerprint = acpInstanceFingerprint(instance)
    const request: AcpCheck = { state: 'checking', fingerprint }
    this.checks.set(id, request)
    this.render()
    const selector = `[data-ai-acp-status="${CSS.escape(id)}"]`
    const progress = this.host?.querySelector<HTMLElement>(selector)
    progress?.focus({ preventScroll: true })
    let result = FAIL
    try {
      result = run ? await run() : { ...FAIL, error: 'unsupported' }
    } catch {
      result = FAIL
    }
    const current = this.instances().find((item) => item.id === id)
    // 停用后又启用同一命令时指纹相同，过期回执仍不能写入新一轮的设备偏好。
    if (!current || this.checkFor(current) !== request) return
    const showResult = progress?.isConnected && progress === document.activeElement
    this.checks.set(id, { state: 'checked', fingerprint, result })
    this.deps.saveAi(withAcpCapabilities(this.deps.ai(), current, result.ok ? result.capabilities : null))
    this.render()
    if (showResult) {
      const status = this.host?.querySelector<HTMLElement>(selector)
      status?.focus({ preventScroll: true })
      status?.scrollIntoView?.({ block: 'nearest' })
    }
  }

  private async loadCatalog(): Promise<void> {
    if (!this.deps.loadAcpCatalog || this.catalog === 'loading') return
    this.catalog = 'loading'
    this.render()
    try {
      const result = await this.deps.loadAcpCatalog()
      this.catalog = result.ok ? result.entries : 'failed'
    } catch { this.catalog = 'failed' }
    this.render()
  }

  private async authenticate(id: string, methodId: string): Promise<void> {
    await this.runCheck(id, methodId)
  }

  private filterCandidates(): void {
    const rows = this.host?.querySelector('[data-ai-acp-candidates]')
    if (!rows) return
    const query = this.query.trim().toLowerCase()
    let visible = 0
    const candidates = rows.querySelectorAll<HTMLElement>('[data-ai-acp-candidate]')
    for (const candidate of candidates) {
      const matches = (candidate.dataset.searchText ?? '').includes(query)
      candidate.hidden = !matches
      if (matches) visible += 1
    }
    const count = this.host?.querySelector<HTMLElement>('[data-ai-acp-count]')
    if (count) {
      const total = String(candidates.length)
      count.hidden = candidates.length === 0
      count.textContent = query ? visible + ' / ' + total : total
      count.setAttribute('aria-label', t('ui.ai.acp.count', { visible: String(visible), total }))
    }
    const preview = this.host?.querySelector<HTMLElement>('[data-ai-acp-preview]')
    if (preview) preview.hidden = !rows.querySelector('[data-selected=true]:not([hidden])')
    const empty = rows.querySelector<HTMLElement>('[data-ai-acp-empty]')
    if (empty) {
      empty.hidden = visible > 0
      empty.textContent = this.query.trim() === '' && this.source === 'catalog'
        ? t('ui.ai.acp.catalog.empty')
        : t('ui.ai.acp.search.empty')
    }
  }

  private capLine(label: string, value: string): HTMLElement {
    const row = document.createElement('div')
    row.className = 'ai-acp-cap-row'
    const dt = document.createElement('span')
    dt.className = 'ai-acp-cap-label'
    dt.textContent = label
    const dd = document.createElement('span')
    dd.className = 'ai-acp-cap-value'
    dd.textContent = value
    row.append(dt, dd)
    return row
  }

  private capabilityLines(result: AcpProbeResult, instance: AcpRegistryInstance): HTMLElement[] {
    const lines: HTMLElement[] = []
    const caps = result.capabilities
    const yn = (v: boolean): string => t(v ? 'ui.ai.acp.cap.yes' : 'ui.ai.acp.cap.no')
    if (caps.protocolVersion > 0 || caps.agent !== null) {
      const head: string[] = []
      if (caps.protocolVersion > 0) head.push(t('ui.ai.acp.cap.protocol', { v: String(caps.protocolVersion) }))
      if (caps.agent) {
        head.push(t('ui.ai.acp.cap.agent', {
          name: caps.agent.name,
          version: caps.agent.version,
        }).trim())
      }
      lines.push(this.capLine('ACP', head.join(' · ')))
    }
    if (result.authStatus) {
      const status = result.authStatus
      const labels = {
        authenticated: 'ui.ai.agents.login.in', unauthenticated: 'ui.ai.agents.login.out',
        unknown: 'ui.ai.agents.login.error', not_required: 'ui.ai.acp.auth.optional',
      } as const
      lines.push(this.capLine(t('ui.ai.acp.auth.status'), [t(labels[status.state]), ...status.accounts].join(' · ')))
    }
    lines.push(this.capLine(
      t('ui.ai.acp.cap.resume'),
      `${t(caps.sessions.load || caps.sessions.resume ? 'ui.ai.acp.cap.resumeYes' : 'ui.ai.acp.cap.resumeNo')} · ${
        t('ui.ai.acp.cap.resumeDetail', {
          load: yn(caps.sessions.load),
          resume: yn(caps.sessions.resume),
          list: yn(caps.sessions.list),
        })}`,
    ))
    lines.push(this.capLine(
      t('ui.ai.acp.cap.tools'),
      t('ui.ai.acp.cap.toolsDetail', {
        stdio: caps.tools.mcpStdio ? ' · MCP stdio' : '',
        http: caps.tools.mcpHttp ? ' · MCP HTTP' : '',
        sse: caps.tools.mcpSse ? ' · MCP SSE' : '',
      }),
    ))
    lines.push(this.capLine(
      t('ui.ai.acp.cap.noteTools'),
      t(instance.tools === 'none'
        ? 'ui.ai.acp.tools.disabled'
        : acpNoteToolsAllowed(instance, caps) ? 'ui.ai.acp.cap.noteAllowed' : 'ui.ai.acp.cap.noteUnsupported'),
    ))
    const inputs = [
      t('ui.ai.attachments.kind.text'),
      caps.prompt.image ? t('ui.ai.attachments.kind.image') : '',
      caps.prompt.audio ? t('ui.ai.acp.cap.audio') : '',
      caps.prompt.embeddedContext ? t('ui.ai.acp.cap.embedded') : '',
    ]
    lines.push(this.capLine(t('ui.ai.acp.cap.prompt'), inputs.filter(Boolean).join(' · ')))
    lines.push(this.capLine(
      t('ui.ai.acp.cap.modes'),
      capabilityNames(caps.modes.available, caps.modes.currentId) || t('ui.ai.acp.cap.modesNone'),
    ))
    lines.push(this.capLine(
      t('ui.ai.acp.cap.models'),
      capabilityNames(caps.models?.available ?? [], caps.models?.currentId) || t('ui.ai.acp.cap.modelsNone'),
    ))
    if (caps.reasoningLevels?.length) {
      lines.push(this.capLine(
        t('ui.ai.reasoning.label'),
        capabilityNames(caps.reasoningLevels.map(id => ({ id, name: id }))),
      ))
    }
    if (caps.authMethods.length) {
      lines.push(this.capLine(t('ui.ai.acp.cap.auth'), capabilityNames(caps.authMethods)))
      const variables = [...new Set(caps.authMethods.flatMap(method => method.envVars))]
      if (variables.length) lines.push(this.capLine(t('ui.ai.acp.cap.env'), variables.join(' · ')))
    }
    return lines
  }

  private cardStatus(instance: AcpRegistryInstance): { state: string; label: string } {
    if (!instance.enabled) {
      return { state: 'warning', label: t('ui.ai.acp.status.configuredDisabled') }
    }
    const check = this.checkFor(instance)
    if (check?.state === 'checking') return { state: 'loading', label: t('ui.ai.acp.probing') }
    const result = this.probeResult(instance)
    if (!result) return { state: 'warning', label: t('ui.ai.acp.status.configuredPending') }
    if (result.ok) {
      return { state: 'ready', label: t(check ? 'ui.ai.acp.status.available' : 'ui.ai.acp.status.lastAvailable') }
    }
    return { state: 'error', label: t('ui.ai.acp.status.unavailable') }
  }

  private probeResult(instance: AcpRegistryInstance): AcpProbeResult | undefined {
    const recent = this.checkFor(instance)
    if (recent?.state === 'checked') return recent.result
    const capabilities = assistantAcpCapabilities(this.deps.ai(), instance)
    return capabilities ? { ok: true, phase: 'done', error: '', capabilities } : undefined
  }

  private buildCard(instance: AcpRegistryInstance): HTMLElement {
    const card = document.createElement('article')
    card.className = 'ai-agent-card ai-acp-card'
    card.dataset.aiAcpInstance = instance.id
    card.dataset.enabled = instance.enabled ? '1' : '0'
    const details = document.createElement('details')
    details.className = 'ai-acp-details'
    details.setAttribute('aria-label', t('ui.ai.acp.instance.details'))
    const summary = document.createElement('summary')
    summary.className = 'ai-acp-summary'
    const icon = document.createElement('span')
    icon.className = 'ai-agent-icon ai-acp-icon'
    renderAcpIcon(icon, instance)
    const title = document.createElement('strong')
    title.textContent = instance.name
    const status = this.cardStatus(instance)
    const badge = document.createElement('span')
    badge.className = 'ai-agent-badge ai-acp-badge'
    badge.dataset.aiAcpBadge = instance.id
    badge.dataset.state = status.state
    badge.textContent = status.label
    const chevron = document.createElement('span')
    chevron.className = 'ai-agent-toggle'
    chevron.setAttribute('aria-hidden', 'true')
    renderIcon(chevron, 'lucide:chevron-down', 'chevron-down', 'sm')
    summary.append(icon, title, badge, chevron)
    details.append(summary)

    const body = document.createElement('div')
    body.className = 'ai-acp-body'
    const security = document.createElement('p')
    security.className = 'settings-hint ai-acp-security'
    security.textContent = t('ui.ai.acp.security')
    body.append(security)
    const head = document.createElement('div')
    head.className = 'ai-acp-head'
    const toggle = (
      key: string, checked: boolean, labelKey: MsgId,
      patch: (active: boolean) => Partial<AcpRegistryInstance>, hint?: MsgId,
    ) => {
      const label = document.createElement('label')
      label.className = 'ai-acp-enabled'
      if (hint) label.title = t(hint)
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.checked = checked
      input.dataset[key] = instance.id
      input.addEventListener('change', () => {
        this.replaceInstance(instance.id, patch(input.checked))
        this.render()
      })
      const text = document.createElement('span')
      text.textContent = t(labelKey)
      label.append(input, text)
      head.append(label)
    }
    toggle('aiAcpEnabled', instance.enabled, 'ui.ai.acp.enabled', enabled => ({ enabled }))
    toggle('aiAcpTools', instance.tools !== 'none', 'ui.ai.acp.tools.enabled',
      active => ({ tools: active ? undefined : 'none' }), 'ui.ai.acp.tools.hint')
    toggle('aiAcpPinV1', instance.protocolVersion === 1, 'ui.ai.acp.pinV1',
      active => ({ protocolVersion: active ? 1 : undefined }), 'ui.ai.acp.pinV1Hint')

    const actions = document.createElement('div')
    actions.className = 'ai-acp-actions'
    const probeBtn = document.createElement('button')
    probeBtn.type = 'button'
    probeBtn.className = 'ui-btn'
    probeBtn.dataset.aiAcpProbe = instance.id
    const probing = status.state === 'loading'
    probeBtn.disabled = !instance.enabled || instance.command.trim() === '' || probing || this.deps.probeAcpInstance === undefined
    probeBtn.textContent = t(probing ? 'ui.ai.acp.probing' : 'ui.ai.acp.probe')
    probeBtn.addEventListener('click', () => { void this.probe(instance.id) })
    if (!instance.enabled) probeBtn.title = t('ui.ai.acp.needEnabled')
    else if (this.deps.probeAcpInstance === undefined) probeBtn.title = t('ui.ai.agents.unsupported')
    const removeBtn = document.createElement('button')
    removeBtn.type = 'button'
    removeBtn.className = 'ui-btn'
    removeBtn.dataset.aiAcpRemove = instance.id
    removeBtn.textContent = t('ui.ai.acp.remove')
    removeBtn.addEventListener('click', () => { this.removeInstance(instance.id) })
    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.className = 'ui-btn'
    editBtn.dataset.aiAcpEdit = instance.id
    editBtn.textContent = t('ui.ai.acp.draft.edit')
    editBtn.addEventListener('click', () => this.openDraft(instance, instance.id))
    actions.append(editBtn, probeBtn, removeBtn)
    body.append(head, actions)

    const statusBox = document.createElement('div')
    statusBox.className = 'ai-acp-status'
    statusBox.dataset.aiAcpStatus = instance.id
    statusBox.tabIndex = -1
    statusBox.setAttribute('role', 'status')
    statusBox.setAttribute('aria-live', 'polite')
    if (!instance.enabled) {
      const note = document.createElement('p')
      note.className = 'settings-hint'
      note.textContent = t('ui.ai.acp.disabledHint')
      statusBox.append(note)
    } else if (probing) {
      const note = document.createElement('p')
      note.className = 'settings-hint'
      note.textContent = t('ui.ai.acp.probing')
      statusBox.append(note)
    } else {
      const result = this.probeResult(instance)
      if (!result) {
        const note = document.createElement('p')
        note.className = 'settings-hint'
        note.textContent = t('ui.ai.acp.status.enabledNeedsProbe')
        statusBox.append(note)
      } else {
        if (!result.ok) {
          const err = document.createElement('p')
          err.className = 'settings-hint sync-hint--warn'
          err.textContent = t(acpProbeProblem(result))
          statusBox.append(err)
        }
        if (result.ok || result.phase === 'done' || result.capabilities.protocolVersion > 0 || result.capabilities.agent !== null) {
          const dl = document.createElement('div')
          dl.className = 'ai-acp-caps'
          dl.setAttribute('aria-label', t('ui.ai.acp.status.capabilities'))
          for (const line of this.capabilityLines(result, instance)) dl.append(line)
          statusBox.append(dl)
        }
        const authMethods = result.capabilities.authMethods.filter((method) => isAcpAgentAuthMethod(method))
        if (authMethods.length > 0) {
          const auth = document.createElement('div')
          auth.className = 'ai-acp-auth'
          auth.setAttribute('aria-label', t('ui.ai.acp.cap.auth'))
          for (const method of authMethods) {
            const button = document.createElement('button')
            button.type = 'button'
            button.className = 'ui-btn'
            button.dataset.aiAcpAuth = `${instance.id}:${method.id}`
            button.textContent = method.name
            button.disabled = this.deps.authenticateAcpInstance === undefined
            button.addEventListener('click', () => { void this.authenticate(instance.id, method.id) })
            if (!this.deps.authenticateAcpInstance) button.title = t('ui.ai.agents.unsupported')
            auth.append(button)
          }
          statusBox.append(auth)
        }
      }
    }
    body.append(statusBox)
    details.append(body)
    card.append(details)
    return card
  }

  private render(expandId?: string): void {
    const host = this.host
    if (!host) return
    const openIds = new Set(Array.from(host.querySelectorAll<HTMLElement>('[data-ai-acp-instance]'))
      .filter((card) => card.querySelector('details')?.open)
      .map((card) => card.dataset.aiAcpInstance ?? ''))
    const active = document.activeElement instanceof HTMLElement && host.contains(document.activeElement)
      ? document.activeElement
      : null
    const focus = active && Object.entries(active.dataset).find(([key]) => key.startsWith('aiAcp'))
    const selection = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
      ? { start: active.selectionStart, end: active.selectionEnd }
      : undefined
    const wrap = document.createElement('div')
    wrap.className = 'ai-acp'
    wrap.dataset.aiAcp = ''

    const head = document.createElement('div')
    head.className = 'ai-acp-title-row'
    const title = document.createElement('h3')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.ai.acp.title')
    head.append(title)
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.ai.acp.hint')
    const picker = document.createElement('section')
    picker.className = 'ai-acp-picker'
    const search = document.createElement('input')
    search.className = 'ui-field ai-acp-search'
    search.type = 'search'
    search.placeholder = t('ui.ai.acp.search')
    search.setAttribute('aria-label', t('ui.ai.acp.search'))
    search.value = this.query
    search.dataset.aiAcpSearch = ''
    search.addEventListener('compositionstart', () => { this.searchComposing = true })
    search.addEventListener('compositionend', () => {
      this.searchComposing = false
      this.query = search.value
      this.filterCandidates()
    })
    search.addEventListener('input', (event) => {
      this.query = search.value
      if (!this.searchComposing && !(event as InputEvent).isComposing) this.filterCandidates()
    })
    const sourceTabs = document.createElement('div')
    sourceTabs.className = 'ai-acp-sources'
    const sourceLabels = { manual: 'ui.ai.acp.source.manual', common: 'ui.ai.acp.source.common', catalog: 'ui.ai.acp.source.catalog' } as const
    for (const source of ['common', 'catalog', 'manual'] as const) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'ui-btn'
      button.dataset.aiAcpSource = source
      if (source !== 'manual') button.setAttribute('aria-pressed', String(this.source === source))
      button.textContent = t(sourceLabels[source])
      button.addEventListener('click', () => {
        if (source === 'manual') return this.openDraft()
        if (this.source === source) return
        this.source = source
        this.query = ''
        this.selectedCandidate = ''
        this.render()
      })
      sourceTabs.append(button)
    }
    const count = document.createElement('span')
    count.dataset.aiAcpCount = ''
    count.className = 'ai-acp-candidate-count'
    count.setAttribute('role', 'status')
    sourceTabs.append(count)
    picker.append(search, sourceTabs)

    const catalogLoad = document.createElement('button')
    catalogLoad.type = 'button'
    catalogLoad.className = 'ui-btn'
    catalogLoad.dataset.aiAcpCatalogLoad = ''
    catalogLoad.textContent = t(this.catalog === 'loading' ? 'ui.ai.acp.catalog.loading' : 'ui.ai.acp.catalog.load')
    catalogLoad.hidden = this.source !== 'catalog' || Array.isArray(this.catalog)
    catalogLoad.disabled = this.catalog === 'loading' || !this.deps.loadAcpCatalog
    catalogLoad.addEventListener('click', () => { void this.loadCatalog() })
    picker.append(catalogLoad)

    const rows = document.createElement('div')
    rows.className = 'ai-acp-candidates'
    rows.dataset.aiAcpCandidates = this.source
    const previousRows = host.querySelector<HTMLElement>('[data-ai-acp-candidates]')
    const previousScroll = previousRows?.scrollTop ?? 0
    const candidates = this.source === 'common'
      ? ACP_NATIVE_PRESETS.map((p) => ({
        id: p.key, name: p.name, command: p.command, args: p.args, tools: p.tools,
        label: p.bridgeSource ? t('ui.ai.acp.bridge', { name: p.name }) : p.name,
        source: p.bridgeSource ?? '', license: '', version: '', experimental: p.experimental,
      }))
      : Array.isArray(this.catalog)
        ? this.catalog.map((p) => ({ id: `catalog-${p.id}`, name: p.name, label: p.name, command: p.command, args: p.args, source: p.source, license: p.license, tools: undefined, version: p.version, experimental: false }))
        : []
    if (this.source === 'catalog' && this.catalog === 'failed') {
      rows.textContent = t('ui.ai.acp.catalog.failed')
    } else for (const candidate of candidates) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'ai-acp-candidate'
      row.dataset.aiAcpCandidate = candidate.id
      row.dataset.searchText = `${candidate.label}\n${candidate.command}\n${candidate.args.join('\n')}`.toLowerCase()
      row.dataset.selected = String(candidate.id === this.selectedCandidate)
      const experimental = candidate.experimental
      const candidateName = document.createElement('span')
      candidateName.className = 'ai-acp-candidate-name'
      candidateName.textContent = `${candidate.label}${experimental ? ` · ${t('ui.ai.acp.experimental')}` : ''}`
      const candidateCommand = document.createElement('span')
      candidateCommand.className = 'ai-acp-candidate-command ui-ellipsis'
      candidateCommand.textContent = candidate.command
      candidateCommand.title = candidate.command
      row.append(candidateName, candidateCommand)
      row.setAttribute('aria-pressed', row.dataset.selected)
      row.addEventListener('click', () => {
        this.selectedCandidate = this.selectedCandidate === candidate.id ? '' : candidate.id
        this.render()
        this.host?.querySelector('[data-ai-acp-preview]')?.scrollIntoView({ block: 'nearest' })
      })
      rows.append(row)
    }
    if (this.source === 'common' || Array.isArray(this.catalog)) {
      const empty = document.createElement('p')
      empty.className = 'settings-hint'
      empty.dataset.aiAcpEmpty = ''
      empty.textContent = t('ui.ai.acp.catalog.empty')
      rows.append(empty)
    }
    picker.append(rows)
    const chosen = candidates.find(item => item.id === this.selectedCandidate)
    if (chosen && !this.draft) {
      const preview = document.createElement('div')
      preview.className = 'ai-acp-preview'
      preview.dataset.aiAcpPreview = ''
      const title = document.createElement('strong')
      const experimental = chosen.experimental
      title.textContent = [
        t('ui.ai.acp.preview.title'), chosen.label + (chosen.version ? ' ' + chosen.version : ''),
        experimental && t('ui.ai.acp.experimental'),
      ].filter(Boolean).join(' · ')
      const command = document.createElement('code')
      command.textContent = chosen.command
      const args = document.createElement('pre')
      args.textContent = chosen.args.join('\n')
      const source = document.createElement('p')
      source.textContent = `${t('ui.ai.acp.preview.source')}: ${chosen.source || t('ui.ai.acp.source.common')}${chosen.license ? ` · ${t('ui.ai.acp.preview.license')}: ${chosen.license}` : ''}`
      const review = document.createElement('p')
      review.className = 'settings-hint'
      review.textContent = t('ui.ai.acp.preview.review')
      const toolsSummary = document.createElement('p')
      toolsSummary.textContent = chosen.tools === 'none' ? t('ui.ai.acp.tools.disabled') : t('ui.ai.acp.tools.enabled')
      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'ui-btn ui-btn-primary'
      add.dataset.aiAcpAdd = ''
      add.textContent = t('ui.ai.acp.add')
      add.addEventListener('click', () => this.openDraft(chosen))
      preview.append(title, command, args, source, toolsSummary, review, add)
      picker.append(preview)
    }

    if (this.draft) {
      const editing = this.draft.id !== undefined
      const editor = document.createElement('section')
      editor.className = 'ai-acp-draft'
      editor.dataset.aiAcpDraft = ''
      const heading = document.createElement('h4')
      heading.textContent = t(editing ? 'ui.ai.acp.draft.edit' : 'ui.ai.acp.draft.title')
      const security = document.createElement('p')
      security.className = 'settings-hint ai-acp-security'
      security.textContent = t('ui.ai.acp.security')
      editor.append(heading, security)
      const field = (labelKey: MsgId, value: string, key: string, multiline = false): HTMLInputElement | HTMLTextAreaElement => {
        const label = document.createElement('label')
        label.className = 'settings-label'
        label.textContent = t(labelKey)
        const input = multiline ? document.createElement('textarea') : document.createElement('input')
        input.className = 'ui-field'
        input.value = value
        input.dataset[key] = ''
        label.append(input)
        editor.append(label)
        return input
      }
      const name = field('ui.ai.acp.draft.name', this.draft.name, 'aiAcpDraftName')
      const command = field('ui.ai.acp.draft.command', this.draft.command, 'aiAcpDraftCommand')
      const importNotice = document.createElement('p')
      importNotice.className = 'settings-hint'
      importNotice.dataset.aiAcpImport = ''
      importNotice.setAttribute('role', 'status')
      importNotice.textContent = t('ui.ai.acp.draft.pasteHint')
      if (!editing) editor.append(importNotice)
      const args = field('ui.ai.acp.draft.args', this.draft.args.join('\n'), 'aiAcpDraftArgs', true)
      const argsHint = document.createElement('p')
      argsHint.className = 'settings-hint'
      argsHint.textContent = t('ui.ai.acp.draft.argsHint')
      editor.append(argsHint)
      const toolsLabel = document.createElement('label')
      toolsLabel.className = 'ai-acp-enabled'
      const tools = document.createElement('input')
      tools.type = 'checkbox'
      tools.checked = this.draft.tools !== 'none'
      tools.dataset.aiAcpDraftTools = ''
      const toolsText = document.createElement('span')
      toolsText.textContent = t('ui.ai.acp.tools.enabled')
      toolsLabel.append(tools, toolsText)
      const toolsHint = document.createElement('p')
      toolsHint.className = 'settings-hint'
      toolsHint.textContent = t('ui.ai.acp.tools.hint')
      editor.append(toolsLabel, toolsHint)
      const actions = document.createElement('div')
      actions.className = 'ai-acp-actions'
      const save = document.createElement('button')
      save.type = 'button'
      save.className = 'ui-btn ui-btn-primary'
      save.dataset.aiAcpDraftSave = ''
      save.textContent = t('ui.ai.acp.draft.save')
      const issue = document.createElement('p')
      issue.className = 'settings-hint sync-hint--warn'
      issue.dataset.aiAcpDraftError = ''
      issue.setAttribute('role', 'status')
      issue.setAttribute('aria-live', 'polite')
      const enableHint = document.createElement('p')
      enableHint.className = 'settings-hint ai-acp-draft-hint'
      enableHint.textContent = t('ui.ai.acp.enableHint')
      editor.append(issue)
      if (!editing) editor.append(enableHint)
      const update = (): void => {
        importNotice.textContent = t('ui.ai.acp.draft.pasteHint')
        const argsValue = args.value.split('\n').map((x) => x.trim()).filter(Boolean)
        this.draft = { ...this.draft!, name: name.value, command: command.value, args: argsValue, tools: tools.checked ? undefined : 'none' }
        const currentIssue = this.draftError(this.draft)
        save.disabled = currentIssue !== undefined
        issue.textContent = currentIssue ? t(currentIssue.key, currentIssue.values) : ''
      }
      update()
      name.addEventListener('input', update)
      command.addEventListener('input', update)
      command.addEventListener('paste', (event) => {
        if (!(event instanceof ClipboardEvent)) return
        const text = event.clipboardData?.getData('text/plain') ?? ''
        if (!/^\s*[{[]/.test(text)) return
        event.preventDefault()
        if (editing) {
          issue.textContent = t('ui.ai.acp.draft.pasteNew')
          return
        }
        const parsed = parseAcpLaunchJson(text)
        if (!parsed.ok) {
          const messages = {
            invalid: 'ui.ai.acp.draft.pasteInvalid',
            sensitive: 'ui.ai.acp.draft.pasteSensitive',
            multiple: 'ui.ai.acp.draft.pasteMultiple',
          } as const
          importNotice.textContent = t(messages[parsed.reason])
          return
        }
        name.value = parsed.name
        command.value = parsed.command
        args.value = parsed.args.join('\n')
        tools.checked = false
        update()
        importNotice.textContent = t('ui.ai.acp.draft.pasteReview')
      })
      args.addEventListener('input', update)
      tools.addEventListener('change', update)
      save.addEventListener('click', () => { update(); this.saveDraft() })
      const cancel = document.createElement('button')
      cancel.type = 'button'
      cancel.className = 'ui-btn'
      cancel.dataset.aiAcpDraftCancel = ''
      cancel.textContent = t('ui.ai.acp.draft.cancel')
      cancel.addEventListener('click', () => { this.draft = null; this.render() })
      actions.append(save, cancel)
      editor.append(actions)
      picker.replaceChildren(editor)
    }

    const instances = this.instances()
    const selectRow = document.createElement('div')
    selectRow.className = 'ai-acp-select-row'
    const selectLabel = document.createElement('label')
    selectLabel.className = 'settings-label'
    selectLabel.textContent = t('ui.ai.acp.selectLabel')
    const selectId = 'ai-acp-selected-instance'
    selectLabel.htmlFor = selectId
    const selected = this.deps.ai().acpSelectedId
    const selectOptions = instances.filter((instance) => instance.enabled).map((instance) => ({
      value: instance.id,
      label: instance.name,
    }))
    if (selected !== undefined && selected !== '' && !selectOptions.some((option) => option.value === selected)) {
      // 选中的实例被禁用/移除时保留选择并亮出来，避免静默回落其他提供方；改成「不选择」才清。
      selectOptions.push({ value: selected, label: t('ui.ai.acp.selectUnavailable') })
    }
    const select = pickOne({
      options: selectOptions,
      value: selected ?? '',
      placeholder: { value: '', label: t('ui.ai.acp.selectNone') },
      className: 'ui-field',
      ariaLabel: t('ui.ai.acp.selectLabel'),
      onChange: (value) => {
        this.save(this.instances(), value)
      },
    })
    select.id = selectId
    select.dataset.aiAcpSelected = ''
    const selectHint = document.createElement('p')
    selectHint.className = 'settings-hint'
    selectHint.textContent = t('ui.ai.acp.selectHint')
    selectRow.append(selectLabel, select, selectHint)

    const list = document.createElement('div')
    list.className = 'ai-acp-list'
    if (instances.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'settings-hint'
      empty.textContent = t('ui.ai.acp.empty')
      list.append(empty)
    } else {
      for (const instance of instances) list.append(this.buildCard(instance))
    }

    wrap.append(head, hint, picker)
    if (instances.length || selected) wrap.append(selectRow)
    wrap.append(list)
    host.replaceChildren(wrap)
    this.filterCandidates()
    if (previousRows?.dataset.aiAcpCandidates === this.source) rows.scrollTop = previousScroll
    for (const card of host.querySelectorAll<HTMLElement>('[data-ai-acp-instance]')) {
      const id = card.dataset.aiAcpInstance
      const details = card.querySelector<HTMLDetailsElement>('.ai-acp-details')
      if (details) details.open = id !== undefined && (openIds.has(id) || expandId === id)
    }
    if (expandId) {
      this.focusSavedInstance(expandId)
      return
    }
    if (focus) {
      const target = Array.from(host.querySelectorAll<HTMLElement>('input, textarea, button, select, summary'))
        .find(item => item.dataset[focus[0]] === focus[1])
      target?.focus()
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        if (selection?.start !== null && selection?.start !== undefined && selection.end !== null) {
          target.setSelectionRange(selection.start, selection.end)
        }
      }
    }
  }
}
