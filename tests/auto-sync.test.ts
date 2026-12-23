/**
 * 自动同步的排期：假时钟走时间，只看「什么时候跑」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAutoSync } from '../src/app/sync/auto-sync.ts'

function rig(over: { pace?: () => { gap: number; pull: number } | null; ok?: () => boolean } = {}) {
  let t = 0
  let touched = -Infinity
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const runs: number[] = []
  const auto = createAutoSync({
    pace: over.pace ?? (() => ({ gap: 20_000, pull: 180_000 })),
    run: async () => {
      runs.push(t)
      return (over.ok?.() ?? true) ? { ok: true } : { ok: false, reason: 'network' }
    },
    idleFor: () => t - touched,
    now: () => t,
    later: (fn, ms) => {
      const id = ++seq
      timers.set(id, { at: t + ms, fn })
      return () => timers.delete(id)
    },
  })
  return {
    auto,
    runs,
    type: () => {
      touched = t
      auto.changed()
    },
    /** 走到 `to`，途中到点的都触发（含它们新排的） */
    go: async (to: number) => {
      for (;;) {
        const next = [...timers].filter(([, x]) => x.at <= to).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        timers.delete(next[0])
        t = Math.max(t, next[1].at)
        next[1].fn()
        await new Promise<void>((r) => setImmediate(r))
      }
      t = to
    },
  }
}

test('写完停一会儿就推；没改动时不跟着推', async () => {
  const r = rig()
  await r.go(60_000)
  r.type()
  await r.go(74_000)
  assert.deepEqual(r.runs, [])
  await r.go(76_000)
  assert.deepEqual(r.runs, [75_000])
  await r.go(200_000)
  assert.equal(r.runs.length, 1, '推完就安静')
})

test('一直在写也不会拖过两分钟太久，但不会打断正在打的字', async () => {
  const r = rig()
  for (let s = 0; s <= 130; s++) {
    await r.go(60_000 + s * 1000)
    r.type()
  }
  assert.equal(r.runs.length, 0, '手没停就不跑')
  await r.go(60_000 + 130_000 + 1_500)
  assert.equal(r.runs.length, 1, '一停手就跑，不再等满十五秒')
})

test('没改动时隔一阵看一次别的设备', async () => {
  const r = rig()
  r.auto.wake()
  await r.go(400_000)
  assert.deepEqual(r.runs, [180_000, 360_000])
})

test('切走窗口：有没推的立刻推，没有就不动', async () => {
  const r = rig()
  await r.go(60_000)
  r.auto.leaving()
  await r.go(61_000)
  assert.equal(r.runs.length, 0)
  r.type()
  await r.go(63_000)
  r.auto.leaving()
  await r.go(63_001)
  assert.equal(r.runs.length, 1)
})

test('失败越等越久，改动不丢；回到前台马上再试', async () => {
  let ok = false
  const r = rig({ ok: () => ok })
  await r.go(60_000)
  r.type()
  await r.go(200_000)
  const gaps = r.runs.slice(1).map((x, i) => x - r.runs[i]!)
  assert.deepEqual(gaps, [30_000, 60_000])
  assert.equal(r.auto.failures(), 3)
  ok = true
  r.auto.wake()
  await r.go(200_001)
  assert.equal(r.auto.failures(), 0)
  assert.equal(r.runs.at(-1), 200_000)
})

test('不能跑的时候不排期；能跑了由 wake 接上', async () => {
  let on = false
  const r = rig({ pace: () => (on ? { gap: 20_000, pull: 180_000 } : null) })
  await r.go(60_000)
  r.type()
  await r.go(300_000)
  assert.equal(r.runs.length, 0)
  on = true
  r.auto.wake()
  await r.go(300_001)
  assert.equal(r.runs.length, 1)
})

test('同步期间写的字留给下一轮', async () => {
  const r = rig()
  await r.go(60_000)
  r.type()
  await r.go(75_000)
  r.type()
  await r.go(120_000)
  assert.equal(r.runs.length, 2)
})
