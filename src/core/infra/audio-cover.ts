/**
 * **音频文件里的封面图**（纯判据，零 I/O）：按内容寻址的字节流取嵌入的专辑/播客封面。
 *
 * 封面是音频字节的派生值（不是第二份身份）：同一份音频在每台设备上解析出同一张图；
 * 设备只缓存成缩略图，不把封面塞进块或资产引用图。认不出/没有封面 ⇒ `null`，
 * 由卡片退回类型占位。
 *
 * 支持最常见的三种容器：ID3v2（MP3 的 APIC/PIC）、FLAC PICTURE、MP4/M4A `covr`。
 */
import { isImageMime } from './assets.ts'

export interface AudioCover {
  bytes: Uint8Array
  mime: string
}

/** 随机读字节源：主进程用 fs 按偏移读，单测用内存切片；不要求整份文件进内存。 */
export interface AudioByteSource {
  size: number
  read(offset: number, length: number): Uint8Array | null
}

const MAX_TAG_BYTES = 32 * 1024 * 1024
const MAX_COVER_BYTES = 16 * 1024 * 1024

export function byteSourceOf(bytes: Uint8Array): AudioByteSource {
  return {
    size: bytes.byteLength,
    read(offset, length) {
      if (offset < 0 || length < 0 || offset + length > bytes.byteLength) return null
      return bytes.subarray(offset, offset + length)
    },
  }
}

function readAt(src: AudioByteSource, offset: number, length: number): Uint8Array | null {
  if (length <= 0 || offset < 0 || offset + length > src.size) return null
  const bytes = src.read(offset, length)
  return bytes !== null && bytes.byteLength === length ? bytes : null
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = ''
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i] ?? 0)
  return out
}

function u24be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 16) | ((bytes[offset + 1] ?? 0) << 8) | (bytes[offset + 2] ?? 0)
}

function u32be(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  )
}

function syncsafe(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) & 0x7f) * 0x200000 +
    ((bytes[offset + 1] ?? 0) & 0x7f) * 0x4000 +
    ((bytes[offset + 2] ?? 0) & 0x7f) * 0x80 +
    ((bytes[offset + 3] ?? 0) & 0x7f)
  )
}

function sniffImageMime(bytes: Uint8Array): string | null {
  const b = bytes
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (
    b.length >= 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (b.length >= 6 && ascii(b, 0, 4) === 'GIF8') return 'image/gif'
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'image/webp'
  return null
}

function coverOf(bytes: Uint8Array, declared: string): AudioCover | null {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_COVER_BYTES) return null
  const normalized = declared.trim().toLowerCase()
  const mime =
    isImageMime(normalized)
      ? normalized === 'image/jpg'
        ? 'image/jpeg'
        : normalized
      : sniffImageMime(bytes)
  return mime === null ? null : { bytes, mime }
}

/** ID3 文本字段以编码对应的空字符结尾：单字节一字节 0，UTF-16 两字节 0。 */
function skipEncodedText(frame: Uint8Array, start: number, encoding: number): number {
  if (encoding === 0 || encoding === 3) {
    const end = frame.indexOf(0, start)
    return end < 0 ? -1 : end + 1
  }
  for (let i = start; i + 1 < frame.byteLength; i += 2) {
    if (frame[i] === 0 && frame[i + 1] === 0) return i + 2
  }
  return -1
}

function parseApic(frame: Uint8Array): AudioCover | null {
  const encoding = frame[0] ?? 0
  const mimeEnd = frame.indexOf(0, 1)
  if (mimeEnd < 0) return null
  const mime = ascii(frame, 1, mimeEnd - 1)
  // MIME 之后 1 字节图片类型，再是编码后的描述
  const after = skipEncodedText(frame, mimeEnd + 2, encoding)
  if (after < 0) return null
  return coverOf(frame.subarray(after), mime)
}

function parsePic(frame: Uint8Array): AudioCover | null {
  if (frame.byteLength < 6) return null
  const encoding = frame[0] ?? 0
  const format = ascii(frame, 1, 3).toLowerCase()
  // v2.2 PIC：编码(1) + 格式(3) + 图片类型(1) + 描述 + 图片
  const after = skipEncodedText(frame, 5, encoding)
  if (after < 0) return null
  const declared = format === 'jpg' ? 'image/jpeg' : format === 'png' ? 'image/png' : ''
  return coverOf(frame.subarray(after), declared)
}

function id3Cover(src: AudioByteSource): AudioCover | null {
  const head = readAt(src, 0, 10)
  if (head === null || ascii(head, 0, 3) !== 'ID3') return null
  const major = head[3]
  if (major !== 2 && major !== 3 && major !== 4) return null
  const flags = head[5] ?? 0
  const tagSize = syncsafe(head, 6)
  if (tagSize <= 0 || tagSize > MAX_TAG_BYTES) return null
  let offset = 10
  const end = Math.min(src.size, 10 + tagSize)
  if (major === 3 && (flags & 0x40) !== 0) {
    const ext = readAt(src, offset, 4)
    if (ext !== null) offset += 4 + u32be(ext, 0)
  }
  while (offset < end) {
    if (major === 2) {
      const h = readAt(src, offset, 6)
      if (h === null || h[0] === 0) break
      const id = ascii(h, 0, 3)
      const size = u24be(h, 3)
      if (size <= 0) break
      const data = offset + 6
      if (data + size > end) break
      if (id === 'PIC' && size <= MAX_COVER_BYTES) {
        const frame = readAt(src, data, size)
        if (frame !== null) {
          const cover = parsePic(frame)
          if (cover !== null) return cover
        }
      }
      offset = data + size
    } else {
      const h = readAt(src, offset, 10)
      if (h === null || h[0] === 0) break
      const id = ascii(h, 0, 4)
      const size = major === 4 ? syncsafe(h, 4) : u32be(h, 4)
      if (size <= 0) break
      const data = offset + 10
      if (data + size > end) break
      if (id === 'APIC' && size <= MAX_COVER_BYTES) {
        const frame = readAt(src, data, size)
        if (frame !== null) {
          const cover = parseApic(frame)
          if (cover !== null) return cover
        }
      }
      offset = data + size
    }
  }
  return null
}

function parseFlacPicture(block: Uint8Array): AudioCover | null {
  let p = 4 // picture type
  if (p + 4 > block.byteLength) return null
  const mimeLen = u32be(block, p)
  p += 4
  if (mimeLen <= 0 || p + mimeLen > block.byteLength) return null
  const mime = ascii(block, p, mimeLen)
  p += mimeLen
  if (p + 4 > block.byteLength) return null
  const descLen = u32be(block, p)
  p += 4 + descLen
  // width / height / depth / colors 四格
  p += 16
  if (p + 4 > block.byteLength) return null
  const dataLen = u32be(block, p)
  p += 4
  if (dataLen <= 0 || p + dataLen > block.byteLength) return null
  return coverOf(block.subarray(p, p + dataLen), mime)
}

function flacCover(src: AudioByteSource): AudioCover | null {
  const magic = readAt(src, 0, 4)
  if (magic === null || ascii(magic, 0, 4) !== 'fLaC') return null
  let offset = 4
  for (let guard = 0; guard < 64 && offset + 4 <= src.size; guard++) {
    const h = readAt(src, offset, 4)
    if (h === null) return null
    const last = ((h[0] ?? 0) & 0x80) !== 0
    const type = (h[0] ?? 0) & 0x7f
    const length = u24be(h, 1)
    const data = offset + 4
    if (data + length > src.size) return null
    if (type === 6) {
      if (length > MAX_COVER_BYTES + 64) return null
      const block = readAt(src, data, length)
      return block === null ? null : parseFlacPicture(block)
    }
    offset = data + length
    if (last) break
  }
  return null
}

function mp4Atoms(src: AudioByteSource, start: number, end: number): { type: string; content: number; end: number } | null {
  const h = readAt(src, start, 8)
  if (h === null) return null
  let size = u32be(h, 0)
  const type = ascii(h, 4, 4)
  let header = 8
  if (size === 1) {
    const ext = readAt(src, start + 8, 8)
    if (ext === null) return null
    const high = u32be(ext, 0)
    const low = u32be(ext, 4)
    size = high * 0x100000000 + low
    header = 16
  } else if (size === 0) {
    size = end - start
  }
  if (size < header || start + size > end) return null
  return { type, content: start + header, end: start + size }
}

function parseMp4Covr(src: AudioByteSource, start: number, end: number): AudioCover | null {
  let offset = start
  while (offset + 8 <= end) {
    const atom = mp4Atoms(src, offset, end)
    if (atom === null) return null
    if (atom.type === 'data' && atom.end - atom.content >= 8) {
      const meta = readAt(src, atom.content, 8)
      if (meta !== null) {
        const dtype = u32be(meta, 0) & 0xffffff
        const dataOffset = atom.content + 8
        const dataLen = atom.end - dataOffset
        if (dataLen > 0 && dataLen <= MAX_COVER_BYTES) {
          const bytes = readAt(src, dataOffset, dataLen)
          if (bytes !== null) {
            const declared = dtype === 13 ? 'image/jpeg' : dtype === 14 ? 'image/png' : ''
            const cover = coverOf(bytes, declared)
            if (cover !== null) return cover
          }
        }
      }
    }
    offset = atom.end
  }
  return null
}

function mp4Cover(src: AudioByteSource): AudioCover | null {
  const head = readAt(src, 0, 12)
  if (head === null || ascii(head, 4, 4) !== 'ftyp') return null
  const walk = (start: number, end: number, depth: number): AudioCover | null => {
    if (depth > 10) return null
    let offset = start
    while (offset + 8 <= end) {
      const atom = mp4Atoms(src, offset, end)
      if (atom === null) return null
      if (atom.type === 'covr') {
        const hit = parseMp4Covr(src, atom.content, atom.end)
        if (hit !== null) return hit
      } else if (atom.type === 'moov' || atom.type === 'udta' || atom.type === 'ilst') {
        const hit = walk(atom.content, atom.end, depth + 1)
        if (hit !== null) return hit
      } else if (atom.type === 'meta') {
        const hit =
          walk(atom.content + 4, atom.end, depth + 1) ??
          (atom.content + 4 < atom.end ? walk(atom.content, atom.end, depth + 1) : null)
        if (hit !== null) return hit
      }
      offset = atom.end
    }
    return null
  }
  return walk(0, src.size, 0)
}

/** 从音频字节抽取第一张嵌入封面；不是支持的容器或没有封面 ⇒ `null`。 */
export function extractAudioCover(src: AudioByteSource): AudioCover | null {
  const head = readAt(src, 0, 12)
  if (head === null) return null
  const legacy = ascii(head, 0, 3)
  if (legacy === 'ID3') return id3Cover(src)
  if (ascii(head, 0, 4) === 'fLaC') return flacCover(src)
  if (ascii(head, 4, 4) === 'ftyp') return mp4Cover(src)
  return null
}
