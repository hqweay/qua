import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../../src/core/model/model.ts'
import { identityNameHits } from '../../src/core/search/identity-name.ts'

function pageOf(alias: string, content = '', lists: ('page' | 'tag')[] = ['page']) {
  return mkBlock(content, { props: { _aliases: [alias], _lists: lists } })
}

test('顶组只收页/标签的名字命中：普通具名块与描述命中不进', () => {
  const page = pageOf('项目计划', '说明')
  const tag = pageOf('项目', '', ['tag'])
  const ordinary = mkBlock('普通块', { props: { _aliases: ['项目笔记'] } })
  const described = pageOf('说明页', '项目说明')
  const hits = identityNameHits([described, ordinary, page, tag], '项目', 10)
  assert.deepEqual(hits.map((h) => h.block.id), [tag.id, page.id], '只留名字命中的页/标签，不按描述/普通块捞')
  assert.equal(hits[0]!.exact, true, '逐字地址在前')
})

test('顶组排名：逐字优先、分数次之、页在标签前，去重并遵守 limit', () => {
  const tagNamed = pageOf('项目', '', ['tag'])
  const tagLong = pageOf('项目计划', '', ['tag'])
  const tagTie = pageOf('项目甲', '', ['tag'])
  const pageTie = pageOf('项目乙', '说明')
  const dup = identityNameHits([tagNamed, tagNamed, tagLong], '项目', 10)
  assert.deepEqual(dup.map((h) => h.block.id), [tagNamed.id, tagLong.id], '同一 id 只出一次，否则会遮住后面的真实命中')
  const tied = identityNameHits([tagTie, pageTie], '项目', 10)
  assert.deepEqual(tied.map((h) => h.block.id), [pageTie.id, tagTie.id], '同非逐字时页在标签前')
  const limited = identityNameHits([tagTie, pageTie], '项目', 1)
  assert.deepEqual(limited.map((h) => h.block.id), [pageTie.id], 'limit 截断发生在排序之后')
})

test('顶组判据与 @ 同源：别名/拼音名字命中，软删不算；模糊子序不进顶组', () => {
  const page = pageOf('今天很重要', '说明')
  const deleted = pageOf('今天', '软删', ['tag'])
  deleted.props = { ...deleted.props, _deletedAt: 1 }
  const pinyinHits = identityNameHits([page, deleted], 'jt', 10)
  assert.deepEqual(pinyinHits.map((h) => h.block.id), [page.id], '拼音首字母名字命中在顶组，逐字地址不因软删复活')
  const english = pageOf('How I Learned to Stop Worrying and Love the Bomb', '说明')
  assert.deepEqual(identityNameHits([english], 'LONGTARGET', 10), [], '严格档不含子序：长英文页名不能把正文命中挤下去')
})
