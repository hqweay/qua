/**
 * 侧槽胶囊页签/添加面板/空态启动器共用的纯模型：
 * 页签前置图标派生、页签条激活与可关闭态、面板候选的禁用原因。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dockTabIcon, type DockEntry } from '../src/core/views/dock.ts'
import { dockPanelItems } from '../src/core/views/dock-panels.ts'
import { DEFAULT_PREFS, normalizePrefs } from '../src/core/infra/workspace.ts'
import {
  ASSISTANT_SLOT_TAB_ICON,
  ASSISTANT_SLOT_TAB_ID,
  reorderSlotTabOrder,
  slotTabsModel,
} from '../src/core/views/slot-tabs.ts'

const tab = (id: string, cards: DockEntry[], title = '') => ({ id, title, cards })

test('页签前置图标由内容派生：空页签给添加、多卡给分层、单卡用卡自身图标', () => {
  assert.equal(dockTabIcon([]), 'lucide:square-plus', '空页签给添加入口图标')
  assert.equal(dockTabIcon([{ kind: 'tray', id: 't', cards: [] }]), 'lucide:square-plus', '只有空盘＝空页签')
  assert.equal(dockTabIcon([{ kind: 'derived', card: 'trash' }]), 'lucide:trash-2', '单张派生卡用目录图标')
  assert.equal(dockTabIcon([{ kind: 'derived', card: 'library' }]), 'lucide:library')
  assert.equal(dockTabIcon([{ kind: 'derived', card: 'calendar' }]), 'lucide:calendar')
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
  const models = slotTabsModel(tabs, 'home', null, resolve)
  assert.equal(models[0]!.icon, 'lucide:star', '页签模型接入单卡解析器')
  assert.equal(models[1]!.icon, 'lucide:square-plus', '空页签保持 square-plus')
  // 拖入/删除后卡列表变化，重算模型图标随之切换
  const withMore = slotTabsModel([tab('home', [{ kind: 'block', block: 'page' }, { kind: 'cmd', command: 'x' }])], 'home', null, resolve)
  assert.equal(withMore[0]!.icon, 'lucide:layers')
  const backToOne = slotTabsModel([tab('home', [{ kind: 'cmd', command: 'x' }])], 'home', null, resolve)
  assert.equal(backToOne[0]!.icon, 'lucide:search')
})

test('页签条模型：助手作为右槽虚拟页签追加在普通页签后，激活时普通页签失活', () => {
  const tabs = [tab('home', [{ kind: 'derived', card: 'trash' }]), tab('t2', [])]
  const cards = slotTabsModel(tabs, 'home', null)
  assert.deepEqual(cards.map((t) => t.id), ['home', 't2'], '无助手桥时不加虚拟页签')
  assert.equal(cards[0]!.active, true)
  assert.equal(cards[1]!.active, false)
  assert.equal(cards[0]!.closable, true, '多普通页签可关')
  assert.equal(cards[0]!.icon, 'lucide:trash-2')
  assert.equal(cards[1]!.icon, 'lucide:square-plus', '空页签图标')
  assert.equal(cards[0]!.renamable && cards[0]!.droppable, true)

  const withAssistant = slotTabsModel(tabs, 'home', { active: true, title: 'AI 助手' })
  assert.equal(withAssistant.length, 3)
  const assistant = withAssistant[2]!
  assert.equal(assistant.id, ASSISTANT_SLOT_TAB_ID)
  assert.equal(assistant.kind, 'assistant')
  assert.equal(assistant.icon, ASSISTANT_SLOT_TAB_ICON)
  assert.equal(assistant.title, 'AI 助手')
  assert.equal(assistant.active, true, '助手可见时助手页签激活')
  assert.equal(withAssistant[0]!.active, false, '助手激活时普通页签全部失活')
  assert.equal(withAssistant[1]!.active, false)
  assert.equal(assistant.closable, true, '助手激活时可从页签关闭（收起助手）')
  assert.equal(assistant.renamable, false, '助手是系统虚拟页签，不可改名')
  assert.equal(assistant.droppable, false, '助手不是卡片栈，不接拖卡')

  const hid = slotTabsModel(tabs, 't2', { active: false, title: 'AI 助手' })
  assert.equal(hid[0]!.active, false)
  assert.equal(hid[1]!.active, true, '助手不可见时普通 activeTab 生效')
  assert.equal(hid[2]!.active, false)
  assert.equal(hid[2]!.closable, false, '助手未激活时页签没有可关的面板')
})

test('页签条模型：助手虚拟页签可按 index 插在普通页签之间，缺省/越界回末尾', () => {
  const tabs = [tab('a', []), tab('b', []), tab('c', [])]
  assert.deepEqual(slotTabsModel(tabs, 'a', { active: false, title: 'AI 助手', index: 0 }).map((t) => t.id), [
    ASSISTANT_SLOT_TAB_ID,
    'a',
    'b',
    'c',
  ])
  assert.deepEqual(slotTabsModel(tabs, 'a', { active: false, title: 'AI 助手', index: 2 }).map((t) => t.id), [
    'a',
    'b',
    ASSISTANT_SLOT_TAB_ID,
    'c',
  ])
  assert.deepEqual(slotTabsModel(tabs, 'a', { active: false, title: 'AI 助手', index: 99 }).map((t) => t.id), [
    'a',
    'b',
    'c',
    ASSISTANT_SLOT_TAB_ID,
  ])
})

test('页签重排纯逻辑：助手页签与普通页签同侧重排，跨侧搬普通页签保持助手插入位', () => {
  assert.deepEqual(reorderSlotTabOrder(['a', 'b'], 2, ASSISTANT_SLOT_TAB_ID, 'a', 'before'), {
    tabs: ['a', 'b'],
    assistantIndex: 0,
  })
  assert.deepEqual(reorderSlotTabOrder(['a', 'b'], 1, 'b', ASSISTANT_SLOT_TAB_ID, 'before'), {
    tabs: ['a', 'b'],
    assistantIndex: 2,
  })
  assert.deepEqual(reorderSlotTabOrder(['a', 'b'], 1, 'a', 'b', 'after'), {
    tabs: ['b', 'a'],
    assistantIndex: 0,
  })
  assert.deepEqual(reorderSlotTabOrder(['a', 'b'], null, 'a', 'b', 'after'), {
    tabs: ['b', 'a'],
    assistantIndex: null,
  })
  assert.equal(reorderSlotTabOrder(['a', 'b'], 1, 'a', 'a', 'before'), null)
  assert.equal(reorderSlotTabOrder(['a', 'b'], 1, 'x', 'a', 'before'), null)
})

test('设备偏好：右槽助手页签插入位只存右槽，越界/坏值归一或丢弃', () => {
  const right = {
    ...DEFAULT_PREFS.dock.right,
    tabs: [...DEFAULT_PREFS.dock.right.tabs, { id: 't2', title: '', cards: [], solo: null }],
  }
  const withIndex = (assistantTabIndex: unknown) =>
    normalizePrefs({
      dock: { ...DEFAULT_PREFS.dock, right: { ...right, assistantTabIndex } },
    } as unknown as Parameters<typeof normalizePrefs>[0])
  assert.equal(withIndex(1).dock.right.assistantTabIndex, 1, '中间插入位保留')
  assert.equal(withIndex(2).dock.right.assistantTabIndex, undefined, '末尾等于默认，不落多余字段')
  assert.equal(withIndex(-3).dock.right.assistantTabIndex, 0, '负值收束到最前')
  assert.equal(withIndex('x').dock.right.assistantTabIndex, undefined, '坏值丢弃')
  const leftOnly = normalizePrefs({
    dock: { ...DEFAULT_PREFS.dock, left: { ...DEFAULT_PREFS.dock.left, assistantTabIndex: 0 } },
  } as unknown as Parameters<typeof normalizePrefs>[0])
  assert.equal(leftOnly.dock.left.assistantTabIndex, undefined, '左槽不保存助手页签位')
})

test('页签条模型：只剩一张普通页签时不可关（保持原有边界），助手虚拟页签不计入张数', () => {
  const one = slotTabsModel([tab('home', [])], 'home', { active: false, title: 'AI 助手' })
  assert.equal(one[0]!.closable, false)
  assert.equal(one[1]!.closable, false)
  const two = slotTabsModel([tab('home', []), tab('t2', [])], 'home', null)
  assert.equal(two.every((t) => t.closable), true)
})

test('面板候选表：顺序固定为助手/搜索/目录/知识库/日历/回收站/固定块/空白页签，图标来自各自目录', () => {
  const items = dockPanelItems({ assistantAvailable: true, hasBlocks: true })
  assert.deepEqual(
    items.map((i) => i.id),
    ['assistant', 'search', 'belongs', 'library', 'calendar', 'trash', 'shortcut', 'blank-tab'],
  )
  assert.equal(items.every((i) => i.disabledReason === undefined), true, '空页签且桌面版可用时都可选')
  assert.equal(items[0]!.label, 'ui.dock.panel.assistant')
  assert.equal(items[0]!.icon, 'lucide:sparkles')
  assert.equal(items[1]!.icon, 'lucide:search')
  assert.equal(items[2]!.icon, 'lucide:list-tree')
  assert.equal(items[3]!.icon, 'lucide:library')
  assert.equal(items[4]!.icon, 'lucide:calendar')
  assert.equal(items[5]!.icon, 'lucide:trash-2')
  assert.equal(items[6]!.icon, 'lucide:pin')
  assert.equal(items[7]!.icon, 'lucide:square-plus')
})

test('面板候选表：多实例可重复添加，面板不再因已存在而禁用；助手不可达/无块才禁用', () => {
  const items = dockPanelItems({ assistantAvailable: false, hasBlocks: false })
  assert.equal(items.some((i) => i.disabledReason === 'ui.dock.panel.existing'), false, '不再按「已存在」禁用')
  const byId = new Map(items.map((i) => [i.id, i]))
  assert.equal(byId.get('assistant')!.disabledReason, 'ui.dock.panel.desktopOnly')
  assert.equal(byId.get('assistant')!.hint, undefined)
  for (const id of ['search', 'belongs', 'library', 'calendar', 'trash']) {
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
  const en = readFileSync(new URL('../src/core/infra/msg-en-1.ts', import.meta.url), 'utf8')
  for (const key of [
    'ui.dock.addPanel',
    'ui.dock.launcherTitle',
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
  ]) {
    assert.ok(zh.includes(`'${key}'`), `中文字典包含 ${key}`)
    assert.ok(en.includes(`'${key}'`), `英文字典包含 ${key}`)
  }
})
