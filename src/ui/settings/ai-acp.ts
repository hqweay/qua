/**
 * 设置 · AI · 通用 ACP Agent：手动登记命名实例、明确启用、按真实 initialize 探测能力。
 *
 * 这里不发 prompt、不自动放行权限；探测走主进程只发 initialize + 空 session/new。
 * 选中的已启用实例作为助手默认发送目标；会话内切换 UI 另行接入。
 */
import {
  ACP_NATIVE_PRESETS,
  normalizeAcpInstance,
  type AcpRegistryInstance,
} from '../../core/ai/acp-registry.ts'
import type { AcpProbeResult } from '../../core/ai/acp-probe.ts'
import { syncAcpConfigs, type AiPrefs } from '../../core/ai/config.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { renderAgentMark } from '../agent-icons.ts'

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

export class AiAcpView {
  private readonly deps: AiAcpViewDeps
  private readonly results = new Map<string, AcpProbeResult>()
  private readonly pending = new Set<string>()
  private host: HTMLElement | null = null
  private presetKey = ACP_NATIVE_PRESETS[0]?.key ?? ''

  constructor(deps: AiAcpViewDeps) {
    this.deps = deps
  }

  mount(host: HTMLElement): void {
    this.host = host
    this.render()
  }

  dispose(): void {
    this.host = null
  }

  private instances(): AcpRegistryInstance[] {
    return this.deps.ai().acpInstances ?? []
  }

  private save(instances: AcpRegistryInstance[], selectedId?: string): void {
    const ai = this.deps.ai()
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

  private replaceInstance(id: string, patch: Partial<AcpRegistryInstance>, rerender: boolean): void {
    const next = this.instances().map((item) => {
      if (item.id !== id) return item
      return normalizeAcpInstance({ ...item, ...patch }) ?? item
    })
    this.save(next)
    if (rerender) this.render()
  }

  private addInstance(): void {
    const preset = ACP_NATIVE_PRESETS.find((item) => item.key === this.presetKey)
    const existing = this.instances()
    const baseName = preset?.name ?? 'ACP'
    let name = baseName
    for (let n = 2; existing.some((item) => item.name === name); n += 1) name = `${baseName} ${n}`
    const instance = normalizeAcpInstance({
      id: newId(),
      name,
      command: preset?.command ?? '',
      args: preset ? [...preset.args] : [],
      enabled: false,
    })
    if (!instance) return
    this.save([...existing, instance])
    this.render()
    const input = this.host?.querySelector<HTMLInputElement>(`[data-ai-acp-name="${instance.id}"]`)
    input?.focus()
  }

  private removeInstance(id: string): void {
    this.results.delete(id)
    this.pending.delete(id)
    this.save(this.instances().filter((item) => item.id !== id))
    this.render()
  }

  private async probe(id: string): Promise<void> {
    const instance = this.instances().find((item) => item.id === id)
    if (!instance || !instance.enabled || this.pending.has(id)) return
    const run = this.deps.probeAcpInstance
    if (!run) {
      this.results.set(id, { ...FAIL, error: 'unsupported' })
      this.render()
      return
    }
    this.pending.add(id)
    this.render()
    let result: AcpProbeResult
    try {
      result = await run(instance)
    } catch {
      result = FAIL
    }
    this.pending.delete(id)
    this.results.set(id, result)
    this.render()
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

  private capabilityLines(result: AcpProbeResult): HTMLElement[] {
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
        http: caps.tools.mcpHttp ? ' · MCP HTTP' : '',
        sse: caps.tools.mcpSse ? ' · MCP SSE' : '',
      }),
    ))
    const promptParts = [
      caps.prompt.image ? 'image' : '',
      caps.prompt.audio ? 'audio' : '',
      caps.prompt.embeddedContext ? 'embeddedContext' : '',
    ].filter((v) => v !== '')
    lines.push(this.capLine(
      t('ui.ai.acp.cap.prompt'),
      promptParts.length > 0
        ? t('ui.ai.acp.cap.promptDetail', {
            image: promptParts.includes('image') ? ' image' : '',
            audio: promptParts.includes('audio') ? ' audio' : '',
            embedded: promptParts.includes('embeddedContext') ? ' embeddedContext' : '',
          }).trim()
        : t('ui.ai.acp.cap.promptNone'),
    ))
    const modeNames = caps.modes.available.slice(0, 8).map((mode) => mode.name)
    const extraModes = caps.modes.available.length - modeNames.length
    lines.push(this.capLine(
      t('ui.ai.acp.cap.modes'),
      caps.modes.available.length > 0
        ? [`${caps.modes.currentId || modeNames[0]}`, ...modeNames, ...(extraModes > 0 ? [`+${extraModes}`] : [])]
            .filter((v, i, arr) => v !== '' && arr.indexOf(v) === i)
            .join(' · ')
        : t('ui.ai.acp.cap.modesNone'),
    ))
    const modelNames = caps.models?.available.slice(0, 8).map((model) => model.name) ?? []
    const extraModels = (caps.models?.available.length ?? 0) - modelNames.length
    lines.push(this.capLine(
      t('ui.ai.acp.cap.models'),
      caps.models && caps.models.available.length > 0
        ? [caps.models.currentId || modelNames[0], ...modelNames, ...(extraModels > 0 ? [`+${extraModels}`] : [])]
            .filter((v, i, arr) => v !== '' && arr.indexOf(v) === i)
            .join(' · ')
        : t('ui.ai.acp.cap.modelsNone'),
    ))
    if (caps.authMethods.length > 0) {
      lines.push(this.capLine(
        t('ui.ai.acp.cap.auth'),
        caps.authMethods.slice(0, 8).map((method) => method.name).join(' · '),
      ))
    }
    return lines
  }

  private cardStatus(instance: AcpRegistryInstance): { state: string; label: string } {
    if (!instance.enabled) {
      return instance.command.trim() === ''
        ? { state: 'missing', label: t('ui.ai.acp.status.unconfigured') }
        : { state: 'warning', label: t('ui.ai.acp.status.configuredDisabled') }
    }
    if (this.pending.has(instance.id)) return { state: 'loading', label: t('ui.ai.acp.probing') }
    const result = this.results.get(instance.id)
    if (!result) return { state: 'warning', label: t('ui.ai.acp.status.configuredPending') }
    if (result.ok) return { state: 'ready', label: t('ui.ai.acp.status.available') }
    return { state: 'error', label: t('ui.ai.acp.status.unavailable') }
  }

  private buildCard(instance: AcpRegistryInstance): HTMLElement {
    const card = document.createElement('article')
    card.className = 'ai-agent-card ai-acp-card'
    card.dataset.aiAcpInstance = instance.id
    card.dataset.enabled = instance.enabled ? '1' : '0'

    const top = document.createElement('div')
    top.className = 'ai-acp-head'
    const icon = document.createElement('span')
    icon.className = 'ai-agent-icon ai-acp-icon'
    icon.dataset.aiAcpIcon = instance.id
    renderAcpIcon(icon, instance)
    const nameInput = document.createElement('input')
    nameInput.className = 'ui-field ai-acp-name'
    nameInput.type = 'text'
    nameInput.maxLength = 80
    nameInput.value = instance.name
    nameInput.dataset.aiAcpName = instance.id
    nameInput.setAttribute('aria-label', t('ui.ai.acp.name'))
    nameInput.addEventListener('change', () => {
      const name = nameInput.value.trim()
      if (name === '') {
        nameInput.value = instance.name
        return
      }
      this.replaceInstance(instance.id, { name }, false)
    })

    const enabledLabel = document.createElement('label')
    enabledLabel.className = 'ai-acp-enabled'
    const enabled = document.createElement('input')
    enabled.type = 'checkbox'
    enabled.checked = instance.enabled
    enabled.dataset.aiAcpEnabled = instance.id
    enabled.addEventListener('change', () => {
      const next = enabled.checked
      this.replaceInstance(instance.id, { enabled: next }, false)
      this.render()
    })
    const enabledText = document.createElement('span')
    enabledText.textContent = t('ui.ai.acp.enabled')
    enabledLabel.append(enabled, enabledText)
    const availability = this.cardStatus(instance)
    const badge = document.createElement('span')
    badge.className = 'ai-agent-badge ai-acp-badge'
    badge.dataset.aiAcpBadge = instance.id
    badge.dataset.state = availability.state
    badge.textContent = availability.label
    top.append(icon, nameInput, enabledLabel, badge)
    card.append(top)

    const commandField = document.createElement('input')
    commandField.className = 'ui-field'
    commandField.type = 'text'
    commandField.maxLength = 1024
    commandField.value = instance.command
    commandField.placeholder = t('ui.ai.acp.commandPlaceholder')
    commandField.dataset.aiAcpCommand = instance.id
    commandField.setAttribute('aria-label', `${instance.name} · ${t('ui.ai.acp.command')}`)
    commandField.addEventListener('change', () => {
      this.replaceInstance(instance.id, { command: commandField.value }, false)
    })

    const argsLabel = document.createElement('label')
    argsLabel.className = 'settings-label'
    argsLabel.textContent = t('ui.ai.acp.args')
    const argsField = document.createElement('textarea')
    argsField.className = 'ui-field ai-acp-args'
    argsField.rows = 2
    argsField.value = instance.args.join('\n')
    argsField.dataset.aiAcpArgs = instance.id
    argsField.setAttribute('aria-label', `${instance.name} · ${t('ui.ai.acp.args')}`)
    argsField.addEventListener('change', () => {
      const args = argsField.value.split('\n').map((line) => line.trim()).filter((line) => line !== '')
      this.replaceInstance(instance.id, { args }, false)
    })

    const actions = document.createElement('div')
    actions.className = 'ai-acp-actions'
    const probeBtn = document.createElement('button')
    probeBtn.type = 'button'
    probeBtn.className = 'ui-btn'
    probeBtn.dataset.aiAcpProbe = instance.id
    const probing = this.pending.has(instance.id)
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
    actions.append(probeBtn, removeBtn)

    card.append(commandField, argsLabel, argsField, actions)

    const status = document.createElement('div')
    status.className = 'ai-acp-status'
    status.dataset.aiAcpStatus = instance.id
    status.setAttribute('role', 'status')
    status.setAttribute('aria-live', 'polite')
    if (!instance.enabled) {
      const note = document.createElement('p')
      note.className = 'settings-hint'
      note.textContent = instance.command.trim() === ''
        ? t('ui.ai.acp.status.unconfigured')
        : t('ui.ai.acp.disabledHint')
      status.append(note)
    } else if (probing) {
      const note = document.createElement('p')
      note.className = 'settings-hint'
      note.textContent = t('ui.ai.acp.probing')
      status.append(note)
    } else {
      const result = this.results.get(instance.id)
      if (!result) {
        const note = document.createElement('p')
        note.className = 'settings-hint'
        note.textContent = t('ui.ai.acp.cap.empty')
        status.append(note)
      } else {
        if (!result.ok) {
          const err = document.createElement('p')
          err.className = 'settings-hint sync-hint--warn'
          const key: MsgId = result.phase === 'session' ? 'ui.ai.acp.cap.errorSession' : 'ui.ai.acp.cap.errorInit'
          err.textContent = t(key, { error: result.error })
          status.append(err)
        }
        if (result.ok || result.phase === 'done' || result.capabilities.protocolVersion > 0 || result.capabilities.agent !== null) {
          const dl = document.createElement('div')
          dl.className = 'ai-acp-caps'
          for (const line of this.capabilityLines(result)) dl.append(line)
          status.append(dl)
        }
      }
    }
    card.append(status)
    return card
  }

  private render(): void {
    const host = this.host
    if (!host) return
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
    const security = document.createElement('p')
    security.className = 'settings-hint ai-acp-security'
    security.textContent = t('ui.ai.acp.security')

    const addRow = document.createElement('div')
    addRow.className = 'ai-acp-add-row'
    const presetLabel = document.createElement('label')
    presetLabel.className = 'settings-label'
    presetLabel.textContent = t('ui.ai.acp.preset')
    const presetSelect = pickOne({
      options: [
        ...ACP_NATIVE_PRESETS.map((preset) => ({ value: preset.key, label: t(preset.desc) })),
        { value: '', label: t('ui.ai.acp.addCustom') },
      ],
      value: ACP_NATIVE_PRESETS.some((preset) => preset.key === this.presetKey)
        ? this.presetKey
        : (ACP_NATIVE_PRESETS[0]?.key ?? ''),
      className: 'ui-field ai-acp-preset',
      ariaLabel: t('ui.ai.acp.preset'),
      onChange: (value) => { this.presetKey = value },
    })
    presetSelect.dataset.aiAcpPreset = ''
    const addBtn = document.createElement('button')
    addBtn.type = 'button'
    addBtn.className = 'ui-btn'
    addBtn.dataset.aiAcpAdd = ''
    addBtn.textContent = t('ui.ai.acp.add')
    addBtn.addEventListener('click', () => { this.addInstance() })
    addRow.append(presetLabel, presetSelect, addBtn)

    const instances = this.instances()
    const selectRow = document.createElement('div')
    selectRow.className = 'ai-acp-select-row'
    const selectLabel = document.createElement('label')
    selectLabel.className = 'settings-label'
    selectLabel.textContent = t('ui.ai.acp.selectLabel')
    const selectId = 'ai-acp-selected-instance'
    selectLabel.htmlFor = selectId
    const instanceList = this.instances()
    const selected = this.deps.ai().acpSelectedId
    const selectOptions = instanceList.filter((instance) => instance.enabled).map((instance) => ({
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
      const seen = new Set<string>()
      for (const instance of instances) {
        if (seen.has(instance.id)) continue
        seen.add(instance.id)
        list.append(this.buildCard(instance))
      }
    }

    wrap.append(head, hint, security, addRow, selectRow, list)
    host.replaceChildren(wrap)
  }
}
