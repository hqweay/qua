import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkBlock, mkPropDef, mkTagBlock, declareField, setFieldHidden, setChoices, setValue,
  BlockStore, readBlockTree, readBlockBacklinks, renderReadText,
  blockTypeOf,
} from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { ReadEnv } from '../src/core/read/index.ts'
import { assistantInput, assistantChatInput, parseAssistant } from '../src/core/ai/assistant.ts'

function withValue(block: ReturnType<typeof mkBlock>, propId: string, value: unknown): ReturnType<typeof mkBlock> {
  setValue(block, propId, value)
  return block
}

function treeFixture() {
  const tag = mkTagBlock('镜头')
  const status = mkPropDef('状态', 'select', {})
  setChoices(status, [{ id: 'c-todo', label: '待' }, { id: 'c-done', label: '完成' }])
  const tags = mkPropDef('标签组', 'select', { _cardinality: 'many' })
  setChoices(tags, [{ id: 't-a', label: 'A' }, { id: 't-b', label: 'B' }, { id: 't-c', label: 'C' }])
  const emptyDef = mkPropDef('备注', 'text', {})
  const hiddenDef = mkPropDef('隐藏', 'text', {})
  declareField(tag, status.id)
  declareField(tag, tags.id)
  declareField(tag, emptyDef.id)
  declareField(tag, hiddenDef.id)
  setFieldHidden(tag, hiddenDef.id, true)

  const root = mkBlock('父块')
  root.props = { ...(root.props ?? {}), _tags: [tag.id] }
  withValue(root, status.id, 'c-todo')
  withValue(root, tags.id, ['t-a', 't-b', 't-c'])
  const child = mkBlock('子块')
  child.props = { ...(child.props ?? {}), _tags: [tag.id] }
  withValue(child, status.id, 'c-done')
  const grand = mkBlock('孙块')
  root.children = [child]
  child.children = [grand]
  const kb = new MemoryKb(new BlockStore([tag, status, tags, emptyDef, hiddenDef, root]))
  return { root, child, grand, tag, status, tags, emptyDef, hiddenDef, kb }
}

test('读取投影：子树含孙块，标签/属性自然值结构化，空声明保留 filled=false，隐藏字段过滤', () => {
  const f = treeFixture()
  const result = readBlockTree(f.kb, [f.root.id], { maxDepth: 8, maxChildren: 20, maxValues: 2 })
  assert.equal(result.complete, true)
  const root = result.value[0]!
  assert.equal(root.view.text, '父块')
  assert.deepEqual(root.view.tags.map((tag) => tag.name), ['镜头'])
  assert.equal(root.children[0]!.view.text, '子块')
  assert.equal(root.children[0]!.children[0]!.view.text, '孙块')
  const statusField = root.view.fields.find((field) => field.propId === f.status.id)!
  assert.equal(statusField.value, '待', 'select 输出选项名而不是 id')
  const many = root.view.fields.find((field) => field.propId === f.tags.id)!
  assert.deepEqual(many.value, ['A', 'B'])
  assert.equal(many.omittedValues, 1)
  const empty = root.view.fields.find((field) => field.propId === f.emptyDef.id)!
  assert.equal(empty.filled, false)
  assert.equal('value' in empty, false)
  assert.equal(root.view.fields.some((field) => field.propId === f.hiddenDef.id), false, '隐藏声明不进入读取投影')
  const rendered = renderReadText(result.value, { meta: true })
  assert.match(rendered, /- 父块/)
  assert.match(rendered, /  - 子块/)
  assert.match(rendered, /    - 孙块/)
  assert.match(rendered, /props: 状态=待/)
  assert.equal(
    renderReadText(result.value, { meta: false, bullets: false }),
    '父块\n  子块\n    孙块',
    '纯文本模式保留叶块原文并只按深度缩进',
  )
})

test('读取投影：预算截断显式写进节点/结果，不静默丢子块与字符', () => {
  const f = treeFixture()
  const limited = readBlockTree(f.kb, [f.root.id], { maxDepth: 1, maxChildren: 0, maxChars: 1, maxValues: 1 })
  assert.equal(limited.complete, false)
  assert.equal(limited.truncated?.reason, 'chars')
  const root = limited.value[0]!
  assert.equal(root.view.text, '父块'.slice(0, 1))
  assert.equal(root.omittedChildren, 1, 'maxChildren=0 时子块显式省略')
  assert.match(renderReadText(limited.value, { meta: false }), /…\(\+1 chars\)/)
  const atDepth = readBlockTree(f.kb, [f.root.id], { maxDepth: 1 })
  assert.equal(atDepth.value[0]!.children[0]!.omittedChildren, 1, '深度边界也显式报省略')
})

test('读取投影：工作集部分装载报 incomplete，不把未装/children 未知当叶子', () => {
  const f = treeFixture()
  const base: ReadEnv = {
    get: (id) => f.kb.get(id),
    parentOf: (id) => f.kb.parentOf(id),
    pathOf: (id) => f.kb.pathOf(id),
    fieldsOf: (id) => f.kb.fieldsOf(id),
    backrefBlocksOf: (id) => f.kb.backrefBlocksOf(id),
    refsSettled: (id) => f.kb.refsSettled(id),
    isLoaded: (id) => f.kb.isLoaded(id),
    partial: f.kb.partial,
  }
  const noChildren: ReadEnv = { ...base, childrenKnown: () => false }
  const partial = readBlockTree(noChildren, [f.root.id], { maxDepth: 8 })
  assert.equal(partial.complete, false)
  assert.deepEqual(partial.incomplete, { at: f.root.id, reason: 'children-unknown' })
  const missingBlock: ReadEnv = {
    ...base,
    get: (id) => (id === f.child.id ? undefined : base.get(id)!),
    isLoaded: (id) => id !== f.child.id,
    partial: true,
  }
  const missing = readBlockTree(missingBlock, [f.child.id], {})
  assert.equal(missing.complete, false)
  assert.equal(missing.value.length, 0)
  assert.deepEqual(missing.incomplete, { at: f.child.id, reason: 'not-loaded' })
})

test('读取投影：反链复用索引结果并给路径/视图；refs 未 settle 时显式 incomplete', () => {
  const f = treeFixture()
  const target = f.grand
  const source = mkBlock('', { props: { _aliases: ['来源页'], _lists: ['page'] } })
  const hit = mkBlock('引用命中块')
  hit.content = [{ id: 'r1', t: 'ref', to: target.id, label: '孙块' }]
  source.children = [hit]
  const kb = new MemoryKb(new BlockStore([...f.kb.roots(), source]))
  const result = readBlockBacklinks(kb, target.id, { maxEntries: 10 })
  assert.equal(result.complete, true)
  const entry = result.value!.entries.find((item) => item.view.id === hit.id)
  assert.ok(entry)
  assert.equal(entry!.view.text.length > 0, true)
  assert.equal(entry!.path[0]?.name, '来源页')
  assert.equal(entry!.path[entry!.path.length - 1]?.id, hit.id)
  assert.equal(entry!.count, 1)
  const unsettled = readBlockBacklinks({
    get: (id) => kb.get(id),
    fieldsOf: (id) => kb.fieldsOf(id),
    pathOf: (id) => kb.pathOf(id),
    backrefBlocksOf: (id) => kb.backrefBlocksOf(id),
    refsSettled: () => false,
    childrenKnown: (id) => kb.childrenKnown(id),
    isLoaded: (id) => kb.isLoaded(id),
    partial: kb.partial,
  }, target.id, {})
  assert.equal(unsettled.complete, false)
  assert.equal(unsettled.incomplete?.reason, 'refs-unsettled')
})

test('助手 prompt：结构化节点携带子树与标签/属性，省略源 text；子块原文可验证引文', () => {
  const f = treeFixture()
  const result = readBlockTree(f.kb, [f.root.id], { maxDepth: 8, maxValues: 20 })
  const node = result.value[0]!
  const input = assistantInput([{
    ref: '1', id: f.root.id, text: '父块', nodes: result.value,
  }], '子块是什么？')
  const user = JSON.parse(input.prompt.user) as { sources: { ref: string; text?: string; nodes?: unknown[] }[] }
  assert.equal(user.sources[0]!.text, undefined, '结构化源不把元数据拼进 text')
  assert.equal(user.sources[0]!.nodes?.length, 1)
  const parsed = parseAssistant(input, JSON.stringify({
    answer: '子块是子块，孙块是孙块',
    citations: [{ ref: '1', quote: '孙块' }],
  }))
  assert.equal(parsed.found, true)
  assert.equal(parsed.citations[0]?.quote, '孙块')
  const chat = assistantChatInput('总结', [], {
    notes: [{ name: '父块', text: '父块', nodes: result.value }],
  })
  assert.equal(chat.prompt.user, '总结')
  const chatContext = JSON.parse(chat.prompt.context ?? '{}') as { notes: { nodes?: unknown[]; text?: string }[] }
  assert.equal(chatContext.notes[0]!.nodes?.length, 1)
  assert.equal(chatContext.notes[0]!.text, undefined)
  assert.ok(node.children[0]!.view.text === '子块')
  assert.equal(blockTypeOf(f.root), 'outline')
})
