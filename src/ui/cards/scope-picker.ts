/** 选范围：点名字只看一处；勾右边的框，几处一起刷。 */
import { t } from '../../core/infra/msg.ts'
import { rowsOfGroup, type CardGroup } from '../../core/cards/groups.ts'
import type { CardPick } from '../../core/cards/prefs.ts'
import type { CardScope } from '../../core/cards/queue.ts'
import type { CardRow } from '../../core/cards/rows.ts'
import { renderIcon } from '../../view/icons.ts'
import { GROUP_ICON } from './manage-view.ts'

export interface ScopePickerDeps {
  scopes: () => readonly CardScope[]
  docs: () => readonly CardGroup[]
  tags: () => readonly CardGroup[]
  all: () => readonly CardRow[]
  due: (rows: readonly CardRow[]) => number
  /** 这几处合起来（去重后）该复习几张 */
  dueIn: (scopes: readonly CardScope[]) => number
  saved: () => readonly CardPick[]
  pick: (scopes: CardScope[], close: boolean) => void
  save: () => void
  unsave: (id: string) => void
}

export const sameScope = (a: CardScope, b: CardScope): boolean => JSON.stringify(a) === JSON.stringify(b)

export function renderScopePicker(into: HTMLElement, d: ScopePickerDeps): void {
  const scopes = d.scopes()
  const has = (s: CardScope): boolean => scopes.some((x) => sameScope(x, s))
  into.replaceChildren()
  const hint = document.createElement('p')
  hint.className = 'card-dim'
  hint.textContent = t('ui.card.scopeHint')
  const list = document.createElement('div')
  list.className = 'card-scope-list'
  into.append(hint, list)

  const line = (o: { icon: string; label: string; count: string; depth: number; on: boolean; go: () => void; side?: HTMLElement }): void => {
    const row = document.createElement('div')
    row.className = 'card-scope'
    row.style.setProperty('--card-depth', String(o.depth))
    row.dataset.on = o.on ? '1' : '0'
    const go = document.createElement('button')
    go.type = 'button'
    go.className = 'card-scope-go'
    const icon = document.createElement('span')
    icon.className = 'card-ico'
    renderIcon(icon, o.icon, 'file-text', 'sm')
    const name = document.createElement('span')
    name.className = 'card-name ui-ellipsis ui-ellipsis-grow'
    name.textContent = o.label
    const n = document.createElement('span')
    n.className = 'card-dim'
    n.textContent = o.count
    go.append(icon, name, n)
    go.addEventListener('click', o.go)
    row.append(go)
    if (o.side) row.append(o.side)
    list.append(row)
  }
  const title = (label: string): void => {
    const h = document.createElement('div')
    h.className = 'card-scope-title'
    h.textContent = label
    list.append(h)
  }
  const countOf = (rows: readonly CardRow[]): string => `${d.due(rows)} / ${rows.length}`
  const all: CardScope = { k: 'all' }
  line({ icon: 'lucide:square-stack', label: t('ui.card.all'), count: countOf(d.all()), depth: 0, on: has(all), go: () => d.pick([all], true) })

  const saved = d.saved()
  if (saved.length > 0) title(t('ui.card.savedTitle'))
  for (const s of saved) {
    const drop = document.createElement('button')
    drop.type = 'button'
    drop.className = 'card-scope-drop'
    drop.setAttribute('aria-label', t('ui.card.unsave'))
    renderIcon(drop, 'lucide:x', 'x', 'sm')
    drop.addEventListener('click', () => d.unsave(s.id))
    const on = s.scopes.length === scopes.length && s.scopes.every(has)
    line({ icon: 'lucide:star', label: s.name, count: String(d.dueIn(s.scopes)), depth: 0, on, go: () => d.pick([...s.scopes], true), side: drop })
  }

  const groupLine = (g: CardGroup, depth: number): void => {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'card-check'
    box.checked = has(g.scope)
    box.setAttribute('aria-label', g.label)
    box.addEventListener('change', () => {
      const rest = scopes.filter((s) => s.k !== 'all' && !sameScope(s, g.scope))
      const next = box.checked ? [...rest, g.scope] : rest
      d.pick(next.length > 0 ? next : [all], false)
    })
    line({ icon: GROUP_ICON[g.icon], label: g.label, count: countOf(rowsOfGroup(g)), depth, on: has(g.scope), go: () => d.pick([g.scope], true), side: box })
    for (const k of g.kids) groupLine(k, depth + 1)
  }
  const docs = d.docs()
  if (docs.length > 0) title(t('ui.card.docsTitle'))
  for (const g of docs) groupLine(g, 0)
  const tags = d.tags().filter((g) => g.scope.k === 'tag')
  if (tags.length > 0) title(t('ui.card.tagsTitle'))
  for (const g of tags) groupLine(g, 0)

  if (scopes.length > 1) {
    const foot = document.createElement('div')
    foot.className = 'card-scope-foot'
    const n = document.createElement('span')
    n.textContent = t('ui.card.together', { n: scopes.length, due: d.dueIn(scopes) })
    const save = document.createElement('button')
    save.type = 'button'
    save.className = 'card-link'
    save.textContent = t('ui.card.save')
    save.addEventListener('click', () => d.save())
    foot.append(n, save)
    into.append(foot)
  }
}
