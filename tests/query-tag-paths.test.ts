import assert from 'node:assert/strict'
import test from 'node:test'
import { sample, tagId as sampleTagId } from '../docs/relation-filter/sample.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import type { Run } from '../src/core/model/runs.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { canonicalNode, isQueryNode, runQuery, type QuerySpec } from '../src/core/query/query.ts'
import { TAG_PATHS, type TagPath } from '../src/core/query/tag-paths.ts'
import { candidateBuildOf } from '../src/core/storage/query-candidates.ts'
import { candidatePlanSql, isCandidatePlan } from '../src/core/storage/library-reads.ts'
import { workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { rebuildDerivedWrites } from '../src/core/storage/derived-rows.ts'
import { openLibraryDb, readContentRows, replaceContentRows, applyRowWrites, type Db } from '../src/kernel/library/sqlite.ts'
import { readBlockRows, readBlockTreeRows, readCandidatePage } from '../src/kernel/library/reads.ts'
import { Workset } from '../src/core/storage/workset.ts'
import { CANDIDATE_PAGE, loadCandidatePage, type QueryLoadDeps } from '../src/app/boot/query-load.ts'

const ref = (to: string, id: string, anchor?: string): Run => ({ t: 'ref', to, id, ...(anchor ? { anchor } : {}) })
function block(id: string, props: Block['props'] = {}, children: Block[] = [], refs: string[] = []): Block {
  const b = mkBlock('', { props })
  b.id = id
  b.children = children
  refs.forEach((to, i) => b.content.push(ref(to, `${id}-${i}`)))
  return b
}

function fixture() {
  const root = block('t', { _aliases: ['番剧'], _lists: ['tag'] }, [block('tc', {}, [block('tg')])])
  const page = block('p', { _aliases: ['作品', '副名'], _lists: ['page'], _tags: ['t', 'genre'] }, [
    block('r'), block('a', { _aliases: ['有名下级'] }, [block('r2')]),
    block('gone', { _deletedAt: 1 }, [block('hidden', { field: 'p' })]),
  ], ['out', 'note', 'out', 'missing'])
  const mention = block('mention')
  mention.content.push({ t: 'ref', id: 'hash', to: 't', flavor: 'tag' })
  const inline = block('ip', { _aliases: ['只有名字的内容块'] }, [], ['p', 'thirdP'])
  inline.content.push({ t: 'ref', id: 'repeat', to: 'p', anchor: '副名' })
  const forest = [
    root, page, inline,
    block('parent', {}, [mention, block('ref', {}, [], ['t'])]),
    block('notes', {}, [block('child-ref', {}, [], ['s', 'deep']), block('deep-ref', { field: 'deep' })]),
    block('s', { _lists: ['tag'], _belongsTo: ['t'] }),
    block('deep', { _lists: ['tag'], _belongsTo: ['s'] }),
    block('m', { _tags: ['s'] }), block('m2', { _tags: ['deep'] }),
    block('genre', { _aliases: ['科幻'], _lists: ['tag'] }),
    block('q', { _aliases: ['第二页'], _lists: ['page'], _tags: ['t'] }, [block('x')]),
    block('not-page', { _aliases: ['只有地址'], _tags: ['t'] }, [block('noise')]),
    block('not-member', { _lists: ['page'], _belongsTo: ['t'] }, [block('stray')]),
    block('plain', { _kind: 'text' }), block('番剧', { plain: 't' }), block('field', { _kind: 'ref' }),
    block('at', { field: 't' }), block('ac', { field: 'tg' }),
    block('out', { _lists: ['page'] }), block('note', { _aliases: ['有名的普通块'] }),
    block('ap', { _lists: ['page'], field: 'p' }), block('tp', { _lists: ['tag'], field: 'p' }),
    block('deepA', { field: 'a' }), block('secondT', { field: 'tp' }), block('viaBlock', { field: 'ip' }),
    block('secondP', { field: 'ap' }, [], ['ip', 'ap', 'secondP']), block('thirdP', {}, [], ['secondP']),
    block('ir', {}, [], ['r']), block('ar', { field: 'r2' }),
    block('secondR', {}, [], ['ir', 'ar']), block('thirdR', {}, [], ['secondR']),
  ]
  return { forest, root, page, inline, mention, q: forest.find((b) => b.id === 'q')! }
}

const ordered = (values: Iterable<string>): string[] => [...values].sort()
const keys = Object.keys(TAG_PATHS) as TagPath[]
const expected = [
  ['parent', 'notes'],
  ['ref', 'mention', 'at', 'child-ref', 'deep-ref'],
  ['ref', 'mention'],
  ['at'],
  ['ac'],
  ['r', 'a', 'x'],
  ['r', 'a', 'r2', 'x'],
  ['out'],
  ['genre'],
  ['note'],
  ['secondP', 'secondT'],
  ['ap', 'tp'],
  ['ir', 'ar', 'deepA'],
  ['ir', 'ar', 'deepA', 'secondR', 'thirdR'],
  ['ip', 'ap', 'tp', 'secondP', 'secondT', 'viaBlock', 'thirdP'],
  ['secondP', 'secondT', 'viaBlock'],
  ['secondR'],
]
const sampleWants = [
  ['parent-tag-shelf', 'child-moon-kiosk', 'child-galaxy-driver'],
  ['parent-tag-shelf', 'note-weekend', 'note-property-tag', 'record-rant-moon', 'record-watch-galaxy', 'note-deep-tag'],
  ['parent-tag-shelf', 'note-weekend'],
  ['note-property-tag'],
  ['note-property-anime-note'],
  ['record-watch-moon', 'child-moon-kiosk', 'child-moon-rules', 'record-rant-station', 'child-platform', 'child-station-announcer', 'child-galaxy-driver', 'child-galaxy-rat'],
  ['record-watch-moon', 'child-moon-kiosk', 'child-moon-rules', 'record-rant-station', 'child-platform', 'child-station-announcer', 'child-galaxy-driver', 'child-galaxy-rat', 'record-rant-moon', 'record-watch-galaxy'],
  ['page-guide', 'tag-night'],
  ['tag-comfort', 'tag-night'],
  ['child-moon-kiosk', 'child-platform', 'child-galaxy-rat'],
  ['note-property-weekly'],
  ['page-weekly'],
  ['record-watch-moon', 'note-independent-backlink', 'chain-block-a', 'note-cycle', 'record-rant-station', 'note-property-named-child'],
  ['record-watch-moon', 'note-independent-backlink', 'chain-block-a', 'note-cycle', 'record-rant-station', 'note-property-named-child', 'chain-block-b', 'chain-block-c'],
  ['page-weekly', 'chain-named-a', 'note-property-weekly', 'chain-named-b', 'chain-named-c'],
  ['note-property-weekly', 'chain-named-b'],
  ['chain-block-b'],
]

function spec(to: string, path: TagPath): QuerySpec {
  return { where: { related: { to, path } } }
}

test('TAG_PATHS keys keep the documented 1–17 order and serialize as valid query nodes', () => {
  assert.deepEqual(keys, [
    'tagParents', 'tagBacklinks', 'tagInline', 'tagProperty', 'tagBlockProperty',
    'pageChildren', 'pageDescendants', 'pageInlineAliases', 'pageTags', 'pageInlineBlocks',
    'aliasBacklinkProperties', 'aliasProperties', 'blockBacklinks', 'recursiveBlockBacklinks',
    'recursiveAliasBacklinks', 'secondAliasBacklinks', 'secondBlockBacklinks',
  ])
  const root = fixture().root
  for (const path of keys) {
    const node = spec(root.id, path).where
    assert.ok(isQueryNode(node), path)
    assert.deepEqual(canonicalNode(node), node, path)
  }
  assert.equal(isQueryNode({ related: { to: root.id, path: 'not-a-path' } }), false)
  assert.equal(isQueryNode({ related: { to: root.id, path: 'children' } }), true, 'non-tag relation paths use the same atom')
  assert.equal(isQueryNode({ ref: { to: root.id, path: 'tagBacklinks' } }), false, 'path belongs to related, not ref')
  assert.equal(isCandidatePlan({ k: 'tagPath', from: root.id, path: 'tagBacklinks', witnessFor: [root.id, 4] }), false)
})

test('each formal tag path returns its hard-coded endpoints in forest and MemoryKb', () => {
  const x = fixture()
  const kb = new MemoryKb(new BlockStore(x.forest))
  for (const [index, path] of keys.entries()) {
    const query = spec(x.root.id, path)
    const want = expected[index]!
    assert.deepEqual(ordered(runQuery(query, { blocks: x.forest }).map((hit) => hit.blockId)), ordered(want), `${index + 1} forest`)
    assert.deepEqual(ordered(kb.query(query).map((hit) => hit.blockId)), ordered(want), `${index + 1} MemoryKb`)
  }
})

function library(forest: Block[]) {
  const opened = openLibraryDb(':memory:')
  if (!('db' in opened)) throw new Error(`SQLite open failed: ${opened.status}`)
  const db = opened.db
  replaceContentRows(db, workspaceToRowWrites({ savedAt: 1, activeId: forest[0]!.id, blocks: forest }))
  applyRowWrites(db, rebuildDerivedWrites(readContentRows(db)))
  const client: QueryLoadDeps['client'] = {
    blocks: async (ids) => ({ status: 'ok', value: readBlockRows(db, ids) }),
    tree: async (ids, children) => ({ status: 'ok', value: readBlockTreeRows(db, ids, children) }),
    candidates: async (plan, page) => ({ status: 'ok', value: readCandidatePage(db, plan, page) }),
  }
  return { db, client }
}

async function assertSqlAndColdPages(
  db: Db,
  client: QueryLoadDeps['client'], query: QuerySpec, want: string[], label: string,
): Promise<void> {
  const plan = candidateBuildOf(query, undefined, [], {}).plan
  assert.ok(isCandidatePlan(plan), `${label} candidate plan shape`)
  const sql = candidatePlanSql(plan, { derived: true })
  const sqlRows = db.prepare(sql.sql).all(...sql.params).map((row) => String(row.id))
  assert.deepEqual(ordered(sqlRows), want, `${label} raw SQLite rows`)
  assert.equal(sqlRows.length, want.length, `${label} SQLite rows have no duplicates`)

  const candidateRows: string[] = []
  const coldRows: string[] = []
  let after: string | null = null
  do {
    const store = new BlockStore([])
    store.setWorkset([], new Set())
    const workset = new Workset(store)
    const kb = new MemoryKb(store)
    const result = await loadCandidatePage({ client, workset, store }, query, {}, undefined, after, false, 1)
    candidateRows.push(...result.ids)
    for (const id of result.ids) {
      const candidate = store.find(id)
      if (candidate && kb.matchesSpec(query, candidate)) coldRows.push(id)
    }
    after = result.next
  } while (after !== null)
  assert.deepEqual(ordered(candidateRows), want, `${label} paged candidate rows`)
  assert.equal(candidateRows.length, want.length, `${label} paged candidate rows have no duplicates`)
  assert.deepEqual(ordered(coldRows), want, `${label} cold pages`)
  assert.equal(coldRows.length, want.length, `${label} cold pages have no duplicates`)
}

test('all 17 paths match exact SQLite candidates and cold Workset results in one-row windows', async () => {
  const x = fixture()
  const { db, client } = library(x.forest)
  try {
    for (const [index, path] of keys.entries()) {
      const query = spec(x.root.id, path)
      const want = ordered(expected[index]!)
      await assertSqlAndColdPages(db, client, query, want, `${index + 1}`)
    }
  } finally {
    db.close()
  }
})

test('10 and 17 tag paths union to fixed sample endpoints, then intersect #看番记录 without duplicate cold pages', async () => {
  const { db, client } = library(sample)
  const memory = new MemoryKb(new BlockStore(sample))
  const scenarios = [
    { label: '10 paths', paths: keys.slice(0, 10), count: 18 },
    { label: '17 paths', paths: keys, count: 29 },
  ]
  const watchIds = ordered(['record-watch-moon', 'record-watch-galaxy'])
  try {
    for (const scenario of scenarios) {
      const fixedUnion = ordered([...new Set(scenario.paths.flatMap((_, index) => sampleWants[index]!))])
      assert.equal(fixedUnion.length, scenario.count, `${scenario.label} fixed endpoint union`)
      const scope: QuerySpec = { where: { any: scenario.paths.map((path) => ({ related: { to: sampleTagId, path } })) } }
      const combined: QuerySpec = { where: { all: [scope.where, { tag: 'tag-watch' }] } }
      for (const [label, query, want] of [
        [`${scenario.label} union`, scope, fixedUnion],
        [`${scenario.label} plus #看番记录`, combined, watchIds],
      ] as const) {
        const forestRows = runQuery(query, { blocks: sample }).map((hit) => hit.blockId)
        assert.deepEqual(ordered(forestRows), want, `${label} forest`)
        assert.equal(forestRows.length, want.length, `${label} forest has no duplicates`)
        const memoryRows = memory.query(query).map((hit) => hit.blockId)
        assert.deepEqual(ordered(memoryRows), want, `${label} MemoryKb`)
        assert.equal(memoryRows.length, want.length, `${label} MemoryKb has no duplicates`)
        await assertSqlAndColdPages(db, client, query, want, label)
      }
    }
  } finally {
    db.close()
  }
})

test('筛到一条深层反链时，跨页补齐整条引用链，排除同页无关分支和回环', async () => {
  const size = CANDIDATE_PAGE + 10
  const chain = Array.from({ length: size }, (_, i) => block('n' + i, {}, [], [i ? 'n' + (i - 1) : 'page']))
  chain[0]!.content.push(ref('n10', 'cycle'))
  const { db, client } = library([
    block('tag', { _lists: ['tag'] }),
    block('page', { _lists: ['page'], _tags: ['tag'] }),
    ...chain,
    block('irrelevant', {}, [], ['page']),
  ])
  try {
    const id = chain.at(-1)!.id
    const query = { where: { all: [spec('tag', 'recursiveAliasBacklinks').where, { is: id }] } }
    const store = new BlockStore([])
    store.setWorkset([], new Set())
    const result = await loadCandidatePage({ client, workset: new Workset(store), store }, query, {}, undefined, null)
    assert.deepEqual(result.ids, [id])
    assert.deepEqual(new MemoryKb(store).query(query).map((hit) => hit.blockId), [id])
    assert.equal(store.isLoaded('irrelevant'), false)
  } finally {
    db.close()
  }
})

test('documented sample has the frozen 17 endpoint sets', () => {
  assert.equal(sampleWants.length, keys.length)
  for (const [index, path] of keys.entries()) {
    const actual = runQuery(spec(sampleTagId, path), { blocks: sample }).map((hit) => hit.blockId)
    assert.deepEqual(ordered(actual), ordered(sampleWants[index]!), `sample path ${index + 1} (${path})`)
  }
})

test('tag paths compose with other conditions and do not change representative legacy path meanings', () => {
  const x = fixture()
  const backlinks = spec(x.root.id, 'tagBacklinks')
  const combined: QuerySpec = { where: { all: [backlinks.where, { is: 'mention' }] } }
  assert.deepEqual(ordered(runQuery(combined, { blocks: x.forest }).map((hit) => hit.blockId)), ['mention'])

  const oldChildren: QuerySpec = { where: { related: { to: x.page.id, path: 'children' } } }
  const oldMembers: QuerySpec = { where: { related: { to: x.root.id, path: 'memberBacklinks' } } }
  assert.deepEqual(ordered(runQuery(oldChildren, { blocks: x.forest }).map((hit) => hit.blockId)), ['a', 'r'])
  assert.deepEqual(ordered(runQuery(oldMembers, { blocks: x.forest }).map((hit) => hit.blockId)), ['ap', 'child-ref', 'ip', 'tp'])
})

test('tag identity changes, deletion and incremental page membership update indexed path results', () => {
  const x = fixture()
  const kb = new MemoryKb(new BlockStore(x.forest))
  const backlinks = spec(x.root.id, 'tagBacklinks')
  assert.deepEqual(ordered(kb.query(backlinks).map((hit) => hit.blockId)), ['at', 'child-ref', 'deep-ref', 'mention', 'ref'])

  kb.tx((tx) => tx.setProp(x.root.id, '_lists', []))
  assert.deepEqual(kb.query(backlinks), [], 'removing tag identity must clear tag-path results')
  kb.tx((tx) => tx.setProp(x.root.id, '_lists', ['tag']))
  assert.deepEqual(ordered(kb.query(backlinks).map((hit) => hit.blockId)), ['at', 'child-ref', 'deep-ref', 'mention', 'ref'])
  kb.tx((tx) => tx.patch(x.root.id, (block) => { (block.props ??= {})._deletedAt = 1 }))
  assert.deepEqual(kb.query(backlinks), [], 'deleting the target tag must clear tag-path results')

  const y = fixture()
  const live = new MemoryKb(new BlockStore(y.forest))
  const pageChildren = spec(y.root.id, 'pageChildren')
  assert.ok(live.query(pageChildren).some((hit) => hit.blockId === 'x'))
  live.tx((tx) => tx.setProp(y.q.id, '_tags', []))
  assert.ok(!live.query(pageChildren).some((hit) => hit.blockId === 'x'), 'index must remove a page after its tag membership is removed')
  live.tx((tx) => tx.setProp(y.q.id, '_tags', ['t']))
  assert.ok(live.query(pageChildren).some((hit) => hit.blockId === 'x'), 'index must restore page descendants after membership is restored')
})
