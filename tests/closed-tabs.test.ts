import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLOSED_TABS_MAX, closedTabKey, closedTabsOf, dropClosedTab, normalizeClosedTabs, pushClosedTabs, type ClosedTab } from '../src/core/views/closed-tabs.ts'
import { DEFAULT_TAB_BAR, TAB_RAIL_MAX, TAB_RAIL_MIN, normalizeTabBar } from '../src/core/views/tab-bar.ts'

const tab = (id: string, over: Partial<ClosedTab> = {}): ClosedTab => ({
  target: { kind: 'block', id, feed: false }, lib: 'L', title: id, icon: '', index: 0, at: 1, ...over,
})
const ids = (list: readonly ClosedTab[]) => list.map((x) => (x.target.kind === 'block' ? x.target.id : x.target.ref.kind))

test('后关的排在最前；批量关闭按条内从右往左恢复', () => {
  const one = pushClosedTabs([], [tab('a')])
  assert.deepEqual(ids(pushClosedTabs(one, [tab('b'), tab('c')])), ['c', 'b', 'a'])
})

test('同一视图只留最近一次；日记流与单日是两个视图；不同库互不去重', () => {
  const list = pushClosedTabs([tab('a', { title: '旧' }), tab('b')], [tab('a', { title: '新' })])
  assert.deepEqual(list.map((x) => x.title), ['新', 'b'])
  const feed = tab('a', { target: { kind: 'block', id: 'a', feed: true } })
  assert.equal(pushClosedTabs([tab('a')], [feed]).length, 2)
  const both = pushClosedTabs([tab('a')], [tab('a', { lib: 'M' })])
  assert.equal(both.length, 2)
  assert.deepEqual(closedTabsOf(both, 'M').map((x) => x.lib), ['M'])
})

test('名单封顶，恢复后按键摘除', () => {
  const many = pushClosedTabs([], Array.from({ length: CLOSED_TABS_MAX + 5 }, (_, i) => tab(`t${i}`)))
  assert.equal(many.length, CLOSED_TABS_MAX)
  assert.equal(ids(dropClosedTab(many, closedTabKey(many[0]!))).includes(ids(many)[0]!), false)
})

test('落盘归一：坏条目丢弃、好条目逐格保留（往返不变）', () => {
  const good = tab('a', { pinned: true, customTitle: '我的', scroll: { blockId: 'x', delta: -3, top: 40 }, anchorDate: '2026-12-01', index: 2 })
  const surface = tab('s', { target: { kind: 'surface', ref: { kind: 'utility', face: 'settings' } } })
  const raw = JSON.parse(JSON.stringify([good, null, { target: { kind: 'block' } }, { target: { kind: 'surface', ref: { kind: 'utility', face: 'nope' } } }, surface]))
  assert.deepEqual(normalizeClosedTabs(raw), [good, surface])
  assert.deepEqual(normalizeClosedTabs('x'), [])
})

test('没有可见行时的纯像素滚动位置跨重启保留，非法锚点仍丢弃', () => {
  const record = tab('a', { scroll: { blockId: '', delta: 0, top: 32108.5 } })
  assert.deepEqual(normalizeClosedTabs(JSON.parse(JSON.stringify([record]))), [record])
  for (const scroll of [
    { blockId: '', delta: 1, top: 12 }, { blockId: '', delta: 0, top: -1 },
    { blockId: '', delta: 0, top: Infinity }, { blockId: 'b', delta: NaN, top: 20 }, { delta: 0, top: 5 },
  ]) assert.deepEqual(normalizeClosedTabs([{ ...record, scroll }]), [tab('a')])
})

test('页签条摆法归一：缺省顶部，宽度收进上下限', () => {
  assert.deepEqual(normalizeTabBar(undefined), DEFAULT_TAB_BAR)
  assert.equal(normalizeTabBar({ side: 'left', width: 9999 }).width, TAB_RAIL_MAX)
  assert.equal(normalizeTabBar({ width: 1 }).width, TAB_RAIL_MIN)
  assert.equal(normalizeTabBar({ side: 'bottom' }).side, 'top')
})
