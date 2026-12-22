/**
 * `utilityProcess` 入口：把 Electron 的 parentPort 适配成宿主的纯端口接口。
 * 业务在 `src/kernel/`；这里只有传输适配。
 */
import type { MessagePortMain } from 'electron'
import { runKernel, type PipePort } from '../src/kernel/main.ts'

interface ParentPortLike {
  on(event: 'message', listener: (event: { data: unknown; ports?: readonly unknown[] }) => void): void
  postMessage(message: unknown): void
}

const parent = (process as unknown as { parentPort: ParentPortLike }).parentPort

function wrapPort(raw: unknown): PipePort {
  const port = raw as MessagePortMain
  port.start()
  return {
    onMessage(cb) {
      port.on('message', (event) => cb(event.data))
    },
    onClose(cb) {
      port.on('close', () => cb())
    },
    post(message) {
      port.postMessage(message)
    },
    start() {
      port.start()
    },
    close() {
      try {
        port.close()
      } catch {
        // 已经关闭
      }
    },
  }
}

runKernel({
  onMessage: (cb) => {
    parent.on('message', (event) => cb(event.data, event.ports ?? []))
  },
  post: (message) => parent.postMessage(message),
  wrapPort,
})
