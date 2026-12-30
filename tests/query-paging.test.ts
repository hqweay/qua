/**
 * **候选流分页**：一页页取到的求值结果，与「整库一次求值」逐条相同。
 *
 * 判据四条：
 *   ① **分页 == 整集**：每个条件在「一页页装到到底」之后求值，结果集与整库相同；
 *   ② **边装边出**：没有 `sort` 时首窗的命中是完整命中的**前缀**（文档序），
 *      后续补页不会把已出行挪位；
 *   ③ **早停只看文档序**：够 `target` 条命中就停（不停在到底）；有 `sort` 必须取到底；
 *   ④ **游标**：最后一页 `next === null`；同一条件连续取页不重复、不漏。
 *
 * 库要大到**必须翻页**（`CANDIDATE_PAGE` = 400），否则这条测试只测到一页。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLibraryDb, applyRowWrites, readContentRows, type RowWrite } from '../src/kernel/library/sqlite.ts'
import { readBlockTreeRows, readCandidatePage, readDocRows, readIdentityRows } from '../src/kernel/library/reads.ts'
import { rowsToWorkspace, workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { rebuildDerivedWrites } from '../src/core/storage/derived-rows.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { Workset } from '../src/core/storage/workset.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { LibraryClient } from '../src/core/storage/library-client.ts'
import { CANDIDATE_PAGE, loadCandidateWindow, type QueryLoadDeps } from '../src/app/boot/query-load.ts'
import { candidateBuildOf } from '../src/core/storage/query-candidates.ts'
import { freezeResult } from '../src/core/query/query-view.ts'
import { canonicalSpec } from '../src/core/query/query-view.ts'
import { evaluateQuery, evaluateQueryIds, evaluateQueryPage, evaluateQueryPageIds, isQuerySpec, needsForestWalk, QuerySiteUnavailableError } from '../src/core/query/query.ts'
import { QueryCursorError, QueryPaginator, type CandidateSource, type QueryStreamSession } from '../src/core/query/stream.ts'
import { openQuerySession } from '../src/core/infra/index-port.ts'
import { mkBlock, mkQueryBlock, readSpec, rebuild, type QuerySpec } from '../src/core/index.ts'

const dirs: string[] = []
process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

type Db = NonNullable<ReturnType<typeof openLibraryDb>['db']>

function block(id: string, parent: string | null, ord: string | null, extra: Record<string, string | number | null> = {}): RowWrite {
  return { table: 'Block', op: 'upsert', key: { id }, values: { content: '[]', created: 1, modified: 1, parent, ord, ...extra } }
}

/**
 * 一棵**必须翻页**的树：页 P 下 450 行（超过一页 400），其中 5 行带标签 TAG；
 * 另有一天日记 J。行 id 用 `c000`…`c449`（与 `runs` 的文本区分开）。
 *
 * 每 20 行留一行不带格式（其余带粗体 ⇒ `{mark:{bold}}` 的候选 427 条，必须翻两页），
 * 每 9 行一枚红字、每 15 行一条外链。
 */
function seed(): RowWrite[] {
  const rows: RowWrite[] = [
    block('P', null, null),
    block('TAG', null, 'P'),
    block('J', null, 'TAG', { date: '2026-11-19' }),
  ]
  let prev: string | null = null
  for (let i = 0; i < 450; i++) {
    const id = `c${String(i).padStart(3, '0')}`
    rows.push(block(id, 'P', prev))
    const runs: Record<string, unknown>[] = [{ t: 'text', v: `mark ${i}` }]
    if (i % 20 !== 0) runs.push({ t: 'text', v: `粗 ${i}`, marks: { bold: true } })
    if (i % 9 === 0) runs.push({ t: 'text', v: `红 ${i}`, marks: { ink: 'red' } })
    if (i % 15 === 0) runs.push({ t: 'link', id: `lk${i}`, v: '链接', url: `https://example.com/${i}` })
    rows.push({ table: 'Block', op: 'update', key: { id }, values: { content: JSON.stringify(runs) } })
    if (i % 90 === 0) {
      rows.push({ table: 'BlockProperty', op: 'upsert', key: { block: id, name: '_tags', pos: 0 }, values: { multi: 1, value: JSON.stringify('TAG') } })
    }
    prev = id
  }
  rows.push({ table: 'BlockList', op: 'upsert', key: { block: 'P', list: 'page' } })
  rows.push({ table: 'BlockList', op: 'upsert', key: { block: 'TAG', list: 'tag' } })
  return rows
}

function tmp(): { db: Db; close: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'qua-paging-'))
  dirs.push(dir)
  const opened = openLibraryDb(join(dir, 'qua.db'))
  assert.ok(opened.db, `open failed: ${opened.status}`)
  return { db: opened.db, close: () => opened.db!.close() }
}

/** 只走具名读面的库读端（本测试用到的那几格） */
function readClient(db: Db): LibraryClient {
  return {
    async doc(roots) {
      return { status: 'ok', value: readDocRows(db, roots) }
    },
    async blocks(ids) {
      return { status: 'ok', value: readBlockTreeRows(db, ids, false) }
    },
    async tree(ids, withChildren) {
      return { status: 'ok', value: readBlockTreeRows(db, ids, withChildren) }
    },
    async identity() {
      return { status: 'ok', value: readIdentityRows(db) }
    },
    async candidates(plan, page) {
      return { status: 'ok', value: readCandidatePage(db, plan, page) }
    },
  } as unknown as LibraryClient
}

/** 空工作集（真实首帧的极端：什么都没装） */
function blank(db: Db): { deps: QueryLoadDeps; store: BlockStore; kb: MemoryKb } {
  const store = new BlockStore([])
  const workset = new Workset(store)
  workset.loadBlocks(readIdentityRows(db), true)
  return { deps: { client: readClient(db), workset, store }, store, kb: new MemoryKb(store) }
}

const ids = (kb: MemoryKb, spec: QuerySpec): string[] => kb.query(spec, {}).map((h) => h.blockId)

const CASES: { name: string; spec: QuerySpec }[] = [
  { name: 'not（走全林一侧）', spec: { where: { not: { is: 'NOPE' } } } },
  { name: 'tag 成员', spec: { where: { tag: 'TAG' } } },
  { name: 'role page', spec: { where: { role: 'page' } } },
  { name: 'text 前缀', spec: { where: { text: 'mark' } } },
  // 行本地谓词（mark/link）：候选本身就是命中集，分页求值仍必须 == 整库
  { name: 'mark 粗（427 条 ⇒ 必翻页）', spec: { where: { mark: { bold: true } } } },
  { name: 'mark 红字', spec: { where: { mark: { ink: 'red' } } } },
  { name: 'link 任意', spec: { where: { link: {} } } },
]

test('分页：每个条件一页页装到到底后，求值 == 整库求值', async () => {
  const { db, close } = tmp()
  applyRowWrites(db, seed())
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))

  for (const c of CASES) {
    const view = blank(db)
    let loadedCount = 0
    // 基线：整库装载求值（另开一份，避免与分页视图互相污染）
    const all = blank(db)
    all.deps.workset!.loadBlocks(readContentRows(db), true)
    const expected = ids(all.kb, c.spec)

    let after: string | null = null
    for (let i = 0; i < 100; i++) {
      const step = await loadCandidateWindow(view.deps, c.spec, {}, undefined, {
        after,
        target: Number.POSITIVE_INFINITY,
        onPage: () => (loadedCount += 1),
      })
      after = step.next
      if (after === null) break
    }
    const wantPages = expected.length > CANDIDATE_PAGE ? 2 : 1
    assert.ok(loadedCount >= wantPages, `「${c.name}」页数不够（${loadedCount} < ${wantPages}）：只测到一页`)
    assert.deepEqual(ids(view.kb, c.spec), expected, `「${c.name}」分页求值必须与整库相同`)
  }
  close()
})

test('边装边出 + 早停：无 sort 时够 target 就停；本页候选的命中顺序与整库一致', async () => {
  const { db, close } = tmp()
  applyRowWrites(db, seed())
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const spec: QuerySpec = { where: { not: { is: 'NOPE' } } }

  const all = blank(db)
  all.deps.workset!.loadBlocks(readContentRows(db), true)
  const expected = ids(all.kb, spec)

  const view = blank(db)
  const first = await loadCandidateWindow(view.deps, spec, {}, undefined, {
    after: null,
    target: 30,
    hits: () => view.kb.query(spec, {}).length,
  })
  const window = ids(view.kb, spec)
  assert.equal(first.next === null, false, '装够 30 条命中就该停（后面还有页）')
  assert.ok(window.length >= 30, `首窗至少要够 target（实际 ${window.length}）`)
  assert.deepEqual(
    window.filter((id) => !expected.includes(id)),
    [],
    '首窗不能出现整库结果之外的块',
  )

  /**
   * **顺序判据只对「本页候选」成立**：闭包把后续根的标签/定义块一起装进来了，
   * 于是「属于下一页的根」会先出现在末尾、等下一页装齐后再落到它该在的位置
   * （边界一次重排，行本身不重排）。所以这里比的是：本页候选里命中的那些，
   * 在首窗与整库里的相对顺序必须一致。
   */
  const build = candidateBuildOf(spec, undefined, all.store.blocks, {})
  const page1 = readCandidatePage(db, build.plan, { after: null, limit: CANDIDATE_PAGE }).ids
  const inPage = new Set(page1)
  assert.deepEqual(
    window.filter((id) => inPage.has(id)),
    expected.filter((id) => inPage.has(id)),
    '本页候选的命中必须与整库同序（文档序，不按 id 排）',
  )
  close()
})

test('有 sort：必须取到底（全局排序需要全集）', async () => {
  const { db, close } = tmp()
  applyRowWrites(db, seed())
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const spec: QuerySpec = { where: { not: { is: 'NOPE' } }, sort: [{ by: 'created', dir: 'desc' }] }

  const view = blank(db)
  let pages = 0
  const step = await loadCandidateWindow(view.deps, spec, {}, undefined, {
    after: null,
    target: Number.POSITIVE_INFINITY, // 视图对带 sort 的条件就是传这个
    hits: () => view.kb.query(spec, {}).length,
    onPage: () => (pages += 1),
  })
  assert.equal(step.next, null, '到底')
  assert.ok(pages >= 2, `带 sort 不能一页就停（实际 ${pages} 页）`)
  close()
})

test('禁用场景：派生表没建好 ⇒ 一页装完（next:null），不按 path 分页', async () => {
  const { db, close } = tmp()
  applyRowWrites(db, seed())
  // 不重建派生表：pending
  const view = blank(db)
  const step = await loadCandidateWindow(view.deps, { where: { not: { is: 'NOPE' } } }, {}, undefined, {
    after: null,
    target: Number.POSITIVE_INFINITY,
  })
  assert.equal(step.next, null, '没有可信的 path ⇒ 一页装完（同一 API 的退化，不是另一条语义）')
  assert.ok(CANDIDATE_PAGE >= 400)
  close()
})

test('闭包块不进结果：页边界处不会先出现再回位（求值域＝已取候选）', async () => {
  const { db, close } = tmp()
  applyRowWrites(db, seed())
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const spec: QuerySpec = { where: { not: { is: 'NOPE' } } }

  const all = blank(db)
  all.deps.workset!.loadBlocks(readContentRows(db), true)
  const expected = ids(all.kb, spec)

  const view = blank(db)
  const step = await loadCandidateWindow(view.deps, spec, {}, undefined, {
    after: null,
    target: 30,
    hits: () => view.kb.query(spec, {}).length,
  })
  const domain = new Set(step.ids)
  const windowHits = freezeResult(spec, view.kb, {}, '', domain).hits.map((h) => h.blockId)
  assert.deepEqual(
    windowHits,
    expected.filter((id) => domain.has(id)),
    '求值域内谁是命中、什么顺序，必须与整库一致（闭包块不参与）',
  )
  assert.ok(windowHits.length > 0)
  close()
})

test('分页 limit 是跨页总上限（组合条件含空正文）', () => {
  const blocks = Array.from({ length: 9 }, (_, i) => {
    const row = mkBlock(i % 2 === 0 ? 'hit' : '', { created: i, props: { _lists: ['page'] } })
    row.id = `limit-${i}`
    return row
  })
  const spec: QuerySpec = { where: { all: [{ role: 'page' }, { text: { nonempty: true } }] }, limit: 3 }
  const expected = evaluateQuery(spec, blocks, {}).map((hit) => hit.blockId)
  assert.equal(expected.length, 3)
  Object.defineProperty(blocks[8]!, 'content', { get: () => { throw new Error('tree visited after limit') } })
  const firstOnly = evaluateQueryPage({ ...spec, limit: 1 }, blocks, {}, blocks, null, 80)
  assert.deepEqual(firstOnly.hits.map((hit) => hit.blockId), expected.slice(0, 1))
  assert.equal(firstOnly.next, null)

  const actual: string[] = []
  let after: string | null = null
  for (let i = 0; i < 10; i++) {
    const page = evaluateQueryPage(spec, blocks, {}, blocks, after, 1)
    actual.push(...page.hits.map((hit) => hit.blockId))
    after = page.next
    if (after === null) break
  }
  assert.deepEqual(actual, expected, '逐页结果要与 QuerySpec.limit 的整库结果完全相同')
})

test('候选分页 limit 是跨页总上限', () => {
  const blocks = Array.from({ length: 9 }, (_, i) => {
    const row = mkBlock(`row ${i}`, { created: i, props: { _lists: ['page'] } })
    row.id = `candidate-limit-${i}`
    return row
  })
  const spec: QuerySpec = { where: { role: 'page' }, limit: 3 }
  const expected = evaluateQuery(spec, blocks, {}).map((hit) => hit.blockId)
  assert.equal(expected.length, 3)
  const byId = new Map(blocks.map((block, rank) => [block.id, { block, ancestors: [], ranks: [rank] }] as const))
  const candidateIds = [...blocks.map((block) => block.id), 'uncached-after-limit']
  const located: string[] = []
  const locate = (id: string) => {
    located.push(id)
    return byId.get(id)
  }
  const firstOnly = evaluateQueryPageIds({ ...spec, limit: 1 }, candidateIds, {}, locate)
  assert.ok(firstOnly)
  assert.deepEqual(firstOnly.hits.map((hit) => hit.blockId), expected.slice(0, 1))
  assert.equal(firstOnly.next, null)
  assert.deepEqual(located, ['candidate-limit-0'])
  located.length = 0

  const actual: string[] = []
  let after: string | null = null
  for (let i = 0; i < 10; i++) {
    const page = evaluateQueryPageIds(spec, candidateIds, {}, locate, after, 1)
    assert.ok(page)
    actual.push(...page.hits.map((hit) => hit.blockId))
    after = page.next
    if (after === null) break
  }
  assert.deepEqual(actual, expected, '候选页也要遵守整份 QuerySpec.limit')
  assert.ok(!located.includes('uncached-after-limit'), '达到总上限后不再定位候选尾项')
})

test('分数与 NaN limit 按全量 slice 截断，候选重复 id 只计一次', () => {
  const blocks = ['a', 'b', 'c'].map((text) => {
    const row = mkBlock(text)
    row.id = text
    return row
  })
  const byId = new Map(blocks.map((block, rank) => [block.id, { block, ancestors: [], ranks: [rank] }] as const))
  const fractional: QuerySpec = { where: { text: { nonempty: true } }, limit: 2.5 }
  const expected = evaluateQuery(fractional, blocks, {}).map((hit) => hit.blockId)
  assert.deepEqual(expected, ['a', 'b'])
  const indexed = evaluateQueryIds(fractional, ['a', 'b', 'c'], {}, (id) => byId.get(id) ?? null)
  assert.ok(indexed)
  assert.deepEqual(indexed.map((hit) => hit.blockId), expected)

  const treePage = evaluateQueryPage(fractional, blocks, {}, blocks, null, 80)
  assert.deepEqual(treePage.hits.map((hit) => hit.blockId), expected)
  assert.equal(treePage.next, null)
  const candidatePage = evaluateQueryPageIds(fractional, ['a', 'b', 'b', 'c'], {}, (id) => byId.get(id) ?? null)
  assert.ok(candidatePage)
  assert.deepEqual(candidatePage.hits.map((hit) => hit.blockId), expected)
  assert.equal(candidatePage.next, null)

  const nan: QuerySpec = { where: { text: { nonempty: true } }, limit: Number.NaN }
  assert.deepEqual(evaluateQueryIds(nan, ['a', 'b', 'c'], {}, (id) => byId.get(id) ?? null), [])
  assert.deepEqual(evaluateQueryPage(nan, blocks, {}, blocks).hits, [])
  assert.deepEqual(evaluateQueryPageIds(nan, ['a', 'b', 'c'], {}, (id) => byId.get(id) ?? null)?.hits, [])
})

test('无总上限时翻页不判定或定位游标前项目', () => {
  const before = mkBlock('ignored')
  before.id = 'before-cursor'
  Object.defineProperty(before, 'content', { get: () => { throw new Error('full-tree evaluated before cursor') } })
  const cursor = mkBlock('ignored')
  cursor.id = 'cursor'
  const later = mkBlock('hit')
  later.id = 'later'
  const spec: QuerySpec = { where: { text: 'hit' } }

  const treePage = evaluateQueryPage(spec, [before, cursor, later], {}, undefined, 'cursor', 1)
  assert.deepEqual(treePage.hits.map((hit) => hit.blockId), ['later'])
  assert.equal(treePage.next, null)

  const candidates = [before, cursor, later]
  const byId = new Map(candidates.map((block, rank) => [block.id, { block, ancestors: [], ranks: [rank] }] as const))
  const located: string[] = []
  const candidatePage = evaluateQueryPageIds(
    spec,
    candidates.map((block) => block.id),
    {},
    (id) => {
      located.push(id)
      return byId.get(id) ?? null
    },
    'cursor',
    1,
  )
  assert.ok(candidatePage)
  assert.deepEqual(candidatePage.hits.map((hit) => hit.blockId), ['later'])
  assert.deepEqual(located, ['later'], '无全局 limit 时游标之前的候选不需要 locate')
})

test('按候选 id 求值：逐页只判本页 ids，结果与整库查询在对应页上相同', () => {
  const blocks = [
    mkBlock('本周计划整理'),
    mkBlock('没有命中的正文'),
    mkBlock('另一条计划'),
  ]
  blocks.forEach((b, i) => { b.id = `inc-${i}` })
  const kb = new MemoryKb(new BlockStore(blocks))
  const spec: QuerySpec = { where: { search: { match: '计划' } } }
  const all = kb.query(spec, {}).map((h) => h.blockId)
  assert.deepEqual(all, ['inc-0', 'inc-2'])
  assert.deepEqual(
    kb.matchIds(spec, ['inc-1', 'inc-2'], {}).map((h) => h.blockId),
    ['inc-2'],
    '只判传入 id，且保持文档序',
  )
})

test('按候选 id 求值：up 用候选站祖先链，不建整棵树；down/children 仍需整树', () => {
  const parent = mkBlock('父')
  parent.id = 'parent'
  const child = mkBlock('子')
  child.id = 'child'
  const grandchild = mkBlock('孙')
  grandchild.id = 'grandchild'
  child.children = [grandchild]
  parent.children = [child]
  const kb = new MemoryKb(new BlockStore([parent]))
  const spec: QuerySpec = { where: { up: { is: 'parent' } } }
  assert.deepEqual(
    kb.matchIds(spec, ['child', 'grandchild'], {}).map((h) => h.blockId),
    ['child', 'grandchild'],
    '祖先链已经带在候选站上，直接判 up',
  )
  assert.deepEqual(
    kb.matchIds({ where: { all: [{ up: { is: 'parent' } }, { not: { up: { is: 'child' } } }] } }, ['child', 'grandchild'], {}).map((h) => h.blockId),
    ['child'],
    'all/not 里的 up 共享同一条祖先链',
  )
  assert.equal(needsForestWalk({ up: { is: 'parent' } }), false, 'up 可由候选站祖先链判定')
  assert.equal(needsForestWalk({ up: { children: true } }), true, 'up 里需要子块表时仍要整树')
  assert.equal(needsForestWalk({ down: { is: 'parent' } }), true)
  assert.equal(needsForestWalk({ children: true }), true)
})

test('matchIds 批量入口总是回答：子树/children/refCount 在已装载森林上一次建环境', () => {
  const parent = mkBlock('父')
  parent.id = 'parent'
  const child = mkBlock('子')
  child.id = 'child'
  const grandchild = mkBlock('孙')
  grandchild.id = 'grandchild'
  child.children = [grandchild]
  parent.children = [child]
  const kb = new MemoryKb(new BlockStore([parent]))

  assert.deepEqual(
    kb.matchIds({ where: { down: { is: 'child' } } }, ['parent', 'child', 'grandchild'], {}).map((h) => h.blockId),
    ['parent'],
    'down 在森林上判，不需要调用方逐块回来',
  )
  assert.deepEqual(
    kb.matchIds({ where: { children: true } }, ['parent', 'child', 'grandchild'], {}).map((h) => h.blockId),
    ['parent', 'child'],
  )
  assert.deepEqual(
    kb.matchIds({ where: { text: { nonempty: true } }, sort: [{ by: 'refCount', dir: 'desc' }] }, ['parent', 'child'], {}).map((h) => h.blockId),
    ['parent', 'child'],
  )
})

test('QuerySession.page：非正与非有限 limit 的分页结果匹配整库', () => {
  const blocks = ['alpha', 'beta', 'gamma'].map((text, i) => {
    const b = mkBlock(text, { created: i + 1, modified: i + 1 })
    b.id = `incremental-limit-${i}`
    return b
  })
  const kb = new MemoryKb(new BlockStore(blocks))
  const base = { where: { text: { nonempty: true } } } satisfies QuerySpec
  const limits = [-2, -1, 0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2]

  for (const limit of limits) {
    const spec: QuerySpec = { ...base, limit }
    assert.equal(isQuerySpec(spec), true, '持久化查询规格只要求 limit 是 number')
    assert.ok(Number.isNaN(limit) || canonicalSpec(spec).limit === limit)
    const actual: string[] = []
    let after: string | null = null
    for (let pageNo = 0; pageNo < 8; pageNo++) {
      const page = kb.queryPage(spec, {}, after, 1)
      actual.push(...page.hits.map((hit) => hit.blockId))
      if (page.next === null) break
      after = page.next
    }
    const expected = kb.query(spec, {}).map((hit) => hit.blockId)
    assert.deepEqual(actual, expected, `paged limit ${String(limit)} must match full query`)
  }
})

test('查询块保存重载：显式零 random seed 保持顺序契约', () => {
  const query = mkQueryBlock({
    name: 'seeded random',
    spec: { where: { text: { nonempty: true } }, sort: [{ by: 'random', dir: 'asc', seed: 0 }] },
  })
  const { db, close } = tmp()
  try {
    applyRowWrites(db, workspaceToRowWrites({ blocks: [query], activeId: query.id, savedAt: 1 }))
    const reloaded = rowsToWorkspace(readContentRows(db)).blocks.find((b) => b.id === query.id)
    assert.ok(reloaded)
    assert.deepEqual(readSpec(reloaded)?.sort, [{ by: 'random', dir: 'asc', seed: 0 }])
  } finally {
    close()
  }
})

test('QuerySession：装载推进工作集后刷新标签表，同一会话看见新成员', () => {
  const { db, close } = tmp()
  applyRowWrites(db, seed())
  const view = blank(db)
  const spec: QuerySpec = { where: { tag: 'TAG' } }
  assert.deepEqual(view.kb.matchIds(spec, ['c000'], {}), [], '未装载时定位不到块')
  view.deps.workset!.loadBlocks(readContentRows(db), true)
  assert.deepEqual(
    view.kb.matchIds(spec, ['c000', 'c001'], {}).map((h) => h.blockId),
    ['c000'],
    '装载后会话应刷新标签成员表，c000 命中 TAG、c001 不命中',
  )
  assert.deepEqual(
    view.kb.query(spec, {}).map((h) => h.blockId),
    ids(view.kb, spec),
    '同一会话的整库求值与直接求值一致',
  )
  close()
})

test('QuerySession.matchIds：索引分叉时显式失败，不回退整林也不静默返回空', () => {
  const a = mkBlock('甲')
  a.id = 'a'
  const b = mkBlock('乙')
  b.id = 'b'
  const blocks = [a, b]
  const index = rebuild(blocks)
  index.order.delete('a')
  const session = openQuerySession(index, blocks, { where: { text: { nonempty: true } } }, {})
  assert.throws(() => session.matchIds(['a']), QuerySiteUnavailableError, '批量判定不得回退整林找位置')
  assert.throws(() => session.matchIdsRaw(['a']), QuerySiteUnavailableError, '排序扫描不得把不可定位静默当成空命中')
})

test('QuerySession.page：内存后端复用共享分页引擎，非法游标显式报错', () => {
  const a = mkBlock('甲')
  a.id = 'a'
  const b = mkBlock('乙')
  b.id = 'b'
  const kb = new MemoryKb(new BlockStore([a, b]))
  const spec: QuerySpec = { where: { text: { nonempty: true } } }
  const page = kb.queryPage(spec, {}, null, 1)
  assert.equal(page.hits.length, 1)
  assert.match(String(page.next), /^p:/, '内存后端与内核共用同一套分页游标')
  assert.throws(() => kb.queryPage(spec, {}, 'legacy-block-id-cursor', 1), QueryCursorError)
})

test('QuerySession.page：方向与排序走同一引擎，分页 == 整库', () => {
  const parent = mkBlock('父')
  parent.id = 'parent'
  parent.created = 100
  const child = mkBlock('子')
  child.id = 'child'
  child.created = 200
  const grandchild = mkBlock('孙')
  grandchild.id = 'grandchild'
  grandchild.created = 300
  child.children = [grandchild]
  parent.children = [child]
  const kb = new MemoryKb(new BlockStore([parent]))
  const specs: QuerySpec[] = [
    { where: { down: { is: 'parent' } } },
    { where: { text: { nonempty: true } }, sort: [{ by: 'created', dir: 'desc' }], limit: 2 },
  ]
  for (const spec of specs) {
    const all = kb.query(spec, {}).map((hit) => hit.blockId)
    const got: string[] = []
    let after: string | null = null
    for (let i = 0; i < 10; i++) {
      const page = kb.queryPage(spec, {}, after, 1)
      got.push(...page.hits.map((hit) => hit.blockId))
      if (page.next === null) break
      after = page.next
    }
    assert.deepEqual(got, all)
  }
})

test('QuerySession.page：游标绑定查询作用域，等价键序复用会话，写入后旧游标失效', () => {
  const blocks = ['hit a', 'hit b', 'hit c'].map((text, i) => {
    const b = mkBlock(text)
    b.id = `scope-${i}`
    return b
  })
  const kb = new MemoryKb(new BlockStore(blocks))
  const specA: QuerySpec = { where: { text: 'hit' }, limit: 2 }
  const specB: QuerySpec = { limit: 2, where: { text: 'hit' } }
  const first = kb.queryPage(specA, {}, null, 1)
  assert.match(String(first.next), /^p:/)
  const second = kb.queryPage(specB, {}, first.next, 1)
  assert.equal(second.hits.length, 1, '条件键序不同但语义等价 ⇒ 复用同一会话与游标')
  assert.throws(
    () => kb.queryPage({ where: { text: 'other' }, limit: 2 }, {}, first.next, 1),
    QueryCursorError,
    '换条件后旧游标必须显式失效',
  )
  const fresh = kb.queryPage(specA, {}, null, 1)
  kb.tx((tx) => tx.patch(blocks[0]!.id, (b) => (b.modified = 2)))
  assert.throws(() => kb.queryPage(specA, {}, fresh.next, 1), QueryCursorError, '写入换代后旧游标必须显式失效')
})

test('QueryPaginator：无界排序分页只扫一遍候选，终页释放扫描状态', () => {
  const ids = Array.from({ length: 900 }, (_, i) => `b${String(i).padStart(4, '0')}`)
  let sourceReads = 0
  const source: CandidateSource = {
    read(after, limit) {
      sourceReads += 1
      const start = after === null ? 0 : Number(after)
      const slice = ids.slice(start, start + limit)
      const end = start + slice.length
      return { ids: slice, cursors: slice, next: end < ids.length ? String(end) : null }
    },
  }
  const session: QueryStreamSession = {
    matchIds: (batch) => [...batch].map((blockId) => ({ blockId, path: [] })),
    matchIdsRaw: (batch) => [...batch].map((blockId) => ({ blockId, path: [] })),
    sortKey: (hit) => [Number(hit.blockId.slice(1))],
    compareSortKeys: (a, b) => Number(a[0]) - Number(b[0]),
    compareHits: (a, b) => a.blockId.localeCompare(b.blockId),
  }
  const paginator = new QueryPaginator()
  const spec: QuerySpec = { where: { not: { is: 'none' } }, sort: [{ by: 'created', dir: 'asc' }] }
  const got: string[] = []
  let after: string | null = null
  for (let i = 0; i < 100; i++) {
    const page = paginator.page(session, source, spec, after, 100, 'scope')
    got.push(...page.hits.map((h) => h.blockId))
    after = page.next
    if (after === null) break
  }
  assert.equal(got.length, ids.length)
  assert.equal(new Set(got).size, ids.length)
  assert.equal(sourceReads, 3, '无界排序跨页输出不得重扫已扫候选')
  assert.equal(paginator.stats.candidatesRead, ids.length)
  assert.equal(paginator.activeScans(), 0, '终页释放排序扫描状态')
})

test('QuerySession 候选源按页惰性消费，不在第一页物化全量候选', () => {
  const blocks = Array.from({ length: 1200 }, (_, i) => {
    const b = mkBlock(`lazy ${i}`)
    b.id = `lazy-${i}`
    return b
  })
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  void store.index
  Object.defineProperty(blocks[1000]!, 'content', {
    get() {
      throw new Error('candidate source materialized beyond looked-ahead page')
    },
  })
  const spec: QuerySpec = { where: { text: { nonempty: true } } }
  const page = kb.queryPage(spec, {}, null, 1)
  assert.equal(page.hits.length, 1)
  assert.match(String(page.next), /^p:/, '首屏只推进候选页预算，不预摊全部候选')
})

test('内核 queryPage：加载器直接携带精确命中并装载对应行', async () => {
  const { db, close } = tmp()
  applyRowWrites(db, seed())
  const view = blank(db)
  const hits = [
    { blockId: 'c000', path: [] as string[] },
    { blockId: 'c001', path: [] as string[] },
  ]
  const step = await loadCandidateWindow(
    { ...view.deps, queryPage: async () => ({ hits, next: null }) },
    { where: { text: 'mark' } },
    {},
    undefined,
    { after: null, target: 0, hits: () => 0 },
  )
  assert.deepEqual(step.hits?.map((h) => h.blockId), ['c000', 'c001'])
  assert.deepEqual(step.ids, ['c000', 'c001'])
  assert.ok(view.store.find('c000') && view.store.find('c001'), '命中行已装进工作集')
  close()
})
