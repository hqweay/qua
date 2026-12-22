/**
 * 会话的模型/提供方记忆与切换提示（纯逻辑、零 IO、零 DOM）。
 *
 * - 新会话（无显式选择、无 lastUsed）沿用设备默认模型；
 * - 会话一旦成功用到某个提供方实例+模型，把该端点记到该会话自己的 lastUsed，
 *   之后切会话/重启/改默认都以它为准；显式选择仍优先（包括尚未发送的选择）；
 * - 显式选择或 lastUsed 失效时由路由解析明确报不可用，绝不静默回落到别的提供方；
 * - 轮次上的可见提示只有一份：跨提供方/Agent 走上下文交接提示，同提供方切模型走模型切换提示；
 *   两者都只在本轮真实成功后才由装配层写回，提示不进用户问题正文。
 */
import { assistantModelValue } from './assistant.ts'
import type { AssistantAgentPick, AssistantAgentRoute } from './assistant-agent.ts'
import { assistantAcpAgentKey, assistantCliAgentKey, resolveAssistantAgentRoute } from './assistant-agent.ts'
import { syncAcpConfigs, type AiConfig, type AiPrefs } from './config.ts'
import type { AssistantHandoffPlan, AssistantHandoffStrategy } from './assistant-handoff.ts'

const ID_MAX = 200
const MODEL_MAX = 240
const NAME_MAX = 200
const CONTROL = /[\u0000-\u001f\u007f]/

export interface AssistantModelEndpoint {
  /** 提供方配置实例 id（与模型组成 `configId:model` 稳定值） */
  configId: string
  /** 提供方实例稳定键：`cli:<agent>` / `acp:<instanceId>` / `http:<configId>` */
  providerKey: string
  /** 展示名快照：提供方被删除或改名后仍能说清「从谁切走」 */
  providerName: string
  /** 实际模型 id */
  model: string
}

export interface AssistantModelSwitchNotice {
  from: AssistantModelEndpoint
  to: AssistantModelEndpoint
}

export interface AssistantContextHandoffNotice {
  from: AssistantModelEndpoint
  to: AssistantModelEndpoint
  /** 原生上下文交接策略；非原生历史路径的跨提供方切换可缺省 */
  strategy?: Exclude<AssistantHandoffStrategy, 'none'>
}

export interface AssistantSessionRouteInput {
  selectedAgent?: string
  selectedAgentMode?: string
  selectedModel?: string
  lastUsed?: AssistantModelEndpoint
}

export interface AssistantTurnNotices {
  modelSwitch?: AssistantModelSwitchNotice
  contextHandoff?: AssistantContextHandoffNotice
}

function objectOf(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
}

function cleanKey(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const value = raw.trim()
  if (value === '' || value.length > ID_MAX || CONTROL.test(value)) return ''
  return value
}

function cleanModel(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const value = raw.trim()
  if (value === '' || value.length > MODEL_MAX || CONTROL.test(value)) return ''
  return value
}

function cleanName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const value = raw.replace(CONTROL, ' ').trim()
  return value === '' ? fallback : value.slice(0, NAME_MAX)
}

export function normalizeAssistantModelEndpoint(raw: unknown): AssistantModelEndpoint | undefined {
  const o = objectOf(raw)
  if (!o) return undefined
  const configId = cleanKey(o.configId)
  const providerKey = cleanKey(o.providerKey)
  const model = cleanModel(o.model)
  if (configId === '' || providerKey === '' || model === '') return undefined
  return {
    configId,
    providerKey,
    providerName: cleanName(o.providerName, providerKey),
    model,
  }
}

export function assistantModelEndpointOfRoute(
  route: AssistantAgentRoute,
): AssistantModelEndpoint | undefined {
  if (route.kind !== 'config') return undefined
  const configId = cleanKey(route.config.id)
  const providerKey = cleanKey(route.providerKey)
  const model = cleanModel(route.model)
  if (configId === '' || providerKey === '' || model === '') return undefined
  return {
    configId,
    providerKey,
    providerName: cleanName(route.providerName, providerKey),
    model,
  }
}

export function assistantModelEndpointValue(endpoint: AssistantModelEndpoint): string {
  return assistantModelValue(endpoint.configId, endpoint.model)
}

/** 只有内置 Agent/ACP 实例才有 `cli:`/`acp:` Agent 键；HTTP 配置继续走 `configId:model`。 */
export function assistantEndpointAgentKey(endpoint: Pick<AssistantModelEndpoint, 'providerKey'>): string {
  return endpoint.providerKey.startsWith('cli:') || endpoint.providerKey.startsWith('acp:')
    ? endpoint.providerKey
    : ''
}

/** 提供方实例身份（不含模型）；切实例才算跨提供方，模型变化不算。 */
export function sameAssistantProviderInstance(
  a: Pick<AssistantModelEndpoint, 'configId' | 'providerKey'>,
  b: Pick<AssistantModelEndpoint, 'configId' | 'providerKey'>,
): boolean {
  return a.providerKey === b.providerKey && a.configId === b.configId
}

export function sameAssistantModelEndpoint(
  a: Pick<AssistantModelEndpoint, 'configId' | 'providerKey' | 'model'>,
  b: Pick<AssistantModelEndpoint, 'configId' | 'providerKey' | 'model'>,
): boolean {
  return sameAssistantProviderInstance(a, b) && a.model === b.model
}

export function normalizeAssistantModelSwitchNotice(raw: unknown): AssistantModelSwitchNotice | undefined {
  const o = objectOf(raw)
  if (!o) return undefined
  const from = normalizeAssistantModelEndpoint(o.from)
  const to = normalizeAssistantModelEndpoint(o.to)
  if (!from || !to) return undefined
  if (sameAssistantModelEndpoint(from, to)) return undefined
  return { from, to }
}

export function normalizeAssistantContextHandoffNotice(raw: unknown): AssistantContextHandoffNotice | undefined {
  const o = objectOf(raw)
  if (!o) return undefined
  const from = normalizeAssistantModelEndpoint(o.from)
  const to = normalizeAssistantModelEndpoint(o.to)
  if (!from || !to) return undefined
  const strategy = o.strategy === 'full_thread_summary' || o.strategy === 'delta_since_target_last_seen'
    ? o.strategy
    : undefined
  return { from, to, ...(strategy ? { strategy } : {}) }
}

/**
 * 会话当前路由选择：显式选择（即使尚未发送）优先于 lastUsed；
 * 两者都没有时才交给设备默认。显式选择失效时不回落到 lastUsed 或默认。
 */
export function assistantSessionPick(input: AssistantSessionRouteInput): AssistantAgentPick {
  const agent = cleanKey(input.selectedAgent)
  const mode = cleanKey(input.selectedAgentMode)
  const model = cleanModel(input.selectedModel)
  if (agent === '' && model === '' && input.lastUsed) {
    const endpoint = input.lastUsed
    const agentKey = assistantEndpointAgentKey(endpoint)
    return {
      ...(agentKey !== '' ? { agent: agentKey } : {}),
      ...(mode !== '' ? { mode } : {}),
      model: assistantModelEndpointValue(endpoint),
    }
  }
  return {
    ...(agent !== '' ? { agent } : {}),
    ...(mode !== '' ? { mode } : {}),
    ...(model !== '' ? { model } : {}),
  }
}

export function resolveAssistantSessionRoute(ai: AiPrefs, input: AssistantSessionRouteInput): AssistantAgentRoute {
  return resolveAssistantAgentRoute(ai, assistantSessionPick(input))
}

/** 输入框模型显示的稳定值：路由不可用时保留原显式/lastUsed 值，让 UI 明确显示不可用而不是空。 */
export function assistantSessionSelectedValue(input: AssistantSessionRouteInput): string {
  const model = cleanModel(input.selectedModel)
  if (model !== '') return model
  const agent = cleanKey(input.selectedAgent)
  if (agent === '') {
    return input.lastUsed ? assistantModelEndpointValue(input.lastUsed) : ''
  }
  return ''
}

/** 会话只持久记已实际成功使用的目标；未发送的临时选择不写进选择字段。 */
export function assistantSessionStoredSelection(
  lastUsed: AssistantModelEndpoint | undefined,
  mode: string,
): { selectedModel: string; selectedAgent: string; selectedAgentMode: string } {
  if (!lastUsed) return { selectedModel: '', selectedAgent: '', selectedAgentMode: '' }
  return {
    selectedModel: assistantModelEndpointValue(lastUsed),
    selectedAgent: assistantEndpointAgentKey(lastUsed),
    selectedAgentMode: cleanName(mode, '').trim().slice(0, 120),
  }
}

export interface AssistantSessionMemoryRecord {
  lastUsed?: AssistantModelEndpoint
  messages?: readonly {
    text?: string
    model?: string
    interrupted?: true
    usedEndpoint?: AssistantModelEndpoint
  }[]
}

function configModelsOf(config: AiConfig): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of [config.defaultModel, ...config.models]) {
    const model = raw.trim()
    if (model === '' || seen.has(model)) continue
    seen.add(model)
    out.push(model)
  }
  return out
}

function endpointOfConfig(config: AiConfig, model: string): AssistantModelEndpoint | undefined {
  const providerKey = config.agent !== undefined
    ? assistantCliAgentKey(config.agent)
    : config.acpInstanceId !== undefined
      ? assistantAcpAgentKey(config.acpInstanceId)
      : `http:${config.id}`
  return normalizeAssistantModelEndpoint({
    configId: config.id,
    providerKey,
    providerName: config.name.trim() || config.baseUrl || providerKey,
    model,
  })
}

/**
 * 会话恢复用的实际目标：优先 lastUsed，其次最后成功轮上显式记下的端点；
 * 旧数据只有模型名时，只在当前配置里恰好只有一个提供方实例提供该模型时恢复，
 * 零个/多个候选都视为信息不足，不猜提供方。
 */
export function resolveAssistantSessionMemory(
  ai: AiPrefs,
  record: AssistantSessionMemoryRecord,
): AssistantModelEndpoint | undefined {
  const stored = normalizeAssistantModelEndpoint(record.lastUsed)
  if (stored) return stored
  const messages = Array.isArray(record.messages) ? record.messages : []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.interrupted === true) continue
    const endpoint = normalizeAssistantModelEndpoint(message.usedEndpoint)
    if (endpoint) return endpoint
    const text = typeof message.text === 'string' ? message.text.trim() : ''
    if (text === '') continue
    const model = cleanModel(message.model)
    if (model === '') return undefined
    const synced = syncAcpConfigs(ai)
    const candidates = synced.configs.filter(config => configModelsOf(config).includes(model))
    if (candidates.length !== 1) return undefined
    return endpointOfConfig(candidates[0]!, model)
  }
  return undefined
}

function hasDeliverableHistory(turns: readonly { question: string; text: string; interrupted?: true }[]): boolean {
  for (const turn of turns) {
    if (!turn || turn.interrupted === true) continue
    if (typeof turn.question !== 'string' || typeof turn.text !== 'string') continue
    if (turn.question.trim() !== '' || turn.text.trim() !== '') return true
  }
  return false
}

export function assistantTurnNotices(input: {
  lastUsed: AssistantModelEndpoint | null | undefined
  target: AssistantModelEndpoint
  handoff?: AssistantHandoffPlan | null
  /** 非原生聊天把本地历史带入新提供方（已有 assistantChatInput 路径） */
  historyTransferred?: boolean
  historyTurns?: readonly { question: string; text: string; interrupted?: true }[]
}): AssistantTurnNotices {
  const from = input.lastUsed
  if (!from) return {}
  if (sameAssistantModelEndpoint(from, input.target)) return {}
  const providerChanged = !sameAssistantProviderInstance(from, input.target)
  const plan = input.handoff
  if (plan && plan.strategy !== 'none' && plan.context !== '') {
    return {
      contextHandoff: {
        from,
        to: input.target,
        strategy: plan.strategy,
      },
    }
  }
  if (
    providerChanged
    && (input.historyTransferred === true
      || (input.historyTurns !== undefined && hasDeliverableHistory(input.historyTurns)))
  ) {
    return {
      contextHandoff: {
        from,
        to: input.target,
      },
    }
  }
  return { modelSwitch: { from, to: input.target } }
}
