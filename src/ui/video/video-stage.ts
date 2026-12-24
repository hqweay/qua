/**
 * **视频播放层**：视频块在行里只留一个空位，真正的播放器住在这一层，贴着空位画。
 *
 * 为什么不放进行里：播放容器只要在 DOM 里挪一次就会整个重新加载，而打一个字就会重画那一行。
 * 放在固定的一层还顺带得到另外两件事：滚走了自动缩成角落的小窗，放大只是换个尺寸，播放都不断。
 *
 * 同一时刻只放一个：每个播放器是一个独立进程，开着几个很快就把内存吃光。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import {
  parseVideoLink,
  subtitleText,
  videoClock,
  videoPlayerUrl,
  videoPageUrl,
  type SubtitleLine,
  type VideoLink,
} from '../../core/infra/video-link.ts'
import { createIcon, type IconName } from '../../view/icons.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { MEDIA, mountSitePlayer, readSubtitles, setDanmaku, type SubtitleResult } from './video-guest.ts'

/** `<webview>` 里用到的那几件（渲染层没有 Electron 的类型） */
export interface VideoGuest extends HTMLElement {
  src: string
  reload(): void
  insertCSS(css: string): Promise<string>
  capturePage(): Promise<{ toPNG(): Uint8Array }>
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
}

export interface VideoStageDeps {
  source: (id: string) => string
  copy: (value: string) => void
  writeImage: (blob: Blob) => void
  editDescription: (id: string) => void
  setUrl: (id: string, url: string) => void
  remove: (id: string) => void
  failed: () => void
  danmaku: () => boolean
  setDanmaku: (on: boolean) => void
  login: (site: VideoLink['site']) => Promise<boolean>
  logout: (site: VideoLink['site']) => Promise<unknown>
  loggedIn: (site: VideoLink['site']) => Promise<boolean>
  /** 有没有配好的模型；没有就不摆「AI 总结」 */
  canSummarize: () => boolean
  /** 总结并写进这一块下面 */
  summarize: (blockId: string, transcript: string) => Promise<void>
  openExternal: (url: string) => void
}

const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]

type Mode = 'inline' | 'mini' | 'max'

export class VideoStage {
  private readonly deps: VideoStageDeps
  private root: HTMLElement | null = null
  private guest: VideoGuest | null = null
  private blockId = ''
  private url = ''
  private link: VideoLink | null = null
  private mode: Mode = 'inline'
  private frame = 0
  private bar: HTMLElement | null = null
  private panel: HTMLElement | null = null
  private subs: SubtitleResult | null = null
  private login = false
  private busy = false

  constructor(deps: VideoStageDeps) {
    this.deps = deps
  }

  playing(blockId: string): boolean {
    return this.root !== null && this.blockId === blockId
  }

  syncSource(): void {
    if (!this.guest) return
    const url = this.deps.source(this.blockId)
    if (url === this.url) return
    if (parseVideoLink(url)) this.play(this.blockId, url)
    else this.close()
  }

  play(blockId: string, url: string): void {
    const link = parseVideoLink(url)
    if (link === null) return
    if (this.playing(blockId) && this.url === url) return
    this.close()
    this.blockId = blockId
    this.url = url
    this.link = link
    this.mode = 'inline'
    const root = document.createElement('div')
    root.className = 'video-stage'
    root.dataset.site = link.site
    const screen = document.createElement('div')
    screen.className = 'video-stage-screen'
    const guest = document.createElement('webview') as unknown as VideoGuest
    guest.className = 'video-stage-guest'
    guest.style.opacity = '0'
    guest.addEventListener('did-fail-load', event => {
      const failure = event as Event & { isMainFrame: boolean; errorCode: number }
      if (failure.isMainFrame && failure.errorCode !== -3 && this.guest === guest) this.deps.failed()
    })
    guest.setAttribute('partition', 'persist:qua-video')
    guest.setAttribute('allowfullscreen', '')
    guest.setAttribute('src', videoPlayerUrl(link, this.deps.danmaku()))
    guest.addEventListener('dom-ready', () => void this.inspect(guest))
    guest.addEventListener('blur', () => {
      if (this.guest === guest) void this.syncRate()
    })
    screen.append(guest)
    this.bar = document.createElement('div')
    this.bar.className = 'video-stage-bar'
    this.panel = document.createElement('div')
    this.panel.className = 'video-stage-panel'
    this.panel.hidden = true
    root.append(this.bar, screen, this.panel)
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.mode === 'max') {
        e.stopPropagation()
        this.setMode('inline')
      }
    })
    this.root = root
    this.guest = guest
    document.body.append(root)
    this.paintBar()
    this.follow()
  }

  close(): void {
    cancelAnimationFrame(this.frame)
    this.root?.remove()
    this.root = null
    this.guest = null
    this.bar = null
    this.panel = null
    this.subs = null
    this.login = false
    this.link = null
    this.busy = false
    this.blockId = ''
  }

  /** 播放器就绪后问一次：有没有字幕、登录没有。没字幕就什么入口都不摆 */
  private async inspect(guest: VideoGuest): Promise<void> {
    const link = this.link
    if (link === null || this.guest !== guest) return
    try {
      await mountSitePlayer(guest, this.deps.danmaku())
    } catch {
      if (this.guest === guest) this.deps.failed()
      return
    }
    if (this.guest !== guest) return
    const login = await this.deps.loggedIn(link.site).catch(() => false)
    if (this.guest !== guest) return
    this.login = login
    this.paintBar()
    void this.syncRate()
    const subs = await readSubtitles(guest, link)
    if (this.guest !== guest) return
    this.subs = subs
    this.paintBar()
    this.paintPanel()
  }

  private setMode(mode: Mode): void {
    this.mode = mode
    this.paintBar()
    if (mode === 'max') {
      this.root!.tabIndex = -1
      this.root!.focus({ preventScroll: true })
    }
  }

  /** 每一帧对齐一次空位：滚动、折叠、分栏、窗口缩放都不用各自通知 */
  private follow(): void {
    const tick = (): void => {
      if (this.root === null) return
      this.place(this.root)
      this.frame = requestAnimationFrame(tick)
    }
    tick()
  }

  private place(root: HTMLElement): void {
    if (this.mode === 'max') return this.dock(root, 'max')
    const spot = this.mode === 'inline' ? visibleSlot(this.blockId) : null
    if (spot === null) return this.dock(root, 'mini')
    root.dataset.mode = 'inline'
    const { rect, clip } = spot
    root.style.left = CSS.px(rect.left).toString()
    root.style.top = CSS.px(rect.top).toString()
    root.style.width = CSS.px(rect.width).toString()
    root.style.height = CSS.px(rect.height).toString()
    const cut = (n: number): string => CSS.px(Math.max(0, n)).toString()
    root.style.clipPath = `inset(${cut(clip.top - rect.top)} ${cut(rect.right - clip.right)} ${cut(rect.bottom - clip.bottom)} ${cut(clip.left - rect.left)})`
  }

  private dock(root: HTMLElement, mode: 'mini' | 'max'): void {
    if (root.dataset.mode === mode) return
    root.dataset.mode = mode
    root.removeAttribute('style')
  }

  private editUrl(bar: HTMLElement): void {
    const form = document.createElement('form')
    const input = document.createElement('input')
    input.className = 'ui-field'
    input.setAttribute('aria-label', t('ui.video.editUrl'))
    input.value = this.url
    const finish = (): void => {
      form.remove()
      this.paintBar()
      void this.syncRate()
    }
    const accept = this.button('apply', 'ui.video.apply', 'check', () => form.requestSubmit())
    const cancel = this.button('cancel', 'ui.confirm.cancel', 'x', finish)
    form.append(input, accept, cancel)
    form.addEventListener('keydown', e => {
      e.stopPropagation()
      if (e.isComposing) return
      if (e.key === 'Escape') finish()
      if (e.key === 'Enter') {
        e.preventDefault()
        form.requestSubmit()
      }
    })
    form.addEventListener('submit', e => {
      e.preventDefault()
      const url = input.value.trim()
      if (url && url !== this.url) this.deps.setUrl(this.blockId, url)
      if (this.bar === bar) finish()
    })
    bar.replaceChildren(form)
    input.focus()
    input.select()
  }

  private async copyTime(link: VideoLink): Promise<void> {
    const guest = this.guest
    const time = await guest?.executeJavaScript(`${MEDIA}?.currentTime`).catch(() => null)
    if (!guest || guest !== this.guest) return
    if (typeof time !== 'number' || !Number.isFinite(time)) return this.deps.failed()
    this.deps.copy(videoPageUrl({ ...link, start: Math.floor(time) }))
  }

  private async capture(): Promise<void> {
    const guest = this.guest
    if (!guest) return
    try {
      const image = await guest.capturePage()
      if (guest !== this.guest) return
      const bytes = new Uint8Array(image.toPNG())
      if (!bytes.length) return this.deps.failed()
      this.deps.writeImage(new Blob([bytes], { type: 'image/png' }))
    } catch {
      if (guest === this.guest) this.deps.failed()
    }
  }

  private speedControl(): HTMLSelectElement {
    const label = t('ui.video.speed')
    const select = pickOne({
      className: 'video-stage-btn video-stage-speed',
      ariaLabel: label,
      options: RATES.map(rate => ({ value: String(rate), label: rate + '×' })),
      value: '1',
      onChange: value => void this.syncRate(Number(value)),
    })
    select.dataset.tip = label
    select.addEventListener('pointerenter', () => void this.syncRate())
    return select
  }

  private async syncRate(rate?: number): Promise<void> {
    const guest = this.guest
    const select = this.bar?.querySelector('select')
    if (!guest || !select) return
    const change = rate !== undefined && RATES.includes(rate)
    const code = change ? 'v.playbackRate=' + String(rate) + ';' : ''
    try {
      const actual = await guest.executeJavaScript(
        `(()=>{const v=${MEDIA};if(!v)return null;${code}return v.playbackRate})()`, true,
      )
      if (!select.isConnected || guest !== this.guest) return
      if (typeof actual === 'number' && Number.isFinite(actual)) {
        if (!Array.from(select.options).some(o => o.value === String(actual))) select.add(new Option(actual + '×', String(actual)))
        select.value = String(actual)
        if (change && actual !== rate) this.deps.failed()
      } else if (change) this.deps.failed()
    } catch {
      if (change && guest === this.guest) this.deps.failed()
    }
  }

  private paintBar(): void {
    const bar = this.bar
    const link = this.link
    if (!bar || !link || bar.querySelector('form')) return
    const speed = bar.querySelector('select') ?? this.speedControl()
    const left = document.createElement('span')
    left.className = 'video-stage-tools'
    const right = document.createElement('span')
    right.className = 'video-stage-tools'

    left.append(
      this.button('account', this.login ? 'ui.video.logout' : this.subs?.needLogin ? 'ui.video.loginForSubs' : 'ui.video.loginHint',
        this.login ? 'lock' : 'info', () => void this.account(link, !this.login)),
      this.button('description', 'ui.video.description', 'align-left', () => {
        this.back()
        this.deps.editDescription(this.blockId)
      }),
      this.button('edit', 'ui.video.editUrl', 'pencil', () => this.editUrl(bar)),
      this.button('external', 'ui.video.openExternal', 'external-link', () => this.deps.openExternal(this.url)),
      this.button('copy', 'ui.video.copyUrl', 'copy', () => this.deps.copy(this.url)),
      this.button('timestamp', 'ui.video.timestamp', 'flag', () => void this.copyTime(link)),
      this.button('capture', 'ui.video.capture', 'scan', () => void this.capture()),
      speed,
    )
    if (link.site === 'bilibili') {
      const on = this.deps.danmaku()
      left.append(
        this.button('danmaku', on ? 'ui.video.danmakuOff' : 'ui.video.danmakuOn', 'message-square', () => {
          this.deps.setDanmaku(!on)
          if (this.guest) void setDanmaku(this.guest, !on)
          this.paintBar()
        }, on),
      )
    }
    const lines = this.subs?.lines ?? []
    if (lines.length > 0) {
      left.append(
        this.button('subs', 'ui.video.subtitles', 'list', () => {
          this.panel!.hidden = !this.panel!.hidden
          this.paintBar()
        }, this.panel?.hidden === false),
      )
      if (this.deps.canSummarize()) {
        const go = this.button('summary', this.busy ? 'ui.video.summarizing' : 'ui.video.summarize', 'sparkles', () => void this.summarize(lines))
        go.disabled = this.busy
        left.append(go)
      }
    }
    if (this.mode === 'inline') right.append(this.button('mini', 'ui.video.mini', 'minimize-2', () => this.setMode('mini')))
    else right.append(this.button('back', 'ui.video.back', 'arrow-left', () => this.back()))
    if (this.mode !== 'max') right.append(this.button('max', 'ui.video.max', 'maximize-2', () => this.setMode('max')))
    right.append(this.button('delete', 'ui.confirm.delete', 'trash', () => {
      if (this.mode === 'max') this.setMode('inline')
      this.deps.remove(this.blockId)
    }))
    right.append(this.button('close', 'ui.video.close', 'x', () => this.close()))
    bar.replaceChildren(left, right)
  }

  /** 回到笔记里：那一行可能已经滚走了，先滚回来 */
  private back(): void {
    this.setMode('inline')
    slotsOf(this.blockId)[0]?.scrollIntoView({ block: 'center' })
  }

  private async account(link: VideoLink, on: boolean): Promise<void> {
    const guest = this.guest
    const login = on ? await this.deps.login(link.site) : await this.deps.logout(link.site).then(() => false)
    if (this.guest !== guest || guest === null || login === this.login) return
    this.login = login
    // 换了身份要重新载入，清晰度和字幕才会变
    this.subs = null
    this.paintPanel()
    const at = await guest.executeJavaScript(`${MEDIA}?.currentTime`).catch(() => null)
    if (this.guest !== guest) return
    const start = typeof at === 'number' && Number.isFinite(at) ? Math.floor(at) : link.start
    const url = videoPlayerUrl({ ...link, start }, this.deps.danmaku())
    guest.style.opacity = '0'
    if (guest.src === url) guest.reload()
    else guest.src = url
    this.paintBar()
  }

  private paintPanel(): void {
    const panel = this.panel
    if (panel === null) return
    const lines = this.subs?.lines ?? []
    if (lines.length === 0) panel.hidden = true
    panel.replaceChildren(
      ...lines.map((l) => {
        const row = document.createElement('button')
        row.type = 'button'
        row.className = 'video-stage-line'
        const at = document.createElement('span')
        at.className = 'video-stage-at'
        at.textContent = videoClock(l.at)
        const text = document.createElement('span')
        text.textContent = l.text
        row.append(at, text)
        row.addEventListener('click', () => {
          void this.guest?.executeJavaScript(`{const v=${MEDIA};if(v)v.currentTime=${l.at}}`, true)
        })
        return row
      }),
    )
  }

  private async summarize(lines: readonly SubtitleLine[]): Promise<void> {
    const guest = this.guest
    this.busy = true
    this.paintBar()
    try {
      await this.deps.summarize(this.blockId, subtitleText(lines))
    } finally {
      if (this.guest === guest) {
        this.busy = false
        this.paintBar()
      }
    }
  }

  private button(id: string, label: MsgId, icon: IconName, run: () => void, on = false): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'video-stage-btn'
    b.dataset.video = id
    b.dataset.tip = t(label)
    b.setAttribute('aria-label', t(label))
    if (on) b.dataset.on = '1'
    b.append(createIcon(icon, 'sm'))
    b.addEventListener('click', run)
    return b
  }
}

function slotsOf(blockId: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-video-slot="${blockId}"]`)]
}

/** 看得见一半以上的那个空位；没有 ⇒ `null`（该缩成小窗了） */
function visibleSlot(blockId: string): { rect: DOMRect; clip: DOMRect } | null {
  for (const slot of slotsOf(blockId)) {
    const rect = slot.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue
    let box = slot.parentElement
    while (box !== null && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    const clip = (box ?? document.documentElement).getBoundingClientRect()
    const seen = Math.min(rect.bottom, clip.bottom, window.innerHeight) - Math.max(rect.top, clip.top, 0)
    if (seen >= rect.height / 2) return { rect, clip }
  }
  return null
}
