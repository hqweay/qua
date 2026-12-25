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

function play(): number[] {
  const seen: number[] = []
  const hand = new Follower((x) => seen.push(x))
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

test('系统减弱动态：直接到位，不弹', () => {
  calm = true
  assert.deepEqual(play(), [0, 100])
})
