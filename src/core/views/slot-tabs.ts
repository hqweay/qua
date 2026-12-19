/**
 * 侧槽页签条的纯视图模型：普通页签来自设备偏好的 `DockTab`，图标从页签内容派生，
 * 激活与可关闭态由这一份算好，UI 不再按侧别特判。AI 助手是接管整个侧槽的工作面板，
 * 不是页签，也不在这个模型里。
 */
import type { DockEntry, DockTabIconResolver } from './dock.ts'
import { dockTabIcon } from './dock.ts'

export interface SlotTabModel {
  id: string
  title: string
  icon: string
  active: boolean
  closable: boolean
  renamable: boolean
  droppable: boolean
}

export interface SlotTabSource {
  id: string
  title: string
  cards: readonly DockEntry[]
}

/**
 * 生成页签条模型：最后一张普通页签不可关（状态层也拒绝）；
 * 页签改名与拖卡对所有普通页签统一生效。
 */
export function slotTabsModel(
  tabs: readonly SlotTabSource[],
  activeTab: string,
  resolveCardIcon?: DockTabIconResolver,
): SlotTabModel[] {
  return tabs.map((tab) => ({
    id: tab.id,
    title: tab.title,
    icon: dockTabIcon(tab.cards, resolveCardIcon),
    active: tab.id === activeTab,
    closable: tabs.length > 1,
    renamable: true,
    droppable: true,
  }))
}
