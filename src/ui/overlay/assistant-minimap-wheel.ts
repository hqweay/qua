/**
 * 助手刻度区的滚轮转发（移植自 T3 timelineMinimapWheel）：精确滚轮/减少动态效果直接滚，
 * 离散滚轮用 150ms 三次缓出 glide；指针按下或按键立即中断。
 */
const MOUSE_WHEEL_SCROLL_MS = 150
const PRECISE_WHEEL_DELTA_RATIOS = [1, 3]

interface WheelGlide {
  from: number
  to: number
  start: number
  written: number
  frame: number
  interruptions: AbortController
}

const glides = new WeakMap<HTMLElement, WheelGlide>()

function isHorizontalWheel(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'shiftKey'>): boolean {
  return Boolean(event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))
}

function isPreciseWheel(event: WheelEvent): boolean {
  if (event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return false
  const wheelDeltaY = (event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY
  return wheelDeltaY === undefined
    || PRECISE_WHEEL_DELTA_RATIOS.some(ratio => Math.abs(wheelDeltaY + ratio * event.deltaY) < 1)
}

function prefersReducedMotion(target: HTMLElement): boolean {
  const view = target.ownerDocument.defaultView
  return typeof view?.matchMedia === 'function' && view.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function stopGlide(target: HTMLElement): WheelGlide | undefined {
  const glide = glides.get(target)
  if (!glide) return undefined
  const view = target.ownerDocument.defaultView ?? window
  view.cancelAnimationFrame(glide.frame)
  glide.interruptions.abort()
  glides.delete(target)
  return glide
}

function glideBy(target: HTMLElement, distance: number): void {
  const current = stopGlide(target)
  const scrollTop = target.scrollTop
  const base = current ? current.to + scrollTop - current.written : scrollTop
  const maxScrollTop = target.scrollHeight - target.clientHeight
  const view = target.ownerDocument.defaultView ?? window
  const glide: WheelGlide = {
    from: scrollTop,
    to: Math.max(0, Math.min(maxScrollTop, base + distance)),
    start: performance.now(),
    written: scrollTop,
    frame: 0,
    interruptions: new AbortController(),
  }
  for (const type of ['pointerdown', 'keydown']) {
    view.addEventListener(type, () => stopGlide(target), {
      capture: true,
      signal: glide.interruptions.signal,
    })
  }
  const step = (time: number) => {
    if (!target.isConnected) {
      stopGlide(target)
      return
    }
    const drift = target.scrollTop - glide.written
    glide.from += drift
    glide.to += drift
    const progress = Math.min(1, Math.max(0, (time - glide.start) / MOUSE_WHEEL_SCROLL_MS))
    target.scrollTop = glide.from + (glide.to - glide.from) * (1 - (1 - progress) ** 3)
    glide.written = target.scrollTop
    if (progress < 1) {
      glide.frame = view.requestAnimationFrame(step)
    } else {
      stopGlide(target)
    }
  }
  glide.frame = view.requestAnimationFrame(step)
  glides.set(target, glide)
}

export function stopAssistantMinimapWheel(target: HTMLElement): void {
  stopGlide(target)
}

export function forwardAssistantMinimapWheel(event: WheelEvent, target: HTMLElement): void {
  if (event.defaultPrevented || event.ctrlKey || event.deltaY === 0 || isHorizontalWheel(event)) return
  event.preventDefault()
  const pixelsPerUnit = event.deltaMode === WheelEvent.DOM_DELTA_LINE
    ? 16
    : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
      ? target.clientHeight
      : 1
  const distance = event.deltaY * pixelsPerUnit
  if (isPreciseWheel(event) || prefersReducedMotion(target)) {
    stopGlide(target)
    target.scrollBy({ top: distance })
    return
  }
  glideBy(target, distance)
}
