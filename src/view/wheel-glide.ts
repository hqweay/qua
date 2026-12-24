/**
 * 鼠标滚轮一格一格的滚动，滑过去而不是拖过去。
 *
 * Chromium 自带的曲线先慢后快：滚一格，头 50ms 只走两成，手感是「拖着走」。这里起步就快、收尾才慢，
 * 连着滚时速度是连续的（弹簧，不是每格重播一段缓动）。整个应用所有滚动区走同一处。
 * 触控板与高精度滚轮送来的是连续小步，本来就顺，再加一层只会变迟钝，原样放行。
 */
import { FrameClock } from '../core/infra/spring.ts'

/** 越大越跟手：50 ⇒ 36ms 过半，约 140ms 到位 */
const OMEGA = 50
/** Windows 一格滚轮的刻度；不是它的整数倍就不是一格一格的滚轮 */
const NOTCH = 120

/** 临界阻尼走 `ms` 毫秒：`left` ＝ 还差多少（带方向），`v` ＝ 每毫秒走多少 */
export function glideStep(left: number, v: number, ms: number): { left: number; v: number } {
  const w = OMEGA / 1000
  const d = -left
  const c = v + w * d
  const e = Math.exp(-w * ms)
  const next = (d + c * ms) * e
  return { left: -next, v: (c - w * (d + c * ms)) * e }
}

export function isNotch(e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'> & { wheelDeltaY?: number }): boolean {
  if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return false
  if (e.deltaY === 0 || e.deltaX !== 0) return false
  if (e.deltaMode !== 0) return true
  const ticks = e.wheelDeltaY ?? 0
  return ticks !== 0 && ticks % NOTCH === 0
}

let el: HTMLElement | null = null
let left = 0
let v = 0
const clock = new FrameClock()
let raf = 0
/** 滚动位只存到物理像素，零头攒着下一帧用，慢慢滑的那一段才不会停住 */
let carry = 0

function stop(): void {
  cancelAnimationFrame(raf)
  raf = 0
  el = null
  left = v = carry = 0
}

function frame(now: number): void {
  if (!el?.isConnected) return stop()
  const next = glideStep(left, v, clock.tick(now) * 1000)
  const done = Math.abs(next.left) < 0.4 && Math.abs(next.v) < 0.02
  const move = left - (done ? 0 : next.left) + carry
  left = done ? 0 : next.left
  v = next.v
  const from = el.scrollTop
  // 只加增量，不写绝对位置：长文档换窗会在中途修正滚动位，写绝对值就把修正盖掉了
  if (move !== 0) el.scrollTop = from + move
  carry = move - (el.scrollTop - from)
  // 到头了，或别人在同一刻也动了它
  if (done || Math.abs(carry) > 2) return stop()
  raf = requestAnimationFrame(frame)
}

/** 让这个滚动区滑过 `dy`；还在滑就把距离往上累加 */
export function glideBy(target: HTMLElement, dy: number): void {
  if (el !== target) stop()
  el = target
  left += dy
  if (raf !== 0) return
  clock.start()
  raf = requestAnimationFrame(frame)
}

function scrollerFor(start: EventTarget | null, dy: number): HTMLElement | null {
  for (let n = start instanceof Element ? start : null; n; n = n.parentElement) {
    if (!(n instanceof HTMLElement) || n.scrollHeight <= n.clientHeight + 1) continue
    const s = getComputedStyle(n)
    if (!/(auto|scroll)/.test(s.overflowY)) continue
    const room = dy > 0 ? n.scrollHeight - n.clientHeight - n.scrollTop > 1 : n.scrollTop > 0
    if (room) return n
    // 到头不往外传的面（浮层、菜单）：交给浏览器，它会原地吞掉
    if (s.overscrollBehaviorY !== 'auto') return null
  }
  return null
}

export function installWheelGlide(): void {
  if (/Mac|iPhone|iPad/.test(navigator.platform)) return
  const still = matchMedia('(prefers-reduced-motion: reduce)')
  window.addEventListener('wheel', (e) => {
    if (still.matches || e.defaultPrevented || !isNotch(e)) return stop()
    // 正在滑的那一块继续接着：滑到头也不突然改滚外面那层
    const gliding = el !== null && e.target instanceof Node && el.contains(e.target) ? el : null
    const target = gliding ?? scrollerFor(e.target, e.deltaY)
    if (!target) return
    e.preventDefault()
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * target.clientHeight : e.deltaY
    glideBy(target, dy)
  }, { passive: false })
  // 手换了动作（按下、按键跳转）就让位
  for (const type of ['pointerdown', 'keydown'] as const) window.addEventListener(type, stop, { capture: true, passive: true })
}
