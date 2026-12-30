/**
 * **行缓存 → 工作集**：只接新增的块，已加载对象的身份不变。
 *
 * 判据：
 *   · 一个 Doc 的闭包装进来之后，`store` 的块数 = 子树行数（不是库大小）；
 *   · 再装一块**不会**换掉已加载块的对象（本地编辑/选区不会指向旧副本）；
 *   · 先当根装进来、后来父块也装进来 ⇒ 同一对象挂回父下，根集合不剩孤儿。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore } from '../src/core/model/store.ts'
import { Workset } from '../src/core/storage/workset.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { RawLibraryRows } from '../src/core/storage/db-rows.ts'

type Row = Record<string, unknown>

function row(id: string, parent: string | null = null, ord: string | null = null): Row {
  return { id, parent, ord, content: '[]', created: 1, modified: 1 }
}

function rows(blocks: Row[], aliases: Row[] = [], lists: Row[] = []): RawLibraryRows {
  return { blocks, props: [], aliases, lists, meta: {} }
}

function fixture(): { store: BlockStore; ws: Workset } {
  const store = new BlockStore([])
  const ws = new Workset(store)
  return { store, ws }
}

const ids = (blocks: readonly { id: string }[]): string[] => blocks.map((b) => b.id)

test('装一个 Doc：store 只含该子树，别的块不存在', () => {
  const { store, ws } = fixture()
  const roots = ws.loadDoc(
    rows([row('p'), row('a', 'p'), row('b', 'p', 'a'), row('a1', 'a')]),
    ['p'],
  )
  assert.deepEqual(ids(roots), ['p'])
  assert.equal(store.partial, true)
  assert.deepEqual(ids(store.blocks), ['p'])
  assert.deepEqual(ids(store.find('p')!.children), ['a', 'b'])
  assert.deepEqual(ids(store.find('a')!.children), ['a1'])
  assert.equal(store.loadedCount, 4, '闭包 = 子树行数（s 是兄弟，不该进来）')
  assert.equal(store.find('s'), undefined)
  assert.equal(store.isLoaded('s'), false)
})

test('淘汰只清除离开工作集的 complete 覆盖，裸重装不继承旧完整链', () => {
  const { ws } = fixture()
  ws.loadDoc(rows([
    row('page-a'), row('child-a', 'page-a'),
    row('page-b'), row('child-b', 'page-b'),
  ]), ['page-a', 'page-b'])
  assert.equal(ws.isComplete('child-a'), true)
  assert.equal(ws.isComplete('child-b'), true)

  ws.pin(['page-b', 'child-b'])
  const evicted = ws.trim(2)
  ws.unpin(['page-b', 'child-b'])
  assert.equal(evicted, 2)
  assert.equal(ws.isLoaded('page-a'), false)
  assert.equal(ws.isLoaded('child-a'), false)
  assert.equal(ws.isComplete('page-a'), false)
  assert.equal(ws.isComplete('child-a'), false)
  assert.equal(ws.isLoaded('page-b'), true)
  assert.equal(ws.isLoaded('child-b'), true)
  assert.equal(ws.isComplete('page-b'), true, '仍驻留的完整祖先覆盖必须保留')
  assert.equal(ws.isComplete('child-b'), true, '仍驻留的完整子块覆盖必须保留')

  const content = [{ id: 'r1', t: 'ref', to: 'target', label: 'Target' }]
  ws.loadBlocks(rows([{ ...row('child-a', 'page-a'), content: JSON.stringify(content) }]))
  assert.equal(ws.isLoaded('child-a'), true)
  assert.equal(ws.isComplete('child-a'), false, '裸块重装不带父链，不能恢复 complete')
  const writes = ws.relationWritesFor([{
    e: 'block', id: 'child-a', op: 'upsert', value: { content }, at: 1,
  }])
  assert.equal(writes.some((w) => w.table === 'BlockRelation' && w.op === 'upsert'), false, '不能凭旧 complete 生成错误 from_root')
})

test('再装一块：已加载块的对象身份不变，新块按行接进工作集', () => {
  const { store, ws } = fixture()
  ws.loadDoc(rows([row('p'), row('a', 'p'), row('b', 'p', 'a')]), ['p'])
  const before = store.find('a')
  assert.ok(before)
  ws.loadBlocks(rows([row('a', 'p'), row('b', 'p', 'a')], [{ block: 'a', name: 'A', pos: 0 }]))
  assert.equal(store.find('a'), before, '同一个 id 不许换成第二个对象')
  assert.equal(store.isLoaded('b'), true)
})

test('先当根装、后装父块：同一对象挂回父下，不留两个副本', () => {
  const { store, ws } = fixture()
  // 一次只装 a：父 p 不在行里 ⇒ a 暂时是根（rowsToWorkspace 的显式兜底）
  ws.loadDoc(rows([row('a', 'p')]), ['a'])
  const a = store.find('a')
  assert.ok(a)
  assert.deepEqual(ids(store.blocks), ['a'])

  ws.loadDoc(rows([row('p'), row('a', 'p'), row('b', 'p', 'a')]), ['p'])
  assert.equal(store.find('a'), a, '父块后到不许换对象')
  assert.deepEqual(ids(store.blocks), ['p'], 'a 不再是根')
  assert.deepEqual(ids(store.find('p')!.children), ['a', 'b'])
  assert.equal(store.loadedCount, 3)
})

test('顶层兄弟按 ord 保持顺序；已加载块重排时按 ord 插入', () => {
  const { store, ws } = fixture()
  ws.loadDoc(rows([row('p', null, 'a'), row('s', null, 'b')]), ['p', 's'])
  assert.deepEqual(ids(store.blocks), ['p', 's'])
  // p 的子树里先装 b、再装 a（a 排在 b 前）
  ws.loadBlocks(rows([row('b', 'p', 'b')]))
  ws.loadBlocks(rows([row('a', 'p', 'a'), row('b', 'p', 'b')]))
  assert.deepEqual(ids(store.find('p')!.children), ['a', 'b'])
})


test('全局身份块装载后，同步全局读（pages/tags/propDefs/trash）在工作集模式下正确', () => {
  const { store, ws } = fixture()
  const kb = new MemoryKb(store)
  // 今日文档里的一块（引用了 TAG_A）＋ 全局身份块（页/标签/定义/回收站根）
  ws.loadDoc(
    rows(
      [row('day'), row('note', 'day')],
      [],
    ),
    ['day'],
  )
  ws.loadBlocks(
    rows(
      [
        { id: 'PAGE_X', parent: null, ord: 'a', content: '[]', created: 1, modified: 1 },
        { id: 'TAG_A', parent: null, ord: 'b', content: '[]', created: 1, modified: 1 },
        { id: 'DEF', parent: null, ord: 'c', content: '[]', created: 1, modified: 1, kind: 'text' },
        { id: 'gone', parent: null, ord: 'd', content: '[]', created: 1, modified: 1, deleted: 5 },
      ],
      [],
      [
        { block: 'PAGE_X', list: 'page' },
        { block: 'TAG_A', list: 'tag' },
      ],
    ),
  )
  assert.deepEqual(kb.pages().map((b) => b.id), ['PAGE_X'])
  assert.deepEqual(kb.tags().map((b) => b.id), ['TAG_A'])
  assert.deepEqual(kb.propDefs().map((b) => b.id), ['DEF'])
  assert.deepEqual(kb.trash().map((b) => b.id), ['gone'])
  // 成员解析（tagsOf）也吃这份身份块：文档里的块带 _tags ⇒ chip 有名字
  store.find('note')!.props = { _tags: ['TAG_A'] }
  assert.deepEqual(kb.tagsOf('note').map((b) => b.id), ['TAG_A'])
})

test('装载推进装载代次并唤醒订阅者（只报新进来的块）', () => {
  const { store, ws } = fixture()
  const heard: string[][] = []
  store.subscribeLoaded((ids) => heard.push([...ids]))
  ws.loadDoc(rows([row('p'), row('a', 'p')]), ['p'])
  assert.equal(store.loadRevision, 1, '第一批装载推进一代')
  assert.deepEqual(heard, [['p', 'a']], '唤醒带的是这一批新进来的块')
  // 原样再装同一批：没有新块 ⇒ 不推进、不唤醒（读面没变，不惊动依赖方）
  ws.loadBlocks(rows([row('p'), row('a', 'p')]))
  assert.equal(store.loadRevision, 1)
  assert.deepEqual(heard, [['p', 'a']])
  // 补装一个新子块：代次再推一格，唤醒只报新块
  ws.loadBlocks(rows([row('a1', 'a')]))
  assert.equal(store.loadRevision, 2)
  assert.deepEqual(heard, [['p', 'a'], ['a1']])
})
