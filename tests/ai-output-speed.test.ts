import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  advanceFirstOutputAt,
  normalizeAiOutputSpeed,
  normalizeAiUsage,
  outputSpeedOf,
  outputSpeedRate,
  outputSpeedSource,
} from '../src/core/ai/output-speed.ts'
import { createCliStreamDecoder, type AiStreamEvent } from '../src/core/ai/stream.ts'
import { normalizeAssistantSessions } from '../src/core/ai/assistant-sessions.ts'
import { normalizeAssistantSteers } from '../src/core/ai/assistant-queue.ts'
import {
  assistantMessageClock, assistantMessageDateTime, assistantOutputSpeedLabel, assistantOutputSpeedText,
} from '../src/ui/overlay/assistant-work.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('输出 tokens/s：只取提供商输出用量，分母是首输出后耗时，不含输入与首字等待', () => {
  const speed = outputSpeedOf({
    usage: { input: 999, output: 120 },
    firstOutputAt: 1_000,
    finishedAt: 4_000,
    source: 'usage.completion_tokens',
  })
  assert.deepEqual(speed, {
    outputTokens: 120,
    durationMs: 3_000,
    source: 'usage.completion_tokens',
  })
  assert.equal(outputSpeedRate(speed!), 40)
  assert.equal(outputSpeedSource(), 'usage.completion_tokens')
  assert.equal(outputSpeedSource('claude'), 'claude.result.usage.output_tokens')
  assert.equal(outputSpeedSource('codex'), 'codex.turn.completed.usage.output_tokens')
  assert.equal(outputSpeedSource('opencode'), 'opencode.step_finish.tokens.output')
  assert.equal(outputSpeedSource('pi'), 'pi.message_end.usage.output')
})

test('缺失用量/首输出/有效时长或来源时不造数', () => {
  const base = { usage: { input: 20, output: 10 }, firstOutputAt: 1_000, finishedAt: 2_000, source: 'usage.completion_tokens' }
  assert.equal(outputSpeedOf({ ...base, usage: undefined }), undefined)
  assert.equal(outputSpeedOf({ ...base, usage: { input: 20 } }), undefined)
  assert.equal(outputSpeedOf({ ...base, usage: { input: 20, output: 0 } }), undefined)
  assert.equal(outputSpeedOf({ ...base, usage: { input: 20, output: -1 } }), undefined)
  assert.equal(outputSpeedOf({ ...base, firstOutputAt: undefined }), undefined, '未流式/无首输出时间不估算')
  assert.equal(outputSpeedOf({ ...base, finishedAt: 1_000 }), undefined, '零时长不可算')
  assert.equal(outputSpeedOf({ ...base, finishedAt: 999 }), undefined, '倒序时间不可算')
  assert.equal(outputSpeedOf({ ...base, source: '' }), undefined, '无来源不可算')
  assert.deepEqual(normalizeAiUsage({ prompt_tokens: 3, completion_tokens: 4 }), { input: 3, output: 4 })
  assert.deepEqual(normalizeAiUsage({ input_tokens: 5, output_tokens: 6 }), { input: 5, output: 6 })
  assert.deepEqual(normalizeAiUsage({ input: 1 }), { input: 1 })
  assert.equal(normalizeAiUsage({}), undefined)
  assert.equal(normalizeAiOutputSpeed({ outputTokens: 0, durationMs: 100, source: 's' }), undefined)
  assert.equal(normalizeAiOutputSpeed({ outputTokens: 1, durationMs: 0, source: 's' }), undefined)
  assert.equal(normalizeAiOutputSpeed({ outputTokens: 1, durationMs: 100, source: '' }), undefined)
})

test('首输出计时：真实文本/思考/工具启动起算，reset（重试）清空，取消无用量不出速度', () => {
  let first = advanceFirstOutputAt(undefined, { type: 'status', state: 'reconnecting' }, 100)
  assert.equal(first, undefined)
  first = advanceFirstOutputAt(first, { type: 'text', delta: '你' }, 200)
  assert.equal(first, 200, '首个正文输出起算')
  first = advanceFirstOutputAt(first, { type: 'text', delta: '好' }, 300)
  assert.equal(first, 200, '后续 token 不重置')
  first = advanceFirstOutputAt(first, { type: 'reset' }, 400)
  assert.equal(first, undefined, '重试 reset 清掉上次首输出时间')
  first = advanceFirstOutputAt(first, { type: 'reasoning', delta: '想' }, 500)
  assert.equal(first, 500, '重试后由新尝试首个输出重新起算')
  first = advanceFirstOutputAt(undefined, { type: 'tool', id: 't1', name: 'qua_read', status: 'success', output: 'ok' }, 600)
  assert.equal(first, undefined, '工具结果不是模型输出')
  first = advanceFirstOutputAt(undefined, { type: 'tool', id: 't2', name: 'qua_read' }, 700)
  assert.equal(first, 700, '模型发起的工具调用是首个输出')

  const retried = outputSpeedOf({
    usage: { input: 50, output: 40 },
    firstOutputAt: 500,
    finishedAt: 1_500,
    source: 'usage.completion_tokens',
  })
  assert.equal(outputSpeedRate(retried!), 40, '重试只按新尝试首输出到结束计时')
  assert.equal(outputSpeedOf({ usage: { output: 30 }, source: 'usage.completion_tokens' }), undefined, '取消/无完整结果不造数')
})

test('会话持久化：outputSpeed 合法往返，坏值丢弃，旧会话缺省继续可读', () => {
  const raw = {
    id: 's1',
    title: '',
    createdAt: 1,
    updatedAt: 2,
    draft: '',
    materials: { kind: 'explicit', scope: [] },
    attachments: [],
    selectedModel: '',
    permission: 'full',
    reasoningTarget: '',
    reasoningSelected: '',
    messages: [
      {
        question: '问题', text: '回答', sources: [],
        askedAt: 1_700_000_001_000,
        answeredAt: 1_700_000_003_000,
        outputSpeed: { outputTokens: 80, durationMs: 2000, source: 'usage.completion_tokens' },
        steers: [{ text: '引导', askedAt: 1_700_000_002_000 }],
      },
      {
        question: '旧问题', text: '旧回答', sources: [],
      },
      {
        question: '坏值', text: '回答', sources: [],
        askedAt: -1,
        answeredAt: 1.5,
        outputSpeed: { outputTokens: 0, durationMs: 2000, source: 'usage.completion_tokens' },
      },
    ],
  }
  const state = normalizeAssistantSessions({ sessions: [raw] })
  const msgs = state.sessions[0]!.messages
  assert.equal(msgs[0]!.askedAt, 1_700_000_001_000)
  assert.equal(msgs[0]!.answeredAt, 1_700_000_003_000)
  assert.equal(msgs[0]!.askedAt === msgs[0]!.answeredAt, false, '用户与助手各自保留真实时间，不复用同一个值')
  assert.deepEqual(msgs[0]!.steers, [{ text: '引导', askedAt: 1_700_000_002_000 }])
  assert.deepEqual(msgs[0]!.outputSpeed, {
    outputTokens: 80,
    durationMs: 2000,
    source: 'usage.completion_tokens',
  })
  assert.equal(msgs[1]!.askedAt, undefined)
  assert.equal(msgs[1]!.answeredAt, undefined)
  assert.equal(msgs[1]!.outputSpeed, undefined)
  assert.equal(msgs[2]!.askedAt, undefined, '非法时间不落盘')
  assert.equal(msgs[2]!.answeredAt, 1, '小数时间按毫秒取整')
  assert.equal(msgs[2]!.outputSpeed, undefined, '非法速度不落盘')
  assert.deepEqual(normalizeAssistantSteers([{ text: '旧引导' }, { text: '新引导', askedAt: 123 }]), [
    { text: '旧引导' },
    { text: '新引导', askedAt: 123 },
  ])
  const round = normalizeAssistantSessions({ sessions: state.sessions }).sessions[0]!.messages[0]
  assert.deepEqual(round, msgs[0])
})

test('消息底部：常驻长行移除，悬停/聚焦时按按钮→本地时分→速率显示，tooltip 才展开夹时间与速率详情', () => {
  const speed = { outputTokens: 120, durationMs: 3_000, source: 'usage.completion_tokens' }
  assert.equal(assistantOutputSpeedLabel(speed), '40.0 tokens/s')
  assert.equal(assistantOutputSpeedText(speed),
    '40.0 tokens/s · 120 输出 tokens / 首字后 3.00 秒（不含输入，来源：usage.completion_tokens）')
  const ts = new Date(2026, 11, 20, 9, 34).getTime()
  assert.equal(assistantMessageClock(ts, 'zh-CN'), '9:34')
  assert.equal(assistantMessageDateTime(ts, 'zh-CN'), '2026年12月20日 9:34')
  assert.equal(assistantMessageClock(ts, 'en'), '9:34 AM')
  assert.match(assistantMessageDateTime(ts, 'en'), /December 20, 2026.*9:34/)
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')
  assert.ok(zh.includes("'ui.ai.speed.summary'"))
  assert.ok(en.includes("'ui.ai.speed.summary'"))
  assert.ok(zh.includes("'ui.ai.speed.short'"))
  assert.ok(en.includes("'ui.ai.speed.short'"))
  const ui = read('src/ui/overlay/ai-batch.ts')
  assert.doesNotMatch(ui, /if \(turn\.outputSpeed\) answer\.append\(this\.outputSpeedElement/, '不再在回复下常驻长统计行')
  assert.match(ui, /if \(options\.time !== undefined\) actions\.append\(this\.messageTimeElement\(options\.time\)\)/)
  assert.match(ui, /if \(assistant && options\.speed\) actions\.append\(this\.outputSpeedElement\(options\.speed\)\)/)
  assert.match(ui, /item\.dataset\.tip = full/)
  assert.match(ui, /item\.dataset\.tip = detail/)
  assert.match(ui, /item\.dataset\.window = 'first-output-to-finish'/, '速率详情仍标真实时间窗口')
  assert.match(ui, /time: turn\.askedAt/, '用户消息用真实提问时间')
  assert.match(ui, /time: turn\.answeredAt/, '助手消息用真实落定时间，不复用提问时间')
  assert.doesNotMatch(ui.slice(ui.indexOf('private messageTimeElement'), ui.indexOf('private outputSpeedElement')), /\.title\s*=|setAttribute\('title'/, '只走 data-tip，不叠原生 title 重复时间')
  const messageActionsStart = ui.indexOf('private messageActions')
  const messageActionsEnd = ui.indexOf('private userMessageElement')
  const messageActions = ui.slice(messageActionsStart, messageActionsEnd)
  assert.ok(messageActions.indexOf('actions.append(copy)') < messageActions.indexOf('actions.append(quote, reply)'))
  assert.ok(messageActions.indexOf('actions.append(quote, reply)') < messageActions.indexOf('this.messageTimeElement'))
  assert.ok(messageActions.indexOf('this.messageTimeElement') < messageActions.indexOf('this.outputSpeedElement'))
  const css = read('src/styles/assistant-chat.css')
  assert.match(css, /\.ai-batch \.batch-msg-actions\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/s)
  assert.match(css, /\.ai-batch \.batch-msg:hover \.batch-msg-actions,[\s\S]*?\.batch-msg:focus-within \.batch-msg-actions\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/s)
  assert.match(css, /\.ai-batch \.batch-msg-meta\s*\{[^}]*flex:\s*0 1 auto;[^}]*color:\s*var\(--ui-text-tertiary\);[^}]*font-size:\s*var\(--ui-fs-xs\);[^}]*font-variant-numeric:\s*tabular-nums;/s)
  assert.match(css, /\.ai-batch \.batch-msg-actions\s*\{[^}]*gap:\s*var\(--ui-gap-1\);/s)
  assert.match(css, /\.ai-batch \.batch-msg-speed\s*\{[^}]*flex-shrink:\s*10;/s, '窄栏先缩速率且省略，不挤出容器')
  assert.match(css, /\.ai-batch \.batch-msg-time \+ \.batch-msg-speed\s*\{[^}]*margin-inline-start:\s*var\(--ui-gap-4\);/s, '时间与速率之间留独立间距（gap 2px + margin 10px）')
  assert.match(ui, /batch-msg-meta batch-msg-time ui-ellipsis/)
  assert.match(ui, /batch-msg-meta batch-msg-speed ui-ellipsis/, '窄栏用单行省略原语，不重复写几何')
  assert.match(css, /\.ai-batch \.batch-msg-action\s*\{[^}]*width:\s*var\(--ui-btn-h\);[^}]*height:\s*var\(--ui-btn-h\);/s, '图标缩小时不缩点击区')
  assert.match(css, /\.ai-batch \.batch-msg-action \.ico\s*\{[^}]*inline-size:\s*var\(--ui-icon-sm\);[^}]*block-size:\s*var\(--ui-icon-sm\);/s, '操作图标 14px')
  assert.doesNotMatch(css.slice(css.indexOf('.batch-msg-meta'), css.indexOf('.batch-msg-actions')), /var\(--c-/,
    '消息底部信息只用语义 token')
  const wiring = read('src/app/wiring/ai-batch.ts')
  assert.match(wiring, /advanceFirstOutputAt\(owner\.firstOutputAt, event, now\)/)
  assert.match(wiring, /outputSpeedOf\(\{[\s\S]*?firstOutputAt: owner\.firstOutputAt[\s\S]*?finishedAt,/)
  assert.match(wiring, /finishLive\(owner, reply\.usage, outputSpeedSource\(route\.kind === 'config' \? route\.agent : undefined\), completedAt, 'unreported'\)/, '正常完成共用同一时间戳，子代理结果缺失时不计作完成或取消')
  assert.match(wiring, /const askedAt = Date\.now\(\)/, '提问时间在发出时采集')
  assert.match(wiring, /askedAt, answeredAt: completedAt,/, '回答时间用真实完成时刻，不复用提问时间')
})

test('CLI 解码只记录上游事件真实给出的 output 用量，缺少则为 undefined', () => {
  const claude = createCliStreamDecoder('claude')
  claude.push(`${JSON.stringify({ type: 'result', subtype: 'success', result: 'ok', usage: { input_tokens: 11, output_tokens: 22 } })}\n`)
  claude.end()
  assert.equal(claude.usage()?.input, 11)
  assert.equal(claude.usage()?.output, 22)
  assert.equal(claude.usage()?.extra?.provider, 'claude')

  const codex = createCliStreamDecoder('codex')
  codex.push('{"type":"item.completed","item":{"id":"a1","type":"agent_message","text":"ok"}}\n')
  codex.push('{"type":"turn.completed","usage":{"input_tokens":7,"output_tokens":9}}\n')
  codex.end()
  assert.equal(codex.usage()?.input, 7)
  assert.equal(codex.usage()?.output, 9)
  assert.equal(codex.usage()?.extra?.provider, 'codex')

  const pi = createCliStreamDecoder('pi')
  pi.push(`${JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage: { input: 4, output: 8 } } })}\n`)
  pi.end()
  assert.equal(pi.usage()?.input, 4)
  assert.equal(pi.usage()?.output, 8)
  assert.equal(pi.usage()?.extra?.provider, 'pi')

  const oc = createCliStreamDecoder('opencode')
  oc.push('{"type":"text","part":{"id":"p1","type":"text","text":"ok"}}\n')
  oc.push('{"type":"step_finish","part":{"type":"step-finish","tokens":{"input":1,"output":2}}}\n')
  oc.push('{"type":"step_finish","part":{"type":"step-finish","tokens":{"input":2,"output":3}}}\n')
  oc.end()
  assert.equal(oc.usage()?.input, 3)
  assert.equal(oc.usage()?.output, 5)
  assert.equal(oc.usage()?.extra?.provider, 'opencode')

  const missing = createCliStreamDecoder('claude')
  missing.push('{"type":"result","subtype":"success","result":"ok"}\n')
  missing.end()
  assert.equal(missing.usage(), undefined)
})

test('流式事件真实 usage 才会进入 HTTP chat 结果；缺失时不造', async () => {
  const { chat } = await import('../electron/ai/service.ts')
  const memSecrets = { read: () => 'sk-test', write: () => true }
  const encoder = new TextEncoder()
  const makeResponse = (chunks: string[]) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  const deps = {
    userDataDir: 'unused',
    secrets: memSecrets,
    http: async () => makeResponse([
      'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":7}}\n\n',
      'data: [DONE]\n\n',
    ]),
  }
  const events: AiStreamEvent[] = []
  const result = await chat(deps, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, event => events.push(event))
  assert.equal(result.ok, true)
  assert.equal(result.ok ? result.text : '', '你好')
  assert.equal(result.ok ? result.usage?.input : undefined, 5)
  assert.equal(result.ok ? result.usage?.output : undefined, 7)
  assert.equal(result.ok ? result.usage?.extra?.provider : undefined, 'http')
  assert.deepEqual(events, [{ type: 'text', delta: '你好' }])

  const missing = await chat({
    ...deps,
    http: async () => makeResponse([
      'data: {"choices":[{"delta":{"content":"无用量"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ]),
  }, {
    configId: 'cfg', baseUrl: 'https://api.example.test', model: 'm', user: 'hi',
  }, undefined, event => events.push(event))
  assert.deepEqual(missing, { ok: true, text: '无用量' })
})
