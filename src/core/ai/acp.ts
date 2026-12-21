/**
 * OpenCode ACP（Agent Client Protocol，JSON-RPC over stdio）纯映射层。
 *
 * 为什么用 ACP：`opencode run --format json` 只在每个 part 完成后发整块事件
 * （实测 v2.6.3 的 reasoning/text 都在生成结束后一次性到达），做不到逐字流式；
 * `opencode acp` 会持续推送 `agent_thought_chunk` / `agent_message_chunk` /
 * `tool_call` / `tool_call_update`，才能让思考与回答边生成边显示。
 */
import type { AiStreamEvent, AiToolStatus } from './stream.ts'
import type { AiSubagentStatus } from './subagents.ts'

export const ACP_CHILD_SESSION_UPDATES_CAPABILITY = 'opencode/child-session-updates'
export const ACP_CHILD_UPDATE_METHOD = 'opencode/session/child_update'
export const ACP_CHILD_SESSION_META_KEY = 'opencode/child-session'

export const ACP_PROTOCOL_VERSION = 1

export interface AcpJsonRpcRequest {
  jsonrpc: '2.0'
  id: number
  method: string
  params?: Record<string, unknown>
}

export interface AcpJsonRpcNotification {
  jsonrpc: '2.0'
  method: string
  params?: Record<string, unknown>
}

export type AcpJsonRpcOut = AcpJsonRpcRequest | AcpJsonRpcNotification

export function acpRequest(id: number, method: string, params?: Record<string, unknown>): AcpJsonRpcRequest {
  return { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }
}

export function acpNotification(method: string, params?: Record<string, unknown>): AcpJsonRpcNotification {
  return { jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }
}

export function parseAcpObject(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
}

export function parseAcpLine(line: string): Record<string, unknown> | null {
  const text = line.trim()
  if (text === '' || !text.startsWith('{')) return null
  try {
    return parseAcpObject(JSON.parse(text))
  } catch {
    return null
  }
}

function stringField(obj: Record<string, unknown>, ...keys: readonly string[]): string {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

/** ACP ContentBlock / content 数组 → 纯文本（只取 text 块）。 */
export function acpContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    let out = ''
    for (const item of content) out += acpContentText(item)
    return out
  }
  const obj = parseAcpObject(content)
  if (!obj) return ''
  if (obj.type === 'text' && typeof obj.text === 'string') return obj.text
  // tool_call_update content 里可能是 {type:'content', content:{type:'text', text}} 包装
  if (obj.type === 'content' && obj.content !== undefined) return acpContentText(obj.content)
  if (typeof obj.text === 'string' && obj.type !== 'thinking') return obj.text
  return ''
}

function toolArgsText(raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  if (typeof raw === 'string') return raw.trim()
  try {
    return JSON.stringify(raw)
  } catch {
    return ''
  }
}

function toolStatusOf(raw: unknown): AiToolStatus {
  const status = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (status === 'completed' || status === 'success' || status === 'succeeded' || status === 'done') return 'success'
  if (status === 'failed' || status === 'error') return 'failed'
  if (status === 'cancelled' || status === 'canceled' || status === 'denied') return 'denied'
  return 'running'
}

export function acpClientCapabilities(): Record<string, unknown> {
  // OpenCode 2.6.6 只在 clientCapabilities._meta 声明后才推送子会话更新；未知字段对其他 agent 无副作用
  return { _meta: { [ACP_CHILD_SESSION_UPDATES_CAPABILITY]: true } }
}

/** ACP `sessionCapabilities.systemPrompt` 声明了才可把 system 放进会话生命周期请求。 */
export function acpSessionSystemPromptSupported(initializeResult: unknown): boolean {
  const result = parseAcpObject(initializeResult)
  const agentCaps = result ? parseAcpObject(result.agentCapabilities) : null
  const sessionCaps = agentCaps ? parseAcpObject(agentCaps.sessionCapabilities) : null
  const systemPrompt = sessionCaps ? sessionCaps.systemPrompt : undefined
  return systemPrompt === true || parseAcpObject(systemPrompt) !== null
}

export interface AcpChildUpdateParams {
  rootSessionId: string
  childSessionId: string
  parentSessionId?: string
  depth?: number
  title?: string
  type?: string
  update?: unknown
  /** status 型 child_update 的提供方权威状态（created/running/completed/interrupted/failed） */
  status?: string
  state?: unknown
  error?: unknown
  text?: string
}

/** 解析 `opencode/session/child_update` 通知参数（父会话归属字段必须齐全）。 */
export function acpChildUpdateParams(raw: unknown): AcpChildUpdateParams | null {
  const obj = parseAcpObject(raw)
  if (!obj) return null
  const rootSessionId = typeof obj.rootSessionId === 'string' ? obj.rootSessionId.trim() : ''
  const childSessionId = typeof obj.childSessionId === 'string' ? obj.childSessionId.trim() : ''
  if (rootSessionId === '' || childSessionId === '') return null
  const parentSessionId = typeof obj.parentSessionId === 'string' && obj.parentSessionId.trim() !== ''
    ? obj.parentSessionId.trim()
    : undefined
  const depth = typeof obj.depth === 'number' && Number.isFinite(obj.depth) ? obj.depth : undefined
  const title = typeof obj.title === 'string' && obj.title.trim() !== '' ? obj.title.trim() : undefined
  const type = typeof obj.type === 'string' ? obj.type : undefined
  const status = typeof obj.status === 'string' && obj.status.trim() !== '' ? obj.status.trim() : undefined
  const text = stringField(obj, 'text', 'result', 'output')
  return {
    rootSessionId,
    childSessionId,
    ...(parentSessionId !== undefined ? { parentSessionId } : {}),
    ...(depth !== undefined ? { depth } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(obj.update !== undefined ? { update: obj.update } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(obj.state !== undefined ? { state: obj.state } : {}),
    ...(obj.error !== undefined ? { error: obj.error } : {}),
    ...(text !== '' ? { text } : {}),
  }
}

interface AcpChildSessionMeta {
  id: string
  title?: string
}

function acpChildSessionMeta(update: Record<string, unknown>): AcpChildSessionMeta | null {
  const meta = parseAcpObject(update._meta)
  const child = meta ? parseAcpObject(meta[ACP_CHILD_SESSION_META_KEY]) : null
  if (!child || typeof child.id !== 'string' || child.id.trim() === '') return null
  return {
    id: child.id.trim(),
    ...(typeof child.title === 'string' && child.title.trim() !== '' ? { title: child.title.trim() } : {}),
  }
}

function acpSubagentStopMessage(stopReason: string): string {
  if (stopReason === 'max_tokens' || stopReason === 'length') return 'subagent stopped: max_tokens'
  if (stopReason === 'max_turn_requests') return 'subagent stopped: max turn requests'
  if (stopReason === 'refusal') return 'subagent stopped: refusal'
  return ''
}

/** 标准 ACP 子代理状态：`state`/`stopReason`/`error` 为提供方权威状态，缺失时不给状态。 */
function acpSubagentState(raw: unknown): { status?: AiSubagentStatus; error?: string } {
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase()
    if (text === '') return {}
    return acpSubagentState({ state: text })
  }
  const state = parseAcpObject(raw)
  if (!state) return {}
  const name = stringField(state, 'state', 'status').toLowerCase()
  const stopReason = stringField(state, 'stopReason', 'stop_reason').toLowerCase()
  const errorObject = parseAcpObject(state.error)
  const errorText = errorObject
    ? stringField(errorObject, 'message')
    : typeof state.error === 'string' ? state.error.trim() : ''
  if (name === 'running' || name === 'requires_action' || name === 'busy' || name === 'pending' || name === 'created') {
    return { status: 'running' }
  }
  if (name === 'cancelled' || name === 'canceled' || name === 'interrupted' || name === 'stopped') {
    return { status: 'cancelled', ...(errorText !== '' ? { error: errorText } : {}) }
  }
  if (name === 'failed' || name === 'error' || name === 'errored' || name === 'failure') {
    return { status: 'failed', ...(errorText !== '' ? { error: errorText } : {}) }
  }
  if (name === 'completed' || name === 'done' || name === 'success' || name === 'successful' || name === 'succeeded') {
    return { status: 'completed', ...(errorText !== '' ? { error: errorText } : {}) }
  }
  if (name === 'unknown') {
    return { status: 'cancelled', ...(errorText !== '' ? { error: errorText } : {}) }
  }
  const unfinished = stopReason !== '' ? acpSubagentStopMessage(stopReason) : ''
  if (stopReason === 'error' || unfinished !== '' || (errorText !== '' && name !== 'idle')) {
    return {
      status: 'failed',
      ...(errorText !== '' ? { error: errorText } : unfinished !== '' ? { error: unfinished } : {}),
    }
  }
  if (stopReason === 'cancelled' || stopReason === 'canceled') {
    return { status: 'cancelled', ...(errorText !== '' ? { error: errorText } : {}) }
  }
  if (name === 'idle' || name === 'closed' || stopReason === 'end_turn') {
    return { status: 'completed', ...(errorText !== '' ? { error: errorText } : {}) }
  }
  return {}
}

export interface AcpSubagentUpdateInfo {
  childSessionId: string
  name?: string
  status?: AiSubagentStatus
  text?: string
  error?: string
}

/** 解析标准 ACP v2 `session/update` 的 `subagent_update`（子会话 id 必须存在）。 */
export function acpSubagentUpdateParams(raw: unknown): AcpSubagentUpdateInfo | null {
  const update = parseAcpObject(raw)
  if (!update) return null
  const childSessionId = stringField(update, 'sessionId', 'childSessionId')
  if (childSessionId === '') return null
  const title = stringField(update, 'title')
  const description = stringField(update, 'description')
  const name = title !== '' ? title : description
  const hasState = 'state' in update || 'stopReason' in update || 'stop_reason' in update
    || 'status' in update || 'error' in update
  const state = hasState
    ? acpSubagentState(update.state !== undefined ? update.state : update)
    : {}
  const text = stringField(update, 'text', 'result', 'output')
  const error = state.error ?? stringField(update, 'error')
  if (name === '' && state.status === undefined && text === '' && error === '') return null
  return {
    childSessionId,
    ...(name !== '' ? { name } : {}),
    ...(state.status !== undefined ? { status: state.status } : {}),
    ...(text !== '' ? { text } : {}),
    ...(error !== '' ? { error } : {}),
  }
}

export function acpSubagentUpdateEvents(raw: unknown): AiStreamEvent[] {
  const parsed = acpSubagentUpdateParams(raw)
  if (!parsed) return []
  return [{
    type: 'subagent',
    id: parsed.childSessionId,
    ...(parsed.name !== undefined ? { name: parsed.name } : {}),
    ...(parsed.status !== undefined ? { status: parsed.status } : {}),
    ...(parsed.text !== undefined ? { text: parsed.text } : {}),
    ...(parsed.error !== undefined ? { error: parsed.error } : {}),
  }]
}

function acpSubagentTrafficEvents(
  id: string,
  name: string | undefined,
  updateRaw: unknown,
): AiStreamEvent[] {
  const update = parseAcpObject(updateRaw)
  if (!update) return []
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
  const base = {
    type: 'subagent' as const,
    id,
    ...(name !== undefined && name !== '' ? { name } : {}),
  }
  if (kind === 'agent_message_chunk') {
    const delta = acpContentText(update.content)
    return delta === '' ? [] : [{ ...base, delta }]
  }
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    // 子代理内部工具只在真正进行中时推进进度；工具终态不等于子代理终态，终态由子代理自身事件决定。
    const toolStatus = stringField(update, 'status').toLowerCase()
    if (toolStatus === 'completed' || toolStatus === 'success' || toolStatus === 'succeeded' || toolStatus === 'done'
      || toolStatus === 'failed' || toolStatus === 'error' || toolStatus === 'cancelled' || toolStatus === 'canceled'
      || toolStatus === 'denied') return []
    return [{ ...base, status: 'running' }]
  }
  if (
    kind === 'state_update' || kind === 'session_state' || kind === 'session_status'
    || kind === 'status_update' || kind === 'subagent_update'
  ) {
    const state = acpSubagentState(update.state !== undefined ? update.state : update)
    const text = stringField(update, 'text', 'result', 'output')
    const error = state.error ?? stringField(update, 'error')
    if (state.status === undefined && text === '' && error === '') return []
    return [{
      ...base,
      ...(state.status !== undefined ? { status: state.status } : {}),
      ...(text !== '' ? { text } : {}),
      ...(error !== '' ? { error } : {}),
    }]
  }
  return []
}

/** 子会话直推 `session/update`（notification.sessionId 已是已证实子 id）→ 子代理事件。 */
export function acpChildSessionUpdateEvents(
  id: string,
  name: string | undefined,
  updateRaw: unknown,
): AiStreamEvent[] {
  return acpSubagentTrafficEvents(id, name, updateRaw)
}

/** 已证实属于子代理的 `opencode/session/child_update` 通知 → 子代理事件（未知/缺字段不透传）。 */
export function acpChildUpdateEvents(paramsRaw: unknown): AiStreamEvent[] {
  const params = acpChildUpdateParams(paramsRaw)
  if (!params) return []
  if (params.type === 'status') {
    const state = acpSubagentState(params.state !== undefined
      ? params.state
      : {
          ...(params.status !== undefined ? { state: params.status } : {}),
          ...(params.error !== undefined ? { error: params.error } : {}),
        })
    const text = params.text ?? ''
    const error = state.error ?? ''
    if (state.status === undefined && text === '' && error === '') return []
    return [{
      type: 'subagent',
      id: params.childSessionId,
      ...(params.title !== undefined ? { name: params.title } : {}),
      ...(state.status !== undefined ? { status: state.status } : {}),
      ...(text !== '' ? { text } : {}),
      ...(error !== '' ? { error } : {}),
    }]
  }
  if (params.type !== 'update' && !(params.type === undefined && params.update !== undefined)) return []
  const update = parseAcpObject(params.update)
  const meta = update ? acpChildSessionMeta(update) : null
  const name = params.title ?? meta?.title
  return acpSubagentTrafficEvents(params.childSessionId, name, params.update)
}

function normalizedToolName(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_-]+/g, '')
}

function acpObjectLike(raw: unknown): Record<string, unknown> | null {
  const obj = parseAcpObject(raw)
  if (obj) return obj
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    return parseAcpObject(JSON.parse(trimmed))
  } catch {
    return null
  }
}

interface AcpToolLink {
  toolName: string
  title?: string
  task?: string
  childSessionId?: string
}

const ACP_TOOL_LINKS_MAX = 256
/** 按根会话 + toolCallId 记住 task/subagent 工具身份与子会话关联，供父轮结束后迟到更新继续映射。 */
const acpToolLinks = new Map<string, Map<string, AcpToolLink>>()

function acpToolLinkSession(sessionId: string): Map<string, AcpToolLink> | null {
  const key = sessionId.trim()
  if (key === '') return null
  let links = acpToolLinks.get(key)
  if (!links) {
    links = new Map()
    acpToolLinks.set(key, links)
  }
  return links
}

/** 释放指定会话（缺省为全部）记住的 task/subagent 工具身份与关联。 */
export function releaseAcpToolLinks(sessionId?: string): void {
  if (sessionId === undefined) {
    acpToolLinks.clear()
    return
  }
  const key = sessionId.trim()
  if (key !== '') acpToolLinks.delete(key)
}

function isAcpSubagentToolName(name: string): boolean {
  return name === 'task' || name === 'subagent' || name === 'spawnagent' || name === 'runsubagent'
}

/**
 * 根会话的 `task`/`subagent` 工具调用携带 metadata.sessionID 时，关联到真实子会话：
 * 后台工具返回 running 就保持运行；只有提供方状态/工具终态可证时才落终态。
 */
function acpLinkedSubagentEvents(
  update: Record<string, unknown>,
  toolEvent: Extract<AiStreamEvent, { type: 'tool' }>,
  sessionId: string,
): Extract<AiStreamEvent, { type: 'subagent' }>[] {
  const toolId = typeof toolEvent.id === 'string' ? toolEvent.id.trim() : ''
  const links = toolId !== '' ? acpToolLinkSession(sessionId) : null
  const remembered = links ? links.get(toolId) : undefined
  const currentName = normalizedToolName(toolEvent.name ?? '')
  const currentIsTool = isAcpSubagentToolName(currentName)
  const inherited = remembered !== undefined && remembered.toolName !== ''
  if (!currentIsTool && !inherited) return []
  const input = acpObjectLike(update.rawInput)
  const rawOutput = acpObjectLike(update.rawOutput)
  const metadata = rawOutput ? parseAcpObject(rawOutput.metadata) : null
  const inputMeta = input ? parseAcpObject(input.metadata) : null
  const childSessionId = stringField(metadata ?? {}, 'sessionID', 'sessionId', 'childSessionId', 'taskId')
    || stringField(inputMeta ?? {}, 'sessionID', 'sessionId', 'childSessionId', 'taskId')
    || stringField(input ?? {}, 'sessionID', 'sessionId', 'session_id', 'childSessionId', 'task_id', 'taskId')
    || remembered?.childSessionId
    || ''
  const title = stringField(input ?? {}, 'description', 'title') || remembered?.title || ''
  const task = toolEvent.args !== undefined && toolEvent.args !== ''
    ? toolEvent.args
    : remembered?.task ?? ''
  const toolName = currentIsTool ? currentName : remembered?.toolName ?? ''
  const childStatus = stringField(metadata ?? {}, 'status')
  const state = acpSubagentState(childStatus !== ''
    ? { state: childStatus, ...(metadata?.error !== undefined ? { error: metadata.error } : {}) }
    : {})
  let status = state.status
  if (status === undefined) {
    if (toolEvent.status === 'success') status = 'completed'
    else if (toolEvent.status === 'failed') status = 'failed'
    else if (toolEvent.status === 'denied') status = 'cancelled'
    else status = 'running'
  }
  if (links) {
    if (!links.has(toolId) && links.size >= ACP_TOOL_LINKS_MAX) {
      const oldest = links.keys().next().value
      if (oldest !== undefined) links.delete(oldest)
    }
    links.set(toolId, {
      toolName,
      ...(title !== '' ? { title } : {}),
      ...(task !== '' ? { task } : {}),
      ...(childSessionId !== '' ? { childSessionId } : {}),
    })
  }
  if (childSessionId === '') return []
  const error = state.error ?? stringField(rawOutput ?? {}, 'error')
  const terminalSuccess = status === 'completed'
  const text = terminalSuccess ? (toolEvent.output ?? '') : ''
  if (status === 'running' && toolEvent.status === 'running' && metadata === null && input === null) return []
  if (links && status !== 'running') links.delete(toolId)
  return [{
    type: 'subagent',
    id: childSessionId,
    ...(title !== '' ? { name: title } : {}),
    status,
    ...(text !== '' ? { text } : {}),
    ...(error !== '' ? { error } : {}),
    ...(task !== '' ? { task } : {}),
    childSessionId,
    ...(toolId !== '' ? { toolId } : {}),
  }]
}

/**
 * 把一条 `session/update` 的 `update` 对象映射成统一的 AiStreamEvent。
 * 未知/非内容更新返回空数组；工具事件缺失 id 时由 `nextToolId` 兜底。
 */
export function acpUpdateEvents(updateRaw: unknown, nextToolId: () => string, sessionId = ''): AiStreamEvent[] {
  const update = parseAcpObject(updateRaw)
  if (!update) return []
  if (update.sessionUpdate === 'subagent_update') return acpSubagentUpdateEvents(update)
  const childMeta = acpChildSessionMeta(update)
  if (childMeta) return acpSubagentTrafficEvents(childMeta.id, childMeta.title, update)
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
  if (kind === 'agent_thought_chunk') {
    const delta = acpContentText(update.content)
    return delta === '' ? [] : [{ type: 'reasoning', delta }]
  }
  if (kind === 'agent_message_chunk') {
    const delta = acpContentText(update.content)
    return delta === '' ? [] : [{ type: 'text', delta }]
  }
  if (kind !== 'tool_call' && kind !== 'tool_call_update') return []
  const id = stringField(update, 'toolCallId', 'toolUseId', 'id') || nextToolId()
  const rawName = stringField(update, 'title', 'name', 'tool') || stringField(update, 'kind')
  const args = toolArgsText(update.rawInput)
  const contentOutput = acpContentText(update.content)
  const rawOutput = toolArgsText(update.rawOutput)
  const output = contentOutput !== '' ? contentOutput : rawOutput
  const rawStatus = typeof update.status === 'string' ? update.status.trim() : ''
  const status = rawStatus !== '' ? toolStatusOf(rawStatus) : undefined
  const event: Extract<AiStreamEvent, { type: 'tool' }> = {
    type: 'tool',
    id,
    ...(rawName !== '' ? { name: rawName.slice(0, 200) } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(args !== '' ? { args } : {}),
    ...(output !== '' ? { output } : {}),
    ...(status === 'failed' && output === '' ? { error: 'tool failed' } : {}),
  }
  return [event, ...acpLinkedSubagentEvents(update, event, sessionId)]
}

/** 从权限请求参数里选一个允许项（allow_once / allow_always）；没有允许项返回 null。 */
export function acpPermissionAllowOption(paramsRaw: unknown): string | null {
  const params = parseAcpObject(paramsRaw)
  const options = params && Array.isArray(params.options) ? params.options : []
  let fallback: string | null = null
  for (const raw of options) {
    const option = parseAcpObject(raw)
    if (!option) continue
    const id = typeof option.optionId === 'string' ? option.optionId : typeof option.id === 'string' ? option.id : ''
    if (id === '') continue
    const kind = typeof option.kind === 'string' ? option.kind.toLowerCase() : ''
    if (kind === 'allow_once' || kind === 'allow_always') return id
    const name = typeof option.name === 'string' ? option.name.toLowerCase() : ''
    if (fallback === null && (name.includes('allow') || name.includes('approve'))) fallback = id
  }
  return fallback
}

/** `session/new` 的 configOptions 里找能承载模型思考档的 select 选项（优先 effort / thought_level）。 */
export function acpReasoningConfigOption(
  configOptionsRaw: unknown,
  variant: string,
): { configId: string; value: string } | null {
  if (!Array.isArray(configOptionsRaw)) return null
  let fallback: { configId: string; value: string } | null = null
  for (const raw of configOptionsRaw) {
    const option = parseAcpObject(raw)
    if (!option) continue
    if (option.type !== undefined && option.type !== 'select') continue
    const configId = stringField(option, 'id', 'configId')
    if (configId === '') continue
    const choices = Array.isArray(option.options) ? option.options : []
    const hasVariant = choices.some((choice) => {
      const c = parseAcpObject(choice)
      return c !== null && stringField(c, 'value') === variant
    })
    if (!hasVariant) continue
    const category = typeof option.category === 'string' ? option.category.toLowerCase() : ''
    const hit = { configId, value: variant }
    if (configId === 'effort' || category === 'thought_level' || /effort|reason|thought/.test(configId)) return hit
    if (fallback === null) fallback = hit
  }
  return fallback
}

/** 从 `session/new` 或 `session/set_config_option` 的 configOptions 里读 effort 选项是否支持该档位。 */
export function acpEffortSupports(configOptionsRaw: unknown, variant: string): { configId: string; value: string } | null {
  return acpReasoningConfigOption(configOptionsRaw, variant)
}

/** JSON-RPC error / prompt stopReason 的纯文本摘要（供既有失败分类复用）。 */
export function acpErrorText(errorRaw: unknown): string {
  const error = parseAcpObject(errorRaw)
  if (!error) return typeof errorRaw === 'string' ? errorRaw.trim() : ''
  const message = typeof error.message === 'string' ? error.message.trim() : ''
  const data = parseAcpObject(error.data)
  const dataMessage = data && typeof data.message === 'string' ? data.message.trim() : ''
  const dataName = data && typeof data.errorName === 'string' ? data.errorName.trim() : ''
  const dataCode = data && typeof data.errorCode === 'string' ? data.errorCode.trim() : ''
  const code = typeof error.code === 'number' && Number.isFinite(error.code) ? String(error.code) : ''
  return [code, message, dataName, dataCode, dataMessage]
    .filter((v, i, arr) => v !== '' && arr.indexOf(v) === i)
    .join(' ')
}
