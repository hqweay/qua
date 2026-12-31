/**
 * **日历时间轴控件**：粒度四档 ＋ 起止两列 ＋ 兜底的时间点一列。
 *
 * 一处定义给两个宿主用——拥有者视图的选项面板与派生栏的镜头面板。
 * 两边都写同一份 `{dateBy,endBy,pointBy,mode}`，只是落点不同：前者落 `_views`，
 * 后者落这一栏条目的镜头。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import type { CalendarMode } from '../../core/views/view.ts'
import { dirPickButton, type OpenDirMenu } from '../chrome/dir-pick.ts'

export interface CalendarTimeValue {
  dateBy: string
  endBy?: string
  /** 兜底时间点列：起始列为空的记录用它画点（见 `spanOf` 的优先级链） */
  pointBy?: string
  mode?: CalendarMode
}

export interface CalendarTimeDeps {
  value: CalendarTimeValue
  fields: readonly { id: string; label: string; kind?: string; names?: readonly string[] }[]
  apply: (next: CalendarTimeValue, dirpickKey?: string) => void
  /** 日期列是开放目录（用户定义的 date 字段会变长）：走可搜索目录，不走原生下拉 */
  openDirMenu: OpenDirMenu
}

/** 按粒度升序排：位置即大小（日→周→月→年），不用认字也知道哪边更粗。日期跳转弹窗共用同一份序。 */
export const CALENDAR_MODES: readonly CalendarMode[] = ['day', 'week', 'month', 'year']

export function renderCalendarTime(host: HTMLElement, deps: CalendarTimeDeps): void {
  const mode = deps.value.mode ?? 'month'

  const seg = document.createElement('div')
  seg.className = 'vopt-seg'
  for (const value of CALENDAR_MODES) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn vopt-seg-btn'
    b.dataset.focusKey = `calendar-mode-${value}`
    // 分段恒带可见文字（与面板其余分段同一副形状）：粒度是四个有名字的决定，
    // 图标画不出周期长短——四格同图标时全部信息只剩 hover tip，等于让用户逐格悬停猜。
    // 文字在场后 tip 不再带新信息，一并去掉；图标也不留，四格共用一枚＝纯装饰。
    b.textContent = t(`ui.calendar.mode.${value}`)
    b.setAttribute('aria-label', t(`ui.calendar.mode.${value}`))
    if (mode === value) b.dataset.active = '1'
    b.addEventListener('click', () => {
      deps.apply({ dateBy: deps.value.dateBy, endBy: deps.value.endBy, pointBy: deps.value.pointBy, mode: value })
    })
    seg.appendChild(b)
  }
  host.appendChild(seg)

  const options = [
    { id: 'created', label: t('ui.query.sortKey.created') },
    { id: 'modified', label: t('ui.query.sortKey.modified') },
    ...deps.fields
      .filter((f) => f.kind === 'date')
      .map((f) => ({ id: f.id, label: f.label, ...(f.names !== undefined ? { names: f.names } : {}) })),
  ]

  const labelOf = (id: string): string => options.find((o) => o.id === id)?.label ?? id

  const start = dirPickButton({
    className: 'ui-input vopt-field',
    label: labelOf(deps.value.dateBy),
    ariaLabel: t('ui.calendar.start'),
    chevron: true,
    onOpen: (btn) => {
      deps.openDirMenu({
        trigger: btn,
        title: t('ui.calendar.start'),
        current: deps.value.dateBy,
        options,
        onPick: (id) => deps.apply({ dateBy: id, endBy: deps.value.endBy, pointBy: deps.value.pointBy, mode }, btn.dataset.dirpickKey),
      })
    },
  })
  start.dataset.dirpickKey = 'cal-start'
  host.appendChild(fieldRow('lucide:calendar-clock', t('ui.calendar.start'), start))

  const endOptions = [{ id: '', label: t('ui.calendar.endNone') }, ...options]
  const end = dirPickButton({
    className: 'ui-input vopt-field',
    label: deps.value.endBy ? labelOf(deps.value.endBy) : t('ui.calendar.endNone'),
    ariaLabel: t('ui.calendar.end'),
    chevron: true,
    onOpen: (btn) => {
      deps.openDirMenu({
        trigger: btn,
        title: t('ui.calendar.end'),
        current: deps.value.endBy ?? '',
        options: endOptions,
        onPick: (id) => {
          deps.apply({
            dateBy: deps.value.dateBy,
            endBy: id === '' ? undefined : id,
            pointBy: deps.value.pointBy,
            mode,
          }, btn.dataset.dirpickKey)
        },
      })
    },
  })
  end.dataset.dirpickKey = 'cal-end'
  host.appendChild(fieldRow('lucide:calendar-arrow-right', t('ui.calendar.end'), end))

  const point = dirPickButton({
    className: 'ui-input vopt-field',
    label: deps.value.pointBy ? labelOf(deps.value.pointBy) : t('ui.calendar.pointNone'),
    ariaLabel: t('ui.calendar.point'),
    chevron: true,
    onOpen: (btn) => {
      deps.openDirMenu({
        trigger: btn,
        title: t('ui.calendar.point'),
        current: deps.value.pointBy ?? '',
        options: [{ id: '', label: t('ui.calendar.pointNone') }, ...options],
        onPick: (id) => {
          deps.apply({
            dateBy: deps.value.dateBy,
            endBy: deps.value.endBy,
            pointBy: id === '' ? undefined : id,
            mode,
          }, btn.dataset.dirpickKey)
        },
      })
    },
  })
  point.dataset.dirpickKey = 'cal-point'
  host.appendChild(fieldRow('lucide:circle-dot', t('ui.calendar.point'), point))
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
