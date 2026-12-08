/**
 * AI 的请求形状与输出解析（纯判据，零 I/O）。
 *
 * 钉三件事：
 *   ① 端点路径只补不猜（`/v1` 由用户填的 baseUrl 决定）；
 *   ② 模型的图标输出要过**白名单**（写 tool 收 id 不收自由文本的同一条纪律）；
 *   ③ 整批输出按 `id` 对回，不按位置——一次错位会把所有图标配到别的块上。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildChatBody, chatCompletionsUrl, modelsUrl, readChatText, readModelIds } from '../src/core/ai/provider.ts'
import { iconFromModelText, isSingleGrapheme, normalizeIconName, parseIconCandidate, type IconCatalog } from '../src/core/ai/icon-value.ts'
import { buildIconPrompt, buildIconRetryPrompt, composePromptText, extractJson, parseIconProposals, PROMPT_CHILD_LIMIT } from '../src/core/ai/icon-proposals.ts'

const catalog: IconCatalog = {
  has: (name) => name === 'rocket' || name === 'book-open' || name === 'x',
  search: (q) => (q === 'launch' ? ['rocket'] : q === 'note' ? ['sticky-note', 'sticky-note-check'] : []),
}

test('端点路径：只补不猜（/v1 由用户填的 baseUrl 决定）', () => {
  assert.equal(chatCompletionsUrl('https://api.deepseek.com'), 'https://api.deepseek.com/chat/completions')
  assert.equal(chatCompletionsUrl('http://localhost:11434/v1'), 'http://localhost:11434/v1/chat/completions')
  assert.equal(chatCompletionsUrl('https://a.test///'), 'https://a.test/chat/completions')
  assert.equal(modelsUrl('https://a.test/'), 'https://a.test/models')
})

test('请求体：system 可选、json 只在要时带、temperature 不传就不出现', () => {
  const minimal = buildChatBody({ baseUrl: 'https://a.test', model: 'm', user: 'hi' })
  assert.deepEqual(minimal, { model: 'm', messages: [{ role: 'user', content: 'hi' }] })

  const full = buildChatBody({ baseUrl: 'https://a.test', model: 'm', user: 'hi', system: 'sys', json: true, temperature: 0 })
  assert.deepEqual(full, {
    model: 'm',
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
    ],
    temperature: 0,
    response_format: { type: 'json_object' },
  })
})

test('读回复：认不出 ⇒ null（不把 undefined 拼进用户文案）', () => {
  assert.equal(readChatText({ choices: [{ message: { content: 'ok' } }] }), 'ok')
  assert.equal(readChatText({ choices: [{ message: { content: '' } }] }), '', '空串是合法回答，不是「认不出」')
  assert.equal(readChatText({ choices: [] }), null)
  assert.equal(readChatText({}), null)
  assert.equal(readChatText(null), null)
})

test('读模型表：兼容 {data:[{id}]} 与 {models:[...]} 两种形态', () => {
  assert.deepEqual(readModelIds({ data: [{ id: 'a' }, { id: 'b' }] }), ['a', 'b'])
  assert.deepEqual(readModelIds({ models: ['x', 'y'] }), ['x', 'y'])
  assert.deepEqual(readModelIds({ data: [{ id: 1 }, { nope: true }] }), [])
  assert.deepEqual(readModelIds(null), [])
})

test('图标值：写法先归一，再查表（大小写/下划线/空格/前缀都收）', () => {
  assert.equal(normalizeIconName(' Lucide: Book Open. '), 'book-open')
  assert.deepEqual(parseIconCandidate('lucide:rocket', catalog), { icon: 'lucide:rocket' })
  assert.deepEqual(parseIconCandidate('rocket', catalog), { icon: 'lucide:rocket' }, '裸名先当矢量图标查')
  assert.deepEqual(parseIconCandidate('`book-open`', catalog), { icon: 'lucide:book-open' }, '反引号要剥')
  assert.deepEqual(parseIconCandidate('Rocket', catalog), { icon: 'lucide:rocket' })
  assert.deepEqual(parseIconCandidate('book_open', catalog), { icon: 'lucide:book-open' })
  assert.deepEqual(parseIconCandidate('Book Open', catalog), { icon: 'lucide:book-open' })
  assert.deepEqual(parseIconCandidate('Lucide: rocket', catalog), { icon: 'lucide:rocket' })
  assert.deepEqual(parseIconCandidate('lucide-rocket', catalog), { icon: 'lucide:rocket' })
  assert.deepEqual(parseIconCandidate('🚀', catalog), { icon: '🚀' })
  assert.deepEqual(parseIconCandidate('', catalog), { icon: null, reason: 'empty' })
  assert.deepEqual(parseIconCandidate('lucide:not-a-real-icon', catalog), { icon: null, reason: 'unknown' })
  assert.deepEqual(parseIconCandidate('a whole sentence', catalog), { icon: null, reason: 'not-icon' })
})

test('图标值：归一后仍不认识 ⇒ 唯一近似名才本地采纳；多个候选不猜', () => {
  assert.deepEqual(parseIconCandidate('launch', catalog), { icon: 'lucide:rocket' })
  assert.deepEqual(parseIconCandidate('note', catalog), { icon: null, reason: 'not-icon' }, '多个候选说明有歧义')
})

test('图标值：单字素保留原样；单字符图标名先查表', () => {
  assert.deepEqual(parseIconCandidate('A', catalog), { icon: 'A' })
  assert.deepEqual(parseIconCandidate('x', catalog), { icon: 'lucide:x' })
})

test('单字素：emoji 组合序列算一个（按码点切会切碎）', () => {
  assert.equal(isSingleGrapheme('🚀'), true)
  assert.equal(isSingleGrapheme('a'), true)
  assert.equal(isSingleGrapheme('ab'), false)
  assert.equal(isSingleGrapheme('👨‍👩‍👧'), true, 'ZWJ 组合序列是一个字素')
})

test('从一句话里取图标：先认反引号包住的那段，没有再收第一行', () => {
  assert.deepEqual(iconFromModelText('推荐 `rocket`，因为它表示发布', catalog), { icon: 'lucide:rocket' })
  assert.deepEqual(iconFromModelText('rocket', catalog), { icon: 'lucide:rocket' })
  assert.deepEqual(iconFromModelText('a long explanation\nmore', catalog), { icon: null, reason: 'not-icon' })
})

test('取 JSON：剥代码围栏，再退到括号区间', () => {
  assert.deepEqual(extractJson('```json\n[{"a":1}]\n```'), [{ a: 1 }])
  assert.deepEqual(extractJson('好的：\n[{"a":1}]\n以上'), [{ a: 1 }])
  assert.deepEqual(extractJson('{"icons":[]}'), { icons: [] })
  assert.equal(extractJson('没有 JSON'), null)
})

test('整批提案按 id 对回：多回的丢掉、拼错的丢掉、没给到的留 null', () => {
  const ids = ['b1', 'b2', 'b3']
  const text = JSON.stringify([
    { id: 'b1', icon: 'rocket' },
    { id: 'b2', icon: 'not-an-icon-name-here' },
    { id: 'b3', icon: '🚀' },
    { id: 'b1', icon: 'book-open' }, // 重复：先到的为准
    { id: 'ghost', icon: 'rocket' }, // 不在目标集里
  ])
  const out = parseIconProposals(text, ids, catalog)
  assert.deepEqual(
    out.map((p) => [p.blockId, p.candidate.icon]),
    [
      ['b1', 'lucide:rocket'],
      ['b2', null],
      ['b3', '🚀'],
    ],
  )
  assert.equal(out[1].raw, 'not-an-icon-name-here', '原话要留着：第二轮据此找候选名')
})

test('整批提案：单块时模型直接回一个对象（JSON 模式的真实形状）', () => {
  const out = parseIconProposals('{"id":"b1","icon":"🧱"}', ['b1'], catalog)
  assert.deepEqual(
    out.map((p) => [p.blockId, p.candidate.icon]),
    [['b1', '🧱']],
  )
})

test('整批提案：单块时漏 id 也认（只有一个目标，位置即身份）', () => {
  const out = parseIconProposals('{"icon":"rocket"}', ['b1'], catalog)
  assert.deepEqual(
    out.map((p) => [p.blockId, p.candidate.icon]),
    [['b1', 'lucide:rocket']],
  )
})

test('整批提案：包一层 items 也认；多块时单对象只落到它自己那块', () => {
  const wrapped = parseIconProposals('{"items":[{"id":"b1","icon":"rocket"}]}', ['b1'], catalog)
  assert.equal(wrapped[0]!.candidate.icon, 'lucide:rocket')
  const multi = parseIconProposals('{"id":"b2","icon":"rocket"}', ['b1', 'b2'], catalog)
  assert.equal(multi[0]!.candidate.icon, null)
  assert.equal(multi[1]!.candidate.icon, 'lucide:rocket')
})

test('整批提案：一条坏不影响别的（按块容错，不整批失败）', () => {
  const text = '[{"id":"b1","icon":"rocket"},{"id":"b2"},not json]'
  const out = parseIconProposals(text, ['b1', 'b2'], catalog)
  // 整段 JSON 坏掉 ⇒ 一条都拿不到，但仍返回「每块一条 null」，调用方照样能报「都没给」
  assert.equal(out.length, 2)
  assert.ok(out.every((p) => p.candidate.icon === null))
})

test('提示词：只认 id 与图标名，明确说「不解释、跳过就留空」', () => {
  const p = buildIconPrompt([{ id: 'b1', text: '发布流程' }])
  assert.match(p.system, /JSON only/)
  assert.match(p.system, /\{"icons"/, '与 response_format=json_object 对齐：要对象不是数组')
  assert.match(p.system, /Lucide icon name/)
  assert.match(p.system, /emoji/)
  assert.match(p.system, /Do not explain/)
  assert.deepEqual(JSON.parse(p.user), [{ id: 'b1', text: '发布流程' }])
})

test('第二轮提示词：只给候选名，选不出退 emoji，不许再造名字', () => {
  const p = buildIconRetryPrompt([{ id: 'b1', text: '发布流程', candidates: ['rocket'] }])
  assert.match(p.system, /candidates/)
  assert.match(p.system, /emoji/)
  assert.match(p.system, /\{"icons"/)
  assert.match(p.system, /Do not invent/)
  assert.deepEqual(JSON.parse(p.user), [{ id: 'b1', text: '发布流程', candidates: ['rocket'] }])
})

test('喂给模型的文本：标题 ＋ 缩进子块（缩进就是层级）', () => {
  const text = composePromptText('发布流程', ['打包', '测试', '发布'])
  assert.deepEqual(text.split('\n'), ['发布流程', '  打包', '  测试', '  发布'])
})

test('喂给模型的文本：子块有上限，超出要明说还有几行（否则模型以为看到的就是全部）', () => {
  const many = Array.from({ length: PROMPT_CHILD_LIMIT + 3 }, (_, i) => `子块${i}`)
  const lines = composePromptText('标题', many).split('\n')
  assert.equal(lines.length, 1 + PROMPT_CHILD_LIMIT + 1, '标题 ＋ 上限行 ＋ 一句「还有 N」')
  assert.match(lines.at(-1)!, /\(\+3\)/)
})

test('喂给模型的文本：空标题只留子块；子块全空只剩标题；两者都空给空串', () => {
  assert.deepEqual(composePromptText('', ['a']).split('\n'), ['  a'])
  assert.equal(composePromptText('标题', []), '标题')
  assert.equal(composePromptText('', ['', '  ']), '')
})
