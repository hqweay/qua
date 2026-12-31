import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDerivedRowStream } from '../src/app/boot/derived-stream.ts'
import {
  BlockStore, DerivedRowWindow, isQueryNode, journalDateLabel, journalId, mkBlock, mkPropDef, refCandidates,
  refFilterLabel, runQuery, slicedSpec, toggleRefFilter, withRefFilter,
  type Block, type QueryNode, type QuerySpec, type RefFilter, type RefRun,
} from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { Workset } from '../src/core/storage/workset.ts'

const ref = (to: string, id = to, flavor?: 'tag' | 'obj'): RefRun => ({ t: 'ref', id, to, flavor })
const block = (id: string, ...args: Parameters<typeof mkBlock>): Block => ({ ...mkBlock(...args), id })
const ids = (hits: readonly { blockId: string }[]): string[] => hits.map((h) => h.blockId)

test('单个引用只占一列，同列再点移除，换列和重置都不改原条件', () => {
  const base: QueryNode = { any: [{ text: 'one' }, { not: { tag: 'two' } }] }
  const old = structuredClone(base)
  const empty: RefFilter = new Map()
  const included = toggleRefFilter(empty, 'A', 'include')
  const excluded = toggleRefFilter(included, 'A', 'exclude')
  assert.deepEqual([...included], [['A', 'include']])
  assert.deepEqual([...excluded], [['A', 'exclude']])
  assert.deepEqual(toggleRefFilter(excluded, 'A', 'include'), included)
  for (const filter of [empty, toggleRefFilter(included, 'A', 'include'), toggleRefFilter(excluded, 'A', 'exclude')]) {
    assert.equal(withRefFilter(base, filter), base)
    assert.equal(withRefFilter(undefined, filter), null)
  }
  assert.ok(isQueryNode(withRefFilter(base, excluded)))
  assert.deepEqual(base, old)
})

test('同一记录的多处引用、标签和属性指向同一 ID 仅计一次，候选数与实际查询一致', () => {
  const a = block('A', '', { props: { _aliases: ['project/Alpha', 'first'], _lists: ['tag'] } })
  const b = block('B', '', { props: { _aliases: ['other/Alpha'] } })
  const blocks = [
    a, b, block('book', 'Source'), block('parent', 'Parent'), mkPropDef('link', 'ref', {}, 'link'),
    block('mixed', [ref('A', 'a1'), ref('A', 'a2'), ref('A', 'a3', 'tag'), ref('B')],
      { props: { _tags: ['A'], link: 'A', _belongsTo: ['parent'] } }),
    block('tag', '', { props: { _tags: ['A', 'missing'] } }),
    block('mention', [ref('A', 'tag1', 'tag')]),
    block('property', '', { props: { link: 'B' } }),
    block('excerpt', '', { props: { _cite: { block: 'book', locator: { kind: 'epub', cfi: 'epubcfi(/6/2)' } } } }),
    block('note', '', { props: { _annotates: [{ block: 'parent', anno: 'anno' }] } }),
  ]
  const kb = new MemoryKb(new BlockStore(blocks))
  const result = refCandidates([...blocks.map((r) => r.id), 'mixed'], kb)
  assert.deepEqual(result.map(({ id, count }) => [id, count]), [['A', 3], ['B', 2], ['book', 1]])
  assert.deepEqual(result[0]!.names, ['project/Alpha', 'first'])
  assert.equal(refFilterLabel('A', kb), 'Alpha')
  assert.equal(result[0]!.label, result[1]!.label)
  for (const { id, count } of result) {
    const where = withRefFilter(null, new Map([[id, 'include']]))!
    const hits = kb.query({ where })
    assert.equal(hits.length, count)
    assert.deepEqual(hits, runQuery({ where }, { blocks }))
  }
})

test('未创建的日期仍可筛选，悬空目标不泄漏旧名', () => {
  const date = '2031-01-02'
  const id = journalId(date)
  const source = block('source', [{ ...ref(id), date }, { ...ref('gone'), label: 'old' }])
  const kb = new MemoryKb(new BlockStore([source]))
  assert.deepEqual(refCandidates([source.id], kb), [{ id, label: journalDateLabel(date), names: [date], count: 1 }])
  assert.equal(refFilterLabel(id, kb), journalDateLabel(date))
  assert.notEqual(refFilterLabel('gone', kb), 'old')
  assert.deepEqual(ids(kb.query({ where: withRefFilter(null, new Map([[id, 'include']]))! })), [source.id])
})

test('软删目标、隐藏子块和缺席引用不触发对任何无关块的遍历', () => {
  const gone = block('gone', 'Gone', { props: { _deletedAt: 1 } })
  gone.children = [block('hidden', 'Hidden')]
  const source = block('src', [ref('gone'), ref('hidden'), ref('missing')])
  const unrelated = Array.from({ length: 20 }, (_, n) => block('other' + n))
  const kb = new MemoryKb(new BlockStore([source, ...unrelated, gone]))
  assert.ok(kb.isLoaded('gone') && kb.isLoaded('hidden'))
  let reads = 0
  for (const other of unrelated) {
    const id = other.id
    Object.defineProperty(other, 'id', { get: () => { reads++; return id } })
  }
  assert.deepEqual(refCandidates([source.id], kb), [])
  for (const id of ['gone', 'hidden', 'missing']) refFilterLabel(id, kb)
  assert.equal(reads, 0)
})

test('工作集只补引用目标、尚未加载它的父块时，候选仍可解析', () => {
  const store = new BlockStore([])
  const ws = new Workset(store)
  const kb = new MemoryKb(store)
  const row = { created: 1, modified: 1, ord: null }
  ws.loadBlocks({
    blocks: [
      { ...row, id: 'src', parent: null, content: JSON.stringify([ref('target')]) },
      { ...row, id: 'target', parent: 'unloaded', content: '[]' },
    ],
    aliases: [{ block: 'target', name: 'Target', pos: 0 }], lists: [], props: [], meta: {},
  })
  assert.ok(kb.partial && !kb.isLoaded('unloaded'))
  assert.deepEqual(refCandidates(['src'], kb), [{ id: 'target', label: 'Target', names: ['Target'], count: 1 }])
})

test('包含取交集，排除任一即去掉，叠加现有筛选后再排序与截断', () => {
  const blocks = [
    ...['A', 'B', 'C', 'D'].map((id) => block(id, id)),
    block('onlyA', [ref('A')], { created: 6 }),
    block('skip', [ref('A'), ref('B')], { created: 5 }),
    block('AC', [ref('A'), ref('B'), ref('C')], { created: 4 }),
    block('AD', [ref('A'), ref('B')], { created: 3, props: { _tags: ['D'] } }),
    block('AB', [ref('A')], { created: 2, props: { _tags: ['B'] } }),
    block('older', [ref('A'), ref('B')], { created: 1 }),
  ]
  const kb = new MemoryKb(new BlockStore(blocks))
  const base: QuerySpec = { where: { ref: 'A' }, sort: [{ by: 'created', dir: 'desc' }], limit: 1 }
  const slice = { not: { is: 'skip' } }
  const selected: RefFilter = new Map([['A', 'include'], ['B', 'include'], ['C', 'exclude'], ['D', 'exclude']])
  const filtered = slicedSpec(base, withRefFilter(slice, selected))
  assert.deepEqual(ids(kb.query(filtered)), ['AB'])
  assert.deepEqual(ids(kb.query({ where: filtered.where })), ['AB', 'older'])
  assert.deepEqual(ids(kb.query(slicedSpec(base, withRefFilter(slice, new Map())))), ['onlyA'])
})

test('反链的后页与嵌套记录也贡献候选，选中后重算交集，宿主不列入候选', async () => {
  const host = block('host', 'Host')
  const first = block('first', [ref('host'), ref('A')], { created: 3 })
  first.children = [block('nested', [ref('host'), ref('A'), ref('B')], { created: 2 })]
  const last = block('last', [ref('host'), ref('C')], { created: 1 })
  const store = new BlockStore([host, first, last, block('A', 'A'), block('B', 'B'), block('C', 'C')])
  const kb = new MemoryKb(store)
  const candidates = async (filter: RefFilter) => {
    const where = withRefFilter(null, filter)
    const stream = createDerivedRowStream({ client: null, workset: null, store, kb }, host, 'refs', {
      lens: where ? { filter: where } : {},
    })
    const win = new DerivedRowWindow(stream, 1)
    try {
      let snapshot = await win.open()
      while (snapshot.next !== null) snapshot = await win.more()
      const result = refCandidates(snapshot.rows.map((row) => row.block.id), kb, host.id)
      return result.map(({ id, count }) => [id, count])
    } finally {
      win.dispose()
    }
  }
  assert.deepEqual(await candidates(new Map()), [['A', 2], ['B', 1], ['C', 1]])
  assert.deepEqual(await candidates(new Map([['B', 'include']])), [['A', 1], ['B', 1]])
  assert.deepEqual(await candidates(new Map([['A', 'exclude']])), [['C', 1]])
})
