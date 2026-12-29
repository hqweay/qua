import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLocale } from '../src/core/infra/msg.ts'
import { isRelationPath, RELATION_PATHS, type RelationPath } from '../src/core/query/relation-path.ts'
import { tagPathRow } from '../src/core/query/query-tree.ts'
import { TAG_PATHS } from '../src/core/query/tag-paths.ts'
import { REFERENCE_KINDS } from '../src/core/relations/relations.ts'
import { dirHitOptions, type DirOption } from '../src/ui/chrome/dir-pick.ts'
import { queryChips } from '../src/ui/query/query-builder.ts'
import { relationChoice, relationExample, relationLabel, relationOptions, tagPathOrder } from '../src/ui/query/relation-menu.ts'
import { tagPathActions } from '../src/ui/query/relation-picker.ts'

const oldPaths: RelationPath[] = [
  'children', 'descendants', 'secondBacklinks', 'memberBacklinks', 'relatedBacklinks', 'backlinkContents', 'descendantBacklinks',
]
const allIds = Object.keys(RELATION_PATHS).filter(isRelationPath)
const flatten = (options: readonly DirOption[]): DirOption[] => options.flatMap((item) => item.children ? flatten(item.children) : [item])
const sorted = (ids: readonly string[]) => [...ids].sort()

test('scopes contain the exact reachable leaves once', () => {
  const any = flatten(relationOptions('any'))
  const block = flatten(relationOptions('block'))
  const tag = flatten(relationOptions('tag'))
  const refs = ['all', ...REFERENCE_KINDS]
  assert.deepEqual(sorted(any.map((item) => item.id)), sorted(refs))
  assert.deepEqual(sorted(block.map((item) => item.id)), sorted([...refs, ...oldPaths]))
  assert.deepEqual(sorted(tag.map((item) => item.id)), sorted([...refs, 'tagged', ...allIds]))
  for (const items of [any, block, tag]) {
    assert.equal(new Set(items.map((item) => item.id)).size, items.length)
    assert.ok(items.every((item) => !item.disabled))
  }
  assert.equal(any.length, 5)
  assert.equal(block.length, 12)
  assert.equal(tag.length, 30)
  assert.ok(relationOptions('block').every((item) => !item.children))
})

test('tag shortcuts and directory search reach the intended choices', () => {
  const tag = relationOptions('tag')
  assert.deepEqual(tag.slice(0, 4).map((item) => item.id), ['pageDescendants', 'pageChildren', 'tagInline', 'tagged'])
  const idsFor = (query: string) => dirHitOptions(tag, query).map((item) => item.id)
  for (const [query, expected] of [
    ['第一层', ['pageChildren']],
    ['隔一层', ['secondBacklinks', 'secondAliasBacklinks', 'secondBlockBacklinks']],
    ['属性', ['tagProperty', 'tagBlockProperty', 'aliasBacklinkProperties', 'aliasProperties']],
    ['子标签', ['tagParents', 'tagBacklinks']],
    ['全部', ['pageDescendants', 'descendants']],
    ['正文', ['tagInline', 'pageInlineAliases', 'pageInlineBlocks', 'inline']],
  ] as const) {
    const hits = idsFor(query)
    for (const id of expected) assert.ok(hits.includes(id), `${query} should reach ${id}`)
  }
})

test('the checklist has exactly the tag paths, distinct from direct references and the tag itself', () => {
  assert.deepEqual(sorted(tagPathOrder), sorted(Object.keys(TAG_PATHS)))
  const actions = tagPathActions([], () => assert.fail('building a menu must not apply it'))
  const options = relationOptions('tag', actions)
  const [multi, all] = options.slice(4, 6)
  assert.equal(multi?.id, 'multiPaths')
  assert.equal(multi?.label, '多选范围')
  assert.ok(multi?.form)
  assert.equal(all?.id, 'allPaths')
  assert.equal(all?.label, '全部')
  assert.equal(all?.hint, '17 个范围')
  assert.ok(dirHitOptions(options, '多选').some((item) => item.id === 'multiPaths'))
  assert.ok(dirHitOptions(options, '全部').some((item) => item.id === 'all'))
  for (const scope of ['any', 'block'] as const) {
    assert.deepEqual(relationOptions(scope, actions), relationOptions(scope))
  }
})

test('one, ten and all ranges reopen as one choice and one summary in both languages', () => {
  try {
    for (const locale of ['zh', 'en'] as const) {
      setLocale(locale)
      for (const [count, current, zh, en] of [
        [1, 'pageDescendants', '页面里的全部笔记', relationLabel('pageDescendants')],
        [10, 'multiPaths', '已选 10 个范围', '10 selected'],
        [17, 'allPaths', '全部 17 个范围', 'All 17 options'],
      ] as const) {
        const paths = tagPathOrder.slice(0, count)
        const row = tagPathRow('anime', paths)
        assert.ok(row)
        const label = locale === 'zh' ? zh : en
        assert.deepEqual(relationChoice(row), { current, label })
        const refs = paths.map((path) => ({ related: { to: 'anime', path } }))
        const where = count === 1 ? refs[0]! : { any: refs }
        assert.deepEqual(queryChips({ where }, [], undefined, () => '番剧'), [`番剧 · ${label}`])
        if (count > 1) assert.equal(tagPathActions(paths, () => {})[0]!.hint, label)
      }
    }
  } finally {
    setLocale('zh')
  }
})

test('all leaf labels exist in both locales and Chinese avoids internal jargon', () => {
  const leafIds = [...allIds, ...REFERENCE_KINDS, 'all', 'tagged']
  for (const locale of ['zh', 'en'] as const) {
    setLocale(locale)
    for (const id of leafIds) {
      const label = relationLabel(id)
      assert.ok(label.trim(), `${locale} label ${id}`)
      assert.notEqual(label, `ui.query.path.${id}`)
      assert.notEqual(label, `ui.query.refkind.${id}`)
    }
  }
  setLocale('zh')
  for (const id of leafIds) assert.doesNotMatch(relationLabel(id), /递归|反链|内联|别名|二跳|父块|子块/)
})

test('complex explanations describe weekly page and recap, and match the option tip', () => {
  const paths: RelationPath[] = [
    'secondBacklinks', 'aliasBacklinkProperties', 'recursiveBlockBacklinks',
    'recursiveAliasBacklinks', 'secondAliasBacklinks', 'secondBlockBacklinks',
  ]
  const leaves = flatten(relationOptions('tag'))
  for (const path of paths) {
    const explanation = relationExample(path)
    const option = leaves.find((item) => item.id === path)
    assert.ok(explanation?.includes('周报'))
    assert.ok(explanation?.includes('摘记'))
    assert.equal(option?.tip, explanation)
  }
})

test('chip text uses the same relation label as the menu', () => {
  const path: RelationPath = 'secondAliasBacklinks'
  const chips = queryChips(
    { where: { related: { to: 'target', path } } },
    [],
    undefined,
    (id) => id === 'target' ? '番剧' : id,
  )
  assert.deepEqual(chips, [`番剧 · ${relationLabel(path)}`])
})
