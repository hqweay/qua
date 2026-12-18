/**
 * `core.api/ensure-property` 的验收：显式构造才建（label+kind+format+cardinality）、
 * 同名同形复用（created 可见、零事务）、三类冲突响亮报错不建第二定义、与 insert 组合闭环。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import {
  cardinalityOf,
  declaredFieldIds,
  exclusiveTagOf,
  flatten,
  formatOf,
  mkBlock,
  mkPropDef,
  prop,
  propKindOf,
} from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { apiCommands } from '../src/app/commands/api.ts'

function setup(extra: Block[] = []) {
  const store = new BlockStore(extra)
  const kb = new MemoryKb(store)
  let txCount = 0
  const cmds = apiCommands({
    kb,
    runMachine: (fn) => {
      txCount++
      const r = kb.tx(fn, { origin: 'machine' })
      return { ops: r.ops, result: r.result }
    },
    proposeRun: () => {
      throw new Error('propose-run is not part of this fixture')
    },
  })
  return { cmds, kb, txCount: () => txCount, defCount: () => kb.propDefs().length }
}

test('创建全局定义：created:true 且住森林顶层；同参二调复用（created:false、零事务）', () => {
  const { cmds, kb, txCount } = setup()
  const a = cmds.apiEnsureProperty({ label: '来源', kind: 'text', format: 'url' })
  assert.equal(a.ok, true)
  if (!a.ok) return
  assert.equal(a.created, true)
  const def = kb.get(a.propId)!
  assert.equal(propKindOf(def), 'text')
  assert.equal(formatOf(def), 'url')
  assert.equal(kb.parentOf(def.id), undefined, '定义块住顶层（位置不承载信息）')

  const b = cmds.apiEnsureProperty({ label: '来源', kind: 'text', format: 'url' })
  assert.equal(b.ok, true)
  if (b.ok) {
    assert.equal(b.created, false)
    assert.equal(b.propId, a.propId)
  }
  assert.equal(txCount(), 1, '复用不开事务')
})

test('退役名 url ≡ text+url 格式：两种写法认同一定义', () => {
  const { cmds } = setup()
  const a = cmds.apiEnsureProperty({ label: '来源', kind: 'url' })
  assert.equal(a.ok, true)
  if (!a.ok) return
  const b = cmds.apiEnsureProperty({ label: '来源', kind: 'text', format: 'url' })
  assert.equal(b.ok, true)
  if (b.ok) {
    assert.equal(b.created, false)
    assert.equal(b.propId, a.propId)
  }
})

test('三类冲突：kind/format/cardinality 不合响亮报错且不建第二定义', () => {
  const { cmds, defCount } = setup()
  assert.equal(cmds.apiEnsureProperty({ label: '来源', kind: 'text' }).ok, true)
  assert.equal(cmds.apiEnsureProperty({ label: '状态', kind: 'select', cardinality: 'many' }).ok, true)
  const before = defCount()

  const kc = cmds.apiEnsureProperty({ label: '来源', kind: 'number' })
  assert.equal(kc.ok, false)
  if (!kc.ok) assert.equal(kc.error.code, 'kind-conflict')

  const fc = cmds.apiEnsureProperty({ label: '来源', kind: 'text', format: 'url' })
  assert.equal(fc.ok, false)
  if (!fc.ok) assert.equal(fc.error.code, 'format-conflict')

  const cc = cmds.apiEnsureProperty({ label: '状态', kind: 'select', cardinality: 'one' })
  assert.equal(cc.ok, false)
  if (!cc.ok) assert.equal(cc.error.code, 'cardinality-conflict')

  assert.equal(defCount(), before, '冲突不建定义')
})

test('坏参数：缺 label/kind、未知 kind、格式不在允许集、基数不被 kind 支持', () => {
  const { cmds, defCount } = setup()
  const cases: [Record<string, unknown>, string][] = [
    [{ kind: 'text' }, 'bad-args'],
    [{ label: 'x' }, 'bad-args'],
    [{ label: 'x', kind: 'bogus' }, 'bad-args'],
    [{ label: 'x', kind: 'number', format: 'url' }, 'bad-args'],
    [{ label: 'x', kind: 'checkbox', cardinality: 'many' }, 'bad-args'],
    [{ label: 'x', kind: 'text', cardinality: 'lots' }, 'bad-args'],
  ]
  for (const [args, code] of cases) {
    const r = cmds.apiEnsureProperty(args)
    assert.equal(r.ok, false, JSON.stringify(args))
    if (!r.ok) assert.equal(r.error.code, code, JSON.stringify(args))
  }
  assert.equal(defCount(), 0)
})

test('专属同名定义不算全局：ensure 仍建全局的；两个全局同名同形 ⇒ ambiguous', () => {
  const tagBlock = mkBlock('剪藏', { props: { _aliases: ['剪藏'], _lists: ['tag'] } })
  tagBlock.id = 'tag-clip'
  const excl = mkPropDef('备注', 'text', { _exclusiveTo: 'tag-clip' }, 'def-note-x')
  const { cmds, kb } = setup([tagBlock, excl])
  const r = cmds.apiEnsureProperty({ label: '备注', kind: 'text' })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.equal(r.created, true)
  assert.equal(exclusiveTagOf(kb.get(r.propId)), undefined, '新建的是全局定义')
  assert.equal(kb.get('def-note-x') !== undefined, true, '专属定义没被动')

  const dup = setup([mkPropDef('重名', 'text', {}, 'd1'), mkPropDef('重名', 'text', {}, 'd2')])
  const r2 = dup.cmds.apiEnsureProperty({ label: '重名', kind: 'text' })
  assert.equal(r2.ok, false)
  if (!r2.ok) assert.equal(r2.error.code, 'ambiguous')
})

test('ownerTag 按名新建：标签顺带建、定义专属该标签且声明到成员上；二调复用零事务', () => {
  const { cmds, kb, txCount } = setup()
  const a = cmds.apiEnsureProperty({ label: '来源', kind: 'text', format: 'url', ownerTag: { name: '剪藏' } })
  assert.equal(a.ok, true)
  if (!a.ok) return
  assert.equal(a.created, true)
  const tagBlock = kb.findTag('剪藏')!
  assert.ok(tagBlock, '标签已建')
  const def = kb.get(a.propId)!
  assert.equal(exclusiveTagOf(def), tagBlock.id, '专属定义指向新标签')
  assert.deepEqual(declaredFieldIds(tagBlock), [a.propId], '同一笔声明给成员')

  const b = cmds.apiEnsureProperty({ label: '来源', kind: 'text', format: 'url', ownerTag: '剪藏' })
  assert.equal(b.ok, true)
  if (b.ok) {
    assert.equal(b.created, false)
    assert.equal(b.propId, a.propId)
  }
  assert.equal(txCount(), 2, '首调两笔（先建标签、再建定义+声明），复用不开事务')

  // 半批残留（专属在但没声明）⇒ 补声明、created 仍是 false（定义不是本次建的）
  const tag2 = mkBlock('读书', { props: { _aliases: ['读书'], _lists: ['tag'] } })
  tag2.id = 'tag-read'
  const s2 = setup([tag2])
  s2.cmds.apiEnsureProperty({ label: '评分', kind: 'number', ownerTag: { id: 'tag-read' } })
  // 上一行已建并声明；手动摘声明再调，验证补声明路径
  const ownerNow = s2.kb.get('tag-read')!
  ownerNow.props = { ...(ownerNow.props ?? {}), _fieldDefs: [] }
  const before = s2.txCount()
  const c = s2.cmds.apiEnsureProperty({ label: '评分', kind: 'number', ownerTag: { id: 'tag-read' } })
  assert.equal(c.ok, true)
  if (c.ok) assert.equal(c.created, false)
  assert.equal(s2.txCount(), before + 1, '补声明开一笔事务')
  assert.ok(declaredFieldIds(s2.kb.get('tag-read')!).length >= 1)
})

test('ownerTag：全局同名不挡专属新建；kind 冲突与不存在的 owner id 报错不建', () => {
  const tagBlock = mkBlock('剪藏', { props: { _aliases: ['剪藏'], _lists: ['tag'] } })
  tagBlock.id = 'tag-clip'
  const global = mkPropDef('来源', 'text', {}, 'def-global')
  const { cmds, kb, defCount } = setup([tagBlock, global])
  const r = cmds.apiEnsureProperty({ label: '来源', kind: 'text', ownerTag: { id: 'tag-clip' } })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.equal(r.created, true)
  assert.notEqual(r.propId, 'def-global', '专属是另一个定义')
  assert.equal(exclusiveTagOf(kb.get(r.propId)), 'tag-clip')

  const conflict = cmds.apiEnsureProperty({ label: '来源', kind: 'number', ownerTag: { id: 'tag-clip' } })
  assert.equal(conflict.ok, false)
  if (!conflict.ok) assert.equal(conflict.error.code, 'kind-conflict')

  const missing = cmds.apiEnsureProperty({ label: 'x', kind: 'text', ownerTag: { id: 'no-such-tag' } })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.error.code, 'not-found')
  assert.equal(defCount(), 2, '全局＋专属各一，冲突与不存在都没建')
})

test('组合闭环（专属）：ensure 出的专属定义在 insert 里按「标签＋名」优先命中', () => {
  const pageBlock = mkBlock('收件箱', { props: { _aliases: ['收件箱'], _lists: ['page'] } })
  pageBlock.id = 'page-inbox'
  const { cmds, kb } = setup([pageBlock])
  const ensured = cmds.apiEnsureProperty({ label: '来源', kind: 'text', format: 'url', ownerTag: { name: '剪藏' } })
  assert.equal(ensured.ok, true)
  if (!ensured.ok) return
  const ins = cmds.apiInsertMarkdown({
    markdown: 'x',
    parent: { alias: '收件箱' },
    tags: ['剪藏'],
    props: { 来源: 'https://a.b/c' },
  })
  assert.equal(ins.ok, true)
  if (ins.ok) assert.equal(prop(kb.get(ins.rootIds[0]!)!, ensured.propId), 'https://a.b/c', '值落在专属定义上')
})

test('组合闭环：ensure 出的定义可直接被 insert 按名落值，find 按名命中', () => {
  const pageBlock = mkBlock('收件箱', { props: { _aliases: ['收件箱'], _lists: ['page'] } })
  pageBlock.id = 'page-inbox'
  const { cmds, kb } = setup([pageBlock])
  const ensured = cmds.apiEnsureProperty({ label: '来源', kind: 'text', format: 'url' })
  assert.equal(ensured.ok, true)
  const ins = cmds.apiInsertMarkdown({
    markdown: '剪藏正文',
    parent: { alias: '收件箱' },
    props: { 来源: 'https://a.b/clip' },
  })
  assert.equal(ins.ok, true)
  if (ensured.ok && ins.ok) {
    assert.equal(prop(kb.get(ins.rootIds[0]!)!, ensured.propId), 'https://a.b/clip')
  }
  const found = cmds.apiFindBlocks({ props: { 来源: 'https://a.b/clip' } })
  assert.equal(found.ok, true)
  if (found.ok) assert.equal(found.exists, true)
  assert.equal(flatten({ roots: kb.roots() }).length > 0, true)
  assert.equal(cardinalityOf(kb.propDefs()[0]), 'one')
})
