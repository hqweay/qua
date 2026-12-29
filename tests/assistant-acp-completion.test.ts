import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assistantCandidateRows } from '../src/app/retrieval/assistant-rows.ts'
import { assistantPickAction, assistantTriggerAt } from '../src/ui/overlay/assistant-completion-logic.ts'
import { t } from '../src/core/infra/msg.ts'
import type { AcpCommand } from '../src/core/ai/acp-commands.ts'
import type { AgentSkill } from '../src/core/ai/skills.ts'

const localPlan: AgentSkill = {
  id: 'builtin/plan',
  kind: 'builtin',
  source: 'builtin',
  name: 'plan',
  description: 'Make an editable plan',
  enabled: true,
  declaredEnabled: true,
}

const commands: readonly AcpCommand[] = [
  { name: 'plan', description: 'Use provider planning', hint: 'goal and constraints' },
  { name: 'open', description: 'Open a remote task' },
]

const deps = { forest: () => [], skills: () => [localPlan] }

test('ACP slash rows use the reserved prefix while local /plan stays independently selectable', () => {
  const rows = assistantCandidateRows('/', 'plan', deps, commands)
  const local = rows.find((row) => row.id === 'assistant/skill/builtin/plan')!
  const native = rows.find((row) => row.id === 'assistant/acp-command/plan')!
  assert.equal(local.slash, 'plan')
  assert.equal(native.label, '/plan')
  assert.equal(native.slash, 'acp:plan')
  assert.equal(native.description, 'Use provider planning')
  assert.equal(native.hint, 'goal and constraints')
  assert.equal(native.badge, t('ui.ai.acp.commands.badge'))

  const trigger = assistantTriggerAt('/pl', 3)!
  assert.deepEqual(assistantPickAction(trigger, native), {
    kind: 'complete-skill',
    replacement: '/acp:plan ',
  })
  assert.equal(assistantTriggerAt('text /pl', 8)?.from, 5)
})

test('an exact native name stays beside its notebook counterpart even with many provider descriptions', () => {
  const remote = Array.from({ length: 24 }, (_, index): AgentSkill => ({
    ...localPlan, id: 'codex:' + index, kind: 'file', source: 'codex', name: 'helper' + index, description: 'planning notes',
  }))
  const populated = { ...deps, skills: () => [localPlan, ...remote] }
  for (const query of ['', 'pla', 'plan']) {
    const rows = assistantCandidateRows('/', query, populated, commands)
    assert.deepEqual(rows.slice(0, 2).map(row => row.slash), ['plan', 'acp:plan'])
  }
})

test('ACP commands filter by native token, name, description, or hint and only join slash rows', () => {
  assert.deepEqual(
    assistantCandidateRows('/', '/acp:op', deps, commands).map((row) => row.id),
    ['assistant/acp-command/open'],
  )
  assert.deepEqual(
    assistantCandidateRows('/', 'provider planning', deps, commands).map((row) => row.id),
    ['assistant/acp-command/plan'],
  )
  assert.deepEqual(
    assistantCandidateRows('/', 'goal constraints', deps, commands).map((row) => row.id),
    ['assistant/acp-command/plan'],
  )
  assert.deepEqual(assistantCandidateRows('@', 'plan', deps, commands), [])
  assert.equal(assistantCandidateRows('/', 'acp:open', deps).some((row) => row.id.startsWith('assistant/acp-command/')), false)
})
