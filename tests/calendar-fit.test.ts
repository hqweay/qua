/**
 * 月网格自适应裁决（`calendar-fit.ts`）：优先级与滞回。
 *
 * 纯函数只回答「周号列该不该出、农历/节日该不该出」；实际测量在 UI 侧读 DOM/字体做。
 * 这里钉住临界处不来回抖、节日降级为农历、农历都放不下则整版隐藏。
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

test('第二行优先级：农历先放得下；节日放不下降为农历；农历放不下整版隐藏', () => {
  // 高度只够一行：农历出，节日藏
  assert.deepEqual(decideSecondLines({ ...linesBase, freeHeight: 12 }), { lunar: true, festival: false })
  // 高度够两行：都出
  assert.deepEqual(decideSecondLines({ ...linesBase, freeHeight: 23 }), { lunar: true, festival: true })
  // 节日太宽（3 字放不下但农历 2 字放得下）：降为农历
  assert.deepEqual(decideSecondLines({ ...linesBase, festivalWidth: 40 }), { lunar: true, festival: false })
  // 农历都放不下：整版隐藏，节日也不单独留
  assert.deepEqual(decideSecondLines({ ...linesBase, lunarWidth: 40 }), { lunar: false, festival: false })
  // 农历偏好关闭时，节日可独自成第二行（宽度/高度够即可）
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
  const justEnough = decideSecondLines({ ...linesBase, freeHeight: 11, prev: { lunar: false, festival: false } })
  assert.equal(justEnough.lunar, false) // 关 → 要在 need + hyst 之上才开
  const keepOn = decideSecondLines({ ...linesBase, freeHeight: 11 - CALENDAR_FIT_HYSTERESIS + 0.1, prev: { lunar: true, festival: false } })
  assert.equal(keepOn.lunar, true)
  const turnOff = decideSecondLines({ ...linesBase, freeHeight: 11 - CALENDAR_FIT_HYSTERESIS - 0.1, prev: { lunar: true, festival: false } })
  assert.equal(turnOff.lunar, false)
})
