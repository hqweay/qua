/**
 * **粘贴到媒体输入框里的一段字是什么**（纯判据）：本地路径、在线视频/音频链接、
 * 还是别的网址/认不出的字。输入框与门面共用这一份，不各自猜。
 */
import { remoteMediaOf } from './remote-media.ts'
import { isHttpUrlAddress } from './url.ts'
import { isShortVideoLink } from './video-link.ts'

export type MediaInputKind =
  /** 认得出的远程媒体（站点视频页，含 B 站短链；或直接音频 URL） */
  | { kind: 'remote'; url: string }
  /** http(s) 网址，但不是当前支持的站点视频或直接音频 */
  | { kind: 'unsupported-url'; url: string }
  /** 本机文件路径（file:// 已解码成路径） */
  | { kind: 'local'; path: string }
  | { kind: 'invalid' }

function localPathOf(raw: string): string | null {
  if (/^file:\/\//i.test(raw)) {
    try {
      const url = new URL(raw)
      let path = decodeURIComponent(url.pathname)
      // file:///C:/… 在 Windows 上去掉 URL 的根斜杠
      if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1)
      return path === '' ? null : path
    } catch {
      return null
    }
  }
  if (
    raw.startsWith('/') ||
    /^[A-Za-z]:[\\/]/.test(raw) ||
    raw.startsWith('\\\\') ||
    raw.startsWith('./') ||
    raw.startsWith('../') ||
    raw.startsWith('~/')
  ) {
    return raw
  }
  return null
}

export function classifyMediaInput(raw: string): MediaInputKind {
  const value = raw.trim()
  if (value === '') return { kind: 'invalid' }
  const local = localPathOf(value)
  if (local !== null) return { kind: 'local', path: local }
  if (isHttpUrlAddress(value)) {
    if (remoteMediaOf(value) !== null || isShortVideoLink(value)) return { kind: 'remote', url: value }
    return { kind: 'unsupported-url', url: value }
  }
  return { kind: 'invalid' }
}
