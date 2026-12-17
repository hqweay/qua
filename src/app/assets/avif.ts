/**
 * 图片入库的 AVIF 压缩入口：懒建 worker、按 id 配对请求。
 *
 * 任何失败都返回 `null`，调用方据此保留原图：压缩失败绝不能拦住导入。
 */
import { AVIF_MIME, shouldUseAvif } from '../../core/infra/image-avif.ts'

interface Reply {
  id: number
  bytes?: ArrayBuffer
  error?: string
}

let worker: Worker | null = null
let ctorPromise: Promise<new (options?: { name?: string }) => Worker> | null = null
let seq = 0
const waiting = new Map<number, { resolve: (bytes: ArrayBuffer) => void; reject: (e: Error) => void }>()

function rejectAll(message: string): void {
  for (const slot of waiting.values()) slot.reject(new Error(message))
  waiting.clear()
}

async function ensureWorker(): Promise<Worker> {
  if (worker) return worker
  ctorPromise ??= import('./avif-worker.ts?worker').then((m) => m.default)
  let Ctor: new (options?: { name?: string }) => Worker
  try {
    Ctor = await ctorPromise
  } catch (e) {
    ctorPromise = null
    throw e
  }
  if (!worker) {
    const w = new Ctor({ name: 'avif' })
    w.onmessage = (e: MessageEvent<Reply>) => {
      const msg = e.data
      const slot = waiting.get(msg.id)
      if (!slot) return
      waiting.delete(msg.id)
      if (msg.error || !(msg.bytes instanceof ArrayBuffer)) {
        slot.reject(new Error(msg.error ?? 'avif worker replied without bytes'))
        return
      }
      slot.resolve(msg.bytes)
    }
    w.onerror = (e) => {
      if (worker === w) worker = null
      w.terminate()
      rejectAll(e.message || 'avif worker failed')
    }
    w.onmessageerror = () => {
      if (worker === w) worker = null
      w.terminate()
      rejectAll('avif worker message error')
    }
    worker = w
  }
  return worker
}

function encode(blob: Blob): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const id = ++seq
    waiting.set(id, { resolve, reject })
    void ensureWorker().then(
      (w) => w.postMessage({ id, blob }),
      (e) => {
        waiting.delete(id)
        reject(e instanceof Error ? e : new Error(String(e)))
      },
    )
  })
}

/** 尝试把图片压成 AVIF；失败、回退或没更小都返回 `null`（调用方照原图入库）。 */
export async function compressImageToAvif(blob: Blob): Promise<Blob | null> {
  try {
    const bytes = await encode(blob)
    if (!shouldUseAvif(blob.size, new Uint8Array(bytes))) return null
    return new Blob([bytes], { type: AVIF_MIME })
  } catch (e) {
    console.warn('[assets] avif compression failed; keeping original:', e)
    return null
  }
}
