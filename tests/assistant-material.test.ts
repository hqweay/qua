import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkTagBlock, TAGS_PROP } from '../src/core/identity/tags.ts'
import {
  addAssistantMaterials, parseAssistantAdd, pruneAssistantMaterials, removeAssistantMaterial, ASSISTANT_ADD_EVENT,
  type AssistantMaterialInput,
} from '../src/core/ai/assistant-material.ts'
import { forwardAssistantAdd } from '../src/ui/overlay/ai-batch.ts'

function withTag(block: Block, tag: Block): Block {
  block.props = { ...(block.props ?? {}), [TAGS_PROP]: [tag.id] }
  return block
}

function fixture() {
  const tag = mkTagBlock('镜头')
  const a = mkBlock('第一个镜头')
  const b = mkBlock('第二个镜头')
  const c = mkBlock('未标记镜头')
  withTag(a, tag)
  withTag(b, tag)
  const page = mkBlock('拍摄页')
  const p1 = mkBlock('页内正文一')
  const p2 = mkBlock('页内正文二')
  const empty = mkBlock('')
  const mirror = mkBlock('', { props: { _embed: { block: a.id, view: '' } } })
  const subpage = mkBlock('子页')
  subpage.props = { _lists: ['page'] }
  const nestedTag = mkTagBlock('页内标签')
  const deleted = mkBlock('已删除')
  deleted.props = { _deletedAt: 1 }
  page.children = [p1, p2, empty, mirror, subpage, nestedTag, deleted]
  const store = new BlockStore([tag, a, b, c, page])
  const kb = new MemoryKb(store)
  return { tag, a, b, c, page, p1, p2, empty, mirror, subpage, nestedTag, deleted, kb }
}

const pageState: AssistantMaterialInput = { kind: 'page' }

test('qua-assistant-add detail 只接受三种 kind 与非空字符串 ids，并同步去重', () => {
  assert.equal(ASSISTANT_ADD_EVENT, 'qua-assistant-add')
  assert.deepEqual(parseAssistantAdd({ kind: 'blocks', ids: ['a', 'a', 'b'] }), { kind: 'blocks', ids: ['a', 'b'] })
  for (const bad of [
    null, undefined, 'blocks', [], {},
    { kind: 'other', ids: ['a'] },
    { kind: 'blocks', ids: 'a' },
    { kind: 'blocks', ids: [] },
    { kind: 'blocks', ids: ['a', 1] },
    { kind: 'blocks', ids: [''] },
    { kind: 'blocks', ids: ['   '] },
  ]) {
    assert.equal(parseAssistantAdd(bad), null, JSON.stringify(bad))
  }
})

test('blocks 按源块解析：镜像归源并保留 via，替换默认页后追加去重', () => {
  const { kb, a, b, c, mirror } = fixture()
  const first = addAssistantMaterials(kb, pageState, { kind: 'blocks', ids: [mirror.id, a.id] })
  assert.equal(first.ok, true)
  assert.deepEqual(first.ok && first.scope, [{ id: a.id, via: [mirror.id] }])
  const second = addAssistantMaterials(kb, { kind: 'explicit', scope: first.ok ? first.scope : [] }, {
    kind: 'blocks', ids: [a.id, b.id, b.id],
  })
  assert.equal(second.ok, true)
  assert.deepEqual(second.ok && second.scope, [
    { id: a.id, via: [mirror.id] },
    { id: b.id, via: [] },
  ])
  const third = addAssistantMaterials(kb, { kind: 'explicit', scope: second.ok ? second.scope : [] }, {
    kind: 'blocks', ids: [c.id],
  })
  assert.equal(third.ok, true)
  assert.deepEqual(third.ok && third.scope.map(source => source.id), [a.id, b.id, c.id])
})

test('page 按页取直属正文，排除空行、镜像、子页、标签、定义和已删块', () => {
  const { kb, page, p1, p2 } = fixture()
  const result = addAssistantMaterials(kb, pageState, { kind: 'page', ids: [page.id] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.ok && result.scope, [
    { id: p1.id, via: [] },
    { id: p2.id, via: [] },
  ])
})

test('tag 按标签成员加入，不含标签自身、非成员或无效成员', () => {
  const { kb, tag, a, b } = fixture()
  const result = addAssistantMaterials(kb, pageState, { kind: 'tag', ids: [tag.id] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.ok && result.scope, [
    { id: a.id, via: [] },
    { id: b.id, via: [] },
  ])
  const none = addAssistantMaterials(kb, pageState, { kind: 'tag', ids: ['missing'] })
  assert.deepEqual(none, { ok: false, error: 'scope' })
  const notTag = addAssistantMaterials(kb, pageState, { kind: 'tag', ids: [a.id] })
  assert.deepEqual(notTag, { ok: false, error: 'scope' })
})

test('空页保留为可读引用、空标签与无效来源明确报错，失败不改原材料', () => {
  const { kb, page, a, tag } = fixture()
  const empty = mkBlock('')
  page.children = [empty]
  const emptyPage = addAssistantMaterials(kb, pageState, { kind: 'page', ids: [page.id] })
  assert.equal(emptyPage.ok, true, '空页应作为可读引用加入')
  if (emptyPage.ok) {
    assert.deepEqual(emptyPage.scope, [])
    assert.equal(emptyPage.refs.length, 1)
    assert.equal(emptyPage.refs[0]!.id, page.id)
    assert.equal(emptyPage.refs[0]!.kind, 'page')
  }
  const noMembers = mkTagBlock('空成员')
  const store = new BlockStore([tag, noMembers, a])
  const kb2 = new MemoryKb(store)
  assert.deepEqual(addAssistantMaterials(kb2, pageState, { kind: 'tag', ids: [noMembers.id] }), { ok: false, error: 'empty' })
  const before = { kind: 'explicit' as const, scope: [{ id: a.id, via: [] }] }
  for (const detail of [
    { kind: 'blocks', ids: ['missing'] },
    { kind: 'blocks', ids: [tag.id] },
    { kind: 'page', ids: ['missing'] },
    { kind: 'blocks', ids: [] },
  ]) {
    const result = addAssistantMaterials(kb2, before, detail)
    assert.equal(result.ok, false)
    assert.equal(before.scope.length, 1)
  }
  assert.deepEqual(addAssistantMaterials(kb, before, { kind: 'blocks', ids: [a.id, 'missing'] }), { ok: false, error: 'scope' })
})

test('预算上限：超过 30 块或单块超过 800 字整笔拒绝，失败保留旧材料', () => {
  const items = Array.from({ length: 31 }, (_, i) => mkBlock('镜头 ' + i))
  const kb = new MemoryKb(new BlockStore(items))
  const current: AssistantMaterialInput = { kind: 'explicit', scope: [{ id: items[0]!.id, via: [] }] }
  const over = addAssistantMaterials(kb, current, { kind: 'blocks', ids: items.slice(1).map(item => item.id) })
  assert.deepEqual(over, { ok: false, error: 'limit' })
  assert.equal(current.scope.length, 1)

  const long = mkBlock('长'.repeat(801))
  const kbLong = new MemoryKb(new BlockStore([long]))
  assert.deepEqual(addAssistantMaterials(kbLong, pageState, { kind: 'blocks', ids: [long.id] }), { ok: false, error: 'limit' })

  const page = mkBlock('大页')
  page.children = Array.from({ length: 31 }, (_, i) => mkBlock('a' + i))
  const kbPage = new MemoryKb(new BlockStore([page]))
  assert.deepEqual(addAssistantMaterials(kbPage, pageState, { kind: 'page', ids: [page.id] }), { ok: false, error: 'limit' })

  const tag = mkTagBlock('大标签')
  const members = Array.from({ length: 31 }, (_, i) => mkBlock('m' + i))
  for (const member of members) withTag(member, tag)
  const kbTag = new MemoryKb(new BlockStore([tag, ...members]))
  assert.deepEqual(addAssistantMaterials(kbTag, pageState, { kind: 'tag', ids: [tag.id] }), { ok: false, error: 'limit' })
})

test('失效/已删块材料从 refs 与作用域剔除，返回 removed 供草稿同步移除占位', () => {
  const page = mkBlock('页面')
  page.props = { _lists: ['page'], _aliases: ['页面'] }
  const a = mkBlock('块 A')
  const b = mkBlock('块 B')
  const kb = new MemoryKb(new BlockStore([page, a, b]))
  const pageAdded = addAssistantMaterials(kb, { kind: 'page' }, { kind: 'page', ids: [page.id] })
  assert.equal(pageAdded.ok, true)
  if (!pageAdded.ok) return
  const added = addAssistantMaterials(kb, { kind: 'explicit', scope: pageAdded.scope, refs: pageAdded.refs }, {
    kind: 'blocks', ids: [a.id, b.id],
  })
  assert.equal(added.ok, true)
  if (!added.ok) return
  const current: AssistantMaterialInput = { kind: 'explicit', scope: added.scope, refs: added.refs }
  assert.equal(pruneAssistantMaterials(kb, current), null, '全部有效时不改动材料')

  const removed = removeAssistantMaterial(current, b.id)
  assert.equal(pruneAssistantMaterials(kb, { kind: 'explicit', scope: removed!.scope, refs: removed!.refs }), null,
    '正常移除后的材料不重复触发')
  kb.tx(tx => { tx.remove(b.id) })
  const pruned = pruneAssistantMaterials(kb, current)
  assert(pruned)
  assert.deepEqual(pruned.removed.map(ref => ref.id), [b.id])
  assert.deepEqual(pruned.refs?.map(ref => ref.id), [page.id, a.id])
  assert.deepEqual(pruned.scope.map(source => source.id), [a.id])
})

test('外部事件约定：仅同步成功时 preventDefault，失败不拦', () => {
  let prevented = 0
  const event = { detail: { kind: 'blocks', ids: ['a'] }, preventDefault: () => { prevented += 1 } }
  assert.equal(forwardAssistantAdd(event, detail => detail !== null), true)
  assert.equal(prevented, 1)
  assert.equal(forwardAssistantAdd(event, () => false), false)
  assert.equal(prevented, 1)
})

test('空页与空块通过 @ 加入材料：保留名称引用与空作用域，不报空材料错误，批改按实际可写块处理', () => {
  const page = mkBlock('暗黑灯火')
  page.props = { _lists: ['page'], _aliases: ['暗黑灯火'] }
  const emptyBlock = mkBlock('')
  const namedEmpty = mkBlock('', { props: { _aliases: ['空镜'] } })
  const writable = mkBlock('可写正文')
  const withChild = mkBlock('有正文的页')
  withChild.props = { _lists: ['page'], _aliases: ['有正文的页'] }
  withChild.children = [writable]
  const kb = new MemoryKb(new BlockStore([page, emptyBlock, namedEmpty, withChild]))

  const emptyPage = addAssistantMaterials(kb, pageState, { kind: 'page', ids: [page.id] })
  assert.equal(emptyPage.ok, true, '空页 @ 应成功')
  if (emptyPage.ok) {
    assert.deepEqual(emptyPage.scope, [], '空页没有可写正文块')
    assert.equal(emptyPage.refs.length, 1)
    assert.equal(emptyPage.refs[0]!.kind, 'page')
    assert.equal(emptyPage.refs[0]!.id, page.id)
    assert.equal(emptyPage.refs[0]!.name, '暗黑灯火')
    assert.deepEqual(emptyPage.refs[0]!.scope, [])
  }

  const base = emptyPage.ok ? { kind: 'explicit' as const, scope: emptyPage.scope, refs: emptyPage.refs } : pageState
  const block = addAssistantMaterials(kb, base, { kind: 'blocks', ids: [namedEmpty.id, emptyBlock.id] })
  assert.equal(block.ok, true, '空块 @ 应成功')
  if (block.ok) {
    assert.equal(block.refs.length, 3)
    assert.ok(block.refs.some(ref => ref.id === namedEmpty.id && ref.kind === 'block' && ref.name === '空镜'))
    assert.ok(block.refs.some(ref => ref.id === emptyBlock.id && ref.kind === 'block' && ref.name !== ''))
    assert.deepEqual(block.scope.map(source => source.id), [namedEmpty.id, emptyBlock.id], '空块作为可写块进入作用域')
  }

  const withText = addAssistantMaterials(kb, pageState, { kind: 'page', ids: [withChild.id] })
  assert.equal(withText.ok, true)
  if (withText.ok) {
    assert.equal(withText.refs.length, 1)
    assert.equal(withText.refs[0]!.kind, 'page')
    assert.equal(withText.refs[0]!.name, '有正文的页')
    assert.deepEqual(withText.scope.map(source => source.id), [writable.id], '批改仍按实际可写正文块展开')
  }
})

test('移除引用后按剩余 refs 重算作用域；空页引用可单独移除', () => {
  const page = mkBlock('')
  page.props = { _lists: ['page'] }
  const a = mkBlock('镜头 A')
  const b = mkBlock('镜头 B')
  const kb = new MemoryKb(new BlockStore([page, a, b]))
  const first = addAssistantMaterials(kb, pageState, { kind: 'page', ids: [page.id] })
  assert.equal(first.ok, true)
  if (!first.ok) return
  const next = addAssistantMaterials(kb, { kind: 'explicit', scope: first.scope, refs: first.refs }, {
    kind: 'blocks', ids: [a.id, b.id],
  })
  assert.equal(next.ok, true)
  if (!next.ok) return
  assert.deepEqual(next.scope.map(source => source.id), [a.id, b.id])
  const withoutPage = removeAssistantMaterial({ kind: 'explicit', scope: next.scope, refs: next.refs }, page.id)
  assert.ok(withoutPage)
  assert.deepEqual(withoutPage?.refs?.map(ref => ref.id), [a.id, b.id])
  assert.deepEqual(withoutPage?.scope.map(source => source.id), [a.id, b.id])
  const withoutA = removeAssistantMaterial({ kind: 'explicit', scope: withoutPage!.scope, refs: withoutPage!.refs }, a.id)
  assert.ok(withoutA)
  assert.deepEqual(withoutA?.refs?.map(ref => ref.id), [b.id])
  assert.deepEqual(withoutA?.scope.map(source => source.id), [b.id])
  assert.equal(removeAssistantMaterial({ kind: 'explicit', scope: withoutA!.scope, refs: withoutA!.refs }, 'missing'), null)
})
