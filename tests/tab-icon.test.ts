/**
 * 页签图标派生：真实块类型/身份/行样式各归其位，普通块不再落到页面 file。
 *
 * 断言口径：显式 `_icon` > 角色/类型 > 任务属性 > 借标签脸 > 行样式；
 * 标题级别按 `doc` 里的真实祖先链派生；所有默认图标名都在 icon-catalog 里。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSET_TYPE,
  CODE_TYPE,
  DERIVED_CARDS,
  DIVIDER_TYPE,
  EMBED_TYPE,
  MATH_TYPE,
  QUOTE_TYPE,
  TASK_STATUS_PROP_ID,
  TASK_STATUS_TODO_ID,
  VIEW_KIND_ICON,
  mkTagBlock,
  tabIconOf,
  FEED_TAB_ICON,
  type Block,
  type Doc,
} from '../src/core/index.ts'
import { ICON_PATHS } from '../src/view/icon-catalog.ts'

let seq = 0
const block = (props?: Block['props'], children: Block[] = []): Block => ({
  id: `tab-icon-${++seq}`,
  content: [],
  children,
  created: 0,
  modified: 0,
  ...(props ? { props } : {}),
})

const tagOf = (name: string, icon: string): Block => {
  const tag = mkTagBlock(name)
  tag.id = `tab-icon-tag-${name}`
  tag.props = { ...(tag.props ?? {}), _icon: icon }
  return tag
}

test('tabIconOf：普通块按行样式给图例——无序 list／有序 list-ordered／段落 pilcrow', () => {
  assert.equal(tabIconOf(block()), 'lucide:list', '默认大纲行是无序列表')
  assert.equal(tabIconOf(block({ _style: 'ul' })), 'lucide:list')
  assert.equal(tabIconOf(block({ _style: 'ol' })), 'lucide:list-ordered')
  assert.equal(tabIconOf(block({ _style: 'p' })), 'lucide:pilcrow')
  assert.notEqual(tabIconOf(block()), 'lucide:file', '普通块不能冒充页面的 file 图标')
})

test('tabIconOf：标题按呈现级别派生 heading-1..6，超过 6 封顶，缺 doc 用通用 heading', () => {
  const h1 = block({ _style: 'h' })
  const chain = [h1]
  let parent = h1
  for (let i = 2; i <= 6; i++) {
    const child = block({ _style: 'h' })
    parent.children = [child]
    parent = child
    chain.push(child)
  }
  const doc: Doc = { roots: [h1], focusRootId: h1.id }
  chain.forEach((b, i) => {
    assert.equal(tabIconOf(b, { doc }), `lucide:heading-${i + 1}`, `第 ${i + 1} 级标题`)
  })
  const h7 = block({ _style: 'h' })
  chain[5]!.children = [h7]
  assert.equal(tabIconOf(h7, { doc }), 'lucide:heading-6', '超过 H6 封顶到 heading-6')
  assert.equal(tabIconOf(block({ _style: 'h' })), 'lucide:heading', '缺 doc 时用通用 heading')
  assert.equal(tabIconOf(h1, { doc: { roots: [] } }), 'lucide:heading', 'doc 里找不到这一块时用通用 heading')
  assert.equal(
    tabIconOf(h1, { doc: { roots: [h1, block()] } }),
    'lucide:heading-2',
    '非聚焦面顶层标题封顶 H2',
  )
})

test('tabIconOf：角色身份——标签 hash／日记 calendar／页面 file／查询 list-filter／定义 sliders-horizontal', () => {
  assert.equal(tabIconOf(block({ _lists: ['tag'] })), 'lucide:hash')
  assert.equal(tabIconOf(block({ _date: '2026-12-18' })), 'lucide:calendar')
  assert.equal(tabIconOf(block({ _lists: ['page'] })), 'lucide:file')
  assert.equal(tabIconOf(block({ _query: { where: { all: [] } } })), 'lucide:list-filter')
  assert.equal(tabIconOf(block({ _kind: 'text' })), 'lucide:sliders-horizontal')
  assert.equal(tabIconOf(block({ _automation: { triggers: ['manual'] } })), 'lucide:zap')
})

test('tabIconOf：类型——代码 code／数学 sigma／分割线 minus／图片 image／引用 quote／露面 layers', () => {
  assert.equal(tabIconOf(block({ _type: CODE_TYPE })), 'lucide:code')
  assert.equal(tabIconOf(block({ _type: MATH_TYPE })), 'lucide:sigma')
  assert.equal(tabIconOf(block({ _type: DIVIDER_TYPE })), 'lucide:minus')
  assert.equal(tabIconOf(block({ _type: ASSET_TYPE })), 'lucide:image')
  assert.equal(tabIconOf(block({ _type: QUOTE_TYPE })), 'lucide:quote')
  assert.equal(
    tabIconOf(block({ _type: EMBED_TYPE, _embed: { block: 'source', view: '' } })),
    'lucide:layers',
  )
})

test('tabIconOf：任务（带任务状态属性）给 checkbox 图标', () => {
  assert.equal(
    tabIconOf(block({ [TASK_STATUS_PROP_ID]: TASK_STATUS_TODO_ID })),
    'lucide:check-square',
  )
  assert.equal(
    tabIconOf(block({ [TASK_STATUS_PROP_ID]: TASK_STATUS_TODO_ID, _style: 'h' })),
    'lucide:check-square',
    '任务身份压过行样式',
  )
})

test('tabIconOf：显式 _icon 永远最优先（页面/标签/标题/任务/代码/引用）', () => {
  const cases: Array<Block['props']> = [
    { _lists: ['page'], _icon: 'lucide:book-open' },
    { _lists: ['tag'], _icon: 'lucide:target' },
    { _style: 'h', _icon: 'lucide:star' },
    { [TASK_STATUS_PROP_ID]: TASK_STATUS_TODO_ID, _icon: 'lucide:rocket' },
    { _type: CODE_TYPE, _icon: 'lucide:braces' },
    { _type: QUOTE_TYPE, _icon: 'lucide:message-square-quote' },
  ]
  for (const props of cases) assert.equal(tabIconOf(block(props)), props!._icon)
})

test('tabIconOf：无自身结构时借主标签的显式 _icon（只认第一枚）', () => {
  const first = tagOf('甲', 'lucide:flag')
  const second = tagOf('乙', 'lucide:target')
  const find = (id: string): Block | undefined => (id === first.id ? first : id === second.id ? second : undefined)
  assert.equal(tabIconOf(block({ _tags: [first.id, second.id] }), { find }), 'lucide:flag')
  const plain = mkTagBlock('无脸')
  plain.id = 'tab-icon-tag-plain'
  const withPlain = (id: string): Block | undefined => (id === plain.id ? plain : find(id))
  assert.equal(tabIconOf(block({ _tags: [plain.id, second.id] }), { find: withPlain }), 'lucide:list')
  assert.equal(tabIconOf(block({ _tags: [first.id] })), 'lucide:list', '没有 find 不走借形档')
})

test('tabIconOf：每个默认/级别图标名都在 icon-catalog（未知名会降级成 circle-help）', () => {
  const h1 = block({ _style: 'h' })
  const chain = [h1]
  let parent = h1
  for (let i = 2; i <= 6; i++) {
    const child = block({ _style: 'h' })
    parent.children = [child]
    parent = child
    chain.push(child)
  }
  const doc: Doc = { roots: [h1] }
  const icons = new Set<string>([
    tabIconOf(block()),
    tabIconOf(block({ _style: 'p' })),
    tabIconOf(block({ _style: 'ol' })),
    ...chain.map((b) => tabIconOf(b, { doc })),
    tabIconOf(block({ _lists: ['tag'] })),
    tabIconOf(block({ _date: '2026-12-18' })),
    tabIconOf(block({ _lists: ['page'] })),
    tabIconOf(block({ _query: { where: { all: [] } } })),
    tabIconOf(block({ _kind: 'text' })),
    tabIconOf(block({ _automation: { triggers: ['manual'] } })),
    tabIconOf(block({ _type: CODE_TYPE })),
    tabIconOf(block({ _type: MATH_TYPE })),
    tabIconOf(block({ _type: DIVIDER_TYPE })),
    tabIconOf(block({ _type: ASSET_TYPE })),
    tabIconOf(block({ _type: QUOTE_TYPE })),
    tabIconOf(block({ _type: EMBED_TYPE, _embed: { block: 'source', view: '' } })),
    tabIconOf(block({ [TASK_STATUS_PROP_ID]: TASK_STATUS_TODO_ID })),
  ])
  for (const icon of icons) {
    assert.ok(icon.startsWith('lucide:'), `默认图标应带 lucide: 前缀：${icon}`)
    assert.ok(Object.hasOwn(ICON_PATHS, icon.slice('lucide:'.length)), `icon-catalog 缺 ${icon}`)
  }
})

test('日历与日记流换脸：日记流单枚日历，日历视图/派生卡带日格', () => {
  assert.equal(FEED_TAB_ICON, 'lucide:calendar')
  assert.equal(VIEW_KIND_ICON.calendar, 'lucide:calendar-days')
  assert.equal(DERIVED_CARDS.find((d) => d.id === 'calendar')?.icon, 'lucide:calendar-days')
  for (const icon of [FEED_TAB_ICON, VIEW_KIND_ICON.calendar]) {
    assert.ok(icon.startsWith('lucide:'))
    assert.ok(Object.hasOwn(ICON_PATHS, icon.slice('lucide:'.length)))
  }
})
