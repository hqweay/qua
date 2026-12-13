/**
 * **视频播放面**：块 tab 的第三个面。播放器住在稳定的面里，不在行身体里——
 * 长文档换窗/重画不会把播放实例换掉；未来时刻笔记也回跳到这里。
 *
 * 播放底座用原生 `<video controls>`：全屏、画中画、音量、进度都由平台给。
 * 产品只加「回大纲」与标题；行里的视频卡负责进入这一面。
 */
import { t } from '../../core/infra/msg.ts'
import { createIcon } from '../../view/icons.ts'

export interface PlayerFaceDeps {
  title: (blockId: string) => string
  /** 视频来源地址与 MIME；不可用 ⇒ `null`（给一句实话，不摆空面） */
  video: (blockId: string) => { url: string; mime: string } | null
  /**
   * 把当前时刻记成一条笔记（装配层插入并落焦）。
   * 没有宿主（静态面／测试）就整颗按钮不画——按钮的存在即能力。
   */
  onCaptureNote?: (blockId: string, at: number) => void
  /** 在右槽打开这一块的笔记列（与阅读面的书卡同一个入口语义）；没宿主就不画 */
  onOpenInDock?: (blockId: string) => void
  onExit: () => void
}

export class PlayerFace {
  readonly root: HTMLElement
  private readonly video: HTMLVideoElement
  private pendingAt: number | undefined
  private disposed = false

  constructor(
    deps: PlayerFaceDeps,
    blockId: string,
    at?: number,
  ) {
    this.pendingAt = at

    const root = document.createElement('div')
    root.className = 'reader-face player-face'

    const bar = document.createElement('div')
    bar.className = 'reader-bar'
    const back = document.createElement('button')
    back.type = 'button'
    back.className = 'reader-back'
    back.title = t('ui.player.backToOutline')
    back.setAttribute('aria-label', t('ui.player.backToOutline'))
    back.appendChild(createIcon('arrow-left', 'sm'))
    const backText = document.createElement('span')
    backText.textContent = t('ui.player.outline')
    back.appendChild(backText)
    back.addEventListener('click', () => deps.onExit())
    const title = document.createElement('span')
    title.className = 'reader-title ui-ellipsis ui-ellipsis-grow'
    title.textContent = deps.title(blockId)
    bar.append(back, title)

    const stage = document.createElement('div')
    stage.className = 'player-stage'
    const video = document.createElement('video')
    video.className = 'player-video'
    video.controls = true
    video.playsInline = true
    video.preload = 'metadata'
    this.video = video

    const status = document.createElement('div')
    status.className = 'reader-status player-status'
    status.textContent = t('ui.player.loading')

    if (deps.onCaptureNote) {
      const capture = document.createElement('button')
      capture.type = 'button'
      capture.className = 'player-note'
      capture.title = t('ui.player.captureNoteTip')
      capture.setAttribute('aria-label', t('ui.player.captureNoteTip'))
      capture.appendChild(createIcon('notebook-pen', 'sm'))
      const captureText = document.createElement('span')
      captureText.textContent = t('ui.player.captureNote')
      capture.appendChild(captureText)
      capture.addEventListener('click', () => {
        // 先停再记：笔记是站在这一刻写的，视频在背后继续跑会把人带走
        video.pause()
        deps.onCaptureNote?.(blockId, video.currentTime)
      })
      bar.append(capture)
    }

    /**
     * 「在右槽打开」与阅读面同一条落点：抬头工具的最右一格。
     * 记一笔是**在这一面做**的动作，开槽是**换到另一列看**——后者贴着窗口边缘，
     * 扫视时两面的这颗键在同一个像素位置。
     */
    if (deps.onOpenInDock) {
      const dock = document.createElement('button')
      dock.type = 'button'
      dock.className = 'reader-tool'
      dock.dataset.tip = t('ui.player.dockTip')
      dock.setAttribute('aria-label', t('ui.player.dockTip'))
      dock.appendChild(createIcon('panel-right-open', 'sm'))
      // 只开笔记列，不暂停、不建笔记：看片和写字可以并行
      dock.addEventListener('click', () => deps.onOpenInDock?.(blockId))
      bar.append(dock)
    }

    stage.append(video, status)
    root.append(bar, stage)
    this.root = root

    video.addEventListener('loadedmetadata', () => {
      status.hidden = true
      if (this.pendingAt !== undefined) {
        const at = this.pendingAt
        this.pendingAt = undefined
        video.currentTime = Math.max(0, at)
      }
    })
    video.addEventListener('error', () => {
      status.hidden = false
      status.textContent = t('ui.player.unsupported')
    })

    const source = deps.video(blockId)
    if (!source) {
      status.textContent = t('ui.player.noSource')
      video.hidden = true
      return
    }
    video.src = source.url
  }

  mount(host: HTMLElement): void {
    host.replaceChildren(this.root)
    // 用户是点了播放卡进来的：允许一次自动播放；被策略拦下就停在原生控件上。
    void this.video.play().catch(() => undefined)
  }

  goTo(at: number): void {
    if (this.disposed || !Number.isFinite(at) || at < 0) return
    if (this.video.readyState >= 1) this.video.currentTime = at
    else this.pendingAt = at
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.video.pause()
    this.video.removeAttribute('src')
    this.video.load()
    this.root.remove()
  }
}
