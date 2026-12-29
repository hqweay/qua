import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, readViews, sourceOf, type Block } from '../src/core/index.ts'
import type { SqlQuerySpec } from '../src/core/query/sql.ts'
import { readChartConfig } from '../src/core/query/sql-chart.ts'
import type { Tx } from '../src/core/kb/types.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'
import { InsertOps } from '../src/view/editor/insert-ops.ts'

function editorFor(root: Block): { editor: BlockEditor; writes: () => number; undoEntries: () => number } {
  let writeCount = 0
  let undoCount = 0
  const roots = [root]
  const editor = {
    doc: { roots, folded: {} },
    store: { blocks: roots },
    presentation: 'document',
    beginUndoEntry: () => { undoCount++ },
    abortUndoEntry: () => undefined,
    caretBlock: () => root.id,
    rows: () => [{ block: root }],
    structTail: () => undefined,
    write: (fn: (tx: Tx) => boolean) => {
      writeCount++
      const tx = {
        patch: (id: string, update: (block: Block) => void) => {
          assert.equal(id, root.id)
          update(root)
        },
        insert: (block: Block, parentId: string | null, index: number) => {
          assert.equal(parentId, null)
          roots.splice(index, 0, block)
        },
      } as unknown as Tx
      return fn(tx)
    },
  } as unknown as BlockEditor
  return { editor, writes: () => writeCount, undoEntries: () => undoCount }
}

test('SQL 图表初始化同一笔写入并保留已验证的语义配置', () => {
  const root = mkBlock('')
  root.id = 'blank'
  const { editor, writes, undoEntries } = editorFor(root)
  const config = readChartConfig({ kind: 'bar', x: 'day', y: ['count'], horizontal: true })
  assert.equal(config.ok, true)
  if (!config.ok) return

  const spec: SqlQuerySpec = { kind: 'sql', sql: 'select 1 as count' }
  assert.equal(new InsertOps(editor).insertQueryAfter(root.id, { spec, viewKind: 'chart', chart: config.config }), root.id)

  assert.equal(writes(), 1)
  assert.equal(undoEntries(), 1)
  assert.deepEqual(sourceOf(root), { kind: 'sql', spec })
  const views = readViews(root)
  assert.equal(views.length, 1)
  assert.equal(views[0]?.kind, 'chart')
  assert.deepEqual(views[0]?.chart, config.config)
  assert.equal(rootsLength(editor), 2, 'the original blank row is retained as the caret landing row')
})

test('chart config is ignored unless the initialized source is SQL and the view is chart', () => {
  const root = mkBlock('')
  root.id = 'blank'
  const { editor, writes } = editorFor(root)
  const forged = { spec: { where: { any: [] } }, viewKind: 'chart', chart: { kind: 'bar', x: 'day', y: ['count'] } } as const

  new InsertOps(editor).insertQueryAfter(root.id, forged as never)

  assert.equal(writes(), 1)
  assert.equal(sourceOf(root).kind, 'query')
  assert.deepEqual(readViews(root), [])
})

function rootsLength(editor: BlockEditor): number {
  return editor.store.blocks.length
}
