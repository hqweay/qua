/**
 * 主进程的唯一职责之一：按库管宿主进程与端口。
 *
 * 内核进程（每库一个 `utilityProcess`）是库的唯一写者；主进程不解释库业务，
 * 只 fork / 转发端口 / 管生命周期。面端口直接连宿主，消息不经主进程中转。
 */
import { MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { KernelReply } from '../src/core/kernel/protocol.ts'

export interface KernelInit {
  id: string
  dir: string
  name?: string
  deviceId?: string
  restore?: readonly string[]
  restorePending?: string
}

export interface KernelReadyInfo {
  protocol: number
  libraryId: string
  dir: string
  name: string
}

export type KernelStartFailure = { ok: false; error: string }
export type KernelStartResult = { ok: true; hello: KernelReadyInfo; restoreErrors: string[] } | KernelStartFailure

interface Pending {
  resolve: (reply: KernelReply) => void
  timer: NodeJS.Timeout
}

interface HostEntry {
  libraryId: string
  child: UtilityProcess
  hello: KernelReadyInfo
  ops: MainClient
  exited: Promise<void>
  resolveExit: () => void
}

interface MainClient {
  port: Electron.MessagePortMain
  pending: Map<string, Pending>
  post(message: unknown): void
  request(message: Record<string, unknown>, timeoutMs?: number): Promise<KernelReply>
}

export interface KernelClientPort {
  hello: KernelReadyInfo
  post(message: unknown): void
  close(): void
  onClose(cb: () => void): void
}

export interface KernelRegistryDeps {
  /** `dist-electron/kernel.cjs` 的绝对路径（测试可换） */
  kernelPath?: string
  /** 当前活动库（机器接口默认落点；无窗时仍保持） */
  activeLibrary?: () => string | null
  /** 打开/聚焦库后更新活动落点 */
  setActiveLibrary?: (libraryId: string | null) => void
  /** 把库 id 解析成宿主 init；未知 ⇒ null（不偷建第二份库） */
  resolveInit?: (libraryId: string) => KernelInit | null
  /** 宿主退出时通知外壳（主窗收到断开事件） */
  onHostExit?: (libraryId: string, reason: string) => void
}

export class KernelRegistry {
  private readonly hosts = new Map<string, HostEntry>()
  private readonly starting = new Map<string, Promise<KernelStartResult>>()
  private readonly kernelPath: string

  constructor(private readonly deps: KernelRegistryDeps = {}) {
    this.kernelPath = deps.kernelPath ?? join(__dirname, 'kernel.cjs')
  }

  has(libraryId: string): boolean {
    return this.hosts.has(libraryId)
  }

  helloOf(libraryId: string): KernelReadyInfo | null {
    return this.hosts.get(libraryId)?.hello ?? null
  }

  /** 启动（或复用）一库宿主。并发调用共用同一次启动。 */
  async start(init: KernelInit): Promise<KernelStartResult> {
    const existing = this.hosts.get(init.id)
    if (existing) return { ok: true, hello: existing.hello, restoreErrors: [] }
    const inflight = this.starting.get(init.id)
    if (inflight) return inflight
    const job = this.spawn(init).finally(() => this.starting.delete(init.id))
    this.starting.set(init.id, job)
    return job
  }

  private async spawn(init: KernelInit): Promise<KernelStartResult> {
    let child: UtilityProcess
    try {
      child = utilityProcess.fork(this.kernelPath, [], { serviceName: `qua-kernel-${init.id}` })
    } catch (e) {
      return { ok: false, error: `fork failed: ${e instanceof Error ? e.message : String(e)}` }
    }
    const ready = await new Promise<
      | { ok: true; hello: KernelReadyInfo; restoreErrors: string[] }
      | { ok: false; error: string }
    >((resolve) => {
      let settled = false
      const done = (value: { ok: true; hello: KernelReadyInfo; restoreErrors: string[] } | { ok: false; error: string }): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.removeListener('message', onMessage)
        resolve(value)
      }
      const onMessage = (raw: unknown): void => {
        if (!raw || typeof raw !== 'object') return
        const m = raw as { type?: unknown; message?: unknown; hello?: unknown; restoreErrors?: unknown }
        if (m.type === 'kernel/ready') {
          const hello = m.hello as KernelReadyInfo
          const restoreErrors = Array.isArray(m.restoreErrors) ? m.restoreErrors.map(String) : []
          done({ ok: true, hello, restoreErrors })
        } else if (m.type === 'kernel/error') {
          done({ ok: false, error: typeof m.message === 'string' ? m.message : 'kernel start failed' })
        }
      }
      const timer = setTimeout(() => done({ ok: false, error: 'kernel start timeout' }), 20_000)
      timer.unref?.()
      child.on('message', onMessage)
      child.once('exit', (code) => done({ ok: false, error: `kernel exited early (${String(code)})` }))
      try {
        child.postMessage({ type: 'kernel/init', init })
      } catch (e) {
        done({ ok: false, error: e instanceof Error ? e.message : String(e) })
      }
    })
    if (!ready.ok) {
      try {
        child.kill()
      } catch {
        // 已退出的子进程
      }
      return ready
    }
    const { port, client } = this.createMainClient()
    child.postMessage({ type: 'kernel/attach', clientId: 'main' }, [port])
    let resolveExit!: () => void
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    const entry: HostEntry = {
      libraryId: init.id,
      child,
      hello: ready.hello,
      ops: client,
      exited,
      resolveExit,
    }
    this.hosts.set(init.id, entry)
    child.on('exit', (code) => {
      if (this.hosts.get(init.id) === entry) this.hosts.delete(init.id)
      for (const p of client.pending.values()) {
        clearTimeout(p.timer)
        p.resolve({ type: 'reply', id: '', ok: false, error: { code: 'host-unavailable', message: `kernel exited (${String(code)})` } })
      }
      client.pending.clear()
      entry.resolveExit()
      this.deps.onHostExit?.(init.id, `exit:${String(code)}`)
    })
    return { ok: true, hello: ready.hello, restoreErrors: ready.restoreErrors }
  }

  private createMainClient(): { port: Electron.MessagePortMain; client: MainClient } {
    const { port1, port2 } = new MessageChannelMain()
    const pending = new Map<string, Pending>()
    const client: MainClient = {
      port: port2,
      pending,
      post: (message) => {
        try {
          port2.postMessage(message)
        } catch {
          // 端口已关
        }
      },
      request: (message, timeoutMs = 30_000) => {
        const id = typeof message.id === 'string' ? message.id : randomUUID()
        return new Promise<KernelReply>((resolve) => {
          const timer = setTimeout(() => {
            pending.delete(id)
            resolve({ type: 'reply', id, ok: false, error: { code: 'timeout', message: 'kernel request timed out' } })
          }, timeoutMs)
          timer.unref?.()
          pending.set(id, { resolve, timer })
          try {
            port2.postMessage({ ...message, id })
          } catch (e) {
            clearTimeout(timer)
            pending.delete(id)
            resolve({ type: 'reply', id, ok: false, error: { code: 'host-unavailable', message: e instanceof Error ? e.message : String(e) } })
          }
        })
      },
    }
    port2.on('message', (event) => {
      const raw = event.data
      if (!raw || typeof raw !== 'object') return
      const m = raw as KernelReply
      if (m.type !== 'reply') return
      const hit = pending.get(m.id)
      if (!hit) return
      pending.delete(m.id)
      clearTimeout(hit.timer)
      hit.resolve(m)
    })
    port2.start()
    return { port: port1, client }
  }

  /**
   * 给主窗口一条直达宿主的端口：主进程只创建 channel 并转交两端。
   * 窗口加载后 preload 的 `kb.kernel.attach()` 收到的是这条 port2。
   */
  attachWindow(libraryId: string, webContents: WebContents): boolean {
    const host = this.hosts.get(libraryId)
    if (!host) return false
    const { port1, port2 } = new MessageChannelMain()
    const clientId = `win-${webContents.id}`
    host.child.postMessage({ type: 'kernel/attach', clientId }, [port1])
    webContents.postMessage('kb:kernel/port', { libraryId }, [port2])
    return true
  }

  /** 给 LAN 网关等外部传输接一条直连宿主的客户端端口（主进程不解释消息）。 */
  async attachRemoteClient(
    libraryId: string,
    clientId: string,
    onMessage: (message: unknown) => void,
  ): Promise<KernelClientPort | null> {
    const host = await this.ensureHostFor(libraryId)
    if (!host) return null
    const { port1, port2 } = new MessageChannelMain()
    const closeListeners: (() => void)[] = []
    let closed = false
    const notifyClose = (): void => {
      if (closed) return
      closed = true
      for (const cb of closeListeners) {
        try {
          cb()
        } catch {
          // 观察者异常不影响其它订阅
        }
      }
      closeListeners.length = 0
    }
    port2.on('message', (event) => onMessage(event.data))
    port2.on('close', notifyClose)
    port2.start()
    host.child.postMessage({ type: 'kernel/attach', clientId }, [port1])
    return {
      hello: host.hello,
      post: (message) => {
        if (closed) throw new Error('kernel client port closed')
        port2.postMessage(message)
      },
      close: () => {
        if (closed) return
        try {
          port2.close()
        } catch {
          // 已关闭
        }
        notifyClose()
      },
      onClose: (cb) => {
        if (closed) cb()
        else closeListeners.push(cb)
      },
    }
  }

  async locateAssetFor(libraryId: string, hash: string): Promise<{ path: string; mime: string } | null> {
    const host = await this.ensureHostFor(libraryId)
    if (!host) return null
    const reply = await host.ops.request({ id: randomUUID(), op: 'call', method: 'assetLocate', args: [hash] }, 5000)
    if (!reply.ok) return null
    const r = reply.result
    if (r && typeof r === 'object' && 'path' in r && 'mime' in r) return r as { path: string; mime: string }
    return null
  }

  /** 主进程自己作为客户端（只用于壳需要的查询/机器接口转发，不做业务）。 */
  private async ensureHostFor(libraryId: string): Promise<HostEntry | null> {
    const existing = this.hosts.get(libraryId)
    if (existing) return existing
    const init = this.deps.resolveInit?.(libraryId) ?? null
    if (!init) return null
    const r = await this.start(init)
    if (!r.ok) return null
    return this.hosts.get(libraryId) ?? null
  }

  async call(libraryId: string, method: string, args: unknown[] = [], timeoutMs = 15_000): Promise<unknown> {
    const host = await this.ensureHostFor(libraryId)
    if (!host) return null
    const reply = await host.ops.request({ id: randomUUID(), op: 'call', method, args }, timeoutMs)
    if (!reply.ok) throw new Error(`${reply.error.code}: ${reply.error.message}`)
    return reply.result
  }

  async callActive(method: string, args: unknown[] = []): Promise<unknown> {
    const id = this.deps.activeLibrary?.() ?? null
    if (!id) return null
    return this.call(id, method, args)
  }

  /** 机器接口：按当前活动库（不依赖窗口 attach）转发到宿主网关。 */
  async forwardApi(envelope: unknown, action?: string): Promise<unknown | null> {
    const id = this.deps.activeLibrary?.() ?? null
    if (!id) return null
    const host = await this.ensureHostFor(id)
    if (!host) return null
    const reply = await host.ops.request(
      { id: randomUUID(), op: 'api/invoke', envelope, ...(action !== undefined ? { action } : {}) },
      30_000,
    )
    if (!reply.ok) return { ok: false, error: { code: reply.error.code, message: reply.error.message } }
    return reply.result ?? { ok: false, error: { code: 'invoke-failed', message: 'empty kernel reply' } }
  }

  async forwardAssetPut(bytes: Uint8Array, mime: string, name?: string): Promise<unknown | null> {
    const id = this.deps.activeLibrary?.() ?? null
    if (!id) return null
    const host = await this.ensureHostFor(id)
    if (!host) return null
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    const reply = await host.ops.request(
      { id: randomUUID(), op: 'api/asset-put', bytes: buffer, mime, ...(name ? { name } : {}) },
      30_000,
    )
    if (!reply.ok) return { ok: false, error: { code: reply.error.code, message: reply.error.message } }
    return reply.result ?? { ok: false, error: { code: 'invoke-failed', message: 'empty kernel reply' } }
  }

  /** `qua-asset://<hash>` / 封面：内容寻址，跨库同一份字节；逐个运行中的宿主问一次。 */
  async locateAsset(hash: string): Promise<{ path: string; mime: string } | null> {
    const active = this.deps.activeLibrary?.() ?? null
    const ids = [...this.hosts.keys()].sort((a, b) => (a === active ? -1 : b === active ? 1 : 0))
    for (const id of ids) {
      const r = await this.call(id, 'assetLocate', [hash], 2000).catch(() => null)
      if (r && typeof r === 'object' && 'path' in r && 'mime' in r) return r as { path: string; mime: string }
    }
    if (active && !this.hosts.has(active)) {
      const r = await this.call(active, 'assetLocate', [hash], 5000).catch(() => null)
      if (r && typeof r === 'object' && 'path' in r && 'mime' in r) return r as { path: string; mime: string }
    }
    return null
  }

  /** 关窗不关宿主（无窗时机器接口仍工作）；移除库/退出才关。 */
  async shutdown(libraryId: string): Promise<void> {
    const host = this.hosts.get(libraryId)
    if (!host) return
    this.hosts.delete(libraryId)
    await Promise.race([
      host.ops.request({ id: randomUUID(), op: 'shutdown' }, 3000).catch(() => null),
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ])
    try {
      host.child.kill()
    } catch {
      // 已退出
    }
    await Promise.race([host.exited, new Promise<void>((resolve) => setTimeout(resolve, 1000))])
  }

  async quitAll(): Promise<void> {
    await Promise.all([...this.hosts.keys()].map((id) => this.shutdown(id)))
  }
}
