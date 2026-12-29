import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyAiStreamEvent,
  createAssistantStreamState,
  normalizeAiStreamEvent,
  sanitizeAiStreamEventForIpc,
} from '../src/core/ai/stream.ts'

test('replace is accepted only as literal true and permits an empty channel snapshot', () => {
  assert.deepEqual(normalizeAiStreamEvent({ type: 'text', delta: 'snapshot', replace: true }), {
    type: 'text', delta: 'snapshot', replace: true,
  })
  assert.deepEqual(normalizeAiStreamEvent({ type: 'reasoning', delta: '', replace: true }), {
    type: 'reasoning', delta: '', replace: true,
  })
  assert.deepEqual(normalizeAiStreamEvent({ type: 'text', delta: 'append', replace: false }), {
    type: 'text', delta: 'append',
  })
  assert.equal(normalizeAiStreamEvent({ type: 'text', delta: '', replace: 'true' }), null)
  assert.equal(normalizeAiStreamEvent({ type: 'reasoning', delta: '', replace: 1 }), null)
})

test('replace revisions are idempotent and preserve unrelated plan, tools, and subagents', () => {
  let state = createAssistantStreamState()
  state = applyAiStreamEvent(state, { type: 'text', delta: 'old answer' })
  state = applyAiStreamEvent(state, { type: 'reasoning', delta: 'old thought' })
  state = applyAiStreamEvent(state, { type: 'plan', plan: { steps: [{ step: 'verify', status: 'in_progress' }] } })
  state = applyAiStreamEvent(state, { type: 'tool', id: 'tool-1', name: 'search', status: 'running' })
  state = applyAiStreamEvent(state, { type: 'subagent', id: 'child-1', status: 'running', delta: 'working' })
  const plan = state.plan
  const tools = state.tools
  const subagents = state.subagents

  const snapshot = normalizeAiStreamEvent({ type: 'text', delta: 'revised answer', replace: true })!
  state = applyAiStreamEvent(state, snapshot)
  assert.equal(state.text, 'revised answer')
  assert.equal(state.reasoning, 'old thought')
  assert.equal(state.plan, plan)
  assert.equal(state.tools, tools)
  assert.equal(state.subagents, subagents)

  state = applyAiStreamEvent(state, snapshot)
  assert.equal(state.text, 'revised answer', 'replaying the same authoritative snapshot does not duplicate it')
  assert.equal(state.tools, tools)
  assert.equal(state.subagents, subagents)

  state = applyAiStreamEvent(state, { type: 'reasoning', delta: 'new thought', replace: true })
  assert.equal(state.reasoning, 'new thought')
  assert.equal(state.text, 'revised answer')
  assert.equal(state.plan, plan)
  assert.equal(state.tools, tools)
  assert.equal(state.subagents, subagents)
})

test('replace can clear exactly one channel and crosses IPC normalization intact', () => {
  let state = createAssistantStreamState()
  state = applyAiStreamEvent(state, { type: 'text', delta: 'answer' })
  state = applyAiStreamEvent(state, { type: 'reasoning', delta: 'thought' })
  state = applyAiStreamEvent(state, { type: 'tool', id: 'tool-1', status: 'running' })
  state = applyAiStreamEvent(state, { type: 'subagent', id: 'child-1', status: 'running' })
  const tool = state.tools[0]
  const subagent = state.subagents[0]

  const clearText = sanitizeAiStreamEventForIpc({ type: 'text', delta: '', replace: true }, value => value)
  assert.deepEqual(clearText, { type: 'text', delta: '', replace: true })
  state = applyAiStreamEvent(state, clearText)
  assert.equal(state.text, '')
  assert.equal(state.reasoning, 'thought')
  assert.equal(state.tools[0], tool)
  assert.equal(state.subagents[0], subagent)

  state = applyAiStreamEvent(state, { type: 'reasoning', delta: '', replace: true })
  assert.equal(state.reasoning, '')
  assert.equal(state.text, '')
  assert.equal(state.tools[0], tool)
  assert.equal(state.subagents[0], subagent)
})

test('legacy delta events still append and replace flags never leak as truthy values', () => {
  let state = createAssistantStreamState()
  state = applyAiStreamEvent(state, { type: 'text', delta: 'A' })
  const explicitFalse = normalizeAiStreamEvent({ type: 'text', delta: 'B', replace: false })!
  state = applyAiStreamEvent(state, explicitFalse)
  assert.equal(state.text, 'AB')

  const normalized = normalizeAiStreamEvent({ type: 'text', delta: 'C', replace: 1 })
  assert.deepEqual(normalized, { type: 'text', delta: 'C' })
  if (normalized) state = applyAiStreamEvent(state, normalized)
  assert.equal(state.text, 'ABC')
})
