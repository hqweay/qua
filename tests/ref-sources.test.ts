/**
 * **引用数徽标与列表的对账契约**。
 *
 * 钉住四件在界面上容易被「看起来差不多」糊过去的事：
 *   ① 次数 ≠ 来源数：同一来源块引两次，徽标 2、列表 1 行且那行标「2 次」；
 *   ② 只读引用四类关系（inline／property／embed／tagMention），标签归属／备注不进反链；
 *   ③ `Σ rows.count === total` —— 徽标与列表永远能对上账；
 *   ④ 排序稳定、不改动入参（渲染每次现算，纯函数不能偷改索引里的边）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RelationEdge } from '../src/core/index.ts'
import {
  changedRefTargets,
  refSourcesOf,
  refTargetCountsOfCells,
  refTargetsChangedByCapture,
} from '../src/core/views/ref-sources.ts'

const edge = (from: string, kind: RelationEdge['kind'], count?: number): RelationEdge => ({
  from,
  to: 'host',
  kind,
  ...(count === undefined ? {} : { count }),
})

test('空边表：不画徽标，也没有列表行', () => {
  assert.deepEqual(refSourcesOf([]), { total: 0, sources: 0, rows: [] })
})

test('非引用关系不进反链：标签归属与备注都不算', () => {
  const s = refSourcesOf([
    edge('a', 'inline', 2),
    edge('b', 'belongsTo', 5),
    edge('c', 'annotates', 9),
  ])
  assert.equal(s.total, 2)
  assert.equal(s.sources, 1)
  assert.deepEqual(s.rows[0]?.from, 'a')
})

test('同一来源块引多次：徽标是次数，列表仍是一行', () => {
  const s = refSourcesOf([edge('a', 'inline', 3)])
  assert.equal(s.total, 3)
  assert.equal(s.sources, 1)
  assert.equal(s.rows.length, 1)
  assert.equal(s.rows[0]?.count, 3)
})

test('count 缺省按一处算；多来源按次数降序、同次数按 id 稳定排', () => {
  const s = refSourcesOf([
    edge('b', 'property'),
    edge('a', 'embed'),
    edge('c', 'inline', 3),
  ])
  assert.equal(s.total, 5)
  assert.equal(s.sources, 3)
  assert.deepEqual(s.rows.map((r) => [r.from, r.count]), [['c', 3], ['a', 1], ['b', 1]])
  assert.deepEqual(s.rows[0]?.kinds, ['inline'])
})

test('对账：每来源次数加总恒等于徽标数字', () => {
  const edges = [
    edge('a', 'inline', 2),
    edge('a', 'property'),
    edge('b', 'embed'),
    edge('c', 'inline', 7),
  ]
  const s = refSourcesOf(edges)
  assert.equal(s.rows.reduce((n, r) => n + r.count, 0), s.total)
  assert.equal(s.sources, s.rows.length)
  // 纯函数：不改动调用方给的边
  assert.equal(edges[0]?.count, 2)
  assert.equal(edges.length, 4)
})

test('同一来源跨多种关系：合并成一行，种类都留着', () => {
  const s = refSourcesOf([edge('a', 'inline', 2), edge('a', 'embed')])
  assert.equal(s.sources, 1)
  assert.equal(s.total, 3)
  assert.deepEqual([...(s.rows[0]?.kinds ?? [])].sort(), ['embed', 'inline'])
})

test('行内标签（tagMention）计入反链徽标，与正文引用同口径', () => {
  const s = refSourcesOf([edge('a', 'tagMention', 2), edge('b', 'inline')])
  assert.equal(s.total, 3)
  assert.equal(s.sources, 2)
  assert.deepEqual(s.rows.map((r) => [r.from, r.count]), [['a', 2], ['b', 1]])
  assert.deepEqual(s.rows[0]?.kinds, ['tagMention'])
})

test('标签归属与备注仍不进反链', () => {
  const s = refSourcesOf([edge('a', 'tag'), edge('b', 'annotates')])
  assert.equal(s.total, 0)
  assert.equal(s.sources, 0)
})

/* ------------------------------------------------------------ 事务两侧对账 */

const ref = (id: string, to: string, flavor?: '#') => ({ id, t: 'ref' as const, to, ...(flavor ? { flavor } : {}) })
const text = (v: string) => ({ t: 'text' as const, v })

test('出向引用：正文引用与行内标签同口径，anno 落回宿主块', () => {
  const counts = refTargetCountsOfCells(
    { content: [text('前'), ref('r1', 'a'), ref('r2', 'tag', '#'), ref('r3', 'anno-1')], props: undefined },
    new Map(),
    new Map([['anno-1', { hostId: 'host' }]]),
  )
  assert.deepEqual([...counts], [['a', 1], ['tag', 1], ['host', 1]])
})

test('出向引用：ref 属性与 _embed 计入，普通属性不计', () => {
  const propKinds = new Map([
    ['p-ref', 'ref' as const],
    ['p-text', 'text' as const],
  ])
  const counts = refTargetCountsOfCells(
    { content: [], props: { 'p-ref': 'target', 'p-text': 'target', _embed: { block: 'embed-target', view: '' } } },
    propKinds,
  )
  assert.deepEqual([...counts], [['target', 1], ['embed-target', 1]])
})

test('删掉引用：改前目标仍在差异里，徽标才知道要重画哪一行', () => {
  const before = refTargetCountsOfCells({ content: [ref('r1', 'a')], props: undefined }, new Map())
  const after = refTargetCountsOfCells({ content: [text('引用没了')], props: undefined }, new Map())
  assert.deepEqual(changedRefTargets(before, after), ['a'])
})

test('同一目标多引一处：次数变化同样是「目标变了」', () => {
  const before = refTargetCountsOfCells({ content: [ref('r1', 'a'), ref('r2', 'a')], props: undefined }, new Map())
  const after = refTargetCountsOfCells({ content: [ref('r1', 'a')], props: undefined }, new Map())
  assert.deepEqual(changedRefTargets(before, after), ['a'])
})

test('纯文本改动不产生引用目标差异', () => {
  const before = refTargetCountsOfCells({ content: [text('前'), ref('r1', 'a')], props: undefined }, new Map())
  const after = refTargetCountsOfCells({ content: [text('前前后'), ref('r1', 'a')], props: undefined }, new Map())
  assert.deepEqual(changedRefTargets(before, after), [])
})

/* ------------------------------------------------------------ 撤销/事务两侧捕获 */

const state = (id: string, content: ReturnType<typeof ref>[], props?: Record<string, unknown>) => ({
  id,
  present: true,
  cells: { content, created: 0, modified: 0, ...(props ? { props } : {}) },
})

test('撤销条目对账：删掉引用时改前目标仍能报出来', () => {
  assert.deepEqual(
    refTargetsChangedByCapture({ before: [state('s', [ref('r1', 'a')])], after: [state('s', [text('没了')])] }, new Map()),
    ['a'],
  )
})

test('撤销条目对账：新插入的引用也算目标变了', () => {
  assert.deepEqual(
    refTargetsChangedByCapture({ before: [], after: [state('s', [ref('r1', 'a')])] }, new Map()),
    ['a'],
  )
})

test('撤销条目对账：软删整块＝它原来的引用都不在了', () => {
  assert.deepEqual(
    refTargetsChangedByCapture(
      { before: [state('s', [ref('r1', 'a')])], after: [state('s', [ref('r1', 'a')], { _deletedAt: 1 })] },
      new Map(),
    ),
    ['a'],
  )
})

test('撤销条目对账：纯文本改动没有目标差异', () => {
  assert.deepEqual(
    refTargetsChangedByCapture(
      { before: [state('s', [text('前'), ref('r1', 'a')])], after: [state('s', [text('前前'), ref('r1', 'a')])] },
      new Map(),
    ),
    [],
  )
})
