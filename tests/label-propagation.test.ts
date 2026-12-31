/**
 * **显示名变更的传播信号**（`RelationDelta.labelTargets` / `labelSources`）。
 *
 * 验收口径：
 *   · 改名/属性/存在性只经事务出口报出「哪些目标名变了」与「哪些已装载源块依赖它」；
 *   · 只沿入向关系边两跳查表（匹配 summaryText 预算），不扫全库、不写模型；
 *   · 正文打字在有主名的块上不算改名；部分工作集只报已装载边；
 *   · 撤销/重做与删除/恢复走同一条出口，手工锚文本由 resolveRef 压过派生名。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { RelationDelta } from '../src/core/model/store.ts'
import { resolveRef, summaryText } from '../src/core/relations/ref.ts'
import { textRuns, type Content } from '../src/core/model/runs.ts'
import type { Block } from '../src/core/model/model.ts'

const mk = (id: string, content: Content, props?: Record<string, unknown>): Block => ({
  id,
  content,
  children: [],
  created: 1,
  modified: 1,
  ...(props ? { props } : {}),
})
const ref = (id: string, to: string, extra: Record<string, unknown> = {}) => ({
  id,
  t: 'ref' as const,
  to,
  label: '死亡笔记',
  ...extra,
})

function scene(): { blocks: Block[]; store: BlockStore; kb: MemoryKb; deltas: RelationDelta[] } {
  const page = mk('page', textRuns('源页描述'), { _aliases: ['死亡笔记'], _lists: ['page', 'tag'] })
  const propDef = mk('def', textRuns('作者'), { _kind: 'ref' })
  const inline = mk('inline', [...textRuns('普通引用 '), ref('r1', 'page')])
  const anchored = mk('anchored', [...textRuns('锁定 '), ref('r2', 'page', { anchor: '手工名' })])
  const tagHost = mk('tagHost', textRuns('带块标签'), { _tags: ['page'] })
  const propHost = mk('propHost', textRuns('属性引用'), { def: 'page' })
  const embedHost = mk('embedHost', [ref('r-embed', 'page')])
  const mirrorHost = mk('mirrorHost', [ref('r3', 'page')])
  const mirrorRef = mk('mirrorRef', [ref('r4', 'mirrorHost')])
  const tooDeep = mk('tooDeep', [ref('r5', 'mirrorRef')])
  const childTag = mk('childTag', textRuns('子标签'), { _aliases: ['子标签'], _lists: ['tag'], _belongsTo: ['page'] })
  const unrelated = mk('unrelated', textRuns('无关块'))
  const blocks = [
    page,
    propDef,
    inline,
    anchored,
    tagHost,
    propHost,
    embedHost,
    mirrorHost,
    mirrorRef,
    tooDeep,
    childTag,
    unrelated,
  ]
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  const deltas: RelationDelta[] = []
  store.subscribe((_source, _ids, _structural, relations) => {
    if (relations) deltas.push(relations)
  })
  return { blocks, store, kb, deltas }
}

test('下级改名、添加和移除归属只通知直接上级，修改有主名块的描述不触发标题更新', () => {
  const { kb, deltas } = scene()
  kb.tx((tx) => tx.setProp('childTag', '_aliases', ['改名']))
  assert.deepEqual(deltas.at(-1)?.labelSources, ['page'])
  kb.tx((tx) => tx.patch('childTag', (b) => { b.content = textRuns('新描述') }))
  assert.equal(deltas.at(-1)?.labelSources, undefined)
  kb.tx((tx) => tx.setProp('childTag', '_belongsTo', ['unrelated']))
  assert.deepEqual(new Set(deltas.at(-1)?.labelSources), new Set(['page', 'unrelated']))
  kb.tx((tx) => tx.patch('childTag', (b) => { delete b.props!._belongsTo }))
  assert.deepEqual(deltas.at(-1)?.labelSources, ['unrelated'])
})

test('改名 ⇒ labelTargets 报目标，labelSources 沿入向边两跳收全依赖源（含镜像链，不含三跳与无关块）', () => {
  const { kb, deltas } = scene()
  kb.tx((tx) => tx.setProp('page', '_aliases', ['死亡笔记1']))
  assert.equal(deltas.length, 1)
  const d = deltas[0]!
  assert.deepEqual(d.labelTargets, ['page'])
  const sources = new Set(d.labelSources)
  for (const id of ['inline', 'anchored', 'tagHost', 'propHost', 'embedHost', 'mirrorHost', 'mirrorRef', 'childTag']) {
    assert.ok(sources.has(id), `${id} 应依赖目标显示名`)
  }
  assert.ok(!sources.has('tooDeep'), '三跳链超出 summaryText 预算，不无谓重画')
  assert.ok(!sources.has('unrelated'), '无关块不进传播集')
  assert.equal(d.reset, false, '普通改名不重置整张关系表')
  assert.equal(sources.has('page'), false, '目标自身不混进依赖源')
})

test('有主名块的正文修改不是改名；无主名块正文修改才算', () => {
  const { kb, deltas } = scene()
  kb.tx((tx) => tx.patch('page', (b) => { b.content = textRuns('改描述') }))
  assert.equal(deltas.at(-1)?.labelTargets, undefined, '别名是显示名，正文描述不进引用名')

  kb.tx((tx) => tx.patch('mirrorHost', (b) => { b.content = [...textRuns('多写一个字'), ref('r9', 'page')] }))
  const d = deltas.at(-1)!
  assert.ok(d.labelTargets?.includes('mirrorHost'), '无主名块的显示名由正文派生')
  assert.ok(d.labelSources?.includes('mirrorRef'), '依赖它显示名的源块跟着报出')
})

test('手工锚文本压过派生名：目标改名后 resolveRef 仍读锚名，派生摘要也保留', () => {
  const { blocks, kb } = scene()
  const find = (id: string) => blocks.find((b) => b.id === id)
  assert.equal(resolveRef(find, { to: 'page', label: '旧', anchor: '手工名' }).label, '手工名')
  kb.tx((tx) => tx.setProp('page', '_aliases', ['死亡笔记1']))
  assert.equal(resolveRef(find, { to: 'page', label: '旧', anchor: '手工名' }).label, '手工名')
  assert.equal(summaryText(blocks.find((b) => b.id === 'anchored')!.content, find), '锁定 手工名')
  assert.equal(summaryText(blocks.find((b) => b.id === 'mirrorRef')!.content, find), '死亡笔记1')
})

test('撤销/重做走同一出口：两次都精确报出目标与依赖源', () => {
  const { store, kb, deltas } = scene()
  const r = kb.tx((tx) => tx.setProp('page', '_aliases', ['死亡笔记1']))
  store.record(r.undo, null, 'other', 1000)
  const first = deltas.at(-1)!
  assert.deepEqual(first.labelTargets, ['page'])
  assert.ok(first.labelSources?.includes('inline'))

  store.undo('me', null)
  const undoDelta = deltas.at(-1)!
  assert.deepEqual(undoDelta.labelTargets, ['page'])
  assert.ok(undoDelta.labelSources?.includes('mirrorRef'))

  store.redo('me', null)
  const redoDelta = deltas.at(-1)!
  assert.deepEqual(redoDelta.labelTargets, ['page'])
  assert.ok(redoDelta.labelSources?.includes('tagHost'))
})

test('删/恢复整棵子树：exist 只在根上发一条，但子树里所有被引用的块都进 labelTargets', () => {
  const child = mk('child', textRuns('子块'))
  const page = mk('root', textRuns('页描述'), { _aliases: ['父页'], _lists: ['page'] })
  page.children = [child]
  const other = mk('other', [ref('o1', 'child')])
  const store = new BlockStore([page, other])
  const kb = new MemoryKb(store)
  const deltas: RelationDelta[] = []
  store.subscribe((_s, _i, _st, rel) => {
    if (rel) deltas.push(rel)
  })
  kb.tx((tx) => tx.remove('root'))
  const del = deltas.at(-1)!
  assert.ok(del.labelTargets?.includes('root'))
  assert.ok(del.labelTargets?.includes('child'), '子块随子树退场也可解析性变化')
  assert.ok(del.labelSources?.includes('other'))

  kb.tx((tx) => tx.restore('root'))
  const restore = deltas.at(-1)!
  assert.ok(restore.labelTargets?.includes('child'))
  assert.ok(restore.labelSources?.includes('other'))
})

test('部分工作集：只按已装载索引的入向边报依赖源，不扫未装载块', () => {
  const page = mk('page', textRuns('源页'), { _aliases: ['死亡笔记'], _lists: ['page'] })
  const loaded = mk('loaded', [ref('r1', 'page')])
  const store = new BlockStore([])
  store.setWorkset([page, loaded], new Set(['page', 'loaded']))
  const kb = new MemoryKb(store)
  const deltas: RelationDelta[] = []
  store.subscribe((_s, _i, _st, rel) => {
    if (rel) deltas.push(rel)
  })
  void store.index
  const rebuildsAfterIndex = store.probe.rebuildCount
  kb.tx((tx) => tx.setProp('page', '_aliases', ['死亡笔记1']))
  const d = deltas.at(-1)!
  assert.deepEqual(d.labelTargets, ['page'])
  assert.deepEqual(d.labelSources, ['loaded'])
  assert.equal(store.probe.rebuildCount, rebuildsAfterIndex, '不因改名重建索引')
})

test('改底部面板的配置不算改名：带着这个标签的行和卡片不跟着重画', () => {
  const { kb, deltas } = scene()
  kb.tx((tx) => tx.setProp('page', '_mounts', [{ kind: 'derived', source: 'refs', id: 'refs', sort: [{ by: 'created', dir: 'asc' }] }]))
  assert.equal(deltas.length, 1)
  assert.equal(deltas[0]!.labelTargets, undefined)
})
