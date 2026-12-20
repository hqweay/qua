/**
 * 农历日期与节日（`lunar-calendar.ts`）：中文日格的农历字与节日，英文只公历。
 *
 * 钉的是公历/农历不是一一平移，而是有月长、闰月与年界：
 *   · 春节＝正月初一（农历年界）；
 *   · 除夕＝农历年最后一天（腊月廿九也能是除夕）；
 *   · 公历跨年时农历年不变；闰月显示「闰N月」且不继承同名月节日；
 *   · 英文返回空（日格只剩公历数字）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calendarDayLabel, festivalShortOf, lunarDateOf } from '../src/core/infra/lunar-calendar.ts'

test('春节与除夕：正月初一与农历年末最后一天', () => {
  for (const date of ['2024-02-10', '2025-01-29', '2026-02-17']) {
    const d = lunarDateOf(date)
    assert.ok(d, `${date} 应有农历信息`)
    assert.equal(d.month, 1, `${date} 应是正月`)
    assert.equal(d.day, 1, `${date} 应是初一`)
    assert.equal(d.leap, false)
    assert.equal(d.monthName, '正月')
    assert.equal(d.dayName, '初一')
    assert.equal(d.festival, '春节', `${date} 应是春节`)
    assert.deepEqual(calendarDayLabel(date, 'zh'), { lunar: '正月', festival: '春节' })
  }

  // 农历年没有三十的年份，腊月廿九就是除夕（2025-01-28 → 次日春节）
  const eve29 = lunarDateOf('2025-01-28')
  assert.equal(eve29?.month, 12)
  assert.equal(eve29?.day, 29)
  assert.equal(eve29?.festival, '除夕')
  // 有三十的年份，腊月三十才是除夕（2027-02-06 → 次日 2027 春节）
  const eve30 = lunarDateOf('2027-02-06')
  assert.equal(eve30?.day, 30)
  assert.equal(eve30?.festival, '除夕')
  assert.equal(lunarDateOf('2027-02-05')?.festival, '')
})

test('跨年：公历跨年不换农历年，农历年界才换', () => {
  const dec = lunarDateOf('2026-12-31')
  const jan = lunarDateOf('2027-01-01')
  assert.ok(dec && jan)
  assert.equal(dec.year, 2026)
  assert.equal(dec.month, 11)
  assert.equal(dec.day, 23)
  assert.equal(dec.dayName, '廿三')
  assert.equal(jan.year, 2026, '公历跨年后仍属丙午年（闰年界的 2027-02-07 才进丁未年）')
  assert.equal(jan.month, 11)
  assert.equal(jan.day, 24)
  assert.equal(jan.dayName, '廿四')
  assert.equal(dec.festival, '')
  assert.equal(jan.festival, '元旦')

  const eve = lunarDateOf('2027-02-06')
  const spring = lunarDateOf('2027-02-07')
  assert.equal(eve?.year, 2026)
  assert.equal(eve?.festival, '除夕')
  assert.equal(spring?.year, 2027)
  assert.equal(spring?.month, 1)
  assert.equal(spring?.day, 1)
  assert.equal(spring?.festival, '春节')
})

test('闰月：初一显示闰月月名，闰月不继承同名月节日', () => {
  // 2025 闰六月：7-24 是六月三十，7-25 进闰六月初一，8-22 是闰六月廿九，8-23 进七月初一
  const before = lunarDateOf('2025-07-24')
  const leapFirst = lunarDateOf('2025-07-25')
  const leapLast = lunarDateOf('2025-08-22')
  const after = lunarDateOf('2025-08-23')
  assert.equal(before?.month, 6)
  assert.equal(before?.leap, false)
  assert.equal(before?.day, 30)
  assert.equal(leapFirst?.month, 6)
  assert.equal(leapFirst?.leap, true)
  assert.equal(leapFirst?.day, 1)
  assert.equal(leapFirst?.monthName, '闰六月')
  assert.equal(leapFirst?.festival, '')
  assert.deepEqual(calendarDayLabel('2025-07-25', 'zh'), { lunar: '闰六月', festival: '' })
  assert.equal(leapLast?.leap, true)
  assert.equal(leapLast?.day, 29)
  assert.equal(after?.month, 7)
  assert.equal(after?.leap, false)
  assert.equal(after?.day, 1)

  // 2023 闰二月
  const leap2 = lunarDateOf('2023-03-22')
  assert.equal(leap2?.month, 2)
  assert.equal(leap2?.leap, true)
  assert.equal(leap2?.monthName, '闰二月')
  assert.equal(lunarDateOf('2023-03-21')?.day, 30)
  assert.equal(lunarDateOf('2023-04-20')?.month, 3)
})

test('节日：农历传统节、清明、公历固定日各在其日', () => {
  assert.equal(lunarDateOf('2025-02-12')?.festival, '元宵节')
  assert.equal(lunarDateOf('2025-05-31')?.festival, '端午节')
  assert.equal(lunarDateOf('2025-10-06')?.festival, '中秋节')
  assert.equal(lunarDateOf('2025-04-04')?.festival, '清明节')
  assert.equal(lunarDateOf('2026-04-05')?.festival, '清明节')
  assert.equal(lunarDateOf('2025-01-01')?.festival, '元旦')
  assert.equal(lunarDateOf('2025-05-01')?.festival, '劳动节')
  assert.equal(lunarDateOf('2025-10-01')?.festival, '国庆节')
})

test('英文只公历：日格农历字与节日都为空', () => {
  assert.deepEqual(calendarDayLabel('2026-02-17', 'en'), { lunar: '', festival: '' })
  assert.deepEqual(calendarDayLabel('2025-07-25', 'en'), { lunar: '', festival: '' })
  assert.deepEqual(calendarDayLabel('not-a-date', 'zh'), { lunar: '', festival: '' })
  assert.equal(lunarDateOf('2026-02-31'), null)
})

test('festivalShortOf：三字节日缩成两字给窄格，全名与两字名原样通过', () => {
  assert.equal(festivalShortOf('元宵节'), '元宵')
  assert.equal(festivalShortOf('清明节'), '清明')
  assert.equal(festivalShortOf('端午节'), '端午')
  assert.equal(festivalShortOf('中秋节'), '中秋')
  assert.equal(festivalShortOf('重阳节'), '重阳')
  assert.equal(festivalShortOf('腊八节'), '腊八')
  assert.equal(festivalShortOf('劳动节'), '劳动')
  assert.equal(festivalShortOf('国庆节'), '国庆')
  assert.equal(festivalShortOf('春节'), '春节')
  assert.equal(festivalShortOf('元旦'), '元旦')
  assert.equal(festivalShortOf(''), '')
})
