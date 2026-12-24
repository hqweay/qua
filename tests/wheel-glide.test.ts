import { test } from 'node:test'
import assert from 'node:assert/strict'
import { glideStep, isNotch } from '../src/view/wheel-glide.ts'

/** 逐帧走，返回每一帧走到哪；`notches` ＝ 第几毫秒又滚了一格 */
const run = (ms: number, notches: number[] = [], dt = 8): number[] => {
  let s = { left: 100, v: 0 }
  let total = 100
  const out: number[] = []
  for (let t = dt; t <= ms; t += dt) {
    if (notches.some((n) => n > t - dt && n <= t)) {
      s.left += 100
      total += 100
    }
    s = glideStep(s.left, s.v, dt)
    out.push(total - s.left)
  }
  return out
}

test('一格：40ms 过半，150ms 到位，不冲过头', () => {
  const at = run(200)
  assert.ok(at[4]! > 50, `40ms 走了 ${at[4]}`)
  assert.ok(at[18]! > 98.5, `150ms 走了 ${at[18]}`)
  assert.ok(at.every((x, i) => x <= 100.001 && (i === 0 || x >= at[i - 1]!)))
})

test('连着滚：速度不断，距离一格不少', () => {
  const at = run(500, [60, 120, 180])
  assert.ok(Math.abs(at.at(-1)! - 400) < 0.5)
  const speed = at.slice(1).map((x, i) => x - at[i]!)
  // 第一格起步之后到最后一格之间，速度不许掉到快停住又猛地蹿起来
  const mid = speed.slice(3, 22)
  assert.ok(Math.min(...mid) > Math.max(...mid) * 0.3, `最慢 ${Math.min(...mid).toFixed(1)}，最快 ${Math.max(...mid).toFixed(1)}`)
})

test('帧率不同，走到的地方一样', () => {
  assert.ok(Math.abs(run(96, [], 8).at(-1)! - run(96, [], 16).at(-1)!) < 1e-6)
})

const wheel = (x: object) => ({ deltaX: 0, deltaY: 100, deltaMode: 0, wheelDeltaY: -120, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...x })
test('只接一格一格的滚轮：触控板、缩放、横滚原样放行', () => {
  assert.equal(isNotch(wheel({})), true)
  assert.equal(isNotch(wheel({ wheelDeltaY: -240 })), true)
  assert.equal(isNotch(wheel({ deltaY: 7, wheelDeltaY: -21 })), false)
  assert.equal(isNotch(wheel({ ctrlKey: true })), false)
  assert.equal(isNotch(wheel({ shiftKey: true })), false)
  assert.equal(isNotch(wheel({ deltaX: 4 })), false)
})
