/**
 * 「资料库长文原型」动效参数（纯数值，无 DOM）。
 *
 * 纸叠卡三张纸的弹簧取自 Quiet 学习报告实测参数：
 *   open(260, 21) · papers(320, 21)/(230, 18)/(170, 15.5) · dip(520, 15)
 * 三张纸 90% 到位约 133 / 158 / 183ms；浮层/开关走固定时长。
 */

export interface SpringParams {
  readonly k: number
  readonly c: number
}

export const LIB_SPRINGS = {
  open: { k: 260, c: 21 },
  papers: [
    { k: 320, c: 21 },
    { k: 230, c: 18 },
    { k: 170, c: 15.5 },
  ],
  dip: { k: 520, c: 15 },
} as const satisfies {
  open: SpringParams
  papers: readonly SpringParams[]
  dip: SpringParams
}

/** 浮层/开关的固定时长（ms）；Toast 从底滑入。 */
export const LIB_DURATIONS = {
  menu: 100,
  tooltip: 150,
  toggle: 180,
  toast: 400,
  toastHold: 4000,
} as const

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

/** 从 0 出发、朝 1 走，首次达到 threshold 的毫秒数（1ms 步长）。 */
export function springReachMs(p: SpringParams, threshold = 0.9): number {
  let s: SpringState = { x: 0, v: 0 }
  const dt = 0.001
  for (let ms = 1; ms <= 5000; ms++) {
    s = stepSpring(s, 1, p, dt)
    if (s.x >= threshold) return ms
  }
  return Infinity
}

/** 三张纸 90% 到位时间（测试与实测读数共用这一份）。 */
export function paperReachMs(): number[] {
  return LIB_SPRINGS.papers.map((p) => springReachMs(p, 0.9))
}

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'
