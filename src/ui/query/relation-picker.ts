import { t } from '../../core/infra/msg.ts'
import type { TagPath } from '../../core/query/tag-paths.ts'
import { fuzzyNameTermsMatch } from '../../core/search/pinyin-match.ts'
import type { DirOption } from '../chrome/dir-pick.ts'
import type { ChildFormOpts } from '../overlay/layers.ts'
import { relationExample, relationLabel, tagPathGroups, tagPathOrder, tagPathSummary } from './relation-menu.ts'

function checkbox(host: HTMLElement, name: string, tip?: string) {
  const line = document.createElement('label')
  if (tip) line.dataset.tip = tip
  const input = document.createElement('input')
  input.type = 'checkbox'
  line.append(input, name)
  host.append(line)
  return { line, input }
}

function button(name: string, key: string, action: () => void): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.dataset.qt = key
  btn.textContent = name
  btn.addEventListener('click', action)
  return btn
}

function pathPicker(selected: readonly TagPath[], apply: (paths: readonly TagPath[]) => void): ChildFormOpts['render'] {
  return (host, api) => {
    const picker = document.createElement('div')
    picker.dataset.qt = 'path-picker'
    picker.className = 'qt-path-picker'
    const note = document.createElement('p')
    note.className = 'layer-form-note'
    note.textContent = t('ui.query.path.union')
    const search = document.createElement('input')
    search.className = 'layer-input'
    search.dataset.qt = 'check-search'
    search.type = 'search'
    search.placeholder = t('ui.query.path.search')
    search.setAttribute('aria-label', search.placeholder)
    const head = document.createElement('div')
    head.className = 'qt-path-head'
    const { input: all } = checkbox(head, t('ui.query.path.checkAll', { count: tagPathOrder.length }))
    all.dataset.qt = 'check-all'
    const count = document.createElement('output')
    const list = document.createElement('div')
    list.className = 'qt-path-list'
    const boxes = new Map<TagPath, HTMLInputElement>()
    const sections = tagPathGroups.map((group) => {
      const field = document.createElement('fieldset')
      const title = document.createElement('legend')
      title.textContent = t(group.title)
      field.append(title)
      const lines = group.paths.map((path) => {
        const { line, input } = checkbox(field, relationLabel(path), relationExample(path))
        input.value = path
        input.checked = selected.includes(path)
        boxes.set(path, input)
        return line
      })
      list.append(field)
      return { field, lines }
    })
    const empty = document.createElement('p')
    empty.className = 'layer-form-note'
    empty.textContent = t('ui.search.empty')
    empty.hidden = true
    list.append(empty)
    search.addEventListener('input', () => {
      const query = search.value.trim()
      for (const { field, lines } of sections) {
        for (const line of lines) line.hidden = !fuzzyNameTermsMatch(line.textContent ?? '', query)
        field.hidden = lines.every((line) => line.hidden)
      }
      empty.hidden = sections.some(({ field }) => !field.hidden)
      list.scrollTop = 0
    })

    // 只改变可见性，已勾选的范围不受搜索词影响。保留原顺序，原样点完成时 specKey 不变。
    const order = [...new Set([...selected, ...tagPathOrder])]
    const checked = () => order.filter((path) => boxes.get(path)!.checked)
    const actions = document.createElement('div')
    actions.className = 'layer-form-actions'
    const cancel = button(t('ui.query.builder.cancel'), 'check-cancel', api.close)
    const done = button(t('ui.query.path.done'), 'check-done', () => {
      const paths = checked()
      api.closeAll()
      apply(paths)
    })
    done.className = 'layer-form-primary'
    const clear = button(t('ui.query.path.clear'), 'check-clear', () => selectAll(false))
    head.append(clear, count)
    actions.append(cancel, done)
    picker.append(note, search, head, list, actions)
    host.append(picker)

    function sync(): void {
      const paths = checked()
      all.checked = paths.length === boxes.size
      all.indeterminate = paths.length > 0 && !all.checked
      count.textContent = tagPathSummary(paths)
      clear.disabled = done.disabled = paths.length === 0
    }
    function selectAll(on: boolean): void {
      for (const box of boxes.values()) box.checked = on
      sync()
    }
    all.addEventListener('change', () => selectAll(all.checked))
    list.addEventListener('change', sync)
    sync()
  }
}

export function tagPathActions(selected: readonly TagPath[], apply: (paths: readonly TagPath[]) => void): DirOption[] {
  const label = t('ui.query.path.multiple')
  return [
    {
      id: 'multiPaths', label, icon: 'lucide:list-checks',
      ...(selected.length > 1 && { hint: tagPathSummary(selected) }),
      form: { title: label, width: 352, render: pathPicker(selected, apply) },
    },
    {
      id: 'allPaths', label: t('ui.query.path.every'), icon: 'lucide:check-check',
      hint: t('ui.query.path.available', { count: tagPathOrder.length }),
    },
  ]
}
