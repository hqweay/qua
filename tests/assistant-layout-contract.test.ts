import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('助手是槽的系统面（surface）：占满整槽（页签条让位）、底态摆放原样保留，中心标签页独立', () => {
  const overlays = read('src/styles/overlays.css')
  const rail = read('src/styles/assistant-rail.css')
  const dockRail = read('src/styles/dock-rail.css')
  const surface = read('src/app/wiring/surface.ts')
  const pages = read('src/app/wiring/pages.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const main = read('src/main.ts')
  const docks = read('src/app/wiring/docks.ts')
  const prefs = read('src/core/storage/prefs.ts')
  const face = read('src/core/views/utility-face.ts')

  assert.match(face, /\{ id: 'assistant',[^}]*surface: true \}/, '助手在工具面目录里声明为系统面')
  assert.doesNotMatch(overlays, /data-assistant='1'/, '不再有 data-assistant 专属接管规则：系统面统一由 data-surface 派生')
  assert.match(overlays, /\.dock\[data-surface='1'\]\s*>\s*\.dock-tabs\s*\{[^}]*display:\s*none;/, '系统面激活时页签条让位，助手不挂在某个页签下面')
  assert.match(overlays, /\.dock\[data-surface='1'\]\s*>\s*\.dock-stack\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*padding:\s*0;/, '系统面占满槽的内容区')
  assert.match(overlays, /\.dock\[data-surface='1'\]\s*>\s*\.dock-stack\s*>\s*\.dock-surface-host\s*\{[^}]*flex:\s*1 1 0;[^}]*min-height:\s*0;/, '系统面宿主占满槽的剩余高度')
  assert.match(dockRail, /body\[data-dock-rail='1'\]\[data-dock-surface-right='1'\]\s+#dock-rail-right\s*\{[^}]*display:\s*none;/, '右侧窄条同判据：右槽显示系统面时让位')
  assert.match(dockRail, /body\[data-dock-rail='1'\]\[data-dock-surface-right='1'\]\s+#app\s*\{[^}]*padding-inline-end:\s*0/, '右侧窄条让位时收回它留的边距')
  assert.match(docks, /const key = side === 'left' \? 'dockSurfaceLeft' : 'dockSurfaceRight'[\s\S]*?document\.body\.dataset\[key\] = '1'/, '窄条让位属性由装配层从同一系统面判据写出，不用大范围 :has()')
  assert.match(overlays, /#dock-right\s+\.dock-surface-host\s*>\s*\.ai-batch\[data-view='dock'\]\s*\{[^}]*border-inline-start:/, '侧边助手与编辑区之间的细线画在助手内缘')
  assert.doesNotMatch(overlays, /#dock-right\[data-assistant='1'\]\s*>\s*\.dock-resize[^{]*\{\s*display:\s*none/, '右槽宽度手柄必须保留给助手调宽')
  assert.match(overlays, /#center-surface\[data-face='assistant'\]\s*\{[^}]*overflow:\s*hidden;[^}]*padding:\s*0;/, '中心助手 tab 占满主区域表面宿主；非编辑面不预留编辑区抬头高度')
  assert.doesNotMatch(overlays, /--assistant-panel-width|\.ai-batch \.batch-resize|\.ai-batch\s*\{[^}]*position:\s*fixed/s, '助手不再用独立 fixed 浮层或自带的并排宽度变量/手柄')
  assert.doesNotMatch(rail, /body\.assistant-enabled #app/, '不再靠缩窄 #app 与右槽并排')
  assert.match(surface, /current\.face === 'assistant'/, '中心表面宿主接住助手工具面 tab')
  assert.match(surface, /deps\.mountAssistant\(host\)/, '中心助手 tab 挂载独立视图')
  assert.match(prefs, /surface\?: DockEntry/, '槽模型带运行时系统面一格')
  assert.doesNotMatch(docks, /dock-tabs\.hidden\s*=|tabsEl\.hidden\s*=/, '隐藏页签条由 data-surface 派生，不新增 DOM 隐藏位')
  assert.match(prefs, /left: \{ open: left\.open, width: left\.width, tabs: left\.tabs, activeTab: left\.activeTab \}/, '系统面不落盘：序列化只写 open/width/tabs/activeTab')
  assert.match(docks, /const surfaceOf = \(side: 'left' \| 'right'\): DockEntry \| null =>/, '槽装配按唯一判据读系统面')
  assert.match(docks, /function openAssistantDock\(\): void \{[\s\S]*?slot\.surface = \{ kind: 'utility', face: 'assistant' \}/, '显示助手＝给右槽挂上系统面（不动底态 tabs）')
  assert.match(docks, /function closeAssistantDock\(\): void \{[\s\S]*?delete slot\.surface/, '收起助手＝摘掉系统面（不关页签）')
  assert.match(docks, /function faceCard\([\s\S]*?case 'assistant':[\s\S]*?deps\.mountAssistantDock\(host\)/, '系统面的身体由槽的宿主节点接住会话视图')
  assert.match(docks, /openAssistantDock,\s*\n\s*closeAssistantDock,\s*\n\s*assistantDockActive,/, '槽装配导出助手系统面的开关与激活判据')
  assert.doesNotMatch(docks, /dock-rail-assistant|assistantBridge|paintRailAssistant/, '窄条不再有专属助手胶囊；助手也不是页签')
  assert.doesNotMatch(wiring, /sideState|assistantSideReduce|hideSideInPlace/, '助手不再有独立的接管状态机')
  assert.match(wiring, /let dockCard: BatchCard \| null = null/, '右槽系统面有独立视图实例')
  assert.match(wiring, /let tabCard: BatchCard \| null = null/, '中心助手标签页有独立视图实例')
  assert.match(wiring, /function expandSide[\s\S]*?d\.placement\.openDock\(\)/, '展开助手＝显示右槽助手系统面')
  assert.match(wiring, /function collapseSide[\s\S]*?d\.placement\.closeDock\(\)/, '退出助手＝收起系统面回到卡片面')
  assert.match(wiring, /function backToSidebar[\s\S]*?d\.placement\.closeTab\(\)/, '返回侧栏才关闭中心助手 tab 并保留侧面会话')
  assert.match(wiring, /function createView[\s\S]*?card\.bindAssistant\(controls\)/, '两个落点共享同一会话控制器与规范快照')
  assert.match(pages, /ref\.kind === 'utility' && ref\.face === 'assistant'/, '主副屏都按表面身份定位助手页签')
  assert.match(main, /tabExists: \(\) => splitTabs\.assistantId\(\) !== null/, '助手开关查询同一张页签')
  assert.match(main, /mountAssistant: assistant\.mountTab,/, '副屏复用同一个助手页签宿主入口')
})

test('助手系统面与槽开关共用同一条写路径：点页签/加卡自动切回卡片面，收起时把顺带打开的槽收回', () => {
  const wiring = read('src/app/wiring/ai-batch.ts')
  const main = read('src/main.ts')
  const view = read('src/app/commands/view.ts')
  const types = read('src/app/commands/types.ts')
  const docks = read('src/app/wiring/docks.ts')
  const prefs = read('src/core/storage/prefs.ts')

  assert.match(
    wiring,
    /interface AssistantPlacement \{[\s\S]*?openDock: \(\) => void[\s\S]*?closeDock: \(\) => void[\s\S]*?dockActive: \(\) => boolean[\s\S]*?\n\}/,
    '装配接口：助手系统面的显示/收起/激活判据',
  )
  assert.match(main, /placement: \{[\s\S]*?openDock: \(\) => openAssistantDock\(\),[\s\S]*?closeDock: \(\) => closeAssistantDock\(\),[\s\S]*?dockActive: \(\) => assistantDockActive\(\)/, '助手接槽装配的同一份系统面入口')
  assert.match(main, /const setDockOpen = \(side: 'left' \| 'right', open: boolean\): void => \{/, '侧槽开合写路径收成一处')
  assert.doesNotMatch(main, /toggleRightDock/, '右槽开关不再交给助手状态机')
  assert.doesNotMatch(types, /toggleRightDock/, 'ViewDeps 不再暴露 toggleRightDock')
  assert.match(view, /toggleDock: \(side\) => \{[\s\S]*?d\.setDockOpen\(side, !d\.axisSlotOpen\(side\)\)/, '两侧槽开关走同一条：取反屏幕可见性')
  assert.match(docks, /if \(!deps\.slotOpen\('right'\)\) surfaceOpenedSlot\.right = true/, '从关着的槽进入助手：记下这一笔')
  assert.match(docks, /if \(reopenWasClosed\) deps\.setDockOpen\('right', false\)/, '收起助手时把顺带打开的槽收回')
  assert.match(read('src/ui/overlay/ai-batch.ts'), /const opts = \{ preventScroll: true \}[\s\S]*?this\.question\.focus\(opts\)/, '滑入动画期间聚焦输入框不横向滚整页')
  assert.match(docks, /function activateSlotCardsTab[\s\S]*?clearSurface\(side\)/, '点任意页签即从系统面切回卡片面')
  assert.match(docks, /const cardTabOf = \(side: 'left' \| 'right'\): DockTab => \{\s*clearSurface\(side\)/, '往槽里加卡即从系统面切回卡片面')
  assert.match(prefs, /return \[prefs\.dock\.left, prefs\.dock\.right\]\.some\(\(slot\) => slot\.tabs\.some\(\(tab\) => tab\.full === true\)\)/, '窄条只认整面页签：系统面不参与')
  assert.match(wiring, /const toggle = \(\) => \{[\s\S]*?sideVisible\(\)[\s\S]*?collapseSide\(\)/, 'AI 图标切换系统面：再点收起助手面（不关页签）')
  assert.match(main, /const label = t\(state\.open \? 'ui\.ai\.batch\.collapse' : 'cmd\.ai\.assistant'\)/, '入口文案随系统面显示/收起切换')
})

test('助手多会话列表宽页签并排、窄槽浮出，设备级持久化与安全删除有唯一入口', () => {
  const overlays = read('src/styles/overlays.css')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const ui = read('src/ui/overlay/ai-batch.ts')
  const main = read('src/main.ts')
  const prefs = read('src/core/storage/prefs.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  const panelRule = overlays.match(/\.ai-batch \.batch-sessions\s*\{([^}]*)\}/)
  assert(panelRule, '会话面板样式存在')
  assert.match(panelRule[1]!, /position:\s*absolute;/, '窄窗会话面板绝对定位，不占正文/输入区布局流')
  assert.match(panelRule[1]!, /width:\s*min\(300px,\s*calc\(100% - var\(--ui-gap-3\) \* 2\)\);/, '窄槽面板宽度收在容器内')
  assert.match(panelRule[1]!, /max-height:\s*min\(340px,\s*calc\(100% - var\(--ui-topbar-h\) - var\(--ui-gap-1\) - 132px\)\);/, '面板最大高度给输入区留出空间')
  assert.match(overlays, /\.ai-batch \.batch-session-actions\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/, '次要操作默认悬浮显示')
  assert.match(overlays, /\.ai-batch \.batch-session:hover \.batch-session-actions,\s*\.ai-batch \.batch-session:focus-within \.batch-session-actions/, '悬浮与键盘聚焦都能显出重命名/删除')
  assert.match(overlays, /@media \(hover: none\)[\s\S]*?\.ai-batch \.batch-session-actions\s*\{\s*opacity:\s*1;\s*pointer-events:\s*auto;/, '无悬浮设备上操作常驻可见')

  assert.match(wiring, /normalizeAssistantSessions\(d\.sessions\(\)\)/, '启动恢复设备级会话前归一损坏数据')
  assert.match(wiring, /d\.saveSessions\(state\)/, '会话变化写回设备偏好')
  assert.match(wiring, /function deleteSession[\s\S]*?d\.confirm\(\{[\s\S]*?onConfirm: \(\) => removeSessionNow\(id\)/, '删除会话走确认框与安全删除入口')
  assert.match(wiring, /phase\(\)\.kind === 'submitting'[\s\S]*?ui\.ai\.sessions\.deleteSubmitting/, '提交中的会话禁止删除')
  assert.match(wiring, /kind === 'submitting' \|\| kind === 'generating'/, '容量淘汰不销毁后台生成中的会话')
  assert.match(wiring, /function newSession[\s\S]*?createSessionFromCurrentPage\(\)/, '新对话按钮创建新的独立会话')
  assert.match(ui, /this\.newChatBtn = iconButton\('message-square-plus', t\('ui\.ai\.assistant\.newChat'\),[\s\S]*?this\.controls\?\.newSession\(\)/, '新对话按钮接到新会话入口')
  assert.match(ui, /aria-current', 'true'/, '活跃会话有可访问的当前项标记')
  assert.match(ui, /aria-controls', this\.sessionsPanelId/, '会话列表开关与控制区域关联')
  assert.match(ui, /aria-expanded', String\(open\)/, '会话列表开关报告展开态')
  assert.match(ui, /this\.sessionsPanelOpen && !this\.sessionsDocked\) \{[\s\S]*?setSessionsPanelOpen\(false, true\)/, 'Esc 先关浮层')
  assert.match(ui, /this\.sessionsPanelOpen && this\.sessionsPanel\.contains\(e\.target as Node\)\) \{[\s\S]*?this\.focusView\(\)/, '常驻左栏不是浮层：Esc 只把键盘还给输入框')
  assert.match(ui, /if \(this\.sessionsDocked\) this\.controls\?\.setSessionRail\?\.\(open\)/, '用户收起/摆出左栏的选择记在这台设备上')
  assert.match(ui, /if \(!this\.sessionsDocked\) this\.setSessionsPanelOpen\(false\)\s*this\.controls\?\.selectSession/, '宽页签切换会话不收起左栏')
  assert.match(read('src/styles/assistant-chat.css'), /batch-sessions\[data-placement='rail'\]\s*\{[^}]*position: static/, '宽页签左栏不覆盖对话')
  assert.match(ui, /showNoSessions\(\)[\s\S]*?ui\.ai\.sessions\.emptyTitle/, '删除最后一个会话后显示优雅空态')
  assert.match(main, /sessions: \(\) => prefs\(\)\.assistantSessions,[\s\S]*?saveSessions: state => \{[\s\S]*?prefs\(\)\.assistantSessions = state[\s\S]*?scheduleDeviceSave\(\)/, '装配层把会话持久化到设备偏好并排队落盘')
  assert.match(prefs, /assistantSessions: normalizeAssistantSessions\(p\.assistantSessions\)/, '设备偏好归一包含会话格')
  assert.match(prefs, /assistantSessions: defaultAssistantSessions\(\)/, '默认设备偏好带空会话状态')
  assert(main.includes('confirm: o => layers.confirm(o)'), '删除确认复用统一确认浮层')

  for (const key of ['title', 'toggle', 'empty', 'rename', 'delete', 'deleteTitle', 'deleteConfirm', 'emptyTitle']) {
    assert(zh.includes(`'ui.ai.sessions.${key}'`), `中文字典包含会话键 ui.ai.sessions.${key}`)
    assert(en.includes(`'ui.ai.sessions.${key}'`), `英文字典包含会话键 ui.ai.sessions.${key}`)
  }
})

test('入口/命令/右键提供标签页打开路径，配置模型不关闭助手标签页', () => {
  const main = read('src/main.ts')
  const decls = read('src/core/commands/decls.ts')
  const tags = read('src/app/handlers/tags.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')

  assert.match(main, /toggle\.addEventListener\('contextmenu'/, '助手入口右键提供在标签页打开')
  assert.match(main, /assistant\.openInTab\(\)/, '右键/展开共用同一 openInTab 入口')
  assert.match(decls, /name: 'core\.ai\/batch-tab'/, '命令表提供在标签页打开助手')
  assert.match(decls, /name: 'core\.ai\/batch'[^\n]*args: \{ place: \{ type: 'string' \} \}/, '既有助手命令接受 place 参数复用同一路由')
  assert.match(tags, /app\.openAiBatch\('tab'\)/, '命令处理器把 tab 落点交给门面')
  assert.match(tags, /a\.place === 'tab' \|\| a\.place === 'center' \? 'tab' : 'dock'/, '命令带 place 时走标签页落点')
  assert.match(wiring, /configure: \(\) => d\.configure\(\)/, '配置模型是独立设置标签页路由，不改变助手系统面状态')
  assert.match(main, /configure: \(\) => app\.openSurface\(\{ kind: 'utility', id: 'settings' \}, \{ section: 'ai' \}\)/, '配置模型走独立设置标签页路由')
})

test('助手空态提示文案已清理，保留配置模型入口与真实错误反馈', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  assert.doesNotMatch(ui, /ui\.ai\.batch\.noMaterial|batch-material-empty|ui\.ai\.noConfig|batch-config-guide|batch-guide-text/, '助手 UI 不再渲染无材料/无模型配置空态提示')
  assert.doesNotMatch(zh, /'ui\.ai\.batch\.(noMaterial|empty)'/, '中文字典清理无材料空态文案')
  assert.doesNotMatch(en, /'ui\.ai\.batch\.(noMaterial|empty)'/, '英文字典清理无材料空态文案')
  assert.doesNotMatch(read('src/app/wiring/ai-batch.ts'), /ui\.ai\.batch\.empty/, '空页不再写入 0 材料空态说明')
  assert.match(ui, /this\.materials\.hidden = chips\.length === 0/, '0 材料时隐藏材料区占位与计数')
  assert.doesNotMatch(ui, /ui\.ai\.batch\.count|batch-material-count|ui\.ai\.batch\.recipient|batch-recipient/, '不再渲染材料计数行与接收方提示行')
  assert.match(ui, /this\.questionWrap\.append\(this\.questionMirror, this\.question\)/, '输入框带同文本高亮镜像层且保留可编辑 textarea')
  assert.match(ui, /this\.modelPermissionFooter\.append\(this\.permissionSlot\)/, '权限控件固定留在模型菜单下方 footer 并复用同一视图')
  assert.doesNotMatch(ui, /permissionDock|batch-permission-dock/, '输入框外不再预留权限 dock 或把槽搬回去')
  assert.doesNotMatch(ui, /permissionChipSlot|permissionChipView|mountPermissionChip|batch-permission-slot/, '输入区底部不再挂独立权限 chip，消除多余占位与 Tab 停靠')
  assert.match(ui, /toolsRight\.append\(this\.modelPicker, this\.modelConfigBtn, this\.reasoningSlot, this\.queueBtn, this\.sendBtn, this\.stopBtn\)/, '输入区右侧保留模型、配置入口、推理垫片和发送控制，运行中最右侧始终是停止')
  assert.match(ui, /this\.renderUserMessageBubble\(turn/, '发送后的用户消息走内联 token/附件渲染')
  assert.match(ui, /this\.renderMessageAttachment\(snapshot\)/, '附件快照在用户消息中呈现缩略图/文件卡片')
  assert.match(ui, /this\.modelConfigBtn = textIconButton\('settings', t\('ui\.ai\.batch\.config'\)/, '未配置模型仍保留「配置模型」按钮入口')
  assert.match(ui, /this\.status\.dataset\.tone = tone/, '真实错误/失败状态仍通过状态行显示')
})

test('助手输入区只保留模型菜单：独立 Agent/模式控件移除，模式与无效提示并入同一菜单', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const picker = read('src/ui/overlay/assistant-model-picker.ts')
  const overlays = read('src/styles/overlays.css')
  const chat = read('src/styles/assistant-chat.css')

  assert.doesNotMatch(ui, /mountAssistantAgent|agentSlot|refreshAgent|data-assistant-slot="agent"/, '对话输入区不再挂独立 Agent/模式控件')
  assert.doesNotMatch(chat, /assistant-agent-trigger|assistant-agent-mode-trigger/, 'compact 规则不再引用独立 Agent 控件')
  assert.match(ui, /agent: this\.controls\?\.agents\(\) \?\? null/, '模型菜单接当前会话的 Agent/模式状态')
  assert.match(ui, /chooseMode: value => this\.chooseMode\(value\)/, '原生模式选择走同一模型菜单回调')
  assert.match(ui, /this\.controls\.selectAgentMode\(value\)/, '模式选择仍走既有会话路由')
  assert.match(picker, /const modePanel = el\('div', 'batch-mode-panel'\)/, '模型菜单内含原生模式区')
  assert.match(picker, /const issue = el\('div', 'batch-model-issue'\)/, '模型菜单内含无效配置提示')
  assert.match(overlays, /\.batch-mode-panel\s*\{[^}]*display:\s*flex;/, '模式区与推理区共用右侧栏')
  assert.match(overlays, /\.batch-model-issue\s*\{[^}]*color:\s*var\(--ui-danger\);/, '无效配置使用危险语义色明确提示')
})

test('composer 内联高亮镜像、附件预览/消息卡与权限模型 footer 样式契约', () => {
  const overlays = read('src/styles/overlays.css')
  const attachments = read('src/styles/assistant-attachments.css')
  const permission = read('src/styles/assistant-permission.css')

  assert.match(overlays, /\.ai-batch \.batch-question-mirror\s*\{[^}]*position:\s*absolute;[^}]*white-space:\s*pre-wrap;/, '输入框镜像层与 textarea 同字形换行')
  assert.match(overlays, /\.ai-batch \.batch-question\s*\{[^}]*color:\s*transparent;[^}]*-webkit-text-fill-color:\s*transparent;[^}]*caret-color:\s*var\(--ui-accent\);/, 'textarea 透明文字保留原生光标与输入法')
  assert.match(overlays, /\.ai-batch \.batch-inline-token\s*\{[^}]*background:\s*var\(--ui-accent-soft\);[^}]*color:\s*var\(--ui-accent\);/, '内联引用与附件占位使用语义高亮')
  assert.match(overlays, /\.ai-batch \.batch-msg-inline-attachment\s*\{[^}]*display:\s*inline-flex;/, '发送后的附件在用户消息中以内联卡片呈现')
  assert.match(overlays, /\.ai-batch \.batch-model-permission\s*\{[^}]*border-top:/, '权限 footer 位于模型菜单下方')
  assert.match(overlays, /\.ai-batch \.batch-composer-bottom\s*\{[^}]*padding:\s*0 var\(--ui-gap-1\);/, '底部工具行与输入框边缘对齐')
  assert.match(attachments, /\.assistant-attachment-thumb\s*\{[^}]*object-fit:\s*cover;/, '附件预览条显示图片缩略图')
  assert.match(permission, /\.assistant-permission-chev\s*\{[^}]*display:\s*none;/, '工具行不显示多余 chevron，由模型 footer 显示')
  assert.doesNotMatch(permission, /\.batch-permission-slot/, '权限样式不含独立底部权限 chip')
  assert.doesNotMatch(read('src/styles/assistant-chat.css'), /\.batch-permission-slot/, 'compact 样式不含独立底部权限 chip')
})

test('拖入占位与双向同步：光标记录、内联 token 插入、删 token 删材料/附件、弹层锚定按钮', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const drop = read('src/ui/overlay/assistant-drop.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const overlays = read('src/styles/overlays.css')
  const blocks = read('src/styles/blocks.css')
  const main = read('src/main.ts')

  assert.match(drop, /inline:\s*true/, '拖入块事件标记为需要内联占位')
  assert.match(ui, /private selectionForInsert\(\)[\s\S]*?document\.activeElement === this\.question[\s\S]*?this\.lastSelection/,
    '拖入时用当前选区或失焦前记录的最后选区')
  assert.match(ui, /addEventListener\('selectionchange', this\.onDocumentSelectionChange\)/, '监听选区变化以记住光标位置')
  assert.match(ui, /addEventListener\(ASSISTANT_ADD_EVENT[\s\S]*?insertAssistantInlinePlaceholders\([\s\S]*?replaceQuestionText/,
    '拖入成功后按块名在光标处插入可读 @ 引用 token')
  assert.match(ui, /removedAssistantInlineTokens\(previous, this\.presentTokens\)[\s\S]*?this\.controls\?\.removeMaterial\(id\)[\s\S]*?this\.controls\?\.removeAttachment\(id\)/,
    '删除输入框里的占位 token 会同步移除对应材料与附件')
  assert.match(ui, /private removeMaterialChip[\s\S]*?removeAssistantInlinePlaceholder[\s\S]*?replaceQuestionText/,
    '点材料 chip 移除时同步去掉输入框里的占位 token')
  assert.match(ui, /private removeAttachment[\s\S]*?removeAssistantInlinePlaceholder[\s\S]*?this\.replaceQuestionText/,
    '移除附件 chip 时同步去掉输入框里的占位 token')
  assert.match(wiring, /pruneAssistantMaterials\(d\.kb, input\)[\s\S]*?removeAssistantInlinePlaceholder\(nextDraft, token\)/,
    '材料来源块被删除/失效时剔除材料并同步清除草稿占位')
  assert.match(wiring, /removeMaterial:\s*blockId => activeRuntime\(\)\?\.removeMaterial\(blockId\)/, '控制面暴露 removeMaterial')
  assert.match(main, /blocks\.subscribe\(\(\) => assistant\.blocksChanged\(\)\)/, '块变化通知助手清理失效材料')

  assert.match(ui, /private clampSelection\([\s\S]*?private captureSelection\(\)[\s\S]*?private selectionForInsert\(\)/,
    '选区记录/夹取/回退只有一个入口')
  assert.doesNotMatch(ui, /pastedFallbackName|sanitizeAttachmentName/, '附件文件命名逻辑收口到 core，不在 UI 重复')
  assert.match(read('src/ui/overlay/assistant-attachments.ts'), /defaultAttachmentFileName\(file\.name, file\.type\)/, '原始文件名优先，回退名来自 core 纯函数')
  assert.doesNotMatch(read('src/core/ai/assistant-attachments.ts'), /placeholder\.image',\s*\{\s*n:/, '图片占位不再使用自增编号')
  assert.match(read('src/core/ai/assistant-attachments.ts'), /defaultAttachmentPlaceholder\('image', name\)/, '图片占位使用原始/默认文件名')
  assert.match(read('src/core/infra/msg.ts'), /'ui\.ai\.attachments\.placeholder\.imageDuplicate'/, '中文字典补图片重名占位')
  assert.match(read('src/core/infra/msg-en-4.ts'), /'ui\.ai\.attachments\.placeholder\.imageDuplicate'/, '英文字典补图片重名占位')

  assert.match(ui, /private positionSessionsPanel\(\)[\s\S]*?centeredUnderToggle[\s\S]*?toggleRect\.bottom/,
    '会话弹层按开关按钮 rect 水平居中锚定在按钮正下方并夹在卡片内')
  assert.match(ui, /this\.sessionsPanelOpen = open[\s\S]*?this\.renderSessionsPanel\(\)[\s\S]*?this\.positionSessionsPanel\(\)/,
    '打开会话列表后立即定位')
  assert.doesNotMatch(overlays, /\.ai-batch \.batch-sessions\s*\{[^}]*left:\s*var\(--ui-gap-3\)/, '会话弹层不再固定靠卡片左缘')

  assert.match(blocks, /\.marker\.handle,\s*\.marker\[draggable='true'\]\s*\{\s*cursor:\s*grab;/, '可拖拽块标/把手悬停显示 grab')
  assert.match(blocks, /\.marker\.handle:active,[\s\S]*?cursor:\s*grabbing;/, '拖动中块标保持 grabbing')
  assert.match(blocks, /#editor\.dragging \.blk \.marker\.handle,[\s\S]*?cursor:\s*grabbing;/, '整段拖拽期间可拖拽把手保持 grabbing')
  assert.match(blocks, /\.blk > \.blocksel-sheet\s*\{[^}]*cursor:\s*grab;[\s\S]*?\.blk > \.blocksel-sheet:active\s*\{\s*cursor:\s*grabbing;/, '块选区拖拽片保持 grab/grabbing')
})

test('助手会话列表与对话观感对齐思源：搜索、紧凑行、活跃标记、轻量切换与 reduced-motion', () => {
  const css = read('src/styles/assistant-chat.css')
  const main = read('src/main.ts')
  const ui = read('src/ui/overlay/ai-batch.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  assert.match(main, /import '\.\/styles\/assistant-chat\.css'/, '新样式由入口引入，覆盖顺序晚于 overlays.css')
  assert.match(css, /\.ai-batch \.batch-sessions-search\s*\{/, '会话浮层顶部提供搜索')
  assert.match(css, /\.ai-batch \.batch-session-status\s*\{[^}]*assistant-thinking-pulse/, '运行中的会话用思源式状态点提示')
  assert.match(css, /\.ai-batch \.batch-session\[data-active='1'\]/, '活跃会话有明确高亮')
  assert.match(css, /\.ai-batch \.batch-user-bubble\s*\{/, '用户问题为右侧气泡，助手回答保持原文式排版')
  assert.match(css, /\.ai-batch \.batch-msg-actions\s*\{[^}]*opacity:\s*0;[\s\S]*?\.batch-msg:hover \.batch-msg-actions/, '消息操作默认隐藏、悬浮/聚焦显示')
  assert.match(css, /@keyframes assistant-session-new[\s\S]*?opacity: 0;[\s\S]*?transform: translateY/, '新会话/切换只用 opacity 与 transform')
  assert.match(css, /@keyframes assistant-session-switch/, '切换会话有独立过渡')
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation-name: assistant-session-fade/, 'reduced-motion 保留淡入、去掉位移缩放')
  assert.doesNotMatch(css, /var\(--c-/, '新样式只使用 --ui-* token')

  assert.match(ui, /filterAssistantSessions\(view\.items, this\.sessionsQuery\)/, '列表由纯函数过滤')
  assert.match(ui, /this\.sessionsSearch\.addEventListener\('input'/, '搜索输入实时刷新列表')
  assert.match(ui, /playSessionEnter\(sessionChange\)/, '新建/切换会话接入进入动效')
  assert.match(ui, /this\.controls\?\.newSession\(\)/, '新对话按钮仍走会话控制器')
  assert.match(ui, /batch-msg-action/, '消息带悬浮复制操作')

  for (const key of ['search', 'noMatch']) {
    assert(zh.includes(`'ui.ai.sessions.${key}'`), `中文文案包含 ui.ai.sessions.${key}`)
    assert(en.includes(`'ui.ai.sessions.${key}'`), `英文文案包含 ui.ai.sessions.${key}`)
  }
  for (const key of ['emptyHint', 'example2', 'example3', 'copy', 'copied']) {
    assert(zh.includes(`'ui.ai.assistant.${key}'`), `中文文案包含 ui.ai.assistant.${key}`)
    assert(en.includes(`'ui.ai.assistant.${key}'`), `英文文案包含 ui.ai.assistant.${key}`)
  }
})

test('会话历史按日期分组并支持收藏置顶：纯函数分组、创建时间文案、收藏持久化与中英字典', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const core = read('src/core/ai/assistant-sessions.ts')
  const css = read('src/styles/assistant-chat.css')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  assert.match(ui, /groupAssistantSessions\(filtered, now\)/, '会话列表由纯函数按日期/收藏分组')
  assert.match(ui, /assistantSessionDayBucket\(now, item\.createdAt\)/, '创建时间文案按本地日分档')
  assert.match(ui, /batch-session-group-head/, '分组标题画出今天/昨天/日期与组头')
  assert.match(ui, /batch-session-created/, '会话项标题下方显示创建时间')
  assert.match(ui, /toggleFavoriteSession\(item\.id\)/, '行内收藏按钮走控制器')
  assert.match(ui, /batch-session-favorite/, '收藏按钮复用行内操作按钮样式')
  assert.match(ui, /aria-pressed', String\(item\.favorite\)/, '收藏按钮有可访问按下态')
  assert.match(ui, /batch-session-group-count/, '每个分组标题显示条数')
  assert.match(wiring, /toggleAssistantSessionFavorite\(state\.sessions, id\)/, '收藏切换落设备偏好')
  assert.match(wiring, /createdAt: record\.createdAt,[\s\S]*?favorite: record\.favorite === true/, '列表项带创建时间与收藏态')
  assert.match(wiring, /\.\.\.record,\s*\n\s*createdAt: runtime\.createdAt/, '运行时同步保留收藏等可选字段')
  assert.match(wiring, /toggleFavoriteSession: sessionId => toggleFavoriteSession\(sessionId\)/, '控制器暴露收藏切换')
  assert.match(core, /favorite\?: boolean/, '收藏是可选增量字段，兼容旧会话数据')
  assert.match(core, /toggleAssistantSessionFavorite/, '收藏切换有共享纯函数')
  assert.match(core, /export function groupAssistantSessions/, '分组逻辑在 core 纯函数')
  assert.match(css, /\.ai-batch \.batch-session-group-head\s*\{/, '分组标题样式')
  assert.match(css, /\.ai-batch \.batch-session-group-count\s*\{/, '分组条数徽标样式')
  assert.match(css, /\.ai-batch \.batch-session-created\s*\{/, '创建时间副行样式')
  assert.match(css, /\.ai-batch \.batch-session-favorite\[data-favorite='1'\]\s*\{[^}]*color:\s*var\(--ui-accent\);/, '已收藏星标强调色')
  assert.match(css, /@media \(hover: none\)[\s\S]*?\.ai-batch \.batch-session-actions\s*\{\s*opacity:\s*1;/, '触屏仍可直接操作收藏/重命名/删除')

  for (const key of [
    'group.favorite', 'group.today', 'group.yesterday', 'groupLabel',
    'created.today', 'created.yesterday', 'created.date', 'favorite', 'unfavorite',
  ]) {
    assert(zh.includes(`'ui.ai.sessions.${key}'`), `中文字典包含 ui.ai.sessions.${key}`)
    assert(en.includes(`'ui.ai.sessions.${key}'`), `英文字典包含 ui.ai.sessions.${key}`)
  }
})


test('助手引用批注/回复横幅/消息操作栏布局契约：独立样式分片按序引入、窄槽不溢出、触屏常驻与 token 约束', () => {
  const main = read('src/main.ts')
  const css = read('src/styles/assistant-quote-editor.css')
  const ui = read('src/ui/overlay/ai-batch.ts')

  assert.match(main, /import '\.\/styles\/assistant-chat\.css'\s*\nimport '\.\/styles\/assistant-quote-editor\.css'/, '新样式在 assistant-chat.css 之后由入口引入，覆盖顺序稳定')
  assert.match(css, /\.ai-batch \.batch-quote-editor\s*\{[^}]*width:\s*min\(360px, calc\(100% - var\(--ui-gap-2\) \* 2\)\);[^}]*max-width:\s*calc\(100% - var\(--ui-gap-2\) \* 2\);[^}]*overflow-y:\s*auto;/, '批注编辑框在窄槽内收口且内部滚动')
  assert.match(css, /\.ai-batch \.batch-reply-banner\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/, '回复横幅可收缩不溢出')
  assert.match(css, /\.ai-batch \.batch-msg-actions\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*max-width:\s*100%;/, '消息操作栏不换行不挤出')
  assert.match(css, /@media \(hover: none\)\s*\{\s*\n\s*\.ai-batch \.batch-msg-actions\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/, '触屏设备消息操作常驻')
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/, '尊重 reduced-motion')
  assert.doesNotMatch(css, /var\(--c-/, '只使用 --ui-* 语义 token')
  assert.match(ui, /this\.root\.append\(this\.quoteEditor\.root\)/, '编辑框挂在助手卡片根下由卡片定位')
  assert.match(ui, /private positionQuoteEditor\(\): void \{[\s\S]*?composerRect\.top - rootRect\.top - gap - height[\s\S]*?root\.style\.top = CSS\.px/, '编辑框定位在 composer 上方并夹在卡片内')
})
