/**
 * 助手会话的原生提供方续接绑定（纯逻辑、可序列化、零 DOM/凭据）。
 *
 * 绑定只记「本机会话 + 提供方实例 + 库 + 稳定工作目录」对应的 nativeId；
 * 不存 token、cookie、临时 MCP 配置或提示词。scope 任一维不匹配就不复用也不新建。
 */
import type { CliAgentId } from './config.ts'

export const ASSISTANT_NATIVE_BINDINGS_MAX = 12
export const ASSISTANT_NATIVE_DELIVERED_MAX = 512
const ID_MAX = 512
const CWD_MAX = 1024
const PROMPT_MAX = 262_144
const DETAIL_MAX = 120
const SAFE_KEY = /^[A-Za-z0-9._:@-]{1,200}$/
const SAFE_NATIVE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,511}$/

export type NativeSessionStatus = 'resumed' | 'created' | 'resume-failed' | 'unsupported'

export interface AssistantNativeSessionBinding {
  provider: string
  providerInstance: string
  libraryId: string
  cwd: string
  nativeId: string
  updatedAt: number
  /** T3 context handoff 等价水位：已向该原生会话交付的本地历史项标识（不存内容/凭据） */
  deliveredItemIds?: string[]
}

export interface AgentNativeSessionRequest {
  libraryId: string
  previous?: AssistantNativeSessionBinding
  /** 真实续接成功时才可替代完整 prompt（当前增量，不带历史；上下文走独立 context 通道） */
  resumePrompt?: { system?: string; user: string; context?: string }
}

export interface AgentNativeSessionOutcome {
  status: NativeSessionStatus
  provider: string
  providerInstance: string
  libraryId: string
  nativeId?: string
  cwd?: string
  detail?: string
}

export interface NativeSessionSupport {
  provider: string
  supportsNew: boolean
  supportsResume: boolean
}

const PROVIDER_BY_AGENT: Record<CliAgentId, string> = {
  opencode: 'opencode-acp',
  codex: 'codex-cli',
  claude: 'claude-cli',
  pi: 'pi-cli',
  'oh-my-pi': 'oh-my-pi-cli',
  'deepseek-harness': 'deepseek-harness-cli',
}

/**
 * 只有已被真实协议证实且已接入的原生能力才返回 true；其余提供方明确标 unsupported，
 * 不猜参数、不发探测模型请求、不读真实会话。
 */
export function nativeSessionSupport(agent: CliAgentId, acp: boolean): NativeSessionSupport {
  if (agent === 'opencode' && acp) {
    return { provider: 'opencode-acp', supportsNew: true, supportsResume: true }
  }
  if (agent === 'opencode') return { provider: 'opencode-cli', supportsNew: true, supportsResume: true }
  if (agent === 'codex') return { provider: 'codex-cli', supportsNew: true, supportsResume: true }
  if (agent === 'claude') return { provider: 'claude-cli', supportsNew: true, supportsResume: true }
  if (agent === 'pi') return { provider: 'pi-cli', supportsNew: true, supportsResume: true }
  if (agent === 'oh-my-pi') return { provider: 'oh-my-pi-cli', supportsNew: true, supportsResume: true }
  if (agent === 'deepseek-harness') return { provider: 'deepseek-harness-cli', supportsNew: true, supportsResume: true }
  return { provider: PROVIDER_BY_AGENT[agent], supportsNew: false, supportsResume: false }
}

export function isSafeNativeKey(value: unknown): value is string {
  return typeof value === 'string' && SAFE_KEY.test(value)
}

/** 原生会话 id：空白/控制字符与 option 形式一律拒绝；当前已知 id 均为 UUID / ses_ / session-。 */
export function isSafeNativeSessionId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= ID_MAX && SAFE_NATIVE_ID.test(value)
}

function safeNativeId(value: unknown): string | null {
  return isSafeNativeSessionId(value) ? value : null
}

function safeCwd(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '' || text.length > CWD_MAX || /[\u0000-\u001f\u007f]/.test(text)) return null
  const absolute = text.startsWith('/') || /^[A-Za-z]:[\\/]/.test(text) || text.startsWith('\\\\')
  return absolute ? text : null
}

function safeTime(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

function objectOf(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
}

export function nativeSessionProviderInstance(agent: CliAgentId, configId: string): string | null {
  const clean = configId.trim()
  if (!isSafeNativeKey(clean)) return null
  const key = `${agent}:${clean}`
  return isSafeNativeKey(key) ? key : null
}

export function nativeSessionWorkspaceScope(input: {
  provider: string
  providerInstance: string
  libraryId: string
}): string | null {
  if (!isSafeNativeKey(input.provider)) return null
  if (!isSafeNativeKey(input.providerInstance)) return null
  if (!isSafeNativeKey(input.libraryId)) return null
  return `${input.provider}\n${input.providerInstance}\n${input.libraryId}`
}

function normalizeDeliveredItemIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string' || !isSafeNativeKey(item) || item.length > 200) continue
    if (seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out.length > ASSISTANT_NATIVE_DELIVERED_MAX
    ? out.slice(out.length - ASSISTANT_NATIVE_DELIVERED_MAX)
    : out
}

export function normalizeNativeSessionBinding(raw: unknown): AssistantNativeSessionBinding | null {
  const o = objectOf(raw)
  if (!o) return null
  const provider = typeof o.provider === 'string' && isSafeNativeKey(o.provider) ? o.provider : null
  const providerInstance = typeof o.providerInstance === 'string' && isSafeNativeKey(o.providerInstance)
    ? o.providerInstance
    : null
  const libraryId = typeof o.libraryId === 'string' && isSafeNativeKey(o.libraryId) ? o.libraryId : null
  const cwd = safeCwd(o.cwd)
  const nativeId = safeNativeId(o.nativeId)
  if (!provider || !providerInstance || !libraryId || !cwd || !nativeId) return null
  const deliveredItemIds = normalizeDeliveredItemIds(o.deliveredItemIds)
  return {
    provider,
    providerInstance,
    libraryId,
    cwd,
    nativeId,
    updatedAt: safeTime(o.updatedAt),
    ...(deliveredItemIds.length > 0 ? { deliveredItemIds } : {}),
  }
}

export function nativeSessionBindingKey(binding: Pick<
  AssistantNativeSessionBinding,
  'provider' | 'providerInstance' | 'libraryId' | 'cwd'
>): string {
  return `${binding.provider}\0${binding.providerInstance}\0${binding.libraryId}\0${binding.cwd}`
}

/** 读路径清洗：坏项丢弃、同 scope 只留最近一条、总数封顶。 */
export function normalizeNativeSessionBindings(raw: unknown): AssistantNativeSessionBinding[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: AssistantNativeSessionBinding[] = []
  const sorted = raw
    .map(normalizeNativeSessionBinding)
    .filter((item): item is AssistantNativeSessionBinding => item !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  for (const binding of sorted) {
    const key = nativeSessionBindingKey(binding)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(binding)
    if (out.length >= ASSISTANT_NATIVE_BINDINGS_MAX) break
  }
  return out
}

export function findNativeSessionBinding(
  bindings: readonly AssistantNativeSessionBinding[] | undefined,
  query: { provider: string; providerInstance: string; libraryId: string; cwd?: string },
): AssistantNativeSessionBinding | null {
  if (!Array.isArray(bindings)) return null
  if (!isSafeNativeKey(query.provider) || !isSafeNativeKey(query.providerInstance) || !isSafeNativeKey(query.libraryId)) {
    return null
  }
  const cwd = query.cwd !== undefined ? safeCwd(query.cwd) : undefined
  if (query.cwd !== undefined && cwd === null) return null
  for (const raw of bindings) {
    const binding = normalizeNativeSessionBinding(raw)
    if (!binding) continue
    if (binding.provider !== query.provider) continue
    if (binding.providerInstance !== query.providerInstance) continue
    if (binding.libraryId !== query.libraryId) continue
    if (cwd !== undefined && binding.cwd !== cwd) continue
    return binding
  }
  return null
}

export function upsertNativeSessionBinding(
  bindings: readonly AssistantNativeSessionBinding[] | undefined,
  binding: AssistantNativeSessionBinding,
): AssistantNativeSessionBinding[] {
  const clean = normalizeNativeSessionBinding(binding)
  if (!clean) return normalizeNativeSessionBindings(bindings)
  const key = nativeSessionBindingKey(clean)
  const rest = normalizeNativeSessionBindings(bindings).filter(item => nativeSessionBindingKey(item) !== key)
  return [clean, ...rest].slice(0, ASSISTANT_NATIVE_BINDINGS_MAX)
}

export function withNativeSessionDeliveredItems(
  binding: AssistantNativeSessionBinding,
  itemIds: readonly string[],
  updatedAt: number,
): AssistantNativeSessionBinding {
  const clean = normalizeNativeSessionBinding(binding)
  if (!clean) return binding
  const merged = normalizeDeliveredItemIds([
    ...(clean.deliveredItemIds ?? []),
    ...itemIds,
  ])
  return {
    ...clean,
    updatedAt: Math.max(0, Math.floor(updatedAt)),
    ...(merged.length > 0 ? { deliveredItemIds: merged } : {}),
  }
}

export function normalizeAgentNativeSessionRequest(raw: unknown): AgentNativeSessionRequest | null {
  const o = objectOf(raw)
  if (!o) return null
  const libraryId = typeof o.libraryId === 'string' && isSafeNativeKey(o.libraryId) ? o.libraryId : null
  if (!libraryId) return null
  let previous: AssistantNativeSessionBinding | undefined
  if (o.previous !== undefined) {
    const parsed = normalizeNativeSessionBinding(o.previous)
    if (!parsed) return null
    previous = parsed
  }
  let resumePrompt: { system?: string; user: string; context?: string } | undefined
  if (o.resumePrompt !== undefined) {
    const prompt = objectOf(o.resumePrompt)
    if (!prompt || typeof prompt.user !== 'string' || prompt.user.length > PROMPT_MAX) return null
    if (prompt.system !== undefined && (typeof prompt.system !== 'string' || prompt.system.length > PROMPT_MAX)) return null
    if (prompt.context !== undefined && (typeof prompt.context !== 'string' || prompt.context.length > PROMPT_MAX)) return null
    resumePrompt = {
      user: prompt.user,
      ...(prompt.system !== undefined && prompt.system !== '' ? { system: prompt.system } : {}),
      ...(prompt.context !== undefined && prompt.context !== '' ? { context: prompt.context } : {}),
    }
  }
  return { libraryId, ...(previous ? { previous } : {}), ...(resumePrompt ? { resumePrompt } : {}) }
}

export function normalizeAgentNativeSessionOutcome(raw: unknown): AgentNativeSessionOutcome | null {
  const o = objectOf(raw)
  if (!o) return null
  const status = o.status
  if (status !== 'resumed' && status !== 'created' && status !== 'resume-failed' && status !== 'unsupported') return null
  const provider = typeof o.provider === 'string' && isSafeNativeKey(o.provider) ? o.provider : null
  const libraryId = typeof o.libraryId === 'string' && isSafeNativeKey(o.libraryId) ? o.libraryId : null
  if (!provider || !libraryId) return null
  const providerInstanceRaw = o.providerInstance
  const providerInstance = typeof providerInstanceRaw === 'string'
    && (providerInstanceRaw === '' || isSafeNativeKey(providerInstanceRaw))
    ? providerInstanceRaw
    : null
  if (providerInstance === null) return null
  const nativeId = o.nativeId !== undefined ? safeNativeId(o.nativeId) : undefined
  if (o.nativeId !== undefined && nativeId === null) return null
  let cwd: string | undefined
  if (o.cwd !== undefined) {
    const parsed = safeCwd(o.cwd)
    if (!parsed) return null
    cwd = parsed
  }
  let detail: string | undefined
  if (o.detail !== undefined) {
    if (typeof o.detail !== 'string' || o.detail.length > DETAIL_MAX || !/^[A-Za-z0-9._:-]+$/.test(o.detail)) return null
    detail = o.detail
  }
  if ((status === 'resumed' || status === 'created') && (!nativeId || !cwd || providerInstance === '')) return null
  return {
    status,
    provider,
    providerInstance,
    libraryId,
    ...(nativeId ? { nativeId } : {}),
    ...(cwd ? { cwd } : {}),
    ...(detail ? { detail } : {}),
  }
}

/** 设备态会话里的原生线程归属候选（与 T3 findOwner 同键：provider + 实例 + nativeId）。 */
export interface NativeSessionOwnerCandidate {
  id: string
  updatedAt?: number
  nativeSessions?: readonly AssistantNativeSessionBinding[]
}

export type NativeSessionOwnership =
  | { kind: 'none' }
  | { kind: 'unique'; sessionId: string }
  | { kind: 'ambiguous'; sessionIds: string[] }

/**
 * 同一原生线程只能归一个对话：跨设备会话按 provider + 实例 + nativeId 精确查找。
 * 不按可变的会话 updatedAt 把旧绑定判给其中一个对话；命中多个对话即归属歧义。
 */
export function nativeSessionOwnership(
  sessions: readonly NativeSessionOwnerCandidate[] | undefined,
  query: { provider: string; providerInstance: string; nativeId: string },
): NativeSessionOwnership {
  if (!Array.isArray(sessions)) return { kind: 'none' }
  if (!isSafeNativeKey(query.provider) || !isSafeNativeKey(query.providerInstance)) return { kind: 'none' }
  if (!isSafeNativeSessionId(query.nativeId)) return { kind: 'none' }
  const owners = new Set<string>()
  for (const raw of sessions) {
    if (!raw || typeof raw.id !== 'string' || raw.id === '') continue
    for (const binding of normalizeNativeSessionBindings(raw.nativeSessions)) {
      if (binding.provider !== query.provider) continue
      if (binding.providerInstance !== query.providerInstance) continue
      if (binding.nativeId !== query.nativeId) continue
      owners.add(raw.id)
    }
  }
  if (owners.size === 0) return { kind: 'none' }
  if (owners.size === 1) return { kind: 'unique', sessionId: [...owners][0]! }
  return { kind: 'ambiguous', sessionIds: [...owners].sort() }
}

/** 发出 resume 前的归属判定：只允许无归属或唯一归属为当前对话；他对话/歧义都阻断续接。 */
export function nativeResumeOwnership(
  sessions: readonly NativeSessionOwnerCandidate[] | undefined,
  input: { selfSessionId: string; provider: string; providerInstance: string; nativeId: string },
): 'own' | 'none' | 'conflict' | 'ambiguous' {
  const ownership = nativeSessionOwnership(sessions, input)
  if (ownership.kind === 'ambiguous') return 'ambiguous'
  if (ownership.kind === 'unique') return ownership.sessionId === input.selfSessionId ? 'own' : 'conflict'
  return 'none'
}

/** 仅唯一命中时返回归属会话 id；缺失或歧义都返回 null，不能用 updatedAt 消歧。 */
export function findNativeSessionOwner(
  sessions: readonly NativeSessionOwnerCandidate[] | undefined,
  query: { provider: string; providerInstance: string; nativeId: string },
): string | null {
  const ownership = nativeSessionOwnership(sessions, query)
  return ownership.kind === 'unique' ? ownership.sessionId : null
}

/** 异步完成写回原生绑定前的发送时归属（对应 T3 writeIfProviderThreadOwner 的 session/run/instance 守卫）。 */
export interface NativeOutcomeWriteGuard {
  sessionId: string
  runId: string
  provider: string
  providerInstance: string
  targetKey: string
}

export interface NativeOutcomeWriteState {
  sessionExists: boolean
  closed: boolean
  currentRunId: string | null
  currentTargetKey: string | null
  currentProvider: string | null
  currentProviderInstance: string | null
  /** 拥有该原生线程的会话 id 列表；0=无归属，1=唯一，>1=归属歧义 */
  ownerSessionIds: readonly string[]
}

export function canWriteNativeOutcome(
  guard: NativeOutcomeWriteGuard,
  state: NativeOutcomeWriteState,
): boolean {
  if (guard.sessionId === '' || guard.runId === '' || guard.targetKey === '') return false
  if (!state.sessionExists || state.closed) return false
  if (state.currentRunId !== guard.runId) return false
  if (state.currentTargetKey !== guard.targetKey) return false
  if (state.currentProvider !== guard.provider) return false
  if (state.currentProviderInstance !== guard.providerInstance) return false
  if (state.ownerSessionIds.length > 1) return false
  if (state.ownerSessionIds.length === 1 && state.ownerSessionIds[0] !== guard.sessionId) return false
  return true
}

/**
 * 一次成功回复的 native 元数据结算。
 * `missing` 只表示响应根本没有 session 字段（旧主进程/未接通该能力），必须保留正文成功结果、
 * 不写绑定、不推进交付水位；有 session 但归属/形状/状态不合法仍按 `rejected` 拒绝。
 */
export type NativeSessionOutcomeApply =
  | { kind: 'missing' }
  | { kind: 'accepted'; binding: AssistantNativeSessionBinding | null }
  | { kind: 'rejected' }

export function applyNativeSessionOutcome(input: {
  raw: unknown
  guard: NativeOutcomeWriteGuard
  state: NativeOutcomeWriteState
  expected: { provider: string; providerInstance: string; libraryId: string }
  previous: AssistantNativeSessionBinding | null
  deliveredItemIds?: readonly string[]
  injectedSubagentKeys?: readonly string[]
  updatedAt: number
}): NativeSessionOutcomeApply {
  if (input.raw === undefined) return { kind: 'missing' }
  const outcome = normalizeAgentNativeSessionOutcome(input.raw)
  if (!outcome) return { kind: 'rejected' }
  if (!canWriteNativeOutcome(input.guard, input.state)) return { kind: 'rejected' }
  if (outcome.provider !== input.expected.provider) return { kind: 'rejected' }
  if (outcome.providerInstance !== input.expected.providerInstance) return { kind: 'rejected' }
  if (outcome.libraryId !== input.expected.libraryId) return { kind: 'rejected' }
  // 提供方真实 initialize 不支持续接：首轮可正常新建（不写绑定、不冒充续接）；旧绑定不能装作不支持后静默新建
  if (outcome.status === 'unsupported') {
    return input.previous === null ? { kind: 'accepted', binding: null } : { kind: 'rejected' }
  }
  if (input.previous !== null) {
    if (outcome.status !== 'resumed' || outcome.nativeId !== input.previous.nativeId) {
      return { kind: 'rejected' }
    }
    // 同一原生会话只能在原 provider 实例+库+工作目录下续接，不能让回执把绑定挪到别的目录。
    if (outcome.cwd !== input.previous.cwd) return { kind: 'rejected' }
  } else if (outcome.status !== 'created') {
    return { kind: 'rejected' }
  }
  if (!outcome.nativeId || !outcome.cwd) return { kind: 'rejected' }
  const base: AssistantNativeSessionBinding = {
    provider: outcome.provider,
    providerInstance: outcome.providerInstance,
    libraryId: outcome.libraryId,
    cwd: outcome.cwd,
    nativeId: outcome.nativeId,
    updatedAt: input.updatedAt,
    ...(input.previous?.deliveredItemIds?.length
      ? { deliveredItemIds: [...input.previous.deliveredItemIds] }
      : {}),
  }
  const keys = [...new Set([
    ...(input.deliveredItemIds ?? []),
    ...(input.injectedSubagentKeys ?? []),
  ])]
  const binding = keys.length > 0
    ? withNativeSessionDeliveredItems(base, keys, input.updatedAt)
    : base
  return { kind: 'accepted', binding }
}
