/**
 * **分屏装配**：页签露在哪一格、键盘在哪一格。
 *
 * 主面板承载唯一的主编辑器（日记流、设置、阅读面、筛选与挂载区都挂在它上面）。
 * 副面板的块与侧槽共用 `DockWindows`，助手复用页签宿主。
 * 页签状态只在 `pages` 里有一份，这里只记「哪张露在哪」。
 *
 * 只有主编辑器放得下的页签（日记流、表面、阅读面）要去某一格时，换的是**主面板的位置**：
 * 主面板搬过去、原来那张页签留在原地变成副面板。因此这类页签同时只能露一张。
 */
import {
  appendPane,
  applyFoldDeltaToSnapshot,
  layoutOf,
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
  turnPanePair,
  type PaneId,
  type SplitDrop,
  type SplitNode,
  type SplitSide,
} from '../../core/index.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { draggedCenterTab, setDraggedCenterTab } from '../../ui/chrome/center-tabs.ts'
import type { ChromeHandlers } from '../../ui/chrome/chrome.ts'
import type { MountSplitPicker, SplitTarget } from '../../ui/chrome/split-picker.ts'
import { SplitView } from '../../ui/chrome/split-view.ts'
import { DockWindows, type DockWindowsDeps } from '../../ui/dock/dock-windows.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'
import { preparePageMotion, tabMotion, type NavigationMotion } from '../../ui/motion.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import type { RowFilter } from '../../view/editor/row-projection.ts'
import type { setupPages, SplitPort } from './pages.ts'

export interface SplitWiringDeps {
  saveLayout: (layout: SplitNode | null) => void
  stage: HTMLElement
  main: HTMLElement
  mainHead: HTMLElement
  mountPicker: MountSplitPicker
  mountAssistant?: (host: HTMLElement, focus?: boolean) => () => void
  focusAssistant?: () => void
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
  ensureDocComplete: (ids: readonly string[]) => Promise<void>
  closeTab: (id: string) => boolean
  refreshTabs: () => void
  focusMainEditor: () => void
  toast: (text: string, kind?: 'info' | 'warn' | 'ok') => void
}

type Plan = { run: () => void } | { refuse: MsgId } | null
type Picker = { focus?: () => void }
const PICKER = 'picker'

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
  const minimized = new Set<PaneId>()
  let picker: Picker | null = null
  let seq = 0
  /** 副面板 → 露着的页签与它这一次挂载的实例键（换内容＝换键，旧实例随 `sync` 拆掉） */
  const panes = new Map<PaneId, { tabId: string; key: string; caret?: string; unmount?: () => void }>()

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
  const tabIn = (id: PaneId) => id === MAIN_PANE ? tabs.mainId() : panes.get(id)?.tabId
  const visibleIds = () => paneIds(root).filter(id => !minimized.has(id))
  const targetOf = (tabId: string): PaneId => {
    const own = paneOf(tabId)
    return own !== null && !minimized.has(own) ? own : focused
  }
  const neighbor = (id: PaneId): PaneId | undefined => {
    const ids = paneIds(root)
    const at = ids.indexOf(id)
    const others = [...ids.slice(at + 1), ...ids.slice(0, at).reverse()]
    return others.find(other => !minimized.has(other)) ?? others[0]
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
  function paint(): void {
    // 只有块编辑器接管工具。拆掉旧格前先归还，已在原处不搬动，以免丢焦点。
    const tools = deps.headTools()
    const sideTools = blockIn(focused) !== null
    if (!sideTools && tools.some(el => el.parentElement !== deps.mainHead)) deps.mainHead.append(...tools)
    const preview = picker && appendPane(root, PICKER)
    if (!preview) picker = null
    view.render(preview ?? root, preview ? PICKER : focused, (id) => {
      if (id === PICKER) return { picker: true, title: t('ui.split.new'), canBack: false, canForward: false }
      const tabId = tabIn(id)
      if (tabId === undefined) return null
      const info = tabs.info(tabId)
      if (!info) return null
      const nav = tabs.navOf(tabId)
      return {
        title: info.title, icon: info.icon, assistant: tabs.isAssistant(tabId),
        canBack: !!nav?.back.length, canForward: !!nav?.forward.length,
      }
    }, minimized)
    if (sideTools) view.takeTools(focused, tools)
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
    if (focused === id && !picker) return
    picker = null
    minimized.delete(id)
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
    let layout = root
    for (const id of panes.keys()) if (blockIn(id) === null) layout = removePane(layout, id)
    deps.saveLayout(layout.kind === 'pane' ? null : mapPanes(layout, id => pane(blockIn(id) ?? MAIN_PANE)))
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
    if (!p) return
    if (tabs.isAssistant(p.tabId) && deps.mountAssistant) {
      remember()
      paint()
      syncWindows()
      const host = document.createElement('div')
      host.className = 'assistant-face'
      view.scroller(id).replaceChildren(host)
      p.unmount = deps.mountAssistant(host, focus)
      return
    }
    const blockId = tabs.blockIdOf(p.tabId)
    if (blockId === null) return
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
      const takeFocus = focus && focused === id && !picker
      ed.restoreViewState(tabs.stateOf(p.tabId) ?? state, { focus: takeFocus, fallbackCaret: true })
      if (takeFocus && !ed.container.contains(document.activeElement)) ed.focusSelf({ preventScroll: true })
      syncCrumbs()
      play?.(ed.container)
    }
    if (deps.windows.kb.needsDoc(blockId)) deps.loadDocThen([blockId], start)
    else start()
  }

  function take(id: PaneId) {
    const p = panes.get(id)
    if (p) {
      capture(p.tabId)
      panes.delete(id)
    }
    return p
  }

  function detach(id: PaneId) {
    const p = take(id)
    p?.unmount?.()
    return p
  }

  function put(id: PaneId, tabId: string, focus: boolean, motion?: NavigationMotion): void {
    const old = detach(id)
    panes.set(id, { tabId, key: old?.key ?? '' })
    mount(id, focus, motion)
  }

  function drop(id: PaneId): void {
    if (!detach(id)) return
    const hadFocus = focused === id
    if (hadFocus) {
      focused = neighbor(id) ?? MAIN_PANE
      minimized.delete(focused)
    }
    minimized.delete(id)
    root = removePane(root, id)
    syncWindows()
    remember()
    paint()
    if (hadFocus) focusPane(focused)
  }

  /** 主面板让出自己那一格，收编紧挨着的副面板；返回被收编的页签 id */
  function yieldToMain(): string | null {
    const id = neighbor(MAIN_PANE)
    if (id === undefined) return null
    const p = take(id)
    if (!p) return null
    minimized.delete(id)
    minimized.delete(MAIN_PANE)
    root = swapPanes(removePane(root, MAIN_PANE), id, MAIN_PANE)
    focused = MAIN_PANE
    syncWindows()
    remember()
    paint()
    return p.tabId
  }

  const newPane = (): PaneId => `pane-${++seq}`

  // 先把现有页签接到新宿主，再切主屏。先拆助手会丢掉未提交的追问回答。
  function moveMainTo(id: PaneId, replacement: string | undefined): void {
    tabs.captureMain()
    put(id, tabs.mainId(), false)
    if (replacement === undefined) tabs.blankInMain()
    else tabs.showInMain(replacement)
  }

  /** 只有主屏能承载的内容换到目标格，原主屏的页签留在原位置。 */
  function relocateMain(next: SplitNode, id: PaneId, tabId: string): void {
    root = swapPanes(next, MAIN_PANE, id)
    if (minimized.delete(MAIN_PANE)) minimized.add(id)
    focused = MAIN_PANE
    moveMainTo(id, tabId)
  }

  function showPicked(target: SplitTarget): void {
    const tabId = target.kind === 'block'
      ? tabs.existingBlock(target.id) ?? tabs.restoreSide(target.id)
      : tabs.ensureAssistant()
    if (tabId === null) {
      deps.toast(t('ui.split.single'), 'warn')
      return
    }
    const from = paneOf(tabId)
    if (from !== null) return focusPane(from)
    const id = newPane()
    const next = appendPane(root, id)
    if (!next) return
    const capable = tabs.capable(tabId)
    if (!capable && !tabs.capable(tabs.mainId())) {
      deps.toast(t('ui.split.single'), 'warn')
      return
    }
    picker = null
    if (capable) {
      root = next
      focused = id
      put(id, tabId, true)
    } else relocateMain(next, id, tabId)
    deps.refreshTabs()
  }

  function openPicker(): void {
    if (picker) return picker.focus?.()
    if (paneIds(root).length >= SPLIT_PANES_MAX) {
      deps.toast(t('ui.split.full'), 'warn')
      return
    }
    const session: Picker = {}
    let request = 0
    picker = session
    paint()
    session.focus = deps.mountPicker(view.scroller(PICKER), target => {
      const current = ++request
      const show = (ready: boolean) => {
        if (picker !== session || current !== request) return
        if (ready) showPicked(target)
        else deps.toast(t('ui.toast.openIncomplete'), 'warn')
      }
      const { kb } = deps.windows
      if (target.kind !== 'block' || !kb.needsDoc(target.id)) return show(true)
      // 首窗回调也会在读取失败时触发。补齐前不能建页签，否则日记会把未读正文当成空白。
      void deps.ensureDocComplete([target.id]).then(() => show(!kb.needsDoc(target.id)), () => show(false))
    }, () => {
      if (picker === session) focusPane(focused)
    })
  }

  /** 「这张页签去那一格的那一侧」怎么落；拖放预览与真正落下问的是同一份 */
  function plan(tabId: string, target: PaneId, side: SplitDrop): Plan {
    if (picker || !visibleIds().includes(target) || !tabs.info(tabId)) return null
    const from = paneOf(tabId)
    const capable = tabs.capable(tabId)
    const mainId = tabs.mainId()
    const act = (run: () => void): Plan => ({ run })

    if (side === 'center') {
      if (from === target) return null
      if (from !== null) {
        return act(() => {
          root = swapPanes(root, from, target)
          focusPane(from)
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
      return tabs.capable(mainId) ? act(() => relocateMain(root, target, tabId)) : { refuse: 'ui.split.single' }
    }

    if (from !== null && from !== target) {
      const next = movePane(root, from, target, side)
      return next === null ? null : act(() => {
        root = next
        focusPane(from)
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
      return next === null ? null : act(() => relocateMain(next, id, tabId))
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
      moveMainTo(id, filler)
      focusPane(id)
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
    if (id === PICKER) {
      focusPane(focused)
      return true
    }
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
    const keep = tabIn(id)
    for (const other of [...panes.keys()]) if (other !== id) drop(other)
    if (id !== MAIN_PANE && keep !== undefined) closePane(MAIN_PANE)
    deps.refreshTabs()
    return true
  }

  function focusPane(id: PaneId): void {
    const tabId = tabIn(id)
    if (tabId === undefined) return
    setFocused(id)
    if (id === MAIN_PANE) deps.focusMainEditor()
    if (tabs.isAssistant(tabId)) deps.focusAssistant?.()
    else editorIn(id)?.focusSelf({ preventScroll: true })
  }

  function minimize(id: PaneId): void {
    if (picker || minimized.has(id)) return
    const next = neighbor(id)
    if (next === undefined || minimized.has(next)) return
    minimized.add(id)
    if (id === focused) focusPane(next)
    else {
      paint()
      deps.refreshTabs()
    }
  }

  function commitLayout(next: SplitNode): void {
    if (picker || root === next) return
    root = next
    remember()
    paint()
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
    const tabId = tabIn(id)
    if (tabId === undefined) return
    const others = visibleIds().filter((x) => x !== id)
    const pairDirection = () => {
      const { dividers } = layoutOf(root, minimized)
      return !picker && dividers.length === 1 ? dividers[0]!.dir : null
    }
    const direction = pairDirection()
    layers.openMenu({
      rows: [
        ...(direction ? [{
          id: 'split/turn',
          label: t(direction === 'row' ? 'ui.split.stack' : 'ui.split.sideBySide'),
          icon: direction === 'row' ? 'lucide:rows-2' : 'lucide:columns-2',
          onActivate: () => {
            if (direction !== pairDirection()) return
            const next = turnPanePair(root, minimized)
            if (next) commitLayout(next)
          },
        }] : []),
        ...others.map((other): Row => {
          const other$ = tabIn(other) ?? ''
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
    const current = tabIn(target) ?? ''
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
    mainHead: deps.mainHead,
    draggedTab: draggedCenterTab,
    canDrop: (tabId, id, side) => {
      const p = plan(tabId, id, side)
      return p !== null && 'run' in p
    },
    drop: (tabId, id, side) => {
      setDraggedCenterTab(null)
      place(tabId, id, side)
    },
    focus: id => {
      if (id !== PICKER && !minimized.has(id)) setFocused(id)
    },
    crumbs: deps.crumbs,
    ratio: (path, ratio) => commitLayout(setRatio(root, path, ratio)),
    equalize: () => commitLayout(equalize(root)),
    close: (id) => void closePane(id),
    minimize,
    focusPane,
    commitLayout,
    history: (id, dir) => {
      const p = panes.get(id)
      if (!p) return
      setFocused(id)
      tabs.paneHistory(p.tabId, dir)
    },
    menu: openPaneMenu,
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
    shown: tabId => {
      const id = paneOf(tabId)
      return id !== null && !minimized.has(id)
    },
    focusTab: (tabId) => {
      const id = paneOf(tabId)
      if (id === null || (id === MAIN_PANE && focused === id && !picker)) return false
      focusPane(id)
      return true
    },
    focusedTab: () => (focused === MAIN_PANE ? null : (panes.get(focused)?.tabId ?? null)),
    focusMain: () => setFocused(MAIN_PANE),
    showTab: (tabId, motion) => {
      picker = null
      put(focused, tabId, true, motion ?? tabMotion(tabs.ids(), panes.get(focused)?.tabId, tabId))
    },
    reload: (tabId, motion) => {
      for (const [id, p] of panes) if (p.tabId === tabId) mount(id, true, motion)
    },
    capture,
    release: (tabId) => {
      for (const [id, p] of [...panes]) if (p.tabId === tabId) drop(id)
    },
    yieldToMain,
    reset: () => {
      picker = null
      minimized.clear()
      for (const id of panes.keys()) detach(id)
      root = pane(MAIN_PANE)
      remember()
      focused = MAIN_PANE
      syncWindows()
      paint()
    },
  }

  return {
    port,
    openPicker,
    restore,
    paint,
    syncCrumbs,
    active: () => panes.size > 0,
    place: (tabId: string, side: SplitSide) => place(tabId, targetOf(tabId), side),
    /** 页签右键的「分屏」子菜单：露着的往旁边让，没露着的放到当前屏的某一侧 */
    menuRows: (tabId: string): Row[] => sideRows(tabId, () => targetOf(tabId)),
    splitWith,
    /** 收起露着这张页签的那一格 */
    closeTabPane: (tabId: string) => {
      const id = paneOf(tabId)
      return id !== null && closePane(id)
    },
    closeFocused: () => closePane(picker ? PICKER : focused),
    onlyFocused: () => onlyPane(focused),
    focusNext: () => {
      const ids = visibleIds()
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
