/**
 * **网页搜索/抓取的主进程执行层**（HTTP 只在这里发，key 只在主进程钥匙串里读）。
 *
 * 所有安全判据在 core/ai/web.ts：这里负责超时、逐跳重定向校验（含 DNS 解析结果的内网检查）、
 * 响应体上限与 HTML 正文抽取；错误只回封闭码/短语，不把响应原文、URL 凭据或 key 回传渲染层。
 */
import { lookup } from 'node:dns/promises'
import type { Transport } from '../net/transport.ts'
import { EXTERNAL_MCP_URL_MAX, parseExternalMcpUrl } from '../../src/core/ai/mcp-servers.ts'
import {
  buildWebSearchRequest,
  checkWebFetchTarget,
  extractFetchContent,
  isPrivateHostname,
  isPrivateIp,
  parseWebFetchUrl,
  parseWebSearchResponse,
  resolveWebConfig,
  WEB_FETCH_MAX_REDIRECTS,
  webSearchSecretId,
  type AiWebPrefs,
  type ResolvedWebConfig,
  type WebFetchOutcome,
  type WebSearchOutcome,
  type WebToolError,
  type WebToolErrorCode,
} from '../../src/core/ai/web.ts'

const SEARCH_TIMEOUT_MS = 15_000
const SEARCH_BODY_LIMIT = 1_048_576
const PROBE_TIMEOUT_MS = 5_000
const PROBE_BODY_LIMIT = 65_536
const DNS_TIMEOUT_MS = 3_000

export interface WebToolDeps {
  http: Transport
  readSecret: (secretId: string) => string | null
  /** 单测注入解析结果；生产走系统 DNS 全部 A/AAAA */
  resolveHost?: (host: string) => Promise<string[]>
}

async function defaultResolveHost(host: string): Promise<string[]> {
  const bare = host.replace(/^\[|\]$/g, '')
  if (bare.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bare)) return [bare]
  const lookupPromise = lookup(bare, { all: true, verbatim: true })
  const timeout = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new DOMException('dns-timeout', 'TimeoutError')), DNS_TIMEOUT_MS)
    timer.unref?.()
  })
  const records = await Promise.race([lookupPromise, timeout])
  return records.map((r) => r.address)
}

function fail(code: WebToolErrorCode, message: string): WebToolError {
  return { code, message }
}

function errorOf(err: unknown): 'timeout' | 'network' {
  const name = (err as { name?: string } | null)?.name
  if (name === 'TimeoutError') return 'timeout'
  // 某些传输层抛出普通 Error；只认明确的 timeout 文案，不把无依据的 AbortError 当超时
  const message = err instanceof Error ? err.message : ''
  if (message === 'timeout' || message === 'dns-timeout') return 'timeout'
  return 'network'
}

interface LimitedBody {
  bytes: Uint8Array
  truncated: boolean
  totalBytes?: number
}

async function readBodyLimited(res: Response, maxBytes: number, signal?: AbortSignal): Promise<LimitedBody> {
  const declaredHeader = res.headers.get('content-length')
  const declared = declaredHeader === null || declaredHeader.trim() === '' ? Number.NaN : Number(declaredHeader)
  const totalBytes = Number.isFinite(declared) && declared >= 0 ? declared : undefined
  const body = res.body
  if (!body || typeof body.getReader !== 'function') {
    const buf = new Uint8Array(await withSignal(res.arrayBuffer(), signal))
    if (buf.byteLength <= maxBytes) return { bytes: buf, truncated: false, ...(totalBytes !== undefined ? { totalBytes } : {}) }
    return { bytes: buf.slice(0, maxBytes), truncated: true, ...(totalBytes !== undefined ? { totalBytes } : {}) }
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let truncated = false
  try {
    while (true) {
      const { done, value } = await withSignal(reader.read(), signal)
      if (done) break
      if (!value || value.byteLength === 0) continue
      const remaining = maxBytes - size
      if (remaining <= 0) {
        truncated = true
        break
      }
      if (value.byteLength > remaining) {
        chunks.push(value.slice(0, remaining))
        size += remaining
        truncated = true
        break
      }
      chunks.push(value)
      size += value.byteLength
    }
  } finally {
    if (truncated || signal?.aborted) void reader.cancel().catch(() => {})
  }
  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return {
    bytes: out,
    truncated,
    ...(totalBytes !== undefined ? { totalBytes } : {}),
  }
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

function readSecretSafe(deps: WebToolDeps, id: string): string | null {
  try {
    const value = deps.readSecret(id)
    return typeof value === 'string' && value.trim() !== '' ? value : null
  } catch {
    return null
  }
}

async function fetchSearch(
  deps: WebToolDeps,
  cfg: ResolvedWebConfig,
  rawQuery: unknown,
  maxResultsOverride: unknown,
): Promise<WebSearchOutcome> {
  if (typeof rawQuery !== 'string') return { ok: false, error: fail('bad-args', 'query must be a non-empty string') }
  let maxResults = cfg.search.maxResults
  if (maxResultsOverride !== undefined) {
    if (
      typeof maxResultsOverride !== 'number' ||
      !Number.isInteger(maxResultsOverride) ||
      maxResultsOverride < 1 ||
      maxResultsOverride > 10
    ) {
      return { ok: false, error: fail('bad-args', 'maxResults must be an integer between 1 and 10') }
    }
    maxResults = maxResultsOverride
  }
  const searchCfg = { ...cfg.search, maxResults }
  const key = readSecretSafe(deps, webSearchSecretId(searchCfg.provider))
  const built = buildWebSearchRequest(searchCfg, key, rawQuery)
  if (!built.ok) return built
  let res: Response
  try {
    res = await deps.http(built.request.url, {
      method: built.request.method,
      headers: built.request.headers,
      ...(built.request.body !== undefined ? { body: built.request.body } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    })
  } catch (err) {
    const reason = errorOf(err)
    return {
      ok: false,
      error: fail(
        reason,
        reason === 'timeout'
          ? 'web search timed out'
          : 'web search request failed (network error or DNS failure)',
      ),
    }
  }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    return { ok: false, error: fail('bad-response', 'search provider returned a redirect; redirects are not followed for API requests') }
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, error: fail('http', `search provider rejected the credentials (HTTP ${res.status}); check the API key in Settings → AI → Web`) }
  }
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, error: fail('http', `search provider returned HTTP ${res.status}`) }
  }
  let text: string
  try {
    const body = await readBodyLimited(res, SEARCH_BODY_LIMIT)
    if (body.truncated) return { ok: false, error: fail('bad-response', 'search provider response exceeded the size limit') }
    text = decodeUtf8(body.bytes)
  } catch (err) {
    const reason = errorOf(err)
    return { ok: false, error: fail(reason, reason === 'timeout' ? 'web search timed out while reading the response' : 'failed to read search response') }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = text
  }
  const results = parseWebSearchResponse(searchCfg.provider, parsed, searchCfg.maxResults)
  if (results === null) {
    return { ok: false, error: fail('bad-response', 'search provider returned an unrecognized response shape') }
  }
  return { ok: true, provider: searchCfg.provider, query: built.query, results, untrusted: true }
}

async function fetchUrl(deps: WebToolDeps, cfg: ResolvedWebConfig, rawUrl: unknown): Promise<WebFetchOutcome> {
  if (!cfg.fetch.enabled) {
    return {
      ok: false,
      error: fail('not-configured', 'Web fetch is disabled. Enable it in Settings → AI → Web.'),
    }
  }
  if (typeof rawUrl !== 'string') return { ok: false, error: fail('bad-args', 'url must be a non-empty string') }
  let current = rawUrl.trim()
  const resolveHost = deps.resolveHost ?? defaultResolveHost
  for (let redirects = 0; redirects <= WEB_FETCH_MAX_REDIRECTS; redirects++) {
    const parsed = parseWebFetchUrl(current)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    const host = parsed.url.hostname.replace(/^\[|\]$/g, '')
    let resolvedIps: string[] = []
    if (!cfg.fetch.allowPrivate) {
      if (host.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
        resolvedIps = [host]
      } else if (!isPrivateHostname(host)) {
        try {
          resolvedIps = await resolveHost(host)
        } catch (err) {
          const reason = errorOf(err)
          return {
            ok: false,
            error: fail(
              reason,
              reason === 'timeout' ? 'DNS lookup timed out' : `could not resolve host: ${host}`,
            ),
          }
        }
      }
    }
    const checked = checkWebFetchTarget(current, cfg.fetch, resolvedIps)
    if (!checked.ok) return { ok: false, error: checked.error }
    if (!cfg.fetch.allowPrivate && resolvedIps.some((ip) => isPrivateIp(ip))) {
      return { ok: false, error: fail('blocked-host', `private or loopback address is not allowed: ${host}`) }
    }
    let res: Response
    try {
      res = await deps.http(checked.url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
          'User-Agent': 'Qua/1.0 (+https://github.com/hqweay/qua)',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(cfg.fetch.timeoutMs),
      })
    } catch (err) {
      const reason = errorOf(err)
      return {
        ok: false,
        error: fail(
          reason,
          reason === 'timeout'
            ? `web fetch timed out after ${cfg.fetch.timeoutMs}ms`
            : 'web fetch request failed (network error)',
        ),
      }
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location) return { ok: false, error: fail('http', `server returned HTTP ${res.status} without a redirect location`) }
      if (redirects >= WEB_FETCH_MAX_REDIRECTS) {
        return { ok: false, error: fail('redirect-limit', `too many redirects (max ${WEB_FETCH_MAX_REDIRECTS})`) }
      }
      let next: URL
      try {
        next = new URL(location, checked.url)
      } catch {
        return { ok: false, error: fail('bad-url', 'redirect location is not a valid URL') }
      }
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        return { ok: false, error: fail('bad-url', 'redirect to a non-http(s) URL is not allowed') }
      }
      current = next.toString()
      continue
    }
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, error: fail('http', `web fetch returned HTTP ${res.status}`) }
    }
    const contentType = res.headers.get('content-type') ?? ''
    let body: LimitedBody
    try {
      body = await readBodyLimited(res, cfg.fetch.maxBytes)
    } catch (err) {
      const reason = errorOf(err)
      return {
        ok: false,
        error: fail(reason, reason === 'timeout' ? 'web fetch timed out while reading the response' : 'failed to read response body'),
      }
    }
    const extracted = extractFetchContent(contentType, decodeUtf8(body.bytes))
    if (extracted === null) {
      return {
        ok: false,
        error: fail('unsupported', `unsupported content type: ${contentType.split(';', 1)[0]?.trim() || 'unknown'}`),
      }
    }
    let text = extracted.text
    let truncated = extracted.truncated
    if (body.truncated) {
      truncated = true
      const declaredTotal = body.totalBytes !== undefined ? ` (${body.totalBytes} bytes total)` : ''
      text = `${text}\n[truncated: response body exceeded the ${cfg.fetch.maxBytes}-byte limit${declaredTotal}]`
    }
    return {
      ok: true,
      url: checked.url.toString(),
      status: res.status,
      contentType,
      ...(extracted.title !== undefined ? { title: extracted.title } : {}),
      text,
      truncated,
      bytesRead: body.bytes.byteLength,
      untrusted: true,
    }
  }
  return { ok: false, error: fail('redirect-limit', `too many redirects (max ${WEB_FETCH_MAX_REDIRECTS})`) }
}

export interface WebToolkit {
  search: (query: unknown, maxResults?: unknown) => Promise<WebSearchOutcome>
  fetch: (url: unknown) => Promise<WebFetchOutcome>
}

export function createWebToolkit(deps: WebToolDeps, prefs: AiWebPrefs | undefined): WebToolkit {
  const cfg = resolveWebConfig(prefs)
  return {
    search: (query, maxResults) => fetchSearch(deps, cfg, query, maxResults),
    fetch: (url) => fetchUrl(deps, cfg, url),
  }
}

/* ------------------------------------------------------------ 外部 MCP 只读探测 */

export type McpProbeState = 'ok' | 'auth' | 'http' | 'timeout' | 'network' | 'bad-response'

export interface McpProbeResult {
  ok: boolean
  state: McpProbeState
  status?: number
  serverName?: string
  message?: string
}

export interface McpProbeServer {
  transport: 'http' | 'sse'
  url: string
  headers?: readonly { name: string; value: string }[]
  token?: string
}

type SseEvent = { event: string; data: string }

// 旧版 SSE 的 endpoint 可以是相对地址并附带会话参数，凭据只给配置的源。
function sseEndpoint(raw: string, base: URL): URL | null {
  if (!raw || raw.length > EXTERNAL_MCP_URL_MAX || /[\s\u0000-\u001f\u007f\\#]/.test(raw)) return null
  try {
    const url = new URL(raw, base)
    return url.origin === base.origin && !url.username && !url.password ? url : null
  } catch {
    return null
  }
}

function probeHeaders(server: McpProbeServer, mode: 'http' | 'sse'): Headers {
  const headers = new Headers()
  for (const header of server.headers ?? []) headers.set(header.name, header.value)
  headers.set('Accept', mode === 'sse' ? 'text/event-stream' : 'application/json, text/event-stream')
  if (mode === 'http') headers.set('Content-Type', 'application/json')
  if (server.token !== undefined) headers.set('Authorization', `Bearer ${server.token}`)
  return headers
}

function initializeBody(): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'qua-probe', version: '1.0.0' },
    },
  })
}

function probeStatus(res: Response): McpProbeResult | null {
  if (res.status === 401 || res.status === 403) {
    return { ok: false, state: 'auth', status: res.status, message: `authentication failed (HTTP ${res.status})` }
  }
  if (res.status >= 300 && res.status < 400) {
    return { ok: false, state: 'http', status: res.status, message: 'endpoint returned a redirect; redirects are not followed' }
  }
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, state: 'http', status: res.status, message: `endpoint returned HTTP ${res.status}` }
  }
  return null
}

function parseInitialize(raw: string, status: number): McpProbeResult | null {
  try {
    const value = JSON.parse(raw) as {
      jsonrpc?: unknown
      id?: unknown
      result?: { serverInfo?: { name?: unknown } }
      error?: unknown
    }
    if (!value || typeof value !== 'object' || value.id !== 1) return null
    if (value.error !== undefined) {
      return { ok: false, state: 'bad-response', status, message: 'initialize returned a JSON-RPC error' }
    }
    const name = value.result?.serverInfo?.name
    if (value.jsonrpc !== '2.0' || typeof name !== 'string' || !name.trim()) {
      return { ok: false, state: 'bad-response', status, message: 'invalid initialize response' }
    }
    return {
      ok: true,
      state: 'ok',
      status,
      serverName: name.trim().slice(0, 80),
    }
  } catch {
    return null
  }
}

function withSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      signal.removeEventListener('abort', abort)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      value => { signal.removeEventListener('abort', abort); resolve(value) },
      error => { signal.removeEventListener('abort', abort); reject(error) },
    )
  })
}

interface ProbeSseReader {
  next: () => Promise<SseEvent | null>
  cancel: () => void
}

function makeSseReader(response: Response, signal: AbortSignal): ProbeSseReader {
  const reader = response.body?.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let bytes = 0
  let ended = reader === undefined
  let event = 'message'
  let data: string[] = []
  return {
    async next(): Promise<SseEvent | null> {
      if (!reader) return null
      while (true) {
        const lineEnd = /\r\n|\r|\n/.exec(buffer)
        if (lineEnd && !(lineEnd[0] === '\r' && lineEnd.index === buffer.length - 1 && !ended)) {
          const line = buffer.slice(0, lineEnd.index)
          buffer = buffer.slice(lineEnd.index + lineEnd[0].length)
          if (line === '') {
            const result = data.length ? { event, data: data.join('\n') } : null
            event = 'message'
            data = []
            if (result) return result
            continue
          }
          if (line.startsWith(':')) continue
          const colon = line.indexOf(':')
          const field = colon < 0 ? line : line.slice(0, colon)
          const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
          if (field === 'event') event = value
          else if (field === 'data') data.push(value)
          continue
        }
        if (ended) return null
        const part = await withSignal(reader.read(), signal)
        if (part.done) {
          buffer += decoder.decode()
          ended = true
          continue
        }
        bytes += part.value.byteLength
        if (bytes > PROBE_BODY_LIMIT) throw new RangeError('probe response too large')
        buffer += decoder.decode(part.value, { stream: true })
      }
    },
    cancel(): void {
      if (reader) void reader.cancel().catch(() => {})
    },
  }
}

async function readJsonProbe(res: Response, signal: AbortSignal): Promise<McpProbeResult> {
  try {
    const { bytes, truncated } = await readBodyLimited(res, PROBE_BODY_LIMIT, signal)
    if (truncated) return { ok: false, state: 'bad-response', status: res.status, message: 'probe response too large' }
    return parseInitialize(decodeUtf8(bytes), res.status)
      ?? { ok: false, state: 'bad-response', status: res.status, message: 'response was not an initialize result' }
  } catch (err) {
    if (signal.aborted) throw signal.reason
    return {
      ok: false,
      state: 'bad-response',
      status: res.status,
      message: err instanceof RangeError ? 'probe response too large' : 'could not read probe response',
    }
  }
}

async function readSseProbe(res: Response, stream: ProbeSseReader): Promise<McpProbeResult> {
  while (true) {
    const event = await stream.next()
    if (!event) return { ok: false, state: 'bad-response', status: res.status, message: 'event stream ended before initialize response' }
    if (event.event !== 'message' && event.event !== '') continue
    const result = parseInitialize(event.data, res.status)
    if (result) return result
  }
}

/** 只发一条 JSON-RPC `initialize` 探测；按传输协议握手，绝不调用工具。 */
export async function probeMcpServer(deps: { http: Transport }, server: McpProbeServer): Promise<McpProbeResult> {
  const configuredUrl = parseExternalMcpUrl(server.url)
  if (!configuredUrl) return { ok: false, state: 'bad-response', message: 'invalid MCP endpoint' }
  const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS)
  const request = (url: URL, mode: 'http' | 'sse'): Promise<Response> => withSignal(
    deps.http(url, {
      method: mode === 'sse' ? 'GET' : 'POST',
      headers: probeHeaders(server, mode),
      ...(mode === 'http' ? { body: initializeBody() } : {}),
      redirect: 'manual',
      signal,
    }),
    signal,
  )
  try {
    if (server.transport === 'sse') {
      const streamResponse = await request(configuredUrl, 'sse')
      const statusError = probeStatus(streamResponse)
      if (statusError) {
        void streamResponse.body?.cancel().catch(() => {})
        return statusError
      }
      if (!(streamResponse.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
        void streamResponse.body?.cancel().catch(() => {})
        return { ok: false, state: 'bad-response', status: streamResponse.status, message: 'SSE endpoint did not return an event stream' }
      }
      const stream = makeSseReader(streamResponse, signal)
      try {
        let endpointText = ''
        while (endpointText === '') {
          const event = await stream.next()
          if (!event) return { ok: false, state: 'bad-response', status: streamResponse.status, message: 'event stream ended before endpoint' }
          if (event.event === 'endpoint') endpointText = event.data
        }
        const endpoint = sseEndpoint(endpointText, configuredUrl)
        if (!endpoint) {
          return { ok: false, state: 'bad-response', status: streamResponse.status, message: 'SSE endpoint must stay on the configured origin' }
        }
        const post = await request(endpoint, 'http')
        const postError = probeStatus(post)
        void post.body?.cancel().catch(() => {})
        if (postError) return postError
        return await readSseProbe(streamResponse, stream)
      } finally {
        stream.cancel()
      }
    }

    const response = await request(configuredUrl, 'http')
    const statusError = probeStatus(response)
    if (statusError) {
      void response.body?.cancel().catch(() => {})
      return statusError
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    if (contentType.includes('text/event-stream')) {
      const stream = makeSseReader(response, signal)
      try {
        return await readSseProbe(response, stream)
      } finally {
        stream.cancel()
      }
    }
    if (contentType.includes('application/json') || contentType.includes('+json')) return await readJsonProbe(response, signal)
    void response.body?.cancel().catch(() => {})
    return { ok: false, state: 'bad-response', status: response.status, message: 'unsupported initialize response type' }
  } catch (err) {
    const name = (err as { name?: string } | null)?.name
    if (err instanceof RangeError) {
      return { ok: false, state: 'bad-response', message: 'probe response too large' }
    }
    return signal.aborted || name === 'TimeoutError' || name === 'AbortError'
      ? { ok: false, state: 'timeout', message: 'connection timed out' }
      : { ok: false, state: 'network', message: 'network error or unreachable endpoint' }
  }
}
