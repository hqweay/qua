/**
 * **本机 HTTP 基座**（主进程，只是传输）：绑 `127.0.0.1`、Host 白名单、Bearer token。
 *
 * 两条端点：`POST /v1/invoke`（信封原样转发，只放行 `core.api/*` 命名空间）与
 * `POST /mcp`（无状态 Streamable HTTP JSON-RPC 子集，工具经 `electron/mcp.ts` 映射到
 * 白名单 `core.api/*` 命令）。声明侧的 `expose.http` 由渲染层 dispatcher 再核一遍。
 * 业务一字不做：信封转发给注入的 `forward`（由主进程转给库宿主网关），回执按错误码折成
 * HTTP 状态。审计只记时刻/client/命令/成败/错误码/参数指纹，不记内容。
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { processMcpPayload, type McpDelegationToolkit, type McpScope, type McpWebToolkit } from './mcp.ts'
import type { AiQuestionOutcome, AiQuestionRequest } from '../src/core/ai/question.ts'
import { apiCommandOpForHttp, apiHttpCommandOps } from '../src/core/api/contract.ts'
import { MAX_IMAGE_BYTES } from '../src/core/infra/assets.ts'

/** 本机接口端口（固定：设置面与调用方都按这个找；被占用时启动失败、面里如实说） */
export const API_PORT = 31415

/** 请求体上限：机器接口的载荷是 markdown 文本，2 MiB 足够且能挡住误传的整库 dump */
const BODY_LIMIT = 2 * 1024 * 1024
/** 资产上传上限（`POST /v1/assets`）：与图片档上限同一处常量（25 MiB）；入库走编辑器同一条路径（含设置里的 AVIF 压缩决策） */
const ASSET_BODY_LIMIT = MAX_IMAGE_BYTES

export type ApiReplyLike =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } }

export interface ApiServerDeps {
  /** 转发库宿主网关：返回回执；无当前库/宿主不可达 ⇒ `null`（503）。`action`＝应用内 run 的撤销动作 id（外部调用无） */
  forward: (envelope: unknown, action?: string) => Promise<ApiReplyLike | null>
  /**
   * 资产上传（`POST /v1/assets`）：把字节交给当前活动库宿主入库（与 forward 同一库路由）；
   * 返回回执，无当前库/宿主不可达 ⇒ `null`（503）。不注入 ⇒ 该端点 503。
   */
  putAsset?: (bytes: Uint8Array, mime: string, name?: string) => Promise<ApiReplyLike | null>
  /** 当前 token（主进程设备态持有；设置面可看/轮换）——全量权限，含 `/v1/invoke` 与 `/mcp` */
  token: () => string
  /** CLI Agent 单次 run 的临时 MCP token：作用域、该轮撤销动作 id 与受控当轮上下文；只对 `/mcp` 有效，`/v1/invoke` 永不接受 */
  mcpToken?: (token: string) => { scope: McpScope; action?: string; proposal?: boolean; turnContext?: string } | null
  /** 显式允许委派的助手请求 token 才返回工具桥；全局 token 永不接入 */
  mcpDelegation?: (token: string) => McpDelegationToolkit | null
  /** 按请求 token 解析网页工具配置（单次 CLI run token 用 run 时配置；全局 token 用设备当前配置） */
  webTools?: (token: string | undefined) => McpWebToolkit | null
  /** 交互提问：按请求 token 找绑定的 Qua chat 窗口；全局 token/无窗口返回 unavailable（mcp 折成 renderer-unavailable） */
  askMcpQuestion?: (token: string | undefined, request: AiQuestionRequest) => Promise<AiQuestionOutcome> | AiQuestionOutcome
  /** 审计落点（缺省打一行结构化日志到主进程 stdout） */
  audit?: (entry: {
    at: number
    clientId: string | null
    command: string | null
    ok: boolean
    error: string | null
    fp: string | null
    /** dev 排障时带入参预览（缺省无此键） */
    args?: string
  }) => void
  /** dev 排障开关：为真时审计行带截断的入参预览（装配层按打包态/环境变量给） */
  logArgs?: () => boolean
}

/** 错误码 → HTTP 状态：契约错误在客户端这一侧（4xx），宿主问题在服务端（5xx）。 */
const STATUS_BY_CODE: Record<string, number> = {
  forbidden: 403,
  'forbidden-host': 403,
  unauthorized: 401,
  'bad-envelope': 400,
  'bad-json': 400,
  'bad-args': 400,
  'invalid-value': 400,
  ambiguous: 400,
  'alias-conflict': 409,
  'not-found': 404,
  'not-loaded': 409,
  'alias-unchecked': 409,
  'kind-conflict': 409,
  'unknown-automation': 404,
  broken: 409,
  disabled: 409,
  noManual: 409,
  selfTarget: 409,
  noTarget: 409,
  whenFailed: 409,
  aiNeedsReview: 409,
  noSteps: 409,
  needsCaret: 409,
  'format-conflict': 409,
  'cardinality-conflict': 409,
  idempotency_conflict: 409,
  'prepare-failed': 500,
  'invoke-failed': 500,
  'invoke-timeout': 504,
  'renderer-unavailable': 503,
  'payload-too-large': 413,
  'method-not-allowed': 405,
}

const statusOf = (code: string): number => STATUS_BY_CODE[code] ?? 500

const digest = (s: string): Buffer => createHash('sha256').update(s).digest()

/** token 比较走摘要常量时间比较（长度泄漏与逐字 timing 都不给） */
function tokenOk(got: string | undefined, want: string): boolean {
  if (!got) return false
  return timingSafeEqual(digest(got), digest(want))
}

/** 入参预览只为 dev 排障：截断长载荷（markdown 全文没必要进日志） */
function previewArgs(args: unknown): string {
  try {
    const s = JSON.stringify(args) ?? ''
    return s.length > 1000 ? `${s.slice(0, 1000)}…[truncated, ${s.length} chars]` : s
  } catch {
    return '[unserializable]'
  }
}

function fingerprintOf(envelope: unknown): string | null {
  try {
    return createHash('sha256').update(JSON.stringify(envelope)).digest('hex').slice(0, 16)
  } catch {
    return null
  }
}

/**
 * CORS 头（全响应）：浏览器扩展等页面代码要能读回执，带 Authorization 的请求还会先发
 * 预检（OPTIONS）。放行 `*` 只解决「能不能读」，门禁仍是 Host 白名单＋Bearer token——
 * 没有 token 的页面代码读得到 401，但拿不到任何数据。
 */
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'Authorization, Content-Type, X-Qua-Filename',
  'access-control-max-age': '86400',
}

function sendJson(
  res: import('node:http').ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...(extraHeaders ?? {}) })
  res.end(text)
}

const errorReply = (code: string, message: string): ApiReplyLike => ({ ok: false, error: { code, message } })

class BodyTooLarge extends Error {}

async function readBody(req: import('node:http').IncomingMessage, limit = BODY_LIMIT): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new BodyTooLarge('request body too large')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

export interface ApiServer {
  /** 监听成功回实际端口；失败（端口占用等）reject，调用方如实降级 */
  listen: (port: number) => Promise<number>
  close: () => Promise<void>
}

export function createApiServer(deps: ApiServerDeps): ApiServer {
  const audit =
    deps.audit ??
    ((entry) => {
      console.log(`[qua-api] ${JSON.stringify(entry)}`)
    })
  let server: Server | null = null

  const handle = async (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const isInvoke = url.pathname === '/v1/invoke'
    const isMcp = url.pathname === '/mcp'
    const isCommands = url.pathname === '/v1/commands'
    const isAssets = url.pathname === '/v1/assets'
    if (!isInvoke && !isMcp && !isCommands && !isAssets) {
      sendJson(res, 404, errorReply('not-found', 'only POST /v1/invoke, POST /v1/assets, POST /mcp and GET /v1/commands exist'))
      return
    }
    // 预检不带凭据、不触达数据：直接放行（真正的门禁在下面 Host＋token 两关）
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS)
      res.end()
      return
    }
    if (isCommands) {
      if (req.method !== 'GET') {
        sendJson(res, 405, errorReply('method-not-allowed', 'GET /v1/commands only'), { allow: 'GET, OPTIONS' })
        return
      }
    } else if (req.method !== 'POST') {
      sendJson(
        res,
        405,
        errorReply('method-not-allowed', isMcp ? 'POST /mcp only' : isAssets ? 'POST /v1/assets only' : 'POST /v1/invoke only'),
        isMcp || isAssets ? { allow: 'POST, OPTIONS' } : undefined,
      )
      return
    }
    // Host 白名单先于鉴权：DNS rebinding 的页面 host 不是本机名，token 还不能看时先挡手
    const host = (req.headers.host ?? '').split(':')[0]
    if (host !== '127.0.0.1' && host !== 'localhost') {
      sendJson(res, 403, errorReply('forbidden-host', 'host not allowed'))
      return
    }
    const auth = req.headers.authorization
    const bearer = auth?.startsWith('Bearer ') ? auth.slice('Bearer '.length) : undefined
    const globalToken = tokenOk(bearer, deps.token())
    let mcpScope: McpScope = 'write'
    let mcpAction: string | undefined
    let mcpProposal = false
    let mcpTurnContext: string | undefined
    if (globalToken) {
      mcpScope = 'write'
    } else if (isMcp && bearer) {
      const info = deps.mcpToken?.(bearer)
      if (!info || (info.scope !== 'read' && info.scope !== 'write')) {
        audit({ at: Date.now(), clientId: null, command: null, ok: false, error: 'unauthorized', fp: null })
        sendJson(res, 401, errorReply('unauthorized', 'missing or invalid bearer token'))
        return
      }
      mcpScope = info.scope
      mcpAction = typeof info.action === 'string' && info.action !== '' ? info.action : undefined
      mcpProposal = info.proposal === true
      mcpTurnContext = typeof info.turnContext === 'string' && info.turnContext !== '' ? info.turnContext : undefined
    } else {
      audit({ at: Date.now(), clientId: null, command: null, ok: false, error: 'unauthorized', fp: null })
      sendJson(res, 401, errorReply('unauthorized', 'missing or invalid bearer token'))
      return
    }

    if (isCommands) {
      if (!globalToken) {
        audit({ at: Date.now(), clientId: null, command: null, ok: false, error: 'unauthorized', fp: null })
        sendJson(res, 401, errorReply('unauthorized', 'missing or invalid bearer token'))
        return
      }
      sendJson(res, 200, {
        ok: true,
        result: {
          apiVersion: '1',
          commands: apiHttpCommandOps().map((op) => ({
            name: op.command,
            capability: op.capability,
            version: op.version,
            description: op.description,
            inputSchema: op.input,
          })),
        },
      })
      return
    }

    if (isAssets) {
      const fail = (reply: ApiReplyLike, status: number, fp: string | null): void => {
        audit({ at: Date.now(), clientId: 'qua-api', command: 'assets/put', ok: reply.ok, error: reply.ok ? null : reply.error.code, fp })
        sendJson(res, status, reply)
      }
      if (!deps.putAsset) {
        fail(errorReply('renderer-unavailable', 'asset upload is not available in this host'), 503, null)
        return
      }
      let buf: Buffer
      try {
        buf = await readBody(req, ASSET_BODY_LIMIT)
      } catch (e) {
        const tooLarge = e instanceof BodyTooLarge
        const code = tooLarge ? 'payload-too-large' : 'bad-args'
        fail(errorReply(code, tooLarge ? 'asset body too large' : 'failed to read asset body'), tooLarge ? 413 : 400, null)
        return
      }
      if (buf.length === 0) {
        fail(errorReply('bad-args', 'empty asset body'), 400, null)
        return
      }
      const fp = createHash('sha256').update(buf).digest('hex').slice(0, 16)
      const mimeHeader = req.headers['content-type']
      const mime = typeof mimeHeader === 'string' ? (mimeHeader.split(';')[0] ?? '').trim() : ''
      const rawName = req.headers['x-qua-filename']
      let name: string | undefined
      if (typeof rawName === 'string' && rawName.trim() !== '') {
        try {
          name = decodeURIComponent(rawName.trim())
        } catch {
          name = rawName.trim()
        }
      }
      let reply: ApiReplyLike | null
      try {
        reply = await deps.putAsset(new Uint8Array(buf), mime, name)
      } catch (e) {
        reply = errorReply('invoke-failed', e instanceof Error ? e.message : String(e))
      }
      if (reply === null) reply = errorReply('renderer-unavailable', 'Qua is not running (no renderer attached)')
      fail(reply, reply.ok ? 200 : statusOf(reply.error.code), fp)
      return
    }

    let envelope: unknown
    try {
      const buf = await readBody(req)
      envelope = JSON.parse(buf.toString('utf8')) as unknown
    } catch (e) {
      const tooLarge = e instanceof BodyTooLarge
      const code = tooLarge ? 'payload-too-large' : 'bad-json'
      audit({ at: Date.now(), clientId: null, command: null, ok: false, error: code, fp: null })
      sendJson(res, tooLarge ? 413 : 400, errorReply(code, tooLarge ? 'request body too large' : 'body is not valid JSON'))
      return
    }

    if (isMcp) {
      let result: Awaited<ReturnType<typeof processMcpPayload>>
      try {
        // 只有全局设备 token（外部 /mcp 客户端）能拿到网页工具；CLI Agent 的 per-run token 一律隐藏并拒绝
        const web = globalToken ? deps.webTools?.(bearer) ?? null : null
        // 委派工具只给显式允许的助手请求 token；全局设备 token 永不接入
        const delegation = !globalToken && bearer ? deps.mcpDelegation?.(bearer) ?? null : null
        result = await processMcpPayload(envelope, {
          forward: deps.forward,
          scope: mcpScope,
          ...(mcpAction !== undefined ? { undoAction: mcpAction } : {}),
          ...(mcpProposal ? { proposal: true } : {}),
          ...(mcpTurnContext !== undefined ? { turnContext: mcpTurnContext } : {}),
          allowWeb: globalToken,
          ...(delegation ? { delegation } : {}),
          ...(deps.askMcpQuestion
            ? { askUser: (request: AiQuestionRequest) => Promise.resolve(deps.askMcpQuestion!(bearer, request)) }
            : {}),
          ...(web ? { web } : {}),
          onToolCall: (info) => {
            audit({
              at: Date.now(),
              clientId: 'qua-mcp',
              command: info.command ?? info.tool,
              ok: info.ok,
              error: info.error,
              fp: fingerprintOf(info.envelope),
              ...(deps.logArgs?.() ? { args: previewArgs(info.args) } : {}),
            })
          },
        })
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        audit({ at: Date.now(), clientId: 'qua-mcp', command: null, ok: false, error: 'invoke-failed', fp: null })
        sendJson(res, 500, errorReply('invoke-failed', message))
        return
      }
      if (result.status === 202) {
        res.writeHead(202, CORS_HEADERS)
        res.end()
        return
      }
      sendJson(res, result.status, result.body)
      return
    }

    const env = envelope as { command?: unknown; clientId?: unknown; args?: unknown } | null
    const command = typeof env?.command === 'string' ? env.command : null
    const clientId = typeof env?.clientId === 'string' ? env.clientId : null
    const fp = fingerprintOf(envelope)
    const done = (reply: ApiReplyLike, status: number): void => {
      audit({
        at: Date.now(),
        clientId,
        command,
        ok: reply.ok,
        error: reply.ok ? null : reply.error.code,
        fp,
        ...(deps.logArgs?.() ? { args: previewArgs(env?.args) } : {}),
      })
      sendJson(res, status, reply)
    }

    if (command === null || env === null || typeof env !== 'object' || !apiCommandOpForHttp(command)) {
      done(errorReply('forbidden', `command not exposed over http: ${command ?? '(none)'}`), 403)
      return
    }

    let reply: ApiReplyLike | null
    try {
      reply = await deps.forward(envelope)
    } catch (e) {
      done(errorReply('invoke-failed', e instanceof Error ? e.message : String(e)), 500)
      return
    }
    if (reply === null) {
      done(errorReply('renderer-unavailable', 'Qua is not running (no renderer attached)'), 503)
      return
    }
    done(reply, reply.ok ? 200 : statusOf(reply.error.code))
  }

  return {
    listen: (port) =>
      new Promise((resolve, reject) => {
        server = createServer((req, res) => {
          void handle(req, res).catch((e) => {
            console.warn('[qua-api] request failed', e)
            if (!res.headersSent) sendJson(res, 500, errorReply('invoke-failed', 'internal error'))
          })
        })
        server.once('error', reject)
        server.listen(port, '127.0.0.1', () => {
          const addr = server!.address()
          resolve(typeof addr === 'object' && addr !== null ? addr.port : port)
        })
      }),
    close: () =>
      new Promise((resolve) => {
        if (!server) return resolve()
        server.close(() => resolve())
        server = null
      }),
  }
}
