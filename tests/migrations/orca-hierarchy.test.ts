import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyNameMerge, planMergeInto } from '../../src/core/identity/merge.ts'
import { mkTagBlock, tagIdsOf } from '../../src/core/identity/tags.ts'
import { MemoryKb } from '../../src/core/kb/memory.ts'
import { extractHierarchy, planOrcaHierarchy } from '../../src/core/migrations/orca-hierarchy.ts'
import { aliasesOf, mkBlock, type Block } from '../../src/core/model/model.ts'
import { BlockStore } from '../../src/core/model/store.ts'
import { appendEdge, buildAdjacency, parentIdsOf } from '../../src/core/relations/hierarchy.ts'

const link = (value: unknown, pos: number | null = null) => ({ name: '_is', value, pos, type: 6 })
const row = (id: number, ...names: string[]) => ({ id, aliases: names.map(name => ({ block: id, name })) })

function apply(blocks: Block[], added: ReturnType<typeof planOrcaHierarchy>['added']) {
  const { byId } = buildAdjacency(blocks)
  for (const { child, parent } of added) appendEdge(byId.get(child)!, byId.get(parent)!)
}

test('Orca 源次别名指向归并后的目标 ID，分类、插件文本和归档尾注不产生上级', () => {
  const sourceRows = [
    { ...row(1), props: [
      { ...link('旧名'), type: 2 }, { name: '_tags', value: '主名' }, { name: 'plugin', value: '{"_is":"其他"}' },
    ] },
    row(2, '主名', '旧名'), row(3, '其他'), { snippets: [], folders: [] },
  ]
  const result = extractHierarchy({ sourceRows: sourceRows.values(), idMap: { 1: 'child', 2: 'merged', 3: 'other' } })
  assert.deepEqual(result.edges, [{ sourceChild: 1, sourceParent: 2, child: 'child', parent: 'merged', position: null }])
  assert.deepEqual(result.stats, { sourceRows: 3, aliases: 3, relations: 1, resolved: 1, unresolved: 0, duplicates: 0 })
})

test('追加保留既有命名父、正文和分类，多父按位置稳定排序，重导不产生写入', () => {
  const [first, a, b, c] = ['已有', '甲', '乙', '丙'].map(mkTagBlock)
  const child = mkBlock('正文', { props: { _tags: [c.id], _belongsTo: [first.id] } })
  const blocks = [first, a, b, c, child]
  const before = structuredClone(blocks)
  const props = [link('丙', 1), link('乙'), link('已有'), link('甲', 0)]
  const source = extractHierarchy({
    sourceRows: [{ ...row(1), props }, row(2, '甲'), row(3, '乙'), row(4, '丙'), row(5, '已有')],
    idMap: new Map([[1, child.id], [2, a.id], [3, b.id], [4, c.id], [5, first.id]]),
  })
  const { added, count } = planOrcaHierarchy(blocks, source)
  assert.deepEqual(blocks, before)
  assert.deepEqual(props.map(p => p.value), ['丙', '乙', '已有', '甲'])
  assert.deepEqual(count, { total: 4, eligible: 3, existing: 1, skipped: 0, unresolved: 0, conflicts: 0, reasons: {} })
  assert.deepEqual(added.map(e => e.write), [b, a, c].map((parent, i) => ({
    table: 'BlockProperty', op: 'upsert', key: { block: child.id, name: '_belongsTo', pos: i + 1 },
    values: { multi: 1, value: JSON.stringify(parent.id) },
  })))
  apply(blocks, added)
  assert.deepEqual(parentIdsOf(child), [first.id, b.id, a.id, c.id])
  assert.deepEqual(tagIdsOf(child), [c.id])
  assert.deepEqual(child.content, before.at(-1)!.content)
  const again = planOrcaHierarchy(blocks, source)
  assert.deepEqual(again.added, [])
  assert.equal(again.count.existing, 4)
  assert.equal(again.count.eligible, 0)
})

test('无精确别名、同名多解、缺 ID 和非字符串值不按去图标、大小写、正文或数字猜测', () => {
  const source = extractHierarchy({
    sourceRows: [
      { ...row(1), props: ['分类', '旧名', '2', 'same', '重名', '缺目标', 2].map(name => link(name)) },
      { ...row(2, '🔹分类', '重名', 'Same'), text: '旧名' },
      row(3, '重名'), row(4, '缺目标'), { ...row(5), props: [link('Same')] },
    ],
    idMap: { 1: 'x', 2: 'y', 3: 'z' },
  })
  assert.deepEqual(source.edges, [])
  const { count, skipped } = planOrcaHierarchy([], source)
  assert.equal(skipped.length, 8)
  assert.equal(count.unresolved, 8)
  assert.deepEqual(count.reasons, {
    'missing-alias': 4, 'ambiguous-alias': 1, 'missing-parent-id': 1, 'invalid-name': 1, 'missing-child-id': 1,
  })
})

test('原图和同批新增的边都参与成环判定，归并后的自环和重复边不占写入计数', () => {
  const [a, b, c, d, e] = ['甲', '乙', '丙', '丁', '戊'].map(mkTagBlock)
  appendEdge(e, d)
  const blocks = [a, b, c, d, e]
  const source = extractHierarchy({
    sourceRows: [
      { ...row(1, '甲'), props: [link('乙'), link('乙旧名'), link('甲副本')] },
      { ...row(2, '乙', '乙旧名'), props: [link('丙')] },
      { ...row(3, '丙'), props: [link('甲')] },
      { ...row(4, '丁'), props: [link('戊')] },
      row(5, '戊'), row(6, '甲副本'),
    ],
    idMap: { 1: a.id, 2: b.id, 3: c.id, 4: d.id, 5: e.id, 6: a.id },
  })
  const { added, count } = planOrcaHierarchy(blocks, source)
  assert.deepEqual(added.map(x => [x.child, x.parent]), [[a.id, b.id], [b.id, c.id]])
  assert.deepEqual(count.reasons, { self: 1, 'duplicate-source': 1, cycle: 2 })
  assert.equal(count.total, 6)
  assert.equal(count.eligible, 2)
  assert.equal(count.skipped, 4)
  assert.deepEqual(blocks.map(parentIdsOf), [[], [], [], [], [d.id]])
})

test('已删除子树与缺失的块分别报告，不能把悬挂关系当作可写端点', () => {
  const child = mkBlock('正常')
  const hidden = mkBlock('隐藏')
  const deleted = mkBlock('回收站', { props: { _deletedAt: 1 } })
  deleted.children = [hidden]
  const source = extractHierarchy({
    sourceRows: [
      { ...row(1, '正常'), props: [link('隐藏'), link('缺失')] },
      { ...row(2, '隐藏'), props: [link('正常')] },
      { ...row(3, '缺失'), props: [link('正常')] },
    ],
    idMap: { 1: child.id, 2: hidden.id, 3: 'missing' },
  })
  const { added, count } = planOrcaHierarchy([child, deleted], source)
  assert.deepEqual(added, [])
  assert.deepEqual(count.reasons, { 'deleted-child': 1, 'deleted-parent': 1, 'missing-child': 1, 'missing-parent': 1 })
})

test('先补迁再原生合并同一子块的两个上级只留一条，按更新后的映射重导不再写入', () => {
  const from = mkTagBlock('甲')
  const into = mkTagBlock('乙')
  const child = mkTagBlock('丙')
  const blocks = [from, into, child]
  const sourceRows = [row(1, '甲'), row(2, '乙'), { ...row(3, '丙'), props: [link('甲'), link('乙')] }]
  const source = (first: Block) => extractHierarchy({ sourceRows, idMap: { 1: first.id, 2: into.id, 3: child.id } })
  apply(blocks, planOrcaHierarchy(blocks, source(from)).added)
  assert.deepEqual(parentIdsOf(child), [from.id, into.id])
  const kb = new MemoryKb(new BlockStore(blocks))
  const merge = planMergeInto(from, into, kb.roots())
  kb.tx(tx => applyNameMerge(merge, tx))
  assert.deepEqual(aliasesOf(into), ['乙', '甲'])
  assert.deepEqual(parentIdsOf(child), [into.id])
  const again = planOrcaHierarchy(kb.roots(), source(into))
  assert.deepEqual(again.added, [])
  assert.equal(again.count.existing, 1)
  assert.equal(again.count.skipped, 1)
  assert.equal(again.count.reasons['duplicate-source'], 1)
})

test('源块重复、属性或别名指错块、位置损坏时停止解析', () => {
  const extract = (sourceRows: unknown[]) => extractHierarchy({ sourceRows, idMap: {} })
  assert.throws(() => extract([row(1), row(1)]), /duplicate Orca block ID/)
  assert.throws(() => extract([{ id: 1, props: [{ ...link('甲'), block: 2 }] }]), /entry owner/)
  assert.throws(() => extract([{ id: 1, aliases: [{ name: '甲', block: 2 }] }]), /entry owner/)
  assert.throws(() => extract([{ id: 1, props: [{ ...link('甲'), pos: 'x' }] }]), /parent position/)
})
