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
import {
  aiConfigLabel,
  emptyAiConfig,
  isHttpUrl,
  normalizeAiPrefs,
  normalizeBaseUrl,
  resolveAiTarget,
  validateAiConfig,
  type AiConfig,
  type AiPrefs,
} from '../src/core/ai/config.ts'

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

test('显示名：没起名就显示端点（下拉里永远有东西可读）', () => {
  assert.equal(aiConfigLabel(cfg()), 'Main')
  assert.equal(aiConfigLabel(cfg({ name: '  ' })), 'https://api.example.test')
})
