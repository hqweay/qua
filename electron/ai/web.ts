/**
 * **网页搜索/抓取的主进程执行层**（HTTP 只在这里发，key 只在主进程钥匙串里读）。
 *
 * 所有安全判据在 core/ai/web.ts：这里负责超时、逐跳重定向校验（含 DNS 解析结果的内网检查）、
 * 响应体上限与 HTML 正文抽取；错误只回封闭码/短语，不把响应原文、URL 凭据或 key 回传渲染层。
 */
import { lookup } from 'node:dns/promises'
import type { Transport } from '../net/transport.ts'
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

async function readBodyLimited(res: Response, maxBytes: number): Promise<LimitedBody> {
  const declaredHeader = res.headers.get('content-length')
  const declared = declaredHeader === null || declaredHeader.trim() === '' ? Number.NaN : Number(declaredHeader)
  const totalBytes = Number.isFinite(declared) && declared >= 0 ? declared : undefined
  const body = res.body
  if (!body || typeof body.getReader !== 'function') {
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength <= maxBytes) return { bytes: buf, truncated: false, ...(totalBytes !== undefined ? { totalBytes } : {}) }
    return { bytes: buf.slice(0, maxBytes), truncated: true, ...(totalBytes !== undefined ? { totalBytes } : {}) }
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let truncated = false
  try {
    while (true) {
      const { done, value } = await reader.read()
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
    if (truncated) {
      try {
        await reader.cancel()
      } catch {
        /* ignore */
      }
    }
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

/** 只发一条 JSON-RPC `initialize` 探测（不调用工具、不跟随重定向、超时 5s） */
export async function probeMcpServer(deps: { http: Transport }, server: McpProbeServer): Promise<McpProbeResult> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  }
  for (const header of server.headers ?? []) headers[header.name] = header.value
  if (server.token !== undefined) headers.Authorization = `Bearer ${server.token}`
  let res: Response
  try {
    res = await deps.http(server.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'qua-probe', version: '1.0.0' },
        },
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
  } catch (err) {
    const name = (err as { name?: string } | null)?.name
    return name === 'TimeoutError' || name === 'AbortError'
      ? { ok: false, state: 'timeout', message: 'connection timed out' }
      : { ok: false, state: 'network', message: 'network error or unreachable endpoint' }
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, state: 'auth', status: res.status, message: `authentication failed (HTTP ${res.status})` }
  }
  if (res.status >= 300 && res.status < 400) {
    return { ok: false, state: 'http', status: res.status, message: 'endpoint returned a redirect; redirects are not followed' }
  }
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, state: 'http', status: res.status, message: `endpoint returned HTTP ${res.status}` }
  }
  let text = ''
  try {
    const body = await readBodyLimited(res, PROBE_BODY_LIMIT)
    text = decodeUtf8(body.bytes)
  } catch {
    return { ok: false, state: 'bad-response', status: res.status, message: 'could not read probe response' }
  }
  const contentType = res.headers.get('content-type') ?? ''
  let payload: string = text
  if (contentType.includes('text/event-stream')) {
    const dataLine = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith('data:'))
    if (!dataLine) return { ok: false, state: 'bad-response', status: res.status, message: 'SSE response contained no JSON-RPC data' }
    payload = dataLine.slice('data:'.length).trim()
  }
  try {
    const parsed = JSON.parse(payload) as { result?: { serverInfo?: { name?: unknown } }; error?: { message?: unknown } }
    if (parsed && typeof parsed === 'object' && parsed.result && typeof parsed.result === 'object') {
      const name = parsed.result.serverInfo?.name
      return {
        ok: true,
        state: 'ok',
        status: res.status,
        ...(typeof name === 'string' && name !== '' ? { serverName: name.slice(0, 80) } : {}),
      }
    }
    if (parsed && typeof parsed === 'object' && parsed.error) {
      const message = typeof parsed.error.message === 'string' ? parsed.error.message.slice(0, 160) : 'JSON-RPC error'
      return { ok: false, state: 'bad-response', status: res.status, message }
    }
  } catch {
    /* fallthrough */
  }
  return { ok: false, state: 'bad-response', status: res.status, message: 'response was not a JSON-RPC initialize result' }
}
