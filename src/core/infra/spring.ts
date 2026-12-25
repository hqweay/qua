/** 弹簧积分（纯数值，无 DOM）：动效与拖拽让位共用这一份，参数各自给。 */

export interface SpringParams {
  readonly k: number
  readonly c: number
}

export interface SpringState {
  x: number
  v: number
}

/** 半隐式欧拉一步：稳定、可中断；dt 单位秒。 */
export function stepSpring(s: SpringState, target: number, p: SpringParams, dt: number): SpringState {
  const a = -p.k * (s.x - target) - p.c * s.v
  const v = s.v + a * dt
  return { x: s.x + v * dt, v }
}

/** 拖拽时行的让位与落定：近临界阻尼，约 0.2 秒到位、几乎不过冲 */
export const ROW_SPRING: SpringParams = { k: 420, c: 31 }

/** 拎在手上的块：匀速拖时只落后指针约 30ms（上面那根约 75ms），停手的过冲一样轻 */
export const HAND_SPRING: SpringParams = { k: 2500, c: 80 }

/** 一个子步最长多久：再长，最硬的那根弹簧会发散 */
const STEP = 0.008

/**
 * 弹簧走过 `dtSec` 这么久：时间切成小步走完，一秒都不省。
 *
 * 把长帧截短（「一帧最多算 32ms」）会让动画按帧数走：电脑一忙，0.2 秒的动作拖成三秒的慢镜头。
 */
export function advanceSpring(s: SpringState, target: number, p: SpringParams, dtSec: number): SpringState {
  const steps = Math.max(1, Math.ceil(dtSec / STEP))
  let next = s
  for (let i = 0; i < steps; i++) next = stepSpring(next, target, p, dtSec / steps)
  return next
}

/** 位移弹簧走一帧（像素）：足够近就吸到目标，不留半像素尾巴 */
export function stepOffset(s: SpringState, target: number, dtSec: number, p: SpringParams = ROW_SPRING): SpringState {
  const next = advanceSpring(s, target, p, dtSec)
  return Math.abs(next.x - target) < 0.1 && Math.abs(next.v) < 2 ? { x: target, v: 0 } : next
}

/** 进度弹簧走一帧（0..1 量级）：像素那套吸附阈值对它太粗 */
export function stepUnit(s: SpringState, target: number, dtSec: number, p: SpringParams): SpringState {
  const next = advanceSpring(s, target, p, dtSec)
  return Math.abs(next.x - target) < 0.002 && Math.abs(next.v) < 0.03 ? { x: target, v: 0 } : next
}

/**
 * 逐帧动画的表：每帧问它「过去了多久」。
 *
 * 头一帧只算一帧的量：起跑那一下常常刚写完库、刚重排，把那段耗时也算进来，动画一露面就已经走掉一截。
 * 之后有多久算多久；切到后台一分钟再回来，一秒也够任何一根弹簧停稳。
 */
export class FrameClock {
  private last: number | null = null

  start(): void {
    this.last = null
  }

  /** 秒 */
  tick(now: number): number {
    const dt = this.last === null ? 1 / 60 : Math.min(1, Math.max(0, (now - this.last) / 1000))
    this.last = now
    return dt
  }
}
