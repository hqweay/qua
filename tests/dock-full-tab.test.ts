/** 整面页签与窄条：一页只放一样东西；没用过的人，界面和原来一模一样。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { dockRailShown, normalizePrefs, DEFAULT_PREFS } from '../src/core/storage/prefs.ts'
import { isCardCollapsed, settleFullTabs, type DockTab } from '../src/core/views/dock.ts'
import { slotTabsModel } from '../src/core/views/slot-tabs.ts'

const tree = { kind: 'derived', card: 'doctree', instance: 'a' } as const
const tab = (over: Partial<DockTab>): DockTab => ({ id: 't', title: '', cards: [tree], solo: null, ...over })

test('旧设置读进来：没有整面页签，窄条不出现，资料库不会自己冒出来', () => {
  const p = normalizePrefs({ dock: { left: { open: true, tabs: [{ id: 'home', title: '', cards: ['belongs'], solo: null }] } } } as never)
  assert.equal(p.dockRail, 'auto')
  assert.equal(dockRailShown(p), false)
  assert.ok(![...p.dock.left.tabs, ...p.dock.right.tabs].some((x) => x.full || x.cards.some((c) => c.kind === 'derived' && c.card === 'doctree')))
})

test('有了整面页签窄条才出现；设置里可以一直开或一直关', () => {
  const p = normalizePrefs({ dock: { left: { open: true, tabs: [{ id: 'home', cards: [] }, { id: 'x', cards: [tree], full: true }] } } } as never)
  assert.equal(p.dock.left.tabs[1]!.full, true)
  assert.equal(dockRailShown(p), true)
  assert.equal(dockRailShown({ ...p, dockRail: 'off' }), false)
  assert.equal(dockRailShown({ ...DEFAULT_PREFS, dockRail: 'on' }), true)
})

test('整面页签的不变量：恰好一张大卡；空了就撤，最后一张退回普通页签', () => {
  const slot = { tabs: [tab({ id: 'home', cards: [] }), tab({ id: 'x', cards: [], full: true })], activeTab: 'x' }
  settleFullTabs(slot)
  assert.deepEqual([slot.tabs.map((x) => x.id), slot.activeTab], [['home'], 'home'])
  const last = { tabs: [tab({ cards: [], full: true })], activeTab: 't' }
  settleFullTabs(last)
  assert.deepEqual([last.tabs.length, last.tabs[0]!.full], [1, undefined])
  const leaf = normalizePrefs({ dock: { left: { tabs: [{ id: 'x', cards: ['cmd:core.page/new'], full: true }] } } } as never)
  assert.equal(leaf.dock.left.tabs[0]!.full, undefined, '小卡撑不满一整面')
})

test('整面页签里的东西不会是收起的；没起名时用它自己的名字', () => {
  const full = tab({ full: true })
  assert.equal(isCardCollapsed({ collapsedCards: { 'doctree@a': true, 't:doctree@a': true } }, full, tree), false)
  const [m] = slotTabsModel([full], 't', undefined, () => '资料库')
  assert.deepEqual([m!.title, m!.full, m!.droppable], ['资料库', true, false])
})
