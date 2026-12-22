/**
 * 追加行元数据与全量重算的等价性：顶端逐批追加只算新增行，
 * 结果必须与对整份可见行重跑 `rowMetaOf` 逐项相同。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, QUOTE_TYPE, visibleRows, type Block } from '../src/core/index.ts'
import { appendRowMeta, rowMetaOf, sectionTailByRoot, type RowMeta } from '../src/view/editor/row-meta.ts'

const mk = (id: string, children: Block[] = [], props: Block['props'] = {}): Block => {
  const b = mkBlock(id, { props })
  b.id = id
  b.children = children
  return b
}

const quote = (id: string, children: Block[] = []): Block => mk(id, children, { _type: QUOTE_TYPE })

const shape = (meta: RowMeta) => ({
  ancestors: [...meta.ancestors.entries()].sort(([a], [b]) => a.localeCompare(b)),
  quoteTails: [...meta.quoteTails].sort(),
  tailRows: [...meta.tailRows].sort(),
})

test('逐批追加的祖先链/引述组尾/段尾与全量重算等价', () => {
  const batches: Block[][] = [
    [quote('q0', [mk('a'), quote('q0-in', [mk('b')])]), mk('n0', [mk('n0c')])],
    [quote('q1', [mk('c'), mk('d')]), mk('n1')],
    [mk('d2', [quote('q2', [mk('e')])]), mk('n2', [mk('n2c')])],
  ]

  const allRows = batches.flatMap((roots) => visibleRows({ roots }))
  const incremental = rowMetaOf(visibleRows({ roots: batches[0]! }))
  for (let i = 1; i < batches.length; i++) {
    appendRowMeta(incremental, visibleRows({ roots: batches[i]! }))
    const all = visibleRows({ roots: batches.slice(0, i + 1).flat() })
    assert.deepEqual(shape(incremental), shape(rowMetaOf(all)), `第 ${i} 批后应与全量一致`)
  }
  assert.deepEqual(shape(incremental), shape(rowMetaOf(allRows)))
})

test('sectionTailByRoot：每段根对应自己的最后一个可见行', () => {
  const roots = [mk('r1', [mk('a'), mk('b')]), mk('r2'), mk('r3', [mk('c')])]
  const tails = sectionTailByRoot(visibleRows({ roots }))
  assert.deepEqual([...tails.entries()].sort(), [['r1', 'b'], ['r2', 'r2'], ['r3', 'c']])
})

test('追加批以引述/段根开头时，旧组的组尾与旧段段尾不被覆盖', () => {
  const oldRows = visibleRows({ roots: [quote('q', [mk('a')]), mk('p', [mk('t')])] })
  const addedRows = visibleRows({ roots: [quote('q2', [mk('b')]), mk('n')] })
  const meta = rowMetaOf(oldRows)
  appendRowMeta(meta, addedRows)
  assert.deepEqual(
    shape(meta),
    shape(rowMetaOf([...oldRows, ...addedRows])),
  )
  assert.ok(meta.quoteTails.has('a'), '旧引述组尾仍应保留')
  assert.ok(meta.tailRows.has('t'), '旧段尾仍应保留')
  assert.ok(meta.quoteTails.has('b'), '新引述组尾应加入')
  assert.ok(meta.tailRows.has('n'), '新段尾应加入')
})
