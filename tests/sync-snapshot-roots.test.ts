/**
 * **快照增量的写路径判据**：一批 op 只该脏它所在的顶层 root。
 *
 * 三个尖角都在这里钉住：批内新建子树（父也是新的）、purge（旧 root 只有前态知道）、
 * 块已不在模型（拿不到旧 root ⇒ all，宁可全量重建）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { applyOps } from '../src/core/kb/diff.ts'
import { snapshotRootsOfIds, snapshotRootsOfOps } from '../src/core/sync/snapshot-roots.ts'
import type { Op } from '../src/core/kb/types.ts'

function seed(): BlockStore {
  const page = { ...mkBlock('页', { created: 1, modified: 1 }), id: 'p1' }
  const child = { ...mkBlock('子', { created: 2, modified: 2 }), id: 'c1' }
  const other = { ...mkBlock('另一页', { created: 3, modified: 3 }), id: 'p2' }
  page.children = [child]
  const forest = [page, other]
  normalizeOrds(forest)
  return new BlockStore(forest)
}

test('内容/属性编辑 ⇒ 它所在的顶层 root', () => {
  const s = seed()
  const ops: Op[] = [{ e: 'block', id: 'c1', op: 'upsert', value: { content: [] }, at: 1 }]
  assert.deepEqual(snapshotRootsOfOps(ops, s.undoLookup()), { roots: ['p1'], all: false })
})

test('批内新建子树：父也是新块 ⇒ 顶层 root，不是全量', () => {
  const s = seed()
  const ops: Op[] = [
    { e: 'block', id: 'n1', op: 'upsert', value: { parent: null, prev: null, ord: 'z' }, at: 1 },
    { e: 'block', id: 'n2', op: 'upsert', value: { parent: 'n1', prev: null, ord: 'z' }, at: 1 },
  ]
  assert.deepEqual(snapshotRootsOfOps(ops, s.undoLookup()), { roots: ['n1'], all: false })
})

test('purge：前态拿旧 root；块已不在模型 ⇒ all', () => {
  const s = seed()
  const ops: Op[] = [{ e: 'block', id: 'c1', op: 'exist', state: 'purged', at: 1 }]
  assert.deepEqual(snapshotRootsOfOps(ops, s.undoLookup()), { roots: ['p1'], all: false })
  assert.deepEqual(snapshotRootsOfIds(['c1'], s.undoLookup()), { roots: ['p1'], all: false })

  applyOps(s.blocks, ops, s.undoLookup())
  s.apply(ops)
  assert.deepEqual(snapshotRootsOfOps(ops, s.undoLookup()), { roots: [], all: true }, '拿不到旧 root ⇒ 全量')
})
