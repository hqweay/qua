import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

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

  assert.match(main, /import '\.\/styles\/assistant-chat\.css'\s*\nimport '\.\/styles\/assistant-quote-editor\.css'\s*\nimport '\.\/styles\/assistant-subagents\.css'/, '新样式在既有样式之后引入')
  assert.match(css, /\.ai-batch \.batch-shell\s*\{[^}]*position:\s*relative;[^}]*display:\s*flex;[^}]*flex-direction:\s*row;/, '面板住卡片内 shell 行流，不另开页面列')
  assert.match(css, /\.ai-batch \.batch-subagents\s*\{[^}]*flex:\s*0 0 auto;[^}]*width:\s*clamp\(260px, var\(--panel-width, 23%\), 55%\);/, '宽容器右栏可调宽，主列至少保留 45%')
  assert.match(css, /data-subagents='open'\] \.batch-delegated\s*\{[^}]*display: none/, '右栏展开时不重复占用输入区显示委派摘要')
  assert.match(css, /batch-subagent-row:is\(:hover, :focus-visible\)::after/, '悬停和键盘聚焦都可预览子任务')
  assert.match(css, /\.ai-batch\[data-subagents-layout='drawer'\] \.batch-subagents\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0 0 0 auto;[^}]*width:\s*min\(348px, 100%\);/, '窄容器改为卡片内右侧抽屉')
  assert.match(css, /\.ai-batch \.batch-subagents-scrim\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;/, '抽屉遮罩只在卡片内，不盖顶栏/其他槽')
  assert.doesNotMatch(css, /position:\s*fixed|#app|#dock-|#center-surface|var\(--c-/, '面板样式不碰三槽网格/主题色 token 直连')
  assert.doesNotMatch(overlays, /data-subagents|batch-subagents/, '三槽布局规则不认子智能体面板，槽宽/开关保持原样')
  assert.match(ui, /this\.main\.append\(this\.childBar, this\.chatWrap, this\.delegatedBox, this\.status, this\.footer, this\.questionPanelHost, this\.composer\)/, '只重排卡片内部列，子对话条/聊天/委派摘要/提问面板/输入区仍在主列')
  assert.match(ui, /this\.shell\.append\(this\.main, this\.subagentScrim, this\.subagentsView\.element\)/, '面板与遮罩挂在卡片内 shell')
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
  assert.match(view, /const elapsedValue = elapsedMs\(row, now\)[\s\S]*?formatWorkDuration\(elapsedValue\)/, '按真实起止/工具耗时显示真实耗时')
  assert.match(view, /row\.status === 'running'[\s\S]*?Math\.max\(0, now - row\.startedAt\)/, '运行中每秒按启动时间计算真实耗时')
  assert.match(view, /batch-subagent-model[\s\S]*?batch-subagent-preview/, '次行模型+结果摘要')
  assert.match(view, /preview\.dataset\.tone = preview\.error \? 'error' : 'text'/, '错误摘要标危险色')
  assert.match(view, /footer\.textContent = footerText\(nextModel\.counts\)/, '底部完成/失败/总计')
  assert.match(view, /ui\.ai\.subagentPanel\.summary', \{[\s\S]*?completed: counts\.completed,[\s\S]*?failed: counts\.failed,[\s\S]*?total: counts\.total,/, '合计文案包含完成/失败/总计')
  assert.match(css, /\.ai-batch \.batch-subagent-dot\[data-status='completed'\]\s*\{[^}]*var\(--ui-ok\)/, '完成状态点用成功 token')
  assert.match(css, /\.ai-batch \.batch-subagent-dot\[data-status='running'\]\s*\{[^}]*var\(--ui-accent\)/, '运行状态点用强调 token')

  // 详情钻取、返回、完整结果、停止按钮条件
  assert.match(view, /button\.addEventListener\('click', \(\) => \{\s*const latest = rowByKey\(row\.key\) \?\? row\s*if \(options\.onOpenChat\) options\.onOpenChat\(latest\)\s*else openDetail\(row\.key\)\s*\}\)/, '点击行直接打开独立子对话（无回调时回退详情）')
  assert.match(view, /backBtn\.addEventListener\('click', \(\) => closeDetail\(true\)\)/, '详情返回列表并还原焦点')
  assert.match(view, /const canStop = row\.canStop && current\.canCancel && row\.taskId !== undefined[\s\S]*?stopBtn\.hidden = !canStop/, '只有真实可取消的委派运行任务才画停止按钮')
  assert.match(view, /stopLabel\.textContent = t\(stopping \? 'ui\.ai\.subagentPanel\.stopping' : 'ui\.ai\.subagentPanel\.stop'\)/, '停止过程有禁用/进行中态')
  assert.match(view, /renderMarkdownInto\(resultBody, row\.result\)/, '详情与聊天共用 Markdown 渲染结果正文')
  assert.match(view, /errorBody\.textContent = row\.error/, '详情显示错误')
  assert.doesNotMatch(view, /window\.open|href\s*=/, '子对话走应用内真实路由，不造外链跳转')
  assert.match(ui, /const availability = this\.controls\.delegationAvailability\?\.\(\)/, '面板展示当前会话委派可用性')
  assert.match(view, /batch-subagents-notice[\s\S]*?notice\.hidden = false/, '不可用时就地提示原因与开启路径')
  assert.match(wiring, /delegationAvailability: \(\) => DelegationAvailability/, '会话运行时提供可用性判据')
  assert.match(wiring, /delegationAvailability: \(\) => activeRuntime\(\)\?\.delegationAvailability\(\)/, '装配层按活动会话取可用性')
  assert.match(ui, /onOpenChat: row => \{[\s\S]*?openChildThread\(row\)/, '卡片接线真实子对话打开回调')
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
})
