import test from 'node:test'
import assert from 'node:assert/strict'
import { blankWorkspace } from '../src/core/fixtures/states.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { plainText } from '../src/core/model/runs.ts'
import { walkForest } from '../src/core/model/walk.ts'
import {
  TODO_CHECK_PROP_ID,
  checklistCheckedOf,
  clearChecklistState,
  fieldRows,
  gutterFieldsOf,
  manageFieldsOf,
  propKindOf,
  setChecklistState,
  uiPositionOf,
} from '../src/core/index.ts'
import { TODO_CHECK_LABEL } from '../src/core/fixtures/todo-check-vocabulary.ts'
import { ensureTodoCheckInTx, todoCheckTrashed } from '../src/core/kb/ensure-todo-check.ts'

test('清单状态：勾选槽与布尔值分开，清空回普通正文', () => {
  const b = mkBlock('待办')
  setChecklistState(b, false)
  assert.deepEqual(b.props?._ownProps, [TODO_CHECK_PROP_ID], '未勾项也有声明槽，方框才会出现')
  assert.equal(Object.hasOwn(b.props ?? {}, TODO_CHECK_PROP_ID), false, '未勾不落 false 占位')
  assert.equal(checklistCheckedOf(b), false)
  setChecklistState(b, true)
  assert.equal(checklistCheckedOf(b), true)
  setChecklistState(b, false)
  assert.equal(checklistCheckedOf(b), false, '取消勾选只删值，声明槽还在')
  assert.deepEqual(b.props?._ownProps, [TODO_CHECK_PROP_ID])
  clearChecklistState(b)
  assert.equal(b.props, undefined, '退出清单项：槽位与值一起摘干净')
})

test('按需物化：空库勾选块同笔补定义，gutter 认得出属性，重复调用不插第二份', () => {
  const ws = blankWorkspace()
  const store = new BlockStore(ws.blocks)
  const kb = new MemoryKb(store)
  const line = mkBlock('')
  setChecklistState(line, false)
  kb.tx((tx) => {
    ensureTodoCheckInTx(store.blocks, tx)
    tx.insert(line, null, store.blocks.length)
  })
  const def = store.find(TODO_CHECK_PROP_ID)
  assert.ok(def)
  assert.equal(propKindOf(def), 'checkbox')
  assert.equal(plainText(def.content), TODO_CHECK_LABEL)
  assert.equal(uiPositionOf(def), 'block-left', '缺省显示在块标后')
  const rows = fieldRows(store.find(line.id)!, store.blocks)
  assert.deepEqual(rows.map((r) => r.propId), [TODO_CHECK_PROP_ID])
  assert.equal(rows[0]!.kind, 'checkbox')
  assert.deepEqual(gutterFieldsOf(store.find(line.id)!, store.blocks).map((f) => f.propId), [TODO_CHECK_PROP_ID])
  assert.deepEqual(manageFieldsOf(rows).rows, [], '归块标的字段不在行下再画一次')

  kb.tx((tx) => ensureTodoCheckInTx(store.blocks, tx))
  let count = 0
  walkForest(store.blocks, (b) => { if (b.id === TODO_CHECK_PROP_ID) count++ }, { includeDeleted: true })
  assert.equal(count, 1, '幂等：已有定义不再插')
  assert.equal(todoCheckTrashed(store.blocks), false)
})

test('回收站里的勾选定义不自动复活，也不再插第二份', () => {
  const store = new BlockStore(blankWorkspace().blocks)
  const kb = new MemoryKb(store)
  kb.tx((tx) => ensureTodoCheckInTx(store.blocks, tx))
  kb.tx((tx) => tx.remove(TODO_CHECK_PROP_ID))
  assert.equal(todoCheckTrashed(store.blocks), true)
  let ensured = true
  kb.tx((tx) => { ensured = ensureTodoCheckInTx(store.blocks, tx) })
  assert.equal(ensured, false)
  let count = 0
  walkForest(store.blocks, (b) => { if (b.id === TODO_CHECK_PROP_ID) count++ }, { includeDeleted: true })
  assert.equal(count, 1, '软删块仍占着确定性 id')
})
