/**
 * 内核协议在 JSON 传输（本机 socket / LAN HTTP）上的值编码。
 *
 * 本机 socket 与 HTTP 只有 JSON；协议里会出现 Map/Set/ArrayBuffer/
 * Uint8Array/undefined，直接 JSON 会静默丢类型。这里用带标签的 JSON 保形，
 * 只服务消息边界，业务层仍拿原始值。二进制资产走独立 HTTP 路由，不经这里。
 */
const TAG = '$qua'

/** 引擎自带的 base64（图片等大载荷快一个量级）；旧引擎没有就走下面的逐字节版本 */
type NativeBase64 = { toBase64?: () => string }
type NativeFromBase64 = { fromBase64?: (text: string) => Uint8Array }

function bytesToBase64(bytes: Uint8Array): string {
  const native = bytes as Uint8Array & NativeBase64
  if (typeof native.toBase64 === 'function') return native.toBase64()
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x4000) {
    const end = Math.min(i + 0x4000, bytes.length)
    let chunk = ''
    for (let j = i; j < end; j++) chunk += String.fromCharCode(bytes[j]!)
    binary += chunk
  }
  return btoa(binary)
}

function base64ToBytes(text: string): Uint8Array {
  const native = Uint8Array as unknown as NativeFromBase64
  if (typeof native.fromBase64 === 'function') return native.fromBase64(text)
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function encodeWire(value: unknown): unknown {
  if (value === null) return null
  if (value === undefined) return { [TAG]: 'u' }
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value
    return { [TAG]: 'n', v: String(value) }
  }
  if (typeof value === 'bigint') return { [TAG]: 'big', v: value.toString() }
  if (typeof value !== 'object') throw new TypeError('kernel wire: unsupported value')
  if (Array.isArray(value)) return value.map(encodeWire)
  if (value instanceof Date) return { [TAG]: 'd', v: value.toISOString() }
  if (value instanceof Map) {
    return { [TAG]: 'm', v: [...value.entries()].map(([k, v]) => [encodeWire(k), encodeWire(v)]) }
  }
  if (value instanceof Set) return { [TAG]: 's', v: [...value].map(encodeWire) }
  if (value instanceof ArrayBuffer) return { [TAG]: 'ab', v: bytesToBase64(new Uint8Array(value)) }
  if (ArrayBuffer.isView(value)) {
    return { [TAG]: 'u8', v: bytesToBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) }
  }
  if (!isPlainObject(value)) throw new TypeError('kernel wire: unsupported object')
  const record = value as Record<string, unknown>
  // 普通对象保持普通对象形状，只有撞标签键才走转义信封。
  // 每个值只许编码一次：这里多编一遍，嵌套 n 层就是 2^n 遍
  if (Object.prototype.hasOwnProperty.call(record, TAG)) {
    return { [TAG]: 'o', v: Object.entries(record).map(([k, v]) => [k, encodeWire(v)]) }
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(record)) out[k] = encodeWire(v)
  return out
}

export function decodeWire(value: unknown): unknown {
  if (value === null) return null
  if (typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(decodeWire)
  const record = value as Record<string, unknown>
  if (Object.prototype.hasOwnProperty.call(record, TAG) && Object.keys(record).every((k) => k === TAG || k === 'v')) {
    const tag = record[TAG]
    if (tag === 'u') return undefined
    if (tag === 'n') return Number(record.v)
    if (tag === 'big') return BigInt(String(record.v))
    if (tag === 'd') return new Date(String(record.v))
    if (tag === 'ab') {
      const bytes = base64ToBytes(String(record.v))
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    }
    if (tag === 'u8') return base64ToBytes(String(record.v))
    if (tag === 'm') {
      const out = new Map<unknown, unknown>()
      for (const pair of Array.isArray(record.v) ? record.v : []) {
        if (!Array.isArray(pair) || pair.length !== 2) continue
        out.set(decodeWire(pair[0]), decodeWire(pair[1]))
      }
      return out
    }
    if (tag === 's') return new Set((Array.isArray(record.v) ? record.v : []).map(decodeWire))
    if (tag === 'o') {
      const out: Record<string, unknown> = {}
      for (const pair of Array.isArray(record.v) ? record.v : []) {
        if (!Array.isArray(pair) || pair.length !== 2) continue
        out[String(pair[0])] = decodeWire(pair[1])
      }
      return out
    }
    throw new TypeError(`kernel wire: unknown tag ${String(tag)}`)
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(record)) out[k] = decodeWire(v)
  return out
}
