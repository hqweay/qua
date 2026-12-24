/**
 * **垂直页签栏**：中心槽左侧的一列页签。
 *
 * 页签条只有一份 DOM（`#center-tabs`）：横竖切换是把它搬进／搬出这一栏，不是另画一条——
 * 画两条就要在两处各维护一遍激活、拖排、右键与关闭。这里只管栏自己：抬头、折叠、宽度。
 */
import { t } from '../../core/infra/msg.ts'
import { clampTabRailWidth, TAB_RAIL_MAX, TAB_RAIL_MIN, type TabBarPrefs } from '../../core/views/tab-bar.ts'
import { renderIcon } from '../../view/icons.ts'
import { bindDockResize } from '../dock/dock-resize.ts'
import { DOCK_COMPACT_WIDTH } from '../dock/dock.ts'

export interface TabRailDeps {
  rail: HTMLElement
  tabs: HTMLElement
  list: HTMLElement
  toggleCollapsed: () => void
  toggleSide: () => void
  showClosed: (trigger: HTMLElement) => void
  /** 拖动中逐次回报；`null` ＝ 双击恢复默认宽 */
  resize: (width: number | null) => void
}

export interface TabRailHandle {
  apply: (bar: TabBarPrefs) => void
  /** 栏在场时「最近关闭」按钮，供菜单锚定；横排时为 null */
  closedTrigger: () => HTMLElement | null
}

export function mountTabRail(deps: TabRailDeps): TabRailHandle {
  const { rail, tabs, list } = deps
  /** 横排时的家：搬回去要落回原来的容器与次序 */
  const home = tabs.parentElement!
  const button = (className: string, icon: string, onClick: (el: HTMLButtonElement) => void): HTMLButtonElement => {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = `topbar-btn ${className}`
    renderIcon(el, icon, 'circle')
    el.addEventListener('click', () => onClick(el))
    return el
  }
  const label = (el: HTMLElement, text: string): void => {
    el.dataset.tip = text
    el.setAttribute('aria-label', text)
  }
  const head = document.createElement('div')
  head.className = 'tab-rail-head'
  const fold = button('tab-rail-fold', 'lucide:panel-left-close', () => deps.toggleCollapsed())
  const closed = button('tab-rail-closed', 'lucide:history', (el) => deps.showClosed(el))
  const side = button('tab-rail-side', 'lucide:panel-top', () => deps.toggleSide())
  const gap = document.createElement('span')
  gap.className = 'tab-rail-gap'
  head.append(fold, gap, closed, side)
  const handle = document.createElement('div')
  handle.className = 'tab-rail-resize'
  rail.append(head, handle)

  let bar: TabBarPrefs | null = null
  bindDockResize({
    side: 'left',
    handle,
    width: () => rail.offsetWidth,
    min: () => TAB_RAIL_MIN,
    max: () => TAB_RAIL_MAX,
    onResize: (width) => deps.resize(clampTabRailWidth(width)),
    onReset: () => deps.resize(null),
  })

  /** 压缩区间放不下一整栏：强制折成图标列，不改用户的偏好 */
  const narrow = (): boolean => window.innerWidth < DOCK_COMPACT_WIDTH
  let wasNarrow = narrow()
  const paint = (): void => {
    if (!bar) return
    const vertical = bar.side === 'left'
    const collapsed = vertical && (bar.collapsed || narrow())
    if (vertical && tabs.parentElement !== rail) {
      head.insertBefore(list, closed)
      rail.insertBefore(tabs, handle)
    } else if (!vertical && tabs.parentElement !== home) {
      home.append(tabs, list)
    }
    rail.hidden = !vertical
    document.body.dataset.tabBar = bar.side
    if (vertical) tabs.dataset.orient = 'v'
    else delete tabs.dataset.orient
    if (collapsed) rail.dataset.collapsed = '1'
    else delete rail.dataset.collapsed
    rail.style.setProperty('--tab-rail-w', CSS.px(bar.width).toString())
    tabs.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal')
    label(fold, collapsed ? t('ui.tabs.railExpand') : t('ui.tabs.railCollapse'))
    const icon = collapsed ? 'lucide:panel-left-open' : 'lucide:panel-left-close'
    if (fold.dataset.icon !== icon) renderIcon(fold, icon, 'panel-left')
    label(closed, t('cmd.tab.recently-closed'))
    label(side, t('ui.tabs.toHorizontal'))
    label(handle, t('ui.tabs.railResize'))
  }
  window.addEventListener('resize', () => {
    if (narrow() === wasNarrow) return
    wasNarrow = narrow()
    paint()
  })

  return {
    apply: (next) => {
      bar = next
      paint()
    },
    closedTrigger: () => (rail.hidden ? null : closed),
  }
}
