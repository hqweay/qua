/**
 * 时间读法：把「一条记录落在什么时候」收成唯一一份。
 *
 * 为什么要收成一份：日历、年热力格、周/日车道都要问同一件事；各自解析日期串，
 * 同一条记录就会在不同尺度落到不同的格子。字符串可以带时刻（导出／自建数据常见），
 * 定义上的格式只决定编辑器与显示，不决定读法——按值形状解析才不会把已有时刻截掉。
 *
 * 这里是纯函数，零 DOM；所有结果都是绝对毫秒，日历分桶再投影回本地日。
 */
import {
  dayStartMs,
  dateOfMs,
  isJournalDate,
  journalDateInChain,
  localDateAt,
  shiftISO,
} from '../identity/journal.ts'
import type { ViewRecord } from './records.ts'
import { CREATED_COLUMN, MODIFIED_COLUMN } from './view.ts'

/** `dayOnly` 表示值只有一天，没有时钟；渲染时它必须走全天车道，不能假装发生在零点 */
export interface TimeValue {
  at: number
  dayOnly: boolean
}

/** 点只有一个锚；段有两端。没有显式结束就不补时长 */
export interface TimeSpan {
  start: TimeValue
  end?: TimeValue
  /** 终点存在但不晚于起点：渲染退化成点，但要让用户看得出原因 */
  invalidEnd?: boolean
}

export interface TimeConfig {
  dateBy: string
  endBy?: string
  /**
   * 兜底的**时间点列**：起始列没有值的记录，用这一列的时刻画成点。
   * 只补位、不叠画——起止列是这条记录的主声明，两边都有值时同一块只出现一次，
   * 否则会在轴上读成两条记录。
   */
  pointBy?: string
}

const WITH_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/

interface ParsedTime {
  day: string
  hour: string
  minute: string
  seconds: number
  fraction: number
  zone?: string
}

function parsedTimeOf(raw: string): ParsedTime | null {
  const match = WITH_TIME.exec(raw)
  if (!match) return null
  const day = match[1]!
  const hour = match[2]!
  const minute = match[3]!
  const seconds = Number(match[4] ?? '0')
  if (!isJournalDate(day) || Number(hour) > 23 || Number(minute) > 59 || seconds > 59) return null
  return {
    day,
    hour,
    minute,
    seconds,
    fraction: Number((match[5] ?? '').padEnd(3, '0') || '0'),
    zone: match[6],
  }
}

/**
 * 一个值 → 时刻。形状按值判，不按属性定义的格式判：
 * 旧库里可能有 `_format:date` 但值带 `T12:00`，按声明读就会再截一次。
 * 认不出的形状返回 `null`（调用方落进「无日期」一列，不静默消失）。
 */
/** 引擎毫秒列（created/modified）：不是属性串，单独一个入口 */
export function timeMsOf(ms: number): TimeValue | null {
  return Number.isFinite(ms) ? { at: ms, dayOnly: false } : null
}

export function timeValueOf(value: unknown): TimeValue | null {
  if (typeof value !== 'string') return null
  const s = value.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    if (!isJournalDate(s)) return null
    const at = dayStartMs(s)
    return Number.isFinite(at) ? { at, dayOnly: true } : null
  }
  const parts = parsedTimeOf(s)
  if (!parts) return null
  const { day, hour, minute, seconds, fraction, zone } = parts
  if (zone) {
    const iso = `${day}T${hour}:${minute}:${String(seconds).padStart(2, '0')}.${String(fraction).padStart(3, '0')}${zone}`
    const at = Date.parse(iso)
    return Number.isFinite(at) ? { at, dayOnly: false } : null
  }
  // 裸时刻按本地墙上时间读：日历本来就是本地日的投影，不偷偷塞进 UTC
  const [y, mo, d] = day.split('-').map(Number)
  const at = localDateAt(y!, mo!, d!).setHours(Number(hour), Number(minute), seconds, fraction)
  return Number.isFinite(at) ? { at, dayOnly: false } : null
}

/** 日期编辑控件要本地墙上时间；显式时区值先按 instant 投影，非法值不经 Date.parse 归一 */
export function localDateTimeInputValue(raw: string): string {
  const value = raw.trim()
  const parts = parsedTimeOf(value)
  if (!parts) return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00` : raw
  const { day, hour, minute, zone } = parts
  if (!zone) return `${day}T${hour}:${minute}`
  const instant = timeValueOf(value)
  if (!instant) return raw
  const date = new Date(instant.at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const projectedDay = `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return isJournalDate(projectedDay) ? `${projectedDay}T${pad(date.getHours())}:${pad(date.getMinutes())}` : raw
}

/** 视图列键 → 时刻。日志时间走祖先链，与显示排序的判据同源 */
export function timeOfKey(r: ViewRecord, key: string): TimeValue | null {
  if (key === CREATED_COLUMN) return timeMsOf(r.block.created)
  if (key === MODIFIED_COLUMN) return timeMsOf(r.block.modified)
  if (key === '_date') return timeValueOf(journalDateInChain(r.block, r.path))
  const raw = r.values[key]
  return typeof raw === 'string' ? timeValueOf(raw) : null
}

/** 起点＋可选终点 → 点或段；终点不晚于起点时退化为点，不丢记录；起点缺席时时间点列补位为点 */
export function spanOf(r: ViewRecord, cfg: TimeConfig): TimeSpan | null {
  const start = timeOfKey(r, cfg.dateBy)
  if (!start) {
    const point = cfg.pointBy ? timeOfKey(r, cfg.pointBy) : null
    return point ? { start: point } : null
  }
  const end = cfg.endBy ? timeOfKey(r, cfg.endBy) : null
  if (!end) return { start }
  if (end.at <= start.at) return { start, invalidEnd: true }
  return { start, end }
}

/** 绝对毫秒 → 本地日键（`YYYY-MM-DD`） */
export function dayKeyOf(ms: number): string {
  return dateOfMs(ms)
}

/** 点落在当天、段与当天半开相交，都算这一天有内容 */
export function spanTouchesDay(span: TimeSpan, day: string): boolean {
  const from = dayStartMs(day)
  const to = dayStartMs(shiftISO(day, 1))
  if (!span.end) return span.start.at >= from && span.start.at < to
  return span.start.at < to && span.end.at > from
}

/** 一天里的分钟位置（小时轴用；本地墙上时间） */
export function minuteOfDay(ms: number): number {
  const d = new Date(ms)
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60
}
