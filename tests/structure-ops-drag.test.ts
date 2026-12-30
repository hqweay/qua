import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyMove, locate, type Block, type Doc } from '../src/core/model/tree.ts'
import { StructOps } from '../src/view/editor/structure-ops.ts'

const block = (id: string, children: Block[] = []): Block => ({ id, content: [], children, created: 1, modified: 10 })

function fixture(doc: Doc) {
  let undoEntries = 0
  let tails = 0
  const ed = {
    doc,
    structuralScope: 'document',
    sel: null,
    store: {
      find: (id: string) => locate(doc, id)?.block,
      parentIdInTree: (id: string) => locate(doc, id)?.parent?.id ?? null,
    },
    beginUndoEntry: () => { undoEntries++ },
    write: (run: (tx: { move: (id: string, parentId: string | null, index: number) => void; patch: (id: string, update: (b: Block) => void) => void }) => void) => run({
      move: (id, parentId, index) => { applyMove(doc, id, { parentId, index }) },
      patch: (id, update) => { const b = locate(doc, id)?.block; if (b) update(b) },
    }),
    requestParagraphParent: () => false,
    structTail: () => { tails++ },
    bsel: { paintBlockSel: () => undefined },
    reprojectSel: () => undefined,
  }
  return { ops: new StructOps(ed as never), counts: () => ({ undoEntries, tails }) }
}

test('same-position single drop is a no-op: no modified timestamp or undo entry', () => {
  const child = block('b')
  const target = block('target')
  const doc: Doc = { roots: [block('page', [block('a'), child, block('c')]), target], folded: { target: true } }
  const { ops, counts } = fixture(doc)
  ops.structuralMove('b', { parentId: 'page', index: 1 })
  assert.equal(child.modified, 10)
  assert.deepEqual(counts(), { undoEntries: 0, tails: 0 })
  assert.deepEqual(doc.roots[0]!.children.map((x) => x.id), ['a', 'b', 'c'])

  ops.structuralMove('b', { parentId: 'target', index: 0 }, { unfoldId: 'target' })
  assert.deepEqual(doc.roots[0]!.children.map((x) => x.id), ['a', 'c'])
  assert.deepEqual(target.children.map((x) => x.id), ['b'])
  assert.equal(doc.folded?.target, undefined)
  assert.ok(child.modified > 10)
  assert.deepEqual(counts(), { undoEntries: 1, tails: 1 })
})

test('same-position multi drop is a no-op while real folded-parent move still lands and unfolds', () => {
  const b = block('b')
  const c = block('c')
  const page = block('page', [block('a'), b, c, block('d')])
  const target = block('target')
  const doc: Doc = { roots: [page, target], folded: { target: true } }
  const { ops, counts } = fixture(doc)
  const same = ops.moveBlocksTo(['b', 'c'], 'a', 'after')
  assert.equal(same, false)
  assert.deepEqual(page.children.map((x) => x.id), ['a', 'b', 'c', 'd'])
  assert.equal(b.modified, 10)
  assert.equal(c.modified, 10)
  assert.deepEqual(counts(), { undoEntries: 0, tails: 0 })

  const moved = ops.moveBlocksTo(['b', 'c'], 'target', 'inside')
  assert.equal(moved, true)
  assert.deepEqual(page.children.map((x) => x.id), ['a', 'd'])
  assert.deepEqual(target.children.map((x) => x.id), ['b', 'c'])
  assert.equal(doc.folded?.target, undefined)
  assert.ok(b.modified >= 10)
  assert.ok(c.modified >= 10)
  assert.deepEqual(counts(), { undoEntries: 1, tails: 1 })

  assert.equal(ops.moveBlocksTo(['c', 'b'], 'target', 'inside'), true)
  assert.deepEqual(target.children.map((x) => x.id), ['c', 'b'], 'reordered run is a real move')
  assert.deepEqual(counts(), { undoEntries: 2, tails: 2 })
})
