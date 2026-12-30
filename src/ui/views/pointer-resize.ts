export function trackPointerResize(
  target: Window,
  pointerId: number,
  onMove: (event: PointerEvent) => void,
  onUp: (event: PointerEvent) => void,
  onCancel: () => void,
): () => void {
  const controller = new AbortController()
  const stop = (): void => controller.abort()
  target.addEventListener('pointermove', (event) => {
    if (event.pointerId === pointerId) onMove(event)
  }, { signal: controller.signal })
  target.addEventListener('pointerup', (event) => {
    if (event.pointerId !== pointerId) return
    stop()
    onUp(event)
  }, { signal: controller.signal })
  target.addEventListener('pointercancel', (event) => {
    if (event.pointerId !== pointerId) return
    stop()
    onCancel()
  }, { signal: controller.signal })
  return stop
}
