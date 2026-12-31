import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkBlock } from '../src/core/index.ts'
import { calendarChipRecords, calendarDayCounts } from '../src/ui/views/view-calendar.ts'
import type { ViewRecord } from '../src/core/index.ts'

const calendar = readFileSync(new URL('../src/ui/views/view-calendar.ts', import.meta.url), 'utf8')
const css = readFileSync(new URL('../src/styles/view-table.css', import.meta.url), 'utf8')
const record = (id: string): ViewRecord => {
  const block = mkBlock(id)
  block.id = id
  return { block, path: [], title: id, tags: [], values: {} }
}

test('year range counts use inclusive day coverage and ignore ranges outside the visible year', () => {
  const days = ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04']
  const counts = calendarDayCounts(days, [
    { from: '2025-12-31', to: '2026-01-02' },
    { from: '2026-01-02', to: '2026-01-04' },
    { from: '2027-01-01', to: '2027-01-02' },
  ])
  assert.deepEqual([...counts], [['2026-01-01', 1], ['2026-01-02', 2], ['2026-01-03', 1], ['2026-01-04', 1]])
})

test('only records with rendered month chips or visible undated chips need field projections', () => {
  const dated = ['a', 'b', 'c', 'd', 'e'].map(record)
  const un = record('undated')
  const byDay = new Map([
    ['2026-01-01', dated.slice(0, 5).map((record) => ({ record }))],
    ['2026-01-02', [dated[0]!, dated[4]!].map((record) => ({ record }))],
  ])
  assert.deepEqual(calendarChipRecords('month', byDay, [un], false).map((r) => r.block.id), ['a', 'b', 'c', 'e'])
  assert.deepEqual(calendarChipRecords('year', byDay, [un], true).map((r) => r.block.id), ['undated'])
  assert.deepEqual(calendarChipRecords('week', byDay, [un], false), [])
})

test('calendar uses range counts and only computes props for visible chips', () => {
  assert.match(calendar, /calendarDayCounts\(days, this\.markSpans\)/, 'year mode takes interval counts without materializing a record for each day')
  assert.match(calendar, /calendarChipRecords\(mode, byDay, undated, showUndated\)/, 'field derivation receives only records with a visible chip')
})

test('calendar asset changes patch matching cover nodes without redrawing the calendar', () => {
  assert.match(calendar, /for \(const ref of hashes\)[\s\S]*?const nodes = this\.coverNodes\.get\(ref\)[\s\S]*?this\.paintCover\(node, ref\)/, 'one asset update patches only chips using that ref')
  const listener = calendar.slice(calendar.indexOf('this.offAsset = onAssetsChange'), calendar.indexOf('  dispose(): void'))
  assert.doesNotMatch(listener, /this\.render\(\)/, 'asset batches do not trigger full calendar rerenders')
})

test('calendar chips fit narrow slots with a bounded thumbnail and shrinkable text', () => {
  assert.match(css, /\.vc\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/, 'calendar root stays within the host slot')
  assert.match(css, /\.vc-item-cover\s*\{[^}]*flex:\s*0 0 1\.75rem;[^}]*width:\s*1\.75rem;/, 'thumbnail has a fixed compact footprint')
  assert.match(css, /\.vc-item-info\s*\{[^}]*flex:\s*1;[^}]*min-width:\s*0;/, 'chip text can shrink and ellipsize beside the image')
})
