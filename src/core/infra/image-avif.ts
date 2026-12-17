/**
 * 入库前把静态位图压成 AVIF 的纯判据（不碰 DOM／WASM）。
 *
 * 编码本身在渲染层 worker 里跑（`app/assets/avif-worker.ts`）；这里只回答：
 * 这张图该不该转、转到什么参数、转出来的字节配不配替换原图。
 */
import { sniffImageMime } from './assets.ts'

export const AVIF_MIME = 'image/avif' as const

/** 与 `@jsquash/avif`（libavif v1.0.1）8-bit 编码选项同形；worker 与编码器默认值合并后交给 WASM。 */
export interface AvifEncodeTuning {
  /** 0–100，越大越清晰也越大 */
  quality: number
  /** 透明通道质量（0–100）；`-1` 跟随 quality */
  qualityAlpha: number
  /** libavif 速度 0–10，越大越快、文件略大 */
  speed: number
  /** 0=4:2:0，1=4:2:2，2=4:4:4 */
  subsample: number
}

/**
 * 60 质量在照片与截图之间平衡；speed 8 把导入等待压在小几百毫秒量级（实测 1080p
 * 约 0.4s，编码在 worker 里不挡主线程）；4:2:2 保文字边缘；alpha 80 保透明边缘。
 */
export const AVIF_ENCODE_TUNING: AvifEncodeTuning = {
  quality: 60,
  qualityAlpha: 80,
  speed: 8,
  subsample: 1,
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false
  }
  return true
}

/** APNG 的 `acTL` 必须在首个 `IDAT` 前；前缀截断在 IDAT 前时保守当作可能动画。 */
function isAnimatedPng(bytes: Uint8Array): boolean {
  let p = 8
  while (p + 8 <= bytes.length) {
    const len =
      ((bytes[p]! << 24) | (bytes[p + 1]! << 16) | (bytes[p + 2]! << 8) | bytes[p + 3]!) >>> 0
    if (asciiAt(bytes, p + 4, 'acTL')) return true
    if (asciiAt(bytes, p + 4, 'IDAT') || asciiAt(bytes, p + 4, 'IEND')) return false
    const next = p + 12 + len
    if (next <= p || next > bytes.length) return true
    p = next
  }
  return true
}

/** 动画 WebP 的 VP8X flags bit 1（0x02）；头不全或 chunk 级出现 ANIM/ANMF 都按动画保留。 */
function isAnimatedWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 21) return true
  if (asciiAt(bytes, 12, 'VP8X') && (bytes[20]! & 0x02) !== 0) return true
  let p = 12
  while (p + 8 <= bytes.length) {
    if (asciiAt(bytes, p, 'ANIM') || asciiAt(bytes, p, 'ANMF')) return true
    const size =
      (bytes[p + 4]! | (bytes[p + 5]! << 8) | (bytes[p + 6]! << 16) | (bytes[p + 7]! << 24)) >>> 0
    const next = p + 8 + size + (size & 1)
    if (next <= p || next > bytes.length) break
    p = next
  }
  return false
}

/**
 * 只转静态 PNG/JPEG/WebP；GIF（保住动画）与 AVIF（已压缩）直接跳过，
 * APNG／动画 WebP 也不转，避免只留下第一帧。SVG 等不在 allowlist 的字节同样跳过。
 * `bytes` 只需文件前缀（识别动画标记够用）。
 */
export function shouldCompressToAvif(bytes: Uint8Array): boolean {
  const mime = sniffImageMime(bytes)
  if (mime === 'image/jpeg') return true
  if (mime === 'image/png') return !isAnimatedPng(bytes)
  if (mime === 'image/webp') return !isAnimatedWebp(bytes)
  return false
}

/**
 * 只有严格更小且字节头确实是 AVIF 的候选才替换原图：
 * 内容寻址按最终字节算，但没有体积收益就不值得丢掉原格式与兼容性。
 */
export function shouldUseAvif(originalSize: number, candidate: Uint8Array): boolean {
  return candidate.byteLength < originalSize && sniffImageMime(candidate) === 'image/avif'
}
