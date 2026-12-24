import { setRowsMoving } from './row-motion.ts'
import { ROW_SPRING, stepOffset, type SpringState } from '../core/infra/spring.ts'

/** 弹簧位移场：元素 → 当前偏移，停稳即清掉内联样式 */
export class Offsets {
  private readonly live = new Map<HTMLElement, { x: SpringState; y: SpringState; tx: number; ty: number }>()
  private raf = 0
  private last = 0
  /** 每次画完叫一声：跟着这些行走的东西（层级线）要同一帧对上 */
  after: (() => void) | null = null

  current(el: HTMLElement): { x: number; y: number } {
    const o = this.live.get(el)
    return { x: o?.x.x ?? 0, y: o?.y.x ?? 0 }
  }

  aim(el: HTMLElement, ty: number, tx = 0): void {
    const o = this.live.get(el)
    if (o) {
      o.tx = tx
      o.ty = ty
    } else if (tx !== 0 || ty !== 0) this.live.set(el, { x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, tx, ty })
    this.run()
  }

  /** 直接放到这里（跟着指针走，不走弹簧） */
  place(el: HTMLElement, x: number, y: number): void {
    this.live.set(el, { x: { x, v: 0 }, y: { x: y, v: 0 }, tx: x, ty: y })
    this.paint(el, x, y)
  }

  /** 从偏移处滑回布局位 */
  glide(el: HTMLElement, x: number, y: number): void {
    if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) return
    this.live.set(el, { x: { x, v: 0 }, y: { x: y, v: 0 }, tx: 0, ty: 0 })
    this.paint(el, x, y)
    this.run()
  }

  clear(): void {
    if (this.raf !== 0) cancelAnimationFrame(this.raf)
    this.raf = 0
    for (const el of this.live.keys()) el.style.transform = ''
    this.live.clear()
    setRowsMoving(this, false)
  }

  private paint(el: HTMLElement, x: number, y: number): void {
    el.style.transform = x === 0 && y === 0 ? '' : `translate(${CSS.px(x).toString()}, ${CSS.px(y).toString()})`
  }

  private run(): void {
    if (this.raf !== 0 || this.live.size === 0) return
    setRowsMoving(this, true)
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.frame)
  }

  private readonly frame = (now: number): void => {
    const dt = Math.max(0, (now - this.last) / 1000)
    this.last = now
    let moving = false
    for (const [el, o] of this.live) {
      if (!el.isConnected) {
        this.live.delete(el)
        continue
      }
      o.x = stepOffset(o.x, o.tx, dt, ROW_SPRING)
      o.y = stepOffset(o.y, o.ty, dt, ROW_SPRING)
      this.paint(el, o.x.x, o.y.x)
      if (o.x.v !== 0 || o.y.v !== 0 || o.x.x !== o.tx || o.y.x !== o.ty) moving = true
      else if (o.tx === 0 && o.ty === 0) this.live.delete(el)
    }
    this.after?.()
    this.raf = moving ? requestAnimationFrame(this.frame) : 0
    if (!moving) setRowsMoving(this, false)
  }
}
