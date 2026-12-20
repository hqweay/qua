/**
 * 系统日历的记录投影（`calendar-system.ts`）：
 * · 写过的日记天进日历，空日记与非法日期值不进；
 * · 带日期属性的内容块按第一格可解析的日期值落点，并与日记共用合成日期键；
 * · 不写库、不改块。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SYSTEM_CALENDAR_DATE_KEY,
  dayKeyOf,
  journalDate,
  journalId,
  mkBlock,
  mkPropDef,
  spanOf,
  systemCalendarRecords,
} from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'

test('systemCalendarRecords：日记与日期属性块混排，非法值与空日记跳过', () => {
  const dateDef = mkPropDef('日期', 'date', {}, 'def-date')
  const otherDateDef = mkPropDef('备选日期', 'date', {}, 'def-date-2')

  const written = mkBlock('', { props: { _date: '2026-12-01' } })
  written.id = journalId('2026-12-01')
  written.children = [mkBlock('今天写了东西')]
  const blank = mkBlock('', { props: { _date: '2026-12-02' } })
  blank.id = journalId('2026-12-02')

  const dated = mkBlock('发布功能', { props: { 'def-date': '2026-12-03' } })
  const fallback = mkBlock('备选日期块', { props: { 'def-date': '坏日期', 'def-date-2': '2026-12-04' } })
  const invalid = mkBlock('坏日期块', { props: { 'def-date': 'not-a-date' } })
  const plain = mkBlock('没有日期的块')

  const kb = new MemoryKb(new BlockStore([dateDef, otherDateDef, written, blank, dated, fallback, invalid, plain]))
  const records = systemCalendarRecords(kb)

  assert.deepEqual(
    records.map((r) => r.block.id),
    [written.id, dated.id, fallback.id],
  )
  assert.equal(journalDate(written), '2026-12-01')
  assert(!records.some((r) => r.block.id === blank.id), '空日记不画成日历记录')
  assert(!records.some((r) => r.block.id === invalid.id), '坏日期值不伪装成记录')
  assert.deepEqual(
    records.map((r) => dayKeyOf(spanOf(r, { dateBy: SYSTEM_CALENDAR_DATE_KEY })!.start.at)),
    ['2026-12-01', '2026-12-03', '2026-12-04'],
  )
  assert.equal(records[0]!.values[SYSTEM_CALENDAR_DATE_KEY], '2026-12-01')
  assert.equal(records[1]!.values[SYSTEM_CALENDAR_DATE_KEY], '2026-12-03')
  assert.equal(records[2]!.values[SYSTEM_CALENDAR_DATE_KEY], '2026-12-04')
})
