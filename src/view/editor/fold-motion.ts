/**
 * 折叠／展开的动画。命令与布局当场做完，这里只补画面：下面的行从旧位置滑到新位置，
 * 被收起或露出来的子行由那条移动的边盖住、揭开——像抽屉，不是整片淡入淡出。
 *
 * 子行用裁切、不用透明度：外层的层级线从它们身上穿过，一淡就断成几截。
 * 只动 transform／clip-path／opacity；收起的行已经不在文档里，用它们的副本演完。
 */
import { setRowsMoving } from '../row-motion.ts'
import { BODY_HOST_SELECTOR } from './block-dom.ts'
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
  sec: HTMLElement
  top: number
  height: number
  collapsed: boolean
  /** 父行自己那截层级线：收起时新行已经不画它，得从旧行上抄一份演完 */
  rail: HTMLElement | null
}

const bottomOf = (s: Spot): number => s.top + s.height

function spotsOf(ed: BlockEditor): Spot[] {
  const out: Spot[] = []
  for (const sec of ed.container.querySelectorAll<HTMLElement>(':scope > .sec')) {
    const home = sec.dataset.sec || sec.dataset.secHost || sec.querySelector<HTMLElement>(':scope > .blk')?.dataset.blockId || ''
    for (const el of sec.children as HTMLCollectionOf<HTMLElement>) {
      // 高度为 0 的段尾挂载区也算：它的「＋」画在外面，不跟着走就压在最后一行上
      if (el.getClientRects().length === 0) continue
      const r = el.getBoundingClientRect()
      const rail = el.querySelector<HTMLElement>(':scope > .rail-self')
      out.push({ key: el.dataset.blockId ?? `${el.className}@${home}`, el, sec, top: r.top, height: r.height, collapsed: el.dataset.collapsed === '1', rail })
    }
  }
  return out
}

/** 编辑器外面、排在它下面的东西：镜像外层的行、页底的面板。里面一收，它们也跟着换位置 */
function below(container: HTMLElement): Map<HTMLElement, number> {
  const out = new Map<HTMLElement, number>()
  for (let el: HTMLElement | null = container; el && !/(auto|scroll)/.test(getComputedStyle(el).overflowY); el = el.parentElement) {
    const queue: Element[] = []
    for (let next = el.nextElementSibling; next; next = next.nextElementSibling) queue.push(next)
    for (const next of queue) {
      if (!(next instanceof HTMLElement)) continue
      if (next.getClientRects().length > 0) out.set(next, next.getBoundingClientRect().top)
      // 自己没有盒子（`display: contents`）的段：挪的是里面的行
      else if (getComputedStyle(next).display === 'contents') queue.push(...next.children)
    }
  }
  return out
}

const running = new WeakMap<HTMLElement, () => void>()

/**
 * 把 `run` 造成的行增减补成一段动画；`run` 必须同步画完。
 * `body`：连身体一起收的那一行。它的节点会被就地改掉，旧样子要先抄下来。
 */
export function withFoldMotion(ed: BlockEditor, run: () => void, body?: string): void {
  const { container } = ed
  if (typeof container.animate !== 'function' || !container.isConnected || matchMedia('(prefers-reduced-motion: reduce)').matches) return run()
  // 先量（含正在播的位置）再收掉上一段：连点时从眼前的位置接着走
  const before = spotsOf(ed)
  const outside = below(container)
  running.get(container)?.()
  const bodySpot = body === undefined ? undefined : before.find((s) => s.key === body)
  const bodyCopy = bodySpot?.el.querySelector(BODY_HOST_SELECTOR) ? copyOf(bodySpot.el) : null
  run()
  const after = spotsOf(ed)
  const was = new Map(before.map((s) => [s.key, s]))
  const now = new Map(after.map((s) => [s.key, s]))
  const added = after.filter((s) => !was.has(s.key))
  const removed = before.filter((s) => !now.has(s.key))
  const same = (s: Spot): boolean => Math.abs(was.get(s.key)!.top - s.top) < 0.5 && Math.abs(was.get(s.key)!.height - s.height) < 0.5
  if (added.length === 0 && removed.length === 0 && after.every(same)) return

  const view = ed.port.box()
  const animations: Animation[] = []
  const extras: HTMLElement[] = []
  const followers = [...outside].flatMap(([el, top]) => (el.isConnected ? [{ el, from: top - el.getBoundingClientRect().top }] : [])).filter((f) => Math.abs(f.from) >= 0.5)
  const shifts = [...after.flatMap((s) => (was.has(s.key) ? [was.get(s.key)!.top - s.top] : [])), ...followers.map((f) => f.from)]
  const far = shifts.reduce((m, d) => (Math.abs(d) > Math.abs(m) ? d : m), 0)
  const opening = far < 0 || (far === 0 && added.length > 0)
  const ms = foldDuration(far, opening)
  const steps = Math.max(2, Math.ceil(ms / STEP_MS))
  const curve = Array.from({ length: steps + 1 }, (_, i) => curveAt(i / steps))
  /** 所有东西共用同一组采样、同一次取整：边与行差半个像素就会露缝，停在半像素上的线会发虚、断开 */
  const play = (el: Element, frame: (p: number) => Keyframe, options: KeyframeAnimationOptions = {}): void => {
    const a = el.animate(curve.map((p) => ({ ...frame(p), easing: 'steps(1, end)' })), { duration: ms, id: MOTION_ID, ...options })
    animations.push(a)
  }
  const fade = (el: Element, frames: Keyframe[], duration = ms): void => {
    animations.push(el.animate(frames, { duration, id: MOTION_ID }))
  }
  const dpr = window.devicePixelRatio || 1
  /** 还差多远没走完 */
  const rest = (from: number, p: number): number => Math.round(from * (1 - p) * dpr) / dpr
  const near = (top: number, height: number): boolean => top < view.bottom && top + height > view.top
  const seen = (top: number, height: number, from: number): boolean => near(top, height) || near(top + from, height)

  // 留下来的行：从旧位置滑到新位置。窗口外刚挂进来的跟着上一行一起动
  let shift = 0
  const shiftOf = new Map<string, number>()
  for (const s of after) {
    const old = was.get(s.key)
    if (old) shift = old.top - s.top
    shiftOf.set(s.key, shift)
  }
  // 段间的分割线与留白画在段自己身上：段跟着它的第一行走，行只补差的那一截
  const secShift = new Map<HTMLElement, number>()
  for (const s of after) {
    if (secShift.has(s.sec)) continue
    const boxed = getComputedStyle(s.sec).display !== 'contents'
    const from = boxed ? shiftOf.get(s.key)! : 0
    secShift.set(s.sec, from)
    const r = s.sec.getBoundingClientRect()
    if (Math.abs(from) >= 0.5 && seen(r.top, r.height, from)) play(s.sec, (p) => ({ transform: `translateY(${rest(from, p)}px)` }))
  }

  /** 连着的一片行，以及它上下的邻居 */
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
  /** 新露出来的行：自己跟着谁走、那条边（＝下面那行的顶）从多远走来 */
  const revealed = new Map<string, { lift: number; edge: number; bottom: number }>()
  for (const g of groups(after, (s) => !was.has(s.key))) {
    const oldPrev = g.prev && was.get(g.prev.key)
    const oldNext = g.next && was.get(g.next.key)
    // 上面没有老邻居、或老邻居都在屏外：这一片是换窗口带进来的，不是展开出来的
    if (!oldPrev || (!opening && !oldNext)) continue
    const bottom = bottomOf(g.rows.at(-1)!)
    const lift = oldPrev.top - g.prev!.top
    const edge = oldNext ? oldNext.top - g.next!.top : lift - (bottom - g.rows[0]!.top)
    for (const s of g.rows) {
      revealed.set(s.key, { lift, edge, bottom })
      if (near(s.top, s.height)) for (const part of s.el.querySelectorAll<HTMLElement>(':scope > .left, :scope > .blk-flow')) fade(part, [{ opacity: 0 }, { opacity: 1 }], ms * 0.7)
    }
  }
  // 行自己长高（展开身体）：同一条边揭开它，不然整个身体当场露出来，和还没让开的行叠在一起
  after.forEach((s, i) => {
    const old = was.get(s.key)
    if (!old || s.height - old.height < 0.5) return
    const lift = shiftOf.get(s.key)!
    const next = after[i + 1]
    const oldNext = next && was.get(next.key)
    revealed.set(s.key, { lift, edge: oldNext ? oldNext.top - next.top : lift - (s.height - old.height), bottom: bottomOf(s) })
  })
  for (const s of after) {
    const base = secShift.get(s.sec)!
    const cut = revealed.get(s.key)
    const from = cut?.lift ?? shiftOf.get(s.key)!
    if (!cut && Math.abs(from - base) < 0.5) continue
    if (!seen(s.top, s.height, from)) continue
    play(s.el, (p) => {
      const transform = `translateY(${rest(from, p) - rest(base, p)}px)`
      if (!cut) return { transform }
      // 不夹在 0 与行高之间：夹了就不再是直线，两次采样之间边会和下面那行差出几像素
      return { transform, clipPath: `inset(0 ${SIDE} ${bottomOf(s) + rest(from, p) - (cut.bottom + rest(cut.edge, p))}px ${SIDE})` }
    })
  }
  followers.forEach((f, i) => {
    const r = f.el.getBoundingClientRect()
    if (!seen(r.top, r.height, f.from)) return
    play(f.el, (p) => ({ transform: `translateY(${rest(f.from, p)}px)` }))
    // 外层的行当场变矮了，线到下面那一行之间空着：由下面那行往上接
    const rails = i === 0 && f.from > 0 && r.height > 0 ? f.el.querySelector<HTMLElement>(':scope > .rails') : null
    if (rails) play(rails, (p) => ({ transform: `scaleY(${(r.height + rest(f.from, p)) / r.height})` }))
  })

  // 收起的东西：副本留在原处，被滑上来的边盖住
  const host = container.parentElement
  /** `from`：副本从哪里起才露出来（身体的副本上半截与还在的那一行重合） */
  const cover = (rows: readonly HTMLElement[], top: number, bottom: number, next: Spot | undefined, prev: { old: Spot; now: Spot }, from = 0): void => {
    if (!host || !near(top, bottom - top)) return
    const layer = ghostLayer(container, host, top, Math.max(0, bottom - top))
    layer.append(...rows)
    extras.push(layer)
    const drop = prev.now.top - prev.old.top
    const nextNow = next && now.get(next.key)
    play(layer, (p) => {
      const y = drop + rest(-drop, p)
      const cut = nextNow ? bottom + y - (nextNow.top + rest(next.top - nextNow.top, p) - (next.top - bottom)) : bottom - top - from - rest(bottom - top - from, p)
      return { clipPath: `inset(${from}px ${SIDE} ${cut}px ${SIDE})`, transform: `translateY(${y}px)` }
    }, { fill: 'forwards' })
  }
  for (const g of groups(before, (s) => !now.has(s.key))) {
    const newPrev = g.prev && now.get(g.prev.key)
    if (!newPrev) continue
    const top = g.rows[0]!.top
    cover(g.rows.filter((s) => near(s.top, s.height)).map((s) => placed(copyOf(s.el), s.top - top)), top, bottomOf(g.rows.at(-1)!), g.next, { old: g.prev!, now: newPrev })
  }
  const bodyNow = bodySpot && now.get(bodySpot.key)
  if (bodyCopy && bodyNow && bodySpot.height - bodyNow.height > 0.5) {
    cover([placed(bodyCopy, 0)], bodySpot.top, bottomOf(bodySpot), before[before.indexOf(bodySpot) + 1], { old: bodySpot, now: bodyNow }, bodyNow.height)
  }

  for (const s of after) {
    const old = was.get(s.key)
    if (!old) continue
    // 父行自己那截线：收到底才撤，展开时补进来。当场有当场无，块标和子行的线之间就断一截
    if (s.rail && !old.rail) fade(s.rail, [{ opacity: 0 }, { opacity: 1 }], ms * 0.3)
    else if (old.rail && !s.rail) {
      const rail = old.rail.cloneNode(true) as HTMLElement
      rail.style.display = 'block'
      rail.style.pointerEvents = 'none'
      s.el.append(rail)
      extras.push(rail)
      fade(rail, [{ opacity: 1 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }])
    }
    // 三角：收起与展开换的是一颗新节点，自己的过渡接不上
    if (old.collapsed === s.collapsed) continue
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
    for (const el of extras) el.remove()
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

/** 只供看的副本：认不出是哪一块，也不能编辑 */
function copyOf(row: HTMLElement): HTMLElement {
  const el = row.cloneNode(true) as HTMLElement
  for (const n of [el, ...el.querySelectorAll<HTMLElement>('[data-block-id], [contenteditable]')]) {
    n.removeAttribute('data-block-id')
    n.removeAttribute('contenteditable')
  }
  // 副本里的网页与视频会重新加载、重新出声
  for (const n of el.querySelectorAll('iframe, webview, video, audio')) n.remove()
  return el
}

function placed(el: HTMLElement, top: number): HTMLElement {
  el.style.top = CSS.px(top).toString()
  return el
}
