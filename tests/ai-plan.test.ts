import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  codexTodoPlanEvent,
  normalizeAiPlan,
  normalizeAiPlanUpdate,
  sameAiPlan,
} from '../src/core/ai/plan.ts'

test('normalizes complete bounded canonical snapshots and compares by value', () => {
  const plan = normalizeAiPlan({
    steps: [
      { step: 'Read source', status: 'completed', ignored: true },
      { step: 'Add tests', status: 'in_progress' },
    ],
    explanation: 'Keep the scope small.',
    ignored: 'not persisted',
  })
  assert.deepEqual(plan, {
    steps: [
      { step: 'Read source', status: 'completed' },
      { step: 'Add tests', status: 'in_progress' },
    ],
    explanation: 'Keep the scope small.',
  })
  assert.equal(sameAiPlan(plan, normalizeAiPlan(plan)), true)
  assert.equal(sameAiPlan(plan, undefined), false)
  assert.equal(sameAiPlan(undefined, undefined), true)
  assert.equal(sameAiPlan(plan, normalizeAiPlan({ steps: [{ step: 'Read source', status: 'pending' }, { step: 'Add tests', status: 'in_progress' }], explanation: 'Keep the scope small.' })), false)
})

test('rejects incomplete, malformed, empty, unsafe, and over-limit snapshots without truncating', () => {
  assert.equal(normalizeAiPlan(null), undefined)
  assert.equal(normalizeAiPlan({ steps: [] }), undefined)
  assert.equal(normalizeAiPlan({ steps: [{ step: '  ', status: 'pending' }] }), undefined)
  assert.equal(normalizeAiPlan({ steps: [{ step: 'x', status: 'waiting' }] }), undefined)
  assert.equal(normalizeAiPlan({ steps: [{ step: 'x'.repeat(2_001), status: 'pending' }] }), undefined)
  assert.equal(normalizeAiPlan({ steps: Array.from({ length: 101 }, () => ({ step: 'x', status: 'pending' })) }), undefined)
  assert.equal(normalizeAiPlan({ steps: [{ get step() { throw new Error('getter must not execute') }, status: 'pending' }] }), undefined)
})

test('empty updates clear live progress, malformed explanations never clear or persist it', () => {
  assert.deepEqual(normalizeAiPlanUpdate({ steps: [], explanation: 'Done' }), { type: 'plan', plan: null })
  assert.equal(normalizeAiPlanUpdate({ steps: [], explanation: '  ' }), undefined)
  assert.equal(normalizeAiPlanUpdate({ steps: [], explanation: 'x'.repeat(4_001) }), undefined)
  assert.equal(normalizeAiPlanUpdate({ explanation: 'Missing steps' }), undefined)
  assert.equal(normalizeAiPlan({ steps: [] }), undefined)
})

test('sanitizes controls and normalizes whitespace without changing step status', () => {
  assert.deepEqual(normalizeAiPlan({ steps: [{ step: '  First\r\n\u0001 step  ', status: 'pending' }] }), {
    steps: [{ step: 'First\n step', status: 'pending' }],
  })
})

test('converts Codex todo_list snapshots and treats false as pending', () => {
  assert.deepEqual(codexTodoPlanEvent([
    { text: 'Inspect', completed: true },
    { text: 'Implement', completed: false },
    { text: 'Verify', completed: false },
  ]), {
    type: 'plan',
    plan: { steps: [
      { step: 'Inspect', status: 'completed' },
      { step: 'Implement', status: 'pending' },
      { step: 'Verify', status: 'pending' },
    ] },
  })
  assert.deepEqual(codexTodoPlanEvent([]), { type: 'plan', plan: null })
  assert.equal(codexTodoPlanEvent(undefined), undefined)
  assert.equal(codexTodoPlanEvent([{ text: 'valid', completed: true }, { text: 'bad', completed: 1 }]), undefined)
  assert.equal(codexTodoPlanEvent([{ text: 'x'.repeat(2_001), completed: false }]), undefined)
  assert.equal(codexTodoPlanEvent(Array.from({ length: 101 }, () => ({ text: 'x', completed: false }))), undefined)
})
