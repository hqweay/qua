/**
 * 正文自己的滚动条：没有轨道的细条，正在滚或指到它时淡入，停下一会儿淡出；指上去、按住逐级加深。
 *
 * 浏览器的滚动条做不了淡入淡出：伪元素的颜色只能靠继承变量过渡，每一帧整片正文都要重算样式。
 * 这里是一颗独立元素，只动 transform 与 opacity。原生那条留着位置、涂成透明：沟宽不变，正文不左右跳。
 */
import { FOLD_CURVE } from './editor/fold-motion.ts'
import { rowsMoving } from './row-motion.ts'
import { glideBy } from './wheel-glide.ts'

const HIDE_MS = 600
const MIN_H = 24
const INSET = 2

export interface ThumbSpot {
  top: number
  height: number
}

/** 滑块画在哪；内容放得下就没有 */
export function thumbSpot(offset: number, content: number, view: number, held: number | null = null): ThumbSpot | null {
  if (content <= view + 1) return null
  const track = Math.max(1, view - INSET * 2)
  const height = Math.min(track, Math.max(MIN_H, track * (view / content)))
  const at = held ?? Math.min(1, Math.max(0, offset / (content - view)))
  return { top: INSET + (track - height) * at, height }
}

/** 指针把滑块顶拖到 `top` 时，页面该在几分之几处 */
export function heldAt(top: number, view: number, height: number): number {
  return Math.min(1, Math.max(0, (top - INSET) / Math.max(1, view - INSET * 2 - height)))
}

export function installScrollThumb(scroller: HTMLElement): () => void {
  const host = scroller.parentElement
  // mac 的浮动滚动条本来就是这个样子，由系统画
  if (!host || /Mac|iPhone|iPad/.test(navigator.platform)) return () => {}
  const el = document.createElement('div')
  el.className = 'scroll-thumb'
  el.style.transformOrigin = 'top'
  el.setAttribute('aria-hidden', 'true')
  host.append(el)
  scroller.dataset.ownThumb = '1'
  const off = new AbortController()
  const { signal } = off
  let hideTimer = 0
  let raf = 0
  let over = false
  let view = 0
  let content = 0
  let resizeMotion: Animation | undefined
  /** 按住时位置由指针说了算：长文档的总高边滚边修正，按内容反推会从指针底下滑走 */
  let held: { grab: number; at: number } | null = null

  const paint = (): void => {
    raf = 0
    // 同一帧的 scroll 可以先于 ResizeObserver 到达。新滚动位配旧总高会先越过终点再退回来。
    const nextView = scroller.clientHeight
    const nextContent = scroller.scrollHeight
    const resized = nextView === view && nextContent !== content
    view = nextView
    content = nextContent
    const spot = scroller.hidden ? null : thumbSpot(scroller.scrollTop, content, view, held?.at ?? null)
    el.hidden = spot === null
    if (!spot) {
      // 删到刚好一屏时，夹回顶部的 scroll 不应让下一次撤回闪出旧滑块。
      delete el.dataset.on
      resizeMotion?.cancel()
      return
    }
    const animate = resized && el.dataset.on && !held && !over && rowsMoving() && !matchMedia('(prefers-reduced-motion: reduce)').matches
    const before = animate ? el.getBoundingClientRect() : null
    const top = before ? before.top - scroller.getBoundingClientRect().top : 0
    if (resized) resizeMotion?.cancel()
    el.style.height = CSS.px(spot.height).toString()
    el.style.transform = `translateY(${CSS.px(spot.top).toString()})`
    if (before?.height) {
      const start = `translateY(${CSS.px(top)}) scaleY(${before.height / spot.height})`
      resizeMotion = el.animate([{ transform: start }, { transform: el.style.transform }], {
        duration: 192, easing: `cubic-bezier(${FOLD_CURVE.join(',')})`, id: 'qua-thumb-resize',
      })
    }
  }
  const queue = (): void => {
    if (raf === 0) raf = requestAnimationFrame(paint)
  }
  /** 上一次贴在哪：正文长高只改滑块，不必每回重新定位、逼浏览器当场排两次版 */
  let pinned = ''
  const measure = (): void => {
    if (scroller.clientHeight > 0) {
      const box = scroller.getBoundingClientRect()
      const from = host.getBoundingClientRect()
      const spot = [box.right, box.top, from.left, from.top].join()
      if (spot === pinned) return paint()
      resizeMotion?.cancel()
      el.hidden = false
      el.style.left = '0'
      el.style.top = '0'
      el.style.transform = ''
      const at = el.getBoundingClientRect()
      pinned = at.width > 0 ? spot : ''
      el.style.left = CSS.px(box.right - at.left - at.width).toString()
      el.style.top = CSS.px(box.top - at.top).toString()
    }
    paint()
  }
  const show = (): void => {
    if (el.hidden) return
    el.dataset.on = '1'
    window.clearTimeout(hideTimer)
    hideTimer = window.setTimeout(() => {
      if (!over && !held) delete el.dataset.on
    }, HIDE_MS)
  }

  scroller.addEventListener('scroll', () => {
    resizeMotion?.cancel()
    show()
    queue()
  }, { passive: true, signal })
  el.addEventListener('pointerenter', () => {
    over = true
    show()
  }, { signal })
  el.addEventListener('pointerleave', () => {
    over = false
    show()
  }, { signal })
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    resizeMotion?.cancel()
    e.preventDefault()
    const now = thumbSpot(scroller.scrollTop, content, view)
    if (!now) return
    held = { grab: e.clientY - now.top, at: heldAt(now.top, view, now.height) }
    el.dataset.held = '1'
    el.setPointerCapture(e.pointerId)
  }, { signal })
  el.addEventListener('pointermove', (e) => {
    if (!held) return
    held.at = heldAt(e.clientY - held.grab, view, el.offsetHeight)
    scroller.scrollTop = held.at * (scroller.scrollHeight - view)
    queue()
  }, { signal })
  el.addEventListener('lostpointercapture', () => {
    held = null
    delete el.dataset.held
    show()
    queue()
  }, { signal })
  // 指针停在滑块上滚轮照样滚正文：滑块不在正文里，滚轮事件传不过去
  el.addEventListener('wheel', (e) => {
    e.preventDefault()
    glideBy(scroller, e.deltaY)
  }, { passive: false, signal })

  const resize = new ResizeObserver(measure)
  resize.observe(scroller)
  for (const child of scroller.children) resize.observe(child)
  measure()
  return () => {
    off.abort()
    resize.disconnect()
    window.clearTimeout(hideTimer)
    cancelAnimationFrame(raf)
    delete scroller.dataset.ownThumb
    el.remove()
  }
}
