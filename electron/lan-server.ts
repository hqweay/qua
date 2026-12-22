/**
 * 局域网访问网关：一个只做 transport/auth/static 的薄 HTTP 服务。
 *
 * 手机/其它电脑上的浏览器经 HTTP + SSE 连到这里；每个已配对会话对应一条直连库宿主的端口，
 * 请求原样走 `KernelHost` 协议（`call` / `tx` / `undo` / `subscribe`）。这里不解释块语义、
 * 不打开库文件：库仍是每库唯一写者的宿主进程。
 *
 * 传输形状：
 *   POST /api/kernel?library=<id>   一条内核协议请求，回执是 JSON（wire 编码）
 *   GET  /api/events?library=<id>   宿主广播事件（SSE，带 Last-Event-ID 重放）
 *   GET  /api/config?library=<id>   浏览器启动探测（remote kernel 模式）
 *   GET  /l/<id>/asset/<hash>       资产字节（内容寻址、需会话）
 *   POST /l/<id>/asset              资产上传（需会话）
 *   GET  /                          库选择页（已配对）或配对页（未配对）
 */
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { getLocale, t } from '../src/core/infra/msg.ts'
import { isAssetHash } from '../src/core/infra/assets.ts'
import { decodeWire, encodeWire } from '../src/core/kernel/wire.ts'
import { LAN_COOKIE, LAN_DEFAULT_PORT, type LanAccessInfo, type LanLibrarySummary } from '../src/core/kernel/lan.ts'

export interface LanHostConnection {
  post(message: unknown): void
  close(): void
  onClose?(cb: () => void): void
}

export interface LanHostsGateway {
  libraries(): LanLibrarySummary[]
  activeLibraryId(): string | null
  attach(libraryId: string, clientId: string, onMessage: (message: unknown) => void): Promise<LanHostConnection | null>
  locateAsset(libraryId: string, hash: string): Promise<{ path: string; mime: string } | null>
}

export interface LanServerDeps {
  distDir: string
  hosts: LanHostsGateway
  configFile?: string
  port?: number
}

interface Session {
  token: string
  createdAt: number
  lastSeenAt: number
  ip: string
  channels: Map<string, LibraryChannel>
}

interface PendingReply {
  resolve: (reply: unknown) => void
  timer: NodeJS.Timeout
}

interface SseStream {
  res: ServerResponse
  heartbeat: NodeJS.Timeout
  active: boolean
}

interface LibraryChannel {
  libraryId: string
  session: Session
  link: LanHostConnection | null
  attachPromise: Promise<LanHostConnection | null> | null
  pending: Map<string, PendingReply>
  subscribed: boolean
  seq: number
  buffer: { id: number; message: unknown }[]
  streams: Set<SseStream>
  closing: boolean
}

interface LanConfigFile {
  enabled?: boolean
  port?: number
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const PAIR_MAX_ATTEMPTS = 8
const PAIR_WINDOW_MS = 5 * 60 * 1000
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const SSE_BUFFER_LIMIT = 800
const MAX_KERNEL_BODY = 8 * 1024 * 1024
const MAX_ASSET_BODY = 200 * 1024 * 1024
const BLOCKED_OPS: Record<string, true> = { shutdown: true, 'api/invoke': true, 'api/asset-put': true }

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch)
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    if (key !== '') out[key] = decodeURIComponent(value)
  }
  return out
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  const host = req.headers.host
  if (!host) return false
  return origin === `http://${host}` || origin === `https://${host}`
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let failed = false
    req.on('data', (chunk: Buffer) => {
      if (failed) return
      total += chunk.length
      if (total > limit) {
        failed = true
        req.destroy()
        reject(new Error('body too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks))
    })
    req.on('error', (err) => {
      if (!failed) reject(err)
    })
  })
}

function makeCode(): string {
  let code = ''
  for (let i = 0; i < 8; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return code
}

function localUrls(port: number): string[] {
  const out: string[] = []
  for (const items of Object.values(networkInterfaces())) {
    for (const item of items ?? []) {
      if (item.family !== 'IPv4' || item.internal) continue
      out.push(`http://${item.address}:${port}/`)
    }
  }
  return [...new Set(out)]
}

export class LanServer {
  private server: Server | null = null
  private port: number | null = null
  private enabled = false
  private running = false
  private error: string | undefined
  private code = ''
  private readonly sessions = new Map<string, Session>()
  private readonly attempts = new Map<string, { count: number; resetAt: number }>()
  private readonly distDir: string
  private readonly deps: LanServerDeps

  constructor(deps: LanServerDeps) {
    this.deps = deps
    this.distDir = resolve(deps.distDir)
  }

  async init(): Promise<LanAccessInfo> {
    const config = this.loadConfig()
    this.enabled = config.enabled === true
    if (this.enabled) {
      this.code = makeCode()
      try {
        await this.listenText(config.port ?? this.deps.port ?? LAN_DEFAULT_PORT)
      } catch (e) {
        this.error = e instanceof Error ? e.message : String(e)
        this.running = false
        this.port = null
      }
    }
    return this.info()
  }

  info(): LanAccessInfo {
    const libraries = this.deps.hosts.libraries()
    return {
      enabled: this.enabled,
      running: this.running,
      port: this.port,
      urls: this.running && this.port !== null ? localUrls(this.port) : [],
      code: this.enabled ? this.code : '',
      libraries,
      activeLibraryId: this.deps.hosts.activeLibraryId(),
      ...(this.error ? { error: this.error } : {}),
    }
  }

  async setEnabled(on: boolean): Promise<LanAccessInfo> {
    if (!on) {
      this.enabled = false
      this.error = undefined
      this.stopSessions()
      await this.closeServer()
      this.code = ''
      this.saveConfig({ enabled: false, ...(this.deps.port ? { port: this.deps.port } : {}) })
      return this.info()
    }
    if (this.running) return this.info()
    this.enabled = true
    this.error = undefined
    this.code = makeCode()
    this.stopSessions()
    try {
      await this.listenText(this.loadConfig().port ?? this.deps.port ?? LAN_DEFAULT_PORT)
      this.saveConfig({ enabled: true, ...(this.port !== null ? { port: this.port } : {}) })
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
      this.running = false
      this.port = null
    }
    return this.info()
  }

  async stop(): Promise<void> {
    this.stopSessions()
    await this.closeServer()
    this.running = false
    this.port = null
  }

  notifyHostExit(libraryId: string, reason: string): void {
    for (const session of this.sessions.values()) {
      const ch = session.channels.get(libraryId)
      if (!ch) continue
      this.loseChannel(ch, reason)
    }
  }

  private loadConfig(): LanConfigFile {
    const file = this.deps.configFile
    if (!file) return {}
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as LanConfigFile
      return {
        enabled: raw.enabled === true,
        ...(typeof raw.port === 'number' && Number.isInteger(raw.port) ? { port: raw.port } : {}),
      }
    } catch {
      return {}
    }
  }

  private saveConfig(config: LanConfigFile): void {
    const file = this.deps.configFile
    if (!file) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
    } catch {
      // 配置落盘失败只影响下次启动是否自动开启；当前会话仍可用
    }
  }

  private async listenText(port: number): Promise<void> {
    if (this.server) await this.closeServer()
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((err) => {
        console.warn('[lan] request failed', err)
        if (!res.headersSent) {
          this.sendJson(res, 500, { ok: false, error: 'internal' })
        } else {
          try {
            res.end()
          } catch {
            // 已断开
          }
        }
      })
    })
    try {
      await new Promise<void>((resolveListen, rejectListen) => {
        const onError = (err: NodeJS.ErrnoException) => {
          server.removeListener('listening', onListening)
          rejectListen(err)
        }
        const onListening = () => {
          server.removeListener('error', onError)
          resolveListen()
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(port, '0.0.0.0')
      })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE' && port !== 0) {
        await new Promise<void>((resolveListen, rejectListen) => {
          const onError = (e: NodeJS.ErrnoException) => {
            server.removeListener('listening', onListening)
            rejectListen(e)
          }
          const onListening = () => {
            server.removeListener('error', onError)
            resolveListen()
          }
          server.once('error', onError)
          server.once('listening', onListening)
          server.listen(0, '0.0.0.0')
        })
      } else {
        throw err
      }
    }
    this.server = server
    const addr = server.address()
    this.port = typeof addr === 'object' && addr !== null ? addr.port : port
    this.running = true
  }

  private async closeServer(): Promise<void> {
    const server = this.server
    this.server = null
    this.running = false
    if (!server) return
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose())
      server.closeAllConnections?.()
    })
  }

  private stopSessions(): void {
    for (const session of this.sessions.values()) {
      for (const ch of session.channels.values()) {
        for (const stream of ch.streams) {
          stream.active = false
          clearInterval(stream.heartbeat)
          try {
            stream.res.end()
          } catch {
            // 已断开
          }
        }
        ch.streams.clear()
        for (const [id, pending] of ch.pending) {
          clearTimeout(pending.timer)
          pending.resolve({
            type: 'reply',
            id,
            ok: false,
            error: { code: 'host-unavailable', message: 'lan session closed' },
          })
        }
        ch.pending.clear()
        ch.closing = true
        try {
          ch.link?.close()
        } catch {
          // 已关闭
        }
        ch.link = null
        ch.closing = false
      }
    }
    this.sessions.clear()
  }

  private libraryOf(id: string): LanLibrarySummary | null {
    return this.deps.hosts.libraries().find((l) => l.id === id) ?? null
  }

  private pruneSessions(): void {
    const now = Date.now()
    for (const [token, session] of this.sessions) {
      if (now - session.lastSeenAt > SESSION_MAX_AGE_MS) {
        for (const ch of session.channels.values()) {
          try {
            ch.link?.close()
          } catch {
            // ignore
          }
        }
        this.sessions.delete(token)
      }
    }
    for (const [ip, entry] of this.attempts) {
      if (now > entry.resetAt) this.attempts.delete(ip)
    }
  }

  private sessionOf(req: IncomingMessage): Session | null {
    this.pruneSessions()
    const token = parseCookies(req.headers.cookie)[LAN_COOKIE]
    if (!token) return null
    const session = this.sessions.get(token)
    if (!session) return null
    session.lastSeenAt = Date.now()
    return session
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://lan.invalid')
    const method = req.method ?? 'GET'
    const path = url.pathname

    if (method === 'POST' && path === '/api/pair') {
      await this.handlePair(req, res)
      return
    }

    if (method === 'GET' && path === '/lan-pages.css') {
      this.serveStatic(path, res, false)
      return
    }

    const session = this.sessionOf(req)
    if (!session) {
      if (path.startsWith('/api/')) {
        this.sendJson(res, 401, { ok: false, error: t('ui.lan.unauthorized') })
        return
      }
      if (method === 'GET' && (path === '/' || path.startsWith('/l/'))) {
        const next = (req.url ?? '/').startsWith('/') && !(req.url ?? '').startsWith('//') ? req.url ?? '/' : '/'
        this.sendHtml(res, 200, this.pairPage(undefined, next))
        return
      }
      this.sendText(res, 401, t('ui.lan.unauthorized'))
      return
    }

    if (path === '/api/config' && method === 'GET') {
      const id = url.searchParams.get('library') ?? ''
      const lib = this.libraryOf(id)
      if (!lib) {
        this.sendJson(res, 404, { ok: false, error: 'no-library' })
        return
      }
      this.sendJson(res, 200, { ok: true, mode: 'lan', libraryId: lib.id, name: lib.name })
      return
    }
    if (path === '/api/libraries' && method === 'GET') {
      this.sendJson(res, 200, {
        ok: true,
        libraries: this.deps.hosts.libraries(),
        activeLibraryId: this.deps.hosts.activeLibraryId(),
      })
      return
    }
    if (path === '/api/kernel' && method === 'POST') {
      await this.handleKernel(req, res, session, url)
      return
    }
    if (path === '/api/events' && method === 'GET') {
      await this.handleEvents(req, res, session, url)
      return
    }

    const libMatch = /^\/l\/([^/]+)(?:\/(.*))?$/.exec(path)
    if (libMatch) {
      const id = decodeURIComponent(libMatch[1]!)
      const rest = libMatch[2] ?? ''
      if (!this.libraryOf(id)) {
        this.sendText(res, 404, t('ui.lan.noLibrary'))
        return
      }
      if (rest === 'asset') {
        if (method === 'POST') await this.handleAssetUpload(req, res, session, id)
        else this.sendText(res, 405, 'method not allowed')
        return
      }
      const assetMatch = /^asset\/([^/]+)$/.exec(rest)
      if (assetMatch && method === 'GET') {
        await this.handleAssetGet(req, res, session, id, decodeURIComponent(assetMatch[1]!))
        return
      }
      if (method === 'GET' && (rest === '' || libMatch[2] === undefined)) {
        res.writeHead(302, { location: `/?library=${encodeURIComponent(id)}` })
        res.end()
        return
      }
      this.sendText(res, 404, 'not found')
      return
    }

    if (path === '/' && method === 'GET') {
      const requested = url.searchParams.get('library')
      if (requested !== null) {
        if (!this.libraryOf(requested)) {
          this.sendText(res, 404, t('ui.lan.noLibrary'))
          return
        }
        this.serveIndex(res)
        return
      }
      this.sendHtml(res, 200, this.chooserPage())
      return
    }
    if (method === 'GET' || method === 'HEAD') {
      this.serveStatic(path, res, method === 'HEAD')
      return
    }
    this.sendText(res, 405, 'method not allowed')
  }

  private async handlePair(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!sameOrigin(req)) {
      this.sendText(res, 403, 'forbidden')
      return
    }
    const ip = req.socket.remoteAddress ?? 'unknown'
    const now = Date.now()
    const attempt = this.attempts.get(ip)
    if (attempt && now < attempt.resetAt && attempt.count >= PAIR_MAX_ATTEMPTS) {
      this.sendHtml(res, 429, this.pairPage(t('ui.lan.pairRateLimited'), '/'))
      return
    }
    let code = ''
    let next = '/'
    try {
      const body = await readBody(req, 16 * 1024)
      const text = body.toString('utf8')
      if ((req.headers['content-type'] ?? '').includes('application/json')) {
        const parsed = JSON.parse(text) as { code?: unknown; next?: unknown }
        code = typeof parsed.code === 'string' ? parsed.code : ''
        next = typeof parsed.next === 'string' ? parsed.next : '/'
      } else {
        const form = new URLSearchParams(text)
        code = form.get('code') ?? ''
        next = form.get('next') ?? '/'
      }
    } catch {
      code = ''
    }
    if (!next.startsWith('/') || next.startsWith('//')) next = '/'
    const given = code.trim().toUpperCase()
    const expected = this.code
    const ok =
      expected !== '' &&
      given.length === expected.length &&
      timingSafeEqual(Buffer.from(given), Buffer.from(expected))
    if (!ok) {
      const current = this.attempts.get(ip)
      if (current && now < current.resetAt) current.count += 1
      else this.attempts.set(ip, { count: 1, resetAt: now + PAIR_WINDOW_MS })
      this.sendHtml(res, 401, this.pairPage(t('ui.lan.pairInvalid'), next))
      return
    }
    this.attempts.delete(ip)
    if (this.sessions.size >= 64) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.lastSeenAt - b.lastSeenAt)[0]
      if (oldest) this.sessions.delete(oldest.token)
    }
    const token = randomBytes(32).toString('hex')
    this.sessions.set(token, {
      token,
      createdAt: now,
      lastSeenAt: now,
      ip,
      channels: new Map(),
    })
    res.writeHead(303, {
      location: next,
      'set-cookie': `${LAN_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_MAX_AGE_MS / 1000)}`,
      'cache-control': 'no-store',
    })
    res.end()
  }

  private async handleKernel(
    req: IncomingMessage,
    res: ServerResponse,
    session: Session,
    url: URL,
  ): Promise<void> {
    if (!sameOrigin(req)) {
      this.sendText(res, 403, 'forbidden')
      return
    }
    const libraryId = url.searchParams.get('library') ?? ''
    if (!this.libraryOf(libraryId)) {
      this.sendJson(res, 404, { type: 'reply', id: '', ok: false, error: { code: 'no-library', message: 'library not found' } })
      return
    }
    let raw: unknown
    try {
      const body = await readBody(req, MAX_KERNEL_BODY)
      raw = decodeWire(JSON.parse(body.toString('utf8')))
    } catch {
      this.sendJson(res, 400, { type: 'reply', id: '', ok: false, error: { code: 'bad-request', message: 'malformed request' } })
      return
    }
    if (!raw || typeof raw !== 'object') {
      this.sendJson(res, 400, { type: 'reply', id: '', ok: false, error: { code: 'bad-request', message: 'malformed request' } })
      return
    }
    const msg = raw as Record<string, unknown>
    const id = typeof msg.id === 'string' ? msg.id : ''
    const op = typeof msg.op === 'string' ? msg.op : ''
    if (id === '' || op === '') {
      this.sendJson(res, 400, { type: 'reply', id, ok: false, error: { code: 'bad-request', message: 'malformed request' } })
      return
    }
    if (BLOCKED_OPS[op] === true) {
      this.sendJson(res, 200, { type: 'reply', id, ok: false, error: { code: 'bad-request', message: 'operation not allowed over lan' } })
      return
    }
    const ch = await this.channel(session, libraryId)
    if (!ch || !ch.link) {
      this.sendJson(res, 503, { type: 'reply', id, ok: false, error: { code: 'host-unavailable', message: 'library host unavailable' } })
      return
    }
    if (op === 'subscribe') ch.subscribed = true
    else if (op === 'unsubscribe') ch.subscribed = false
    const reply = await this.requestChannel(ch, msg, op === 'flush' ? 10_000 : 60_000)
    this.sendJson(res, 200, encodeWire(reply))
  }

  private async channel(session: Session, libraryId: string): Promise<LibraryChannel | null> {
    let ch = session.channels.get(libraryId)
    if (!ch) {
      ch = {
        libraryId,
        session,
        link: null,
        attachPromise: null,
        pending: new Map(),
        subscribed: false,
        seq: 0,
        buffer: [],
        streams: new Set(),
        closing: false,
      }
      session.channels.set(libraryId, ch)
    }
    if (ch.link) return ch
    if (!ch.attachPromise) {
      ch.attachPromise = (async () => {
        const clientId = `lan-${session.token.slice(0, 10)}-${randomBytes(3).toString('hex')}`
        const link = await this.deps.hosts.attach(libraryId, clientId, (message) => this.onHostMessage(ch!, message))
        if (!link) return null
        ch!.link = link
        ch!.closing = false
        link.onClose?.(() => {
          if (ch!.closing || ch!.link !== link) return
          this.loseChannel(ch!, 'host connection closed')
        })
        if (ch!.subscribed) {
          try {
            link.post({ id: `srv-sub-${randomBytes(4).toString('hex')}`, op: 'subscribe' })
          } catch {
            // 下一次请求会重新处理
          }
        }
        return link
      })()
    }
    try {
      await ch.attachPromise
    } finally {
      ch.attachPromise = null
    }
    return ch.link ? ch : null
  }

  private requestChannel(ch: LibraryChannel, message: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const id = typeof message.id === 'string' && message.id !== '' ? message.id : randomBytes(8).toString('hex')
    const link = ch.link
    if (!link) {
      return Promise.resolve({
        type: 'reply',
        id,
        ok: false,
        error: { code: 'host-unavailable', message: 'library host unavailable' },
      })
    }
    return new Promise((resolveReply) => {
      const timer = setTimeout(() => {
        ch.pending.delete(id)
        resolveReply({ type: 'reply', id, ok: false, error: { code: 'timeout', message: 'kernel request timed out' } })
      }, timeoutMs)
      timer.unref?.()
      ch.pending.set(id, { resolve: resolveReply, timer })
      try {
        link.post({ ...message, id })
      } catch (e) {
        clearTimeout(timer)
        ch.pending.delete(id)
        resolveReply({
          type: 'reply',
          id,
          ok: false,
          error: { code: 'host-unavailable', message: e instanceof Error ? e.message : String(e) },
        })
      }
    })
  }

  private onHostMessage(ch: LibraryChannel, message: unknown): void {
    if (!message || typeof message !== 'object') return
    const msg = message as { type?: unknown; id?: unknown }
    if (msg.type === 'reply' && typeof msg.id === 'string') {
      const pending = ch.pending.get(msg.id)
      if (!pending) return
      ch.pending.delete(msg.id)
      clearTimeout(pending.timer)
      pending.resolve(message)
      return
    }
    if (msg.type === 'event') {
      ch.seq += 1
      const entry = { id: ch.seq, message }
      ch.buffer.push(entry)
      if (ch.buffer.length > SSE_BUFFER_LIMIT) ch.buffer.shift()
      for (const stream of ch.streams) this.writeSse(stream, entry.id, message)
    }
  }

  private loseChannel(ch: LibraryChannel, reason: string): void {
    if (ch.closing) return
    ch.closing = true
    for (const [id, pending] of ch.pending) {
      clearTimeout(pending.timer)
      pending.resolve({
        type: 'reply',
        id,
        ok: false,
        error: { code: 'host-unavailable', message: reason },
      })
    }
    ch.pending.clear()
    const link = ch.link
    ch.link = null
    ch.attachPromise = null
    if (link) {
      try {
        link.close()
      } catch {
        // ignore
      }
    }
    this.pushResync(ch)
    ch.closing = false
  }

  private pushResync(ch: LibraryChannel): void {
    ch.seq += 1
    const message = {
      type: 'event',
      event: 'invalidate',
      clientId: 'host',
      body: { topics: ['resync'] },
    }
    ch.buffer.push({ id: ch.seq, message })
    if (ch.buffer.length > SSE_BUFFER_LIMIT) ch.buffer.shift()
    for (const stream of ch.streams) this.writeSse(stream, ch.seq, message)
  }

  private async handleEvents(
    req: IncomingMessage,
    res: ServerResponse,
    session: Session,
    url: URL,
  ): Promise<void> {
    const libraryId = url.searchParams.get('library') ?? ''
    if (!this.libraryOf(libraryId)) {
      this.sendJson(res, 404, { ok: false, error: t('ui.lan.noLibrary') })
      return
    }
    const ch = await this.channel(session, libraryId)
    if (!ch || !ch.link) {
      this.sendJson(res, 503, { ok: false, error: t('ui.lan.unauthorized') })
      return
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write('retry: 2000\n\n')
    const stream: SseStream = {
      res,
      heartbeat: setInterval(() => {
        if (!stream.active) return
        try {
          res.write(': ping\n\n')
        } catch {
          // 连接可能在写的同时断开，close 监听会收尾
        }
      }, 15_000),
      active: true,
    }
    stream.heartbeat.unref?.()
    const lastHeader = req.headers['last-event-id']
    const lastRaw = Array.isArray(lastHeader) ? lastHeader[0] : lastHeader
    const lastId = typeof lastRaw === 'string' && /^\d+$/.test(lastRaw) ? Number(lastRaw) : null
    ch.streams.add(stream)
    if (lastId !== null) {
      const oldest = ch.buffer[0]?.id ?? ch.seq + 1
      if (lastId < oldest - 1) {
        this.writeSse(stream, ch.seq + 1, {
          type: 'event',
          event: 'invalidate',
          clientId: 'host',
          body: { topics: ['resync'] },
        })
        ch.seq += 1
        ch.buffer.push({
          id: ch.seq,
          message: { type: 'event', event: 'invalidate', clientId: 'host', body: { topics: ['resync'] } },
        })
        if (ch.buffer.length > SSE_BUFFER_LIMIT) ch.buffer.shift()
      } else {
        for (const entry of ch.buffer) {
          if (entry.id > lastId) this.writeSse(stream, entry.id, entry.message)
        }
      }
    }
    const cleanup = (): void => {
      if (!stream.active) return
      stream.active = false
      clearInterval(stream.heartbeat)
      ch.streams.delete(stream)
    }
    req.on('close', cleanup)
    res.on('close', cleanup)
  }

  private writeSse(stream: SseStream, id: number, message: unknown): void {
    if (!stream.active) return
    try {
      stream.res.write(`id: ${id}\ndata: ${JSON.stringify(encodeWire(message))}\n\n`)
    } catch {
      stream.active = false
      clearInterval(stream.heartbeat)
    }
  }

  private async handleAssetGet(
    _req: IncomingMessage,
    res: ServerResponse,
    session: Session,
    libraryId: string,
    hash: string,
  ): Promise<void> {
    if (!isAssetHash(hash)) {
      this.sendText(res, 400, 'bad hash')
      return
    }
    await this.channel(session, libraryId)
    const located = await this.deps.hosts.locateAsset(libraryId, hash)
    if (!located || !existsSync(located.path)) {
      this.sendText(res, 404, 'not found')
      return
    }
    let size = 0
    try {
      size = statSync(located.path).size
    } catch {
      this.sendText(res, 404, 'not found')
      return
    }
    res.writeHead(200, {
      'content-type': located.mime || 'application/octet-stream',
      'content-length': String(size),
      'cache-control': 'private, max-age=31536000, immutable',
    })
    const stream = createReadStream(located.path)
    stream.on('error', () => {
      try {
        res.end()
      } catch {
        // ignore
      }
    })
    stream.pipe(res)
  }

  private async handleAssetUpload(
    req: IncomingMessage,
    res: ServerResponse,
    session: Session,
    libraryId: string,
  ): Promise<void> {
    if (!sameOrigin(req)) {
      this.sendText(res, 403, 'forbidden')
      return
    }
    let body: Buffer
    try {
      body = await readBody(req, MAX_ASSET_BODY)
    } catch (e) {
      this.sendJson(res, 413, { status: 'error', error: e instanceof Error ? e.message : String(e) })
      return
    }
    const mime = typeof req.headers['x-qua-mime'] === 'string' && req.headers['x-qua-mime'] !== ''
      ? req.headers['x-qua-mime']
      : 'application/octet-stream'
    const wRaw = Number(req.headers['x-qua-w'])
    const hRaw = Number(req.headers['x-qua-h'])
    const dims = {
      ...(Number.isFinite(wRaw) && wRaw > 0 ? { w: Math.round(wRaw) } : {}),
      ...(Number.isFinite(hRaw) && hRaw > 0 ? { h: Math.round(hRaw) } : {}),
    }
    const ch = await this.channel(session, libraryId)
    if (!ch || !ch.link) {
      this.sendJson(res, 503, { status: 'error', error: 'host unavailable' })
      return
    }
    const bytes = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer
    const reply = (await this.requestChannel(
      ch,
      { id: randomBytes(8).toString('hex'), op: 'call', method: 'assetPut', args: [bytes, mime, dims] },
      120_000,
    )) as { ok?: boolean; result?: unknown; error?: { message?: string } }
    if (reply.ok === true) {
      this.sendJson(res, 200, reply.result ?? { status: 'error', error: 'empty reply' })
    } else {
      this.sendJson(res, 500, { status: 'error', error: reply.error?.message ?? 'asset put failed' })
    }
  }

  private serveIndex(res: ServerResponse): void {
    const file = join(this.distDir, 'index.html')
    try {
      const html = readFileSync(file)
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(html)
    } catch {
      this.sendJson(res, 503, { ok: false, error: 'web client is not built' })
    }
  }

  private serveStatic(path: string, res: ServerResponse, headOnly: boolean): void {
    let decoded: string
    try {
      decoded = decodeURIComponent(path)
    } catch {
      this.sendText(res, 400, 'bad path')
      return
    }
    const rel = decoded.replace(/^\/+/, '')
    const file = resolve(this.distDir, rel)
    if (file !== this.distDir && !file.startsWith(this.distDir + sep)) {
      this.sendText(res, 403, 'forbidden')
      return
    }
    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(file)
    } catch {
      this.sendText(res, 404, 'not found')
      return
    }
    if (!stat.isFile()) {
      this.sendText(res, 404, 'not found')
      return
    }
    const ext = extname(file).toLowerCase()
    const immutable = decoded.startsWith('/assets/') || decoded.startsWith('/ocr-ort/') || decoded.startsWith('/pdfjs/')
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'content-length': String(stat.size),
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-store',
    })
    if (headOnly) {
      res.end()
      return
    }
    const stream = createReadStream(file)
    stream.on('error', () => {
      try {
        res.end()
      } catch {
        // ignore
      }
    })
    stream.pipe(res)
  }

  private pairPage(error?: string, next = '/'): string {
    return `<!doctype html>
<html lang="${escapeHtml(documentLang())}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(t('ui.lan.pairTitle'))}</title>
<link rel="stylesheet" href="/lan-pages.css">
</head>
<body class="lan-page">
<main class="lan-card">
  <h1 class="lan-title">${escapeHtml(t('ui.lan.pairTitle'))}</h1>
  <p class="lan-hint">${escapeHtml(t('ui.lan.pairHint'))}</p>
  ${error ? `<div class="lan-error">${escapeHtml(error)}</div>` : ''}
  <form method="post" action="/api/pair">
    <input type="hidden" name="next" value="${escapeHtml(next)}">
    <label class="lan-label" for="pair-code">${escapeHtml(t('ui.lan.pairCodeLabel'))}</label>
    <input class="lan-code" id="pair-code" name="code" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" autofocus required maxlength="16">
    <button class="lan-submit" type="submit">${escapeHtml(t('ui.lan.pairSubmit'))}</button>
  </form>
</main>
</body>
</html>`
  }

  private chooserPage(): string {
    const libraries = this.deps.hosts.libraries()
    const active = this.deps.hosts.activeLibraryId()
    const rows = libraries
      .map((lib) => {
        const current = lib.id === active
        return `<a class="lan-row${current ? ' lan-row--current' : ''}" href="/?library=${encodeURIComponent(lib.id)}">
          <span class="lan-name">${escapeHtml(lib.name || lib.id)}</span>
          ${current ? `<span class="lan-badge">${escapeHtml(t('ui.lan.active'))}</span>` : ''}
        </a>`
      })
      .join('\n')
    return `<!doctype html>
<html lang="${escapeHtml(documentLang())}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(t('ui.lan.chooseTitle'))}</title>
<link rel="stylesheet" href="/lan-pages.css">
</head>
<body class="lan-page">
<main class="lan-card">
  <h1 class="lan-title">${escapeHtml(t('ui.lan.chooseTitle'))}</h1>
  <p class="lan-hint">${escapeHtml(t('ui.lan.chooseHint'))}</p>
  <div class="lan-list">
    ${rows || `<div class="lan-empty">${escapeHtml(t('ui.lan.noLibrary'))}</div>`}
  </div>
</main>
</body>
</html>`
  }

  private sendJson(res: ServerResponse, status: number, value: unknown): void {
    if (res.writableEnded) return
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(JSON.stringify(value))
  }

  private sendHtml(res: ServerResponse, status: number, html: string): void {
    if (res.writableEnded) return
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(html)
  }

  private sendText(res: ServerResponse, status: number, text: string): void {
    if (res.writableEnded) return
    res.writeHead(status, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(text)
  }
}

function documentLang(): string {
  return getLocale() === 'en' ? 'en' : 'zh'
}
