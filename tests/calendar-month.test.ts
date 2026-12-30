/**
 * 日历的日期算术（`view-calendar.ts`）：ISO 周号、季度、翻月保留日号。
 *
 * 这三个是日历抬头（年/季/月/周信息格）与周号列的唯一依据；跨年周、闰年小月
 * 这类边角必须在纯函数里钉住，不靠渲染结果目测。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { monthGridMonthAfter } from '../src/ui/chrome/month-grid.ts'
import { isJournalDate, shiftISO, shiftJournalDate } from '../src/core/identity/journal.ts'
import { monthCells, shiftAnchor, weekDays } from '../src/ui/views/view-calendar.ts'
import { isoWeekNumber } from '../src/core/infra/calendar-display.ts'
import { dayInMonth, quarterOf } from '../src/ui/views/view-calendar.ts'

test('ISO 周号：周一起始，跨年周归周四所在年', () => {
  assert.equal(isoWeekNumber('2026-11-30'), 49)
  assert.equal(isoWeekNumber('2026-10-26'), 44)
  assert.equal(isoWeekNumber('2026-01-01'), 1)
  // 2025-12-29（周一）已属于 2026 年第 1 周
  assert.equal(isoWeekNumber('2025-12-29'), 1)
  assert.equal(isoWeekNumber('2024-12-30'), 1)
  assert.equal(isoWeekNumber('2026-12-31'), 53)
})

test('季度按月份三格一档', () => {
  assert.equal(quarterOf('2026-01-15'), 1)
  assert.equal(quarterOf('2026-03-31'), 1)
  assert.equal(quarterOf('2026-04-01'), 2)
  assert.equal(quarterOf('2026-11-30'), 4)
  assert.equal(quarterOf('bad'), 0)
})

test('翻月保留日号；小月与闰年夹到月末', () => {
  assert.equal(dayInMonth('2026-10', '2026-11-30'), '2026-10-30')
  assert.equal(dayInMonth('2026-02', '2026-01-31'), '2026-02-28')
  assert.equal(dayInMonth('2028-02', '2028-01-31'), '2028-02-29')
  assert.equal(dayInMonth('2026-04', '2026-03-31'), '2026-04-30')
  assert.equal(dayInMonth('2026-03', '2026-02-15'), '2026-03-15')
})

test('共享月格：端点外补白为空位，边界月份不能翻出可表示日期范围', () => {
  const min = monthCells('0000-01', 1).flat()
  const max = monthCells('9999-12', 1).flat()
  assert.equal(min.length, 42)
  assert.equal(max.length, 42)
  assert.equal(min.filter(isJournalDate).length, 37)
  assert.equal(max.filter(isJournalDate).length, 33)
  assert.equal(min.filter((date) => !isJournalDate(date)).length, 5)
  assert.equal(max.filter((date) => !isJournalDate(date)).length, 9)
  assert.equal(min.filter(isJournalDate).filter((date) => date === '0000-01-01').length, 1)
  assert.equal(max.filter(isJournalDate).filter((date) => date === '9999-12-31').length, 1)
  assert.equal(monthCells('0099-12', 1).flat().every(isJournalDate), true)
  assert.equal(monthCells('0100-01', 1).flat().every(isJournalDate), true)
  assert.equal(isJournalDate(min[0]), false, '最小年份第一周的 Monday 不可选')
  assert.equal(isJournalDate(max.at(-14)!), true, '最大年份最后一周的 Monday 仍可选')
  assert.equal(max.slice(-7).every((date) => !isJournalDate(date)), true, '全在范围外的一周不可选')
  assert.equal(monthGridMonthAfter('0000-01', -1), null)
  assert.equal(monthGridMonthAfter('0000-01', 1), '0000-02')
  assert.equal(monthGridMonthAfter('9999-12', 1), null)
  assert.equal(monthGridMonthAfter('9999-12', -1), '9999-11')
})

test('日期选择器的日移不能越过模型支持的年份端点', () => {
  assert.equal(shiftISO('0000-01-01', -1), '00-1-12-31')
  assert.equal(shiftJournalDate('0000-01-01', -1), null)
  assert.equal(shiftJournalDate('0000-01-01', 1), '0000-01-02')
  assert.equal(shiftISO('9999-12-31', 1), '10000-01-01')
  assert.equal(shiftJournalDate('9999-12-31', 1), null)
  assert.equal(shiftJournalDate('9999-12-31', -1), '9999-12-30')
})

test('日历视图只展示边界周内可支持的日期，越界翻页保留原锚点', () => {
  assert.deepEqual(weekDays('0000-01-01', 1), ['0000-01-01', '0000-01-02'])
  assert.deepEqual(weekDays('0000-01-01', 0), ['0000-01-01'])
  assert.deepEqual(weekDays('9999-12-31', 1), [
    '9999-12-27', '9999-12-28', '9999-12-29', '9999-12-30', '9999-12-31',
  ])
  for (const mode of ['day', 'week', 'month', 'year'] as const) {
    assert.equal(shiftAnchor('0000-01-01', mode, -1), '0000-01-01')
    assert.equal(shiftAnchor('9999-12-31', mode, 1), '9999-12-31')
  }
})
