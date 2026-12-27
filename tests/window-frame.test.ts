/** 浮窗的拖动、改大小、收回屏幕，和「没有退场动画就当场摘」。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clampBox, dragBox, normalizeFrame, restoreFrame, type FrameLimits } from '../src/core/infra/window-frame.ts'
import { dismissFloating } from '../src/ui/overlay/overlay-dismiss.ts'

const L: FrameLimits = { view: { w: 1200, h: 800 }, min: { w: 480, h: 320 } }
const B = { x: 200, y: 150, w: 800, h: 430 }

test('拖动只改位置；拖出屏幕外停在边上', () => {
  assert.deepEqual(dragBox(B, 'move', 30, -20, L), { x: 230, y: 130, w: 800, h: 430 })
  assert.deepEqual(dragBox(B, 'move', 5000, 5000, L), { x: 392, y: 362, w: 800, h: 430 })
})

test('改大小时对边不动；缩到最小就停，不会把窗口推着走', () => {
  assert.deepEqual(dragBox(B, 'se', 50, 40, L), { x: 200, y: 150, w: 850, h: 470 })
  assert.deepEqual(dragBox(B, 'w', 40, 0, L), { x: 240, y: 150, w: 760, h: 430 })
  assert.deepEqual(dragBox(B, 'nw', 900, 900, L), { x: 520, y: 260, w: 480, h: 320 })
  assert.deepEqual(dragBox(B, 'e', 9000, 0, L), { x: 200, y: 150, w: 992, h: 430 })
})

test('换到小屏幕：缩进来并整个看得见', () => {
  assert.deepEqual(clampBox({ x: 1500, y: 900, w: 1400, h: 900 }, L), { x: 8, y: 8, w: 1184, h: 784 })
})

test('记下来的坏值当没有；位置和大小各自成对', () => {
  assert.deepEqual(normalizeFrame({ x: 10, y: 20.4, w: 600 }), { x: 10, y: 20 })
  assert.deepEqual(normalizeFrame({ x: -5, y: 3, w: Number.NaN, h: 9 }), { x: -5, y: 3 })
  assert.deepEqual(normalizeFrame('坏的'), {})
})

test('复习窗恢复：有效位置不动；越界、负位置和超大尺寸居中，纠正后的值再次打开不重写', () => {
  assert.deepEqual(restoreFrame(B, B, L), { box: B, corrected: false })
  for (const f of [{ x: -10, y: 40 }, { x: 900, y: 370 }, { x: 399, y: 100, w: 800, h: 430 }]) {
    const next = restoreFrame(f, B, L)
    assert.deepEqual(next, { box: { x: 200, y: 185, w: 800, h: 430 }, corrected: true })
    assert.deepEqual(restoreFrame(next.box, B, L), { box: next.box, corrected: false })
  }
  assert.deepEqual(restoreFrame({ ...B, w: 3500 }, B, L), { box: { x: 8, y: 185, w: 1184, h: 430 }, corrected: true })
})

const fakeEl = (animations: number) => {
  const el = {
    removed: false,
    ended: null as null | ((e: { target: unknown }) => void),
    style: {} as Record<string, string>,
    classList: { add: () => {} },
    getAnimations: () => Array.from({ length: animations }),
    addEventListener: (_: string, fn: (e: { target: unknown }) => void) => {
      el.ended = fn
    },
    remove: () => {
      el.removed = true
    },
  }
  return el
}

test('没有退场动画：当场摘掉，不等兜底时限', () => {
  const el = fakeEl(0)
  let after = 0
  dismissFloating(el as never, () => after++)
  assert.equal(el.removed, true)
  assert.equal(after, 1)
})

test('有退场动画：播完才摘；里面小动画的结束不算', () => {
  const el = fakeEl(1)
  dismissFloating(el as never)
  el.ended!({ target: {} })
  assert.equal(el.removed, false)
  el.ended!({ target: el })
  assert.equal(el.removed, true)
})
