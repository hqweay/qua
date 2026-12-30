import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assistantHandoffItemIds, buildAssistantHandoff, withAssistantContext,
} from '../src/core/ai/assistant-handoff.ts'
import type { AssistantNativeSessionBinding } from '../src/core/ai/native-sessions.ts'
import {
  findNativeSessionBinding, normalizeNativeSessionBindings, upsertNativeSessionBinding,
  withNativeSessionDeliveredItems,
} from '../src/core/ai/native-sessions.ts'
import {
  createAssistantSessionRecord, createAssistantSessionTurnMessage,
  normalizeAssistantSessions, recoverInterruptedAssistantSessions,
} from '../src/core/ai/assistant-sessions.ts'

const turns = [
  { question: 'Q-ONE', text: 'A-ONE', askedAt: 100, answeredAt: 200 },
  { question: 'Q-TWO', text: 'A-TWO', askedAt: 300, answeredAt: 400 },
  { question: 'Q-THREE', text: 'A-THREE', askedAt: 500, answeredAt: 600 },
]

function binding(over: Partial<AssistantNativeSessionBinding> = {}): AssistantNativeSessionBinding {
  return {
    provider: 'acp',
    providerInstance: 'acp:inst-a',
    libraryId: 'lib-1',
    cwd: '/tmp/stable/a',
    nativeId: 'native-a',
    updatedAt: 1,
    ...over,
  }
}

test('交接策略：无原生绑定→整段摘要；已有绑定→只交遗漏增量；水位更新后不重复', () => {
  const full = buildAssistantHandoff({ turns, binding: null })
  assert.equal(full.strategy, 'full_thread_summary')
  assert.equal(full.selectedTurnIndexes.length, 3)
  assert.match(full.context, /Context handoff \(full_thread_summary\)/)
  assert.match(full.context, /Q-ONE/)
  assert.match(full.context, /A-THREE/)
  assert.deepEqual(full.coveredItemIds, assistantHandoffItemIds(turns))

  const keys = assistantHandoffItemIds(turns)
  const firstSeen = binding({ deliveredItemIds: [keys[0]!, keys[1]!] })
  const delta = buildAssistantHandoff({ turns, binding: firstSeen })
  assert.equal(delta.strategy, 'delta_since_target_last_seen')
  assert.deepEqual(delta.selectedTurnIndexes, [1, 2])
  assert.doesNotMatch(delta.context, /Q-ONE|A-ONE/)
  assert.match(delta.context, /Q-TWO/)
  assert.match(delta.context, /A-THREE/)

  const seenAll = withNativeSessionDeliveredItems(firstSeen, keys, 999)
  const none = buildAssistantHandoff({ turns, binding: seenAll })
  assert.equal(none.strategy, 'none')
  assert.equal(none.context, '')
  assert.deepEqual(none.selectedTurnIndexes, [])
  assert.deepEqual(none.coveredItemIds, keys, '水位仍覆盖完整快照')
})

test('交接预算：整项选取新消息，省略项写明数量且仍列入覆盖水位', () => {
  const bigTurns = [
    { question: 'OLD-' + 'x'.repeat(1500), text: 'OLD-A', askedAt: 1, answeredAt: 2 },
    { question: 'OLD-' + 'y'.repeat(1500), text: 'OLD-B', askedAt: 3, answeredAt: 4 },
    { question: 'NEW-Q', text: 'NEW-A', askedAt: 5, answeredAt: 6 },
  ]
  const plan = buildAssistantHandoff({ turns: bigTurns, binding: null, maxBytes: 1000 })
  assert.ok(plan.omittedTurns > 0)
  assert.match(plan.context, /2 conversation turns omitted due to context budget/)
  assert.match(plan.context, /omitted due to context budget/)
  assert.match(plan.context, /NEW-Q/)
  assert.ok(new TextEncoder().encode(plan.context).length <= 1000)
  assert.deepEqual(plan.coveredItemIds, assistantHandoffItemIds(bigTurns))
})

test('交接预算：跳过较新的长轮次后可纳入较旧短轮次，省略提示不猜顺序', () => {
  const turns = [
    { question: 'OLD-Q', text: 'OLD-A', askedAt: 1, answeredAt: 2 },
    { question: 'NEW-' + 'x'.repeat(500), text: 'NEW-A', askedAt: 3, answeredAt: 4 },
  ]
  const plan = buildAssistantHandoff({ turns, binding: null, maxBytes: 512 })
  assert.deepEqual(plan.selectedTurnIndexes, [0], '新长轮次超预算时仍可纳入旧短轮次')
  assert.equal(plan.omittedTurns, 1)
  assert.match(plan.context, /1 conversation turn omitted due to context budget/)
  assert.doesNotMatch(plan.context, /earlier|later/)
  assert.match(plan.context, /OLD-Q/)
  assert.doesNotMatch(plan.context, /NEW-/)
  assert.ok(new TextEncoder().encode(plan.context).length <= 512)
  assert.deepEqual(plan.coveredItemIds, assistantHandoffItemIds(turns))
})

test('交接预算：最终说明挤满预算时不报告未输出的历史轮次', () => {
  const turns = [
    { question: 'OLD-' + 'o'.repeat(260), text: 'OLD-A', askedAt: 1, answeredAt: 2 },
    { question: 'NEW-' + 'n'.repeat(500), text: 'NEW-A', askedAt: 3, answeredAt: 4 },
  ]
  const plan = buildAssistantHandoff({ turns, binding: null, maxBytes: 512 })
  assert.deepEqual(plan.selectedTurnIndexes, [], '最终文案也占预算，超限时不保留虚假的选择')
  assert.equal(plan.omittedTurns, 2)
  assert.match(plan.context, /2 conversation turns omitted due to context budget/)
  assert.doesNotMatch(plan.context, /OLD-|NEW-/)
  assert.ok(new TextEncoder().encode(plan.context).length <= 512)
  assert.deepEqual(plan.coveredItemIds, assistantHandoffItemIds(turns), '覆盖水位继续包含整份候选快照')
})

test('交接预算：小预算按 UTF-8 字节保留可容纳的多字节轮次', () => {
  const turns = [
    { question: '旧'.repeat(25), text: '答', askedAt: 1, answeredAt: 2 },
    { question: '新'.repeat(200), text: '答', askedAt: 3, answeredAt: 4 },
  ]
  const plan = buildAssistantHandoff({ turns, binding: null, maxBytes: 512 })
  assert.deepEqual(plan.selectedTurnIndexes, [0])
  assert.equal(plan.omittedTurns, 1)
  assert.match(plan.context, /1 conversation turn omitted due to context budget/)
  assert.match(plan.context, /旧/)
  assert.doesNotMatch(plan.context, /新/)
  assert.ok(new TextEncoder().encode(plan.context).length <= 512)
  assert.deepEqual(plan.coveredItemIds, assistantHandoffItemIds(turns))
})

test('独立上下文交接：上下文不拼进用户原文，空上下文不改写', () => {
  const prompt = { system: 'S', user: 'hi' }
  assert.equal(withAssistantContext(prompt, ''), prompt)
  const wrapped = withAssistantContext(prompt, 'Context handoff (delta): old')
  assert.equal(wrapped.system, 'S')
  assert.equal(wrapped.user, 'hi')
  assert.equal(wrapped.context, 'Context handoff (delta): old')
  const appended = withAssistantContext(wrapped, 'more')
  assert.equal(appended.user, 'hi')
  assert.equal(appended.context, 'Context handoff (delta): old\n\nmore')
})

test('原生绑定按库/实例/工作目录隔离，并保存/归一交付水位', () => {
  const a = binding({ deliveredItemIds: ['u:1:aa', 'a:2:bb'] })
  const list = upsertNativeSessionBinding([], a)
  assert.equal(list.length, 1)
  assert.deepEqual(findNativeSessionBinding(list, {
    provider: 'acp', providerInstance: 'acp:inst-a', libraryId: 'lib-1', cwd: '/tmp/stable/a',
  })?.deliveredItemIds, ['u:1:aa', 'a:2:bb'])
  assert.equal(findNativeSessionBinding(list, {
    provider: 'acp', providerInstance: 'acp:inst-a', libraryId: 'lib-2',
  }), null, '不同库不得命中同一绑定')
  assert.equal(findNativeSessionBinding(list, {
    provider: 'acp', providerInstance: 'acp:inst-b', libraryId: 'lib-1',
  }), null, '不同实例即使同命令也不命中')
  assert.equal(findNativeSessionBinding(list, {
    provider: 'acp', providerInstance: 'acp:inst-a', libraryId: 'lib-1', cwd: '/tmp/stable/other',
  }), null, '工作目录不同不复用')

  const updated = withNativeSessionDeliveredItems(a, ['a:2:bb', 'u:3:cc'], 50)
  assert.deepEqual(updated.deliveredItemIds, ['u:1:aa', 'a:2:bb', 'u:3:cc'])
  assert.equal(updated.updatedAt, 50)
  const normalized = normalizeNativeSessionBindings([{ ...updated, deliveredItemIds: [...updated.deliveredItemIds!, 'bad key with space'] }])
  assert.deepEqual(normalized[0]!.deliveredItemIds, ['u:1:aa', 'a:2:bb', 'u:3:cc'])
})


test('交接拒绝跨库与中断轮次，不把未知中断内容或他库历史带入上下文', () => {
  const mixed = [
    { question: 'Q-A', text: 'A-A', askedAt: 1, answeredAt: 2, libraryId: 'lib-1' },
    { question: 'Q-OTHER', text: 'A-OTHER', askedAt: 3, answeredAt: 4, libraryId: 'lib-2' },
    { question: 'Q-UNKNOWN', text: '', askedAt: 5, interrupted: true as const },
    { question: 'Q-MISSING-LIB', text: 'A-MISSING', askedAt: 6, answeredAt: 7 },
  ]
  const plan = buildAssistantHandoff({ turns: mixed, binding: null, libraryId: 'lib-1' })
  assert.equal(plan.strategy, 'full_thread_summary')
  assert.deepEqual(plan.selectedTurnIndexes, [0])
  assert.match(plan.context, /Q-A/)
  assert.doesNotMatch(plan.context, /Q-OTHER|Q-UNKNOWN|Q-MISSING-LIB/)
  assert.deepEqual(plan.coveredItemIds, assistantHandoffItemIds(mixed, 'lib-1'))
})


test('真实创建入口：无子代理聊天/工具编辑轮次落盘恢复保留发送时原库 ID，重开切换仍交接', () => {
  const chatTurn = createAssistantSessionTurnMessage({
    question: '普通聊天问题',
    text: '普通聊天回答',
    sources: [],
    askedAt: 100,
    answeredAt: 200,
    libraryId: 'lib-send',
  })
  const editTurn = createAssistantSessionTurnMessage({
    question: '把这条挂上标签',
    text: '已更新标签',
    sources: [],
    askedAt: 300,
    answeredAt: 400,
    libraryId: 'lib-send',
  })
  assert.equal(chatTurn.libraryId, 'lib-send', '普通聊天轮次创建即带发送时库 ID')
  assert.equal(editTurn.libraryId, 'lib-send', '工具编辑轮次创建即带发送时库 ID')

  const base = createAssistantSessionRecord({ id: 's-real', materials: { kind: 'explicit', scope: [] }, now: 1 })
  const saved = normalizeAssistantSessions({
    activeId: 's-real',
    sessions: [{ ...base, messages: [chatTurn, editTurn] }],
  })
  const reopened = saved.sessions[0]!.messages
  assert.deepEqual(reopened.map(message => message.libraryId), ['lib-send', 'lib-send'], '落盘重开后仍带原库 ID')
  const sameLib = buildAssistantHandoff({ turns: reopened, binding: null, libraryId: 'lib-send' })
  assert.deepEqual(sameLib.selectedTurnIndexes, [0, 1], '同库重开切换仍交接')
  assert.match(sameLib.context, /普通聊天问题/)
  assert.match(sameLib.context, /已更新标签/)
  const otherLib = buildAssistantHandoff({ turns: reopened, binding: null, libraryId: 'lib-other' })
  assert.deepEqual(otherLib.selectedTurnIndexes, [], '跨库不交接')

  const pendingState = normalizeAssistantSessions({
    activeId: 's-pending',
    sessions: [{
      ...base,
      id: 's-pending',
      pendingRun: {
        runId: 'run-send', question: '发送时问题', askedAt: 500, accepted: true,
        libraryId: 'lib-send', targetKey: 'k', provider: 'acp', providerInstance: 'acp:inst',
      },
    }, {
      ...base,
      id: 's-old-pending',
      pendingRun: { runId: 'run-old', question: '旧在途问题', askedAt: 600, accepted: true },
    }],
  })
  const recovered = recoverInterruptedAssistantSessions(pendingState).state
  const recoveredMessage = recovered.sessions.find(session => session.id === 's-pending')!.messages[0]!
  assert.equal(recoveredMessage.libraryId, 'lib-send', '重启恢复的中断消息沿用发送时原库 ID')
  assert.equal(recoveredMessage.interrupted, true)
  assert.equal(buildAssistantHandoff({ turns: [recoveredMessage], binding: null, libraryId: 'lib-send' }).selectedTurnIndexes.length, 0, '中断恢复轮次不进入交接上下文')
  const oldRecovered = recovered.sessions.find(session => session.id === 's-old-pending')!.messages[0]!
  assert.equal('libraryId' in oldRecovered, false, '旧 pendingRun 缺库归属不推断、不冒充同库')
  assert.equal(buildAssistantHandoff({ turns: [oldRecovered], binding: null, libraryId: 'lib-send' }).selectedTurnIndexes.length, 0)

  const oldSaved = normalizeAssistantSessions({
    activeId: 's-old',
    sessions: [{ ...base, id: 's-old', messages: [{ question: '旧问题', text: '旧回答', sources: [] }] }],
  }).sessions[0]!.messages[0]!
  assert.equal('libraryId' in oldSaved, false, '旧消息不按当前库推断归属')
  assert.equal(buildAssistantHandoff({ turns: [oldSaved], binding: null, libraryId: 'lib-send' }).selectedTurnIndexes.length, 0)
})
