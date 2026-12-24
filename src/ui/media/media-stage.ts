/**
 * **媒体播放层**：媒体块在行里只留一个封面空位，真正的播放器住在这一层，贴着空位画。
 *
 * 为什么不放进行里：播放容器只要在 DOM 里挪一次就会整个重新加载，而打一个字就会重画那一行。
 * 放在固定的一层还顺带得到另外两件事：滚走了自动缩成角落的小窗，放大只是换个尺寸，播放都不断。
 *
 * 同一时刻只放一个：每个在线播放器是一个独立进程，开着几个很快就把内存吃光。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import {
  subtitleText,
  videoClock,
  videoPlayerUrl,
  videoPageUrl,
  type SubtitleLine,
  type VideoLink,
} from '../../core/infra/video-link.ts'
import { createIcon, type IconName } from '../../view/icons.ts'
import { mediaCapabilitiesOf, mediaSourceKeyOf, type MediaSource } from '../../view/media-source.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { MEDIA, mountSitePlayer, readSubtitles, setDanmaku, type SubtitleResult } from './video-guest.ts'
import { createMediaEngine, type ActiveMediaEngine, type WebviewMediaEngine } from './media-engine.ts'

export interface MediaStageDeps {
  /** 此刻这一块可播的来源：本地资产/外部文件/远程媒体页；没有 ⇒ null */
  source: (id: string) => MediaSource | null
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
  /** 本机视频的当前时刻记成子块（`_cite.locator.video{at}`） */
  captureNote: (blockId: string, at: number) => void
  /** 在右槽打开这一块的笔记列 */
  openInDock: (blockId: string) => void
}

const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]

type Mode = 'inline' | 'mini' | 'max'

export class MediaStage {
  private readonly deps: MediaStageDeps
  private root: HTMLElement | null = null
  private engine: ActiveMediaEngine | null = null
  private source: MediaSource | null = null
  private sourceKey = ''
  private blockId = ''
  private mode: Mode = 'inline'
  private frame = 0
  private token = 0
  private bar: HTMLElement | null = null
  private panel: HTMLElement | null = null
  private statusEl: HTMLElement | null = null
  private subs: SubtitleResult | null = null
  private login = false
  private busy = false
  private pendingAt: number | undefined
  private scrollTarget: HTMLElement | null = null

  constructor(deps: MediaStageDeps) {
    this.deps = deps
  }

  playing(blockId: string): boolean {
    return this.root !== null && this.blockId === blockId
  }

  /** 正在播放的块 id；没有 ⇒ 空串（Esc 与 close 判据） */
  openBlockId(): string {
    return this.root === null ? '' : this.blockId
  }

  private get webview(): WebviewMediaEngine | null {
    return this.engine?.kind === 'webview' ? this.engine : null
  }

  private get link(): VideoLink | null {
    return this.source?.kind === 'remote' && this.source.media === 'video' ? this.source.link : null
  }

  /** 块或来源变了：同一个来源不动；换了来源重挂；没了/不可播就收掉 */
  syncSource(): void {
    if (this.root === null || this.source === null) return
    const next = this.deps.source(this.blockId)
    if (next === null) {
      this.close()
      return
    }
    if (mediaSourceKeyOf(next) === this.sourceKey) return
    this.open(this.blockId)
  }

  open(blockId: string, at?: number): boolean {
    const source = this.deps.source(blockId)
    if (source === null) {
      if (this.blockId === blockId) this.close()
      return false
    }
    const key = mediaSourceKeyOf(source)
    if (this.root !== null && this.blockId === blockId && this.sourceKey === key) {
      if (at !== undefined) void this.engine?.seek(at)
      return true
    }
    this.close()
    const token = ++this.token
    this.blockId = blockId
    this.source = source
    this.sourceKey = key
    this.mode = 'inline'
    this.pendingAt = source.kind === 'remote' ? at : undefined
    const caps = mediaCapabilitiesOf(source)
    const root = document.createElement('div')
    root.className = 'media-stage'
    root.dataset.source = source.kind
    if (source.kind === 'remote' && source.media === 'video') root.dataset.site = source.site
    const screen = document.createElement('div')
    screen.className = 'media-stage-screen'
    this.bar = document.createElement('div')
    this.bar.className = 'media-stage-bar'
    this.panel = document.createElement('div')
    this.panel.className = 'media-stage-panel'
    this.panel.hidden = true
    let engine: ActiveMediaEngine
    if (caps.engine === 'webview') {
      const webview = createMediaEngine(source, {
        danmaku: this.deps.danmaku,
        failed: () => {
          if (this.token === token) this.deps.failed()
        },
      }) as WebviewMediaEngine
      webview.guest.addEventListener('dom-ready', () => {
        if (this.token === token && this.engine === webview) {
          const link = this.link
          if (link !== null) void this.inspect(webview, link)
        }
      })
      webview.guest.addEventListener('blur', () => {
        if (this.token === token && this.engine === webview) void this.syncRate()
      })
      webview.guest.addEventListener('ipc-message', (event) => {
        if (this.token !== token || this.engine !== webview) return
        const message = event as Event & { channel?: string; args?: unknown[] }
        if (message.channel !== 'video-wheel') return
        const payload = message.args?.[0] as { dx?: unknown; dy?: unknown } | undefined
        const dx = typeof payload?.dx === 'number' && Number.isFinite(payload.dx) ? payload.dx : 0
        const dy = typeof payload?.dy === 'number' && Number.isFinite(payload.dy) ? payload.dy : 0
        this.scrollByWheel(dx, dy)
      })
      screen.append(webview.element)
      engine = webview
    } else {
      const statusEl = document.createElement('div')
      statusEl.className = 'media-stage-status'
      statusEl.textContent = t('ui.player.loading')
      this.statusEl = statusEl
      engine = createMediaEngine(source, {
        danmaku: this.deps.danmaku,
        failed: () => {
          if (this.token === token) this.deps.failed()
        },
        status: (text) => {
          if (this.token === token) this.setStatus(text)
        },
      })
      screen.append(engine.element, statusEl)
    }
    root.append(this.bar, screen, this.panel)
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.mode === 'max') {
        e.stopPropagation()
        this.setMode('inline')
      }
    })
    root.addEventListener('wheel', (e) => this.onWheel(e), { passive: false })
    this.root = root
    this.engine = engine
    document.body.append(root)
    this.scrollTarget = scrollerOf(blockId, null)
    engine.start(at)
    this.paintBar()
    this.follow()
    return true
  }

  close(): boolean {
    const had = this.root !== null
    this.token++
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.engine?.dispose()
    this.root?.remove()
    this.root = null
    this.engine = null
    this.source = null
    this.sourceKey = ''
    this.blockId = ''
    this.bar = null
    this.panel = null
    this.statusEl = null
    this.subs = null
    this.login = false
    this.busy = false
    this.pendingAt = undefined
    this.scrollTarget = null
    return had
  }

  private onWheel(event: WheelEvent): void {
    if (event.defaultPrevented || event.ctrlKey) return
    const target = event.target instanceof Element ? event.target : null
    const panel = target?.closest<HTMLElement>('.media-stage-panel') ?? null
    const pageHeight = this.scrollTarget?.clientHeight ?? window.innerHeight
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pageHeight : 1
    let dx = event.deltaX * scale
    let dy = event.deltaY * scale
    if (event.shiftKey && dx === 0) {
      dx = dy
      dy = 0
    }
    if (dx === 0 && dy === 0) return
    if (panel !== null && panelCanScroll(panel, dy)) return
    if (this.scrollByWheel(dx, dy)) event.preventDefault()
  }

  /** 播放层盖在行上时不吞滚轮：把增量交给这一行所在的滚动区 */
  private scrollByWheel(dx: number, dy: number): boolean {
    if (dx === 0 && dy === 0) return false
    const scroller = scrollerOf(this.blockId, this.scrollTarget)
    if (scroller === null || scroller.clientHeight === 0) return false
    this.scrollTarget = scroller
    scroller.scrollBy({ left: dx, top: dy })
    return true
  }

  private setStatus(text: string | null): void {
    const el = this.statusEl
    if (!el) return
    if (text === null) {
      el.hidden = true
      return
    }
    el.hidden = false
    el.textContent = text
  }

  /** 播放器就绪后问一次：有没有字幕、登录没有。没字幕就什么入口都不摆 */
  private async inspect(webview: WebviewMediaEngine, link: VideoLink): Promise<void> {
    if (this.engine !== webview) return
    try {
      await mountSitePlayer(webview.guest, this.deps.danmaku())
    } catch {
      if (this.engine === webview) this.deps.failed()
      return
    }
    if (this.engine !== webview) return
    const login = await this.deps.loggedIn(link.site).catch(() => false)
    if (this.engine !== webview) return
    this.login = login
    this.paintBar()
    if (this.pendingAt !== undefined) {
      const at = this.pendingAt
      this.pendingAt = undefined
      void webview.seek(at)
    }
    void this.syncRate()
    const subs = await readSubtitles(webview.guest, link)
    if (this.engine !== webview) return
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
    const { rect, clip, scroller } = spot
    if (scroller !== null) this.scrollTarget = scroller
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
    const current = this.source?.kind === 'remote' ? this.source.url : ''
    const form = document.createElement('form')
    const input = document.createElement('input')
    input.className = 'ui-field'
    input.setAttribute('aria-label', t('ui.video.editUrl'))
    input.value = current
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
      if (url && url !== current) this.deps.setUrl(this.blockId, url)
      if (this.bar === bar) finish()
    })
    bar.replaceChildren(form)
    input.focus()
    input.select()
  }

  private async copyTime(link: VideoLink): Promise<void> {
    const webview = this.webview
    if (!webview) return
    const time = await webview.currentTime()
    if (this.engine !== webview) return
    if (time === null) return this.deps.failed()
    this.deps.copy(videoPageUrl({ ...link, start: Math.floor(time) }))
  }

  private async capture(): Promise<void> {
    const webview = this.webview
    if (!webview) return
    try {
      const image = await webview.guest.capturePage()
      if (this.engine !== webview) return
      const bytes = new Uint8Array(image.toPNG())
      if (!bytes.length) return this.deps.failed()
      this.deps.writeImage(new Blob([bytes], { type: 'image/png' }))
    } catch {
      if (this.engine === webview) this.deps.failed()
    }
  }

  private speedControl(): HTMLSelectElement {
    const label = t('ui.video.speed')
    const select = pickOne({
      className: 'media-stage-btn media-stage-speed',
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
    const webview = this.webview
    const select = this.bar?.querySelector('select')
    if (!webview || !select) return
    const change = rate !== undefined && RATES.includes(rate)
    const code = change ? 'v.playbackRate=' + String(rate) + ';' : ''
    try {
      const actual = await webview.guest.executeJavaScript(
        `(()=>{const v=${MEDIA};if(!v)return null;${code}return v.playbackRate})()`, true,
      )
      if (!select.isConnected || this.engine !== webview) return
      if (typeof actual === 'number' && Number.isFinite(actual)) {
        if (!Array.from(select.options).some(o => o.value === String(actual))) select.add(new Option(actual + '×', String(actual)))
        select.value = String(actual)
        if (change && actual !== rate) this.deps.failed()
      } else if (change) this.deps.failed()
    } catch {
      if (change && this.engine === webview) this.deps.failed()
    }
  }

  private paintBar(): void {
    const bar = this.bar
    const source = this.source
    if (!bar || !source || bar.querySelector('form')) return
    const caps = mediaCapabilitiesOf(source)
    const left = document.createElement('span')
    left.className = 'media-stage-tools'
    const right = document.createElement('span')
    right.className = 'media-stage-tools'

    if (caps.site && source.kind === 'remote' && source.media === 'video') {
      const link = source.link
      const speed = bar.querySelector('select') ?? this.speedControl()
      left.append(
        this.button('account', this.login ? 'ui.video.logout' : this.subs?.needLogin ? 'ui.video.loginForSubs' : 'ui.video.loginHint',
          this.login ? 'lock' : 'info', () => void this.account(link, !this.login)),
        this.button('description', 'ui.video.description', 'align-left', () => {
          this.back()
          this.deps.editDescription(this.blockId)
        }),
        this.button('edit', 'ui.video.editUrl', 'pencil', () => this.editUrl(bar)),
        this.button('external', 'ui.video.openExternal', 'external-link', () => this.deps.openExternal(source.url)),
        this.button('copy', 'ui.video.copyUrl', 'copy', () => this.deps.copy(source.url)),
        this.button('timestamp', 'ui.video.timestamp', 'flag', () => void this.copyTime(link)),
        this.button('capture', 'ui.video.capture', 'scan', () => void this.capture()),
        speed,
      )
      if (link.site === 'bilibili') {
        const on = this.deps.danmaku()
        left.append(
          this.button('danmaku', on ? 'ui.video.danmakuOff' : 'ui.video.danmakuOn', 'message-square', () => {
            this.deps.setDanmaku(!on)
            if (this.webview) void setDanmaku(this.webview.guest, !on)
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
    } else if (source.kind === 'remote') {
      left.append(
        this.button('edit', 'ui.video.editUrl', 'pencil', () => this.editUrl(bar)),
        this.button('external', 'ui.video.openExternal', 'external-link', () => this.deps.openExternal(source.url)),
      )
    } else if (caps.timeNote) {
      left.append(
        this.button('description', 'ui.video.description', 'align-left', () => {
          this.back()
          this.deps.editDescription(this.blockId)
        }),
        this.button('note', 'ui.player.captureNote', 'notebook-pen', () => void this.captureNote(), false, 'ui.player.captureNoteTip'),
        this.button('dock', 'ui.player.dockTip', 'panel-right-open', () => this.deps.openInDock(this.blockId)),
      )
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

  private async captureNote(): Promise<void> {
    const engine = this.engine
    if (!engine || engine.kind === 'webview') return
    engine.pause()
    const at = await engine.currentTime()
    if (this.engine !== engine || at === null) return
    this.deps.captureNote(this.blockId, Math.floor(at))
  }

  private async account(link: VideoLink, on: boolean): Promise<void> {
    const webview = this.webview
    if (!webview) return
    const login = on ? await this.deps.login(link.site) : await this.deps.logout(link.site).then(() => false)
    if (this.engine !== webview || login === this.login) return
    this.login = login
    // 换了身份要重新载入，清晰度和字幕才会变
    this.subs = null
    this.paintPanel()
    const at = await webview.currentTime()
    if (this.engine !== webview) return
    const start = at !== null ? Math.floor(at) : link.start
    const url = videoPlayerUrl({ ...link, start }, this.deps.danmaku())
    webview.guest.style.opacity = '0'
    if (webview.guest.src === url) webview.guest.reload()
    else webview.guest.src = url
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
        row.className = 'media-stage-line'
        const at = document.createElement('span')
        at.className = 'media-stage-at'
        at.textContent = videoClock(l.at)
        const text = document.createElement('span')
        text.textContent = l.text
        row.append(at, text)
        row.addEventListener('click', () => {
          if (this.webview) void this.webview.seek(l.at)
        })
        return row
      }),
    )
  }

  private async summarize(lines: readonly SubtitleLine[]): Promise<void> {
    const webview = this.webview
    this.busy = true
    this.paintBar()
    try {
      await this.deps.summarize(this.blockId, subtitleText(lines))
    } finally {
      if (this.engine === webview) {
        this.busy = false
        this.paintBar()
      }
    }
  }

  private button(id: string, label: MsgId, icon: IconName, run: () => void, on = false, tip: MsgId = label): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'media-stage-btn'
    b.dataset.media = id
    b.dataset.tip = t(tip)
    b.setAttribute('aria-label', t(label))
    if (on) b.dataset.on = '1'
    b.append(createIcon(icon, 'sm'))
    b.addEventListener('click', run)
    return b
  }
}

function slotsOf(blockId: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-media-slot="${blockId}"]`)]
}

function scrollBoxOf(slot: HTMLElement): HTMLElement | null {
  let box = slot.parentElement
  while (box !== null && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
  return box
}

function scrollerOf(blockId: string, fallback: HTMLElement | null): HTMLElement | null {
  for (const slot of slotsOf(blockId)) {
    const box = scrollBoxOf(slot)
    if (box !== null) return box
  }
  return fallback !== null && fallback.isConnected ? fallback : null
}

function panelCanScroll(panel: HTMLElement, dy: number): boolean {
  if (dy === 0) return false
  if (dy > 0) return panel.scrollTop + panel.clientHeight < panel.scrollHeight - 1
  return panel.scrollTop > 0
}

/** 看得见一半以上的那个空位；没有 ⇒ `null`（该缩成小窗了） */
function visibleSlot(blockId: string): { rect: DOMRect; clip: DOMRect; scroller: HTMLElement | null } | null {
  for (const slot of slotsOf(blockId)) {
    const rect = slot.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue
    const scroller = scrollBoxOf(slot)
    const clip = (scroller ?? document.documentElement).getBoundingClientRect()
    const seen = Math.min(rect.bottom, clip.bottom, window.innerHeight) - Math.max(rect.top, clip.top, 0)
    if (seen >= rect.height / 2) return { rect, clip, scroller }
  }
  return null
}
