import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import * as core from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { createDerivedRowStream } from '../src/app/boot/derived-stream.ts'
import { ViewSelection } from '../src/ui/query/view-selection.ts'
import * as grouping from '../src/ui/views/grouping.ts'

class Element {
  isConnected = true
  children: Element[] = []
  classList = { add() {}, remove() {}, toggle() {} }
  dataset: Record<string, string> = {}
  textContent = ''
  click?: () => void
  addEventListener(name: string, fn: () => void) { if (name === 'click') this.click = fn }
  appendChild(child: Element) { this.children.push(child) }
  append(child: Element) { this.appendChild(child) }
  replaceChildren() { this.children = [] }
  setAttribute() {}
  toggleAttribute() {}
}

class DelayedSql {
  disposed = false
  state: (s: { pending: boolean; count: string | null }) => void
  constructor(opts: { onState: DelayedSql['state'] }) { this.state = opts.onState }
  update() { this.state({ pending: true, count: null }) }
  reply() { if (!this.disposed) this.state({ pending: false, count: '79' }) }
  dispose() { this.disposed = true }
}

// 只替换渲染依赖。真实宿主的方法、窗口、求值器和分页流在 Node 内跑，不挂编辑器。
function loadSurface(path: string, name: string) {
  const source = readFileSync(new URL('../src/ui/' + path, import.meta.url), 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports: Record<string, { prototype: object }> = {}
  const imports: Record<string, unknown> = {
    '../../core/index.ts': core,
    '../../core/infra/msg.ts': { t: (id: string, args?: { count: string }) => id.startsWith('ui.view.') && args?.count !== undefined ? String(args.count) : id },
    './sql-query-body.ts': { SqlQueryBody: DelayedSql },
    './grouping.ts': grouping,
    '../views/view-grouped.ts': { ViewGrouped: class { root = new Element(); render() {} dispose() {} } },
    '../views/view-axes.ts': { ViewAxesPanel: class { root = new Element(); render() {} } },
  }
  compileFunction(js, ['exports', 'require', 'document'])(
    exports, (id: string) => imports[id] ?? {}, { createElement: () => new Element() },
  )
  return exports[name]!.prototype
}

const queryPrototype = loadSurface('query/query-view.ts', 'ViewHost')
const cardsPrototype = loadSurface('views/view-cards.ts', 'ViewCards')

test('网格卡片只默认折页面和标签，首次长出子块也折，手动展开跨编辑保存', () => {
  const cards = Object.create(cardsPrototype)
  const parent = core.mkBlock('简介', { props: { _lists: ['page'] } })
  const store = new BlockStore([parent])
  Object.assign(cards, {
    root: { dataset: { layout: 'grid' } },
    deps: { store, view: () => null, records: () => [{ block: parent }] },
    folds: new Map(), treeFolds: new Map(),
    render() {}, repaintCard() {}, refreshRowFields() {},
  })
  cards.afterEdit(parent.id)
  assert.deepEqual(cards.treeFoldOf(parent), {})
  parent.children.push(core.mkBlock('子行'))
  assert.equal(cards.anyExpanded(), false)
  cards.root.dataset.layout = 'rows'
  assert.equal(cards.anyExpanded(), false, '横式组内与独立网格共用默认折态')
  cards.root.dataset.layout = 'columns'
  assert.equal(cards.anyExpanded(), true, '看板不受网格的默认值影响')
  cards.root.dataset.layout = 'grid'
  for (const lists of [['page'], ['tag'], ['page', 'tag'], ['doc'], []]) {
    const row = core.mkBlock('正文', { props: { _lists: lists, _aliases: ['标题'], _display: 'text', _tags: ['分类'] } })
    row.children.push(core.mkBlock('子行'))
    assert.equal(cards.treeFoldOf(row)[row.id] === true, lists.includes('page') || lists.includes('tag'))
  }
  cards.toggleFold(parent.id, parent.id)
  cards.afterEdit(parent.id)
  assert.equal(cards.anyExpanded(), true)
  cards.toggleAll()
  assert.equal(cards.anyExpanded(), false)
  cards.toggleAll()
  assert.equal(cards.anyExpanded(), true)
  cards.toggleFold(parent.id, parent.id)
  cards.unfoldEverywhere(parent.id)
  assert.equal(cards.anyExpanded(), true, '拖入的孩子立即可见')
})

test('卡片翻页只插新卡，原节点与编辑岛保留，有图记录可插到旧卡之前', () => {
  const cards = Object.create(cardsPrototype)
  const view = { kind: 'cards', id: 'cards' }
  const blocks = [core.mkBlock('A'), core.mkBlock('B'), core.mkBlock('C')]
  const store = new BlockStore(blocks)
  const records = blocks.map((block) => ({ block }))
  const tile = (r: typeof records[number]) => ({ dataset: { blockId: r.block.id }, classList: { contains: () => true } })
  const a = tile(records[0]!)
  const b = tile(records[1]!)
  const children = [a, b]
  const refreshed: string[] = []
  Object.assign(cards, {
    deps: { store, view: () => view, records: () => records },
    root: {
      dataset: { layout: 'grid' }, children,
      get childElementCount() { return children.length },
      insertBefore(el: typeof a, at: typeof a | null) { children.splice(at ? children.indexOf(at) : children.length, 0, el) },
    },
    gridRevision: store.revision, skeletonSig: 'grid', card: tile,
    refreshRowFields(xs: typeof blocks) { refreshed.push(...xs.map((x) => x.id)) },
    coverRefOf(r: typeof records[number]) { return r === records[2] ? 'cover' : '' },
  })
  cards.shapeSig = `${cards.faceKeyOf(view, true)}|${cards.skeletonSig}`
  cards.render()
  assert.deepEqual(refreshed, [blocks[2]!.id])
  assert.equal(children[0]!.dataset.blockId, blocks[2]!.id)
  assert.equal(children[1], a)
  assert.equal(children[2], b)
  records.push({ block: core.mkBlock('D') })
  assert.equal(cards.appendGrid({ ...view, cards: { columns: 4 } }), false, '卡面改变不能复用')
  cards.gridRevision--
  assert.equal(cards.appendGrid(view), false, '未同步的块修订必须重画')
  cards.gridRevision++
  ;[records[0], records[1]] = [records[1]!, records[0]!]
  assert.equal(cards.appendGrid(view), false, '旧卡换序不走追加')
})

test('多值分组按每组自己的节点排序，编辑第二份结束后两份都恢复读态', () => {
  const cards = Object.create(cardsPrototype)
  const view = { kind: 'cards', groupBy: '_tags', cards: { groupDirection: 'horizontal' } }
  const block = core.mkBlock('A')
  const a = { block }
  const b = { block: core.mkBlock('B') }
  const c = { block: core.mkBlock('C') }
  const refreshed: string[] = []
  const tile = (r: typeof a, group: string) => ({
    dataset: { blockId: r.block.id },
    replaceWith() { refreshed.push(group) },
  })
  const a1 = tile(a, 'one')
  const a2 = tile(a, 'two')
  const list = (items: typeof a1[]) => ({
    querySelectorAll: () => items,
    appendChild(el: typeof a1) { items.splice(items.indexOf(el), 1); items.push(el) },
  })
  const one = [a1, tile(b, 'one')]
  const two = [a2, tile(c, 'two')]
  const groups = [{ records: [b, a] }, { records: [c, a] }]
  Object.assign(cards, {
    deps: { store: new BlockStore([a.block, b.block, c.block]), view: () => view, records: () => [a, b, c] },
    root: { querySelectorAll: () => [list(one), list(two)] },
    folds: new Map(), treeFolds: new Map(), valueGroups: () => groups,
    cardNodes: () => [a1, a2], refreshRowFields() {}, discardCardBodies() {}, card() {},
    coverRefOf: () => '',
  })
  cards.skeletonSig = cards.skeletonOf(view, groups)
  assert.equal(cards.reorderInPlace(view, groups), true)
  assert.equal(one[1], a1)
  assert.equal(two[1], a2)
  cards.afterEdit(block.id)
  assert.deepEqual(refreshed, ['one', 'two'])
})

test('卡片连选跟随当前网格与分组，重复块只选一次，筛选和切换不沿用旧目标', () => {
  const cards = Object.create(cardsPrototype)
  const host = Object.create(queryPrototype)
  const selection = new ViewSelection(() => {})
  const records = ['B', 'D', 'A', 'C'].map((title, i) => ({
    block: { id: title }, title, values: { _tags: [['x'], ['y'], ['x'], ['x', 'y']][i] },
  }))
  const nodes: Element[] = []
  let view: core.ViewConfig = { id: 'cards', kind: 'cards' }
  Object.assign(cards, {
    deps: { view: () => view, records: () => records, choices: () => [] },
    root: new Element(), cardNodes: () => nodes, coverRefOf: () => '',
    card(row: typeof records[number]) {
      const el = new Element()
      el.dataset.blockId = row.block.id
      nodes.push(el)
      return el
    },
  })
  Object.assign(host, { cards, selection, defaultView: () => view, records: () => records })
  const render = () => {
    nodes.length = 0
    cards.root.replaceChildren()
    if (view.groupBy) cards.renderColumns(view, cards.valueGroups(view))
    else cards.renderGrid(view)
    host.reconcileSelection()
    return host.selectionOrder()
  }
  assert.deepEqual(render(), ['B', 'D', 'A', 'C'])
  selection.pick('B', false, host.selectionOrder())
  view = { ...view, sort: [{ by: 'title', dir: 'asc' }] }
  selection.pick('C', true, render())
  assert.deepEqual(selection.idsNow(), ['B', 'C'], '重排后从原锚点按显示顺序扩选')
  view = { ...view, groupBy: '_tags', groupOrder: ['y', 'x'] }
  const order = render()
  assert.deepEqual(nodes.map(el => el.dataset.blockId), ['C', 'D', 'A', 'B', 'C'])
  assert.deepEqual(order, ['C', 'D', 'A', 'B'])
  selection.selectAll(order)
  records.splice(1, 1)
  assert.deepEqual(render(), ['C', 'A', 'B'])
  assert.deepEqual(selection.idsNow(), ['C', 'A', 'B'])
  view = { id: 'table', kind: 'table' }
  host.table = { selectionOrder: () => ['B', 'A', 'C'] }
  assert.deepEqual(host.selectionOrder(), ['B', 'A', 'C'])
})

test('子块筛选只判本容器，改值、同数换行、零命中和撤销同步更新隐藏数', () => {
  const root = core.mkBlock('root')
  const a = core.mkBlock('A', { props: { stage: 'open' } })
  const b = core.mkBlock('B', { props: { stage: 'done' } })
  root.children = [a, b]
  const stage = core.mkPropDef('阶段', 'text', {}, 'stage')
  const store = new BlockStore([root, stage, ...Array.from({ length: 100 }, () => core.mkBlock('其他'))])
  const kb = new MemoryKb(store)
  const matchIds = kb.matchIds.bind(kb)
  let calls = 0
  kb.query = () => assert.fail('子块掩码不应查全库')
  kb.matchIds = (spec, ids, opts) => {
    const input = [...ids]
    assert.deepEqual(input, [a.id, b.id])
    calls++
    return matchIds(spec, input, opts)
  }
  const src = { kind: 'children', blockId: root.id }
  const view = { kind: 'cards', filter: { prop: { id: 'stage', eq: 'open' } } }
  const host = Object.assign(Object.create(queryPrototype, { source: { value: src }, view: { value: view } }), {
    deps: { kb, store }, els: { count: new Element(), hiddenNote: new Element() }, maskIds: null,
  })
  host.paintMask(src, { kind: 'cards' })
  assert.equal(host.els.count.textContent, '2')
  assert.equal(host.maskIds, null)
  assert.equal(calls, 0)
  const check = (ids: string[]) => {
    const changed = host.paintMask(src, view)
    assert.deepEqual([...host.maskIds], ids)
    assert.equal(host.els.hiddenNote.textContent, String(2 - ids.length))
    return changed
  }
  check([a.id])
  assert.equal(check([a.id]), false)
  kb.tx(tx => { tx.setProp(a.id, 'stage', 'done'); tx.setProp(b.id, 'stage', 'open') })
  assert.equal(check([b.id]), true)
  const change = kb.tx(tx => tx.setProp(b.id, 'stage', 'done'))
  store.record(change.undo, null, 'other', Date.now())
  assert.equal(check([]), true)
  assert.ok(store.undo('test', null))
  assert.equal(check([b.id]), true)
  host.paintMask(src, null)
  assert.equal(host.maskIds, null)
  assert.equal(host.els.hiddenNote.hidden, true)
  assert.equal(calls, 5)
})

test('结构卡按组内记录筛选，改父块条件能移出子卡，空组仍是可见的拖放目标', () => {
  const root = core.mkBlock('root')
  const group = core.mkBlock('G', { props: { stage: 'open' } })
  const card = core.mkBlock('A')
  group.children = [card]
  root.children = [group, core.mkBlock('空组')]
  const store = new BlockStore([root, core.mkPropDef('阶段', 'text', {}, 'stage')])
  const source = { kind: 'children', blockId: root.id }
  const view = { kind: 'cards', groupByStructure: true, filter: { up: { prop: { id: 'stage', eq: 'open' } } } }
  const host = Object.create(queryPrototype, { source: { value: source }, view: { value: view } })
  const kb = new MemoryKb(store)
  Object.assign(host, { deps: { kb, store, surface: 'mount' }, els: { count: new Element(), hiddenNote: new Element() }, maskIds: null })
  host.paintMask(source, { kind: 'cards', groupByStructure: true })
  assert.equal(host.els.count.textContent, '1', '两个组里只有一张卡')
  host.paintMask(source, view)
  assert.deepEqual([...host.maskIds], [card.id])
  assert.equal(host.els.hiddenNote.hidden, true)
  kb.tx(tx => tx.setProp(group.id, 'stage', 'done'))
  assert.equal(host.paintMask(source, view), true)
  assert.deepEqual(host.maskedGroups().map((g: core.StructureGroup) => g.records.length), [0, 0])
  assert.equal(host.els.count.textContent, '1')
  assert.equal(host.els.hiddenNote.textContent, '1')
  assert.equal(host.suppressEmptyBody(view), false)
})

test('派生栏的分组表只在空结果时隐藏并卸载，记录回来时恢复整张表', () => {
  const host = Object.create(queryPrototype)
  const row = { block: core.mkBlock('命中') }
  const records: typeof row[] = []
  Object.assign(host, {
    deps: { surface: 'mount', derived: { records: () => records } },
    els: { root: new Element(), editor: new Element(), table: new Element() },
  })
  for (const hasRows of [false, true, false, true]) {
    if (hasRows) records.push(row)
    else records.length = 0
    host.showBody({ kind: 'table', groupBy: '_tags' })
    assert.equal(host.els.root.hidden, !hasRows)
    assert.equal(host.els.table.hidden, !hasRows)
    assert.equal(Boolean(host.grouped), hasRows)
  }
})

function delayedQuery(fail = false) {
  const gate = Promise.withResolvers<void>()
  const calls: string[] = []
  const warnings: string[] = []
  const view = Object.create(queryPrototype, {
    effective: { value: { where: { is: 'A' } }, writable: true },
    source: { get() { return this.effective ? { kind: 'query', spec: this.effective } : { kind: 'sql', spec: { sql: 'select 1' } } } },
    view: { value: null },
    viewKey: { value: '' },
  })
  Object.assign(view, {
    deps: {
      store: { revision: 0 }, host: () => undefined, queryEvaluated: true, onChange() {},
      toast: (id: string) => warnings.push(id),
      async loadCandidateWindow(spec: { where: { is: string } }) {
        const id = spec.where.is
        calls.push(id)
        if (id === 'A') await gate.promise
        if (fail && calls.length === 2) throw new Error('read failed')
        return { ids: [id], hits: [{ blockId: id, path: [] }], next: null }
      },
    },
    els: { refresh: { disabled: false } }, staleIds: new Set(),
    frozen: null, pendingRefresh: null, evalHitIds: new Set(),
    queryCacheable: () => false, evalContext: () => ({}), loadsChildren: () => false,
    sync: () => view.ensureFrozen(),
  })
  view.resetQueryWindow(view.effective, {})
  const running = view.fillPages()
  for (const is of ['B', 'C']) {
    view.effective = { where: { is } }
    view.ensureFrozen()
  }
  return { view, calls, warnings, running, release: () => gate.resolve() }
}

test('候选首屏在途连续换条件：旧页返回后自动取最新窗口一次，不等滚动', async () => {
  const { view, calls, running, release } = delayedQuery()
  assert.deepEqual(calls, ['A'])
  release()
  await running
  assert.deepEqual(calls, ['A', 'C'])
  assert.equal(view.panelPending(), false)
  assert.deepEqual(view.frozen.hits, [{ blockId: 'C', path: [] }])
})

test('换窗后新页失败只报一次；用户重试才再请求', async () => {
  const { view, calls, warnings, running, release } = delayedQuery(true)
  release()
  await running
  assert.deepEqual(calls, ['A', 'C'])
  assert.deepEqual(warnings, ['ui.query.refreshFailed'])
  await view.fillPages()
  assert.deepEqual(calls, ['A', 'C', 'C'])
  assert.equal(view.frozen.hits[0].blockId, 'C')
})

test('旧页在途时销毁窗口，不再拉取排队的条件或发布刷新结果', async () => {
  const { view, calls, running, release } = delayedQuery()
  let published = 0
  view.pendingRefresh = view.frozen
  view.finishRefresh = () => { published++ }
  view.queryWindow.dispose()
  view.queryWindow = null
  release()
  await running
  assert.deepEqual(calls, ['A'])
  assert.equal(published, 0)
})

async function loadedQuery() {
  const { view, warnings, running, release } = delayedQuery()
  release()
  await running
  const fill = view.fillPages.bind(view)
  let pending = running
  view.fillPages = () => (pending = fill())
  return { view, warnings, settled: () => pending }
}

test('12,000 条查询打开引用筛选不预读工作集，每次继续统计只追加一页，换窗丢弃旧回包', async () => {
  const { view, settled } = await loadedQuery()
  const pages: (string | null)[] = []
  const gate = Promise.withResolvers<void>()
  view.deps.loadCandidateWindow = async (spec: { where: { is: string } }, _ctx: unknown, _host: unknown, { after }: { after: string | null }) => {
    pages.push(after)
    if (after === '800') await gate.promise
    if (spec.where.is === 'new') return { ids: ['new'], hits: [{ blockId: 'new', path: [] }], next: null }
    const ids = Array.from({ length: 400 }, (_, i) => String(Number(after) + i))
    const next = Number(after) + 400
    return { ids, hits: ids.map((blockId) => ({ blockId, path: [] })), next: next < 12_000 ? String(next) : null }
  }
  view.refresh()
  await settled()
  const first = view.refPage()
  assert.equal(first.shown, 400)
  assert.equal(first.total, undefined)
  assert.equal(first.ids().length, 400)
  assert.deepEqual(pages, [null])
  first.more()
  assert.equal(view.refPage(), null)
  await settled()
  assert.deepEqual(pages, [null, '400'])
  assert.equal(view.refPage().shown, 800)
  view.refPage().more()
  const pending = settled()
  view.effective = { where: { is: 'new' } }
  view.ensureFrozen()
  gate.resolve()
  await pending
  assert.deepEqual(pages, [null, '400', '800', null])
  assert.deepEqual(view.refPage().ids(), ['new'])
  assert.equal(view.refPage().more, undefined)
})

test('未标过期也可刷新，取页中再按不重复请求，失败保留原命中并允许重试', async () => {
  const { view, warnings, settled } = await loadedQuery()
  const gate = Promise.withResolvers<void>()
  const old = view.frozen
  let calls = 0
  view.deps.loadCandidateWindow = async () => {
    calls++
    await gate.promise
    if (calls === 1) throw new Error('read failed')
    return { ids: ['C', 'new'], hits: [{ blockId: 'C', path: [] }, { blockId: 'new', path: [] }], next: null }
  }
  view.refresh()
  assert.equal(view.els.refresh.disabled, true)
  view.refresh()
  gate.resolve()
  await settled()
  assert.equal(calls, 1)
  assert.equal(view.frozen, old)
  assert.equal(view.els.refresh.disabled, false)
  assert.deepEqual(warnings, ['ui.query.refreshFailed'])
  view.refresh()
  await settled()
  assert.equal(calls, 2)
  assert.equal(view.rowCount(), 2)
  assert.equal(view.els.refresh.disabled, false)
  assert.deepEqual(warnings, ['ui.query.refreshFailed', 'ui.query.refreshed'])
})

test('刷新只补到已滚过的窗口，命中变少时停在新末尾，后续滚动不再请求', async () => {
  const { view, settled } = await loadedQuery()
  const pages: (string | null)[] = []
  let total = 100
  view.deps.loadCandidateWindow = async (_spec: unknown, _ctx: unknown, _host: unknown, { after }: { after: string | null }) => {
    pages.push(after)
    const start = Number(after)
    const end = Math.min(total, start + 40)
    const ids = Array.from({ length: end - start }, (_, i) => String(start + i))
    return { ids, hits: ids.map((blockId) => ({ blockId, path: [] })), next: end < total ? String(end) : null }
  }
  view.refresh()
  await settled()
  assert.equal(view.rowCount(), 40)
  view.loadMore()
  await settled()
  assert.equal(view.rowCount(), 80)
  pages.length = 0
  view.refresh()
  await settled()
  assert.deepEqual(pages, [null, '40'])
  assert.equal(view.rowCount(), 80)
  pages.length = 0
  total = 41
  view.refresh()
  await settled()
  view.loadMore()
  assert.equal(view.rowCount(), 41)
  assert.deepEqual(pages, [null, '40'])

  pages.length = 0
  total = 100
  view.refresh()
  const refreshing = settled()
  view.effective = { where: { is: 'other' } }
  view.ensureFrozen()
  await refreshing
  assert.deepEqual(pages, [null, null], '刷新中改变筛选，只加载新条件首窗')
  assert.equal(view.rowCount(), 40)
  assert.equal(view.els.refresh.disabled, false)
})

test('同一宿主切换 SQL 和普通查询，两个方向的旧回包都不能覆盖当前计数或解锁刷新', async () => {
  const { view, settled } = await loadedQuery()
  const spec = view.effective
  const gate = Promise.withResolvers<void>()
  view.deps.loadCandidateWindow = async () => {
    await gate.promise
    return { ids: ['C'], hits: [{ blockId: 'C', path: [] }], next: null }
  }
  delete view.sync
  Object.assign(view, {
    warned: true, viewConfigKey: () => '', bindPageScroll() {}, defaultView: () => null,
    dropBodies() {}, paintChrome() {}, showOutline() {}, render() {}, paintSelection() {}, reconcileSelection() {},
    els: Object.fromEntries(['root', 'editor', 'table', 'sqlActions', 'refresh', 'count', 'stale', 'pending', 'body']
      .map((key) => [key, new Element()])),
  })
  view.effective = null
  view.sync(true)
  const first = view.sqlBody
  view.sync(true)
  assert.equal(view.sqlBody, first, '同源同步复用原 SQL 身体')
  view.effective = spec
  view.sync(true)
  first.reply()
  assert.equal(first.disposed, true)
  assert.equal(view.filling, true)
  assert.equal(view.els.refresh.disabled, true)
  assert.equal(view.els.count.textContent, '—')

  view.effective = null
  view.sync(true)
  gate.resolve()
  await settled()
  assert.equal(view.queryWindow, null)
  assert.equal(view.els.pending.hidden, true)
  assert.equal(view.els.refresh.disabled, true)
  assert.equal(view.els.count.textContent, '—')
  view.sqlBody.reply()
  assert.equal(view.els.refresh.disabled, false)
  assert.equal(view.els.count.textContent, '79')
})

const mountPrototype = loadSurface('chrome/mount-area.ts', 'MountArea')

function refButtons() {
  const host = { id: 'h', content: [], children: [], created: 0, modified: 0 }
  const sources = Array.from({ length: 3 }, (_, i) => ({
    ...host, id: 's' + i, content: [{ t: 'ref' as const, to: host.id, id: 'r' + i }],
  }))
  const store = new BlockStore([host, ...sources])
  const kb = new MemoryKb(store)
  const stream = (refKind: 'all' | core.RefKind) =>
    createDerivedRowStream({ client: null, workset: null, store, kb }, host, 'refs', { refKind })
  const win = new core.DerivedRowWindow(stream('all'), 2)
  let swapped: Promise<unknown> | undefined
  const lens = Object.create(mountPrototype)
  Object.assign(lens, {
    deps: { kb }, lensPart: 'view', refKind: 'all', derivedWindow: win, derivedWindowHost: host.id,
    kindOf: () => 'outline', groupOf: () => '', filterMaterial: () => ({}), lensOf: () => ({}),
    lensSection: (root: Element) => root, renderDerivedLens() {},
    render() { swapped = win.swap(stream(lens.refKind)) },
  })
  function buttons() {
    const root: Element = lens.paintDerivedLens(new Element(), host, { source: 'refs' })
    return new Map(root.children[0]?.children.map(b => [b.dataset.kind, b]))
  }
  return { buttons, win, swapped: () => swapped, refPage: () => lens.refPage(host) }
}

test('底部引用筛选复用派生行窗，计数到达只补总数，继续统计只补下一页', async () => {
  const { win, refPage } = refButtons()
  await win.open()
  assert.equal(refPage().shown, 2)
  assert.equal(refPage().total, undefined)
  await win.fetchCount()
  assert.equal(refPage().total, 3)
  assert.equal(refPage().ids().length, 2)
  assert.equal(win.snapshot().rows.length, 2)
  const arrived = Promise.withResolvers<void>()
  win.subscribe(() => arrived.resolve())
  refPage().more()
  assert.equal(refPage(), null)
  await arrived.promise
  assert.equal(refPage().shown, 3)
  assert.equal(refPage().more, undefined)
  win.dispose()
})

test('反链类型只展示完整、未按类型收窄的计数', async () => {
  const { buttons, win, swapped } = refButtons()
  await win.open()
  assert.equal(buttons().get('all')?.textContent, 'ui.mount.kind.all')
  await win.more()
  const complete = buttons()
  // 桌面端可异步从完整反链流取总数，等当前轮的计数 Promise 结清。
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(complete.get('inline')?.textContent, 'ui.mount.kind.inline 3')
  buttons().get('inline')!.click!()
  await swapped()
  assert.equal(buttons().get('all')?.textContent, 'ui.mount.kind.all')
  win.dispose()
})

test('反链切到空类型后重开面板仍能选全部', async () => {
  const { buttons, win, swapped } = refButtons()
  await win.open()
  buttons().get('property')!.click!()
  await swapped()
  assert.equal(win.snapshot().rows.length, 0)
  const all = buttons().get('all')
  assert.ok(all?.click)
  all.click()
  await swapped()
  assert.equal(win.snapshot().rows.length, 2)
  win.dispose()
})
