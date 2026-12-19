/**
 * 侧槽页签条的纯视图模型：普通页签来自设备偏好的 `DockTab`，右槽另有一个**虚拟**的
 * 「AI 助手」面板页签（共享右槽面板，不在 `tabs` 里落盘）。图标从页签内容派生，
 * 激活、可关闭、可改名、可收卡都由这一份算好，UI 不再按 kind/侧别特判。
 */
import type { DockEntry, DockTabIconResolver } from './dock.ts'
import { dockTabIcon } from './dock.ts'

export const ASSISTANT_SLOT_TAB_ID = 'slot:assistant'
export const ASSISTANT_SLOT_TAB_ICON = 'lucide:sparkles'

export type SlotTabKind = 'cards' | 'assistant'

export interface SlotTabModel {
  id: string
  title: string
  icon: string
  active: boolean
  kind: SlotTabKind
  closable: boolean
  renamable: boolean
  droppable: boolean
}

export interface SlotTabSource {
  id: string
  title: string
  cards: readonly DockEntry[]
}

export interface AssistantSlotTabFacts {
  /** 右槽此刻真的由助手面板占据（助手侧栏可见） */
  active: boolean
  /** 已本地化的面板名 */
  title: string
  /** 虚拟页签在普通页签间的插入位（0＝最前，tabs.length＝末尾）；缺省或越界取末尾 */
  index?: number
}

/**
 * 生成页签条模型：助手激活时普通页签全部失活（切回普通页签由调用方隐藏助手，不关右槽）；
 * 最后一张普通页签不可关（状态层也拒绝）；助手页签仅在自身激活时可关（关闭＝收起助手回当前普通页签）。
 * 助手页签是虚拟页签，但和普通页签一样参与拖拽排序，位置由 `assistant.index` 给出。
 */
export function slotTabsModel(
  tabs: readonly SlotTabSource[],
  activeTab: string,
  assistant: AssistantSlotTabFacts | null,
  resolveCardIcon?: DockTabIconResolver,
): SlotTabModel[] {
  const assistantActive = assistant?.active === true
  const out: SlotTabModel[] = tabs.map((tab) => ({
    id: tab.id,
    title: tab.title,
    icon: dockTabIcon(tab.cards, resolveCardIcon),
    active: !assistantActive && tab.id === activeTab,
    kind: 'cards',
    closable: tabs.length > 1,
    renamable: true,
    droppable: true,
  }))
  if (assistant) {
    const raw = assistant.index
    const at = raw === undefined || !Number.isFinite(raw)
      ? out.length
      : Math.min(Math.max(0, Math.floor(raw)), out.length)
    out.splice(at, 0, {
      id: ASSISTANT_SLOT_TAB_ID,
      title: assistant.title,
      icon: ASSISTANT_SLOT_TAB_ICON,
      active: assistantActive,
      kind: 'assistant',
      closable: assistantActive,
      renamable: false,
      droppable: false,
    })
  }
  return out
}

/**
 * 重排含虚拟助手页签的侧槽页签顺序（纯函数）：
 * `tabIds` 是普通页签 id，`assistantIndex` 是助手在普通页签间的插入位（null＝无助手）；
 * 返回新普通页签顺序与新的助手插入位（无助手时为 null）；源/目标不在列表中返回 null。
 */
export function reorderSlotTabOrder(
  tabIds: readonly string[],
  assistantIndex: number | null,
  sourceId: string,
  targetId: string,
  place: 'before' | 'after',
): { tabs: string[]; assistantIndex: number | null } | null {
  if (sourceId === targetId) return null
  const tokens: string[] = []
  const at = assistantIndex === null
    ? -1
    : Math.min(Math.max(0, Math.floor(assistantIndex)), tabIds.length)
  for (let i = 0; i <= tabIds.length; i++) {
    if (i === at) tokens.push(ASSISTANT_SLOT_TAB_ID)
    if (i < tabIds.length) tokens.push(tabIds[i]!)
  }
  const from = tokens.indexOf(sourceId)
  if (from < 0 || tokens.indexOf(targetId) < 0) return null
  tokens.splice(from, 1)
  const targetAt = tokens.indexOf(targetId)
  tokens.splice(place === 'before' ? targetAt : targetAt + 1, 0, sourceId)
  const tabs: string[] = []
  let nextAssistant: number | null = null
  for (const token of tokens) {
    if (token === ASSISTANT_SLOT_TAB_ID) nextAssistant = tabs.length
    else tabs.push(token)
  }
  return { tabs, assistantIndex: nextAssistant }
}
