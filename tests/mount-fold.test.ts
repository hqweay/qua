/**
 * 反链／成员栏首行折叠的纯逻辑：
 *   · 首行默认折，正文只有一枚块引用（可附块标签）时默认展开；
 *   · 第二层起用正文折叠表，首行的手动状态只进会话记忆、不写正文；
 *   · 差量拆分后首行位与共享位互不串。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block } from '../src/core/index.ts'
import {
  firstLineDefaultFolded,
  firstLineFoldKey,
  foldNewNamedRows,
  mergeOutlineFirstLineFolds,
  splitFoldDeltaByFirstLine,
  withoutFoldIds,
} from '../src/core/views/mount-fold.ts'

const ref = (to = 'target'): { id: string; t: 'ref'; to: string } => ({
  id: `r-${to}`,
  t: 'ref',
  to,
})

const withChild = (block: Block): Block => {
  block.children.push(mkBlock('子块'))
  return block
}

test('首行默认：有可收内容先折；正文只有一枚块引用（可附块标签）才默认展开', () => {
  assert.equal(firstLineDefaultFolded(withChild(mkBlock('正文有字'))), true)
  assert.equal(firstLineDefaultFolded(withChild(mkBlock([ref()]))), false, '仅一枚块引用 ⇒ 摊开')
  assert.equal(
    firstLineDefaultFolded(withChild(mkBlock([ref(), { id: 't1', t: 'text', v: ' ' }] as never))),
    false,
    '引用后的空白不算字',
  )
  assert.equal(
    firstLineDefaultFolded(
      withChild(mkBlock([ref()], { props: { _tags: ['tag-id'] } })),
    ),
    false,
    '可附块标签（_tags）仍按一枚块引用展开',
  )
  assert.equal(firstLineDefaultFolded(withChild(mkBlock([]))), true, '空正文有子块 ⇒ 默认折')
  assert.equal(firstLineDefaultFolded(mkBlock([ref()])), false, '叶子没有可收的东西，不记折叠')
  assert.equal(firstLineDefaultFolded(mkBlock('正文有字')), false, '叶子不记折叠')
})

test('首行只有块标签（无自身正文）的成员默认摊开：折了只剩一枚标签，读不到这一条', () => {
  assert.equal(
    firstLineDefaultFolded(withChild(mkBlock([], { props: { _tags: ['tag-id'] } }))),
    false,
    '空正文 + 有子块 + 有标签 ⇒ 摊开',
  )
  assert.equal(
    firstLineDefaultFolded(withChild(mkBlock('有正文', { props: { _tags: ['tag-id'] } }))),
    true,
    '有自身正文的成员照旧默认折',
  )
  assert.equal(firstLineDefaultFolded(withChild(mkBlock([]))), true, '无标签的空正文照旧默认折')
})

test('单枚行内标签或日期引用默认折叠，手动展开优先于默认值', () => {
  const tag = withChild(mkBlock([{ ...ref('tag'), flavor: 'tag' }]))
  const capsule = withChild(mkBlock([{ ...ref('tag3'), flavor: 'obj' }]))
  const date = withChild(mkBlock([{ ...ref('day'), date: '2026-12-21' }]))
  assert.equal(firstLineDefaultFolded(tag), true)
  assert.equal(firstLineDefaultFolded(capsule), true, '显式实例胶囊同提及：首行默认折')
  assert.equal(firstLineDefaultFolded(date), true)
  assert.deepEqual(mergeOutlineFirstLineFolds({}, [tag], () => false), {})
})

test('firstLineDefaultFolded：可见字/多枚引用/其它原子都不是单引用', () => {
  assert.equal(firstLineDefaultFolded(withChild(mkBlock([{ id: 'x', t: 'text', v: '见' }, ref()] as never))), true)
  assert.equal(firstLineDefaultFolded(withChild(mkBlock([ref('a'), ref('b')] as never))), true)
  assert.equal(
    firstLineDefaultFolded(
      withChild(mkBlock([ref(), { id: 'l1', t: 'link', v: 'x', url: 'https://e.com' }] as never)),
    ),
    true,
  )
})

test('mergeOutlineFirstLineFolds：第二层取正文，首行按手动记忆 → 默认规则覆盖', () => {
  const collapsedDefault = withChild(mkBlock('有关联字'))
  const refOnly = withChild(mkBlock([ref()]))
  const child = collapsedDefault.children[0]!
  const main = { [collapsedDefault.id]: true, [refOnly.id]: true, [child.id]: true, stale: true as const }

  const initial = mergeOutlineFirstLineFolds(main, [collapsedDefault, refOnly], () => undefined)
  assert.equal(initial[collapsedDefault.id], true, '正文里有字 ⇒ 首行默认折')
  assert.equal(initial[refOnly.id], undefined, '仅一枚引用 ⇒ 首行默认展开（正文的收起位不算）')
  assert.equal(initial[child.id], true, '第二层读正文那份')
  assert.equal(initial.stale, true, '正文其它块的位一并带上，不改写')

  const remembered = mergeOutlineFirstLineFolds(main, [collapsedDefault, refOnly], (id) =>
    id === collapsedDefault.id ? false : id === refOnly.id ? true : undefined,
  )
  assert.equal(remembered[collapsedDefault.id], undefined, '手动展开覆盖默认折')
  assert.equal(remembered[refOnly.id], true, '手动收起覆盖默认展开')
  assert.equal(remembered[child.id], true, '第二层不受首行手动态影响')
})

test('withoutFoldIds：身体折叠表不借首行的位', () => {
  const filtered = withoutFoldIds({ a: true, b: true }, new Set(['a']))
  assert.deepEqual(filtered, { b: true })
  assert.deepEqual(withoutFoldIds(undefined, new Set(['a'])), {})
})

test('splitFoldDeltaByFirstLine：首行只进会话，第二层才交给正文；首行身体位不写回', () => {
  const { firstLine, shared } = splitFoldDeltaByFirstLine(
    {
      folded: { root: false, deep: true },
      bodyFolded: { root: true, deep: true },
    },
    new Set(['root']),
  )
  assert.deepEqual(firstLine, { root: false })
  assert.deepEqual(shared, { folded: { deep: true }, bodyFolded: { deep: true } })
})

test('firstLineFoldKey：库/页面位置/栏/块任一不同都分开记', () => {
  assert.equal(firstLineFoldKey('lib', 'center:p', 'refs', 'b'), 'lib\u0000center:p\u0000refs\u0000b')
  assert.notEqual(firstLineFoldKey('lib', 'center:p', 'refs', 'b'), firstLineFoldKey('lib', 'center:p', 'members', 'b'))
  assert.notEqual(
    firstLineFoldKey('lib', 'dock:left:home:b', 'refs', 'b'),
    firstLineFoldKey('lib', 'dock:right:home:b', 'refs', 'b'),
  )
  assert.notEqual(firstLineFoldKey('lib1', 'center:p', 'refs', 'b'), firstLineFoldKey('lib2', 'center:p', 'refs', 'b'))
})

test('页面和标签的别名本身就是标题，只有标签和空白子行也默认折叠，重画保留手动展开', () => {
  for (const list of ['page', 'tag'] as const) {
    const row = mkBlock('', { props: { _lists: [list], _aliases: ['番剧'], _tags: ['分类'] } })
    row.children.push(mkBlock(''))
    assert.equal(firstLineDefaultFolded(row), true)
    assert.deepEqual(foldNewNamedRows({ roots: [] }, [row]), { [row.id]: true })
    assert.deepEqual(foldNewNamedRows({ roots: [row] }, [row]), {})
    assert.deepEqual(mergeOutlineFirstLineFolds({}, [row], () => false), {})
  }
})
