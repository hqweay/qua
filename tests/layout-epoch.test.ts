/**
 * 布局 epoch 调度：宽度拖动合并成一次落定、高度一帧合并、离屏预量在拖动中暂停。
 * 用假时钟直接验证状态迁移，不依赖浏览器计时器。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  LAYOUT_WIDTH_SETTLE_MS,
  LayoutEpoch,
  type LayoutEpochCallbacks,
  type LayoutEpochClock,
} from '../src/view/editor/layout-epoch.ts'

class FakeClock implements LayoutEpochClock {
  private next = 1
  readonly timers = new Map<number, { fn: () => void; ms: number }>()
  readonly frames = new Map<number, () => void>()
  readonly idles = new Map<number, () => void>()

  setTimeout(fn: () => void, ms: number): number {
    const id = this.next++
    this.timers.set(id, { fn, ms })
    return id
  }
  clearTimeout(id: number): void {
    this.timers.delete(id)
  }
  requestAnimationFrame(fn: () => void): number {
    const id = this.next++
    this.frames.set(id, fn)
    return id
  }
  cancelAnimationFrame(id: number): void {
    this.frames.delete(id)
  }
  requestIdleCallback(fn: () => void): number {
    const id = this.next++
    this.idles.set(id, fn)
    return id
  }
  cancelIdleCallback(id: number): void {
    this.idles.delete(id)
  }
  runTimers(): void {
    const items = [...this.timers.values()]
    this.timers.clear()
    for (const item of items) item.fn()
  }
  runFrames(): void {
    const items = [...this.frames.values()]
    this.frames.clear()
    for (const fn of items) fn()
  }
  runIdles(): void {
    const items = [...this.idles.values()]
    this.idles.clear()
    for (const fn of items) fn()
  }
}

function setup() {
  const active = { value: true }
  const events: string[] = []
  const callbacks: LayoutEpochCallbacks = {
    isActive: () => active.value,
    widthSettled: (w) => events.push(`width:${w}`),
    heightSettled: () => events.push('height'),
    measureOffscreen: () => events.push('offscreen'),
  }
  const clock = new FakeClock()
  const epoch = new LayoutEpoch(callbacks, clock)
  return { active, events, clock, epoch }
}

test('连续宽度变化只排一个落定计时器，用最后一次宽度提交一次', () => {
  const { events, clock, epoch } = setup()
  epoch.noteWidth(100)
  epoch.noteWidth(120)
  epoch.noteWidth(140)
  assert.equal(epoch.isWidthSettling, true)
  assert.equal(clock.timers.size, 1)
  assert.equal([...clock.timers.values()][0]!.ms, LAYOUT_WIDTH_SETTLE_MS)
  clock.runTimers()
  assert.deepEqual(events, ['width:140'])
  assert.equal(epoch.isWidthSettling, false)
})

test('高度一帧合并；宽度拖动中不抢跑，落定后可再调度', () => {
  const { events, clock, epoch } = setup()
  epoch.noteHeight()
  epoch.noteHeight()
  assert.equal(clock.frames.size, 1)
  clock.runFrames()
  assert.deepEqual(events, ['height'])

  epoch.noteWidth(200)
  epoch.noteHeight()
  assert.equal(clock.frames.size, 0)
  clock.runTimers()
  assert.deepEqual(events, ['height', 'width:200'])

  epoch.noteHeight()
  clock.runFrames()
  assert.deepEqual(events, ['height', 'width:200', 'height'])
})

test('离屏预量同一时刻只排一批，宽度拖动中暂停，落定后恢复', () => {
  const { events, clock, epoch } = setup()
  epoch.scheduleOffscreen()
  epoch.scheduleOffscreen()
  assert.equal(clock.idles.size, 1)
  clock.runIdles()
  assert.deepEqual(events, ['offscreen'])

  epoch.noteWidth(300)
  epoch.scheduleOffscreen()
  assert.equal(clock.idles.size, 0, '宽度落定前不得起离屏批次')
  clock.runTimers()
  assert.deepEqual(events, ['offscreen', 'width:300'])

  epoch.scheduleOffscreen()
  assert.equal(clock.idles.size, 1)
  clock.runIdles()
  assert.deepEqual(events, ['offscreen', 'width:300', 'offscreen'])
})

test('非活跃档不排任何工作；落定前失活不提交；cancel 清掉全部待办', () => {
  const { active, events, clock, epoch } = setup()
  active.value = false
  epoch.noteWidth(100)
  epoch.noteHeight()
  epoch.scheduleOffscreen()
  assert.equal(clock.timers.size + clock.frames.size + clock.idles.size, 0)

  active.value = true
  epoch.noteWidth(100)
  active.value = false
  clock.runTimers()
  assert.deepEqual(events, [], '宽度落定前失活 ⇒ 不提交')
  assert.equal(epoch.isWidthSettling, false)

  active.value = true
  epoch.noteWidth(120)
  epoch.noteHeight()
  epoch.scheduleOffscreen()
  assert.ok(clock.timers.size + clock.frames.size + clock.idles.size > 0)
  epoch.cancel()
  assert.equal(clock.timers.size + clock.frames.size + clock.idles.size, 0)
  assert.equal(epoch.isWidthSettling, false)
  clock.runTimers()
  clock.runFrames()
  clock.runIdles()
  assert.deepEqual(events, [])
})
