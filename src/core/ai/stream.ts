/**
 * AI 流式事件契约、增量归并、HTTP SSE 解析与 CLI 结构化事件解码（纯逻辑、零 DOM）。
 *
 * 主进程把网络/子进程增量解成同一个事件流；渲染层用同一份判据归并，避免两边各写一套
 * 「什么是正文、什么是思考、什么是工具事件」。思考与工具事件只来自真实上游事件，
 * 不在缺数据时补造。
 */
import type { CliAgentId } from './config.ts'
import { extractAiErrorText } from './provider.ts'
import { normalizeAiUsage, type AiUsageTokens } from './output-speed.ts'
import {
  aiUsageFromExtra,
  mergeTokenUsageExtras,
  normalizeClaudeUsage,
  normalizeCodexUsage,
  normalizeDshUsage,
  normalizeHttpUsage,
  normalizeOpenCodeStepUsage,
  normalizePiUsage,
  type AiUsageExtra,
} from './token-usage.ts'
import {
  applyAiSubagentEvent, normalizeAiSubagentEvent,
  type AiSubagentEvent, type AiSubagentInfo, type AiSubagentStatus,
} from './subagents.ts'

export type AiToolStatus = 'running' | 'awaiting-approval' | 'success' | 'failed' | 'denied'

export interface AiToolInfo {
  id: string
  name: string
  args: string
  status: AiToolStatus
  output: string
  /** 真实耗时（毫秒），由调用方在工具状态从运行中落到终态时记录 */
  ms?: number
}

export type AiStreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | {
    type: 'tool'
    id: string
    name?: string
    args?: string
    status?: AiToolStatus
    output?: string
    error?: string
  }
  | { type: 'reset' }
  | { type: 'status'; state: 'reconnecting' }
  | AiSubagentEvent

export interface AssistantStreamState {
  text: string
  reasoning: string
  tools: AiToolInfo[]
  /** 提供方原生子代理的真实进度与回复（与主回答隔离，按 id 去重） */
  subagents: AiSubagentInfo[]
  approvalTool: string | null
  /** 最近一次真实事件种类；未收到任何事件时为 none */
  lastKind: 'none' | 'text' | 'reasoning' | 'tool'
  /** 当前尝试因连接中断重试中的真实状态（非助手内容） */
  notice: 'reconnecting' | null
}

export const AI_STREAM_TEXT_MAX = 200_000
export const AI_STREAM_REASONING_MAX = 50_000
export const AI_STREAM_TOOLS_MAX = 64
export const AI_TOOL_FIELD_MAX = 600

export function createAssistantStreamState(): AssistantStreamState {
  return { text: '', reasoning: '', tools: [], subagents: [], approvalTool: null, lastKind: 'none', notice: null }
}

function clipText(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(0, max) + '…'
}

export function sanitizeToolText(value: unknown, max = AI_TOOL_FIELD_MAX): string {
  if (value === undefined || value === null) return ''
  let text: string
  if (typeof value === 'string') text = value
  else if (typeof value === 'number' || typeof value === 'boolean') text = String(value)
  else {
    try {
      text = JSON.stringify(value)
    } catch {
      text = ''
    }
  }
  const clean = text
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return clipText(clean, max)
}

function sanitizeToolEvent(event: Extract<AiStreamEvent, { type: 'tool' }>): Extract<AiStreamEvent, { type: 'tool' }> {
  const id = typeof event.id === 'string' && event.id.trim() !== '' ? clipText(event.id.trim(), 120) : 'tool'
  const name = event.name === undefined ? undefined : clipText(sanitizeToolText(event.name, 120), 120)
  const args = event.args === undefined ? undefined : sanitizeToolText(event.args)
  const output = event.output === undefined ? undefined : sanitizeToolText(event.output)
  const error = event.error === undefined ? undefined : sanitizeToolText(event.error)
  return {
    type: 'tool',
    id,
    ...(name ? { name } : {}),
    ...(args !== undefined ? { args } : {}),
    ...(event.status !== undefined ? { status: event.status } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(error ? { error } : {}),
  }
}

export function normalizeAiStreamEvent(raw: unknown): AiStreamEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o.type === 'reset') return { type: 'reset' }
  if (o.type === 'status' && o.state === 'reconnecting') return { type: 'status', state: 'reconnecting' }
  if (o.type === 'subagent') return normalizeAiSubagentEvent(o)
  if (o.type === 'text' && typeof o.delta === 'string') {
    return o.delta === '' ? null : { type: 'text', delta: clipText(o.delta, AI_STREAM_TEXT_MAX) }
  }
  if (o.type === 'reasoning' && typeof o.delta === 'string') {
    return o.delta === '' ? null : { type: 'reasoning', delta: clipText(o.delta, AI_STREAM_REASONING_MAX) }
  }
  if (o.type === 'tool' && typeof o.id === 'string' && o.id.trim() !== '') {
    const status = o.status
    const validStatus = status === 'running' || status === 'awaiting-approval' || status === 'success'
      || status === 'failed' || status === 'denied'
    const base: Extract<AiStreamEvent, { type: 'tool' }> = {
      type: 'tool',
      id: o.id,
      ...(typeof o.name === 'string' ? { name: o.name } : {}),
      ...(typeof o.args === 'string' ? { args: o.args } : {}),
      ...(validStatus ? { status } : {}),
      ...(typeof o.output === 'string' ? { output: o.output } : {}),
      ...(typeof o.error === 'string' ? { error: o.error } : {}),
    }
    return sanitizeToolEvent(base)
  }
  return null
}

export interface AiStreamEnvelope {
  runId: string
  event: AiStreamEvent
}

export function parseAiStreamEnvelope(raw: unknown): AiStreamEnvelope | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (typeof o.runId !== 'string' || o.runId === '' || o.runId.length > 200) return null
  const event = normalizeAiStreamEvent(o.event)
  return event ? { runId: o.runId, event } : null
}

/** 主进程向渲染层发流前统一脱敏；身份字段（子会话/工具/提供方）必须原样保留以便去重与续接。 */
export function sanitizeAiStreamEventForIpc(
  event: AiStreamEvent,
  redact: (text: string) => string,
): AiStreamEvent {
  if (event.type === 'text' || event.type === 'reasoning') {
    return { type: event.type, delta: redact(event.delta) }
  }
  if (event.type === 'reset') return { type: 'reset' }
  if (event.type === 'status') return { type: 'status', state: event.state }
  if (event.type === 'subagent') {
    return {
      type: 'subagent',
      id: redact(event.id),
      ...(event.name !== undefined ? { name: redact(event.name) } : {}),
      ...(event.status !== undefined ? { status: event.status } : {}),
      ...(event.delta !== undefined ? { delta: redact(event.delta) } : {}),
      ...(event.text !== undefined ? { text: redact(event.text) } : {}),
      ...(event.error !== undefined ? { error: redact(event.error) } : {}),
      ...(event.task !== undefined ? { task: redact(event.task) } : {}),
      ...(event.childSessionId !== undefined ? { childSessionId: event.childSessionId } : {}),
      ...(event.toolId !== undefined ? { toolId: event.toolId } : {}),
      ...(event.provider !== undefined ? { provider: event.provider } : {}),
      ...(event.providerInstance !== undefined ? { providerInstance: event.providerInstance } : {}),
    }
  }
  return {
    type: 'tool',
    id: redact(event.id),
    ...(event.name !== undefined ? { name: redact(event.name) } : {}),
    ...(event.args !== undefined ? { args: redact(event.args) } : {}),
    ...(event.status !== undefined ? { status: event.status } : {}),
    ...(event.output !== undefined ? { output: redact(event.output) } : {}),
    ...(event.error !== undefined ? { error: redact(event.error) } : {}),
  }
}

export function applyAiStreamEvent(
  state: AssistantStreamState,
  raw: AiStreamEvent,
): AssistantStreamState {
  const event = normalizeAiStreamEvent(raw)
  if (!event) return state
  if (event.type === 'reset') return createAssistantStreamState()
  if (event.type === 'status') return { ...state, notice: 'reconnecting' }
  if (event.type === 'subagent') {
    const subagents = applyAiSubagentEvent(state.subagents, event)
    return subagents === state.subagents ? state : { ...state, subagents }
  }
  if (event.type === 'text') {
    return { ...state, text: clipText(state.text + event.delta, AI_STREAM_TEXT_MAX), notice: null, lastKind: 'text' }
  }
  if (event.type === 'reasoning') {
    return { ...state, reasoning: clipText(state.reasoning + event.delta, AI_STREAM_REASONING_MAX), notice: null, lastKind: 'reasoning' }
  }
  const tools = [...state.tools]
  let index = tools.findIndex(tool => tool.id === event.id)
  if (index < 0) {
    // 审批钩子可能先用 approval:<id> 建出占位卡；真实工具事件同名到来时就地接管，避免重复两张卡。
    index = tools.findIndex(tool => tool.id.startsWith('approval:')
      && event.name !== undefined && tool.name === event.name)
    if (index >= 0) {
      tools[index] = { ...tools[index]!, id: event.id }
    }
  }
  if (index >= 0) {
    const prev = tools[index]!
    const nextStatus = event.status !== undefined
      && !(prev.status === 'denied' && event.status === 'failed')
      ? event.status
      : prev.status
    const next: AiToolInfo = {
      ...prev,
      ...(event.name !== undefined && event.name !== '' ? { name: event.name } : {}),
      ...(event.args !== undefined ? { args: event.args } : {}),
      status: nextStatus,
      ...(event.output !== undefined ? { output: event.output } : {}),
    }
    if (event.error) next.output = next.output ? `${next.output} · ${event.error}` : event.error
    tools[index] = next
  } else {
    if (tools.length >= AI_STREAM_TOOLS_MAX) return { ...state, tools, lastKind: 'tool', notice: null }
    tools.push({
      id: event.id,
      name: event.name ?? 'tool',
      args: event.args ?? '',
      status: event.status ?? 'running',
      output: event.error ?? event.output ?? '',
    })
  }
  const activeApproval = tools.find(tool => tool.status === 'awaiting-approval')?.name ?? null
  return { ...state, tools, approvalTool: activeApproval, lastKind: 'tool', notice: null }
}

export function nextToolId(seq: number): string {
  return `cli-tool-${seq}`
}

/**
 * 从证据问答的流式 JSON 原文里提取 `answer` 字符串的已到达前缀。
 * 只用于流式预览；最终回答仍以完整 JSON 解析与引用核对为准，解析不完整时返回已解出的部分。
 */
export function extractStreamingJsonAnswer(raw: string): string {
  if (typeof raw !== 'string' || raw === '') return ''
  const key = /"answer"\s*:\s*"/.exec(raw)
  if (!key) return ''
  let out = ''
  for (let i = key.index + key[0].length; i < raw.length; i++) {
    const ch = raw[i]!
    if (ch === '"') break
    if (ch !== '\\') {
      out += ch
      continue
    }
    const next = raw[i + 1]
    if (next === undefined) break
    if (next === 'u') {
      const hex = raw.slice(i + 2, i + 6)
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) break
      out += String.fromCharCode(parseInt(hex, 16))
      i += 5
      continue
    }
    const map: Record<string, string> = {
      '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t',
    }
    if (next in map) {
      out += map[next]!
      i += 1
      continue
    }
    break
  }
  return out
}

/* ------------------------------------------------------------ HTTP SSE 解码 */

export interface ChatSseDecoder {
  push(chunk: string): AiStreamEvent[]
  end(): AiStreamEvent[]
  /** 收到终止 error 事件/JSON 时的错误摘要（只供内部分类，不作正文，也不直接上屏） */
  errorText(): string
  /** 收到明确的 `[DONE]` 终止标记：外层可停止读取并释放底层响应体 */
  done(): boolean
  /** 协议层已完整结束（`[DONE]` 或 finish_reason）；EOF 时据此拒绝半截流 */
  complete(): boolean
  result(options?: { allowTruncated?: boolean }): {
    text: string | null
    usage?: AiUsageTokens
  }
}

function errorTextOf(value: unknown, depth = 0): string {
  if (typeof value === 'string') return value.trim()
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (depth > 4) return ''
  if (Array.isArray(value)) {
    return value.map(item => errorTextOf(item, depth + 1)).filter(Boolean).join(' ').trim()
  }
  if (typeof value !== 'object') return ''
  const o = value as Record<string, unknown>
  const parts: string[] = []
  for (const key of ['code', 'type', 'message', 'detail', 'error_description']) {
    const v = o[key]
    if (typeof v === 'string' && v.trim() !== '') parts.push(v.trim())
  }
  if (o.error !== undefined) {
    const nested = errorTextOf(o.error, depth + 1)
    if (nested !== '') parts.push(nested)
  }
  if (parts.length > 0) return parts.join(' ').trim()
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}

function textPartsOf(content: unknown): { text: string; reasoning: string } | null {
  if (typeof content === 'string') return { text: content, reasoning: '' }
  if (!Array.isArray(content)) return null
  let text = ''
  let reasoning = ''
  let found = false
  for (const part of content) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue
    const p = part as Record<string, unknown>
    const type = typeof p.type === 'string' ? p.type : ''
    const value = typeof p.text === 'string'
      ? p.text
      : p.text && typeof p.text === 'object' && typeof (p.text as { value?: unknown }).value === 'string'
        ? String((p.text as { value: string }).value)
        : null
    if (value === null) continue
    found = true
    if (/^(?:reasoning|thinking|redacted_reasoning|analysis)$/i.test(type)) reasoning += value
    else text += value
  }
  return found ? { text, reasoning } : null
}

function extractReasoningField(obj: Record<string, unknown>): string {
  for (const key of ['reasoning_content', 'reasoning', 'thinking', 'reasoning_details', 'reasoning_summary', 'analysis']) {
    const value = obj[key]
    if (value === undefined || value === null) continue
    const parts: string[] = []
    appendNestedText(value, parts)
    const text = parts.join('')
    if (text !== '') return text
  }
  return ''
}

const THINK_OPEN = /<(think|thinking|thought|reasoning)>/i

export interface ThinkTagSplitter {
  push: (chunk: string) => { text: string; reasoning: string }
  /** 流结束：把为了等标签补齐而扣着的尾巴交出来 */
  end: () => { text: string; reasoning: string }
}

/**
 * **正文开头的 `<think>…</think>` 是思考，不是回答**：本地模型与不少中转端点没有独立的思考字段，
 * 直接把它写进正文。只认回答最前面的那一段——正文中间出现的标签是用户在聊标签本身。
 * 标签可能被切在两个分片里，所以可能是半个标签的尾巴先扣着。
 */
export function createThinkTagSplitter(): ThinkTagSplitter {
  let state: 'start' | 'think' | 'text' = 'start'
  let close = ''
  let held = ''
  const run = (final: boolean): { text: string; reasoning: string } => {
    let reasoning = ''
    if (state === 'start') {
      const body = held.trimStart()
      const open = THINK_OPEN.exec(body)
      if (open?.index === 0) {
        close = `</${open[1]!.toLowerCase()}>`
        held = body.slice(open[0].length)
        state = 'think'
      } else if (!final && (body === '' || (body.length < 11 && body.startsWith('<') && !body.includes('>')))) {
        return { text: '', reasoning: '' }
      } else state = 'text'
    }
    if (state === 'think') {
      const at = held.toLowerCase().indexOf(close)
      if (at < 0) {
        // 尾巴可能是闭合标签的前半截：最多扣这么长
        let keep = 0
        if (!final) for (let n = Math.min(close.length - 1, held.length); n > 0; n--) if (close.startsWith(held.slice(-n).toLowerCase())) { keep = n; break }
        reasoning = held.slice(0, held.length - keep)
        held = held.slice(held.length - keep)
        return { text: '', reasoning }
      }
      reasoning = held.slice(0, at)
      held = held.slice(at + close.length).trimStart()
      state = 'text'
    }
    const text = held
    held = ''
    return { text, reasoning }
  }
  return {
    push: (chunk) => {
      held += chunk
      return run(false)
    },
    end: () => run(true),
  }
}

export function createChatSseDecoder(): ChatSseDecoder {
  const think = createThinkTagSplitter()
  let buffer = ''
  let dataLines: string[] = []
  let seenDone = false
  let sawFinish = false
  let sawText = false
  let sawMessage = false
  let truncated = false
  let failed = false
  let capturedErrorText = ''
  let text = ''
  let messageText = ''
  let sawReasoning = false
  let usage: AiUsageTokens | undefined

  const noteError = (value: unknown): void => {
    const raw = errorTextOf(value)
    if (raw === '') return
    const next = sanitizeToolText(raw, 2000)
    if (next === '' || capturedErrorText.includes(next)) return
    capturedErrorText = capturedErrorText === '' ? next : `${capturedErrorText} ${next}`.slice(0, 4000)
  }

  const handleObject = (o: Record<string, unknown>, events: AiStreamEvent[]): void => {
    if (o.type === 'error' || o.type === 'response.failed') {
      failed = true
      const response = o.response && typeof o.response === 'object' && !Array.isArray(o.response)
        ? o.response as Record<string, unknown>
        : null
      noteError(o.error ?? response?.error ?? o.message ?? o)
      return
    }
    if (o.error !== undefined && o.choices === undefined) {
      failed = true
      noteError(o.error)
      return
    }
    if (failed) return
    const rawUsage = o.usage
    if (rawUsage && typeof rawUsage === 'object' && !Array.isArray(rawUsage)) {
      const extra = normalizeHttpUsage(rawUsage, 'http.sse.usage')
      const next = aiUsageFromExtra(extra) ?? normalizeAiUsage(rawUsage)
      if (next) usage = next
    }
    const choices = o.choices
    if (!Array.isArray(choices) || choices.length === 0) return
    const first = choices[0]
    if (!first || typeof first !== 'object' || Array.isArray(first)) return
    const choice = first as Record<string, unknown>
    if (typeof choice.finish_reason === 'string' && choice.finish_reason !== '') sawFinish = true
    if (choice.finish_reason === 'length' || choice.finish_reason === 'content_filter') truncated = true
    const delta = choice.delta && typeof choice.delta === 'object' && !Array.isArray(choice.delta)
      ? choice.delta as Record<string, unknown>
      : null
    if (delta) {
      const parts = textPartsOf(delta.content)
      const reasoningField = extractReasoningField(delta)
      const split = think.push(parts?.text ?? '')
      const reasoning = `${reasoningField}${parts?.reasoning ?? ''}${split.reasoning}`
      if (reasoning !== '') {
        sawReasoning = true
        events.push({ type: 'reasoning', delta: reasoning })
      }
      if (parts !== null) {
        sawText = true
        text += split.text
        if (split.text !== '') events.push({ type: 'text', delta: split.text })
      }
    }
    const message = choice.message && typeof choice.message === 'object' && !Array.isArray(choice.message)
      ? choice.message as Record<string, unknown>
      : null
    if (message) {
      const parts = textPartsOf(message.content)
      if (parts !== null) {
        sawMessage = true
        const whole = createThinkTagSplitter()
        const head = whole.push(parts.text)
        const tail = whole.end()
        messageText = head.text + tail.text
        const thought = `${extractReasoningField(message)}${parts.reasoning}${head.reasoning}${tail.reasoning}`
        // 流里已经给过的，收尾那份整段会再重复一次
        if (thought !== '' && !sawReasoning) events.push({ type: 'reasoning', delta: thought })
      }
    } else if (typeof choice.text === 'string') {
      sawMessage = true
      messageText = choice.text
    }
  }

  const dispatch = (events: AiStreamEvent[]): void => {
    if (dataLines.length === 0) return
    const raw = dataLines.join('\n').trim()
    dataLines = []
    if (raw === '' || raw === '[DONE]') {
      if (raw === '[DONE]') seenDone = true
      return
    }
    if (seenDone) return
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      handleObject(parsed as Record<string, unknown>, events)
    }
  }

  const processLine = (line: string, events: AiStreamEvent[]): void => {
    const clean = line.endsWith('\r') ? line.slice(0, -1) : line
    if (clean === '') {
      dispatch(events)
      return
    }
    if (clean.startsWith(':')) return
    if (clean.startsWith('data:')) {
      dataLines.push(clean.slice(5).replace(/^ /, ''))
      return
    }
    if (clean.startsWith('event:') || clean.startsWith('id:') || clean.startsWith('retry:')) return
    // 某些端点在 SSE 流里夹了普通 JSON 行；只有没有待处理 data 时才按一条响应解析。
    if (dataLines.length === 0 && clean.trimStart().startsWith('{')) {
      dataLines.push(clean.trim())
      dispatch(events)
    }
  }

  return {
    push(chunk) {
      const events: AiStreamEvent[] = []
      if (seenDone && buffer === '' && dataLines.length === 0) return events
      buffer += chunk
      let start = 0
      for (;;) {
        const nl = buffer.indexOf('\n', start)
        if (nl < 0) break
        processLine(buffer.slice(start, nl), events)
        start = nl + 1
      }
      buffer = buffer.slice(start)
      return events
    },
    end() {
      const events: AiStreamEvent[] = []
      if (buffer !== '') {
        processLine(buffer, events)
        buffer = ''
      }
      dispatch(events)
      const rest = think.end()
      if (rest.reasoning !== '') events.push({ type: 'reasoning', delta: rest.reasoning })
      if (rest.text !== '') {
        text += rest.text
        events.push({ type: 'text', delta: rest.text })
      }
      return events
    },
    errorText() {
      return capturedErrorText
    },
    done() {
      return seenDone
    },
    complete() {
      return seenDone || sawFinish
    },
    result(options) {
      if (failed) return { text: null }
      if (truncated && options?.allowTruncated !== true) return { text: null }
      const final = sawText ? text : sawMessage ? messageText : null
      if (final === null) return { text: null }
      return { text: final, ...(usage ? { usage } : {}) }
    },
  }
}

/* ------------------------------------------------------------ CLI 事件解码 */

export interface CliStreamDecoder {
  push(chunk: string): AiStreamEvent[]
  end(): AiStreamEvent[]
  /** 收尾后的完整回答原文（与旧 parseCliChatOutput 口径一致，失败或只有工具事件时为空串） */
  text(): string
  /** 上游真实 usage（只在事件带真实用量时存在；缺省不造数） */
  usage(): AiUsageTokens | undefined
  /** 终止错误事件摘要（仅用于失败分类，不直接上屏） */
  errorText(): string
  /** 仅收到合法结构化协议帧且无未识别 stdout 文本（用于空正文工具轮放行判据） */
  structuredOnly(): boolean
  /** 未识别的 stdout 行（供空正文工具轮分类，不伪造正文） */
  strayText(): string
}

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g

function parseJsonLine(line: string): Record<string, unknown> | null {
  const t = line.trim()
  if (!t.startsWith('{')) return null
  try {
    const parsed: unknown = JSON.parse(t)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function objectField(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function stringField(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

function appendNestedText(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    if (value !== '') out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) appendNestedText(item, out)
    return
  }
  const obj = objectField(value)
  if (!obj) return
  if (typeof obj.text === 'string') {
    appendNestedText(obj.text, out)
    return
  }
  if (typeof obj.value === 'string') {
    appendNestedText(obj.value, out)
    return
  }
  if (obj.content !== undefined) appendNestedText(obj.content, out)
}

/** Codex/Claude 的 reasoning 文本字段随版本变化，按真实字段形态依次提取（不重复拼接）。 */
function reasoningTextOf(item: Record<string, unknown>): string {
  const fields = [
    item.text,
    item.summary,
    item.summary_text,
    item.summaryText,
    item.content,
    item.raw_content,
    item.rawContent,
    item.reasoning,
  ]
  for (const field of fields) {
    if (field === undefined || field === null) continue
    const parts: string[] = []
    appendNestedText(field, parts)
    const text = parts.join('')
    if (text.trim() !== '') return text
  }
  return ''
}

function toolOutputOf(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (Array.isArray(value)) return toolOutputText({ content: value })
  return toolOutputText(value)
}

function toolOutputText(value: unknown): string {
  if (typeof value === 'string') return sanitizeToolText(value)
  const obj = objectField(value)
  if (!obj) return sanitizeToolText(value)
  const content = obj.content
  if (Array.isArray(content)) {
    const pieces: string[] = []
    for (const item of content) {
      const part = objectField(item)
      if (!part) continue
      if (typeof part.text === 'string') pieces.push(part.text)
    }
    if (pieces.length) return sanitizeToolText(pieces.join(' '))
  }
  if (typeof obj.text === 'string') return sanitizeToolText(obj.text)
  if (typeof obj.message === 'string') return sanitizeToolText(obj.message)
  return sanitizeToolText(obj)
}

function toolStatusOf(eventType: string, item: Record<string, unknown>): AiToolStatus {
  if (item.error || item.status === 'failed' || item.status === 'error' || item.status === 'denied') return 'failed'
  if (item.status === 'awaiting-approval' || item.status === 'pending') return 'awaiting-approval'
  if (eventType.includes('started') || eventType.includes('start') || eventType.includes('delta') || eventType.includes('update')) return 'running'
  if (item.status === 'completed' || eventType.includes('completed') || eventType.includes('done')) return 'success'
  return 'running'
}

export function createCliStreamDecoder(agent: CliAgentId): CliStreamDecoder {
  let buffer = ''
  let raw = ''
  let mode: 'json' | 'plain' | 'auto' = agent === 'opencode' ? 'json' : agent === 'deepseek-harness' ? 'auto' : 'json'
  let sawStructured = false
  let streamedAnswer = ''
  let explicitFinal: string | null = null
  let codexLastAgentMessage: string | null = null
  let claudeAssistantText = ''
  let claudeStreamedForMessage = ''
  let claudeThinkingStreamed = ''
  let piStreamedText = ''
  let piStreamedThinking = ''
  let piFinalText: string | null = null
  let toolSeq = 0
  const itemTexts = new Map<string, string>()
  /** Claude：task_started 的 tool_use_id → task_id（子帧 parent_tool_use_id 归属） */
  const claudeTaskByTool = new Map<string, string>()
  const claudeToolByTask = new Map<string, string>()
  const claudeChildStreamed = new Map<string, string>()
  /** Codex：已由 collabAgentToolCall / subAgentActivity 证实的子线程 id */
  const codexSubagentIds = new Set<string>()
  const codexStatusOf = (raw: string): AiSubagentStatus | undefined => {
    if (raw === 'pendingInit' || raw === 'running') return 'running'
    if (raw === 'completed') return 'completed'
    if (raw === 'errored' || raw === 'notFound') return 'failed'
    if (raw === 'interrupted' || raw === 'shutdown') return 'cancelled'
    return undefined
  }
  const emitSubagent = (event: Omit<AiSubagentEvent, 'type'>): void => {
    events.push({ type: 'subagent', ...event })
  }
  let openCodeMode: 'pending' | 'json' | 'plain' = 'pending'
  let openCodeBuf = ''
  let openCodeFailed = false
  let openCodeToolSeq = 0
  const openCodeParts = new Map<string, { text: string; mode: 'unknown' | 'delta' | 'cumulative' }>()
  const openCodeTaskIds = new Map<string, string>()
  const strayLines: string[] = []
  let strayChars = 0
  let failed = false
  const terminalErrors: string[] = []
  let usage: AiUsageTokens | undefined
  let usageExtra: AiUsageExtra | undefined
  const seenOpenCodeSteps = new Set<string>()
  const seenPiMessages = new Set<string>()
  const syncUsageFromExtra = (): void => {
    const merged = aiUsageFromExtra(usageExtra)
    if (merged) usage = merged
  }
  const recordUsage = (raw: unknown): void => {
    const extra = agent === 'claude'
      ? normalizeClaudeUsage(raw)
      : agent === 'codex'
        ? normalizeCodexUsage(raw)
        : agent === 'deepseek-harness'
          ? normalizeDshUsage(raw)
          : undefined
    if (extra) {
      usageExtra = extra
      syncUsageFromExtra()
      return
    }
    const next = normalizeAiUsage(raw)
    if (next) usage = next
  }
  const accumulateUsage = (raw: unknown, dedupeKey?: string): void => {
    if (agent === 'opencode') {
      if (dedupeKey !== undefined) {
        if (seenOpenCodeSteps.has(dedupeKey)) return
        seenOpenCodeSteps.add(dedupeKey)
      }
      const extra = normalizeOpenCodeStepUsage(raw)
      if (extra) {
        usageExtra = mergeTokenUsageExtras(usageExtra, extra)
        syncUsageFromExtra()
        return
      }
    } else if (agent === 'pi' || agent === 'oh-my-pi') {
      if (dedupeKey !== undefined) {
        if (seenPiMessages.has(dedupeKey)) return
        seenPiMessages.add(dedupeKey)
      }
      const source = agent === 'oh-my-pi' ? 'oh-my-pi.message_end.usage' : 'pi.message_end.usage'
      const extra = normalizePiUsage(raw, agent, source)
      if (extra) {
        usageExtra = mergeTokenUsageExtras(usageExtra, extra)
        syncUsageFromExtra()
        return
      }
    }
    const next = normalizeAiUsage(raw)
    if (!next) return
    const prev = usage
    const input = prev?.input !== undefined || next.input !== undefined ? (prev?.input ?? 0) + (next.input ?? 0) : undefined
    const output = prev?.output !== undefined || next.output !== undefined ? (prev?.output ?? 0) + (next.output ?? 0) : undefined
    usage = {
      ...(input !== undefined ? { input } : {}),
      ...(output !== undefined ? { output } : {}),
    }
  }
  /**
   * 后续真实回答接管：OpenCode 出现新的非空 text、DSH 出现非空 final 时，清除更早的 error 锁定。
   * 错误之后没有新回答（或 Codex/Claude 的终止错误）仍按失败处理，不把半截输出当成功。
   */
  const recoverCliFailure = (): void => {
    if (!failed && !openCodeFailed) return
    failed = false
    openCodeFailed = false
    terminalErrors.length = 0
  }
  const recordCliError = (raw: unknown, warning = false): void => {
    if (warning) return
    const message = sanitizeToolText(extractAiErrorText(raw), 2000)
    if (message !== '' && !terminalErrors.includes(message) && terminalErrors.length < 4) terminalErrors.push(message)
  }

  const events: AiStreamEvent[] = []

  const emitText = (delta: string): void => {
    if (delta === '') return
    streamedAnswer += delta
    events.push({ type: 'text', delta })
  }
  const emitReasoning = (delta: string): void => {
    if (delta === '') return
    events.push({ type: 'reasoning', delta })
  }
  const emitTool = (event: Extract<AiStreamEvent, { type: 'tool' }>): void => {
    events.push(event)
  }
  const suffixFor = (key: string, full: string): string => {
    const prev = itemTexts.get(key) ?? ''
    if (prev === full) return ''
    itemTexts.set(key, full)
    if (full.startsWith(prev)) return full.slice(prev.length)
    return full
  }

  const handleCodexItem = (eventType: string, item: Record<string, unknown>, threadId = ''): void => {
    const type = typeof item.type === 'string' ? item.type : ''
    const id = typeof item.id === 'string' && item.id !== '' ? item.id : `item-${itemTexts.size + 1}`
    if (type === 'collabAgentToolCall') {
      const receiverIds = Array.isArray(item.receiverThreadIds)
        ? item.receiverThreadIds.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
        : []
      for (const receiver of receiverIds) {
        codexSubagentIds.add(receiver)
        emitSubagent({ id: receiver, status: 'running' })
      }
      const states = objectField(item.agentsStates)
      if (states) {
        for (const [childId, rawState] of Object.entries(states)) {
          const state = objectField(rawState)
          if (!state) continue
          codexSubagentIds.add(childId)
          const status = codexStatusOf(typeof state.status === 'string' ? state.status : '')
          const message = typeof state.message === 'string' && state.message.trim() !== '' ? state.message : undefined
          emitSubagent({
            id: childId,
            ...(status !== undefined ? { status } : {}),
            ...(message !== undefined && status !== 'failed' ? { text: message } : {}),
            ...(message !== undefined && status === 'failed' ? { error: message } : {}),
          })
        }
      }
      return
    }
    if (type === 'subAgentActivity') {
      const agentId = typeof item.agentThreadId === 'string' ? item.agentThreadId.trim() : ''
      if (agentId === '') return
      const kind = typeof item.kind === 'string' ? item.kind : ''
      const path = typeof item.agentPath === 'string' && item.agentPath.trim() !== '' ? item.agentPath.trim() : undefined
      if (kind === 'started') {
        codexSubagentIds.add(agentId)
        emitSubagent({ id: agentId, ...(path !== undefined ? { name: path } : {}), status: 'running' })
      } else if (codexSubagentIds.has(agentId)) {
        if (kind === 'completed') emitSubagent({ id: agentId, status: 'completed' })
        else if (kind === 'interrupted') emitSubagent({ id: agentId, status: 'cancelled' })
      }
      return
    }
    if (threadId !== '' && codexSubagentIds.has(threadId)) {
      // 子线程自己的事件不得混入主回答或改写主最终正文
      if (type === 'agent_message') {
        const value = typeof item.text === 'string' ? item.text : typeof item.message === 'string' ? item.message : null
        if (value !== null) {
          const delta = suffixFor(`sub:${threadId}:${id}`, value)
          if (delta !== '') emitSubagent({ id: threadId, delta })
        }
      }
      return
    }
    if (type === 'error') {
      const warning = item.severity === 'warning'
      recordCliError(item.message ?? item, warning)
      if (!warning) failed = true
      return
    }
    if (type === 'agent_message') {
      const value = typeof item.text === 'string' ? item.text : typeof item.message === 'string' ? item.message : null
      if (value === null) return
      codexLastAgentMessage = value
      const delta = suffixFor(`msg:${id}`, value)
      if (delta !== '') emitText(delta)
      return
    }
    if (type === 'reasoning' || type === 'agent_reasoning') {
      const value = reasoningTextOf(item)
      if (value === '') return
      const delta = suffixFor(`reason:${id}`, value)
      if (delta !== '') emitReasoning(delta)
      return
    }
    if (type === 'mcp_tool_call' || type === 'command_execution' || type === 'function_call'
      || type === 'custom_tool_call' || type === 'web_search_call' || type === 'file_change') {
      const server = typeof item.server === 'string' ? item.server : ''
      const tool = typeof item.tool === 'string' ? item.tool : ''
      const name = type === 'mcp_tool_call'
        ? (tool || 'mcp_tool_call')
        : type === 'command_execution'
          ? 'command_execution'
          : (typeof item.name === 'string' && item.name !== '' ? item.name : type)
      const args = sanitizeToolText(item.arguments ?? item.args ?? item.input ?? item.command ?? (server && tool ? undefined : item.args))
      const hasError = item.error !== undefined && item.error !== null
      const status = toolStatusOf(eventType, item)
      const output = hasError
        ? undefined
        : item.result !== undefined ? toolOutputText(item.result)
          : item.aggregated_output !== undefined ? toolOutputText(item.aggregated_output)
            : item.output !== undefined ? toolOutputText(item.output) : undefined
      emitTool({
        type: 'tool',
        id,
        name,
        ...(args !== '' ? { args } : {}),
        status,
        ...(output !== undefined ? { output } : {}),
        ...(hasError ? { error: toolOutputText(item.error) } : {}),
      })
    }
  }

  const handleClaude = (o: Record<string, unknown>): void => {
    const type = typeof o.type === 'string' ? o.type : ''
    const parentTool = typeof o.parent_tool_use_id === 'string' && o.parent_tool_use_id !== ''
      ? o.parent_tool_use_id
      : null
    const subagentId = parentTool === null
      ? null
      : (claudeTaskByTool.get(parentTool) ?? `task-tool:${parentTool}`)
    if (type === 'system') {
      const subtype = typeof o.subtype === 'string' ? o.subtype : ''
      if (subtype === 'task_started' || subtype === 'task_progress' || subtype === 'task_notification') {
        const taskId = typeof o.task_id === 'string' ? o.task_id.trim() : ''
        if (taskId === '') return
        const toolUseId = typeof o.tool_use_id === 'string' ? o.tool_use_id.trim() : ''
        if (toolUseId !== '') {
          claudeTaskByTool.set(toolUseId, taskId)
          claudeToolByTask.set(taskId, toolUseId)
        }
        const linkedToolId = toolUseId !== '' ? toolUseId : claudeToolByTask.get(taskId)
        const description = typeof o.description === 'string' && o.description.trim() !== ''
          ? o.description.trim()
          : undefined
        if (subtype === 'task_started') {
          emitSubagent({
            id: taskId,
            ...(description !== undefined ? { name: description } : {}),
            status: 'running',
            ...(linkedToolId !== undefined ? { toolId: linkedToolId } : {}),
          })
          return
        }
        if (subtype === 'task_progress') {
          // 进度帧只有描述/进度，不得当作子代理正文
          emitSubagent({
            id: taskId,
            status: 'running',
            ...(linkedToolId !== undefined ? { toolId: linkedToolId } : {}),
          })
          return
        }
        const rawStatus = typeof o.status === 'string' ? o.status.trim().toLowerCase() : ''
        const status: AiSubagentStatus | undefined = rawStatus === 'completed' ? 'completed'
          : rawStatus === 'failed' ? 'failed'
            : rawStatus === 'stopped' || rawStatus === 'cancelled' ? 'cancelled'
              : undefined
        const summary = typeof o.summary === 'string' && o.summary.trim() !== '' ? o.summary : ''
        emitSubagent({
          id: taskId,
          ...(status !== undefined ? { status } : {}),
          ...(summary !== '' ? { text: summary } : {}),
          ...(linkedToolId !== undefined ? { toolId: linkedToolId } : {}),
        })
        return
      }
      return
    }
    if (type === 'error') {
      recordCliError(o.error ?? o.message ?? o)
      failed = true
      explicitFinal = ''
      return
    }
    if (type === 'stream_event') {
      const inner = objectField(o.event)
      if (!inner) return
      const innerType = typeof inner.type === 'string' ? inner.type : ''
      if (innerType === 'content_block_delta') {
        const delta = objectField(inner.delta)
        if (!delta) return
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          if (subagentId !== null) {
            const prev = claudeChildStreamed.get(subagentId) ?? ''
            claudeChildStreamed.set(subagentId, prev + delta.text)
            emitSubagent({ id: subagentId, delta: delta.text })
          } else {
            claudeStreamedForMessage += delta.text
            emitText(delta.text)
          }
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          if (subagentId === null) {
            claudeThinkingStreamed += delta.thinking
            emitReasoning(delta.thinking)
          }
        } else if (delta.type === 'reasoning_delta') {
          const value = typeof delta.reasoning === 'string' ? delta.reasoning
            : typeof delta.text === 'string' ? delta.text
              : typeof delta.thinking === 'string' ? delta.thinking : ''
          if (value !== '' && subagentId === null) {
            claudeThinkingStreamed += value
            emitReasoning(value)
          }
        }
      } else if (innerType === 'content_block_start') {
        const block = objectField(inner.content_block)
        if (block?.type === 'tool_use') {
          if (subagentId !== null) {
            emitSubagent({ id: subagentId, status: 'running' })
          } else {
            const id = typeof block.id === 'string' && block.id !== '' ? block.id : `tool-${++toolSeq}`
            const name = typeof block.name === 'string' ? block.name : 'tool'
            emitTool({ type: 'tool', id, name, status: 'running', ...(block.input !== undefined ? { args: sanitizeToolText(block.input) } : {}) })
          }
        }
      }
      return
    }
    if (type === 'assistant') {
      const message = objectField(o.message)
      const content = message && Array.isArray(message.content) ? message.content : []
      let fullText = ''
      let fullThinking = ''
      const toolBlocks: Record<string, unknown>[] = []
      for (const rawBlock of content) {
        const block = objectField(rawBlock)
        if (!block) continue
        if (block.type === 'text' && typeof block.text === 'string') fullText += block.text
        else if (block.type === 'thinking' && typeof block.thinking === 'string') fullThinking += block.thinking
        else if (block.type === 'tool_use') toolBlocks.push(block)
      }
      if (subagentId !== null) {
        if (fullText !== '') {
          const streamed = claudeChildStreamed.get(subagentId) ?? ''
          const delta = fullText.startsWith(streamed) ? fullText.slice(streamed.length) : (streamed === '' ? fullText : '')
          if (delta !== '') emitSubagent({ id: subagentId, delta })
          claudeChildStreamed.set(subagentId, fullText)
        }
        if (toolBlocks.length > 0) emitSubagent({ id: subagentId, status: 'running' })
        return
      }
      if (fullText !== '') {
        let delta = ''
        if (fullText.startsWith(claudeStreamedForMessage)) delta = fullText.slice(claudeStreamedForMessage.length)
        else if (claudeStreamedForMessage === '') delta = fullText
        if (delta !== '') emitText(delta)
        claudeStreamedForMessage = fullText
        claudeAssistantText += (claudeAssistantText === '' ? '' : '\n') + fullText
      }
      if (fullThinking !== '') {
        let delta = ''
        if (fullThinking.startsWith(claudeThinkingStreamed)) delta = fullThinking.slice(claudeThinkingStreamed.length)
        else if (claudeThinkingStreamed === '') delta = fullThinking
        if (delta !== '') emitReasoning(delta)
        claudeThinkingStreamed = fullThinking
      }
      for (const block of toolBlocks) {
        const id = typeof block.id === 'string' && block.id !== '' ? block.id : `tool-${++toolSeq}`
        const name = typeof block.name === 'string' ? block.name : 'tool'
        emitTool({
          type: 'tool',
          id,
          name,
          status: 'running',
          ...(block.input !== undefined ? { args: sanitizeToolText(block.input) } : {}),
        })
      }
      claudeStreamedForMessage = ''
      claudeThinkingStreamed = ''
      return
    }
    if (type === 'user') {
      if (subagentId !== null) return
      const message = objectField(o.message)
      const content = message && Array.isArray(message.content) ? message.content : []
      for (const rawBlock of content) {
        const block = objectField(rawBlock)
        if (!block || block.type !== 'tool_result') continue
        const id = typeof block.tool_use_id === 'string' && block.tool_use_id !== '' ? block.tool_use_id : `tool-${toolSeq}`
        const output = toolOutputText(block.content ?? block.output)
        emitTool({
          type: 'tool',
          id,
          status: block.is_error === true ? 'failed' : 'success',
          ...(output !== '' ? { output } : {}),
        })
      }
      return
    }
    if (type === 'result') {
      if (subagentId !== null) return
      const isError = o.is_error === true || (typeof o.subtype === 'string' && /^error/i.test(o.subtype))
      if (isError) {
        recordCliError(o.error ?? o.result ?? o.message ?? o)
        failed = true
        explicitFinal = ''
        return
      }
      recordUsage(o.usage)
      if (typeof o.result === 'string') {
        explicitFinal = o.result
        if (streamedAnswer === '') emitText(o.result)
        else if (o.result.startsWith(streamedAnswer)) {
          const delta = o.result.slice(streamedAnswer.length)
          if (delta !== '') emitText(delta)
        }
      } else if (o.error !== undefined && o.error !== null) {
        recordCliError(o.error)
        failed = true
        explicitFinal = ''
      }
    }
  }

  const handleDsh = (o: Record<string, unknown>): void => {
    const type = typeof o.type === 'string' ? o.type : ''
    if (type === 'error') {
      recordCliError(o.error ?? o.message ?? o.text ?? o)
      failed = true
      explicitFinal = ''
      return
    }
    if (type === 'thinking' || type === 'reasoning') {
      const value = reasoningTextOf(o)
      if (value !== '') emitReasoning(value)
      return
    }
    if (type === 'final') {
      const value = typeof o.text === 'string' ? o.text : typeof o.message === 'string' ? o.message : null
      if (value === null) return
      if (value.trim() !== '') recoverCliFailure()
      recordUsage(o.usage)
      explicitFinal = value
      if (streamedAnswer === '') emitText(value)
      else if (value.startsWith(streamedAnswer)) {
        const delta = value.slice(streamedAnswer.length)
        if (delta !== '') emitText(delta)
      }
      return
    }
    if (type === 'text') {
      if (typeof o.text === 'string' && o.text !== '') emitText(o.text)
      return
    }
    if (/(?:delta|chunk|stream)/i.test(type) && !/(?:tool|result)/i.test(type)) {
      const value = typeof o.text === 'string' ? o.text
        : typeof o.delta === 'string' ? o.delta
          : typeof o.content === 'string' ? o.content : ''
      if (value !== '') emitText(value)
      return
    }
    if (type === 'tool_call' || type === 'tool_use' || type === 'function_call') {
      const id = stringField(o, 'id', 'call_id', 'callId')
        || `tool-${++toolSeq}`
      const name = stringField(o, 'name', 'tool') || 'tool'
      const args = sanitizeToolText(o.arguments ?? o.input ?? o.args)
      emitTool({ type: 'tool', id, name, status: 'running', ...(args !== '' ? { args } : {}) })
      return
    }
    if (type === 'tool_result' || type === 'tool_output') {
      const id = stringField(o, 'tool_use_id', 'callId', 'call_id', 'id')
        || `tool-${++toolSeq}`
      const name = stringField(o, 'name', 'tool') || undefined
      const failed = o.is_error === true || (o.error !== undefined && o.error !== null)
        || o.status === 'error' || o.status === 'failed'
      const status: AiToolStatus = failed ? 'failed' : 'success'
      const output = toolOutputOf(o.output ?? o.result ?? o.content)
      emitTool({ type: 'tool', id, ...(name ? { name } : {}), status, ...(output !== '' ? { output } : {}) })
    }
  }

  const handlePiLike = (o: Record<string, unknown>): void => {
    const type = typeof o.type === 'string' ? o.type : ''
    if (type === 'error') {
      recordCliError(o.error ?? o.message ?? o)
      failed = true
      return
    }
    if (type === 'message_start') {
      const message = objectField(o.message)
      if (message && stringField(message, 'role') === 'assistant') {
        piStreamedText = ''
        piStreamedThinking = ''
      }
      return
    }
    if (type === 'message_update') {
      const update = objectField(o.assistantMessageEvent)
      if (!update) return
      const updateType = typeof update.type === 'string' ? update.type : ''
      if (updateType === 'text_delta' && typeof update.delta === 'string') {
        piStreamedText += update.delta
        emitText(update.delta)
      } else if (updateType === 'thinking_delta' && typeof update.delta === 'string') {
        piStreamedThinking += update.delta
        emitReasoning(update.delta)
      }
      return
    }
    if (type === 'message_end') {
      const message = objectField(o.message)
      if (!message || stringField(message, 'role') !== 'assistant') return
      const content = Array.isArray(message.content) ? message.content : []
      let fullText = ''
      let fullThinking = ''
      for (const rawBlock of content) {
        const block = objectField(rawBlock)
        if (!block) continue
        if (block.type === 'text' && typeof block.text === 'string') {
          fullText += block.text
        } else if (block.type === 'thinking' || block.type === 'reasoning') {
          const value = typeof block.thinking === 'string' ? block.thinking
            : typeof block.text === 'string' ? block.text
              : typeof block.reasoning === 'string' ? block.reasoning : ''
          if (value !== '') fullThinking += fullThinking === '' ? value : `\n${value}`
        }
      }
      if (fullText !== '') {
        let delta = ''
        if (fullText.startsWith(piStreamedText)) delta = fullText.slice(piStreamedText.length)
        else if (piStreamedText === '') delta = fullText
        if (delta !== '') emitText(delta)
        piStreamedText = fullText
      }
      if (fullThinking !== '') {
        let delta = ''
        if (fullThinking.startsWith(piStreamedThinking)) delta = fullThinking.slice(piStreamedThinking.length)
        else if (piStreamedThinking === '') delta = fullThinking
        if (delta !== '') emitReasoning(delta)
        piStreamedThinking = fullThinking
      }
      const stopReason = typeof message.stopReason === 'string' ? message.stopReason : ''
      const errorMessage = typeof message.errorMessage === 'string' ? message.errorMessage : ''
      if (stopReason === 'error' || stopReason === 'aborted' || errorMessage !== '') {
        recordCliError(errorMessage || stopReason || 'error')
        failed = true
        return
      }
      if (failed) {
        failed = false
        terminalErrors.length = 0
      }
      const piMsgId = stringField(o, 'id') || stringField(message, 'id')
      accumulateUsage(message.usage, piMsgId !== '' ? piMsgId : undefined)
      piFinalText = fullText
      return
    }
    if (type === 'tool_execution_start' || type === 'tool_execution_update' || type === 'tool_execution_end') {
      const id = stringField(o, 'toolCallId', 'tool_call_id', 'id') || `tool-${++toolSeq}`
      const name = stringField(o, 'toolName', 'name') || 'tool'
      if (type === 'tool_execution_start') {
        const args = sanitizeToolText(o.args ?? o.input)
        emitTool({ type: 'tool', id, name, status: 'running', ...(args !== '' ? { args } : {}) })
      } else if (type === 'tool_execution_update') {
        const output = toolOutputOf(o.partialResult ?? o.output)
        if (output !== '') emitTool({ type: 'tool', id, name, status: 'running', output })
      } else {
        const failedTool = o.isError === true || o.is_error === true
        const output = toolOutputOf(o.result ?? o.output)
        emitTool({
          type: 'tool',
          id,
          name,
          status: failedTool ? 'failed' : 'success',
          ...(output !== '' ? { output } : {}),
        })
      }
      return
    }
    if (type === 'auto_retry_end' && o.success === false) {
      recordCliError(o.finalError ?? 'retry failed')
      failed = true
      return
    }
    if (type === 'notice' && o.level === 'error') {
      recordCliError(o.message ?? o)
    }
  }

  const openCodeTextDelta = (kind: 'text' | 'reasoning', id: string, text: string): string => {
    if (text === '') return ''
    if (id === '') return text
    const key = `${kind}\0${id}`
    const prev = openCodeParts.get(key)
    if (!prev) {
      openCodeParts.set(key, { text, mode: 'unknown' })
      return text
    }
    if (prev.mode === 'cumulative') {
      if (text === prev.text) return ''
      if (text.startsWith(prev.text)) {
        const delta = text.slice(prev.text.length)
        prev.text = text
        return delta
      }
      prev.mode = 'delta'
      prev.text += text
      return text
    }
    if (prev.mode === 'delta') {
      prev.text += text
      return text
    }
    if (text.length > prev.text.length && text.startsWith(prev.text)) {
      const delta = text.slice(prev.text.length)
      prev.text = text
      prev.mode = 'cumulative'
      return delta
    }
    prev.mode = 'delta'
    prev.text += text
    return text
  }

  const openCodeRawText = (value: unknown): string => {
    if (typeof value === 'string') return value
    if (Array.isArray(value)) {
      return value.map(item => openCodeRawText(item)).filter(text => text !== '').join('\n')
    }
    const obj = objectField(value)
    if (!obj) return ''
    if (Array.isArray(obj.content)) return openCodeRawText(obj.content)
    if (typeof obj.text === 'string') return obj.text
    if (typeof obj.output === 'string') return obj.output
    if (typeof obj.message === 'string') return obj.message
    return ''
  }

  const openCodeTaskChildId = (
    input: Record<string, unknown> | null,
    metadata: Record<string, unknown> | null,
    outputText: string,
  ): string => {
    const fromInput = stringField(input ?? {}, 'sessionID', 'sessionId', 'session_id', 'childSessionId', 'task_id', 'taskId')
    if (fromInput !== '') return fromInput
    const fromMeta = stringField(metadata ?? {}, 'sessionID', 'sessionId', 'childSessionID', 'childSessionId', 'taskId')
    if (fromMeta !== '') return fromMeta
    const patterns = [
      /^task_id:\s*([A-Za-z0-9][A-Za-z0-9._:-]{0,511})/m,
      /sessionID\s*=\s*["']([A-Za-z0-9][A-Za-z0-9._:-]{0,511})["']/i,
      /"sessionID"\s*:\s*"([A-Za-z0-9][A-Za-z0-9._:-]{0,511})"/i,
    ]
    for (const pattern of patterns) {
      const match = pattern.exec(outputText)
      if (match?.[1]) return match[1]
    }
    return ''
  }

  const openCodeTaskResultText = (outputText: string): string => {
    const raw = outputText.trim()
    if (raw === '') return ''
    const match = /<task_result>\s*([\s\S]*?)\s*<\/task_result>/i.exec(raw)
    if (match) return match[1]!.trim()
    return raw.split(/\r?\n/).filter(line => !/^task_id:/i.test(line.trim())).join('\n').trim()
  }

  const handleOpenCodeTaskTool = (args: {
    id: string
    name: string
    status: AiToolStatus
    input: Record<string, unknown> | null
    metadata: Record<string, unknown> | null
    outputText: string
    rawArgs: unknown
    rawError: unknown
  }): void => {
    const normalized = args.name.trim().toLowerCase().replace(/[\s_-]+/g, '')
    if (normalized !== 'task' && normalized !== 'subagent' && normalized !== 'spawnagent' && normalized !== 'runsubagent') return
    const childSessionId = openCodeTaskChildId(args.input, args.metadata, args.outputText)
    const existingId = openCodeTaskIds.get(args.id)
    const stableId = existingId ?? (childSessionId !== '' ? childSessionId : args.id)
    openCodeTaskIds.set(args.id, stableId)
    const metaStatus = stringField(args.metadata ?? {}, 'status').toLowerCase()
    let status: AiSubagentStatus
    if (metaStatus === 'running' || metaStatus === 'pending' || metaStatus === 'created') status = 'running'
    else if (metaStatus === 'completed' || metaStatus === 'done' || metaStatus === 'success') status = 'completed'
    else if (metaStatus === 'failed' || metaStatus === 'error') status = 'failed'
    else if (metaStatus === 'cancelled' || metaStatus === 'canceled' || metaStatus === 'interrupted') status = 'cancelled'
    else if (args.status === 'success') status = 'completed'
    else if (args.status === 'failed') status = 'failed'
    else if (args.status === 'denied') status = 'cancelled'
    else status = 'running'
    const terminal = status !== 'running'
    const result = status === 'completed' ? openCodeTaskResultText(args.outputText) : ''
    const rawErrText = openCodeRawText(args.rawError)
    const error = status === 'failed' || status === 'cancelled'
      ? (rawErrText.trim() || args.outputText.trim())
      : ''
    const name = stringField(args.input ?? {}, 'description', 'title', 'agent', 'subagent_type')
    const task = args.rawArgs === undefined || args.rawArgs === null
      ? ''
      : typeof args.rawArgs === 'string'
        ? args.rawArgs
        : (() => {
            try {
              return JSON.stringify(args.rawArgs)
            } catch {
              return ''
            }
          })()
    emitSubagent({
      id: stableId,
      ...(name !== '' ? { name } : {}),
      status,
      ...(terminal && result !== '' ? { text: result } : {}),
      ...(error !== '' ? { error } : {}),
      ...(task !== '' ? { task } : {}),
      ...(childSessionId !== '' ? { childSessionId } : {}),
      toolId: args.id,
    })
  }

  const handleOpenCodeEvent = (o: Record<string, unknown>): void => {
    const type = typeof o.type === 'string' ? o.type : ''
    if (type === 'error') {
      openCodeFailed = true
      failed = true
      recordCliError(o.error ?? o.message ?? o)
      return
    }
    if (type === 'step_finish') {
      const part = objectField(o.part)
      const stepId = part ? stringField(part, 'id') : stringField(o, 'id', 'partID')
      accumulateUsage(part?.tokens ?? o.tokens, stepId !== '' ? stepId : undefined)
      return
    }
    if (type === 'retry' || type === 'step_start'
      || type === 'background_wait' || type === 'session' || type === 'status') return
    if (type === 'text' || type === 'reasoning' || type === 'thinking') {
      const part = objectField(o.part)
      const partType = part && typeof part.type === 'string' ? part.type : ''
      const kind: 'text' | 'reasoning' = type === 'reasoning' || type === 'thinking' || partType === 'reasoning'
        ? 'reasoning' : 'text'
      let text = ''
      if (part && typeof part.text === 'string') text = part.text
      else if (typeof o.text === 'string') text = o.text
      else if (typeof o.delta === 'string') text = o.delta
      const id = part && typeof part.id === 'string' ? part.id
        : typeof o.partID === 'string' ? o.partID : ''
      const delta = openCodeTextDelta(kind, id, text)
      if (delta === '') return
      if (kind === 'reasoning') emitReasoning(delta)
      else {
        recoverCliFailure()
        emitText(delta)
      }
      return
    }
    if (type === 'tool_use' || type === 'tool_call' || type === 'tool_update' || type === 'tool_result') {
      const part = objectField(o.part) ?? o
      const state = objectField(part.state) ?? objectField(o.state) ?? part
      const id = stringField(part, 'id', 'callID', 'callId', 'partID')
        || stringField(o, 'id', 'callID', 'callId', 'partID', 'toolCallId')
        || `oc-tool-${++openCodeToolSeq}`
      const name = stringField(part, 'tool', 'name', 'toolName')
        || stringField(o, 'tool', 'name', 'toolName')
        || 'tool'
      const rawStatus = typeof state.status === 'string' ? state.status
        : typeof part.status === 'string' ? part.status
          : typeof o.status === 'string' ? o.status : ''
      const statusLower = rawStatus.toLowerCase()
      let status: AiToolStatus = 'running'
      if (statusLower === 'completed' || statusLower === 'success' || statusLower === 'succeeded' || statusLower === 'done') status = 'success'
      else if (statusLower === 'error' || statusLower === 'failed' || statusLower === 'failure') status = 'failed'
      else if (statusLower === 'denied' || statusLower === 'rejected') status = 'denied'
      else if (statusLower === 'awaiting-approval' || statusLower === 'awaiting' || statusLower === 'pending' || statusLower === 'approval') status = 'awaiting-approval'
      else if (type === 'tool_result') status = (o.is_error === true || o.isError === true || o.error !== undefined) ? 'failed' : 'success'
      const rawArgs = state.input !== undefined ? state.input
        : part.input !== undefined ? part.input
          : part.arguments !== undefined ? part.arguments
            : part.args !== undefined ? part.args
              : o.input !== undefined ? o.input
                : o.arguments !== undefined ? o.arguments : o.args
      const rawOutput = state.output !== undefined ? state.output
        : part.output !== undefined ? part.output
          : state.content !== undefined ? state.content
            : part.content !== undefined ? part.content
              : o.output !== undefined ? o.output : o.result
      const rawError = state.error !== undefined ? state.error
        : part.error !== undefined ? part.error
          : o.error !== undefined ? o.error : undefined
      const args = rawArgs === undefined ? '' : sanitizeToolText(rawArgs)
      let output = toolOutputOf(rawOutput)
      if (rawError !== undefined && rawError !== null) {
        const errObj = objectField(rawError)
        const errText = sanitizeToolText(errObj && errObj.message !== undefined ? errObj.message : rawError)
        if (errText !== '') output = output === '' ? errText : `${output} · ${errText}`
      }
      emitTool({
        type: 'tool',
        id,
        name,
        status,
        ...(args !== '' ? { args } : {}),
        ...(output !== '' ? { output } : {}),
      })
      const inputObj = objectField(rawArgs) ?? (() => {
        if (typeof rawArgs !== 'string') return null
        const text = rawArgs.trim()
        if (!text.startsWith('{')) return null
        try {
          return objectField(JSON.parse(text))
        } catch {
          return null
        }
      })()
      const metadataObj = objectField(state.metadata) ?? objectField(part.metadata) ?? objectField(o.metadata)
      handleOpenCodeTaskTool({
        id,
        name,
        status,
        input: inputObj,
        metadata: metadataObj,
        outputText: openCodeRawText(rawOutput),
        rawArgs,
        rawError,
      })
    }
  }

  const isOpenCodeStructuredLine = (line: string): boolean => {
    const o = parseJsonLine(line)
    if (!o || typeof o.type !== 'string' || o.type === '') return false
    // 首行可能只有 type/message（缺 timestamp/part/sessionID）；仍是结构化事件，不能再降级成正文
    return true
  }

  const processOpenCodeLine = (line: string): void => {
    if (line.trim() === '') return
    const o = parseJsonLine(line)
    if (!o || typeof o.type !== 'string' || o.type === '') {
      if (strayLines.length < 4 && strayChars < 4000) {
        const clean = sanitizeToolText(line, 2000)
        if (clean !== '') {
          strayLines.push(clean)
          strayChars += clean.length
        }
      }
      return
    }
    handleOpenCodeEvent(o)
  }

  const drainOpenCode = (flush: boolean): void => {
    if (openCodeMode === 'plain') return
    if (openCodeMode === 'pending') {
      if (openCodeBuf === '') return
      const trimmed = openCodeBuf.trimStart()
      if (trimmed === '') {
        if (flush) openCodeBuf = ''
        return
      }
      if (trimmed[0] !== '{') {
        openCodeMode = 'plain'
        const text = openCodeBuf
        openCodeBuf = ''
        emitText(text)
        return
      }
      const nl = openCodeBuf.indexOf('\n')
      if (nl < 0 && !flush) return
      const firstLine = nl >= 0 ? openCodeBuf.slice(0, nl) : openCodeBuf
      if (!isOpenCodeStructuredLine(firstLine)) {
        openCodeMode = 'plain'
        const text = openCodeBuf
        openCodeBuf = ''
        emitText(text)
        return
      }
      openCodeMode = 'json'
      sawStructured = true
    }
    for (;;) {
      const nl = openCodeBuf.indexOf('\n')
      if (nl < 0) break
      const line = openCodeBuf.slice(0, nl)
      openCodeBuf = openCodeBuf.slice(nl + 1)
      processOpenCodeLine(line)
    }
    if (flush && openCodeBuf !== '') {
      const line = openCodeBuf
      openCodeBuf = ''
      processOpenCodeLine(line)
    }
  }

  const processJsonLine = (line: string): void => {
    const o = parseJsonLine(line)
    if (!o) return
    if (agent === 'claude') {
      if (typeof o.type === 'string') {
        sawStructured = true
        handleClaude(o)
      }
      return
    }
    if (agent === 'codex') {
      const item = objectField(o.item)
      const eventType = typeof o.type === 'string' ? o.type : ''
      if (typeof o.type === 'string' || item) sawStructured = true
      if (eventType === 'error') {
        const raw = o.message ?? o.error ?? o
        const message = typeof o.message === 'string' ? o.message.trim() : ''
        const reconnecting = /^Reconnecting(?:\.\.\.|\b)/i.test(message)
        recordCliError(raw, reconnecting)
        if (!reconnecting) failed = true
        return
      }
      if (eventType === 'turn.failed') {
        recordCliError(o.error ?? o.message ?? o)
        failed = true
        return
      }
      if (eventType === 'turn.completed') recordUsage(o.usage)
      const threadId = typeof o.threadId === 'string' ? o.threadId : ''
      if (item) handleCodexItem(eventType, item, threadId)
      else if (o.type === 'agent_reasoning' || o.type === 'reasoning') {
        const value = reasoningTextOf(o)
        if (value !== '') emitReasoning(value)
      }
      return
    }
    if (agent === 'deepseek-harness') {
      if (typeof o.type === 'string') {
        sawStructured = true
        handleDsh(o)
      }
    }
    if (agent === 'pi' || agent === 'oh-my-pi') {
      if (typeof o.type === 'string') {
        sawStructured = true
        handlePiLike(o)
      }
    }
  }

  const processLine = (line: string): void => {
    processJsonLine(line)
  }

  const drain = (flush: boolean): AiStreamEvent[] => {
    const out: AiStreamEvent[] = []
    if (mode === 'plain') return out
    if (buffer === '') return out
    if (mode === 'json') {
      const parts = buffer.split('\n')
      buffer = flush ? '' : parts.pop() ?? ''
      for (const line of parts) processLine(line)
    } else {
      // auto：等首个非空白字符决定是 JSONL 还是纯文本流；纯文本可以逐块外发。
      const trimmedLeft = buffer.replace(/^\s+/, '')
      if (!flush && trimmedLeft === '') return out
      if (mode === 'auto') {
        if (trimmedLeft.startsWith('{')) mode = 'json'
        else {
          mode = 'plain'
          if (buffer !== '') {
            const text = buffer
            buffer = ''
            emitText(text)
          }
          return out
        }
      }
      const parts = buffer.split('\n')
      buffer = flush ? '' : parts.pop() ?? ''
      for (const line of parts) processLine(line)
    }
    return out
  }

  return {
    push(chunk) {
      const clean = chunk.replace(ANSI_RE, '')
      if (clean === '') return []
      events.length = 0
      raw += clean
      if (agent === 'opencode') {
        if (openCodeMode === 'plain') emitText(clean)
        else {
          openCodeBuf += clean
          drainOpenCode(false)
        }
        return events.slice()
      }
      if (mode === 'plain') {
        emitText(clean)
      } else {
        buffer += clean
        drain(false)
      }
      return events.slice()
    },
    end() {
      events.length = 0
      if (agent === 'opencode') {
        drainOpenCode(true)
        return events.slice()
      }
      if (mode === 'plain') return []
      if (buffer !== '') drain(true)
      if (mode === 'auto') {
        // auto 未决定（全是空白）按纯文本收尾，保持旧 parse 行为
        mode = 'plain'
        buffer = ''
      }
      return events.slice()
    },
    text() {
      if (failed) return ''
      const cleanRaw = raw.replace(ANSI_RE, '').trim()
      if (agent === 'opencode') {
        if (openCodeFailed) return ''
        if (openCodeMode === 'json') return streamedAnswer.trim()
        return cleanRaw
      }
      if (agent === 'codex') {
        if (codexLastAgentMessage !== null) return codexLastAgentMessage.trim()
        if (sawStructured) return ''
        return cleanRaw
      }
      if (agent === 'claude') {
        if (explicitFinal !== null) return explicitFinal.trim()
        if (sawStructured) return claudeAssistantText.trim()
        return cleanRaw
      }
      if (agent === 'deepseek-harness') {
        if (explicitFinal !== null) return explicitFinal.trim()
        if (sawStructured) return streamedAnswer.trim()
        return cleanRaw
      }
      if (agent === 'pi' || agent === 'oh-my-pi') {
        if (failed) return ''
        if (piFinalText !== null) return piFinalText.trim()
        if (sawStructured) return streamedAnswer.trim()
        return cleanRaw
      }
      return cleanRaw
    },
    errorText() {
      return terminalErrors.join(' ')
    },
    usage() {
      return usage ? { ...usage } : undefined
    },
    structuredOnly() {
      return sawStructured && strayLines.length === 0
    },
    strayText() {
      return strayLines.join(' ')
    },
  }
}

export function parseCliChatOutput(agent: CliAgentId, stdout: string): string {
  const decoder = createCliStreamDecoder(agent)
  decoder.push(stdout)
  decoder.end()
  return decoder.text()
}
