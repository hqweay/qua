import { test } from 'node:test'
import assert from 'node:assert/strict'
import { heldAt, thumbSpot } from '../src/view/scroll-thumb.ts'

test('内容放得下就没有滑块', () => {
  assert.equal(thumbSpot(0, 500, 500), null)
  assert.equal(thumbSpot(0, 501, 500), null)
})

test('滚到顶贴顶、滚到底贴底，超长文档也不会细到抓不住', () => {
  const top = thumbSpot(0, 100_000, 600)!
  const end = thumbSpot(99_400, 100_000, 600)!
  assert.equal(top.top, 2)
  assert.equal(Math.round(end.top + end.height), 598)
  assert.ok(top.height >= 24)
})

test('拖到哪就停在哪：位置换成进度再换回来不变', () => {
  for (const at of [0, 0.3, 1]) {
    const s = thumbSpot(0, 5000, 600, at)!
    assert.ok(Math.abs(heldAt(s.top, 600, s.height) - at) < 1e-9)
  }
  assert.equal(heldAt(-50, 600, 80), 0)
  assert.equal(heldAt(9999, 600, 80), 1)
})
