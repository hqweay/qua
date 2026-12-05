/**
 * 插入引用第二段的行源：输入框是**值**，不是搜索。
 *
 * 钉住两态：空 ⇒ `*`＋默认名（两个出口）；有字 ⇒ 只留「使用「…」」一行。
 * 同时钉住默认行的 hint＝普通插入会显示的名字（用户按 ↓↓ 就知道它会显示什么）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { t } from '../src/core/infra/msg.ts'
import { REF_MARKER } from '../src/core/index.ts'
import { REF_NAME_ROW, refNameRows } from '../src/app/retrieval/ref-name-rows.ts'

test('空输入：`*` 在前（默认 active），默认名在后且 hint 写出它会显示什么', () => {
  const rows = refNameRows('', { base: '项目计划' })
  assert.equal(rows.length, 2)
  assert.equal(rows[0]?.id, REF_NAME_ROW.marker)
  assert.equal(rows[0]?.label, REF_MARKER)
  assert.equal(rows[0]?.hint, t('ui.refName.markerHint'))
  assert.equal(rows[1]?.id, REF_NAME_ROW.fallback)
  assert.equal(rows[1]?.label, t('ui.refName.default'))
  assert.equal(rows[1]?.hint, '项目计划')
})

test('有输入：只留「使用「…」」一行，输入不参与过滤', () => {
  const rows = refNameRows('  这个方案 ', { base: '项目计划' })
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.id, REF_NAME_ROW.typed)
  assert.equal(rows[0]?.label, t('ui.refName.use', { name: '这个方案' }))
  assert.equal(rows[0]?.hint, t('ui.refName.asName'))
})

test('纯空白输入按空处理（回默认的两行）', () => {
  assert.deepEqual(
    refNameRows('   ', { base: '项目计划' }).map((r) => r.id),
    [REF_NAME_ROW.marker, REF_NAME_ROW.fallback],
  )
})
