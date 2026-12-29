/**
 * **分屏装配**：页签露在哪一格、键盘在哪一格。
 *
 * 主面板承载唯一的主编辑器（日记流、设置、阅读面、筛选与挂载区都挂在它上面）；副面板各是一份
 * `DockWindows` 摆放——与侧槽窗口同一台组件，折叠、引用栏、视图体、上下文展开与聚焦冻结全是现成的。
 * 页签状态只在 `pages` 里有一份，这里只记「哪张露在哪」。
 *
 * 只有主编辑器放得下的页签（日记流、表面、阅读面）要去某一格时，换的是**主面板的位置**：
 * 主面板搬过去、原来那张页签留在原地变成副面板。因此这类页签同时只能露一张。
 */
import {
  applyFoldDeltaToSnapshot,
  MAIN_PANE,
  mapPanes,
  movePane,
  oppositeSide,
  pane,
  paneIds,
  removePane,
  setRatio,
  equalize,
  splitPane,
  SPLIT_PANES_MAX,
  swapPanes,
  type PaneId,
  type SplitDrop,
  type SplitNode,
  type SplitSide,
} from '../../core/index.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { draggedCenterTab, setDraggedCenterTab } from '../../ui/chrome/center-tabs.ts'
import type { ChromeHandlers } from '../../ui/chrome/chrome.ts'
import { SplitView } from '../../ui/chrome/split-view.ts'
import { DockWindows, type DockWindowsDeps } from '../../ui/dock/dock-windows.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'
import { renderIcon } from '../../view/icons.ts'
import { preparePageMotion, tabMotion, type NavigationMotion } from '../../ui/motion.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import type { RowFilter } from '../../view/editor/row-projection.ts'
import type { setupPages, SplitPort } from './pages.ts'

export interface SplitWiringDeps {
  saveLayout: (layout: SplitNode | null) => void
  stage: HTMLElement
  main: HTMLElement
  /** 主面板的编辑器抬头：分屏时在末尾露一颗「关闭这一屏」 */
  mainHead: HTMLElement
  /** 抬头右侧那排（命令条、助手、筛选）：只有一份，住在聚焦的那一屏 */
  headTools: () => HTMLElement[]
  rowFilterOf: (blockId: string) => RowFilter | null
  clearFilter: () => void
  layers: Layers
  tabs: ReturnType<typeof setupPages>['splitTabs']
  /** 与侧槽窗口同一份装配；折叠表、关闭与卡壳状态由本层自己给 */
  windows: Omit<DockWindowsDeps, 'folds' | 'onClose' | 'cardState'>
  /** 抬头路径的点击落点：与主屏第二行同一份 */
  crumbs: ChromeHandlers
  loadDocThen: (ids: readonly string[], then: () => void) => void
  closeTab: (id: string) => boolean
  refreshTabs: () => void
  focusMainEditor: () => void
  toast: (text: string, kind?: 'info' | 'warn' | 'ok') => void
}

type Plan = { run: () => void } | { refuse: MsgId } | null

const SIDES: readonly { side: SplitSide; label: MsgId; icon: string }[] = [
  { side: 'left', label: 'ui.split.left', icon: 'lucide:panel-left' },
  { side: 'right', label: 'ui.split.right', icon: 'lucide:panel-right' },
  { side: 'top', label: 'ui.split.top', icon: 'lucide:panel-top' },
  { side: 'bottom', label: 'ui.split.bottom', icon: 'lucide:panel-bottom' },
]

export function setupSplit(deps: SplitWiringDeps) {
  const { tabs, layers } = deps
  let root: SplitNode = pane(MAIN_PANE)
  let focused: PaneId = MAIN_PANE
  let seq = 0
  /** 副面板 → 露着的页签与它这一次挂载的实例键（换内容＝换键，旧实例随 `sync` 拆掉） */
  const panes = new Map<PaneId, { tabId: string; key: string; caret?: string }>()

  const windows = new DockWindows({
    ...deps.windows,
    // 路径跟着光标走：与主屏同一张事件表，包一层而不是另起监听
    wire: (editor, change) => {
      deps.windows.wire(editor, (kind) => {
        change(kind)
        syncCrumbs()
      })
      const base = editor.events.selChange
      editor.events.selChange = () => {
        base?.()
        syncCrumbs()
      }
      editor.events.clearFilter = deps.clearFilter
      editor.setRowFilter(() => {
        const key = blockOf(editor)
        return key === null ? null : deps.rowFilterOf(key)
      }, false)
    },
    folds: {
      read: (tabId) => {
        const doc = tabId === undefined ? undefined : tabs.docOf(tabId) ?? undefined
        return { folded: { ...(doc?.folded ?? {}) }, bodyFolded: { ...(doc?.bodyFolded ?? {}) } }
      },
      commit: (tabId, _blockId, delta) => {
        if (tabId === undefined) return
        const doc = tabs.docOf(tabId)
        if (!doc) return
        const next = applyFoldDeltaToSnapshot({ folded: doc.folded ?? {}, bodyFolded: doc.bodyFolded ?? {} }, delta)
        tabs.setDoc(tabId, { ...doc, folded: next.folded, bodyFolded: next.bodyFolded })
      },
    },
    onClose: () => {},
    cardState: () => ({ collapsed: false, solo: false, onToggleCollapse: () => {}, onToggleSolo: () => {} }),
  })

  const paneOf = (tabId: string): PaneId | null => {
    if (tabId === tabs.mainId()) return MAIN_PANE
    for (const [id, p] of panes) if (p.tabId === tabId) return id
    return null
  }
  const editorIn = (id: PaneId): BlockEditor | null => {
    const p = panes.get(id)
    return p ? windows.editorOf(p.key) : null
  }

  const blockIn = (id: PaneId): string | null => {
    const p = panes.get(id)
    return (p && tabs.blockIdOf(p.tabId)) ?? null
  }
  const blockOf = (editor: BlockEditor): string | null => {
    for (const id of panes.keys()) if (editorIn(id) === editor) return blockIn(id)
    return null
  }
  /** 搬到聚焦那一屏的抬头；已经在那里就不动（搬节点会丢焦点） */
  function placeTools(): void {
    const tools = deps.headTools()
    if (focused === MAIN_PANE) {
      if (tools.some((el) => el.parentElement !== deps.mainHead)) deps.mainHead.append(...tools)
    } else view.takeTools(focused, tools)
  }

  const mainClose = document.createElement('button')
  mainClose.type = 'button'
  mainClose.className = 'topbar-btn split-main-close'
  mainClose.dataset.tip = t('ui.split.close')
  mainClose.setAttribute('aria-label', t('ui.split.close'))
  renderIcon(mainClose, 'lucide:x', 'x')
  mainClose.addEventListener('click', () => void closePane(MAIN_PANE))

  function paint(): void {
    // 先搬回主屏再画：正要拆掉的那一格不能把这排按钮一起带走
    if (focused === MAIN_PANE) placeTools()
    // 只有一屏时没有「关闭这一屏」：不留在抬头里，那一行的子节点顺序与没有分屏时完全一样
    if (panes.size === 0) mainClose.remove()
    else if (deps.mainHead.lastElementChild !== mainClose) deps.mainHead.append(mainClose)
    view.render(root, focused, (id) => {
      const p = panes.get(id)
      const info = p ? tabs.info(p.tabId) : null
      if (!p || !info) return null
      const nav = tabs.navOf(p.tabId)
      return { title: info.title, canBack: (nav?.back.length ?? 0) > 0, canForward: (nav?.forward.length ?? 0) > 0 }
    })
    if (focused !== MAIN_PANE) placeTools()
    syncCrumbs()
  }

  /** 各副面板抬头的路径：光标所在块的祖先；光标离开后停在上次那一块（与主屏同口径） */
  function syncCrumbs(): void {
    const { kb } = deps.windows
    for (const [id, p] of panes) {
      const live = editorIn(id)?.caretBlock()
      if (live) p.caret = live
      const own = tabs.blockIdOf(p.tabId) ?? undefined
      let path = p.caret === undefined ? [] : kb.pathOf(p.caret)
      if (path.length === 0 && own !== undefined) path = kb.pathOf(own)
      view.setCrumbs(id, path.slice(0, -1), (x) => kb.get(x), path.at(-1) ?? null)
    }
  }

  function setFocused(id: PaneId): void {
    if (focused === id) return
    focused = id
    paint()
    deps.refreshTabs()
  }

  function capture(tabId: string): void {
    const id = paneOf(tabId)
    const ed = id === null || id === MAIN_PANE ? null : editorIn(id)
    if (ed && tabs.docOf(tabId)) tabs.setState(tabId, ed.captureViewState())
  }

  /** 按当前登记把各副面板的内容挂齐；拆掉的实例由 `sync` 收尾 */
  function syncWindows(): void {
    const cards = windows.sync(
      [...panes].flatMap(([id, p]) => {
        const blockId = tabs.blockIdOf(p.tabId)
        return blockId !== null ? [{ key: p.key, blockId, tabId: p.tabId, scroller: view.scroller(id) }] : []
      }),
    )
    for (const [id, p] of panes) {
      const card = cards.get(p.key)
      if (!card || card.isConnected) continue
      const doc = document.createElement('div')
      doc.className = 'split-doc'
      doc.append(card)
      view.scroller(id).replaceChildren(doc)
    }
  }

  function remember(): void {
    if (root.kind === 'pane') return deps.saveLayout(null)
    if (paneIds(root).some(id => id !== MAIN_PANE && !blockIn(id))) return
    deps.saveLayout(mapPanes(root, id => pane(blockIn(id) ?? MAIN_PANE)))
  }

  function restore(layout: SplitNode): void {
    const original = root
    const main = tabs.mainId()
    const initialBlock = tabs.blockIdOf(main)
    const ids = paneIds(layout).filter(id => id !== MAIN_PANE)
    deps.loadDocThen(ids, () => {
      if (root !== original || tabs.mainId() !== main || tabs.blockIdOf(main) !== initialBlock) return
      const restored = new Map<string, PaneId>()
      let next = layout
      for (const block of ids) {
        const tabId = tabs.restoreSide(block)
        if (!tabId) {
          next = removePane(next, block)
          continue
        }
        const id = newPane()
        restored.set(block, id)
        panes.set(id, { tabId, key: '' })
      }
      root = mapPanes(next, block => pane(restored.get(block) ?? MAIN_PANE))
      for (const id of restored.values()) mount(id, false)
      remember()
      deps.refreshTabs()
    })
  }

  /** （重新）挂载一格：先定几何再建编辑器——窗口化按滚动容器的真实高度算首屏 */
  function mount(id: PaneId, focus: boolean, motion?: NavigationMotion): void {
    const p = panes.get(id)
    const blockId = p ? tabs.blockIdOf(p.tabId) : null
    if (!p || blockId === null) return
    const state = tabs.stateOf(p.tabId) ?? { scroll: null, sel: null }
    const oldEd = editorIn(id)
    const play = motion && oldEd ? preparePageMotion(oldEd.container, motion) : undefined
    const key = `${id}#${++seq}`
    p.key = key
    delete p.caret
    remember()
    paint()
    const start = (): void => {
      if (panes.get(id) !== p || p.key !== key) return
      syncWindows()
      const ed = editorIn(id)
      if (!ed) return
      // 编辑器构造时还没进文档，量不到自己在滚动容器里的位置：接上之后重画一次首屏
      ed.renderAll()
      ed.restoreViewState(tabs.stateOf(p.tabId) ?? state, { focus, fallbackCaret: true })
      if (focus && !ed.container.contains(document.activeElement)) ed.focusSelf({ preventScroll: true })
      syncCrumbs()
      play?.(ed.container)
    }
    if (deps.windows.kb.needsDoc(blockId)) deps.loadDocThen([blockId], start)
    else start()
  }

  function put(id: PaneId, tabId: string, focus: boolean, motion?: NavigationMotion): void {
    const old = panes.get(id)
    if (old) capture(old.tabId)
    panes.set(id, { tabId, key: old?.key ?? '' })
    mount(id, focus, motion)
  }

  function drop(id: PaneId): void {
    const p = panes.get(id)
    if (!p) return
    capture(p.tabId)
    panes.delete(id)
    root = removePane(root, id)
    const hadFocus = focused === id
    if (hadFocus) focused = MAIN_PANE
    syncWindows()
    remember()
    paint()
    if (hadFocus) deps.focusMainEditor()
  }

  /** 主面板让出自己那一格，收编紧挨着的副面板；返回被收编的页签 id */
  function yieldToMain(): string | null {
    const ids = paneIds(root)
    const at = ids.indexOf(MAIN_PANE)
    const id = ids[at + 1] ?? ids[at - 1]
    const p = id === undefined ? undefined : panes.get(id)
    if (id === undefined || !p) return null
    capture(p.tabId)
    panes.delete(id)
    root = swapPanes(removePane(root, MAIN_PANE), id, MAIN_PANE)
    focused = MAIN_PANE
    syncWindows()
    remember()
    paint()
    return p.tabId
  }

  const newPane = (): PaneId => `pane-${++seq}`

  /** 「这张页签去那一格的那一侧」怎么落；拖放预览与真正落下问的是同一份 */
  function plan(tabId: string, target: PaneId, side: SplitDrop): Plan {
    if (!tabs.info(tabId)) return null
    const from = paneOf(tabId)
    const capable = tabs.capable(tabId)
    const mainId = tabs.mainId()
    const act = (run: () => void): Plan => ({ run })
    /** 主面板带着 `tabId` 落到 `at`（一格新切的或已有的），原来那张页签留在主面板的旧位置 */
    const relocateMain = (next: SplitNode, id: PaneId): Plan =>
      act(() => {
        const old = panes.get(id)
        if (old) capture(old.tabId)
        root = swapPanes(next, MAIN_PANE, id)
        focused = MAIN_PANE
        paint()
        tabs.showInMain(tabId)
        put(id, mainId, false)
      })

    if (side === 'center') {
      if (from === target) return null
      if (from !== null) {
        return act(() => {
          root = swapPanes(root, from, target)
          setFocused(from)
          paint()
        })
      }
      if (target === MAIN_PANE) {
        return act(() => {
          setFocused(MAIN_PANE)
          tabs.showInMain(tabId)
        })
      }
      if (capable) {
        return act(() => {
          focused = target
          put(target, tabId, true)
        })
      }
      return tabs.capable(mainId) ? relocateMain(root, target) : { refuse: 'ui.split.single' }
    }

    if (from !== null && from !== target) {
      const next = movePane(root, from, target, side)
      return next === null ? null : act(() => {
        root = next
        setFocused(from)
        paint()
      })
    }
    if (paneIds(root).length >= SPLIT_PANES_MAX) return { refuse: 'ui.split.full' }
    const add = (at: PaneId, where: SplitSide, shows: string, focus: boolean): void => {
      const id = newPane()
      root = splitPane(root, at, where, id) ?? root
      if (focus) focused = id
      put(id, shows, focus)
    }
    if (from === null) {
      if (capable) return act(() => add(target, side, tabId, true))
      if (!tabs.capable(mainId)) return { refuse: 'ui.split.single' }
      const id = newPane()
      const next = splitPane(root, target, side, id)
      return next === null ? null : relocateMain(next, id)
    }

    // 已在这一格：它往 `side` 让，另一侧露出条里邻近的一张
    const spare = tabs.ids().filter((id) => paneOf(id) === null)
    const ids = tabs.ids()
    const at = ids.indexOf(tabId)
    const nearest = (pool: readonly string[]): string | undefined =>
      [...pool].sort((a, b) => Math.abs(ids.indexOf(a) - at) - Math.abs(ids.indexOf(b) - at))[0]
    const beside = nearest(spare.filter((id) => tabs.capable(id)))
    if (beside !== undefined) {
      return act(() => {
        add(target, oppositeSide(side), beside, false)
        deps.refreshTabs()
      })
    }
    if (target !== MAIN_PANE || !capable) return { refuse: spare.length > 0 ? 'ui.split.single' : 'ui.split.noOther' }
    const filler = nearest(spare)
    return act(() => {
      const id = newPane()
      root = splitPane(root, MAIN_PANE, side, id) ?? root
      tabs.captureMain()
      panes.set(id, { tabId, key: '' })
      if (filler !== undefined) tabs.showInMain(filler)
      else tabs.blankInMain()
      focused = id
      mount(id, true)
      deps.refreshTabs()
    })
  }

  function place(tabId: string, target: PaneId, side: SplitDrop): boolean {
    const p = plan(tabId, target, side)
    if (p === null) return false
    if ('refuse' in p) {
      deps.toast(t(p.refuse), 'warn')
      return true
    }
    p.run()
    remember()
    deps.refreshTabs()
    return true
  }

  /** 收起一格，页签留在条里 */
  function closePane(id: PaneId): boolean {
    if (panes.size === 0) return false
    if (id !== MAIN_PANE) {
      drop(id)
    } else {
      tabs.captureMain()
      const adopted = yieldToMain()
      if (adopted !== null) tabs.showInMain(adopted)
    }
    deps.refreshTabs()
    return true
  }

  function onlyPane(id: PaneId): boolean {
    if (panes.size === 0) return false
    const keep = id === MAIN_PANE ? tabs.mainId() : panes.get(id)?.tabId
    for (const other of [...panes.keys()]) if (other !== id) drop(other)
    if (id !== MAIN_PANE && keep !== undefined) closePane(MAIN_PANE)
    deps.refreshTabs()
    return true
  }

  function focusPane(id: PaneId): void {
    setFocused(id)
    if (id === MAIN_PANE) deps.focusMainEditor()
    else editorIn(id)?.focusSelf({ preventScroll: true })
  }

  const sideRows = (tabId: string, target: () => PaneId): Row[] =>
    SIDES.map(({ side, label, icon }) => {
      const p = plan(tabId, target(), side)
      return {
        id: `split/${side}`,
        label: t(label),
        icon,
        disabled: p === null || 'refuse' in p,
        onActivate: () => void place(tabId, target(), side),
      }
    })

  function openPaneMenu(id: PaneId, trigger: HTMLElement): void {
    const tabId = id === MAIN_PANE ? tabs.mainId() : panes.get(id)?.tabId
    if (tabId === undefined) return
    const others = paneIds(root).filter((x) => x !== id)
    layers.openMenu({
      rows: [
        ...others.map((other): Row => {
          const other$ = other === MAIN_PANE ? tabs.mainId() : (panes.get(other)?.tabId ?? '')
          return {
            id: `split/swap-${other}`,
            label: t('ui.split.swap', { name: tabs.info(other$)?.title ?? '' }),
            icon: 'lucide:arrow-left-right',
            onActivate: () => void place(tabId, other, 'center'),
          }
        }),
        { id: 'split/only', label: t('cmd.split.only'), icon: 'lucide:maximize-2', onActivate: () => void onlyPane(id) },
        { id: 'split/close', label: t('ui.split.close'), icon: 'lucide:x', onActivate: () => void closePane(id) },
        { id: 'split/close-tab', label: t('ui.tabs.close'), icon: 'lucide:trash-2', onActivate: () => void deps.closeTab(tabId) },
      ],
      anchor: trigger.getBoundingClientRect(),
      trigger,
      width: 'compact',
      searchable: false,
      onPick: () => {},
    })
  }

  /** 命令「向右／向下分屏」：挑一张没露着的页签放过去；条里只有这一张就让它自己让出半屏 */
  function splitWith(side: SplitSide): boolean {
    const target = focused
    const current = target === MAIN_PANE ? tabs.mainId() : (panes.get(target)?.tabId ?? '')
    const rows = tabs.ids().flatMap((id): Row[] => {
      const info = tabs.info(id)
      if (!info || paneOf(id) !== null) return []
      const p = plan(id, target, side)
      if (p === null || 'refuse' in p) return []
      return [{ id, label: info.title, icon: info.icon, onActivate: () => void place(id, target, side) }]
    })
    if (rows.length === 0) return place(current, target, oppositeSide(side))
    layers.openMenu({
      rows,
      anchor: null,
      title: t('ui.split.pick'),
      width: MENU_WIDTHS.standard,
      searchable: true,
      placeholder: t('ui.tabs.search'),
      onPick: () => {},
    })
    return true
  }

  const view = new SplitView({
    stage: deps.stage,
    main: deps.main,
    draggedTab: draggedCenterTab,
    canDrop: (tabId, id, side) => {
      const p = plan(tabId, id, side)
      return p !== null && 'run' in p
    },
    drop: (tabId, id, side) => {
      setDraggedCenterTab(null)
      place(tabId, id, side)
    },
    focus: setFocused,
    crumbs: deps.crumbs,
    ratio: (path, ratio) => {
      root = setRatio(root, path, ratio)
      remember()
      paint()
    },
    equalize: () => {
      root = equalize(root)
      remember()
      paint()
    },
    close: (id) => void closePane(id),
    history: (id, dir) => {
      const p = panes.get(id)
      if (!p) return
      setFocused(id)
      tabs.paneHistory(p.tabId, dir)
    },
    menu: openPaneMenu,
    dragStart: (id, e) => {
      const tabId = panes.get(id)?.tabId
      if (tabId === undefined || !e.dataTransfer) return
      setDraggedCenterTab(tabId)
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', tabId)
    },
    dragEnd: () => setDraggedCenterTab(null),
  })

  /**
   * 露着的块被删了：这一格没有对象可显示 ⇒ 连页签一起关掉（进「最近关闭」，撤销删除后还能恢复）。
   * 主面板的删除落点由删除命令自己安排；键盘在副面板时那条路管不到主面板，一并在这里收。
   */
  deps.windows.store.subscribe((_source, _ids, structural) => {
    if (structural !== true || panes.size === 0) return
    queueMicrotask(() => {
      for (const p of [...panes.values()]) if (tabs.gone(p.tabId)) deps.closeTab(p.tabId)
      if (panes.size > 0 && focused !== MAIN_PANE && tabs.gone(tabs.mainId())) deps.closeTab(tabs.mainId())
    })
  })

  const port: SplitPort = {
    hasTab: (tabId) => [...panes.values()].some((p) => p.tabId === tabId),
    focusTab: (tabId) => {
      for (const [id, p] of panes) {
        if (p.tabId !== tabId) continue
        focusPane(id)
        return true
      }
      return false
    },
    focusedTab: () => (focused === MAIN_PANE ? null : (panes.get(focused)?.tabId ?? null)),
    focusMain: () => setFocused(MAIN_PANE),
    showTab: (tabId, motion) => put(focused, tabId, true, motion ?? tabMotion(tabs.ids(), panes.get(focused)?.tabId, tabId)),
    reload: (tabId, motion) => {
      for (const [id, p] of panes) if (p.tabId === tabId) mount(id, true, motion)
    },
    capture,
    release: (tabId) => {
      for (const [id, p] of [...panes]) if (p.tabId === tabId) drop(id)
    },
    yieldToMain,
    reset: () => {
      panes.clear()
      root = pane(MAIN_PANE)
      remember()
      focused = MAIN_PANE
      syncWindows()
      paint()
    },
  }

  return {
    port,
    restore,
    paint,
    syncCrumbs,
    active: () => panes.size > 0,
    place: (tabId: string, side: SplitSide) => {
      const own = paneOf(tabId)
      return place(tabId, own ?? focused, side)
    },
    /** 页签右键的「分屏」子菜单：露着的往旁边让，没露着的放到当前屏的某一侧 */
    menuRows: (tabId: string): Row[] => sideRows(tabId, () => paneOf(tabId) ?? focused),
    splitWith,
    /** 收起露着这张页签的那一格 */
    closeTabPane: (tabId: string) => {
      const id = paneOf(tabId)
      return id !== null && closePane(id)
    },
    closeFocused: () => closePane(focused),
    onlyFocused: () => onlyPane(focused),
    focusNext: () => {
      const ids = paneIds(root)
      if (ids.length < 2) return false
      focusPane(ids[(ids.indexOf(focused) + 1) % ids.length]!)
      return true
    },
    /** 当前副面板的编辑器（焦点在主面板 ⇒ null） */
    focusedBlock: () => (focused === MAIN_PANE ? null : blockIn(focused)),
    repaint: (blockId: string) => {
      for (const id of panes.keys()) if (blockIn(id) === blockId) editorIn(id)?.renderAll()
    },
    focusedEditor: () => (focused === MAIN_PANE ? null : editorIn(focused)),
  }
}
