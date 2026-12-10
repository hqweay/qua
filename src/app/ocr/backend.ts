/**
 * Worker 版后端件：`@gutenye/ocr-browser` 的 `ImageRaw` 建在
 * `document.createElement('canvas')` 上（worker 里没有 `document`），所以不用它；
 * 这里用 `OffscreenCanvas` 实现同一组能力（open／resize／data），后处理与 CTC 解码
 * 仍复用 `@gutenye/ocr-common`（`registerBackend` 注入的就是这几件）。
 *
 * EXIF：显式 `imageOrientation: 'from-image'`，与 `core/storage/asset-prepare.ts`
 * 读尺寸的口径一致——同字节在同一运行时内必须得到同一张位图。
 */
import { FileUtilsBase, ImageRawBase, type ImageRawData } from '@gutenye/ocr-common'

function contextOf(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable')
  return ctx
}

export class WorkerImageRaw extends ImageRawBase {
  #canvas: OffscreenCanvas

  static async open(url: string): Promise<WorkerImageRaw> {
    const resp = await fetch(url)
    if (!resp.ok) throw new Error(`image fetch failed: ${resp.status} ${url}`)
    const bmp = await createImageBitmap(await resp.blob(), { imageOrientation: 'from-image' })
    const canvas = new OffscreenCanvas(bmp.width, bmp.height)
    contextOf(canvas).drawImage(bmp, 0, 0)
    bmp.close()
    const data = contextOf(canvas).getImageData(0, 0, canvas.width, canvas.height)
    return new WorkerImageRaw({ data: data.data, width: data.width, height: data.height })
  }

  constructor({ data, width, height }: ImageRawData) {
    super({ data: Uint8ClampedArray.from(data), width, height })
    this.#canvas = new OffscreenCanvas(width, height)
    contextOf(this.#canvas).putImageData(new ImageData(Uint8ClampedArray.from(this.data), width, height), 0, 0)
  }

  /** 调试接口：无 DOM，no-op（后端只在 isDebug 时调） */
  async write(): Promise<void> {}

  async drawBox(): Promise<this> {
    return this
  }

  async resize({ width, height }: { width?: number; height?: number }): Promise<WorkerImageRaw> {
    const w = Math.round(width || (this.width / this.height) * (height ?? 0))
    const h = Math.round(height || (this.height / this.width) * (width ?? 0))
    if (!w || !h) throw new Error(`bad resize target: ${String(width)}x${String(height)}`)
    const out = new OffscreenCanvas(w, h)
    const ctx = contextOf(out)
    ctx.drawImage(this.#canvas, 0, 0, w, h)
    const data = ctx.getImageData(0, 0, w, h)
    return new WorkerImageRaw({ data: data.data, width: w, height: h })
  }
}

/** 字典文件读取：worker 里没有 fs，`fetch` 是两条宿主（file:// 与 http）都通的那条路 */
export class WorkerFileUtils extends FileUtilsBase {
  static async read(url: string): Promise<string> {
    const resp = await fetch(url)
    if (!resp.ok) throw new Error(`asset fetch failed: ${resp.status} ${url}`)
    return await resp.text()
  }
}
