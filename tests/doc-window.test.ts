/**
 * **巨大 Doc 的分段装载**（`docWindow`）：一窗一窗读，拼起来必须与整棵读**同解**。
 *
 * 判据（每条都能单独证伪）：
 *   ① 窗口序列拼起来 == `readDocRows` 的子树（按先序、无重无漏）；
 *   ② 区间只覆盖这一棵：后面的兄弟根不进窗；
 *   ③ 祖先链只在第一窗给；没有派生路径 ⇒ 返回 `null`（调用方回退整棵）；
 *   ④ 用窗口装进工作集 == 整棵装进去（同一棵树的形状与兄弟序）；
 *   ⑤ 内存读面（web）与桌面同一契约：拼起来 == `doc`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLibraryDb, applyRowWrites, type Db, type RowWrite } from '../electron/library/sqlite.ts'
import { readDocRows, readDocWindow } from '../electron/library/reads.ts'
import { DOC_WINDOW, finishDocWindows, pendingOf, readFirstWindows, withAncestors } from '../src/app/boot/doc-windows.ts'
import { loadWorksetBoot } from '../src/app/boot/workset-boot.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { Workset } from '../src/core/storage/workset.ts'
import { createMemoryLibraryClient } from '../src/core/storage/memory-client.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { fingerprint } from '../src/core/infra/index-port.ts'
import type { LibraryDocRows } from '../src/core/storage/library-reads.ts'
import { journalId, mkJournalBlock, shiftISO } from '../src/core/index.ts'

const dirs: string[] = []
function db(): Db {
  const d = mkdtempSync(join(tmpdir(), 'qua-docwin-'))
  dirs.push(d)
  const r = openLibraryDb(join(d, 'qua.db'))
  assert.equal(r.status, 'created')
  return r.db!
}
process.on('exit', () => {
  for (const d of dirs) {
    try {
      rmSync(d, { recursive: true, force: true })
    } catch {
      /* Windows 上未关闭的 SQLite 句柄会锁住临时目录，退出清理失败不应改变测试结论 */
    }
  }
})

const text = (v: string): string => JSON.stringify([{ t: 'text', v }])
const seg = (n: number): string => String(n).padStart(6, '0')
const idOfRow = (row: unknown): string => String((row as { id: unknown }).id)

/**
 * 库形状（先序）：root — a — g1..g5，后面跟一个兄弟根 next。
 * 窗口限制 2 条时，边界会落在一棵子树的中间（这才是要验的形状）。
 */
function seeded(): Db {
  const d = db()
  const rows: RowWrite[] = []
  const mk = (id: string, parent: string | null, ord: string | null, path: string, root: string): void => {
    rows.push({ table: 'Block', op: 'upsert', key: { id }, values: { content: text(id), created: 1, modified: 1, parent, ord } })
    rows.push({ table: 'BlockIndex', op: 'upsert', key: { block: id }, values: { root, path, hidden: null } })
  }
  mk('root', null, 'a', seg(1), 'root')
  mk('a', 'root', 'a', `${seg(1)}/${seg(1)}`, 'root')
  for (let i = 1; i <= 5; i++) {
    mk(`g${i}`, 'a', seg(i), `${seg(1)}/${seg(1)}/${seg(i)}`, 'root')
  }
  mk('next', null, 'b', seg(2), 'next')
  applyRowWrites(d, rows)
  return d
}

/** 一页页读完（返回拼接的 id 与窗数） */
function readAll(d: Db, rootId: string, limit: number): { ids: string[]; windows: number; ancestorsOnlyFirst: boolean } {
  const ids: string[] = []
  let after: string | null = null
  let windows = 0
  let ancestorsOnlyFirst = true
  for (let i = 0; i < 100; i++) {
    const w = readDocWindow(d, rootId, after, limit)
    assert.ok(w, '这条 root 应当有派生路径')
    windows++
    if (windows > 1 && w.ancestors.length > 0) ancestorsOnlyFirst = false
    ids.push(...w.rows.blocks.map(idOfRow))
    after = w.next
    if (after === null) break
  }
  return { ids, windows, ancestorsOnlyFirst }
}

test('窗口拼接 == 整棵读（按先序、无重无漏）', () => {
  const d = seeded()
  const whole = readDocRows(d, ['root']).rows.blocks.map(idOfRow)
  for (const limit of [1, 2, 3, 4, 7, 100]) {
    const got = readAll(d, 'root', limit)
    assert.deepEqual(got.ids, whole, `limit=${limit}`)
    assert.ok(got.ancestorsOnlyFirst, '祖先链只在第一窗给')
  }
})

test('区间只覆盖这一棵：后面的兄弟根不进窗', () => {
  const d = seeded()
  const got = readAll(d, 'root', 2).ids
  assert.ok(!got.includes('next'), '兄弟根不在子树的 path 区间里')
  assert.equal(got[0], 'root', '第一窗从 root 自己开始')
})

test('没有派生路径 ⇒ null（调用方回退整棵，不猜）', () => {
  const d = seeded()
  assert.equal(readDocWindow(d, 'no-such-block', null, 2), null)
})

/**
 * 被打开的块**不一定是顶层**：页可以住在任意块下面。这时 `BlockIndex.root`
 * 记的是它上面的顶层祖先，窗口若拿它自己的 id 去比 root 列会一行都查不到。
 * 症状不是报错，而是「点了没反应」——空窗口被当成「读完了」，`needsDoc` 永远为真。
 */
test('被打开的块住在别的块下面：窗口 == 它自己的子树', () => {
  const d = seeded()
  const whole = readDocRows(d, ['a']).rows.blocks.map(idOfRow)
  assert.ok(whole.length > 1, '样本本身要有后代')
  for (const limit of [1, 2, 100]) {
    assert.deepEqual(readAll(d, 'a', limit).ids, whole, `limit=${limit}`)
  }
})

test('派生行在、但首窗一条也读不到 ⇒ null（空窗不允许冒充「读完」）', () => {
  const d = db()
  const rows: RowWrite[] = [
    // 只有索引行、没有 Block 行 ⇒ join 不上，首窗 0 行（派生行铺到一半的形状）
    { table: 'BlockIndex', op: 'upsert', key: { block: 'y' }, values: { root: 'y', path: '/000009/', hidden: null } },
  ]
  applyRowWrites(d, rows)
  assert.equal(readDocWindow(d, 'y', null, 10), null, '首窗读不到就回退整棵，不交回空窗')
})

test('下一窗不重复上一窗给过的块', () => {
  const d = seeded()
  const w = readDocWindow(d, 'root', null, 3)
  assert.ok(w && w.next !== null)
  const second = readDocWindow(d, 'root', w.next, 3)
  assert.ok(second)
  const first = new Set(w.rows.blocks.map(idOfRow))
  for (const row of second.rows.blocks) assert.ok(!first.has(idOfRow(row)))
})

test('**逐窗**装进工作集 == 整棵装进去（形状／兄弟序／索引逐条一致）', () => {
  const d = seeded()
  const whole = readDocRows(d, ['root'])

  const wholeStore = new BlockStore([])
  new Workset(wholeStore).loadDoc(withAncestors(whole), whole.rootIds)

  /**
   * 每一个窗口都**真的装一次**（不是攒起来最后装一次）：装载是增量路径，
   * 「装到第 N 窗时的索引」与「整棵装完重建的索引」必须逐条相同——`fingerprint`
   * 比的是先序 id 序列，不是 rank 数值，所以中点/整步长的差别不会假红。
   */
  for (const limit of [1, 2, 7]) {
    const winStore = new BlockStore([])
    const win = new Workset(winStore)
    let after: string | null = null
    for (let i = 0; i < 1000; i++) {
      const w = readDocWindow(d, 'root', after, limit)
      assert.ok(w)
      win.loadDoc(withAncestors(w), w.rootIds)
      after = w.next
      if (after === null) break
    }
    assert.deepEqual(shapeOf(winStore), shapeOf(wholeStore), `两棵树的形状相同（limit=${limit}）`)
    assert.equal(
      fingerprint(winStore.index),
      fingerprint(wholeStore.index),
      `装载出来的索引与整棵装载逐条一致（limit=${limit}）`,
    )
  }
})

test('窗口只收自己的 root：顶层段值撞车（坏派生表）时也不把兄弟根读进来', () => {
  const d = seeded()
  // 模拟「派生重建按单根写路径」留下的坏形状：两个顶层根同段
  d.prepare(`update BlockIndex set path = ?`).run('/1000000001024/')
  const w = readDocWindow(d, 'root', null, 100)
  assert.ok(w)
  const ids = w.rows.blocks.map(idOfRow).sort()
  assert.deepEqual(ids, ['a', 'g1', 'g2', 'g3', 'g4', 'g5', 'root'].sort(), '只收 root 这一棵')
  assert.equal(ids.includes('next'), false, '兄弟根即使路径区间重合也不进窗')
})

test('启动/导航共用的窗口装载：首窗 ＋ pendingOf ＋ finishDocWindows == 整棵（跨窗的大 Doc）', async () => {
  /** 比一窗多一点：2100 块 ⇒ 首窗 2000 ＋ 余下 100，正好走到 `pending` 那一支 */
  const bigTree = (): Block => {
    const root = { ...mkBlock('大页'), id: 'big-root', children: [] as Block[] }
    for (let i = 0; i < 2100; i++) root.children.push({ ...mkBlock(`第${i}块`), id: `big-${i}`, children: [] })
    return root
  }
  // 读面建在一棵树上；两个工作集各自从行重建（对象互不共享）
  const source = new BlockStore([bigTree()])
  const client = createMemoryLibraryClient({ ws: () => ({ blocks: source.blocks, activeId: '', savedAt: 1 }), store: source })

  const whole = await client.doc(['big-root'])
  assert.equal(whole.status, 'ok')
  if (whole.status !== 'ok') return
  const wholeStore = new BlockStore([])
  new Workset(wholeStore).loadDoc(withAncestors(whole.value), whole.value.rootIds)

  const store = new BlockStore([])
  const workset = new Workset(store)
  const windows = await readFirstWindows(client, ['big-root'])
  assert.ok(windows, '内存读面提供窗口读')
  assert.equal(windows.length, 1)
  assert.equal(windows[0]!.rows.blocks.length, DOC_WINDOW, '首窗装满')
  for (const w of windows) workset.loadDoc(withAncestors(w), w.rootIds)
  const pending = pendingOf(windows)
  assert.equal(pending.length, 1, '还有余下的窗口')
  assert.equal(await finishDocWindows(client, workset, pending), true, '续装长过')
  assert.deepEqual(shapeOf(store), shapeOf(wholeStore))
  assert.equal(
    fingerprint(store.index),
    fingerprint(wholeStore.index),
    '逐窗续装载出的索引与整棵装载逐条一致',
  )
})

test('启动：active 是跨窗大页 ⇒ 首窗就返回、余下交 pending，续装后装齐', async () => {
  const bigTree = (): Block => {
    const root = { ...mkBlock('大页'), id: 'big-page', children: [] as Block[] }
    for (let i = 0; i < 2100; i++) root.children.push({ ...mkBlock(`第${i}块`), id: `big-${i}`, children: [] })
    return root
  }
  const source = new BlockStore([bigTree()])
  const client = createMemoryLibraryClient({
    ws: () => ({ blocks: source.blocks, activeId: 'big-page', savedAt: 1 }),
    store: source,
  })
  const store = new BlockStore([])
  const workset = new Workset(store)
  const boot = await loadWorksetBoot({ client, workset })
  assert.equal(boot.status, 'ok')
  if (boot.status !== 'ok') return
  assert.equal(boot.mode, 'page')
  assert.deepEqual(boot.roots.map((b) => b.id), ['big-page'])
  assert.equal(boot.counts.docBlocks, DOC_WINDOW, '启动只装了首窗')
  assert.equal(boot.pending.length, 1, '余下的交给首帧后续装')
  assert.equal(workset.isLoaded('big-2099'), false)
  assert.equal(workset.childrenKnown('big-page'), false, '首窗只是先序前缀：children 还不全')

  assert.equal(await finishDocWindows(client, workset, boot.pending), true)
  assert.equal(workset.isLoaded('big-2099'), true, '续装把余下的装齐')
  assert.equal(workset.childrenKnown('big-page'), true, '读完最后一窗才标记 children 齐了')
  assert.equal(workset.childrenKnown('big-1'), true, '首窗里的行也要标已知，否则打开它们每次白补读')
  assert.equal(workset.size, 2101)
})

test('身份块裸装：active 页的子树已读全、别的页只标「children 未知」；needsDoc 据此补读', async () => {
  const page = (id: string, text: string, childId: string): Block => {
    const b: Block = { ...mkBlock(text), id, children: [{ ...mkBlock('子块'), id: childId, children: [] }] }
    b.props = { _lists: ['page'], _aliases: [text], _display: 'alias' }
    return b
  }
  const a = page('page-a', 'A', 'a1')
  const b = page('page-b', 'B', 'b1')
  const source = new BlockStore([a, b])
  const client = createMemoryLibraryClient({ ws: () => ({ blocks: source.blocks, activeId: 'page-a', savedAt: 1 }), store: source })
  const store = new BlockStore([])
  const workset = new Workset(store)
  const boot = await loadWorksetBoot({ client, workset })
  assert.equal(boot.status, 'ok')
  const kb = new MemoryKb(store)
  assert.equal(workset.childrenKnown('page-a'), true, '启动时 active 页的子树已读全')
  assert.equal(workset.childrenKnown('a1'), true)
  assert.equal(workset.childrenKnown('page-b'), false, '非 active 的身份页只是按 id 预取的裸块')
  assert.equal(kb.needsDoc('page-b'), true, '打开前要先补子树读')
  assert.equal(kb.needsDoc('page-a'), false)

  const doc = await client.doc(['page-b'])
  assert.equal(doc.status, 'ok')
  if (doc.status !== 'ok') return
  workset.loadDoc(withAncestors(doc.value), doc.value.rootIds)
  workset.markChildrenKnown(doc.value.rows.blocks.map((r) => String((r as { id: unknown }).id)))
  assert.equal(kb.needsDoc('page-b'), false, '子树读全之后不再补读')

  assert.equal(new MemoryKb(new BlockStore([b])).needsDoc('page-b'), false, '整库模式永远不需要补读')
})

test('启动：active 是某个块时，祖先日记天只是裸行 ⇒ children 未知、打开它会补读整棵', async () => {
  const today = '2026-12-16'
  const day = mkJournalBlock(today)
  for (let i = 0; i < 10; i++) day.children.push({ ...mkBlock(`行${i}`), id: `kid-${i}`, children: [] })
  const source = new BlockStore([day])
  const client = createMemoryLibraryClient({ ws: () => ({ blocks: source.blocks, activeId: 'kid-0', savedAt: 1 }), store: source })
  const store = new BlockStore([])
  const workset = new Workset(store)
  const boot = await loadWorksetBoot({ client, workset, today, viewport: { height: 300, width: 700 } })
  assert.equal(boot.status, 'ok')
  if (boot.status !== 'ok') return
  assert.equal(boot.mode, 'page')
  assert.deepEqual(boot.roots.map((b) => b.id), ['kid-0'])

  const kb = new MemoryKb(store)
  const todayId = journalId(today)
  assert.equal(workset.isLoaded(todayId), true, '祖先链行装进了今天的块自己')
  assert.equal(workset.childrenKnown(todayId), false, '祖先行没带子树 ⇒ 不能默认 children 已知')
  assert.equal(kb.needsDoc(todayId), true, '打开今天/回到今日前必须补读整棵')

  const windows = await readFirstWindows(client, [todayId])
  assert.ok(windows)
  for (const w of windows) workset.loadDoc(withAncestors(w), w.rootIds)
  workset.markChildrenKnown([todayId, ...windows[0]!.rows.blocks.map(idOfRow)])
  assert.equal(kb.needsDoc(todayId), false)
  assert.equal(store.find(todayId)?.children.length, 10, '补读后今天的子块齐全，不是只有被聚焦的那一块')

  // 已读全的块再作为祖先出现：不被重新涂回未知（否则每次打开子块都白补读一次）
  const kid = await client.doc(['kid-0'])
  assert.equal(kid.status, 'ok')
  if (kid.status === 'ok') workset.loadDoc(withAncestors(kid.value), kid.value.rootIds)
  assert.equal(workset.childrenKnown(todayId), true)
})

test('启动：日记流按视口高度装（重的一天只装一天，短天装到盖住视口）', async () => {
  const today = '2026-12-16'
  const day = (date: string, children: number): Block => {
    const root = mkJournalBlock(date)
    for (let i = 0; i < children; i++) {
      const b = mkBlock('一行内容')
      b.id = `${date}-${i}`
      root.children.push(b)
    }
    return root
  }
  const bootOf = async (blocks: Block[]) => {
    const source = new BlockStore(blocks)
    const client = createMemoryLibraryClient({
      ws: () => ({ blocks: source.blocks, activeId: journalId(today), savedAt: 1 }),
      store: source,
    })
    const store = new BlockStore([])
    const workset = new Workset(store)
    const r = await loadWorksetBoot({
      client,
      workset,
      today,
      viewport: { height: 300, width: 700 },
    })
    assert.equal(r.status, 'ok')
    if (r.status !== 'ok') return r
    return r
  }

  const heavy = await bootOf([day(today, 40), day(shiftISO(today, -1), 40), day(shiftISO(today, -2), 40)])
  assert.equal(heavy.mode, 'feed')
  assert.equal(heavy.roots.length, 1, '一天已经超过首屏目标时只装今天')
  assert.equal(heavy.roots[0]!.id, journalId(today))

  const short = await bootOf(Array.from({ length: 20 }, (_, i) => day(shiftISO(today, -i), 1)))
  assert.equal(short.mode, 'feed')
  assert.ok(short.roots.length > 1 && short.roots.length < 20, `短天装到盖住视口即停，实得 ${short.roots.length}`)
  assert.equal(short.roots[0]!.id, journalId(today))
})

/** 一片森林的形状：先序 id ＋ 每个块的子块 id 列表（顺序也算） */
function shapeOf(store: BlockStore): string[] {
  const out: string[] = []
  const walk = (b: Block, depth: number): void => {
    out.push(`${'  '.repeat(depth)}${b.id}[${b.children.map((c) => c.id).join(',')}]`)
    for (const c of b.children) walk(c, depth + 1)
  }
  for (const r of store.blocks) walk(r, 0)
  return out
}

test('内存读面（web）同一契约：窗口拼接 == doc', async () => {
  const root = mkBlock('根')
  const a = mkBlock('A')
  const g1 = mkBlock('G1')
  const g2 = mkBlock('G2')
  a.children = [g1, g2]
  root.children = [a]
  const store = new BlockStore([root])
  const client = createMemoryLibraryClient({ ws: () => ({ blocks: store.blocks, activeId: '', savedAt: 1 }), store })
  const whole = await client.doc([root.id])
  assert.equal(whole.status, 'ok')
  if (whole.status !== 'ok') return
  const ids: string[] = []
  let after: string | null = null
  for (let i = 0; i < 50; i++) {
    const r = await client.docWindow!(root.id, after, 1)
    assert.equal(r.status, 'ok')
    if (r.status !== 'ok') return
    ids.push(...r.value.rows.blocks.map(idOfRow))
    after = r.value.next
    if (after === null) break
  }
  assert.deepEqual(ids, (whole.value as LibraryDocRows).rows.blocks.map(idOfRow))
})
