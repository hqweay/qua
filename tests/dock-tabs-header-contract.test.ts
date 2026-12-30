/**
 * 槽页签胶囊化、+ 添加面板菜单、空态「打开面板」启动器与助手头部精简的壳层契约。
 * 纯模型/派生逻辑在 `dock-tabs-panels.test.ts`，这里钉 DOM/接线/样式不退化。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('侧槽胶囊页签：前置图标＋单行标题，不做悬停关闭键；右键菜单给重命名与关闭', () => {
  const tabs = read('src/ui/dock/slot-tabs.ts')
  const docks = read('src/app/wiring/docks.ts')
  const slots = read('src/styles/slots.css')

  assert.match(tabs, /import type \{ SlotTabModel \} from '\.\.\/\.\.\/core\/views\/slot-tabs\.ts'/, '页签条直接画纯模型')
  assert.match(tabs, /icon\.className = 'dock-tab-icon'/, '前置图标节点')
  assert.match(tabs, /el\.append\(icon, title\)/, '页签只有内容图标与标题，不画关闭键')
  assert.doesNotMatch(tabs, /dock-tab-close|dock-tab-lead|iconButton\('dock-tab-close'/, '不再造关闭 × 与悬停换位外壳')
  assert.match(tabs, /renderIcon\(icon, tab\.icon, 'file-text'\)/, '页签图标来自派生模型，走默认的 md 档（与菜单行同层级）')
  assert.match(
    tabs,
    /if \(icon && icon\.dataset\.icon !== tab\.icon\) \{\s*delete icon\.dataset\.tip\s*renderIcon\(icon, tab\.icon, 'file-text'\)/,
    '重绘复用的页签图标前先清旧 tip，未知值转已知/空不会沿用旧说明',
  )
  assert.match(
    tabs,
    /tabEl\.addEventListener\('contextmenu', \(e\) => \{[\s\S]*?e\.preventDefault\(\)[\s\S]*?handlers\.openMenu\(id, tabEl\)/,
    '右键页签交给装配层开对象菜单',
  )
  assert.match(tabs, /title\.addEventListener\('dblclick',[\s\S]*?beginRename\(root, tabEl, id\)/, '页签标题双击改名（仍走共享浮层）')
  assert.doesNotMatch(tabs, /assistant|SlotTabKind|draggedAssistantTab/, '页签条不再按种类/助手页签特判')
  assert.doesNotMatch(tabs, /dock-tab-input|insertBefore\(input/, '不再自造行内重命名输入框')
  assert.match(tabs, /add\.addEventListener\('click', \(\) => handlersOf\.get\(root\)\?\.create\(add!\)\)/, '`+` 通知装配层打开添加面板菜单')
  assert.match(tabs, /const label = t\('ui\.dock\.addPanel'\)/, '`+` 的提示是添加面板')

  assert.match(slots, /\.dock-tab \{[\s\S]*?border-radius: var\(--ui-radius-pill\);/, '页签是圆角胶囊')
  assert.match(slots, /\.dock-tab\[data-active='1'\] \{[\s\S]*?background: var\(--ui-bg-current\);[^}]*color: var\(--ui-text\);/, '当前页签走「你在这里」的中性底，强调色不拿来标位置')
  assert.match(slots, /\.dock-tab:hover \{[\s\S]*?background: var\(--ui-bg-hover\);/, '悬停轻反馈')
  assert.match(slots, /\.dock-tab-icon \{[\s\S]*?width: var\(--ui-icon-md\);[\s\S]*?height: var\(--ui-icon-md\);/, '前置图标槽＝图标本档（md 方槽，与菜单行同层级）')
  assert.doesNotMatch(slots, /\.dock-tab-close|\.dock-tab-lead|data-closable/, '不再有悬停切换关闭 × 的节点与规则')
  assert.match(slots, /\.dock-tab-add \{[\s\S]*?border-radius: var\(--ui-radius-pill\);/, '`+` 与胶囊页签同族')
  assert.match(slots, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.dock-tab,[\s\S]*?\.dock-tab-add,[\s\S]*?\.dock-launcher-item[\s\S]*?transition: none;/, '减动效时页签过渡关掉')

  assert.match(docks, /renderSlotTabs\(slot\.tabsEl, tabModels, tabHandlersOf\(side, tabModels\)\)/, '槽渲染改用统一模型')
  assert.match(docks, /renderSlotTabs\(rail, models, \{\s*\.\.\.tabHandlersOf\(side, models\)/, '窄条画的是同一组模型、同一组动作')
  assert.match(docks, /create: \(trigger\) => openAddPanelMenu\(side, trigger\)/, '`+` 打开紧凑添加面板菜单')
  assert.match(
    docks,
    /function openSlotTabMenu\(side: 'left' \| 'right', tab: SlotTabModel, anchor: HTMLElement\): void \{[\s\S]*?if \(tab\.renamable\) rows\.push\(\{ id: 'tab\/rename', label: t\('ui\.tabs\.rename'\), icon: 'lucide:pencil' \}\)[\s\S]*?if \(tab\.closable\) rows\.push\(\{ id: 'tab\/close', label: t\('ui\.dock\.tabClose'\), icon: 'lucide:x' \}\)/,
    '右键对象菜单按模型给重命名与关闭行（最后一张页签没关闭行）',
  )
  assert.match(
    docks,
    /deps\.layers\.openMenu\(\{[\s\S]*?trigger: anchor,[\s\S]*?width: MENU_WIDTHS\.compact,[\s\S]*?searchable: false,/,
    '页签菜单复用 Layers 紧凑对象菜单（锚在页签上）',
  )
  assert.match(
    docks,
    /openMenu: \(id, anchor\) => \{[\s\S]*?const tab = tabModels\.find\(\(t\) => t\.id === id\)[\s\S]*?if \(tab\) openSlotTabMenu\(side, tab, anchor\)/,
    '右键回调按当前模型开菜单',
  )
  assert.match(
    docks,
    /slotTabsModel\(\s*slotOf\(side\)\.tabs,\s*slotOf\(side\)\.activeTab,\s*cardTabIcon,\s*panelTitle,\s*\)/,
    '页签条只画普通页签模型并带单卡图标解析器（助手是整槽接管，不是页签）',
  )
  assert.doesNotMatch(docks, /ASSISTANT_SLOT_TAB_ID|assistantTabIndex|assistantTabPresent|reorderSlotTabOrder/, '装配层不再维护助手虚拟页签/插入位/拖排特例')
  assert.match(docks, /function cardTabIcon\(entry: DockEntry\)[\s\S]*?tabIconOf\(block, \{ find: id => kb\.get\(id\) \}\)[\s\S]*?entryView\(entry, viewDeps\)\.icon/, '块用身份/页签图标，命令与快捷卡用入口图标')
})

test('侧槽页签配置图标：菜单入口复用统一图标选择器，配置/恢复自动都落设备偏好', () => {
  const tabs = read('src/ui/dock/slot-tabs.ts')
  const docks = read('src/app/wiring/docks.ts')
  const model = read('src/core/views/slot-tabs.ts')
  const dock = read('src/core/views/dock.ts')
  const prefs = read('src/core/storage/prefs.ts')
  assert.match(dock, /export interface DockTab \{[\s\S]*?icon\?: string[\s\S]*?cards: DockEntry\[\]/, 'DockTab 带可选显式图标')
  assert.match(model, /customIcon: boolean[\s\S]*?export interface SlotTabSource \{[\s\S]*?icon\?: string/, '纯模型区分显式图标与内容派生')
  assert.match(model, /icon: custom !== '' \? custom : dockTabIcon\(tab\.cards, resolveCardIcon\)/, '显式图标优先，空串回落派生')
  assert.match(prefs, /const icon = typeof o\.icon === 'string' \? o\.icon\.trim\(\) : ''[\s\S]*?\.\.\.\(icon !== '' \? \{ icon \} : \{\}\)/, '归一保留非空图标、缺省不写死字段')
  assert.match(tabs, /icon\.dataset\.icon !== tab\.icon[\s\S]*?renderIcon\(icon, tab\.icon, 'file-text'\)/, '页签图标仍由同一份模型驱动重画')
  assert.match(
    docks,
    /function setTabIcon\(side: 'left' \| 'right', id: string, icon: string\): void \{[\s\S]*?if \(next === ''\) delete tab\.icon[\s\S]*?else tab\.icon = next[\s\S]*?saveTabState\(\)/,
    '写入口支持配置和清空并走同一保存/重画链',
  )
  assert.match(
    docks,
    /rows\.push\(\{ id: 'tab\/icon', label: t\('ui\.dock\.tabIcon'\), icon: 'lucide:image' \}\)[\s\S]*?if \(tab\.customIcon\) rows\.push\(\{ id: 'tab\/icon-auto', label: t\('ui\.dock\.tabIconAuto'\), icon: 'lucide:rotate-ccw' \}\)/,
    '页签对象菜单按是否已配置露出恢复自动图标行',
  )
  assert.match(
    docks,
    /row\.id === 'tab\/icon'\) \{[\s\S]*?deps\.pickIcon\([\s\S]*?tab\.icon,[\s\S]*?setTabIcon\(side, tab\.id, icon\)[\s\S]*?anchor,?\s*\)/,
    '换图标复用装配层统一图标选择器并锚在页签',
  )
  assert.match(docks, /row\.id === 'tab\/icon-auto'\) \{[\s\S]*?setTabIcon\(side, tab\.id, ''\)/, '恢复自动图标清掉显式配置')
})

test('+ 添加面板菜单与空态启动器共用同一组真实面板与禁用原因', () => {
  const docks = read('src/app/wiring/docks.ts')
  const panels = read('src/core/views/dock-panels.ts')
  const launcher = read('src/ui/dock/dock-launcher.ts')
  const dockUi = read('src/ui/dock/dock.ts')
  const slots = read('src/styles/slots.css')

  assert.match(panels, /export function dockPanelItems\(facts: DockPanelFacts\): DockPanelItem\[\]/, '候选表纯函数')
  assert.match(panels, /id: 'assistant'[\s\S]*?id: 'search'[\s\S]*?id: 'belongs'[\s\S]*?id: 'library'[\s\S]*?id: 'calendar'[\s\S]*?id: 'trash'[\s\S]*?id: 'shortcut'[\s\S]*?id: 'blank-tab'/, '顺序与清单固定为 Qua 的真实面板')
  assert.match(panels, /label: 'ui\.dock\.panel\.assistant'/, '助手面板')
  assert.match(panels, /label: 'ui\.dock\.panel\.belongs'/, '目录/所属')
  assert.match(panels, /label: 'ui\.dock\.panel\.library'/, '知识库')
  assert.match(panels, /label: 'ui\.dock\.panel\.pin'/, '固定块/页面')
  assert.match(panels, /label: 'ui\.dock\.panel\.blankTab'/, '兜底新建空白页签')
  assert.doesNotMatch(panels, /disabledReason: 'ui\.dock\.panel\.existing'/, '多实例面板不再因「已在当前页签」禁用')
  assert.match(panels, /disabledReason: 'ui\.dock\.panel\.desktopOnly'/, 'Web 助手禁用并说明仅桌面版可用')
  assert.match(panels, /disabledReason: 'ui\.dock\.panel\.noBlocks'/, '无块可固定时禁用说明')
  assert.doesNotMatch(panels, /browser|terminal|diff|pull-request|subagent|device/i, '不出现 Qua 没有的浏览器/终端/差异/PR/设备/子智能体面板')

  assert.match(docks, /function runPanelChoice\(side: 'left' \| 'right', id: DockPanelId\): void \{[\s\S]*?case 'search':[\s\S]*?addUtility\(side, 'search'\)[\s\S]*?case 'belongs':[\s\S]*?addDerived\(side, id\)[\s\S]*?case 'shortcut':[\s\S]*?deps\.pickBlock[\s\S]*?addShortcut\(side, blockId\)[\s\S]*?case 'blank-tab':[\s\S]*?createTab\(side\)/, '每项都落到既有真实入口')
  assert.match(docks, /function openAddPanelMenu\(side: 'left' \| 'right', trigger: HTMLElement\): void \{[\s\S]*?deps\.layers\.openMenu\(\{[\s\S]*?title: t\('ui\.dock\.addPanel'\)[\s\S]*?width: MENU_WIDTHS\.compact[\s\S]*?searchable: false/, '复用 Layers 紧凑菜单与键盘约定')
  assert.match(docks, /const launcher = syncLauncher\(side\)[\s\S]*?renderDockStack\(slot\.stack, entries, launcher\.el, soloOf\(side\)\)/, '空页签用同一个启动器替代单行文案')
  assert.match(docks, /launcher\.sync\(panelViewRows\(\), \(id\) => runPanelChoice\(side, id as DockPanelId\)\)/, '启动器点击走同一条面板动作路由')
  assert.match(docks, /if \(id === 'assistant'\) \{\s*openAssistantDock\(\)/, '助手项打开右槽助手系统面')
  assert.doesNotMatch(docks, /assistantBridge/, '普通面板不再需要先隐助手：助手只是槽的系统面')

  assert.match(dockUi, /const isEmpty = entries\.every\(\(e\) => e\.el\.hidden\)/, '「卡片为空/槽为空」唯一判据')
  assert.match(dockUi, /stack\.dataset\.empty = '1'/, '空栈标记给居中启动器布局')
  assert.match(dockUi, /if \(emptyEl\) desired\.push\(emptyEl\)[\s\S]*?syncChildren\(stack, desired\)/, '启动器也进同一次对账，重画不丢焦点')

  assert.match(launcher, /export class DockLauncher/, '启动器是独立 UI 组件')
  assert.match(launcher, /this\.el\.setAttribute\('aria-label', t\('ui\.dock\.launcherTitle'\)\)/, '启动器有打开面板标题与可访问名')
  assert.match(launcher, /const action = menuKeyAction\(\{ key: e\.key, isComposing: e\.isComposing, shiftKey: e\.shiftKey \}\)/, '复用菜单键盘判据（含组字守卫）')
  assert.match(launcher, /if \(action === 'down'\)[\s\S]*?else if \(action === 'up'\)[\s\S]*?else if \(action === 'pick'\)/, '↑/↓ 高亮、Enter 执行')
  assert.doesNotMatch(launcher, /action === 'close'/, 'Esc 不吞事件，交回外层/全局')
  assert.match(launcher, /el\.disabled = item\.disabled/, '禁用项是真正的 disabled 按钮')
  assert.match(launcher, /hint\.textContent = item\.hint/, '禁用原因/提示直接显示在行内')
  assert.match(launcher, /el\.dataset\.active = '1'/, '鼠标与键盘共用同一高亮')
  assert.doesNotMatch(launcher, /<input|createElement\('input'\)/, '列表短，不加搜索框')

  assert.match(slots, /\.dock-stack\[data-empty='1'\] \{\s*display: flex;\s*flex-direction: column;/, '空栈用 flex 布局承载启动器')
  assert.match(
    slots,
    /\.dock-stack > \.dock-launcher \{[\s\S]*?align-items: flex-start;[\s\S]*?justify-content: center;/,
    '启动器贴槽顶对齐（不再垂直居中留大片留白）',
  )
  assert.match(slots, /\.dock-launcher-inner \{\s*width: 100%;\s*max-width: 320px;/, '列表容器放宽')
  assert.match(
    slots,
    /\.dock-launcher-item \{[\s\S]*?height: calc\(var\(--ui-row-h\) \+ var\(--ui-gap-4\)\);[\s\S]*?font-size: var\(--ui-fs-md\);/,
    '条目行高与字号放大',
  )
  assert.match(slots, /\.dock-launcher-icon \{[\s\S]*?width: var\(--ui-icon-md\);[\s\S]*?height: var\(--ui-icon-md\);/, '条目图标放大')
  assert.match(slots, /\.dock-launcher-title \{[\s\S]*?text-align: center;/, '标题保持居中')
  assert.match(slots, /\.dock-launcher-item:disabled \{[\s\S]*?opacity: var\(--ui-quiet\);/, '禁用项灰显')
  assert.match(slots, /\.dock-launcher-item:hover:not\(:disabled\),\s*\.dock-launcher-item\[data-active='1'\] \{[\s\S]*?background: var\(--ui-bg-hover\);/, 'hover/键盘高亮同一样式')
})

test('侧栏菜单每行带统一 Lucide 图标，不再落回默认圆点占位', () => {
  const docks = read('src/app/wiring/docks.ts')
  const menus = read('src/app/wiring/dock-menus.ts')
  assert.match(docks, /id: 'add', label: t\('ui\.dock\.addTile'\), icon: 'lucide:plus'/, '槽菜单「添加卡片」有添加图标')
  assert.match(docks, /id: 'collapseAll', label: t\('ui\.dock\.foldAll'\), icon: 'lucide:chevrons-down'/, '槽菜单「收起所有卡」有折叠图标')
  assert.match(docks, /id: 'expandAll', label: t\('ui\.dock\.unfoldAll'\), icon: 'lucide:chevrons-up'/, '槽菜单「展开所有卡」有展开图标')
  for (const id of [
    'toggle',
    'solo',
    'pin',
    'top',
    'focus',
    'collapseToShortcut',
    'trayRename',
    'trayCollect',
    'trayMoveOut',
    'center',
    'openWide',
    'closeOthers',
    'closeAll',
    'foldAll',
  ]) {
    assert.match(menus, new RegExp(`id: '${id}'[^}]*icon: [^,}]*'lucide:`), `卡片菜单 ${id} 有图标`)
  }
  for (const id of ['trayNew', 'retarget', 'restore', 'remove']) {
    assert.match(menus, new RegExp(`id: '${id}'[^}]*icon: [^,}]*'lucide:`), `快捷卡菜单 ${id} 有图标`)
  }
  for (const id of ['bar-icon', 'bar-icon-auto', 'bar-rename', 'bar-dissolve', 'bar-tray-remove', 'bar-ungroup', 'bar-tray-new', 'bar-left', 'bar-right', 'bar-remove']) {
    assert.match(docks, new RegExp(`id: '${id}'[^}]*icon: [^,}]*'lucide:`), `顶栏菜单 ${id} 有图标`)
  }
})

test('多实例派生/工具面板：每次添加新实例、画廊不隐藏已有面、无跨侧独占', () => {
  const docks = read('src/app/wiring/docks.ts')
  const menus = read('src/app/wiring/dock-menus.ts')
  assert.doesNotMatch(docks, /takeSharedFromOtherSide/, '取消派生/工具卡跨侧独占')
  assert.match(docks, /const entry: DockEntry = \{ kind: 'derived', card, instance: uuidv7Hex\(\) \}/, '派生卡每次添加带新实例 id')
  assert.match(docks, /const entry: DockEntry = \{ kind: 'utility', face, instance: uuidv7Hex\(\) \}/, '工具面每次添加带新实例 id')
  assert.match(
    docks,
    /function derivedCard\(side: 'left' \| 'right', tabId: string, entry: Extract<DockEntry, \{ kind: 'derived' \}>\): DockCardEntry \{[\s\S]*?const key = dockKey\(entry\)/,
    '派生卡按实例 key 取 id/状态/关闭',
  )
  assert.match(
    docks,
    /function faceCard\(side: 'left' \| 'right', tabId: string, entry: Extract<DockEntry, \{ kind: 'utility' \}>\): HTMLElement \| null \{[\s\S]*?const key = dockKey\(entry\)/,
    '工具面按实例 key 取缓存/身体',
  )
  assert.match(docks, /pruneViewInstances\(liveViews\)/, '重画时按全部槽页签的实例 key 保留视图实例')
  assert.match(docks, /const searchCards = new Map<string, SearchCard>\(\)/, '搜索卡按实例缓存多份')
  assert.match(docks, /const libraryCards = new Map<string, LibraryCard>\(\)/, '库卡按实例缓存多份')
  assert.doesNotMatch(menus, /UTILITY_FACES\.filter\([^)]*cards\.some/, '画廊不再隐藏已在当前页签的工具面')
  assert.doesNotMatch(menus, /DERIVED_CARDS\.filter\([^)]*cards\.some/, '画廊不再隐藏已在当前页签的派生卡')
})

test('助手头部保留退出和 AI 设置，长标题单行渐隐且保留完整名', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const overlays = read('src/styles/overlays.css')
  const chat = read('src/styles/assistant-chat.css')

  assert.match(ui, /private titleText = el\('strong', t\('cmd\.ai\.assistant'\), 'batch-title-text ui-ellipsis'\)/, '标题沿用单行省略原语')
  assert.match(ui, /this\.exitBtn = iconButton\('arrow-left', t\('ui\.ai\.assistant\.exit'\), \(\) => this\.controls\?\.collapseSide\(\), 'batch-icon-btn batch-exit-btn'\)/, '左上角退出键只退出右槽接管')
  assert.match(ui, /this\.exitBtn\.hidden = view !== 'dock'/, '退出键只在右槽接管视图显示，中心标签页仍走返回侧栏')
  assert.doesNotMatch(ui, /panel-right-close/, '旧方框带箭头图标移除')
  assert.match(ui, /this\.settingsBtn = iconButton\('settings', t\('ui\.ai\.assistant\.openSettings'\), \(\) => this\.openConfigure\(\)/, '头部直达 AI 设置')
  assert.match(ui, /this\.settingsBtn\.disabled = settingsBlocked/, '共用当前会话的设置可用性判据')
  assert.doesNotMatch(ui, /batch-title-ico|titleIco/, '移除标题前 sparkles 图标节点')
  assert.match(ui, /actions\.append\(this\.sessionsToggleBtn, this\.newChatBtn, this\.subagentsToggleBtn, this\.settingsBtn, this\.expandBtn\)/, '头部动作顺序：会话列表、新对话、子代理、AI 设置、展开')
  assert.doesNotMatch(ui, /private toggle:|this\.toggle\b/, '头部不再保留减号收起按钮')
  assert.doesNotMatch(ui, /detailsBtn|detailsPane|batch-details/, '中心标签页不再有工作详情按钮/面板')
  assert.match(ui, /head\.append\(this\.exitBtn, this\.titleText, actions\)/, '退出键住头部最左，标题随后，动作组靠右')
  assert.match(ui, /this\.titleText\.title = title/, '保留原生 title 全文')
  assert.match(ui, /this\.titleText\.dataset\.tip = title/, '保留 data-tip 全文')
  assert.match(ui, /this\.titleText\.setAttribute\('aria-label', title\)/, '保留 aria-label 全文')
  assert.match(ui, /private refreshHeaderOverflow\(\): void \{[\s\S]*?el\.scrollWidth > el\.clientWidth \+ 1\) el\.dataset\.overflow = '1'/, '只在真的溢出时挂渐隐')
  assert.match(ui, /this\.refreshHeaderOverflow\(\)/, '显示/窗口缩放后重算溢出')
  assert.match(overlays, /\.ai-batch \.batch-title-text \{[\s\S]*?flex: 1 1 auto;[\s\S]*?min-width: 0;[\s\S]*?display: block;/, '标题占剩余宽度可收缩、不挤动作组')
  const primitives = read('src/styles/primitives.css')
  assert.match(primitives, /\.ui-ellipsis \{\s*min-width: 0;\s*overflow: hidden;\s*text-overflow: ellipsis;\s*white-space: nowrap;/, '单行省略几何由 ui-ellipsis 原语唯一提供')
  assert.match(overlays, /\.ai-batch \.batch-title-text\[data-overflow='1'\] \{[\s\S]*?mask-image: linear-gradient\(to right, var\(--ui-text\) calc\(100% - 24px\), transparent 100%\);/, '过长时右侧逐渐隐去')
  const actionsRule = overlays.match(/\.ai-batch \.batch-head-actions\s*\{([^}]*)\}/)
  assert.ok(actionsRule, '头部动作组规则存在')
  assert.match(actionsRule[1]!, /flex:\s*none;/, '动作组不参与收缩')
  assert.doesNotMatch(actionsRule[1]!, /opacity:\s*0/, '动作组常驻显示，不再默认透明')
  assert.match(overlays, /\.ai-batch \.batch-exit-btn \{[^}]*flex: none;/, '退出键不参与收缩')
  assert.doesNotMatch(overlays, /\.ai-batch \.batch-head-actions:hover[\s\S]*?opacity:\s*1;/, '不再按 hover/focus/展开态切换整组显形')
  assert.doesNotMatch(overlays, /@media \(hover: none\) \{\s*\.ai-batch \.batch-head-actions/, '不再保留触屏与桌面的两套动作组显隐')
  assert.match(chat, /\.ai-batch \.batch-head-actions \.batch-icon-btn\[aria-expanded='true'\] \{[^}]*background:\s*var\(--ui-bg-hover\);[^}]*color:\s*var\(--ui-text\);/, '面板/展开态激活时动作按钮保留常驻强调')
  assert.doesNotMatch(overlays, /batch-details-toggle/, '旧详情按钮规则随按钮一起移除')
  assert.doesNotMatch(overlays, /\.batch-permission-dock/, '输入框外不再保留权限占位')
  assert.doesNotMatch(overlays, /batch-title-ico|\.ai-batch \.batch-title strong/, '旧标题图标/旧标题规则移除')
  assert.doesNotMatch(chat, /\.ai-batch \.batch-title\b/, '旧标题包装样式移除')
  assert.match(overlays, /\.ai-batch \.batch-head \{[\s\S]*?min-width: 0;/, '头部允许子项收缩')
})
