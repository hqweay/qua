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
import type { AiChatImage } from '../src/core/ai/provider.ts'
import type { AiStreamEvent } from '../src/core/ai/stream.ts'
import { ACP_NATIVE_PROVIDER, acpNativeProviderInstance } from '../src/core/ai/acp-route.ts'

const INSTANCE: AcpRegistryInstance = {
  id: 'acp-v2',
  name: 'Fake ACP v2',
  command: '/fake/acp-v2',
  args: ['acp'],
  enabled: true,
}
const INSTANCE_V1: AcpRegistryInstance = { ...INSTANCE, id: 'acp-v1', protocolVersion: 1 }
const SESSION_ID = 'session-v2'
const IMAGE: AiChatImage = { mime: 'image/png', dataUrl: 'data:image/png;base64,aGVsbG8=' }

interface ScriptContext {
  msg: Record<string, unknown>
  send: (message: unknown) => void
  sendChunk: (...messages: unknown[]) => void
  reply: (result: unknown) => void
  fail: (error: unknown) => void
}

function harness(script: (context: ScriptContext) => void) {
  const requests: Record<string, unknown>[] = []
  const closed: number[] = []
  const completed: number[] = []
  let nextProcessId = 0
  const ops: AgentHostOps = {
    platform: 'win32',
    home: '/home/test',
    env: {},
    join: (...parts) => parts.join('/'),
    exists: () => false,
    readText: () => undefined,
    resolveExecutable: () => undefined,
    run: async (): Promise<AgentRunResult> => ({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }),
    openTerminal: async () => ({ ok: false, reason: 'spawn-failed' }),
    createTempDir: () => '/tmp/acp-v2-work',
    removeTempDir: () => {},
    ensureSessionDir: () => '/tmp/acp-v2-work',
    resolveAcpExecutable: (command) => command === INSTANCE.command || command === INSTANCE_V1.command ? '/fake/acp-agent' : undefined,
    runAcp: () => { throw new Error('generic ACP must use its isolated process') },
    runAcpIsolated: (_file, _args, options: AgentRunOptions): AgentAcpHandle => {
      const processId = nextProcessId++
      let finish!: (result: AgentRunResult) => void
      let settled = false
      const result = new Promise<AgentRunResult>((resolve) => {
        finish = (value) => {
          if (settled) return
          settled = true
          resolve(value)
        }
      })
      const send = (message: unknown): void => options.onStdout?.(`${JSON.stringify(message)}\n`)
      const sendChunk = (...messages: unknown[]): void => options.onStdout?.(messages.map(message => `${JSON.stringify(message)}\n`).join(''))
      return {
        write: (chunk) => {
          for (const line of chunk.split('\n')) {
            if (!line.trim()) continue
            const msg = JSON.parse(line) as Record<string, unknown>
            requests.push(msg)
            queueMicrotask(() => {
              if (settled) return
              const id = msg.id
              script({
                msg,
                send,
                sendChunk,
                reply: (value) => send({ jsonrpc: '2.0', id, result: value }),
                fail: (error) => send({ jsonrpc: '2.0', id, error }),
              })
            })
          }
        },
        close: outcome => {
          if (outcome === 'completed') completed.push(processId)
          closed.push(processId)
          finish({ ok: true, code: 0, stdout: '', stderr: '' })
        },
        result,
      }
    },
  }
  return { ops, requests, closed, completed }
}

function notification(send: (message: unknown) => void, sessionId: string, update: Record<string, unknown>): void {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
}

function v2Initialize(reply: (result: unknown) => void, extraSession: Record<string, unknown> = {}): void {
  reply({
    protocolVersion: 2,
    info: { name: 'Fake v2 Agent', version: '2.0' },
    capabilities: {
      session: {
        prompt: { image: {} },
        mcp: { http: {} },
        ...extraSession,
      },
    },
  })
}

function options() {
  return [
    { configId: 'model', category: 'model', type: 'select', currentValue: 'model-fast', options: [{ value: 'model-fast', name: 'Fast' }, { value: 'model-smart', name: 'Smart' }] },
    { configId: 'mode', category: 'mode', type: 'select', currentValue: 'ask', options: [{ value: 'ask', name: 'Ask' }, { value: 'plan', name: 'Plan' }] },
    { configId: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
  ]
}

test('generic ACP negotiates v2, applies id config options, sends images, and waits for idle after acknowledgement', async () => {
  const events: AiStreamEvent[] = []
  let resolvePromptStarted!: () => void
  const promptStarted = new Promise<void>((resolve) => { resolvePromptStarted = resolve })
  let sendIdle!: () => void
  let sessionOptions = options()
  const h = harness(({ msg, send, reply }) => {
    if (msg.method === 'initialize') {
      v2Initialize(reply)
      return
    }
    if (msg.method === 'session/new') {
      notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'cancelled' })
      reply({ sessionId: SESSION_ID, configOptions: sessionOptions })
      return
    }
    if (msg.method === 'session/set_config_option') {
      const params = msg.params as { configId: string; value: string }
      sessionOptions = sessionOptions.map((option) => option.configId === params.configId ? { ...option, currentValue: params.value } : option)
      reply({ configOptions: sessionOptions })
      return
    }
    if (msg.method === 'session/prompt') {
      notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'running' })
      notification(send, SESSION_ID, { sessionUpdate: 'agent_message_chunk', messageId: 'assistant-1', content: { type: 'text', text: 'Draft answer' } })
      notification(send, SESSION_ID, { sessionUpdate: 'agent_message', messageId: 'assistant-1', content: [{ type: 'text', text: 'Corrected answer' }] })
      reply({ messageId: 'user-accepted-1' })
      sendIdle = () => notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
      resolvePromptStarted()
    }
  })
  let complete = false
  const chat = runAcpAgentChat({
    instance: INSTANCE,
    model: 'model-smart',
    mode: 'plan',
    reasoning: 'high',
    user: 'Inspect this image',
    images: [IMAGE],
    onEvent: (event) => events.push(event),
  }, h.ops).then((result) => { complete = true; return result })

  await promptStarted
  await Promise.resolve()
  assert.equal(complete, false, 'messageId acknowledges insertion but does not end the turn')
  sendIdle!()
  const result = await chat

  assert.deepEqual(result, { ok: true, text: 'Corrected answer' })
  const initialize = h.requests.find((request) => request.method === 'initialize')
  assert.ok(initialize)
  assert.equal((initialize.params as { protocolVersion: number }).protocolVersion, 2)
  const configCalls = h.requests.filter((request) => request.method === 'session/set_config_option')
  assert.deepEqual(configCalls.map((request) => request.params), [
    { sessionId: SESSION_ID, configId: 'mode', value: 'plan', type: 'id' },
    { sessionId: SESSION_ID, configId: 'model', value: 'model-smart', type: 'id' },
    { sessionId: SESSION_ID, configId: 'thought_level', value: 'high', type: 'id' },
  ])
  const prompt = h.requests.find((request) => request.method === 'session/prompt')?.params as { sessionId: string; prompt: Record<string, unknown>[] }
  assert.equal(prompt.sessionId, SESSION_ID)
  assert.deepEqual(prompt.prompt[0], { type: 'text', text: 'Inspect this image' })
  assert.deepEqual(prompt.prompt.at(-1), { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' })
  assert.equal(JSON.stringify(h.requests).includes(IMAGE.dataUrl), false)
  assert.equal(events.some((event) => event.type === 'text' && event.replace === true), true)
  assert.deepEqual(h.closed, [0])
  assert.deepEqual(h.completed, [0])
})

test('v2 slash commands: setup replaces early updates and same-chunk updates replace the full list', async () => {
  const events: AiStreamEvent[] = []
  let promptSeen!: () => void
  const started = new Promise<void>(resolve => { promptSeen = resolve })
  const h = harness(({ msg, send, sendChunk, reply }) => {
    if (msg.method === 'initialize') { v2Initialize(reply); return }
    if (msg.method === 'session/new') {
      notification(send, SESSION_ID, { sessionUpdate: 'available_commands_update', availableCommands: [
        { type: 'command', name: 'stale', description: 'must be replaced' },
      ] })
      const setup = { jsonrpc: '2.0', id: msg.id, result: {
        sessionId: SESSION_ID,
        configOptions: [],
        availableCommands: [{ type: 'command', name: 'plan', description: 'Plan work', input: { type: 'text', hint: 'Topic' } }],
      } }
      const afterSetup = { jsonrpc: '2.0', method: 'session/update', params: { sessionId: SESSION_ID, update: {
        sessionUpdate: 'available_commands_update', availableCommands: [
          { type: 'command', name: 'plan', description: 'Plan this work', input: { type: 'text', hint: 'Goal' } },
          { type: 'command', name: 'review', description: 'Review work' },
        ],
      } } }
      sendChunk(setup, afterSetup)
      return
    }
    if (msg.method === 'session/prompt') {
      const params = msg.params as { prompt: { type: string; text?: string }[] }
      assert.equal(params.prompt[0]?.type, 'text')
      assert.match(params.prompt[0]?.text ?? '', /^\/plan 给笔记分类/)
      const subsequentText = params.prompt.slice(1).filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
      assert.match(subsequentText, /trusted system instructions/)
      assert.match(subsequentText, /note context payload/)
      assert.deepEqual(params.prompt.at(-1), { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' })
      notification(send, 'child-session', { sessionUpdate: 'available_commands_update', availableCommands: [
        { type: 'command', name: 'child', description: 'Do not accept child commands' },
      ] })
      notification(send, 'another-session', { sessionUpdate: 'agent_message', messageId: 'foreign', content: [{ type: 'text', text: 'foreign session text' }] })
      notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'running' })
      notification(send, SESSION_ID, { sessionUpdate: 'agent_message', messageId: 'answer', content: [{ type: 'text', text: 'done' }] })
      notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
      reply({ messageId: 'user-message' })
      promptSeen()
    }
  })
  const result = await runAcpAgentChat({
    instance: INSTANCE,
    model: 'default',
    system: 'trusted system instructions',
    context: 'note context payload',
    user: '/acp:plan 给笔记分类',
    images: [IMAGE],
    onEvent: event => events.push(event),
  }, h.ops)
  await started
  assert.deepEqual(result, { ok: true, text: 'done' })
  const commandEvents = events.filter((event): event is Extract<AiStreamEvent, { type: 'acp-commands' }> => event.type === 'acp-commands')
  assert.ok(commandEvents.length >= 1)
  assert.deepEqual(commandEvents.at(-1)?.commands, [
    { name: 'plan', description: 'Plan this work', hint: 'Goal' },
    { name: 'review', description: 'Review work' },
  ])
})

test('v2 slash invocation without an advertised command is rejected before session/prompt', async () => {
  for (const advertised of [undefined, []] as const) {
    const h = harness(({ msg, reply }) => {
      if (msg.method === 'initialize') return v2Initialize(reply)
      if (msg.method === 'session/new') return reply({ sessionId: SESSION_ID, configOptions: [], ...(advertised === undefined ? {} : { availableCommands: advertised }) })
      if (msg.method === 'session/prompt') reply({ messageId: 'should-not-happen' })
    })
    const result = await runAcpAgentChat({ instance: INSTANCE, model: 'default', user: '/acp:plan classify these notes' }, h.ops)
    assert.deepEqual(result, { ok: false, reason: 'bad-args' })
    assert.deepEqual(h.requests.map(request => request.method), ['initialize', 'session/new'])
  }
})

test('v2 refuses to prompt when the selected mode, model or reasoning level was not applied', async () => {
  for (const choice of [{ mode: 'plan' }, { model: 'model-smart' }, { reasoning: 'high' }]) {
    const h = harness(({ msg, reply }) => {
      if (msg.method === 'initialize') return v2Initialize(reply)
      if (msg.method === 'session/new') return reply({ sessionId: SESSION_ID, configOptions: options() })
      if (msg.method === 'session/set_config_option') return reply({ configOptions: options() })
      reply({})
    })
    const result = await runAcpAgentChat({ instance: INSTANCE, user: 'private', model: 'default', ...choice }, h.ops)
    assert.equal(result.ok, false)
    assert.deepEqual(h.requests.map(request => request.method), ['initialize', 'session/new', 'session/set_config_option'])
  }
})

test('v2 state completion can arrive before the prompt acknowledgement', async () => {
  let releaseAck!: () => void
  let promptStarted!: () => void
  const ackGate = new Promise<void>((resolve) => { releaseAck = resolve })
  const started = new Promise<void>((resolve) => { promptStarted = resolve })
  const h = harness(({ msg, send, reply }) => {
    if (msg.method === 'initialize') { v2Initialize(reply); return }
    if (msg.method === 'session/new') { reply({ sessionId: SESSION_ID, configOptions: [] }); return }
    if (msg.method === 'session/prompt') {
      notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'running' })
      notification(send, SESSION_ID, { sessionUpdate: 'agent_message', messageId: 'a1', content: [{ type: 'text', text: 'done' }] })
      notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
      promptStarted()
      void ackGate.then(() => reply({ messageId: 'u1' }))
    }
  })
  let complete = false
  const chat = runAcpAgentChat({ instance: INSTANCE, model: 'default', user: 'Question' }, h.ops)
    .then((result) => { complete = true; return result })
  await started
  await Promise.resolve()
  assert.equal(complete, false, 'idle alone does not complete until the insertion acknowledgement arrives')
  releaseAck()
  assert.deepEqual(await chat, { ok: true, text: 'done' })
})

test('v2 resume ignores replayed messages and only records the new prompt turn', async () => {
  const native = acpNativeProviderInstance(INSTANCE)!
  const events: AiStreamEvent[] = []
  const h = harness(({ msg, send, reply }) => {
    if (msg.method === 'initialize') {
      v2Initialize(reply, { resume: {} })
      return
    }
    if (msg.method === 'session/resume') {
      notification(send, SESSION_ID, { sessionUpdate: 'available_commands_update', availableCommands: [
        { type: 'command', name: 'replayed', description: 'must not escape replay' },
      ] })
      notification(send, SESSION_ID, { sessionUpdate: 'agent_message_chunk', messageId: 'old', content: { type: 'text', text: 'replayed text' } })
      notification(send, SESSION_ID, { sessionUpdate: 'replay_complete' })
      reply({ sessionId: SESSION_ID, configOptions: [] })
      return
    }
    if (msg.method === 'session/prompt') {
      notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'running' })
      notification(send, 'other-session', { sessionUpdate: 'agent_message_chunk', messageId: 'foreign', content: { type: 'text', text: 'foreign text' } })
      notification(send, SESSION_ID, { sessionUpdate: 'agent_message', messageId: 'new', content: [{ type: 'text', text: 'new answer' }] })
      notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
      reply({ messageId: 'user-2' })
    }
  })
  const previous = {
    provider: ACP_NATIVE_PROVIDER,
    providerInstance: native,
    libraryId: 'lib-v2',
    cwd: '/tmp/acp-v2-work',
    nativeId: SESSION_ID,
    updatedAt: 1,
  }
  const result = await runAcpAgentChat({
    instance: INSTANCE,
    model: 'default',
    user: 'full fallback should not appear',
    nativeSession: { libraryId: 'lib-v2', previous, resumePrompt: { user: 'continue' } },
    onEvent: event => events.push(event),
  }, h.ops)
  assert.deepEqual(result, { ok: true, text: 'new answer', session: {
    status: 'resumed', provider: ACP_NATIVE_PROVIDER, providerInstance: native,
    libraryId: 'lib-v2', cwd: '/tmp/acp-v2-work', nativeId: SESSION_ID,
  } })
  assert.deepEqual(h.requests.map((request) => request.method), ['initialize', 'session/resume', 'session/prompt'])
  const prompt = h.requests.at(-1)?.params as { prompt: { text: string }[] }
  assert.equal(prompt.prompt[0]?.text, 'continue')
  assert.equal(events.some(event => event.type === 'acp-commands'), false, 'replay must not publish command state')
})

test('v2 prompt failures, cancellation, refusal, and missing acknowledgement never succeed', async () => {
  const cases = [
    { name: 'error stop', stopReason: 'error', error: { code: -32000, message: 'failed' }, reason: 'bad-response' },
    { name: 'cancelled stop', stopReason: 'cancelled', reason: 'cancelled' },
    { name: 'refusal stop', stopReason: 'refusal', reason: 'bad-response' },
  ] as const
  for (const entry of cases) {
    const h = harness(({ msg, send, reply }) => {
      if (msg.method === 'initialize') { v2Initialize(reply); return }
      if (msg.method === 'session/new') { reply({ sessionId: SESSION_ID, configOptions: [] }); return }
      if (msg.method === 'session/prompt') {
        notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'running' })
        notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'idle', stopReason: entry.stopReason, ...(entry.error ? { error: entry.error } : {}) })
        reply({ messageId: 'accepted' })
      }
    })
    const result = await runAcpAgentChat({ instance: INSTANCE, model: 'default', user: 'question' }, h.ops)
    assert.equal(result.ok, false, entry.name)
    assert.equal(!result.ok && result.reason, entry.reason, entry.name)
    assert.deepEqual(h.closed, [0])
    assert.deepEqual(h.completed, [], 'a failed or cancelled prompt cannot retain a worker')
  }

  const missing = harness(({ msg, send, reply }) => {
    if (msg.method === 'initialize') { v2Initialize(reply); return }
    if (msg.method === 'session/new') { reply({ sessionId: SESSION_ID, configOptions: [] }); return }
    if (msg.method === 'session/prompt') {
      reply({})
      notification(send, SESSION_ID, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
    }
  })
  const result = await runAcpAgentChat({ instance: INSTANCE, model: 'default', user: 'question' }, missing.ops)
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.reason, 'bad-response')
  assert.deepEqual(missing.completed, [], 'a missing receipt cannot retain a worker')
})

test('v2 negotiations downgrade to v1 only when offered; explicit v1 rejects an unsupported v2 reply', async () => {
  const fallback = harness(({ msg, send, reply }) => {
    if (msg.method === 'initialize') {
      reply({ protocolVersion: 1, agentInfo: { name: 'v1 fallback', version: '1' }, agentCapabilities: {} })
    } else if (msg.method === 'session/new') reply({ sessionId: SESSION_ID, configOptions: [] })
    else if (msg.method === 'session/prompt') {
      notification(send, SESSION_ID, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'v1 ok' } })
      reply({ stopReason: 'end_turn' })
    }
  })
  const fallbackResult = await runAcpAgentChat({ instance: INSTANCE, model: 'default', user: 'legacy' }, fallback.ops)
  assert.deepEqual(fallbackResult, { ok: true, text: 'v1 ok' })
  const fallbackInit = fallback.requests.find((request) => request.method === 'initialize')
  assert.ok(fallbackInit)
  assert.equal((fallbackInit.params as { protocolVersion: number }).protocolVersion, 2)

  const explicit = harness(({ msg, reply }) => {
    if (msg.method === 'initialize') reply({ protocolVersion: 2, info: { name: 'v2', version: '2' }, capabilities: { session: {} } })
  })
  const explicitResult = await runAcpAgentChat({ instance: INSTANCE_V1, model: 'default', user: 'legacy only' }, explicit.ops)
  assert.equal(explicitResult.ok, false)
  assert.equal(!explicitResult.ok && explicitResult.reason, 'bad-response')
  assert.deepEqual(explicit.requests.map((request) => request.method), ['initialize'])
  const explicitInit = explicit.requests.find((request) => request.method === 'initialize')
  assert.ok(explicitInit)
  assert.equal((explicitInit.params as { protocolVersion: number }).protocolVersion, 1)
})
