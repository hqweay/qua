import { blockLabel, displayNameOf, hasList, isJournal, mergeTagOrder, parentIdsOf, type Block, type FindBlock } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { compareRanks } from '../../core/infra/order.ts'
import type { RelationEdge } from '../../core/relations/relations.ts'
import { createIcon, renderIcon } from '../icons.ts'
import { tagChipColor, tagChipIcon, wireTagReorderSlot } from './field-affordance.ts'
import { applyTagChipColor } from './run-dom.ts'

export type RelationSide = 'parents' | 'children'
export type RelationOrder = (id: string, side: RelationSide) => readonly string[]
export type SubjectRelations = Record<RelationSide, string[]>

const BATCH = 24
const MIME = 'application/x-qua-relation-order'

type Rank = (id: string) => readonly number[] | undefined

function ordered(ids: Iterable<string>, saved?: readonly string[], rank?: Rank): string[] {
  const live = new Set(ids)
  const first = saved?.filter((id) => live.delete(id)) ?? []
  if (!rank || live.size < 2) return [...first, ...live]
  // 属性更新会重挂该块的入边；未手排的项按已有先序排，改名才不会跑到组尾。
  const rest = [...live].map((id) => ({ id, path: rank(id) }))
  rest.sort((a, b) => a.path && b.path ? compareRanks(a.path, b.path) : Number(!!b.path) - Number(!!a.path))
  return [...first, ...rest.map((entry) => entry.id)]
}

export function subjectRelationsOf(
  b: Block,
  find: FindBlock,
  incoming: readonly RelationEdge[],
  order?: RelationOrder,
  rank?: Rank,
  unloaded?: (id: string) => boolean,
): SubjectRelations | null {
  if (isJournal(b) || (!hasList(b, 'page') && !hasList(b, 'tag'))) return null
  const parents = parentIdsOf(b).filter((id) => id !== b.id && (find(id) || unloaded?.(id)))
  const children: string[] = []
  for (const edge of incoming) {
    if (edge.kind === 'belongsTo' && edge.to === b.id && edge.from !== b.id) children.push(edge.from)
  }
  if (!parents.length && !children.length) return null
  return {
    parents: ordered(parents, order?.(b.id, 'parents')),
    children: ordered(children, order?.(b.id, 'children'), rank),
  }
}

function shownLimit(row: Element | null, side: RelationSide): number {
  return Number(row?.querySelector<HTMLElement>(`[data-relation-side="${side}"]`)?.dataset.limit ?? BATCH)
}

export function subjectRelationKey(links: SubjectRelations | null, find: FindBlock, row: Element | null): string {
  if (!links) return '1'
  const key = (side: RelationSide) => links[side].slice(0, shownLimit(row, side)).map((id) => {
    const b = find(id)
    return b ? [id, displayNameOf(b) || blockLabel(b, find), tagChipColor(b), tagChipIcon(b)] : id
  })
  return JSON.stringify([links.parents.length, key('parents'), links.children.length, key('children')])
}

interface Actions {
  find: FindBlock
  load: (ids: string[]) => void
  refresh: () => void
  reorder: (side: RelationSide, ids: string[]) => void
}

function linkButton(block: Block, direction: string, find: FindBlock): HTMLButtonElement {
  const name = displayNameOf(block) || blockLabel(block, find)
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'tag-chip'
  button.dataset.refTo = block.id
  button.dataset.tip = direction + ' · ' + name
  button.setAttribute('aria-label', button.dataset.tip)
  applyTagChipColor(button, tagChipColor(block))
  const icon = tagChipIcon(block)
  if (icon) {
    const face = document.createElement('span')
    face.className = 'tag-chip-ico'
    renderIcon(face, icon, 'circle-help', 'sm')
    button.appendChild(face)
  }
  const text = document.createElement('span')
  text.className = 'tag-chip-label ui-ellipsis'
  text.textContent = name
  button.appendChild(text)
  return button
}

function relationGroup(
  side: RelationSide, ids: string[], old: Element | null, actions: Actions,
): HTMLElement {
  const host = document.createElement('span')
  host.dataset.relationSide = side
  const direction = t(side === 'parents' ? 'ui.belongs.title' : 'ui.query.say.children')
  host.setAttribute('role', 'group')
  host.setAttribute('aria-label', direction)
  const limit = shownLimit(old, side)
  const visible = ids.slice(0, limit)
  host.dataset.limit = String(limit)
  const missing: string[] = []
  const selector = 'button[data-ref-to]'
  const wire = visible.length > 1 ? wireTagReorderSlot({
    host, chipSelector: selector,
    accepts: (dt) => dt?.types.includes(MIME) === true,
    orderOf: () => mergeTagOrder(visible, [...host.querySelectorAll<HTMLElement>(selector)].map((el) => el.dataset.refTo!)),
    onReorder: (order) => actions.reorder(side, order),
  }) : null
  for (const id of visible) {
    const b = actions.find(id)
    if (!b) {
      missing.push(id)
      continue
    }
    const button = linkButton(b, direction, actions.find)
    if (wire) {
      button.draggable = true
      button.addEventListener('dragstart', (event) => {
        if (!event.dataTransfer) return
        button.dataset.dragging = '1'
        event.dataTransfer.setData(MIME, id)
        event.dataTransfer.effectAllowed = 'move'
      })
      button.addEventListener('dragend', () => { delete button.dataset.dragging })
      wire(button)
    }
    host.appendChild(button)
  }
  if (missing.length) actions.load(missing)
  if (ids.length > limit) {
    const more = document.createElement('button')
    more.type = 'button'
    more.className = 'ghost'
    more.textContent = `+${ids.length - limit} · ${limit}/${ids.length}`
    more.dataset.tip = t('ui.sql.countPart', { shown: limit, total: ids.length })
    more.setAttribute('aria-label', direction + ' · ' + t('ui.view.arrange.more') + ' · ' + more.dataset.tip)
    more.addEventListener('click', () => {
      host.dataset.limit = String(limit + BATCH)
      actions.refresh()
    })
    host.appendChild(more)
  }
  return host
}

export function syncSubjectRelations(row: HTMLElement, links: SubjectRelations | null, actions: Actions): boolean {
  const old = row.querySelector(':scope > .blk-belongs')
  if (!links) {
    old?.remove()
    return old !== null
  }
  const strip = document.createElement('div')
  strip.className = 'blk-belongs'
  strip.contentEditable = 'false'
  if (links.parents.length) strip.appendChild(relationGroup('parents', links.parents, old, actions))
  const sep = createIcon('chevron-left', 'sm')
  sep.classList.add('blk-belongs-sep')
  sep.setAttribute('aria-hidden', 'true')
  strip.appendChild(sep)
  if (links.children.length) strip.appendChild(relationGroup('children', links.children, old, actions))
  if (!strip.querySelector('button')) {
    old?.remove()
    return old !== null
  }
  if (old?.isEqualNode(strip)) return false
  if (old) old.replaceWith(strip)
  else row.querySelector(':scope > .blk-flow')?.after(strip)
  return true
}
