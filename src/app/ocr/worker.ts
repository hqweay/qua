/**
 * **OCR worker（常驻）**：取字节 → 解码（EXIF 定向）→ 宽 cap ＋ 纵向分块 → det/rec。
 *
 * 为什么是常驻单 worker、不按图 fork：按图 fork 等于每张图重装一次模型——图一多，
 * 模型加载次数跟着图数走，界面会卡在这条路径上。这里首次任务懒加载 `Ocr`，
 * 之后复用同一个 session；一次只算一张（客户端串行）。
 *
 * 位置分工：像素与推理全在 worker，主线程只收 `{text, confidence}[]`。
 * 「什么算可搜索文本」不在这里（`core/ocr/text.ts` 是唯一判据）。
 */
import * as ort from 'onnxruntime-web'
import Ocr, { registerBackend } from '@gutenye/ocr-common'
import { splitIntoLineImages } from '@gutenye/ocr-common/splitIntoLineImages'
import {
  OCR_DEDUPE_WINDOW,
  OCR_EXECUTION_PROVIDERS,
  OCR_MAX_WIDTH,
  OCR_TILE_HEIGHT,
  OCR_TILE_MARGIN,
  OCR_TILE_OVERLAP,
} from '../../core/ocr/pipeline.ts'
import type { OcrLine } from '../../core/ocr/port.ts'
import { OCR_MODEL_PATHS, OCR_ORT_BASE } from './assets.ts'
import { WorkerFileUtils, WorkerImageRaw } from './backend.ts'

interface RecognizeRequest {
  id: number
  cmd: 'recognize'
  /** 资产地址（`qua-asset://<hash>`）；字节在 worker 里取 */
  url: string
}
interface RecognizeBytesRequest {
  id: number
  cmd: 'recognize-bytes'
  /** 内存里的裁剪图（阅读面框选）；转移过来的 ArrayBuffer */
  bytes: ArrayBuffer
}
interface WarmupRequest {
  id: number
  cmd: 'warmup'
}
type Request = RecognizeRequest | RecognizeBytesRequest | WarmupRequest
interface Reply {
  id: number
  lines?: OcrLine[]
  error?: string
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Request>) => void) | null
  postMessage: (m: Reply) => void
  location: { href: string }
}

let ocr: Promise<Ocr> | null = null

/**
 * 懒加载模型。EP = WebGPU 优先、WASM 回退（`['webgpu','wasm']`）：无 GPU 时 ORT 自己
 * 回退，不另做一套「低端模式」。实测两 EP 文本逐行一致 ⇒ 共用同一个 `OCR_REV`。
 */
function ensureOcr(): Promise<Ocr> {
  if (!ocr) {
    // 两条宿主都是 file://／http，wasm 靠本地文件；路径必须绝对（classic worker 没有 import.meta.url）
    ort.env.wasm.wasmPaths = OCR_ORT_BASE
    ort.env.wasm.numThreads = 1
    ort.env.wasm.proxy = false
    ort.env.wasm.simd = true
    ort.env.logLevel = 'warning'
    registerBackend({
      FileUtils: WorkerFileUtils,
      ImageRaw: WorkerImageRaw,
      InferenceSession: ort.InferenceSession,
      splitIntoLineImages,
      defaultModels: undefined,
    })
    ocr = Ocr.create({
      models: { ...OCR_MODEL_PATHS },
      onnxOptions: { executionProviders: [...OCR_EXECUTION_PROVIDERS] },
    })
  }
  return ocr
}

/** 归一化：只用来判「同一行是不是在重叠区出现了两次」，不参与输出 */
function normalized(text: string): string {
  return text.replace(/[\s\p{P}\p{S}]/gu, '')
}

interface KeptLine extends OcrLine {
  y: number
  norm: string
}

/**
 * 认一张图：宽 cap 2560（只缩宽）；高超过 tile 时纵向切块（重叠 160、边缘 margin 48、
 * 归一化文本去重窗口 8 行）。普通图单块，行为与不分块一致。
 *
 * 为什么不是「长边 cap」：1040×16380 的长截图压到长边 2560 后宽度只剩 ~160px，字化成灰；
 * 分块保住原字号（实测：长截图整图缩宽 2/6 命中、分块 6/6）。
 */
async function recognize(blob: Blob): Promise<OcrLine[]> {
  const engine = await ensureOcr()
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' })

  const scale = Math.min(1, OCR_MAX_WIDTH / bmp.width)
  // 宽取 32 的倍数：det 自己会向上取整，先对齐可避免每块各自缩放一次
  const width = Math.max(32, Math.round((bmp.width * scale) / 32) * 32)
  const height = Math.max(1, Math.round(bmp.height * scale))
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable')
  ctx.drawImage(bmp, 0, 0, width, height)
  bmp.close()

  const step = OCR_TILE_HEIGHT - OCR_TILE_OVERLAP
  const kept: KeptLine[] = []
  for (let y0 = 0; y0 < height; y0 += step) {
    const th = Math.min(OCR_TILE_HEIGHT, height - y0)
    if (th < 16) break
    const img = ctx.getImageData(0, y0, width, th)
    const r = await engine.detect({ data: img.data, width, height: th })
    // det 内部按 32 倍数调整过尺寸：行的 box 落在「调整后」的坐标系里
    const sy = th / (r.resizedImageHeight || th)
    for (const line of r.texts) {
      const box = line.box
      if (!box || box.length === 0) continue
      const cy = box.reduce((sum, p) => sum + (p[1] ?? 0), 0) / box.length
      const gy = y0 + cy * sy
      // 块边缘的行交给相邻块按中心线归属（重叠区两边都看得见，只认一次）
      if (y0 > 0 && gy < y0 + OCR_TILE_MARGIN) continue
      if (y0 + th < height && gy > y0 + th - OCR_TILE_MARGIN) continue
      const norm = normalized(line.text)
      if (norm === '') continue
      if (kept.slice(-OCR_DEDUPE_WINDOW).some((k) => k.norm === norm)) continue
      kept.push({ text: line.text, confidence: line.mean, y: gy, norm })
    }
  }
  kept.sort((a, b) => a.y - b.y)
  return kept.map(({ text, confidence }) => ({ text, confidence }))
}

scope.onmessage = (e) => {
  const req = e.data
  if (!req || typeof req.id !== 'number') return
  void (async () => {
    try {
      if (req.cmd === 'warmup') {
        await ensureOcr()
        scope.postMessage({ id: req.id })
        return
      }
      if (req.cmd === 'recognize') {
        if (typeof req.url !== 'string') {
          scope.postMessage({ id: req.id, error: 'recognize needs a url' })
          return
        }
        const resp = await fetch(req.url)
        if (!resp.ok) throw new Error(`image fetch failed: ${resp.status}`)
        const lines = await recognize(await resp.blob())
        scope.postMessage({ id: req.id, lines })
        return
      }
      if (req.cmd === 'recognize-bytes' && req.bytes instanceof ArrayBuffer) {
        const lines = await recognize(new Blob([req.bytes]))
        scope.postMessage({ id: req.id, lines })
        return
      }
      scope.postMessage({ id: req.id, error: 'unknown request' })
    } catch (err) {
      scope.postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) })
    }
  })()
}
