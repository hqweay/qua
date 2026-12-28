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

/**
 * 普通网页／请求地址：完整的 `http(s)` URL，可带路径、查询串与片段。
 *
 * 与 `parseStrictHttpUrl` 分家：后者是「配置端点」判据（不收 query／fragment／userinfo／空白），
 * 回答「这个端点能不能当 base URL」；这里回答「这是不是一个能打开／能 fetch 的 http(s) 地址」——
 * `qua.fetch`、网页来源地址、媒体与链接识别都该走这一份；真正交给系统浏览器前再走
 * `checkExternalUrl` 的协议白名单与规范化，不要把端点的严格性错用到请求地址上。
 */
export function parseHttpUrl(s: string): URL | null {
  const t = s.trim()
  if (t === '' || /[\u0000-\u001f\u007f]/.test(t)) return null
  try {
    const u = new URL(t)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    if (u.hostname === '') return null
    return u
  } catch {
    return null
  }
}

/** 普通 http(s) 网页／请求地址判据；相对路径与非 http(s) 协议都拒绝 */
export function isHttpUrlAddress(s: string): boolean {
  return parseHttpUrl(s) !== null
}
