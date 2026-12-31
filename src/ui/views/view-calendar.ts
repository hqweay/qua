/**
 * **日历**：把一个集合投影到时间轴。四种粒度共用同一份记录分桶，只有摆法不同。
 *
 * 判据：
 *   · 一条记录先经 `spanOf` 得到点或段；没有显式结束就不补时长。
 *   · 点是一枚标记，段覆盖它经过的每一天；同一天多条仍按格内上限折叠。
 *   · 没有日期的记录列在网格下方——藏起来等于告诉用户「这些不存在」。
 *   · 只有起始日没有时刻的值走全天行；硬塞进小时轴会让它假装发生在零点。
 *   · 起止与时长是条面上的常驻信息（`spanTimeLabel` 一份，条／格／提示共用）：
 *     只藏在悬停提示里等于「要先猜中自己会悬停」；短条按可见高度分档，装不下就不画，
 *     剩下交给提示——半行截断的时刻比没有时刻更难读。
 */
import {
  belowFieldsFor,
  blockLabel,
  calendarDayLabel,
  constrainBelowFields,
  coverAssetOf,
  assetRefKindOf,
  dayKeyOf,
  dayStartMs,
  festivalShortOf,
  displayDeriveOf,
  liveRollupFace,
  displayRowPropIds,
  effectiveWeekStart,
  getCalendarDisplayPrefs,
  isoWeekNumberForWeek,
  isJournalDate,
  localDateAt,
  minuteOfDay,
  openActionOf,
  shiftISO,
  shiftJournalDate,
  sortRecords,
  spanOf,
  timeOfKey,
  todayISO,
  type BelowFields,
  type Block,
  type BlockStore,
  type DeriveStamp,
  type CalendarMode,
  type OpenAction,
  type RowDerive,
  type TimeSpan,
  type ViewConfig,
  type ViewRecord,
} from '../../core/index.ts'
import { assetViewUsable } from '../../core/infra/assets.ts'
import { getLocale, t } from '../../core/infra/msg.ts'
import { assetKeyOf, assetRefView, markAssetMissing, onAssetsChange } from '../../view/asset-views.ts'
import { createIcon } from '../../view/icons.ts'
import { fieldRowText } from '../block-ui/field-value.ts'
import { CalendarFitter } from '../chrome/calendar-fit.ts'
import { viewNote } from './view-note.ts'

export interface ViewCalendarDeps {
  store: BlockStore
  records: () => ViewRecord[]
  view: () => ViewConfig | null
  projectTitle: (record: ViewRecord, into: HTMLElement) => void
  /** 标题投影（可选）：系统日历把日记显示成「日记」而不是长日期；缺省走 blockLabel */
  labelOf?: (record: ViewRecord) => string
  /** 由宿主画抬头（中心日历自带粒度/今天/设置工具栏）；省掉内部 `vc-head` */
  headless?: boolean
  openBlock: (blockId: string, place?: OpenAction) => void
  /** 热力格里点一天 → 落锚并切到日视图（配置写口在装配层；派生栏写镜头，见 QueryView 的 setMode 分支） */
  setMode: (mode: CalendarMode) => void
  /**
   * 抬头日期快跳（可选）：在锚点元素上开日期选择弹窗（粒度段＋月网格共用原语），
   * 选完以所选粒度落锚跳转。弹窗的开关/定位/关闭归装配层（Layers），这里只报意图。
   */
  openDatePicker?: (
    anchorEl: HTMLElement,
    initialDate: string,
    initialMode: CalendarMode,
    onPick: (date: string, mode: CalendarMode) => void,
    mark?: (cells: ReadonlyMap<string, HTMLButtonElement>) => void,
  ) => void
  /**
   * 锚日的会话盒（可选）：派生栏切一次镜头就重建整台视图宿主，锚日住在实例字段里
   * 会被重建吞掉（点 11 月的格子、落到今天的日视图）。装配层给一格跨重建的盒子，
   * 锚读它、写它；真实视图不给（实例字段即够）。
   */
  anchorRef?: { date: string }
  /** 今天（本地日 `YYYY-MM-DD`）；由装配层给，测试与截图才钉得住 */
  today: () => string
  /** `ref` 值的显示名（显式 displayProps 时，日格里的属性值要翻名字） */
  refLabel: (targetId: string) => string
}

interface DayItem {
  record: ViewRecord
  span: TimeSpan
}

export interface CalendarDayRange {
  from: string
  to: string
}

/** Visible calendar window intersected with an inclusive date range. */
function dayRangeIndices(days: readonly string[], from: string, to: string): [number, number] {
  let lo = 0
  let hi = days.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (days[mid]! < from) lo = mid + 1
    else hi = mid
  }
  const first = lo
  hi = days.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (days[mid]! <= to) lo = mid + 1
    else hi = mid
  }
  return [first, lo]
}

/** Year heatmap counts use interval deltas so each range is O(log days), not one visit per covered day. */
export function calendarDayCounts(days: readonly string[], ranges: readonly CalendarDayRange[]): ReadonlyMap<string, number> {
  const delta = new Int32Array(days.length + 1)
  for (const { from, to } of ranges) {
    const [first, after] = dayRangeIndices(days, from, to)
    if (first < after) {
      delta[first]++
      delta[after]--
    }
  }
  const counts = new Map<string, number>()
  let count = 0
  for (let i = 0; i < days.length; i++) {
    count += delta[i]!
    if (count > 0) counts.set(days[i]!, count)
  }
  return counts
}

/** Only blocks with a visible chip need their below-fields projection. */
export function calendarChipRecords<T extends { record: ViewRecord }>(
  mode: CalendarMode,
  byDay: ReadonlyMap<string, readonly T[]>,
  undated: readonly ViewRecord[],
  showUndated: boolean,
): ViewRecord[] {
  const out: ViewRecord[] = []
  const seen = new Set<string>()
  const add = (record: ViewRecord): void => {
    if (seen.has(record.block.id)) return
    seen.add(record.block.id)
    out.push(record)
  }
  if (mode === 'month') {
    for (const items of byDay.values()) for (const item of items.slice(0, CAP)) add(item.record)
  }
  if (showUndated) for (const record of undated) add(record)
  return out
}

const WEEK = 7
const CAP = 3


export class ViewCalendar {
  readonly root: HTMLElement
  private readonly deps: ViewCalendarDeps
  /** 统一的锚日，四种尺度共用；切尺度不换锚点。给了 anchorRef 时读写都走盒子（跨重建存活） */
  private anchorDate = ''
  private get anchor(): string {
    return this.deps.anchorRef?.date || this.anchorDate
  }
  private set anchor(v: string) {
    this.anchorDate = v
    if (this.deps.anchorRef) this.deps.anchorRef.date = v
  }
  /** 日格属性行共用的行派生（含汇总求值器；失效凭据共用 `deriveStamp` 一份） */
  private deriveCache: { stamp: DeriveStamp; derive: RowDerive } | null = null
  /** 快跳弹窗的点标记源：本视图记录的日期段（每次 render 重算；弹窗按格现判覆盖） */
  private markSpans: { from: string; to: string }[] = []
  /** 月网格自适应裁决（周号/农历/节日按实际格宽高显隐）；非月视图或重画时收掉 */
  private fitter: CalendarFitter | null = null
  /** 一次 render 中跨日重复出现的同一记录只解析一次封面来源。 */
  private coverRefs = new Map<string, string>()
  /** 多条记录共用同一资产时只查一次资产视图。 */
  private coverAssets = new Map<string, ReturnType<typeof assetRefView>>()
  private coverNodes = new Map<string, Set<HTMLElement>>()
  /** null means cover:none; empty string retains the shared automatic source selection. */
  private coverProp: string | null = ''
  private readonly offAsset: () => void

  constructor(deps: ViewCalendarDeps) {
    this.deps = deps
    this.root = document.createElement('section')
    this.root.className = 'vc'
    this.offAsset = onAssetsChange((hashes) => {
      for (const ref of hashes) {
        const nodes = this.coverNodes.get(ref)
        if (!nodes) continue
        this.coverAssets.delete(ref)
        for (const node of nodes) this.paintCover(node, ref)
      }
    })
  }

  dispose(): void {
    this.offAsset()
    this.fitter?.dispose()
    this.fitter = null
  }

  render(): void {
    this.coverRefs.clear()
    this.coverAssets.clear()
    this.coverNodes.clear()
    const view = this.deps.view()
    this.coverProp = view?.cards?.gallery?.cover === 'none' ? null : (view?.cards?.gallery?.coverProp ?? '')
    const cfg = view?.calendar
    this.fitter?.dispose()
    this.fitter = null
    this.root.replaceChildren()
    if (!cfg || cfg.dateBy === '') {
      this.root.appendChild(viewNote(t('ui.calendar.needsDate')))
      return
    }

    const today = this.deps.today()
    if (this.anchor === '') this.anchor = today
    const mode: CalendarMode = cfg.mode ?? 'month'
    const days = daysFor(mode, this.anchor)
    const visibleDays = mode === 'month' ? days.filter(isJournalDate) : days
    const records = sortRecords(this.deps.records(), view?.sort)
    const byDay = new Map<string, DayItem[]>()
    const undated: ViewRecord[] = []
    this.markSpans = []
    for (const r of records) {
      const span = spanOf(r, cfg)
      if (!span) {
        undated.push(r)
        continue
      }
      const { from, to } = spanDayRange(span)
      this.markSpans.push({ from, to })
      if (mode === 'year') continue
      const [first, after] = dayRangeIndices(visibleDays, from, to)
      for (let i = first; i < after; i++) {
        const day = visibleDays[i]!
        const list = byDay.get(day)
        if (list) list.push({ record: r, span })
        else byDay.set(day, [{ record: r, span }])
      }
    }
    const yearCounts = mode === 'year' ? calendarDayCounts(days, this.markSpans) : null

    if (!this.deps.headless) this.root.appendChild(this.head(mode))
    const showUndated = undated.length > 0 && cfg.showUndated !== false
    const dated = yearCounts ?? byDay
    const below = this.propsOf(view, calendarChipRecords(mode, byDay, undated, showUndated))
    // 一段空白网格加上「下面还有很多条」是最难读懂的局面：先把无日期的记录摆到眼前
    if (dated.size === 0 && showUndated) {
      this.root.appendChild(viewNote(t('ui.calendar.noDated')))
      this.root.appendChild(this.undatedBox(undated, below))
    }
    if (mode === 'month') this.renderMonth(days, byDay, below)
    else if (mode === 'year') this.renderYear(days, yearCounts ?? new Map())
    else this.renderLanes(days, mode, byDay)
    if (showUndated && dated.size > 0) this.root.appendChild(this.undatedBox(undated, below))
  }

  private undatedBox(undated: readonly ViewRecord[], below: ReadonlyMap<string, BelowFields>): HTMLElement {
    const box = document.createElement('div')
    box.className = 'vc-undated'
    const label = document.createElement('div')
    label.className = 'vc-undated-title'
    label.textContent = t('ui.calendar.undated')
    box.appendChild(label)
    for (const r of undated) box.appendChild(this.itemChip(r, below))
    return box
  }

  /**
   * 快跳弹窗的点标记（与槽里的日历卡同一套画法）：本视图记录覆盖到的日子在格里压一颗点。
   * 点是导航信号不是数值——跳转时先看见哪几天有内容，再决定点哪天。
   */
  private applyMarks(cells: ReadonlyMap<string, HTMLButtonElement>): void {
    const marked = calendarDayCounts([...cells.keys()].sort(), this.markSpans)
    for (const [date, cell] of cells) {
      if (!marked.has(date)) continue
      const dot = document.createElement('span')
      dot.className = 'cal-dot'
      cell.appendChild(dot)
    }
  }

  private head(mode: CalendarMode): HTMLElement {
    const head = document.createElement('div')
    head.className = 'vc-head'
    const nav = (delta: -1 | 1): HTMLButtonElement => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'vc-nav'
      button.appendChild(createIcon(delta < 0 ? 'chevron-left' : 'chevron-right', 'sm'))
      button.dataset.tip = t(delta < 0 ? 'ui.calendar.prevPeriod' : 'ui.calendar.nextPeriod')
      button.setAttribute('aria-label', button.dataset.tip)
      button.addEventListener('click', () => {
        const focused = button.matches(':focus')
        this.anchor = shiftAnchor(this.anchor, mode, delta)
        this.render()
        if (focused) {
          const selector = delta < 0 ? '.vc-nav:first-child' : '.vc-nav:last-child'
          this.root.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true })
        }
      })
      return button
    }
    // 标题即快跳入口：点它开日期选择弹窗（任意日期 × 任意粒度一次跳）。标题只报「现在看哪段」，
    // 总量不进标题——月合计列已答「哪月多少」，年总计与列相加即可，标题位留给切换本身。
    const title = document.createElement('button')
    title.type = 'button'
    title.className = 'vc-title'
    title.textContent =
      mode === 'year' ? this.anchor.slice(0, 4)
        : mode === 'month' ? this.anchor.slice(0, 7)
          : mode === 'week' ? weekLabel(this.anchor)
            : this.anchor
    title.dataset.tip = t('ui.calendar.jumpTip')
    title.setAttribute('aria-label', `${title.textContent} · ${title.dataset.tip}`)
    title.addEventListener('click', () => {
      this.deps.openDatePicker?.(
        title,
        this.anchor,
        mode,
        (date, pickedMode) => {
          this.anchor = date
          this.deps.setMode(pickedMode)
        },
        (cells) => this.applyMarks(cells),
      )
    })
    head.append(nav(-1), title, nav(1))
    return head
  }

  private renderMonth(days: readonly string[], byDay: ReadonlyMap<string, DayItem[]>, below: ReadonlyMap<string, BelowFields>): void {
    const grid = document.createElement('div')
    grid.className = 'vc-grid'
    const month = this.anchor.slice(0, 7)
    const display = getCalendarDisplayPrefs()
    const showWeekNums = display.weekNumbers !== 'off'
    const weekStart = effectiveWeekStart(display)
    const zh = getLocale() === 'zh'
    if (showWeekNums) {
      const head = document.createElement('span')
      head.className = 'vc-week vc-weeknum-head'
      head.textContent = t('ui.cal.weekNumber')
      grid.appendChild(head)
    }
    const weekdayLabels = t('ui.cal.weekdays').split(',')
    const orderedWeekdays = weekStart === 1 ? weekdayLabels : [weekdayLabels[6] ?? '', ...weekdayLabels.slice(0, 6)]
    for (const day of orderedWeekdays) {
      const head = document.createElement('span')
      head.className = 'vc-week'
      head.textContent = day.slice(0, 2)
      if (day.length > 2) {
        const tail = document.createElement('span')
        tail.className = 'vc-week-tail'
        tail.textContent = day.slice(2)
        head.appendChild(tail)
        head.dataset.tip = day
      }
      grid.appendChild(head)
    }
    for (let i = 0; i < days.length; i += WEEK) {
      const row = days.slice(i, i + WEEK)
      if (showWeekNums) {
        const n = isoWeekNumberForWeek(row)
        const wn = document.createElement('span')
        wn.className = 'vc-weeknum'
        wn.textContent = String(n)
        wn.dataset.tip = t('ui.cal.weekOf', { n: String(n) })
        grid.appendChild(wn)
      }
      for (const day of row) {
        const box = document.createElement('div')
        box.className = 'vc-day'
        if (!isJournalDate(day)) {
          box.setAttribute('aria-hidden', 'true')
          grid.appendChild(box)
          continue
        }
        box.dataset.date = day
        if (!day.startsWith(month)) box.dataset.other = '1'
        if (day === this.deps.today()) box.dataset.today = '1'
        const num = document.createElement('button')
        num.type = 'button'
        num.className = 'vc-day-num'
        num.tabIndex = day === this.anchor ? 0 : -1
        num.setAttribute('aria-label', day)
        if (box.dataset.today) num.setAttribute('aria-current', 'date')
        num.textContent = String(Number(day.slice(8, 10)))
        box.appendChild(num)
        if (zh) {
          const dayLabel = calendarDayLabel(day, 'zh')
          const festText = display.festivals ? festivalShortOf(dayLabel.festival) : ''
          // 第二行同一格只出一位：有节日那天由节日顶掉农历，其余日子照常显示农历
          if (display.lunar && dayLabel.lunar !== '' && festText === '') {
            const lunar = document.createElement('span')
            lunar.className = 'vc-day-lunar ui-ellipsis'
            lunar.textContent = dayLabel.lunar
            box.appendChild(lunar)
          }
          if (festText !== '') {
            const festival = document.createElement('span')
            festival.className = 'vc-day-festival ui-ellipsis'
            festival.textContent = festText
            box.appendChild(festival)
          }
        }
        box.addEventListener('click', (e) => {
          const button = (e.target as HTMLElement).closest('button')
          if (button && button !== num) return
          this.anchor = day
          this.deps.setMode('day')
        })
        const items = byDay.get(day) ?? []
        items.slice(0, CAP).forEach((item) => box.appendChild(this.itemChip(item.record, below, item.span)))
        if (items.length > CAP) {
          const more = document.createElement('button')
          more.type = 'button'
          more.className = 'vc-more ui-ellipsis'
          more.textContent = `+${items.length - CAP}`
          more.dataset.tip = [t('ui.calendar.more', { n: String(items.length - CAP) }), t('ui.calendar.moreTip')].join(' · ')
          more.setAttribute('aria-label', more.dataset.tip)
          more.addEventListener('click', () => {
            this.anchor = day
            this.deps.setMode('day')
          })
          box.appendChild(more)
        }
        grid.appendChild(box)
      }
    }
    this.wireDateKeys(grid, days, 'month')
    this.root.appendChild(grid)
    this.fitter = new CalendarFitter({
      grid,
      host: this.root,
      selectors: {
        cell: '.vc-day',
        weekHead: '.vc-weeknum-head',
        weekNum: '.vc-weeknum',
        day: '.vc-day-num',
        lunar: '.vc-day-lunar',
        festival: '.vc-day-festival',
      },
      prefs: () => {
        const d = getCalendarDisplayPrefs()
        return {
          weekNumbers: d.weekNumbers !== 'off',
          lunar: d.lunar,
          festivals: d.festivals,
          zh: getLocale() === 'zh',
        }
      },
    })
    this.fitter.fit()
  }

  /**
   * 年＝12 行 × 31 列的热力格；点一天落锚并切到日视图。
   *
   * 数量两层同口径（都是格内计数、记录跨天按天重复计，与格子相加自洽，不按块去重）：
   * 有值的格印计数、行末月合计列——「哪月最忙」扫一眼可答（年总量是列之和，不必在抬头重复），
   * 不必逐格悬停。合计在行末成列（表格惯例：身份｜数据｜合计三分区，合计竖着扫）；
   * 单张 grid 下合计列按最宽合计定宽、12 行共享，31 天的行不被单独挤压（格子等分剩余宽）。
   * 格子底色等级不变（固定档位、逐年可比），数字是精确值、底色是粗扫。
   *
   * 整年是**一张** grid（月份行不各建一张）：逐行 grid 时 auto 标签列各行各算宽度，
   * 有合计的行把格子推得更远、相邻行列对不齐。单张 grid 共享列宽，缺到的日子用
   * 填充位占列（不存在的日子不画格，与「真实存在的空日」有边框区分）。
   *
   * 钻取梯子：点格子直达日视图，点月份名落锚该月 1 日切月视图（月份名不进 Tab 队列，
   * 键盘网格只留格子那一个停靠点；月份名是给指针的入口）。
   *
   * 键盘：整格是键盘网格，单停靠点（roving tabindex，锚日格进 Tab 序）＋方向键走格、
   * Home/End 到行首尾。365 个按钮逐个 Tab 是键盘地狱；按钮的 Enter/Space 仍是原有
   * click（落锚切日视图）。（整视图重渲染后焦点丢失是既有行为，不为它另补恢复链。）
   */
  private renderYear(days: readonly string[], counts: ReadonlyMap<string, number>): void {
    const wrap = document.createElement('div')
    wrap.className = 'vc-years'
    const year = this.anchor.slice(0, 4)
    for (let m = 1; m <= 12; m++) {
      // 月份名＝钻取入口：点它落锚到该月1日并切月视图（梯子：年→月→日，格子是年→日的直达）
      const label = document.createElement('button')
      label.type = 'button'
      label.className = 'vc-year-month'
      label.textContent = String(m)
      label.tabIndex = -1
      label.dataset.tip = `${year}-${String(m).padStart(2, '0')}`
      label.setAttribute('aria-label', label.dataset.tip)
      label.addEventListener('click', () => {
        this.anchor = `${year}-${String(m).padStart(2, '0')}-01`
        this.deps.setMode('month')
      })
      wrap.appendChild(label)
      let monthTotal = 0
      const monthDays = days.filter((d) => Number(d.slice(5, 7)) === m)
      for (const day of monthDays) {
        const n = counts.get(day) ?? 0
        monthTotal += n
        const cell = document.createElement('button')
        cell.type = 'button'
        cell.className = 'vc-year-day'
        cell.dataset.date = day
        cell.dataset.level = String(n === 0 ? 0 : n <= 2 ? 1 : n <= 5 ? 2 : n <= 10 ? 3 : 4)
        if (n > 0) cell.textContent = String(n)
        cell.tabIndex = day === this.anchor ? 0 : -1
        if (day === this.deps.today()) cell.dataset.today = '1'
        cell.dataset.tip = `${day} · ${n}`
        cell.setAttribute('aria-label', cell.dataset.tip)
        cell.addEventListener('click', () => {
          this.anchor = day
          this.deps.setMode('day')
        })
        wrap.appendChild(cell)
      }
      // 不存在的日子（2月29–31之类）用填充位占住列：下一行月份名必须落在第一列
      for (let d = monthDays.length; d < 31; d++) {
        const pad = document.createElement('span')
        pad.className = 'vc-year-pad'
        pad.setAttribute('aria-hidden', 'true')
        wrap.appendChild(pad)
      }
      if (monthTotal > 0) {
        const total = document.createElement('span')
        total.className = 'vc-year-total'
        total.textContent = String(monthTotal)
        total.setAttribute('aria-hidden', 'true')
        wrap.appendChild(total)
      } else {
        // 无合计的行也要占住合计列：单 grid 里缺一格整行就错位
        const pad = document.createElement('span')
        pad.className = 'vc-year-total-pad'
        pad.setAttribute('aria-hidden', 'true')
        wrap.appendChild(pad)
      }
    }
    this.wireDateKeys(wrap, days, 'year')
    this.root.appendChild(wrap)
  }

  private wireDateKeys(grid: HTMLElement, days: readonly string[], mode: 'month' | 'year'): void {
    grid.addEventListener('keydown', (e) => {
      const from = e.target
      if (!(from instanceof HTMLButtonElement) || !from.matches('.vc-day-num, .vc-year-day')) return
      const day = from.closest<HTMLElement>('[data-date]')?.dataset.date
      if (!day) return
      let targetDay: string | undefined
      if (e.key === 'Home' || e.key === 'End') {
        const row = mode === 'month' ? weekDays(day) : days.filter((d) => d.slice(0, 7) === day.slice(0, 7))
        targetDay = e.key === 'Home' ? row[0] : row.at(-1)
      } else {
        const delta = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: WEEK, ArrowUp: -WEEK }[e.key]
        if (delta === undefined) return
        targetDay = shiftISO(day, delta)
      }
      if (!targetDay || !days.includes(targetDay)) return
      const cell = grid.querySelector<HTMLButtonElement>(
        `.vc-day[data-date="${targetDay}"] > .vc-day-num, .vc-year-day[data-date="${targetDay}"]`,
      )
      if (!cell) return
      const current = grid.querySelector<HTMLButtonElement>('.vc-day-num[tabindex="0"], .vc-year-day[tabindex="0"]')
      if (current) current.tabIndex = -1
      cell.tabIndex = 0
      cell.focus()
      e.preventDefault()
    })
  }

  /** 周/日＝全天行 ＋ 小时双车道；日粒度值与时刻值不混在同一条轴上 */
  private renderLanes(days: readonly string[], mode: CalendarMode, byDay: ReadonlyMap<string, DayItem[]>): void {
    const wrap = document.createElement('div')
    wrap.className = 'vc-lanes'
    wrap.style.setProperty('--vc-days', String(days.length))
    /**
     * 列头只给周视图：七列各需要「星期＋日期」认列。日视图只有一列，
     * 列头日期与抬头（带 ‹ › 的那个日期）逐字重复——同一句话画两遍，还白占一行高。
     */
    if (mode === 'week') {
      const heads = document.createElement('div')
      heads.className = 'vc-lane-heads'
      const headGutter = document.createElement('div')
      headGutter.className = 'vc-gutter'
      heads.appendChild(headGutter)
      const headDays = document.createElement('div')
      headDays.className = 'vc-head-days'
      headDays.style.setProperty('--vc-days', String(days.length))
      for (const day of days) {
        // 列头即列的身份：点它落锚该列进日视图（与月份名同一副形状；不进 Tab 队列）
        const head = document.createElement('button')
        head.type = 'button'
        head.className = 'vc-lane-day'
        head.textContent = t('ui.calendar.weekDay', { n: String(Number(day.slice(8, 10))) })
        head.dataset.date = day
        head.dataset.tip = day
        head.tabIndex = -1
        if (day === this.deps.today()) head.dataset.today = '1'
        head.addEventListener('click', () => {
          this.anchor = day
          this.deps.setMode('day')
        })
        headDays.appendChild(head)
      }
      heads.appendChild(headDays)
      wrap.appendChild(heads)
    }

    const allDay = this.allDayLane(days, byDay)
    if (allDay) wrap.appendChild(allDay)

    const grid = document.createElement('div')
    grid.className = 'vc-timegrid'
    const hours = document.createElement('div')
    hours.className = 'vc-hours'
    for (let h = 0; h < 24; h++) {
      const label = document.createElement('div')
      label.className = 'vc-hour'
      label.textContent = `${String(h).padStart(2, '0')}:00`
      hours.appendChild(label)
    }
    const cols = document.createElement('div')
    cols.className = 'vc-daycols'
    cols.style.setProperty('--vc-days', String(days.length))
    for (const day of days) {
      const col = document.createElement('div')
      col.className = 'vc-daycol'
      col.dataset.date = day
      const items = (byDay.get(day) ?? []).filter((it) => !isAllDay(it.span))
      const spans = items.filter((it) => it.span.end && it.span.invalidEnd !== true)
      const points = items.filter((it) => !it.span.end || it.span.invalidEnd === true)
      // 点就是点：没有结束列时不折叠。同一分钟的点按层错开，仍逐枚可点
      const groups = new Map<number, DayItem[]>()
      for (const item of points) {
        const minute = Math.round(minuteOfDay(item.span.start.at))
        const group = groups.get(minute)
        if (group) group.push(item)
        else groups.set(minute, [item])
      }
      const lanes = spanLanes(day, spans)
      for (const item of spans) col.appendChild(this.timeMark(day, item, 0, lanes.get(item)))
      for (const group of groups.values()) {
        group.forEach((item, i) => col.appendChild(this.timeMark(day, item, i)))
      }
      cols.appendChild(col)
    }
    grid.append(hours, cols)
    wrap.appendChild(grid)

    this.root.appendChild(wrap)
  }

  private allDayLane(days: readonly string[], byDay: ReadonlyMap<string, DayItem[]>, limit = WEEK * CAP): HTMLElement | null {
    const allDay = document.createElement('div')
    allDay.className = 'vc-allday'
    const allGutter = document.createElement('div')
    allGutter.className = 'vc-gutter'
    allDay.appendChild(allGutter)
    const alldays = document.createElement('div')
    alldays.className = 'vc-alldays'
    alldays.style.setProperty('--vc-days', String(days.length))
    for (const day of days) {
      const col = document.createElement('div')
      col.className = 'vc-allday-col'
      col.dataset.date = day
      alldays.appendChild(col)
    }
    const allItems = [...byDay.values()].flat().filter((it) => isAllDay(it.span))
    const seenAll = new Set<string>()
    const placed: { item: DayItem; first: number; last: number }[] = []
    for (const item of allItems) {
      if (seenAll.has(item.record.block.id)) continue
      seenAll.add(item.record.block.id)
      const { from, to } = spanDayRange(item.span)
      const start = days.findIndex((d) => d >= from)
      if (start < 0) continue
      // 右缘钳到可见窗口的末日：`findIndex(d > to)` 落在窗口外时返回 -1，
      // 不能拿它减一（那会把「到周末的段」压成一天）
      const after = days.findIndex((d) => d > to)
      const last = after < 0 ? days.length - 1 : after - 1
      if (last < start) continue
      placed.push({ item, first: start, last })
    }
    // 从月格进入日视图后必须能看到折叠项，首批沿用整周预算，按需继续分轨。
    const shown = placed.slice(0, limit)
    const lanes = packAllDayLanes(shown)
    alldays.style.setProperty('--vc-all-lanes', String(lanes[0]?.lanes ?? 1))
    shown.forEach(({ item, first, last }, i) => {
      const lane = lanes[i]!
      const bar = document.createElement('button')
      bar.type = 'button'
      bar.className = 'vc-allday-bar'
      bar.style.left = `${(first / days.length) * 100}%`
      bar.style.width = `${((last - first + 1) / days.length) * 100}%`
      bar.style.setProperty('--vc-all-lane', String(lane.lane))
      bar.dataset.tip = this.tipOf(item)
      bar.dataset.refTo = item.record.block.id
      // 多日全天段在行内先报日期段（单日全天段的日期就是列头，不重复）；标题是可缩的那一件
      const range = spanTimeLabel(item.span)
      if (range) bar.dataset.peekContext = range
      if (range) {
        const timeEl = document.createElement('span')
        timeEl.className = 'vc-time-label ui-ellipsis'
        timeEl.textContent = range
        bar.appendChild(timeEl)
      }
      const titleEl = document.createElement('span')
      titleEl.className = 'vc-bar-title ui-ellipsis'
      titleEl.textContent = this.labelOf(item.record)
      bar.appendChild(titleEl)
      bar.addEventListener('click', (e) => this.deps.openBlock(item.record.block.id, openActionOf(e)))
      alldays.appendChild(bar)
    })
    allDay.appendChild(alldays)
    if (shown.length < placed.length) {
      const more = document.createElement('button')
      more.type = 'button'
      more.className = 'vc-more vc-lane-more'
      more.textContent = t('ui.calendar.more', { n: String(placed.length - shown.length) })
      more.addEventListener('click', () => {
        const next = this.allDayLane(days, byDay, limit + WEEK * CAP)
        if (!next) return
        allDay.replaceWith(next)
        next.querySelectorAll<HTMLButtonElement>('.vc-allday-bar')[limit]?.focus()
      })
      allDay.appendChild(more)
    }
    return shown.length > 0 ? allDay : null
  }

  /** 一条时刻记录在某一日车道上的点或条（跨日的段按天裁切） */
  private timeMark(day: string, item: DayItem, stack = 0, lane?: { lane: number; lanes: number }): HTMLElement {
    const { top, height, labelMode } = timeMarkLayout(day, item.span)
    const el = document.createElement('button')
    el.type = 'button'
    el.className = item.span.end ? 'vc-bar' : 'vc-dot'
    if (!item.span.end) el.dataset.stack = String(stack % 8)
    if (item.span.end && lane) {
      el.style.setProperty('--vc-lane', String(lane.lane))
      el.style.setProperty('--vc-lanes', String(lane.lanes))
    }
    el.style.top = `${top}%`
    if (item.span.end) el.style.height = `${height}%`
    el.dataset.tip = this.tipOf(item)
    el.dataset.refTo = item.record.block.id
    const title = this.labelOf(item.record)
    const label = spanTimeLabel(item.span)
    el.setAttribute('aria-label', label ? `${title} ${label}` : title)
    if (label) el.dataset.peekContext = label
    if (item.span.end) {
      // 条面两行：时刻段在上、标题在下。高度不够两行时只留时刻段（标题还在提示里），
      // 再短连时刻段也画不下——不画总比画半行截断的数字好读
      if (labelMode !== 'none') {
        const timeEl = document.createElement('span')
        timeEl.className = 'vc-time-label ui-ellipsis'
        timeEl.textContent = label
        el.appendChild(timeEl)
        if (labelMode === 'full') {
          const titleEl = document.createElement('span')
          titleEl.className = 'vc-bar-title ui-ellipsis'
          titleEl.textContent = title
          el.appendChild(titleEl)
        }
      }
    }
    el.addEventListener('click', (e) => this.deps.openBlock(item.record.block.id, openActionOf(e)))
    return el
  }


  private labelOf(record: ViewRecord): string {
    return this.deps.labelOf?.(record) ?? blockLabel(record.block, (id) => this.deps.store.find(id))
  }

  private tipOf(item: DayItem): string {
    const title = this.labelOf(item.record)
    const label = spanTimeLabel(item.span)
    const head = label ? `${title}\n${label}` : title
    return item.span.invalidEnd === true ? `${head} · ${t('ui.calendar.invalidEnd')}` : head
  }

  /**
   * 日格里的**属性行**：只有显式 `displayProps` 才加——缺省是只标题（日格是紧凑面）。
   */
  private propsOf(view: ViewConfig | null, records: readonly ViewRecord[]): ReadonlyMap<string, BelowFields> {
    const allowed = displayRowPropIds(view?.displayProps)
    if (allowed === undefined || records.length === 0) return new Map()
    const store = this.deps.store
    const index = store.index
    const c = this.deriveCache
    const derive =
      c !== null && store.matchesDeriveStamp(c.stamp)
        ? c.derive
        : (this.deriveCache = {
            stamp: store.deriveStamp(),
            derive: displayDeriveOf(store.blocks, index.blocks, undefined, liveRollupFace(store)),
          }).derive
    const parentOf = (id: string): Block | null => {
      const pid = this.deps.store.index.parentOf.get(id) ?? null
      return pid ? (this.deps.store.find(pid) ?? null) : null
    }
    const below = belowFieldsFor(
      records.map((r) => r.block),
      this.deps.store.blocks,
      parentOf,
      this.deps.store.index.blocks,
      { wanted: allowed, includeGutter: true },
      derive,
    )
    return constrainBelowFields(below, allowed)
  }

  /** 一条记录在日格里的样子：标题 ＋（显式白名单时）一行属性 */
  private itemChip(r: ViewRecord, below: ReadonlyMap<string, BelowFields>, span?: TimeSpan): HTMLButtonElement {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'vc-item'
    chip.dataset.blockId = r.block.id
    const coverRef = this.coverProp === null ? '' : this.coverRef(r.block.id, r.block, this.coverProp)
    if (coverRef !== '') {
      const cover = document.createElement('span')
      cover.className = 'vc-item-cover'
      this.coverNodes.set(coverRef, (this.coverNodes.get(coverRef) ?? new Set()).add(cover))
      this.paintCover(cover, coverRef)
      chip.appendChild(cover)
    }
    const info = document.createElement('span')
    info.className = 'vc-item-info'
    const title = this.labelOf(r)
    // 月格的位置已经答了「哪天」，格标签只报位置答不出的「多久」；起止时刻留给提示层
    const cellLabel = span ? monthCellTimeLabel(span) : ''
    if (cellLabel) {
      const timeEl = document.createElement('span')
      timeEl.className = 'vc-time-label ui-ellipsis'
      timeEl.textContent = cellLabel
      info.appendChild(timeEl)
    }
    const titleEl = document.createElement('span')
    titleEl.className = 'vc-item-title ui-ellipsis'
    titleEl.textContent = title
    info.appendChild(titleEl)
    const rows = below.get(r.block.id)?.rows ?? []
    if (rows.length > 0) {
      const props = document.createElement('span')
      props.className = 'vc-item-props ui-ellipsis'
      props.textContent = rows.map((row) => `${row.label} ${fieldRowText(row, this.deps.refLabel)}`).join(' · ')
      info.appendChild(props)
    }
    chip.appendChild(info)
    chip.dataset.refTo = r.block.id
    chip.dataset.tip = title
    const fullLabel = span ? spanTimeLabel(span) : ''
    if (fullLabel) {
      chip.dataset.tip = `${title}\n${fullLabel}`
      chip.dataset.peekContext = fullLabel
    } else if (span?.end) {
      const { from, to } = spanDayRange(span)
      chip.dataset.tip = from === to ? `${title}\n${from}` : `${title}\n${from} → ${to}`
      chip.dataset.peekContext = from === to ? from : `${from} → ${to}`
    }
    chip.addEventListener('click', (e) => this.deps.openBlock(r.block.id, openActionOf(e)))
    return chip
  }

  private coverRef(id: string, block: Block, pin?: string): string {
    const cached = this.coverRefs.get(id)
    if (cached !== undefined) return cached
    const ref = assetKeyOf(coverAssetOf(block, pin, (propId) => this.deps.store.find(propId) ?? undefined))
    this.coverRefs.set(id, ref)
    return ref
  }

  private paintCover(box: HTMLElement, ref: string): void {
    const asset = this.coverAssets.get(ref) ?? assetRefView(ref)
    this.coverAssets.set(ref, asset)
    box.replaceChildren()
    if (!assetViewUsable(asset)) return
    const image = document.createElement('img')
    image.alt = ''
    image.loading = 'lazy'
    image.decoding = 'async'
    image.src = asset.url
    image.addEventListener('error', () => {
      if (assetRefKindOf(ref) === 'internal') markAssetMissing(ref)
      image.remove()
    }, { once: true })
    box.appendChild(image)
  }
}
interface SpanLane {
  lane: number
  lanes: number
}

/** 同一列的段按重叠簇分轨：相交的并排变窄，不相交的仍占满整列 */
function spanLanes(day: string, spans: readonly DayItem[]): Map<DayItem, SpanLane> {
  const from = dayStartMs(day)
  const to = dayStartMs(shiftISO(day, 1))
  const entries = spans
    .map((item) => ({ item, from: Math.max(item.span.start.at, from), to: Math.min(item.span.end!.at, to) }))
    .filter((x) => x.from < x.to)
    .sort((a, b) => a.from - b.from || a.to - b.to)
  const out = new Map<DayItem, SpanLane>()
  let cluster: typeof entries = []
  let clusterEnd = -Infinity
  const flush = (): void => {
    if (cluster.length === 0) return
    const ends: number[] = []
    const assigned: { item: DayItem; lane: number }[] = []
    for (const entry of cluster) {
      let lane = ends.findIndex((end) => end <= entry.from)
      if (lane < 0) {
        lane = ends.length
        ends.push(entry.to)
      } else ends[lane] = entry.to
      assigned.push({ item: entry.item, lane })
    }
    for (const a of assigned) out.set(a.item, { lane: a.lane, lanes: ends.length })
    cluster = []
    clusterEnd = -Infinity
  }
  for (const entry of entries) {
    if (cluster.length > 0 && entry.from >= clusterEnd) flush()
    cluster.push(entry)
    clusterEnd = Math.max(clusterEnd, entry.to)
  }
  flush()
  return out
}

/**
 * 全天行的**全局分轨**：按日区间贪心上色，相交的进下一行、首尾相接的共用一行。
 *
 * 与时刻格的 `spanLanes` 不是同一件事：那里每簇各自决定轨数（并排变窄），
 * 全天行是一条横带，所有条共用同一组行高——否则不同簇的条会互相盖住，
 * 而「两条不同块的全天段」正是最常见的情形。
 */
export function packAllDayLanes(
  ranges: readonly { first: number; last: number }[],
): { lane: number; lanes: number }[] {
  const order = ranges.map((r, i) => ({ ...r, i })).sort((a, b) => a.first - b.first || a.last - b.last)
  const laneEnd: number[] = []
  const laneOf = Array.from({ length: ranges.length }, () => 0)
  for (const r of order) {
    // 日下标是闭区间：上一段到第 3 天、下一段从第 4 天起 ⇒ 不重叠，同一行
    let lane = laneEnd.findIndex((end) => end < r.first)
    if (lane < 0) {
      lane = laneEnd.length
      laneEnd.push(r.last)
    } else laneEnd[lane] = r.last
    laneOf[r.i] = lane
  }
  const lanes = Math.max(1, laneEnd.length)
  return ranges.map((_, i) => ({ lane: laneOf[i]!, lanes }))
}

/** 这一条落在哪一天（`YYYY-MM-DD`）；没有／不是日期形状 ⇒ 空串 */
export function dateOf(r: ViewRecord, key: string): string {
  const v = timeOfKey(r, key)
  return v ? dayKeyOf(v.at) : ''
}

/** 一个月的格子（含前后补白，六行封顶）：`YYYY-MM` → 周 × 7 个 `YYYY-MM-DD` */
export function monthCells(month: string, weekStart: 0 | 1 = effectiveWeekStart()): string[][] {
  if (!isJournalDate(`${month}-01`)) return []
  const [y, m] = month.split('-').map(Number)
  const first = localDateAt(y, m, 1)
  const lead = (first.getDay() - weekStart + WEEK) % WEEK
  const start = localDateAt(y, m, 1 - lead)
  const out: string[][] = []
  for (let w = 0; w < 6; w++) {
    const row: string[] = []
    for (let d = 0; d < WEEK; d++) {
      const cur = localDateAt(start.getFullYear(), start.getMonth() + 1, start.getDate() + w * WEEK + d)
      row.push(todayISO(cur))
    }
    out.push(row)
  }
  return out
}

/** `YYYY-MM` ± delta 个月（月网格的游标移动只有这一份） */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  return todayISO(localDateAt(y, (m ?? 1) + delta, 1)).slice(0, 7)
}

/** 某天所在的季度（1..4） */
export function quarterOf(day: string): number {
  const m = Number(day.slice(5, 7))
  return Number.isFinite(m) && m >= 1 && m <= 12 ? Math.floor((m - 1) / 3) + 1 : 0
}

/** 保留日号落进目标月（翻月时选中日跟着走；31 号到小月夹到月末） */
export function dayInMonth(month: string, day: string): string {
  if (!isJournalDate(`${month}-01`)) return day
  const [y, m] = month.split('-').map(Number)
  const last = localDateAt(y, m + 1, 0).getDate()
  const d = Math.min(Math.max(Number(day.slice(8, 10)) || 1, 1), last)
  return `${month}-${String(d).padStart(2, '0')}`
}

/** 段覆盖的本地日范围（含端点）；结束是半开区间，所以减 1ms 拿最后一天 */
export function spanDayRange(span: TimeSpan): { from: string; to: string } {
  const from = dayKeyOf(span.start.at)
  const to = span.end ? dayKeyOf(span.end.at - 1) : from
  return { from, to: to < from ? from : to }
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 本地时钟 `HH:MM`（秒不进条面：小时轴的刻度就是分钟，秒在提示里也没有位置） */
function clockOf(at: number): string {
  const d = new Date(at)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/**
 * 时长（毫秒）→ `45m` / `4h 00m` / `1d 2h`：最多两个单位，钟头档把分钟补齐两位
 * （对齐参考的 `4h 00m` 读法）；天档丢分钟——都报全会把条面撑成一行算式。
 */
export function durationLabel(ms: number): string {
  const total = Math.max(0, Math.round(ms / 60_000))
  const d = Math.floor(total / 1440)
  const h = Math.floor((total % 1440) / 60)
  const m = total % 60
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`
  if (h > 0) return `${h}h ${pad2(m)}m`
  return `${m}m`
}

/**
 * 一段给人读的时刻标签，条面／月格／悬停提示共用同一份：
 *   · 同日带时钟的段 `04:49–08:49 (4h 00m)`；跨日把日期带上（月-日，跨年带年份）
 *   · 只有日期的段 `10-05–10-07 (3d)`（含端点的天数，与分桶同一口径）
 *   · 点只有一个时刻 `04:49`；只有日期的点没有可报的（日期就是格子／列头）⇒ 空串
 *   · 结束恰在午夜（半开区间的贴边写法）折回同一天报 `23:00–00:00`，不假装跨日
 * 一侧只有日期、一侧有时钟的混合形状按日期段报：时钟那半边是午夜整点，
 * 报成时刻会把「只有一天」读成「零点发生」。
 */
export function spanTimeLabel(span: TimeSpan): string {
  if (!span.end) return span.start.dayOnly ? '' : clockOf(span.start.at)
  const { from, to } = spanDayRange(span)
  if (span.start.dayOnly || span.end.dayOnly) {
    if (from === to) return ''
    const days = Math.round((dayStartMs(to) - dayStartMs(from)) / 86_400_000) + 1
    const md = (day: string): string => (day.slice(0, 4) === from.slice(0, 4) ? day.slice(5) : day)
    return `${md(from)}–${md(to)} (${days}d)`
  }
  const dur = durationLabel(span.end.at - span.start.at)
  if (from === to) return `${clockOf(span.start.at)}–${clockOf(span.end.at)} (${dur})`
  const md = (day: string): string => (day.slice(0, 4) === from.slice(0, 4) ? day.slice(5) : day)
  return `${md(from)} ${clockOf(span.start.at)} – ${md(to)} ${clockOf(span.end.at)} (${dur})`
}

/**
 * 月格条面上的时刻标签：格子的位置已经报了「哪天」，这里只报位置答不出的「多久」——
 * 同日段报时长、跨日段报天数，点才报时刻（点没有时长可报）。起止时刻归提示层，
 * 窄格子里报一截起止会让两头都读不全（起点见得到、终点和时长都被截掉）。
 */
export function monthCellTimeLabel(span: TimeSpan): string {
  if (!span.end) return span.start.dayOnly ? '' : clockOf(span.start.at)
  if (span.start.dayOnly || span.end.dayOnly) {
    const { from, to } = spanDayRange(span)
    if (from === to) return ''
    const days = Math.round((dayStartMs(to) - dayStartMs(from)) / 86_400_000) + 1
    return `${days}d`
  }
  return durationLabel(span.end.at - span.start.at)
}

export type BarLabelMode = 'full' | 'time' | 'none'

/**
 * 一条时间轴条面能画几行，按它在当前这一天里的可见时长分档：两行（时刻＋标题）要约两小时，
 * 一行（只有时刻）要约一小时。用分钟不用量DOM——小时轴高度由 24 行标签给出（约 16px/时），
 * 渲染时条高未定，量到的会是中间态。
 */
export function barLabelMode(segmentMinutes: number): BarLabelMode {
  if (segmentMinutes >= 120) return 'full'
  if (segmentMinutes >= 60) return 'time'
  return 'none'
}

export function timeMarkLayout(day: string, span: TimeSpan): { top: number; height: number; labelMode: BarLabelMode } {
  // 轴固定为 24 个本地钟点；夏令时切换日的实际经过时间只用于时长文案。
  const from = minuteOfDay(Math.max(span.start.at, dayStartMs(day)))
  const to = !span.end ? from : span.end.at >= dayStartMs(shiftISO(day, 1)) ? 1440 : minuteOfDay(span.end.at)
  const minutes = Math.max(0, to - from)
  return { top: (from / 1440) * 100, height: Math.max((minutes / 1440) * 100, 0.5), labelMode: barLabelMode(minutes) }
}

function isAllDay(span: TimeSpan): boolean {
  return span.start.dayOnly || span.end?.dayOnly === true
}

export function weekDays(anchor: string, weekStart: 0 | 1 = effectiveWeekStart()): string[] {
  const [y, m, d] = anchor.split('-').map(Number)
  const offset = (localDateAt(y!, m!, d!).getDay() - weekStart + WEEK) % WEEK
  // 首周可能从负年份开始，不能把域外周首再当作 YYYY-MM-DD 解析。
  return Array.from({ length: WEEK }, (_, i) => shiftISO(anchor, i - offset)).filter(isJournalDate)
}

export function weekLabel(anchor: string): string {
  const days = weekDays(anchor)
  return `${days[0]} ~ ${days.at(-1)}`
}

export function yearDays(year: string): string[] {
  const out: string[] = []
  for (let m = 1; m <= 12; m++) {
    for (let d = 1; d <= 31; d++) {
      const date = localDateAt(Number(year), m, d)
      if (date.getMonth() !== m - 1) break
      out.push(todayISO(date))
    }
  }
  return out
}

export function shiftAnchor(day: string, mode: CalendarMode, delta: number): string {
  if (mode === 'day') return shiftJournalDate(day, delta) ?? day
  if (mode === 'week') {
    const next = shiftJournalDate(day, delta * WEEK)
    if (next) return next
    const edge = delta < 0 ? '0000-01-01' : '9999-12-31'
    return weekDays(day).includes(edge) ? day : edge
  }
  const month = mode === 'year' ? `${day.slice(0, 4)}-01` : day.slice(0, 7)
  const next = `${shiftMonth(month, mode === 'year' ? 12 * delta : delta)}-01`
  return isJournalDate(next) ? next : day
}

function daysFor(mode: CalendarMode, anchor: string): string[] {
  if (mode === 'day') return [anchor]
  if (mode === 'week') return weekDays(anchor)
  if (mode === 'year') return yearDays(anchor.slice(0, 4))
  return monthCells(anchor.slice(0, 7)).flat()
}
