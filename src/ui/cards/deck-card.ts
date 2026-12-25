/** 侧槽里的「复习」卡片：今天还有几张，按文件夹和标签各有几张，点一行就开始。 */
import { t } from '../../core/infra/msg.ts'
import type { CardGroup } from '../../core/cards/groups.ts'
import type { CardScope } from '../../core/cards/queue.ts'
import { renderIcon } from '../../view/icons.ts'
import { GROUP_ICON } from './manage-view.ts'

export interface DeckCardDeps {
  total: () => number
  groups: () => readonly CardGroup[]
  dueOf: (g: CardGroup) => number
  review: (scope: CardScope) => void
  manage: () => void
}

/** 每类最多列这么多行：侧栏是扫一眼的地方，全部的在管理页 */
const MAX_LINES = 8

export function paintDeckCard(into: HTMLElement, d: DeckCardDeps): void {
  into.className = 'card-deck'
  const n = d.total()
  const head = document.createElement('div')
  head.className = 'card-deck-head'
  const big = document.createElement('strong')
  big.textContent = String(n)
  head.append(big, t('ui.card.dueUnit'))
  const list = document.createElement('div')
  list.className = 'card-deck-list'
  for (const g of d.groups().slice(0, MAX_LINES * 2)) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'card-deck-row'
    const icon = document.createElement('span')
    icon.className = 'card-ico'
    renderIcon(icon, GROUP_ICON[g.icon], 'file-text', 'sm')
    const name = document.createElement('span')
    name.className = 'card-name ui-ellipsis ui-ellipsis-grow'
    name.textContent = g.label
    const count = document.createElement('span')
    count.className = 'card-dim'
    count.textContent = String(d.dueOf(g))
    b.append(icon, name, count)
    b.addEventListener('click', () => d.review(g.scope))
    list.append(b)
  }
  const acts = document.createElement('div')
  acts.className = 'card-deck-acts'
  const go = document.createElement('button')
  go.type = 'button'
  go.className = 'card-main'
  go.textContent = t('ui.card.start')
  go.addEventListener('click', () => d.review({ k: 'all' }))
  const manage = document.createElement('button')
  manage.type = 'button'
  manage.className = 'card-tool'
  manage.textContent = t('ui.card.manage')
  manage.addEventListener('click', () => d.manage())
  acts.append(go, manage)
  into.replaceChildren(head, list, acts)
}
