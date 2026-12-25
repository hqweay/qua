import { test } from 'node:test'
import assert from 'node:assert/strict'
import { curveAt, foldDuration, ghostBoxOf } from '../src/view/editor/fold-motion.ts'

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

test('折叠副本落在容器内容盒：文档模式退掉两侧行内留白与边框后，与原地行同一条起笔线', () => {
  const plain = { borderLeftWidth: '0px', borderRightWidth: '0px', paddingLeft: '0px', paddingRight: '0px' }
  assert.deepEqual(ghostBoxOf({ left: 100, width: 720 }, plain), { left: 100, width: 720 })
  assert.deepEqual(
    ghostBoxOf({ left: 100, width: 720 }, { borderLeftWidth: '0px', borderRightWidth: '0px', paddingLeft: '140px', paddingRight: '140px' }),
    { left: 240, width: 440 },
  )
  assert.deepEqual(
    ghostBoxOf({ left: 100, width: 720 }, { borderLeftWidth: '1px', borderRightWidth: '1px', paddingLeft: '20px', paddingRight: '24px' }),
    { left: 121, width: 674 },
  )
  assert.deepEqual(
    ghostBoxOf({ left: 100, width: 60 }, { borderLeftWidth: '0px', borderRightWidth: '0px', paddingLeft: '40px', paddingRight: '40px' }),
    { left: 140, width: 0 },
  )
})
