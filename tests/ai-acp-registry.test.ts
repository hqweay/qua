import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ACP_NATIVE_PRESETS,
  ACP_REGISTRY_MAX_INSTANCES,
  acpInstanceFingerprint,
  applyAcpSessionCapabilities,
  emptyAcpCapabilities,
  normalizeAcpInstance,
  normalizeAcpRegistry,
  parseAcpCapabilities,
  parseAcpInitializeCapabilities,
} from '../src/core/ai/acp-registry.ts'
import {
  acpLineConnection,
  probeAcpCapabilities,
  probeAcpRegistryInstance,
  type AcpProbeConnection,
} from '../src/core/ai/acp-probe.ts'
import { normalizeAiPrefs } from '../src/core/ai/config.ts'
import { sanitizeAcpProbeResult } from '../src/core/ai/acp-probe.ts'

test('实例的工具授权影响指纹，未知策略不提升为默认授权', () => {
  const raw = { id: 'text-only', name: 'Private', command: 'acp', args: [], enabled: true }
  const disabled = normalizeAcpInstance({ ...raw, tools: 'none' })
  assert.ok(disabled)
  assert.equal(disabled.tools, 'none')
  assert.notEqual(acpInstanceFingerprint(disabled), acpInstanceFingerprint(raw))
  assert.equal(normalizeAcpInstance({ ...raw, tools: 'unexpected' }), undefined)
  assert.deepEqual(normalizeAiPrefs({ acpInstances: [disabled] }).acpInstances, [disabled])
})

test('ACP 注册：argv 原样保留或整条拒绝，缺省为空，名称命令 trim，按 id 去重限量', () => {
  const raw = [
    { id: 'a', name: ' Agent A ', command: ' /opt/a ', args: ['acp'], enabled: true },
    { id: 'a', name: 'dup', command: '/opt/dup', args: [], enabled: true },
    { id: 'b', name: 'B', command: '/opt/b' },
    { id: 'b2', name: '', command: '/opt/b2', args: [], enabled: true },
    { id: 'bad id', name: 'X', command: '/opt/x', args: [], enabled: true },
    { id: 'c', name: 'C', command: '/opt/c', args: Array.from({ length: 33 }, (_, i) => `--a${i}`) },
  ]
  const normalized = normalizeAcpRegistry(raw)
  assert.deepEqual(normalized.map((x) => x.id), ['a', 'b'])
  assert.deepEqual(normalized[0], {
    id: 'a',
    name: 'Agent A',
    command: '/opt/a',
    args: ['acp'],
    enabled: true,
  })
  assert.equal(normalized[1]!.enabled, false)
  assert.deepEqual(normalized[1]!.args, [])
  assert.equal(normalizeAcpInstance({ id: 'x', name: 'X', command: '', args: [] }), undefined)
  const maxArgs = Array.from({ length: 32 }, (_, i) => `--arg-${i}-${'x'.repeat(240)}`)
  assert.deepEqual(
    normalizeAcpInstance({ id: 'max', name: 'Max', command: '/opt/max', args: maxArgs }),
    { id: 'max', name: 'Max', command: '/opt/max', args: maxArgs, enabled: false },
  )
  assert.deepEqual(
    normalizeAcpInstance({
      id: 'spaces', name: ' Agent ', command: ' C:\\Program Files\\Agent.exe ',
      args: ['--config', 'C:\\Program Files\\Agent\\config.json'],
    }),
    {
      id: 'spaces', name: 'Agent', command: 'C:\\Program Files\\Agent.exe',
      args: ['--config', 'C:\\Program Files\\Agent\\config.json'], enabled: false,
    },
  )
  for (const args of [
    null,
    'acp',
    1,
    ['acp', 1],
    [''],
    ['   '],
    [' acp'],
    ['acp '],
    ['acp\u0001'],
    ['x'.repeat(257)],
    Array.from({ length: 33 }, (_, i) => `--arg-${i}`),
  ]) {
    assert.equal(normalizeAcpInstance({ id: 'bad-args', name: 'Bad args', command: '/opt/a', args }), undefined)
  }
  assert.deepEqual(
    normalizeAcpInstance({ id: 'exact-arg-limit', name: 'Args', command: '/opt/a', args: Array(32).fill('x'.repeat(256)) })?.args,
    Array(32).fill('x'.repeat(256)),
  )
  assert.equal(normalizeAcpRegistry(Array.from({ length: ACP_REGISTRY_MAX_INSTANCES + 1 }, (_, i) => ({
    id: `i${i}`, name: `N${i}`, command: '/opt/x', args: [], enabled: true,
  }))).length, ACP_REGISTRY_MAX_INSTANCES)
  assert.ok(ACP_NATIVE_PRESETS.some((p) => p.key === 'opencode'))
  assert.ok(ACP_NATIVE_PRESETS.some((p) => p.key === 'gemini'))
})

test('ACP 注册：设备偏好归一保留实例列表且未声明 enabled 视为 false', () => {
  const prefs = normalizeAiPrefs({
    configs: [],
    authMode: 'ask',
    acpInstances: [{ id: 'i1', name: 'My ACP', command: '/opt/a', args: ['--acp'] }],
    acpSelectedId: 'i1',
  })
  assert.deepEqual(prefs.acpInstances, [{ id: 'i1', name: 'My ACP', command: '/opt/a', args: ['--acp'], enabled: false }])
  assert.equal(prefs.acpSelectedId, 'i1')
  const dangling = normalizeAiPrefs({
    configs: [],
    authMode: 'ask',
    acpInstances: [{ id: 'i1', name: 'My ACP', command: '/opt/a', args: [] }],
    acpSelectedId: 'missing',
  })
  // 选中项指向已删除实例时保留选择（助手 fail-closed 不回落其他提供方）；改选「不选择」才清除
  assert.equal(dangling.acpSelectedId, 'missing')
  assert.equal(normalizeAiPrefs({ configs: [], authMode: 'ask', acpSelectedId: 'bad id' }).acpSelectedId, undefined)
})

test('ACP 探针结果归一：拒绝任意 shape，只保留声明过的能力字段', () => {
  const bad = sanitizeAcpProbeResult({ ok: true, phase: 'initialize', capabilities: { sessions: { load: 'yes' } } })
  assert.equal(bad.ok, false)
  assert.equal(bad.phase, 'initialize')
  assert.equal(bad.error, 'bad-output')
  assert.deepEqual(bad.capabilities.sessions, { load: false, resume: false, list: false })

  const good = sanitizeAcpProbeResult({
    ok: true,
    phase: 'done',
    error: 'ignored',
    capabilities: {
      protocolVersion: 1,
      agent: { name: 'A', version: '1' },
      sessions: { load: true, resume: true, list: false },
      tools: { mcpHttp: true },
      prompt: { image: true },
      modes: { currentId: 'ask', canSelect: true, available: [{ id: 'ask', name: 'Ask' }] },
      models: { currentId: 'm', available: [{ id: 'm', name: 'M' }] },
      authMethods: [{ id: 'login', name: 'Login', type: 'terminal' }],
    },
  })
  assert.equal(good.ok, true)
  assert.equal(good.error, '')
  assert.deepEqual(good.capabilities.sessions, { load: true, resume: true, list: false })
  assert.deepEqual(good.capabilities.tools, { acpToolCalls: true, mcpStdio: true, mcpHttp: true, mcpSse: false })
  assert.deepEqual(good.capabilities.prompt, { image: true, audio: false, embeddedContext: false })
  assert.deepEqual(good.capabilities.modes.available, [{ id: 'ask', name: 'Ask', description: '' }])
  assert.deepEqual(good.capabilities.authMethods, [{ id: 'login', name: 'Login', description: '', type: 'terminal', envVars: [] }])
})

test('ACP 能力：只按 initialize 真实声明读取，不按名字猜', () => {
  const caps = parseAcpInitializeCapabilities({
    protocolVersion: 1,
    agentInfo: { name: 'SomeAgent', version: '2.0' },
    agentCapabilities: {
      loadSession: true,
      sessionCapabilities: { list: {}, resume: {} },
      mcpCapabilities: { http: true },
      promptCapabilities: { image: true, embeddedContext: true },
    },
    authMethods: [
      { id: 'login', name: 'Login', type: 'terminal' },
      { id: 'key', name: 'Key', type: 'env_var', vars: [{ name: 'KEY', label: 'Key' }, { name: 'KEY' }] },
    ],
  })
  assert.equal(caps.protocolVersion, 1)
  assert.deepEqual(caps.agent, { name: 'SomeAgent', version: '2.0' })
  assert.deepEqual(caps.sessions, { load: true, resume: true, list: true })
  assert.deepEqual(caps.tools, { acpToolCalls: true, mcpStdio: true, mcpHttp: true, mcpSse: false })
  assert.deepEqual(caps.prompt, { image: true, audio: false, embeddedContext: true })
  assert.deepEqual(caps.authMethods, [
    { id: 'login', name: 'Login', description: '', type: 'terminal', envVars: [] },
    { id: 'key', name: 'Key', description: '', type: 'env_var', envVars: ['KEY'] },
  ])
  assert.deepEqual(caps.modes, { available: [], currentId: '', canSelect: false })
  assert.equal(caps.models, null)

  const bare = parseAcpCapabilities({ protocolVersion: 1 })
  assert.deepEqual(bare.sessions, { load: false, resume: false, list: false })
  assert.deepEqual(bare.tools, { acpToolCalls: true, mcpStdio: true, mcpHttp: false, mcpSse: false })
  assert.deepEqual(bare.prompt, { image: false, audio: false, embeddedContext: false })
})

test('ACP 能力：session/new 的模式/模型只取真实返回，兼容 configOptions 分组', () => {
  const base = parseAcpInitializeCapabilities({ protocolVersion: 1, agentCapabilities: { loadSession: true } })
  const withModes = applyAcpSessionCapabilities(base, {
    sessionId: 's1',
    modes: {
      currentModeId: 'ask',
      availableModes: [
        { id: 'ask', name: 'Ask' },
        { id: 'code', name: 'Code', description: 'Write code' },
      ],
    },
  })
  assert.deepEqual(withModes.modes, {
    available: [
      { id: 'ask', name: 'Ask', description: '' },
      { id: 'code', name: 'Code', description: 'Write code' },
    ],
    currentId: 'ask',
    canSelect: true,
  })

  const fromConfig = applyAcpSessionCapabilities(base, {
    configOptions: [
      {
        id: 'mode',
        name: 'Mode',
        type: 'select',
        category: 'mode',
        currentValue: 'plan',
        options: [{ value: 'plan', name: 'Plan' }, { value: 'act', name: 'Act' }],
      },
      {
        id: 'model',
        name: 'Model',
        type: 'select',
        category: 'model',
        currentValue: 'm2',
        options: [
          { groupId: 'g', name: 'G', options: [{ value: 'm1', name: 'M1' }, { value: 'm2', name: 'M2' }] },
        ],
      },
    ],
  })
  assert.equal(fromConfig.modes.currentId, 'plan')
  assert.deepEqual(fromConfig.modes.available.map((m) => m.id), ['plan', 'act'])
  assert.deepEqual(fromConfig.models, { currentId: 'm2', available: [{ id: 'm1', name: 'M1' }, { id: 'm2', name: 'M2' }] })
})

test('ACP 探测：发送空客户端能力/空 MCP，不发送 prompt，权限请求一律取消', async () => {
  const calls: { method: string; params?: Record<string, unknown> }[] = []
  const replies: Record<string, unknown> = {}
  const connection: AcpProbeConnection = {
    async request(method, params) {
      calls.push({ method, ...(params !== undefined ? { params } : {}) })
      return replies[method] as { result?: unknown; error?: unknown }
    },
    close() {
      replies.closed = true
    },
  }
  replies.initialize = {
    result: {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
    },
  }
  replies['session/new'] = {
    result: { sessionId: 's', modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }] } },
  }
  const result = await probeAcpCapabilities(connection, { cwd: '/tmp/empty' })
  assert.equal(result.ok, true)
  assert.equal(result.phase, 'done')
  assert.equal(result.capabilities.sessions.load, true)
  assert.equal(result.capabilities.sessions.resume, true)
  assert.equal(result.capabilities.modes.currentId, 'ask')
  assert.deepEqual(calls, [
    {
      method: 'initialize',
      params: {
        protocolVersion: 2,
        capabilities: {},
        info: { name: 'Qua', version: '0.1.0' },
      },
    },
    { method: 'session/new', params: { cwd: '/tmp/empty', mcpServers: [] } },
  ])
  assert.equal(replies.closed, true)
})

test('ACP 探测：initialize/session 失败保留真实能力并标出阶段', async () => {
  const closed: string[] = []
  const failInit: AcpProbeConnection = {
    request: async () => ({ error: { code: -1, message: 'bad init' } }),
    close: () => { closed.push('init') },
  }
  const r1 = await probeAcpCapabilities(failInit, { cwd: '/tmp/empty' })
  assert.deepEqual({ ok: r1.ok, phase: r1.phase, error: r1.error }, { ok: false, phase: 'initialize', error: '-1 bad init' })
  assert.deepEqual(r1.capabilities, emptyAcpCapabilities())
  assert.deepEqual(closed, ['init'])

  const failSession: AcpProbeConnection = {
    request: async (method) => method === 'initialize'
      ? { result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }
      : { error: { code: -2, message: 'no session' } },
    close: () => { closed.push('session') },
  }
  const r2 = await probeAcpCapabilities(failSession, { cwd: '/tmp/empty' })
  assert.equal(r2.ok, false)
  assert.equal(r2.phase, 'session')
  assert.equal(r2.error, '-2 no session')
  assert.equal(r2.capabilities.sessions.load, true)
  assert.deepEqual(closed, ['init', 'session'])
})

test('ACP 行连接：权限请求回 cancelled，其他请求回 method not found，不自动允许', async () => {
  const written: Record<string, unknown>[] = []
  const handle = {
    write: (text: string) => { written.push(JSON.parse(text.trim())) },
    close: () => {},
  }
  const conn = acpLineConnection(handle)
  const pending = conn.request('initialize', { protocolVersion: 1 })
  conn.feed(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/request_permission', id: 9, params: { options: [{ optionId: 'allow', kind: 'allow_once' }] } })}\n`)
  conn.feed(`${JSON.stringify({ jsonrpc: '2.0', method: 'fs/read_text_file', id: 10, params: {} })}\n`)
  conn.feed(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })}\n`)
  conn.feed(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/request_permission', id: 'apply', params: {} })}\n`)
  assert.deepEqual(written[3], { jsonrpc: '2.0', id: 'apply', result: { outcome: { outcome: 'cancelled' } } })
  const response = await pending
  assert.deepEqual(response.result, { protocolVersion: 1 })
  assert.deepEqual(written[1], {
    jsonrpc: '2.0',
    id: 9,
    result: { outcome: { outcome: 'cancelled' } },
  })
  assert.deepEqual(written[2], {
    jsonrpc: '2.0',
    id: 10,
    error: { code: -32601, message: 'Method not found' },
  })
  conn.close()
})

test('ACP 探测入口：未提供 spawn 或 spawn 抛错返回失败而不假装可用', async () => {
  const noSpawn = await probeAcpRegistryInstance(undefined, '/opt/a', ['acp'], { cwd: '/tmp' })
  assert.equal(noSpawn.ok, false)
  assert.equal(noSpawn.error, 'spawn')
  const throws = await probeAcpRegistryInstance(() => { throw new Error('nope') }, '/opt/a', ['acp'], { cwd: '/tmp' })
  assert.equal(throws.ok, false)
  assert.equal(throws.error, 'spawn')
})
