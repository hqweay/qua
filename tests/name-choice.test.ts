/**
 * **「选一个名字」的候选判据**（`app/retrieval/name-choice.ts`）。
 *
 * 钉住八件事：
 *   ① 过滤走**全部地址**（第二别名、大小写、空白规范化都能找到自己）；
 *   ② 排序走**主地址**（`A/B` 与 `C/B` 的叶子相同，按叶子排会看着无序）；
 *   ③ 来源＝全部／限定子树／已用优先；已选与排除项不出现在候选里；
 *   ④ 新建行只在「有输入且没有同名标签」时出现；同名页会给「复用它」的文案；
 *   ⑤ **目录只建一次**：标签再多、查询再多次，邻接表也只建一遍（旧写法是每行建一遍）；
 *   ⑥ 页／页＋标签源：只收身份块、按主地址排、身份组复用 `pick/1`／`pick/2`、**没有新建行**；
 *   ⑦ 引用源：保持**文档序**不重排、排除自己、当前值行打「当前」徽标；
 *   ⑧ `tags` 会话的既有形状（`pageFor`／`tagById`）不因泛化而丢；
 *   ⑨ 白名单的**软**档：空查询只列域内（默认范围），一输入就搜全库、域内命中在前。
 *
 * ⚠️ 这里刻意不测浮层 DOM／按键：菜单的键盘与 IME 组合守卫住在 `ui/overlay/layers.ts`
 *    与 `ui/overlay/query-gate.ts`，前者由真浏览器冒烟验，后者的状态机由 `query-gate` 单测钉。
 * ⚠️ 断言顺序时用 ASCII 名字：`localeCompare` 对中文的次序取决于宿主 ICU，不该由测试来猜。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { textRuns, walkForest, type Block } from '../src/core/index.ts'
import { t } from '../src/core/infra/msg.ts'
import { createNameChoice, createTagChoice } from '../src/app/retrieval/name-choice.ts'

const tag = (id: string, aliases: string[], parents: string[] = []): Block => ({
  id,
  content: textRuns(aliases[0] ?? ''),
  children: [],
  created: 0,
  modified: 0,
  props: {
    _aliases: aliases,
    _lists: ['tag'],
    ...(parents.length > 0 ? { _belongsTo: parents } : {}),
  },
})

const page = (id: string, alias: string): Block => ({
  id,
  content: textRuns(alias),
  children: [],
  created: 0,
  modified: 0,
  props: { _aliases: [alias], _lists: ['page'] },
})

/** 普通块（无身份、可有子树与露面；引用源用它验文档序） */
const item = (id: string, name: string, children: Block[] = [], lists: string[] = []): Block => ({
  id,
  content: textRuns(name),
  children,
  created: 0,
  modified: 0,
  props: lists.length > 0 ? { _lists: lists } : {},
})

const labels = (rows: { label: string }[]): string[] => rows.map((r) => r.label)
const tagRows = (rows: { group?: string }[]): { label: string; hint?: string }[] =>
  rows.filter((r) => r.group === 'tagpick/1') as { label: string; hint?: string }[]

test('① 过滤：任一地址命中（第二别名、大小写、空白规范化）；行显命中名、落点报主名', () => {
  const forest = [tag('a', ['actors', '演员']), tag('b', ['places'])]
  const choice = createTagChoice(forest)

  assert.deepEqual(labels(tagRows(choice.rows('')),), ['#actors', '#places'], '空查询列全部，按主地址排')
  const byAlias = tagRows(choice.rows('演员'))
  assert.deepEqual(labels(byAlias), ['#演员'], '第二别名也能找到自己，且行上显的就是用户打的那个名字（不是主名）')
  assert.equal(
    byAlias[0]!.hint,
    t('ui.nameChoice.aliasOf', { alias: '演员', name: 'actors' }),
    '副字说明这个别名指向哪个主名（归类后的 chip 会用主名）',
  )
  assert.deepEqual(
    byAlias[0]!.parts?.filter((p) => p.mark).map((p) => p.text),
    ['演员'],
    '副别名命中时查询词在行上标得出来',
  )
  const picked = choice.rows('演员').find((r) => r.pick?.kind === 'tag')
  assert.equal((picked!.pick as { name?: string }).name, 'actors', '展示换别名、落点仍报 canonical 主名（按名重解析最稳）')
  assert.equal((picked!.pick as { anchor?: string }).anchor, '演员', '副别名点名带 anchor：正文引用这一处读点名的字')
  const byPrimary = choice.rows('actors').find((r) => r.pick?.kind === 'tag')
  assert.equal((byPrimary!.pick as { anchor?: string }).anchor, undefined, '主名命中不带 anchor，引用继续跟随改名')
  assert.deepEqual(labels(tagRows(choice.rows('  ACTORS  '))), ['#actors'], '输入框里的空白由规范化吞掉；主名命中照旧显主名')
  assert.deepEqual(labels(tagRows(choice.rows('places'))), ['#places'])
})

test('①c 逐字命中的地址置顶：不被主名包含同一串的候选压下去', () => {
  const forest = [tag('a', ['A设计']), tag('b', ['设计'])]
  const choice = createTagChoice(forest)
  assert.deepEqual(labels(tagRows(choice.rows('设计'))), ['#设计', '#A设计'])
})

test('①b 多词：同一个名字里全含才命中（不跨别名凑词）', () => {
  const forest = [tag('a', ['project plan']), tag('b', ['project']), tag('c', ['project', 'plan'])]
  const choice = createTagChoice(forest)
  const rows = choice.rows('plan project')

  assert.deepEqual(labels(tagRows(rows)), ['#project plan'], '词序无关；两个别名各含一个词不算')
  const row = rows.find((r) => r.label === '#project plan')
  assert.deepEqual(
    row?.parts?.filter((p) => p.mark).map((p) => p.text),
    ['project', 'plan'],
  )
  assert.deepEqual(labels(tagRows(choice.rows('project   plan'))), ['#project plan'], '多余空白不改变')
  assert.deepEqual(labels(tagRows(choice.rows('project missing'))), [])
})

test('② 排序：按主地址而不是显示叶子（`A/B` 与 `C/B` 的叶子相同）', () => {
  const forest = [tag('z', ['C/B']), tag('a', ['A/B']), tag('m', ['B'])]
  const choice = createTagChoice(forest)
  assert.deepEqual(labels(choice.rows('')), ['#B', '#B', '#B'], '三行都是叶子 B')
  assert.deepEqual(choice.blocks.map((b) => b.id), ['a', 'm', 'z'], '主地址序：A/B < B < C/B')
})

test('③ 层级提示来自边的上级；已选／排除不出现；限定子树；已用优先', () => {
  const forest = [tag('root', ['root', '根']), tag('child', ['root/child', '子'], ['root']), tag('other', ['other'])]
  const choice = createTagChoice(forest)

  assert.equal(
    tagRows(choice.rows('child'))[0]!.hint,
    t('ui.tagPicker.hierarchy', { parents: '#root' }),
    '上级显示主名叶子',
  )
  assert.deepEqual(
    labels(tagRows(createTagChoice(forest, { selectedIds: ['root'], excludeIds: ['other'] }).rows(''))),
    ['#child'],
    '已选与排除项都不进候选',
  )
  assert.deepEqual(
    labels(tagRows(createTagChoice(forest, { rootId: 'root' }).rows(''))),
    ['#root', '#child'],
    '限定子树＝根的下级闭包（含根自己）',
  )
  assert.deepEqual(
    labels(tagRows(createTagChoice(forest, { priorityIds: ['other', 'child'] }).rows(''))),
    ['#other', '#child', '#root'],
    '已用优先按调用方给的顺序先出，其余保持地址序',
  )
})

test('④ 新建行：空查询不给；有同名标签不给；同名页说明「复用它」', () => {
  const forest = [tag('a', ['exists']), page('p', 'brandnew')]
  const choice = createTagChoice(forest)

  assert.equal(choice.rows('').length, 1, '空查询只有标签行，不给新建')
  assert.equal(choice.rows('exists').some((r) => r.pick?.kind === 'newTag'), false, '同名标签已存在，不给新建')
  const reuse = choice.rows('brandnew').find((r) => r.pick?.kind === 'newTag')
  assert.ok(reuse, '没有同名标签 ⇒ 给新建行')
  assert.equal(reuse!.label, t('ui.tagPicker.reusePage', { name: 'brandnew' }))
  assert.equal(reuse!.hint, t('ui.tagPicker.reuseHint'))
  assert.equal(reuse!.group, 'tagpick/0', '新建行在最前')
  assert.deepEqual(labels(choice.rows('ex')), ['新建标签「ex」', '#exists'], '部分匹配仍能建新标签，且新建行排第一')
  assert.equal(choice.pageFor('brandnew')?.id, 'p')
})

test('④b `#` 浮层的形状：新建行排在最后，带键位／加号图标／自己的行 id', () => {
  const forest = [tag('a', ['exists'])]
  const choice = createTagChoice(forest, {
    idPrefix: 'retrieval/tag',
    tagGroup: 'retrieval/2-tag',
    createGroup: 'retrieval/3-new',
    createFirst: false,
    keyHint: '⌥↵',
    createIcon: 'lucide:plus',
    createId: (name) => `retrieval/newTag/${name}`,
    createLabel: (name) => t('ui.retrieval.newTag', { name }),
    createHint: () => t('ui.retrieval.newTagHint'),
  })

  const rows = choice.rows('ex')
  assert.deepEqual(rows.map((r) => r.group), ['retrieval/2-tag', 'retrieval/3-new'], '标签在前，新建在后')
  const created = rows.find((r) => r.pick?.kind === 'newTag')!
  assert.equal(created.id, 'retrieval/newTag/ex')
  assert.equal(created.icon, 'lucide:plus')
  assert.equal(created.hint, t('ui.retrieval.newTagHint'))
  for (const r of rows) assert.equal(r.keyHint, '⌥↵', '每一行都画同一枚键位徽标')
  assert.equal((rows[0]!.pick as { kind: string }).kind, 'tag', '已有标签行报「选中了谁」')
})

test('⑤ 成员计数只来自调用方给的函数（组件不为此扫库）', () => {
  const forest = [tag('a', ['people']), tag('b', ['places'])]
  const choice = createTagChoice(forest, { memberCount: (id) => (id === 'a' ? 3 : 0) })
  const rows = tagRows(choice.rows(''))
  assert.equal(rows.find((r) => r.label === '#people')!.hint, t('ui.tagPicker.members', { count: 3 }))
  assert.equal(rows.find((r) => r.label === '#places')!.hint ?? '', '', '计数为 0 时不画')
})

test('⑥ 目录只建一次：标签再多、查询再多次，邻接表也只建一遍', () => {
  const forest: Block[] = []
  for (let i = 0; i < 50; i++) forest.push(tag(`t${i}`, [`tag${i}`]))
  let walks = 0
  const walk = ((f, cb, opts) => {
    walks += 1
    return walkForest(f, cb, opts)
  }) as typeof walkForest

  const choice = createTagChoice(forest, {}, walk)
  assert.equal(walks, 1, '打开这一刻建一次（旧写法是每行一次 = 50 次）')

  for (const q of ['', 'tag', 'tag1', 't', 'tag2']) choice.rows(q)
  assert.equal(walks, 1, '输入只做本地过滤，不再重建邻接表')
})

test('⑥ 页／页＋标签源：只收身份块、按主地址排、身份组复用 pick/1·pick/2、默认没有新建行（显式开才有）', () => {
  const forest = [page('p1', 'zzz'), tag('t1', ['aaa']), item('x', 'plain'), item('p2', 'bare-page', [], ['page'])]
  const both = createNameChoice(forest, { kind: 'pageOrTag' })

  assert.deepEqual(labels(both.rows('')), ['#aaa', 'bare-page', 'zzz'], '普通块不进候选，按主地址排（无别名页兜底用 id）')
  assert.deepEqual(
    both.rows('').map((r) => r.group),
    ['pick/2', 'pick/1', 'pick/1'],
    '页与标签各归各组（分组标题表里已有的两组）',
  )
  assert.equal(both.rows('brandnew').some((r) => r.pick?.kind === 'newTag'), false, '默认是选已有，不给新建行')

  // 显式开新建（归属入口）：不存在的名字给新建行，精确命中已有候选时不给，空查询不给
  const creatable = createNameChoice(forest, {
    kind: 'pageOrTag',
    allowCreate: true,
    createLabel: (name) => `新建「${name}」并归属`,
  })
  const made = creatable.rows('brandnew').find((r) => r.pick?.kind === 'newTag')
  assert.ok(made, '输入了不存在的名字 ⇒ 给新建行')
  assert.equal(made!.label, '新建「brandnew」并归属')
  assert.equal((made!.pick as { name?: string }).name, 'brandnew')
  assert.equal(creatable.rows('zzz').some((r) => r.pick?.kind === 'newTag'), false, '精确命中已有页 ⇒ 不给新建行（选那一行即可）')
  assert.equal(creatable.rows('').some((r) => r.pick?.kind === 'newTag'), false, '空查询不给新建行')

  const pagesOnly = createNameChoice(forest, { kind: 'page' })
  assert.deepEqual(labels(pagesOnly.rows('')), ['bare-page', 'zzz'], '页源只列页')
  assert.deepEqual(
    createNameChoice(forest, { kind: 'pageOrTag', excludeIds: ['p1', 't1'] }).rows('').map((r) => r.label),
    ['bare-page'],
    '排除项对所有来源生效',
  )
})

test('⑦ 引用源：文档序不重排、排除自己、当前值行打「当前」徽标', () => {
  const forest = [page('p1', 'P1'), item('r0', 'R0'), item('c1', 'C1'), item('c2', 'C2')]
  const choice = createNameChoice(forest, { kind: 'ref' })
  assert.deepEqual(
    choice.rows('').map((r) => r.id),
    ['ref/p1', 'ref/r0', 'ref/c1', 'ref/c2'],
    '引用保持文档序（不按地址重排）',
  )
  assert.deepEqual(
    createNameChoice(forest, { kind: 'ref', excludeIds: ['r0'] }).rows('').map((r) => r.id),
    ['ref/p1', 'ref/c1', 'ref/c2'],
    '自己不进候选（引用不能指向自己）',
  )
  const marked = createNameChoice(forest, { kind: 'ref', currentId: 'c2' }).rows('')
  assert.equal(marked.find((r) => r.id === 'ref/c2')!.keyHint, t('ui.props.refCurrent'), '当前值行有徽标')
  assert.equal(marked.find((r) => r.id === 'ref/p1')!.keyHint, undefined, '别的行没有')
})

test('⑧ tag 会话的既有形状不因泛化而丢（tags 表、pageFor、tagById）', () => {
  const forest = [tag('a', ['exists']), page('p', 'brandnew')]
  const choice = createTagChoice(forest)
  assert.deepEqual(choice.blocks.map((b) => b.id), ['a'], 'blocks 就是标签表（按主地址排）')
  assert.equal(choice.pageFor('brandnew')?.id, 'p')
  assert.equal(choice.tagById('a')?.id, 'a')
})

test('拼音全称命中已有标签 ⇒ 不给新建行；部分拼音保持新建行在册', () => {
  const forest = [tag('jp', ['日本']), tag('other', ['places'])]
  const choice = createTagChoice(forest)

  const full = choice.rows('rb')
  assert.deepEqual(labels(tagRows(full)), ['#日本'], 'rb 只按发音命中日本标签')
  assert.ok(!full.some((r) => r.pick?.kind === 'newTag'), '完整读音已是现名 ⇒ 新建行抑制（与字面 exact 同待遇）')

  const partial = choice.rows('r')
  assert.ok(partial.some((r) => r.pick?.kind === 'newTag'), '部分拼音（r）不是全称 ⇒ 新建行照旧在册')
})

test('相关性排序：档内按匹配质量排（字面子串压过地址序在前的拼音命中），ref 源保持文档序', () => {
  const forest = [tag('a', ['aaa日本']), tag('b', ['rb小馆'])]
  const choice = createTagChoice(forest)
  assert.deepEqual(labels(choice.rows('')), ['#aaa日本', '#rb小馆'], '空查询仍按主地址序')
  assert.deepEqual(
    labels(tagRows(choice.rows('rb'))),
    ['#rb小馆', '#aaa日本'],
    'rb：字面子串(80) 压过拼音全称(70)，尽管地址序相反',
  )
})

test('⑨ 白名单的软档：空查询只列域内（默认范围），一输入就搜全库、域内命中在前', () => {
  const forest = [item('a1', 'Apple'), item('b1', 'Banana'), item('c1', 'Cherry')]
  const scope = new Set(['b1'])

  const hard = createNameChoice(forest, { kind: 'ref', onlyIds: scope })
  assert.deepEqual(hard.rows('').map((r) => r.id), ['ref/b1'], '硬白名单：空查询只列域内')
  assert.deepEqual(hard.rows('cherry').map((r) => r.id), [], '硬白名单：查询也出不了域')

  const soft = createNameChoice(forest, { kind: 'ref', onlyIds: scope, onlyIdsSoft: true })
  assert.deepEqual(soft.rows('').map((r) => r.id), ['ref/b1'], '软白名单：空查询仍是默认范围')
  assert.deepEqual(
    soft.rows('a').map((r) => r.id),
    ['ref/b1', 'ref/a1'],
    '软白名单：查询词命中域外块时也列出来，域内命中排在前面',
  )
  assert.deepEqual(soft.rows('app').map((r) => r.id), ['ref/a1'], '软白名单：只有域外命中时就列域外')
})
