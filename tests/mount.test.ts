/**
 * **挂载区**（块底的 tab 条）的模型测试。
 *
 * 这里钉的是五件在界面上看不出对错的事：
 *   ① 内置栏是**派生**的：给宿主打一个标签，「同类」当场出现（不是缓存、不是落盘）；
 *   ② **local tab 不是块**：它只是宿主那组条目里的一条（块宿主写 `_mounts`），
 *      摘掉一栏不会带走任何块；
 *   ③ 形状坏掉时**读路径不抛**（落盘那一侧判 corrupt，读只当没有）；
 *   ④ 日记的用户栏住**设备状态**（`Prefs.journalMounts`），且只渲染在今天；
 *   ⑤ **每个 entry 有稳定 id**：数组位只表示顺序，激活项/展开栈按 id 记。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import {
  canEditMounts,
  cardLayoutOf,
  canonicalMountEntries,
  cloneMountEntries,
  cloneSubtree,
  dayStartMs,
  derivedEntriesOf,
  derivedLensOf,
  derivedPanelView,
  derivedQuerySpecOf,
  derivedRecordsOf,
  derivedRulePatch,
  derivedRuleOf,
  derivedSpecOf,
  derivedTemplateOf,
  resetTabSpec,
  groupChoicesOf,
  fieldTextOf,
  REF_COUNT_COLUMN,
  REL_KINDS_COLUMN,
  VIA_COLUMN,
  MATCHED_COLUMN,
  SHARED_TAGS_COLUMN,
  CREATED_COLUMN,
  PATH_COLUMN,
  derivedTabId,
  isMountsValue,
  mkPropDef,
  mkTagBlock,
  mkTabId,
  MOUNTS_PROP,
  mountEntriesOf,
  moveMountEntry,
  readMounts,
  storedEntriesOf,
  withDerivedLens,
  type MountEntry,
} from '../src/core/index.ts'
import { textRuns } from '../src/core/model/runs.ts'
import type { QueryNode, QuerySpec } from '../src/core/query/query.ts'
import { rowsOfBlock, rowsToWorkspace } from '../src/core/storage/db-rows.ts'

const b = (id: string, text: string, extra: Partial<Block> = {}): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  ...extra,
})

const spec: QuerySpec = { where: { text: '待办' } }
const local = (id: string, label: string, s: QuerySpec = spec): MountEntry => ({
  id,
  kind: 'local',
  label,
  spec: s,
  views: [],
})
/** 内置栏的 `source`（`derived` 栏没有配置，只有它是哪一种） */
const SOURCES = (entries: MountEntry[]): string[] => entries.map((e) => (e.kind === 'derived' ? e.source : e.kind))

/** 一天的日记 ＋ 一个带标签的宿主（宿主不是日记，走「自己那一格」） */
function fixture() {
  const tag = mkTagBlock('项目')
  const journal = b('j-today', '', { props: { _date: '2026-10-26' } })
  const old = b('j-old', '', { props: { _date: '2026-10-25' } })
  const host = b('h', '宿主块', { props: { _tags: [tag.id] } })
  return { tag, journal, old, host, blocks: [journal, old, host, tag] }
}

const NOW = new Date(2026, 9, 26, 9, 0, 0)

test('U7 派生栏按宿主类型常驻：打不打标签，tab 条都不变（数据缺了是空态）', () => {
  const { host, tag } = fixture()
  host.props = { ...(host.props ?? {}), _tags: [] }
  const before = SOURCES(derivedEntriesOf(host))
  assert.deepEqual(before, ['refs', 'notes', 'same', 'mentions'], '没有标签时「同类」也在——空态说明原因')
  host.props = { ...(host.props ?? {}), _tags: [tag.id] }
  assert.deepEqual(SOURCES(derivedEntriesOf(host)), before, '打完标签 tab 条一项都不变')
  // 派生 ⇒ 块上一个字节都没多出来
  assert.equal(Object.keys(host.props ?? {}).includes(MOUNTS_PROP), false)
})

test('U8 复制子树**带着** `_mounts`（它是内容），但 local 栏的 spec 深拷成独立副本', () => {
  const { host } = fixture()
  host.props = { ...(host.props ?? {}), [MOUNTS_PROP]: [local('t-1', '我的')] }
  const { block } = cloneSubtree(host)
  assert.equal(readMounts(block).length, 1, '复制这一块就该带着它配的那几栏')
  assert.equal(readMounts(host).length, 1, '原件不动')
  const copied = readMounts(block)[0] as Extract<MountEntry, { kind: 'local' }>
  const origin = readMounts(host)[0] as Extract<MountEntry, { kind: 'local' }>
  assert.notEqual(copied.spec, origin.spec, '两份各自演化：改副本不该动到原件')
  assert.deepEqual(copied.spec, origin.spec, '内容一样')
})

test('U9 `_mounts` 形状坏 ⇒ 读作「没有」且不抛；判据与落盘校验是同一份', () => {
  const { host } = fixture()
  const cases: unknown[] = [
    'not-an-array',
    [{ id: 't', kind: 'local', label: '', spec }],
    [{ id: 't', kind: 'local', label: '甲' }],
    [{ id: 't', kind: 'local', label: '甲', spec: 'nope' }],
    [{ id: 't', kind: 'linked' }],
    [{ id: 't', kind: 'telepathy' }],
    [null],
    // 旧的 `{label, spec}`（v28 及以前）不再是合法形状
    [{ label: '甲', spec }],
  ]
  for (const raw of cases) {
    host.props = { ...(host.props ?? {}), [MOUNTS_PROP]: raw }
    assert.deepEqual(readMounts(host), [], `坏形状应读作没有：${JSON.stringify(raw)}`)
    assert.equal(isMountsValue(raw), false)
  }
  host.props = { ...(host.props ?? {}), [MOUNTS_PROP]: [local('t-1', '甲')] }
  assert.equal(isMountsValue(host.props[MOUNTS_PROP]), true)
})

test('备注栏的位置标记是合法形状：新增派生来源漏了落盘闭集 ⇒ 整条 `_mounts` 被判没，用户栏跟着静默消失', () => {
  const { host } = fixture()
  host.props = {
    ...(host.props ?? {}),
    [MOUNTS_PROP]: [local('t-1', '我的'), { id: 'notes', kind: 'derived', source: 'notes' }],
  }
  assert.equal(isMountsValue(host.props[MOUNTS_PROP]), true, '备注标记不能让整格被判非法')
  assert.deepEqual(SOURCES(readMounts(host)), ['local', 'notes'], '标记与用户栏都原样读回')
})

test('U9b 顺序＝数组位；每栏的 label/spec 原样读出', () => {
  const { host } = fixture()
  host.props = {
    ...(host.props ?? {}),
    [MOUNTS_PROP]: [local('t-1', '先'), local('t-2', '后', { where: { tag: '项目' } })],
  }
  const entries = storedEntriesOf(host)
  assert.deepEqual(
    entries.map((e) => (e.kind === 'local' ? e.label : e.kind)),
    ['先', '后'],
    '顺序只用数组位（挂载项不是子块，没有「真实子序」可用）',
  )
})

test('U9c 稳定 id：缺 id 的项补一个，重复 id 的项丢掉（否则激活态会落到别一栏）', () => {
  const { host } = fixture()
  host.props = {
    ...(host.props ?? {}),
    [MOUNTS_PROP]: [
      { kind: 'local', label: '没写 id', spec, views: [] },
      local('t-1', '甲'),
      local('t-1', '重复 id 的第二条'),
    ],
  }
  const entries = readMounts(host)
  assert.equal(entries.length, 2, '重复 id 的那条丢掉（两条同 id 的栏会让状态互相覆盖）')
  assert.notEqual(entries[0]!.id, '', '缺 id 的补一个：丢掉会让用户配的那栏整个消失')
  assert.equal(entries[1]!.id, 't-1')
  assert.equal(new Set(entries.map((e) => e.id)).size, entries.length, 'id 两两不同')
})

test('U10 日记的用户栏住**设备状态**、只渲染在今天：过去的天一个都不出现', () => {
  const { journal, old } = fixture()
  const prefs: MountEntry[] = [local('t-1', '我的日报')]
  assert.deepEqual(
    mountEntriesOf(old, { journalMounts: prefs, now: NOW }).filter((e) => e.kind !== 'derived'),
    [],
    '过去的天只有内置项（也不给加号）',
  )
  assert.deepEqual(
    mountEntriesOf(journal, { journalMounts: prefs, now: NOW })
      .filter((e) => e.kind === 'local')
      .map((e) => (e.kind === 'local' ? e.label : '')),
    ['我的日报'],
    '今天读的是设备状态里的那一组',
  )
  assert.equal(canEditMounts(old, NOW), false)
  assert.equal(canEditMounts(journal, NOW), true)
})

test('U10b 日记的栏住在设备状态里 ⇒ **库里一块都不多**（曾经有一个隐藏配置块）', () => {
  const { journal } = fixture()
  const prefs: MountEntry[] = [local('t-1', '我的日报')]
  const entries = mountEntriesOf(journal, { journalMounts: prefs, now: NOW })
  assert.equal(
    entries.filter((e) => e.kind === 'local').length,
    1,
    '栏读到了',
  )
  // 块上没有那一格：日记的配置根本不是内容
  assert.equal(Object.keys(journal.props ?? {}).includes(MOUNTS_PROP), false, '日记块上不该有 `_mounts`')
})

test('U19 过去的日记天没有用户栏，但顺序跟着那条共享 tab 条（只留位置标记）', () => {
  const { old, journal } = fixture()
  const prefs: MountEntry[] = [
    { id: 'mentions', kind: 'derived', source: 'mentions' },
    { id: 'refs', kind: 'derived', source: 'refs' },
  ]
  // 用户栏只钉了两条位置标记；没标记的派生来源（当日新建、备注）按规范序插在标记之后
  assert.deepEqual(SOURCES(mountEntriesOf(old, { journalMounts: prefs, now: NOW })), ['mentions', 'refs', 'created', 'notes'])
  assert.deepEqual(SOURCES(mountEntriesOf(journal, { journalMounts: prefs, now: NOW })), ['mentions', 'refs', 'created', 'notes'])
})

test('U11 日记的栏序列 ＝ 引用 ＋ 当日新建 ＋ 备注 ＋ 提及（它有日期投影、没有标签）', () => {
  const { journal } = fixture()
  assert.deepEqual(SOURCES(mountEntriesOf(journal, { now: NOW })), ['refs', 'created', 'notes', 'mentions'])
})

test('当日新建：条件＝身份（页∨标签）∧ created 落在宿主那一天；非日记宿主没有这一维度', () => {
  const { journal, host, blocks } = fixture()
  const spec = derivedSpecOf(journal, blocks, 'created')
  assert.notEqual(spec, null)
  const where = (spec as { where: { all: unknown[] } }).where
  assert.deepEqual(where.all![0], { any: [{ role: 'page' }, { role: 'tag' }] }, '身份轴：页或标签')
  // 时间轴与条件树「时间行」同一形态：[当天零点, 次日零点) 两条毫秒条件
  assert.deepEqual((where.all![1] as { all: unknown[] }).all, [
    { prop: { id: 'core/created', gte: dayStartMs('2026-10-26') } },
    { prop: { id: 'core/created', lt: dayStartMs('2026-10-27') } },
  ])
  assert.equal(derivedSpecOf(host, blocks, 'created'), null, '非日记宿主没有「那一天」可指')
  // 物化：条件可编辑（条件树认 role 与 stamp 行），表格默认带创建时间列
  const tpl = derivedTemplateOf(journal, blocks, 'created')
  assert.deepEqual(tpl?.spec, { ...spec, sort: [{ by: 'created', dir: 'desc' }] })
  assert.ok(tpl?.views[0]!.displayProps?.includes(CREATED_COLUMN), '当日新建模板带创建时间列')
})

test('日记宿主不挂「当日新建」之外的序列变化：普通块四栏不含它', () => {
  const { host } = fixture()
  assert.equal(SOURCES(derivedEntriesOf(host)).includes('created'), false, '「那一天」只对日记成立')
})

test('普通块：四栏常驻（有标签、有可读文本都不再决定 tab 出不出）', () => {
  const { host } = fixture()
  assert.deepEqual(SOURCES(mountEntriesOf(host, { now: NOW })), ['refs', 'notes', 'same', 'mentions'])
  const bare = b('bare', '   ')
  assert.deepEqual(
    SOURCES(mountEntriesOf(bare, { now: NOW })),
    ['refs', 'notes', 'same', 'mentions'],
    '既没标签也没可读文本 ⇒ 四栏仍在，由空态说原因',
  )
})

test('空态的前置：没有标签／没有可读文本时，那一栏的条件是 `null`（维度不存在）', () => {
  const bare = b('bare', '   ')
  assert.equal(derivedSpecOf(bare, [bare], 'same'), null, '没有 `_tags` ⇒ 同类没有维度')
  assert.equal(derivedSpecOf(bare, [bare], 'mentions'), null, '没有可读文本 ⇒ 提及没有可搜的串')
  const { host, blocks } = fixture()
  assert.notEqual(derivedSpecOf(host, blocks, 'same'), null, '有标签 ⇒ 同类有维度')
  assert.notEqual(derivedSpecOf(host, blocks, 'mentions'), null, '有名字 ⇒ 提及有维度')
})

test('物化模板：条件＝内置 spec，视图带本源默认列；维度不存在 ⇒ null', () => {
  const { host, blocks, tag } = fixture()
  // 引用：条件就是 `{ref:'$self'}`，视图带「次数/类型」列
  const refs = derivedTemplateOf(host, blocks, 'refs')
  assert.deepEqual(refs?.spec, { where: { ref: '$self' }, sort: [{ by: 'created', dir: 'desc' }] })
  assert.equal(refs?.views.length, 1)
  assert.ok(refs?.views[0]!.displayProps?.includes(REF_COUNT_COLUMN), '引用模板带次数列')
  // 提及：物化的是组合条件（文本 ∧ 非引用），带命中列
  const mentions = derivedTemplateOf(host, blocks, 'mentions')
  assert.deepEqual(mentions?.spec, {
    where: { all: [{ text: '$self' }, { not: { ref: '$self' } }] },
    sort: [{ by: 'created', dir: 'desc' }],
  })
  assert.ok(mentions?.views[0]!.displayProps?.includes(MATCHED_COLUMN), '提及模板带命中列')
  // 成员：条件按标签名现算（物化是快照，改名不追——代价在注释里）
  const members = derivedTemplateOf(tag, blocks, 'members')
  assert.notEqual(members, null, '标签块有成员模板')
  // 维度不存在 ⇒ 没有可物化的东西（调用方不给按钮）
  const bare = b('bare', '   ')
  assert.equal(derivedTemplateOf(bare, [bare], 'same'), null)
  assert.equal(derivedTemplateOf(bare, [bare], 'mentions'), null)
})

test('内置栏的 id 是派生的：同一个宿主、同一个来源 ⇒ 同一个 id（刷新不漂）', () => {
  const { host } = fixture()
  const a = derivedEntriesOf(host).map((e) => e.id)
  const b2 = derivedEntriesOf(host).map((e) => e.id)
  assert.deepEqual(a, b2, '内置栏的 id 不能每次现造')
  assert.equal(a[0], derivedTabId('refs'))
  // 用户栏的 id 每次新发（那是「这一条」的身份）
  assert.notEqual(mkTabId(), mkTabId())
})

test('canonicalMountEntries：`local` 的 views 按 **query 源**校验（面板局部没有树）', () => {
  const entries = canonicalMountEntries([
    { id: 't-1', kind: 'local', label: '甲', spec, views: [{ id: 'v1', kind: 'list-table' }] },
  ])
  assert.equal(entries.length, 1)
  const e = entries[0] as Extract<MountEntry, { kind: 'local' }>
  assert.deepEqual(e.views, [], '结构映射表要一棵树，而 local 栏只有命中集合')
})

test('cloneMountEntries：local 深拷、id 保持；linked 栏已退场（不是合法形状）', () => {
  const src = [local('t-1', '甲')]
  const copy = cloneMountEntries(src)
  assert.deepEqual(copy.map((e) => e.id), ['t-1'], 'id 是「这一栏」的身份：复制内容不该换掉它')
  assert.notEqual((copy[0] as Extract<MountEntry, { kind: 'local' }>).spec, spec, 'local 的 spec 深拷')
  assert.equal(
    isMountsValue([{ id: 't-2', kind: 'linked', block: 'q-1', view: '' }]),
    false,
    '面板查询不指向查询块：linked 栏不再是合法形状',
  )
})

/**
 * **标签块的「成员」＝ 它的成员**，与普通块的「同类」是两个问题。
 *
 * 打开一个标签要看的是「这一支下面有哪些块」；它自己不是「和谁同标签」。
 * 标签页因此先落「成员」，不再先落一个通常为空的「引用」。
 */
test('标签块的「成员」用的是它自己的 id：条件＝{tag: 标签块 id}', () => {
  const tag = mkTagBlock('人物')
  const members = derivedSpecOf(tag, [tag], 'members')
  assert.deepEqual(members, { where: { tag: tag.id } }, '只有一个标签时就是它自己那一条')
  assert.deepEqual(SOURCES(derivedEntriesOf(tag)), ['membersRefs', 'members', 'refs', 'notes', 'same', 'mentions'], '打开标签先停在「关联」')
})

test('关联：并集条件、只挂在有成员面的宿主、默认表格列齐全', () => {
  const tag = mkTagBlock('项目')
  const tagged = b('m1', '成员', { props: { _tags: [tag.id] } })
  assert.deepEqual(derivedSpecOf(tag, [tag, tagged], 'membersRefs'), {
    where: { any: [{ tag: tag.id }, { ref: '$self' }] },
  })
  const page = b('p', 'blog', { props: { _aliases: ['blog'], _lists: ['page'] } })
  const post = b('post', '图片', { props: { _belongsTo: [page.id] } })
  assert.deepEqual(derivedSpecOf(page, [page, post], 'membersRefs'), {
    where: { any: [{ prop: { id: '_belongsTo', contains: page.id } }, { ref: '$self' }] },
  })
  assert.deepEqual(derivedSpecOf(page, [page], 'membersRefs'), { where: { ref: '$self' } }, '没有成员半边＝反链')
  const plain = b('plain', '普通块')
  assert.deepEqual(SOURCES(derivedEntriesOf(plain)), ['refs', 'notes', 'same', 'mentions'], '普通块不加并集栏')
  assert.equal(
    SOURCES(derivedEntriesOf(tag)).includes('membersRefs'),
    true,
    '标签块有并集栏',
  )
  const journal = b('j', '', { props: { _date: '2026-10-26' } })
  assert.equal(SOURCES(derivedEntriesOf(journal)).includes('membersRefs'), false, '日记不挂并集栏')
  const tpl = derivedTemplateOf(tag, [tag, tagged], 'membersRefs')
  assert.ok(tpl?.views[0]?.displayProps?.includes(REL_KINDS_COLUMN), '并集模板带引用的类型列')
  assert.ok(tpl?.views[0]?.displayProps?.includes(REF_COUNT_COLUMN), '并集模板带引用的次数列')
  assert.ok(tpl?.views[0]?.displayProps?.includes(VIA_COLUMN), '并集模板带成员的经由列')
})

test('兼位块（既带标签又是标签）：成员与同类各答各的', () => {
  const a = mkTagBlock('甲')
  const both = { ...mkTagBlock('丙'), props: { _aliases: ['丙'], _lists: ['tag'], _tags: [a.id] } }
  assert.deepEqual(derivedSpecOf(both, [a, both], 'members'), { where: { tag: both.id } })
  assert.deepEqual(derivedSpecOf(both, [a, both], 'same'), { where: { tag: '$self' } })
})

test('「成员」沿下级标签展开（算作）：#人物 的成员含只打 #演员 的块', () => {
  const 人物 = mkTagBlock('人物')
  const 演员 = mkTagBlock('演员')
  // 归属边：演员 归在 人物 下（任何块都能配，这条边住在子块上）
  const 演员WithEdge = { ...演员, props: { ...(演员.props ?? {}), _belongsTo: [人物.id] } }
  const members = derivedSpecOf(人物, [人物, 演员WithEdge], 'members')
  // 两支并存：#人物 及下级的成员 ∪ 声明属于人物的块（演员自己也是一行——
  // 它确实归在人物名下，栏面如实显示；层级展开是成员栏的读法，不是要把边藏掉）
  assert.deepEqual(members, {
    where: {
      any: [
        { tag: { id: 人物.id, desc: true } },
        { prop: { id: '_belongsTo', contains: 人物.id } },
      ],
    },
  })
})

/**
 * 「成员」的两个来源在**消费时一元**：不管边住在 `_tags` 还是 `_belongsTo`，
 * 「谁归在我名下」都是同一个问题，栏面不区分——差别留在正向的配置段里。
 */
test('页也挂成员栏：条件＝归属边反查（通用属性槽，不造专用原子）', () => {
  const page = b('p', 'blog', { props: { _aliases: ['blog'], _lists: ['page'] } })
  // 有人声明「属于 blog」：边住在声明者身上，宿主身上一个字节都不用动
  const post = b('post', '图片', { props: { _belongsTo: [page.id] } })
  assert.deepEqual(
    SOURCES(derivedEntriesOf(page)),
    ['membersRefs', 'members', 'refs', 'notes', 'same', 'mentions'],
    '页的 tab 条与标签块同款，关联第一',
  )
  assert.deepEqual(derivedSpecOf(page, [page, post], 'members'), {
    where: { prop: { id: '_belongsTo', contains: page.id } },
  })
  // 没人声明 ⇒ 维度不存在（tab 仍在，body 说原因）
  assert.equal(derivedSpecOf(page, [page], 'members'), null)
})

test('成员的两个来源合并：标签成员 ∪ 归属边反查，一个 any 里各答各的', () => {
  const tag = mkTagBlock('blog')
  const tagged = b('t1', '打了标', { props: { _tags: [tag.id] } })
  const filed = b('f1', '声明属于', { props: { _belongsTo: [tag.id] } })
  assert.deepEqual(derivedSpecOf(tag, [tag, tagged, filed], 'members'), {
    where: {
      any: [
        { tag: tag.id },
        { prop: { id: '_belongsTo', contains: tag.id } },
      ],
    },
  })
  // 打标不落归属（两族边分开写）：只有打标的块不会进归属分支，反之亦然
  assert.deepEqual(derivedSpecOf(tag, [tag, tagged], 'members'), { where: { tag: tag.id } })
})

/* ------------------------------------------------------------ 派生栏的记录 */

const { MemoryKb } = await import('../src/core/kb/memory.ts')
const { BlockStore } = await import('../src/core/model/store.ts')
const { mountCommands } = await import('../src/app/commands/mounts.ts')

test('派生栏记录：引用按**块**计次数（同一块引两处也只一行）；路径是祖先链', async () => {
  const tag = mkTagBlock('项目')
  const host = b('h', '被引用的块', { props: { _tags: [tag.id] } })
  const page = b('page', '页面', { children: [host] })
  const src = b('src', '引用它', { children: [] })
  src.content.push({ id: 'r1', t: 'ref', to: 'h', label: '被引用的块' })
  src.content.push({ id: 'r2', t: 'ref', to: 'h', label: '被引用的块' })
  const store = new BlockStore([page, src, tag] as Block[])
  const kb = new MemoryKb(store)

  const refs = derivedRecordsOf(kb.get('h')!, kb, 'refs')
  assert.equal(refs.length, 1, `一块引用两处也只一行（引用是块粒度）：${JSON.stringify(refs.map((r) => r.block.id))}`)
  assert.equal(refs[0]!.block.id, 'src')
  assert.equal(fieldTextOf(refs[0]!, REF_COUNT_COLUMN), '2', '同一块里的两处算**次数**')
  assert.equal(fieldTextOf(refs[0]!, PATH_COLUMN), '', '顶层块没有可写的祖先路径')
  // 不把宿主自己算进「谁引用了我」
  assert.equal(refs.every((r) => r.block.id !== 'h'), true)

  void derivedSpecOf
})

test('成员栏横式和瀑布流经块行编解码带回面板，不影响反链，关闭不留空镜头', () => {
  const entries: MountEntry[] = [
    { id: 'members', kind: 'derived', source: 'members' },
    { id: 'refs', kind: 'derived', source: 'refs' },
  ]
  const cards = { preset: 'gallery', columns: 3, masonry: true, groupDirection: 'horizontal' } as const
  const next = withDerivedLens(entries, 'members', { cards })
  assert.ok(next)
  const host = b('h', '宿主', { props: { [MOUNTS_PROP]: next } })
  const { block, props, aliases, lists } = rowsOfBlock(host, { parent: null, ord: 'a0' })
  const back = rowsToWorkspace({ blocks: [block], props, aliases, lists, meta: {} })
  const [members, refs] = readMounts(back.blocks[0])
  assert.ok(members?.kind === 'derived')
  const lens = derivedLensOf(members)
  const grouped = derivedPanelView('cards', lens, { dateBy: '_date', groupBy: 'p' })
  assert.deepEqual(grouped.cards, cards)
  assert.equal(cardLayoutOf(grouped), 'rows')
  assert.equal(cardLayoutOf(derivedPanelView('cards', lens, { dateBy: '_date' })), 'grid')
  assert.deepEqual(refs, entries[1])
  assert.deepEqual(withDerivedLens(next, 'members', { cards: {} }), entries)
  for (const masonry of [false, 1, 'true', null]) {
    assert.deepEqual(canonicalMountEntries([{ ...members, cards: { masonry } }]), [entries[0]])
  }
})

test('派生栏镜头：叠加条件只筛不改基条件；排序只改成员顺序', async () => {
  const tagA = mkTagBlock('甲')
  const tagB = mkTagBlock('乙')
  const host = b('h', '被引用', { props: {} })
  const srcA = b('a', 'A 引用', { props: { _tags: [tagA.id] }, modified: 100 })
  const srcB = b('b', 'B 引用', { props: { _tags: [tagB.id] }, modified: 200 })
  for (const src of [srcA, srcB]) {
    src.content.push({ id: `r-${src.id}`, t: 'ref', to: 'h', label: '被引用' })
  }
  const store = new BlockStore([host, srcA, srcB, tagA, tagB] as Block[])
  const kb = new MemoryKb(store)

  assert.deepEqual(
    derivedRecordsOf(kb.get('h')!, kb, 'refs').map((r) => r.block.id),
    ['a', 'b'],
    '没有镜头时是来源的天然顺序',
  )
  assert.deepEqual(
    derivedRecordsOf(kb.get('h')!, kb, 'refs', { filter: { tag: tagA.id } }).map((r) => r.block.id),
    ['a'],
    '叠加条件只筛这一栏',
  )
  assert.deepEqual(
    derivedRecordsOf(kb.get('h')!, kb, 'refs', { sort: [{ by: 'modified', dir: 'desc' }] }).map((r) => r.block.id),
    ['b', 'a'],
    '排序改成员顺序',
  )
  // 基条件没有被镜头改掉：不带镜头再读仍是两条
  assert.equal(derivedRecordsOf(kb.get('h')!, kb, 'refs').length, 2)
})

test('派生栏镜头：条目上的 filter/sort 可往返、可清；坏字段只丢那一格不丢栏', () => {
  const entries: MountEntry[] = [
    { id: 'refs', kind: 'derived', source: 'refs', filter: { tag: 'x' }, sort: [{ by: 'modified', dir: 'desc' }] },
  ]
  const round = canonicalMountEntries(JSON.parse(JSON.stringify(entries)))
  assert.deepEqual(round, entries, '合法镜头往返逐字节一致')

  const cleared = withDerivedLens(entries, 'refs', { filter: null, sort: null })
  assert.deepEqual(cleared, [{ id: 'refs', kind: 'derived', source: 'refs' }], 'null 清掉两格')

  // 路径显隐是镜头一格：关＝字段落 false；开回来＝字段摘掉（缺省就是显示，不存恒真）
  const hidden = withDerivedLens(entries, 'refs', { showPaths: false })
  assert.deepEqual(hidden, [
    { id: 'refs', kind: 'derived', source: 'refs', filter: { tag: 'x' }, sort: [{ by: 'modified', dir: 'desc' }], showPaths: false },
  ], '关路径只落这一格，不动筛选与排序')
  assert.deepEqual(
    canonicalMountEntries(JSON.parse(JSON.stringify(hidden))),
    hidden,
    '显式 false 过规范化仍在（重载不丢）',
  )
  assert.deepEqual(
    withDerivedLens(hidden, 'refs', { showPaths: null }),
    entries,
    '开回来＝摘掉字段，回到缺省显示',
  )
  assert.deepEqual(
    canonicalMountEntries([{ id: 'refs', kind: 'derived', source: 'refs', showPaths: true }]),
    [{ id: 'refs', kind: 'derived', source: 'refs' }],
    '恒真的 true 不落盘：规范化剥回缺省',
  )

  // 日历时间轴也是镜头一格：粒度与起止列都可往返、可清
  const timed = withDerivedLens(entries, 'refs', {
    calendar: { dateBy: '_date', endBy: 'end-prop', mode: 'year' },
  })
  assert.deepEqual(timed, [
    {
      id: 'refs',
      kind: 'derived',
      source: 'refs',
      filter: { tag: 'x' },
      sort: [{ by: 'modified', dir: 'desc' }],
      calendar: { dateBy: '_date', endBy: 'end-prop', mode: 'year' },
    },
  ], '日历时间轴只落这一格，不动筛选与排序')
  assert.deepEqual(
    canonicalMountEntries(JSON.parse(JSON.stringify(timed))),
    timed,
    '日历时间轴过规范化仍在（重载不丢）',
  )
  assert.deepEqual(
    withDerivedLens(timed, 'refs', { calendar: null }),
    entries,
    '日历时间轴可清掉',
  )

  // 显示白名单也是镜头一格：与拥有者视图的 displayProps 同形，可往返、可清
  const displayed = withDerivedLens(entries, 'refs', { displayProps: ['created', 'prop-x'] })
  assert.deepEqual(displayed, [
    {
      id: 'refs',
      kind: 'derived',
      source: 'refs',
      filter: { tag: 'x' },
      sort: [{ by: 'modified', dir: 'desc' }],
      displayProps: ['created', 'prop-x'],
    },
  ], '显示白名单只落这一格')
  assert.deepEqual(
    withDerivedLens(displayed, 'refs', { displayProps: null }),
    entries,
    '显示白名单可清掉',
  )

  // 面板工厂只带镜头显式写过的位；缺省不补默认清单（否则显示轴误判为「自定义」）
  assert.deepEqual(
    derivedPanelView('table', { displayProps: ['created'], sort: [{ by: 'modified', dir: 'desc' }] }, { dateBy: '_date' }),
    {
      id: 'derived:table',
      kind: 'table',
      displayProps: ['created'],
      sort: [{ by: 'modified', dir: 'desc' }],
    },
    '派生面板视图带镜头显示与排序',
  )
  assert.deepEqual(
    derivedPanelView('calendar', {}, { dateBy: '_date' }),
    { id: 'derived:calendar', kind: 'calendar', calendar: { dateBy: '_date' } },
    '派生面板日历缺省只用当前来源的日期列',
  )
  for (const gallery of [{ cover: 'none' as const }, { coverProp: 'photo' }]) {
    const view = derivedPanelView('calendar', { cards: { gallery } }, { dateBy: '_date' })
    assert.deepEqual(view.cards?.gallery, gallery, '日历复用镜头显式选择的封面来源和关闭状态')
  }
  assert.deepEqual(
    derivedPanelView('calendar', { calendar: { dateBy: '_date', pointBy: 'done-at' } }, { dateBy: '_date' }),
    { id: 'derived:calendar', kind: 'calendar', calendar: { dateBy: '_date', pointBy: 'done-at' } },
    '派生面板日历带回时间点兜底列（漏一格＝镜头写了点列却不生效）',
  )

  // 卡片形式（preset／封面）也是镜头一格：与拥有者 `cards` 同形、可往返、可清
  const cardLens = withDerivedLens(entries, 'refs', {
    cards: { preset: 'gallery', columns: 2, gallery: { cover: 'none', coverRatio: '1:1' } },
  })
  assert.deepEqual(cardLens, [
    {
      id: 'refs',
      kind: 'derived',
      source: 'refs',
      filter: { tag: 'x' },
      sort: [{ by: 'modified', dir: 'desc' }],
      cards: { preset: 'gallery', columns: 2, gallery: { cover: 'none', coverRatio: '1:1' } },
    },
  ], '卡片配置只落这一格')
  assert.deepEqual(
    withDerivedLens(cardLens, 'refs', { cards: null }),
    entries,
    '卡片配置可清掉',
  )
  assert.deepEqual(
    derivedPanelView('cards', { cards: { preset: 'gallery', columns: 3 } }, { dateBy: '_date' }),
    { id: 'derived:cards', kind: 'cards', cards: { preset: 'gallery', columns: 3 } },
    '派生面板卡片带镜头 preset 与每行张数',
  )

  // 物化之后读取走「位置标记合并」分支：镜头四格都要从存储条目上叠回来（漏一格＝写了不生效）
  const markerHost = b('m', '宿主', {
    props: {
      _mounts: [{
        id: 'refs',
        kind: 'derived',
        source: 'refs',
        showPaths: false,
        calendar: { dateBy: '_date', mode: 'month' },
      }],
    },
  })
  const refsMerged = mountEntriesOf(markerHost).find((e) => e.source === 'refs')
  assert.equal(refsMerged?.showPaths, false, '合并后的派生条目要带回 showPaths:false')
  assert.deepEqual(refsMerged?.calendar, { dateBy: '_date', mode: 'month' }, '合并后的派生条目要带回日历时间轴')

  const bad = canonicalMountEntries([
    { id: 'refs', kind: 'derived', source: 'refs', filter: { nope: 1 }, sort: [{}], calendar: { dateBy: '' } },
  ])
  assert.deepEqual(bad, [{ id: 'refs', kind: 'derived', source: 'refs' }], '坏镜头不带走整栏')

  const cloned = cloneMountEntries(entries)
  ;(cloned[0] as Extract<MountEntry, { kind: 'derived' }>).filter = { tag: 'y' }
  assert.deepEqual(
    entries[0],
    {
      id: 'refs',
      kind: 'derived',
      source: 'refs',
      filter: { tag: 'x' },
      sort: [{ by: 'modified', dir: 'desc' }],
    },
    '深拷：改副本不串原件',
  )
})

test('派生栏记录：提及填命中词、同类填共同标签；两者都不改块（零落盘）', async () => {
  const tagA = mkTagBlock('项目')
  const tagB = mkTagBlock('人物')
  const host = b('h', '共同词', { props: { _tags: [tagA.id] } })
  const mention = b('m', '这句里提到共同词', { props: { _tags: [tagA.id, tagB.id] } })
  const store = new BlockStore([host, mention, tagA, tagB] as Block[])
  const kb = new MemoryKb(store)

  const mentions = derivedRecordsOf(kb.get('h')!, kb, 'mentions')
  assert.deepEqual(mentions.map((r) => r.block.id), ['m'])
  assert.equal(fieldTextOf(mentions[0]!, MATCHED_COLUMN), '共同词')

  const same = derivedRecordsOf(kb.get('h')!, kb, 'same')
  assert.equal(same.length, 1)
  assert.equal(fieldTextOf(same[0]!, SHARED_TAGS_COLUMN), '项目', '只列交集（人物只有对面有）')

  // 派生值不写回块：同一个 kb 再读，块上没有任何新属性
  assert.deepEqual(Object.keys(kb.get('m')!.props ?? {}), ['_tags'])
})

test('关联记录：成员 ∪ 反链一块一行，两枚徽标各记各的（纯查看，不落盘）', async () => {
  const tag = mkTagBlock('项目')
  const withRef = (id: string, text: string, to: string): Block => {
    const block = b(id, text)
    block.content.push({ id: `${id}-r`, t: 'ref', to, label: '项目' })
    return block
  }
  const member = b('m-1', '打标', { props: { _tags: [tag.id] } })
  const refSrc = withRef('r-1', '引用', tag.id)
  const both = withRef('both', '又打标又引用', tag.id)
  both.props = { ...(both.props ?? {}), _tags: [tag.id] }
  const store = new BlockStore([tag, member, refSrc, both] as Block[])
  const kb = new MemoryKb(store)

  const rows = derivedRecordsOf(kb.get(tag.id)!, kb, 'membersRefs')
  assert.deepEqual(rows.map((r) => r.block.id).sort(), ['both', 'm-1', 'r-1'], '两块来源取并集、一块一行')
  const byId = new Map(rows.map((r) => [r.block.id, r]))
  const memberRow = byId.get('m-1')!
  assert.equal(memberRow.derived?.viaDirect, true, '成员行带直接成员标记')
  assert.equal(memberRow.derived?.refCount, undefined, '成员行不冒引用次数')
  const refRow = byId.get('r-1')!
  assert.equal(refRow.derived?.refCount, 1, '引用行带引用次数')
  assert.deepEqual(refRow.derived?.relKindKeys, ['inline'], '引用行带 kind')
  assert.equal(refRow.derived?.viaDirect, undefined, '引用行不冒成员标记')
  const bothRow = byId.get('both')!
  assert.equal(bothRow.derived?.viaDirect, true, '两边都命中：成员徽标还在')
  assert.equal(bothRow.derived?.refCount, 1, '两边都命中：引用徽标也还在')
  assert.deepEqual(bothRow.derived?.relKindKeys, ['inline'])
  assert.equal(fieldTextOf(bothRow, REL_KINDS_COLUMN), '正文')
  assert.equal(fieldTextOf(memberRow, VIA_COLUMN), '直接')
})

test('内置派生栏默认按创建时间从新到旧（同刻保文档序），镜头排序可覆盖', async () => {
  const tag = mkTagBlock('项目')
  const withRef = (id: string, created: number): Block => {
    const block = b(id, id, { created, modified: created })
    block.content.push({ id: `${id}-r`, t: 'ref', to: tag.id, label: '项目' })
    return block
  }
  const memberA = b('m-a', '成员甲', { props: { _tags: [tag.id] }, created: 20, modified: 20 })
  const memberB = b('m-b', '成员乙', { props: { _tags: [tag.id] }, created: 40, modified: 40 })
  const refA = withRef('r-a', 10)
  const refB = withRef('r-b', 30)
  const store = new BlockStore([tag, memberA, memberB, refA, refB] as Block[])
  const kb = new MemoryKb(store)

  // 文档序是成员在前；并集栏不按来源分组，按创建时间从新到旧交错。
  assert.deepEqual(
    derivedRecordsOf(kb.get(tag.id)!, kb, 'membersRefs').map((r) => r.block.id),
    ['m-b', 'r-b', 'm-a', 'r-a'],
  )
  assert.deepEqual(
    derivedRecordsOf(kb.get(tag.id)!, kb, 'membersRefs', { sort: [{ by: 'created', dir: 'asc' }] }).map((r) => r.block.id),
    ['r-a', 'm-a', 'r-b', 'm-b'],
    '镜头写了 sort 就压过天然顺序',
  )
  assert.deepEqual(
    derivedRecordsOf(kb.get(tag.id)!, kb, 'members').map((r) => r.block.id),
    ['m-b', 'm-a'],
    '成员栏也按创建时间从新到旧',
  )
  assert.deepEqual(
    derivedRecordsOf(kb.get(tag.id)!, kb, 'refs').map((r) => r.block.id),
    ['r-b', 'r-a'],
    '反链栏也按创建时间从新到旧',
  )
  const tpl = derivedTemplateOf(tag, store.blocks, 'membersRefs')
  assert.deepEqual(tpl?.spec.sort, [{ by: 'created', dir: 'desc' }], '物化快照保住默认顺序')
})

test('派生栏记录：当日新建＝那一天创建的页与标签；无身份的子弹与别天的页不进', async () => {
  const day = '2026-10-26'
  const at = dayStartMs(day) + 3_600_000
  const journal = b('j', '', { props: { _date: day }, created: at, modified: at })
  const page = b('p', '新页', { props: { _aliases: ['新页'], _lists: ['page'] }, created: at, modified: at })
  const tag = mkTagBlock('新标签')
  tag.created = at
  tag.modified = at
  const plain = b('plain', '普通子弹', { created: at, modified: at })
  const oldPage = b('op', '旧页', { props: { _aliases: ['旧页'], _lists: ['page'] }, created: 1, modified: 1 })
  const store = new BlockStore([journal, page, tag, plain, oldPage] as Block[])
  const kb = new MemoryKb(store)

  const hits = derivedRecordsOf(kb.get('j')!, kb, 'created').map((r) => r.block.id).sort()
  assert.deepEqual(hits, [page.id, tag.id].sort(), '只收那一天创建的身份块（页∨标签）')
  // 宿主自己（那天物化的天壳）不在列
  assert.equal(hits.includes('j'), false)
})

/* ------------------------------------------------------------ 改名（`core.mount/rename`）*/

/** 只记账的拥有者：条目住在内存里，写入被记下来（模型：块宿主 `_mounts`／日记宿主设备状态） */
function renameFixture(entries: MountEntry[]) {
  let list = [...entries]
  const writes: MountEntry[][] = []
  /**
   * 这一格是**内容**：命令的「整条 tab 条」从块上读（`mountEntriesOf`），
   * 所以夹具必须把 `entries` 同步到块上、每次写入再写回去——只改 `owners` 的那份
   * 会让「跨组换序」读到一条没有用户栏的列表。
   */
  const hostBlock = b('h', '宿主', { props: { [MOUNTS_PROP]: [...entries] } })
  const owners = {
    read: () => ({ views: [] }),
    write: () => {},
    readBinding: () => null,
    setBindingView: () => {},
    entriesOf: () => list,
    writeEntries: (_host: unknown, next: readonly MountEntry[]) => {
      list = [...next]
      writes.push(list)
      hostBlock.props = { ...(hostBlock.props ?? {}), [MOUNTS_PROP]: [...next] }
    },
    entryOf: (_host: unknown, id: string) => list.find((e) => e.id === id),
  }
  const store = new BlockStore([hostBlock])
  const kb = new MemoryKb(store)
  const commands = mountCommands({
    kb,
    owners: owners as never,
    run: (<R,>(fn: (tx: never) => R) => ({ ops: [], result: fn(undefined as never) })) as never,
    activeId: () => 'h',
    toast: () => {},
  })
  return { commands, writes, list: () => list }
}

test('U12 改名：只改 local 栏的 label；一条写入；别的栏原样', () => {
  const entries: MountEntry[] = [local('t1', '新查询'), local('t2', '另一栏'), { id: 'd-refs', kind: 'derived', source: 'refs' }]
  const f = renameFixture(entries)
  assert.equal(f.commands.renameMountTab({ kind: 'block', blockId: 'h' }, 't1', '  只看甲  '), true)
  assert.equal(f.writes.length, 1, '一次动作一笔写入')
  assert.deepEqual(
    f.list().map((e) => (e.kind === 'local' ? e.label : e.id)),
    ['只看甲', '另一栏', 'd-refs'],
    '首尾空格去掉；顺序与别的栏不变',
  )
})

test('U12b 改名拒绝三条：派生栏没有名字可改／空名字／不存在的 id —— 都不写', () => {
  const entries: MountEntry[] = [local('t1', '新查询'), { id: 'd-refs', kind: 'derived', source: 'refs' }]
  const f = renameFixture(entries)
  assert.equal(f.commands.renameMountTab({ kind: 'block', blockId: 'h' }, 'd-refs', '乱改'), false, '派生栏的文案由来源字典给')
  assert.equal(f.commands.renameMountTab({ kind: 'block', blockId: 'h' }, 't1', '   '), false, '空名字')
  assert.equal(f.commands.renameMountTab({ kind: 'block', blockId: 'h' }, 'nope', '有名字'), false, '不存在的 id')
  assert.equal(f.writes.length, 0, '拒绝 = 零写入（不产生可撤销的半截）')
})

test('U12c 派生镜头：写在这一栏条目上；基条件不动；没变化不写', () => {
  const entries: MountEntry[] = [local('t1', '新查询'), { id: 'refs', kind: 'derived', source: 'refs' }]
  const f = renameFixture(entries)
  assert.equal(
    f.commands.setDerivedLens({ kind: 'block', blockId: 'h' }, 'refs', {
      filter: { tag: 't1' },
      sort: [{ by: 'modified', dir: 'desc' }],
    }),
    true,
  )
  assert.equal(f.writes.length, 1, '一次镜头编辑一笔写入')
  const entry = f.list().find((e) => e.kind === 'derived' && e.source === 'refs') as Extract<
    MountEntry,
    { kind: 'derived' }
  >
  assert.deepEqual(entry.filter, { tag: 't1' })
  assert.deepEqual(entry.sort, [{ by: 'modified', dir: 'desc' }])
  assert.equal(
    f.commands.setDerivedLens({ kind: 'block', blockId: 'h' }, 'refs', {
      filter: { tag: 't1' },
      sort: [{ by: 'modified', dir: 'desc' }],
    }),
    false,
    '同一份镜头再写一次＝没变化',
  )
  assert.equal(f.writes.length, 1, '没变化不产生可撤销的空动作')
})

/* ------------------------------------------------------------ 换序（`core.mount/move`）*/

test('U13 换序：前/后都落在正确的那一格（含「往后挪」——目标下标要按摘掉之后的数组算）', () => {
  const list: MountEntry[] = [local('a', 'A'), local('b', 'B'), local('c', 'C'), local('d', 'D')]
  const ids = (x: MountEntry[] | null) => (x ?? []).map((e) => e.id)

  assert.deepEqual(ids(moveMountEntry(list, 'd', 'a', 'before')), ['d', 'a', 'b', 'c'], '拖到最前')
  assert.deepEqual(ids(moveMountEntry(list, 'd', 'a', 'after')), ['a', 'd', 'b', 'c'], '落在前一格之后')
  assert.deepEqual(ids(moveMountEntry(list, 'a', 'c', 'after')), ['b', 'c', 'a', 'd'], '往后挪：落在 C 之后')
  assert.deepEqual(ids(moveMountEntry(list, 'b', 'd', 'before')), ['a', 'c', 'b', 'd'], '往后挪：落在 D 之前')
  assert.deepEqual(ids(list), ['a', 'b', 'c', 'd'], '原数组不被改（纯函数）')
})

test('U13b 换序拒绝：同一个 id／不存在的 id ⇒ null（没变化就不该写）', () => {
  const list: MountEntry[] = [local('a', 'A'), local('b', 'B')]
  assert.equal(moveMountEntry(list, 'a', 'a', 'after'), null)
  assert.equal(moveMountEntry(list, 'a', 'nope', 'after'), null)
  assert.equal(moveMountEntry(list, 'nope', 'a', 'before'), null)
})

test('U13c 命令面：一次换序＝一条写入；没变化＝false 且零写入', () => {
  const entries: MountEntry[] = [local('a', 'A'), local('b', 'B'), local('c', 'C')]
  const f = renameFixture(entries)
  assert.equal(f.commands.moveMountTab({ kind: 'block', blockId: 'h' }, 'c', 'a', 'before'), true)
  assert.equal(f.writes.length, 1, '一次换序一笔写入（一次撤销）')
  assert.deepEqual(f.list().map((e) => e.id), ['c', 'a', 'b'])

  assert.equal(f.commands.moveMountTab({ kind: 'block', blockId: 'h' }, 'a', 'a', 'before'), false)
  assert.equal(f.commands.moveMountTab({ kind: 'block', blockId: 'h' }, 'a', 'nope', 'before'), false)
  assert.equal(f.writes.length, 1, '没变化不产生可撤销的空动作')
})

/* ------------------------------------------------------------ 整条 tab 条的顺序（派生与用户栏可交错）*/

test('U14 合并：没标记＝派生在前；有标记＝数组位就是整条顺序（可交错）', () => {
  const { host } = fixture()
  assert.deepEqual(SOURCES(mountEntriesOf(host, { now: NOW })), ['refs', 'notes', 'same', 'mentions'], '没拖过：内置在前')
  host.props = {
    ...(host.props ?? {}),
    [MOUNTS_PROP]: [
      local('t-1', '我的'),
      { id: 'refs', kind: 'derived', source: 'refs' },
      { id: 'mentions', kind: 'derived', source: 'mentions' },
    ],
  }
  assert.deepEqual(
    SOURCES(mountEntriesOf(host, { now: NOW })),
    ['local', 'refs', 'mentions', 'notes', 'same'],
    '用户栏可以排在内置栏之前；没提到的派生来源按规范序插在最后一个派生标记之后',
  )
})

test('U15 标记指向的来源不存在 ⇒ 跳过但留住；来源回来时回原位', () => {
  const host = b('h2', '块', {
    props: {
      [MOUNTS_PROP]: [
        { id: 'members', kind: 'derived', source: 'members' },
        { id: 'refs', kind: 'derived', source: 'refs' },
      ],
    },
  })
  assert.deepEqual(SOURCES(mountEntriesOf(host, { now: NOW })), ['refs', 'notes', 'same', 'mentions'], '普通块没有成员：跳过')
  host.props = { ...(host.props ?? {}), _lists: ['tag'] }
  assert.deepEqual(
    SOURCES(mountEntriesOf(host, { now: NOW })),
    ['members', 'refs', 'membersRefs', 'notes', 'same', 'mentions'],
    '变成标签块：成员回第一位（标记一个字节没丢）',
  )
})

test('U16 新出现的派生来源插在最后一个派生标记之后，不抢用户栏钉在最前的位置', () => {
  const { host } = fixture()
  host.props = {
    ...(host.props ?? {}),
    _tags: [],
    [MOUNTS_PROP]: [local('t-1', '我的'), { id: 'refs', kind: 'derived', source: 'refs' }],
  }
  assert.deepEqual(
    SOURCES(mountEntriesOf(host, { now: NOW })),
    ['local', 'refs', 'notes', 'same', 'mentions'],
    'same 是新出现的（原先没标签）：落在 refs 之后，用户栏仍在最前',
  )
})

test('U17 命令面：把用户栏拖到派生栏之前 ⇒ 整条列表物化进 `_mounts`（一次写入）', () => {
  const f = renameFixture([local('t1', '我的')])
  assert.equal(f.commands.moveMountTab({ kind: 'block', blockId: 'h' }, 't1', 'refs', 'before'), true)
  assert.equal(f.writes.length, 1, '一次换序一笔写入')
  assert.deepEqual(
    SOURCES(f.list()),
    ['local', 'refs', 'notes', 'same', 'mentions'],
    '用户栏排到引用前面（跨组）；顺序写进内容那一格',
  )
  assert.equal(f.commands.moveMountTab({ kind: 'block', blockId: 'h' }, 'mentions', 'refs', 'before'), true)
  assert.deepEqual(
    SOURCES(f.list()),
    ['local', 'mentions', 'refs', 'notes', 'same'],
    '已物化之后，再挪派生栏仍是整条列表（备注栏没标记，随物化一起进位置标记）',
  )
})

test('U18 摘栏只认 local：派生标记不可摘（不是偷偷实现「隐藏内置栏」）', () => {
  const f = renameFixture([local('t1', '我的'), { id: 'refs', kind: 'derived', source: 'refs' }])
  assert.equal(f.commands.removeMountTab({ kind: 'block', blockId: 'h' }, 'refs'), false)
  assert.equal(f.writes.length, 0, '拒绝 = 零写入')
  assert.equal(f.commands.removeMountTab({ kind: 'block', blockId: 'h' }, 't1'), true)
  assert.deepEqual(f.list().map((e) => e.id), ['refs'], '摘 local 只摘那一条，标记留着')
})

/* ------------------------------------------------------------ 原地物化与分组候选 */

test('原地物化：local 栏占用内置栏稳定 id ⇒ 替换那一栏，不是一栏变两栏', () => {
  const { host } = fixture()
  // 物化「引用」：id 用内置栏的稳定 id
  const localRefs = local(derivedTabId('refs'), '反链')
  host.props = { ...(host.props ?? {}), _mounts: [localRefs] }
  const entries = mountEntriesOf(host, { now: NOW })
  const ids = entries.map((e) => e.id)
  assert.deepEqual(
    ids.filter((x) => x === 'refs'),
    ['refs'],
    '同一 id 只出现一次：内置栏被替换',
  )
  // 顺序：物化的 local 站在它顶替那一栏的原位，不是跳到条末
  assert.deepEqual(ids, ['refs', 'notes', 'same', 'mentions'])
  assert.deepEqual(SOURCES(entries), ['local', 'notes', 'same', 'mentions'])
})

test('原地物化＋已拖过：物化的 local 顶在标记的原位', () => {
  const { host } = fixture()
  // 拖过 ⇒ 每个派生来源都有一条位置标记；物化「引用」时 local 顶进它那条标记的存储位
  host.props = {
    ...(host.props ?? {}),
    _mounts: [
      { id: 'same', kind: 'derived', source: 'same' },
      local(derivedTabId('refs'), '反链'),
      { id: 'mentions', kind: 'derived', source: 'mentions' },
    ],
  }
  const ids = mountEntriesOf(host, { now: NOW }).map((e) => e.id)
  assert.deepEqual(ids, ['same', 'refs', 'mentions', 'notes'], '「引用」顶在标记的位置；没标记的备注在标记段之后')
})

test('原地物化＋部分标记：没标记带位的物化栏与缺失来源一起按规范序插在标记段之后', () => {
  const { host } = fixture()
  host.props = {
    ...(host.props ?? {}),
    _mounts: [{ id: 'same', kind: 'derived', source: 'same' }, local(derivedTabId('mentions'), '提及')],
  }
  const ids = mountEntriesOf(host, { now: NOW }).map((e) => e.id)
  assert.deepEqual(ids, ['same', 'refs', 'notes', 'mentions'], '没有标记的物化栏与「重排后才出现的来源」同一落点')
})

test('addLocalTab：拒绝不可落盘的条件和 SQL，已有栏不被替换', () => {
  const f = renameFixture([local('t1', '已有栏')])
  const host = { kind: 'block', blockId: 'h' } as const
  const invalid = [
    { ...spec, limit: Infinity },
    { ...spec, sort: [{ by: 'random', dir: 'asc', seed: NaN }] },
    { where: { prop: { id: 'p', eq: -Infinity } } },
    { where: { text: '' } },
    { kind: 'sql', sql: 'SELECT 1' },
    { ...spec, kind: 'sql', sql: 'SELECT 1' },
  ]
  for (const raw of invalid) {
    assert.equal(f.commands.addLocalTab(host, '新栏', raw as QuerySpec), '')
  }
  assert.equal(f.writes.length, 0)
  assert.deepEqual(f.list().map((e) => e.id), ['t1'])
})

test('addLocalTab：合法的零值、随机种子和属性条件经块行编解码原样读回', () => {
  const f = renameFixture([])
  const source: QuerySpec = {
    where: { all: [{ prop: { id: 'p', eq: 0 } }, { prop: { id: '_date', gte: { rel: { days: -1 } } } }] },
    sort: [{ by: 'random', dir: 'asc', seed: 0 }],
    limit: 0,
  }
  assert.ok(f.commands.addLocalTab({ kind: 'block', blockId: 'h' }, '新栏', source))
  assert.equal(f.writes.length, 1)
  const host = b('h', '宿主', { props: { [MOUNTS_PROP]: f.list() } })
  const { block, props, aliases, lists } = rowsOfBlock(host, { parent: null, ord: 'a0' })
  const back = rowsToWorkspace({ blocks: [block], props, aliases, lists, meta: {} })
  const [tab] = readMounts(back.blocks[0])
  assert.ok(tab?.kind === 'local')
  assert.deepEqual(tab.spec, source)
})

test('U17.5 命令面：物化撞位置标记 ⇒ 顶进原位（一次写入，不与标记同 id 共存）', () => {
  // 先把「同类」拖到最前：整条列表已物化成标记（U17 的写法）
  const f = renameFixture([
    { id: 'same', kind: 'derived', source: 'same' },
    { id: 'refs', kind: 'derived', source: 'refs' },
    { id: 'mentions', kind: 'derived', source: 'mentions' },
  ])
  const tabId = f.commands.addLocalTab(
    { kind: 'block', blockId: 'h' },
    '反链',
    { where: { ref: '$self' } } as QuerySpec,
    [],
    '',
    derivedTabId('refs'),
  )
  assert.equal(tabId, 'refs', 'id 不被标记挤成随机 id')
  assert.equal(f.writes.length, 1, '一次物化一笔写入')
  // 标记被 local 顶替，存储位不变
  assert.deepEqual(f.list().map((e) => e.id), ['same', 'refs', 'mentions'])
  const hostBlock = b('h', '宿主', { props: { [MOUNTS_PROP]: [...f.list()] } })
  assert.deepEqual(mountEntriesOf(hostBlock, { now: NOW }).map((e) => e.id), ['same', 'refs', 'mentions', 'notes'])
})

test('U17.6 命令面：物化撞另一条 local ⇒ 回退随机 id（不产生同 id 栏）', () => {
  const f = renameFixture([local('t1', '我的')])
  const tabId = f.commands.addLocalTab(
    { kind: 'block', blockId: 'h' },
    '反链',
    { where: { ref: '$self' } } as QuerySpec,
    [],
    '',
    't1',
  )
  assert.notEqual(tabId, 't1')
  assert.equal(f.list().filter((e) => e.id === 't1').length, 1, '旧栏原样')
})

test('分组候选：只认这批结果里出现过的栏，按覆盖率排序，多值带标记', () => {
  const mkRecord = (values: Record<string, unknown>) =>
    ({ block: b('r', 'x'), path: [], values }) as never
  const records = [mkRecord({ p1: 1, _tags: ['t'] }), mkRecord({ p1: 2 }), mkRecord({})]
  const choices = groupChoicesOf(records, {
    fields: [{ id: 'p1', label: '优先级' }],
    cardinalityOf: () => 'one',
  })
  assert.deepEqual(
    choices.map((c) => [c.key, c.count, c.multi]),
    [
      ['hostPage', 3, false],
      ['p1', 2, false],
      ['_tags', 1, true],
    ],
    '按覆盖率排序；所在页是结构常量恒满覆盖；不在 fields 里的属性键不进候选',
  )
})

/** 属性定义页的主视图：谁在用这条声明（全 kind 通用，按 `{prop:{id,exists}}` 问） */
test('属性定义块的「用到它的块」：条件问「有没有这一栏」，定义块自己不出现', () => {
  const def = mkPropDef('上映年份', 'number')
  const declaredByTag = mkTagBlock('电影')
  declaredByTag.props = { ...declaredByTag.props, _fieldDefs: [def.id] }
  const emptyRow = b('x', '声明了没填', { props: { _ownProps: [def.id] } })
  const withValue = b('y', '填了值', { props: { [def.id]: 1999 } })
  const blocks = [def, declaredByTag, emptyRow, withValue]

  assert.deepEqual(
    derivedEntriesOf(def).map((e) => e.source),
    ['usedBy', 'refs', 'notes', 'same', 'mentions'],
    '定义页第一栏是「用到它的块」',
  )
  assert.deepEqual(derivedSpecOf(def, blocks, 'usedBy'), {
    where: { prop: { id: def.id, exists: true } },
  })
  const kb = new MemoryKb(new BlockStore(blocks as Block[]))
  const hits = derivedRecordsOf(def, kb, 'usedBy').map((r) => r.block.id)
  assert.ok(hits.includes('x'), '声明了没填的块也是使用者（面板上它就是「待填」那一行）')
  assert.ok(hits.includes('y'), '有值的块在用')
  assert.equal(hits.includes(def.id), false, '定义块自己不算使用者')
})

test('改默认规则：只加条件就仍跟着默认走，动了默认那几条才存成自己的整条规则', () => {
  const tag = mkTagBlock('项目')
  const forest = [tag]
  const base = derivedRuleOf(tag, forest, 'membersRefs')
  assert.deepEqual(base, { any: [{ tag: tag.id }, { ref: '$self' }] }, '没改过：看到的就是默认规则')
  const word: QueryNode = { search: { match: '计划' } }
  assert.deepEqual(derivedRulePatch(tag, forest, 'membersRefs', { all: [base, word] }), { where: null, filter: word })
  assert.deepEqual(derivedRulePatch(tag, forest, 'membersRefs', base), { where: null, filter: null }, '改回原样＝什么都不存')
  // 默认规则删掉、只剩一个词：搜的是整个库
  assert.deepEqual(derivedRulePatch(tag, forest, 'membersRefs', word), { where: word, filter: null })
  assert.deepEqual(derivedQuerySpecOf(tag, forest, 'membersRefs', { where: word }), { where: word })
  assert.deepEqual(derivedRulePatch(tag, forest, 'membersRefs', { any: [] }), { where: { any: [] }, filter: null })
  assert.deepEqual(derivedRulePatch(tag, forest, 'refs', { any: [{ ref: { to: '$self' } }] }), { where: null, filter: null })
  const narrowed = { ref: { to: '$self', kind: 'inline' as const } }
  assert.deepEqual(derivedRulePatch(tag, forest, 'refs', narrowed), { where: narrowed, filter: null })
})

test('物化关联按内置 id 重置当前宿主的范围，保留排序、限制和日期基准，原样时不产生新写入', () => {
  const tag = mkTagBlock('项目')
  const changed: QuerySpec = { where: { tag: 'task' }, sort: [{ by: 'created', dir: 'asc' }], limit: 9, todayFrom: 'host' }
  const id = derivedTabId('membersRefs')
  const restored = resetTabSpec(tag, [tag], id, changed)
  assert.deepEqual(restored, { ...changed, where: { any: [{ tag: tag.id }, { ref: '$self' }] } })
  assert.deepEqual(changed.where, { tag: 'task' }, '原规则仍可撤销回来')
  assert.equal(resetTabSpec(tag, [tag], id, restored!), restored)
  const page = b('page', '', { props: { _lists: ['page'] } })
  assert.deepEqual(resetTabSpec(page, [page], id, changed), { ...changed, where: { ref: '$self' } })
  assert.equal(resetTabSpec(tag, [tag], mkTabId(), changed), null, '同名的自建栏没有内置范围')
  assert.equal(resetTabSpec(page, [page], 'members', changed), null, '当前宿主没有默认范围时不能把查询清空')
})

test('默认规则与加的条件拼成一条再拆回来，每一栏都不走样', () => {
  const tag = { ...mkTagBlock('项目'), props: { _aliases: ['项目'], _lists: ['tag'], _tags: ['x'] } }
  const day = b('j', '', { props: { _date: '2026-10-26' } })
  const filter: QueryNode = { all: [{ search: { match: '计划' } }, { not: { tag: 'y' } }] }
  for (const host of [tag, day]) {
    for (const { source } of derivedEntriesOf(host)) {
      const rule = derivedRuleOf(host, [host], source, { filter })
      assert.deepEqual(derivedRulePatch(host, [host], source, rule), { where: null, filter }, source)
    }
  }
})

test('自己的规则跟着这一栏存取：写、读、复制都在，删光规则也记得住', () => {
  const tag = mkTagBlock('项目')
  const empty: QueryNode = { any: [] }
  const next = withDerivedLens(derivedEntriesOf(tag), 'refs', { where: empty })!
  const stored = { ...tag, props: { ...tag.props, _mounts: JSON.parse(JSON.stringify(cloneMountEntries(next))) } }
  const entry = mountEntriesOf(stored).find((e) => e.id === 'refs')
  assert.deepEqual(entry?.kind === 'derived' ? derivedLensOf(entry).where : null, empty)
  const back = withDerivedLens(mountEntriesOf(stored), 'refs', { where: null })!
  assert.equal('where' in back.find((e) => e.id === 'refs')!, false)
})
