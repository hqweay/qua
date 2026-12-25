/**
 * 拿在手上的东西怎么跟指针：弹簧追着走，停住时轻轻过冲一下再稳住。
 *
 * 块、左栏的行、资料库的卡、查询条件都走这一份；各写各的，就有的跟手有的贴死（arch-check [72] 拦）。
 * 弹簧的软硬由各处给：块要更跟手，卡片盒要更有分量；怎么追只有这一份。
 * 坐标用视口的：边拖边滚时由 `paint` 自己换算到所在的容器，弹簧不会把滚动当成要追的距离。
 */
import { FrameClock, ROW_SPRING, stepOffset, type SpringParams, type SpringState } from '../core/infra/spring.ts'

const still = (x: number): SpringState => ({ x, v: 0 })

export class Follower {
  private x = still(0)
  private y = still(0)
  private to = { x: 0, y: 0 }
  private raf = 0
  private readonly clock = new FrameClock()

  private readonly paint: (x: number, y: number) => void

  private readonly spring: SpringParams

  constructor(paint: (x: number, y: number) => void, spring: SpringParams = ROW_SPRING) {
    this.paint = paint
    this.spring = spring
  }

  /** 当场放到这里 */
  jump(x: number, y: number): void {
    this.stop()
    this.to = { x, y }
    this.x = still(x)
    this.y = still(y)
    this.paint(x, y)
  }

  /** 朝这里追；系统减弱动态时直接到位 */
  aim(x: number, y: number): void {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return this.jump(x, y)
    this.to = { x, y }
    // 没在动也要画：滚动过后同一个视口位置对应的容器坐标已经变了
    this.paint(this.x.x, this.y.x)
    if (this.raf !== 0 || this.settled()) return
    this.clock.start()
    this.raf = requestAnimationFrame(this.frame)
  }

  stop(): void {
    cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  private settled(): boolean {
    return this.x.x === this.to.x && this.y.x === this.to.y && this.x.v === 0 && this.y.v === 0
  }

  private readonly frame = (now: number): void => {
    const dt = this.clock.tick(now)
    this.x = stepOffset(this.x, this.to.x, dt, this.spring)
    this.y = stepOffset(this.y, this.to.y, dt, this.spring)
    this.raf = this.settled() ? 0 : requestAnimationFrame(this.frame)
    this.paint(this.x.x, this.y.x)
  }
}
