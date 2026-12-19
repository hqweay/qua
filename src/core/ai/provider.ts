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

/** 一次对话请求（主进程按它发一次 HTTP） */
export interface AiChatRequest {
  /** 端点（已归一：无尾斜杠） */
  baseUrl: string
  /** 模型 id（由场景解析得来，不由调用点写死） */
  model: string
  /** 系统提示（可省） */
  system?: string
  /** 用户消息 */
  user: string
  /** 只要 JSON（有的端点支持 `response_format`；不支持时提示词里也已写清） */
  json?: boolean
  /** 采样温度（缺省不传，交给端点默认） */
  temperature?: number
  /** 思考档位 option id（缺省/空串不发送任何思考扩展参数） */
  reasoning?: string
}

/** 一次对话的结果 */
export type AiChatResult =
  | { ok: true; text: string; usage?: { input?: number; output?: number } }
  | { ok: false; reason: AiFailure; detail?: string }

/**
 * 失败原因（封闭集）。
 *
 * 每个都对应一句**能行动**的话：`no-config` 去设置、`auth` 换钥匙、
 * `network` 查网络、`bad-model` 换模型。原始报文另放 `detail`，只给诊断面。
 */
export type AiFailure =
  | 'no-config' | 'no-key' | 'auth' | 'bad-model' | 'rate-limited' | 'network' | 'bad-response' | 'timeout'
  | 'bad-args' | 'reasoning-rejected'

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
export function buildChatBody(req: AiChatRequest): Record<string, unknown> {
  const reasoning = resolveReasoningSelection(req.baseUrl, req.model, req.reasoning)
  if (!reasoning.ok) throw new Error('invalid reasoning selection')
  const messages: { role: string; content: string }[] = []
  if (req.system !== undefined && req.system !== '') messages.push({ role: 'system', content: req.system })
  messages.push({ role: 'user', content: req.user })
  return {
    model: req.model,
    messages,
    ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    ...(req.json === true ? { response_format: { type: 'json_object' } } : {}),
    ...(reasoning.fields ?? {}),
  }
}

/**
 * 从一次对话响应里取正文。
 *
 * 认不出 ⇒ `null`（调用方报 `bad-response`，不把 `undefined` 拼进用户可见文案）。
 * 不判「正文是否为空」：空串是端点的合法回答，由调用点决定怎么读。
 */
export function readChatText(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const choices = (payload as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return null
  const first = choices[0] as { finish_reason?: unknown; message?: { content?: unknown } } | undefined
  if (first?.finish_reason === 'length' || first?.finish_reason === 'content_filter') return null
  const content = first?.message?.content
  return typeof content === 'string' ? content : null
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
