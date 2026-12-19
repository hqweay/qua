import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ACP_PROTOCOL_VERSION,
  acpPermissionAllowOption,
  acpReasoningConfigOption,
  acpUpdateEvents,
  parseAcpLine,
} from '../src/core/ai/acp.ts'
import {
  runAgentChat,
  type AgentAcpHandle,
  type AgentHostOps,
  type AgentRunOptions,
  type AgentRunResult,
} from '../src/core/ai/agents.ts'
import type { AiStreamEvent } from '../src/core/ai/stream.ts'

test('ACP 纯映射：thought/message 分片 → reasoning/text 增量，未知更新忽略', () => {
  const next = () => 'fallback'
  assert.deepEqual(
    acpUpdateEvents({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想' } }, next),
    [{ type: 'reasoning', delta: '想' }],
  )
  assert.deepEqual(
    acpUpdateEvents({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答' } }, next),
    [{ type: 'text', delta: '答' }],
  )
  assert.deepEqual(acpUpdateEvents({ sessionUpdate: 'usage_update', used: 1 }, next), [])
  assert.deepEqual(acpUpdateEvents(null, next), [])
})

test('ACP 纯映射：tool_call/tool_call_update 状态、参数、内容输出与失败兜底', () => {
  let seq = 0
  const next = () => `acp-tool-${++seq}`
  assert.deepEqual(
    acpUpdateEvents({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'read',
      status: 'pending',
      rawInput: { path: 'a.md' },
    }, next),
    [{ type: 'tool', id: 'call-1', name: 'read', status: 'running', args: '{"path":"a.md"}' }],
  )
  assert.deepEqual(
    acpUpdateEvents({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: '内容 A' } }],
      rawOutput: { metadata: { truncated: false } },
    }, next),
    [{ type: 'tool', id: 'call-1', status: 'success', output: '内容 A' }],
  )
  assert.deepEqual(
    acpUpdateEvents({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'failed' }, next),
    [{ type: 'tool', id: 'call-1', status: 'failed', error: 'tool failed' }],
  )
  assert.deepEqual(
    acpUpdateEvents({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'cancelled' }, next),
    [{ type: 'tool', id: 'call-1', status: 'denied' }],
  )
})

test('ACP 纯映射：权限允许项、effort 配置选项与 JSON 行解析', () => {
  assert.equal(acpPermissionAllowOption({
    options: [
      { optionId: 'reject', kind: 'reject_once' },
      { optionId: 'allow', kind: 'allow_once' },
    ],
  }), 'allow')
  assert.equal(acpPermissionAllowOption({ options: [{ optionId: 'x', name: 'x' }] }), null)
  assert.deepEqual(
    acpReasoningConfigOption([
      { id: 'model', type: 'select', options: [{ value: 'p/m' }] },
      { id: 'effort', type: 'select', category: 'thought_level', options: [{ value: 'low' }, { value: 'high' }] },
    ], 'high'),
    { configId: 'effort', value: 'high' },
  )
  assert.equal(acpReasoningConfigOption([{ id: 'effort', type: 'select', options: [{ value: 'low' }] }], 'high'), null)
  assert.equal(parseAcpLine('not json'), null)
  assert.deepEqual(parseAcpLine(' {"jsonrpc":"2.0","id":1,"result":{}} '), { jsonrpc: '2.0', id: 1, result: {} })
})

interface AcpHarness {
  ops: AgentHostOps
  calls: { file: string; args: readonly string[]; opts: AgentRunOptions }[]
  requests: Record<string, unknown>[]
  closed: number[]
  onStdout: (chunk: string) => void
}

function makeAcpHarness(script: (ctx: {
  index: number
  msg: Record<string, unknown>
  send: (obj: unknown) => void
  finish: (result: AgentRunResult) => void
  opts: AgentRunOptions
}) => void): AcpHarness {
  const calls: AcpHarness['calls'] = []
  const requests: Record<string, unknown>[] = []
  const closed: number[] = []
  let index = 0
  let currentOpts: AgentRunOptions | null = null
  const ops: AgentHostOps = {
    platform: 'win32',
    home: '/home/u',
    env: {},
    join: (...parts) => parts.join('/'),
    exists: () => false,
    readText: () => undefined,
    resolveExecutable: () => 'C:/bin/opencode.exe',
    run: async () => ({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }),
    createTempDir: () => '/tmp/qua-acp-work',
    removeTempDir: () => {},
    runAcp: (file, args, options): AgentAcpHandle => {
      const myIndex = index++
      calls.push({ file, args, opts: options })
      currentOpts = options
      let resolveResult!: (result: AgentRunResult) => void
      let settled = false
      const finished = new Promise<AgentRunResult>((resolve) => {
        resolveResult = (result) => {
          if (settled) return
          settled = true
          resolve(result)
        }
      })
      const send = (obj: unknown): void => {
        options.onStdout?.(JSON.stringify(obj) + '\n')
      }
      return {
        write: (text: string): void => {
          for (const line of text.split('\n')) {
            if (line.trim() === '') continue
            const msg = JSON.parse(line) as Record<string, unknown>
            requests.push(msg)
            queueMicrotask(() => {
              if (!settled) script({ index: myIndex, msg, send, finish: resolveResult, opts: options })
            })
          }
        },
        close: (): void => {
          closed.push(myIndex)
          resolveResult({ ok: false, code: null, stdout: '', stderr: '', waited: true, waitedMs: 42 })
        },
        result: finished,
      }
    },
  }
  return {
    ops,
    calls,
    requests,
    closed,
    onStdout: (chunk) => currentOpts?.onStdout?.(chunk),
  }
}

test('runAgentChat OpenCode 流式：走 ACP JSON-RPC，思考/回答/工具增量实时回调并按序落定', async () => {
  const events: AiStreamEvent[] = []
  let configContent: Record<string, unknown> | null = null
  let sessionCwd = ''
  const harness = makeAcpHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      assert.equal((msg.params as { protocolVersion?: number }).protocolVersion, ACP_PROTOCOL_VERSION)
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentInfo: { name: 'OpenCode', version: '2.6.3' } } })
      return
    }
    if (msg.method === 'session/new') {
      sessionCwd = String((msg.params as { cwd?: string }).cwd ?? '')
      send({
        jsonrpc: '2.0',
        id,
        result: {
          sessionId: 'sess-1',
          configOptions: [
            { id: 'model', type: 'select', options: [{ value: 'opencode/deepseek-v4.1-flash-free' }] },
            { id: 'effort', type: 'select', category: 'thought_level', options: [{ value: 'high' }] },
          ],
        },
      })
      return
    }
    if (msg.method === 'session/set_config_option') {
      const params = msg.params as { configId?: string; value?: string }
      send({
        jsonrpc: '2.0',
        id,
        result: {
          configOptions: [
            { id: 'model', type: 'select', options: [{ value: 'opencode/deepseek-v4.1-flash-free' }] },
            { id: 'effort', type: 'select', category: 'thought_level', options: [{ value: 'high' }] },
          ],
          applied: params.configId,
          value: params.value,
        },
      })
      return
    }
    if (msg.method === 'session/prompt') {
      const params = msg.params as { sessionId?: string; prompt?: { type?: string; text?: string }[] }
      assert.equal(params.sessionId, 'sess-1')
      assert.equal(params.prompt?.[0]?.text, 'SYS\n\nUSER')
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先想' } } } })
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '再想' } } } })
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答' } } } })
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'read', status: 'pending' } } })
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '案' } } } })
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] } } })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const res = await runAgentChat({
    agent: 'opencode',
    model: 'opencode/deepseek-v4.1-flash-free',
    system: 'SYS',
    user: 'USER',
    reasoning: 'high',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 'secret-tok' },
    onEvent: (event) => events.push(event),
  }, harness.ops)
  // runAgentChat does not expose onStats; use request opts for env checks below
  assert.deepEqual(res, { ok: true, text: '答案' })
  assert.equal(harness.calls.length, 1)
  assert.equal(harness.calls[0]!.file, 'C:/bin/opencode.exe')
  assert.deepEqual(harness.calls[0]!.args, ['acp'])
  assert.equal(harness.calls[0]!.opts.cwd, '/tmp/qua-acp-work')
  assert.equal(sessionCwd, '/tmp/qua-acp-work')
  const env = harness.calls[0]!.opts.env ?? {}
  configContent = JSON.parse(String(env.OPENCODE_CONFIG_CONTENT ?? '{}')) as Record<string, unknown>
  assert.equal(configContent.model, undefined, '模型改为会话级 set_config_option，不固化到常驻进程环境')
  assert.equal(configContent.permission && (configContent.permission as Record<string, unknown>)['*'], 'allow')
  assert.equal(configContent.permission && (configContent.permission as Record<string, unknown>).shell, 'deny')
  assert.equal(env.QUA_API_TOKEN, undefined, 'per-run MCP token 不驻留常驻进程环境')
  assert.equal(String(env.OPENCODE_CONFIG_CONTENT ?? '').includes('secret-tok'), false)
  const newParams = harness.requests[1]!.params as { cwd?: string; mcpServers?: unknown[] }
  assert.deepEqual(newParams.mcpServers, [{
    name: 'qua',
    type: 'http',
    url: 'http://127.0.0.1:9/mcp',
    headers: [{ name: 'Authorization', value: 'Bearer secret-tok' }],
  }], 'MCP 服务器按会话参数传入，令牌不写进程环境')
  const methods = harness.requests.map(r => r.method)
  assert.deepEqual(methods, ['initialize', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt'])
  assert.deepEqual(harness.requests[2]!.params, { sessionId: 'sess-1', configId: 'model', value: 'opencode/deepseek-v4.1-flash-free' })
  assert.deepEqual(harness.requests[3]!.params, { sessionId: 'sess-1', configId: 'effort', value: 'high' })
  assert.deepEqual(events.map(e => e.type), ['reasoning', 'reasoning', 'text', 'tool', 'text', 'tool'])
  assert.deepEqual(events[0], { type: 'reasoning', delta: '先想' })
  assert.deepEqual(events[1], { type: 'reasoning', delta: '再想' })
  assert.deepEqual(events[2], { type: 'text', delta: '答' })
  assert.deepEqual(events[4], { type: 'text', delta: '案' })
  assert.equal(events[5]!.type === 'tool' && events[5]!.status, 'success')
  assert.deepEqual(harness.closed, [0])
})

test('runAgentChat OpenCode 流式：OpenCode Go 免费额度拒绝归为 quota，不再显示端点认不出', async () => {
  const harness = makeAcpHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 'sess-quota', configOptions: [] } })
      return
    }
    if (msg.method === 'session/set_config_option') {
      send({ jsonrpc: '2.0', id, result: { configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: 'Internal error: OpenCode Go is active. Switch to an OpenCode Go model to keep going.',
          data: { errorName: 'FreeLimitGoActiveError' },
        },
      })
    }
  })
  const res = await runAgentChat({
    agent: 'opencode',
    model: 'opencode/deepseek-v4.1-flash-free',
    user: 'hi',
    onEvent: () => {},
  }, harness.ops)
  assert.deepEqual(res, { ok: false, reason: 'quota' })
})

test('runAgentChat OpenCode 流式：ACP 权限请求自动选允许项；取消 stopReason 不重试', async () => {
  const events: AiStreamEvent[] = []
  const harness = makeAcpHarness(({ index, msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ id, jsonrpc: '2.0', result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ id, jsonrpc: '2.0', result: { sessionId: 's', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      if (index === 0) {
        send({
          jsonrpc: '2.0',
          id: 77,
          method: 'session/request_permission',
          params: { sessionId: 's', options: [{ optionId: 'no', kind: 'reject_once' }, { optionId: 'yes', kind: 'allow_once' }] },
        })
        setTimeout(() => {
          send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } })
        }, 10)
        return
      }
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '完成' } } } })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const res = await runAgentChat({
    agent: 'opencode',
    model: 'default',
    user: 'hi',
    onEvent: (event) => events.push(event),
  }, harness.ops)
  assert.deepEqual(res, { ok: false, reason: 'cancelled' })
  assert.equal(harness.calls.length, 1)
  const permReply = harness.requests.find(r => r.id === 77)
  assert.deepEqual(permReply, { jsonrpc: '2.0', id: 77, result: { outcome: { outcome: 'selected', optionId: 'yes' } } })
  assert.equal(events.length, 0)
})

test('runAgentChat OpenCode 流式：ACP 进程意外退出按 connection-interrupted 重试一次并先发 reset/status', async () => {
  const events: AiStreamEvent[] = []
  const harness = makeAcpHarness(({ index, msg, send, finish }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ id, jsonrpc: '2.0', result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ id, jsonrpc: '2.0', result: { sessionId: 's', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      if (index === 0) {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '半截' } } } })
        finish({ ok: false, code: 1, stdout: '', stderr: '' })
        return
      }
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '重试成功' } } } })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const res = await runAgentChat({
    agent: 'opencode',
    model: 'default',
    user: 'hi',
    onEvent: (event) => events.push(event),
  }, harness.ops)
  assert.deepEqual(res, { ok: true, text: '重试成功' })
  assert.equal(harness.calls.length, 2)
  assert.deepEqual(events.map(e => e.type), ['reasoning', 'reset', 'status', 'text'])
  assert.deepEqual(events[1], { type: 'reset' })
  assert.deepEqual(events[2], { type: 'status', state: 'reconnecting' })
  assert.deepEqual(events[3], { type: 'text', delta: '重试成功' })
})
