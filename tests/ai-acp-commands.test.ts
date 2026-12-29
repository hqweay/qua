import assert from 'node:assert/strict'
import { test } from 'node:test'
import { acpCommandInvocation, normalizeAcpCommands, parseAcpCommands } from '../src/core/ai/acp-commands.ts'
import { assistantChatInput, assistantIntent } from '../src/core/ai/assistant.ts'
import { matchSlashSkillTokens, selectedSlashSkills } from '../src/core/ai/skill-slash.ts'

test('ACP distinguishes v1 entries, typed v2 commands and plain metadata, including an explicit clear', () => {
  const v1 = { name: 'notes:整理', description: 'Review\nnotes', input: { hint: 'topic' } }
  const v2 = { ...v1, type: 'command', input: { type: 'text', hint: 'topic' } }
  const expected = [{ name: v1.name, description: 'Review notes', hint: 'topic' }]
  assert.deepEqual(parseAcpCommands([v1], 1), expected)
  assert.deepEqual(parseAcpCommands([v2, { ...v2, description: 'do not duplicate' }], 2), expected)
  assert.deepEqual(parseAcpCommands([v1, { ...v2, type: 'extension' }, { ...v2, input: { type: 'uri' } }], 2), [])
  assert.deepEqual(normalizeAcpCommands(expected), expected)
  assert.deepEqual(parseAcpCommands([], 2), [])
  assert.equal(parseAcpCommands(undefined, 1), null)
  assert.equal(parseAcpCommands(Array.from({ length: 257 }, () => v2), 2), null)
})

test('command names cannot contain a path, a space, markup or direction controls', () => {
  const invalid = ['', 'a'.repeat(65), '/plan', 'a/b', 'plan other', 'a\u202eb', 'x\n', '<img>', 'x\targs']
  for (const name of invalid) {
    assert.deepEqual(normalizeAcpCommands([{ name, description: 'unsuitable' }]), [])
    if (!/\s/.test(name)) assert.equal(acpCommandInvocation('/acp:' + name), null)
  }
  const snapshot = normalizeAcpCommands([{ name: 'scan', description: 'a'.repeat(700), hint: 'x'.repeat(350) }])
  assert.equal(snapshot?.[0]?.description.length, 320)
  assert.equal(snapshot?.[0]?.hint?.length, 160)
  assert.equal(acpCommandInvocation('mention /acp:plan'), null)
  assert.equal(acpCommandInvocation('/plan'), null)
  assert.deepEqual(acpCommandInvocation('/acp:notes:整理 核对 A  B\n第二行'), {
    name: 'notes:整理', text: '/notes:整理 核对 A  B\n第二行',
  })
})

test('a provider command does not select a local skill, become a batch edit, or mix note data into its command line', () => {
  const skills = ['plan', 'acp', 'acp:plan'].map(name => ({ name, id: 'local:' + name, enabled: true }))
  const question = '/acp:plan 请给这些笔记批量打上 #整理 标签，比较 /plan'
  assert.equal(assistantIntent(question), 'qa')
  assert.deepEqual(matchSlashSkillTokens(question, skills), [])
  assert.deepEqual(selectedSlashSkills(question, skills), [])
  assert.equal(selectedSlashSkills('/plan', skills)[0]?.name, 'plan')
  const { prompt } = assistantChatInput(question, [], {
    notes: [{ name: '甲', text: '原始内容' }], tools: { scope: 'read' },
  })
  assert.equal(prompt.user, question)
  assert.match(prompt.context ?? '', /原始内容/)
  assert.doesNotMatch(prompt.system, /原始内容/)
})
