/**
 * AVIF 编码 worker：解码原图 → 读像素 → WASM 编码。
 *
 * 放 worker 是因为 libavif 单线程编码一张 1080p 图约几百毫秒，主线程会卡输入。
 * 用单线程 `avif_enc.wasm` + 内联字节（`?inline`）：桌面端页面是 file://，
 * Chromium 不能 fetch(file://…)；多线程版还会拉 worker.mjs，打包后在 file:// 下不可靠。
 */
import encodeFactoryRaw from '@jsquash/avif/codec/enc/avif_enc.js'
import { defaultOptions } from '@jsquash/avif/meta.js'
import wasmInline from '../../../node_modules/@jsquash/avif/codec/enc/avif_enc.wasm?inline'
import { MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, sniffImageDims } from '../../core/infra/assets.ts'
import { AVIF_ENCODE_TUNING } from '../../core/infra/image-avif.ts'

interface EncodeModule {
  encode(data: Uint8Array, width: number, height: number, options: object): Uint8Array | null
}
type EncodeFactory = (options: { noInitialRun: boolean; wasmBinary: ArrayBuffer }) => Promise<EncodeModule>
const encodeFactory = encodeFactoryRaw as unknown as EncodeFactory

interface Request {
  id: number
  blob: Blob
}
interface Reply {
  id: number
  bytes?: ArrayBuffer
  error?: string
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Request>) => void) | null
  postMessage: (m: Reply, transfer?: Transferable[]) => void
}

function bytesOf(dataUrl: string): ArrayBuffer {
  const comma = dataUrl.indexOf(',')
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  const bin = atob(base64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out.buffer
}

let encoder: Promise<EncodeModule> | null = null
function encoderModule(): Promise<EncodeModule> {
  if (!encoder) {
    encoder = encodeFactory({ noInitialRun: true, wasmBinary: bytesOf(wasmInline) }).catch((e) => {
      encoder = null
      throw e
    })
  }
  return encoder
}

async function convert(blob: Blob): Promise<ArrayBuffer> {
  // 像素炸弹与字节上限在解码前先看头；解码后再按真实位图尺寸补一次
  if (blob.size > MAX_IMAGE_BYTES) throw new Error('image exceeds byte limit')
  const head = new Uint8Array(await blob.slice(0, 64 * 1024).arrayBuffer())
  const sniffed = sniffImageDims(head)
  if (sniffed && sniffed.w * sniffed.h > MAX_IMAGE_PIXELS) {
    throw new Error(`image is too large to decode: ${sniffed.w}x${sniffed.h}`)
  }
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' })
  try {
    const width = bmp.width
    const height = bmp.height
    if (width <= 0 || height <= 0 || width * height > MAX_IMAGE_PIXELS) {
      throw new Error(`image is too large to decode: ${width}x${height}`)
    }
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable')
    ctx.drawImage(bmp, 0, 0)
    const pixels = ctx.getImageData(0, 0, width, height)
    const mod = await encoderModule()
    const output = mod.encode(new Uint8Array(pixels.data.buffer), width, height, {
      ...defaultOptions,
      ...AVIF_ENCODE_TUNING,
    })
    if (!output || output.byteLength === 0) throw new Error('avif encoder returned empty output')
    const copy = output.slice()
    return copy.buffer as ArrayBuffer
  } finally {
    bmp.close()
  }
}

scope.onmessage = (e) => {
  const req = e.data
  if (!req || typeof req.id !== 'number') return
  void (async () => {
    try {
      if (!req.blob) throw new Error('avif worker needs a blob')
      const bytes = await convert(req.blob)
      scope.postMessage({ id: req.id, bytes }, [bytes])
    } catch (err) {
      scope.postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) })
    }
  })()
}
