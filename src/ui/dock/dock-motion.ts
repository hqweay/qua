/**
 * 侧槽展开／收起的动画。开关与布局当场做完，这里只补画面：槽从自己那条边滑出来、滑回去，
 * 正文与页签从原来的位置滑到新位置。与折叠子块同一条曲线、同一套时长（`fold-motion.ts`）。
 *
 * 只动 transform 与 clip-path：逐帧改列宽会让整页正文每帧重排。
 */
import { FOLD_CURVE, foldDuration } from '../../view/editor/fold-motion.ts'

type Side = 'left' | 'right'
const SIDES: readonly Side[] = ['left', 'right']

const openOf = (side: Side): string | undefined => document.body.dataset[side === 'left' ? 'dockLeft' : 'dockRight']
const byId = (id: string): HTMLElement | null => document.getElementById(id)

/** 正文那一列此刻的左缘：居中的栏只挪半个槽宽，铺满的面挪一整个，得量真正画着内容的那一层 */
function contentLeft(): number | null {
  const shown = (el: Element | null): el is Element => el !== null && el.getBoundingClientRect().width > 0
  const doc = byId('doc')
  if (shown(doc)) return doc.getBoundingClientRect().left
  let el: Element | null = byId('center-surface')
  if (!shown(el)) return null
  for (let next = el.firstElementChild; shown(next); next = next.firstElementChild) {
    const inner = next.getBoundingClientRect()
    const outer = el.getBoundingClientRect()
    if (inner.width < outer.width / 2) break
    el = next
    if (inner.left > outer.left + 1) break
  }
  return el.getBoundingClientRect().left
}

interface Shot {
  open: Record<Side, string | undefined>
  dock: Record<Side, DOMRect | null>
  content: number | null
  tabs: number | null
}

const shoot = (): Shot => ({
  open: { left: openOf('left'), right: openOf('right') },
  dock: { left: byId('dock-left')?.getBoundingClientRect() ?? null, right: byId('dock-right')?.getBoundingClientRect() ?? null },
  content: contentLeft(),
  tabs: document.querySelector('.topbar-tabs')?.getBoundingClientRect().left ?? null,
})

let settle: (() => void) | null = null
let waiting: (() => void)[] = []

/** 槽停稳之后再做（没在动就当场做）：收走时要换掉的内容，得等它滑出去，不然滑走的是另一副面孔 */
export function whenDockStill(fn: () => void): void {
  if (settle) waiting.push(fn)
  else fn()
}

/** `run` 改槽的开合（必须同步写完）；`animate` 为假时只改不演（启动、换库） */
export function withDockMotion(animate: boolean, willOpen: Record<Side, boolean>, run: () => void): void {
  const changed = SIDES.filter((s) => openOf(s) !== undefined && openOf(s) !== (willOpen[s] ? 'open' : 'closed'))
  // 拖宽、缩放窗口也走这里：开合没变就不量
  if (changed.length === 0 || !animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return run()
  // 先量（含正在播的位置）再收掉上一段：连点时从眼前的位置接着走
  const before = shoot()
  const midway = new Set(SIDES.filter((s) => byId(`dock-${s}`)?.dataset.moving !== undefined))
  settle?.()
  run()

  const playing: Animation[] = []
  const undo: (() => void)[] = []
  let ms = 0
  const play = (el: Element, frames: Keyframe[]): void => {
    playing.push(el.animate(frames, { duration: ms, easing: `cubic-bezier(${FOLD_CURVE.join(', ')})`, id: 'qua-dock' }))
  }
  const slides: { el: HTMLElement; side: Side; from: number; to: number }[] = []
  for (const side of changed) {
    const dock = byId(`dock-${side}`)
    const was = before.dock[side]
    if (!dock || !was) continue
    const head = side === 'left' ? byId('dock-left-head') : null
    const opening = willOpen[side]
    if (!opening) {
      // 列宽已经归零：按原来的宽度再画一会儿，好让它滑出去
      dock.style.inlineSize = CSS.px(was.width).toString()
      dock.inert = true
    }
    for (const el of [dock, head]) if (el) el.dataset.moving = opening ? 'in' : 'out'
    undo.push(() => {
      for (const el of [dock, head]) if (el) delete el.dataset.moving
      if (opening) return
      dock.style.removeProperty('inline-size')
      dock.inert = false
    })
    const now = dock.getBoundingClientRect()
    // 藏在边外多少：从头开的整条都在外面，从头收的一点没藏，半路折返的从眼前那一截接着走
    const hidden = midway.has(side) ? Math.min(now.width, Math.abs(was.left - now.left)) : opening ? now.width : 0
    slides.push({ el: dock, side, from: hidden, to: opening ? 0 : now.width })
    ms = Math.max(ms, foldDuration(Math.abs(hidden - (opening ? 0 : now.width)), opening))
  }
  const at = (side: Side, px: number): Keyframe => {
    const cut = CSS.px(px).toString()
    return side === 'left'
      ? { transform: `translateX(-${cut})`, clipPath: `inset(0 0 0 ${cut})` }
      : { transform: `translateX(${cut})`, clipPath: `inset(0 ${cut} 0 0)` }
  }
  const after = shoot()
  for (const s of slides) play(s.el, [at(s.side, s.from), at(s.side, s.to)])
  const glide = (el: Element | null, from: number | null, to: number | null): void => {
    if (!el || from === null || to === null || Math.abs(from - to) < 0.5) return
    play(el, [{ transform: `translateX(${CSS.px(from - to).toString()})` }, { transform: 'none' }])
  }
  glide(byId('dock-center'), before.content, after.content)
  glide(document.querySelector('.topbar-tabs'), before.tabs, after.tabs)

  const done = (): void => {
    if (settle !== done) return
    settle = null
    for (const a of playing) a.cancel()
    for (const fn of undo) fn()
    for (const fn of waiting.splice(0)) fn()
  }
  settle = done
  void Promise.allSettled(playing.map((a) => a.finished)).then(done)
}
