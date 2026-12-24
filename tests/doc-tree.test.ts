/**
 * 资料库目录的纯判据：手动入口、自动收录、收录失效、多处放、并发成环，以及「入口不是内容」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DOC_TREE_BLOCK_ID,
  addDocTreeEntry,
  autoEntryId,
  buildDocTree,
  docTreeEntriesOf,
  docTreePath,
  docTreeRefusal,
  isDocTreeValue,
  moveDocTreeEntry,
  pinDocTreeEntry,
  removeDocTreeEntry,
  setDocTreeRule,
  walkDocTree,
  type DocTree,
  type DocTreeEntry,
} from '../src/core/doctree/doc-tree.ts'
import { zipEntries } from '../src/core/infra/zip.ts'
import { docTreeZip } from '../src/core/doctree/export.ts'
import { writeDocTreeInTx } from '../src/core/doctree/write.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { ASSET_TYPE } from '../src/core/model/types.ts'
import { mkPageBlock } from '../src/core/identity/pages.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'
import { applyRecordElemCells, expandRecordSetProp, type CellVersion } from '../src/core/sync/cells.ts'

const block = (id: string, lists: string[], tags: string[] = []): Block => ({
  ...mkBlock(id),
  id,
  props: { ...(lists.length > 0 ? { _lists: lists, _aliases: [id] } : {}), ...(tags.length > 0 ? { _tags: tags } : {}) },
})

/** 库：番剧是标签；渔港来信（页）、星海列车（标签）打了番剧，一个普通块也打了 */
function lib() {
  const list = [
    block('番剧', ['tag']), block('本子', ['page']), block('作品目录', ['page']), block('长评', ['page']), block('散布', ['page']), block('项目', ['page']),
    block('渔港来信', ['page'], ['番剧']), block('星海列车', ['tag'], ['番剧']), block('普通块', [], ['番剧']),
  ]
  const map = new Map(list.map((b) => [b.id, b]))
  const env = { get: (id: string) => map.get(id), targets: () => [...map.values()].filter((b) => Array.isArray(b.props?._lists)) }
  return { map, build: (e: readonly DocTreeEntry[]) => buildDocTree(e, env) }
}
const show = (t: DocTree): string[] => {
  const out: string[] = []
  walkDocTree(t.roots, (n) => void out.push(`${'-'.repeat(n.depth)}${n.ref}${n.origin === 'manual' ? '' : `(${n.origin})`}`))
  return out
}
const base: DocTreeEntry[] = [
  { id: 'nb', ref: '本子', parent: '', ord: 'aA' },
  { id: 'works', ref: '作品目录', parent: 'nb', ord: 'aB' },
]

test('自动收录：只列页面和标签，普通块打了标签也不上树', () => {
  const { build } = lib()
  const t = build(setDocTreeRule(base, build(base), 'works', '番剧'))
  assert.deepEqual(show(t), ['本子', '-作品目录', '--渔港来信(auto)', '--星海列车(auto)'])
  assert.equal(t.byId.get('works')!.rule!.count, 2)
})

test('在自动来的行下面建子页：那一行才落成记录，两台设备算出同一个 id', () => {
  const { build } = lib()
  const rule = setDocTreeRule(base, build(base), 'works', '番剧')
  const at = build(rule).byRef.get('渔港来信')![0]!
  assert.equal(at.virtual, true)
  const next = addDocTreeEntry(rule, build(rule), { id: 'essay', ref: '长评' }, { parent: at.id })
  assert.equal(next.find((e) => e.ref === '渔港来信')!.id, autoEntryId('works', '渔港来信'))
  assert.deepEqual(show(build(next)), ['本子', '-作品目录', '--渔港来信(auto)', '---长评', '--星海列车(auto)'])
})

test('摘掉标签：有手建内容的原位保留并标失效，没有的退场；重新打上恢复成同一行', () => {
  const { map, build } = lib()
  const rule = setDocTreeRule(base, build(base), 'works', '番剧')
  const next = addDocTreeEntry(rule, build(rule), { id: 'essay', ref: '长评' }, { parent: autoEntryId('works', '渔港来信') })
  const tags = map.get('渔港来信')!.props!._tags
  delete map.get('渔港来信')!.props!._tags
  delete map.get('星海列车')!.props!._tags
  const t = build(next)
  assert.deepEqual(show(t), ['本子', '-作品目录', '--渔港来信(kept)', '---长评'])
  assert.equal(t.byId.get('works')!.rule!.count, 0, '保留的那一行不算命中')
  map.get('渔港来信')!.props!._tags = tags
  assert.deepEqual(show(build(next)), ['本子', '-作品目录', '--渔港来信(auto)', '---长评'])
  delete map.get('渔港来信')!.props!._tags
  assert.deepEqual(show(build(pinDocTreeEntry(next, autoEntryId('works', '渔港来信')))), ['本子', '-作品目录', '--渔港来信', '---长评'])
})

test('来源标签没了：规则说「不可用」，不退成全库匹配', () => {
  const { map, build } = lib()
  const rule = setDocTreeRule(base, build(base), 'works', '番剧')
  map.delete('番剧')
  const t = build(rule)
  assert.deepEqual(show(t), ['本子', '-作品目录'])
  assert.equal(t.byId.get('works')!.rule!.gone, true)
})

test('手动放过又命中标签：同一层只占一行', () => {
  const { build } = lib()
  const rule = setDocTreeRule(base, build(base), 'works', '番剧')
  const next = addDocTreeEntry(rule, build(rule), { id: 'x', ref: '渔港来信' }, { parent: 'works' })
  assert.deepEqual(show(build(next)), ['本子', '-作品目录', '--渔港来信', '--星海列车(auto)'])
})

test('同一页放两处：下级各管各的，移出一处不影响另一处', () => {
  const { build } = lib()
  const e: DocTreeEntry[] = [...base, { id: 's1', ref: '散布', parent: 'nb', ord: 'a1' }, { id: 's2', ref: '散布', parent: 'works', ord: 'a2' }, { id: 'c', ref: '长评', parent: 's1', ord: 'ac' }]
  const t = build(e)
  assert.equal(t.byRef.get('散布')!.length, 2)
  assert.deepEqual(show(t), ['本子', '-散布', '--长评', '-作品目录', '--散布'])
  assert.deepEqual(show(build(removeDocTreeEntry(e, 's1'))), ['本子', '-作品目录', '--散布'])
})

test('放不进自己的下级；同一层已经有了就说出是哪一行', () => {
  const { build } = lib()
  const t = build(base)
  assert.deepEqual(docTreeRefusal(t, '本子', 'works', 'nb'), { reason: 'cycle' })
  assert.deepEqual(docTreeRefusal(t, '本子', 'works'), { reason: 'cycle' })
  assert.deepEqual(docTreeRefusal(t, '作品目录', 'nb'), { reason: 'duplicate', at: 'works' })
  assert.equal(docTreeRefusal(t, '散布', 'nb'), null)
})

test('挪动：同级前后、换上级，下级跟着走', () => {
  const { build } = lib()
  const e: DocTreeEntry[] = [...base, { id: 'p', ref: '项目', parent: 'nb', ord: 'ap' }, { id: 's', ref: '散布', parent: 'p', ord: 'as' }]
  assert.deepEqual(show(build(moveDocTreeEntry(e, build(e), 'p', { parent: 'nb', near: { id: 'works', place: 'before' } }))), ['本子', '-项目', '--散布', '-作品目录'])
  assert.deepEqual(show(build(moveDocTreeEntry(e, build(e), 'p', { parent: 'works' }))), ['本子', '-作品目录', '--项目', '---散布'])
})

test('两台设备同时互相拖进对方：合并后不成环，两行都还找得到，两边结果一样', () => {
  const { build } = lib()
  const start: DocTreeEntry[] = [...base, { id: 'a', ref: '项目', parent: 'nb', ord: 'aa' }, { id: 'b', ref: '散布', parent: 'nb', ord: 'ab' }, { id: 'c', ref: '长评', parent: 'a', ord: 'ac' }]
  const left = moveDocTreeEntry(start, build(start), 'a', { parent: 'b' })
  const right = moveDocTreeEntry(start, build(start), 'b', { parent: 'a' })
  // 每一格按时刻定胜负：晚写的赢
  const v = (wall: number, dev: string): CellVersion => ({ hlc: { wall, counter: 0, dev }, seq: 1 })
  const fromLeft = expandRecordSetProp(DOC_TREE_BLOCK_ID, '_docTree', start, left, v(1, 'l'))
  const fromRight = expandRecordSetProp(DOC_TREE_BLOCK_ID, '_docTree', start, right, v(2, 'r'))
  assert.deepEqual([fromLeft.length, fromRight.length], [1, 1], '挪一行只该动一条')
  const one = applyRecordElemCells('_docTree', left, fromRight) as DocTreeEntry[]
  const two = applyRecordElemCells('_docTree', right, fromLeft) as DocTreeEntry[]
  for (const merged of [one, two]) {
    const t = build(merged)
    assert.equal(t.byRef.get('项目')?.length, 1)
    assert.equal(t.byRef.get('散布')?.length, 1)
    assert.equal(t.byRef.get('长评')?.length, 1)
  }
  assert.deepEqual(show(build(one)).sort(), show(build(two)).sort())
})

test('两台设备各加一行：互不覆盖；一端删了上级，另一端新加的提到第一层', () => {
  const { build } = lib()
  const v: CellVersion = { hlc: { wall: 1, counter: 0, dev: 'r' }, seq: 1 }
  const mine = addDocTreeEntry(base, build(base), { id: 'm', ref: '散布' }, { parent: 'works' })
  const theirs = addDocTreeEntry(base, build(base), { id: 't', ref: '项目' }, { parent: 'nb' })
  const merged = applyRecordElemCells('_docTree', mine, expandRecordSetProp(DOC_TREE_BLOCK_ID, '_docTree', base, theirs, v)) as DocTreeEntry[]
  assert.deepEqual(show(build(merged)), ['本子', '-作品目录', '--散布', '-项目'])
  const removed = expandRecordSetProp(DOC_TREE_BLOCK_ID, '_docTree', base, removeDocTreeEntry(base, 'works'), v)
  assert.deepEqual(show(build(applyRecordElemCells('_docTree', mine, removed) as DocTreeEntry[])), ['散布', '本子'])
})

test('自己收录自己不会无限展开', () => {
  const { map, build } = lib()
  map.get('作品目录')!.props!._tags = ['番剧']
  assert.deepEqual(show(build(setDocTreeRule(base, build(base), 'works', '番剧'))), ['本子', '-作品目录', '--渔港来信(auto)', '--星海列车(auto)'])
})

test('页面进回收站：没有下级的入口不露面，有下级的留着；恢复后原样回来', () => {
  const { map, build } = lib()
  const e: DocTreeEntry[] = [...base, { id: 's', ref: '散布', parent: 'nb', ord: 'as' }, { id: 'c', ref: '长评', parent: 'works', ord: 'ac' }]
  const gone = [map.get('散布')!, map.get('作品目录')!]
  for (const b of gone) map.delete(b.id)
  assert.deepEqual(show(build(e)), ['本子', '-作品目录(missing)', '--长评'])
  for (const b of gone) map.set(b.id, b)
  assert.deepEqual(show(build(e)), ['本子', '-作品目录', '--长评', '-散布'])
})

test('坏记录只丢自己；写侧拒绝重复 id', () => {
  assert.equal(systemPropViolation('_docTree', base), null)
  assert.ok(systemPropViolation('_docTree', [base[0], base[0]]) !== null)
  assert.equal(isDocTreeValue([{ id: 'x' }]), false)
  assert.deepEqual(docTreeEntriesOf({ ...mkBlock(''), props: { _docTree: [{ id: 'x' }, base[0]] } }), [base[0]])
})

test('入口不是内容：放进树不产生反链、不进页清单、不进查询，移空之后表也不留壳', () => {
  const page = mkPageBlock('散布')
  const store = new BlockStore([page])
  const kb = new MemoryKb(store)
  const before = kb.pages().length
  const w = kb.tx((tx) => writeDocTreeInTx(kb, tx, () => [{ id: 'nb', ref: page.id, parent: '', ord: 'a0' }]))
  assert.equal(docTreeEntriesOf(kb.get(DOC_TREE_BLOCK_ID)).length, 1)
  assert.equal(kb.backlinksOf(page.id).length, 0)
  assert.equal(kb.relationsTo(page.id).length, 0)
  assert.equal(kb.pages().length, before)
  assert.equal(kb.trash().length, 0)
  assert.equal(kb.query({ where: { all: [] } }).filter((h) => h.blockId === DOC_TREE_BLOCK_ID).length, 0, '查询不该命中目录表')
  assert.ok(w.ops.length > 0)
  kb.tx((tx) => writeDocTreeInTx(kb, tx, () => []))
  assert.equal(kb.get(DOC_TREE_BLOCK_ID)?.props?._docTree, undefined)
})

test('一万个入口：建树不拖慢界面', () => {
  const map = new Map<string, Block>()
  const e: DocTreeEntry[] = []
  for (let i = 0; i < 10_000; i++) {
    map.set(`p${i}`, block(`p${i}`, ['page']))
    e.push({ id: `e${i}`, ref: `p${i}`, parent: i < 10 ? '' : `e${Math.floor(i / 10)}`, ord: `a${String(i).padStart(5, '0')}` })
  }
  const env = { get: (id: string) => map.get(id), targets: () => [...map.values()] }
  buildDocTree(e, env)
  const t0 = performance.now()
  const t = buildDocTree(e, env)
  const ms = performance.now() - t0
  assert.equal(t.byId.size, 10_000)
  assert.ok(ms < 200, `建一次用了 ${ms.toFixed(0)}ms`)
  assert.equal(docTreePath(t.byId.get('e9999')!).length, 3)
})

test('导出保留层级、多处入口和特殊标题，正文和库内附件各一份，缺失附件报错', async () => {
  const { build, map } = lib()
  const hash = 'b'.repeat(64)
  const book = map.get('作品目录')!
  book.children = [
    mkBlock('记录', { props: { _type: ASSET_TYPE, _asset: hash } }),
    mkBlock([{ t: 'asset', asset: hash, label: '附图' }]),
  ]
  const { roots } = build([...base, { id: 'other', ref: '作品目录', parent: '', ord: 'aC' }])
  const bytes = Uint8Array.of(1, 2, 3)
  const deps = {
    loadPages: async (ids: readonly string[]) => ids.map(id => map.get(id)!),
    assetView: () => ({ state: 'ready' as const, url: 'blob:asset', mime: 'image/png' }),
    readAsset: async () => bytes,
  }
  const label = () => '../x](/a)'
  const archive = zipEntries(await docTreeZip(roots, label, deps))
  assert.deepEqual([...archive.keys()], ['index.md', 'pages/1.md', 'pages/2.md', `assets/${hash}.png`])
  const text = (path: string) => new TextDecoder().decode(archive.get(path)!.data)
  assert.equal(text('index.md').split('(pages/2.md)').length, 3)
  assert.match(text('index.md'), /\n  - /)
  assert.ok(text('index.md').includes('x\\](/a)'))
  assert.equal(text('pages/2.md').split(`../assets/${hash}.png`).length, 3)
  assert.deepEqual(archive.get(`assets/${hash}.png`)!.data, bytes)
  await assert.rejects(docTreeZip(roots, label, { ...deps, assetView: () => ({ state: 'missing' }) }), /asset unavailable/)
  await assert.rejects(docTreeZip(roots, label, { ...deps, loadPages: async () => [] }), /incomplete collection/)
})
