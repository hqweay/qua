import { layoutOf, reorderPane, turnPanePair, type PaneId, type PaneRect, type SplitNode } from '../../core/views/split-layout.ts'
import { raiseShield } from '../../view/drag-shield.ts'
import { Follower } from '../../view/follow.ts'

const reduced = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches
const translate = (x: number, y: number): string => `translate(${CSS.px(x)}, ${CSS.px(y)})`

export function stopPaneMotion(el: HTMLElement): void {
  for (const a of el.getAnimations()) {
    if (a.id !== 'qua-split') continue
    a.onfinish = null
    a.cancel()
  }
  delete el.dataset.flying
}

/** 先提交几何和焦点。收起时保留原面板的最后一帧，指针和键盘已经让给可见面板。 */
export function movePanes(panes: HTMLElement[], apply: () => void, pill?: () => HTMLElement | undefined): void {
  if (reduced()) {
    panes.forEach(stopPaneMotion)
    return apply()
  }
  const chip = pill?.()?.getBoundingClientRect()
  const before = panes.map((el) => ({
    rect: el.hidden && !el.dataset.flying ? chip : el.getBoundingClientRect(),
    opacity: el.dataset.flying ? getComputedStyle(el).opacity : el.hidden ? '0.12' : '1',
    hidden: el.hidden,
  }))
  apply()
  const dest = pill?.()?.getBoundingClientRect()
  const style = getComputedStyle(document.documentElement)
  const time = style.getPropertyValue('--ui-dur-2').trim()
  const duration = Number.parseFloat(time) * (time.endsWith('ms') ? 1 : 1000)
  const easing = style.getPropertyValue('--ui-ease-out').trim()
  for (const [i, el] of panes.entries()) {
    const { rect: prev, opacity, hidden } = before[i]!
    if (!prev || !el.isConnected) continue
    stopPaneMotion(el)
    if (el.hidden && !dest) continue
    if (el.hidden !== hidden) el.dataset.flying = '1'
    const now = el.getBoundingClientRect()
    const scale = el.currentCSSZoom
    const frame = (r: DOMRect, opacity: string): Keyframe => {
      const x = r.width / now.width
      const y = r.height / now.height
      // 换向时按面积等比过渡，避免把新排版的文字拉扁。收起和还原仍贴合胶囊轮廓。
      const size = pill ? `scale(${x}, ${y})` : `scale(${Math.sqrt(x * y)})`
      return { transform: `${translate((r.left - now.left) / scale, (r.top - now.top) / scale)} ${size}`, opacity }
    }
    const next = el.hidden ? dest! : now
    if (!now.width || !now.height || !(duration > 0) ||
      (prev.x === next.x && prev.y === next.y && prev.width === next.width && prev.height === next.height)) {
      delete el.dataset.flying
      continue
    }
    const a = el.animate([frame(prev, opacity), frame(next, el.hidden ? '0.12' : '1')], { duration, easing, id: 'qua-split' })
    a.onfinish = () => { delete el.dataset.flying }
  }
}

export function captureSplitDrag(
  start: PointerEvent, move: (e: PointerEvent) => void, finish: (e: PointerEvent | null) => void,
): () => void {
  const handle = start.currentTarget as HTMLElement
  const events = new AbortController()
  const opts = { signal: events.signal, capture: true }
  const end = (e: PointerEvent | null): void => {
    if (events.signal.aborted) return
    events.abort()
    if (handle.hasPointerCapture(start.pointerId)) handle.releasePointerCapture(start.pointerId)
    finish(e)
  }
  const cancel = (): void => end(null)
  start.preventDefault()
  handle.setPointerCapture(start.pointerId)
  handle.addEventListener('pointermove', (e) => { if (e.pointerId === start.pointerId) move(e) }, opts)
  handle.addEventListener('pointerup', (e) => { if (e.pointerId === start.pointerId) end(e) }, opts)
  for (const type of ['pointercancel', 'lostpointercapture'] as const) {
    handle.addEventListener(type, (e) => { if (e.pointerId === start.pointerId) cancel() }, opts)
  }
  window.addEventListener('blur', cancel, { signal: events.signal })
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopImmediatePropagation()
    cancel()
  }, opts)
  return cancel
}

interface PaneDrag {
  stage: HTMLElement
  root: SplitNode
  minimized: ReadonlySet<PaneId>
  element: (id: PaneId) => HTMLElement
  preview: (slot: PaneRect | null, neighbors: PaneRect[]) => void
  finish: (result: { kind: 'click' | 'cancel' } | { kind: 'move'; next: SplitNode }) => void
}

type Turn = 'first' | 'last'
const CROSSING = 10

function turnEdge(start: PointerEvent, box: DOMRect, row: boolean) {
  const axis = row ? 'clientY' : 'clientX'
  const along = row ? 'clientX' : 'clientY'
  const edge = (e: PointerEvent, b: DOMRect, hold: Turn | null): Turn | null => {
    const at = row ? e.clientY - b.top : e.clientX - b.left
    const span = row ? b.height : b.width
    if (at < span * 0.2 + (hold === 'first' ? CROSSING : 0)) return 'first'
    if (span - at < span * 0.2 + (hold === 'last' ? CROSSING : 0)) return 'last'
    return null
  }
  // 手柄本就靠边。沿抬头或左边平移仍可换位，离开起始边带或明确朝边缘拉才换向。
  let blocked = edge(start, box, null)
  return (e: PointerEvent, b: DOMRect, over: Turn | null): Turn | null => {
    const side = edge(e, b, blocked ?? over)
    if (blocked && side === blocked) {
      const toward = (e[axis] - start[axis]) * (side === 'first' ? -1 : 1)
      if (toward < CROSSING || toward < Math.abs(e[along] - start[along])) return null
    }
    blocked = null
    return side
  }
}

export function dragPane(start: PointerEvent, from: PaneId, deps: PaneDrag): () => void {
  const { stage, root, minimized, element, finish } = deps
  const pane = element(from)
  const { panes: slots, dividers } = layoutOf(root, minimized)
  const panes = slots.map((s) => element(s.id))
  const neighbors = slots.filter((s) => s.id !== from)
  const turn = slots.length === 2 ? turnEdge(start, stage.getBoundingClientRect(), dividers[0]!.dir === 'row') : null
  const scale = stage.currentCSSZoom
  const factor = reduced() ? 1 : 0.86
  const initial = pane.getBoundingClientRect()
  const fx = (start.clientX - initial.left) / initial.width
  const fy = (start.clientY - initial.top) / initial.height
  const hand = new Follower((dx, dy) => {
    pane.style.transform = `${translate(dx / scale, dy / scale)} scale(${factor})`
  })
  const home = slots.find((s) => s.id === from)!
  let over: PaneRect | Turn | null = null
  let next = root
  let shield: HTMLElement | undefined
  const hit = (e: PointerEvent, b: DOMRect): PaneRect | Turn | null => {
    const x = (e.clientX - b.left) / b.width
    const y = (e.clientY - b.top) / b.height
    const slot = slots.find((s) => x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h)
    if (!slot) return null
    const edge = turn?.(e, b, typeof over === 'string' ? over : null)
    if (edge) return edge
    const prev = typeof over === 'string' ? home : over ?? home
    if (slot === prev) return slot
    // 回弹中接抓，按下点可能已经在别格。第一次必须同时越过按下点和原边界，之后只看上次落点。
    const margin = Math.min(CROSSING, slot.w * b.width / 4, slot.h * b.height / 4)
    const crossed = (at: number, down: number, lo: number, hi: number): boolean =>
      (at <= lo - margin && (over !== null || at <= down - margin)) ||
      (at >= hi + margin && (over !== null || at >= down + margin))
    return crossed(e.clientX, start.clientX, b.left + prev.x * b.width, b.left + (prev.x + prev.w) * b.width) ||
      crossed(e.clientY, start.clientY, b.top + prev.y * b.height, b.top + (prev.y + prev.h) * b.height) ? slot : over && prev
  }
  const moved = (e: PointerEvent): boolean => Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) >= 4
  const move = (e: PointerEvent): void => {
    if (!shield) {
      if (!moved(e)) return
      shield = raiseShield('grabbing')
      panes.forEach(stopPaneMotion)
      pane.dataset.lifted = '1'
    }
    const box = stage.getBoundingClientRect()
    // 以按下的相对位置为锚，连着上次归位动画再次抓起时也对得上。
    hand.jump(
      e.clientX - box.left - (home.x + home.w * fx * factor) * box.width,
      e.clientY - box.top - (home.y + home.h * fy * factor) * box.height,
    )
    const target = hit(e, box)
    if (target === over) return
    over = target
    const previous = next
    next = typeof target === 'string'
      ? turnPanePair(root, minimized, target === 'first' ? from : neighbors[0]!.id) ?? root
      : reorderPane(root, from, target?.id ?? from, minimized)
    if (next === previous) return
    const preview = layoutOf(next, minimized).panes
    movePanes(panes.filter((el) => el !== pane), () => {
      deps.preview(next === root ? null : preview.find((s) => s.id === from)!, preview.filter((s) => s.id !== from))
    })
  }
  return captureSplitDrag(start, move, (e) => {
    if (!shield) return finish({ kind: e && !moved(e) ? 'click' : 'cancel' })
    const commit = e && next !== root && hit(e, stage.getBoundingClientRect()) === over
    shield.remove()
    movePanes(panes, () => {
      delete pane.dataset.lifted
      pane.style.removeProperty('transform')
      deps.preview(null, commit ? [] : neighbors)
      finish(commit ? { kind: 'move', next } : { kind: 'cancel' })
    })
  })
}
