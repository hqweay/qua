/**
 * **快速筛选**的模型测试（条件是 `QueryNode`，chips 只是它的紧凑投影）。
 *
 * 这里钉的是界面上看不出对错的几件事：
 *   ① 投影（`quickFilterNode`）产出的是合法条件节点，逆投影（`chipsOfFilter`）认得出就原样读回；
 *   ② **任意树上的 chip 编辑**（`filterAddAtom`／`filterDropAtom`）：追加、挪列、嵌套不拆；
 *   ③ **行筛选拆分**（`quickFilterParts`）：根层非原子是子树排除，嵌套 `not` 留在条件里；
 *   ④ 候选与计数来自**未筛**的那一批，且引用/属性 chip 走同一个查询引擎求值；
 *   ⑤ 行遍历的三态：命中＋祖先、排除连子树、编辑中不筛（后者在 row-projection 测试）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  chipsOfFilter,
  EMPTY_QUICK_FILTER,
  fieldTableOf,
  filterAddAtom,
  filterDropAtom,
  filterNodeActive,
  filterSetMode,
  filterVisibleRows,
  isQueryNode,
  isQuerySpec,
  mkPropDef,
  queryFieldsOf,
  quickFilterActive,
  quickFilterCandidates,
  quickFilterNode,
  quickFilterParts,
  quickFilterRemoveNode,
  runQuery,
  sameQuickFilterAtom,
  viewQuickFilterCandidates,
  type Block,
  type QuickFilterAtom,
  type QueryNode,
  type QuickFilterRow,
  type QuickFilterState,
  type ViewRecord,
  type VisibleRow,
} from '../src/core/index.ts'
import { textRuns } from '../src/core/model/runs.ts'

const b = (id: string, text: string, extra: Partial<Block> = {}): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  ...extra,
})

/** 一行记录：`path` 是祖先链（根→父，不含自己），`tags` 是行块的标签边 */
const row = (id: string, path: Block[], tags: Block[], text = `行 ${id}`): ViewRecord => ({
  block: b(id, text),
  path,
  title: text,
  tags,
  values: {},
})

const PAGE_A = b('a-page', '甲页', { props: { _aliases: ['甲页'], _lists: ['page'] } })
const NESTED = b('nested', '普通祖先')
const TAG_X = b('tag-x', '任务', { props: { _aliases: ['任务'], _lists: ['tag'] } })
const TAG_Y = b('tag-y', '想法', { props: { _aliases: ['想法'], _lists: ['tag'] } })

const pageAtom = (id: string): QuickFilterAtom => ({ up: { is: id } })
/** 标签 chip 存**标签块 id**（与条件语言 `{tag}` 同一条「键是 id」纪律；改名不再失配） */
const tagAtom = (id: string): QuickFilterAtom => ({ tag: id })
/** 引用 chip 收窄到正文引用（`[[ ]]`）：日期引用与普通块引用同一条投影 */
const refAtom = (to: string): QuickFilterAtom => ({ ref: { to, kind: ['inline'] } })
/** 行内标签 chip：正文 `#名` 指名标签块，与块归属 `{tag}` 是两问 */
const inlineTagAtom = (to: string): QuickFilterAtom => ({ ref: { to, kind: ['tagMention'] } })
/** 「引用目标之下」：祖先里有直接引用该目标的块 */
const underRefAtom = (to: string): QuickFilterAtom => ({ up: { ref: { to, kind: ['inline'] } } })
/** 属性 chip＝「这一栏有值」（与 `{prop:{empty:false}}` 同一份判据） */
const propAtom = (id: string): QuickFilterAtom => ({ prop: { id, empty: false } })

/* ------------------------------------------------------------ 状态 */

/* ------------------------------------------------------------ 与条件语言互转 */

test('条件投影：默认且，形状与判定逐字对应，且是条件语言认得的合法节点', () => {
  assert(quickFilterNode(EMPTY_QUICK_FILTER) === null, '空 chips ＝ 没有条件')
  assert.equal(EMPTY_QUICK_FILTER.mode, 'all', '默认组合方式是且')
  assert.equal(quickFilterActive(EMPTY_QUICK_FILTER), false)
  const one: QuickFilterState = { include: [pageAtom('a-page')], remove: [], mode: 'all' }
  assert.equal(quickFilterActive(one), true)
  assert.deepEqual(quickFilterNode(one), pageAtom('a-page'), '单颗原样就是那个原子')
  const multi: QuickFilterState = {
    include: [pageAtom('a-page'), tagAtom('任务')],
    remove: [pageAtom('b-page')],
    mode: 'all',
  }
  const node = quickFilterNode(multi)
  assert(isQueryNode(node), '投影必须是条件语言认得的节点')
  assert(isQuerySpec({ where: node }), '放进 spec 验形也要过')
  assert.deepEqual(node, {
    all: [
      pageAtom('a-page'),
      tagAtom('任务'),
      // 排除 ＝ 自己命中（「连同子树」是行遍历的画法，不是条件的一部分）
      { not: pageAtom('b-page') },
    ],
  })
})

test('或投影：包含 chips 成根 any；含排除＝满足任一包含且不满足排除；单颗也保住模式', () => {
  const orMulti: QuickFilterState = { include: [pageAtom('a-page'), tagAtom('任务')], remove: [], mode: 'any' }
  assert.deepEqual(quickFilterNode(orMulti), { any: [pageAtom('a-page'), tagAtom('任务')] }, '多颗包含变成根 any')
  const orOne: QuickFilterState = { include: [pageAtom('a-page')], remove: [], mode: 'any' }
  assert.deepEqual(quickFilterNode(orOne), { any: [pageAtom('a-page')] }, '单颗保留 any 包装以记住模式')
  const orRemoved: QuickFilterState = {
    include: [pageAtom('a-page'), tagAtom('任务')],
    remove: [tagAtom('想法')],
    mode: 'any',
  }
  const node = quickFilterNode(orRemoved)
  assert(isQuerySpec({ where: node }), '或＋排除仍是合法条件')
  assert.deepEqual(
    node,
    { all: [{ any: [pageAtom('a-page'), tagAtom('任务')] }, { not: tagAtom('想法') }] },
    '或＋排除：根 all 里一组 any 加根层 not',
  )
  const onlyRemove: QuickFilterState = { include: [], remove: [tagAtom('任务')], mode: 'any' }
  assert.deepEqual(quickFilterNode(onlyRemove), { not: tagAtom('任务') }, '只有排除时模式不改变树')
})

test('逆投影：认得出的形状原样读回来（往返逐字节相等，且／或都认）', () => {
  const states: QuickFilterState[] = [
    EMPTY_QUICK_FILTER,
    { include: [pageAtom('a-page')], remove: [], mode: 'all' },
    { include: [], remove: [tagAtom('任务')], mode: 'all' },
    { include: [pageAtom('a-page'), tagAtom('任务')], remove: [pageAtom('b-page'), tagAtom('想法')], mode: 'all' },
    { include: [pageAtom('a-page'), tagAtom('任务')], remove: [], mode: 'any' },
    { include: [pageAtom('a-page')], remove: [], mode: 'any' },
    { include: [pageAtom('a-page'), tagAtom('任务')], remove: [pageAtom('b-page'), tagAtom('想法')], mode: 'any' },
  ]
  for (const s of states) {
    assert.deepEqual(chipsOfFilter(quickFilterNode(s)), s, `往返要还原：${JSON.stringify(s)}`)
  }
  assert.deepEqual(chipsOfFilter(null), EMPTY_QUICK_FILTER, '没有条件＝空 chips（默认且）')
})

test('逆投影：认不出的形状返回 null（树里拼的复杂条件不许被画成两颗 chip）', () => {
  assert.equal(chipsOfFilter({ text: { nonempty: true } }), null, '「有正文」不属于 chips 的词表')
  assert.equal(chipsOfFilter({ all: [{ text: { nonempty: true } }, pageAtom('a-page')] }), null, '混进一颗认不出的就整份不认')
  assert.equal(
    chipsOfFilter({ not: { any: [pageAtom('a-page'), pageAtom('b-page')] } }),
    null,
    '排除只认单个原子（复合取反不是 chips 的词表）',
  )
  assert.equal(chipsOfFilter({ any: [] }), null, '空 any 不冒充「或」chips')
  assert.equal(chipsOfFilter({ any: [pageAtom('a-page'), { text: { nonempty: true } }] }), null, 'any 组里混进非原子就是复合条件')
  assert.equal(
    chipsOfFilter({ all: [pageAtom('a-page'), { any: [tagAtom('任务'), tagAtom('想法')] }] }),
    null,
    '根层普通原子与 any 组混排是「且中有或」，不是 chips 的两种模式',
  )
  assert.equal(
    chipsOfFilter({ all: [{ any: [tagAtom('任务'), tagAtom('想法')] }, { any: [pageAtom('a-page')] }] }),
    null,
    '根层出现多组 any 不冒充单组或',
  )
})

test('直接打的字也是一颗 chip：原样往返、能切或、能排除；宿主哨兵不冒充打的字', () => {
  const typed = { text: '读书' }
  assert.deepEqual(chipsOfFilter(typed), { include: [typed], remove: [], mode: 'all' })
  const both = filterAddAtom(typed, tagAtom('任务'), 'include').node
  assert.deepEqual(both, { all: [typed, tagAtom('任务')] })
  assert.deepEqual(filterSetMode(both, 'any').node, { any: [typed, tagAtom('任务')] })
  assert.deepEqual(filterAddAtom(both, typed, 'remove').node, { all: [tagAtom('任务'), { not: typed }] }, '挪到排除')
  assert.deepEqual(filterAddAtom(typed, { text: '读书' }, 'include').changed, false, '同样的字不重复加')
  assert.equal(chipsOfFilter({ text: '$self' }), null, '`$self` 是宿主的名字，不能摆成一颗「含 $self」')
  assert.equal(chipsOfFilter({ text: '' }), null)
})

/* ------------------------------------------------------------ 候选 */

test('候选：页候选只收带页露面的祖先；标签候选收行块的标签；计数＝命中行数', () => {
  const rows = [
    row('r1', [PAGE_A, NESTED], [TAG_X, TAG_Y]),
    row('r2', [PAGE_A], [TAG_X]),
    row('r3', [NESTED], []),
  ]
  const c = quickFilterCandidates(rows)
  assert.deepEqual(
    c.pages.map((p) => [p.label, p.count]),
    [['甲页', 2]],
    '普通祖先不作页候选；计数＝祖先链上有这页的行数',
  )
  assert.deepEqual(
    c.tags.map((p) => [p.label, p.count]),
    [
      ['任务', 2],
      ['想法', 1],
    ],
    '标签计数＝带着这条边的行数；按计数降序、同数按先出现序',
  )
  assert(sameQuickFilterAtom(c.pages[0]!.atom, pageAtom('a-page')), '页候选的原子形状是 {up:{is}}')
  assert(sameQuickFilterAtom(c.tags[0]!.atom, tagAtom('tag-x')), '标签候选的原子是标签块 id')
})

test('候选：页/标签候选带副别名（辅层显示＋全部地址搜索名）——主名之外也能搜中', () => {
  const page = b('pg', '甲页', { props: { _aliases: ['甲页', 'Alias页', '组/子页'], _lists: ['page'] } })
  const tag = b('tg', '人物', { props: { _aliases: ['人物', '角色'], _lists: ['tag'] } })
  const c = quickFilterCandidates([row('r1', [page], [tag])])
  assert.deepEqual(c.pages[0]?.also, ['Alias页', '子页'], '副别名叶子进辅层：搜角色/子页时认得出是哪颗')
  assert.deepEqual(c.pages[0]?.names, ['甲页', 'Alias页', '组/子页'], '全部地址原串作搜索名（路径段也搜得到）')
  assert.deepEqual(c.tags[0]?.also, ['角色'])
  assert.deepEqual(c.tags[0]?.names, ['人物', '角色'])
})

test('候选：引用候选经 namesOfId 带目标的全部地址（辅层合并出现过的拼写）', () => {
  const target = b('tgt', '报告', { props: { _aliases: ['报告', 'Report'] } })
  const refRow: QuickFilterRow = {
    block: b('r1', '', {
      content: [
        ...textRuns('见 '),
        { id: 'run-1', t: 'ref', to: target.id, anchor: 'Report' },
      ],
    }),
    path: [],
    tags: [],
  }
  const c = quickFilterCandidates([refRow], {
    labelOfId: (id) => (id === target.id ? '报告' : ''),
    namesOfId: (id) => (id === target.id ? ['报告', 'Report'] : []),
  })
  assert.deepEqual(c.refs[0]?.names, ['报告', 'Report'])
  assert.deepEqual(c.refs[0]?.also, ['Report'], 'anchor 拼写与副别名同名时只显一份')
})

test('引用候选：正文里的日期引用进 chips，投影/逆投影往返', () => {
  const day = b('day-1', '', { props: { _date: '2026-11-29' } })
  const refRow: QuickFilterRow = {
    block: b('r1', '', {
      content: [...textRuns('见 '), { id: 'run-1', t: 'ref', to: day.id }],
    }),
    path: [],
    tags: [],
  }
  const c = quickFilterCandidates([refRow], { labelOfId: (id) => (id === day.id ? '2026-11-29' : '') })
  assert.deepEqual(c.refs.map((x) => [x.label, x.count]), [['2026-11-29', 1]], '日期引用要成为候选')
  const atom = c.refs[0]!.atom
  assert(sameQuickFilterAtom(atom, refAtom(day.id)), '引用候选的原子是 {ref:{to,kind:[inline]}}')
  const state: QuickFilterState = { include: [atom], remove: [], mode: 'all' }
  const node = quickFilterNode(state)
  assert(isQueryNode(node), '引用 chip 投影必须是条件语言认得的节点')
  assert(isQuerySpec({ where: node }), '放进 spec 验形也要过')
  assert.deepEqual(
    runQuery({ where: node! }, { blocks: [day, refRow.block] }).map((h) => h.blockId),
    [refRow.block.id],
    '查询引擎按这条引用条件命中该行',
  )
  assert.deepEqual(chipsOfFilter(node), state, '按 id 的短写法往返逐字节相等')
})

test('行内标签候选：正文 `#名` 进独立组，只归不提/只提不归分得开，往返只认 tagMention', () => {
  const tag = b('tag-mention', '人物', { props: { _aliases: ['人物'], _lists: ['tag'] } })
  // 只提不归（正文写了 #人物，无归属边）／只归不提（有边，正文干净）／都无
  const mentions: QuickFilterRow = {
    // 以别名「角色」指名插入：anchor 是写的字，主名仍是「人物」
    block: b('m1', '', { content: [...textRuns('见 '), { id: 'run-m', t: 'ref', to: tag.id, flavor: 'tag', anchor: '角色' }] }),
    path: [],
    tags: [],
  }
  const mentionsMain: QuickFilterRow = {
    block: b('m4', '', { content: [...textRuns('又见 '), { id: 'run-m4', t: 'ref', to: tag.id, flavor: 'tag' }] }),
    path: [],
    tags: [],
  }
  const belongs: QuickFilterRow = { block: b('m2', '归属行'), path: [], tags: [tag] }
  const plain: QuickFilterRow = { block: b('m3', '普通行'), path: [], tags: [] }
  const c = quickFilterCandidates([mentions, mentionsMain, belongs, plain], {
    labelOfId: (id) => (id === tag.id ? '人物' : ''),
  })
  assert.deepEqual(c.inlineTags.map((x) => [x.label, x.count]), [['人物', 2]], '行内标签进独立组，不进引用组，两行计数')
  assert.deepEqual(c.inlineTags[0]!.also, ['角色'], '别名拼写是辅层（一颗 chip），不拆成第二颗')
  assert.deepEqual(c.refs, [], '行内标签不冒充正文引用')
  assert.deepEqual(c.tags.map((x) => [x.label, x.count]), [['人物', 1]], '块归属仍是标签组那颗')
  const atom = c.inlineTags[0]!.atom
  assert(sameQuickFilterAtom(atom, inlineTagAtom(tag.id)), '原子是 {ref:{to,kind:[tagMention]}}')
  assert(!sameQuickFilterAtom(atom, refAtom(tag.id)), '同目标的 inline 引用与行内标签是两颗 chip')
  assert(!sameQuickFilterAtom(atom, tagAtom(tag.id)), '行内标签与块归属是两颗 chip')
  const state: QuickFilterState = { include: [atom], remove: [], mode: 'all' }
  const node = quickFilterNode(state)
  assert(isQuerySpec({ where: node }), '行内标签 chip 投影必须是条件语言认得的节点')
  assert.deepEqual(chipsOfFilter(node), state, '投影/逆投影往返逐字节相等')
  assert.deepEqual(
    runQuery({ where: node! }, { blocks: [tag, mentions.block, mentionsMain.block, belongs.block, plain.block] }).map((h) => h.blockId),
    [mentions.block.id, mentionsMain.block.id],
    '查询引擎只命中正文写了 #人物 的行（别名拼写同命中），只归不提的不算',
  )
})

test('显式 flavor:tag 行内标签不看目标身份，直接进 inlineTags；显式 obj 进引用组', () => {
  const page = b('page-x', '甲页', { props: { _aliases: ['甲页'], _lists: ['page'] } })
  const row: QuickFilterRow = {
    block: b('m-exp', '', { content: [...textRuns('见 '), { id: 'run-exp', t: 'ref', to: page.id, flavor: 'tag' }] }),
    path: [],
    tags: [],
  }
  const capsule: QuickFilterRow = {
    block: b('m-capsule', '', { content: [{ id: 'run-capsule', t: 'ref', to: page.id, flavor: 'obj' }] }),
    path: [],
    tags: [],
  }
  const c = quickFilterCandidates([row, capsule], {
    labelOfId: (id) => (id === page.id ? '甲页' : ''),
  })
  assert.deepEqual(c.inlineTags.map((x) => [x.label, x.count]), [['甲页', 1]], '只有显式 tag 进行内标签组')
  assert.deepEqual(c.refs.map((x) => [x.label, x.count]), [['甲页', 1]], '显式 obj 指向非标签类进引用组')
})

test('引用之下仍是合法 chip（快捷候选只留直接引用，不再重复一颗）', () => {
  const day = b('day-1', '', { props: { _date: '2026-11-29' } })
  const state: QuickFilterState = { include: [underRefAtom(day.id)], remove: [], mode: 'all' }
  const node = quickFilterNode(state)
  assert(isQuerySpec({ where: node }), '「之下」仍是条件语言里的一颗合法 chip')
  assert.deepEqual(chipsOfFilter(node), state, '条件树建出的「之下」仍能往返')

  const parent = b('parent', '', { content: [{ id: 'run-p', t: 'ref', to: day.id }] })
  const childRow: QuickFilterRow = { block: b('child', '子块'), path: [parent], tags: [] }
  const c = quickFilterCandidates([childRow], { labelOfId: (id) => (id === day.id ? '2026-11-29' : '') })
  assert(
    c.refs.every((x) => !sameQuickFilterAtom(x.atom, underRefAtom(day.id))),
    '快捷候选不再同时给出「A」和「A 之下」',
  )
})


test('属性候选：有值的栏成为 chip（任务块＝任务状态有值）', () => {
  const def = mkPropDef('任务状态', 'select', { _default: 'todo' }, 'prop-task')
  const table = fieldTableOf([def])
  const task: QuickFilterRow = { block: b('t1', '任务一', { props: { 'prop-task': 'todo' } }), path: [], tags: [] }
  const plain: QuickFilterRow = { block: b('p1', '普通'), path: [], tags: [] }
  const c = quickFilterCandidates([task, plain], {
    fields: { table, labelOf: (id) => (id === 'prop-task' ? '任务状态' : '') },
  })
  assert.deepEqual(c.fields.map((x) => [x.label, x.count]), [['任务状态', 1]], '只收有值的栏')
  const atom = c.fields[0]!.atom
  assert.deepEqual(atom, propAtom('prop-task'), '属性候选的原子是 {prop:{id,empty:false}}')
  const state: QuickFilterState = { include: [atom], remove: [], mode: 'all' }
  const node = quickFilterNode(state)
  assert(isQueryNode(node), '属性 chip 投影必须是条件语言认得的节点')
  assert(isQuerySpec({ where: node }), '放进 spec 验形也要过')
  assert.deepEqual(
    runQuery({ where: node! }, { blocks: [def, task.block, plain.block] }).map((h) => h.blockId),
    [task.block.id],
    '查询引擎按「这一栏有值」命中任务块，普通块不命中',
  )
  assert.deepEqual(chipsOfFilter(node), state, '属性 chip 也要往返逐字节相等')
})

test('视图面候选：日记日期不在定义表里，也要进属性组并命中同一条查询', () => {
  const day: QuickFilterRow = {
    block: b('d1', '2026-11-29', { props: { _date: '2026-11-29' } }),
    path: [],
    tags: [],
  }
  const plain: QuickFilterRow = { block: b('p1', '普通'), path: [], tags: [] }
  const fields = queryFieldsOf([day.block, plain.block])
  const c = viewQuickFilterCandidates([day, plain], {
    table: fieldTableOf([day.block, plain.block]),
    fields,
    labelOfId: (id) => (id === day.block.id ? '2026-11-29' : ''),
  })
  const dateLabel = fields.find((f) => f.id === '_date')?.label
  assert.deepEqual(c.fields.map((x) => [x.label, x.count]), [[dateLabel, 1]], '属性组要含系统日期槽')
  const atom = c.fields[0]!.atom
  assert.deepEqual(atom, { role: 'journal' })
  const node = quickFilterNode({ include: [atom], remove: [], mode: 'all' })
  assert(isQuerySpec({ where: node! }), '日期芯片仍是合法条件')
  assert.deepEqual(chipsOfFilter(node), { include: [atom], remove: [], mode: 'all' }, '角色芯片往返逐字节相等')
  assert.deepEqual(
    runQuery({ where: node! }, { blocks: [day.block, plain.block] }).map((h) => h.blockId),
    [day.block.id],
    '求值按同一个查询引擎走，只有带日期的行命中',
  )
})

test('排除列投影成 any：求「被排除的块集合」时不带 not（连子树由行遍历加）', () => {
  const state: QuickFilterState = {
    include: [pageAtom('a-page'), tagAtom('tag-x')],
    remove: [tagAtom('tag-y'), pageAtom('b-page')],
    mode: 'all',
  }
  assert.deepEqual(quickFilterRemoveNode(state), {
    any: [tagAtom('tag-y'), pageAtom('b-page')],
  })
  assert(quickFilterRemoveNode(EMPTY_QUICK_FILTER) === null)
})

test('切换且／或：chips 树即时重投影，单颗也记住模式；复杂条件与空条件不动', () => {
  const a = tagAtom('tag-x')
  const b = tagAtom('tag-y')
  const andNode = quickFilterNode({ include: [a, b], remove: [], mode: 'all' })
  assert.deepEqual(andNode, { all: [a, b] })
  const toOr = filterSetMode(andNode, 'any')
  assert.deepEqual(toOr, { node: { any: [a, b] }, changed: true }, '且→或：同组 chips 改投成根 any')
  assert.deepEqual(chipsOfFilter(toOr.node), { include: [a, b], remove: [], mode: 'any' })
  assert.deepEqual(filterSetMode(toOr.node, 'any'), { node: toOr.node, changed: false }, '已是或再点不重写')
  const back = filterSetMode(toOr.node, 'all')
  assert.deepEqual(back, { node: { all: [a, b] }, changed: true }, '或→且：压回根 all')

  const single = filterSetMode(a, 'any')
  assert.deepEqual(single, { node: { any: [a] }, changed: true }, '单颗且切或也要保住模式')
  assert.deepEqual(chipsOfFilter(single.node), { include: [a], remove: [], mode: 'any' })
  assert.deepEqual(filterSetMode(single.node, 'all'), { node: a, changed: true }, '单颗或切回且压回原子')

  const withRemove = quickFilterNode({ include: [a, b], remove: [tagAtom('tag-z')], mode: 'all' })
  assert.deepEqual(
    filterSetMode(withRemove, 'any').node,
    { all: [{ any: [a, b] }, { not: tagAtom('tag-z') }] },
    '带排除时切或＝根 all 里 any 组＋根层 not',
  )

  const complex: QueryNode = { any: [a, { text: { nonempty: true } }] }
  assert.deepEqual(filterSetMode(complex, 'all'), { node: complex, changed: false }, '复合条件不被切换拆开')
  assert.deepEqual(filterSetMode(null, 'any'), { node: null, changed: false }, '没有条件不产生模式状态')
  const onlyRemove = { not: a }
  assert.deepEqual(filterSetMode(onlyRemove, 'any'), { node: onlyRemove, changed: false }, '没有包含 chip 时模式不生效')
})

test('或模式下的 chip 编辑：加入追加进 any 组，移列／摘除保留或结构', () => {
  const a = tagAtom('tag-x')
  const b = tagAtom('tag-y')
  const c = tagAtom('tag-z')
  const or = { any: [a, b] }
  assert.deepEqual(filterAddAtom(or, c, 'include'), { node: { any: [a, b, c] }, changed: true }, '或模式下再加包含＝并集')
  assert.deepEqual(filterAddAtom(or, a, 'include'), { node: or, changed: false }, '已在包含列不重复')
  assert.deepEqual(
    filterAddAtom(or, a, 'remove'),
    { node: { all: [{ any: [b] }, { not: a }] }, changed: true },
    '从包含挪到排除：仍留 one any 组（模式不丢）',
  )
  assert.deepEqual(
    filterAddAtom(or, c, 'remove'),
    { node: { all: [{ any: [a, b] }, { not: c }] }, changed: true },
    '排除了新原子：根 any 组外挂 not',
  )
  assert.deepEqual(filterDropAtom(or, a), { node: { any: [b] }, changed: true }, '摘一颗后剩一颗仍是 any')
  assert.deepEqual(filterDropAtom({ any: [a] }, a), { node: null, changed: true }, '摘最后一颗＝没有条件')
})

test('或查询语义：由查询引擎求值，包含满足任一，排除后命中不含被排除的', () => {
  const blocks: Block[] = [
    b('tag-x', '任务', { props: { _aliases: ['任务'], _lists: ['tag'] } }),
    b('tag-y', '想法', { props: { _aliases: ['想法'], _lists: ['tag'] } }),
    b('r-x', '只有任务', { props: { _tags: ['tag-x'] } }),
    b('r-y', '只有想法', { props: { _tags: ['tag-y'] } }),
    b('r-xy', '两者都有', { props: { _tags: ['tag-x', 'tag-y'] } }),
    b('r-none', '都没有'),
  ]
  const ids = (where: QueryNode): string[] => runQuery({ where }, { blocks }).map((h) => h.blockId).sort()
  const x = tagAtom('tag-x')
  const y = tagAtom('tag-y')
  assert.deepEqual(ids(quickFilterNode({ include: [x, y], remove: [], mode: 'all' })!), ['r-xy'], '且：两者都要有')
  assert.deepEqual(ids(quickFilterNode({ include: [x, y], remove: [], mode: 'any' })!), ['r-x', 'r-xy', 'r-y'], '或：满足任一')
  assert.deepEqual(
    ids(quickFilterNode({ include: [x, y], remove: [y], mode: 'any' })!),
    ['r-x'],
    '或＋排除：满足任一包含且不满足排除（两者都有的也被排除）',
  )
})

test('预设保存/读取：OR 条件树经 JSON 往返仍是同一份条件且读回或模式', () => {
  const state: QuickFilterState = {
    include: [pageAtom('a-page'), tagAtom('tag-x')],
    remove: [tagAtom('tag-y')],
    mode: 'any',
  }
  const node = quickFilterNode(state)!
  const saved = JSON.parse(JSON.stringify({ id: 'p1', name: '或筛选', where: node })) as {
    where: QueryNode
  }
  assert.deepEqual(saved.where, node, '保存再读回条件字节不变')
  assert.deepEqual(chipsOfFilter(saved.where), state, '读回后仍是或模式与同一组 chips')
  assert.deepEqual(filterSetMode(saved.where, 'all').node, quickFilterNode({ ...state, mode: 'all' }), '读回后仍可切回且')
})

test('任意条件树上的 chip 编辑：追加进根 all，挪列是改手势，不拆原有结构', () => {
  const a = tagAtom('tag-x')
  const b = tagAtom('tag-y')
  const first = filterAddAtom(null, a, 'include')
  assert.deepEqual(first, { node: a, changed: true })
  assert.deepEqual(filterAddAtom(first.node, a, 'include'), { node: first.node, changed: false }, '同一列不重复')
  const second = filterAddAtom(first.node, b, 'include')
  assert.deepEqual(second.node, { all: [a, b] }, '第二颗包成 all')
  const moved = filterAddAtom(second.node, a, 'remove')
  assert.deepEqual(moved.node, { all: [b, { not: a }] }, '挪列不是并存')

  // 复杂条件不被拆开：整棵树当作一个子项，新 chip 追加
  const complex: QueryNode = { any: [pageAtom('a-page'), { text: { nonempty: true } }] }
  const appended = filterAddAtom(complex, a, 'include')
  assert.deepEqual(appended.node, { all: [complex, a] })

  assert.deepEqual(filterDropAtom(second.node, a), { node: b, changed: true }, '摘一颗只动根层')
  assert.deepEqual(filterDropAtom(complex, a), { node: complex, changed: false }, '嵌套里的同形原子不摘')
  assert.deepEqual(filterDropAtom(a, a), { node: null, changed: true }, '最后一颗摘掉＝没有条件')
})

test('任意条件树拆成行筛选的两份：根层非原子是排除，嵌套 not 留在条件里', () => {
  const complex = { any: [pageAtom('a-page'), tagAtom('tag-y')] }
  const node = { all: [pageAtom('a-page'), { not: tagAtom('tag-x') }, complex] }
  assert.deepEqual(quickFilterParts(node), {
    include: { all: [pageAtom('a-page'), complex] },
    remove: [tagAtom('tag-x')],
  })
  assert.deepEqual(quickFilterParts({ not: tagAtom('tag-x') }), {
    include: null,
    remove: [tagAtom('tag-x')],
  })
  assert.deepEqual(quickFilterParts({ not: complex }), { include: { not: complex }, remove: [] }, '复合取反不是排除手势')
  const orGroup = { any: [pageAtom('a-page'), tagAtom('tag-x')] }
  assert.deepEqual(quickFilterParts(orGroup), { include: orGroup, remove: [] }, '根 any 原样作为包含条件')
  assert.deepEqual(
    quickFilterParts({ all: [orGroup, { not: tagAtom('tag-y') }] }),
    { include: orGroup, remove: [tagAtom('tag-y')] },
    '或＋排除：包含是 any 组，根层非原子仍拆成子树排除',
  )
})

test('空条件树＝没有筛选（面板里清空再应用是撤掉镜头）', () => {
  assert.equal(filterNodeActive(null), false)
  assert.equal(filterNodeActive({ all: [] }), false)
  assert.equal(filterNodeActive({ any: [] }), false)
  assert.equal(filterNodeActive(tagAtom('tag-x')), true)
})

/* ------------------------------------------------------------ 行筛选（大纲） */

const vrow = (id: string, depth: number, hasChildren = false): VisibleRow => ({
  block: b(id, id),
  depth,
  hidden: false,
  hasChildren,
})

test('行筛选：命中行留下、祖先留作上下文、兄弟按需藏', () => {
  // a
  //   a1
  //   a2（命中）
  // b
  const rows = [vrow('a', 0, true), vrow('a1', 1), vrow('a2', 1), vrow('b', 0)]
  const out = filterVisibleRows(rows, (r) => (r.block.id === 'a2' ? 'keep' : 'neutral'))
  assert.deepEqual(out.map((r) => r.block.id), ['a', 'a2'], '命中行与它的祖先留下')
  assert.equal(out[0]!.hasChildren, true, '祖先仍有可见孩子 ⇒ 折叠三角保留')
})

test('行筛选：排除连同子树一起去掉（`drop` 之后的更深行一律不留）', () => {
  const rows = [vrow('a', 0, true), vrow('a1', 1, true), vrow('a1a', 2), vrow('a2', 1), vrow('b', 0)]
  const out = filterVisibleRows(rows, (r) => (r.block.id === 'a1' ? 'drop' : 'keep'))
  assert.deepEqual(out.map((r) => r.block.id), ['a', 'a2', 'b'], 'a1 与它的孩子一起消失，兄弟还在')
})

test('行筛选：编辑现场的块能穿过被排除的祖先显示，祖先留作上下文', () => {
  const rows = [vrow('a', 0, true), vrow('a1', 1, true), vrow('a1a', 2), vrow('b', 0)]
  const out = filterVisibleRows(rows, () => 'drop', new Set(['a1a']))
  assert.deepEqual(out.map((r) => r.block.id), ['a', 'a1', 'a1a'], '保护行与祖先链留下；无关的 b 仍被排除')
})

test('行筛选：context 行（传递型命中的子树）可见，但显式 drop 仍优先', () => {
  const rows = [vrow('a', 0, true), vrow('a1', 1, true), vrow('a1a', 2), vrow('a2', 1), vrow('b', 0)]
  const out = filterVisibleRows(
    rows,
    (r) => (r.block.id === 'a' ? 'keep' : r.block.id === 'a2' ? 'drop' : 'neutral'),
    undefined,
    new Set(['a1', 'a1a', 'a2']),
  )
  assert.deepEqual(
    out.map((r) => r.block.id),
    ['a', 'a1', 'a1a'],
    'context 展开 a1/a1a；a2 被显式排除，子树不因 context 复活',
  )
})

test('行筛选：子块全被筛掉的行不画折叠三角', () => {
  const rows = [vrow('a', 0, true), vrow('a1', 1)]
  const hiddenChild = filterVisibleRows(rows, (r) => (r.block.id === 'a' ? 'keep' : 'neutral'))
  assert.deepEqual(hiddenChild.map((r) => r.block.id), ['a'])
  assert.equal(hiddenChild[0]!.hasChildren, false, '没有可见孩子 ⇒ 三角藏掉（点了没东西可折）')
})
