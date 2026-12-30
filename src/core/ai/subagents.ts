/**
 * 子代理（provider 原生 subagent）的统一形状：父子关联由各提供方可证实事件给出，
 * 只有真实正文事件才填 text，只有状态时保持空正文，绝不伪造回答。
 * 纯逻辑、零 DOM；流式状态与历史落盘共用同一份清洗与合并判据。
 */
import type { MsgId } from '../infra/msg.ts'
import { derivedId } from '../model/ids.ts'
import { normalizeAiPlan, sameAiPlan, type AiPlan } from './plan.ts'
import {
  isSafeNativeKey,
  isSafeNativeSessionId,
  normalizeNativeSessionBinding,
  type AssistantNativeSessionBinding,
} from './native-sessions.ts'

export type AiSubagentStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'unreported'

export interface AiSubagentInfo {
  /** 提供方原生子会话/子任务 id（稳定去重键） */
  id: string
  /** 提供方给出的标题/描述/路径；没有则缺省，不拿提示词或正文冒充 */
  name?: string
  status: AiSubagentStatus
  model?: string
  plan?: AiPlan
  /** 子代理真实回复正文（流式累计或最终结果）；只有状态时为空串 */
  text: string
  error?: string
  /** 原任务原文（工具参数或提供方给出的任务描述） */
  task?: string
  /** 真实子会话 id（与展示 id 可能不同：例如工具侧 id 完成前已建行） */
  childSessionId?: string
  /** 触发该子代理的父工具调用 id（供工作记录/面板去重与任务回溯） */
  toolId?: string
  /** 提供方与实例标识（仅真实路由给出时） */
  provider?: string
  providerInstance?: string
  /** 经主进程校验的原生子会话绑定（旧记录/未验证时缺省） */
  nativeSession?: AssistantNativeSessionBinding
  /** 独立起止时刻（毫秒）；旧数据缺省，不拿父轮时间冒充 */
  startedAt?: number
  completedAt?: number
}

export interface AiSubagentEvent {
  type: 'subagent'
  id: string
  name?: string
  status?: AiSubagentStatus
  model?: string
  /** null explicitly clears the current snapshot. */
  plan?: AiPlan | null
  /** Only an explicit new task lifecycle may reopen a terminal record. */
  restart?: true
  /** 子代理正文增量（追加到已累计正文） */
  delta?: string
  /** 子代理最终/权威正文（替换已累计正文，避免流式与最终重复拼接） */
  text?: string
  error?: string
  task?: string
  childSessionId?: string
  toolId?: string
  provider?: string
  providerInstance?: string
}

export const AI_STREAM_SUBAGENTS_MAX = 16
export const AI_SUBAGENT_TEXT_MAX = 50_000
export const AI_SUBAGENT_TASK_MAX = 20_000
export const AI_SUBAGENT_NAME_MAX = 120
const AI_SUBAGENT_MODEL_MAX = 160
const AI_SUBAGENT_ID_MAX = 120
const AI_SUBAGENT_ERROR_MAX = 2_000

const SUBAGENT_STATUSES: readonly AiSubagentStatus[] = ['running', 'completed', 'failed', 'cancelled', 'unreported']

export function isAiSubagentStatus(value: unknown): value is AiSubagentStatus {
  return typeof value === 'string' && (SUBAGENT_STATUSES as readonly string[]).includes(value)
}

function clipText(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(0, max) + '…'
}

function finiteTime(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined
}

function safeProvider(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return isSafeNativeKey(trimmed) ? trimmed : undefined
}

function safeChildSessionId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return isSafeNativeSessionId(trimmed) ? trimmed : undefined
}

export function normalizeAiToolId(value: unknown, redact?: (text: string) => string): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  if (id === '') return undefined
  if (id.length <= 120 && !/[\u0000-\u001f\u007f]/.test(id) && (!redact || redact(id) === id)) return id
  // 截取前缀或复用脱敏占位会合并不同调用；审批占位仍需由真实工具接管。
  return (id.startsWith('approval:') ? 'approval:' : 'tool:') + derivedId('ai-tool', id)
}

/** 正文清洗：保留换行/制表与空白（不折叠），只去 ANSI 与控制字符并封顶。 */
export function sanitizeSubagentText(value: unknown, max = AI_SUBAGENT_TEXT_MAX): string {
  if (typeof value !== 'string' || value === '') return ''
  const clean = value
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
  return clipText(clean, max)
}

function sanitizeSubagentLabel(value: unknown): string {
  if (typeof value !== 'string') return ''
  return clipText(value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim(), AI_SUBAGENT_NAME_MAX)
}

function sanitizeSubagentModel(value: unknown): string {
  if (typeof value !== 'string') return ''
  return clipText(value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim(), AI_SUBAGENT_MODEL_MAX)
}

export function normalizeAiSubagent(raw: unknown): AiSubagentInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (typeof o.id !== 'string' || o.id.trim() === '') return null
  const id = clipText(o.id.trim(), AI_SUBAGENT_ID_MAX)
  const name = sanitizeSubagentLabel(o.name)
  const status = isAiSubagentStatus(o.status) ? o.status : 'running'
  const model = sanitizeSubagentModel(o.model)
  const plan = normalizeAiPlan(o.plan)
  const text = sanitizeSubagentText(o.text)
  const error = sanitizeSubagentText(o.error, AI_SUBAGENT_ERROR_MAX).trim()
  const task = sanitizeSubagentText(o.task, AI_SUBAGENT_TASK_MAX).trim()
  const childSessionId = safeChildSessionId(o.childSessionId)
  const toolId = normalizeAiToolId(o.toolId)
  const provider = safeProvider(o.provider)
  const providerInstance = safeProvider(o.providerInstance)
  const nativeSession = normalizeNativeSessionBinding(o.nativeSession) ?? undefined
  const startedAt = finiteTime(o.startedAt)
  const completedAt = finiteTime(o.completedAt)
  return {
    id,
    ...(name !== '' ? { name } : {}),
    status,
    ...(model !== '' ? { model } : {}),
    ...(plan ? { plan } : {}),
    text,
    ...(error !== '' ? { error } : {}),
    ...(task !== '' ? { task } : {}),
    ...(childSessionId !== undefined ? { childSessionId } : {}),
    ...(toolId !== undefined ? { toolId } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(providerInstance !== undefined ? { providerInstance } : {}),
    ...(nativeSession ? { nativeSession } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(completedAt !== undefined ? { completedAt } : {}),
  }
}

export function normalizeAiSubagents(raw: unknown): AiSubagentInfo[] {
  if (!Array.isArray(raw)) return []
  const out: AiSubagentInfo[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const next = normalizeAiSubagent(item)
    if (!next || seen.has(next.id)) continue
    seen.add(next.id)
    out.push(next)
    if (out.length >= AI_STREAM_SUBAGENTS_MAX) break
  }
  return out
}

/** Seal only still-running children when their parent lifecycle ends. */
export function settleRunningAiSubagents(
  list: readonly AiSubagentInfo[],
  status: Exclude<AiSubagentStatus, 'running'>,
  at?: number,
): AiSubagentInfo[] {
  let changed = false
  const settled = list.map(item => {
    if (item.status !== 'running') return item
    changed = true
    return {
      ...item,
      status,
      ...(at !== undefined && item.completedAt === undefined ? { completedAt: at } : {}),
    }
  })
  return changed ? settled : list as AiSubagentInfo[]
}

/** 规范化事件；非法 id / 空事件返回 null（未知子代理事件不得透传）。 */
export function normalizeAiSubagentEvent(raw: unknown): AiSubagentEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (typeof o.id !== 'string' || o.id.trim() === '') return null
  const id = clipText(o.id.trim(), AI_SUBAGENT_ID_MAX)
  const name = sanitizeSubagentLabel(o.name)
  const status = isAiSubagentStatus(o.status) ? o.status : undefined
  const model = sanitizeSubagentModel(o.model)
  const plan = o.plan === null ? null : normalizeAiPlan(o.plan)
  const restart = o.restart === true ? true : undefined
  const delta = sanitizeSubagentText(o.delta)
  const text = sanitizeSubagentText(o.text)
  const error = sanitizeSubagentText(o.error, AI_SUBAGENT_ERROR_MAX).trim()
  const task = sanitizeSubagentText(o.task, AI_SUBAGENT_TASK_MAX).trim()
  const childSessionId = safeChildSessionId(o.childSessionId)
  const toolId = normalizeAiToolId(o.toolId)
  const provider = safeProvider(o.provider)
  const providerInstance = safeProvider(o.providerInstance)
  if (
    name === '' && status === undefined && delta === '' && text === '' && error === ''
    && task === '' && childSessionId === undefined && toolId === undefined
    && provider === undefined && providerInstance === undefined
    && model === '' && plan === undefined && restart === undefined
  ) return null
  return {
    type: 'subagent',
    id,
    ...(name !== '' ? { name } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(model !== '' ? { model } : {}),
    ...(plan !== undefined ? { plan } : {}),
    ...(restart ? { restart } : {}),
    ...(delta !== '' ? { delta } : {}),
    ...(text !== '' ? { text } : {}),
    ...(error !== '' ? { error } : {}),
    ...(task !== '' ? { task } : {}),
    ...(childSessionId !== undefined ? { childSessionId } : {}),
    ...(toolId !== undefined ? { toolId } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(providerInstance !== undefined ? { providerInstance } : {}),
  }
}

/** 合并一条子代理事件：同 id 就地更新（去重），超上限忽略新 id。 */
export function applyAiSubagentEvent(
  list: readonly AiSubagentInfo[],
  event: AiSubagentEvent,
): AiSubagentInfo[] {
  const normalized = normalizeAiSubagentEvent(event)
  if (!normalized) return list as AiSubagentInfo[]
  const finalText = normalized.text ?? ''
  const textDelta = normalized.delta ?? ''
  const errorText = normalized.error ?? ''
  const index = list.findIndex(item => item.id === normalized.id)
  if (index < 0) {
    if (list.length >= AI_STREAM_SUBAGENTS_MAX) return list as AiSubagentInfo[]
    const created: AiSubagentInfo = {
      id: normalized.id,
      ...(normalized.name ? { name: normalized.name } : {}),
      status: normalized.status ?? 'running',
      ...(normalized.model ? { model: normalized.model } : {}),
      ...(normalized.plan ? { plan: normalized.plan } : {}),
      text: finalText !== ''
        ? finalText
        : textDelta !== ''
          ? clipText(textDelta, AI_SUBAGENT_TEXT_MAX)
          : '',
      ...(errorText !== '' ? { error: errorText } : {}),
      ...(normalized.task !== undefined ? { task: normalized.task } : {}),
      ...(normalized.childSessionId !== undefined ? { childSessionId: normalized.childSessionId } : {}),
      ...(normalized.toolId !== undefined ? { toolId: normalized.toolId } : {}),
      ...(normalized.provider !== undefined ? { provider: normalized.provider } : {}),
      ...(normalized.providerInstance !== undefined ? { providerInstance: normalized.providerInstance } : {}),
    }
    return [...list, created]
  }
  const stored = list[index]!
  if (stored.status !== 'running' && !normalized.restart) {
    // A wait snapshot may deliver the first result after a child turn already ended.
    const result = stored.status === normalized.status && stored.status === 'completed' && !stored.text && finalText
    const failure = stored.status === normalized.status && stored.status === 'failed' && !stored.error && errorText
    if (!result && !failure) return list as AiSubagentInfo[]
    const enriched = list.slice()
    enriched[index] = result ? { ...stored, text: result } : { ...stored, error: errorText }
    return enriched
  }
  const prev: AiSubagentInfo = normalized.restart === true
    ? {
      ...stored, status: 'running', text: '', plan: undefined, error: undefined,
      model: undefined, task: undefined, toolId: undefined, startedAt: undefined, completedAt: undefined,
    }
    : stored
  const nextStatus = normalized.restart ? 'running' : normalized.status ?? prev.status
  const name = normalized.name ?? prev.name
  let text = prev.text
  if (finalText !== '') {
    // 最终正文按权威值替换，避免流式累计与最终结果重复拼接
    text = finalText
  } else if (textDelta !== '') {
    text = clipText(text + textDelta, AI_SUBAGENT_TEXT_MAX)
  }
  const nextError = errorText !== '' ? errorText : prev.error
  const nextModel = normalized.model ?? prev.model
  const nextPlan = normalized.plan === null ? undefined : normalized.plan ?? prev.plan
  const nextTask = normalized.task ?? prev.task
  const nextChildSessionId = normalized.childSessionId ?? prev.childSessionId
  const nextToolId = normalized.toolId ?? prev.toolId
  const nextProvider = normalized.provider ?? prev.provider
  const nextProviderInstance = normalized.providerInstance ?? prev.providerInstance
  const next: AiSubagentInfo = {
    id: prev.id,
    ...(name ? { name } : {}),
    status: nextStatus,
    ...(nextModel !== undefined ? { model: nextModel } : {}),
    ...(nextPlan !== undefined ? { plan: nextPlan } : {}),
    text,
    ...(nextError ? { error: nextError } : {}),
    ...(nextTask !== undefined ? { task: nextTask } : {}),
    ...(nextChildSessionId !== undefined ? { childSessionId: nextChildSessionId } : {}),
    ...(nextToolId !== undefined ? { toolId: nextToolId } : {}),
    ...(nextProvider !== undefined ? { provider: nextProvider } : {}),
    ...(nextProviderInstance !== undefined ? { providerInstance: nextProviderInstance } : {}),
    ...(prev.nativeSession ? { nativeSession: prev.nativeSession } : {}),
    ...(prev.startedAt !== undefined ? { startedAt: prev.startedAt } : {}),
    ...(prev.completedAt !== undefined ? { completedAt: prev.completedAt } : {}),
  }
  const baseline = stored
  if (
    next.status === baseline.status
    && next.name === baseline.name
    && next.model === baseline.model
    && sameAiPlan(next.plan, baseline.plan)
    && next.text === baseline.text
    && next.error === baseline.error
    && next.task === baseline.task
    && next.childSessionId === baseline.childSessionId
    && next.toolId === baseline.toolId
    && next.provider === baseline.provider
    && next.providerInstance === baseline.providerInstance
    && next.startedAt === baseline.startedAt
    && next.completedAt === baseline.completedAt
  ) return list as AiSubagentInfo[]
  const out = [...list]
  out[index] = next
  return out
}

/** 子代理在界面上的状态文案键（走字典）。 */
export function aiSubagentStatusKey(status: AiSubagentStatus): MsgId {
  switch (status) {
    case 'running': return 'ui.ai.subagent.status.running'
    case 'completed': return 'ui.ai.subagent.status.completed'
    case 'failed': return 'ui.ai.subagent.status.failed'
    case 'cancelled': return 'ui.ai.subagent.status.cancelled'
    case 'unreported': return 'ui.ai.subagent.status.unreported'
  }
}
