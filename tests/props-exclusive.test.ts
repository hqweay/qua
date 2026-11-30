/**
 * **标签专属属性与提升为全局**：命令层的四个入口。
 *
 * 钉住的口径：
 *   · 新建专属只复用同一 owner 的专属定义，全局/别的标签的专属都不复用；
 *   · 复用不跨归属：标签页建专属、请求全局时各建各的（同名两义是两个 `propId`）；
 *   · 声明/自有值都按 `_exclusiveTo` 准入，拒绝要说话；
 *   · 提升＝只删 `_exclusiveTo`：值、声明、`propId` 零迁移；同名同 kind 的全局定义已存在时拒绝。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import { declaredFieldIds, exclusiveTagOf, mkBlock } from '../src/core/index.ts'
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
