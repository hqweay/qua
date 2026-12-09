/**
 * `core.api/ensure-property` 的验收：显式构造才建（label+kind+format+cardinality）、
 * 同名同形复用（created 可见、零事务）、三类冲突响亮报错不建第二定义、与 insert 组合闭环。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import {
  cardinalityOf,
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
    runNoUndo: (fn) => {
      txCount++
      const r = kb.tx(fn)
      return { ops: r.ops, result: r.result }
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
