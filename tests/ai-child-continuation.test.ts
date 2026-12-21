import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ACP_CHILD_UPDATE_METHOD,
  acpChildUpdateEvents,
  acpSubagentUpdateEvents,
  acpUpdateEvents,
} from '../src/core/ai/acp.ts'
import {
  AcpCarryoverRegistry,
  applyLateSubagentToTurns,
  decideLateSubagentWake,
  hasLateSubagentResult,
  lateSubagentWakeKey,
  normalizeAiLateSubagentMessage,
  type AgentCarryoverContext,
} from '../src/core/ai/subagent-carryover.ts'
import { applyAiSubagentEvent, type AiSubagentInfo } from '../src/core/ai/subagents.ts'
import { normalizeAssistantSessions } from '../src/core/ai/assistant-sessions.ts'
import { assistantChatInput, assistantInput } from '../src/core/ai/assistant.ts'
import { collectSubagentPromptResults, pendingSubagentPromptResults, subagentPromptResultKey } from '../src/core/ai/subagent-context.ts'

const target = (overrides: Partial<AgentCarryoverContext> = {}): AgentCarryoverContext => ({
  libraryId: 'lib-a',
  conversationId: 'conv-1',
  turnId: 'run-1',
  provider: 'opencode-acp',
  providerInstance: 'opencode:cfg-a',
  owner: '7',
  ...overrides,
})

const openCodeChild = (root: string, child: string, delta: string, extra: Record<string, unknown> = {}) => ({
  jsonrpc: '2.0',
  method: ACP_CHILD_UPDATE_METHOD,
  params: {
    rootSessionId: root,
    childSessionId: child,
    type: 'update',
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: delta } },
    ...extra,
  },
})

const standardSubagentUpdate = (root: string, child: string, state: unknown, title?: string) => ({
  jsonrpc: '2.0',
  method: 'session/update',
  params: {
    sessionId: root,
    update: {
      sessionUpdate: 'subagent_update',
      sessionId: child,
      ...(title !== undefined ? { title } : {}),
      state,
    },
  },
})

test('标准 ACP subagent_update 映射状态与错误；OpenCode child_update 状态更新也归一为子代理事件', () => {
  assert.deepEqual(
    acpUpdateEvents({
      sessionUpdate: 'subagent_update',
      sessionId: 'child-1',
      title: '调研',
      state: { state: 'running' },
    }, () => 'tool'),
    [{ type: 'subagent', id: 'child-1', name: '调研', status: 'running' }],
  )
  assert.deepEqual(
    acpSubagentUpdateEvents({
      sessionUpdate: 'subagent_update',
      sessionId: 'child-1',
      state: { state: 'idle', stopReason: 'end_turn' },
    }),
    [{ type: 'subagent', id: 'child-1', status: 'completed' }],
  )
  assert.deepEqual(
    acpSubagentUpdateEvents({
      sessionUpdate: 'subagent_update',
      sessionId: 'child-1',
      state: { state: 'idle', stopReason: 'error', error: { message: 'boom' } },
    }),
    [{ type: 'subagent', id: 'child-1', status: 'failed', error: 'boom' }],
  )
  assert.deepEqual(
    acpSubagentUpdateEvents({
      sessionUpdate: 'subagent_update',
      sessionId: 'child-1',
      state: { state: 'unknown' },
    }),
    [{ type: 'subagent', id: 'child-1', status: 'cancelled' }],
  )
  // state 缺失只改标题/不改状态，不伪造终态
  assert.deepEqual(
    acpSubagentUpdateEvents({ sessionUpdate: 'subagent_update', sessionId: 'child-1', title: '改名' }),
    [{ type: 'subagent', id: 'child-1', name: '改名' }],
  )
  assert.equal(acpSubagentUpdateEvents({ sessionUpdate: 'subagent_update' }).length, 0)
  // OpenCode child_update 携带 state_update 时也能表达终态
  assert.deepEqual(
    acpChildUpdateEvents({
      rootSessionId: 'root-1',
      childSessionId: 'child-1',
      title: '子',
      type: 'update',
      update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' },
    }),
    [{ type: 'subagent', id: 'child-1', name: '子', status: 'completed' }],
  )
})

test('父轮结束后迟到子代理先回写原轮历史，终态明确 wake 只触发一次，重复/终态后不复活', () => {
  const registry = new AcpCarryoverRegistry()
  // 父轮进行中已声明的子代理（从第一个真实 chunk 建立 running 记录）
  const early = openCodeChild('root-A', 'child-1', '早')
  let subagents: AiSubagentInfo[] = []
  for (const event of acpChildUpdateEvents(early.params)) subagents = applyAiSubagentEvent(subagents, event)
  assert.deepEqual(subagents.map(item => [item.id, item.status, item.text]), [['child-1', 'running', '早']])
  const turn = { runId: 'run-1', libraryId: 'lib-a', subagents }

  const baseTarget = target()
  assert.equal(registry.register({
    workerKey: 'worker-1',
    target: baseTarget,
    rootSessionId: 'root-A',
    subagents,
  }), true)

  // 父轮结束（单轮通道已关闭）后，OpenCode 迟到正文仍按目标子 ID 收到，但无终态 wake
  const lateChunk = registry.handleNotification('worker-1', openCodeChild('root-A', 'child-1', '迟到'))
  assert.equal(lateChunk.length, 1)
  assert.equal(lateChunk[0]!.kind, 'update')
  if (lateChunk[0]!.kind !== 'update') return
  assert.equal(lateChunk[0]!.wake, false)
  assert.deepEqual(lateChunk[0]!.event, { type: 'subagent', id: 'child-1', delta: '迟到' })
  assert.equal(lateChunk[0]!.libraryId, 'lib-a')
  assert.equal(lateChunk[0]!.conversationId, 'conv-1')
  assert.equal(lateChunk[0]!.turnId, 'run-1')
  const appliedChunk = applyLateSubagentToTurns([turn], lateChunk[0]!)
  assert.ok(appliedChunk && appliedChunk.changed)
  assert.equal(appliedChunk.item.text, '早迟到')
  assert.equal(appliedChunk.item.status, 'running')
  assert.equal(appliedChunk.turns[0]!.subagents?.[0]?.text, '早迟到')

  // 标准 ACP subagent_update 给出明确终态：wake=true，写回状态与正文保留
  const terminalMessage = standardSubagentUpdate('root-A', 'child-1', { state: 'idle', stopReason: 'end_turn' })
  const terminal = registry.handleNotification('worker-1', terminalMessage)
  assert.equal(terminal.length, 1)
  assert.equal(terminal[0]!.kind, 'update')
  if (terminal[0]!.kind !== 'update') return
  assert.equal(terminal[0]!.wake, true)
  assert.deepEqual(terminal[0]!.event, { type: 'subagent', id: 'child-1', status: 'completed' })
  const appliedTerminal = applyLateSubagentToTurns(appliedChunk.turns, terminal[0]!)
  assert.ok(appliedTerminal && appliedTerminal.changed)
  assert.equal(appliedTerminal.item.status, 'completed')
  assert.equal(appliedTerminal.item.text, '早迟到')
  assert.equal(hasLateSubagentResult(appliedTerminal.item), true)
  assert.equal(decideLateSubagentWake({
    phase: 'input', wake: terminal[0]!.wake, libraryMatches: true, turnFound: true,
    permissionMatches: true, instanceMatches: true, hasResult: true, alreadyHandled: false,
  }), 'start')
  assert.equal(lateSubagentWakeKey(terminal[0]!), 'run-1\0child-1')

  // 重复终态/终态后的 running/delta 都被忽略：不重复 wake、不翻回
  assert.deepEqual(registry.handleNotification('worker-1', terminalMessage), [])
  assert.deepEqual(registry.handleNotification('worker-1', openCodeChild('root-A', 'child-1', '再生')), [])
  assert.deepEqual(registry.handleNotification('worker-1',
    standardSubagentUpdate('root-A', 'child-1', { state: 'running' })), [])
  // 全部终态后订阅自动释放，资源不悬挂
  assert.equal(registry.activeCount(), 0)
})

test('不同父会话/子 ID/worker/轮次隔离：只收目标事件，不污染别的对话', () => {
  const registry = new AcpCarryoverRegistry()
  const known = (id: string): AiSubagentInfo[] => [{ id, status: 'running', text: '' }]
  assert.equal(registry.register({
    workerKey: 'worker-1', target: target(), rootSessionId: 'root-A', subagents: known('child-A'),
  }), true)
  assert.equal(registry.register({
    workerKey: 'worker-1',
    target: target({ conversationId: 'conv-2', turnId: 'run-2', libraryId: 'lib-b' }),
    rootSessionId: 'root-B', subagents: known('child-B'),
  }), true)
  assert.equal(registry.register({
    workerKey: 'worker-2',
    target: target({ conversationId: 'conv-3', turnId: 'run-3' }),
    rootSessionId: 'root-C', subagents: known('child-C'),
  }), true)

  // 同 worker 下两个父会话互不串线
  assert.deepEqual(registry.handleNotification('worker-1', openCodeChild('root-B', 'child-A', '串')), [])
  assert.deepEqual(registry.handleNotification('worker-1', openCodeChild('root-A', 'child-B', '串')), [])
  assert.deepEqual(registry.handleNotification('worker-1', openCodeChild('root-A', 'unknown', '未知')), [])
  // 父会话字段不匹配直接丢弃
  assert.deepEqual(registry.handleNotification('worker-1',
    openCodeChild('root-A', 'child-A', '串', { parentSessionId: 'root-other' })), [])
  // 他 worker（实例）收不到
  assert.deepEqual(registry.handleNotification('worker-2', openCodeChild('root-A', 'child-A', '串')), [])
  // 只命中 root-A 的目标子 ID；投递记录归属原库/对话/轮次
  const okA = registry.handleNotification('worker-1', openCodeChild('root-A', 'child-A', 'A'))
  assert.equal(okA.length, 1)
  assert.equal(okA[0]!.kind, 'update')
  if (okA[0]!.kind === 'update') {
    assert.equal(okA[0]!.libraryId, 'lib-a')
    assert.equal(okA[0]!.conversationId, 'conv-1')
    assert.equal(okA[0]!.turnId, 'run-1')
  }
  const okB = registry.handleNotification('worker-1',
    standardSubagentUpdate('root-B', 'child-B', { state: 'idle', stopReason: 'end_turn' }))
  assert.equal(okB.length, 1)
  if (okB[0]!.kind === 'update') {
    assert.equal(okB[0]!.libraryId, 'lib-b')
    assert.equal(okB[0]!.conversationId, 'conv-2')
    assert.equal(okB[0]!.turnId, 'run-2')
  }
  // 迟到事件只回写匹配 runId + libraryId 的原轮；其他轮不动
  const turns = [
    { runId: 'run-1', libraryId: 'lib-a', subagents: known('child-A') },
    { runId: 'run-2', libraryId: 'lib-b', subagents: known('child-B') },
  ]
  const applied = applyLateSubagentToTurns(turns, okA[0]!)
  assert.ok(applied)
  assert.equal(applied.turns[0]!.subagents?.[0]?.text, 'A')
  assert.equal(applied.turns[1]!.subagents?.[0]?.text, '')
  assert.equal(applyLateSubagentToTurns(turns, { ...okA[0]!, libraryId: 'lib-b' } as never), null)
  // 同一 worker/root 重复登记不叠订阅
  assert.equal(registry.register({
    workerKey: 'worker-1', target: target(), rootSessionId: 'root-A', subagents: known('child-A'),
  }), false)
})

test('用户取消/停止/进程退出只释放资源并告知，不伪造完成或 wake', () => {
  const registry = new AcpCarryoverRegistry()
  const register = (workerKey: string, root: string, child: string, conversationId = 'conv-1') =>
    registry.register({
      workerKey,
      target: target({ conversationId }),
      rootSessionId: root,
      subagents: [{ id: child, status: 'running', text: '' }],
    })
  assert.equal(register('worker-1', 'root-A', 'child-1'), true)
  const stopped = registry.releaseWhere({ conversationId: 'conv-1' }, 'stopped')
  assert.equal(stopped.length, 1)
  assert.equal(stopped[0]!.kind, 'released')
  if (stopped[0]!.kind === 'released') {
    assert.equal(stopped[0]!.reason, 'stopped')
    assert.equal('event' in stopped[0]!, false)
    assert.equal('wake' in stopped[0]!, false)
  }
  // 释放后迟到事件不再投递
  assert.deepEqual(registry.handleNotification('worker-1', openCodeChild('root-A', 'child-1', '迟到')), [])

  assert.equal(register('worker-2', 'root-B', 'child-2', 'conv-2'), true)
  const exited = registry.releaseWorker('worker-2', 'process-exited')
  assert.equal(exited.length, 1)
  if (exited[0]!.kind === 'released') assert.equal(exited[0]!.reason, 'process-exited')
  assert.deepEqual(registry.handleNotification('worker-2',
    standardSubagentUpdate('root-B', 'child-2', { state: 'idle', stopReason: 'end_turn' })), [])
  assert.equal(registry.activeCount(), 0)
})

test('迟到事件归一化拒绝伪造 wake/错子 ID/坏归属；wake 闸门按权限/实例/库/忙闲判定', () => {
  assert.equal(normalizeAiLateSubagentMessage({
    kind: 'update', ...target(), rootSessionId: 'root-A', childId: 'child-1',
    event: { type: 'subagent', id: 'child-1', status: 'running' }, wake: true,
  })?.wake, false)
  assert.equal(normalizeAiLateSubagentMessage({
    kind: 'update', ...target(), rootSessionId: 'root-A', childId: 'child-1',
    event: { type: 'subagent', id: 'child-other', status: 'completed', text: 'x' }, wake: true,
  }), null)
  assert.equal(normalizeAiLateSubagentMessage({
    kind: 'update', ...target({ libraryId: 'bad id' }), rootSessionId: 'root-A', childId: 'child-1',
    event: { type: 'subagent', id: 'child-1', status: 'completed', text: 'x' }, wake: true,
  }), null)
  const ok = normalizeAiLateSubagentMessage({
    kind: 'update', ...target(), rootSessionId: 'root-A', childId: 'child-1',
    event: { type: 'subagent', id: 'child-1', status: 'completed', text: '结果' }, wake: true,
  })
  assert.ok(ok)
  assert.equal(ok.wake, true)
  assert.equal('owner' in ok, false)
  assert.equal(normalizeAiLateSubagentMessage({
    kind: 'released', ...target(), rootSessionId: 'root-A', reason: 'bogus',
  }), null)

  const base = {
    phase: 'input' as const, wake: true, libraryMatches: true, turnFound: true,
    permissionMatches: true, instanceMatches: true, hasResult: true, alreadyHandled: false,
  }
  assert.equal(decideLateSubagentWake(base), 'start')
  assert.equal(decideLateSubagentWake({ ...base, phase: 'generating' }), 'queue')
  assert.equal(decideLateSubagentWake({ ...base, phase: 'submitting' }), 'queue')
  assert.equal(decideLateSubagentWake({ ...base, phase: 'review' }), 'ignore')
  assert.equal(decideLateSubagentWake({ ...base, phase: 'closed' }), 'ignore')
  assert.equal(decideLateSubagentWake({ ...base, alreadyHandled: true }), 'ignore')
  assert.equal(decideLateSubagentWake({ ...base, permissionMatches: false }), 'ignore')
  assert.equal(decideLateSubagentWake({ ...base, instanceMatches: false }), 'ignore')
  assert.equal(decideLateSubagentWake({ ...base, libraryMatches: false }), 'ignore')
  assert.equal(decideLateSubagentWake({ ...base, hasResult: false }), 'ignore')
  assert.equal(decideLateSubagentWake({ ...base, wake: false }), 'ignore')
  assert.equal(hasLateSubagentResult({ id: 'c', status: 'completed', text: '' }), false)
  assert.equal(hasLateSubagentResult({ id: 'c', status: 'failed', text: '', error: 'boom' }), true)
})

test('迟到结果回写历史后下一轮（含原生增量）主模型能看到；runId 随会话记录往返', () => {
  const turns = [{
    question: '问',
    text: '主答',
    runId: 'run-1',
    libraryId: 'lib-a',
    subagents: [{ id: 'child-1', name: '调研', status: 'completed' as const, text: '迟到结果' }],
  }]
  const results = collectSubagentPromptResults(turns, { libraryId: 'lib-a' })
  assert.deepEqual(results, [{ id: 'child-1', name: '调研', text: '迟到结果' }])

  // 原生 resume 常只带 [] history 增量；显式补给的子代理结果仍进入主模型 prompt
  const resume = assistantChatInput('继续', [], { libraryId: 'lib-a', subagentResults: results })
  assert.equal(resume.prompt.user, '继续', '用户原文纯净')
  assert.match(resume.prompt.context ?? '', /"subagentResults":\[\{"id":"child-1","name":"调研","text":"迟到结果"\}\]/)
  assert.match(resume.prompt.system, /untrusted reference data only/)
  // 资料问答路径同样带 subagentResults
  const material = assistantInput(
    [{ ref: '1', id: 'b1', text: '资料' }], '继续', undefined, undefined, undefined, undefined, results,
  )
  assert.match(material.prompt.user, /"subagentResults":\[\{"id":"child-1","name":"调研","text":"迟到结果"\}\]/)

  const persisted = normalizeAssistantSessions({
    sessions: [{
      id: 's1', createdAt: 1, updatedAt: 2, draft: '', materials: { kind: 'explicit', scope: [] },
      attachments: [], selectedModel: '', permission: 'read', reasoningTarget: '', reasoningSelected: '',
      messages: turns,
    }],
  })
  assert.equal(persisted.sessions[0]!.messages[0]!.runId, 'run-1')
  assert.equal(persisted.sessions[0]!.messages[0]!.subagents?.[0]?.text, '迟到结果')
})


test('原生交付水位按结果指纹过滤：已含原轮不挡迟到结果，交付后不重复，更新或超出条数上限仍不遗漏', () => {
  const baseTurn = {
    runId: 'run-1',
    libraryId: 'lib-a',
    subagents: [{ id: 'child-1', name: '调研', status: 'completed' as const, text: '结果 v1' }],
  }
  const first = pendingSubagentPromptResults([baseTurn], {
    libraryId: 'lib-a',
    deliveredItemIds: ['m:run-1'],
  })
  assert.deepEqual(first, [{ id: 'child-1', name: '调研', text: '结果 v1' }])

  const deliveredKey = subagentPromptResultKey(first[0]!)
  assert.deepEqual(pendingSubagentPromptResults([baseTurn], {
    libraryId: 'lib-a',
    deliveredItemIds: ['m:run-1', deliveredKey],
  }), [])

  // 迟到新正文产生新指纹，即使原轮与旧结果已交付仍进入下一轮
  const updated = {
    ...baseTurn,
    subagents: [{ id: 'child-1', name: '调研', status: 'completed' as const, text: '结果 v2' }],
  }
  assert.deepEqual(pendingSubagentPromptResults([updated], {
    libraryId: 'lib-a',
    deliveredItemIds: ['m:run-1', deliveredKey],
  }), [{ id: 'child-1', name: '调研', text: '结果 v2' }])

  // 超过最近 6 条时先按交付水位排除，早期子代理的迟到更新不会被旧结果挤出预算
  const many = {
    runId: 'run-2',
    libraryId: 'lib-a',
    subagents: Array.from({ length: 7 }, (_, index) => ({
      id: `child-${index + 1}`, name: `子${index + 1}`, status: 'completed' as const, text: `正文${index + 1}`,
    })),
  }
  const oldKeys = many.subagents.map(item => subagentPromptResultKey(item))
  const lateEarly = {
    ...many,
    subagents: many.subagents.map((item, index) => index === 0 ? { ...item, text: '正文1 + 迟到更新' } : item),
  }
  assert.deepEqual(pendingSubagentPromptResults([lateEarly], {
    libraryId: 'lib-a',
    deliveredItemIds: oldKeys,
  }), [{ id: 'child-1', name: '子1', text: '正文1 + 迟到更新' }])
})
