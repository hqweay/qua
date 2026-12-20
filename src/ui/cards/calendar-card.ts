/**
 * **日历卡**：一个月一屏，点一格就去那天写日记。
 *
 * 为什么它是一张卡而不是一个「日历页」：日历是**导航**，不是内容——
 * 它回答「哪天写过、怎么去那天」，而不承载任何一块数据。
 * 造一个「日历页」等于造第二种实体，而「一切皆块」里没有它的位置。
 *
 * 三条判据（都来自它要回答的问题）：
 *   ① **一屏一个月**，不滚动翻月：翻月是显式动作（今天／← →／年月快跳），不是滚出来的。
 *      滚动翻月会让「现在看的是哪个月」取决于滚到哪，而那是**不可读**的状态。
 *   ② **有内容的日期要看得见**：日历的用处一半是「这天写过」，只画数字等于没用。
 *      判据是 `journalWrittenDates`（存在且有内容）：只存在但空的天（今天/旧空天）不画点。
 *   ③ **点一格 ＝ 去那天**（`core.journal/today` 带 `date`）。走命令面而不是
 *      在这里直接物化：物化要进事务、要产 op、要让索引跟上——三条只有一处入口。
 *   ④ **远月要能两步到**：月份标签开年月快跳（年份开关切十年格），顶部一键回今天；
 *      卡只报「当前看的是哪个月」并接回落，浮层与选择器归装配层。
 *
 * 选中日与游标月是两件事：游标决定「这一屏是哪个月」，选中日决定标题写哪天、
 * 哪一格有选中底。翻月保留日号（31 号到小月夹到月末），不把选中日丢在上一月；
 * 点邻月弱化格＝去那天并把屏幕翻到它所在的月。标题里的大字是选中日，顶部
 * 「今天」回真正的今天；弱化格仍可点，只是退一档颜色，不靠位置猜几号。
 *
 * ⚠️ 这一层不认 `registry`／`ws`：能力由 `CalendarDeps` 收进来（与 `dock-content` 同一口径）。
 */
import { openActionOf, todayISO, type OpenAction } from '../../core/index.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { t } from '../../core/infra/msg.ts'
import { monthGrid, type MonthGrid } from '../chrome/month-grid.ts'
import { dayInMonth, isoWeekNumber, quarterOf } from '../views/view-calendar.ts'
import { renderIcon } from '../../view/icons.ts'
import type { DockCard } from '../dock/dock.ts'

export interface CalendarDeps {
  /** 读门面：只用来问「库里存在哪几天」 */
  kb: KbClient
  /**
   * 去某一天（`YYYY-MM-DD`）。`place` 由修饰键算：中心／右槽／新 tab。
   *
   * ⚠️ 空白天在库里还没有块；物化（含从回收站复活）由 `core.journal/open` 那一处做，
   *    日历不自己拼 `journalId` —— 否则会出现第二份「哪天是哪个块」的答案。
   */
  openDate: (date: string, place?: OpenAction) => void
  /** 开年月快跳浮层：`anchor` 是整条卡头、`trigger` 是月信息格（再点收起）；只接回落 */
  openMonthPicker: (opts: {
    anchor: HTMLElement
    trigger: HTMLElement
    current: string
    onPick: (month: string) => void
  }) => void
}

/**
 * **持久的日历卡**：网格建一次，宿主每次整槽重画只调 `sync()`（刷新标记）。
 *
 * 为什么不每次 `calendarCard()` 现造一张：重画现造会把整月格子换一遍节点，
 * 指针下那格（刚点完的日期格）的悬停底色与说明层立刻各闪一次；而且游标
 * 住在网格闭包里，现造即重置回今天——用户翻到别的月、切一次槽就被弹回今天。
 * 同型于库卡：每个槽一份实例，摘卡不销毁（无订阅要收，DOM 跟着壳走）。
 *
 * 卡头（大字日期＋今天/刷新/翻月＋年季月周信息格）由卡自己持有：
 * 日期标题与信息格跟着选中日走，`monthGrid` 只管月网格与游标，那里只留
 * 共享的默认月标签抬头给日期选择器用。
 */
export class CalendarCard {
  private readonly grid: MonthGrid
  private cursor = ''
  private selected = ''
  private readonly titleEl: HTMLElement
  private readonly chipYearEl: HTMLElement
  private readonly chipQuarterEl: HTMLElement
  private readonly chipMonthEl: HTMLButtonElement
  private readonly chipWeekEl: HTMLElement

  constructor(deps: CalendarDeps) {
    const today = todayISO()
    this.cursor = today.slice(0, 7)
    this.selected = today

    const head = document.createElement('div')
    head.className = 'cal-card-head'
    const row = document.createElement('div')
    row.className = 'cal-head cal-head-card'
    this.titleEl = document.createElement('div')
    this.titleEl.className = 'cal-title ui-ellipsis'
    row.appendChild(this.titleEl)

    const actions = document.createElement('div')
    actions.className = 'cal-actions'
    const todayBtn = document.createElement('button')
    todayBtn.type = 'button'
    todayBtn.className = 'cal-today'
    todayBtn.textContent = t('ui.cal.today')
    todayBtn.dataset.tip = t('ui.cal.todayTip')
    todayBtn.setAttribute('aria-label', t('ui.cal.todayTip'))
    todayBtn.addEventListener('click', () => this.goToday())
    const refreshBtn = document.createElement('button')
    refreshBtn.type = 'button'
    refreshBtn.className = 'dock-btn cal-refresh'
    refreshBtn.dataset.tip = t('ui.cal.refresh')
    refreshBtn.setAttribute('aria-label', t('ui.cal.refresh'))
    renderIcon(refreshBtn, 'lucide:refresh-cw', 'refresh-cw', 'sm')
    refreshBtn.addEventListener('click', () => this.grid.refresh())
    const prevBtn = document.createElement('button')
    prevBtn.type = 'button'
    prevBtn.className = 'dock-btn cal-nav cal-prev'
    prevBtn.dataset.tip = t('ui.cal.prevMonth')
    prevBtn.setAttribute('aria-label', t('ui.cal.prevMonth'))
    renderIcon(prevBtn, 'lucide:chevron-left', 'chevron-left')
    prevBtn.addEventListener('click', () => this.grid.step(-1))
    const nextBtn = document.createElement('button')
    nextBtn.type = 'button'
    nextBtn.className = 'dock-btn cal-nav cal-next'
    nextBtn.dataset.tip = t('ui.cal.nextMonth')
    nextBtn.setAttribute('aria-label', t('ui.cal.nextMonth'))
    renderIcon(nextBtn, 'lucide:chevron-right', 'chevron-right')
    nextBtn.addEventListener('click', () => this.grid.step(1))
    actions.append(todayBtn, refreshBtn, prevBtn, nextBtn)
    row.appendChild(actions)

    const chips = document.createElement('div')
    chips.className = 'cal-chips'
    this.chipYearEl = document.createElement('span')
    this.chipYearEl.className = 'cal-chip cal-chip-year'
    this.chipQuarterEl = document.createElement('span')
    this.chipQuarterEl.className = 'cal-chip cal-chip-quarter'
    this.chipMonthEl = document.createElement('button')
    this.chipMonthEl.type = 'button'
    this.chipMonthEl.className = 'cal-chip cal-chip-month cal-label'
    this.chipMonthEl.dataset.tip = t('ui.cal.pickMonth')
    this.chipMonthEl.setAttribute('aria-label', t('ui.cal.pickMonth'))
    this.chipMonthEl.setAttribute('aria-haspopup', 'dialog')
    this.chipMonthEl.addEventListener('click', () => {
      deps.openMonthPicker({
        anchor: head,
        trigger: this.chipMonthEl,
        current: this.cursor,
        onPick: (month) => this.grid.goTo(month),
      })
    })
    this.chipWeekEl = document.createElement('span')
    this.chipWeekEl.className = 'cal-chip cal-chip-week'
    chips.append(this.chipYearEl, this.chipQuarterEl, this.chipMonthEl, this.chipWeekEl)
    head.append(row, chips)

    /**
     * 一个月的身体是共享的月网格原语（`month-grid`）：游标／翻月／回本月／表头／
     * 今天标记都在那里。卡在这里只给自己的事：
     *   · 邻月格子**弱化但可点**（点邻月那天＝去那天并翻过去；标题与选中态跟着走）；
     *   · 每次重画读一次「哪几天写过」并标记（写完一天要能立刻看见，卡没有 change 订阅）；
     *   · 点格 ＝ 去那天（`core.journal/open` 带日期；物化只由那一条命令做，卡不自己拼 `journalId`）。
     *
     * 标记**就地更新**（格子按日期复用，见 `month-grid`）：写过 → 补点；
     * 没写过 → 摘点。重复 `sync()` 不叠点、不动节点身份。
     */
    this.grid = monthGrid({
      head,
      outOfMonth: 'dim',
      weekNumbers: true,
      selected: (month) => {
        this.cursor = month
        if (this.selected.slice(0, 7) !== month) this.selected = dayInMonth(month, this.selected)
        return this.selected
      },
      onCursor: (month, selected) => {
        this.cursor = month
        if (selected) this.selected = selected
        this.paintHead(this.selected)
      },
      onPick: (date, e) => {
        this.selected = date
        if (date.slice(0, 7) !== this.cursor) this.grid.goTo(date.slice(0, 7))
        else this.grid.refresh()
        deps.openDate(date, openActionOf(e))
      },
      dayLabel: (date) => t('ui.cal.dayLabel', { date }),
      mark: (cells) => {
        const written = new Set(deps.kb.journalWrittenDates())
        for (const [date, cell] of cells) {
          const dot = cell.querySelector('.cal-dot')
          if (!written.has(date)) {
            cell.dataset.tip = t('ui.cal.openBlank')
            if (cell.dataset.written !== undefined) delete cell.dataset.written
            dot?.remove()
            continue
          }
          cell.dataset.written = '1'
          cell.dataset.tip = t('ui.cal.openWritten')
          // 有内容：一颗小点。只画数字等于「这天写过」看不出来，而那是日历一半的用处
          if (!dot) {
            const fresh = document.createElement('span')
            fresh.className = 'cal-dot'
            cell.appendChild(fresh)
          }
        }
      },
    })
  }

  private goToday(): void {
    const today = todayISO()
    this.selected = today
    const month = today.slice(0, 7)
    if (this.cursor === month) this.grid.refresh()
    else this.grid.goTo(month)
  }

  private paintHead(day: string): void {
    const m = Number(day.slice(5, 7))
    const d = Number(day.slice(8, 10))
    const set = (el: HTMLElement, text: string): void => {
      if (el.textContent !== text) el.textContent = text
    }
    set(this.titleEl, t('ui.cal.dayTitle', { m: String(m), d: String(d) }))
    set(this.chipYearEl, String(Number(day.slice(0, 4))))
    set(this.chipQuarterEl, t('ui.cal.quarterChip', { q: String(quarterOf(day)) }))
    set(this.chipMonthEl, t('ui.cal.monthChip', { m: String(m) }))
    set(this.chipWeekEl, t('ui.cal.weekChip', { w: String(isoWeekNumber(day)) }))
  }

  /** 刷新「哪几天写过」并交出卡规格：身体元素恒为同一棵（格子按日期复用） */
  sync(): DockCard {
    this.grid.refresh()
    return { id: 'calendar', title: t('ui.cal.title'), body: this.grid.el }
  }
}
