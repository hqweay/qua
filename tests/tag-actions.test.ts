import { test } from 'node:test'
import assert from 'node:assert/strict'
import { automationCommands } from '../src/app/commands/automation.ts'
import { AUTOMATION_HANDLERS } from '../src/app/handlers/automation.ts'
import { EXTRACT_TODOS_RECIPE_ID as recipeId } from '../src/core/ai/recipe.ts'
import { mkAutomationBlock, readAutomation, type AutomationDef } from '../src/core/automation/automation.ts'
import { affectedActionTags, tagActionChoices, tagActionsForBlock } from '../src/core/automation/tag-actions.ts'
import { DECL_BY_NAME } from '../src/core/commands/decls.ts'
import { addTagId, mkTagBlock, tagIdsOf } from '../src/core/identity/tags.ts'
import type { App } from '../src/core/infra/ports.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { normalizePrefs, type TagPin } from '../src/core/storage/prefs.ts'
import { devicePrefsOf, libraryStateOf, mergeLibraryState } from '../src/core/storage/state-subject.ts'

const pinCommand = 'core.automation/tag-pin'
const ai = { steps: [], recipeId }

function rule(def: Partial<AutomationDef> = {}): Block {
  return mkAutomationBlock({ name: 'Review meeting', def: { enabled: true, triggers: ['manual'], branches: [ai], ...def } })
}

function fixture(blocks: Block[]) {
  const kb = new MemoryKb(new BlockStore(blocks))
  const prefs = normalizePrefs(undefined)
  const changed: string[] = []
  const cmd = automationCommands({
    kb,
    tagActions: { prefs: () => prefs, changed: (tagId) => changed.push(tagId) },
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: () => {},
    proposeAiRecipe: () => assert.fail('binding must not run a recipe'),
  })
  const invoke = (args: Record<string, unknown>, name = pinCommand) => AUTOMATION_HANDLERS[name]!(args, cmd as unknown as App)
  const actions = (block: Block) => tagActionsForBlock(kb, prefs, block)
  return { kb, prefs, changed, cmd, invoke, actions }
}

test('绑定命令只改库级固定，自动化条件本身不代表已绑定，摘标签和解除绑定互不影响', () => {
  const tag = mkTagBlock('会议')
  const other = mkTagBlock('项目')
  const note = mkBlock('原始记录')
  addTagId(note, tag.id)
  addTagId(note, other.id)
  const otherNote = mkBlock('另一篇笔记')
  addTagId(otherNote, tag.id)
  const auto = rule({ branches: [{ ...ai, when: { tag: tag.id } }] })
  const before = structuredClone(auto)
  const { kb, invoke, prefs, actions, changed } = fixture([tag, other, note, otherNote, auto])
  const decl = DECL_BY_NAME.get(pinCommand)
  assert.ok(decl?.hidden && decl.capability === 'write' && !decl.undoable && !decl.automation)
  assert.deepEqual(actions(note), [])
  const bind = { tagId: tag.id, automationId: auto.id }
  assert.equal(invoke(bind), true)
  assert.equal(invoke(bind), false)
  assert.equal(actions(note)[0]?.automationId, auto.id)
  assert.equal(actions(otherNote)[0]?.automationId, auto.id)
  assert.equal(invoke({ tagId: other.id, recipeId }), true)
  assert.deepEqual(actions(note).map((a) => a.tagId), [tag.id], '同配方按标签顺序只显示一次')
  kb.tx((tx) => tx.setTags(note.id, [other.id]))
  assert.deepEqual(actions(note).map((a) => a.tagId), [other.id])
  assert.deepEqual(prefs.tagPins[tag.id], { automationId: auto.id })
  assert.equal(invoke({ tagId: tag.id, on: false }), true)
  assert.deepEqual(actions(otherNote), [])
  assert.deepEqual(tagIdsOf(otherNote), [tag.id])
  assert.deepEqual(changed, [tag.id, other.id, tag.id])
  assert.deepEqual(auto, before)
})

test('行内提及、纯文字、非标签对象、坏参数和不支持的配方都不能触发或覆盖已有动作', () => {
  const tag = mkTagBlock('会议')
  const text = mkBlock('#会议')
  const inline = mkBlock([{ id: 'mention', t: 'ref', to: tag.id, flavor: 'tag' }])
  const { invoke, prefs, actions } = fixture([tag, text, inline])
  assert.equal(invoke({ tagId: tag.id, recipeId }), true)
  for (const bad of [{}, { on: false, recipeId }, { automationId: 'gone' }, { recipeId: 'builtin/icon' },
    { recipeId: '' }, { recipeId, automationId: 'a' }, { on: 'no' }, { tagId: text.id, recipeId }]) {
    assert.equal(invoke({ tagId: tag.id, ...bad }), false)
  }
  assert.deepEqual(prefs.tagPins, { [tag.id]: { recipeId } })
  assert.deepEqual(actions(inline), [])
  assert.deepEqual(actions(text), [])
})

test('动作按目标重选第一条命中分支，停用、事件专用、删除、非 AI 和改名即时生效', () => {
  const tag = mkTagBlock('会议')
  const blocked = mkTagBlock('已处理')
  const note = mkBlock()
  addTagId(note, tag.id)
  const auto = rule({ branches: [{ when: { tag: blocked.id }, steps: [] }, ai] })
  const event = rule({ triggers: [{ on: 'entered', query: { tag: tag.id } }] })
  const plain = rule({ branches: [{ steps: [] }] })
  const { kb, invoke, prefs, actions, cmd } = fixture([tag, blocked, note, auto, event, plain])
  assert.deepEqual(tagActionChoices(kb, prefs, tag.id).map((a) => a.automationId), [undefined, auto.id])
  assert.equal(invoke({ tagId: tag.id, automationId: event.id }), false)
  assert.equal(invoke({ tagId: tag.id, automationId: plain.id }), false)
  assert.equal(invoke({ tagId: tag.id, automationId: auto.id }), true)
  assert.equal(actions(note)[0]?.title, 'Review meeting')
  kb.tx((tx) => tx.setTags(note.id, [tag.id, blocked.id]))
  assert.deepEqual(actions(note), [])
  kb.tx((tx) => tx.setTags(note.id, [tag.id]))
  assert.equal(cmd.toggleAutomation(auto.id, false), true)
  assert.deepEqual(actions(note), [])
  assert.equal(tagActionChoices(kb, prefs, tag.id)[1]?.disabled, true)
  assert.equal(cmd.toggleAutomation(auto.id, true), true)
  kb.tx((tx) => tx.patch(auto.id, (b) => { b.content = mkBlock('新名称').content }))
  assert.equal(actions(note)[0]?.title, '新名称')
  kb.tx((tx) => tx.remove(auto.id))
  assert.deepEqual(actions(note), [])
})

test('从标签新建只固定停用手动草稿，不能覆盖另一条绑定或给失效标签创建孤立规则', () => {
  const tag = mkTagBlock('会议')
  const note = mkBlock()
  addTagId(note, tag.id)
  const { invoke, kb, prefs, actions } = fixture([tag, note])
  const create = (tagId: string) => invoke({ tagId }, 'core.automation/create')
  assert.equal(create(note.id), false)
  assert.equal(kb.automations().length, 0)
  assert.equal(create(tag.id), true)
  const created = kb.automations()[0]!
  assert.deepEqual(readAutomation(created), { enabled: false, triggers: ['manual'], branches: [ai] })
  assert.deepEqual(prefs.tagPins[tag.id], { automationId: created.id })
  assert.deepEqual(actions(note), [])
  assert.equal(create(tag.id), true)
  assert.equal(kb.automations().length, 2)
  assert.deepEqual(prefs.tagPins[tag.id], { automationId: created.id })
})

test('绑定跟库走，空旧库与坏映射回落，条目按独立引用归一', () => {
  const raw = { ok: { recipeId }, auto: { automationId: 'a' }, bad: null, both: { recipeId, automationId: 'a' }, empty: { recipeId: '' } }
  const prefs = normalizePrefs({ tagPins: raw as unknown as Record<string, TagPin> })
  assert.deepEqual(prefs.tagPins, { ok: { recipeId }, auto: { automationId: 'a' } })
  const lib = libraryStateOf({ prefs, folded: {}, bodyFolded: {} })
  assert.deepEqual(lib.tagPins, prefs.tagPins)
  assert.ok(!('tagPins' in devicePrefsOf(prefs)))
  assert.deepEqual(mergeLibraryState(prefs, {}).prefs.tagPins, {})
  assert.deepEqual(mergeLibraryState({}, lib).prefs.tagPins, prefs.tagPins)
  assert.deepEqual(affectedActionTags(prefs.tagPins, ['a', 'ok']), new Set(['auto', 'ok']))
  assert.deepEqual(affectedActionTags({ ...prefs.tagPins, auto: { recipeId } }, ['a']), new Set())
})

test('精确标签条件与索引成员查询等价，100 和 10000 条成员的行投影都只按 id 取两次', () => {
  for (const count of [100, 10000]) {
    const tag = mkTagBlock('会议')
    const other = mkTagBlock('项目')
    const members = Array.from({ length: count }, () => mkBlock('原文', { props: { _tags: [tag.id] } }))
    const target = members[0]!
    addTagId(target, 'dangling')
    const when = { tag: tag.id }
    const auto = rule({ branches: [{ ...ai, when }] })
    const missing = rule({ branches: [{ ...ai, when: { tag: 'dangling' } }] })
    const absent = rule({ branches: [{ ...ai, when: { tag: other.id } }] })
    const store = new BlockStore([tag, other, auto, missing, absent, ...members])
    const kb = new MemoryKb(store)
    for (const action of [auto, missing, absent]) {
      const reads: string[] = []
      const rowKb = {
        get: (id: string) => { reads.push(id); return store.find(id) },
        matchesSpec: () => assert.fail('行投影不应枚举整份标签成员'),
      }
      const prefs = { tagPins: { [tag.id]: { automationId: action.id } }, aiRecipes: [] }
      const shown = tagActionsForBlock(rowKb, prefs, target).length === 1
      const where = readAutomation(action)!.branches[0]!.when!
      assert.equal(shown, kb.matchesSpec({ where }, target))
      assert.deepEqual(reads, action === missing ? [tag.id, action.id, 'dangling'] : [tag.id, action.id])
    }
  }
})
