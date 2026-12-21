import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  runAcpAgentChat,
  type AgentAcpHandle,
  type AgentHostOps,
  type AgentRunOptions,
  type AgentRunResult,
} from '../src/core/ai/agents.ts'
import type { AcpRegistryInstance } from '../src/core/ai/acp-registry.ts'
import { parseAcpInitializeCapabilities } from '../src/core/ai/acp-registry.ts'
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

interface ScriptCtx {
  index: number
  msg: Record<string, unknown>
  send: (obj: unknown) => void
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
          resolveResult({ ok: true, code: 0, stdout: '', stderr: '', waited: true, waitedMs: 42 })
        },
        result: finished,
      }
    },
  }
  return { ops, spawns, requests, closed, resolved }
}

function fakeAgent(file: string, text: string, sessionId: string) {
  return ({ msg, send }: ScriptCtx): void => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentInfo: { name: file, version: '1' } } })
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
      // B 故意回放带 A 会话 id 的 update，应被本会话过滤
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

test('通用 ACP 聊天：协议错误映射为现有失败原因；权限请求复用现有允许策略', async () => {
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
        params: { sessionId: 's', options: [{ optionId: 'no', kind: 'reject_once' }, { optionId: 'yes', kind: 'allow_once' }] },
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
  const res = await runAcpAgentChat({ instance: INST_A, model: 'default', user: 'hi' }, hp.ops)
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
            ? { loadSession: true, sessionCapabilities: { resume: {} } }
            : { loadSession: true, sessionCapabilities: {} },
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
      return scope.includes('acp:acp-a') ? '/tmp/stable/acp-a' : '/tmp/stable/acp-b'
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
  assert.equal(ra1.ok && ra1.session?.providerInstance, 'acp:acp-a')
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
  assert.equal(rb1.ok && rb1.session?.providerInstance, 'acp:acp-b')
  assert.equal(rb1.ok && rb1.session?.nativeId, 'sess-b')
  assert.equal(rb1.ok && rb1.session?.cwd, '/tmp/stable/acp-b')
  assert.deepEqual(scopes, ['acp\nacp:acp-a\nlib-1', 'acp\nacp:acp-b\nlib-1'])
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
        provider: ACP_NATIVE_PROVIDER, providerInstance: 'acp:acp-b', libraryId: 'lib-1',
        cwd: '/tmp/stable/acp-b', nativeId: 'sess-b', updatedAt: 1,
      },
    },
  }, ops)
  assert.deepEqual(cross, {
    ok: false,
    reason: 'bad-args',
    session: {
      status: 'resume-failed', provider: ACP_NATIVE_PROVIDER, providerInstance: 'acp:acp-a',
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
          provider: ACP_NATIVE_PROVIDER, providerInstance: 'acp:acp-a', libraryId: 'lib-1',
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
          provider: ACP_NATIVE_PROVIDER, providerInstance: 'acp:acp-b', libraryId: 'lib-1',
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
  assert.ok(prompts.some((r) => ((r.params as { prompt?: { text?: string }[] }).prompt?.[0]?.text) === 'SYS\n\nA-INCREMENT-2'))
  assert.ok(prompts.some((r) => ((r.params as { prompt?: { text?: string }[] }).prompt?.[0]?.text) === 'B-INCREMENT-2'))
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
        provider: ACP_NATIVE_PROVIDER, providerInstance: 'acp:acp-a', libraryId: 'lib-1',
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
        provider: ACP_NATIVE_PROVIDER, providerInstance: 'acp:acp-a', libraryId: 'lib-1',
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
    assert.equal(a.route.providerInstance, acpNativeProviderInstance('acp-a'))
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
