import { setRowsMoving } from '../row-motion.ts'
import type { BlockEditor } from './editor.ts'
import { FOLD_CURVE } from './fold-motion.ts'

const running = new WeakMap<HTMLElement, Animation[]>()
const easing = `cubic-bezier(${FOLD_CURVE.join(',')})`

function positions(container: HTMLElement) {
  // 以正文为原点，光标引起的滚动不算行位移。只取这一层，嵌入编辑器自己补位。
  const origin = container.getBoundingClientRect().top - container.scrollTop
  const rows = new Map<string, { el: HTMLElement; y: number; top: number; bottom: number }>()
  for (const el of container.querySelectorAll<HTMLElement>(':scope > .sec > .blk[data-block-id]')) {
    const { top, bottom } = el.getBoundingClientRect()
    if (bottom > top) rows.set(el.dataset.blockId!, { el, y: top - origin, top, bottom })
  }
  return rows
}

export function withEditMotion(ed: BlockEditor, run: () => void): void {
  const { container } = ed
  if (!container?.isConnected || typeof container.animate !== 'function') return run()
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  // 先量眼前位置，再收掉上一段。命令与光标不等任何一帧。
  const before = reduced ? null : positions(container)
  for (const animation of running.get(container) ?? []) animation.cancel()
  run()
  if (!before?.size || !container.isConnected) return

  const after = positions(container)
  let common = 0
  for (const id of after.keys()) if (before.has(id)) common++
  if (!common || (common === before.size && common === after.size)) return

  const view = ed.port.box()
  const animations: Animation[] = []
  for (const [id, row] of after) {
    if (row.bottom <= view.top || row.top >= view.bottom) continue
    const old = before.get(id)
    if (!old) {
      animations.push(row.el.animate([{ opacity: 0.45 }, { opacity: 1 }], { duration: 120, easing, id: 'qua-edit' }))
      continue
    }
    // 下方文字不能盖住刚落下的光标；批量删除时也只在空档的末段补位。
    const dy = Math.max(-7, Math.min(48, old.y - row.y))
    if (Math.abs(dy) < 0.5) continue
    animations.push(row.el.animate(
      [{ transform: `translateY(${CSS.px(dy)})` }, { transform: 'translateY(0)' }],
      { duration: 170, easing, id: 'qua-edit' },
    ))
  }
  if (!animations.length) return
  running.set(container, animations)
  setRowsMoving(animations, true)
  void Promise.allSettled(animations.map((a) => a.finished)).then(() => {
    if (running.get(container) === animations) running.delete(container)
    setRowsMoving(animations, false)
  })
}
