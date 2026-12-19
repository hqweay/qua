import { test } from 'node:test'
import assert from 'node:assert/strict'
import { textRuns, type Block } from '../src/core/index.ts'
import { assistantCandidateRows } from '../src/app/retrieval/assistant-rows.ts'
import {
  assistantCommit, assistantCompletionKey, assistantPickAction, assistantReplaceRange, assistantTriggerAt,
  type AssistantTrigger,
} from '../src/ui/overlay/assistant-completion-logic.ts'
import type { Row } from '../src/ui/overlay/layers.ts'

function block(id: string, text: string, props?: Block['props']): Block {
  return { id, content: textRuns(text), children: [], created: 1, modified: 1, ...(props ? { props } : {}) }
}

const page = (id: string, address: string) => block(id, address, { _aliases: [address], _lists: ['page'] })
const tag = (id: string, name: string) => block(id, name, { _aliases: [name], _lists: ['tag'] })

function row(pick: NonNullable<Row['pick']>): Row {
  return { id: 'row', label: 'row', pick }
}

function triggerOf(value: string, caret = value.length): AssistantTrigger {
  const trigger = assistantTriggerAt(value, caret)
  assert.ok(trigger, `expected trigger in ${JSON.stringify(value)} @ ${caret}`)
  return trigger
}

test('textarea 触发只在当前行认 @/#，沿用边界与组合期规则', () => {
  assert.deepEqual(assistantTriggerAt('前文 @项目 计划 后文', '前文 @项目 计划'.length), {
    ch: '@', from: 3, to: 9, query: '项目 计划', tagAction: false,
  })
  assert.deepEqual(assistantTriggerAt('挂 #镜，后面', '挂 #镜'.length), {
    ch: '#', from: 2, to: 4, query: '镜', tagAction: true,
  })
  assert.deepEqual(assistantTriggerAt('@foo\n@bar', '@foo\n@bar'.length), {
    ch: '@', from: 5, to: 9, query: 'bar', tagAction: false,
  })
  assert.equal(assistantTriggerAt('@foo\nbar', '@foo\nbar'.length), null, '换行后不在前一行触发里')
  assert.equal(assistantTriggerAt('a@b.c', 4), null, 'email 不算 @')
  assert.equal(assistantTriggerAt('https://x.dev/#anchor', 20), null, 'URL fragment 不算 #')
  assert.equal(assistantTriggerAt('/bold', 5), null, '/ 不是助手触发')
  assert.equal(assistantTriggerAt('##', 2), null)
  assert.equal(assistantTriggerAt('#设计', 3, { composing: true }), null, 'IME 组合期不触发')
  assert.deepEqual(assistantTriggerAt('@', 1), { ch: '@', from: 0, to: 1, query: '', tagAction: false })
})

test('# 的明确打标签动作只做标签名补全判据，普通 # 才走材料', () => {
  assert.equal(assistantTriggerAt('挂 #', '挂 #'.length)?.tagAction, true, '空查询也认挂标签动作')
  assert.equal(assistantTriggerAt('挂 #镜', '挂 #镜'.length)?.tagAction, true)
  assert.equal(assistantTriggerAt('挂 #镜，按正文补状态', '挂 #镜'.length)?.tagAction, true)
  assert.equal(assistantTriggerAt('#镜头 补时长', '#镜头'.length)?.tagAction, true)
  assert.equal(assistantTriggerAt('Add #Sh', 'Add #Sh'.length)?.tagAction, true)
  assert.equal(assistantTriggerAt('#镜头 ', '#镜头'.length)?.tagAction, false, '普通 # 查标签')
  assert.equal(assistantTriggerAt('#镜头 里哪些还没完成？', '#镜头'.length)?.tagAction, false)
  assert.equal(assistantTriggerAt('如何给笔记挂 #镜头？', '如何给笔记挂 #镜头'.length)?.tagAction, false)
  assert.equal(assistantTriggerAt('不要挂 #镜', '不要挂 #镜'.length)?.tagAction, false)
  assert.equal(assistantTriggerAt('挂 #镜头 补', '挂 #镜头 补'.length), null, '批改指令里标签名后的空格结束补全')
  assert.equal(assistantTriggerAt('#镜头 补时长', '#镜头'.length)?.tagAction, true)
  assert.equal(assistantTriggerAt('#镜头 补时长', '#镜头 补时长'.length), null)
})

test('@ 候选只含块/页，重名页用完整路径区分；# 候选只含已有标签', () => {
  const forest = [
    tag('t1', '镜头'),
    tag('t2', '分镜表'),
    page('p1', 'A/分镜'),
    page('p2', 'B/分镜'),
    page('p3', '独页'),
    block('b1', '镜头 5 已完成'),
    block('b2', '给独页做的备注', { _aliases: ['备注'] }),
  ]
  const deps = { forest: () => forest, recentIds: () => [], refCount: () => 0 }

  const pages = assistantCandidateRows('@', '分镜', deps)
  assert.ok(pages.length >= 2)
  assert.ok(pages.every((r) => r.pick?.kind === 'page'))
  assert.ok(!pages.some((r) => r.pick?.kind === 'newPage'))
  const labels = pages.map((r) => r.label)
  assert.ok(labels.includes('A/分镜'), `labels=${JSON.stringify(labels)}`)
  assert.ok(labels.includes('B/分镜'), `labels=${JSON.stringify(labels)}`)
  assert.notEqual(labels[0], labels[1], '重名页不能长得一样')
  const hints = pages.map((r) => r.hint ?? '')
  assert.ok(hints.some((h) => h.toLowerCase().includes('a/分镜')))
  assert.ok(hints.some((h) => h.toLowerCase().includes('b/分镜')))

  const uniquePage = assistantCandidateRows('@', '独页', deps).find((r) => r.pick?.kind === 'page')
  assert.ok(uniquePage)
  assert.equal(uniquePage.label, '独页')

  const blocks = assistantCandidateRows('@', '镜头 5', deps)
  assert.ok(blocks.some((r) => r.pick?.kind === 'block' && r.pick.id === 'b1'))
  assert.ok(blocks.every((r) => r.pick?.kind === 'page' || r.pick?.kind === 'block'), '@ 不列纯标签/新建页')

  const tags = assistantCandidateRows('#', '镜', deps)
  assert.ok(tags.length > 0)
  assert.ok(tags.every((r) => r.pick?.kind === 'tag'))
  assert.ok(tags.some((r) => r.pick?.kind === 'tag' && r.pick.id === 't1'))
  assert.ok(!tags.some((r) => r.pick?.kind === 'newTag'))
  assert.deepEqual(assistantCandidateRows('#', '不存在的标签名', deps), [], '不提供新建标签行')
  const emptyMention = assistantCandidateRows('@', '', deps)
  assert.ok(emptyMention.every((r) => r.pick?.kind === 'page' || r.pick?.kind === 'block'), '空 @ 也沿用既有召回且不含新建行')
})

test('选中映射：块/页/标签产出事件 detail；明确标签动作只补全标签名', () => {
  const blockTrigger = triggerOf('看 @镜')
  assert.deepEqual(assistantPickAction(blockTrigger, row({ kind: 'block', id: 'b1', name: '镜头 5' })), {
    kind: 'add', detail: { kind: 'blocks', ids: ['b1'] },
  })
  assert.deepEqual(assistantPickAction(blockTrigger, row({ kind: 'page', id: 'p1', name: '分镜' })), {
    kind: 'add', detail: { kind: 'page', ids: ['p1'] },
  })
  const tagMaterial = triggerOf('#镜')
  assert.deepEqual(assistantPickAction(tagMaterial, row({ kind: 'tag', id: 't1', name: '镜头' })), {
    kind: 'add', detail: { kind: 'tag', ids: ['t1'] },
  })
  assert.equal(assistantPickAction(tagMaterial, row({ kind: 'block', id: 'b1', name: '镜头' })), null, '普通 # 只接受标签行')
  assert.equal(assistantPickAction(tagMaterial, row({ kind: 'newTag', name: '镜头' })), null)

  const tagAction = triggerOf('挂 #镜，补状态', '挂 #镜'.length)
  assert.deepEqual(assistantPickAction(tagAction, row({ kind: 'tag', id: 't1', name: '镜头' })), {
    kind: 'complete-tag', replacement: '#镜头',
  })
  assert.equal(assistantPickAction(tagAction, row({ kind: 'block', id: 'b1', name: '镜头' })), null)
})

test('清除触发串保留其它输入；事件未 preventDefault 不改文本；标签动作直接插入#名', () => {
  const value = '前文 @镜\n后文保留'
  const caret = '前文 @镜'.length
  const trigger = triggerOf(value, caret)
  const cleared = assistantReplaceRange(value, trigger.from, trigger.to, '')
  assert.deepEqual(cleared, { value: '前文 \n后文保留', caret: 3 })
  assert.deepEqual(assistantReverse(cleared!.value, cleared!.caret), {
    before: '前文 ', after: '\n后文保留',
  })

  const blockRow = row({ kind: 'block', id: 'b1', name: '镜头 5' })
  assert.equal(assistantCommit(value, trigger, blockRow, false), null, '未被接收 ⇒ 不动文本')
  assert.deepEqual(assistantCommit(value, trigger, blockRow, true), cleared)

  const actionValue = '挂 #镜，按正文补状态'
  const actionTrigger = triggerOf(actionValue, '挂 #镜'.length)
  assert.deepEqual(
    assistantCommit(actionValue, actionTrigger, row({ kind: 'tag', id: 't1', name: '镜头' }), false),
    { value: '挂 #镜头，按正文补状态', caret: '挂 #镜头'.length },
    '标签动作无需事件受理，只补标签名',
  )
  const suffixValue = '前缀 @镜后缀'
  const suffixTrigger = triggerOf(suffixValue, '前缀 @镜'.length)
  assert.deepEqual(
    assistantReplaceRange(suffixValue, suffixTrigger.from, suffixTrigger.to, ''),
    { value: '前缀 后缀', caret: 3 },
  )
  const trailingValue = '前文 #镜 后文'
  const trailingTrigger = triggerOf(trailingValue, '前文 #镜'.length)
  assert.equal(trailingTrigger.tagAction, false)
  assert.deepEqual(assistantCommit(trailingValue, trailingTrigger, row({ kind: 'tag', id: 't1', name: '镜头' }), true), {
    value: '前文  后文', caret: 3,
  })
})

function assistantReverse(value: string, caret: number): { before: string; after: string } {
  return { before: value.slice(0, caret), after: value.slice(caret) }
}

test('候选按键：组合期忽略，Esc 只关候选，Enter 选行，Shift+Enter 留给换行', () => {
  assert.equal(assistantCompletionKey({ key: 'Enter', isComposing: true }), 'ignore')
  assert.equal(assistantCompletionKey({ key: 'Escape', keyCode: 229 }), 'ignore')
  assert.equal(assistantCompletionKey({ key: 'ArrowDown' }), 'down')
  assert.equal(assistantCompletionKey({ key: 'ArrowUp' }), 'up')
  assert.equal(assistantCompletionKey({ key: 'Enter' }), 'pick')
  assert.equal(assistantCompletionKey({ key: 'Enter', shiftKey: true }), 'pass')
  assert.equal(assistantCompletionKey({ key: 'Escape' }), 'close')
  assert.equal(assistantCompletionKey({ key: 'Tab' }), 'tab-next')
  assert.equal(assistantCompletionKey({ key: 'Tab', shiftKey: true }), 'tab-prev')
  assert.equal(assistantCompletionKey({ key: 'a' }), 'pass')
})
