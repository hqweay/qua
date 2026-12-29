import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import type { Run } from '../src/core/model/runs.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { canonicalNode, isQueryNode, runQuery, type QueryNode } from '../src/core/query/query.ts'
import { RELATION_PATHS, type RelationPath } from '../src/core/query/relation-path.ts'
import { treeRowOf, treeNodeOfRow } from '../src/core/query/query-tree.ts'
import { candidateBuildOf } from '../src/core/storage/query-candidates.ts'
import { candidatePlanSql, isCandidatePlan } from '../src/core/storage/library-reads.ts'
import { workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { rebuildDerivedWrites } from '../src/core/storage/derived-rows.ts'
import { openLibraryDb, readContentRows, replaceContentRows, applyRowWrites } from '../src/kernel/library/sqlite.ts'
import { readBlockRows, readBlockTreeRows, readCandidatePage } from '../src/kernel/library/reads.ts'
import { WORKSPACE_VERSION } from '../src/core/storage/shape.ts'
import { Workset } from '../src/core/storage/workset.ts'
import { loadCandidatePage } from '../src/app/boot/query-load.ts'
import type { LibraryClient } from '../src/core/storage/library-client.ts'

const ref = (b: Block, shown?: string): Run => ({ t: 'ref', to: b.id, id: mkBlock().id, ...(shown ? { anchor: shown } : {}) })
const path = (b: Block, p: RelationPath): QueryNode => ({ related: { to: b.id, path: p } })
function fixture() {
  const anime = mkBlock('番剧', { props: { _lists: ['tag'], _aliases: ['番剧'] } })
  const watch = mkBlock('看番记录', { props: { _lists: ['tag'], _aliases: ['看番记录'] } })
  const a = mkBlock('作品甲', { props: { _aliases: ['甲', '别名甲'], _tags: [anime.id] } })
  const b = mkBlock([ref(anime)], { props: { _aliases: ['作品乙'] } })
  const ch = mkBlock('分镜'), grand = mkBlock('镜头小结'), gone = mkBlock('已删除'), hidden = mkBlock('不可见')
  gone.props = { _deletedAt: 1 }; gone.children.push(hidden); ch.children.push(grand); a.children.push(ch,gone)
  const diary = mkBlock('日志')
  const one = mkBlock([{ t: 'text', v: '看完甲' }, ref(a, '别名甲'), ref(a)], { props: { _tags: [watch.id] } })
  const two = mkBlock([{ t: 'text', v: '看完乙' }, ref(b)], { props: { _tags: [watch.id] } })
  const both = mkBlock([ref(a), ref(b)], { props: { _tags: [watch.id] } })
  const noTag = mkBlock([ref(a)]), unrelated = mkBlock('同名甲但不引用', { props: { _tags: [watch.id] } })
  const review = mkBlock('第5话笔记'), detail = mkBlock('第5话细节'), fromChild = mkBlock([ref(grand)])
  review.children.push(detail); one.children.push(review)
  // Root reappears by a cycle. A self-edge on an intermediate must not create another result.
  anime.content = [...anime.content,ref(b)]; b.content = [...b.content,ref(b)]
  diary.children.push(one,two,both,noTag,unrelated,fromChild)
  const blocks = [anime,watch,a,b,diary]
  return { blocks, anime, watch, a, b, ch, grand, diary, one, two, both, noTag, unrelated, review, detail, fromChild }
}
const ordered = (ids: Iterable<string>) => [...ids].sort()
test('path presets roundtrip; legacy ref shape and default remain unchanged', () => {
  const { anime } = fixture()
  for (const k of Object.keys(RELATION_PATHS) as RelationPath[]) {
    const rule = path(anime,k)
    assert.ok(isQueryNode(rule))
    assert.deepEqual(canonicalNode(rule),rule)
    assert.deepEqual(treeNodeOfRow(treeRowOf(rule)!),rule)
  }
  assert.equal(treeNodeOfRow({kind:'ref',target:'',path:'children'}),null)
  assert.equal(isQueryNode({ref:{path:'secondBacklinks'}}),false)
  assert.equal(isQueryNode({ref:{to:anime.id,path:'noop'}}),false)
  assert.equal(isQueryNode({ref:{to:anime.id,path:'children',kind:'inline'}}),false)
  assert.deepEqual(canonicalNode({ref:anime.id}),{ref:anime.id})
})
test('forest, incremental index, SQL and cold partial windows agree on endpoint rows', async () => {
  const x = fixture(), full = new MemoryKb(new BlockStore(x.blocks)), opened = openLibraryDb(':memory:')
  const db = opened.db!
  assert.ok(db)
  try {
    replaceContentRows(db,workspaceToRowWrites({ version: WORKSPACE_VERSION, savedAt: 1, activeId: x.anime.id, blocks: x.blocks }))
    applyRowWrites(db,rebuildDerivedWrites(readContentRows(db)))
    const cases: [QueryNode, Block[]][] = [
      [{ref:x.a.id},[x.one,x.both,x.noTag]],
      [path(x.a,'children'),[x.ch]], [path(x.a,'descendants'),[x.ch,x.grand]],
      [path(x.anime,'secondBacklinks'),[x.two,x.both]], [path(x.anime,'memberBacklinks'),[x.one,x.both,x.noTag]],
      [path(x.anime,'relatedBacklinks'),[x.one,x.two,x.both,x.noTag]],
      [path(x.a,'backlinkContents'),[x.review,x.detail]], [path(x.a,'descendantBacklinks'),[x.fromChild]],
      [{all:[path(x.anime,'relatedBacklinks'),{tag:x.watch.id}]},[x.one,x.two,x.both]],
      [{all:[path(x.anime,'relatedBacklinks'),{tag:x.watch.id},{text:'看完甲'}]},[x.one]],
      [{all:[{tag:x.watch.id},{not:path(x.anime,'relatedBacklinks')}]},[x.unrelated]],
      [{any:[path(x.a,'children'),path(x.a,'backlinkContents')]},[x.ch,x.review,x.detail]],
    ]
    const client = {
      blocks: async (ids: string[]) => ({status:'ok',value:readBlockRows(db,ids)}),
      tree: async (ids: string[], children: boolean) => ({status:'ok',value:readBlockTreeRows(db,ids,children)}),
      candidates: async (plan: ReturnType<typeof candidateBuildOf>['plan'], p: {after:string|null;limit:number}) =>
        ({status:'ok',value:readCandidatePage(db,plan,p)}),
    } as unknown as LibraryClient
    for (const [where,blocks] of cases) {
      const spec = {where}, want = ordered(blocks.map((b) => b.id)), hint = JSON.stringify(where)
      assert.deepEqual(ordered(runQuery(spec,{blocks:x.blocks}).map((h) => h.blockId)),want,hint+' forest')
      assert.deepEqual(ordered(full.query(spec).map((h) => h.blockId)),want,hint+' index')
      const plan = candidateBuildOf(spec,undefined,[],{}).plan
      assert.ok(isCandidatePlan(plan))
      const sql = candidatePlanSql(plan,{derived:true})
      const got = new Set(db.prepare(sql.sql).all(...sql.params).map((r) => String(r.id)))
      for (const id of want) assert.ok(got.has(id),hint+' SQL dropped '+id)
      const store = new BlockStore([]); store.setWorkset([],new Set())
      const workset = new Workset(store), kb = new MemoryKb(store), seen = new Set<string>()
      let after: string|null = null
      do {
        const step = await loadCandidatePage({client,workset,store},spec,{},undefined,after,false,1)
        for (const id of step.ids) {
          const b = store.find(id)
          if (b && kb.matchesSpec(spec,b)) seen.add(id)
        }
        after = step.next
      } while (after !== null)
      assert.deepEqual(ordered(seen),want,hint+' cold pages of one')
    }
  } finally { db.close() }
})
test('1200 terminal records via a shared topic return once even under duplicate links', () => {
  const tag = mkBlock('topic'), a = mkBlock([ref(tag)]), b = mkBlock([ref(tag)])
  const logs = Array.from({length:1200}, () => mkBlock([ref(a),ref(b)]))
  const kb = new MemoryKb(new BlockStore([tag,a,b,...logs]))
  const result = kb.query({where:path(tag,'secondBacklinks')})
  assert.deepEqual(ordered(result.map((r)=>r.blockId)),ordered(logs.map((r)=>r.id)))
})
