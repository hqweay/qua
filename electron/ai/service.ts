/**
 * **模型调用**（主进程）：发一次 HTTP，回一段文字或一个失败码。
 *
 * ## 为什么必须在这里
 *
 * `index.html` 的 CSP 是 `connect-src 'self'`——渲染层的 `fetch` 到不了任何外部端点。
 * 这不是保守，是壳的硬边界：把这条边界当配置问题去调，会调很久都以为是网络坏了。
 *
 * ## 为什么不做「一家一个适配器」
 *
 * 兼容 `/chat/completions` 的端点已经覆盖绝大多数服务商与本地推理服务。差异都能用
 * 一条配置表达（端点根带不带 `/v1` 由用户填）。真遇到不兼容的那家再加分支，
 * 而不是先摆一张表——一张零消费者的表只会漂。
 *
 * ## 密钥的走向
 *
 * 密钥从钥匙串读出、只在本函数栈里活过一次请求，**从不回渲染层**。
 * 渲染层拿到的是「连接正常」或一句失败原因。
 */
import type { KeyStoreDeps } from '../sync/key-store.ts'
import type { Transport } from '../net/transport.ts'
import { isLoopbackHttpUrl } from '../../src/core/ai/config.ts'
import {
  buildChatBody,
  chatCompletionsUrl,
  modelsUrl,
  readChatText,
  readModelIds,
  type AiChatRequest,
  type AiChatResult,
  type AiFailure,
  type AiProbeResult,
} from '../../src/core/ai/provider.ts'
import { resolveReasoningSelection } from '../../src/core/ai/reasoning.ts'

/** 单次请求的超时：`fetch` 自己不超时，一个不响应的连接会挂住整轮 */
const CHAT_TIMEOUT_MS = 60_000
const MODELS_TIMEOUT_MS = 15_000

/**
 * 把一次 HTTP 失败折成封闭的失败码。
 *
 * 顺序有讲究：401/403 是「钥匙不对」，404 在对话端点上多半是「模型名不对」，
 * 429 是限流，其余非 2xx 按「端点回了看不懂的东西」——每一码都对应一句能行动的话。
 */
function failureOf(status: number, where: 'chat' | 'models'): AiFailure {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate-limited'
  if (status === 404) return where === 'chat' ? 'bad-model' : 'network'
  return 'bad-response'
}

/** 发一次带鉴权的 GET/POST，把网络层异常也折成失败码；不跟随重定向 */
async function requestJson(
  url: string,
  init: RequestInit,
  http: Transport,
): Promise<{ ok: true; status: number; body: unknown } | { ok: false; reason: AiFailure; detail?: string }> {
  try {
    const res = await http(url, { ...init, redirect: 'manual' })
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      return { ok: false, reason: 'bad-response' }
    }
    const text = await res.text()
    let body: unknown = null
    try {
      body = text === '' ? null : JSON.parse(text)
    } catch {
      body = null
    }
    return { ok: true, status: res.status, body: body ?? text }
  } catch (err) {
    const name = (err as { name?: string }).name
    if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, reason: 'timeout' }
    return { ok: false, reason: 'network', detail: err instanceof Error ? err.message : String(err) }
  }
}

/** 一次调用要的密钥条目：配置 id（钥匙串按它派生条目） */
export type AiCall = AiChatRequest & { configId: string }

/** 密钥访问缝：生产读钥匙串，单测可注入内存实现而不拉起 Electron；读取失败须抛错，不能返回 null */
export interface AiSecretAccess {
  read: (configId: string) => string | null
  write: (configId: string, secret: string) => boolean
}

export type AiSecretDeps = KeyStoreDeps & { secrets?: AiSecretAccess }

/** 主进程侧依赖：钥匙串目录 ＋ 出站传输（组合根装 trace／夹具；不许绕过缝） */
export type AiDeps = AiSecretDeps & { http: Transport }

/** Electron 的 CJS 包由 esbuild 把它折成惰性内置模块；Node 单测走注入的 `secrets` */
function keyStore(): typeof import('../sync/key-store.ts') {
  return require('../sync/key-store.ts')
}

function readSecret(deps: AiSecretDeps, configId: string): string | null {
  return deps.secrets ? deps.secrets.read(configId) : keyStore().readAiSecret(deps, configId)
}

function writeSecret(deps: AiSecretDeps, configId: string, secret: string): boolean {
  return deps.secrets ? deps.secrets.write(configId, secret) : keyStore().writeAiSecret(deps, configId, secret)
}

/**
 * 认证头：有密钥就带上；确实没有密钥时只对严格的本机回环 http(s) 地址省略，
 * 普通远端缺密钥返回失败（不发请求，让用户填）。读取失败同样返回失败：
 * 未确认密钥状态不能落到回环免密分支。
 */
function authHeadersFor(
  deps: AiSecretDeps,
  configId: string,
  baseUrl: string,
): { ok: true; headers: Record<string, string> } | { ok: false } {
  let key: string | null
  try {
    key = readSecret(deps, configId)
  } catch {
    return { ok: false }
  }
  if (key !== null && key !== '') return { ok: true, headers: { Authorization: `Bearer ${key}` } }
  if (isLoopbackHttpUrl(baseUrl)) return { ok: true, headers: {} }
  return { ok: false }
}

/** 一次探针：先打 `/models`（最便宜，且最能判「钥匙对不对」） */
export async function probe(
  deps: AiDeps,
  cfg: { id: string; baseUrl: string; model?: string },
): Promise<AiProbeResult> {
  const auth = authHeadersFor(deps, cfg.id, cfg.baseUrl)
  if (!auth.ok) return { ok: false, reason: 'no-key' }
  const r = await requestJson(modelsUrl(cfg.baseUrl), { headers: auth.headers, signal: AbortSignal.timeout(MODELS_TIMEOUT_MS) }, deps.http)
  if (!r.ok) return { ok: false, reason: r.reason, ...(r.detail !== undefined ? { detail: r.detail } : {}) }
  if (r.status === 200) {
    const models = readModelIds(r.body)
    return { ok: true, models }
  }
  /**
   * 有的端点不提供 `/models`：退回一次最小对话探测（要有模型名才发得出去）。
   * 这是「测试通过、真调用失败」最常见的来源——只有一条路可试时，就试真路。
   */
  if (cfg.model !== undefined && cfg.model !== '') {
    const fallback = await chat(deps, { configId: cfg.id, baseUrl: cfg.baseUrl, model: cfg.model, user: 'ping' })
    if (fallback.ok) return { ok: true, models: [] }
    return { ok: false, reason: fallback.reason, ...(fallback.detail !== undefined ? { detail: fallback.detail } : {}) }
  }
  return { ok: false, reason: failureOf(r.status, 'models') }
}

/** 一次对话：发一段文字，收一段文字 */
export async function chat(deps: AiDeps, req: AiCall, signal?: AbortSignal): Promise<AiChatResult> {
  const reasoning = resolveReasoningSelection(req.baseUrl, req.model, req.reasoning)
  if (!reasoning.ok) return { ok: false, reason: 'bad-args' }
  const auth = authHeadersFor(deps, req.configId, req.baseUrl)
  if (!auth.ok) return { ok: false, reason: 'no-key' }
  const { configId: _configId, ...body } = req
  const timeout = AbortSignal.timeout(CHAT_TIMEOUT_MS)
  const r = await requestJson(chatCompletionsUrl(req.baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth.headers },
    body: JSON.stringify(buildChatBody(body)),
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  }, deps.http)
  if (!r.ok) return { ok: false, reason: r.reason, ...(r.detail !== undefined ? { detail: r.detail } : {}) }
  if (r.status !== 200) {
    const detail = typeof r.body === 'string' ? r.body.slice(0, 200) : undefined
    if (reasoning.fields !== null && (r.status === 400 || r.status === 422)) {
      return { ok: false, reason: 'reasoning-rejected', ...(detail !== undefined ? { detail } : {}) }
    }
    return { ok: false, reason: failureOf(r.status, 'chat'), ...(detail !== undefined ? { detail } : {}) }
  }
  const text = readChatText(r.body)
  if (text === null) return { ok: false, reason: 'bad-response' }
  const usage = (r.body as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } } | null)?.usage
  return {
    ok: true,
    text,
    ...(usage
      ? {
          usage: {
            ...(typeof usage.prompt_tokens === 'number' ? { input: usage.prompt_tokens } : {}),
            ...(typeof usage.completion_tokens === 'number' ? { output: usage.completion_tokens } : {}),
          },
        }
      : {}),
  }
}

/** 写/清一条配置的密钥（表单保存走这条；空串＝清空） */
export function setSecret(deps: AiSecretDeps, configId: string, secret: string): { ok: boolean } {
  return { ok: writeSecret(deps, configId, secret) }
}

/** 这条配置有没有密钥（表单只显示「有／没有」，不回显值）；钥匙串读失败时抛错，由 IPC 折成安全失败 */
export function hasSecret(deps: AiSecretDeps, configId: string): boolean {
  return readSecret(deps, configId) !== null
}
