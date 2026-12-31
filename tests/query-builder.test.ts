/**
 * **条件的人话投影**（`ui/query/query-builder.ts` 的 `queryChips`）。
 *
 * 判据只有两条：
 *   ① **同一份树**：chip 与条件树读的是同一个模型（方向、「非」、组、某一天都拆得动）；
 *   ② **修饰管整组**：`{not:{all:[A,B]}}` 是一条「非·（A 且 B）」，不是两条「非 A」「非 B」；
 *      方向同理 —— 组挂方向与每条各挂方向必须读得出区别。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chipSegText, queryChipSegments, queryChips } from '../src/ui/query/query-builder.ts'
import { dayStartMs, type QuerySpec } from '../src/core/index.ts'

const fields = [{ id: 'p', label: '状态' }]
const chips = (where: QuerySpec['where']): string[] => queryChips({ where }, fields)

test('段投影：标签值是 token 段，拼回的字符串与 `queryChips` 逐字一致', () => {
  const segs = queryChipSegments({ where: { tag: { id: 't1', desc: true } } }, fields, undefined, undefined, (id) =>
    id === 't1' ? '人物' : '',
  )
  assert.deepEqual(segs, [[{ tag: { id: 't1', name: '人物' } }, { text: '（含子标签）' }]])
  assert.deepEqual(segs.map(chipSegText), ['#人物（含子标签）'])
  // 复合句里标签段不丢、不串位：组连接词仍是普通文字段
  const joined = queryChipSegments({ where: { all: [{ tag: 't1' }, { text: '在吗' }] } }, fields, undefined, undefined, () =>
    '人物',
  )
  assert.deepEqual(joined.map(chipSegText), queryChips({ where: { all: [{ tag: 't1' }, { text: '在吗' }] } }, fields, undefined, undefined, () => '人物'))
})

test('普通叶子：标签／正文／属性按人话读', () => {
  assert.deepEqual(chips({ tag: '任务' }), ['#任务'])
  assert.deepEqual(chips({ text: '提到' }), ['正文含「提到」'])
  assert.deepEqual(chips({ prop: { id: 'p', eq: false } }), ['状态 ＝ false'])
  assert.deepEqual(chips({ prop: { id: 'p', exists: true } }), ['状态 有这一栏'])
})

test('属性：定义不在了说「属性已删除」；系统槽用它的显示名', () => {
  assert.deepEqual(chips({ prop: { id: 'gone', eq: 1 } }), ['属性已删除 ＝ 1'])
  assert.deepEqual(chips({ prop: { id: '_date', gte: '2026-10-20' } }), ['日记日期 ≥ 2026-10-20'])
})

test('`select` 的值是选项 id：chip 要显示选项名（判据按字段 kind）', () => {
  const withChoices = queryChips(
    { where: { prop: { id: 'p', eq: 'c1' } } },
    [{ id: 'p', label: '状态', kind: 'select' }],
    (propId) => (propId === 'p' ? [{ id: 'c1', label: '已完成' }] : []),
  )
  assert.deepEqual(withChoices, ['状态 ＝ 已完成'])
})

test('`ref` 属性的值是块 id：chip 要显示目标块名，不把裸 id 摆给用户', () => {
  const refFields = [{ id: 'r', label: '引用测试', kind: 'ref' as const }]
  assert.deepEqual(
    queryChips({ where: { prop: { id: 'r', eq: 'blk1' } } }, refFields, undefined, (id) =>
      id === 'blk1' ? '项目页' : '已删除',
    ),
    ['引用测试 ＝ 项目页'],
  )
})

test('引用／这一块／角色：这些形状以前一律是「复合条件」', () => {
  const label = (id: string) => (id === 'x' ? '目标块' : id)
  assert.deepEqual(queryChips({ where: { ref: 'x' } }, fields, undefined, label), ['引用了 目标块'])
  assert.deepEqual(queryChips({ where: { is: 'x' } }, fields, undefined, label), ['这一块 目标块'])
  assert.deepEqual(queryChips({ where: { role: 'journal' } }, fields), ['日记'])
  assert.deepEqual(queryChips({ where: { role: 'doc' } }, fields), ['文档'])
  assert.deepEqual(queryChips({ where: { role: 'note' } }, fields), ['备注'])
  assert.deepEqual(queryChips({ where: { up: { is: '$self' } } }, fields), ['在 所在块 之下'])
})

test('某一天：固定日期／相对／与所在块同一天', () => {
  assert.deepEqual(chips({ prop: { id: '_date', eq: '2026-10-20' } }), ['2026-10-20 那天'])
  assert.deepEqual(chips({ prop: { id: '_date', eq: { rel: { days: 0 } } } }), ['今天'])
  assert.deepEqual(chips({ prop: { id: '_date', eq: { rel: { days: 2 } } } }), ['今天 +2 天'])
  assert.deepEqual(chips({ prop: { id: '_date', eq: { rel: { days: -1 } } } }), ['今天 -1 天'])
  assert.deepEqual(
    chips({ up: { prop: { id: '_date', eq: '$self' } } }),
    ['在…之下 · 与所在块同一天'],
  )
})

test('时间范围读成一句：字段 ＋ 问法 ＋ 日期', () => {
  assert.deepEqual(
    chips({ prop: { id: 'core/created', gte: dayStartMs('2026-10-20') } }),
    ['创建时间 从这天起 2026-10-20'],
  )
  assert.deepEqual(
    chips({ prop: { id: 'core/modified', lt: dayStartMs('2026-10-20') } }),
    ['修改时间 早于这一天 2026-10-20'],
  )
  assert.deepEqual(
    chips({
      all: [
        { prop: { id: 'core/created', gte: dayStartMs('2026-10-20') } },
        { prop: { id: 'core/created', lt: dayStartMs('2026-10-21') } },
      ],
    }),
    ['创建时间 就在这一天 2026-10-20'],
  )
})

test('修饰管整组：「非（A 且 B）」不是两条「非 A」', () => {
  assert.deepEqual(chips({ not: { all: [{ tag: '甲' }, { tag: '乙' }] } }), ['非·（#甲 且 #乙）'])
  assert.deepEqual(chips({ not: { tag: '甲' } }), ['非·#甲'])
})

test('方向挂组与每条各挂：两种形状读得出区别（且各是一条／两条）', () => {
  assert.deepEqual(chips({ up: { all: [{ tag: '甲' }, { tag: '乙' }] } }), ['在…之下 · （#甲 且 #乙）'])
  assert.deepEqual(chips({ all: [{ up: { tag: '甲' } }, { up: { tag: '乙' } }] }), ['在…之下 · #甲', '在…之下 · #乙'])
  assert.deepEqual(chips({ not: { up: { ref: 'x' } } }), ['非·在…之下 · 引用了 x'])
})

test('只指定目标的引用与字符串引用显示同一条条件，当前宿主的单项组也能编辑', () => {
  assert.deepEqual(chips({ ref: { to: 'x' } }), ['引用了 x'])
  assert.deepEqual(chips({ any: [{ ref: { to: '$self' } }] }), chips({ any: [{ ref: '$self' }] }))
})

test('拆不动的形状照旧说「复合条件」（不猜着拆一半）', () => {
  assert.deepEqual(chips({ up: { not: { tag: 'x' } } }), ['复合条件（用 JSON 编辑）'])
  assert.deepEqual(chips({ up: { down: { tag: 'x' } } }), ['复合条件（用 JSON 编辑）'])
})
