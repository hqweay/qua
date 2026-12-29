import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyAiStreamEvent,
  createAssistantStreamState,
  normalizeAiStreamEvent,
  sanitizeAiStreamEventForIpc,
} from '../src/core/ai/stream.ts'

test('ACP command snapshots normalize and preserve an explicit empty replacement', () => {
  assert.deepEqual(normalizeAiStreamEvent({
    type: 'acp-commands',
    commands: [{ name: 'run', description: 'Run a task', hint: 'Optional prompt' }],
  }), {
    type: 'acp-commands',
    commands: [{ name: 'run', description: 'Run a task', hint: 'Optional prompt' }],
  })
  assert.deepEqual(normalizeAiStreamEvent({ type: 'acp-commands', commands: [] }), {
    type: 'acp-commands', commands: [],
  })
  assert.equal(normalizeAiStreamEvent({ type: 'acp-commands', commands: 'run' }), null)
})

test('ACP command IPC redacts descriptions and hints but drops commands whose names would change', () => {
  const normalized = normalizeAiStreamEvent({
    type: 'acp-commands',
    commands: [
      { name: 'run', description: 'private description', hint: 'private hint' },
      { name: 'secret-command', description: 'private command' },
    ],
  })
  assert.ok(normalized?.type === 'acp-commands')
  if (normalized?.type !== 'acp-commands') return
  const sent = sanitizeAiStreamEventForIpc(normalized, value =>
    value === 'secret-command' ? 'hidden-command' : value.replace('private', '[hidden]'))
  assert.deepEqual(sent, {
    type: 'acp-commands',
    commands: [{ name: 'run', description: '[hidden] description', hint: '[hidden] hint' }],
  })
  const empty = sanitizeAiStreamEventForIpc({ type: 'acp-commands', commands: [] }, value => value)
  assert.deepEqual(empty, { type: 'acp-commands', commands: [] })
})

test('ACP command metadata leaves answer, reasoning, plan, tools, subagents, notice, and lastKind untouched', () => {
  let state = createAssistantStreamState()
  state = applyAiStreamEvent(state, { type: 'text', delta: 'answer' })
  state = applyAiStreamEvent(state, { type: 'reasoning', delta: 'thinking' })
  state = applyAiStreamEvent(state, { type: 'plan', plan: { steps: [{ step: 'inspect', status: 'in_progress' }] } })
  state = applyAiStreamEvent(state, { type: 'tool', id: 'tool-1', name: 'lookup', status: 'running' })
  state = applyAiStreamEvent(state, { type: 'subagent', id: 'child-1', status: 'running', delta: 'working' })
  state = applyAiStreamEvent(state, { type: 'status', state: 'reconnecting' })
  const before = state

  const withCommands = applyAiStreamEvent(state, {
    type: 'acp-commands',
    commands: [{ name: 'run', description: 'Run task' }],
  })
  assert.strictEqual(withCommands, before)
  const clearedCommands = applyAiStreamEvent(state, { type: 'acp-commands', commands: [] })
  assert.strictEqual(clearedCommands, before, 'empty command snapshots are metadata, not assistant state')
})
