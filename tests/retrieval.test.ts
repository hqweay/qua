/**
 * **`#` 第二段的成员搜索**（`app/retrieval/member-rows.ts` 的 `memberRows`）。
 *
 * 断言口径贴用户能看见的性质：
 *   · 第二段的查询词匹配**成员文本**（第一段匹配的是标签名，两个方向不同）；
 *   · 「新建实例」行只在**有输入且无同名成员**时出现——空查询与已有同名都不该给；
 *   · 身份块只要打了这个标签就照旧是成员（与成员栏同一个集合）；空正文块不成候选；
 *     正在打字的这一块不成候选（引用自己没有意义）。
 *
 * ⚠️ 这里刻意不测浮层：浮层与焦点由真浏览器冒烟（T208）验，单测只钉纯判据。
 * ⚠️ 只 import `member-rows.ts`（纯判据模块）：`triggers.ts` 那份会牵进浮层的 DOM 装配。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, writeBlockContent, textRuns, type Block } from '../src/core/index.ts'
import { memberRows, type MemberDeps } from '../src/app/retrieval/member-rows.ts'

/** 归属在块上（`props._tags`），与 `tx.setTags` 落的同一格 */
const tagBlock = (block: Block, tagId: string): void => {
  block.props = { ...(block.props ?? {}), _tags: [tagId] }
}

function forest(): Block[] {
  // 标签块的身份在 `_lists`（`hasIdentity` 靠它排除身份块），名字是地址
  const tag = mkBlock('玩具')
  tag.props = { _aliases: ['玩具'], _lists: ['tag'] }
  const record = (text: string): Block => {
    const b = mkBlock('')
    writeBlockContent(b, textRuns(text))
    tagBlock(b, tag.id)
    return b
  }
  const sw = record('switch 主机')
  const zelda = record('塞尔达传说')
  return [tag, sw, zelda, record('')]
}

let blocks: Block[] = []
const deps = (selfId: string | null): MemberDeps => ({
  forest: () => blocks,
  selfBlockId: () => selfId,
})

test('memberRows：查询词匹配成员文本，不匹配的成员不出现', () => {
  blocks = forest()
  const tag = blocks[0]!
  const rows = memberRows({ tagId: tag.id, name: '玩具' }, 'swi', deps(null))
  const labels = rows.filter((r) => r.group === 'retrieval/1-instance').map((r) => r.label)
  assert.equal(labels.length, 1, `只有文本命中的成员：${JSON.stringify(labels)}`)
  assert.ok(labels[0]!.includes('switch'), `命中 switch：${JSON.stringify(labels)}`)
})

test('memberRows：多词按 AND（词序无关）', () => {
  blocks = forest()
  const tag = blocks[0]!
  const labels = memberRows({ tagId: tag.id, name: '玩具' }, '主机 switch', deps(null))
    .filter((r) => r.group === 'retrieval/1-instance')
    .map((r) => r.label)
  assert.equal(labels.length, 1, `两个词都在同一成员里：${JSON.stringify(labels)}`)
})

test('memberRows：空查询列出全部成员、不给新建行；非空且无同名才给新建行', () => {
  blocks = forest()
  const tag = blocks[0]!
  const empty = memberRows({ tagId: tag.id, name: '玩具' }, '', deps(null))
  assert.equal(empty.filter((r) => r.group === 'retrieval/1-instance').length, 2, '空查询列全部成员')
  assert.equal(empty.filter((r) => r.pick.kind === 'newObj').length, 0, '空查询不给新建行')

  const fresh = memberRows({ tagId: tag.id, name: '玩具' }, 'switch 2', deps(null))
  const create = fresh.find((r) => r.pick.kind === 'newObj')
  assert.ok(create, '无同名成员 ⇒ 给新建行')
  assert.ok(create!.label.includes('switch 2'), `新建行的名字就是输入文本：${create!.label}`)
  assert.ok(create!.hint.includes('玩具'), `新建行说明归到哪个标签：${create!.hint}`)

  const dup = memberRows({ tagId: tag.id, name: '玩具' }, 'Switch 主机', deps(null))
  assert.equal(dup.filter((r) => r.pick.kind === 'newObj').length, 0, '已有同名成员（忽略大小写）⇒ 不给新建行')
})

test('memberRows：成员行带着 tagId；空正文块不成候选；正在打字的块不成候选', () => {
  blocks = forest()
  const tag = blocks[0]!
  const rows = memberRows({ tagId: tag.id, name: '玩具' }, '', deps(null))
  for (const r of rows.filter((x) => x.group === 'retrieval/1-instance')) {
    assert.equal(r.pick.kind, 'instance')
    assert.equal((r.pick as { tagId: string }).tagId, tag.id, `成员行锚定标签：${JSON.stringify(r.pick)}`)
  }
  assert.equal(rows.filter((r) => r.label === '#').length, 0, '空正文不成候选')

  // 正在打字的这一块（自身带标签、正文含查询词）不该出现在候选里
  const self = blocks[1]!
  const withSelf = memberRows({ tagId: tag.id, name: '玩具' }, 'switch', deps(self.id))
  assert.equal(withSelf.filter((r) => r.pick.kind === 'instance').length, 0, '自我引用不成候选')
})

test('memberRows：纯行内成员（只有引用锚文本）按呈现摘要可搜且不落空', () => {
  const tag = mkBlock('')
  tag.props = { _aliases: ['玩具'], _lists: ['tag'] }
  const target = mkBlock('')
  target.props = { _aliases: ['虎鲸'] }
  const member = mkBlock('')
  member.content = [{ t: 'ref', id: 'r-inline-1', to: target.id, anchor: '合同第三版' }]
  tagBlock(member, tag.id)
  blocks = [tag, target, member]

  const byAnchor = memberRows({ tagId: tag.id, name: '玩具' }, '合同', deps(null))
  assert.equal(byAnchor.filter((r) => r.group === 'retrieval/1-instance').length, 1, '锚文本命中纯行内成员')
  const empty = memberRows({ tagId: tag.id, name: '玩具' }, '', deps(null))
  assert.equal(empty.filter((r) => r.group === 'retrieval/1-instance').length, 1, '空查询也列纯行内成员')
})

test('memberRows：成员口径与成员栏同一份——归属边成员与下级标签的成员都算，纯页面锚点照样读得到', () => {
  const page = mkBlock('')
  page.props = { _aliases: ['看番记录'], _lists: ['page'] }
  const byBelongs = mkBlock('第二话')
  byBelongs.props = { _belongsTo: [page.id] }
  const byTag = mkBlock('')
  writeBlockContent(byTag, textRuns('第一话'))
  byTag.props = { _tags: [page.id] }
  const stray = mkBlock('第三话')
  blocks = [page, byBelongs, byTag, stray]
  const rows = memberRows({ tagId: page.id, name: '看番记录' }, '', deps(null))
  const labels = rows.filter((r) => r.group === 'retrieval/1-instance').map((r) => r.label)
  assert.ok(labels.some((l) => l.includes('第一话')), '打了标（指着页面 id）的块算成员')
  assert.ok(labels.some((l) => l.includes('第二话')), '声明归属到这张页的块算成员（成员栏同一口径）')
  assert.ok(!labels.some((l) => l.includes('第三话')), '无任何边的块不算成员')

  // 下级标签的成员：子标签打标的块在父锚点下也要出现（算作）
  const parent = mkBlock('')
  parent.props = { _aliases: ['玩具'], _lists: ['tag'] }
  const child = mkBlock('')
  child.props = { _aliases: ['手办'], _lists: ['tag'], _belongsTo: [parent.id] }
  const kidMember = mkBlock('限定手办')
  kidMember.props = { _tags: [child.id] }
  blocks = [parent, child, kidMember]
  const kidRows = memberRows({ tagId: parent.id, name: '玩具' }, '', deps(null))
  assert.ok(
    kidRows.some((r) => r.label.includes('限定手办')),
    `下级标签的成员应算进父锚点：${JSON.stringify(kidRows.map((r) => r.label))}`,
  )
})

test('memberRows：成员本身是标签／页面（身份块）时照旧列出，按名字可搜', () => {
  const host = mkBlock('')
  host.props = { _aliases: ['人物'], _lists: ['tag'] }
  const subTag = mkBlock('')
  subTag.props = { _aliases: ['演员', '艺人'], _lists: ['tag'], _tags: [host.id] }
  const page = mkBlock('')
  page.props = { _aliases: ['张三'], _lists: ['page'], _tags: [host.id] }
  blocks = [host, subTag, page]

  const bySubTag = memberRows({ tagId: host.id, name: '人物' }, '演', deps(null))
  assert.ok(
    bySubTag.some((r) => r.group === 'retrieval/1-instance' && r.label === '#演员'),
    `打了标的标签块应是成员：${JSON.stringify(bySubTag.map((r) => r.label))}`,
  )
  const byPage = memberRows({ tagId: host.id, name: '人物' }, '张', deps(null))
  assert.ok(
    byPage.some((r) => r.group === 'retrieval/1-instance' && r.label === '#张三'),
    `打了标的页面也是成员：${JSON.stringify(byPage.map((r) => r.label))}`,
  )
  const byAlias = memberRows({ tagId: host.id, name: '人物' }, '艺人', deps(null))
  const aliasRow = byAlias.find((r) => r.group === 'retrieval/1-instance' && r.label === '#艺人')
  assert.ok(aliasRow, `副别名也要搜得到且行显点名的别名：${JSON.stringify(byAlias.map((r) => r.label))}`)
  assert.ok(aliasRow!.hint?.includes('演员'), `命中别名时副字自证主名：${aliasRow!.hint}`)
  const exact = memberRows({ tagId: host.id, name: '人物' }, '演员', deps(null))
  assert.equal(
    exact.filter((r) => r.pick.kind === 'newObj').length,
    0,
    '身份块成员同名命中时也不该给「新建实例」行',
  )
})

test('memberRows：没有 tagId（标签还没建）⇒ 只有新建行', () => {
  blocks = forest()
  const rows = memberRows({ name: '玩具' }, 'switch', deps(null))
  assert.equal(rows.filter((r) => r.group === 'retrieval/1-instance').length, 0, '没有成员可列')
  assert.equal(rows.filter((r) => r.pick.kind === 'newObj').length, 1, '新建行仍在')
})

test('memberRows：数据库标签下的页面成员（带 page 露面与别名）不再被 hasIdentity 误滤', () => {
  const dbTag = mkBlock('电影库')
  dbTag.props = { _aliases: ['电影库'], _lists: ['tag'], _fieldDefs: ['f1'] }
  const pageMember = mkBlock('')
  writeBlockContent(pageMember, textRuns('一段简介'))
  pageMember.props = {
    _aliases: ['盗梦空间', 'Inception'],
    _lists: ['page'],
    _display: 'alias',
    _tags: [dbTag.id],
  }
  const plainMember = mkBlock('')
  writeBlockContent(plainMember, textRuns('老成员仅有正文'))
  plainMember.props = { _tags: [dbTag.id] }
  const childTag = mkBlock('子标签')
  childTag.props = { _aliases: ['子标签'], _lists: ['tag'], _tags: [dbTag.id] }
  blocks = [dbTag, pageMember, plainMember, childTag]

  const all = memberRows({ tagId: dbTag.id, name: '电影库' }, '', deps(null))
  const labels = all.filter((r) => r.group === 'retrieval/1-instance').map((r) => r.label)
  assert.ok(labels.includes('#盗梦空间'), `数据库页面成员必须可见：${JSON.stringify(labels)}`)
  assert.ok(labels.includes('#老成员仅有正文'), `无别名仅正文老成员必须可见：${JSON.stringify(labels)}`)
  assert.ok(labels.includes('#子标签'), '兼标签的实例按实际成员关系仍进实例列表')

  const byAlias = memberRows({ tagId: dbTag.id, name: '电影库' }, 'Inception', deps(null))
  const hit = byAlias.find((r) => r.group === 'retrieval/1-instance')
  assert.equal(hit?.label, '#Inception', '别名命中显示命中的别名')
  const hitPick = hit?.pick
  assert.equal(hitPick?.kind, 'instance')
  assert.equal(hitPick?.kind === 'instance' ? hitPick.id : '', pageMember.id)
})
