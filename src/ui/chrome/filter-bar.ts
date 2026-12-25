/**
 * **筛选词一行**：此刻按什么筛的，常驻在结果上方；没在筛就整行不占位。
 *
 * 反链面板与查询块共用。它不持有状态，也不自己求值——条件仍是那一棵 `QueryNode`，
 * 这里只画 `chipsOfFilter` 认得出的那一档；认不出的画成一颗「自定义条件」，点开去条件编辑。
 */
import { t } from '../../core/infra/msg.ts'
import {
  chipsOfFilter,
  filterAddAtom,
  filterDropAtom,
  filterNodeActive,
  filterSetMode,
  quickFilterNodeLeafCount,
  type QueryNode,
  type QuickFilterAtom,
} from '../../core/index.ts'
import { renderIcon } from '../../view/icons.ts'
import { atomFocusKey, capturePanelFocus, isTagAtom, restorePanelFocus } from './quick-filter.ts'
import { paintTargetColor } from './target-token.ts'

export interface FilterBarDeps {
  filter: QueryNode | null
  labelOf: (atom: QuickFilterAtom) => string
  colorOf?: (atom: QuickFilterAtom) => string | undefined
  write: (next: QueryNode | null) => void
  /** 打开完整条件编辑（拆不成词的条件只能去那里改） */
  onEdit?: (anchor: HTMLElement) => void
  /** 把「这一栏 ＋ 筛选」存成一份独立查询；没有这回事的面不给 */
  onSave?: (anchor: HTMLElement) => void
}

export function renderFilterBar(host: HTMLElement, deps: FilterBarDeps): void {
  const focus = capturePanelFocus(host)
  host.classList.add('filter-bar')
  host.replaceChildren()
  host.hidden = !filterNodeActive(deps.filter)
  if (host.hidden) return

  const textButton = (cls: string, text: string, key: string, onClick: (el: HTMLElement) => void): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = cls
    b.dataset.focusKey = key
    b.textContent = text
    b.addEventListener('click', () => onClick(b))
    host.appendChild(b)
    return b
  }

  const chips = chipsOfFilter(deps.filter)
  if (chips === null) {
    const n = quickFilterNodeLeafCount(deps.filter)
    const b = textButton(
      'filter-word',
      n === null ? t('ui.filter.complex') : t('ui.filter.customCount', { count: n }),
      'custom',
      (el) => deps.onEdit?.(el),
    )
    b.dataset.custom = '1'
    b.disabled = deps.onEdit === undefined
  } else {
    if (chips.include.length > 1) {
      const any = chips.mode === 'any'
      const b = textButton('filter-mode', t(any ? 'ui.filter.matchAny' : 'ui.filter.matchAll'), 'mode', () =>
        deps.write(filterSetMode(deps.filter, any ? 'all' : 'any').node),
      )
      b.dataset.mode = chips.mode
      b.dataset.tip = t('ui.filter.matchHint')
    }
    for (const side of ['include', 'remove'] as const) {
      for (const atom of chips[side]) {
        const label = deps.labelOf(atom)
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'filter-word'
        b.dataset.side = side
        b.dataset.focusKey = `sel:${side}:${atomFocusKey(atom)}`
        b.dataset.tip = t(side === 'include' ? 'ui.filter.activeHint' : 'ui.filter.chipHintRemove')
        const name = document.createElement('span')
        name.className = 'ui-ellipsis'
        const word = isTagAtom(atom) ? `#${label}` : 'prop' in atom ? t('ui.filter.hasField', { name: label }) : label
        name.textContent = side === 'include' ? word : t('ui.filter.without', { name: word })
        const x = document.createElement('span')
        x.className = 'filter-word-x'
        renderIcon(x, 'lucide:x', 'x', 'sm')
        b.append(name, x)
        if (isTagAtom(atom)) paintTargetColor(b, deps.colorOf?.(atom))
        b.addEventListener('click', (e) => {
          const flip = e.shiftKey && side === 'include'
          deps.write((flip ? filterAddAtom(deps.filter, atom, 'remove') : filterDropAtom(deps.filter, atom)).node)
        })
        host.appendChild(b)
      }
    }
  }
  textButton('filter-act', t('ui.filter.clearAll'), 'clear', () => deps.write(null))
  if (deps.onSave) textButton('filter-act', t('ui.mount.materialize'), 'save', deps.onSave)
  restorePanelFocus(host, focus)
}
