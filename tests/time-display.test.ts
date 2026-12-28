/**
 * **时间显示的「什么时候」档**：同年省年、有刻才画刻、永不画秒，日值不画时钟。
 *
 * 这些错法都是**静默的**（多一位年、少一刻、秒冒出来、日值假装发生在零点），
 * 只能靠断言钉住。判据在 `core/views/time-display.ts`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLocale } from '../src/core/infra/msg.ts'
import { stampTimeMs, stampTimeValue } from '../src/core/views/time-display.ts'

const now = new Date(2026, 11, 10, 12, 0, 0)

test('stampTimeMs：同年省年、到分钟、不画秒', () => {
  const at = new Date(2026, 11, 10, 14, 5, 3).getTime()
  const s = stampTimeMs(at, now)
  assert.ok(s.includes('12月10日'), s)
  assert.ok(s.includes('14:05'), s)
  assert.ok(!s.includes('2026'), `同年不该出现年：${s}`)
  assert.ok(!s.includes(':03'), `不该画秒：${s}`)
})

test('stampTimeMs：同月同日仅今年省年，其他年份在月日前显示四位年', () => {
  const at = (year: number) => new Date(year, 11, 10, 14, 5).getTime()
  assert.equal(stampTimeMs(at(2025), now), '2025年12月10日 14:05')
  assert.equal(stampTimeMs(at(2026), now), '12月10日 14:05')
  assert.equal(stampTimeMs(at(2027), now), '2027年12月10日 14:05')
})

test('stampTimeMs：本地元旦零点起，前一分钟的时间要带上去年年份', () => {
  const midnight = new Date(2026, 0, 1)
  const before = midnight.getTime() - 60_000
  assert.equal(stampTimeMs(before, new Date(before)), '12月31日 23:59')
  assert.equal(stampTimeMs(before, midnight), '2025年12月31日 23:59')
  assert.equal(stampTimeMs(midnight.getTime(), midnight), '1月1日 00:00')
})

test('stampTimeMs：空时刻给空串（「未知」文案归调用方）', () => {
  assert.equal(stampTimeMs(0, now), '')
  assert.equal(stampTimeMs(Number.NaN, now), '')
})

test('stampTimeValue：日值不画时钟（不假装发生在零点）', () => {
  const s = stampTimeValue('2026-12-10', now)
  assert.ok(s?.includes('12月10日'), s)
  assert.ok(!s?.includes(':'), `日值不该有时刻：${s}`)
  assert.ok(!s?.includes('2026'), `同年不该出现年：${s}`)
})

test('stampTimeValue：带刻值画到分钟；跨年带年', () => {
  assert.ok(stampTimeValue('2026-12-10T18:00', now)?.includes('18:00'))
  const old = stampTimeValue('2025-12-10', now)
  assert.ok(old?.includes('2025'), old)
})

test('stampTimeValue：认不出的形状给 undefined（调用方原样兜底，数据不静默消失）', () => {
  assert.equal(stampTimeValue('不是日期', now), undefined)
  assert.equal(stampTimeValue(20261210, now), undefined)
  assert.equal(stampTimeValue(null, now), undefined)
})

test('en 档跟随 locale（不另开格式串）', () => {
  setLocale('en')
  try {
    const s = stampTimeValue('2026-12-10T18:00', now)
    assert.ok(s?.includes('December 10'), s)
    assert.ok(s?.includes('18:00'), s)
    assert.ok(!s?.includes('2026'), `同年不该出现年：${s}`)
  } finally {
    setLocale('zh')
  }
})
