/**
 * 库宿主的本地 socket 传输（Node 纯实现，不碰 Electron）。
 *
 * 为什么是本机 socket：同一用户下可能同时有 App 窗口、无头 CLI／MCP bridge；库宿主
 * 必须是同一个进程、同一个写者。socket 的 bind 天然互斥，连接上来的客户端共用
 * `KernelHost` 的队列与权威模型。所有客户端（App 窗口/机器接口/CLI/LAN）都走这里；窗口经主进程 bridge 接 socket。
 *
 * 帧 = 一行 JSON（`wire.ts` 保形）；客户端 id 由服务端按连接分配，事件只回订阅者。
 */
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { KernelReply } from '../core/kernel/protocol.ts'
import { decodeWire, encodeWire } from '../core/kernel/wire.ts'
import type { KernelHost } from './host.ts'

function userDataFingerprint(userDataDir: string): string {
  return createHash('sha256').update(resolve(userDataDir)).digest('hex').slice(0, 16)
}

function safeLibraryPart(libraryId: string): string {
  return libraryId.replace(/[^A-Za-z0-9._-]/g, '_')
}

function removeSocketFile(socketPath: string): void {
  if (process.platform === 'win32') return
  try {
    unlinkSync(socketPath)
  } catch {
    // 已清理
  }
  try {
    rmdirSync(dirname(socketPath))
  } catch {
    // 目录里还有别的库 socket（共享 userData 指纹）或仍被占用
  }
}

/**
 * per-user/per-library 的 socket 路径。放 `/tmp` 而不是 userData 下：
 * Unix socket 路径有 ~104 字节上限，用户数据目录被 `--user-data-dir=` 放深就绑定失败；
 * 目录名带 userData 指纹与 uid，两个不同数据目录不会串。
 */
export function kernelSocketPath(userDataDir: string, libraryId: string): string {
  const hash = userDataFingerprint(userDataDir)
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\qua-kernel-${hash}-${safeLibraryPart(libraryId)}`
  }
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'u'
  return join('/tmp', `qua-kernel-${uid}-${hash}`, `${safeLibraryPart(libraryId)}.sock`)
}

function encodeLine(message: unknown): string {
  return `${JSON.stringify(encodeWire(message))}\n`
}

function parseLine(line: string): unknown {
  return decodeWire(JSON.parse(line))
}

/**
 * 按换行切帧，只扫**新到的**那一段：一张大图是一行几十 MB 的 JSON，分几百段到达，
 * 每段都从头找换行就是平方级（27MB 图实测 4.9 秒，超过请求超时就是「贴不上」）。
 */
export class LineSplitter {
  private readonly decoder = new StringDecoder('utf8')
  private parts: string[] = []

  push(chunk: Buffer): string[] {
    const pieces = this.decoder.write(chunk).split('\n')
    const tail = pieces.pop() ?? ''
    if (pieces.length === 0) {
      if (tail !== '') this.parts.push(tail)
      return []
    }
    pieces[0] = this.parts.join('') + pieces[0]
    this.parts = tail === '' ? [] : [tail]
    return pieces
  }

  /** 对端收尾：没有换行的最后一段 */
  end(): string {
    const rest = this.parts.join('') + this.decoder.end()
    this.parts = []
    return rest
  }
}

function writeLine(socket: Socket, message: unknown): void {
  if (socket.destroyed) return
  try {
    socket.write(encodeLine(message))
  } catch {
    // 对端断开：cleanup 由 close/error 事件收
  }
}

export interface SocketKernelLink {
  readonly socketPath: string
  readonly closed: boolean
  request(message: Record<string, unknown>, timeoutMs?: number): Promise<KernelReply>
  post(message: unknown): void
  onMessage(cb: (message: unknown) => void): () => void
  onClose(cb: () => void): void
  close(): void
}

interface PendingClient {
  resolve: (reply: KernelReply) => void
  timer: NodeJS.Timeout
}

function wrapSocket(socket: Socket, socketPath: string): SocketKernelLink {
  const lines = new LineSplitter()
  const pending = new Map<string, PendingClient>()
  const messageCbs = new Set<(message: unknown) => void>()
  const closeCbs = new Set<() => void>()
  let closed = false

  const failPending = (message: string): void => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer)
      pending.delete(id)
      p.resolve({ type: 'reply', id, ok: false, error: { code: 'host-unavailable', message } })
    }
  }

  const markClosed = (): void => {
    if (closed) return
    closed = true
    failPending('kernel socket closed')
    for (const cb of closeCbs) {
      try {
        cb()
      } catch {
        // 观察者异常不影响其它关闭回调
      }
    }
    closeCbs.clear()
  }

  const consume = (line: string): void => {
    if (line.trim() === '') return
    let message: unknown
    try {
      message = parseLine(line)
    } catch {
      return
    }
    if (message && typeof message === 'object' && 'type' in message) {
      const m = message as { type?: unknown; id?: unknown }
      if (m.type === 'reply' && typeof m.id === 'string') {
        const p = pending.get(m.id)
        if (p) {
          pending.delete(m.id)
          clearTimeout(p.timer)
          p.resolve(message as KernelReply)
        }
      }
    }
    for (const cb of messageCbs) {
      try {
        cb(message)
      } catch {
        // 单个观察者异常不影响连接
      }
    }
  }

  socket.on('data', (chunk: Buffer) => {
    for (const line of lines.push(chunk)) consume(line)
  })
  socket.on('end', () => {
    const rest = lines.end()
    if (rest !== '') consume(rest)
    socket.end()
  })
  socket.on('error', () => {
    // close 事件统一收尾
  })
  socket.on('close', () => {
    markClosed()
  })

  const link: SocketKernelLink = {
    socketPath,
    get closed() {
      return closed || socket.destroyed
    },
    request(message, timeoutMs = 30_000) {
      const id = typeof message.id === 'string' && message.id !== '' ? message.id : randomUUID()
      if (closed || socket.destroyed) {
        return Promise.resolve({ type: 'reply', id, ok: false, error: { code: 'host-unavailable', message: 'kernel socket closed' } })
      }
      return new Promise<KernelReply>((resolveReply) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          resolveReply({ type: 'reply', id, ok: false, error: { code: 'timeout', message: 'kernel request timed out' } })
        }, timeoutMs)
        timer.unref?.()
        pending.set(id, { resolve: resolveReply, timer })
        try {
          writeLine(socket, { ...message, id })
        } catch (e) {
          clearTimeout(timer)
          pending.delete(id)
          resolveReply({
            type: 'reply',
            id,
            ok: false,
            error: { code: 'host-unavailable', message: e instanceof Error ? e.message : String(e) },
          })
        }
      })
    },
    post(message) {
      if (closed || socket.destroyed) throw new Error('kernel socket closed')
      writeLine(socket, message)
    },
    onMessage(cb) {
      messageCbs.add(cb)
      return () => {
        messageCbs.delete(cb)
      }
    },
    onClose(cb) {
      if (closed) {
        cb()
        return
      }
      closeCbs.add(cb)
    },
    close() {
      if (closed) return
      try {
        socket.end()
      } catch {
        // 已关闭
      }
      socket.destroy()
      markClosed()
    },
  }
  return link
}

export function connectKernelSocket(socketPath: string, timeoutMs = 3000): Promise<SocketKernelLink> {
  return new Promise<SocketKernelLink>((resolveLink, reject) => {
    const socket = connect({ path: socketPath })
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(new Error(`kernel socket connect timeout: ${socketPath}`))
    }, timeoutMs)
    timer.unref?.()
    socket.once('connect', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.setNoDelay(true)
      resolveLink(wrapSocket(socket, socketPath))
    })
    socket.once('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      reject(err)
    })
  })
}

export interface KernelSocketServerOptions {
  /** 无客户端宽限后回调（无头宿主用来自退）；App 宿主不传 */
  idleExitMs?: number
  onIdle?: () => void
}

export interface KernelSocketServer {
  socketPath: string
  close(): Promise<void>
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    const t = setTimeout(resolveDelay, ms)
    t.unref?.()
  })
}

async function clearStaleSocket(socketPath: string): Promise<void> {
  if (process.platform === 'win32') return
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 })
  try {
    chmodSync(dirname(socketPath), 0o700)
  } catch {
    // 非本用户目录时忽略
  }
  try {
    const probe = await connectKernelSocket(socketPath, 150)
    probe.close()
    throw new Error(`kernel socket already in use: ${socketPath}`)
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('kernel socket already in use')) throw e
    // 能连上说明有活宿主；其它情况（ENOENT/ECONNREFUSED/超时）是陈旧文件
    try {
      unlinkSync(socketPath)
    } catch {
      // 不存在或权限不允许：让 listen 报真实错误
    }
  }
}

export async function listenKernelSocket(
  host: KernelHost,
  socketPath: string,
  options: KernelSocketServerOptions = {},
): Promise<KernelSocketServer> {
  await clearStaleSocket(socketPath)
  const sockets = new Set<Socket>()
  let seq = 0
  let idleTimer: NodeJS.Timeout | null = null
  let closed = false

  const clearIdle = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }
  const scheduleIdle = (): void => {
    if (closed || options.idleExitMs === undefined || options.onIdle === undefined) return
    clearIdle()
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (!closed && sockets.size === 0) options.onIdle?.()
    }, options.idleExitMs)
    idleTimer.unref?.()
  }

  const server: Server = createServer((socket) => {
    if (closed) {
      socket.destroy()
      return
    }
    clearIdle()
    sockets.add(socket)
    const clientId = `sock-${++seq}`
    socket.setNoDelay(true)
    const lines = new LineSplitter()
    host.attachClient({
      id: clientId,
      post: (message) => writeLine(socket, message),
      close: () => socket.destroy(),
    })
    const cleanup = (): void => {
      if (!sockets.delete(socket)) return
      host.detachClient(clientId)
      if (sockets.size === 0) scheduleIdle()
    }
    socket.on('data', (chunk: Buffer) => {
      for (const line of lines.push(chunk)) {
        if (line.trim() === '') continue
        let request: unknown
        try {
          request = parseLine(line)
        } catch {
          continue
        }
        void host
          .handleRequest(clientId, request)
          .then((reply) => {
            if (reply) writeLine(socket, reply)
          })
          .catch(() => {
            // handleRequest 自身不会抛；兜底不杀连接
          })
      }
    })
    socket.on('end', () => {
      socket.end()
    })
    socket.on('error', () => {
      // close 统一清理
    })
    socket.on('close', cleanup)
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (err: Error): void => {
      server.removeListener('listening', onListening)
      rejectListen(err)
    }
    const onListening = (): void => {
      server.removeListener('error', onError)
      resolveListen()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(socketPath)
  })
  if (process.platform !== 'win32') {
    try {
      chmodSync(socketPath, 0o600)
    } catch {
      // 某些文件系统不支持 chmod；目录 0700 仍是本用户隔离
    }
  }
  scheduleIdle()

  const cleanupOnExit = (): void => {
    removeSocketFile(socketPath)
  }
  process.once('exit', cleanupOnExit)

  return {
    socketPath,
    async close() {
      if (closed) return
      closed = true
      clearIdle()
      process.removeListener('exit', cleanupOnExit)
      for (const s of sockets) {
        try {
          s.destroy()
        } catch {
          // 已关
        }
      }
      sockets.clear()
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
        // server.close 在 listen 失败或已关闭时不会回调；兜底
        void delay(5).then(() => resolveClose())
      })
      removeSocketFile(socketPath)
    },
  }
}
