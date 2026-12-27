/**
 * **浮窗摆在哪、多大**（纯几何）：拖动、八个方向改大小、放不下时收回来。
 *
 * 没拖过没改过就没有对应的格：位置缺席 ＝ 居中，大小缺席 ＝ 随内容。
 */
export interface WindowFrame {
  x?: number
  y?: number
  w?: number
  h?: number
}

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface FrameLimits {
  view: { w: number; h: number }
  min: { w: number; h: number }
}

/** `move` 或边角：`n`／`se` 这类字母组合说的是拖着哪条边 */
export const FRAME_EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const
export type FrameGrip = 'move' | (typeof FRAME_EDGES)[number]

/** 离屏幕边留的缝 */
export const FRAME_GAP = 8

const between = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, Math.max(lo, hi)))

/** 收回屏幕里：换了小显示器、窗口变窄，都不能让它跑到看不见的地方 */
export function clampBox(b: Box, { view, min }: FrameLimits): Box {
  const w = Math.min(Math.max(b.w, min.w), view.w - FRAME_GAP * 2)
  const h = Math.min(Math.max(b.h, min.h), view.h - FRAME_GAP * 2)
  return { w, h, x: between(b.x, FRAME_GAP, view.w - w - FRAME_GAP), y: between(b.y, FRAME_GAP, view.h - h - FRAME_GAP) }
}

/** 恢复时与拖动不同：放不下的旧位置回到可用区中央，而不是吸到最近的边。 */
export function restoreFrame(f: WindowFrame, natural: Box, limits: FrameLimits): { box: Box; corrected: boolean } {
  const w = f.w ?? natural.w
  const h = f.h ?? natural.h
  const box = clampBox({ x: FRAME_GAP, y: FRAME_GAP, w, h }, f.w === undefined ? { ...limits, min: { w: 0, h: 0 } } : limits)
  const hasPos = f.x !== undefined && f.y !== undefined
  const fits = w === box.w && h === box.h && (!hasPos || (
    f.x! >= FRAME_GAP && f.y! >= FRAME_GAP &&
    f.x! + w <= limits.view.w - FRAME_GAP && f.y! + h <= limits.view.h - FRAME_GAP
  ))
  box.x = hasPos && fits ? f.x! : Math.round((limits.view.w - box.w) / 2)
  box.y = hasPos && fits ? f.y! : Math.round((limits.view.h - box.h) / 2)
  return { box, corrected: !fits }
}

/** 从 `start` 拖了 (dx, dy) 之后的样子。改大小时对边不动，拖到头也不会把窗口推着走 */
export function dragBox(start: Box, grip: FrameGrip, dx: number, dy: number, limits: FrameLimits): Box {
  if (grip === 'move') return clampBox({ ...start, x: start.x + dx, y: start.y + dy }, limits)
  const { view, min } = limits
  let { x, y, w, h } = start
  if (grip.includes('e')) w = between(w + dx, min.w, view.w - FRAME_GAP - x)
  if (grip.includes('s')) h = between(h + dy, min.h, view.h - FRAME_GAP - y)
  if (grip.includes('w')) {
    const right = x + w
    w = between(w - dx, min.w, right - FRAME_GAP)
    x = right - w
  }
  if (grip.includes('n')) {
    const bottom = y + h
    h = between(h - dy, min.h, bottom - FRAME_GAP)
    y = bottom - h
  }
  return { x, y, w, h }
}

export function normalizeFrame(raw: unknown): WindowFrame {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out: WindowFrame = {}
  for (const k of ['x', 'y', 'w', 'h'] as const) {
    const v = o[k]
    if (typeof v === 'number' && Number.isFinite(v) && (k === 'x' || k === 'y' || v > 0)) out[k] = Math.round(v)
  }
  // 位置和大小各自成对：只剩半边时按没有算
  if (out.x === undefined || out.y === undefined) {
    delete out.x
    delete out.y
  }
  if (out.w === undefined || out.h === undefined) {
    delete out.w
    delete out.h
  }
  return out
}
