/**
 * 主进程按库管理宿主：所有宿主都只走本地 socket（`src/kernel/socket.ts`），
 * App 自己 fork 的宿主与 CLI 拉起的无头宿主只在生命周期上区分 `owned`。
 */
import { MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { connectKernelSocket, kernelSocketPath, type SocketKernelLink } from '../src/kernel/socket.ts'
import type { HostInit } from '../src/kernel/host.ts'
import { restoreBackupFilesFor } from './data-paths.ts'

export type KernelInit = Omit<HostInit, 'restore'>

export interface KernelReadyInfo {
  protocol: number
  libraryId: string
  dir: string
  name: string
}

export type KernelStartFailure = { ok: false; error: string }
export type KernelStartResult = { ok: true; hello: KernelReadyInfo; restoreErrors: string[] } | KernelStartFailure

interface HostEntry {
  libraryId: string
  owned: boolean
  hello: KernelReadyInfo
  link: SocketKernelLink
  child?: UtilityProcess
  exited?: Promise<void>
}

export interface KernelClientPort {
  hello: KernelReadyInfo
  post(message: unknown): void
  close(): void
  onClose(cb: () => void): void
}

export interface KernelRegistryDeps {
  /** App 的 userData 目录：每库本地 socket 落在它的指纹目录下 */
  userDataDir: string
  restoreFiles?: readonly string[]
  onRestoreErrors?: (errors: readonly string[]) => void
  /** `dist-electron/kernel.cjs` 的绝对路径（测试可换） */
  kernelPath?: string
  /** 当前活动库（仅资产定位优先序／壳态提示；机器接口不读它） */
  activeLibrary?: () => string | null
  /** 把库 id 解析成宿主 init；未知 ⇒ null（不偷建第二份库） */
  resolveInit?: (libraryId: string) => KernelInit | null
  /** 宿主意外退出时通知外壳 */
  onHostExit?: (libraryId: string, reason: string) => void
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export class KernelRegistry {
  private readonly hosts = new Map<string, HostEntry>()
  private readonly starting = new Map<string, Promise<KernelStartResult>>()
  private readonly kernelPath: string
  private pendingRestores: readonly string[]

  get pendingStarts(): number {
    return this.starting.size
  }

  constructor(private readonly deps: KernelRegistryDeps) {
    this.kernelPath = deps.kernelPath ?? join(__dirname, 'kernel.cjs')
    this.pendingRestores = deps.restoreFiles ?? []
  }

  has(libraryId: string): boolean {
    return this.hosts.has(libraryId)
  }

  helloOf(libraryId: string): KernelReadyInfo | null {
    return this.hosts.get(libraryId)?.hello ?? null
  }

  private async readHello(
    link: SocketKernelLink,
    libraryId: string,
  ): Promise<{ hello: KernelReadyInfo; restoreErrors: string[] } | null> {
    const reply = await link.request({ op: 'hello' }, 2000)
    if (!reply.ok) return null
    const raw = reply.result as {
      protocol?: unknown
      libraryId?: unknown
      dir?: unknown
      name?: unknown
      restoreErrors?: unknown
    } | null
    if (!raw || raw.libraryId !== libraryId) return null
    return {
      hello: {
        protocol: typeof raw.protocol === 'number' ? raw.protocol : 1,
        libraryId,
        dir: typeof raw.dir === 'string' ? raw.dir : '',
        name: typeof raw.name === 'string' ? raw.name : libraryId,
      },
      restoreErrors: Array.isArray(raw.restoreErrors) ? raw.restoreErrors.map(String) : [],
    }
  }

  private markGone(libraryId: string, entry: HostEntry, reason: string): void {
    if (this.hosts.get(libraryId) !== entry) return
    this.hosts.delete(libraryId)
    this.deps.onHostExit?.(libraryId, reason)
  }

  /** 接已有宿主（CLI 无头或另一 App）；协议不符/连不上 ⇒ null。 */
  private async attachExisting(init: KernelInit, socketPath: string, restoring: boolean): Promise<KernelStartResult | null> {
    let link: SocketKernelLink
    try {
      link = await connectKernelSocket(socketPath, 800)
    } catch {
      return null
    }
    if (restoring) {
      link.close()
      return { ok: false, error: 'library is already open in another host; close it before restoring a backup' }
    }
    const hello = await this.readHello(link, init.id)
    if (!hello) {
      link.close()
      return null
    }
    const entry: HostEntry = { libraryId: init.id, owned: false, hello: hello.hello, link }
    this.hosts.set(init.id, entry)
    link.onClose(() => this.markGone(init.id, entry, 'socket-closed'))
    return { ok: true, hello: hello.hello, restoreErrors: hello.restoreErrors }
  }

  /** 启动（或复用）一库宿主。并发调用共用同一次启动。 */
  async start(init: KernelInit): Promise<KernelStartResult> {
    const existing = this.hosts.get(init.id)
    if (existing) return { ok: true, hello: existing.hello, restoreErrors: [] }
    const inflight = this.starting.get(init.id)
    if (inflight) return inflight
    const socketPath = kernelSocketPath(this.deps.userDataDir, init.id)
    const job = (async () => {
      const restoring = !!init.restorePending || restoreBackupFilesFor(init.dir, this.pendingRestores).length > 0
      const attached = await this.attachExisting(init, socketPath, restoring)
      if (attached !== null) return attached
      const spawned = await this.spawnOwned(init, socketPath)
      if (!spawned.ok) {
        const late = await this.attachExisting(init, socketPath, restoring)
        if (late !== null) return late
      }
      return spawned
    })().finally(() => this.starting.delete(init.id))
    this.starting.set(init.id, job)
    return job
  }

  private async spawnOwned(init: KernelInit, socketPath: string): Promise<KernelStartResult> {
    const restore = restoreBackupFilesFor(init.dir, this.pendingRestores)
    const payload = restore.length > 0 ? { ...init, restore } : init
    let child: UtilityProcess
    try {
      child = utilityProcess.fork(this.kernelPath, [], {
        serviceName: `qua-kernel-${init.id}`,
        env: {
          ...process.env,
          QUA_KERNEL_SOCKET: socketPath,
          QUA_KERNEL_INIT: Buffer.from(JSON.stringify(payload)).toString('base64'),
          QUA_KERNEL_IDLE_MS: '0',
        },
      })
    } catch (e) {
      return { ok: false, error: `fork failed: ${e instanceof Error ? e.message : String(e)}` }
    }

    // 宿主先恢复再监听。fork 一旦返回，即使没收到 hello 也不能向新宿主重放。
    if (restore.length > 0) this.pendingRestores = this.pendingRestores.filter((file) => !restore.includes(file))

    let exited = false
    let exitCode: number | null = null
    let resolveExit!: () => void
    const exitedPromise = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    let entry: HostEntry | null = null
    child.once('exit', (code) => {
      exited = true
      exitCode = code
      resolveExit()
      if (entry !== null) this.markGone(init.id, entry, `exit:${String(code)}`)
    })

    let link: SocketKernelLink | null = null
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      try {
        link = await connectKernelSocket(socketPath, 300)
        break
      } catch {
        if (exited) {
          try {
            link = await connectKernelSocket(socketPath, 300)
          } catch {
            // 宿主已退且没有别的宿主在听
          }
          break
        }
        await sleep(40)
      }
    }
    if (link === null) {
      if (!exited) {
        try {
          child.kill()
        } catch {
          // 已退出
        }
      }
      return { ok: false, error: exited ? `kernel exited early (${String(exitCode)})` : 'kernel start timeout' }
    }

    const hello = await this.readHello(link, init.id)
    if (!hello) {
      link.close()
      if (!exited) {
        try {
          child.kill()
        } catch {
          // 已退出
        }
      }
      return { ok: false, error: exited ? `kernel exited early (${String(exitCode)})` : 'kernel hello failed' }
    }
    if (exited) {
      // 竞争中连到的是另一个已启动的宿主：它不归本进程所有
      entry = { libraryId: init.id, owned: false, hello: hello.hello, link }
    } else {
      entry = {
        libraryId: init.id,
        owned: true,
        hello: hello.hello,
        link,
        child,
        exited: exitedPromise,
      }
    }
    this.hosts.set(init.id, entry)
    const current = entry
    link.onClose(() => this.markGone(init.id, current, 'socket-closed'))
    if (restore.length > 0 && hello.restoreErrors.length > 0) this.deps.onRestoreErrors?.(hello.restoreErrors)
    return { ok: true, hello: hello.hello, restoreErrors: hello.restoreErrors }
  }

  /** 主窗口的链接口：主进程建一条 socket 客户端连接并桥到 MessageChannel（渲染层不感知传输）。 */
  async attachWindow(libraryId: string, webContents: WebContents): Promise<boolean> {
    const host = this.hosts.get(libraryId)
    if (!host) return false
    let link: SocketKernelLink
    try {
      link = await connectKernelSocket(kernelSocketPath(this.deps.userDataDir, libraryId), 2000)
    } catch {
      return false
    }
    const { port1, port2 } = new MessageChannelMain()
    let closed = false
    const closeProxy = (): void => {
      if (closed) return
      closed = true
      try {
        port1.close()
      } catch {
        // 已关闭
      }
      link.close()
    }
    port1.on('message', (event) => {
      try {
        link.post(event.data)
      } catch {
        closeProxy()
      }
    })
    port1.on('close', closeProxy)
    link.onMessage((message) => {
      try {
        port1.postMessage(message)
      } catch {
        closeProxy()
      }
    })
    link.onClose(() => {
      try {
        port1.close()
      } catch {
        // 已关闭
      }
    })
    port1.start()
    webContents.postMessage('kb:kernel/port', { libraryId }, [port2])
    return true
  }

  /** LAN 网关等外部面的链接口：同样走一条 socket 客户端连接。 */
  async attachRemoteClient(
    libraryId: string,
    _clientId: string,
    onMessage: (message: unknown) => void,
  ): Promise<KernelClientPort | null> {
    const host = await this.ensureHostFor(libraryId)
    if (!host) return null
    let link: SocketKernelLink
    try {
      link = await connectKernelSocket(kernelSocketPath(this.deps.userDataDir, libraryId), 2000)
    } catch {
      return null
    }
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
    link.onMessage(onMessage)
    link.onClose(notifyClose)
    return {
      hello: host.hello,
      post: (message) => {
        if (closed) throw new Error('kernel client port closed')
        link.post(message)
      },
      close: () => {
        link.close()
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
    const reply = await host.link.request({ id: randomUUID(), op: 'call', method: 'assetLocate', args: [hash] }, 5000)
    if (!reply.ok) return null
    const r = reply.result
    if (r && typeof r === 'object' && 'path' in r && 'mime' in r) return r as { path: string; mime: string }
    return null
  }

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
    const reply = await host.link.request({ id: randomUUID(), op: 'call', method, args }, timeoutMs)
    if (!reply.ok) throw new Error(`${reply.error.code}: ${reply.error.message}`)
    return reply.result
  }

  /** 机器接口：按网关解析出的目标库（不依赖窗口 attach）转发到宿主网关。 */
  async forwardApi(libraryId: string, envelope: unknown, action?: string): Promise<unknown | null> {
    if (libraryId === '') return null
    const host = await this.ensureHostFor(libraryId)
    if (!host) return null
    const reply = await host.link.request(
      { id: randomUUID(), op: 'api/invoke', envelope, ...(action !== undefined ? { action } : {}) },
      30_000,
    )
    if (!reply.ok) return { ok: false, error: { code: reply.error.code, message: reply.error.message } }
    return reply.result ?? { ok: false, error: { code: 'invoke-failed', message: 'empty kernel reply' } }
  }

  async forwardAssetPut(libraryId: string, bytes: Uint8Array, mime: string, name?: string): Promise<unknown | null> {
    if (libraryId === '') return null
    const host = await this.ensureHostFor(libraryId)
    if (!host) return null
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    const reply = await host.link.request(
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

  /** 关窗不关宿主；移除库/退出才关。 */
  async shutdown(libraryId: string): Promise<void> {
    const host = this.hosts.get(libraryId)
    if (!host) return
    this.hosts.delete(libraryId)
    await Promise.race([
      host.link.request({ id: randomUUID(), op: 'shutdown' }, 3000).catch(() => null),
      sleep(1500),
    ])
    host.link.close()
    if (!host.owned) return
    if (host.exited) {
      const exited = await Promise.race([host.exited.then(() => true), sleep(1000).then(() => false)])
      if (!exited) {
        try {
          host.child?.kill()
        } catch {
          // 已退出
        }
        await Promise.race([host.exited, sleep(500)])
      }
    }
  }

  async quitAll(): Promise<void> {
    const ids = [...this.hosts.keys()]
    await Promise.all(
      ids.map(async (id) => {
        const host = this.hosts.get(id)
        if (host && !host.owned) {
          this.hosts.delete(id)
          host.link.close()
          return
        }
        await this.shutdown(id)
      }),
    )
  }
}
