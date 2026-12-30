/**
 * 侧槽胶囊页签/添加面板/空态启动器共用的纯模型：
 * 页签前置图标派生、页签条激活与可关闭态、面板候选的禁用原因。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dockTabIcon, moveDockTabCollapsedState, uniqueDockTabId, type DockEntry } from '../src/core/views/dock.ts'
import { dockPanelItems } from '../src/core/views/dock-panels.ts'
import { DEFAULT_PREFS, normalizePrefs } from '../src/core/infra/workspace.ts'
import { slotTabsModel } from '../src/core/views/slot-tabs.ts'

const tab = (id: string, cards: DockEntry[], title = '') => ({ id, title, cards })

test('侧槽 tab ID 只在目标槽内避碰，保留第一个可用后缀', () => {
  assert.equal(uniqueDockTabId('home', new Set()), 'home', '无冲突的跨槽移动保留原 ID')
  assert.equal(uniqueDockTabId('home', new Set(['home'])), 'home-2', '冲突时取最短可用后缀')
  assert.equal(uniqueDockTabId('home', new Set(['home', 'home-2'])), 'home-3', '跳过已占用后缀')
  assert.equal(uniqueDockTabId('left-only', new Set(['right-only'])), 'left-only', '不同槽 ID 不构成冲突')

  const sharedCard: DockEntry = { kind: 'derived', card: 'library' }
  const moved = { id: 'home-2', title: '', cards: [sharedCard], solo: null }
  const oldHome = { id: 'home', title: '', cards: [sharedCard], solo: null }
  const state: Record<string, true> = { library: true }
  moveDockTabCollapsedState(state, 'home', 'home-2', [sharedCard], [oldHome, moved])
  assert.deepEqual(state, { library: true, 'home-2:library': true }, '复制共享旧键状态并保留仍在使用的旧键')

  const alone: Record<string, true> = { library: true }
  moveDockTabCollapsedState(alone, 'home', 'home-2', [sharedCard], [moved])
  assert.deepEqual(alone, { 'home-2:library': true }, '无其他使用者时旧键随搬家迁移')

  const persistedTab = (id: string) => ({ id, title: '', cards: [], solo: null })
  const normalized = normalizePrefs({
    dock: {
      ...DEFAULT_PREFS.dock,
      left: { ...DEFAULT_PREFS.dock.left, tabs: [persistedTab('home'), persistedTab('home-2'), persistedTab('home')] },
      right: { ...DEFAULT_PREFS.dock.right, tabs: [persistedTab('home')] },
    },
  } as unknown as Parameters<typeof normalizePrefs>[0])
  assert.deepEqual(normalized.dock.left.tabs.map((item) => item.id), ['home', 'home-2', 'home-3'], '单槽去重并跳过占用后缀')
  assert.deepEqual(normalized.dock.right.tabs.map((item) => item.id), ['home'], '另一槽可保留自己的 home 身份')
})

test('页签前置图标由内容派生：空页签给添加、多卡给分层、单卡用卡自身图标', () => {
  assert.equal(dockTabIcon([]), 'lucide:square-plus', '空页签给添加入口图标')
  assert.equal(dockTabIcon([{ kind: 'tray', id: 't', cards: [] }]), 'lucide:square-plus', '只有空盘＝空页签')
  assert.equal(dockTabIcon([{ kind: 'derived', card: 'trash' }]), 'lucide:trash-2', '单张派生卡用目录图标')
  assert.equal(dockTabIcon([{ kind: 'derived', card: 'library' }]), 'lucide:library')
  assert.equal(dockTabIcon([{ kind: 'derived', card: 'calendar' }]), 'lucide:calendar-days')
  assert.equal(dockTabIcon([{ kind: 'derived', card: 'belongs' }]), 'lucide:list-tree')
  assert.equal(dockTabIcon([{ kind: 'utility', face: 'search' }]), 'lucide:search', '单张工具面卡用工具面图标')
  assert.equal(dockTabIcon([{ kind: 'shortcut', block: 'b1' }]), 'lucide:pin', '无解析器时快捷卡回落 pin')
  assert.equal(dockTabIcon([{ kind: 'cmd', command: 'x' }]), 'lucide:command', '无解析器时命令卡回落 command')
  assert.equal(dockTabIcon([{ kind: 'block', block: 'b1' }]), 'lucide:file-text', '无解析器时块卡回落文件图标')
  assert.equal(
    dockTabIcon([{ kind: 'derived', card: 'calendar' }, { kind: 'cmd', command: 'x' }]),
    'lucide:layers',
    '多卡给分层图标',
  )
  const multi = dockTabIcon([
    { kind: 'utility', face: 'search', instance: 'a' },
    { kind: 'utility', face: 'search', instance: 'b' },
  ])
  assert.equal(multi, 'lucide:layers', '同一面两张实例卡仍算多卡')
  assert.equal(
    dockTabIcon([
      { kind: 'utility', face: 'search' },
      { kind: 'tray', id: 't', cards: [] },
    ]),
    'lucide:search',
    '空盘不算卡（不会把单卡误读成多卡）',
  )
  assert.equal(
    dockTabIcon([{ kind: 'tray', id: 't', cards: [{ kind: 'cmd', command: 'x' }] }]),
    'lucide:layers',
    '盘按一种卡给分层图标',
  )

  const icons = new Map<string, string>([
    ['block:page', 'lucide:star'],
    ['block:journal', 'lucide:calendar'],
    ['block:plain', 'lucide:list'],
    ['cmd:x', 'lucide:search'],
    ['shortcut:b1', 'lucide:arrow-up-right'],
  ])
  const resolve = (entry: DockEntry): string | undefined => icons.get(
    entry.kind === 'block' ? `block:${entry.block}`
      : entry.kind === 'cmd' ? `cmd:${entry.command}`
        : entry.kind === 'shortcut' ? `shortcut:${entry.block}`
          : '',
  )
  assert.equal(dockTabIcon([{ kind: 'block', block: 'page' }], resolve), 'lucide:star', '页面块用身份显示图标')
  assert.equal(dockTabIcon([{ kind: 'block', block: 'journal' }], resolve), 'lucide:calendar', '日记块用身份显示图标')
  assert.equal(dockTabIcon([{ kind: 'block', block: 'plain' }], resolve), 'lucide:list', '普通块用身份显示图标')
  assert.equal(dockTabIcon([{ kind: 'cmd', command: 'x' }], resolve), 'lucide:search', '命令卡用入口图标')
  assert.equal(dockTabIcon([{ kind: 'shortcut', block: 'b1' }], resolve), 'lucide:arrow-up-right', '快捷卡用入口图标')
  assert.equal(
    dockTabIcon([{ kind: 'block', block: 'page' }, { kind: 'cmd', command: 'x' }], resolve),
    'lucide:layers',
    '两张及以上始终给层级/堆叠图标',
  )
  const tabs = [tab('home', [{ kind: 'block', block: 'page' }]), tab('t2', [])]
  const models = slotTabsModel(tabs, 'home', resolve)
  assert.equal(models[0]!.icon, 'lucide:star', '页签模型接入单卡解析器')
  assert.equal(models[1]!.icon, 'lucide:square-plus', '空页签保持 square-plus')
  // 拖入/删除后卡列表变化，重算模型图标随之切换
  const withMore = slotTabsModel([tab('home', [{ kind: 'block', block: 'page' }, { kind: 'cmd', command: 'x' }])], 'home', resolve)
  assert.equal(withMore[0]!.icon, 'lucide:layers')
  const backToOne = slotTabsModel([tab('home', [{ kind: 'cmd', command: 'x' }])], 'home', resolve)
  assert.equal(backToOne[0]!.icon, 'lucide:search')
})

test('页签条模型：只有普通页签，激活与可关态由 tabs 直接计算', () => {
  const tabs = [tab('home', [{ kind: 'derived', card: 'trash' }]), tab('t2', [])]
  const cards = slotTabsModel(tabs, 'home')
  assert.deepEqual(cards.map((t) => t.id), ['home', 't2'], '模型不注入助手虚拟页签')
  assert.equal(cards[0]!.active, true)
  assert.equal(cards[1]!.active, false)
  assert.equal(cards[0]!.closable, true, '多页签可关')
  assert.equal(cards[0]!.icon, 'lucide:trash-2')
  assert.equal(cards[1]!.icon, 'lucide:square-plus', '空页签图标')
  assert.equal(cards[0]!.renamable && cards[0]!.droppable, true)
  const switched = slotTabsModel(tabs, 't2')
  assert.equal(switched[0]!.active, false)
  assert.equal(switched[1]!.active, true, 'activeTab 切换只改变激活态')
  assert.equal(Object.hasOwn(cards[0]!, 'kind'), false, '普通页签不带种类分支')
})

test('设备偏好：旧字节里的助手页签插入位归一后丢弃，不再落盘', () => {
  const right = {
    ...DEFAULT_PREFS.dock.right,
    tabs: [...DEFAULT_PREFS.dock.right.tabs, { id: 't2', title: '', cards: [], solo: null }],
    assistantTabIndex: 1,
  }
  const normalized = normalizePrefs({
    dock: { ...DEFAULT_PREFS.dock, right },
  } as unknown as Parameters<typeof normalizePrefs>[0])
  assert.equal('assistantTabIndex' in normalized.dock.right, false, '右槽偏好不保留旧助手页签位')
  assert.equal('assistantTabIndex' in normalized.dock.left, false, '左槽偏好也不保留助手页签位')
})

test('页签条模型：只剩一张页签时不可关（保持原有边界）', () => {
  const one = slotTabsModel([tab('home', [])], 'home')
  assert.equal(one.length, 1)
  assert.equal(one[0]!.closable, false)
  const two = slotTabsModel([tab('home', []), tab('t2', [])], 'home')
  assert.equal(two.every((t) => t.closable), true)
})

test('页签图标可显式配置：自定义优先、清空回落内容派生；归一保留非空图标并丢坏值', () => {
  const custom = [{ id: 'home', title: '', icon: 'lucide:star', cards: [{ kind: 'block' as const, block: 'page' }], solo: null }]
  const resolve = (entry: DockEntry): string | undefined => (entry.kind === 'block' ? 'lucide:file' : undefined)
  const models = slotTabsModel(custom, 'home', resolve)
  assert.equal(models[0]!.icon, 'lucide:star', '显式图标覆盖内容派生图标')
  assert.equal(models[0]!.customIcon, true, '标记为显式配置')
  const auto = slotTabsModel([{ ...custom[0]!, icon: '   ' }], 'home', resolve)
  assert.equal(auto[0]!.icon, 'lucide:file', '空图标回落到内容派生')
  assert.equal(auto[0]!.customIcon, false)
  const withIcon = normalizePrefs({
    dock: {
      ...DEFAULT_PREFS.dock,
      left: {
        ...DEFAULT_PREFS.dock.left,
        tabs: [{ id: 'home', title: '', icon: 'lucide:star', cards: [], solo: null }],
      },
    },
  } as unknown as Parameters<typeof normalizePrefs>[0])
  assert.equal(withIcon.dock.left.tabs[0]!.icon, 'lucide:star', '设备/库偏好归一保留页签图标')
  const bad = normalizePrefs({
    dock: {
      ...DEFAULT_PREFS.dock,
      left: {
        ...DEFAULT_PREFS.dock.left,
        tabs: [{ id: 'home', title: '', icon: 42, cards: [], solo: null }],
      },
    },
  } as unknown as Parameters<typeof normalizePrefs>[0])
  assert.equal('icon' in bad.dock.left.tabs[0]!, false, '非字符串图标直接丢掉，不产生死字段')
  assert.equal(normalizePrefs(undefined).dock.left.tabs[0]!.icon, undefined, '缺省不写 icon，继续按内容派生')
})

test('面板候选表：顺序固定为资料库/助手/搜索/复习/目录归属/知识库/日历/回收站/固定块/空白页签，图标来自各自目录', () => {
  const items = dockPanelItems({ assistantAvailable: true, hasBlocks: true })
  assert.deepEqual(
    items.map((i) => i.id),
    ['longlib', 'assistant', 'search', 'cards', 'belongs', 'library', 'calendar', 'trash', 'shortcut', 'blank-tab'],
  )
  assert.equal(items.every((i) => i.disabledReason === undefined), true, '空页签且桌面版可用时都可选')
  assert.equal(items[0]!.label, 'ui.lib.title')
  assert.equal(items[0]!.icon, 'lucide:library')
  assert.equal(items[1]!.label, 'ui.dock.panel.assistant')
  assert.equal(items[1]!.icon, 'lucide:sparkles')
  assert.equal(items[2]!.icon, 'lucide:search')
  assert.equal(items[3]!.icon, 'lucide:square-stack')
  assert.equal(items[4]!.icon, 'lucide:list-tree')
  assert.equal(items[5]!.icon, 'lucide:library')
  assert.equal(items[6]!.icon, 'lucide:calendar-days')
  assert.equal(items[7]!.icon, 'lucide:trash-2')
  assert.equal(items[8]!.icon, 'lucide:pin')
  assert.equal(items[9]!.icon, 'lucide:square-plus')
})

test('面板候选表：多实例可重复添加，面板不再因已存在而禁用；助手不可达/无块才禁用', () => {
  const items = dockPanelItems({ assistantAvailable: false, hasBlocks: false })
  assert.equal(items.some((i) => i.disabledReason === 'ui.dock.panel.existing'), false, '不再按「已存在」禁用')
  const byId = new Map(items.map((i) => [i.id, i]))
  assert.equal(byId.get('assistant')!.disabledReason, 'ui.dock.panel.desktopOnly')
  assert.equal(byId.get('assistant')!.hint, undefined)
  for (const id of ['longlib', 'search', 'belongs', 'library', 'calendar', 'trash']) {
    assert.equal(byId.get(id)!.disabledReason, undefined, `${id} 可重复添加实例`)
  }
  assert.equal(byId.get('shortcut')!.disabledReason, 'ui.dock.panel.noBlocks')
  assert.equal(byId.get('blank-tab')!.disabledReason, undefined, '新建空白页签永远可用')

  const active = new Map(
    dockPanelItems({ assistantAvailable: true, assistantActive: true, hasBlocks: true }).map((i) => [i.id, i]),
  )
  assert.equal(active.get('assistant')!.hint, 'ui.dock.panel.active')
  assert.equal(active.get('assistant')!.disabledReason, undefined, '已打开时仍可点击聚焦')
})

test('页签/启动器文案键中英齐全', () => {
  const zh = readFileSync(new URL('../src/core/infra/msg.ts', import.meta.url), 'utf8')
  const en = ['msg-en-1.ts', 'msg-en-2.ts', 'msg-en-3.ts', 'msg-en-4.ts']
    .map((f) => readFileSync(new URL(`../src/core/infra/${f}`, import.meta.url), 'utf8'))
    .join('\n')
  for (const key of [
    'ui.dock.addPanel',
    'ui.dock.launcherTitle',
    'ui.lib.title',
    'ui.dock.panel.assistant',
    'ui.dock.panel.search',
    'ui.dock.panel.belongs',
    'ui.dock.panel.library',
    'ui.dock.panel.calendar',
    'ui.dock.panel.trash',
    'ui.dock.panel.pin',
    'ui.dock.panel.blankTab',
    'ui.dock.panel.existing',
    'ui.dock.panel.desktopOnly',
    'ui.dock.panel.noBlocks',
    'ui.dock.panel.active',
    'ui.dock.tabClose',
    'ui.dock.tabRename',
    'ui.dock.tabIcon',
    'ui.dock.tabIconAuto',
    'ui.tabs.rename',
  ]) {
    assert.ok(zh.includes(`'${key}'`), `中文字典包含 ${key}`)
    assert.ok(en.includes(`'${key}'`), `英文字典包含 ${key}`)
  }
})
