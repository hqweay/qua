import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('侧栏页签拖拽排序：页签标签可拖动、拖起/经过/落下只走 reorderTab，带方向指示且不丢关闭按钮', () => {
  const tabs = read('src/ui/dock/slot-tabs.ts')
  const docks = read('src/app/wiring/docks.ts')
  const dnd = read('src/view/dnd.ts')
  const css = read('src/styles/slots.css')
  assert.match(dnd, /export const DOCK_TAB_MIME = 'application\/x-qua-dock-tab'/, '页签拖拽载荷独立 MIME')
  assert.match(tabs, /reorderTab\?\(sourceSide: string, sourceTabId: string, targetTabId: string, place: 'before' \| 'after'\): void/, '槽页签回调暴露排序语义')
  assert.match(tabs, /tabEl\.draggable = true[\s\S]*?addEventListener\('dragstart',[\s\S]*?e\.dataTransfer\.setData\(DOCK_TAB_MIME, JSON\.stringify\(\{[\s\S]*?e\.dataTransfer\.setData\('text\/plain', tabEl\.dataset\.title \|\| tabId\)/, '拖起页签写载荷与可读文本')
  assert.match(tabs, /tabEl\.addEventListener\('dragover',[\s\S]*?hasDockTabPayload\(e\.dataTransfer\)[\s\S]*?const place = e\.clientX < rect\.left \+ rect\.width \/ 2 \? 'before' : 'after'[\s\S]*?tabEl\.dataset\.tabDrop = place/, '悬停半区决定插入到前/后并显示指示')
  assert.match(tabs, /tabEl\.addEventListener\('drop',[\s\S]*?parseTabDragPayload\(e\.dataTransfer\?\.getData\(DOCK_TAB_MIME\) \?\? ''\)[\s\S]*?handlersOf\.get\(root\)\?\.reorderTab\?\.\(payload\.side, payload\.id, tabEl\.dataset\.tabId \?\? id, place\)/, '落下交给 reorderTab 并阻止卡片落点误处理')
  assert.match(tabs, /tabEl\.addEventListener\('dragend',[\s\S]*?delete tabEl\.dataset\.dragging[\s\S]*?clearTabDropMarks\(root\)/, 'dragend 清理拖拽与指示态')
  assert.match(tabs, /if \(kind !== 'assistant'\) \{[\s\S]*?\}\s*tabEl\.draggable = true/, '助手虚拟页签同样可拖起，不只普通页签可拖')
  assert.match(tabs, /draggedAssistantTab && \(root\.dataset\.dockSide \?\? ''\) !== 'right'[\s\S]*?return/, '助手页签只在右槽内拖排，不往左槽给假落点')
  assert.match(docks, /sourceAssistant \|\| targetAssistant[\s\S]*?reorderSlotTabOrder\(/, '助手页签同侧拖排走含虚拟页签的纯重排')
  assert.match(docks, /if \(sourceAssistant && \(!assistantTabPresent\(sourceSide\) \|\| sourceSide !== side\)\) return/, '助手页签不可跨侧搬走')
  assert.match(docks, /function reorderTab\([\s\S]*?if \(sourceSide === side\) \{[\s\S]*?const \[tab\] = slot\.tabs\.splice\(i, 1\)[\s\S]*?slot\.tabs\.splice\(place === 'before' \? ti : ti \+ 1, 0, tab\)[\s\S]*?saveTabState\(\)/, '同侧拖拽按目标页签前后重排并保存')
  assert.match(docks, /if \(srcSlot\.tabs\.length <= 1\) return[\s\S]*?srcSlot\.tabs\.splice\(srcIndex, 1\)[\s\S]*?slot\.activeTab = tab\.id[\s\S]*?saveTabState\(\)/, '跨侧拖入时源侧至少保留一张页签并保持激活态')
  assert.match(docks, /slot\.tabsEl\.dataset\.dockSide = side/, '渲染页签条前写入所在侧别')
  assert.match(css, /\.dock-tab\[data-tab-drop='before'\]\s*\{\s*box-shadow:\s*inset 2px 0 0 var\(--ui-accent\);/, '前插指示线使用强调色 token')
  assert.match(css, /\.dock-tab\[data-tab-drop='after'\]\s*\{\s*box-shadow:\s*inset -2px 0 0 var\(--ui-accent\);/, '后插指示线使用强调色 token')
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
