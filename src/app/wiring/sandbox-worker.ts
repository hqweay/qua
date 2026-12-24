/** 浏览器 Worker 适配：主题 JS 与代码片段 JS 共用同一份隔离 Worker 启动与清理。 */
import { createBlobUrl, revokeBlobUrl } from '../../core/infra/blob-url.ts'
import type { ThemeWorkerLike } from '../../core/theme/sandbox.ts'

export function browserWorker(source: string): ThemeWorkerLike {
  const url = createBlobUrl(new Blob([source], { type: 'text/javascript' }))
  let worker: Worker
  try {
    worker = new Worker(url)
  } catch (err) {
    revokeBlobUrl(url)
    throw err
  }
  let revoked = false
  const revoke = (): void => {
    if (revoked) return
    revoked = true
    revokeBlobUrl(url)
  }
  return {
    postMessage: (m) => worker.postMessage(m),
    terminate: () => {
      worker.terminate()
      revoke()
    },
    addEventListener: (type, listener) => worker.addEventListener(type, listener as EventListener),
    removeEventListener: (type, listener) => worker.removeEventListener(type, listener as EventListener),
  }
}
