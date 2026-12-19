import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkTagBlock, TAGS_PROP } from '../src/core/identity/tags.ts'
import {
  addAssistantMaterials, parseAssistantAdd, ASSISTANT_ADD_EVENT, type AssistantMaterialInput,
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

test('空页/空标签与无效来源都明确报错，失败不改原材料', () => {
  const { kb, page, a, tag } = fixture()
  const empty = mkBlock('')
  page.children = [empty]
  assert.deepEqual(addAssistantMaterials(kb, pageState, { kind: 'page', ids: [page.id] }), { ok: false, error: 'empty' })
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

test('外部事件约定：仅同步成功时 preventDefault，失败不拦', () => {
  let prevented = 0
  const event = { detail: { kind: 'blocks', ids: ['a'] }, preventDefault: () => { prevented += 1 } }
  assert.equal(forwardAssistantAdd(event, detail => detail !== null), true)
  assert.equal(prevented, 1)
  assert.equal(forwardAssistantAdd(event, () => false), false)
  assert.equal(prevented, 1)
})
