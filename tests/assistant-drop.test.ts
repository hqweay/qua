/**
 * 编辑区块拖进助手输入区的接口契约：内部整组记忆、伪造/跨库拒绝、接收事件协议。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSISTANT_ADD_EVENT,
  assistantDropBlocks,
  offerAssistantBlocks,
} from '../src/ui/overlay/assistant-drop.ts'
import {
  clearDrag,
  clearDragBlock,
  currentDraggedBlockIds,
  currentDraggedId,
  setDragBlock,
  setDragBlockGroup,
} from '../src/view/dnd.ts'

const A = '0123456789abcdef0123456789abcdef'
const B = 'fedcba9876543210fedcba9876543210'
const C = '00112233445566778899aabbccddeeff'

function fakeDt(): DataTransfer {
  const bag = new Map<string, string>()
  return {
    setData: (k: string, v: string) => void bag.set(k, v),
    getData: (k: string) => bag.get(k) ?? '',
    get types() {
      return [...bag.keys()]
    },
    effectAllowed: 'none',
    dropEffect: 'none',
  } as unknown as DataTransfer
}

test('拖拽整组记忆默认单块，Drag.begin 补整组；清拖拽同笔清空', () => {
  const dt = fakeDt()
  setDragBlock(dt, A)
  assert.equal(currentDraggedId(), A)
  assert.deepEqual(currentDraggedBlockIds(), [A])

  setDragBlockGroup([A, B, 'not-a-block-id', A])
  assert.equal(currentDraggedId(), A, 'grabbing id 不变')
  assert.deepEqual(currentDraggedBlockIds(), [A, B], '过滤脏 id/重复并保持选区顺序')

  clearDragBlock()
  assert.equal(currentDraggedId(), null)
  assert.deepEqual(currentDraggedBlockIds(), [])

  setDragBlock(dt, B)
  setDragBlockGroup([B, C])
  clearDrag()
  assert.equal(currentDraggedId(), null)
  assert.deepEqual(currentDraggedBlockIds(), [])

  // 没有活动块拖拽时补组是空操作，不能凭空造出拖拽
  setDragBlockGroup([A, B])
  assert.deepEqual(currentDraggedBlockIds(), [])
})

test('助手落手只接受内部活动拖拽的同一载荷且所有 id 都在当前库', () => {
  const all = new Set([A, B, C])
  const hasBlock = (id: string) => all.has(id)
  const base = { activeId: A, group: [A], hasBlock }

  assert.deepEqual(assistantDropBlocks({ ...base, payloadId: A }), [A], '单块')
  assert.deepEqual(
    assistantDropBlocks({ ...base, payloadId: A, group: [A, B, C] }),
    [A, B, C],
    '多选整组按拖拽顺序',
  )
  assert.deepEqual(
    assistantDropBlocks({ ...base, payloadId: A, group: [B, C] }),
    [B, C],
    '按下行是子行时整组是最上层根（可不含被按下的 id）',
  )
  assert.deepEqual(
    assistantDropBlocks({ ...base, payloadId: A, group: [] }),
    [A],
    '无整组记忆时回落单块',
  )

  assert.equal(assistantDropBlocks({ ...base, payloadId: B }), null, '外部伪造：没有活动拖拽')
  assert.equal(assistantDropBlocks({ ...base, payloadId: A, activeId: B }), null, '外部拖拽与当前活动拖拽不符')
  assert.equal(assistantDropBlocks({ ...base, payloadId: null }), null)
  assert.equal(assistantDropBlocks({ ...base, payloadId: 'bad' }), null, '形状不对')
  assert.equal(assistantDropBlocks({ ...base, payloadId: A, group: [A, 'bad'] }), null, '整组含脏 id 整组拒绝')
  assert.equal(assistantDropBlocks({ ...base, payloadId: A, group: [A, A] }), null, '重复 id 整组拒绝')
  assert.equal(assistantDropBlocks({ ...base, payloadId: A, group: [A, B], hasBlock: id => all.has(id) && id !== B }), null, '跨库/查无此块整组拒绝')
})

test('qua-assistant-add：cancelable，preventDefault 才算成功，detail 是复制过的 blocks 载荷', () => {
  const target = new EventTarget()
  const seen: unknown[] = []
  const events: Event[] = []
  target.addEventListener(ASSISTANT_ADD_EVENT, (event) => {
    events.push(event)
    const detail = (event as CustomEvent<{ kind: string; ids: string[] }>).detail
    seen.push(structuredClone(detail))
    detail.ids.push(C)
    event.preventDefault()
  })
  const ids = [A, B]
  assert.equal(offerAssistantBlocks(target, ids), true)
  assert.equal(events.length, 1)
  assert.equal(events[0]!.bubbles, true)
  assert.equal(events[0]!.cancelable, true)
  assert.deepEqual(seen, [{ kind: 'blocks', ids: [A, B], inline: true }])
  assert.deepEqual(ids, [A, B], '接收方改 detail 不反改调用方数组')

  assert.equal(offerAssistantBlocks(new EventTarget(), [A]), false, '没有接收方 / 未 preventDefault＝失败')
  const listenerOnly = new EventTarget()
  listenerOnly.addEventListener(ASSISTANT_ADD_EVENT, () => {})
  assert.equal(offerAssistantBlocks(listenerOnly, [A]), false, '听了但未 preventDefault 仍算失败')
})
