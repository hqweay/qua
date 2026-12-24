/**
 * **媒体播放引擎注册表**：每种引擎只实现同一套开/停/取时间/定位/销毁。
 *
 * 本地视频与音频共用 HTML 介质引擎（只是标签不同）；在线视频用站点播放页 `<webview>`。
 * 播放层壳（贴空位、mini/max、关闭、滚轮转发）只写一份，由 `MediaSource` 的能力选引擎。
 */
import { t } from '../../core/infra/msg.ts'
import { videoPlayerUrl, type VideoLink } from '../../core/infra/video-link.ts'
import { mediaCapabilitiesOf, type MediaEngineKind, type MediaSource } from '../../view/media-source.ts'
import { MEDIA } from './video-guest.ts'

/** `<webview>` 里用到的那几件（渲染层没有 Electron 的类型） */
export interface VideoGuest extends HTMLElement {
  src: string
  reload(): void
  insertCSS(css: string): Promise<string>
  capturePage(): Promise<{ toPNG(): Uint8Array }>
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
}

export interface MediaEngineHooks {
  danmaku: () => boolean
  failed: () => void
  status?: (text: string | null) => void
}

export interface MediaEngine {
  readonly kind: MediaEngineKind
  readonly element: HTMLElement
  start(at?: number): void
  pause(): void
  currentTime(): Promise<number | null>
  seek(at: number): Promise<void>
  dispose(): void
}

export interface WebviewMediaEngine extends MediaEngine {
  readonly kind: 'webview'
  readonly guest: VideoGuest
}

export interface HtmlMediaEngine extends MediaEngine {
  readonly kind: 'html-video' | 'html-audio'
  readonly media: HTMLVideoElement | HTMLAudioElement
}

function createHtmlMediaEngine(source: MediaSource, hooks: MediaEngineHooks): HtmlMediaEngine {
  if (source.kind === 'remote') throw new Error('remote media needs webview engine')
  const engine = mediaCapabilitiesOf(source).engine
  if (engine === 'webview') throw new Error('remote media needs webview engine')
  const audio = engine === 'html-audio'
  const media: HTMLVideoElement | HTMLAudioElement = audio
    ? document.createElement('audio')
    : document.createElement('video')
  media.className = audio ? 'media-stage-audio' : 'media-stage-video'
  media.controls = true
  media.preload = 'metadata'
  if (media instanceof HTMLVideoElement) media.playsInline = true
  let ready = false
  let disposed = false
  let pendingAt: number | undefined
  media.addEventListener(
    'loadedmetadata',
    () => {
      if (disposed) return
      ready = true
      hooks.status?.(null)
      if (pendingAt !== undefined) {
        media.currentTime = Math.max(0, pendingAt)
        pendingAt = undefined
      }
    },
    { once: true },
  )
  media.addEventListener('error', () => {
    if (!disposed) hooks.status?.(t('ui.player.unsupported'))
  })
  const url = source.url
  return {
    kind: engine,
    element: media,
    media,
    start(at?: number): void {
      if (at !== undefined && at > 0) pendingAt = at
      media.src = url
      // 用户是点了封面进来的：保留这一次用户手势的自动播放；被策略拦下就停在原生控件上。
      void media.play().catch(() => undefined)
    },
    pause(): void {
      media.pause()
    },
    async currentTime(): Promise<number | null> {
      if (!ready) return null
      const value = media.currentTime
      return Number.isFinite(value) ? value : null
    },
    async seek(at: number): Promise<void> {
      if (ready) media.currentTime = Math.max(0, at)
      else pendingAt = at
    },
    dispose(): void {
      disposed = true
      media.pause()
      media.removeAttribute('src')
      media.load()
    },
  }
}

function createWebviewMediaEngine(source: MediaSource, hooks: MediaEngineHooks): WebviewMediaEngine {
  if (source.kind !== 'remote') throw new Error('webview engine needs remote source')
  const link: VideoLink = source.link
  const guest = document.createElement('webview') as unknown as VideoGuest
  guest.className = 'media-stage-guest'
  guest.style.opacity = '0'
  guest.addEventListener('did-fail-load', (event) => {
    const failure = event as Event & { isMainFrame: boolean; errorCode: number }
    if (failure.isMainFrame && failure.errorCode !== -3) hooks.failed()
  })
  guest.setAttribute('partition', 'persist:qua-video')
  guest.setAttribute('allowfullscreen', '')
  guest.setAttribute('src', videoPlayerUrl(link, hooks.danmaku()))
  return {
    kind: 'webview',
    element: guest,
    guest,
    start(_at?: number): void {},
    pause(): void {
      void guest.executeJavaScript(`${MEDIA}?.pause()`, true).catch(() => undefined)
    },
    async currentTime(): Promise<number | null> {
      const value = await guest.executeJavaScript(`${MEDIA}?.currentTime`, true).catch(() => null)
      return typeof value === 'number' && Number.isFinite(value) ? value : null
    },
    async seek(at: number): Promise<void> {
      await guest
        .executeJavaScript(`{const v=${MEDIA};if(v)v.currentTime=${Number(at)}}`, true)
        .catch(() => undefined)
    },
    dispose(): void {},
  }
}

export type ActiveMediaEngine = HtmlMediaEngine | WebviewMediaEngine

const ENGINE_REGISTRY: Record<MediaEngineKind, (source: MediaSource, hooks: MediaEngineHooks) => ActiveMediaEngine> = {
  'html-video': createHtmlMediaEngine,
  'html-audio': createHtmlMediaEngine,
  webview: createWebviewMediaEngine,
}

export function createMediaEngine(source: MediaSource, hooks: MediaEngineHooks): ActiveMediaEngine {
  return ENGINE_REGISTRY[mediaCapabilitiesOf(source).engine](source, hooks)
}
