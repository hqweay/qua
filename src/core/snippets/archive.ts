/**
 * 代码片段 ZIP 导出/导入（纯逻辑，零 DOM / 零网络）。
 *
 * - 导出：单个 `qua-snippets.json`（与 JSON 导出包同一形状），ZIP 用 stored 方式，不依赖压缩库。
 * - 导入：只读 ZIP 中央目录，不解压到磁盘；限制总字节、条目数、单条目解压后大小；
 *   拒绝绝对路径、`..` 段、反斜杠与 NUL（防路径穿越）；只认 `.json` 包。
 */
import { entryBytes, zipEntries } from '../infra/zip.ts'
import { parseSnippetsBundle, serializeSnippetsBundle, SNIPPET_BUNDLE_MAX, type Snippet, type SnippetIssue } from './snippet.ts'

export const SNIPPETS_ZIP_MAX = 5_000_000
export const SNIPPETS_ZIP_ENTRY_MAX = 128
export const SNIPPETS_ZIP_NAME = 'qua-snippets.json'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function isSafeZipPath(path: string): boolean {
  if (typeof path !== 'string' || path === '' || path.includes('\u0000') || path.includes('\\')) return false
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false
  const parts = path.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return false
  return true
}

/** 生成 stored（method 0）ZIP；条目路径必须安全且总量受限 */
export function encodeStoredZip(entries: readonly { path: string; text: string }[]): Uint8Array {
  if (entries.length > SNIPPETS_ZIP_ENTRY_MAX) throw new Error('too many entries')
  const encoder = new TextEncoder()
  const encoded = entries.map((entry) => {
    if (!isSafeZipPath(entry.path)) throw new Error('unsafe path')
    const name = encoder.encode(entry.path)
    const data = encoder.encode(entry.text)
    if (data.length > SNIPPET_BUNDLE_MAX) throw new Error('entry too large')
    return { name, data, crc: crc32(data) }
  })
  const totalData = encoded.reduce((n, e) => n + e.data.length, 0)
  if (totalData > SNIPPETS_ZIP_MAX) throw new Error('zip too large')
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  const u16 = (b: Uint8Array, o: number, v: number): void => {
    b[o] = v & 0xff
    b[o + 1] = (v >>> 8) & 0xff
  }
  const u32 = (b: Uint8Array, o: number, v: number): void => {
    b[o] = v & 0xff
    b[o + 1] = (v >>> 8) & 0xff
    b[o + 2] = (v >>> 16) & 0xff
    b[o + 3] = (v >>> 24) & 0xff
  }
  for (const entry of encoded) {
    const local = new Uint8Array(30 + entry.name.length)
    u32(local, 0, 0x04034b50)
    u16(local, 4, 20)
    u16(local, 6, 0x0800)
    u16(local, 8, 0)
    u32(local, 14, entry.crc)
    u32(local, 18, entry.data.length)
    u32(local, 22, entry.data.length)
    u16(local, 26, entry.name.length)
    local.set(entry.name, 30)
    chunks.push(local, entry.data)
    const cd = new Uint8Array(46 + entry.name.length)
    u32(cd, 0, 0x02014b50)
    u16(cd, 4, 20)
    u16(cd, 6, 20)
    u16(cd, 8, 0x0800)
    u16(cd, 10, 0)
    u32(cd, 16, entry.crc)
    u32(cd, 20, entry.data.length)
    u32(cd, 24, entry.data.length)
    u16(cd, 28, entry.name.length)
    u32(cd, 42, offset)
    cd.set(entry.name, 46)
    central.push(cd)
    offset += local.length + entry.data.length
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0)
  const eocd = new Uint8Array(22)
  u32(eocd, 0, 0x06054b50)
  u16(eocd, 8, encoded.length)
  u16(eocd, 10, encoded.length)
  u32(eocd, 12, centralSize)
  u32(eocd, 16, offset)
  const total = offset + centralSize + eocd.length
  const out = new Uint8Array(total)
  let at = 0
  for (const c of [...chunks, ...central, eocd]) {
    out.set(c, at)
    at += c.length
  }
  return out
}

export function createSnippetsZip(snippets: readonly Snippet[]): Uint8Array {
  return encodeStoredZip([{ path: SNIPPETS_ZIP_NAME, text: serializeSnippetsBundle(snippets) }])
}

export type SnippetsZipParseResult =
  | { ok: true; snippets: Snippet[]; source: string }
  | { ok: false; issues: SnippetIssue[] }

/** 读取 ZIP 内 JSON 包（只读、限制大小与路径安全） */
export async function parseSnippetsZip(bytes: Uint8Array): Promise<SnippetsZipParseResult> {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > SNIPPETS_ZIP_MAX) {
    return { ok: false, issues: [{ code: 'zip-size', detail: String(bytes?.length ?? 0) }] }
  }
  let entries: Map<string, { method: number; size: number; data: Uint8Array }>
  try {
    entries = zipEntries(bytes)
  } catch {
    return { ok: false, issues: [{ code: 'zip-parse' }] }
  }
  if (entries.size === 0 || entries.size > SNIPPETS_ZIP_ENTRY_MAX) {
    return { ok: false, issues: [{ code: 'zip-size', detail: `entries:${entries.size}` }] }
  }
  let declaredTotal = 0
  for (const [path, entry] of entries) {
    if (!isSafeZipPath(path)) return { ok: false, issues: [{ code: 'zip-path', detail: path.slice(0, 80) }] }
    declaredTotal += entry.size
    if (entry.size > SNIPPET_BUNDLE_MAX || declaredTotal > SNIPPETS_ZIP_MAX) {
      return { ok: false, issues: [{ code: 'zip-size', detail: String(entry.size) }] }
    }
  }
  const candidates = [...entries.entries()]
    .filter(([path]) => path.toLowerCase().endsWith('.json'))
    .sort(([a], [b]) => a.localeCompare(b))
  if (candidates.length === 0) return { ok: false, issues: [{ code: 'zip-no-json' }] }
  const decoder = new TextDecoder('utf-8', { fatal: false })
  let lastIssues: SnippetIssue[] = []
  for (const [path, entry] of candidates) {
    let raw: Uint8Array
    try {
      raw = await entryBytes(entry)
    } catch {
      lastIssues = [{ code: 'zip-parse', detail: path.slice(0, 80) }]
      continue
    }
    if (raw.length > SNIPPET_BUNDLE_MAX) {
      lastIssues = [{ code: 'zip-size', detail: String(raw.length) }]
      continue
    }
    const parsed = parseSnippetsBundle(decoder.decode(raw))
    if (parsed.ok) return { ok: true, snippets: parsed.snippets, source: path }
    lastIssues = parsed.issues
  }
  return { ok: false, issues: lastIssues.length > 0 ? lastIssues : [{ code: 'zip-no-json' }] }
}
