import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { subagentDurationText } from '../src/ui/overlay/assistant-work.ts'
import { findSubagentPanelRow, subagentDraft, subagentMatchesFilter } from '../src/ui/overlay/assistant-subagents.ts'
import type { SubagentPanelRow } from '../src/core/ai/subagent-panel.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

function row(status: SubagentPanelRow['status']): SubagentPanelRow {
  return {
    key: status, source: 'native', id: status, name: status, status, model: '', result: '', error: '',
    task: '', canStop: false, continuationMode: 'native',
  }
}

test('子任务只在完成后交付结果。失败或取消只取回任务，运行中和未报告结果保持原状', () => {
  const entry = { ...row('completed'), task: '检查出处', result: '第一行\n第二行', error: '旧报错' }
  assert.deepEqual(subagentDraft(entry), { kind: 'result', text: entry.result })
  assert.equal(subagentDraft({ ...entry, result: '  ' }), null)
  for (const status of ['failed', 'cancelled', 'interrupted'] as const) {
    assert.deepEqual(subagentDraft({ ...entry, status }), { kind: 'task', text: entry.task })
    assert.equal(subagentDraft({ ...entry, status, task: '' }), null)
    assert.equal(subagentDraft({ ...entry, status, source: 'tool' }), null, '工具参数不能作为原任务重试')
  }
  for (const status of ['running', 'unreported'] as const) assert.equal(subagentDraft({ ...entry, status }), null)
})

test('对话和侧栏共用子代理耗时，缺失时间和不足一秒时保留状态且不显示 0 秒', () => {
  const run = { ...row('running'), startedAt: 10_000 }
  assert.equal(subagentDurationText(run, 10_999), '')
  assert.equal(subagentDurationText(run, 11_000), '1 秒')
  assert.equal(subagentDurationText(row('completed'), 50_000), '')
  assert.equal(subagentDurationText({ ...row('failed'), durationMs: 9 }, 50_000), '')
  assert.equal(subagentDurationText({ ...row('completed'), durationMs: 61_000 }, 500_000), '1 分 1 秒')
})

test('面板筛选把中断任务归入失败，并让每种终态保持互斥', () => {
  const rows = (['running', 'completed', 'failed', 'interrupted', 'unreported', 'cancelled'] as const).map(row)
  assert.deepEqual(rows.filter(item => subagentMatchesFilter(item, 'running')).map(item => item.status), ['running'])
  assert.deepEqual(rows.filter(item => subagentMatchesFilter(item, 'completed')).map(item => item.status), ['completed'])
  assert.deepEqual(rows.filter(item => subagentMatchesFilter(item, 'failed')).map(item => item.status), ['failed', 'interrupted'])
  assert.deepEqual(rows.filter(item => subagentMatchesFilter(item, 'cancelled')).map(item => item.status), ['cancelled'])
  assert.deepEqual(rows.filter(item => subagentMatchesFilter(item, 'unreported')).map(item => item.status), ['unreported'])
  assert.equal(rows.filter(item => subagentMatchesFilter(item, 'all')).length, rows.length)
})

test('历史子代理用父运行消歧，精确 id 优先于合并委派的子会话回退', () => {
  const older = { ...row('completed'), key: 'old', id: 'same', parentRunId: 'run-old' }
  const delegated = {
    ...row('completed'), key: 'merged', source: 'delegated' as const, id: 'task-id',
    parentRunId: 'run-new', childSessionId: 'child-new',
  }
  const exact = { ...row('running'), key: 'exact', id: 'child-new', parentRunId: 'run-new' }
  const rows = [older, delegated, exact]
  assert.equal(findSubagentPanelRow(rows, 'same', 'run-old'), older)
  assert.equal(findSubagentPanelRow(rows, 'same', 'run-new'), undefined)
  assert.equal(findSubagentPanelRow(rows, 'child-new', 'run-new', 'child-new'), exact)
  assert.equal(findSubagentPanelRow(rows, 'missing', 'run-new', 'child-new'), delegated)
  assert.equal(findSubagentPanelRow(rows, 'same')?.key, 'old')
})

test('子智能体管理面板：标题入口含运行计数、宽并排窄抽屉、不碰 Qua 三槽', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const css = read('src/styles/assistant-subagents.css')
  const main = read('src/main.ts')
  const overlays = read('src/styles/overlays.css')

  assert.match(ui, /private subagentsToggleBtn!: HTMLButtonElement/, '标题栏持有子智能体入口')
  assert.match(ui, /iconButton\('bot', t\('ui\.ai\.subagentPanel\.toggle'\),[\s\S]*?'batch-icon-btn batch-subagents-toggle'\)/, '入口为头部动作按钮')
  assert.match(ui, /this\.subagentBadge\.textContent = running > 0 \? String\(running\) : ''/, '徽标显示真实运行中计数')
  assert.match(ui, /t\('ui\.ai\.subagentPanel\.toggleRunning', \{ n: running \}\)/, '运行计数进入可访问名称与悬停文案')
  assert.match(ui, /this\.subagentsToggleBtn\.setAttribute\('aria-expanded'/, '入口报告面板展开态')
  assert.match(ui, /this\.subagentsToggleBtn\.setAttribute\('aria-controls', this\.subagentPanelId\)/, '入口关联面板区域')
  assert.match(ui, /const SUBAGENT_PANEL_WIDE_MIN = 760/, '并排/抽屉按卡片容器宽度分流')
  assert.match(ui, /const wide = !narrowLayout\(\) && this\.root\.clientWidth >= SUBAGENT_PANEL_WIDE_MIN/, '窄窗与窄卡片走抽屉')
  assert.match(ui, /this\.root\.dataset\.subagentsLayout = next/, '布局模式写到卡片根，不依赖全局槽状态')
  assert.match(ui, /this\.root\.dataset\.subagents = open \? 'open' : 'closed'/, '开合只改卡片根状态')

  assert.ok(main.indexOf("'./styles/assistant-subagents.css'") > main.indexOf("'./styles/assistant-quote-editor.css'"), '面板样式跟在既有助手样式之后')
  assert.match(css, /\.ai-batch \.batch-shell\s*\{[^}]*position:\s*relative;[^}]*display:\s*flex;[^}]*flex-direction:\s*row;/, '面板住卡片内 shell 行流，不另开页面列')
  assert.match(css, /\.ai-batch \.batch-subagents\s*\{[^}]*flex:\s*0 0 auto;[^}]*width:\s*clamp\(260px, var\(--panel-width, 23%\), 55%\);/, '宽容器右栏可调宽，主列至少保留 45%')
  assert.match(css, /data-subagents='open'\] \.batch-delegated\s*\{[^}]*display: none/, '右栏展开时不重复占用输入区显示委派摘要')
  assert.doesNotMatch(css, /batch-subagent-row:is\(:hover, :focus-visible\)::after/, '列表已有摘要，不再用浮层重复遮挡内容')
  assert.match(css, /\.ai-batch\[data-subagents-layout='drawer'\] \.batch-subagents\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0 0 0 auto;[^}]*width:\s*min\(348px, 100%\);/, '窄容器改为卡片内右侧抽屉')
  assert.match(css, /\.ai-batch \.batch-subagents-scrim\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;/, '抽屉遮罩只在卡片内，不盖顶栏/其他槽')
  assert.doesNotMatch(css, /position:\s*fixed|#app|#dock-|#center-surface|var\(--c-/, '面板样式不碰三槽网格/主题色 token 直连')
  assert.doesNotMatch(overlays, /data-subagents|batch-subagents/, '三槽布局规则不认子智能体面板，槽宽/开关保持原样')
  assert.match(ui, /this\.main\.append\(this\.childBar, this\.chatWrap, this\.delegatedBox, this\.status, this\.footer, this\.questionPanelHost, this\.composer\)/, '只重排卡片内部列，子对话条/聊天/委派摘要/提问面板/输入区仍在主列')
  assert.match(ui, /this\.shell\.append\(this\.main, this\.subagentScrim\)/, '聊天列和抽屉遮罩挂在卡片内 shell')
  assert.match(ui, /this\.shell\.append\(this\.subagentsView\.element\)/, '子代理面板在控件绑定后挂进卡片 shell')
})

test('面板列表/详情/键盘/控制能力与聊天流摘要保留', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const view = read('src/ui/overlay/assistant-subagents.ts')
  const css = read('src/styles/assistant-subagents.css')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  // 数据接线：合并 turns + delegatedTasks + live；带库隔离与主动刷新
  assert.match(ui, /const child = this\.controls\.activeChildThread\?\.\(\) \?\? null\s+const delegatedTasks = child[\s\S]*?this\.delegatedTasks\.filter\(task => task\.taskId === child\.taskId\)[\s\S]*?buildSubagentPanelModel\(\{[\s\S]*?libraryId: this\.controls\.libraryId\?\.\(\) \?\? '',[\s\S]*?turns: this\.history,[\s\S]*?delegatedTasks,/, '面板从当前会话历史/当前库委派任务派生，子对话只看自身任务')
  assert.match(ui, /live: \{[\s\S]*?startedAt: live\.startedAt[\s\S]*?tools: live\.tools,[\s\S]*?subagents: live\.subagents/, '运行中快照实时接入融合模型')
  assert.match(ui, /this\.subagentLiveDirty = true/, '流式工具/子代理变化才刷新面板，不每 token 重建')
  assert.match(ui, /this\.controls\?\.refreshDelegatedTasks\?\.\(\)/, '运行中定时拉取真实委派状态')
  assert.match(wiring, /let delegatedTasksOwner = ''/, '委派列表按会话+库记录所有者')
  assert.match(wiring, /delegatedTasksOwner !== owner[\s\S]*?delegatedTasks = \[\][\s\S]*?card\.refreshDelegatedTasks\(delegatedTasks\)/, '切会话/换库先清旧任务再异步取新列表')
  assert.match(wiring, /delegatedTasks: \(\) => \{\s*const ownerId = delegationOwnerSessionId\(activeId\)\s*return ownerId !== null && d\.libraryId !== '' && delegatedTasksOwner === `\$\{ownerId\}\\0\$\{d\.libraryId\}` \? delegatedTasks : \[\]/, '读取门面也按当前会话/父会话+库复核，防跨库串行')

  // 两行列表与状态点 / 模型 / 摘要 / 错误 / 底部合计
  assert.match(view, /renderIcon\(avatar, 'lucide:bot'[\s\S]*?dot\.dataset\.status = row\.status/, '行图标+状态点')
  assert.match(view, /batch-subagent-name|batch-subagent-top/, '主行任务名+状态耗时')
  assert.match(view, /subagentDurationText\(row, now\)/, '列表与详情使用共享的子任务时间口径')
  assert.match(view, /batch-subagent-model[\s\S]*?batch-subagent-preview/, '次行模型+结果摘要')
  assert.match(view, /preview\.dataset\.tone = preview\.error \? 'error' : 'text'/, '错误摘要标危险色')
  assert.match(view, /footer\.textContent = footerText\(nextModel\.counts\)/, '底部完成/失败/总计')
  assert.match(view, /ui\.ai\.subagentPanel\.summary', \{[\s\S]*?completed: counts\.completed,[\s\S]*?failed: counts\.failed,[\s\S]*?total: counts\.total,/, '合计文案包含完成/失败/总计')
  assert.match(css, /\.ai-batch \.batch-subagent-dot\[data-status='completed'\]\s*\{[^}]*var\(--ui-ok\)/, '完成状态点用成功 token')
  assert.match(css, /\.ai-batch \.batch-subagent-dot\[data-status='running'\]\s*\{[^}]*var\(--ui-accent\)/, '运行状态点用强调 token')

  // 详情钻取、返回、完整结果、停止按钮条件
  assert.match(view, /handle\.button\.addEventListener\('click', \(\) => openDetail\(row\.key\)\)/, '点击行打开面板内的任务详情')
  assert.match(view, /openChatBtn\.addEventListener\('click', \(\) => \{\s*if \(!detailRow \|\| !options\.onOpenChat\) return\s*options\.onOpenChat\(detailRow\)\s*\}\)/, '继续子对话由详情中的显式动作触发')
  assert.match(view, /backBtn\.addEventListener\('click', \(\) => closeDetail\(true\)\)/, '详情返回列表并还原焦点')
  assert.match(view, /const canStop = row\.canStop && current\.canCancel && row\.taskId !== undefined[\s\S]*?stopBtn\.hidden = !canStop/, '只有真实可取消的委派运行任务才画停止按钮')
  assert.match(view, /stopLabel\.textContent = t\(stopping \? 'ui\.ai\.subagentPanel\.stopping' : 'ui\.ai\.subagentPanel\.stop'\)/, '停止过程有禁用/进行中态')
  assert.match(view, /createMarkdownStreamRenderer\(resultBody\)/, '详情与聊天共用增量 Markdown 渲染器')
  assert.match(view, /resultMarkdown\.update\(row\.result\)[\s\S]*?resultMarkdown\.finish\(row\.result\)/, '详情按真实终态结算表格')
  assert.doesNotMatch(view, /JSON\.stringify\(\[[^\]]*row\.result/, '计时刷新不再序列化子代理完整正文')
  assert.match(view, /errorBody\.textContent = row\.error/, '详情显示错误')
  assert.match(view, /if \(draft\?\.kind === 'result'\) options\.onInsertResult\?\.\(draft\.text\)/, '只允许完成结果插入笔记')
  assert.match(view, /if \(draft && !draftBtn\.hidden && !draftBtn\.disabled\) options\.onDraft\(draft\.text\)/, '只把允许取回的原文交给草稿入口')
  assert.match(view, /draftBtn\.hidden = room === null/, '不可编辑时不显示回填动作')
  assert.match(view, /draftBtn\.disabled = full[\s\S]*?draftLimit\.hidden = !full/, '同一个容量判据控制按钮和抽屉内说明')
  assert.match(ui, /ASSISTANT_SESSION_DRAFT_MAX - this\.draftPrefix\(\)\.length : null/, '容量扣除原文与分隔换行，锁定时不可写')
  assert.match(ui, /this\.fillDraft\(this\.draftPrefix\(\) \+ text\)/, '容量检查与回填共用实际的草稿前缀')
  assert.match(view, /insertResultBtn\.hidden = !options\.onInsertResult \|\| draft\?\.kind !== 'result'/, '未完成结果不显示笔记插入动作')
  assert.match(ui, /if \(this\.appendToDraft\(text\)\) this\.setSubagentPanelOpen\(false\)/, '只有成功追加草稿才关闭面板')
  assert.match(view, /planView\.update\(row\.plan, row\.status === 'running'\)/, '详情复用共享计划视图并传入真实活动态')
  assert.match(view, /findSubagentPanelRow\(model\.rows, id, parentRunId, childSessionId\)/, '历史子代理按父运行和子会话 ID 消歧')
  assert.match(view, /current\.canOpenChat === false/, '不支持继续子对话时隐藏动作，并纳入详情刷新签名')
  assert.match(view, /dataset\.filter = filter[\s\S]*?activeFilter = filter/, '状态筛选按钮更新实际筛选状态')
  assert.doesNotMatch(view, /window\.open|href\s*=/, '子对话走应用内真实路由，不造外链跳转')
  assert.match(ui, /const availability = this\.controls\.delegationAvailability\?\.\(\)/, '面板展示当前会话委派可用性')
  assert.match(view, /batch-subagents-notice[\s\S]*?notice\.hidden = false/, '不可用时就地提示原因与开启路径')
  assert.match(wiring, /delegationAvailability: \(\) => DelegationAvailability/, '会话运行时提供可用性判据')
  assert.match(wiring, /delegationAvailability: \(\) => activeRuntime\(\)\?\.delegationAvailability\(\)/, '装配层按活动会话取可用性')
  assert.match(ui, /onOpenChat: row => \{[\s\S]*?openChildThread\(row\)/, '卡片接线真实子对话打开回调')
  assert.match(ui, /\.\.\.\(openChildThread \? \{[\s\S]{0,400}openChildThread\(row\)[\s\S]{0,100}\} : \{\}\)/, '只有存在真实能力时才创建子对话动作')
  assert.match(ui, /canOpenChat: !child && typeof this\.controls\.openChildThread === 'function'/, '嵌套子对话刷新时隐藏不可用动作')
  assert.match(ui, /this\.subagentsView\.openAgent\(item\.id, runId, item\.childSessionId\)/, '流式子代理入口按父轮和子会话打开匹配详情')
  assert.match(wiring, /const allowDelegation = !internal && delegationAvailability\(\{[\s\S]*?nested: childThread !== undefined,[\s\S]*?\}\)\.available/, '子对话禁止嵌套委派且门禁与可用性同源')
  assert.match(wiring, /allow:\s*allowDelegation/, '委派请求显式透传 allowDelegation 门禁')
  assert.match(ui, /canCancel: typeof this\.controls\.cancelDelegatedTask === 'function'/, '能力由装配层是否提供取消决定')
  assert.match(ui, /row\.source !== 'delegated' \|\| !row\.canStop[\s\S]*?this\.controls\?\.cancelDelegatedTask/, '仅委派任务可调真实取消')
  assert.match(wiring, /cancelDelegatedTask: async taskId =>[\s\S]*?refreshDelegatedTasks\(\)[\s\S]*?if \(!ok\) d\.warn\(t\('ui\.ai\.subagentPanel\.stopFailed'\)\)/, '取消后刷新并失败提示')
  assert.match(ui, /this\.delegatedBox,/, '保留聊天流内既有委派任务摘要')
  assert.match(ui, /refreshDelegatedTasks\([\s\S]*?shown = isChild \? \[\] : tasks\.slice\(0, 8\)/, '聊天摘要在父会话按既有上限折叠，子对话内不重复展示 sibling 摘要')

  // 键盘与开合
  assert.match(ui, /this\.titleMenuOpen[\s\S]*?this\.sessionsPanelOpen[\s\S]*?this\.subagentPanelOpen[\s\S]*?this\.subagentsView\.closeDetail\(true\)\) this\.setSubagentPanelOpen\(false, true\)/, 'Esc 先退回列表再关闭面板，最后才收起助手')
  assert.match(ui, /subagentScrim\.addEventListener\('click', \(\) => this\.setSubagentPanelOpen\(false, true\)\)/, '抽屉遮罩点击关闭并归还焦点')
  assert.match(view, /event\.key !== 'ArrowDown'[\s\S]*?event\.key !== 'ArrowUp'[\s\S]*?event\.key !== 'Home'[\s\S]*?event\.key !== 'End'/, '列表支持方向键/Home/End 移动')
  assert.match(ui, /if \(open\) this\.subagentsView\.focusClose\(\)/, '打开后焦点进入面板')
  assert.match(ui, /else if \(focusToggle && !this\.root\.hidden\) this\.subagentsToggleBtn\.focus/, '关闭后焦点回到入口')
  assert.match(ui, /this\.stopSubagentTimer\(\)/, '隐藏/关闭时停掉刷新计时器')
  assert.match(view, /root\.hidden = !current\.open/, '开合真实收起面板区域')

  for (const key of [
    'title', 'toggle', 'toggleRunning', 'close', 'back', 'empty', 'stop', 'stopping', 'stopFailed',
    'summary', 'source.delegated', 'source.native', 'source.tool', 'section.task', 'section.error',
    'section.result', 'noResult', 'runningNoResult',
    'unavailable.delegationOff', 'unavailable.readOnly', 'unavailable.unsupportedRoute', 'unavailable.nested',
  ]) {
    assert.ok(zh.includes(`'ui.ai.subagentPanel.${key}'`), `中文字典缺 ui.ai.subagentPanel.${key}`)
    assert.ok(en.includes(`'ui.ai.subagentPanel.${key}'`), `英文字典缺 ui.ai.subagentPanel.${key}`)
  }
  const enNew = read('src/core/infra/msg-en.ts')
  for (const key of ['filter.all', 'filter.running', 'filter.completed', 'filter.failed', 'filter.cancelled', 'filter.empty', 'section.plan', 'insertResult', 'carryResult', 'retryTask', 'draftLimit']) {
    assert.ok(zh.includes(`'ui.ai.subagentPanel.${key}'`), `中文字典缺 ui.ai.subagentPanel.${key}`)
    assert.ok(enNew.includes(`'ui.ai.subagentPanel.${key}'`), `英文字典缺 ui.ai.subagentPanel.${key}`)
  }
})
