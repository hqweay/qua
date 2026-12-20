/**
 * **日历显示偏好**：周起始、周数、农历与节日（设备态）。
 *
 * 只影响显示，不改 `_date`／`_query`／任何块内容；与 `journalDateFormat` 同层：
 * 装配层读完设备偏好后定档，设置面改动时同步模块级投影并重画日历面。
 * 日历卡、日期选择器、查询日历共用这份判据，不在组件里各自读偏好。
 */
import { getLocale, type Locale } from './msg.ts'

export type CalendarWeekStart = 'auto' | 'mon' | 'sun'
/** 周号列：`auto` 正常宽度显示、窄格自动隐藏；`off` 用户明确关闭（永不出） */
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
    // 旧数据的布尔 false 来自旧默认（默认就是关），按新默认 auto 迁移；显式关闭用 'off' 持久化
    weekNumbers:
      p.weekNumbers === 'off' || p.weekNumbers === 'auto' || typeof p.weekNumbers === 'boolean'
        ? p.weekNumbers === 'off'
          ? 'off'
          : 'auto'
        : DEFAULT_CALENDAR_DISPLAY.weekNumbers,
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
  const [y, m, d] = date.split('-').map(Number)
  if (!y || !m || !d) return null
  const check = new Date(Date.UTC(y, m - 1, d))
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null
  return { y, m, d }
}

/** ISO-8601 周数（周一起始，含该周周四的年份为周所属年） */
export function isoWeekNumber(date: string): number {
  const p = parseIsoDate(date)
  if (!p) return 0
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d))
  const day = dt.getUTCDay() || 7
  dt.setUTCDate(dt.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1))
  return Math.ceil(((dt.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
}

/**
 * 一行周（任意周起始）对应的 ISO 周数：取该行里的周四——
 * 周日开头的行横跨两个 ISO 周，按多数日归属（周四所在周）标号。
 */
export function isoWeekNumberForWeek(days: readonly string[]): number {
  for (const date of days) {
    const p = parseIsoDate(date)
    if (!p) continue
    if (new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() === 4) return isoWeekNumber(date)
  }
  return isoWeekNumber(days[0] ?? '')
}
