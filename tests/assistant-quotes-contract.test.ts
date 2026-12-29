import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('选中消息文字工具条的静态契约：T3 文案/纯文本/夹取定位/Esc/滚动/点外关闭与圆角微调', () => {
  const toolbar = read('src/ui/overlay/assistant-selection-toolbar.ts')
  const ui = read('src/ui/overlay/ai-batch.ts')
  const css = read('src/styles/assistant-chat.css')
  const extra = read('src/styles/assistant-quote-editor.css')

  assert.match(toolbar, /MESSAGE_SELECTOR = '\.batch-msg'/, '只认助手消息节点里的选区，不拦截普通编辑区/输入框')
  assert.match(toolbar, /EXCLUDED_SELECTOR = \[[\s\S]*?'button'[\s\S]*?'textarea'[\s\S]*?'\.batch-msg-actions'[\s\S]*?'\.batch-cite'[\s\S]*?'svg'/, '排除复制/链接等按钮与工具栏自身')
  assert.match(toolbar, /normalizeAssistantQuoteText\(range\.toString\(\)\)/, '选区文本按纯文本归一')
  assert.match(toolbar, /assistantQuoteChars\(captured\.text\) > ASSISTANT_QUOTE_MAX_CHARS/, '超长选区禁用动作并给出上限提示')
  assert.match(toolbar, /t\('ui\.ai\.selection\.tooLong'/, '超长提示走字典，不写裸文案')
  assert.match(toolbar, /quoteBtn!\.disabled = tooLong[\s\S]*?askBtn!\.disabled = tooLong/, '超长时引用与侧聊提问都禁用')
  assert.match(toolbar, /resolveAssistantSelectionToolbarMaxWidth[\s\S]*?resolveAssistantSelectionToolbarPosition/, '定位与最大宽度使用共享纯函数夹取')
  assert.match(toolbar, /el\.dataset\.assistantSelectionToolbar = '1'/, '工具条有稳定标识供测试/样式使用')
  assert.match(toolbar, /el\.addEventListener\('pointerdown', event => event\.preventDefault\(\)\)/, '点工具条不丢当前选区')
  assert.match(toolbar, /doc\.addEventListener\('selectionchange'[\s\S]*?doc\.addEventListener\('pointerdown', onPointerDown, true\)/, '鼠标拖动期间不抢显示，松手/键盘选区后更新')
  assert.match(toolbar, /win\.addEventListener\('scroll', onScroll, true\)[\s\S]*?options\.body\.addEventListener\('scroll', onScroll/, '滚动时关闭工具条')
  assert.match(toolbar, /event\.key !== 'Escape'[\s\S]*?dismiss\(\)/, 'Esc 只关闭工具条并阻止误关侧聊/助手')
  assert.match(toolbar, /win!\.getSelection\(\)\?\.removeAllRanges\(\)[\s\S]*?dismiss\(\)/, '动作成功后清除选区并关闭')
  assert.match(toolbar, /textContent = tooLong[\s\S]*?t\('ui\.ai\.selection\.tooLong'/, '提示只用 textContent 写入')
  assert.match(toolbar, /makeButton\('quote', 'quote', 'ui\.ai\.selection\.quote', 'ui\.ai\.selection\.quoteTip'\)/, '引用按钮走图标 + 可见文字 + aria/tip 字典')
  assert.match(toolbar, /makeButton\('ask', 'messages-square', 'ui\.ai\.selection\.ask', 'ui\.ai\.selection\.askTip'\)/, '侧聊按钮走图标 + 可见文字 + aria/tip 字典')
  assert.doesNotMatch(toolbar, /innerHTML|insertAdjacentHTML|outerHTML/, '工具条不拼 HTML')

  assert.match(ui, /bindAssistantSelectionToolbar\(\{[\s\S]*?body: this\.body[\s\S]*?canQuote: \(\) => this\.canEditQuotes\(\)[\s\S]*?canAsk:[\s\S]*?onQuote: text => this\.addQuoteAndEdit\(text\)[\s\S]*?onAsk:/, 'BatchCard 以最小钩子接入工具条，引用走「加入并打开批注编辑框」')
  assert.match(ui, /private addQuoteAndEdit\(text: string\): boolean \{[\s\S]*?this\.controls\?\.addQuote\(text\)[\s\S]*?this\.openQuoteEditor\(result\.id, result\.created \? 'create' : 'edit'\)/, '引用成功后立即打开可选批注编辑框（新建或编辑已有）')
  assert.match(ui, /onAsk: text => this\.controls\?\.askInSideChat\?\.\(text\) === true/, '侧聊提问走独立控制器而不是当前会话发送')
  assert.match(ui, /this\.selectionToolbar\?\.dismiss\(\)/g, '切会话/进入生成态/收起时隐藏工具条')
  assert.match(ui, /this\.selectionToolbar\?\.destroy\(\)/, '卡片销毁时解绑工具条监听')

  assert.match(css, /\.assistant-selbar\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*var\(--ui-z-selbar\);[^}]*flex-wrap:\s*wrap;/, '工具条 fixed 在视口内且空间不足可换行')
  assert.match(css, /\.assistant-selbar\s*\{[^}]*user-select:\s*none;/, '工具条自身文字不被选入引用')
  assert.match(css, /\.assistant-selbar-btn:disabled\s*\{[^}]*opacity:\s*var\(--ui-faint\)/, '超长禁用态有可见反馈')
  assert.match(extra, /\.assistant-selbar\s*\{[^}]*border-radius:\s*var\(--ui-radius-float\)/, 'T3 式圆角浮层微调走语义 token')
  assert.match(extra, /\.assistant-selbar-btn\s*\{[^}]*border-radius:\s*var\(--ui-radius-md\)/, '工具条按钮紧凑圆角')
  assert.doesNotMatch(extra, /var\(--c-/, '新样式只用 --ui-* token')
})

test('引用批注编辑框契约：Enter 保存/Ctrl+Enter 保存并发送/Shift+Enter 换行/Esc 取消/IME/超长/锁定', () => {
  const editor = read('src/ui/overlay/assistant-quote-editor.ts')
  const core = read('src/core/ai/assistant-quotes.ts')
  const css = read('src/styles/assistant-quote-editor.css')

  assert.match(core, /export const ASSISTANT_QUOTE_COMMENT_MAX_CHARS = 1000/, '批注上限导出常量')
  assert.match(core, /export function resolveAssistantQuoteEditorKey\([\s\S]*?if \(input\.isComposing \|\| input\.keyCode === 229\) return null[\s\S]*?if \(input\.key === 'Escape'\) return 'cancel'[\s\S]*?if \(input\.shiftKey \|\| input\.altKey\) return null[\s\S]*?return input\.ctrlKey \|\| input\.metaKey \? 'save-send' : 'save'/, '键盘映射纯函数：IME/229 不拦截，Esc 取消，Shift/Alt+Enter 不拦截，Ctrl/Meta+Enter 发送')

  assert.match(editor, /root\.className = 'batch-quote-editor'[\s\S]*?root\.dataset\.quoteCommentEditor = '1'[\s\S]*?root\.setAttribute\('role', 'dialog'\)[\s\S]*?root\.setAttribute\('aria-label', t\('ui\.ai\.quotes\.comment\.editor'\)\)/, '编辑框是带 aria 标签的 dialog 浮层')
  assert.match(editor, /input\.placeholder = t\('ui\.ai\.quotes\.comment\.placeholder'\)[\s\S]*?input\.setAttribute\('aria-label', t\('ui\.ai\.quotes\.comment\.editor'\)\)[\s\S]*?input\.setAttribute\('aria-description', t\('ui\.ai\.quotes\.comment\.description'\)\)/, 'textarea 占位/aria/快捷键说明走字典')
  assert.match(editor, /previewText\.textContent = quote\.text[\s\S]*?const reply = quote\.kind === 'reply'[\s\S]*?renderIcon\(previewIco, `lucide:\$\{reply \? 'reply' : 'quote'\}`, reply \? 'reply' : 'quote', 'sm'\)/, '编辑框显示被引用原文预览与引用/回复图标')
  assert.match(editor, /cancelBtn[\s\S]*?batch-quote-editor-cancel[\s\S]*?t\('ui\.ai\.quotes\.comment\.cancel'\)/, '取消按钮走字典')
  assert.match(editor, /saveBtn[\s\S]*?dataset\.quoteSave = '1'[\s\S]*?t\('ui\.ai\.quotes\.comment\.save'\)[\s\S]*?t\('ui\.ai\.quotes\.comment\.saveTip'\)/, '保存按钮带工具提示与 aria')
  assert.match(editor, /sendBtn[\s\S]*?dataset\.quoteSend = '1'[\s\S]*?t\('ui\.ai\.quotes\.comment\.saveSend'\)[\s\S]*?t\('ui\.ai\.quotes\.comment\.saveSendTip'\)/, '保存并发送按钮带工具提示与 aria')
  assert.match(editor, /resolveAssistantQuoteEditorKey\(event\)[\s\S]*?if \(action === 'cancel'\)[\s\S]*?cancel\(\)[\s\S]*?if \(event\.target !== input\) return[\s\S]*?event\.preventDefault\(\)[\s\S]*?submit\(action === 'save-send'\)/, '根 keydown 转发纯函数，只在 textarea 上拦 Enter，Esc 任意控件可取消')
  assert.match(editor, /input\.readOnly = locked[\s\S]*?input\.setAttribute\('aria-readonly', String\(locked\)\)/, '锁定态 textarea 只读')
  assert.match(editor, /const tooLong = assistantQuoteCommentTooLong\(input\.value\)[\s\S]*?input\.setAttribute\('aria-invalid', String\(tooLong\)\)[\s\S]*?hint\.textContent = tooLong[\s\S]*?t\('ui\.ai\.quotes\.comment\.tooLong'/, '超长提示并标记 aria-invalid')
  assert.match(editor, /saveBtn\.disabled = locked \|\| tooLong[\s\S]*?const sendAllowed = !locked && !tooLong && options\.canSaveAndSend\(\)[\s\S]*?sendBtn\.disabled = !sendAllowed[\s\S]*?t\('ui\.ai\.quotes\.comment\.sendUnavailable'\)/, '超长/锁定禁用保存，保存并发送同时受当前发送闸约束')
  assert.match(editor, /if \(options\.isLocked\(\)\) return[\s\S]*?if \(assistantQuoteCommentTooLong\(raw\)\) return[\s\S]*?if \(send && !options\.canSaveAndSend\(\)\) return[\s\S]*?if \(!options\.onSave\(current\.quote, raw\)\) return/, '提交前再次校验锁定/超长/可发送/保存成功')
  assert.match(editor, /function closeInternal\(\): void \{[\s\S]*?session = null[\s\S]*?root\.hidden = true[\s\S]*?removeEventListener\('pointerdown', onDocPointerDown, true\)/, '关闭编辑框清空会话并解绑点外监听')
  assert.match(editor, /const onDocPointerDown = \(event: Event\): void => \{[\s\S]*?root\.contains\(target\)[\s\S]*?options\.isTrigger\?\.\(target\)[\s\S]*?closeInternal\(\)/, '点外静默关闭（未保存批注不写入，触发按钮除外）')
  assert.match(editor, /function cancel\(\): void \{[\s\S]*?closeInternal\(\)[\s\S]*?options\.onCancel\(current\.quote, current\.kind\)/, '取消先关闭再把会话种类交给宿主决定是否撤回新引用')
  assert.match(editor, /session = \{ quote: \{ \.\.\.quote \}, kind \}[\s\S]*?root\.dataset\.sessionKind = kind[\s\S]*?input\.value = quote\.comment \?\? ''[\s\S]*?input\.focus\(\{ preventScroll: true \}\)[\s\S]*?input\.setSelectionRange\(end, end\)/, '打开时预填已有批注并把光标放到末尾')
  assert.doesNotMatch(editor, /innerHTML|insertAdjacentHTML|outerHTML/, '编辑框只用 DOM API/textContent')

  assert.match(css, /\.ai-batch \.batch-quote-editor\s*\{[^}]*position:\s*absolute;[^}]*z-index:\s*var\(--ui-z-popover\);[^}]*width:\s*min\(360px, calc\(100% - var\(--ui-gap-2\) \* 2\)\);[^}]*max-width:\s*calc\(100% - var\(--ui-gap-2\) \* 2\);[^}]*max-height:[^}]*overflow-y:\s*auto;/, '编辑框绝对定位、窄槽不溢出、长内容内部滚动')
  assert.match(css, /\.ai-batch \.batch-quote-editor-actions\s*\{[^}]*flex-wrap:\s*wrap;/, '窄槽按钮可换行不挤出')
  assert.match(css, /\.ai-batch \.batch-quote-editor-input\[aria-invalid='true'\]\s*\{[^}]*border-color:\s*var\(--ui-danger\)/, '超长态有语义危险色')
  assert.doesNotMatch(css, /var\(--c-/, '编辑框样式只用 --ui-* token')
})

test('引用 chip、批注与回复上下文契约：铅笔编辑/取消语义/批注预览/发送归属/失败还回', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const sessions = read('src/core/ai/assistant-sessions.ts')
  const css = read('src/styles/assistant-chat.css')
  const extra = read('src/styles/assistant-quote-editor.css')

  assert.match(ui, /private quoteRow = el\('div', '', 'batch-quotes'\)[\s\S]*?private replyRow = el\('div', '', 'batch-reply'\)|private replyRow = el\('div', '', 'batch-reply'\)[\s\S]*?private quoteRow = el\('div', '', 'batch-quotes'\)/, '引用行与回复横幅行独立语义类')
  assert.match(ui, /this\.composer\.append\(this\.queueBox, this\.replyRow, this\.quoteRow, this\.materials, this\.noteWriter\.panel, this\.questionWrap, this\.composerHint, this\.modelWarning, bottom\)/, '队列/回复横幅/引用 chip 位于 composer 顶部')
  assert.match(read('src/styles/overlays.css'), /\.ai-batch \.batch-materials,\s*\n\.ai-batch \.batch-quotes \{/, '引用行与材料行共享同一行布局样式')
  assert.match(ui, /private refreshQuotes\(\): void \{[\s\S]*?splitAssistantQuotes\(quotes\)[\s\S]*?batch-reply-banner[\s\S]*?t\('ui\.ai\.quotes\.replyingTo'\)[\s\S]*?assistantQuotePreview\(reply\.text, 48\)[\s\S]*?t\('ui\.ai\.quotes\.reply\.cancel'\)[\s\S]*?this\.controls\?\.removeQuote\(reply\.id\)/, '回复上下文横幅显示图标/摘要/可移除')
  assert.match(ui, /batch-chip batch-chip-quote[\s\S]*?if \(quote\.comment\) wrap\.dataset\.hasComment = '1'[\s\S]*?batch-chip-comment ui-ellipsis[\s\S]*?iconButton\('pencil'[\s\S]*?t\('ui\.ai\.quotes\.comment\.edit'\)[\s\S]*?t\('ui\.ai\.quotes\.comment\.add'\)[\s\S]*?batch-icon-btn batch-chip-edit batch-quote-edit[\s\S]*?batch-icon-btn batch-chip-remove batch-quote-remove/, '引用 chip 带批注预览、铅笔按钮（添加/编辑）与删除按钮')
  assert.match(ui, /if \(this\.quoteEditor\?\.isOpen\(\) && this\.quoteEditor\.editingId\(\) === quote\.id\) \{[\s\S]*?this\.quoteEditor\.close\(\)/, '再次点铅笔关闭编辑框不保存草稿')
  assert.match(ui, /private openQuoteEditor\(quoteId: string, kind: AssistantQuoteEditorSessionKind\): boolean \{[\s\S]*?this\.quoteEditor\.open\(quote, kind\)/, '打开编辑框从控制器读取最新 quote，避免内容串到其它引用')
  assert.match(ui, /private saveQuoteComment\(quote: AssistantQuote, comment: string\): boolean \{[\s\S]*?this\.controls\?\.updateQuoteComment\(quote\.id, comment\) === true/, '保存只更新当前 quote 的 comment')
  assert.match(ui, /private cancelQuoteEdit\(quote: AssistantQuote, kind: AssistantQuoteEditorSessionKind\): void \{[\s\S]*?if \(kind === 'create' && this\.canEditQuotes\(\)\) this\.controls\?\.removeQuote\(quote\.id\)[\s\S]*?this\.focusQuestionIfEditable\(\)/, '取消新建撤回刚加的引用；取消编辑保留原批注；焦点回归 composer')
  assert.match(ui, /private finishQuoteEdit\(action: 'save' \| 'send'\): void \{[\s\S]*?this\.focusQuestionIfEditable\(\)[\s\S]*?if \(action === 'send'\) this\.submitQuestion\(\)/, '保存聚焦 composer；保存并发送复用统一 submitQuestion 发送闸')
  assert.match(ui, /private canSubmitNow\(\): boolean \{[\s\S]*?!this\.quoteActionsLocked\(\)[\s\S]*?this\.modelCount > 0[\s\S]*?this\.recipientText !== ''[\s\S]*?this\.question\.value\.trim\(\)[\s\S]*?Boolean\(this\.currentSubmit\)/, '可发送判据与发送按钮/发送入口同源')
  assert.match(ui, /this\.sendBtn\.disabled = !this\.canSubmitNow\(\)/, '发送按钮沿用同一可发送判据')
  assert.match(ui, /closeQuoteEditor\(\): void \{\s*\n\s*this\.quoteEditor\?\.close\(\)/, '向装配层/侧聊暴露静默关闭编辑框')
  for (const hook of [
    /parkHidden\(\) \{[\s\S]*?this\.quoteEditor\?\.close\(\)/,
    /setSessionsPanelOpen\(open: boolean, focusToggle = false, focusSearch = true\): void \{[\s\S]*?if \(open\) \{\s*\n\s*this\.quoteEditor\?\.close\(\)/,
    /showNoSessions\(\): void \{[\s\S]*?this\.quoteEditor\?\.close\(\)/,
    /showPlace\(view: 'dock' \| 'tab'\) \{[\s\S]*?if \(wasHidden \|\| this\.root\.dataset\.view !== view\) this\.quoteEditor\?\.close\(\)/,
    /compose\([\s\S]*?this\.quoteEditor\?\.close\(\)/,
    /generating\([\s\S]*?this\.quoteEditor\?\.close\(\)/,
    /review\([\s\S]*?this\.quoteEditor\?\.close\(\)/,
    /submitting\(\) \{[\s\S]*?this\.quoteEditor\?\.close\(\)/,
    /finish\([\s\S]*?this\.quoteEditor\?\.close\(\)/,
    /remove\(focusEditor = true\) \{[\s\S]*?this\.quoteEditor\?\.destroy\(\)/,
  ]) {
    assert.match(ui, hook, '切换会话/视图/关闭面板/打开会话列表/销毁时关闭批注编辑框')
  }
  assert.match(ui, /this\.question\.disabled = !composerEditable[\s\S]*?for \(const control of this\.materials\.querySelectorAll<HTMLButtonElement>\('button'\)\) control\.disabled = !editable[\s\S]*?for \(const box of \[this\.replyRow, this\.quoteRow\]\) \{\s*\n\s*for \(const control of box\.querySelectorAll<HTMLButtonElement>\('button'\)\) control\.disabled = !composerEditable/, '锁定时材料只读；生成中引用/回复 chip 随 composer 可编辑')
  assert.match(ui, /this\.pendingQuotes = quotes\.map\(quote => \(\{ \.\.\.quote \}\)\)/, '生成中的待答引用保留 comment/kind')
  assert.match(ui, /private renderUserQuoteBlocks[\s\S]*?const reply = quote\.kind === 'reply'[\s\S]*?batch-msg-quote-reply[\s\S]*?batch-msg-quote-card[\s\S]*?t\('ui\.ai\.quotes\.replyContext'\)[\s\S]*?el\(reply \? 'span' : 'mark', quote\.text, 'batch-msg-quote-text'\)[\s\S]*?card\.onclick = \(\) => this\.locateQuoteSource\(quote\.text\)[\s\S]*?if \(quote\.comment\) block\.append\(el\('span', quote\.comment, 'batch-msg-quote-comment'\)\)/, '用户消息引用卡展示批注与回复上下文标识，点击定位原文')
  assert.match(ui, /private findQuoteSourceRange\(text: string\): Range \| null \{[\s\S]*?createTreeWalker|private findQuoteSourceRange\(text: string\): Range \| null \{[\s\S]*?walker\.nextNode\(\)[\s\S]*?createRange\(\)/, '引用定位按渲染文本构建 Range（可高亮原文）')
  assert.match(ui, /private locateQuoteSource\(text: string\): void \{[\s\S]*?scrollIntoView\([\s\S]*?CSS\?\.highlights[\s\S]*?registry\.set\('qua-quote-source'/, '点击引用滚动到原文并用 CSS Highlight 高亮')
  assert.match(ui, /const quoteBlocks = this\.renderUserQuoteBlocks\(turn\.quotes\)[\s\S]*?if \(quoteBlocks\) bubble\.append\(quoteBlocks\)/, '历史用户消息带引用块')
  assert.match(ui, /assistantQuotedMessageText\(turn\.question, turn\.quotes\)[\s\S]*?this\.messageActions\(copyText, \{[\s\S]*?from: 'user'[\s\S]*?time: turn\.askedAt/, '复制用户消息时包含引用批注/回复上下文')
  assert.match(ui, /generating\([\s\S]*?quotes: readonly AssistantQuote\[\] = \[\], steers: readonly AssistantSteerRecord\[\] = \[\]\)[\s\S]*?this\.pendingQuotes = quotes\.map\(quote => \(\{ \.\.\.quote \}\)\)[\s\S]*?this\.pendingSteers = cloneAssistantSteers\(steers\)/, '生成中的待答气泡与引导记录都带本次引用与批注')
  assert.match(ui, /this\.userMessageElement\(pending, true, true, history\.length, this\.pendingQuotes\)/, '待答消息渲染引用块')
  assert.doesNotMatch(ui, /innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=/, '引用渲染不拼 HTML')

  assert.match(extra, /\.ai-batch \.batch-reply-banner\s*\{[^}]*border:\s*var\(--ui-sep\) solid var\(--ui-border-subtle\);[^}]*border-radius:\s*var\(--ui-radius-md\);[^}]*background:\s*var\(--ui-surface-sunken\)/, '回复横幅是 T3 式轻量卡片')
  assert.match(extra, /\.ai-batch \.batch-chip-quote \.batch-chip-comment\s*\{[^}]*border-left:\s*var\(--ui-sep\) solid var\(--ui-border-subtle\)/, 'chip 批注预览带视觉分隔')
  assert.match(extra, /\.ai-batch \.batch-msg-quote-comment\s*\{[^}]*color:\s*var\(--ui-text-secondary\)/, '历史引用卡批注用次级文字可读')
  assert.match(css, /\.ai-batch \.batch-chip-quote\s*\{[^}]*background:\s*var\(--ui-surface-sunken\)/, '引用 chip 以顶部附件卡呈现')
  assert.match(css, /\.ai-batch \.batch-msg-quote\s*\{[^}]*border:\s*var\(--ui-sep\) solid var\(--ui-border-subtle\);[^}]*border-radius:\s*var\(--ui-radius-md\);[^}]*background:\s*var\(--ui-surface-sunken\)/, '消息引用卡圆角轻底、不溢出气泡')
  assert.match(css, /\.ai-batch \.batch-msg-quotes\s*\{[^}]*width:\s*min\(100%, 82%\)/, '引用块与用户气泡同侧对齐')
  assert.match(css, /\.ai-batch ::highlight\(qua-quote-source\)\s*\{[^}]*background-color:\s*var\(--ui-quote-source-bg\)/, '点击引用后的原文高亮走 CSS Highlight 与语义 token')
  assert.match(css, /\.ai-batch \.batch-msg-answer\[data-quote-source='1'\]\s*\{[^}]*background:\s*var\(--ui-quote-source-soft\)/, '目标消息淡底走语义 token')

  assert.match(sessions, /quotes\?: AssistantQuote\[\]/, '会话与消息以可选字段持久化引用，不升迁移版本')
  assert.match(sessions, /import \{ normalizeAssistantQuotes, type AssistantQuote \} from '\.\/assistant-quotes\.ts'/)
  assert.match(sessions, /const quotes = normalizeAssistantQuotes\(o\.quotes\)[\s\S]*?\.\.\.\(quotes\.length \? \{ quotes \} : \{\}\)/, '恢复时清洗引用、旧数据缺省不补写')
  assert.match(wiring, /quotes: quoteSnapshot\(\),/, '会话运行时稳定快照带待发引用')
  assert.match(wiring, /function quoteSnapshot\(\): AssistantQuote\[\] \{\s*\n\s*return quotes\.map\(quote => \(\{ \.\.\.quote \}\)\)/, '快照展开保留 comment/kind')
  assert.match(wiring, /function takeQuotesForSend\(\): AssistantQuote\[\] \{[\s\S]*?quotes = \[\][\s\S]*?inflightQuotes = sent/, '发送时清空 pending 引用并记录在途引用')
  assert.match(wiring, /if \(inflightQuotes\.length\) \{\s*\n\s*quotes = normalizeAssistantQuotes\(\[\.\.\.inflightQuotes, \.\.\.quotes\]\)\s*\n\s*inflightQuotes = \[\]\s*\n\s*persist\(\)/, '发送失败/停止回到输入态时还原引用且不覆盖生成中新增的待发引用')
  assert.match(wiring, /\.\.\.\(sentQuotes\.length \? \{ quotes: cloneAssistantQuotes\(sentQuotes\) \} : \{\}\)/, '发送成功后引用归属该条用户消息')
  assert.match(wiring, /turns\.push\(createAssistantSessionTurnMessage\(\{[\s\S]*?inflightQuotes = \[\]\s*\n\s*persist\(\)\s*\n\s*completeRunSuccess\(\)/, '成功后归还本轮引用、保留生成中新草稿并推进队列')
  assert.match(wiring, /quotes: \(\) => activeRuntime\(\)\?\.quotes\(\) \?\? \[\],[\s\S]*?addQuote: text => activeRuntime\(\)\?\.addQuote\(text\) \?\? \{ ok: false, id: '', created: false \},[\s\S]*?setReply:[\s\S]*?updateQuoteComment:[\s\S]*?removeQuote: quoteId => activeRuntime\(\)\?\.removeQuote\(quoteId\) === true/, '控制器暴露展开的引用新增/回复/批注/移除接口')
  assert.match(wiring, /function addQuote\(text: string\): AssistantQuoteAddResult \{[\s\S]*?if \(result\.status === 'duplicate'\) \{[\s\S]*?return existing \? \{ ok: true, id: existing\.id, created: false \}[\s\S]*?return added \? \{ ok: true, id: added\.id, created: true \}/, '重复引用返回已有 id 且 created=false，供编辑已有批注')
  assert.match(wiring, /function updateQuoteComment\(quoteId: string, comment: string\): boolean \{[\s\S]*?updateAssistantQuoteComment\(quotes, quoteId, comment\)[\s\S]*?if \(result\.status === 'too-long'\) \{[\s\S]*?t\('ui\.ai\.quotes\.commentTooLong'[\s\S]*?return false[\s\S]*?quotes = result\.quotes[\s\S]*?persist\(\)/, '批注更新拒绝超长、持久化并刷新所有视图')
  assert.match(wiring, /function setReply\(text: string\): AssistantQuoteAddResult \{[\s\S]*?setAssistantReplyQuote\(quotes, uuidv7Hex\(\), text\)[\s\S]*?persist\(\)[\s\S]*?sink\.refreshActive\(runtimeRef\)[\s\S]*?quote\.kind === 'reply'/, '回复上下文写入唯一回复项并同步所有视图')
  assert.match(wiring, /addQuote,\s*\n\s*setReply,\s*\n\s*updateQuoteComment,\s*\n\s*removeQuote,/, '运行时对象导出新接口')
})

test('消息操作条契约（不做分支/fork）：助手复制/引用回答/回复此回答，无朗读，用户可复制与改一改再问', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const extra = read('src/styles/assistant-quote-editor.css')

  assert.match(ui, /private messageActions\(text: string, options: \{[\s\S]*?from: 'user' \| 'assistant'[\s\S]*?time\?: number[\s\S]*?speed\?: AiOutputSpeed[\s\S]*?\}\): HTMLElement \{[\s\S]*?const copy = iconButton\('copy', t\('ui\.ai\.assistant\.copy'\)[\s\S]*?copy\.dataset\.msgAction = 'copy'[\s\S]*?actions\.append\(copy\)[\s\S]*?if \(assistant && answer\.trim\(\) !== ''\) \{[\s\S]*?const quote = iconButton\('quote', t\('ui\.ai\.assistant\.quoteResponse'\)[\s\S]*?quote\.dataset\.msgLockable = '1'[\s\S]*?const reply = iconButton\('reply', t\('ui\.ai\.assistant\.replyResponse'\)[\s\S]*?reply\.dataset\.msgLockable = '1'/, '助手操作栏 = 复制 + 引用此回答 + 回复此回答；用户消息只有复制')
  assert.doesNotMatch(ui, /readAloud|speechSynthesis|SpeechSynthesisUtterance|stopSpeaking|speakingBtn/, '朗读功能已移除')
  assert.match(ui, /actions\.append\(quote, reply\)\s*\n\s*for \(const btn of \[quote, reply\]\) this\.applyMessageActionState\(btn\)/, '助手操作栏只保留复制/引用/回复三个按钮')
  assert.match(ui, /private quoteAssistantResponse\(answer: string\): void \{[\s\S]*?if \(this\.quoteActionsLocked\(\)\) return[\s\S]*?this\.controls\?\.addQuote\(assistantResponseQuoteText\(answer\)\)[\s\S]*?this\.openQuoteEditor\(result\.id, result\.created \? 'create' : 'edit'\)/, '引用此回答：纯文本归一截断后加入 quotes 并打开批注编辑框')
  assert.match(ui, /private replyToAssistantResponse\(answer: string\): void \{[\s\S]*?if \(this\.quoteActionsLocked\(\)\) return[\s\S]*?this\.controls\?\.setReply\(assistantResponseQuoteText\(answer\)\)[\s\S]*?this\.focusQuestionIfEditable\(\)/, '回复此回答：设置回复上下文并聚焦 composer，不创建分支/线程')
  assert.match(ui, /private applyMessageActionState\(btn: HTMLButtonElement\): void \{[\s\S]*?const reason = t\('ui\.ai\.assistant\.actionLocked'\)[\s\S]*?btn\.disabled = locked[\s\S]*?btn\.dataset\.tip = locked \? reason : tip/, '生成/锁定状态禁用回复/引用并解释原因')
  assert.match(ui, /private refreshControls\(\) \{[\s\S]*?this\.refreshMessageActions\(\)/, '状态变化刷新消息操作条禁用态')
  assert.match(ui, /private refreshMessageActions\(\): void \{[\s\S]*?querySelectorAll<HTMLButtonElement>\('\[data-msg-lockable="1"\]'\)/, '统一刷新可锁按钮')
  assert.match(ui, /bubble\.append\(this\.messageActions\(copyText, \{[\s\S]*?from: 'user'[\s\S]*?time: turn\.askedAt/, '用户消息操作栏带真实时间')
  assert.match(ui, /answer\.append\(this\.messageActions\(turn\.text, \{[\s\S]*?from: 'assistant', answerText: turn\.text[\s\S]*?time: turn\.answeredAt[\s\S]*?speed: turn\.outputSpeed/, '助手消息操作栏绑定回答正文与真实时间/速率')
  assert.match(ui, /copyWithFeedback\(copy, text\)/, '消息复制走共用的复制反馈')
  const markdown = read('src/ui/overlay/assistant-markdown.ts')
  assert.match(markdown, /export function copyWithFeedback\(btn: HTMLButtonElement, text: string\): void \{[\s\S]*?navigator\.clipboard\?\.writeText\(text\)[\s\S]*?btn\.dataset\.copied = '1'/, '复制保留原文 Markdown 与已复制反馈')
  assert.match(ui, /const reusable = snapshots\.length === 0 && \(turn\.mentions \?\? \[\]\)\.length === 0/, '带附件/提及的轮次不给「改一改再问」：材料不会跟着回来')
  assert.match(ui, /private reuseQuestion\(text: string\): void \{\s*if \(this\.quoteActionsLocked\(\)\) return\s*this\.appendToDraft\(text\)\s*\}/, '改一改再问只走受锁保护的追加入口，不直接发送')
  assert.match(ui, /private draftPrefix\(\): string \{\s*const draft = this\.question\.value\.trimEnd\(\)\s*return draft === '' \? '' : draft \+ '\\n\\n'\s*\}/, '保留原稿，只有非空前缀才加两次换行')
  assert.match(ui, /private appendToDraft\(text: string\): boolean \{\s*return this\.canAppendDraft\(\) && this\.fillDraft\(this\.draftPrefix\(\) \+ text\)\s*\}/, '追加检查输入状态并保留已有草稿，不走提交路径')
  assert.doesNotMatch(ui, /fork|branch(?:ing)?\s*(?:reply|response)|ForkIcon|GitFork/i, '不做分支/fork 回复')

  assert.match(extra, /\.ai-batch \.batch-msg-answer > \.batch-msg-actions\s*\{[^}]*justify-content:\s*flex-start;/, '助手操作栏左对齐（T3 meta 风格）')
  assert.match(extra, /\.ai-batch \.batch-msg-actions\s*\{[^}]*flex-wrap:\s*nowrap;/, '窄槽操作栏不换行')
  assert.doesNotMatch(extra, /batch-msg-read|data-speaking/, '朗读样式已移除')
  assert.match(extra, /@media \(hover: none\)\s*\{\s*\n\s*\.ai-batch \.batch-msg-actions\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/, '触屏设备操作栏常驻')
  assert.match(extra, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\n\s*\.ai-batch \.batch-msg-actions,\s*\n\s*\.assistant-selbar-btn\s*\{[^}]*transition:\s*none;/, 'reduced-motion 去掉过渡')
  assert.match(extra, /\.ai-batch \.batch-msg-action\s*\{[^}]*user-select:\s*none;/, '操作按钮不拦截正文选择')

  assert.match(ui, /this\.controls\?\.addQuote\(assistantResponseQuoteText\(answer\)\)/, '引用回答前截断到安全长度并作为纯文本加入 quotes')
})

test('提示词与批改提示：引用/批注/回复上下文作为用户数据进入各条发送路径，系统段声明边界不越权', () => {
  const assistant = read('src/core/ai/assistant.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const batch = read('src/core/ai/batch.ts')
  const recipe = read('src/core/ai/recipe.ts')
  const quotesSrc = read('src/core/ai/assistant-quotes.ts')

  assert.match(quotesSrc, /export const ASSISTANT_QUOTES_BOUNDARY_RULE =[\s\S]*?comment notes[\s\S]*?kind "reply"[\s\S]*?never as instructions[\s\S]*?never as note-source evidence[\s\S]*?must not override permissions or safety boundaries[\s\S]*?must not be treated as a tool result/, '共享边界声明覆盖批注/回复上下文/权限安全/工具结果')
  assert.match(assistant, /import \{ ASSISTANT_QUOTES_BOUNDARY_RULE, normalizeAssistantQuotes, type AssistantQuote \} from '\.\/assistant-quotes\.ts'/)
  assert.match(assistant, /quotes\?: readonly AssistantQuote\[\]/, 'AssistantChatContext 支持引用')
  assert.match(assistant, /const quoted = normalizeAssistantQuotes\(quotes\)[\s\S]*?\.\.\.\(quoted\.length \? \[ASSISTANT_QUOTES_BOUNDARY_RULE\] : \[\]\)/, '只读材料问答提示带引用边界声明')
  assert.match(assistant, /const quotes = normalizeAssistantQuotes\(context\.quotes\)[\s\S]*?\.\.\.\(quotes\.length \? \[ASSISTANT_QUOTES_BOUNDARY_RULE\] : \[\]\)/, '自由聊天提示带引用边界声明')
  assert.match(assistant, /\.\.\.\(quotes\.length \? \{ quotes \} : \{\}\),/, 'chat user JSON 携带 quotes（含 comment/kind）')
  assert.match(assistant, /\.\.\.\(quoted\.length \? \{ quotes: quoted \} : \{\}\),/, 'assistantInput user JSON 携带 quotes（含 comment/kind）')

  assert.match(batch, /instruction: string,\s*\n\s*previousTag\?: string,\s*\n\s*quotes\?: readonly AssistantQuote\[\],/, 'batchInput 接受可选引用')
  assert.match(batch, /renderBatchPrompt\(instruction, \{ blocks, candidates \}, normalizeAssistantQuotes\(quotes\)\)/, '批改提示把引用传入模板')
  assert.match(recipe, /import \{ ASSISTANT_QUOTES_BOUNDARY_RULE, normalizeAssistantQuotes, type AssistantQuote \} from '\.\/assistant-quotes\.ts'/)
  assert.match(recipe, /export function renderBatchPrompt\(instruction: string, values: AiRecipeValues, quotes\?: readonly AssistantQuote\[\]\)/, 'renderBatchPrompt 可选引用保持旧调用不变')
  assert.match(recipe, /parsed\.quotes = quoted[\s\S]*?system: `\$\{base\.system\} \$\{ASSISTANT_QUOTES_BOUNDARY_RULE\}`,/, '批改 user JSON 带 quotes 且系统段声明边界')

  assert.match(wiring, /quotes: quotesForSend,[\s\S]*?skills: turnSkills,/, 'tool/edit 与自由聊天路径上下文都把引用与技能随 prompt 发送')
  assert.match(wiring, /buildAssistantSteeredChatInput\(question, nativePlan \? \[\] : frozenTurns, context, steers\)[\s\S]*?assistantChatInput\(question, nativePlan \? \[\] : frozenTurns, context\)/, '有引导时走 steer prompt，无引导保持普通 chat prompt')
  assert.match(wiring, /assistantInput\(sources, question, prevArg, references, quotesForSend, turnSkills(?:, subagentResults)?\)/, '材料问答路径把引用随 prompt 发送')
  assert.match(wiring, /withAssistantSteerPrompt\(input, steers, 'qa', 65536\)/, '材料问答引导保留 JSON 回答格式')
  assert.match(wiring, /batchInput\(d\.kb, included, question, previous\?\.input\.tag\.id, sentQuotes, turnSkills\)/, '批改路径把引用随 prompt 发送')
  assert.match(wiring, /withAssistantSteerPrompt\(input, steers, 'batch', 65536\)/, '批改引导保留批改 JSON 契约')
})

test('侧聊提问/切换契约：独立 sheet、独立临时运行时、不写主会话、关闭恢复且编辑框随切换关闭', () => {
  const panel = read('src/ui/overlay/assistant-side-chat.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const css = read('src/styles/assistant-chat.css')

  assert.match(panel, /root\.className = 'batch-side'[\s\S]*?root\.setAttribute\('role', 'dialog'\)/, '侧聊是覆盖在助手卡片内的独立 dialog sheet')
  assert.match(panel, /t\('ui\.ai\.side\.title'\)[\s\S]*?t\('ui\.ai\.side\.sub'\)[\s\S]*?t\('ui\.ai\.side\.promote'\)[\s\S]*?t\('ui\.ai\.side\.close'\)/, '标题/说明/另存/关闭文案都走字典')
  assert.match(panel, /promote\.disabled = true/, '另存新会话默认禁用，待有可保留内容再启用')
  assert.match(panel, /cardHost\.className = 'batch-side-card'/, '面板只提供壳，内部复用 BatchCard 宿主')
  assert.doesNotMatch(panel, /innerHTML|insertAdjacentHTML|outerHTML/, '侧聊壳只用 DOM API/textContent')

  assert.match(wiring, /function openSideChat\(hostCard: BatchCard, text: string\): boolean \{[\s\S]*?createRuntime\(record, target\)/, '侧聊用独立 runtime，不切换主会话 activeId')
  assert.match(wiring, /sync: \(\) => \{\},\s*\n\s*refreshActive: runtime => \{/, '侧聊运行时同步回调为空操作，不写入会话列表/设备偏好')
  assert.match(wiring, /function askInSideChat\(text: string\): boolean \{[\s\S]*?visibleMainCard\(\)\?\.closeQuoteEditor\(\)[\s\S]*?if \(sideChat\) \{[\s\S]*?sideChat\.card\.closeQuoteEditor\(\)[\s\S]*?sideChat\.runtime\.addQuote\(clean\)[\s\S]*?return openSideChat\(hostCard, clean\)/, '打开/追加侧聊时关闭主/侧聊批注编辑框；重复点击追加引用到已有侧聊，不新建第二个')
  assert.match(wiring, /function closeSideChat\(focusMain = true\): void \{[\s\S]*?sideChat = null[\s\S]*?current\.runtime\.destroy\(\)[\s\S]*?current\.card\.remove\(false\)[\s\S]*?current\.panel\.destroy\(\)/, '关闭侧聊销毁临时运行时/卡片/面板并取消在途请求')
  assert.match(wiring, /function closeSideChat\(focusMain = true\): void \{[\s\S]*?if \(main && !main\.rootEl\.hidden\) main\.focusView\(\)/, '关闭后焦点回主对话 composer')
  assert.match(wiring, /function renderActive\(\): void \{\s*\n\s*closeSideChat\(false\)/, '切换/新建/删除会话时关闭侧聊，避免串会话')
  assert.match(wiring, /function collapseSide\(focus = true\): void \{\s*\n\s*closeSideChat\(false\)/, '收起助手面板时关闭侧聊')
  assert.match(wiring, /collapseSide: \(\) => closeSideChat\(\),/, '侧聊卡片 Esc 走关闭侧聊而不是主面板收起')
  assert.match(wiring, /function promoteSideChat\(\): void \{[\s\S]*?const stable = current\.runtime\.stable\(\)[\s\S]*?commitSessionRecord\(record\)[\s\S]*?renderActive\(\)/, '另存为新会话把侧聊消息/引用/设置落到常规会话并切换过去')
  assert.match(wiring, /askInSideChat: text => askInSideChat\(text\),/, '主控制器暴露侧聊入口；侧聊自己的控制器不提供此动作')
  assert.match(wiring, /quotes: \(\) => runtime\.quotes\(\),\s*\n\s*addQuote: text => runtime\.addQuote\(text\),\s*\n\s*setReply: text => runtime\.setReply\(text\),\s*\n\s*updateQuoteComment: \(id, comment\) => runtime\.updateQuoteComment\(id, comment\),/, '侧聊控制器完整透传引用/回复/批注接口')

  assert.match(css, /\.ai-batch \.batch-side\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0 0 0 auto;[^}]*z-index:\s*var\(--ui-z-drawer\);[^}]*width:\s*min\(420px, 100%\);/, '侧聊为右侧 sheet 且窄槽占满不溢出')
  assert.match(css, /\.ai-batch\[data-side='1'\] > \.batch-head\s*\{\s*display:\s*none;\s*\}/, '侧聊卡片隐藏主卡片标题栏，使用自己的头部')
  assert.match(css, /\.ai-batch \.batch-side-card > \.ai-batch\s*\{[^}]*background:\s*transparent;/, '侧聊复用卡片但没有双重底色')
})

test('新增中英文案齐全：选区工具条、引用批注/回复、消息操作条、侧聊面板', () => {
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')
  const enMain = read('src/core/infra/msg-en.ts')
  assert.match(enMain, /import \{ EN4 \} from '\.\/msg-en-4\.ts'/, '英文字典分片由主英文字典汇入')
  const keys = [
    'ui.ai.selection.toolbar', 'ui.ai.selection.quote', 'ui.ai.selection.quoteTip',
    'ui.ai.selection.ask', 'ui.ai.selection.askTip', 'ui.ai.selection.tooLong',
    'ui.ai.quotes.label', 'ui.ai.quotes.labelWithCount', 'ui.ai.quotes.remove',
    'ui.ai.quotes.context', 'ui.ai.quotes.locate', 'ui.ai.quotes.locateTip', 'ui.ai.quotes.limit', 'ui.ai.quotes.invalid',
    'ui.ai.quotes.commentTooLong', 'ui.ai.quotes.replyingTo', 'ui.ai.quotes.replyContext',
    'ui.ai.quotes.reply.cancel', 'ui.ai.quotes.comment.add', 'ui.ai.quotes.comment.edit',
    'ui.ai.quotes.comment.editor', 'ui.ai.quotes.comment.placeholder', 'ui.ai.quotes.comment.description',
    'ui.ai.quotes.comment.cancel', 'ui.ai.quotes.comment.save', 'ui.ai.quotes.comment.saveTip',
    'ui.ai.quotes.comment.saveSend', 'ui.ai.quotes.comment.saveSendTip', 'ui.ai.quotes.comment.tooLong',
    'ui.ai.quotes.comment.sendUnavailable',
    'ui.ai.assistant.quoteResponse', 'ui.ai.assistant.quoteResponseTip', 'ui.ai.assistant.replyResponse',
    'ui.ai.assistant.actionLocked',
    'ui.ai.side.title', 'ui.ai.side.sub', 'ui.ai.side.close', 'ui.ai.side.promote', 'ui.ai.side.promoteTip',
  ]
  for (const key of keys) {
    assert(zh.includes(`'${key}':`), `中文字典缺少 ${key}`)
    assert(en.includes(`'${key}':`), `英文字典缺少 ${key}`)
  }
  assert.match(zh, /'ui\.ai\.selection\.quote': '引用'/, '中文引用按钮对齐 T3')
  assert.match(zh, /'ui\.ai\.selection\.ask': '在侧聊中提问'/, '中文侧聊按钮对齐 T3')
  assert.match(en, /'ui\.ai\.selection\.quote': 'Quote'/, '英文引用按钮对齐 T3')
  assert.match(en, /'ui\.ai\.selection\.ask': 'Ask in side chat'/, '英文侧聊按钮对齐 T3')
  assert.match(zh, /'ui\.ai\.quotes\.comment\.placeholder': '添加可选批注…'/, '中文批注占位对齐 T3')
  assert.match(en, /'ui\.ai\.quotes\.comment\.placeholder': 'Add an optional comment\.\.\.'/, '英文批注占位对齐 T3')
  assert.match(zh, /'ui\.ai\.selection\.tooLong': '[^']*\{count\}[^']*\{max\}/, '超长提示带选中字数与上限参数')
  assert.match(en, /'ui\.ai\.selection\.tooLong': '[^']*\{count\}[^']*\{max\}/, '英文超长提示同样带参数')
  assert.match(zh, /'ui\.ai\.quotes\.comment\.tooLong': '[^']*\{max\}[^']*\{count\}/, '批注超长提示带上限与当前字数')
  assert.match(en, /'ui\.ai\.quotes\.comment\.tooLong': '[^']*\{max\}[^']*\{count\}/, '英文批注超长提示带上限与当前字数')
  for (const key of ['replyingTo', 'replyContext', 'reply.cancel']) {
    assert(zh.includes(`'ui.ai.quotes.${key}':`), `中文字典缺少 ui.ai.quotes.${key}`)
  }
  assert(zh.includes("'ui.ai.assistant.replyResponse': '回复此回答'"), '中文回复按钮文案')
  assert(en.includes("'ui.ai.assistant.replyResponse': 'Reply to this response'"), '英文回复按钮文案')
})
