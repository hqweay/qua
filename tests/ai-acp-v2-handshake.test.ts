import { test } from 'node:test'
import assert from 'node:assert/strict'
import { acpInitializeParams, parseAcpHandshake } from '../src/core/ai/acp-handshake.ts'
import { probeAcpCapabilities, type AcpProbeConnection } from '../src/core/ai/acp-probe.ts'
import { acpReasoningConfig, applyAcpSessionCapabilities, parseAcpInitializeCapabilities, sanitizeAcpCapabilities } from '../src/core/ai/acp-registry.ts'

const v2 = (overrides: Record<string, unknown> = {}) => ({
  protocolVersion: 2,
  info: { name: 'fixture-agent', version: '2.4.0' },
  capabilities: {
    session: {
      mcp: { stdio: {}, http: {} },
      prompt: { image: {}, embeddedContext: {} },
      systemPrompt: {},
    },
  },
  authMethods: [{ methodId: 'agent-sign-in', name: 'Agent sign in', type: 'agent' }],
  ...overrides,
})

function connection(replies: Record<string, { result?: unknown; error?: unknown }>, calls: { method: string; params?: Record<string, unknown> }[]): AcpProbeConnection {
  return {
    async request(method, params) {
      calls.push({ method, ...(params ? { params } : {}) })
      return replies[method] ?? { result: {} }
    },
    close() {},
  }
}

test('ACP v2 handshake: sends protocol-specific initialize shapes and negotiates v1 fallback', async () => {
  assert.deepEqual(acpInitializeParams(1), {
    protocolVersion: 1, clientCapabilities: { _meta: { 'opencode/child-session-updates': true } }, clientInfo: { name: 'Qua', version: '0.1.0' },
  })
  assert.deepEqual(acpInitializeParams(2, true), {
    protocolVersion: 2, capabilities: {}, info: { name: 'Qua', version: '0.1.0' },
  })
  const normalV1 = acpInitializeParams(1, false)
  const probeV1 = acpInitializeParams(1, true)
  assert.deepEqual(normalV1.clientCapabilities, { _meta: { 'opencode/child-session-updates': true } })
  assert.deepEqual(probeV1.clientCapabilities, {})
  const calls: { method: string; params?: Record<string, unknown> }[] = []
  const result = await probeAcpCapabilities(connection({
    initialize: { result: { protocolVersion: 1, agentInfo: { name: 'legacy', version: '1' }, agentCapabilities: { loadSession: true } } },
    'session/new': { result: { sessionId: 's-v1' } },
  }, calls), { cwd: '/tmp/empty' })
  assert.equal(result.ok, true)
  assert.equal(result.capabilities.protocolVersion, 1)
  assert.equal(calls[0].params?.protocolVersion, 2)
  assert.deepEqual(calls.map(({ method }) => method), ['initialize', 'session/new'])
})

test('ACP v1 handshake: systemPrompt support reuses the ACP session capability shape', () => {
  const parsed = parseAcpHandshake({
    protocolVersion: 1,
    agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
  }, 1)
  assert.equal(parsed.ok, true)
  if (parsed.ok) assert.equal(parsed.systemPrompt, true)
})

test('ACP v2 handshake: validates required shape and rejects unsupported negotiation', () => {
  for (const raw of [
    null,
    { protocolVersion: 3, info: { name: 'x', version: '1' }, capabilities: {} },
    { protocolVersion: 2, info: { name: 'x', version: '1' } },
    { protocolVersion: 2, capabilities: {}, info: { name: '', version: '1' } },
    { protocolVersion: 2, capabilities: {}, info: { name: 'x', version: '1' }, authMethods: {} },
  ]) assert.equal(parseAcpHandshake(raw, 2).ok, false)
  assert.deepEqual(parseAcpHandshake(v2(), 1), { ok: false, error: 'unsupported-protocol-version' })
})

test('ACP v2 handshake: maps explicit MCP and prompt markers with config categories', async () => {
  const handshake = parseAcpHandshake(v2({
    capabilities: { session: { mcp: { http: {} }, prompt: { audio: {} } } },
  }), 2)
  assert.equal(handshake.ok, true)
  if (!handshake.ok) return
  assert.equal(handshake.caps.tools.mcpStdio, false)
  assert.equal(handshake.caps.tools.mcpHttp, true)
  assert.equal(handshake.caps.prompt.audio, true)
  assert.equal(handshake.caps.prompt.image, false)
  assert.equal(handshake.systemPrompt, false)
  assert.equal(parseAcpInitializeCapabilities(v2()).tools.mcpStdio, true)
  assert.equal(sanitizeAcpCapabilities(handshake.caps).tools.mcpStdio, false)

  const session = {
    sessionId: 's-v2',
    configOptions: [
      { configId: 'model', category: 'model', type: 'select', currentValue: 'm2', options: [{ value: 'm1' }, { value: 'm2' }] },
      { configId: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low' }, { value: 'high' }] },
    ],
  }
  assert.deepEqual(acpReasoningConfig(session.configOptions), { configId: 'thought_level', values: ['low', 'high'] })
  const persistent = applyAcpSessionCapabilities(handshake.caps, session)
  assert.deepEqual(persistent.models, { currentId: 'm2', available: [{ id: 'm1', name: 'm1' }, { id: 'm2', name: 'm2' }] })
  assert.deepEqual(persistent.reasoningLevels, ['low', 'high'])
})

test('ACP v2 handshake: user-selected agent auth uses auth/login and then session/new', async () => {
  const calls: { method: string; params?: Record<string, unknown> }[] = []
  const result = await probeAcpCapabilities(connection({
    initialize: { result: v2() },
    'auth/login': { result: {} },
    'session/new': { result: { sessionId: 's-v2', configOptions: [] } },
  }, calls), { cwd: '/tmp/empty', authMethodId: 'agent-sign-in' })
  assert.equal(result.ok, true)
  assert.deepEqual(calls.map(({ method }) => method), ['initialize', 'auth/login', 'session/new'])
  assert.deepEqual(calls[1].params, { methodId: 'agent-sign-in' })
  assert.equal(result.capabilities.authMethods[0].id, 'agent-sign-in')
})

test('ACP v2 handshake: malformed or ambiguous login IDs cannot start authentication', async () => {
  const valid = { methodId: 'login', name: 'One', type: 'agent' }
  for (const authMethods of [
    [{ methodId: 'login', name: 'Missing type' }],
    [{ ...valid, methodId: ' login ' }],
    [valid, { ...valid, type: 'terminal' }],
    [valid, { ...valid, name: 'Two' }],
  ]) {
    const calls: { method: string; params?: Record<string, unknown> }[] = []
    const result = await probeAcpCapabilities(connection({
      initialize: { result: v2({ authMethods }) },
    }, calls), { cwd: '/tmp/empty', authMethodId: 'login' })
    assert.equal(result.error, 'auth-method-unavailable')
    assert.deepEqual(result.capabilities.authMethods, [])
    assert.deepEqual(calls.map(item => item.method), ['initialize'])
  }
})

test('ACP v2 handshake: terminal and unknown method types are never delegated to auth/login', async () => {
  for (const method of [
    { methodId: 'login', name: 'Terminal', type: 'terminal' },
    { methodId: 'login', name: 'Future', type: 'environment' },
  ]) {
    const calls: { method: string; params?: Record<string, unknown> }[] = []
    const result = await probeAcpCapabilities(connection({
      initialize: { result: v2({ authMethods: [method] }) },
      'session/new': { result: { sessionId: 's' } },
    }, calls), { cwd: '/tmp/empty', authMethodId: 'login' })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'auth-method-unavailable')
    assert.deepEqual(calls.map(({ method: name }) => name), ['initialize'])
  }
})
