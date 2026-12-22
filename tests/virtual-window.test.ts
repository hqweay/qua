/**
 * 虚拟化窗口覆盖判据：窗口必须盖住视口高度（不是固定行数），且换窗前不把占位露进视口。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RowHeightIndex } from '../src/view/editor/height-index.ts'
import { needsRecenterWindow, windowAroundRow } from '../src/view/editor/virtual-window.ts'

const uniform = (n: number, h = 30): RowHeightIndex => new RowHeightIndex(Array.from({ length: n }, () => h))

test('窗口按视口高度覆盖，短行文档里不只剩 radius 行', () => {
  const idx = uniform(300, 30)
  const viewport = 800
  const radius = 12
  const win = windowAroundRow(idx, 100, { viewport, radius })
  const below = idx.prefix(win.to) - idx.prefix(100)
  assert.ok(below >= viewport, `锚点下方要盖住一屏：${below} < ${viewport}`)
  assert.ok(100 - win.from >= radius, `上方至少 radius 行：${100 - win.from}`)
  assert.ok(win.to - 100 >= radius, `下方至少 radius 行：${win.to - 100}`)
  assert.ok(win.to - win.from < 300, '仍然是窗口而不是全量')
})

test('换窗前下方始终还够一屏：滚到触发点时视口不被占位侵入', () => {
  const idx = uniform(300, 30)
  const viewport = 800
  const opts = { viewport, radius: 12 }
  let win = windowAroundRow(idx, 50, opts)
  let triggered = false
  for (let row = 50; row < 260; row++) {
    if (!needsRecenterWindow(idx, row, win, opts)) continue
    triggered = true
    const below = idx.prefix(win.to) - idx.prefix(row)
    assert.ok(below >= viewport, `触发换窗时下方仍要够一屏：row=${row} below=${below}`)
    win = windowAroundRow(idx, row, opts)
    assert.equal(needsRecenterWindow(idx, row, win, opts), false, `换窗后应落回窗口中部：row=${row}`)
  }
  assert.ok(triggered, '一路下滚必须会触发换窗')
})

test('向上滚只在上方余量接近窗口上沿时换窗，不提前露头占位', () => {
  const idx = uniform(300, 30)
  const opts = { viewport: 800, radius: 12 }
  let win = windowAroundRow(idx, 200, opts)
  let triggered = false
  for (let row = 200; row >= 0; row--) {
    if (!needsRecenterWindow(idx, row, win, opts)) continue
    triggered = true
    assert.ok(row >= win.from, `触发换窗时顶端行仍在窗口内：row=${row} from=${win.from}`)
    win = windowAroundRow(idx, row, opts)
    assert.equal(needsRecenterWindow(idx, row, win, opts), false, `换窗后应落回窗口内：row=${row}`)
  }
  assert.ok(triggered, '一路向上滚必须会触发换窗')
})

test('高行与短行都守住覆盖：高行至少挂 radius 行，短行按高度补齐', () => {
  const tall = uniform(100, 2000)
  const tallWin = windowAroundRow(tall, 50, { viewport: 800, radius: 2 })
  assert.ok(tallWin.from <= 48 && tallWin.to >= 53, `高行仍保留最小半径：${JSON.stringify(tallWin)}`)
  const short = uniform(500, 10)
  const shortWin = windowAroundRow(short, 200, { viewport: 800, radius: 2 })
  assert.ok(shortWin.to - 200 >= 80, `10px 短行要挂够一屏：${shortWin.to - 200}`)
})

test('视口量不到（隐藏面）退回纯行数窗口；文档末尾不因没有下方内容反复要求换窗', () => {
  const idx = uniform(100, 30)
  const hidden = windowAroundRow(idx, 40, { viewport: 0, radius: 5 })
  assert.deepEqual(hidden, { from: 35, to: 46 })
  const tail = windowAroundRow(idx, 99, { viewport: 800, radius: 5 })
  assert.equal(tail.to, 100)
  assert.equal(needsRecenterWindow(idx, 99, tail, { viewport: 800, radius: 5 }), false)
})

test('视口停在一条高行中间：成窗与换窗都要从视口顶算覆盖', () => {
  const rows = Array.from({ length: 100 }, (_, i) => (i === 50 ? 2000 : 30))
  const idx = new RowHeightIndex(rows)
  const opts = { viewport: 800, radius: 12 }
  const win = windowAroundRow(idx, 50, opts)
  assert.equal(needsRecenterWindow(idx, 50, win, opts), false)
  assert.equal(needsRecenterWindow(idx, 50, win, opts, 1500), true)
  const next = windowAroundRow(idx, 50, opts, 1500)
  const below = idx.prefix(next.to) - idx.prefix(50) - 1500
  assert.ok(below >= 800, `换窗后视口下方仍要够一屏：${below} < 800`)
  assert.equal(needsRecenterWindow(idx, 50, next, opts, 1500), false)
})

test('窗口顶端行落在窗口外（占位区）必触发换窗', () => {
  const idx = uniform(100, 30)
  const win = windowAroundRow(idx, 50, { viewport: 800, radius: 5 })
  assert.equal(needsRecenterWindow(idx, win.from - 1, win, { viewport: 800, radius: 5 }), true)
  assert.equal(needsRecenterWindow(idx, win.to, win, { viewport: 800, radius: 5 }), true)
})
