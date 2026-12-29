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
  fuzzyNameTermsMatch,
  fuzzyLiteralRanges,
  fuzzyTermHit,
  nearTermRanges,
  matchScore,
  nameTermsMatch,
  pinyinTermHit,
  pinyinMatchRange,
  sourcesTermsMatch,
  warmPinyinForms,
} from '../../src/core/search/pinyin-match.ts'
import { markNameParts } from '../../src/core/search/query.ts'
import { blockTermsMatch, matchedNameOf, matchSourcesOf } from '../../src/core/search/match-source.ts'
import { compilePlan, scanSearch } from '../../src/core/search/query.ts'
import { tokenizeText, type TokenizedText } from '../../src/core/search/tokenizer.ts'
import { buildAllFtsWrites, ftsSourceTexts } from '../../src/core/search/rows.ts'
import type { StoredWorkspace } from '../../src/core/storage/db-rows.ts'
import { applyRowWrites, openLibraryDb, searchFtsPlan } from '../../src/kernel/library/sqlite.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cut } from 'jieba-wasm'
import { pinyin as pinyinPro } from 'pinyin-pro'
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
  assert.ok(
    found.every((x) => (x.pinyinTerms ?? []).includes('zc')),
    'pinyinTerms 报出只按发音命中的词，供拼音徽标与高亮使用',
  )
})

/**
 * **同步判据 ≡ FTS 词级组**（同一 fixture、同一批查询，逐块对命中集）：
 * 两份执行器（内存谓词 vs SQLite MATCH）各自实现同一语义没有共享代码，
 * 对照断言就是防漂移的唯一在场证据——改一边漏另一边，这里必须红。
 */
test('同步块判据与 FTS 命中集一致（同一 fixture 逐查询对照）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-pinyin-conformance-'))
  try {
    const opened = openLibraryDb(join(dir, 'qua.db'))
    assert.equal(opened.status, 'created')
    const database = opened.db!

    const def = mkPropDef('类型', 'text')
    const tag = mkTagBlock('番剧')
    const mouseTag = mkTagBlock('鼠标')
    const pz = mkBlock('战车椅子', { props: { [def.id]: '日本', _tags: [tag.id] } })
    const jp = mkBlock('日本旅行', { props: { [def.id]: '游玩' } })
    const wx = mkBlock('今天天气很好', { props: { [def.id]: '游玩' } })
    const pm = mkBlock('人口密度很大')
    const mm = mkBlock('酷冷至尊 MM712', { props: { [def.id]: '鼠标', _tags: [mouseTag.id] } })
    const tracked = [pz, jp, wx, pm, mm]
    const ws: StoredWorkspace = { blocks: [def, tag, mouseTag, ...tracked], activeId: '', savedAt: 1 }
    const tokens = new Map<string, TokenizedText>(
      ftsSourceTexts(ws, new Set(tracked.map((b) => b.id))).map((x) => [
        x.key,
        tokenizeText(x.text, cut, pinyinPro as never),
      ]),
    )
    applyRowWrites(database, buildAllFtsWrites(ws, tokens).writes)

    const byId = new Map(ws.blocks.map((b) => [b.id, b]))
    const find = (id: string) => byId.get(id)
    /**
     * 方向不变量：FTS 命中的同步必须也命中（降级不能丢索引的命中）。
     * 同步滑窗不限跨度、FTS 滑窗封顶 4 音节，故「跨度 >4 的词中拼接」（不在本 battery 内）
     * 仍是单列的已知超集差；battery 内的查询两边应逐项相等（`tianqi`/`koumi` 在补滑窗
     * token 后已无差，回归即在此红）。
     */
    const syncWider = new Set<string>()
    for (const q of [
      'zc rb',
      'zc fj',
      'zc',
      'rb',
      'zhanche',
      'riben',
      'ri ben',
      'rb 游玩',
      '天气 游玩',
      'tianqi',
      'koumi',
      '鼠标 712',
      '鼠标712',
      '鼠标999',
      'sb 712',
      '鼠标 酷冷',
    ]) {
      const ftsHits = new Set(searchFtsPlan(database, compilePlan(q)!.groups, 20).map((h) => h.blockId))
      for (const b of tracked) {
        const syncHit = blockTermsMatch(b, find, q)
        if (ftsHits.has(b.id)) assert.ok(syncHit, `${q}：FTS 命中 ${b.id}，同步判据不许丢（FTS ⊆ 同步）`)
        else if (!syncWider.has(q)) assert.ok(!syncHit, `${q}：块 ${b.id} 同步命中但 FTS 不命中（非已知超集差）`)
      }
    }
    database.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('模糊子序：跳字简写命中（joined/首字母/字面三路），单字不算模糊', () => {
  assert.ok(fuzzyTermHit('今天天气很好', 'jth'), 'joined 子序 j..t..h')
  assert.ok(fuzzyTermHit('战车椅子', 'zci'), 'joined 子序 z..c..i')
  assert.ok(fuzzyTermHit('今天天气很好', '今很'), '汉字子序同样成立')
  assert.ok(!fuzzyTermHit('日本', 'zc'), '拼不出来就是不命中')
  assert.ok(!fuzzyTermHit('日本', 'r'), '单字不走模糊（字面包含已覆盖）')
  assert.ok(fuzzyNameTermsMatch('今天天气很好', 'jth'))
  assert.ok(!nameTermsMatch('今天天气很好', 'jth'), '严格谓词不吃子序（文档判据保 FTS 对齐）')
})

test('模糊子序：扩展汉字按码点匹配，单个码点不进模糊档', () => {
  assert.ok(fuzzyTermHit('𠮷田中', '𠮷中'), '两个扩展汉字按 Unicode 码点做子序匹配')
  assert.deepEqual(fuzzyLiteralRanges('𠮷田中', '𠮷中'), [[0, 2], [3, 4]], '高亮范围覆盖完整源字符')
  assert.ok(!fuzzyTermHit('田𠮷', '𠮷'), '单个扩展汉字不因 UTF-16 长度为二而成为模糊词')
})

test('近似漏字：偏移映回原文，扩展汉字按字符数和漏字数判定', () => {
  assert.deepEqual(nearTermRanges('İ反链面板', '反面板'), [[1, 2], [3, 4], [4, 5]], '大小写展开前缀不能挪动中文范围')
  assert.deepEqual(nearTermRanges('𠮷田太郎', '𠮷太郎'), [[0, 2], [3, 4], [4, 5]], '一个漏字仍标完整扩展汉字')
  assert.deepEqual(nearTermRanges('𠮷田中', '𠮷中'), [], '两个汉字不满足至少三字的近似门槛')
  assert.deepEqual(nearTermRanges('甲丁戊乙丙', '甲乙丙'), [[0, 1], [3, 4], [4, 5]], '最多允许漏两个字')
  assert.deepEqual(nearTermRanges('甲丁戊己乙丙', '甲乙丙'), [], '漏三个字超过上限')
})

test('matchScore：整词相等 > 字面子串 > 拼音全称 > 拼音窗 > 子序；不命中为 null', () => {
  assert.equal(matchScore('日本', '日本'), 100)
  assert.ok((matchScore('rb小馆', 'rb') ?? 0) > (matchScore('日本', 'rb') ?? 0), '字面子串(80) > 拼音全称(70)')
  assert.ok((matchScore('日本', 'rb') ?? 0) > (matchScore('日本旅行', 'rb') ?? 0), '拼音全称(70) > 拼音窗(60)')
  assert.equal(matchScore('今天天气很好', 'jth'), 25, '拼音子序最低档')
  assert.equal(matchScore('日本', 'zc'), null)
})

test('markNameParts：字面照常标，拼音命中标对应汉字，子序命中标那些字', () => {
  assert.deepEqual(markNameParts('日本', 'rb'), [{ text: '日本', mark: true }])
  assert.deepEqual(markNameParts('日本旅行', 'lx'), [{ text: '日本' }, { text: '旅行', mark: true }])
  const fuzzy = markNameParts('今天天气很好', '今很')
  assert.equal(
    fuzzy.filter((p) => p.mark).map((p) => p.text).join(''),
    '今很',
  )
  assert.deepEqual(markNameParts('日本', '日本'), [{ text: '日本', mark: true }], '字面整词照旧')
})

test('拼音高亮：pinyin-pro 移除无音节汉字后仍映回正确字符并保留多音字上下文', () => {
  assert.equal(matchScore('𠮷田中', 'tian'), 60, '全文拼音仍认整段里的田')
  assert.deepEqual(pinyinMatchRange('𠮷田中', 'tian'), [2, 3])
  assert.deepEqual(markNameParts('𠮷田中', 'tian'), [{ text: '𠮷' }, { text: '田', mark: true }, { text: '中' }])
  assert.deepEqual(pinyinMatchRange('𠮷田中', 'zhong'), [3, 4])
  assert.deepEqual(markNameParts('𠮷田中', 'zhong'), [{ text: '𠮷田' }, { text: '中', mark: true }])
  assert.deepEqual(pinyinMatchRange('㐀中国', 'zhong'), [1, 2])
  assert.deepEqual(markNameParts('㐀中国', 'zhong'), [{ text: '㐀' }, { text: '中', mark: true }, { text: '国' }])
  assert.deepEqual(pinyinMatchRange('𠮷银行', 'hang'), [3, 4], '整段发音保留银行里的 hang，不按单字读成 xing')
})

test('matchedNameOf 模糊遍：严格两遍落空后子序补位，仍只认同一名字', () => {
  const b = mkBlock('', { props: { _aliases: ['今天天气很好'] } })
  assert.deepEqual(matchedNameOf(b, 'jth'), { text: '今天天气很好', isPrimary: true })
})

test('warmPinyinForms：预热的音节直接成为形态缓存（探针用假音节证明走的是缓存）', () => {
  const text = '预热探针文本甲'
  warmPinyinForms(text, ['yu', 're'])
  // 真实发音是 yu re tan zhen wen ben jia：若谓词现算，'yrtzwbj' 这类全串必命中；
  // 缓存里只有假的 yu/re 两音节 ⇒ 全串不命中、'yr'（假音节首字母窗）命中——证明用的就是预热值
  assert.ok(pinyinTermHit(text, 'yr'), '预热音节的首字母窗成立')
  assert.ok(!pinyinTermHit(text, 'yrtzwbj'), '真实全串没有进缓存（那是现算才会有的）')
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
