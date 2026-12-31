import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { createTodoAction } from '../src/app/wiring/tag-action.ts'
import { EXTRACT_TODOS_RECIPE_ID } from '../src/core/ai/recipe.ts'
import { applyTodos, todoSource } from '../src/core/ai/extract-todos.ts'
import { mkAutomationBlock } from '../src/core/automation/automation.ts'
import { taskStatusVocabulary } from '../src/core/fixtures/task-vocabulary.ts'
import { t } from '../src/core/infra/msg.ts'
import { addTagId, hasTag, mkTagBlock } from '../src/core/identity/tags.ts'
import { mkBlock, authoredTextOf } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import {
  declareField, gutterFieldsOf, isChecklistBlock, mkPropDef, setChecklistState, TASK_STATUS_PROP_ID, TASK_STATUS_TODO_ID, TODO_CHECK_PROP_ID, undeclareField,
} from '../src/core/props/props.ts'
import { DEFAULT_PREFS } from '../src/core/storage/prefs.ts'
import type { TodoSelection } from '../src/ui/overlay/ai-todos.ts'

function fixture(withTag = true) {
  const meeting = mkTagBlock('会议')
  const task = mkTagBlock(t('ui.ai.todos.tag'))
  const owner = mkPropDef(t('ui.ai.todos.owner'))
  const date = mkPropDef(t('ui.ai.todos.date'), 'date')
  const hidden = mkPropDef('secret-field')
  for (const d of [owner, date, hidden]) declareField(task, d.id)
  const one = mkBlock('小周负责出图，2027-04-05 交付', { children: [mkBlock('secret-grandchild')] })
  const two = mkBlock('小方写文档', { props: { [owner.id]: 'secret-old-owner' } })
  const three = mkBlock('可能小李帮忙，2027-02-30', { props: { [hidden.id]: 'secret-value' } })
  const existing = mkBlock('secret-task')
  addTagId(existing, task.id)
  const checklist = mkBlock('secret-checklist')
  setChecklistState(checklist, false)
  const status = mkBlock('secret-status', { props: { [TASK_STATUS_PROP_ID]: TASK_STATUS_TODO_ID } })
  const host = mkBlock('设计会议', { children: [one, two, three, checklist, status, ...(withTag ? [existing] : [])] })
  addTagId(host, meeting.id)
  const other = mkBlock('secret-other', { children: [mkBlock('secret-unrelated')] })
  addTagId(other, meeting.id)
  const store = new BlockStore([meeting, host, other, ...(withTag ? [task, owner, date, hidden] : []), mkTagBlock('secret-tag')])
  const kb = new MemoryKb(store)
  const prefs = structuredClone(DEFAULT_PREFS)
  prefs.ai.configs = [{ id: 'local', name: 'Mock', baseUrl: 'https://example.invalid', defaultModel: 'mock-model', models: ['mock-model'] }]
  const binding = { tagId: meeting.id, recipeId: EXTRACT_TODOS_RECIPE_ID }
  prefs.tagPins[meeting.id] = { recipeId: binding.recipeId }
  let choose: TodoSelection | undefined, review: TodoSelection | undefined, abort: (() => void) | undefined
  const sends: string[] = [], messages: string[] = []
  let writes = 0
  let reply: (req: { candidates: { tags: { id: string }[] } }) => Promise<string> = async req => {
    const tagId = req.candidates.tags[0]!.id
    const add = (id: string) => ({ cmd: 'core.tags/add', id, tagId })
    const fill = (id: string, propId: string, value: string) => ({ cmd: 'core.props/set-value', id, propId, value })
    return JSON.stringify({
      steps: [
        add(host.id), add(other.id), add(one.id), add(one.id), add(two.id), add(three.id),
        { ...add(one.id), tagId: meeting.id }, { cmd: 'core.tags/remove', id: one.id, tagId },
        fill(one.id, owner.id, '小周'), fill(one.id, date.id, '2027-04-05'), fill(one.id, hidden.id, '出图'),
        fill(two.id, owner.id, '小方'), fill(two.id, date.id, '2027-04-05'),
        fill(three.id, owner.id, '小李'), fill(three.id, date.id, '2027-02-30'),
      ],
    })
  }
  const open = createTodoAction({
    kb, prefs: () => prefs, available: () => true, repaint: () => {},
    run: fn => {
      const r = kb.tx(fn)
      if (r.ops.length) store.record(r.undo, null, 'other', Date.now())
      writes++
      return r
    },
    toast: msg => { messages.push(msg) },
    choose: (id, selection, model, context) => {
      assert.equal(id, host.id)
      assert.equal(context, authoredTextOf(host))
      assert.match(model, /mock-model/)
      choose = selection
    },
    review: (_id, _label, _count, _chars, cancel) => {
      abort = cancel
      return {
        fill: o => { review = o; return true },
        fail: msg => { messages.push(msg); return true },
      }
    },
    ask: async (_target, _system, user) => {
      sends.push(user)
      return { ok: true, text: await reply(JSON.parse(user)) }
    },
    failure: () => 'mock-error',
  })
  const start = async () => { open([host.id], binding); await tick() }
  const send = async (...ids: string[]) => { assert.ok(choose); choose.onPick(new Set(ids)); await tick() }
  const apply = (...ids: string[]) => { assert.ok(review); review.onPick(new Set(ids)) }
  return {
    kb, store, host, meeting, one, two, three, task, other, hidden, owner, date, prefs, binding, sends, messages,
    open, start, send, apply, choose: () => choose, review: () => review, cancel: () => abort?.(), writes: () => writes,
    reply: (fn: typeof reply) => { reply = fn },
  }
}

test('只发送勾选的直属原句，模型不能扩大范围，审阅后在原句补空值并一次撤销', async () => {
  const f = fixture()
  await f.start()
  assert.equal(f.sends.length, 0)
  assert.deepEqual(f.choose()?.rows.map(r => r.id), [f.one.id, f.two.id, f.three.id], f.messages.join())
  await f.send(f.one.id, f.two.id, f.other.id)
  assert.equal(f.sends.length, 1)
  assert.doesNotMatch(f.sends[0]!, /secret|可能小李/)
  assert.deepEqual(JSON.parse(f.sends[0]!).blocks.map((b: { id: string }) => b.id), [f.host.id, f.one.id, f.two.id])
  assert.deepEqual(f.review()?.rows.map(r => r.id), [f.one.id, f.two.id])
  assert.equal(f.review()?.hint, t('ui.ai.todos.preview', { tag: t('ui.ai.todos.tag') }))
  assert.equal(f.writes(), 0)
  assert.equal(isChecklistBlock(f.one), false)
  f.apply(f.one.id, f.two.id, f.other.id)
  assert.equal(f.writes(), 1, f.messages.join())
  assert.ok(hasTag(f.one, f.task.id) && isChecklistBlock(f.one))
  assert.ok(hasTag(f.two, f.task.id) && isChecklistBlock(f.two))
  assert.equal(f.one.props?.[f.owner.id], '小周')
  assert.equal(f.one.props?.[f.date.id], '2027-04-05')
  assert.equal(f.one.props?.[f.hidden.id], undefined)
  assert.equal(f.two.props?.[f.owner.id], 'secret-old-owner')
  assert.equal(f.two.props?.[f.date.id], undefined)
  assert.equal(authoredTextOf(f.one), '小周负责出图，2027-04-05 交付')
  assert.equal(isChecklistBlock(f.host) || isChecklistBlock(f.other) || isChecklistBlock(f.three), false)
  assert.deepEqual(todoSource(f.kb, f.host).records.map(r => r.id), [f.three.id])
  assert.ok(f.store.undo(null, null))
  assert.equal(isChecklistBlock(f.kb.get(f.one.id)!), false)
  assert.equal(hasTag(f.kb.get(f.two.id)!, f.task.id), false)
  assert.equal(f.kb.get(f.one.id)?.props?.[f.owner.id], undefined)
  assert.equal(f.kb.get(TODO_CHECK_PROP_ID), undefined)
})

test('任务标签声明了状态时沿用其默认值，原句仅有一个状态控件，不创建独立勾选', async () => {
  const f = fixture()
  f.kb.tx(tx => {
    tx.insert(taskStatusVocabulary(), null, f.kb.roots().length)
    tx.patch(f.task.id, b => declareField(b, TASK_STATUS_PROP_ID))
  })
  await f.start()
  await f.send(f.one.id)
  assert.equal(f.review()?.hint, t('ui.ai.todos.previewStatus', { tag: t('ui.ai.todos.tag') }))
  f.apply(f.one.id)
  assert.equal(f.writes(), 1)
  assert.ok(hasTag(f.one, f.task.id))
  assert.equal(isChecklistBlock(f.one), false)
  assert.equal(f.kb.get(TODO_CHECK_PROP_ID), undefined)
  assert.equal(f.one.props?.[TASK_STATUS_PROP_ID], undefined)
  assert.deepEqual(gutterFieldsOf(f.one, f.kb.roots()).map(field => field.propId), [TASK_STATUS_PROP_ID])
  assert.equal(f.one.props?.[f.owner.id], '小周')
  assert.ok(f.store.undo(null, null))
  assert.equal(hasTag(f.kb.get(f.one.id)!, f.task.id), false)
})

test('任务状态声明在审阅后新增或撤下，旧建议不能改变完成方式', async () => {
  for (const before of [false, true]) {
    const f = fixture()
    if (before) f.kb.tx(tx => tx.patch(f.task.id, b => declareField(b, TASK_STATUS_PROP_ID)))
    await f.start()
    await f.send(f.one.id)
    const change = before ? undeclareField : declareField
    f.kb.tx(tx => tx.patch(f.task.id, b => change(b, TASK_STATUS_PROP_ID)))
    f.apply(f.one.id)
    assert.equal(f.writes(), 0)
    assert.ok(f.messages.includes(t('ui.ai.todos.stale')))
    assert.equal(f.kb.get(TODO_CHECK_PROP_ID), undefined)
    assert.equal(hasTag(f.one, f.task.id), false)
  }
})

test('空库只在应用时物化一个任务标签和勾选定义，未勾选建议不写，撤销一并移除', async () => {
  const f = fixture(false)
  await f.start()
  await f.send(f.one.id, f.two.id, f.three.id)
  assert.equal(f.kb.findTag(t('ui.ai.todos.tag')), undefined)
  f.apply(f.one.id, f.two.id)
  const tag = f.kb.findTag(t('ui.ai.todos.tag'))
  assert.ok(tag, f.messages.join())
  assert.ok(hasTag(f.one, tag.id) && hasTag(f.two, tag.id))
  assert.equal(isChecklistBlock(f.three), false)
  assert.equal(f.kb.get(f.owner.id), undefined)
  assert.ok(f.store.undo(null, null))
  assert.equal(f.kb.findTag(t('ui.ai.todos.tag')), undefined)
  assert.equal(f.kb.get(TODO_CHECK_PROP_ID), undefined)
})

test('不采纳不确定人名、无效日期，输入或绑定变更使旧提案失效', async () => {
  const f = fixture()
  await f.start()
  await f.send(f.three.id)
  assert.equal(f.review()?.rows[0]?.text, authoredTextOf(f.three))
  f.prefs.tagPins = {}
  f.apply(f.three.id)
  assert.equal(f.writes(), 0)
  assert.ok(f.messages.includes(t('ui.ai.todos.stale')))
  const g = fixture()
  await g.start()
  g.one.content = mkBlock('改动').content
  await g.send(g.one.id)
  assert.equal(g.sends.length, 0)
  assert.equal(g.writes(), 0)
})

test('任务别名在发送或应用前被页面占用时，原句、页面和勾选定义均不写', async () => {
  for (const phase of ['send', 'apply', 'transaction']) {
    const f = fixture(false)
    await f.start()
    const input = todoSource(f.kb, f.host)
    if (phase === 'apply') await f.send(f.one.id)
    const page = mkBlock('无关页面', { props: { _aliases: [input.tag.name], _lists: ['page'] } })
    f.kb.tx(tx => tx.insert(page, null, f.kb.roots().length))
    if (phase === 'send') await f.send(f.one.id)
    if (phase === 'apply') f.apply(f.one.id)
    if (phase === 'transaction') assert.throws(() => f.kb.tx(tx => applyTodos(f.kb, tx, input, [{ id: f.one.id, text: '', fields: [] }])))
    assert.equal(f.sends.length, phase === 'apply' ? 1 : 0)
    assert.deepEqual(page.props?._lists, ['page'])
    assert.equal(f.kb.get(TODO_CHECK_PROP_ID), undefined)
    assert.equal(isChecklistBlock(f.one), false)
    assert.equal(f.writes(), 0)
  }
})

test('审阅后标签改名、摘除、原句删除、模型变更或字段填值都拒绝旧建议', async () => {
  for (const change of ['rename', 'untag', 'deleted', 'model', 'field']) {
    const f = fixture()
    await f.start()
    await f.send(f.one.id)
    if (change === 'rename') f.kb.tx(tx => tx.setAliases(f.task.id, ['更名']))
    if (change === 'untag') f.kb.tx(tx => tx.setTags(f.host.id, []))
    if (change === 'deleted') f.kb.tx(tx => tx.remove(f.one.id))
    if (change === 'model') f.prefs.ai.configs[0]!.defaultModel = 'different'
    if (change === 'field') f.kb.tx(tx => tx.setProp(f.one.id, f.owner.id, '改为李明'))
    f.apply(f.one.id)
    assert.equal(f.writes(), 0, change)
    assert.equal(f.kb.get(TODO_CHECK_PROP_ID), undefined)
    assert.ok(f.messages.includes(t('ui.ai.todos.stale')), change)
  }
})

test('手动自动化失效时不使用直接配方兜底，已有建议不能应用', async () => {
  const f = fixture()
  const rule = mkAutomationBlock({
    name: '会议收尾',
    def: { enabled: true, triggers: ['manual'], branches: [{ steps: [], recipeId: f.binding.recipeId }] },
  })
  f.kb.tx(tx => tx.insert(rule, null, f.kb.roots().length))
  f.prefs.tagPins[f.meeting.id] = { automationId: rule.id }
  f.open([f.host.id], { ...f.binding, automationId: rule.id })
  await tick()
  assert.equal(f.sends.length, 0)
  await f.send(f.one.id)
  f.kb.tx(tx => tx.remove(rule.id))
  f.apply(f.one.id)
  assert.equal(f.writes(), 0)
  assert.ok(f.messages.includes(t('ui.ai.todos.stale')))
})

test('无模型、无子句、普通入口多选及过时动作均不发请求', async () => {
  const f = fixture()
  f.open([f.host.id, f.other.id])
  f.open([f.host.id], { ...f.binding, automationId: 'stale' })
  await tick()
  f.host.children = []
  await f.start()
  f.prefs.ai.configs = []
  await f.start()
  assert.ok(f.messages.includes(t('ui.ai.todos.single')))
  assert.ok(f.messages.includes(t('ui.ai.todos.stale')))
  assert.ok(f.messages.includes(t('ui.ai.todos.empty')))
  assert.ok(f.messages.includes(t('ui.ai.noConfig')))
  assert.equal(f.choose(), undefined)
  assert.equal(f.sends.length, 0)
  assert.equal(f.writes(), 0)
})

test('请求期间改原句、模型失败和取消后迟到响应均不展示可执行建议', async () => {
  for (const reason of ['changed', 'failed', 'cancel']) {
    const f = fixture()
    const response = Promise.withResolvers<string>()
    f.reply(() => response.promise)
    f.open([f.host.id])
    await tick()
    await f.send(f.one.id)
    if (reason === 'changed') f.one.content = mkBlock('改动').content
    if (reason === 'cancel') f.cancel()
    if (reason === 'failed') response.reject(new Error('mock offline'))
    else response.resolve(JSON.stringify({ steps: [{ cmd: 'core.tags/add', id: f.one.id, tagId: f.task.id }] }))
    await tick()
    assert.equal(f.review(), undefined)
    assert.equal(f.writes(), 0)
    assert.deepEqual(f.messages, reason === 'cancel' ? [] : [reason === 'failed' ? 'mock-error' : t('ui.ai.todos.stale')])
  }
})
