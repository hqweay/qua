/**
 * OCR worker 的**主线程客户端**：请求／回复按 id 配对，失败如实拒绝。
 *
 * 与 `tokenizer-client.ts` 同一副形状（懒建 worker、懒加载构造器、串行排队）：
 * worker 的整份产物（ORT 胶水＋OpenCV）只在第一次真正 `new` 时被求值，
 * 没有图片要认的库永远不付这份代价。
 */
import type { OcrLine, OcrPort } from '../../core/ocr/port.ts'

interface Reply {
  id: number
  lines?: OcrLine[]
  error?: string
}

export interface OcrClient extends OcrPort {
  /** 预热点火：先建 session（首次调用会慢一点，之后每张图快）。失败不抛 */
  warmup(): void
}

export function createOcrClient(): OcrClient {
  let worker: Worker | null = null
  let ctorPromise: Promise<new (options?: { name?: string }) => Worker> | null = null
  let seq = 0
  let dead: string | null = null
  const waiting = new Map<number, { resolve: (lines: OcrLine[]) => void; reject: (e: Error) => void }>()

  const failAll = (message: string): void => {
    dead = message
    for (const w of waiting.values()) w.reject(new Error(message))
    waiting.clear()
  }

  const ensure = async (): Promise<Worker> => {
    if (dead) throw new Error(dead)
    if (worker) return worker
    ctorPromise ??= import('./worker.ts?worker').then((m) => m.default)
    const Ctor = await ctorPromise
    if (dead) throw new Error(dead)
    if (worker) return worker
    worker = new Ctor({ name: 'ocr' })
    worker.onmessage = (e: MessageEvent<Reply>) => {
      const msg = e.data
      const slot = waiting.get(msg.id)
      if (!slot) return
      waiting.delete(msg.id)
      if (msg.error) {
        slot.reject(new Error(msg.error))
        return
      }
      slot.resolve(msg.lines ?? [])
    }
    worker.onerror = (e) => failAll(e.message || 'ocr worker failed')
    worker.onmessageerror = () => failAll('ocr worker message error')
    return worker
  }

  const request = (cmd: 'recognize', url: string): Promise<OcrLine[]> =>
    new Promise<OcrLine[]>((resolve, reject) => {
      const id = ++seq
      waiting.set(id, { resolve, reject })
      void ensure().then(
        (w) => w.postMessage({ id, cmd, url }),
        (e) => {
          waiting.delete(id)
          reject(e instanceof Error ? e : new Error(String(e)))
        },
      )
    })

  const requestBytes = (bytes: ArrayBuffer): Promise<OcrLine[]> =>
    new Promise<OcrLine[]>((resolve, reject) => {
      const id = ++seq
      waiting.set(id, { resolve, reject })
      void ensure().then(
        // transfer 而非复制：裁剪图可能不小，字节交出去后这边不再用
        (w) => w.postMessage({ id, cmd: 'recognize-bytes', bytes }, [bytes]),
        (e) => {
          waiting.delete(id)
          reject(e instanceof Error ? e : new Error(String(e)))
        },
      )
    })

  return {
    recognize: (url) => request('recognize', url),
    recognizeBytes: (bytes) => requestBytes(bytes),
    warmup() {
      void ensure().then(
        (w) => {
          const id = ++seq
          w.postMessage({ id, cmd: 'warmup' })
        },
        () => {
          /* 预热失败会被下一次 recognize 重新报出来，这里不弹 */
        },
      )
    },
    dispose() {
      worker?.terminate()
      worker = null
      failAll('ocr worker disposed')
    },
  }
}
