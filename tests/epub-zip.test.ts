/**
 * EPUB 解压走原生 `DecompressionStream` ＋ 自己读 ZIP 中央目录。
 * 夹具在测试里现造：一条 stored、一条 deflate-raw，正好盖住 foliate 的两种取字节路径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { entryBytes, zipEntries } from '../src/view/reader/epub.ts'

function u16(b: Uint8Array, o: number, v: number): void {
  b[o] = v & 0xff
  b[o + 1] = (v >>> 8) & 0xff
}

function u32(b: Uint8Array, o: number, v: number): void {
  b[o] = v & 0xff
  b[o + 1] = (v >>> 8) & 0xff
  b[o + 2] = (v >>> 16) & 0xff
  b[o + 3] = (v >>> 24) & 0xff
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const packed = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(packed).arrayBuffer())
}

interface FixtureEntry {
  name: string
  data: Uint8Array
  deflate?: boolean
}

async function makeZip(items: FixtureEntry[]): Promise<Uint8Array> {
  const encoder = new TextEncoder()
  const body: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const item of items) {
    const name = encoder.encode(item.name)
    const packed = item.deflate ? await deflateRaw(item.data) : item.data
    const method = item.deflate ? 8 : 0
    const local = new Uint8Array(30)
    u32(local, 0, 0x04034b50)
    u16(local, 8, method)
    u32(local, 18, packed.length)
    u32(local, 22, item.data.length)
    u16(local, 26, name.length)
    body.push(local, name, packed)

    const dir = new Uint8Array(46 + name.length)
    u32(dir, 0, 0x02014b50)
    u16(dir, 10, method)
    u32(dir, 20, packed.length)
    u32(dir, 24, item.data.length)
    u16(dir, 28, name.length)
    u32(dir, 42, offset)
    dir.set(name, 46)
    central.push(dir)
    offset += local.length + name.length + packed.length
  }
  const dirBytes = central.flatMap((x) => [...x])
  const eocd = new Uint8Array(22)
  u32(eocd, 0, 0x06054b50)
  u16(eocd, 8, items.length)
  u16(eocd, 10, items.length)
  u32(eocd, 12, dirBytes.length)
  u32(eocd, 16, offset)
  return new Uint8Array([...body.flatMap((x) => [...x]), ...dirBytes, ...eocd])
}

test('中央目录读得出 stored 与 deflate-raw 两种条目', async () => {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const container = '<container version="1.0"/>'
  const chapter = '<p>第一章</p>'.repeat(20)
  const entries = zipEntries(
    await makeZip([
      { name: 'META-INF/container.xml', data: encoder.encode(container) },
      { name: 'OEBPS/ch1.xhtml', data: encoder.encode(chapter), deflate: true },
    ]),
  )

  assert.equal(entries.size, 2)
  assert.equal(decoder.decode(await entryBytes(entries.get('META-INF/container.xml'))), container)
  assert.equal(decoder.decode(await entryBytes(entries.get('OEBPS/ch1.xhtml'))), chapter)
  assert.equal(entries.get('META-INF/encryption.xml'), undefined, '缺的可选文件按缺席处理')
})
