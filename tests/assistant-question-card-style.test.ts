import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('提问内联作答面板与纯文本留痕：token 样式、折叠/取消、Alt 数字、提交纯文本', () => {
  const css = read('src/styles/assistant-questions.css')
  const ui = read('src/ui/overlay/assistant-questions.ts')
  const assistant = read('src/ui/overlay/ai-batch.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')

  assert.match(css, /\.batch-question-host\s*\{[^}]*margin:\s*0 var\(--ui-gap-4\) var\(--ui-gap-2\);/, '面板贴在输入框上方并保留窄栏间距')
  assert.match(css, /\.batch-question-panel\[data-collapsed='1'\]\s+\.batch-question-panel-body\s*\{[^}]*display:\s*none;/, '收起态只留标题行')
  assert.match(css, /\.batch-question-shortcut\s*\{[^}]*font-family:\s*var\(--ui-font-mono\);/, '选项右侧提供 Alt 数字提示')
  assert.match(css, /\.batch-question-option\.is-selected\s*\{[^}]*background:\s*var\(--ui-accent-soft\);/, '选中选项沿用软强调底')
  assert.match(css, /\.batch-msg-question-answer \.batch-user-bubble\s*\{[^}]*max-width:/, '提交后的纯文本问答复用用户气泡并放宽长文宽度')
  assert.match(css, /@container assistant-main \(width < 460px\)[\s\S]*?\.batch-question-panel-body\s*\{[^}]*padding:/, '窄栏压缩面板内边距')
  assert.doesNotMatch(css, /var\(--c-/, '只用 --ui-* token')

  assert.match(ui, /export function formatQuestionCardPlainText/, '历史/提交后以纯文本拼接问题+回答')
  assert.match(ui, /formatAiQuestionAnsweredText\(card\.questions, card\.answers\)/, '纯文本使用共享回答格式')
  assert.match(ui, /dataset\.collapsed/, '面板暴露折叠状态')
  assert.match(ui, /Alt\+\$\{index \+ 1\}/, '每个选项显示 Alt+数字键位')
  assert.match(ui, /batch-question-cancel/, '面板有取消提问按钮')
  assert.match(ui, /batch-question-count/, '多问题显示 1/N 计数')

  assert.match(assistant, /private syncQuestionPanel\(/, '流式快照驱动输入框上方作答面板')
  assert.match(assistant, /private handleQuestionShortcutKey\(/, 'Alt+数字与选项快捷键在面板存活期间处理')
  assert.match(assistant, /this\.controls\?\.answerQuestion\(card\.id, answers\)/, '提交走协议实际回传，不只改本地展示')
  assert.match(assistant, /this\.controls\?\.cancelQuestion\?\.\(card\.id\)/, '取消提问回传协议 cancelled')
  assert.match(assistant, /private questionAnswerMessage\(/, '提交后以纯文本用户气泡显示并留在历史')
  assert.match(assistant, /this\.renderUserMessageBubble\(turn[\s\S]*?for \(const card of turn\.questions \?\? \[\]\)[\s\S]*?this\.questionAnswerMessage\(card, fresh\)/, '重开会话仍从已存提问卡渲染纯文本问答')
  assert.match(assistant, /this\.question\.readOnly = hasOptions && !customAllowed/, '仅选项题锁住自填框，其余复用 composer 输入')
  assert.match(assistant, /private answerSavedDraft/, '作答期间暂存原聊天草稿')

  assert.match(wiring, /function cancelQuestion\(id: string\): boolean/, '运行时取消提问只处理 pending 卡片')
  assert.match(wiring, /d\.respondQuestion\?\.\(id, \{ status: 'cancelled', reason: 'cancelled' \}\)/, '取消也回传主进程挂起表')
  assert.match(wiring, /card\.status = 'answered'[\s\S]*?d\.respondQuestion\?\.\(id, \{ status: 'answered', answers: parsed\.value \}\)/, '回答先归一校验再回传主进程')
})

test('侧边助手分割线与模型菜单推理底部：不挡拖宽、保留模式与权限', () => {
  const overlays = read('src/styles/overlays.css')
  const picker = read('src/ui/overlay/assistant-model-picker.ts')
  const assistant = read('src/ui/overlay/ai-batch.ts')

  assert.match(
    overlays,
    /#dock-right\[data-assistant='1'\]\s*>\s*\.ai-batch\[data-view='dock'\]\s*\{[^}]*border-inline-start:\s*var\(--ui-sep\)\s+solid\s+var\(--ui-border\);/, '右侧助手与编辑区之间有清晰细分割线',
  )
  assert.match(
    overlays,
    /#dock-left\[data-assistant='1'\]\s*>\s*\.ai-batch\[data-view='dock'\]\s*\{[^}]*border-inline-end:/, '左侧助手对称分割线',
  )
  assert.doesNotMatch(
    overlays,
    /#dock-right\[data-assistant='1'\]\s*>\s*\.dock-resize[^{]*\{\s*display:\s*none/, '分割线不隐藏/不拦截调宽手柄',
  )
  assert.match(overlays, /\.batch-reasoning-panel\s*\{[^}]*border-top:\s*var\(--ui-sep\)\s+solid\s+var\(--ui-border-subtle\);/, '推理强度恢复为模型菜单整体下方的独立横条')
  assert.doesNotMatch(overlays, /\.batch-reasoning-panel\s*\{[^}]*border-left:/, '推理强度不再占用右侧栏')
  assert.match(overlays, /\.batch-mode-side\s*\{[^}]*border-left:\s*var\(--ui-sep\)\s+solid\s+var\(--ui-border-subtle\);/, '模式区保留右侧栏')
  assert.match(picker, /layout\.append\(rail, modelPane, modeSide\)/, '模型菜单主布局保留提供方轨/模型列/模式右栏')
  assert.match(picker, /root\.append\(layout, reasoningPanel, issue\)/, '推理强度作为整体横条挂在模型菜单底部')
  assert.match(picker, /modePanel\.append\(modeHead, modeList, modeNote\)/, '保留原生模式区')
  assert.match(assistant, /this\.modelPermissionFooter\.append\(this\.permissionSlot\)/, '保留权限 footer')
})
