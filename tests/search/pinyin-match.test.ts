/**
 * **同步拼音谓词**（`core/search/pinyin-match.ts`）：候选面与扫描降级的发音判据。
 *
 * 语义与 ⌘F 的词级组对齐：每词字面或发音（全拼／部分音节／首字母，皆从某音节起头），
 * 多词 AND；名字级只认同一段文本全含，块文档级每词可落不同来源。
 * 这里钉住：滑窗边界、多词、跨来源、排除来源、拼音全称相等、以及「不跨名字凑词」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  fieldsTermsMatch,
  fullNamePinyinEquals,
  nameTermsMatch,
  pinyinTermHit,
  sourcesTermsMatch,
} from '../../src/core/search/pinyin-match.ts'
import { matchedNameOf, matchSourcesOf } from '../../src/core/search/match-source.ts'
import { scanSearch } from '../../src/core/search/query.ts'
import { mkBlock } from '../../src/core/model/model.ts'
import { mkTagBlock } from '../../src/core/identity/tags.ts'
import { mkPropDef } from '../../src/core/props/props.ts'

test('pinyinTermHit：全拼／部分音节／首字母／跨音节拼接，皆从音节边界起头', () => {
  for (const t of ['zc', 'zhanche', 'zhanch', 'yizi', 'cheyi', 'z', 'zcyz']) {
    assert.ok(pinyinTermHit('战车椅子', t), `战车椅子 应命中 ${t}`)
  }
  assert.ok(!pinyinTermHit('战车椅子', 'rb'), 'rb 的音节边界不存在 ⇒ 不命中')
  assert.ok(!pinyinTermHit('战车椅子', 'anche'), '词中截断（不从音节起头）⇒ 不命中，与 FTS token 前缀同口径')
  assert.ok(pinyinTermHit('日本旅行', 'benlv'), '跨词拼接（ben+lv）从边界起头 ⇒ 命中')
  assert.ok(pinyinTermHit('日本旅行', 'rblx'), '整段首字母 ⇒ 命中')
  assert.ok(pinyinTermHit('战车椅子', 'ZC'), '大写归一')
  assert.ok(!pinyinTermHit('战车椅子', 'a1'), '带数字的词不是发音词')
  assert.ok(pinyinTermHit('CodeMirror笔记', 'bj'), '拉丁段被切法去掉后只认汉字部分（bj 仍命中）')
})

test('nameTermsMatch：多词在同一段文本里全含才算', () => {
  assert.ok(nameTermsMatch('日本', 'ri ben'), '空格按音节界读')
  assert.ok(nameTermsMatch('战车椅子', 'zc yi'))
  assert.ok(!nameTermsMatch('战车椅子', 'zc rb'), 'rb 不在名字里 ⇒ 名字级不跨界凑词')
  assert.ok(nameTermsMatch('CodeMirror', 'codemirror'), '拉丁字面照旧')
  assert.ok(nameTermsMatch('日本', ''), '空查询恒真（与 termsMatch 同口径）')
})

test('fieldsTermsMatch：每词在任一字段里成立即可（多词可分落字段）', () => {
  assert.ok(fieldsTermsMatch(['战车椅子', 'core.block/insert'], 'zc'))
  assert.ok(fieldsTermsMatch(['插入块', 'core.block/insert'], 'crk block'))
  assert.ok(!fieldsTermsMatch(['战车椅子', 'insert'], 'zc rb'))
})

test('sourcesTermsMatch：跨来源块级判据，与 ⌘F 词级组同义；exclude 摘来源', () => {
  const sources = [
    { source: 'content' as const, text: '战车椅子' },
    { source: 'prop' as const, text: '日本' },
    { source: 'tag' as const, text: '番剧' },
  ]
  assert.ok(sourcesTermsMatch(sources, 'zc rb'), '正文＋属性各一词')
  assert.ok(sourcesTermsMatch(sources, 'zc fj'), '正文＋标签各一词')
  assert.ok(!sourcesTermsMatch(sources, 'zc xx'), '有一词哪都不成立 ⇒ 不命中')
  assert.ok(!sourcesTermsMatch(sources, 'zc rb', new Set(['prop'])), '排除 prop 后 rb 无处落 ⇒ 不命中')
})

test('fullNamePinyinEquals：只认整名全称（部分拼音不算）', () => {
  assert.ok(fullNamePinyinEquals('日本', 'rb'), '整段首字母全等')
  assert.ok(fullNamePinyinEquals('日本', 'riben'), '去空格全拼全等')
  assert.ok(fullNamePinyinEquals('日本', 'ri ben'), '空格音节写法的全拼全等')
  assert.ok(!fullNamePinyinEquals('日本', 'ri'), '部分拼音不算全称')
  assert.ok(!fullNamePinyinEquals('日本旅行', 'rb'), '长名字的部分首字母不算全称')
  assert.ok(!fullNamePinyinEquals('日本', '日本'), '汉字查询不走这条（字面 exact 已覆盖）')
})

test('matchedNameOf 发音遍：主名／副别名按拼音命中，仍不跨别名凑词', () => {
  const primary = mkBlock('', { props: { _aliases: ['日本', '东京'] } })
  assert.deepEqual(matchedNameOf(primary, 'rb'), { text: '日本', isPrimary: true }, '主名拼音全称命中')
  assert.deepEqual(matchedNameOf(primary, 'dj'), { text: '东京', isPrimary: false }, '副别名拼音命中 ⇒ 显别名')
  assert.equal(matchedNameOf(primary, 'zc'), null, '完全不沾边 ⇒ null')

  const two = mkBlock('', { props: { _aliases: ['项目', '计划'] } })
  assert.equal(matchedNameOf(two, 'xm jh'), null, '项目命中一词、计划命中另一词，不许跨别名凑成一页')

  const literalFirst = mkBlock('', { props: { _aliases: ['日本', '日照'] } })
  assert.deepEqual(
    matchedNameOf(literalFirst, '日'),
    { text: '日本', isPrimary: true },
    '字面一遍原样（主名含字面优先于拼音别名）',
  )
})

test('matchSourcesOf：拼音命中的来源也报得出（terms 仍只报字面词，分家不混）', () => {
  const b = mkBlock('战车椅子', { props: { _aliases: ['战车椅子'] } })
  const byId = new Map([[b.id, b]])
  const found = matchSourcesOf((id) => byId.get(id), b.id, 'zc')
  assert.ok(found.some((x) => x.source === 'alias'), 'alias 来源因拼音命中而报出')
  assert.ok(found.some((x) => x.source === 'content'), 'content 来源同样报出')
  assert.ok(
    found.every((x) => x.terms.length === 0),
    'terms 只报字面命中（拼音徽标判据靠它分家，不能把发音词冒充字面）',
  )
})

test('scanSearch：降级扫描认拼音且可跨来源（正文 zc ＋ 属性 rb／标签 fj）', () => {
  const def = mkPropDef('类型', 'text')
  const tag = mkTagBlock('番剧')
  const both = mkBlock('战车椅子', { props: { [def.id]: '日本', _tags: [tag.id] } })
  const contentOnly = mkBlock('战车椅子')
  const roots = [def, tag, both, contentOnly]
  assert.deepEqual(scanSearch(roots, 'zc rb', 10), [both.id], '正文首字母＋属性首字母')
  assert.deepEqual(scanSearch(roots, 'zc fj', 10), [both.id], '正文首字母＋标签首字母')
  assert.deepEqual(scanSearch(roots, 'zc', 10), [both.id, contentOnly.id], '单词拼音两块都命中')
})
