import { test } from 'node:test'
import assert from 'node:assert/strict'
import { acpChildSessionUpdateEvents, acpClientCapabilities, acpUpdateEvents } from '../src/core/ai/acp.ts'

test('ACP v1 checklist maps protocol entries into the canonical parent plan', () => {
  assert.deepEqual(acpUpdateEvents({
    sessionUpdate: 'plan',
    entries: [
      { content: 'Inspect code', priority: 'high', status: 'completed' },
      { content: 'Write tests', priority: 'medium', status: 'in_progress' },
      { content: 'Run tests', priority: 'low', status: 'pending' },
    ],
  }, () => 'unused'), [{
    type: 'plan',
    plan: { steps: [
      { step: 'Inspect code', status: 'completed' },
      { step: 'Write tests', status: 'in_progress' },
      { step: 'Run tests', status: 'pending' },
    ] },
  }])
  assert.deepEqual(acpUpdateEvents({ sessionUpdate: 'plan', entries: [] }, () => 'unused'), [
    { type: 'plan', plan: null },
  ])
})

test('confirmed child session checklists become child plan events, never parent plans', () => {
  const update = { sessionUpdate: 'plan', entries: [{ content: 'Child work', priority: 'high', status: 'in_progress' }] }
  assert.deepEqual(acpChildSessionUpdateEvents('child-1', 'Research', update), [{
    type: 'subagent',
    id: 'child-1',
    name: 'Research',
    plan: { steps: [{ step: 'Child work', status: 'in_progress' }] },
  }])
  assert.deepEqual(acpChildSessionUpdateEvents('child-1', undefined, { sessionUpdate: 'plan', entries: [] }), [{
    type: 'subagent', id: 'child-1', plan: null,
  }])
})

test('ACP checklist mapping rejects malformed snapshots and ignores unadvertised multi-plan operations', () => {
  assert.equal(JSON.stringify(acpClientCapabilities()).includes('plan'), false)
  for (const entries of [
    [{ content: 'No priority', status: 'pending' }],
    [{ content: 'Bad priority', priority: 'urgent', status: 'pending' }],
    [{ content: 'Bad status', priority: 'high', status: 'queued' }],
    [{ content: 'Good', priority: 'high', status: 'pending' }, { content: 'Bad', priority: 'low', status: false }],
    Array.from({ length: 101 }, () => ({ content: 'Step', priority: 'low', status: 'pending' })),
  ]) {
    assert.deepEqual(acpUpdateEvents({ sessionUpdate: 'plan', entries }, () => 'unused'), [])
  }
  assert.deepEqual(acpUpdateEvents({ sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'x', entries: [] } }, () => 'unused'), [])
  assert.deepEqual(acpUpdateEvents({ sessionUpdate: 'plan_removed', planId: 'x' }, () => 'unused'), [])
})
