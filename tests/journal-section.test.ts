/**
 * 日记段间留白的段根判据：第一段没有，后续每个日记段根带 35px；
 * 追加只扫新增行，与对整份可见行重算等价。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, visibleRows, type Block } from '../src/core/index.ts'
import {
  JOURNAL_SECTION_GAP_H,
  appendJournalSectionGaps,
  journalSectionGaps,
} from '../src/view/editor/journal-section.ts'

const mk = (id: string, props: Block['props'] = {}): Block => {
  const b = mkBlock(id, { props })
  b.id = id
  return b
}
const journal = (id: string): Block => mk(id, { _date: '2026-12-20' })

test('段间留白：第一段没有，后续每个日记段根都有（普通根也算前一段）', () => {
  const rows = visibleRows({ roots: [journal('d1'), mk('plain'), journal('d2'), journal('d3')] })
  const meta = journalSectionGaps(rows)
  assert.deepEqual([...meta.ids].sort(), ['d2', 'd3'])
  assert.equal(meta.hasRoot, true)
  assert.equal(JOURNAL_SECTION_GAP_H, 35)
})

test('追加段根只扫新增行，与全量重算等价', () => {
  const batches = [[journal('d1')], [journal('d2')], [mk('plain')], [journal('d3')]]
  const allRows = batches.flatMap((roots) => visibleRows({ roots }))
  const meta = journalSectionGaps(visibleRows({ roots: batches[0]! }))
  const added: string[][] = []
  for (let i = 1; i < batches.length; i++) {
    added.push([...appendJournalSectionGaps(meta, visibleRows({ roots: batches[i]! }))].sort())
  }
  assert.deepEqual(added, [['d2'], [], ['d3']])
  const full = journalSectionGaps(allRows)
  assert.deepEqual([...meta.ids].sort(), [...full.ids].sort())
  assert.equal(meta.hasRoot, full.hasRoot)
})
