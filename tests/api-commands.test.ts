/**
 * 机器接口两条查询/写入命令的模型层验收：
 * resolver 矩阵（BlockRef/NameRef × create/read、专属优先、多义报错、journal 父块正文不动）、
 * 坏值整单零写入、created 首插非空二插空、find 前后零增量。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import {
  choicesOf,
  flatten,
  hasList,
  journalId,
  mkBlock,
  mkPropDef,
  plainText,
  prop,
  setChoices,
} from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { apiCommands } from '../src/app/commands/api.ts'

const page = (id: string, name: string): Block => {
  // 真页的正文＝名字（mkPageBlock 同形）；空正文页会被当空块占位、触发接管
  const b = mkBlock(name, { props: { _aliases: [name], _lists: ['page'], _display: 'alias' } })
  b.id = id
  return b
}
const tag = (id: string, name: string): Block =>
  mkBlock(name, { props: { _aliases: [name], _lists: ['tag'] } })

function setup(extra: Block[] = []) {
  const inbox = page('page-inbox', '收件箱')
  const clipTag = tag('tag-clip', '剪藏')
  clipTag.id = 'tag-clip'
  const srcDef = mkPropDef('来源', 'text', {}, 'def-src')
  const statusDef = mkPropDef('状态', 'select', {}, 'def-status')
  setChoices(statusDef, [{ id: 'c-todo', label: '待' }])
  const numDef = mkPropDef('评分', 'number', {}, 'def-num')
  const refDef = mkPropDef('关联', 'ref', {}, 'def-ref')
  const noteGlobal = mkPropDef('备注', 'text', {}, 'def-note-g')
  const noteExcl = mkPropDef('备注', 'text', { _exclusiveTo: 'tag-clip' }, 'def-note-x')
  const dup1 = mkPropDef('重名', 'text', {}, 'def-dup1')
  const dup2 = mkPropDef('重名', 'text', {}, 'def-dup2')
  const blocks = [inbox, clipTag, srcDef, statusDef, numDef, refDef, noteGlobal, noteExcl, dup1, dup2, ...extra]
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  const cmds = apiCommands({
    kb,
    runMachine: (fn) => {
      const r = kb.tx(fn, { origin: 'machine' })
      return { ops: r.ops, result: r.result }
    },
    proposeRun: () => {
      throw new Error('propose-run is not part of this fixture')
    },
  })
  const totalBlocks = () => flatten({ roots: kb.roots() }).length
  return { cmds, kb, inbox, clipTag, srcDef, statusDef, totalBlocks }
}

test('insert：parent alias 已存在 ⇒ 复用页、parentCreated=false、多根同挂标签与属性', () => {
  const { cmds, kb, inbox } = setup()
  const r = cmds.apiInsertMarkdown({
    markdown: '# 标题\n正文行',
    parent: { alias: '收件箱' },
    tags: [{ name: '剪藏' }],
    props: { 来源: 'https://a.b/1' },
  })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.equal(r.created.parentCreated, false)
  assert.deepEqual(r.created.tags, [], '已有标签不算新建')
  assert.equal(r.unsupported.length, 0)
  const roots = r.rootIds.map((id) => kb.get(id)!)
  assert.equal(roots.length, 1)
  assert.equal(kb.parentOf(roots[0]!.id)?.id, inbox.id)
  assert.deepEqual(prop(roots[0]!, '_tags'), ['tag-clip'])
  assert.equal(prop(roots[0]!, 'def-src'), 'https://a.b/1')
  assert.equal(plainText(roots[0]!.children[0]!.content), '正文行')
})

test('insert：mode outline 时段落不写 p、document 与缺省保 p；非法 mode 拒', () => {
  const { cmds, kb } = setup()
  const md = '# 题\n正文一段'
  const r1 = cmds.apiInsertMarkdown({ markdown: md, parent: { alias: '收件箱' }, mode: 'outline' })
  assert.equal(r1.ok, true)
  if (!r1.ok) return
  assert.equal(prop(kb.get(r1.rootIds[0]!)!.children[0]!, '_style'), undefined, 'outline：段落落缺省块')
  const r2 = cmds.apiInsertMarkdown({ markdown: md, parent: { alias: '收件箱' }, mode: 'document' })
  assert.equal(r2.ok, true)
  if (!r2.ok) return
  assert.equal(prop(kb.get(r2.rootIds[0]!)!.children[0]!, '_style'), 'p', 'document：段落保 p')
  const r3 = cmds.apiInsertMarkdown({ markdown: md, parent: { alias: '收件箱' } })
  assert.equal(r3.ok, true)
  if (!r3.ok) return
  assert.equal(prop(kb.get(r3.rootIds[0]!)!.children[0]!, '_style'), 'p', '缺省保 p（存量行为不变）')
  const bad = cmds.apiInsertMarkdown({ markdown: md, parent: { alias: '收件箱' }, mode: 'weird' })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.error.code, 'bad-args')
})

test('insert：接管到带 p 样式的空页且 mode=outline ⇒ 旧 p 不残留（与粘贴同一归并）', () => {
  const blankP = mkBlock('', { props: { _aliases: ['空段落页'], _lists: ['page'], _display: 'alias', _style: 'p' } })
  blankP.id = 'page-blankp'
  const { cmds, kb } = setup([blankP])
  const r = cmds.apiInsertMarkdown({ markdown: '正文一段', parent: { alias: '空段落页' }, mode: 'outline' })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.deepEqual(r.rootIds, ['page-blankp'], '空页被接管（同一归并路径）')
  assert.equal(prop(kb.get('page-blankp')!, '_style'), undefined, 'outline 首块无样式 ⇒ 旧 p 删干净')
  assert.equal(plainText(kb.get('page-blankp')!.content), '正文一段')
})

test('insert：parent alias 不存在 ⇒ 建页；parent date ⇒ 建 journal 且正文一字未动', () => {
  const { cmds, kb } = setup()
  const r1 = cmds.apiInsertMarkdown({ markdown: 'x', parent: { alias: '新页甲' } })
  assert.equal(r1.ok, true)
  if (r1.ok) assert.equal(r1.created.parentCreated, true)
  const made = kb.resolveAlias('新页甲')!
  assert.ok(hasList(made, 'page'), '建成的是页（露面）')

  const date = '2026-12-09'
  const r2 = cmds.apiInsertMarkdown({ markdown: '今日剪藏', parent: { date } })
  assert.equal(r2.ok, true)
  const day = kb.journalDay(date)!
  assert.equal(prop(day, '_date'), date)
  assert.deepEqual(day.content, [], 'journal 父块正文未被写入')
  if (r2.ok) {
    assert.equal(r2.created.parentCreated, true)
    assert.equal(kb.parentOf(r2.rootIds[0]!)?.id, day.id)
  }
  // 二插同日 ⇒ 不再算新建
  const r3 = cmds.apiInsertMarkdown({ markdown: '又一条', parent: { date } })
  assert.equal(r3.ok, true)
  if (r3.ok) assert.equal(r3.created.parentCreated, false)
  assert.equal(kb.journalDay(date)!.id, journalId(date), '一天一块')
})

test('insert：parent id 不存在 ⇒ not-found 且零写入', () => {
  const { cmds, totalBlocks } = setup()
  const before = totalBlocks()
  const r = cmds.apiInsertMarkdown({ markdown: 'x', parent: { id: 'missing-block' } })
  assert.equal(r.ok, false)
  if (!r.ok) assert.equal(r.error.code, 'not-found')
  assert.equal(totalBlocks(), before)
})

test('insert：tags name 首插建标签进 created，二插为空', () => {
  const { cmds, kb } = setup()
  const a = cmds.apiInsertMarkdown({ markdown: '一', parent: { alias: '收件箱' }, tags: ['新标签'] })
  assert.equal(a.ok, true)
  if (a.ok) assert.deepEqual(a.created.tags, ['新标签'])
  const tagBlock = kb.findTag('新标签')!
  assert.ok(tagBlock, '标签块已建')
  assert.deepEqual(prop(kb.get(a.ok ? a.rootIds[0]! : '')!, '_tags'), [tagBlock.id])

  const b = cmds.apiInsertMarkdown({ markdown: '二', parent: { alias: '收件箱' }, tags: [{ name: '新标签' }] })
  assert.equal(b.ok, true)
  if (b.ok) assert.deepEqual(b.created.tags, [])
})

test('insert：select 按名建选项进 created、值存记录 id；按 id 命中已有', () => {
  const { cmds, kb, statusDef } = setup()
  const r = cmds.apiInsertMarkdown({
    markdown: 'x',
    parent: { alias: '收件箱' },
    props: { 状态: '进行中' },
  })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.deepEqual(r.created.choices, [{ prop: '状态', label: '进行中' }])
  const root = kb.get(r.rootIds[0]!)!
  const val = prop(root, 'def-status') as string
  assert.equal(choicesOf(kb.get('def-status')!).find((c) => c.id === val)?.label, '进行中')

  const r2 = cmds.apiInsertMarkdown({
    markdown: 'y',
    parent: { alias: '收件箱' },
    props: { 状态: { id: 'c-todo' } },
  })
  assert.equal(r2.ok, true)
  if (r2.ok) {
    assert.deepEqual(r2.created.choices, [])
    assert.equal(prop(kb.get(r2.rootIds[0]!)!, 'def-status'), 'c-todo')
  }
  assert.equal(statusDef.id, 'def-status')
})

test('insert：专属定义优先（本次标签命中 owner）、多义报错、坏值与超基数整单零写入', () => {
  const { cmds, kb, totalBlocks } = setup()
  const withTag = cmds.apiInsertMarkdown({
    markdown: 'x', parent: { alias: '收件箱' }, tags: ['剪藏'], props: { 备注: '专属值' },
  })
  assert.equal(withTag.ok, true)
  if (withTag.ok) {
    const root = kb.get(withTag.rootIds[0]!)!
    assert.equal(prop(root, 'def-note-x'), '专属值', '专属定义优先')
    assert.equal(prop(root, 'def-note-g'), undefined)
  }
  const noTag = cmds.apiInsertMarkdown({ markdown: 'x', parent: { alias: '收件箱' }, props: { 备注: '全局值' } })
  assert.equal(noTag.ok, true)
  if (noTag.ok) assert.equal(prop(kb.get(noTag.rootIds[0]!)!, 'def-note-g'), '全局值')

  const before = totalBlocks()
  const amb = cmds.apiInsertMarkdown({ markdown: 'x', parent: { alias: '收件箱' }, props: { 重名: 'v' } })
  assert.equal(amb.ok, false)
  if (!amb.ok) assert.equal(amb.error.code, 'ambiguous')

  const bad = cmds.apiInsertMarkdown({ markdown: 'x', parent: { alias: '收件箱' }, props: { 评分: 'abc' } })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.error.code, 'invalid-value')

  const card = cmds.apiInsertMarkdown({ markdown: 'x', parent: { alias: '收件箱' }, props: { 状态: ['待', '进行中'] } })
  assert.equal(card.ok, false)
  if (!card.ok) assert.equal(card.error.code, 'invalid-value')

  const unknown = cmds.apiInsertMarkdown({ markdown: 'x', parent: { alias: '收件箱' }, props: { 不存在: 'v' } })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.equal(unknown.error.code, 'not-found')

  assert.equal(totalBlocks(), before, '四次失败零写入')
})

test('insert：ref 属性 alias 建页并存页 id；空块接管首根', () => {
  const blank = mkBlock('')
  blank.id = 'blank-1'
  const { cmds, kb } = setup([blank])
  const r = cmds.apiInsertMarkdown({
    markdown: '接管行',
    parent: { id: 'blank-1' },
    props: { 关联: { alias: '关联页' } },
  })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.deepEqual(r.rootIds, ['blank-1'])
  assert.equal(plainText(kb.get('blank-1')!.content), '接管行')
  const linked = kb.resolveAlias('关联页')!
  assert.ok(linked, 'ref alias 建页')
  assert.equal(prop(kb.get('blank-1')!, 'def-ref'), linked.id)
})

test('insert：表格落成大纲表格容器并激活看法，不再报 unsupported', () => {
  const { cmds, kb } = setup()
  const r = cmds.apiInsertMarkdown({
    markdown: '| a | b |\n| --- | --- |\n| 1 | 2 |',
    parent: { alias: '收件箱' },
  })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.deepEqual(r.unsupported, [])
  const container = kb.get(r.rootIds[0]!)
  assert.equal(plainText(container!.content), '')
  const kids = container!.children
  assert.deepEqual(kids.map((k) => plainText(k.content)), ['a', 'b'])
  assert.equal(plainText(kids[0]!.children[0]!.content), '1')
  assert.equal(plainText(kids[1]!.children[0]!.content), '2')
  assert.ok(Array.isArray(container!.props?.['_views']), '容器带看法配置')
})

test('find：props/text/tags/block 编译到 QuerySpec；查不到报 warnings；零写入', () => {
  const { cmds, kb, totalBlocks } = setup()
  const ins = cmds.apiInsertMarkdown({
    markdown: '剪藏正文独有词',
    parent: { alias: '收件箱' },
    tags: ['剪藏'],
    props: { 来源: 'https://a.b/dup', 状态: '待' },
  })
  assert.equal(ins.ok, true)
  const before = totalBlocks()

  const byProp = cmds.apiFindBlocks({ props: { 来源: 'https://a.b/dup' } })
  assert.equal(byProp.ok, true)
  if (byProp.ok) {
    assert.equal(byProp.exists, true)
    assert.ok(byProp.total >= 1)
    assert.equal(byProp.matches[0]!.props['def-src'], 'https://a.b/dup')
    assert.equal(byProp.matches[0]!.parentId, kb.resolveAlias('收件箱')!.id)
  }

  const bySelect = cmds.apiFindBlocks({ props: { 状态: '待' } })
  assert.equal(bySelect.ok, true)
  if (bySelect.ok) assert.equal(bySelect.exists, true)

  const byText = cmds.apiFindBlocks({ textContains: '独有词' })
  assert.equal(byText.ok, true)
  if (byText.ok) assert.equal(byText.matches[0]!.text, '剪藏正文独有词')

  const byTag = cmds.apiFindBlocks({ tags: [{ name: '剪藏' }] })
  assert.equal(byTag.ok, true)
  if (byTag.ok) assert.equal(byTag.exists, true)

  const unknownProp = cmds.apiFindBlocks({ props: { 没这栏: 'x' } })
  assert.equal(unknownProp.ok, true)
  if (unknownProp.ok) {
    assert.equal(unknownProp.exists, false)
    assert.equal(unknownProp.total, 0)
    assert.ok(unknownProp.warnings.length >= 1)
  }

  const empty = cmds.apiFindBlocks({})
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.equal(empty.error.code, 'bad-args')

  // date 读模式只查已有，不物化
  const dayMiss = cmds.apiFindBlocks({ block: { date: '2030-01-01' } })
  assert.equal(dayMiss.ok, true)
  if (dayMiss.ok) assert.equal(dayMiss.exists, false)
  assert.equal(kb.journalRecord('2030-01-01'), undefined, '读模式没有建出 journal')

  assert.equal(totalBlocks(), before, 'find 前后零增量')
})
