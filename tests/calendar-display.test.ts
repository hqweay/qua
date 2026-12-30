import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_CALENDAR_DISPLAY,
  clampDayToMonth,
  dateWithIsoWeek,
  dateWithMonth,
  dateWithQuarter,
  dateWithYear,
  effectiveWeekStart,
  isoWeekInfo,
  isoWeekNumber,
  isoWeekNumberForWeek,
  isoWeeksInYear,
  normalizeCalendarDisplay,
} from '../src/core/infra/calendar-display.ts'
import { monthCells, weekDays } from '../src/ui/views/view-calendar.ts'

test('日历显示偏好归一：只认当前形状，坏形状回默认', () => {
  assert.equal(DEFAULT_CALENDAR_DISPLAY.weekNumbers, 'auto')
  assert.deepEqual(normalizeCalendarDisplay(undefined), DEFAULT_CALENDAR_DISPLAY)
  assert.deepEqual(normalizeCalendarDisplay({ weekStart: 'sun', weekNumbers: 'off', lunar: false, festivals: false }), {
    weekStart: 'sun',
    weekNumbers: 'off',
    lunar: false,
    festivals: false,
  })
  assert.equal(normalizeCalendarDisplay({ weekNumbers: 'auto' }).weekNumbers, 'auto')
  assert.deepEqual(normalizeCalendarDisplay({ weekStart: 'nope', weekNumbers: 'yes' }), DEFAULT_CALENDAR_DISPLAY)
})

test('周起始：自动跟语言；周日/周一覆盖落到月网格与周行', () => {
  const base = normalizeCalendarDisplay({ weekStart: 'auto' })
  assert.equal(effectiveWeekStart(base, 'zh'), 1)
  assert.equal(effectiveWeekStart(base, 'en'), 0)
  assert.equal(effectiveWeekStart({ ...base, weekStart: 'sun' }, 'zh'), 0)
  assert.equal(effectiveWeekStart({ ...base, weekStart: 'mon' }, 'en'), 1)

  assert.equal(monthCells('2026-10', 1)[0]![0], '2026-09-28')
  assert.equal(monthCells('2026-10', 0)[0]![0], '2026-09-27')
  assert.equal(weekDays('2026-10-07', 1)[0], '2026-10-05')
  assert.equal(weekDays('2026-10-07', 0)[0], '2026-10-04')
})

test('ISO 周数：按周四归属，周日起始的一行也取行内周四', () => {
  assert.equal(isoWeekNumber('2026-10-01'), 40)
  assert.equal(isoWeekNumber('2026-12-31'), 53)
  assert.equal(isoWeekNumber('not-a-date'), 0)
  assert.equal(
    isoWeekNumberForWeek(['2025-12-28', '2025-12-29', '2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03']),
    1,
  )
  assert.equal(
    isoWeekNumberForWeek(['2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10']),
    41,
  )
})

test('ISO 周详情与跨年周列表：跨年周归周四所在 ISO 年，52/53 周范围连贯', () => {
  assert.deepEqual(isoWeekInfo('2025-12-29'), {
    isoYear: 2026,
    week: 1,
    start: '2025-12-29',
    end: '2026-01-04',
    weekday: 1,
  })
  assert.deepEqual(isoWeekInfo('2027-01-03'), {
    isoYear: 2026,
    week: 53,
    start: '2026-12-28',
    end: '2027-01-03',
    weekday: 7,
  })

  const weeks2026 = isoWeeksInYear(2026)
  assert.equal(weeks2026.length, 53)
  assert.deepEqual(weeks2026[0], { week: 1, start: '2025-12-29', end: '2026-01-04' })
  assert.deepEqual(weeks2026[52], { week: 53, start: '2026-12-28', end: '2027-01-03' })

  const weeks2025 = isoWeeksInYear(2025)
  assert.equal(weeks2025.length, 52)
  assert.deepEqual(weeks2025[0], { week: 1, start: '2024-12-30', end: '2025-01-05' })
  assert.deepEqual(weeks2025[51], { week: 52, start: '2025-12-22', end: '2025-12-28' })
})

test('年/季/月/ISO周跳转算术：支持跨年、闰日与月末夹日', () => {
  assert.equal(clampDayToMonth(2025, 2, 29), '2025-02-28')
  assert.equal(clampDayToMonth(2024, 2, 29), '2024-02-29')
  assert.equal(clampDayToMonth(2026, 4, 31), '2026-04-30')

  // 换年：闰日落平年夹到 2/28
  assert.equal(dateWithYear('2024-02-29', 2025), '2025-02-28')
  assert.equal(dateWithYear('2026-12-20', 2027), '2027-12-20')

  // 换月：31 号落小月或二月夹到月末
  assert.equal(dateWithMonth('2026-01-31', 2026, 2), '2026-02-28')
  assert.equal(dateWithMonth('2026-01-31', 2024, 2), '2024-02-29')
  assert.equal(dateWithMonth('2026-01-31', 2026, 4), '2026-04-30')

  // 换季：同年同季保持原日；跨季落首月并夹日；支持跨年
  assert.equal(dateWithQuarter('2026-12-20', 2026, 4), '2026-12-20')
  assert.equal(dateWithQuarter('2026-03-31', 2026, 2), '2026-04-30')
  assert.equal(dateWithQuarter('2026-12-20', 2027, 1), '2027-01-20')

  // 换 ISO 周：保留星期几，支持跨年周，且 53 周切 52 周平年时夹到 52 周
  assert.equal(dateWithIsoWeek('2026-12-20', 2026, 53), '2027-01-03')
  assert.equal(dateWithIsoWeek('2026-01-05', 2026, 1), '2025-12-29')
  assert.equal(dateWithIsoWeek('2026-12-31', 2025, 53), '2025-12-25')
})

test('低年份日历按公历原年计算月末与 ISO 周，零年也保留月日和星期', () => {
  assert.equal(dateWithMonth('0000-01-31', 0, 2), '0000-02-29')
  assert.equal(dateWithYear('2000-02-29', 0), '0000-02-29')
  assert.equal(dateWithQuarter('0099-04-30', 99, 3), '0099-07-30')
  assert.equal(isoWeekNumber('0001-01-01'), 1)
  assert.equal(isoWeekInfo('0000-01-01')?.weekday, 6)
  assert.equal(isoWeeksInYear(99).length, isoWeeksInYear(499).length)
  assert.equal(dateWithIsoWeek('0099-05-13', 1, 1), '0001-01-03')
  assert.equal(dateWithIsoWeek('2026-10-11', 9999, 52), '9999-12-31')
})
