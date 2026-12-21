import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  acpInstanceFingerprint, emptyAcpCapabilities,
  type AcpCapabilities, type AcpRegistryInstance,
} from '../src/core/ai/acp-registry.ts'
import { acpConfigId } from '../src/core/ai/acp-route.ts'
import { syncAcpConfigs, type AiPrefs } from '../src/core/ai/config.ts'
import { assistantModelValue } from '../src/core/ai/assistant.ts'
import {
  assistantCliAgentKey, resolveAssistantAgentRoute, selectAssistantAgent,
} from '../src/core/ai/assistant-agent.ts'
import {
  assistantModelEndpointOfRoute, assistantSessionPick, assistantSessionSelectedValue,
  assistantSessionStoredSelection, assistantTurnNotices, normalizeAssistantContextHandoffNotice,
  normalizeAssistantModelEndpoint, normalizeAssistantModelSwitchNotice,
  resolveAssistantSessionMemory, resolveAssistantSessionRoute,
  type AssistantModelEndpoint,
} from '../src/core/ai/assistant-model-memory.ts'
import { assistantHandoffItemIds, buildAssistantHandoff } from '../src/core/ai/assistant-handoff.ts'
import type { AssistantHandoffPlan } from '../src/core/ai/assistant-handoff.ts'
import {
  findNativeSessionBinding, applyNativeSessionOutcome, upsertNativeSessionBinding,
  withNativeSessionDeliveredItems, type AssistantNativeSessionBinding,
} from '../src/core/ai/native-sessions.ts'
import {
  createAssistantSessionRecord, createAssistantSessionTurnMessage, normalizeAssistantSessions,
} from '../src/core/ai/assistant-sessions.ts'

const HTTP_CONFIG = '0192a0b1c2d3e4f50617283940a5b6c7'
const OTHER_HTTP = '0192a0b1c2d3e4f50617283940a5b6c8'
const CLI_CONFIG = 'a9e10000000000000000000000000001'

function acpInstance(over: Partial<AcpRegistryInstance> = {}): AcpRegistryInstance {
  return {
    id: 'acp-a',
    name: 'ACP A',
    command: '/opt/shared-acp',
    args: ['acp'],
    enabled: true,
    ...over,
  }
}

function caps(): AcpCapabilities {
  return {
    ...emptyAcpCapabilities(),
    protocolVersion: 1,
    agent: { name: 'ACP', version: '1' },
    modes: {
      available: [{ id: 'plan', name: 'plan', description: '' }],
      currentId: 'plan',
      canSelect: true,
    },
  }
}

function baseAi(over: Partial<AiPrefs> = {}): AiPrefs {
  const a = acpInstance()
  const b = acpInstance({ id: 'acp-b', name: 'ACP B' })
  return syncAcpConfigs({
    configs: [
      {
        id: HTTP_CONFIG,
        name: 'HTTP One',
        baseUrl: 'https://one.example.test',
        models: ['h1', 'h2'],
        defaultModel: 'h1',
      },
      {
        id: OTHER_HTTP,
        name: 'HTTP Two',
        baseUrl: 'https://two.example.test',
        models: ['x1'],
        defaultModel: 'x1',
      },
      {
        id: CLI_CONFIG,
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
      [a.id]: { fingerprint: acpInstanceFingerprint(a), capabilities: caps() },
      [b.id]: { fingerprint: acpInstanceFingerprint(b), capabilities: caps() },
    },
    ...over,
  })
}

function endpoint(over: Partial<AssistantModelEndpoint> = {}): AssistantModelEndpoint {
  return {
    configId: HTTP_CONFIG,
    providerKey: `http:${HTTP_CONFIG}`,
    providerName: 'HTTP One',
    model: 'h1',
    ...over,
  }
}

function plan(strategy: AssistantHandoffPlan['strategy'], context = ''): AssistantHandoffPlan {
  return {
    strategy,
    context: context === '' && strategy !== 'none' ? 'Context handoff (full_thread_summary): old' : context,
    selectedTurnIndexes: strategy === 'none' ? [] : [0],
    coveredItemIds: ['u:1:a', 'a:1:b'],
    omittedTurns: 0,
  }
}

test('新会话走设置默认；已有会话按最后一次实际使用固定，修改默认与切会话不串', () => {
  const ai = baseAi()
  const fresh = createAssistantSessionRecord({ id: 'new', materials: { kind: 'explicit', scope: [] }, now: 1 })
  const freshRoute = resolveAssistantSessionRoute(ai, fresh)
  assert.equal(freshRoute.kind, 'config')
  assert.equal(freshRoute.kind === 'config' && freshRoute.config.id, HTTP_CONFIG)
  assert.equal(freshRoute.kind === 'config' && freshRoute.model, 'h1')

  // 会话 A 实际成功用了 HTTP h2；会话 B 实际成功用了 Codex gpt-5
  const usedA = endpoint({ model: 'h2', providerName: 'HTTP One' })
  const usedB: AssistantModelEndpoint = {
    configId: CLI_CONFIG,
    providerKey: assistantCliAgentKey('codex'),
    providerName: 'Codex',
    model: 'gpt-5',
  }
  const sessionA = { ...createAssistantSessionRecord({ id: 'a', materials: { kind: 'explicit', scope: [] }, now: 1 }), lastUsed: usedA }
  const sessionB = { ...createAssistantSessionRecord({ id: 'b', materials: { kind: 'explicit', scope: [] }, now: 1 }), lastUsed: usedB }

  // 修改设置默认模型（改成 h1 / 换全局 ACP 默认）不应改写两个已有会话
  const changedDefault = baseAi({
    configs: baseAi().configs.map(c => c.id === HTTP_CONFIG ? { ...c, defaultModel: 'h2' } : c),
  })
  const changedWithAcpGlobal = baseAi({ acpSelectedId: 'acp-b' })
  for (const changed of [changedDefault, changedWithAcpGlobal]) {
    const routeA = resolveAssistantSessionRoute(changed, sessionA)
    const routeB = resolveAssistantSessionRoute(changed, sessionB)
    assert.equal(routeA.kind, 'config')
    assert.equal(routeB.kind, 'config')
    assert.equal(routeA.kind === 'config' && routeA.config.id, HTTP_CONFIG)
    assert.equal(routeA.kind === 'config' && routeA.model, 'h2')
    assert.equal(routeB.kind === 'config' && routeB.config.id, CLI_CONFIG)
    assert.equal(routeB.kind === 'config' && routeB.model, 'gpt-5')
  }
  assert.equal(assistantSessionSelectedValue(sessionA), assistantModelValue(HTTP_CONFIG, 'h2'))
  assert.equal(assistantSessionSelectedValue(sessionB), assistantModelValue(CLI_CONFIG, 'gpt-5'))

  // 重启往返：lastUsed 随会话记录保存/读回，不变成默认或其他会话
  const normalized = normalizeAssistantSessions({ activeId: 'a', sessions: [sessionA, sessionB] })
  assert.deepEqual(normalized.sessions.find(s => s.id === 'a')!.lastUsed, usedA)
  assert.deepEqual(normalized.sessions.find(s => s.id === 'b')!.lastUsed, usedB)
})

test('未发送选择优先但不改 lastUsed；失效的显式选择/lastUsed 明确拒绝，不静默回落', () => {
  const ai = baseAi()
  const usedOld = endpoint({ model: 'h1' })
  const draftPick = {
    selectedAgent: '',
    selectedModel: assistantModelValue(HTTP_CONFIG, 'h2'),
    lastUsed: usedOld,
  }
  const picked = resolveAssistantSessionRoute(ai, draftPick)
  assert.equal(picked.kind, 'config')
  assert.equal(picked.kind === 'config' && picked.model, 'h2', '未发送选择先按用户当前选择解析')
  assert.deepEqual(assistantSessionPick(draftPick), { model: `${HTTP_CONFIG}:h2` })

  const missingModel = resolveAssistantSessionRoute(ai, {
    selectedModel: `${HTTP_CONFIG}:gone`,
    lastUsed: endpoint({ model: 'h1' }),
  })
  assert.equal(missingModel.kind, 'invalid')
  assert.equal(missingModel.kind === 'invalid' && missingModel.reason, 'model-unavailable',
    '显式选择不可用时不得回落到 lastUsed 或默认')

  const disabled = baseAi({
    configs: baseAi().configs.map(c => c.id === HTTP_CONFIG ? { ...c, enabled: false } : c),
  })
  const unusableLastUsed = resolveAssistantSessionRoute(disabled, { lastUsed: usedOld })
  assert.equal(unusableLastUsed.kind, 'invalid', 'lastUsed 提供方被禁用时明确失败而不是发去默认提供方')

  const missingAgent = resolveAssistantSessionRoute(baseAi({ configs: baseAi().configs.map(c => c.id === CLI_CONFIG ? { ...c, enabled: false } : c) }), {
    agent: assistantCliAgentKey('codex'),
    selectedModel: `${CLI_CONFIG}:gpt-5`,
    lastUsed: usedOld,
  })
  assert.equal(missingAgent.kind, 'invalid')

  const cleared = resolveAssistantSessionRoute(ai, { selectedAgent: '', selectedModel: '', lastUsed: usedOld })
  assert.equal(cleared.kind, 'config')
  assert.equal(cleared.kind === 'config' && cleared.model, 'h1')

  // ACP 端点 lastUsed 也按实际实例+模型解析，不改用另一个实例的默认
  const ai2 = baseAi({ acpSelectedId: 'acp-b' })
  const acpA = resolveAssistantAgentRoute(ai2, selectAssistantAgent(ai2, 'acp:acp-a')!)
  assert.equal(acpA.kind, 'config')
  const acpUsed = acpA.kind === 'config' ? assistantModelEndpointOfRoute(acpA) : undefined
  assert.ok(acpUsed)
  const acpRoute = resolveAssistantSessionRoute(ai2, { lastUsed: acpUsed })
  assert.equal(acpRoute.kind, 'config')
  assert.equal(acpRoute.kind === 'config' && acpRoute.config.acpInstanceId, 'acp-a')
})

test('切换提示：同提供方切模型走 model switch；跨提供方有交接走 context handoff 且只留一份', () => {
  const from = endpoint({ model: 'h1' })
  assert.deepEqual(assistantTurnNotices({ lastUsed: null, target: endpoint({ model: 'h2' }) }), {},
    '首次使用没有上次提供方，不伪造切换提示')
  assert.deepEqual(assistantTurnNotices({ lastUsed: from, target: endpoint({ model: 'h1' }) }), {},
    '同一提供方同一模型不产生提示')

  const sameProvider = assistantTurnNotices({
    lastUsed: from,
    target: endpoint({ model: 'h2' }),
    handoff: plan('none', ''),
  })
  assert.equal(sameProvider.contextHandoff, undefined)
  assert.deepEqual(sameProvider.modelSwitch, {
    from,
    to: endpoint({ model: 'h2' }),
  })

  const crossAgentFrom: AssistantModelEndpoint = {
    configId: CLI_CONFIG,
    providerKey: assistantCliAgentKey('codex'),
    providerName: 'Codex',
    model: 'gpt-5',
  }
  const acpTarget: AssistantModelEndpoint = {
    configId: acpConfigId('acp-a'),
    providerKey: 'acp:acp-a',
    providerName: 'ACP A',
    model: 'default',
  }
  const handoff = assistantTurnNotices({
    lastUsed: crossAgentFrom,
    target: acpTarget,
    handoff: plan('full_thread_summary'),
  })
  assert.equal(handoff.modelSwitch, undefined, '跨 Agent 交接不重复再显示一条模型切换')
  assert.equal(handoff.contextHandoff?.strategy, 'full_thread_summary')
  assert.deepEqual(handoff.contextHandoff?.from, crossAgentFrom)
  assert.deepEqual(handoff.contextHandoff?.to, acpTarget)

  // 非原生历史路径：跨提供方且确有历史带入才算交接，没有历史则只给端点变化提示
  const chatHandoff = assistantTurnNotices({
    lastUsed: from,
    target: endpoint({ providerKey: `http:${OTHER_HTTP}`, configId: OTHER_HTTP, providerName: 'HTTP Two', model: 'x1' }),
    historyTurns: [{ question: 'old', text: 'answer' }],
  })
  assert.ok(chatHandoff.contextHandoff)
  assert.equal(chatHandoff.contextHandoff?.strategy, undefined)
  const noHistory = assistantTurnNotices({
    lastUsed: from,
    target: endpoint({ providerKey: `http:${OTHER_HTTP}`, configId: OTHER_HTTP, providerName: 'HTTP Two', model: 'x1' }),
    historyTurns: [{ question: '', text: '', interrupted: true }],
  })
  assert.ok(noHistory.modelSwitch)
  assert.equal(noHistory.contextHandoff, undefined)

  // 成功结算后 lastUsed 推进到目标，再接一轮同目标不再重复提示
  assert.deepEqual(assistantTurnNotices({
    lastUsed: endpoint({ model: 'h2' }),
    target: endpoint({ model: 'h2' }),
  }), {})
})

test('提示与 lastUsed 归一清洗：坏字段丢弃，两条提示同时存在只留交接，不写进问题正文', () => {
  const from = endpoint({ model: 'h1' })
  const to = endpoint({ model: 'h2' })
  assert.deepEqual(normalizeAssistantModelEndpoint({ ...from }), from)
  assert.equal(normalizeAssistantModelEndpoint({ ...from, model: '' }), undefined)
  assert.equal(normalizeAssistantModelEndpoint({ ...from, configId: 'bad\u0000id' }), undefined)
  assert.equal(normalizeAssistantModelEndpoint('bad'), undefined)
  assert.equal(normalizeAssistantModelSwitchNotice({ from, to: from }), undefined, '未变化不保留提示')
  assert.deepEqual(normalizeAssistantModelSwitchNotice({ from, to }), { from, to })
  assert.equal(normalizeAssistantContextHandoffNotice({ from, to, strategy: 'none' })?.strategy, undefined)

  const handoffRaw = {
    from,
    to,
    strategy: 'full_thread_summary',
  }
  const normalized = normalizeAssistantSessions({
    activeId: 's1',
    sessions: [{
      id: 's1',
      createdAt: 1,
      updatedAt: 2,
      selectedModel: `${HTTP_CONFIG}:h2`,
      lastUsed: to,
      messages: [{
        question: '原问题保持纯文本',
        text: '回答',
        sources: [],
        model: 'h2',
        modelSwitch: { from, to },
        contextHandoff: handoffRaw,
      }, {
        question: '旧消息',
        text: '旧回答',
        sources: [],
        modelSwitch: { from: { ...from, model: '' }, to },
      }],
    }],
  })
  const session = normalized.sessions[0]!
  assert.deepEqual(session.lastUsed, to)
  assert.equal(session.messages[0]!.question, '原问题保持纯文本', '提示字段不拼进用户问题')
  assert.deepEqual(session.messages[0]!.contextHandoff, handoffRaw)
  assert.equal(session.messages[0]!.modelSwitch, undefined, '同一轮只保留一条提示，避免重复')
  assert.equal(session.messages[1]!.modelSwitch, undefined, '坏提示清洗丢弃')
  assert.equal('modelSwitch' in session.messages[1]!, false)
  const created = createAssistantSessionTurnMessage({
    question: '原问题保持纯文本',
    text: '回答',
    sources: [],
    libraryId: 'lib-1',
  })
  assert.equal('contextHandoff' in created, false)
  assert.equal('modelSwitch' in created, false)
})

test('同提供方切模型复用原生上下文水位；跨实例/工作目录不共享绑定与交接', () => {
  const turns = [
    { question: 'Q-ONE', text: 'A-ONE', askedAt: 100, answeredAt: 200, libraryId: 'lib-1' },
  ]
  const base: AssistantNativeSessionBinding = {
    provider: 'acp',
    providerInstance: 'acp:acp-a',
    libraryId: 'lib-1',
    cwd: '/tmp/stable/acp-a',
    nativeId: 'native-a',
    updatedAt: 1,
  }
  const seen = withNativeSessionDeliveredItems(base, assistantHandoffItemIds(turns), 2)
  const bindings = upsertNativeSessionBinding([], seen)

  // 同实例同库同目录切模型：命中同一绑定，不重发整段历史
  const same = findNativeSessionBinding(bindings, {
    provider: 'acp', providerInstance: 'acp:acp-a', libraryId: 'lib-1', cwd: '/tmp/stable/acp-a',
  })
  assert.ok(same)
  const noHandoff = buildAssistantHandoff({ turns, binding: same, libraryId: 'lib-1' })
  assert.equal(noHandoff.strategy, 'none')
  assert.equal(noHandoff.context, '')

  // 跨实例或工作目录不命中；无叠加绑定 → 首次交接整段
  assert.equal(findNativeSessionBinding(bindings, {
    provider: 'acp', providerInstance: 'acp:acp-b', libraryId: 'lib-1', cwd: '/tmp/stable/acp-b',
  }), null)
  assert.equal(findNativeSessionBinding(bindings, {
    provider: 'acp', providerInstance: 'acp:acp-a', libraryId: 'lib-1', cwd: '/tmp/stable/other',
  }), null)
  const cross = buildAssistantHandoff({ turns, binding: null, libraryId: 'lib-1' })
  assert.equal(cross.strategy, 'full_thread_summary')
  assert.match(cross.context, /Q-ONE/)

  // 已有绑定续接回执不能把 cwd 挪走（否则会生成第二份同 nativeId 不同目录绑定）
  const common = {
    guard: {
      sessionId: 's1', runId: 'run-1', provider: 'acp', providerInstance: 'acp:acp-a',
      targetKey: 'k',
    },
    state: {
      sessionExists: true, closed: false, currentRunId: 'run-1', currentTargetKey: 'k',
      currentProvider: 'acp', currentProviderInstance: 'acp:acp-a', ownerSessionIds: ['s1'],
    },
    expected: { provider: 'acp', providerInstance: 'acp:acp-a', libraryId: 'lib-1' },
    previous: base,
    updatedAt: 3,
  }
  assert.deepEqual(applyNativeSessionOutcome({
    ...common,
    raw: {
      status: 'resumed', provider: 'acp', providerInstance: 'acp:acp-a',
      libraryId: 'lib-1', nativeId: 'native-a', cwd: '/tmp/stable/other',
    },
  }), { kind: 'rejected' })
})

test('未发送选择不持久：恢复只认实际使用目标；旧会话可从最后成功轮明确恢复，信息不足不猜', () => {
  const deepseekConfig = {
    id: OTHER_HTTP,
    name: 'DeepSeek',
    baseUrl: 'https://deepseek.example.test',
    models: ['deepseek-chat'],
    defaultModel: 'deepseek-chat',
  }
  const geminiConfig = {
    id: HTTP_CONFIG,
    name: 'Gemini',
    baseUrl: 'https://gemini.example.test',
    models: ['gemini-pro'],
    defaultModel: 'gemini-pro',
  }
  const aiWithProviders = syncAcpConfigs({
    configs: [geminiConfig, deepseekConfig],
    authMode: 'ask',
  })
  const deepseek = endpoint({
    configId: OTHER_HTTP,
    providerKey: `http:${OTHER_HTTP}`,
    providerName: 'DeepSeek',
    model: 'deepseek-chat',
  })

  // 旧保存把未发送 Gemini 写进了选择字段，但实际使用记录是 DeepSeek：读路径回正，不盖过实际记录
  const staleSaved = normalizeAssistantSessions({
    activeId: 'a',
    sessions: [{
      id: 'a',
      createdAt: 1,
      updatedAt: 2,
      selectedModel: `${HTTP_CONFIG}:gemini-pro`,
      selectedAgent: '',
      lastUsed: deepseek,
      messages: [{ question: 'q', text: 'a', sources: [], model: 'deepseek-chat' }],
    }],
  }).sessions[0]!
  assert.deepEqual(staleSaved.lastUsed, deepseek)
  assert.equal(staleSaved.selectedModel, `${OTHER_HTTP}:deepseek-chat`)
  const restoredRoute = resolveAssistantSessionRoute(aiWithProviders, {
    selectedModel: staleSaved.selectedModel,
    selectedAgent: staleSaved.selectedAgent ?? '',
    lastUsed: staleSaved.lastUsed,
  })
  assert.equal(restoredRoute.kind, 'config')
  assert.equal(restoredRoute.kind === 'config' && restoredRoute.config.id, OTHER_HTTP)
  assert.equal(restoredRoute.kind === 'config' && restoredRoute.model, 'deepseek-chat')

  // 会话内未发送选择仍可发（只在当前活跃编辑期间生效），但持久选择只取实际使用目标
  assert.deepEqual(assistantSessionStoredSelection(deepseek, ''), {
    selectedModel: `${OTHER_HTTP}:deepseek-chat`,
    selectedAgent: '',
    selectedAgentMode: '',
  })
  const activeGemini = resolveAssistantSessionRoute(aiWithProviders, {
    selectedModel: `${HTTP_CONFIG}:gemini-pro`,
    lastUsed: deepseek,
  })
  assert.equal(activeGemini.kind, 'config')
  assert.equal(activeGemini.kind === 'config' && activeGemini.config.id, HTTP_CONFIG,
    '未发送选择在当前编辑期间仍可发送')

  // 旧会话无 lastUsed：最后成功轮带 usedEndpoint 则恢复；只有旧 model 时仅唯一提供方候选才恢复
  const withEndpoint = resolveAssistantSessionMemory(aiWithProviders, {
    messages: [{
      text: 'ok',
      model: 'deepseek-chat',
      usedEndpoint: deepseek,
    }],
  })
  assert.deepEqual(withEndpoint, deepseek)
  const legacyUnique = resolveAssistantSessionMemory(aiWithProviders, {
    messages: [{ text: 'ok', model: 'deepseek-chat' }],
  })
  assert.deepEqual(legacyUnique, deepseek)
  const ambiguousAi = syncAcpConfigs({
    configs: [
      { id: HTTP_CONFIG, name: 'One', baseUrl: 'https://one.example.test', models: ['shared-model'], defaultModel: 'shared-model' },
      { id: OTHER_HTTP, name: 'Two', baseUrl: 'https://two.example.test', models: ['shared-model'], defaultModel: 'shared-model' },
    ],
    authMode: 'ask',
  })
  assert.equal(resolveAssistantSessionMemory(ambiguousAi, {
    messages: [{ text: 'ok', model: 'shared-model' }],
  }), undefined, '多个提供方同名模型不猜')
  assert.equal(resolveAssistantSessionMemory(aiWithProviders, {
    messages: [{ text: 'ok', model: '' }],
  }), undefined, '缺模型信息不猜')
  assert.deepEqual(resolveAssistantSessionMemory(aiWithProviders, {
    messages: [
      { text: '先', model: 'deepseek-chat' },
      { text: '中断', model: 'gemini-pro', interrupted: true },
    ],
  }), deepseek, '跳过中断轮次，取最后成功轮')

  // 成功轮落 usedEndpoint 并可随会话归一往返；提示仍未拼进问题正文
  const withUsed = normalizeAssistantSessions({
    activeId: 's',
    sessions: [{
      id: 's',
      createdAt: 1,
      updatedAt: 2,
      messages: [{
        question: '原问题',
        text: '回答',
        sources: [],
        model: 'deepseek-chat',
        usedEndpoint: deepseek,
      }],
    }],
  })
  assert.equal(withUsed.sessions[0]!.messages[0]!.question, '原问题')
  assert.deepEqual(withUsed.sessions[0]!.messages[0]!.usedEndpoint, deepseek)
})

test('界面/字典/装配契约：提示单独渲染、不拼问题、成功才结算', () => {
  const zh = readFileSync(new URL('../src/core/infra/msg.ts', import.meta.url), 'utf8')
  const en = readFileSync(new URL('../src/core/infra/msg-en-4.ts', import.meta.url), 'utf8')
  const ui = readFileSync(new URL('../src/ui/overlay/ai-batch.ts', import.meta.url), 'utf8')
  const wiring = readFileSync(new URL('../src/app/wiring/ai-batch.ts', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../src/styles/assistant-chat.css', import.meta.url), 'utf8')

  for (const key of ['ui.ai.turn.modelSwitch', 'ui.ai.turn.contextHandoff']) {
    assert.match(zh, new RegExp(`'${key.replace(/\./g, '\\.')}'`))
    assert.match(en, new RegExp(`'${key.replace(/\./g, '\\.')}'`))
  }
  assert.match(zh, /模型切换：\{from\} → \{to\}/)
  assert.match(zh, /上下文交接：\{from\} → \{to\}/)
  assert.match(ui, /turnSwitchNoticeElement\(turn: AssistantTurn\)/)
  assert.match(ui, /t\('ui\.ai\.turn\.modelSwitch', \{ from, to \}\)/)
  assert.match(ui, /t\('ui\.ai\.turn\.contextHandoff', \{ from, to \}\)/)
  assert.match(ui, /const notice = this\.turnSwitchNoticeElement\(turn\)\s*\n\s*if \(notice\) bubble\.append\(notice\)/,
    '提示作为独立元素渲染在用户气泡容器中，不拼进问题正文')
  assert.match(ui, /const copyText = assistantQuotedMessageText\(turn\.question, turn\.quotes\)/, '复制仍取原问题')
  assert.match(css, /\.ai-batch \.batch-msg-switch/)
  assert.match(css, /\.ai-batch \.batch-msg-handoff/)

  assert.match(wiring, /const routeNow = \(\): AssistantAgentRoute => resolveAssistantSessionRoute\(aiNow\(\), routeInputNow\(\)\)/)
  assert.match(wiring, /function settleTurnTarget\(/)
  assert.match(wiring, /settleTurnTarget\(route, turn, nativePlan, nativePlan \? undefined : chat\.history\)/)
  assert.match(wiring, /settleTurnTarget\(route, turn, nativePlan\)/)
  assert.match(wiring, /lastUsed: \(\) => lastUsed/)
  assert.match(wiring, /if \(!stable\.lastUsed && 'lastUsed' in nextRecord\) delete nextRecord\.lastUsed/)
  assert.match(wiring, /const stored = assistantSessionStoredSelection\(lastUsed, committedAgentMode\)/,
    '持久选择来自实际使用目标，不来自当前未发送选择')
  assert.match(wiring, /discardUnsentSelection: \(\) => \{[\s\S]*?selectedAgent = ''\s*\n\s*selectedModel = undefined/,
    '切换会话结束编辑时丢弃未发送选择')
  assert.match(wiring, /function selectSession\(id: string\): void \{[\s\S]*?activeRuntime\(\)\?\.discardUnsentSelection\(\)/,
    '切会话先丢弃旧会话未发送选择')
  assert.match(wiring, /function commitSessionRecord\([\s\S]*?if \(activeId !== id\) activeRuntime\(\)\?\.discardUnsentSelection\(\)/,
    '新建/切换已提交会话同样丢弃旧会话未发送选择')
  assert.match(wiring, /turn\.usedEndpoint = \{ \.\.\.target \}/,
    '成功轮记录实际使用的提供方实例端点用于恢复')
})
