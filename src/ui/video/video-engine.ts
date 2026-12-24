/**
 * **两种播放底座**：本机视频资产用原生 `<video>`，在线视频用站点播放页 `<webview>`。
 *
 * 共同只暴露「开 / 停 / 取时间 / 定位 / 销毁」；在线特有的登录、字幕、弹幕、倍速由
 * `VideoStage` 走 guest 执行，不把站点细节漏进本地引擎。
 */
import { t } from '../../core/infra/msg.ts'
import { videoPlayerUrl, type VideoLink } from '../../core/infra/video-link.ts'
import { MEDIA } from './video-guest.ts'

/** `<webview>` 里用到的那几件（渲染层没有 Electron 的类型） */
export interface VideoGuest extends HTMLElement {
  src: string
  reload(): void
  insertCSS(css: string): Promise<string>
  capturePage(): Promise<{ toPNG(): Uint8Array }>
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
}

export class OnlineEngine {
  readonly kind = 'online' as const
  readonly guest: VideoGuest
  readonly element: HTMLElement

  constructor(link: VideoLink, danmaku: () => boolean, failed: () => void) {
    const guest = document.createElement('webview') as unknown as VideoGuest
    guest.className = 'video-stage-guest'
    guest.style.opacity = '0'
    guest.addEventListener('did-fail-load', (event) => {
      const failure = event as Event & { isMainFrame: boolean; errorCode: number }
      if (failure.isMainFrame && failure.errorCode !== -3) failed()
    })
    guest.setAttribute('partition', 'persist:qua-video')
    guest.setAttribute('allowfullscreen', '')
    guest.setAttribute('src', videoPlayerUrl(link, danmaku()))
    this.guest = guest
    this.element = guest
  }

  start(_at?: number): void {}

  pause(): void {
    void this.guest.executeJavaScript(`${MEDIA}?.pause()`, true).catch(() => undefined)
  }

  async currentTime(): Promise<number | null> {
    const value = await this.guest.executeJavaScript(`${MEDIA}?.currentTime`, true).catch(() => null)
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  }

  async seek(at: number): Promise<void> {
    await this.guest
      .executeJavaScript(`{const v=${MEDIA};if(v)v.currentTime=${Number(at)}}`, true)
      .catch(() => undefined)
  }

  dispose(): void {}
}

export class AssetEngine {
  readonly kind = 'asset' as const
  readonly element: HTMLVideoElement
  private readonly url: string
  private readonly status: (text: string | null) => void
  private pendingAt: number | undefined
  private ready = false
  private disposed = false

  constructor(url: string, status: (text: string | null) => void) {
    this.url = url
    this.status = status
    const video = document.createElement('video')
    video.className = 'video-stage-video'
    video.controls = true
    video.playsInline = true
    video.preload = 'metadata'
    video.addEventListener(
      'loadedmetadata',
      () => {
        if (this.disposed) return
        this.ready = true
        this.status(null)
        if (this.pendingAt !== undefined) {
          video.currentTime = Math.max(0, this.pendingAt)
          this.pendingAt = undefined
        }
      },
      { once: true },
    )
    video.addEventListener('error', () => {
      if (!this.disposed) this.status(t('ui.player.unsupported'))
    })
    this.element = video
  }

  start(at?: number): void {
    if (at !== undefined && at > 0) this.pendingAt = at
    this.element.src = this.url
    // 用户是点了封面进来的：保留这一次用户手势的自动播放；被策略拦下就停在原生控件上。
    void this.element.play().catch(() => undefined)
  }

  pause(): void {
    this.element.pause()
  }

  async currentTime(): Promise<number | null> {
    if (!this.ready) return null
    const value = this.element.currentTime
    return Number.isFinite(value) ? value : null
  }

  async seek(at: number): Promise<void> {
    if (this.ready) this.element.currentTime = Math.max(0, at)
    else this.pendingAt = at
  }

  dispose(): void {
    this.disposed = true
    this.element.pause()
    this.element.removeAttribute('src')
    this.element.load()
  }
}

export type VideoEngine = OnlineEngine | AssetEngine
