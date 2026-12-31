import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('生成中 composer 不冻结：键位走纯函数、草稿发送后清空并保持焦点，停止与引导/队列按钮分离', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')

  assert.match(ui, /assistantComposerKeyAction\(\{[\s\S]*?busy: this\.state === 'generating'[\s\S]*?ctrlKey: e\.ctrlKey[\s\S]*?metaKey: e\.metaKey[\s\S]*?shiftKey: e\.shiftKey[\s\S]*?isComposing: e\.isComposing[\s\S]*?keyCode: e\.keyCode[\s\S]*?repeat: e\.repeat/, 'textarea 键位交给纯函数分类')
  assert.match(ui, /if \(action === 'steer'\) \{\s*\n\s*if \(this\.state === 'generating'\) this\.requestSteer\(\)/, '生成中 Enter 走引导')
  assert.match(ui, /else if \(action === 'queue'\) \{\s*\n\s*if \(this\.state === 'generating'\) this\.requestQueue\(\)/, '生成中 Ctrl/Meta+Enter 走队列')
  assert.match(ui, /if \(this\.state === 'generating'\) \{\s*\n\s*this\.requestSteer\(\)/, '生成中主按钮触发引导')
  assert.match(ui, /private requestSteer\(\): void \{[\s\S]*?this\.controls\.steerDraft\(\)[\s\S]*?this\.afterConsumeDraft\(\)/, '引导成功清空草稿并复位焦点')
  assert.match(ui, /private requestQueue\(\): void \{[\s\S]*?this\.controls\.enqueueDraft\(\)[\s\S]*?this\.afterConsumeDraft\(\)/, '入队成功清空草稿并复位焦点')
  assert.match(ui, /private afterConsumeDraft\(\): void \{[\s\S]*?this\.question\.focus\(\{ preventScroll: true \}\)[\s\S]*?this\.question\.setSelectionRange\(0, 0\)[\s\S]*?this\.refreshControls\(\)/, '清空后保持输入框焦点与光标归位')
  assert.match(ui, /const composerEditable = editable \|\| this\.state === 'generating'[\s\S]*?this\.question\.disabled = !composerEditable/, '生成中 textarea 可用（@/# 补全随之可用）')
  assert.match(ui, /this\.stopBtn = el\('button', '', 'batch-send batch-stop'\)[\s\S]*?this\.stopBtn\.onclick = \(\) => \{\s*\n\s*if \(this\.state === 'generating'\) this\.stopFn\?\.\(\)/, '停止按钮独立于发送/引导按钮且生成中始终可点')
  assert.match(ui, /this\.queueBtn = el\('button', '', 'batch-send batch-queue-send'\)[\s\S]*?t\('ui\.ai\.batch\.queueSend'\)/, '队列按钮有独立可访问名称')
  assert.match(ui, /this\.composerHint\.textContent = t\('ui\.ai\.batch\.steerHint'\)/, '生成中可见 Enter 引导 / Ctrl+Enter 队列提示')
  assert.match(ui, /this\.setSendButton\('steer'\)/, '生成中主按钮为引导态')
  assert.match(ui, /t\('ui\.ai\.batch\.steer'\)[\s\S]*?t\('ui\.ai\.batch\.steerTip'\)/, '引导按钮 aria/tip 文案区分')
  assert.match(ui, /this\.stopBtn\.hidden = false[\s\S]*?this\.stopBtn\.disabled = !this\.stopFn/, '生成中停止入口可见可用')
  assert.match(ui, /const canAct = this\.canSendComposerDraft\(\)\s*\n\s*this\.sendBtn\.disabled = !canAct[\s\S]*?this\.queueBtn\.disabled = !canAct/, '有草稿才启用引导/入队按钮，空白不发不排队')
  assert.match(ui, /private canSendComposerDraft\(\): boolean \{[\s\S]*?this\.question\.value\.trim\(\) !== ''/, '空白草稿不能发送/入队')
  assert.match(ui, /this\.controls\?\.draftChanged\(this\.question\.value\)/, '生成中输入仍同步草稿到 runtime')
  assert.match(ui, /private submitQuestion\(\)[\s\S]*?const q = this\.question\.value\.trim\(\)[\s\S]*?this\.currentSubmit\(q\)/, '发送入口先 trim，草稿仍保存 textarea 原文')
  assert.match(wiring, /function createRuntime\([\s\S]*?function clearDraft\(\): void \{[\s\S]*?sink\.syncActiveDraft\(runtimeRef, draft\)[\s\S]*?function submitFromInput\(question: string\): void \{[\s\S]*?const text = question\.trim\(\)[\s\S]*?const draftAtSubmit = draft[\s\S]*?dispatchQuestion\(text,[\s\S]*?shouldClearAssistantDraftAfterSubmit\(question, draftAtSubmit, draft\)\) clearDraft\(\)/, '完整输入照常发送；仅当前 runtime 草稿与提交快照匹配时清除自己的会话草稿')
  assert.match(ui, /canQuote: \(\) => this\.canEditQuotes\(\) && Boolean\(this\.controls\?\.addQuote\)/, '生成中允许追加引用供队列/引导携带')
  assert.match(ui, /private canEditQuotes\(\): boolean \{\s*\n\s*return \(this\.state === 'input' \|\| this\.state === 'generating'\) && Boolean\(this\.controls\)/, '引用编辑在输入/生成中可用，其余阶段锁定')
  assert.match(wiring, /function quoteInputAllowed\(\): boolean \{[\s\S]*?if \(phase\.kind !== 'input' && phase\.kind !== 'generating'\) \{[\s\S]*?ui\.ai\.batch\.locked/, '运行时只在 input/generating 允许改引用，其它阶段保持锁定')
  assert.match(ui, /this\.refreshAttachments\(\)[\s\S]*?private refreshAttachments\(\) \{[\s\S]*?this\.attachmentsView\?\.refresh\(this\.state !== 'input' \|\| !this\.controls\)/, '生成中附件新增仍锁定')
  assert.match(ui, /this\.refreshReasoning\(\)[\s\S]*?private refreshReasoning\(\) \{[\s\S]*?this\.reasoningView\?\.refresh\(this\.state !== 'input' \|\| !this\.controls\)/, '生成中思考选择仍锁定')
  assert.match(wiring, /async function importLocalPaths[\s\S]*?if \(phase\.kind !== 'input'\)/, '附件导入 runtime 仍只允许空闲态')
})

test('引导语义契约：中断当前 run、取消挂起提问卡、保留原问题/后半上下文、忽略迟到响应且停止不互混淆', () => {
  const wiring = read('src/app/wiring/ai-batch.ts')

  assert.match(wiring, /if \(closed \|\| phase\.kind !== 'input' \|\| starting !== null\) return 'rejected'/, '启动异步准备期间重复发送被现有启动闸挡住')
  assert.match(wiring, /const runId = uuidv7Hex\(\)[\s\S]*?const run = phase = \{ kind: 'generating', run: meta \}[\s\S]*?if \(starting === runId\) starting = null/, 'run 进入 generating 后释放启动闸，否则引导重开会被旧请求自己的 starting 锁拒绝')
  assert.match(wiring, /\.finally\(\(\) => \{\s*\n\s*if \(starting === runId\) starting = null/, '旧请求的迟到 finally 不能清掉新请求的启动闸')

  assert.match(wiring, /function liveAnswer\(owner: LiveWork\)[\s\S]*?return liveSnapshotText\(owner\.stream, owner\.jsonMode, extractStreamingJsonAnswer, question\)/, '预览与打断共用当前轮的回复协议')
  assert.match(wiring, /function captureInterruptedLive\(\)[\s\S]*?const partial = liveAnswer\(owner\)\(\)\.trim\(\)[\s\S]*?cancelLiveCards\(owner, 'cancelled'\)[\s\S]*?stopLive\(\)/, '引导前只取可解析部分输出并取消挂起卡（cancelled）')
  assert.match(wiring, /function startSteer\([\s\S]*?if \(attachments\.length > 0\) \{[\s\S]*?ui\.ai\.attachments\.steerBlocked[\s\S]*?const meta = phase\.run[\s\S]*?const interrupted = captureInterruptedLive\(\)[\s\S]*?const steers = \[\.\.\.meta\.steers, steer\][\s\S]*?cancelGenerating = undefined[\s\S]*?d\.cancel\(meta\.runId\)[\s\S]*?phase = \{ kind: 'input' \}[\s\S]*?dispatchQuestion\(meta\.question, \{ quotes: turnQuotes, steers \}\)/, '引导先取快照、中止旧 run、再用原问题+累积引导同步开新轮')
  assert.match(wiring, /const steer: AssistantSteerRecord = \{[\s\S]*?text,[\s\S]*?\(sourceQuotes\.length \? \{ quotes: cloneAssistantQuotes\(sourceQuotes\) \} : \{\}\)[\s\S]*?\(interrupted\.partial !== '' \? \{ partial: interrupted\.partial \} : \{\}\)[\s\S]*?\(interrupted\.tools \? \{ tools: interrupted\.tools \} : \{\}\)[\s\S]*?\(interrupted\.questions \? \{ questions: interrupted\.questions \} : \{\}\)/, '引导记录携带文本、引用、部分输出、工具真实状态与已取消提问卡')
  assert.match(wiring, /interface GeneratingRunMeta \{[\s\S]*?question: string[\s\S]*?quotes: AssistantQuote\[\][\s\S]*?steers: AssistantSteerRecord\[\]/, '运行元数据用判别结构保存原问题/引用/累积引导')

  assert.match(wiring, /buildAssistantSteeredChatInput\(question, nativePlan \? \[\] : frozenTurns, context, steers\)/, '自由聊天/工具编辑引导走带 steer 字段的 prompt')
  assert.match(wiring, /withAssistantSteerPrompt\(input, steers, 'qa', 65536\)/, '材料问答 JSON 引导保留 JSON 格式与原字段')
  assert.match(wiring, /withAssistantSteerPrompt\(input, steers, 'batch', 65536\)/, '批改预览引导仍返回批改 JSON')
  assert.match(wiring, /turns\.push\(createAssistantSessionTurnMessage\(\{[\s\S]*?question, text: answer, sources: parsed\.sources,[\s\S]*?steers: cloneAssistantSteers\(steers\)/, '最终回答把原问题与引导一起归属同一条用户回合')
  assert.match(wiring, /question, text: answer, sources: \[\],[\s\S]*?steers: cloneAssistantSteers\(steers\)/, '自由聊天最终回答同样保留原问题与引导')
  assert.match(wiring, /restoreDraftIfEmpty\(assistantSteerTurnText\(meta\.question, meta\.steers\)\)/, '引导失败/停止时原问题与全部引导回到草稿，不只留最后一句')

  const lateChecks = wiring.match(/if \(phase !== run\) return/g) ?? []
  assert.ok(lateChecks.length >= 3, '三路 await d.ask 之后都以 phase 身份忽略迟到响应')
  assert.match(wiring, /bindLiveEvents\(runId, d\.onStream, \(\) => live === owner && phase === run,/, '流事件同时校验 live owner 与 phase，旧 run 事件不写入引导轮')
  assert.match(wiring, /cancelGenerating = undefined\s*clearPendingRun\(meta\.runId\)\s*d\.cancel\(meta\.runId\)/, '引导中止旧 runId')
  assert.match(wiring, /if \(phase !== run\) return\n\s*cancelGenerating = undefined/, '旧 run 返回后先检查 phase 再清理')
})

test('队列语义契约：仅在成功开始后出队、成功后 FIFO 推进、停止/失败暂停并保留/恢复条目、附件逐次确认', () => {
  const wiring = read('src/app/wiring/ai-batch.ts')

  assert.match(wiring, /function drainQueue\(\): void \{\s*\n\s*if \(closed \|\| phase\.kind !== 'input'\) return\s*\n\s*const head = assistantQueueReadyHead\(queue\)\s*\n\s*if \(!head\) return/, '自动推进前检查输入态与 armed 队首，防重入')
  assert.match(wiring, /const outcome = dispatchQuestion\(head\.text, \{[\s\S]*?quoteOwner: 'queue',[\s\S]*?queueItem: head,[\s\S]*?\}\)[\s\S]*?if \(outcome === 'started'\) \{\s*\n\s*queue = assistantQueueTake\(queue, head\.id\)\.state/, '只有发送真正开始才出队，被安全闸拦住时条目留在队列')
  assert.match(wiring, /else if \(outcome === 'confirm'\) \{\s*\n\s*setQueue\(assistantQueueMarkConfirming\(queue, head\.id\)\)/, '附件确认期间队列标记 confirming 不出队')
  assert.match(wiring, /else \{\s*\n\s*setQueue\(assistantQueueAfterOutcome\(queue, \{ kind: 'failed' \}\)\)/, '发送前校验被拒暂停队列不丢条目')
  assert.match(wiring, /function completeRunSuccess\(\): void \{\s*\n\s*compose\(\)\s*\n\s*if \(assistantQueueReadyHead\(queue\)\) \{\s*drainQueue\(\)/, '只在成功完成后 compose 再推进队列')
  assert.match(wiring, /function failRun\([\s\S]*?settleQueueAfterRun\(meta, kind\)[\s\S]*?compose\(message\)/, '失败/停止统一走 failRun 暂停队列，不自动发下一条')
  assert.match(wiring, /function settleQueueAfterRun\([\s\S]*?if \(meta\.originQueueItem\) \{\s*\n\s*queue = assistantQueueRestoreFront\(queue, meta\.originQueueItem, reason\)/, '队首启动后失败/停止的条目放回队首并保留引用快照')
  assert.match(wiring, /failRun\('', meta, 'stopped'\)/, '三路停止按钮都不自动启动队列/引导，草稿在空时恢复')
  assert.match(wiring, /function enqueueDraft\(\): boolean \{\s*\n\s*if \(closed \|\| phase\.kind !== 'generating'\) return false/, '入队只允许生成中')
  assert.match(wiring, /const item: AssistantQueueItem = \{[\s\S]*?text,[\s\S]*?\(quotes\.length \? \{ quotes: quoteSnapshot\(\) \} : \{\}\)[\s\S]*?if \(quotes\.length\) quotes = \[\]\s*\n\s*clearDraft\(\)\s*\n\s*setQueue\(assistantQueueEnqueue\(queue, item\)\)/, '入队快照引用、清空草稿并追加')
  assert.match(wiring, /function queueItemNow\(itemId: string\): boolean \{[\s\S]*?if \(closed \|\| queue\.confirming !== undefined\) return false[\s\S]*?if \(phase\.kind === 'generating'\) \{\s*\n\s*return startSteer\(item\.text, itemQuotes, \{ fromDraft: false, queueItemId: itemId \}\)/, '生成中任意队列条目可立即引导')
  assert.match(wiring, /if \(outcome === 'started'\) \{\s*\n\s*queue = assistantQueueTake\(queue, itemId\)\.state[\s\S]*?persist\(\)\s*\n\s*refreshQueueViews\(\)\s*\n\s*return true/, '空闲时立即发送条目，开始后才出队')
  assert.match(wiring, /function resumeQueue\(\): void \{[\s\S]*?if \(phase\.kind === 'generating'\) \{\s*\n\s*setQueue\(assistantQueueArm\(queue\)\)[\s\S]*?queue = assistantQueueArm\(queue\)\s*\n\s*drainQueue\(\)/, '继续队列：生成中只重新武装，空闲立即发队首')
  assert.match(wiring, /if \(removingConfirming\) consent = invalidateAttachmentConsent\(consent\)/, '删除等待确认的队列条目会撤销附件确认')

  assert.match(wiring, /if \(attachments\.length > 0\) \{\s*\n\s*if \(intent !== 'qa'\) \{[\s\S]*?const request = makeAttachmentSnapshot\(text\)[\s\S]*?consent = requestAttachmentConsent\(request\)\s*\n\s*compose\(\)\s*\n\s*return 'confirm'/, '队列发送遇到附件仍走逐次确认闸')
  assert.match(wiring, /function confirmAttachmentSend\(\): void \{[\s\S]*?confirmAttachmentConsent\([\s\S]*?const confirmingId = queue\.confirming[\s\S]*?askQuestion\(snapshot\.question, confirmingId !== undefined\s*\n\s*\? \{ quotes: cloneAssistantQuotes\(queued\?\.quotes \?\? \[\]\), quoteOwner: 'queue'/, '确认成功才启动队列条目并沿用其引用')
  assert.match(wiring, /if \(\(phase as Phase\)\.kind !== 'generating'\) \{\s*\n\s*if \(confirmingId !== undefined\) setQueue\(assistantQueueAfterOutcome\(queue, \{ kind: 'failed' \}\)\)/, '确认后启动失败保留队列条目并暂停')
  assert.match(wiring, /function cancelAttachmentSend\(\): void \{[\s\S]*?if \(queue\.confirming !== undefined\) \{\s*\n\s*queue = assistantQueueCancelConfirming\(queue, 'cancelled'\)[\s\S]*?compose\(\)/, '取消附件确认保留队列条目为暂停')
  assert.match(wiring, /function selectPermission\(mode: AssistantPermissionMode\): void \{[\s\S]*?invalidateConsent\(\)[\s\S]*?if \(phase\.kind === 'generating'\) \{[\s\S]*?settleQueueAfterRun\(meta, 'cancelled'\)/, '权限变化/失效取消当前轮并暂停队列，不静默丢条目')
  assert.match(wiring, /if \(phase\.kind === 'review' \|\| phase\.kind === 'conflict'\) \{[\s\S]*?queue = assistantQueueAfterOutcome\(queue, \{ kind: 'cancelled' \}\)/, '审阅阶段改权限取消队列自动推进')
  assert.match(wiring, /queue = assistantQueueAfterOutcome\(queue, \{ kind: 'review' \}\)/, '批改预览进入审阅时暂停队列，审阅/提交阶段不自动发下一条')
  assert.match(wiring, /queue = createAssistantQueue\(\)\s*\n\s*phase = \{ kind: 'closed' \}/, '销毁会话 runtime 清空队列，删除会话不残留')
})

test('队列 UI 契约：composer 顶部队列、纯文本安全、编辑/移除/立即引导/折叠展开与 aria/字典齐全', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const css = read('src/styles/assistant-chat.css')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  assert.match(ui, /this\.composer\.append\(this\.queueBox, this\.replyRow, this\.quoteRow, this\.materials, this\.noteWriter\.panel, this\.questionWrap, this\.composerHint, this\.modelWarning, bottom\)/, '队列面板位于 composer 顶部且不遮输入')
  assert.match(ui, /const QUEUE_VISIBLE_ROWS = 3/, '队列最多显示 3 条后折叠')
  assert.match(ui, /const visible = this\.queueShowAll \? view\.items : view\.items\.slice\(0, QUEUE_VISIBLE_ROWS\)/, '折叠按前三条渲染，展开显示全部')
  assert.match(ui, /t\(this\.queueShowAll \? 'ui\.ai\.queue\.collapse' : 'ui\.ai\.queue\.showAll', \{[\s\S]*?n: view\.items\.length/, '折叠/展开按钮走字典并显示条数')
  assert.match(ui, /private refreshQueue\(\): void \{[\s\S]*?const view = controls\.queue\(\)[\s\S]*?const sessionId = controls\.sessions\(\)\.activeId \?\? null[\s\S]*?this\.queueEditingId = null/, '队列视图按当前会话拉取快照，切会话重置编辑态')
  assert.match(ui, /private renderQueueItem\([\s\S]*?body\.append\(el\('div', item\.text, 'batch-queue-text'\)\)/, '队列文本只经 textContent 安全渲染')
  assert.doesNotMatch(ui, /innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=/, '队列/引导渲染不拼 HTML')
  assert.match(ui, /row\.setAttribute\('aria-label', t\('ui\.ai\.queue\.item', \{ n: index \+ 1, text: preview \}\)\)/, '队列条目有编号+摘要 aria-label')
  assert.match(ui, /box\.setAttribute\('aria-label', t\('ui\.ai\.queue\.label', \{ n: view\.items\.length \}\)\)/, '队列区域有 role=region + 条数 aria-label')
  assert.match(ui, /const editBtn = iconButton\('pencil', t\('ui\.ai\.queue\.edit', \{ text: preview \}\)/, '编辑按钮可达')
  assert.match(ui, /editBtn\.disabled = confirming/, '等待附件确认的条目禁止编辑')
  assert.match(ui, /const nowLabel = this\.state === 'generating'\s*\n\s*\? t\('ui\.ai\.queue\.steerNow', \{ text: preview \}\)\s*\n\s*: t\('ui\.ai\.queue\.sendNow', \{ text: preview \}\)/, '任意条目立即引导/发送文案区分当前状态')
  assert.match(ui, /this\.controls\.queueItemNow\(item\.id\)/, '逐条立即操作走控制器')
  assert.match(ui, /const removeBtn = iconButton\('x', t\('ui\.ai\.queue\.remove', \{ text: preview \}\)[\s\S]*?this\.controls\?\.removeQueueItem\(item\.id\)/, '移除按钮走控制器')
  assert.match(ui, /input\.addEventListener\('keydown', e => \{\s*\n\s*e\.stopPropagation\(\)[\s\S]*?if \(e\.key === 'Enter'\) \{\s*\n\s*e\.preventDefault\(\)\s*\n\s*save\(\)[\s\S]*?else if \(e\.key === 'Escape'\) \{\s*\n\s*e\.preventDefault\(\)\s*\n\s*cancel\(\)/, '就地编辑 Enter 保存 / Esc 取消并阻止冒泡误关面板')
  assert.match(ui, /this\.controls\.updateQueueItem\(item\.id, value\)/, '编辑保存走控制器')
  assert.match(ui, /view\.status === 'paused' && view\.confirming === undefined[\s\S]*?iconButton\('play', t\('ui\.ai\.queue\.resume'\)[\s\S]*?this\.controls\?\.resumeQueue\(\)/, '暂停队列显示「继续队列」恢复入口')
  for (const key of ['confirm', 'auto', 'paused.stopped', 'paused.failed', 'paused.cancelled', 'paused.review', 'paused.restored']) {
    assert.ok(ui.includes(`ui.ai.queue.${key}`), `暂停原因/确认态文案键存在：ui.ai.queue.${key}`)
  }
  assert.match(ui, /private queueStateText\(view: AssistantQueueState\): string \{[\s\S]*?return t\('ui\.ai\.queue\.paused\.confirm'\)[\s\S]*?return t\('ui\.ai\.queue\.auto'\)[\s\S]*?case 'stopped': return t\('ui\.ai\.queue\.paused\.stopped'\)[\s\S]*?case 'failed': return t\('ui\.ai\.queue\.paused\.failed'\)[\s\S]*?case 'cancelled': return t\('ui\.ai\.queue\.paused\.cancelled'\)[\s\S]*?case 'review': return t\('ui\.ai\.queue\.paused\.review'\)/, '暂停原因与确认态都有清晰说明')
  assert.match(ui, /t\('ui\.ai\.queue\.quotes', \{ n: quoteCount \}\)[\s\S]*?t\('ui\.ai\.queue\.attachments', \{ n: attachmentCount \}\)/, '队列行显示引用/附件摘要')
  assert.match(ui, /private appendSteerMessage\([\s\S]*?this\.steerInterruptedElement\(steer\)[\s\S]*?this\.userMessageElement\(steer\.text, false, pending, index, steer\.quotes, steer\.askedAt\)[\s\S]*?bubble\.dataset\.steer = '1'/, '引导消息按现有用户气泡样式排在原问题之后')
  assert.match(ui, /private steerInterruptedElement\(steer: AssistantSteerRecord\)[\s\S]*?createAssistantWorkView\([\s\S]*?renderQuestionCards\(steer\.questions \?\? \[\]\)[\s\S]*?renderMarkdownInto\(partial, steer\.partial \?\? ''\)/, '引导前部分输出/工具记录/已取消提问卡折叠可见')
  assert.match(ui, /for \(const steer of turn\.steers \?\? \[\]\) this\.appendSteerMessage\(list, steer, index, false\)/, '历史回合按原问题→引导→回答顺序渲染')
  assert.match(ui, /for \(const steer of this\.pendingSteers\) this\.appendSteerMessage\(list, steer, history\.length, true\)/, '生成中同样显示待发引导消息')

  const queueCss = css.slice(css.indexOf('/* 助手发送队列与引导'))
  assert.ok(queueCss.length > 100, '队列/引导样式已加入 assistant-chat.css')
  assert.doesNotMatch(queueCss, /var\(--c-/, '队列/引导样式只用 --ui-* token')
  assert.doesNotMatch(queueCss, /#[0-9a-fA-F]{3,8}\b/, '队列/引导样式不写死色值')
  assert.doesNotMatch(queueCss, /transition:|animation:/, '队列/引导样式不依赖过渡动效（reduced-motion 自动满足）')
  assert.match(queueCss, /\.ai-batch \.batch-queue\s*\{[^}]*min-width:\s*0;[^}]*max-height:[^}]*overflow-y:\s*auto;/, '队列限高可滚动且不横溢')
  assert.match(queueCss, /\.ai-batch \.batch-queue-text\s*\{[^}]*overflow-wrap:\s*anywhere;/, '队列文本窄槽自动换行不横溢')
  assert.match(queueCss, /\.ai-batch \.batch-queue-head\s*\{[^}]*min-width:\s*0;/, '队列头部可收缩不撑破 340 窄槽')

  const keys = [
    'ui.ai.batch.steer', 'ui.ai.batch.steerTip', 'ui.ai.batch.queueSend', 'ui.ai.batch.queueSendTip',
    'ui.ai.batch.steerHint', 'ui.ai.attachments.steerBlocked', 'ui.ai.steer.interrupted',
    'ui.ai.queue.label', 'ui.ai.queue.title', 'ui.ai.queue.item', 'ui.ai.queue.remove',
    'ui.ai.queue.edit', 'ui.ai.queue.editInput', 'ui.ai.queue.save', 'ui.ai.queue.cancel',
    'ui.ai.queue.steerNow', 'ui.ai.queue.sendNow', 'ui.ai.queue.steerNowTip', 'ui.ai.queue.sendNowTip',
    'ui.ai.queue.showAll', 'ui.ai.queue.collapse', 'ui.ai.queue.resume', 'ui.ai.queue.resumeTip',
    'ui.ai.queue.auto', 'ui.ai.queue.paused.stopped', 'ui.ai.queue.paused.failed',
    'ui.ai.queue.paused.cancelled', 'ui.ai.queue.paused.review', 'ui.ai.queue.paused.restored',
    'ui.ai.queue.paused.confirm', 'ui.ai.queue.confirming', 'ui.ai.queue.quotes', 'ui.ai.queue.attachments',
  ]
  for (const key of keys) {
    assert.ok(zh.includes(`'${key}':`), `中文字典缺少 ${key}`)
    assert.ok(en.includes(`'${key}':`), `英文字典缺少 ${key}`)
  }
  assert.match(zh, /'ui\.ai\.queue\.item': '[^']*\{n\}[^']*\{text\}/, '队列条目文案带编号与摘要参数')
  assert.match(en, /'ui\.ai\.queue\.item': '[^']*\{n\}[^']*\{text\}/, '英文队列条目文案带编号与摘要参数')
})
