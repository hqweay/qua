import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { acpInitializeParams } from '../src/core/ai/acp-handshake.ts'
import {
  applyAiSubagentEvent,
  normalizeAiSubagentEvent,
  normalizeAiSubagents,
  settleRunningAiSubagents,
  type AiSubagentInfo,
} from '../src/core/ai/subagents.ts'
import {
  applyAiStreamEvent,
  createAssistantStreamState,
  createCliStreamDecoder,
  type AiStreamEvent,
} from '../src/core/ai/stream.ts'
import {
  acpChildUpdateEvents,
  acpChildUpdateParams,
  acpClientCapabilities,
  acpUpdateEvents,
} from '../src/core/ai/acp.ts'
import { routeAcpChannelNotification } from '../electron/ai/agents.ts'
import { normalizeAssistantSessions } from '../src/core/ai/assistant-sessions.ts'
import { hasLateSubagentResult } from '../src/core/ai/subagent-carryover.ts'
import { assistantWorkPhase, assistantWorkStatusLine, assistantWorkSummary } from '../src/ui/overlay/assistant-work.ts'

test('子代理纯合并：流式累计、最终正文替换去重、重放幂等、只有状态不伪造正文', () => {
  let list: AiSubagentInfo[] = []
  list = applyAiSubagentEvent(list, { type: 'subagent', id: 'child-1', name: '调研', status: 'running' })
  list = applyAiSubagentEvent(list, { type: 'subagent', id: 'child-1', delta: '第一段' })
  list = applyAiSubagentEvent(list, { type: 'subagent', id: 'child-1', delta: '第二段' })
  assert.equal(list.length, 1)
  assert.equal(list[0]!.text, '第一段第二段')
  assert.equal(list[0]!.name, '调研')
  // 最终正文是权威值：替换流式累计，不能重复拼接
  list = applyAiSubagentEvent(list, { type: 'subagent', id: 'child-1', status: 'completed', text: '第一段第二段。' })
  assert.equal(list[0]!.text, '第一段第二段。')
  assert.equal(list[0]!.status, 'completed')
  // 重复最终事件幂等
  const again = applyAiSubagentEvent(list, { type: 'subagent', id: 'child-1', status: 'completed', text: '第一段第二段。' })
  assert.equal(again, list)
  // 终态之后迟到的 running 不得翻回
  list = applyAiSubagentEvent(list, { type: 'subagent', id: 'child-1', status: 'running' })
  assert.equal(list[0]!.status, 'completed')

  // 只有状态（失败且无正文）：正文保持空串，不伪造
  list = applyAiSubagentEvent(list, { type: 'subagent', id: 'child-2', status: 'failed' })
  const failed = list.find(item => item.id === 'child-2')
  assert.equal(failed?.status, 'failed')
  assert.equal(failed?.text, '')
  // 空事件与非法 id 不得透传
  assert.equal(normalizeAiSubagentEvent({ type: 'subagent', id: '' }), null)
  assert.equal(normalizeAiSubagentEvent({ type: 'subagent', id: 'x' }), null)
  assert.deepEqual(normalizeAiSubagents([{ id: 'child-1', status: 'bogus', text: '正文' }]), [
    { id: 'child-1', status: 'running', text: '正文' },
  ])
})

test('相同终态的完整结果只补空缺，不改状态、计划、名称或已有结果', () => {
  const done: AiSubagentInfo[] = [{ id: 'child', status: 'completed', text: '', name: '核对', completedAt: 30 }]
  const result = applyAiSubagentEvent(done, {
    type: 'subagent', id: 'child', status: 'completed', text: '三条出处', name: '迟到改名',
  })
  assert.deepEqual(result, [{ ...done[0], text: '三条出处' }])
  assert.equal(applyAiSubagentEvent(result, { type: 'subagent', id: 'child', status: 'completed', text: '重复' }), result)
  assert.equal(applyAiSubagentEvent(done, { type: 'subagent', id: 'child', status: 'failed', error: '无效' }), done)
  const failed: AiSubagentInfo[] = [{ id: 'err', status: 'failed', text: '' }]
  assert.deepEqual(applyAiSubagentEvent(failed, { type: 'subagent', id: 'err', status: 'failed', error: '缺少原文' }),
    [{ ...failed[0], error: '缺少原文' }])
})

test('子代理计划与模型：快照规范化、显式清除、终态拒绝迟到更新，restart 才建立新生命周期', () => {
  const plan = { steps: [{ step: '检查证据', status: 'in_progress' as const }] }
  let list: AiSubagentInfo[] = applyAiSubagentEvent([], {
    type: 'subagent', id: 'child-plan', status: 'running', model: '  model-x\nfast  ', plan,
  })
  assert.equal(list[0]!.model, 'model-x fast')
  assert.deepEqual(list[0]!.plan, plan)

  list = applyAiSubagentEvent(list, { type: 'subagent', id: 'child-plan', status: 'completed', text: '旧结果' })
  const terminal = applyAiSubagentEvent(list, {
    type: 'subagent', id: 'child-plan', delta: '迟到', model: 'other', plan: null,
  })
  assert.equal(terminal, list, '终态后普通增量/元数据不能改动结果或计划')
  assert.equal(terminal[0]!.text, '旧结果')
  assert.deepEqual(terminal[0]!.plan, plan)

  list = applyAiSubagentEvent(list, { type: 'subagent', id: 'child-plan', restart: true, model: 'model-y' })
  assert.equal(list[0]!.status, 'running')
  assert.equal(list[0]!.text, '')
  assert.equal(list[0]!.plan, undefined)
  assert.equal(list[0]!.model, 'model-y')
  list = applyAiSubagentEvent(list, { type: 'subagent', id: 'child-plan', plan: null })
  assert.equal(list[0]!.plan, undefined)
})

test('父轮结束但子代理没有报告结果：记为 unreported 并保持终态，只有 restart 可重开', () => {
  const running = applyAiSubagentEvent([], { type: 'subagent', id: 'child-open', status: 'running', text: '部分进度' })
  const unreported = settleRunningAiSubagents(running, 'unreported', 500)
  assert.equal(unreported[0]?.status, 'unreported')
  assert.equal(unreported[0]?.text, '部分进度', '保留已观察的部分正文，不宣称成功')
  assert.equal(unreported[0]?.completedAt, 500)
  assert.equal(hasLateSubagentResult(unreported[0]!), false, 'unknown child outcome cannot wake the parent with a fabricated result')
  assert.equal(applyAiSubagentEvent(unreported, { type: 'subagent', id: 'child-open', status: 'running' }), unreported,
    '迟到普通进度不得复活父轮已收口的未知结果')
  assert.equal(applyAiSubagentEvent(unreported, { type: 'subagent', id: 'child-open', restart: true })[0]?.status, 'running')

  const reported = settleRunningAiSubagents([
    { id: 'done', status: 'completed', text: 'ok' },
    { id: 'failed', status: 'failed', text: '', error: 'explicit failure' },
  ], 'unreported', 600)
  assert.deepEqual(reported.map(item => item.status), ['completed', 'failed'], 'explicit provider terminal states remain unchanged')
})

test('流式状态：子代理事件不进入主回答正文', () => {
  let state = createAssistantStreamState()
  state = applyAiStreamEvent(state, { type: 'text', delta: '主回答' })
  state = applyAiStreamEvent(state, { type: 'subagent', id: 'child-1', delta: '子回复' })
  state = applyAiStreamEvent(state, { type: 'subagent', id: 'child-1', status: 'completed' })
  assert.equal(state.text, '主回答')
  assert.equal(state.subagents[0]!.text, '子回复')
  assert.equal(state.subagents[0]!.status, 'completed')
  const reset = applyAiStreamEvent(state, { type: 'reset' })
  assert.deepEqual(reset.subagents, [])
})

test('Claude 解码：task 生命周期与 parent_tool_use_id 子帧归入子代理，不混入主回答', () => {
  const decoder = createCliStreamDecoder('claude')
  const events = [
    { type: 'system', subtype: 'task_started', task_id: 't1', tool_use_id: 'toolu_1', description: '查资料' },
    { type: 'system', subtype: 'task_progress', task_id: 't1', description: '读取中' },
    { type: 'stream_event', parent_tool_use_id: 'toolu_1', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '子代理正文' } } },
    { type: 'assistant', parent_tool_use_id: 'toolu_1', message: { content: [{ type: 'text', text: '子代理正文' }] } },
    { type: 'system', subtype: 'task_notification', task_id: 't1', status: 'completed', summary: '子代理最终结论' },
    { type: 'assistant', message: { content: [{ type: 'text', text: '主回答' }] } },
    { type: 'result', subtype: 'success', result: '主回答', usage: { output_tokens: 5 } },
  ]
  const out: AiStreamEvent[] = []
  for (const event of events) out.push(...decoder.push(`${JSON.stringify(event)}\n`))
  out.push(...decoder.end())
  assert.equal(decoder.text(), '主回答')
  const state = out.reduce(applyAiStreamEvent, createAssistantStreamState())
  assert.equal(state.text, '主回答')
  assert.equal(state.subagents.length, 1)
  assert.equal(state.subagents[0]!.id, 't1')
  assert.equal(state.subagents[0]!.name, '查资料')
  assert.equal(state.subagents[0]!.status, 'completed')
  assert.equal(state.subagents[0]!.text, '子代理最终结论')
})

test('Claude 解码：只有失败状态时明确无正文，不伪造', () => {
  const decoder = createCliStreamDecoder('claude')
  const out: AiStreamEvent[] = []
  out.push(...decoder.push(`${JSON.stringify({ type: 'system', subtype: 'task_started', task_id: 't2', description: '整理' })}\n`))
  out.push(...decoder.push(`${JSON.stringify({ type: 'system', subtype: 'task_notification', task_id: 't2', status: 'failed' })}\n`))
  out.push(...decoder.push(`${JSON.stringify({ type: 'result', subtype: 'success', result: '主回答' })}\n`))
  out.push(...decoder.end())
  const state = out.reduce(applyAiStreamEvent, createAssistantStreamState())
  assert.equal(state.text, '主回答')
  assert.equal(state.subagents[0]!.status, 'failed')
  assert.equal(state.subagents[0]!.text, '')
})

test('Codex 解码：collabAgentToolCall/subAgentActivity 的进度与结果，子线程正文不混入主回答', () => {
  const decoder = createCliStreamDecoder('codex')
  const lines = [
    { type: 'item.completed', item: { type: 'subAgentActivity', id: 'a1', kind: 'started', agentThreadId: 'thr-1', agentPath: '/root/alpha' } },
    { type: 'item.completed', item: { type: 'agent_message', id: 'm1', text: '主回答' } },
    { type: 'item.completed', threadId: 'thr-1', item: { type: 'agent_message', id: 'm2', text: '子线程正文' } },
    { type: 'item.completed', item: { type: 'collabAgentToolCall', id: 'call1', tool: 'wait', status: 'completed', receiverThreadIds: [], agentsStates: { 'thr-1': { status: 'completed', message: '子代理结果' } } } },
  ]
  const out: AiStreamEvent[] = []
  for (const line of lines) out.push(...decoder.push(`${JSON.stringify(line)}\n`))
  out.push(...decoder.end())
  const state = out.reduce(applyAiStreamEvent, createAssistantStreamState())
  // 主正文只取 agent_message 主线程条目，不取子线程/子结果
  assert.equal(decoder.text(), '主回答')
  assert.equal(state.text, '主回答')
  const child = state.subagents.find(item => item.id === 'thr-1')!
  assert.equal(child.name, '/root/alpha')
  assert.equal(child.status, 'completed')
  assert.equal(child.text, '子代理结果')
})

test('Codex 解码：只有状态没有 message 时不伪造子代理正文', () => {
  const decoder = createCliStreamDecoder('codex')
  const out: AiStreamEvent[] = []
  out.push(...decoder.push(`${JSON.stringify({ type: 'item.completed', item: { type: 'collabAgentToolCall', id: 'sp', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['thr-9'], agentsStates: { 'thr-9': { status: 'errored', message: null } } } })}\n`))
  out.push(...decoder.end())
  const state = out.reduce(applyAiStreamEvent, createAssistantStreamState())
  const child = state.subagents.find(item => item.id === 'thr-9')!
  assert.equal(child.status, 'failed')
  assert.equal(child.text, '')
})

test('OpenCode ACP 工作池初始化也声明子会话能力，否则常驻进程不推送 child_update', () => {
  const source = readFileSync(new URL('../electron/ai/agents.ts', import.meta.url), 'utf8')
  assert.match(source, /acpWorkerCall\(self, 'initialize', acpInitializeParams\(protocolVersion\)\)/)
  assert.deepEqual(acpInitializeParams(1).clientCapabilities, acpClientCapabilities())
  assert.deepEqual(acpInitializeParams(1, true).clientCapabilities, {})
})

test('OpenCode ACP children：客户端声明扩展、child_update 解析与子元数据路由', () => {
  assert.deepEqual(acpClientCapabilities(), { _meta: { 'opencode/child-session-updates': true } })
  const params = {
    rootSessionId: 'root-1',
    childSessionId: 'child-1',
    parentSessionId: 'root-1',
    depth: 1,
    title: '/root/explore',
    type: 'update',
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '子答复' },
      _meta: { 'opencode/child-session': { id: 'child-1', parentID: 'root-1', depth: 1 } },
    },
  }
  assert.deepEqual(acpChildUpdateParams(params), {
    rootSessionId: 'root-1',
    childSessionId: 'child-1',
    parentSessionId: 'root-1',
    depth: 1,
    title: '/root/explore',
    type: 'update',
    update: params.update,
  })
  assert.equal(acpChildUpdateParams({ rootSessionId: '', childSessionId: 'c' }), null)
  assert.equal(acpChildUpdateParams({ rootSessionId: 'r' }), null)
  assert.deepEqual(acpChildUpdateEvents(params), [
    { type: 'subagent', id: 'child-1', name: '/root/explore', delta: '子答复' },
  ])
  assert.deepEqual(acpChildUpdateEvents({
    ...params,
    update: { sessionUpdate: 'tool_call', toolCallId: 'child-1:call-1', title: 'read', status: 'in_progress' },
  }), [{ type: 'subagent', id: 'child-1', name: '/root/explore', status: 'running' }])
  assert.deepEqual(acpChildUpdateEvents({ rootSessionId: 'root-1', childSessionId: 'child-1', type: 'closed' }), [])
  // session/update 带子会话元数据时也归子代理，不当作主回答增量
  assert.deepEqual(acpUpdateEvents({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: '子答复' },
    _meta: { 'opencode/child-session': { id: 'child-2', parentID: 'root-1', depth: 1, title: '子会话' } },
  }, () => 'tool'), [{ type: 'subagent', id: 'child-2', name: '子会话', delta: '子答复' }])
})

test('ACP 两个父会话并发：各只收自己 rootSessionId 的子事件，未知/他父子事件丢弃', async () => {
  const { runAgentChat } = await import('../src/core/ai/agents.ts')
  type AcpHandle = { write: (text: string) => void; close: () => void; result: Promise<unknown> }
  const runSession = async (label: string, ownRoot: string, otherRoot: string, sendCross: (send: (obj: unknown) => void) => void) => {
    const events: AiStreamEvent[] = []
    const ops = {
      platform: 'win32' as const,
      home: '/home/u',
      env: {},
      join: (...parts: string[]) => parts.join('/'),
      exists: () => false,
      readText: () => undefined,
      resolveExecutable: () => 'C:/bin/opencode.exe',
      run: async () => ({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' as const }),
      createTempDir: () => '/tmp/qua-acp-work',
      removeTempDir: () => {},
      runAcp: (_file: string, _args: readonly string[], options: { onStdout?: (chunk: string) => void }): AcpHandle => {
        let resolveResult!: (value: unknown) => void
        const result = new Promise((resolve) => { resolveResult = resolve })
        const send = (obj: unknown): void => { options.onStdout?.(`${JSON.stringify(obj)}\n`) }
        return {
          write: (text: string): void => {
            for (const line of text.split('\n')) {
              if (line.trim() === '') continue
              const msg = JSON.parse(line) as Record<string, unknown>
              const id = msg.id
              queueMicrotask(() => {
                if (msg.method === 'initialize') {
                  send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
                  return
                }
                if (msg.method === 'session/new') {
                  send({ jsonrpc: '2.0', id, result: { sessionId: ownRoot, configOptions: [] } })
                  return
                }
                if (msg.method === 'session/set_config_option') {
                  send({ jsonrpc: '2.0', id, result: { configOptions: [] } })
                  return
                }
                if (msg.method === 'session/prompt') {
                  // 本父会话自己的子事件
                  send({
                    jsonrpc: '2.0',
                    method: 'opencode/session/child_update',
                    params: {
                      rootSessionId: ownRoot, childSessionId: `child-${label}`, parentSessionId: ownRoot,
                      depth: 1, title: `子-${label}`, type: 'update',
                      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `子回复-${label}` } },
                    },
                  })
                  sendCross(send)
                  // 主回答只来自本父会话 session/update
                  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: ownRoot, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `主-${label}` } } } })
                  send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
                }
              })
            }
          },
          close: () => { resolveResult({ ok: false, code: null, stdout: '', stderr: '', waited: true, waitedMs: 1 }) },
          result,
        }
      },
    }
    const res = await runAgentChat({
      agent: 'opencode', model: 'opencode/m', user: `USER-${label}`,
      onEvent: (event: AiStreamEvent) => events.push(event),
    }, ops as never)
    return { res, events, state: events.reduce(applyAiStreamEvent, createAssistantStreamState()) }
  }
  const [a, b] = await Promise.all([
    runSession('A', 'root-A', 'root-B', send => {
      // 他父会话的根更新、他父子会话更新、完全未知 sid 都不得透传
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'root-B', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '污染B' } } } })
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'unknown-root', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '未知' } } } })
      send({ jsonrpc: '2.0', method: 'opencode/session/child_update', params: { rootSessionId: 'root-B', childSessionId: 'child-B', type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '污染' } } } })
      send({ jsonrpc: '2.0', method: 'opencode/session/child_update', params: { rootSessionId: 'unknown-root', childSessionId: 'child-X', type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '未知' } } } })
    }),
    runSession('B', 'root-B', 'root-A', send => {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'root-A', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '污染A' } } } })
      send({ jsonrpc: '2.0', method: 'opencode/session/child_update', params: { rootSessionId: 'root-A', childSessionId: 'child-A', type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '污染' } } } })
    }),
  ])
  assert.deepEqual(a.res, { ok: true, text: '主-A' })
  assert.deepEqual(b.res, { ok: true, text: '主-B' })
  assert.equal(a.state.text, '主-A')
  assert.equal(b.state.text, '主-B')
  assert.deepEqual(a.state.subagents.map(item => [item.id, item.name, item.text]), [['child-A', '子-A', '子回复-A']])
  assert.deepEqual(b.state.subagents.map(item => [item.id, item.name, item.text]), [['child-B', '子-B', '子回复-B']])
})

test('历史保留：子代理正文与状态随消息归一化落盘往返，非法项丢弃', () => {
  const state = normalizeAssistantSessions({
    sessions: [{
      id: 's1', createdAt: 1, updatedAt: 2, draft: '', materials: { kind: 'explicit', scope: [] },
      attachments: [], selectedModel: '', permission: 'read', reasoningTarget: '', reasoningSelected: '',
      messages: [{
        question: '问', text: '主回答', sources: [],
        subagents: [
          { id: 'child-1', name: '调研', status: 'completed', text: '子代理最终结论' },
          { id: 'child-2', status: 'failed', text: '' },
          { id: '', status: 'completed', text: '坏' },
          { id: 'child-1', status: 'completed', text: '重复' },
        ],
      }],
    }],
  })
  assert.equal(state.sessions.length, 1)
  const message = state.sessions[0]!.messages[0]!
  assert.deepEqual(message.subagents, [
    { id: 'child-1', name: '调研', status: 'completed', text: '子代理最终结论' },
    { id: 'child-2', status: 'failed', text: '' },
  ])
  assert.equal(message.text, '主回答')
})

test('展示：运行中子代理进入工作快照阶段与摘要，完成/失败后仍可见', () => {
  const base = { text: '主回答', reasoning: '', tools: [] }
  const running = [
    { id: 'child-1', name: '调研', status: 'running' as const, text: '' },
  ]
  assert.equal(assistantWorkPhase({ ...base, subagents: running }), 'tool')
  assert.equal(assistantWorkStatusLine({ ...base, active: true, subagents: running }), '正在运行子代理 调研…')
  assert.match(assistantWorkSummary({ ...base, active: true, startedAt: 0, subagents: running }, 1500), /1/)
  const done = [{ id: 'child-1', name: '调研', status: 'completed' as const, text: '子代理最终结论' }]
  assert.equal(assistantWorkPhase({ ...base, subagents: done }), 'answer')
})

test('ACP 已结束通道：父轮完成后到达的子更新不得投递或重开通道', async () => {
  const { runAgentChat } = await import('../src/core/ai/agents.ts')
  const events: AiStreamEvent[] = []
  let sendLate: ((obj: unknown) => void) | null = null
  const ops = {
    platform: 'win32' as const, home: '/home/u', env: {},
    join: (...parts: string[]) => parts.join('/'),
    exists: () => false, readText: () => undefined,
    resolveExecutable: () => 'C:/bin/opencode.exe',
    run: async () => ({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' as const }),
    createTempDir: () => '/tmp/qua-acp-work', removeTempDir: () => {},
    runAcp: (_file: string, _args: readonly string[], options: { onStdout?: (chunk: string) => void }) => {
      let resolveResult!: (value: unknown) => void
      const result = new Promise((resolve) => { resolveResult = resolve })
      const send = (obj: unknown): void => { options.onStdout?.(`${JSON.stringify(obj)}\n`) }
      sendLate = send
      return {
        write: (text: string): void => {
          for (const line of text.split('\n')) {
            if (line.trim() === '') continue
            const msg = JSON.parse(line) as Record<string, unknown>
            const id = msg.id
            queueMicrotask(() => {
              if (msg.method === 'initialize') { send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } }); return }
              if (msg.method === 'session/new') { send({ jsonrpc: '2.0', id, result: { sessionId: 'root-late', configOptions: [] } }); return }
              if (msg.method === 'session/set_config_option') { send({ jsonrpc: '2.0', id, result: { configOptions: [] } }); return }
              if (msg.method === 'session/prompt') {
                send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'root-late', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '主回答' } } } })
                send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
                setTimeout(() => {
                  sendLate?.({
                    jsonrpc: '2.0', method: 'opencode/session/child_update',
                    params: {
                      rootSessionId: 'root-late', childSessionId: 'child-late', type: 'update',
                      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '父轮后迟到结果' } },
                    },
                  })
                }, 5)
              }
            })
          }
        },
        close: () => { resolveResult({ ok: false, code: null, stdout: '', stderr: '', waited: true, waitedMs: 1 }) },
        result,
      }
    },
  }
  const res = await runAgentChat({
    agent: 'opencode', model: 'opencode/m', user: 'USER',
    onEvent: (event: AiStreamEvent) => events.push(event),
  }, ops as never)
  assert.equal(res.ok, true)
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(events.some(event => event.type === 'subagent' && event.id === 'child-late'), false)
  let state = createAssistantStreamState()
  for (const event of events) state = applyAiStreamEvent(state, event)
  assert.deepEqual(state.subagents, [])
})

test('ACP 工作池通道门禁：两个父会话同时存在时只投递本通道已证实父子事件', () => {
  const deliveredA: string[] = []
  const deliveredB: string[] = []
  const channelA = { sessionIds: new Set(['root-A']), settled: false, deliver: (line: string) => deliveredA.push(line) }
  const channelB = { sessionIds: new Set(['root-B']), settled: false, deliver: (line: string) => deliveredB.push(line) }
  const rootUpdateA = { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'root-A', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a' } } } }
  const rootUpdateB = { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'root-B', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'b' } } } }
  const childUpdateA = { jsonrpc: '2.0', method: 'opencode/session/child_update', params: { rootSessionId: 'root-A', childSessionId: 'child-A', type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ca' } } } }
  const childUpdateB = { jsonrpc: '2.0', method: 'opencode/session/child_update', params: { rootSessionId: 'root-B', childSessionId: 'child-B', type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'cb' } } } }
  const unknownChild = { jsonrpc: '2.0', method: 'opencode/session/child_update', params: { rootSessionId: 'root-X', childSessionId: 'child-X', type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } } } }
  const malformedChild = { jsonrpc: '2.0', method: 'opencode/session/child_update', params: { childSessionId: 'child-A', type: 'update', update: {} } }

  assert.equal(routeAcpChannelNotification(childUpdateA, channelA), `${JSON.stringify(childUpdateA)}\n`)
  assert.equal(routeAcpChannelNotification(childUpdateA, channelB), null)
  assert.equal(routeAcpChannelNotification(childUpdateB, channelB), `${JSON.stringify(childUpdateB)}\n`)
  assert.equal(routeAcpChannelNotification(childUpdateB, channelA), null)
  assert.equal(routeAcpChannelNotification(rootUpdateA, channelA), `${JSON.stringify(rootUpdateA)}\n`)
  assert.equal(routeAcpChannelNotification(rootUpdateA, channelB), null)
  assert.equal(routeAcpChannelNotification(rootUpdateB, channelB), `${JSON.stringify(rootUpdateB)}\n`)
  assert.equal(routeAcpChannelNotification(unknownChild, channelA), null)
  assert.equal(routeAcpChannelNotification(unknownChild, channelB), null)
  assert.equal(routeAcpChannelNotification(malformedChild, channelA), null)
  assert.equal(routeAcpChannelNotification({ jsonrpc: '2.0', method: 'session/update', params: { update: {} } }, channelA), null)
  // 已结束通道不再投递
  const settled = { sessionIds: new Set(['root-A']), settled: true, deliver: (_line: string) => { throw new Error('should not deliver') } }
  assert.equal(routeAcpChannelNotification(childUpdateA, settled), null)
  assert.equal(deliveredA.length, 0)
  assert.equal(deliveredB.length, 0)
})
