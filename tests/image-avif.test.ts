/**
 * 入库转 AVIF 的纯判据 ＋ 真 WASM 编码回归。
 *
 * 判据：
 *   ① 只转静态 PNG/JPEG/WebP；GIF、AVIF、SVG 与 APNG/动画 WebP 保留原图；
 *   ② 只有严格更小且字节头是 AVIF 的结果才替换原图（更大/伪装都回退）；
 *   ③ 调好的质量参数真的能产出可解码、保留透明通道与尺寸的 AVIF。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  AVIF_ENCODE_TUNING,
  AVIF_MIME,
  shouldCompressToAvif,
  shouldUseAvif,
} from '../src/core/infra/image-avif.ts'
import { sha256Hex, sniffImageMime } from '../src/core/infra/assets.ts'

const enc = (text: string): Uint8Array => new TextEncoder().encode(text)

function be32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff
  bytes[offset + 1] = (value >>> 16) & 0xff
  bytes[offset + 2] = (value >>> 8) & 0xff
  bytes[offset + 3] = value & 0xff
}

function le32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff
  bytes[offset + 1] = (value >>> 8) & 0xff
  bytes[offset + 2] = (value >>> 16) & 0xff
  bytes[offset + 3] = (value >>> 24) & 0xff
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function pngChunk(type: string, data: Uint8Array = new Uint8Array()): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  be32(out, 0, data.length)
  out.set(enc(type), 4)
  out.set(data, 8)
  return out
}

function png(chunks: readonly Uint8Array[]): Uint8Array {
  return concat([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ...chunks])
}

function webpChunk(type: string, data: Uint8Array): Uint8Array {
  const padded = data.length + (data.length & 1)
  const out = new Uint8Array(8 + padded)
  out.set(enc(type), 0)
  le32(out, 4, data.length)
  out.set(data, 8)
  return out
}

function webp(chunks: readonly Uint8Array[]): Uint8Array {
  const body = concat(chunks)
  const out = new Uint8Array(12 + body.length)
  out.set(enc('RIFF'), 0)
  le32(out, 4, 4 + body.length)
  out.set(enc('WEBP'), 8)
  out.set(body, 12)
  return out
}

const STATIC_PNG = png([
  pngChunk('IHDR', new Uint8Array(13)),
  pngChunk('IDAT', Uint8Array.from([1, 2, 3])),
  pngChunk('IEND'),
])

const APNG = png([
  pngChunk('IHDR', new Uint8Array(13)),
  pngChunk('acTL', new Uint8Array(8)),
  pngChunk('IDAT', Uint8Array.from([1, 2, 3])),
  pngChunk('IEND'),
])

const STATIC_WEBP = webp([webpChunk('VP8X', new Uint8Array(10))])
const ANIMATED_WEBP_FLAG = webp([webpChunk('VP8X', Uint8Array.from([0x02, ...Array.from({ length: 9 }, () => 0)]))])
const ANIMATED_WEBP_CHUNK = webp([
  webpChunk('VP8X', new Uint8Array(10)),
  webpChunk('ANIM', new Uint8Array(6)),
])

test('shouldCompressToAvif：PNG/JPEG/静态 WebP 转；GIF/AVIF/SVG 保留原图', () => {
  assert.equal(shouldCompressToAvif(STATIC_PNG), true)
  assert.equal(shouldCompressToAvif(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), true)
  assert.equal(shouldCompressToAvif(STATIC_WEBP), true)
  assert.equal(shouldCompressToAvif(enc('GIF89a')), false, 'GIF 保留动画，不转')
  const avif = new Uint8Array(32)
  avif.set(enc('ftyp'), 4)
  avif.set(enc('avif'), 8)
  assert.equal(shouldCompressToAvif(avif), false, '已是 AVIF 不二次编码')
  assert.equal(shouldCompressToAvif(enc('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), false)
  assert.equal(shouldCompressToAvif(new Uint8Array(0)), false)
})

test('shouldCompressToAvif：APNG 与动画 WebP 一律跳过，避免只留下第一帧', () => {
  assert.equal(shouldCompressToAvif(APNG), false, 'acTL 在 IDAT 前 ⇒ APNG')
  assert.equal(shouldCompressToAvif(ANIMATED_WEBP_FLAG), false, 'VP8X flags bit1 是动画标志')
  assert.equal(shouldCompressToAvif(ANIMATED_WEBP_CHUNK), false, 'ANIM chunk 也按动画处理')
})

test('shouldCompressToAvif：PNG 前缀在 IDAT 前截断时保守跳过（不冒吞帧风险）', () => {
  const truncated = png([pngChunk('IHDR', new Uint8Array(13))])
  assert.equal(shouldCompressToAvif(truncated), false)
})

test('shouldUseAvif：只接受严格更小且字节头确实是 AVIF 的候选；更大/等大/伪装都回退原图', () => {
  const header = new Uint8Array(16)
  header.set(enc('ftyp'), 4)
  header.set(enc('avif'), 8)
  assert.equal(shouldUseAvif(100, header), true)
  assert.equal(shouldUseAvif(header.byteLength, header), false, '等大不值得换格式')
  assert.equal(shouldUseAvif(header.byteLength - 1, header), false, '更大反而加重同步负担')
  assert.equal(shouldUseAvif(1000, STATIC_PNG), false, '不是 AVIF 的字节不能冒充')
  assert.equal(AVIF_MIME, 'image/avif')
})

test('真实编码：AVIF 参数产出 ftyp/avif，尺寸、透明通道与内容地址按最终字节成立', async () => {
  const codec = (await import('@jsquash/avif/codec/enc/avif_enc.js')).default as (
    opts: { noInitialRun: boolean; wasmBinary: ArrayBuffer },
  ) => Promise<{
    encode(data: Uint8Array, width: number, height: number, options: object): Uint8Array | null
  }>
  const { defaultOptions } = await import('@jsquash/avif/meta.js')
  const wasm = readFileSync(new URL('../node_modules/@jsquash/avif/codec/enc/avif_enc.wasm', import.meta.url))
  const mod = await codec({
    noInitialRun: true,
    wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength),
  })

  const width = 16
  const height = 12
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      rgba[i] = 200
      rgba[i + 1] = (x * 16) % 256
      rgba[i + 2] = (y * 20) % 256
      rgba[i + 3] = x < 8 ? 0 : 255
    }
  }
  const out = mod.encode(new Uint8Array(rgba.buffer), width, height, {
    ...defaultOptions,
    ...AVIF_ENCODE_TUNING,
  })
  assert.ok(out && out.byteLength > 0, '编码器应产出字节')
  assert.equal(sniffImageMime(out), 'image/avif', '字节头必须是 ftyp + avif')
  assert.equal(shouldUseAvif(4096, out), true, '比常见原图小 ⇒ 应替换')
  const hash = await sha256Hex(out)
  assert.match(hash, /^[0-9a-f]{64}$/, '内容地址应重新按最终字节算')

  const { default: decode, init: initDecode } = await import('@jsquash/avif/decode.js')
  const decWasm = readFileSync(new URL('../node_modules/@jsquash/avif/codec/dec/avif_dec.wasm', import.meta.url))
  await initDecode({
    wasmBinary: decWasm.buffer.slice(decWasm.byteOffset, decWasm.byteOffset + decWasm.byteLength),
  })
  const decoded = await decode(out.slice().buffer)
  assert.equal(decoded.width, width)
  assert.equal(decoded.height, height)
  assert.ok(decoded.data[3] < 24, '透明像素应保持接近全透明')
  assert.ok(decoded.data[(5 * width + 12) * 4 + 3] > 232, '不透明像素应保持不透明')
})
