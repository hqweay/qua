/**
 * 日历的日期算术（`view-calendar.ts`）：ISO 周号、季度、翻月保留日号。
 *
 * 这三个是日历抬头（年/季/月/周信息格）与周号列的唯一依据；跨年周、闰年小月
 * 这类边角必须在纯函数里钉住，不靠渲染结果目测。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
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
