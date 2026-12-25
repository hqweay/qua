/**
 * 应用图标的像素契约：圆角外必须透明（否则桌面上垫出一圈白边），字必须落在正中。
 * 逐档查：系统按 DPI 各取一档，漏一档就只在某些屏幕上露馅。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

type Image = { name: string; size: number; rgba: Uint8Array }

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url))
const isPng = (data: Buffer) => data.readUInt32BE(0) === 0x89504e47

function decodePng(name: string, data: Buffer): Image {
  let size = 0
  let channels = 0
  const idat: Buffer[] = []
  for (let at = 8; at < data.length; ) {
    const length = data.readUInt32BE(at)
    const type = data.toString('latin1', at + 4, at + 8)
    const body = data.subarray(at + 8, at + 8 + length)
    if (type === 'IHDR') {
      size = body.readUInt32BE(0)
      assert.equal(body.readUInt32BE(4), size, `${name} 应是正方形`)
      assert.equal(body[8], 8, `${name} 应是 8 位色深`)
      assert.ok(body[9] === 2 || body[9] === 6, `${name} 应是 RGB 或 RGBA`)
      assert.equal(body[12], 0, `${name} 不应隔行`)
      channels = body[9] === 6 ? 4 : 3
    } else if (type === 'IDAT') idat.push(body)
    at += 12 + length
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = size * channels
  const px = new Uint8Array(stride * size)
  for (let y = 0; y < size; y++) {
    const filter = raw[y * (stride + 1)]!
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x
      const a = x >= channels ? px[i - channels]! : 0
      const b = y > 0 ? px[i - stride]! : 0
      const c = x >= channels && y > 0 ? px[i - stride - channels]! : 0
      const p = a + b - c
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      px[i] = raw[y * (stride + 1) + 1 + x]! + [0, a, b, (a + b) >> 1, paeth][filter]!
    }
  }
  const rgba = new Uint8Array(size * size * 4).fill(255)
  for (let i = 0; i < size * size; i++)
    for (let c = 0; c < channels; c++) rgba[i * 4 + c] = px[i * channels + c]!
  return { name, size, rgba }
}

/** icns 的 ic04/ic05：`ARGB` 头 + A、R、G、B 四个平面，各自 RLE */
function decodeArgb(name: string, size: number, data: Buffer): Image {
  assert.equal(data.toString('latin1', 0, 4), 'ARGB', `${name} 格式未知`)
  const planes: number[] = []
  for (let at = 4; at < data.length && planes.length < size * size * 4; ) {
    const control = data[at++]!
    if (control >= 128) {
      for (let n = control - 125; n > 0; n--) planes.push(data[at]!)
      at++
    } else for (let n = control + 1; n > 0; n--) planes.push(data[at++]!)
  }
  assert.equal(planes.length, size * size * 4, `${name} 像素数不对`)
  const rgba = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++)
    for (let c = 0; c < 4; c++) rgba[i * 4 + c] = planes[((c + 1) % 4) * size * size + i]!
  return { name, size, rgba }
}

function icoImages(path: string): Image[] {
  const data = read(path)
  return Array.from({ length: data.readUInt16LE(4) }, (_, i) => {
    const entry = 6 + i * 16
    const start = data.readUInt32LE(entry + 12)
    const image = decodePng(`${path}#${i}`, data.subarray(start, start + data.readUInt32LE(entry + 8)))
    assert.equal(data[entry]! || 256, image.size, `${image.name} 目录尺寸与图不符`)
    return image
  })
}

function icnsImages(path: string): Image[] {
  const data = read(path)
  const images: Image[] = []
  for (let at = 8; at < data.length; ) {
    const type = data.toString('latin1', at, at + 4)
    const length = data.readUInt32BE(at + 4)
    const body = data.subarray(at + 8, at + length)
    if (type === 'ic04' || type === 'ic05') images.push(decodeArgb(`${path}#${type}`, type === 'ic04' ? 16 : 32, body))
    else if (isPng(body)) images.push(decodePng(`${path}#${type}`, body))
    else assert.ok(['info', 'TOC '].includes(type), `${path} 有没查到的档位 ${type}`)
    at += length
  }
  return images
}

const all = [
  ...icoImages('build/icon.ico'),
  ...icnsImages('build/icon.icns'),
  decodePng('build/icon.png', read('build/icon.png')),
  decodePng('site/assets/icon.png', read('site/assets/icon.png')),
]

test('应用图标每一档的四角都透明、中间不透明：白底会在桌面上垫出一圈白边', () => {
  assert.deepEqual(icoImages('build/icon.ico').map((i) => i.size), [16, 32, 48, 64, 128, 256])
  for (const { name, size, rgba } of all) {
    const alpha = (x: number, y: number) => rgba[(y * size + x) * 4 + 3]
    const last = size - 1
    assert.deepEqual([alpha(0, 0), alpha(last, 0), alpha(0, last), alpha(last, last)], [0, 0, 0, 0], `${name}（${size}px）四角不透明`)
    assert.equal(alpha(size >> 1, size >> 1), 255, `${name}（${size}px）中间不该透明`)
  }
})

test('应用图标的「相」字按笔画外沿居中：偏差不超过边长 1%', () => {
  // 小于 128px 时半个像素就超过 1%，量不准；各档同源缩放，查大档即可
  for (const { name, size, rgba } of all.filter((i) => i.size >= 128)) {
    // 避开贴边的内描边，只在中间 80% 里找亮的笔画
    const from = Math.ceil(size * 0.1)
    const to = size - from
    let [left, right, top, bottom] = [size, 0, size, 0]
    for (let y = from; y < to; y++)
      for (let x = from; x < to; x++)
        if (rgba[(y * size + x) * 4]! > 137) {
          left = Math.min(left, x)
          right = Math.max(right, x + 1)
          top = Math.min(top, y)
          bottom = Math.max(bottom, y + 1)
        }
    const dx = (left + right - size) / 2
    const dy = (top + bottom - size) / 2
    assert.ok(Math.abs(dx) <= size * 0.01 && Math.abs(dy) <= size * 0.01, `${name}（${size}px）字偏了 x=${dx} y=${dy}`)
  }
})
