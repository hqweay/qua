import type { SearchHit, SearchService } from '../../app/search/service.ts'
import type { TabInfo } from '../../app/wiring/pages.ts'
import { tabIconOf } from '../../core/identity/tab-icon.ts'
import { t, tEvery } from '../../core/infra/msg.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { isLibraryRoot } from '../../core/library/library.ts'
import { isDeleted, isRecordHost } from '../../core/model/model.ts'
import { blockLabel } from '../../core/relations/ref.ts'
import { createIcon, renderIcon } from '../../view/icons.ts'
import { menuKeyAction } from '../overlay/menu-key.ts'
import { QueryGate } from '../overlay/query-gate.ts'

export type SplitTarget = { kind: 'block'; id: string } | { kind: 'assistant' }
export type MountSplitPicker = (
  host: HTMLElement,
  choose: (target: SplitTarget) => void,
  cancel: () => void,
) => () => void

interface PickerDeps {
  open: () => void
  assistant: () => boolean
  assistantId: () => string | null
  tabs: () => readonly TabInfo[]
  capable: (tabId: string) => boolean
  kb: Pick<KbClient, 'get' | 'pages'>
  search: Pick<SearchService, 'query'>
}

type Choice = { target: SplitTarget; label: string; icon: string; hint?: string }
const LIMIT = 50

function tabChoices(deps: PickerDeps, query: string) {
  const term = query.toLowerCase()
  const matches = (s: string): boolean => s.toLowerCase().includes(term)
  const rows: Choice[] = []
  const tabs = deps.tabs()
  if (deps.assistant() && [...tEvery('cmd.ai.assistant'), 'AI'].some(matches)) {
    const id = deps.assistantId()
    rows.push({
      target: { kind: 'assistant' }, label: t('cmd.ai.assistant'), icon: 'lucide:sparkles',
      ...(tabs.some(tab => tab.id === id && tab.shown) ? { hint: t('ui.split.switch') } : {}),
    })
  }
  const seen = new Set<string>()
  for (const tab of tabs) {
    if (!tab.blockId || tab.feed) continue
    const capable = deps.capable(tab.id)
    if (capable && !matches(tab.title) && !tab.names?.some(matches)) continue
    seen.add(tab.blockId)
    if (capable) {
      rows.push({
        target: { kind: 'block', id: tab.blockId },
        label: tab.title, icon: tab.icon, hint: t(tab.shown ? 'ui.split.switch' : 'ui.split.openTab'),
      })
    }
  }
  return { rows, seen }
}

function addBlocks(kb: PickerDeps['kb'], { rows, seen }: ReturnType<typeof tabChoices>, hits: SearchHit[] | null): number {
  const candidates = hits
    ? hits.map(hit => kb.get(hit.blockId))
    : kb.pages().slice().sort((a, b) => b.modified - a.modified)
  let total = rows.length
  for (const b of candidates) {
    if (!b || seen.has(b.id) || isDeleted(b) || isRecordHost(b) || isLibraryRoot(b)) continue
    total++
    if (rows.length >= LIMIT) continue
    rows.push({
      target: { kind: 'block', id: b.id },
      label: blockLabel(b, id => kb.get(id)),
      icon: tabIconOf(b),
    })
  }
  return total
}

export function setupSplitPicker(deps: PickerDeps): MountSplitPicker {
  const button = document.getElementById('topbar-split')
  if (!(button instanceof HTMLButtonElement)) throw new Error('split: missing #topbar-split')
  button.dataset.tip = t('ui.split.new')
  button.setAttribute('aria-label', button.dataset.tip)
  button.replaceChildren(createIcon('columns-2'))
  button.addEventListener('click', deps.open)

  return (host, choose, cancel) => {
    const root = document.createElement('div')
    root.className = 'split-picker'
    const input = document.createElement('input')
    input.className = 'ui-field'
    input.placeholder = t('ui.split.search')
    input.autocomplete = 'off'
    input.spellcheck = false
    input.setAttribute('role', 'combobox')
    input.setAttribute('aria-label', input.placeholder)
    input.setAttribute('aria-autocomplete', 'list')
    const count = document.createElement('div')
    count.className = 'split-picker-count'
    count.setAttribute('role', 'status')
    const list = document.createElement('div')
    list.id = 'split-picker-options'
    list.className = 'dock-launcher-list'
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', t('ui.split.new'))
    input.setAttribute('aria-controls', list.id)
    root.append(input, count, list)
    host.replaceChildren(root)

    let active = 0
    function select(index: number, scroll = false): void {
      list.children[active]?.setAttribute('aria-selected', 'false')
      active = index
      const el = list.children[index]
      if (!el) return input.removeAttribute('aria-activedescendant')
      el.setAttribute('aria-selected', 'true')
      input.setAttribute('aria-activedescendant', el.id)
      if (scroll) el.scrollIntoView({ block: 'nearest' })
    }

    function option({ target, label, icon, hint }: Choice, index: number): HTMLButtonElement {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'dock-launcher-item'
      row.tabIndex = -1
      row.id = `${list.id}-${index}`
      row.dataset.target = target.kind
      row.dataset.tip = hint ? `${label} · ${hint}` : label
      if (target.kind === 'block') row.dataset.blockId = target.id
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', 'false')
      const mark = document.createElement('span')
      mark.className = 'dock-launcher-icon'
      mark.setAttribute('aria-hidden', 'true')
      renderIcon(mark, icon, 'file-text')
      const text = document.createElement('span')
      text.className = 'dock-launcher-label ui-ellipsis'
      text.textContent = label
      row.append(mark, text)
      if (hint) {
        const note = document.createElement('span')
        note.className = 'dock-launcher-hint ui-ellipsis'
        note.textContent = hint
        row.append(note)
      }
      row.addEventListener('pointermove', e => {
        if (e.movementX || e.movementY) select(index)
      })
      row.addEventListener('mousedown', e => e.preventDefault())
      row.addEventListener('click', () => {
        if (!list.inert && row.isConnected) choose(target)
      })
      return row
    }

    function replace(rows: Choice[]): void {
      list.inert = false
      list.replaceChildren(...rows.map(option))
      list.scrollTop = 0
      input.setAttribute('aria-expanded', String(rows.length > 0))
      select(rows.length ? 0 : -1)
    }

    let request = 0
    async function refresh(query: string): Promise<void> {
      const current = ++request
      const local = tabChoices(deps, query)
      const { rows } = local
      const shown = query ? rows.length : 0
      let hits: SearchHit[] | null = null
      if (query) {
        if (shown) {
          replace(rows)
          count.textContent = t('ui.split.options', { n: shown })
        } else {
          // 旧行暂留到新结果就绪，不能让鼠标或回车选中上一轮目标。
          list.inert = true
          input.setAttribute('aria-expanded', 'false')
          select(-1)
          count.textContent = t('ui.query.loading')
        }
        try {
          hits = (await deps.search.query(query, LIMIT + 1)).hits
        } catch (err) {
          if (current !== request || !root.isConnected) return
          console.warn('[split] search failed:', err)
          if (!shown) replace([])
          count.textContent = t('ui.search.queryFailed')
          return
        }
        if (current !== request || !root.isConnected) return
      }

      const total = addBlocks(deps.kb, local, hits)
      if (shown) list.append(...rows.slice(shown).map((row, i) => option(row, shown + i)))
      else replace(rows)
      const partial = hits?.length === LIMIT + 1
      count.textContent = partial || rows.length < total
        ? t(partial ? 'ui.retrieval.partialCount' : 'ui.split.shown', { shown: rows.length, total })
        : total ? t('ui.split.options', { n: total }) : t('ui.search.empty')
    }

    const gate = new QueryGate()
    input.addEventListener('compositionstart', () => gate.compositionStart())
    input.addEventListener('compositionend', () => {
      const query = input.value.trim()
      if (gate.compositionEnd(query)) void refresh(query)
    })
    input.addEventListener('input', e => {
      const query = input.value.trim()
      if (!(e instanceof InputEvent && e.isComposing) && gate.input(query)) void refresh(query)
    })
    input.addEventListener('keydown', e => {
      if (e.keyCode === 229) return
      const action = menuKeyAction(e)
      if (action !== 'down' && action !== 'up' && action !== 'pick' && action !== 'close') return
      e.preventDefault()
      e.stopPropagation()
      const n = list.inert ? 0 : list.children.length
      if (action === 'close') cancel()
      else if (action === 'pick') (list.children[active] as HTMLButtonElement | undefined)?.click()
      else if (n) select((active + (action === 'down' ? 1 : -1) + n) % n, true)
    })
    const focus = (): void => input.focus({ preventScroll: true })
    focus()
    void refresh('')
    return focus
  }
}
