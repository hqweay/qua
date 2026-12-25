/** 图上的一处遮挡：正文、画遮挡、复习三处同一种落位（按图的比例，跟着图缩放）。 */
import type { Mask } from '../core/cards/masks.ts'

const pct = (v: number): string => CSS.percent(v * 100).toString()

export function placeMask(el: HTMLElement, m: Omit<Mask, 'id'>): void {
  el.style.left = pct(m.x)
  el.style.top = pct(m.y)
  el.style.width = pct(m.w)
  el.style.height = pct(m.h)
}

export function maskEl(m: Omit<Mask, 'id'>, cls: string, text = ''): HTMLElement {
  const el = document.createElement('span')
  el.className = `mask ${cls}`
  el.textContent = text
  placeMask(el, m)
  return el
}
