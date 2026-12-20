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
import { assistantOutputSpeedText } from '../src/ui/overlay/assistant-work.ts'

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
        outputSpeed: { outputTokens: 80, durationMs: 2000, source: 'usage.completion_tokens' },
      },
      {
        question: '旧问题', text: '旧回答', sources: [],
      },
      {
        question: '坏值', text: '回答', sources: [],
        outputSpeed: { outputTokens: 0, durationMs: 2000, source: 'usage.completion_tokens' },
      },
    ],
  }
  const state = normalizeAssistantSessions({ sessions: [raw] })
  const msgs = state.sessions[0]!.messages
  assert.deepEqual(msgs[0]!.outputSpeed, {
    outputTokens: 80,
    durationMs: 2000,
    source: 'usage.completion_tokens',
  })
  assert.equal(msgs[1]!.outputSpeed, undefined)
  assert.equal(msgs[2]!.outputSpeed, undefined, '非法速度不落盘')
  const round = normalizeAssistantSessions({ sessions: state.sessions }).sessions[0]!.messages[0]
  assert.deepEqual(round, msgs[0])
})

test('界面文案明确写出 rate、输出 tokens、首字后秒数与来源', () => {
  const text = assistantOutputSpeedText({
    outputTokens: 120,
    durationMs: 3_000,
    source: 'usage.completion_tokens',
  })
  assert.equal(text, '40.0 tokens/s · 120 输出 tokens / 首字后 3.00 秒（不含输入，来源：usage.completion_tokens）')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')
  assert.ok(zh.includes("'ui.ai.speed.summary'"))
  assert.ok(en.includes("'ui.ai.speed.summary'"))
  const ui = read('src/ui/overlay/ai-batch.ts')
  assert.match(ui, /if \(turn\.outputSpeed\) answer\.append\(this\.outputSpeedElement\(turn\.outputSpeed\)\)/)
  assert.match(ui, /row\.dataset\.source = speed\.source/)
  assert.match(ui, /row\.dataset\.window = 'first-output-to-finish'/)
  const css = read('src/styles/assistant-chat.css')
  assert.match(css, /\.ai-batch \.batch-msg-speed\s*\{[^}]*font-variant-numeric:\s*tabular-nums;/s)
  assert.doesNotMatch(css.slice(css.indexOf('.batch-msg-speed'), css.indexOf('.batch-msg-actions')), /var\(--c-/,
    '速度样式只用语义 token')
  const wiring = read('src/app/wiring/ai-batch.ts')
  assert.match(wiring, /advanceFirstOutputAt\(owner\.firstOutputAt, event, now\)/)
  assert.match(wiring, /outputSpeedOf\(\{[\s\S]*?firstOutputAt: owner\.firstOutputAt[\s\S]*?finishedAt,/)
  assert.match(wiring, /finishLive\(owner, reply\.usage, outputSpeedSource\(target\.config\.agent\), completedAt\)/)
})

test('CLI 解码只记录上游事件真实给出的 output 用量，缺少则为 undefined', () => {
  const claude = createCliStreamDecoder('claude')
  claude.push(`${JSON.stringify({ type: 'result', subtype: 'success', result: 'ok', usage: { input_tokens: 11, output_tokens: 22 } })}\n`)
  claude.end()
  assert.deepEqual(claude.usage(), { input: 11, output: 22 })

  const codex = createCliStreamDecoder('codex')
  codex.push('{"type":"item.completed","item":{"id":"a1","type":"agent_message","text":"ok"}}\n')
  codex.push('{"type":"turn.completed","usage":{"input_tokens":7,"output_tokens":9}}\n')
  codex.end()
  assert.deepEqual(codex.usage(), { input: 7, output: 9 })

  const pi = createCliStreamDecoder('pi')
  pi.push(`${JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage: { input: 4, output: 8 } } })}\n`)
  pi.end()
  assert.deepEqual(pi.usage(), { input: 4, output: 8 })

  const oc = createCliStreamDecoder('opencode')
  oc.push('{"type":"text","part":{"id":"p1","type":"text","text":"ok"}}\n')
  oc.push('{"type":"step_finish","part":{"type":"step-finish","tokens":{"input":1,"output":2}}}\n')
  oc.push('{"type":"step_finish","part":{"type":"step-finish","tokens":{"input":2,"output":3}}}\n')
  oc.end()
  assert.deepEqual(oc.usage(), { input: 3, output: 5 })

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
  assert.deepEqual(result, { ok: true, text: '你好', usage: { input: 5, output: 7 } })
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
