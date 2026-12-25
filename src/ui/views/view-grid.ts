/**
 * **换个样子看**：一排带图标的按钮，点一下就换。
 *
 * 常用的四种在格子里；用户另起了名字的视图、导图这类少见的，有才列在下面。
 */
import { renderIcon } from '../../view/icons.ts'

/** 四格的次序，两个面同一份 */
export const VIEW_CELLS = ['outline', 'cards', 'table', 'calendar'] as const

export interface ViewGridItem {
  id: string
  label: string
  icon: string
  on: boolean
  run: () => void
}

export function renderViewGrid(host: HTMLElement, items: readonly ViewGridItem[], extra: readonly ViewGridItem[], close: () => void): void {
  host.classList.add('viewgrid')
  const button = (it: ViewGridItem, cls: string): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `${cls} ui-bare`
    b.dataset.viewPick = it.id
    b.setAttribute('aria-pressed', it.on ? 'true' : 'false')
    const ico = document.createElement('span')
    ico.className = 'viewgrid-ico'
    renderIcon(ico, it.icon, 'circle-help')
    const name = document.createElement('span')
    name.className = 'ui-ellipsis'
    name.textContent = it.label
    b.append(ico, name)
    b.addEventListener('click', () => {
      close()
      if (!it.on) it.run()
    })
    return b
  }
  const grid = document.createElement('div')
  grid.className = 'viewgrid-cells'
  grid.append(...items.map((it) => button(it, 'viewgrid-cell')))
  host.replaceChildren(grid)
  if (extra.length > 0) {
    const list = document.createElement('div')
    list.className = 'viewgrid-list'
    list.append(...extra.map((it) => button(it, 'viewgrid-row')))
    host.append(list)
  }
  host.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    const all = [...host.querySelectorAll<HTMLElement>('button')]
    const i = all.indexOf(document.activeElement as HTMLElement)
    all[(i + step + all.length) % all.length]?.focus()
    e.preventDefault()
    e.stopPropagation()
  })
  requestAnimationFrame(() => host.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true }))
}
