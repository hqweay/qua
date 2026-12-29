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
import { isAiHttpProtocol, isLoopbackHttpUrl, type AiHttpProtocol } from '../../src/core/ai/config.ts'
import {
  classifyAiProviderErrorText,
  extractAiErrorText,
  isTransientAiConnectionText,
  type AiChatRequest,
  type AiChatResult,
  type AiFailure,
  type AiProbeResult,
  type AiRunStats,
  type AiTimeoutPhase,
} from '../../src/core/ai/provider.ts'
import { createChatSseDecoder, normalizeAiStreamEvent, type AiStreamEvent } from '../../src/core/ai/stream.ts'
import { httpAuthHeaders, httpChatRequest, httpChatResult, httpModelIds, httpModelsUrl } from '../../src/core/ai/http-protocol.ts'
import { resolveReasoningSelection } from '../../src/core/ai/reasoning.ts'

/** 模型接口超时预算：分阶段超时，不再用单一总时限截断正常长回答 */
export interface ChatTimeoutLimits {
  /** 非流式请求总时限 */
  chatMs: number
  /** 流式：建连/等待响应头 */
  connectMs: number
  /** 流式：相邻两次有效数据之间的空闲时限 */
  idleMs: number
  /** 流式：单次尝试自身的安全总上限 */
  totalMs: number
}

export const DEFAULT_CHAT_TIMEOUTS: ChatTimeoutLimits = {
  chatMs: 180_000,
  connectMs: 60_000,
  idleMs: 180_000,
  totalMs: 30 * 60_000,
}

const MODELS_TIMEOUT_MS = 15_000
const PROBE_CHAT_TIMEOUT_MS = 30_000
const MODELS_MAX_PAGES = 100
const MODELS_MAX_ITEMS = 10_000
const MODELS_MAX_CURSOR_LENGTH = 2_048

/**
 * 把一次 HTTP 失败折成封闭的失败码。
 *
 * 顺序有讲究：401/403 是「钥匙不对」，404 在对话端点上多半是「模型名不对」，
 * 429 是限流，408/504 是上游超时，其余非 2xx 按「端点回了看不懂的东西」。
 */
function failureOf(status: number, where: 'chat' | 'models'): AiFailure {
  if (status === 401 || status === 403) return 'auth'
  if (status === 402) return 'quota'
  if (status === 429) return 'rate-limited'
  if (status === 408 || status === 504) return 'timeout'
  if (status === 404) return where === 'chat' ? 'bad-model' : 'network'
  return 'bad-response'
}

interface AbortScope {
  signal: AbortSignal
  callerAborted: () => boolean
  timedOut: () => boolean
  timeoutPhase: () => AiTimeoutPhase | null
  armPhase: (ms: number, phase: AiTimeoutPhase) => void
  armTotal: (ms: number) => void
  dispose: () => void
}

/** 把外部取消和本层超时分成独立原因，避免 AbortError 一律被猜成超时 */
function createAbortScope(caller?: AbortSignal): AbortScope {
  const controller = new AbortController()
  let timedOut = false
  let timeoutKind: AiTimeoutPhase | null = null
  let phaseTimer: ReturnType<typeof setTimeout> | null = null
  let totalTimer: ReturnType<typeof setTimeout> | null = null
  const abortWith = (reason: 'cancelled' | 'timeout', phase?: AiTimeoutPhase): void => {
    if (controller.signal.aborted) return
    if (reason === 'timeout') {
      timedOut = true
      timeoutKind = phase ?? null
    }
    controller.abort(new DOMException(reason, reason === 'timeout' ? 'TimeoutError' : 'AbortError'))
  }
  const onCallerAbort = (): void => abortWith('cancelled')
  if (caller) {
    if (caller.aborted) onCallerAbort()
    else caller.addEventListener('abort', onCallerAbort, { once: true })
  }
  return {
    signal: controller.signal,
    callerAborted: () => caller?.aborted === true,
    timedOut: () => timedOut,
    timeoutPhase: () => timeoutKind,
    armPhase(ms, phase) {
      if (phaseTimer !== null) clearTimeout(phaseTimer)
      phaseTimer = null
      if (!Number.isFinite(ms) || ms <= 0) return
      phaseTimer = setTimeout(() => abortWith('timeout', phase), ms)
      phaseTimer.unref?.()
    },
    armTotal(ms) {
      if (totalTimer !== null) clearTimeout(totalTimer)
      totalTimer = null
      if (!Number.isFinite(ms) || ms <= 0) return
      totalTimer = setTimeout(() => abortWith('timeout', 'total'), ms)
      totalTimer.unref?.()
    },
    dispose() {
      if (phaseTimer !== null) clearTimeout(phaseTimer)
      if (totalTimer !== null) clearTimeout(totalTimer)
      phaseTimer = null
      totalTimer = null
      caller?.removeEventListener('abort', onCallerAbort)
    },
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const onAbort = (): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err: unknown) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
    if (signal.aborted) onAbort()
  })
}

/** 判断异常是否来自调用方取消 / 本层超时；没有信号依据的 AbortError 不算超时 */
function errorFailureOf(err: unknown, signal?: AbortSignal): AiFailure | null {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : ''
  const reasonName = signal?.aborted && signal.reason && typeof signal.reason === 'object' && 'name' in signal.reason
    ? String((signal.reason as { name?: unknown }).name)
    : ''
  if (name === 'TimeoutError' || reasonName === 'TimeoutError') return 'timeout'
  if (signal?.aborted) return 'cancelled'
  return null
}

/** 发一次带鉴权的 GET/POST，把网络层异常也折成失败码；不跟随重定向 */
async function requestJson(
  url: string,
  init: RequestInit,
  http: Transport,
): Promise<{ ok: true; status: number; body: unknown } | { ok: false; reason: AiFailure; detail?: string }> {
  const signal = init.signal ?? undefined
  try {
    const responsePromise = http(url, { ...init, redirect: 'manual' })
    const res = signal ? await abortable(responsePromise, signal) : await responsePromise
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      return { ok: false, reason: 'bad-response' }
    }
    const textPromise = res.text()
    const text = signal ? await abortable(textPromise, signal) : await textPromise
    let body: unknown = null
    try {
      body = text === '' ? null : JSON.parse(text)
    } catch {
      body = null
    }
    return { ok: true, status: res.status, body: body ?? text }
  } catch (err) {
    const failure = errorFailureOf(err, init.signal ?? undefined)
    if (failure !== null) return { ok: false, reason: failure }
    return { ok: false, reason: 'network', detail: err instanceof Error ? err.message : String(err) }
  }
}

/** 一次调用要的密钥条目：配置 id（钥匙串按它派生条目） */
export type AiCall = AiChatRequest & {
  configId: string
  /** 仅主进程诊断用：安全计数回调（尝试次数/超时阶段），不进入请求体、不携带内容 */
  onStats?: (stats: AiRunStats) => void
}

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
  protocol?: AiHttpProtocol,
): { ok: true; headers: Record<string, string> } | { ok: false } {
  let key: string | null
  try {
    key = readSecret(deps, configId)
  } catch {
    return { ok: false }
  }
  if (key !== null && key !== '') return { ok: true, headers: httpAuthHeaders(key, protocol) }
  if (isLoopbackHttpUrl(baseUrl)) return { ok: true, headers: httpAuthHeaders(null, protocol) }
  return { ok: false }
}

/** 一次探针：先打 `/models`（最便宜，且最能判「钥匙对不对」） */
export async function probe(
  deps: AiDeps,
  cfg: { id: string; baseUrl: string; model?: string; protocol?: AiHttpProtocol },
): Promise<AiProbeResult> {
  if (cfg.protocol !== undefined && !isAiHttpProtocol(cfg.protocol)) return { ok: false, reason: 'bad-args' }
  const protocol = cfg.protocol ?? 'chat-completions'
  const auth = authHeadersFor(deps, cfg.id, cfg.baseUrl, cfg.protocol)
  if (!auth.ok) return { ok: false, reason: 'no-key' }
  const endpoint = httpModelsUrl(cfg.baseUrl, protocol)
  const signal = AbortSignal.timeout(MODELS_TIMEOUT_MS)
  const modelIds = new Set<string>()
  const seenCursors = new Set<string>()
  let totalItems = 0
  let cursor: string | undefined
  for (let pageIndex = 0; pageIndex < MODELS_MAX_PAGES; pageIndex += 1) {
    const url = cursor === undefined ? endpoint : modelPageUrl(endpoint, protocol, cursor)
    const r = await requestJson(url, { headers: auth.headers, signal }, deps.http)
    if (!r.ok) return { ok: false, reason: r.reason, ...(r.detail !== undefined ? { detail: r.detail } : {}) }
    if (r.status !== 200) {
      if (pageIndex === 0 && isUnsupportedModelsStatus(r.status) && typeof cfg.model === 'string' && cfg.model.trim() !== '') {
        const fallback = await chat(deps, { configId: cfg.id, baseUrl: cfg.baseUrl, protocol: cfg.protocol, model: cfg.model, user: 'ping' },
          undefined, undefined, { chatMs: PROBE_CHAT_TIMEOUT_MS })
        if (fallback.ok) return { ok: true, models: [] }
        return { ok: false, reason: fallback.reason, ...(fallback.detail !== undefined ? { detail: fallback.detail } : {}) }
      }
      return { ok: false, reason: failureOf(r.status, 'models') }
    }
    const page = modelListPageOf(r.body, protocol)
    if (page === null) return { ok: false, reason: 'bad-response' }
    totalItems += page.itemCount
    if (totalItems > MODELS_MAX_ITEMS) return { ok: false, reason: 'bad-response' }
    for (const model of page.models) modelIds.add(model)
    if (modelIds.size > MODELS_MAX_ITEMS) return { ok: false, reason: 'bad-response' }
    if (page.cursor === undefined) return { ok: true, models: [...modelIds] }
    if (seenCursors.has(page.cursor) || pageIndex + 1 >= MODELS_MAX_PAGES) return { ok: false, reason: 'bad-response' }
    seenCursors.add(page.cursor)
    cursor = page.cursor
  }
  return { ok: false, reason: 'bad-response' }
}

interface ModelListPage {
  models: string[]
  itemCount: number
  cursor?: string
}

function modelListPageOf(body: unknown, protocol: AiHttpProtocol): ModelListPage | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const raw = body as Record<string, unknown>
  if ((raw.error !== undefined && raw.error !== null) || raw.type === 'error' || raw.ok === false || (typeof raw.status === 'string' && raw.status.toLowerCase() === 'error')) return null
  const key = protocol === 'gemini' ? 'models' : protocol === 'anthropic' ? 'data' : Array.isArray(raw.data) ? 'data' : 'models'
  const list = raw[key]
  if (!Array.isArray(list)) return null
  const validItem = list.every((item) => {
    if (typeof item === 'string') return item.trim() !== ''
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return false
    const entry = item as Record<string, unknown>
    const id = protocol === 'gemini' ? entry.name : entry.id
    return typeof id === 'string' && id.trim() !== ''
  })
  if (!validItem) return null
  let cursor: string | undefined
  if (protocol === 'gemini') {
    if (raw.nextPageToken !== undefined && raw.nextPageToken !== null) {
      if (typeof raw.nextPageToken !== 'string') return null
      if (raw.nextPageToken !== '') cursor = raw.nextPageToken
    }
  } else if (protocol === 'anthropic') {
    if (raw.has_more !== undefined && typeof raw.has_more !== 'boolean') return null
    if (raw.has_more === true) {
      if (typeof raw.last_id !== 'string' || raw.last_id.trim() === '') return null
      cursor = raw.last_id
    }
  }
  if (cursor !== undefined && (cursor.length > MODELS_MAX_CURSOR_LENGTH || /[\u0000-\u001f\u007f]/.test(cursor))) return null
  return { models: httpModelIds(body, protocol), itemCount: list.length, ...(cursor !== undefined ? { cursor } : {}) }
}

function modelPageUrl(endpoint: string, protocol: AiHttpProtocol, cursor: string): string {
  const url = new URL(endpoint)
  url.searchParams.set(protocol === 'gemini' ? 'pageToken' : 'after_id', cursor)
  return url.toString()
}

function isUnsupportedModelsStatus(status: number): boolean {
  return status === 404 || status === 405 || status === 501
}

function chatErrorOf(err: unknown, scope?: AbortScope): AiChatResult {
  if (scope?.timedOut()) return { ok: false, reason: 'timeout' }
  if (scope?.callerAborted()) return { ok: false, reason: 'cancelled' }
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : ''
  // 没有本层超时/外部取消依据的 AbortError 不武断归为 timeout（交给网络/重连路径）
  if (name === 'TimeoutError') return { ok: false, reason: 'timeout' }
  return { ok: false, reason: 'network', detail: err instanceof Error ? err.message : String(err) }
}

const CHAT_RETRY_DELAY_MS = 250

/** 退避等待；用户取消立即清掉计时器并 resolve(false)（取消/超时不再重试） */
function waitForChatRetry(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(ok)
    }
    const onAbort = (): void => finish(false)
    timer = setTimeout(() => finish(true), ms)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) finish(false)
  })
}

function responseErrorText(body: unknown): string {
  if (typeof body === 'string') return isTransientAiConnectionText(body) ? body : ''
  if (!body || typeof body !== 'object' || Array.isArray(body)) return ''
  const o = body as Record<string, unknown>
  if (o.error !== undefined) return extractAiErrorText(o.error)
  if (o.type === 'error' || o.type === 'response.failed') return extractAiErrorText(o)
  return ''
}

function isTransientResponseStatus(status: number): boolean {
  return status !== 400 && status !== 401 && status !== 403 && status !== 404 && status !== 422 && status !== 429
}

/** 一次对话：发一段文字，收一段文字；传入 onEvent 时走增量 SSE 并在每个 chunk 解出事件 */
export async function chat(
  deps: AiDeps,
  req: AiCall,
  signal?: AbortSignal,
  onEvent?: (event: AiStreamEvent) => void,
  limits: Partial<ChatTimeoutLimits> = {},
): Promise<AiChatResult> {
  const onStats = req.onStats
  let attempts = 0
  let timeoutPhase: AiTimeoutPhase | undefined
  const finish = (result: AiChatResult): AiChatResult => {
    if (onStats) {
      try {
        onStats({ attempts, ...(timeoutPhase !== undefined ? { timeoutPhase } : {}) })
      } catch {
        /* 诊断回调失败不影响这次请求本身 */
      }
    }
    return result
  }
  if (req.protocol !== undefined && !isAiHttpProtocol(req.protocol)) return finish({ ok: false, reason: 'bad-args' })
  const protocol = req.protocol ?? 'chat-completions'
  const reasoning = resolveReasoningSelection(req.baseUrl, req.model, req.reasoning, protocol)
  if (!reasoning.ok) return finish({ ok: false, reason: 'bad-args' })
  const auth = authHeadersFor(deps, req.configId, req.baseUrl, protocol)
  if (!auth.ok) return finish({ ok: false, reason: 'no-key' })
  const { configId: _configId, stream: _stream, onStats: _onStats, ...body } = req
  const streaming = typeof onEvent === 'function'
  const request = httpChatRequest({ ...body, ...(streaming ? { stream: true } : {}) })
  const { url, body: requestBody } = request
  const headers = { 'Content-Type': 'application/json', ...auth.headers }
  const bodyJson = JSON.stringify(requestBody)
  const timeouts: ChatTimeoutLimits = {
    chatMs: limits.chatMs ?? DEFAULT_CHAT_TIMEOUTS.chatMs,
    connectMs: limits.connectMs ?? DEFAULT_CHAT_TIMEOUTS.connectMs,
    idleMs: limits.idleMs ?? DEFAULT_CHAT_TIMEOUTS.idleMs,
    totalMs: limits.totalMs ?? DEFAULT_CHAT_TIMEOUTS.totalMs,
  }

  if (!streaming) {
    for (let attempt = 0; ; attempt += 1) {
      if (signal?.aborted) return finish({ ok: false, reason: 'cancelled' })
      const scope = createAbortScope(signal)
      scope.armPhase(timeouts.chatMs, 'chat')
      attempts += 1
      let r: Awaited<ReturnType<typeof requestJson>>
      try {
        r = await requestJson(url, {
          method: 'POST',
          headers,
          body: bodyJson,
          signal: scope.signal,
        }, deps.http)
      } finally {
        scope.dispose()
      }
      if (!r.ok) {
        if (signal?.aborted || scope.callerAborted()) return finish({ ok: false, reason: 'cancelled' })
        if (scope.timedOut()) {
          timeoutPhase = scope.timeoutPhase() ?? 'chat'
          return finish({ ok: false, reason: 'timeout' })
        }
        if (r.reason === 'network') {
          if (attempt === 0) {
            if (!(await waitForChatRetry(CHAT_RETRY_DELAY_MS, signal))) {
              return finish({ ok: false, reason: signal?.aborted ? 'cancelled' : 'timeout' })
            }
            continue
          }
          return finish({ ok: false, reason: 'connection-interrupted' })
        }
        return finish({ ok: false, reason: r.reason, ...(r.detail !== undefined ? { detail: r.detail } : {}) })
      }
      if (r.status !== 200) {
        if (signal?.aborted) return finish({ ok: false, reason: 'cancelled' })
        const detail = typeof r.body === 'string' ? r.body.slice(0, 200) : undefined
        if ((protocol === 'chat-completions' || protocol === 'responses') && reasoning.fields !== null && (r.status === 400 || r.status === 422)) {
          return finish({ ok: false, reason: 'reasoning-rejected', ...(detail !== undefined ? { detail } : {}) })
        }
        const errorText = extractAiErrorText(r.body)
        if (isTransientResponseStatus(r.status) && isTransientAiConnectionText(errorText)) {
          if (attempt === 0) {
            if (!(await waitForChatRetry(CHAT_RETRY_DELAY_MS, signal))) {
              return finish({ ok: false, reason: signal?.aborted ? 'cancelled' : 'timeout' })
            }
            continue
          }
          return finish({ ok: false, reason: 'connection-interrupted' })
        }
        return finish({ ok: false, reason: failureOf(r.status, 'chat'), ...(detail !== undefined ? { detail } : {}) })
      }
      const result = httpChatResult(r.body, protocol, { allowTruncated: req.json !== true })
      if (result.text === null) {
        if (signal?.aborted) return finish({ ok: false, reason: 'cancelled' })
        const errorText = responseErrorText(r.body)
        if (isTransientAiConnectionText(errorText)) {
          if (attempt === 0) {
            if (!(await waitForChatRetry(CHAT_RETRY_DELAY_MS, signal))) {
              return finish({ ok: false, reason: signal?.aborted ? 'cancelled' : 'timeout' })
            }
            continue
          }
          return finish({ ok: false, reason: 'connection-interrupted' })
        }
        const classified = errorText !== '' ? classifyAiProviderErrorText(errorText) : 'bad-response'
        return finish({ ok: false, reason: classified === 'connection-interrupted' ? 'bad-response' : classified })
      }
      return finish({ ok: true, text: result.text, ...(result.usage ? { usage: result.usage } : {}) })
    }
  }

  const emit = (raw: AiStreamEvent): void => {
    const event = normalizeAiStreamEvent(raw)
    if (!event) return
    try {
      onEvent!(event)
    } catch {
      /* 渲染层回调失败不影响这次请求本身 */
    }
  }
  interface StreamAttempt {
    result: AiChatResult
    retryable: boolean
    sawText: boolean
  }
  const runStreamAttempt = async (): Promise<StreamAttempt> => {
    let sawText = false
    const emitAttempt = (raw: AiStreamEvent): void => {
      const event = normalizeAiStreamEvent(raw)
      if (!event) return
      if (event.type === 'text') sawText = true
      try {
        onEvent!(event)
      } catch {
        /* 渲染层回调失败不影响这次请求本身 */
      }
    }
    const cancelled = (): StreamAttempt => ({ result: { ok: false, reason: 'cancelled' }, retryable: false, sawText })
    const timedOut = (): StreamAttempt => {
      timeoutPhase = scope.timeoutPhase() ?? 'total'
      return { result: { ok: false, reason: 'timeout' }, retryable: false, sawText }
    }
    const scope = createAbortScope(signal)
    try {
      scope.armTotal(timeouts.totalMs)
      scope.armPhase(timeouts.connectMs, 'connect')
      let res: Response
      try {
        attempts += 1
        res = await abortable(deps.http(url, {
          method: 'POST',
          headers,
          body: bodyJson,
          signal: scope.signal,
          redirect: 'manual',
        }), scope.signal)
      } catch (err) {
        if (scope.callerAborted()) return cancelled()
        if (scope.timedOut()) return timedOut()
        const mapped = chatErrorOf(err, scope)
        if (mapped.ok === false && mapped.reason === 'network') {
          return { result: { ok: false, reason: 'connection-interrupted' }, retryable: true, sawText }
        }
        return { result: mapped, retryable: false, sawText }
      }
      // 响应头到达后转为空闲超时：每个有效数据块都会续期
      scope.armPhase(timeouts.idleMs, 'idle')
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        return { result: { ok: false, reason: 'bad-response' }, retryable: false, sawText }
      }
      if (res.status !== 200) {
        let raw = ''
        try {
          raw = await abortable(res.text(), scope.signal)
        } catch {
          raw = ''
        }
        if (scope.callerAborted()) return cancelled()
        if (scope.timedOut()) return timedOut()
        const detail = raw.slice(0, 200)
        if ((protocol === 'chat-completions' || protocol === 'responses') && reasoning.fields !== null && (res.status === 400 || res.status === 422)) {
          return {
            result: { ok: false, reason: 'reasoning-rejected', ...(detail !== '' ? { detail } : {}) },
            retryable: false,
            sawText,
          }
        }
        if (isTransientResponseStatus(res.status) && isTransientAiConnectionText(raw)) {
          return { result: { ok: false, reason: 'connection-interrupted' }, retryable: true, sawText }
        }
        return {
          result: { ok: false, reason: failureOf(res.status, 'chat'), ...(detail !== '' ? { detail } : {}) },
          retryable: false,
          sawText,
        }
      }
      const contentType = res.headers.get('content-type') ?? ''
      if (!/text\/event-stream/i.test(contentType) || !res.body) {
        try {
          const raw = await abortable(res.text(), scope.signal)
          if (scope.callerAborted()) return cancelled()
          if (scope.timedOut()) return timedOut()
          let parsed: unknown = raw
          try { parsed = JSON.parse(raw) } catch { /* pure text response */ }
          const result = httpChatResult(parsed, protocol, { allowTruncated: req.json !== true })
          const text = result.text
          if (text === null) {
            if (isTransientAiConnectionText(raw)) {
              return { result: { ok: false, reason: 'connection-interrupted' }, retryable: true, sawText }
            }
            return { result: { ok: false, reason: 'bad-response' }, retryable: false, sawText }
          }
          if (text !== '') emitAttempt({ type: 'text', delta: text })
          return { result: { ok: true, text, ...(result.usage ? { usage: result.usage } : {}) }, retryable: false, sawText }
        } catch (err) {
          if (scope.callerAborted()) return cancelled()
          if (scope.timedOut()) return timedOut()
          const mapped = chatErrorOf(err, scope)
          if (mapped.ok === false && mapped.reason === 'network') {
            return { result: { ok: false, reason: 'connection-interrupted' }, retryable: true, sawText }
          }
          return { result: mapped, retryable: false, sawText }
        }
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      const sse = createChatSseDecoder(protocol)
      let endedByTerminal = false
      const cancelReader = (): void => {
        try {
          void reader.cancel().catch(() => {})
        } catch {
          /* ignore */
        }
      }
      try {
        for (;;) {
          const { done, value } = await abortable(reader.read(), scope.signal)
          if (done) break
          if (value && value.byteLength > 0) {
            scope.armPhase(timeouts.idleMs, 'idle')
            for (const event of sse.push(decoder.decode(value, { stream: true }))) emitAttempt(event)
            if (sse.done()) {
              endedByTerminal = true
              break
            }
          }
        }
        if (!endedByTerminal) {
          for (const event of sse.push(decoder.decode())) emitAttempt(event)
        }
        for (const event of sse.end()) emitAttempt(event)
      } catch (err) {
        cancelReader()
        if (scope.callerAborted()) return cancelled()
        if (scope.timedOut()) return timedOut()
        const mapped = chatErrorOf(err, scope)
        if (mapped.ok === false && mapped.reason === 'network') {
          return { result: { ok: false, reason: 'connection-interrupted' }, retryable: !sawText, sawText }
        }
        return { result: mapped, retryable: false, sawText }
      } finally {
        // 协议终态后主动释放连接，不再等待对端关闭响应体
        if (endedByTerminal) cancelReader()
        try {
          reader.releaseLock()
        } catch {
          /* 取消中的底层 read 仍 pending 时，不能释放 reader 锁 */
        }
      }
      if (scope.callerAborted()) return cancelled()
      if (scope.timedOut()) return timedOut()
      const errorText = sse.errorText()
      if (errorText !== '') {
        const reason = classifyAiProviderErrorText(errorText)
        if (reason === 'connection-interrupted') {
          return { result: { ok: false, reason }, retryable: !sawText && !scope.callerAborted(), sawText }
        }
        return { result: { ok: false, reason }, retryable: false, sawText }
      }
      if (!sse.complete()) {
        if (sse.done()) {
          return { result: { ok: false, reason: 'bad-response' }, retryable: false, sawText }
        }
        // EOF 没有 [DONE] 或 finish_reason：不能把半截流静默当完整回答
        return { result: { ok: false, reason: 'connection-interrupted' }, retryable: !sawText, sawText }
      }
      const result = sse.result({ allowTruncated: req.json !== true })
      if (result.text === null) return { result: { ok: false, reason: 'bad-response' }, retryable: false, sawText }
      return {
        result: {
          ok: true,
          text: result.text,
          ...(result.usage ? { usage: result.usage } : {}),
        },
        retryable: false,
        sawText,
      }
    } finally {
      scope.dispose()
    }
  }

  const first = await runStreamAttempt()
  if (first.result.ok) return finish(first.result)
  if (signal?.aborted) return finish({ ok: false, reason: 'cancelled' })
  if (!first.retryable || first.sawText) return finish(first.result)
  // 本次尝试没有正文/工具副作用：清掉可能已到的思考预览并显示真实重连状态，再发完整请求
  emit({ type: 'reset' })
  emit({ type: 'status', state: 'reconnecting' })
  if (!(await waitForChatRetry(CHAT_RETRY_DELAY_MS, signal))) {
    return finish({ ok: false, reason: signal?.aborted ? 'cancelled' : 'timeout' })
  }
  const second = await runStreamAttempt()
  if (signal?.aborted) return finish({ ok: false, reason: 'cancelled' })
  return finish(second.result)
}

/** 写/清一条配置的密钥（表单保存走这条；空串＝清空） */
export function setSecret(deps: AiSecretDeps, configId: string, secret: string): { ok: boolean } {
  return { ok: writeSecret(deps, configId, secret) }
}

/** 这条配置有没有密钥（表单只显示「有／没有」，不回显值）；钥匙串读失败时抛错，由 IPC 折成安全失败 */
export function hasSecret(deps: AiSecretDeps, configId: string): boolean {
  return readSecret(deps, configId) !== null
}

/** 主进程内部读取密钥（网页搜索/外部 MCP 注入用；绝不回渲染层） */
export function readSecretForMain(deps: AiSecretDeps, configId: string): string | null {
  return readSecret(deps, configId)
}
