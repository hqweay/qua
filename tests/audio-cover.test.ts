/**
 * **嵌入封面的解析**：ID3v2 APIC/PIC、FLAC PICTURE、MP4/M4A covr。
 *
 * 夹具是手写的最小容器字节：辨的是字节里的标签结构，不依赖任何第三方库或示例文件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { byteSourceOf, extractAudioCover, type AudioByteSource } from '../src/core/infra/audio-cover.ts'

const JPG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9])
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0))
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.byteLength
  }
  return out
}

function be32(n: number): Uint8Array {
  return Uint8Array.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])
}

function be24(n: number): Uint8Array {
  return Uint8Array.from([(n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])
}

function syncsafe(n: number): Uint8Array {
  return Uint8Array.from([(n >>> 21) & 0x7f, (n >>> 14) & 0x7f, (n >>> 7) & 0x7f, n & 0x7f])
}

function asciiBytes(s: string): Uint8Array {
  return Uint8Array.from([...s].map((c) => c.charCodeAt(0)))
}

function atom(type: string, ...payload: readonly Uint8Array[]): Uint8Array {
  const body = concat(...payload)
  return concat(be32(body.byteLength + 8), asciiBytes(type), body)
}

function id3(major: 3 | 4, frameId: string, frameBody: Uint8Array): Uint8Array {
  const frame =
    major === 3
      ? concat(asciiBytes(frameId), be32(frameBody.byteLength), Uint8Array.from([0, 0]), frameBody)
      : concat(asciiBytes(frameId), syncsafe(frameBody.byteLength), Uint8Array.from([0, 0]), frameBody)
  const header = concat(asciiBytes('ID3'), Uint8Array.from([major, 0, 0]), syncsafe(frame.byteLength))
  return concat(header, frame)
}

function apic(mime: string, image: Uint8Array): Uint8Array {
  return concat(Uint8Array.from([0]), asciiBytes(mime), Uint8Array.from([0, 3]), asciiBytes('cover'), Uint8Array.from([0]), image)
}

function flacPicture(mime: string, image: Uint8Array): Uint8Array {
  return concat(
    be32(3),
    be32(mime.length),
    asciiBytes(mime),
    be32(0),
    be32(100),
    be32(200),
    be32(24),
    be32(0),
    be32(image.byteLength),
    image,
  )
}

test('ID3v2.3/v2.4 APIC 与 v2.2 PIC 抽出图片与声明 MIME', () => {
  for (const major of [3, 4] as const) {
    const cover = extractAudioCover(byteSourceOf(id3(major, 'APIC', apic('image/jpeg', JPG))))
    assert.deepEqual(cover && { mime: cover.mime, bytes: [...cover.bytes] }, { mime: 'image/jpeg', bytes: [...JPG] })
  }
  const picBody = concat(Uint8Array.from([0]), asciiBytes('PNG'), Uint8Array.from([3]), asciiBytes('cover'), Uint8Array.from([0]), PNG)
  const frame = concat(asciiBytes('PIC'), be24(picBody.byteLength), picBody)
  const tag = concat(asciiBytes('ID3'), Uint8Array.from([2, 0, 0]), syncsafe(frame.byteLength), frame)
  const cover = extractAudioCover(byteSourceOf(tag))
  assert.equal(cover?.mime, 'image/png')
  assert.deepEqual(cover && [...cover.bytes], [...PNG])
})

test('FLAC PICTURE 与 MP4/M4A covr 都按字节结构读出封面', () => {
  const picture = flacPicture('image/png', PNG)
  const flacBlock = concat(Uint8Array.from([0x80 | 6, (picture.length >> 16) & 0xff, (picture.length >> 8) & 0xff, picture.length & 0xff]), picture)
  const flac = extractAudioCover(byteSourceOf(concat(asciiBytes('fLaC'), flacBlock)))
  assert.equal(flac?.mime, 'image/png')
  assert.deepEqual(flac && [...flac.bytes], [...PNG])

  const data = atom('data', concat(be32(14), be32(0), PNG))
  const covr = atom('covr', data)
  const ilst = atom('ilst', covr)
  const meta = atom('meta', Uint8Array.from([0, 0, 0, 0]), ilst)
  const udta = atom('udta', meta)
  const moov = atom('moov', udta)
  const mp4 = concat(atom('ftyp', asciiBytes('M4A '), Uint8Array.from([0, 0, 0, 0])), moov)
  const cover = extractAudioCover(byteSourceOf(mp4))
  assert.equal(cover?.mime, 'image/png')
  assert.deepEqual(cover && [...cover.bytes], [...PNG])
})

test('没有封面或不是支持的容器 ⇒ null；未知声明 MIME 按图片魔数兜底', () => {
  assert.equal(extractAudioCover(byteSourceOf(asciiBytes('not audio'))), null)
  assert.equal(extractAudioCover(byteSourceOf(id3(3, 'TIT2', concat(Uint8Array.from([0]), asciiBytes('title'))))), null)
  const bogus = extractAudioCover(byteSourceOf(id3(3, 'APIC', apic('application/octet-stream', JPG))))
  assert.equal(bogus?.mime, 'image/jpeg')
})

test('随机读源只需给出被问到的范围（不把整份文件塞进解析器）', () => {
  const bytes = id3(3, 'APIC', apic('image/jpeg', JPG))
  let reads = 0
  const source: AudioByteSource = {
    size: bytes.byteLength,
    read(offset, length) {
      reads++
      return offset >= 0 && offset + length <= bytes.byteLength ? bytes.subarray(offset, offset + length) : null
    },
  }
  const cover = extractAudioCover(source)
  assert.equal(cover?.mime, 'image/jpeg')
  assert.ok(reads > 0 && reads < 20, `解析应只读有限范围，实际读了 ${reads} 次`)
})
