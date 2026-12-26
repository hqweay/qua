import { test } from 'node:test'
import assert from 'node:assert/strict'
import { curveAt, foldDuration } from '../src/view/editor/fold-motion.ts'

test('曲线：从 0 到 1 一路向前不回弹，起步快、收尾慢', () => {
  assert.equal(curveAt(0), 0)
  assert.equal(curveAt(1), 1)
  let last = 0
  for (let i = 1; i <= 50; i++) {
    const p = curveAt(i / 50)
    assert.ok(p >= last && p <= 1, `第 ${i} 步 ${p}`)
    last = p
  }
  assert.ok(curveAt(0.3) > 0.6, '三成时间走完六成以上：按下就有反应')
  assert.ok(1 - curveAt(0.8) < 0.03, '最后两成时间只剩最后几像素')
})

test('时长随距离走，不超过 300ms；收起比展开快', () => {
  assert.ok(foldDuration(28, true) < foldDuration(200, true))
  assert.ok(foldDuration(5000, true) <= 300)
  assert.ok(foldDuration(200, false) < foldDuration(200, true))
})

