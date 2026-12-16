/**
 * 顶栏入口拖进侧槽的纯逻辑契约：合法口径、插入位置、移动计划。
 *
 * 计划只读输入、不动列表；摘条（含组空解散）与插入由装配层照计划落地。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  dockKey,
  findDock,
  isMovableBarLeaf,
  locateBarEntry,
  pinSlotInsertIndex,
  planPinToSlot,
  takeBarEntryFromBar,
  type DockEntry,
} from '../src/core/views/dock.ts'

const cmd = (command: string): DockEntry => ({ kind: 'cmd', command })
const shortcut = (block: string): DockEntry => ({ kind: 'shortcut', block })
const derived = (card: 'library' | 'trash'): DockEntry => ({ kind: 'derived', card })
const tray = (id: string, cards: DockEntry[]): DockEntry => ({ kind: 'tray', id, cards })
const bar = (left: DockEntry[], right: DockEntry[] = []) => ({ left, right })

test('顶栏定位：顶层与组内一层都找得到；组内条目报所在成员表与所属组、对齐侧', () => {
  const search = cmd('core.search/open')
  const note = shortcut('b1')
  const group = tray('t1', [search, note])
  const right = cmd('core.journal/today')
  const lists = bar([cmd('core.settings/open'), group], [right])

  const inTray = locateBarEntry(lists, dockKey(search))
  assert.ok(inTray)
  assert.equal(inTray.align, 'left')
  assert.equal(inTray.tray, group, '组内条目要能回指自己的组')
  assert.equal(inTray.list, group.cards)
  assert.equal(inTray.index, 0)

  const top = locateBarEntry(lists, dockKey(right))
  assert.ok(top)
  assert.equal(top.align, 'right')
  assert.equal(top.tray, null)
  assert.equal(top.list, lists.right)
  assert.equal(locateBarEntry(lists, 'cmd:nope'), null)
})

test('顶栏可拖口径：叶子（顶层或组内）可移动；组本身、缺失条目都不可移动', () => {
  const search = cmd('core.search/open')
  const group = tray('t1', [search])
  const lists = bar([cmd('core.settings/open'), group])

  assert.equal(isMovableBarLeaf(lists, 'cmd:core.settings/open'), true)
  assert.equal(isMovableBarLeaf(lists, dockKey(search)), true, '组内叶子也能被拖出')
  assert.equal(isMovableBarLeaf(lists, dockKey(group)), false, '组本身不是叶子')
  assert.equal(isMovableBarLeaf(lists, 'cmd:nope'), false)
})

test('摘顶栏条目：摘出组内一枚不散组；摘光最后一枚连组一起摘；顶层与组本身照摘', () => {
  const a = cmd('core.search/open')
  const b = shortcut('b1')
  const group = tray('t1', [a, b])
  const top = cmd('core.settings/open')
  const lists = bar([top, group])

  assert.equal(takeBarEntryFromBar(lists, dockKey(a)), a)
  assert.deepEqual(group.cards, [b])
  assert.ok(lists.left.includes(group), '组里还有成员时组不散')

  assert.equal(takeBarEntryFromBar(lists, dockKey(b)), b)
  assert.equal(lists.left.includes(group), false, '组空了一起摘')
  assert.equal(group.cards.length, 0)

  assert.equal(takeBarEntryFromBar(lists, dockKey(top)), top)
  assert.deepEqual(lists.left, [])
  assert.equal(takeBarEntryFromBar(lists, 'cmd:nope'), null)

  const g2 = tray('t2', [cmd('x')])
  const lists2 = bar([g2])
  assert.equal(takeBarEntryFromBar(lists2, dockKey(g2)), g2, '重排组本身仍走同一份摘除')
  assert.deepEqual(lists2.left, [])
})

test('插入位置：未指定目标时就放进小卡区（最后一张顶层 cmd/shortcut 之后），不是整槽末尾', () => {
  assert.equal(pinSlotInsertIndex([], null), 0)
  assert.equal(pinSlotInsertIndex([derived('library'), tray('t1', [cmd('x')])], null), 0, '没有小卡就落最前')
  const cards = [cmd('a'), shortcut('b1'), derived('library'), tray('t1', [cmd('x')]), cmd('b'), derived('trash')]
  assert.equal(pinSlotInsertIndex(cards, null), 5, '最后一张小卡在 index 4，后面还有大卡也不去末尾')
  assert.equal(pinSlotInsertIndex(cards, { targetId: null, place: 'end' }), 5)
})

test('插入位置：指定顶层目标就按前/后落；目标不在了或不是顶层卡则回落到小卡区默认位置', () => {
  const a = cmd('a')
  const group = tray('t1', [cmd('inner')])
  const cards = [a, derived('library'), cmd('b'), group]

  assert.equal(pinSlotInsertIndex(cards, { targetId: 'cmd:a', place: 'before' }), 0)
  assert.equal(pinSlotInsertIndex(cards, { targetId: 'cmd:a', place: 'after' }), 1)
  assert.equal(pinSlotInsertIndex(cards, { targetId: 'library', place: 'before' }), 1, '大卡前也能插')
  assert.equal(pinSlotInsertIndex(cards, { targetId: dockKey(group), place: 'after' }), 4, '组卡后也能插')
  assert.equal(
    pinSlotInsertIndex(cards, { targetId: 'cmd:inner', place: 'before' }),
    3,
    '盘内成员不是顶层落点 ⇒ 回落到最后一张顶层小卡之后',
  )
  assert.equal(pinSlotInsertIndex(cards, { targetId: 'cmd:missing', place: 'before' }), 3)
})

test('移动计划：不在顶栏→missing；拖组→not-leaf；槽或槽内盘已有同 key→duplicate（计划不改输入）', () => {
  const group = tray('t1', [cmd('core.search/open')])
  const settings = cmd('core.settings/open')
  const lists = bar([settings, group])

  assert.deepEqual(planPinToSlot(lists, [], 'cmd:missing'), { kind: 'missing' })
  assert.equal(planPinToSlot(lists, [], dockKey(group)).kind, 'not-leaf')

  assert.equal(planPinToSlot(lists, [settings], dockKey(settings)).kind, 'duplicate')
  assert.equal(
    planPinToSlot(lists, [tray('slot-tray', [cmd('core.settings/open')])], dockKey(settings)).kind,
    'duplicate',
    '槽里盘内的同 key 也算已有',
  )
  assert.equal(lists.left.length, 2, '计划只读：不从条里摘走任何东西')
  assert.equal(group.cards.length, 1)
})

test('移动计划：顶层叶子与组内叶子都可落进槽；带落点给插入下标、不带走默认小卡区', () => {
  const settings = cmd('core.settings/open')
  const search = cmd('core.search/open')
  const group = tray('t1', [search])
  const lists = bar([settings, group])
  const slotCards = [derived('library'), cmd('core.journal/prev'), derived('trash')]

  const moved = planPinToSlot(lists, slotCards, dockKey(settings))
  assert.equal(moved.kind, 'move')
  if (moved.kind === 'move') {
    assert.equal(moved.entry, settings)
    assert.equal(moved.index, 2, '最后一张小卡在 index 1 ⇒ 插到 2')
    assert.equal(moved.location.align, 'left')
    assert.equal(moved.location.tray, null)
  }

  const fromTray = planPinToSlot(lists, slotCards, dockKey(search), { targetId: 'library', place: 'before' })
  assert.equal(fromTray.kind, 'move')
  if (fromTray.kind === 'move') {
    assert.equal(fromTray.entry, search)
    assert.equal(fromTray.index, 0)
    assert.equal(fromTray.location.tray, group)
    assert.equal(fromTray.location.list, group.cards)
  }

  assert.equal(findDock(slotCards, dockKey(settings)), null, '计划不改目标槽')
  assert.equal(lists.left.length, 2, '组内移动前组还在顶栏上')
})
