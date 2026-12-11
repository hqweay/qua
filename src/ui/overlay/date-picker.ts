/**
 * **日期选择器**（斜杠菜单「日期」/ 日历抬头快跳的落点）：按粒度选一段日期。
 *
 * 为什么是一个浮层而不是一张卡：它回答「**选哪一天（哪个尺度）**」，是一次性的任务面——
 * 选完即走，不常驻。日历卡回答的是「哪天写过、怎么去」（导航，常驻）。
 * 两者共用同一个月网格原语（`chrome/month-grid`），差异只剩策略参数：
 * 选择器的月外格子**灰显可点**（「引用下月 3 号」不该被月界挡住）。
 *
 * 给了 `scale` 才带粒度段，快跳时四个 tab 各是真选择器（不是同一个月网格换落点）：
 *   · 日＝月网格选日格；周＝月网格选整行（一周一格，点行落锚周一）；
 *   · 月＝年网格选月（12 格）；年＝十年网格选年（10 格，十年一页翻）。
 * 不给 `scale`（斜杠插日期）只渲染日格面，行为与旧版逐字一致。
 *
 * 点格/点「今日」都只回调 `onPick(date, mode)`：**物化与插引用不在这里**——
 * 那是命令路径的事（`core.editor/insert-date-ref` 带日期），选择器只回答日期（与尺度）。
 * 粒度只是跳转语义（落到哪个尺度看），选择器不替调用方决定跳法。
 */
import { todayISO, type CalendarMode } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { monthGrid } from '../chrome/month-grid.ts'
import { CALENDAR_MODES } from '../views/calendar-time.ts'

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

export function datePicker(opts: DatePickerOpts): HTMLElement {
  const root = document.createElement('div')
  root.className = 'cal datepick'
  let scale: CalendarMode | undefined = opts.scale
  const anchorDate = opts.initial ?? todayISO()
  /** 日/周共用的浏览游标月：切粒度不丢浏览位置（月/年各有年游标，互不干扰） */
  let cursorMonth = anchorDate.slice(0, 7)
  let cursorYear = Number(anchorDate.slice(0, 4)) || Number(todayISO().slice(0, 4))

  if (opts.scale !== undefined) {
    // 粒度段先行（先定尺度再选日子，与选项面板的粒度段同一副形状、同一份升序）
    const seg = document.createElement('div')
    seg.className = 'vopt-seg'
    for (const value of CALENDAR_MODES) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ui-btn vopt-seg-btn'
      b.textContent = t(`ui.calendar.mode.${value}`)
      b.setAttribute('aria-label', t(`ui.calendar.mode.${value}`))
      if (scale === value) b.dataset.active = '1'
      b.addEventListener('click', () => {
        scale = value
        seg.querySelectorAll('.vopt-seg-btn').forEach((x) => {
          delete (x as HTMLElement).dataset.active
        })
        b.dataset.active = '1'
        paintBody()
      })
      seg.appendChild(b)
    }
    root.appendChild(seg)
  }

  const body = document.createElement('div')
  body.className = 'datepick-body'
  root.appendChild(body)

  const pick = (date: string): void => opts.onPick(date, scale)

  /** 与月网格同一副头（‹ label ›）：月份/年份网格的翻页共用 */
  const navHead = (label: string, onPrev: () => void, onNext: () => void): HTMLElement => {
    const head = document.createElement('div')
    head.className = 'cal-head'
    const prev = document.createElement('button')
    prev.type = 'button'
    prev.className = 'dock-btn cal-nav'
    renderIcon(prev, 'lucide:chevron-left', 'chevron-left')
    prev.addEventListener('click', onPrev)
    const mid = document.createElement('span')
    mid.className = 'cal-label'
    mid.textContent = label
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
          paintBody()
        },
        () => {
          cursorYear++
          paintBody()
        },
      ),
    )
    const units = document.createElement('div')
    units.className = 'datepick-units'
    for (let m = 1; m <= 12; m++) {
      const date = `${cursorYear}-${String(m).padStart(2, '0')}-01`
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'cal-cell datepick-unit'
      b.dataset.date = date
      b.dataset.tip = date
      b.setAttribute('aria-label', date)
      if (date.slice(0, 7) === anchorDate.slice(0, 7)) b.dataset.current = '1'
      b.textContent = String(m)
      b.addEventListener('click', () => pick(date))
      units.appendChild(b)
    }
    el.appendChild(units)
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
          paintBody()
        },
        () => {
          cursorYear += 10
          paintBody()
        },
      ),
    )
    const units = document.createElement('div')
    units.className = 'datepick-units datepick-units-years'
    for (let y = start; y <= start + 9; y++) {
      const date = `${y}-01-01`
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'cal-cell datepick-unit'
      b.dataset.date = date
      b.dataset.tip = date
      b.setAttribute('aria-label', date)
      if (y === Number(anchorDate.slice(0, 4))) b.dataset.current = '1'
      b.textContent = String(y)
      b.addEventListener('click', () => pick(date))
      units.appendChild(b)
    }
    el.appendChild(units)
    return el
  }

  function paintBody(): void {
    body.replaceChildren()
    if (scale === 'month') {
      body.appendChild(monthBody())
      return
    }
    if (scale === 'year') {
      body.appendChild(yearBody())
      return
    }
    body.appendChild(
      monthGrid({
        initial: cursorMonth,
        ...(scale === 'week' ? { pickWeek: true } : {}),
        ...(scale === 'day' && opts.mark ? { mark: opts.mark } : {}),
        outOfMonth: 'dim',
        onCursor: (m) => {
          cursorMonth = m
        },
        onPick: (date) => pick(date),
        dayLabel: (date) => t('ui.datepick.dayLabel', { date }),
      }).el,
    )
  }
  paintBody()

  const foot = document.createElement('div')
  foot.className = 'datepick-foot'
  const today = document.createElement('button')
  today.type = 'button'
  today.className = 'datepick-today'
  today.textContent = t('ui.datepick.today')
  today.addEventListener('click', () => opts.onPick(todayISO(), scale))
  foot.appendChild(today)
  root.appendChild(foot)

  return root
}
