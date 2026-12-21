/**
 * 助手会话的原生提供方续接绑定（纯逻辑、可序列化、零 DOM/凭据）。
 *
 * 绑定只记「本机会话 + 提供方实例 + 库 + 稳定工作目录」对应的 nativeId；
 * 不存 token、cookie、临时 MCP 配置或提示词。scope 任一维不匹配就不复用也不新建。
 */
import type { CliAgentId } from './config.ts'

export const ASSISTANT_NATIVE_BINDINGS_MAX = 12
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
}

export interface AgentNativeSessionRequest {
  libraryId: string
  previous?: AssistantNativeSessionBinding
  /** 真实续接成功时才可替代完整 prompt（当前增量，不带历史） */
  resumePrompt?: { system?: string; user: string }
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
  return { provider, providerInstance, libraryId, cwd, nativeId, updatedAt: safeTime(o.updatedAt) }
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
  let resumePrompt: { system?: string; user: string } | undefined
  if (o.resumePrompt !== undefined) {
    const prompt = objectOf(o.resumePrompt)
    if (!prompt || typeof prompt.user !== 'string' || prompt.user.length > PROMPT_MAX) return null
    if (prompt.system !== undefined && (typeof prompt.system !== 'string' || prompt.system.length > PROMPT_MAX)) return null
    resumePrompt = {
      user: prompt.user,
      ...(prompt.system !== undefined && prompt.system !== '' ? { system: prompt.system } : {}),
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

/**
 * 同一原生线程只能归一个对话：跨所有设备会话按 provider + 实例 + nativeId 精确查找，
 * 多命中取会话 updatedAt 最新（同时间再按 binding.updatedAt/id 稳定），不按库/cwd 放宽。
 */
export function findNativeSessionOwner(
  sessions: readonly NativeSessionOwnerCandidate[] | undefined,
  query: { provider: string; providerInstance: string; nativeId: string },
): string | null {
  if (!Array.isArray(sessions)) return null
  if (!isSafeNativeKey(query.provider) || !isSafeNativeKey(query.providerInstance)) return null
  if (!isSafeNativeSessionId(query.nativeId)) return null
  let owner: { id: string; sessionRank: number; bindingRank: number } | null = null
  for (const raw of sessions) {
    if (!raw || typeof raw.id !== 'string' || raw.id === '') continue
    const sessionRank = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0
    for (const binding of normalizeNativeSessionBindings(raw.nativeSessions)) {
      if (binding.provider !== query.provider) continue
      if (binding.providerInstance !== query.providerInstance) continue
      if (binding.nativeId !== query.nativeId) continue
      if (
        owner === null
        || sessionRank > owner.sessionRank
        || (sessionRank === owner.sessionRank && binding.updatedAt > owner.bindingRank)
        || (sessionRank === owner.sessionRank && binding.updatedAt === owner.bindingRank && raw.id < owner.id)
      ) {
        owner = { id: raw.id, sessionRank, bindingRank: binding.updatedAt }
      }
    }
  }
  return owner?.id ?? null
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
  ownerSessionId: string | null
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
  if (state.ownerSessionId !== null && state.ownerSessionId !== guard.sessionId) return false
  return true
}
