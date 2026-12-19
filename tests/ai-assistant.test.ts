import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSISTANT_MAX_QUOTE, assistantConfigs, assistantDefaultTarget, assistantInput, assistantKind,
  assistantMaterialKey, assistantModelChoices, assistantModelValue, assistantPreviousRound, assistantRefs,
  assistantResolveTarget, assistantSelectedValue, assistantSourceIssue, assistantTargetKey, parseAssistant,
  parseAssistantModelValue, type AssistantPrompt, type AssistantRound,
} from '../src/core/ai/assistant.ts'
import { BatchIssue } from '../src/core/ai/batch.ts'
import type { AiConfig, AiPrefs, AiTarget } from '../src/core/ai/config.ts'
import { mkBlock } from '../src/core/model/model.ts'
import type { KbClient } from '../src/core/kb/types.ts'

const ID_A = '0192a0b1c2d3e4f50617283940a5b6c7'
const ID_B = '0192a0b1c2d3e4f50617283940a5b6c8'
const ID_C = '0192a0b1c2d3e4f50617283940a5b6c9'

const cfg = (over: Partial<AiConfig> = {}): AiConfig => ({
  id: ID_A,
  name: 'Main',
  baseUrl: 'https://api.example.test',
  models: ['m1', 'm2'],
  defaultModel: 'm1',
  ...over,
})

function sampleAi(): AiPrefs {
  return {
    configs: [
      cfg({ enabled: true }),
      cfg({ id: ID_B, name: 'Off', baseUrl: 'https://off.example.test', models: ['off1'], defaultModel: 'off1', enabled: false }),
      cfg({ id: ID_C, name: '', baseUrl: 'https://c.example.test', models: ['c1', 'c1', 'c2'], defaultModel: '' }),
    ],
    defaultModel: { configId: ID_B, model: 'off1' },
    recipeModels: { 'builtin/organize': { configId: ID_A, model: 'm2' } },
    authMode: 'ask',
  }
}

test('模型候选只用启用配置，默认模型与可选模型按稳定 configId+model 去重保序', () => {
  const ai = sampleAi()
  assert.deepEqual(assistantConfigs(ai).map(c => c.id), [ID_A, ID_C])
  const choices = assistantModelChoices({
    ...ai,
    recipeModels: undefined,
    configs: [
      cfg({ models: ['m2', 'm1'], defaultModel: 'm1' }),
      cfg({ id: ID_B, models: ['b1'], defaultModel: '', enabled: false }),
      cfg({ id: ID_C, name: '', baseUrl: 'https://c.example.test', models: ['c2', 'c1'], defaultModel: 'c0' }),
    ],
  })
  assert.deepEqual(choices.map(c => c.value), [
    assistantModelValue(ID_A, 'm1'), assistantModelValue(ID_A, 'm2'),
    assistantModelValue(ID_C, 'c0'), assistantModelValue(ID_C, 'c2'), assistantModelValue(ID_C, 'c1'),
  ])
  assert.ok(choices.every(c => !c.value.startsWith(ID_B)))
  assert.deepEqual(parseAssistantModelValue(assistantModelValue(ID_A, 'm1:variant')), {
    configId: ID_A, model: 'm1:variant',
  })
  assert.equal(parseAssistantModelValue('nope'), null)
})

test('默认目标沿用 resolveAiTarget，会话选择失效时禁发且不静默回落，也不改 prefs', () => {
  const ai = sampleAi()
  const snapshot = JSON.stringify(ai)
  const fallback: AiPrefs = { ...ai, recipeModels: undefined }
  assert.deepEqual(assistantDefaultTarget(fallback), { config: fallback.configs[0], model: 'm1' })
  assert.equal(assistantSelectedValue(fallback, undefined), assistantModelValue(ID_A, 'm1'))
  assert.deepEqual(assistantResolveTarget(ai, undefined), { config: ai.configs[0], model: 'm2' })
  assert.equal(assistantSelectedValue(ai, undefined), assistantModelValue(ID_A, 'm2'))

  const picked = assistantModelValue(ID_A, 'm1')
  assert.deepEqual(assistantResolveTarget(ai, picked), { config: ai.configs[0], model: 'm1' })
  assert.equal(assistantSelectedValue(ai, picked), picked)

  for (const invalid of [
    assistantModelValue(ID_B, 'off1'),
    assistantModelValue(ID_A, 'gone'),
    assistantModelValue('missing', 'm1'),
    'https://evil.example.test',
    'nope',
  ]) {
    assert.equal(assistantResolveTarget(ai, invalid), null, invalid)
    assert.equal(assistantSelectedValue(ai, invalid), invalid)
  }
  assert.equal(JSON.stringify(ai), snapshot)
})

test('引用编号按完整材料顺序稳定，省略中间材料不会重排后文编号', () => {
  const refs = assistantRefs([
    { id: 'b1', via: [] as string[] },
    { id: 'b2', via: ['mirror'] },
    { id: 'b3', via: [] as string[] },
  ])
  assert.deepEqual(refs.map(s => [s.id, s.ref]), [['b1', '1'], ['b2', '2'], ['b3', '3']])
  assert.deepEqual(refs.filter(s => s.id !== 'b2').map(s => [s.id, s.ref]), [['b1', '1'], ['b3', '3']])
})

test('问答输入只含问题、稳定引用编号与必要正文，并受 30 块、800 字、500 字与 64 KiB 上限约束', () => {
  const input = assistantInput([
    { ref: '1', id: 'block-one', text: '镜头 5，长 2.5 秒' },
    { ref: '3', id: 'block-three', text: '补拍已完成' },
  ], '  哪些镜头已完成？  ')
  assert.equal(input.question, '哪些镜头已完成？')
  const user = JSON.parse(input.prompt.user) as { question: string; sources: { ref: string; text: string }[]; previous?: unknown }
  assert.deepEqual(user, {
    question: '哪些镜头已完成？',
    sources: [
      { ref: '1', text: '镜头 5，长 2.5 秒' },
      { ref: '3', text: '补拍已完成' },
    ],
  })
  assert.ok(!input.prompt.user.includes('block-one'))
  assert.ok(!input.prompt.user.includes('block-three'))
  assert.match(input.prompt.system, /JSON only/)
  assert.match(input.prompt.system, /do not use tools/i)

  const withPrev = assistantInput([{ ref: '1', id: 'b1', text: 'a' }], '继续', {
    question: '上一问', answer: '上一答',
  })
  assert.deepEqual((JSON.parse(withPrev.prompt.user) as { previous: unknown }).previous, {
    question: '上一问', answer: '上一答',
  })

  assert.throws(() => assistantInput([], '问题'), (e: unknown) => e instanceof BatchIssue && e.code === 'limit')
  assert.equal(assistantInput(
    Array.from({ length: 30 }, (_, i) => ({ ref: String(i + 1), id: 'b' + i, text: 'x' })), '问题',
  ).sources.length, 30)
  assert.throws(() => assistantInput(
    Array.from({ length: 31 }, (_, i) => ({ ref: String(i + 1), id: 'b' + i, text: 'x' })), '问题',
  ), (e: unknown) => e instanceof BatchIssue && e.code === 'limit')
  assert.throws(() => assistantInput([{ ref: '1', id: 'b1', text: 'x'.repeat(801) }], '问题'),
    (e: unknown) => e instanceof BatchIssue && e.code === 'limit')
  assert.throws(() => assistantInput([{ ref: '1', id: 'b1', text: 'x' }], '问'.repeat(501)),
    (e: unknown) => e instanceof BatchIssue && e.code === 'limit')
  assert.throws(() => assistantInput([{ ref: '1', id: 'b1', text: 'x' }], '继续', {
    question: '上一问', answer: 'x'.repeat(65536),
  }), (e: unknown) => e instanceof BatchIssue && e.code === 'limit')
  assert.throws(() => assistantInput([{ ref: '1', id: 'b1', text: 'x' }, { ref: '1', id: 'b2', text: 'y' }], '问题'),
    (e: unknown) => e instanceof BatchIssue && e.code === 'invalid')
  assert.throws(() => assistantInput([{ ref: '1', id: 'b1', text: 'x' }], '   '),
    (e: unknown) => e instanceof BatchIssue && e.code === 'invalid')
  assert.equal(assistantKind('挂 #镜头 补状态'), 'batch')
  assert.equal(assistantKind('挂 ＃镜头 补状态'), 'batch')
  assert.equal(assistantKind('哪些镜头已完成？'), 'qa')
})

test('默认只读，仅带 #/＃ 标签并有明确挂标签或补字段动作才走批改', () => {
  for (const question of [
    '挂 #镜头，按正文补状态和时长',
    '统一挂上 ＃镜头',
    '给这些块加上 #镜头',
    '按正文补 #镜头 的状态',
    '#镜头 补时长',
    'Add #Shot and fill status and duration from the notes',
  ]) assert.equal(assistantKind(question), 'batch', question)

  for (const question of [
    '#镜头 里哪些还没完成？',
    '如何给笔记挂 #镜头？',
    '不要挂 #镜头，只总结',
    '不要在这些块挂 #镜头，只总结',
    'C# 怎么用',
    '在 C# 里加 #region',
    '哪些块挂了 #镜头',
    '标签 #镜头 的说明',
    '看看 #镜头 的内容',
    '不要补 #镜头 的字段',
    'How do I add #Shot?',
    '总结这些笔记，标出出处',
  ]) assert.equal(assistantKind(question), 'qa', question)
})

test('回答只保留来自所发引用且短摘录确属原文的引用，无有效证据明确 found=false', () => {
  const input = assistantInput([
    { ref: '1', id: 'b1', text: '镜头 5，长 2.5 秒。补拍已完成。' },
    { ref: '2', id: 'b2', text: '今日不补拍。' },
  ], '哪些完成？')
  const ok = parseAssistant(input, JSON.stringify({
    answer: '镜头 5 已完成，时长 2.5 秒。',
    citations: [
      { ref: '1', quote: '2.5 秒' },
      { ref: '1', quote: '已完成' },
      { ref: '2', quote: '已完成' },
      { ref: '3', quote: '2.5 秒' },
      { ref: 'https://evil.example.test', quote: '已完成' },
      { ref: '1', quote: '2.5 秒' },
      { ref: '1', quote: 'x'.repeat(ASSISTANT_MAX_QUOTE + 1) },
    ],
  }))
  assert.equal(ok.found, true)
  assert.equal(ok.answer, '镜头 5 已完成，时长 2.5 秒。')
  assert.deepEqual(ok.sources, [
    { id: 'b1', text: '2.5 秒' },
    { id: 'b1', text: '已完成' },
  ])
  assert.deepEqual(ok.citations.map(c => [c.id, c.ref, c.quote]), [
    ['b1', '1', '2.5 秒'], ['b1', '1', '已完成'],
  ])

  const none = parseAssistant(input, JSON.stringify({
    answer: '答案是 2.5 秒', citations: [{ ref: '2', quote: '已完成' }],
  }))
  assert.deepEqual(none, { answer: '', citations: [], sources: [], found: false })
  const empty = parseAssistant(input, JSON.stringify({ answer: '没找到证据', citations: [] }))
  assert.equal(empty.found, false)

  for (const raw of [
    '{',
    JSON.stringify({ answer: 'x' }),
    JSON.stringify({ answer: 1, citations: [] }),
    JSON.stringify({ answer: '', citations: [{ ref: '1', quote: '2.5 秒' }] }),
  ]) {
    assert.throws(() => parseAssistant(input, raw), (e: unknown) => e instanceof BatchIssue && e.code === 'invalid')
  }
})

test('续问最多携带一轮，且仅同接收方与同材料（含正文）才带上一轮问答', () => {
  const ai = sampleAi()
  const target = assistantResolveTarget(ai, undefined)!
  const otherModel: AiTarget = { config: target.config, model: 'm1' }
  const otherHost: AiTarget = { config: { ...target.config, baseUrl: 'https://other.example.test' }, model: target.model }
  const material = [{ id: 'b1', text: '原文一' }, { id: 'b2', text: '原文二' }]
  const round: AssistantRound = {
    question: '问题一',
    answer: '回答一',
    target: assistantTargetKey(target),
    material: assistantMaterialKey(material),
  }
  assert.deepEqual(assistantPreviousRound(round, target, material), { question: '问题一', answer: '回答一' })
  assert.equal(assistantPreviousRound(round, otherModel, material), undefined)
  assert.equal(assistantPreviousRound(round, otherHost, material), undefined)
  assert.equal(assistantPreviousRound(round, target, [{ id: 'b1', text: '原文一' }]), undefined)
  assert.equal(assistantPreviousRound(round, target, [{ id: 'b1', text: '原文一改' }, { id: 'b2', text: '原文二' }]), undefined)
  assert.equal(assistantPreviousRound(round, target, [...material, { id: 'b3', text: '新加' }]), undefined)
  assert.equal(assistantPreviousRound(undefined, target, material), undefined)

  const input = assistantInput(
    [{ ref: '1', id: 'b1', text: '原文一' }, { ref: '2', id: 'b2', text: '原文二' }],
    '继续问',
    assistantPreviousRound(round, target, material),
  )
  const user = JSON.parse(input.prompt.user) as { previous?: { question: string; answer: string } }
  assert.deepEqual(user.previous, { question: '问题一', answer: '回答一' })
})

test('来源、页面归属与镜像仍指向校验', () => {
  const page = mkBlock('页面')
  const child = mkBlock('正文')
  const other = mkBlock('别处')
  const mirror = mkBlock('', { props: { _embed: { block: child.id, view: '' } } })
  const map = new Map([page, child, other, mirror].map(b => [b.id, b]))
  const kb = {
    get: (id: string) => map.get(id),
    parentOf: (id: string) => id === child.id ? page : undefined,
  } as unknown as Pick<KbClient, 'get' | 'parentOf'>
  assert.equal(assistantSourceIssue(kb, { id: child.id, via: [] }, page.id), null)
  assert.equal(assistantSourceIssue(kb, { id: child.id, via: [] }, other.id), 'scope')
  assert.equal(assistantSourceIssue(kb, { id: child.id, via: [mirror.id] }, page.id), null)
  assert.equal(assistantSourceIssue(kb, { id: missingId(), via: [] }, page.id), 'scope')
})

function missingId(): string {
  return '00000000000000000000000000000000'
}

test('测试输入 prompt 类型闭合（占位确保类型导出可用）', () => {
  const prompt: AssistantPrompt = assistantInput([{ ref: '1', id: 'b1', text: 'x' }], '问题')
  assert.ok(prompt.sources.length === 1)
})
