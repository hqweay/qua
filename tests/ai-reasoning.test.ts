/**
 * 助手思考档：能力映射、请求体合并、非法值零出站、服务拒绝不重试、不暴露思维链。
 * 全部使用伪造 transport，不碰真网络、Electron、钥匙串或用户库。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  openCodeReasoningCapability, openCodeVariantFromOptionId,
  acpReasoningCapability, reasoningCapability, reasoningSession, resolveReasoningSelection, selectReasoningOption,
  type ReasoningSessionState,
} from '../src/core/ai/reasoning.ts'
import { buildChatBody, readChatText } from '../src/core/ai/provider.ts'
import { t } from '../src/core/infra/msg.ts'
import { reasoningChoices, reasoningShortLabel } from '../src/ui/overlay/assistant-reasoning.ts'
import { chat, type AiDeps, type AiSecretAccess } from '../electron/ai/service.ts'
import type { Transport } from '../electron/net/transport.ts'

const ID = '0192a0b1c2d3e4f50617283940a5b6c7'
const OPENAI = 'https://api.openai.com/v1'
const DEEPSEEK = 'https://api.deepseek.com'
const MOONSHOT = 'https://api.moonshot.cn/v1'
const ZHIPU = 'https://open.bigmodel.cn/api/paas/v4'
const OPENROUTER = 'https://openrouter.ai/api/v1'
const SILICONFLOW = 'https://api.siliconflow.cn/v1'
const LOCAL = 'http://localhost:11434/v1'

function memorySecret(value: string | null = 'sk-test'): AiSecretAccess {
  return {
    read: () => value,
    write: () => true,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function fakeTransport(reply: (url: string, init?: RequestInit) => Response | Promise<Response>): {
  http: Transport
  calls: { url: string; init?: RequestInit }[]
} {
  const calls: { url: string; init?: RequestInit }[] = []
  return {
    calls,
    http: async (input, init) => {
      const url = String(input)
      calls.push({ url, ...(init ? { init } : {}) })
      return reply(url, init)
    },
  }
}

function deps(http: Transport, secrets: AiSecretAccess = memorySecret()): AiDeps {
  return { userDataDir: 'unused-in-memory', http, secrets }
}

function sentBody(call: { init?: RequestInit }): Record<string, unknown> {
  assert.equal(typeof call.init?.body, 'string')
  return JSON.parse(call.init.body as string) as Record<string, unknown>
}

test('模型设置按实际协议限定可用档位，同一个中转地址不借用其他协议的参数', () => {
  const host = 'https://gateway.test/v1'
  for (const protocol of ['anthropic', 'gemini'] as const) {
    assert.deepEqual(reasoningCapability(host, 'gpt-5', undefined, undefined, protocol).options, [])
    assert.deepEqual(resolveReasoningSelection(host, 'gpt-5', 'high', protocol), { ok: false })
    assert.equal(resolveReasoningSelection(host, 'gpt-5', '', protocol).ok, true)
  }
  assert.equal(resolveReasoningSelection(host, 'gpt-5', 'high', 'responses').ok, true)
  assert.equal(resolveReasoningSelection(host, 'gpt-5-pro', 'low', 'responses').ok, false)
  assert.deepEqual(acpReasoningCapability().options, [])
  assert.deepEqual(acpReasoningCapability(['high', 'slow', 'off', 'high']).options.map(o => o.id), ['off', 'high'])
})

test('默认档不发送任何扩展参数：各服务商请求体与旧版一致，普通配方不受影响', () => {
  for (const [baseUrl, model] of [
    [OPENAI, 'gpt-5'],
    [DEEPSEEK, 'deepseek-flash'],
    [MOONSHOT, 'kimi-k3'],
    [ZHIPU, 'glm-5.3'],
    [OPENROUTER, 'openai/gpt-5'],
    [SILICONFLOW, 'deepseek-ai/DeepSeek-V4'],
    [LOCAL, 'qwen3:8b'],
  ] as const) {
    const resolved = resolveReasoningSelection(baseUrl, model, undefined)
    assert.deepEqual(resolved, { ok: true, option: null, fields: null }, `${baseUrl} ${model}`)
    assert.deepEqual(resolveReasoningSelection(baseUrl, model, ''), { ok: true, option: null, fields: null })
    const body = buildChatBody({ baseUrl, model, user: 'hi' })
    assert.deepEqual(body, { model, messages: [{ role: 'user', content: 'hi' }] }, `${baseUrl} ${model}`)
    for (const key of ['reasoning_effort', 'thinking', 'reasoning', 'enable_thinking']) {
      assert.equal(Object.hasOwn(body, key), false, `${baseUrl} 默认档不得出现 ${key}`)
    }
  }
  const recipeBody = buildChatBody({
    baseUrl: OPENAI, model: 'gpt-5', user: 'hi', system: 'sys', json: true, temperature: 0,
  })
  assert.deepEqual(recipeBody, {
    model: 'gpt-5',
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
    ],
    temperature: 0,
    response_format: { type: 'json_object' },
  })
})

test('OpenAI：仅推理模型声明档位，使用官方 reasoning_effort；不支持模型为空且拒绝选择', () => {
  const gpt5 = reasoningCapability(OPENAI, 'gpt-5')
  assert.equal(gpt5.status, 'supported')
  assert.deepEqual(gpt5.params, ['reasoning_effort'])
  assert.deepEqual(gpt5.options.map(o => o.id), ['low', 'medium', 'high'])
  assert.deepEqual(buildChatBody({ baseUrl: OPENAI, model: 'gpt-5', user: 'hi', reasoning: 'high' }), {
    model: 'gpt-5',
    messages: [{ role: 'user', content: 'hi' }],
    reasoning_effort: 'high',
  })
  assert.deepEqual(reasoningCapability(OPENAI, 'gpt-5-pro').options.map(o => o.id), ['high'])
  assert.deepEqual(resolveReasoningSelection(OPENAI, 'gpt-5-pro', 'low'), { ok: false })

  for (const model of ['gpt-4o', 'gpt-4o-mini', 'gpt-5-chat-latest', 'gpt-3.5-turbo']) {
    const cap = reasoningCapability(OPENAI, model)
    assert.equal(cap.status, 'unsupported', model)
    assert.deepEqual(cap.options, [])
    assert.deepEqual(resolveReasoningSelection(OPENAI, model, 'high'), { ok: false }, model)
    assert.throws(() => buildChatBody({ baseUrl: OPENAI, model, user: 'hi', reasoning: 'high' }))
  }
})

test('DeepSeek：flash/v4 关闭思考用 thinking.type，档位用官方 low/high/max reasoning_effort', () => {
  const cap = reasoningCapability(DEEPSEEK, 'deepseek-flash')
  assert.equal(cap.status, 'supported')
  assert.deepEqual(cap.options.map(o => o.id), ['off', 'low', 'high', 'max'])
  assert.deepEqual(buildChatBody({ baseUrl: DEEPSEEK, model: 'deepseek-v4-pro', user: 'hi', reasoning: 'off' }), {
    model: 'deepseek-v4-pro',
    messages: [{ role: 'user', content: 'hi' }],
    thinking: { type: 'disabled' },
  })
  assert.deepEqual(buildChatBody({ baseUrl: DEEPSEEK, model: 'deepseek-flash', user: 'hi', reasoning: 'high' }), {
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'hi' }],
    reasoning_effort: 'high',
  })
  assert.equal(resolveReasoningSelection(DEEPSEEK, 'deepseek-flash', 'medium').ok, false, '只开放官方实际支持的档位')
  assert.equal(reasoningCapability(DEEPSEEK, 'deepseek-chat').status, 'unsupported')
  assert.equal(reasoningCapability(DEEPSEEK, 'deepseek-reasoner').status, 'unsupported')
  const unknown = reasoningCapability(DEEPSEEK, 'deepseek-future')
  assert.equal(unknown.status, 'unknown')
  assert.deepEqual(unknown.options.map(o => o.id), ['low', 'medium', 'high'])
})

test('Moonshot/智谱/硅基流动：按官方模型能力映射，强制思考或旧模型不伪造档位', () => {
  const k3 = reasoningCapability(MOONSHOT, 'kimi-k3.1-pro')
  assert.equal(k3.status, 'supported')
  assert.deepEqual(k3.options.map(o => o.id), ['low', 'high', 'max'])
  assert.deepEqual(buildChatBody({ baseUrl: MOONSHOT, model: 'kimi-k3', user: 'hi', reasoning: 'max' }), {
    model: 'kimi-k3',
    messages: [{ role: 'user', content: 'hi' }],
    reasoning_effort: 'max',
  })
  assert.deepEqual(buildChatBody({ baseUrl: MOONSHOT, model: 'kimi-k2.6', user: 'hi', reasoning: 'off' }), {
    model: 'kimi-k2.6',
    messages: [{ role: 'user', content: 'hi' }],
    thinking: { type: 'disabled' },
  })
  assert.equal(reasoningCapability(MOONSHOT, 'kimi-k2.7-code').status, 'unsupported')
  assert.equal(resolveReasoningSelection(MOONSHOT, 'kimi-k2.7-code', 'off').ok, false)

  assert.deepEqual(buildChatBody({ baseUrl: ZHIPU, model: 'glm-5.3', user: 'hi', reasoning: 'high' }), {
    model: 'glm-5.3',
    messages: [{ role: 'user', content: 'hi' }],
    thinking: { type: 'enabled' },
    reasoning_effort: 'high',
  })
  assert.deepEqual(buildChatBody({ baseUrl: ZHIPU, model: 'glm-5.2', user: 'hi', reasoning: 'off' }), {
    model: 'glm-5.2',
    messages: [{ role: 'user', content: 'hi' }],
    thinking: { type: 'disabled' },
  })
  assert.deepEqual(buildChatBody({ baseUrl: ZHIPU, model: 'glm-4.6', user: 'hi', reasoning: 'off' }), {
    model: 'glm-4.6',
    messages: [{ role: 'user', content: 'hi' }],
    thinking: { type: 'disabled' },
  })
  assert.equal(reasoningCapability(ZHIPU, 'glm-4.7').status, 'unsupported')
  assert.equal(resolveReasoningSelection(ZHIPU, 'glm-4.6', 'high').ok, false)

  assert.deepEqual(buildChatBody({ baseUrl: SILICONFLOW, model: 'deepseek-ai/DeepSeek-V4-Flash', user: 'hi', reasoning: 'max' }), {
    model: 'deepseek-ai/DeepSeek-V4-Flash',
    messages: [{ role: 'user', content: 'hi' }],
    enable_thinking: true,
    reasoning_effort: 'max',
  })
  assert.deepEqual(buildChatBody({ baseUrl: SILICONFLOW, model: 'deepseek-ai/DeepSeek-V4-Flash', user: 'hi', reasoning: 'off' }), {
    model: 'deepseek-ai/DeepSeek-V4-Flash',
    messages: [{ role: 'user', content: 'hi' }],
    enable_thinking: false,
  })
  assert.deepEqual(reasoningCapability(SILICONFLOW, 'Qwen/Qwen3-8B').options.map(o => o.id), ['high', 'max'])
})

test('OpenRouter：统一 reasoning.effort 且 exclude 思维链；未知模型标 unknown 但仍可显式选择', () => {
  const known = reasoningCapability(OPENROUTER, 'openai/gpt-5')
  assert.equal(known.status, 'supported')
  assert.deepEqual(known.params, ['reasoning'])
  assert.deepEqual(buildChatBody({ baseUrl: OPENROUTER, model: 'openai/gpt-5', user: 'hi', reasoning: 'medium' }), {
    model: 'openai/gpt-5',
    messages: [{ role: 'user', content: 'hi' }],
    reasoning: { effort: 'medium', exclude: true },
  })
  const unknown = reasoningCapability(OPENROUTER, 'mystery/model')
  assert.equal(unknown.status, 'unknown')
  assert.deepEqual(unknown.options.map(o => o.id), ['low', 'medium', 'high'])
  assert.deepEqual(buildChatBody({ baseUrl: OPENROUTER, model: 'mystery/model', user: 'hi', reasoning: 'low' }), {
    model: 'mystery/model',
    messages: [{ role: 'user', content: 'hi' }],
    reasoning: { effort: 'low', exclude: true },
  })
})

test('未知端点：诚实标 unknown，允许显式选 OpenAI 兼容 reasoning_effort；非法值一律拒绝', () => {
  const cap = reasoningCapability(LOCAL, 'qwen3:8b')
  assert.equal(cap.status, 'unknown')
  assert.equal(cap.provider, 'compatible')
  assert.deepEqual(cap.params, ['reasoning_effort'])
  assert.deepEqual(cap.options.map(o => o.id), ['low', 'medium', 'high'])
  assert.deepEqual(buildChatBody({ baseUrl: LOCAL, model: 'qwen3:8b', user: 'hi', reasoning: 'low' }), {
    model: 'qwen3:8b',
    messages: [{ role: 'user', content: 'hi' }],
    reasoning_effort: 'low',
  })

  for (const bad of ['ultra', 'off', 'HIGH', ' high', null, 1, {}, []]) {
    assert.deepEqual(resolveReasoningSelection(LOCAL, 'qwen3:8b', bad), { ok: false }, String(bad))
    assert.throws(() => buildChatBody({ baseUrl: LOCAL, model: 'qwen3:8b', user: 'hi', reasoning: bad as string }))
  }
  assert.deepEqual(resolveReasoningSelection(OPENAI, 'gpt-5', 'max'), { ok: false }, '未声明的档位不得偷换')
})

test('会话状态：切模型/端点清空选择，能力变化失效也退回默认，非法选择不改状态', () => {
  const start: ReasoningSessionState = { target: '', selected: '' }
  const openaiA = reasoningCapability(OPENAI, 'gpt-5')
  const s1 = reasoningSession(start, 'cfg-a:gpt-5', openaiA)
  assert.deepEqual(s1, { target: 'cfg-a:gpt-5', selected: '' })
  const s2 = selectReasoningOption(s1, 'high', openaiA)
  assert.deepEqual(s2, { target: 'cfg-a:gpt-5', selected: 'high' })
  assert.deepEqual(selectReasoningOption(s2, 'off', openaiA), s2, '不支持的关闭档不得写入')
  assert.deepEqual(selectReasoningOption(s2, 'bogus', openaiA), s2)
  assert.deepEqual(selectReasoningOption(s2, '', openaiA), { target: 'cfg-a:gpt-5', selected: '' })

  assert.deepEqual(reasoningSession(s2, 'cfg-a:gpt-5', openaiA), s2, '同目标保持选择')
  assert.deepEqual(reasoningSession(s2, 'cfg-a:gpt-4o', reasoningCapability(OPENAI, 'gpt-4o')), {
    target: 'cfg-a:gpt-4o', selected: '',
  }, '切模型重置')
  const changedCapability = reasoningCapability(ZHIPU, 'glm-4.6')
  assert.deepEqual(reasoningSession({ target: 'z', selected: 'low' }, 'z', changedCapability), {
    target: 'z', selected: '',
  }, '新能力无此档退回默认')
  assert.deepEqual(reasoningSession(s2, '', null), { target: '', selected: '' })
})

test('真实请求体：默认无扩展字段，选档按协议附加；非法档位零出站', async () => {
  const http = fakeTransport(() => jsonResponse({ choices: [{ message: { content: 'pong' } }] }))
  const d = deps(http.http)
  const plain = await chat(d, { configId: ID, baseUrl: DEEPSEEK, model: 'deepseek-flash', user: 'ping' })
  assert.deepEqual(plain, { ok: true, text: 'pong' })
  assert.equal(http.calls.length, 1)
  assert.deepEqual(sentBody(http.calls[0]!), {
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'ping' }],
  })

  const withReasoning = await chat(d, {
    configId: ID, baseUrl: DEEPSEEK, model: 'deepseek-flash', user: 'ping', reasoning: 'high',
  })
  assert.deepEqual(withReasoning, { ok: true, text: 'pong' })
  assert.equal(http.calls.length, 2)
  assert.deepEqual(sentBody(http.calls[1]!), {
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'ping' }],
    reasoning_effort: 'high',
  })

  const openRouter = await chat(d, {
    configId: ID, baseUrl: OPENROUTER, model: 'openai/gpt-5', user: 'ping', reasoning: 'medium',
  })
  assert.deepEqual(openRouter, { ok: true, text: 'pong' })
  assert.deepEqual(sentBody(http.calls[2]!), {
    model: 'openai/gpt-5',
    messages: [{ role: 'user', content: 'ping' }],
    reasoning: { effort: 'medium', exclude: true },
  })

  const before = http.calls.length
  assert.deepEqual(
    await chat(d, { configId: ID, baseUrl: OPENAI, model: 'gpt-5', user: 'ping', reasoning: 'ultra' }),
    { ok: false, reason: 'bad-args' },
  )
  assert.deepEqual(
    await chat(d, { configId: ID, baseUrl: OPENAI, model: 'gpt-4o', user: 'ping', reasoning: 'high' }),
    { ok: false, reason: 'bad-args' },
  )
  assert.deepEqual(
    await chat(d, { configId: ID, baseUrl: LOCAL, model: 'qwen3:8b', user: 'ping', reasoning: 3 as unknown as string }),
    { ok: false, reason: 'bad-args' },
  )
  assert.equal(http.calls.length, before, '非法/不支持档位不得发出任何请求')
})

test('服务拒绝：带思考参数遇 400/422 返回 reasoning-rejected，只发一次不静默重试', async () => {
  for (const status of [400, 422]) {
    const http = fakeTransport(() => jsonResponse({ error: { message: 'unknown reasoning_effort' } }, status))
    const result = await chat(deps(http.http), {
      configId: ID, baseUrl: OPENAI, model: 'gpt-5', user: 'hi', reasoning: 'high',
    })
    assert.deepEqual(result, { ok: false, reason: 'reasoning-rejected' })
    assert.equal(http.calls.length, 1, '只发一次，不自动退回默认重试')
  }

  const textHttp = fakeTransport(() => new Response('Unsupported parameter: reasoning_effort', { status: 400 }))
  const textResult = await chat(deps(textHttp.http), {
    configId: ID, baseUrl: OPENAI, model: 'gpt-5', user: 'hi', reasoning: 'high',
  })
  assert.deepEqual(textResult, {
    ok: false,
    reason: 'reasoning-rejected',
    detail: 'Unsupported parameter: reasoning_effort',
  })
  assert.equal(textHttp.calls.length, 1)

  const plainHttp = fakeTransport(() => jsonResponse({ error: 'bad' }, 400))
  const plain = await chat(deps(plainHttp.http), {
    configId: ID, baseUrl: OPENAI, model: 'gpt-5', user: 'hi',
  })
  assert.equal(plain.ok, false)
  assert.equal(plain.reason, 'bad-response', '未带思考参数的普通请求失败码保持不变')
  assert.equal(plainHttp.calls.length, 1)

  const authHttp = fakeTransport(() => jsonResponse({}, 401))
  const auth = await chat(deps(authHttp.http), {
    configId: ID, baseUrl: OPENAI, model: 'gpt-5', user: 'hi', reasoning: 'high',
  })
  assert.equal(auth.reason, 'auth', '鉴权失败不被误判成思考档被拒')
  assert.equal(authHttp.calls.length, 1)
})

test('不暴露思维链：只读 message.content；只有 reasoning_content 时按无法识别处理', async () => {
  assert.equal(readChatText({
    choices: [{ message: { content: null, reasoning_content: 'secret chain of thought' } }],
  }), null)
  assert.equal(readChatText({
    choices: [{ message: { reasoning: 'secret', content: 'final answer' } }],
  }), 'final answer')
  const http = fakeTransport(() => jsonResponse({
    choices: [{ message: { content: 'answer only', reasoning_content: 'hidden', reasoning: 'hidden' } }],
  }))
  const result = await chat(deps(http.http), {
    configId: ID, baseUrl: DEEPSEEK, model: 'deepseek-flash', user: 'hi', reasoning: 'high',
  })
  assert.deepEqual(result, { ok: true, text: 'answer only' })
  assert.equal(JSON.stringify(result).includes('hidden'), false)
})

test('CLI 后端思考能力：Codex/Claude/DSH 声明真实档位，OpenCode 按模型变体识别，HTTP 行为不变', () => {
  const codex = reasoningCapability('Codex CLI', 'default', 'codex')
  assert.equal(codex.status, 'supported')
  assert.equal(codex.provider, 'codex')
  assert.deepEqual(codex.params, ['model_reasoning_effort'])
  assert.deepEqual(codex.options.map(o => o.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(codex.options.find(o => o.id === 'high')!.fields, { model_reasoning_effort: 'high' })
  assert.equal(codex.options.some(o => o.id === 'off'), false, 'Codex 无 off 档，不伪造')

  const claude = reasoningCapability('Claude Code CLI', 'default', 'claude')
  assert.equal(claude.status, 'supported')
  assert.equal(claude.provider, 'claude')
  assert.deepEqual(claude.params, ['--effort'])
  assert.deepEqual(claude.options.map(o => o.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(claude.options.find(o => o.id === 'max')!.fields, { '--effort': 'max' })
  assert.equal(claude.options.some(o => o.id === 'off'), false, 'Claude 无 off 档，不伪造')

  const opencodeMissing = reasoningCapability('CLI', 'default', 'opencode')
  assert.equal(opencodeMissing.status, 'unknown')
  assert.equal(opencodeMissing.provider, 'opencode')
  assert.deepEqual(opencodeMissing.options, [], '未读到变体表时不伪造档位也不武断说不支持')
  assert.equal(reasoningCapability(OPENAI, 'gpt-5').provider, 'openai')
})

test('OpenCode：逐模型 variants 映射成档位；none→关闭、自定义变体保留原名、空表才 unsupported', () => {
  const levels = openCodeReasoningCapability(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(levels.status, 'supported')
  assert.equal(levels.provider, 'opencode')
  assert.deepEqual(levels.params, ['variant'])
  assert.deepEqual(levels.options.map(o => o.id), ['off', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(levels.options[0]!.fields, { variant: 'none' })
  assert.deepEqual(levels.options.find(o => o.id === 'high')!.fields, { variant: 'high' })

  const minimal = openCodeReasoningCapability(['minimal', 'high', 'default', 'bad variant', '#bad'])
  assert.equal(minimal.status, 'supported')
  assert.deepEqual(minimal.options.map(o => o.id), ['minimal', 'high'])

  const custom = openCodeReasoningCapability(['thinking', 'instant', 'thinking'])
  assert.equal(custom.status, 'supported')
  assert.deepEqual(custom.options.map(o => o.id), ['variant:thinking', 'variant:instant'])
  assert.deepEqual(custom.options[0]!.fields, { variant: 'thinking' })
  const choices = reasoningChoices({ capability: custom, selected: 'variant:instant' })
  assert.deepEqual(choices.map(c => c.label), ['默认', 'thinking', 'instant'])
  assert.equal(reasoningShortLabel({ capability: custom, selected: 'variant:thinking' }), 'thinking')
  assert.equal(reasoningShortLabel({ capability: custom, selected: '' }), t('ui.ai.reasoning.shortDefault'))

  assert.equal(openCodeReasoningCapability([]).status, 'unsupported')
  assert.deepEqual(openCodeReasoningCapability([]).options, [])
  assert.equal(openCodeReasoningCapability(['default']).status, 'unsupported')
  assert.equal(openCodeReasoningCapability(undefined).status, 'unknown')

  const viaAgent = reasoningCapability('', 'opencode-go/deepseek-v4.1-flash', 'opencode', ['none', 'low', 'high', 'max'])
  assert.equal(viaAgent.status, 'supported')
  assert.deepEqual(viaAgent.options.map(o => o.id), ['off', 'low', 'high', 'max'])
  assert.equal(reasoningCapability('', 'opencode/custom', 'opencode', ['thinking']).options[0]!.id, 'variant:thinking')
  assert.equal(reasoningCapability('', 'opencode/none', 'opencode', []).status, 'unsupported')
  assert.equal(reasoningCapability('', 'opencode/missing', 'opencode', undefined).status, 'unknown')

  assert.equal(openCodeVariantFromOptionId('off'), 'none')
  assert.equal(openCodeVariantFromOptionId('minimal'), 'minimal')
  assert.equal(openCodeVariantFromOptionId('high'), 'high')
  assert.equal(openCodeVariantFromOptionId('variant:thinking'), 'thinking')
  assert.equal(openCodeVariantFromOptionId('variant:bad#x'), null)
  assert.equal(openCodeVariantFromOptionId('ultra'), null)
  assert.equal(reasoningShortLabel({ capability: openCodeReasoningCapability(['none', 'high']), selected: 'off' }),
    t('ui.ai.reasoning.shortOff'))
})

test('CLI 思考档映射：Codex/Claude 增加 xhigh，DSH 通过补丁暴露 off/low/high/max', () => {
  const codex = reasoningCapability('Codex CLI', 'default', 'codex')
  assert.deepEqual(codex.options.map(o => o.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  const claude = reasoningCapability('Claude Code CLI', 'default', 'claude')
  assert.deepEqual(claude.options.map(o => o.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  const dsh = reasoningCapability('DeepSeek Harness CLI', 'default', 'deepseek-harness')
  assert.equal(dsh.status, 'supported')
  assert.equal(dsh.provider, 'deepseek-harness')
  assert.deepEqual(dsh.options.map(o => o.id), ['off', 'low', 'high', 'max'])
  assert.deepEqual(dsh.options.find(o => o.id === 'high')!.fields, { reasoningEffort: 'high' })
})

test('触发按钮思考短词：unsupported 留空隐藏，supported/unknown 保留默认与档位短词', () => {
  assert.equal(reasoningShortLabel({ capability: reasoningCapability(OPENAI, 'gpt-4o'), selected: '' }), '',
    'unsupported 不再显示「默认」，与选择器无可选档位一致')
  assert.equal(reasoningShortLabel({ capability: reasoningCapability(OPENAI, 'gpt-5'), selected: '' }),
    t('ui.ai.reasoning.shortDefault'))
  assert.equal(reasoningShortLabel({ capability: reasoningCapability(OPENAI, 'gpt-5'), selected: 'high' }),
    t('ui.ai.reasoning.high'))
  assert.equal(reasoningShortLabel({ capability: reasoningCapability(DEEPSEEK, 'deepseek-flash'), selected: 'off' }),
    t('ui.ai.reasoning.shortOff'))
  assert.equal(reasoningShortLabel({ capability: reasoningCapability(LOCAL, 'qwen3:8b'), selected: '' }),
    t('ui.ai.reasoning.shortDefault'), 'unknown 仍显示默认')
  assert.equal(reasoningShortLabel({ capability: reasoningCapability(LOCAL, 'qwen3:8b'), selected: 'high' }),
    t('ui.ai.reasoning.high'))
  assert.equal(reasoningShortLabel({ capability: null, selected: '' }), '')
})
