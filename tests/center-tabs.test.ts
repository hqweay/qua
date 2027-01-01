/**
 * 中心页签导航的落点判据：钉住页签不换内容，目标另开/切到已有页签。
 *
 * 断言口径：`centerNavPlan` 的四种组合（块/表面 × 钉住/未钉住）、同一视图身份与
 * 同一落点身份（面也是位置，按身份键比）；装配层 `setActiveId` 只按这一个判据分流。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { centerNavPlan, sameCenterPlace, sameCenterView } from '../src/core/views/tabs.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { journalId, todayISO } from '../src/core/identity/journal.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { deleteCommands } from '../src/app/commands/delete.ts'
import { setupPages } from '../src/app/wiring/pages.ts'
import { closedTabKey, type ClosedTab } from '../src/core/views/closed-tabs.ts'

const block = (activeId: string, feed: boolean, pinned: boolean) => ({ kind: 'block' as const, activeId, feed, pinned })

test('未钉住的块页签：导航仍在当前页签里换内容（维持原有语义）', () => {
  assert.equal(centerNavPlan(block('page-a', false, false), { id: 'page-b', feed: false }), 'current')
  assert.equal(centerNavPlan(block('today', false, false), { id: 'today', feed: true }), 'current')
})

test('钉住的块页签导航到别的块/页面/日记形态：原页签不动，判 fork 另开或切到已有页签', () => {
  assert.equal(centerNavPlan(block('page-a', false, true), { id: 'page-b', feed: false }), 'fork')
  assert.equal(centerNavPlan(block('page-a', false, true), { id: 'page-a-child', feed: false }), 'fork')
  assert.equal(centerNavPlan(block('today', true, true), { id: 'today', feed: false }), 'fork', '日记流 ↔ 单日是两种视图形态')
  assert.equal(centerNavPlan(block('today', false, true), { id: 'today', feed: true }), 'fork')
})

test('钉住的块页签导航到它自己：同块刷新/定位留在原页签，不无谓另开 tab', () => {
  assert.equal(centerNavPlan(block('page-a', false, true), { id: 'page-a', feed: false }), 'current')
  assert.equal(centerNavPlan(block('today', true, true), { id: 'today', feed: true }), 'current')
})

test('面是位置：未钉住的页签从面导航到块仍在当前页签（面进后退栈）；钉住则不换，判 fork', () => {
  assert.equal(centerNavPlan({ kind: 'surface', pinned: false }, { id: 'page-a', feed: false }), 'current')
  assert.equal(centerNavPlan({ kind: 'surface', pinned: true }, { id: 'page-a', feed: false }), 'fork')
})

test('空白页签：没有状态，任何导航目标都原地占这一格（replace）', () => {
  assert.equal(centerNavPlan({ kind: 'blank' }, { id: 'page-a', feed: false }), 'replace')
  assert.equal(centerNavPlan({ kind: 'blank' }, { id: 'today', feed: true }), 'replace')
})

test('同一落点：块按视图身份、面按身份键（面内位置不同仍是同一处）、空白只等于空白', () => {
  assert.equal(sameCenterPlace({ kind: 'block', id: 'a', feed: false }, { kind: 'block', id: 'a', feed: false }), true)
  assert.equal(sameCenterPlace({ kind: 'block', id: 'a', feed: false }, { kind: 'block', id: 'a', feed: true }), false)
  const settings = { kind: 'utility' as const, face: 'settings' as const }
  assert.equal(
    sameCenterPlace(
      { kind: 'surface', ref: settings, state: { kind: 'settings', section: 'theme' } },
      { kind: 'surface', ref: { kind: 'utility', face: 'settings' } },
    ),
    true,
  )
  assert.equal(sameCenterPlace({ kind: 'surface', ref: settings }, { kind: 'surface', ref: { kind: 'utility', face: 'search' } }), false)
  assert.equal(sameCenterPlace({ kind: 'surface', ref: settings }, { kind: 'block', id: 'a', feed: false }), false)
  assert.equal(sameCenterPlace({ kind: 'blank' }, { kind: 'blank' }), true)
  assert.equal(sameCenterPlace({ kind: 'blank' }, { kind: 'surface', ref: settings }), false)
})

test('同一视图身份只看（块 id，日记流形态）：id 相同但 feed 不同不算同一个视图', () => {
  assert.equal(sameCenterView({ id: 'a' }, { id: 'a', feed: false }), true)
  assert.equal(sameCenterView({ id: 'a', feed: true }, { id: 'a' }), false)
  assert.equal(sameCenterView({ id: 'a', feed: true }, { id: 'a', feed: true }), true)
  assert.equal(sameCenterView({ id: 'a' }, { id: 'b' }), false)
})

test('后退跳过唯一已删除目标并清空历史时通知页签观察者', () => {
  const root = { ...mkBlock('root'), id: 'root' }
  const mainEd = {
    doc: { roots: [root] },
    shellCols: [],
    layout: 'column',
    captureViewState: () => ({ scroll: null, sel: null }),
    suspendMirrorVisuals() {},
  }
  let tabsChanged = 0
  const deps = {
    kb: {
      get: (id: string) => id === 'root' ? root : undefined,
      isLoaded: (id: string) => id === 'root' || id === 'deleted',
      pathOf: () => [],
    },
    getWs: () => ({ activeId: 'root', blocks: [root] }),
    getMainEd: () => mainEd,
    getEd: () => mainEd,
    setEd() {},
    onTabsChanged: () => { tabsChanged++ },
    closedTabs: { read: () => [], write() {}, lib: () => 'probe' },
    surfacePlace: { capture: () => undefined, restore() {} },
    loadDocThen() {},
    warmDerived: () => null,
    run() {},
    commandRun() {},
    syncSections() {},
    saveNow() {},
    scheduleSave() {},
    scheduleBadge() {},
    writeProps() {},
    renderDocks() {},
    editorEl: {},
    layers: {},
    uiCtx: () => ({}),
    getApp: () => ({ toast() {}, zoomTo() {}, nameTaken: () => false }),
    getPanels: () => ({}),
    getRegistry: () => ({}),
    getChrome: () => ({}),
    syncCrumbs() {},
    prefs: () => ({}),
    setDockOpen() {},
    ensureDockCard() {},
    openInDock() {},
    openPropertiesDrawer() {},
  } as unknown as Parameters<typeof setupPages>[0]
  const pages = setupPages(deps)
  pages.initTabs()
  pages.nav.back.push({ kind: 'block', id: 'deleted', feed: false })

  const notificationsBefore = tabsChanged
  assert.equal(pages.canGoBack(), true)
  assert.equal(pages.historyGo('back'), false)
  assert.equal(pages.canGoBack(), false)
  assert.equal(tabsChanged, notificationsBefore + 1, '置灰状态订阅者必须收到栈已清空的通知')
})

function deferredTabs(lib?: { kb: MemoryKb; blocks: Block[] }) {
  const root = lib?.blocks[0] ?? { ...mkBlock('root'), id: 'root' }
  const blocks = lib?.blocks ?? [root]
  const ws = { activeId: root.id, blocks }
  const loaded = new Set(['root'])
  const partial = new Set<string>()
  const loads: (() => void)[] = []
  const closed = { entries: [] as ClosedTab[], lib: 'probe', writes: 0 }
  const restored: unknown[] = []
  const zoomed: string[] = []
  const mainEd = {
    doc: { roots: [root] },
    shellCols: [],
    layout: 'column',
    container: { closest: () => null },
    loadPage(doc: { roots: Block[] }) { this.doc = doc },
    setLayout() {},
    restoreViewState(state: unknown) { restored.push(state) },
    captureViewState: () => ({ scroll: null, sel: null }),
    suspendMirrorVisuals() {},
  }
  const deps = {
    kb: lib?.kb ?? {
      get: (id: string) => blocks.find((item) => item.id === id),
      isLoaded: (id: string) => loaded.has(id),
      needsDoc: (id: string) => !loaded.has(id) || partial.has(id),
      pathOf: () => [],
    },
    getWs: () => ws,
    getMainEd: () => mainEd,
    getEd: () => mainEd,
    setEd() {},
    onTabsChanged() {},
    closedTabs: {
      read: () => closed.entries,
      write(next: ClosedTab[]) { closed.entries = next; closed.writes++ },
      lib: () => closed.lib,
    },
    surfacePlace: { capture: () => undefined, restore() {} },
    loadDocThen(_ids: readonly string[], then: () => void) { loads.push(then) },
    warmDerived: () => null,
    run() {},
    commandRun() {},
    syncSections() {},
    saveNow() {},
    scheduleSave() {},
    scheduleBadge() {},
    writeProps() {},
    renderDocks() {},
    editorEl: {},
    layers: {},
    uiCtx: () => ({}),
    getApp: () => ({
      toast() {},
      zoomTo: (id: string, _feed: boolean, _options: unknown, done?: () => void) => { zoomed.push(id); done?.() },
      nameTaken: () => false,
    }),
    getPanels: () => ({ renderMounts() {}, renderDrawer() {} }),
    getRegistry: () => ({}),
    getChrome: () => ({ centerSurfaceEl: { hidden: true } }),
    syncCrumbs() {},
    prefs: () => ({}),
    setDockOpen() {},
    ensureDockCard() {},
    openInDock() {},
    openPropertiesDrawer() {},
  } as unknown as Parameters<typeof setupPages>[0]
  const pages = setupPages(deps)
  pages.initTabs()
  function finishLoad() {
    const done = loads.shift()
    assert.ok(done)
    done()
  }
  return { pages, blocks, loaded, partial, finishLoad, zoomed, loads, closed, restored, deps }
}

test('延迟历史回放遵守导航上下文，失败可重试且删除项跳过', () => {
  const { pages, blocks, loaded, finishLoad, zoomed } = deferredTabs()
  const lazy = { ...mkBlock('lazy'), id: 'lazy' }
  pages.nav.back.push({ kind: 'block', id: 'lazy', feed: false })

  assert.equal(pages.historyGo('back'), true)
  blocks.push(lazy)
  loaded.add('lazy')
  finishLoad()
  assert.deepEqual(zoomed, ['lazy'], '没有新导航时，迟到但仍有效的历史补读应完成回放')

  const retry = { ...mkBlock('retry'), id: 'retry' }
  pages.nav.back.push({ kind: 'block', id: 'retry', feed: false })
  assert.equal(pages.historyGo('back'), true)
  finishLoad()
  assert.deepEqual(zoomed, ['lazy'], '补读失败不能回放不存在的目标')
  assert.equal(pages.canGoBack(), true, '补读失败后历史点必须保留以便重试')
  assert.equal(pages.historyGo('back'), true)
  blocks.push(retry)
  loaded.add('retry')
  finishLoad()
  assert.deepEqual(zoomed, ['lazy', 'retry'], '重试成功后仍应回放目标')

  pages.nav.back.push({ kind: 'block', id: 'lazy', feed: false })
  pages.nav.back.push({ kind: 'block', id: 'deleted-after-load', feed: false })
  assert.equal(pages.historyGo('back'), true)
  loaded.add('deleted-after-load')
  finishLoad()
  assert.deepEqual(zoomed, ['lazy', 'retry', 'lazy'], '已装载但不在森林中的目标应跳过并继续到更早历史')
  assert.equal(pages.canGoBack(), false)

  pages.nav.back.push({ kind: 'block', id: 'lazy-again', feed: false })
  assert.equal(pages.historyGo('back'), true)
  assert.equal(pages.newTab(), true)
  const lazyAgain = { ...mkBlock('lazy-again'), id: 'lazy-again' }
  blocks.splice(2, 1, lazyAgain)
  loaded.add('lazy-again')
  finishLoad()
  assert.deepEqual(zoomed, ['lazy', 'retry', 'lazy'], '旧历史回放不能覆盖用户刚切到的新页签')
})

function testDocument(t: TestContext) {
  const env = globalThis as { document?: unknown }
  if (!env.document) {
    env.document = { body: { dataset: {} } }
    t.after(() => { delete env.document })
  }
}

function reopenFixture(t: TestContext) {
  testDocument(t)
  const f = deferredTabs()
  const entry: ClosedTab = {
    target: { kind: 'block', id: 'lazy', feed: false }, lib: 'probe', title: 'lazy', icon: '', index: 0, at: 1,
    scroll: { blockId: '', delta: 0, top: 123.5 }, customTitle: 'saved', pinned: true,
  }
  f.closed.entries.push(entry)
  function load() {
    f.blocks.push({ ...mkBlock('lazy'), id: 'lazy' })
    f.loaded.add('lazy')
    f.finishLoad()
  }
  return { ...f, entry, load }
}

test('重开补读未果不消费关闭记录，同一条只读一次，重试成功按最新名单摘除原条', (t) => {
  const { pages, entry, closed, loads, finishLoad, load, restored } = reopenFixture(t)
  assert.equal(pages.reopenClosedTab(), true)
  assert.equal(pages.reopenClosedTab(closedTabKey(entry)), true)
  assert.equal(loads.length, 1)
  finishLoad()
  assert.equal(loads.length, 0)
  assert.equal(closed.writes, 0)
  assert.deepEqual(pages.listClosedTabs(), [entry])
  assert.equal(pages.reopenClosedTab(), true)
  const other = { ...entry, lib: 'other' }
  closed.entries.unshift(other)
  load()
  assert.deepEqual(closed.entries, [other])
  assert.equal(closed.writes, 1)
  assert.deepEqual(pages.listTabs().map((x) => x.blockId), ['lazy', 'root'])
  assert.equal(pages.listTabs()[0]!.title, 'saved')
  assert.equal(pages.listTabs()[0]!.pinned, true)
  assert.deepEqual(restored, [{ scroll: entry.scroll, sel: null }])
})

test('大文档首窗刚装入根块时复用在途续读，子树齐备后才重开', (t) => {
  const { pages, entry, closed, blocks, loaded, partial, finishLoad, loads } = reopenFixture(t)
  assert.equal(pages.reopenClosedTab(), true)
  blocks.push({ ...mkBlock('lazy'), id: 'lazy' })
  loaded.add('lazy')
  partial.add('lazy')
  finishLoad()
  assert.equal(loads.length, 1)
  assert.deepEqual(pages.listClosedTabs(), [entry])
  assert.equal(pages.reopenClosedTab(), true)
  assert.equal(loads.length, 1)
  partial.delete('lazy')
  finishLoad()
  assert.deepEqual(closed.entries, [])
  assert.deepEqual(pages.listTabs().map((x) => x.blockId), ['lazy', 'root'])
})

test('补读期间同一视图再次关闭，旧回调不能消费或打开新记录', (t) => {
  const { pages, entry, closed, load } = reopenFixture(t)
  assert.equal(pages.reopenClosedTab(), true)
  const replacement = { ...entry, customTitle: 'new' }
  closed.entries = [replacement]
  load()
  assert.deepEqual(pages.listClosedTabs(), [replacement])
  assert.equal(closed.writes, 0)
  assert.equal(pages.listTabs().length, 1)
})

test('连续重开跳过在途条目，切库后迟到的补读不跨库打开页签', (t) => {
  const { pages, entry, closed, load } = reopenFixture(t)
  closed.entries.push({ ...entry, target: { kind: 'surface', ref: { kind: 'utility', face: 'settings' } } })
  assert.equal(pages.reopenClosedTab(), true)
  assert.equal(pages.reopenClosedTab(), true)
  assert.deepEqual(closed.entries, [entry])
  assert.equal(pages.listTabs().length, 2)
  closed.lib = 'other'
  load()
  assert.deepEqual(closed.entries, [entry])
  assert.equal(pages.listTabs().length, 2)
})

test('暖装时切换到其他页签，取消的重开仍能再试', async (t) => {
  const { pages, entry, closed, load, deps } = reopenFixture(t)
  deps.warmDerived = () => Promise.resolve()
  assert.equal(pages.reopenClosedTab(), true)
  load()
  assert.equal(pages.newTab(), true)
  await Promise.resolve()
  assert.deepEqual(pages.listClosedTabs(), [entry])
  assert.equal(closed.writes, 0)
  deps.warmDerived = () => null
  assert.equal(pages.reopenClosedTab(), true)
  assert.deepEqual(closed.entries, [])
  assert.equal(pages.listTabs().filter((x) => x.blockId === 'lazy').length, 1)
})

function deletionTabs(t: TestContext, names: string[]) {
  testDocument(t)
  const today = todayISO()
  const day = { ...mkBlock('', { props: { _date: today } }), id: journalId(today), children: [mkBlock('')] }
  const blocks = [day, ...names.map((id) => ({
    ...mkBlock('', { props: { _lists: ['page'], _aliases: [id] } }), id,
    children: [{ ...mkBlock(id), id: id + '-child' }],
  }))]
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  const f = deferredTabs({ kb, blocks })
  const { pages, deps } = f
  deps.commandRun = (fn) => {
    const tx = kb.tx(fn)
    store.record(tx.undo, null, 'structural', Date.now())
    return tx
  }
  const d = pages.pageDeps
  const land = (id: string, feed = false) => {
    if (d.setActiveId(id, { feed })) d.loadPage([kb.get(id)!])
  }
  const { deleteBlock } = deleteCommands({
    ...d,
    spliceOut: () => false,
    soleDayOf: () => null,
    confirm: ({ onConfirm }) => onConfirm(),
    refreshList() {}, refreshTitle() {}, toast() {}, saveNow() {},
  }, { removeLibraryItems: (ids) => [...ids], openTodayFeed: () => land(day.id, true), openParent: land })
  const active = () => pages.listTabs().find((tab) => tab.active)!
  return { ...f, day, active, deleteBlock, undo: () => assert.ok(store.undo(null, null)) }
}

for (const existing of [false, true]) {
  test(`主屏删除页，${existing ? '摘掉空壳切到已开邻页' : '在原格装载未开邻页'}，撤销回写后先重开它再恢复更早一页`, async (t) => {
    const { pages, deps, active, deleteBlock, closed, undo } = deletionTabs(t, ['old', 'keep', 'near', 'target'])
    for (const id of ['old', 'keep', 'near', 'target']) {
      pages.openInNewTab(id)
      if (id === 'old' || (id === 'near' && !existing)) pages.closeTab()
    }
    const source = active().id
    assert.equal(deleteBlock('target'), true)
    assert.equal(active().blockId, 'near')
    assert.equal(active().id === source, !existing)
    assert.equal(pages.listTabs().some((tab) => tab.blockId === 'target'), false)
    assert.equal(closed.entries[0]?.title, 'target')
    assert.deepEqual(pages.listClosedTabs().map((e) => e.title), ['old'])
    const history = Promise.withResolvers<boolean>()
    deps.afterHistory = () => history.promise
    assert.equal(pages.reopenClosedTab(), true)
    assert.equal(active().blockId, 'near')
    undo()
    pages.refreshTabs()
    deps.afterHistory = () => null
    history.resolve(true)
    await history.promise
    assert.equal(active().blockId, 'target')
    assert.equal(pages.reopenClosedTab(), true)
    assert.equal(active().blockId, 'old')
    assert.equal(pages.reopenClosedTab(), false)
  })
}

test('已删钉住页的标题和历史随撤销重开回来，不借给接班页', (t) => {
  const { pages, deleteBlock, active, undo } = deletionTabs(t, ['near', 'target'])
  pages.openInNewTab('target')
  pages.renameTab(undefined, 'mine')
  pages.togglePinTab()
  pages.nav.back.push({ kind: 'block', id: 'near-child', feed: false })
  deleteBlock('target')
  assert.equal(active().blockId, 'near')
  assert.equal(active().pinned, false)
  assert.equal(pages.canGoBack(), false)
  assert.equal(pages.listTabs().some((tab) => tab.blockId === 'target'), false)
  undo()
  assert.equal(pages.reopenClosedTab(), true)
  assert.equal(active().title, 'mine')
  assert.equal(active().pinned, true)
  assert.deepEqual(pages.nav.back, [{ kind: 'block', id: 'near-child', feed: false }])
})

test('主屏删除聚焦内容块仍回父，删除最后一页仍回今日，两个原目标分别可重开', (t) => {
  for (const id of ['only-child', 'only']) {
    const { pages, deleteBlock, active, day, undo } = deletionTabs(t, ['only'])
    pages.openInNewTab(id)
    deleteBlock(id)
    assert.equal(active().blockId, id === 'only' ? day.id : 'only')
    assert.equal(active().feed, id === 'only')
    undo()
    assert.equal(pages.reopenClosedTab(), true)
    assert.equal(active().blockId, id)
  }
})

test('未装载的旧落点、日记流的失效锚点和空白页签让位时不记关闭', (t) => {
  testDocument(t)
  const { pages, blocks, loaded, closed } = deferredTabs()
  blocks.length = 0
  loaded.delete('root')
  assert.equal(pages.pageDeps.setActiveId('day', { feed: true }), true)
  loaded.add('day')
  assert.equal(pages.pageDeps.setActiveId('next'), true)
  pages.newTab()
  assert.equal(pages.pageDeps.setActiveId('other'), true)
  assert.equal(closed.writes, 0)
})

function pendingHistory(t: TestContext) {
  const f = reopenFixture(t)
  const prior: ClosedTab = { ...f.entry, target: { kind: 'block', id: 'prior', feed: false }, title: 'prior', at: 0 }
  f.closed.entries.push(prior)
  f.blocks.push({ ...mkBlock('prior'), id: 'prior' })
  f.loaded.add('prior')
  f.loaded.add('lazy')
  const history = Promise.withResolvers<boolean>()
  f.deps.afterHistory = () => history.promise
  const restore = () => f.blocks.push({ ...mkBlock('lazy'), id: 'lazy' })
  const complete = async (ok = true) => {
    f.deps.afterHistory = () => null
    history.resolve(ok)
    await history.promise
  }
  const opened = () => f.pages.listTabs().map((tab) => tab.blockId)
  return { ...f, prior, restore, complete, opened }
}

test('撤销删除后立即重开，回写前不消耗更早的页签，回写后再按关闭顺序选择', async (t) => {
  const { pages, entry, prior, closed, complete, restore, opened } = pendingHistory(t)
  assert.equal(pages.reopenClosedTab(), true)
  assert.deepEqual(opened(), ['root'])
  assert.deepEqual(closed.entries, [entry, prior])
  restore()
  await complete()
  assert.deepEqual(opened(), ['lazy', 'root'])
  assert.deepEqual(closed.entries, [prior])
  assert.equal(pages.reopenClosedTab(), true)
  assert.deepEqual(opened(), ['prior', 'lazy', 'root'])
  assert.equal(pages.reopenClosedTab(), false)
})

test('同一回写期间连续两次重开顺次取两个目标，点名重开不认领同键新记录', async (t) => {
  const f = pendingHistory(t)
  f.pages.reopenClosedTab()
  f.pages.reopenClosedTab()
  f.restore()
  await f.complete()
  assert.deepEqual(f.opened(), ['prior', 'lazy', 'root'])
  assert.deepEqual(f.closed.entries, [])
  const named = pendingHistory(t)
  const miss = t.mock.fn()
  assert.equal(named.pages.reopenClosedTab(closedTabKey(named.entry), miss), true)
  named.restore()
  const replacement = { ...named.entry, title: 'replacement' }
  named.closed.entries = [replacement]
  await named.complete()
  assert.deepEqual(named.opened(), ['root'])
  assert.deepEqual(named.closed.entries, [replacement])
  assert.equal(miss.mock.callCount(), 0)
})

test('重做删除后点名不降级，空名单只在回写完成后反馈一次', async (t) => {
  for (const named of [true, false]) {
    const { pages, entry, closed, complete, restore, opened, blocks } = pendingHistory(t)
    if (!named) closed.entries = [entry]
    restore()
    const miss = t.mock.fn()
    assert.equal(pages.reopenClosedTab(named ? closedTabKey(entry) : undefined, miss), true)
    assert.equal(miss.mock.callCount(), 0)
    blocks.pop()
    await complete()
    assert.deepEqual(opened(), ['root'])
    assert.equal(closed.writes, 0)
    assert.equal(miss.mock.callCount(), 1)
  }
})

test('历史回写失败、切库、换页或原页签已导航时不抢焦点，不报空名单', async (t) => {
  for (const change of ['failed', 'library', 'tab', 'place', 'reset']) {
    const { pages, closed, complete, restore } = pendingHistory(t)
    const miss = t.mock.fn()
    pages.reopenClosedTab(undefined, miss)
    if (change === 'library') closed.lib = 'other'
    if (change === 'tab') pages.newTab()
    if (change === 'place') pages.pageDeps.setActiveId('prior')
    if (change === 'reset') { pages.resetTabs(); pages.initTabs() }
    restore()
    const before = pages.listTabs()
    await complete(change !== 'failed')
    assert.deepEqual(pages.listTabs(), before, change)
    assert.equal(closed.writes, 0, change)
    assert.equal(miss.mock.callCount(), 0, change)
    if (change === 'failed') assert.equal(pages.reopenClosedTab(), true, '失败后可正常重试')
  }
})

test('前进、后退等回写再取栈顶，同批两次不会因第一次导航而丢掉第二次', async (t) => {
  for (const [dir, next] of [['back', 'back'], ['forward', 'forward'], ['back', 'forward']] as const) {
    const { pages, zoomed, complete, restore, deps } = pendingHistory(t)
    const app = deps.getApp()
    deps.getApp = () => ({
      ...app,
      zoomTo: (id, feed, options, done) => {
        pages.pageDeps.setActiveId(id, { feed })
        return app.zoomTo(id, feed, options, done)
      },
    })
    const from = pages.nav[dir]
    from.push({ kind: 'block', id: 'prior', feed: false }, { kind: 'block', id: 'lazy', feed: false })
    assert.equal(pages.historyGo(dir), true)
    assert.equal(pages.historyGo(next), true)
    assert.equal(from.length, 2)
    assert.deepEqual(zoomed, [])
    restore()
    await complete()
    assert.deepEqual(zoomed, ['lazy', dir === next ? 'prior' : 'root'])
    assert.equal(from.length, dir === next ? 0 : 2)
  }
})

test('点名重开只等调用时已有的回写，较晚的历史请求和失败不阻塞重试', async (t) => {
  const { pages, deps, entry, restore, opened, closed } = pendingHistory(t)
  const first = Promise.withResolvers<boolean>()
  const later = Promise.withResolvers<boolean>()
  const miss = t.mock.fn()
  deps.afterHistory = () => first.promise
  assert.equal(pages.reopenClosedTab(closedTabKey(entry), miss), true)
  assert.deepEqual(opened(), ['root'])
  deps.afterHistory = () => later.promise
  restore()
  first.resolve(true)
  await first.promise
  assert.deepEqual(opened(), ['lazy', 'root'], '后发的请求不延长已经接管的导航')
  pages.reopenClosedTab(undefined, miss)
  later.reject(new Error('history unavailable'))
  await later.promise.catch(() => undefined)
  assert.equal(closed.writes, 1)
  assert.equal(miss.mock.callCount(), 0)
  deps.afterHistory = () => null
  assert.equal(pages.reopenClosedTab(), true)
  assert.deepEqual(opened(), ['prior', 'lazy', 'root'])
})

test('回写前切到别处不回放旧后退，副面板后退也等到删除已撤销', async (t) => {
  const f = pendingHistory(t)
  f.pages.nav.back.push({ kind: 'block', id: 'prior', feed: false })
  f.pages.historyGo('back')
  f.pages.newTab()
  await f.complete()
  assert.deepEqual(f.zoomed, [])
  const g = pendingHistory(t)
  const pane = g.pages.splitTabs.restoreSide('prior')!
  const back = g.pages.splitTabs.navOf(pane)!.back
  back.push({ kind: 'block', id: 'lazy', feed: false })
  assert.equal(g.pages.splitTabs.paneHistory(pane, 'back'), true)
  assert.equal(back.length, 1)
  g.restore()
  await g.complete()
  assert.equal(g.pages.splitTabs.blockIdOf(pane), 'lazy')
  assert.equal(back.length, 0)
})
