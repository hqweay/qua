import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('侧栏页签拖拽排序：页签标签可拖动，拖起/经过/落下只走 reorderTab，带方向指示', () => {
  const tabs = read('src/ui/dock/slot-tabs.ts')
  const docks = read('src/app/wiring/docks.ts')
  const dnd = read('src/view/dnd.ts')
  const css = read('src/styles/slots.css')
  assert.match(dnd, /export const DOCK_TAB_MIME = 'application\/x-qua-dock-tab'/, '页签拖拽载荷独立 MIME')
  assert.match(tabs, /reorderTab\?\(sourceSide: string, sourceTabId: string, targetTabId: string, place: 'before' \| 'after'\): void/, '槽页签回调暴露排序语义')
  assert.match(tabs, /tabEl\.draggable = true[\s\S]*?addEventListener\('dragstart',[\s\S]*?e\.dataTransfer\.setData\(DOCK_TAB_MIME, JSON\.stringify\(\{[\s\S]*?e\.dataTransfer\.setData\('text\/plain', tabEl\.dataset\.title \|\| tabId\)/, '拖起页签写载荷与可读文本')
  assert.match(tabs, /tabEl\.addEventListener\('dragover',[\s\S]*?hasDockTabPayload\(e\.dataTransfer\)[\s\S]*?orient === 'v' \? e\.clientY < rect\.top \+ rect\.height \/ 2 : e\.clientX < rect\.left \+ rect\.width \/ 2[\s\S]*?tabEl\.dataset\.tabDrop = place/, '悬停半区决定插入到前/后并显示指示')
  assert.match(tabs, /tabEl\.addEventListener\('drop',[\s\S]*?parseTabDragPayload\(e\.dataTransfer\?\.getData\(DOCK_TAB_MIME\) \?\? ''\)[\s\S]*?handlersOf\.get\(root\)\?\.reorderTab\?\.\(payload\.side, payload\.id, tabEl\.dataset\.tabId \?\? id, place\)/, '落下交给 reorderTab 并阻止卡片落点误处理')
  assert.match(tabs, /tabEl\.addEventListener\('dragend',[\s\S]*?delete tabEl\.dataset\.dragging[\s\S]*?clearTabDropMarks\(root\)/, 'dragend 清理拖拽与指示态')
  assert.doesNotMatch(tabs, /assistant|SlotTabKind|draggedAssistantTab/, '页签条无助手虚拟页签特判')
  assert.doesNotMatch(docks, /ASSISTANT_SLOT_TAB_ID|assistantTabPresent|reorderSlotTabOrder/, '页签重排只处理普通页签')
  assert.match(docks, /if \(sourceSide === side\) \{\s*if \(sourceTabId === targetTabId\) return[\s\S]*?const \[tab\] = slot\.tabs\.splice\(i, 1\)[\s\S]*?slot\.tabs\.splice\(place === 'before' \? ti : ti \+ 1, 0, tab\)[\s\S]*?saveTabState\(\)/, '同侧拖拽按目标页签前后重排并保存，同 ID 仅在同侧无操作')
  assert.match(docks, /if \(srcSlot\.tabs\.length <= 1\) return[\s\S]*?srcSlot\.tabs\.splice\(srcIndex, 1\)[\s\S]*?const destinationTabId = uniqueDockTabId\([\s\S]*?moveDockTabCollapsedState\([\s\S]*?moveWindowFold\(sourceSide, tab\.id, side, destinationTabId, e\)[\s\S]*?slot\.activeTab = destinationTabId[\s\S]*?saveTabState\(\)/, '跨侧移入时目标 ID 不重且卡片折叠/窗口实例状态随新身份迁移')
  assert.match(docks, /slot\.tabsEl\.dataset\.dockSide = side/, '渲染页签条前写入所在侧别')
  assert.match(css, /\.dock-tab\[data-tab-drop='before'\]\s*\{\s*box-shadow:\s*inset 2px 0 0 var\(--ui-accent\);/, '前插指示线使用强调色 token')
  assert.match(css, /\.dock-tab\[data-tab-drop='after'\]\s*\{\s*box-shadow:\s*inset -2px 0 0 var\(--ui-accent\);/, '后插指示线使用强调色 token')
})

test('窗口摆放跨侧共存：从正文新增不搬走对侧，显式拖动卡片才搬家；同页签不重复；pin/折叠/清理按摆放', () => {
  const docks = read('src/app/wiring/docks.ts')
  const menus = read('src/app/wiring/dock-menus.ts')
  const prefs = read('src/core/storage/prefs.ts')
  assert.doesNotMatch(docks, /跨侧仍唯一|另一侧任何 tab 里有它都搬过来/, 'openWindow 不再跨侧搬走已有摆放')
  assert.match(
    docks,
    /function openWindowNow\([\s\S]*?const tab = cardTabOf\(side\)[\s\S]*?if \(!findDock\(tab\.cards, key\)\)[\s\S]*?dock\.pinnedCards\[windowPinKey\(side, tab\.id, entry\)\] = true/,
    '新增摆放只挂当前侧的普通页签（整面页签只放一样东西，不收第二张），同页签已有不重复、pin 按摆放键存',
  )
  assert.match(docks, /function moveCard\([\s\S]*?moveWindowFold\([\s\S]*?moveCardPin\(/, '显式卡片跨侧/跨页签移动迁移折叠与常驻')
  assert.match(docks, /function dropCardOnTab\([\s\S]*?src\.side !== side[\s\S]*?moveWindowFold[\s\S]*?moveCardPin[\s\S]*?else \{[\s\S]*?copyCardPin/, '跨侧卡片搬家迁移；同侧复制是新摆放')
  assert.match(docks, /function closeCard\(side: 'left' \| 'right', key: string, tabId\?: string\)/, '关闭按侧别+页签定位摆放')
  assert.match(menus, /onClose: \(blockId, tabId\) => deps\.closeCard\(side, blockId, tabId\)/, '窗口关闭回调透传 tabId')
  assert.match(docks, /pruneEphemeralWindows\(before, dock\.pinnedCards, \(e\) => windowPinKey\(side, t\.id, e\)\)/, '启动清理按摆放 pin 键判断')
  assert.match(prefs, /const shared = \(e: DockEntry\): boolean => e\.kind !== 'cmd' && e\.kind !== 'block'/, '归一化只放开块窗口跨侧共存，内置卡/快捷去重不变')
})

test('窗口卡实例按 tab 隔离：同块在不同 tab 各建一台编辑器/卡片，不再同侧跨 tab 共用', () => {
  const docks = read('src/app/wiring/docks.ts')
  const windows = read('src/ui/dock/dock-windows.ts')
  assert.match(docks, /const viewKey = \(side: 'left' \| 'right', tabId: string, key: string\): string => `\$\{side\}:\$\{tabId\}:\$\{key\}`/, '派生/工具卡视图实例缓存键带 tab 身份')
  assert.match(docks, /const windowInstanceKey = \(tabId: string, blockId: string\): string => `\$\{tabId\}:\$\{blockId\}`/, '窗口实例键带 tab 身份')
  assert.match(docks, /for \(const tab of slotOf\(side\)\.tabs\)[\s\S]*?instances\.push\(\{ key: windowInstanceKey\(tab\.id, entry\.block\), blockId: entry\.block, tabId: tab\.id \}\)/, '窗口管理按每个 tab 的块分别登记实例')
  assert.match(docks, /winCards\.get\(windowInstanceKey\(activeTab\.id, card\.block\)\)/, '当前 tab 只取自己的窗口实例节点')
  assert.match(docks, /cardStateFor\(side: 'left' \| 'right', id: string, tabId\?: string\): DockCardState \{[\s\S]*?const tab = tabOf\(side, tabId\)[\s\S]*?cardInstanceId\(side, tab\.id, id\)/, '卡片状态与拖拽载荷按所属 tab 计算')
  assert.match(windows, /export interface DockWindowInstance \{[\s\S]*?key: string[\s\S]*?blockId: string[\s\S]*?tabId\?: string/, '窗口管理器接收实例键/块 id/tab id')
  assert.match(windows, /private readonly windows = new Map<string, \{[\s\S]*?blockId: string[\s\S]*?tabId\?: string/, '窗口对象保存块 id 与所属 tab，按实例键索引')
  assert.match(windows, /private readonly expandedByCard = new Map<string, Set<string>>\(\)/, '上下文展开栈按实例键隔离')
})
