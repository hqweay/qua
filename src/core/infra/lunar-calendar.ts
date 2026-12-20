/**
 * **农历与节日**：把公历日 `YYYY-MM-DD` 换成农历与中文节日（只服务中文界面的日历日格）。
 *
 * 换算委托给运行时的 `Intl` 中国历（`en-US-u-ca-chinese` 给**数字**月/日，闰月是 `Nbis`）：
 * 固定看 `Asia/Shanghai` 的正午，避免本机时区把北京的子夜前后算到相邻一天。
 * 月名／日名／节日文案住在 `msg.ts`（界面文案不在逻辑层写裸中文）。
 * 节日按「传统农历节 → 清明 → 公历固定日」取一个：闰月不过传统节（闰五月初五不是端午）。
 */
import { MSG } from './msg.ts'

export interface LunarDate {
  /** 农历年（春节前仍属上一年） */
  year: number
  /** 1..12 */
  month: number
  /** 1..30 */
  day: number
  leap: boolean
  monthName: string
  dayName: string
  festival: string
}

export interface CalendarDayLabel {
  /** 日格里的农历字：初一显示月名（含闰月前缀），其余显示日名；英文为空 */
  lunar: string
  /** 节日名；没有节日或英文为空 */
  festival: string
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const MONTH_NAMES = MSG['ui.cal.lunar.months'].split(',')
const DAY_NAMES = MSG['ui.cal.lunar.days'].split(',')
const LEAP_PREFIX = MSG['ui.cal.lunar.leap']

let formatter: Intl.DateTimeFormat | null = null
const lunarCache = new Map<string, LunarDate | null>()

interface RawLunar {
  year: number
  month: number
  day: number
  leap: boolean
}

function parseIso(date: string): { y: number; m: number; d: number } | null {
  const m = ISO_DATE.exec(date)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const check = new Date(Date.UTC(y, mo - 1, d))
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null
  return { y, m: mo, d }
}

function beijingNoon(y: number, m: number, d: number): Date {
  // 12:00 Asia/Shanghai = 04:00 UTC
  return new Date(Date.UTC(y, m - 1, d, 4))
}

function rawLunarOf(date: string): RawLunar | null {
  const p = parseIso(date)
  if (!p) return null
  try {
    formatter ??= new Intl.DateTimeFormat('en-US-u-ca-chinese', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    })
    const parts = formatter.formatToParts(beijingNoon(p.y, p.m, p.d))
    const part = (type: string): string => parts.find((x) => x.type === type)?.value ?? ''
    const monthRaw = part('month')
    const monthDigits = /^(\d+)/.exec(monthRaw)
    const yearRaw = part('relatedYear') || part('year')
    const month = monthDigits ? Number(monthDigits[1]) : NaN
    const day = Number(part('day'))
    const year = Number(yearRaw)
    if (!Number.isInteger(month) || month < 1 || month > 12) return null
    if (!Number.isInteger(day) || day < 1 || day > 30) return null
    if (!Number.isInteger(year)) return null
    return { year, month, day, leap: /bis/i.test(monthRaw) }
  } catch {
    return null
  }
}

function nextIso(date: string): string | null {
  const p = parseIso(date)
  if (!p) return null
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + 1))
  const y = dt.getUTCFullYear()
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function qingmingDay(year: number): number {
  let c: number
  if (year >= 2000 && year <= 2099) c = 4.81
  else if (year >= 1900 && year <= 1999) c = 5.59
  else return 0
  const y = year % 100
  return Math.floor(y * 0.2422 + c) - Math.floor(y / 4)
}

function monthNameOf(month: number, leap: boolean): string {
  const base = MONTH_NAMES[month - 1] ?? String(month)
  return leap ? `${LEAP_PREFIX}${base}` : base
}

function dayNameOf(day: number): string {
  return DAY_NAMES[day - 1] ?? String(day)
}

function lunarFestivalOf(date: string, raw: RawLunar): string {
  // 闰月是不同的月份，不继承同名月的节日
  if (raw.leap) return ''
  if (raw.month === 1 && raw.day === 1) return MSG['ui.cal.festival.spring']
  if (raw.month === 1 && raw.day === 15) return MSG['ui.cal.festival.lantern']
  if (raw.month === 5 && raw.day === 5) return MSG['ui.cal.festival.dragonBoat']
  if (raw.month === 7 && raw.day === 7) return MSG['ui.cal.festival.qixi']
  if (raw.month === 8 && raw.day === 15) return MSG['ui.cal.festival.midAutumn']
  if (raw.month === 9 && raw.day === 9) return MSG['ui.cal.festival.doubleNinth']
  if (raw.month === 12 && raw.day === 8) return MSG['ui.cal.festival.laba']
  if (raw.month === 12) {
    const next = nextIso(date)
    const tomorrow = next ? rawLunarOf(next) : null
    if (tomorrow && !tomorrow.leap && tomorrow.month === 1 && tomorrow.day === 1) {
      return MSG['ui.cal.festival.eve']
    }
  }
  return ''
}

function festivalOf(date: string, raw: RawLunar): string {
  const lunar = lunarFestivalOf(date, raw)
  if (lunar) return lunar
  const p = parseIso(date)
  if (!p) return ''
  if (p.m === 4 && p.d === qingmingDay(p.y)) return MSG['ui.cal.festival.qingming']
  if (p.m === 1 && p.d === 1) return MSG['ui.cal.festival.newYearDay']
  if (p.m === 5 && p.d === 1) return MSG['ui.cal.festival.laborDay']
  if (p.m === 10 && p.d === 1) return MSG['ui.cal.festival.nationalDay']
  return ''
}

/** 公历日 → 农历信息＋节日；非日期形状或本机没有中国历数据时为 null */
export function lunarDateOf(date: string): LunarDate | null {
  if (lunarCache.has(date)) return lunarCache.get(date) ?? null
  const raw = rawLunarOf(date)
  if (!raw) {
    lunarCache.set(date, null)
    return null
  }
  const info: LunarDate = {
    year: raw.year,
    month: raw.month,
    day: raw.day,
    leap: raw.leap,
    monthName: monthNameOf(raw.month, raw.leap),
    dayName: dayNameOf(raw.day),
    festival: festivalOf(date, raw),
  }
  lunarCache.set(date, info)
  return info
}

/**
 * 日格该写什么：中文给「农历字＋节日」，英文两者都空（英文日历只看公历）。
 * 农历字在初一时换成月名：月名回答「这个月叫什么」，其余日子回答「今天是初几」。
 */
export function calendarDayLabel(date: string, locale: 'zh' | 'en'): CalendarDayLabel {
  if (locale !== 'zh') return { lunar: '', festival: '' }
  const info = lunarDateOf(date)
  if (!info) return { lunar: '', festival: '' }
  return {
    lunar: info.day === 1 ? info.monthName : info.dayName,
    festival: info.festival,
  }
}

/**
 * 日格里的短节日名：三字节缩成两字，窄格也能整串显示；全名仍留给读屏名。
 * 映射只按节日全名查表，不改 `calendarDayLabel` 的返回形状（其它消费者拿到的仍是全名）。
 */
const SHORT_FESTIVAL_BY_FULL: Record<string, string> = {
  [MSG['ui.cal.festival.lantern']]: MSG['ui.cal.festival.short.lantern'],
  [MSG['ui.cal.festival.qingming']]: MSG['ui.cal.festival.short.qingming'],
  [MSG['ui.cal.festival.dragonBoat']]: MSG['ui.cal.festival.short.dragonBoat'],
  [MSG['ui.cal.festival.midAutumn']]: MSG['ui.cal.festival.short.midAutumn'],
  [MSG['ui.cal.festival.doubleNinth']]: MSG['ui.cal.festival.short.doubleNinth'],
  [MSG['ui.cal.festival.laba']]: MSG['ui.cal.festival.short.laba'],
  [MSG['ui.cal.festival.laborDay']]: MSG['ui.cal.festival.short.laborDay'],
  [MSG['ui.cal.festival.nationalDay']]: MSG['ui.cal.festival.short.nationalDay'],
}

export function festivalShortOf(festival: string): string {
  return SHORT_FESTIVAL_BY_FULL[festival] ?? festival
}
