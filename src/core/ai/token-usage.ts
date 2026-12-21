/**
 * Token 用量统计的纯逻辑模型、多提供商语义归一化、幂等台账与聚合器（零 DOM / 零 IO）。
 *
 * 设计不变量（对照 T3 Code `UsageTokenTotals` / `TurnTokenUsage` 口径）：
 * 1. 总量公式：`totalTokens = uncachedInputTokens + cachedInputTokens + cacheCreationTokens + outputTokens`；
 *    `reasoningTokens` 是 `outputTokens` 的子集，绝不重复累加；缓存读写是输入的组成部分，绝不重复累加。
 * 2. 缺省语义：上游未给出的字段保持 `undefined`（展示「未提供」），不伪造 `0`、不估算费用。
 * 3. 三种语义严格分离：`turn`（单轮）、`snapshot`（跨轮累计快照）、`context`（上下文窗口占用，绝不入总量）。
 * 4. 稳定运行标识去重：台账按 `libraryId + '\0' + id` 幂等覆盖，重复流事件 / 重放 / 重启不双算。
 * 5. 按库隔离与最小持久化：仅存统计元数据，禁止保存正文、提示词、参数、凭据或本地路径。
 */

export const TOKEN_USAGE_STORE_VERSION = 1 as const
export const TOKEN_USAGE_MAX_RECORDS = 5000
const SAFE_ID_MAX = 200
const SAFE_MODEL_MAX = 240
const SAFE_SOURCE_MAX = 80
const UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f]/

export type TokenUsageSemantics = 'turn' | 'snapshot' | 'context'
export type TokenUsageStatus = 'complete' | 'partial' | 'unavailable'
export type TokenUsageOrigin = 'main' | 'delegated' | 'continuation'

export type TokenUsageProvider =
  | 'http'
  | 'opencode'
  | 'opencode-acp'
  | 'acp'
  | 'claude'
  | 'codex'
  | 'pi'
  | 'oh-my-pi'
  | 'deepseek-harness'
  | 'unknown'

/**
 * 归一化后的单条 token 分项：所有未报告字段保持 `undefined`，不补 `0`。
 * 语义约定：
 * - `uncachedInputTokens`：未命中缓存的输入 tokens
 * - `cachedInputTokens`：命中缓存读取的输入 tokens
 * - `cacheCreationTokens`：写入缓存的输入 tokens
 * - `outputTokens`：包含推理/思考在内的输出总 tokens
 * - `reasoningTokens`：输出 tokens 中的推理/思考子集（<= outputTokens，不重复累加）
 * - `totalTokens`：上游报告或可精确计算的 total（仅当输入和输出都明确可得时才计算）
 */
export interface TokenUsageDetail {
  uncachedInputTokens?: number
  cachedInputTokens?: number
  cacheCreationTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
}

/** 上下文窗口占用快照（如 ACP `usage_update`），绝不累加到历史 token 总量。 */
export interface TokenUsageContextSnapshot {
  used: number
  size?: number
}

/** 挂在 `AiUsageTokens` 上的可选扩展：向后兼容 `outputSpeedOf` 的 `input`/`output`。 */
export interface AiUsageExtra {
  semantics: 'turn' | 'snapshot'
  status: TokenUsageStatus
  provider: TokenUsageProvider
  source: string
  detail: TokenUsageDetail
  /** 最近一次上下文窗口占用（独立通道，绝不计入总量） */
  context?: TokenUsageContextSnapshot
  /** 仅当上游显式报告有效数值费用时保留；不估算 */
  reportedCostUsd?: number
}

/** 统一的上游 usage 载荷：保留 `input`/`output` 兼容输出速度，可选携带 `extra` 与独立 `context`。 */
export interface AiUsageTokens {
  input?: number
  output?: number
  extra?: AiUsageExtra
  context?: TokenUsageContextSnapshot
}

/** 由归一化后的 `AiUsageExtra` 构造兼容 `AiUsageTokens`（输入=未缓存+缓存读写，输出=含推理）。 */
export function aiUsageFromExtra(
  extra: AiUsageExtra | undefined,
  context?: TokenUsageContextSnapshot,
): AiUsageTokens | undefined {
  if (!extra && !context) return undefined
  if (!extra) return { context }
  const input = inputTotalOf(extra.detail)
  const output = extra.detail.outputTokens
  return {
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
    extra: context ? { ...extra, context } : extra,
    ...(context ? { context } : {}),
  }
}

export interface TokenUsageRecord {
  /** 台账稳定主键（库内唯一）：如 `run:<runId>` 或 `delegated:<taskId>` */
  id: string
  libraryId: string
  sessionId: string
  runId: string
  parentSessionId?: string
  parentRunId?: string
  origin: TokenUsageOrigin
  provider: TokenUsageProvider
  source: string
  model?: string
  timestampMs: number
  semantics: TokenUsageSemantics
  status: TokenUsageStatus
  tokens: TokenUsageDetail
  context?: TokenUsageContextSnapshot
  reportedCostUsd?: number
}

export interface TokenUsageStoreSnapshot {
  version: typeof TOKEN_USAGE_STORE_VERSION
  records: TokenUsageRecord[]
}

const VALID_SEMANTICS = new Set<TokenUsageSemantics>(['turn', 'snapshot', 'context'])
const VALID_STATUS = new Set<TokenUsageStatus>(['complete', 'partial', 'unavailable'])
const VALID_ORIGINS = new Set<TokenUsageOrigin>(['main', 'delegated', 'continuation'])
const VALID_PROVIDERS = new Set<TokenUsageProvider>([
  'http',
  'opencode',
  'opencode-acp',
  'acp',
  'claude',
  'codex',
  'pi',
  'oh-my-pi',
  'deepseek-harness',
  'unknown',
])

function obj(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
}

function nonNegInt(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
    ? Math.trunc(raw)
    : undefined
}

function nonNegNum(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
    ? raw
    : undefined
}

function cleanId(raw: unknown, max = SAFE_ID_MAX): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > max || UNSAFE_CTRL_RE.test(trimmed)) return undefined
  return trimmed
}

function clampSubset(value: number | undefined, parent: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (parent === undefined) return value
  return Math.min(value, parent)
}

function inputSumOf(detail: TokenUsageDetail): number | undefined {
  const { uncachedInputTokens: u, cachedInputTokens: r, cacheCreationTokens: w } = detail
  if (u === undefined && r === undefined && w === undefined) return undefined
  return (u ?? 0) + (r ?? 0) + (w ?? 0)
}

/** 计算一条归一化明细的精确 total；缺少输入或输出且上游未给 total 时返回 undefined。 */
export function computeDetailTotal(detail: TokenUsageDetail): number | undefined {
  const inputSum = inputSumOf(detail)
  const output = detail.outputTokens
  if (inputSum !== undefined && output !== undefined) return inputSum + output
  if (detail.totalTokens !== undefined) return detail.totalTokens
  return undefined
}

export function inputTotalOf(detail: TokenUsageDetail): number | undefined {
  return inputSumOf(detail)
}

/** 把 outputTokens 拆为推理与非推理（避免推理被重复累加）。 */
export function splitOutputUsage(detail: TokenUsageDetail): {
  reasoning: number | undefined
  otherOutput: number | undefined
} {
  const output = detail.outputTokens
  const reasoning = detail.reasoningTokens
  if (output === undefined) return { reasoning, otherOutput: undefined }
  if (reasoning === undefined) return { reasoning: undefined, otherOutput: output }
  const clamped = Math.min(reasoning, output)
  return { reasoning: clamped, otherOutput: output - clamped }
}

function statusOfDetail(detail: TokenUsageDetail): TokenUsageStatus {
  const hasInput = inputSumOf(detail) !== undefined
  const hasOutput = detail.outputTokens !== undefined
  if (hasInput && hasOutput) return 'complete'
  if (hasInput || hasOutput || detail.totalTokens !== undefined) return 'partial'
  return 'unavailable'
}

function withComputedTotal(detail: TokenUsageDetail): TokenUsageDetail {
  const computed = computeDetailTotal(detail)
  return {
    ...(detail.uncachedInputTokens !== undefined ? { uncachedInputTokens: detail.uncachedInputTokens } : {}),
    ...(detail.cachedInputTokens !== undefined ? { cachedInputTokens: detail.cachedInputTokens } : {}),
    ...(detail.cacheCreationTokens !== undefined ? { cacheCreationTokens: detail.cacheCreationTokens } : {}),
    ...(detail.outputTokens !== undefined ? { outputTokens: detail.outputTokens } : {}),
    ...(detail.reasoningTokens !== undefined ? { reasoningTokens: detail.reasoningTokens } : {}),
    ...(computed !== undefined ? { totalTokens: computed } : {}),
  }
}

function buildExtra(
  provider: TokenUsageProvider,
  source: string,
  semantics: 'turn' | 'snapshot',
  rawDetail: TokenUsageDetail,
  reportedCostUsd?: number,
): AiUsageExtra | undefined {
  const detail = withComputedTotal(rawDetail)
  const status = statusOfDetail(detail)
  if (status === 'unavailable') return undefined
  return {
    semantics,
    status,
    provider,
    source,
    detail,
    ...(reportedCostUsd !== undefined ? { reportedCostUsd } : {}),
  }
}

function costFrom(raw: unknown): number | undefined {
  const v = nonNegNum(raw)
  return v !== undefined && v > 0 ? v : undefined
}

/** HTTP OpenAI 兼容 / Anthropic / Responses API usage 归一化。 */
export function normalizeHttpUsage(raw: unknown, source = 'http.usage'): AiUsageExtra | undefined {
  const o = obj(raw)
  if (!o) return undefined
  const promptDetails = obj(o.prompt_tokens_details) ?? obj(o.input_tokens_details)
  const completionDetails = obj(o.completion_tokens_details) ?? obj(o.output_tokens_details)

  const openaiPrompt = nonNegInt(o.prompt_tokens)
  const anthropicInput = nonNegInt(o.input_tokens)
  const rawCachedRead = nonNegInt(promptDetails?.cached_tokens)
    ?? nonNegInt(o.cache_read_input_tokens)
    ?? nonNegInt(o.cached_input_tokens)
    ?? nonNegInt(o.cached_tokens)
  const rawCacheWrite = nonNegInt(promptDetails?.cache_creation_tokens)
    ?? nonNegInt(o.cache_creation_input_tokens)
    ?? nonNegInt(o.cache_write_input_tokens)
  const rawOutput = nonNegInt(o.completion_tokens) ?? nonNegInt(o.output_tokens) ?? nonNegInt(o.output)
  const rawReasoning = nonNegInt(completionDetails?.reasoning_tokens)
    ?? nonNegInt(o.reasoning_tokens)
    ?? nonNegInt(o.reasoning_output_tokens)
    ?? nonNegInt(o.thought_tokens)
  const rawTotal = nonNegInt(o.total_tokens)

  let uncachedInputTokens: number | undefined
  let cachedInputTokens: number | undefined
  let cacheCreationTokens: number | undefined

  if (openaiPrompt !== undefined) {
    // OpenAI prompt_tokens 包含 cached_tokens（若提供）
    cachedInputTokens = clampSubset(rawCachedRead, openaiPrompt)
    const remaining = openaiPrompt - (cachedInputTokens ?? 0)
    cacheCreationTokens = clampSubset(rawCacheWrite, remaining)
    uncachedInputTokens = remaining - (cacheCreationTokens ?? 0)
  } else if (anthropicInput !== undefined) {
    const hasAnthropicSplit = o.cache_read_input_tokens !== undefined || o.cache_creation_input_tokens !== undefined
    if (hasAnthropicSplit) {
      // Anthropic input_tokens 是未缓存输入，与 cache_read/cache_creation 并列
      uncachedInputTokens = anthropicInput
      cachedInputTokens = rawCachedRead
      cacheCreationTokens = rawCacheWrite
    } else {
      // OpenAI Responses API input_tokens 包含 cached_tokens
      cachedInputTokens = clampSubset(rawCachedRead, anthropicInput)
      const remaining = anthropicInput - (cachedInputTokens ?? 0)
      cacheCreationTokens = clampSubset(rawCacheWrite, remaining)
      uncachedInputTokens = remaining - (cacheCreationTokens ?? 0)
    }
  } else {
    cachedInputTokens = rawCachedRead
    cacheCreationTokens = rawCacheWrite
  }

  const reasoningTokens = clampSubset(rawReasoning, rawOutput)
  return buildExtra('http', source, 'turn', {
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens: rawOutput,
    reasoningTokens,
    totalTokens: rawTotal,
  }, costFrom(o.cost_usd ?? o.cost))
}

/**
 * OpenCode CLI `step_finish.part.tokens` 归一化。
 * 对照 T3 `provider-opencode/src/server/usage.ts`：`input` 为未缓存输入，`cache.read/write`
 * 单独列出，`reasoning` 不包含在 `output` 中，因此归一化后 `outputTokens = output + reasoning`。
 */
export function normalizeOpenCodeStepUsage(raw: unknown, source = 'opencode.step_finish.tokens'): AiUsageExtra | undefined {
  const o = obj(raw)
  if (!o) return undefined
  const cache = obj(o.cache)
  const uncachedInputTokens = nonNegInt(o.input)
  const cachedInputTokens = nonNegInt(cache?.read) ?? nonNegInt(o.cacheRead) ?? nonNegInt(o.cache_read)
  const cacheCreationTokens = nonNegInt(cache?.write) ?? nonNegInt(o.cacheWrite) ?? nonNegInt(o.cache_write)
  const rawOutput = nonNegInt(o.output)
  const rawReasoning = nonNegInt(o.reasoning)
  const outputTokens = rawOutput !== undefined || rawReasoning !== undefined
    ? (rawOutput ?? 0) + (rawReasoning ?? 0)
    : undefined
  const reasoningTokens = rawReasoning
  const rawTotal = nonNegInt(o.total)
  return buildExtra('opencode', source, 'turn', {
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
    totalTokens: rawTotal,
  })
}

/**
 * Codex CLI `turn.completed.usage` 归一化。
 * `input_tokens` 已包含 `cached_input_tokens`；`output_tokens` 已包含 `reasoning_output_tokens`。
 */
export function normalizeCodexUsage(raw: unknown, source = 'codex.turn.completed.usage'): AiUsageExtra | undefined {
  const o = obj(raw)
  if (!o) return undefined
  const rawInput = nonNegInt(o.input_tokens) ?? nonNegInt(o.input)
  const rawCached = nonNegInt(o.cached_input_tokens) ?? nonNegInt(o.cachedInputTokens)
  const rawCacheWrite = nonNegInt(o.cache_creation_input_tokens) ?? nonNegInt(o.cache_write_tokens)
  const cachedInputTokens = rawInput !== undefined ? clampSubset(rawCached, rawInput) : rawCached
  const remaining = rawInput !== undefined ? rawInput - (cachedInputTokens ?? 0) : undefined
  const cacheCreationTokens = remaining !== undefined ? clampSubset(rawCacheWrite, remaining) : rawCacheWrite
  const uncachedInputTokens = remaining !== undefined ? remaining - (cacheCreationTokens ?? 0) : undefined
  const rawOutput = nonNegInt(o.output_tokens) ?? nonNegInt(o.output)
  const rawReasoning = nonNegInt(o.reasoning_output_tokens) ?? nonNegInt(o.reasoning_tokens)
  const reasoningTokens = clampSubset(rawReasoning, rawOutput)
  return buildExtra('codex', source, 'turn', {
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens: rawOutput,
    reasoningTokens,
    totalTokens: nonNegInt(o.total_tokens),
  })
}

/**
 * Claude CLI `result.usage` 归一化。
 * Anthropic 语义：`input_tokens` 为未缓存输入，与 `cache_read_input_tokens`/`cache_creation_input_tokens` 并列。
 */
export function normalizeClaudeUsage(raw: unknown, source = 'claude.result.usage'): AiUsageExtra | undefined {
  const o = obj(raw)
  if (!o) return undefined
  const uncachedInputTokens = nonNegInt(o.input_tokens) ?? nonNegInt(o.input)
  const cachedInputTokens = nonNegInt(o.cache_read_input_tokens)
  const cacheCreationTokens = nonNegInt(o.cache_creation_input_tokens)
  const rawOutput = nonNegInt(o.output_tokens) ?? nonNegInt(o.output)
  const rawReasoning = nonNegInt(o.thinking_tokens) ?? nonNegInt(o.reasoning_tokens)
  const reasoningTokens = clampSubset(rawReasoning, rawOutput)
  return buildExtra('claude', source, 'turn', {
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens: rawOutput,
    reasoningTokens,
    totalTokens: nonNegInt(o.total_tokens),
  }, costFrom(o.cost_usd ?? o.total_cost_usd))
}

/**
 * Pi / Oh My Pi CLI `message_end.message.usage` 归一化。
 * 对照 T3 `provider-pi/src/server/usage.ts`：`input` 为未缓存输入，`cacheRead`/`cacheWrite` 并列，
 * `reasoning` 作为输出子集（若 `output` 已知则 clamp 防双加）。
 */
export function normalizePiUsage(
  raw: unknown,
  provider: 'pi' | 'oh-my-pi' = 'pi',
  source = 'pi.message_end.usage',
): AiUsageExtra | undefined {
  const o = obj(raw)
  if (!o) return undefined
  const uncachedInputTokens = nonNegInt(o.input)
  const cachedInputTokens = nonNegInt(o.cacheRead) ?? nonNegInt(o.cache_read)
  const cacheCreationTokens = nonNegInt(o.cacheWrite) ?? nonNegInt(o.cache_write)
  const rawOutput = nonNegInt(o.output)
  const rawReasoning = nonNegInt(o.reasoning)
  const reasoningTokens = clampSubset(rawReasoning, rawOutput)
  const costObj = obj(o.cost)
  return buildExtra(provider, source, 'turn', {
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens: rawOutput,
    reasoningTokens,
    totalTokens: nonNegInt(o.totalTokens) ?? nonNegInt(o.total),
  }, costFrom(costObj?.total ?? o.cost))
}

/**
 * ACP `session/prompt` 返回的 `result.usage` 归一化。
 * 对照 T3 `acpPerTurnPromptUsage`：`inputTokens` 包含 `cachedReadTokens`/`cachedWriteTokens`，
 * `outputTokens` 包含 `thoughtTokens`；子项 clamp 到父项，防上游异常双算。
 */
export function normalizeAcpPromptUsage(
  raw: unknown,
  provider: 'opencode-acp' | 'acp' = 'acp',
  source = 'acp.prompt.usage',
  semantics: 'turn' | 'snapshot' = 'turn',
): AiUsageExtra | undefined {
  const o = obj(raw)
  if (!o) return undefined
  const rawInput = nonNegInt(o.inputTokens) ?? nonNegInt(o.input_tokens) ?? nonNegInt(o.input)
  const rawOutput = nonNegInt(o.outputTokens) ?? nonNegInt(o.output_tokens) ?? nonNegInt(o.output)
  const rawCachedRead = nonNegInt(o.cachedReadTokens) ?? nonNegInt(o.cached_read_tokens)
  const rawCachedWrite = nonNegInt(o.cachedWriteTokens) ?? nonNegInt(o.cached_write_tokens)
  const rawThought = nonNegInt(o.thoughtTokens) ?? nonNegInt(o.thought_tokens) ?? nonNegInt(o.reasoningTokens)
  const rawTotal = nonNegInt(o.totalTokens) ?? nonNegInt(o.total_tokens)

  const cachedInputTokens = rawInput !== undefined ? clampSubset(rawCachedRead, rawInput) : rawCachedRead
  const remaining = rawInput !== undefined ? rawInput - (cachedInputTokens ?? 0) : undefined
  const cacheCreationTokens = remaining !== undefined ? clampSubset(rawCachedWrite, remaining) : rawCachedWrite
  const uncachedInputTokens = remaining !== undefined ? remaining - (cacheCreationTokens ?? 0) : undefined
  const reasoningTokens = clampSubset(rawThought, rawOutput)
  return buildExtra(provider, source, semantics, {
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens: rawOutput,
    reasoningTokens,
    totalTokens: rawTotal,
  })
}

/**
 * ACP `session/update` 的 `usage_update` 上下文窗口占用快照。
 * 绝不累加到历史 token 总量。
 */
export function normalizeAcpContextUpdate(raw: unknown): TokenUsageContextSnapshot | undefined {
  const o = obj(raw)
  if (!o) return undefined
  const used = nonNegInt(o.used)
  if (used === undefined) return undefined
  const size = nonNegInt(o.size)
  return { used, ...(size !== undefined && size > 0 ? { size } : {}) }
}

/** DeepSeek Harness `final.usage` 等通用兜底。 */
export function normalizeDshUsage(raw: unknown, source = 'deepseek-harness.final.usage'): AiUsageExtra | undefined {
  const parsed = normalizeHttpUsage(raw, source)
  if (!parsed) return undefined
  return { ...parsed, provider: 'deepseek-harness', source }
}

/** 合并两条单轮增量（如 OpenCode 多步 `step_finish` 或 Pi 多条 `message_end`）；不双加缓存/推理。 */
export function mergeTokenUsageExtras(
  prev: AiUsageExtra | undefined,
  next: AiUsageExtra | undefined,
): AiUsageExtra | undefined {
  if (!next) return prev
  if (!prev) return next
  const add = (a: number | undefined, b: number | undefined): number | undefined =>
    a !== undefined || b !== undefined ? (a ?? 0) + (b ?? 0) : undefined
  const mergedDetail = withComputedTotal({
    uncachedInputTokens: add(prev.detail.uncachedInputTokens, next.detail.uncachedInputTokens),
    cachedInputTokens: add(prev.detail.cachedInputTokens, next.detail.cachedInputTokens),
    cacheCreationTokens: add(prev.detail.cacheCreationTokens, next.detail.cacheCreationTokens),
    outputTokens: add(prev.detail.outputTokens, next.detail.outputTokens),
    reasoningTokens: add(prev.detail.reasoningTokens, next.detail.reasoningTokens),
  })
  const cost = prev.reportedCostUsd !== undefined || next.reportedCostUsd !== undefined
    ? (prev.reportedCostUsd ?? 0) + (next.reportedCostUsd ?? 0)
    : undefined
  const context = next.context ?? prev.context
  return {
    semantics: next.semantics,
    status: statusOfDetail(mergedDetail),
    provider: next.provider,
    source: next.source,
    detail: mergedDetail,
    ...(context ? { context } : {}),
    ...(cost !== undefined ? { reportedCostUsd: cost } : {}),
  }
}

export function normalizeTokenUsageDetail(raw: unknown): TokenUsageDetail {
  const o = obj(raw)
  if (!o) return {}
  const detail: TokenUsageDetail = {}
  const u = nonNegInt(o.uncachedInputTokens)
  const r = nonNegInt(o.cachedInputTokens)
  const w = nonNegInt(o.cacheCreationTokens)
  const out = nonNegInt(o.outputTokens)
  const reason = clampSubset(nonNegInt(o.reasoningTokens), out)
  const total = nonNegInt(o.totalTokens)
  if (u !== undefined) detail.uncachedInputTokens = u
  if (r !== undefined) detail.cachedInputTokens = r
  if (w !== undefined) detail.cacheCreationTokens = w
  if (out !== undefined) detail.outputTokens = out
  if (reason !== undefined) detail.reasoningTokens = reason
  if (total !== undefined) detail.totalTokens = total
  return withComputedTotal(detail)
}

export function normalizeTokenUsageContext(raw: unknown): TokenUsageContextSnapshot | undefined {
  return normalizeAcpContextUpdate(raw)
}

/** 严格净化并校验一条持久化记录；丢弃正文、凭据等任何未声明字段。 */
export function normalizeTokenUsageRecord(raw: unknown): TokenUsageRecord | null {
  const o = obj(raw)
  if (!o) return null
  const id = cleanId(o.id)
  const libraryId = cleanId(o.libraryId)
  const sessionId = cleanId(o.sessionId)
  const runId = cleanId(o.runId)
  if (!id || !libraryId || !sessionId || !runId) return null
  const origin = typeof o.origin === 'string' && VALID_ORIGINS.has(o.origin as TokenUsageOrigin)
    ? (o.origin as TokenUsageOrigin)
    : null
  const semantics = typeof o.semantics === 'string' && VALID_SEMANTICS.has(o.semantics as TokenUsageSemantics)
    ? (o.semantics as TokenUsageSemantics)
    : null
  const status = typeof o.status === 'string' && VALID_STATUS.has(o.status as TokenUsageStatus)
    ? (o.status as TokenUsageStatus)
    : null
  const provider = typeof o.provider === 'string' && VALID_PROVIDERS.has(o.provider as TokenUsageProvider)
    ? (o.provider as TokenUsageProvider)
    : 'unknown'
  const source = cleanId(o.source, SAFE_SOURCE_MAX) ?? provider
  const timestampMs = nonNegInt(o.timestampMs)
  if (!origin || !semantics || !status || timestampMs === undefined) return null
  const parentSessionId = cleanId(o.parentSessionId)
  const parentRunId = cleanId(o.parentRunId)
  const model = cleanId(o.model, SAFE_MODEL_MAX)
  const tokens = semantics === 'context' ? {} : normalizeTokenUsageDetail(o.tokens)
  const context = normalizeTokenUsageContext(o.context)
  const reportedCostUsd = costFrom(o.reportedCostUsd)
  return {
    id,
    libraryId,
    sessionId,
    runId,
    ...(parentSessionId ? { parentSessionId } : {}),
    ...(parentRunId ? { parentRunId } : {}),
    origin,
    provider,
    source,
    ...(model ? { model } : {}),
    timestampMs,
    semantics,
    status,
    tokens,
    ...(context ? { context } : {}),
    ...(reportedCostUsd !== undefined ? { reportedCostUsd } : {}),
  }
}

export function normalizeTokenUsageStoreSnapshot(raw: unknown): TokenUsageRecord[] {
  const o = obj(raw)
  if (!o || o.version !== TOKEN_USAGE_STORE_VERSION || !Array.isArray(o.records)) return []
  const seen = new Map<string, TokenUsageRecord>()
  for (const item of o.records) {
    const rec = normalizeTokenUsageRecord(item)
    if (!rec) continue
    seen.set(`${rec.libraryId}\0${rec.id}`, rec)
  }
  const all = [...seen.values()].sort((a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id))
  return all.length > TOKEN_USAGE_MAX_RECORDS ? all.slice(all.length - TOKEN_USAGE_MAX_RECORDS) : all
}

export function serializeTokenUsageStoreSnapshot(records: readonly TokenUsageRecord[]): TokenUsageStoreSnapshot {
  const clean = normalizeTokenUsageStoreSnapshot({ version: TOKEN_USAGE_STORE_VERSION, records })
  return { version: TOKEN_USAGE_STORE_VERSION, records: clean }
}

/** 幂等写入/更新：相同 `(libraryId, id)` 覆盖更新，避免重复事件/重放/重启双算。 */
export function upsertTokenUsageRecord(
  records: readonly TokenUsageRecord[],
  incoming: TokenUsageRecord,
): { records: TokenUsageRecord[]; changed: boolean } {
  const clean = normalizeTokenUsageRecord(incoming)
  if (!clean) return { records: [...records], changed: false }
  const key = `${clean.libraryId}\0${clean.id}`
  const next = [...records]
  const idx = next.findIndex(r => `${r.libraryId}\0${r.id}` === key)
  if (idx >= 0) {
    const prev = next[idx]!
    if (
      prev.status === clean.status &&
      prev.semantics === clean.semantics &&
      prev.provider === clean.provider &&
      prev.source === clean.source &&
      prev.model === clean.model &&
      prev.reportedCostUsd === clean.reportedCostUsd &&
      prev.context?.used === clean.context?.used &&
      prev.context?.size === clean.context?.size &&
      prev.tokens.uncachedInputTokens === clean.tokens.uncachedInputTokens &&
      prev.tokens.cachedInputTokens === clean.tokens.cachedInputTokens &&
      prev.tokens.cacheCreationTokens === clean.tokens.cacheCreationTokens &&
      prev.tokens.outputTokens === clean.tokens.outputTokens &&
      prev.tokens.reasoningTokens === clean.tokens.reasoningTokens &&
      prev.tokens.totalTokens === clean.tokens.totalTokens
    ) {
      return { records: next, changed: false }
    }
    // 保留更完整的上下文快照，避免无 context 的终态帧擦除已有上下文占用
    const mergedContext = clean.context ?? prev.context
    next[idx] = { ...clean, ...(mergedContext ? { context: mergedContext } : {}) }
    return { records: next, changed: true }
  }
  next.push(clean)
  if (next.length > TOKEN_USAGE_MAX_RECORDS) {
    next.sort((a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id))
    next.splice(0, next.length - TOKEN_USAGE_MAX_RECORDS)
  }
  return { records: next, changed: true }
}

/** 聚合分项：若某分项从未被任何计入记录报告，则保持 `undefined`（展示「未提供」）。 */
export interface TokenUsageSummaryTotals {
  uncachedInputTokens: number | undefined
  cachedInputTokens: number | undefined
  cacheCreationTokens: number | undefined
  outputTokens: number | undefined
  reasoningTokens: number | undefined
  totalTokens: number | undefined
  inputTokens: number | undefined
  reportedCostUsd: number | undefined
  completeRuns: number
  partialRuns: number
  unavailableRuns: number
  snapshotRuns: number
  /** 仅当 `includesChildren === true` 时为 true */
  includesChildren: boolean
  childRuns: number
}

export interface TokenUsageDayBucket {
  day: string
  totalTokens: number | undefined
  uncachedInputTokens: number | undefined
  cachedInputTokens: number | undefined
  cacheCreationTokens: number | undefined
  outputTokens: number | undefined
  reasoningTokens: number | undefined
  runs: number
  unavailableRuns: number
}

export interface TokenUsageModelBucket {
  key: string
  provider: TokenUsageProvider
  model: string
  runs: number
  unavailableRuns: number
  totals: TokenUsageSummaryTotals
  cacheHitRate: number | null
  tokenShare: number | null
}

export interface TokenUsageAggregation {
  libraryId: string
  windowDays: number | null
  providerFilter: TokenUsageProvider | null
  availableProviders: TokenUsageProvider[]
  /** 全部过滤后记录（含主会话、续聊与子任务，已标记 `includesChildren`） */
  overall: TokenUsageSummaryTotals
  /** 当前会话拆解 */
  session: {
    sessionId: string | null
    self: TokenUsageSummaryTotals
    children: TokenUsageSummaryTotals
    combined: TokenUsageSummaryTotals
    latestContext: TokenUsageContextSnapshot | null
    records: TokenUsageRecord[]
  }
  byDay: TokenUsageDayBucket[]
  byModel: TokenUsageModelBucket[]
  latestContext: TokenUsageContextSnapshot | null
}

interface MutableSum {
  uncachedInputTokens: number | undefined
  cachedInputTokens: number | undefined
  cacheCreationTokens: number | undefined
  outputTokens: number | undefined
  reasoningTokens: number | undefined
  totalTokens: number | undefined
  reportedCostUsd: number | undefined
  completeRuns: number
  partialRuns: number
  unavailableRuns: number
  snapshotRuns: number
  childRuns: number
}

function emptySum(): MutableSum {
  return {
    uncachedInputTokens: undefined,
    cachedInputTokens: undefined,
    cacheCreationTokens: undefined,
    outputTokens: undefined,
    reasoningTokens: undefined,
    totalTokens: undefined,
    reportedCostUsd: undefined,
    completeRuns: 0,
    partialRuns: 0,
    unavailableRuns: 0,
    snapshotRuns: 0,
    childRuns: 0,
  }
}

function addOpt(cur: number | undefined, val: number | undefined): number | undefined {
  if (val === undefined) return cur
  return (cur ?? 0) + val
}

function addRecordToSum(sum: MutableSum, rec: TokenUsageRecord): void {
  if (rec.semantics === 'context') return
  if (rec.origin === 'delegated') sum.childRuns += 1
  if (rec.semantics === 'snapshot') sum.snapshotRuns += 1
  if (rec.status === 'unavailable') {
    sum.unavailableRuns += 1
    return
  }
  if (rec.status === 'complete') sum.completeRuns += 1
  else sum.partialRuns += 1
  const t = rec.tokens
  sum.uncachedInputTokens = addOpt(sum.uncachedInputTokens, t.uncachedInputTokens)
  sum.cachedInputTokens = addOpt(sum.cachedInputTokens, t.cachedInputTokens)
  sum.cacheCreationTokens = addOpt(sum.cacheCreationTokens, t.cacheCreationTokens)
  sum.outputTokens = addOpt(sum.outputTokens, t.outputTokens)
  sum.reasoningTokens = addOpt(sum.reasoningTokens, t.reasoningTokens)
  sum.totalTokens = addOpt(sum.totalTokens, computeDetailTotal(t))
  sum.reportedCostUsd = addOpt(sum.reportedCostUsd, rec.reportedCostUsd)
}

function finalizeSum(sum: MutableSum, includesChildren: boolean): TokenUsageSummaryTotals {
  const inputTokens =
    sum.uncachedInputTokens !== undefined ||
    sum.cachedInputTokens !== undefined ||
    sum.cacheCreationTokens !== undefined
      ? (sum.uncachedInputTokens ?? 0) +
        (sum.cachedInputTokens ?? 0) +
        (sum.cacheCreationTokens ?? 0)
      : undefined
  return {
    uncachedInputTokens: sum.uncachedInputTokens,
    cachedInputTokens: sum.cachedInputTokens,
    cacheCreationTokens: sum.cacheCreationTokens,
    outputTokens: sum.outputTokens,
    reasoningTokens: sum.reasoningTokens,
    totalTokens: sum.totalTokens,
    inputTokens,
    reportedCostUsd: sum.reportedCostUsd,
    completeRuns: sum.completeRuns,
    partialRuns: sum.partialRuns,
    unavailableRuns: sum.unavailableRuns,
    snapshotRuns: sum.snapshotRuns,
    includesChildren,
    childRuns: sum.childRuns,
  }
}

function dayString(timestampMs: number, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      ...(timeZone ? { timeZone } : {}),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(timestampMs))
  } catch {
    const d = new Date(timestampMs)
    const y = d.getUTCFullYear()
    const m = String(d.getUTCMonth() + 1).padStart(2, '0')
    const day = String(d.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }
}

export function aggregateTokenUsage(
  allRecords: readonly TokenUsageRecord[],
  options: {
    libraryId: string
    sessionId?: string | null
    windowDays?: number | null
    providerFilter?: TokenUsageProvider | null
    timeZone?: string
    nowMs?: number
  },
): TokenUsageAggregation {
  const nowMs = options.nowMs ?? Date.now()
  const windowDays = options.windowDays && options.windowDays > 0 ? options.windowDays : null
  const cutoffMs = windowDays !== null ? nowMs - windowDays * 86_400_000 : null

  // 严格按库隔离
  const libRecords = allRecords.filter(r => r.libraryId === options.libraryId)
  const providerSet = new Set<TokenUsageProvider>()
  for (const r of libRecords) providerSet.add(r.provider)
  const availableProviders = [...providerSet].sort()

  const providerFilter = options.providerFilter ?? null
  const scoped = libRecords.filter(r => {
    if (cutoffMs !== null && r.timestampMs < cutoffMs) return false
    if (providerFilter !== null && r.provider !== providerFilter) return false
    return true
  })

  // 全局最新上下文占用（独立通道，只取带 context 的最新记录）
  let latestContext: TokenUsageContextSnapshot | null = null
  let latestContextAt = -1
  for (const r of scoped) {
    if (r.context && r.timestampMs >= latestContextAt) {
      latestContext = r.context
      latestContextAt = r.timestampMs
    }
  }

  // 当前会话拆解（不受时间窗截断，完整展示该会话；但尊重提供商筛选）
  const sessionId = options.sessionId ?? null
  const sessionSelfSum = emptySum()
  const sessionChildSum = emptySum()
  const sessionCombinedSum = emptySum()
  let sessionContext: TokenUsageContextSnapshot | null = null
  let sessionContextAt = -1
  const sessionRecords: TokenUsageRecord[] = []
  if (sessionId !== null && sessionId !== '') {
    for (const r of libRecords) {
      if (providerFilter !== null && r.provider !== providerFilter) continue
      const isSelf = r.sessionId === sessionId && r.origin !== 'delegated'
      const isChild = r.sessionId !== sessionId
        && r.parentSessionId === sessionId
        && (r.origin === 'delegated' || r.origin === 'continuation')
      if (!isSelf && !isChild) continue
      sessionRecords.push(r)
      if (r.context && r.timestampMs >= sessionContextAt) {
        sessionContext = r.context
        sessionContextAt = r.timestampMs
      }
      if (isSelf) addRecordToSum(sessionSelfSum, r)
      else addRecordToSum(sessionChildSum, r)
      addRecordToSum(sessionCombinedSum, r)
    }
    sessionRecords.sort((a, b) => b.timestampMs - a.timestampMs || b.id.localeCompare(a.id))
  }

  // 全局总体 + 按天 + 按模型
  const overallSum = emptySum()
  const dayMap = new Map<string, MutableSum & { runs: number }>()
  const modelMap = new Map<string, { provider: TokenUsageProvider; model: string; sum: MutableSum; runs: number }>()

  for (const r of scoped) {
    addRecordToSum(overallSum, r)
    if (r.semantics === 'context') continue
    const day = dayString(r.timestampMs, options.timeZone)
    let dBucket = dayMap.get(day)
    if (!dBucket) {
      dBucket = { ...emptySum(), runs: 0 }
      dayMap.set(day, dBucket)
    }
    dBucket.runs += 1
    addRecordToSum(dBucket, r)

    const modelName = r.model && r.model !== '' ? r.model : 'unknown'
    const mKey = `${r.provider}\0${modelName}`
    let mBucket = modelMap.get(mKey)
    if (!mBucket) {
      mBucket = { provider: r.provider, model: modelName, sum: emptySum(), runs: 0 }
      modelMap.set(mKey, mBucket)
    }
    mBucket.runs += 1
    addRecordToSum(mBucket.sum, r)
  }

  const overall = finalizeSum(overallSum, overallSum.childRuns > 0)
  const byDay: TokenUsageDayBucket[] = [...dayMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, b]) => ({
      day,
      totalTokens: b.totalTokens,
      uncachedInputTokens: b.uncachedInputTokens,
      cachedInputTokens: b.cachedInputTokens,
      cacheCreationTokens: b.cacheCreationTokens,
      outputTokens: b.outputTokens,
      reasoningTokens: b.reasoningTokens,
      runs: b.runs,
      unavailableRuns: b.unavailableRuns,
    }))

  const grandTotal = overall.totalTokens
  const byModel: TokenUsageModelBucket[] = [...modelMap.entries()]
    .map(([key, b]) => {
      const totals = finalizeSum(b.sum, b.sum.childRuns > 0)
      const cacheHitRate =
        totals.inputTokens !== undefined && totals.inputTokens > 0 && totals.cachedInputTokens !== undefined
          ? totals.cachedInputTokens / totals.inputTokens
          : null
      const tokenShare =
        grandTotal !== undefined && grandTotal > 0 && totals.totalTokens !== undefined
          ? totals.totalTokens / grandTotal
          : null
      return {
        key,
        provider: b.provider,
        model: b.model,
        runs: b.runs,
        unavailableRuns: b.sum.unavailableRuns,
        totals,
        cacheHitRate,
        tokenShare,
      }
    })
    .sort((a, b) => (b.totals.totalTokens ?? -1) - (a.totals.totalTokens ?? -1) || b.runs - a.runs)

  return {
    libraryId: options.libraryId,
    windowDays,
    providerFilter,
    availableProviders,
    overall,
    session: {
      sessionId,
      self: finalizeSum(sessionSelfSum, false),
      children: finalizeSum(sessionChildSum, false),
      combined: finalizeSum(sessionCombinedSum, sessionChildSum.completeRuns + sessionChildSum.partialRuns + sessionChildSum.unavailableRuns > 0),
      latestContext: sessionContext,
      records: sessionRecords,
    },
    byDay,
    byModel,
    latestContext,
  }
}

/**
 * 统一把一次完成（或中断/无 usage）的运行结果转为最小元数据记录。
 * 无上游 usage 时仍记录 `status: 'unavailable'`（绝不伪造 0）。
 */
export function buildTokenUsageRecord(input: {
  id: string
  libraryId: string
  sessionId: string
  runId: string
  parentSessionId?: string
  parentRunId?: string
  origin: TokenUsageOrigin
  provider: TokenUsageProvider
  model?: string
  timestampMs: number
  usage?: AiUsageTokens
}): TokenUsageRecord | null {
  const extra = input.usage?.extra
  const fallbackContext = input.usage?.context ?? extra?.context
  let detail: TokenUsageDetail = {}
  let status: TokenUsageStatus = 'unavailable'
  let semantics: TokenUsageSemantics = 'turn'
  let source = `${input.provider}.none`
  let provider = input.provider
  let reportedCostUsd: number | undefined

  if (extra) {
    detail = withComputedTotal(extra.detail)
    status = extra.status
    semantics = extra.semantics
    source = extra.source
    provider = extra.provider
    reportedCostUsd = extra.reportedCostUsd
  } else if (input.usage?.input !== undefined || input.usage?.output !== undefined) {
    detail = withComputedTotal({
      uncachedInputTokens: input.usage.input,
      outputTokens: input.usage.output,
    })
    status = statusOfDetail(detail)
    source = `${input.provider}.usage`
  } else if (fallbackContext) {
    semantics = 'context'
    status = 'partial'
    source = `${input.provider}.usage_update`
  }

  return normalizeTokenUsageRecord({
    id: input.id,
    libraryId: input.libraryId,
    sessionId: input.sessionId,
    runId: input.runId,
    ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
    ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
    origin: input.origin,
    provider,
    source,
    ...(input.model ? { model: input.model } : {}),
    timestampMs: input.timestampMs,
    semantics,
    status,
    tokens: detail,
    ...(fallbackContext ? { context: fallbackContext } : {}),
    ...(reportedCostUsd !== undefined ? { reportedCostUsd } : {}),
  })
}

export function formatTokenCount(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 1 : 2)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`
  return String(Math.trunc(value))
}

export function formatTokenExact(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—'
  return Math.trunc(value).toLocaleString('en-US')
}

export function formatReportedUsd(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—'
  if (value === 0) return '$0'
  if (value < 0.01) return `$${value.toFixed(4)}`
  return `$${value.toFixed(2)}`
}
