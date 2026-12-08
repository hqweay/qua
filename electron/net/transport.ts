/**
 * **主进程出站 HTTP 的唯一传输缝**：Node `fetch` 与 Electron `net.fetch` 都从这里过。
 *
 * ## 为什么是缝，不是全局 patch
 *
 * `fetch` 的 monkey-patch 能抓到所有请求，但没调用栈、类型丢失、测试互相污染。
 * 把传输做成可注入的函数，组合根只装一次 trace／夹具，测试也能直接喂假响应。
 * 新增一个 HTTP 功能时只要走这条缝，调试能力自动到手，不必再为它单独打 log。
 *
 * ## trace（开发者工具，默认关）
 *
 * ```
 * QUA_HTTP_TRACE=1 pnpm dev      # 一行/请求：method host+path status 耗时 错误类
 * QUA_HTTP_TRACE=full pnpm dev   # 同上，另带截断的请求/响应 body
 * ```
 *
 * 只记 **host ＋ path**：query、headers、凭据一律不进来（S3 的签名在 query 里，
 * 预签名 URL 本身就是凭据）。`full` 会带上 body，而 AI prompt 可能含笔记内容——
 * 所以它是**显式 opt-in**，不是默认。
 *
 * 为什么不接诊断记录器：那份文件是给用户诊断包看的，纪律是「永不记内容」；
 * 这里是开发者终端，受众不同，两者不共用。
 *
 * ## 夹具（控制面，默认关）
 *
 * ```
 * QUA_HTTP_FIXTURES=/tmp/http.json pnpm dev
 * ```
 *
 * 键是 `METHOD host+path`（query 忽略，签名 URL 也能匹配）；值是一份回复
 * `{ status?, headers?, body?, raw? }` 或一组回复（按次消费，末项重复）。
 * 文件**每次请求重读**——改夹具不用重启。未命中的请求继续走真传输。
 *
 * ```json
 * {
 *   "POST api.example.test/v1/chat/completions": [
 *     { "status": 200, "body": { "choices": [{ "message": { "content": "{}" } }] } },
 *     { "status": 429, "body": { "error": "slow down" } }
 *   ]
 * }
 * ```
 */
import { readFileSync } from 'node:fs'

/** `fetch` 与 Electron `net.fetch` 的共同形状（两者都返回标准 `Response`） */
export type Transport = (input: string | URL, init?: RequestInit) => Promise<Response>

/** `off`：不装 trace（零包装）；`meta`：只看形状；`full`：另带截断 body */
export type TraceMode = 'off' | 'meta' | 'full'

/** 一条 trace 的形状（不放进诊断文件；只在开发者终端与测试里用） */
export interface HttpTraceRecord {
  via: 'fetch' | 'net'
  method: string
  /** host ＋ path；query 与 userinfo 不进来 */
  target: string
  status?: number
  ms: number
  /** 封闭枚举：错误 message 可能带凭据，不记 */
  error?: 'timeout' | 'abort' | 'network' | 'other'
  /** 这条回复来自夹具（不是真网络）：避免把 200 的假响应当成端点好了 */
  fixture?: boolean
  requestBytes?: number
  responseBytes?: number
  /** 仅 `full` 模式；截断 */
  requestBody?: string
  responseBody?: string
}

export interface HttpTransportOptions {
  /** 真实传输（组合根注入；测试用假的） */
  fetch: Transport
  net: Transport
  /** 缺省从 `QUA_HTTP_TRACE` 读 */
  trace?: TraceMode
  /** 缺省 `console.log`（测试注入） */
  sink?: (line: string) => void
  /** 夹具文件；缺省从 `QUA_HTTP_FIXTURES` 读，空串＝关 */
  fixtures?: string
}

export interface HttpTransports {
  fetch: Transport
  net: Transport
}

/** 一条夹具回复：`raw` 优先；`body` 是字符串就原样，是对象就 JSON 序列化 */
interface FixtureReply {
  status?: number
  headers?: Record<string, string>
  body?: unknown
  raw?: string
}

type FixtureTable = Record<string, unknown>

/** full 模式最多保留的 body 字符数：够看清形状，不把终端灌满 */
const BODY_PREVIEW_CHARS = 2000
/** full 模式不碰超过这个字节数的文本响应（大 JSON 只报大小） */
const BODY_PREVIEW_MAX_BYTES = 256 * 1024
/** 夹具响应带这个头，trace 据此标 `:fixture`（不改变正文，消费方忽略即可） */
const FIXTURE_HEADER = 'x-qua-http-fixture'

/**
 * 装一对传输（`fetch` 与 `net.fetch`），可选 trace 与夹具。
 *
 * 测试只关心一条时给同一个假函数也行；生产由组合根注入两个真实实现。
 */
export function createHttpTransports(o: HttpTransportOptions): HttpTransports {
  const mode = o.trace ?? traceModeOf(process.env.QUA_HTTP_TRACE)
  const sink = o.sink ?? ((line: string) => console.log(line))
  const fixtures = o.fixtures ?? process.env.QUA_HTTP_FIXTURES ?? ''
  const cursors = new Map<string, number>()
  const wrap = (base: Transport, via: 'fetch' | 'net'): Transport => {
    const withFixture = fixtures === '' ? base : fixtureTransport(base, fixtures, cursors)
    return traced(withFixture, via, mode, sink)
  }
  return { fetch: wrap(o.fetch, 'fetch'), net: wrap(o.net, 'net') }
}

function traceModeOf(raw: string | undefined): TraceMode {
  if (raw === 'full') return 'full'
  if (raw === undefined || raw === '' || raw === '0' || raw === 'off') return 'off'
  return 'meta'
}

/** `off` ⇒ 原函数（零包装）；否则按 `full` 决定是否克隆响应取 body */
function traced(base: Transport, via: 'fetch' | 'net', mode: TraceMode, sink: (line: string) => void): Transport {
  if (mode === 'off') return base
  return async (input, init) => {
    const started = performance.now()
    const method = (init?.method ?? 'GET').toUpperCase()
    const target = targetOf(input)
    const requestBody = mode === 'full' ? previewRequest(init?.body) : undefined
    const requestBytes = typeof init?.body === 'string' ? Buffer.byteLength(init.body) : undefined
    try {
      const res = await base(input, init)
      const responseBytes = responseBytesOf(res)
      const record: HttpTraceRecord = {
        via,
        method,
        target,
        status: res.status,
        ms: Math.round(performance.now() - started),
        ...(res.headers.get(FIXTURE_HEADER) === '1' ? { fixture: true } : {}),
        ...(requestBytes !== undefined ? { requestBytes } : {}),
        ...(responseBytes !== undefined ? { responseBytes } : {}),
        ...(requestBody !== undefined ? { requestBody } : {}),
      }
      if (mode === 'full') {
        const body = await previewResponse(res)
        if (body !== undefined) record.responseBody = body
      }
      sink(formatRecord(record))
      return res
    } catch (err) {
      sink(
        formatRecord({
          via,
          method,
          target,
          ms: Math.round(performance.now() - started),
          error: classify(err),
          ...(requestBytes !== undefined ? { requestBytes } : {}),
          ...(requestBody !== undefined ? { requestBody } : {}),
        }),
      )
      throw err
    }
  }
}

/** `METHOD host+path`：夹具键与 trace 目标共用这一条（query 不参与） */
function targetOf(input: string | URL): string {
  try {
    const url = new URL(String(input))
    return `${url.host}${url.pathname}`
  } catch {
    return '(bad url)'
  }
}

function responseBytesOf(res: Response): number | undefined {
  const raw = res.headers.get('content-length')
  if (raw === null) return undefined
  const len = Number(raw)
  return Number.isFinite(len) && len >= 0 ? len : undefined
}

function previewRequest(body: BodyInit | null | undefined): string | undefined {
  if (typeof body !== 'string') return undefined
  return truncate(body)
}

async function previewResponse(res: Response): Promise<string | undefined> {
  const contentType = res.headers.get('content-type') ?? ''
  // 只截文本/JSON：下载是 octet-stream，clone().text() 会把整个安装包读进内存
  if (!/^(application\/json|text\/)/i.test(contentType)) return undefined
  const len = responseBytesOf(res)
  if (len !== undefined && len > BODY_PREVIEW_MAX_BYTES) return `…(${len} bytes)`
  try {
    return truncate(await res.clone().text())
  } catch {
    return undefined
  }
}

function truncate(text: string): string {
  return text.length > BODY_PREVIEW_CHARS ? `${text.slice(0, BODY_PREVIEW_CHARS)}…` : text
}

function classify(err: unknown): HttpTraceRecord['error'] {
  const name = err !== null && typeof err === 'object' && 'name' in err ? String(err.name) : ''
  if (name === 'TimeoutError') return 'timeout'
  if (name === 'AbortError') return 'abort'
  if (err instanceof TypeError) return 'network'
  return 'other'
}

function formatRecord(r: HttpTraceRecord): string {
  const req = r.requestBytes !== undefined ? ` req=${r.requestBytes}B` : ''
  const res = r.responseBytes !== undefined ? ` res=${r.responseBytes}B` : ''
  const err = r.error !== undefined ? ` !${r.error}` : ''
  const tag = `[http:${r.via}${r.fixture ? ':fixture' : ''}]`
  const lines = [`${tag} ${r.method} ${r.target} ${r.status ?? 'ERR'} ${r.ms}ms${req}${res}${err}`]
  if (r.requestBody !== undefined) lines.push(`  req ${r.requestBody}`)
  if (r.responseBody !== undefined) lines.push(`  res ${r.responseBody}`)
  return lines.join('\n')
}

/** 夹具装饰：命中就返回录制的响应，未命中继续走真传输；文件每次请求重读 */
function fixtureTransport(base: Transport, path: string, cursors: Map<string, number>): Transport {
  return async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const key = `${method} ${targetOf(input)}`
    const reply = replyFor(loadFixtureTable(path), key, cursors)
    return reply === null ? base(input, init) : responseOf(reply)
  }
}

function loadFixtureTable(path: string): FixtureTable {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (e) {
    throw new Error(`http fixtures: cannot read ${path}: ${e instanceof Error ? e.message : String(e)}`)
  }
  let table: unknown
  try {
    table = JSON.parse(raw)
  } catch {
    throw new Error(`http fixtures: ${path} is not valid JSON`)
  }
  if (!isTable(table)) {
    throw new Error(`http fixtures: ${path} must be an object keyed by "METHOD host+path"`)
  }
  return table
}

function isTable(v: unknown): v is FixtureTable {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function isReply(v: unknown): v is FixtureReply {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** 一个键可以给一组回复：按次消费，末项重复（重试/分页不需要写无限条） */
function replyFor(table: FixtureTable, key: string, cursors: Map<string, number>): FixtureReply | null {
  if (!Object.hasOwn(table, key)) return null
  const value = table[key]
  const list = Array.isArray(value) ? value : [value]
  if (list.length === 0) return null
  const index = cursors.get(key) ?? 0
  cursors.set(key, index + 1)
  const pick = list[Math.min(index, list.length - 1)]
  if (!isReply(pick)) throw new Error(`http fixtures: bad reply for ${key}`)
  return pick
}

function responseOf(reply: FixtureReply): Response {
  const status = typeof reply.status === 'number' ? reply.status : 200
  const headers = new Headers(reply.headers ?? {})
  headers.set(FIXTURE_HEADER, '1')
  if (reply.raw !== undefined) return new Response(reply.raw, { status, headers })
  if (reply.body === undefined || reply.body === null) return new Response(null, { status, headers })
  if (typeof reply.body === 'string') return new Response(reply.body, { status, headers })
  if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(reply.body), { status, headers })
}
