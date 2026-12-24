/**
 * OCR worker 的**主线程客户端**：请求／回复按 id 配对，失败如实拒绝。
 *
 * 懒建与懒加载走 `worker-rpc.ts` 的共用骨架：worker 的整份产物（ORT 胶水＋OpenCV）
 * 只在第一次真正 `new` 时被求值，没有图片要认的库永远不付这份代价。
 */
import type { OcrLine, OcrPort } from '../../core/ocr/port.ts'
import { createWorkerRpc } from '../worker-rpc.ts'

type OcrRequest =
  | { cmd: 'recognize'; url: string }
  | { cmd: 'recognize-bytes'; bytes: ArrayBuffer }
  | { cmd: 'warmup' }

export interface OcrClient extends OcrPort {
  /** 预热点火：先建 session（首次调用会慢一点，之后每张图快）。失败不抛 */
  warmup(): void
}

export function createOcrClient(): OcrClient {
  const rpc = createWorkerRpc<OcrRequest, OcrLine[]>({
    name: 'ocr',
    // 模型＋推理内存约 400MB：连着认图时不重装（一张之间只隔几十毫秒），认完就还给系统
    idleMs: 15_000,
    load: () => import('./worker.ts?worker').then((m) => m.default),
    post: (worker, id, req) => {
      // transfer 而非复制：裁剪图可能不小，字节交出去后这边不再用
      if (req.cmd === 'recognize-bytes') worker.postMessage({ id, ...req }, [req.bytes])
      else worker.postMessage({ id, ...req })
    },
    decode: (msg) => (Array.isArray(msg.lines) ? (msg.lines as OcrLine[]) : []),
  })

  return {
    recognize: (url) => rpc.call({ cmd: 'recognize', url }),
    recognizeBytes: (bytes) => rpc.call({ cmd: 'recognize-bytes', bytes }),
    warmup() {
      // 预热失败会被下一次 recognize 重新报出来，这里不弹
      void rpc.call({ cmd: 'warmup' }).catch(() => {})
    },
    dispose: () => rpc.dispose(),
  }
}
