/**
 * 侧槽「添加面板」与空态启动器共用的候选表。
 *
 * 菜单（`+`）和空页签启动器必须列同一组真实面板，禁用原因也从这一份算，
 * 免得两个入口各写一张表后一边能点、一边灰着。候选只描述「有什么、能不能用」，
 * 真正动作由装配层按 id 路由到既有 addUtility/addDerived/addShortcut/助手入口/新页签。
 * 派生卡／工具面可同时存在多个实例，所以「已经有一张」不再禁用对应行。
 */
import type { MsgId } from '../infra/msg.ts'
import { DERIVED_CARDS, type DerivedCardId } from './dock.ts'
import { UTILITY_FACES } from './utility-face.ts'

export type DockPanelId =
  | 'longlib'
  | 'doctree'
  | 'assistant'
  | 'search'
  | 'cards'
  | 'belongs'
  | 'library'
  | 'calendar'
  | 'trash'
  | 'shortcut'
  | 'blank-tab'

export interface DockPanelItem {
  id: DockPanelId
  icon: string
  label: MsgId
  /** 可用时的短提示（如助手已打开） */
  hint?: MsgId
  /** 不可用原因；有它即禁用并显示原因 */
  disabledReason?: MsgId
}

export interface DockPanelFacts {
  assistantAvailable: boolean
  assistantActive?: boolean
  /** 库里有没有可固定的块或页面 */
  hasBlocks: boolean
}

function derived(id: DerivedCardId): { icon: string; label: string } {
  const decl = DERIVED_CARDS.find((d) => d.id === id)
  return decl ? { icon: decl.icon, label: decl.label } : { icon: 'lucide:layout-grid', label: 'ui.dock.panel.blankTab' }
}

const SEARCH_ICON = UTILITY_FACES.find((d) => d.id === 'search')?.icon ?? 'lucide:search'
const LIBRARY = derived('library')
const CALENDAR = derived('calendar')
const TRASH = derived('trash')

export function dockPanelItems(facts: DockPanelFacts): DockPanelItem[] {
  const items: DockPanelItem[] = [
    {
      id: 'longlib',
      icon: derived('longlib').icon,
      label: 'ui.lib.title',
    },
    {
      id: 'doctree',
      icon: derived('doctree').icon,
      label: 'ui.dock.panel.doctree',
    },
    {
      id: 'assistant',
      icon: 'lucide:sparkles',
      label: 'ui.dock.panel.assistant',
      ...(facts.assistantAvailable && facts.assistantActive === true ? { hint: 'ui.dock.panel.active' as MsgId } : {}),
      ...(!facts.assistantAvailable ? { disabledReason: 'ui.dock.panel.desktopOnly' as MsgId } : {}),
    },
    {
      id: 'search',
      icon: SEARCH_ICON,
      label: 'ui.dock.panel.search',
    },
    {
      id: 'cards',
      icon: 'lucide:square-stack',
      label: 'ui.card.title',
    },
    {
      id: 'belongs',
      icon: derived('belongs').icon,
      label: 'ui.dock.panel.belongs',
    },
    {
      id: 'library',
      icon: LIBRARY.icon,
      label: 'ui.dock.panel.library',
    },
    {
      id: 'calendar',
      icon: CALENDAR.icon,
      label: 'ui.dock.panel.calendar',
    },
    {
      id: 'trash',
      icon: TRASH.icon,
      label: 'ui.dock.panel.trash',
    },
    {
      id: 'shortcut',
      icon: 'lucide:pin',
      label: 'ui.dock.panel.pin',
      ...(!facts.hasBlocks ? { disabledReason: 'ui.dock.panel.noBlocks' as MsgId } : {}),
    },
    {
      id: 'blank-tab',
      icon: 'lucide:square-plus',
      label: 'ui.dock.panel.blankTab',
    },
  ]
  return items
}
