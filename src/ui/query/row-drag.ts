/**
 * **条件行的拖动**：两条之间＝换位置，叠到一条上＝合成「满足一条就行」。
 *
 * 只管手势与落点提示，不认识条件：落到哪、怎么放由 `onDrop` 决定。
 * 用指针事件而不是原生拖放——原生那套的幽灵图会盖住落点，也收不到 Esc 之后的状态。
 */
import type { TreeDrop } from '../../core/index.ts'
import { Follower } from '../../view/follow.ts'

export interface RowDragDeps {
  row: string
  /** 这些东西上按下去是在用它，不是在拖 */
  skip: string
  onDrop: (from: HTMLElement, to: HTMLElement, drop: TreeDrop) => void
}

/** 手抖不算拖 */
const THRESHOLD = 4

export function bindRowDrag(root: HTMLElement, deps: RowDragDeps): void {
  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !(e.target instanceof Element) || e.target.closest(deps.skip)) return
    const from = e.target.closest<HTMLElement>(deps.row)
    if (!from) return
    const start = { x: e.clientX, y: e.clientY }
    let ghost: HTMLElement | null = null
    let line: HTMLElement | null = null
    const hand = new Follower((x, y) => {
      const box = root.getBoundingClientRect()
      if (ghost) ghost.style.transform = `translate(${CSS.px(x - box.left)}, ${CSS.px(y - box.top)})`
    })
    let hit: { to: HTMLElement; drop: TreeDrop } | null = null
    const unmark = (): void => root.querySelectorAll('[data-drop]').forEach((el) => el.removeAttribute('data-drop'))

    const begin = (): void => {
      ghost = from.cloneNode(true) as HTMLElement
      ghost.classList.add('qt-ghost')
      ghost.setAttribute('aria-hidden', 'true')
      line = document.createElement('div')
      line.className = 'qt-dropline'
      root.append(ghost, line)
      const at = from.getBoundingClientRect()
      hand.jump(at.left, at.top)
      from.dataset.dragging = '1'
      root.dataset.dragging = '1'
    }
    const move = (ev: PointerEvent): void => {
      // 拖着的时候条件被别处改了、面板关了：这一行已经不在屏上，收手
      if (!from.isConnected) {
        stop(false)
        return
      }
      if (!ghost) {
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < THRESHOLD) return
        begin()
      }
      ev.preventDefault()
      const box = root.getBoundingClientRect()
      hand.aim(ev.clientX + 14, ev.clientY + 12)
      unmark()
      line!.hidden = true
      hit = null
      const rows = [...root.querySelectorAll<HTMLElement>(deps.row)].filter((r) => r !== ghost && r.offsetHeight > 0)
      const at = rows.map((r) => r.getBoundingClientRect())
      let i = at.findIndex((r) => ev.clientY >= r.top && ev.clientY < r.bottom)
      if (i < 0) i = ev.clientY < (at[0]?.top ?? 0) ? 0 : rows.length - 1
      const to = rows[i]
      const rect = at[i]
      if (!to || !rect || to === from) return
      const f = (ev.clientY - rect.top) / rect.height
      const drop: TreeDrop = f <= 0.3 ? 'before' : f >= 0.7 ? 'after' : 'join'
      hit = { to, drop }
      if (drop === 'join') {
        to.dataset.drop = 'join'
        return
      }
      line!.hidden = false
      line!.style.width = CSS.px(rect.width).toString()
      line!.style.transform = `translate(${CSS.px(rect.left - box.left)}, ${CSS.px((drop === 'before' ? rect.top : rect.bottom) - box.top - 1)})`
    }
    const stop = (land: boolean): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', key, true)
      hand.stop()
      if (!ghost) return
      ghost.remove()
      line?.remove()
      unmark()
      delete from.dataset.dragging
      delete root.dataset.dragging
      // 松手那一下还会补一个 click：别让它落到底下的词上
      window.addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', swallow, true))
      if (land && hit && from.isConnected && hit.to.isConnected) deps.onDrop(from, hit.to, hit.drop)
    }
    const swallow = (ev: Event): void => {
      ev.stopPropagation()
      ev.preventDefault()
    }
    const up = (): void => stop(true)
    const cancel = (): void => stop(false)
    const key = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || !ghost) return
      ev.preventDefault()
      ev.stopPropagation()
      stop(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', key, true)
  })
}
