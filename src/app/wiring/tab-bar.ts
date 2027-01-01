/**
 * 页签条的装配：横竖摆法（设备偏好）与「最近关闭」名单的各个露面。
 * 名单的真相在页签状态层（`pages`），这里只把它翻成菜单行与起步页的行。
 */
import { closedTabKey, DEFAULT_TAB_BAR, type ClosedTab, type TabBarPrefs } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { Prefs } from '../../core/infra/workspace.ts'
import { mountTabRail } from '../../ui/chrome/tab-rail.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'
import type { TabInfo } from './pages.ts'

export interface TabBarDeps {
  rail: HTMLElement
  tabsEl: HTMLElement
  listEl: HTMLElement
  addEl: HTMLElement
  layers: Layers
  prefs: () => Prefs
  save: () => void
  /** 摆法变了 ⇒ 整条按新摆法重画一遍 */
  repaint: () => void
  listTabs: () => readonly TabInfo[]
  activateTab: (id: string) => void
  newTab: () => void
  listClosed: () => ClosedTab[]
  reopen: (key: string | undefined, onMissing: () => void) => boolean
  toast: (text: string) => void
}

/** 菜单里一次最多铺几条：再多就该搜索，而不是滚 */
const CLOSED_IN_LIST = 8

export function closedAgo(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  if (minutes < 1) return t('ui.tabs.justNow')
  if (minutes < 60) return t('ui.tabs.minutesAgo', { n: minutes })
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? t('ui.tabs.hoursAgo', { n: hours }) : t('ui.tabs.daysAgo', { n: Math.floor(hours / 24) })
}

export function setupTabBar(deps: TabBarDeps) {
  const { layers, prefs } = deps
  const patch = (next: Partial<TabBarPrefs>): void => {
    prefs().tabBar = { ...prefs().tabBar, ...next }
    deps.save()
  }
  const setSide = (side: TabBarPrefs['side']): void => {
    if (prefs().tabBar.side === side) return
    patch({ side })
    deps.repaint()
  }
  const toggleVertical = (): boolean => {
    setSide(prefs().tabBar.side === 'left' ? 'top' : 'left')
    return true
  }
  const toggleRail = (): boolean => {
    if (prefs().tabBar.side !== 'left') return false
    patch({ collapsed: !prefs().tabBar.collapsed })
    rail.apply(prefs().tabBar)
    return true
  }

  const reopen = (key?: string): boolean => {
    deps.reopen(key, () => deps.toast(t(key === undefined ? 'ui.tabs.closedEmpty' : 'ui.tabs.closedGone')))
    return true
  }
  const closedRows = (limit = Infinity): Row[] => {
    const now = Date.now()
    return deps.listClosed().slice(0, limit).map((entry) => ({
      id: `closed:${closedTabKey(entry)}`,
      label: entry.title,
      hint: closedAgo(entry.at, now),
      icon: entry.icon,
      onActivate: () => {
        reopen(closedTabKey(entry))
      },
    }))
  }
  /**
   * 全部页签与最近关闭是同一张切换面的两页：搜索、键盘、焦点归还、锚位都共用一层，
   * 只切行集；入口只报「从哪个按钮来、先看哪一页」，不各写一份菜单形状。
   */
  const openSwitcher = (initial: 'all' | 'closed', from?: HTMLElement | DOMRect): boolean => {
    const tabs = deps.listTabs()
    const openRows: Row[] = [
      ...tabs.map((tab) => ({
        id: tab.id,
        label: tab.title,
        ...(tab.names !== undefined && tab.names.length > 0 ? { search: tab.names.join(' ') } : {}),
        hint: tab.current ? t('ui.tabs.current') : '',
        // 图标回答「这是哪种表面」：由状态层从真实块标／表面目录算好，不从标题反推
        icon: tab.icon,
      })),
      // 条装满后 `+` 会随 tab 滚出视口，新建入口必须跟着溢出物收进集合。
      {
        id: 'tab/new',
        label: t('ui.tabs.new'),
        icon: 'lucide:plus',
        onActivate: () => {
          deps.newTab()
        },
      },
    ]
    const anchorEl = from instanceof HTMLElement ? from : rail.closedTrigger() ?? (deps.listEl.hidden ? deps.addEl : deps.listEl)
    layers.openMenu({
      tabs: [
        { id: 'all', label: t('ui.tabs.group'), rows: openRows },
        {
          id: 'closed',
          label: t('ui.tabs.closedGroup'),
          rows: closedRows(),
          emptyText: t('ui.tabs.closedEmpty'),
          emptyHint: '',
        },
      ],
      initialTab: initial,
      anchor: () => (from instanceof DOMRect ? from : anchorEl.isConnected ? anchorEl.getBoundingClientRect() : null),
      ...(from instanceof DOMRect
        ? { triggerKey: 'cmd:core.tab/recently-closed' }
        : { trigger: anchorEl }),
      align: 'center',
      width: MENU_WIDTHS.standard,
      searchable: true,
      placeholder: t('ui.tabs.search'),
      onPick: (row) => {
        deps.activateTab(row.id)
      },
    })
    return true
  }
  const showClosed = (from?: HTMLElement | DOMRect): boolean => openSwitcher('closed', from)

  const rail = mountTabRail({
    rail: deps.rail,
    tabs: deps.tabsEl,
    list: deps.listEl,
    toggleCollapsed: () => void toggleRail(),
    toggleSide: () => void toggleVertical(),
    showClosed: (trigger) => void showClosed(trigger),
    resize: (width) => {
      patch({ width: width ?? DEFAULT_TAB_BAR.width })
      rail.apply(prefs().tabBar)
    },
  })

  return {
    apply: () => rail.apply(prefs().tabBar),
    setSide,
    toggleVertical,
    toggleRail,
    openSwitcher,
    showClosed,
    closedRows: () => closedRows(CLOSED_IN_LIST),
    reopen,
  }
}
