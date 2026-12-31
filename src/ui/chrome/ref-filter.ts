import { t } from '../../core/infra/msg.ts'
import { type RefCandidate, type RefFilter, toggleRefFilter } from '../../core/index.ts'
import { matchingNameOf } from '../../core/search/name-match.ts'
import { renderIcon } from '../../view/icons.ts'
import { iconTool, paintIconTool } from './icon-tool.ts'
import { capturePanelFocus, filterChip, filterColumn, filterSearch, restorePanelFocus } from './quick-filter.ts'

const CANDIDATE_BATCH = 80

export interface RefFilterDeps {
  read: () => {
    filter: RefFilter
    candidates: readonly RefCandidate[] | null
    shown: number
    total?: number
    more?: () => void
  }
  labelOf: (id: string) => string
  isTag?: (id: string) => boolean
  colorOf?: (id: string) => string | undefined
  write: (filter: RefFilter) => void
  close: () => void
}

export function renderRefFilter(box: HTMLElement, deps: RefFilterDeps): () => void {
  box.classList.add('lenspop', 'filterpop', 'quick-filter', 'ref-filter')
  box.setAttribute('aria-label', t('ui.refFilter.title'))
  const head = document.createElement('h4')
  head.textContent = t('ui.refFilter.title')
  const close = iconTool('ref-filter-close ui-btn', deps.close)
  paintIconTool(close, { icon: 'lucide:x', tip: t('ui.card.close') })
  head.append(close)

  const controls = document.createElement('div')
  controls.className = 'ui-row ref-filter-controls'
  renderIcon(controls, 'lucide:search', 'search', 'sm')
  let drawCandidates: (q: string) => void
  const search = filterSearch(t('ui.refFilter.search'), (q) => drawCandidates(q))
  const reset = document.createElement('button')
  reset.type = 'button'
  reset.className = 'ui-btn'
  reset.dataset.filterClear = '1'
  reset.textContent = t('ui.refFilter.reset')
  controls.append(search, reset)

  const selected = document.createElement('div')
  selected.className = 'quick-filter-cols'
  const heading = document.createElement('div')
  heading.className = 'ui-row ref-filter-heading'
  const hint = document.createElement('span')
  hint.className = 'quick-filter-hint'
  hint.textContent = t('ui.refFilter.hint')
  const count = document.createElement('span')
  count.className = 'quick-filter-count ref-filter-total'
  count.setAttribute('aria-live', 'polite')
  heading.append(document.createTextNode(t('ui.query.say.ref')), hint, count)

  const list = document.createElement('div')
  list.className = 'quick-filter-candidates'
  const scope = document.createElement('div')
  scope.className = 'ui-row ref-filter-scope'
  const progress = document.createElement('span')
  progress.dataset.refFilterProgress = '1'
  progress.setAttribute('aria-live', 'polite')
  const load = document.createElement('button')
  load.type = 'button'
  load.className = 'ui-btn'
  load.dataset.refFilterMore = '1'
  load.textContent = t('ui.refFilter.more')
  scope.append(progress, load)
  box.append(head, controls, selected, heading, list)

  const chipOptions = (id: string) => ({
    focusKey: `ref:${id}`,
    tag: deps.isTag?.(id),
    tagColor: deps.colorOf?.(id),
  })

  function refresh(): void {
    const focus = capturePanelFocus(box)
    const { filter, candidates, shown, total, more } = deps.read()
    if (more) {
      progress.textContent = total === undefined
        ? t('ui.refFilter.partial', { shown })
        : t('ui.refFilter.partialTotal', { shown, total })
      load.disabled = candidates === null
      load.onclick = () => {
        search.focus({ preventScroll: true })
        more()
      }
      if (!scope.parentElement) heading.after(scope)
    } else {
      scope.remove()
    }
    const include = filterColumn('include')
    const exclude = filterColumn('remove')
    for (const [id, mode] of filter) {
      const label = deps.labelOf(id)
      const drop = () => deps.write(toggleRefFilter(filter, id, mode))
      const col = mode === 'include' ? include : exclude
      const name = t(mode === 'include' ? 'ui.filter.include' : 'ui.filter.remove')
      col.append(filterChip(id, label, undefined, {
        click: drop, shift: drop, hint: 'ui.filter.chipHintRemove',
      }, undefined, {
        ...chipOptions(id),
        ariaLabel: `${name} · ${label} · ${t('ui.filter.removeChip')}`,
      }))
    }
    for (const col of [include, exclude]) {
      if (!col.querySelector('.quick-filter-chip')) {
        const none = document.createElement('span')
        none.className = 'quick-filter-hint'
        none.textContent = t('ui.common.nothing')
        col.append(none)
      }
    }
    selected.replaceChildren(include, exclude)
    reset.onclick = () => {
      search.value = ''
      search.focus()
      if (filter.size) deps.write(new Map())
      else drawCandidates('')
    }

    // 搜索只在这一批已加载的目标内进行，不能随每次输入重读宿主的查询结果。
    const available = candidates?.filter(({ id }) => !filter.has(id))
    list.setAttribute('aria-busy', String(!available))
    drawCandidates = (q) => {
      reset.disabled = !filter.size && !search.value
      list.replaceChildren()
      if (!available) {
        count.textContent = t('ui.query.loading')
        return
      }
      const match = (c: RefCandidate) => matchingNameOf([c.label, ...c.names], q)
      const matches = q ? available.filter(match) : available
      count.textContent = q
        ? t('ui.refFilter.matches', { shown: matches.length, total: available.length })
        : t('ui.view.count', { count: matches.length })
      if (!matches.length) {
        const empty = document.createElement('p')
        empty.className = 'quick-filter-empty'
        empty.textContent = q ? t('ui.filter.noHit', { q }) : t('ui.refFilter.empty')
        list.append(empty)
        return
      }
      const group = document.createElement('div')
      group.className = 'quick-filter-group'
      const next = document.createElement('button')
      next.type = 'button'
      next.className = 'ui-btn'
      next.dataset.refFilterShowMore = '1'
      const append = () => {
        const start = group.childElementCount
        for (const c of matches.slice(start, start + CANDIDATE_BATCH)) {
          const alias = q ? match(c) : null
          group.append(filterChip(c.id, c.label, c.count, {
            click: (id) => deps.write(toggleRefFilter(filter, id, 'include')),
            shift: (id) => deps.write(toggleRefFilter(filter, id, 'exclude')),
            hint: 'ui.refFilter.hint',
          }, undefined, {
            ...chipOptions(c.id),
            also: alias && alias !== c.label ? [alias] : undefined,
          }))
        }
        const firstNew = group.children.item(start)
        if (start && firstNew instanceof HTMLElement) firstNew.focus({ preventScroll: true })
        const shown = group.childElementCount
        if (shown === matches.length) next.remove()
        else next.textContent = t('ui.refFilter.showMore', { shown, total: matches.length })
      }
      next.onclick = append
      list.append(group, next)
      append()
    }
    drawCandidates(search.value.trim())
    restorePanelFocus(box, focus)
  }

  refresh()
  // Layers 在 render 返回后才记录待归还的焦点。
  queueMicrotask(() => search.focus({ preventScroll: true }))
  return refresh
}
