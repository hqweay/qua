/**
 * **视图命令的拒绝路径**（`app/commands/views.ts`）。
 *
 * 这里只钉「写不进去的时候有没有说实话」这一类事：命令面能写、读回来被丢掉，
 * 用户看到的就是「点了没生效」——那是静默失败，只有断言能抓住。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, mkPropDef, mkQueryBlock, readViews, type Block } from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { viewConfigCommands } from '../src/app/commands/views.ts'
import { VIEW_CONFIG_HANDLERS } from '../src/app/handlers/views.ts'
import { viewOptionsMenuRows } from '../src/ui/views/view-options-menu.ts'
import type { ViewConfigDeps } from '../src/app/commands/types.ts'
import type { ViewConfig } from '../src/core/index.ts'
import type { OwnerStore } from '../src/app/wiring/owners.ts'
import type { Tx } from '../src/core/kb/types.ts'
import type { ViewOwnerData } from '../src/core/views/view-owner.ts'

const kbOf = (blocks: Block[]): { kb: MemoryKb; store: BlockStore } => {
  const store = new BlockStore(blocks)
  return { kb: new MemoryKb(store), store }
}

/** 只记录写入了什么；命令面只经它写配置 */
function fakeOwners(): { owners: OwnerStore; writes: { owner: unknown; patch: Partial<ViewOwnerData> }[] } {
  const writes: { owner: unknown; patch: Partial<ViewOwnerData> }[] = []
  const owners: OwnerStore = {
    read: () => ({ views: [] }),
    write: (owner, patch) => writes.push({ owner, patch }),
    readBinding: () => null,
    setBindingView: () => {},
    entriesOf: () => [],
    writeEntries: () => {},
    entryOf: () => undefined,
  }
  return { owners, writes }
}

function depsOf(blocks: Block[]): {
  d: ViewConfigDeps
  writes: { owner: unknown; patch: Partial<ViewOwnerData> }[]
  toasts: string[]
} {
  const { kb } = kbOf(blocks)
  const { owners, writes } = fakeOwners()
  const toasts: string[] = []
  const d: ViewConfigDeps = {
    kb,
    owners,
    // 命令层的 TxRun：这里直接跑一遍拿结果，不关心 op 数
    run: <R,>(fn: (tx: Tx) => R) => kb.tx(fn),
    reloadPage: () => {},
    rerenderEditor: () => {},
    rootIds: () => [],
    // 没有表面在画它（这一层不碰 DOM）⇒ 切视图之后按「打开它」那条路走，这里是空操作
    viewShown: () => false,
    activeId: () => 'root',
    openBlock: () => {},
    refreshList: () => {},
    toast: (text) => toasts.push(text),
  }
  return { d, writes, toasts }
}

function cardsMenuFixture() {
  const root = mkBlock('')
  const owner = { kind: 'block', blockId: root.id } as const
  const { d, writes } = depsOf([root])
  const board: ViewConfig = { id: 'board', kind: 'cards', groupBy: 'p' }
  const block: ViewConfig = { id: 'block', kind: 'cards' }
  const gallery: ViewConfig = { id: 'gallery', kind: 'cards', cards: { preset: 'gallery', columns: 3 } }
  const views = [block, gallery, board]
  d.owners.read = () => ({ views: writes.at(-1)?.patch.views ?? views })
  const app = viewConfigCommands(d) as Parameters<(typeof VIEW_CONFIG_HANDLERS)[string]>[1]
  const menu = (view: ViewConfig) => viewOptionsMenuRows({
    owner,
    viewId: () => view.id,
    read: () => ({ view, source: { kind: 'query', spec: { where: { any: [] } } }, filter: null }),
    fields: () => [{ id: 'p', label: '地区' }],
    records: () => [{ block: root, path: [], title: '', tags: [], values: { p: ['a', 'b'], _tags: ['t'] } }],
    cardinalityOf: () => 'many',
    filterCandidates: () => [],
    atomLabel: () => '',
    openDirMenu: () => {},
    invoke: (name, args) => assert.equal(VIEW_CONFIG_HANDLERS[name]!(args, app), true),
  }, { fieldLabel: (id) => id })
  const click = (row: ReturnType<typeof menu>[number] | undefined) => {
    assert.ok(row?.onActivate)
    assert.notEqual(row.disabled, true)
    row.onActivate(row, { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })
  }
  const masonry = (view: ViewConfig) => menu(view).find((row) => row.id === 'viewopt/cards/masonry')
  return { owner, block, gallery, board, views, writes, app, menu, masonry, click }
}

test('卡片分组菜单可选多值属性和标签，横式允许开瀑布流，回到纵式保留网格设置', () => {
  const { owner, block, app, menu, masonry, click, writes } = cardsMenuFixture()
  const groups = (view: ViewConfig) => menu(view).find((row) => row.id === 'viewopt/group')!.children!
  const direction = (view: ViewConfig) => menu(view).find((row) => row.id === 'viewopt/cards/groupDirection')
  const current = () => writes.at(-1)!.patch.views![0]!
  const handler = VIEW_CONFIG_HANDLERS['core.view/set-cards-group-direction']!
  assert.equal(direction(block), undefined)
  assert.equal(handler({ owner, viewId: block.id, direction: 'horizontal' }, app), false)
  for (const key of ['_tags', 'p']) {
    click(groups(block).find((row) => row.id === 'viewopt/group/' + key))
    assert.equal(current().groupBy, key)
  }
  assert.equal(handler({ owner, viewId: block.id, direction: 'rows' }, app), false)
  assert.equal(groups(current())[0]?.id, direction(current())?.id)
  click(groups(current())[0]?.children?.find((row) => row.id.endsWith('/horizontal')))
  assert.equal(current().cards?.groupDirection, 'horizontal')
  click(masonry(current()))
  assert.deepEqual(current().cards, { groupDirection: 'horizontal', masonry: true })
  click(direction(current())?.children?.find((row) => row.id.endsWith('/vertical')))
  assert.deepEqual(current().cards, { masonry: true })
  assert.equal(masonry(current()), undefined)
})

test('查询卡片菜单一键开关瀑布流，只改目标视图，分组看板不露入口也拒绝写入', () => {
  const { owner, block, gallery, board, views, writes, app, masonry, click } = cardsMenuFixture()
  assert.ok(masonry(block))
  assert.equal(masonry(board), undefined)
  const handler = VIEW_CONFIG_HANDLERS['core.view/set-cards-masonry']!
  assert.equal(handler({ owner, viewId: board.id, enabled: true }, app), false)
  assert.equal(handler({ owner, viewId: gallery.id, enabled: 'false' }, app), false)
  assert.equal(writes.length, 0)
  click(masonry(gallery))
  const on = { ...gallery, cards: { ...gallery.cards, masonry: true } } as const
  assert.deepEqual(writes[0], { owner, patch: { views: [block, on, board] } })
  click(masonry(on))
  assert.deepEqual(writes[1], { owner, patch: { views } })
})

test('addView(cards)：默认是块卡——preset 不落盘；不分组、不需要库里先有属性', () => {
  const root = mkBlock('')
  root.id = 'root'
  const { d, writes } = depsOf([root])
  const app = viewConfigCommands(d)

  const id = app.addView({ kind: 'block', blockId: 'root' }, 'cards')
  assert.notEqual(id, '', '卡片随时能建：默认不分组，不需要任何属性')
  assert.equal(writes.length, 1)
  const views = writes[0]!.patch.views ?? []
  assert.equal(views.length, 1)
  assert.equal(views[0]!.kind, 'cards')
  assert.equal(views[0]!.groupBy, undefined, '不分组 ⇒ 网格布局')
  assert.equal(views[0]!.cards, undefined, '块卡是缺省：呈现 preset 不落盘（画廊才写 gallery）')
  assert.equal(views[0]!.name, '卡片', '默认名就是「卡片」；画廊是同一 kind 的另一卡面，不是建出来的另一种东西')
  // 写进去的那一份必须能被读路径读回来（否则又是「点了没生效」）
  assert.equal(
    readViews({ ...root, props: { _views: views } }).length,
    1,
    'canonicalViews 认它',
  )
})

test('addView(cards, preset gallery)：同一 kind 换卡面，默认名「画廊」；读路径认它', () => {
  const root = mkBlock('')
  root.id = 'root'
  const { d, writes } = depsOf([root])
  const app = viewConfigCommands(d)

  const id = app.addView({ kind: 'block', blockId: 'root' }, 'cards', 'gallery')
  assert.notEqual(id, '', '画廊是卡片的一种呈现，随时能建')
  const view = (writes[0]!.patch.views ?? [])[0]!
  assert.equal(view.kind, 'cards', '不是一个新 kind')
  assert.deepEqual(view.cards, { preset: 'gallery' }, '只带呈现 preset')
  assert.equal(view.name, '画廊', '菜单里与「卡片」分得开')
  assert.deepEqual(
    readViews({ ...root, props: { _views: [view] } })[0]!.cards,
    { preset: 'gallery' },
    '写进去的必须能原样读回来',
  )
})

test('addView(board)：旧名字已不是 kind ⇒ 拒绝并提示，不写 `_views`（不留一个能写、读不回来的洞）', () => {
  const root = mkBlock('')
  root.id = 'root'
  const status = mkPropDef('状态', 'select')
  const { d, writes, toasts } = depsOf([root, status])
  const app = viewConfigCommands(d)

  for (const legacy of ['board', 'gallery']) {
    const id = app.addView({ kind: 'block', blockId: 'root' }, legacy)
    assert.equal(id, '', `「${legacy}」不再是一种看法：调用方据此判失败`)
  }
  assert.equal(writes.length, 0, '一个字节都不许写：写了也会被 canonicalViews 丢掉')
  assert.equal(toasts.length, 2, '每个失败都要说一句，而不是让用户以为点了没反应')
})

test('addView：建视图就给默认名（kind 显示名，撞名加序号）——同 kind 多张从此分得开', () => {
  const root = mkBlock('')
  root.id = 'root'
  const kb = kbOf([root]).kb
  const writes: { owner: unknown; patch: Partial<ViewOwnerData> }[] = []
  const held: ViewConfig[] = []
  // 这条要**有状态**的假拥有者：默认名要撞得上「上一次建的」，read 必须回放写过的 views
  const owners: OwnerStore = {
    read: () => ({ views: held }),
    write: (_owner, patch) => {
      if (patch.views) held.splice(0, held.length, ...patch.views)
      writes.push({ owner: _owner, patch })
    },
    readBinding: () => null,
    setBindingView: () => {},
    entriesOf: () => [],
    writeEntries: () => {},
    entryOf: () => undefined,
  }
  const d: ViewConfigDeps = {
    kb,
    owners,
    run: <R,>(fn: (tx: Tx) => R) => kb.tx(fn),
    reloadPage: () => {},
    rerenderEditor: () => {},
    rootIds: () => [],
    viewShown: () => false,
    activeId: () => 'root',
    openBlock: () => {},
    refreshList: () => {},
    toast: () => {},
  }
  const app = viewConfigCommands(d)

  app.addView({ kind: 'block', blockId: 'root' }, 'table')
  app.addView({ kind: 'block', blockId: 'root' }, 'table')
  const views = writes.at(-1)!.patch.views ?? []
  assert.equal(views.length, 2)
  assert.deepEqual(
    views.map((v) => v.name),
    ['表格', '表格 2'],
    '名字撞了就加序号，菜单里不再全叫一个名字',
  )
})

/* ------------------------------------------------------------ 切看法之后「要不要换屏」 */

/**
 * 切完看法「屏幕怎么跟上」的判据（`reveal`）。
 *
 * 这条判据两头都能静默失效：一头是把用户正在读的那一屏换成「整屏只有这一块」
 * （还顺手把光标放进那一块）；另一头是什么都不做（点了没生效）。两条都不报错，
 * 所以用注入的两个空操作把「它到底走了哪条路」钉住。
 */
function revealDeps(opts: {
  roots: readonly string[]
  shown: boolean
  /** 查询源（身体会就地画）；false ＝ 普通块（没有行内体，切看法靠打开或宿主自订） */
  queryBody?: boolean
  /** true ＝ q 不挂在当前屏的根下（创建路径落森林顶层的形状） */
  detached?: boolean
  /** children 源且**已激活视图**（身体替换子块行）；切回大纲时身体卸掉、子块行回来 */
  childrenView?: boolean
}): { d: ViewConfigDeps; calls: string[] } {
  const page = mkBlock('页')
  page.id = 'page'
  const q = mkBlock('')
  q.id = 'q'
  if (opts.queryBody !== false) q.props = { _query: { where: { any: [] } } }
  if (opts.childrenView) q.props = { _views: [{ id: 'v1', kind: 'table' }], _activeView: 'v1' }
  // 挂在另一棵树下：块真实存在，只是不在当前屏（roots）上
  const other = mkBlock('别页')
  other.id = 'other'
  if (opts.detached) other.children = [q]
  else page.children = [q]
  const { kb } = kbOf([page, other])
  /**
   * 判据读的是**块上的 `_activeView`**：模拟这一格的写入，切回大纲才真的卸掉身体
   * （只记录写入的假拥有者会让「切回大纲」仍读到旧激活视图，测不到要测的那条路）。
   */
  const owners: OwnerStore = {
    read: () => ({ views: [] }),
    write: (_owner, patch) => {
      if (patch.activeView !== undefined) q.props = { ...(q.props ?? {}), _activeView: patch.activeView }
    },
    readBinding: () => null,
    setBindingView: () => {},
    entriesOf: () => [],
    writeEntries: () => {},
    entryOf: () => undefined,
  }
  const calls: string[] = []
  const d: ViewConfigDeps = {
    kb,
    owners,
    run: <R,>(fn: (tx: Tx) => R) => kb.tx(fn),
    reloadPage: () => calls.push('reload'),
    // 屏上块的就地画分支走这一条（编辑器轻重画，自带选区恢复）
    rerenderEditor: () => calls.push('reload'),
    rootIds: () => opts.roots,
    viewShown: () => opts.shown,
    activeId: () => 'page',
    openBlock: (id) => calls.push(`open:${id}`),
    refreshList: () => {},
    toast: () => {},
  }
  return { d, calls }
}

test('setActiveView：身体会就地画（查询源）⇒ 只重画这一屏，不换屏、不打开', () => {
  // 首次激活时身体还没挂上（viewShown 看不到），所以「就地画」判据要走在 viewShown 前面——
  // 已有表面画着也一样重画：重画之后身体自己出现在这一行下面。
  const { d, calls } = revealDeps({ roots: ['page'], shown: true })
  const app = viewConfigCommands(d)
  assert.equal(app.setActiveView({ kind: 'block', blockId: 'q' }, ''), true)
  assert.deepEqual(calls, ['reload'], `就地画 ⇒ 重画这一屏，不换屏不打开：${JSON.stringify(calls)}`)
})

test('setActiveView：身体会就地画、还没挂上 ⇒ 同样只重画（不把用户拽去整屏）', () => {
  const { d, calls } = revealDeps({ roots: ['page'], shown: false })
  const app = viewConfigCommands(d)
  assert.equal(app.setActiveView({ kind: 'block', blockId: 'q' }, ''), true)
  assert.deepEqual(calls, ['reload'], `就地画 ⇒ 重画这一屏，不打开：${JSON.stringify(calls)}`)
})

test('setActiveView：children 源切回大纲（身体卸掉、子块行回来）⇒ 只重画这一屏，不打开', () => {
  // 判据不能问「现在还画不画身体」：写完配置身体已经卸掉，那一问会被拽去整屏
  const { d, calls } = revealDeps({ roots: ['page'], shown: false, queryBody: false, childrenView: true })
  const app = viewConfigCommands(d)
  assert.equal(app.setActiveView({ kind: 'block', blockId: 'q' }, ''), true)
  assert.deepEqual(calls, ['reload'], `切回大纲 = 原地重画，不 zoom in：${JSON.stringify(calls)}`)
})

test('setActiveView：块不在当前屏上、也没有表面画它 ⇒ 打开它（不打开就永远看不到结果）', () => {
  const { d, calls } = revealDeps({ roots: ['page'], shown: false, queryBody: false, detached: true })
  const app = viewConfigCommands(d)
  assert.equal(app.setActiveView({ kind: 'block', blockId: 'q' }, ''), true)
  assert.deepEqual(calls, ['open:q'], `没有表面在画它 ⇒ 打开它：${JSON.stringify(calls)}`)
})

test('setActiveView：身体会就地画但块不在当前屏上 ⇒ 打开它（重画看不见屏外块）', () => {
  // 创建路径把查询块落在森林顶层：它不是当前屏任何根的后代，重画多少遍都不出现
  const { d, calls } = revealDeps({ roots: ['page'], shown: false, detached: true })
  const app = viewConfigCommands(d)
  assert.equal(app.setActiveView({ kind: 'block', blockId: 'q' }, ''), true)
  assert.deepEqual(calls, ['open:q'], `屏外的就地画块 ⇒ 打开它：${JSON.stringify(calls)}`)
})

test('setActiveView：屏上没有它的行、已有表面画着 ⇒ 什么都不做（宿主自己订阅了配置）', () => {
  const { d, calls } = revealDeps({ roots: ['page'], shown: true, queryBody: false, detached: true })
  const app = viewConfigCommands(d)
  assert.equal(app.setActiveView({ kind: 'block', blockId: 'q' }, ''), true)
  assert.deepEqual(calls, [], `有表面在画它就不该换屏／打开：${JSON.stringify(calls)}`)
})

test('setActiveView：它是整屏唯一的根 ⇒ 重装这一屏（正文只画根行 ⇄ 恢复子树）', () => {
  const { d, calls } = revealDeps({ roots: ['q'], shown: true })
  const app = viewConfigCommands(d)
  assert.equal(app.setActiveView({ kind: 'block', blockId: 'q' }, ''), true)
  assert.deepEqual(calls, ['reload'], `单根 ⇒ 重装（装载形状变了）：${JSON.stringify(calls)}`)
})

test('setActiveView：它是这一屏的多个根之一 ⇒ 照旧打开它（「给这一天建张表」要看那一屏）', () => {
  const { d, calls } = revealDeps({ roots: ['q', 'other'], shown: true })
  const app = viewConfigCommands(d)
  assert.equal(app.setActiveView({ kind: 'block', blockId: 'q' }, ''), true)
  assert.deepEqual(calls, ['open:q'], `多根之一 ⇒ 打开它：${JSON.stringify(calls)}`)
})

test('setViewFilter：一次动作只写一次（一步撤销）；清掉删键；非查询源当场拒绝', () => {
  const q = mkBlock('查询')
  q.id = 'q'
  q.props = {
    _query: { where: { tag: 'x' } },
    _views: [
      { id: 'v1', kind: 'table', name: '全部' },
      { id: 'v2', kind: 'table', name: '未完成' },
    ],
    _activeView: 'v1',
  }
  const kb = kbOf([q]).kb
  const writes: { owner: unknown; patch: Partial<ViewOwnerData> }[] = []
  const held = readViews(q)
  const toasts: string[] = []
  const owners: OwnerStore = {
    read: () => ({ query: { where: { tag: 'x' } }, views: held, active: 'v1' }),
    write: (_owner, patch) => {
      if (patch.views) held.splice(0, held.length, ...patch.views)
      writes.push({ owner: _owner, patch })
    },
    readBinding: () => null,
    setBindingView: () => {},
    entriesOf: () => [],
    writeEntries: () => {},
    entryOf: () => undefined,
  }
  const d: ViewConfigDeps = {
    kb,
    owners,
    run: <R,>(fn: (tx: Tx) => R) => kb.tx(fn),
    reloadPage: () => {},
    rerenderEditor: () => {},
    rootIds: () => [],
    viewShown: () => true,
    activeId: () => 'q',
    openBlock: () => {},
    refreshList: () => {},
    toast: (text) => toasts.push(text),
  }
  const app = viewConfigCommands(d)
  const owner = { kind: 'block', blockId: 'q' } as const

  assert.equal(app.setViewFilter(owner, 'v2', { prop: { id: 'p', eq: false } }), true)
  assert.equal(writes.length, 1, '一条命令＝一次写（撤销只回一步）')
  assert.deepEqual(writes[0]!.patch.views?.find((v) => v.id === 'v2')?.filter, {
    prop: { id: 'p', eq: false },
  })
  assert.deepEqual(writes[0]!.patch.views?.find((v) => v.id === 'v1')?.filter, undefined, '只动那一张')

  assert.equal(app.setViewFilter(owner, 'v2', null), true)
  assert.equal(writes.length, 2, '清切片也是同一类一格写入')
  assert.equal(
    'filter' in (writes[1]!.patch.views?.find((v) => v.id === 'v2') ?? {}),
    false,
    '清掉是删键，不留空值',
  )

  // children 记录视图**接** filter（显示掩码语义）；不认 filter 的看法与默认看法才拒绝
  const plain = mkBlock('普通')
  plain.id = 'n'
  plain.props = { _views: [{ id: 't', kind: 'table' }, { id: 'l', kind: 'list-table' }] }
  const plainWrites: unknown[] = []
  const plainHeld = readViews(plain)
  const plainOwners: OwnerStore = {
    ...owners,
    read: () => ({ views: plainHeld }),
    write: (_owner, patch) => {
      if (patch.views) plainHeld.splice(0, plainHeld.length, ...patch.views)
      plainWrites.push(patch)
    },
  }
  const app2 = viewConfigCommands({ ...d, owners: plainOwners })
  const plainOwner = { kind: 'block', blockId: 'n' } as const
  assert.equal(app2.setViewFilter(plainOwner, 't', { tag: 'y' }), true, 'children 记录视图：filter 是显示掩码')
  assert.equal(plainWrites.length, 1)
  // 默认看法（children 源）没有切片可写：那一层要按父块做行过滤，未做 ⇒ 拒绝
  assert.equal(app2.setViewFilter(plainOwner, '', { tag: 'y' }), false)
  assert.equal(plainWrites.length, 1, '拒绝时一个字节都不写')
  // 映射表不认 filter 轴（矩阵拒绝）
  assert.equal(app2.setViewFilter(plainOwner, 'l', { tag: 'y' }), false)
  assert.equal(plainWrites.length, 1)
  assert.ok(toasts.length >= 1, '要说一句话')
})

test('set-filter 缺 filter 参数 ⇒ 拒绝且不产生写（不会静默清空切片）', () => {
  const calls: unknown[][] = []
  // handler 只做参数归一；这里用最小门面，只钉「缺参不往下走」这一条
  const gate = {
    setViewFilter: (...args: unknown[]) => {
      calls.push(args)
      return true
    },
  } as unknown as Parameters<(typeof VIEW_CONFIG_HANDLERS)[string]>[1]
  const h = VIEW_CONFIG_HANDLERS['core.view/set-filter']!
  const owner = { kind: 'block', blockId: 'q' } as const

  assert.equal(h({ owner, viewId: 'v2' }, gate), false, '缺 filter 必须拒绝')
  assert.equal(calls.length, 0, '拒绝时不调门面 ⇒ 不产生写')
  assert.equal(h({ owner, viewId: 'v2', filter: undefined }, gate), false, '显式 undefined 也按缺参处理')
  assert.equal(calls.length, 0)

  // 只有显式 null 才是「清掉」，与「没传」分家
  assert.equal(h({ owner, viewId: 'v2', filter: null }, gate), true)
  assert.deepEqual(calls.at(-1), [owner, 'v2', null])
  assert.equal(h({ owner, viewId: 'v2', filter: { tag: 'y' } }, gate), true)
})

test('viewSetSort：多键数组序即优先级；卡片也接；矩阵外的看法拒绝', () => {
  const q = mkBlock('查询')
  q.id = 'q'
  q.props = {
    _query: { where: { tag: 'x' } },
    _views: [
      { id: 't', kind: 'table' },
      { id: 'c', kind: 'cards' },
    ],
  }
  const kb = kbOf([q]).kb
  const held = readViews(q)
  const writes: { patch: Partial<ViewOwnerData> }[] = []
  const owners: OwnerStore = {
    read: () => ({ query: { where: { tag: 'x' } }, views: held }),
    write: (_owner, patch) => {
      if (patch.views) held.splice(0, held.length, ...patch.views)
      writes.push({ patch })
    },
    readBinding: () => null,
    setBindingView: () => {},
    entriesOf: () => [],
    writeEntries: () => {},
    entryOf: () => undefined,
  }
  const app = viewConfigCommands({
    kb,
    owners,
    run: <R,>(fn: (tx: Tx) => R) => kb.tx(fn),
    reloadPage: () => {},
    rerenderEditor: () => {},
    rootIds: () => [],
    viewShown: () => true,
    activeId: () => 'q',
    openBlock: () => {},
    refreshList: () => {},
    toast: () => {},
  })
  const owner = { kind: 'block', blockId: 'q' } as const

  assert.equal(app.viewSetSort(owner, 't', [{ by: 'p1', dir: 'desc' }, { by: 'title', dir: 'asc' }]), true)
  assert.deepEqual(
    writes.at(-1)!.patch.views?.find((v) => v.id === 't')?.sort,
    [{ by: 'p1', dir: 'desc' }, { by: 'title', dir: 'asc' }],
    '多键按数组序落顶层',
  )
  assert.equal(app.viewSetSort(owner, 'c', [{ by: 'p1', dir: 'asc' }]), true, '卡片排序是真的（不再读 table.sort）')
  assert.equal(app.viewSetSort(owner, '', [{ by: 'p1', dir: 'asc' }]), false, '默认看法（大纲）不排序：矩阵拒绝')
  assert.equal(app.viewSetSort(owner, 'zz', [{ by: 'p1', dir: 'asc' }]), false, '解析不到视图：拒绝')
})

test('viewSetDisplay：默认看法写 _defaultDisplayProps（空数组＝只标题）；命名视图按矩阵写', () => {
  const n = mkBlock('容器')
  n.id = 'n'
  n.props = { _views: [{ id: 't', kind: 'table' }] }
  const kb = kbOf([n]).kb
  const held = readViews(n)
  const writes: { patch: Partial<ViewOwnerData> }[] = []
  const owners: OwnerStore = {
    read: () => ({ views: held }),
    write: (_owner, patch) => {
      if (patch.views) held.splice(0, held.length, ...patch.views)
      writes.push({ patch })
    },
    readBinding: () => null,
    setBindingView: () => {},
    entriesOf: () => [],
    writeEntries: () => {},
    entryOf: () => undefined,
  }
  const app = viewConfigCommands({
    kb,
    owners,
    run: <R,>(fn: (tx: Tx) => R) => kb.tx(fn),
    reloadPage: () => {},
    rerenderEditor: () => {},
    rootIds: () => [],
    viewShown: () => true,
    activeId: () => 'n',
    openBlock: () => {},
    refreshList: () => {},
    toast: () => {},
  })
  const owner = { kind: 'block', blockId: 'n' } as const

  assert.equal(app.viewSetDisplay(owner, '', ['p1']), true)
  assert.deepEqual(writes.at(-1)!.patch.defaultDisplayProps, ['p1'], 'viewId \'\' ⇒ 默认看法的显示覆写')
  assert.equal(app.viewSetDisplay(owner, '', []), true)
  assert.deepEqual(writes.at(-1)!.patch.defaultDisplayProps, [], '空数组＝只标题，也是覆写')
  assert.equal(app.viewSetDisplay(owner, 't', ['title', 'p1']), true)
  const next = writes.at(-1)!.patch.views?.find((v) => v.id === 't')
  assert.deepEqual(next?.displayProps, ['p1'], '标题列被摘掉（它是行身份，不在白名单里）')
  assert.equal(app.viewSetDisplay(owner, '', null), true)
  assert.equal(writes.at(-1)!.patch.defaultDisplayProps, null, 'null ＝ 清掉覆写，回 rich 默认')
})

test('viewSetWidth：写 table.widths（含标题列）；null 回缺省；非表格拒绝', () => {
  const n = mkBlock('容器')
  n.id = 'n'
  n.props = { _views: [{ id: 't', kind: 'table' }, { id: 'c', kind: 'cards' }] }
  const kb = kbOf([n]).kb
  const held = readViews(n)
  const writes: { patch: Partial<ViewOwnerData> }[] = []
  const owners: OwnerStore = {
    read: () => ({ views: held }),
    write: (_owner, patch) => {
      if (patch.views) held.splice(0, held.length, ...patch.views)
      writes.push({ patch })
    },
    readBinding: () => null,
    setBindingView: () => {},
    entriesOf: () => [],
    writeEntries: () => {},
    entryOf: () => undefined,
  }
  const app = viewConfigCommands({
    kb,
    owners,
    run: <R,>(fn: (tx: Tx) => R) => kb.tx(fn),
    reloadPage: () => {},
    rerenderEditor: () => {},
    rootIds: () => [],
    viewShown: () => true,
    activeId: () => 'n',
    openBlock: () => {},
    refreshList: () => {},
    toast: () => {},
  })
  const owner = { kind: 'block', blockId: 'n' } as const

  assert.equal(app.viewSetWidth(owner, 't', 'title', 320), true)
  assert.deepEqual(
    writes.at(-1)!.patch.views?.find((v) => v.id === 't')?.table?.widths,
    { title: 320 },
    '标题列宽度也在 widths 里（它是行身份的宽度，不是一条可选属性）',
  )
  assert.equal(app.viewSetWidth(owner, 't', 'title', null), true)
  assert.equal(writes.at(-1)!.patch.views?.find((v) => v.id === 't')?.table?.widths, undefined, 'null ＝ 删键')
  assert.equal(app.viewSetWidth(owner, 'c', 'p1', 200), false, '卡片没有列宽：拒绝')
})

test('viewNewCard：children 源 ⇒ 插容器末尾，出生就带着这一列的值', () => {
  const root = mkBlock('')
  root.id = 'root'
  const def = mkPropDef('状态', 'text')
  const { d } = depsOf([root, def])
  const app = viewConfigCommands(d)

  assert.equal(app.viewNewCard({ kind: 'block', blockId: 'root' }, def.id, '待办'), true)
  const kids = d.kb.children('root')
  assert.equal(kids.length, 1, '家是真的：新卡就是这个容器的直接子块')
  assert.equal(d.kb.get(kids[0]!.id)?.props?.[def.id], '待办', '插块与写值同一笔事务：新卡带值出生')
})

test('viewNewCard：查询源 ⇒ 新卡住顶层（与记录同口径），不猜落点塞进谁的子树', () => {
  const host = mkQueryBlock({ name: '待办栏', spec: { where: { any: [] } } })
  const def = mkPropDef('状态', 'text')
  const { d } = depsOf([host, def])
  const app = viewConfigCommands(d)

  assert.equal(app.viewNewCard({ kind: 'block', blockId: host.id }, def.id, '进行中'), true)
  assert.equal(d.kb.children(host.id).length, 0, '命中不是家：查询块不长出子块')
  const roots = d.kb.roots()
  const card = roots[roots.length - 1]!
  assert.equal(card.props?.[def.id], '进行中', '值照写；进不进这一列由查询自己回答')
})

test('viewNewCard：「未设置」列（不传值）⇒ 只建块不写值；坏值拒绝且不建', () => {
  const root = mkBlock('')
  root.id = 'root'
  const def = mkPropDef('状态', 'text')
  const { d, toasts } = depsOf([root, def])
  const app = viewConfigCommands(d)

  assert.equal(app.viewNewCard({ kind: 'block', blockId: 'root' }, def.id, undefined), true)
  const kids = d.kb.children('root')
  assert.equal(kids.length, 1)
  assert.equal(d.kb.get(kids[0]!.id)?.props?.[def.id], undefined, '不写值：卡落进「未设置」')

  assert.equal(app.viewNewCard({ kind: 'block', blockId: 'root' }, def.id, 42), false, 'number 进 text 列：闸拒绝')
  assert.equal(toasts.length, 1, '拒了要说一句')
  assert.equal(d.kb.children('root').length, 1, '拒绝时不留半成品块')
})

test('setViewPaths：query 源写默认大纲那一格（false 落笔／null 清）；children 源当场拒绝', () => {
  const q = mkBlock('查询')
  q.id = 'qp'
  q.props = { _query: { where: { tag: 'x' } } }
  const kb = kbOf([q]).kb
  const writes: { owner: unknown; patch: Partial<ViewOwnerData> }[] = []
  const toasts: string[] = []
  const owners: OwnerStore = {
    read: () => ({ query: { where: { tag: 'x' } }, views: [] }),
    write: (_owner, patch) => writes.push({ owner: _owner, patch }),
    readBinding: () => null,
    setBindingView: () => {},
    entriesOf: () => [],
    writeEntries: () => {},
    entryOf: () => undefined,
  }
  const d: ViewConfigDeps = {
    kb,
    owners,
    run: <R,>(fn: (tx: Tx) => R) => kb.tx(fn),
    reloadPage: () => {},
    rerenderEditor: () => {},
    rootIds: () => [],
    viewShown: () => true,
    activeId: () => 'qp',
    openBlock: () => {},
    refreshList: () => {},
    toast: (text) => toasts.push(text),
  }
  const app = viewConfigCommands(d)
  const owner = { kind: 'block', blockId: 'qp' } as const

  assert.equal(app.setViewPaths(owner, false), true)
  assert.deepEqual(writes[0]!.patch.defaultShowPaths, false, '关＝落 false')
  assert.equal(app.setViewPaths(owner, null), true)
  assert.deepEqual(writes[1]!.patch.defaultShowPaths, null, '开回默认＝写 null（补丁层删格）')
  assert.equal(writes.length, 2, '一次动作一笔写（一步撤销）')

  // children 源：大纲行住在真树上，位置由缩进表达，没有行首路径可关
  const plain = mkBlock('普通')
  plain.id = 'pn'
  const plainWrites: unknown[] = []
  const plainOwners: OwnerStore = {
    ...owners,
    read: () => ({ views: [] }),
    write: (_owner, patch) => plainWrites.push(patch),
  }
  const app2 = viewConfigCommands({ ...d, owners: plainOwners })
  assert.equal(app2.setViewPaths({ kind: 'block', blockId: 'pn' }, false), false)
  assert.equal(plainWrites.length, 0, '拒绝时一个字节都不写')
  assert.ok(toasts.length >= 1, '要说一句话')
})

test('setViewGroup 空串视图 id：默认大纲的分段键（所在页或任意属性）；非查询源拒绝', () => {
  const q = mkBlock('查询')
  q.id = 'qg'
  q.props = { _query: { where: { tag: 'x' } } }
  const kb = kbOf([q]).kb
  const writes: { owner: unknown; patch: Partial<ViewOwnerData> }[] = []
  const toasts: string[] = []
  const owners: OwnerStore = {
    read: () => ({ query: { where: { tag: 'x' } }, views: [] }),
    write: (_owner, patch) => writes.push({ owner: _owner, patch }),
    readBinding: () => null,
    setBindingView: () => {},
    entriesOf: () => [],
    writeEntries: () => {},
    entryOf: () => undefined,
  }
  const d: ViewConfigDeps = {
    kb,
    owners,
    run: <R,>(fn: (tx: Tx) => R) => kb.tx(fn),
    reloadPage: () => {},
    rerenderEditor: () => {},
    rootIds: () => [],
    viewShown: () => true,
    activeId: () => 'qg',
    openBlock: () => {},
    refreshList: () => {},
    toast: (text) => toasts.push(text),
  }
  const app = viewConfigCommands(d)
  const owner = { kind: 'block', blockId: 'qg' } as const

  assert.equal(app.viewSetGroup(owner, '', 'hostPage', undefined, false), true)
  assert.deepEqual(writes[0]!.patch.defaultGroup, 'hostPage')
  assert.equal(app.viewSetGroup(owner, '', '', undefined, false), true)
  assert.deepEqual(writes[1]!.patch.defaultGroup, null, '空串＝清掉')
  assert.equal(app.viewSetGroup(owner, '', 'someProp', undefined, false), true, '按属性分段也写进同一格')
  assert.deepEqual(writes.at(-1)?.patch, { defaultGroup: 'someProp' })
  assert.equal(toasts.length, 0)

  // children 源：大纲行住在真树上，没有分段位
  const plain = mkBlock('普通')
  plain.id = 'pg'
  const plainOwners: OwnerStore = { ...owners, read: () => ({ views: [] }), write: () => {} }
  const app2 = viewConfigCommands({ ...d, owners: plainOwners })
  assert.equal(app2.viewSetGroup({ kind: 'block', blockId: 'pg' }, '', 'hostPage', undefined, false), false)
  assert.equal(toasts.length >= 1, true, '要说一句话')
})
