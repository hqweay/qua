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
  isDeleted,
  journalId,
  mkBlock,
  mkPropDef,
  plainText,
  prop,
  setChoices,
  todayISO,
  writeBlockContent,
} from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { apiCommands } from '../src/app/commands/api.ts'
import { API_COMMAND_OPS } from '../src/core/api/contract.ts'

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
    run: (fn) => {
      const r = kb.tx(fn)
      return { ops: r.ops, result: r.result }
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

test('insert：缺省与 mode outline 段落不写 p、显式 document 才保 p；非法 mode 拒', () => {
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
  assert.equal(prop(kb.get(r3.rootIds[0]!)!.children[0]!, '_style'), undefined, '缺省落大纲块')
  const bad = cmds.apiInsertMarkdown({ markdown: md, parent: { alias: '收件箱' }, mode: 'weird' })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.error.code, 'bad-args')
})

test('insert：docMode=true 给每棵根写 _docMode（含接管），纯段落根 document 档拒、缺省不写', () => {
  const blank = mkBlock('', { props: {} })
  blank.id = 'blank-doc'
  const { cmds, kb } = setup([blank])
  const r = cmds.apiInsertMarkdown({ markdown: '# 题\n正文一段', parent: { alias: '收件箱' }, docMode: true })
  assert.equal(r.ok, true)
  if (!r.ok) return
  const root = kb.get(r.rootIds[0]!)!
  assert.equal(prop(root, '_docMode'), true)
  assert.equal(prop(root.children[0]!, '_docMode'), undefined, '只标根，不标子块')
  const plainDoc = cmds.apiInsertMarkdown({
    markdown: '纯段落',
    parent: { alias: '收件箱' },
    mode: 'document',
    docMode: true,
  })
  assert.equal(plainDoc.ok, false, 'p 是叶子，不能作文档根')
  if (!plainDoc.ok) assert.equal(plainDoc.error.code, 'invalid-value')
  const plainOutline = cmds.apiInsertMarkdown({ markdown: '普通一段', parent: { alias: '收件箱' }, docMode: true })
  assert.equal(plainOutline.ok, true, 'outline 档段落是普通大纲块，可作文档根')
  const normal = cmds.apiInsertMarkdown({ markdown: '普通一段', parent: { alias: '收件箱' } })
  assert.equal(normal.ok, true)
  if (!normal.ok) return
  assert.equal(prop(kb.get(normal.rootIds[0]!), '_docMode'), undefined, '缺省不写 _docMode')
  const take = cmds.apiInsertMarkdown({ markdown: '# 接管题\n正文', parent: { id: 'blank-doc' }, docMode: true })
  assert.equal(take.ok, true)
  if (!take.ok) return
  assert.deepEqual(take.rootIds, ['blank-doc'])
  assert.equal(prop(kb.get('blank-doc')!, '_docMode'), true, '接管路径写进目标块')
})

test('insert-markdown：qua-asset:// 图片回读成资产块，get-block 摘要带 asset hash', () => {
  const { cmds } = setup()
  const hash = 'b'.repeat(64)
  const r = cmds.apiInsertMarkdown({ markdown: `![图注](qua-asset://${hash})`, parent: { alias: '收件箱' } })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.deepEqual(r.unsupported, [])
  const g = cmds.apiGetBlock({ block: { id: r.rootIds[0]! } })
  assert.equal(g.ok, true)
  if (!g.ok) return
  assert.equal(g.block?.type, 'core/asset')
  assert.equal(g.block?.asset, hash)
  assert.equal(g.block?.text, '图注')
})

test('update-block：docMode 开关写 _docMode、validateOnly 不写、段落块拒绝；get-block 摘要带 docMode', () => {
  const { cmds, kb } = setup()
  const ins = cmds.apiInsertMarkdown({ markdown: '# 题\n正文一段', parent: { alias: '收件箱' } })
  assert.equal(ins.ok, true)
  if (!ins.ok) return
  const id = ins.rootIds[0]!
  const dry = cmds.apiUpdateBlock({ block: { id }, docMode: true, validateOnly: true })
  assert.equal(dry.ok, true)
  if (dry.ok) assert.equal(dry.validatedOnly, true)
  assert.equal(prop(kb.get(id)!, '_docMode'), undefined, 'validateOnly 零写入')
  const on = cmds.apiUpdateBlock({ block: { id }, docMode: true })
  assert.equal(on.ok, true)
  if (on.ok) {
    assert.deepEqual(on.changed, ['docMode'])
    assert.equal(on.block?.docMode, true)
  }
  assert.equal(prop(kb.get(id)!, '_docMode'), true)
  const g = cmds.apiGetBlock({ block: { id } })
  assert.equal(g.ok, true)
  if (g.ok) assert.equal(g.block?.docMode, true)
  const off = cmds.apiUpdateBlock({ block: { id }, docMode: false })
  assert.equal(off.ok, true)
  if (off.ok) assert.equal(off.block?.docMode, undefined)
  assert.equal(prop(kb.get(id)!, '_docMode'), undefined)
  const p = cmds.apiInsertMarkdown({ markdown: '段落', parent: { alias: '收件箱' }, mode: 'document' })
  assert.equal(p.ok, true)
  if (!p.ok) return
  const bad = cmds.apiUpdateBlock({ block: { id: p.rootIds[0]! }, docMode: true })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.error.code, 'invalid-value')
  const wrongType = cmds.apiUpdateBlock({ block: { id }, docMode: 'yes' })
  assert.equal(wrongType.ok, false)
  if (!wrongType.ok) assert.equal(wrongType.error.code, 'bad-args')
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

test('get-block：页面/标签/日记/普通块 + 自然属性 + 有界 children；缺失只读不物化', () => {
  const { cmds, kb, inbox } = setup()
  const root = cmds.apiInsertMarkdown({
    markdown: '甲',
    parent: { alias: '收件箱' },
    tags: ['剪藏'],
    props: { 来源: 'https://a.b/1', 状态: '待' },
  })
  assert.equal(root.ok, true)
  if (!root.ok) return
  const rootId = root.rootIds[0]!
  const child = cmds.apiInsertMarkdown({ markdown: '乙', parent: { id: rootId } })
  assert.equal(child.ok, true)
  if (!child.ok) return
  const childId = child.rootIds[0]!
  const grand = cmds.apiInsertMarkdown({ markdown: '丙', parent: { id: childId } })
  assert.equal(grand.ok, true)
  if (!grand.ok) return

  const g = cmds.apiGetBlock({ block: { id: rootId } })
  assert.equal(g.ok, true)
  if (!g.ok) return
  assert.equal(g.exists, true)
  const b = g.block!
  assert.equal(b.id, rootId)
  assert.equal(b.parentId, inbox.id)
  assert.equal(b.text, '甲')
  assert.equal(b.type, 'outline')
  assert.equal(b.alias, null)
  assert.deepEqual(b.aliases, [])
  assert.deepEqual(b.tags, ['剪藏'])
  assert.deepEqual(b.identities, [])
  assert.equal(b.props['来源'], 'https://a.b/1')
  assert.equal(b.props['状态'], '待')
  assert.equal('rawProps' in b, false, '读取投影不暴露 raw props')
  assert.deepEqual(
    Object.fromEntries(b.fields.map((f) => [f.label, [f.filled, f.value]])),
    { 状态: [true, '待'], 来源: [true, 'https://a.b/1'] },
  )
  assert.equal(b.children, undefined, '缺省不含子块')

  const d1 = cmds.apiGetBlock({ block: { id: rootId }, includeChildren: true })
  assert.equal(d1.ok, true)
  if (d1.ok) {
    assert.equal(d1.block!.childrenCount, 1)
    assert.equal(d1.block!.children!.length, 1)
    assert.equal(d1.block!.children![0]!.id, childId)
    assert.equal(d1.block!.children![0]!.children, undefined)
    assert.equal(d1.block!.childrenTruncated, undefined)
  }

  const d2 = cmds.apiGetBlock({ block: { id: rootId }, includeChildren: true, depth: 2 })
  assert.equal(d2.ok, true)
  if (d2.ok) {
    assert.equal(d2.block!.children![0]!.children![0]!.id, grand.rootIds[0])
  }

  const d0 = cmds.apiGetBlock({ block: { id: rootId }, includeChildren: true, depth: 0 })
  assert.equal(d0.ok, true)
  if (d0.ok) assert.equal(d0.block!.children, undefined, 'depth 0 = 不展开子块')

  const badDepth = cmds.apiGetBlock({ block: { id: rootId }, includeChildren: true, depth: 6 })
  assert.equal(badDepth.ok, false)
  if (!badDepth.ok) assert.equal(badDepth.error.code, 'bad-args')
  const badInclude = cmds.apiGetBlock({ block: { id: rootId }, includeChildren: 'yes' })
  assert.equal(badInclude.ok, false)

  const page = cmds.apiGetBlock({ block: { alias: '收件箱' } })
  assert.equal(page.ok, true)
  if (page.ok) {
    assert.equal(page.exists, true)
    assert.equal(page.block!.alias, '收件箱')
    assert.deepEqual(page.block!.aliases, ['收件箱'])
    assert.ok(page.block!.identities.includes('page'))
  }
  const tag = cmds.apiGetBlock({ block: { alias: '剪藏' } })
  assert.equal(tag.ok, true)
  if (tag.ok) {
    assert.equal(tag.block!.alias, '剪藏')
    assert.ok(tag.block!.identities.includes('tag'))
  }

  const date = '2026-12-10'
  assert.equal(cmds.apiInsertMarkdown({ markdown: '日记项', parent: { date } }).ok, true)
  const journal = cmds.apiGetBlock({ block: { date } })
  assert.equal(journal.ok, true)
  if (journal.ok) {
    assert.equal(journal.exists, true)
    assert.equal(journal.block!.id, journalId(date))
    assert.equal(journal.block!.date, date)
    assert.equal(journal.block!.text, '')
    assert.ok(journal.block!.identities.includes('journal'))
  }

  const miss = cmds.apiGetBlock({ block: { id: 'no-such' } })
  assert.equal(miss.ok, true)
  if (miss.ok) {
    assert.equal(miss.exists, false)
    assert.equal(miss.block, undefined)
    assert.ok(miss.warnings.includes('unknown block'))
  }
  const missDate = cmds.apiGetBlock({ block: { date: '2030-01-01' } })
  assert.equal(missDate.ok, true)
  if (missDate.ok) assert.equal(missDate.exists, false)
  assert.equal(kb.journalRecord('2030-01-01'), undefined, 'get-block 读模式不物化日记')
  assert.equal(cmds.apiGetBlock({}).ok, false)
  assert.equal(cmds.apiGetBlock({ block: '收件箱' }).ok, false, 'BlockRef 不接受裸字符串')
})

test('get-block：标签块投影 declaredFields（标签属性 id/名称/类型/选项；悬空跳过）', () => {
  const { cmds, clipTag, statusDef, srcDef } = setup()
  clipTag.props = { ...(clipTag.props ?? {}), _fieldDefs: [statusDef.id, 'dangling-def', srcDef.id] }
  const got = cmds.apiGetBlock({ block: { alias: '剪藏' } })
  assert.equal(got.ok, true)
  if (!got.ok) return
  assert.deepEqual(got.block!.declaredFields?.map((f) => f.id), [statusDef.id, srcDef.id])
  const [status, src] = got.block!.declaredFields!
  assert.equal(status!.label, '状态')
  assert.deepEqual(status!.schema, { kind: 'select', cardinality: 'one' })
  assert.deepEqual(status!.choices, [{ id: 'c-todo', label: '待' }])
  assert.equal(src!.label, '来源')
  assert.deepEqual(src!.schema, { kind: 'text', cardinality: 'one' })
  assert.equal(src!.choices, undefined)
  const plain = cmds.apiGetBlock({ block: { alias: '收件箱' } })
  assert.equal(plain.ok, true)
  if (plain.ok) assert.equal(plain.block!.declaredFields, undefined, '页不再声明字段，不投影标签字段')
})

test('一次 qua_get_block（tagFields + tags 查 tagBlocks）与一次批量 update-block：目标页加标签并填全部属性', () => {
  const { cmds, kb } = setup()
  const created = cmds.apiCreatePage({ name: '冰剑的魔术师将要统一世界' })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const pageId = created.pageId
  assert.equal(cmds.apiEnsureTag({ name: '番剧' }).ok, true)
  for (const args of [
    { label: '番剧名', kind: 'text', ownerTag: '番剧' },
    { label: '类型', kind: 'select', ownerTag: '番剧' },
    { label: '声优', kind: 'text', cardinality: 'many', ownerTag: '番剧' },
  ]) assert.equal(cmds.apiEnsureProperty(args).ok, true, JSON.stringify(args))
  const typeDef = cmds.apiEnsureProperty({ label: '类型', kind: 'select', ownerTag: '番剧' })
  assert.equal(typeDef.ok, true)
  if (!typeDef.ok) return
  assert.equal(cmds.apiAddChoice({ property: typeDef.propId, label: '奇幻' }).ok, true)

  const read = cmds.apiGetBlock({ block: { id: pageId }, tags: ['番剧'] })
  assert.equal(read.ok, true)
  if (!read.ok) return
  assert.deepEqual(read.block?.tags, [])
  assert.deepEqual(read.block?.props, {})
  const tagDef = read.tagBlocks?.[0]
  assert.ok(tagDef, '一次读拿到目标标签块')
  const labels = tagDef!.declaredFields!.map((f) => f.label)
  assert.deepEqual(labels, ['番剧名', '类型', '声优'])
  const typeField = tagDef!.declaredFields!.find((f) => f.label === '类型')!
  assert.deepEqual(typeField.schema, { kind: 'select', cardinality: 'one', exclusiveTo: tagDef!.id })
  assert.equal(typeField.choices?.[0]?.label, '奇幻')
  assert.equal(tagDef!.declaredFields!.find((f) => f.label === '声优')!.schema.cardinality, 'many')

  const updated = cmds.apiUpdateBlock({
    block: { id: pageId },
    tags: ['番剧'],
    props: { 番剧名: '冰剑的魔术师将要统一世界 第二季', 类型: '奇幻', 声优: ['A', 'B'] },
  })
  assert.equal(updated.ok, true)
  if (!updated.ok) return
  assert.deepEqual(updated.changed, ['tags', 'props'])
  assert.deepEqual(updated.created, { tags: [], choices: [] })
  assert.ok(updated.block, 'update 返回写入后的真实摘要，无需为核对再读一次')
  assert.deepEqual(updated.block!.tags, ['番剧'])
  assert.deepEqual(updated.block!.props, {
    番剧名: '冰剑的魔术师将要统一世界 第二季',
    类型: '奇幻',
    声优: ['A', 'B'],
  })
  assert.deepEqual(updated.block!.tagFields!.map((f) => f.label), ['番剧名', '类型', '声优'])
  assert.equal(prop(kb.get(pageId)!, '番剧名'), undefined, '属性按定义 id 落盘，不是标签文本')

  // 选中已有选项 ID 也兼容
  const choiceId = typeField.choices![0]!.id
  const byId = cmds.apiUpdateBlock({ block: { id: pageId }, props: { 类型: { id: choiceId } } })
  assert.equal(byId.ok, true)
  if (byId.ok) assert.equal(byId.block!.props['类型'], '奇幻')

  // 缺失/歧义字段与选项一次给候选
  const unknown = cmds.apiUpdateBlock({ block: { id: pageId }, props: { 没有这栏: 'x' } })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) {
    assert.equal(unknown.error.code, 'not-found')
    assert.match(unknown.error.message, /available properties/)
    assert.match(unknown.error.message, /番剧名/)
  }
  const badChoice = cmds.apiUpdateBlock({ block: { id: pageId }, props: { 类型: { id: 'missing-choice' } } })
  assert.equal(badChoice.ok, false)
  if (!badChoice.ok) {
    assert.equal(badChoice.error.code, 'not-found')
    assert.match(badChoice.error.message, /available choices/)
    assert.match(badChoice.error.message, /奇幻/)
  }
  const ambiguous = cmds.apiUpdateBlock({ block: { id: pageId }, props: { 重名: 'x' } })
  assert.equal(ambiguous.ok, false)
  if (!ambiguous.ok) {
    assert.equal(ambiguous.error.code, 'ambiguous')
    assert.match(ambiguous.error.message, /def-dup1/)
    assert.match(ambiguous.error.message, /def-dup2/)
  }
  const missingTag = cmds.apiGetBlock({ block: { id: pageId }, tags: ['不存在的标签'] })
  assert.equal(missingTag.ok, true)
  if (missingTag.ok) {
    assert.deepEqual(missingTag.tagBlocks, [])
    assert.ok(missingTag.warnings.includes('unknown tag: 不存在的标签'))
  }
})

test('update-block：text 改正文/描述且保留子块与类型；只读目标与块语法拒', () => {
  const { cmds, kb, inbox, clipTag, srcDef } = setup()
  const ins = cmds.apiInsertMarkdown({ markdown: '旧内容', parent: { alias: '收件箱' } })
  assert.equal(ins.ok, true)
  if (!ins.ok) return
  const id = ins.rootIds[0]!
  const child = cmds.apiInsertMarkdown({ markdown: '子块', parent: { id } })
  assert.equal(child.ok, true)
  if (!child.ok) return
  const childId = child.rootIds[0]!

  const u = cmds.apiUpdateBlock({ block: { id }, text: '新 **粗体** 内容' })
  assert.equal(u.ok, true)
  if (u.ok) {
    assert.equal(u.updated, true)
    assert.deepEqual(u.changed, ['text'])
    assert.deepEqual(u.created, { tags: [], choices: [] })
  }
  const after = kb.get(id)!
  assert.equal(plainText(after.content), '新 粗体 内容')
  assert.equal(after.children[0]!.id, childId, '子块保留')
  assert.equal(after.type ?? 'outline', 'outline')
  assert.ok(after.content.some((r) => r.t === 'text' && r.marks?.bold === true), '行内 Markdown 解析成 marks')

  // 页/标签只改正文描述，不碰名字（_aliases）
  assert.equal(cmds.apiUpdateBlock({ block: { alias: '收件箱' }, text: '页面描述' }).ok, true)
  assert.equal(plainText(kb.get(inbox.id)!.content), '页面描述')
  assert.deepEqual(prop(kb.get(inbox.id)!, '_aliases'), ['收件箱'])
  assert.equal(hasList(kb.get(inbox.id)!, 'page'), true)
  assert.equal(cmds.apiUpdateBlock({ block: { alias: '剪藏' }, text: '标签描述' }).ok, true)
  assert.equal(plainText(kb.get(clipTag.id)!.content), '标签描述')
  assert.deepEqual(prop(kb.get(clipTag.id)!, '_aliases'), ['剪藏'])

  const before = plainText(kb.get(id)!.content)
  const cases: [Record<string, unknown>, string][] = [
    [{ block: { id }, text: 'a\nb' }, 'bad-args'],
    [{ block: { id }, text: '- 列表项' }, 'bad-args'],
    [{ block: { id: srcDef.id }, text: '改定义' }, 'bad-args'],
    [{ block: { alias: '收件箱' }, text: 123 }, 'bad-args'],
    [{ block: { id }, tags: ['剪藏'], props: { 评分: 'bad' } }, 'invalid-value'],
    [{ block: { id: 'missing' }, text: 'x' }, 'not-found'],
    [{ block: { id } }, 'bad-args'],
  ]
  for (const [args, code] of cases) {
    const r = cmds.apiUpdateBlock(args)
    assert.equal(r.ok, false, JSON.stringify(args))
    if (!r.ok) assert.equal(r.error.code, code, JSON.stringify(args))
  }
  assert.equal(plainText(kb.get(id)!.content), before, '失败零写入')

  const date = '2026-12-09'
  assert.equal(cmds.apiInsertMarkdown({ markdown: '日记项', parent: { date } }).ok, true)
  const jr = cmds.apiUpdateBlock({ block: { date }, text: '不能写' })
  assert.equal(jr.ok, false)
  if (!jr.ok) assert.equal(jr.error.code, 'bad-args')

  const mirror = mkBlock([{ id: 'r-mirror', t: 'ref', to: inbox.id }])
  mirror.id = 'embed-1'
  const s2 = setup([mirror])
  const mr = s2.cmds.apiUpdateBlock({ block: { id: 'embed-1' }, text: '改镜像' })
  assert.equal(mr.ok, true, '引用块正文可写：改写它就是把指针换回普通文字')
  assert.equal(plainText(s2.kb.get('embed-1')!.content), '改镜像')
})

test('update-block：tags 替换/新建、props 自然值与 null 清除、aliases 改名与冲突保护，失败零写入', () => {
  const { cmds, kb, inbox, clipTag, statusDef, totalBlocks } = setup()
  const ins = cmds.apiInsertMarkdown({ markdown: '项', parent: { alias: '收件箱' } })
  assert.equal(ins.ok, true)
  if (!ins.ok) return
  const id = ins.rootIds[0]!

  const u1 = cmds.apiUpdateBlock({
    block: { id },
    tags: ['剪藏', '新标签'],
    props: { 来源: 'https://x', 状态: '新选项', 评分: 3, 关联: { alias: '关联页' } },
  })
  assert.equal(u1.ok, true)
  if (!u1.ok) return
  assert.deepEqual(u1.changed, ['tags', 'props'])
  assert.deepEqual(u1.created.tags, ['新标签'])
  assert.deepEqual(u1.created.choices, [{ prop: '状态', label: '新选项' }])
  const b = kb.get(id)!
  const newTag = kb.findTag('新标签')!
  assert.deepEqual(prop(b, '_tags'), [clipTag.id, newTag.id])
  assert.equal(prop(b, 'def-src'), 'https://x')
  const statusId = prop(b, 'def-status') as string
  assert.equal(choicesOf(kb.get(statusDef.id)!).find((c) => c.id === statusId)?.label, '新选项')
  assert.equal(prop(b, 'def-num'), 3)
  const linked = kb.resolveAlias('关联页')!
  assert.ok(linked)
  assert.equal(prop(b, 'def-ref'), linked.id)
  const g = cmds.apiGetBlock({ block: { id }, includeChildren: false })
  assert.equal(g.ok, true)
  if (g.ok) {
    assert.deepEqual(g.block!.props['关联'], { id: linked.id, alias: '关联页' }, 'get-block ref 自然值')
    assert.equal(g.block!.props['状态'], '新选项')
  }

  const u2 = cmds.apiUpdateBlock({ block: { id }, props: { 评分: null, 状态: null } })
  assert.equal(u2.ok, true)
  if (u2.ok) assert.deepEqual(u2.changed, ['props'])
  assert.equal(prop(kb.get(id)!, 'def-num'), undefined)
  assert.equal(prop(kb.get(id)!, 'def-status'), undefined)
  assert.equal('def-num' in (kb.get(id)!.props ?? {}), false)

  // 标签与属性同笔：提供的 tags 决定专属定义优先；清空 tags 回到全局定义
  assert.equal(cmds.apiUpdateBlock({ block: { id }, tags: ['剪藏'], props: { 备注: '专属值' } }).ok, true)
  assert.equal(prop(kb.get(id)!, 'def-note-x'), '专属值')
  assert.equal(cmds.apiUpdateBlock({ block: { id }, tags: [], props: { 备注: '全局值' } }).ok, true)
  assert.deepEqual(prop(kb.get(id)!, '_tags'), undefined, 'tags:[] 清空归属')
  assert.equal(prop(kb.get(id)!, 'def-note-g'), '全局值')
  const t = cmds.apiUpdateBlock({ block: { id }, tags: ['剪藏'] })
  assert.equal(t.ok, true)
  if (t.ok) assert.deepEqual(t.created.tags, [], '已有标签不重复报新建')

  // props 反例 + 整单零写入
  const before = totalBlocks()
  const badProps: [Record<string, unknown>, string][] = [
    [{ 不存在: 'v' }, 'not-found'],
    [{ 重名: 'v' }, 'ambiguous'],
    [{ 评分: 'abc' }, 'invalid-value'],
    [{ 评分: [1, 2] }, 'invalid-value'],
    [{ 评分: [] }, 'bad-args'],
    [{ 状态: { id: 'c-missing' } }, 'not-found'],
  ]
  for (const [props, code] of badProps) {
    const r = cmds.apiUpdateBlock({ block: { id }, props })
    assert.equal(r.ok, false, JSON.stringify(props))
    if (!r.ok) assert.equal(r.error.code, code, JSON.stringify(props))
  }
  const atomic = cmds.apiUpdateBlock({ block: { id }, tags: ['原子新标签'], props: { 评分: 'bad' } })
  assert.equal(atomic.ok, false)
  if (!atomic.ok) assert.equal(atomic.error.code, 'invalid-value')
  assert.equal(kb.findTag('原子新标签'), undefined, '整单零写入：标签不新建')
  assert.equal(totalBlocks(), before)
  const badTag = cmds.apiUpdateBlock({ block: { id }, tags: [{ id: 'missing-tag' }] })
  assert.equal(badTag.ok, false)
  if (!badTag.ok) assert.equal(badTag.error.code, 'not-found')

  // aliases：页面改名、普通块别名、冲突与空值守卫
  const rename = cmds.apiUpdateBlock({ block: { alias: '收件箱' }, aliases: ['新收件箱', '别名二'] })
  assert.equal(rename.ok, true)
  if (rename.ok) assert.deepEqual(rename.changed, ['aliases'])
  assert.equal(kb.resolveAlias('收件箱'), undefined)
  assert.equal(kb.resolveAlias('新收件箱')?.id, inbox.id)
  assert.deepEqual(prop(kb.get(inbox.id)!, '_aliases'), ['新收件箱', '别名二'])
  assert.equal(hasList(kb.get(inbox.id)!, 'page'), true)

  const setAlias = cmds.apiUpdateBlock({ block: { id }, aliases: ['临时名'] })
  assert.equal(setAlias.ok, true)
  assert.equal(kb.resolveAlias('临时名')?.id, id)
  assert.equal(cmds.apiUpdateBlock({ block: { id }, aliases: [] }).ok, true)
  assert.equal(kb.resolveAlias('临时名'), undefined)
  assert.equal(prop(kb.get(id)!, '_aliases'), undefined)

  const aliasCases: [Record<string, unknown>, string][] = [
    [{ block: { alias: '新收件箱' }, aliases: [] }, 'bad-args'],
    [{ block: { alias: '新收件箱' }, aliases: ['A', 'a'] }, 'bad-args'],
    [{ block: { alias: '新收件箱' }, aliases: [''] }, 'bad-args'],
    [{ block: { id }, aliases: ['新收件箱'] }, 'alias-conflict'],
    [{ block: { id }, aliases: ['别名二'] }, 'alias-conflict'],
  ]
  for (const [args, code] of aliasCases) {
    const r = cmds.apiUpdateBlock(args)
    assert.equal(r.ok, false, JSON.stringify(args))
    if (!r.ok) assert.equal(r.error.code, code, JSON.stringify(args))
  }
  assert.deepEqual(prop(kb.get(inbox.id)!, '_aliases'), ['新收件箱', '别名二'], '冲突不动原别名')

  const date = '2026-12-11'
  assert.equal(cmds.apiInsertMarkdown({ markdown: '日记项', parent: { date } }).ok, true)
  const jr = cmds.apiUpdateBlock({ block: { date }, aliases: ['日期别名'] })
  assert.equal(jr.ok, false)
  if (!jr.ok) assert.equal(jr.error.code, 'bad-args')
})

test('find-blocks：kind/parent 新条件与扩展字段；旧 {} 仍 bad-args', () => {
  const { cmds, kb } = setup()
  const root = cmds.apiInsertMarkdown({ markdown: '父', parent: { alias: '收件箱' }, tags: ['剪藏'] })
  assert.equal(root.ok, true)
  if (!root.ok) return
  const child = cmds.apiInsertMarkdown({ markdown: '子', parent: { id: root.rootIds[0]! } })
  assert.equal(child.ok, true)
  if (!child.ok) return
  const grand = cmds.apiInsertMarkdown({ markdown: '孙', parent: { id: child.rootIds[0]! } })
  assert.equal(grand.ok, true)
  const date = '2026-12-09'
  assert.equal(cmds.apiInsertMarkdown({ markdown: '日记子', parent: { date } }).ok, true)

  const pages = cmds.apiFindBlocks({ kind: 'page' })
  assert.equal(pages.ok, true)
  if (pages.ok) {
    assert.equal(pages.exists, true)
    const inbox = pages.matches.find((m) => m.blockId === 'page-inbox')
    assert.ok(inbox, 'kind:page 命中收件箱')
    assert.deepEqual(inbox!.aliases, ['收件箱'])
    assert.ok(inbox!.identities.includes('page'))
    assert.ok(pages.matches.every((m) => m.identities.includes('page')))
  }
  const tags = cmds.apiFindBlocks({ kind: 'tag' })
  assert.equal(tags.ok, true)
  if (tags.ok) {
    assert.ok(tags.exists)
    assert.ok(tags.matches.some((m) => m.blockId === 'tag-clip'))
  }
  const journals = cmds.apiFindBlocks({ kind: 'journal' })
  assert.equal(journals.ok, true)
  if (journals.ok) {
    assert.equal(journals.exists, true)
    assert.equal(journals.matches.length, 1)
    assert.equal(journals.matches[0]!.blockId, journalId(date))
  }
  const props = cmds.apiFindBlocks({ kind: 'property' })
  assert.equal(props.ok, true)
  if (props.ok) {
    assert.ok(props.exists)
    assert.ok(props.matches.some((m) => m.blockId === 'def-src'))
    assert.ok(props.matches.every((m) => m.identities.includes('schema')))
  }
  const badKind = cmds.apiFindBlocks({ kind: 'bogus' })
  assert.equal(badKind.ok, false)
  if (!badKind.ok) assert.equal(badKind.error.code, 'bad-args')

  const direct = cmds.apiFindBlocks({ parent: { id: root.rootIds[0]! } })
  assert.equal(direct.ok, true)
  if (direct.ok) {
    assert.equal(direct.exists, true)
    assert.equal(direct.total, 1, 'parent 只命中直接子块（不含孙块）')
    assert.equal(direct.matches[0]!.blockId, child.rootIds[0])
    assert.equal(direct.matches[0]!.parentId, root.rootIds[0])
  }
  const directByAlias = cmds.apiFindBlocks({ parent: { alias: '收件箱' } })
  assert.equal(directByAlias.ok, true)
  if (directByAlias.ok) {
    assert.ok(directByAlias.matches.some((m) => m.blockId === root.rootIds[0]))
    assert.ok(directByAlias.matches.every((m) => m.parentId === 'page-inbox'))
    const rootMatch = directByAlias.matches.find((m) => m.blockId === root.rootIds[0])!
    assert.deepEqual(rootMatch.tags, ['剪藏'])
    assert.equal(rootMatch.type, 'outline')
  }
  const combo = cmds.apiFindBlocks({ parent: { alias: '收件箱' }, kind: 'page' })
  assert.equal(combo.ok, true)
  if (combo.ok) assert.equal(combo.exists, false, 'AND 条件：根块不是 page')

  const unknownParent = cmds.apiFindBlocks({ parent: { id: 'missing' } })
  assert.equal(unknownParent.ok, true)
  if (unknownParent.ok) {
    assert.equal(unknownParent.exists, false)
    assert.ok(unknownParent.warnings.includes('unknown parent'))
  }
  const missDate = cmds.apiFindBlocks({ parent: { date: '2030-02-02' } })
  assert.equal(missDate.ok, true)
  assert.equal(kb.journalRecord('2030-02-02'), undefined)

  const empty = cmds.apiFindBlocks({})
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.equal(empty.error.code, 'bad-args')
})

test('delete-block：软删普通块/页面/标签/日记/属性定义；缺失幂等；拒今天日记', () => {
  const { cmds, kb, inbox, clipTag, srcDef } = setup()
  const root = cmds.apiInsertMarkdown({ markdown: '待删父块', parent: { alias: '收件箱' } })
  assert.equal(root.ok, true)
  if (!root.ok) return
  const rootId = root.rootIds[0]!
  const child = cmds.apiInsertMarkdown({ markdown: '待删子块', parent: { id: rootId } })
  assert.equal(child.ok, true)
  if (!child.ok) return
  const childId = child.rootIds[0]!

  const d1 = cmds.apiDeleteBlock({ block: { id: rootId } })
  assert.equal(d1.ok, true)
  if (d1.ok) {
    assert.equal(d1.exists, true)
    assert.equal(d1.blockId, rootId)
    assert.equal(d1.deleted, true)
  }
  assert.equal(kb.get(rootId), undefined)
  assert.equal(kb.get(childId), undefined, '子树随根软删不可见')
  assert.ok(kb.trash().some((b) => b.id === rootId), '进回收站')
  const g = cmds.apiGetBlock({ block: { id: rootId } })
  assert.equal(g.ok, true)
  if (g.ok) assert.equal(g.exists, false)

  const d1again = cmds.apiDeleteBlock({ block: { id: rootId } })
  assert.equal(d1again.ok, true)
  if (d1again.ok) {
    assert.equal(d1again.exists, false)
    assert.equal(d1again.deleted, false)
  }

  const dPage = cmds.apiDeleteBlock({ block: { alias: '收件箱' } })
  assert.equal(dPage.ok, true)
  if (dPage.ok) {
    assert.equal(dPage.deleted, true)
    assert.equal(dPage.blockId, inbox.id)
  }
  assert.equal(kb.resolveAlias('收件箱'), undefined)
  const dPageAgain = cmds.apiDeleteBlock({ block: { alias: '收件箱' } })
  assert.equal(dPageAgain.ok, true)
  if (dPageAgain.ok) assert.equal(dPageAgain.exists, false)

  const dTag = cmds.apiDeleteBlock({ block: { alias: '剪藏' } })
  assert.equal(dTag.ok, true)
  if (dTag.ok) assert.equal(dTag.blockId, clipTag.id)
  assert.equal(kb.findTag('剪藏'), undefined)

  const date = '2026-12-09'
  assert.equal(cmds.apiInsertMarkdown({ markdown: '日记项', parent: { date } }).ok, true)
  const dDay = cmds.apiDeleteBlock({ block: { date } })
  assert.equal(dDay.ok, true)
  if (dDay.ok) assert.equal(dDay.deleted, true)
  assert.equal(kb.get(journalId(date)), undefined)
  const dDayAgain = cmds.apiDeleteBlock({ block: { date } })
  assert.equal(dDayAgain.ok, true)
  if (dDayAgain.ok) assert.equal(dDayAgain.exists, false)

  const today = todayISO()
  assert.equal(cmds.apiInsertMarkdown({ markdown: '今日项', parent: { date: today } }).ok, true)
  const dToday = cmds.apiDeleteBlock({ block: { date: today } })
  assert.equal(dToday.ok, false)
  if (!dToday.ok) assert.equal(dToday.error.code, 'bad-args')
  assert.ok(kb.journalDay(today), '今天日记未被删')

  const dDef = cmds.apiDeleteBlock({ block: { id: srcDef.id } })
  assert.equal(dDef.ok, true)
  if (dDef.ok) {
    assert.equal(dDef.deleted, true)
    assert.equal(dDef.blockId, srcDef.id)
  }
  assert.equal(kb.get(srcDef.id), undefined, '属性定义可软删（与界面同一 tx.remove 语义）')

  const dMiss = cmds.apiDeleteBlock({ block: { id: 'missing-block' } })
  assert.equal(dMiss.ok, true)
  if (dMiss.ok) {
    assert.equal(dMiss.exists, false)
    assert.equal(dMiss.deleted, false)
  }
  assert.equal(cmds.apiDeleteBlock({}).ok, false)
})

test('create-page / ensure-journal：按名复用地址、兼容兼位块；日记物化幂等与复活', () => {
  const { cmds, kb } = setup()
  const p1 = cmds.apiCreatePage({ name: '新页' })
  assert.equal(p1.ok, true)
  if (!p1.ok) return
  assert.equal(p1.created, true)
  assert.equal(hasList(kb.get(p1.pageId)!, 'page'), true)
  const p2 = cmds.apiCreatePage({ name: '新页' })
  assert.equal(p2.ok, true)
  if (p2.ok) {
    assert.equal(p2.created, false)
    assert.equal(p2.pageId, p1.pageId)
  }
  const p3 = cmds.apiCreatePage({ name: '收件箱' })
  assert.equal(p3.ok, true)
  if (p3.ok) {
    assert.equal(p3.created, false)
    assert.equal(p3.pageId, 'page-inbox')
  }
  assert.equal(cmds.apiCreatePage({ name: '  ' }).ok, false)

  const addr = mkBlock('已有地址的普通块', { props: { _aliases: ['兼位块'] } })
  addr.id = 'addr-1'
  const s2 = setup([addr])
  const p4 = s2.cmds.apiCreatePage({ name: '兼位块' })
  assert.equal(p4.ok, true)
  if (p4.ok) {
    assert.equal(p4.created, false)
    assert.equal(p4.pageId, 'addr-1')
  }
  assert.equal(hasList(s2.kb.get('addr-1')!, 'page'), true)
  assert.equal(cmds.apiCreatePage({ name: '' }).ok, false)

  const date = '2026-12-15'
  const j1 = cmds.apiEnsureJournal({ date })
  assert.equal(j1.ok, true)
  if (j1.ok) {
    assert.equal(j1.created, true)
    assert.equal(j1.journalId, journalId(date))
  }
  const j2 = cmds.apiEnsureJournal({ date })
  assert.equal(j2.ok, true)
  if (j2.ok) {
    assert.equal(j2.created, false)
    assert.equal(j2.journalId, journalId(date))
  }
  assert.equal(prop(kb.get(journalId(date))!, '_date'), date)
  assert.equal(cmds.apiDeleteBlock({ block: { date } }).ok, true)
  assert.equal(kb.get(journalId(date)), undefined)
  const j3 = cmds.apiEnsureJournal({ date })
  assert.equal(j3.ok, true)
  if (j3.ok) {
    assert.equal(j3.created, false, '软删后 ensure 是复活同一块')
    assert.equal(j3.journalId, journalId(date))
  }
  assert.ok(kb.get(journalId(date)), '已复活可见')
  const bad = cmds.apiEnsureJournal({ date: '2026-13-40' })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.error.code, 'bad-args')
})

test('API 日期：非法日和日期 BlockRef 在写入前 bad-args；合法闰日可用', () => {
  const { cmds, kb } = setup()
  const before = kb.roots().map((b) => b.id)
  const invalidDate = '2026-02-31'
  const invalidJournal = cmds.apiEnsureJournal({ date: invalidDate })
  assert.equal(invalidJournal.ok, false)
  if (!invalidJournal.ok) assert.equal(invalidJournal.error.code, 'bad-args')
  assert.deepEqual(kb.roots().map((b) => b.id), before, '非法日期拒绝前零写入')
  assert.equal(kb.get(journalId(invalidDate)), undefined)

  const invalidRef = cmds.apiGetBlock({ block: { date: invalidDate } })
  assert.equal(invalidRef.ok, false)
  if (!invalidRef.ok) assert.equal(invalidRef.error.code, 'bad-args')
  assert.deepEqual(kb.roots().map((b) => b.id), before, '非法 BlockRef 不改变库')

  const leapDate = '2024-02-29'
  const leap = cmds.apiEnsureJournal({ date: leapDate })
  assert.equal(leap.ok, true)
  if (!leap.ok) return
  assert.equal(leap.journalId, journalId(leapDate))
  assert.equal(prop(kb.get(leap.journalId)!, '_date'), leapDate)
  const leapRef = cmds.apiGetBlock({ block: { date: leapDate } })
  assert.equal(leapRef.ok, true)
  if (leapRef.ok) assert.equal(leapRef.block?.id, journalId(leapDate))
})

test('create-query：QuerySpec 验形/canonical 后走 mkQueryBlock；get-block 与 find kind=query 可见', () => {
  const { cmds, kb, inbox } = setup()
  const badSpec = cmds.apiCreateQuery({ name: '坏查询', spec: {} })
  assert.equal(badSpec.ok, false)
  if (!badSpec.ok) assert.equal(badSpec.error.code, 'bad-args')
  const badWhere = cmds.apiCreateQuery({ name: '坏条件', spec: { where: { bogus: true } } })
  assert.equal(badWhere.ok, false)

  const r = cmds.apiCreateQuery({
    name: '全部页面',
    spec: { where: { role: 'page' }, sort: [{ by: 'core/created', dir: 'desc' }], limit: 5 },
  })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.equal(r.parentId, null)
  assert.equal(r.parentCreated, false)
  const b = kb.get(r.blockId)!
  assert.equal(prop(b, '_query')?.where?.role, 'page')
  const g = cmds.apiGetBlock({ block: { id: r.blockId } })
  assert.equal(g.ok, true)
  if (g.ok) {
    assert.ok(g.block!.identities.includes('query'))
    assert.equal((g.block!.query as { where?: { role?: string } }).where?.role, 'page')
  }
  const found = cmds.apiFindBlocks({ kind: 'query' })
  assert.equal(found.ok, true)
  if (found.ok) {
    assert.ok(found.exists)
    assert.ok(found.matches.some((m) => m.blockId === r.blockId))
  }

  const r2 = cmds.apiCreateQuery({ name: '页内查询', spec: { where: { role: 'tag' } }, parent: { alias: '收件箱' } })
  assert.equal(r2.ok, true)
  if (r2.ok) {
    assert.equal(r2.parentId, inbox.id)
    assert.equal(r2.parentCreated, false)
    assert.equal(kb.parentOf(r2.blockId)?.id, inbox.id)
  }

  const before = flatten({ roots: kb.roots() }).length
  const badParent = cmds.apiCreateQuery({ name: 'x', spec: { where: { role: 'page' } }, parent: { id: 'missing' } })
  assert.equal(badParent.ok, false)
  if (!badParent.ok) assert.equal(badParent.error.code, 'not-found')
  assert.equal(flatten({ roots: kb.roots() }).length, before, '坏父块不插查询块')

  const r3 = cmds.apiCreateQuery({ name: '新页查询', spec: { where: { role: 'page' } }, parent: { alias: '查询容器页' } })
  assert.equal(r3.ok, true)
  if (r3.ok) {
    assert.equal(r3.parentCreated, true)
    assert.equal(kb.resolveAlias('查询容器页')?.id, r3.parentId)
  }
})

test('move-block：tx.move 搬子树、index 落位、自环/日记/属性定义拒', () => {
  const { cmds, kb, inbox, srcDef } = setup()
  const mk = (text: string, parent: unknown) => {
    const r = cmds.apiInsertMarkdown({ markdown: text, parent })
    assert.equal(r.ok, true)
    if (!r.ok) throw new Error('insert failed')
    return r.rootIds[0]!
  }
  const container = mk('容器', { alias: '收件箱' })
  const block = mk('甲', { alias: '收件箱' })
  const grand = mk('甲的子', { id: block })
  const r = cmds.apiMoveBlock({ block: { id: block }, parent: { id: container } })
  assert.equal(r.ok, true)
  if (r.ok) {
    assert.equal(r.blockId, block)
    assert.equal(r.parentId, container)
    assert.equal(r.index, 0)
  }
  assert.equal(kb.parentOf(block)?.id, container)
  assert.equal(kb.parentOf(grand)?.id, block, '子树随根搬动')

  const second = mk('乙', { id: container })
  const reorder = cmds.apiMoveBlock({ block: { id: second }, parent: { id: container }, index: 0 })
  assert.equal(reorder.ok, true)
  if (reorder.ok) assert.equal(reorder.index, 0)
  assert.deepEqual(
    kb.children(container).map((x) => x.id),
    [second, block],
  )
  const inv = cmds.apiMoveBlock({ block: { id: second }, parent: { id: container }, index: 1 })
  assert.equal(inv.ok, true)
  if (inv.ok) assert.equal(inv.index, 1)

  const cycle = cmds.apiMoveBlock({ block: { id: container }, parent: { id: block } })
  assert.equal(cycle.ok, false)
  if (!cycle.ok) assert.equal(cycle.error.code, 'bad-args')
  const self = cmds.apiMoveBlock({ block: { id: container }, parent: { id: container } })
  assert.equal(self.ok, false)
  assert.equal(kb.parentOf(container)?.id, inbox.id, '失败零写入')

  const date = '2026-12-09'
  assert.equal(cmds.apiEnsureJournal({ date }).ok, true)
  const day = cmds.apiMoveBlock({ block: { date }, parent: { id: container } })
  assert.equal(day.ok, false)
  if (!day.ok) assert.equal(day.error.code, 'bad-args')
  const def = cmds.apiMoveBlock({ block: { id: srcDef.id }, parent: { id: container } })
  assert.equal(def.ok, false)
  if (!def.ok) assert.equal(def.error.code, 'bad-args')

  const miss = cmds.apiMoveBlock({ block: { id: 'missing' }, parent: { id: container } })
  assert.equal(miss.ok, false)
  if (!miss.ok) assert.equal(miss.error.code, 'not-found')
  const missParent = cmds.apiMoveBlock({ block: { id: block }, parent: { alias: '不存在父页' } })
  assert.equal(missParent.ok, false)
  if (!missParent.ok) assert.equal(missParent.error.code, 'not-found')
  assert.equal(kb.resolveAlias('不存在父页'), undefined, 'move 不偷偷建父页')
  const badIndex = cmds.apiMoveBlock({ block: { id: block }, parent: { id: container }, index: -1 })
  assert.equal(badIndex.ok, false)
  if (!badIndex.ok) assert.equal(badIndex.error.code, 'bad-args')
})

test('schema：ensure-tag / add-choice / rename-property / ensure-property 与 get-block schema 投影', () => {
  const { cmds, kb, statusDef, srcDef } = setup()
  const tag = cmds.apiEnsureTag({ name: '读书' })
  assert.equal(tag.ok, true)
  if (tag.ok) {
    assert.equal(tag.created, true)
    assert.equal(kb.findTag('读书')?.id, tag.tagId)
  }
  const tag2 = cmds.apiEnsureTag({ name: '读书' })
  assert.equal(tag2.ok, true)
  if (tag2.ok) assert.equal(tag2.created, false)

  const reuse = cmds.apiEnsureTag({ name: '收件箱' })
  assert.equal(reuse.ok, true)
  if (reuse.ok) {
    assert.equal(reuse.tagId, 'page-inbox')
    assert.equal(reuse.created, false)
  }
  assert.equal(hasList(kb.get('page-inbox')!, 'page') && hasList(kb.get('page-inbox')!, 'tag'), true)

  const c1 = cmds.apiAddChoice({ property: '状态', label: '完成' })
  assert.equal(c1.ok, true)
  if (c1.ok) {
    assert.equal(c1.created, true)
    assert.equal(c1.propId, statusDef.id)
    assert.ok(choicesOf(kb.get(statusDef.id)!).some((c) => c.id === c1.choiceId && c.label === '完成'))
  }
  const c2 = cmds.apiAddChoice({ property: '状态', label: '完成' })
  assert.equal(c2.ok, true)
  if (c2.ok && c1.ok) {
    assert.equal(c2.created, false)
    assert.equal(c2.choiceId, c1.choiceId)
  }
  const c3 = cmds.apiAddChoice({ property: '状态', label: '待' })
  assert.equal(c3.ok, true)
  if (c3.ok) {
    assert.equal(c3.created, false)
    assert.equal(c3.choiceId, 'c-todo')
  }
  const notSelect = cmds.apiAddChoice({ property: '来源', label: 'x' })
  assert.equal(notSelect.ok, false)
  if (!notSelect.ok) assert.equal(notSelect.error.code, 'bad-args')
  const noProp = cmds.apiAddChoice({ property: '不存在', label: 'x' })
  assert.equal(noProp.ok, false)
  if (!noProp.ok) assert.equal(noProp.error.code, 'not-found')

  const g0 = cmds.apiGetBlock({ block: { id: statusDef.id } })
  assert.equal(g0.ok, true)
  if (g0.ok) {
    assert.equal(g0.block!.schema?.kind, 'select')
    assert.equal(g0.block!.schema?.cardinality, 'one')
    assert.ok(g0.block!.choices!.some((c) => c.label === '完成'))
  }

  const rn = cmds.apiRenameProperty({ property: '来源', label: '出处' })
  assert.equal(rn.ok, true)
  if (rn.ok) {
    assert.equal(rn.changed, true)
    assert.equal(rn.propId, srcDef.id)
    assert.equal(rn.label, '出处')
  }
  assert.equal(prop(kb.get(srcDef.id)!, '_kind'), 'text')
  const g1 = cmds.apiGetBlock({ block: { id: srcDef.id } })
  assert.equal(g1.ok, true)
  if (g1.ok) {
    assert.equal(g1.block!.text, '出处')
    assert.equal(g1.block!.schema?.kind, 'text')
  }
  const rnSame = cmds.apiRenameProperty({ property: '出处', label: '出处' })
  assert.equal(rnSame.ok, true)
  if (rnSame.ok) assert.equal(rnSame.changed, false)

  const ep = cmds.apiEnsureProperty({ label: '状态', kind: 'select', cardinality: 'one' })
  assert.equal(ep.ok, true)
  if (ep.ok) {
    assert.equal(ep.created, false)
    assert.equal(ep.propId, statusDef.id)
  }
})

test('batch/truncated 与 validateOnly：读批量与截断显式可见；预检零写入且仍校验', () => {
  const { cmds, kb } = setup()
  const a = cmds.apiInsertMarkdown({ markdown: '甲', parent: { alias: '收件箱' } })
  const b = cmds.apiInsertMarkdown({ markdown: '乙', parent: { alias: '收件箱' } })
  assert.equal(a.ok && b.ok, true)
  if (!a.ok || !b.ok) return
  const aId = a.rootIds[0]!
  const bId = b.rootIds[0]!

  const batch = cmds.apiGetBlock({
    blocks: [{ id: aId }, { id: 'missing' }, { alias: '收件箱' }],
    includeChildren: false,
  })
  assert.equal(batch.ok, true)
  if (batch.ok) {
    assert.equal(batch.exists, true)
    assert.equal(batch.results?.length, 3)
    assert.equal(batch.results![0]!.exists, true)
    assert.equal(batch.results![0]!.block!.id, aId)
    assert.equal(batch.results![1]!.exists, false)
    assert.ok(batch.results![1]!.warnings.includes('unknown block'))
    assert.equal(batch.results![2]!.block!.alias, '收件箱')
  }
  const both = cmds.apiGetBlock({ block: { id: aId }, blocks: [{ id: aId }] })
  assert.equal(both.ok, false)
  if (!both.ok) assert.equal(both.error.code, 'bad-args')
  const emptyBlocks = cmds.apiGetBlock({ blocks: [] })
  assert.equal(emptyBlocks.ok, false)
  const tooMany = cmds.apiGetBlock({ blocks: Array.from({ length: 51 }, () => ({ id: aId })) })
  assert.equal(tooMany.ok, false)
  if (!tooMany.ok) assert.equal(tooMany.error.code, 'bad-args')

  const truncated = cmds.apiFindBlocks({ parent: { alias: '收件箱' }, limit: 1 })
  assert.equal(truncated.ok, true)
  if (truncated.ok) {
    assert.equal(truncated.total, 2)
    assert.equal(truncated.matches.length, 1)
    assert.equal(truncated.truncated, true)
  }
  const full = cmds.apiFindBlocks({ parent: { alias: '收件箱' }, limit: 10 })
  assert.equal(full.ok, true)
  if (full.ok) assert.equal(full.truncated, false)

  const uvBad = cmds.apiUpdateBlock({
    block: { id: aId },
    text: '不会写',
    props: { 评分: 'bad' },
    validateOnly: true,
  })
  assert.equal(uvBad.ok, false)
  if (!uvBad.ok) assert.equal(uvBad.error.code, 'invalid-value')
  assert.equal(plainText(kb.get(aId)!.content), '甲')

  const uv = cmds.apiUpdateBlock({
    block: { id: aId },
    text: '不会写',
    tags: ['预检标签'],
    validateOnly: true,
  })
  assert.equal(uv.ok, true)
  if (uv.ok) {
    assert.equal(uv.updated, false)
    assert.equal(uv.validatedOnly, true)
    assert.deepEqual(uv.changed, ['text', 'tags'])
    assert.deepEqual(uv.created, { tags: [], choices: [] })
  }
  assert.equal(plainText(kb.get(aId)!.content), '甲', 'validateOnly 不写正文')
  assert.equal(kb.findTag('预检标签'), undefined, 'validateOnly 不建标签')

  const dv = cmds.apiDeleteBlock({ block: { id: aId }, validateOnly: true })
  assert.equal(dv.ok, true)
  if (dv.ok) {
    assert.equal(dv.exists, true)
    assert.equal(dv.deleted, false)
    assert.equal(dv.validatedOnly, true)
  }
  assert.equal(kb.get(aId)?.id, aId, 'validateOnly 不删块')

  const mv = cmds.apiMoveBlock({ block: { id: aId }, parent: { id: bId }, validateOnly: true })
  assert.equal(mv.ok, true)
  if (mv.ok) {
    assert.equal(mv.moved, false)
    assert.equal(mv.validatedOnly, true)
    assert.equal(mv.parentId, bId)
    assert.equal(mv.index, 0)
  }
  assert.equal(kb.parentOf(aId)?.id, 'page-inbox', 'validateOnly 不搬块')
  const badFlag = cmds.apiDeleteBlock({ block: { id: aId }, validateOnly: 'yes' })
  assert.equal(badFlag.ok, false)
  if (!badFlag.ok) assert.equal(badFlag.error.code, 'bad-args')
})

test('get-block：统一读取投影支持 budget 显式截断、反链索引复用与 text 格式', () => {
  const { cmds, kb } = setup()
  assert.equal(cmds.apiCreatePage({ name: '关联页' }).ok, true)
  const target = kb.resolveAlias('关联页')!
  const parent = cmds.apiInsertMarkdown({ markdown: '父块', parent: { alias: '收件箱' } })
  assert.equal(parent.ok, true)
  if (!parent.ok) return
  const parentId = parent.rootIds[0]!
  const child = cmds.apiInsertMarkdown({ markdown: '子块', parent: { id: parentId } })
  assert.equal(child.ok, true)
  if (!child.ok) return
  const ref = cmds.apiInsertMarkdown({ markdown: '关联块', parent: { id: parentId } })
  assert.equal(ref.ok, true)
  if (!ref.ok) return
  kb.tx((tx) => tx.patch(ref.rootIds[0]!, (b) => {
    writeBlockContent(b, [
      { id: 'r1', t: 'text', text: '见 ', marks: [] },
      { id: 'r2', t: 'ref', to: target.id, label: '关联页' },
    ])
  }))
  const block = cmds.apiGetBlock({
    block: { id: parentId }, includeChildren: true, depth: 2, includeBacklinks: true, format: 'text',
    budget: { maxChildren: 1, maxNodes: 2, maxValues: 1 },
  })
  assert.equal(block.ok, true)
  if (!block.ok) return
  assert.equal(block.block, undefined, 'text 格式不返回结构化块')
  assert.match(block.text ?? '', /- 父块/)
  assert.match(block.text ?? '', /…\(\+\d+\)/)
  const backlinks = cmds.apiGetBlock({ block: { id: target.id }, includeBacklinks: true })
  assert.equal(backlinks.ok, true)
  if (backlinks.ok) {
    assert.equal(backlinks.backlinks?.targetId, target.id)
    assert.equal(backlinks.backlinks?.entries.length, 1)
    assert.equal(backlinks.backlinks?.entries[0]?.path[0]?.name, '收件箱')
    assert.match(backlinks.backlinks?.entries[0]?.text ?? '', /关联页/)
  }
  const bounded = cmds.apiGetBlock({ block: { id: parentId }, includeChildren: true, depth: 2, budget: { maxChildren: 0 } })
  assert.equal(bounded.ok, true)
  if (bounded.ok) {
    assert.equal(bounded.block?.childrenCount, 2)
    assert.equal(bounded.block?.children?.length, 0)
    assert.equal(bounded.block?.childrenTruncated, true)
  }
  const badBudget = cmds.apiGetBlock({ block: { id: parentId }, budget: { maxNodes: 0 } })
  assert.equal(badBudget.ok, false)
  if (!badBudget.ok) assert.equal(badBudget.error.code, 'bad-args')
})

test('位置只数看得见的块：凡是收 index 的命令，父块里混着已删块也要落对地方', () => {
  const at = {
    'insert-markdown': (c: ReturnType<typeof setup>['cmds'], index: number) => c.apiInsertMarkdown({ markdown: '新', parent: { alias: '收件箱' }, index }),
    'move-block': (c: ReturnType<typeof setup>['cmds'], index: number) => c.apiMoveBlock({ block: { id: 'k0' }, parent: { alias: '收件箱' }, index }),
  }
  const withIndex = API_COMMAND_OPS.filter((op) => 'index' in op.input.properties).map((op) => op.command.replace('core.api/', ''))
  assert.deepEqual(withIndex.sort(), Object.keys(at).sort(), '新加一条收位置的命令，也要过这一关')
  for (const [name, run] of Object.entries(at)) {
    for (let index = 0; index <= 4; index++) {
      const { cmds, kb, inbox } = setup()
      kb.tx((tx) => {
        ;['甲', '删一', '乙', '删二', '丙'].forEach((t, i) => tx.insert(Object.assign(mkBlock(t), { id: `k${i}` }), inbox.id, i))
        tx.remove('k1')
        tx.remove('k3')
      })
      const want = ['甲', '乙', '丙'].filter((x) => name !== 'move-block' || x !== '甲')
      want.splice(index, 0, name === 'move-block' ? '甲' : '新')
      const r = run(cmds, index)
      assert.equal(r.ok, true)
      const live = kb.get(inbox.id)!.children.filter((b) => !isDeleted(b)).map((b) => plainText(b.content))
      assert.deepEqual(live, want, `${name} index=${index}`)
      if (name === 'move-block' && r.ok) assert.equal((r as { index?: number }).index, live.indexOf('甲'), '报回来的位置同一口径')
    }
  }
})

test('update：addTags／removeTags 只动点名的；tags 仍是整组替换，不能混用', () => {
  const { cmds, kb } = setup()
  const id = (cmds.apiInsertMarkdown({ markdown: 'x', parent: { alias: '收件箱' }, tags: ['原有'] }) as { rootIds: string[] }).rootIds[0]!
  const names = () => (prop(kb.get(id)!, '_tags') as string[]).map((t) => (prop(kb.get(t)!, '_aliases') as string[])[0])
  const up = (over: Record<string, unknown>) => cmds.apiUpdateBlock({ block: { id }, ...over })
  assert.equal(up({ addTags: ['新加', '原有'] }).ok, true)
  assert.deepEqual(names(), ['原有', '新加'], '重复的不加两份')
  assert.equal(up({ removeTags: ['原有', '从没有过'], addTags: ['第三'] }).ok, true)
  assert.deepEqual(names(), ['新加', '第三'])
  assert.equal(up({ tags: ['a'], addTags: ['b'] }).ok, false)
  assert.equal(up({ tags: ['只剩它'] }).ok, true)
  assert.deepEqual(names(), ['只剩它'])
})
