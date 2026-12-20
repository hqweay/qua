import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_CALENDAR_DISPLAY,
  effectiveWeekStart,
  isoWeekNumber,
  isoWeekNumberForWeek,
  normalizeCalendarDisplay,
} from '../src/core/infra/calendar-display.ts'
import { monthCells, weekDays } from '../src/ui/views/view-calendar.ts'

test('日历显示偏好归一：周号默认 auto；旧布尔 false 迁到 auto；显式 off 保留', () => {
  assert.equal(DEFAULT_CALENDAR_DISPLAY.weekNumbers, 'auto')
  assert.deepEqual(normalizeCalendarDisplay(undefined), DEFAULT_CALENDAR_DISPLAY)
  assert.deepEqual(normalizeCalendarDisplay({ weekStart: 'sun', weekNumbers: 'off', lunar: false, festivals: false }), {
    weekStart: 'sun',
    weekNumbers: 'off',
    lunar: false,
    festivals: false,
  })
  // 旧版本 boolean（true/false）没有「用户显式关闭」信号，统一迁到新默认 auto
  assert.equal(normalizeCalendarDisplay({ weekNumbers: false }).weekNumbers, 'auto')
  assert.equal(normalizeCalendarDisplay({ weekNumbers: true }).weekNumbers, 'auto')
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
