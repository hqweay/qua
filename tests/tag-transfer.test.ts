/**
 * 标签引用的两个纯判据：剪贴板载荷分流、带值粘贴不覆盖。
 *
 * 这两处是「同一枚标签搬过去」最容易静默出错的地方：
 * 载荷读错会把标签当块贴成引用；值覆盖会把别人已写的状态带走。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCopyHtml, refsFromHtml, tagPayloadFromHtml } from '../src/view/editor/clipboard-flavor.ts'
import type { ClipboardTagPayload } from '../src/core/infra/clipboard-payload.ts'
import { fillableTagValues, mkBlock } from '../src/core/index.ts'

const TAG_ID = '0123456789abcdef0123456789abcdef'

const tag = () => mkBlock('任务', { props: { _lists: ['tag'], _fieldDefs: ['status'] } })

test('tag payload round-trips through the HTML comment and never reads as a block payload', () => {
  const payload: ClipboardTagPayload = { kind: 'tag', ids: [TAG_ID], values: { status: 'done' } }
  const html = buildCopyHtml('任务', payload)

  assert.deepEqual(tagPayloadFromHtml(html), payload)
  assert.equal(refsFromHtml(html), null, 'tag paste must not fall through to block paste')
  assert.equal(tagPayloadFromHtml(buildCopyHtml('任务', { ids: [TAG_ID] })), null, 'block payload must not read as tag')
})

test('tag payload without values stays without values', () => {
  const payload: ClipboardTagPayload = { kind: 'tag', ids: [TAG_ID] }
  assert.deepEqual(tagPayloadFromHtml(buildCopyHtml('任务', payload)), payload)
})

test('pasted tag values fill only declared, empty slots — never overwrite', () => {
  const tagBlock = tag()
  const values = { status: 'done', undeclared: 'nope' }
  const empty = mkBlock('', { props: {} })
  assert.deepEqual(fillableTagValues(empty, tagBlock, values), [{ propId: 'status', value: 'done' }])

  const filled = mkBlock('', { props: { status: 'todo' } })
  assert.deepEqual(fillableTagValues(filled, tagBlock, values), [], 'target value wins')
})
