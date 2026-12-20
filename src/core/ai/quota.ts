/**
 * **AI 额度读取的纯形状与判据**（无 IO、无 DOM、主进程与渲染层共用）。
 *
 * ## 读不到就不给数字
 *
 * 每个快照要么带真实窗口（percent + reset time），要么明说不可用；`unavailable`
 * 与 `windows` 互斥（归一化时强制清空 windows）。没有「占位 0%」这种会骗人的中间态。
 *
 * ## 防串号
 *
 * 快照的账户身份由 `quotaAccountKey` 归一（邮箱 / 工作区 / 凭据指纹）。UI 每次读取
 * 整份替换、不跨账户合并窗口；主进程在读取前后核对账户身份（`account-changed`）。
 */
import type { MsgId } from '../infra/msg.ts'

export type QuotaWindowKind = 'session' | 'weekly' | 'monthly' | 'other'

export interface QuotaWindow {
  id: string
  kind: QuotaWindowKind
  /** 模型作用域名称（如 Claude 的 model_scoped display_name），仅作数据展示 */
  scope?: string
  /** 已用百分比 0..100 */
  usedPercent: number
  /** ISO 时间（UTC）；缺失即未提供，不估算 */
  resetsAt?: string
  windowDurationMins?: number
}

export type QuotaUnavailableReason =
  | 'unsupported'
  | 'probeFailed'
  | 'not-logged-in'
  | 'account-changed'

export type QuotaUnavailableCode =
  | 'http-provider'
  | 'agent-unsupported'
  | 'no-bridge'
  | 'not-installed'
  | 'spawn-failed'
  | 'timeout'
  | 'process-exited'
  | 'bad-response'
  | 'config-request'
  | 'network'
  | 'auth'
  | 'codex-api-key'
  | 'codex-custom-route'
  | 'claude-no-subscription'
  | 'opencode-no-go'
  | 'no-credentials'
  | 'unexpected'

export interface QuotaUnavailable {
  reason: QuotaUnavailableReason
  code?: QuotaUnavailableCode
}

export interface QuotaAccount {
  email?: string
  plan?: string
  workspaceId?: string
  label?: string
}

export interface QuotaSnapshot {
  checkedAt: string
  windows: QuotaWindow[]
  unavailable?: QuotaUnavailable
  account?: QuotaAccount
  /** 不透明凭据指纹（哈希，不含原文）；用于账户切换判定 */
  credentialFingerprint?: string
}

export interface QuotaReadRequest {
  configId: string
  agent?: string
  command?: string
}

const WINDOW_KINDS: readonly QuotaWindowKind[] = ['session', 'weekly', 'monthly', 'other']
const UNAVAILABLE_REASONS: readonly QuotaUnavailableReason[] = [
  'unsupported',
  'probeFailed',
  'not-logged-in',
  'account-changed',
]
const UNAVAILABLE_CODES: readonly QuotaUnavailableCode[] = [
  'http-provider',
  'agent-unsupported',
  'no-bridge',
  'not-installed',
  'spawn-failed',
  'timeout',
  'process-exited',
  'bad-response',
  'config-request',
  'network',
  'auth',
  'codex-api-key',
  'codex-custom-route',
  'claude-no-subscription',
  'opencode-no-go',
  'no-credentials',
  'unexpected',
]
const MAX_WINDOWS = 16

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function trimmedString(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return s === '' ? undefined : s.slice(0, max)
}

function finiteNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

export function clampQuotaPercent(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v * 10) / 10))
}

export function isoFromEpochSeconds(v: unknown): string | undefined {
  const n = finiteNumber(v)
  if (n === undefined || n <= 0) return undefined
  const d = new Date(n * 1000)
  return Number.isFinite(d.getTime()) ? d.toISOString() : undefined
}

function isoFromDateString(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.trim() === '') return undefined
  const ms = Date.parse(v)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}

function windowKindOf(v: unknown): QuotaWindowKind | undefined {
  return typeof v === 'string' && (WINDOW_KINDS as readonly string[]).includes(v)
    ? (v as QuotaWindowKind)
    : undefined
}

const KIND_ORDER: Record<QuotaWindowKind, number> = { session: 0, weekly: 1, monthly: 2, other: 3 }

export function sortQuotaWindows(windows: readonly QuotaWindow[]): QuotaWindow[] {
  return [...windows].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.id.localeCompare(b.id))
}

export function makeUnavailableQuota(
  checkedAt: string,
  reason: QuotaUnavailableReason,
  code?: QuotaUnavailableCode,
): QuotaSnapshot {
  return {
    checkedAt,
    windows: [],
    unavailable: { reason, ...(code ? { code } : {}) },
  }
}

/** 只保留真正可用的窗口字段；坏值丢弃而不是补 0。 */
function cleanWindow(raw: unknown): QuotaWindow | null {
  if (!isObject(raw)) return null
  const id = trimmedString(raw.id, 64)
  const kind = windowKindOf(raw.kind)
  const used = finiteNumber(raw.usedPercent)
  if (!id || !kind || used === undefined) return null
  const scope = trimmedString(raw.scope, 80)
  const resetsAt = isoFromDateString(raw.resetsAt)
  const duration = finiteNumber(raw.windowDurationMins)
  const windowDurationMins =
    duration !== undefined && duration > 0 ? Math.min(Math.round(duration), 60 * 24 * 366) : undefined
  return {
    id,
    kind,
    ...(scope ? { scope } : {}),
    usedPercent: clampQuotaPercent(used),
    ...(resetsAt ? { resetsAt } : {}),
    ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
  }
}

export function normalizeQuotaSnapshot(raw: unknown): QuotaSnapshot | null {
  if (!isObject(raw)) return null
  const checkedAt = isoFromDateString(raw.checkedAt)
  if (!checkedAt) return null
  const unavailableRaw = isObject(raw.unavailable) ? raw.unavailable : null
  const reason =
    typeof unavailableRaw?.reason === 'string' &&
    (UNAVAILABLE_REASONS as readonly string[]).includes(unavailableRaw.reason)
      ? (unavailableRaw.reason as QuotaUnavailableReason)
      : undefined
  const code =
    typeof unavailableRaw?.code === 'string' &&
    (UNAVAILABLE_CODES as readonly string[]).includes(unavailableRaw.code)
      ? (unavailableRaw.code as QuotaUnavailableCode)
      : undefined
  const unavailable: QuotaUnavailable | undefined =
    unavailableRaw === null
      ? undefined
      : { reason: reason ?? 'probeFailed', ...(code ? { code } : {}) }

  const windows: QuotaWindow[] = []
  if (!unavailable && Array.isArray(raw.windows)) {
    const seen = new Set<string>()
    for (const entry of raw.windows) {
      if (windows.length >= MAX_WINDOWS) break
      const cleaned = cleanWindow(entry)
      if (!cleaned || seen.has(cleaned.id)) continue
      seen.add(cleaned.id)
      windows.push(cleaned)
    }
  }
  const accountRaw = isObject(raw.account) ? raw.account : null
  const account: QuotaAccount | undefined = accountRaw
    ? (() => {
        const email = trimmedString(accountRaw.email, 200)
        const plan = trimmedString(accountRaw.plan, 80)
        const workspaceId = trimmedString(accountRaw.workspaceId, 200)
        const label = trimmedString(accountRaw.label, 80)
        return email || plan || workspaceId || label
          ? {
              ...(email ? { email } : {}),
              ...(plan ? { plan } : {}),
              ...(workspaceId ? { workspaceId } : {}),
              ...(label ? { label } : {}),
            }
          : undefined
      })()
    : undefined
  const fingerprintRaw = trimmedString(raw.credentialFingerprint, 128)
  const credentialFingerprint =
    fingerprintRaw && /^[A-Za-z0-9._:-]{1,128}$/.test(fingerprintRaw) ? fingerprintRaw : undefined
  return {
    checkedAt,
    windows: sortQuotaWindows(windows),
    ...(unavailable ? { unavailable } : {}),
    ...(account ? { account } : {}),
    ...(credentialFingerprint ? { credentialFingerprint } : {}),
  }
}

/** 归一后的账户身份；完全没有任何身份线索时返回 null。 */
export function quotaAccountKey(snapshot: QuotaSnapshot): string | null {
  const parts: string[] = []
  const email = snapshot.account?.email?.trim().toLowerCase()
  if (email) parts.push(`email:${email}`)
  const workspace = snapshot.account?.workspaceId?.trim()
  if (workspace) parts.push(`workspace:${workspace}`)
  if (snapshot.credentialFingerprint) parts.push(`cred:${snapshot.credentialFingerprint}`)
  return parts.length > 0 ? parts.join('|') : null
}

export function quotaAccountsDiffer(a: QuotaSnapshot, b: QuotaSnapshot): boolean {
  const left = quotaAccountKey(a)
  const right = quotaAccountKey(b)
  return left !== null && right !== null && left !== right
}

function modelScopeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

/** 模型作用域窗口只在当前模型命中该作用域时展示；普通账户级窗口始终保留。 */
export function filterQuotaWindowsForModel(
  snapshot: QuotaSnapshot,
  model: string | null | undefined,
): QuotaSnapshot {
  const hasScoped = snapshot.windows.some((window) => window.scope !== undefined)
  if (!hasScoped) return snapshot
  const modelToken = modelScopeToken(model ?? '')
  const windows = snapshot.windows.filter((window) => {
    if (window.scope === undefined) return true
    const scopeToken = modelScopeToken(window.scope)
    return scopeToken !== '' && modelToken.includes(scopeToken)
  })
  return windows.length === snapshot.windows.length ? snapshot : { ...snapshot, windows }
}

/** 邮箱类账户文本的确定性遮蔽（保留 @ . - _ 分隔，其余字符按原文长度换字母）。 */
const MASK_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
export function maskQuotaEmail(value: string): string {
  if (typeof value !== 'string' || value === '') return ''
  let state = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    state ^= value.charCodeAt(index)
    state = Math.imul(state, 0x01000193)
  }
  const next = (): string => {
    state = Math.imul(state ^ (state >>> 13), 0x85ebca6b)
    state = Math.imul(state ^ (state >>> 16), 0xc2b2ae35)
    return MASK_ALPHABET[Math.abs(state) % MASK_ALPHABET.length] ?? 'x'
  }
  return Array.from(value, (char) =>
    char === '@' || char === '.' || char === '-' || char === '_' ? char : next(),
  ).join('')
}

const NOTICE_BY_REASON: Record<QuotaUnavailableReason, MsgId> = {
  unsupported: 'ui.ai.quota.notice.unsupported',
  probeFailed: 'ui.ai.quota.notice.probeFailed',
  'not-logged-in': 'ui.ai.quota.notice.notLoggedIn',
  'account-changed': 'ui.ai.quota.notice.accountChanged',
}

const NOTICE_BY_CODE: Partial<Record<QuotaUnavailableCode, MsgId>> = {
  'http-provider': 'ui.ai.quota.notice.http',
  'agent-unsupported': 'ui.ai.quota.notice.agentUnsupported',
  'no-bridge': 'ui.ai.quota.notice.desktopOnly',
  'not-installed': 'ui.ai.quota.notice.notInstalled',
  'timeout': 'ui.ai.quota.notice.timeout',
  'network': 'ui.ai.quota.notice.network',
  'auth': 'ui.ai.quota.notice.auth',
  'codex-api-key': 'ui.ai.quota.notice.codexApiKey',
  'codex-custom-route': 'ui.ai.quota.notice.codexCustomRoute',
  'claude-no-subscription': 'ui.ai.quota.notice.claudeNoSubscription',
  'opencode-no-go': 'ui.ai.quota.notice.opencodeNoGo',
  'no-credentials': 'ui.ai.quota.notice.notLoggedIn',
}

/** 卡片要显示的说明；有真实窗口时返回 null。 */
export function quotaNoticeMsgId(snapshot: QuotaSnapshot): MsgId | null {
  if (snapshot.unavailable) {
    const code = snapshot.unavailable.code
    if (code && NOTICE_BY_CODE[code]) return NOTICE_BY_CODE[code]!
    return NOTICE_BY_REASON[snapshot.unavailable.reason]
  }
  return snapshot.windows.length === 0 ? 'ui.ai.quota.notice.empty' : null
}

export type QuotaShortNoticeState =
  | 'no-subscription'
  | 'unsupported'
  | 'error'
  | 'not-logged-in'
  | 'account-changed'
  | 'empty'

export interface QuotaShortNotice {
  state: QuotaShortNoticeState
  msgId: MsgId
}

/** 助手额度弹窗的短提示：加载独立由调用方画，其余按无订阅/不支持/错误分类。 */
export function quotaShortNotice(snapshot: QuotaSnapshot): QuotaShortNotice | null {
  if (snapshot.unavailable) {
    const { reason, code } = snapshot.unavailable
    if (reason === 'unsupported') {
      return code === 'claude-no-subscription' || code === 'opencode-no-go'
        ? { state: 'no-subscription', msgId: 'ui.ai.assistant.quota.noSubscription' }
        : { state: 'unsupported', msgId: 'ui.ai.assistant.quota.unsupported' }
    }
    if (reason === 'not-logged-in') {
      return { state: 'not-logged-in', msgId: 'ui.ai.assistant.quota.notLoggedIn' }
    }
    if (reason === 'account-changed') {
      return { state: 'account-changed', msgId: 'ui.ai.assistant.quota.accountChanged' }
    }
    return { state: 'error', msgId: 'ui.ai.assistant.quota.error' }
  }
  return snapshot.windows.length === 0
    ? { state: 'empty', msgId: 'ui.ai.assistant.quota.empty' }
    : null
}

export interface QuotaPeriod {
  unit: 'minutes' | 'hours' | 'days'
  value: number
}

/** 周期从实际窗口长度推出（不猜）；没有长度时退回 kind。 */
export function quotaPeriodOf(window: QuotaWindow): QuotaPeriod | { kind: QuotaWindowKind } {
  const mins = window.windowDurationMins
  if (mins !== undefined && Number.isFinite(mins) && mins > 0) {
    if (mins % 1440 === 0) return { unit: 'days', value: mins / 1440 }
    if (mins % 60 === 0) return { unit: 'hours', value: mins / 60 }
    return { unit: 'minutes', value: Math.round(mins) }
  }
  return { kind: window.kind }
}

export interface QuotaDurationParts {
  days: number
  hours: number
  minutes: number
}

export function quotaDurationParts(ms: number): QuotaDurationParts {
  const remaining = Math.max(0, ms)
  const days = Math.floor(remaining / 86_400_000)
  const hours = Math.floor((remaining % 86_400_000) / 3_600_000)
  const minutes = Math.floor((remaining % 3_600_000) / 60_000)
  return { days, hours, minutes }
}

export type QuotaResetCountdown =
  | { kind: 'now' }
  | { kind: 'soon' }
  | { kind: 'in'; ms: number }

export function quotaResetCountdown(resetsAt: string | undefined, nowMs: number): QuotaResetCountdown | null {
  if (resetsAt === undefined) return null
  const at = Date.parse(resetsAt)
  if (!Number.isFinite(at)) return null
  if (at <= nowMs) return { kind: 'now' }
  if (at - nowMs < 60_000) return { kind: 'soon' }
  return { kind: 'in', ms: at - nowMs }
}

/* ------------------------------------------------------------ Codex */

export interface CodexQuotaInput {
  checkedAt: string
  response: unknown
  account?: {
    email?: string
    planType?: string
    workspaceId?: string
    credentialFingerprint?: string
  }
}

function codexPlanName(planType: unknown): string | undefined {
  const raw = trimmedString(planType, 64)
  if (!raw) return undefined
  switch (raw) {
    case 'free':
      return 'Free'
    case 'go':
      return 'Go'
    case 'plus':
      return 'Plus'
    case 'pro':
      return 'Pro'
    case 'prolite':
      return 'Pro 100'
    case 'promax':
      return 'Pro 500'
    case 'team':
    case 'business':
    case 'self_serve_business_usage_based':
      return 'Business'
    case 'enterprise':
    case 'ent26':
      return 'Enterprise'
    case 'edu':
    case 'edu_plus':
    case 'edu_pro':
      return 'Edu'
    case 'unknown':
      return undefined
    default:
      return raw
  }
}

const CODEX_SESSION_MINS = 5 * 60
const CODEX_WEEK_MINS = 7 * 24 * 60
const CODEX_MONTH_MINS = 30 * 24 * 60

function codexWindowKind(minutes: number): QuotaWindowKind {
  if (minutes >= CODEX_MONTH_MINS) return 'monthly'
  if (minutes >= CODEX_WEEK_MINS) return 'weekly'
  return 'session'
}

function codexRateLimitWindows(snapshot: Record<string, unknown>): QuotaWindow[] {
  const limitId = trimmedString(snapshot.limitId, 64)
  // Model-specific limits are not the account's main allowance.
  if (limitId && limitId !== 'codex') return []
  const planType = trimmedString(snapshot.planType, 64)
  const isMonthlyPlan = planType === 'free' || planType === 'go'
  const positions: readonly [string, unknown, number][] = [
    ['primary', snapshot.primary, isMonthlyPlan ? CODEX_MONTH_MINS : CODEX_SESSION_MINS],
    ['secondary', snapshot.secondary, CODEX_WEEK_MINS],
  ]
  const windows: QuotaWindow[] = []
  for (const [id, raw, fallbackMins] of positions) {
    if (!isObject(raw)) continue
    const used = finiteNumber(raw.usedPercent)
    if (used === undefined) continue
    const durationRaw = finiteNumber(raw.windowDurationMins)
    const duration =
      durationRaw !== undefined && durationRaw > 0 ? Math.round(durationRaw) : fallbackMins
    const resetsAt = isoFromEpochSeconds(raw.resetsAt)
    windows.push({
      id,
      kind: codexWindowKind(duration),
      usedPercent: clampQuotaPercent(used),
      windowDurationMins: duration,
      ...(resetsAt ? { resetsAt } : {}),
    })
  }
  const individual = snapshot.individualLimit
  if (isObject(individual)) {
    const remaining = finiteNumber(individual.remainingPercent)
    if (remaining !== undefined) {
      const resetsAt = isoFromEpochSeconds(individual.resetsAt)
      windows.push({
        id: 'individual',
        kind: 'monthly',
        usedPercent: clampQuotaPercent(100 - remaining),
        ...(resetsAt ? { resetsAt } : {}),
      })
    }
  }
  return windows
}

/** `account/rateLimits/read` 的响应 → 额度快照（只映射真实字段）。 */
export function codexQuotaFromRateLimits(input: CodexQuotaInput): QuotaSnapshot {
  const response = isObject(input.response) ? input.response : null
  if (!response) return makeUnavailableQuota(input.checkedAt, 'probeFailed', 'bad-response')
  const byLimit = isObject(response.rateLimitsByLimitId) ? response.rateLimitsByLimitId : null
  const codexLimit =
    byLimit && isObject(byLimit.codex)
      ? byLimit.codex
      : isObject(response.rateLimits)
        ? response.rateLimits
        : null
  if (!codexLimit) return makeUnavailableQuota(input.checkedAt, 'probeFailed', 'bad-response')
  const planType = trimmedString(codexLimit.planType, 64) ?? trimmedString(input.account?.planType, 64)
  const email = trimmedString(input.account?.email, 200)
  const workspaceId =
    trimmedString(response.accountId, 200) ?? trimmedString(input.account?.workspaceId, 200)
  const plan = codexPlanName(planType)
  const fingerprint = trimmedString(input.account?.credentialFingerprint, 128)
  const windows = sortQuotaWindows(codexRateLimitWindows(codexLimit))
  return {
    checkedAt: input.checkedAt,
    windows,
    ...(email || plan || workspaceId
      ? { account: { ...(email ? { email } : {}), ...(plan ? { plan } : {}), ...(workspaceId ? { workspaceId } : {}) } }
      : {}),
    ...(fingerprint ? { credentialFingerprint: fingerprint } : {}),
  }
}

/** Codex 配置是否走原生 OpenAI 配额路由（API key / 自定义网关不读订阅额度）。 */
export function codexRoutesSpendNativeQuota(accountResponse: unknown, config: unknown): boolean {
  if (!isObject(accountResponse)) return false
  if (accountResponse.requiresOpenaiAuth !== true) return false
  const account = isObject(accountResponse.account) ? accountResponse.account : null
  if (!account || account.type === 'apiKey') return false
  if (!isObject(config)) return false
  const route = codexRouteBaseUrl(config)
  if (route === undefined) return false
  if (route === null) return true
  try {
    const url = new URL(route)
    return url.protocol === 'https:' && (url.hostname === 'api.openai.com' || url.hostname === 'chatgpt.com')
  } catch {
    return false
  }
}

function codexRouteBaseUrl(config: Record<string, unknown>): string | null | undefined {
  const modelProvider = trimmedString(config.model_provider, 64)
  const providerId = modelProvider ?? 'openai'
  if (providerId === 'openai') {
    const base = trimmedString(config.openai_base_url, 512)
    return base ?? null
  }
  const providers = isObject(config.model_providers) ? config.model_providers : null
  if (!providers) return undefined
  const provider = isObject(providers[providerId]) ? providers[providerId] : null
  if (!provider) return undefined
  const base = trimmedString(provider.base_url, 512)
  return base ?? null
}

/* ------------------------------------------------------------ Claude */

function claudePlanName(subscriptionType: unknown): string | undefined {
  const raw = trimmedString(subscriptionType, 64)
  if (!raw) return undefined
  const normalized = raw.toLowerCase().replace(/[\s_-]+/g, '')
  switch (normalized) {
    case 'claudemaxsubscription':
    case 'claudemax5xsubscription':
    case 'max':
    case 'maxplan':
    case 'max5':
      return 'Max'
    case 'claudemax20xsubscription':
    case 'max20':
      return 'Ultra'
    case 'claudeenterprisesubscription':
    case 'enterprise':
      return 'Enterprise'
    case 'claudeteamsubscription':
    case 'team':
      return 'Team'
    case 'claudeprosubscription':
    case 'pro':
      return 'Pro'
    case 'claudefreesubscription':
    case 'free':
      return 'Free'
    default:
      return raw
  }
}

function spendPercentOf(rateLimits: Record<string, unknown>): number | undefined {
  const spend = isObject(rateLimits.spend) ? rateLimits.spend : null
  if (spend && spend.enabled === true) {
    const used = isObject(spend.used) ? spend.used : null
    const limit = isObject(spend.limit) ? spend.limit : null
    const amount = finiteNumber(used?.amount_minor)
    const cap = finiteNumber(limit?.amount_minor)
    const currency = trimmedString(used?.currency, 16)
    const capCurrency = trimmedString(limit?.currency, 16)
    const exponent = finiteNumber(used?.exponent)
    if (
      amount !== undefined &&
      cap !== undefined &&
      currency !== undefined &&
      currency === capCurrency &&
      exponent !== undefined &&
      exponent === finiteNumber(limit?.exponent) &&
      amount >= 0 &&
      cap > 0
    ) {
      return clampQuotaPercent((amount / cap) * 100)
    }
  }
  const extra = isObject(rateLimits.extra_usage) ? rateLimits.extra_usage : null
  if (extra && extra.is_enabled === true) {
    const used = finiteNumber(extra.used_credits)
    const limit = finiteNumber(extra.monthly_limit)
    if (used !== undefined && limit !== undefined && used >= 0 && limit > 0) {
      return clampQuotaPercent((used / limit) * 100)
    }
    const utilization = finiteNumber(extra.utilization)
    if (utilization !== undefined && utilization >= 0) return clampQuotaPercent(utilization)
  }
  return undefined
}

export interface ClaudeQuotaInput {
  checkedAt: string
  usage: unknown
  account?: unknown
  credentialFingerprint?: string
}

/** Claude `get_usage` 的响应 → 额度快照；没有订阅额度时明确报不支持。 */
export function claudeQuotaFromUsage(input: ClaudeQuotaInput): QuotaSnapshot {
  const usage = isObject(input.usage) ? input.usage : null
  if (!usage) return makeUnavailableQuota(input.checkedAt, 'probeFailed', 'bad-response')
  if (usage.rate_limits_available !== true) {
    return makeUnavailableQuota(input.checkedAt, 'unsupported', 'claude-no-subscription')
  }
  const rateLimits = isObject(usage.rate_limits) ? usage.rate_limits : null
  if (!rateLimits) return makeUnavailableQuota(input.checkedAt, 'probeFailed', 'bad-response')
  const windows: QuotaWindow[] = []
  const addWindow = (
    id: string,
    kind: QuotaWindowKind,
    value: unknown,
    resetsAtValue: unknown,
    mins: number | undefined,
    scope?: string,
  ): void => {
    const utilization = finiteNumber(value)
    if (utilization === undefined) return
    const resetsAt = isoFromDateString(resetsAtValue)
    windows.push({
      id,
      kind,
      ...(scope ? { scope } : {}),
      usedPercent: clampQuotaPercent(utilization),
      ...(resetsAt ? { resetsAt } : {}),
      ...(mins !== undefined ? { windowDurationMins: mins } : {}),
    })
  }
  const fiveHour = isObject(rateLimits.five_hour) ? rateLimits.five_hour : null
  if (fiveHour) addWindow('five_hour', 'session', fiveHour.utilization, fiveHour.resets_at, 5 * 60)
  const sevenDay = isObject(rateLimits.seven_day) ? rateLimits.seven_day : null
  if (sevenDay) addWindow('seven_day', 'weekly', sevenDay.utilization, sevenDay.resets_at, 7 * 24 * 60)
  const scoped = Array.isArray(rateLimits.model_scoped) ? rateLimits.model_scoped : []
  const seenIds = new Set(windows.map((w) => w.id))
  for (const raw of scoped) {
    if (!isObject(raw)) continue
    const displayName = trimmedString(raw.display_name, 80)
    if (!displayName) continue
    const token = displayName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    const baseId = `seven_day_${token || 'scoped'}`
    let id = baseId
    let suffix = 2
    while (seenIds.has(id)) id = `${baseId}_${suffix++}`
    const before = windows.length
    addWindow(id, 'weekly', raw.utilization, raw.resets_at, 7 * 24 * 60, displayName)
    if (windows.length > before) seenIds.add(id)
  }
  const spendPercent = spendPercentOf(rateLimits)
  if (spendPercent !== undefined) {
    windows.push({ id: 'monthly_spend', kind: 'monthly', usedPercent: spendPercent })
  }

  const initAccount = isObject(input.account) ? input.account : null
  const email = trimmedString(initAccount?.email, 200)
  const plan = claudePlanName(initAccount?.subscriptionType ?? usage.subscription_type)
  const fingerprint = trimmedString(input.credentialFingerprint, 128)
  return {
    checkedAt: input.checkedAt,
    windows: sortQuotaWindows(windows),
    ...(email || plan ? { account: { ...(email ? { email } : {}), ...(plan ? { plan } : {}) } } : {}),
    ...(fingerprint ? { credentialFingerprint: fingerprint } : {}),
  }
}

/* ------------------------------------------------------------ OpenCode Go */

export interface OpenCodeQuotaInput {
  checkedAt: string
  body: unknown
  credentialFingerprint?: string
}

/** OpenCode Go `/zen/go/v1/usage` 的响应 → 额度快照。 */
export function openCodeQuotaFromUsage(input: OpenCodeQuotaInput): QuotaSnapshot {
  const body = isObject(input.body) ? input.body : null
  const usage = body && isObject(body.usage) ? body.usage : null
  if (!usage) return makeUnavailableQuota(input.checkedAt, 'probeFailed', 'bad-response')
  const windows: QuotaWindow[] = []
  const add = (
    field: 'rolling' | 'weekly' | 'monthly',
    id: string,
    kind: QuotaWindowKind,
    mins: number | undefined,
  ): void => {
    const raw = isObject(usage[field]) ? usage[field] : null
    if (!raw) return
    const percent = finiteNumber(raw.percent)
    if (percent === undefined) return
    const resets = raw.resetsAt
    const resetsAt =
      typeof resets === 'number' && Number.isFinite(resets) && resets > 0
        ? new Date(resets).toISOString()
        : isoFromDateString(resets)
    windows.push({
      id,
      kind,
      usedPercent: clampQuotaPercent(percent),
      ...(resetsAt ? { resetsAt } : {}),
      ...(mins !== undefined ? { windowDurationMins: mins } : {}),
    })
  }
  add('rolling', 'go_rolling', 'session', 5 * 60)
  add('weekly', 'go_weekly', 'weekly', 7 * 24 * 60)
  add('monthly', 'go_monthly', 'monthly', undefined)
  if (windows.length === 0) return makeUnavailableQuota(input.checkedAt, 'probeFailed', 'bad-response')
  const fingerprint = trimmedString(input.credentialFingerprint, 128)
  return {
    checkedAt: input.checkedAt,
    windows: sortQuotaWindows(windows),
    ...(fingerprint ? { credentialFingerprint: fingerprint } : {}),
  }
}

/* ------------------------------------------------------------ 账户身份提示 */

/** Codex `auth.json` 中不随 token 刷新而变的账户提示（只出不透明 id，不碰 token 原文）。 */
export function codexAuthAccountHint(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(parsed)) return null
  const tokens = isObject(parsed.tokens) ? parsed.tokens : null
  const accountId = trimmedString(tokens?.account_id, 200)
  if (accountId) return accountId
  const ownerId = trimmedString(tokens?.login_owner_id, 200)
  if (ownerId) return ownerId
  return null
}
