import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

test('textarea 触发只在当前行认 @/#//，沿用边界与组合期规则', () => {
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
  assert.deepEqual(assistantTriggerAt('/bold', 5), { ch: '/', from: 0, to: 5, query: 'bold', tagAction: false })
  assert.deepEqual(assistantTriggerAt('前文 /usr', '前文 /usr'.length), {
    ch: '/', from: 3, to: 7, query: 'usr', tagAction: false,
  })
  assert.equal(assistantTriggerAt('1/2', 3), null, '分数/路径中的斜杠不算命令')
  assert.equal(assistantTriggerAt('https://x', 9), null, 'URL 里的斜杠不算命令')
  assert.equal(assistantTriggerAt('/usr/bin', 8), null, '多段路径不当命令')
  assert.equal(assistantTriggerAt('/bold ', 6), null, '空格结束斜杠命令')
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

test('助手 @ 补全使用完整长别名，不能错选前 20 字相同的页', () => {
  const alias = '项目边界审阅，范围（甲乙丙丁戊己庚辛壬癸）'
  const forest = [
    page('short', alias.slice(0, 20)),
    block('long', '描述', { _aliases: ['项目主名', alias], _lists: ['page'] }),
  ]
  const trigger = triggerOf('总结 @' + alias)
  assert.equal(trigger.query, alias)
  const rows = assistantCandidateRows(trigger.ch, trigger.query, { forest: () => forest })
  assert.deepEqual(rows[0]?.pick, { kind: 'page', id: 'long', name: alias, anchor: alias })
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
    kind: 'add', detail: { kind: 'blocks', ids: ['b1'] }, replacement: '@row ',
  })
  assert.deepEqual(assistantPickAction(blockTrigger, row({ kind: 'page', id: 'p1', name: '分镜' })), {
    kind: 'add', detail: { kind: 'page', ids: ['p1'] }, replacement: '@row ',
  })
  const tagMaterial = triggerOf('#镜')
  assert.deepEqual(assistantPickAction(tagMaterial, {
    ...row({ kind: 'tag', id: 't1', name: '镜头' }), label: '#镜头',
  }), {
    kind: 'add', detail: { kind: 'tag', ids: ['t1'] }, replacement: '@镜头 ',
  })
  assert.equal(assistantPickAction(tagMaterial, row({ kind: 'block', id: 'b1', name: '镜头' })), null, '普通 # 只接受标签行')
  assert.equal(assistantPickAction(tagMaterial, row({ kind: 'newTag', name: '镜头' })), null)

  const tagAction = triggerOf('挂 #镜，补状态', '挂 #镜'.length)
  assert.deepEqual(assistantPickAction(tagAction, row({ kind: 'tag', id: 't1', name: '镜头' })), {
    kind: 'complete-tag', replacement: '#镜头',
  })
  assert.equal(assistantPickAction(tagAction, row({ kind: 'block', id: 'b1', name: '镜头' })), null)

  const slashTrigger = triggerOf('/eg')
  assert.deepEqual(assistantPickAction(slashTrigger, {
    id: 'assistant/skill/codex:ego-browser', label: 'ego-browser', description: '浏览器', badge: 'Codex',
  }), { kind: 'complete-skill', replacement: '/ego-browser ' })
  assert.deepEqual(assistantPickAction(slashTrigger, {
    id: 'assistant/skill/codex:review', label: 'review', slash: 'codex:review', description: '审查', badge: 'Codex',
  }), { kind: 'complete-skill', replacement: '/codex:review ' }, '同名跨来源用带来源前缀的命令落地')
  assert.deepEqual(assistantCommit('/eg 打开页面', slashTrigger, {
    id: 'assistant/skill/codex:ego-browser', label: 'ego-browser',
  }, true), { value: '/ego-browser  打开页面', caret: '/ego-browser '.length })
  assert.deepEqual(assistantCommit('/rev', triggerOf('/rev'), {
    id: 'assistant/skill/codex:review', label: 'review', slash: 'codex:review',
  }, true), { value: '/codex:review ', caret: '/codex:review '.length }, '选中后文本实际写入并可被发送路径解析')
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
  assert.deepEqual(assistantCommit(value, trigger, blockRow, true), {
    value: '前文 @row \n后文保留', caret: '前文 @row '.length,
  })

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
    value: '前文 @row  后文', caret: '前文 @row '.length,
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

test('@ 选中候选项：在原位置保留可读 @名称引用，供退格删除，不再清空消失', () => {
  const value = '看看 @验收\n后文'
  const trigger = triggerOf(value, '看看 @验收'.length)
  const pageRow: Row = { id: 'row-page', label: '验收助手页', pick: { kind: 'page', id: 'p1', name: '验收助手页' } }
  assert.deepEqual(assistantPickAction(trigger, pageRow), {
    kind: 'add',
    detail: { kind: 'page', ids: ['p1'] },
    replacement: '@验收助手页 ',
  })
  assert.deepEqual(assistantCommit(value, trigger, pageRow, true), {
    value: '看看 @验收助手页 \n后文',
    caret: '看看 @验收助手页 '.length,
  })
  const blockRow: Row = { id: 'row-block', label: '空镜', pick: { kind: 'block', id: 'b1', name: '空镜' } }
  assert.deepEqual(assistantCommit('前文 @空', triggerOf('前文 @空'), blockRow, true), {
    value: '前文 @空镜 ',
    caret: '前文 @空镜 '.length,
  })
  assert.equal(assistantCommit('前文 @空', triggerOf('前文 @空'), blockRow, false), null, '事件未被接收不改文本')
})

test('补全抑制只在同位置生效：退格保留，换位置/重新输入/换草稿不吞第一次', () => {
  const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
  const completion = read('src/ui/overlay/assistant-completion.ts')
  const ui = read('src/ui/overlay/ai-batch.ts')
  assert.match(completion, /const sameCh = dismissed\.el === el && dismissed\.ch === trigger\.ch/, '同元素同触发字符作前置条件')
  assert.match(completion, /exactOrDeleting = sameCh\s*&&\s*trigger\.from === dismissed\.from/, '换位置首次输入不被旧 dismissed 吞掉')
  assert.match(completion, /token === dismissed\.prefix \|\| dismissed\.prefix\.startsWith\(token\)/, '同位置退格/原文保持抑制')
  assert.match(ui, /syncDraft\(value: string\) \{[\s\S]*?dismissAssistantCompletion\(true\)/, '草稿切换清掉旧草稿抑制态')
  assert.match(ui, /if \(sessionChange\) \{\s*this\.noteWriter\.close\(\)\s*dismissAssistantCompletion\(true\)\s*\}/, '切换会话关闭创作草稿，同时清掉旧会话的补全抑制态')
})

test('补全浮层收起：选中先关闭再派发添加；外点/空格/失焦/切视图收起，已完成引用不复发', () => {
  const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
  const completion = read('src/ui/overlay/assistant-completion.ts')
  const ui = read('src/ui/overlay/ai-batch.ts')
  const chooseAt = completion.indexOf('function choose(')
  const pickAt = completion.indexOf('function pickActive(')
  const chooseBody = completion.slice(chooseAt, pickAt)
  assert.ok(chooseAt >= 0 && pickAt > chooseAt)
  assert.ok(chooseBody.indexOf('dismissInserted(el, trigger, action.replacement)') < chooseBody.indexOf('el.dispatchEvent(event)'),
    '选中后先标记完成态/收起再派发添加事件，事件重绘不能重新点亮浮层')
  assert.ok(chooseBody.indexOf('closePopup()') < chooseBody.indexOf('el.dispatchEvent(event)'),
    '选中后立即关闭补全浮层')
  assert.match(completion, /addEventListener\('pointerdown', onPointerDown, true\)/, '外点用 pointerdown 捕获收起')
  assert.match(completion, /addEventListener\('mousedown', onPointerDown, true\)/, '保留 mousedown 兼容')
  assert.doesNotMatch(completion, /popup\.contains\(target\) \|\| target === current\.el/, '点 textarea 空白也算外点')
  assert.match(completion, /if \(e\.key === ' ' \|\| e\.key === 'Spacebar'\) \{\s*dismissCurrent\(\)/, '空格收起当前候选并抑制该触发串')
  assert.match(completion, /const onFocusOut = \(e: FocusEvent\): void => \{[\s\S]*?dismissCurrent\(\)/, '输入框失焦收起')
  assert.match(completion, /addEventListener\('focusout', onFocusOut, true\)/, '失焦监听挂载')
  assert.match(completion, /addEventListener\('blur', onWindowBlur\)/, '窗口失焦收起')
  assert.match(completion, /export function dismissAssistantCompletion\(\)/, '提供外部收起入口')
  const dismissCalls = ui.match(/dismissAssistantCompletion\(\)/g) ?? []
  assert.ok(dismissCalls.length >= 6, `隐藏/切会话/切视图/移除要调用统一收起入口，实际 ${dismissCalls.length}`)
  assert.match(ui, /parkHidden\(\)[\s\S]*?dismissAssistantCompletion\(\)/, '停车隐藏收起')
  assert.match(ui, /showPlace\(view: 'dock' \| 'tab'\) \{\s*dismissAssistantCompletion\(\)/, '切视图收起')
  assert.match(ui, /syncDraft\(value: string\) \{[\s\S]*?dismissAssistantCompletion\(true\)/, '会话草稿同步收起并清掉旧草稿抑制态')
  assert.match(ui, /compose\(chips:[\s\S]*?dismissAssistantCompletion\(\)/, '会话切换/重绘收起')
  assert.match(ui, /if \(sessionChange\) \{\s*this\.noteWriter\.close\(\)\s*dismissAssistantCompletion\(true\)\s*\}/, '切换会话关闭创作草稿，同时清掉旧会话的补全抑制态')
  assert.match(completion, /exactOrDeleting = sameCh\s*&&\s*trigger\.from === dismissed\.from\s*&&\s*\(token === dismissed\.prefix \|\| dismissed\.prefix\.startsWith\(token\)\)/, '已完成的 token 按同位置/当前 token 保持抑制；换位与 Esc 后继续输入重新筛选')
  const main = read('src/main.ts')
  assert.match(main, /setupAssistantCompletion\(\{[\s\S]*?skills: \(\) => skillsSnapshotNow\(\)\.skills,/, '主装配把实时技能快照喂给斜杠补全（单独敲 / 也弹候选）')
  assert.match(main, /void refreshFileSkillScan\(\)/, '启动时扫描本机技能目录，不等设置页刷新')
  assert.match(main, /bridge\.aiScanSkills\(\{ libraryId \}\)/, '主进程扫描带当前库归属（不接受渲染层路径）')
  assert.match(main, /aiReadSkillBody\(\{ source, id: skill\.id, libraryId \}\)/, '按需读正文同样带库归属，旧库请求可被拒绝')
  assert.match(main, /if \(seq !== fileSkillScanSeq \|\| libraryId !== desktopLibraryId\) return/, '迟到/旧库扫描结果不落缓存')
  assert.match(main, /LIBRARY_BRIDGE\?\.onLibraryChanged\?\.\(\s*\(info\) => \{[\s\S]*?void refreshFileSkillScan\(\)/, '切库后清空技能缓存并重扫')
  assert.match(main, /loadSkillBody: \(skill\) => loadSkillBodyFor\(skill\)/, '主装配提供按需技能正文读取')
  const batchLogic = read('src/app/wiring/ai-batch.ts')
  assert.match(batchLogic, /hydrateSelectedAgentSkills\(question, skills, d\.loadSkillBody\)/, '发送前只 hydrate 本轮选中的技能正文')
})

test('消息内 @ 引用是点击/键盘可达跳转按钮；无 id 降级不可点，复制文本不变', () => {
  const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
  const ui = read('src/ui/overlay/ai-batch.ts')
  const css = read('src/styles/assistant-chat.css')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  assert.match(ui, /const jumpLabel = t\('ui\.ai\.mention\.jump', \{ name: segment\.text \}\)/, '跳转提示文案走字典')
  assert.match(ui, /const token = el\('button', segment\.text, 'batch-msg-inline-token batch-msg-inline-token-mention batch-msg-mention-link'\)/, '有 id 的 @ mention 渲染为原生按钮（Enter/Space 可用）')
  assert.match(ui, /token\.type = 'button'/, '按钮不触发表单提交')
  assert.match(ui, /token\.dataset\.mentionId = id/, '携带 mention id')
  assert.match(ui, /token\.setAttribute\('aria-label', jumpLabel\)/, '有可读 aria-label')
  assert.match(ui, /token\.dataset\.tip = jumpLabel/, '有悬浮提示')
  assert.match(ui, /token\.addEventListener\('click', \(\) => \{\s*this\.locate\(id\)\s*\}\)/, '点击走现有 locate 跳转')
  assert.match(ui, /const token = el\('span', segment\.text, 'batch-msg-inline-token batch-msg-inline-token-mention'\)\s*\n\s*token\.dataset\.kind = segment\.mentionKind\s*\n\s*content\.append\(token\)/, '无 id 的 mention 降级为不可点 span')
  assert.match(ui, /const copyText = assistantQuotedMessageText\(turn\.question, turn\.quotes\)/, '复制仍取原文纯文本，不被按钮 DOM 改变')
  assert.match(css, /\.batch-msg-inline-token-mention\.batch-msg-mention-link:hover\s*\{[^}]*text-decoration:\s*underline;/, '链接有 hover 样式')
  assert.match(css, /\.batch-msg-inline-token-mention\.batch-msg-mention-link:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ui-focus-ring-color\);/, '链接有焦点可见样式（统一灰环）')
  assert.ok(zh.includes("'ui.ai.mention.jump'"), '中文跳转提示存在')
  assert.ok(en.includes("'ui.ai.mention.jump'"), '英文跳转提示存在')
})

test('聊天来源小块契约：编辑/已发 @ 跳转、出处圆点预览与跨库闸、附件预览', () => {
  const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
  const ui = read('src/ui/overlay/ai-batch.ts')
  const css = read('src/styles/overlays.css')
  const chat = read('src/styles/assistant-chat.css')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const sessions = read('src/core/ai/assistant-sessions.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  assert.match(ui, /token\.dataset\.mentionId = segment\.id/, 'composer 镜像的 @ token 携带 id')
  assert.match(ui, /const token = this\.mentionTokenAtPoint\(e\.clientX, e\.clientY\)[\s\S]*?this\.locate\(token\.id\)/, 'composer 点击 @ token 跳转原文而不改草稿')
  assert.match(ui, /const missingMentions = \(turn\.mentions \?\? \[\]\)\.filter\(item => item\.id !== '' && !usedMentions\.has\(item\.id\)\)/, '已发消息为未内联的材料引用补 chip')
  assert.match(ui, /private renderMessageMentionChip\(item: AssistantSessionMention, turn: AssistantTurn\)/, '材料引用 chip 走统一跳转')
  assert.match(ui, /assistantCitationLocatable\(source, turn\.libraryId, this\.controls\?\.libraryId\?\.\(\)\)/, '出处按已校验来源与当前库决定可点')
  assert.match(ui, /batch-cite-dot/, '出处小块带编号圆点')
  assert.match(ui, /showSourcePreview\(button, source, sourceNumber\)[\s\S]*?addEventListener\('focus'/, '悬停与键盘聚焦都预览来源')
  assert.match(ui, /this\.sourcePreviewEl && !this\.sourcePreviewEl\.hidden[\s\S]*?this\.hideSourcePreview\(\)/, 'Esc 先关来源预览')
  assert.match(ui, /if \(!leftovers\.length && !missingMentions\.length\) \{\s*\n\s*bubble\.append\(this\.messageActions/, '无剩余材料/附件时保持原有消息操作栏拼装')
  assert.match(css, /\.batch-source-preview\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*var\(--ui-z-tip\);/, '来源预览浮在视口层')
  assert.match(css, /\.ai-batch \.batch-cite-dot\s*\{[^}]*border-radius:\s*var\(--ui-radius-pill\);/, '来源圆点为圆形'
  )
  assert.match(chat, /\.batch-msg-user-refs\s*\{[^}]*display:\s*flex;/, '已发消息材料 chip 行样式存在')
  assert.match(wiring, /const sentAttachments: AssistantSessionMessageAttachment\[\] = noContext \? \[\] : attachments\.map\(item => \{/, '发送时快照附件')
  assert.match(wiring, /attachmentTextPreview\(item\.text\)/, '文本附件快照带短预览')
  assert.match(sessions, /preview\?: string/, '附件预览是可选持久字段')
  assert.match(sessions, /attachmentTextPreview\(text\(o\.preview\), 160\)/, '旧附件无 preview 不补造')
  assert.ok(zh.includes("'ui.ai.assistant.sourceOtherLibrary'") && en.includes("'ui.ai.assistant.sourceOtherLibrary'"), '跨库出处提示双语齐全')
  assert.ok(zh.includes("'ui.ai.mention.otherLibrary'") && en.includes("'ui.ai.mention.otherLibrary'"), '跨库引用提示双语齐全')
})
