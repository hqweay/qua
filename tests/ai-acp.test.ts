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
  sessionScopes: string[]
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
  const sessionScopes: string[] = []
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
    writeTempFile: (() => {
      let tempSeq = 0
      return () => `/tmp/qua-acp-temp-${++tempSeq}`
    })(),
    removeTempFile: () => {},
    writeWorkFile: () => true,
    removeWorkFile: () => {},
    ensureSessionDir: (scope) => {
      sessionScopes.push(scope)
      return '/tmp/qua-native-session'
    },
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
              if (settled) return
              try {
                script({ index: myIndex, msg, send, finish: resolveResult, opts: options })
              } catch (error) {
                resolveResult({ ok: false, code: null, stdout: '', stderr: `ACP test script failed: ${String(error)}` })
                throw error
              }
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
    sessionScopes,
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
      assert.equal(params.prompt?.[0]?.text, 'USER')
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

test('runAgentChat OpenCode 流式：ACP 权限请求在明确确认后选本次允许；取消 stopReason 不重试', async () => {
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
          params: { sessionId: 's', toolCall: { title: 'Read outline' }, options: [{ optionId: 'no', kind: 'reject_once' }, { optionId: 'yes', kind: 'allow_once' }] },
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
    requestPermission: async title => title === 'Read outline',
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

const nativeBinding = (overrides: Record<string, unknown> = {}) => ({
  provider: 'opencode-acp',
  providerInstance: 'opencode:cfg-a',
  libraryId: 'lib-a',
  cwd: '/tmp/qua-native-session',
  nativeId: 'native-1',
  updatedAt: 1,
  ...overrides,
})

test('原生 ACP 新建：稳定 cwd、无历史省略、session/new 返回 created 绑定', async () => {
  const events: AiStreamEvent[] = []
  const harness = makeAcpHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      const params = msg.params as { cwd?: string; mcpServers?: unknown[] }
      assert.equal(params.cwd, '/tmp/qua-native-session')
      assert.deepEqual(params.mcpServers, [{
        name: 'qua',
        type: 'http',
        url: 'http://127.0.0.1:9/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer tok-round-1' }],
      }])
      send({ jsonrpc: '2.0', id, result: { sessionId: 'native-1' } })
      return
    }
    if (msg.method === 'session/prompt') {
      const params = msg.params as { sessionId?: string; prompt?: { text?: string }[] }
      assert.equal(params.sessionId, 'native-1')
      assert.equal(params.prompt?.[0]?.text, 'FULL-HISTORY')
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'native-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '新答' } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const res = await runAgentChat({
    agent: 'opencode',
    configId: 'cfg-a',
    model: 'default',
    system: 'SYS',
    user: 'FULL-HISTORY',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 'tok-round-1' },
    nativeSession: {
      libraryId: 'lib-a',
      resumePrompt: { system: 'SYS', user: 'INCREMENT-ONLY' },
    },
    onEvent: event => events.push(event),
  }, harness.ops)
  assert.deepEqual(res, {
    ok: true,
    text: '新答',
    session: {
      status: 'created',
      provider: 'opencode-acp',
      providerInstance: 'opencode:cfg-a',
      libraryId: 'lib-a',
      nativeId: 'native-1',
      cwd: '/tmp/qua-native-session',
    },
  })
  assert.deepEqual(harness.sessionScopes, ['opencode-acp\nopencode:cfg-a\nlib-a'])
  assert.equal(harness.calls[0]!.opts.cwd, '/tmp/qua-native-session')
  assert.equal(String(harness.calls[0]!.opts.env?.OPENCODE_CONFIG_CONTENT ?? '').includes('tok-round-1'), false)
  assert.deepEqual(harness.requests.map(r => r.method), ['initialize', 'session/new', 'session/prompt'])
  assert.deepEqual(events.map(e => e.type), ['text'])
})

test('原生 ACP 续接优先 resume：响应无 id、回放不进入本轮、仅送当前增量、用当轮 MCP', async () => {
  const events: AiStreamEvent[] = []
  let resumed = false
  const harness = makeAcpHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/resume') {
      assert.deepEqual(msg.params, {
        sessionId: 'native-1',
        cwd: '/tmp/qua-native-session',
        mcpServers: [{
          name: 'qua',
          type: 'http',
          url: 'http://127.0.0.1:9/mcp',
          headers: [{ name: 'Authorization', value: 'Bearer tok-round-2' }],
        }],
      })
      // 回放补丁带同一 sessionId 但不该变成流事件或正文
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'native-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD-REPLAY' } } },
      })
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'native-1', update: { sessionUpdate: 'tool_call', toolCallId: 'old-tool', title: 'old', status: 'completed' } },
      })
      resumed = true
      // 响应可能没有 sessionId；客户端必须沿用预种的已验证 id
      send({ jsonrpc: '2.0', id, result: {} })
      return
    }
    if (msg.method === 'session/new' || msg.method === 'session/load') {
      assert.fail('已有绑定成功 resume 后不应再 new/load')
    }
    if (msg.method === 'session/prompt') {
      assert.equal(resumed, true)
      const params = msg.params as { sessionId?: string; prompt?: { text?: string }[] }
      assert.equal(params.sessionId, 'native-1')
      assert.equal(params.prompt?.[0]?.text, 'INCREMENT-ONLY')
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'native-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '续答' } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const res = await runAgentChat({
    agent: 'opencode',
    configId: 'cfg-a',
    model: 'default',
    system: 'SYS',
    user: 'FULL-HISTORY',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 'tok-round-2' },
    nativeSession: {
      libraryId: 'lib-a',
      previous: nativeBinding(),
      resumePrompt: { system: 'SYS', user: 'INCREMENT-ONLY' },
    },
    onEvent: event => events.push(event),
  }, harness.ops)
  assert.deepEqual(res, {
    ok: true,
    text: '续答',
    session: {
      status: 'resumed',
      provider: 'opencode-acp',
      providerInstance: 'opencode:cfg-a',
      libraryId: 'lib-a',
      nativeId: 'native-1',
      cwd: '/tmp/qua-native-session',
    },
  })
  assert.deepEqual(harness.requests.map(r => r.method), ['initialize', 'session/resume', 'session/prompt'])
  assert.deepEqual(events.map(e => e.type), ['text'])
  assert.equal(events.some(e => e.type === 'text' && e.delta.includes('OLD-REPLAY')), false)
})

test('原生 ACP 续接：resume 失败回退 load，等 load 响应后才 prompt 且忽略回放', async () => {
  const events: AiStreamEvent[] = []
  let loadAnswered = false
  const harness = makeAcpHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/resume') {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
      return
    }
    if (msg.method === 'session/load') {
      assert.deepEqual(msg.params, {
        sessionId: 'native-1',
        cwd: '/tmp/qua-native-session',
        mcpServers: [{
          name: 'qua',
          type: 'http',
          url: 'http://127.0.0.1:9/mcp',
          headers: [{ name: 'Authorization', value: 'Bearer tok-round-3' }],
        }],
      })
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'native-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'REPLAYED' } } },
      })
      send({ jsonrpc: '2.0', id, result: { sessionId: 'native-1' } })
      loadAnswered = true
      return
    }
    if (msg.method === 'session/prompt') {
      assert.equal(loadAnswered, true)
      const params = msg.params as { sessionId?: string; prompt?: { text?: string }[] }
      assert.equal(params.sessionId, 'native-1')
      assert.equal(params.prompt?.[0]?.text, 'INCREMENT-ONLY')
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'native-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '装载后续答' } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const res = await runAgentChat({
    agent: 'opencode',
    configId: 'cfg-a',
    model: 'default',
    user: 'FULL-HISTORY',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 'tok-round-3' },
    nativeSession: {
      libraryId: 'lib-a',
      previous: nativeBinding(),
      resumePrompt: { user: 'INCREMENT-ONLY' },
    },
    onEvent: event => events.push(event),
  }, harness.ops)
  assert.equal(res.ok, true)
  assert.equal(res.ok && res.text, '装载后续答')
  assert.deepEqual(res.ok && res.session ? [res.session.status, res.session.nativeId] : null, ['resumed', 'native-1'])
  assert.deepEqual(harness.requests.map(r => r.method), ['initialize', 'session/resume', 'session/load', 'session/prompt'])
  assert.deepEqual(events.map(e => e.type), ['text'])
  assert.equal(events.some(e => e.type === 'text' && e.delta.includes('REPLAYED')), false)
})

test('原生 ACP 续接：回放期 root 与 child 更新都不进入本轮流，prompt 后子更新正常进入', async () => {
  const events: AiStreamEvent[] = []
  let loadAnswered = false
  const harness = makeAcpHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/resume') {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
      return
    }
    if (msg.method === 'session/load') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'native-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD-ROOT' } } },
      })
      send({
        jsonrpc: '2.0',
        method: 'opencode/session/child_update',
        params: {
          rootSessionId: 'native-1', childSessionId: 'child-old', type: 'update',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD-CHILD' } },
        },
      })
      send({ jsonrpc: '2.0', id, result: { sessionId: 'native-1' } })
      loadAnswered = true
      return
    }
    if (msg.method === 'session/prompt') {
      assert.equal(loadAnswered, true)
      send({
        jsonrpc: '2.0',
        method: 'opencode/session/child_update',
        params: {
          rootSessionId: 'native-1', childSessionId: 'child-new', title: '调研', type: 'update',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'LIVE-CHILD' } },
        },
      })
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'native-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '续答' } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const res = await runAgentChat({
    agent: 'opencode',
    configId: 'cfg-a',
    model: 'default',
    user: 'FULL-HISTORY',
    nativeSession: {
      libraryId: 'lib-a',
      previous: nativeBinding(),
      resumePrompt: { user: 'INCREMENT-ONLY' },
    },
    onEvent: event => events.push(event),
  }, harness.ops)
  assert.equal(res.ok, true)
  assert.equal(res.ok && res.text, '续答')
  assert.deepEqual(events.map(e => e.type), ['subagent', 'text'])
  assert.equal(events[0]!.type === 'subagent' ? events[0]!.id : '', 'child-new')
  assert.equal(events[0]!.type === 'subagent' ? events[0]!.delta : '', 'LIVE-CHILD')
  assert.equal(JSON.stringify(events).includes('OLD-ROOT'), false)
  assert.equal(JSON.stringify(events).includes('OLD-CHILD'), false)
  assert.equal(JSON.stringify(events).includes('child-old'), false)
})

test('原生 ACP 续接：resume 与 load 都失败时不无声新建也不发 prompt', async () => {
  const events: AiStreamEvent[] = []
  const harness = makeAcpHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/resume' || msg.method === 'session/load') {
      send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'session not found' } })
      return
    }
    if (msg.method === 'session/new' || msg.method === 'session/prompt') {
      assert.fail('续接失败后不得静默新建或发送本轮 prompt')
    }
  })
  const res = await runAgentChat({
    agent: 'opencode',
    configId: 'cfg-a',
    model: 'default',
    user: 'FULL-HISTORY',
    nativeSession: {
      libraryId: 'lib-a',
      previous: nativeBinding(),
      resumePrompt: { user: 'INCREMENT-ONLY' },
    },
    onEvent: event => events.push(event),
  }, harness.ops)
  assert.equal(res.ok, false)
  assert.equal(!res.ok && res.reason, 'bad-response')
  assert.equal(!res.ok && res.session?.status, 'resume-failed')
  assert.equal(!res.ok && res.session?.detail, 'resume-load-failed')
  assert.deepEqual(harness.requests.map(r => r.method), ['initialize', 'session/resume', 'session/load'])
  assert.equal(harness.calls.length, 1)
  assert.equal(events.length, 0)
})

test('原生 ACP 绑定按库/工作目录/提供方隔离：不匹配直接拒绝且不启动会话', async () => {
  const harness = makeAcpHarness(() => {
    assert.fail('scope 不匹配不应启动 ACP 请求')
  })
  const res = await runAgentChat({
    agent: 'opencode',
    configId: 'cfg-a',
    model: 'default',
    user: 'hi',
    nativeSession: {
      libraryId: 'lib-b',
      previous: nativeBinding({ libraryId: 'lib-a' }),
    },
    onEvent: () => {},
  }, harness.ops)
  assert.equal(res.ok, false)
  assert.equal(!res.ok && res.reason, 'bad-args')
  assert.equal(!res.ok && res.session?.status, 'resume-failed')
  assert.equal(!res.ok && res.session?.detail, 'binding-mismatch')
  assert.equal(harness.calls.length, 0)
  assert.ok(harness.sessionScopes.length > 0)
})

test('Oh My Pi 原生 CLI：走普通 CLI 路径捕获 session header id', async () => {
  const harness = makeAcpHarness(() => {
    assert.fail('Oh My Pi 不走 ACP')
  })
  harness.ops.run = async () => ({
    ok: true, code: 0, stderr: '',
    stdout: [
      '{"type":"session","id":"omp-new"}',
      '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"omp 答"}]}}',
    ].join('\n'),
  })
  const res = await runAgentChat({
    agent: 'oh-my-pi',
    configId: 'cfg-omp',
    model: 'default',
    user: 'hi',
    nativeSession: { libraryId: 'lib-a' },
  }, harness.ops)
  assert.equal(res.ok, true)
  assert.equal(res.ok && res.text, 'omp 答')
  assert.equal(res.ok && res.session?.status, 'created')
  assert.equal(res.ok && res.session?.provider, 'oh-my-pi-cli')
  assert.equal(res.ok && res.session?.nativeId, 'omp-new')
})

test('OpenCode 流式：仅工具/子任务事件 + end_turn 成功保留空正文；无事件空响应和拒绝仍失败', async () => {
  const toolEvents: AiStreamEvent[] = []
  const toolHarness = makeAcpHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 'sess-tool', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-tool',
          update: { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'delegate_task', status: 'completed' },
        },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  assert.deepEqual(await runAgentChat({
    agent: 'opencode',
    model: 'default',
    user: '委托子智能体',
    onEvent: event => toolEvents.push(event),
  }, toolHarness.ops), { ok: true, text: '' })
  assert.deepEqual(toolEvents.map(event => event.type), ['tool'])

  const subagentEvents: AiStreamEvent[] = []
  const subagentHarness = makeAcpHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 'sess-sub', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        method: 'opencode/session/child_update',
        params: {
          rootSessionId: 'sess-sub',
          childSessionId: 'child-1',
          type: 'update',
          update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' },
        },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  assert.deepEqual(await runAgentChat({
    agent: 'opencode',
    model: 'default',
    user: '原生子代理',
    onEvent: event => subagentEvents.push(event),
  }, subagentHarness.ops), { ok: true, text: '' })
  assert.equal(subagentEvents.some(event => event.type === 'subagent' && event.status === 'completed'), true)

  const emptyHarness = makeAcpHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 'sess-empty', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
  })
  assert.deepEqual(await runAgentChat({
    agent: 'opencode', model: 'default', user: '空', onEvent: () => {},
  }, emptyHarness.ops), { ok: false, reason: 'bad-response' }, '无事件空响应仍按坏响应')

  const refusalHarness = makeAcpHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 'sess-refusal', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-refusal',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '半截' } },
        },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'refusal' } })
    }
  })
  assert.deepEqual(await runAgentChat({
    agent: 'opencode', model: 'default', user: '拒绝', onEvent: () => {},
  }, refusalHarness.ops), { ok: false, reason: 'bad-response' }, '即使先有正文，拒绝仍是失败')
})
