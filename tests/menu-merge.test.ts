/**
 * 菜单行的组序：extraRows 是绑定表之后补的行，不能因为「绑定表里还没有这个组」
 * 就整行 append——那样露面菜单的组会排到 AI/选区后面，同一份菜单的分组顺序
 * 取决于有没有动态行。这里钉「新组按组号插入」「同组接在同组末尾」「无组仍追加」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeMenuRows } from '../src/app/retrieval/menu-rows.ts'
import type { Row } from '../src/ui/overlay/layers.ts'

const row = (id: string, group?: string): Row => ({ id, label: id, ...(group ? { group } : {}) })

test('新组按组号插到正确位置（露面组不再掉到菜单最底）', () => {
  const base = [
    row('basic', 'block/1-basic'),
    row('block', 'block/2-block'),
    row('inline', 'block/4-inline'),
    row('view', 'block/5-view'),
    row('ai', 'block/7-ai'),
    row('sel', 'block/8-selection'),
  ]
  const extra = [row('appearance', 'block/3-appearance'), row('delete', 'block/6-delete')]
  const ids = mergeMenuRows(base, extra).map((r) => r.id)
  assert.deepEqual(ids, ['basic', 'block', 'appearance', 'inline', 'view', 'delete', 'ai', 'sel'])
})

test('同组的动态行接在同组末尾，不改别的组', () => {
  const base = [row('basic', 'block/1-basic'), row('delete', 'block/6-delete'), row('ai', 'block/7-ai')]
  const extra = [row('delete-extra', 'block/6-delete')]
  assert.deepEqual(
    mergeMenuRows(base, extra).map((r) => r.id),
    ['basic', 'delete', 'delete-extra', 'ai'],
  )
})

test('无组的行照旧追加到末尾（原子/备注菜单整份走这一档）', () => {
  const base = [row('one', 'block/1-basic')]
  const out = mergeMenuRows(base, [row('plain')])
  assert.deepEqual(out.map((r) => r.id), ['one', 'plain'])
})
