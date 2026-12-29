import { test } from 'node:test'
import assert from 'node:assert/strict'
import { acpPermissionAllowOption } from '../src/core/ai/acp.ts'
import { acpPermissionTitle, askAcpPermission, createAcpPermissions } from '../src/core/ai/acp-permission.ts'
import type { AiQuestionOutcome, AiQuestionRequest } from '../src/core/ai/question.ts'
import { t } from '../src/core/infra/msg.ts'

test('ACP permission option selection only returns one unambiguous allow_once id', () => {
  assert.equal(acpPermissionAllowOption({ options: [
    { optionId: 'deny', kind: 'reject_once' },
    { optionId: 'allow-once', kind: 'allow_once' },
    { optionId: 'always', kind: 'allow_always' },
  ] }), 'allow-once')
  assert.equal(acpPermissionAllowOption({ options: [{ optionId: 'always', kind: 'allow_always' }] }), null)
  assert.equal(acpPermissionAllowOption({ options: [{ optionId: 'approve', name: 'Allow' }] }), null)
  assert.equal(acpPermissionAllowOption({ options: [
    { optionId: 'one', kind: 'allow_once' }, { optionId: 'two', kind: 'allow_once' },
  ] }), null)
  assert.equal(acpPermissionAllowOption({ options: [
    { optionId: 'same', kind: 'reject_once' }, { optionId: 'same', kind: 'allow_once' },
  ] }), null)
})

test('ACP permission title accepts both protocol shapes and rejects unsafe display text whole', () => {
  assert.equal(acpPermissionTitle({ toolCall: { title: ' read_file  ' } }), 'read_file')
  assert.equal(acpPermissionTitle({ title: 'run tests' }), 'run tests')
  assert.equal(acpPermissionTitle({ toolCall: { title: 'line one\nline two' } }), null)
  assert.equal(acpPermissionTitle({ title: 'x'.repeat(201) }), null)
  assert.equal(acpPermissionTitle({ toolCall: {} }), null)
  assert.equal(acpPermissionTitle(null), null)
})

test('ACP permission asks a single deny or allow once question and accepts only that exact choice', async () => {
  let request: AiQuestionRequest | undefined
  const ask = async (value: AiQuestionRequest): Promise<AiQuestionOutcome> => {
    request = value
    return { status: 'answered', answers: [{ index: 0, selected: [t('ui.ai.acp.permission.allow')], custom: '' }] }
  }
  assert.equal(await askAcpPermission('Local Agent', 'read_file', ask), true)
  assert.deepEqual(request, {
    questions: [{
      header: t('ui.ai.acp.permission.header'),
      question: t('ui.ai.acp.permission.question', { agent: 'Local Agent', title: 'read_file' }),
      options: [
        { label: t('ui.ai.acp.permission.deny') },
        { label: t('ui.ai.acp.permission.allow') },
      ],
      multiple: false,
      custom: false,
    }],
  })
})

test('ACP permission fails closed for cancel, malformed choices, errors, and unsafe input', async () => {
  const allow = t('ui.ai.acp.permission.allow')
  const outcomes: AiQuestionOutcome[] = [
    { status: 'cancelled', reason: 'cancelled' },
    { status: 'unavailable', message: 'no interaction' },
    { status: 'answered', answers: [{ index: 0, selected: [t('ui.ai.acp.permission.deny')], custom: '' }] },
    { status: 'answered', answers: [{ index: 0, selected: [allow, t('ui.ai.acp.permission.deny')], custom: '' }] },
    { status: 'answered', answers: [{ index: 0, selected: [allow], custom: 'extra' }] },
    { status: 'answered', answers: [{ index: 1, selected: [allow], custom: '' }] },
  ]
  for (const outcome of outcomes) {
    assert.equal(await askAcpPermission('Local Agent', 'read_file', async () => outcome), false)
  }
  assert.equal(await askAcpPermission('Local Agent', 'x'.repeat(201), async () => {
    throw new Error('must not ask')
  }), false)
  assert.equal(await askAcpPermission('Local\nAgent', 'read_file', async () => {
    throw new Error('must not ask')
  }), false)
  assert.equal(await askAcpPermission('Local Agent', 'read_file', async () => {
    throw new Error('question host failed')
  }), false)
})

test('ACP permission dispatcher answers only owned, valid requests and cancels mismatched requests', () => {
  const sent: unknown[] = []
  const permissions = createAcpPermissions(async () => true, (message) => sent.push(message))
  const valid = { toolCall: { title: 'read_file' }, options: [{ optionId: 'once', kind: 'allow_once' }] }
  permissions.request(1, valid, false)
  permissions.request(2, { toolCall: { title: 'bad\ntitle' }, options: [{ optionId: 'once', kind: 'allow_once' }] }, true)
  permissions.request(3, { toolCall: { title: 'read_file' }, options: [{ optionId: 'always', kind: 'allow_always' }] }, true)
  const noAsk = createAcpPermissions(undefined, (message) => sent.push(message))
  noAsk.request(4, valid, true)
  assert.deepEqual(sent, [1, 2, 3, 4].map((id) => ({
    jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } },
  })))
})

test('ACP permission dispatcher cancellation aborts once and ignores late answers and unknown ids', async () => {
  const sent: unknown[] = []
  let resolve!: (allowed: boolean) => void
  let signal: AbortSignal | undefined
  const permissions = createAcpPermissions((_title, requestSignal) => {
    signal = requestSignal
    return new Promise<boolean>((done) => { resolve = done })
  }, (message) => sent.push(message))
  const raw = { title: 'apply_patch', options: [{ optionId: 'once', kind: 'allow_once' }] }
  permissions.request('same-id', raw, true)
  permissions.request('same-id', raw, true)
  assert.equal(signal?.aborted, false)
  permissions.cancel(17)
  permissions.cancel('same-id')
  assert.equal(signal?.aborted, true)
  resolve(true)
  await Promise.resolve()
  permissions.cancel('same-id')
  assert.deepEqual(sent, [{ jsonrpc: '2.0', id: 'same-id', result: { outcome: { outcome: 'cancelled' } } }])
})

test('ACP permission dispatcher dispose cancels all in-flight prompts and suppresses late consent', async () => {
  const sent: unknown[] = []
  const resolves: ((allowed: boolean) => void)[] = []
  const signals: AbortSignal[] = []
  const permissions = createAcpPermissions((_title, signal) => {
    signals.push(signal)
    return new Promise<boolean>((resolve) => resolves.push(resolve))
  }, (message) => sent.push(message))
  const raw = { title: 'write_file', options: [{ optionId: 'once', kind: 'allow_once' }] }
  permissions.request(1, raw, true)
  permissions.request(2, raw, true)
  permissions.dispose()
  permissions.dispose()
  assert.deepEqual(signals.map((signal) => signal.aborted), [true, true])
  resolves.forEach((resolve) => resolve(true))
  await Promise.resolve()
  permissions.request(3, raw, true)
  assert.deepEqual(sent, [1, 2].map((id) => ({
    jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } },
  })))
})

test('ACP permission dispatcher bounds concurrent prompts and uses each request id independently', () => {
  const sent: unknown[] = []
  const pending: ((allowed: boolean) => void)[] = []
  const permissions = createAcpPermissions(() => new Promise<boolean>((resolve) => pending.push(resolve)), (message) => sent.push(message))
  const raw = { title: 'command', options: [{ optionId: 'once', kind: 'allow_once' }] }
  for (let id = 0; id < 16; id++) permissions.request(id, raw, true)
  permissions.request(16, raw, true)
  assert.equal(pending.length, 16)
  assert.deepEqual(sent, [{ jsonrpc: '2.0', id: 16, result: { outcome: { outcome: 'cancelled' } } }])
  permissions.dispose()
  assert.equal(sent.length, 17)
})
