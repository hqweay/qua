/**
 * **日历时间轴控件**：粒度四档 ＋ 起止两列。
 *
 * 一处定义给两个宿主用——拥有者视图的选项面板与派生栏的镜头面板。
 * 两边都写同一份 `{dateBy,endBy,mode}`，只是落点不同：前者落 `_views`，
 * 后者落这一栏条目的镜头。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import type { CalendarMode } from '../../core/views/view.ts'

export interface CalendarTimeValue {
  dateBy: string
  endBy?: string
  mode?: CalendarMode
}

export interface CalendarTimeDeps {
  value: CalendarTimeValue
  fields: readonly { id: string; label: string; kind?: string }[]
  apply: (next: CalendarTimeValue) => void
}

const MODES: readonly CalendarMode[] = ['month', 'year', 'week', 'day']

export function renderCalendarTime(host: HTMLElement, deps: CalendarTimeDeps): void {
  const mode = deps.value.mode ?? 'month'

  const seg = document.createElement('div')
  seg.className = 'vopt-seg'
  for (const value of MODES) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn vopt-seg-btn'
    b.dataset.tip = t(`ui.calendar.mode.${value}`)
    b.setAttribute('aria-label', t(`ui.calendar.mode.${value}`))
    renderIcon(b, 'lucide:calendar', 'circle-help', 'sm')
    if (mode === value) b.dataset.active = '1'
    b.addEventListener('click', () => {
      deps.apply({ dateBy: deps.value.dateBy, endBy: deps.value.endBy, mode: value })
    })
    seg.appendChild(b)
  }
  host.appendChild(seg)

  const options = [
    { id: 'created', label: t('ui.query.sortKey.created') },
    { id: 'modified', label: t('ui.query.sortKey.modified') },
    ...deps.fields.filter((f) => f.kind === 'date').map((f) => ({ id: f.id, label: f.label })),
  ]

  const makeSelect = (withNone: boolean): HTMLSelectElement => {
    const sel = document.createElement('select')
    sel.className = 'ui-input vopt-field'
    if (withNone) {
      const none = document.createElement('option')
      none.value = ''
      none.textContent = t('ui.calendar.endNone')
      sel.appendChild(none)
    }
    for (const o of options) {
      const el = document.createElement('option')
      el.value = o.id
      el.textContent = o.label
      sel.appendChild(el)
    }
    return sel
  }

  const start = makeSelect(false)
  start.setAttribute('aria-label', t('ui.calendar.start'))
  start.value = deps.value.dateBy
  if (![...start.options].some((o) => o.value === start.value) && start.options.length > 0) {
    start.value = start.options[0]!.value
  }
  start.onchange = () => {
    deps.apply({ dateBy: start.value, endBy: deps.value.endBy, mode })
  }
  host.appendChild(fieldRow('lucide:calendar-clock', t('ui.calendar.start'), start))

  const end = makeSelect(true)
  end.setAttribute('aria-label', t('ui.calendar.end'))
  end.value = deps.value.endBy ?? ''
  end.onchange = () => {
    deps.apply({
      dateBy: deps.value.dateBy,
      endBy: end.value === '' ? undefined : end.value,
      mode,
    })
  }
  host.appendChild(fieldRow('lucide:calendar-arrow-right', t('ui.calendar.end'), end))
}

function fieldRow(icon: string, label: string, control: HTMLElement): HTMLElement {
  const row = document.createElement('div')
  row.className = 'vopt-row'
  const ico = document.createElement('span')
  ico.className = 'vopt-field-ico'
  ico.dataset.tip = label
  ico.setAttribute('aria-label', label)
  renderIcon(ico, icon, 'circle-help', 'sm')
  row.append(ico, control)
  return row
}
