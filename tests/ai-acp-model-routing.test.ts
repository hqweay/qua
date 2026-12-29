import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  acpInstanceFingerprint,
  parseAcpCapabilities,
  type AcpRegistryInstance,
} from '../src/core/ai/acp-registry.ts'
import { runAcpConversation, parseAcpSessionModelState, type AcpChatRunOptions, type AcpNativeConversation, type AcpProcessResult } from '../src/core/ai/acp-chat.ts'
import { acpNativeProviderInstance } from '../src/core/ai/acp-route.ts'
import { assistantAgentOptions, withAcpCapabilities } from '../src/core/ai/assistant-agent.ts'
import { normalizeAiPrefs } from '../src/core/ai/config.ts'

const instance: AcpRegistryInstance = {
  id: 'model-agent',
  name: 'Model Agent',
  command: '/opt/model-agent',
  args: ['acp'],
  enabled: true,
}

function runConversation(
  session: Record<string, unknown>,
  modelValue: string | null,
  respond: (method: string, params: Record<string, unknown> | undefined) => Record<string, unknown> = () => ({}),
  native?: AcpNativeConversation,
  provider?: 'opencode-acp' | 'acp',
  mcpPolicy?: 'legacy' | 'advertised' | 'none',
) {
  const requests: { method: string; params?: Record<string, unknown> }[] = []
  let resolveExit!: (result: AcpProcessResult) => void
  const exited = new Promise<AcpProcessResult>((resolve) => { resolveExit = resolve })
  const result = runAcpConversation({
    runAcp: (_file: string, _args: readonly string[], options: AcpChatRunOptions) => ({
      write: (text: string) => {
        for (const line of text.split('\n')) {
          if (!line.trim()) continue
          const message = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> }
          if (message.id === undefined || message.method === undefined) continue
          requests.push({ method: message.method, ...(message.params ? { params: message.params } : {}) })
          let response: Record<string, unknown>
          if (message.method === 'initialize') response = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: true } } }
          else if (message.method === 'session/new' || message.method === 'session/resume') response = session
          else if (message.method === 'session/prompt') response = { stopReason: 'end_turn' }
          else response = respond(message.method, message.params)
          queueMicrotask(() => options.onStdout?.(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: response })}\n`))
        }
      },
      close: () => resolveExit({ ok: true, code: 0, stdout: '', stderr: '' }),
      result: exited,
    }),
    file: '/mock/agent',
    args: ['acp'],
    home: '/home/mock',
    prompt: 'hello',
    modelValue,
    ...(provider ? { provider } : {}),
    ...(mcpPolicy ? { mcpPolicy } : {}),
    ...(native ? { native } : {}),
    reasoningVariant: null,
    mcpServers: [],
    timeoutMs: 1000,
    classifyFailure: () => 'bad-response',
  })
  return { result, requests }
}

test('ACP 模型能力读取 configOptions 分组及 session.models 旧形状', () => {
  const initialize = { protocolVersion: 1 }
  const fromConfig = parseAcpCapabilities(initialize, {
    configOptions: [{
      id: 'model-choice',
      category: 'model',
      type: 'select',
      currentValue: 'provider/model-b',
      options: [{ groupId: 'provider', options: [
        { value: 'provider/model-a', name: 'Model A' },
        { value: 'provider/model-b', name: 'Model B' },
      ] }],
    }],
  })
  assert.deepEqual(fromConfig.models, {
    currentId: 'provider/model-b',
    available: [
      { id: 'provider/model-a', name: 'Model A' },
      { id: 'provider/model-b', name: 'Model B' },
    ],
  })

  const fromSessionModels = parseAcpCapabilities(initialize, {
    models: {
      currentModelId: 'm2',
      availableModels: [{ modelId: 'm1', name: 'One' }, { modelId: 'm2', name: 'Two' }],
    },
  })
  assert.deepEqual(fromSessionModels.models, {
    currentId: 'm2',
    available: [{ id: 'm1', name: 'One' }, { id: 'm2', name: 'Two' }],
  })
})

test('ACP 模型菜单与会话路由共用规范化结果：分组去重、保留复杂 id、仅声明 current 不造选项', () => {
  const session = {
    configOptions: [{
      id: 'provider:model/choice', category: 'model', type: 'select', currentValue: 'vendor/x:y',
      options: [
        { groupId: 'first', options: [
          { value: 'vendor/x:y', name: 'First label' },
          { value: 'vendor/model/z', name: 'Second' },
        ] },
        { groupId: 'again', options: [{ value: 'vendor/x:y', name: 'Duplicate label' }] },
      ],
    }],
  }
  const displayed = parseAcpCapabilities({ protocolVersion: 1 }, session).models
  const routed = parseAcpSessionModelState(session)
  assert.deepEqual(displayed?.available, [
    { id: 'vendor/x:y', name: 'First label' },
    { id: 'vendor/model/z', name: 'Second' },
  ])
  assert.deepEqual(routed?.available, displayed?.available)
  assert.equal(routed?.configId, 'provider:model/choice')

  const currentOnly = { configOptions: [{
    id: 'model-choice', category: 'model', type: 'select', currentValue: 'vendor/x:y', options: [],
  }] }
  assert.equal(parseAcpSessionModelState(currentOnly), null)
  assert.equal(parseAcpCapabilities({ protocolVersion: 1 }, currentOnly).models, null)
})

test('ACP 模型解析支持 legacy value 与准确兼容 OpenCode id=model，不猜其他无分类配置', () => {
  const legacy = { models: { currentModelId: 'legacy/with:punctuation', availableModels: [
    { value: 'legacy/with:punctuation', name: 'Legacy Value' },
    { id: 'legacy/id', name: 'ID field' },
    { modelId: 'legacy/model-id', name: 'Model ID field' },
    { value: 'legacy/with:punctuation', name: 'Duplicate' },
  ] } }
  const legacyState = parseAcpSessionModelState(legacy)
  assert.equal(legacyState?.mechanism, 'legacy')
  assert.deepEqual(legacyState?.available, [
    { id: 'legacy/with:punctuation', name: 'Legacy Value' },
    { id: 'legacy/id', name: 'ID field' },
    { id: 'legacy/model-id', name: 'Model ID field' },
  ])
  assert.deepEqual(parseAcpCapabilities({ protocolVersion: 1 }, legacy).models?.available, legacyState?.available)

  const openCode = { configOptions: [{
    id: 'model', type: 'select', currentValue: 'open/code:one',
    options: [{ value: 'open/code:one', name: 'OpenCode model' }],
  }] }
  assert.equal(parseAcpSessionModelState(openCode)?.mechanism, 'config')
  assert.equal(parseAcpSessionModelState(openCode)?.configId, 'model')

  const unrelated = { configOptions: [{
    id: 'provider/model', type: 'select', currentValue: 'm1', options: [{ value: 'm1' }],
  }] }
  assert.equal(parseAcpSessionModelState(unrelated), null)
  assert.equal(parseAcpCapabilities({ protocolVersion: 1 }, unrelated).models, null)
  assert.equal(parseAcpSessionModelState({ configOptions: [{
    category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1' }],
  }] }), null)
})

test('ACP 模型缓存按实例指纹派生助手可选模型，命令变更立即作废', () => {
  const capabilities = parseAcpCapabilities({ protocolVersion: 1 }, {
    models: { currentModelId: 'm2', availableModels: [{ modelId: 'm1' }, { modelId: 'm2' }] },
  })
  const ai = normalizeAiPrefs({
    configs: [],
    authMode: 'ask',
    acpInstances: [instance],
    acpCapabilities: { [instance.id]: { fingerprint: acpInstanceFingerprint(instance), capabilities } },
  })
  const config = ai.configs.find((item) => item.acpInstanceId === instance.id)
  assert.deepEqual(config?.models, ['m1', 'm2'])
  assert.equal(config?.defaultModel, 'm2')
  assert.deepEqual(assistantAgentOptions(ai)[0]?.models.map((model) => model.id), ['m2', 'm1'])

  const stale = normalizeAiPrefs({
    ...ai,
    acpInstances: [{ ...instance, command: '/opt/other-agent' }],
  })
  const staleConfig = stale.configs.find((item) => item.acpInstanceId === instance.id)
  assert.deepEqual(staleConfig?.models, ['default'])
  assert.equal(staleConfig?.defaultModel, 'default')
  assert.equal(stale.acpCapabilities, undefined)

  const disabled = normalizeAiPrefs({ ...ai, acpInstances: [{ ...instance, enabled: false }] })
  assert.equal(disabled.acpCapabilities, undefined)
  const removed = normalizeAiPrefs({ ...ai, acpInstances: [], acpSelectedId: instance.id })
  assert.equal(removed.acpCapabilities, undefined)
  assert.equal(removed.acpSelectedId, instance.id)
})

test('ACP 迟到探测回包不覆盖已禁用或命令已变更的实例缓存', () => {
  const ai = normalizeAiPrefs({ configs: [], authMode: 'ask', acpInstances: [instance] })
  const disabled = normalizeAiPrefs({ ...ai, acpInstances: [{ ...instance, enabled: false }] })
  const changed = normalizeAiPrefs({ ...ai, acpInstances: [{ ...instance, command: '/opt/changed' }] })
  const capabilities = parseAcpCapabilities({ protocolVersion: 1 }, {
    models: { currentModelId: 'm1', availableModels: [{ modelId: 'm1' }] },
  })
  assert.equal(withAcpCapabilities(disabled, instance, capabilities), disabled)
  assert.equal(withAcpCapabilities(changed, instance, capabilities), changed)

  const saved = withAcpCapabilities(ai, instance, capabilities)
  assert.deepEqual(saved.configs[0]?.models, ['m1'])
  assert.equal(saved.configs[0]?.defaultModel, 'm1')
})

test('ACP 非默认 configOptions 模型按实际 config id 应用并在 prompt 前确认', async () => {
  const session = {
    sessionId: 's-config',
    configOptions: [{
      id: 'model-choice', category: 'model', type: 'select', currentValue: 'm1',
      options: [{ groupId: 'g', options: [{ value: 'm1' }, { value: 'm2' }] }],
    }],
  }
  const harness = runConversation(session, 'm2', (method, params) => {
    if (method === 'session/set_config_option') {
      assert.deepEqual(params, { sessionId: 's-config', configId: 'model-choice', value: 'm2' })
      return { configOptions: [{ ...session.configOptions[0], currentValue: 'm2' }] }
    }
    return {}
  })
  const result = await harness.result
  assert.equal(result.result.ok, true)
  assert.deepEqual(harness.requests.map((request) => request.method), [
    'initialize', 'session/new', 'session/set_config_option', 'session/prompt',
  ])
})

test('ACP 缺失 config id 时不猜 set_config_option 目标，未声明的显式模型在 prompt 前拒绝', async () => {
  const session = { sessionId: 's-no-config-id', configOptions: [{
    category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1' }, { value: 'm2' }],
  }] }
  const harness = runConversation(session, 'm2')
  const result = await harness.result
  assert.equal(result.failure, 'bad-model')
  assert.equal(harness.requests.some((request) => request.method === 'session/set_config_option'), false)
  assert.equal(harness.requests.some((request) => request.method === 'session/prompt'), false)
})

test('OpenCode 缺少 session 模型声明时保留固定 model config id，包括无 configOptions 的恢复会话', async () => {
  for (const [provider, policy] of [
    ['opencode-acp', undefined],
    [undefined, 'legacy'],
  ] as const) {
    const harness = runConversation({ sessionId: 's-opencode' }, 'vendor/model:chosen', (method, params) => {
      if (method === 'session/set_config_option') {
        assert.deepEqual(params, { sessionId: 's-opencode', configId: 'model', value: 'vendor/model:chosen' })
      }
      return { configOptions: [] }
    }, undefined, provider, policy)
    const result = await harness.result
    assert.equal(result.result.ok, true)
    assert.ok(harness.requests.some((request) => request.method === 'session/set_config_option'))
    assert.ok(harness.requests.some((request) => request.method === 'session/prompt'))
  }
})

test('ACP legacy models 使用 session/set_model；明确选择未声明模型则拒绝且不发 prompt', async () => {
  const session = {
    sessionId: 's-legacy',
    models: { currentModelId: 'm1', availableModels: [{ modelId: 'm1' }, { modelId: 'm2' }] },
  }
  const harness = runConversation(session, 'm2', (method, params) => {
    if (method === 'session/set_model') {
      assert.deepEqual(params, { sessionId: 's-legacy', modelId: 'm2' })
      return { currentModelId: 'm2' }
    }
    return {}
  })
  const result = await harness.result
  assert.equal(result.result.ok, true)
  assert.ok(harness.requests.some((request) => request.method === 'session/set_model'))

  const unavailable = runConversation(session, 'm3')
  const rejected = await unavailable.result
  assert.equal(rejected.failure, 'bad-model')
  assert.equal(unavailable.requests.some((request) => request.method === 'session/prompt'), false)

  const notApplied = runConversation(session, 'm2', (method) => method === 'session/set_model' ? { currentModelId: 'm1' } : {})
  const mismatch = await notApplied.result
  assert.equal(mismatch.failure, 'bad-model')
  assert.equal(notApplied.requests.some((request) => request.method === 'session/prompt'), false)
})

test('ACP default 模型尊重 session 当前值，不发模型切换请求', async () => {
  const session = {
    sessionId: 's-default',
    models: { currentModelId: 'm1', availableModels: [{ modelId: 'm1' }, { modelId: 'm2' }] },
  }
  const harness = runConversation(session, null)
  const result = await harness.result
  assert.equal(result.result.ok, true)
  assert.equal(harness.requests.some((request) => request.method === 'session/set_model' || request.method === 'session/set_config_option'), false)
})

test('ACP 原生续接后仍按恢复响应应用显式模型，再发送 prompt', async () => {
  const session = {
    sessionId: 's-resume',
    models: { currentModelId: 'm1', availableModels: [{ modelId: 'm1' }, { modelId: 'm2' }] },
  }
  const harness = runConversation(session, 'm2', (method, params) => {
    if (method === 'session/set_model') {
      assert.deepEqual(params, { sessionId: 's-resume', modelId: 'm2' })
      return { currentModelId: 'm2' }
    }
    return {}
  }, {
    provider: 'acp',
    providerInstance: acpNativeProviderInstance(instance)!,
    libraryId: 'library-1',
    cwd: '/tmp/work',
    expectedNativeId: 's-resume',
    policy: 'advertised',
  })
  const result = await harness.result
  assert.equal(result.result.ok, true)
  assert.ok(harness.requests.some((request) => request.method === 'session/resume'))
  assert.equal(harness.requests.some((request) => request.method === 'session/new'), false)
  assert.ok(harness.requests.findIndex((request) => request.method === 'session/set_model') < harness.requests.findIndex((request) => request.method === 'session/prompt'))
})

test('ACP 模型状态使用 live session 形状优先于外部默认推测', () => {
  assert.deepEqual(parseAcpSessionModelState({ models: { currentModelId: 'm2', availableModels: [{ modelId: 'm1' }, { modelId: 'm2' }] } }), {
    mechanism: 'legacy', available: [{ id: 'm1', name: 'm1' }, { id: 'm2', name: 'm2' }], currentModelId: 'm2',
  })
})
