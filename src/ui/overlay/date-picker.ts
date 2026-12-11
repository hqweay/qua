/**
 * **日期选择器**（斜杠菜单「日期」/ 日历抬头快跳的落点）：一个月网格 ＋ 「今日」按钮，
 * 可选带粒度段（`scale` 给了才渲染——日历快跳用它一次选「去哪天、哪个尺度」）。
 *
 * 为什么是一个浮层而不是一张卡：它回答「**选哪一天（哪个尺度）**」，是一次性的任务面——
 * 选完即走，不常驻。日历卡回答的是「哪天写过、怎么去」（导航，常驻）。
 * 两者共用同一个月网格原语（`chrome/month-grid`），差异只剩策略参数：
 * 选择器的月外格子**灰显可点**（「引用下月 3 号」不该被月界挡住）。
 *
 * 点格/点「今日」都只回调 `onPick(date, mode)`：**物化与插引用不在这里**——
 * 那是命令路径的事（`core.editor/insert-date-ref` 带日期），选择器只回答日期（与尺度）。
 * 粒度只是跳转语义（落到哪个尺度看），选择器不替调用方决定跳法。
 */
import { todayISO, type CalendarMode } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { monthGrid } from '../chrome/month-grid.ts'
import { CALENDAR_MODES } from '../views/calendar-time.ts'

export interface DatePickerOpts {
  /** 初始显示的月份（`YYYY-MM-DD`）；缺省本月。快跳从当前锚月开窗，不从今天开 */
  initial?: string
  /** 初始粒度；给了才渲染粒度段（斜杠插日期不需要尺度——它选的是某一天本身） */
  scale?: CalendarMode
  /** 选中某一天（`YYYY-MM-DD`）与当前粒度。一次选择关一次浮层，由调用方负责关 */
  onPick: (date: string, mode?: CalendarMode) => void
}

export function datePicker(opts: DatePickerOpts): HTMLElement {
  const root = document.createElement('div')
  root.className = 'cal datepick'
  let scale = opts.scale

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
      })
      seg.appendChild(b)
    }
    root.appendChild(seg)
  }

  root.appendChild(
    monthGrid({
      ...(opts.initial !== undefined ? { initial: opts.initial } : {}),
      outOfMonth: 'dim',
      onPick: (date) => opts.onPick(date, scale),
      dayLabel: (date) => t('ui.datepick.dayLabel', { date }),
    }).el,
  )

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
