/**
 * 工作集部分装载下的 `#` / `##` / `Shift+Enter` 按需分页补全测试。
 *
 * 使用内存 SQLite 执行真实的 `candidatePageSql` / `candidatePlanSql`（不碰个人库）：
 *   · 验证未打开页面里的无别名 `_tags` 正文成员、`_belongsTo` 成员、下级标签成员与引用摘要目标能被补齐；
 *   · 验证 `tagged` 在稠密下推路径上仍匹配 `BlockProperty._tags`（不误查 `BlockList`）；
 *   · 验证未穷尽时不误报精确总量、不提供 `newObj` 误建同名项；
 *   · 验证会话内游标复用（不每键从头重扫）与换词/换模式/关闭/切库/IME 的旧异步响应守卫。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { DDL, DERIVED_DDL } from '../src/kernel/library/schema.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { mkPropDef, textRuns, type Block, type CtxKeys } from '../src/core/index.ts'
import { t } from '../src/core/infra/msg.ts'
import { candidatePageSql, type CandidatePlan, type RawLibraryRows } from '../src/core/storage/library-reads.ts'
import { rowsOfBlock } from '../src/core/storage/db-rows.ts'
import { Workset } from '../src/core/storage/workset.ts'
import type { LibraryClient, LibraryReadResult } from '../src/core/storage/library-client.ts'
import { createHashLoader } from '../src/app/boot/hash-load.ts'
import { createTriggers, hashResultOf, memberResultOf, type TriggerDeps } from '../src/app/retrieval/triggers.ts'
import { resultCountFooter } from '../src/app/retrieval/hash-ranking.ts'

const idHex = (n: number): string => n.toString(16).padStart(32, '0')

function ok<T>(value: T): LibraryReadResult<T> {
  return { status: 'ok', value }
}

interface FakeLib {
  db: DatabaseSync
  client: LibraryClient
  candidateCalls: Array<{ plan: CandidatePlan; after: string | null }>
  blockCalls: string[][]
  setPageHook: (fn: (() => Promise<void>) | null) => void
}

function makeDbLibrary(
  allBlocks: Array<{ b: Block; parent: string | null; ord: string; path: string }>,
  opts: { forcePageSize?: number } = {},
): FakeLib {
  const db = new DatabaseSync(':memory:')
  db.exec(DDL)
  db.exec(DERIVED_DDL)
  const insBlock = db.prepare(
    'insert into Block (id, content, annos, parent, ord, created, modified, deleted, display, kind, date, query, type) values (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  )
  const insProp = db.prepare('insert into BlockProperty (block, name, pos, multi, value) values (?,?,?,?,?)')
  const insAlias = db.prepare('insert into BlockAlias (name, block, pos, norm) values (?,?,?,?)')
  const insList = db.prepare('insert into BlockList (block, list) values (?,?)')
  const insIdx = db.prepare('insert into BlockIndex (block, root, path, hidden) values (?,?,?,?)')

  const byId = new Map(allBlocks.map((x) => [x.b.id, x]))
  for (const item of allBlocks) {
    const r = rowsOfBlock(item.b, { parent: item.parent, ord: item.ord })
    const blk = r.block
    insBlock.run(
      blk.id as string,
      blk.content as string,
      (blk.annos as string | null) ?? null,
      (blk.parent as string | null) ?? null,
      (blk.ord as string | null) ?? null,
      blk.created as number,
      blk.modified as number,
      (blk.deleted as number | null) ?? null,
      (blk.display as string | null) ?? null,
      (blk.kind as string | null) ?? null,
      (blk.date as string | null) ?? null,
      (blk.query as string | null) ?? null,
      (blk.type as string | null) ?? null,
    )
    for (const p of r.props) {
      insProp.run(p.block as string, p.name as string, p.pos as number, p.multi as number, p.value as string)
    }
    for (const a of r.aliases) {
      insAlias.run(a.name as string, a.block as string, a.pos as number, a.norm as string)
    }
    for (const l of r.lists) {
      insList.run(l.block as string, l.list as string)
    }
    let root = item.b.id
    let cur = item.parent
    while (cur && byId.has(cur)) {
      root = cur
      cur = byId.get(cur)!.parent
    }
    insIdx.run(item.b.id, root, item.path, null)
  }

  const readRowsFor = (ids: readonly string[]): RawLibraryRows => {
    const uniq = [...new Set(ids)]
    if (uniq.length === 0) return { blocks: [], props: [], aliases: [], lists: [], meta: {} }
    const json = JSON.stringify(uniq)
    return {
      blocks: db.prepare('select * from Block where id in (select value from json_each(?))').all(json) as Record<string, unknown>[],
      props: db.prepare('select * from BlockProperty where block in (select value from json_each(?))').all(json) as Record<string, unknown>[],
      aliases: db.prepare('select * from BlockAlias where block in (select value from json_each(?))').all(json) as Record<string, unknown>[],
      lists: db.prepare('select * from BlockList where block in (select value from json_each(?))').all(json) as Record<string, unknown>[],
      meta: {},
    }
  }

  const candidateCalls: Array<{ plan: CandidatePlan; after: string | null }> = []
  const blockCalls: string[][] = []
  let pageHook: (() => Promise<void>) | null = null

  const client: LibraryClient = {
    async doc() {
      return { status: 'no-library' }
    },
    async identity() {
      return ok({ blocks: [], props: [], aliases: [], lists: [], meta: {} })
    },
    async ftsMap() {
      return ok([])
    },
    async dependents() {
      return ok({ content: [], tag: [], prop: [] })
    },
    async roots() {
      return ok([])
    },
    async relations() {
      return ok({ rows: [], ready: true })
    },
    async candidates(plan, page) {
      candidateCalls.push({ plan, after: page.after })
      if (pageHook) await pageHook()
      const limit = opts.forcePageSize ?? page.limit
      const compiled = candidatePageSql(plan, page.after, limit + 1, {
        derived: true,
        dense: () => plan.k === 'tagged',
      })
      const rows = db.prepare(compiled.sql).all(...compiled.params) as Array<{ id: string; path: string }>
      const hasMore = rows.length > limit
      const slice = hasMore ? rows.slice(0, limit) : rows
      return ok({
        ids: slice.map((r) => r.id),
        next: hasMore ? slice[slice.length - 1]!.path : null,
      })
    },
    async tree(ids) {
      const want = new Set(ids)
      for (const id of ids) {
        let cur = byId.get(id)?.parent ?? null
        while (cur) {
          want.add(cur)
          cur = byId.get(cur)?.parent ?? null
        }
      }
      return ok(readRowsFor([...want]))
    },
    async blocks(ids) {
      blockCalls.push([...ids])
      return ok(readRowsFor(ids))
    },
    async syncBlocks(ids) {
      return ok(readRowsFor(ids))
    },
    async syncOrder() {
      return ok([])
    },
    async syncRoots() {
      return ok([])
    },
    async catalog() {
      return { status: 'no-library' }
    },
  }

  return {
    db,
    client,
    candidateCalls,
    blockCalls,
    setPageHook: (fn) => {
      pageHook = fn
    },
  }
}

function tagBlock(id: string, aliases: string[], extraProps: Record<string, unknown> = {}): Block {
  return {
    id,
    content: textRuns(aliases[0] ?? ''),
    children: [],
    created: 1,
    modified: 1,
    props: { _aliases: aliases, _lists: ['tag'], ...extraProps },
  }
}

function pageBlock(id: string, aliases: string[], extraProps: Record<string, unknown> = {}): Block {
  return {
    id,
    content: textRuns(aliases[0] ?? ''),
    children: [],
    created: 1,
    modified: 1,
    props: { _aliases: aliases, _lists: ['page'], ...extraProps },
  }
}

function recordBlock(id: string, text: string, tags: string[], extraProps: Record<string, unknown> = {}): Block {
  return {
    id,
    content: textRuns(text),
    children: [],
    created: 1,
    modified: 1,
    props: { _tags: tags, ...extraProps },
  }
}

function hashDeps(store: BlockStore): TriggerDeps {
  return {
    forest: () => store.blocks,
    ctx: () => ({} as CtxKeys),
    keyHints: () => new Map(),
    shortcutHint: '↵ ⌥↵ ⇧↵',
    newPageAltHint: '',
    selfBlockId: () => null,
    refCount: () => 0,
    recentIds: () => [],
    slashAutomations: () => [],
  }
}

function seedWorkset(store: BlockStore, workset: Workset, lib: FakeLib, ids: string[]): void {
  const json = JSON.stringify(ids)
  const raw: RawLibraryRows = {
    blocks: lib.db.prepare('select * from Block where id in (select value from json_each(?))').all(json) as Record<string, unknown>[],
    props: lib.db.prepare('select * from BlockProperty where block in (select value from json_each(?))').all(json) as Record<string, unknown>[],
    aliases: lib.db.prepare('select * from BlockAlias where block in (select value from json_each(?))').all(json) as Record<string, unknown>[],
    lists: lib.db.prepare('select * from BlockList where block in (select value from json_each(?))').all(json) as Record<string, unknown>[],
    meta: {},
  }
  workset.loadBlocks(raw, true)
  assert.ok(store.partial)
}

test('工作集部分装载：未打开页面里的无别名成员、下级标签成员与引用目标可补全并被 # / ## / Shift+Enter 找到', async () => {
  const tMovie = tagBlock(idHex(1), ['电影'])
  const tSciFi = tagBlock(idHex(2), ['科幻'], { _belongsTo: [tMovie.id] })
  const pUnopened = pageBlock(idHex(3), ['未打开的页'])
  const pRefTarget = pageBlock(idHex(4), ['盗梦空间目标'])
  const mPlain = recordBlock(idHex(5), '《李斯》', [tMovie.id])
  const mSubTag = recordBlock(idHex(6), '《流浪地球》', [tSciFi.id])
  const mBelongsOnly: Block = {
    id: idHex(7),
    content: textRuns('归属影片'),
    children: [],
    created: 1,
    modified: 1,
    props: { _belongsTo: [tMovie.id] },
  }
  const mRefOnly: Block = {
    id: idHex(8),
    content: [{ t: 'ref', id: 'r-1', to: pRefTarget.id }],
    children: [],
    created: 1,
    modified: 1,
    props: { _tags: [tMovie.id] },
  }
  const mOtherTag = recordBlock(idHex(9), '王五电影', [tagBlock(idHex(10), ['笔记']).id])
  const tNote = tagBlock(idHex(10), ['笔记'])

  const lib = makeDbLibrary([
    { b: tMovie, parent: null, ord: 'a0', path: '00001' },
    { b: tSciFi, parent: null, ord: 'a1', path: '00002' },
    { b: tNote, parent: null, ord: 'a2', path: '00003' },
    { b: pUnopened, parent: null, ord: 'a3', path: '00004' },
    { b: pRefTarget, parent: null, ord: 'a4', path: '00005' },
    { b: mPlain, parent: pUnopened.id, ord: 'a0', path: '00004/00001' },
    { b: mSubTag, parent: pUnopened.id, ord: 'a1', path: '00004/00002' },
    { b: mBelongsOnly, parent: pUnopened.id, ord: 'a2', path: '00004/00003' },
    { b: mRefOnly, parent: pUnopened.id, ord: 'a3', path: '00004/00004' },
    { b: mOtherTag, parent: pUnopened.id, ord: 'a4', path: '00004/00005' },
  ])

  const store = new BlockStore([])
  store.adoptLoaded([])
  const workset = new Workset(store)
  // 模拟 Electron 启动：只有 identity（tag + page），普通无别名成员未装载
  seedWorkset(store, workset, lib, [tMovie.id, tSciFi.id, tNote.id, pUnopened.id, pRefTarget.id])
  assert.equal(store.find(mPlain.id), undefined, '前置：未打开页面的成员不在工作集里')

  const loader = createHashLoader({ client: lib.client, workset, store }, { libraryKey: () => 'lib-a' })

  // ## 空查询能补齐未打开页面的实例（含 dense tagged 下推命中 BlockProperty._tags）
  const pEmpty = await loader.ensureHash({
    query: '',
    instanceOnly: true,
    isCurrent: () => true,
    onProgress: () => {},
  })
  assert.equal(pEmpty.complete, true)
  const doubleEmpty = hashResultOf('', hashDeps(store), { instanceOnly: true, complete: pEmpty.complete })
  const emptyLabels = doubleEmpty.rows.map((r) => r.label)
  assert.ok(emptyLabels.includes('#《李斯》'), `## 空查询应找到未打开页成员：${JSON.stringify(emptyLabels)}`)
  assert.ok(emptyLabels.includes('#王五电影'), `## 空查询应找到其他标签成员：${JSON.stringify(emptyLabels)}`)
  assert.ok(emptyLabels.includes('#盗梦空间目标'), `引用型摘要目标也应解析：${JSON.stringify(emptyLabels)}`)

  // # 只列标签与页面（混排），普通/页面/标签成员实例不入 #
  const hashMovie = hashResultOf('电影', hashDeps(store), { complete: true })
  assert.ok(!hashMovie.rows.some((r) => r.group === 'retrieval/1-instance'), '# 不再列普通成员实例')
  assert.ok(hashMovie.rows.some((r) => r.group === 'retrieval/2-tag'), '标签自身仍在 #')

  // ## 独立成员检索可找到未打开成员（含自身名/所属标签/层级归档）
  const doubleMovie = hashResultOf('电影', hashDeps(store), { instanceOnly: true, complete: true })
  const instLabels = doubleMovie.rows.filter((r) => r.group === 'retrieval/1-instance').map((r) => r.label)
  assert.ok(instLabels.includes('#王五电影'), `自身名称命中：${JSON.stringify(instLabels)}`)
  assert.ok(instLabels.includes('#《李斯》'), `直接标签命中：${JSON.stringify(instLabels)}`)
  assert.ok(instLabels.includes('#《流浪地球》'), `下级标签 _belongsTo 层次命中：${JSON.stringify(instLabels)}`)

  // Shift+Enter 成员二级补全 _belongsTo 成员与层级成员
  const pMem = await loader.ensureMembers({
    tagId: tMovie.id,
    isCurrent: () => true,
    onProgress: () => {},
  })
  assert.equal(pMem.complete, true)
  const memRows = memberResultOf({ tagId: tMovie.id, name: '电影' }, '', {
    forest: () => store.blocks,
    selfBlockId: () => null,
  }, { complete: pMem.complete })
  const memLabels = memRows.rows.map((r) => r.label)
  assert.ok(memLabels.includes('#《李斯》'))
  assert.ok(memLabels.includes('#《流浪地球》'))
  assert.ok(memLabels.includes('#归属影片'))
  assert.ok(memLabels.includes('#盗梦空间目标'))

  // 会话内复用游标：再查一次不重新扫描 tagged
  const callsBefore = lib.candidateCalls.length
  await loader.ensureHash({
    query: '电影',
    instanceOnly: true,
    isCurrent: () => true,
    onProgress: () => {},
  })
  assert.equal(lib.candidateCalls.length, callsBefore, '同一会话已穷尽后不应逐键重扫库')
  lib.db.close()
})

test('工作集未穷尽：不误报精确总量，并在 Shift+Enter 成员二级阻止误建同名项', async () => {
  const tMovie = tagBlock(idHex(1), ['电影'])
  const m1 = recordBlock(idHex(2), '《甲》', [tMovie.id])
  const m2 = recordBlock(idHex(3), '《乙》', [tMovie.id])
  const lib = makeDbLibrary(
    [
      { b: tMovie, parent: null, ord: 'a0', path: '00001' },
      { b: m1, parent: null, ord: 'a1', path: '00002' },
      { b: m2, parent: null, ord: 'a2', path: '00003' },
    ],
    { forcePageSize: 1 },
  )
  const store = new BlockStore([])
  store.adoptLoaded([])
  const workset = new Workset(store)
  seedWorkset(store, workset, lib, [tMovie.id])

  const loader = createHashLoader({ client: lib.client, workset, store }, { maxPages: 1 })
  const prog = await loader.ensureMembers({
    tagId: tMovie.id,
    isCurrent: () => true,
    onProgress: () => {},
  })
  assert.equal(prog.complete, false, '只读 1 页且仍有 next ⇒ complete=false')

  const res = memberResultOf({ tagId: tMovie.id, name: '电影' }, '《乙》', {
    forest: () => store.blocks,
    selfBlockId: () => null,
  }, { complete: prog.complete })
  assert.equal(res.rows.some((r) => r.pick?.kind === 'newObj'), false, '未穷尽时不许给出新建同名项')
  assert.equal(resultCountFooter(res), t('ui.retrieval.partialCount', { shown: res.shown, total: res.total }))
  lib.db.close()
})

test('工作集异步守卫：换词/换模式/关闭/切库/IME 后旧响应不回调刷新', async () => {
  const tMovie = tagBlock(idHex(1), ['电影'])
  const m1 = recordBlock(idHex(2), '《甲》', [tMovie.id])
  const lib = makeDbLibrary([
    { b: tMovie, parent: null, ord: 'a0', path: '00001' },
    { b: m1, parent: null, ord: 'a1', path: '00002' },
  ])
  const store = new BlockStore([])
  store.adoptLoaded([])
  const workset = new Workset(store)
  seedWorkset(store, workset, lib, [tMovie.id])

  let current = true
  let libKey = 'lib-1'
  let progressCalls = 0
  lib.setPageHook(async () => {
    current = false
  })
  const loader = createHashLoader({ client: lib.client, workset, store }, { libraryKey: () => libKey })
  const res1 = await loader.ensureHash({
    query: '电影',
    instanceOnly: false,
    isCurrent: () => current,
    onProgress: () => {
      progressCalls += 1
    },
  })
  assert.equal(res1.complete, false)
  assert.equal(progressCalls, 0, 'isCurrent 变假后旧响应不得刷新')
  assert.equal(store.find(m1.id), undefined, '旧响应被拦后不得把候选行写进工作集')

  // 切库守卫：即便 isCurrent 仍为 true，库 id 变了也不得刷新
  current = true
  lib.setPageHook(async () => {
    libKey = 'lib-2'
  })
  const res2 = await loader.ensureHash({
    query: '电影',
    instanceOnly: true,
    isCurrent: () => current,
    onProgress: () => {
      progressCalls += 1
    },
  })
  assert.equal(res2.complete, false)
  assert.equal(progressCalls, 0, '切库后旧响应不得刷新')
  assert.equal(store.find(m1.id), undefined, '切库后旧响应不得把旧库行写进新库工作集')
  // 确保 triggers 模块在部分装载测试中被一起引用验证
  assert.ok(createTriggers(hashDeps(store)).get('#'))
  lib.db.close()
})

test('工作集部分装载：# / ## 跨工作集按属性名、可选值可读名、所属标签与正文 AND 命中（定义随闭包装入）', async () => {
  const tAnime = tagBlock(idHex(1), ['番剧'])
  const defStatus = mkPropDef('状态', 'select', { _choices: [{ id: 'c-watch', label: '在看' }] }, idHex(20))
  const pageMember = pageBlock(idHex(2), ['某页面'], { _tags: [tAnime.id], [defStatus.id]: 'c-watch' })
  pageMember.content = textRuns('葬送')
  const tagMember = tagBlock(idHex(3), ['某标签'], { _tags: [tAnime.id], [defStatus.id]: 'c-watch' })
  tagMember.content = textRuns('葬送')
  const ordinary = recordBlock(idHex(4), '葬送', [tAnime.id], { [defStatus.id]: 'c-watch' })
  const lib = makeDbLibrary([
    { b: tAnime, parent: null, ord: 'a0', path: '00001' },
    { b: defStatus, parent: null, ord: 'a1', path: '00002' },
    { b: pageMember, parent: null, ord: 'a2', path: '00003' },
    { b: tagMember, parent: null, ord: 'a3', path: '00004' },
    { b: ordinary, parent: null, ord: 'a4', path: '00005' },
  ])
  const store = new BlockStore([])
  store.adoptLoaded([])
  const workset = new Workset(store)
  seedWorkset(store, workset, lib, [tAnime.id, pageMember.id, tagMember.id])
  assert.equal(store.find(defStatus.id), undefined, '前置：属性定义不在工作集')
  assert.equal(store.find(ordinary.id), undefined, '前置：普通成员不在工作集')

  const query = '番剧 状态 在看 葬送'
  const before = hashResultOf(query, hashDeps(store)).rows.map((r) => r.pick?.kind === 'tag' ? r.pick.id : '')
  assert.ok(!before.includes(pageMember.id) && !before.includes(tagMember.id), '未装定义前属性名/可读值命中漏项')

  const loader = createHashLoader({ client: lib.client, workset, store }, { libraryKey: () => 'lib-a' })
  await loader.ensureHash({ query, instanceOnly: false, isCurrent: () => true, onProgress: () => {} })
  assert.equal(store.find(defStatus.id)?.id, defStatus.id, '属性定义随候选闭包装入')
  const hashRows = hashResultOf(query, hashDeps(store)).rows
  const hashIds = hashRows.map((r) => r.pick?.kind === 'tag' ? r.pick.id : '')
  assert.ok(hashIds.includes(pageMember.id), '# 页面按属性/标签/正文命中')
  assert.ok(hashIds.includes(tagMember.id), '# 标签按属性/标签/正文命中')
  assert.ok(!hashIds.includes(ordinary.id), '# 普通成员仍不入选')

  const prog = await loader.ensureHash({ query, instanceOnly: true, isCurrent: () => true, onProgress: () => {} })
  assert.equal(store.find(ordinary.id)?.id, ordinary.id, '普通成员未打开页面也能补进工作集')
  const doubleIds = hashResultOf(query, hashDeps(store), { instanceOnly: true, complete: prog.complete }).rows
    .map((r) => r.pick?.kind === 'instance' ? r.pick.id : '')
  assert.ok(doubleIds.includes(pageMember.id) && doubleIds.includes(tagMember.id) && doubleIds.includes(ordinary.id), '## 跨工作集成员命中')

  const memProg = await loader.ensureMembers({ tagId: tAnime.id, isCurrent: () => true, onProgress: () => {} })
  const mem = memberResultOf({ tagId: tAnime.id, name: '番剧' }, '状态 在看 葬送', {
    forest: () => store.blocks,
    selfBlockId: () => null,
  }, { complete: memProg.complete })
  assert.ok(mem.rows.some((r) => r.pick?.kind === 'instance' && r.pick.id === ordinary.id), '成员二级同样按属性名/可读值与正文 AND 命中')
  lib.db.close()
})
