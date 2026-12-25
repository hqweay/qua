/**
 * **批量条**：选中后浮在结果底部，常用动作直接点，其余进「更多」。
 *
 * 反链面板与查询块共用。它只画和转发手势，选了谁由 `ViewSelection` 说了算。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { bindPickKeys } from './row-pick.ts'
import type { ViewSelection } from './view-selection.ts'

export type PickAction = 'tag' | 'prop' | 'retarget' | 'copy' | 'delete' | 'more'

export interface PickBarDeps {
  selection: ViewSelection
  body: HTMLElement
  /** 全部结果（全选用） */
  order: () => readonly string[]
  /** 看得见的那些，从上到下（方向键与 `Shift` 连选用） */
  visible: () => readonly string[]
  /** 只有某些结果才有的动作（改指向只对「指向这一块」的结果有意义）；不给＝没有 */
  can?: (action: 'retarget') => boolean
  run: (action: PickAction, ids: readonly string[], trigger: HTMLElement) => void
}

const ACTIONS: readonly { id: PickAction; label: MsgId; icon: string }[] = [
  { id: 'tag', label: 'cmd.tags.add', icon: 'lucide:hash' },
  { id: 'prop', label: 'ui.view.setProperty', icon: 'lucide:list-filter' },
  { id: 'retarget', label: 'ui.mount.retarget', icon: 'lucide:replace' },
  { id: 'copy', label: 'cmd.editor.copy-block-text', icon: 'lucide:clipboard' },
  { id: 'delete', label: 'cmd.block.delete', icon: 'lucide:trash' },
  { id: 'more', label: 'ui.view.bar.more', icon: 'lucide:ellipsis' },
]

export class PickBar {
  readonly root: HTMLElement
  private readonly deps: PickBarDeps
  private readonly count: HTMLElement
  private readonly all: HTMLButtonElement
  private readonly acts: HTMLButtonElement[]

  constructor(deps: PickBarDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'pickbar'
    this.root.setAttribute('role', 'toolbar')
    this.root.setAttribute('aria-label', t('ui.view.selectionActions'))
    this.root.contentEditable = 'false'
    this.root.hidden = true
    this.count = document.createElement('span')
    this.count.className = 'pickbar-count'
    bindPickKeys(this.count, deps.body, {
      order: deps.visible,
      pick: (id, extend) => deps.selection.pick(id, extend, deps.visible()),
    })
    this.all = this.button('all', () => {
      const order = deps.order()
      if (deps.selection.allOf(order)) deps.selection.dropAll()
      else deps.selection.selectAll(order)
    })
    this.acts = ACTIONS.map((a) => {
      const b = this.button(a.id, () => {
        const ids = deps.selection.idsNow()
        if (ids.length > 0) deps.run(a.id, ids, b)
      })
      const ico = document.createElement('span')
      ico.className = 'pickbar-ico'
      renderIcon(ico, a.icon, 'circle-help', 'sm')
      const name = document.createElement('span')
      name.className = 'pickbar-name'
      name.textContent = t(a.label)
      b.append(ico, name)
      b.setAttribute('aria-label', t(a.label))
      b.dataset.tip = t(a.label)
      return b
    })
    const exit = this.button('exit', () => deps.selection.clear())
    renderIcon(exit, 'lucide:x', 'x', 'sm')
    exit.setAttribute('aria-label', t('ui.view.bar.exit'))
    exit.dataset.tip = t('ui.view.bar.exit')
    this.root.append(this.count, this.all, ...this.acts, exit)
    this.root.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      deps.selection.clear()
    })
  }

  private button(id: string, run: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'pickbar-btn'
    b.dataset.pickbar = id
    b.addEventListener('click', run)
    return b
  }

  focus(): void {
    this.count.focus({ preventScroll: true })
  }

  paint(on: boolean): void {
    this.root.hidden = !on
    if (!on) return
    const n = this.deps.selection.size
    this.count.textContent = n > 0 ? t('ui.view.bar.count', { count: n }) : t('ui.view.bar.none')
    this.all.textContent = t(this.deps.selection.allOf(this.deps.order()) ? 'ui.view.bar.noneAll' : 'ui.view.bar.all')
    for (const b of this.acts) {
      b.disabled = n === 0
      if (b.dataset.pickbar === 'retarget') b.hidden = this.deps.can?.('retarget') !== true
    }
  }
}
