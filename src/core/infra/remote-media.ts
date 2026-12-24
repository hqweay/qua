/**
 * **远程媒体的地址判据**：站点视频页，或可直接播放的音频 URL。
 *
 * 视频站点与音频只是远程这一支的两种媒体能力；URL 只当引用，不建立资产行、
 * 不进同步/备份/GC。存储仍是 `_remote` 一个槽，能力从地址现推。
 */
import { parseVideoLink, type VideoLink, type VideoSite } from './video-link.ts'

export type RemoteMediaInfo =
  | { media: 'video'; site: VideoSite; link: VideoLink }
  | { media: 'audio' }

const AUDIO_EXT = /\.(?:mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac|weba)$/i

/** 直接音频 URL：只在 http(s) 且路径末段是音频扩展名时成立，查询串原样保留（播客直链常带签名）。 */
export function parseAudioUrl(raw: string): string | null {
  const value = raw.trim()
  if (!/^https?:\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return AUDIO_EXT.test(url.pathname) ? value : null
  } catch {
    return null
  }
}

/** 这个远程地址认成什么媒体；认不出 ⇒ `null`（普通网页链接不冒充可播媒体）。 */
export function remoteMediaOf(raw: string): RemoteMediaInfo | null {
  const value = raw.trim()
  if (value === '') return null
  const link = parseVideoLink(value)
  if (link !== null) return { media: 'video', site: link.site, link }
  return parseAudioUrl(value) === null ? null : { media: 'audio' }
}
