/**
 * **缩进/反缩进的局部视觉反馈**：布局、选区、光标由命令同步落地，这里只在**受影响行**
 * 上用一段 transform 位移补视觉过渡（不参与布局、不延迟命令）。
 *
 * 为什么不用 FLIP 量整页：缩进只影响被搬块及其子树的行；只量这一批行的视口横坐标，
 * 不扫整棵树/整屏行。连续按 Tab 时先读含在播动画的当前视觉位、再取消旧动画，下一段
 * 从当前视觉位接着走（不会跳回旧落点）；prefers-reduced-motion 直接跳过并收掉旧动画。
 */
import type { BlockEditor } from './editor.ts'

const INDENT_MOTION_ID = 'qua-indent'

export interface IndentMotion {
  /** 结构写与渲染完成后调用：从捕获的旧视觉位滑到新布局位 */
  finish(): void
  /** 写失败时收口：不补动画，旧动画已取消 */
  abort(): void
}

interface RowStart {
  id: string
  el: HTMLElement
  x: number
}

function parseTime(v: string): number {
  const m = /^\s*([\d.]+)(ms|s)\s*$/.exec(v)
  if (!m) return NaN
  return m[2] === 's' ? Number(m[1]) * 1000 : Number(m[1])
}

function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function motionTokens(): { duration: number; easing: string } | null {
  const root = globalThis.document?.documentElement
  if (!root) return null
  const cs = globalThis.getComputedStyle(root)
  const duration = parseTime(cs.getPropertyValue('--ui-dur-2'))
  const easing = cs.getPropertyValue('--ui-ease-out').trim() || 'ease-out'
  if (!Number.isFinite(duration) || duration <= 0) return null
  return { duration, easing }
}

function ownAnimations(el: HTMLElement): Animation[] {
  if (typeof el.getAnimations !== 'function') return []
  return el.getAnimations().filter((a) => a.id === INDENT_MOTION_ID)
}

function cancelOwn(el: HTMLElement): void {
  for (const a of ownAnimations(el)) a.cancel()
}

/**
 * 捕获受影响行当前的视觉横坐标并取消其旧缩进动画（在结构写之前调用）。
 * `ids` 应由调用方只给「被搬块 ＋ 子树」；这里不查整屏/整树。
 */
export function captureIndentMotion(ed: BlockEditor, ids: readonly string[]): IndentMotion {
  const rows: RowStart[] = []
  for (const id of new Set(ids)) {
    const el = ed.blockEl(id)
    if (!el) continue
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue
    rows.push({ id, el, x: rect.left })
  }
  // 先读视觉位（含在播 transform）再取消，保证连续 Tab 从眼前位置续上
  for (const row of rows) cancelOwn(row.el)
  if (rows.length === 0 || prefersReducedMotion()) {
    return { finish() {}, abort() {} }
  }
  const tokens = motionTokens()
  if (!tokens) return { finish() {}, abort() {} }
  let finished = false
  return {
    finish() {
      if (finished) return
      finished = true
      for (const row of rows) {
        const el = ed.blockEl(row.id)
        if (!el) continue
        cancelOwn(el)
        const rect = el.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) continue
        const dx = row.x - rect.left
        if (Math.abs(dx) < 0.5) continue
        const anim = el.animate(
          [{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0)' }],
          { duration: tokens.duration, easing: tokens.easing },
        )
        anim.id = INDENT_MOTION_ID
      }
    },
    abort() {
      finished = true
    },
  }
}

export { INDENT_MOTION_ID }
