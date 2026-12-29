import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AiPrefs } from '../src/core/ai/config.ts'
import { normalizeAiPrefs, syncAcpConfigs } from '../src/core/ai/config.ts'
import {
  acpInstanceFingerprint,
  emptyAcpCapabilities,
  sanitizeAcpCapabilities,
  type AcpCapabilities,
  type AcpRegistryInstance,
} from '../src/core/ai/acp-registry.ts'
import { acpConfigId } from '../src/core/ai/acp-route.ts'
import { t } from '../src/core/infra/msg.ts'
import {
  assistantAcpAgentKey, assistantAgentModelChoices, assistantAgentOptions,
  assistantAgentRouteKey, assistantAgentRouteIsToolAgent, assistantCliAgentKey, parseAssistantAgentKey,
  resolveAssistantAgentRoute, selectAssistantAgent, selectAssistantAgentMode, withAcpCapabilities,
} from '../src/core/ai/assistant-agent.ts'
import { assistantDefaultTarget, assistantModelValue, withAssistantDefaultModel } from '../src/core/ai/assistant.ts'
import { normalizeAssistantSessions, createAssistantSessionRecord } from '../src/core/ai/assistant-sessions.ts'

const CONFIG_HTTP = '0192a0b1c2d3e4f50617283940a5b6c7'
const CONFIG_CLI = 'a9e10000000000000000000000000001'

const instance = (over: Partial<AcpRegistryInstance> = {}): AcpRegistryInstance => ({
  id: 'acp-a',
  name: 'My ACP A',
  command: '/opt/shared-acp',
  args: ['acp'],
  enabled: true,
  ...over,
})

const caps = (over: Partial<AcpCapabilities> = {}): AcpCapabilities => ({
  ...emptyAcpCapabilities(),
  protocolVersion: 1,
  agent: { name: 'ACP', version: '1' },
  ...over,
})

const withModes = (modeIds: [string, string] = ['plan', 'act'], current = 'plan'): AcpCapabilities => caps({
  tools: { ...emptyAcpCapabilities().tools, mcpHttp: true },
  modes: {
    available: [
      { id: modeIds[0], name: modeIds[0], description: '' },
      { id: modeIds[1], name: modeIds[1], description: '' },
    ],
    currentId: current,
    canSelect: true,
  },
})

function baseAi(over: Partial<AiPrefs> = {}): AiPrefs {
  const a = instance()
  const b = instance({ id: 'acp-b', name: 'My ACP B' })
  return syncAcpConfigs({
    configs: [
      {
        id: CONFIG_HTTP,
        name: 'HTTP',
        baseUrl: 'https://api.example.test',
        models: ['h1', 'h2'],
        defaultModel: 'h1',
      },
      {
        id: CONFIG_CLI,
        name: 'Codex',
        baseUrl: 'Codex CLI',
        models: ['gpt-5', 'gpt-5-mini'],
        defaultModel: 'gpt-5',
        agent: 'codex',
      },
    ],
    authMode: 'ask',
    acpInstances: [a, b],
    acpCapabilities: {
      [a.id]: { fingerprint: acpInstanceFingerprint(a), capabilities: sanitizeAcpCapabilities(withModes()) },
      [b.id]: { fingerprint: acpInstanceFingerprint(b), capabilities: sanitizeAcpCapabilities(withModes(['plan-b', 'act-b'])) },
    },
    ...over,
  })
}

test('ACP 的当前模型、手选模型和设备默认指向同一连接，失效后须重新明确选择', () => {
  const ai = withAcpCapabilities(baseAi({ acpSelectedId: 'acp-a' }), instance(), {
    ...withModes(),
    models: { currentId: 'm2', available: [{ id: 'm1', name: 'First' }, { id: 'm2', name: 'Second' }] },
    reasoningLevels: ['low', 'high'],
  })
  assert.equal(assistantDefaultTarget(ai)?.model, 'm2')
  const second = assistantAgentModelChoices(ai).find(choice => choice.value === acpConfigId('acp-a') + ':m2')
  assert.equal(second?.modelName, 'Second')
  assert.equal(second?.target.model, 'm2')
  const chosen = withAssistantDefaultModel(ai, { configId: acpConfigId('acp-a'), model: 'm1' })
  const route = resolveAssistantAgentRoute(chosen, {})
  assert.ok(route.kind === 'config')
  assert.equal(route.model, 'm1')
  assert.deepEqual(route.option?.reasoningLevels, ['low', 'high'])
  assert.deepEqual(route.option?.models, [{ id: 'm2', name: 'Second' }, { id: 'm1', name: 'First' }])
  assert.equal(assistantDefaultTarget(withAcpCapabilities(chosen, instance(), null)), null)
  const removed = syncAcpConfigs({ ...chosen, acpInstances: [] })
  assert.equal(assistantDefaultTarget(removed), null)
  const switched = withAssistantDefaultModel(removed, { configId: CONFIG_HTTP, model: 'h2' })
  assert.equal(switched.acpSelectedId, undefined)
  assert.equal(assistantDefaultTarget(switched)?.model, 'h2')
  assert.equal(withAssistantDefaultModel(chosen, undefined).acpSelectedId, undefined)
})

test('ACP 关闭笔记工具或未声明 MCP HTTP 时仍可问答，不能发起工具写入或委派', () => {
  const pick = (ai: AiPrefs) => resolveAssistantAgentRoute(ai, { agent: 'acp:acp-a' })
  const enabled = pick(baseAi())
  const text = pick(withAcpCapabilities(baseAi(), instance(), caps()))
  const noMcp = instance({ tools: 'none' })
  const disabled = pick(withAcpCapabilities(baseAi({ acpInstances: [noMcp] }), noMcp, withModes()))
  assert.equal(assistantAgentRouteIsToolAgent(enabled), true)
  for (const route of [text, disabled]) {
    assert.equal(route.kind, 'config')
    assert.equal(assistantAgentRouteIsToolAgent(route), false)
    assert.notEqual(assistantAgentRouteKey(enabled), assistantAgentRouteKey(route))
  }
})

test('协议变更使同地址同模型的推理设置失效，旧配置默认仍为 Chat Completions', () => {
  const ai = baseAi()
  const routeKey = () => assistantAgentRouteKey(resolveAssistantAgentRoute(ai, { model: assistantModelValue(CONFIG_HTTP, 'h1') }))
  const original = routeKey()
  ai.configs[0]!.protocol = 'chat-completions'
  assert.equal(routeKey(), original)
  ai.configs[0]!.protocol = 'responses'
  assert.notEqual(routeKey(), original)
})

test('Agent 选项：内置可用 Agent 与已启用 ACP 实例；模式只来自真实声明', () => {
  const ai = baseAi({
    acpInstances: [instance(), instance({ id: 'acp-off', name: 'Off', enabled: false })],
  })
  const options = assistantAgentOptions(ai)
  assert.deepEqual(options.map(o => [o.key, o.kind, o.name]), [
    [assistantCliAgentKey('codex'), 'builtin', 'Codex'],
    ['acp:acp-a', 'acp', 'My ACP A'],
  ])
  const acp = options.find(o => o.key === 'acp:acp-a')!
  assert.deepEqual(acp.modes.map(m => m.id), ['plan', 'act'])
  assert.equal(acp.currentMode, 'plan')
  assert.equal(acp.modesCanSelect, true)
  assert.equal(acp.configId, acpConfigId('acp-a'))
  assert.deepEqual(acp.models, [{ id: 'default', name: t('ui.ai.defaultModel') }])
  const builtin = options.find(o => o.key === 'cli:codex')!
  assert.deepEqual(builtin.modes, [])
  assert.equal(builtin.modesCanSelect, false)

  const noCaps = assistantAgentOptions(baseAi({ acpCapabilities: undefined }))
    .find(o => o.key === 'acp:acp-a')!
  assert.deepEqual(noCaps.modes, [])
  assert.equal(noCaps.modesCanSelect, false)
  assert.equal(noCaps.capabilityAvailable, false)

  const notSelectableCaps = sanitizeAcpCapabilities({
    ...withModes(),
    modes: { ...withModes().modes, canSelect: false },
  })
  const notSelectableAi = baseAi({
    acpCapabilities: {
      'acp-a': { fingerprint: acpInstanceFingerprint(instance()), capabilities: notSelectableCaps },
    },
  })
  assert.deepEqual(assistantAgentOptions(notSelectableAi).find(o => o.key === 'acp:acp-a')!.modes, [])
  const rejected = resolveAssistantAgentRoute(notSelectableAi, { agent: 'acp:acp-a', mode: 'plan' })
  assert.equal(rejected.kind, 'invalid')
  assert.equal(rejected.reason, 'mode-unavailable')

  const stale = assistantAgentOptions(baseAi({ acpInstances: [instance({ args: ['--changed'] })] }))
    .find(o => o.key === 'acp:acp-a')!
  assert.deepEqual(stale.modes, [], '命令/参数变了旧能力不生效')
})

test('显式内置 Agent：按实例选模型；失效/禁用/模式越权显式失败不回落', () => {
  const ai = baseAi()
  const route = resolveAssistantAgentRoute(ai, { agent: assistantCliAgentKey('codex'), model: '' })
  assert.equal(route.kind, 'config')
  assert.equal(route.providerKey, assistantCliAgentKey('codex'))
  assert.equal(route.providerKind, 'builtin')
  assert.equal(route.model, 'gpt-5')
  assert.equal(route.intent.providerKey, assistantCliAgentKey('codex'))
  assert.equal(assistantAgentRouteIsToolAgent(route), true)

  const picked = resolveAssistantAgentRoute(ai, {
    agent: assistantCliAgentKey('codex'),
    model: `${CONFIG_CLI}:gpt-5-mini`,
  })
  assert.equal(picked.kind, 'config')
  assert.equal(picked.model, 'gpt-5-mini')

  const missing = resolveAssistantAgentRoute({ ...ai, configs: [ai.configs[0]!] }, { agent: assistantCliAgentKey('codex') })
  assert.equal(missing.kind, 'invalid')
  assert.equal(missing.field, 'agent')
  assert.equal(missing.reason, 'agent-missing')

  const disabled = resolveAssistantAgentRoute({
    ...ai,
    configs: ai.configs.map(c => c.agent === 'codex' ? { ...c, enabled: false } : c),
  }, { agent: assistantCliAgentKey('codex') })
  assert.equal(disabled.kind, 'invalid')
  assert.equal(disabled.reason, 'agent-disabled')

  const badModel = resolveAssistantAgentRoute(ai, { agent: assistantCliAgentKey('codex'), model: `${CONFIG_CLI}:gone` })
  assert.equal(badModel.kind, 'invalid')
  assert.equal(badModel.field, 'model')
  assert.equal(badModel.reason, 'model-unavailable')

  const badMode = resolveAssistantAgentRoute(ai, { agent: assistantCliAgentKey('codex'), mode: 'plan' })
  assert.equal(badMode.kind, 'invalid')
  assert.equal(badMode.field, 'mode')
  assert.equal(badMode.reason, 'mode-unavailable')
})

test('ACP 实例统一映射到派生配置路由：模型/模式分开；越权模式或失效实例明确拒绝', () => {
  const ai = baseAi()
  const key = assistantAcpAgentKey('acp-a')
  const route = resolveAssistantAgentRoute(ai, { agent: key, mode: 'act' })
  assert.equal(route.kind, 'config')
  assert.equal(route.config.acpInstanceId, 'acp-a')
  assert.equal(route.config.id, acpConfigId('acp-a'))
  assert.equal(route.model, 'default')
  assert.equal(route.mode, 'act')
  assert.equal(route.providerKey, key)
  assert.equal(route.providerKind, 'acp')
  assert.equal(route.acpInstanceId, 'acp-a')
  assert.deepEqual(route.intent, {
    providerKey: key,
    providerKind: 'acp',
    providerId: 'acp-a',
    model: 'default',
    mode: 'act',
  })
  assert.equal(assistantAgentRouteIsToolAgent(route), true)

  const undeclaredMode = resolveAssistantAgentRoute(ai, { agent: key, mode: 'yolo' })
  assert.equal(undeclaredMode.kind, 'invalid')
  assert.equal(undeclaredMode.field, 'mode')
  assert.equal(undeclaredMode.reason, 'mode-unavailable')

  const disabledAi = baseAi({ acpInstances: [instance({ enabled: false })] })
  const disabled = resolveAssistantAgentRoute(disabledAi, { agent: key })
  assert.equal(disabled.kind, 'invalid')
  assert.equal(disabled.field, 'agent')
  assert.equal(disabled.reason, 'agent-disabled')

  const removed = resolveAssistantAgentRoute(baseAi({ acpInstances: [] }), { agent: key })
  assert.equal(removed.kind, 'invalid')
  assert.equal(removed.field, 'agent')
  assert.equal(removed.reason, 'agent-missing')

  const staleModel = resolveAssistantAgentRoute(ai, { agent: key, model: `${acpConfigId('acp-a')}:gone` })
  assert.equal(staleModel.kind, 'invalid')
  assert.equal(staleModel.reason, 'model-unavailable')

  const staleCaps = resolveAssistantAgentRoute(baseAi({ acpCapabilities: undefined }), { agent: key, mode: 'act' })
  assert.equal(staleCaps.kind, 'invalid')
  assert.equal(staleCaps.reason, 'mode-unavailable')
})

test('未显式选 Agent 时沿用既有模型/全局 ACP 默认；显式会话选择优先于全局', () => {
  const ai = baseAi()
  const global = baseAi({ acpSelectedId: 'acp-b' })
  const defaultB = resolveAssistantAgentRoute(global, {})
  assert.equal(defaultB.kind, 'config')
  assert.equal(defaultB.config.acpInstanceId, 'acp-b')
  assert.equal(defaultB.providerKey, 'acp:acp-b')
  assert.equal(defaultB.model, 'default')

  const explicitA = resolveAssistantAgentRoute(global, {
    agent: 'acp:acp-a',
    mode: 'act',
  })
  assert.equal(explicitA.kind, 'config')
  assert.equal(explicitA.config.acpInstanceId, 'acp-a', '显式会话选择优先于全局 acpSelectedId')
  assert.equal(explicitA.mode, 'act')

  const picked = resolveAssistantAgentRoute(ai, { model: `${CONFIG_HTTP}:h2` })
  assert.equal(picked.kind, 'config')
  assert.equal(picked.model, 'h2')

  const invalid = resolveAssistantAgentRoute(ai, { model: `${CONFIG_HTTP}:gone` })
  assert.equal(invalid.kind, 'invalid')
  assert.equal(invalid.reason, 'model-unavailable')

  const empty = resolveAssistantAgentRoute(normalizeAiPrefs({ configs: [], authMode: 'ask' }), {})
  assert.equal(empty.kind, 'invalid')
  assert.equal(empty.reason, 'no-config')
})

test('选择与原模式纯函数：失效/未声明模式拒绝；模式选择固定在当前 ACP 实例', () => {
  const ai = baseAi()
  const key = assistantAcpAgentKey('acp-a')
  assert.deepEqual(selectAssistantAgent(ai, key), {
    agent: key,
    mode: '',
    model: assistantModelValue(acpConfigId('acp-a'), 'default'),
  })
  assert.equal(selectAssistantAgent(ai, 'cli:claude'), null, '未安装/未登录内置 Agent 不可选')
  assert.deepEqual(
    selectAssistantAgent(ai, assistantCliAgentKey('codex')),
    { agent: assistantCliAgentKey('codex'), mode: '', model: assistantModelValue(CONFIG_CLI, 'gpt-5') },
  )
  assert.deepEqual(
    selectAssistantAgentMode(ai, { agent: key, mode: '', model: '' }, 'act'),
    { mode: 'act' },
  )
  assert.equal(selectAssistantAgentMode(ai, { agent: key, mode: '', model: '' }, 'yolo'), null)
  assert.deepEqual(selectAssistantAgentMode(ai, { agent: key, mode: 'act', model: '' }, ''), { mode: '' })
  assert.deepEqual(parseAssistantAgentKey('cli:codex'), { kind: 'builtin', id: 'codex' })
  assert.deepEqual(parseAssistantAgentKey('acp:acp-a'), { kind: 'acp', id: 'acp-a' })
  assert.equal(parseAssistantAgentKey('http:abc'), null)
})

test('两个 ACP 实例即便同命令也独立：配置 id、路由键与模型值都按实例区分', () => {
  const ai = baseAi() // acp-a 与 acp-b 命令/参数完全相同
  const options = assistantAgentOptions(ai)
  const a = options.find(o => o.key === 'acp:acp-a')!
  const b = options.find(o => o.key === 'acp:acp-b')!
  assert.equal(acpConfigId('acp-a') !== acpConfigId('acp-b'), true)
  assert.notEqual(a.configId, b.configId)
  const ra = resolveAssistantAgentRoute(ai, { agent: a.key, mode: 'plan' })
  const rb = resolveAssistantAgentRoute(ai, { agent: b.key, mode: 'plan-b' })
  assert.equal(ra.kind, 'config')
  assert.equal(rb.kind, 'config')
  assert.notEqual(assistantAgentRouteKey(ra), assistantAgentRouteKey(rb))
  assert.notEqual(ra.config.id, rb.config.id)
  assert.notEqual(a.models[0]!.id && assistantModelValue(a.configId, 'default'),
    assistantModelValue(b.configId, 'default'))
  assert.equal(ra.model, 'default')
  assert.equal(rb.model, 'default')
  const choices = assistantAgentModelChoices(ai)
  assert.ok(choices.some(c => c.value === `${acpConfigId('acp-a')}:default`))
  assert.ok(choices.some(c => c.value === `${acpConfigId('acp-b')}:default`))
})

test('路由键区分提供方实例/模式/模型；切回同实例同模式稳定', () => {
  const ai = baseAi()
  const codex = resolveAssistantAgentRoute(ai, { agent: assistantCliAgentKey('codex') })
  const a = resolveAssistantAgentRoute(ai, { agent: 'acp:acp-a' })
  const b = resolveAssistantAgentRoute(ai, { agent: 'acp:acp-b' })
  const aPlan = resolveAssistantAgentRoute(ai, { agent: 'acp:acp-a', mode: 'plan' })
  const aAct = resolveAssistantAgentRoute(ai, { agent: 'acp:acp-a', mode: 'act' })
  const keys = [codex, a, b, aPlan, aAct].map(assistantAgentRouteKey)
  assert.equal(new Set(keys).size, keys.length)
  assert.equal(assistantAgentRouteKey(a), assistantAgentRouteKey(resolveAssistantAgentRoute(ai, { agent: 'acp:acp-a' })))
  assert.equal(assistantAgentRouteKey(aPlan), assistantAgentRouteKey(resolveAssistantAgentRoute(ai, { agent: 'acp:acp-a', mode: 'plan' })))
})

test('连接改名保留路由，换命令或参数隔离在途结果且不把启动参数写进路由键', () => {
  const routeKey = (entry: AcpRegistryInstance) => assistantAgentRouteKey(
    resolveAssistantAgentRoute(baseAi({ acpInstances: [entry] }), { agent: 'acp:acp-a' }),
  )
  const first = routeKey(instance())
  assert.ok(first)
  assert.equal(routeKey(instance({ name: 'Renamed' })), first)
  for (const entry of [instance({ command: 'alternate-binary' }), instance({ args: ['private-option'] })]) {
    const next = routeKey(entry)
    assert.ok(next)
    assert.notEqual(next, first)
    assert.doesNotMatch(next, /alternate-binary|private-option/)
  }
})

test('能力留档按实例指纹归一；会话记录记住 Agent/模式且旧数据不补字段', () => {
  const ai = baseAi()
  const saved = normalizeAiPrefs(ai)
  assert.equal(saved.acpCapabilities?.['acp-a']?.capabilities.modes.available.length, 2)
  const badFingerprint = normalizeAiPrefs({
    ...ai,
    acpCapabilities: { 'acp-a': { fingerprint: '', capabilities: withModes() } },
  })
  assert.equal(badFingerprint.acpCapabilities, undefined)
  const unknownInstance = normalizeAiPrefs({
    ...ai,
    acpCapabilities: { gone: { fingerprint: 'x', capabilities: withModes() } },
  })
  assert.equal(unknownInstance.acpCapabilities, undefined)

  const updated = withAcpCapabilities(ai, instance(), caps())
  assert.equal(updated.acpCapabilities?.['acp-a']?.capabilities.modes.available.length, 0)
  const cleared = withAcpCapabilities(updated, instance(), null)
  assert.equal(cleared.acpCapabilities?.['acp-a'], undefined)
  assert.equal(cleared.acpCapabilities?.['acp-b']?.capabilities.modes.available.length, 2, '只清除目标实例')

  const fresh = createAssistantSessionRecord({ id: 's1', materials: { kind: 'explicit', scope: [] }, now: 1 })
  assert.equal('selectedAgent' in fresh, false)
  const normalized = normalizeAssistantSessions({
    sessions: [{
      ...fresh,
      selectedAgent: ' acp:acp-a ',
      selectedAgentMode: ' act ',
    }, {
      ...fresh,
      id: 's2',
    }],
  })
  const s1 = normalized.sessions.find(s => s.id === 's1')!
  const s2 = normalized.sessions.find(s => s.id === 's2')!
  assert.equal(s1.selectedAgent, 'acp:acp-a')
  assert.equal(s1.selectedAgentMode, 'act')
  assert.equal('selectedAgent' in s2, false)
  const dirty = normalizeAssistantSessions({
    sessions: [{ ...fresh, id: 's3', selectedAgent: 42, selectedAgentMode: null }],
  })
  assert.equal('selectedAgent' in dirty.sessions[0]!, false)
  assert.equal('selectedAgentMode' in dirty.sessions[0]!, false)
})
