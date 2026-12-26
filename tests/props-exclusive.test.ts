/**
 * **标签专属属性、复制与提升为全局**：命令层的入口。
 *
 * 钉住的口径：
 *   · 新建专属只复用同一 owner 的专属定义，全局/别的标签的专属都不复用；
 *   · 复用不跨归属：标签页建专属、请求全局时各建各的（同名两义是两个 `propId`）；
 *   · 声明/自有值都按 `_exclusiveTo` 准入，拒绝要说话；
 *   · 复制＝新 `propId`／新选项 id、只复制 schema，值不复制；同名专属复用；
 *   · 提升＝只删 `_exclusiveTo`：值、声明、`propId` 零迁移；同名同 kind 的全局定义已存在时拒绝。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import {
  DEFAULT_PROP,
  allChoicesOf,
  copyPropDefShape,
  declaredFieldIds,
  exclusiveTagOf,
  mkBlock,
  mkPropDef,
  setChoices,
} from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { propsCommands } from '../src/app/commands/props.ts'
import type { PropsDeps } from '../src/app/commands/types.ts'

const tagBlock = (id: string, name: string): Block =>
  mkBlock(name, { props: { _aliases: [name], _lists: ['tag'] } })

const harness = (blocks: Block[]) => {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  const toasts: string[] = []
  const deps: PropsDeps = {
    kb,
    write: (_blockId, mutate) => mutate(),
    run: (fn) => {
      const r = kb.tx(fn)
      return { ops: r.ops, result: r.result }
    },
    toast: (text) => void toasts.push(text),
    repaintBlocks: () => {},
  }
  return { cmds: propsCommands(deps), kb, toasts }
}

const setup = () => {
  const book = tagBlock('book', '书')
  const film = tagBlock('film', '电影')
  book.id = 'book'
  film.id = 'film'
  const h = harness([book, film])
  return { ...h, book, film }
}

test('专属新建：写 _exclusiveTo + 声明到标签；同标签同名复用；别的标签同名新建第二个 propId', () => {
  const { cmds, kb, book, film } = setup()
  const first = cmds.createPropDef(book.id, '评分', 'number', 'declared', 'reuse', undefined, book.id)
  assert.notEqual(first, '')
  assert.equal(exclusiveTagOf(kb.get(first)), book.id)
  assert.deepEqual(declaredFieldIds(kb.get(book.id)!), [first])

  const reused = cmds.createPropDef(book.id, '评分', 'number', 'declared', 'reuse', undefined, book.id)
  assert.equal(reused, first, '同一 owner 的同名同 kind 定义复用')

  const second = cmds.createPropDef(film.id, '评分', 'number', 'declared', 'reuse', undefined, film.id)
  assert.notEqual(second, first, '别的标签的同名专属是另一个 propId')
  assert.equal(exclusiveTagOf(kb.get(second)), film.id)
  assert.deepEqual(declaredFieldIds(kb.get(film.id)!), [second])
})

test('复用不跨归属：专属在先，请求全局仍新建全局定义', () => {
  const { cmds, kb, film } = setup()
  const priv = cmds.createPropDef(film.id, '评分', 'number', 'declared', 'reuse', undefined, film.id)
  const global = cmds.createPropDef(film.id, '评分', 'number', 'declared', 'reuse')
  assert.notEqual(global, priv)
  assert.equal(exclusiveTagOf(kb.get(global)), undefined, '全局定义不带 _exclusiveTo')
  assert.equal(kb.get(global)?.props?._exclusiveTo, undefined)
  assert.deepEqual(declaredFieldIds(kb.get(film.id)!), [priv, global], '两条定义各自声明到本标签')
})

test('声明/自有值按归属准入：别的标签声明被拒；非成员块填值被拒；成员可填', () => {
  const { cmds, kb, book, film, toasts } = setup()
  const defId = cmds.createPropDef(book.id, '评分', 'number', 'declared', 'reuse', undefined, book.id)
  const beforeFilm = declaredFieldIds(kb.get(film.id)!).length

  cmds.addProp(film.id, defId, 'declared')
  assert.equal(declaredFieldIds(kb.get(film.id)!).length, beforeFilm, '别的标签不能声明它')
  assert.ok(toasts.length > 0, '拒绝不静默')

  const stranger = mkBlock('路人')
  kb.tx((tx) => tx.insert(stranger, null, kb.roots().length))
  cmds.addProp(stranger.id, defId, 'own')
  assert.equal(kb.get(stranger.id)?.props?._ownProps, undefined, '非成员不能加专属自有值')

  const member = mkBlock('书里的块', { props: { _tags: [book.id] } })
  kb.tx((tx) => tx.insert(member, null, kb.roots().length))
  cmds.addProp(member.id, defId, 'own')
  assert.deepEqual(kb.get(member.id)?.props?._ownProps, [defId])
})

test('提升：只删 _exclusiveTo；值、声明、propId 不变；同名全局已存在则拒绝', () => {
  const { cmds, kb, book, toasts } = setup()
  const defId = cmds.createPropDef(book.id, '评分', 'number', 'declared', 'reuse', undefined, book.id)
  const member = mkBlock('书里的块', { props: { _tags: [book.id], [defId]: 5 } })
  kb.tx((tx) => tx.insert(member, null, kb.roots().length))

  assert.equal(cmds.promotePropDef(defId), true)
  const def = kb.get(defId)!
  assert.equal(def.props?._exclusiveTo, undefined)
  assert.deepEqual(declaredFieldIds(kb.get(book.id)!), [defId], '原声明仍在')
  assert.equal(kb.get(member.id)?.props?.[defId], 5, '值不动')
  assert.equal(kb.get(defId)?.id, defId, 'propId 不变')
  assert.ok(toasts.some((x) => x.includes('提升')))

  const second = cmds.createPropDef(book.id, '评分', 'number', 'declared', 'reuse', undefined, book.id)
  assert.notEqual(second, defId, '提升后同名全局存在 ⇒ 再要专属是另一个 propId')
  // 把第二条也提升 ⇒ 撞上刚提升的全局同名同 kind：拒绝，字段不删
  kb.tx((tx) => tx.patch(second, (b) => delete b.props?._exclusiveTo))
  const third = cmds.createPropDef(book.id, '评分', 'number', 'declared', 'reuse', undefined, book.id)
  assert.equal(cmds.promotePropDef(third), false)
  assert.equal(exclusiveTagOf(kb.get(third)), book.id, '拒绝时归属一个字节不动')
  assert.ok(toasts.some((x) => x.includes('先改名')))
})

test('copyPropDefShape：新 propId／新选项 id，默认值重映射，_use 不复制', () => {
  const source = mkPropDef('状态', 'select', { _exclusiveTo: 'book' })
  setChoices(source, [
    { id: 'c1', label: '一' },
    { id: 'c2', label: '二' },
    { id: 'gone', label: '旧', deleted: true },
  ])
  source.props = { ...source.props, [DEFAULT_PROP]: 'c2', _use: 'priority' }

  const copy = copyPropDefShape(source, 'film')
  assert.notEqual(copy.id, source.id)
  assert.equal(exclusiveTagOf(copy), 'film')
  assert.equal(copy.props?._use, undefined, '唯一用途不复制')

  const before = allChoicesOf(source)
  const after = allChoicesOf(copy)
  assert.deepEqual(after.map((c) => c.label), ['一', '二'], '只复制活选项')
  assert.ok(after.every((c) => !before.some((old) => old.id === c.id)), '选项记录 id 必须换新')
  assert.equal(copy.props?.[DEFAULT_PROP], after[1]!.id, '默认值跟着旧选项 id 重映射')
})

test('命令：复制另一标签的专属定义并声明；再复制复用；全局定义不能复制', () => {
  const { cmds, kb, book, film, toasts } = setup()
  const sourceId = cmds.createPropDef(book.id, '评分', 'number', 'declared', 'reuse', undefined, book.id)
  const member = mkBlock('书里的块', { props: { _tags: [book.id], [sourceId]: 5 } })
  kb.tx((tx) => tx.insert(member, null, kb.roots().length))

  const copyId = cmds.copyPropDef(sourceId, film.id)
  assert.notEqual(copyId, '')
  assert.notEqual(copyId, sourceId, '复制是新 propId')
  assert.equal(exclusiveTagOf(kb.get(copyId)), film.id)
  assert.deepEqual(declaredFieldIds(kb.get(film.id)!), [copyId])
  assert.equal(kb.get(member.id)?.props?.[sourceId], 5, '源定义的值一个字节不动')

  const again = cmds.copyPropDef(sourceId, film.id)
  assert.equal(again, copyId, '当前标签已有同名专属 ⇒ 复用而不是再造一条')

  const global = cmds.createPropDef(film.id, '全局的', 'text', 'declared')
  assert.equal(cmds.copyPropDef(global, book.id), '', '全局定义没有可复制的专属状态')
  assert.ok(toasts.length > 0)
})

test('降为专属：只写 _exclusiveTo；值、声明、propId 不变；与提升互逆', () => {
  const { cmds, kb, book } = setup()
  const defId = cmds.createPropDef(book.id, '评分', 'number', 'declared', 'reuse') // 全局
  assert.equal(exclusiveTagOf(kb.get(defId)), undefined)
  const member = mkBlock('书里的块', { props: { _tags: [book.id], [defId]: 5 } })
  kb.tx((tx) => tx.insert(member, null, kb.roots().length))

  assert.equal(cmds.demotePropDef(defId, book.id), true)
  assert.equal(exclusiveTagOf(kb.get(defId)), book.id)
  assert.deepEqual(declaredFieldIds(kb.get(book.id)!), [defId], '声明不动')
  assert.equal(kb.get(member.id)?.props?.[defId], 5, '值不动')
  assert.equal(kb.get(defId)?.id, defId, 'propId 不变')

  assert.equal(cmds.promotePropDef(defId), true, '提升可逆')
  assert.equal(exclusiveTagOf(kb.get(defId)), undefined, '提升删掉 _exclusiveTo')
})

test('命令：移除声明两档：默认保留成员值；清理档只清可清理成员属性，自有槽不动', () => {
  const { cmds, kb, book } = setup()
  const defId = cmds.createPropDef(book.id, '评分', 'number', 'declared', 'reuse')
  const plain = mkBlock('普通成员', { props: { _tags: [book.id], [defId]: 5 } })
  const own = mkBlock('自有槽成员', { props: { _tags: [book.id], _ownProps: [defId], [defId]: 7 } })
  kb.tx((tx) => tx.insert(plain, null, kb.roots().length))
  kb.tx((tx) => tx.insert(own, null, kb.roots().length))

  cmds.undeclareProp(book.id, defId)
  assert.equal(declaredFieldIds(kb.get(book.id)!).includes(defId), false, '默认档摘掉声明')
  assert.equal(kb.get(plain.id)?.props?.[defId], 5, '默认档保留成员值')

  cmds.addProp(book.id, defId, 'declared')
  cmds.undeclareProp(book.id, defId, { clearMemberValues: true })
  assert.equal(declaredFieldIds(kb.get(book.id)!).includes(defId), false, '清理档也摘掉声明')
  assert.equal(kb.get(plain.id)?.props?.[defId], undefined, '清理档移除可清理成员属性')
  assert.equal(kb.get(own.id)?.props?.[defId], 7, '成员自有属性不随声明清理')
  assert.deepEqual(kb.get(own.id)?.props?._ownProps, [defId], '自有槽也不动')
})

test('降为专属的拒绝：别的页/标签声明着 / 已归别的标签 / owner 不是标签', () => {
  const { cmds, kb, book, film, toasts } = setup()
  const defId = cmds.createPropDef(book.id, '评分', 'number', 'declared', 'reuse', undefined, book.id)
  assert.equal(cmds.promotePropDef(defId), true, '先提升为全局')
  cmds.addProp(film.id, defId, 'declared')
  assert.deepEqual(declaredFieldIds(kb.get(film.id)!), [defId], 'film 也声明着它')

  assert.equal(cmds.demotePropDef(defId, book.id), false, '还有别的声明 ⇒ 拒绝')
  assert.equal(exclusiveTagOf(kb.get(defId)), undefined, '拒绝不动归属')
  assert.ok(toasts.some((x) => x.includes('声明')), '拒绝要说话')

  cmds.undeclareProp(film.id, defId)
  assert.equal(cmds.demotePropDef(defId, book.id), true, '摘掉别的声明后可以降')
  assert.equal(exclusiveTagOf(kb.get(defId)), book.id)

  assert.equal(cmds.demotePropDef(defId, film.id), false, '已归别的标签 ⇒ 拒绝')
  assert.equal(cmds.demotePropDef(defId, book.id), false, '已是该标签专属 ⇒ 拒绝')

  const plain = mkBlock('普通块')
  kb.tx((tx) => tx.insert(plain, null, kb.roots().length))
  assert.equal(cmds.demotePropDef(defId, plain.id), false, 'owner 不是标签 ⇒ 拒绝')
  assert.equal(cmds.demotePropDef(defId, 'missing'), false, 'owner 不存在 ⇒ 拒绝')
})
