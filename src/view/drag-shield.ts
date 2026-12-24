/**
 * 拖动时盖住整页的透明片：光标归它，底下的部件也不会当成悬停。
 *
 * 不能把「正在拖」写在 body／html 上再配一条 `*` 规则：挂上与摘下各让整页重算一遍样式，
 * 摘下正好是松手那一刻，看起来就是松手一顿（tests/style-cost.test.ts 拦）。
 */
export function raiseShield(cursor: 'grabbing' | 'col-resize'): HTMLElement {
  const el = document.createElement('div')
  el.className = 'drag-shield'
  el.dataset.cursor = cursor
  el.setAttribute('aria-hidden', 'true')
  document.body.appendChild(el)
  return el
}
