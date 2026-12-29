import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAcpV2Turn } from '../src/core/ai/acp-v2-turn.ts'
import { normalizeAiStreamEvent, type AiStreamEvent } from '../src/core/ai/stream.ts'

const text = (value: string) => ({ type: 'text' as const, text: value })

test('ACP v2 turn: acceptance and foreground idle are both required', async () => {
  const turn = createAcpV2Turn('root')
  turn.update({ sessionId: 'root', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' } })
  assert.equal(turn.accepted({}), false)
  assert.equal(turn.accepted({ messageId: '  ' }), false)
  turn.update({ sessionId: 'root', update: { sessionUpdate: 'state_update', state: 'unknown' } })
  turn.update({ sessionId: 'root', update: { sessionUpdate: 'state_update', state: 'requires_action' } })
  assert.equal(turn.accepted({ messageId: 'm-1' }), true)
  let settled = false
  void turn.finished.then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false)
  turn.update({ sessionId: 'root', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' } })
  assert.deepEqual(await turn.finished, { stopReason: 'end_turn' })
})

test('ACP v2 turn: idle arriving before the accepted response is retained after active work', async () => {
  const turn = createAcpV2Turn('root')
  turn.update({ sessionUpdate: 'state_update', state: 'running' })
  turn.update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'cancelled' })
  assert.equal(turn.accepted({ messageId: 'prompt-1' }), true)
  assert.deepEqual(await turn.finished, { stopReason: 'cancelled' })
})

test('ACP v2 turn: unknown and requires_action alone do not finish; a later idle still closes work', async () => {
  const turn = createAcpV2Turn('root')
  turn.update({ sessionId: 'other', update: { sessionUpdate: 'state_update', state: 'running' } })
  turn.accepted({ messageId: 'prompt-1' })
  turn.update({ sessionUpdate: 'state_update', state: 'requires_action' })
  turn.update({ sessionUpdate: 'state_update', state: 'unknown' })
  let settled = false
  void turn.finished.then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false)
  turn.update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
  assert.deepEqual(await turn.finished, { stopReason: 'end_turn' })
})

test('ACP v2 turn: stale echo and replayed idle cannot finish the accepted prompt', async () => {
  const turn = createAcpV2Turn('root')
  turn.update({ sessionUpdate: 'user_message', messageId: 'previous-prompt' })
  turn.update({ sessionUpdate: 'state_update', state: 'running' })
  turn.update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })

  assert.equal(turn.accepted({ messageId: 'current-prompt' }), true)
  assert.equal(turn.accepted({ messageId: 'current-prompt' }), true)
  assert.equal(turn.accepted({ messageId: 'different-prompt' }), false)
  let settled = false
  void turn.finished.then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false)

  turn.update({ sessionUpdate: 'state_update', state: 'running' })
  turn.update({ sessionUpdate: 'state_update', state: 'unknown' })
  turn.update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'cancelled' })
  assert.deepEqual(await turn.finished, { stopReason: 'cancelled' })
})

test('ACP v2 turn: identified message upserts, chunks, multiple IDs, and correction replacement', () => {
  const turn = createAcpV2Turn('root')
  const update = (sessionUpdate: string, messageId: string, content: unknown): AiStreamEvent[] => turn.update({
    sessionUpdate, messageId, content,
  })
  assert.deepEqual(update('agent_message', 'a', [text('Hi')]), [{ type: 'text', delta: 'Hi' }])
  assert.deepEqual(update('agent_message_chunk', 'a', text('!')), [{ type: 'text', delta: '!' }])
  assert.deepEqual(update('agent_message', 'b', [text(' there')]), [{ type: 'text', delta: ' there' }])
  assert.deepEqual(update('agent_message', 'a', [text('Hello')]), [{ type: 'text', delta: 'Hello there', replace: true }])
  assert.deepEqual(update('agent_message', 'a', [text('Hello')]), [])
  assert.deepEqual(update('agent_thought', 'thought-1', [text('reason')]), [{ type: 'reasoning', delta: 'reason' }])
  assert.deepEqual(update('agent_thought_chunk', 'thought-1', text('ing')), [{ type: 'reasoning', delta: 'ing' }])
  assert.deepEqual(turn.update({ sessionUpdate: 'agent_message', content: [text('missing id')] }), [])
  assert.deepEqual(turn.update({ sessionUpdate: 'agent_thought_chunk', content: text('missing id') }), [])
})

test('ACP v2 turn: a mismatched user echo cannot close the prompt; an echo is not required', async () => {
  const turn = createAcpV2Turn('root')
  turn.update({ sessionUpdate: 'user_message', messageId: 'wrong-id', content: [text('old')] })
  turn.update({ sessionUpdate: 'state_update', state: 'running' })
  turn.update({ sessionUpdate: 'state_update', state: 'idle', stopReason: null })
  assert.equal(turn.accepted({ messageId: 'new-id' }), true)
  let settled = false
  void turn.finished.then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false)
  turn.update({ sessionUpdate: 'state_update', state: 'running' })
  turn.update({ sessionUpdate: 'state_update', state: 'idle', stopReason: null })
  assert.deepEqual(await turn.finished, { stopReason: null })

  const matchingEcho = createAcpV2Turn('root')
  matchingEcho.update({ sessionUpdate: 'user_message', messageId: 'prompt-id' })
  matchingEcho.update({ sessionUpdate: 'state_update', state: 'running' })
  matchingEcho.update({ sessionUpdate: 'state_update', state: 'idle' })
  matchingEcho.accepted({ messageId: 'prompt-id' })
  assert.deepEqual(await matchingEcho.finished, { stopReason: null })

  const noEcho = createAcpV2Turn('root')
  noEcho.accepted({ messageId: 'no-echo' })
  noEcho.update({ sessionUpdate: 'state_update', state: 'running' })
  noEcho.update({ sessionUpdate: 'state_update', state: 'idle' })
  assert.deepEqual(await noEcho.finished, { stopReason: null })
})

test('ACP v2 turn: plan and tool updates use existing shared event shapes', () => {
  const turn = createAcpV2Turn('root')
  assert.deepEqual(turn.update({
    sessionUpdate: 'plan_update',
    plan: { type: 'items', planId: 'p1', entries: [{ content: 'Read', priority: 'medium', status: 'in_progress' }] },
  }), [{ type: 'plan', plan: { steps: [{ step: 'Read', status: 'in_progress' }] } }])
  assert.deepEqual(turn.update({ sessionUpdate: 'plan_removed', planId: 'p1' }), [{ type: 'plan', plan: null }])
  assert.deepEqual(turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed' }), [
    { type: 'tool', id: 'tool-1', status: 'success' },
  ])
  assert.deepEqual(turn.update({ sessionUpdate: 'plan_removed', planId: 'unknown' }), [])
})

test('ACP v2 turn: stable markdown plans become checked steps and pass the stream IPC normalizer', () => {
  const turn = createAcpV2Turn('root')
  const events = turn.update({
    sessionUpdate: 'plan_update',
    plan: {
      type: 'markdown',
      planId: 'markdown-plan',
      content: '# Plan\n- [x] Inspect schema\n* [ ] Add adapter\n1. Verify IPC\n```md\n- [x] This is code\n```\nplain prose',
    },
  })
  assert.deepEqual(events, [{ type: 'plan', plan: { steps: [
    { step: 'Inspect schema', status: 'completed' },
    { step: 'Add adapter', status: 'pending' },
    { step: 'Verify IPC', status: 'pending' },
  ] } }])
  assert.deepEqual(normalizeAiStreamEvent(events[0]), events[0])
  assert.deepEqual(turn.update({
    sessionUpdate: 'plan_update', plan: { type: 'markdown', planId: 'empty', content: '' },
  }), [{ type: 'plan', plan: null }])
  assert.deepEqual(turn.update({
    sessionUpdate: 'plan_update', plan: { type: 'markdown', planId: 'prose', content: 'No list follows.' },
  }), [])
})

test('ACP v2 turn: usage_update fields patch and clear independently', () => {
  const turn = createAcpV2Turn('root')
  turn.update({ sessionUpdate: 'usage_update', used: 100, size: 1000 })
  assert.deepEqual(turn.contextUsage, { used: 100, size: 1000 })
  turn.update({ sessionUpdate: 'usage_update', size: 2000 })
  assert.deepEqual(turn.contextUsage, { used: 100, size: 2000 })
  turn.update({ sessionUpdate: 'usage_update', size: null })
  assert.deepEqual(turn.contextUsage, { used: 100 })
  turn.update({ sessionUpdate: 'usage_update', used: null })
  assert.equal(turn.contextUsage, undefined)
  turn.update({ sessionUpdate: 'usage_update', size: 3000 })
  turn.update({ sessionUpdate: 'usage_update', used: 101 })
  assert.deepEqual(turn.contextUsage, { used: 101, size: 3000 })
  turn.update({ sessionUpdate: 'usage_update', used: -1 })
  assert.deepEqual(turn.contextUsage, { used: 101, size: 3000 })
})
