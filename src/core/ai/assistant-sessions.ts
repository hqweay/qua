/**
 * 助手多会话的**设备态数据模型**（纯逻辑、可序列化、零 DOM）。
 *
 * 归属：会话是「这台机器上我问过什么」的本地工作上下文，跟着设备走（`prefs.assistantSessions`
 * → `qua.device` / localStorage），不进库内容、不参与同步、不落模型密钥：`selectedModel`
 * 只存 `configId:model` 的选择值，凭据仍只在系统钥匙串里按 configId 读取。
 *
 * 形状兜底：设备状态永远可打开，坏会话/坏字段逐项丢弃或回落，不因一格坏数据让助手打不开。
 * 运行中的 phase（生成中/审阅/提交）与待审阅差异不持久化：重启后仅恢复消息、材料、附件、草稿、
 * 模型/权限/思考选择，并以输入态继续；已提交回执不跨重启重放。
 */
import type { BatchScope } from './batch.ts'
import {
  ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES, ASSISTANT_ATTACHMENT_MAX_CHARS, ASSISTANT_ATTACHMENT_MAX_FILES,
  assistantImageMime, attachmentPlaceholderOf, attachmentTextPreview,
  type AssistantAttachment, type AssistantAttachmentKind,
} from './assistant-attachments.ts'
import { normalizeAssistantPermissionMode, type AssistantPermissionMode } from './assistant-permission.ts'
import type { AssistantMaterialRef } from './assistant-material.ts'
import { normalizeAssistantQuotes, type AssistantQuote } from './assistant-quotes.ts'
import { normalizeAssistantSteers, type AssistantSteerRecord } from './assistant-queue.ts'
import {
  AI_STREAM_REASONING_MAX, AI_STREAM_TOOLS_MAX, AI_TOOL_FIELD_MAX,
  sanitizeToolText, type AiToolInfo, type AiToolStatus,
} from './stream.ts'
import { normalizePersistedAiQuestionCards, type AiQuestionCard } from './question.ts'
import { normalizeAiOutputSpeed, type AiOutputSpeed } from './output-speed.ts'
import {
  normalizeNativeSessionBindings, type AssistantNativeSessionBinding,
} from './native-sessions.ts'
import {
  assistantEndpointAgentKey, assistantModelEndpointValue,
  normalizeAssistantContextHandoffNotice, normalizeAssistantModelEndpoint,
  normalizeAssistantModelSwitchNotice,
  type AssistantContextHandoffNotice, type AssistantModelEndpoint, type AssistantModelSwitchNotice,
} from './assistant-model-memory.ts'
import { normalizeAiSubagents, type AiSubagentInfo } from './subagents.ts'

export const ASSISTANT_SESSION_MAX = 50
export const ASSISTANT_SESSION_DRAFT_MAX = 20000
export const ASSISTANT_SESSION_MESSAGE_MAX = 200
const TITLE_MAX = 80
const SOURCE_MAX = 64
const PREVIEW_MAX = 96

export interface AssistantSessionSource {
  id: string
  text: string
  name?: string
}

export interface AssistantSessionMention {
  id: string
  kind: 'page' | 'block'
  name: string
}

/** Self-contained attachment metadata snapshotted with the sent message. */
export interface AssistantSessionMessageAttachment {
  id: string
  name: string
  kind: AssistantAttachmentKind
  size: number
  placeholder: string
  /** Optional short excerpt for text-like attachments (not persisted for images). */
  preview?: string
  mime?: string
  dataUrl?: string
}

export interface AssistantSessionMessage {
  question: string
  text: string
  /** 该轮模型运行的 runId（仅供迟到子代理结果归属原轮，旧数据缺省） */
  runId?: string
  sources: AssistantSessionSource[]
  mentions?: AssistantSessionMention[]
  attachments?: AssistantSessionMessageAttachment[]
  /** 模型真实给出的思考过程（没有则缺省，不补造） */
  reasoning?: string
  /** 本轮模型真实模型名（用于子代理面板等历史展示；旧会话缺省不补造） */
  model?: string
  /** 该轮实际成功使用的提供方实例与模型端点（旧会话缺省，用于从最后成功轮恢复） */
  usedEndpoint?: AssistantModelEndpoint
  /** 同提供方切模型的可见提示（只记在本轮成功落定后；旧会话缺省） */
  modelSwitch?: AssistantModelSwitchNotice
  /** 跨提供方/Agent 实际上下文交接的可见提示（与 modelSwitch 至多一个；旧会话缺省） */
  contextHandoff?: AssistantContextHandoffNotice
  /** 本轮真实工具调用摘要（名称/参数/状态/输出摘要/耗时） */
  tools?: AiToolInfo[]
  /** 本轮提供方原生子代理的真实进度与回复（只有状态时无正文） */
  subagents?: AiSubagentInfo[]
  /** 发送时原库 id（旧会话缺省不推断；跨库交接/子代理上下文均据此隔离） */
  libraryId?: string
  /** 本轮真实耗时（毫秒）；旧会话缺省 */
  workMs?: number
  /** 用户消息真实发送时刻（毫秒）；旧会话缺省 */
  askedAt?: number
  /** 助手消息真实落定时刻（毫秒）；旧会话缺省 */
  answeredAt?: number
  /** 本轮输出 tokens/s 统计（提供商真实用量 + 首输出后耗时）；旧会话/缺用量时缺省 */
  outputSpeed?: AiOutputSpeed
  /** 本轮 AI 向用户提问的卡片（可选；旧会话缺省，读路径清洗非法项、pending 归一为过期只读） */
  questions?: AiQuestionCard[]
  /** 随该条用户消息发送的引用原文（可选；旧会话缺省不补写） */
  quotes?: AssistantQuote[]
  /** 同一轮内引导过的用户消息与中断记录（可选；旧会话缺省不补写） */
  steers?: AssistantSteerRecord[]
  /** 重启恢复的中断轮次：未知结果不算成功，正文留空且不送模型上下文 */
  interrupted?: true
}

export type AssistantSessionMaterials =
  | { kind: 'page'; pageId: string; name: string; scope: BatchScope; refs?: AssistantMaterialRef[] }
  | { kind: 'explicit'; scope: BatchScope; refs?: AssistantMaterialRef[] }

export type AssistantChildThreadSource = 'delegated' | 'native' | 'tool'
export type AssistantChildThreadMode = 'native' | 'local'
export type AssistantChildThreadStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'

/** 子智能体独立续聊的元信息（随设备态会话持久化，不含凭据）。 */
export interface AssistantChildThreadMeta {
  parentSessionId: string
  libraryId: string
  source: AssistantChildThreadSource
  /** 面板行稳定键（`<source>:<id>`） */
  sourceKey: string
  /** 稳定子任务 id（委派为 taskId，原生/工具为 provider/tool id） */
  sourceId: string
  /** 委派任务 taskId（仅 source === 'delegated'） */
  taskId?: string
  /** 委派任务稳定的 childSessionId（仅 source === 'delegated'） */
  childSessionId?: string
  /** 已验证且无冲突的原生子会话 id（未验证/本地续聊不填） */
  nativeId?: string
  /** native = 真实原生续接；local = 带原任务和结果的本地继续对话 */
  mode: AssistantChildThreadMode
  task?: string
  initialResult?: string
  initialError?: string
  initialStatus?: AssistantChildThreadStatus
  /** 原任务权限上限：缺省按只读保守封顶，绝不升权 */
  permissionCap?: 'read' | 'write'
  proposalCap?: boolean
  model?: string
  provider?: string
  providerInstance?: string
  startedAt?: number
  completedAt?: number
}

export interface AssistantSessionRecord {
  id: string
  /** 用户重命名后的标题；空串＝按首条问题 / 草稿 / 材料名回退 */
  title: string
  createdAt: number
  updatedAt: number
  draft: string
  messages: AssistantSessionMessage[]
  materials: AssistantSessionMaterials
  attachments: AssistantAttachment[]
  /** `configId:model`；空串＝跟随设备默认 */
  selectedModel: string
  /** 显式选定的 Agent 提供方实例（`cli:<id>` / `acp:<instanceId>`）；空串＝沿用模型配置 */
  selectedAgent?: string
  /** 该 Agent 的原生模式意图（仅真实声明的模式）；空串/缺省＝跟随 Agent 当前模式 */
  selectedAgentMode?: string
  permission: AssistantPermissionMode
  reasoningTarget: string
  reasoningSelected: string
  /** 收藏标记（可选；缺省＝未收藏，旧会话数据不用补字段） */
  favorite?: boolean
  /** 待发引用（可选；缺省＝无，旧会话数据不用补字段） */
  quotes?: AssistantQuote[]
  /** 最近一次成功实际使用的提供方实例与模型（只在成功轮后写；旧数据缺省时首次成功再固定） */
  lastUsed?: AssistantModelEndpoint
  /** 原生提供方续接绑定（设备态；按 provider 实例+库+稳定工作目录隔离，不含凭据） */
  nativeSessions?: AssistantNativeSessionBinding[]
  /** 在途轮次标记（设备态；发出前落盘，正常结算时清除，重启按接受态恢复） */
  pendingRun?: AssistantPendingRun
  /** 若为子智能体独立续聊会话，记录其父会话、来源与续接方式；普通主会话缺省 */
  childThread?: AssistantChildThreadMeta
}

export interface AssistantPendingRun {
  runId: string
  question: string
  askedAt: number
  /** 是否收到过提供方真实输出事件/提问（仅此才算已接受） */
  accepted: boolean
  /** 发送时所在库 id；中断恢复写回历史时沿用，不从当前库推断 */
  libraryId?: string
  /** 发送时的实例/目标守卫快照 */
  targetKey?: string
  provider?: string
  providerInstance?: string
}

/** 新轮次消息统一创建入口：libraryId 必传（发送时原库），缺省不能靠调用方手填。 */
export function createAssistantSessionTurnMessage(
  input: Omit<AssistantSessionMessage, 'libraryId'> & { libraryId: string },
): AssistantSessionMessage {
  const { libraryId: raw, ...message } = input
  const libraryId = raw.trim().slice(0, 200)
  return { ...message, ...(libraryId !== '' ? { libraryId } : {}) }
}

export interface AssistantSessionsState {
  activeId: string | null
  sessions: AssistantSessionRecord[]
}

export function defaultAssistantSessions(): AssistantSessionsState {
  return { activeId: null, sessions: [] }
}

const ATTACHMENT_KINDS: readonly AssistantAttachmentKind[] = ['text', 'markdown', 'csv', 'json', 'image']
const IMAGE_DATA_URL_MAX = Math.ceil(ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES / 3) * 4 + 128

function rawObject(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
}

function finiteTime(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function normalizeScope(raw: unknown): BatchScope {
  if (!Array.isArray(raw)) return []
  const out: BatchScope = []
  const seen = new Set<string>()
  for (const item of raw) {
    const o = rawObject(item)
    if (!o) continue
    const id = typeof o.id === 'string' ? o.id.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    const via = Array.isArray(o.via)
      ? [...new Set(o.via.filter((x): x is string => typeof x === 'string' && x.trim() !== ''))]
      : []
    out.push({ id, via })
    if (out.length >= SOURCE_MAX) break
  }
  return out
}

function mergeScopes(base: BatchScope, extra: BatchScope): BatchScope {
  const out = base.map(source => ({ ...source, via: [...source.via] }))
  const at = new Map(out.map((source, index) => [source.id, index]))
  for (const source of extra) {
    const index = at.get(source.id)
    if (index === undefined) {
      at.set(source.id, out.length)
      out.push({ id: source.id, via: [...source.via] })
      continue
    }
    for (const host of source.via) if (!out[index]!.via.includes(host)) out[index]!.via.push(host)
  }
  return out
}

function normalizeRefs(raw: unknown): AssistantMaterialRef[] {
  if (!Array.isArray(raw)) return []
  const refs: AssistantMaterialRef[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const o = rawObject(item)
    if (!o) continue
    const id = text(o.id).trim()
    const kind = o.kind === 'page' ? 'page' : o.kind === 'block' ? 'block' : null
    if (!id || !kind) continue
    const key = kind + '\0' + id
    if (seen.has(key)) continue
    seen.add(key)
    refs.push({
      id,
      kind,
      name: text(o.name).trim().slice(0, 240),
      scope: normalizeScope(o.scope),
    })
    if (refs.length >= SOURCE_MAX) break
  }
  return refs
}

function normalizeMaterials(raw: unknown): AssistantSessionMaterials {
  const o = rawObject(raw)
  if (!o) return { kind: 'explicit', scope: [] }
  const refs = normalizeRefs(o.refs)
  const scope = (() => {
    if (!refs.length) return normalizeScope(o.scope)
    let out: BatchScope = []
    for (const ref of refs) out = mergeScopes(out, ref.scope)
    return out
  })()
  if (o.kind === 'page') {
    const pageId = typeof o.pageId === 'string' ? o.pageId.trim() : ''
    if (pageId) {
      return {
        kind: 'page',
        pageId,
        name: text(o.name).trim().slice(0, 240),
        scope,
        ...(refs.length ? { refs } : {}),
      }
    }
  }
  return { kind: 'explicit', scope, ...(refs.length ? { refs } : {}) }
}

function normalizeMentions(raw: unknown): AssistantSessionMention[] {
  if (!Array.isArray(raw)) return []
  const out: AssistantSessionMention[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const o = rawObject(item)
    if (!o) continue
    const id = text(o.id).trim()
    const kind = o.kind === 'page' ? 'page' : o.kind === 'block' ? 'block' : null
    const name = text(o.name).trim().slice(0, 240)
    if (!id || !kind || !name || seen.has(id)) continue
    seen.add(id)
    out.push({ id, kind, name })
    if (out.length >= 64) break
  }
  return out
}

function normalizeMessageAttachments(raw: unknown): AssistantSessionMessageAttachment[] {
  if (!Array.isArray(raw)) return []
  const out: AssistantSessionMessageAttachment[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const o = rawObject(item)
    if (!o) continue
    const id = text(o.id).trim()
    const name = text(o.name).trim()
    const kind = o.kind
    const size = typeof o.size === 'number' && Number.isFinite(o.size) && o.size >= 0 ? Math.floor(o.size) : -1
    if (!id || seen.has(id) || !name || size < 0) continue
    if (typeof kind !== 'string' || !ATTACHMENT_KINDS.includes(kind as AssistantAttachmentKind)) continue
    const placeholder = attachmentPlaceholderOf({
      kind: kind as AssistantAttachmentKind,
      name,
      placeholder: text(o.placeholder).trim().slice(0, 240),
    })
    if (kind === 'image') {
      const mime = assistantImageMime(name, text(o.mime))
      if (!mime) continue
      const dataUrl = text(o.dataUrl)
      const validDataUrl = dataUrl.length > 0 && dataUrl.length <= IMAGE_DATA_URL_MAX
        && dataUrl.startsWith(`data:${mime};base64,`)
      seen.add(id)
      out.push({
        id, name, kind: 'image', size, placeholder, mime,
        ...(validDataUrl ? { dataUrl } : {}),
      })
    } else {
      const preview = attachmentTextPreview(text(o.preview), 160)
      seen.add(id)
      out.push({
        id, name, kind: kind as AssistantAttachmentKind, size, placeholder,
        ...(preview !== '' ? { preview } : {}),
      })
    }
    if (out.length >= ASSISTANT_ATTACHMENT_MAX_FILES) break
  }
  return out
}

const TOOL_STATUSES: readonly AiToolStatus[] = ['running', 'awaiting-approval', 'success', 'failed', 'denied']

function normalizeMessageTools(raw: unknown): AiToolInfo[] {
  if (!Array.isArray(raw)) return []
  const out: AiToolInfo[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const o = rawObject(item)
    if (!o) continue
    const id = text(o.id).trim()
    const name = text(o.name).trim()
    const status = typeof o.status === 'string' && TOOL_STATUSES.includes(o.status as AiToolStatus)
      ? o.status as AiToolStatus
      : 'running'
    if (id === '' || name === '' || seen.has(id)) continue
    seen.add(id)
    const args = sanitizeToolText(text(o.args))
    const output = sanitizeToolText(text(o.output))
    const ms = typeof o.ms === 'number' && Number.isFinite(o.ms) && o.ms >= 0 ? Math.floor(o.ms) : undefined
    out.push({
      id: id.slice(0, 120),
      name: name.slice(0, 120),
      args: args.slice(0, AI_TOOL_FIELD_MAX),
      status,
      output: output.slice(0, AI_TOOL_FIELD_MAX),
      ...(ms !== undefined ? { ms } : {}),
    })
    if (out.length >= AI_STREAM_TOOLS_MAX) break
  }
  return out
}

function normalizeMessages(raw: unknown): AssistantSessionMessage[] {
  if (!Array.isArray(raw)) return []
  const out: AssistantSessionMessage[] = []
  for (const item of raw) {
    const o = rawObject(item)
    if (!o) continue
    const question = text(o.question)
    const answer = text(o.text)
    const runId = text(o.runId).trim().slice(0, 200)
    if (question.trim() === '' || typeof o.text !== 'string') continue
    const sources: AssistantSessionSource[] = []
    const seenSources = new Set<string>()
    if (Array.isArray(o.sources)) {
      for (const rawSource of o.sources) {
        const s = rawObject(rawSource)
        if (!s) continue
        const id = text(s.id)
        const body = text(s.text)
        if (id.trim() === '' || seenSources.has(id)) continue
        seenSources.add(id)
        sources.push({ id, text: body, ...(typeof s.name === 'string' && s.name !== '' ? { name: s.name } : {}) })
        if (sources.length >= SOURCE_MAX) break
      }
    }
    const mentions = normalizeMentions(o.mentions)
    const attachments = normalizeMessageAttachments(o.attachments)
    const reasoning = typeof o.reasoning === 'string' ? o.reasoning.trim().slice(0, AI_STREAM_REASONING_MAX) : ''
    const model = typeof o.model === 'string' ? o.model.trim().slice(0, 240) : ''
    const usedEndpoint = normalizeAssistantModelEndpoint(o.usedEndpoint)
    const contextHandoff = normalizeAssistantContextHandoffNotice(o.contextHandoff)
    const modelSwitch = contextHandoff ? undefined : normalizeAssistantModelSwitchNotice(o.modelSwitch)
    const tools = normalizeMessageTools(o.tools)
    const subagents = normalizeAiSubagents(o.subagents)
    const libraryId = text(o.libraryId).trim().slice(0, 200)
    const workMs = typeof o.workMs === 'number' && Number.isFinite(o.workMs) && o.workMs >= 0
      ? Math.floor(o.workMs) : undefined
    const askedAt = finiteTime(o.askedAt)
    const answeredAt = finiteTime(o.answeredAt)
    const outputSpeed = normalizeAiOutputSpeed(o.outputSpeed)
    const questions = normalizePersistedAiQuestionCards(o.questions)
    const quotes = normalizeAssistantQuotes(o.quotes)
    const steers = normalizeAssistantSteers(o.steers)
    const interrupted = o.interrupted === true
    out.push({
      question, text: answer, sources,
      ...(runId !== '' ? { runId } : {}),
      ...(mentions.length ? { mentions } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(reasoning !== '' ? { reasoning } : {}),
      ...(model !== '' ? { model } : {}),
      ...(usedEndpoint ? { usedEndpoint } : {}),
      ...(contextHandoff ? { contextHandoff } : modelSwitch ? { modelSwitch } : {}),
      ...(tools.length ? { tools } : {}),
      ...(subagents.length ? { subagents } : {}),
      ...(libraryId !== '' ? { libraryId } : {}),
      ...(workMs !== undefined ? { workMs } : {}),
      ...(askedAt !== null ? { askedAt } : {}),
      ...(answeredAt !== null ? { answeredAt } : {}),
      ...(outputSpeed ? { outputSpeed } : {}),
      ...(questions.length ? { questions } : {}),
      ...(quotes.length ? { quotes } : {}),
      ...(steers.length ? { steers } : {}),
      ...(interrupted ? { interrupted: true as const } : {}),
    })
    if (out.length >= ASSISTANT_SESSION_MESSAGE_MAX) break
  }
  return out
}

function normalizeAttachments(raw: unknown): AssistantAttachment[] {
  if (!Array.isArray(raw)) return []
  const out: AssistantAttachment[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const o = rawObject(item)
    if (!o) continue
    const id = text(o.id).trim()
    const name = text(o.name).trim()
    const kind = o.kind
    const size = typeof o.size === 'number' && Number.isFinite(o.size) && o.size >= 0 ? Math.floor(o.size) : -1
    const body = text(o.text)
    if (id === '' || seen.has(id) || name === '' || size < 0) continue
    if (typeof kind !== 'string' || !ATTACHMENT_KINDS.includes(kind as AssistantAttachmentKind)) continue
    if (kind === 'image') {
      const dataUrl = text(o.dataUrl)
      const mime = assistantImageMime(name, text(o.mime))
      if (!mime || dataUrl.length === 0 || dataUrl.length > IMAGE_DATA_URL_MAX
        || !dataUrl.startsWith(`data:${mime};base64,`)) continue
      const placeholder = text(o.placeholder).trim().slice(0, 240)
      seen.add(id)
      out.push({
        id, name, kind: 'image', size, text: '', mime, dataUrl,
        ...(placeholder ? { placeholder } : {}),
      })
    } else {
      if (body.length === 0 || body.length > ASSISTANT_ATTACHMENT_MAX_CHARS) continue
      const placeholder = text(o.placeholder).trim().slice(0, 240)
      seen.add(id)
      out.push({
        id, name, kind: kind as AssistantAttachmentKind, size, text: body,
        ...(placeholder ? { placeholder } : {}),
      })
    }
    if (out.length >= ASSISTANT_ATTACHMENT_MAX_FILES) break
  }
  return out
}

function normalizePendingRun(raw: unknown): AssistantPendingRun | undefined {
  const o = rawObject(raw)
  if (!o) return undefined
  const runId = text(o.runId).trim().slice(0, 200)
  const question = text(o.question).slice(0, ASSISTANT_SESSION_DRAFT_MAX)
  if (runId === '' || question.trim() === '') return undefined
  const askedAt = finiteTime(o.askedAt) ?? 0
  const libraryId = text(o.libraryId).trim().slice(0, 200)
  const targetKey = text(o.targetKey).trim().slice(0, 1000)
  const provider = text(o.provider).trim().slice(0, 200)
  const providerInstance = text(o.providerInstance).trim().slice(0, 200)
  return {
    runId,
    question,
    askedAt,
    accepted: o.accepted === true,
    ...(libraryId !== '' ? { libraryId } : {}),
    ...(targetKey !== '' ? { targetKey } : {}),
    ...(provider !== '' ? { provider } : {}),
    ...(providerInstance !== '' ? { providerInstance } : {}),
  }
}

const CHILD_SOURCES: readonly AssistantChildThreadSource[] = ['delegated', 'native', 'tool']
const CHILD_STATUSES: readonly AssistantChildThreadStatus[] = ['running', 'completed', 'failed', 'cancelled', 'interrupted']
const SAFE_CHILD_ID = /^[A-Za-z0-9._:-]{1,200}$/

function childThreadHash(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

/** 确定性子对话 id：同一父会话+库+来源+任务恒映射到同一个对话。 */
export function childThreadSessionId(input: {
  libraryId: string
  parentSessionId: string
  source: AssistantChildThreadSource
  sourceId: string
  childSessionId?: string
}): string {
  if (input.source === 'delegated' && typeof input.childSessionId === 'string' && SAFE_CHILD_ID.test(input.childSessionId)) {
    return input.childSessionId
  }
  const digest = childThreadHash(`${input.libraryId}\0${input.parentSessionId}\0${input.source}\0${input.sourceId}`)
  return `ct-${input.source}-${digest}`
}

export function isChildThreadSession(record: Pick<AssistantSessionRecord, 'childThread'> | null | undefined): boolean {
  return record?.childThread !== undefined
}

export function normalizeAssistantChildThread(raw: unknown): AssistantChildThreadMeta | undefined {
  const o = rawObject(raw)
  if (!o) return undefined
  const parentSessionId = text(o.parentSessionId).trim().slice(0, 200)
  const libraryId = text(o.libraryId).trim().slice(0, 200)
  const source = typeof o.source === 'string' && (CHILD_SOURCES as readonly string[]).includes(o.source)
    ? o.source as AssistantChildThreadSource
    : null
  const sourceId = text(o.sourceId).trim().slice(0, 200)
  if (!parentSessionId || !libraryId || !source || !sourceId) return undefined
  const sourceKeyRaw = text(o.sourceKey).trim().slice(0, 240)
  const sourceKey = sourceKeyRaw || `${source}:${sourceId}`
  const mode: AssistantChildThreadMode = o.mode === 'native' ? 'native' : 'local'
  const taskId = text(o.taskId).trim().slice(0, 120)
  const childSessionId = text(o.childSessionId).trim().slice(0, 120)
  const nativeId = text(o.nativeId).trim().slice(0, 512)
  const task = text(o.task).slice(0, ASSISTANT_SESSION_DRAFT_MAX)
  const initialResult = text(o.initialResult).slice(0, 50_000)
  const initialError = text(o.initialError).slice(0, 2_000)
  const initialStatus = typeof o.initialStatus === 'string' && (CHILD_STATUSES as readonly string[]).includes(o.initialStatus)
    ? o.initialStatus as AssistantChildThreadStatus
    : undefined
  const permissionCap = o.permissionCap === 'write' ? 'write' : o.permissionCap === 'read' ? 'read' : undefined
  const proposalCap = typeof o.proposalCap === 'boolean' ? o.proposalCap : undefined
  const model = text(o.model).trim().slice(0, 240)
  const provider = text(o.provider).trim().slice(0, 200)
  const providerInstance = text(o.providerInstance).trim().slice(0, 200)
  const startedAt = finiteTime(o.startedAt)
  const completedAt = finiteTime(o.completedAt)
  return {
    parentSessionId,
    libraryId,
    source,
    sourceKey,
    sourceId,
    ...(taskId !== '' ? { taskId } : {}),
    ...(childSessionId !== '' ? { childSessionId } : {}),
    ...(mode === 'native' && nativeId !== '' ? { nativeId } : {}),
    mode: mode === 'native' && nativeId !== '' ? 'native' : 'local',
    ...(task !== '' ? { task } : {}),
    ...(initialResult !== '' ? { initialResult } : {}),
    ...(initialError !== '' ? { initialError } : {}),
    ...(initialStatus !== undefined ? { initialStatus } : {}),
    ...(permissionCap !== undefined ? { permissionCap } : {}),
    ...(proposalCap !== undefined ? { proposalCap } : {}),
    ...(model !== '' ? { model } : {}),
    ...(provider !== '' ? { provider } : {}),
    ...(providerInstance !== '' ? { providerInstance } : {}),
    ...(startedAt !== null ? { startedAt } : {}),
    ...(completedAt !== null ? { completedAt } : {}),
  }
}

function normalizeSession(raw: unknown): AssistantSessionRecord | null {
  const o = rawObject(raw)
  if (!o) return null
  const id = text(o.id).trim()
  if (id === '') return null
  const createdAt = finiteTime(o.createdAt) ?? 0
  const updatedAt = finiteTime(o.updatedAt) ?? createdAt
  const permission: AssistantPermissionMode = normalizeAssistantPermissionMode(o.permission)
  const quotes = normalizeAssistantQuotes(o.quotes)
  const nativeSessions = normalizeNativeSessionBindings(o.nativeSessions)
  const pendingRun = normalizePendingRun(o.pendingRun)
  const childThread = normalizeAssistantChildThread(o.childThread)
  const lastUsed = normalizeAssistantModelEndpoint(o.lastUsed)
  const rawSelectedAgent = text(o.selectedAgent).trim().slice(0, 160)
  const rawSelectedAgentMode = text(o.selectedAgentMode).trim().slice(0, 120)
  // 已有实际使用记录时，旧版本可能把未发送选择写进了选择字段；读路径统一回正到实际目标。
  const selectedAgent = lastUsed ? assistantEndpointAgentKey(lastUsed) : rawSelectedAgent
  const selectedAgentMode = lastUsed
    ? (rawSelectedAgent === lastUsed.providerKey ? rawSelectedAgentMode : '')
    : rawSelectedAgentMode
  return {
    id,
    title: text(o.title).trim().slice(0, TITLE_MAX),
    createdAt,
    updatedAt,
    draft: text(o.draft).slice(0, ASSISTANT_SESSION_DRAFT_MAX),
    messages: normalizeMessages(o.messages),
    materials: normalizeMaterials(o.materials),
    attachments: normalizeAttachments(o.attachments),
    selectedModel: lastUsed
      ? assistantModelEndpointValue(lastUsed)
      : text(o.selectedModel).slice(0, 240),
    ...(selectedAgent !== '' ? { selectedAgent } : {}),
    ...(selectedAgentMode !== '' ? { selectedAgentMode } : {}),
    permission,
    reasoningTarget: text(o.reasoningTarget).slice(0, 240),
    reasoningSelected: text(o.reasoningSelected).slice(0, 120),
    ...(o.favorite === true ? { favorite: true } : {}),
    ...(quotes.length ? { quotes } : {}),
    ...(lastUsed ? { lastUsed } : {}),
    ...(nativeSessions.length ? { nativeSessions } : {}),
    ...(pendingRun ? { pendingRun } : {}),
    ...(childThread ? { childThread } : {}),
  }
}

/** 最近更新在前；同时间按创建时间再按 id 稳定排序。 */
export function sortAssistantSessions<T extends Pick<AssistantSessionRecord, 'id' | 'createdAt' | 'updatedAt'>>(
  sessions: readonly T[],
): T[] {
  return [...sessions].sort((a, b) =>
    b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
}

/** 读路径归一：坏会话丢弃、重复 id 只留首条、越界集合截到最新上限、悬空 activeId 回到最新一条。 */
export function normalizeAssistantSessions(raw: unknown): AssistantSessionsState {
  const o = rawObject(raw)
  if (!o) return defaultAssistantSessions()
  const list = Array.isArray(o.sessions) ? o.sessions : []
  const seen = new Set<string>()
  const sessions: AssistantSessionRecord[] = []
  for (const item of list) {
    const session = normalizeSession(item)
    if (!session || seen.has(session.id)) continue
    seen.add(session.id)
    sessions.push(session)
  }
  const sorted = sortAssistantSessions(sessions).slice(0, ASSISTANT_SESSION_MAX)
  const activeRaw = typeof o.activeId === 'string' ? o.activeId : null
  const activeId = activeRaw && sorted.some((s) => s.id === activeRaw) ? activeRaw : (sorted[0]?.id ?? null)
  return { activeId, sessions: sorted }
}

export interface AssistantRecoveryRecord {
  sessionId: string
  runId: string
  question: string
  accepted: boolean
  outcome: 'unaccepted' | 'interrupted'
}

export interface AssistantSessionsRecovery {
  state: AssistantSessionsState
  recovered: AssistantRecoveryRecord[]
}

/**
 * 重启时按真实接受态恢复在途轮次（对齐 T3 ProviderRuntimeRecoveryService）：
 * - 未收到提供方证据（未接受）：不标成功、不重发；问题放回草稿区等待用户决定；
 * - 已接受但无终态：写成 interrupted 历史（无正文、无 answeredAt，不算成功）；
 * - 已保存历史原样保留，不被清空或重排。
 */
function closeStaleRunningSubagents(
  messages: readonly AssistantSessionMessage[],
): { messages: AssistantSessionMessage[]; changed: boolean } {
  let changed = false
  const next = messages.map(message => {
    if (!message.subagents?.some(item => item.status === 'running')) return message
    const at = message.answeredAt ?? message.askedAt
    const subagents = message.subagents.map(item => {
      if (item.status !== 'running') return item
      changed = true
      return {
        ...item,
        status: 'cancelled' as const,
        ...(at !== undefined && item.completedAt === undefined ? { completedAt: at } : {}),
      }
    })
    return { ...message, subagents }
  })
  return { messages: changed ? next : messages as AssistantSessionMessage[], changed }
}

export function recoverInterruptedAssistantSessions(state: AssistantSessionsState): AssistantSessionsRecovery {
  const recovered: AssistantRecoveryRecord[] = []
  let changed = false
  const sessions = state.sessions.map(session => {
    const pending = session.pendingRun
    let nextSession = session
    if (pending) {
      changed = true
      recovered.push({
        sessionId: session.id,
        runId: pending.runId,
        question: pending.question,
        accepted: pending.accepted,
        outcome: pending.accepted ? 'interrupted' : 'unaccepted',
      })
      const { pendingRun: _drop, ...rest } = session
      const restoreDraft = (): AssistantSessionRecord => {
        const question = pending.question.trim()
        const draft = (session.draft.trim() === '' ? question : `${question}\n${session.draft}`)
          .slice(0, ASSISTANT_SESSION_DRAFT_MAX)
        return { ...rest, draft }
      }
      if (pending.accepted) {
        // 已到消息上限时不再追加挤掉旧历史；把问题放回草稿区，既不丢历史也不假成功。
        if (session.messages.length >= ASSISTANT_SESSION_MESSAGE_MAX) nextSession = restoreDraft()
        else {
          const message: AssistantSessionMessage = {
            question: pending.question,
            text: '',
            sources: [],
            askedAt: pending.askedAt,
            interrupted: true,
            ...(pending.libraryId !== undefined ? { libraryId: pending.libraryId } : {}),
          }
          nextSession = {
            ...rest,
            messages: [...session.messages, message],
          }
        }
      } else {
        nextSession = restoreDraft()
      }
    }
    // 重启后没有提供方进程能再回报旧轮里仍在运行的子代理：统一收为已取消，不假运行也不假成功。
    const stale = closeStaleRunningSubagents(nextSession.messages)
    if (stale.changed) {
      changed = true
      nextSession = { ...nextSession, messages: stale.messages }
    }
    return nextSession
  })
  return {
    state: changed ? { ...state, sessions } : state,
    recovered,
  }
}

export interface CreateAssistantSessionInput {
  id: string
  materials: AssistantSessionMaterials
  now?: number
}

export function createAssistantSessionRecord(input: CreateAssistantSessionInput): AssistantSessionRecord {
  const now = finiteTime(input.now) ?? Date.now()
  return {
    id: input.id,
    title: '',
    createdAt: now,
    updatedAt: now,
    draft: '',
    messages: [],
    materials: input.materials,
    attachments: [],
    selectedModel: '',
    permission: 'approval',
    reasoningTarget: '',
    reasoningSelected: '',
  }
}

function collapseSpace(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

function clip(s: string, max: number): string {
  const chars = [...s]
  return chars.length > max ? chars.slice(0, Math.max(1, max - 1)).join('') + '…' : s
}

/** 标题：自定义名 → 首条问题 → 草稿 → 当前页材料名 → 兜底（由调用方给本地化字）。 */
export function assistantSessionTitle(
  record: Pick<AssistantSessionRecord, 'title' | 'messages' | 'draft' | 'materials'>,
  fallback: string,
): string {
  const custom = collapseSpace(record.title)
  if (custom) return clip(custom, TITLE_MAX)
  const firstQ = collapseSpace(record.messages[0]?.question ?? '')
  if (firstQ) return clip(firstQ, TITLE_MAX)
  const draft = collapseSpace(record.draft)
  if (draft) return clip(draft, TITLE_MAX)
  if (record.materials.kind === 'page') {
    const page = collapseSpace(record.materials.name)
    if (page) return clip(page, TITLE_MAX)
  }
  return fallback
}

/** 摘要：最后一条回答/问题 → 草稿 → 当前页材料名 → 空串（用于搜索与悬停提示）。 */
export function assistantSessionPreview(
  record: Pick<AssistantSessionRecord, 'messages' | 'draft' | 'materials'>,
): string {
  const last = record.messages[record.messages.length - 1]
  if (last) {
    const body = collapseSpace(last.text || last.question)
    if (body) return clip(body, PREVIEW_MAX)
  }
  const draft = collapseSpace(record.draft)
  if (draft) return clip(draft, PREVIEW_MAX)
  if (record.materials.kind === 'page') {
    const page = collapseSpace(record.materials.name)
    if (page) return clip(page, PREVIEW_MAX)
  }
  return ''
}

/** 会话搜索按标题与摘要做大小写不敏感子串过滤；空查询原序返回全部。 */
export function filterAssistantSessions<T extends { title: string; preview: string }>(
  items: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLocaleLowerCase()
  if (needle === '') return [...items]
  return items.filter((item) =>
    item.title.toLocaleLowerCase().includes(needle) || item.preview.toLocaleLowerCase().includes(needle))
}

function localDayStart(timestamp: number): number {
  const d = new Date(timestamp)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** 设备本地日历日键（YYYY-MM-DD），供日期分组与显示共用。 */
export function assistantSessionDayKey(timestamp: number): string {
  const d = new Date(timestamp)
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

export type AssistantSessionDayBucket = 'today' | 'yesterday' | 'earlier'

/** 以本地零点为界把会话创建时间划到「今天／昨天／更早」。 */
export function assistantSessionDayBucket(now: number, timestamp: number): AssistantSessionDayBucket {
  const todayStart = localDayStart(now)
  const dayStart = localDayStart(timestamp)
  if (dayStart >= todayStart) return 'today'
  const yesterdayStart = new Date(todayStart)
  yesterdayStart.setDate(yesterdayStart.getDate() - 1)
  if (dayStart >= yesterdayStart.getTime()) return 'yesterday'
  return 'earlier'
}

export type AssistantSessionGroupKind = 'favorite' | 'today' | 'yesterday' | 'date'

export interface AssistantSessionGroup<T> {
  id: string
  kind: AssistantSessionGroupKind
  /** 更早日期组的本地日键 YYYY-MM-DD；今天/昨天/收藏组为空串 */
  date: string
  items: T[]
}

/**
 * 会话列表分组：收藏置顶单独成组；其余按创建日期落「今天／昨天／具体日期」，
 * 日期组由新到旧。组内保持传入顺序（列表先按最近更新排好），空组不出现。
 */
export function groupAssistantSessions<T extends { createdAt: number; favorite?: boolean }>(
  items: readonly T[],
  now: number,
): AssistantSessionGroup<T>[] {
  const favorites: T[] = []
  const today: T[] = []
  const yesterday: T[] = []
  const dates = new Map<string, T[]>()
  for (const item of items) {
    if (item.favorite === true) {
      favorites.push(item)
      continue
    }
    const bucket = assistantSessionDayBucket(now, item.createdAt)
    if (bucket === 'today') today.push(item)
    else if (bucket === 'yesterday') yesterday.push(item)
    else {
      const date = assistantSessionDayKey(item.createdAt)
      const list = dates.get(date)
      if (list) list.push(item)
      else dates.set(date, [item])
    }
  }
  const groups: AssistantSessionGroup<T>[] = []
  if (favorites.length > 0) groups.push({ id: 'favorite', kind: 'favorite', date: '', items: favorites })
  if (today.length > 0) groups.push({ id: 'today', kind: 'today', date: '', items: today })
  if (yesterday.length > 0) groups.push({ id: 'yesterday', kind: 'yesterday', date: '', items: yesterday })
  for (const date of [...dates.keys()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))) {
    groups.push({ id: `date:${date}`, kind: 'date', date, items: dates.get(date)! })
  }
  return groups
}

/** 重命名：title 传空串/空白＝清除自定义名回到派生标题；同时更新 updatedAt。 */
export function renameAssistantSession(
  sessions: readonly AssistantSessionRecord[],
  id: string,
  title: string,
  now: number,
): AssistantSessionRecord[] {
  const clean = collapseSpace(title).slice(0, TITLE_MAX)
  let changed = false
  const next = sessions.map((s) => {
    if (s.id !== id) return s
    changed = true
    return { ...s, title: clean, updatedAt: Math.max(finiteTime(now) ?? 0, s.updatedAt) }
  })
  return changed ? next : [...sessions]
}

/** 收藏/取消收藏：返回新数组，只翻目标会话的 `favorite`，不动活跃会话与更新时间。 */
export function toggleAssistantSessionFavorite<T extends Pick<AssistantSessionRecord, 'id' | 'favorite'>>(
  sessions: readonly T[],
  id: string,
): T[] {
  let changed = false
  const next = sessions.map((session) => {
    if (session.id !== id) return session
    changed = true
    if (session.favorite === true) {
      const { favorite: _favorite, ...rest } = session
      return rest as T
    }
    return { ...session, favorite: true }
  })
  return changed ? next : [...sessions]
}

export function updateAssistantSessionDraft(
  state: AssistantSessionsState,
  id: string,
  draft: string,
  now: number,
): AssistantSessionsState {
  let touched = false
  const next = state.sessions.map((s) => {
    if (s.id !== id) return s
    touched = true
    return {
      ...s,
      draft: draft.slice(0, ASSISTANT_SESSION_DRAFT_MAX),
      updatedAt: Math.max(finiteTime(now) ?? 0, s.updatedAt),
    }
  })
  if (!touched) return state
  return { ...state, sessions: next }
}

export function setActiveAssistantSession(state: AssistantSessionsState, activeId: string | null): AssistantSessionsState {
  const valid = activeId !== null && state.sessions.some((s) => s.id === activeId) ? activeId : null
  return valid === state.activeId ? state : { ...state, activeId: valid }
}

export interface RemoveSessionResult {
  state: AssistantSessionsState
  removed: AssistantSessionRecord | null
  nextActiveId: string | null
}

/** 删除会话：删的是当前会话时，安全落点＝剩余里最近更新的一条；空列表落点为 null。 */
export function removeAssistantSession(state: AssistantSessionsState, id: string): RemoveSessionResult {
  const removed = state.sessions.find((s) => s.id === id) ?? null
  if (!removed) return { state, removed: null, nextActiveId: state.activeId }
  const remaining = state.sessions.filter((s) => s.id !== id)
  const activeId = state.activeId === id ? (sortAssistantSessions(remaining)[0]?.id ?? null) : state.activeId
  return { state: { activeId, sessions: remaining }, removed, nextActiveId: activeId }
}
