/**
 * **按名加归属边**（`core.belongs-to/add-by-name`）：名字没有对应块时先建块再写边。
 *
 * 钉住四件事：
 *   · 新块的露面**继承被配的那一块**（页→页、标签→标签、兼位→兼位），普通块回落页；
 *   · 建块与写边同一笔：成功时块在库里、边在子块上，两样齐全；
 *   · 同名块已存在（哪怕没露面、进不了候选）⇒ 复用它补露面，不建第二个同名的；
 *   · 自环／重复／成环在写之前就拒：补露面那一步也不发生（不留半截状态）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import {
  appendEdge,
  buildAdjacency,
  checkEdge,
  cyclePathLabels,
  danglingOf,
  listsOf,
  mkTagBlock,
  parentIdsOf,
  pruneGone,
  prop,
} from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { belongsToCommands } from '../src/app/commands/belongs-to.ts'
import type { BelongsToDeps } from '../src/app/commands/types.ts'

/** 带名字的块（测试自己定 id，便于断言） */
function named(id: string, name: string, lists: ('page' | 'tag')[] = []): Block {
  const b = mkTagBlock(name)
  b.id = id
  b.props = lists.length > 0 ? { _aliases: [name], _lists: lists } : { _aliases: [name] }
  return b
}
const tag = (id: string, name: string): Block => named(id, name, ['tag'])
const page = (id: string, name: string): Block => named(id, name, ['page'])
const plain = (id: string, name: string): Block => named(id, name)

function harness(initial: Block[]): { cmds: ReturnType<typeof belongsToCommands>; kb: MemoryKb; toasts: string[] } {
  const store = new BlockStore([])
  const kb = new MemoryKb(store)
  const toasts: string[] = []
  kb.tx((tx) => initial.forEach((b, i) => tx.insert(b, null, i)))
  const adj = () => buildAdjacency(kb.roots())
  const deps: BelongsToDeps = {
    kb,
    checkAdd: (child, parent) => checkEdge(child, parent, adj()),
    cycleLabels: (path) => cyclePathLabels(path, adj(), (id) => id),
    danglingOf: (child) => danglingOf(child, adj()),
    pruneGone: (child) => pruneGone(child, adj()),
    run: (fn) => kb.tx(fn).result,
    write: (_blockId, mutate) => mutate(),
    toast: (text) => void toasts.push(text),
    shortId: (id) => id,
  }
  return { cmds: belongsToCommands(deps), kb, toasts }
}

const byAlias = (kb: MemoryKb, name: string): Block | undefined =>
  kb.roots().find((b) => (prop(b, '_aliases') as string[] | undefined)?.includes(name))

test('普通块配归属：新块回落页，建块＋写边一起落地', () => {
  const child = plain('c1', '笔记甲')
  const { cmds, kb } = harness([child])

  assert.equal(cmds.addBelongsToByName('c1', '项目一'), true)
  const made = byAlias(kb, '项目一')
  assert.ok(made, '新块在库里')
  assert.deepEqual(listsOf(made!), ['page'], '无露面可继承 ⇒ 回落页')
  assert.deepEqual(parentIdsOf(kb.get('c1')!), [made!.id], '边写在子块上')
})

test('露面继承：标签的子块建标签父级；兼位块建兼位父级', () => {
  const t = tag('t1', '演员')
  const both = named('b1', '既页又标', ['page', 'tag'])
  const { cmds, kb } = harness([t, both])

  assert.equal(cmds.addBelongsToByName('t1', '人物'), true)
  assert.deepEqual(listsOf(byAlias(kb, '人物')!), ['tag'], '标签块的上级也是标签')
  assert.equal(cmds.addBelongsToByName('b1', '双面父'), true)
  assert.deepEqual(listsOf(byAlias(kb, '双面父')!), ['page', 'tag'], '兼位的子块建兼位的父级')
  assert.equal(
    kb.roots().filter((b) => (prop(b, '_aliases') as string[] | undefined)?.includes('双面父')).length,
    1,
    '同名块只有一个（事务中途别名索引还没更新，第二步不许再按名新建）',
  )
})

test('同名普通块已存在：复用它补露面，不建第二个同名的', () => {
  const child = plain('c1', '笔记甲')
  const existing = plain('e1', '旧项目')
  const { cmds, kb } = harness([child, existing])
  const rootsBefore = kb.roots().length

  assert.equal(cmds.addBelongsToByName('c1', '旧项目'), true)
  assert.equal(kb.roots().length, rootsBefore, '没有新建第二个块')
  assert.deepEqual(listsOf(kb.get('e1')!), ['page'], '回落页补在它身上')
  assert.deepEqual(parentIdsOf(kb.get('c1')!), ['e1'])
})

test('按名加归属遇到回收站名字：不建父块、不写边', () => {
  const child = plain('c1', '笔记甲')
  const deleted = page('deleted', 'same-name')
  const { cmds, kb, toasts } = harness([child, deleted])
  kb.tx((tx) => tx.remove(deleted.id))
  const rootsBefore = kb.roots().map((block) => block.id)

  assert.equal(cmds.addBelongsToByName(child.id, 'same-name'), false)
  assert.deepEqual(kb.roots().map((block) => block.id), rootsBefore)
  assert.deepEqual(parentIdsOf(kb.get(child.id)!), [])
  assert.match(toasts.at(-1)!, /回收站中已有这个名字/)
})

test('自环／成环／重复：写之前就拒，不补露面、不写边', () => {
  const self = plain('s1', '自己')
  const a = page('a1', '甲页')
  const b = plain('b1', '乙块')
  appendEdge(b, a) // 乙块归在甲页下 ⇒ 甲页再归乙块就成环
  const { cmds, kb } = harness([self, a, b])

  assert.equal(cmds.addBelongsToByName('s1', '自己'), false, '自己的名字 ⇒ 自环')
  assert.deepEqual(listsOf(kb.get('s1')!), [], '自环被拒时没给自己补露面')
  assert.deepEqual(parentIdsOf(kb.get('s1')!), [], '没有写边')

  assert.equal(cmds.addBelongsToByName('a1', '乙块'), false, '成环')
  assert.deepEqual(listsOf(kb.get('b1')!), [], '成环被拒时没给乙块补露面')
  assert.deepEqual(parentIdsOf(kb.get('a1')!), [], '没有写边')

  assert.equal(cmds.addBelongsToByName('b1', '甲页'), false, '甲页已经是乙块的上级 ⇒ 重复')
  assert.deepEqual(parentIdsOf(kb.get('b1')!), ['a1'], '边没有被写第二遍')
  assert.equal(kb.roots().filter((x) => x.id === 'b1').length, 1)

  assert.equal(cmds.addBelongsToByName('b1', '  '), false, '空名不建块')
  assert.equal(cmds.addBelongsToByName('nope', '甲页'), false, '子块不在 ⇒ 不建块')
  assert.equal(byAlias(kb, '甲页')!.id, 'a1', '没有多出同名的块')
})
