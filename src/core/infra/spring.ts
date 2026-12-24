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

/** 位移弹簧走一帧（像素）：四个子步，掉帧也不发散；足够近就吸到目标，不留半像素尾巴 */
export function stepOffset(s: SpringState, target: number, dtSec: number, p: SpringParams = ROW_SPRING): SpringState {
  const dt = Math.min(dtSec, 0.032) / 4
  let next = s
  for (let i = 0; i < 4; i++) next = stepSpring(next, target, p, dt)
  return Math.abs(next.x - target) < 0.1 && Math.abs(next.v) < 2 ? { x: target, v: 0 } : next
}
