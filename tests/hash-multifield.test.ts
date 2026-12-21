/**
 * `#` / `##` 多字段 AND 检索、实际成员关系与共存分组（纯内存，无 DB）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { textRuns, type Block, type CtxKeys } from '../src/core/index.ts'
import { mkPropDef } from '../src/core/props/props.ts'
import { hashResultOf, memberResultOf, type TriggerDeps } from '../src/app/retrieval/triggers.ts'
import { HASH_GROUP_CAP } from '../src/app/retrieval/hash-ranking.ts'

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

test('排序：完整名称精确命中优先于模糊标签，其后标签>页面>实例并保留使用记录破平', () => {
  const fuzzyTag = tag('t-fuzzy', ['盗梦空间合集'])
  const exactPage = page('p-exact', ['盗梦空间'])
  const inst = record('i-m', '盗梦空间', ['t-fuzzy'])
  const rows = hashResultOf('盗梦空间', deps([fuzzyTag, exactPage, inst])).rows
  const order = rows.map((r) => r.group)
  assert.ok(order.indexOf('retrieval/2-page') < order.indexOf('retrieval/2-tag'), `精确页面名应压在模糊标签前：${JSON.stringify(rows.map((r) => [r.group, r.label]))}`)

  const tA = tag('ta', ['电影A'])
  const tB = tag('tb', ['电影B'])
  const ordered = hashResultOf('电影', deps([tA, tB], { recentIds: () => ['tb'] })).rows
  assert.deepEqual(ordered.filter((r) => r.pick?.kind === 'tag').map((r) => r.label), ['#电影B', '#电影A'], '同类同档按使用记录')

  const fuzzyTags = Array.from({ length: HASH_GROUP_CAP + 4 }, (_, i) => tag(`tf-${i}`, [`盗梦空间合集${i}`]))
  const exactInst = record('i-exact', '简介', [fuzzyTags[0]!.id], { _aliases: ['盗梦空间'] })
  const truncated = hashResultOf('盗梦空间', deps([...fuzzyTags, exactInst])).rows
  assert.equal(truncated[0]?.label, '#盗梦空间', '完整名称精确命中在分组截断前优先')
  assert.equal(truncated.filter((r) => r.group === 'retrieval/2-tag').length, HASH_GROUP_CAP, '分组截断仍生效')
})
