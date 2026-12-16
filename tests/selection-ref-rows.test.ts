/**
 * 「关联到…」候选行源：默认项顺序、命中高亮、住哪、宿主排除。
 *
 * 钉住的一件事是**首项恒等于一键默认**：有精确同名 ⇒ 它是复用；没有 ⇒ 新建行
 * 提到最前。这样浮层预选 ＋ ↵ 与气泡那颗按钮等价，逃逸口不额外收决策的税。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore, textRuns, type Block } from '../src/core/index.ts'
import { t } from '../src/core/infra/msg.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { selectionRefRows } from '../src/app/retrieval/selection-ref-rows.ts'

const b = (id: string, text: string, extra: Partial<Block> = {}): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  ...extra,
})

function fixture(): ReturnType<typeof selectionRefRows> {
  const forest: Block[] = [
    b('page-root', '宿主页', {
      props: { _aliases: ['宿主页'], _lists: ['page'] },
      children: [b('host', '我选了 现在 这两个字'), b('sibling', '时间管理 的另一块')],
    }),
    b('page-exact', '现在', { props: { _aliases: ['现在'], _lists: ['page'] } }),
    b('standalone', '现在也出现在这一段正文里'),
  ]
  const kb = new MemoryKb(new BlockStore(forest))
  return selectionRefRows({ kb, selfId: 'host' })
}

test('有精确同名：它排首项且不重复出现在别的组', () => {
  const rows = fixture()('现在')
  assert.equal(rows[0]?.id, 'selref/exact/page-exact')
  assert.equal(rows[0]?.group, 'selref/1-exact')
  assert.equal(rows[0]?.hint, t('ui.selRef.exactHint'))
  const same = rows.filter((r) => r.pick?.kind === 'block' && r.pick.id === 'page-exact')
  assert.equal(same.length, 1, `同一个目标只该有一行：${JSON.stringify(same)}`)
})

test('没有精确同名：新建行提到最前（↵ 与一键默认等价）', () => {
  const rows = fixture()('没听过的词')
  assert.equal(rows[0]?.id, 'selref/new')
  assert.deepEqual(rows[0]?.pick, { kind: 'newPage', name: '没听过的词' })
  assert.equal(rows[0]?.keyHint, t('ui.selRef.newKey'))
})

test('正文命中：结构化高亮 ＋ 面包屑；名字命中的页按身份列', () => {
  const rows = fixture()('现在')
  const hit = rows.find((r) => r.id === 'selref/block/standalone')
  assert.ok(hit, '正文含「现在」的普通块要进候选')
  assert.ok(hit.parts?.some((p) => p.mark === true && p.text === '现在'), `命中段要标 mark：${JSON.stringify(hit.parts)}`)
  assert.ok(hit.hint, '顶层块没有祖先时用自己的名字兜底，不能是空 hint')

  const named = fixture()('宿主')
  const page = named.find((r) => r.id === 'selref/page/page-root')
  assert.ok(page, '名字含查询词的页要能被挑中')
  assert.equal(page.group, 'retrieval/1-page')

  const child = fixture()('时间管理').find((r) => r.id === 'selref/block/sibling')
  assert.ok(child?.hint?.includes('宿主页'), `子块的「住哪」要有祖先链：${JSON.stringify(child?.hint)}`)
})

test('正文命中片段用呈现投影：引用锚文本不被 plainText 丢掉', () => {
  const target = b('target', '目标', { props: { _aliases: ['目标'] } })
  const source = b('source', '')
  source.content = [
    { id: 'r1', t: 'ref', to: target.id, anchor: '同步' },
    { t: 'text', v: '一下' },
  ]
  const kb = new MemoryKb(new BlockStore([target, source]))
  const rows = selectionRefRows({ kb, selfId: 'host' })('一下')
  const hit = rows.find((r) => r.id === 'selref/block/source')
  assert.ok(hit, `正文命中应进候选：${JSON.stringify(rows.map((r) => r.id))}`)
  assert.equal(hit!.label, '同步一下', '行要显示呈现投影，而不是只剩纯文本')
  assert.deepEqual(hit!.parts?.filter((p) => p.mark).map((p) => p.text), ['一下'], '查询词仍要打标')
})

test('宿主自己不进候选；空查询词不给新建行', () => {
  const rows = fixture()('现在')
  assert.ok(!rows.some((r) => r.id.endsWith('/host')), '引用自己没有意义')
  const blank = fixture()('')
  assert.ok(!blank.some((r) => r.id === 'selref/new'), '没有名字的新建没有身份')
  assert.ok(blank.length > 0, '空查询仍能浏览块（改打字就从这里挑）')
})

test('多词：按词 AND，名字与正文都标出每个词', () => {
  const forest: Block[] = [
    b('page-plan', '描述', { props: { _aliases: ['Project Plan'], _lists: ['page'] } }),
    b('block-plan', '这里是项目计划的正文'),
  ]
  const kb = new MemoryKb(new BlockStore(forest))
  const rowsFor = selectionRefRows({ kb, selfId: 'host' })

  const page = rowsFor('plan project').find((r) => r.id === 'selref/page/page-plan')
  assert.ok(page, '页名同一个名字里全含要命中')
  assert.equal(page!.label, 'Project Plan')
  assert.deepEqual(
    page!.parts?.filter((p) => p.mark).map((p) => p.text),
    ['Project', 'Plan'],
  )

  const block = rowsFor('项目 计划').find((r) => r.id === 'selref/block/block-plan')
  assert.ok(block, '正文两个词都出现要命中')
  assert.deepEqual(
    block!.parts?.filter((p) => p.mark).map((p) => p.text),
    ['项目', '计划'],
  )
})

test('普通块的别名可搜：行显名字、落点是块、标出命中', () => {
  const forest: Block[] = [b('block-alias', '与查询无关的正文', { props: { _aliases: ['术语卡'] } })]
  const kb = new MemoryKb(new BlockStore(forest))
  const rows = selectionRefRows({ kb, selfId: 'host' })('术语')
  const row = rows.find((r) => r.id === 'selref/block/block-alias')
  assert.ok(row, `别名命中要进块组：${JSON.stringify(rows.map((r) => r.id))}`)
  assert.equal(row!.group, 'retrieval/2-block')
  assert.equal(row!.label, '术语卡')
  assert.deepEqual(row!.pick, { kind: 'block', id: 'block-alias', name: '术语卡' })
  assert.deepEqual(
    row!.parts?.filter((p) => p.mark).map((p) => p.text),
    ['术语'],
  )
})

test('名字命中排在正文命中之前', () => {
  const forest: Block[] = [
    b('block-text', '术语 出现在这里的正文'),
    b('block-alias', '无关正文', { props: { _aliases: ['术语卡'] } }),
  ]
  const kb = new MemoryKb(new BlockStore(forest))
  const ids = selectionRefRows({ kb, selfId: 'host' })('术语')
    .filter((r) => r.group === 'retrieval/2-block')
    .map((r) => r.id)
  assert.deepEqual(ids, ['selref/block/block-alias', 'selref/block/block-text'])
})

test('正文命中的页/标签仍按身份组列入候选，不被「只收名字命中的身份块」漏掉', () => {
  const forest: Block[] = [
    b('page-desc', '项目说明', { props: { _aliases: ['说明页'], _lists: ['page'] } }),
    b('tag-desc', '项目分类', { props: { _aliases: ['分类'], _lists: ['tag'] } }),
    b('both-desc', '项目提示', { props: { _aliases: ['提示词'], _lists: ['page', 'tag'] } }),
    b('plain', '项目正文'),
  ]
  const kb = new MemoryKb(new BlockStore(forest))
  const rows = selectionRefRows({ kb, selfId: 'host' })('项目')
  const pageRow = rows.find((r) => r.id === 'selref/page/page-desc')
  const tagRow = rows.find((r) => r.id === 'selref/page/tag-desc')
  const bothRow = rows.find((r) => r.id === 'selref/page/both-desc')
  const plainRow = rows.find((r) => r.id === 'selref/block/plain')
  assert.ok(pageRow, `正文命中的页应进候选：${JSON.stringify(rows.map((r) => r.id))}`)
  assert.ok(tagRow, '正文命中的标签应进候选')
  assert.ok(bothRow, '正文命中的兼位页+标签应进候选')
  assert.ok(plainRow, '普通正文块仍在块组')
  assert.equal(pageRow!.group, 'retrieval/1-page')
  assert.equal(tagRow!.group, 'retrieval/1-page')
  assert.equal(bothRow!.group, 'retrieval/1-page')
  assert.equal(plainRow!.group, 'retrieval/2-block')
  assert.ok(pageRow!.parts?.some((p) => p.mark === true && p.text === '项目'), '片段要标出命中的词')
  assert.ok(rows.indexOf(pageRow!) < rows.indexOf(plainRow!), '身份行排在普通块前')
  assert.ok(rows.indexOf(tagRow!) < rows.indexOf(plainRow!), '标签身份行排在普通块前')
})
