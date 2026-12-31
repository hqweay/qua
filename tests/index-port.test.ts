/**
 * **IndexPort 的等式断言**：`rebuild(全量)` 与「一路 `applyOps` 增量」必须逐字节一致。
 *
 * 指向边住在块内容里（引用 run）⇒ fixture 直接把引用写进块；没有第二份原子数组。
 * 这组测试钉的是「增量漏了一种失效点、但界面上只是偶尔少一条」的静默错误。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyOps,
  ensureIndexLists,
  fingerprint,
  findJournalDay,
  incomingCount,
  incomingIds,
  indexPathOf,
  journalDays,
  journalIdByDate,
  lookupBlock,
  orderSequenceOf,
  queryByIndex,
  rebuild,
  runQuery,
  tagIdByName,
  tagMemberIdsOf,
  walkForest,
  type Index,
} from '../src/core/index.ts'
import type { Block } from '../src/core/model/model.ts'
import { writeBlockContent } from '../src/core/model/model.ts'
import { plainText, textRuns, type RefRun } from '../src/core/model/runs.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { applyOps as applyForestOps, diff } from '../src/core/kb/diff.ts'
import type { Op, Tx } from '../src/core/kb/types.ts'
import { assertDerivedCaches } from './cache-probe.ts'

const b = (id: string, text: string, extra: Partial<Block> = {}): Block => ({ id, content: textRuns(text), children: [], ...extra })

/** 一枚引用 run（指向边就长这样） */
const ref = (id: string, to: string, extra: Partial<RefRun> = {}): RefRun => ({ id, t: 'ref', to, ...extra })

/** 把引用 run 追加进一块的内容（block 上多处引用 ⇒ 多枚 run） */
const withRefs = (block: Block, ...refs: RefRun[]): Block => {
  block.content = [...block.content, ...refs]
  return block
}

/** 一份小而全的库：页 / 子块 / 标签块 / journal 都在；标签走块上的 `_tags` */
function fixture() {
  const todo = b('t1', 'todo', { props: { _aliases: ['todo'], _lists: ['tag'], _icon: 'lucide:hash' } })
  const design = b('t2', '设计', { props: { _aliases: ['设计'], _lists: ['tag'] } })
  const journal = b('j1', '', { props: { _date: '2026-10-21' }, children: [b('j1a', '今天', { props: { _tags: ['t2'] } })] })
  const p1 = b('p1', '页面一', {
    props: { _aliases: ['页面一'], _lists: ['page'] },
    children: [
      b('a', '甲', { props: { _tags: ['t1'] } }),
      b('b', '乙', { children: [b('b1', '乙的子块', { props: { _tags: ['t1'] } })] }),
    ],
  })
  // 甲 引用 页面二（e2）；丙 引用 页面一（e1）——边都住在源块的内容里
  withRefs((p1.children[0] as Block), ref('e2', 'p2'))
  const p2 = b('p2', '页面二', { props: { _aliases: ['页面二'], _lists: ['page'] }, children: [withRefs(b('c', '丙'), ref('e1', 'p1'))] })
  const forest = [journal, p1, p2, todo, design]
  return { forest }
}

/**
 * **op 驱动的等式断言**：在真 `MemoryKb` 上跑一笔 tx，把这批 op 喂给 `applyOps`，
 * 每批之后与「当前库的全量重建」比指纹——两条路径必须逐字节一致。
 */
function txStep(kb: MemoryKb, store: BlockStore, idx: Index, fn: (tx: Tx) => void): Index {
  const r = kb.tx(fn, {})
  const next = applyOps(idx, r.ops, store.blocks)
  assert.equal(
    fingerprint(next),
    fingerprint(rebuild(store.blocks)),
    `这批 op（${r.ops.length} 条）走增量后必须与全量重建逐字节一致`,
  )
  // 派生缓存不是第二份真相：每批之后都必须与「从森林现算」一致
  assertDerivedCaches(next, store.blocks, `这批 op（${r.ops.length} 条）`)
  return next
}

/** 从 fixture 起一套真库（BlockStore ＋ MemoryKb ＋ 初始索引） */
function kbFixture() {
  const { forest } = fixture()
  const store = new BlockStore(JSON.parse(JSON.stringify(forest)))
  const kb = new MemoryKb(store)
  return { store, kb, idx: rebuild(store.blocks) }
}

/** 某块当前内容里那枚引用 run（按 id 取；改向/删除都拿它当旧值） */
const refOf = (store: BlockStore, blockId: string, runId: string): RefRun => {
  const hit = store.find(blockId)?.content.find((r) => r.t === 'ref' && r.id === runId)
  assert.ok(hit, `块 ${blockId} 里应有引用 run ${runId}`)
  return hit as RefRun
}

/* ------------------------------------------------------------ 基本形状 */

test('rebuild：各表都建起来（块 / 关系边 / 标签成员 / 名字与日期）', () => {
  const { forest } = fixture()
  const idx = rebuild(forest)

  assert.equal(plainText(lookupBlock(idx, 'b1')!.content), '乙的子块')
  assert.deepEqual(incomingIds(idx, 'p1').sort(), ['c'], '引用的入向边')
  assert.deepEqual(tagMemberIdsOf(idx, 't1').sort(), ['a', 'b1'], '标签成员来自块上的 `_tags`')
  assert.deepEqual(tagMemberIdsOf(idx, 't2').sort(), ['j1a'])
  assert.equal(tagIdByName(idx, 'todo'), 't1')
  assert.equal(tagIdByName(idx, ' TODO '), 't1', '名字规范化只有一个口径')
  assert.equal(journalIdByDate(idx, '2026-10-21'), 'j1')
})

test('rebuild：`[[标签块]]` 的**引用**不算标签成员（两张表不能合并）', () => {
  const forest = [
    b('t1', 'todo', { props: { _aliases: ['todo'], _lists: ['tag'] } }),
    b('p', '页面', { props: { _aliases: ['页面'], _lists: ['page'] }, children: [withRefs(b('a', '甲'), ref('e1', 't1'))] }),
  ]
  const idx = rebuild(forest)
  assert.deepEqual(incomingIds(idx, 't1'), ['a'], '入向边算它')
  assert.deepEqual(tagMemberIdsOf(idx, 't1'), [], '但成员列表里不该有它')
})

test('rebuild：标签归属不进 `incoming`（它没有边数，只有成员关系）', () => {
  const { forest } = fixture()
  const idx = rebuild(forest)
  assert.deepEqual(incomingIds(idx, 't1'), [], '没人用 `[[todo]]` 引用它 ⇒ 入向边为空')
  assert.deepEqual(tagMemberIdsOf(idx, 't1').sort(), ['a', 'b1'], '但成员列表非空')
})

test('rebuild：标签名按规范化取先序第一个（与 ensureTag 同口径）', () => {
  const forest = [
    b('t1', 'Todo', { props: { _aliases: ['Todo'], _lists: ['tag'] } }),
    b('t2', 'todo', { props: { _aliases: ['todo'], _lists: ['tag'] } }),
  ]
  const idx = rebuild(forest)
  assert.equal(tagIdByName(idx, 'todo'), 't1', '同名标签取先序第一个，不随机')
})

test('rebuild：标签的**每一个**别名都进名字表（重复时先序第一个赢）', () => {
  const tagged = b('t1', 'todo', { props: { _aliases: ['todo', '待办', '项目/todo'], _lists: ['tag'] } })
  const idx = rebuild([tagged])
  assert.equal(tagIdByName(idx, 'todo'), 't1')
  assert.equal(tagIdByName(idx, ' 待办 '), 't1', '别名也走同一处规范化')
  assert.equal(tagIdByName(idx, '项目/todo'), 't1', '带 / 的全名也是地址')
  assert.equal(tagIdByName(idx, '项目'), undefined, '解析不按叶子猜（显示才取叶子）')
})

test('rebuild：没有别名的「标签」不进名字表（地址是准入条件）', () => {
  const idx = rebuild([b('t1', 'todo', { props: { _lists: ['tag'] } })])
  assert.deepEqual([...idx.tags.keys()], [])
})

test('日期索引与 journalDays 同口径：嵌在子树里的一天，两条路给同一个答案', () => {
  // 「索引认得它、日记流看不见」曾是同一个 bug 的两面。这里把两条路摆在一起：
  // 索引（`journalIdByDate`）与扫描（`findJournalDay`）必须同口径 —— 整片森林、先序第一个。
  const forest = [
    b('p1', '页面', {
      props: { _aliases: ['页面'], _lists: ['page'] },
      children: [b('j1', '', { props: { _date: '2026-10-19' } })],
    }),
  ]
  const idx = rebuild(forest)
  assert.equal(journalIdByDate(idx, '2026-10-19'), 'j1')
  assert.equal(findJournalDay(forest, '2026-10-19')?.id, 'j1')
})

/* ------------------------------------------------------------ 那条等式（op 驱动） */

test('等式：改标签名走 tx ⇒ 名字表换主，旧名字不残留', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    tx.setAliases('t1', ['待办'])
  })
  assert.equal(tagIdByName(next, '待办'), 't1')
  assert.equal(tagIdByName(next, 'todo'), undefined, '旧名字必须摘掉（增量最容易漏的就是它）')
})

test('等式：删子树走 tx ⇒ 块/归属/名字/根表一起退场', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    tx.remove('b') // 它带着 b1；a/b1 都打了 #todo ⇒ 成员表要收掉
  })
  assert.equal(lookupBlock(next, 'b'), undefined)
  assert.equal(lookupBlock(next, 'b1'), undefined, '子树里的块不该还在')
  assert.deepEqual(tagMemberIdsOf(next, 't1'), ['a'], 'b1 的归属一起收掉')
})

test('等式：删掉先序认领者后，同名词块接手（heir 规则）', () => {
  const { forest } = fixture()
  forest.push(b('t3', 'todo', { props: { _aliases: ['todo'], _lists: ['tag'] } }))
  const store = new BlockStore(JSON.parse(JSON.stringify(forest)))
  const kb = new MemoryKb(store)
  let idx2 = store.index
  assert.equal(tagIdByName(idx2, 'todo'), 't1', '既有重复数据仍按先序第一个活动 owner 解析')
  idx2 = txStep(kb, store, idx2, (tx) => {
    tx.remove('t1')
  })
  assert.equal(tagIdByName(idx2, 'todo'), 't3', '认领者退场后活动名字要有人接手')
  assert.equal(lookupBlock(idx2, 't1'), undefined)
})

test('别名占用表保留回收站名，活动查找不变；恢复复用，purge 才移除', () => {
  const root = b('trash-root', '根', {
    props: { _aliases: ['root-address'] },
    children: [b('trash-child', '子', { props: { _aliases: ['child-address'] } })],
  })
  const store = new BlockStore([root])
  const kb = new MemoryKb(store)
  let idx = store.index
  assert.equal(idx.aliases.get('root-address'), root.id)
  assert.equal(idx.aliasClaims.get('root-address'), root.id)
  assert.equal(idx.aliasClaims.get('child-address'), 'trash-child')

  idx = txStep(kb, store, idx, (tx) => tx.remove(root.id))
  assert.equal(idx.aliases.has('root-address'), false, 'trash is not a live lookup hit')
  assert.equal(idx.aliases.has('child-address'), false, 'inherited-hidden child is not a live lookup hit')
  assert.equal(idx.aliasClaims.get('root-address'), root.id, 'soft delete keeps root address occupied')
  assert.equal(idx.aliasClaims.get('child-address'), 'trash-child', 'soft delete keeps descendant address occupied')

  idx = txStep(kb, store, idx, (tx) => tx.restore(root.id))
  assert.equal(idx.aliases.get('root-address'), root.id)
  assert.equal(idx.aliases.get('child-address'), 'trash-child')
  assert.equal(idx.aliasClaims.get('root-address'), root.id)

  idx = txStep(kb, store, idx, (tx) => tx.remove(root.id))
  const purgeOps = kb.purgeTrash([root.id])
  assert.ok(purgeOps.length > 0)
  idx = store.index
  assert.equal(idx.aliasClaims.has('root-address'), false, 'permanent purge releases the address')
  assert.equal(idx.aliasClaims.has('child-address'), false, 'purge cascades address release through subtree')
  assert.equal(fingerprint(idx), fingerprint(rebuild(store.blocks)))
})

test('等式：移动子树走 tx ⇒ rootOf 全子树重打', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    tx.move('b', 'p2', 0)
  })
  assert.equal(lookupBlock(next, 'b1'), store.find('b1'))
  // rootOf 已由等式断言兜底；这里点一句「跟着新顶层走」的可读出口
  assert.equal(next.rootOf.get('b1'), 'p2')
})

test('parentOf：重建填树父（顶层 null），路径沿父链从根到它', () => {
  const idx = rebuild(fixture().forest)
  assert.equal(idx.parentOf.get('p1'), null, '森林顶层没有父')
  assert.equal(idx.parentOf.get('b'), 'p1')
  assert.equal(idx.parentOf.get('b1'), 'b')
  assert.deepEqual(indexPathOf(idx, 'b1').map((x) => x.id), ['p1', 'b', 'b1'])
  assert.deepEqual(indexPathOf(idx, 'nope'), [], '索引里没有 ⇒ 不给半截路径')
})

test('parentOf：加/摘 page 露面不改树父（换露面没换位置）', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    tx.setLists('a', ['page'])
  })
  assert.equal(next.parentOf.get('a'), 'p1')
  assert.equal(next.parentOf.get('b1'), 'b')
})

test('等式：移动子树走 tx ⇒ parentOf 只改被移的那一块', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    tx.move('b', 'p2', 0)
  })
  assert.equal(next.parentOf.get('b'), 'p2', '被移的块换父')
  assert.equal(next.parentOf.get('b1'), 'b', '后代的父没变（它还是 b 的孩子）')
  assert.deepEqual(indexPathOf(next, 'b1').map((x) => x.id), ['p2', 'b', 'b1'])
})

test('等式：同笔先建子块再移到新父下，位置 op 先于父块入表也能定位', () => {
  const { store, kb, idx } = kbFixture()
  const child = b('child', '新子')
  const parent = b('parent', '新父')
  const next = txStep(kb, store, idx, (tx) => {
    tx.insert(child, 'p1', 0)
    tx.insert(parent, 'p2', 0)
    tx.move(child.id, parent.id, 0)
  })
  assert.equal(next.all.get(child.id), child)
  assert.equal(next.parentOf.get(child.id), parent.id)
  assert.equal(next.rootOf.get(child.id), 'p2')
})

test('all：软删只从可见表退场，块与它的子树仍留在「树上有谁」里', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => tx.remove('b'))
  assert.equal(lookupBlock(next, 'b'), undefined, '可见表里没有它')
  assert.equal(next.blocks.has('b'), false)
  assert.equal(next.all.get('b')?.id, 'b', '全部块表里还在（恢复路径要按 id 找到它）')
  assert.equal(next.parentOfAll.get('b'), 'p1', '父链仍是树上的真实父')
  assert.equal(next.all.has('b1'), true, '子树跟着留在树上')
  assert.equal(next.parentOfAll.get('b1'), 'b')
})

test('all：清除一个**已经软删过**的块 ⇒ 「树上有谁」里也必须消失', () => {
  const { store, kb, idx } = kbFixture()
  const soft = txStep(kb, store, idx, (tx) => tx.remove('b'))
  assert.ok(soft.all.has('b'))
  // 清除没有 Tx 入口（它只由撤销一次插入产生）：用 diff 造同一批 op
  const target = JSON.parse(JSON.stringify(store.blocks)) as Block[]
  const p1 = target.find((x) => x.id === 'p1')!
  p1.children = p1.children.filter((x) => x.id !== 'b')
  const ops = diff(store.blocks, target)
  applyForestOps(store.blocks, ops, store.undoLookup())
  const next = applyOps(soft, ops, store.blocks)
  assert.equal(next.all.has('b'), false, '清除过的块不能留在全部块表里')
  assert.equal(next.all.has('b1'), false, '子树一并消失')
  assert.equal(next.parentOfAll.has('b'), false)
  assert.equal(fingerprint(next), fingerprint(rebuild(store.blocks)), '增量仍与全量逐字节一致')
})

test('同一批里新建并软删：块仍在全部块表里（增量＝全量）', () => {
  const store = new BlockStore([])
  const idx = rebuild([])
  const ops: Op[] = [
    { e: 'block', op: 'upsert', id: 'x', value: { parent: null, prev: null, ord: 'a0', created: 1, modified: 1, content: textRuns('软删的块') }, at: 1 },
    { e: 'block', op: 'exist', id: 'x', state: 'deleted', at: 2 },
  ]
  applyForestOps(store.blocks, ops)
  const next = applyOps(idx, ops, store.blocks)
  assert.ok(next.all.has('x'), '软删块必须在 all 表：恢复/后续编辑都按 id 找它')
  assert.equal(next.blocks.has('x'), false, '可见表里不该有')
  assert.equal(fingerprint(next), fingerprint(rebuild(store.blocks)), '增量仍与全量逐字节一致')
})

test('rootOf：page 只是露面，不是作用域——页嵌在天下时仍归天', () => {
  const day = b('day', '', {
    props: { _date: '2026-10-21' },
    children: [b('p', '页', { props: { _aliases: ['页'], _lists: ['page'] }, children: [b('x', 'X')] })],
  })
  const idx = rebuild([day])
  assert.equal(idx.rootOf.get('p'), 'day', '页自己不是新的作用域')
  assert.equal(idx.rootOf.get('x'), 'day', '页里的块也不归页，仍归顶层根')
})

test('rootOf：加/摘 page 露面不改根（同一个块换露面，位置没动）', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    tx.setLists('a', ['page'])
  })
  assert.equal(next.rootOf.get('a'), 'p1', '加 page 露面不改它所在的顶层根')
  assert.equal(next.rootOf.get('b1'), 'p1')
})

test('backrefsOf：按来源顶层根聚合；页嵌在天下时来源根是天', async () => {
  const { backrefsOf } = await import('../src/core/index.ts')
  const target = b('target', '目标')
  const day = b('day', '', {
    props: { _date: '2026-10-21' },
    children: [
      b('p', '页', {
        props: { _aliases: ['页'], _lists: ['page'] },
        children: [withRefs(b('src', '源'), ref('e', 'target'))],
      }),
    ],
  })
  const out = backrefsOf({ blocks: [day, target], targetId: 'target' })
  assert.equal(out.length, 1)
  assert.equal(out[0]!.rootId, 'day', '来源根是顶层根，不是最近的 page 露面')
})

test('等式：插入带归属的新块走 tx ⇒ 块/成员/根表一起进场', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    tx.insert(b('fresh', '新块', { props: { _tags: ['t1'] } }), 'p2', 0)
  })
  assert.equal(plainText(lookupBlock(next, 'fresh')!.content), '新块')
  assert.deepEqual(tagMemberIdsOf(next, 't1').sort(), ['a', 'b1', 'fresh'])
  assert.equal(next.rootOf.get('fresh'), 'p2')
})

test('等式：改归属走 tx ⇒ 成员表跟着搬（不碰名字表）', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    tx.setTags('a', [])
    tx.setTags('c', ['t1'])
  })
  assert.deepEqual(tagMemberIdsOf(next, 't1').sort(), ['b1', 'c'])
})

test('等式：引用改向走 tx ⇒ 旧边摘掉、新边算上（簿记要记得旧指向）', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    // e1 原来指向 p1（源块 c）⇒ 同一条引用改成指向 p2
    const old = refOf(store, 'c', 'e1')
    tx.patch('c', (x) => writeBlockContent(x, [...textRuns('丙'), { ...old, to: 'p2' }]))
  })
  assert.deepEqual(incomingIds(next, 'p1'), [], '旧指向必须摘干净')
  assert.equal(incomingCount(next, 'p2', 'c'), 1, '新指向算上')
  assert.equal(incomingCount(next, 'p2', 'a'), 1, '别人的边不受影响')
})

test('等式：删引用走 tx ⇒ 边退场（内容里那枚 run 整个没了）', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    tx.patch('c', (x) => writeBlockContent(x, textRuns('丙')))
  })
  assert.deepEqual(incomingIds(next, 'p1'), [])
})

test('等式：不碰引用的内容补丁走 tx ⇒ 边原样（内容变了但指向没变）', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    // 改字但**保留**那枚引用 run：指向没变 ⇒ 边不该动
    const e2 = refOf(store, 'a', 'e2')
    tx.patch('a', (x) => writeBlockContent(x, [...textRuns('甲改了字'), e2]))
  })
  assert.equal(incomingCount(next, 'p2', 'a'), 1, '内容补丁不动边')
  assert.equal(plainText(store.find('a')!.content), '甲改了字')
})

test('等式：一串混合 tx 累积（改名/移动/插入/引用/删除）⇒ 每步都与全量一致', () => {
  const { store, kb, idx } = kbFixture()
  let cur = idx
  cur = txStep(kb, store, cur, (tx) => {
    tx.setAliases('t1', ['待办'])
  })
  cur = txStep(kb, store, cur, (tx) => {
    tx.move('b', 'p2', 0)
  })
  cur = txStep(kb, store, cur, (tx) => {
    tx.insert(b('p3', '页面三', { props: { _aliases: ['页面三'], _lists: ['page'] } }), null, store.blocks.length)
  })
  cur = txStep(kb, store, cur, (tx) => {
    tx.patch('c', (x) => writeBlockContent(x, [...x.content, ref('e9', 'p3')]))
  })
  cur = txStep(kb, store, cur, (tx) => {
    tx.remove('p1')
  })
  assert.equal(
    fingerprint(cur),
    fingerprint(rebuild(store.blocks)),
    '一连串 tx 之后增量仍与全量逐字节一致',
  )
})

test('applyOps：空 op ⇒ 原样返回（不是「重建一遍」）', () => {
  const { store, idx } = kbFixture()
  assert.equal(applyOps(idx, [], store.blocks), idx, '没有变化就别重算')
})

test('fingerprint：兄弟顺序是内容（换序必须红）；同一棵树不假红', () => {
  const a = b('x', 'X', { props: { _aliases: ['X'], _lists: ['page'] }, children: [withRefs(b('y', 'Y'), ref('e1', 'x'), ref('e2', 'z'))] })
  const c = b('z', 'Z', { props: { _aliases: ['Z'], _lists: ['page'] } })
  assert.equal(fingerprint(rebuild([a, c])), fingerprint(rebuild([a, c])), '同一棵树 ⇒ 同一指纹')
  assert.notEqual(
    fingerprint(rebuild([a, c])),
    fingerprint(rebuild([c, a])),
    '森林顶层顺序变了（顺序是内容）⇒ 先序指纹必须变',
  )
})

/* ------------------------------------------------------------ 接进共享 store */

/**
 * 索引真正被用起来的地方是 `BlockStore`：`find` 从「遍历森林」换成「查表」。
 *
 * ⚠️ 这里钉的是**失效时机**——索引错不会崩，只会静默读到旧数据，
 *    所以「改完必须能读到新值」要逐个路径验。
 */
test('store.find：走索引，且**经事务**的结构变化后能查到新块', async () => {
  const { forest } = fixture()
  const store = new BlockStore(JSON.parse(JSON.stringify(forest)))
  const kb = new MemoryKb(store)

  assert.equal(plainText(store.find('b1')!.content), '乙的子块')
  assert.equal(store.find('不存在'), undefined)

  // 加一块（走事务）⇒ 索引按 op 修补 ⇒ 查得到
  const fresh = b('new', '新块')
  kb.tx((tx) => tx.insert(fresh, 'p2', 0))
  assert.equal(plainText(store.find('new')!.content), '新块', '结构变化后新块要能被查到')
})

test('store.find：挖掉一块（走事务）⇒ 查不到了（不是留着旧条目）', async () => {
  const { forest } = fixture()
  const store = new BlockStore(JSON.parse(JSON.stringify(forest)))
  const kb = new MemoryKb(store)
  assert.equal(plainText(store.find('b1')!.content), '乙的子块')

  kb.tx((tx) => tx.remove('b'))
  assert.equal(store.find('b1'), undefined, '删掉的块不该还能查到')
})

test('store.index：块是**活引用**（改字不用重建就可见），但名字表要**按 op 修补**', async () => {
  const { forest } = fixture()
  const store = new BlockStore(JSON.parse(JSON.stringify(forest)))
  const kb = new MemoryKb(store)

  // ① 活引用：拿到的那块就是 store 里那块 ⇒ 改字立刻可见（不需要重建）
  const block = store.find('t1')!
  writeBlockContent(block, textRuns('改了'))
  assert.equal(plainText(store.find('t1')!.content), '改了', '块是活引用，不是拷贝')

  // ② **名字表**是快照：直改正文不会让它跟上（那是「没走事务」的形状）
  assert.equal(tagIdByName(store.index, 'todo'), 't1', '直改正文时名字表不动')

  // ③ 走一次事务 ⇒ 名字表**按 op 修补**（不是整库作废重建）
  const rebuilds = store.probe.rebuildCount
  kb.tx((tx) => tx.setAliases('t1', ['待办']))
  assert.equal(store.probe.rebuildCount, rebuilds, '修补之后不许再发生整库重建')
  assert.equal(tagIdByName(store.index, '待办'), 't1')
  assert.equal(tagIdByName(store.index, 'todo'), undefined, '旧名字不该残留')
})

test('backrefsOf：count 是**边数**（同一块引用两次算两条），不是块数', async () => {
  const { backrefsOf } = await import('../src/core/index.ts')
  // `a` 里引用 p2 **两次**，`a2` 里引用一次 ⇒ p1 这一页共 3 处
  const p1 = b('p1', '页面一', {
    props: { _aliases: ['页面一'], _lists: ['page'] },
    children: [
      withRefs(b('a', '甲'), ref('e1', 'p2'), ref('e2', 'p2')),
      withRefs(b('a2', '甲2'), ref('e3', 'p2')),
    ],
  })
  const p2 = b('p2', '页面二', { props: { _aliases: ['页面二'], _lists: ['page'] }, children: [b('c', '丙')] })
  const out = backrefsOf({ blocks: [p1, p2], targetId: 'p2' })
  assert.equal(out.length, 1, '同一页聚合成一条')
  assert.equal(out[0]!.rootId, 'p1')
  assert.equal(out[0]!.count, 3, '三处引用 ⇒ count 3（用 Set 会压成 2）')
})

test('backrefsOf：标签归属**不是**入向边（标签的成员走自己的读法）', async () => {
  const { backrefsOf } = await import('../src/core/index.ts')
  const forest = [
    b('p1', '页面一', {
      props: { _aliases: ['页面一'], _lists: ['page'] },
      children: [b('a', '甲', { props: { _tags: ['t1'] } })],
    }),
    b('t1', 'todo', { props: { _aliases: ['todo'], _lists: ['tag'] } }),
  ]
  const out = backrefsOf({ blocks: forest, targetId: 't1' })
  assert.deepEqual(out, [], '没有 `[[todo]]` 引用 ⇒ 反链为空；成员列表在 tag 面板里')
})

test('backrefBlocks：给可编辑 footer 用 —— 返回**块**级来源，带归属页与次数', async () => {
  const { backrefBlocks } = await import('../src/core/index.ts')
  const forest = [
    b('p1', '页面一', {
      props: { _aliases: ['页面一'], _lists: ['page'] },
      children: [b('a', '甲'), withRefs(b('a2', '甲2'), ref('e1', 'p1'), ref('e2', 'p1'))],
    }),
  ]
  const out = backrefBlocks({ blocks: forest, targetId: 'p1' })
  assert.equal(out.length, 1)
  assert.equal(out[0]!.blockId, 'a2', '返回源**块**，不是页')
  assert.equal(out[0]!.rootId, 'p1')
  assert.equal(out[0]!.count, 2)
})

test('backrefsOf/backrefBlocks：传了 index 就不依赖 blocks 参数（查表）', async () => {
  const { backrefsOf, backrefBlocks } = await import('../src/core/index.ts')
  const { forest } = fixture()
  const idx = rebuild(forest)
  // 故意传空数组：只要 index 有效，结果就必须与全量一致（证明真的在查表）
  const a = backrefsOf({ blocks: [], targetId: 'p2', index: idx })
  assert.deepEqual(a.map((x) => x.count), [1], 'p2 被引用一次')
  const bl = backrefBlocks({ blocks: [], targetId: 'p2', index: idx })
  assert.deepEqual(bl.map((x) => x.blockId), ['a'])
})

test('store.reset：换库后索引整体失效（不是拿旧库的块表凑）', async () => {
  const { BlockStore } = await import('../src/core/index.ts')
  const { forest } = fixture()
  const store = new BlockStore(JSON.parse(JSON.stringify(forest)))
  assert.equal(plainText(store.find('p1')!.content), '页面一')

  store.reset([b('only', '唯一一页', { props: { _aliases: ['唯一一页'], _lists: ['page'] } })])
  assert.equal(plainText(store.find('only')!.content), '唯一一页')
  assert.equal(store.find('p1'), undefined, '旧库的块不该还查得到')
})

/* ------------------------------------------------------------ op 流的边界 */

/**
 * op 是**事实陈述**，不是「必须可执行」的指令：流里出现一个既不在索引、也不在森林的 id
 * （比如同一批里先删后又被上游去重漏掉的），跳过它即可——等式断言会抓任何因此的分叉。
 */
test('applyOps：流里引用不存在的块 ⇒ 跳过该 op（索引不退化也不报错）', () => {
  const { store, idx } = kbFixture()
  const next = applyOps(
    idx,
    [
      { e: 'block', id: '不存在的块', op: 'exist', state: 'purged', at: 1 },
      { e: 'prop', block: '也不存在', name: '_tags', op: 'set', value: [], at: 2 },
    ],
    store.blocks,
  )
  assert.equal(fingerprint(next), fingerprint(idx), '无效 op 不该改变任何东西')
  assert.equal(next, idx, '没有可修补的东西就别换对象')
})

test('applyOps：只有指向边变化 ⇒ 其它表是同一个引用（真的没被重建）', () => {
  const { store, kb, idx } = kbFixture()
  const beforeMembers = tagMemberIdsOf(idx, 't1').sort()
  const next = txStep(kb, store, idx, (tx) => {
    tx.patch('c', (x) => writeBlockContent(x, [...x.content, ref('e7', 't2')]))
  })
  assert.equal(next.blocks, idx.blocks, '块表原样保留（活引用不换）')
  assert.equal(next.tags, idx.tags, '名字表原样保留')
  assert.equal(next.rootOf, idx.rootOf, '根表原样保留')
  assert.deepEqual(tagMemberIdsOf(next, 't1').sort(), beforeMembers, '标签成员不变（内容变了不碰 tag 边）')
  assert.deepEqual(incomingIds(next, 't2'), ['c'], '新边要算进来')
})

/* ------------------------------------------------------------ inboundRefCount */

/**
 * **反链总数**：检索候选行上的权威信号（同一段字出现在几块，被引用得多的是
 * 「大家都在指的那块」）。口径与 `incomingCount` 一致——只认引用边、标签归属不混入；
 * 全部来源加总。钉三件：多源加总、同源多处各算一次、`tag` 边不算。
 */
import { inboundRefCount } from '../src/core/index.ts'

test('反链总数：多源多处加总；标签边不算', () => {
  const target = b('t', '目标')
  const a = withRefs(b('a', '甲'), ref('r1', 't'), ref('r2', 't'))
  const c = withRefs(b('c', '丙'), ref('r3', 't'))
  const tagger = b('g', '打标签的', { props: { _tags: ['t'] } })
  const idx = rebuild([target, a, c, tagger])
  // 甲 2 处 ＋ 丙 1 处 ＝ 3；`_tags` 是归属（tag 边），不进「引用」
  assert.equal(inboundRefCount(idx, 't'), 3)
})

test('反链总数：没有入向边 ⇒ 0；指向不存在目标不炸', () => {
  const idx = rebuild([b('a', '甲')])
  assert.equal(inboundRefCount(idx, 'a'), 0)
  assert.equal(inboundRefCount(idx, 'ghost'), 0)
})

/* ------------------------------------------------------------ 先序 rank */

/** 森林先序（含软删）——rank 序列的独立对照 */
function preorderOf(forest: readonly Block[]): string[] {
  const out: string[] = []
  walkForest(forest, (x) => {
    out.push(x.id)
  }, { includeDeleted: true })
  return out
}

function assertOrderMatchesForest(idx: Index, forest: readonly Block[], label: string): void {
  assert.deepEqual(orderSequenceOf(idx), preorderOf(forest), `${label}：rank 给出的先序必须等于森林先序`)
  for (const id of idx.all.keys()) assert.ok(idx.order.has(id), `${label}：树上的块都要有 rank（${id}）`)
}

test('先序 rank：rebuild 覆盖全树（含软删块），序列＝森林先序', () => {
  const { forest } = fixture()
  // 一个被软删的子块：它仍在 `children` 里，rank 也必须记
  ;(forest[1] as Block).children.push(b('gone', '回收站里的', { props: { _deletedAt: 1 } }))
  const idx = rebuild(forest)
  assertOrderMatchesForest(idx, forest, 'rebuild')
})

test('先序 rank：末尾追加 / 前插 / 中间插 ⇒ 增量与全量同序', () => {
  const { store, kb, idx } = kbFixture()
  let cur = idx
  assertOrderMatchesForest(cur, store.blocks, '初始')

  cur = txStep(kb, store, cur, (tx) => tx.insert(b('tail', '末尾'), 'p1', 99))
  assertOrderMatchesForest(cur, store.blocks, '末尾追加')

  cur = txStep(kb, store, cur, (tx) => tx.insert(b('head', '最前'), 'p1', 0))
  assertOrderMatchesForest(cur, store.blocks, '前插')

  cur = txStep(kb, store, cur, (tx) => tx.insert(b('mid', '中间'), 'p1', 2))
  assertOrderMatchesForest(cur, store.blocks, '中间插')
})

test('先序 rank：移动只改被移块的一格，子孙 rank 不动；换父也一样', () => {
  const { store, kb, idx } = kbFixture()
  const before = new Map(idx.order)
  // b 带着子块 b1 从 p1 挪到 p2
  const next = txStep(kb, store, idx, (tx) => tx.move('b', 'p2', 0))
  assertOrderMatchesForest(next, store.blocks, '换父')
  assert.equal(next.order.get('b1'), before.get('b1'), 'b1 的 rank 属于「b 这一层」，换父不该改写它')
  assert.notEqual(next.order.get('b'), before.get('b'), '被移块要在新父级拿到新 rank')

  // 同父内换序
  const reordered = txStep(kb, store, next, (tx) => tx.move('b', 'p2', 1))
  assertOrderMatchesForest(reordered, store.blocks, '同父换序')
})

test('先序 rank：同一批挪两个子块 ⇒ 该层重编号（中点会互相踩）', () => {
  const { store, kb, idx } = kbFixture()
  const next = txStep(kb, store, idx, (tx) => {
    tx.move('a', 'p1', 1)
    tx.move('b', 'p1', 0)
  })
  assertOrderMatchesForest(next, store.blocks, '同批两块换序')
})

test('先序 rank：软删保留、恢复免费、purge 才摘', () => {
  const { store, kb, idx } = kbFixture()
  const soft = txStep(kb, store, idx, (tx) => tx.remove('b'))
  assertOrderMatchesForest(soft, store.blocks, '软删')
  assert.ok(soft.order.has('b1'), '软删的子树仍在 `children` 里，rank 不该丢')

  const back = txStep(kb, store, soft, (tx) => tx.restore('b'))
  assertOrderMatchesForest(back, store.blocks, '恢复')

  // purge：索引与森林一起走同一条 op（`Tx` 没有 purge；它属于回收站的清除路径）
  const ops = [{ e: 'block', id: 'b', op: 'exist', state: 'purged', at: 1 }] as const
  applyForestOps(store.blocks, [...ops])
  const purged = applyOps(back, ops, store.blocks)
  assert.equal(fingerprint(purged), fingerprint(rebuild(store.blocks)), 'purge 后增量仍与全量一致')
  assertOrderMatchesForest(purged, store.blocks, 'purge')
  assert.equal(purged.order.has('b1'), false, 'purge 把整棵子树的 rank 一起摘掉')
})

/* ------------------------------------------------------------ 日记归属：先序第一个赢 */

test('日记表：同日多块 ⇒ 先序第一个赢，与 journalDays 同一条', () => {
  const forest = [
    b('j1', '', { props: { _date: '2026-10-21' } }),
    b('j2', '', { props: { _date: '2026-10-21' } }),
    b('j3', '', { props: { _date: '2026-10-22' } }),
  ]
  const idx = rebuild(forest)
  assert.equal(journalIdByDate(idx, '2026-10-21'), 'j1', 'rebuild：先序第一个赢')
  assert.deepEqual(journalDays(forest).map((x) => x.id), ['j1', 'j3'])

  const store = new BlockStore(JSON.parse(JSON.stringify(forest)))
  const kb = new MemoryKb(store)
  let cur = rebuild(store.blocks)
  // 把 j1 挪到 j2 后面 ⇒ 先序第一换人
  cur = txStep(kb, store, cur, (tx) => tx.move('j1', null, 1))
  assert.equal(journalIdByDate(cur, '2026-10-21'), 'j2', '移动后赢家换人')
  assert.equal(findJournalDay(store.blocks, '2026-10-21')?.id, 'j2', '索引与扫描同口径')

  // 整份日记块列表不去重（组合条件里的 `{role:'journal'}` 是普通谓词）
  assert.deepEqual(
    ensureIndexLists(cur, store.blocks).journals.map((x) => x.id),
    ['j2', 'j1', 'j3'],
    '全部日记块列表按先序、不去重',
  )
  // 顶层精确日记仍是「一天一个」，两条求值路径同解
  assert.deepEqual(
    queryByIndex(cur, store.blocks, { where: { role: 'journal' } }),
    runQuery({ where: { role: 'journal' } }, { blocks: store.blocks }),
  )
})

test('日记：_date 写入/清除后，日期表与全部日记块列表都跟着走', () => {
  const forest = [b('a', '', { props: { _date: '2026-10-21' } }), b('b', '')]
  const store = new BlockStore(JSON.parse(JSON.stringify(forest)))
  const kb = new MemoryKb(store)
  let cur = rebuild(store.blocks)
  assert.deepEqual(ensureIndexLists(cur, store.blocks).journals.map((x) => x.id), ['a'])

  cur = txStep(kb, store, cur, (tx) => tx.setProp('b', '_date', '2026-10-22'))
  assert.equal(journalIdByDate(cur, '2026-10-22'), 'b')
  assert.deepEqual(ensureIndexLists(cur, store.blocks).journals.map((x) => x.id), ['a', 'b'])

  cur = txStep(kb, store, cur, (tx) => tx.clearProp('a', '_date'))
  assert.equal(journalIdByDate(cur, '2026-10-21'), undefined)
  assert.deepEqual(ensureIndexLists(cur, store.blocks).journals.map((x) => x.id), ['b'])
  assert.deepEqual(journalDays(store.blocks).map((x) => x.id), ['b'], '索引与扫描同口径')
})

test('fork：深拷块与已建索引浅分叉，草稿增量仍与全量重建一致且不污染主库', () => {
  const { forest } = fixture()
  const a = (forest[1] as Block).children[0] as Block
  a.annos = [{ id: 'an0', range: { start: 0, end: 1 } }]
  const store = new BlockStore(forest)
  ensureIndexLists(store.index, store.blocks)
  const mainBefore = fingerprint(store.index)

  const fork = store.fork()
  assert.equal(fingerprint(fork.index), fingerprint(rebuild(fork.blocks)), 'fork 索引与全量重建一致')
  assert.equal(fork.index.blocks.get('p1'), fork.find('p1'), '索引里的块是草稿拷贝')
  assert.notEqual(fork.index.blocks.get('p1'), store.index.blocks.get('p1'), '不是主库块对象')
  assert.equal(ensureIndexLists(fork.index, fork.blocks).pages[0], fork.find('p1'), '派生列表也指向草稿拷贝')
  assert.equal(fork.index.annos.get('an0')?.anno, fork.find('a')?.annos?.[0], 'anno 反查表指向草稿拷贝')

  const kb = new MemoryKb(fork)
  kb.tx((tx) => tx.patch('a', (b) => {
    writeBlockContent(b, textRuns('改'))
    b.props = { _tags: ['t2'] }
  }))
  assert.equal(fingerprint(fork.index), fingerprint(rebuild(fork.blocks)), '草稿增量后仍与全量重建一致')
  assert.equal(fingerprint(store.index), mainBefore, '主库索引未被污染')
  assert.equal(plainText(store.find('a')!.content), '甲', '主库块内容不变')
  assert.equal(plainText(fork.find('a')!.content), '改')
  assert.deepEqual(fork.find('a')?.props, { _tags: ['t2'] })
  assert.deepEqual(store.find('a')?.props, { _tags: ['t1'] }, '主库属性不变')
})
