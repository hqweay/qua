/** 右上角菜单里「怎么看」那几行：点了写什么 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { sortWord, viewQuickRows } from '../src/ui/views/view-menu-rows.ts'
import type { SortKey } from '../src/core/index.ts'

const mods = { altKey: false, metaKey: false, ctrlKey: false, shiftKey: false }
const natural: SortKey = { by: 'created', dir: 'desc' }

test('排序：选回本来的顺序＝不写排序，不留一份与默认相同的配置', () => {
  const wrote: SortKey[][] = []
  const rows = viewQuickRows({ sort: { keys: [], natural, write: (n) => wrote.push(n) } })[0]!.children!
  assert.equal(rows.find((r) => r.selected)?.id, 'sort/created-desc', '没写排序时也看得出现在按什么排')
  for (const id of ['sort/created-asc', 'sort/created-desc']) {
    const row = rows.find((r) => r.id === id)!
    row.onActivate!(row, mods)
  }
  assert.deepEqual(wrote, [[{ by: 'created', dir: 'asc' }], []])
})

test('查询没有本来的顺序：多一行「默认顺序」用来撤掉排序', () => {
  const rows = viewQuickRows({ sort: { keys: [], write: () => {} } })[0]!.children!
  assert.equal(rows[0]!.id, 'sort/none')
  assert.equal(rows[0]!.selected, true)
})

test('说不成一个词的排序叫「自定义」，不冒充某一种', () => {
  const custom = sortWord([{ by: 'prop-x', dir: 'asc' }])
  assert.equal(sortWord([natural, { by: 'modified', dir: 'desc' }]), custom)
  assert.notEqual(sortWord([], natural), custom)
})

test('没有的动作不列出来', () => {
  assert.deepEqual(viewQuickRows({}), [])
  assert.deepEqual(viewQuickRows({ pick: () => {} }).map((r) => r.id), ['view/pick'])
})
