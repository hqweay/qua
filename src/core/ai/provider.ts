/**
 * **模型调用口**（形状 ＋ 请求体拼装；零 I/O）。
 *
 * ## 为什么请求体在 core，请求本身在主进程
 *
 * 「发一段文字、收一段文字」的**形状**是契约，渲染层与主进程共用；而**发**这件事
 * 只能在主进程做：`index.html` 的 CSP 是 `connect-src 'self'`，渲染层的 `fetch`
 * 到不了任何外部端点。这不是选择，是壳的硬边界——所以这里的函数只造请求体，
 * 不碰网络。
 *
 * ## 为什么是「OpenAI 兼容」而不是「一家一个适配器」
 *
 * 兼容 `/chat/completions` 的端点已经覆盖了绝大多数服务商与本地推理服务
 * （DeepSeek／OpenRouter／硅基流动／智谱／Moonshot／Ollama／LM Studio／vLLM）。
 * 一家一个适配器是给「差异」付税，而这里的差异（路径前缀、鉴权头）都能用
 * 一条配置表达完。真遇到不兼容的那家，再给它一条分支，而不是先摆一张表。
 */
import { resolveReasoningSelection } from './reasoning.ts'
import { formatPromptContext } from './prompt-context.ts'
import type { AiHttpProtocol } from './config.ts'

/** 一次对话的图片附件：data URL 必须已通过调用方校验。 */
export interface AiChatImage {
  mime: string
  dataUrl: string
}

/** 一次对话请求（主进程按它发一次 HTTP） */
export interface AiChatRequest {
  /** Omitted means OpenAI Chat Completions; protocol is never inferred from the URL. */
  protocol?: AiHttpProtocol
  /** 端点（已归一：无尾斜杠） */
  baseUrl: string
  /** 模型 id（由场景解析得来，不由调用点写死） */
  model: string
  /** 系统提示（可省） */
  system?: string
  /** 用户消息（只放用户原文） */
  user: string
  /** 独立上下文（历史/引用/笔记/交接等数据；不拼进用户消息） */
  context?: string
  /** 可选图片附件（OpenAI 兼容 vision content parts） */
  images?: readonly AiChatImage[]
  /** 只要 JSON（有的端点支持 `response_format`；不支持时提示词里也已写清） */
  json?: boolean
  /** 采样温度（缺省不传，交给端点默认） */
  temperature?: number
  /** 思考档位 option id（缺省/空串不发送任何思考扩展参数） */
  reasoning?: string
  /** 显式流式请求：向 OpenAI 兼容端点发 `stream: true`（缺省保持旧请求体） */
  stream?: boolean
}

import type { AiUsageTokens } from './token-usage.ts'

/** 一次对话的结果 */
export type AiChatResult =
  | { ok: true; text: string; usage?: AiUsageTokens }
  | { ok: false; reason: AiFailure; detail?: string }

/** 超时发生的阶段（封闭集，只供诊断记录，不改变失败码或 UI 文案） */
export type AiTimeoutPhase = 'chat' | 'connect' | 'idle' | 'total' | 'cli'

/** 一次 AI 运行的安全计数：只含数字、布尔与封闭枚举，绝不携带问题/输出/密钥 */
export interface AiRunStats {
  attempts: number
  waited?: boolean
  waitedMs?: number
  timeoutPhase?: AiTimeoutPhase
}

/**
 * 失败原因（封闭集）。
 *
 * 每个都对应一句**能行动**的话：`no-config` 去设置、`auth` 换钥匙、
 * `network` 查网络、`bad-model` 换模型。原始报文另放 `detail`，只给诊断面。
 */
export type AiFailure =
  | 'no-config' | 'no-key' | 'auth' | 'bad-model' | 'rate-limited' | 'quota' | 'network' | 'bad-response' | 'timeout'
  | 'bad-args' | 'images-unsupported' | 'reasoning-rejected' | 'mode-unavailable' | 'mode-rejected' | 'connection-interrupted' | 'cancelled'

/** WebSocket 连接达到上限/响应帧超时/流瞬断：可安全换连接重试的封闭判据（不匹配慢超时） */
const TRANSIENT_AI_CONNECTION_RE = new RegExp(
  [
    'websocket_connection_limit_reached',
    'websocket connection limit reached',
    'no response\\.create frame arrived in time',
    'reconnect and send a full request',
    'responses websocket',
    'websocket[^\\n]{0,80}(?:limit reached|connection limit|closed|disconnect|protocol error|reset|broken pipe|unexpected eof)',
    'stream disconnected',
    'connection reset(?: by peer)?',
    'socket hang up',
    'econnreset',
    'econnaborted',
    'epipe',
    'unexpected eof',
    'broken pipe',
    'premature close',
    'reconnecting(?:\\.\\.\\.|\\b)',
  ].join('|'),
  'i',
)

export function isTransientAiConnectionText(text: string): boolean {
  return typeof text === 'string' && text !== '' && TRANSIENT_AI_CONNECTION_RE.test(text)
}

/**
 * 真实的超时短语，不把 `--timeout-ms`、`timeout=180`、`invoke-timeout` 这类
 * 参数名/配置键/工具错误当成聊天超时；HTTP provider 与 CLI 失败分类共用这一份判据。
 */
const TIMEOUT_OPTION_RE = /(?:^|[\s("'`])--?[a-z0-9-]*timeout[a-z0-9-]*(?=$|[\s=:),.;])/gi
const TIMEOUT_CONFIG_RE = /\b(?:[a-z0-9]+[_-])?timeout(?:[_-]?(?:ms|millis|sec|secs|seconds?|min|mins|minutes?))?\s*[=:]\s*["']?[^\s"'`,;)]+/gi
const TIMEOUT_TOKEN_RE = /\b(?:[a-z0-9]+-timeout|timeout-[a-z0-9]+)\b/gi

export function isAiTimeoutText(raw: string): boolean {
  if (typeof raw !== 'string' || raw === '') return false
  const cleaned = raw
    .toLowerCase()
    .replace(TIMEOUT_OPTION_RE, ' ')
    .replace(TIMEOUT_CONFIG_RE, ' ')
    .replace(TIMEOUT_TOKEN_RE, ' ')
  return /\btimed?\s*out\b|\bdeadline exceeded\b|\btimeout\b|\betimedout\b/.test(cleaned)
}

/** 从 provider 的 error 值/响应体里取可用于分类的脱敏摘要（只供内部归类，不直接上屏） */
export function extractAiErrorText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(extractAiErrorText).filter(Boolean).join(' ').trim()
  if (typeof value !== 'object') return ''
  const o = value as Record<string, unknown>
  const parts: string[] = []
  for (const key of ['code', 'type', 'message', 'detail', 'error_description']) {
    const v = o[key]
    if (typeof v === 'string' && v.trim() !== '') parts.push(v.trim())
  }
  if (o.error !== undefined) {
    const nested = extractAiErrorText(o.error)
    if (nested !== '') parts.push(nested)
  }
  if (parts.length > 0) return parts.join(' ').trim()
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}

const QUOTA_ERROR_RE = /opencode go is active|switch to an opencode go model|freelimit\w*|free[\s_-]*(?:usage|limit|quota)|usage limit|quota(?:[\s_-]*(?:exceeded|exhausted|reached|used up))?|insufficient[\s_-]*(?:quota|balance|credits?|funds)|(?:credit|credits|balance)[\s_-]*(?:exhausted|exceeded|used up|depleted)|out of credits|billing[\s_-]*(?:hard[\s_-]*)?limit|monthly limit|daily limit|plan limit|upgrade[\s_-]+(?:your[\s_-]+)?(?:plan|subscription)|余额不足|额度(?:不足|已用完|用尽|耗尽)|配额(?:不足|已用完|用尽|耗尽)/i

/** 配额/余额/免费档限额类错误：是「换模型或等额度」，不是端点坏包，也不等于短时限流 */
export function isAiQuotaText(raw: string): boolean {
  return typeof raw === 'string' && raw !== '' && QUOTA_ERROR_RE.test(raw)
}

/** 流内 error 事件/HTTP 200 error 体的失败码归档（原始英文只用于分类，不返回给 UI） */
export function classifyAiProviderErrorText(raw: string): AiFailure {
  const text = typeof raw === 'string' ? raw : ''
  if (isTransientAiConnectionText(text)) return 'connection-interrupted'
  if (isAiQuotaText(text)) return 'quota'
  const lower = text.toLowerCase()
  if (/rate.?limit|429|too many requests/.test(lower)) return 'rate-limited'
  if (/401|403|unauthorized|invalid api key|incorrect api key|authentication|missing.?key|no api key/.test(lower)) return 'auth'
  if (isAiTimeoutText(text)) return 'timeout'
  if (/unknown model|model.*(?:not found|not exist|invalid|unavailable)|no such model/.test(lower)) return 'bad-model'
  return 'bad-response'
}

/** 一次探针（设置面的「测试」） */
export type AiProbeResult =
  | { ok: true; models: string[] }
  | { ok: false; reason: AiFailure; detail?: string }

/**
 * 对话端点：`<baseUrl>/chat/completions`。
 *
 * 端点根上带不带 `/v1` 由用户填的 `baseUrl` 决定（`https://api.deepseek.com` 与
 * `http://localhost:11434/v1` 都是合法起点）——这里不替用户猜，只在末尾补路径。
 */
export function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/chat/completions`
}

/** 列表端点：`<baseUrl>/models`（探针先打它，它最便宜也最能判「钥匙对不对」） */
export function modelsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/models`
}

/** 拼请求体（OpenAI 兼容的 `messages` 形状） */
const IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/

export function buildChatBody(req: AiChatRequest): Record<string, unknown> {
  const reasoning = resolveReasoningSelection(req.baseUrl, req.model, req.reasoning)
  if (!reasoning.ok) throw new Error('invalid reasoning selection')
  const images = (req.images ?? []).filter(image => IMAGE_DATA_URL.test(image.dataUrl))
  const content: string | unknown[] = images.length === 0
    ? req.user
    : [
        { type: 'text', text: req.user },
        ...images.map(image => ({ type: 'image_url', image_url: { url: image.dataUrl } })),
      ]
  const messages: { role: string; content: string | unknown[] }[] = []
  if (req.system !== undefined && req.system !== '') messages.push({ role: 'system', content: req.system })
  if (req.context !== undefined && req.context !== '') {
    // 上下文是低权限用户数据，不升为 system/developer；独立 user 消息与用户原文分开
    messages.push({ role: 'user', content: formatPromptContext(req.context) })
  }
  messages.push({ role: 'user', content })
  return {
    model: req.model,
    messages,
    ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    ...(req.json === true ? { response_format: { type: 'json_object' } } : {}),
    ...(req.stream === true ? { stream: true } : {}),
    ...(reasoning.fields ?? {}),
  }
}

export interface ReadChatTextOptions {
  /** 截断（finish_reason=length）时是否接受已收到的部分正文；批改 JSON 必须保持 false */
  allowTruncated?: boolean
}

function textContentParts(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  let found = false
  let text = ''
  for (const part of content) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue
    const p = part as { type?: unknown; text?: unknown }
    if (typeof p.type === 'string' && /^(?:reasoning|thinking|redacted_reasoning|analysis)$/i.test(p.type)) continue
    const value = typeof p.text === 'string'
      ? p.text
      : p.text && typeof p.text === 'object' && typeof (p.text as { value?: unknown }).value === 'string'
        ? String((p.text as { value: string }).value)
        : null
    if (value === null) continue
    found = true
    text += value
  }
  return found ? text : null
}

function isTruncatedChoice(first: Record<string, unknown>): boolean {
  return first.finish_reason === 'length' || first.finish_reason === 'content_filter'
}

function readChoiceText(first: unknown, opts: ReadChatTextOptions | undefined): string | null {
  if (!first || typeof first !== 'object' || Array.isArray(first)) return null
  const choice = first as Record<string, unknown>
  if (isTruncatedChoice(choice) && opts?.allowTruncated !== true) return null
  const message = choice.message && typeof choice.message === 'object' && !Array.isArray(choice.message)
    ? choice.message as Record<string, unknown>
    : null
  if (message) {
    const content = textContentParts(message.content)
    if (content !== null) return content
  }
  const legacy = choice.text
  return typeof legacy === 'string' ? legacy : null
}

/** 解析非标准/流式的 `data:` 文本；只累积正文，不读取 reasoning_content 等思考字段 */
function readSseText(raw: string, opts: ReadChatTextOptions | undefined): string | null {
  let deltaText = ''
  let hasDelta = false
  let messageText: string | null = null
  let sawChunk = false
  let truncated = false
  for (const line of raw.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) continue
    const data = trimmed.slice('data:'.length).trim()
    if (data === '' || data === '[DONE]') continue
    let chunk: unknown
    try {
      chunk = JSON.parse(data)
    } catch {
      continue
    }
    if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) continue
    const o = chunk as Record<string, unknown>
    if (o.error !== undefined && o.choices === undefined) return null
    const choices = o.choices
    if (!Array.isArray(choices) || choices.length === 0) continue
    sawChunk = true
    const first = choices[0]
    if (!first || typeof first !== 'object' || Array.isArray(first)) continue
    const choice = first as Record<string, unknown>
    if (isTruncatedChoice(choice)) truncated = true
    const delta = choice.delta
    if (delta && typeof delta === 'object' && !Array.isArray(delta)) {
      const part = textContentParts((delta as Record<string, unknown>).content)
      if (part !== null) {
        hasDelta = true
        deltaText += part
      }
    }
    if (choice.message && typeof choice.message === 'object' && !Array.isArray(choice.message)) {
      const part = textContentParts((choice.message as Record<string, unknown>).content)
      if (part !== null) messageText = part
    } else if (typeof choice.text === 'string') {
      messageText = choice.text
    }
  }
  if (!sawChunk) return null
  if (truncated && opts?.allowTruncated !== true) return null
  if (hasDelta) return deltaText
  return messageText
}

/**
 * 从一次对话响应里取正文。
 *
 * 兼容 OpenAI Chat Completions 的常见响应形状：`message.content` 字符串/内容数组、
 * 旧式 `choices[0].text`、纯文本响应、JSON 字符串以及 `data:` SSE。只读取正文，
 * 永不读取 reasoning/thinking 字段（思考链不得进入正文）。认不出 ⇒ `null`
 * （调用方报 `bad-response`，不把 `undefined` 拼进用户可见文案）。
 * 不判「正文是否为空」：空串是端点的合法回答，由调用点决定怎么读。
 */
export function readChatText(payload: unknown, opts?: ReadChatTextOptions): string | null {
  if (typeof payload === 'string') {
    const text = payload.replace(/^\uFEFF/, '')
    const trimmed = text.trim()
    if (trimmed === '') return text === '' ? '' : ''
    if (/(?:^|\n)\s*data:\s*(?:\{|\[DONE\])/.test(trimmed)) return readSseText(trimmed, opts)
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        return readChatText(parsed, opts)
      } catch {
        return null
      }
    }
    if (/^<(?:!doctype|html|head|body|title)\b/i.test(trimmed)) return null
    return trimmed
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const bag = payload as Record<string, unknown>
  const choices = bag.choices
  if (Array.isArray(choices)) return choices.length === 0 ? null : readChoiceText(choices[0], opts)
  if (typeof bag.output_text === 'string') return bag.output_text
  return null
}

/** 从一次 `/models` 响应里取模型 id（兼容 `{data:[{id}]}` 与 `{models:[...]}` 两种形态） */
export function readModelIds(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return []
  const bag = payload as { data?: unknown; models?: unknown }
  const list = Array.isArray(bag.data) ? bag.data : Array.isArray(bag.models) ? bag.models : []
  return list
    .map((item) =>
      typeof item === 'string' ? item : typeof (item as { id?: unknown })?.id === 'string' ? String((item as { id: string }).id) : '',
    )
    .filter((id) => id !== '')
}
