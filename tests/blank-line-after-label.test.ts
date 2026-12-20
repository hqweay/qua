/**
 * 分割线后面回车新起的空行：退格只删这条空行，线本身留着（有说明的说明原样保留，
 * 光标落回说明末尾；空说明落 0）。空线自己再按退格才删线。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DIVIDER_TYPE,
  blankLineAfterLabelPlan,
  emptyLabelSelfBackspacePlan,
  mkBlock,
  setBlockType,
  type Block,
  type Doc,
} from '../src/core/index.ts'

const divider = (caption = ''): Block => {
  const b = mkBlock(caption)
  setBlockType(b, DIVIDER_TYPE)
  return b
}

const pageWith = (...children: Block[]): Doc => {
  const root = mkBlock('页')
  root.children = children
  return { roots: [root] }
}

test('空分割线后回车的新空行：退格只删新行，光标回分割线开头', () => {
  const line = divider()
  const fresh = mkBlock('')
  const doc = pageWith(line, fresh)

  assert.deepEqual(blankLineAfterLabelPlan(doc, fresh.id), {
    removed: fresh.id,
    caret: { id: line.id, off: 0 },
  })
})

test('有说明的分割线后回车的新空行：同样只删新行，光标回说明末尾', () => {
  const line = divider('第二部分')
  const fresh = mkBlock('')
  const doc = pageWith(line, fresh)

  assert.deepEqual(blankLineAfterLabelPlan(doc, fresh.id), {
    removed: fresh.id,
    caret: { id: line.id, off: 4 },
  })
})

test('普通块后的空行不走这条判据（仍按合并删空行）', () => {
  const prev = mkBlock('上文')
  const fresh = mkBlock('')
  const doc = pageWith(prev, fresh)

  assert.equal(blankLineAfterLabelPlan(doc, fresh.id), null)
})

test('新行已有字：不是空行，不退它', () => {
  const line = divider('第二部分')
  const filled = mkBlock('写了一句')
  const doc = pageWith(line, filled)

  assert.equal(blankLineAfterLabelPlan(doc, filled.id), null)
})

test('空分割线自己行首退格：删线并把光标交给上一块末尾', () => {
  const prev = mkBlock('上文')
  const line = divider()
  const doc = pageWith(prev, line)

  assert.deepEqual(emptyLabelSelfBackspacePlan(doc, line.id), {
    removed: line.id,
    caret: { id: prev.id, off: 2 },
  })
})

test('有说明的分割线自己行首退格：不整体删线', () => {
  const prev = mkBlock('上文')
  const line = divider('第二部分')
  const doc = pageWith(prev, line)

  assert.equal(emptyLabelSelfBackspacePlan(doc, line.id), null)
})
