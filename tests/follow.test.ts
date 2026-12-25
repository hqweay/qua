import { test } from 'node:test'
import assert from 'node:assert/strict'

const frames: ((t: number) => void)[] = []
let calm = false
Object.assign(globalThis, {
  requestAnimationFrame: (fn: (t: number) => void) => frames.push(fn),
  cancelAnimationFrame: () => { frames.length = 0 },
  matchMedia: () => ({ matches: calm }),
})
const { Follower } = await import('../src/view/follow.ts')

const { HAND_SPRING, ROW_SPRING } = await import('../src/core/infra/spring.ts')

function play(spring = ROW_SPRING): number[] {
  const seen: number[] = []
  const hand = new Follower((x) => seen.push(x), spring)
  hand.jump(0, 0)
  hand.aim(100, 0)
  for (let t = 0; frames.length > 0 && t < 3000; t += 16) frames.shift()!(t)
  return seen
}

test('手停住后：手上的东西追上来、轻轻过冲一下，再稳稳停在指针上', () => {
  calm = false
  const seen = play()
  const peak = Math.max(...seen)
  assert.ok(seen.length > 10, `该分多帧走完，实际 ${seen.length} 帧`)
  assert.ok(peak > 101 && peak < 110, `过冲该看得见又不夸张，实际最远 ${peak}`)
  assert.equal(seen.at(-1), 100)
  assert.equal(frames.length, 0, '停稳后不许继续占帧')
})

test('块用的弹簧更跟手：追上指针的时间不到卡片盒的六成，过冲一样轻', () => {
  calm = false
  const reach = (seen: number[]): number => seen.findIndex((x) => x >= 90)
  const hand = play(HAND_SPRING)
  assert.ok(reach(hand) <= reach(play()) * 0.6, `${reach(hand)} 帧，卡片盒 ${reach(play())} 帧`)
  assert.ok(Math.max(...hand) < 110)
  assert.equal(hand.at(-1), 100)
})

test('系统减弱动态：直接到位，不弹', () => {
  calm = true
  assert.deepEqual(play(), [0, 100])
})
