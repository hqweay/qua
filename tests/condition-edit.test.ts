import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  boxRoot,
  groupRuleOf,
  moveTreeNode,
  pairTreeNode,
  setGroupRule,
  splitTreeGroup,
  specOfTree,
  tidyTree,
  tagPathRow,
  treeNodeOf,
  treeNodeOfRow,
  treeOfSpec,
  runQuery,
  type QueryNode,
  type TreeDraft,
  type TreeNode,
  type ViewRecord,
} from '../src/core/index.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { TAG_PATHS, type TagPath } from '../src/core/query/tag-paths.ts'
import type { Block } from '../src/core/model/model.ts'
import { shownOptions } from '../src/ui/views/arrange-panel.ts'
import { arrangeText, sortAxisOf } from '../src/ui/views/arrange-model.ts'
import { expandContexts } from '../src/core/views/context-expand.ts'
import { groupedOrder, groupedPlan, outlineGroupsOf, toggleGroups } from '../src/ui/views/outline-groups.ts'
import { contentMatchesIn } from '../src/ui/query/content-hits.ts'

const a: QueryNode = { tag: 'a' }
const b: QueryNode = { tag: 'b' }
const c: QueryNode = { tag: 'c' }
const draftOf = (where: QueryNode): TreeDraft => treeOfSpec({ where })!
const at = (d: TreeDraft, ...path: number[]): TreeNode =>
  path.reduce<TreeNode>((n, i) => (n.kind === 'group' ? n.items[i]! : n), d.root)
const where = (d: TreeDraft): QueryNode => specOfTree(d).where

test('拖到两条之间换位置，拖回原处不算改动', () => {
  const d = draftOf({ all: [a, b, c] })
  assert.equal(moveTreeNode(d, at(d, 2), at(d, 0), 'before'), true)
  assert.deepEqual(where(d), { all: [c, a, b] })
  assert.equal(moveTreeNode(d, at(d, 0), at(d, 1), 'before'), false)
  assert.deepEqual(where(d), { all: [c, a, b] })
})

test('叠到一条上合成「满足一条就行」；再叠一条进同一组，不越套越深', () => {
  const d = draftOf({ all: [a, b, c] })
  assert.equal(moveTreeNode(d, at(d, 2), at(d, 1), 'join'), true)
  assert.deepEqual(where(d), { all: [a, { any: [b, c] }] })
  assert.equal(moveTreeNode(d, at(d, 0), at(d, 1, 0), 'join'), true)
  assert.deepEqual(where(d), { any: [b, a, c] }, '外层只剩这一组，就让它当根')
})

test('从组里拖出来：只剩一条的组自己拆开；挂着「非」的组不拆', () => {
  const d = draftOf({ all: [a, { any: [b, c] }] })
  moveTreeNode(d, at(d, 1, 0), at(d, 0), 'before')
  assert.deepEqual(where(d), { all: [b, a, c] })
  const n = draftOf({ all: [a, { not: { any: [b, c] } }] })
  moveTreeNode(n, at(n, 1, 0), at(n, 0), 'before')
  assert.deepEqual(where(n), { all: [b, a, { not: { any: [c] } }] })
})

test('一组不能拖进自己里面', () => {
  const d = draftOf({ all: [a, { any: [b, c] }] })
  assert.equal(moveTreeNode(d, at(d, 1), at(d, 1, 0), 'after'), false)
  assert.deepEqual(where(d), { all: [a, { any: [b, c] }] })
})

test('收拾结构不改意思：空组摘掉', () => {
  const d = draftOf({ all: [a, b] })
  d.root.items.push({ kind: 'group', mode: 'any', not: false, items: [] })
  tidyTree(d)
  assert.deepEqual(where(d), { all: [a, b] })
})

test('内容行往返不变；空词是没填完，存量的正文条件不被改写', () => {
  for (const node of [{ search: { match: '计划 周会' } }, { search: { match: '计划', exact: true } }, { text: '计划' }, { text: { nonempty: true } }] as QueryNode[]) {
    assert.deepEqual(where(draftOf(node)), node)
  }
  assert.equal(treeNodeOfRow({ kind: 'text', value: ' ', how: 'smart' }), null)
})

const mk = (id: string, tags: string[]): Block => ({ id, content: [], children: [], props: { _tags: tags } }) as unknown as Block
const blocks = [mk('x', ['host', 't1']), mk('y', ['host']), mk('z', []), mk('w', ['t1', 'host'])]
const records = blocks.map((block) => ({ block, path: [], tags: [], values: { _tags: block.props?._tags } })) as unknown as ViewRecord[]
const groups = (last?: string) =>
  outlineGroupsOf({ roots: blocks, contexts: new Map() }, '_tags', {
    records,
    icon: 'i',
    pageLabel: () => '',
    choices: () => [{ id: 'host', label: '项目' }, { id: 't1', label: '会议' }],
    ...(last ? { last } : {}),
  })

test('大纲分组：每条只出现一次，没填的进最后一组，一条都不丢', () => {
  const g = groups()
  assert.deepEqual(g.map((x) => [x.label, x.roots.map((r) => r.id)]), [['项目', ['x', 'y', 'w']], ['未设置', ['z']]])
})

test('标签页里按标签分组：这一页自己的标签排最后，别把所有条目都吃进去', () => {
  assert.deepEqual(groups('host').map((x) => [x.label, x.roots.map((r) => r.id)]), [['会议', ['x', 'w']], ['项目', ['y']], ['未设置', ['z']]])
})

test('折叠的组不装行、组头还在；只有头一组带「全部折叠」', () => {
  const g = groups('host')
  const expand = (base: { roots: Block[]; contexts: Map<string, readonly Block[]> }) =>
    ({ ...base, contextRoots: new Set<string>(), covers: new Map<string, string[]>(), expanded: new Set<string>(), focusId: null })
  const { plan, heads } = groupedPlan(g, new Set([g[0]!.key]), expand)
  assert.deepEqual(plan.roots.map((r) => r.id), ['y', 'z'])
  assert.deepEqual(heads.map((h) => [h.label, h.beforeRootId, h.collapsed === true, h.foldAll]), [['会议', 'y', true, 'fold'], ['项目', 'y', false, undefined], ['未设置', 'z', false, undefined]])
  const all = new Set<string>()
  toggleGroups(all, g.map((x) => x.key), '', true)
  assert.equal(groupedPlan(g, all, expand).heads[0]!.foldAll, 'unfold')
  toggleGroups(all, g.map((x) => x.key), '', true)
  assert.equal(all.size, 0)
})

test('属性再多外面也只有几个；正用着的那个一定看得见', () => {
  const options = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, label: `属性${i}` }))
  const axis = { current: '', none: '不分', options, pick: () => {} }
  assert.deepEqual(shownOptions(axis, 4).map((o) => o.id), ['p0', 'p1', 'p2', 'p3'])
  assert.deepEqual(shownOptions({ ...axis, current: 'p9' }, 4).map((o) => o.id), ['p0', 'p1', 'p2', 'p9'])
})

test('排序：点一下按它排，再点换方向；时间类先看新的', () => {
  let keys: { by: string; dir: 'asc' | 'desc' }[] = []
  const axis = () => sortAxisOf({ keys, fields: [{ id: 'p', label: '优先级' }], write: (n) => (keys = n as typeof keys) })
  axis().pick('created')
  assert.deepEqual(keys, [{ by: 'created', dir: 'desc' }])
  axis().pick('created')
  assert.deepEqual(keys, [{ by: 'created', dir: 'asc' }])
  axis().pick('p')
  assert.deepEqual(keys, [{ by: 'p', dir: 'asc' }])
  assert.equal(arrangeText('_tags', keys, () => '优先级'), '按标签 · 优先级 ↑')
  axis().pick('')
  assert.deepEqual(keys, [])
})

test('高亮只取正着问的词：被排除的不标', () => {
  const m = { match: '计划' }
  assert.deepEqual(contentMatchesIn({ all: [{ search: m }, { not: { search: { match: '周会' } } }] }, null), [m])
})

test('改过之后只剩一条：按单条存，不多包一层', () => {
  const draft = treeOfSpec({ where: { all: [{ tag: 'a' }, { tag: 'b' }] } })!
  draft.root.items.pop()
  tidyTree(draft)
  assert.deepEqual(specOfTree(draft).where, { tag: 'a' })
  draft.root.items.pop()
  tidyTree(draft)
  assert.deepEqual(specOfTree(draft).where, { any: [] }, '删光＝还没有条件，不是「全都要」')
  const not = treeOfSpec({ where: { not: { all: [{ tag: 'a' }, { tag: 'b' }] } } })!
  not.root.items.pop()
  tidyTree(not)
  assert.deepEqual(specOfTree(not).where, { not: { tag: 'a' } }, '整组的「不满足」留着')
})

test('「不是甲」再加一条：是「不是甲，且乙」，不是「不能同时是甲和乙」；删光后「非」不留给下一条', () => {
  const draft = treeOfSpec({ where: { not: { tag: 'a' } } })!
  assert.deepEqual(specOfTree(draft).where, { not: { tag: 'a' } })
  draft.root.items.push({ kind: 'leaf', not: false, row: { kind: 'tag', value: 'b' } })
  assert.deepEqual(specOfTree(draft).where, { all: [{ not: { tag: 'a' } }, { tag: 'b' }] })
  const group = treeOfSpec({ where: { not: { any: [{ tag: 'a' }, { tag: 'b' }] } } })!
  group.root.items = []
  tidyTree(group)
  group.root.items.push({ kind: 'leaf', not: false, row: { kind: 'tag', value: 'c' } })
  assert.deepEqual(specOfTree(group).where, { tag: 'c' })
})

const nest = (id: string, tags: string[], children: Block[] = []): Block =>
  ({ id, content: [], children, props: { _tags: tags } }) as unknown as Block

test('两组的条目有同一个上级：展开后上级只装一次，组头不重复', () => {
  const p1 = nest('p1', ['host'])
  const p2 = nest('p2', ['t1', 't1'])
  const top = nest('P', [], [p1, p2])
  const contexts = new Map<string, readonly Block[]>([['p1', [top]], ['p2', [top]]])
  const recs = [p1, p2].map((block) => ({ block, path: [top], tags: [], values: { _tags: block.props?._tags } })) as unknown as ViewRecord[]
  const g = outlineGroupsOf({ roots: [p1, p2], contexts }, '_tags', {
    records: recs,
    icon: 'i',
    pageLabel: () => '',
    choices: () => [{ id: 'host', label: '项目' }, { id: 't1', label: '会议' }],
  })
  assert.deepEqual(g.map((x) => x.roots.map((r) => r.id)), [['p1'], ['p2']], '同一个标签写了两遍也只算一条')
  const paths: Record<string, Block[]> = { P: [top], p1: [top, p1], p2: [top, p2] }
  const { plan, heads } = groupedPlan(g, new Set(), (b) => expandContexts(b, new Set(['P']), (id) => paths[id] ?? []))
  assert.deepEqual(plan.roots.map((r) => r.id), ['P'])
  assert.deepEqual(heads.map((h) => [h.label, h.beforeRootId]), [['项目', 'P'], ['会议', '']])
})

test('分组后的上下顺序：按屏幕上从上到下，收起来的组不进 Shift 连选', () => {
  const g = groups('host')
  assert.deepEqual(groupedOrder(g, records), ['x', 'w', 'y', 'z'])
  assert.deepEqual(groupedOrder(g, records, new Set([g[1]!.key])), ['x', 'w', 'z'])
})

test('整条是「任意一条」：收成最外层里的一组，再加一条是缩小范围；没改过字节不变', () => {
  const any: QueryNode = { any: [{ tag: 'a' }, { ref: '$self' }] }
  const d = treeOfSpec({ where: any })!
  boxRoot(d)
  assert.deepEqual(specOfTree(d).where, any)
  d.root.items.push({ kind: 'leaf', not: false, row: { kind: 'tag', value: 'b' } })
  assert.deepEqual(specOfTree(d).where, { all: [any, { tag: 'b' }] })
})

const tagPathAtom = (target: string, path: TagPath): QueryNode => ({ related: { to: target, path } })

test('同目标的多个标签路径折成一行，原样往返为 any；单条仍用原 path 形状', () => {
  const paths = ['pageChildren', 'pageDescendants', 'tagBacklinks'] as const satisfies readonly TagPath[]
  const any: QueryNode = { any: paths.map(path => tagPathAtom('anime', path)) }
  const draft = treeOfSpec({ where: any })!
  const row = draft.root.items[0]!
  assert.equal(row.kind, 'leaf')
  if (row.kind !== 'leaf') return
  assert.deepEqual(row.row, { kind: 'ref', target: 'anime', paths })
  assert.deepEqual(specOfTree(draft).where, any)
  assert.deepEqual(tagPathRow('anime', ['pageChildren']), { kind: 'ref', target: 'anime', path: 'pageChildren' })
  assert.deepEqual(tagPathRow('anime', paths), { kind: 'ref', target: 'anime', paths })
  assert.deepEqual(treeNodeOfRow({ kind: 'ref', target: 'anime', paths }), any)
})

test('多选路径行严格限制非空目标、至少一条、不重复且只允许 TagPath', () => {
  assert.equal(tagPathRow('', ['pageChildren']), null)
  assert.equal(tagPathRow('   ', ['pageChildren']), null)
  assert.equal(tagPathRow('anime', []), null)
  assert.equal(tagPathRow('anime', ['pageChildren', 'pageChildren']), null)
  assert.equal(tagPathRow('anime', ['children' as TagPath]), null)
})

test('只有同目标、不同 TagPath 的纯 any 才折叠；其他组形状原样保留', () => {
  const cases: QueryNode[] = [
    { any: [tagPathAtom('anime', 'pageChildren'), tagPathAtom('other', 'pageDescendants')] },
    { any: [tagPathAtom('anime', 'children' as TagPath), tagPathAtom('anime', 'descendants' as TagPath)] },
    { any: [tagPathAtom('anime', 'pageChildren'), { tag: 'watch' }] },
    { any: [tagPathAtom('anime', 'pageChildren'), tagPathAtom('anime', 'pageChildren')] },
    { all: [tagPathAtom('anime', 'pageChildren'), tagPathAtom('anime', 'pageDescendants')] },
  ]
  for (const where of cases) {
    const node = treeNodeOf(where)
    assert.equal(node?.kind, 'group', JSON.stringify(where))
    assert.deepEqual(specOfTree(treeOfSpec({ where })!).where, where)
  }
})

test('十项和全部十七项保持任意组；外层 and 与整组 not / 方向往返', () => {
  const allPaths = Object.keys(TAG_PATHS) as TagPath[]
  assert.equal(allPaths.length, 17)
  for (const paths of [allPaths.slice(0, 10), allPaths]) {
    const any: QueryNode = { any: paths.map(path => tagPathAtom('anime', path)) }
    const folded = tagPathRow('anime', paths)
    assert.ok(folded?.kind === 'ref' && folded.paths?.length === paths.length)
    assert.deepEqual(specOfTree(treeOfSpec({ where: any })!).where, any)

    const combined: QueryNode = { all: [any, { tag: 'watch' }] }
    const combinedDraft = treeOfSpec({ where: combined })!
    assert.equal(combinedDraft.root.mode, 'all')
    assert.equal(combinedDraft.root.items[0]?.kind, 'leaf')
    assert.deepEqual(specOfTree(combinedDraft).where, combined)
    assert.deepEqual(specOfTree(treeOfSpec({ where: { not: any } })!).where, { not: any })
    assert.deepEqual(specOfTree(treeOfSpec({ where: { not: { up: any } } })!).where, { not: { up: any } })
  }
})

test('折叠 any 仍由森林与内存索引求值；外层标签条件取交集且重叠路径只出一条', () => {
  const anime = mkBlock('番剧', { props: { _lists: ['tag'], _aliases: ['番剧'] } })
  const watch = mkBlock('看番记录', { props: { _lists: ['tag'], _aliases: ['看番记录'] } })
  const page = mkBlock('动画页', { props: { _lists: ['page'], _aliases: ['动画页'], _tags: [anime.id] } })
  const watched = mkBlock('看完的一话', { props: { _tags: [watch.id] } })
  const plain = mkBlock('未标记的一话')
  page.children.push(watched, plain)
  const blocks = [anime, watch, page]
  const paths: QueryNode = { any: [tagPathAtom(anime.id, 'pageChildren'), tagPathAtom(anime.id, 'pageDescendants')] }
  const spec = { where: { all: [paths, { tag: watch.id }] } }
  const expected = [watched.id]
  assert.deepEqual(runQuery(spec, { blocks }).map(hit => hit.blockId), expected, '森林全量求值')
  assert.deepEqual(new MemoryKb(new BlockStore(blocks)).query(spec).map(hit => hit.blockId), expected, '内存索引求值')
})

test('空查询的「无命中」不决定续加方式，顶部加条件取交集，行尾「或」才取并集', () => {
  const scope = { related: { to: 'anime', path: 'pageDescendants' } } as const
  const watch = { tag: 'watch' }
  for (const where of [{ any: [] }, { all: [] }]) {
    const draft = treeOfSpec({ where, limit: 20 })!
    boxRoot(draft)
    assert.deepEqual(specOfTree(draft), { where: { any: [] }, limit: 20 })
    const first: TreeNode = { kind: 'leaf', not: false, row: { kind: 'ref', target: 'anime', path: 'pageDescendants' } }
    const next: TreeNode = { kind: 'leaf', not: false, row: { kind: 'tag', value: 'watch' } }
    draft.root.items.push(first)
    assert.deepEqual(specOfTree(draft).where, scope)
    draft.root.items.push(next)
    assert.deepEqual(specOfTree(draft), { where: { all: [scope, watch] }, limit: 20 })
    draft.root.items.pop()
    assert.ok(pairTreeNode(draft, first, next))
    assert.deepEqual(specOfTree(draft).where, { any: [scope, watch] })
  }
})

test('给一条配个伴、改这一组怎么算、再拆开', () => {
  const d = treeOfSpec({ where: { all: [{ tag: 'a' }, { tag: 'b' }] } })!
  const added = { kind: 'leaf' as const, not: false, row: { kind: 'tag' as const, value: 'c' } }
  assert.equal(pairTreeNode(d, d.root.items[1]!, added), true)
  assert.deepEqual(specOfTree(d).where, { all: [{ tag: 'a' }, { any: [{ tag: 'b' }, { tag: 'c' }] }] })
  const group = d.root.items[1]!
  assert.equal(group.kind, 'group')
  if (group.kind !== 'group') return
  setGroupRule(group, 'none')
  assert.equal(groupRuleOf(group), 'none')
  assert.deepEqual(specOfTree(d).where, { all: [{ tag: 'a' }, { not: { any: [{ tag: 'b' }, { tag: 'c' }] } }] })
  assert.equal(splitTreeGroup(d, group), false, '反着问的组拆了意思就变了')
  setGroupRule(group, 'any')
  assert.equal(splitTreeGroup(d, group), true)
  assert.deepEqual(specOfTree(d).where, { all: [{ tag: 'a' }, { tag: 'b' }, { tag: 'c' }] })
})
