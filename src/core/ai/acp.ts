/**
 * OpenCode ACP（Agent Client Protocol，JSON-RPC over stdio）纯映射层。
 *
 * 为什么用 ACP：`opencode run --format json` 只在每个 part 完成后发整块事件
 * （实测 v2.6.3 的 reasoning/text 都在生成结束后一次性到达），做不到逐字流式；
 * `opencode acp` 会持续推送 `agent_thought_chunk` / `agent_message_chunk` /
 * `tool_call` / `tool_call_update`，才能让思考与回答边生成边显示。
 */
import type { AiStreamEvent, AiToolStatus } from './stream.ts'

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

export interface AcpChildUpdateParams {
  rootSessionId: string
  childSessionId: string
  parentSessionId?: string
  depth?: number
  title?: string
  type?: string
  update?: unknown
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
  return {
    rootSessionId,
    childSessionId,
    ...(parentSessionId !== undefined ? { parentSessionId } : {}),
    ...(depth !== undefined ? { depth } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(obj.update !== undefined ? { update: obj.update } : {}),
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

function acpSubagentUpdateEvents(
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
    // 子代理内部工具只推进「运行中」进度；工具失败不等于子代理失败，终态由子代理自身事件决定
    return [{ ...base, status: 'running' }]
  }
  return []
}

/** 已证实属于子代理的 `opencode/session/child_update` 通知 → 子代理事件（未知/缺字段不透传）。 */
export function acpChildUpdateEvents(paramsRaw: unknown): AiStreamEvent[] {
  const params = acpChildUpdateParams(paramsRaw)
  if (!params) return []
  if (params.type !== 'update') return []
  const update = parseAcpObject(params.update)
  const meta = update ? acpChildSessionMeta(update) : null
  const name = params.title ?? meta?.title
  return acpSubagentUpdateEvents(params.childSessionId, name, params.update)
}

/**
 * 把一条 `session/update` 的 `update` 对象映射成统一的 AiStreamEvent。
 * 未知/非内容更新返回空数组；工具事件缺失 id 时由 `nextToolId` 兜底。
 */
export function acpUpdateEvents(updateRaw: unknown, nextToolId: () => string): AiStreamEvent[] {
  const update = parseAcpObject(updateRaw)
  if (!update) return []
  const childMeta = acpChildSessionMeta(update)
  if (childMeta) return acpSubagentUpdateEvents(childMeta.id, childMeta.title, update)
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
  return [event]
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
