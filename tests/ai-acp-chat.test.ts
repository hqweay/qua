import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  runAgentChat,
  runAcpAgentChat,
  type AgentAcpHandle,
  type AgentHostOps,
  type AgentRunOptions,
  type AgentRunResult,
} from '../src/core/ai/agents.ts'
import type { AcpRegistryInstance } from '../src/core/ai/acp-registry.ts'
import { acpInstanceFingerprint, parseAcpInitializeCapabilities } from '../src/core/ai/acp-registry.ts'
import {
  ACP_NATIVE_PROVIDER,
  acpConfigId,
  acpNativeContinuation,
  acpNativeProviderInstance,
  acpNativeSessionSupport,
  resolveAcpRoute,
} from '../src/core/ai/acp-route.ts'
import { normalizeAiPrefs } from '../src/core/ai/config.ts'
import { assistantDefaultTarget, assistantModelChoices, assistantResolveTarget } from '../src/core/ai/assistant.ts'
import {
  assistantAgentOptions,
  resolveAssistantAgentRoute,
  selectAssistantAgent,
  selectAssistantAgentMode,
} from '../src/core/ai/assistant-agent.ts'
import { createAssistantSessionRecord, normalizeAssistantSessions } from '../src/core/ai/assistant-sessions.ts'
import {
  assistantHandoffItemIds, buildAssistantHandoff, withAssistantContext,
} from '../src/core/ai/assistant-handoff.ts'
import {
  findNativeSessionBinding, upsertNativeSessionBinding, withNativeSessionDeliveredItems,
  type AssistantNativeSessionBinding,
} from '../src/core/ai/native-sessions.ts'
import { syncAcpRegistry, resolveRegisteredAcpInstance } from '../electron/ai/agents.ts'
import type { AiStreamEvent } from '../src/core/ai/stream.ts'

const INST_A: AcpRegistryInstance = {
  id: 'acp-a',
  name: 'Fake A',
  command: '/opt/fake/a',
  args: ['acp', '--one'],
  enabled: true,
}
const INST_B: AcpRegistryInstance = {
  id: 'acp-b',
  name: 'Fake B',
  command: '/opt/fake/b',
  args: ['--experimental-acp'],
  enabled: true,
}
const INST_V1: AcpRegistryInstance = { ...INST_A, protocolVersion: 1 }
const NATIVE_A = acpNativeProviderInstance(INST_A)!
const NATIVE_B = acpNativeProviderInstance(INST_B)!

interface ScriptCtx {
  index: number
  msg: Record<string, unknown>
  send: (obj: unknown) => void
  sendChunk: (...objects: unknown[]) => void
  finish: (result: AgentRunResult) => void
  opts: AgentRunOptions
}

function makeHarness(script: (ctx: ScriptCtx) => void): {
  ops: AgentHostOps
  spawns: { file: string; args: readonly string[]; opts: AgentRunOptions }[]
  requests: Record<string, unknown>[]
  closed: number[]
  resolved: string[]
} {
  let index = 0
  const spawns: { file: string; args: readonly string[]; opts: AgentRunOptions }[] = []
  const requests: Record<string, unknown>[] = []
  const closed: number[] = []
  const resolved: string[] = []
  const ops: AgentHostOps = {
    platform: 'win32',
    home: '/home/u',
    env: {},
    join: (...parts) => parts.join('/'),
    exists: () => false,
    readText: () => undefined,
    resolveExecutable: () => undefined,
    run: async () => ({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }),
    openTerminal: async () => ({ ok: false, reason: 'spawn-failed' }),
    createTempDir: () => '/tmp/qua-acp-work',
    removeTempDir: () => {},
    resolveAcpExecutable: (command) => {
      resolved.push(command)
      return command === INST_A.command ? 'C:/bin/fake-a.exe'
        : command === INST_B.command ? 'C:/bin/fake-b.exe' : undefined
    },
    runAcp: () => {
      throw new Error('通用 ACP 不应复用 OpenCode 常驻池')
    },
    runAcpIsolated: (file, args, options): AgentAcpHandle => {
      const myIndex = index++
      spawns.push({ file, args, opts: options })
      let resolveResult!: (result: AgentRunResult) => void
      let settled = false
      const finished = new Promise<AgentRunResult>((resolve) => {
        resolveResult = (result) => {
          if (settled) return
          settled = true
          resolve(result)
        }
      })
      const onAbort = (): void => {
        resolveResult({ ok: false, code: null, stdout: '', stderr: '', error: 'aborted' })
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      const send = (obj: unknown): void => {
        options.onStdout?.(JSON.stringify(obj) + '\n')
      }
      const sendChunk = (...objects: unknown[]): void => {
        options.onStdout?.(objects.map((obj) => JSON.stringify(obj) + '\n').join(''))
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
                script({ index: myIndex, msg, send, sendChunk, finish: resolveResult, opts: options })
              } catch (error) {
                resolveResult({ ok: false, code: null, stdout: '', stderr: `ACP chat test script failed: ${String(error)}` })
                throw error
              }
            })
          }
        },
        close: (): void => {
          closed.push(myIndex)
          resolveResult({ ok: true, code: 0, stdout: '', stderr: '', waited: true, waitedMs: 42 })
        },
        result: finished,
      }
    },
  }
  return { ops, spawns, requests, closed, resolved }
}

function fakeAgent(
  file: string,
  text: string,
  sessionId: string,
  mcpCapabilities: { http?: boolean; sse?: boolean } | null = { http: true, sse: true },
) {
  return ({ msg, send }: ScriptCtx): void => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: {
        protocolVersion: 1,
        agentInfo: { name: file, version: '1' },
        ...(mcpCapabilities !== null ? { agentCapabilities: { mcpCapabilities } } : {}),
      } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId, configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  }
}

test('通用 ACP 聊天：按实例路由到独立进程，流式回显且不经过 OpenCode 池', async () => {
  const events: AiStreamEvent[] = []
  const h = makeHarness((ctx) => {
    const file = h.spawns[ctx.index]!.file
    fakeAgent(file === 'C:/bin/fake-a.exe' ? 'A' : 'B', file === 'C:/bin/fake-a.exe' ? 'A 答' : 'B 答',
      file === 'C:/bin/fake-a.exe' ? 'sess-a' : 'sess-b')(ctx)
  })
  const res = await runAcpAgentChat({
    instance: INST_A,
    model: 'default',
    system: 'SYS',
    user: 'USER',
    onEvent: (event) => events.push(event),
  }, h.ops)
  assert.deepEqual(res, { ok: true, text: 'A 答' })
  assert.deepEqual(h.spawns.map((s) => s.file), ['C:/bin/fake-a.exe'])
  assert.deepEqual(h.spawns[0]!.args, ['acp', '--one'])
  assert.equal(h.spawns[0]!.opts.env, undefined)
  assert.equal(h.spawns[0]!.opts.cwd, '/tmp/qua-acp-work')
  assert.deepEqual(h.resolved, ['/opt/fake/a'])
  assert.equal(h.requests[1]!.method, 'session/new')
  assert.deepEqual(h.requests[1]!.params, { cwd: '/tmp/qua-acp-work', mcpServers: [] })
  assert.deepEqual(h.requests[2]!.params, {
    sessionId: 'sess-a',
    prompt: [{ type: 'text', text: 'SYS\n\nUSER' }],
  })
  assert.deepEqual(events, [{ type: 'text', delta: 'A 答' }])
  assert.deepEqual(h.closed, [0])
})

test('v1 ACP commands: setup and live replacements are session scoped; invocation is sent as slash text', async () => {
  const events: AiStreamEvent[] = []
  const h = makeHarness(({ msg, send, sendChunk }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'v1-session', update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: [{ name: 'plan', description: 'Plan work', input: { hint: 'Topic' } }],
      } } })
      send({ jsonrpc: '2.0', id, result: { sessionId: 'v1-session', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      sendChunk(
        { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'foreign-session', update: {
          sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'leak', description: 'Ignore this' }],
        } } },
        { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'v1-session', update: {
          sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: 'Review work' }],
        } } },
        { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'v1-session', update: {
          sessionUpdate: 'available_commands_update', availableCommands: [],
        } } },
        { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'v1-session', update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'classified' },
        } } },
        { jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } },
      )
    }
  })
  const result = await runAcpAgentChat({
    instance: INST_V1,
    model: 'default',
    user: '/acp:plan 给笔记分类',
    onEvent: event => events.push(event),
  }, h.ops)
  assert.deepEqual(result, { ok: true, text: 'classified' })
  const prompt = h.requests.find(request => request.method === 'session/prompt')?.params as { prompt: { type: string; text?: string }[] }
  assert.equal(prompt.prompt[0]?.type, 'text')
  assert.equal(prompt.prompt[0]?.text, '/plan 给笔记分类')
  const commandEvents = events.filter((event): event is Extract<AiStreamEvent, { type: 'acp-commands' }> => event.type === 'acp-commands')
  assert.deepEqual(commandEvents, [
    { type: 'acp-commands', commands: [{ name: 'plan', description: 'Plan work', hint: 'Topic' }] },
    { type: 'acp-commands', commands: [{ name: 'review', description: 'Review work' }] },
    { type: 'acp-commands', commands: [] },
  ])
})

test('v1 load ignores replayed commands and accepts a fresh list immediately following a null response', async () => {
  const events: AiStreamEvent[] = []
  const notify = (name: string) => ({ jsonrpc: '2.0', method: 'session/update', params: {
    sessionId: 'loaded', update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name, description: name }] },
  } })
  const h = makeHarness(({ msg, send, sendChunk }) => {
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result })
    if (msg.method === 'initialize') send(reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } }))
    if (msg.method === 'session/load') sendChunk(notify('old'), reply(null), notify('current'))
    if (msg.method === 'session/prompt') sendChunk(
      { jsonrpc: '2.0', method: 'session/update', params: {
        sessionId: 'loaded', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } },
      } },
      reply({ stopReason: 'end_turn' }),
    )
  })
  const result = await runAcpAgentChat({
    instance: INST_A, model: 'default', user: 'full',
    nativeSession: {
      libraryId: 'lib', previous: { libraryId: 'lib', provider: ACP_NATIVE_PROVIDER, providerInstance: NATIVE_A,
        cwd: '/tmp/stable/loaded', nativeId: 'loaded', updatedAt: 1 },
      resumePrompt: { user: '/acp:current' },
    },
    onEvent: event => events.push(event),
  }, { ...h.ops, ensureSessionDir: () => '/tmp/stable/loaded' })
  assert.equal(result.ok && result.text, 'done')
  assert.deepEqual(events, [
    { type: 'acp-commands', commands: [{ name: 'current', description: 'current' }] },
    { type: 'text', delta: 'done' },
  ])
})

test('通用 ACP 聊天：拒绝非法初始化、无版本和缺少能力的新版响应', async () => {
  for (const result of [null, [], {}, { protocolVersion: 2 }, { protocolVersion: 3 }, { protocolVersion: 1, agentCapabilities: null }]) {
    const h = makeHarness(({ msg, send }) => {
      if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result })
    })
    const chat = await runAcpAgentChat({
      instance: INST_A,
      model: 'default',
      system: 'SYS',
      user: 'USER',
    }, h.ops)
    assert.equal(chat.ok, false)
    assert.deepEqual(h.requests.map((request) => request.method), ['initialize'])
    assert.deepEqual(h.closed, [0])
  }
})

test('通用 ACP 无 MCP 能力时不传服务器、不提示调用工具，并只降级附带上下文一次', async () => {
  const h = makeHarness(fakeAgent('A', 'A 答', 'sess-a', null))
  const res = await runAcpAgentChat({
    instance: INST_A,
    model: 'default',
    system: 'SYS',
    user: 'USER',
    context: 'ATTACHED-CONTEXT',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'unsupported-http-secret' },
  }, h.ops)
  assert.equal(res.ok, true)
  const sessionParams = h.requests.find((request) => request.method === 'session/new')?.params as Record<string, unknown>
  assert.deepEqual(sessionParams.mcpServers, [])
  const prompt = h.requests.find((request) => request.method === 'session/prompt')?.params as { prompt?: { text?: string }[] }
  const text = prompt.prompt?.[0]?.text ?? ''
  assert.match(text, /ATTACHED-CONTEXT/)
  assert.equal(text.split('ATTACHED-CONTEXT').length - 1, 1)
  assert.match(text, /Context delivery degraded/)
  assert.doesNotMatch(text, /qua_get_turn_context/)
  assert.equal(JSON.stringify(h.requests).includes('unsupported-http-secret'), false)
})

test('通用 ACP 只传 initialize 声明支持的 transport；Unsupported HTTP token 不进入请求', async () => {
  const h = makeHarness(({ msg, send }) => fakeAgent('A', 'A 答', 'sess-a', { http: false, sse: true })({ msg, send }))
  const res = await runAcpAgentChat({
    instance: INST_A,
    model: 'default',
    user: 'USER',
    context: 'ATTACHED-CONTEXT',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'qua-http-secret' },
    externalMcp: [
      { name: 'HTTP server', transport: 'http', url: 'https://mcp.example.test/http', token: 'external-http-secret' },
      { name: 'SSE server', transport: 'sse', url: 'https://mcp.example.test/sse', token: 'external-sse-secret' },
    ],
  }, h.ops)
  assert.equal(res.ok, true)
  const sessionParams = h.requests.find((request) => request.method === 'session/new')?.params as { mcpServers?: unknown[] }
  assert.deepEqual(sessionParams.mcpServers, [{
    name: 'ext_sse_server',
    type: 'sse',
    url: 'https://mcp.example.test/sse',
    headers: [{ name: 'Authorization', value: 'Bearer external-sse-secret' }],
  }])
  const serialized = JSON.stringify(h.requests)
  assert.equal(serialized.includes('qua-http-secret'), false)
  assert.equal(serialized.includes('external-http-secret'), false)
  assert.equal(serialized.includes('external-sse-secret'), true)
  const prompt = h.requests.find((request) => request.method === 'session/prompt')?.params as { prompt?: { text?: string }[] }
  assert.match(prompt.prompt?.[0]?.text ?? '', /ATTACHED-CONTEXT/)
  assert.doesNotMatch(prompt.prompt?.[0]?.text ?? '', /qua_get_turn_context/)
})

test('ACP tools:none 禁止所有 per-session MCP，即使 agent 声明 HTTP 和 SSE', async () => {
  const noTools = { ...INST_A, tools: 'none' as const }
  const h = makeHarness(fakeAgent('A', 'A 答', 'sess-a'))
  const res = await runAcpAgentChat({
    instance: noTools,
    model: 'default',
    user: 'USER',
    context: 'ATTACHED-CONTEXT',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'disabled-http-secret' },
    externalMcp: [{ name: 'SSE server', transport: 'sse', url: 'https://mcp.example.test/sse', token: 'disabled-sse-secret' }],
  }, h.ops)
  assert.equal(res.ok, true)
  const sessionParams = h.requests.find((request) => request.method === 'session/new')?.params as { mcpServers?: unknown[] }
  assert.deepEqual(sessionParams.mcpServers, [])
  const serialized = JSON.stringify(h.requests)
  assert.equal(serialized.includes('disabled-http-secret'), false)
  assert.equal(serialized.includes('disabled-sse-secret'), false)
})

test('内置 OpenCode 的 ACP MCP 仍走既有 native policy', async () => {
  const h = makeHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: false, sse: false } } } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 'session-open-code', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({ jsonrpc: '2.0', method: 'session/update', params: {
        sessionId: 'session-open-code',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } },
      } })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const ops: AgentHostOps = {
    ...h.ops,
    resolveExecutable: () => 'C:/bin/opencode.exe',
    runAcp: (file, args, options) => h.ops.runAcpIsolated!(file, args, options),
  }
  const res = await runAgentChat({
    agent: 'opencode',
    configId: 'cfg-open-code',
    model: 'default',
    user: 'USER',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'opencode-mcp-token' },
  }, ops)
  assert.equal(res.ok, true)
  const sessionParams = h.requests.find((request) => request.method === 'session/new')?.params as { mcpServers?: unknown[] }
  assert.deepEqual(sessionParams.mcpServers, [{
    name: 'qua', type: 'http', url: 'http://127.0.0.1:31415/mcp',
    headers: [{ name: 'Authorization', value: 'Bearer opencode-mcp-token' }],
  }])
})

test('通用 ACP 聊天：两个实例并发收发互不串流/串会话', async () => {
  const eventsA: AiStreamEvent[] = []
  const eventsB: AiStreamEvent[] = []
  const h = makeHarness(({ index, msg, send }) => {
    const isA = h.spawns[index]!.file === 'C:/bin/fake-a.exe'
    const id = msg.id
    const sessionId = isA ? 'sess-a' : 'sess-b'
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId, configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      // B 故意回放带 A 会话 id 的 update，应被当前会话过滤
      if (!isA) {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId: 'sess-a', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'LEAK' } } },
        })
      }
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: isA ? 'A1' : 'B1' } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const [ra, rb] = await Promise.all([
    runAcpAgentChat({ instance: INST_A, model: 'default', user: 'hi A', onEvent: e => eventsA.push(e) }, h.ops),
    runAcpAgentChat({ instance: INST_B, model: 'default', user: 'hi B', onEvent: e => eventsB.push(e) }, h.ops),
  ])
  assert.deepEqual(ra, { ok: true, text: 'A1' })
  assert.deepEqual(rb, { ok: true, text: 'B1' })
  assert.deepEqual(eventsA, [{ type: 'text', delta: 'A1' }])
  assert.deepEqual(eventsB, [{ type: 'text', delta: 'B1' }])
  assert.deepEqual(h.spawns.map((s) => s.file).sort(), ['C:/bin/fake-a.exe', 'C:/bin/fake-b.exe'])
  assert.deepEqual(new Set(h.spawns.map((s) => s.args[0])), new Set(['acp', '--experimental-acp']))
})

test('通用 ACP 聊天：禁用/缺失/不可解析都失败且不回落其它实例或 HTTP', async () => {
  for (const instance of [
    { ...INST_A, enabled: false },
    { ...INST_A, command: '/opt/missing', args: [] },
    { ...INST_A, enabled: false as const },
  ]) {
    const h = makeHarness(fakeAgent('A', '不应出现', 's'))
    const calls: AgentRunOptions[] = []
    const ops: AgentHostOps = {
      ...h.ops,
      runAcpIsolated: (file, args, opts) => {
        calls.push(opts)
        return h.ops.runAcpIsolated!(file, args, opts)
      },
    }
    const res = await runAcpAgentChat({ instance, model: 'default', user: 'hi' }, ops)
    assert.deepEqual(res, { ok: false, reason: 'no-config' })
    assert.equal(calls.length, 0)
    assert.equal(h.spawns.length, 0)
  }
  // 非法实例形状也不回落
  const h = makeHarness(fakeAgent('A', 'x', 's'))
  const res = await runAcpAgentChat({ instance: { id: 'bad id', name: 'X', command: '/opt/a', args: [], enabled: true }, model: 'default', user: 'hi' }, h.ops)
  assert.deepEqual(res, { ok: false, reason: 'no-config' })
  assert.equal(h.spawns.length, 0)
})

test('通用 ACP 聊天：停止信号中止进程并返回 cancelled', async () => {
  const controller = new AbortController()
  const events: AiStreamEvent[] = []
  const h = makeHarness(({ msg, send, finish, opts }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 's', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '半截' } } },
      })
      assert.equal(opts.signal, controller.signal)
      controller.abort()
      // 真实进程由 signal 杀掉后以 aborted 收尾
      if (!controller.signal.aborted) finish({ ok: false, code: null, stdout: '', stderr: '', error: 'aborted' })
    }
  })
  // 让 fake handle 的 abort 监听收到同一 signal（harness 已挂 options.signal）
  const res = await runAcpAgentChat({
    instance: INST_A,
    model: 'default',
    user: 'hi',
    signal: controller.signal,
    onEvent: (e) => { if (e.type === 'text') events.push(e) },
  }, h.ops)
  assert.deepEqual(res, { ok: false, reason: 'cancelled' })
  assert.deepEqual(events, [{ type: 'text', delta: '半截' }])
  assert.equal(h.spawns.length, 1)
})

test('通用 ACP 聊天：协议错误映射为现有失败原因；只有显式确认才允许本次操作', async () => {
  const h = makeHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 's', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: '401 unauthorized' } })
    }
  })
  assert.deepEqual(
    await runAcpAgentChat({ instance: INST_A, model: 'default', user: 'hi' }, h.ops),
    { ok: false, reason: 'auth' },
  )

  const hp = makeHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 's', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        id: 77,
        method: 'session/request_permission',
        params: { sessionId: 's', toolCall: { title: 'Read note' }, options: [{ optionId: 'no', kind: 'reject_once' }, { optionId: 'yes', kind: 'allow_once' }] },
      })
      setTimeout(() => {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '允许后完成' } } },
        })
        send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
      }, 5)
    }
  })
  const res = await runAcpAgentChat({
    instance: INST_A, model: 'default', user: 'hi',
    requestPermission: async title => title === 'Read note',
  }, hp.ops)
  assert.deepEqual(res, { ok: true, text: '允许后完成' })
  assert.deepEqual(hp.requests.find((r) => r.id === 77), {
    jsonrpc: '2.0',
    id: 77,
    result: { outcome: { outcome: 'selected', optionId: 'yes' } },
  })
})

test('自定义 ACP 原生续接：两假实例跨轮隔离、稳定 cwd、增量与 MCP 刷新，回放不重复', async () => {
  const h = makeHarness(({ index, msg, send }) => {
    const file = h.spawns[index]!.file
    const isA = file === 'C:/bin/fake-a.exe'
    const sid = isA ? 'sess-a' : 'sess-b'
    const id = msg.id
    if (msg.method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: isA
            ? { loadSession: true, sessionCapabilities: { resume: {} }, mcpCapabilities: { http: true } }
            : { loadSession: true, sessionCapabilities: {}, mcpCapabilities: { http: true } },
        },
      })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: sid, configOptions: [] } })
      return
    }
    if (msg.method === 'session/resume' || msg.method === 'session/load') {
      // 回放旧根会话与旧子会话，都不能进入本轮流
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD-REPLAY' } } },
      })
      send({
        jsonrpc: '2.0',
        method: 'opencode/session/child_update',
        params: {
          rootSessionId: sid, childSessionId: `old-${sid}`, type: 'update',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD-CHILD' } },
        },
      })
      send({ jsonrpc: '2.0', id, result: isA ? {} : { sessionId: sid } })
      return
    }
    if (msg.method === 'session/prompt') {
      const text = ((msg.params as { prompt?: { text?: string }[] }).prompt?.[0]?.text ?? '')
      if (isA && text.includes('A-INCREMENT')) {
        send({
          jsonrpc: '2.0',
          method: 'opencode/session/child_update',
          params: {
            rootSessionId: sid, childSessionId: 'child-live', title: '调研', type: 'update',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'A-LIVE-CHILD' } },
          },
        })
      }
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: isA ? 'A 答' : 'B 答' } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const scopes: string[] = []
  const ops: AgentHostOps = {
    ...h.ops,
    ensureSessionDir: (scope) => {
      scopes.push(scope)
      return scope.includes(NATIVE_A) ? '/tmp/stable/acp-a' : '/tmp/stable/acp-b'
    },
  }
  // 首轮：两实例各自新建，providerInstance/cwd 隔离
  const ra1 = await runAcpAgentChat({
    instance: INST_A,
    model: 'default',
    system: 'SYS',
    user: 'A-FULL-1',
    mcp: { url: 'http://127.0.0.1/mcp', token: 'tok-a1' },
    nativeSession: { libraryId: 'lib-1' },
  }, ops)
  assert.equal(ra1.ok, true)
  assert.equal(ra1.ok && ra1.session?.status, 'created')
  assert.equal(ra1.ok && ra1.session?.provider, ACP_NATIVE_PROVIDER)
  assert.equal(ra1.ok && ra1.session?.providerInstance, NATIVE_A)
  assert.equal(ra1.ok && ra1.session?.nativeId, 'sess-a')
  assert.equal(ra1.ok && ra1.session?.cwd, '/tmp/stable/acp-a')
  const rb1 = await runAcpAgentChat({
    instance: INST_B,
    model: 'default',
    user: 'B-FULL-1',
    nativeSession: { libraryId: 'lib-1' },
  }, ops)
  assert.equal(rb1.ok, true)
  assert.equal(rb1.ok && rb1.session?.status, 'created')
  assert.equal(rb1.ok && rb1.session?.providerInstance, NATIVE_B)
  assert.equal(rb1.ok && rb1.session?.nativeId, 'sess-b')
  assert.equal(rb1.ok && rb1.session?.cwd, '/tmp/stable/acp-b')
  assert.deepEqual(scopes, [`acp\n${NATIVE_A}\nlib-1`, `acp\n${NATIVE_B}\nlib-1`])
  assert.deepEqual(h.spawns.slice(0, 2).map((s) => [s.file, s.opts.cwd]), [
    ['C:/bin/fake-a.exe', '/tmp/stable/acp-a'],
    ['C:/bin/fake-b.exe', '/tmp/stable/acp-b'],
  ])
  // A 用 B 的绑定：scope 不匹配直接拒绝，不启动新进程
  const spawnCount = h.spawns.length
  const cross = await runAcpAgentChat({
    instance: INST_A,
    model: 'default',
    user: 'CROSS',
    nativeSession: {
      libraryId: 'lib-1',
      previous: {
        provider: ACP_NATIVE_PROVIDER, providerInstance: NATIVE_B, libraryId: 'lib-1',
        cwd: '/tmp/stable/acp-b', nativeId: 'sess-b', updatedAt: 1,
      },
    },
  }, ops)
  assert.deepEqual(cross, {
    ok: false,
    reason: 'bad-args',
    session: {
      status: 'resume-failed', provider: ACP_NATIVE_PROVIDER, providerInstance: NATIVE_A,
      libraryId: 'lib-1', cwd: '/tmp/stable/acp-a', detail: 'binding-mismatch',
    },
  })
  assert.equal(h.spawns.length, spawnCount)

  // 次轮并发：A 声明 resume+load → session/resume；B 只声明 load → session/load；
  // 各带稳定 cwd/nativeId 与新 MCP token，增量 prompt，回放与旧子事件不串入
  const eventsA: AiStreamEvent[] = []
  const eventsB: AiStreamEvent[] = []
  const [ra2, rb2] = await Promise.all([
    runAcpAgentChat({
      instance: INST_A,
      model: 'default',
      system: 'SYS',
      user: 'A-FULL-SHOULD-NOT-SEND',
      mcp: { url: 'http://127.0.0.1/mcp', token: 'tok-a2' },
      nativeSession: {
        libraryId: 'lib-1',
        previous: {
          provider: ACP_NATIVE_PROVIDER, providerInstance: NATIVE_A, libraryId: 'lib-1',
          cwd: '/tmp/stable/acp-a', nativeId: 'sess-a', updatedAt: 1,
        },
        resumePrompt: { system: 'SYS', user: 'A-INCREMENT-2' },
      },
      onEvent: (event) => eventsA.push(event),
    }, ops),
    runAcpAgentChat({
      instance: INST_B,
      model: 'default',
      user: 'B-FULL-SHOULD-NOT-SEND',
      mcp: { url: 'http://127.0.0.1/mcp', token: 'tok-b2' },
      nativeSession: {
        libraryId: 'lib-1',
        previous: {
          provider: ACP_NATIVE_PROVIDER, providerInstance: NATIVE_B, libraryId: 'lib-1',
          cwd: '/tmp/stable/acp-b', nativeId: 'sess-b', updatedAt: 1,
        },
        resumePrompt: { user: 'B-INCREMENT-2' },
      },
      onEvent: (event) => eventsB.push(event),
    }, ops),
  ])
  assert.equal(ra2.ok, true)
  assert.equal(rb2.ok, true)
  assert.equal(ra2.ok && ra2.text, 'A 答')
  assert.equal(rb2.ok && rb2.text, 'B 答')
  assert.equal(ra2.ok && ra2.session?.status, 'resumed')
  assert.equal(ra2.ok && ra2.session?.nativeId, 'sess-a')
  assert.equal(rb2.ok && rb2.session?.status, 'resumed')
  assert.equal(rb2.ok && rb2.session?.nativeId, 'sess-b')
  assert.deepEqual(eventsA.map((e) => e.type), ['subagent', 'text'])
  assert.deepEqual(eventsA[0], { type: 'subagent', id: 'child-live', name: '调研', delta: 'A-LIVE-CHILD' })
  assert.deepEqual(eventsB, [{ type: 'text', delta: 'B 答' }])
  assert.equal(JSON.stringify([eventsA, eventsB]).includes('OLD-'), false)

  const resumeA = h.requests.find((r) => r.method === 'session/resume' && (r.params as { sessionId?: string }).sessionId === 'sess-a')
  const loadB = h.requests.find((r) => r.method === 'session/load' && (r.params as { sessionId?: string }).sessionId === 'sess-b')
  assert.ok(resumeA)
  assert.ok(loadB)
  assert.deepEqual((resumeA.params as { cwd?: string; mcpServers?: unknown[] }).cwd, '/tmp/stable/acp-a')
  assert.deepEqual((resumeA.params as { mcpServers?: unknown[] }).mcpServers, [{
    name: 'qua', type: 'http', url: 'http://127.0.0.1/mcp',
    headers: [{ name: 'Authorization', value: 'Bearer tok-a2' }],
  }])
  assert.deepEqual((loadB.params as { cwd?: string; mcpServers?: unknown[] }).cwd, '/tmp/stable/acp-b')
  assert.deepEqual((loadB.params as { mcpServers?: unknown[] }).mcpServers, [{
    name: 'qua', type: 'http', url: 'http://127.0.0.1/mcp',
    headers: [{ name: 'Authorization', value: 'Bearer tok-b2' }],
  }])
  assert.equal(h.requests.some((r) => r.method === 'session/resume' && (r.params as { sessionId?: string }).sessionId === 'sess-b'), false)
  assert.equal(h.requests.some((r) => r.method === 'session/load' && (r.params as { sessionId?: string }).sessionId === 'sess-a'), false)
  const prompts = h.requests.filter((r) => r.method === 'session/prompt')
  assert.ok(prompts.some((r) => {
    const text = (r.params as { prompt?: { text?: string }[] }).prompt?.[0]?.text ?? ''
    return text.includes('SYS') && text.includes('A-INCREMENT-2')
  }))
  assert.ok(prompts.some((r) => {
    const text = (r.params as { prompt?: { text?: string }[] }).prompt?.[0]?.text ?? ''
    return text.includes('B-INCREMENT-2')
  }))
  assert.equal(prompts.some((r) => JSON.stringify(r.params).includes('SHOULD-NOT-SEND')), false)
})

test('自定义 ACP 按 initialize 真实能力：未声明续接不冒充，旧绑定不静默新建；续接失败不新建', async () => {
  const h = makeHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: {} } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 's-new', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's-new', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '完整历史答' } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const ops: AgentHostOps = { ...h.ops, ensureSessionDir: () => '/tmp/stable/no-cap' }
  const first = await runAcpAgentChat({
    instance: INST_A, model: 'default', user: 'FULL-HISTORY',
    nativeSession: { libraryId: 'lib-1' },
  }, ops)
  assert.equal(first.ok, true)
  assert.equal(first.ok && first.session?.status, 'unsupported')
  assert.equal(first.ok && first.session?.detail, 'continuation-unsupported')
  assert.deepEqual(h.requests.map((r) => r.method), ['initialize', 'session/new', 'session/prompt'])
  const before = h.requests.length
  const second = await runAcpAgentChat({
    instance: INST_A, model: 'default', user: 'INCREMENT',
    nativeSession: {
      libraryId: 'lib-1',
      previous: {
        provider: ACP_NATIVE_PROVIDER, providerInstance: NATIVE_A, libraryId: 'lib-1',
        cwd: '/tmp/stable/no-cap', nativeId: 'old-1', updatedAt: 1,
      },
      resumePrompt: { user: 'INCREMENT' },
    },
  }, ops)
  assert.equal(second.ok, false)
  assert.equal(!second.ok && second.reason, 'bad-response')
  assert.equal(!second.ok && second.session?.status, 'unsupported')
  assert.deepEqual(h.requests.slice(before).map((r) => r.method), ['initialize'])

  const hf = makeHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({
        jsonrpc: '2.0', id,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } },
      })
      return
    }
    if (msg.method === 'session/resume' || msg.method === 'session/load') {
      send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'session not found' } })
      return
    }
  })
  const opsF: AgentHostOps = { ...hf.ops, ensureSessionDir: () => '/tmp/stable/fail' }
  const failed = await runAcpAgentChat({
    instance: INST_A, model: 'default', user: 'INCREMENT',
    nativeSession: {
      libraryId: 'lib-1',
      previous: {
        provider: ACP_NATIVE_PROVIDER, providerInstance: NATIVE_A, libraryId: 'lib-1',
        cwd: '/tmp/stable/fail', nativeId: 'old-2', updatedAt: 1,
      },
      resumePrompt: { user: 'INCREMENT' },
    },
  }, opsF)
  assert.equal(failed.ok, false)
  assert.equal(!failed.ok && failed.reason, 'bad-response')
  assert.equal(!failed.ok && failed.session?.status, 'resume-failed')
  assert.equal(!failed.ok && failed.session?.detail, 'resume-load-failed')
  assert.deepEqual(hf.requests.map((r) => r.method), ['initialize', 'session/resume', 'session/load'])
})

test('ACP 路由：稳定实例身份，按真实 resume/load 能力判断，不回退查找', () => {
  const routes = [INST_A, INST_B]
  const a = resolveAcpRoute(routes, 'acp-a')
  assert.equal(a.ok, true)
  if (a.ok) {
    assert.equal(a.route.provider, ACP_NATIVE_PROVIDER)
    assert.equal(a.route.providerInstance, NATIVE_A)
    assert.equal(a.route.configId, acpConfigId('acp-a'))
    assert.match(a.route.configId, /^[0-9a-f]{32}$/)
    assert.notEqual(a.route.configId, acpConfigId('acp-b'))
    assert.deepEqual(a.route.args, ['acp', '--one'])
  }
  assert.deepEqual(resolveAcpRoute(routes, 'acp-missing'), { ok: false, reason: 'missing' })
  assert.deepEqual(resolveAcpRoute([{ ...INST_A, enabled: false }], 'acp-a'), { ok: false, reason: 'disabled' })
  assert.deepEqual(resolveAcpRoute(routes, 'bad id'), { ok: false, reason: 'invalid' })

  const loadOnly = parseAcpInitializeCapabilities({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, sessionCapabilities: {} },
  })
  assert.deepEqual(acpNativeContinuation(loadOnly), { canResume: false, canLoad: true, supported: true })
  const full = parseAcpInitializeCapabilities({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
  })
  assert.deepEqual(acpNativeContinuation(full), { canResume: true, canLoad: true, supported: true })
  const none = parseAcpInitializeCapabilities({ protocolVersion: 1 })
  assert.deepEqual(acpNativeContinuation(none), { canResume: false, canLoad: false, supported: false })
  if (a.ok) {
    assert.deepEqual(acpNativeSessionSupport(a.route, none), {
      provider: ACP_NATIVE_PROVIDER,
      providerInstance: a.route.providerInstance,
      instanceId: 'acp-a',
      supportsNew: true,
      supportsResume: false,
      canResume: false,
      canLoad: false,
    })
  }
})

test('ACP native identity 按完整实例摘要分隔配置变化，改名稳定且不暴露 command/args', () => {
  const original = acpNativeProviderInstance(INST_A)!
  const renamed = acpNativeProviderInstance({ ...INST_A, name: 'Renamed A' })
  assert.equal(renamed, original)
  for (const changed of [
    { ...INST_A, command: '/opt/fake/other' },
    { ...INST_A, args: ['acp', '--two'] },
    { ...INST_A, tools: 'none' as const },
  ]) {
    const identity = acpNativeProviderInstance(changed)
    assert.ok(identity)
    assert.notEqual(identity, original)
    assert.equal(identity.includes(changed.command), false)
    assert.equal(identity.includes(changed.args.join(' ')), false)
    assert.match(identity, /^acp:acp-a:[0-9a-f]{32}$/)
  }
})

test('已改变 command/args/tools 或旧 bare native identity 的 binding 不会把 opaque nativeId 发给 ACP', async () => {
  const previous: AssistantNativeSessionBinding = {
    provider: 'acp', providerInstance: NATIVE_A, libraryId: 'lib-1',
    cwd: '/tmp/stable/acp-a', nativeId: 'opaque-old-session', updatedAt: 1,
  }
  const changedInstances: AcpRegistryInstance[] = [
    { ...INST_A, command: '/opt/fake/replacement' },
    { ...INST_A, args: ['acp', '--replacement'] },
    { ...INST_A, tools: 'none' },
  ]
  const previousBindings = [previous, { ...previous, providerInstance: 'acp:acp-a' }]
  for (const instance of changedInstances) {
    for (const binding of previousBindings) {
      const h = makeHarness(() => {})
      const ops: AgentHostOps = {
        ...h.ops,
        resolveAcpExecutable: () => 'C:/bin/current.exe',
        ensureSessionDir: () => '/tmp/stable/acp-a',
      }
      const result = await runAcpAgentChat({
        instance,
        model: 'default',
        user: 'new turn',
        nativeSession: { libraryId: 'lib-1', previous: binding },
      }, ops)
      assert.equal(result.ok, false)
      assert.equal(!result.ok && result.session?.detail, 'binding-mismatch')
      assert.equal(h.spawns.length, 0)
      assert.equal(h.requests.length, 0)
    }
  }
  const h = makeHarness(() => {})
  const bareLegacy = await runAcpAgentChat({
    instance: INST_A,
    model: 'default',
    user: 'new turn',
    nativeSession: {
      libraryId: 'lib-1',
      previous: { ...previous, providerInstance: 'acp:acp-a' },
    },
  }, {
    ...h.ops,
    resolveAcpExecutable: () => 'C:/bin/current.exe',
    ensureSessionDir: () => '/tmp/stable/acp-a',
  })
  assert.equal(bareLegacy.ok, false)
  assert.equal(!bareLegacy.ok && bareLegacy.session?.detail, 'binding-mismatch')
  assert.equal(h.spawns.length, 0)
})

test('通用 ACP 模型配置：选中已启用实例作为默认；禁用/删除不静默换提供方', () => {
  const http = { id: '0123456789abcdef0123456789abcdef', name: 'HTTP', baseUrl: 'https://example.com', models: ['m'], defaultModel: 'm' }
  const ai = normalizeAiPrefs({
    configs: [http],
    authMode: 'ask',
    acpInstances: [INST_A, { ...INST_B, enabled: false }],
    acpSelectedId: 'acp-a',
  })
  assert.equal(ai.configs.some((c) => c.acpInstanceId === 'acp-a' && c.enabled !== false), true)
  const chosen = assistantDefaultTarget(ai)
  assert.equal(chosen?.config.acpInstanceId, 'acp-a')
  assert.equal(chosen?.model, 'default')
  assert.ok(assistantModelChoices(ai).some((m) => m.value === `${acpConfigId('acp-a')}:default`))

  // 禁用的实例不能作为默认，也不回落到 HTTP
  const disabled = normalizeAiPrefs({
    configs: [http],
    authMode: 'ask',
    acpInstances: [{ ...INST_A, enabled: false }],
    acpSelectedId: 'acp-a',
  })
  assert.equal(assistantDefaultTarget(disabled), null)
  const explicit = assistantResolveTarget(disabled, `${acpConfigId('acp-a')}:default`)
  assert.equal(explicit, null)
  // 删除实例后选择 id 保留为悬空 -> 仍 fail-closed，不换成 HTTP
  const removed = normalizeAiPrefs({
    configs: [http],
    authMode: 'ask',
    acpInstances: [],
    acpSelectedId: 'acp-a',
  })
  assert.equal(assistantDefaultTarget(removed), null)
  assert.equal(assistantDefaultTarget(normalizeAiPrefs({ configs: [http], authMode: 'ask', acpInstances: [INST_A] }))?.config.id, http.id)
})

test('主进程 ACP 注册表：只回已启用的同步实例，禁用/未知不命中', () => {
  syncAcpRegistry([
    INST_A,
    { ...INST_B, enabled: false },
    { id: 'bad id', name: 'X', command: '/opt/x', args: [], enabled: true },
  ])
  assert.deepEqual(resolveRegisteredAcpInstance('acp-a'), INST_A)
  assert.equal(resolveRegisteredAcpInstance('acp-b'), null)
  assert.equal(resolveRegisteredAcpInstance('acp-missing'), null)
  assert.equal(resolveRegisteredAcpInstance('bad id'), null)
  syncAcpRegistry([])
  assert.equal(resolveRegisteredAcpInstance('acp-a'), null)
})

test('ACP 原生模式：新建会话后、prompt 前按真实声明应用并确认响应', async () => {
  const modesResult = {
    currentModeId: 'ask',
    availableModes: [
      { id: 'ask', name: 'Ask' },
      { id: 'plan', name: 'Plan' },
    ],
  }
  const h = makeHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 's', modes: modesResult, configOptions: [] } })
      return
    }
    if (msg.method === 'session/set_mode') {
      send({ jsonrpc: '2.0', id, result: { modes: { ...modesResult, currentModeId: 'plan' } } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'plan ok' } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const res = await runAcpAgentChat({ instance: INST_A, model: 'default', mode: 'plan', user: 'hi' }, h.ops)
  assert.deepEqual(res, { ok: true, text: 'plan ok' })
  assert.deepEqual(h.requests.map((r) => r.method), [
    'initialize', 'session/new', 'session/set_mode', 'session/prompt',
  ])
  assert.deepEqual(h.requests[2]!.params, { sessionId: 's', modeId: 'plan' })
})

test('ACP 原生模式：未声明/拒绝/响应不一致都明确失败且不发送 prompt', async () => {
  // 未声明：只在 session/new 后失败
  const hMissing = makeHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
    if (msg.method === 'session/new') {
      send({
        jsonrpc: '2.0',
        id,
        result: { sessionId: 's', modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }] } },
      })
    }
  })
  assert.deepEqual(
    await runAcpAgentChat({ instance: INST_A, model: 'default', mode: 'plan', user: 'hi' }, hMissing.ops),
    { ok: false, reason: 'mode-unavailable' },
  )
  assert.deepEqual(hMissing.requests.map((r) => r.method), ['initialize', 'session/new'])

  // 显式拒绝：错误响应不静默发送
  const hReject = makeHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
    if (msg.method === 'session/new') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          sessionId: 's',
          modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }] },
        },
      })
      return
    }
    if (msg.method === 'session/set_mode') {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'mode refused' } })
    }
  })
  assert.deepEqual(
    await runAcpAgentChat({ instance: INST_A, model: 'default', mode: 'plan', user: 'hi' }, hReject.ops),
    { ok: false, reason: 'mode-rejected' },
  )
  assert.deepEqual(hReject.requests.map((r) => r.method), ['initialize', 'session/new', 'session/set_mode'])

  // 响应回声与请求不一致：确认失败，不发 prompt
  const hMismatch = makeHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
    if (msg.method === 'session/new') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          sessionId: 's',
          modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }] },
        },
      })
      return
    }
    if (msg.method === 'session/set_mode') {
      send({ jsonrpc: '2.0', id, result: { modes: { currentModeId: 'ask' } } })
    }
  })
  assert.deepEqual(
    await runAcpAgentChat({ instance: INST_A, model: 'default', mode: 'plan', user: 'hi' }, hMismatch.ops),
    { ok: false, reason: 'mode-rejected' },
  )
  assert.equal(hMismatch.requests.some((r) => r.method === 'session/prompt'), false)
})

test('ACP 原生模式：configOptions(category=mode) 走 set_config_option 并校验返回', async () => {
  const modeOption = (currentValue: string) => ({
    id: 'permission-mode',
    category: 'mode',
    type: 'select',
    currentValue,
    options: [
      { value: 'ask', name: 'Ask' },
      { value: 'auto', name: 'Auto' },
    ],
  })
  const h = makeHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 's', configOptions: [modeOption('ask')] } })
      return
    }
    if (msg.method === 'session/set_config_option') {
      send({ jsonrpc: '2.0', id, result: { configOptions: [modeOption('auto')] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'auto ok' } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const res = await runAcpAgentChat({ instance: INST_A, model: 'default', mode: 'auto', user: 'hi' }, h.ops)
  assert.deepEqual(res, { ok: true, text: 'auto ok' })
  assert.deepEqual(h.requests.map((r) => r.method), [
    'initialize', 'session/new', 'session/set_config_option', 'session/prompt',
  ])
  assert.deepEqual(h.requests[2]!.params, { sessionId: 's', configId: 'permission-mode', value: 'auto' })

  const hNoConfirm = makeHarness(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 's', configOptions: [modeOption('ask')] } })
      return
    }
    if (msg.method === 'session/set_config_option') {
      send({ jsonrpc: '2.0', id, result: {} })
    }
  })
  assert.deepEqual(
    await runAcpAgentChat({ instance: INST_A, model: 'default', mode: 'auto', user: 'hi' }, hNoConfirm.ops),
    { ok: false, reason: 'mode-rejected' },
  )
  assert.equal(hNoConfirm.requests.some((r) => r.method === 'session/prompt'), false)
})

test('UI 选择→真实 ACP 请求 A→B→A：同命令两实例独立，模式随会话且另一对话不变', async () => {
  const shared = { command: '/opt/shared-acp', args: ['acp'], enabled: true }
  const a: AcpRegistryInstance = { id: 'acp-a', name: 'Instance A', ...shared }
  const b: AcpRegistryInstance = { id: 'acp-b', name: 'Instance B', ...shared }
  const capabilities = {
    protocolVersion: 1,
    agent: { name: 'Fake', version: '1' },
    authMethods: [],
    sessions: { load: false, resume: false, list: false },
    tools: { acpToolCalls: true, mcpStdio: true, mcpHttp: false, mcpSse: false },
    prompt: { image: false, audio: false, embeddedContext: false },
    modes: {
      available: [
        { id: 'mode-a', name: 'Mode A', description: '' },
        { id: 'mode-b', name: 'Mode B', description: '' },
      ],
      currentId: 'mode-a',
      canSelect: true,
    },
    models: null,
  }
  const ai = normalizeAiPrefs({
    configs: [],
    authMode: 'ask',
    acpSelectedId: 'acp-b',
    acpInstances: [a, b],
    acpCapabilities: {
      'acp-a': { fingerprint: acpInstanceFingerprint(a), capabilities },
      'acp-b': { fingerprint: acpInstanceFingerprint(b), capabilities },
    },
  })
  const optionA = assistantAgentOptions(ai).find(o => o.key === 'acp:acp-a')!
  const optionB = assistantAgentOptions(ai).find(o => o.key === 'acp:acp-b')!
  assert.notEqual(optionA.configId, optionB.configId)
  // UI 选择 A 与 B，显式会话选择分别记住各自的模式；全局默认是 B
  const selA = selectAssistantAgent(ai, optionA.key)!
  const selB = selectAssistantAgent(ai, optionB.key)!
  const recA = {
    ...createAssistantSessionRecord({ id: 'sa', materials: { kind: 'explicit' as const, scope: [] }, now: 1 }),
    selectedAgent: selA.agent,
    selectedModel: selA.model,
    selectedAgentMode: selectAssistantAgentMode(ai, selA, 'mode-a')!.mode,
  }
  const recB = {
    ...createAssistantSessionRecord({ id: 'sb', materials: { kind: 'explicit' as const, scope: [] }, now: 2 }),
    selectedAgent: selB.agent,
    selectedModel: selB.model,
    selectedAgentMode: selectAssistantAgentMode(ai, selB, 'mode-b')!.mode,
  }
  const state = normalizeAssistantSessions({ activeId: 'sa', sessions: [recA, recB] })
  assert.equal(state.sessions.find(s => s.id === 'sa')!.selectedAgent, 'acp:acp-a')
  assert.equal(state.sessions.find(s => s.id === 'sb')!.selectedAgent, 'acp:acp-b')
  assert.equal(state.sessions.find(s => s.id === 'sb')!.selectedAgentMode, 'mode-b')
  const routeA = resolveAssistantAgentRoute(ai, {
    agent: state.sessions.find(s => s.id === 'sa')!.selectedAgent,
    mode: state.sessions.find(s => s.id === 'sa')!.selectedAgentMode,
    model: state.sessions.find(s => s.id === 'sa')!.selectedModel,
  })
  const routeB = resolveAssistantAgentRoute(ai, {
    agent: state.sessions.find(s => s.id === 'sb')!.selectedAgent,
    mode: state.sessions.find(s => s.id === 'sb')!.selectedAgentMode,
    model: state.sessions.find(s => s.id === 'sb')!.selectedModel,
  })
  assert.equal(routeA.kind, 'config')
  assert.equal(routeB.kind, 'config')
  assert.equal(routeA.config.acpInstanceId, 'acp-a', '显式会话选择优先于全局 acpSelectedId=acp-b')
  assert.equal(routeA.intent.mode, 'mode-a')
  assert.equal(routeB.intent.mode, 'mode-b')

  const h = makeHarness(({ index, msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
    if (msg.method === 'session/new') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          sessionId: `s-${index}`,
          modes: {
            currentModeId: 'mode-a',
            availableModes: capabilities.modes.available.map(m => ({ id: m.id, name: m.name })),
          },
          configOptions: [],
        },
      })
      return
    }
    if (msg.method === 'session/set_mode') {
      const modeId = (msg.params as { modeId?: string } | undefined)?.modeId ?? ''
      send({ jsonrpc: '2.0', id, result: { modes: { currentModeId: modeId } } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: `s-${index}`, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `reply-${index}` } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const ops: AgentHostOps = {
    ...h.ops,
    resolveAcpExecutable: (command) => command === shared.command ? 'C:/bin/shared.exe' : undefined,
  }
  syncAcpRegistry(ai.acpInstances)
  const askByRoute = async (route: Extract<typeof routeA, { kind: 'config' }>) => {
    const instance = resolveRegisteredAcpInstance(route.config.acpInstanceId)
    assert.ok(instance)
    return runAcpAgentChat({
      instance,
      model: route.model,
      ...(route.intent.mode !== undefined ? { mode: route.intent.mode } : {}),
      user: 'hi',
    }, ops)
  }
  assert.deepEqual(await askByRoute(routeA), { ok: true, text: 'reply-0' })
  assert.deepEqual(await askByRoute(routeB), { ok: true, text: 'reply-1' })
  assert.deepEqual(await askByRoute(routeA), { ok: true, text: 'reply-2' })

  assert.deepEqual(h.spawns.map(s => [s.file, ...s.args]), [
    ['C:/bin/shared.exe', 'acp'],
    ['C:/bin/shared.exe', 'acp'],
    ['C:/bin/shared.exe', 'acp'],
  ], '两个实例命令相同但仍是独立进程')
  assert.deepEqual(
    h.requests.filter(r => r.method === 'session/set_mode').map(r => (r.params as { modeId: string }).modeId),
    ['mode-a', 'mode-b', 'mode-a'],
  )
  assert.equal(h.requests.filter(r => r.method === 'session/prompt').length, 3)
  // 跑完 A/B/A 后两条会话的选择仍各自独立，另一对话没有被改写
  const after = normalizeAssistantSessions({ sessions: [state.sessions[0]!, state.sessions[1]!] })
  assert.equal(after.sessions.find(s => s.id === 'sa')!.selectedAgentMode, 'mode-a')
  assert.equal(after.sessions.find(s => s.id === 'sb')!.selectedAgentMode, 'mode-b')
})

test('ACP 原生续接：session/resume 成功走增量 prompt 且模式仍在 prompt 前应用；失败不新建', async () => {
  const modes = {
    currentModeId: 'ask',
    availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }],
  }
  const runtimeScript = (over?: { failResume?: boolean }) => {
    let currentSessionId = ''
    return ({ index, msg, send }: ScriptCtx) => {
      const id = msg.id
      if (msg.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id,
          result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } },
        })
        return
      }
      if (msg.method === 'session/new') {
        currentSessionId = `new-${index}`
        send({ jsonrpc: '2.0', id, result: { sessionId: currentSessionId, modes } })
        return
      }
      if (msg.method === 'session/resume' || msg.method === 'session/load') {
        if (over?.failResume === true) {
          send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'session not found' } })
          return
        }
        const sid = (msg.params as { sessionId?: string } | undefined)?.sessionId ?? ''
        currentSessionId = sid
        send({ jsonrpc: '2.0', id, result: { sessionId: sid, modes } })
        return
      }
      if (msg.method === 'session/set_mode') {
        const modeId = (msg.params as { modeId?: string } | undefined)?.modeId ?? ''
        send({ jsonrpc: '2.0', id, result: { modes: { ...modes, currentModeId: modeId } } })
        return
      }
      if (msg.method === 'session/prompt') {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: currentSessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'resumed ok' } },
          },
        })
        send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
      }
    }
  }
  const previous: AssistantNativeSessionBinding = {
    provider: 'acp',
    providerInstance: NATIVE_A,
    libraryId: 'lib-1',
    cwd: '/tmp/stable/acp-a',
    nativeId: 'native-a',
    updatedAt: 1,
  }
  const h = makeHarness(runtimeScript())
  const ops: AgentHostOps = {
    ...h.ops,
    ensureSessionDir: (scope) => scope.includes(NATIVE_A) ? '/tmp/stable/acp-a' : undefined,
  }
  const res = await runAcpAgentChat({
    instance: INST_A,
    model: 'default',
    mode: 'plan',
    user: 'INCREMENT-ONLY',
    nativeSession: {
      libraryId: 'lib-1',
      previous,
      resumePrompt: { system: 'SYS', user: 'INCREMENT-ONLY' },
    },
  }, ops)
  assert.equal(res.ok, true)
  assert.equal(res.session?.status, 'resumed')
  assert.equal(res.session?.nativeId, 'native-a')
  assert.equal(res.session?.cwd, '/tmp/stable/acp-a')
  assert.deepEqual(h.requests.map(r => r.method), [
    'initialize', 'session/resume', 'session/set_mode', 'session/prompt',
  ])
  assert.deepEqual(h.requests[1]!.params, {
    sessionId: 'native-a',
    cwd: '/tmp/stable/acp-a',
    mcpServers: [],
  })
  assert.deepEqual(h.requests[2]!.params, { sessionId: 'native-a', modeId: 'plan' })
  assert.deepEqual(h.requests[3]!.params, {
    sessionId: 'native-a',
    prompt: [{ type: 'text', text: 'SYS\n\nINCREMENT-ONLY' }],
  })
  assert.equal(h.requests.some(r => r.method === 'session/new'), false)

  const failedHarness = makeHarness(runtimeScript({ failResume: true }))
  const failedOps: AgentHostOps = {
    ...failedHarness.ops,
    ensureSessionDir: () => '/tmp/stable/acp-a',
  }
  const failed = await runAcpAgentChat({
    instance: INST_A,
    model: 'default',
    user: 'SHOULD-NOT-SEND',
    nativeSession: { libraryId: 'lib-1', previous, resumePrompt: { user: 'INCREMENT' } },
  }, failedOps)
  assert.deepEqual(failed, {
    ok: false,
    reason: 'bad-response',
    session: {
      status: 'resume-failed',
      provider: 'acp',
      providerInstance: NATIVE_A,
      libraryId: 'lib-1',
      cwd: '/tmp/stable/acp-a',
      detail: 'resume-load-failed',
    },
  })
  assert.deepEqual(failedHarness.requests.map(r => r.method), [
    'initialize', 'session/resume', 'session/load',
  ])

  const mismatchHarness = makeHarness(runtimeScript())
  const mismatchOps: AgentHostOps = { ...mismatchHarness.ops, ensureSessionDir: () => '/tmp/stable/other' }
  const mismatch = await runAcpAgentChat({
    instance: INST_A,
    model: 'default',
    user: 'X',
    nativeSession: { libraryId: 'lib-1', previous },
  }, mismatchOps)
  assert.equal(mismatch.ok, false)
  assert.equal(!mismatch.ok && mismatch.reason, 'bad-args')
  assert.equal(mismatch.session?.status, 'resume-failed')
  assert.equal(mismatch.session?.detail, 'binding-mismatch')
  assert.equal(mismatchHarness.spawns.length, 0)

  const noDir = await runAcpAgentChat({
    instance: INST_A,
    model: 'default',
    user: 'X',
    nativeSession: { libraryId: 'lib-1' },
  }, h.ops)
  assert.equal(noDir.ok, false)
  assert.equal(noDir.session?.status, 'unsupported')
  assert.equal(noDir.session?.detail, 'workspace-unavailable')
})

test('同一对话 A→B→A：本地历史保留、各自原生ID、遗漏上下文交接且不重发全历史', async () => {
  const sharedInstances: AcpRegistryInstance[] = [
    { id: 'acp-a', name: 'Same Command A', command: '/opt/shared', args: ['acp'], enabled: true },
    { id: 'acp-b', name: 'Same Command B', command: '/opt/shared', args: ['acp'], enabled: true },
  ]
  const sharedNativeA = acpNativeProviderInstance(sharedInstances[0]!)!
  const sharedNativeB = acpNativeProviderInstance(sharedInstances[1]!)!
  const sessionIds = new Map<number, string>()
  const h = makeHarness(({ index, msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { resume: {}, systemPrompt: {} },
            mcpCapabilities: { http: true },
            promptCapabilities: { embeddedContext: true },
          },
        },
      })
      return
    }
    if (msg.method === 'session/new') {
      const sid = `native-${index}`
      sessionIds.set(index, sid)
      send({
        jsonrpc: '2.0',
        id,
        result: {
          sessionId: sid,
          modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }] },
        },
      })
      return
    }
    if (msg.method === 'session/resume') {
      const sid = (msg.params as { sessionId?: string } | undefined)?.sessionId ?? ''
      sessionIds.set(index, sid)
      send({
        jsonrpc: '2.0',
        id,
        result: {
          sessionId: sid,
          modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }] },
        },
      })
      return
    }
    if (msg.method === 'session/set_mode') {
      const modeId = (msg.params as { modeId?: string } | undefined)?.modeId ?? ''
      send({
        jsonrpc: '2.0',
        id,
        result: { modes: { currentModeId: modeId, availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }] } },
      })
      return
    }
    if (msg.method === 'session/prompt') {
      const sid = sessionIds.get(index) ?? ''
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `reply-${index}` } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const ops: AgentHostOps = {
    ...h.ops,
    resolveAcpExecutable: (command) => command === '/opt/shared' ? 'C:/bin/shared.exe' : undefined,
    ensureSessionDir: (scope) => scope.includes(sharedNativeA)
      ? '/tmp/stable/acp-a'
      : scope.includes(sharedNativeB)
        ? '/tmp/stable/acp-b'
        : undefined,
  }
  const turns: Array<{ question: string; text: string; askedAt?: number; answeredAt?: number }> = []
  let bindings: AssistantNativeSessionBinding[] = []
  let clock = 100
  const sendTurn = async (instance: AcpRegistryInstance, question: string) => {
    const resolved = resolveAcpRoute(sharedInstances, instance.id)
    assert.equal(resolved.ok, true)
    if (!resolved.ok) throw new Error('route missing')
    const route = resolved.route
    const previous = findNativeSessionBinding(bindings, {
      provider: route.provider,
      providerInstance: route.providerInstance,
      libraryId: 'lib-1',
    })
    const handoff = buildAssistantHandoff({ turns, binding: previous })
    const prompt = withAssistantContext({ user: question }, handoff.context)
    const result = await runAcpAgentChat({
      instance,
      model: 'default',
      mode: 'plan',
      user: prompt.user,
      mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'tok-context' },
      ...(prompt.context !== undefined ? { context: prompt.context } : {}),
      nativeSession: {
        libraryId: 'lib-1',
        ...(previous ? { previous } : {}),
        resumePrompt: prompt,
      },
    }, ops)
    assert.equal(result.ok, true)
    if (!result.ok) throw new Error(result.reason)
    assert.equal(result.session?.status, previous ? 'resumed' : 'created')
    if (previous) assert.equal(result.session?.nativeId, previous.nativeId)
    turns.push({ question, text: `answer-${turns.length + 1}`, askedAt: clock++, answeredAt: clock++ })
    const base: AssistantNativeSessionBinding = {
      provider: route.provider,
      providerInstance: route.providerInstance,
      libraryId: 'lib-1',
      cwd: result.session?.cwd ?? '',
      nativeId: result.session?.nativeId ?? '',
      updatedAt: Date.now(),
    }
    bindings = upsertNativeSessionBinding(bindings, withNativeSessionDeliveredItems(
      base,
      assistantHandoffItemIds(turns),
      Date.now(),
    ))
    return { handoff, prompt, result }
  }

  const a1 = await sendTurn(sharedInstances[0]!, 'Q-ONE')
  assert.equal(a1.handoff.strategy, 'none')
  assert.equal(a1.handoff.context, '')
  const b2 = await sendTurn(sharedInstances[1]!, 'Q-TWO')
  assert.equal(b2.handoff.strategy, 'full_thread_summary')
  assert.equal(b2.prompt.user, 'Q-TWO', '用户原文不被交接上下文污染')
  assert.match(b2.prompt.context ?? '', /Q-ONE/)
  const a3 = await sendTurn(sharedInstances[0]!, 'Q-THREE')
  assert.equal(a3.handoff.strategy, 'delta_since_target_last_seen')
  assert.equal(a3.prompt.user, 'Q-THREE')
  assert.match(a3.prompt.context ?? '', /Q-TWO/)
  assert.doesNotMatch(a3.prompt.context ?? '', /Q-ONE/, '回到 A 时只交接遗漏的 B 轮次，不重发全历史')
  assert.equal(a3.result.session?.status, 'resumed')
  assert.equal(a3.result.session?.nativeId, 'native-0')
  assert.equal(b2.result.session?.nativeId, 'native-1')
  assert.equal(findNativeSessionBinding(bindings, {
    provider: 'acp', providerInstance: sharedNativeA, libraryId: 'lib-1',
  })?.nativeId, 'native-0')
  assert.equal(findNativeSessionBinding(bindings, {
    provider: 'acp', providerInstance: sharedNativeB, libraryId: 'lib-1',
  })?.nativeId, 'native-1')
  assert.equal(turns.length, 3, '本地历史完整保留')

  const promptBlocks = h.requests.filter(r => r.method === 'session/prompt')
    .map(r => (r.params as { prompt: { type: string; text?: string; resource?: unknown }[] }).prompt)
  assert.equal(promptBlocks.length, 3)
  assert.deepEqual(promptBlocks.map(blocks => blocks[0]), [
    { type: 'text', text: 'Q-ONE' },
    { type: 'text', text: 'Q-TWO' },
    { type: 'text', text: 'Q-THREE' },
  ], '原生历史用户文本只保留原文')
  assert.ok(promptBlocks.every(blocks => blocks.length === 1 && blocks[0]!.type === 'text'), '上下文不升为 resource/system 块')
  const systemPrompts = h.requests
    .filter(r => r.method === 'session/new' || r.method === 'session/resume')
    .map(r => (r.params as { systemPrompt?: { content: { text: string }[] } }).systemPrompt)
    .filter((systemPrompt): systemPrompt is { content: { text: string }[] } => systemPrompt !== undefined)
    .map(systemPrompt => systemPrompt.content.map(c => c.text).join('\n'))
  assert.ok(systemPrompts.length >= 2)
  assert.ok(systemPrompts.every(text => text.includes('qua_get_turn_context') && !text.includes('Context handoff')))
  assert.equal(JSON.stringify(h.requests).includes('Context handoff'), false, '交接数据不进入系统/用户可见载荷')
  assert.equal(h.requests.filter(r => r.method === 'session/new').length, 2)
  assert.equal(h.requests.filter(r => r.method === 'session/resume').length, 1)
  assert.equal(h.requests.filter(r => r.method === 'session/set_mode').length, 3)

  // 另一对话不共享/不改写此会话的原生绑定
  const base = createAssistantSessionRecord({ id: 's-other', materials: { kind: 'explicit', scope: [] }, now: 1 })
  const state = normalizeAssistantSessions({
    sessions: [
      { ...base, id: 's-this', messages: turns.map(t => ({ question: t.question, text: t.text, sources: [] })), nativeSessions: bindings },
      { ...base, id: 's-other' },
    ],
  })
  assert.equal(state.sessions.find(s => s.id === 's-this')?.nativeSessions?.length, 2)
  assert.equal(state.sessions.find(s => s.id === 's-other')?.nativeSessions, undefined)
})
