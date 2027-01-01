import { layoutOf, setRatio, type PaneId, type SplitNode } from '../../core/views/split-layout.ts'
import { captureSplitDrag } from './split-motion.ts'

export function resizeSplit(
  start: PointerEvent, stage: HTMLElement, root: SplitNode, minimized: ReadonlySet<PaneId>, path: string,
  preview: (layout: ReturnType<typeof layoutOf>, first: boolean) => void, finish: (ratio: number | null) => void,
): (() => void) | undefined {
  const initial = layoutOf(root, minimized)
  const divider = initial.dividers.find(d => d.path === path)
  if (!divider) return
  const box = stage.getBoundingClientRect()
  const row = divider.dir === 'row'
  const extent = row ? box.width : box.height
  if (extent <= 0) return
  const axis = row ? 'clientX' : 'clientY'
  const edge = row ? 'x' : 'y'
  const handle = start.currentTarget as HTMLElement
  let frame: number | undefined
  let distance: number | undefined

  const offset = (e: PointerEvent) => {
    const delta = e[axis] - start[axis]
    return distance === undefined && Math.abs(delta) < 3 ? undefined : delta
  }
  const change = (delta: number | undefined) => {
    if (!delta) return null
    // 热区比分隔线宽，保留按下时的偏移。隐藏格也保留原分隔条的比例区间。
    const ratio = (divider[edge] - divider.from + delta / extent) / divider.span
    const layout = layoutOf(setRatio(root, path, ratio), minimized)
    const moved = layout.dividers.find(d => d.path === path)!
    return moved[edge] === divider[edge] ? null : { layout, ratio }
  }

  handle.dataset.active = '1'
  return captureSplitDrag(start, e => {
    const first = distance === undefined
    distance = offset(e)
    if (distance === undefined || frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      preview(change(distance)?.layout ?? initial, first)
    })
  }, up => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    delete handle.dataset.active
    const next = up && change(offset(up))
    if (!next && distance !== undefined) preview(initial, false)
    finish(next?.ratio ?? null)
  })
}
