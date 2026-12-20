/**
 * **日期选择器**（斜杠菜单「日期」/ 日历抬头快跳的落点）：按粒度选一段日期。
 *
 * 为什么是一个浮层而不是一张卡：它回答「**选哪一天（哪个尺度）**」，是一次性的任务面——
 * 选完即走，不常驻。日历卡回答的是「哪天写过、怎么去」（导航，常驻）。
 * 两者共用同一个月网格原语（`chrome/month-grid`），差异只剩策略参数：
 * 选择器的月外格子**灰显可点**（「引用下月 3 号」不该被月界挡住）。
 *
 * 粒度段按用途分：给了 `scale`（跳视图）才有周档，四档各是真选择器；
 * 不给 `scale`（选日期：斜杠插日期、属性日期格）只给日/月/年——选的是某一天，
 * 周档返回周一是语义错位。月/年面可从抬头互跳，抬头同时是导航。
 * 选中日有高亮，底部快捷给昨天/今天/明天，键盘方向键移日、PgUp/PgDn 翻月、Enter 确认。
 *
 * 点格/点「今日」都只回调 `onPick(date, mode)`：**物化与插引用不在这里**——
 * 那是命令路径的事（`core.editor/insert-date-ref` 带日期），选择器只回答日期（与尺度）。
 * 粒度只是跳转语义（落到哪个尺度看），选择器不替调用方决定跳法。
 */
import {
  dateWithIsoWeek,
  dateWithMonth,
  dateWithQuarter,
  dateWithYear,
  isoWeekInfo,
  isoWeeksInYear,
  shiftISO,
  todayISO,
  type CalendarMode,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { createIcon, renderIcon } from '../../view/icons.ts'
import { monthGrid, type MonthGrid } from '../chrome/month-grid.ts'
import { CALENDAR_MODES } from '../views/calendar-time.ts'
import { dayInMonth, quarterOf, shiftMonth } from '../views/view-calendar.ts'

export interface DatePickerOpts {
  /** 初始显示的日期（`YYYY-MM-DD`）；缺省本月。快跳从当前锚月/年开窗，不从今天开 */
  initial?: string
  /** 初始粒度；给了才渲染粒度段（斜杠插日期不需要尺度——它选的是某一天本身） */
  scale?: CalendarMode
  /** 选中某一天（`YYYY-MM-DD`）与当前粒度。一次选择关一次浮层，由调用方负责关 */
  onPick: (date: string, mode?: CalendarMode) => void
  /**
   * 日格标记（仅日粒度面生效，透传月网格原语）：与日历卡同一套点标记——
   * 「这天有记录」给跳转选日做导航信号。周粒度不接（整行一颗点落不到具体日子上）。
   */
  mark?: (cells: ReadonlyMap<string, HTMLButtonElement>) => void
}

function monthUnits(
  year: number,
  currentMonth: string,
  pick: (date: string) => void,
  labelOf?: (year: number, month: number, date: string) => string,
  textOf?: (month: number) => string,
  todayMonth?: string,
): HTMLElement {
  const units = document.createElement('div')
  units.className = 'datepick-units'
  for (let m = 1; m <= 12; m++) {
    const date = `${year}-${String(m).padStart(2, '0')}-01`
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'cal-cell datepick-unit'
    b.dataset.date = date
    const label = labelOf?.(year, m, date) ?? date
    b.dataset.tip = label
    b.setAttribute('aria-label', label)
    const isCurrent = date.slice(0, 7) === currentMonth
    if (isCurrent) b.dataset.current = '1'
    if (todayMonth && date.slice(0, 7) === todayMonth) b.dataset.today = '1'
    b.setAttribute('aria-pressed', String(isCurrent))
    b.textContent = textOf?.(m) ?? String(m)
    b.addEventListener('click', () => pick(date))
    units.appendChild(b)
  }
  return units
}

function yearUnits(
  start: number,
  currentYear: number,
  pick: (date: string) => void,
  labelOf?: (year: number, date: string) => string,
  todayYear?: number,
): HTMLElement {
  const units = document.createElement('div')
  units.className = 'datepick-units datepick-units-years'
  for (let y = start; y <= start + 9; y++) {
    const date = `${y}-01-01`
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'cal-cell datepick-unit'
    b.dataset.date = date
    const label = labelOf?.(y, date) ?? date
    b.dataset.tip = label
    b.setAttribute('aria-label', label)
    const isCurrent = y === currentYear
    if (isCurrent) b.dataset.current = '1'
    if (todayYear !== undefined && y === todayYear) b.dataset.today = '1'
    b.setAttribute('aria-pressed', String(isCurrent))
    b.textContent = String(y)
    b.addEventListener('click', () => pick(date))
    units.appendChild(b)
  }
  return units
}

export function datePicker(opts: DatePickerOpts): HTMLElement {
  const root = document.createElement('div')
  root.className = 'cal datepick'
  const anchorDate = opts.initial ?? todayISO()
  /** 选日期（无 scale）不给周档：它要的是某一天，周档返回周一是语义错位 */
  const modes: readonly CalendarMode[] = opts.scale === undefined ? ['day', 'month', 'year'] : CALENDAR_MODES
  let view: CalendarMode = opts.scale ?? 'day'
  let picked = anchorDate
  /** 日/周共用的浏览游标月：切粒度不丢浏览位置（月/年各有年游标，互不干扰） */
  let cursorMonth = anchorDate.slice(0, 7)
  let cursorYear = Number(anchorDate.slice(0, 4)) || Number(todayISO().slice(0, 4))

  const seg = document.createElement('div')
  seg.className = 'vopt-seg'
  for (const value of modes) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn vopt-seg-btn'
    b.textContent = t(`ui.calendar.mode.${value}`)
    b.setAttribute('aria-label', t(`ui.calendar.mode.${value}`))
    b.addEventListener('click', () => {
      view = value
      render()
    })
    seg.appendChild(b)
  }
  root.appendChild(seg)

  const body = document.createElement('div')
  body.className = 'datepick-body'
  root.appendChild(body)

  const pick = (date: string): void => opts.onPick(date, view)

  /** 与月网格同一副头（‹ label ›）：月份/年份网格翻页共用，标签本身是上一层的入口 */
  const navHead = (label: string, onPrev: () => void, onNext: () => void, onLabel?: () => void): HTMLElement => {
    const head = document.createElement('div')
    head.className = 'cal-head'
    const prev = document.createElement('button')
    prev.type = 'button'
    prev.className = 'dock-btn cal-nav'
    renderIcon(prev, 'lucide:chevron-left', 'chevron-left')
    prev.addEventListener('click', onPrev)
    const mid = document.createElement('button')
    mid.type = 'button'
    mid.className = 'cal-label'
    mid.textContent = label
    if (onLabel) mid.addEventListener('click', onLabel)
    const next = document.createElement('button')
    next.type = 'button'
    next.className = 'dock-btn cal-nav'
    renderIcon(next, 'lucide:chevron-right', 'chevron-right')
    next.addEventListener('click', onNext)
    head.append(prev, mid, next)
    return head
  }

  /** 月选择面：一年 12 格，点格选该月（回调给该月 1 日） */
  const monthBody = (): HTMLElement => {
    const el = document.createElement('div')
    el.className = 'datepick-sub'
    el.appendChild(
      navHead(
        String(cursorYear),
        () => {
          cursorYear--
          render()
        },
        () => {
          cursorYear++
          render()
        },
        () => {
          view = 'year'
          render()
        },
      ),
    )
    el.appendChild(monthUnits(cursorYear, picked.slice(0, 7), pick))
    return el
  }

  /** 年选择面：十年一页（对齐整十年界），点格选该年（回调给该年 1 月 1 日） */
  const yearBody = (): HTMLElement => {
    const start = cursorYear - (cursorYear % 10)
    const el = document.createElement('div')
    el.className = 'datepick-sub'
    el.appendChild(
      navHead(
        `${start}–${start + 9}`,
        () => {
          cursorYear -= 10
          render()
        },
        () => {
          cursorYear += 10
          render()
        },
        () => {
          view = 'month'
          render()
        },
      ),
    )
    el.appendChild(yearUnits(start, Number(picked.slice(0, 4)), pick))
    return el
  }

  let dayGrid: MonthGrid | null = null
  function paintBody(): void {
    dayGrid?.dispose()
    dayGrid = null
    body.replaceChildren()
    if (view === 'month') {
      body.appendChild(monthBody())
      return
    }
    if (view === 'year') {
      body.appendChild(yearBody())
      return
    }
    dayGrid = monthGrid({
      initial: cursorMonth,
      ...(view === 'week' ? { pickWeek: true } : {}),
      ...(view === 'day' && opts.mark ? { mark: opts.mark } : {}),
      outOfMonth: 'dim',
      selected: () => picked,
      onCursor: (m) => {
        cursorMonth = m
      },
      onPick: (date) => {
        picked = date
        pick(date)
      },
      dayLabel: (date) => t('ui.datepick.dayLabel', { date }),
    })
    body.appendChild(dayGrid.el)
  }
  function render(): void {
    seg.querySelectorAll<HTMLButtonElement>('.vopt-seg-btn').forEach((b, i) => {
      if (modes[i] === view) b.dataset.active = '1'
      else delete b.dataset.active
    })
    paintBody()
  }
  render()

  const foot = document.createElement('div')
  foot.className = 'datepick-foot'
  for (const [label, days] of [
    [t('ui.datepick.yesterday'), -1],
    [t('ui.datepick.today'), 0],
    [t('ui.datepick.tomorrow'), 1],
  ] as const) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'datepick-today datepick-preset'
    b.textContent = label
    b.addEventListener('click', () => {
      const date = shiftISO(todayISO(), days)
      picked = date
      pick(date)
    })
    foot.appendChild(b)
  }
  root.appendChild(foot)

  root.addEventListener('keydown', (e) => {
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    const step = steps[e.key]
    if (step !== undefined && (view === 'day' || view === 'week')) {
      e.preventDefault()
      const date = shiftISO(picked, step)
      picked = date
      cursorMonth = date.slice(0, 7)
      cursorYear = Number(date.slice(0, 4)) || cursorYear
      render()
      return
    }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault()
      cursorMonth = shiftMonth(cursorMonth, e.key === 'PageUp' ? -1 : 1)
      cursorYear = Number(cursorMonth.slice(0, 4)) || cursorYear
      render()
      return
    }
    if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault()
      pick(picked)
    }
  })

  return root
}

/**
 * **日历卡导航浮窗族**：顶部大日期（统一年/月/日/今天）与年/季/月/ISO周四枚标签各自锚定的浮窗。
 *
 * 五个入口共用同一套格型原语、键盘网格导航、当前态高亮与 `dispose` 清理，
 * 选中后只回传计算好且已夹日的目标日期 `YYYY-MM-DD`，写回与同步归日历卡单一路径。
 */
export type CalendarPickerKind = 'date' | 'year' | 'quarter' | 'month' | 'week'

export interface CalendarNavPickerOpts {
  kind: CalendarPickerKind
  /** 当前选中的目标日期（`YYYY-MM-DD`） */
  selected: string
  /** 选中目标日期（已处理跨年/闰日/月末夹日） */
  onPick: (date: string) => void
  /** 日格点标记（仅统一日期跳转浮窗的日视图生效） */
  mark?: (cells: ReadonlyMap<string, HTMLButtonElement>) => void
}

export interface CalendarNavPickerHandle {
  el: HTMLElement
  dispose: () => void
}

function decadeStartOf(year: number): number {
  return year - (((year % 10) + 10) % 10)
}

function navChevronBtn(icon: 'lucide:chevron-left' | 'lucide:chevron-right', fallback: 'chevron-left' | 'chevron-right', tip: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'dock-btn cal-nav'
  btn.dataset.tip = tip
  btn.setAttribute('aria-label', tip)
  renderIcon(btn, icon, fallback)
  btn.addEventListener('click', onClick)
  return btn
}

function toggleChipBtn(cls: string): { btn: HTMLButtonElement; textEl: HTMLSpanElement; caretEl: HTMLSpanElement } {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = cls
  const textEl = document.createElement('span')
  textEl.className = 'cal-jump-year-text'
  const caretEl = document.createElement('span')
  caretEl.className = 'cal-jump-caret'
  btn.append(textEl, caretEl)
  return { btn, textEl, caretEl }
}

function focusActiveInside(root: HTMLElement, fallback?: HTMLElement | null): void {
  if (!root.isConnected) return
  const target =
    root.querySelector<HTMLElement>(
      '.cal-weekpick-row[data-current="1"], .datepick-unit[data-current="1"], .cal-pick-quarter[data-current="1"], .cal-cell[data-selected="1"]',
    ) ??
    fallback ??
    root.querySelector<HTMLElement>('.cal-weekpick-row, .datepick-unit, .cal-pick-quarter, .cal-cell:not(.cal-pad), button:not(:disabled)')
  if (!target) return
  const weekList = target.closest<HTMLElement>('.cal-pick-weeks')
  if (weekList && target.classList.contains('cal-weekpick-row')) {
    weekList.scrollTop = Math.max(0, target.offsetTop - weekList.clientHeight / 2 + target.offsetHeight / 2)
  }
  target.focus({ preventScroll: true })
}

export function calendarNavPicker(opts: CalendarNavPickerOpts): CalendarNavPickerHandle {
  const today = todayISO()
  const anchorDate = opts.selected || today
  const selectedYear = Number(anchorDate.slice(0, 4)) || Number(today.slice(0, 4))
  const selectedMonthStr = anchorDate.slice(0, 7)
  const selectedQuarter = quarterOf(anchorDate)
  const selectedWeek = isoWeekInfo(anchorDate)
  const todayYear = Number(today.slice(0, 4))
  const todayMonthStr = today.slice(0, 7)
  const todayQuarter = quarterOf(today)
  const todayWeek = isoWeekInfo(today)
  const monthsShort = t('ui.cal.monthsShort').split(',')
  const quarterRanges = t('ui.cal.quarterRanges').split(',')

  const root = document.createElement('div')
  root.className = `cal datepick cal-jump cal-jump-${opts.kind}`

  let dayGrid: MonthGrid | null = null
  let pageStepHandler: ((delta: -1 | 1) => void) | null = null

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      const buttons = [...root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
      if (buttons.length === 0) return
      const active = document.activeElement
      const idx = active instanceof HTMLButtonElement ? buttons.indexOf(active) : -1
      e.preventDefault()
      const next = e.shiftKey
        ? (idx <= 0 ? buttons.length - 1 : idx - 1)
        : (idx < 0 || idx >= buttons.length - 1 ? 0 : idx + 1)
      buttons[next]?.focus({ preventScroll: true })
      return
    }
    const active = document.activeElement
    if (!(active instanceof HTMLButtonElement) || !root.contains(active)) return
    const container = active.closest<HTMLElement>(
      '.cal-pick-weeks, .cal-pick-quarters, .datepick-units, .cal-grid',
    )
    if (!container) return

    let items: HTMLButtonElement[] = []
    let cols = 1
    if (container.classList.contains('cal-pick-weeks')) {
      items = [...container.querySelectorAll<HTMLButtonElement>('.cal-weekpick-row:not(:disabled)')]
      cols = 1
    } else if (container.classList.contains('cal-pick-quarters')) {
      items = [...container.querySelectorAll<HTMLButtonElement>('.cal-pick-quarter:not(:disabled)')]
      cols = 2
    } else if (container.classList.contains('datepick-units-years')) {
      items = [...container.querySelectorAll<HTMLButtonElement>('.datepick-unit:not(:disabled)')]
      cols = 5
    } else if (container.classList.contains('datepick-units')) {
      items = [...container.querySelectorAll<HTMLButtonElement>('.datepick-unit:not(:disabled)')]
      cols = 4
    } else if (container.classList.contains('cal-grid')) {
      items = [...container.querySelectorAll<HTMLButtonElement>('.cal-cell:not(.cal-pad):not(:disabled)')]
      cols = 7
    }
    if (items.length === 0) return
    const idx = items.indexOf(active)
    if (idx < 0) return

    let nextIdx: number | null = null
    if (e.key === 'ArrowLeft' && cols > 1) nextIdx = Math.max(0, idx - 1)
    else if (e.key === 'ArrowRight' && cols > 1) nextIdx = Math.min(items.length - 1, idx + 1)
    else if (e.key === 'ArrowUp') nextIdx = Math.max(0, idx - cols)
    else if (e.key === 'ArrowDown') nextIdx = Math.min(items.length - 1, idx + cols)
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = items.length - 1
    else if (e.key === 'PageUp') {
      if (container.classList.contains('cal-pick-weeks')) nextIdx = Math.max(0, idx - 5)
      else if (pageStepHandler) {
        e.preventDefault()
        pageStepHandler(-1)
        return
      }
    } else if (e.key === 'PageDown') {
      if (container.classList.contains('cal-pick-weeks')) nextIdx = Math.min(items.length - 1, idx + 5)
      else if (pageStepHandler) {
        e.preventDefault()
        pageStepHandler(1)
        return
      }
    }
    if (nextIdx === null) return
    e.preventDefault()
    const target = items[nextIdx]
    if (!target) return
    if (container.classList.contains('cal-pick-weeks')) target.scrollIntoView({ block: 'nearest' })
    target.focus({ preventScroll: !container.classList.contains('cal-pick-weeks') })
  })

  if (opts.kind === 'year') {
    let decadeYear = selectedYear
    const sub = document.createElement('div')
    sub.className = 'datepick-sub'
    const head = document.createElement('div')
    head.className = 'cal-head'
    const mid = document.createElement('span')
    mid.className = 'cal-label'
    const prev = navChevronBtn('lucide:chevron-left', 'chevron-left', t('ui.cal.prevDecade'), () => {
      decadeYear -= 10
      paint(true)
    })
    const next = navChevronBtn('lucide:chevron-right', 'chevron-right', t('ui.cal.nextDecade'), () => {
      decadeYear += 10
      paint(true)
    })
    head.append(prev, mid, next)
    sub.appendChild(head)
    root.appendChild(sub)

    let units: HTMLElement | null = null
    const paint = (refocus = false): void => {
      const start = decadeStartOf(decadeYear)
      mid.textContent = `${start}–${start + 9}`
      const fresh = yearUnits(
        start,
        selectedYear,
        (date) => opts.onPick(dateWithYear(anchorDate, Number(date.slice(0, 4)))),
        (y) => t('ui.cal.yearLabel', { y: String(y) }),
        todayYear,
      )
      if (units?.isConnected) units.replaceWith(fresh)
      else sub.appendChild(fresh)
      units = fresh
      if (refocus) focusActiveInside(root)
    }
    pageStepHandler = (delta) => {
      decadeYear += delta * 10
      paint(true)
    }
    paint()
  } else if (opts.kind === 'quarter') {
    let browsingYear = selectedYear
    let decadeYear = selectedYear
    let mode: 'quarter' | 'year' = 'quarter'
    const sub = document.createElement('div')
    sub.className = 'datepick-sub'
    const head = document.createElement('div')
    head.className = 'cal-head'
    const { btn: mid, textEl: midText, caretEl: caret } = toggleChipBtn('cal-label cal-jump-year')
    const prev = navChevronBtn('lucide:chevron-left', 'chevron-left', t('ui.cal.prevYear'), () => {
      if (mode === 'year') decadeYear -= 10
      else browsingYear -= 1
      paint(true)
    })
    const next = navChevronBtn('lucide:chevron-right', 'chevron-right', t('ui.cal.nextYear'), () => {
      if (mode === 'year') decadeYear += 10
      else browsingYear += 1
      paint(true)
    })
    mid.addEventListener('click', () => {
      if (mode === 'quarter') {
        decadeYear = browsingYear
        mode = 'year'
      } else mode = 'quarter'
      paint(true)
    })
    head.append(prev, mid, next)
    sub.appendChild(head)
    root.appendChild(sub)

    let bodyEl: HTMLElement | null = null
    const paint = (refocus = false): void => {
      if (mode === 'year') {
        const start = decadeStartOf(decadeYear)
        midText.textContent = `${start}–${start + 9}`
        caret.replaceChildren(createIcon('chevron-up', 'sm'))
        mid.dataset.tip = t('ui.cal.pickQuarter')
        mid.setAttribute('aria-label', `${start}–${start + 9}`)
        mid.setAttribute('aria-expanded', 'true')
        prev.dataset.tip = t('ui.cal.prevDecade')
        prev.setAttribute('aria-label', t('ui.cal.prevDecade'))
        next.dataset.tip = t('ui.cal.nextDecade')
        next.setAttribute('aria-label', t('ui.cal.nextDecade'))
      } else {
        midText.textContent = t('ui.cal.yearLabel', { y: String(browsingYear) })
        caret.replaceChildren(createIcon('chevron-down', 'sm'))
        mid.dataset.tip = t('ui.cal.chooseYear')
        mid.setAttribute('aria-label', midText.textContent)
        mid.setAttribute('aria-expanded', 'false')
        prev.dataset.tip = t('ui.cal.prevYear')
        prev.setAttribute('aria-label', t('ui.cal.prevYear'))
        next.dataset.tip = t('ui.cal.nextYear')
        next.setAttribute('aria-label', t('ui.cal.nextYear'))
      }

      const fresh =
        mode === 'year'
          ? yearUnits(
              decadeStartOf(decadeYear),
              browsingYear,
              (date) => {
                browsingYear = Number(date.slice(0, 4))
                mode = 'quarter'
                paint(true)
              },
              (y) => t('ui.cal.yearLabel', { y: String(y) }),
              todayYear,
            )
          : (() => {
              const grid = document.createElement('div')
              grid.className = 'cal-pick-quarters'
              for (let q = 1; q <= 4; q++) {
                const btn = document.createElement('button')
                btn.type = 'button'
                btn.className = 'cal-cell datepick-unit cal-pick-quarter'
                btn.dataset.quarter = String(q)
                const range = quarterRanges[q - 1] ?? ''
                const label = t('ui.cal.quarterOption', { y: String(browsingYear), q: String(q), range })
                btn.dataset.tip = label
                btn.setAttribute('aria-label', label)
                const isCurrent = browsingYear === selectedYear && q === selectedQuarter
                if (isCurrent) btn.dataset.current = '1'
                if (browsingYear === todayYear && q === todayQuarter) btn.dataset.today = '1'
                btn.setAttribute('aria-pressed', String(isCurrent))
                const code = document.createElement('span')
                code.className = 'cal-pick-quarter-code'
                code.textContent = t('ui.cal.quarterChip', { q: String(q) })
                const subRange = document.createElement('span')
                subRange.className = 'cal-pick-quarter-range'
                subRange.textContent = range
                btn.append(code, subRange)
                btn.addEventListener('click', () => opts.onPick(dateWithQuarter(anchorDate, browsingYear, q)))
                grid.appendChild(btn)
              }
              return grid
            })()
      if (bodyEl?.isConnected) bodyEl.replaceWith(fresh)
      else sub.appendChild(fresh)
      bodyEl = fresh
      if (refocus) focusActiveInside(root, mid)
    }
    pageStepHandler = (delta) => {
      if (mode === 'year') decadeYear += delta * 10
      else browsingYear += delta
      paint(true)
    }
    paint()
  } else if (opts.kind === 'month') {
    let browsingYear = selectedYear
    let decadeYear = selectedYear
    let mode: 'month' | 'year' = 'month'
    const sub = document.createElement('div')
    sub.className = 'datepick-sub'
    const head = document.createElement('div')
    head.className = 'cal-head'
    const { btn: mid, textEl: midText, caretEl: caret } = toggleChipBtn('cal-label cal-jump-year')
    const prev = navChevronBtn('lucide:chevron-left', 'chevron-left', t('ui.cal.prevYear'), () => {
      if (mode === 'year') decadeYear -= 10
      else browsingYear -= 1
      paint(true)
    })
    const next = navChevronBtn('lucide:chevron-right', 'chevron-right', t('ui.cal.nextYear'), () => {
      if (mode === 'year') decadeYear += 10
      else browsingYear += 1
      paint(true)
    })
    mid.addEventListener('click', () => {
      if (mode === 'month') {
        decadeYear = browsingYear
        mode = 'year'
      } else mode = 'month'
      paint(true)
    })
    head.append(prev, mid, next)
    sub.appendChild(head)
    root.appendChild(sub)

    let units: HTMLElement | null = null
    const paint = (refocus = false): void => {
      if (mode === 'year') {
        const start = decadeStartOf(decadeYear)
        midText.textContent = `${start}–${start + 9}`
        caret.replaceChildren(createIcon('chevron-up', 'sm'))
        mid.dataset.tip = t('ui.cal.chooseMonth')
        mid.setAttribute('aria-label', `${start}–${start + 9}`)
        mid.setAttribute('aria-expanded', 'true')
        prev.dataset.tip = t('ui.cal.prevDecade')
        prev.setAttribute('aria-label', t('ui.cal.prevDecade'))
        next.dataset.tip = t('ui.cal.nextDecade')
        next.setAttribute('aria-label', t('ui.cal.nextDecade'))
      } else {
        midText.textContent = t('ui.cal.yearLabel', { y: String(browsingYear) })
        caret.replaceChildren(createIcon('chevron-down', 'sm'))
        mid.dataset.tip = t('ui.cal.chooseYear')
        mid.setAttribute('aria-label', midText.textContent)
        mid.setAttribute('aria-expanded', 'false')
        prev.dataset.tip = t('ui.cal.prevYear')
        prev.setAttribute('aria-label', t('ui.cal.prevYear'))
        next.dataset.tip = t('ui.cal.nextYear')
        next.setAttribute('aria-label', t('ui.cal.nextYear'))
      }
      const fresh =
        mode === 'year'
          ? yearUnits(
              decadeStartOf(decadeYear),
              browsingYear,
              (date) => {
                browsingYear = Number(date.slice(0, 4))
                mode = 'month'
                paint(true)
              },
              (y) => t('ui.cal.yearLabel', { y: String(y) }),
              todayYear,
            )
          : monthUnits(
              browsingYear,
              selectedMonthStr,
              (date) => opts.onPick(dateWithMonth(anchorDate, browsingYear, Number(date.slice(5, 7)))),
              (y, m) => t('ui.cal.monthLabel', { y: String(y), m: String(m) }),
              (m) => monthsShort[m - 1] ?? String(m),
              todayMonthStr,
            )
      if (units?.isConnected) units.replaceWith(fresh)
      else sub.appendChild(fresh)
      units = fresh
      if (refocus) focusActiveInside(root, mid)
    }
    pageStepHandler = (delta) => {
      if (mode === 'year') decadeYear += delta * 10
      else browsingYear += delta
      paint(true)
    }
    paint()

    const foot = document.createElement('div')
    foot.className = 'datepick-foot'
    const backThisMonth = document.createElement('button')
    backThisMonth.type = 'button'
    backThisMonth.className = 'datepick-today cal-jump-today'
    backThisMonth.textContent = t('ui.cal.thisMonth')
    backThisMonth.addEventListener('click', () =>
      opts.onPick(dateWithMonth(anchorDate, todayYear, Number(today.slice(5, 7)))),
    )
    foot.appendChild(backThisMonth)
    root.appendChild(foot)
  } else if (opts.kind === 'week') {
    let browsingIsoYear = selectedWeek?.isoYear ?? selectedYear
    let decadeYear = browsingIsoYear
    let mode: 'week' | 'year' = 'week'
    const sub = document.createElement('div')
    sub.className = 'datepick-sub'
    const head = document.createElement('div')
    head.className = 'cal-head'
    const { btn: mid, textEl: midText, caretEl: caret } = toggleChipBtn('cal-label cal-jump-year')
    const prev = navChevronBtn('lucide:chevron-left', 'chevron-left', t('ui.cal.prevYear'), () => {
      if (mode === 'year') decadeYear -= 10
      else browsingIsoYear -= 1
      paint(true)
    })
    const next = navChevronBtn('lucide:chevron-right', 'chevron-right', t('ui.cal.nextYear'), () => {
      if (mode === 'year') decadeYear += 10
      else browsingIsoYear += 1
      paint(true)
    })
    mid.addEventListener('click', () => {
      if (mode === 'week') {
        decadeYear = browsingIsoYear
        mode = 'year'
      } else mode = 'week'
      paint(true)
    })
    head.append(prev, mid, next)
    sub.appendChild(head)
    root.appendChild(sub)

    let bodyEl: HTMLElement | null = null
    const paint = (refocus = false): void => {
      if (mode === 'year') {
        const start = decadeStartOf(decadeYear)
        midText.textContent = `${start}–${start + 9}`
        caret.replaceChildren(createIcon('chevron-up', 'sm'))
        mid.dataset.tip = t('ui.cal.pickWeek')
        mid.setAttribute('aria-label', `${start}–${start + 9}`)
        mid.setAttribute('aria-expanded', 'true')
        prev.dataset.tip = t('ui.cal.prevDecade')
        prev.setAttribute('aria-label', t('ui.cal.prevDecade'))
        next.dataset.tip = t('ui.cal.nextDecade')
        next.setAttribute('aria-label', t('ui.cal.nextDecade'))
      } else {
        midText.textContent = t('ui.cal.yearLabel', { y: String(browsingIsoYear) })
        caret.replaceChildren(createIcon('chevron-down', 'sm'))
        mid.dataset.tip = t('ui.cal.chooseYear')
        mid.setAttribute('aria-label', midText.textContent)
        mid.setAttribute('aria-expanded', 'false')
        prev.dataset.tip = t('ui.cal.prevYear')
        prev.setAttribute('aria-label', t('ui.cal.prevYear'))
        next.dataset.tip = t('ui.cal.nextYear')
        next.setAttribute('aria-label', t('ui.cal.nextYear'))
      }

      const fresh =
        mode === 'year'
          ? yearUnits(
              decadeStartOf(decadeYear),
              browsingIsoYear,
              (date) => {
                browsingIsoYear = Number(date.slice(0, 4))
                mode = 'week'
                paint(true)
              },
              (y) => t('ui.cal.yearLabel', { y: String(y) }),
              todayWeek?.isoYear ?? todayYear,
            )
          : (() => {
              const list = document.createElement('div')
              list.className = 'cal-pick-weeks'
              list.setAttribute('role', 'listbox')
              for (const span of isoWeeksInYear(browsingIsoYear)) {
                const btn = document.createElement('button')
                btn.type = 'button'
                btn.className = 'cal-weekpick-row'
                btn.dataset.week = String(span.week)
                btn.dataset.start = span.start
                btn.dataset.end = span.end
                const isCurrent =
                  selectedWeek !== null && browsingIsoYear === selectedWeek.isoYear && span.week === selectedWeek.week
                const isToday =
                  todayWeek !== null && browsingIsoYear === todayWeek.isoYear && span.week === todayWeek.week
                if (isCurrent) btn.dataset.current = '1'
                if (isToday) btn.dataset.today = '1'
                btn.setAttribute('aria-selected', String(isCurrent))
                const wLabel = document.createElement('span')
                wLabel.className = 'cal-weekpick-num'
                wLabel.textContent = t('ui.cal.weekChip', { w: String(span.week) })
                const crossYear =
                  span.start.slice(0, 4) !== span.end.slice(0, 4) ||
                  Number(span.start.slice(0, 4)) !== browsingIsoYear
                const rangeText = crossYear
                  ? `${span.start} – ${span.end}`
                  : `${span.start.slice(5)} – ${span.end.slice(5)}`
                const rangeEl = document.createElement('span')
                rangeEl.className = 'cal-weekpick-range'
                rangeEl.textContent = rangeText
                btn.append(wLabel, rangeEl)
                btn.addEventListener('click', () => opts.onPick(dateWithIsoWeek(anchorDate, browsingIsoYear, span.week)))
                list.appendChild(btn)
              }
              return list
            })()
      if (bodyEl?.isConnected) bodyEl.replaceWith(fresh)
      else sub.appendChild(fresh)
      bodyEl = fresh
      if (refocus) focusActiveInside(root, mid)
    }
    pageStepHandler = (delta) => {
      if (mode === 'year') decadeYear += delta * 10
      else browsingIsoYear += delta
      paint(true)
    }
    paint()
  } else {
    // 统一日期跳转：日网格 ＋ 头部年月直接切换 ＋ 今天
    let previewDate = anchorDate
    let mode: 'day' | 'month' | 'year' = 'day'
    let decadeYear = selectedYear
    const body = document.createElement('div')
    body.className = 'datepick-body'
    root.appendChild(body)

    const paint = (refocus = false): void => {
      dayGrid?.dispose()
      dayGrid = null
      body.replaceChildren()
      const previewYear = Number(previewDate.slice(0, 4))

      if (mode === 'day') {
        const head = document.createElement('div')
        head.className = 'cal-head cal-jump-dayhead'
        const { btn: yearBtn, textEl: yearText, caretEl: yearCaret } = toggleChipBtn('cal-label cal-jump-year')
        const { btn: monthBtn, textEl: monthText, caretEl: monthCaret } = toggleChipBtn('cal-label cal-jump-month')
        yearCaret.replaceChildren(createIcon('chevron-down', 'sm'))
        monthCaret.replaceChildren(createIcon('chevron-down', 'sm'))
        yearBtn.dataset.tip = t('ui.cal.chooseYear')
        monthBtn.dataset.tip = t('ui.cal.chooseMonth')

        const syncDayHead = (cursorMonth: string): void => {
          const [cy, cm] = cursorMonth.split('-').map(Number)
          const yLabel = t('ui.cal.yearLabel', { y: String(cy) })
          const mLabel = monthsShort[(cm ?? 1) - 1] ?? String(cm)
          yearText.textContent = yLabel
          yearBtn.setAttribute('aria-label', yLabel)
          yearBtn.setAttribute('aria-expanded', 'false')
          monthText.textContent = mLabel
          monthBtn.setAttribute('aria-label', t('ui.cal.monthLabel', { y: String(cy), m: String(cm) }))
          monthBtn.setAttribute('aria-expanded', 'false')
        }

        const prev = navChevronBtn('lucide:chevron-left', 'chevron-left', t('ui.cal.prevMonth'), () => {
          dayGrid?.step(-1)
        })
        const next = navChevronBtn('lucide:chevron-right', 'chevron-right', t('ui.cal.nextMonth'), () => {
          dayGrid?.step(1)
        })
        yearBtn.addEventListener('click', () => {
          decadeYear = Number(previewDate.slice(0, 4))
          mode = 'year'
          paint(true)
        })
        monthBtn.addEventListener('click', () => {
          mode = 'month'
          paint(true)
        })
        const switchers = document.createElement('div')
        switchers.className = 'cal-jump-switchers'
        switchers.append(yearBtn, monthBtn)
        head.append(prev, switchers, next)

        dayGrid = monthGrid({
          initial: previewDate.slice(0, 7),
          head,
          outOfMonth: 'dim',
          selected: (cursorMonth) => {
            if (previewDate.slice(0, 7) !== cursorMonth) previewDate = dayInMonth(cursorMonth, previewDate)
            return previewDate
          },
          onCursor: (cursorMonth, sel) => {
            if (sel) previewDate = sel
            syncDayHead(cursorMonth)
          },
          onPick: (date) => opts.onPick(date),
          ...(opts.mark ? { mark: opts.mark } : {}),
          dayLabel: (date) => t('ui.datepick.dayLabel', { date }),
        })
        syncDayHead(previewDate.slice(0, 7))
        body.appendChild(dayGrid.el)
        pageStepHandler = (delta) => {
          dayGrid?.step(delta)
          focusActiveInside(root)
        }
        if (refocus) focusActiveInside(root)
        return
      }

      const sub = document.createElement('div')
      sub.className = 'datepick-sub'
      const head = document.createElement('div')
      head.className = 'cal-head'
      const { btn: mid, textEl: midText, caretEl: caret } = toggleChipBtn('cal-label cal-jump-year')
      const prev = navChevronBtn(
        'lucide:chevron-left',
        'chevron-left',
        mode === 'year' ? t('ui.cal.prevDecade') : t('ui.cal.prevYear'),
        () => {
          if (mode === 'year') decadeYear -= 10
          else previewDate = dateWithYear(previewDate, previewYear - 1)
          paint(true)
        },
      )
      const next = navChevronBtn(
        'lucide:chevron-right',
        'chevron-right',
        mode === 'year' ? t('ui.cal.nextDecade') : t('ui.cal.nextYear'),
        () => {
          if (mode === 'year') decadeYear += 10
          else previewDate = dateWithYear(previewDate, previewYear + 1)
          paint(true)
        },
      )
      if (mode === 'year') {
        const start = decadeStartOf(decadeYear)
        midText.textContent = `${start}–${start + 9}`
        caret.replaceChildren(createIcon('chevron-up', 'sm'))
        mid.dataset.tip = t('ui.cal.pickDate')
        mid.setAttribute('aria-label', midText.textContent)
        mid.setAttribute('aria-expanded', 'true')
        mid.addEventListener('click', () => {
          mode = 'day'
          paint(true)
        })
        head.append(prev, mid, next)
        sub.append(
          head,
          yearUnits(
            start,
            previewYear,
            (date) => {
              previewDate = dateWithYear(previewDate, Number(date.slice(0, 4)))
              mode = 'day'
              paint(true)
            },
            (y) => t('ui.cal.yearLabel', { y: String(y) }),
            todayYear,
          ),
        )
        pageStepHandler = (delta) => {
          decadeYear += delta * 10
          paint(true)
        }
      } else {
        midText.textContent = t('ui.cal.yearLabel', { y: String(previewYear) })
        caret.replaceChildren(createIcon('chevron-down', 'sm'))
        mid.dataset.tip = t('ui.cal.chooseYear')
        mid.setAttribute('aria-label', midText.textContent)
        mid.setAttribute('aria-expanded', 'false')
        mid.addEventListener('click', () => {
          decadeYear = previewYear
          mode = 'year'
          paint(true)
        })
        head.append(prev, mid, next)
        sub.append(
          head,
          monthUnits(
            previewYear,
            previewDate.slice(0, 7),
            (date) => {
              previewDate = dateWithMonth(previewDate, previewYear, Number(date.slice(5, 7)))
              mode = 'day'
              paint(true)
            },
            (y, m) => t('ui.cal.monthLabel', { y: String(y), m: String(m) }),
            (m) => monthsShort[m - 1] ?? String(m),
            todayMonthStr,
          ),
        )
        pageStepHandler = (delta) => {
          previewDate = dateWithYear(previewDate, previewYear + delta)
          paint(true)
        }
      }
      body.appendChild(sub)
      if (refocus) focusActiveInside(root, mid)
    }
    paint()

    const foot = document.createElement('div')
    foot.className = 'datepick-foot'
    const todayBtn = document.createElement('button')
    todayBtn.type = 'button'
    todayBtn.className = 'datepick-today cal-jump-today'
    todayBtn.textContent = t('ui.cal.today')
    todayBtn.addEventListener('click', () => opts.onPick(todayISO()))
    foot.appendChild(todayBtn)
    root.appendChild(foot)
  }

  requestAnimationFrame(() => focusActiveInside(root))

  return {
    el: root,
    dispose: () => {
      dayGrid?.dispose()
      dayGrid = null
    },
  }
}
