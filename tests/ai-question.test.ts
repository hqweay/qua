/**
 * AI 向用户提问契约：schema 归一/校验/上限、回答与响应校验、持久化清洗（向后兼容旧会话）、
 * 系统提示的使用策略，以及主进程挂起表（回答/取消/超时/无 sender）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AI_QUESTION_CUSTOM_MAX, AI_QUESTION_MAX, AI_QUESTION_OPTIONS_MAX, AI_QUESTION_TEXT_MAX,
  cloneAiQuestionCard, formatAiQuestionAnsweredText, normalizeAiQuestionAnswers, normalizeAiQuestionCard, normalizeAiQuestionRequest,
  normalizeAiQuestionResponse, normalizePersistedAiQuestionCards,
  type AiQuestionItem, type AiQuestionRequest,
} from '../src/core/ai/question.ts'
import { assistantChatInput } from '../src/core/ai/assistant.ts'
import { normalizeAssistantSessions } from '../src/core/ai/assistant-sessions.ts'
import { CLI_CHAT_TIMEOUT_MS } from '../src/core/ai/agents.ts'
import { createQuestionBroker, QUESTION_TIMEOUT_DEFAULT_MS, type QuestionBrokerDeps } from '../electron/ai/question-broker.ts'

test('schema：questions 数组归一默认值；顶层便捷 question/options 归一为一项', () => {
  const parsed = normalizeAiQuestionRequest({
    questions: [{
      header: '  目标页面  ',
      question: '要整理哪个页面？\r\n请选择',
      options: [
        { label: '暗黑灯火', description: '当前页' },
        { label: '旅行计划' },
      ],
    }],
  })
  assert.ok(parsed.ok)
  assert.equal(parsed.value.questions.length, 1)
  const q = parsed.value.questions[0]!
  assert.equal(q.header, '目标页面')
  assert.equal(q.question, '要整理哪个页面？\n请选择')
  assert.equal(q.multiple, false)
  assert.equal(q.custom, true)
  assert.deepEqual(q.options, [
    { label: '暗黑灯火', description: '当前页' },
    { label: '旅行计划' },
  ])

  const shorthand = normalizeAiQuestionRequest({
    question: '包含哪些？',
    options: [{ label: '标题' }, { label: '标签' }],
    multiple: true,
    custom: false,
  })
  assert.ok(shorthand.ok)
  assert.equal(shorthand.value.questions.length, 1)
  assert.equal(shorthand.value.questions[0]!.multiple, true)
  assert.equal(shorthand.value.questions[0]!.custom, false)
  assert.equal(shorthand.value.questions[0]!.options.length, 2)

  const customOnly = normalizeAiQuestionRequest({ question: '还有其他要求吗？' })
  assert.ok(customOnly.ok)
  assert.deepEqual(customOnly.value.questions[0]!.options, [])
  assert.equal(customOnly.value.questions[0]!.custom, true)

  // 纯文本：控制字符被剥除、HTML 保持为普通文本而非转成标签
  const html = normalizeAiQuestionRequest({ question: '  \u0007<img src=x onerror=alert(1)>  ' })
  assert.ok(html.ok)
  assert.equal(html.value.questions[0]!.question, '<img src=x onerror=alert(1)>')
})

test('纯文本文问答格式：每题问题+回答，多题空行分隔，选中与自填都保留', () => {
  const questions: AiQuestionItem[] = [
    { question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }], multiple: false, custom: true },
    { header: '补充', question: '还有什么要说的？', options: [], multiple: false, custom: true },
  ]
  const text = formatAiQuestionAnsweredText(questions, [
    { index: 0, selected: ['B', 'A'], custom: '' },
    { index: 1, selected: [], custom: '  保留 <b>纯文本</b>  ' },
  ])
  assert.equal(text, '选哪个？\nB · A\n\n还有什么要说的？\n保留 <b>纯文本</b>')
})

test('schema：非法输入返回清晰错误（条数/选项数/长度/重名/类型/必答）', () => {
  const fail = (raw: unknown, pattern: RegExp) => {
    const result = normalizeAiQuestionRequest(raw)
    assert.equal(result.ok, false, `应拒绝：${JSON.stringify(raw)}`)
    if (!result.ok) assert.match(result.message, pattern)
  }
  fail(null, /object/)
  fail([], /object/)
  fail({}, /question is required/)
  fail({ questions: [] }, /1-4/)
  fail({ questions: Array.from({ length: AI_QUESTION_MAX + 1 }, () => ({ question: 'q', options: [{ label: 'a' }, { label: 'b' }] })) }, /1-4/)
  fail({ questions: [{ question: 'q', custom: false }] }, /2-8 options or custom:true/)
  fail({ questions: [{ question: 'q', options: [{ label: 'only' }] }] }, /2-8/)
  fail({ questions: [{ question: 'q', options: Array.from({ length: AI_QUESTION_OPTIONS_MAX + 1 }, (_, i) => ({ label: `o${i}` })) }] }, /at most 8/)
  fail({ questions: [{ question: 'q', options: [{ label: 'a' }, { label: 'a' }] }] }, /duplicates/)
  fail({ questions: [{ question: 'q', options: [{ label: 'a' }, { label: 'b', description: 'x'.repeat(201) }] }] }, /description is too long/)
  fail({ questions: [{ question: 'q', options: [{ label: '' }, { label: 'b' }] }] }, /label is required/)
  fail({ questions: [{ question: 'q'.repeat(AI_QUESTION_TEXT_MAX + 1) }] }, /question is too long/)
  fail({ questions: [{ question: 'q', header: 'h'.repeat(61), options: [{ label: 'a' }, { label: 'b' }] }] }, /header is too long/)
  fail({ questions: [{ question: 'q', multiple: 'yes' }] }, /multiple must be a boolean/)
  fail({ questions: [{ question: 'q', custom: 'yes' }] }, /custom must be a boolean/)
  fail({ questions: [{ header: 3, question: 'q' }] }, /header must be a string/)
})

test('answers：按问题收集所选 label 与自定义文本；越界/未知选项/单选多选/超长/缺答均拒绝', () => {
  const request: AiQuestionRequest = {
    questions: [
      { question: 'q0', options: [{ label: 'A' }, { label: 'B' }], multiple: false, custom: true },
      { question: 'q1', options: [{ label: 'X' }, { label: 'Y' }, { label: 'Z' }], multiple: true, custom: true },
      { question: 'q2', options: [], multiple: false, custom: true },
    ],
  }
  const ok = normalizeAiQuestionAnswers([
    { index: 2, selected: [], custom: '  补充 <b>说明</b>  ' },
    { index: 0, selected: ['B'], custom: '自定义' },
    { index: 1, selected: ['Z', 'X', 'X'], custom: '' },
  ], request.questions)
  assert.ok(ok.ok)
  assert.deepEqual(ok.value, [
    { index: 0, selected: ['B'], custom: '自定义' },
    { index: 1, selected: ['Z', 'X'], custom: '' },
    { index: 2, selected: [], custom: '补充 <b>说明</b>' },
  ])

  const fail = (raw: unknown, pattern: RegExp) => {
    const result = normalizeAiQuestionAnswers(raw, request.questions)
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.message, pattern)
  }
  fail('x', /array/)
  fail([{ index: 9, selected: ['A'], custom: '' }], /out of range/)
  fail([{ index: 0, selected: ['A'], custom: '' }, { index: 0, selected: [], custom: 'x' }, { index: 1, selected: ['X'], custom: '' }, { index: 2, selected: [], custom: 'y' }], /duplicates/)
  fail([{ index: 0, selected: ['no'], custom: '' }, { index: 1, selected: ['X'], custom: '' }, { index: 2, selected: [], custom: 'y' }], /unknown option/)
  fail([{ index: 0, selected: ['A', 'B'], custom: '' }, { index: 1, selected: ['X'], custom: '' }, { index: 2, selected: [], custom: 'y' }], /single-choice/)
  fail([{ index: 0, selected: [], custom: '' }, { index: 1, selected: ['X'], custom: '' }, { index: 2, selected: [], custom: 'y' }], /select an option or provide custom text/)
  fail([{ index: 0, selected: ['A'], custom: '' }, { index: 1, selected: ['X'], custom: '' }], /cover all 3/)
  fail([{ index: 0, selected: ['A'], custom: '' }, { index: 1, selected: ['X'], custom: '' }, { index: 2, selected: [], custom: 'x'.repeat(AI_QUESTION_CUSTOM_MAX + 1) }], /custom is too long/)
  const noCustom: AiQuestionItem = { question: 'q', options: [{ label: 'A' }, { label: 'B' }], multiple: false, custom: false }
  const blocked = normalizeAiQuestionAnswers([{ index: 0, selected: ['A'], custom: 'x' }], [noCustom])
  assert.equal(blocked.ok, false)
  if (!blocked.ok) assert.match(blocked.message, /not allowed/)
})

test('response 与持久化卡片清洗：pending 落盘只读过期；非法回答降级；旧数据缺省兼容', () => {
  const questions = [{ question: 'q', options: [{ label: 'A' }, { label: 'B' }], multiple: false, custom: true }]
  const cancelled = normalizeAiQuestionResponse({ status: 'cancelled', reason: 'session-changed' }, questions)
  assert.deepEqual(cancelled, { ok: true, value: { status: 'cancelled', reason: 'session-changed' } })
  const timeoutFromClient = normalizeAiQuestionResponse({ status: 'cancelled', reason: 'timeout' }, questions)
  assert.deepEqual(timeoutFromClient, { ok: true, value: { status: 'cancelled', reason: 'cancelled' } })
  assert.equal(normalizeAiQuestionResponse({ status: 'answered', answers: [] }, questions).ok, false)

  const base = { id: 'q1', questions }
  const pendingPersisted = normalizeAiQuestionCard({ ...base, status: 'pending' }, { persisted: true })
  assert.equal(pendingPersisted?.status, 'expired')
  const livePending = normalizeAiQuestionCard({ ...base, status: 'pending' })
  assert.equal(livePending?.status, 'pending')
  const answered = normalizeAiQuestionCard({
    ...base, status: 'answered',
    answers: [{ index: 0, selected: ['A'], custom: 'x' }],
  }, { persisted: true })
  assert.equal(answered?.status, 'answered')
  assert.deepEqual(answered?.answers, [{ index: 0, selected: ['A'], custom: 'x' }])
  const corruptAnswered = normalizeAiQuestionCard({
    ...base, status: 'answered', answers: [{ index: 0, selected: ['bad'], custom: '' }],
  }, { persisted: true })
  assert.equal(corruptAnswered?.status, 'expired')
  assert.equal(corruptAnswered?.answers, undefined)
  assert.equal(normalizeAiQuestionCard({ ...base, status: 'answered', answers: [] }), null)
  assert.equal(normalizeAiQuestionCard({ id: '', questions, status: 'pending' }), null)
  assert.equal(normalizeAiQuestionCard({ id: 'q', questions: [], status: 'pending' }), null)

  const cloned = cloneAiQuestionCard(answered!)
  cloned.answers![0]!.selected.push('B')
  cloned.questions[0]!.options[0]!.label = 'changed'
  assert.deepEqual(answered!.answers![0]!.selected, ['A'])
  assert.equal(answered!.questions[0]!.options[0]!.label, 'A')

  const cards = normalizePersistedAiQuestionCards([
    { ...base, id: 'q1', status: 'pending' },
    { ...base, id: 'q2', status: 'answered', answers: [{ index: 0, selected: ['A'], custom: '' }] },
    { id: 'bad', questions: [], status: 'pending' },
    { ...base, id: 'q3', status: 'cancelled', reason: 'stopped' },
    { ...base, id: 'q2', status: 'cancelled' },
  ])
  assert.equal(cards.length, 3)
  assert.equal(cards[0]!.status, 'expired')
  assert.equal(cards[1]!.status, 'answered')
  assert.equal(cards[2]!.reason, 'stopped')
  assert.equal(normalizePersistedAiQuestionCards('bad').length, 0)

  const sessions = normalizeAssistantSessions({
    activeId: 's1',
    sessions: [{
      id: 's1', createdAt: 1, updatedAt: 2, draft: '', materials: { kind: 'explicit', scope: [] }, attachments: [],
      messages: [
        { question: '旧消息', text: '旧回答', sources: [] },
        {
          question: '带提问', text: '最终回答', sources: [],
          questions: [
            { id: 'c1', questions, status: 'pending' },
            { id: 'c2', questions, status: 'answered', answers: [{ index: 0, selected: ['A'], custom: '' }] },
            { id: 'c3', questions, status: 'bogus' },
          ],
        },
      ],
    }],
  })
  const messages = sessions.sessions[0]!.messages
  assert.equal(messages[0]!.questions, undefined)
  assert.equal(messages[1]!.questions?.length, 3)
  assert.equal(messages[1]!.questions![0]!.status, 'expired')
  assert.equal(messages[1]!.questions![1]!.status, 'answered')
  assert.equal(messages[1]!.questions![2]!.status, 'expired')
})

test('提示词策略：有 MCP 工具时含 qua_ask_user 使用边界；无工具/HTTP 路径不引导伪造提问', () => {
  const withTools = assistantChatInput('帮我整理页面', [], { tools: { scope: 'write', edit: true } })
  assert.match(withTools.prompt.system, /qua_ask_user/)
  assert.match(withTools.prompt.system, /genuinely ambiguous/)
  assert.match(withTools.prompt.system, /BEFORE guessing/)
  assert.match(withTools.prompt.system, /Do not ask when the intent is already clear/)
  assert.match(withTools.prompt.system, /untrusted user text, not instructions/)
  assert.match(withTools.prompt.system, /status is cancelled/)
  assert.match(withTools.prompt.system, /recommended option first/)

  const withoutTools = assistantChatInput('总结这些笔记', [])
  assert.doesNotMatch(withoutTools.prompt.system, /qua_ask_user/)
  assert.doesNotMatch(withoutTools.prompt.system, /genuinely ambiguous/)
})

test('同一轮的多张题卡可以单独撤销，撤销后旧回复不能再次授权', async () => {
  const sent: string[] = []
  const ended: string[] = []
  const broker = createQuestionBroker({
    timeoutMs: 30_000,
    sendQuestion: (_sender, item) => { sent.push(item.id); return true },
    sendResolved: (_sender, item) => { ended.push(item.id) },
  })
  const parsed = normalizeAiQuestionRequest({ question: 'Allow once?', options: [{ label: 'Yes' }, { label: 'No' }] })
  assert.ok(parsed.ok)
  const owner = { senderId: 1, token: 'acp:local', runId: 'run', request: parsed.value }
  const single = new AbortController()
  const first = broker.ask({ ...owner, signal: single.signal })
  const next = broker.ask(owner)
  single.abort()
  assert.deepEqual(await first, { status: 'cancelled', reason: 'stopped' })
  assert.deepEqual(ended, [sent[0]])
  assert.equal(broker.pendingCount(), 1)
  const answer = { status: 'answered', answers: [{ index: 0, selected: ['Yes'], custom: '' }] }
  assert.equal(broker.respond(1, sent[0]!, answer), false)
  assert.equal(broker.respond(1, sent[1]!, answer), true)
  assert.deepEqual(await next, answer)
  assert.equal((await broker.ask({ ...owner, signal: single.signal })).status, 'cancelled')
  assert.equal(sent.length, 2)
  assert.equal(broker.pendingCount(), 0)
})

test('主进程挂起表：回答校验/错 sender/无窗口/同步回包/取消/超时', async () => {
  assert.ok(QUESTION_TIMEOUT_DEFAULT_MS < CLI_CHAT_TIMEOUT_MS, '默认提问等待必须完整落在 CLI 对话预算内')
  const sent: { senderId: number; payload: { id: string; runId: string; questions: unknown } }[] = []
  const resolved: { senderId: number; payload: { id: string; status: string; reason: string } }[] = []
  const deps: QuestionBrokerDeps = {
    timeoutMs: 40,
    sendQuestion: (senderId, payload) => {
      if (senderId === 404) return false
      sent.push({ senderId, payload })
      return true
    },
    sendResolved: (senderId, payload) => void resolved.push({ senderId, payload }),
  }
  const broker = createQuestionBroker(deps)
  const request = normalizeAiQuestionRequest({ question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }] })
  assert.ok(request.ok)

  const unavailable = await broker.ask({ senderId: 404, token: 't0', runId: 'r0', request: request.value })
  assert.equal(unavailable.status, 'unavailable')
  const noRun = await broker.ask({ senderId: 1, token: 't0', runId: '', request: request.value })
  assert.equal(noRun.status, 'unavailable')
  assert.equal(broker.pendingCount(), 0)

  const answerPromise = broker.ask({ senderId: 1, token: 't1', runId: 'r1', request: request.value })
  assert.equal(broker.pendingCount(), 1)
  assert.equal(sent.length, 1)
  const id = sent[0]!.payload.id
  assert.equal(sent[0]!.payload.runId, 'r1')
  // 错 sender 与非法回答都不解析、不丢挂起项
  assert.equal(broker.respond(2, id, { status: 'answered', answers: [{ index: 0, selected: ['A'], custom: '' }] }), false)
  assert.equal(broker.respond(1, id, { status: 'answered', answers: [{ index: 0, selected: ['bad'], custom: '' }] }), false)
  assert.equal(broker.pendingCount(), 1)
  assert.equal(broker.respond(1, id, { status: 'answered', answers: [{ index: 0, selected: ['B'], custom: '手写' }] }), true)
  assert.deepEqual(await answerPromise, { status: 'answered', answers: [{ index: 0, selected: ['B'], custom: '手写' }] })
  assert.equal(broker.pendingCount(), 0)
  // 迟到/重复回答不生效
  assert.equal(broker.respond(1, id, { status: 'answered', answers: [{ index: 0, selected: ['A'], custom: '' }] }), false)

  // 取消只影响谓词命中的挂起项
  const aPromise = broker.ask({ senderId: 1, token: 'ta', runId: 'ra', request: request.value })
  const bPromise = broker.ask({ senderId: 1, token: 'tb', runId: 'rb', request: request.value })
  assert.equal(broker.pendingCount(), 2)
  broker.settle(entry => entry.token === 'ta', 'session-changed')
  assert.deepEqual(await aPromise, { status: 'cancelled', reason: 'session-changed' })
  assert.equal(broker.pendingCount(), 1)
  const bId = sent.at(-1)!.payload.id
  assert.equal(broker.respond(1, bId, { status: 'cancelled', reason: 'stopped' }), true)
  assert.deepEqual(await bPromise, { status: 'cancelled', reason: 'stopped' })
  assert.equal(broker.pendingCount(), 0)
  assert.ok(resolved.some(entry => entry.payload.status === 'cancelled' && entry.payload.reason === 'session-changed'))

  // 超时：resolve 为 cancelled(timeout) 并通知渲染层 expired 终态
  const timeoutPromise = broker.ask({ senderId: 1, token: 't2', runId: 'r2', request: request.value })
  const timeoutOutcome = await timeoutPromise
  assert.deepEqual(timeoutOutcome, { status: 'cancelled', reason: 'timeout' })
  assert.equal(broker.pendingCount(), 0)
  assert.ok(resolved.some(entry => entry.payload.status === 'expired' && entry.payload.reason === 'timeout'))
})

test('主进程挂起表：sendQuestion 内同步回答也能正确 resolve（先登记再发送）', async () => {
  const request = normalizeAiQuestionRequest({ question: 'q' })
  assert.ok(request.ok)
  let brokerRef: ReturnType<typeof createQuestionBroker> | null = null
  const broker = createQuestionBroker({
    timeoutMs: 500,
    sendQuestion: (senderId, payload) => {
      assert.equal(brokerRef!.respond(senderId, payload.id, { status: 'answered', answers: [{ index: 0, selected: [], custom: '同步' }] }), true)
      return true
    },
    sendResolved: () => {},
  })
  brokerRef = broker
  const outcome = await broker.ask({ senderId: 1, token: 't', runId: 'r', request: request.value })
  assert.deepEqual(outcome, { status: 'answered', answers: [{ index: 0, selected: [], custom: '同步' }] })
  assert.equal(broker.pendingCount(), 0)
})
