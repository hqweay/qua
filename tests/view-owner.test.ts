/**
 * **拥有者模型**（`core/view-owner.ts`）：谁拥有配置、绑定只存指针、缺省看法按源给。
 *
 * 这一层是「同一批块在两处各有一份配置」的**唯一解**。四条断言对应四种曾经真实发生过的错法：
 *   ① 读回来的配置不是写进去的那个（拥有者解析错）；
 *   ② 写一格把别的字段一起抹掉（`applyOwnerPatch` 整份替换）；
 *   ③ 露面自己拥有配置（于是改一处另一处不动）；
 *   ④ 缺省看法按 kind 猜（items 源画出「大纲」——一批引用被当成一棵树）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyOwnerPatch,
  bindingOfEmbed,
  canonicalMountEntries,
  defaultKindFor,
  ownerDataOfBlock,
  ownerDataOfTab,
  readViewSet,
  resolveBoundView,
  sourceOfOwner,
  storedKindsFor,
  withBlockOwnerData,
  withTabOwnerData,
  type Block,
  type MountEntry,
} from '../src/core/index.ts'
import { textRuns } from '../src/core/model/runs.ts'

const mk = (id: string, text: string, props?: Record<string, unknown>): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  ...(props ? { props } : {}),
})

const QUERY = { where: { text: '待办' } }
const localTab = (over: Partial<Extract<MountEntry, { kind: 'local' }>> = {}): Extract<MountEntry, { kind: 'local' }> => ({
  id: 't-1',
  kind: 'local',
  label: '我的',
  spec: QUERY,
  views: [],
  ...over,
})

/* ------------------------------------------------------------ 缺省看法 */

test('defaultKindFor：缺省恒为**大纲**', () => {
  assert.equal(defaultKindFor({ kind: 'children', blockId: 'a' }), 'outline')
  assert.equal(defaultKindFor({ kind: 'query', spec: QUERY }), 'outline')
})

test('storedKindsFor：结构映射表与导图只接 children（命中集合没有「第 k 个孩子」）', () => {
  assert.ok(storedKindsFor({ kind: 'children', blockId: 'a' }).includes('list-table'))
  assert.ok(storedKindsFor({ kind: 'children', blockId: 'a' }).includes('mindmap'))
  const src = { kind: 'query' as const, spec: QUERY }
  assert.ok(!storedKindsFor(src).includes('list-table'), 'query 不该有结构映射表')
  assert.ok(!storedKindsFor(src).includes('mindmap'), 'query 不该有导图')
  assert.ok(storedKindsFor(src).includes('cards'), 'query 有卡片（默认画廊，分组即看板）')
})

/* ------------------------------------------------------------ 读：拥有者 */

test('ownerDataOfBlock：读 `_query`／`_views`／`_activeView`；查询块的名字不在数据里', () => {
  const q = mk('q', '本页的待办', {
    _query: QUERY,
    _views: [{ id: 'v-1', kind: 'table', table: { columns: [{ key: 'title' }] } }],
    _activeView: 'v-1',
  })
  const data = ownerDataOfBlock(q)
  assert.deepEqual(data.query, QUERY, '查询块的条件就是它的源')
  assert.equal(data.views.length, 1)
  assert.equal(data.activeView, 'v-1')
  assert.equal(data.label, undefined, '块的名字是它的地址，不在这一份数据里')
  assert.equal(readViewSet(data).active?.kind, 'table')
})

test('ownerDataOfTab：只有 local 有配置；derived 返回 null（它不拥有）', () => {
  const data = ownerDataOfTab(localTab())
  assert.ok(data)
  assert.equal(data!.query?.where !== undefined, true)
  assert.equal(ownerDataOfTab({ id: 'd-refs', kind: 'derived', source: 'refs' }), null, '内置栏没有配置')
})

test('sourceOfOwner：有 query 就是查询源；否则看块自己的源（收藏／children）', () => {
  const tab = localTab()
  assert.deepEqual(sourceOfOwner({ kind: 'tab', host: { kind: 'block', blockId: 'h' }, tabId: 't-1' }, ownerDataOfTab(tab)!), {
    kind: 'query',
    spec: QUERY,
  })
  const plain = mk('p', '普通块')
  assert.deepEqual(sourceOfOwner({ kind: 'block', blockId: 'p' }, ownerDataOfBlock(plain), plain), {
    kind: 'children',
    blockId: 'p',
  })
})

/* ------------------------------------------------------------ 写：只写给出的字段 */

test('applyOwnerPatch：不传的字段保持原值（改排序不该把条件抹掉）', () => {
  const before = {
    query: QUERY,
    views: [{ id: 'v-1', kind: 'table' as const }],
    activeView: 'v-1',
    label: '我的',
  }
  const after = applyOwnerPatch(before, { views: [{ id: 'v-1', kind: 'table' as const, name: '表' }] })
  assert.deepEqual(after.query, QUERY, '没传 query ⇒ 条件不动')
  assert.equal(after.activeView, 'v-1', '没传 activeView ⇒ 不动')
  assert.equal(after.label, '我的')
  assert.equal(after.views[0]!.name, '表')
})

test('applyOwnerPatch：`activeView: ""` 是**清掉**（回缺省看法），不是「没传」', () => {
  const before = { views: [{ id: 'v-1', kind: 'table' as const }], activeView: 'v-1' }
  assert.equal(applyOwnerPatch(before, { activeView: '' }).activeView, undefined)
  assert.equal(applyOwnerPatch(before, {}).activeView, 'v-1', '`undefined` 才是「没传」')
})

test('defaultDisplayProps：写/清/null 三态与 `_defaultFilter` 同一纪律（空数组＝只标题，是覆写不是没配）', () => {
  const before = { views: [{ id: 'v-1', kind: 'table' as const }] }
  // 写：白名单在场（空数组也是「在场」）
  const set = applyOwnerPatch(before, { defaultDisplayProps: [] })
  assert.deepEqual(set.defaultDisplayProps, [], '空数组＝只标题，覆写成立')
  assert.deepEqual(applyOwnerPatch(before, { defaultDisplayProps: ['p1'] }).defaultDisplayProps, ['p1'])
  // null ＝ 清掉（回 rich 默认）；undefined ＝ 没传（不动）
  assert.equal(applyOwnerPatch(set, { defaultDisplayProps: null }).defaultDisplayProps, undefined)
  assert.deepEqual(applyOwnerPatch(set, {}).defaultDisplayProps, [], '`undefined` 才是「没传」')
})

test('ownerDataOfBlock / withBlockOwnerData：`_defaultDisplayProps` 往返；坏形状读成「没配」', () => {
  const props = withBlockOwnerData(
    { _icon: 'lucide:x' },
    { views: [], defaultDisplayProps: ['p1'] },
  )
  assert.deepEqual(props?._defaultDisplayProps, ['p1'])
  assert.deepEqual(props?._icon, 'lucide:x', '别的系统属性原样保留')
  // 空集合删格：清掉覆写后属性袋里不留 `[]`
  const cleared = withBlockOwnerData({ _defaultDisplayProps: ['p1'] }, { views: [] })
  assert.equal(cleared?._defaultDisplayProps, undefined)
  // 读：合法值进 data；不是字符串数组 ⇒ 「没配」（rich 默认）
  const block = mk('b', '', { _defaultDisplayProps: ['p1'] })
  assert.deepEqual(ownerDataOfBlock(block).defaultDisplayProps, ['p1'])
  const bad = mk('b2', '', { _defaultDisplayProps: 'nope' })
  assert.equal(ownerDataOfBlock(bad).defaultDisplayProps, undefined, '坏形状读作「没配」，不判 corrupt')
})

test('withBlockOwnerData：空集合一律删掉那一格（不留空数组）', () => {
  const props = withBlockOwnerData({ _icon: 'lucide:x' }, { views: [], query: QUERY })
  assert.equal(props?._views, undefined, '空视图列表不该留一个 `[]`')
  assert.equal(props?._activeView, undefined)
  assert.deepEqual(props?._query, QUERY)
  assert.equal(props?._icon, 'lucide:x', '别的系统属性原样保留')
  assert.equal(withBlockOwnerData(undefined, { views: [] }), undefined, '什么都不剩 ⇒ 整个属性袋也不要')
})

test('withTabOwnerData：写回 local 条目，id 与名字不丢；views 按 query 源校验', () => {
  const entry = localTab({ views: [{ id: 'v-1', kind: 'table' }] })
  const next = withTabOwnerData(entry, { views: [{ id: 'v-1', kind: 'table' }, { id: 'v-2', kind: 'list-table' }], query: QUERY })
  assert.equal(next.kind, 'local')
  assert.equal((next as Extract<MountEntry, { kind: 'local' }>).id, 't-1', 'id 是这一栏的身份')
  assert.equal((next as Extract<MountEntry, { kind: 'local' }>).label, '我的')
  assert.deepEqual(
    (next as Extract<MountEntry, { kind: 'local' }>).views.map((v) => v.id),
    ['v-1'],
    '结构映射表要一棵树，而 local 栏只有命中集合 ⇒ 丢掉',
  )
})

test('local tab 的缺省层写回→落盘校验→读回：显隐／分段／显示覆写不丢', () => {
  // 写回缺省层的三个位，再过一遍落盘校验与读路——任何一环漏带字段，seg 就永远切不过去
  const written = withTabOwnerData(localTab(), {
    views: [],
    defaultShowPaths: false,
    defaultGroup: 'hostPage',
    defaultDisplayProps: [],
  })
  const stored = canonicalMountEntries([written])[0] as Extract<MountEntry, { kind: 'local' }>
  const data = ownerDataOfTab(stored)
  assert.equal(data?.defaultShowPaths, false, '行首路径显隐随栏往返')
  assert.equal(data?.defaultGroup, 'hostPage', '分段键随栏往返')
  assert.deepEqual(data?.defaultDisplayProps, [], '显示覆写随栏往返（空数组＝只标题，也是覆写）')
})

/* ------------------------------------------------------------ 绑定：只有指针 */

test('bindingOfEmbed：正文里的引用 + `_look` 就是一次绑定的全部', () => {
  const b = mk('e', '', { _look: 'outline' })
  b.content = [{ id: 'r1', t: 'ref', to: 'a' }]
  assert.deepEqual(bindingOfEmbed(b), { owner: { kind: 'block', blockId: 'a' }, view: 'outline' })
  assert.equal(bindingOfEmbed(mk('n', '普通')), null)
})

test('resolveBoundView：`outline`／`""`／具体 id 三种含义分开；id 没了要报降级', () => {
  const data = { views: [{ id: 'v-1', kind: 'table' as const }], activeView: 'v-1' }
  assert.equal(resolveBoundView({ owner: { kind: 'block', blockId: 'q' }, view: 'outline' }, data).view, null)
  assert.equal(resolveBoundView({ owner: { kind: 'block', blockId: 'q' }, view: '' }, data).view?.id, 'v-1')
  const gone = resolveBoundView({ owner: { kind: 'block', blockId: 'q' }, view: 'v-gone' }, data)
  assert.equal(gone.degraded, true, '要能说一句「这张视图已不存在」')
  assert.equal(gone.view?.id, 'v-1', '退回目标自己的默认看法')
})

/* ------------------------------------------------------------ 落盘形状 */

test('canonicalMountEntries：两种 kind 的必填字段各自成立，坏项只丢这一项', () => {
  const entries = canonicalMountEntries([
    { id: 't-1', kind: 'local', label: '甲', spec: QUERY, views: [] },
    { id: 'd-refs', kind: 'derived', source: 'refs' },
    { id: 't-3', kind: 'local', label: '', spec: QUERY }, // 空名字 ⇒ 丢
    { id: 't-4', kind: 'linked', block: 'q-1' }, // linked 已退场 ⇒ 丢
    { id: 'd-x', kind: 'derived', source: 'nope' }, // 未知来源 ⇒ 丢
  ])
  assert.deepEqual(
    entries.map((e) => e.id),
    ['t-1', 'd-refs'],
    '坏项不连坐：一栏读不出来不该让整个挂载区消失',
  )
})

test('ownerDataOfBlock / withBlockOwnerData：`_defaultShowPaths` 只有 false 落笔，开回默认＝删格', () => {
  // 写：false 进属性袋；别的值（true / undefined）不落
  const off = withBlockOwnerData({ _icon: 'lucide:x' }, { views: [], defaultShowPaths: false })
  assert.equal(off?._defaultShowPaths, false)
  assert.deepEqual(off?._icon, 'lucide:x')
  const cleared = withBlockOwnerData({ _defaultShowPaths: false }, { views: [] })
  assert.equal(cleared?._defaultShowPaths, undefined, '开回默认＝删格，不留恒真值')
  // 读：false 进 data；别的形状读作「没关」
  const block = mk('b', '', { _defaultShowPaths: false })
  assert.equal(ownerDataOfBlock(block).defaultShowPaths, false)
  const weird = mk('b2', '', { _defaultShowPaths: true })
  assert.equal(ownerDataOfBlock(weird).defaultShowPaths, undefined, '恒真 true 读作「没配」')
})

test('applyOwnerPatch：defaultShowPaths false 落笔、null 清掉、缺省不动；与别的格互不抹除', () => {
  const base = { views: [], defaultFilter: QUERY, defaultShowPaths: false as const }
  assert.equal(applyOwnerPatch(base, { defaultShowPaths: null }).defaultShowPaths, undefined, 'null ＝ 清掉')
  assert.equal(applyOwnerPatch(base, {}).defaultShowPaths, false, '缺省不动')
  const patched = applyOwnerPatch(base, { defaultShowPaths: false })
  assert.deepEqual(patched.defaultFilter, QUERY, '写一格不抹别的格')
})

test('ownerDataOfBlock / withBlockOwnerData：`_defaultGroup` 往返；空串/非串读作「没配」', () => {
  const off = withBlockOwnerData({ _icon: 'lucide:x' }, { views: [], defaultGroup: 'hostPage' })
  assert.equal(off?._defaultGroup, 'hostPage')
  const cleared = withBlockOwnerData({ _defaultGroup: 'hostPage' }, { views: [] })
  assert.equal(cleared?._defaultGroup, undefined, '清掉＝删格')
  const block = mk('b', '', { _defaultGroup: 'hostPage' })
  assert.equal(ownerDataOfBlock(block).defaultGroup, 'hostPage')
  const bad = mk('b2', '', { _defaultGroup: 42 })
  assert.equal(ownerDataOfBlock(bad).defaultGroup, undefined, '非串读作「没配」')
  const empty = applyOwnerPatch({ views: [], defaultGroup: 'hostPage' }, { defaultGroup: null })
  assert.equal(empty.defaultGroup, undefined, 'null ＝ 清掉')
})
