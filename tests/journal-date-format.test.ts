/**
 * 日记日期写法（`date-pattern.ts` ＋ `journalDateLabel`）。
 *
 * 这里钉的是三件事：
 *   1. 占位符只取字段值，单位词由模板给（否则中文的「月」「日」会粘在字段上）；
 *   2. 语言给的词（月名/周几）走 `Intl`，所以同一条写法在两种语言下读得通；
 *   3. 坏写法**回落默认**，不半对半错地输出——设置面据此把错误指出来。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  datePatternIssue,
  formatDatePattern,
  formatStampPattern,
  stampPatternIssue,
} from '../src/core/infra/date-pattern.ts'
import { getLocale, setLocale } from '../src/core/infra/msg.ts'
import {
  dateOfMs,
  dayStartMs,
  isJournalDate,
  journalDateLabel,
  journalDateLabelWith,
  setJournalDateFormat,
  shiftISO,
} from '../src/core/identity/journal.ts'

const day = new Date(2026, 11, 13)

test('占位符：数字字段只出数字，单位词由模板给', () => {
  assert.equal(formatDatePattern(day, 'yyyy年M月d日 EEE', 'zh-CN'), '2026年12月13日 周日')
  assert.equal(formatDatePattern(day, 'yyyy-MM-dd', 'en-US'), '2026-12-13')
  assert.equal(formatDatePattern(day, 'yyyy年M月d日', 'zh-CN'), '2026年12月13日')
  assert.equal(formatDatePattern(day, 'yy/M/d', 'en-US'), '26/12/13')
})

test('补零与长/短名', () => {
  const early = new Date(2026, 0, 5)
  assert.equal(formatDatePattern(early, 'yyyy-MM-dd', 'en-US'), '2026-01-05')
  assert.equal(formatDatePattern(early, 'yyyy-M-d', 'en-US'), '2026-1-5')
  assert.equal(formatDatePattern(day, 'MMM d', 'en-US'), 'Dec 13')
  assert.equal(formatDatePattern(day, 'MMMM d', 'en-US'), 'December 13')
  assert.equal(formatDatePattern(day, 'MMM d', 'zh-CN'), '12月 13')
  assert.equal(formatDatePattern(day, 'MMMM d', 'zh-CN'), '十二月 13')
  assert.equal(formatDatePattern(day, 'EEEE', 'zh-CN'), '星期日')
  assert.equal(formatDatePattern(day, 'EEEE', 'en-US'), 'Sunday')
})

test('字面量与引号', () => {
  assert.equal(formatDatePattern(day, "yyyy'年'M'月'd'日'", 'zh-CN'), '2026年12月13日')
  assert.equal(formatDatePattern(day, "yyyy 'at' M", 'en-US'), '2026 at 12')
  assert.equal(formatDatePattern(day, "'日' d", 'zh-CN'), '日 13')
})

test('不认识的字母段是问题，不是猜一个答案', () => {
  assert.deepEqual(datePatternIssue('yyyy-MM-dd HH:mm'), { code: 'time-not-allowed', token: 'HH' })
  assert.equal(datePatternIssue('yyyy年M月d日 EEE'), null)
  assert.equal(datePatternIssue(''), null)
  assert.deepEqual(datePatternIssue('MMMMM'), { code: 'unknown-token', token: 'MMMMM' })
  assert.equal(formatDatePattern(day, 'yyyy HH', 'zh-CN'), null)
})

test('时刻模式：日期 + 时分秒可组合；日期模式仍拒绝时刻', () => {
  const at = new Date(2026, 11, 13, 9, 5, 7)
  assert.equal(formatStampPattern(at, 'HH:mm', 'zh-CN'), '09:05')
  assert.equal(formatStampPattern(at, 'H:m:s', 'en-US'), '9:5:7')
  assert.equal(formatStampPattern(at, 'ss', 'en-US'), '07')
  assert.equal(formatStampPattern(at, 'yyyy-MM-dd HH:mm', 'en-US'), '2026-12-13 09:05')
  assert.equal(stampPatternIssue('yyyy-MM-dd HH:mm'), null)
  assert.deepEqual(stampPatternIssue('yyyy ZZZ'), { code: 'unknown-token', token: 'ZZZ' })
  assert.equal(formatDatePattern(at, 'HH:mm', 'en-US'), null, '日期模式不接受时分，回落到默认而不是画 00:00')
})

test('日记日期：写法生效；坏写法回落默认；空串跟随语言', () => {
  setLocale('zh')
  try {
    setJournalDateFormat('M月d日')
    assert.equal(journalDateLabel('2026-12-13'), '12月13日')

    setJournalDateFormat('  ')
    assert.match(journalDateLabel('2026-12-13'), /2026/, '空白写法等于跟随系统')

    setJournalDateFormat('yyyy HH')
    assert.match(journalDateLabel('2026-12-13'), /2026/, '坏写法不吞日期：回落默认')

    assert.equal(journalDateLabelWith('2026-12-13', 'yyyy'), '2026')
    assert.equal(journalDateLabelWith('2026-02-31', 'yyyy-MM-dd'), '2026-02-31', '不存在的日期不能被静默改写成另一天')
  } finally {
    setJournalDateFormat('')
  }
})

test('四位年份：闰日、日移动、本地日往返与 yyyy-MM-dd 保留年份', () => {
  const previousLocale = getLocale()
  setLocale('zh')
  setJournalDateFormat('')
  assert.equal(isJournalDate('0000-02-29'), true)
  for (const year of ['0001', '0099', '0100', '0999']) {
    assert.equal(isJournalDate(`${year}-02-29`), false, `${year} 不是闰年`)
  }

  for (const date of ['0000-02-29', '0001-02-28', '0099-12-31', '0100-02-28', '0999-12-31']) {
    assert.equal(dateOfMs(dayStartMs(date)), date, `${date} 本地零点往返不变`)
    assert.equal(journalDateLabelWith(date, 'yyyy-MM-dd'), date, `${date} 格式化不改年份`)
  }
  assert.equal(journalDateLabel('0099-12-31'), '0099年12月31日周四', '默认中文格式为低年份保留四位年份')
  setLocale(previousLocale)

  assert.equal(shiftISO('0000-02-28', 1), '0000-02-29')
  assert.equal(shiftISO('0000-02-29', 1), '0000-03-01')
  assert.equal(shiftISO('0001-02-28', 1), '0001-03-01')
  assert.equal(shiftISO('0099-12-31', 1), '0100-01-01')
  assert.equal(shiftISO('0100-02-28', 1), '0100-03-01')
  assert.equal(shiftISO('0999-12-31', 1), '1000-01-01')
  assert.equal(shiftISO('2026-03-08', 1), '2026-03-09', 'DST 周的日移动仍按本地日历')
})
