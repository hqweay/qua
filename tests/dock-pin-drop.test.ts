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
  insertBarEntry,
  isMovableBarLeaf,
  locateBarEntry,
  pinSlotInsertIndex,
  planCardToBar,
  planPinToSlot,
  takeBarEntryFromBar,
  type DockEntry,
  type DockTab,
} from '../src/core/views/dock.ts'
import { resolvePinDropSpot, type PinSpotItem } from '../src/ui/chrome/pin-bar-geometry.ts'

const cmd = (command: string): DockEntry => ({ kind: 'cmd', command })
const shortcut = (block: string): DockEntry => ({ kind: 'shortcut', block })
const derived = (card: 'library' | 'trash'): DockEntry => ({ kind: 'derived', card })
const tray = (id: string, cards: DockEntry[]): DockEntry => ({ kind: 'tray', id, cards })
const bar = (left: DockEntry[], right: DockEntry[] = []) => ({ leftTools: left, rightTools: right })
const tab = (id: string, cards: DockEntry[]): DockTab => ({ id, title: '', cards, solo: null })
const spotItem = (id: string, align: 'left' | 'right', left: number, tray = false): PinSpotItem => ({
  id,
  align,
  tray,
  left,
  right: left + 28,
  top: 0,
  bottom: 28,
})

test('顶栏定位：顶层与组内一层都找得到；组内条目报所在成员表与所属组、对齐侧', () => {
  const search = cmd('core.search/open')
  const note = shortcut('b1')
  const group = tray('t1', [search, note])
  const right = cmd('core.journal/today')
  const lists = bar([cmd('core.settings/open'), group], [right])

  const inTray = locateBarEntry(lists, dockKey(search))
  assert.ok(inTray)
  assert.equal(inTray.align, 'leftTools')
  assert.equal(inTray.tray, group, '组内条目要能回指自己的组')
  assert.equal(inTray.list, group.cards)
  assert.equal(inTray.index, 0)

  const top = locateBarEntry(lists, dockKey(right))
  assert.ok(top)
  assert.equal(top.align, 'rightTools')
  assert.equal(top.tray, null)
  assert.equal(top.list, lists.rightTools)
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
  assert.ok(lists.leftTools.includes(group), '组里还有成员时组不散')

  assert.equal(takeBarEntryFromBar(lists, dockKey(b)), b)
  assert.equal(lists.leftTools.includes(group), false, '组空了一起摘')
  assert.equal(group.cards.length, 0)

  assert.equal(takeBarEntryFromBar(lists, dockKey(top)), top)
  assert.deepEqual(lists.leftTools, [])
  assert.equal(takeBarEntryFromBar(lists, 'cmd:nope'), null)

  const g2 = tray('t2', [cmd('x')])
  const lists2 = bar([g2])
  assert.equal(takeBarEntryFromBar(lists2, dockKey(g2)), g2, '重排组本身仍走同一份摘除')
  assert.deepEqual(lists2.leftTools, [])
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

test('移动计划：不在顶栏→missing；组可整条搬进槽；槽或槽内盘已有同 key→duplicate（计划不改输入）', () => {
  const group = tray('t1', [cmd('core.search/open')])
  const settings = cmd('core.settings/open')
  const lists = bar([settings, group])

  assert.deepEqual(planPinToSlot(lists, [], 'cmd:missing'), { kind: 'missing' })
  const groupPlan = planPinToSlot(lists, [], dockKey(group))
  assert.equal(groupPlan.kind, 'move')
  if (groupPlan.kind === 'move') assert.equal(groupPlan.entry, group)

  assert.equal(planPinToSlot(lists, [settings], dockKey(settings)).kind, 'duplicate')
  assert.equal(
    planPinToSlot(lists, [tray('slot-tray', [cmd('core.settings/open')])], dockKey(settings)).kind,
    'duplicate',
    '槽里盘内的同 key 也算已有',
  )
  assert.equal(lists.leftTools.length, 2, '计划只读：不从条里摘走任何东西')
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
    assert.equal(moved.location.align, 'leftTools')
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
  assert.equal(lists.leftTools.length, 2, '组内移动前组还在顶栏上')
})

/* ---------------- 卡片从槽拖回顶栏（含空段/无图标入口） ---------------- */

test('顶栏几何：左段按 X 判前/后；按钮间隙落下一颗之前；空白带按中点分到左右段', () => {
  const back = spotItem('cmd:back', 'left', 0)
  const fwd = spotItem('cmd:fwd', 'left', 32)
  const gap = { left: 100, right: 300 }
  const items = [fwd, back]

  assert.deepEqual(
    resolvePinDropSpot({ x: 5, y: 10, gap, items }),
    { kind: 'order', align: 'left', targetId: 'cmd:back', place: 'before' },
    '第一颗左按钮左半 ⇒ 落在它前面',
  )
  assert.deepEqual(
    resolvePinDropSpot({ x: 30, y: 10, gap, items }),
    { kind: 'order', align: 'left', targetId: 'cmd:fwd', place: 'before' },
    '两颗按钮之间的间隙（越过前一颗中线）⇒ 落在下一颗前面',
  )
  assert.deepEqual(
    resolvePinDropSpot({ x: 120, y: 10, gap, items }),
    { kind: 'order', align: 'left', targetId: 'cmd:fwd', place: 'after' },
    '空白带左半 ⇒ 左段末尾',
  )
  assert.deepEqual(
    resolvePinDropSpot({ x: 280, y: 10, gap, items }),
    { kind: 'order', align: 'right', targetId: null, place: 'after' },
    '空白带右半且右段无按钮 ⇒ 右段空落点（目标为空，仍可接住）',
  )
})

test('顶栏几何：右段有按钮时按 X 判前后；空段无按钮也能给出左/右段落点；拖组不误入组', () => {
  const left = spotItem('cmd:a', 'left', 0)
  const r1 = spotItem('cmd:r1', 'right', 400)
  const r2 = spotItem('cmd:r2', 'right', 432)
  const gap = { left: 100, right: 396 }

  assert.deepEqual(
    resolvePinDropSpot({ x: 390, y: 10, gap, items: [left, r1, r2] }),
    { kind: 'order', align: 'right', targetId: 'cmd:r1', place: 'before' },
    '右段空隙中靠第一颗左侧 ⇒ before 第一颗',
  )
  assert.deepEqual(
    resolvePinDropSpot({ x: 470, y: 10, gap, items: [left, r1, r2] }),
    { kind: 'order', align: 'right', targetId: 'cmd:r2', place: 'after' },
    '越过最后一颗右按钮 ⇒ after 末尾（线在入口条右缘内，不裁掉）',
  )
  assert.deepEqual(
    resolvePinDropSpot({ x: 20, y: 10, gap, items: [r1] }),
    { kind: 'order', align: 'left', targetId: null, place: 'after' },
    '左段空 ⇒ 目标为空、落点仍在左段',
  )
  assert.deepEqual(
    resolvePinDropSpot({ x: 5, y: 10, gap: { left: 0, right: 100 }, items: [] }),
    { kind: 'order', align: 'left', targetId: null, place: 'after' },
    '顶栏空态（零按钮）也能按空白带分左右段并接住',
  )
  assert.deepEqual(
    resolvePinDropSpot({ x: 95, y: 10, gap: { left: 0, right: 100 }, items: [] }),
    { kind: 'order', align: 'right', targetId: null, place: 'after' },
    '顶栏空态右半 ⇒ 右段空落点',
  )

  const group = spotItem('tray:t1', 'left', 0, true)
  assert.deepEqual(
    resolvePinDropSpot({ x: 10, y: 10, gap, items: [group], draggedKind: 'shortcut' }),
    { kind: 'into', trayId: 'tray:t1' },
    '悬停在组上且拖的是叶子 ⇒ 进组',
  )
  assert.equal(
    resolvePinDropSpot({ x: 10, y: 10, gap, items: [group], draggedKind: 'tray' }).kind,
    'order',
    '拖组本身不落进另一个组（仍按段排序）',
  )
})

test('拖回顶栏：插入落点支持空条/空段/前/后/进组；目标无效或非叶子不插', () => {
  const a = cmd('a')
  const b = cmd('b')
  const empty = bar([], [])
  assert.equal(insertBarEntry(empty, a, { kind: 'order', align: 'leftTools', targetId: null, place: 'after' }), true)
  assert.deepEqual(empty.leftTools, [a], '空顶栏也能接住第一颗')
  assert.deepEqual(empty.rightTools, [])

  const lists = bar([b], [])
  assert.equal(insertBarEntry(lists, a, { kind: 'order', align: 'leftTools', targetId: dockKey(b), place: 'before' }), true)
  assert.deepEqual(lists.leftTools, [a, b], '同区指定目标落在它前面')
  lists.leftTools.splice(lists.leftTools.indexOf(a), 1)
  assert.equal(insertBarEntry(lists, a, { kind: 'order', align: 'rightTools', targetId: null, place: 'after' }), true)
  assert.deepEqual(lists.leftTools, [b], '落到顶部右侧区 ⇒ 写进 rightTools 列表，不碰左区')
  assert.deepEqual(lists.rightTools, [a], '右区列表顺序按插入位保持')

  const trayEntry = tray('t1', [cmd('x')])
  const withTray = bar([trayEntry])
  assert.equal(insertBarEntry(withTray, b, { kind: 'into', trayId: dockKey(trayEntry) }), true)
  assert.deepEqual(trayEntry.cards, [cmd('x'), b], '进组追加到组末')
  assert.equal(insertBarEntry(withTray, a, { kind: 'into', trayId: 'tray:gone' }), false, '目标组不在则不收')
  assert.equal(insertBarEntry(withTray, tray('t2', []), { kind: 'into', trayId: dockKey(trayEntry) }), false, '组不入组')
  assert.deepEqual(withTray.leftTools, [trayEntry], '被拒的落点不改列表')
})

test('槽卡片拖回顶栏计划：叶子与整组都可移回并保留形状；已存在给 duplicate；非入口/坏载荷安全', () => {
  const plainShortcut = { kind: 'shortcut' as const, block: 'plain-no-icon' }
  const withArgs = { kind: 'cmd' as const, command: 'core.automation/run', args: { automationId: 'a1' } }
  const tabs = {
    left: [tab('home', [plainShortcut, withArgs])],
    right: [tab('home', [derived('trash')])],
  }
  const lists = bar([cmd('back')], [])

  const shortcutPlan = planCardToBar(lists, tabs, `left:home:${dockKey(plainShortcut)}`, {
    kind: 'order',
    align: 'rightTools',
    targetId: null,
    place: 'after',
  })
  assert.equal(shortcutPlan.kind, 'move')
  if (shortcutPlan.kind === 'move') {
    assert.equal(shortcutPlan.entry, plainShortcut)
    assert.equal(shortcutPlan.tab.id, 'home')
    assert.deepEqual(shortcutPlan.found, { list: tabs.left[0]!.cards, index: 0 })
    shortcutPlan.found.list.splice(shortcutPlan.found.index, 1)
    insertBarEntry(lists, shortcutPlan.entry, shortcutPlan.spot)
  }
  assert.deepEqual(tabs.left[0]!.cards, [withArgs], '移走的卡片从槽里摘掉，其余不丢')
  assert.deepEqual(lists.rightTools, [plainShortcut], '无显式图标的卡片也能从槽移回顶栏右段，种类不变成别的')
  assert.equal(lists.leftTools[0]!.kind, 'cmd', '顶栏原有入口不动')

  const cmdPlan = planCardToBar(lists, tabs, `left:home:${dockKey(withArgs)}`, {
    kind: 'order',
    align: 'leftTools',
    targetId: 'cmd:back',
    place: 'after',
  })
  assert.equal(cmdPlan.kind, 'move')
  if (cmdPlan.kind === 'move') {
    assert.deepEqual(cmdPlan.entry, withArgs, '带参数命令入口原样回顶栏')
    assert.deepEqual(cmdPlan.tab.cards, [withArgs], '计划只读：执行前不摘槽')
  }

  const dup = planCardToBar(bar([tray('t1', [plainShortcut])]), tabs, `right:home:shortcut:plain-no-icon`)
  assert.equal(dup.kind, 'missing', '源槽没有该键时不猜')
  const dup2 = planCardToBar(bar([tray('t1', [plainShortcut])]), {
    left: tabs.left,
    right: [tab('home', [plainShortcut, derived('trash')])],
  }, `right:home:${dockKey(plainShortcut)}`)
  assert.equal(dup2.kind, 'duplicate', '顶栏组内已有同 key ⇒ 留在槽里并给提示，不重复')
  if (dup2.kind === 'duplicate') assert.equal(dup2.key, dockKey(plainShortcut))

  const nonLeaf = planCardToBar(lists, tabs, 'right:home:trash')
  assert.equal(nonLeaf.kind, 'not-leaf', '派生卡不是入口条目，不入顶栏')
  const barLists = bar([cmd('back')])
  const slotTray = tray('slot-tray', [cmd('x')])
  const trayTabs = { left: [tab('home', [slotTray])], right: [] }
  const trayPlan = planCardToBar(barLists, trayTabs, `left:home:${dockKey(slotTray)}`, {
    kind: 'order', align: 'rightTools', targetId: null, place: 'after',
  })
  assert.equal(trayPlan.kind, 'move', '整条收纳盘可直接搬成顶栏组')
  if (trayPlan.kind === 'move') {
    assert.equal(trayPlan.entry, slotTray)
    trayPlan.found.list.splice(trayPlan.found.index, 1)
    assert.equal(insertBarEntry(barLists, trayPlan.entry, trayPlan.spot), true)
    assert.deepEqual(barLists.rightTools, [slotTray], '组原样落到顶栏右侧，成员不拆')
  }
  assert.equal(
    planCardToBar(barLists, trayTabs, `left:home:${dockKey(slotTray)}`, { kind: 'into', trayId: 'tray:back' }).kind,
    'missing',
    '组不能塞进另一个组',
  )
  assert.equal(planCardToBar(lists, tabs, 'nonsense').kind, 'invalid')
  assert.equal(planCardToBar(lists, tabs, 'left:home:cmd:missing').kind, 'missing')
  assert.equal(
    planCardToBar(lists, tabs, `left:home:${dockKey(plainShortcut)}`, { kind: 'into', trayId: 'tray:gone' }).kind,
    'missing',
    '进组目标不在时不先摘槽',
  )
  const missingTab = planCardToBar(lists, tabs, `left:other:${dockKey(plainShortcut)}`)
  assert.equal(missingTab.kind, 'missing')
})
