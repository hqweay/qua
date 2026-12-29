import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  acpHandleConnection,
  acpLineConnection,
  isAcpAgentAuthMethod,
  probeAcpCapabilities,
  sanitizeAcpProbeResult,
  type AcpProbeConnection,
} from '../src/core/ai/acp-probe.ts'

const initResult = (authMethods: unknown[] = [{ id: 'agent-login' }]) => ({
  protocolVersion: 1,
  authMethods,
})

function scriptedConnection(
  replies: Record<string, { result?: unknown; error?: unknown }>,
  calls: string[] = [],
): AcpProbeConnection {
  return {
    async request(method, params) {
      calls.push(method + (params?.methodId ? `:${String(params.methodId)}` : ''))
      return replies[method] ?? { result: {} }
    },
    close() {},
  }
}

test('ACP auth: ordinary probe does not call authenticate', async () => {
  const calls: string[] = []
  const result = await probeAcpCapabilities(scriptedConnection({
    initialize: { result: initResult() },
    'session/new': { result: { sessionId: 's1' } },
  }, calls), { cwd: '/tmp/empty' })
  assert.equal(result.ok, true)
  assert.deepEqual(calls, ['initialize', 'session/new'])
})

test('ACP auth: probe rejects malformed initialize responses and non-v1 protocol versions', async () => {
  for (const initialize of [
    { result: null },
    { result: [] },
    { result: {} },
    { result: { protocolVersion: 2 } },
    { result: { protocolVersion: 1, agentCapabilities: null } },
  ]) {
    const calls: string[] = []
    const result = await probeAcpCapabilities(scriptedConnection({ initialize }, calls), { cwd: '/tmp/empty' })
    assert.equal(result.ok, false)
    assert.equal(result.phase, 'initialize')
    assert.deepEqual(calls, ['initialize'])
  }
})

test('ACP auth: every probe requires a usable sessionId even without authentication', async () => {
  for (const session of [null, [], {}, { sessionId: '' }, { sessionId: '   ' }]) {
    const calls: string[] = []
    const result = await probeAcpCapabilities(scriptedConnection({
      initialize: { result: initResult() },
      'session/new': { result: session },
    }, calls), { cwd: '/tmp/empty' })
    assert.equal(result.ok, false)
    assert.equal(result.phase, 'session')
    assert.equal(result.error, 'bad-session-response')
    assert.deepEqual(calls, ['initialize', 'session/new'])
  }
})

test('ACP auth: method-type predicate follows ACP v1 agent default and rejects other flows', () => {
  assert.equal(isAcpAgentAuthMethod({ id: 'implicit' }), true)
  assert.equal(isAcpAgentAuthMethod({ id: 'agent', type: 'agent' }), true)
  assert.equal(isAcpAgentAuthMethod({ id: 'terminal', type: 'terminal' }), false)
  assert.equal(isAcpAgentAuthMethod({ id: 'environment', type: 'environment' }), false)
  assert.equal(isAcpAgentAuthMethod({ id: 'unknown', type: 'other' }), false)
})

test('ACP auth: user selected advertised agent flow authenticates before session/new', async () => {
  const calls: string[] = []
  const result = await probeAcpCapabilities(scriptedConnection({
    initialize: { result: initResult() },
    authenticate: { result: {} },
    'session/new': { result: { sessionId: 's1' } },
  }, calls), { cwd: '/tmp/empty', authMethodId: 'agent-login' })
  assert.equal(result.ok, true)
  assert.deepEqual(calls, ['initialize', 'authenticate:agent-login', 'session/new'])
})

test('ACP auth: only an exact advertised agent method can be sent to authenticate', async () => {
  for (const authMethods of [
    [{ id: 'other' }],
    [{ id: 'terminal-login', type: 'terminal' }],
    [{ id: 'environment-login', type: 'environment' }],
  ]) {
    const calls: string[] = []
    const result = await probeAcpCapabilities(scriptedConnection({
      initialize: { result: initResult(authMethods) },
      'session/new': { result: { sessionId: 's1' } },
    }, calls), { cwd: '/tmp/empty', authMethodId: 'agent-login' })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'auth-method-unavailable')
    assert.deepEqual(calls, ['initialize'])
  }
})

test('ACP auth: failed or malformed authentication never falls through to session/new', async () => {
  for (const authenticate of [
    { error: { code: -32602, message: 'rejected' } },
    { result: null },
    {},
  ]) {
    const calls: string[] = []
    const result = await probeAcpCapabilities(scriptedConnection({
      initialize: { result: initResult() },
      authenticate,
      'session/new': { result: { sessionId: 's1' } },
    }, calls), { cwd: '/tmp/empty', authMethodId: 'agent-login' })
    assert.equal(result.ok, false)
    assert.deepEqual(calls, ['initialize', 'authenticate:agent-login'])
  }
})

test('ACP auth: malformed session result after auth is not reported as usable', async () => {
  const result = await probeAcpCapabilities(scriptedConnection({
    initialize: { result: initResult() },
    authenticate: { result: {} },
    'session/new': { result: { modes: {} } },
  }), { cwd: '/tmp/empty', authMethodId: 'agent-login' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'bad-session-response')
})

test('ACP auth status: only initialize-advertised status is queried and labels are sanitized', async () => {
  const calls: string[] = []
  const result = await probeAcpCapabilities(scriptedConnection({
    initialize: { result: { ...initResult([]), agentCapabilities: { auth: { status: {} } } } },
    'auth/status': { result: {
      state: 'authenticated',
      accounts: [
        { label: 'Personal', email: 'private@example.test', token: 'secret' },
        { label: '  Team  ' },
        { label: 'bad\nlabel' },
      ],
    } },
    'session/new': { result: { sessionId: 's1' } },
  }, calls), { cwd: '/tmp/empty' })
  assert.equal(result.ok, true)
  assert.deepEqual(calls, ['initialize', 'auth/status', 'session/new'])
  assert.deepEqual(result.authStatus, { state: 'authenticated', accounts: ['Personal', 'Team'] })
  assert.deepEqual(sanitizeAcpProbeResult(result).authStatus, { state: 'authenticated', accounts: ['Personal', 'Team'] })

  const unadvertisedCalls: string[] = []
  await probeAcpCapabilities(scriptedConnection({
    initialize: { result: initResult([]) },
    'session/new': { result: { sessionId: 's1' } },
  }, unadvertisedCalls), { cwd: '/tmp/empty' })
  assert.deepEqual(unadvertisedCalls, ['initialize', 'session/new'])
})

test('ACP auth status: initialize-only probe never asks status or creates a session', async () => {
  const calls: string[] = []
  const result = await probeAcpCapabilities(scriptedConnection({
    initialize: { result: { ...initResult([]), agentCapabilities: { auth: { status: {} } } } },
    'auth/status': { result: { state: 'unauthenticated' } },
    'session/new': { result: { sessionId: 's1' } },
  }, calls), { cwd: '/tmp/empty', sessionSetup: false })
  assert.equal(result.ok, true)
  assert.equal(result.authStatus, undefined)
  assert.deepEqual(calls, ['initialize'])
})

test('ACP auth status: unauthenticated stops before session/new for v1 and v2', async () => {
  const cases = [
    { initialize: { result: { protocolVersion: 1, agentCapabilities: { auth: { status: {} } } } } },
    { initialize: { result: {
      protocolVersion: 2,
      info: { name: 'agent', version: '1' },
      capabilities: { auth: { status: {} } },
    } } },
  ]
  for (const { initialize } of cases) {
    const calls: string[] = []
    const result = await probeAcpCapabilities(scriptedConnection({
      initialize,
      'auth/status': { result: { state: 'unauthenticated', accounts: [] } },
      'session/new': { result: { sessionId: 'must-not-exist' } },
    }, calls), { cwd: '/tmp/empty' })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'auth_required')
    assert.deepEqual(result.authStatus, { state: 'unauthenticated', accounts: [] })
    assert.deepEqual(calls, ['initialize', 'auth/status'])
  }
})

test('ACP auth status: failed or malformed status falls through to session/new as unknown', async () => {
  for (const response of [
    { error: { code: -32601, message: 'unsupported' } },
    { result: null },
    { result: { state: 'future-state', accounts: 'bad' } },
  ]) {
    const calls: string[] = []
    const result = await probeAcpCapabilities(scriptedConnection({
      initialize: { result: { ...initResult([]), agentCapabilities: { auth: { status: {} } } } },
      'auth/status': response,
      'session/new': { result: { sessionId: 's1' } },
    }, calls), { cwd: '/tmp/empty' })
    assert.equal(result.ok, true)
    assert.deepEqual(result.authStatus, { state: 'unknown', accounts: [] })
    assert.deepEqual(calls, ['initialize', 'auth/status', 'session/new'])
  }
})

test('ACP auth status: explicit login checks status after success and failed login has stable error', async () => {
  const calls: string[] = []
  const result = await probeAcpCapabilities(scriptedConnection({
    initialize: { result: { ...initResult(), agentCapabilities: { auth: { status: {} } } } },
    authenticate: { result: {} },
    'auth/status': { result: { state: 'authenticated', accounts: [{ label: 'Work' }] } },
    'session/new': { result: { sessionId: 's1' } },
  }, calls), { cwd: '/tmp/empty', authMethodId: 'agent-login' })
  assert.equal(result.ok, true)
  assert.deepEqual(calls, ['initialize', 'authenticate:agent-login', 'auth/status', 'session/new'])
  assert.deepEqual(result.authStatus, { state: 'authenticated', accounts: ['Work'] })

  const failed = await probeAcpCapabilities(scriptedConnection({
    initialize: { result: initResult() },
    authenticate: { error: { code: -32000, message: 'details not forwarded' } },
    'session/new': { result: { sessionId: 's1' } },
  }), { cwd: '/tmp/empty', authMethodId: 'agent-login' })
  assert.equal(failed.error, 'auth-failed')
})

test('ACP auth status: transport close is not reported as an authentication requirement', async () => {
  const result = await probeAcpCapabilities(scriptedConnection({
    initialize: { result: initResult([]) },
    'session/new': { error: { code: -32000, message: 'connection closed' } },
  }), { cwd: '/tmp/empty' })
  assert.equal(result.error, '-32000 connection closed')
})

test('ACP auth status: renderer sanitizer exposes only the normalized status fields', () => {
  const result = sanitizeAcpProbeResult({
    ok: true,
    phase: 'done',
    capabilities: {},
    authStatus: {
      state: 'authenticated',
      accounts: ['Safe', 'Safe', 'bad\u0000label', { label: 'wrong shape', email: 'hidden@example.test', token: 'secret' }],
      raw: { secret: 'never-copy' },
    },
  })
  assert.deepEqual(result.authStatus, { state: 'authenticated', accounts: ['Safe'] })
})

test('ACP line transport ignores spoofed response shapes and closes pending requests on exit', async () => {
  const written: string[] = []
  const conn = acpLineConnection({ write: (text) => written.push(text), close() {} })
  let settled = false
  const pending = conn.request('initialize', {}).then((value) => { settled = true; return value })
  conn.feed('{"jsonrpc":"1.0","id":1,"result":{"protocolVersion":1}}\n')
  conn.feed('{"jsonrpc":"2.0","id":1,"method":"fake","result":{"protocolVersion":1}}\n')
  await Promise.resolve()
  assert.equal(settled, false)
  conn.close()
  const response = await pending
  assert.equal(response.error !== undefined, true)
  assert.equal(written.length, 2)
  assert.equal(JSON.parse(written[0]).method, 'initialize')
  assert.equal(JSON.parse(written[1]).error.code, -32601)
})

test('ACP line transport settles a request when the subprocess exits mid-auth handshake', async () => {
  let finish!: (value: unknown) => void
  const connection = acpHandleConnection({
    write() {},
    close() {},
    result: new Promise((resolve) => { finish = resolve }),
  })
  const pending = connection.request('authenticate', { methodId: 'agent-login' })
  finish({ ok: false })
  const result = await pending
  assert.equal(result.error !== undefined, true)
})
