/** 给浮窗接上拖动与改大小；几何在 `core/infra/window-frame.ts`，记在哪由调用方定。 */
import { clampBox, dragBox, FRAME_EDGES, FRAME_GAP, type Box, type FrameGrip, type WindowFrame } from '../../core/infra/window-frame.ts'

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
    delete win.dataset.placed
    delete win.dataset.sized
    win.removeAttribute('style')
    const f = o.read()
    if (f.x === undefined && f.w === undefined) return
    const now = boxNow()
    const w = f.w ?? now.w
    const h = f.h ?? now.h
    const at = f.x === undefined ? { x: (window.innerWidth - w) / 2, y: (window.innerHeight - h) / 2 } : { x: f.x, y: f.y! }
    put(clampBox({ ...at, w, h }, limits()), f.w !== undefined)
  }

  const grab = (el: HTMLElement, grip: FrameGrip): void => {
    el.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0 || (grip === 'move' && (e.target as HTMLElement).closest('button'))) return
        e.preventDefault()
        const start = boxNow()
        const sized = grip !== 'move' || o.read().w !== undefined
        let last: Box | null = null
        el.setPointerCapture(e.pointerId)
        const drag = new AbortController()
        const move = (ev: PointerEvent): void => {
          last = dragBox(start, grip, ev.clientX - e.clientX, ev.clientY - e.clientY, limits())
          put(last, sized)
        }
        const end = (): void => {
          drag.abort()
          if (last) o.save({ x: Math.round(last.x), y: Math.round(last.y), ...(sized ? { w: Math.round(last.w), h: Math.round(last.h) } : {}) })
        }
        el.addEventListener('pointermove', move, { signal: drag.signal })
        el.addEventListener('pointerup', end, { signal: drag.signal })
        el.addEventListener('pointercancel', end, { signal: drag.signal })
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
      if ((e.target as HTMLElement).closest('button')) return
      o.save({})
      apply()
    },
    { signal },
  )
  window.addEventListener('resize', apply, { signal })
  apply()
  return () => {
    ac.abort()
    for (const g of grips) g.remove()
  }
}
