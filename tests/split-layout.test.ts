import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  appendPane, dropPreview, dropSideAt, equalize, layoutOf, movePane, normalizeSplitLayouts, pane, paneIds,
  removePane, reorderPane, setRatio, splitPane, swapPanes, turnPanePair, type SplitNode,
} from '../src/core/views/split-layout.ts'

const ok = (n: SplitNode | null): SplitNode => { assert.ok(n); return n }
const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`)
const rect = (n: SplitNode, id: string) => layoutOf(n).panes.find((p) => p.id === id)!
const columns = () => ['B', 'C', 'D'].reduce((root, id) => ok(appendPane(root, id)), pane('main'))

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

test('连续往右加四屏等宽，第五屏、重复目标与不存在的落点都不切', () => {
  const four = columns()
  assert.deepEqual(paneIds(four), ['main', 'B', 'C', 'D'])
  for (const p of layoutOf(four).panes) near(p.w, 0.25)
  assert.equal(appendPane(four, 'z'), null)
  assert.equal(appendPane(pane('main'), 'main'), null)
  assert.equal(splitPane(four, 'main', 'left', 'z'), null)
  assert.equal(splitPane(pane('main'), 'nope', 'left', 'z'), null)
  assert.equal(splitPane(ok(splitPane(pane('main'), 'main', 'right', 'x')), 'main', 'left', 'x'), null)
})

test('右端已有上下两格时，新增列仍占满整高', () => {
  const pair = ok(splitPane(pane('main'), 'main', 'right', 'B'))
  const four = ok(appendPane(ok(splitPane(pair, 'B', 'bottom', 'C')), 'D'))
  near(rect(four, 'D').x, 2 / 3)
  near(rect(four, 'D').h, 1)
  near(rect(four, 'C').w, 1 / 3)
  near(rect(four, 'C').y, 0.5)
})

test('收起中列让给右邻，末列让给左邻，依次恢复仍是原顺序和宽度', () => {
  const root = columns()
  const hidden = new Set<string>()
  const visible = () => layoutOf(root, hidden).panes.map(({ id, x, w }) => [id, x, w])
  const full = visible()
  hidden.add('B')
  assert.deepEqual(visible(), [['main', 0, 0.25], ['C', 0.25, 0.5], ['D', 0.75, 0.25]])
  hidden.add('D')
  assert.deepEqual(visible(), [['main', 0, 0.25], ['C', 0.25, 0.75]])
  hidden.add('main')
  assert.deepEqual(visible(), [['C', 0, 1]])
  assert.deepEqual(layoutOf(root, hidden).dividers, [])
  hidden.delete('main')
  hidden.delete('B')
  assert.deepEqual(visible(), [['main', 0, 0.25], ['B', 0.25, 0.25], ['C', 0.5, 0.5]])
  hidden.delete('D')
  assert.deepEqual(visible(), full)
})

test('混排收起主列后，原分隔条仍能拖到指针位置，恢复时保留调过的宽高', () => {
  const pair = ok(splitPane(pane('main'), 'main', 'right', 'B'))
  const three = ok(splitPane(pair, 'B', 'right', 'D'))
  const root = ok(splitPane(three, 'B', 'bottom', 'C'))
  const hidden = new Set(['main'])
  const before = layoutOf(root, hidden)
  assert.equal(before.dividers.length, 2)
  const d = before.dividers.find((cut) => cut.dir === 'row')!
  near(d.x, 2 / 3)
  const wider = setRatio(root, d.path, (0.8 - d.from) / d.span)
  const shown = layoutOf(wider, hidden)
  near(shown.panes[0]!.w, 0.8)
  const horizontal = shown.dividers.find((cut) => cut.dir === 'col')!
  near(horizontal.length, 0.8)
  const taller = setRatio(wider, horizontal.path, (0.7 - horizontal.from) / horizontal.span)
  near(rect(taller, 'C').y, 0.7)
  near(rect(taller, 'main').w, 1 / 3)
  near(rect(taller, 'D').x, 0.8)
})

test('连续拖动整列让沿途可见列依次让位，隐藏槽不动，拖回原处保留手调比例', () => {
  const root = setRatio(columns(), '', 0.6)
  const hidden = new Set(['B'])
  const moved = reorderPane(root, 'D', 'main', hidden)
  assert.deepEqual(paneIds(moved), ['D', 'B', 'main', 'C'])
  assert.deepEqual(layoutOf(moved, hidden).panes.map((p) => p.id), ['D', 'main', 'C'])
  const back = reorderPane(moved, 'D', 'C', hidden)
  assert.deepEqual(layoutOf(back), layoutOf(root))
  assert.deepEqual(paneIds(reorderPane(root, 'D', 'C')), ['main', 'B', 'D', 'C'])
  for (const [from, to] of [['B', 'C'], ['main', 'B'], ['C', 'C'], ['missing', 'main'], ['main', 'missing']] as const) {
    assert.equal(reorderPane(root, from, to, hidden), root)
  }
})

test('两屏切方向默认保持先后并均分，拖动可指定谁在上面或左边', () => {
  const hidden = new Set<string>()
  const row = setRatio(ok(appendPane(pane('main'), 'B')), '', 0.7)
  const below = ok(turnPanePair(row, hidden))
  assert.deepEqual(layoutOf(below).panes, [
    { id: 'main', x: 0, y: 0, w: 1, h: 0.5 },
    { id: 'B', x: 0, y: 0.5, w: 1, h: 0.5 },
  ])
  assert.deepEqual(turnPanePair(row, hidden, 'main'), below)
  const above = ok(turnPanePair(row, hidden, 'B'))
  assert.deepEqual(rect(above, 'B'), { id: 'B', x: 0, y: 0, w: 1, h: 0.5 })
  const left = ok(turnPanePair(below, hidden, 'B'))
  assert.deepEqual(rect(left, 'B'), { id: 'B', x: 0, y: 0, w: 0.5, h: 1 })
  assert.deepEqual(turnPanePair(above, hidden, 'main'), equalize(row))
})

test('隐藏中间和末尾两列时，只翻转两屏共同分隔，恢复隐藏列保留原宽和位置', () => {
  const root = setRatio(setRatio(setRatio(columns(), '', 0.6), 'a', 0.5), 'aa', 0.35)
  const hidden = new Set(['B', 'D'])
  const turned = ok(turnPanePair(root, hidden))
  assert.deepEqual(layoutOf(turned, hidden).panes, [
    { id: 'main', x: 0, y: 0, w: 1, h: 0.5 },
    { id: 'C', x: 0, y: 0.5, w: 1, h: 0.5 },
  ])
  near(rect(turned, 'B').x, 0.21)
  near(rect(turned, 'D').w, 0.4)
  assert.deepEqual(turnPanePair(turned, hidden), root)
})

test('主列隐藏时按可见两屏的方向切换，隐藏列仍让宽给右邻', () => {
  const root = ok(splitPane(ok(appendPane(pane('main'), 'B')), 'B', 'bottom', 'C'))
  const hidden = new Set(['main'])
  const turned = ok(turnPanePair(root, hidden, 'C'))
  assert.deepEqual(layoutOf(turned, hidden).panes, [
    { id: 'C', x: 0, y: 0, w: 0.75, h: 1 },
    { id: 'B', x: 0.75, y: 0, w: 0.25, h: 1 },
  ])
  assert.deepEqual(paneIds(turned), ['main', 'C', 'B'])
  assert.deepEqual(turnPanePair(turned, hidden, 'B'), root)
})

test('只有恰好两屏可见且首屏是可见目标时才可切方向', () => {
  const root = columns()
  for (const hidden of [[], ['B'], ['B', 'C', 'D'], paneIds(root)]) {
    assert.equal(turnPanePair(root, new Set(hidden)), null)
  }
  assert.equal(turnPanePair(root, new Set(['B', 'C']), 'B'), null)
  assert.equal(turnPanePair(root, new Set(['B', 'C']), 'missing'), null)
})

test('摘掉一格兄弟顶上；只剩一屏时不许摘空', () => {
  const three = ok(splitPane(ok(splitPane(pane('main'), 'main', 'right', 'x')), 'x', 'bottom', 'y'))
  const two = removePane(three, 'main')
  assert.deepEqual(paneIds(two), ['x', 'y'])
  assert.deepEqual(rect(two, 'x'), { id: 'x', x: 0, y: 0, w: 1, h: 0.5 })
  assert.deepEqual(removePane(pane('main'), 'main'), pane('main'))
})

test('互换只换内容不换几何，满四屏也能拖到另一侧重排', () => {
  const three = ok(splitPane(ok(splitPane(pane('main'), 'main', 'right', 'x')), 'x', 'bottom', 'y'))
  assert.deepEqual(rect(swapPanes(three, 'main', 'y'), 'y'), { ...rect(three, 'main'), id: 'y' })
  const moved = ok(movePane(three, 'y', 'main', 'left'))
  assert.deepEqual(paneIds(moved), ['y', 'main', 'x'])
  for (const p of layoutOf(moved).panes) near(p.w, 1 / 3)
  assert.equal(movePane(three, 'x', 'x', 'left'), null)
  assert.deepEqual(paneIds(ok(movePane(columns(), 'D', 'main', 'left'))), ['D', 'main', 'B', 'C'])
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

test('重启保留各库已有布局及四屏换位后的比例，拒绝重复、缺主屏、超四屏与无效比例', () => {
  const pair = ok(splitPane(pane('main'), 'main', 'left', 'A'))
  const three = ok(splitPane(pair, 'A', 'bottom', 'B'))
  const four = reorderPane(setRatio(columns(), '', 0.6), 'main', 'D')
  const saved = normalizeSplitLayouts({
    lib1: pair, lib2: three, lib3: four,
    noMain: { ...pair, b: pane('other') },
    duplicate: { ...pair, b: pane('A') },
    overflow: { ...pair, a: three, b: { ...pair, a: pane('C'), b: pane('D') } },
    invalid: { ...pair, ratio: Infinity },
    single: pane('main'),
  })
  assert.deepEqual(saved, { lib1: pair, lib2: three, lib3: four })
})
