/**
 * `#` / `##` 多字段 AND 检索、实际成员关系与共存分组（纯内存，无 DB）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { textRuns, type Block, type CtxKeys } from '../src/core/index.ts'
import { mkPropDef } from '../src/core/props/props.ts'
import { hashResultOf, memberResultOf, type TriggerDeps } from '../src/app/retrieval/triggers.ts'
import { HASH_GROUP_CAP } from '../src/app/retrieval/hash-ranking.ts'
import { mentionRows } from '../src/app/retrieval/mention-rows.ts'

const tag = (id: string, aliases: string[], extra: Record<string, unknown> = {}): Block => ({
  id,
  content: textRuns(aliases[0] ?? ''),
  children: [],
  created: 1,
  modified: 1,
  props: { _aliases: aliases, _lists: ['tag'], ...extra },
})

const page = (id: string, aliases: string[], extra: Record<string, unknown> = {}): Block => ({
  id,
  content: textRuns(aliases[0] ?? ''),
  children: [],
  created: 1,
  modified: 1,
  props: { _aliases: aliases, _lists: ['page'], ...extra },
})

const record = (id: string, text: string, tags: string[], extra: Record<string, unknown> = {}): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  props: { _tags: tags, ...extra },
})

function deps(forest: Block[], extra: Partial<TriggerDeps> = {}): TriggerDeps {
  return {
    forest: () => forest,
    ctx: () => ({} as CtxKeys),
    keyHints: () => new Map(),
    shortcutHint: '↵ ⌥↵ ⇧↵',
    newPageAltHint: '',
    selfBlockId: () => null,
    refCount: () => 0,
    recentIds: () => [],
    slashAutomations: () => [],
    ...extra,
  }
}

test('## 空白切词 AND：跨所属标签/属性名值/正文命中，缺一词不命中', () => {
  const tMovie = tag('t-movie', ['电影'])
  const defDirector = mkPropDef('导演', 'text', {}, 'def-director')
  const inception = record('i-inc', '梦境嵌套', [tMovie.id], { 'def-director': '诺兰' })
  assert.equal(inception.props?._aliases, undefined, '实例无别名（正文与属性构成可搜内容）')
  const other = record('i-other', '梦境', [tMovie.id])
  const forest = [tMovie, defDirector, inception, other]

  const hit = hashResultOf('电影 诺兰 梦境', deps(forest), { instanceOnly: true })
  assert.deepEqual(hit.rows.map((r) => r.label), ['#梦境嵌套'], '三词分别落在标签/属性值/正文仍命中')

  const byPropName = hashResultOf('电影 导演 梦境', deps(forest), { instanceOnly: true })
  assert.deepEqual(byPropName.rows.map((r) => r.label), ['#梦境嵌套'], '属性名可搜')

  for (const q of ['电影 诺兰 不存在', '电影 梦境 缺席', '诺兰 梦境 缺少']) {
    const miss = hashResultOf(q, deps(forest), { instanceOnly: true })
    assert.equal(miss.rows.length, 0, `缺一词不命中：${q}`)
  }
})

test('多字段含拼音与引用显示名：daoyan / 引用目标名可命中', () => {
  const tMovie = tag('t-movie', ['电影'])
  const defDirector = mkPropDef('导演', 'text', {}, 'def-director')
  const target = page('p-target', ['盗梦空间'])
  const refOnly: Block = {
    id: 'i-ref',
    content: [{ t: 'ref', id: 'r1', to: target.id }],
    children: [],
    created: 1,
    modified: 1,
    props: { _tags: [tMovie.id], 'def-director': '诺兰' },
  }
  const forest = [tMovie, defDirector, target, refOnly]
  const pinyin = hashResultOf('电影 daoyan 诺兰', deps(forest), { instanceOnly: true })
  assert.ok(pinyin.rows.some((r) => r.pick?.kind === 'instance' && r.pick.id === refOnly.id), '属性名拼音参与 AND')

  const refHit = hashResultOf('电影 诺兰 盗梦空间', deps(forest), { instanceOnly: true })
  assert.ok(refHit.rows.some((r) => r.pick?.kind === 'instance' && r.pick.id === refOnly.id), '引用目标显示名参与 AND')
})

test('标签/页面/实例共存：按实际成员关系判定，## 与成员二级可见，普通 # 按 id 去重', () => {
  const tParent = tag('t-parent', ['电影'])
  const tSub = tag('t-sub', ['科幻'], { _tags: [tParent.id] })
  const pMember = page('p-member', ['盗梦空间'], { _tags: [tParent.id] })
  const forest = [tParent, tSub, pMember]

  const normal = hashResultOf('科幻', deps(forest))
  assert.equal(normal.rows.filter((r) => r.id.endsWith('/t-sub')).length, 1, '兼标签成员在普通 # 只出现一次')
  assert.equal(normal.rows.find((r) => r.id.endsWith('/t-sub'))?.group, 'retrieval/2-tag', '普通 # 归最高组标签')

  const double = hashResultOf('科幻', deps(forest), { instanceOnly: true })
  assert.ok(double.rows.some((r) => r.pick?.kind === 'instance' && r.pick.id === tSub.id), '兼标签的实例在 ## 仍可见')

  const pageNormal = hashResultOf('盗梦空间', deps(forest))
  assert.equal(pageNormal.rows.filter((r) => r.id.endsWith('/p-member')).length, 1, '兼页面成员的普通 # 按 id 去重')
  assert.equal(pageNormal.rows.find((r) => r.id.endsWith('/p-member'))?.group, 'retrieval/2-page')
  const pageDouble = hashResultOf('电影 盗梦空间', deps(forest), { instanceOnly: true })
  assert.ok(pageDouble.rows.some((r) => r.pick?.kind === 'instance' && r.pick.id === pMember.id), '页面成员在 ## 仍可见')

  const members = memberResultOf({ tagId: tParent.id, name: '电影' }, '科幻', {
    forest: () => forest,
    selfBlockId: () => null,
  })
  assert.ok(members.rows.some((r) => r.pick?.kind === 'instance' && r.pick.id === tSub.id), '成员二级仍可见兼标签实例')
})

test('排序：相关度优先、同等相关度标签优先，使用记录破平', () => {
  const fuzzyTag = tag('t-fuzzy', ['盗梦空间合集'])
  const exactPage = page('p-exact', ['盗梦空间'])
  const rows = hashResultOf('盗梦空间', deps([fuzzyTag, exactPage])).rows
  const order = rows.map((r) => r.group)
  assert.ok(order.indexOf('retrieval/2-page') < order.indexOf('retrieval/2-tag'), `精确页面名应压在模糊标签前：${JSON.stringify(rows.map((r) => [r.group, r.label]))}`)

  const sameTag = tag('t-same', ['电影A'])
  const samePage = page('p-same', ['电影B'])
  const sameRows = hashResultOf('电影', deps([samePage, sameTag])).rows
  assert.deepEqual(
    sameRows.filter((r) => r.group !== 'retrieval/3-new').map((r) => r.group),
    ['retrieval/2-tag', 'retrieval/2-page'],
    '同等相关度标签先于页面（混排）',
  )

  const tA = tag('ta', ['电影A'])
  const tB = tag('tb', ['电影B'])
  const ordered = hashResultOf('电影', deps([tA, tB], { recentIds: () => ['tb'] })).rows
  assert.deepEqual(ordered.filter((r) => r.pick?.kind === 'tag').map((r) => r.label), ['#电影B', '#电影A'], '同类同档按使用记录')

  const fuzzyTags = Array.from({ length: HASH_GROUP_CAP + 4 }, (_, i) => tag(`tf-${i}`, [`电影合集${i}`]))
  const exactPage2 = page('p-exact2', ['电影'])
  const truncated = hashResultOf('电影', deps([...fuzzyTags, exactPage2])).rows
  assert.equal(truncated[0]?.label, '#电影', '完整名称精确命中在分组截断前优先')
  assert.equal(truncated[0]?.group, 'retrieval/2-page')
  assert.equal(truncated.filter((r) => r.group === 'retrieval/2-tag').length, HASH_GROUP_CAP, '分组截断仍生效')
})

test('# 只检索标签与页面：页面/标签可按自身名称、所属标签、属性与正文命中，普通块仅因成员身份不入选', () => {
  const tMovie = tag('t-movie', ['电影'])
  const pByName = page('p-name', ['电影手册'])
  const pByContent: Block = {
    ...page('p-content', ['观影清单'], { _tags: [tMovie.id] }),
    content: textRuns('观影清单'),
  }
  // 页面内容命中：页面别名不匹配但正文包含查询词
  pByContent.content = [{ t: 'text', v: '电影收藏与整理' }]
  const tOwn: Block = { ...tag('t-own', ['电影标签']), props: { _aliases: ['电影标签'], _lists: ['tag'], _tags: ['t-movie'] } }
  const pMemberOnly: Block = page('p-member', ['盗梦空间'], { _tags: [tMovie.id] })
  const tMemberOnly: Block = { ...tag('t-child', ['科幻']), props: { _aliases: ['科幻'], _lists: ['tag'], _tags: ['t-movie'] } }
  const rOrdinary: Block = record('r-ordinary', '电影普通块', [tMovie.id])

  const rows = hashResultOf('电影', deps([tMovie, pByName, pByContent, tOwn, pMemberOnly, tMemberOnly, rOrdinary])).rows
  const ids = rows.map((r) => r.pick?.kind === 'tag' ? r.pick.id : '')
  assert.ok(ids.includes(tMovie.id), '标签自身名称命中')
  assert.ok(ids.includes(pByName.id), '页面名称命中')
  assert.ok(ids.includes(pByContent.id), '页面正文内容命中')
  assert.ok(ids.includes(tOwn.id), '兼成员的标签仍按自身名称可搜')
  assert.ok(ids.includes(pByContent.id), '兼成员的页面仍按自身内容可搜')
  assert.ok(ids.includes(pMemberOnly.id), '页面可按所属标签命中（符合资格的对象）')
  assert.ok(ids.includes(tMemberOnly.id), '标签可按所属标签命中（符合资格的对象）')
  assert.ok(!rows.some((r) => r.pick?.kind === 'instance'), '# 不再列普通成员实例行')
  assert.ok(!ids.includes(rOrdinary.id), '普通块仅因成员身份不入选 #')
})

test('## 尽到全部成员：普通块、页面、标签只要打了块标签都入选（含空查询与组合检索）', () => {
  const tMovie = tag('t-movie', ['电影'])
  const defDirector = mkPropDef('导演', 'text', {}, 'def-director')
  const pMember = page('p-member', ['盗梦空间'], { _tags: [tMovie.id], 'def-director': '诺兰' })
  const tMember = { ...tag('t-member', ['科幻']), props: { _aliases: ['科幻'], _lists: ['tag'], _tags: [tMovie.id] } }
  const rMember = record('r-member', '梦境嵌套', [tMovie.id], { 'def-director': '诺兰' })
  const pNon = page('p-non', ['无标签页'])
  const forest = [tMovie, defDirector, pMember, tMember, rMember, pNon]

  const all = hashResultOf('', deps(forest), { instanceOnly: true })
  const memberIds = all.rows.map((r) => (r.pick?.kind === 'instance' ? r.pick.id : ''))
  assert.ok(memberIds.includes(pMember.id), '页面成员入选 ##')
  assert.ok(memberIds.includes(tMember.id), '标签成员入选 ##')
  assert.ok(memberIds.includes(rMember.id), '普通块成员入选 ##')
  assert.ok(!memberIds.includes(pNon.id), '未打块标签的页面不是成员')

  const combo = hashResultOf('电影 导演 梦境', deps(forest), { instanceOnly: true })
  assert.deepEqual(combo.rows.map((r) => r.pick?.kind === 'instance' ? r.pick.id : ''), [rMember.id], '所属标签+属性名值+正文组合 AND')
  const pageCombo = hashResultOf('电影 导演 盗梦', deps(forest), { instanceOnly: true })
  assert.deepEqual(pageCombo.rows.map((r) => r.pick?.kind === 'instance' ? r.pick.id : ''), [pMember.id], '页面成员同样可按标签+属性+自身名组合命中')

  const miss = hashResultOf('没有任何命中词', deps(forest), { instanceOnly: true })
  assert.equal(miss.rows.length, 0, '无匹配为空，不新建也不降级 #')
  assert.ok(!miss.rows.some((r) => r.pick?.kind === 'newTag' || r.pick?.kind === 'newObj'), '## 无新建行')
})

test('@ / # / ## 同口径：属性名、可选值可读名、所属标签与正文多词 AND（页面/标签/普通成员）', () => {
  const tAnime = tag('t-anime', ['番剧'])
  const defStatus = mkPropDef('状态', 'select', { _choices: [{ id: 'c-watch', label: '在看' }] }, 'def-status')
  const pageMember = page('p-yaku', ['葬送的芙莉莲'], { _tags: [tAnime.id], 'def-status': 'c-watch' })
  pageMember.content = textRuns('葬送')
  const tagMember = tag('t-fi', ['魔族'], { _tags: [tAnime.id], 'def-status': 'c-watch' })
  tagMember.content = textRuns('葬送')
  const ordinary = record('r-fi', '葬送', [tAnime.id], { 'def-status': 'c-watch' })
  const forest = [tAnime, defStatus, pageMember, tagMember, ordinary]
  const targetIds = new Set([pageMember.id, tagMember.id, ordinary.id])
  const mentionDeps = {
    forest: () => forest,
    selfBlockId: () => null,
    refCount: () => 0,
    newPageAltHint: '',
    recentIds: () => [],
  }
  const atIdsOf = (q: string): string[] =>
    mentionRows(q, mentionDeps)
      .map((r) => (r.pick?.kind === 'page' || r.pick?.kind === 'tag' || r.pick?.kind === 'block' ? r.pick.id : ''))
      .filter((id) => targetIds.has(id))
  const hashIdsOf = (q: string): string[] =>
    hashResultOf(q, deps(forest)).rows
      .map((r) => (r.pick?.kind === 'tag' ? r.pick.id : ''))
      .filter((id) => targetIds.has(id))
  const doubleIdsOf = (q: string): string[] =>
    hashResultOf(q, deps(forest), { instanceOnly: true }).rows
      .map((r) => (r.pick?.kind === 'instance' ? r.pick.id : ''))
      .filter((id) => targetIds.has(id))

  for (const q of ['状态', '在看', '番剧', '状态 在看', '番剧 状态 在看 葬送', '状态 在看 葬送', '番剧 葬送']) {
    const at = new Set(atIdsOf(q))
    assert.deepEqual([...at].sort(), ['p-yaku', 'r-fi', 't-fi'].sort(), `@ 应命中全部三类对象：${q}`)
    assert.deepEqual(hashIdsOf(q).sort(), ['p-yaku', 't-fi'].sort(), `# 仅页面/标签且与 @ 同口径：${q}`)
    assert.deepEqual(doubleIdsOf(q).sort(), ['p-yaku', 'r-fi', 't-fi'].sort(), `## 成员（含页面/标签）与 @ 同口径：${q}`)
  }
})

test('@ / # / ## 同口径：行内 #番剧 提及与 _belongsTo 所属标签也进同一投影', () => {
  const tAnime = tag('t-anime', ['番剧'])
  const tSeason = tag('t-season', ['季度'])
  const defStatus = mkPropDef('状态', 'text', {}, 'def-status')
  const pageInline = page('p-inline', ['行内页'], { 'def-status': '在看' })
  pageInline.content = [
    { id: 'r1', t: 'ref', to: tAnime.id, flavor: 'tag' },
    { t: 'text', v: ' 葬送' },
  ]
  const tagBelongs = tag('t-child', ['子标签'], { _tags: [tAnime.id], _belongsTo: [tSeason.id], 'def-status': '在看' })
  tagBelongs.content = textRuns('葬送')
  const ordinaryBelongs = record('r-belongs', '葬送', [], { _belongsTo: [tSeason.id], 'def-status': '在看' })
  const forest = [tAnime, tSeason, defStatus, pageInline, tagBelongs, ordinaryBelongs]
  const mentionDeps = {
    forest: () => forest,
    selfBlockId: () => null,
    refCount: () => 0,
    newPageAltHint: '',
    recentIds: () => [],
  }
  const atHit = (q: string, id: string): boolean =>
    mentionRows(q, mentionDeps).some((r) =>
      (r.pick?.kind === 'page' || r.pick?.kind === 'tag' || r.pick?.kind === 'block' || r.pick?.kind === 'instance') &&
      r.pick.id === id,
    )
  for (const q of ['番剧', '季度 葬送', '季度 状态 在看 葬送']) {
    const id = q === '番剧' ? pageInline.id : tagBelongs.id
    assert.ok(atHit(q, id), `@ 同口径命中行内标签/归属标签：${q}`)
    assert.ok(hashResultOf(q, deps(forest)).rows.some((r) => r.pick?.kind === 'tag' && r.pick.id === id), `# 同口径：${q}`)
    if (q !== '番剧') {
      assert.ok(
        hashResultOf(q, deps(forest), { instanceOnly: true }).rows.some(
          (r) => r.pick?.kind === 'instance' && r.pick.id === id,
        ),
        `## 同口径（_belongsTo 成员）：${q}`,
      )
    }
  }
})
