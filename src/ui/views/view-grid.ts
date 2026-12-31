/**
 * **换个样子看**：一排带图标的按钮，点一下就换。
 *
 * 常用的四种在格子里；用户另起了名字的视图、导图这类少见的，有才列在下面。
 * 最后是和「长什么样」有关的动作（显示哪些内容、全部折叠），带字，不让人猜图标。
 */
import { t } from '../../core/infra/msg.ts'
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

export interface ViewGridAction {
  id: string
  label: string
  icon: string
  run: () => void
  /** 当前态（同一组里的单选，如页签方向）：按下并跳过重复执行 */
  selected?: boolean
}

export interface ViewGridSection {
  title: string
  rows: readonly ViewGridAction[]
}

export const foldAction = (fold: { open: boolean; run: () => void }): ViewGridAction => ({
  id: 'fold',
  icon: fold.open ? 'lucide:chevrons-down-up' : 'lucide:chevrons-up-down',
  label: t(fold.open ? 'ui.view.arrange.fold' : 'ui.view.arrange.unfold'),
  run: fold.run,
})

export function renderViewGrid(
  host: HTMLElement,
  items: readonly ViewGridItem[],
  extra: readonly ViewGridItem[],
  actions: readonly ViewGridAction[],
  close: () => void,
  sections: readonly ViewGridSection[],
  panel: HTMLElement,
): void {
  const old = document.activeElement as HTMLElement | null
  const auto = !host.querySelector('.viewgrid-cells')
  const key = old && host.contains(old) ? old.dataset.viewPick : undefined
  host.classList.add('viewgrid')
  const button = (it: ViewGridItem | ViewGridAction, cls: string): HTMLButtonElement => {
    const pick = 'on' in it
    const on = pick ? it.on : it.selected === true
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `${cls} ui-bare`
    if (pick) {
      b.dataset.viewPick = it.id
      b.setAttribute('aria-pressed', on ? 'true' : 'false')
    } else {
      b.dataset.viewAct = it.id
      if (it.selected !== undefined) b.setAttribute('aria-pressed', on ? 'true' : 'false')
    }
    const ico = document.createElement('span')
    ico.className = 'viewgrid-ico'
    renderIcon(ico, it.icon, 'circle-help')
    const name = document.createElement('span')
    name.className = 'ui-ellipsis'
    name.textContent = it.label
    b.append(ico, name)
    b.addEventListener('click', () => {
      if (!pick) close()
      if (!on) it.run()
    })
    return b
  }
  const grid = document.createElement('div')
  grid.className = 'viewgrid-cells'
  grid.append(...items.map((it) => button(it, 'viewgrid-cell')))
  grid.setAttribute('role', 'group')
  panel.setAttribute('role', 'region')
  panel.dataset.popoverContent = ''
  const active = [...items, ...extra].find((it) => it.on)
  if (active) {
    panel.dataset.viewSettings = active.id
    panel.setAttribute('aria-label', active.label)
  }
  panel.classList.add('viewgrid-settings')
  host.replaceChildren(grid, panel)
  for (const rows of [extra, actions]) {
    if (rows.length === 0) continue
    const list = document.createElement('div')
    list.className = 'viewgrid-list'
    list.append(...rows.map((it) => button(it, 'viewgrid-row')))
    host.append(list)
  }
  for (const section of sections) {
    if (section.rows.length === 0) continue
    const list = document.createElement('div')
    list.className = 'viewgrid-list'
    if (section.title !== '') {
      const head = document.createElement('div')
      head.className = 'viewgrid-group'
      head.textContent = section.title
      list.append(head)
    }
    list.append(...section.rows.map((it) => button(it, 'viewgrid-row')))
    host.append(list)
  }
  host.onkeydown = (e) => {
    if (!(e.target instanceof HTMLElement) || !e.target.closest('[data-view-pick], [data-view-act]')) return
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    const all = [...host.querySelectorAll<HTMLElement>('[data-view-pick], [data-view-act]')]
    const i = all.indexOf(document.activeElement as HTMLElement)
    all[(i + step + all.length) % all.length]?.focus()
    e.preventDefault()
    e.stopPropagation()
  }
  if (auto || key) {
    const target = key ? host.querySelector<HTMLElement>(`[data-view-pick="${CSS.escape(key)}"]`) : null
    const current = target ?? host.querySelector<HTMLElement>('[data-view-pick][aria-pressed="true"]')
    // 首次绘制时浮层还没挂到文档，直接 focus 会让方向键仍落在触发器上。
    queueMicrotask(() => current?.focus({ preventScroll: true }))
  }
}
