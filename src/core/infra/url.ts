/**
 * 严格解析 `http(s)://host[:port][/path]` 端点（纯 URL；调用方负责 trim/长度/端点归一）。
 *
 * ⚠️ 必须挡住 `new URL` 的宽容解析：它会把 `https://a b` 里的空格编码成 `%20`
 * 然后告诉你这是个合法 URL。地址只能是纯端点：拒绝 userinfo、query、fragment
 * 与控制字符，也不收反斜杠（WHATWG 会把它悄悄归一成路径）。
 */
export function parseStrictHttpUrl(s: string): URL | null {
  if (s === '' || /[\s\u0000-\u001f\u007f\\]/.test(s)) return null
  if (s.includes('?') || s.includes('#')) return null
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) return null
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (u.username !== '' || u.password !== '') return null
    if (u.search !== '' || u.hash !== '') return null
    const authority = s.slice(s.indexOf('://') + 3).split('/', 1)[0] ?? ''
    if (authority === '' || authority.includes('@') || authority.endsWith(':')) return null
    return u
  } catch {
    return null
  }
}

/** `http(s)://host[:port][/path]` 的**整段**判据（不接受 userinfo、query、fragment） */
export function isHttpUrl(s: string): boolean {
  return parseStrictHttpUrl(s) !== null
}
