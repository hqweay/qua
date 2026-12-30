/**
 * **日历显示偏好**：周起始、周数、农历与节日（设备态）。
 *
 * 只影响显示，不改 `_date`／`_query`／任何块内容；与 `journalDateFormat` 同层：
 * 装配层读完设备偏好后定档，设置面改动时同步模块级投影并重画日历面。
 * 日历卡、日期选择器、查询日历共用这份判据，不在组件里各自读偏好。
 */
import { isJournalDate } from '../identity/journal.ts'
import { getLocale, type Locale } from './msg.ts'

export type CalendarWeekStart = 'auto' | 'mon' | 'sun'
/** 周号列：`auto` 正常宽度显示、窄格自动隐藏；`off` 用户显式关闭（永不出） */
export type CalendarWeekNumbers = 'auto' | 'off'

export interface CalendarDisplayPrefs {
  /** 周起始：`auto` 跟界面语言（中文周一、英文周日） */
  weekStart: CalendarWeekStart
  /** 月网格/月视图是否显示 ISO 周数列（`off` 才藏；正常宽度默认显示，窄格自动整列收起） */
  weekNumbers: CalendarWeekNumbers
  /** 中文日历是否显示农历行 */
  lunar: boolean
  /** 中文日历是否显示节日行 */
  festivals: boolean
}

export const DEFAULT_CALENDAR_DISPLAY: CalendarDisplayPrefs = {
  weekStart: 'auto',
  weekNumbers: 'auto',
  lunar: true,
  festivals: true,
}

export function normalizeCalendarDisplay(raw: unknown): CalendarDisplayPrefs {
  const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<CalendarDisplayPrefs>) : {}
  const weekStart: CalendarWeekStart =
    p.weekStart === 'mon' || p.weekStart === 'sun' || p.weekStart === 'auto' ? p.weekStart : DEFAULT_CALENDAR_DISPLAY.weekStart
  return {
    weekStart,
    weekNumbers: p.weekNumbers === 'auto' || p.weekNumbers === 'off' ? p.weekNumbers : DEFAULT_CALENDAR_DISPLAY.weekNumbers,
    lunar: typeof p.lunar === 'boolean' ? p.lunar : DEFAULT_CALENDAR_DISPLAY.lunar,
    festivals: typeof p.festivals === 'boolean' ? p.festivals : DEFAULT_CALENDAR_DISPLAY.festivals,
  }
}

let currentDisplay: CalendarDisplayPrefs = { ...DEFAULT_CALENDAR_DISPLAY }

/** 装配层在读到设备偏好后、首帧前调用；设置面每次改动也调它 */
export function setCalendarDisplayPrefs(next: CalendarDisplayPrefs): void {
  currentDisplay = normalizeCalendarDisplay(next)
}

export function getCalendarDisplayPrefs(): CalendarDisplayPrefs {
  return currentDisplay
}

/** 0＝周日，1＝周一；`auto` 按当前界面语言取中文周一、英文周日 */
export function effectiveWeekStart(
  prefs: CalendarDisplayPrefs = currentDisplay,
  locale: Locale = getLocale(),
): 0 | 1 {
  if (prefs.weekStart === 'sun') return 0
  if (prefs.weekStart === 'mon') return 1
  return locale === 'zh' ? 1 : 0
}

function parseIsoDate(date: string): { y: number; m: number; d: number } | null {
  if (!isJournalDate(date)) return null
  return { y: Number(date.slice(0, 4)), m: Number(date.slice(5, 7)), d: Number(date.slice(8, 10)) }
}

function utcDateAt(year: number, month: number, day: number): Date {
  // Date.UTC 把 0..99 年映射到 1900..1999，跨 0099/0100 时连整年的周数都会算成负数。
  const at = new Date(0)
  at.setUTCFullYear(year, month - 1, day)
  return at
}

const firstDay = utcDateAt(0, 1, 1).getTime()
const lastDay = utcDateAt(9999, 12, 31).getTime()

function formatUtcIsoDate(ms: number): string {
  return new Date(Math.max(firstDay, Math.min(lastDay, ms))).toISOString().slice(0, 10)
}

function isoWeek1MondayMs(isoYear: number): number {
  const jan4 = utcDateAt(isoYear, 1, 4)
  const dow = jan4.getUTCDay() || 7
  return jan4.getTime() - (dow - 1) * 86_400_000
}

export interface IsoWeekInfo {
  isoYear: number
  week: number
  start: string
  end: string
  weekday: number
}

export interface IsoWeekSpan {
  week: number
  start: string
  end: string
}

/** ISO-8601 周数（周一起始，含该周周四的年份为周所属年） */
export function isoWeekNumber(date: string): number {
  const p = parseIsoDate(date)
  if (!p) return 0
  const dt = utcDateAt(p.y, p.m, p.d)
  const day = dt.getUTCDay() || 7
  dt.setUTCDate(dt.getUTCDate() + 4 - day)
  const yearStart = utcDateAt(dt.getUTCFullYear(), 1, 1)
  return Math.ceil(((dt.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
}

/** 某天所属 ISO 周的完整信息（所属 ISO 年、周号、周一..周日起止、ISO 星期 1..7） */
export function isoWeekInfo(date: string): IsoWeekInfo | null {
  const p = parseIsoDate(date)
  if (!p) return null
  const ms = utcDateAt(p.y, p.m, p.d).getTime()
  const weekday = new Date(ms).getUTCDay() || 7
  const thu = new Date(ms + (4 - weekday) * 86_400_000)
  return {
    isoYear: thu.getUTCFullYear(),
    week: isoWeekNumber(date),
    start: formatUtcIsoDate(ms - (weekday - 1) * 86_400_000),
    end: formatUtcIsoDate(ms + (7 - weekday) * 86_400_000),
    weekday,
  }
}

/** 指定 ISO 年的全部 ISO 周（52 或 53 周）及其周一..周日范围 */
export function isoWeeksInYear(isoYear: number): IsoWeekSpan[] {
  const startMs = isoWeek1MondayMs(isoYear)
  const nextMs = isoWeek1MondayMs(isoYear + 1)
  const count = Math.round((nextMs - startMs) / (7 * 86_400_000))
  const out: IsoWeekSpan[] = []
  for (let w = 1; w <= count; w++) {
    const s = startMs + (w - 1) * 7 * 86_400_000
    if (s > lastDay || s + 6 * 86_400_000 < firstDay) continue
    out.push({
      week: w,
      start: formatUtcIsoDate(s),
      end: formatUtcIsoDate(s + 6 * 86_400_000),
    })
  }
  return out
}

/** 保留日号落进目标年月；小月或平年二月夹到月末（如 2/29 → 2/28，31 → 30） */
export function clampDayToMonth(year: number, month: number, day: number): string {
  const m = Math.min(Math.max(month, 1), 12)
  const last = utcDateAt(year, m + 1, 0).getUTCDate()
  const d = Math.min(Math.max(day, 1), last)
  return `${String(year).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** 换年份：保持月并夹日（含 2/29 → 平年 2/28） */
export function dateWithYear(currentDate: string, targetYear: number): string {
  const p = parseIsoDate(currentDate)
  return clampDayToMonth(targetYear, p?.m ?? 1, p?.d ?? 1)
}

/** 换年月：保持日号并夹到目标月月末 */
export function dateWithMonth(currentDate: string, targetYear: number, targetMonth: number): string {
  const p = parseIsoDate(currentDate)
  return clampDayToMonth(targetYear, targetMonth, p?.d ?? 1)
}

/** 换年与季度：同年同季保持原日；切季度落到目标季首月并夹日 */
export function dateWithQuarter(currentDate: string, targetYear: number, targetQuarter: number): string {
  const q = Math.min(Math.max(targetQuarter, 1), 4)
  const p = parseIsoDate(currentDate)
  if (p && p.y === targetYear && Math.floor((p.m - 1) / 3) + 1 === q) return currentDate
  return clampDayToMonth(targetYear, (q - 1) * 3 + 1, p?.d ?? 1)
}

/** 换 ISO 年与 ISO 周：保留当前星期（周一..周日），第 53 周切到 52 周平年时夹到末周 */
export function dateWithIsoWeek(currentDate: string, targetIsoYear: number, targetWeek: number): string {
  const weeks = isoWeeksInYear(targetIsoYear)
  if (weeks.length === 0) return currentDate
  const info = isoWeekInfo(currentDate)
  const weekday = info?.weekday ?? 1
  const w = Math.min(Math.max(targetWeek, weeks[0]!.week), weeks[weeks.length - 1]!.week)
  return formatUtcIsoDate(isoWeek1MondayMs(targetIsoYear) + ((w - 1) * 7 + weekday - 1) * 86_400_000)
}

/**
 * 一行周（任意周起始）对应的 ISO 周数：取该行里的周四——
 * 周日开头的行横跨两个 ISO 周，按多数日归属（周四所在周）标号。
 */
export function isoWeekNumberForWeek(days: readonly string[]): number {
  for (const date of days) {
    const p = parseIsoDate(date)
    if (!p) continue
    if (utcDateAt(p.y, p.m, p.d).getUTCDay() === 4) return isoWeekNumber(date)
  }
  return isoWeekNumber(days.find(isJournalDate) ?? '')
}
