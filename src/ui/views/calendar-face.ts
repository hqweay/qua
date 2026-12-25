/**
 * **中心日历面**：系统日历（日记 + 带日期属性的块）的主视图。
 *
 * 与侧槽日历卡分工：卡是迷你导航（一屏一个月、点格去那天）；这里像一台日历软件——
 * 月/周/日/年四档、今天/前后翻、日期快跳与设置入口。月份网格与时间轴复用
 * `ViewCalendar`，记录投影复用 `systemCalendarRecords`，不造第二套日历模型。
 */
import {
  SYSTEM_CALENDAR_DATE_KEY,
  blockLabel,
  isJournal,
  journalDate,
  journalDateLabel,
  shiftISO,
  systemCalendarRecords,
  type BlockStore,
  type CalendarMode,
  type OpenAction,
  type ViewConfig,
  type ViewRecord,
} from '../../core/index.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import { CALENDAR_MODES } from './calendar-time.ts'
import { ViewCalendar, dateOf, shiftAnchor, weekStartOf } from './view-calendar.ts'

export interface CenterCalendarDeps {
  kb: KbClient
  store: BlockStore
  today: () => string
  /** 去某一天的日记（物化只由命令层做） */
  openDate: (date: string, place?: OpenAction) => void
  /** 打开带日期的内容块 */
  openBlock: (blockId: string, place?: OpenAction) => void
  /** 日期快跳浮层（与查询日历共用日期选择器原语；开关/定位归装配层） */
  openDatePicker: (
    anchorEl: HTMLElement,
    initialDate: string,
    initialMode: CalendarMode,
    onPick: (date: string, mode: CalendarMode) => void,
    mark?: (cells: ReadonlyMap<string, HTMLButtonElement>) => void,
  ) => void
  openCalendarSettings: () => void
  refLabel: (targetId: string) => string
}

export class CenterCalendarFace {
  readonly root: HTMLElement
  private readonly deps: CenterCalendarDeps
  private readonly anchorRef: { date: string }
  private readonly titleBtn: HTMLButtonElement
  private readonly modeBtns = new Map<CalendarMode, HTMLButtonElement>()
  private readonly calendar: ViewCalendar
  private mode: CalendarMode = 'month'

  constructor(deps: CenterCalendarDeps) {
    this.deps = deps
    this.anchorRef = { date: deps.today() }
    this.root = document.createElement('section')
    this.root.className = 'cc-face'

    const head = document.createElement('header')
    head.className = 'cc-head'

    this.titleBtn = document.createElement('button')
    this.titleBtn.type = 'button'
    this.titleBtn.className = 'cc-title'
    this.titleBtn.dataset.tip = t('ui.calendar.jumpTip')
    this.titleBtn.setAttribute('aria-label', t('ui.calendar.jumpTip'))
    this.titleBtn.addEventListener('click', () => this.openPicker())

    const nav = document.createElement('div')
    nav.className = 'cc-nav'
    const prev = this.iconButton('lucide:chevron-left', 'chevron-left', t('ui.calendar.prevPeriod'), () => {
      this.anchorRef.date = shiftAnchor(this.anchorRef.date, this.mode, -1)
      this.render()
    })
    prev.dataset.cc = 'prev'
    const today = document.createElement('button')
    today.type = 'button'
    today.className = 'ui-btn cc-today'
    today.dataset.cc = 'today'
    today.textContent = t('ui.calendar.today')
    today.addEventListener('click', () => {
      this.anchorRef.date = deps.today()
      this.render()
    })
    const next = this.iconButton('lucide:chevron-right', 'chevron-right', t('ui.calendar.nextPeriod'), () => {
      this.anchorRef.date = shiftAnchor(this.anchorRef.date, this.mode, 1)
      this.render()
    })
    next.dataset.cc = 'next'
    nav.append(prev, today, next)

    const modes = document.createElement('div')
    modes.className = 'cc-modes'
    for (const mode of CALENDAR_MODES) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'ui-btn cc-mode'
      btn.textContent = t(`ui.calendar.mode.${mode}`)
      btn.setAttribute('aria-label', t(`ui.calendar.mode.${mode}`))
      btn.addEventListener('click', () => {
        this.mode = mode
        this.render()
      })
      this.modeBtns.set(mode, btn)
      modes.append(btn)
    }

    const actions = document.createElement('div')
    actions.className = 'cc-actions'
    const openDay = document.createElement('button')
    openDay.type = 'button'
    openDay.className = 'ui-btn cc-open-day'
    openDay.dataset.cc = 'open-day'
    renderIcon(openDay, 'lucide:square-pen', 'square-pen')
    const openText = document.createElement('span')
    openText.textContent = t('ui.calendar.openDay')
    openDay.append(openText)
    openDay.addEventListener('click', () => deps.openDate(this.anchorRef.date, 'center'))
    const settings = this.iconButton('lucide:settings', 'settings', t('ui.dock.calendarSettings'), () =>
      deps.openCalendarSettings(),
    )
    settings.dataset.cc = 'settings'
    actions.append(openDay, settings)

    head.append(this.titleBtn, nav, modes, actions)
    this.root.append(head)

    const body = document.createElement('div')
    body.className = 'cc-body'
    this.root.append(body)

    this.calendar = new ViewCalendar({
      store: deps.store,
      records: () => systemCalendarRecords(deps.kb),
      view: () => {
        const view: ViewConfig = {
          id: 'core-calendar',
          kind: 'calendar',
          calendar: { dateBy: SYSTEM_CALENDAR_DATE_KEY, mode: this.mode, showUndated: false },
        }
        return view
      },
      projectTitle: () => {},
      labelOf: (record: ViewRecord) =>
        isJournal(record.block) ? t('ui.calendar.journalEntry') : blockLabel(record.block, (id) => deps.kb.get(id)),
      headless: true,
      openBlock: (id, place) => this.openItem(id, place),
      today: () => deps.today(),
      refLabel: deps.refLabel,
      anchorRef: this.anchorRef,
      setMode: (mode) => {
        this.mode = mode
        this.render()
      },
    })
    body.append(this.calendar.root)
    this.render()
  }

  private iconButton(icon: string, fallback: IconName, label: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn cc-icon-btn'
    btn.dataset.tip = label
    btn.setAttribute('aria-label', label)
    renderIcon(btn, icon, fallback)
    btn.addEventListener('click', onClick)
    return btn
  }

  private periodLabel(): string {
    const anchor = this.anchorRef.date || this.deps.today()
    if (this.mode === 'year') return anchor.slice(0, 4)
    if (this.mode === 'week') {
      const start = weekStartOf(anchor)
      return `${start} ~ ${shiftISO(start, 6)}`
    }
    if (this.mode === 'day') return journalDateLabel(anchor)
    const [y, m] = anchor.split('-')
    return t('ui.cal.monthLabel', { y: y ?? '', m: m ?? '' })
  }

  private openPicker(): void {
    const anchor = this.titleBtn
    this.deps.openDatePicker(
      anchor,
      this.anchorRef.date || this.deps.today(),
      this.mode,
      (date, mode) => {
        this.anchorRef.date = date
        this.mode = mode
        this.render()
      },
      (cells) => this.markCells(cells),
    )
  }

  private markCells(cells: ReadonlyMap<string, HTMLButtonElement>): void {
    const dates = getCalendarMarkedDates(this.deps.kb)
    if (dates.size === 0) return
    for (const [date, cell] of cells) {
      if (!dates.has(date)) continue
      const dot = document.createElement('span')
      dot.className = 'cal-dot'
      cell.appendChild(dot)
    }
  }

  private openItem(id: string, place?: OpenAction): void {
    const b = this.deps.kb.get(id)
    if (b && isJournal(b)) {
      this.deps.openDate(journalDate(b), place ?? 'center')
      return
    }
    this.deps.openBlock(id, place ?? 'center')
  }

  /** 库变了、设置变了或宿主重画：重算记录与标记，保留当前锚日与粒度 */
  refresh(): void {
    this.render()
  }

  /** 面内位置（历史快照用）：看的是哪一天 / 哪种粒度 */
  placeState(): { date: string; mode: CalendarMode } {
    return { date: this.anchorRef.date, mode: this.mode }
  }

  restorePlace(state: { date: string; mode: CalendarMode }): void {
    this.anchorRef.date = state.date
    this.mode = state.mode
    this.render()
  }

  dispose(): void {
    this.calendar.dispose()
  }

  private render(): void {
    this.titleBtn.textContent = this.periodLabel()
    for (const [mode, btn] of this.modeBtns) {
      if (mode === this.mode) btn.dataset.active = '1'
      else delete btn.dataset.active
    }
    this.calendar.render()
  }
}

function getCalendarMarkedDates(kb: KbClient): Set<string> {
  const dates = new Set<string>()
  for (const r of systemCalendarRecords(kb)) {
    const date = dateOf(r, SYSTEM_CALENDAR_DATE_KEY)
    if (date !== '') dates.add(date)
  }
  return dates
}
