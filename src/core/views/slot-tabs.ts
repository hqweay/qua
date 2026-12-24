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
  /** 最终显示的图标：显式配置优先，否则按页签内容派生 */
  icon: string
  /** 这一页签是否有显式配置的图标（空串＝跟内容自动派生） */
  customIcon: boolean
  active: boolean
  closable: boolean
  renamable: boolean
  droppable: boolean
  /** 整面页签（只放一样东西）：改回卡片／拖卡判据读它 */
  full: boolean
}

export interface SlotTabSource {
  id: string
  title: string
  /** 显式配置的页签图标；缺省/空串＝按内容派生 */
  icon?: string
  cards: readonly DockEntry[]
  full?: true
}

/**
 * 生成页签条模型：最后一张普通页签不可关（状态层也拒绝）；
 * 页签改名与拖卡对所有普通页签统一生效。
 */
export function slotTabsModel(
  tabs: readonly SlotTabSource[],
  activeTab: string,
  resolveCardIcon?: DockTabIconResolver,
  /** 整面页签没起过名时，用它装的那一样东西的名字 */
  resolveTitle?: (entry: DockEntry) => string,
): SlotTabModel[] {
  return tabs.map((tab) => {
    const custom = typeof tab.icon === 'string' ? tab.icon.trim() : ''
    return {
      id: tab.id,
      title: tab.title.trim() === '' && tab.full && tab.cards[0] ? (resolveTitle?.(tab.cards[0]) ?? '') : tab.title,
      icon: custom !== '' ? custom : dockTabIcon(tab.cards, resolveCardIcon),
      customIcon: custom !== '',
      active: tab.id === activeTab,
      closable: tabs.length > 1,
      renamable: true,
      droppable: tab.full !== true,
      full: tab.full === true,
    }
  })
}
