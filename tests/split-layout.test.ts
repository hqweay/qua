import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSplitLayouts, dropPreview, dropSideAt, equalize, layoutOf, movePane, paneIds, removePane, setRatio, splitPane, swapPanes, pane, type SplitNode } from '../src/core/views/split-layout.ts'

const ok = (n: SplitNode | null): SplitNode => { assert.ok(n); return n }
const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`)
const rect = (n: SplitNode, id: string) => layoutOf(n).panes.find((p) => p.id === id)!

test('左右与上下各切一刀：落在被点的那一侧，各占一半', () => {
  const r = ok(splitPane(pane('main'), 'main', 'left', 'x'))
  assert.deepEqual(paneIds(r), ['x', 'main'])
  assert.deepEqual(rect(r, 'x'), { id: 'x', x: 0, y: 0, w: 0.5, h: 1 })
  const c = ok(splitPane(pane('main'), 'main', 'bottom', 'x'))
  assert.deepEqual(rect(c, 'x'), { id: 'x', x: 0, y: 0.5, w: 1, h: 0.5 })
})

test('同方向连切平分：三列各三分之一；混合方向只在自己那一格里对半', () => {
  const row = ok(splitPane(ok(splitPane(pane('main'), 'main', 'right', 'x')), 'x', 'right', 'y'))
  for (const p of layoutOf(row).panes) near(p.w, 1 / 3)
  const mixed = ok(splitPane(ok(splitPane(pane('main'), 'main', 'right', 'x')), 'x', 'bottom', 'y'))
  assert.deepEqual(rect(mixed, 'main'), { id: 'main', x: 0, y: 0, w: 0.5, h: 1 })
  assert.deepEqual(rect(mixed, 'y'), { id: 'y', x: 0.5, y: 0.5, w: 0.5, h: 0.5 })
})

test('最多三屏；重复与不存在的面板都不切', () => {
  const three = ok(splitPane(ok(splitPane(pane('main'), 'main', 'right', 'x')), 'x', 'bottom', 'y'))
  assert.equal(splitPane(three, 'main', 'left', 'z'), null)
  assert.equal(splitPane(pane('main'), 'nope', 'left', 'z'), null)
  assert.equal(splitPane(ok(splitPane(pane('main'), 'main', 'right', 'x')), 'main', 'left', 'x'), null)
})

test('摘掉一格兄弟顶上；只剩一屏时不许摘空', () => {
  const three = ok(splitPane(ok(splitPane(pane('main'), 'main', 'right', 'x')), 'x', 'bottom', 'y'))
  const two = removePane(three, 'main')
  assert.deepEqual(paneIds(two), ['x', 'y'])
  assert.deepEqual(rect(two, 'x'), { id: 'x', x: 0, y: 0, w: 1, h: 0.5 })
  assert.deepEqual(removePane(pane('main'), 'main'), pane('main'))
})

test('互换只换内容不换几何；挪动不改变面板总数（满三屏也能重排）', () => {
  const three = ok(splitPane(ok(splitPane(pane('main'), 'main', 'right', 'x')), 'x', 'bottom', 'y'))
  assert.deepEqual(rect(swapPanes(three, 'main', 'y'), 'y'), { ...rect(three, 'main'), id: 'y' })
  const moved = ok(movePane(three, 'y', 'main', 'left'))
  assert.deepEqual(paneIds(moved), ['y', 'main', 'x'])
  for (const p of layoutOf(moved).panes) near(p.w, 1 / 3)
  assert.equal(movePane(three, 'x', 'x', 'left'), null)
})

test('拖分隔条只动那一刀，比例夹在上下限内；分隔条知道自己管着哪一段', () => {
  const three = ok(splitPane(ok(splitPane(pane('main'), 'main', 'right', 'x')), 'x', 'bottom', 'y'))
  const inner = layoutOf(three).dividers.find((d) => d.dir === 'col')!
  assert.deepEqual({ path: inner.path, from: inner.from, span: inner.span, length: inner.length }, { path: 'b', from: 0, span: 1, length: 0.5 })
  near(rect(setRatio(three, 'b', 0.3), 'x').h, 0.3)
  near(rect(setRatio(three, 'b', 0.3), 'main').w, 0.5)
  near(rect(setRatio(three, '', 0.99), 'main').w, 0.85)
  near(rect(equalize(setRatio(three, '', 0.3)), 'main').w, 0.5)
})

test('落区：靠边四分之一是那一侧，中间是整屏；预览与切出来的一格同形', () => {
  assert.equal(dropSideAt(0.1, 0.5), 'left')
  assert.equal(dropSideAt(0.95, 0.6), 'right')
  assert.equal(dropSideAt(0.5, 0.05), 'top')
  assert.equal(dropSideAt(0.4, 0.9), 'bottom')
  assert.equal(dropSideAt(0.5, 0.5), 'center')
  const r = ok(splitPane(pane('main'), 'main', 'right', 'x'))
  const { id: _id, ...geometry } = rect(r, 'x')
  assert.deepEqual(dropPreview('right'), geometry)
})

test('重启布局按库隔离，重复目标、缺主屏、超三屏与无效比例不能进编辑器', () => {
  const pair = ok(splitPane(pane('main'), 'main', 'left', 'A'))
  const three = ok(splitPane(pair, 'A', 'bottom', 'B'))
  const saved = normalizeSplitLayouts({
    lib1: pair, lib2: three,
    noMain: { ...pair, b: pane('other') },
    duplicate: { ...pair, b: pane('A') },
    overflow: { ...pair, a: pair, b: { ...pair, a: pane('B'), b: pane('C') } },
    invalid: { ...pair, ratio: Infinity },
    single: pane('main'),
  })
  assert.deepEqual(saved, { lib1: pair, lib2: three })
})
