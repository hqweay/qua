/**
 * **月网格原语**：月份游标 ＋ 翻月 ＋ 点月份回本月 ＋ 星期表头 ＋ 日子格子。
 *
 * 为什么抽出来：「一个月」这套拼装（游标、翻月、表头、今天标记、格子画法）
 * 同时是**日历卡**（导航：点格去那天）与**日期选择器**（选择：点格选那天）的身体。
 * 两者的差异只有几个真实的策略点，都留成参数，不留分叉：
 *   · **月标签动作**：缺省点它＝回本月；`onLabelClick` 给了就交给调用方
 *     （日历卡用它开年月快跳；选择器不传，保持旧口径）；自定义抬头同理；
 *   · **月外的格子**：`blank`（占位不可点）｜ `dim`（灰显可点——选择器要让跨月那天也能选）；
 *   · **每格的额外标记**：`mark`（卡用它一次性标「哪几天写过」）；
 *   · **选中日**（`selected`）：每画一次按当前月求一次，翻月由调用方把选中日夹进新月。
 *
 * 周号列/农历/节日不在这里拍阈值：`CalendarFitter` 按实际格宽高、字体与缩放做带滞回的
 * 整版裁决（`calendar-fit.ts`），这里只负责把字串与节点备齐、按属性显隐。
 *
 * 这一层不认 `kb`／`registry`：存不存在、点了去哪，都由调用方给（与 `card-parts` 同一口径）。
 * 月份的算术只有一份（`view-calendar` 的 `monthCells`／`shiftMonth`）。
 */
import {
  calendarDayLabel,
  effectiveWeekStart,
  festivalShortOf,
  getCalendarDisplayPrefs,
  isJournalDate,
  isoWeekNumberForWeek,
  todayISO,
} from '../../core/index.ts'
import { getLocale, t } from '../../core/infra/msg.ts'
import { monthCells, shiftMonth } from '../views/view-calendar.ts'
import { renderIcon } from '../../view/icons.ts'
import { KeyedNodes, syncChildren } from '../../view/reconcile.ts'
import { CalendarFitter } from './calendar-fit.ts'

/** 只给翻月设边界，不能把半开日期区间的次日截回当天。 */
export function monthGridMonthAfter(month: string, delta: number): string | null {
  if (!isJournalDate(`${month}-01`)) return null
  const next = shiftMonth(month, delta)
  return isJournalDate(`${next}-01`) ? next : null
}

export interface MonthGridOpts {
  /** 初始显示的月份（`YYYY-MM-DD` 或 `YYYY-MM`）；缺省＝本月。跳转类入口从当前锚月开窗，不从今天开 */
  initial?: string
  /**
   * 整周为一格（日期选择器的「周」粒度）：每行是一颗覆盖整周的按钮，点行＝选该周
   * （回调给周一的日期）。缺省按日格。`mark` 的 map 在此模式以周一为键、值为行按钮。
   */
  pickWeek?: boolean
  /** 每次重画后报告当前游标月与选中日（调用方同一弹窗保住浏览位置、卡同步抬头时用） */
  onCursor?: (month: string, selected: string | null) => void
  /** 月标签的提示与读屏名（缺省「回到本月」；给了 `onLabelClick` 时改用「切换年月」） */
  labelTip?: string
  /** 点月标签：给了它则由调用方处理（日历卡开年月快跳）；缺省回本月 */
  onLabelClick?: (parts: { label: HTMLButtonElement; head: HTMLElement }) => void
  /** 点某天（拿原始事件：卡要用修饰键算落点，选择器不需要） */
  onPick: (date: string, e: MouseEvent) => void
  outOfMonth: 'blank' | 'dim'
  /** 每格的读屏文案（两处动作不同：「打开这天的日记」／「选这一天」） */
  dayLabel: (date: string) => string
  /** 每次重画后追加的标记（一次拿到全部格子，调用方在这里一次性读「哪几天写过」） */
  mark?: (cells: ReadonlyMap<string, HTMLButtonElement>) => void
  /** 选中日（`YYYY-MM-DD`）：每次重画按当前游标月求一次，命中的格子带 `data-selected` */
  selected?: (cursor: string) => string | null
  /** 自定义抬头：给了就沿用调用方的整条抬头，不再造内置 prev/label/next */
  head?: HTMLElement
}

export interface MonthGrid {
  el: HTMLElement
  /** 重画（翻月内部自动调；库里的「写过」变了要跟上时由调用方调） */
  refresh: () => void
  /** 跳到某个月（`YYYY-MM`）；从年月快跳回来用，不改变「回本月」等其它入口 */
  goTo: (month: string) => void
  /** 翻月（±1）：自定义抬头接自己的翻月按钮 */
  step: (delta: number) => void
  /** 摘卡/换面时收掉观察器与测量探针 */
  dispose: () => void
}

/** 本月格子集合：date → 格子（重画时重建；`mark` 与调用方都按它找格子） */
export function monthGrid(opts: MonthGridOpts): MonthGrid {
  const el = document.createElement('div')
  el.className = 'cal'

  /** 当前显示的月份（`YYYY-MM`；视图状态，不入库：翻月是本次查看的一部分，不是配置） */
  let cursor = (opts.initial ?? todayISO()).slice(0, 7)
  if (!isJournalDate(`${cursor}-01`)) cursor = todayISO().slice(0, 7)

  let label: HTMLButtonElement | null = null
  let prev: HTMLButtonElement | null = null
  let next: HTMLButtonElement | null = null
  if (opts.head) {
    el.appendChild(opts.head)
  } else {
    const head = document.createElement('div')
    head.className = 'cal-head'
    prev = document.createElement('button')
    prev.type = 'button'
    prev.className = 'dock-btn cal-nav'
    prev.dataset.tip = t('ui.cal.prevMonth')
    prev.setAttribute('aria-label', t('ui.cal.prevMonth'))
    renderIcon(prev, 'lucide:chevron-left', 'chevron-left')
    label = document.createElement('button')
    label.type = 'button'
    label.className = 'cal-label'
    const labelTip = opts.labelTip ?? t('ui.cal.thisMonth')
    label.dataset.tip = labelTip
    label.setAttribute('aria-label', labelTip)
    if (opts.onLabelClick) label.setAttribute('aria-haspopup', 'dialog')
    label.addEventListener('click', () => {
      if (opts.onLabelClick) {
        opts.onLabelClick({ label: label!, head })
        return
      }
      cursor = todayISO().slice(0, 7)
      paint()
    })
    next = document.createElement('button')
    next.type = 'button'
    next.className = 'dock-btn cal-nav'
    next.dataset.tip = t('ui.cal.nextMonth')
    next.setAttribute('aria-label', t('ui.cal.nextMonth'))
    renderIcon(next, 'lucide:chevron-right', 'chevron-right')
    head.append(prev, label, next)
    el.appendChild(head)
  }

  const grid = document.createElement('div')
  grid.className = 'cal-grid'
  el.appendChild(grid)

  /**
   * 格子按日期复用（对账原语 `reconcile.ts`）：点一格去那天之后，宿主重画会调
   * `refresh`，格子只许就地更新标记——整片重建会让指针下那格的悬停底色与
   * 说明层各闪一次（节点摘下 → 底色掉回透明重淡、tip 按新身份重新排程）。
   * 表头与空格同理按位复用；翻月时不在这个月的格子退场（池只留当前屏）。
   */
  const dayCells = new KeyedNodes<string, HTMLButtonElement>()
  const weekRows = new KeyedNodes<string, HTMLButtonElement>()
  const pads: HTMLSpanElement[] = []
  const headers: HTMLSpanElement[] = t('ui.cal.weekdays')
    .split(',')
    .map(() => {
      const cell = document.createElement('span')
      cell.className = 'cal-week'
      return cell
    })
  const weekNumHead = document.createElement('span')
  weekNumHead.className = 'cal-week cal-weeknum-head'
  const weekNumEls: HTMLSpanElement[] = []
  const weekNumFor = (i: number): HTMLSpanElement => {
    let el = weekNumEls[i]
    if (!el) {
      el = document.createElement('span')
      el.className = 'cal-weeknum'
      weekNumEls[i] = el
    }
    return el
  }
  const setFlag = (el: HTMLElement, key: string, on: boolean): void => {
    if (on) {
      if (el.dataset[key] !== '1') el.dataset[key] = '1'
    } else if (el.dataset[key] !== undefined) delete el.dataset[key]
  }
  const zh = getLocale() === 'zh'
  const cellFor = (date: string): HTMLButtonElement =>
    dayCells.take(date, () => {
      const cell = document.createElement('button')
      cell.type = 'button'
      cell.className = 'cal-cell'
      cell.dataset.date = date
      cell.dataset.tip = date
      cell.setAttribute('aria-label', opts.dayLabel(date))
      const num = document.createElement('span')
      num.className = 'cal-day'
      num.textContent = String(Number(date.slice(8, 10)))
      cell.appendChild(num)
      if (zh) {
        const lunar = document.createElement('span')
        lunar.className = 'cal-lunar'
        const festival = document.createElement('span')
        festival.className = 'cal-festival'
        cell.append(lunar, festival)
      }
      cell.addEventListener('click', (e) => opts.onPick(date, e))
      return cell
    })
  const weekRowFor = (monday: string, canPick: boolean): HTMLButtonElement =>
    weekRows.take(monday, () => {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'cal-cell cal-weekrow'
      if (canPick) {
        row.dataset.date = monday
        row.dataset.tip = monday
        row.setAttribute('aria-label', opts.dayLabel(monday))
        row.addEventListener('click', (e) => opts.onPick(monday, e))
      } else {
        row.disabled = true
      }
      return row
    })
  const padFor = (i: number): HTMLSpanElement => {
    let pad = pads[i]
    if (!pad) {
      pad = document.createElement('span')
      pad.className = 'cal-cell cal-pad'
      pads[i] = pad
    }
    return pad
  }

  const fitter = new CalendarFitter({
    grid,
    host: el,
    selectors: {
      cell: '.cal-cell:not(.cal-pad)',
      weekHead: '.cal-weeknum-head',
      weekNum: '.cal-weeknum',
      day: '.cal-day, .cal-weekdaynum',
      lunar: '.cal-lunar',
      festival: '.cal-festival',
    },
    prefs: () => {
      const display = getCalendarDisplayPrefs()
      return {
        weekNumbers: display.weekNumbers !== 'off',
        lunar: display.lunar,
        festivals: display.festivals,
        zh: getLocale() === 'zh',
      }
    },
  })

  const paint = (): void => {
    const [y, m] = cursor.split('-').map(Number)
    if (label) {
      const monthText = t('ui.cal.monthLabel', { y: String(y), m: String(m) })
      if (label.textContent !== monthText) label.textContent = monthText
    }

    const display = getCalendarDisplayPrefs()
    const weekStart = effectiveWeekStart(display)
    const showWeekNums = display.weekNumbers !== 'off'

    // 表头与周起始同一份判据：周一起始取原序，周日起始把末尾的「日」提到最前
    const weekdayLabels = t('ui.cal.weekdays').split(',')
    const orderedWeekdays = weekStart === 1 ? weekdayLabels : [weekdayLabels[6] ?? '', ...weekdayLabels.slice(0, 6)]
    headers.forEach((h, i) => {
      const w = orderedWeekdays[i] ?? ''
      if (h.textContent !== w) h.textContent = w
    })
    const desired: Node[] = []
    if (showWeekNums) {
      weekNumHead.textContent = t('ui.cal.weekNumber')
      desired.push(weekNumHead)
    }
    desired.push(...headers)

    const today = todayISO()
    if (prev) prev.disabled = monthGridMonthAfter(cursor, -1) === null
    if (next) next.disabled = monthGridMonthAfter(cursor, 1) === null
    const selected = opts.selected?.(cursor) ?? null
    const cells = new Map<string, HTMLButtonElement>()
    const weeks = monthCells(cursor, weekStart)
    const pushWeekNum = (i: number, week: string[]): void => {
      if (!showWeekNums) return
      const n = isoWeekNumberForWeek(week)
      const el = weekNumFor(i)
      const text = String(n)
      if (el.textContent !== text) el.textContent = text
      el.dataset.tip = t('ui.cal.weekOf', { n: text })
      desired.push(el)
    }
    if (opts.pickWeek) {
      weeks.forEach((week, wi) => {
        pushWeekNum(wi, week)
        const monday = week[0]!
        const canPick = isJournalDate(monday)
        const row = weekRowFor(monday, canPick)
        if (canPick) cells.set(monday, row)
        const spans: HTMLSpanElement[] = []
        for (const date of week) {
          const s = document.createElement('span')
          s.className = 'cal-weekdaynum'
          s.textContent = isJournalDate(date) ? String(Number(date.slice(8, 10))) : ''
          if (date.slice(0, 7) !== cursor) s.dataset.out = '1'
          if (date === today) s.dataset.today = '1'
          spans.push(s)
        }
        row.replaceChildren(...spans)
        desired.push(row)
      })
      weekRows.retain(weeks.map((week) => week[0]!))
    } else {
      let padIdx = 0
      weeks.forEach((week, wi) => {
        pushWeekNum(wi, week)
        for (const date of week) {
          const out = date.slice(0, 7) !== cursor
          if (!isJournalDate(date) || (out && opts.outOfMonth === 'blank')) {
            // 月外的空格：不可点、不画数字（它只是占位，让 1 号落在正确的星期几）
            desired.push(padFor(padIdx++))
            continue
          }
          const cell = cellFor(date)
          if (zh) {
            const dayLabel = calendarDayLabel(date, 'zh')
            const festFull = display.festivals ? dayLabel.festival : ''
            const festText = festivalShortOf(festFull)
            const lunarEl = cell.querySelector<HTMLElement>('.cal-lunar')
            // 第二行只留一位：节日优先，农历让位（整版由 CalendarFitter 一锤定）
            const lunarText = display.lunar && festText === '' ? dayLabel.lunar : ''
            if (lunarEl && lunarEl.textContent !== lunarText) lunarEl.textContent = lunarText
            const festEl = cell.querySelector<HTMLElement>('.cal-festival')
            if (festEl && festEl.textContent !== festText) festEl.textContent = festText
            const baseLabel = opts.dayLabel(date)
            const ariaLabel = festFull === '' ? baseLabel : `${baseLabel} · ${festFull}`
            if (cell.getAttribute('aria-label') !== ariaLabel) cell.setAttribute('aria-label', ariaLabel)
          }
          setFlag(cell, 'today', date === today)
          setFlag(cell, 'out', out)
          setFlag(cell, 'selected', date === selected)
          cells.set(date, cell)
          desired.push(cell)
        }
      })
      pads.length = padIdx
      dayCells.retain(cells.keys())
    }
    weekNumEls.length = showWeekNums ? weeks.length : 0
    syncChildren(grid, desired)
    opts.mark?.(cells)
    fitter.fit()
    opts.onCursor?.(cursor, selected)
  }

  const step = (delta: number): void => {
    const nextMonth = monthGridMonthAfter(cursor, delta)
    if (!nextMonth) return
    cursor = nextMonth
    paint()
  }
  prev?.addEventListener('click', () => step(-1))
  next?.addEventListener('click', () => step(1))

  paint()

  const goTo = (month: string): void => {
    if (!isJournalDate(`${month}-01`) || month === cursor) return
    cursor = month
    paint()
  }

  return { el, refresh: paint, goTo, step, dispose: () => fitter.dispose() }
}
