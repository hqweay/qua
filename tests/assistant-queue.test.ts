import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ASSISTANT_STEER_PARTIAL_MAX, ASSISTANT_STEER_TEXT_MAX, assistantComposerKeyAction,
  assistantQueueAfterOutcome, assistantQueueArm, assistantQueueCancelConfirming, assistantQueueEnqueue,
  assistantQueueMarkConfirming, assistantQueueReadyHead, assistantQueueRemove, assistantQueueRestoreFront,
  assistantQueueTake, assistantQueueUpdate, assistantSteerPayload, assistantSteerTurnText, assistantTurnQuotes,
  buildAssistantSteeredChatInput, cloneAssistantQueueItem, cloneAssistantSteers, createAssistantQueue,
  normalizeAssistantSteers, withAssistantSteerPrompt, type AssistantQueueItem, type AssistantSteerRecord,
} from '../src/core/ai/assistant-queue.ts'
import { assistantChatInput, assistantInput } from '../src/core/ai/assistant.ts'
import { BatchIssue } from '../src/core/ai/batch.ts'
import { normalizeAssistantSessions, createAssistantSessionRecord } from '../src/core/ai/assistant-sessions.ts'
import { assistantCompletionKey } from '../src/ui/overlay/assistant-completion-logic.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

const item = (id: string, text = '消息 ' + id, quotes?: { id: string; text: string }[]): AssistantQueueItem => ({
  id, text, ...(quotes ? { quotes } : {}),
})

test('键位分类：空闲 Enter/Ctrl+Enter 发送，生成中 Enter=引导 Ctrl/Meta+Enter=队列，换行/IME/重复键不误触', () => {
  assert.equal(assistantComposerKeyAction({ key: 'Enter' }), 'send')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', busy: true }), 'steer')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', ctrlKey: true }), 'send')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', metaKey: true }), 'send')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', ctrlKey: true, busy: true }), 'queue')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', metaKey: true, busy: true }), 'queue')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', shiftKey: true, busy: true }), 'pass', 'Shift+Enter 始终留给换行')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', shiftKey: true, repeat: true, busy: true }), 'pass')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', ctrlKey: true, shiftKey: true, busy: true }), 'pass')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', altKey: true, busy: true }), 'pass')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', isComposing: true, busy: true }), 'pass')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', keyCode: 229, busy: true }), 'pass')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', repeat: true, busy: true }), 'ignore')
  assert.equal(assistantComposerKeyAction({ key: 'Enter', repeat: true, ctrlKey: true, busy: true }), 'ignore')
  assert.equal(assistantComposerKeyAction({ key: 'a', ctrlKey: true, busy: true }), 'pass')
  assert.equal(assistantComposerKeyAction({ key: 'Tab', busy: true }), 'pass')
})

test('补全菜单优先：Enter/Tab 与 Ctrl/Meta+Enter 都选候选，不误发也不误入队', () => {
  assert.equal(assistantCompletionKey({ key: 'Enter' }), 'pick')
  assert.equal(assistantCompletionKey({ key: 'Tab' }), 'tab-next')
  assert.equal(assistantCompletionKey({ key: 'Tab', shiftKey: true }), 'tab-prev')
  assert.equal(assistantCompletionKey({ key: 'Enter', ctrlKey: true }), 'pick')
  assert.equal(assistantCompletionKey({ key: 'Enter', metaKey: true }), 'pick')
  assert.equal(assistantCompletionKey({ key: 'Enter', shiftKey: true, ctrlKey: true }), 'pass')
  assert.equal(assistantCompletionKey({ key: 'Enter', isComposing: true, ctrlKey: true }), 'ignore')
  assert.equal(assistantCompletionKey({ key: 'Enter', keyCode: 229, ctrlKey: true }), 'ignore')
  const completion = read('src/ui/overlay/assistant-completion.ts')
  assert.match(completion, /document\.addEventListener\('keydown', onKeydown, true\)/, '补全监听在捕获阶段先消费 Enter/Tab')
  assert.match(completion, /if \(action === 'ignore' \|\| action === 'pass'\) return[\s\S]*?e\.preventDefault\(\)[\s\S]*?e\.stopImmediatePropagation\(\)/, '候选路由消费事件，不落到 textarea 发送处理器')
})

test('队列 FIFO/暂停/恢复/确认：停止后 readyHead 为空，继续或逐条操作才推进；确认中不出队', () => {
  let state = createAssistantQueue()
  state = assistantQueueEnqueue(state, item('a'))
  state = assistantQueueEnqueue(state, item('b'))
  state = assistantQueueEnqueue(state, item('a'))
  assert.deepEqual(state.items.map(x => x.id), ['a', 'b'], '追加到队尾且重复 id 不入队')
  assert.equal(assistantQueueReadyHead(state)?.id, 'a')

  const stopped = assistantQueueAfterOutcome(state, { kind: 'stopped' })
  assert.equal(stopped.status, 'paused')
  assert.equal(stopped.pause, 'stopped')
  assert.equal(assistantQueueReadyHead(stopped), undefined, '停止后不自动发射队首')
  assert.deepEqual(stopped.items.map(x => x.id), ['a', 'b'], '停止保留全部条目')
  assert.equal(assistantQueueReadyHead(assistantQueueAfterOutcome(state, { kind: 'failed' })), undefined)
  assert.equal(assistantQueueReadyHead(assistantQueueAfterOutcome(state, { kind: 'cancelled' })), undefined)
  assert.equal(assistantQueueReadyHead(assistantQueueAfterOutcome(state, { kind: 'review' })), undefined)
  assert.equal(assistantQueueAfterOutcome(state, { kind: 'success' }).status, 'armed', '成功不主动暂停')
  assert.equal(assistantQueueReadyHead(assistantQueueAfterOutcome(stopped, { kind: 'success' })), undefined, '成功也不替暂停态自动发射')

  const armed = assistantQueueArm(stopped)
  assert.equal(assistantQueueReadyHead(armed)?.id, 'a')
  const taken = assistantQueueTake(armed, 'a')
  assert.equal(taken.item?.id, 'a')
  assert.deepEqual(taken.state.items.map(x => x.id), ['b'])
  assert.equal(taken.state.status, 'armed')
  const takenAgain = assistantQueueTake(taken.state)
  assert.equal(takenAgain.item?.id, 'b')
  assert.deepEqual(takenAgain.state.items, [])
  assert.equal(takenAgain.state.status, 'armed')
})

test('队列确认与失败恢复：附件确认中保留队首，取消/失败回到暂停；运行时失败放回队首不丢失', () => {
  let state = createAssistantQueue()
  state = assistantQueueEnqueue(state, item('a', '附件问题', [{ id: 'q', text: '引用' }]))
  state = assistantQueueEnqueue(state, item('b'))
  const confirming = assistantQueueMarkConfirming(state, 'a')
  assert.equal(confirming.status, 'paused')
  assert.equal(confirming.pause, 'confirm')
  assert.equal(confirming.confirming, 'a')
  assert.equal(assistantQueueReadyHead(confirming), undefined, '等待确认的条目不算可自动发射')
  const cancelled = assistantQueueCancelConfirming(confirming, 'cancelled')
  assert.equal(cancelled.status, 'paused')
  assert.equal(cancelled.pause, 'cancelled')
  assert.equal(cancelled.confirming, undefined)
  assert.deepEqual(cancelled.items.map(x => x.id), ['a', 'b'], '取消确认保留条目')

  const withConfirmingEnqueue = assistantQueueEnqueue(confirming, item('c'))
  assert.equal(withConfirmingEnqueue.confirming, 'a', '等待确认时追加新条目不会抹掉确认')
  assert.equal(withConfirmingEnqueue.status, 'paused')

  const removed = assistantQueueRemove(confirming, 'a')
  assert.equal(removed.confirming, undefined)
  assert.equal(removed.status, 'paused')
  assert.deepEqual(removed.items.map(x => x.id), ['b'])

  const failed = assistantQueueRestoreFront(assistantQueueTake(confirming, 'a').state, item('a', '附件问题', [{ id: 'q', text: '引用' }]), 'failed')
  assert.equal(failed.status, 'paused')
  assert.equal(failed.pause, 'failed')
  assert.deepEqual(failed.items.map(x => x.id), ['a', 'b'], '失败条目回到队首并保留顺序')
  assert.deepEqual(failed.items[0]?.quotes, [{ id: 'q', text: '引用' }], '条目引用快照随恢复保留')

  const updated = assistantQueueUpdate(failed, 'b', '  修改后  ')
  assert.equal(updated.items.find(x => x.id === 'b')?.text, '修改后')
  assert.equal(assistantQueueUpdate(updated, 'b', '   '), updated, '空白文本不覆盖队列条目')
  const duplicateRestore = assistantQueueRestoreFront(failed, item('a', '新文本'), 'stopped')
  assert.deepEqual(duplicateRestore.items.map(x => x.id), ['a', 'b'], '重复恢复不产生双条')
  assert.equal(duplicateRestore.items[0]?.text, '新文本')
})

test('跨会话隔离：每个 runtime 持有独立的队列状态，操作互不影响且不写进会话记录', () => {
  let a = createAssistantQueue()
  let b = createAssistantQueue()
  a = assistantQueueEnqueue(a, item('a1'))
  a = assistantQueueAfterOutcome(a, { kind: 'stopped' })
  b = assistantQueueEnqueue(b, item('b1'))
  assert.deepEqual(a.items.map(x => x.id), ['a1'])
  assert.deepEqual(b.items.map(x => x.id), ['b1'])
  assert.equal(a.status, 'paused')
  assert.equal(b.status, 'armed')
  const taken = assistantQueueTake(a, 'a1')
  assert.deepEqual(a.items.map(x => x.id), ['a1'])
  assert.deepEqual(taken.state.items, [])
  assert.deepEqual(b.items.map(x => x.id), ['b1'])
  assert.equal(b.status, 'armed')

  const wiring = read('src/app/wiring/ai-batch.ts')
  assert.match(wiring, /let queue: AssistantQueueState = createAssistantQueue\(\)/, '队列状态创建在 createRuntime 闭包内')
  assert.doesNotMatch(wiring, /^(?:let|const|var) queue\b/m, '队列不是模块级共享状态')
  assert.match(wiring, /queue: \(\) => queueSnapshot\(\),/, 'runtime 暴露只读快照')
  assert.match(wiring, /queue: \(\) => activeRuntime\(\)\?\.queue\(\) \?\? createAssistantQueue\(\),/, '主视图只读当前会话 runtime 队列')
  assert.match(wiring, /queue: \(\) => runtime\.queue\(\),/, '侧聊读取自己的 runtime 队列')
  const stableStart = wiring.indexOf('stable: () => {')
  const stableEnd = wiring.indexOf('applyToCard:', stableStart)
  const stableBlock = stableStart >= 0 && stableEnd > stableStart ? wiring.slice(stableStart, stableEnd) : ''
  assert.ok(stableBlock.includes('draft:') && !stableBlock.includes('queue'), '队列只驻内存，不写入持久化稳定快照')
})

test('引导上下文：原问题不变、引导顺序与引用保留，部分输出/工具状态如实进入提示且超限可回退历史', () => {
  const history = [{ question: '旧问题', text: '旧回答' }]
  const context = {
    references: [{ id: 'p1', kind: 'page' as const, name: '页面' }],
    notes: [{ name: 'n.md', text: '笔记正文' }],
    quotes: [{ id: 'q0', text: '原问题引用' }],
    tools: { scope: 'write' as const, edit: true },
  }
  const steers: AssistantSteerRecord[] = [{
    text: '先只回答第二点',
    quotes: [{ id: 'q1', text: '引导引用' }],
    partial: '已写了一半',
    tools: [{ id: 't1', name: 'qua_update', args: '{"id":"b1"}', status: 'success', output: 'updated' }],
    plan: { steps: [{ step: 'PLAN_SECRET_SENTINEL', status: 'in_progress' }] },
    subagents: [{ id: 'child', status: 'cancelled', text: 'CHILD_SECRET_SENTINEL' }],
  }, {
    text: '再简短一点',
    partial: '第二次半截',
    tools: [{ id: 't2', name: 'qua_update', args: '{"id":"b2"}', status: 'running', output: '' }],
  }]
  const chat = buildAssistantSteeredChatInput('原问题', history, context, steers)
  assert.equal(chat.question, '原问题')
  assert.deepEqual(chat.history, history)
  assert.equal(chat.prompt.user, '原问题', '用户消息只保留原问题')
  const ctx = JSON.parse(chat.prompt.context ?? '{}') as {
    history: unknown[]
    quotes: unknown[]
    steer: { guidance: { text: string; interrupted?: { partialAnswer?: string; toolCalls?: { name: string; status: string }[] } }[] }
  }
  assert.deepEqual(ctx.history, history)
  assert.deepEqual(ctx.quotes, [{ id: 'q0', text: '原问题引用' }])
  assert.deepEqual(ctx.steer.guidance.map(g => g.text), ['先只回答第二点', '再简短一点'])
  const user = ctx
  assert.equal(user.steer.guidance[0]?.interrupted?.partialAnswer, '已写了一半')
  assert.deepEqual(user.steer.guidance[0]?.interrupted?.toolCalls, [
    { name: 'qua_update', status: 'success', args: '{"id":"b1"}', output: 'updated' },
  ])
  assert.equal(user.steer.guidance[1]?.interrupted?.toolCalls?.[0]?.status, 'running')
  assert.doesNotMatch(chat.prompt.context ?? '', /PLAN_SECRET_SENTINEL|CHILD_SECRET_SENTINEL/,
    'stored plan and child output stay in local history and are not forwarded into the next provider prompt')
  assert.match(chat.prompt.system, /original request remains the task/i)
  assert.match(chat.prompt.system, /never delivered as a final answer/i)
  assert.match(chat.prompt.system, /success already ran and must not be repeated/i)
  assert.match(chat.prompt.system, /verify current state before retrying/i)
  assert.match(chat.prompt.system, /continue from the verified tool state/i)

  const plain = assistantChatInput('原问题', history)
  assert.deepEqual(withAssistantSteerPrompt(plain, [], 'chat'), plain, '无引导时不改 prompt')

  const huge = Array.from({ length: 8 }, (_, i) => ({ question: 'q' + i, text: 'x'.repeat(9000) }))
  const trimmed = buildAssistantSteeredChatInput('原问题', huge, {}, [{ text: '继续', partial: 'x'.repeat(ASSISTANT_STEER_PARTIAL_MAX + 100) }])
  assert.equal(trimmed.prompt.user, '原问题')
  const trimmedCtx = JSON.parse(trimmed.prompt.context ?? '{}') as { steer: { guidance: { interrupted?: { partialAnswer?: string } }[] } }
  assert.ok(trimmed.history.length < huge.length, '字节超限时从最旧历史开始丢')
  assert.ok(new TextEncoder().encode(trimmed.prompt.system + trimmed.prompt.user + (trimmed.prompt.context ?? '')).length <= 65536)
  assert.ok((trimmedCtx.steer.guidance[0]?.interrupted?.partialAnswer ?? '').length <= ASSISTANT_STEER_PARTIAL_MAX)
  assert.ok((assistantSteerPayload([{ text: 'x'.repeat(ASSISTANT_STEER_TEXT_MAX + 20) }]).guidance[0]?.text ?? '').length <= ASSISTANT_STEER_TEXT_MAX)
})

test('材料问答 JSON 引导：保留 question/sources/previous 与 JSON 输出契约，绝不把旧残片当完整答案', () => {
  const base = assistantInput(
    [{ ref: '1', id: 'b1', text: '镜头 5 已完成' }],
    '哪些镜头已完成？',
    { question: '前一问', answer: '前一答' },
    [{ id: 'p1', kind: 'page', name: '分镜' }],
    [{ id: 'q1', text: '引用' }],
  )
  const steered = withAssistantSteerPrompt(base, [{
    text: '只回答镜头 5',
    partial: '{"answer":"镜头 5 已完',
    tools: [{ id: 'x', name: 'noop', args: '', status: 'failed', output: '' }],
  }], 'qa')
  const user = JSON.parse(steered.prompt.user) as {
    question: string
    sources: unknown[]
    previous: unknown
    references: unknown[]
    quotes: unknown[]
    steer: { guidance: { text: string; interrupted?: { partialAnswer?: string; toolCalls?: { status: string }[] } }[] }
  }
  assert.equal(user.question, '哪些镜头已完成？')
  assert.deepEqual(user.sources, [{ ref: '1', text: '镜头 5 已完成' }])
  assert.deepEqual(user.previous, { question: '前一问', answer: '前一答' })
  assert.deepEqual(user.references, [{ id: 'p1', kind: 'page', name: '分镜' }])
  assert.deepEqual(user.quotes, [{ id: 'q1', text: '引用' }])
  assert.equal(user.steer.guidance[0]?.text, '只回答镜头 5')
  assert.equal(user.steer.guidance[0]?.interrupted?.partialAnswer, '{"answer":"镜头 5 已完')
  assert.equal(user.steer.guidance[0]?.interrupted?.toolCalls?.[0]?.status, 'failed')
  assert.match(steered.prompt.system, /Reply with JSON only/i)
  assert.match(steered.prompt.system, /never return the interrupted partial answer or partial JSON as a complete answer/i)
  assert.match(steered.prompt.system, /original request remains the task/i)

  const batchBase = { prompt: { system: 'batch system', user: JSON.stringify({ instruction: '挂 #镜头 补状态', blocks: [{ id: 'b1', text: 'x' }] }) } }
  const batch = withAssistantSteerPrompt(batchBase, [{ text: '只补已完成的' }], 'batch')
  const batchUser = JSON.parse(batch.prompt.user) as { instruction: string; steer: { guidance: { text: string }[] } }
  assert.equal(batchUser.instruction, '挂 #镜头 补状态')
  assert.equal(batchUser.steer.guidance[0]?.text, '只补已完成的')
  assert.match(batch.prompt.system, /Still return only the required JSON output for the original instruction/i)
  assert.match(batch.prompt.system, /original request remains the task/i)

  assert.throws(
    () => withAssistantSteerPrompt({ prompt: { system: 's', user: 'not json' } }, [{ text: '引导' }], 'qa'),
    (error: unknown) => error instanceof BatchIssue && error.code === 'invalid',
  )
  assert.throws(
    () => withAssistantSteerPrompt({ prompt: { system: 's', user: '{"question":"q"}' } }, [{ text: '引'.repeat(100) }], 'qa', 10),
    (error: unknown) => error instanceof BatchIssue && error.code === 'limit',
  )
})

test('引导交接纯函数：并发多轮累积、引用合并去重、回退草稿保留原问题与全部引导', () => {
  const turnQuotes = assistantTurnQuotes([{ id: 'q0', text: '原引用' }], [
    { text: '引导一', quotes: [{ id: 'q1', text: '引一' }, { id: 'q0', text: '原引用' }] },
    { text: '引导二', quotes: [{ id: 'q2', text: '引二' }] },
  ])
  assert.deepEqual(turnQuotes.map(q => q.id), ['q0', 'q1', 'q2'])
  assert.equal(assistantSteerTurnText('原问题', []), '原问题')
  assert.equal(assistantSteerTurnText('原问题', [{ text: '引导一' }, { text: ' 引导二 ' }]), '原问题\n\n引导一\n\n引导二')
  assert.deepEqual(cloneAssistantSteers([{ text: 'x', quotes: [{ id: 'a', text: 'b' }], partial: 'p' }]), [
    { text: 'x', quotes: [{ id: 'a', text: 'b' }], partial: 'p' },
  ])

  const normalized = normalizeAssistantSteers([
    { text: '  ', partial: 'drop' },
    { text: ' 引导 ', quotes: [{ id: 'q', text: '引用' }, { id: 'q', text: '重复' }], partial: ' 上半段 ', tools: [
      { id: 't', name: 'qua_read', args: '{\n "id": "b1" }', status: 'success', output: 'ok' },
      { id: 'bad', name: '', status: 'running' },
      { id: 't2', name: 'qua_update', status: 'unknown', args: 'x' },
    ] },
    'bad',
  ])
  assert.equal(normalized.length, 1)
  assert.equal(normalized[0]?.text, '引导')
  assert.equal(normalized[0]?.partial, '上半段')
  assert.deepEqual(normalized[0]?.quotes, [{ id: 'q', text: '引用' }])
  assert.equal(normalized[0]?.tools?.length, 2)
  assert.equal(normalized[0]?.tools?.[0]?.args, '{ "id": "b1" }')
  assert.equal(normalized[0]?.tools?.[1]?.status, 'running')
})

test('队列与引导快照保留引用批注/回复类型：入队、出队恢复、克隆与持久化都不丢 comment/kind', () => {
  const quotes = [
    { id: 'q1', text: '引用一', comment: '重点看这里' },
    { id: 'q2', text: '回答原文', comment: '继续补充', kind: 'reply' as const },
  ]
  const item: AssistantQueueItem = { id: 'a', text: '继续', quotes }
  let state = assistantQueueEnqueue(createAssistantQueue(), item)
  assert.deepEqual(state.items[0]?.quotes, quotes, '入队快照保留批注与回复上下文')
  assert.equal(assistantQueueUpdate(state, 'a', '改一下').items[0]?.quotes?.[1]?.kind, 'reply')
  const taken = assistantQueueTake(state, 'a')
  const restored = assistantQueueRestoreFront(taken.state, taken.item!, 'failed')
  assert.deepEqual(restored.items[0]?.quotes, quotes, '失败放回队首不丢批注/回复')
  assert.deepEqual(cloneAssistantQueueItem(item).quotes, quotes, '队列条目克隆保留批注/回复')
  const steers = cloneAssistantSteers([{ text: '只答第二点', quotes }])
  assert.deepEqual(steers[0]?.quotes, quotes, '引导记录克隆保留批注/回复')
  assert.deepEqual(assistantTurnQuotes([], steers), quotes, '引导携带的引用进入整轮引用')
  const normalized = normalizeAssistantSteers([{ text: '引导', quotes }])
  assert.deepEqual(normalized[0]?.quotes, quotes, '引导清洗保留批注/回复')
  const sessions = normalizeAssistantSessions({
    activeId: 's1',
    sessions: [{
      ...createAssistantSessionRecord({ id: 's1', materials: { kind: 'explicit', scope: [] }, now: 1 }),
      messages: [{ question: '原问题', text: '最终回答', sources: [], quotes, steers: [{ text: '引导', quotes }] }],
    }],
  })
  assert.deepEqual(sessions.sessions[0]?.messages[0]?.quotes, quotes)
  assert.deepEqual(sessions.sessions[0]?.messages[0]?.steers?.[0]?.quotes, quotes)
})

test('引导中断快照克隆与归一保留原运行计划和已收口的子代理', () => {
  const trace = {
    text: '继续核对',
    runId: 'run-old',
    partial: '已有部分结论',
    plan: { steps: [{ step: '核对材料', status: 'in_progress' as const }] },
    subagents: [{ id: 'child-1', status: 'cancelled' as const, text: '', completedAt: 20 }],
  }
  const cloned = cloneAssistantSteers([trace])[0]
  assert.equal(cloned?.runId, 'run-old')
  assert.deepEqual(cloned?.plan, trace.plan)
  assert.deepEqual(cloned?.subagents, trace.subagents)
  assert.deepEqual(normalizeAssistantSteers([trace]), [trace], 'persisted interrupted trace remains visible after normalization')
})

test('会话记录向后兼容持久化引导：旧消息正常读取且缺省不写 steers，坏引导项清洗', () => {
  const record = createAssistantSessionRecord({ id: 's1', materials: { kind: 'explicit', scope: [] }, now: 1 })
  const state = normalizeAssistantSessions({
    activeId: 's1',
    sessions: [{
      ...record,
      messages: [
        { question: '旧问题', text: '旧回答', sources: [] },
        {
          question: '原问题', text: '最终回答', sources: [],
          steers: [
            { text: ' 引导一 ', quotes: [{ id: 'q', text: '引用' }], partial: '半截', tools: [{ id: 't', name: 'qua_update', status: 'success', args: 'a', output: 'o' }] },
            { text: '   ', partial: '坏' },
            'bad',
          ],
        },
      ],
    }],
  })
  const old = state.sessions[0]!.messages[0]!
  assert.equal('steers' in old, false, '旧消息缺省不补写 steers')
  const next = state.sessions[0]!.messages[1]!
  assert.equal(next.steers?.length, 1)
  assert.equal(next.steers?.[0]?.text, '引导一')
  assert.deepEqual(next.steers?.[0]?.quotes, [{ id: 'q', text: '引用' }])
  assert.equal(next.steers?.[0]?.partial, '半截')
  assert.equal(next.steers?.[0]?.tools?.[0]?.name, 'qua_update')

  const again = normalizeAssistantSessions({ activeId: 's1', sessions: [{ ...record, messages: state.sessions[0]!.messages }] })
  assert.equal(again.sessions[0]!.messages[1]!.steers?.[0]?.text, '引导一', '引导随会话记录往返不丢')
})
