import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assistantSideIdle,
  assistantSideReduce,
  type AssistantSideState,
} from '../src/core/ai/assistant-place.ts'

const idle: AssistantSideState = assistantSideIdle

test('从关着的槽进入助手：退出助手回到关槽（不留下空槽）', () => {
  const entered = assistantSideReduce(idle, { type: 'open', slotVisible: false })
  assert.deepEqual(entered, { state: { active: true, base: 'closed' }, slot: 'open' })

  const left = assistantSideReduce(entered.state, { type: 'close' })
  assert.deepEqual(left, { state: idle, slot: 'close' })
})

test('从开着的普通卡片进入助手：退出助手回到普通卡片，右槽保持打开', () => {
  const entered = assistantSideReduce(idle, { type: 'open', slotVisible: true })
  assert.deepEqual(entered, { state: { active: true, base: 'cards' }, slot: 'open' })

  const left = assistantSideReduce(entered.state, { type: 'close' })
  assert.deepEqual(left, { state: idle, slot: null })
})

test('已接管时重复展开保留进入时的底态（不会把从关槽进来改写成卡片）', () => {
  const entered = assistantSideReduce(idle, { type: 'open', slotVisible: false }).state
  const again = assistantSideReduce(entered, { type: 'open', slotVisible: true })
  assert.deepEqual(again, { state: entered, slot: null })
  assert.equal(assistantSideReduce(again.state, { type: 'close' }).slot, 'close')

  const hidden = assistantSideReduce(entered, { type: 'open', slotVisible: false })
  assert.deepEqual(hidden, { state: entered, slot: 'open' })
})

test('右槽槽按钮是普通开关：关掉时助手让位，再开是普通卡片', () => {
  const active = assistantSideReduce(idle, { type: 'open', slotVisible: false }).state
  const closed = assistantSideReduce(active, { type: 'slot-toggle', slotVisible: true })
  assert.deepEqual(closed, { state: idle, slot: 'close' })

  const opened = assistantSideReduce(closed.state, { type: 'slot-toggle', slotVisible: false })
  assert.deepEqual(opened, { state: idle, slot: 'open' })
})

test('同槽切到普通面板/页签：助手让位，右槽保持打开', () => {
  const active = assistantSideReduce(idle, { type: 'open', slotVisible: true }).state
  const yielded = assistantSideReduce(active, { type: 'yield' })
  assert.deepEqual(yielded, { state: idle, slot: null })
})
