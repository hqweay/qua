/**
 * AI 配置的纯判据：形状、校验、归一、按场景解析。
 *
 * 钉四件事：
 *   ① **一条配置 = 一个账户**（模型表在配置里，场景只是覆盖）；
 *   ② 校验只判「填得对不对」，不做连通性测试；
 *   ③ 归一认不出的项整条丢掉，不猜半个配置；
 *   ④ 场景解析的三条回落顺序固定（显式 → 第一条 → null）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  GLOBAL_SYSTEM_PROMPT_MAX_CHARS,
  aiConfigLabel,
  aiEndpointChangeBlocked,
  emptyAiConfig,
  isAiConfigEnabled,
  isAiHttpProtocol,
  isLoopbackHttpUrl,
  normalizeAiPrefs,
  normalizeBaseUrl,
  normalizeGlobalSystemPrompt,
  prependGlobalSystemPrompt,
  resolveAiTarget,
  sameHttpOrigin,
  validateAiConfig,
  type AiConfig,
  type AiPrefs,
} from '../src/core/ai/config.ts'
import { isHttpUrl, parseStrictHttpUrl } from '../src/core/infra/url.ts'

const ID_A = '0192a0b1c2d3e4f50617283940a5b6c7'
const ID_B = '0192a0b1c2d3e4f50617283940a5b6c8'

const cfg = (over: Partial<AiConfig> = {}): AiConfig => ({
  id: ID_A,
  name: 'Main',
  baseUrl: 'https://api.example.test',
  models: ['m1', 'm2'],
  defaultModel: 'm1',
  ...over,
})

test('端点归一：削尾斜杠；整段判据挡住宽容解析（空格会被 new URL 编码成 %20）', () => {
  assert.equal(normalizeBaseUrl('  https://a.test/  '), 'https://a.test')
  assert.equal(normalizeBaseUrl('https://a.test///'), 'https://a.test')
  assert.equal(isHttpUrl('https://a.test'), true)
  assert.equal(isHttpUrl('http://localhost:11434/v1'), true)
  assert.equal(isHttpUrl('https://a b'), false, '空格不许被编码成合法 URL')
  assert.equal(isHttpUrl('ftp://a.test'), false)
  assert.equal(isHttpUrl('a.test'), false)
})

test('HTTP 协议：只接受明确协议；归一保留显式值，缺省按 Chat Completions', () => {
  const protocols = ['chat-completions', 'responses', 'anthropic', 'gemini'] as const
  for (const protocol of protocols) assert.equal(isAiHttpProtocol(protocol), true)
  for (const invalid of ['openai', 'unknown', '', null, 1]) assert.equal(isAiHttpProtocol(invalid), false)

  const normalized = normalizeAiPrefs({
    configs: [
      { id: ID_A, name: 'Default', baseUrl: 'https://a.test', models: ['m1'], defaultModel: 'm1' },
      { id: ID_B, name: 'Responses', baseUrl: 'https://b.test', models: ['m2'], defaultModel: 'm2', protocol: 'responses' },
    ],
    authMode: 'ask',
  })
  assert.equal(normalized.configs[0]?.protocol, undefined, '旧 shape 保持缺省，调用时再解释为 chat-completions')
  assert.equal(Object.hasOwn(normalized.configs[0]!, 'protocol'), false)
  assert.equal(normalized.configs[1]?.protocol, 'responses')
  assert.deepEqual(normalizeAiPrefs({
    configs: [{ id: ID_A, name: 'Unknown', baseUrl: 'https://a.test', models: ['m1'], defaultModel: 'm1', protocol: 'vendor-guess' }],
    authMode: 'ask',
  }).configs, [], '未知显式协议整条配置拒绝，不能静默换协议')

  const legacy = normalizeAiPrefs({
    configs: [{ id: ID_A, name: 'Legacy', baseUrl: 'https://a.test', models: ['m1'], defaultModel: 'm1' }],
    authMode: 'ask',
  })
  const afterOrdinaryPreferenceChange = normalizeAiPrefs({ ...legacy, authMode: 'off' })
  assert.deepEqual(afterOrdinaryPreferenceChange, { ...legacy, authMode: 'off' }, '普通设置变化不应给旧配置追加 protocol')
})

test('HTTP 协议沿默认/配方目标配置保存；IPC probe/chat 拒绝未知显式协议', () => {
  const configA = cfg({ protocol: 'anthropic' })
  const configB = cfg({ id: ID_B, protocol: 'gemini' })
  const ai: AiPrefs = {
    configs: [configA, configB],
    defaultModel: { configId: ID_A },
    recipeModels: { r1: { configId: ID_B } },
    authMode: 'ask',
  }
  assert.equal(resolveAiTarget(ai)?.config.protocol, 'anthropic')
  assert.equal(resolveAiTarget(ai, 'r1')?.config.protocol, 'gemini')

  const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8')
  const rendererMain = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
  assert.match(main, /c\.protocol !== undefined && !isAiHttpProtocol\(c\.protocol\)/)
  assert.match(main, /r\.protocol !== undefined && !isAiHttpProtocol\(r\.protocol\)/)
  assert.match(main, /protocol: c\.protocol/)
  assert.match(main, /protocol: r\.protocol/)
  assert.match(rendererMain, /protocol: target\.config\.protocol \?\? 'chat-completions'/)
})

test('校验：必填逐项报；重名只判显示名，端点相同不算冲突', () => {
  const empty = validateAiConfig(emptyAiConfig(ID_A), [])
  const fields = empty.map((i) => i.field)
  assert.ok(fields.includes('baseUrl'))

  const ok = validateAiConfig(cfg(), [cfg()])
  assert.deepEqual(ok, [], '同一条配置自己不算重名')

  const dup = validateAiConfig(cfg({ id: ID_B }), [cfg()])
  assert.ok(dup.some((i) => i.field === 'name' && i.message === 'ui.ai.error.duplicate'))

  // 端点相同、名字不同 ⇒ 合法（正式环境与测试环境是常态）
  const sameUrl = validateAiConfig(cfg({ id: ID_B, name: 'Test' }), [cfg()])
  assert.deepEqual(sameUrl, [])
})

/**
 * **默认模型不是必填**（回归：它曾被判必填，于是「拉取模型」按钮第一道校验就返回，
 * 请求一次都没发出去，用户看到一颗没反应的按钮）。
 *
 * 判据：拉取模型要先能发请求，而新配置的默认模型必然是空的——把「还没有模型」
 * 判成「填错了」就是自己绊自己。「还没配」由 `resolveAiTarget` 返回 null 兜住。
 */
test('校验：默认模型留空不算填错（拉取模型要能先发请求）', () => {
  const issues = validateAiConfig(
    { id: ID_A, name: 'New', baseUrl: 'https://api.example.test', models: [], defaultModel: '' },
    [],
  )
  assert.deepEqual(issues, [])
  // 但它确实还不能用：解析给 null，调用点据此说「先去配一个模型」
  assert.equal(resolveAiTarget({ configs: [{ id: ID_A, name: '', baseUrl: 'https://a.test', models: [], defaultModel: '' }], authMode: 'ask' }), null)
})

test('校验：id 形状不对要报（钥匙串条目按它派生，坏 id 会写到错误的条目上）', () => {
  const issues = validateAiConfig({ ...cfg(), id: 'not-an-id' }, [])
  assert.ok(issues.some((i) => i.field === 'id' && i.message === 'ui.ai.error.badId'))
})

test('归一：坏项整条丢掉；模型表去重保序；默认模型不在表里也留着（手填合法）', () => {
  const ai = normalizeAiPrefs({
    configs: [
      cfg(),
      cfg({ id: ID_B, baseUrl: 'nope' }), // 端点坏 ⇒ 丢
      cfg({ id: 'bad' }), // id 坏 ⇒ 丢
      cfg({ id: ID_A, name: 'dupe' }), // 重复 id ⇒ 丢
      cfg({ id: '0192a0b1c2d3e4f50617283940a5b6c9', models: ['x', 'x', ' y '], defaultModel: 'hand-typed' }),
    ],
    defaultModel: { configId: ID_A, model: 'm2' },
    recipeModels: { 'custom/x': { configId: ID_B }, broken: { configId: '' } },
  })
  assert.equal(ai.configs.length, 2)
  assert.deepEqual(ai.configs[1]!.models, ['x', 'y'])
  assert.equal(ai.configs[1]!.defaultModel, 'hand-typed')
  assert.deepEqual(ai.defaultModel, { configId: ID_A, model: 'm2' })
  assert.deepEqual(ai.recipeModels, { 'custom/x': { configId: ID_B } }, 'configId 空 ⇒ 丢；悬空配方 id 解析时回默认')
})

test('归一：没有 defaultModel 时取模型表第一个；表也空就留空串', () => {
  const ai = normalizeAiPrefs({
    configs: [
      cfg({ defaultModel: '', models: ['first', 'second'] }),
      cfg({ id: ID_B, defaultModel: '', models: [] }),
    ],
  })
  assert.equal(ai.configs[0]!.defaultModel, 'first')
  assert.equal(ai.configs[1]!.defaultModel, '')
})

test('归一：认不出的整格 ⇒ 空（不抛）；授权档缺省 ask', () => {
  const empty = { configs: [], authMode: 'ask' as const }
  assert.deepEqual(normalizeAiPrefs(undefined), empty)
  assert.deepEqual(normalizeAiPrefs('nope'), empty)
  assert.deepEqual(normalizeAiPrefs({ configs: 'nope', defaultModel: 'bad', recipeModels: [] }), empty)
  assert.equal(normalizeAiPrefs({ authMode: 'off' }).authMode, 'off')
  assert.equal(normalizeAiPrefs({ authMode: 'silent' }).authMode, 'ask')
  const favorites = normalizeAiPrefs({
    configs: [],
    favoriteModels: [' 0192a0b1c2d3e4f50617283940a5b6c7:m1 ', '', 7, 'bad\nvalue', '0192a0b1c2d3e4f50617283940a5b6c7:m1'],
    recentModels: [' 0192a0b1c2d3e4f50617283940a5b6c7:m2 ', '', 7, 'bad\nvalue', '0192a0b1c2d3e4f50617283940a5b6c7:m2'],
  })
  assert.deepEqual(favorites.favoriteModels, ['0192a0b1c2d3e4f50617283940a5b6c7:m1'])
  assert.deepEqual(favorites.recentModels, ['0192a0b1c2d3e4f50617283940a5b6c7:m2'])
  const recentMany = Array.from({ length: 20 }, (_, i) => `cfg:m${i}`)
  assert.equal(normalizeAiPrefs({ configs: [], recentModels: recentMany }).recentModels?.length, 12)
})

test('全局系统提示词：清洗控制字符/换行/限长，旧配置缺省为空不写字段', () => {
  assert.equal(normalizeGlobalSystemPrompt(undefined), '')
  assert.equal(normalizeGlobalSystemPrompt(42), '')
  assert.equal(normalizeGlobalSystemPrompt('  \n\t '), '')
  assert.equal(
    normalizeGlobalSystemPrompt('\uFEFF  用中文回答\r\n\r\n\u0000\u0007先结论  \n'),
    '用中文回答\n\n先结论',
  )
  const long = 'a'.repeat(GLOBAL_SYSTEM_PROMPT_MAX_CHARS + 50)
  assert.equal(normalizeGlobalSystemPrompt(long).length, GLOBAL_SYSTEM_PROMPT_MAX_CHARS)
  assert.equal(normalizeAiPrefs({ configs: [], authMode: 'ask' }).globalSystemPrompt, undefined)
  const stored = normalizeAiPrefs({ configs: [], authMode: 'ask', globalSystemPrompt: '  用英文  ' })
  assert.equal(stored.globalSystemPrompt, '用英文')
  assert.equal('globalSystemPrompt' in normalizeAiPrefs({ configs: [], authMode: 'ask', globalSystemPrompt: ' \n ' }), false)
})

test('全局系统提示词注入：空值原样返回不加空行；非空时在最前并带安全边界，内置/技能在其后', () => {
  const base = 'BASE SYSTEM PROMPT'
  assert.equal(prependGlobalSystemPrompt(undefined, base), base)
  assert.equal(prependGlobalSystemPrompt('', base), base)
  assert.equal(prependGlobalSystemPrompt('  \n ', base), base)
  const composed = prependGlobalSystemPrompt('始终用中文回答\u0000', base)
  assert.ok(composed.startsWith('始终用中文回答'))
  assert.ok(composed.indexOf('始终用中文回答') < composed.indexOf('cannot override tool permissions'))
  assert.ok(composed.indexOf('cannot override tool permissions') < composed.indexOf(base))
  assert.ok(composed.endsWith(base))
  assert.ok(!composed.includes('\u0000'))
  const onlyGlobal = prependGlobalSystemPrompt('GLOBAL', '')
  assert.ok(onlyGlobal.startsWith('GLOBAL'))
  assert.match(onlyGlobal, /cannot override tool permissions/)
})

test('解析：配方覆盖 → 默认模型 → 第一条配置，顺序固定', () => {
  const ai: AiPrefs = { configs: [cfg(), cfg({ id: ID_B, name: 'B', defaultModel: 'b1' })], authMode: 'ask' }
  // 没挑 ⇒ 第一条
  assert.deepEqual(resolveAiTarget(ai), { config: ai.configs[0], model: 'm1' })
  // 默认模型挑第二条
  assert.deepEqual(
    resolveAiTarget({ ...ai, defaultModel: { configId: ID_B } }),
    { config: ai.configs[1], model: 'b1' },
  )
  // 默认模型覆盖模型
  assert.deepEqual(
    resolveAiTarget({ ...ai, defaultModel: { configId: ID_B, model: 'm2' } }),
    { config: ai.configs[1], model: 'm2' },
  )
  // 配方覆盖优先于默认
  assert.deepEqual(
    resolveAiTarget({ ...ai, defaultModel: { configId: ID_B }, recipeModels: { r1: { configId: ID_B, model: 'm3' } } }, 'r1'),
    { config: ai.configs[1], model: 'm3' },
  )
  // 悬空引用 ⇒ 回落第一条（删掉一条配置后剩下的直接接上，不是每份配方都报错）
  assert.deepEqual(
    resolveAiTarget({ ...ai, defaultModel: { configId: 'gone' } }),
    { config: ai.configs[0], model: 'm1' },
  )
  // 一条都没有
  assert.equal(resolveAiTarget({ configs: [], authMode: 'ask' }), null)
})

test('解析：模型全空 ⇒ null（发不出请求，不如当场说「还没配」）', () => {
  const ai: AiPrefs = { configs: [cfg({ models: [], defaultModel: '' })], authMode: 'ask' }
  assert.equal(resolveAiTarget(ai), null)
})

test('启用态：旧配置缺省启用；normalize 保留显式 boolean（尤其 false），坏值忽略', () => {
  assert.equal(isAiConfigEnabled({}), true)
  assert.equal(isAiConfigEnabled({ enabled: true }), true)
  assert.equal(isAiConfigEnabled({ enabled: false }), false)
  assert.equal(isAiConfigEnabled(emptyAiConfig(ID_A)), true)

  const ai = normalizeAiPrefs({
    configs: [
      cfg(),
      cfg({ id: ID_B, enabled: false }),
      cfg({ id: '0192a0b1c2d3e4f50617283940a5b6c9', enabled: true }),
      cfg({ id: '0192a0b1c2d3e4f50617283940a5b6ca', enabled: 'false' }),
    ],
  })
  assert.equal(ai.configs.length, 4)
  assert.equal('enabled' in ai.configs[0]!, false, '缺省不补字段')
  assert.equal(ai.configs[1]!.enabled, false, '显式 false 必须保留')
  assert.equal(ai.configs[2]!.enabled, true)
  assert.equal('enabled' in ai.configs[3]!, false, '非 boolean 不认')
})

test('解析：自动选择跳过停用配置，取第一条启用配置；全停用 ⇒ null', () => {
  const disabled = cfg({ id: ID_A, enabled: false })
  const enabled = cfg({ id: ID_B, name: 'B', defaultModel: 'b1' })
  assert.deepEqual(resolveAiTarget({ configs: [disabled, enabled], authMode: 'ask' }), {
    config: enabled,
    model: 'b1',
  })
  assert.equal(resolveAiTarget({ configs: [disabled], authMode: 'ask' }), null)
  // 悬空引用按没挑处理 ⇒ 也只落到第一条启用配置
  assert.deepEqual(
    resolveAiTarget({ configs: [disabled, enabled], defaultModel: { configId: 'gone' }, authMode: 'ask' }),
    { config: enabled, model: 'b1' },
  )
})

test('解析：显式选中已停用配置 ⇒ null，不悄悄换到其它启用配置（默认与配方覆盖同判）', () => {
  const disabled = cfg({ id: ID_A, enabled: false })
  const enabled = cfg({ id: ID_B, name: 'B', defaultModel: 'b1' })
  const ai: AiPrefs = { configs: [disabled, enabled], authMode: 'ask' }

  assert.equal(resolveAiTarget({ ...ai, defaultModel: { configId: ID_A } }), null)
  assert.equal(resolveAiTarget({ ...ai, defaultModel: { configId: ID_A, model: 'm2' } }), null)
  assert.equal(resolveAiTarget({ ...ai, recipeModels: { r1: { configId: ID_A } } }, 'r1'), null)
  // 配方覆盖显式选中停用 ⇒ 不回落默认；覆盖悬空 ⇒ 才回默认
  assert.equal(resolveAiTarget({ ...ai, defaultModel: { configId: ID_B }, recipeModels: { r1: { configId: ID_A } } }, 'r1'), null)
  assert.deepEqual(
    resolveAiTarget({ ...ai, defaultModel: { configId: ID_B }, recipeModels: { r1: { configId: 'gone' } } }, 'r1'),
    { config: enabled, model: 'b1' },
  )
})

test('显示名：没起名就显示端点（下拉里永远有东西可读）', () => {
  assert.equal(aiConfigLabel(cfg()), 'Main')
  assert.equal(aiConfigLabel(cfg({ name: '  ' })), 'https://api.example.test')
})

test('地址校验：拒绝 userinfo、query、fragment，预置与归一同样识别', () => {
  for (const bad of [
    'https://user:pass@a.test/v1',
    'https://user@a.test',
    'http://@a.test',
    'https://a.test?x=1',
    'https://a.test?',
    'https://a.test#frag',
    'https://a.test/#',
    'https://a.test/path?x=1',
    'https://a.test\\@evil.test',
    'https://a.test:',
  ]) {
    assert.equal(isHttpUrl(bad), false, `${bad} 必须被拒`)
    assert.equal(parseStrictHttpUrl(bad), null, `${bad} 严格解析必须失败`)
    assert.ok(
      validateAiConfig(cfg({ baseUrl: bad }), []).some((i) => i.field === 'baseUrl' && i.message === 'ui.ai.error.badUrl'),
      `${bad} 校验要给 badUrl`,
    )
  }
  assert.equal(isHttpUrl('https://api.example.test/v1'), true)
  assert.equal(isHttpUrl('http://[::1]:11434/v1'), true)
  assert.equal(
    normalizeAiPrefs({ configs: [cfg({ baseUrl: 'https://a.test/?token=x' })] }).configs.length,
    0,
    '带 query 的旧配置归一也要丢掉',
  )
})

test('同源判定：协议/主机/端口变化算跨源；路径与尾斜杠不算', () => {
  assert.equal(sameHttpOrigin('https://api.example.test/v1', 'https://api.example.test/v2'), true)
  assert.equal(sameHttpOrigin('https://api.example.test/', 'https://api.example.test:443'), true)
  assert.equal(sameHttpOrigin('https://API.example.test/v1', 'https://api.example.test/v1/'), true)
  assert.equal(sameHttpOrigin('https://api.example.test', 'http://api.example.test'), false)
  assert.equal(sameHttpOrigin('https://api.example.test', 'https://api.example.test:8443'), false)
  assert.equal(sameHttpOrigin('https://api.example.test', 'https://other.example.test'), false)
  assert.equal(sameHttpOrigin('https://api.example.test', 'not-a-url'), false)
})

test('换址守卫：旧配置有密钥或状态未知时跨源只作草稿；同名/同源路径/无密钥/空白新配置不受阻', () => {
  const saved = 'https://api.example.test/v1'
  assert.equal(aiEndpointChangeBlocked(saved, 'https://other.test/v1', 'set'), true)
  assert.equal(aiEndpointChangeBlocked(saved, 'http://api.example.test/v1', 'set'), true)
  assert.equal(aiEndpointChangeBlocked(saved, 'https://api.example.test:9443/v1', 'set'), true)
  assert.equal(aiEndpointChangeBlocked(saved, 'https://api.example.test/v2', 'set'), false, '同源路径可改')
  assert.equal(aiEndpointChangeBlocked(saved, 'https://api.example.test/v1/', 'set'), false, '尾斜杠不算跨源')
  assert.equal(aiEndpointChangeBlocked(saved, 'https://other.test/v1', 'unknown'), true, '状态未知不能当没密钥')
  assert.equal(aiEndpointChangeBlocked(saved, 'https://other.test/v1', 'missing'), false, '确认清除密钥后放行')
  assert.equal(aiEndpointChangeBlocked('', 'https://other.test/v1', 'unknown'), false, '空白新配置初次填写顺畅')
  assert.equal(aiEndpointChangeBlocked('', 'https://other.test/v1', 'set'), false, '新配置自己的密钥随首次保存')
  assert.equal(aiEndpointChangeBlocked(saved, '', 'set'), false, '清空地址交给必填校验')
  assert.equal(aiEndpointChangeBlocked(saved, 'not-a-url', 'set'), false, '坏地址交给 badUrl 校验')
})

test('回环判定：只认严格 http(s) 的 localhost、127.0.0.1、[::1]', () => {
  for (const ok of [
    'http://localhost:11434/v1',
    'http://127.0.0.1:11434/v1',
    'http://[::1]:11434/v1',
    'https://localhost/v1',
    'http://LOCALHOST:8080',
  ]) {
    assert.equal(isLoopbackHttpUrl(ok), true, `${ok} 应识别为回环`)
  }
  for (const bad of [
    'https://api.example.test/v1',
    'http://localhost.evil.test/v1',
    'http://evil.test/localhost',
    'http://localhost@evil.test/v1',
    'http://user:pass@localhost:11434/v1',
    'http://127.0.0.2:11434/v1',
    'http://0.0.0.0:11434/v1',
    'http://127.1:11434/v1',
    'http://2130706433:11434/v1',
    'http://[::ffff:127.0.0.1]:11434/v1',
    'http://localhost:11434/v1?x=1',
    'http://localhost:11434/v1#frag',
    'ftp://localhost/v1',
    'ws://localhost:11434',
    'localhost:11434',
  ]) {
    assert.equal(isLoopbackHttpUrl(bad), false, `${bad} 不许当回环省略密钥`)
  }
})
