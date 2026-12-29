import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  assistantWorkPhase,
  assistantWorkStatusLine,
  assistantWorkSummary,
  formatWorkDuration,
  splitReasoningParagraphs,
  toolIconName,
  toolStatusLabel,
  type AssistantWorkSnapshot,
} from '../src/ui/overlay/assistant-work.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

function snapshot(partial: Partial<AssistantWorkSnapshot> = {}): AssistantWorkSnapshot {
  return { text: '', reasoning: '', tools: [], active: false, ...partial }
}

test('内联工作块摘要：真实实时耗时、工具次数与完成态总耗时', () => {
  assert.equal(assistantWorkSummary(snapshot({ active: true, startedAt: 1_000 }), 1_000), '正在思考…')
  assert.equal(assistantWorkSummary(snapshot({ active: true, startedAt: 1_000 }), 13_400), '正在思考… 12 秒')
  assert.equal(assistantWorkSummary(snapshot({
    active: true,
    startedAt: 1_000,
    reasoning: '先想',
    tools: [{ id: 't1', name: 'qua_read', args: '', status: 'running', output: '' }],
  }), 13_400), '正在工作… 12 秒 · 1 步')

  const tools = [
    { id: 't1', name: 'qua_read', args: '', status: 'success' as const, output: 'ok' },
    { id: 't2', name: 'qua_update', args: '', status: 'success' as const, output: 'ok' },
  ]
  assert.equal(assistantWorkSummary(snapshot({ reasoning: '先核对', tools, workMs: 7_650 })), '已思考 7 秒 · 2 步')
  assert.equal(assistantWorkSummary(snapshot({ reasoning: '先核对', workMs: 7_650 })), '已思考 7 秒')
  assert.equal(assistantWorkSummary(snapshot({ tools, workMs: 7_650 })), '已工作 7 秒 · 2 步')
  assert.equal(assistantWorkSummary(snapshot({ workMs: 65_000 })), '已工作 1 分 5 秒')
  assert.equal(assistantWorkSummary(snapshot({ workMs: 0 })), '', '无内容且 0ms 不显示空耗时行')
  assert.equal(formatWorkDuration(59_999), '59 秒')
  assert.equal(formatWorkDuration(60_000), '1 分 0 秒')
})

test('正文已到达时显示正在回答，仍在执行的工具和待批请求有优先级', () => {
  const answer = snapshot({ active: true, startedAt: 1000, text: '| A | B |' })
  assert.equal(assistantWorkSummary(answer, 1500), '正在生成回答…')
  assert.equal(assistantWorkSummary(answer, 3400), '正在回答 · 2 秒')
  const tool = { id: 't', name: 'lookup', args: '', output: '', status: 'running' as const }
  assert.equal(assistantWorkSummary({ ...answer, tools: [tool] }, 3400), '正在工作… 2 秒 · 1 步')
  assert.equal(assistantWorkSummary({ ...answer, tools: [{ ...tool, status: 'success' }] }, 3400), '正在回答 · 2 秒')
  assert.equal(assistantWorkSummary({ ...answer, approvalTool: 'lookup' }, 3400), '等待批准：lookup')
})

test('等待用户回答时不重复宣称正在输出正文，答复后恢复本轮阶段', () => {
  const pending = snapshot({
    active: true, text: '| current |', startedAt: 1000,
    questionCards: [{ id: 'ask', status: 'pending', questions: [
      { question: 'Ready?', options: [{ label: 'Yes' }, { label: 'No' }], multiple: false, custom: false },
    ] }],
  })
  assert.equal(assistantWorkPhase(pending), 'question')
  assert.equal(assistantWorkSummary(pending, 3400), '等待你的回答…')
  assert.equal(assistantWorkStatusLine(pending, 3400), '等待你的回答…')
  assert.equal(assistantWorkPhase({ ...pending, active: false }), 'answer')
  assert.equal(assistantWorkPhase({ ...pending, questionCards: [{ ...pending.questionCards![0]!, status: 'answered' }] }), 'answer')
})

test('子代理运行计数按真实任务去重，状态行优先显示子代理而非父工具壳', () => {
  const task = { id: 'child-1', name: '调研', status: 'running' as const, text: '', toolId: 'call-1' }
  const wrapper = { id: 'call-1', name: 'spawn_agent', args: '{}', status: 'running' as const, output: '' }
  const value = snapshot({ active: true, startedAt: 1_000, tools: [wrapper], subagents: [task] })
  assert.equal(assistantWorkSummary(value, 13_400), '正在工作… 12 秒 · 1 步')
  assert.match(assistantWorkStatusLine(value, 13_400) ?? '', /调研/)
})

test('内联工作块状态行与工具状态文案来自真实事件', () => {
  assert.equal(assistantWorkStatusLine(snapshot({
    active: true,
    startedAt: 1,
    approvalTool: 'qua_update',
  }), 2_000), '等待批准：qua_update')
  assert.equal(assistantWorkStatusLine(snapshot({
    active: true,
    startedAt: 1,
    tools: [{ id: 't1', name: 'qua_read', args: '', status: 'running', output: '' }],
  }), 2_000), '正在调用 qua_read…')
  assert.equal(assistantWorkStatusLine(snapshot({ active: true, startedAt: 1, reasoning: '思考' }), 2_000), '正在思考…')
  assert.equal(assistantWorkSummary(snapshot({ active: true, startedAt: 1_000, notice: 'reconnecting' }), 13_400), '连接中断，正在重连…')
  assert.equal(assistantWorkStatusLine(snapshot({ active: true, startedAt: 1, notice: 'reconnecting' }), 2_000), '连接中断，正在重连…')
  assert.equal(toolStatusLabel('awaiting-approval'), '等待批准')
  assert.equal(toolStatusLabel('denied'), '已拒绝')
})

test('思考正文按空行分段且保留段内换行，不走 HTML 解析', () => {
  assert.deepEqual(splitReasoningParagraphs('第一段\n换行\n\n第二段\r\n\r\n\r\n第三段'), [
    '第一段\n换行',
    '第二段',
    '第三段',
  ])
  assert.deepEqual(splitReasoningParagraphs('  \n\t\n'), [])
  assert.deepEqual(splitReasoningParagraphs('<b>不是 HTML</b>\n\n<script>x</script>'), [
    '<b>不是 HTML</b>',
    '<script>x</script>',
  ])
})

test('工具行按类别选紧凑图标：命令行 terminal、读取/搜索/写入/网页/提问各有语义图标', () => {
  assert.equal(toolIconName('command_execution'), 'terminal')
  assert.equal(toolIconName('bash'), 'terminal')
  assert.equal(toolIconName('qua_read'), 'file-text')
  assert.equal(toolIconName('qua_search'), 'search')
  assert.equal(toolIconName('qua_update'), 'pencil')
  assert.equal(toolIconName('qua_web_fetch'), 'globe')
  assert.equal(toolIconName('qua_ask_user'), 'message-circle-question')
  assert.equal(toolIconName('mystery_tool'), 'wrench')
})

test('内联工作块取代详情面板：可折叠/键盘可达/增量更新/滚动到底部按钮契约', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const work = read('src/ui/overlay/assistant-work.ts')
  const css = read('src/styles/assistant-chat.css')
  const activityCss = read('src/styles/assistant-activity.css')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  assert.doesNotMatch(ui, /batch-details|detailsBtn|detailsPane|toggleDetails|refreshDetails|renderWorkDetails|renderWorkPanelContent/,
    '中心 tab 详情按钮/面板已移除')
  assert.doesNotMatch(wiring, /work:\s*\(\)\s*=>\s*activeRuntime\(\)/, 'controls 不再暴露详情用 work()')
  assert.doesNotMatch(read('src/ui/overlay/assistant-work.ts'), /batch-details|renderWorkDetails|renderWorkPanelContent/,
    '工作块不保留详情面板实现')

  assert.match(ui, /answer\.append\(view\.element\)/, '助手历史消息顶部渲染内联工作块')
  assert.match(ui, /createAssistantWorkView\(snapshot, \{[\s\S]*?open: this\.isWorkOpenAt\(index, false\)/, '历史消息按会话+轮次恢复展开状态')
  assert.match(ui, /this\.isWorkOpenAt\(this\.history\.length, snapshot\.active\)/, '生成中默认展开、完成后默认可折叠')
  assert.match(ui, /onToggle: next => this\.setWorkOpenAt\(this\.history\.length, next\)/, '流式用户折叠写入状态表')
  assert.match(ui, /this\.streamWorkView\.update\(snapshot, \{[\s\S]*?now: Date\.now\(\)/, '计时器只增量更新同一个工作块')
  assert.match(ui, /tickWorkTimer\([\s\S]*?\}, 1000\)|setInterval\([\s\S]*?1000\)/, 'live 计时器每秒刷新真实耗时')
  const compose = ui.slice(ui.indexOf('  compose(chips:'), ui.indexOf('  generating(_n:'))
  assert.match(compose, /this\.rememberReadingPosition\(\)[\s\S]*?this\.finishStreamAnswer\(\)\s*this\.resetStreamState\(\)[\s\S]*?this\.renderInputBody\(chips, completed\)/, '结算、重画消息之前先记录离开底部的阅读位置')
  assert.match(ui, /if \(this\.history\.length\) this\.restoreReadingPosition\(\)/, '返回已有会话优先恢复消息位置')
  assert.match(ui, /if \(!currentIds\.has\(id\)\) this\.readingPositions\.delete\(id\)/, '已删除会话不保留阅读位置')
  assert.match(ui, /scrollEndBtn\.dataset\.scrollToEnd = 'true'/, '滚动到底部按钮存在')
  assert.match(ui, /this\.body\.scrollHeight - this\.body\.scrollTop - this\.body\.clientHeight > 48/, '离开底部阈值 48px 才显示')
  assert.match(ui, /scrollTo\([\s\S]*?prefersReducedMotion\(\) \? 'auto' : 'smooth'/, '滚动到底部尊重 reduced-motion')
  assert.match(ui, /this\.body\.addEventListener\('scroll', this\.onChatScroll/, '滚动时同步按钮可见性')

  assert.match(work, /document\.createElement\(interactive \? 'button' : 'div'\)/, '头部用原生 button 支持 Enter/Space')
  assert.match(work, /head\.setAttribute\('aria-expanded', String\(expanded\)\)/, '折叠状态暴露 aria-expanded')
  assert.match(work, /if \(changed && next\.active && hasContent && openState && panelEl\.hidden === false\)/, '仅流式内容变化且展开时跟随内部滚动')
  assert.match(work, /node\.textContent = blocks\[index\]/, '思考正文用 textContent 安全渲染')
  assert.match(work, /panelEl\.scrollTop = panelEl\.scrollHeight/, '流式展开时内部滚动跟随到底')
  assert.doesNotMatch(work, /replaceChildren/, '流式更新不整块重建工作块/工具行')

  assert.doesNotMatch(css, /batch-details/, '详情面板样式移除')
  assert.match(css, /\.ai-batch \.batch-work\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/s, '思考/工作块不再套大卡片边框与底色')
  assert.match(css, /\.ai-batch \.batch-work-head\s*\{[^}]*display:\s*inline-flex;[^}]*color:\s*var\(--ui-text-secondary\);/s, '顶部为轻量单行摘要')
  assert.match(css, /\.ai-batch \.batch-work-reasoning\s*\{[^}]*border-inline-start:[^;]*;[^}]*color:\s*var\(--ui-text-secondary\);[^}]*font-size:\s*var\(--ui-fs-xs\);/s, '思考正文可读、低干扰，悬停时不困住滚动')
  assert.match(css, /\.ai-batch \.batch-tool\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/s, '工具行紧凑无卡片底')
  assert.match(css, /\.ai-batch \.batch-work-panel\s*\{[^}]*max-height:\s*min\(18rem, 45dvh\);[^}]*overflow-y:\s*auto;/, '面板最大高度与内部滚动')
  assert.match(css, /\.ai-batch \.batch-work-reasoning-p\s*\{[^}]*white-space:\s*pre-wrap;/, '思考正文保留换行')
  assert.match(css, /\.ai-batch \.batch-work-head\[aria-expanded='true'\] \.batch-work-chev\s*\{[^}]*transform:\s*rotate\(180deg\);/, '展开箭头只动 transform')
  assert.match(work, /workHeaderIcon\(/, '顶部图标按真实阶段切换')
  assert.match(work, /'terminal'/, '工具阶段用 terminal 图标')
  assert.match(work, /'wifi-off'/, '重连阶段用 wifi-off 图标')
  assert.match(work, /'brain'/, '思考阶段用 brain 图标')
  assert.match(css, /\.ai-batch \.batch-scroll-end\s*\{[^}]*position:\s*absolute;[^}]*justify-content:\s*center;[^}]*pointer-events:\s*none;/s, '回到底部悬浮在消息列下方，不挤压正文或拦截两侧点击')
  assert.match(css, /\.ai-batch \.batch-scroll-end-btn\s*\{[^}]*pointer-events:\s*auto;/, '滚动按钮本体可点')
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ai-batch \.batch-work-chev\s*\{[^}]*transition:\s*none;/, 'reduced-motion 关闭箭头过渡')
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ai-batch \.batch-tool\[data-status='running'\] \.batch-tool-ico\s*\{[^}]*animation:\s*none;/, 'reduced-motion 关闭工具旋转')
  assert.doesNotMatch(css, /var\(--c-/, '新样式只用语义 token')
  assert.match(work, /plan\?: AiPlan/, '快照保留当前结构化计划，不在此处渲染')
  assert.match(work, /onShowSubagents\?: \(\) => void/, '折叠摘要有明确的子代理面板回调')
  assert.match(work, /batch-work-agents-overview/, '折叠态包含单独的可点击活动摘要')
  assert.match(work, /item\.task\?\.trim\(\)/, '活动摘要优先显示真实任务预览')
  assert.match(work, /item\.model/, '展开子代理行显示真实模型')
  assert.match(work, /agentsOverview\.dataset\.running = String\(runningAgents\)/, '摘要提供运行中数量选择器')
  assert.match(work, /agentsOverview\.dataset\.failed = String\(failedAgents\)/, '摘要提供失败数量选择器')
  assert.match(activityCss, /\.ai-batch \.batch-work-agents-overview/, '活动样式限于助手聊天')
  assert.match(activityCss, /@media \(max-width: 34rem\)/, '窄面板使用紧凑宽度')
  assert.doesNotMatch(activityCss, /var\(--c-/, '活动样式只用语义 token')

  for (const key of ['reconnecting']) {
    assert.ok(zh.includes(`'ui.ai.work.${key}'`), `中文字典缺 ui.ai.work.${key}`)
    assert.ok(en.includes(`'ui.ai.work.${key}'`), `英文字典缺 ui.ai.work.${key}`)
  }
  assert.ok(zh.includes("'ui.ai.errConnectionInterrupted'"), '中文字典缺连接中断失败文案')
  assert.ok(en.includes("'ui.ai.errConnectionInterrupted'"), '英文字典缺连接中断失败文案')
  assert.ok(zh.includes("'ui.ai.chat.scrollToEnd'"), '中文字典缺滚动到底部')
  assert.ok(en.includes("'ui.ai.chat.scrollToEnd'"), '英文字典缺滚动到底部')
})

test('生成中不再重复显示普通“正在思考…”状态行；保留错误、重连与提问提示', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const overlays = read('src/styles/overlays.css')
  assert.doesNotMatch(ui, /assistantWorkStatusLine/, '普通进度状态行不再由工作块摘要重复提供给 composer 状态栏')
  assert.doesNotMatch(ui, /ui\.ai\.(assistant\.thinking|assistant\.progress|batch\.progress|attachments\.progress)/,
    '生成入口不再写普通思考/生成中进度文案')
  assert.match(ui, /this\.setStatus\(snapshot\.notice === 'reconnecting' \? t\('ui\.ai\.work\.reconnecting'\) : ''\)/,
    '流式更新保留断线提示，其余清空状态行')
  assert.doesNotMatch(ui, /ui\.ai\.question\.waiting/, '等待回答在工作栏只报一次')
  assert.match(read('src/ui/overlay/assistant-questions.ts'), /setAttribute\('aria-live', 'polite'\)/, '新问题向辅助技术播报')
  assert.match(ui, /this\.setStatus\(error, error \? 'error' : 'normal'\)/, '真实错误仍显示')
  assert.match(overlays, /\.ai-batch \[hidden\]\s*\{\s*display:\s*none !important;\s*\}/, '空状态行隐藏不占位')
})
