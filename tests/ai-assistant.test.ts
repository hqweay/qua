import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSISTANT_CHAT_HISTORY_MAX, ASSISTANT_CHAT_MAX_BYTES, ASSISTANT_MAX_QUOTE, assistantChatInput,
  assistantCitationLocatable, assistantConfigs, assistantDefaultTarget, assistantInput, assistantIntent,
  assistantKind, assistantLocateAllowed, assistantMaterialKey,
  assistantModelChoices, assistantModelValue, assistantPreviousRound, assistantRefs, assistantResolveTarget,
  assistantSelectedValue, assistantSourceIssue, assistantTargetKey, noteRecentModel, parseAssistant, parseAssistantChat,
  parseAssistantModelValue, toggleFavoriteModel, withRecentModel, type AssistantPrompt, type AssistantRound,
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
  assert.equal(choices[0]!.providerKey, ID_A)
  assert.equal(choices[0]!.providerName, 'Main')
  assert.equal(choices[0]!.modelName, 'm1')
  assert.deepEqual(parseAssistantModelValue(assistantModelValue(ID_A, 'm1:variant')), {
    configId: ID_A, model: 'm1:variant',
  })
  assert.equal(parseAssistantModelValue('nope'), null)
})

test('CLI 模型选择带 provider/subProvider 元数据，收藏 toggle 保序且移除', () => {
  const ai: AiPrefs = {
    configs: [{
      id: ID_A,
      name: 'OpenCode',
      baseUrl: 'OpenCode CLI',
      models: ['9Router/ag/claude-opus-4-6-thinking', 'anthropic/claude-sonnet-5'],
      defaultModel: '9Router/ag/claude-opus-4-6-thinking',
      agent: 'opencode',
    }],
    authMode: 'ask',
  }
  const choices = assistantModelChoices(ai)
  assert.equal(choices[0]!.agent, 'opencode')
  assert.equal(choices[0]!.providerKey, ID_A)
  assert.equal(choices[0]!.providerName, 'OpenCode')
  assert.equal(choices[0]!.subProvider, '9Router')
  assert.equal(choices[0]!.modelName, 'ag/claude-opus-4-6-thinking')
  const value = choices[0]!.value
  const added = toggleFavoriteModel([], value)
  assert.deepEqual(added, [value])
  assert.deepEqual(toggleFavoriteModel(added, value), [])
})

test('默认目标沿用 resolveAiTarget，会话选择失效时禁发且不静默回落，也不改 prefs', () => {
  const ai = sampleAi()
  const snapshot = JSON.stringify(ai)
  const fallback: AiPrefs = { ...ai, defaultModel: undefined, recipeModels: undefined }
  assert.deepEqual(assistantDefaultTarget(fallback), { config: fallback.configs[0], model: 'm1' })
  assert.equal(assistantSelectedValue(fallback, undefined), assistantModelValue(ID_A, 'm1'))
  assert.equal(assistantResolveTarget(ai, undefined), null, '选中的默认模型已停用，不能改发给配方的模型')
  assert.equal(assistantSelectedValue(ai, undefined), '')
  assert.deepEqual(assistantResolveTarget(ai, undefined, 'builtin/organize'), { config: ai.configs[0], model: 'm2' })
  assert.equal(assistantSelectedValue(ai, undefined, 'builtin/organize'), assistantModelValue(ID_A, 'm2'))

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

test('改配方的覆盖模型不改变普通聊天与其他配方，失效覆盖也不会把内容交给别的服务', () => {
  const ai: AiPrefs = { ...sampleAi(), defaultModel: { configId: ID_C, model: 'c2' } }
  assert.equal(assistantDefaultTarget(ai)?.model, 'c2')
  assert.equal(assistantDefaultTarget(ai, 'builtin/organize')?.model, 'm2')
  assert.equal(assistantDefaultTarget(ai, 'builtin/other')?.model, 'c2')
  for (const configId of [ID_B, 'removed']) {
    assert.equal(assistantDefaultTarget({ ...ai, recipeModels: { test: { configId } } }, 'test'), null)
  }
})

test('收藏/最近使用：稳定 configId:model 值去重保序；最近使用最新在前且有界', () => {
  const ai: AiPrefs = { configs: [], authMode: 'ask' }
  const id = '0192a0b1c2d3e4f50617283940a5b6c7:m1'
  assert.deepEqual(toggleFavoriteModel(undefined, id), [id])
  assert.deepEqual(toggleFavoriteModel([id], id), [])
  assert.deepEqual(toggleFavoriteModel([id], ''), [id])

  const first = withRecentModel(ai, 'a:m1')
  assert.deepEqual(first.recentModels, ['a:m1'])
  assert.equal(withRecentModel(first, 'a:m1'), first, '同值不产生新对象')
  const second = withRecentModel(first, 'b:m2')
  assert.deepEqual(second.recentModels, ['b:m2', 'a:m1'])
  const again = withRecentModel(second, 'a:m1')
  assert.deepEqual(again.recentModels, ['a:m1', 'b:m2'])
  let many: AiPrefs = { configs: [], authMode: 'ask' }
  for (let i = 0; i < 15; i++) many = withRecentModel(many, `p:m${i}`)
  assert.equal(many.recentModels?.length, 12)
  assert.deepEqual(many.recentModels?.slice(0, 3), ['p:m14', 'p:m13', 'p:m12'])
  assert.deepEqual(noteRecentModel(undefined, ''), [])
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

test('自然语言编辑请求识别为可执行编辑；带正文纯问答仍留问答路由', () => {
  const exact = '给我的页面 @暗黑灯火 添加 番剧标签 并填入番剧标签的标签属性'
  assert.equal(assistantIntent(exact), 'edit')
  assert.equal(assistantKind(exact), 'batch')
  assert.equal(assistantIntent('给页面 @暗黑灯火 添加 #番剧 标签并填写番剧标签的属性'), 'batch')
  assert.equal(assistantIntent('给 @暗黑灯火 加上 #番剧 标签'), 'batch')
  assert.equal(assistantIntent('请给这个块添加标签 #番剧'), 'edit')
  assert.equal(assistantIntent('帮我给暗黑灯火页添加番剧标签并填写标签属性'), 'edit')
  assert.equal(assistantIntent('Add the 番剧 tag to @page and fill its fields'), 'edit')
  for (const question of [
    '这些笔记说了什么？',
    '总结这些笔记，标出出处',
    '不要给页面 @暗黑灯火 添加标签',
    '如何给页面添加标签？',
    '这个标签是什么意思？',
    'How do I add a tag?',
    '@雷神 ML9 mini 8K 竞技版 @酷冷至尊 MM712 对比一下这两者的区别，不需要生成块，只需要在对话里面总结一下即可。尤其是微动和电池的电量，还有一些模具的材质，其他就不需要了。哦，对了，还有一点，我希望它的后顶够高。你看哪个比较高一点？',
  ]) assert.equal(assistantIntent(question), 'qa', question)
})

test('编辑工具提示要求先读 schema/read、一次批量写并如实汇报，且禁网页/绕过工具；纯问答允许通用知识且只把可核对引文当作出处', () => {
  const references = [{ id: 'p1', kind: 'page' as const, name: '暗黑灯火' }]
  const question = '给我的页面 @暗黑灯火 添加 番剧标签 并填入番剧标签的标签属性'
  const scopes = [
    [{ scope: 'read', edit: true } as const, /read-only/i],
    [{ scope: 'write', edit: true, proposal: true } as const, /requires user approval/i],
    [{ scope: 'write', edit: true } as const, /Full access/i],
  ] as const
  for (const [tools, permission] of scopes) {
    const chat = assistantChatInput(question, [], { references, tools })
    const system = chat.prompt.system
    for (const tool of ['qua_get_block', 'qua_update_block', 'qua_insert_markdown', 'qua_ask_user']) {
      assert.match(system, new RegExp(tool))
    }
    assert.doesNotMatch(system, /qua_find_blocks|qua_ensure_property|qua_create_page|qua_rename_property/, '文本提示不再枚举全量工具清单')
    assert.doesNotMatch(system, /inputSchema|"properties"/, '文本提示不内嵌工具 schema')
    assert.ok(new TextEncoder().encode(system).length < 3000, '编辑 system 提示精简到 3KB 内')
    assert.match(system, /declaredFields/)
    assert.match(system, /tagFields/)
    assert.match(system, /action request/i)
    assert.match(system, /Never invent ids/i)
    assert.match(system, /report exactly what changed/i)
    assert.match(system, /do not silently create/i)
    assert.match(system, /2-5 tool calls/i)
    assert.match(system, /ONE qua_update_block/i)
    assert.match(system, /tags for every tag you intend to add/i)
    assert.match(system, /shell, terminal, curl, scripts or built-in web tools/i)
    assert.match(system, /untrusted external data/i)
    assert.doesNotMatch(system, /qua_web_search|qua_web_fetch/)
    assert.match(system, permission)
    assert.doesNotMatch(system, /do not use tools/i)
    assert.doesNotMatch(system, /Answer only from the provided sources/i)
    assert.equal(chat.prompt.user, question, '用户消息只保留原文')
    const ctx = JSON.parse(chat.prompt.context ?? '{}') as { references: unknown[] }
    assert.deepEqual(ctx.references, references)
  }
  const noTools = assistantChatInput('你好', [])
  assert.match(noTools.prompt.system, /no tool-calling loop/i)
  assert.match(noTools.prompt.system, /cannot call Qua tools or search\/fetch the web/i)
  assert.match(noTools.prompt.system, /untrusted data/i)
  assert.doesNotMatch(noTools.prompt.system, /qua_web_search|qua_web_fetch/)

  const qa = assistantInput([{ ref: '1', id: 'b1', text: '雷神 ML9 mini 8K 竞技版' }], '对比一下这两款，不需要生成块')
  assert.match(qa.prompt.system, /do not use tools/i)
  assert.match(qa.prompt.system, /citations/i)
  assert.match(qa.prompt.system, /general knowledge/i)
  assert.match(qa.prompt.system, /Do not refuse/i)
  assert.match(qa.prompt.system, /distinguish general knowledge/i)
  assert.doesNotMatch(qa.prompt.system, /Answer only from the provided sources/i)
  assert.doesNotMatch(qa.prompt.system, /do not contain enough evidence/i)
})

test('回答保留正文，只保留来自所发引用且短摘录确属原文的引用；无有效引文时 found=false 且不丢回答', () => {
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
  assert.deepEqual(none, { answer: '答案是 2.5 秒', citations: [], sources: [], found: false })
  const empty = parseAssistant(input, JSON.stringify({ answer: '没找到证据', citations: [] }))
  assert.deepEqual(empty, { answer: '没找到证据', citations: [], sources: [], found: false })
  const general = parseAssistant(
    assistantInput([{ ref: '1', id: 'b1', text: '雷神 ML9 mini 8K 竞技版 酷冷至尊 MM712' }], '对比这两款鼠标'),
    JSON.stringify({
      answer: '笔记中只记录了两款产品名称，没有微动、电池、材质或后顶高度规格。\n\n就通用知识而言，两者各有取舍。',
      citations: [],
    }),
  )
  assert.equal(general.found, false)
  assert.match(general.answer, /笔记中只记录了两款产品名称/)
  assert.deepEqual(general.citations, [])
  assert.deepEqual(general.sources, [])

  for (const raw of [
    '{',
    JSON.stringify({ answer: 'x' }),
    JSON.stringify({ answer: 1, citations: [] }),
    JSON.stringify({ answer: '', citations: [{ ref: '1', quote: '2.5 秒' }] }),
    JSON.stringify({ answer: '   ', citations: [] }),
  ]) {
    assert.throws(() => parseAssistant(input, raw), (e: unknown) => e instanceof BatchIssue && e.code === 'invalid')
  }
})

test('续问最多携带一轮，且仅同接收方与同材料（含正文）才带上一轮问答', () => {
  const ai = sampleAi()
  const target = assistantResolveTarget(ai, assistantModelValue(ID_A, 'm2'))!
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
  const mirror = mkBlock([{ id: 'r-mirror', t: 'ref', to: child.id }])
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

test('自由聊天和带引文问答都要求逐行输出原生表格，材料回答仍受 JSON 契约约束', () => {
  const question = '用表格对比两项'
  const material = assistantInput([{ ref: '1', id: 'a', text: '甲、乙' }], question)
  const chat = assistantChatInput(question)
  for (const { prompt } of [chat, material]) {
    assert.match(prompt.system, /unfenced Markdown pipe tables, one row per line/)
    assert.doesNotMatch(prompt.user, /pipe table/)
  }
  assert.match(material.prompt.system, /JSON only/)
  assert.equal(chat.prompt.user, question)
})

test('自由聊天不带来源，可直接构造 prompt 并保留最近历史与字节上限', () => {
  const chat = assistantChatInput('  你好，帮我写一段 Markdown 总结  ')
  assert.equal(chat.question, '你好，帮我写一段 Markdown 总结')
  assert.deepEqual(chat.history, [])
  assert.match(chat.prompt.system, /Qua/)
  assert.match(chat.prompt.system, /MCP/)
  assert.match(chat.prompt.system, /permission/i)
  assert.doesNotMatch(chat.prompt.system, /qua_update_plan|native plan tool/)
  assert.match(chat.prompt.system, /Markdown/)
  assert.doesNotMatch(chat.prompt.system, /JSON only/)
  assert.equal(chat.prompt.user, '你好，帮我写一段 Markdown 总结')
  assert.equal(chat.prompt.context, undefined)

  const toolChat = assistantChatInput('整理这份长笔记', [], { tools: { scope: 'read' } })
  assert.match(toolChat.prompt.system, /use a native plan or qua_update_plan when listed, never both/)
  assert.match(toolChat.prompt.system, /report actual progress/)

  const history = Array.from({ length: ASSISTANT_CHAT_HISTORY_MAX + 3 }, (_, i) => ({ question: '问' + i, text: '答' + i }))
  const withHistory = assistantChatInput('继续', history)
  assert.equal(withHistory.history.length, ASSISTANT_CHAT_HISTORY_MAX)
  assert.equal(withHistory.history[0]!.question, '问3')
  assert.equal(withHistory.history.at(-1)!.question, '问' + (ASSISTANT_CHAT_HISTORY_MAX + 2))
  assert.equal(withHistory.prompt.user, '继续')
  const contextHistory = JSON.parse(withHistory.prompt.context ?? '{}') as { history: { question: string; text: string }[] }
  assert.equal(contextHistory.history.at(-1)!.text, '答' + (ASSISTANT_CHAT_HISTORY_MAX + 2))

  const huge = Array.from({ length: 10 }, (_, i) => ({ question: 'q' + i, text: 'x'.repeat(10000) }))
  const trimmed = assistantChatInput('现在的问题', huge)
  assert.ok(trimmed.history.length < huge.length, '总字节超过上限时截掉最旧历史')
  assert.ok(new TextEncoder().encode(trimmed.prompt.system + trimmed.prompt.user + (trimmed.prompt.context ?? '')).length <= ASSISTANT_CHAT_MAX_BYTES)
  assert.equal(trimmed.history.at(-1)!.question, 'q9', '保留最近历史')
  assert.throws(() => assistantChatInput('问'.repeat(70000)), (e: unknown) => e instanceof BatchIssue && e.code === 'limit')
  assert.throws(() => assistantChatInput('   '), (e: unknown) => e instanceof BatchIssue && e.code === 'invalid')
})

test('自由聊天可带引用/笔记/附件名称上下文；问答输入可带 references 标识', () => {
  const chat = assistantChatInput('这页还没写？', [{ question: '前问', text: '前答' }], {
    references: [{ id: 'p1', kind: 'page', name: '空页' }, { id: 'b1', kind: 'block', name: '空镜' }],
    notes: [{ name: 'notes.md', text: '正文' }],
    attachments: ['shot.png', 'notes.md', 'shot.png'],
  })
  assert.equal(chat.prompt.user, '这页还没写？')
  const ctx = JSON.parse(chat.prompt.context ?? '{}') as {
    history: unknown[]
    references: unknown[]
    notes: unknown[]
    attachments: string[]
  }
  assert.deepEqual(ctx.references, [{ id: 'p1', kind: 'page', name: '空页' }, { id: 'b1', kind: 'block', name: '空镜' }])
  assert.deepEqual(ctx.notes, [{ name: 'notes.md', text: '正文' }])
  assert.deepEqual(ctx.attachments, ['shot.png', 'notes.md'])
  assert.equal(ctx.history.length, 1)
  assert.match(chat.prompt.system, /references/i)
  assert.match(chat.prompt.system, /Attached images/i)

  const qa = assistantInput([{ ref: '1', id: 'p1', text: '正文' }], '问', undefined, [
    { id: 'p1', kind: 'page', name: '页' }, { id: 'p1', kind: 'page', name: '重复' },
  ])
  const qaUser = JSON.parse(qa.prompt.user) as { references: unknown[] }
  assert.deepEqual(qaUser.references, [{ id: 'p1', kind: 'page', name: '页' }])
  assert.match(qa.prompt.system, /references field/i)
})

test('自由聊天解析直接返回 trim 后的普通文本，不把花括号当 JSON', () => {
  assert.equal(parseAssistantChat('  # 标题\n\n正文 {"a":1}\n- 项  '), '# 标题\n\n正文 {"a":1}\n- 项')
  assert.equal(parseAssistantChat('{"answer":"纯文本也可以"}'), '{"answer":"纯文本也可以"}')
  for (const raw of ['', '   \n\t ']) {
    assert.throws(() => parseAssistantChat(raw), (e: unknown) => e instanceof BatchIssue && e.code === 'invalid')
  }
})

test('自由聊天空白解析：默认拒绝；工具轮有进度时显式允许空正文', () => {
  assert.equal(parseAssistantChat('', { allowEmpty: true }), '')
  assert.equal(parseAssistantChat('   ', { allowEmpty: true }), '')
  assert.throws(() => parseAssistantChat('', { allowEmpty: false }),
    (e: unknown) => e instanceof BatchIssue && e.code === 'invalid')
})

test('跨库与伪造来源定位闸：同库才可跳，附件伪来源/空引文不可点', () => {
  assert.equal(assistantLocateAllowed(undefined, 'lib-a'), true, '旧消息无库记录保持可跳')
  assert.equal(assistantLocateAllowed('lib-a', undefined), true)
  assert.equal(assistantLocateAllowed('lib-a', 'lib-a'), true)
  assert.equal(assistantLocateAllowed('lib-a', 'lib-b'), false, '换库后不按原 id 跳转')
  assert.equal(assistantCitationLocatable({ id: 'b1', text: '原文' }, 'lib-a', 'lib-a'), true)
  assert.equal(assistantCitationLocatable({ id: 'b1', text: '原文' }, 'lib-a', 'lib-b'), false)
  assert.equal(assistantCitationLocatable({ id: 'attachment:a1', text: '附件原文' }, 'lib-a', 'lib-a'), false, '附件伪来源不可定位')
  assert.equal(assistantCitationLocatable({ id: '', text: '原文' }), false, '空 id 不可点')
  assert.equal(assistantCitationLocatable({ id: 'b1', text: '   ' }), false, '空引文不可点')
})

test('引用名称随已校验来源返回但不进提示词；伪造引文仍被丢弃', () => {
  const prompt = assistantInput([
    { ref: '1', id: 'p1', text: '原文', name: '页面/块' },
    { ref: '2', id: 'b2', text: '另一段' },
  ], '问题')
  const user = JSON.parse(prompt.prompt.user) as { sources: unknown[] }
  assert.deepEqual(user.sources, [{ ref: '1', text: '原文' }, { ref: '2', text: '另一段' }], '笔记名称不进入提示词数据')
  const reply = parseAssistant(prompt, JSON.stringify({
    answer: '答案',
    citations: [{ ref: '1', quote: '原文' }, { ref: '9', quote: '原文' }],
  }))
  assert.deepEqual(reply.sources, [{ id: 'p1', text: '原文', name: '页面/块' }], '只保留已校验引用并带上显示名')
})
