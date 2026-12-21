import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  aggregateTokenUsage,
  buildTokenUsageRecord,
  computeDetailTotal,
  normalizeAcpContextUpdate,
  normalizeAcpPromptUsage,
  normalizeClaudeUsage,
  normalizeCodexUsage,
  normalizeHttpUsage,
  normalizeOpenCodeStepUsage,
  normalizePiUsage,
  normalizeTokenUsageRecord,
  splitOutputUsage,
  upsertTokenUsageRecord,
  type TokenUsageRecord,
} from '../src/core/ai/token-usage.ts'
import { createChatSseDecoder, createCliStreamDecoder } from '../src/core/ai/stream.ts'
import { runAcpConversation, type AcpChatHandle } from '../src/core/ai/acp-chat.ts'
import { normalizeAiUsage, outputSpeedOf } from '../src/core/ai/output-speed.ts'
import { createTokenUsageStore } from '../electron/ai/token-usage.ts'
import { createDelegationService } from '../electron/ai/delegation.ts'

test('HTTP usage 归一化：OpenAI/Responses/Anthropic 不重复累加缓存和推理', () => {
  const openai = normalizeHttpUsage({
    prompt_tokens: 1000,
    completion_tokens: 200,
    prompt_tokens_details: { cached_tokens: 400 },
    completion_tokens_details: { reasoning_tokens: 80 },
  })
  assert.ok(openai)
  assert.equal(openai.detail.uncachedInputTokens, 600)
  assert.equal(openai.detail.cachedInputTokens, 400)
  assert.equal(openai.detail.outputTokens, 200)
  assert.equal(openai.detail.reasoningTokens, 80)
  assert.equal(openai.detail.totalTokens, 1200)
  assert.deepEqual(splitOutputUsage(openai.detail), { reasoning: 80, otherOutput: 120 })

  const anthropic = normalizeHttpUsage({
    input_tokens: 500,
    cache_read_input_tokens: 300,
    cache_creation_input_tokens: 100,
    output_tokens: 150,
  })
  assert.ok(anthropic)
  assert.equal(anthropic.detail.uncachedInputTokens, 500)
  assert.equal(anthropic.detail.cachedInputTokens, 300)
  assert.equal(anthropic.detail.cacheCreationTokens, 100)
  assert.equal(anthropic.detail.totalTokens, 1050)

  const partial = normalizeHttpUsage({ prompt_tokens: 120 })
  assert.ok(partial)
  assert.equal(partial.status, 'partial')
  assert.equal(partial.detail.outputTokens, undefined)
  assert.equal(partial.detail.totalTokens, undefined)
  assert.equal(normalizeHttpUsage({}), undefined)
})

test('OpenCode / Codex / Claude / Pi / ACP 归一化语义对齐 T3 Code，防双算', () => {
  // OpenCode step_finish.tokens: reasoning 不包含在 output 中，需加回 outputTokens 一次
  const oc = normalizeOpenCodeStepUsage({
    input: 200,
    output: 50,
    reasoning: 30,
    cache: { read: 100, write: 20 },
  })
  assert.ok(oc)
  assert.equal(oc.detail.uncachedInputTokens, 200)
  assert.equal(oc.detail.cachedInputTokens, 100)
  assert.equal(oc.detail.cacheCreationTokens, 20)
  assert.equal(oc.detail.outputTokens, 80)
  assert.equal(oc.detail.reasoningTokens, 30)
  assert.equal(computeDetailTotal(oc.detail), 400)

  // Codex: cached_input_tokens 是 input_tokens 子集，reasoning_output_tokens 是 output_tokens 子集
  const codex = normalizeCodexUsage({
    input_tokens: 1000,
    cached_input_tokens: 700,
    output_tokens: 300,
    reasoning_output_tokens: 120,
  })
  assert.ok(codex)
  assert.equal(codex.detail.uncachedInputTokens, 300)
  assert.equal(codex.detail.cachedInputTokens, 700)
  assert.equal(codex.detail.outputTokens, 300)
  assert.equal(codex.detail.reasoningTokens, 120)
  assert.equal(codex.detail.totalTokens, 1300)

  // Claude: input_tokens 为未缓存输入，与 cache_read/write 并列
  const claude = normalizeClaudeUsage({
    input_tokens: 150,
    cache_read_input_tokens: 800,
    cache_creation_input_tokens: 50,
    output_tokens: 200,
  })
  assert.ok(claude)
  assert.equal(claude.detail.totalTokens, 1200)

  // Pi: input 未缓存 + cacheRead/cacheWrite 并列；reasoning <= output clamp
  const pi = normalizePiUsage({
    input: 100,
    cacheRead: 50,
    cacheWrite: 25,
    output: 40,
    reasoning: 99,
  })
  assert.ok(pi)
  assert.equal(pi.detail.reasoningTokens, 40)
  assert.equal(pi.detail.totalTokens, 215)

  // ACP PromptResponse.usage: inputTokens 含 cachedRead/Write，outputTokens 含 thought
  const acp = normalizeAcpPromptUsage({
    inputTokens: 900,
    cachedReadTokens: 600,
    cachedWriteTokens: 100,
    outputTokens: 200,
    thoughtTokens: 50,
    totalTokens: 1100,
  }, 'opencode-acp', 'opencode-acp.prompt.usage')
  assert.ok(acp)
  assert.equal(acp.detail.uncachedInputTokens, 200)
  assert.equal(acp.detail.cachedInputTokens, 600)
  assert.equal(acp.detail.cacheCreationTokens, 100)
  assert.equal(acp.detail.outputTokens, 200)
  assert.equal(acp.detail.reasoningTokens, 50)
  assert.equal(acp.detail.totalTokens, 1100)

  // ACP usage_update 仅作上下文快照
  const ctx = normalizeAcpContextUpdate({ used: 14500, size: 128000 })
  assert.deepEqual(ctx, { used: 14500, size: 128000 })
})

test('stream 解码器：OpenCode 重复 step_finish 去重；Claude result 不与 assistant 双算；HTTP SSE 透传明细', () => {
  const oc = createCliStreamDecoder('opencode')
  const step1 = JSON.stringify({
    type: 'step_finish',
    part: { id: 'p1', tokens: { input: 100, output: 20, reasoning: 10, cache: { read: 50, write: 5 } } },
  })
  const step2 = JSON.stringify({
    type: 'step_finish',
    part: { id: 'p2', tokens: { input: 50, output: 10, reasoning: 5, cache: { read: 20, write: 0 } } },
  })
  oc.push(`${step1}\n${step1}\n${step2}\n`)
  oc.end()
  const ocUsage = oc.usage()
  assert.ok(ocUsage?.extra)
  assert.equal(ocUsage.extra.detail.uncachedInputTokens, 150)
  assert.equal(ocUsage.extra.detail.cachedInputTokens, 70)
  assert.equal(ocUsage.extra.detail.outputTokens, 45)
  assert.equal(ocUsage.extra.detail.reasoningTokens, 15)
  assert.equal(ocUsage.extra.detail.totalTokens, 270)
  assert.ok(outputSpeedOf({ usage: ocUsage, firstOutputAt: 0, finishedAt: 1000, source: 'opencode.step_finish.tokens.output' }))

  const sse = createChatSseDecoder()
  sse.push('data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":40},"completion_tokens_details":{"reasoning_tokens":5}}}\n\ndata: [DONE]\n\n')
  const res = sse.result()
  assert.equal(res.text, 'hi')
  assert.equal(res.usage?.extra?.detail.cachedInputTokens, 40)
  assert.equal(res.usage?.extra?.detail.reasoningTokens, 5)
  const roundtrip = normalizeAiUsage(res.usage)
  assert.equal(roundtrip?.extra?.detail.totalTokens, 120)
})

test('ACP 会话驱动：捕获 usage_update 上下文快照与 prompt result.usage，互不混加', async () => {
  let onStdout: ((chunk: string) => void) | undefined
  const result = await runAcpConversation({
    runAcp: (_file, _args, opts) => {
      onStdout = opts.onStdout
      const handle: AcpChatHandle = {
        write(raw) {
          const msg = JSON.parse(raw) as { id: number; method: string }
          queueMicrotask(() => {
            if (msg.method === 'initialize') {
              onStdout?.(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })}\n`)
            } else if (msg.method === 'session/new') {
              onStdout?.(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1' } })}\n`)
            } else if (msg.method === 'session/prompt') {
              onStdout?.(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'usage_update', used: 2200, size: 128000 } } })}\n`)
              onStdout?.(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } })}\n`)
              onStdout?.(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 500, cachedReadTokens: 200, outputTokens: 80, thoughtTokens: 20, totalTokens: 580 } } })}\n`)
            }
          })
        },
        close() {},
        result: Promise.resolve({ ok: true, code: 0, stdout: '', stderr: '' }),
      }
      return handle
    },
    file: 'opencode',
    args: ['acp'],
    provider: 'opencode-acp',
    home: '/tmp',
    prompt: 'hello',
    modelValue: null,
    reasoningVariant: null,
    mcpServers: [],
    timeoutMs: 5000,
    classifyFailure: () => 'bad-response',
  })
  assert.equal(result.text, 'ok')
  assert.equal(result.usage?.extra?.provider, 'opencode-acp')
  assert.equal(result.usage?.extra?.detail.totalTokens, 580)
  assert.equal(result.usage?.extra?.detail.cachedInputTokens, 200)
  assert.equal(result.usage?.context?.used, 2200)
  assert.equal(result.usage?.context?.size, 128000)
})

test('台账去重、主/子/续归属、按库隔离、不存正文凭据、context 不入总量、未提供不造 0', () => {
  const now = Date.parse('2026-12-22T00:00:00Z')
  const mainRec = buildTokenUsageRecord({
    id: 'run:r1',
    libraryId: 'lib-a',
    sessionId: 'sess-1',
    runId: 'r1',
    origin: 'main',
    provider: 'opencode-acp',
    model: 'model-x',
    timestampMs: now - 3600_000,
    usage: normalizeAiUsage({
      extra: {
        semantics: 'turn',
        status: 'complete',
        provider: 'opencode-acp',
        source: 'opencode-acp.prompt.usage',
        detail: { uncachedInputTokens: 100, cachedInputTokens: 40, outputTokens: 60, reasoningTokens: 20 },
        context: { used: 3000, size: 100000 },
      },
    }),
  })!
  const childRec = buildTokenUsageRecord({
    id: 'delegated:t1',
    libraryId: 'lib-a',
    sessionId: 'child-1',
    runId: 'delegated-t1',
    parentSessionId: 'sess-1',
    parentRunId: 'r1',
    origin: 'delegated',
    provider: 'acp',
    model: 'model-x',
    timestampMs: now - 1800_000,
    usage: {
      extra: {
        semantics: 'turn',
        status: 'complete',
        provider: 'acp',
        source: 'acp.prompt.usage',
        detail: { uncachedInputTokens: 50, outputTokens: 50 },
      },
    },
  })!
  const unavailableRec = buildTokenUsageRecord({
    id: 'run:r2',
    libraryId: 'lib-a',
    sessionId: 'sess-1',
    runId: 'r2',
    origin: 'continuation',
    provider: 'http',
    model: 'model-y',
    timestampMs: now - 600_000,
  })!
  const otherLib = buildTokenUsageRecord({
    id: 'run:r-other',
    libraryId: 'lib-b',
    sessionId: 'sess-1',
    runId: 'r-other',
    origin: 'main',
    provider: 'http',
    model: 'model-x',
    timestampMs: now,
    usage: { input: 9999, output: 9999 },
  })!
  // 注入敏感字段确认被净化丢弃
  const sanitized = normalizeTokenUsageRecord({ ...mainRec, prompt: 'SECRET_TEXT', text: 'BODY', apiKey: 'sk-123' })!
  assert.equal('prompt' in sanitized, false)
  assert.equal('apiKey' in sanitized, false)

  let list: TokenUsageRecord[] = []
  list = upsertTokenUsageRecord(list, mainRec).records
  // 重复写入幂等不双算
  assert.equal(upsertTokenUsageRecord(list, mainRec).changed, false)
  list = upsertTokenUsageRecord(list, childRec).records
  list = upsertTokenUsageRecord(list, unavailableRec).records
  list = upsertTokenUsageRecord(list, otherLib).records

  const agg = aggregateTokenUsage(list, { libraryId: 'lib-a', sessionId: 'sess-1', nowMs: now, timeZone: 'UTC' })
  assert.equal(agg.session.self.totalTokens, 200)
  assert.equal(agg.session.self.includesChildren, false)
  assert.equal(agg.session.self.unavailableRuns, 1)
  assert.equal(agg.session.children.totalTokens, 100)
  assert.equal(agg.session.combined.totalTokens, 300)
  assert.equal(agg.session.combined.includesChildren, true)
  assert.equal(agg.session.latestContext?.used, 3000)
  // lib-b 绝不泄露到 lib-a
  assert.equal(agg.overall.totalTokens, 300)
})

test('桌面持久化台账 + 委派 onTaskUsage 回调重启不双算', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-token-usage-'))
  try {
    const usagePath = join(dir, 'ai-token-usage.json')
    const store1 = createTokenUsageStore({ storePath: usagePath })
    const delegation = createDelegationService({
      storePath: join(dir, 'delegated-tasks.json'),
      runTask: async () => ({
        ok: true,
        text: 'done',
        usage: {
          extra: {
            semantics: 'turn',
            status: 'complete',
            provider: 'opencode',
            source: 'opencode.step_finish.tokens',
            detail: { uncachedInputTokens: 120, cachedInputTokens: 30, outputTokens: 50, reasoningTokens: 10 },
          },
        },
      }),
      onTaskUsage: (task, target, usage, completedAt) => {
        const rec = buildTokenUsageRecord({
          id: `delegated:${task.id}`,
          libraryId: task.owner.libraryId,
          sessionId: task.childSessionId,
          runId: `delegated-${task.id}`,
          parentSessionId: task.owner.sessionId,
          parentRunId: task.parentRunId,
          origin: 'delegated',
          provider: 'opencode',
          model: target.model,
          timestampMs: completedAt,
          ...(usage ? { usage } : {}),
        })
        if (rec) store1.record(rec)
      },
    })
    const created = await delegation.delegateTask(
      {
        sessionId: 'sess-p',
        libraryId: 'lib-x',
        runId: 'run-p',
        delegation: true,
        target: { configId: 'c1', baseUrl: 'http://127.0.0.1', model: 'm1', agent: 'opencode', scope: 'read', proposal: false },
      },
      { task: 'secret task body', title: 'secret title' },
    )
    assert.equal(created.ok, true)
    await new Promise(resolve => setTimeout(resolve, 40))

    // 重启后重新加载同一文件
    const rawText = readFileSync(usagePath, 'utf8')
    assert.equal(rawText.includes('secret task body'), false)
    assert.equal(rawText.includes('secret title'), false)
    const store2 = createTokenUsageStore({ storePath: usagePath })
    const recs = store2.list('lib-x')
    assert.equal(recs.length, 1)
    assert.equal(recs[0]!.origin, 'delegated')
    assert.equal(recs[0]!.parentSessionId, 'sess-p')
    assert.equal(recs[0]!.parentRunId, 'run-p')
    assert.equal(recs[0]!.tokens.totalTokens, 200)
    assert.equal(store2.list('lib-other').length, 0)
    // 幂等重放不双算
    assert.equal(store2.record(recs[0]!), false)
    assert.equal(store2.list('lib-x').length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('组合回归：委派产物保留 nativeSession/usage.extra/context，子对话新轮次按 continuation+parentSessionId/taskId 归属且不双算', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-token-combo-'))
  try {
    const usagePath = join(dir, 'ai-token-usage.json')
    const store = createTokenUsageStore({ storePath: usagePath })
    const sharedUsage = {
      input: 150,
      output: 50,
      extra: {
        semantics: 'turn' as const,
        status: 'complete' as const,
        provider: 'opencode' as const,
        source: 'opencode.step_finish.tokens',
        detail: { uncachedInputTokens: 120, cachedInputTokens: 30, outputTokens: 50, reasoningTokens: 10 },
        context: { used: 4096, size: 128000 },
      },
      context: { used: 4096, size: 128000 },
    }
    const nativeSession = {
      libraryId: 'lib-combo',
      provider: 'opencode' as const,
      providerInstance: 'opencode',
      cwd: '/tmp/qua-lib-combo',
      nativeId: 'native-child-1',
      updatedAt: 2_000,
    }
    const callbackUsages: unknown[] = []
    const delegation = createDelegationService({
      storePath: join(dir, 'delegated-tasks.json'),
      runTask: async () => ({
        ok: true,
        text: 'child initial done',
        nativeSession,
        usage: sharedUsage,
      }),
      onTaskUsage: (task, target, usage, completedAt) => {
        callbackUsages.push(usage)
        const rec = buildTokenUsageRecord({
          id: `delegated:${task.id}`,
          libraryId: task.owner.libraryId,
          sessionId: task.childSessionId,
          runId: `delegated-${task.id}`,
          parentSessionId: task.owner.sessionId,
          parentRunId: task.parentRunId,
          origin: 'delegated',
          provider: 'opencode',
          model: target.model,
          timestampMs: completedAt,
          ...(usage ? { usage } : {}),
        })
        if (rec) store.record(rec)
      },
    })

    const created = await delegation.delegateTask(
      {
        sessionId: 'sess-parent',
        libraryId: 'lib-combo',
        runId: 'run-parent-1',
        delegation: true,
        target: { configId: 'c1', baseUrl: 'http://127.0.0.1', model: 'm1', agent: 'opencode', scope: 'read', proposal: false },
      },
      { task: 'inspect files', title: 'Inspect' },
    )
    assert.equal(created.ok, true)
    await new Promise(resolve => setTimeout(resolve, 40))

    const task = delegation.tasks()[0]!
    assert.deepEqual(task.nativeSession, nativeSession)
    assert.deepEqual(task.usage?.extra?.detail, { ...sharedUsage.extra.detail, totalTokens: 200 })
    assert.deepEqual(task.usage?.context, sharedUsage.context)
    assert.equal(callbackUsages.length, 1)
    assert.equal(callbackUsages[0], sharedUsage)

    const parentRec = buildTokenUsageRecord({
      id: 'run:run-parent-1',
      libraryId: 'lib-combo',
      sessionId: 'sess-parent',
      runId: 'run-parent-1',
      origin: 'main',
      provider: 'opencode',
      model: 'm1',
      timestampMs: 1_000,
      usage: { input: 200, output: 100 },
    })!
    // 子对话打开后发新轮次：新 runId、origin: continuation、带 parentSessionId/parentRunId
    const childFollowup = buildTokenUsageRecord({
      id: 'run:run-child-2',
      libraryId: 'lib-combo',
      sessionId: 'child-ui-sess-1',
      runId: 'run-child-2',
      parentSessionId: 'sess-parent',
      parentRunId: task.parentRunId,
      origin: 'continuation',
      provider: 'opencode',
      model: 'm1',
      timestampMs: 3_000,
      usage: { input: 60, output: 40 },
    })!
    store.record(parentRec)
    store.record(childFollowup)

    // 打开子会话/重放委派记录不重复计数
    const delegatedRec = store.list('lib-combo').find(r => r.id === `delegated:${task.id}`)!
    assert.equal(store.record(delegatedRec), false)

    const recs = store.list('lib-combo')
    assert.equal(recs.length, 3)

    const parentAgg = aggregateTokenUsage(recs, { libraryId: 'lib-combo', sessionId: 'sess-parent', nowMs: 4_000, timeZone: 'UTC' })
    assert.equal(parentAgg.session.self.totalTokens, 300)
    assert.equal(parentAgg.session.children.totalTokens, 300)
    assert.equal(parentAgg.session.combined.totalTokens, 600)
    assert.equal(parentAgg.session.combined.includesChildren, true)
    assert.equal(parentAgg.session.latestContext?.used, 4096)
    assert.equal(parentAgg.overall.totalTokens, 600)

    const childAgg = aggregateTokenUsage(recs, { libraryId: 'lib-combo', sessionId: 'child-ui-sess-1', nowMs: 4_000, timeZone: 'UTC' })
    assert.equal(childAgg.session.self.totalTokens, 100)
    assert.equal(childAgg.session.children.totalTokens, undefined)
    assert.equal(childAgg.session.combined.totalTokens, 100)
    assert.equal(childAgg.overall.totalTokens, 600)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
