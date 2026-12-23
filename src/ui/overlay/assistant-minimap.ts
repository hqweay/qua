/**
 * 对话刻度条：左沟里一轮一格的快速跳转（悬停预览、拖动、键盘与滚轮）。
 *
 * 几何与分组全在 `core/ai/assistant-minimap.ts` 的纯函数里，这里只管 DOM 与指针。
 * 它从助手卡片里独立出来：卡片只在轮次/会话/布局变化时叫一声 `refresh`，
 * 流式增量从不经过这里。
 */
import { t } from '../../core/infra/msg.ts'
import {
  ASSISTANT_MINIMAP_HIT_TOLERANCE, ASSISTANT_MINIMAP_MIN_ITEMS,
  ASSISTANT_MINIMAP_NAV_REACH, ASSISTANT_MINIMAP_PREVIEW_INSET,
  deriveAssistantMinimapItems, groupAssistantMinimapMarks,
  resolveAssistantMinimapCurrentIndex, resolveAssistantMinimapGeometry,
  resolveAssistantMinimapIndexFromPointer,
  resolveAssistantMinimapMarkCount, resolveAssistantMinimapMarkIndex,
  resolveAssistantMinimapNaturalHeight,
  resolveAssistantMinimapPreviewMaxWidth, resolveAssistantMinimapPreviewTop,
  resolveAssistantMinimapScrollTop, resolveAssistantMinimapTopPercent, stepAssistantMinimapIndex,
  type AssistantMinimapItem,
} from '../../core/ai/assistant-minimap.ts'
import { truncateAssistantPlainText } from '../../core/ai/markdown.ts'
import { renderIcon } from '../../view/icons.ts'
import { forwardAssistantMinimapWheel, stopAssistantMinimapWheel } from './assistant-minimap-wheel.ts'

/** 刻度条要向卡片借的东西：三个容器与四个只读事实 */
export interface AssistantMinimapHost {
  readonly root: HTMLElement
  readonly body: HTMLElement
  readonly chatWrap: HTMLElement
  sessionId(): string | null
  history(): Parameters<typeof deriveAssistantMinimapItems>[0]
  /** 正在等回答的那一问；没有就给空串 */
  pendingQuestion(): string
  /** 对话区换尺寸时卡片自己的那份收尾（贴底/回到底部按钮） */
  onResize(): void
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = cls
  return node
}

export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export class AssistantMinimapView {
  private minimap = el('div', '', 'batch-minimap')
  private minimapStage = el('div', '', 'batch-minimap-stage')
  private minimapPrev = el('button', '', 'batch-minimap-nav batch-minimap-nav-prev')
  private minimapNext = el('button', '', 'batch-minimap-nav batch-minimap-nav-next')
  private minimapRail = el('button', '', 'batch-minimap-rail')
  private minimapTrack = el('span', '', 'batch-minimap-track')
  private minimapPreview = el('div', '', 'batch-minimap-preview')
  private minimapPreviewQuestion = el('span', '', 'batch-minimap-preview-question ui-ellipsis')
  private minimapPreviewAnswer = el('span', '', 'batch-minimap-preview-answer')
  private minimapItems: AssistantMinimapItem[] = []
  private minimapMarksKey = ''
  private minimapMarkCount = 0
  private minimapPreviewIndex: number | null = null
  private minimapCurrentIndex: number | null = null
  private minimapAtEnd = false
  private minimapVisibleItems = new Set<number>()
  private minimapPreviewLeft = 0
  private minimapSessionId: string | null | undefined = undefined
  private minimapRaf: number | null = null
  private minimapLayoutRaf: number | null = null
  private minimapResizeObserver: ResizeObserver | null = null
  private minimapJumpTimer: number | null = null
  private minimapJumpTarget: HTMLElement | null = null
  private minimapPointerId: number | null = null
  private minimapPointerStartY = 0
  private minimapDragging = false
  private readonly root: HTMLElement
  private readonly body: HTMLElement
  private readonly chatWrap: HTMLElement
  private readonly host: AssistantMinimapHost

  constructor(host: AssistantMinimapHost) {
    this.host = host
    this.root = host.root
    this.body = host.body
    this.chatWrap = host.chatWrap
    this.build()
  }

  /** 由卡片按自己的层序挂进对话容器 */
  get elements(): readonly HTMLElement[] {
    return [this.minimap, this.minimapPreview]
  }

  private build(): void {
    this.minimap.dataset.minimap = '1'
    this.minimap.dataset.zone = 'none'
    this.minimap.hidden = true
    this.minimapTrack.setAttribute('aria-hidden', 'true')
    this.minimapPreview.hidden = true
    this.minimapPreview.setAttribute('aria-hidden', 'true')
    this.minimapPreview.append(this.minimapPreviewQuestion, this.minimapPreviewAnswer)
    this.minimapRail.type = 'button'
    this.minimapRail.setAttribute('aria-label', t('ui.ai.minimap.label'))
    const setupNav = (button: HTMLButtonElement, direction: 'previous' | 'next', icon: 'chevron-up' | 'chevron-down') => {
      button.type = 'button'
      const label = t(direction === 'previous' ? 'ui.ai.minimap.previous' : 'ui.ai.minimap.next')
      button.setAttribute('aria-label', label)
      button.dataset.tip = label
      renderIcon(button, `lucide:${icon}`, icon, 'sm')
      button.addEventListener('click', () => this.stepMinimap(direction === 'previous' ? -1 : 1))
    }
    setupNav(this.minimapPrev, 'previous', 'chevron-up')
    setupNav(this.minimapNext, 'next', 'chevron-down')
    this.minimapStage.append(this.minimapTrack, this.minimapRail, this.minimapPrev, this.minimapNext)
    this.minimap.append(this.minimapStage)
    this.minimapRail.addEventListener('pointerdown', this.onMinimapPointerDown)
    this.minimapRail.addEventListener('pointerup', this.onMinimapPointerUp)
    this.minimapRail.addEventListener('pointercancel', this.onMinimapPointerCancel)
    this.minimapRail.addEventListener('mousedown', this.onMinimapMouseDown)
    this.minimapRail.addEventListener('click', this.onMinimapClick)
    this.minimapRail.addEventListener('keydown', this.onMinimapKeyDown)
    this.minimapRail.addEventListener('focus', this.onMinimapFocus)
    this.minimapRail.addEventListener('blur', this.onMinimapBlur)
    this.minimap.addEventListener('pointermove', this.onMinimapPointerMove)
    this.minimap.addEventListener('pointerleave', this.onMinimapPointerLeave)
    this.minimap.addEventListener('wheel', this.onMinimapWheel, { passive: false })
    this.body.addEventListener('scroll', this.onMinimapScroll, { passive: true })
    if (typeof ResizeObserver === 'function') {
      this.minimapResizeObserver = new ResizeObserver(() => {
        if (this.root.hidden) return
        this.host.onResize()
        if (this.minimap.hidden) return
        this.refreshMinimapLayout()
        this.syncMinimapCurrentIndex()
      })
      this.minimapResizeObserver.observe(this.chatWrap)
      this.minimapResizeObserver.observe(this.body)
    }
  }

  reset(): void {
    this.cancelMinimapJump()
    this.minimapPointerId = null
    this.minimapDragging = false
    this.setMinimapZone('none')
    stopAssistantMinimapWheel(this.body)
    this.clearMinimapPreview()
    if (this.minimapRaf !== null) {
      cancelAnimationFrame(this.minimapRaf)
      this.minimapRaf = null
    }
    this.minimapItems = []
    this.minimapMarkCount = 0
    this.minimapMarksKey = ''
    this.minimapVisibleItems = new Set()
    this.minimapAtEnd = false
    this.minimapTrack.replaceChildren()
    this.minimap.hidden = true
    this.minimapCurrentIndex = null
    this.minimapSessionId = null
  }

  /** 从历史与待答问题派生刻度；流式更新不会调用，只有轮次/会话/布局变化才重建。 */
  refresh(options: { reset?: boolean } = {}): void {
    let reset = options.reset === true
    const sessionId = this.host.sessionId()
    if (this.minimapSessionId !== sessionId) {
      this.minimapSessionId = sessionId
      reset = true
    }
    if (reset) {
      this.cancelMinimapJump()
      this.clearMinimapPreview()
      this.minimapCurrentIndex = null
      this.minimapAtEnd = false
      this.minimapVisibleItems = new Set()
    }
    this.minimapItems = deriveAssistantMinimapItems(this.host.history(), this.host.pendingQuestion())
    if (this.root.hidden) {
      // 停靠时仍清掉旧刻度/预览文本，避免切会话或新消息在隐藏实例里残留旧会话数据
      this.clearMinimapPreview()
      this.minimapTrack.replaceChildren()
      this.minimapMarksKey = ''
      this.minimapMarkCount = 0
      this.minimapCurrentIndex = null
      this.minimapAtEnd = false
      this.minimapVisibleItems = new Set()
      this.minimap.hidden = true
      this.setMinimapZone('none')
      this.refreshMinimapNav()
      return
    }
    const show = this.minimapItems.length >= ASSISTANT_MINIMAP_MIN_ITEMS
    this.minimap.hidden = !show
    if (!show) {
      this.clearMinimapPreview()
      this.minimapTrack.replaceChildren()
      this.minimapMarksKey = ''
      this.minimapMarkCount = 0
      this.minimapCurrentIndex = null
      this.minimapAtEnd = false
      this.minimapVisibleItems = new Set()
      this.setMinimapZone('none')
      this.refreshMinimapNav()
      return
    }
    this.refreshMinimapLayout()
    this.syncMinimapCurrentIndex()
    if (this.minimapPreviewIndex !== null) this.showMinimapPreview(this.minimapPreviewIndex)
  }

  private syncMinimapBounds(): void {
    const chatRect = this.chatWrap.getBoundingClientRect()
    const bodyRect = this.body.getBoundingClientRect()
    const top = Math.max(0, Math.round(bodyRect.top - chatRect.top))
    const bottom = Math.max(0, Math.round(chatRect.bottom - bodyRect.bottom))
    const topCss = CSS.px(top).toString()
    const bottomCss = CSS.px(bottom).toString()
    if (this.minimap.style.top !== topCss) this.minimap.style.top = topCss
    if (this.minimap.style.bottom !== bottomCss) this.minimap.style.bottom = bottomCss
  }

  private setMinimapCssVar(name: string, value: number): void {
    const css = CSS.px(value).toString()
    if (this.minimap.style.getPropertyValue(name) !== css) this.minimap.style.setProperty(name, css)
  }

  /** 左侧沟只决定几何（窄沟整体内缩、热区贴合可用沟宽），不再控制刻度显隐。 */
  private syncMinimapGeometry(): void {
    const chatRect = this.chatWrap.getBoundingClientRect()
    const bodyRect = this.body.getBoundingClientRect()
    const paddingLeft = Number.parseFloat(getComputedStyle(this.body).paddingLeft) || 0
    const sideGutter = Math.max(0, bodyRect.left + paddingLeft - chatRect.left)
    const geometry = resolveAssistantMinimapGeometry(sideGutter)
    this.minimapPreviewLeft = geometry.previewLeft
    this.setMinimapCssVar('--ui-minimap-rail-left', geometry.railLeft)
    this.setMinimapCssVar('--ui-minimap-strip-width', geometry.stripWidth)
    this.setMinimapCssVar('--ui-minimap-hit-offset-left', geometry.hotOffsetLeft)
    this.setMinimapCssVar('--ui-minimap-hit-width', geometry.hotWidth)
    this.setMinimapCssVar('--ui-minimap-nav-left', geometry.navOffsetLeft)
  }

  private refreshMinimapLayout(): void {
    if (this.root.hidden || this.minimap.hidden) return
    const count = this.minimapItems.length
    if (count < ASSISTANT_MINIMAP_MIN_ITEMS) return
    this.syncMinimapBounds()
    this.syncMinimapGeometry()
    this.setMinimapCssVar('--ui-minimap-rail-natural', resolveAssistantMinimapNaturalHeight(count))
    const trackHeight = this.minimapTrack.getBoundingClientRect().height
    if (trackHeight <= 0) {
      this.refreshMinimapNav()
      return
    }
    const markCount = resolveAssistantMinimapMarkCount(count, trackHeight)
    this.minimapMarkCount = markCount
    const key = `${count}:${markCount}`
    if (key !== this.minimapMarksKey) {
      this.minimapMarksKey = key
      const fragment = document.createDocumentFragment()
      for (const group of groupAssistantMinimapMarks(count, markCount)) {
        const mark = document.createElement('span')
        mark.className = 'batch-minimap-mark'
        mark.dataset.markIndex = String(group.markIndex)
        mark.style.top = `${group.topPercent}%`
        fragment.append(mark)
      }
      this.minimapTrack.replaceChildren(fragment)
    }
    this.applyMinimapEmphasis()
    this.refreshMinimapNav()
  }

  private applyMinimapEmphasis(): void {
    const count = this.minimapItems.length
    const markCount = this.minimapMarkCount
    const activeMark = this.minimapPreviewIndex === null || markCount <= 0
      ? null
      : resolveAssistantMinimapMarkIndex(this.minimapPreviewIndex, count, markCount)
    const currentMark = this.minimapCurrentIndex === null || markCount <= 0
      ? null
      : resolveAssistantMinimapMarkIndex(this.minimapCurrentIndex, count, markCount)
    const visibleMarks = new Set<number>()
    if (markCount > 0) {
      for (const itemIndex of this.minimapVisibleItems) {
        visibleMarks.add(resolveAssistantMinimapMarkIndex(itemIndex, count, markCount))
      }
    }
    for (const child of Array.from(this.minimapTrack.children)) {
      const mark = child as HTMLElement
      const markIndex = Number(mark.dataset.markIndex)
      if (markIndex === currentMark) mark.dataset.current = '1'
      else delete mark.dataset.current
      if (visibleMarks.has(markIndex)) mark.dataset.inView = '1'
      else delete mark.dataset.inView
      if (activeMark === null) {
        delete mark.dataset.emphasis
        continue
      }
      const distance = Math.abs(markIndex - activeMark)
      if (distance <= 2) mark.dataset.emphasis = String(distance)
      else delete mark.dataset.emphasis
    }
  }

  private syncMinimapCurrentIndex(): void {
    if (this.minimapItems.length === 0) {
      this.minimapVisibleItems = new Set()
      this.minimapAtEnd = false
      this.setMinimapCurrentIndex(null)
      return
    }
    const bodyRect = this.body.getBoundingClientRect()
    const elements = new Map<string, HTMLElement>()
    for (const el of Array.from(this.body.querySelectorAll<HTMLElement>('.batch-msg-user[data-turn-index]'))) {
      const key = el.dataset.turnIndex
      if (key !== undefined && !elements.has(key)) elements.set(key, el)
    }
    const itemTops = this.minimapItems.map(item => {
      const el = elements.get(String(item.turnIndex))
      return el ? el.getBoundingClientRect().top : bodyRect.bottom + 100000
    })
    const visible = new Set<number>()
    for (let index = 0; index < itemTops.length; index += 1) {
      const startTop = itemTops[index] ?? bodyRect.bottom + 100000
      const nextTop = itemTops[index + 1] ?? bodyRect.bottom + 100000
      // 一轮从用户消息到下一轮用户消息，视区内露出任意一段就算在视区。
      if (startTop < bodyRect.bottom && nextTop > bodyRect.top) visible.add(index)
    }
    this.minimapVisibleItems = visible
    const atEnd = this.body.scrollHeight - this.body.scrollTop - this.body.clientHeight <= 1
    this.minimapAtEnd = atEnd
    this.setMinimapCurrentIndex(resolveAssistantMinimapCurrentIndex({
      itemTops,
      viewportCenter: bodyRect.top + this.body.clientHeight / 2,
      atEnd,
    }))
  }

  private setMinimapCurrentIndex(index: number | null): void {
    const next = index !== null && index >= 0 && index < this.minimapItems.length ? index : null
    this.minimapCurrentIndex = next
    this.applyMinimapEmphasis()
    this.refreshMinimapNav()
  }

  private refreshMinimapNav(): void {
    const count = this.minimapItems.length
    const current = this.minimapCurrentIndex
    const prevIndex = current === null ? null : current - 1
    const nextIndex = current === null || this.minimapAtEnd ? null : current + 1
    const prevDisabled = prevIndex === null || prevIndex < 0 || prevIndex >= count
    const nextDisabled = nextIndex === null || nextIndex < 0 || nextIndex >= count
    this.minimapPrev.disabled = prevDisabled
    this.minimapNext.disabled = nextDisabled
    this.setMinimapCssVar(
      '--ui-minimap-hit-extend-top',
      prevDisabled ? ASSISTANT_MINIMAP_HIT_TOLERANCE : ASSISTANT_MINIMAP_NAV_REACH,
    )
    this.setMinimapCssVar(
      '--ui-minimap-hit-extend-bottom',
      nextDisabled ? ASSISTANT_MINIMAP_HIT_TOLERANCE : ASSISTANT_MINIMAP_NAV_REACH,
    )
    const zone = this.minimap.dataset.zone
    if ((prevDisabled && zone === 'prev') || (nextDisabled && zone === 'next')) {
      this.setMinimapZone('none')
    }
  }

  private stepMinimap(direction: -1 | 1): void {
    const count = this.minimapItems.length
    if (count < ASSISTANT_MINIMAP_MIN_ITEMS) return
    const current = this.minimapCurrentIndex
    if (current === null) return
    if (direction > 0 && this.minimapAtEnd) return
    const next = current + direction
    if (next < 0 || next >= count) return
    this.jumpToMinimapIndex(next)
  }

  private showMinimapPreview(index: number): void {
    const item = this.minimapItems[index]
    if (!item || this.minimap.hidden) {
      this.clearMinimapPreview()
      return
    }
    this.minimapPreviewIndex = index
    const title = item.userText || t('ui.ai.minimap.userMessage')
    this.minimapPreviewQuestion.textContent = title
    this.minimapPreviewAnswer.textContent = item.assistantText ?? ''
    this.minimapPreviewAnswer.hidden = !item.assistantText
    this.minimapPreview.hidden = false
    this.minimapRail.setAttribute('aria-label', t('ui.ai.minimap.jumpTo', {
      text: truncateAssistantPlainText(title, 60),
    }))
    const trackRect = this.minimapTrack.getBoundingClientRect()
    const chatRect = this.chatWrap.getBoundingClientRect()
    const bodyRect = this.body.getBoundingClientRect()
    const left = this.minimapPreviewLeft
    const maxWidth = resolveAssistantMinimapPreviewMaxWidth(chatRect.width, left)
    this.minimapPreview.style.left = CSS.px(Math.round(left)).toString()
    this.minimapPreview.style.maxWidth = CSS.px(Math.round(maxWidth)).toString()
    const boundsTop = Math.max(bodyRect.top, 0)
    const boundsBottom = Math.min(bodyRect.bottom, window.innerHeight)
    const maxHeight = Math.max(0, boundsBottom - boundsTop - ASSISTANT_MINIMAP_PREVIEW_INSET * 2)
    this.minimapPreview.style.maxHeight = CSS.px(Math.round(maxHeight)).toString()
    const anchorY = trackRect.top
      + (resolveAssistantMinimapTopPercent(index, this.minimapItems.length) / 100) * trackRect.height
    const previewHeight = this.minimapPreview.offsetHeight
    const top = resolveAssistantMinimapPreviewTop({
      anchorY,
      previewHeight,
      boundsTop,
      boundsBottom,
    })
    this.minimapPreview.style.top = CSS.px(Math.round(top - chatRect.top)).toString()
    this.applyMinimapEmphasis()
  }

  private clearMinimapPreview(): void {
    this.minimapPreviewIndex = null
    if (!this.minimapPreview.hidden) this.minimapPreview.hidden = true
    this.minimapPreviewQuestion.textContent = ''
    this.minimapPreviewAnswer.textContent = ''
    this.minimapPreviewAnswer.hidden = true
    if (this.minimapRail.getAttribute('aria-label') !== t('ui.ai.minimap.label')) {
      this.minimapRail.setAttribute('aria-label', t('ui.ai.minimap.label'))
    }
    this.applyMinimapEmphasis()
  }

  private minimapIndexFromClientY(clientY: number): number | null {
    const rect = this.minimapTrack.getBoundingClientRect()
    return resolveAssistantMinimapIndexFromPointer({
      itemCount: this.minimapItems.length,
      railTop: rect.top,
      railHeight: rect.height,
      pointerY: clientY,
    })
  }

  private jumpToMinimapIndex(index: number, options: { instant?: boolean } = {}): void {
    const item = this.minimapItems[index]
    if (!item) return
    const target = this.body.querySelector<HTMLElement>(`.batch-msg-user[data-turn-index="${item.turnIndex}"]`)
    if (!target) return
    const bodyRect = this.body.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const top = resolveAssistantMinimapScrollTop({
      elementTop: targetRect.top - bodyRect.top + this.body.scrollTop,
      elementHeight: targetRect.height,
      viewportHeight: this.body.clientHeight,
      scrollHeight: this.body.scrollHeight,
    })
    this.body.scrollTo({
      top,
      behavior: options.instant || prefersReducedMotion() ? 'auto' : 'smooth',
    })
    this.setMinimapCurrentIndex(index)
    this.highlightMinimapJump(target)
  }

  private highlightMinimapJump(target: HTMLElement): void {
    this.cancelMinimapJump()
    this.minimapJumpTarget = target
    target.dataset.jumped = '1'
    this.minimapJumpTimer = window.setTimeout(() => {
      this.minimapJumpTimer = null
      const current = this.minimapJumpTarget
      this.minimapJumpTarget = null
      if (current?.isConnected && current.dataset.jumped === '1') delete current.dataset.jumped
    }, 1500)
  }

  private cancelMinimapJump(): void {
    if (this.minimapJumpTimer !== null) {
      window.clearTimeout(this.minimapJumpTimer)
      this.minimapJumpTimer = null
    }
    const current = this.minimapJumpTarget
    this.minimapJumpTarget = null
    if (current?.isConnected && current.dataset.jumped === '1') delete current.dataset.jumped
  }

  scheduleLayout(): void {
    if (this.root.hidden || this.minimap.hidden || this.minimapLayoutRaf !== null) return
    const run = () => {
      this.minimapLayoutRaf = null
      if (this.root.hidden || this.minimap.hidden) return
      this.refreshMinimapLayout()
      this.syncMinimapCurrentIndex()
      if (this.minimapPreviewIndex !== null) this.showMinimapPreview(this.minimapPreviewIndex)
    }
    if (typeof requestAnimationFrame === 'function') this.minimapLayoutRaf = requestAnimationFrame(run)
    else run()
  }

  private minimapZoneFromClientY(clientY: number): 'track' | 'prev' | 'next' | 'none' {
    const rect = this.minimapTrack.getBoundingClientRect()
    if (rect.height <= 0) return 'none'
    if (clientY >= rect.top - ASSISTANT_MINIMAP_HIT_TOLERANCE && clientY <= rect.bottom + ASSISTANT_MINIMAP_HIT_TOLERANCE) {
      return 'track'
    }
    if (clientY < rect.top - ASSISTANT_MINIMAP_HIT_TOLERANCE) {
      return this.minimapPrev.disabled ? 'none' : 'prev'
    }
    return this.minimapNext.disabled ? 'none' : 'next'
  }

  private setMinimapZone(zone: 'track' | 'prev' | 'next' | 'none'): void {
    if (this.minimap.dataset.zone !== zone) this.minimap.dataset.zone = zone
  }

  private updateMinimapHover(clientY: number): void {
    const zone = this.minimapZoneFromClientY(clientY)
    this.setMinimapZone(zone)
    if (zone === 'track') {
      const index = this.minimapIndexFromClientY(clientY)
      if (index === null) this.clearMinimapPreview()
      else this.showMinimapPreview(index)
    } else if (this.minimapPreviewIndex !== null) {
      this.clearMinimapPreview()
    }
  }

  private readonly onMinimapPointerDown = (event: PointerEvent): void => {
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    if (event.button !== 0) return
    const zone = this.minimapZoneFromClientY(event.clientY)
    if (zone !== 'track') {
      event.preventDefault()
      return
    }
    event.preventDefault()
    this.setMinimapZone('track')
    this.minimapPointerId = event.pointerId
    this.minimapPointerStartY = event.clientY
    this.minimapDragging = false
    try {
      this.minimapRail.setPointerCapture(event.pointerId)
    } catch {
      // 老环境不支持指针捕获时仍可点击，拖动仅在轨道内生效
    }
    const index = this.minimapIndexFromClientY(event.clientY)
    if (index !== null) this.showMinimapPreview(index)
  }

  private readonly onMinimapPointerMove = (event: PointerEvent): void => {
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    if (this.minimapPointerId === event.pointerId) {
      if (!this.minimapDragging && Math.abs(event.clientY - this.minimapPointerStartY) >= 2) {
        this.minimapDragging = true
      }
      if (this.minimapDragging) {
        this.setMinimapZone('track')
        const index = this.minimapIndexFromClientY(event.clientY)
        if (index === null) return
        this.showMinimapPreview(index)
        this.jumpToMinimapIndex(index, { instant: true })
      }
      return
    }
    if (event.buttons !== 0) return
    this.updateMinimapHover(event.clientY)
  }

  private readonly onMinimapPointerUp = (event: PointerEvent): void => {
    if (this.minimapPointerId !== event.pointerId) return
    const dragging = this.minimapDragging
    this.minimapPointerId = null
    this.minimapDragging = false
    try {
      if (this.minimapRail.hasPointerCapture(event.pointerId)) {
        this.minimapRail.releasePointerCapture(event.pointerId)
      }
    } catch {
      // 指针捕获可能已由浏览器释放
    }
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    const index = this.minimapIndexFromClientY(event.clientY)
    if (index === null) return
    this.showMinimapPreview(index)
    this.jumpToMinimapIndex(index, { instant: dragging })
    if (this.minimapZoneFromClientY(event.clientY) !== 'track') {
      this.setMinimapZone('none')
      this.clearMinimapPreview()
    } else {
      this.setMinimapZone('track')
    }
  }

  private readonly onMinimapPointerCancel = (event: PointerEvent): void => {
    if (this.minimapPointerId !== event.pointerId) return
    this.minimapPointerId = null
    this.minimapDragging = false
    try {
      if (this.minimapRail.hasPointerCapture(event.pointerId)) {
        this.minimapRail.releasePointerCapture(event.pointerId)
      }
    } catch {
      // 指针捕获可能已由浏览器释放
    }
    this.setMinimapZone('none')
    this.clearMinimapPreview()
  }

  private readonly onMinimapPointerLeave = (): void => {
    if (this.minimapPointerId !== null) return
    this.setMinimapZone('none')
    if (this.minimapPreviewIndex !== null) this.clearMinimapPreview()
  }

  private readonly onMinimapMouseDown = (event: MouseEvent): void => {
    event.preventDefault()
  }

  private readonly onMinimapClick = (event: MouseEvent): void => {
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    // 指针点击由 pointerup 处理，保证点击、拖动与悬停预览使用同一轨道解析；这里只接键盘/辅助技术触发的 click。
    if (event.detail !== 0) return
    const index = this.minimapPreviewIndex ?? this.minimapCurrentIndex ?? 0
    this.jumpToMinimapIndex(index)
  }

  private readonly onMinimapFocus = (): void => {
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    if (this.minimapPreviewIndex === null) this.showMinimapPreview(this.minimapCurrentIndex ?? 0)
  }

  private readonly onMinimapBlur = (): void => {
    if (this.minimapPreviewIndex !== null) this.clearMinimapPreview()
  }

  private readonly onMinimapKeyDown = (event: KeyboardEvent): void => {
    const count = this.minimapItems.length
    if (count < ASSISTANT_MINIMAP_MIN_ITEMS) return
    if (event.key === 'Escape') {
      if (this.minimapPreviewIndex === null) return
      event.preventDefault()
      event.stopPropagation()
      this.clearMinimapPreview()
      return
    }
    let next: number | null = null
    if (event.key === 'ArrowDown') {
      next = stepAssistantMinimapIndex(this.minimapPreviewIndex ?? this.minimapCurrentIndex, 1, count)
    } else if (event.key === 'ArrowUp') {
      next = stepAssistantMinimapIndex(this.minimapPreviewIndex ?? this.minimapCurrentIndex, -1, count)
    } else if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = count - 1
    }
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    this.showMinimapPreview(next)
  }

  private readonly onMinimapWheel = (event: WheelEvent): void => {
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    forwardAssistantMinimapWheel(event, this.body)
  }

  private readonly onMinimapScroll = (): void => {
    if (this.root.hidden || this.minimap.hidden || this.minimapRaf !== null) return
    const run = () => {
      this.minimapRaf = null
      if (this.root.hidden || this.minimap.hidden) return
      this.syncMinimapCurrentIndex()
    }
    if (typeof requestAnimationFrame === 'function') this.minimapRaf = requestAnimationFrame(run)
    else run()
  }

  /** 卡片停靠隐藏：收起预览、撤掉排队的帧，刻度留着等下次显示 */
  park(): void {
    this.clearMinimapPreview()
    if (this.minimapRaf !== null) {
      cancelAnimationFrame(this.minimapRaf)
      this.minimapRaf = null
    }
  }

  destroy(): void {
    this.cancelMinimapJump()
    this.minimapResizeObserver?.disconnect()
    this.minimapResizeObserver = null
    this.body.removeEventListener('scroll', this.onMinimapScroll)
    if (this.minimapRaf !== null) {
      cancelAnimationFrame(this.minimapRaf)
      this.minimapRaf = null
    }
    if (this.minimapLayoutRaf !== null) {
      cancelAnimationFrame(this.minimapLayoutRaf)
      this.minimapLayoutRaf = null
    }
  }
}
