import test from 'node:test'
import assert from 'node:assert/strict'
import { HlcClock, happenedBefore, ZERO_HLC_STATE } from '../src/core/sync/hlc.ts'
import { compareHlc } from '../src/core/sync/cells.ts'

test('tick：墙钟前进 ⇒ counter 归零', () => {
  let now = 1000
  const clock = new HlcClock('a', ZERO_HLC_STATE, () => now)
  assert.deepEqual(clock.tick(), { wall: 1000, counter: 0, dev: 'a' })
  now = 2000
  assert.deepEqual(clock.tick(), { wall: 2000, counter: 0, dev: 'a' })
})

test('tick：同一毫秒内连续事件 ⇒ counter 递增，版本严格单调', () => {
  const clock = new HlcClock('a', ZERO_HLC_STATE, () => 1000)
  const xs = [clock.tick(), clock.tick(), clock.tick()]
  for (let i = 1; i < xs.length; i++) {
    assert.equal(compareHlc(xs[i - 1]!, xs[i]!) < 0, true, '每次 tick 都必须严格更新')
  }
  assert.deepEqual(xs.map((x) => x.counter), [0, 1, 2])
})

test('tick：墙钟倒退（NTP 校正）时版本不倒退', () => {
  let now = 5000
  const clock = new HlcClock('a', ZERO_HLC_STATE, () => now)
  const first = clock.tick()
  now = 1000 // 时间被往回拨
  const second = clock.tick()
  assert.equal(compareHlc(second, first) > 0, true, '墙钟倒退不能让版本倒退')
  assert.equal(second.wall, 5000)
  assert.equal(second.counter, 1)
})

test('observe：时钟慢的设备收到远端后跟上，此后生成的版本比它见过的新', () => {
  // 设备 b 的墙钟慢：永远 100
  const clock = new HlcClock('b', ZERO_HLC_STATE, () => 100)
  const own = clock.tick()
  assert.equal(own.wall, 100)

  // 收到一台时钟快的设备的版本
  const remote = { wall: 9000, counter: 3, dev: 'a' }
  const after = clock.observe(remote)
  assert.equal(compareHlc(after, remote) > 0, true, 'observe 之后本地时钟必须比远端新')

  // 之后自己的 tick 也保持在这个高度
  const next = clock.tick()
  assert.equal(compareHlc(next, remote) > 0, true, '此后每次写入都比见过的远端新 —— 这就是 HLC 的意义')
})

test('observe：不推进的话慢时钟会永远输（反证）', () => {
  const clock = new HlcClock('b', ZERO_HLC_STATE, () => 100)
  // 不 observe，直接 tick 三次
  const own = [clock.tick(), clock.tick(), clock.tick()]
  const remote = { wall: 9000, counter: 0, dev: 'a' }
  for (const o of own) assert.equal(compareHlc(o, remote) < 0, true, '没 observe ⇒ 永远输')
})

test('observe：同一墙钟同计数 ⇒ counter 取两者较大再 +1', () => {
  const clock = new HlcClock('b', { wall: 5000, counter: 2 }, () => 5000)
  const after = clock.observe({ wall: 5000, counter: 7, dev: 'a' })
  assert.equal(after.wall, 5000)
  assert.equal(after.counter, 8)
})

test('observeAll：只观察最大的那个（逐个 observe 会白涨计数）', () => {
  const clock = new HlcClock('b', ZERO_HLC_STATE, () => 100)
  const after = clock.observeAll([
    { wall: 3000, counter: 0, dev: 'a' },
    { wall: 9000, counter: 0, dev: 'c' },
    { wall: 1000, counter: 0, dev: 'd' },
  ])
  assert.equal(after.wall, 9000)
  assert.equal(after.counter, 1)
})

test('observeAll：空列表不动时钟', () => {
  const clock = new HlcClock('b', { wall: 777, counter: 4 }, () => 100)
  const after = clock.observeAll([])
  assert.equal(after.wall, 777)
  assert.equal(after.counter, 4)
})

test('snapshot：可序列化，重开后接着走（不撞号）', () => {
  const clock = new HlcClock('a', ZERO_HLC_STATE, () => 1000)
  clock.tick()
  clock.tick()
  const saved = clock.snapshot()
  assert.deepEqual(saved, { wall: 1000, counter: 1 })

  // 重启：用同一份状态新建
  const reopened = new HlcClock('a', saved, () => 1000)
  const next = reopened.tick()
  assert.equal(next.wall, 1000)
  assert.equal(next.counter, 2, '同一毫秒重启后必须接着计数，不能回到 0')
})

test('happenedBefore：只判单机先后', () => {
  assert.equal(happenedBefore({ wall: 1, counter: 0, dev: 'a' }, { wall: 2, counter: 0, dev: 'a' }), true)
  assert.equal(happenedBefore({ wall: 2, counter: 0, dev: 'a' }, { wall: 1, counter: 0, dev: 'a' }), false)
})
