/**
 * 页签条的装配：横竖摆法（设备偏好）与「最近关闭」名单的各个露面。
 * 名单的真相在页签状态层（`pages`），这里只把它翻成菜单行与起步页的行。
 */
import { closedTabKey, DEFAULT_TAB_BAR, type ClosedTab, type TabBarPrefs } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { Prefs } from '../../core/infra/workspace.ts'
import { mountTabRail } from '../../ui/chrome/tab-rail.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'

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
  listClosed: () => ClosedTab[]
  reopen: (key?: string) => boolean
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

  const closedRows = (limit = Infinity): Row[] => {
    const now = Date.now()
    return deps.listClosed().slice(0, limit).map((entry) => ({
      id: `closed:${closedTabKey(entry)}`,
      label: entry.title,
      hint: closedAgo(entry.at, now),
      icon: entry.icon,
      group: t('ui.tabs.closedGroup'),
      onActivate: () => {
        deps.reopen(closedTabKey(entry))
      },
    }))
  }
  const showClosed = (from?: HTMLElement | DOMRect): boolean => {
    const rows = closedRows()
    if (rows.length === 0) {
      deps.toast(t('ui.tabs.closedEmpty'))
      return true
    }
    const anchorEl = from instanceof HTMLElement ? from : rail.closedTrigger() ?? (deps.listEl.hidden ? deps.addEl : deps.listEl)
    layers.openMenu({
      rows,
      ...(from instanceof DOMRect
        ? { anchor: from, triggerKey: 'cmd:core.tab/recently-closed' }
        : { anchor: anchorEl.getBoundingClientRect(), trigger: anchorEl }),
      title: t('ui.tabs.closedGroup'),
      width: MENU_WIDTHS.standard,
      searchable: true,
      placeholder: t('ui.tabs.search'),
      onPick: () => {},
    })
    return true
  }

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
    showClosed,
    closedRows: () => closedRows(CLOSED_IN_LIST),
    /** 恢复最近一张；没有可恢复的就说一句，别让快捷键看起来没反应 */
    reopen: (key?: string): boolean => {
      if (!deps.reopen(key)) deps.toast(t('ui.tabs.closedEmpty'))
      return true
    },
  }
}
