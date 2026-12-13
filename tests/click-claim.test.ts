/**
 * **一次认领合同**（`view/editor/click-claim.ts`）：mousedown 接管记下目标 id，
 * 紧随的 click 命中同一 id 消费一次；过期作废；未命中不消费。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createClickClaim } from '../src/view/editor/click-claim.ts'

function fakeClock(start = 1000) {
  let now = start
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms
    },
  }
}

test('命中消费一次：第二次 take 不再命中（收尾只豁免紧随的那一下 click）', () => {
  const clock = fakeClock()
  const claim = createClickClaim({ ttlMs: 600, now: clock.now })
  claim.set('run-1')
  assert.equal(claim.take((id) => id === 'run-1'), true)
  assert.equal(claim.take((id) => id === 'run-1'), false, '已消费的认领不该再拦第二次点击')
})

test('未命中不消费：认领保留到过期或被 clear', () => {
  const clock = fakeClock()
  const claim = createClickClaim({ ttlMs: 600, now: clock.now })
  claim.set('run-1')
  assert.equal(claim.take((id) => id === 'other'), false)
  assert.equal(claim.take((id) => id === 'run-1'), true, '未命中的那一下不该把认领吃掉')
})

test('过期作废：超过时间窗后 take 为假并顺带清除', () => {
  const clock = fakeClock()
  const claim = createClickClaim({ ttlMs: 100, now: clock.now })
  claim.set('run-1')
  clock.advance(101)
  assert.equal(claim.take((id) => id === 'run-1'), false)
  claim.set('run-2')
  assert.equal(claim.take((id) => id === 'run-2'), true, '过期清除后新认领照常可用')
})

test('clear 作废、空认领 take 为假、新 set 覆盖旧值', () => {
  const clock = fakeClock()
  const claim = createClickClaim({ ttlMs: 600, now: clock.now })
  assert.equal(claim.take(() => true), false, '还没 set 就不该命中')
  claim.set('old')
  claim.set('new')
  assert.equal(claim.take((id) => id === 'old'), false, '后 set 的盖掉先 set 的')
  claim.clear()
  assert.equal(claim.take(() => true), false)
})
