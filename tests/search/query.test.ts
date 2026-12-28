/**
 * 检索的**纯函数面**：分词三列、查询编译、扫描降级、片段高亮。
 *
 * 两条判据必须先钉住（否则后面所有 FTS 验收都建在流沙上）：
 *   ① CJK 查询**必须**编译出逐字 phrase `chars : "笔 记"`（写成 `chars : 笔记` 是静默 0）；
 *   ② 拼音查询的星号在引号**外**（`"bi ji"*`），且拉丁词仍能前缀命中。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cut } from 'jieba-wasm'
import { pinyin } from 'pinyin-pro'
import { charsOf, isPinyinInput, tokenizeText } from '../../src/core/search/tokenizer.ts'
import { compileMatch, compilePlan, highlightSnippet, markNameParts, markTerms, scanSearch, termsMatch } from '../../src/core/search/query.ts'
import { mkBlock } from '../../src/core/model/model.ts'
import { uuidv7Hex } from '../../src/core/model/ids.ts'
import { mkTagBlock } from '../../src/core/identity/tags.ts'
import { mkPropDef } from '../../src/core/props/props.ts'
import { plainText, textRuns } from '../../src/core/model/runs.ts'

const tok = (text: string) => tokenizeText(text, cut, pinyin as never)

test('分词三列：CJK 逐字、拉丁整段、拼音按音节/词/整段分组', () => {
  const t = tok('人口密度 CodeMirror 笔记')
  assert.match(t.seg, /人口密度/)
  assert.equal(t.chars, '人 口 密 度 CodeMirror 笔 记')
  // 音节在前、词级与整段的拼接/首字母在后：短语查询依赖这个顺序
  assert.ok(t.pinyin.startsWith('ren kou mi du bi ji '), t.pinyin)
  assert.ok(t.pinyin.includes('renkoumidu'), `词级全拼：${t.pinyin}`)
  assert.ok(t.pinyin.includes('rkmd'), `词级首字母：${t.pinyin}`)
  assert.ok(t.pinyin.includes('renkoumidubiji'), `整段全拼：${t.pinyin}`)
  assert.ok(t.pinyin.includes('rkmdbj'), `整段首字母：${t.pinyin}`)
})

test('拼音列：ü 归一成 v；单字词不产词级 token；整段只加一次', () => {
  assert.equal(tok('旅行').pinyin, 'lv xing lvxing lx')
  assert.equal(tok('女生').pinyin, 'nv sheng nvsheng ns')
  assert.equal(tok('日本旅行').pinyin, 'ri ben lv xing riben lvxing rb lx ribenlvxing rblx ribenlv rbl benlv bl benlvxing blx')
  assert.equal(tok('我喜欢你').pinyin, 'wo xi huan ni xihuan xh woxihuanni wxhn woxihuan wxh xihuanni xhn woxi wx huanni hn')
})

test('拼音列：短语不在字段开头时，相邻 2–3 词的拼接与首字母仍可查（去空格写法）', () => {
  const t = tok('正文提到内容寻址的办法。')
  assert.ok(t.pinyin.includes('neirongxunzhi'), `跨词全拼：${t.pinyin}`)
  assert.ok(t.pinyin.includes('nrxz'), `跨词首字母：${t.pinyin}`)
  assert.ok(tok('人口密度').pinyin.includes('renkoumidu'))
})

test('空文本的三列都是空串（空块不进索引，不该留下空行）', () => {
  assert.deepEqual(tok('   '), { seg: '', chars: '', pinyin: '', syllables: [] })
})

test('charsOf：标点被丢掉，但两侧的字仍在（过匹配的已知代价，靠原文子串收敛）', () => {
  assert.equal(charsOf('笔记，应用。'), '笔 记 应 用')
})

test('compilePlan：多词是跨来源 AND 的组；纯拉丁短语/去空格是单行组', () => {
  const multi = compilePlan('天气 游玩')!
  assert.equal(multi.groups.length, 1, '两个中文词只有一组')
  assert.equal(multi.groups[0]!.length, 2, '每个词各是一条行级表达式（可以落在不同来源行）')

  const py = compilePlan('bi ji')!
  assert.equal(py.groups[0]!.length, 2, '词级 AND 组')
  assert.ok(
    py.groups.some((g) => g.length === 1 && g[0]!.includes('pinyin : "bi ji"')),
    '音节短语是单行组',
  )
  assert.ok(
    py.groups.some((g) => g.length === 1 && g[0]!.includes('pinyin : "biji"')),
    '去空格前缀是单行组',
  )
  assert.ok(py.groups[0]![0]!.includes('pinyin : "bi"*'), '纯拉丁多词：每词在词级组里也要有拼音支（空格可以是词界）')
  assert.ok(py.groups[0]![1]!.includes('pinyin : "ji"*'), '纯拉丁多词：第二词同样')
  assert.ok(py.groups[0]![0]!.includes('seg : "bi"*'), '字面支保留，与拼音支是 OR')

  const one = compilePlan('笔记')!
  assert.equal(one.groups.length, 1, '单词没有额外的拼音组')
  assert.equal(one.groups[0]!.length, 1)
})

test('compileMatch：CJK 同时产 seg 与 chars phrase（缺一个就漏或静默 0）', () => {
  const m = compileMatch('笔记')
  assert.ok(m, '非空查询必须编译出表达式')
  assert.match(m, /seg : "笔记"/)
  assert.match(m, /chars : "笔 记"/)
  assert.doesNotMatch(m, /chars : "笔记"/, 'chars 不许写成一个整词 token')
})

test('compileMatch：多词之间是 AND，词内部是 OR', () => {
  const m = compileMatch('笔记 应用')!
  assert.match(m, /\) AND \(/)
  assert.match(m, /chars : "笔 记"/)
  assert.match(m, /chars : "应 用"/)
})

test('compileMatch：纯拉丁输入额外走拼音，星号在引号外；与字面是 OR', () => {
  const m = compileMatch('bi ji')!
  assert.match(m, /pinyin : "bi ji"\*/)
  assert.match(m, /pinyin : "biji"\*/, '去空格前缀也要有一支（riben 这种写法）')
  assert.doesNotMatch(m, /"\*"/, '星号不许写进引号里')
  assert.match(m, /\) OR \(pinyin/, '拼音必须与字面 OR（否则正文没有拉丁词时永远不命中）')
})

test('compileMatch：全角归一成半角；音节短语与去空格前缀共存', () => {
  const full = compileMatch('ｒｉｂｅｎ')!
  assert.match(full, /pinyin : "riben"\*/)
  const spaced = compileMatch('ri ben')!
  assert.match(spaced, /pinyin : "ri ben"\*/)
  assert.match(spaced, /pinyin : "riben"\*/)
})

test('compileMatch：混合查询里的拉丁词也走拼音（日本 rb）', () => {
  const m = compileMatch('日本 rb')!
  assert.match(m, /seg : "日本"/)
  assert.match(m, /pinyin : "rb"\*/)
  assert.match(m, /\) AND \(/, '汉字与拉丁词仍是 AND')
})

test('compileMatch：无空格混合词里的拉丁段也走拼音（日本rb）', () => {
  const m = compileMatch('日本rb')!
  assert.match(m, /pinyin : "rb"\*/, '同一词内的拉丁段与独立拉丁词同一口径')
})

test('compileMatch：空串/纯标点 ⇒ null（调用方给空结果，不查库）', () => {
  assert.equal(compileMatch('   '), null)
  assert.equal(compileMatch('，。！'), null)
})

test('compileMatch：查询词里的引号被剥掉（不破坏 FTS 语法，也不把标点当词）', () => {
  const m = compileMatch('a"b')!
  assert.doesNotMatch(m, /a"b/, '原样引号不许进表达式')
  assert.match(m, /seg : "a"\*/)
  assert.match(m, /seg : "b"\*/)
})

test('scanSearch：全部词都要出现；属性定义子树不算内容行', () => {
  const def = mkPropDef('字段', 'text')
  const hidden = mkBlock('字段说明 笔记', { created: 1, modified: 1 })
  def.children = [hidden]
  const hit = mkBlock('这是笔记应用', { created: 2, modified: 2 })
  const miss = mkBlock('这是应用', { created: 3, modified: 3 })
  const roots = [def, hit, miss]
  assert.deepEqual(scanSearch(roots, '笔记', 10), [hit.id])
  assert.deepEqual(scanSearch(roots, '笔记 应用', 10), [hit.id])
  assert.deepEqual(scanSearch(roots, '笔记', 0), [])
})

test('scanSearch：锚文本、文件名快照与别名都进检索文档（无索引时与 FTS 同一批来源）', () => {
  const target = mkBlock('', { props: { _aliases: ['虎鲸'] } })
  const anchored = mkBlock([
    { id: 'r1', t: 'ref', to: target.id, label: '虎鲸', anchor: '合同第三版' },
    { id: 'a1', t: 'asset', asset: 'hash', label: '封面图.png' },
  ], { props: { _aliases: ['设计稿'] } })
  const roots = [target, anchored]
  assert.deepEqual(scanSearch(roots, '合同', 10), [anchored.id], '锚文本可搜')
  assert.deepEqual(scanSearch(roots, '封面图', 10), [anchored.id], '文件名快照可搜')
  assert.deepEqual(scanSearch(roots, '设计稿', 10), [anchored.id], '别名可搜（不再只有 FTS 覆盖）')
})

test('scanSearch：标签归属与行内 #标签 都按标签名可搜（无索引时的兜底）', () => {
  const tag = mkTagBlock('任务')
  const byProp = mkBlock('别的一行', { props: { _tags: [tag.id] } })
  const inline = mkBlock([{ id: uuidv7Hex(), t: 'ref', to: tag.id, flavor: 'tag', label: '任务' }])
  const unrelated = mkBlock('无关的一行')
  const roots = [tag, byProp, inline, unrelated]
  const hits = scanSearch(roots, '任务', 10)
  assert.ok(hits.includes(byProp.id), '属性标签的块要能搜到')
  assert.ok(hits.includes(inline.id), '行内 #标签 的块要能搜到')
  assert.ok(!hits.includes(unrelated.id), '不相关的块不许命中')
})

test('highlightSnippet：字面命中打标，窗口外的字用省略号', () => {
  const text = '前面很长很长很长很长很长很长很长很长很长很长的一段话，然后出现笔记这个词。'
  const parts = highlightSnippet(text, '笔记', 20)
  assert.ok(parts.some((p) => p.mark && p.text === '笔记'), JSON.stringify(parts))
  assert.equal(parts[0]?.text, '…', '命中在窗口之外时前面要有省略号')
})

test('highlightSnippet：拼音查询标出对应汉字（bi ji → 笔记）；无对应则不硬标', () => {
  const parts = highlightSnippet('虎鲸笔记', 'bi ji')
  assert.equal(parts.filter((p) => p.mark).map((p) => p.text).join(''), '笔记')
  assert.equal(parts.map((p) => p.text).join(''), '虎鲸笔记')
  const none = highlightSnippet('虎鲸笔记', 'zc')
  assert.equal(none.some((p) => p.mark), false, '发音对不上的不硬标')
})

test('highlightSnippet：拼音命中在长文尾部时窗口开在命中处', () => {
  const text = '前面很长很长很长很长很长很长很长很长很长很长的一段话，然后聊到战车椅子这个词。'
  const parts = highlightSnippet(text, 'zhanche', 20)
  assert.ok(parts.some((p) => p.mark && p.text === '战车'), JSON.stringify(parts))
  assert.equal(parts[0]?.text, '…', '窗口从开头之外起步')
})

test('高亮与内容投影同一口径：引用原子不进片段（不凭空造字）', () => {
  const b = mkBlock('', { created: 1, modified: 1 })
  b.content = [{ t: 'text', v: '看这个' }, { id: 'r1', t: 'ref', to: 'x' }, ...textRuns('笔记')]
  assert.equal(plainText(b.content), '看这个笔记')
  const parts = highlightSnippet(plainText(b.content), '笔记')
  assert.equal(parts.map((p) => p.text).join(''), '看这个笔记')
})

/* ------------------------------------------------------------ 候选面的词法 */

test('isPinyinInput：只认纯拼音组合串（至少两个字母，全角先归一）', () => {
  assert.equal(isPinyinInput('riben'), true)
  assert.equal(isPinyinInput('ｒｉｂｅｎ'), true)
  assert.equal(isPinyinInput("xi'an"), true)
  assert.equal(isPinyinInput('r'), false, '单字母太宽，组合期不值得发查询')
  assert.equal(isPinyinInput('ri ben'), false, '组合串里的空格不是音节分隔号')
  assert.equal(isPinyinInput('日本'), false)
  assert.equal(isPinyinInput('にほん'), false)
})

test('termsMatch：按空白切词、全部出现（AND）、大小写不敏感、词序无关', () => {
  assert.equal(termsMatch('项目计划表', '项目 计划'), true)
  assert.equal(termsMatch('项目计划表', '计划 项目'), true, '词序无关')
  assert.equal(termsMatch('项目计划表', '项目 预算'), false)
  assert.equal(termsMatch('Project Plan', 'plan project'), true)
  assert.equal(termsMatch('Project Plan', 'ｐｌａｎ'), true, '全角查询先归一成半角')
  assert.equal(termsMatch('Project Plan', '  '), true, '空查询恒真')
})

test('markTerms：不截窗、整段保留、所有命中都标出', () => {
  const text = '项目计划：项目 A 和 计划 B'
  const parts = markTerms(text, '项目 计划')
  assert.equal(parts.map((p) => p.text).join(''), text, '整段不许丢字')
  assert.deepEqual(
    parts.filter((p) => p.mark).map((p) => p.text),
    ['项目', '计划', '项目', '计划'],
  )
})

test('高亮：Unicode 小写展开后仍映射回原文位置', () => {
  const text = 'İX'
  assert.equal(termsMatch(text, 'x'), true, '查询判据确认原文命中')
  for (const parts of [markTerms(text, 'x'), highlightSnippet(text, 'x'), markNameParts(text, 'x')]) {
    assert.equal(parts.map((p) => p.text).join(''), text, '高亮切片必须保留原文')
    assert.deepEqual(parts.filter((p) => p.mark).map((p) => p.text), ['X'], '只标命中的原字符')
  }
})

test('名称高亮：模糊匹配跨 astral 字符时不能切开代理对', () => {
  const text = '😀甲乙丙'
  const parts = markNameParts(text, '😀丙')
  assert.equal(parts.map((p) => p.text).join(''), text, '高亮切片必须保留原文')
  assert.deepEqual(parts.filter((p) => p.mark).map((p) => p.text), ['😀', '丙'], '命中的 Unicode 字符必须完整标记')
})

test('highlightSnippet：窗口末端不能切开 astral 字符', () => {
  const parts = highlightSnippet('x😀x', 'x', 2)
  assert.ok(parts.every((p) => p.text.isWellFormed()), '每段输出都必须是完整 Unicode 字符串')
})

test('highlightSnippet：窗口起点不能切开 astral 字符', () => {
  const text = `${'a'.repeat(30)}😀${'b'.repeat(15)}x`
  const parts = highlightSnippet(text, 'x', 96)
  assert.ok(parts.every((p) => p.text.isWellFormed()), '每段输出都必须是完整 Unicode 字符串')
})

test('highlightSnippet：多词命中都标出，窗口按首个命中', () => {
  const text = '前面很长很长很长很长很长很长很长很长很长很长的一段话，然后项目与计划出现。'
  const parts = highlightSnippet(text, '计划 项目', 20)
  assert.deepEqual(
    parts.filter((p) => p.mark).map((p) => p.text),
    ['项目', '计划'],
  )
  assert.equal(parts[0]?.text, '…', '窗口起点不在开头')
})
