/**
 * **一块为什么能匹配这个词**：从「块 + 词」现算来路。
 *
 * 为什么值得单测：`SearchHit.source` 只有 FTS 路径有，扫描降级永远是 `undefined`。
 * 若来源说明只信它，同一个词在 web 与桌面端会得到两种答案（一处有「经由」、一处空白），
 * 而那种不一致不报错——它只表现为「这里为什么命中，说不出来」。
 *
 * ⚠️ 还有一条**性能**判据（见最后两条）：这条路径在扫描降级时是**每条命中**都走一次的，
 *    所以它必须按 id 查表，不许遍历森林。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block } from '../../src/core/index.ts'
import { mkPropDef } from '../../src/core/props/props.ts'
import { matchSourcesOf, type FindBlock } from '../../src/core/search/match-source.ts'

/** 一棵小树 + 按 id 查表（模拟读门面的 `kb.get`） */
function forestOf(blocks: Block[]): FindBlock {
  const all: Block[] = []
  const walk = (list: readonly Block[]): void => {
    for (const b of list) {
      all.push(b)
      walk(b.children)
    }
  }
  walk(blocks)
  const byId = new Map(all.map((b) => [b.id, b]))
  return (id) => byId.get(id)
}

function withAlias(text: string, aliases: string[]): Block {
  const b = mkBlock(text)
  b.props = { ...b.props, _aliases: aliases }
  return b
}

test('正文命中 ⇒ 来路是 content（默认来路）', () => {
  const b = mkBlock('这一句里有探针词')
  const found = matchSourcesOf(forestOf([b]), b.id, '探针词')
  assert.deepEqual(found.map((x) => x.source), ['content'])
})

test('词只在别名里 ⇒ 来路是 alias（正文里没有那个词）', () => {
  const b = withAlias('正文没有那个词', ['探针词-别名'])
  const found = matchSourcesOf(forestOf([b]), b.id, '探针词')
  assert.deepEqual(found.map((x) => x.source), ['alias'])
})

test('词在正文与别名里都有 ⇒ 两个来源各一条（正文在最前）', () => {
  const b = withAlias('正文有探针词', ['探针词-别名'])
  const found = matchSourcesOf(forestOf([b]), b.id, '探针词')
  assert.deepEqual(found.map((x) => x.source), ['content', 'alias'])
})

test('锚文本与文件名快照各自成来源（「经由锚文本 / 文件名」不是正文）', () => {
  const target = withAlias('目标', ['虎鲸'])
  const b = mkBlock([
    { id: 'r1', t: 'ref', to: target.id, label: '虎鲸', anchor: '合同第三版' },
    { id: 'a1', t: 'asset', asset: 'hash', label: '封面图.png' },
  ])
  const find = forestOf([target, b])
  assert.deepEqual(matchSourcesOf(find, b.id, '合同').map((x) => x.source), ['anchor'])
  assert.deepEqual(matchSourcesOf(find, b.id, '封面图').map((x) => x.source), ['asset'])
})

test('多词只含一个的来源照样列出：块级 AND 由检索层判，来源只说自己命中了哪些词', () => {
  const b = mkBlock('这里只有甲词')
  const found = matchSourcesOf(forestOf([b]), b.id, '甲词 乙词')
  assert.deepEqual(
    found.map((x) => [x.source, x.terms]),
    [['content', ['甲词']]],
    '来源可以只贡献一部分词；不能因此把这一行丢成「没有来路」',
  )
})

test('正文与属性各含一个词：两个来源都贡献，并各自说清命中的词', () => {
  const def = mkPropDef('类型', 'text')
  const b = mkBlock('今天天气很好', { props: { [def.id]: '游玩' } })
  const found = matchSourcesOf(forestOf([def, b]), b.id, '天气 游玩')
  assert.deepEqual(
    found.map((x) => [x.source, x.terms]),
    [['content', ['天气']], ['prop', ['游玩']]],
  )
})

test('空词 ⇒ 没有来路可言（最近更新不是一次查询）', () => {
  const b = mkBlock('随便什么')
  assert.deepEqual(matchSourcesOf(forestOf([b]), b.id, '  '), [])
})

test('块查不到 ⇒ 没有来路（不抛错）', () => {
  assert.deepEqual(matchSourcesOf(() => undefined, 'nope', '甲'), [])
})

/**
 * **性能判据：不许遍历森林。**
 *
 * 做法是把「按 id 查块」换成一个**记次数的桩**：森林里放 100k 块、被查的那一块放在**末尾**，
 * 然后断言查表次数是 O(这一块)，不是 O(整库)。
 *
 * 为什么必须钉这一条：这条路径在扫描降级时**每条命中**走一次（`describeHit` 逐行调），
 * 而「索引未就绪」在桌面端也会发生（首次启动、重建期间）。用遍历实现的话复杂度是
 * O(整库 × 命中数)——实测最坏情况（命中在末尾、50 条）5,000 块 5.5ms、100,000 块 85ms。
 * **真实规模下这个数用户感知不到**，所以这条断言守的不是「卡顿」，是**量级**：
 * 它钉住「实现方式」，让库长大后不必回头再查一遍。判据落在**查表次数**而不是耗时
 * （耗时在并发门禁下会抖，次数是确定的）。
 */
test('按 id 查表：100k 库、命中在末尾时，查表次数不随库规模增长', () => {
  const filler = Array.from({ length: 100000 }, (_, i) => mkBlock(`填充块 ${i}`))
  const hit = withAlias('命中词在末尾', ['末尾别名'])
  const blocks = [...filler, hit]
  const byId = new Map(blocks.map((b) => [b.id, b]))

  let lookups = 0
  const counting: FindBlock = (id) => {
    lookups += 1
    return byId.get(id)
  }
  const found = matchSourcesOf(counting, hit.id, '命中词')
  assert.deepEqual(found.map((x) => x.source), ['content'], '结果要与森林遍历那条一致')

  // O(这一块)：正文 + 别名各判一次，外加少量辅助查表；与 100k 无关
  assert.ok(lookups <= 10, `查表次数应是常数级（这一块自己的来源），实际 ${lookups} 次（≈ 库规模 ⇒ 退化成遍历）`)
})

/* ------------------------------------------------------------ 命中名 */

/**
 * **名字搜索的「命中名」**：查询词点中了这块的哪个名字。
 *
 * 「点过名的地方用点名的字读出来」共用这一份判据——`@` 浮层的页行与
 * 搜索面的别名命中行。钉七件事：逐字相等优先、主名优先、别名命中带原始大小写、
 * 路径别名显示取叶子（叶子不含词退全名）、多词按同一名字里全含（不跨别名凑词）、
 * 都不命中给 null、空词给 null。
 */
import { matchedNameOf } from '../../src/core/search/match-source.ts'

test('命中名：主名自己命中 ⇒ isPrimary，显示主名叶子', () => {
  const b = withAlias('正文', ['AI', '人工智能入口'])
  const m = matchedNameOf(b, 'ai')
  assert.deepEqual(m, { text: 'AI', isPrimary: true })
})

test('命中名：逐字等于副别名 ⇒ 副别名赢，哪怕主名包含同一串', () => {
  const b = withAlias('正文', ['张三丰', '张三'])
  assert.deepEqual(matchedNameOf(b, '张三'), { text: '张三', isPrimary: false })
})

test('命中名：别名命中（主名不含词）⇒ 显示别名叶子、isPrimary 为假', () => {
  const b = withAlias('正文', ['AI', '测试我的别名AI'])
  const m = matchedNameOf(b, '测试我的别名')
  assert.deepEqual(m, { text: '测试我的别名AI', isPrimary: false })
})

test('命中名：别名原始大小写保留（比较归一化，显示不归一化）', () => {
  const b = withAlias('正文', ['AI', 'MyAlias'])
  const m = matchedNameOf(b, 'myalias')
  assert.equal(m?.text, 'MyAlias')
  assert.equal(m?.isPrimary, false)
})

test('命中名：路径别名命中落在叶子上 ⇒ 显示叶子', () => {
  const b = withAlias('正文', ['AI', 'project/ai-notes'])
  const m = matchedNameOf(b, 'ai-notes')
  assert.deepEqual(m, { text: 'ai-notes', isPrimary: false })
})

test('命中名：路径别名命中落在路径段上 ⇒ 退全名（叶子不含词，高亮不能落空）', () => {
  const b = withAlias('正文', ['AI', 'project/ai-notes'])
  const m = matchedNameOf(b, 'project')
  assert.deepEqual(m, { text: 'project/ai-notes', isPrimary: false })
})

test('命中名：主名与别名都命中 ⇒ 主名赢（没人点名别名）', () => {
  const b = withAlias('正文', ['AI', '测试我的别名AI'])
  const m = matchedNameOf(b, 'ai')
  assert.deepEqual(m, { text: 'AI', isPrimary: true })
})

test('命中名：名字都没命中 ⇒ null；空词 ⇒ null', () => {
  const b = withAlias('正文', ['AI'])
  assert.equal(matchedNameOf(b, '不存在的名字'), null)
  assert.equal(matchedNameOf(b, '  '), null)
})

test('命中名：多词按同一个名字里全含（词序无关）', () => {
  const b = withAlias('正文', ['Project Plan', 'PP'])
  assert.deepEqual(matchedNameOf(b, 'plan project'), { text: 'Project Plan', isPrimary: true })
})

test('命中名：多词只在一处别名里全含 ⇒ 显那条别名', () => {
  const b = withAlias('正文', ['AI', 'project/ai-notes'])
  assert.deepEqual(matchedNameOf(b, 'notes ai'), { text: 'ai-notes', isPrimary: false })
})

test('命中名：词分散在两个别名 ⇒ 不凑成一页', () => {
  const b = withAlias('正文', ['项目', '计划'])
  assert.equal(matchedNameOf(b, '项目 计'), null)
})

test('命中名：尾随/多余空白不改变命中', () => {
  const b = withAlias('正文', ['AI'])
  assert.deepEqual(matchedNameOf(b, '  ai  '), { text: 'AI', isPrimary: true })
})
