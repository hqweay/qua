/** 整面页签与窄条：一页只放一样东西；没用过的人，界面和原来一模一样。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { dockRailShown, normalizePrefs, DEFAULT_PREFS } from '../src/core/storage/prefs.ts'
import { isCardCollapsed, settleFullTabs, type DockTab } from '../src/core/views/dock.ts'
import { slotTabsModel } from '../src/core/views/slot-tabs.ts'

const tree = { kind: 'derived', card: 'longlib', instance: 'a' } as const
const tab = (over: Partial<DockTab>): DockTab => ({ id: 't', title: '', cards: [tree], solo: null, ...over })

test('旧设置读进来：没有整面页签，窄条不出现，资料库不会自己冒出来', () => {
  const p = normalizePrefs({ dock: { left: { open: true, tabs: [{ id: 'home', title: '', cards: ['belongs'], solo: null }] } } } as never)
  assert.equal(p.dockRail, 'auto')
  assert.equal(dockRailShown(p), false)
  assert.ok(![...p.dock.left.tabs, ...p.dock.right.tabs].some((x) => x.full || x.cards.some((c) => c.kind === 'derived' && c.card === 'longlib')))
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
  assert.equal(isCardCollapsed({ collapsedCards: { 'longlib@a': true, 't:longlib@a': true } }, full, tree), false)
  const [m] = slotTabsModel([full], 't', undefined, () => '资料库')
  assert.deepEqual([m!.title, m!.full, m!.droppable], ['资料库', true, false])
})

test('退役的资料库目录：仅移除旧面板及旧命令，保留其它页签/卡片和库内折叠偏好', () => {
  const old = { kind: 'derived', card: 'doctree', instance: 'retired' }
  const oldCommand = 'core.doctree/show'
  const search = { kind: 'utility', face: 'search', instance: 's' }
  const p = normalizePrefs({
    dock: {
      seededDefaults: 4,
      left: {
        open: true, activeTab: 'old', tabs: [
          { id: 'before', cards: [search, old, { kind: 'cmd', command: oldCommand }, 'doctree', 'cmd:core.doctree/collect'], solo: 'doctree@retired' },
          { id: 'old', cards: [old], full: true },
          { id: 'new', cards: [{ kind: 'derived', card: 'longlib' }], full: true },
        ],
      },
      right: { open: true, activeTab: 'right', tabs: [{ id: 'right', cards: ['belongs', 'library'] }] },
      topbar: { leftTools: ['cmd:' + oldCommand, 'cmd:core.longlib/open'], middleTools: [], rightTools: [] },
    },
    keys: { [oldCommand + '|null']: 'Ctrl+9', 'core.search/open|null': 'Ctrl+K' },
    libraryKeys: { 'core.doctree/collect|null': 'Ctrl+3', 'core.longlib/open|null': 'Ctrl+2' },
    recentCommands: [oldCommand, 'core.longlib/open'],
    palettePins: [oldCommand, 'core.longlib/open'],
    slashPins: ['core.doctree/collect', 'core.page/new'],
    docTreeOpen: { 'shared-library-entry': true, 'old-entry': true },
    docTreeRecent: ['old-page'],
  } as never)
  assert.deepEqual(p.dock.left.tabs.map(t => t.id), ['before', 'new'])
  assert.equal(p.dock.left.activeTab, 'new')
  assert.deepEqual(p.dock.left.tabs[0]!.cards, [search])
  assert.equal(p.dock.left.tabs[0]!.solo, null)
  assert.deepEqual(p.dock.left.tabs[1]!.cards, [{ kind: 'derived', card: 'longlib' }])
  assert.deepEqual(p.dock.right.tabs[0]!.cards, [{ kind: 'derived', card: 'belongs' }, { kind: 'derived', card: 'library' }])
  assert.deepEqual(p.dock.topbar.leftTools, [{ kind: 'cmd', command: 'core.longlib/open' }])
  assert.deepEqual(p.keys, { 'core.search/open|null': 'Ctrl+K' })
  assert.deepEqual(p.libraryKeys, { 'core.longlib/open|null': 'Ctrl+2' })
  assert.deepEqual(p.recentCommands, ['core.longlib/open'])
  assert.deepEqual(p.palettePins, ['core.longlib/open'])
  assert.deepEqual(p.slashPins, ['core.page/new'])
  assert.deepEqual(p.docTreeOpen, { 'shared-library-entry': true, 'old-entry': true })
  assert.deepEqual(p.docTreeRecent, ['old-page'])
  assert.deepEqual(normalizePrefs(p), p, '重复读入幂等')
  const last = normalizePrefs({ dock: { seededDefaults: 4, left: { activeTab: 'old', tabs: [{ id: 'old', full: true, cards: [old] }] } } } as never)
  assert.equal(last.dock.left.tabs.length, 1)
  assert.equal(last.dock.left.tabs[0]!.full, undefined)
  assert.deepEqual(last.dock.left.tabs[0]!.cards, [])
})
