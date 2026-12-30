/**
 * 中心页签导航的落点判据：钉住页签不换内容，目标另开/切到已有页签。
 *
 * 断言口径：`centerNavPlan` 的四种组合（块/表面 × 钉住/未钉住）、同一视图身份与
 * 同一落点身份（面也是位置，按身份键比）；装配层 `setActiveId` 只按这一个判据分流。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { centerNavPlan, sameCenterPlace, sameCenterView } from '../src/core/views/tabs.ts'
import { mkBlock } from '../src/core/model/model.ts'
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

function deferredTabs() {
  const root = { ...mkBlock('root'), id: 'root' }
  const blocks = [root]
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
    loadPage() {},
    setLayout() {},
    restoreViewState(state: unknown) { restored.push(state) },
    captureViewState: () => ({ scroll: null, sel: null }),
    suspendMirrorVisuals() {},
  }
  const deps = {
    kb: {
      get: (id: string) => blocks.find((item) => item.id === id),
      isLoaded: (id: string) => loaded.has(id),
      needsDoc: (id: string) => !loaded.has(id) || partial.has(id),
      pathOf: () => [],
    },
    getWs: () => ({ activeId: 'root', blocks }),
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

function reopenFixture(t: TestContext) {
  const env = globalThis as { document?: unknown }
  if (!env.document) {
    env.document = { body: { dataset: {} } }
    t.after(() => { delete env.document })
  }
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
