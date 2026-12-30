export function trackPointerResize(
  target: Window,
  pointerId: number,
  startX: number,
  startWidth: number,
  preview: (width: number) => void,
  finish: (width: number | null) => void,
): () => void {
  const controller = new AbortController()
  let width = startWidth
  const at = (x: number): number => Math.max(60, Math.min(480, startWidth + x - startX))
  const stop = (): void => controller.abort()
  const restore = (): void => {
    if (width !== startWidth) preview(startWidth)
    width = startWidth
  }
  target.addEventListener('pointermove', (event) => {
    if (event.pointerId !== pointerId) return
    width = at(event.clientX)
    preview(width)
  }, { signal: controller.signal })
  target.addEventListener('pointerup', (event) => {
    if (event.pointerId !== pointerId) return
    stop()
    const next = at(event.clientX)
    if (next === startWidth) restore()
    else {
      if (next !== width) preview(next)
      width = next
    }
    finish(next === startWidth ? null : next)
  }, { signal: controller.signal })
  target.addEventListener('pointercancel', (event) => {
    if (event.pointerId !== pointerId) return
    stop()
    restore()
    finish(null)
  }, { signal: controller.signal })
  return stop
}
