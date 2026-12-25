/**
 * 折叠／展开的动画。命令与布局当场做完，这里只补画面：下面的行从旧位置滑到新位置，
 * 被收起或露出来的子行由那条移动的边盖住、揭开——像抽屉，不是整片淡入淡出。
 *
 * 子行用裁切、不用透明度：外层的层级线从它们身上穿过，一淡就断成几截。
 * 只动 transform／clip-path／opacity；收起的行已经不在文档里，用它们的副本演完。
 */
import { setRowsMoving } from '../row-motion.ts'
import type { BlockEditor } from './editor.ts'

/** 起步快、收尾长：按下立刻有反应，最后几像素轻轻靠上 */
export const FOLD_CURVE = [0.32, 0.72, 0, 1] as const
/** 只动一行时最短，动大半屏时最长；收起比展开快一档 */
const MIN_MS = 170
const MAX_MS = 280
const CLOSE_RATE = 0.8
const FULL_DISTANCE = 320
const STEP_MS = 8
const MOTION_ID = 'qua-fold'
/** 裁切只管上下边：抓手、选中底色会伸到行盒左右外面 */
const SIDE = '-40px'

/** 三次贝塞尔缓动：时间进度 → 位移进度 */
export function curveAt(t: number, [x1, y1, x2, y2]: readonly [number, number, number, number] = FOLD_CURVE): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  const at = (a: number, b: number, u: number): number => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3
  let lo = 0
  let hi = 1
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2
    if (at(x1, x2, mid) < t) lo = mid
    else hi = mid
  }
  return at(y1, y2, (lo + hi) / 2)
}

export function foldDuration(distance: number, opening: boolean): number {
  const ms = MIN_MS + (MAX_MS - MIN_MS) * Math.min(1, Math.abs(distance) / FULL_DISTANCE)
  return Math.round(opening ? ms : ms * CLOSE_RATE)
}

interface Spot {
  key: string
  el: HTMLElement
  top: number
  height: number
  collapsed: boolean
}

function spotsOf(ed: BlockEditor): Spot[] {
  const out: Spot[] = []
  for (const el of ed.container.querySelectorAll<HTMLElement>(':scope > .sec > *')) {
    const id = el.dataset.blockId
    const key = id ?? `${el.className}@${el.parentElement?.dataset.sec ?? ''}@${el.parentElement?.dataset.secHost ?? ''}`
    const r = el.getBoundingClientRect()
    if (r.height > 0) out.push({ key, el, top: r.top, height: r.height, collapsed: el.dataset.collapsed === '1' })
  }
  return out
}

const running = new WeakMap<HTMLElement, () => void>()

/** 把 `run` 造成的行增减补成一段动画；`run` 必须同步画完 */
export function withFoldMotion(ed: BlockEditor, run: () => void): void {
  const { container } = ed
  if (typeof container.animate !== 'function' || !container.isConnected || matchMedia('(prefers-reduced-motion: reduce)').matches) return run()
  // 先量（含正在播的位置）再收掉上一段：连点时从眼前的位置接着走
  const before = spotsOf(ed)
  running.get(container)?.()
  run()
  const after = spotsOf(ed)
  const was = new Map(before.map((s) => [s.key, s]))
  const now = new Map(after.map((s) => [s.key, s]))
  const added = after.filter((s) => !was.has(s.key))
  const removed = before.filter((s) => !now.has(s.key))
  if (added.length === 0 && removed.length === 0 && after.every((s) => Math.abs(was.get(s.key)!.top - s.top) < 0.5)) return

  const view = ed.port.box()
  const animations: Animation[] = []
  const shifts = after.flatMap((s) => (was.has(s.key) ? [was.get(s.key)!.top - s.top] : []))
  const far = shifts.reduce((m, d) => (Math.abs(d) > Math.abs(m) ? d : m), 0)
  const opening = far < 0 || (far === 0 && added.length > 0)
  const ms = foldDuration(far, opening)
  const steps = Math.max(2, Math.ceil(ms / STEP_MS))
  const curve = Array.from({ length: steps + 1 }, (_, i) => curveAt(i / steps))
  /** 所有东西共用同一组采样：边与行差半个像素就会露缝 */
  const play = (el: Element, frame: (p: number) => Keyframe, options: KeyframeAnimationOptions = {}): void => {
    const a = el.animate(curve.map(frame), { duration: ms, easing: 'linear', id: MOTION_ID, ...options })
    animations.push(a)
  }
  const slide = (from: number) => (p: number): Keyframe => ({ transform: `translateY(${from * (1 - p)}px)` })
  const near = (top: number, height: number): boolean => top < view.bottom && top + height > view.top

  // 留下来的行：从旧位置滑到新位置。窗口外刚挂进来的跟着上一行一起动
  let shift = 0
  const shiftOf = new Map<string, number>()
  for (const s of after) {
    const old = was.get(s.key)
    if (old) shift = old.top - s.top
    shiftOf.set(s.key, shift)
  }

  /** 展开出来的行：成片处理，边从上一行底下一路走到这一片的底 */
  const groups = (list: readonly Spot[], fresh: (s: Spot) => boolean): { rows: Spot[]; prev: Spot | undefined; next: Spot | undefined }[] => {
    const out: { rows: Spot[]; prev: Spot | undefined; next: Spot | undefined }[] = []
    for (let i = 0; i < list.length; i++) {
      if (!fresh(list[i]!)) continue
      const from = i
      while (i + 1 < list.length && fresh(list[i + 1]!)) i++
      out.push({ rows: list.slice(from, i + 1), prev: list[from - 1], next: list[i + 1] })
    }
    return out
  }
  const inserted = new Set<string>()
  for (const g of groups(after, (s) => !was.has(s.key))) {
    const oldPrev = g.prev && was.get(g.prev.key)
    const oldNext = g.next && was.get(g.next.key)
    // 上面没有老邻居、或老邻居都在屏外：这一片是换窗口带进来的，不是展开出来的
    if (!oldPrev) continue
    const top = g.rows[0]!.top
    const full = g.rows.at(-1)!.top + g.rows.at(-1)!.height - top
    const open = oldNext ? Math.max(0, oldNext.top - (oldPrev.top + oldPrev.height)) : 0
    if (!opening && !oldNext) continue
    const lift = oldPrev.top - g.prev!.top
    for (const s of g.rows) {
      inserted.add(s.key)
      if (!near(s.top, s.height)) continue
      const at = s.top - top
      play(s.el, (p) => {
        const shown = open + (full - open) * p
        // 不夹在 0 与行高之间：夹了就不再是直线，两次采样之间边会和下面那行差出几像素
        const cut = s.height - (shown - at)
        return { clipPath: `inset(0 ${SIDE} ${cut}px ${SIDE})`, transform: `translateY(${lift * (1 - p)}px)` }
      })
      for (const part of s.el.querySelectorAll<HTMLElement>(':scope > .left, :scope > .blk-flow')) {
        animations.push(part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms * 0.7, easing: 'ease-out', id: MOTION_ID }))
      }
    }
  }
  for (const s of after) {
    const from = shiftOf.get(s.key)!
    if (inserted.has(s.key) || Math.abs(from) < 0.5) continue
    if (near(s.top, s.height) || near(s.top + from, s.height)) play(s.el, slide(from))
  }

  // 收起的行：副本留在原处，被滑上来的边盖住
  const host = container.parentElement
  const layers: HTMLElement[] = []
  if (host) {
    for (const g of groups(before, (s) => !now.has(s.key))) {
      const newPrev = g.prev && now.get(g.prev.key)
      if (!newPrev || !g.rows.some((s) => near(s.top, s.height))) continue
      const top = g.rows[0]!.top
      const shown = (g.next ? g.next.top : g.rows.at(-1)!.top + g.rows.at(-1)!.height) - top
      const rest = g.next && now.get(g.next.key)
      const left = rest ? Math.max(0, rest.top - (newPrev.top + newPrev.height)) : 0
      const layer = ghostLayer(container, host, top, Math.max(0, shown))
      for (const s of g.rows) if (near(s.top, s.height)) layer.append(ghostOf(s, top))
      layers.push(layer)
      const drop = newPrev.top - g.prev!.top
      play(layer, (p) => ({
        clipPath: `inset(0 ${SIDE} ${(shown - left) * p}px ${SIDE})`,
        transform: `translateY(${drop * p}px)`,
      }), { fill: 'forwards' })
    }
  }

  // 三角：收起与展开换的是一颗新节点，自己的过渡接不上
  for (const s of after) {
    const old = was.get(s.key)
    if (!old || old.collapsed === s.collapsed) continue
    const ico = s.el.querySelector<HTMLElement>(':scope > .left > .fold .ico')
    if (ico) play(ico, (p) => ({ transform: `rotate(${s.collapsed ? 90 * (1 - p) : 90 * p}deg)` }))
  }

  const owner = {}
  setRowsMoving(owner, true)
  const stop = (): void => {
    if (running.get(container) !== stop) return
    running.delete(container)
    window.clearTimeout(timer)
    for (const a of animations) a.cancel()
    for (const l of layers) l.remove()
    setRowsMoving(owner, false)
  }
  const timer = window.setTimeout(stop, ms)
  running.set(container, stop)
}

/** 折叠副本的容器内容盒：文档模式的可读宽度在容器 padding 内，副本挂在容器外必须自己让出来 */
export function ghostBoxOf(
  rect: { left: number; width: number },
  style: { borderLeftWidth: string; borderRightWidth: string; paddingLeft: string; paddingRight: string },
): { left: number; width: number } {
  const pxOf = (v: string): number => Number.parseFloat(v) || 0
  const insetLeft = pxOf(style.borderLeftWidth) + pxOf(style.paddingLeft)
  const insetRight = pxOf(style.borderRightWidth) + pxOf(style.paddingRight)
  return { left: rect.left + insetLeft, width: Math.max(0, rect.width - insetLeft - insetRight) }
}

/** 与正文同一个父级：字体、变量、滚动都跟着走，滚出去也由同一个滚动区裁掉 */
function ghostLayer(container: HTMLElement, host: HTMLElement, top: number, height: number): HTMLElement {
  const layer = document.createElement('div')
  layer.className = 'fold-ghost'
  layer.setAttribute('aria-hidden', 'true')
  layer.inert = true
  for (const key of ['presentation', 'library'] as const) if (container.dataset[key]) layer.dataset[key] = container.dataset[key]
  host.append(layer)
  const at = layer.getBoundingClientRect()
  const box = ghostBoxOf(container.getBoundingClientRect(), getComputedStyle(container))
  layer.style.left = CSS.px(box.left - at.left).toString()
  layer.style.top = CSS.px(top - at.top).toString()
  layer.style.width = CSS.px(box.width).toString()
  layer.style.height = CSS.px(height).toString()
  return layer
}

function ghostOf(s: Spot, top: number): HTMLElement {
  const el = s.el.cloneNode(true) as HTMLElement
  for (const n of [el, ...el.querySelectorAll<HTMLElement>('[data-block-id], [contenteditable]')]) {
    n.removeAttribute('data-block-id')
    n.removeAttribute('contenteditable')
  }
  // 副本里的网页与视频会重新加载、重新出声
  for (const n of el.querySelectorAll('iframe, webview, video, audio')) n.remove()
  el.style.top = CSS.px(s.top - top).toString()
  return el
}
