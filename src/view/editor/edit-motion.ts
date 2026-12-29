import { structuralOf } from '../../core/kb/changes.ts'
import type { Op } from '../../core/kb/types.ts'
import { editSpanOf } from '../../core/model/annos.ts'
import { setRowsMoving } from '../row-motion.ts'
import { readRuns } from './dom-text.ts'
import type { BlockEditor } from './editor.ts'
import { curveAt, FOLD_CURVE } from './fold-motion.ts'
import { rangeAtSpan, type PlainSpan } from './hit-paint.ts'

const running = new WeakMap<HTMLElement, Animation[]>()
const easing = `cubic-bezier(${FOLD_CURVE.join(',')})`
// 与折叠同一条曲线。逐帧贴齐物理像素，避免深色背景上的文字在两行像素之间忽明忽暗。
const MIN_STEPS = 24
const MAX_STEPS = 96
const progressBySteps = new Map<number, number[]>()
const opening = { duration: 192, id: 'qua-edit' }

function progressFor(distance: number, dpr: number): number[] {
  const steps = Math.min(MAX_STEPS, Math.max(MIN_STEPS, Math.ceil(Math.abs(distance) * dpr)))
  let progress = progressBySteps.get(steps)
  if (!progress) {
    progress = Array.from({ length: steps + 1 }, (_, i) => curveAt(i / steps))
    progressBySteps.set(steps, progress)
  }
  return progress
}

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
  const dpr = window.devicePixelRatio || 1
  const remaining = (dy: number, p: number) => Math.round(dy * (1 - p) * dpr) / dpr
  // 从后往前看：新行下面那条旧行让出了多少空间，决定新内容能露出多少。
  let edge: { y: number; dy: number } | undefined
  for (const [id, row] of [...after].reverse()) {
    const old = before.get(id)
    const dy = old ? Math.min(48, old.y - row.y) : 0
    if (old) edge = { y: row.y, dy }
    if (row.bottom + Math.max(0, dy) <= view.top || row.top + Math.min(0, dy) >= view.bottom) continue
    if (!old) {
      const next = edge
      const blank = row.el.dataset.markerQuiet === '1'
      const progress = progressFor(next?.dy ?? 0, dpr)
      const frames = progress.map((p) => {
        if (blank) return { opacity: 0.6 + 0.4 * p }
        if (!next || next.dy >= 0) return { opacity: p }
        const room = (next.y + remaining(next.dy, p) - row.y) / (row.bottom - row.top)
        return { opacity: Math.max(0, Math.min(p, 2 * room - 1)) }
      })
      const animation = row.el.animate(frames, { ...opening, easing: `steps(${progress.length - 1}, end)` })
      animations.push(animation)
      continue
    }
    if (Math.abs(dy) < 0.5) continue
    if (dy < 0) {
      const progress = progressFor(dy, dpr)
      const frames = progress.map((p) => ({ transform: `translateY(${CSS.px(remaining(dy, p))})` }))
      const animation = row.el.animate(frames, { ...opening, easing: `steps(${progress.length - 1}, end)` })
      animations.push(animation)
      continue
    }
    const animation = row.el.animate(
      [{ transform: `translateY(${CSS.px(dy)})` }, { transform: 'translateY(0)' }],
      { duration: 170, easing, id: 'qua-edit' },
    )
    animations.push(animation)
  }
  if (!animations.length) return
  running.set(container, animations)
  setRowsMoving(animations, true)
  void Promise.allSettled(animations.map((a) => a.finished)).then(() => {
    if (running.get(container) === animations) running.delete(container)
    setRowsMoving(animations, false)
  })
}

/** 两条历史路径都在回放前读旧正文。删字撤回只标记补回的区间，整行不重播入场。 */
export function withHistoryMotion(ed: BlockEditor, dir: 'undo' | 'redo', ops: readonly Op[], run: () => void): void {
  if (structuralOf(ops)) return withEditMotion(ed, run)
  if (dir !== 'undo' || !ed.container?.isConnected || matchMedia('(prefers-reduced-motion: reduce)').matches) return run()
  const restored = new Map<string, PlainSpan>()
  for (const op of ops) {
    if (op.e !== 'block' || op.op !== 'upsert' || !op.value.content) continue
    const tx = ed.txEl(op.id)
    if (!tx) continue
    const { from, inserted } = editSpanOf(readRuns(tx, op.value.content), op.value.content)
    if (inserted) restored.set(op.id, { start: from, end: from + inserted })
  }
  run()
  for (const [id, span] of restored) {
    const row = ed.blockEl(id)
    const tx = ed.txEl(id)
    if (!row || !tx) continue
    const box = row.getBoundingClientRect()
    for (const rect of rangeAtSpan(tx, span)?.getClientRects() ?? []) {
      if (!rect.width || !rect.height) continue
      // 装饰放在正文外，不能拆开文本节点或改变原有选区。
      const mark = document.createElement('span')
      mark.className = 'restored-text'
      mark.setAttribute('aria-hidden', 'true')
      mark.contentEditable = 'false'
      mark.style.left = CSS.px(rect.left - box.left).toString()
      mark.style.top = CSS.px(rect.top - box.top).toString()
      mark.style.width = CSS.px(rect.width).toString()
      mark.style.height = CSS.px(rect.height).toString()
      row.append(mark)
      const a = mark.animate([{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }], { id: 'qua-restore-text', duration: 280 })
      const remove = () => mark.remove()
      void a.finished.then(remove, remove)
    }
  }
}
