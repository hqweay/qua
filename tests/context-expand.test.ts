/**
 * **上下文展开**的纯逻辑断言（反链／查询两个面板共用）。
 *
 * 这里钉的是「点一级发生了什么」：根换成了谁、哪些命中被去重、
 * 嵌套展开只渲染最外层、逐层收起时内层还在、折叠的路径被打开。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expandContexts, unfoldForContext, type ContextBase } from '../src/core/views/context-expand.ts'
import { findPath } from '../src/core/model/tree.ts'
import type { Block } from '../src/core/model/model.ts'

const mk = (id: string, children: Block[] = []): Block => ({ id, content: [], children, created: 0, modified: 0 })

const a1 = mk('a1')
const a = mk('a', [a1])
const b1 = mk('b1')
const b = mk('b', [b1])
const p = mk('p', [a, b])
const forest = [p]
const pathOf = (id: string): readonly Block[] => findPath(forest, id) ?? []

/** 两条最外层命中：p/a/a1 与 p/b/b1 */
const base: ContextBase = {
  roots: [a1, b1],
  contexts: new Map([
    ['a1', [p, a]],
    ['b1', [p, b]],
  ]),
}

const ids = (bs: readonly Block[]): string[] => bs.map((x) => x.id)

test('展开一级：根从命中行换成它的父；命中的兄弟不会混进来', () => {
  const plan = expandContexts(base, new Set(['a']), pathOf)
  assert.deepEqual(ids(plan.roots), ['a', 'b1'], 'a 覆盖 a1；b1 仍是自己的根')
  assert.deepEqual(ids(plan.contexts.get('a') ?? []), ['p'], '上下文根的祖先链只剩 p')
  assert.deepEqual([...plan.contextRoots], ['a'])
  assert.deepEqual(plan.covers.get('a'), ['a1'])
  assert.equal(plan.focusId, null, '没有 focusHint 就不滚')
})

test('滚动落点：点原始命中 → 它自己；点上下文根 → 它覆盖的第一条命中', () => {
  assert.equal(expandContexts(base, new Set(['a']), pathOf, 'a1').focusId, 'a1')
  assert.equal(expandContexts(base, new Set(['a']), pathOf, 'a').focusId, 'a1')
})

test('展开到页根：两个命中都收进同一棵子树，根只出现一次', () => {
  const plan = expandContexts(base, new Set(['p']), pathOf)
  assert.deepEqual(ids(plan.roots), ['p'])
  assert.deepEqual(plan.covers.get('p'), ['a1', 'b1'])
  assert.deepEqual(ids(plan.contexts.get('p') ?? []), [], '页根没有更上层的面包屑')
  assert.equal(expandContexts(base, new Set(['p']), pathOf, 'p').focusId, 'a1', '点根时滚到第一条被覆盖的命中')
})

test('嵌套展开只渲染最外层；内层留在栈里（收起外层时再浮出来）', () => {
  const plan = expandContexts(base, new Set(['a', 'p']), pathOf)
  assert.deepEqual(ids(plan.roots), ['p'])
  assert.deepEqual([...plan.expanded].sort(), ['a', 'p'], '内层必须还在，供逐层退回')

  const afterCollapse = expandContexts(base, new Set([...plan.expanded].filter((x) => x !== 'p')), pathOf)
  assert.deepEqual(ids(afterCollapse.roots), ['a', 'b1'], '收掉 p 之后回到 a 那一层')
})

test('两个分支各自展开：互不影响，各留一个上下文根', () => {
  const plan = expandContexts(base, new Set(['a', 'b']), pathOf)
  assert.deepEqual(ids(plan.roots), ['a', 'b'])
  assert.deepEqual(plan.covers.get('a'), ['a1'])
  assert.deepEqual(plan.covers.get('b'), ['b1'])
})

test('过期的展开 id 被剪掉：不再出现在任何命中的祖先链里 ⇒ 当作没展开', () => {
  const onlyA: ContextBase = { roots: [a1], contexts: new Map([['a1', [p, a]]]) }
  const plan = expandContexts(onlyA, new Set(['b']), pathOf)
  assert.deepEqual(ids(plan.roots), ['a1'])
  assert.equal(plan.expanded.size, 0)
})

test('展开出来的路径要真的打开：折叠的上下文根与中间祖先被清掉，命中行自己的折叠保留', () => {
  const next = unfoldForContext({ p: true, a: true, a1: true }, new Map([['p', ['a1']]]), pathOf)
  assert.deepEqual(next, { a1: true })
  assert.equal(unfoldForContext(undefined, new Map(), pathOf), undefined, '没有展开就不动折叠表')
})

test('面包屑逐级切根：新增范围沿用来源快照折叠，必经路径打开，已浏览子树的改动来回不丢', () => {
  const leaf = mk('leaf')
  const deep = mk('deep', [leaf])
  const mid = mk('mid', [deep])
  const sibling = mk('sibling')
  const side = mk('side', [sibling])
  const top = mk('top', [mid, side])
  const localForest = [top]
  const localPath = (id: string): readonly Block[] => findPath(localForest, id) ?? []
  const baseOne: ContextBase = { roots: [leaf], contexts: new Map([['leaf', [top, mid, deep]]]) }
  // 来源快照：包含隐藏后代和身体表（根/子孙一起复制）
  let canonical = {
    folded: { top: true, mid: true, deep: true, leaf: true, side: true, sibling: true },
    bodyFolded: { deep: true },
  }
  // 用户在原始根 leaf 上显式展开它（只把 leaf 从快照删掉，其他位保留）
  canonical = { ...canonical, folded: { ...canonical.folded } }
  delete canonical.folded.leaf

  // 上一级到 deep：必经路径打开 deep，但 sibling/side 等新增范围按来源快照（不变成全展开）
  const planDeep = expandContexts(baseOne, new Set(['deep']), localPath)
  assert.deepEqual(unfoldForContext(canonical.folded, planDeep.covers, localPath), {
    top: true,
    mid: true,
    side: true,
    sibling: true,
  })
  assert.deepEqual(canonical.bodyFolded, { deep: true }, '只清必经的整片折叠，身体折叠不动')

  // 再上一级到 mid：只打开 mid/deep 路径；side/sibling 的折叠保持来源状态
  const planMid = expandContexts(baseOne, new Set(['deep', 'mid']), localPath)
  assert.deepEqual(unfoldForContext(canonical.folded, planMid.covers, localPath), {
    top: true,
    side: true,
    sibling: true,
  })
  // 在 mid 这层把 side 显式展开（写回 canonical）后收一级，改动仍在，不丢
  delete canonical.folded.side
  const backToDeep = expandContexts(baseOne, new Set([...planMid.expanded].filter((x) => x !== 'mid')), localPath)
  assert.deepEqual(unfoldForContext(canonical.folded, backToDeep.covers, localPath), {
    top: true,
    mid: true,
    sibling: true,
  })
  // 回到原始根 leaf：没有 covers，用户显式展开的 leaf/side 都不在表里，sibling 仍按来源折叠
  const planBack = expandContexts(baseOne, new Set(), localPath)
  assert.deepEqual(unfoldForContext(canonical.folded, planBack.covers, localPath), canonical.folded)
  assert.equal(canonical.folded.sibling, true)
  assert.equal(canonical.folded.leaf, undefined)
  assert.equal(canonical.folded.side, undefined)
})

/* ------------------------------------------------------------ 分段大纲 */

import { mergeContextPlans, pageGroupsOf } from '../src/core/views/context-expand.ts'
import { mkPageBlock } from '../src/core/index.ts'

/** 页甲包着 a；b 在无页容器 top 下 */
const pageA = { ...mkPageBlock('甲'), id: 'pA', children: [] }
const top = mk('top', [b1])
const base2: ContextBase = {
  roots: [a1, b1],
  contexts: new Map([
    ['a1', [pageA]],
    ['b1', [top]],
  ]),
}

test('pageGroupsOf：按最近的页分段；组序＝第一次出现；面包屑截掉页前缀', () => {
  const groups = pageGroupsOf(base2)
  assert.deepEqual(
    groups.map((g) => [g.page?.id ?? '', g.roots.map((r) => r.id)]),
    [
      ['pA', ['a1']],
      ['top', ['b1']],
    ],
  )
  assert.equal(groups[0]!.contexts.get('a1'), undefined, '页自己就是组头：行首不再重复整条链')
})

test('pageGroupsOf：嵌套页取最近的一页，页前缀整段截掉；命中自己是页 ⇒ 自己成组', () => {
  const pageB = { ...mkPageBlock('乙'), id: 'pB', children: [] }
  const g = pageGroupsOf({
    roots: [a1],
    contexts: new Map([['a1', [pageA, pageB]]]),
  })
  assert.equal(g.length, 1)
  assert.equal(g[0]!.page?.id, 'pB', '嵌套时贴着自己的页赢（与 nearestPageInChain 同一口径）')
  assert.equal(g[0]!.contexts.get('a1'), undefined, '链上只剩页段 ⇒ 行首没有面包屑')
  // 命中块自己是页：组＝自己，面包屑照旧（path 里没有自己）
  const selfPage = { ...mkPageBlock('丙'), id: 'pC', children: [] }
  const g2 = pageGroupsOf({ roots: [selfPage], contexts: new Map([['pC', [pageA]]]) })
  assert.equal(g2[0]!.page?.id, 'pC')
  assert.deepEqual(g2[0]!.contexts.get('pC')?.map((b) => b.id), ['pA'])
})

test('mergeContextPlans：根按组序拼接、展开表并集、焦点取第一个非空', () => {
  const planA: ReturnType<typeof expandContexts> = {
    roots: [pageA, a1],
    contexts: new Map([['pageA', []]]),
    contextRoots: new Set(['pageA']),
    covers: new Map([['pageA', ['a1']]]),
    expanded: new Set(['pageA']),
    focusId: null,
  }
  const planB: ReturnType<typeof expandContexts> = {
    roots: [b1],
    contexts: new Map([['b1', [top]]]),
    contextRoots: new Set(),
    covers: new Map(),
    expanded: new Set(),
    focusId: 'b1',
  }
  const merged = mergeContextPlans([planA, planB])
  assert.deepEqual(merged.roots.map((r) => r.id), ['pA', 'a1', 'b1'], '组序即根序')
  assert.deepEqual([...merged.contextRoots], ['pageA'])
  assert.deepEqual(merged.covers.get('pageA'), ['a1'])
  assert.equal(merged.focusId, 'b1')
})
