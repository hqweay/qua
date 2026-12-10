/**
 * **引用换了 ⇒ `ocr` 行要重铺**。
 *
 * 这是组合投影的失效面：正文／文件名都没变，但「这块引用了哪些图」变了，
 * 图内文字那一路就过期了。三条入口都要覆盖：
 *   · 图片块身体槽 `_asset`（系统槽，一般不进索引）；
 *   · 用户属性值（asset 类属性，单值／多值）；
 *   · 正文里的行内原子（走结构性变更，已经被整来源覆盖）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../../src/core/model/model.ts'
import { ftsTargets } from '../../src/core/search/rows.ts'
import type { StoredWorkspace } from '../../src/core/storage/db-rows.ts'
import type { Op } from '../../src/core/kb/types.ts'

function wsOf(...blocks: ReturnType<typeof mkBlock>[]): StoredWorkspace {
  return { blocks, activeId: '', savedAt: 1 }
}

const H = 'a'.repeat(64)

test('`_asset` 换图 ⇒ 这一块的 ocr 行重铺（正文与文件名都没变）', () => {
  const b = mkBlock('图块')
  b.props = { _asset: H }
  const ops: Op[] = [{ e: 'prop', block: b.id, name: '_asset', op: 'set', value: H, at: 1 }]
  const targets = ftsTargets(wsOf(b), ops)
  assert.deepEqual([...(targets.index.get('ocr') ?? [])], [b.id])
})

test('用户属性值变了 ⇒ ocr 也重铺（不按 kind 分派，多铺一行只重算同一份文本）', () => {
  const b = mkBlock('一块')
  b.props = { p1: H }
  const ops: Op[] = [{ e: 'prop', block: b.id, name: 'p1', op: 'set', value: H, at: 1 }]
  const targets = ftsTargets(wsOf(b), ops)
  assert.ok(targets.index.get('prop')?.has(b.id))
  assert.ok(targets.index.get('ocr')?.has(b.id))
})

test('正文结构变化 ⇒ 全部来源（含 ocr）重铺', () => {
  const b = mkBlock('一行')
  const ops: Op[] = [{ e: 'block', id: b.id, op: 'upsert', value: { content: b.content }, at: 1 }]
  const targets = ftsTargets(wsOf(b), ops)
  assert.ok(targets.index.get('ocr')?.has(b.id))
})
