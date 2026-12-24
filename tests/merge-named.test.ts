/** 页／标签合并：A 并进 B 之后，名字、内容、指针都归 B，撤销一次全回。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block } from '../src/core/index.ts'
import { mkPageBlock } from '../src/core/identity/pages.ts'
import { mkTagBlock, tagIdsOf } from '../src/core/identity/tags.ts'
import { findByAlias } from '../src/core/identity/alias.ts'
import { aliasesOf, listsOf, liveChildren, isDeleted } from '../src/core/model/model.ts'
import { applyNameMerge, mergeRefusal, planMergeInto } from '../src/core/identity/merge.ts'
import { parentIdsOf } from '../src/core/relations/hierarchy.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { plainText } from '../src/core/model/runs.ts'
import { walkForest } from '../src/core/model/walk.ts'

const ref = (to: string, flavor?: 'tag') => ({ id: `r${Math.random()}`, t: 'ref' as const, to, label: '', ...(flavor ? { flavor } : {}) })
const run = (forest: Block[], a: Block, b: Block) => {
  const kb = new MemoryKb(new BlockStore(forest))
  const plan = planMergeInto(a, b, kb.roots())
  const r = kb.tx((tx) => applyNameMerge(plan, tx))
  return { kb, plan, undo: r.undo }
}
const leftover = (kb: MemoryKb, id: string): string[] => {
  const out: string[] = []
  walkForest(kb.roots(), (b) => { if (JSON.stringify([b.content, b.props]).includes(id)) out.push(plainText(b.content)) })
  return out
}

test('页并进页：两个名字都找到 B，内容接在后面，引用全部改指', () => {
  const a = mkPageBlock('甲'); const b = mkPageBlock('乙')
  a.children = [mkBlock(''), mkBlock('甲的第一行'), mkBlock(''), mkBlock('甲的第二行'), mkBlock('')]
  b.children = [mkBlock('乙的内容')]
  const src = mkBlock([ref(a.id), { id: 'x', t: 'text', v: ' 和 ' }, ref(a.id)])
  const embed = mkBlock(''); embed.props = { _type: 'embed', _embed: { block: a.id, view: '' } }
  const query = mkBlock('查'); query.props = { _query: { where: { all: [{ ref: a.id }, { up: { tag: { id: a.id, desc: true } } }] } } }
  const { kb, plan } = run([a, b, src, embed, query], a, b)
  assert.equal(plan.refs, 5)
  assert.deepEqual(liveChildren(b).map((x) => plainText(x.content)), ['乙的内容', '甲的第一行', '', '甲的第二行'])
  assert.deepEqual(aliasesOf(b), ['乙', '甲'])
  assert.equal(findByAlias(kb.roots(), '甲')?.id, b.id)
  assert.equal(findByAlias(kb.roots(), '乙')?.id, b.id)
  assert.deepEqual(leftover(kb, a.id), [], '库里不该再有任何地方写着 A 的 id')
  assert.ok(isDeleted(a))
})

test('标签并进页：成员改打 B，去重；B 变成既是页又是标签；B 自己打着 A 也不会变成自己打自己', () => {
  const a = mkTagBlock('ai'); const b = mkPageBlock('人工智能')
  b.props = { ...b.props, _tags: [a.id] }
  const m1 = mkBlock('一'); m1.props = { _tags: [a.id] }
  const m2 = mkBlock('二'); m2.props = { _tags: [a.id, b.id] }
  const mention = mkBlock([ref(a.id, 'tag')])
  const { kb } = run([a, b, m1, m2, mention], a, b)
  assert.deepEqual([tagIdsOf(m1), tagIdsOf(m2), tagIdsOf(b)], [[b.id], [b.id], []])
  assert.deepEqual([...listsOf(b)].sort(), ['page', 'tag'])
  assert.deepEqual(leftover(kb, a.id), [])
})

test('归属不成环：A 与 B 之间隔着一层时，放掉会绕回来的那条上级', () => {
  const a = mkTagBlock('A'); const mid = mkTagBlock('中'); const b = mkTagBlock('B'); const top = mkTagBlock('顶')
  // B 归在「中」下，「中」归在 A 下，A 归在「顶」下
  b.props = { ...b.props, _belongsTo: [mid.id] }
  mid.props = { ...mid.props, _belongsTo: [a.id] }
  a.props = { ...a.props, _belongsTo: [top.id] }
  run([a, mid, b, top], a, b)
  assert.deepEqual(parentIdsOf(b), [top.id])
  assert.deepEqual(parentIdsOf(mid), [b.id])
})

test('字段值：B 没填的接过来，两边都填了留 B 的并如实计数', () => {
  const a = mkPageBlock('甲'); const b = mkPageBlock('乙')
  a.props = { ...a.props, p1: '甲值', p2: 'x', _icon: 'lucide:star', _fieldDefs: ['p1', 'p2'] }
  b.props = { ...b.props, p2: 'y', _fieldDefs: ['p2'] }
  const { plan } = run([a, b], a, b)
  assert.equal(plan.kept, 1)
  assert.deepEqual([b.props!.p1, b.props!.p2, b.props!._icon, b.props!._fieldDefs], ['甲值', 'y', 'lucide:star', ['p2', 'p1']])
})

test('B 只有一个空行 ⇒ 让给合并进来的内容；A 是空页 ⇒ B 一行不动', () => {
  const a = mkPageBlock('甲'); const b = mkPageBlock('乙')
  a.children = [mkBlock('有字')]; b.children = [mkBlock('')]
  run([a, b], a, b)
  assert.deepEqual(liveChildren(b).map((x) => plainText(x.content)), ['有字'])
  const c = mkPageBlock('丙'); const d = mkPageBlock('丁')
  c.children = [mkBlock('')]; d.children = [mkBlock('')]
  run([c, d], c, d)
  assert.equal(liveChildren(d).length, 1)
})

test('不能合并的几种：自己、没名字的块、带正文身体的、B 住在 A 里面', () => {
  const a = mkPageBlock('甲'); const b = mkPageBlock('乙'); const plain = mkBlock('普通')
  const q = mkPageBlock('查询页'); q.props = { ...q.props, _query: { where: { text: 'x' } } }
  assert.equal(mergeRefusal(a, a, []), 'self')
  assert.equal(mergeRefusal(plain, b, []), 'not-named')
  assert.equal(mergeRefusal(q, b, []), 'has-body')
  assert.equal(mergeRefusal(a, b, [a, b]), 'inside')
  assert.equal(mergeRefusal(a, b, [b]), null)
})
