/**
 * **网站视频的地址**（纯判据）：认得出是哪一家的哪一个视频，算得出播放页与网页。
 *
 * 块里只存网页地址（`_remote`）：它是用户贴的那个东西，导出、复制、换播放器都还用得上；
 * 播放页地址每次现算。
 */
export type VideoSite = 'bilibili' | 'youtube'

export interface VideoLink {
  site: VideoSite
  /** B 站：`BV…` 或 `av…`；YouTube：11 位编号 */
  id: string
  /** B 站分 P，从 1 起 */
  page: number
  /** 从第几秒开始 */
  start: number
}

const YOUTUBE_ID = /^[\w-]{11}$/

/** 认不出 ⇒ `null`（普通链接就还是链接） */
export function parseVideoLink(raw: string): VideoLink | null {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.replace(/^(www|m)\./, '')
  const start = secondsOf(url.searchParams.get('t') ?? url.searchParams.get('start'))
  if (host === 'bilibili.com') {
    const id = /^\/video\/(BV[0-9A-Za-z]{10}|av\d+)/i.exec(url.pathname)?.[1]
    if (id === undefined) return null
    const page = Number(url.searchParams.get('p') ?? 1)
    return { site: 'bilibili', id, page: Number.isInteger(page) && page > 0 ? page : 1, start }
  }
  const parts = url.pathname.split('/').filter((p) => p !== '')
  let id: string | null | undefined
  if (host === 'youtu.be') id = parts[0]
  else if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
    id = parts[0] === 'watch' ? url.searchParams.get('v') : ['shorts', 'live', 'embed'].includes(parts[0] ?? '') ? parts[1] : null
  }
  return id && YOUTUBE_ID.test(id) ? { site: 'youtube', id, page: 1, start } : null
}

/** B 站 App 分享出来的短链：要先问一次网络才知道是哪个视频 */
export function isShortVideoLink(raw: string): boolean {
  return /^https?:\/\/(b23\.tv|bili2233\.cn)\/\w+/i.test(raw.trim())
}

/** `90`／`90s`／`1h2m3s` → 秒 */
function secondsOf(raw: string | null): number {
  if (raw === null) return 0
  if (/^\d+(\.\d+)?s?$/.test(raw)) return Math.floor(parseFloat(raw))
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw)
  return m === null ? 0 : Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)
}

/** 存进块里的地址：去掉分享参数（里面有来源和设备标记） */
export function videoPageUrl(v: VideoLink): string {
  const q = new URLSearchParams()
  if (v.site === 'youtube') q.set('v', v.id)
  if (v.page > 1) q.set('p', String(v.page))
  if (v.start > 0) q.set('t', String(v.start))
  const tail = q.size > 0 ? `?${q.toString()}` : ''
  return v.site === 'youtube' ? `https://www.youtube.com/watch${tail}` : `https://www.bilibili.com/video/${v.id}${tail}`
}

// 详情页才有站点完整的画质菜单。附加的播放参数不写回块，也不带进复制链接。
export function videoPlayerUrl(v: VideoLink, danmaku: boolean): string {
  const url = new URL(videoPageUrl(v))
  url.searchParams.set('autoplay', '1')
  if (v.site === 'bilibili') url.searchParams.set('danmaku', danmaku ? '1' : '0')
  return url.href
}

export function isVideoPlayerPage(raw: string): boolean {
  const video = parseVideoLink(raw)
  if (!video) return false
  const url = new URL(raw)
  if (url.username || url.password) return false
  const expected = new URL(videoPageUrl(video))
  return url.origin === expected.origin && url.pathname.replace(/\/$/, '') === expected.pathname
}

export interface SubtitleLine {
  /** 秒 */
  at: number
  text: string
}

/** 秒 → `3:07`／`1:02:03` */
export function videoClock(at: number): string {
  const s = Math.max(0, Math.floor(at))
  const mm = Math.floor(s / 60) % 60
  const ss = String(s % 60).padStart(2, '0')
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`
}

/** 发给模型的字幕：每行带时刻；太长就均匀抽行，保住头尾，不是砍掉后半段 */
export function subtitleText(lines: readonly SubtitleLine[], maxChars = 48_000): string {
  const all = lines.map((l) => `[${videoClock(l.at)}] ${l.text}`)
  const total = all.reduce((n, l) => n + l.length + 1, 0)
  if (total <= maxChars) return all.join('\n')
  const step = total / maxChars
  const out: string[] = []
  for (let i = 0; Math.floor(i) < all.length; i += step) out.push(all[Math.floor(i)]!)
  return out.join('\n').slice(0, maxChars)
}
