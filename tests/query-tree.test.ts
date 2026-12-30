/**
 * **条件树草稿的往返**：`specOfTree(treeOfSpec(s))` 必须与 `canonicalSpec(s)` 逐字节相等。
 *
 * 为什么这条比 UI 冒烟更先写：树 UI 的每个手势最后都落到「拼回一份 spec」这一处；
 * 拼错一个算子，界面上只是「改完没生效」，而没有任何一层报错。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  canonicalQuerySource,
  canonicalSpec,
  dayStartMs,
  isQueryNode,
  runQuery,
  shiftISO,
  specOfTree,
  treeIncomplete,
  treeLeafCount,
  treeNodeOfRow,
  treeOfSpec,
  TASK_STATUS_PROP_ID,
  type Block,
  type QuerySpec,
  type TreeRow,
} from '../src/core/index.ts'
import { isRelationPath } from '../src/core/query/relation-path.ts'
import { isTagPath, TAG_PATHS, type TagPath } from '../src/core/query/tag-paths.ts'

const roundTrip = (spec: QuerySpec): void => {
  const draft = treeOfSpec(spec)
  assert.ok(draft, `可编辑形状不该被拒：${JSON.stringify(spec)}`)
  assert.equal(JSON.stringify(specOfTree(draft)), JSON.stringify(canonicalSpec(spec)), JSON.stringify(spec))
}

test('属性比较：各算子拒绝非有限数，组合条件和 JSON 字面量中的数也须可落盘', () => {
  for (const op of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte']) {
    for (const value of [NaN, Infinity, -Infinity, [1, { n: Infinity }]]) {
      assert.equal(isQueryNode({ prop: { id: 'p', [op]: value } }), false, op)
    }
  }
  const query = (eq: unknown): QuerySpec => ({ where: { not: { any: [{ prop: { id: 'p', eq } }] } } })
  assert.equal(canonicalQuerySource(query(Infinity)), null)
  for (const value of [0, -1.5, false, 'Infinity', null, [1, { n: 0 }]]) {
    assert.deepEqual(canonicalQuerySource(query(value)), query(value))
  }
})

test('属性比较：输入超长数字和溢出的 JSON 数字时条件行保持未完成', () => {
  const row = (value: string) => treeNodeOfRow({ kind: 'prop', field: 'p', op: 'eq', value })
  assert.equal(row('9'.repeat(310)), null)
  assert.equal(row('[{"n":1e999}]'), null)
  assert.equal(row('['.repeat(8000) + '1e999' + ']'.repeat(8000)), null, '深层 JSON 的验形不依赖调用栈')
  assert.deepEqual(row('"Infinity"'), { prop: { id: 'p', eq: 'Infinity' } })
})

test('条件树往返：组／非／算子／待办预设／路径与方向／引用都逐字节相等', () => {
  const day = { up: { prop: { id: '_date', eq: '2026-10-20' } } }
  const cases: QuerySpec[] = [
    { where: { tag: '任务' } },
    { where: { text: '提到' } },
    { where: { search: { match: '计划 周会' } } },
    { where: { related: { to: 'x', path: 'children' } } },
    { where: { ref: 'x' } },
    { where: { is: 'x' } },
    { where: { role: 'journal' } },
    { where: { role: 'page' } },
    { where: { role: 'doc' } },
    { where: { role: 'note' } },
    { where: { prop: { id: 'p-1', eq: 1 } } },
    { where: { prop: { id: 'p-1', eq: '' } } },
    { where: { prop: { id: 'p-1', eq: '42' } } },
    { where: { prop: { id: 'p-1', eq: 'true' } } },
    { where: { prop: { id: 'p-1', neq: 'x' } } },
    { where: { prop: { id: 'p-1', contains: 'x' } } },
    { where: { prop: { id: 'p-1', gt: 3 } } },
    { where: { prop: { id: 'p-1', exists: false } } },
    { where: { prop: { id: 'p-1', empty: true } } },
    { where: { prop: { id: '_docMode', eq: true } } },
    { where: { prop: { id: '_docMode', eq: false } } },
    { where: { prop: { id: TASK_STATUS_PROP_ID, eq: false } } },
    { where: { prop: { id: TASK_STATUS_PROP_ID, eq: true } } },
    { where: { prop: { id: TASK_STATUS_PROP_ID, exists: false } } },
    { where: { all: [{ tag: '任务' }, { prop: { id: 'p-1', eq: false } }] }, limit: 5 },
    { where: { any: [{ tag: '甲' }, { text: '乙' }] }, sort: [{ by: '_date', dir: 'desc' }] },
    { where: { not: { tag: '任务' } } },
    { where: { not: { all: [{ tag: '甲' }, { text: '乙' }] } } },
    { where: { all: [{ not: { tag: '甲' } }, { any: [{ text: '乙' }, { prop: { id: 'p', eq: 7 } }] }] } },
    { where: { any: [] } },
    { where: { all: [{ any: [{ tag: '甲' }] }] } },
    { where: day },
    { where: { up: { prop: { id: '_date', eq: { rel: { days: 0 } } } } } },
    { where: { up: { prop: { id: '_date', eq: { rel: { days: 2 } } } } } },
    { where: { up: { prop: { id: '_date', eq: { rel: { days: -1 } } } } } },
    { where: { up: { prop: { id: '_date', eq: { rel: { days: 0 } } } } }, todayFrom: 'host' },
    { where: { up: { is: 'x' } } },
    { where: { down: { is: 'x' } } },
    { where: { near: { is: 'x' } } },
    { where: { all: [{ down: { is: 'x' } }, { near: { is: 'y' } }] } },
    { where: { prop: { id: '_date', eq: '$self' } } },
    // 方向是节点上的一格：任意叶子 / 整组都能挂（「上级匹配所有」两种形状各有字节）
    { where: { down: { text: 'x' } } },
    { where: { near: { tag: '甲' } } },
    { where: { up: { ref: 'x' } } },
    { where: { up: { prop: { id: 'p-1', eq: 7 } } } },
    { where: { up: { all: [{ tag: '甲' }, { text: '乙' }] } } },
    { where: { down: { any: [{ tag: '甲' }, { text: '乙' }] } } },
    { where: { all: [{ up: { tag: '甲' } }, { up: { tag: '乙' } }] } },
    { where: { not: { up: { ref: 'x' } } } },
    { where: { not: { down: { all: [{ tag: '甲' }, { text: '乙' }] } } } },
    { where: { prop: { id: '_date', eq: { rel: { days: 1 } } } } },
    { where: { up: { prop: { id: '_date', eq: '$self' } } } },
    // 时间范围：三种形状各自往返（值是本地日零点上的毫秒）
    { where: { prop: { id: 'core/created', gte: dayStartMs('2026-10-20') } } },
    { where: { prop: { id: 'core/modified', lt: dayStartMs('2026-10-20') } } },
    {
      where: {
        all: [
          { prop: { id: 'core/created', gte: dayStartMs('2026-10-20') } },
          { prop: { id: 'core/created', lt: dayStartMs('2026-10-21') } },
        ],
      },
    },
    // 不是零点的时刻没有日期等价物 ⇒ 当普通属性行（字节仍不变）
    { where: { prop: { id: 'core/created', gte: dayStartMs('2026-10-20') + 3_600_000 } } },
  ]
  for (const spec of cases) roundTrip(spec)
})

/**
 * **空组＝没有条件，不是恒真**（「默认不查询」）。
 *
 * `{all:[]}` 在判定里是恒真（`[].every`）——把「还没条件」拼成它，结果就是整个库。
 * 用户看着一个空组时想的是「还没开始筛」，所以树把它读成 `{any:[]}`（永不命中），
 * 与新建查询块的出生条件同一个形状。
 */
test('空组拼回去是「没有条件」：`{all:[]}` 读成 `{any:[]}`，绝不变成全库', () => {
  const draft = treeOfSpec({ where: { all: [] } })
  assert.ok(draft, '空 `all` 要能读进树（不是不可编辑形状）')
  assert.deepEqual(specOfTree(draft).where, { any: [] })
})

test('「某一天」就是 _date 属性；额外组合角色不折叠，当普通组逐字节往返', () => {
  const preset = treeOfSpec({
    where: { up: { prop: { id: '_date', eq: '2026-10-20' } } },
  })
  assert.ok(preset)
  assert.equal(preset.root.items[0]?.kind, 'leaf', '_date eq ⇒ 一行「某一天」')

  const combined: QuerySpec = {
    where: { up: { all: [{ prop: { id: '_date', eq: '2026-10-20' } }, { role: 'journal' }] } },
  }
  const draft = treeOfSpec(combined)
  assert.ok(draft)
  assert.equal(draft.root.items[0]?.kind, 'group', '带角色的组合当普通组，不假装认成预设')
  roundTrip(combined)
})

test('条件树：拆不动的形状返回 null（调用方走只读 JSON，不猜着拆一半）', () => {
  const hard: unknown[] = [
    // 方向里再套方向：UI 只给一层（语言层合法）
    { where: { up: { down: { text: 'x' } } } },
    // 「非」不在最外层：`{up:{not:…}}` 与 `{not:{up:…}}` 语义不同，只认后者
    { where: { up: { not: { text: 'x' } } } },
    // 对象、无 kind：拼回去会变字符串形态（语义同、字节不同，specKey 会误判「条件变了」）
    { where: { ref: { to: 'x' } } },
    { where: { role: 'nope' } },
    { where: { not: { not: { tag: 'x' } } } },
    { where: { prop: { id: 'p', eq: 1, neq: 2 } } },
  ]
  for (const spec of hard) assert.equal(treeOfSpec(spec as QuerySpec), null, JSON.stringify(spec))
})

test('引用行：指名＋kind 收窄可编辑（拼回与 canonical 字节相等）；不限目标是空目标位', () => {
  roundTrip({ where: { ref: { to: 'x', kind: 'inline' } } })
  roundTrip({ where: { ref: { kind: ['inline', 'property'] } } })
  roundTrip({ where: { ref: {} } })
  // 收窄 kind 的字符串形态先过 canonical 再进树（读路径给的都是 canonical）
  roundTrip(canonicalSpec({ where: { ref: { to: 'x', kind: 'inline' } } }))
})

test('标签路径控件值与条件树往返：17 项顺序稳定，选择后保留目标和 path', () => {
  const paths = Object.keys(TAG_PATHS) as TagPath[]
  assert.equal(paths.length, 17)
  for (const [index, path] of paths.entries()) {
    assert.ok(isTagPath(path), `标签路径 ${index + 1}`)
    assert.ok(isRelationPath(path), `关系路径 ${index + 1}`)
    const spec: QuerySpec = { where: { related: { to: 'anime-tag', path } } }
    roundTrip(spec)
    assert.deepEqual(treeNodeOfRow({ kind: 'ref', target: 'anime-tag', path }), spec.where)
  }
})

test('格式行与外链行：往返逐字节相等；空 marks ＝ 还没选（未完成），空 url ＝ 有外链即可', () => {
  roundTrip({ where: { mark: { bg: 'red' } } })
  roundTrip({ where: { mark: { bg: 'red', bold: true } } })
  // 未按固定键序的写法进来、归一化形状出去——specKey 相同
  roundTrip({ where: { mark: { bold: true, bg: 'red' } } })
  roundTrip({ where: { link: { url: 'example.com' } } })
  roundTrip({ where: { link: {} } })
  assert.equal(treeNodeOfRow({ kind: 'mark', value: {} }), null, '空 marks 恒真 ⇒ 行未完成，不许拼出去')
  assert.deepEqual(treeNodeOfRow({ kind: 'link', url: '' }), { link: {} }, '空 url ＝「有外链即可」，是完整条件')
  // 新行缺省即完整：不限目标的引用也是一条成立的条件
  assert.deepEqual(treeNodeOfRow({ kind: 'ref', target: '' }), { ref: {} })
  assert.deepEqual(treeNodeOfRow({ kind: 'ref', target: '', kinds: ['inline'] }), { ref: { kind: ['inline'] } })
})

test('「非」在外、方向在内：两种语义不混成一种形状', () => {
  // 没有这样的上级（最常用）⇒ 可编辑，拼回去逐字节相等
  roundTrip({ where: { not: { up: { ref: 'x' } } } })
  // 上级里存在一块不满足 ⇒ 只读 JSON（语言层合法，树不生成它）
  assert.equal(treeOfSpec({ where: { up: { not: { ref: 'x' } } } }), null)
})

test('方向挂组与挂叶子是两种形状：「同一处满足整组」≠「各条件各找一处」', () => {
  const one: QuerySpec = { where: { up: { all: [{ tag: '甲' }, { text: '乙' }] } } }
  const each: QuerySpec = { where: { all: [{ up: { tag: '甲' } }, { up: { text: '乙' } }] } }
  roundTrip(one)
  roundTrip(each)
  assert.notEqual(
    JSON.stringify(specOfTree(treeOfSpec(one)!)),
    JSON.stringify(specOfTree(treeOfSpec(each)!)),
    '两种语义的字节必须不同（否则 specKey 判不出「条件变了」）',
  )
})

test('合成根上的方向也是真的（用户给根组挂了上级）', () => {
  const draft = treeOfSpec({ where: { tag: 'x' } })
  assert.ok(draft && draft.synthesizedRoot)
  draft.root.dir = 'up'
  assert.deepEqual(specOfTree(draft).where, { up: { tag: 'x' } }, '不因为多了方向就包一层 all')
})

test('时间范围：就在这一天＝[当天零点, 次日零点)，从起／早于各是一侧', () => {
  const start = dayStartMs('2026-10-20')
  const next = dayStartMs(shiftISO('2026-10-20', 1))
  const row: TreeRow = { kind: 'stamp', field: 'core/created', op: 'on', date: '2026-10-20' }
  assert.deepEqual(
    treeNodeOfRow(row),
    { all: [{ prop: { id: 'core/created', gte: start } }, { prop: { id: 'core/created', lt: next } }] },
    '「就在这一天」展开成半开区间，不含次日零点',
  )

  const mk = (id: string, created: number): Block => ({ id, content: [], children: [], created, modified: created })
  const blocks = [
    mk('before', start - 1),
    mk('mid', start + 12 * 3_600_000),
    mk('edge', next),
  ]
  const hits = (r: TreeRow) =>
    runQuery({ where: treeNodeOfRow(r)! }, { blocks }).map((h) => h.blockId)

  assert.deepEqual(hits(row), ['mid'], '当天中午命中、次日零点不命中')
  assert.deepEqual(hits({ ...row, op: 'after' }), ['mid', 'edge'], '从这天起＝当天零点以后')
  assert.deepEqual(hits({ ...row, op: 'before' }), ['before'], '早于这一天＝当天零点以前')
})

test('多键排序拆得动：树草稿整组保全，拼回去逐字节相等（树自己不编辑它，抬头排序面板是唯一入口）', () => {
  const multi: QuerySpec = { where: { tag: 'x' }, sort: [{ by: 'a', dir: 'asc' }, { by: 'b', dir: 'desc' }] }
  const draft = treeOfSpec(multi)
  assert.ok(draft, '多键排序不再把整份条件逼进 JSON')
  assert.deepEqual(draft.sort, multi.sort)
  assert.equal(JSON.stringify(specOfTree(draft)), JSON.stringify(canonicalSpec(multi)), '往返逐字节相等')
})

test('条件树：没填完的行要能被指出来（不静默丢掉刚敲的那一行）', () => {
  // tag／text 行的空值现在是「存在量化」的完整条件（有任意标签／有正文），
  // 「没填完」的样本改用属性行——值位空才是真未完成。
  const draft = treeOfSpec({ where: { all: [{ tag: '任务' }, { prop: { id: TASK_STATUS_PROP_ID, eq: 1 } }] } })
  assert.ok(draft)
  assert.equal(treeIncomplete(draft.root), false)
  const leaf = draft.root.items[1]
  assert.ok(leaf && leaf.kind === 'leaf' && leaf.row.kind === 'prop')
  leaf.row.value = ''
  assert.equal(treeIncomplete(draft.root), true)
  assert.equal(treeLeafCount(draft.root), 2, '条数按叶子算（未填的也算一条，用户看得见）')
})

test('相对时间窗：「最近 N 天」存表达式（{rel:{days}}），往返逐字节相等', () => {
  roundTrip({ where: { prop: { id: 'core/modified', gte: { rel: { days: -7 } } } } })
  // 拆回来必须是「时间行的 recent 档」，不是普通属性行
  const draft = treeOfSpec({ where: { prop: { id: 'core/created', gte: { rel: { days: -3 } } } } })
  assert.ok(draft)
  const row = draft.root.items[0]
  assert.ok(row && row.kind === 'leaf' && row.row.kind === 'stamp')
  if (row.kind === 'leaf' && row.row.kind === 'stamp') {
    assert.equal(row.row.op, 'recent')
    assert.equal(row.row.days, 3)
  }
  // lt 档的相对界不是「时间行」生成的形状，但普通属性行能按 JSON 字面量诚实编辑（往返仍逐字节）
  roundTrip({ where: { prop: { id: 'core/modified', lt: { rel: { days: -7 } } } } })
})

/* ------------------------------------------------------------ 草稿批次（字段覆盖率的分母） */

import { batchSpecOfDraft } from '../src/core/index.ts'

test('batchSpecOfDraft：没填完的行摘掉，不把已钉住的条件抹掉', () => {
  const draft = treeOfSpec({ where: { tag: 't1' } })!
  // 用户在标签行下面又加了一条属性行，值还没填——草稿含未完成行
  draft.synthesizedRoot = false
  draft.root = {
    kind: 'group',
    mode: 'all',
    not: false,
    items: [
      { kind: 'leaf', not: false, row: { kind: 'tag', value: 't1' } },
      { kind: 'leaf', not: false, row: { kind: 'prop', field: 'p1', op: 'eq', value: '   ' } },
    ],
  }
  const spec = batchSpecOfDraft(draft)
  assert.deepEqual(
    spec?.where,
    { all: [{ tag: 't1' }] },
    '未完成的行摘掉：批次＝已钉住的标签那批块（覆盖率的分母）',
  )
  assert.equal(treeIncomplete(draft.root), true, '草稿本身仍是未完成（「应用」照旧禁用——批次只是候选分母）')
  // 一条完整的都没有 ⇒ undefined（下拉回落全量，不假装知道答案）
  draft.root = { ...draft.root, items: [draft.root.items[1]!] }
  assert.equal(batchSpecOfDraft(draft), undefined)
})

test('存在量化行往返：tag 空→_tags exists、text 空→{nonempty}、children 行，全部逐字节', () => {
  roundTrip({ where: { prop: { id: '_tags', exists: true } } }, )
  roundTrip({ where: { not: { prop: { id: '_tags', exists: true } } } })
  roundTrip({ where: { text: { nonempty: true } } })
  roundTrip({ where: { children: true } })
  roundTrip({ where: { not: { children: true } } })
  // _tags 的其它算子不映射成标签行（拼回字节不同）：走通用属性行如实显示
  roundTrip({ where: { prop: { id: '_tags', exists: false } } })
})

test('标签行的「含子标签」往返：desc:true 保对象形态，缺省压回字符串', () => {
  roundTrip({ where: { tag: { id: 't1', desc: true } } })
  // 非 canonical 写法（对象但不带 desc）归一化后与字符串形态同字节——同一语义不许两种写法
  const loose = { where: { tag: { id: 't1' } } } as unknown as QuerySpec
  assert.deepEqual(canonicalSpec(loose), { where: { tag: 't1' } })
  assert.deepEqual(specOfTree(treeOfSpec(loose)!), { where: { tag: 't1' } })
  assert.deepEqual(treeNodeOfRow({ kind: 'tag', value: 't1', desc: true }), { tag: { id: 't1', desc: true } })
  // 值位空时开关没有意义：拼回仍是「有任意标签」
  assert.deepEqual(treeNodeOfRow({ kind: 'tag', value: '', desc: true }), { prop: { id: '_tags', exists: true } })
})

test('存在量化行是完整条件：空值行不进「未完成」（应用不禁用），拒形拆不动', () => {
  assert.deepEqual(treeNodeOfRow({ kind: 'tag', value: '' }), { prop: { id: '_tags', exists: true } })
  assert.deepEqual(treeNodeOfRow({ kind: 'text', value: '' }), { text: { nonempty: true } })
  assert.deepEqual(treeNodeOfRow({ kind: 'children' }), { children: true })
  // 恒真/布尔假档是拒形：返回 null ⇒ 只读 JSON，不假装能编辑
  assert.equal(treeOfSpec({ where: { text: '' } as unknown as QuerySpec['where'] }), null)
  assert.equal(treeOfSpec({ where: { children: false } as unknown as QuerySpec['where'] }), null)
})

test('刚加的空组算没填完：当场写进去会先变成一条都不命中；根组空着是「还没有条件」', () => {
  const root = { kind: 'group' as const, mode: 'all' as const, not: false, items: [] }
  assert.equal(treeIncomplete(root), false)
  assert.equal(treeIncomplete({ ...root, items: [{ ...root, mode: 'any' as const }] }), true)
})
