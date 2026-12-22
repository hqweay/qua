/**
 * 内核进程入口（无 Electron API）：只接父进程的控制消息与转交来的客户端端口。
 *
 * 父进程（main）只做三件事：fork、把 init 发过来、把面端口转交给宿主；
 * 业务消息全部由客户端端口直达宿主。
 */
import { KernelHost, type HostInit } from './host.ts'
import type { KernelReply } from '../core/kernel/protocol.ts'

export interface PipePort {
  onMessage(cb: (data: unknown) => void): void
  onClose?(cb: () => void): void
  post(message: unknown): void
  start(): void
  close(): void
}

export interface ParentPipe {
  onMessage(cb: (data: unknown, ports: readonly unknown[]) => void): void
  post(message: unknown): void
  wrapPort(port: unknown): PipePort
}

export function runKernel(parent: ParentPipe): void {
  const host = new KernelHost()
  const clients = new Map<string, PipePort>()
  const queued = new Map<string, PipePort>()
  let started = false
  let failed: string | null = null

  const wire = (clientId: string, port: PipePort): void => {
    port.onMessage((data) => {
      void host.handleRequest(clientId, data).then((reply) => {
        if (reply) port.post(reply as KernelReply)
      })
    })
    port.onClose?.(() => {
      clients.delete(clientId)
      queued.delete(clientId)
      host.detachClient(clientId)
    })
    port.start()
  }

  parent.onMessage((raw, ports) => {
    if (!raw || typeof raw !== 'object') return
    const msg = raw as Record<string, unknown>
    if (msg.type === 'kernel/init') {
      const init = msg.init as HostInit
      void host
        .start(init)
        .then((result) => {
          started = true
          parent.post({ type: 'kernel/ready', ...result })
          for (const [id, port] of queued) {
            queued.delete(id)
            clients.set(id, port)
            host.attachClient({
              id,
              post: (message) => port.post(message),
              close: () => port.close(),
            })
            wire(id, port)
          }
        })
        .catch((e) => {
          failed = e instanceof Error ? e.message : String(e)
          parent.post({ type: 'kernel/error', message: failed })
          setTimeout(() => process.exit(1), 20)
        })
      return
    }
    if (msg.type === 'kernel/attach' && typeof msg.clientId === 'string') {
      const port = ports[0]
      if (!port) return
      const wrapped = parent.wrapPort(port)
      const clientId = msg.clientId
      if (!started) {
        queued.set(clientId, wrapped)
        return
      }
      clients.set(clientId, wrapped)
      host.attachClient({
        id: clientId,
        post: (message) => wrapped.post(message),
        close: () => wrapped.close(),
      })
      wire(clientId, wrapped)
      return
    }
    if (msg.type === 'kernel/shutdown') {
      for (const port of clients.values()) {
        try {
          port.close()
        } catch {
          // 退出路径上忽略关闭失败
        }
      }
      setTimeout(() => process.exit(0), 10)
    }
  })
  void failed
}
