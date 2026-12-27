/** 给浮窗接上拖动与改大小；几何在 `core/infra/window-frame.ts`，记在哪由调用方定。 */
import { restoreFrame, dragBox, FRAME_EDGES, FRAME_GAP, type Box, type FrameGrip, type WindowFrame } from '../../core/infra/window-frame.ts'

export interface WindowFrameOpts {
  /** 抓着它拖；双击回到居中、随内容的大小 */
  handle: HTMLElement
  min: { w: number; h: number }
  read: () => WindowFrame
  /** 松手才调一次 */
  save: (f: WindowFrame) => void
}

const px = (n: number): string => CSS.px(Math.round(n)).toString()

export function bindWindowFrame(win: HTMLElement, o: WindowFrameOpts): () => void {
  const ac = new AbortController()
  const { signal } = ac
  const limits = () => ({ view: { w: window.innerWidth, h: window.innerHeight }, min: o.min })
  const boxNow = (): Box => {
    const r = win.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height }
  }
  const put = (b: Box, sized: boolean): void => {
    win.dataset.placed = '1'
    win.style.left = px(b.x)
    win.style.top = px(b.y)
    win.style.width = sized ? px(b.w) : ''
    win.style.height = sized ? px(b.h) : ''
    if (sized) win.dataset.sized = '1'
    else delete win.dataset.sized
    // 大小随内容时，内容变长只能长到屏幕底边为止
    win.style.setProperty('--win-room', px(window.innerHeight - b.y - FRAME_GAP))
  }
  const apply = (): void => {
    if (window.innerWidth <= FRAME_GAP * 2 || window.innerHeight <= FRAME_GAP * 2) return
    delete win.dataset.placed
    delete win.dataset.sized
    win.removeAttribute('style')
    const f = o.read()
    if (f.x === undefined && f.w === undefined) return
    // 入口动效可能缩放可见矩形；恢复按未变形的布局尺寸判断。
    const { box, corrected } = restoreFrame(f, { x: 0, y: 0, w: win.offsetWidth, h: win.offsetHeight }, limits())
    put(box, f.w !== undefined)
    if (corrected) o.save({ x: box.x, y: box.y, ...(f.w !== undefined ? { w: box.w, h: box.h } : {}) })
  }

  const control = 'button, a, input, select, textarea, [contenteditable="true"], [role="button"]'
  let active: AbortController | undefined
  const grab = (el: HTMLElement, grip: FrameGrip): void => {
    el.addEventListener(
      'pointerdown',
      (e) => {
        if (active || !e.isPrimary || e.button !== 0 || (grip === 'move' && (e.target as Element).closest(control))) return
        e.preventDefault()
        const start = boxNow()
        const sized = grip !== 'move' || o.read().w !== undefined
        let last: Box | null = null
        el.setPointerCapture(e.pointerId)
        const drag = active = new AbortController()
        const move = (ev: PointerEvent): void => {
          if (ev.pointerId !== e.pointerId) return
          last = dragBox(start, grip, ev.clientX - e.clientX, ev.clientY - e.clientY, limits())
          put(last, sized)
        }
        const end = (ev: PointerEvent): void => {
          if (ev.pointerId !== e.pointerId) return
          drag.abort()
          active = undefined
          if (last) o.save({ x: Math.round(last.x), y: Math.round(last.y), ...(sized ? { w: Math.round(last.w), h: Math.round(last.h) } : {}) })
        }
        el.addEventListener('pointermove', move, { signal: drag.signal })
        el.addEventListener('pointerup', end, { signal: drag.signal })
        el.addEventListener('pointercancel', end, { signal: drag.signal })
        el.addEventListener('lostpointercapture', end, { signal: drag.signal })
      },
      { signal },
    )
  }
  grab(o.handle, 'move')
  const grips = FRAME_EDGES.map((edge) => {
    const el = document.createElement('div')
    el.className = 'window-grip'
    el.dataset.edge = edge
    el.setAttribute('aria-hidden', 'true')
    grab(el, edge)
    win.append(el)
    return el
  })
  o.handle.addEventListener(
    'dblclick',
    (e) => {
      if ((e.target as Element).closest(control)) return
      o.save({})
      apply()
    },
    { signal },
  )
  window.addEventListener('resize', apply, { signal })
  apply()
  return () => {
    ac.abort()
    active?.abort()
    for (const g of grips) g.remove()
  }
}
