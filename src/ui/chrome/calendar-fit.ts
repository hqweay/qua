/**
 * **月网格自适应裁决**：周号列与农历/节日第二行按实际可用格宽高、字体与缩放显隐。
 *
 * 为什么不是纯 CSS 容器查询：
 *   · 「整版每个实际字串都能完整容纳」取决于当月实际出现的农历/节日字串宽度，
 *     不是固定阈值；字体随密度/主题变、缩放随窗口变，阈值必须用实测像素算。
 *   · 容器查询里显隐会反过来改高度，临界宽度上容易来回抖；这里先量无第二行的
 *     基础高度、再做带滞回的一锤裁决，内容显隐不改被测尺寸。
 *
 * 优先级固定：公历日期（7 列不动）→ 周号列（用户明确关闭则永不出）→ 第二行。
 * 第二行农历与节日共用一行：有节日的格由节日顶掉农历，其余格照常显示农历；
 * 各自按实际字串裁决，都放不下才隐藏，不截断不省略不重叠。
 */
export type CalendarFitState = {
  weekNumbers: boolean
  lunar: boolean
  festival: boolean
}

export interface WeekColumnFitInput {
  width: number
  gap: number
  /** 单个日格至少需要的宽度（公历数字实测 + 格内横向留白） */
  dayMinWidth: number
  /** 周号列内容实测宽度（「周」与周号取最宽） */
  weekWidth: number
  /** 用户偏好允许显示（明确关闭时直接不出） */
  allowed: boolean
  prev: boolean | null
  hysteresis?: number
}

export interface SecondLinesFitInput {
  /** 日格内容区可用宽（已扣格内横向 padding） */
  contentWidth: number
  /** 隐藏第二行后，日格里除第二行外的剩余竖向空间 */
  freeHeight: number
  lunarWidth: number
  festivalWidth: number
  lunarLineHeight: number
  festivalLineHeight: number
  /** 行与行之间的 gap（含第二行与基础内容的间隔） */
  gapY: number
  baseHasChildren: boolean
  lunarAllowed: boolean
  festivalsAllowed: boolean
  hasLunar: boolean
  hasFestival: boolean
  prev: { lunar: boolean; festival: boolean } | null
  hysteresis?: number
}

export const CALENDAR_FIT_HYSTERESIS = 0.5

function fits(have: number, need: number, was: boolean | null, hysteresis: number): boolean {
  if (was === null) return have >= need
  return was ? have >= need - hysteresis : have >= need + hysteresis
}

export function decideWeekColumn(input: WeekColumnFitInput): boolean {
  if (!input.allowed) return false
  if (input.width <= 0) return false
  const need = input.weekWidth + 7 * input.dayMinWidth + 7 * input.gap
  return fits(input.width, need, input.prev, input.hysteresis ?? CALENDAR_FIT_HYSTERESIS)
}

export function decideSecondLines(input: SecondLinesFitInput): { lunar: boolean; festival: boolean } {
  const hysteresis = input.hysteresis ?? CALENDAR_FIT_HYSTERESIS
  const gap = input.baseHasChildren ? input.gapY : 0
  const prevLunar = input.prev?.lunar ?? null
  const prevFestival = input.prev?.festival ?? null
  const lunarFits =
    input.lunarAllowed &&
    input.hasLunar &&
    fits(input.contentWidth, input.lunarWidth, prevLunar, hysteresis) &&
    fits(input.freeHeight, gap + input.lunarLineHeight, prevLunar, hysteresis)
  const festivalFits =
    input.festivalsAllowed &&
    input.hasFestival &&
    fits(input.contentWidth, input.festivalWidth, prevFestival, hysteresis) &&
    fits(input.freeHeight, gap + input.festivalLineHeight, prevFestival, hysteresis)
  // 农历与节日共用**同一行**第二行：有节日的那格显示节日，其余格显示农历。
  // 整版各自裁决宽度/高度即可，不再要求两行同时放得下（那会把窄格里的节日整月藏掉）。
  return { lunar: lunarFits, festival: festivalFits }
}

import { t } from '../../core/infra/msg.ts'

export interface CalendarFitSelectors {
  cell: string
  weekHead: string
  weekNum: string
  day: string
  lunar: string
  festival: string
}

export interface CalendarFitPrefs {
  weekNumbers: boolean
  lunar: boolean
  festivals: boolean
  zh: boolean
}

export interface CalendarFitterOptions {
  grid: HTMLElement
  host: HTMLElement
  selectors: CalendarFitSelectors
  prefs: () => CalendarFitPrefs
}

/** 量过的字宽：每量一个字串就强制排版一次，一版月历上百次。几张月历共用一份 */
const measured = new Map<string, { width: number; height: number }>()
let measuredFace = ''

/**
 * 把一个 grid 的显隐裁决绑到实测 DOM：写 `data-weeknums` / `data-lunar-line` /
 * `data-festival-line` 三个属性，CSS 只按属性显隐（不自己猜阈值）。
 * 观察 grid 与一枚只管字体的探针：拖槽、缩放、字体/密度变化都会重裁。
 */
export class CalendarFitter {
  private readonly grid: HTMLElement
  private readonly host: HTMLElement
  private readonly selectors: CalendarFitSelectors
  private readonly prefs: () => CalendarFitPrefs
  private readonly sentinel: HTMLElement
  private readonly measure: HTMLElement
  private observer: ResizeObserver | null = null
  private raf = 0
  private disposed = false
  private last: CalendarFitState | null = null

  constructor(opts: CalendarFitterOptions) {
    this.grid = opts.grid
    this.host = opts.host
    this.selectors = opts.selectors
    this.prefs = opts.prefs
    this.sentinel = document.createElement('span')
    this.sentinel.className = 'cal-fit-sentinel'
    this.sentinel.setAttribute('aria-hidden', 'true')
    this.sentinel.textContent = t('ui.cal.weekNumber')
    this.measure = document.createElement('span')
    this.measure.className = 'cal-fit-measure'
    this.measure.setAttribute('aria-hidden', 'true')
    this.host.append(this.sentinel, this.measure)
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.schedule())
      this.observer.observe(this.grid)
      this.observer.observe(this.sentinel)
    }
    // 构造时网格往往还没入 DOM（宽 0）：下一拍再裁一次，挂上后无需等第一次 resize
    this.schedule()
  }

  get state(): CalendarFitState | null {
    return this.last
  }

  fit(): void {
    if (this.disposed) return
    // 字体、缩放变了探针的盒子就变，量过的宽度作废
    const box = this.sentinel.getBoundingClientRect()
    const face = `${box.width}x${box.height}`
    if (face !== measuredFace) {
      measuredFace = face
      measured.clear()
    }
    const grid = this.grid
    const width = grid.getBoundingClientRect().width
    if (width <= 0) return
    const prefs = this.prefs()
    // 格子和文字用 DOMRect 量，间距来自未缩放的 computed style；两者必须在同一坐标系里比较。
    const scale = grid.currentCSSZoom || 1
    const lengthOf = (value: string): number => (Number.parseFloat(value) || 0) * scale
    const gridStyle = getComputedStyle(grid)
    const gap = lengthOf(gridStyle.columnGap)

    const cells = [...grid.querySelectorAll<HTMLElement>(this.selectors.cell)]
    const firstCell = cells[0]
    const cellStyle = firstCell ? getComputedStyle(firstCell) : null
    const padX = cellStyle ? lengthOf(cellStyle.paddingLeft) + lengthOf(cellStyle.paddingRight) : 0
    const gapY = cellStyle ? lengthOf(cellStyle.rowGap) : 0

    const dayEls = [...grid.querySelectorAll<HTMLElement>(this.selectors.day)]
    let dayMaxWidth = 0
    for (const el of dayEls) {
      const style = getComputedStyle(el)
      dayMaxWidth = Math.max(dayMaxWidth, this.textSize(el.textContent ?? '', style).width)
    }

    const weekEls = [...grid.querySelectorAll<HTMLElement>(`${this.selectors.weekHead}, ${this.selectors.weekNum}`)]
    let weekWidth = 0
    for (const el of weekEls) {
      const style = getComputedStyle(el)
      const pad = lengthOf(style.paddingLeft) + lengthOf(style.paddingRight)
      weekWidth = Math.max(weekWidth, this.textSize(el.textContent ?? '', style).width + pad)
    }
    const weekAllowed = prefs.weekNumbers && weekEls.length > 0
    const weekNumbers = decideWeekColumn({
      width,
      gap,
      dayMinWidth: dayMaxWidth > 0 ? dayMaxWidth + padX + scale : 0,
      weekWidth,
      allowed: weekAllowed,
      prev: this.last?.weekNumbers ?? null,
    })
    if (weekNumbers) grid.dataset.weeknums = '1'
    else delete grid.dataset.weeknums

    const lineAttrs = ['lunarLine', 'festivalLine'] as const
    for (const key of lineAttrs) delete grid.dataset[key]

    const lunarEls = [...grid.querySelectorAll<HTMLElement>(this.selectors.lunar)]
    const festivalEls = [...grid.querySelectorAll<HTMLElement>(this.selectors.festival)]
    const lunarStyle = lunarEls[0] ? getComputedStyle(lunarEls[0]) : null
    const festivalStyle = festivalEls[0] ? getComputedStyle(festivalEls[0]) : null
    let lunarWidth = 0
    for (const el of lunarEls) {
      const text = (el.textContent ?? '').trim()
      if (text !== '' && lunarStyle) lunarWidth = Math.max(lunarWidth, this.textSize(text, lunarStyle).width)
    }
    let festivalWidth = 0
    for (const el of festivalEls) {
      const text = (el.textContent ?? '').trim()
      if (text !== '' && festivalStyle) {
        festivalWidth = Math.max(festivalWidth, this.textSize(text, festivalStyle).width)
      }
    }
    const hasLunar = prefs.zh && prefs.lunar && lunarWidth > 0
    const hasFestival = prefs.zh && prefs.festivals && festivalWidth > 0

    let contentWidth = Infinity
    let freeHeight = Infinity
    let baseHasChildren = false
    const lineSel = `${this.selectors.lunar}, ${this.selectors.festival}, .cal-dot`
    for (const cell of cells) {
      const rect = cell.getBoundingClientRect()
      const style = getComputedStyle(cell)
      contentWidth = Math.min(
        contentWidth,
        rect.width - lengthOf(style.paddingLeft) - lengthOf(style.paddingRight),
      )
      const children = [...cell.children].filter((el) => !el.matches(lineSel))
      let contentHeight = 0
      if (children.length > 0) baseHasChildren = true
      for (const child of children) contentHeight += child.getBoundingClientRect().height
      if (children.length > 1) contentHeight += lengthOf(style.rowGap) * (children.length - 1)
      freeHeight = Math.min(
        freeHeight,
        rect.height - lengthOf(style.paddingTop) - lengthOf(style.paddingBottom) - contentHeight,
      )
    }
    if (!Number.isFinite(contentWidth)) contentWidth = 0
    if (!Number.isFinite(freeHeight)) freeHeight = 0

    const next = decideSecondLines({
      contentWidth,
      freeHeight,
      lunarWidth,
      festivalWidth,
      lunarLineHeight: lunarStyle ? this.lineHeightOf(lunarStyle) : 0,
      festivalLineHeight: festivalStyle ? this.lineHeightOf(festivalStyle) : 0,
      gapY,
      baseHasChildren,
      lunarAllowed: prefs.zh && prefs.lunar,
      festivalsAllowed: prefs.zh && prefs.festivals,
      hasLunar,
      hasFestival,
      prev: this.last ? { lunar: this.last.lunar, festival: this.last.festival } : null,
    })
    if (next.lunar) grid.dataset.lunarLine = '1'
    if (next.festival) grid.dataset.festivalLine = '1'
    this.last = { weekNumbers, lunar: next.lunar, festival: next.festival }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.raf !== 0) cancelAnimationFrame(this.raf)
    this.raf = 0
    this.observer?.disconnect()
    this.observer = null
    this.sentinel.remove()
    this.measure.remove()
  }

  private schedule(): void {
    if (this.disposed || this.raf !== 0) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      if (this.disposed) return
      this.fit()
    })
  }

  private lineHeightOf(style: CSSStyleDeclaration): number {
    // 用同一枚探针量行盒高度：字体大小/缩放与格子坐标同一套（computed lineHeight 在缩放/流体字号下未必同单位）
    return this.textSize(t('ui.cal.weekNumber'), style).height
  }

  private textSize(text: string, style: CSSStyleDeclaration): { width: number; height: number } {
    const font = [style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle, style.letterSpacing, style.lineHeight, style.fontVariantNumeric]
    const key = `${text}|${font.join('|')}`
    const known = measured.get(key)
    if (known) return known
    const probe = this.measure
    probe.textContent = text
    probe.style.fontFamily = style.fontFamily
    probe.style.fontSize = style.fontSize
    probe.style.fontWeight = style.fontWeight
    probe.style.fontStyle = style.fontStyle
    probe.style.letterSpacing = style.letterSpacing
    probe.style.lineHeight = style.lineHeight
    probe.style.fontVariantNumeric = style.fontVariantNumeric
    const rect = probe.getBoundingClientRect()
    const size = { width: rect.width, height: rect.height }
    // 探针还没挂上时量到的是 0，记住就永远错了
    if (rect.width > 0) measured.set(key, size)
    return size
  }
}
