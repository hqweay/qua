/**
 * `@` 候选行源：**精确地址置顶** ＋ 页 / 块两组，以及行上的**多词 AND + 命中高亮**。
 *
 * 钉住的一件事：查询词逐字等于一个地址时，那个目标排首项且只出现一次；
 * 它排首项不是靠文档序碰巧，而是「最匹配」这一组的存在。名字的读法与页行共用
 * `matchedNameOf`——同一个状态只有一种说法。
 *
 * 第二件：空格是**词分隔**，不是字面字符；行里的 `parts` 必须标出每一个命中，
 * 且命中在长块尾部时片段要以它为中心开窗（否则行看起来「没有这个词」）。
 *
 * 第三件：名字是**地址**的属性——带地址的普通块按别名命中，行显名字、落在块组，
 * 且排在正文命中之前（比「正文碰巧含这几个字」精确）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { textRuns, type Block } from '../src/core/index.ts'
import { t } from '../src/core/infra/msg.ts'
import { mentionRows, type MentionDeps } from '../src/app/retrieval/mention-rows.ts'

const b = (id: string, text: string, extra: Partial<Block> = {}): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  ...extra,
})

function rowsOf(forest: Block[], query: string, selfId: string | null = null, recent: string[] = []) {
  const deps: MentionDeps = {
    forest: () => forest,
    selfBlockId: () => selfId,
    refCount: () => 0,
    newPageAltHint: '',
    recentIds: () => recent,
  }
  return mentionRows(query, deps)
}

/** 页面在前、同名的短页在后：文档序不帮精确命中，置顶只能来自判据本身 */
function forestWithExactPage(): Block[] {
  return [
    b('page-contains', '张三丰的描述', { props: { _aliases: ['张三丰'], _lists: ['page'] } }),
    b('page-exact', '张三的描述', { props: { _aliases: ['张三'], _lists: ['page'] } }),
    b('block-text', '正文里出现张三这两个字'),
  ]
}

test('精确同名页：排首项、单独一组、不再重复出现在页组', () => {
  const rows = rowsOf(forestWithExactPage(), '张三')
  assert.equal(rows[0]?.id, 'retrieval/exact/page-exact')
  assert.equal(rows[0]?.group, 'retrieval/1-exact')
  assert.equal(rows[0]?.label, '张三')
  assert.equal(rows[0]?.hint, t('ui.selRef.exactHint'))
  assert.deepEqual(rows[0]?.pick, { kind: 'page', id: 'page-exact', name: '张三' })
  assert.equal(
    rows.filter((r) => r.pick?.kind === 'page' && r.pick.id === 'page-exact').length,
    1,
    '同一个目标只该有一行',
  )
  assert.deepEqual(
    rows.map((r) => r.group),
    ['retrieval/1-exact', 'retrieval/1-page', 'retrieval/2-block'],
  )
})

test('没有精确地址：不出现「最匹配」组，页仍在块前', () => {
  const rows = rowsOf(forestWithExactPage(), '张')
  assert.ok(rows.every((r) => r.group !== 'retrieval/1-exact'))
  assert.equal(rows[0]?.group, 'retrieval/1-page')
})

test('精确命中别名：行显别名，插入写 anchor（与页行同一口径）', () => {
  const forest = [b('page-alias', '描述', { props: { _aliases: ['主名', '副名'], _lists: ['page'] } })]
  const rows = rowsOf(forest, '副名')
  assert.equal(rows[0]?.label, '副名')
  assert.deepEqual(rows[0]?.pick, { kind: 'page', id: 'page-alias', name: '副名', anchor: '副名' })
})

test('@ 精确命中完整长副别名：置顶已有页并用完整别名作为 anchor', () => {
  const longAlias = '项目边界审阅，范围（甲乙丙丁戊己庚辛壬癸）'
  assert.equal(longAlias.length, 21)
  const forest = [b('page-long-alias', '描述', { props: { _aliases: ['项目主名', longAlias], _lists: ['page'] } })]
  const rows = rowsOf(forest, `  ${longAlias}  `)
  assert.equal(rows[0]?.id, 'retrieval/exact/page-long-alias')
  assert.deepEqual(rows[0]?.pick, { kind: 'page', id: 'page-long-alias', name: longAlias, anchor: longAlias })
  assert.equal(rows.filter((row) => row.pick?.kind === 'page').length, 1, '已有完整别名只产生一行')
})

test('逐字命中副别名：主名也含这串，仍显副别名（逐字相等优先）', () => {
  const forest = [b('page-x', '描述', { props: { _aliases: ['张三丰', '张三'], _lists: ['page'] } })]
  const rows = rowsOf(forest, '张三')
  assert.equal(rows[0]?.label, '张三')
  assert.deepEqual(rows[0]?.pick, { kind: 'page', id: 'page-x', name: '张三', anchor: '张三' })
})

test('精确命中普通块：按块落点，不冒充页', () => {
  const forest = [b('block-addr', '正文内容', { props: { _aliases: ['词'] } })]
  const rows = rowsOf(forest, '词')
  assert.equal(rows[0]?.group, 'retrieval/1-exact')
  assert.equal(rows[0]?.label, '词')
  assert.deepEqual(rows[0]?.pick, { kind: 'block', id: 'block-addr', name: '词' })
})

test('块被副别名点名：行显副别名且 pick 带 anchor（与页同一口径，主名命中不带）', () => {
  const forest = [b('block-sec', '无关正文', { props: { _aliases: ['主名', '副名'] } })]
  const exact = rowsOf(forest, '副名')
  assert.equal(exact[0]?.label, '副名')
  assert.deepEqual(exact[0]?.pick, { kind: 'block', id: 'block-sec', name: '副名', anchor: '副名' })

  const partial = rowsOf(forest, '副')
  const row = partial.find((r) => r.id === 'retrieval/block/block-sec')
  assert.ok(row, `副别名部分命中应进块组：${JSON.stringify(partial.map((r) => r.id))}`)
  assert.deepEqual(row!.pick, { kind: 'block', id: 'block-sec', name: '副名', anchor: '副名' })

  const primary = rowsOf(forest, '主')
  const prow = primary.find((r) => r.id === 'retrieval/block/block-sec')
  assert.deepEqual(prow!.pick, { kind: 'block', id: 'block-sec', name: '主名' }, '主名命中不带 anchor，引用继续跟随块名')
})

test('纯标签精确命中：置顶成组、pick 报 tag、行显 # 名（`@` 池不按 facet 分家）', () => {
  const forest = [b('tag-1', '词', { props: { _aliases: ['词'], _lists: ['tag'] } })]
  const rows = rowsOf(forest, '词')
  assert.equal(rows[0]?.group, 'retrieval/1-exact')
  assert.equal(rows[0]?.label, '#词')
  assert.deepEqual(rows[0]?.pick, { kind: 'tag', id: 'tag-1', name: '词' })
  assert.equal(rows.filter((r) => r.pick?.kind === 'tag' && r.pick.id === 'tag-1').length, 1, '同一目标只出一行')
})

test('部分命中排序：页 > 标签 > 块（名字命中），三组各自成组', () => {
  const forest = [
    b('blk', '术语 正文'),
    b('tag-x', '术语标签', { props: { _aliases: ['术语标签'], _lists: ['tag'] } }),
    b('page-x', '术语页', { props: { _aliases: ['术语页'], _lists: ['page'] } }),
  ]
  const rows = rowsOf(forest, '术语')
  assert.deepEqual(
    rows.map((r) => r.group),
    ['retrieval/1-page', 'retrieval/2-tag', 'retrieval/2-block', 'retrieval/3-new'],
  )
  const tagRow = rows.find((r) => r.pick?.kind === 'tag')
  assert.equal(tagRow?.label, '#术语标签')
  assert.deepEqual(tagRow?.pick, { kind: 'tag', id: 'tag-x', name: '术语标签' })
})

test('空查询：纯标签不倒全量，只靠最近补行进来并读名字', () => {
  const forest = [
    b('tag-x', '番剧', { props: { _aliases: ['看番记录'], _lists: ['tag'] } }),
    b('plain', '正文'),
  ]
  const blank = rowsOf(forest, '')
  assert.ok(!blank.some((r) => r.pick?.kind === 'tag'), '没记过 ⇒ 空查询不列标签')
  const recent = rowsOf(forest, '', null, ['tag-x'])
  const row = recent.find((r) => r.pick?.kind === 'tag')
  assert.ok(row, '记过 ⇒ 最近补行给标签身份行')
  assert.equal(row!.label, '#看番记录')
  assert.equal(row!.group, 'retrieval/2-tag')
})

test('软删块不置顶：回收站里的地址不是这次的候选', () => {
  const forest = [b('dead', '描述', { props: { _aliases: ['旧页'], _lists: ['page'], _deletedAt: 1 } })]
  const rows = rowsOf(forest, '旧页')
  assert.ok(rows.every((r) => r.group !== 'retrieval/1-exact'))
})

test('正在打字的自己：既不在页组，也不会被置顶', () => {
  const forest = [b('me', '描述', { props: { _aliases: ['词'], _lists: ['page'] } })]
  const rows = rowsOf(forest, '词', 'me')
  assert.equal(rows.length, 0)
})

test('正文命中行的显示投影：引用锚文本不被 plainText 丢掉', () => {
  const target = b('target', '目标', { props: { _aliases: ['目标'] } })
  const source = b('source', '')
  source.content = [
    { id: 'r1', t: 'ref', to: target.id, anchor: '同步' },
    { t: 'text', v: '一下' },
  ]
  const rows = rowsOf([target, source], '一下')
  const hit = rows.find((r) => r.id === 'retrieval/block/source')
  assert.ok(hit, `正文命中应进候选：${JSON.stringify(rows.map((r) => r.id))}`)
  assert.equal(hit!.label, '同步一下', '落笔原值不加入展示括号')
  assert.equal(hit!.parts?.map((p) => p.text).join(''), '[同步]一下', '只装饰实际引用片段')
  assert.deepEqual(hit!.pick, { kind: 'block', id: source.id, name: '同步一下' })
  assert.deepEqual(hit!.parts?.filter((p) => p.mark).map((p) => p.text), ['一下'], '查询词仍要打标')
})

test('空查询：没有「最匹配」组（精确命中要有一个词）', () => {
  const rows = rowsOf(forestWithExactPage(), '')
  assert.ok(rows.every((r) => r.group !== 'retrieval/1-exact'))
})

/* ------------------------------------------------------------ 多词与高亮 */

test('多词正文：空格是 AND，命中都标出', () => {
  const forest = [b('block-plan', '项目计划表：这一行的正文')]
  const rows = rowsOf(forest, '计划 项目')
  const hit = rows.find((r) => r.id === 'retrieval/block/block-plan')
  assert.ok(hit, `两个词都出现的块要进候选：${JSON.stringify(rows.map((r) => r.id))}`)
  assert.deepEqual(
    hit!.parts?.filter((p) => p.mark).map((p) => p.text),
    ['项目', '计划'],
  )
  assert.equal(rowsOf(forest, '项目 预算').some((r) => r.id === 'retrieval/block/block-plan'), false)
})

test('多词页名：同一个名字里全含才命中，行显命中的名字并标词', () => {
  const forest = [b('page-plan', '描述', { props: { _aliases: ['Project Plan'], _lists: ['page'] } })]
  const rows = rowsOf(forest, 'plan project')
  assert.equal(rows[0]?.id, 'retrieval/page/page-plan')
  assert.equal(rows[0]?.label, 'Project Plan')
  assert.deepEqual(
    rows[0]?.parts?.filter((p) => p.mark).map((p) => p.text),
    ['Project', 'Plan'],
  )
})

test('多词只在一处别名里全含 ⇒ 页行显那条别名并写 anchor', () => {
  const forest = [
    b('page-alias', '描述', { props: { _aliases: ['主名', 'Project Plan'], _lists: ['page'] } }),
  ]
  const rows = rowsOf(forest, 'plan project')
  const row = rows.find((r) => r.id === 'retrieval/page/page-alias')
  assert.ok(row)
  assert.equal(row!.label, 'Project Plan')
  assert.deepEqual(row!.pick, { kind: 'page', id: 'page-alias', name: 'Project Plan', anchor: 'Project Plan' })
})

test('长块命中在头部之外：片段以命中为中心开窗（行里看得到那个词）', () => {
  const head = '开头'.repeat(60)
  const forest = [b('long', `${head}命中词在这里`)]
  const row = rowsOf(forest, '命中词').find((r) => r.id === 'retrieval/block/long')
  assert.ok(row?.parts?.some((p) => p.mark && p.text === '命中词'), JSON.stringify(row?.parts))
  assert.equal(row?.parts?.[0]?.text, '…', '窗口起点不在开头')
})

test('精确地址带空格：逐字相等仍置顶，并按词标出', () => {
  const forest = [b('page-plan', '描述', { props: { _aliases: ['Project Plan'], _lists: ['page'] } })]
  const rows = rowsOf(forest, 'Project Plan')
  assert.equal(rows[0]?.id, 'retrieval/exact/page-plan')
  assert.deepEqual(
    rows[0]?.parts?.filter((p) => p.mark).map((p) => p.text),
    ['Project', 'Plan'],
  )
})

/* ------------------------------------------------------------ 名字是地址的属性 */

test('普通块的别名可搜：行显名字、落点是块、标出命中', () => {
  const forest = [b('block-alias', '与查询无关的正文', { props: { _aliases: ['术语卡'] } })]
  const rows = rowsOf(forest, '术语')
  const row = rows.find((r) => r.id === 'retrieval/block/block-alias')
  assert.ok(row, `别名命中要进块组：${JSON.stringify(rows.map((r) => r.id))}`)
  assert.equal(row!.group, 'retrieval/2-block')
  assert.equal(row!.label, '术语卡')
  assert.deepEqual(row!.pick, { kind: 'block', id: 'block-alias', name: '术语卡' })
  assert.deepEqual(
    row!.parts?.filter((p) => p.mark).map((p) => p.text),
    ['术语'],
  )
})

test('名字命中排在正文命中之前（同组上限不能把它挤掉）', () => {
  const forest = [
    b('block-text', '术语 出现在这里的正文'),
    b('block-alias', '无关正文', { props: { _aliases: ['术语卡'] } }),
  ]
  const ids = rowsOf(forest, '术语')
    .filter((r) => r.group === 'retrieval/2-block')
    .map((r) => r.id)
  assert.deepEqual(ids, ['retrieval/block/block-alias', 'retrieval/block/block-text'])
})

test('同一块别名与正文都命中 ⇒ 只出一行（名字命中优先）', () => {
  const forest = [b('block-both', '术语 也在正文里', { props: { _aliases: ['术语卡'] } })]
  const rows = rowsOf(forest, '术语')
  assert.equal(rows.filter((r) => r.id === 'retrieval/block/block-both').length, 1)
  assert.equal(rows.find((r) => r.id === 'retrieval/block/block-both')?.label, '术语卡')
})

test('页仍进页面组；带地址的普通块进块组（名字不改变身份分组）', () => {
  const forest = [
    b('page-x', '页描述', { props: { _aliases: ['术语页'], _lists: ['page'] } }),
    b('block-x', '无关', { props: { _aliases: ['术语块'] } }),
  ]
  const rows = rowsOf(forest, '术语')
  assert.equal(rows.find((r) => r.id === 'retrieval/page/page-x')?.group, 'retrieval/1-page')
  assert.equal(rows.find((r) => r.id === 'retrieval/block/block-x')?.group, 'retrieval/2-block')
})

test('最近选中：只在同档内优先——页组内、块组内各自前移，档位边界不动', () => {
  const forest = [
    b('page-a', '页甲描述', { props: { _aliases: ['甲研究'], _lists: ['page'] } }),
    b('page-b', '页乙描述', { props: { _aliases: ['乙研究'], _lists: ['page'] } }),
    b('block-a', '研究 正文甲'),
    b('block-b', '研究 正文乙'),
  ]
  // 没有历史：文档序
  const plain = rowsOf(forest, '研究')
  assert.deepEqual(
    plain.map((r) => r.id),
    [
      'retrieval/page/page-a',
      'retrieval/page/page-b',
      'retrieval/block/block-a',
      'retrieval/block/block-b',
      'retrieval/newPage/研究',
    ],
  )
  // 记过乙：页组与块组各自把乙提到前面，页仍整体在块前
  const recent = rowsOf(forest, '研究', null, ['block-b', 'page-b'])
  assert.deepEqual(
    recent.map((r) => r.id),
    [
      'retrieval/page/page-b',
      'retrieval/page/page-a',
      'retrieval/block/block-b',
      'retrieval/block/block-a',
      'retrieval/newPage/研究',
    ],
  )
})

test('最近选中：不越过精确置顶，也不让新建行提前', () => {
  const forest = forestWithExactPage()
  const rows = rowsOf(forest, '张三', null, ['block-text', 'page-contains'])
  assert.equal(rows[0]?.group, 'retrieval/1-exact', '精确命中仍第一')
  const fresh = rowsOf(forest, '张三不存在', null, ['page-contains'])
  assert.equal(fresh[fresh.length - 1]?.group, 'retrieval/3-new', '新建行仍最后')
})

test('最近选中：没记过的保持原文档序（稳定排序）', () => {
  const forest = [b('x1', '同词 一'), b('x2', '同词 二'), b('x3', '同词 三')]
  const rows = rowsOf(forest, '同词', null, ['x3'])
  assert.deepEqual(
    rows.map((r) => r.id),
    // 新建页行恒最后（没有同名页时才有）
    ['retrieval/block/x3', 'retrieval/block/x1', 'retrieval/block/x2', 'retrieval/newPage/同词'],
  )
})

test('最近选中不受每组上限挤掉：排在文档序 20 条之外的最近项仍能进来并排第一', () => {
  const forest = Array.from({ length: 30 }, (_, i) => b(`x${i}`, `块${i}`))
  const plain = rowsOf(forest, '')
  assert.equal(plain.length, 20, '空查询显示上限仍是 20')
  assert.ok(!plain.some((r) => r.id === 'retrieval/block/x25'), '没记过 ⇒ 第 26 块在 20 条之外')
  const rows = rowsOf(forest, '', null, ['x25'])
  assert.equal(rows.length, 20, '显示上限不变')
  assert.equal(rows[0]?.id, 'retrieval/block/x25', '最近的块要进来，并排第一')
})

test('最近选中不越过「名字命中先于正文命中」这一档', () => {
  const forest = [
    b('named', '无关正文', { props: { _aliases: ['项目甲乙'] } }),
    b('texty', '项目甲乙 的正文'),
  ]
  const plain = rowsOf(forest, '项目')
  assert.deepEqual(plain.map((r) => r.id).slice(0, 2), ['retrieval/block/named', 'retrieval/block/texty'])
  const recent = rowsOf(forest, '项目', null, ['texty'])
  assert.deepEqual(
    recent.map((r) => r.id).slice(0, 2),
    ['retrieval/block/named', 'retrieval/block/texty'],
    '最近的正文命中不许跳到名字命中之上',
  )
})

test('空描述页：空查询下靠「最近选中」有一行；有查询词时只认命中', () => {
  const forest = [b('emptyPage', '', { props: { _aliases: ['空描述页'], _lists: ['page'] } }), b('b1', '普通块')]
  const blank = rowsOf(forest, '')
  assert.ok(!blank.some((r) => r.id === 'retrieval/page/emptyPage'), '没记过 ⇒ 空描述页不进默认列表')
  const withRecent = rowsOf(forest, '', null, ['emptyPage'])
  assert.equal(withRecent[0]?.id, 'retrieval/page/emptyPage', '记过 ⇒ 空查询下排页组第一')
  const unmatched = rowsOf(forest, '无关词', null, ['emptyPage'])
  assert.ok(!unmatched.some((r) => r.id === 'retrieval/page/emptyPage'), '有查询词时最近不冒充命中')
})

test('兼位的页+标签不被 `@` 当成纯标签丢掉；最近选中时读名字排页组第一', () => {
  const both = b('both', '描述文字', { props: { _aliases: ['Prompt', '提示词'], _lists: ['page', 'tag'] } })
  const plain = b('p1', '普通块')
  const blank = rowsOf([both, plain], '')
  assert.ok(
    blank.some((r) => r.id === 'retrieval/block/both'),
    `没记过：兼位页按块行列出（与普通页同一口径），不能整块消失：${JSON.stringify(blank.map((r) => r.id))}`,
  )
  const recent = rowsOf([both, plain], '', null, ['both'])
  assert.equal(recent[0]?.id, 'retrieval/page/both', '最近选中过 ⇒ 页身份行排页组第一')
  assert.equal(recent[0]?.label, 'Prompt', '页行读地址（用户认得的名字），不读描述')
  assert.deepEqual(recent[0]?.pick, { kind: 'page', id: 'both', name: 'Prompt' })
})

test('拼音多词跨来源：`zc rb` 在 @ 里命中「名＋属性」同一块；`rb` 不给新建页行', () => {
  const def = b('def1', '', { props: { _aliases: ['类型'] } })
  // 属性投影要认出定义块的 kind：searchSourcesOf 按 _kind 分派，缺 _kind 时按 text 档同样读得出
  const target = b('zc-block', '战车椅子', { props: { [def.id]: '日本' } })
  const jpPage = b('jp-page', '描述', { props: { _aliases: ['日本'], _lists: ['page'] } })
  const forest = [def, target, jpPage]

  const cross = rowsOf(forest, 'zc rb')
  assert.ok(
    cross.some((r) => r.pick?.kind === 'block' && r.pick.id === 'zc-block'),
    `zc（正文）＋ rb（属性）应命中同一块：${JSON.stringify(cross.map((r) => r.id))}`,
  )

  const byPinyin = rowsOf(forest, 'rb')
  assert.ok(
    byPinyin.some((r) => r.pick?.kind === 'page' && r.pick.id === 'jp-page'),
    'rb 应按拼音命中「日本」页',
  )
  assert.ok(
    !byPinyin.some((r) => r.pick?.kind === 'newPage'),
    '拼音全称已有同名页 ⇒ 不给「新建页面 rb」行（防误建）',
  )
})

test('档内打分：字面命中压过拼音全称命中（文档序在后者也不让位给最近选中）', () => {
  const forest = [
    b('p-pinyin', '描述', { props: { _aliases: ['热被'], _lists: ['page'] } }),
    b('p-literal', '描述', { props: { _aliases: ['rb书店'], _lists: ['page'] } }),
  ]
  const rows = rowsOf(forest, 'rb')
  const pageIds = rows.filter((r) => r.pick?.kind === 'page').map((r) => r.pick!.id)
  assert.deepEqual(pageIds, ['p-literal', 'p-pinyin'], '字面子串档内在前，与文档序无关')
  const recent = rowsOf(forest, 'rb', null, ['p-pinyin'])
  const recentIds = recent.filter((r) => r.pick?.kind === 'page').map((r) => r.pick!.id)
  assert.deepEqual(recentIds, ['p-literal', 'p-pinyin'], '最近选中只在同分内起作用，不越过打分')
})

test('纯行内元素块：只有链接的块（plainText 为空）在 @ 里按链接文字/URL 可搜到', () => {
  const linkOnly = b('link-only', '')
  linkOnly.content = [{ t: 'link', v: '官网', url: 'https://example.com/docs' }]
  const forest = [linkOnly]
  assert.ok(
    rowsOf(forest, '官网').some((r) => r.pick?.kind === 'block' && r.pick.id === 'link-only'),
    '按链接文字命中',
  )
  assert.ok(
    rowsOf(forest, 'example').some((r) => r.pick?.kind === 'block' && r.pick.id === 'link-only'),
    '按链接 URL 命中（块文档判据）',
  )
})

test('正文命中的页/标签仍按身份归组并报 page/tag 落点，不被当成普通块行', () => {
  const page = b('page-desc', '项目说明', { props: { _aliases: ['说明页'], _lists: ['page'] } })
  const tag = b('tag-desc', '项目分类', { props: { _aliases: ['分类'], _lists: ['tag'] } })
  const both = b('both-desc', '项目提示', { props: { _aliases: ['提示词'], _lists: ['page', 'tag'] } })
  const named = b('named-alias', '无关正文', { props: { _aliases: ['项目卡'] } })
  const plain = b('plain', '项目正文')
  const rows = rowsOf([page, tag, both, named, plain], '项目')

  const pageRow = rows.find((r) => r.id === 'retrieval/page/page-desc')
  assert.ok(pageRow, `正文命中的页应进页组：${JSON.stringify(rows.map((r) => `${r.id}|${r.group}`))}`)
  assert.equal(pageRow!.group, 'retrieval/1-page')
  assert.equal(pageRow!.hint, '说明页', '描述片段里没有页名，hint 要报出身份名')
  assert.deepEqual(pageRow!.pick, { kind: 'page', id: 'page-desc', name: '说明页' })
  assert.deepEqual(pageRow!.parts?.filter((p) => p.mark).map((p) => p.text), ['项目'])

  const tagRow = rows.find((r) => r.id === 'retrieval/tag/tag-desc')
  assert.ok(tagRow, '正文命中的标签应进标签组')
  assert.equal(tagRow!.group, 'retrieval/2-tag')
  assert.deepEqual(tagRow!.pick, { kind: 'tag', id: 'tag-desc', name: '分类' })

  const bothRow = rows.find((r) => r.id === 'retrieval/page/both-desc')
  assert.ok(bothRow, '兼位页+标签经正文命中按页身份走')
  assert.deepEqual(bothRow!.pick, { kind: 'page', id: 'both-desc', name: '提示词' })

  const namedRow = rows.find((r) => r.id === 'retrieval/block/named-alias')
  assert.ok(namedRow, '有别名地址的普通块仍在块组')
  assert.equal(namedRow!.group, 'retrieval/2-block')
  assert.ok(!rows.some((r) => r.id === 'retrieval/block/page-desc'), '页不再落一份块行')
  assert.ok(!rows.some((r) => r.id === 'retrieval/block/tag-desc'), '标签不再落一份块行')
})

test('空查询：最近选中的页只给一条身份行，不再按描述另落一份块行', () => {
  const page = b('pg', '描述', { props: { _aliases: ['Prompt'], _lists: ['page'] } })
  const plain = b('p', '正文')
  const rows = rowsOf([page, plain], '', null, ['pg'])
  assert.equal(rows[0]?.id, 'retrieval/page/pg')
  assert.equal(rows[0]?.label, 'Prompt')
  assert.ok(!rows.some((r) => r.id === 'retrieval/block/pg'), '同一个目标只给一行')
})
