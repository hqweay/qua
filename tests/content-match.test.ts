import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/model/model.ts'
import { contentMatches, contentMatchRanges, joinMatchWords, matchWords } from '../src/core/search/content-match.ts'
import { runQuery, isQueryNode, canonicalNode, type QueryNode } from '../src/core/query/query.ts'
import { nearTermRanges, pinyinTermHit } from '../src/core/search/pinyin-match.ts'

const mk = (id: string, text: string, props: Record<string, unknown> = {}): Block =>
  ({ id, content: text === '' ? [] : [{ t: 'text', v: text }], children: [], props }) as unknown as Block

const meeting = mk('t-meeting', '', { _aliases: ['会议', 'Meeting'], _lists: ['tag'] })
const blocks = [
  meeting,
  mk('a', '本周计划：周会前整理反链面板'),
  mk('b', '周四下午改到三点', { _tags: ['t-meeting'] }),
  mk('c', 'Project Plan v2'),
]
const find = (id: string): Block | undefined => blocks.find((b) => b.id === id)
const hits = (match: string, exact?: true): string[] =>
  blocks.filter((b) => contentMatches(b, exact ? { match, exact } : { match }, find)).map((b) => b.id)

test('空格分词，引号里的不拆；拼回去再读还是同几个词', () => {
  assert.deepEqual(matchWords('计划  周会 '), ['计划', '周会'])
  assert.deepEqual(matchWords('"本周 计划" 周会'), ['本周 计划', '周会'])
  assert.deepEqual(matchWords('“本周 计划”'), ['本周 计划'], '中文引号同样算')
  const words = ['本周 计划', '周会']
  assert.deepEqual(matchWords(joinMatchWords(words)), words)
})

test('每个词都要有着落，但可以分散在正文和标签里', () => {
  assert.deepEqual(hits('计划 周会'), ['a'])
  assert.deepEqual(hits('计划 不存在'), [])
  assert.deepEqual(hits('周四 会议'), ['b'], '一个在正文、一个在标签名')
})

test('智能档认标签、副别名、拼音、首字母、大小写和漏字；精准档只认原字', () => {
  assert.ok(hits('会议').includes('b'), '只带标签、正文没写也算')
  assert.ok(hits('meeting').includes('b'), '标签的副别名')
  assert.deepEqual(hits('jihua'), ['a'])
  assert.ok(hits('huiyi').includes('b'), '标签名的拼音')
  assert.deepEqual(hits('反面板'), ['a'])
  assert.deepEqual(hits('project'), ['c'])
  assert.deepEqual(hits('jihua', true), [])
  assert.deepEqual(hits('反面板', true), [])
  assert.deepEqual(hits('PROJECT', true), ['c'], '精准不分大小写')
  assert.ok(hits('会议', true).includes('b'), '精准也看标签')
})

test('漏字只在很短的一截里算：长文本里东一个西一个不算', () => {
  assert.equal(nearTermRanges('反链面板', '反面板').length, 3)
  assert.deepEqual(nearTermRanges('反正这件事先放一放，面子要紧，板子再说', '反面板'), [])
  assert.deepEqual(nearTermRanges('计算规则已经划定', '计划'), [], '两个字漏一个就是别的词')
  assert.equal(nearTermRanges('settings', 'setings').length, 7)
  assert.deepEqual(nearTermRanges('the cat sat', 'thcat'), [], '拉丁不跨单词')
})

test('高亮标出的就是命中的字', () => {
  const cut = (text: string, match: string): string[] => contentMatchRanges(text, { match }).map(([a, b]) => text.slice(a, b))
  assert.deepEqual(cut('本周计划，下周计划', '计划'), ['计划', '计划'])
  assert.deepEqual(cut('本周计划', 'jihua'), ['计划'])
  assert.deepEqual(cut('反链面板', '反面板'), ['反', '面', '板'])
  assert.deepEqual(contentMatchRanges('本周计划', { match: 'jihua', exact: true }), [])
})

test('进了条件语言：能求值、能否定、写歪拒形、规范写法只有一种', () => {
  const ids = (where: QueryNode): string[] => runQuery({ where }, { blocks }).map((h) => h.blockId)
  assert.deepEqual(ids({ search: { match: 'jihua' } }), ['a'])
  assert.deepEqual(ids({ all: [{ search: { match: '会议' } }, { not: { search: { match: '周四' } } }] }), ['t-meeting'])
  assert.deepEqual(ids({ text: '会议' }), [], '存量的正文条件语义不变：不看标签')
  assert.equal(isQueryNode({ search: { match: '  ' } }), false, '空词恒真，不许存')
  assert.equal(isQueryNode({ search: { match: 'a', exact: false } }), false)
  assert.deepEqual(canonicalNode({ search: { match: ' 计划   周会 ' } }), { search: { match: '计划 周会' } })
})

test('拼音缓存装得下两万条以上的库：再搜一次不会全部重转', () => {
  const texts = Array.from({ length: 24000 }, (_, i) => `第${i}条计划`)
  const run = (): number => {
    const t = performance.now()
    for (const x of texts) pinyinTermHit(x, 'jihua')
    return performance.now() - t
  }
  const first = run()
  assert.ok(run() < first / 2, '第二遍该走缓存')
})

test('空引号不吞后面的词组；词里自带引号，存下去再读回来不散', () => {
  assert.deepEqual(matchWords('"" "hello world"'), ['hello world'])
  assert.deepEqual(matchWords('“” “本周 计划”'), ['本周 计划'])
  for (const words of [['say "hi"'], ['他说“好 的”'], ['a', 'b c']]) assert.deepEqual(matchWords(joinMatchWords(words)), words)
})

test('汇总属性的条件里问「内容含…」也读得到标签名', () => {
  const sum = mk('p-sum', '', { _aliases: ['会议数'], _kind: 'number', _rollup: { domain: { kind: 'children' }, measure: { kind: 'count', where: { search: { match: '会议' } } } } })
  const forest = [...blocks, sum, { ...mk('host', '父'), children: [mk('k', '周四', { _tags: ['t-meeting'] })] } as Block]
  assert.deepEqual(runQuery({ where: { prop: { id: 'p-sum', gte: 1 } } }, { blocks: forest }).map((h) => h.blockId), ['host'])
})
