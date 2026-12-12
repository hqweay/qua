/**
 * **ZIP 读取（只读）**：中央目录 + 按需解压。
 *
 * 住在 `core/infra` 而不是 EPUB 适配器里：书名的插入期提取只需要这两条函数，
 * 不该为了读一个 OPF 把整个阅读引擎（foliate）拉进主路径。
 * 零 DOM；`DecompressionStream` 在浏览器与 Node 都有。
 */
/** zip 中央目录里的一条；`data` 是原始字节的视图，解压按需做（大书不一次摊开） */
export interface ZipEntry {
  method: number
  size: number
  data: Uint8Array
}

function u16(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8)
}

function u32(b: Uint8Array, o: number): number {
  return ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0)
}

/**
 * 读 ZIP 中央目录：EOCD 在尾部，条目里的 local header 给出数据起点。
 * 大小取中央目录那份（local header 在 data descriptor 情形下可能是 0）。
 */
export function zipEntries(bytes: Uint8Array): Map<string, ZipEntry> {
  const decoder = new TextDecoder()
  const floor = Math.max(0, bytes.length - 65557)
  let eocd = -1
  for (let i = bytes.length - 22; i >= floor; i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('EPUB is not a ZIP archive')

  const count = u16(bytes, eocd + 10)
  let off = u32(bytes, eocd + 16)
  const out = new Map<string, ZipEntry>()
  for (let i = 0; i < count; i++) {
    if (u32(bytes, off) !== 0x02014b50) throw new Error('bad ZIP central directory')
    const method = u16(bytes, off + 10)
    const packed = u32(bytes, off + 20)
    const size = u32(bytes, off + 24)
    const nameLen = u16(bytes, off + 28)
    const extraLen = u16(bytes, off + 30)
    const commentLen = u16(bytes, off + 32)
    const local = u32(bytes, off + 42)
    const name = decoder.decode(bytes.subarray(off + 46, off + 46 + nameLen))
    if (u32(bytes, local) !== 0x04034b50) throw new Error('bad ZIP local header')
    const localName = u16(bytes, local + 26)
    const localExtra = u16(bytes, local + 28)
    const start = local + 30 + localName + localExtra
    out.set(name, { method, size, data: bytes.subarray(start, start + packed) })
    off += 46 + nameLen + extraLen + commentLen
  }
  return out
}

export async function entryBytes(entry: ZipEntry | undefined): Promise<Uint8Array> {
  if (!entry) throw new Error('missing EPUB resource')
  if (entry.method === 0) return entry.data
  if (entry.method !== 8) throw new Error(`unsupported ZIP method ${entry.method}`)
  const stream = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

