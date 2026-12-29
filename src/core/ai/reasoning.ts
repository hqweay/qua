/**
 * **思考档位**（能力识别、协议映射与会话状态；纯判据，零 I/O）。
 *
 * 渲染层的下拉与主进程的请求体共用这一份：选项 id 只是封闭枚举，真正发给
 * 端点的字段由这里按服务商官方 Chat Completions 协议生成。默认档（空串）
 * 不产生任何扩展字段，普通配方不受影响。
 */

import type { AiHttpProtocol, CliAgentId } from './config.ts'

export type KnownReasoningOptionId = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/** OpenCode 配置可以定义任意变体名；非标准档位统一编码为 `variant:<name>`。 */
export type ReasoningOptionId = KnownReasoningOptionId | `variant:${string}`

export type ReasoningStatus = 'supported' | 'unknown' | 'unsupported'

export interface ReasoningOption {
  id: ReasoningOptionId
  /** 选这一档时合并进请求体的字段；不包含 model/messages */
  fields: Record<string, unknown>
}

export interface ReasoningCapability {
  status: ReasoningStatus
  /** 识别出的协议族，仅用于诊断与 UI 提示 */
  provider: string
  /** 本能力实际会用到的扩展参数名（给 UI 诚实说明） */
  params: string[]
  /** 不含默认档；默认档始终存在且不发送任何扩展字段 */
  options: ReasoningOption[]
}

type Provider = 'openai' | 'deepseek' | 'moonshot' | 'zhipu' | 'openrouter' | 'siliconflow' | 'compatible'

function providerOf(baseUrl: string): Provider {
  let host = ''
  try {
    host = new URL(baseUrl.trim()).hostname.toLowerCase()
  } catch {
    return 'compatible'
  }
  if (host === 'openai.com' || host.endsWith('.openai.com')) return 'openai'
  if (host === 'deepseek.com' || host.endsWith('.deepseek.com')) return 'deepseek'
  if (host.endsWith('moonshot.cn') || host.endsWith('moonshot.ai') || host.endsWith('kimi.com') || host.endsWith('kimi.ai')) return 'moonshot'
  if (host.endsWith('bigmodel.cn') || host.endsWith('z.ai')) return 'zhipu'
  if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) return 'openrouter'
  if (host.endsWith('siliconflow.cn') || host.endsWith('siliconflow.com')) return 'siliconflow'
  return 'compatible'
}

function capability(
  status: ReasoningStatus,
  provider: string,
  options: ReasoningOption[],
): ReasoningCapability {
  const params: string[] = []
  for (const option of options) {
    for (const key of Object.keys(option.fields)) {
      if (!params.includes(key)) params.push(key)
    }
  }
  return { status, provider, params, options }
}

function effort(id: ReasoningOptionId, fields: Record<string, unknown> = { reasoning_effort: id }): ReasoningOption {
  return { id, fields }
}

function unknownEffort(provider: Provider, ids: ReasoningOptionId[] = ['low', 'medium', 'high']): ReasoningCapability {
  return capability('unknown', provider, ids.map(id => effort(id)))
}

function isOpenAiReasoning(model: string): boolean {
  if (model.includes('chat')) return false
  return /^(?:o[1-9](?:$|[-.])|gpt-(?:[5-9]|[1-9]\d)(?:\.\d+)?(?:$|[-.])|codex-)/.test(model)
}

function openAiCapability(model: string): ReasoningCapability {
  if (!isOpenAiReasoning(model)) return capability('unsupported', 'openai', [])
  const levels: ReasoningOptionId[] = /^gpt-5-pro(?:-|$)/.test(model) ? ['high'] : ['low', 'medium', 'high']
  return capability('supported', 'openai', levels.map(id => effort(id)))
}

function deepSeekCapability(model: string): ReasoningCapability {
  if (/^deepseek-(?:flash|v4)(?:$|[-.])/.test(model)) {
    return capability('supported', 'deepseek', [
      { id: 'off', fields: { thinking: { type: 'disabled' } } },
      effort('low'),
      effort('high'),
      effort('max'),
    ])
  }
  if (/^deepseek-(?:chat|reasoner|coder)(?:$|[-.])/.test(model)) {
    return capability('unsupported', 'deepseek', [])
  }
  return unknownEffort('deepseek')
}

function moonshotCapability(model: string): ReasoningCapability {
  if (/^kimi-k3(?:[.-]|$)/.test(model)) {
    return capability('supported', 'moonshot', [effort('low'), effort('high'), effort('max')])
  }
  if (/^kimi-k2\.(?:5|6)(?:$|[-.])/.test(model)) {
    return capability('supported', 'moonshot', [
      { id: 'off', fields: { thinking: { type: 'disabled' } } },
    ])
  }
  if (/^(?:kimi-k2\.7-code|kimi-k2-thinking|kimi-k2-0|kimi-k2-turbo|moonshot-)/.test(model)) {
    return capability('unsupported', 'moonshot', [])
  }
  return unknownEffort('moonshot')
}

function zhipuCapability(model: string): ReasoningCapability {
  if (/^glm-5\.(?:3|4)(?:$|[-.])/.test(model)) {
    return capability('supported', 'zhipu', (['low', 'high', 'max'] as const).map(id =>
      effort(id, { thinking: { type: 'enabled' }, reasoning_effort: id }),
    ))
  }
  if (/^glm-5\.2(?:$|[-.])/.test(model)) {
    return capability('supported', 'zhipu', [
      { id: 'off', fields: { thinking: { type: 'disabled' } } },
      ...(['low', 'high', 'max'] as const).map(id =>
        effort(id, { thinking: { type: 'enabled' }, reasoning_effort: id }),
      ),
    ])
  }
  if (/^glm-(?:4\.(?:5|6)|5(?:v)?(?:\.[01])?)(?:$|[-.])/.test(model)) {
    return capability('supported', 'zhipu', [
      { id: 'off', fields: { thinking: { type: 'disabled' } } },
    ])
  }
  if (/^glm-/.test(model)) return capability('unsupported', 'zhipu', [])
  return unknownEffort('zhipu')
}

function siliconFlowCapability(model: string): ReasoningCapability {
  if (/deepseek-v4|glm-5\.2/.test(model)) {
    return capability('supported', 'siliconflow', [
      { id: 'off', fields: { enable_thinking: false } },
      effort('high', { enable_thinking: true, reasoning_effort: 'high' }),
      effort('max', { enable_thinking: true, reasoning_effort: 'max' }),
    ])
  }
  return unknownEffort('siliconflow', ['high', 'max'])
}

function openRouterReasoningModel(model: string): boolean {
  const slash = model.lastIndexOf('/')
  const vendor = slash >= 0 ? model.slice(0, slash) : ''
  const leaf = slash >= 0 ? model.slice(slash + 1) : model
  if (vendor === 'openai' || vendor === '') return isOpenAiReasoning(leaf)
  if (vendor === 'deepseek') return /^deepseek-(?:r1|v[3-9]|flash)/.test(leaf)
  if (vendor === 'anthropic') return /^claude/.test(leaf)
  if (vendor === 'x-ai') return /^grok/.test(leaf)
  if (vendor === 'google') return /^gemini/.test(leaf)
  if (vendor === 'qwen') return /^(?:qwq|qwen3)/.test(leaf)
  if (vendor === 'moonshotai') return /^kimi-(?:k3|k2-thinking)/.test(leaf)
  if (vendor === 'z-ai' || vendor === 'zhipu') return /^glm-/.test(leaf)
  return false
}

function openRouterCapability(model: string): ReasoningCapability {
  const options = (['low', 'medium', 'high'] as const).map(id =>
    effort(id, { reasoning: { effort: id, exclude: true } }),
  )
  return capability(openRouterReasoningModel(model) ? 'supported' : 'unknown', 'openrouter', options)
}

const CLI_EFFORT_LEVELS: ReasoningOptionId[] = ['low', 'medium', 'high', 'xhigh', 'max']
const DSH_EFFORT_LEVELS: ReasoningOptionId[] = ['off', 'low', 'high', 'max']
const THINKING_FLAG_LEVELS: ReasoningOptionId[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const OPENCODE_VARIANT_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/

/** 变体名会进入 `--model provider/model#variant`：拒绝空值、空白、`#` 与控制字符。 */
export function isSafeOpenCodeVariant(value: string): boolean {
  return OPENCODE_VARIANT_NAME.test(value) && !value.includes('#') && value !== 'default'
}

function openCodeOptionId(variant: string): ReasoningOptionId | null {
  if (variant === 'none') return 'off'
  if (variant === 'minimal' || variant === 'low' || variant === 'medium' || variant === 'high'
    || variant === 'xhigh' || variant === 'max') return variant
  if (!isSafeOpenCodeVariant(variant)) return null
  return `variant:${variant}`
}

/** 模型变体名（OpenCode `/api/model` 的 `variants[].id`）→ 可选档位；空数组才是真正不支持。 */
export function openCodeReasoningCapability(variants: readonly string[] | undefined): ReasoningCapability {
  if (variants === undefined) return capability('unknown', 'opencode', [])
  const options: ReasoningOption[] = []
  const seen = new Set<string>()
  for (const raw of variants) {
    const variant = raw.trim()
    if (variant === '' || variant === 'default' || !isSafeOpenCodeVariant(variant)) continue
    const id = openCodeOptionId(variant)
    if (!id || seen.has(id)) continue
    seen.add(id)
    options.push({ id, fields: { variant } })
  }
  if (options.length === 0) return capability('unsupported', 'opencode', [])
  return capability('supported', 'opencode', options)
}

/** 把会话里的档位 id 还原成传给 OpenCode 的真实变体名；非法/旧值返回 null。 */
export function openCodeVariantFromOptionId(optionId: string): string | null {
  if (optionId === 'off') return 'none'
  if (optionId === 'minimal' || optionId === 'low' || optionId === 'medium' || optionId === 'high'
    || optionId === 'xhigh' || optionId === 'max') return optionId
  if (!optionId.startsWith('variant:')) return null
  const variant = optionId.slice('variant:'.length)
  return isSafeOpenCodeVariant(variant) ? variant : null
}

/**
 * CLI Agent 的真实思考档：Codex 用 `-c model_reasoning_effort=...`，Claude Code 用
 * `--effort ...`，两者都支持 low/medium/high/xhigh/max；DSH 通过 `--patch` 写入
 * `reasoningEffort`（官方 schema 仅接受 off/low/high/max）；Pi / Oh My Pi 用
 * `--thinking off|minimal|low|medium|high|xhigh|max`。OpenCode 的档位是逐模型
 * 的变体，由本机 OpenCode `/api/model` 读取后经 `--model provider/model#variant` 传入。
 */
function cliCapability(agent: CliAgentId, variants?: readonly string[]): ReasoningCapability {
  switch (agent) {
    case 'codex':
      return capability('supported', 'codex', CLI_EFFORT_LEVELS.map(id => ({
        id,
        fields: { model_reasoning_effort: id },
      })))
    case 'claude':
      return capability('supported', 'claude', CLI_EFFORT_LEVELS.map(id => ({
        id,
        fields: { '--effort': id },
      })))
    case 'deepseek-harness':
      return capability('supported', 'deepseek-harness', DSH_EFFORT_LEVELS.map(id => ({
        id,
        fields: { reasoningEffort: id },
      })))
    case 'pi':
    case 'oh-my-pi':
      return capability('supported', agent, THINKING_FLAG_LEVELS.map(id => ({
        id,
        fields: { '--thinking': id },
      })))
    case 'opencode':
      return openCodeReasoningCapability(variants)
  }
}

export function acpReasoningCapability(levels?: readonly string[]): ReasoningCapability {
  const options = THINKING_FLAG_LEVELS
    .filter(id => levels?.includes(id))
    .map(id => effort(id, { effort: id }))
  return capability(options.length ? 'supported' : 'unsupported', 'acp', options)
}

/** OpenCode 的 modelVariants 空数组表示无可用变体，缺省表示尚未探明。 */
export function reasoningCapability(
  baseUrl: string,
  model: string,
  agent?: CliAgentId,
  modelVariants?: readonly string[],
  protocol?: AiHttpProtocol,
): ReasoningCapability {
  if (agent !== undefined) return cliCapability(agent, modelVariants)
  if (protocol === 'anthropic' || protocol === 'gemini') return capability('unsupported', protocol, [])
  const m = model.trim().toLowerCase()
  if (protocol === 'responses') return openAiCapability(m)
  const provider = providerOf(baseUrl)
  switch (provider) {
    case 'openai':
      return openAiCapability(m)
    case 'deepseek':
      return deepSeekCapability(m)
    case 'moonshot':
      return moonshotCapability(m)
    case 'zhipu':
      return zhipuCapability(m)
    case 'openrouter':
      return openRouterCapability(m)
    case 'siliconflow':
      return siliconFlowCapability(m)
    case 'compatible':
      return unknownEffort('compatible')
  }
}

export type ReasoningResolution =
  | { ok: true; option: ReasoningOptionId | null; fields: Record<string, unknown> | null }
  | { ok: false }

/**
 * 严格解析一次选择：空串是默认档（不发送扩展字段）；非空必须是当前能力
 * 声明的 option id，否则失败且调用方不得发出网络请求。
 */
export function resolveReasoningSelection(baseUrl: string, model: string, selection: unknown, protocol?: AiHttpProtocol): ReasoningResolution {
  if (selection === undefined || selection === '') {
    return { ok: true, option: null, fields: null }
  }
  if (typeof selection !== 'string') return { ok: false }
  const found = reasoningCapability(baseUrl, model, undefined, undefined, protocol).options.find(option => option.id === selection)
  if (!found) return { ok: false }
  return { ok: true, option: found.id, fields: { ...found.fields } }
}

export interface ReasoningSessionState {
  target: string
  selected: string
}

/** 切模型/换端点即清空选择；模型能力变化导致原档位失效时也退回默认。 */
export function reasoningSession(
  state: ReasoningSessionState,
  targetKey: string,
  capability: ReasoningCapability | null,
): ReasoningSessionState {
  if (!targetKey || !capability) {
    return state.target === '' && state.selected === '' ? state : { target: '', selected: '' }
  }
  if (state.target !== targetKey) return { target: targetKey, selected: '' }
  if (state.selected !== '' && !capability.options.some(option => option.id === state.selected)) {
    return { target: targetKey, selected: '' }
  }
  return state
}

/** 只接受当前能力声明的档位或默认空串；非法值不改变状态。 */
export function selectReasoningOption(
  state: ReasoningSessionState,
  value: string,
  capability: ReasoningCapability | null,
): ReasoningSessionState {
  if (value === '') return state.selected === '' ? state : { ...state, selected: '' }
  if (!capability || !capability.options.some(option => option.id === value)) return state
  return state.selected === value ? state : { ...state, selected: value }
}
