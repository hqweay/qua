/**
 * **缩进/反缩进的局部视觉反馈**：布局、选区、光标由命令同步落地，这里只在**受影响行**
 * 上用一段 transform 位移补视觉过渡（不参与布局、不延迟命令）。
 *
 * 缩进通过 `.blk` 的 `padding-left` 表达，`.blk` 自身左缘不动，所以视觉横坐标必须读
 * `getBoundingClientRect().left + paddingLeft`（同时包含在播 transform 与布局缩进，
 * 也能跨越 `reconcileRows` 的行节点替换）。只量调用方传入的「被搬块＋子树」，
 * 不扫整棵树/整屏行。
 */
import type { BlockEditor } from './editor.ts'
import { outer } from './rail-stitch.ts'

const INDENT_MOTION_ID = 'qua-indent'
/** 缩进横移独立取 260ms，不拉长全局 --ui-dur-2（200ms，服务浮层/抽屉） */
const INDENT_MOTION_DURATION_MS = 260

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

function motionEasing(): string {
  const root = globalThis.document?.documentElement
  if (!root || typeof globalThis.getComputedStyle !== 'function') return 'ease-out'
  return globalThis.getComputedStyle(root).getPropertyValue('--ui-ease-out').trim() || 'ease-out'
}

function paddingLeftPx(el: HTMLElement): number {
  if (typeof globalThis.getComputedStyle !== 'function') return 0
  const raw = globalThis.getComputedStyle(el).paddingLeft
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) ? n : 0
}

function ownAnimations(el: HTMLElement): Animation[] {
  if (typeof el.getAnimations !== 'function') return []
  return el.getAnimations().filter((a) => a.id === INDENT_MOTION_ID)
}

function cancelOwn(el: HTMLElement): void {
  for (const a of ownAnimations(el)) a.cancel()
  for (const rail of railsOf(el, Infinity)) for (const a of ownAnimations(rail)) a.cancel()
}

const railsOf = (el: HTMLElement, depth: number): HTMLElement[] => (typeof el.querySelectorAll === 'function' ? outer(el, depth) : [])

/**
 * 捕获受影响行当前的视觉横坐标并取消其旧缩进动画（在结构写之前调用）。
 * `ids` 应由调用方只给「被搬块 ＋ 子树」；这里不查整屏/整树。
 */
export function captureIndentMotion(ed: BlockEditor, ids: readonly string[]): IndentMotion {
  const uniqueIds = [...new Set(ids)]
  if (uniqueIds.length === 0 || !globalThis.document?.documentElement) {
    return { finish() {}, abort() {} }
  }
  const rows: RowStart[] = []
  for (const id of uniqueIds) {
    const el = ed.blockEl(id)
    if (!el) continue
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue
    rows.push({ id, el, x: rect.left + paddingLeftPx(el) })
  }
  // 先读全部视觉位（含在播 transform）再取消，保证连续按键无跳变续上且不交替读写布局
  for (const row of rows) cancelOwn(row.el)
  if (rows.length === 0) {
    return { finish() {}, abort() {} }
  }
  const easing = motionEasing()
  let finished = false
  return {
    finish() {
      if (finished) return
      finished = true
      const movers: { el: HTMLElement; dx: number }[] = []
      const seenEls = new Set<HTMLElement>()
      for (const row of rows) {
        const el = ed.blockEl(row.id)
        if (!el || seenEls.has(el)) continue
        seenEls.add(el)
        cancelOwn(el)
        const rect = el.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) continue
        const dx = row.x - (rect.left + paddingLeftPx(el))
        if (Math.abs(dx) < 0.5) continue
        movers.push({ el, dx })
      }
      const root = Math.min(...movers.map((m) => Number(m.el.dataset?.depth ?? 0)))
      for (const { el, dx } of movers) {
        const anim = el.animate(
          [{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0)' }],
          { duration: INDENT_MOTION_DURATION_MS, easing },
        )
        anim.id = INDENT_MOTION_ID
        // 外层的层级线是别人的，不跟着这一行滑：反向抵消，它就一直停在自己那一列
        for (const rail of railsOf(el, root)) {
          rail.animate([{ transform: `translateX(${-dx}px)` }, { transform: 'translateX(0)' }], { duration: INDENT_MOTION_DURATION_MS, easing }).id = INDENT_MOTION_ID
        }
      }
    },
    abort() {
      finished = true
    },
  }
}

export { INDENT_MOTION_DURATION_MS, INDENT_MOTION_ID }
