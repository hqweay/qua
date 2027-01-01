/**
 * **视图配置与记录层**（`core/view.ts`）＋「非大纲视图让位」的两条结构判据。
 *
 * 断言口径尽量贴用户能看见的性质：
 *   · 配置坏了 ⇒ 退回大纲（不是「块打不开」）；
 *   · 视图只回答「怎么看」：删它/换它**一个字节的记录都不碰**；
 *   · children 源的行＝直接子块，容器自己不是行；
 *   · 表头排序只改**显示序**，`children` 顺序不变；
 *   · number 按数值排（不退化成字典序），空值永远最后。
 *
 * ⚠️ 这里刻意不测 UI：`ui/view-table.ts` 的形状由真浏览器冒烟（T151+）验，
 *    单测只钉模型与纯函数——那才是「换个渲染器也不会错」的那一半。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ACTIVE_VIEW_PROP,
  VIEWS_PROP,
  activeView,
  activeViewId,
  axesFor,
  canonicalViews,
  cardCoverRatioOf,
  cardLayoutOf,
  childrenRecords,
  cloneSubtree,
  CREATED_COLUMN,
  displayPropsOfRaw,
  displayRowPropId,
  displayRowPropIds,
  defaultDisplayPropsFor,
  defaultWidthOf,
  ENGINE_CREATED,
  ENGINE_MODIFIED,
  fieldTextOf,
  hasChildrenViewBody,
  isMultiValueKey,
  randomRankOf,
  MATCHED_COLUMN,
  MODIFIED_COLUMN,
  PATH_COLUMN,
  REF_COUNT_COLUMN,
  SHARED_TAGS_COLUMN,
  TAGS_COLUMN,
  sortValueOf,
  isViewRoot,
  isViewsValue,
  listTableOf,
  mkPropDef,
  ownFieldIds,
  readViews,
  removeView,
  renameView,
  resolveRows,
  maskIdsOf,
  slicedSpec,
  sortListRows,
  sortRecords,
  sourceOf,
  storedKindsFor,
  defaultKindFor,
  mkQueryBlock,
  structureGroupsOf,
  upsertView,
  viewNameOf,
  visibleRows,
  withDisplay,
  withFilter,
  withGroup,
  withColumnWidths,
  withTabsDirection,
  withCardsPreset,
  withCardsColumns,
  withCardsGroupDirection,
  withCardsMasonry,
  withGalleryCover,
  withGalleryCoverProp,
  withGalleryCoverRatio,
  withGalleryTitle,
  coverAssetOf,
  withListSort,
  withSort,
  withStructureGroup,
  type Block,
  type SortKey,
  type ViewConfig,
  type ViewRecord,
} from '../src/core/index.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { parseWorkspace, WORKSPACE_VERSION } from '../src/core/storage/shape.ts'

/* ------------------------------------------------------------ 夹具 */

const mk = (id: string, text: string, children: Block[] = [], props?: Record<string, unknown>): Block => ({
  id,
  content: textRuns(text),
  children,
  created: 1000,
  modified: 1000,
  ...(props ? { props } : {}),
})

/** 一棵「页 + 5 个子块」的小树，子块带属性定义 id 的值 */
function pageWith5(): { root: Block; defs: Block[] } {
  // `select` 的值是**选项块 id**（选项＝定义块的子块），不是选项名
  const todo = mk('c-todo', '待办')
  const done = mk('c-done', '完成')
  const status = mkPropDef('状态', 'select')
  status.children = [todo, done]
  const score = mkPropDef('评分', 'number')
  const rows = [
    mk('r1', '一', [], { [status.id]: todo.id, [score.id]: 3 }),
    mk('r2', '二', [], { [status.id]: done.id, [score.id]: 10 }),
    mk('r3', '三', [], {}),
    mk('r4', '四', [], { [score.id]: 2 }),
    mk('r5', '五', [], { [score.id]: 9 }),
  ]
  const root = mk('root', '路线图', rows)
  return { root, defs: [status, score] }
}

function kbOf(blocks: Block[]): { kb: MemoryKb; store: BlockStore } {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  return { kb, store }
}

/* ------------------------------------------------------------ 读：配置 */

test('readViews：逐项校验，坏项只丢这一项（不抛、不连坐）', () => {
  const b = mk('b', '', [], {
    [VIEWS_PROP]: [
      { id: 'v1', kind: 'table', displayProps: ['p1'], table: { widths: { title: 260 } } },
      { id: 'v2', kind: 'telepathy' }, // 未知 kind
      { id: 'v1', kind: 'table' }, // 重复 id：丢后者
      { kind: 'table' }, // 没有 id
      'nope', // 不是对象
    ],
  })
  const views = readViews(b)
  assert.deepEqual(
    views.map((v) => v.id),
    ['v1'],
    `只保留能读的那一项：${JSON.stringify(views)}`,
  )
  assert.deepEqual(views[0]!.table?.widths, { title: 260 }, '列宽原样留下')
  assert.deepEqual(views[0]!.displayProps, ['p1'], '显示白名单原样留下')
})

test('canonicalViews：只保留 kind 对应的那份子配置（table 不把卡片配置带走）', () => {
  const views = canonicalViews(
    [{ id: 'v', kind: 'table', displayProps: ['tags'], cards: { showEmpty: true }, name: '表' }],
    { kind: 'children', blockId: 'n' },
  )
  assert.equal(views.length, 1)
  assert.equal(views[0]!.cards, undefined, 'table 视图不该带着卡片配置')
  assert.deepEqual(views[0]!.displayProps, ['tags'], '显示白名单是 table 视图自己的')
  assert.equal(views[0]!.name, '表')
})

test('canonicalViews：查询源 ＋ 思维导图 ⇒ 丢弃（v1 导图只接子树）', () => {
  const q = mk('q', '查询', [], { _query: { where: { all: [] } } })
  const raw = [{ id: 'v-map', kind: 'mindmap' }, { id: 'v-t', kind: 'table' }]
  assert.deepEqual(
    canonicalViews(raw, sourceOf(q)).map((v) => v.id),
    ['v-t'],
    '查询源里不该出现导图（它没有整棵子树可画）',
  )
  const normal = mk('n', '普通块')
  assert.deepEqual(
    canonicalViews(raw, sourceOf(normal)).map((v) => v.id),
    ['v-map', 'v-t'],
    'children 源两种都留',
  )
})

test('activeView：缺失 / 指向不存在的 id ⇒ 大纲（null），不猜第一项', () => {
  const none = mk('a', '')
  assert.equal(activeView(none), null, '没有 _views ⇒ 大纲')
  const dangling = mk('b', '', [], { [VIEWS_PROP]: [{ id: 'v1', kind: 'table' }], [ACTIVE_VIEW_PROP]: 'gone' })
  assert.equal(activeView(dangling), null, '指向不存在的 id ⇒ 大纲')
  assert.equal(activeViewId(dangling), '')
  const ok = mk('c', '', [], { [VIEWS_PROP]: [{ id: 'v1', kind: 'table' }], [ACTIVE_VIEW_PROP]: 'v1' })
  assert.equal(activeView(ok)?.id, 'v1')
  assert.equal(isViewRoot(ok), true, '有激活视图 ⇒ 是视图宿主')
  assert.equal(isViewRoot(none), false, '没有 ⇒ 不是')
  const q = mk('q', '查询', [], { _query: { where: { all: [] } } })
  assert.equal(isViewRoot(q), true, '查询块无论有没有激活视图都是视图宿主')
})

test('viewsBroken 与 isViewsValue：形状判据只有一份（落盘校验与读路径共用）', () => {
  assert.equal(isViewsValue([{ id: 'a' }]), true)
  assert.equal(isViewsValue('x'), false)
  assert.equal(isViewsValue([1]), false, '元素不是对象 ⇒ 不是一份视图列表')
})

test('落盘形状：接受 `_views` / `_activeView`；容器形状坏了判 corrupt', () => {
  const base = (props: Record<string, unknown>) => ({
    version: WORKSPACE_VERSION,
    activeId: 'r',
    savedAt: 1,
    blocks: [{ id: 'r', content: [], children: [], created: 1, modified: 1, props }],
  })
  const ok = parseWorkspace(JSON.stringify(base({ [VIEWS_PROP]: [{ id: 'v', kind: 'table' }], [ACTIVE_VIEW_PROP]: 'v' })))
  assert.equal(ok.status, 'ok', '带视图配置的库要能读')
  const bad = parseWorkspace(JSON.stringify(base({ [VIEWS_PROP]: 'not-a-list' })))
  assert.equal(bad.status, 'corrupt', '`_views` 不是列表 ⇒ 这份字节读不了')
  const badActive = parseWorkspace(JSON.stringify(base({ [ACTIVE_VIEW_PROP]: 42 })))
  assert.equal(badActive.status, 'corrupt', '`_activeView` 不是字符串 ⇒ 同上')
  // 逐项坏（kind 不认识）**不**判 corrupt：读作大纲，块照样打得开
  const softBad = parseWorkspace(JSON.stringify(base({ [VIEWS_PROP]: [{ id: 'v', kind: 'telepathy' }] })))
  assert.equal(softBad.status, 'ok', '一项坏了不该让整个库打不开')
})

test('viewNameOf：用户改过名用他的，没有就按 kind 给默认名', () => {
  assert.equal(viewNameOf({ id: 'a', kind: 'table' }, (k) => `kind:${k}`), 'kind:table')
  assert.equal(viewNameOf({ id: 'a', kind: 'table', name: '  本周  ' }, () => 'x'), '本周')
})

/* ------------------------------------------------------------ 源与记录 */

test('sourceOf：`_query` ⇒ 查询源；否则 children 源', () => {
  const q = mk('q', '', [], { _query: { where: { all: [] } } })
  assert.deepEqual(sourceOf(q), { kind: 'query', spec: { where: { all: [] } } })
  assert.deepEqual(sourceOf(mk('n', '普通')), { kind: 'children', blockId: 'n' })
})

test('sourceOf：查询源优先于正文引用（引用块形状不能把查询块变成露面）', () => {
  const q = mk('q', '', [], { _query: { where: { all: [] } } })
  q.content = [{ id: 'r1', t: 'ref', to: 'x' }]
  assert.deepEqual(sourceOf(q), { kind: 'query', spec: { where: { all: [] } } })
})

test('sourceOf／视图：SQL 源与条件源分开；兼容视图只有 table/chart，图表配置住 chart view', () => {
  const spec = { kind: 'sql' as const, sql: 'select 1', params: { a: 'x' } }
  const q = mk('sq', '', [], {
    _query: spec,
    _views: [
      { id: 'v1', kind: 'chart', chart: { echarts: { series: [{ type: 'bar', link: 'https://x' }], title: { text: 't', link: 'https://x' } } } },
      { id: 'v2', kind: 'cards' },
      { id: 'v3', kind: 'table' },
    ],
  })
  assert.deepEqual(sourceOf(q), { kind: 'sql', spec })
  assert.equal(defaultKindFor({ kind: 'sql', spec }), 'table')
  assert.deepEqual(storedKindsFor({ kind: 'sql', spec }), ['table', 'chart'])
  const views = readViews(q)
  assert.deepEqual(views.map((v) => [v.id, v.kind]), [['v1', 'chart'], ['v3', 'table']])
  assert.equal(JSON.stringify(views[0]!.chart?.echarts).includes('https://x'), false, '危险键由图表校验器过滤')
  const series = views[0]!.chart?.echarts?.series as { type?: string }[]
  assert.equal(series[0]!.type, 'bar')
  const block = mkQueryBlock({
    name: 'x',
    spec: { kind: 'sql', sql: '  select 1  ', params: { b: '2', a: '1' } },
    views: [{ id: 'c', kind: 'chart', chart: { echarts: { series: [{ type: 'bar' }] } } }],
    activeView: 'c',
  })
  assert.deepEqual(block.props?._query, { kind: 'sql', sql: 'select 1', params: { a: '1', b: '2' } })
  assert.equal((block.props!._views as ViewConfig[])[0]!.kind, 'chart')
  assert.equal(block.props?._activeView, 'c')
})

test('childrenRecords：行＝直接子块，顺序＝children 顺序，容器自己不是一行', () => {
  const { root } = pageWith5()
  const { kb } = kbOf([root])
  const rows = childrenRecords('root', kb)
  assert.deepEqual(
    rows.map((r) => r.block.id),
    ['r1', 'r2', 'r3', 'r4', 'r5'],
    '5 个直接子块＝5 行',
  )
  assert.ok(
    rows.every((r) => r.block.id !== 'root'),
    '容器是表标题，不是一行',
  )
  assert.equal(rows[0]!.path.length, 1, 'children 源的面包屑是 [容器]')
  assert.equal(rows[0]!.path[0]!.id, 'root')
  assert.equal(rows[0]!.title, '一', '标题是正文的纯文本投影')
})

test('记录的值投影：靠类型声明拥有的槽补缺省并归一（补投影，不改盘）', () => {
  const quote = mk('q1', '引述', [], { _type: 'core/quote' })
  const code = mk('c1', '代码', [], { _type: 'core/code', _lang: 'ts' })
  const plain = mk('p1', '普通')
  const root = mk('root', '', [quote, code, plain])
  const { kb } = kbOf([root])
  const rows = childrenRecords('root', kb)
  assert.equal(rows[0]!.values._callout, 'quote', '缺键＝缺省类型（分组不落「未设置」）')
  assert.equal(rows[1]!.values._lang, 'typescript', '别名归一：分组键与选项 id 同源')
  assert.deepEqual(Object.keys(rows[2]!.values), [], '普通块不凭空多出系统槽')
  assert.equal(quote.props?._callout, undefined, '补的是投影不是数据：盘上仍没有这一格')
})

test('childrenRecords：软删的子块不出行（不是显示一片空行）', () => {
  const { root } = pageWith5()
  root.children[2] = { ...root.children[2]!, props: { _deletedAt: 5 } }
  const { kb } = kbOf([root])
  assert.deepEqual(
    childrenRecords('root', kb).map((r) => r.block.id),
    ['r1', 'r2', 'r4', 'r5'],
    '被删的块跳过',
  )
})

test('childrenRecords：注入的派生读面优先于属性袋（汇总值不在 values 里）', () => {
  const { root } = pageWith5()
  const { kb } = kbOf([root])
  // 模拟装配层：这一批记录里 `progress` 是汇总值（不落盘，只有 read 读得到）
  const rows = childrenRecords('root', kb, (_block, key) => (key === 'progress' ? 0.5 : undefined))
  assert.equal(rows[0]!.read?.('progress'), 0.5, '记录带派生读面')
  assert.equal(fieldTextOf(rows[0]!, 'progress'), '0.5', '表文本先问派生读面')
  assert.equal(sortValueOf(rows[0]!, 'progress'), 0.5, '排序值同一条读路径')
  assert.equal(rows[0]!.values.progress, undefined, '不把派生值塞进 values（不落盘的投影）')
})

test('resolveRows：每条命中都是一行（父子同时命中不折叠）；排除查询块自己', () => {
  const parent = mk('p', '父')
  const child = mk('c', '子')
  const q = mk('q', '查询块')
  const { kb } = kbOf([{ ...parent, children: [child] }, q])
  const rows = resolveRows([{ blockId: 'p' }, { blockId: 'c' }, { blockId: 'q' }, { blockId: 'ghost' }], kb, { excludeId: 'q' })
  assert.deepEqual(
    rows.map((r) => r.block.id),
    ['p', 'c'],
    '父子各一行；查询块自己与找不到的 id 都不出',
  )
  assert.equal(rows[1]!.path[0]!.id, 'p', '命中的面包屑是祖先链（根→父）')
})

/* ------------------------------------------------------------ 列 */

test('defaultDisplayPropsFor：children 源看子块实际拥有的属性（只取一次），一个都没有才给兜底', () => {
  const { root, defs } = pageWith5()
  const { kb } = kbOf([root, ...defs])
  const keys = defaultDisplayPropsFor({ kind: 'children', blockId: 'root' }, kb)
  assert.ok(!keys.includes('title'), '标题不在清单里——它是行身份，渲染器自己放')
  assert.ok(keys.includes(defs[0]!.id), `子块的属性要进显示：${JSON.stringify(keys)}`)
  assert.ok(keys.includes(defs[1]!.id))

  const empty = mk('e', '空容器', [mk('x', '没有属性')])
  const { kb: kb2 } = kbOf([empty])
  const fallback = defaultDisplayPropsFor({ kind: 'children', blockId: 'e' }, kb2)
  // 兜底只放真有内容的一键：系统元数据（子块数/创建/修改/路径）退成显示面板里的可加项
  assert.deepEqual(fallback, ['tags'], '没有属性 ⇒ tags')
})

test('displayPropsOfRaw：标题不在清单里，其余按 key 去重；坏输入给空清单', () => {
  assert.deepEqual(displayPropsOfRaw(['modified', 'tags']), ['modified', 'tags'], '按传入序保留')
  assert.deepEqual(displayPropsOfRaw(['title', 'tags', 'tags']), ['tags'], '标题恒被摘掉（它是行身份）、重复键丢一份')
  assert.deepEqual(displayPropsOfRaw('not-an-array'), [], '坏输入不炸（调用方要自己挡非数组）')
})

test('displayProps：白名单在场＝覆写（空数组＝只标题），清掉回到缺省', () => {
  const view: ViewConfig = { id: 'v', kind: 'table' }
  const custom = withDisplay(view, ['tags'])
  assert.deepEqual(custom.displayProps, ['tags'])
  // 空数组是合法值（只标题），不是「没配」——两种状态必须只有一种写法
  assert.deepEqual(withDisplay(custom, []).displayProps, [])
  assert.equal(withDisplay(custom, null).displayProps, undefined, 'null ＝ 清掉，回到缺省')
  assert.equal(view.displayProps, undefined, '不改原视图')
})

test('canonicalViews：轴按矩阵收——不认那一轴的看法，写进来的格子被丢', () => {
  const child = { kind: 'children', blockId: 'x' } as const
  const query = { kind: 'query', spec: { where: { any: [] } } } as const

  // cards 的 sort／displayProps 存活（220 代价登记的兑现：不再读 table.sort）
  const [card] = canonicalViews(
    [{ id: 'a', kind: 'cards', sort: [{ by: 'p1', dir: 'desc' }], displayProps: ['p1'] }],
    child,
  )
  assert.deepEqual(card!.sort, [{ by: 'p1', dir: 'desc' }], '卡片的显示排序是真配置了')
  assert.deepEqual(card!.displayProps, ['p1'])

  // 页签不认 group（旧形状「换视图种类键还在」撤掉：残留就是死配置）
  const [tabs] = canonicalViews([{ id: 'b', kind: 'tabs', groupBy: 'p1', sort: [{ by: 'p1', dir: 'asc' }] }], child)
  assert.equal(tabs!.groupBy, undefined, '页签不分组')
  assert.equal(tabs!.sort, undefined, '页签不排序')

  // children 记录视图认 filter（显示掩码语义）；list-table/mindmap 不认
  const [tbl] = canonicalViews([{ id: 'c', kind: 'table', filter: { any: [] } }], child)
  assert.ok(tbl!.filter, 'children 记录视图的 filter 是显示掩码')
  const [list] = canonicalViews([{ id: 'd', kind: 'list-table', filter: { any: [] } }], child)
  assert.equal(list!.filter, undefined, '结构映射表不筛')

  // query 源的 calendar 认 filter＋display，不认 sort（日期即序）
  const [cal] = canonicalViews(
    [{ id: 'e', kind: 'calendar', calendar: { dateBy: '_date' }, filter: { any: [] }, displayProps: ['p1'], sort: [{ by: 'p1', dir: 'asc' }], groupBy: 'p1' }],
    query,
  )
  assert.ok(cal!.filter)
  assert.deepEqual(cal!.displayProps, ['p1'])
  assert.equal(cal!.sort, undefined, '日历不排序')
  assert.equal(cal!.groupBy, undefined, '日历不分组')
  assert.ok(axesFor(query, 'calendar').includes('time'), '日历认时间轴')
  const [cal2] = canonicalViews(
    [{ id: 'f', kind: 'calendar', calendar: { dateBy: '_date', endBy: 'p2', mode: 'week', showUndated: true } }],
    query,
  )
  assert.equal(cal2!.calendar?.endBy, 'p2', '结束列落盘')
  assert.equal(cal2!.calendar?.mode, 'week', '粒度落盘')
  const [calPt] = canonicalViews(
    [{ id: 'f2', kind: 'calendar', calendar: { dateBy: '_date', pointBy: 'p3' } }],
    query,
  )
  assert.equal(calPt!.calendar?.pointBy, 'p3', '时间点兜底列落盘')
  const [calPt2] = canonicalViews(
    [{ id: 'f3', kind: 'calendar', calendar: { dateBy: '_date', pointBy: '' } }],
    query,
  )
  assert.equal(calPt2!.calendar?.pointBy, undefined, '空时间点列丢掉，不画不存在的兜底')
  const [cal3] = canonicalViews([{ id: 'g', kind: 'calendar', calendar: { dateBy: '_date', mode: 'nope' } }], query)
  assert.equal(cal3!.calendar?.mode, undefined, '坏粒度丢掉，不画未知尺度')
})

test('保留列 path／refCount／matched／sharedTags：文本与排序值都认它们', () => {
  const page = mk('p', '路线图')
  const mid = mk('m', '第一季')
  const rec: ViewRecord = {
    block: mk('r', '做一件事', [], { created: 1000, modified: 2_000 }),
    path: [page, mid],
    title: '做一件事',
    tags: [],
    values: {},
    derived: { [REF_COUNT_COLUMN]: 3, [MATCHED_COLUMN]: '做这件事', [SHARED_TAGS_COLUMN]: ['甲', '乙'] },
  }
  assert.equal(fieldTextOf(rec, PATH_COLUMN), '路线图 / 第一季', '路径＝祖先显示名拼接（不含自己）')
  assert.equal(fieldTextOf(rec, REF_COUNT_COLUMN), '3', '引用次数按数转文本')
  assert.equal(fieldTextOf(rec, MATCHED_COLUMN), '做这件事', '命中词原样')
  assert.equal(fieldTextOf(rec, SHARED_TAGS_COLUMN), '甲 乙', '共同标签按空格连接')
  assert.deepEqual(sortValueOf(rec, REF_COUNT_COLUMN), 3, '引用次数排序值是数字（不是串）')

  // 没有派生值时给空串而不是 0：0 次引用与「这个源不提供这一列」是两件事
  const bare: ViewRecord = { ...rec, derived: undefined }
  assert.equal(fieldTextOf(bare, REF_COUNT_COLUMN), '')
  assert.equal(fieldTextOf(bare, MATCHED_COLUMN), '')
  assert.equal(fieldTextOf(bare, SHARED_TAGS_COLUMN), '')

  // 引用次数按数值排（9 < 10；按串排会得到 10 < 9）
  const nine = { ...bare, block: mk('n', '九'), derived: { [REF_COUNT_COLUMN]: 9 } }
  const ten = { ...bare, block: mk('t', '十'), derived: { [REF_COUNT_COLUMN]: 10 } }
  assert.deepEqual(
    sortRecords([ten, nine], [{ by: REF_COUNT_COLUMN, dir: 'asc' }]).map((r) => r.block.id),
    ['n', 't'],
  )
  assert.ok(defaultWidthOf(PATH_COLUMN) >= 140 && defaultWidthOf(REF_COUNT_COLUMN) >= 60, '保留列要有能看的默认宽度')
})

/* ------------------------------------------------------------ 排序 */
test('sortRecords：number 按数值排（10 在 9 后面），空值永远最后', () => {
  const { root, defs } = pageWith5()
  const { kb } = kbOf([root, ...defs])
  const score = defs[1]!.id
  const asc = sortRecords(childrenRecords('root', kb), [{ by: score, dir: 'asc' }])
  assert.deepEqual(
    asc.map((r) => r.block.id),
    ['r4', 'r1', 'r5', 'r2', 'r3'],
    `2 < 3 < 9 < 10，未填的最后：${asc.map((r) => r.block.id)}`,
  )
  const desc = sortRecords(childrenRecords('root', kb), [{ by: score, dir: 'desc' }])
  assert.deepEqual(
    desc.map((r) => r.block.id),
    ['r2', 'r5', 'r1', 'r4', 'r3'],
    '降序时空值仍在最后（它不是「最大的值」，是「还没有」）',
  )
})

test('sortRecords：`_date` 读**所属的那一天**（行自己不是日记时沿 path 找最近的一天）', () => {
  const day = (id: string, date: string): Block => mk(id, '', [], { _date: date })
  const rec = (block: Block, path: readonly Block[]): ViewRecord => ({
    block,
    path,
    title: block.id,
    tags: [],
    values: {},
    derived: undefined,
  })
  // 日记下的任务：自己没有 `_date`，住哪一天下面，那一天就是它的日志时间
  const underD1 = rec(mk('t1', '任务'), [day('d1', '2026-10-19')])
  const underD2 = rec(mk('t2', '任务'), [day('d2', '2026-10-21')])
  assert.equal(sortValueOf(underD1, '_date'), '2026-10-19')
  assert.deepEqual(
    sortRecords([underD1, underD2, rec(mk('t3', '不在任何一天下'), [])], [{ by: '_date', dir: 'desc' }]).map(
      (r) => r.block.id,
    ),
    ['t2', 't1', 't3'],
    '没有日期坐标的行缺槽排最后',
  )
})

test('sortRecords：created／modified 按配置生效（面板写得进，渲染就要排得动）', () => {
  const rec = (id: string, created: number, modified: number): ViewRecord => ({
    block: { ...mk(id, id), created, modified },
    path: [],
    title: id,
    tags: [],
    values: {},
  })
  const a = rec('a', 300, 100)
  const b = rec('b', 100, 300)
  const c = rec('c', 200, 200)
  assert.deepEqual(
    sortRecords([a, b, c], [{ by: CREATED_COLUMN, dir: 'asc' }]).map((r) => r.block.id),
    ['b', 'c', 'a'],
    '创建时间升序：面板写进来的保留键不会被渲染层丢掉',
  )
  assert.deepEqual(
    sortRecords([a, b, c], [{ by: MODIFIED_COLUMN, dir: 'desc' }]).map((r) => r.block.id),
    ['b', 'c', 'a'],
    '修改时间降序同一份取值（块字段，不是属性袋）',
  )
})

test('displayRowPropId：时间列键桥到引擎属性行 id，其余原样（卡片/大纲的白名单读这一份）', () => {
  assert.equal(displayRowPropId(CREATED_COLUMN), ENGINE_CREATED)
  assert.equal(displayRowPropId(MODIFIED_COLUMN), ENGINE_MODIFIED)
  assert.equal(displayRowPropId('def-score'), 'def-score', '普通属性键原样')
  assert.deepEqual(
    displayRowPropIds([TAGS_COLUMN, CREATED_COLUMN, PATH_COLUMN, 'def-score']),
    [ENGINE_CREATED, 'def-score'],
    '行面上没有物件的键（标签/路径）不进块下行',
  )
  assert.equal(displayRowPropIds(undefined), undefined, '白名单缺省 ⇒ 不覆写')
})

test('sortRecords：random 用共用哈希（同种子同一序，刷新不洗牌）', () => {
  const { root, defs } = pageWith5()
  const { kb } = kbOf([root, ...defs])
  const rows = childrenRecords('root', kb)
  const ids = (sort: readonly SortKey[]): string[] => sortRecords(rows, sort).map((r) => r.block.id)
  const once = ids([{ by: 'random', dir: 'asc' }])
  assert.deepEqual(ids([{ by: 'random', dir: 'asc' }]), once, '同一份配置 ⇒ 同一序（刷新/重开不换一批）')
  const expected = [...rows]
    .sort((a, b) => randomRankOf(a.block.id, undefined) - randomRankOf(b.block.id, undefined))
    .map((r) => r.block.id)
  assert.deepEqual(once, expected, '与成员排序共用同一份哈希（不是第二套洗牌）')
  assert.equal(sortValueOf(rows[0]!, 'random'), randomRankOf(rows[0]!.block.id, undefined), '列面取值也是同一个序值')
  const seeded = ids([{ by: 'random', dir: 'asc', seed: 42 }])
  const seededExpected = [...rows]
    .sort((a, b) => randomRankOf(a.block.id, 42) - randomRankOf(b.block.id, 42))
    .map((r) => r.block.id)
  assert.deepEqual(seeded, seededExpected, '种子是键的一部分')
})

test('canonicalViews：排序键的 seed 原样落盘（random 的确定性序可表达）', () => {
  const [v] = canonicalViews(
    [{ id: 'v', kind: 'cards', sort: [{ by: 'random', dir: 'asc', seed: 42 }] }],
    { kind: 'children', blockId: 'n' },
  )
  assert.deepEqual(v!.sort, [{ by: 'random', dir: 'asc', seed: 42 }])
})

test('sortRecords：相等元素保持来源顺序（稳定），且不产新数组元素', () => {
  const { root, defs } = pageWith5()
  const { kb } = kbOf([root, ...defs])
  const rows = childrenRecords('root', kb)
  const before = rows.map((r) => r.block.id)
  const sorted = sortRecords(rows, [{ by: 'children', dir: 'asc' }])
  assert.deepEqual(
    sorted.map((r) => r.block.id),
    ['r1', 'r2', 'r3', 'r4', 'r5'],
    '全部相等（都没有子块）⇒ 原序',
  )
  assert.deepEqual(rows.map((r) => r.block.id), before, '排序不改入参')
})

test('withSort：写顶层显示序，多键数组序即优先级；其余配置原样', () => {
  const view: ViewConfig = { id: 'v', kind: 'table', table: { widths: { title: 260 } } }
  const next = withSort(view, [
    { by: 'p1', dir: 'desc' },
    { by: 'title', dir: 'asc' },
  ])
  assert.deepEqual(next.sort, [
    { by: 'p1', dir: 'desc' },
    { by: 'title', dir: 'asc' },
  ], '多键按数组序')
  assert.deepEqual(next.table?.widths, { title: 260 }, '布局元数据原样')
  assert.deepEqual(withSort(next, []).sort, undefined, '取消排序＝删掉那一格，不留空数组')
})

/* ------------------------------------------------------------ 复制与「让位」 */

test('复制：普通块保留 `_views`/`_activeView`（副本的子块也一起复制）；查询块副本一并剔除', () => {
  const normal = mk('n', '容器', [], {
    [VIEWS_PROP]: [{ id: 'v', kind: 'table' }],
    [ACTIVE_VIEW_PROP]: 'v',
  })
  const copy = cloneSubtree(normal).block
  assert.equal(readViews(copy).length, 1, '普通块副本的视图仍然成立')
  assert.equal(activeView(copy)?.id, 'v')

  const q = mk('q', '查询', [], { _query: { where: { all: [] } }, [VIEWS_PROP]: [{ id: 'v', kind: 'table' }], [ACTIVE_VIEW_PROP]: 'v' })
  const qCopy = cloneSubtree(q).block
  assert.equal(qCopy.props?._query, undefined, '副本没有查询源')
  assert.equal(qCopy.props?.[VIEWS_PROP], undefined, '没有源的视图配置也一起剔除')
  assert.equal(qCopy.props?.[ACTIVE_VIEW_PROP], undefined)
})

test('viewRootId：那一行的子块不画（由视图宿主画），且折叠三角不撒谎', () => {
  const { root } = pageWith5()
  const doc = { roots: [root], folded: {} }
  assert.equal(visibleRows(doc).length, 6, '默认：根 ＋ 5 个子块')
  const withView = visibleRows({ ...doc, viewRootId: 'root' })
  assert.equal(withView.length, 1, '有激活视图：正文只画根行')
  assert.equal(withView[0]!.block.id, 'root')
  assert.equal(withView[0]!.hasChildren, false, '此刻子块在别处展开着 ⇒ 不给折叠三角')
  assert.equal(withView[0]!.hidden, false, '根行本身必须可见')
})

test('bodyHosts：children 源激活视图的身体替换子块行——判据给了才让位', () => {
  const { root } = pageWith5()
  root.props = { ...root.props, [VIEWS_PROP]: [{ id: 'v', kind: 'tabs' }], [ACTIVE_VIEW_PROP]: 'v' }
  const doc = { roots: [root], folded: {} }
  // 没有画身体的编辑器（不给判据）：子块照常画——不画身体的里层编辑器靠这条不丢内容
  assert.equal(visibleRows(doc).length, 6, '不给判据：子块照常画')
  // 给了判据（这一屏真会画页签身体）：只画根行，子块行让位
  const rows = visibleRows(doc, { bodyHosts: hasChildrenViewBody })
  assert.equal(rows.length, 1, '页签身体替换子块行')
  assert.equal(rows[0]!.block.id, 'root')
  assert.equal(rows[0]!.hasChildren, false, '子块在身体里 ⇒ 不给子块折叠三角')
  // 记录型同样替换（与页签同一条形状）：表格激活时子块行也让位
  root.props![VIEWS_PROP] = [{ id: 'v2', kind: 'table' }, { id: 'v', kind: 'tabs' }]
  root.props![ACTIVE_VIEW_PROP] = 'v2'
  assert.equal(visibleRows(doc, { bodyHosts: hasChildrenViewBody }).length, 1, '记录型视图同样替换子块行')
  // 切回大纲（无激活视图）：子块行回来
  root.props![ACTIVE_VIEW_PROP] = ''
  assert.equal(visibleRows(doc, { bodyHosts: hasChildrenViewBody }).length, 6, '无激活视图：子块照常画')
})

test('属性定义的子块进正文：那是说明文档，与内容行同构（选项早已搬出 children）', () => {
  const note = mk('note', '定义的说明：只填年份')
  const def = mk('def', '上映年份', [note], { _kind: 'date' })
  const doc = { roots: [def], folded: {} }
  const rows = visibleRows(doc)
  assert.deepEqual(rows.map((r) => r.block.id), ['def', 'note'], '定义块的 children 是内容，不再被整棵摘掉')
  assert.equal(rows[0]!.hasChildren, true, '有子块 ⇒ 给折叠三角（能收起说明）')
  assert.equal(rows[1]!.depth, 1)
})

test('ownFieldIds 是 defaultColumns 的输入：只认块自己的槽（不扫全库）', () => {
  const { root } = pageWith5()
  const ids = ownFieldIds(root.children[0]!)
  assert.equal(ids.length, 2, `第一行有两个属性：${JSON.stringify(ids)}`)
})

/* ------------------------------------------------------------ 大纲 → 表格（结构映射） */

/** 一棵两层样例树：容器 ＋ 3 个直接子块（表头），它们的孩子就是各列的项 */
function listTree(): Block {
  return mk('root', '产品', [
    mk('r1', '名称', [mk('c11', '键盘'), mk('c12', '鼠标')]),
    mk('r2', '价格', [mk('c21', '399')]),
    mk('r3', '库存', [mk('c31', '12'), mk('c32', '40', [mk('d321', '备注')])]),
  ])
}

test('listTableOf：表头＝一级子块、一列＝它的孩子、行数＝max(每列项数)', () => {
  const root = listTree()
  const { kb } = kbOf([root])
  const table = listTableOf('root', kb)
  assert.equal(table.root?.id, 'root', '表标题＝容器自己（它不是一列）')
  assert.deepEqual(
    table.columns.map((c) => c.id),
    ['r1', 'r2', 'r3'],
    '表头就是直接子块，顺序＝children 顺序',
  )
  assert.equal(table.rows.length, 2, '行数＝最长的那一列（名称 2 项 / 库存 2 项）')
  assert.deepEqual(
    table.rows[0]!.cells.map((c) => c?.block.id ?? null),
    ['c11', 'c21', 'c31'],
    '第 j 行＝每列各取第 j 项（按位置对齐，不按名字）',
  )
  assert.deepEqual(
    table.rows[1]!.cells.map((c) => c?.block.id ?? null),
    ['c12', null, 'c32'],
    '某一列少一项 ⇒ 那一格空着，别的列不错位',
  )
  assert.equal(table.rows[1]!.cells[2]!.children.length, 1, '三级起只做「可展开」，不进主表列')
})

test('listTableOf：软删的表头不出列、软删的项不占行（位置按活着的树对齐）', () => {
  const root = listTree()
  root.children[1] = { ...root.children[1]!, props: { _deletedAt: 5 } }
  const { kb } = kbOf([root])
  const table = listTableOf('root', kb)
  assert.deepEqual(
    table.columns.map((c) => c.id),
    ['r1', 'r3'],
    '被删的表头不出列',
  )
  assert.deepEqual(
    table.rows.map((r) => r.cells.map((c) => c?.block.id ?? null)),
    [
      ['c11', 'c31'],
      ['c12', 'c32'],
    ],
    '剩下的列按活着的树重新对齐',
  )

  const grand = listTree()
  grand.children[0] = {
    ...grand.children[0]!,
    children: [grand.children[0]!.children[0]!, { ...grand.children[0]!.children[1]!, props: { _deletedAt: 5 } }],
  }
  const { kb: kb2 } = kbOf([grand])
  const t2 = listTableOf('root', kb2)
  assert.equal(t2.rows[0]!.cells[0]!.block.id, 'c11', '被删的项跳过（剩下的按位置重新排）')
  assert.equal(t2.rows[1]!.cells[0], null, '名称那一列只剩一项 ⇒ 第 2 行左侧空着')
})

test('structureGroupsOf：组＝一级子块（有身份）、记录＝它的孩子、空组保留、软删两边都跳过', () => {
  const root = listTree()
  const { kb } = kbOf([root])
  const groups = structureGroupsOf('root', kb)
  assert.deepEqual(
    groups.map((g) => g.block.id),
    ['r1', 'r2', 'r3'],
    '组就是容器的直接子块，顺序＝children 顺序（没有第二份组序）',
  )
  assert.deepEqual(
    groups[0]!.records.map((r) => r.block.id),
    ['c11', 'c12'],
    '记录＝组里的直接子块',
  )
  assert.deepEqual(
    groups[0]!.records[0]!.path.map((b) => b.id),
    ['root', 'r1'],
    '记录的路径到组块为止（它属于那一组，不是容器的直接子块）',
  )
  assert.deepEqual(
    groups.map((g) => g.block.id),
    listTableOf('root', kb).columns.map((c) => c.id),
    '结构映射表与结构分组共用同一份派生（两处各取一次树必漂）',
  )

  // 空组保留：它就是一个真实子块（还能拖卡进去），不像按值分组那样「合成空列」
  const emptyRoot = mk('root', '空组', [mk('g1', '一组')])
  const { kb: kb2 } = kbOf([emptyRoot])
  const empty = structureGroupsOf('root', kb2)
  assert.equal(empty.length, 1)
  assert.deepEqual(empty[0]!.records, [], '有子块但没内容 ⇒ 组还在')

  // 软删：组与记录都跳过（否则组里出现打不开的块）
  const deleted = listTree()
  deleted.children[1] = { ...deleted.children[1]!, props: { _deletedAt: 5 } }
  deleted.children[0] = {
    ...deleted.children[0]!,
    children: [deleted.children[0]!.children[0]!, { ...deleted.children[0]!.children[1]!, props: { _deletedAt: 5 } }],
  }
  const { kb: kb3 } = kbOf([deleted])
  const live = structureGroupsOf('root', kb3)
  assert.deepEqual(live.map((g) => g.block.id), ['r1', 'r3'], '被删的组不出列')
  assert.deepEqual(live[0]!.records.map((r) => r.block.id), ['c11'], '被删的卡不占位')
})

test('sortListRows：按第 k 列只改显示序、空值最后、相等保持 children 顺序；children 顺序一个字节不动', () => {
  const root = listTree()
  const { kb } = kbOf([root])
  const before = root.children.map((c) => c.id)
  const rows = listTableOf('root', kb).rows
  const sorted = sortListRows(rows, { col: 0, dir: 'desc' })
  assert.equal(sorted.length, rows.length, '排序不增不减行')
  assert.deepEqual(
    sorted.map((r) => r.cells[0]!.block.id),
    ['c12', 'c11'],
    '按第 1 列（名称）降序：鼠标 在 键盘 前面（整行跟着走，别的列不错位）',
  )
  assert.equal(sorted[0]!.cells[1], null, '整行一起搬：鼠标那一行在价格列本来就是空的')
  assert.equal(sorted[0]!.cells[2]!.block.id, 'c32', '整行一起搬：同一行的库存仍是 40')
  const byPrice = sortListRows(rows, { col: 1, dir: 'desc' })
  assert.equal(byPrice[0]!.cells[1]!.block.id, 'c21', '有值的行在前')
  assert.equal(byPrice[1]!.cells[1], null, '空值永远最后（降序也一样：它不是「最大值」）')
  assert.deepEqual(root.children.map((c) => c.id), before, '排序不改 children 顺序')
})

test('canonicalViews：结构映射表只留排序（列是位置，不是配置）；查询源里丢弃', () => {
  const views = canonicalViews(
    [{ id: 'v', kind: 'list-table', listTable: { sort: { col: 2, dir: 'desc' } }, table: { columns: [{ key: 'title' }] } }],
    { kind: 'children', blockId: 'n' },
  )
  assert.equal(views.length, 1)
  assert.deepEqual(views[0]!.listTable?.sort, { col: 2, dir: 'desc' })
  assert.equal(views[0]!.table, undefined, '结构映射表不该带着平表的列配置')
  assert.equal(
    canonicalViews([{ id: 'v', kind: 'list-table' }], { kind: 'query', spec: { where: { any: [] } } }).length,
    0,
    '查询源没有层级可映射',
  )
  assert.deepEqual(withListSort({ id: 'v', kind: 'list-table' }, undefined).listTable, undefined, '取消排序＝删掉那一格')
})

test('visibleRows：结构映射表激活时整棵子树都不进正文（行与格都在表里）', () => {
  const root = listTree()
  const doc = { roots: [root], folded: {}, viewRootId: 'root' }
  const rows = visibleRows(doc)
  assert.deepEqual(
    rows.map((r) => r.block.id),
    ['root'],
    '只画根行：一级子块（行）与二级子块（格）都不在正文里再画一遍',
  )
  assert.equal(rows[0]!.hasChildren, false, '子块在表里展开着 ⇒ 不给折叠三角')
})

/* ------------------------------------------------------------ 切片（视图级条件） */

/** 小库：评分 3/10/—/2/9；基础条件与切片各取一半，交集只剩 r1 与 r5 */
function slicedKb(): { kb: MemoryKb; score: string } {
  const { root, defs } = pageWith5()
  const score = defs[1]!.id
  const { kb } = kbOf([root, ...defs])
  return { kb, score }
}

const ids = (hits: readonly { blockId: string }[]): string[] => hits.map((h) => h.blockId).sort()

test('slicedSpec：无切片 ⇒ 原样返回（空 filter 与「没有 filter」逐字相同）', () => {
  const spec = { where: { tag: 'x' } }
  assert.deepEqual(slicedSpec(spec, undefined), spec, 'undefined ＝ 没有切片')
  assert.deepEqual(slicedSpec(spec, null), spec, 'null ＝ 清掉切片')
  assert.equal(slicedSpec(spec, undefined).where, spec.where, '不叠加时连引用都不该换')
})

test('切片是 AND 叠加（∩），不是替换：结果 = 基础结果 ∩ 切片结果', () => {
  const { kb, score } = slicedKb()
  const base = { where: { prop: { id: score, gte: 3 } } }
  const filter = { prop: { id: score, lt: 10 } }
  const baseHits = ids(kb.query(base, {}))
  const filterHits = ids(kb.query({ where: filter }, {}))
  const sliced = ids(kb.query(slicedSpec(base, filter), {}))
  assert.deepEqual(baseHits, ['r1', 'r2', 'r5'], `基础条件：${baseHits}`)
  assert.deepEqual(filterHits, ['r1', 'r4', 'r5'], `切片：${filterHits}`)
  assert.deepEqual(sliced, ['r1', 'r5'], `交集：${sliced}`)
  assert.deepEqual(
    sliced,
    baseHits.filter((id) => filterHits.includes(id)),
    '判据是集合交集本身，不是某个固定名单',
  )
  assert.deepEqual(ids(kb.query(base, {})), baseHits, '没有切片时结果与基础条件逐条相同')
})

test('canonicalViews：filter 双语义——query 源是切片、children 记录视图是显示掩码；canonical 化共用一份', () => {
  const q = mk('q', '查询', [], { _query: { where: { any: [] } } })
  const raw = [{ id: 'v', kind: 'table', filter: { ref: { to: 'x', kind: ['property', 'inline', 'inline'] } } }]
  const kept = canonicalViews(raw, sourceOf(q))
  assert.deepEqual(kept[0]!.filter, { ref: { to: 'x', kind: ['inline', 'property'] } }, 'kind 去重并排序')
  assert.notEqual(kept[0]!.filter, raw[0]!.filter, '不许共享同一棵条件树')
  const masked = canonicalViews(raw, sourceOf(mk('n', '普通')))
  assert.deepEqual(
    masked[0]!.filter,
    { ref: { to: 'x', kind: ['inline', 'property'] } },
    'children 记录视图的 filter 是显示掩码（280 D8 修订 176.5 的 query-only）：同一份 QueryNode',
  )
  const invalid = canonicalViews([{ id: 'v', kind: 'table', filter: 'nope' }], sourceOf(q))
  assert.equal(invalid[0]!.filter, undefined, '不是 QueryNode ⇒ 丢掉，不猜')
})

test('maskIdsOf：children 记录视图的显示掩码——命中集取交集，不重排、不改成员集合本身', () => {
  const { root, defs } = pageWith5()
  const { kb } = kbOf([root, ...defs])
  const rows = childrenRecords('root', kb)
  const before = rows.map((r) => r.block.id)

  // 没有掩码：null（调用方零开销直通）
  assert.equal(maskIdsOf(null, kb, before), null)
  assert.equal(maskIdsOf(undefined, kb, before), null)
  assert.equal(maskIdsOf({ any: [] }, kb, before), null, '空条件树＝没有掩码，不是「全部隐藏」')

  // 有掩码：命中集是 id 集合；调用方拿它过滤行——顺序与 children 一个字节不动
  const propCond = { prop: { id: defs[1]!.id, gt: 3 } }
  const ids = maskIdsOf(propCond, kb, before)
  for (const where of [propCond, { not: propCond }, { up: { is: 'root' } }, { any: [propCond, { children: true }] }]) {
    const hits = kb.query({ where }).map(hit => hit.blockId)
    for (const subset of [before, before.slice(2), []]) {
      assert.deepEqual(maskIdsOf(where, kb, subset), new Set(hits.filter(id => subset.includes(id))))
    }
  }
  assert.ok(ids && ids.size > 0 && ids.size < rows.length, `掩码命中一部分：${ids?.size}`)
  const masked = rows.filter((r) => ids!.has(r.block.id))
  assert.ok(masked.length > 0 && masked.length < rows.length, '掩码真的筛掉了一部分')
  assert.deepEqual(
    masked.map((r) => r.block.id),
    rows.filter((r) => ids!.has(r.block.id)).map((r) => r.block.id),
    '过滤只做集合成员判断：顺序＝children 顺序',
  )
  assert.deepEqual(rows.map((r) => r.block.id), before, '掩码不改入参（记录派生原样）')
})

test('withFilter：写一格／清掉删键；不改原视图', () => {
  const view = { id: 'v', kind: 'table', name: '本周' } as const
  const set = withFilter(view, { tag: 'today' })
  assert.deepEqual(set.filter, { tag: 'today' })
  assert.equal(view.name, '本周', '原视图不被改')
  assert.equal((set as { filter?: unknown }).filter !== undefined, true)
  const cleared = withFilter(set, null)
  assert.equal('filter' in cleared, false, '清掉是删键，不是留 undefined')
})

test('命名／删除：多切片各自带 filter，改名不丢切片，删一张不影响另一张', () => {
  let views = canonicalViews(
    [
      { id: 'a', kind: 'table', name: '全部', filter: { prop: { id: 'p', eq: true } } },
      { id: 'b', kind: 'table', name: '未完成', filter: { prop: { id: 'p', eq: false } } },
    ],
    { kind: 'query', spec: { where: { tag: 'x' } } },
  )
  views = renameView(views, 'b', ' 待办 ')
  assert.deepEqual(views.map((v) => v.name), ['全部', '待办'], '改名只动那一张')
  assert.deepEqual(views[1]!.filter, { prop: { id: 'p', eq: false } }, '改名不丢切片')
  views = removeView(views, 'a')
  assert.deepEqual(views.map((v) => v.id), ['b'], '删一张不连坐')
  const again = upsertView(views, { id: 'b', kind: 'table', name: '待办' })
  assert.equal('filter' in again[0]!, false, '整张替换时可按新配置清掉切片')
})

test('分组键是记录视图共用的顶层位：canonical 往返、清掉删键、多值判据只有一份', () => {
  // 卡片的布局从分组键派生（不存 layout），cards 子配置只剩卡片自己的东西；
  // 不分组也合法（＝网格）
  const views = canonicalViews(
    [
      { id: 'a', kind: 'cards', groupBy: '_tags', groupOrder: ['t2', 't1'], cards: { showEmpty: true } },
      { id: 'b', kind: 'cards' },
      { id: 'c', kind: 'table', groupBy: 'p1' },
    ],
    { kind: 'children', blockId: 'x' },
  )
  const card = views.find((v) => v.id === 'a')!
  assert.equal(card.groupBy, '_tags', '分组键收顶层位')
  assert.deepEqual(card.groupOrder, ['t2', 't1'])
  assert.deepEqual(card.cards, { showEmpty: true }, 'cards 子配置不再带 groupBy')
  const bare = views.find((v) => v.id === 'b')!
  assert.equal(bare.groupBy, undefined, '没有分组的卡片合法（＝网格，不再是「丢掉整张」）')
  assert.equal(cardLayoutOf(card), 'columns', '有分组键 ⇒ 列（看板）')
  assert.equal(cardLayoutOf(bare), 'grid', '没有分组键 ⇒ 网格（画廊）')
  const table = views.find((v) => v.id === 'c')!
  assert.equal(table.groupBy, 'p1', '表格同样能带分组键（分节呈现待做，配置位先行）')

  // withGroup：写一格／清掉删键（空配置不留「曾经分过」的痕迹）
  const v0: ViewConfig = { id: 'v', kind: 'cards' }
  const grouped = withGroup(v0, 'p1', ['a', ''])
  assert.equal(grouped.groupBy, 'p1')
  assert.deepEqual(grouped.groupOrder, ['a'], '组序里的空串滤掉')
  const cleared = withGroup(grouped, '')
  assert.equal('groupBy' in cleared, false)
  assert.equal('groupOrder' in cleared, false)

  // 多值键判据：现阶段只有标签归属；同一份判据喂候选标注／分桶／拖拽三处
  assert.equal(isMultiValueKey('_tags'), true)
  assert.equal(isMultiValueKey('p1'), false)
})

test('结构分组：只接 children 源的卡片、与按值分组互斥、清掉删键', () => {
  const child = { kind: 'children', blockId: 'x' } as const
  const query = { kind: 'query', spec: { where: { any: [] } } } as const

  const [kept] = canonicalViews(
    [{ id: 'a', kind: 'cards', groupByStructure: true, groupBy: 'p1', groupOrder: ['a'] }],
    child,
  )
  assert.equal(kept!.groupByStructure, true, 'children 源的卡片认结构分组')
  assert.equal(kept!.groupBy, undefined, '两种来源互斥：结构分组不吃按值分组的键')
  assert.equal(kept!.groupOrder, undefined, '组顺序＝children 顺序，没有第二份 order')
  assert.equal(cardLayoutOf(kept), 'columns', '结构分组 ⇒ 列布局（与看板同一个容器）')

  assert.equal(
    canonicalViews([{ id: 'b', kind: 'table', groupByStructure: true }], child)[0]!.groupByStructure,
    undefined,
    '别的 kind 写进来也丢掉（没有第二个消费者）',
  )
  assert.equal(
    canonicalViews([{ id: 'c', kind: 'cards', groupByStructure: true }], query)[0]!.groupByStructure,
    undefined,
    'query 源没有「一级子块」可分组 ⇒ 丢掉（写进去就是死配置）',
  )

  const v: ViewConfig = { id: 'v', kind: 'cards', groupBy: 'p1', groupOrder: ['a'] }
  const structure = withStructureGroup(v, true)
  assert.equal(structure.groupByStructure, true)
  assert.equal('groupBy' in structure, false, '写结构分组清掉按值分组')
  assert.equal('groupOrder' in structure, false)
  assert.equal('groupByStructure' in withStructureGroup(structure, false), false, '清掉删键')
  assert.equal('groupByStructure' in withGroup(structure, 'p1'), false, '按值分组接管时结构分组退场')
})

test('页签：children 源才接；方向存配置、横排回缺省；卡片不残留摆法位', () => {
  const child = { kind: 'children', blockId: 'x' } as const
  const query = { kind: 'query', spec: { from: { kind: 'tag', id: 't' } } } as const

  const [tabs] = canonicalViews([{ id: 'v', kind: 'tabs', tabs: { direction: 'vertical' } }], child)
  assert.equal(tabs?.kind, 'tabs', '页签是独立 kind（children 源）')
  assert.equal(tabs!.tabs?.direction, 'vertical')

  const [tabsH] = canonicalViews([{ id: 'v', kind: 'tabs', tabs: { direction: 'horizontal' } }], child)
  assert.equal(tabsH!.tabs?.direction, undefined, '横排是缺省：不存它（默认与显式默认只有一种写法）')

  const [noDir] = canonicalViews([{ id: 'v', kind: 'tabs', tabs: { direction: 'diagonal' as never } }], child)
  assert.equal(noDir!.tabs?.direction, undefined, '只认两个方向，别的丢掉')

  const [dropped] = canonicalViews([{ id: 'v', kind: 'tabs' }], query)
  assert.equal(dropped, undefined, '查询源命中是平的，没有「页」⇒ 页签不接')

  // 卡片退回两副面孔：旧的摆法位被 canonical 丢掉（原型不迁移，读不进来就作废）
  const [stale] = canonicalViews(
    [{ id: 'v', kind: 'cards', groupBy: 'p1', cards: { layout: 'tabs-h' } as never }],
    child,
  )
  assert.equal(cardLayoutOf(stale), 'columns', '卡片长成什么由分组键派生')
  assert.equal(stale!.cards, undefined, '摆法位不再是卡片的配置（整份配置为空就不留）')

  const base: ViewConfig = { id: 'v', kind: 'tabs' }
  const vertical = withTabsDirection(base, 'vertical')
  assert.equal(vertical.tabs?.direction, 'vertical')
  assert.equal('direction' in (withTabsDirection(vertical, 'horizontal').tabs ?? {}), false, '选横排＝回到缺省（删键）')
  assert.equal(base.tabs?.direction, undefined, '不改原视图')
})

test('分栏：只接 children 源；列宽收坏值、全等宽不落盘、整份替换', () => {
  const child = { kind: 'children', blockId: 'x' } as const
  const read = (columns: unknown) => canonicalViews([{ id: 'v', kind: 'columns', columns }], child)[0]!
  assert.deepEqual(read({ widths: { a: 1.23456, b: -1, c: 'x', d: Infinity, '': 2 } }).columns, { widths: { a: 1.235 } })
  for (const raw of [undefined, null, [], { widths: { a: 1, b: 1 } }, { widths: [2] }]) assert.equal(read(raw).columns, undefined)
  const query = { kind: 'query', spec: { from: { kind: 'tag', id: 't' } } } as const
  assert.deepEqual(canonicalViews([{ id: 'v', kind: 'columns' }], query), [], '命中是平的一批，没有「第几列」')

  const base: ViewConfig = { id: 'v', kind: 'columns', columns: { widths: { a: 2, gone: 0.5 } } }
  assert.deepEqual(withColumnWidths(base, { a: 1.5, b: 0.5 }).columns, { widths: { a: 1.5, b: 0.5 } }, '已经不在的列随之清掉')
  assert.equal('columns' in withColumnWidths(base, null), false)
  assert.deepEqual(base.columns, { widths: { a: 2, gone: 0.5 } }, '不改原视图')
})

test('属性和结构分组默认纵式，横式随视图保存，取消分组还原网格，切回纵式删键', () => {
  const source = { kind: 'children', blockId: 'root' } as const
  const bare: ViewConfig = { id: 'v', kind: 'cards', cards: { columns: 4, masonry: true } }
  for (const board of [withGroup(bare, 'p'), withStructureGroup(bare, true)]) {
    assert.equal(cardLayoutOf(board), 'columns')
    const rows = withCardsGroupDirection(board, 'horizontal')
    const [saved] = canonicalViews(JSON.parse(JSON.stringify([rows])), source)
    assert.deepEqual(saved, rows)
    assert.equal(cardLayoutOf(saved), 'rows')
    const grid = withGroup(saved!, '')
    assert.equal(cardLayoutOf(grid), 'grid')
    assert.equal(cardLayoutOf(withGroup(grid, 'q')), 'rows')
    assert.deepEqual(withCardsGroupDirection(rows, 'vertical'), board)
    assert.deepEqual(board.cards, { columns: 4, masonry: true })
    for (const groupDirection of ['vertical', 'rows', true, null]) {
      assert.deepEqual(canonicalViews([{ ...board, cards: { ...board.cards, groupDirection } }], source), [board])
    }
  }
})

test('块卡和画廊的网格、横向分组与看板默认按原图算高度，手选比例始终优先', () => {
  for (const preset of ['block', 'gallery'] as const) {
    const grid: ViewConfig = { id: 'v', kind: 'cards', cards: { preset } }
    const board = { ...grid, groupBy: 'status' }
    assert.equal(cardCoverRatioOf(grid), 'native')
    assert.equal(cardCoverRatioOf(board), 'native')
    const rows = withCardsGroupDirection(board, 'horizontal')
    assert.equal(cardCoverRatioOf(rows), 'native')
    for (const ratio of ['16:9', '1:1', '4:3', 'native'] as const) {
      for (const view of [grid, board, rows]) {
        const chosen = withGalleryCoverRatio(view, ratio)
        assert.equal(cardCoverRatioOf(chosen), ratio)
        assert.equal(cardCoverRatioOf(withGalleryCoverRatio(chosen, 'native')), 'native')
      }
    }
  }
})

test('画廊 preset：同一 kind 换卡面；逐项收合法值、缺省不落盘、旧键丢弃', () => {
  const child = { kind: 'children', blockId: 'x' } as const
  const [v] = canonicalViews(
    [
      {
        id: 'g',
        kind: 'cards',
        cards: { preset: 'gallery', size: 's', gallery: { cover: 'none', coverProp: 'p-cover', coverRatio: '4:3' } },
      },
    ],
    child,
  )
  assert.deepEqual(
    v!.cards,
    { preset: 'gallery', size: 's', gallery: { cover: 'none', coverProp: 'p-cover', coverRatio: '4:3' } },
    '画廊是 cards 的呈现 preset，不是新 kind',
  )

  // 缺省值不落盘：块卡／自动取图与「没配」同义
  const [defaults] = canonicalViews(
    [{ id: 'd', kind: 'cards', cards: { preset: 'block', gallery: { cover: 'own', coverProp: '' } } }],
    child,
  )
  assert.equal(defaults!.cards, undefined, '全是缺省 ⇒ 不留空配置')

  // 旧那一族键留在 cards 里仍是不认识的键：丢掉，不迁移
  const [old] = canonicalViews(
    [{ id: 'o', kind: 'cards', cards: { cover: 'none', coverProp: 'p', coverRatio: 'native', title: 'none', preset: 'gallery' } }],
    child,
  )
  assert.deepEqual(old!.cards, { preset: 'gallery' }, '旧顶层键直接丢，画廊只留合法的 preset')

  // 写入口：切回块卡删 preset，画廊的脸保留（来回切不用重配）
  let view: ViewConfig = { id: 'v', kind: 'cards' }
  view = withCardsPreset(view, 'gallery')
  view = withGalleryCover(view, 'none')
  view = withGalleryCoverProp(view, 'p-cover')
  view = withGalleryCoverRatio(view, 'native')
  assert.deepEqual(view.cards, { preset: 'gallery', gallery: { cover: 'none', coverProp: 'p-cover', coverRatio: 'native' } })
  view = withGalleryCoverRatio(view, '16:9')
  view = withGalleryCoverProp(view, '')
  view = withGalleryCover(view, 'own')
  assert.deepEqual(view.cards, { preset: 'gallery', gallery: { coverRatio: '16:9' } }, '显式宽屏要跨卡面保留')
  const wide = withCardsPreset(view, 'block')
  assert.deepEqual(wide.cards, { gallery: { coverRatio: '16:9' } }, '块卡区分原图缺省与手选宽屏')
  assert.deepEqual(canonicalViews([wide], child)[0]?.cards, wide.cards, '重读仍按手选比例')
  assert.equal(withCardsPreset({ id: 'v', kind: 'cards', cards: { preset: 'gallery' } }, 'block').cards, undefined, '空配置一起删')

  // 标题位：只认 false 落盘（true 与没配同义，旧的字符串键已在上面用例丢弃）
  const [noTitle] = canonicalViews(
    [{ id: 't', kind: 'cards', cards: { preset: 'gallery', gallery: { title: false } } }],
    child,
  )
  assert.deepEqual(noTitle!.cards, { preset: 'gallery', gallery: { title: false } }, '隐藏标题落盘')
  const [badTitle] = canonicalViews(
    [{ id: 't2', kind: 'cards', cards: { preset: 'gallery', gallery: { title: true } } }],
    child,
  )
  assert.deepEqual(badTitle!.cards, { preset: 'gallery' }, '显示标题是缺省，不落盘')
  view = withGalleryTitle(badTitle!, false)
  assert.deepEqual(view.cards, { preset: 'gallery', gallery: { title: false } })
  view = withGalleryTitle(view, true)
  assert.deepEqual(view.cards, { preset: 'gallery' }, '开回显示就删键，回缺省')
})

test('封面判据：身体槽 → 行内首图；钉了栏只认那一栏，空栏不回退', () => {
  const body: Block = {
    id: 'b',
    content: textRuns('说明'),
    children: [],
    created: 1,
    modified: 1,
    props: { _asset: 'aaaaaaaaaaaaaaaa', 'p-cover': 'bbbbbbbbbbbbbbbb' },
  }
  assert.equal(coverAssetOf(body), 'aaaaaaaaaaaaaaaa', '图片块的脸是身体槽，不是说明行')
  assert.equal(coverAssetOf(body, 'p-cover'), 'bbbbbbbbbbbbbbbb', '钉了栏只认那一栏')
  assert.equal(coverAssetOf(body, 'p-empty'), '', '钉的栏空了就不画封面（不退回自动）')

  const inline: Block = {
    id: 'i',
    content: [{ t: 'asset', asset: 'cccccccccccccccc' }],
    children: [],
    created: 1,
    modified: 1,
  }
  assert.equal(coverAssetOf(inline), 'cccccccccccccccc', '普通块取行内第一枚图')
})

test('瀑布流只记显式开启，换卡面和分组仍保留选择，关闭清掉空配置', () => {
  const bare: ViewConfig = { id: 'c', kind: 'cards' }
  const source = { kind: 'query', spec: { where: { any: [] } } } as const
  const on = withCardsMasonry(bare, true)
  assert.deepEqual(on.cards, { masonry: true })
  assert.deepEqual(withCardsMasonry(on, false), bare)
  assert.equal(bare.cards, undefined)
  const gallery = withCardsPreset(withCardsColumns(on, 3), 'gallery')
  const board = withGroup(gallery, 'p')
  const [back] = canonicalViews(JSON.parse(JSON.stringify([board])), source)
  assert.deepEqual(back, board)
  assert.deepEqual(withGroup(back!, '').cards, gallery.cards)
  assert.deepEqual(withCardsMasonry(gallery, false).cards, { preset: 'gallery', columns: 3 })
  assert.equal(gallery.cards?.masonry, true)
  for (const masonry of [false, 1, 'true', null]) {
    assert.deepEqual(canonicalViews([{ ...bare, cards: { masonry } }], source), [bare])
  }
})

test('卡片尺寸、列数和空列随视图保存，切布局不搬配置', () => {
  const [v] = canonicalViews(
    [{ id: 'c', kind: 'cards', cards: { size: 'l', columns: 3, showEmpty: true } }],
    { kind: 'children', blockId: 'x' },
  )
  assert.deepEqual(v!.cards, { size: 'l', columns: 3, showEmpty: true }, '写进去的必须能原样读回来')

  // 每行张数：固定值可写可清；越界值不落盘
  assert.deepEqual(withCardsColumns(v!, 4).cards, { size: 'l', columns: 4, showEmpty: true })
  assert.deepEqual(withCardsColumns(withCardsColumns(v!, 4), null).cards, { size: 'l', showEmpty: true })
  const [badColumns] = canonicalViews(
    [{ id: 'c', kind: 'cards', cards: { columns: 7 } }],
    { kind: 'children', blockId: 'x' },
  )
  assert.equal(badColumns!.cards, undefined, '越界列数丢掉，不留死配置')

  // 同一份配置，换个分组键就换容器：卡片配置不搬家
  const columns = withGroup(v!, 'p1')
  assert.equal(cardLayoutOf(v), 'grid')
  assert.equal(cardLayoutOf(columns), 'columns')
  assert.deepEqual(columns.cards, v!.cards, '换布局不动卡片配置（一份配置两副面孔）')

  // 退场的键（封面/首行那一族）读进来直接丢掉：不留死配置，也不让旧库打不开
  const [old] = canonicalViews(
    [
      {
        id: 'o',
        kind: 'cards',
        cards: { cover: 'none', coverProp: 'p-cover', coverRatio: 'native', title: 'none', size: 'm' },
      },
    ],
    { kind: 'children', blockId: 'x' },
  )
  assert.deepEqual(old!.cards, { size: 'm' }, '只剩还在用的那一格')

  // 坏档位／空字段：丢掉，不抛（一个错键不该让整个块打不开）
  const [bad] = canonicalViews(
    [{ id: 'c', kind: 'cards', cards: { size: 'xl' } }],
    { kind: 'children', blockId: 'x' },
  )
  assert.equal(bad!.cards, undefined, '没有可留的键 ⇒ 不留空配置')
})

