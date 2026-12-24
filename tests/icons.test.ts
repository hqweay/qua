/**
 * 图标名表：原型链判据与近似名搜索（AI 提案的候选来源）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasIconName, loadIconCatalog, searchIconNames } from '../src/view/icons.ts'

await loadIconCatalog()

test('图标名：原型链上的键不是图标名', () => {
  assert.equal(hasIconName('rocket'), true)
  assert.equal(hasIconName('constructor'), false)
  assert.equal(hasIconName('toString'), false)
})

test('近似名搜索：共用整词能收敛到唯一候选', () => {
  assert.equal(searchIconNames('rocket-launch')[0], 'rocket')
  assert.deepEqual(searchIconNames('research'), [])
})

test('近似名搜索：多个候选原样给出（由调用方判歧义）', () => {
  const hits = searchIconNames('note')
  assert.ok(hits.includes('sticky-note'))
  assert.ok(hits.length > 1)
})
