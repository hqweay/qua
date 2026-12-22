/**
 * AI 输出速度（tokens/s）的唯一口径（纯逻辑、零 DOM）。
 *
 * 只使用提供商真实返回的 output/completion tokens 与真实时间戳：
 * 分母从首个输出事件到本题结束，不含输入处理与首字等待（TTFT），
 * 分子只取输出 tokens，不把输入 tokens 混进来。缺少用量或时间证据时返回 undefined，
 * 不按字符数估算，也不在取消/失败/重试尝试上补造数字。
 */
import type { CliAgentId } from './config.ts'
import type { AiStreamEvent } from './stream.ts'
import {
  normalizeTokenUsageContext,
  normalizeTokenUsageDetail,
  type AiUsageExtra,
  type AiUsageTokens,
  type TokenUsageProvider,
  type TokenUsageStatus,
} from './token-usage.ts'

export type { AiUsageTokens }

export interface AiOutputSpeed {
  /** 提供商报告的 output/completion tokens（不含输入 tokens） */
  outputTokens: number
  /** 首个输出事件到本轮结束的毫秒数（不含输入处理与首字等待） */
  durationMs: number
  /** 真实取数位置（例如 usage.completion_tokens） */
  source: string
}

const SOURCE_MAX = 80

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value > 0
    ? value
    : null
}

function cleanSource(value: unknown): string {
  if (typeof value !== 'string') return ''
  const source = value.trim()
  return source !== '' && source.length <= SOURCE_MAX ? source : ''
}

const VALID_USAGE_PROVIDERS = new Set<TokenUsageProvider>([
  'http', 'opencode', 'opencode-acp', 'acp', 'claude', 'codex', 'pi', 'oh-my-pi', 'deepseek-harness', 'unknown',
])
const VALID_USAGE_STATUS = new Set<TokenUsageStatus>(['complete', 'partial', 'unavailable'])

function normalizeUsageExtra(raw: unknown): AiUsageExtra | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  const semantics = o.semantics === 'snapshot' ? 'snapshot' : o.semantics === 'turn' ? 'turn' : null
  const status = typeof o.status === 'string' && VALID_USAGE_STATUS.has(o.status as TokenUsageStatus)
    ? (o.status as TokenUsageStatus) : null
  const provider = typeof o.provider === 'string' && VALID_USAGE_PROVIDERS.has(o.provider as TokenUsageProvider)
    ? (o.provider as TokenUsageProvider) : 'unknown'
  const source = cleanSource(o.source) || provider
  if (!semantics || !status) return undefined
  const detail = normalizeTokenUsageDetail(o.detail)
  const context = normalizeTokenUsageContext(o.context)
  const cost = typeof o.reportedCostUsd === 'number' && Number.isFinite(o.reportedCostUsd) && o.reportedCostUsd > 0
    ? o.reportedCostUsd : undefined
  return {
    semantics,
    status,
    provider,
    source,
    detail,
    ...(context ? { context } : {}),
    ...(cost !== undefined ? { reportedCostUsd: cost } : {}),
  }
}

/** 归一枚举/序列化后的 usage 形状：只留可验证的非负整数 tokens，并透传有效 `extra`/`context`。 */
export function normalizeAiUsage(raw: unknown): AiUsageTokens | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  const input = nonNegativeInteger(o.input) ?? nonNegativeInteger(o.input_tokens) ?? nonNegativeInteger(o.prompt_tokens)
  const output = nonNegativeInteger(o.output) ?? nonNegativeInteger(o.output_tokens) ?? nonNegativeInteger(o.completion_tokens)
  const extra = normalizeUsageExtra(o.extra)
  const context = normalizeTokenUsageContext(o.context)
  if (input === null && output === null && !extra && !context) return undefined
  return {
    ...(input !== null ? { input } : {}),
    ...(output !== null ? { output } : {}),
    ...(extra ? { extra } : {}),
    ...(context ? { context } : {}),
  }
}

export function normalizeAiOutputSpeed(raw: unknown): AiOutputSpeed | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  const outputTokens = positiveInteger(o.outputTokens)
  const rawDuration = o.durationMs
  const durationMs = typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0
    ? Math.round(rawDuration)
    : 0
  const source = cleanSource(o.source)
  if (outputTokens === null || durationMs <= 0 || source === '') return undefined
  return { outputTokens, durationMs, source }
}

/** 依据真实输出用量、首输出时刻与结束时刻计算速度；证据不全则返回 undefined。 */
export function outputSpeedOf(input: {
  usage?: AiUsageTokens
  firstOutputAt?: number
  finishedAt?: number
  source?: string
}): AiOutputSpeed | undefined {
  const outputTokens = positiveInteger(input.usage?.output)
  if (outputTokens === null) return undefined
  const first = input.firstOutputAt
  const finished = input.finishedAt
  if (typeof first !== 'number' || !Number.isFinite(first)) return undefined
  if (typeof finished !== 'number' || !Number.isFinite(finished)) return undefined
  const durationMs = finished - first
  if (!(durationMs > 0)) return undefined
  const source = cleanSource(input.source)
  if (source === '') return undefined
  return { outputTokens, durationMs, source }
}

export function outputSpeedRate(speed: AiOutputSpeed): number {
  return speed.outputTokens * 1000 / speed.durationMs
}

/**
 * 首个真实输出信号：正文、思考，或模型发起的工具调用（running/等待批准）。
 * 工具执行结果/状态更新、重连提示与重置都不算新的首输出。
 */
export function isOutputSignalEvent(event: AiStreamEvent): boolean {
  if (event.type === 'text' || event.type === 'reasoning') return event.delta !== ''
  if (event.type === 'tool') {
    return event.status === undefined || event.status === 'running' || event.status === 'awaiting-approval'
  }
  return false
}

/** 首输出只在本次尝试内记一次；reset（重连/重试）清空后由下一次输出重新计时。 */
export function advanceFirstOutputAt(
  firstOutputAt: number | undefined,
  event: AiStreamEvent,
  now: number,
): number | undefined {
  if (event.type === 'reset') return undefined
  if (firstOutputAt !== undefined) return firstOutputAt
  return isOutputSignalEvent(event) ? now : undefined
}

/** 取数位置随提供商/CLI 路径固定，不按猜测改名。 */
export function outputSpeedSource(agent?: CliAgentId): string {
  switch (agent) {
    case undefined: return 'usage.completion_tokens'
    case 'claude': return 'claude.result.usage.output_tokens'
    case 'codex': return 'codex.turn.completed.usage.output_tokens'
    case 'pi':
    case 'oh-my-pi': return 'pi.message_end.usage.output'
    case 'opencode': return 'opencode.step_finish.tokens.output'
    case 'deepseek-harness': return 'deepseek-harness.final.usage.output'
  }
}
