/**
 * 月网格自适应裁决（`calendar-fit.ts`）：优先级与滞回。
 *
 * 纯函数只回答「周号列该不该出、农历/节日该不该出」；实际测量在 UI 侧读 DOM/字体做。
 * 这里钉住临界处不来回抖、节日优先农历兜底、两者都放不下才整版隐藏。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CALENDAR_FIT_HYSTERESIS,
  decideSecondLines,
  decideWeekColumn,
} from '../src/ui/chrome/calendar-fit.ts'

const weekBase = {
  width: 232,
  gap: 2,
  dayMinWidth: 22,
  weekWidth: 13,
  allowed: true,
  prev: null,
}

test('周号列：用户关闭永不出；宽度够就出，临界带滞回不倒戈', () => {
  assert.equal(decideWeekColumn({ ...weekBase, allowed: false }), false)
  // need = 13 + 7*22 + 7*2 = 181
  assert.equal(decideWeekColumn({ ...weekBase, width: 181 }), true)
  assert.equal(decideWeekColumn({ ...weekBase, width: 180 }), false)
  // 上一帧开着：缩到 need - hyst 才关；上一帧关着：要回到 need + hyst 才开
  assert.equal(decideWeekColumn({ ...weekBase, width: 181 - CALENDAR_FIT_HYSTERESIS + 0.1, prev: true }), true)
  assert.equal(decideWeekColumn({ ...weekBase, width: 181 - CALENDAR_FIT_HYSTERESIS - 0.1, prev: true }), false)
  assert.equal(decideWeekColumn({ ...weekBase, width: 181 + CALENDAR_FIT_HYSTERESIS - 0.1, prev: false }), false)
  assert.equal(decideWeekColumn({ ...weekBase, width: 181 + CALENDAR_FIT_HYSTERESIS + 0.1, prev: false }), true)
})

const linesBase = {
  contentWidth: 30,
  freeHeight: 24,
  lunarWidth: 18,
  festivalWidth: 22,
  lunarLineHeight: 11,
  festivalLineHeight: 11,
  gapY: 0,
  baseHasChildren: true,
  lunarAllowed: true,
  festivalsAllowed: true,
  hasLunar: true,
  hasFestival: true,
  prev: null,
}

test('第二行：农历与节日共用一行，各自按宽度/高度裁决，互不拖累', () => {
  // 高度够一行：两者都允许出（同一格由 CSS 按有无内容二选一）
  assert.deepEqual(decideSecondLines({ ...linesBase, freeHeight: 12 }), { lunar: true, festival: true })
  assert.deepEqual(decideSecondLines({ ...linesBase, freeHeight: 23 }), { lunar: true, festival: true })
  // 节日太宽：只留农历
  assert.deepEqual(decideSecondLines({ ...linesBase, festivalWidth: 40 }), { lunar: true, festival: false })
  // 农历太宽：只留节日
  assert.deepEqual(decideSecondLines({ ...linesBase, lunarWidth: 40 }), { lunar: false, festival: true })
  // 农历偏好关闭时，节日独自成第二行
  assert.deepEqual(
    decideSecondLines({ ...linesBase, lunarAllowed: false, lunarWidth: 40, freeHeight: 12 }),
    { lunar: false, festival: true },
  )
  // 高宽都不够：全藏
  assert.deepEqual(decideSecondLines({ ...linesBase, contentWidth: 10, freeHeight: 5 }), {
    lunar: false,
    festival: false,
  })
})

test('第二行滞回：临界带内保持上一帧状态，避免尺寸抖动导致来回闪', () => {
  const justEnough = decideSecondLines({ ...linesBase, freeHeight: 11 + CALENDAR_FIT_HYSTERESIS - 0.1, prev: { lunar: false, festival: false } })
  assert.equal(justEnough.festival, false) // 关 → 要在 need + hyst 之上才开
  const keepOn = decideSecondLines({ ...linesBase, freeHeight: 11 - CALENDAR_FIT_HYSTERESIS + 0.1, prev: { lunar: false, festival: true } })
  assert.equal(keepOn.festival, true)
  const turnOff = decideSecondLines({ ...linesBase, freeHeight: 11 - CALENDAR_FIT_HYSTERESIS - 0.1, prev: { lunar: false, festival: true } })
  assert.equal(turnOff.festival, false)
})
