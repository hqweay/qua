/**
 * 助手会话的 Agent 选择层（纯判据，零 IO）。
 *
 * 三个维度分开：
 * - 提供方实例：内置 CLI Agent（`cli:<id>`）或已启用的自定义 ACP 实例（`acp:<instanceId>`）；
 *   ACP 与内置 Agent 最终都统一成既有 `AiConfig` 路由（由 syncAcpConfigs 派生）；
 * - 原生模式：只来自 ACP 真实探测声明过的 `modes.available`，没声明就没有可选项；
 * - 模型：沿用既有 `configId:model` 稳定值（ACP 派生配置为 `<acpConfigId>:default`）。
 *
 * 会话已显式选中的 Agent 失效（未安装/移除/禁用）时必须报明确原因，绝不回落到别的提供方。
 * 切回同一提供方时由调用方按 `assistantAgentRouteKey` 的实例身份重新找原生绑定；本模块不存原生 id。
 */
import { CLI_AGENTS, agentDefinition } from './agent-defs.ts'
import { acpNativeProviderInstance } from './acp-route.ts'
import {
  acpInstanceFingerprint,
  isAcpInstanceId,
  sanitizeAcpCapabilities,
  type AcpCapabilities,
  type AcpModeInfo,
  type AcpRegistryInstance,
} from './acp-registry.ts'
import {
  assistantConfigModels,
  assistantConfigModelNames,
  assistantConfigs,
  assistantDefaultTarget,
  assistantModelChoices,
  assistantModelValue,
  parseAssistantModelValue,
  type AssistantModelChoice,
} from './assistant.ts'
import {
  acpCapabilityRecord,
  isAgentBackedConfig,
  isAiConfigEnabled,
  isCliAgentId,
  syncAcpConfigs,
  type AiConfig,
  type AiPrefs,
  type CliAgentId,
} from './config.ts'
import type { MsgId } from '../infra/msg.ts'

export const ASSISTANT_AGENT_CLI_PREFIX = 'cli:'
export const ASSISTANT_AGENT_ACP_PREFIX = 'acp:'

export function assistantCliAgentKey(id: CliAgentId): string {
  return `${ASSISTANT_AGENT_CLI_PREFIX}${id}`
}

export function assistantAcpAgentKey(id: string): string {
  return `${ASSISTANT_AGENT_ACP_PREFIX}${id}`
}

export type AssistantAgentKeyInfo =
  | { kind: 'builtin'; id: CliAgentId }
  | { kind: 'acp'; id: string }

export function parseAssistantAgentKey(key: string): AssistantAgentKeyInfo | null {
  if (typeof key !== 'string') return null
  if (key.startsWith(ASSISTANT_AGENT_CLI_PREFIX)) {
    const id = key.slice(ASSISTANT_AGENT_CLI_PREFIX.length)
    return isCliAgentId(id) ? { kind: 'builtin', id } : null
  }
  if (key.startsWith(ASSISTANT_AGENT_ACP_PREFIX)) {
    const id = key.slice(ASSISTANT_AGENT_ACP_PREFIX.length)
    return isAcpInstanceId(id) ? { kind: 'acp', id } : null
  }
  return null
}

export interface AssistantAgentOption {
  key: string
  kind: 'builtin' | 'acp'
  providerId: string
  name: string
  configId: string
  agent?: CliAgentId
  acpInstanceId?: string
  acpProviderInstance?: string
  modes: readonly AcpModeInfo[]
  modesCanSelect: boolean
  currentMode: string
  models: readonly { id: string; name: string }[]
  currentModel: string
  reasoningLevels?: readonly string[]
  capabilityAvailable: boolean
  noteTools?: boolean
}

export function assistantAcpCapabilities(ai: AiPrefs, instance: AcpRegistryInstance): AcpCapabilities | undefined {
  return acpCapabilityRecord(ai, instance)?.capabilities
}

export function assistantAcpDeclaredModes(caps: AcpCapabilities | undefined): readonly AcpModeInfo[] {
  if (!caps || !caps.modes.canSelect) return []
  return caps.modes.available
}

function builtinOption(config: AiConfig, agent: CliAgentId): AssistantAgentOption {
  const models = assistantConfigModels(config).map(model => ({ id: model, name: model }))
  return {
    key: assistantCliAgentKey(agent),
    kind: 'builtin',
    providerId: agent,
    name: agentDefinition(agent).name,
    configId: config.id,
    agent,
    modes: [],
    modesCanSelect: false,
    currentMode: '',
    models,
    currentModel: config.defaultModel || models[0]?.id || '',
    capabilityAvailable: false,
  }
}

/** Qua exposes note tools over MCP HTTP. A first unprobed turn can still negotiate them during initialize. */
export function acpNoteToolsAllowed(instance: AcpRegistryInstance, caps: AcpCapabilities | undefined): boolean {
  return instance.tools !== 'none' && (caps?.tools.mcpHttp ?? true)
}

function acpOption(ai: AiPrefs, instance: AcpRegistryInstance, config: AiConfig): AssistantAgentOption {
  const caps = assistantAcpCapabilities(ai, instance)
  const modes = assistantAcpDeclaredModes(caps)
  const currentMode = modes.some(mode => mode.id === caps?.modes.currentId) ? caps!.modes.currentId : ''
  const names = assistantConfigModelNames(ai, config)
  const models = assistantConfigModels(config).map(id => ({ id, name: names?.get(id) || id }))
  const currentModel = models.some(model => model.id === config.defaultModel)
    ? config.defaultModel
    : (models[0]?.id ?? '')
  return {
    key: assistantAcpAgentKey(instance.id),
    kind: 'acp',
    providerId: instance.id,
    name: instance.name || config.name,
    configId: config.id,
    acpInstanceId: instance.id,
    acpProviderInstance: acpNativeProviderInstance(instance) ?? undefined,
    modes,
    modesCanSelect: modes.length > 0,
    currentMode,
    models,
    currentModel,
    ...(caps?.reasoningLevels ? { reasoningLevels: caps.reasoningLevels } : {}),
    capabilityAvailable: caps !== undefined,
    noteTools: acpNoteToolsAllowed(instance, caps),
  }
}

/** 当前可选择/可展示的 Agent：可用的内置 CLI Agent 与已启用 ACP 实例。 */
export function assistantAgentOptions(ai: AiPrefs): AssistantAgentOption[] {
  const synced = syncAcpConfigs(ai)
  const out: AssistantAgentOption[] = []
  for (const def of CLI_AGENTS) {
    const config = synced.configs.find(c => c.agent === def.id)
    if (!config || !isAiConfigEnabled(config)) continue
    out.push(builtinOption(config, def.id))
  }
  for (const instance of synced.acpInstances ?? []) {
    if (!instance.enabled) continue
    const config = synced.configs.find(c => c.acpInstanceId === instance.id)
    if (!config || !isAiConfigEnabled(config)) continue
    out.push(acpOption(synced, instance, config))
  }
  return out
}

export function assistantAgentOption(ai: AiPrefs, key: string): AssistantAgentOption | undefined {
  return assistantAgentOptions(ai).find(option => option.key === key)
}

/** 选择值里显式/可读的 Agent 显示名（含已禁用/移除实例，用于明确提示） */
export function assistantAgentDisplayName(ai: AiPrefs, key: string): string {
  const info = parseAssistantAgentKey(key)
  if (!info) return key
  if (info.kind === 'builtin') return agentDefinition(info.id).name
  const instance = (ai.acpInstances ?? []).find(item => item.id === info.id)
  return instance?.name || info.id
}

export interface AssistantAgentIntent {
  providerKey: string
  providerKind: 'http' | 'builtin' | 'acp'
  providerId: string
  mode?: string
  model?: string
}

export type AssistantAgentInvalidField = 'agent' | 'mode' | 'model' | 'config'

export type AssistantAgentInvalidReason =
  | 'unknown-agent'
  | 'agent-missing'
  | 'agent-disabled'
  | 'mode-unavailable'
  | 'model-unavailable'
  | 'no-model'
  | 'no-config'

export interface AssistantAgentConfigRoute {
  kind: 'config'
  providerKey: string
  providerName: string
  providerKind: 'http' | 'builtin' | 'acp'
  config: AiConfig
  model: string
  agent?: CliAgentId
  acpInstanceId?: string
  mode?: string
  option?: AssistantAgentOption
  intent: AssistantAgentIntent
}

export interface AssistantAgentInvalidRoute {
  kind: 'invalid'
  field: AssistantAgentInvalidField
  reason: AssistantAgentInvalidReason
  providerKey: string
  providerName: string
}

export type AssistantAgentRoute = AssistantAgentConfigRoute | AssistantAgentInvalidRoute

export interface AssistantAgentPick {
  /** 会话选择：`cli:<id>` / `acp:<instanceId>`；空＝沿用既有模型配置或全局 ACP 选择 */
  agent?: string
  /** 原生模式意图；空＝不指定（跟随 Agent 当前模式） */
  mode?: string
  /** 既有 `selectedModel` 稳定值 */
  model?: string
}

function invalidRoute(
  field: AssistantAgentInvalidField,
  reason: AssistantAgentInvalidReason,
  providerKey: string,
  providerName: string,
): AssistantAgentInvalidRoute {
  return { kind: 'invalid', field, reason, providerKey, providerName }
}

function configRoute(
  config: AiConfig,
  model: string,
  option?: AssistantAgentOption,
  mode?: string,
): AssistantAgentConfigRoute {
  const agent = config.agent
  const acpInstanceId = config.acpInstanceId
  const providerKind: 'http' | 'builtin' | 'acp' = agent ? 'builtin' : acpInstanceId ? 'acp' : 'http'
  const providerKey = agent
    ? assistantCliAgentKey(agent)
    : acpInstanceId
      ? assistantAcpAgentKey(acpInstanceId)
      : `http:${config.id}`
  const providerName = config.name.trim() !== '' ? config.name.trim() : config.baseUrl
  const intent: AssistantAgentIntent = {
    providerKey,
    providerKind,
    providerId: agent ?? acpInstanceId ?? config.id,
    model,
    ...(mode !== undefined && mode !== '' ? { mode } : {}),
  }
  return {
    kind: 'config',
    providerKey,
    providerName,
    providerKind,
    config,
    model,
    ...(agent !== undefined ? { agent } : {}),
    ...(acpInstanceId !== undefined ? { acpInstanceId } : {}),
    ...(mode !== undefined && mode !== '' ? { mode } : {}),
    ...(option !== undefined ? { option } : {}),
    intent,
  }
}

function invalidForConfig(
  ai: AiPrefs,
  config: AiConfig,
  field: AssistantAgentInvalidField,
  reason: AssistantAgentInvalidReason,
): AssistantAgentInvalidRoute {
  const acpInstanceId = config.acpInstanceId
  const providerKey = config.agent
    ? assistantCliAgentKey(config.agent)
    : acpInstanceId
      ? assistantAcpAgentKey(acpInstanceId)
      : `http:${config.id}`
  const acpName = acpInstanceId
    ? (ai.acpInstances ?? []).find(item => item.id === acpInstanceId)?.name
    : undefined
  const name = acpName || config.name.trim() || config.baseUrl
  return invalidRoute(field, reason, providerKey, name)
}

function modeOptionFor(config: AiConfig, synced: AiPrefs): AssistantAgentOption | undefined {
  if (config.agent !== undefined) return builtinOption(config, config.agent)
  if (config.acpInstanceId !== undefined) {
    const instance = (synced.acpInstances ?? []).find(item => item.id === config.acpInstanceId)
    if (instance) return acpOption(synced, instance, config)
  }
  return undefined
}

export function resolveAssistantAgentRoute(ai: AiPrefs, pick: AssistantAgentPick): AssistantAgentRoute {
  const agentKey = typeof pick.agent === 'string' ? pick.agent.trim() : ''
  const mode = typeof pick.mode === 'string' ? pick.mode.trim() : ''
  const modelValue = typeof pick.model === 'string' ? pick.model.trim() : ''
  const synced = syncAcpConfigs(ai)

  if (agentKey !== '') {
    const info = parseAssistantAgentKey(agentKey)
    if (!info) {
      return invalidRoute('agent', 'unknown-agent', agentKey, assistantAgentDisplayName(synced, agentKey))
    }
    let config: AiConfig | undefined
    let option: AssistantAgentOption | undefined
    let name = ''
    if (info.kind === 'builtin') {
      name = agentDefinition(info.id).name
      config = synced.configs.find(c => c.agent === info.id)
      if (!config) return invalidRoute('agent', 'agent-missing', agentKey, name)
      if (!isAiConfigEnabled(config)) return invalidRoute('agent', 'agent-disabled', agentKey, name)
      option = builtinOption(config, info.id)
    } else {
      const instance = (synced.acpInstances ?? []).find(item => item.id === info.id)
      if (!instance) return invalidRoute('agent', 'agent-missing', agentKey, info.id)
      name = instance.name
      if (!instance.enabled) return invalidRoute('agent', 'agent-disabled', agentKey, name)
      config = synced.configs.find(c => c.acpInstanceId === info.id)
      if (!config) return invalidRoute('agent', 'agent-missing', agentKey, name)
      if (!isAiConfigEnabled(config)) return invalidRoute('agent', 'agent-disabled', agentKey, name)
      option = acpOption(synced, instance, config)
    }
    const models = assistantConfigModels(config)
    let model = modelValue
    if (model === '') {
      model = config.defaultModel || models[0] || ''
      if (model === '') return invalidRoute('model', 'no-model', agentKey, name)
    } else {
      const parsed = parseAssistantModelValue(model)
      if (!parsed || parsed.configId !== config.id || !models.includes(parsed.model)) {
        return invalidRoute('model', 'model-unavailable', agentKey, name)
      }
      model = parsed.model
    }
    if (mode !== '') {
      if (!option || !option.modesCanSelect || !option.modes.some(item => item.id === mode)) {
        return invalidRoute('mode', 'mode-unavailable', agentKey, name)
      }
    }
    return configRoute(config, model, option, mode !== '' ? mode : undefined)
  }

  // 未显式选 Agent：沿用既有 selectedModel / 默认模型（含全局 acpSelectedId）路径，不猜提供方。
  if (modelValue !== '') {
    const parsed = parseAssistantModelValue(modelValue)
    if (!parsed) {
      const maybe = (synced.acpInstances ?? []).find(item => assistantAcpAgentKey(item.id) === modelValue)
      return invalidRoute('model', 'model-unavailable', '', maybe?.name ?? '')
    }
    const config = assistantConfigs(synced).find(c => c.id === parsed.configId)
    if (!config) {
      const all = synced.configs.find(c => c.id === parsed.configId)
      if (!all) return invalidRoute('model', 'model-unavailable', `http:${parsed.configId}`, parsed.configId)
      return invalidForConfig(synced, all, 'model', 'model-unavailable')
    }
    const models = assistantConfigModels(config)
    if (!models.includes(parsed.model)) {
      return invalidForConfig(synced, config, 'model', 'model-unavailable')
    }
    const option = modeOptionFor(config, synced)
    if (mode !== '') {
      if (!option || !option.modesCanSelect || !option.modes.some(item => item.id === mode)) {
        return invalidForConfig(synced, config, 'mode', 'mode-unavailable')
      }
    }
    return configRoute(config, parsed.model, option, mode !== '' ? mode : undefined)
  }
  const target = assistantDefaultTarget(synced)
  if (!target) {
    const selectedId = synced.acpSelectedId
    const instance = selectedId ? (synced.acpInstances ?? []).find(item => item.id === selectedId) : undefined
    const name = instance?.name ?? selectedId ?? ''
    return invalidRoute('config', 'no-config', selectedId ? assistantAcpAgentKey(selectedId) : '', name)
  }
  const config = target.config
  const option = modeOptionFor(config, synced)
  if (mode !== '') {
    if (!option || !option.modesCanSelect || !option.modes.some(item => item.id === mode)) {
      return invalidForConfig(synced, config, 'mode', 'mode-unavailable')
    }
  }
  return configRoute(config, target.model, option, mode !== '' ? mode : undefined)
}

export function assistantAgentRouteKey(route: AssistantAgentRoute): string {
  if (route.kind === 'invalid') return ''
  return JSON.stringify([
    'config', route.providerKey, route.config.id, route.config.baseUrl, route.model, route.intent.mode ?? '',
    ...(route.config.protocol && route.config.protocol !== 'chat-completions' ? [route.config.protocol] : []),
    ...(route.option?.acpProviderInstance ? [route.option.acpProviderInstance] : []),
    ...(route.option?.noteTools === false ? ['no-note-tools'] : []),
  ])
}

export function assistantAgentRouteModelValue(route: AssistantAgentRoute): string {
  return route.kind === 'config' ? assistantModelValue(route.config.id, route.model) : ''
}

export function assistantAgentRouteIsToolAgent(route: AssistantAgentRoute): boolean {
  return route.kind === 'config' && isAgentBackedConfig(route.config) && route.option?.noteTools !== false
}

export function assistantAgentInvalidMessageKey(route: AssistantAgentInvalidRoute): MsgId {
  switch (route.reason) {
    case 'unknown-agent': return 'ui.ai.agent.unknown'
    case 'agent-missing': return 'ui.ai.agent.missing'
    case 'agent-disabled': return 'ui.ai.agent.disabled'
    case 'mode-unavailable': return 'ui.ai.agent.modeUnavailable'
    case 'model-unavailable': return 'ui.ai.assistant.modelUnavailable'
    case 'no-model': return 'ui.ai.assistant.modelPlaceholder'
    case 'no-config': return 'ui.ai.noConfig'
  }
}

/** 显式选中 Agent 时的新选择值（保持纯函数；同实例同 key 仍返回确定默认模型） */
export function selectAssistantAgent(
  ai: AiPrefs,
  key: string,
): { agent: string; mode: string; model: string } | null {
  const option = assistantAgentOption(ai, key)
  if (!option) return null
  const synced = syncAcpConfigs(ai)
  const config = synced.configs.find(c => c.id === option.configId)
  if (!config) return null
  const model = config.defaultModel || assistantConfigModels(config)[0] || ''
  if (model === '') return null
  return { agent: key, mode: '', model: assistantModelValue(config.id, model) }
}

/** 为当前选择设置原生模式：只接受当前 Agent 真实声明且可选中的模式，空串＝清除。 */
export function selectAssistantAgentMode(
  ai: AiPrefs,
  pick: AssistantAgentPick,
  mode: string,
): { mode: string } | null {
  const next = typeof mode === 'string' ? mode.trim() : ''
  if (next === '') return { mode: '' }
  const route = resolveAssistantAgentRoute(ai, { ...pick, mode: '' })
  if (route.kind !== 'config' || !route.option) return null
  if (!route.option.modesCanSelect || !route.option.modes.some(item => item.id === next)) return null
  return { mode: next }
}

/** 模型候选：统一走既有配置候选（含 syncAcpConfigs 派生出的 ACP 配置）。 */
export function assistantAgentModelChoices(ai: AiPrefs): AssistantModelChoice[] {
  return assistantModelChoices(syncAcpConfigs(ai))
}

/** 记录/清除一条 ACP 实例的真实能力探测（按当前命令参数指纹绑定）。 */
export function withAcpCapabilities(
  ai: AiPrefs,
  instance: AcpRegistryInstance,
  capabilities: AcpCapabilities | null,
): AiPrefs {
  const current = (ai.acpInstances ?? []).find(item => item.id === instance.id)
  if (!current || !current.enabled || acpInstanceFingerprint(current) !== acpInstanceFingerprint(instance)) return ai
  const next: Record<string, { fingerprint: string; capabilities: AcpCapabilities }> = { ...(ai.acpCapabilities ?? {}) }
  if (capabilities === null) delete next[instance.id]
  else next[instance.id] = {
    fingerprint: acpInstanceFingerprint(instance),
    capabilities: sanitizeAcpCapabilities(capabilities),
  }
  const out: AiPrefs = { ...ai }
  if (Object.keys(next).length > 0) out.acpCapabilities = next
  else delete out.acpCapabilities
  return syncAcpConfigs(out)
}
