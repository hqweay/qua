import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { t } from '../src/core/infra/msg.ts'
import { AI_PROVIDER_PRESETS, providerConfigFromPreset, reasonText } from '../src/ui/settings/ai-providers.ts'

const read = (p: string): string => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

test('助手和设置按失败原因给出操作提示，断流、额度与停止不会误报配置错误', () => {
  assert.equal(reasonText('connection-interrupted'), t('ui.ai.errConnectionInterrupted'))
  assert.equal(reasonText('quota'), t('ui.ai.errQuota'))
  assert.equal(reasonText('cancelled'), t('ui.ai.errCancelled'))
  assert.equal(reasonText('no-config'), t('ui.ai.noConfig'))
  for (const reason of [undefined, '__proto__', 'toString', 'invalid']) {
    assert.equal(reasonText(reason), t('ui.ai.errBadResponse'))
  }
})

test('服务商目录实际导出 21 条官方端点、协议和分类，双语文案齐全', () => {
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')
  const expected = [
    ['openai', 'https://api.openai.com/v1', 'chat-completions', 'international'],
    ['openaiResponses', 'https://api.openai.com/v1', 'responses', 'international'],
    ['anthropic', 'https://api.anthropic.com', 'anthropic', 'international'],
    ['gemini', 'https://generativelanguage.googleapis.com/v1beta', 'gemini', 'international'],
    ['openrouter', 'https://openrouter.ai/api/v1', 'chat-completions', 'international'],
    ['xai', 'https://api.x.ai/v1', 'chat-completions', 'international'],
    ['groq', 'https://api.groq.com/openai/v1', 'chat-completions', 'international'],
    ['mistral', 'https://api.mistral.ai/v1', 'chat-completions', 'international'],
    ['minimax', 'https://api.minimax.io/v1', 'chat-completions', 'international'],
    ['zai', 'https://api.z.ai/api/paas/v4', 'chat-completions', 'international'],
    ['qwenIntl', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'chat-completions', 'international'],
    ['deepseek', 'https://api.deepseek.com', 'chat-completions', 'china'],
    ['moonshot', 'https://api.moonshot.cn/v1', 'chat-completions', 'china'],
    ['qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'chat-completions', 'china'],
    ['zhipu', 'https://open.bigmodel.cn/api/paas/v4', 'chat-completions', 'china'],
    ['siliconflow', 'https://api.siliconflow.cn/v1', 'chat-completions', 'china'],
    ['minimaxCn', 'https://api.minimax.cn/v1', 'chat-completions', 'china'],
    ['ark', 'https://ark.cn-beijing.volces.com/api/v3', 'chat-completions', 'china'],
    ['ollama', 'http://localhost:11434/v1', 'chat-completions', 'local'],
    ['lmstudio', 'http://localhost:1234/v1', 'chat-completions', 'local'],
    ['magpie', 'http://127.0.0.1:3425/v1', 'chat-completions', 'local'],
  ] as const
  assert.equal(AI_PROVIDER_PRESETS.length, expected.length)
  assert.equal(new Set(AI_PROVIDER_PRESETS.map((preset) => preset.id)).size, expected.length)
  for (const [id, baseUrl, protocol, category] of expected) {
    const preset = AI_PROVIDER_PRESETS.find((item) => item.id === id)
    assert.ok(preset, 'preset exists: ' + id)
    assert.deepEqual(preset, {
      id,
      labelId: 'ui.ai.preset.' + id,
      nameId: 'ui.ai.preset.' + id + 'Name',
      baseUrl,
      protocol,
      category,
    })
    for (const suffix of ['', 'Name']) {
      const key = 'ui.ai.preset.' + id + suffix
      assert.ok(zh.includes("'" + key + "':"), 'Chinese key: ' + key)
      assert.ok(en.includes("'" + key + "':"), 'English key: ' + key)
    }
    const config = providerConfigFromPreset('preset-test', preset)
    assert.equal(config.id, 'preset-test')
    assert.equal(config.name, t(preset.nameId))
    assert.equal(config.baseUrl, baseUrl)
    assert.equal(config.protocol, protocol)
    assert.equal(config.enabled, false)
    assert.deepEqual(config.models, [])
    assert.equal(config.defaultModel, '')
    assert.equal(Object.hasOwn(config, 'apiKey'), false)
  }
})

test('内联分组搜索跨服务商且协议切换使旧探测结果失效', () => {
  const providers = read('src/ui/settings/ai-providers.ts')
  assert.match(providers, /data-ai-preset-search/)
  assert.match(providers, /groups\.get\(preset\.category\)!\.items\.append\(button\)/)
  assert.match(providers, /search\.value\.trim\(\) !== ''[\s\S]*activeCategory = null/)
  assert.match(providers, /dataset\.aiPresetCategory = category/)
  assert.match(providers, /protocolButton\.dataset\.aiHttpProtocol = ''/)
  assert.match(providers, /onOpen: \(trigger\) => view\.deps\.openDirMenu/)
  assert.match(providers, /onPick: \(value\) =>/)
  assert.match(providers, /view\.bumpEndpointRevision\(cfgId\)/)
  assert.match(providers, /clearTestStatus\(\)[\s\S]*clearFetchStatus\(\)[\s\S]*setDirPickLabel\(protocolButton/)
  assert.doesNotMatch(providers, /document\.createElement\('select'\)/)
})

test('从预设添加只追加停用的新配置，不设置或重用其他配置的密钥', () => {
  const providers = read('src/ui/settings/ai-providers.ts')
  assert.match(providers, /export function providerConfigFromPreset\(id: string, preset: ProviderPreset\): AiConfig/)
  const addStart = providers.indexOf('private addPresetProvider(')
  const addEnd = providers.indexOf('private buildPresetCatalog()', addStart)
  const addMethod = providers.slice(addStart, addEnd)
  assert.match(addMethod, /configs: \[\.\.\.next\.configs, cfg\]/)
  assert.doesNotMatch(addMethod, /setSecret|apiKey|secret/i)
})
