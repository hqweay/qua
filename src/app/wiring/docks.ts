/**
 * 侧槽装配：**槽＝几叠卡片**（每叠是一个 tab），以及它们的三件视图状态。
 *
 * 这一层只做「按当前 tab 的 `cards` 顺序取卡、把状态接到卡上、把用户的动作落成 prefs」：
 *   · 卡片内容由 `DockWindows`（窗口）与 `dock-content`
 *     （归属树／日历／反链／回收站）提供；
 *   · 卡壳、收起、单卡、关闭、拖拽由 `ui/dock` 提供；
 *   · 这里不认识块的内容，也不碰 DOM 的具体长相。
 *
 * 四个状态轴**正交**（不要互相推导）：
 *   位置 `tabs[].cards` ／ 收起 `collapsedCards` ／ 常驻 `pinnedCards` ／ 单卡 `tabs[].solo`。
 * tab 只换一叠卡；卡片与窗口实例按「侧别 + tab + 卡 key」隔离：同一块在不同 tab 各一台实例。 */
import {
  activeDockTab,
  canFillTab,
  DERIVED_CARDS,
  settleFullTabs,
  UTILITY_FACES,
  uniqueDockTabId,
  belongsToTree,
  blockLabel,
  buildAdjacency,
  cardInstanceId,
  cardStateKey,
  cloneFoldSnapshot,
  dissolveEmptyTrays,
  dockKey,
  dockPanelItems,
  findDock,
  findInForest,
  isLibraryRoot,
  isSurfaceEntry,
  findByAlias,
  insertBarEntry,
  isBarEntry,
  hasPrimaryBody,
  isCardCollapsed,
  isLeafEntry,
  locateBarEntry,
  moveBarEntryInBar,
  moveDockTabCollapsedState,
  openActionOf,
  parseCardInstanceId,
  pinDefaultFor,
  pinSlotInsertIndex,
  planCardToBar,
  planPinToSlot,
  plainText,
  pruneEphemeralWindows,
  slotTabsModel,
  windowPinKey,
  takeBarEntryFromBar,
  uuidv7Hex,
  type BarAlign,
  type BarDropSpot,
  type BarEntryLists,
  type BarEntryLocation,
  type BarZone,
  type DerivedCardId,
  type Block,
  type DockEntry,
  type FoldSnapshot,
  type DockPanelId,
  type DockPanelItem,
  type DockTab,
  type OpenAction,
  type OpenOpts,
  type PinSlotAt,
  type SlotTabModel,
  type UtilityFaceId,
  type WindowEntryAction,
} from '../../core/index.ts'
import { tabIconOf } from '../../core/identity/tab-icon.ts'
import { t } from '../../core/infra/msg.ts'
import { dockRailShown } from '../../core/storage/prefs.ts'
import type { Registry } from '../../core/commands/index.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { Workspace, Prefs } from '../../core/infra/workspace.ts'
import type { DockWindows } from '../../ui/dock/dock-windows.ts'
import {
  buildDockCard,
  buildDockTile,
  syncDockCard,
  syncDockTile,
  renderDockStack,
  type DockCard,
  type DockCardEntry,
  type DockCardState,
  type DockSlotEls,
  type DockTile,
} from '../../ui/dock/dock.ts'
import { TrashCard, type DockContentDeps } from '../../ui/dock/dock-content.ts'
import { syncChildren } from '../../view/reconcile.ts'
import { LibraryCard } from '../../ui/cards/library-card.ts'
import { SearchCard } from '../../ui/cards/search-card.ts'
import { CalendarCard } from '../../ui/cards/calendar-card.ts'
import { calendarNavPicker } from '../../ui/overlay/date-picker.ts'
import { openTabRenamePrompt } from '../../ui/overlay/tab-rename.ts'
import { BelongsTree, type DirectoryFace } from '../../ui/cards/belongs-tree.ts'
import type { BelongsRow } from '../../core/relations/hierarchy.ts'
import type { DirectorySort } from '../../core/views/directory-rows.ts'
import { bindDropTarget, setDragCard } from '../../view/dnd.ts'
import { bindWindowDrop } from '../../ui/dock/dock-windows.ts'
import { DockLauncher, type DockLauncherItem } from '../../ui/dock/dock-launcher.ts'
import { renderSlotTabs, type SlotTabsHandlers } from '../../ui/dock/slot-tabs.ts'
import { renderPinBar, renderPinGroup, type PinBarItem, type PinDropSpot } from '../../ui/chrome/pin-bar.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'
import { entryView } from './pin-bar-model.ts'
import { pinnableEntries } from './pin-catalog.ts'
import type { PluginsController } from './plugins.ts'
import { whenDocLoaded } from '../doc-load.ts'
import { whenDockStill } from '../../ui/dock/dock-motion.ts'

export type DocksDeps = {
  /** 助手可用（桌面版有桥）：面板菜单与启动器据此决定是否列「助手」 */
  assistantAvailable?: () => boolean
  /** 右槽系统面的助手身体：把会话视图挂进槽给的宿主节点 */
  mountAssistantDock?: (host: HTMLElement) => void
  kb: MemoryKb
  /** 换库会整体替换 `ws`，不能传值 */
  getWs: () => Workspace
  prefs: () => Prefs
  getRegistry: () => Registry
  /** 回收站行的冲突入口（浮层归装配层：`App.openConflictPopover` 的唯一实现） */
  openConflicts: (blockId: string, trigger: HTMLElement) => void
  applyChrome: () => void
  /**
   * 来源编辑器当下的生效折叠快照（新增摆放时一次性复制；已有摆放不覆盖）
   */
  sourceFolds: (blockId: string) => FoldSnapshot | null
  /**
   * 这一侧槽**此刻**看得见吗（档位轴的 overlay 判据，纯判据在 core）。
   * 「确保开着」按它判：档位强制收起的槽在 prefs 里可能仍标着开，只看 prefs 会早退。
   */
  slotOpen: (side: 'left' | 'right') => boolean
  /** 开进了一个档位强制收起的槽 ⇒ 以用户这次为准（这一侧脱离强制收起） */
  noteSlotChanged: (side: 'left' | 'right') => void
  scheduleDeviceSave: () => void
  scheduleBadge: () => void
  /** 两个侧槽在启动段才挂载；重画时现取 */
  getSlots: () => { left: DockSlotEls; right: DockSlotEls }
  /** 右键卡头：卡片菜单（行与动作归装配入口——它有浮层与命令面；这里只给时机与锚） */
  showCardMenu: (side: 'left' | 'right', key: string, anchor: DOMRect, trigger?: HTMLElement) => void
  /** 右键快捷小卡：改目标／在侧槽展开等动作；与卡头菜单同样是装配层的浮层 */
  showShortcutMenu: (
    side: 'left' | 'right',
    blockId: string,
    anchor: DOMRect,
    trigger?: HTMLElement,
  ) => void
  /** 右键命令小卡：收进新收纳盘等动作；与快捷卡菜单同一条浮层路径 */
  showTileMenu: (side: 'left' | 'right', key: string, anchor: DOMRect, trigger?: HTMLElement) => void
  /** 右键目录行：块操作 + 这一行的归属边（parentId 为空＝根） */
  showDirectoryMenu: (blockId: string, parentId: string | undefined, anchor: DOMRect, trigger: HTMLElement, face: DirectoryFace) => void
  /** 目标块不在了：点它不能静默没反应，得说一句为什么 */
  toast: (msg: string, kind?: 'ok' | 'warn' | 'info') => void
  /**
   * 后果性操作的确认框（`Layers.confirm`）：回收站清空前的最后一道闸。
   * 浮层原语归装配入口（与 `toast` 同一条理由：三套皮肤一个产地）。
   */
  confirm: (o: {
    title: string
    body: string
    confirmLabel: string
    danger: boolean
    onConfirm: () => void
  }) => void
  /**
   * 搜索卡（**工具面住进槽**）的工厂：与反链卡同一条理由——编辑器要接活动编辑器、
   * 写事务、事件表，那些在装配顺序里晚于本节；按需建才拿得到。
   * `key` 是该实例的唯一 key（含 instance 后缀）：多张搜索卡各自独立。
   */
  /** 插件运行时（桌面版才有；装配晚于槽，所以是函数） */
  plugins: () => PluginsController | null
  createSearchCard: (side: 'left' | 'right', key: string) => SearchCard
  /** 复习卡片的身体（按实例一份，数字变了自己重画） */
  deckCard: (key: string) => HTMLElement
  /** 入口按钮右上角的数字（没有就不画） */
  commandCount: (command: string) => number
  /** 独立「资料库」体验面（Quiet 复刻）：整窗专属面；sync 时贴到 body，关闭时摘掉并关掉这张整面页签 */
  createLibraryTree: () => { sync: () => DockCard; dispose?: () => void }
  /** 侧槽开合的唯一写路径（窄条点当前那一格＝收起） */
  setDockOpen: (side: 'left' | 'right', open: boolean) => void
  /** 库卡工厂：与搜索卡同型——每个库卡实例一份持久卡壳，回调都从装配层现取 */
  createLibraryCard: (side: 'left' | 'right', key: string) => LibraryCard
  /**
   * 打开一个块的唯一路由（左槽行、日历日期共用）。
   *
   * 槽不自己判断「右槽／新 tab」：那套策略只有 `App.openBlock` 一份；这里只转交。
   */
  openBlock: (id: string, place: OpenAction, opts?: OpenOpts) => void
  /**
   * **打开窗口前补子树**（工作集）：按 id 预取进来的裸块 `children` 还空着，
   * 直接建卡会得到只有根行的一列。整库模式同步 `then`。
   */
  ensureDoc: (ids: readonly string[], then: () => void) => void
  /** 画屏前装齐宿主的派生栏；`null` ＝ 已经齐了（同步提交） */
  warmDerived: (hosts: readonly Block[]) => Promise<void> | null
  /** 第二行中间命令条容器（`#topbar-pins`；单段有序列表，自带 `+` 添加） */
  pinBarEl: () => HTMLElement | null
  /** 窗口带左侧入口空间容器（`#topbar-left-tools`；同一套 `renderPinBar` 单段渲染） */
  leftToolsEl: () => HTMLElement | null
  /** 窗口带右侧入口空间容器（`#topbar-right-pins`；`…` 添加/可拖命令由同一套 renderPinBar 画） */
  rightPinsEl: () => HTMLElement | null
  /** 浮层原语：入口分组/重命名/更多都住 `Layers`，不另造一层 */
  layers: Layers
  /** 选一个块（复用侧槽快捷的同一份候选浮层，不在这里再造列表） */
  pickBlock: (onPick: (blockId: string) => void) => void
  /** 图标选择器（与块脸/选项/自动化共用同一份浮层，归装配层） */
  pickIcon: (anchor: DOMRect, current: string, onPick: (icon: string) => void, trigger?: HTMLElement) => void
  /** 前进/后退命令的可用态（顶栏或槽里固定了它们时用来置灰） */
  canGoBack: () => boolean
  canGoForward: () => boolean
}

/** 卡片落点：插到哪一张之前/之后；`null` ＝ 末尾 */
type CardDrop = { targetId: string | null; place: 'before' | 'after' | 'end' }

export function setupDocks(deps: DocksDeps) {
  const { kb } = deps
  const viewDeps = {
    getRegistry: deps.getRegistry,
    kb,
    prefs: deps.prefs,
    canGoBack: () => deps.canGoBack(),
    canGoForward: () => deps.canGoForward(),
  }

  /* tab 是一份卡片摆放：所有读写都从当前 tab 出发，别在别处再算一遍 */
  const slotOf = (side: 'left' | 'right') => deps.prefs().dock[side]
  const tabOf = (side: 'left' | 'right', tabId?: string) =>
    tabId !== undefined
      ? slotOf(side).tabs.find((t) => t.id === tabId) ?? activeDockTab(slotOf(side))
      : activeDockTab(slotOf(side))
  const cardsOf = (side: 'left' | 'right') => tabOf(side).cards
  const soloOf = (side: 'left' | 'right') => tabOf(side).solo

  /** 一份摆放（侧别+页签+块）的折叠表键：与 `DockWindows` 的实例身份同源 */
  const windowFoldKey = (side: 'left' | 'right', tabId: string, blockId: string): string =>
    cardInstanceId(side, tabId, blockId)
  const takeWindowFold = (side: 'left' | 'right', tabId: string, entry: DockEntry): FoldSnapshot | undefined => {
    if (entry.kind !== 'block') return undefined
    const key = windowFoldKey(side, tabId, dockKey(entry))
    const saved = deps.prefs().dock.windowFolds[key]
    if (saved === undefined) return undefined
    delete deps.prefs().dock.windowFolds[key]
    return saved
  }
  const putWindowFold = (
    side: 'left' | 'right',
    tabId: string,
    entry: DockEntry,
    snapshot: FoldSnapshot | undefined,
  ): void => {
    if (entry.kind !== 'block') return
    const key = windowFoldKey(side, tabId, dockKey(entry))
    if (snapshot === undefined) delete deps.prefs().dock.windowFolds[key]
    else deps.prefs().dock.windowFolds[key] = snapshot
  }
  const dropWindowFold = (side: 'left' | 'right', tabId: string, entry: DockEntry): void => {
    if (entry.kind !== 'block') return
    delete deps.prefs().dock.windowFolds[windowFoldKey(side, tabId, dockKey(entry))]
  }
  const copyWindowFold = (
    fromSide: 'left' | 'right',
    fromTabId: string,
    toSide: 'left' | 'right',
    toTabId: string,
    entry: DockEntry,
  ): void => {
    if (entry.kind !== 'block') return
    const saved = deps.prefs().dock.windowFolds[windowFoldKey(fromSide, fromTabId, dockKey(entry))]
    putWindowFold(toSide, toTabId, entry, saved ? cloneFoldSnapshot(saved) : undefined)
  }
  const moveWindowFold = (
    fromSide: 'left' | 'right',
    fromTabId: string,
    toSide: 'left' | 'right',
    toTabId: string,
    entry: DockEntry,
  ): void => {
    if (entry.kind !== 'block') return
    if (fromSide === toSide && fromTabId === toTabId) return
    putWindowFold(toSide, toTabId, entry, takeWindowFold(fromSide, fromTabId, entry))
  }

  /** 侧槽「只看主要内容」也是摆放实例状态：与窗口折叠/常驻同一组搬移规则 */
  const takeCardFocus = (side: 'left' | 'right', tabId: string, entry: DockEntry): boolean => {
    if (entry.kind !== 'block') return false
    const dock = deps.prefs().dock
    const key = windowPinKey(side, tabId, entry)
    const on = dock.focusCards?.[key] === true
    if (dock.focusCards) delete dock.focusCards[key]
    return on
  }
  const putCardFocus = (side: 'left' | 'right', tabId: string, entry: DockEntry, on: boolean): void => {
    if (entry.kind !== 'block') return
    const dock = deps.prefs().dock
    const key = windowPinKey(side, tabId, entry)
    if (!on) {
      if (dock.focusCards) delete dock.focusCards[key]
      return
    }
    dock.focusCards ??= {}
    dock.focusCards[key] = true
  }
  const dropCardFocus = (side: 'left' | 'right', tabId: string, entry: DockEntry): void => {
    putCardFocus(side, tabId, entry, false)
  }
  const moveCardFocus = (
    fromSide: 'left' | 'right',
    fromTabId: string,
    toSide: 'left' | 'right',
    toTabId: string,
    entry: DockEntry,
  ): void => {
    if (entry.kind !== 'block') return
    if (fromSide === toSide && fromTabId === toTabId) return
    putCardFocus(toSide, toTabId, entry, takeCardFocus(fromSide, fromTabId, entry))
  }

  const copyCardFocus = (
    fromSide: 'left' | 'right',
    fromTabId: string,
    toSide: 'left' | 'right',
    toTabId: string,
    entry: DockEntry,
  ): void => {
    if (entry.kind !== 'block') return
    const on = deps.prefs().dock.focusCards?.[windowPinKey(fromSide, fromTabId, entry)] === true
    putCardFocus(toSide, toTabId, entry, on)
  }

  /** 窗口卡常驻位的读/搬/拷：与折叠同一条摆放隔离口径（只对块窗口生效） */
  const cardPinned = (side: 'left' | 'right', tabId: string, entry: DockEntry): boolean => {
    if (entry.kind !== 'block') return false
    return deps.prefs().dock.pinnedCards[windowPinKey(side, tabId, entry)] === true
  }
  const takeCardPin = (side: 'left' | 'right', tabId: string, entry: DockEntry): boolean => {
    if (entry.kind !== 'block') return false
    const dock = deps.prefs().dock
    const key = windowPinKey(side, tabId, entry)
    const pinned = dock.pinnedCards[key] === true
    delete dock.pinnedCards[key]
    return pinned
  }
  const putCardPin = (side: 'left' | 'right', tabId: string, entry: DockEntry, pinned: boolean): void => {
    if (entry.kind !== 'block') return
    const dock = deps.prefs().dock
    const key = windowPinKey(side, tabId, entry)
    if (pinned) dock.pinnedCards[key] = true
    else delete dock.pinnedCards[key]
  }
  const moveCardPin = (
    fromSide: 'left' | 'right',
    fromTabId: string,
    toSide: 'left' | 'right',
    toTabId: string,
    entry: DockEntry,
  ): void => {
    if (entry.kind !== 'block') return
    if (fromSide === toSide && fromTabId === toTabId) return
    putCardPin(toSide, toTabId, entry, takeCardPin(fromSide, fromTabId, entry))
  }
  const copyCardPin = (
    fromSide: 'left' | 'right',
    fromTabId: string,
    toSide: 'left' | 'right',
    toTabId: string,
    entry: DockEntry,
  ): void => {
    if (entry.kind !== 'block') return
    putCardPin(toSide, toTabId, entry, cardPinned(fromSide, fromTabId, entry))
  }

  /**
   * 往这一侧**加卡**时用的页签：当前是整面页签就换到最近的普通页签（没有就建一张）——
   * 整面页签只放一样东西，不能被顺手塞进第二张。
   */
  const cardTabOf = (side: 'left' | 'right'): DockTab => {
    clearSurface(side)
    const now = tabOf(side)
    if (!now.full) return now
    const slot = slotOf(side)
    let tab = slot.tabs.find((x) => !x.full)
    if (!tab) {
      tab = { id: `tab-${uuidv7Hex()}`, title: '', cards: [], solo: null }
      slot.tabs.push(tab)
    }
    slot.activeTab = tab.id
    return tab
  }

  const instanceOf = (side: 'left' | 'right', key: string): string => cardInstanceId(side, tabOf(side).id, key)
  const entryOf = (side: 'left' | 'right', key: string, tabId?: string): DockEntry | null => {
    const found = findDock(tabOf(side, tabId).cards, key)
    return found ? found.list[found.index]! : null
  }
  const windowInstanceKey = (tabId: string, blockId: string): string => `${tabId}:${blockId}`
  /** 窗口管理器在槽挂载之后创建；重画早于它就跳过窗口、只画派生卡 */
  let windows: { left: DockWindows; right: DockWindows } | null = null
  let docksRendered = false

  /**
   * **纯 chrome 的卡**（派生卡、收纳盘）的壳按「槽 + key」缓存：header 只依赖卡的身份
   * 与状态，不依赖身体里的视图状态。
   *
   * 切面／切日期／盘内容变化只换身体——重建壳会让 header 闪一下（按钮与标题本来是按
   * hover 淡入的，新节点从 0 再淡一次），还会打断它上面正在进行的交互（行内重命名）。
   */
  const cardShells = new Map<string, HTMLElement>()

  function shellFor(side: 'left' | 'right', key: string, spec: DockCard): HTMLElement {
    // 同一张工具卡在两个 tab 各摆一份 ⇒ 两份壳，不能共用一个 hover/重命名中的 DOM
    const cacheKey = instanceOf(side, key)
    const hit = cardShells.get(cacheKey)
    const state = cardStateFor(side, key)
    if (hit) {
      syncDockCard(hit, spec, state)
      return hit
    }
    const el = buildDockCard(spec, state)
    cardShells.set(cacheKey, el)
    return el
  }

  /**
   * 小卡壳按「槽 + key」缓存：与卡壳同一条理由，只是看得见的差别在**悬停底色**。
   *
   * 小卡的悬停底色与文字色走全局 `button` 过渡，重建节点会让那一格从「无底色」重新淡入一次
   * ——点一下盘里的小卡，那一格就闪一下（实测：底色 → 白 → 三百毫秒淡回去）。
   * 同一槽内 key 唯一（含盘里的），所以「槽 + key」就是一个落点的稳定身份。
   */
  const tileEls = new Map<string, HTMLElement>()

  function tileFor(side: 'left' | 'right', tile: DockTile): HTMLElement {
    const cacheKey = instanceOf(side, tile.id)
    const hit = tileEls.get(cacheKey)
    if (hit) {
      syncDockTile(hit, tile)
      return hit
    }
    const el = buildDockTile(tile)
    tileEls.set(cacheKey, el)
    return el
  }


  /**
   * 搜索卡**按实例一份**（同一张面可同时出现多张，左右／同 tab 均可）：懒建、摘卡 dispose，
   * 判据与反链卡同一份——带输入框/编辑器的卡不能每次重画重建。
   */
  const searchCards = new Map<string, SearchCard>()
  const surfaceHosts = new Map<string, HTMLElement>()
  /** 视图实例缓存键：侧别 + tab + 实例卡 key（每张 tab 各自一份，同一张面在两叠里互不共享） */
  const viewKey = (side: 'left' | 'right', tabId: string, key: string): string => `${side}:${tabId}:${key}`

  function ensureSearch(side: 'left' | 'right', tabId: string, key: string): SearchCard {
    const id = viewKey(side, tabId, key)
    let inst = searchCards.get(id)
    if (!inst) {
      inst = deps.createSearchCard(side, key)
      searchCards.set(id, inst)
    }
    return inst
  }

  /**
   * 库卡**按实例一份**：持久卡壳（异步列表 ＋ 焦点刷新），摘卡 dispose。
   * 与搜索卡同型，不随每次 renderDocks 重建。
   */
  const libraryCards = new Map<string, LibraryCard>()

  function ensureLibrary(side: 'left' | 'right', tabId: string, key: string): LibraryCard {
    const id = viewKey(side, tabId, key)
    let inst = libraryCards.get(id)
    if (!inst) {
      inst = deps.createLibraryCard(side, key)
      libraryCards.set(id, inst)
    }
    return inst
  }

  /**
   * 日历卡**按实例一份**：网格（游标在闭包里）建一次，重画只 `sync()` 刷新标记，
   * 身体与格子都不换节点——现造会让刚点过的日期格闪烁、还会把月份弹回今天。
   * 无订阅与监听要收（格子监听只绑在自己的按钮上），摘卡留着实例即可。
   */
  const calendarCards = new Map<string, CalendarCard>()

  /** 回收站卡按实例一份（与日历同一条理由）：展开钮被点着时整片重建即是闪烁 */
  const trashCards = new Map<string, TrashCard>()

  function ensureTrash(side: 'left' | 'right', tabId: string, key: string): TrashCard {
    const id = viewKey(side, tabId, key)
    let inst = trashCards.get(id)
    if (!inst) {
      inst = new TrashCard(dockDeps)
      trashCards.set(id, inst)
    }
    return inst
  }

  function ensureCalendar(side: 'left' | 'right', tabId: string, key: string): CalendarCard {
    const id = viewKey(side, tabId, key)
    let inst = calendarCards.get(id)
    if (!inst) {
      inst = new CalendarCard({
        kb,
        openDate: (date, place) =>
          void deps.getRegistry().invoke('core.journal/open', { date, place: place ?? 'center' }, 'dock'),
        openPicker: ({ kind, trigger, selected, onPick, mark, onClose }) => {
          let pickerDispose: (() => void) | null = null
          deps.layers.openPopover(
            (host) => {
              host.classList.add('datepick-pop')
              const picker = calendarNavPicker({
                kind,
                selected,
                ...(mark ? { mark } : {}),
                onPick: (date) => {
                  onPick(date)
                  deps.layers.closePopover()
                },
              })
              pickerDispose = picker.dispose
              host.appendChild(picker.el)
            },
            () => {
              if (!trigger.isConnected) return null
              const r = trigger.getBoundingClientRect()
              return r.width > 0 && r.height > 0 ? r : null
            },
            () => {
              pickerDispose?.()
              pickerDispose = null
              onClose?.()
            },
            { el: trigger },
            'below',
          )
        },
      })
      calendarCards.set(id, inst)
    }
    return inst
  }

  /**
   * 槽内容依赖：**清单形式**列出装配层交给 UI 的能力，UI 不认识 `ws`／`registry`。
   * 全是读函数（库会被 `loadState` 整体替换，传值会拿到过期快照）。
   */
  const dockDeps: DockContentDeps = {
    kb,
    /**
     * 回收站的「恢复」走命令面：撤销、落盘、索引失效三条路径只有一处入口。
     * 重画不在这里补：恢复是编辑器写，事务出口的 `store.apply` 会触发装配层的
     * 派生面去抖重画（回收站卡没有自己的订阅，靠这一口跟上）。
     */
    restoreBlock: (id) => {
      void deps.getRegistry().invoke('core.block/restore', { blockId: id }, 'dock')
    },
    /**
     * 回收站行的冲突记号：浮层由 `App.openConflictPopover` 开（锚点按块 id 现找，
     * 这里那枚记号就是它的锚）。软删块不画正文行，所以这是它唯一的冲突入口。
     */
    openConflicts: (blockId, trigger) => deps.openConflicts(blockId, trigger),
    /** 清空同样走命令面（`core.trash/purge`）；完成晚于调用时靠 store 订阅去抖重画，这里不补画 */
    purgeTrash: (ids) => {
      void deps.getRegistry().invoke('core.trash/purge', { ids: ids.join(',') }, 'dock')
    },
    onTrashScope: () => {
      renderDocks()
    },
    loadDoc: (id, then) => deps.ensureDoc([id], whenDocLoaded(deps.kb, id, then)),
    onTrashToggled: () => renderDocks(),
    goJournal: () => void deps.getRegistry().invoke('core.journal/today', {}, 'dock'),
    goLibrary: () => openFullPanel('left', { kind: 'derived', card: 'longlib' }),
    confirm: (o) => deps.confirm(o),
  }

  /**
   * **目录卡**（左槽）：页/标签两面是归属边的摊平，属性/自动化两面是身份列表。
   *
   * 面是视图状态、住在组件实例里；每次整槽重画都重新取一行行 —— 根集合随露面变，
   * 缓存一处就会出现「补了露面，位置还是原来那个」。身份列表同理，新定义块要当场出现。
   * 两种判据在这里分路，不让树逻辑去套没有边的块。
   */
  const directoryRows = (face: DirectoryFace): readonly BelongsRow[] => {
    if (face === 'page' || face === 'tag') {
      const listed = face === 'page' ? kb.pages() : kb.tags()
      return belongsToTree(buildAdjacency(listed, 'listed'), face)
    }
    const blocks = face === 'schema' ? kb.propDefs() : kb.automations()
    return blocks.map((block) => ({ block, depth: 0 }))
  }

  /** 目录卡**按实例一份**：面/过滤/排序/行缓存都是视图状态，各实例互不串 */
  const belongsTrees = new Map<string, { side: 'left' | 'right'; tabId: string; key: string; tree: BelongsTree }>()

  function ensureBelongs(side: 'left' | 'right', tabId: string, key: string): BelongsTree {
    const id = viewKey(side, tabId, key)
    let inst = belongsTrees.get(id)?.tree
    if (!inst) {
      inst = new BelongsTree({
        rows: directoryRows,
        fieldsOf: (id) => kb.fieldsOf(id),
        activeId: () => deps.getWs().activeId,
        open: (id, place) => deps.openBlock(id, place ?? 'center', { center: 'keep' }),
        find: (id) => kb.get(id),
        refresh: () => renderDocks(),
        // 「无同名项」才给新建行：地址块查地址表，定义/自动化按各自身份列表的显示名查
        hasName: (name) => {
          const trimmed = name.trim()
          return (
            findByAlias(kb.roots(), name) !== undefined ||
            kb.propDefs().some((b) => plainText(b.content).trim() === trimmed) ||
            kb.automations().some((b) => plainText(b.content).trim() === trimmed) ||
            kb.aliasState(name).kind === 'owned'
          )
        },
        create: (face, name) => {
          const reg = deps.getRegistry()
          const identity = face === 'schema' ? kb.propDefs() : face === 'automation' ? kb.automations() : null
          const before = identity === null ? null : new Set(identity.map((b) => b.id))
          if (face === 'schema') {
            // 默认 kind 的空壳定义：不挂任何拥有者，建完在定义身体里补全格式/选项
            reg.invoke('core.props/create-def', { blockId: '', label: name, kind: 'text', target: 'own' }, 'dock')
          } else if (face === 'automation') {
            // `createAutomation` 自带空 def，正文里就是「加第一条分支」的补全入口
            reg.invoke('core.automation/create', { name }, 'dock')
          } else {
            const cmd = face === 'page' ? 'core.page/create' : 'core.tag/create'
            reg.invoke(cmd, { name }, 'dock')
          }
          renderDocks()
          // 定义/自动化块没有地址，按「这一次新增的身份块」找，不按名字找
          const id =
            identity === null || before === null
              ? ''
              : (face === 'schema' ? kb.propDefs() : kb.automations()).find(
                  (b) => !before.has(b.id) && plainText(b.content).trim() === name.trim(),
                )?.id ?? ''
          if (id !== '') reg.invoke('core.block/focus-block', { blockId: id }, 'dock')
        },
        link: (childId, parentId) => {
          void deps.getRegistry().invoke('core.belongs-to/add', { childId, parentId }, 'dock')
        },
        sortOf: (face) => deps.prefs().directorySorts[face] ?? 'default',
        setSort: (face, sort: DirectorySort) => {
          const sorts = deps.prefs().directorySorts
          if (sort === 'default') delete sorts[face]
          else sorts[face] = sort
          deps.scheduleDeviceSave()
        },
        showMenu: deps.showDirectoryMenu,
      })
      belongsTrees.set(id, { side, tabId, key, tree: inst })
    }
    return inst
  }

  function belongsFaceVisible(side: 'left' | 'right', tabId: string, key: string): boolean {
    if (!deps.slotOpen(side)) return false
    const tab = tabOf(side)
    if (tab.id !== tabId || surfaceOf(side) !== null) return false
    const entry = tab.cards.find((card) => dockKey(card) === key)
    return entry?.kind === 'derived' && entry.card === 'belongs'
      && !isCardCollapsed(deps.prefs().dock, tab, entry)
      && (tab.solo === null || tab.solo === key)
  }

  const libraryTrees = new Map<string, { sync: () => DockCard; dispose?: () => void }>()

  function ensureLibraryTree(side: 'left' | 'right', tabId: string, key: string): { sync: () => DockCard; dispose?: () => void } {
    const id = viewKey(side, tabId, key)
    let inst = libraryTrees.get(id)
    if (!inst) {
      inst = deps.createLibraryTree()
      libraryTrees.set(id, inst)
    }
    return inst
  }

  /* ------------------------------------------------------------ 状态 */

  function cardStateFor(side: 'left' | 'right', id: string, tabId?: string): DockCardState {
    const dock = deps.prefs().dock
    const tab = tabOf(side, tabId)
    const entry = entryOf(side, id, tab.id)
    const focusable = canFocusEntry(entry)
    const focus = focusable && entry ? dock.focusCards?.[windowPinKey(side, tab.id, entry)] === true : false
    return {
      // 收起状态只有一份判据（单卡目标那一张此刻展开）；见 `isCardCollapsed`
      collapsed: entry ? isCardCollapsed(dock, tab, entry) : false,
      solo: tab.solo === id,
      pinned: entry ? dock.pinnedCards[windowPinKey(side, tab.id, entry)] === true : dock.pinnedCards[id] === true,
      ...(focus ? { focus: true } : {}),
      ...(focusable ? { onToggleFocus: () => toggleCardFocus(side, id, tab.id) } : {}),
      onToggleCollapse: () => toggleCollapse(side, id, tab.id),
      onToggleSolo: () => toggleSolo(side, id, tab.id),
      onTogglePin: () => togglePin(side, id, tab.id),
      onHeadMenu: (anchor, trigger) => deps.showCardMenu(side, id, anchor, trigger),
      // 载荷带 tab：同一块在两叠各摆一份时，落点才知道搬的是哪一份
      onDragStart: (e) => setDragCard(e.dataTransfer, cardInstanceId(side, tab.id, id)),
    }
  }

  /** 这个条目是不是支持「只看主要内容」的窗口卡 */
  function canFocusEntry(entry: DockEntry | null | undefined): boolean {
    if (!entry || entry.kind !== 'block') return false
    const block = deps.kb.get(entry.block)
    return block !== undefined && hasPrimaryBody(block)
  }

  function toggleCardFocus(side: 'left' | 'right', id: string, tabId?: string): void {
    const dock = deps.prefs().dock
    const tab = tabOf(side, tabId)
    const entry = entryOf(side, id, tab.id)
    if (!entry || !canFocusEntry(entry)) return
    const key = windowPinKey(side, tab.id, entry)
    dock.focusCards ??= {}
    if (dock.focusCards[key] === true) delete dock.focusCards[key]
    else dock.focusCards[key] = true
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  function toggleCollapse(side: 'left' | 'right', id: string, tabId?: string): void {
    const dock = deps.prefs().dock
    const tab = tabOf(side, tabId)
    const entry = entryOf(side, id, tab.id)
    if (!entry) return
    /**
     * 取反的是「屏幕上这一张现在收着没有」，不是落盘那一位。
     * 单卡期间两者会分叉：用户点收起要退出单卡，以这次为准。
     */
    const visibleFolded = isCardCollapsed(dock, tab, entry)
    const key = cardStateKey(tab.id, entry)
    if (visibleFolded) delete dock.collapsedCards[key]
    else dock.collapsedCards[key] = true
    if (!visibleFolded && tab.solo === id) tab.solo = null
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /** 常驻开关：pin 是这张窗口卡（这一份摆放）自己的一位；同块左右／不同页签互不牵连 */
  function togglePin(side: 'left' | 'right', id: string, tabId?: string): void {
    const dock = deps.prefs().dock
    const tab = tabOf(side, tabId)
    const entry = entryOf(side, id, tab.id)
    const key = entry ? windowPinKey(side, tab.id, entry) : id
    if (dock.pinnedCards[key]) delete dock.pinnedCards[key]
    else dock.pinnedCards[key] = true
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /**
   * 可参与全折叠的只有大卡（派生／窗口／工具面／收纳盘）；小卡没有 body、收起不可见，
   * 且命令小卡允许两侧各有一张（key 相同）——把它写进 `collapsedCards` 会让一侧的
   * 全折叠改到另一侧的菜单可用态与收起键。
   */
  function foldableCards(side: 'left' | 'right'): DockEntry[] {
    return cardsOf(side).filter((e) => !isLeafEntry(e))
  }

  /**
   * 本槽所有大卡**显式**收起／展开。`toggleFoldAll` 与槽空白右键菜单共用这一个写入口：
   * 只有一个写者，判据仍只住 `collapsedCards`／`isCardCollapsed`，不新增状态位。
   *
   * 折叠全部与单卡不能同时成立（「只看一张」和「都收起来」是矛盾态），所以收起时退出单卡；
   * 展开全部同样退出单卡，否则「所有卡片展开」仍只看得见一张。
   * 只动本槽大卡的键：`collapsedCards` 是全局表，别槽的收起状态不受牵连。
   */
  function setFoldAll(side: 'left' | 'right', collapsed: boolean): void {
    const dock = deps.prefs().dock
    const tab = tabOf(side)
    for (const e of foldableCards(side)) {
      const key = cardStateKey(tab.id, e)
      if (collapsed) dock.collapsedCards[key] = true
      else delete dock.collapsedCards[key]
    }
    tab.solo = null
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /** 切换全部（原槽头按钮的键盘入口仍走这里）：按当前是否有展开的大卡决定方向，再委托 `setFoldAll` */
  function toggleFoldAll(side: 'left' | 'right'): void {
    const dock = deps.prefs().dock
    const tab = tabOf(side)
    const anyExpanded = foldableCards(side).some((e) => !isCardCollapsed(dock, tab, e))
    setFoldAll(side, anyExpanded)
  }

  /**
   * 槽空白处右键菜单：动作作用于**对应侧**当前 tab。
   *
   * 复用 `Layers.openMenu` 与既有动作（添加卡片走命令面 → 组件画廊；收起/展开走 `setFoldAll`），
   * 不新造动作实现。卡片/小卡有自己的右键菜单（正文里还有块菜单与原生文字菜单），
   * 所以在绑定处直接跳过它们，不让空白菜单抢走内层右键。
   */
  function showSlotMenu(side: 'left' | 'right', anchor: DOMRect): void {
    const dock = deps.prefs().dock
    const tab = tabOf(side)
    const cards = foldableCards(side)
    const anyExpanded = cards.some((e) => !isCardCollapsed(dock, tab, e))
    const anyCollapsed = cards.some((e) => isCardCollapsed(dock, tab, e))
    const rows: Row[] = [
      { id: 'add', label: t('ui.dock.addTile'), icon: 'lucide:plus' },
      { id: 'collapseAll', label: t('ui.dock.foldAll'), icon: 'lucide:chevrons-down', disabled: !anyExpanded },
      { id: 'expandAll', label: t('ui.dock.unfoldAll'), icon: 'lucide:chevrons-up', disabled: !anyCollapsed },
    ]
    deps.layers.openMenu({
      rows,
      anchor,
      width: MENU_WIDTHS.compact,
      searchable: false,
      onPick: (row) => {
        if (row.id === 'add') {
          void deps
            .getRegistry()
            .invoke(side === 'left' ? 'core.dock/add-card-left' : 'core.dock/add-card-right', {}, 'dock')
        } else if (row.id === 'collapseAll') setFoldAll(side, true)
        else if (row.id === 'expandAll') setFoldAll(side, false)
      },
    })
  }

  function bindSlotMenu(slot: DockSlotEls, side: 'left' | 'right'): void {
    slot.stack.addEventListener('contextmenu', (e) => {
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('.dock-card, .dock-tile')) return
      if (e.defaultPrevented) return
      e.preventDefault()
      showSlotMenu(side, new DOMRect(e.clientX, e.clientY, 0, 0))
    })
  }

  /**
   * 单卡＝「只看这张卡」：槽里只剩它一张（同槽其它卡隐藏）。
   *
   * **收着的卡进单卡时，这一张此刻展开** —— 否则「看」落空（槽里只剩一颗头）。
   * 但这个展开是**叠在渲染上的一层**，不写 `collapsedCards`：退出单卡自动回到收着，
   * 不需要记「solo 前收没收」的第三态（与中心「聚焦即展开」同一条判据）。
   *
   * 用户在单卡期间**自己收起它** ⇒ 以这次为准（写进 `collapsedCards`，渲染时
   * 单卡那一层看到「用户要收」就让位），退出单卡后也保持收着。
   */
  function toggleSolo(side: 'left' | 'right', id: string, tabId?: string): void {
    const tab = tabOf(side, tabId)
    tab.solo = tab.solo !== id ? id : null
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /* ------------------------------------------------------------ 窗口 */

  /**
   * 在侧槽打开一个块：**确保这一侧当前页签有它并定位**，不是 toggle。
   *
   * 跨侧不唯一：同一块可以在左、右、同侧不同页签各摆一份（各是一份独立摆放）；
   * 同侧当前页签已有 ⇒ 不改顺序、不加第二份，只滚到它。
   * 打开会把这一侧的单卡退出——单卡是「只看一张」，加一张与它矛盾；
   * 显式 `solo` 是用户 fresh 的意图，覆盖这个缺省：新卡成为这一槽唯一要看的。
   *
   * pin 的缺省由**进入动作**决定（`pinDefaultFor`）：拖进来＝钉住（常驻），
   * 打开来看＝重启即清。组件块是家具，两种入口都常驻。
   */
  let openWindowSeq = 0

  function openWindow(
    side: 'left' | 'right',
    blockId: string,
    action: WindowEntryAction = 'view',
    at?: CardDrop,
    solo?: boolean,
    sourceSnapshot?: FoldSnapshot | null,
  ): void {
    if (!findInForest(deps.getWs().blocks, blockId)) return
    // 「我的资料库」这一层没有正文可编辑，窗口卡里却是块编辑器 ⇒ 开成它自己的那一页
    if (isLibraryRoot(kb.get(blockId))) return deps.openBlock(blockId, 'tab')
    // 来源折叠快照在落地那一刻一次性取（异步补读/预热前）；已有摆放不需要也不覆盖
    const key = dockKey({ kind: 'block', block: blockId })
    const source =
      sourceSnapshot !== undefined
        ? sourceSnapshot
        : findDock(tabOf(side).cards, key) !== null
          ? null
          : deps.sourceFolds(blockId)
    // 裸块先补子树：窗口卡里是那一块的真实编辑器，children 空着就只剩根行
    if (deps.kb.needsDoc(blockId)) {
      deps.ensureDoc([blockId], whenDocLoaded(deps.kb, blockId, () => openWindow(side, blockId, action, at, solo, source)))
      return
    }
    const block = kb.get(blockId)
    if (!block) return
    const seq = ++openWindowSeq
    const wait = deps.warmDerived([block])
    if (wait === null) {
      openWindowNow(side, blockId, action, at, solo, source)
      return
    }
    void wait.then(() => {
      if (seq === openWindowSeq) openWindowNow(side, blockId, action, at, solo, source)
    })
  }

  function openWindowNow(
    side: 'left' | 'right',
    blockId: string,
    action: WindowEntryAction,
    at?: CardDrop,
    solo?: boolean,
    sourceSnapshot?: FoldSnapshot | null,
  ): void {
    if (!findInForest(deps.getWs().blocks, blockId)) return
    const dock = deps.prefs().dock
    const entry: DockEntry = { kind: 'block', block: blockId }
    const key = dockKey(entry)
    const tab = cardTabOf(side)
    if (!findDock(tab.cards, key)) {
      // 拖到某张卡旁 ⇒ 插它前/后（与 `moveCard` 同一落点口径）；没给位置 ⇒ 追加到窗口组末尾
      let index = lastWindowIndex(tab.cards) + 1
      if (at?.targetId) {
        const ti = tab.cards.findIndex((e) => dockKey(e) === at.targetId)
        if (ti >= 0) index = at.place === 'before' ? ti : ti + 1
      }
      tab.cards.splice(index, 0, entry)
      // 新摆放一次性复制来源当下的折叠快照（根/隐藏后代/身体都带）；已有摆放不覆盖
      const source = sourceSnapshot === undefined ? deps.sourceFolds(blockId) : sourceSnapshot
      if (source) dock.windowFolds[windowFoldKey(side, tab.id, key)] = cloneFoldSnapshot(source)
    }
    if (pinDefaultFor(action)) dock.pinnedCards[windowPinKey(side, tab.id, entry)] = true
    if (!deps.slotOpen(side)) {
      dock[side].open = true
      deps.noteSlotChanged(side)
      deps.applyChrome()
    }
    if (solo) tab.solo = key
    else if (tab.solo !== null && tab.solo !== key) tab.solo = null
    renderDocks()
    reveal(side, blockId)
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /**
   * 关掉**一张卡**：窗口卡、派生卡同一条路——只从 `cards` 里摘掉这一次露面。
   *
   * 「按 key 找条目」只有一份（`findDock`）：条目住顶层还是住某只盘里，这里不用关心。
   * 盘的 ✕ 不走这里（盘头的 ✕ 是**解散**，见 `dissolveTray`）。
   */
  function closeCard(side: 'left' | 'right', key: string, tabId?: string): void {
    const dock = deps.prefs().dock
    const tab = tabOf(side, tabId)
    const found = findDock(tab.cards, key)
    if (!found) return
    const entry = found.list[found.index]!
    found.list.splice(found.index, 1)
    if (tab.solo === key) tab.solo = null
    delete dock.collapsedCards[cardStateKey(tab.id, entry)]
    dropWindowFold(side, tab.id, entry)
    dropCardFocus(side, tab.id, entry)
    // pin 是「这一份摆放」的属性：关掉就结束（别的侧/页签的同块窗口有自己的 pin）。
    delete dock.pinnedCards[windowPinKey(side, tab.id, entry)]
    dissolveIfEmpty(side)
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /**
   * 写出即解散：这一槽里空掉的盘就地摘除（**容器是内容的推论**，0 件就没有容器），
   * 并清掉收起／单卡表里指向它们的键。只在写路径上跑——读路径不悄悄删。
   */
  function dissolveIfEmpty(side: 'left' | 'right'): void {
    const dock = deps.prefs().dock
    const tab = tabOf(side)
    for (const k of dissolveEmptyTrays(tab.cards)) {
      delete dock.collapsedCards[k]
      if (tab.solo === k) tab.solo = null
    }
  }

  /**
   * 关掉**这一槽的窗口卡**（「关闭其他窗口」＝除一张之外，kind 是 block 的都是窗口：
   * 组件块也是 block 条目，但它有渲染器、算家具——这里用一个判据分清）。
   *
   * 为什么只动窗口：派生卡／组件卡／命令小卡是槽的家具（重启也保留的那部分），
   * 「关掉窗口」的心智是「清掉打开来看的东西」，不该把布局一并清掉。
   * 家具要关，每张卡自己的 ✕ 就是入口。
   */
  function isWindowEntry(side: 'left' | 'right', key: string): boolean {
    return entryOf(side, key)?.kind === 'block'
  }

  /** 单摘一批：清 solo／pin／收起键，与 closeCard 同一条路，但一次可以摘多张 */
  function removeWindows(side: 'left' | 'right', keep: string | null): number {
    const dock = deps.prefs().dock
    const tab = tabOf(side)
    const before = tab.cards.length
    const removed: DockEntry[] = []
    tab.cards = tab.cards.filter((e) => {
      const k = dockKey(e)
      if (e.kind !== 'block' || k === keep) return true
      removed.push(e)
      return false
    })
    if (tab.cards.length === before) return 0
    if (tab.solo !== null && !tab.cards.some((e) => dockKey(e) === tab.solo)) tab.solo = null
    for (const e of removed) {
      delete dock.pinnedCards[windowPinKey(side, tab.id, e)]
      delete dock.collapsedCards[cardStateKey(tab.id, e)]
      dropWindowFold(side, tab.id, e)
      dropCardFocus(side, tab.id, e)
    }
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
    return before - tab.cards.length
  }

  /** 关闭其他窗口（保留 `key` 这一张；家具不受影响） */
  function closeOtherWindows(side: 'left' | 'right', key: string): boolean {
    if (!isWindowEntry(side, key)) return false
    return removeWindows(side, key) > 0
  }

  /** 关闭全部窗口（这一槽的；家具不受影响） */
  function closeAllWindows(side: 'left' | 'right'): boolean {
    return removeWindows(side, null) > 0
  }

  /** 最后一个块窗口的下标；没有窗口 ⇒ -1（新窗口插到槽顶） */
  function lastWindowIndex(cards: readonly DockEntry[]): number {
    for (let i = cards.length - 1; i >= 0; i--) if (cards[i]!.kind === 'block') return i
    return -1
  }

  /** 滚到新卡并短暂描边：Shift+点/拖进来/添加面板之后必须「看得见」；key 是该卡唯一 dockKey */
  function reveal(side: 'left' | 'right', key: string): void {
    const stack = deps.getSlots()[side].stack
    const el = stack.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(key)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'nearest' })
    el.dataset.flash = '1'
    window.setTimeout(() => delete el.dataset.flash, 600)
  }

  /* ------------------------------------------------------------ 重画 */

  /**
   * 启动清理（每个启动段只跑一次）：非 pin 的块窗口卡不留到这一轮。
   *
   * 判据在 `pruneEphemeralWindows`（core 纯函数）。
   * 顺手清掉指向被清卡的 solo 与收起键——留着的都是不再指任何东西的垃圾。
   * 挂在首次重画上而不是装配体里：装配早于持久化段，那里拿不到保存入口；
   * 首次重画时依赖都已就位，清完当场落盘。清过了就不再动（幂等）。
   */
  let pruned = false
  function pruneOnBoot(): void {
    if (pruned) return
    pruned = true
    const dock = deps.prefs().dock
    const removed = new Set<string>()
    for (const side of ['left', 'right'] as const) {
      for (const t of slotOf(side).tabs) {
        const before = t.cards
        const after = pruneEphemeralWindows(before, dock.pinnedCards, (e) => windowPinKey(side, t.id, e))
        if (after.length === before.length) continue
        for (const e of before) if (!after.includes(e)) {
          const k = dockKey(e)
          removed.add(k)
          if (t.solo === k) t.solo = null
          dropWindowFold(side, t.id, e)
          dropCardFocus(side, t.id, e)
        }
        t.cards = after
      }
    }
    // 空盘不落盘：启动清理是写路径的一段，顺手把旧字节里残留的空盘解散
    for (const side of ['left', 'right'] as const)
      for (const t of slotOf(side).tabs) for (const k of dissolveEmptyTrays(t.cards)) {
        removed.add(k)
        if (t.solo === k) t.solo = null
      }
    if (removed.size === 0) return
    for (const k of removed) delete dock.collapsedCards[k]
    deps.scheduleDeviceSave()
  }
  /**
   * 摘掉已经不在任何槽/页签里的视图实例：搜索/库卡 dispose（退订、拆编辑器、还活动编辑器），
   * 其余实例从缓存表移除即可（无外部订阅，节点随壳退场）。切 tab 不 dispose——实例还在别叠里。
   */
  function pruneViewInstances(live: ReadonlySet<string>): void {
    for (const [k, inst] of [...searchCards]) {
      if (live.has(k)) continue
      inst.dispose()
      searchCards.delete(k)
    }
    for (const [k, inst] of [...libraryCards]) {
      if (live.has(k)) continue
      inst.dispose()
      libraryCards.delete(k)
    }
    for (const [k, inst] of [...calendarCards]) {
      if (live.has(k)) continue
      inst.dispose()
      calendarCards.delete(k)
    }
    for (const k of [...trashCards.keys()]) if (!live.has(k)) trashCards.delete(k)
    for (const [k, { tree }] of belongsTrees) {
      if (live.has(k)) continue
      tree.dispose()
      belongsTrees.delete(k)
    }
  }

  function renderDocks(): void {
    pruneOnBoot()
    for (const side of ['left', 'right'] as const) settleFullTabs(slotOf(side))
    // 卡被摘掉后清壳缓存：再加回来时才不会复用一个已经离槽的旧壳
    const live = new Set<string>()
    const liveTiles = new Set<string>()
    const liveViews = new Set<string>()
    for (const side of ['left', 'right'] as const)
      for (const t of slotOf(side).tabs)
        for (const c of t.cards) {
          const key = dockKey(c)
          // 同一张工具卡在两个 tab 各摆一份（旧无实例条目）⇒ 两份壳；有实例的 key 天然唯一
          if (c.kind === 'derived' || c.kind === 'tray' || c.kind === 'plugin') live.add(cardInstanceId(side, t.id, key))
          // 小卡不论在顶层还是在盘里，壳都按 key 复用；盘中成员也要算进「还在场」
          if (c.kind === 'cmd' || c.kind === 'shortcut') liveTiles.add(cardInstanceId(side, t.id, key))
          else if (c.kind === 'tray')
            for (const m of c.cards) if (m.kind === 'cmd' || m.kind === 'shortcut') liveTiles.add(cardInstanceId(side, t.id, dockKey(m)))
          if (c.kind === 'derived' || c.kind === 'utility' || c.kind === 'plugin') liveViews.add(viewKey(side, t.id, key))
        }
    for (const k of cardShells.keys()) if (!live.has(k)) cardShells.delete(k)
    for (const k of tileEls.keys()) if (!liveTiles.has(k)) tileEls.delete(k)
    pruneViewInstances(liveViews)
    deps.plugins()?.prunePanels(liveViews)
    ensureCardDrops()
    ensureTileCols()
    const { left, right } = deps.getSlots()
    docksRendered = true
    renderSlot('left', left)
    renderSlot('right', right)
    renderRails()
    renderTopbarPins()
  }

  /**
   * 窄条：把两侧的页签再竖着画一份（同一组模型、同一组动作，不另存按钮清单）。
   * 出现时槽顶那排横的让位（CSS 按 `data-dock-rail`），所以屏上始终只有一份。
   */
  function renderRails(): void {
    const on = dockRailShown(deps.prefs())
    if (on) document.body.dataset.dockRail = '1'
    else delete document.body.dataset.dockRail
    // 系统面占满该侧槽时，那一侧的窄条同让位并收回它的边距（唯一判据 surfaceOf，不写第二份）
    for (const side of ['left', 'right'] as const) {
      const key = side === 'left' ? 'dockSurfaceLeft' : 'dockSurfaceRight'
      if (on && surfaceOf(side) !== null) document.body.dataset[key] = '1'
      else delete document.body.dataset[key]
    }
    if (!on) return
    for (const side of ['left', 'right'] as const) {
      const rail = document.getElementById(`dock-rail-${side}`)
      if (!rail) continue
      rail.setAttribute('aria-label', t(side === 'left' ? 'ui.dock.railLeft' : 'ui.dock.railRight'))
      rail.dataset.orient = 'v'
      const models = tabModelsOf(side)
      renderSlotTabs(rail, models, {
        ...tabHandlersOf(side, models),
        activate: (id) => {
          const here = deps.slotOpen(side) && tabOf(side).id === id
          if (here) {
            deps.setDockOpen(side, false)
            return
          }
          deps.setDockOpen(side, true)
          activateSlotCardsTab(side, id)
        },
      })
    }
  }

  /**
   * tab 是卡片摆放：新建／切换／改名／关闭都不碰块内容，关掉只撤这一叠。
   * 切 tab 不抢焦点——光标不该落进刚换出来的卡里。
   */
  const saveTabState = (): void => {
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }
  function activateTab(side: 'left' | 'right', id: string): void {
    const slot = slotOf(side)
    if (!slot.tabs.some((t) => t.id === id)) return
    slot.activeTab = id
    saveTabState()
  }
  function createTab(side: 'left' | 'right'): void {
    const slot = slotOf(side)
    const id = `tab-${uuidv7Hex()}`
    const tab: DockTab = { id, title: '', cards: [], solo: null }
    slot.tabs.push(tab)
    slot.activeTab = id
    saveTabState()
  }
  function closeTab(side: 'left' | 'right', id: string): void {
    const slot = slotOf(side)
    if (slot.tabs.length <= 1) return
    const i = slot.tabs.findIndex((t) => t.id === id)
    if (i < 0) return
    const closing = slot.tabs[i]!
    for (const e of closing.cards) {
      dropWindowFold(side, id, e)
      dropCardFocus(side, id, e)
    }
    slot.tabs.splice(i, 1)
    if (slot.activeTab === id) slot.activeTab = slot.tabs[Math.min(i, slot.tabs.length - 1)]!.id
    saveTabState()
  }
  /** 开一张整面页签；两侧已经有同一样东西就亮出那一张，不开第二份 */
  function openFullPanel(side: 'left' | 'right', entry: DockEntry): void {
    const same = (e: DockEntry): boolean =>
      e.kind === entry.kind && (e.kind === 'derived' && entry.kind === 'derived' ? e.card === entry.card : dockKey(e) === dockKey(entry))
    let at = side
    let tab: DockTab | undefined
    for (const s of [side, side === 'left' ? 'right' : 'left'] as const) {
      tab = slotOf(s).tabs.find((x) => x.full && x.cards.some(same))
      if (!tab) continue
      at = s
      break
    }
    if (!tab) {
      tab = { id: `tab-${uuidv7Hex()}`, title: '', cards: [entry], solo: null, full: true }
      slotOf(at).tabs.push(tab)
    }
    clearSurface(at)
    slotOf(at).activeTab = tab.id
    deps.setDockOpen(at, true)
    saveTabState()
  }
  /** 把槽里的一张大卡单独放成一整面（折叠与常驻跟着这份摆放走） */
  function cardToFull(side: 'left' | 'right', key: string): void {
    const tab = tabOf(side)
    const found = findDock(tab.cards, key)
    const entry = found?.list[found.index]
    if (!found || !entry || !canFillTab(entry)) return
    clearSurface(side)
    found.list.splice(found.index, 1)
    if (tab.solo === key) tab.solo = null
    const full: DockTab = { id: `tab-${uuidv7Hex()}`, title: '', cards: [entry], solo: null, full: true }
    moveWindowFold(side, tab.id, side, full.id, entry)
    moveCardFocus(side, tab.id, side, full.id, entry)
    moveCardPin(side, tab.id, side, full.id, entry)
    slotOf(side).tabs.push(full)
    slotOf(side).activeTab = full.id
    saveTabState()
  }
  function renameTab(side: 'left' | 'right', id: string, title: string): void {
    const tab = slotOf(side).tabs.find((t) => t.id === id)
    if (!tab) return
    tab.title = title.trim()
    saveTabState()
  }
  function setTabIcon(side: 'left' | 'right', id: string, icon: string): void {
    const tab = slotOf(side).tabs.find((t) => t.id === id)
    if (!tab) return
    const next = icon.trim()
    if (next === '') delete tab.icon
    else tab.icon = next
    saveTabState()
  }
  function promptSlotTabRename(
    side: 'left' | 'right',
    id: string,
    anchor: HTMLElement,
    current: string,
    placeholder: string,
  ): void {
    openTabRenamePrompt(deps.layers, anchor, {
      value: current,
      placeholder,
      onSubmit: (title) => renameTab(side, id, title),
    })
  }
  /**
   * 侧槽页签的对象菜单：重命名与关闭。关闭只撤这一叠摆放，最后一张不可关
   * （模型 `closable` 决定，不画点了不动的行）；双击改名与拖排继续走同一批动作。
   */
  function openSlotTabMenu(side: 'left' | 'right', tab: SlotTabModel, anchor: HTMLElement): void {
    const rows: Row[] = []
    if (tab.renamable) rows.push({ id: 'tab/rename', label: t('ui.tabs.rename'), icon: 'lucide:pencil' })
    rows.push({ id: 'tab/icon', label: t('ui.dock.tabIcon'), icon: 'lucide:image' })
    if (tab.customIcon) rows.push({ id: 'tab/icon-auto', label: t('ui.dock.tabIconAuto'), icon: 'lucide:rotate-ccw' })
    if (tab.full) rows.push({ id: 'tab/cards', label: t('ui.dock.toCards'), icon: 'lucide:layers' })
    if (tab.closable) rows.push({ id: 'tab/close', label: t('ui.dock.tabClose'), icon: 'lucide:x' })
    deps.layers.openMenu({
      rows,
      anchor: anchor.getBoundingClientRect(),
      trigger: anchor,
      triggerKey: `dock-tab:${side}:${tab.id}`,
      width: MENU_WIDTHS.compact,
      searchable: false,
      onPick: (row) => {
        if (row.id === 'tab/rename') {
          const ordinal = slotOf(side).tabs.findIndex((t) => t.id === tab.id) + 1
          promptSlotTabRename(
            side,
            tab.id,
            anchor,
            tab.title,
            ordinal > 0 ? t('ui.dock.tabUntitledN', { n: String(ordinal) }) : t('ui.dock.tabUntitled'),
          )
        } else if (row.id === 'tab/icon') {
          deps.pickIcon(
            anchor.getBoundingClientRect(),
            tab.icon,
            (icon) => setTabIcon(side, tab.id, icon),
            anchor,
          )
        } else if (row.id === 'tab/icon-auto') {
          setTabIcon(side, tab.id, '')
        } else if (row.id === 'tab/cards') {
          const now = slotOf(side).tabs.find((x) => x.id === tab.id)
          if (now) delete now.full
          saveTabState()
        } else if (row.id === 'tab/close') {
          closeTab(side, tab.id)
        }
      },
    })
  }
  /** 拖动页签排序：同侧重排；从另一侧拖来则搬页签（源侧至少留一张） */
  function reorderTab(
    side: 'left' | 'right',
    sourceSideRaw: string,
    sourceTabId: string,
    targetTabId: string,
    place: 'before' | 'after',
  ): void {
    const sourceSide: 'left' | 'right' = sourceSideRaw === 'left' || sourceSideRaw === 'right' ? sourceSideRaw : side
    const slot = slotOf(side)
    if (sourceSide === side) {
      if (sourceTabId === targetTabId) return
      const i = slot.tabs.findIndex((t) => t.id === sourceTabId)
      if (i < 0) return
      const [tab] = slot.tabs.splice(i, 1)
      if (!tab) return
      const ti = slot.tabs.findIndex((t) => t.id === targetTabId)
      if (ti < 0) {
        slot.tabs.splice(i, 0, tab)
        return
      }
      slot.tabs.splice(place === 'before' ? ti : ti + 1, 0, tab)
      saveTabState()
      return
    }
    const srcSlot = slotOf(sourceSide)
    if (srcSlot.tabs.length <= 1) return
    const srcIndex = srcSlot.tabs.findIndex((t) => t.id === sourceTabId)
    if (srcIndex < 0) return
    if (!slot.tabs.some((t) => t.id === targetTabId)) return
    const [tab] = srcSlot.tabs.splice(srcIndex, 1)
    if (!tab) return
    if (srcSlot.activeTab === sourceTabId) {
      srcSlot.activeTab = srcSlot.tabs[Math.min(srcIndex, srcSlot.tabs.length - 1)]!.id
    }
    const ti = slot.tabs.findIndex((t) => t.id === targetTabId)
    const occupiedTabIds = new Set((['left', 'right'] as const).flatMap((candidateSide) => slotOf(candidateSide).tabs.map((candidate) => candidate.id)))
    const destinationTabId = uniqueDockTabId(tab.id, occupiedTabIds)
    const movedTab = destinationTabId === tab.id ? tab : { ...tab, id: destinationTabId }
    slot.tabs.splice(place === 'before' ? ti : ti + 1, 0, movedTab)
    moveDockTabCollapsedState(
      deps.prefs().dock.collapsedCards,
      tab.id,
      destinationTabId,
      tab.cards,
      (['left', 'right'] as const).flatMap((candidateSide) => slotOf(candidateSide).tabs),
    )
    for (const e of tab.cards) {
      moveWindowFold(sourceSide, tab.id, side, destinationTabId, e)
      moveCardFocus(sourceSide, tab.id, side, destinationTabId, e)
      moveCardPin(sourceSide, tab.id, side, destinationTabId, e)
    }
    slot.activeTab = destinationTabId
    saveTabState()
  }
  /** 拖到别的 tab：同侧＝复制一份摆放，跨侧＝搬家（唯一实例 key 随条目走） */
  function dropCardOnTab(side: 'left' | 'right', tabId: string, payload: string): void {
    const src = parseCardInstanceId(payload)
    if (!src) return
    const srcTab = slotOf(src.side).tabs.find((t) => t.id === src.tabId)
    const dstTab = slotOf(side).tabs.find((t) => t.id === tabId)
    if (!srcTab || !dstTab || dstTab.full || (src.side === side && src.tabId === tabId)) return
    const found = findDock(srcTab.cards, src.key)
    if (!found || findDock(dstTab.cards, src.key)) return
    const entry = found.list[found.index]!
    if (src.side !== side) {
      found.list.splice(found.index, 1)
      if (srcTab.solo === src.key) srcTab.solo = null
      moveWindowFold(src.side, src.tabId, side, tabId, entry)
      moveCardFocus(src.side, src.tabId, side, tabId, entry)
      moveCardPin(src.side, src.tabId, side, tabId, entry)
    } else {
      // 同侧复制到另一 tab：新摆放复制源摆放现有的折叠/常驻状态（之后各自独立）
      copyWindowFold(src.side, src.tabId, side, tabId, entry)
      copyCardFocus(src.side, src.tabId, side, tabId, entry)
      copyCardPin(src.side, src.tabId, side, tabId, entry)
    }
    dstTab.cards.push(entry)
    if (dstTab.solo !== null && dstTab.solo !== src.key) dstTab.solo = null
    clearSurface(side)
    slotOf(side).activeTab = tabId
    saveTabState()
  }

  /* ------------------------------------------------------------ 面板菜单 / 空态启动器 */

  const launchers = new Map<'left' | 'right', DockLauncher>()

  /** 槽当前的系统面（如助手）：与底态 tabs 摆放正交，占满整个槽、页签条让位、不进页签条 */
  const surfaceOf = (side: 'left' | 'right'): DockEntry | null => {
    const entry = slotOf(side).surface
    return isSurfaceEntry(entry) ? entry! : null
  }
  const isAssistantSurface = (entry: DockEntry | null): boolean =>
    entry?.kind === 'utility' && entry.face === 'assistant'
  /** 切回卡片面：清掉系统面（不关槽）；返回是否真的清掉了一层系统面 */
  function clearSurface(side: 'left' | 'right'): boolean {
    if (slotOf(side).surface === undefined) return false
    delete slotOf(side).surface
    surfaceOpenedSlot[side] = false
    return true
  }
  /** 系统面打开时顺带把原本关着的槽打开：记下这一笔，收起时收回 */
  const surfaceOpenedSlot: Record<'left' | 'right', boolean> = { left: false, right: false }
  /** 助手系统面此刻在右槽里激活且右槽可见 */
  const assistantDockActive = (): boolean =>
    isAssistantSurface(surfaceOf('right')) && deps.slotOpen('right')
  /** 显示助手系统面：占满整个右槽（页签条让位），底态页签摆放原样保留 */
  function openAssistantDock(): void {
    const slot = slotOf('right')
    const already = isAssistantSurface(surfaceOf('right'))
    if (already && deps.slotOpen('right')) return
    if (!already) slot.surface = { kind: 'utility', face: 'assistant' }
    if (!deps.slotOpen('right')) surfaceOpenedSlot.right = true
    else surfaceOpenedSlot.right = false
    if (!deps.slotOpen('right')) deps.setDockOpen('right', true)
    renderDocks()
  }
  /** 收起助手系统面：回到槽的卡片面；若槽是为它才打开的，一并收回 */
  function closeAssistantDock(): void {
    const slot = slotOf('right')
    if (!isAssistantSurface(surfaceOf('right'))) return
    const reopenWasClosed = surfaceOpenedSlot.right
    surfaceOpenedSlot.right = false
    if (reopenWasClosed) deps.setDockOpen('right', false)
    else {
      delete slot.surface
      renderDocks()
    }
  }

  /**
   * 关槽时系统面跟着槽一起滑出去：等停稳再撤，不然滑走那一刻露出来的是原来的卡片。
   * 没在动（启动、减动效）就当场撤；滑到一半又被打开了就留着这面不撤。
   */
  function clearDockSurfaceAfterSlide(side: 'left' | 'right'): boolean {
    const entry = slotOf(side).surface
    if (entry === undefined) return false
    whenDockStill(() => {
      if (slotOf(side).surface !== entry || deps.slotOpen(side)) return
      delete slotOf(side).surface
      surfaceOpenedSlot[side] = false
      renderDocks()
    })
    return true
  }

  function panelItems(): DockPanelItem[] {
    return dockPanelItems({
      assistantAvailable: deps.assistantAvailable?.() ?? false,
      assistantActive: assistantDockActive(),
      hasBlocks: deps.kb.roots().length > 0,
    })
  }

  function panelViewRows(): Array<DockLauncherItem & { disabled: boolean }> {
    return panelItems().map((item) => {
      const reason = item.disabledReason ? t(item.disabledReason) : ''
      return {
        id: item.id,
        label: t(item.label),
        icon: item.icon,
        ...(reason !== '' ? { hint: reason } : item.hint ? { hint: t(item.hint) } : {}),
        disabled: reason !== '',
      }
    })
  }

  /**
   * 添加面板/空态启动器的唯一执行路由：每项都落到已有的入口
   * （addUtility/addDerived/addShortcut/系统面/新建空白页签），不造第二套写路径。
   */
  function runPanelChoice(side: 'left' | 'right', id: DockPanelId): void {
    if (id === 'assistant') {
      openAssistantDock()
      return
    }
    switch (id) {
      case 'longlib':
        openFullPanel(side, { kind: 'derived', card: 'longlib' })
        return
      case 'search':
        addUtility(side, 'search')
        return
      case 'cards':
        addUtility(side, 'cards')
        return
      case 'belongs':
      case 'library':
      case 'calendar':
      case 'trash':
        addDerived(side, id)
        return
      case 'shortcut':
        deps.pickBlock((blockId) => {
          addShortcut(side, blockId)
        })
        return
      case 'blank-tab':
        createTab(side)
        return
    }
  }

  function openAddPanelMenu(side: 'left' | 'right', trigger: HTMLElement): void {
    const rows: Row[] = panelViewRows().map((item) => ({
      id: item.id,
      label: item.label,
      icon: item.icon,
      ...(item.hint ? { hint: item.hint } : {}),
      ...(item.disabled ? { disabled: true } : {}),
    }))
    deps.layers.openMenu({
      rows,
      anchor: trigger.isConnected ? trigger.getBoundingClientRect() : null,
      trigger,
      title: t('ui.dock.addPanel'),
      width: MENU_WIDTHS.compact,
      searchable: false,
      onPick: (row) => runPanelChoice(side, row.id as DockPanelId),
    })
  }

  function launcherFor(side: 'left' | 'right'): DockLauncher {
    const launcher = new DockLauncher()
    launchers.set(side, launcher)
    return launcher
  }

  function syncLauncher(side: 'left' | 'right'): DockLauncher {
    const launcher = launchers.get(side) ?? launcherFor(side)
    launcher.sync(panelViewRows(), (id) => runPanelChoice(side, id as DockPanelId))
    return launcher
  }

  /** 单卡页签图标：块用身份页签图标，命令/快捷卡用入口图标（与卡身/小卡同一份投影） */
  function cardTabIcon(entry: DockEntry): string | undefined {
    if (entry.kind === 'block') {
      const block = kb.get(entry.block)
      return block ? tabIconOf(block, { find: id => kb.get(id) }) : undefined
    }
    if (entry.kind === 'cmd' || entry.kind === 'shortcut') return entryView(entry, viewDeps).icon
    return undefined
  }

  /** 整面页签没起过名时叫什么：它装的那一样东西自己的名字 */
  function panelTitle(entry: DockEntry): string {
    if (entry.kind === 'derived') return t(DERIVED_CARDS.find((d) => d.id === entry.card)!.label)
    if (entry.kind === 'utility') return t(UTILITY_FACES.find((d) => d.id === entry.face)!.label)
    if (entry.kind === 'plugin') return deps.plugins()?.panels().find((p) => p.plugin === entry.plugin && p.panel === entry.panel)?.title ?? ''
    if (entry.kind === 'block') return windowTitle(entry.block)
    return ''
  }

  /** 页签激活：点任意页签都从系统面回到卡片面，再切到那一张 */
  function activateSlotCardsTab(side: 'left' | 'right', id: string): void {
    if (!slotOf(side).tabs.some((t) => t.id === id)) return
    clearSurface(side)
    activateTab(side, id)
  }

  const tabModelsOf = (side: 'left' | 'right'): SlotTabModel[] =>
    slotTabsModel(
      slotOf(side).tabs,
      slotOf(side).activeTab,
      cardTabIcon,
      panelTitle,
    )

  /** 横排与窄条共用的一组页签动作 */
  function tabHandlersOf(side: 'left' | 'right', tabModels: readonly SlotTabModel[]): SlotTabsHandlers {
    return {
      activate: (id) => activateSlotCardsTab(side, id),
      create: (trigger) => openAddPanelMenu(side, trigger),
      rename: (id, anchor, current, placeholder) => promptSlotTabRename(side, id, anchor, current, placeholder),
      openMenu: (id, anchor) => {
        const tab = tabModels.find((t) => t.id === id)
        if (tab) openSlotTabMenu(side, tab, anchor)
      },
      dropCard: (id, payload) => dropCardOnTab(side, id, payload),
      reorderTab: (sourceSide, sourceTabId, targetTabId, place) =>
        reorderTab(side, sourceSide, sourceTabId, targetTabId, place),
    }
  }

  function renderSlot(side: 'left' | 'right', slot: DockSlotEls): void {
    const activeTab = tabOf(side)
    const cards = activeTab.cards
    const surface = surfaceOf(side)
    // 窗口实例按「tab + 块」建：同块出现在不同 tab 时各自独立，同 tab 内顺序与键保持稳定
    const instances: { key: string; blockId: string; tabId: string }[] = []
    for (const tab of slotOf(side).tabs) {
      for (const entry of tab.cards) {
        if (entry.kind !== 'block') continue
        instances.push({ key: windowInstanceKey(tab.id, entry.block), blockId: entry.block, tabId: tab.id })
      }
    }
    const winCards = windows ? windows[side].sync(instances) : new Map<string, HTMLElement>()
    const entries: DockCardEntry[] = []
    if (surface) {
      const el = faceCard(side, activeTab.id, surface as Extract<DockEntry, { kind: 'utility' }>)
      if (el) entries.push({ id: dockKey(surface), el, size: 'large' })
    } else {
      for (const card of cards) {
        // 种类由 `kind` 说，不由字符串形状猜：改 id 生成方案也不会让某种卡整片消失
        const key = dockKey(card)
        if (card.kind === 'cmd') {
          entries.push({ id: key, el: actionTile(side, card), size: 'small' })
          continue
        }
        if (card.kind === 'shortcut') {
          // 目标块被删也照画这一格：位置稳定优先于可用性过滤（置灰由 tile 自己说）
          entries.push({ id: key, el: shortcutTile(side, card.block), size: 'small' })
          continue
        }
        if (card.kind === 'derived') {
          entries.push({ ...derivedCard(side, activeTab.id, card), size: 'large' })
          continue
        }
        if (card.kind === 'utility') {
          // 工具面住进槽：与反链卡同型的持久卡（里面有输入框/编辑器）；渲染穷举在 faceCard 里
          const el = faceCard(side, activeTab.id, card)
          if (el) entries.push({ id: key, el, size: 'large' })
          continue
        }
        if (card.kind === 'plugin') {
          const view = deps.plugins()?.panel(card.plugin, card.panel, viewKey(side, activeTab.id, key))
          if (!view) continue
          const close = { title: t('ui.dock.closeCard'), onClick: () => closeCard(side, key) }
          entries.push({ id: key, el: shellFor(side, key, { id: key, title: view.title, body: view.body, close }), size: 'large' })
          continue
        }
        if (card.kind === 'tray') {
          // 空盘不画（写出已解散；旧字节里读来的空盘在这里不露面，等第一次写把它带走）
          if (card.cards.length === 0) continue
          entries.push(trayCard(side, card))
          continue
        }
        const el = winCards.get(windowInstanceKey(activeTab.id, card.block))
        if (el) entries.push({ id: key, el, size: 'large' })
      }
    }
    const tabModels = tabModelsOf(side)
    slot.tabsEl.dataset.dockSide = side
    renderSlotTabs(slot.tabsEl, tabModels, tabHandlersOf(side, tabModels))
    if (surface) slot.root.dataset.surface = '1'
    else delete slot.root.dataset.surface
    if (activeTab.full && !surface) slot.root.dataset.full = '1'
    else delete slot.root.dataset.full
    const fullKey = side === 'left' ? 'dockFullLeft' : 'dockFullRight'
    if ((activeTab.full || surface !== null) && deps.slotOpen(side)) document.body.dataset[fullKey] = '1'
    else delete document.body.dataset[fullKey]
    const launcher = syncLauncher(side)
    renderDockStack(slot.stack, entries, launcher.el, soloOf(side))
    syncTileCols(slot.stack)
    syncTrayBands(slot.stack)
  }

  /**
   * 收纳盘＝**一张卡，body 换成小卡排**：不新增外壳、不新增第二种排版。
   *
   * 卡头 `[chevron] 名字 [n] [单卡] [✕]`，三颗按钮与普通卡同列（A24 继续成立）；
   * 未命名的盘，名字位显示「n 张小卡」。✕ 的语义是**解散**——只摘把手，
   * 小卡留在原位（关容器不许带走成员），所以 close 给的是 `dissolveTray`。
   * 盘的收起复用 `collapsedCards`（键是 `tray:<id>`）与 `isCardCollapsed` 唯一判据，
   * 不新增收起表。
   *
   * 卡壳走 `shellFor`（与派生卡同一份缓存）：盘的成员／名字每重画都在变，但头部只认
   * 身份与收起态——每重画重建壳，就会让按钮和标题重新从透明淡入一次（点盘里的小卡
   * 会让整槽重画一次，用户看到的就是「点一下，盘头闪一下」）。
   *
   * **小卡排也是就地 diff、不整片重建**（理由同壳）：把已挂着的节点先摘下来、再挂进一只
   * 新的 band，中间的样式重算就是一次「不再 hover ⇒ 悬停底色掉回白底」，再挂上又淡一遍
   * ——小卡那一格照样闪（实测：壳不换了它还是闪，只是闪的是格不是头）。
   */
  function trayCard(side: 'left' | 'right', tray: Extract<DockEntry, { kind: 'tray' }>): DockCardEntry {
    const key = dockKey(tray)
    // 壳已存在就接着用它的 band：节点始终在文档里，悬停态与进行中的过渡才不会被抖断
    const el = cardShells.get(instanceOf(side, key))
    const band =
      el?.querySelector<HTMLElement>(':scope > .dock-card-body > .dock-tray-body') ??
      (() => {
        const created = document.createElement('div')
        created.className = 'dock-tray-body'
        return created
      })()
    // 成员复用同一对小卡产地：点击／右键／移出／拖拽的所有行为白拿——
    // 移出走 `closeCard`（findDock 找得到盘内的它），拖拽载荷就是它自己的 key
    const members: HTMLElement[] = []
    for (const member of tray.cards) {
      if (member.kind === 'cmd') members.push(actionTile(side, member))
      else if (member.kind === 'shortcut') members.push(shortcutTile(side, member.block))
    }
    // 就地重排：同序时一个节点都不动；顺序变了只搬；多了退、少了去（对账原语）
    syncChildren(band, members)

    const named = tray.title !== undefined && tray.title !== ''
    const shell = shellFor(side, key, {
      id: key,
      title: named ? tray.title! : t('ui.dock.trayCount', { count: tray.cards.length }),
      ...(named ? { count: String(tray.cards.length) } : {}),
      body: band,
      close: { title: t('ui.dock.trayDissolve'), onClick: () => dissolveTray(side, key) },
      /**
       * 未命名的盘静置**闭嘴**：展开时成员就摆在 body 里，「n 张小卡」报的是
       * 看得见的信息——按「静置文字只报正文看不出的上下文」的判据只剩 grip。
       * 盘名是用户起给这一组的、body 里没有的字 ⇒ 命名的盘静置留守。
       * 收起后成员看不见了 ⇒ 收起态全键与标题常驻（壳的统一规则，见 §7）。
       */
      ...(named ? {} : { quietHead: true }),
    })
    bindTrayDrops(side, tray.id, shell)
    return { id: key, el: shell, size: 'large' }
  }

  /** 盘的 body 也是同一条网格流：列数同一份函数，只是换成盘的内容盒来算（A18 的新口径） */
  function syncTrayBands(stack: HTMLElement): void {
    for (const band of stack.querySelectorAll<HTMLElement>(':scope .dock-tray-body')) syncTileCols(band)
  }

  /**
   * 一张**工具面卡**的身体。目录（`UTILITY_FACES`）加一个 id、这里没接 ⇒ 编译期红
   * （与派生卡的 `derivedCard` 同一条穷举纪律）。
   */
  function faceCard(side: 'left' | 'right', tabId: string, entry: Extract<DockEntry, { kind: 'utility' }>): HTMLElement | null {
    const key = dockKey(entry)
    switch (entry.face) {
      case 'search':
        return ensureSearch(side, tabId, key).sync()
      case 'cards':
        return shellFor(side, key, {
          id: key,
          title: t('ui.card.title'),
          body: deps.deckCard(viewKey(side, tabId, key)),
          close: { title: t('ui.dock.closeCard'), onClick: () => closeCard(side, key) },
        })
      case 'settings':
        // 设置不进槽：没有「钉着看设置」的场景，它只住中心（画廊也不给添加行）
        return null
      case 'assistant': {
        // 助手是槽的系统面：宿主节点由槽给，会话视图挂进来（同一会话的右槽视图）
        if (!deps.mountAssistantDock) return null
        const id = `${side}:${entry.face}`
        let host = surfaceHosts.get(id)
        if (!host) {
          host = document.createElement('div')
          host.className = 'dock-surface-host'
          surfaceHosts.set(id, host)
        }
        deps.mountAssistantDock(host)
        return host
      }
    }
  }

  /**
   * 小卡那一行分几列 ＝ **min(这一行放得下几列, 实际有几张小卡)** —— 每行都铺满：
   * 一张占满整行、两张两格铺满、超过容量换行（末行按同样的格宽留白）。
   * 2026-11-11 拍板：张数少于容量时**铺满优先**——孤张占满整行是想要的观感
   * （「留一条缝」曾更早被否）；曾试验的格宽上限因此被否。
   *
   * 为什么必须由这一层算（CSS 两条路都不对）：
   *   · `repeat(auto-fill, …)` 的列数只看可用宽度 ⇒ 张数少于列数时末尾多出一条空轨，
   *     小卡排到 4/5 处就停、右边留一条缝（槽 270px：5 列 4 张，右缘差 53px）；
   *   · `flex: 1` 均分不知道换行 ⇒ 末行换行行为不可控、且无「铺满」可言。
   *
   * **0 张也要写**：栈里还住着跨列大卡，轨道数不能退回 CSS 兜底（remove 让兜底接管
   * 曾把 4 条轨道的下限之和 194px 顶过 168 的槽宽，每张大卡被裁掉 14px——实测）。
   * min(容量, 0) 经 Math.max(1, …) 收敛到 1，按构造不会超容器。
   */
  function syncTileCols(stack: HTMLElement): void {
    /*
     * 滚动条沟宽先写进 `--dock-sb`：栈的右内边距按 `gap - 沟宽` 收缩，
     * 让卡区离槽沿左右同宽（沟画在内容盒之外，不扣就要多出那一档）。
     * 边框盒与内容盒之差＝边框＋沟；栈没有边框，量到的就是沟宽（overlay 平台为 0）。
     * 先写它再读 `clientWidth`：下一帧的 padding 已经把它抵消回来。
     */
    const sb = `${Math.max(0, stack.offsetWidth - stack.clientWidth)}px`
    if (stack.style.getPropertyValue('--dock-sb') !== sb) stack.style.setProperty('--dock-sb', sb)
    const tiles = stack.querySelectorAll(':scope > .dock-tile').length
    const cs = getComputedStyle(stack)
    const inner = stack.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    const gap = parseFloat(cs.columnGap) || 0
    const min = parseFloat(cs.getPropertyValue('--ui-tile-min')) || 44
    const capacity = Math.max(1, Math.floor((inner + gap) / (min + gap)))
    const next = String(Math.max(1, Math.min(capacity, tiles)))
    // 只在真的变了时才写：ResizeObserver 会观察到「行数变化 ⇒ 高度变化」，别自激
    if (stack.style.getPropertyValue('--dock-tile-cols') !== next) stack.style.setProperty('--dock-tile-cols', next)
  }

  /**
   * 槽宽变了（拖手柄／窗口缩放／开合对侧）⇒ 一行能放几列也变了。
   *
   * 观察的是**槽自己的宽度**而不是 window：压缩区间里侧槽锁在下限、拖手柄只改这一列，
   * window 的 resize 监听在这些情况下要么不触发、要么要先自己算一遍谁变了。
   */
  let tileColsBound = false
  function ensureTileCols(): void {
    if (tileColsBound) return
    const { left, right } = deps.getSlots()
    if (!left?.stack || !right?.stack) return
    tileColsBound = true
    const ro = new ResizeObserver(() => {
      syncTileCols(left.stack)
      syncTrayBands(left.stack)
      syncTileCols(right.stack)
      syncTrayBands(right.stack)
    })
    ro.observe(left.stack)
    ro.observe(right.stack)
  }

  /**
   * 小卡：一条命令 → 44px 动作格。
   *
   * 命令不可用（产品构建裁掉、插件卸载）时**保留位置**，画成占位格：
   * 从 cards 里删掉会让整排 reflow，用户会以为自己的布局丢了。
   *
   * 修饰键跟随块打开的同一套落点语言（`openActionOf`）：普通＝原样调用；
   * Shift/⌘＝把落点作为 `place` 参数随调用传出去——命令认不认是它自己的事
   * （搜索认：Shift＝搜索卡住进右槽、⌘＝中心 tab）；不认 `place` 的命令照旧。
   */
  function actionTile(side: 'left' | 'right', entry: Extract<DockEntry, { kind: 'cmd' }>): HTMLElement {
    const id = dockKey(entry)
    const view = entryView(entry, viewDeps)
    const tile: DockTile = {
      id,
      title: view.title,
      icon: view.icon,
      ...(view.glyph ? { glyph: view.glyph } : {}),
      missing: view.missing,
      disabled: view.disabled,
      close: { title: t('ui.dock.removeTile'), onClick: () => removeTile(side, entry) },
      onClick: (e) => {
        if (view.missing || view.disabled) return
        const place: OpenAction = openActionOf(e)
        void deps.getRegistry().invoke(entry.command, {
          ...(entry.args ?? {}),
          ...(place === 'center' ? {} : { place }),
          ...anchorArg(entry.command, e.currentTarget instanceof HTMLElement ? e.currentTarget : null),
        }, 'tile')
      },
      // 命令小卡的右键只给「收进新收纳盘」——已在盘里的成员没有第二个盘可进；
      // 移出仍是 ✕（hover 常驻的那颗），不给菜单留第二份
      ...(findDock(cardsOf(side), id)
        ? { onMenu: (anchor: DOMRect, trigger?: HTMLElement) => deps.showTileMenu(side, id, anchor, trigger) }
        : {}),
      onDragStart: (e) => setDragCard(e.dataTransfer, instanceOf(side, id)),
    }
    return tileFor(side, tile)
  }

  /**
   * 快捷小卡：指向一个块的常驻入口。
   *
   * 与命令小卡共用 44px 壳与同一排网格，但点击语义不同：命令小卡是「调用一条命令」，
   * 快捷小卡是「打开一个块」，所以走 `App.openBlock` 唯一那条路由——
   * Shift＝右槽开窗、⌘＝新 tab、⌥＝属性抽屉、无修饰＝中心，修饰键口径不用重写一遍。
   *
   * 名字每次重画现算：块改标题这颗卡跟着变，删了就置灰但不挪位置。
   * 不存名字快照，也就没有「名字与目标块对不上」那一种坏状态。
   */
  function shortcutTile(side: 'left' | 'right', blockId: string): HTMLElement {
    const id = dockKey({ kind: 'shortcut', block: blockId })
    const view = entryView({ kind: 'shortcut', block: blockId }, viewDeps)
    const target = kb.get(blockId)
    const tile: DockTile = {
      id,
      title: view.title,
      icon: view.icon,
      ...(view.glyph ? { glyph: view.glyph } : {}),
      missing: view.missing,
      close: { title: t('ui.dock.removeShortcut'), onClick: () => removeShortcut(side, blockId) },
      onClick: (e) => {
        if (!target) {
          deps.toast(t('ui.dock.shortcutDangling'), 'warn')
          return
        }
        deps.openBlock(blockId, openActionOf(e))
      },
      onMenu: (anchor, trigger) => deps.showShortcutMenu(side, blockId, anchor, trigger),
      onDragStart: (e) => setDragCard(e.dataTransfer, instanceOf(side, id)),
    }
    return tileFor(side, tile)
  }

  /** 只改 `cards`：这一槽（含盘里）已有这一颗就不再加；返回这次是否真的新增 */
  function insertShortcut(side: 'left' | 'right', blockId: string): boolean {
    const cards = cardTabOf(side).cards
    const entry: DockEntry = { kind: 'shortcut', block: blockId }
    const key = dockKey(entry)
    // 「按 key 找条目」只有一份：盘里已经有了也不再放第二颗（同一槽内 key 唯一）
    if (findDock(cards, key)) return false
    // 小卡聚成一排：命令小卡与快捷小卡同属这一排，新的一颗接在最后一张**顶层**小卡之后
    const lastTile = cards.reduce((at, card, i) => (card.kind === 'cmd' || card.kind === 'shortcut' ? i : at), -1)
    cards.splice(lastTile + 1, 0, entry)
    return true
  }

  /**
   * 确保这一槽有一颗指向该块的快捷卡（已存在就只滚到它，不产生第二颗）。
   * 目标块不在库里就不加：一个指向空处的入口没有意义。
   */
  function addShortcut(side: 'left' | 'right', blockId: string): boolean {
    if (!kb.get(blockId)) return false
    const key = dockKey({ kind: 'shortcut', block: blockId })
    insertShortcut(side, blockId)
    if (!deps.slotOpen(side)) {
      deps.prefs().dock[side].open = true
      deps.noteSlotChanged(side)
      deps.applyChrome()
    }
    renderDocks()
    reveal(side, key)
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
    return true
  }

  /** 移出快捷卡：只摘这一次露面，块本身一个字节不动 */
  function removeShortcut(side: 'left' | 'right', blockId: string): void {
    closeCard(side, dockKey({ kind: 'shortcut', block: blockId }))
  }

  /** 换目标：位置与顺序不变，只把这一格指向另一块（盘里的快捷卡同样换得到） */
  function retargetShortcut(side: 'left' | 'right', from: string, to: string): boolean {
    if (!kb.get(to)) return false
    const cards = cardsOf(side)
    const found = findDock(cards, dockKey({ kind: 'shortcut', block: from }))
    if (!found) return false
    const key = dockKey({ kind: 'shortcut', block: to })
    if (findDock(cards, key)) return false
    found.list[found.index] = { kind: 'shortcut', block: to }
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
    return true
  }

  /**
   * 收成快捷：关掉这一槽的那张窗口卡，并在**同槽**留一颗指向同一块的快捷。
   *
   * 单向动作，没有对称的「小卡转大卡」：快捷卡留着只占 44px，删掉它是净亏；
   * 想摊开看用 Shift+点（或菜单里的「在侧槽展开」）加开一张窗口即可。
   * 摘窗口与加快捷在**一次写**里做完，只重画一次。
   */
  function collapseToShortcut(side: 'left' | 'right', blockId: string): boolean {
    const dock = deps.prefs().dock
    const winKey = dockKey({ kind: 'block', block: blockId })
    const tab = tabOf(side)
    const at = tab.cards.findIndex((e) => dockKey(e) === winKey)
    if (at < 0) return false
    const entry = tab.cards[at]!
    tab.cards.splice(at, 1)
    if (tab.solo === winKey) tab.solo = null
    delete dock.pinnedCards[windowPinKey(side, tab.id, entry)]
    delete dock.collapsedCards[cardStateKey(tab.id, entry)]
    dropWindowFold(side, tab.id, entry)
    dropCardFocus(side, tab.id, entry)
    /**
     * 「这块已经有快捷了吗」问的是**两侧**（含盘里的）：另一侧留着一颗时，
     * 收成不该顺手再造第二颗。左右各放一颗仍然允许，但那是用户主动加的，
     * 不是一次「收成」的副产物。
     */
    const shortcutKey = dockKey({ kind: 'shortcut', block: blockId })
    const hasAnyShortcut = (['left', 'right'] as const).some((s) => slotOf(s).tabs.some((t) => findDock(t.cards, shortcutKey) !== null))
    if (!hasAnyShortcut) insertShortcut(side, blockId)
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
    return true
  }

  /**
   * 「在侧槽展开」：只**加回**一张窗口卡，快捷卡留在原地。
   *
   * 这不是「转回去」——收成之后的状态是「只有快捷」，展开之后是「两者都有」，
   * 不回到「只有窗口」，所以两条露面各自生灭，没有状态要搬。
   */
  function restoreWindow(side: 'left' | 'right', blockId: string): void {
    openWindow(side, blockId, 'view')
  }

  /** 移出小卡：只动 cards，不碰命令本身（盘里的同样走这一条） */
  function removeTile(side: 'left' | 'right', entry: Extract<DockEntry, { kind: 'cmd' }>): void {
    closeCard(side, dockKey(entry))
  }

  /**
   * 派生卡也能关：**关掉只是从 `cards` 里摘掉这一个露面**，模型一个字节都不动。
   *
   * 早先它没有 ✕，理由是「关掉就没有再加回来的入口，是单向陷阱」——那个理由在
   * 「添加组件」画廊能列派生卡（`addDerived`）之后就不成立了。回程既然存在，
   * 就该给去程；否则「我不想看归属树」只能靠拖走或换个槽，而那是另一件事。
   */
  function derivedCard(side: 'left' | 'right', tabId: string, entry: Extract<DockEntry, { kind: 'derived' }>): DockCardEntry {
    const card = entry.card
    const key = dockKey(entry)
    const close = { title: t('ui.dock.closeCard'), onClick: () => closeCard(side, key) }
    // 卡的 id／状态键／关闭目标都取该实例的 `dockKey`，不从 spec 再读一遍：
    // 三处各读一个字段，一旦某个 spec 的 id 与目录不一致，就是「点 × 关错卡」。
    const finish = (spec: DockCard): DockCardEntry => ({
      id: key,
      el: shellFor(side, key, { ...spec, id: key, close }),
    })
    // 穷举：`DERIVED_CARDS` 加一张、这里没接 ⇒ 编译期红（早先是三元链，漏了只是「点了没反应」）
    switch (card) {
      case 'longlib':
        return finish(ensureLibraryTree(side, tabId, key).sync())
      case 'library':
        return { id: key, el: ensureLibrary(side, tabId, key).sync() }
      case 'belongs':
        return finish(ensureBelongs(side, tabId, key).card(belongsFaceVisible(side, tabId, key)))
      case 'trash':
        return finish(ensureTrash(side, tabId, key).sync())
      case 'calendar':
        return finish(ensureCalendar(side, tabId, key).sync())
    }
  }

  /* ------------------------------------------------------------ 卡片拖拽 */

  let dropsBound = false
  function ensureCardDrops(): void {
    if (dropsBound) return
    const { left, right } = deps.getSlots()
    if (!left?.stack || !right?.stack) return
    dropsBound = true
    for (const side of ['left', 'right'] as const) {
      const slot = deps.getSlots()[side]
      /**
       * 落点是嵌套的（槽根 → 卡片堆栈 → 卡片正文区），内层亮起时外层不会自己收：
       * `dragleave` 的「还在自己容器里就不算离开」判定会把外层的高亮留在原地，
       * 于是「卡片指示线」和「正文三区线」会同时亮。捕获期统一清一次，
       * 谁在内层谁重画——三份高亮因此互斥。
       *
       * ⚠️ 必须先于下面的落点绑定注册：事件落在槽根自己时，目标阶段按注册顺序跑，
       *    后清会把绑定刚标上的高亮擦掉。
       */
      slot.root.addEventListener('dragover', () => clearCardDropMarks(), true)
      bindCardStack(slot.stack, side)
      bindPinDrop(slot, side)
      bindSlotMenu(slot, side)
    }
    // 拖进来＝钉住（pin 缺省常驻）；Shift+点／命令打开＝看一眼（不 pin，重启即清）
    bindWindowDrop(
      left.root,
      (id) => deps.kb.get(id) !== undefined,
      (id) => openWindow('left', id, 'drop'),
      () => markPinDefault('left', left.stack),
      clearCardDropMarks,
    )
    bindWindowDrop(
      right.root,
      (id) => deps.kb.get(id) !== undefined,
      (id) => openWindow('right', id, 'drop'),
      () => markPinDefault('right', right.stack),
      clearCardDropMarks,
    )
  }

  function markPinDefault(side: 'left' | 'right', stack: HTMLElement): void {
    const cards = cardsOf(side)
    const index = pinSlotInsertIndex(cards, null)
    const neighbor = index > 0 ? cards[index - 1] : cards[index]
    if (!neighbor) {
      stack.dataset.dropEnd = '1'
      return
    }
    const el = stack.querySelector<HTMLElement>(`:scope > [data-card-id="${CSS.escape(dockKey(neighbor))}"]`)
    if (!el) {
      stack.dataset.dropEnd = '1'
      return
    }
    el.dataset[index > 0 ? 'dropAfter' : 'dropBefore'] = '1'
  }

  function markPinOnStack(stack: HTMLElement, side: 'left' | 'right', e: DragEvent): void {
    clearCardDropMarks()
    const at = cardDrop(e, stack)
    if (at.targetId) {
      const el = stack.querySelector<HTMLElement>(`:scope > [data-card-id="${CSS.escape(at.targetId)}"]`)
      if (el) {
        el.dataset[at.place === 'before' ? 'dropBefore' : 'dropAfter'] = '1'
        return
      }
    }
    markPinDefault(side, stack)
  }

  function bindPinDrop(slot: DockSlotEls, side: 'left' | 'right'): void {
    const rejection = (id: string): string => {
      const loc = locateBarEntry(barLists(), id)
      if (!loc || !isBarEntry(loc.list[loc.index]!)) return ''
      if (planPinToSlot(barLists(), tabOf(side).cards, id).kind === 'duplicate') return t('ui.pin.alreadyInSlot')
      return ''
    }
    const accept = (id: string): boolean => rejection(id) === ''
    const hint = (): string => t(side === 'left' ? 'ui.pin.moveLeft' : 'ui.pin.moveRight')
    const rejectHint = rejection
    const onRejectDrop = (id: string): void => {
      const why = rejection(id)
      if (why !== '') deps.toast(why, 'info')
    }
    bindDropTarget(slot.stack, {
      kind: 'pin',
      effect: 'move',
      targetId: () => null,
      accept,
      hint,
      rejectHint,
      onRejectDrop,
      mark: (_id, e) => markPinOnStack(slot.stack, side, e),
      unmark: clearCardDropMarks,
      onDrop: (id, _target, e) => {
        const at = cardDrop(e, slot.stack)
        clearCardDropMarks()
        deps.layers.closePopover()
        moveBarEntryToSlot(id, side, at)
      },
    })
    bindDropTarget(slot.root, {
      kind: 'pin',
      effect: 'move',
      targetId: () => null,
      accept,
      hint,
      rejectHint,
      onRejectDrop,
      mark: () => markPinDefault(side, slot.stack),
      unmark: clearCardDropMarks,
      onDrop: (id) => {
        clearCardDropMarks()
        deps.layers.closePopover()
        moveBarEntryToSlot(id, side, null)
      },
    })
  }

  /**
   * 盘的三个落点：
   *   · 盘头 ＝ 收进去（追加到盘末；收起态 body 不在，落点自然只剩盘头）；
   *   · 盘内格前后 ＝ 盘内排序（与裸排同一份 cardDrop、同一条规则）；
   *   · 槽里两张卡之间 ＝ 移出来（走槽 stack 既有的落点，见 `bindCardStack`）。
   * 盘只收叶子：窗口类条目在 accept 处就拒掉（它们上提是**读路径**的兜底，不是通路）。
   *
   * 卡壳与盘内 band 都是**复用**的（见 `shellFor`）⇒ 两处落点各只绑一次
   * （闭包只认 side／trayId，随壳的 key 固定）。重画一次绑一次的话，一次松手会落 N 遍。
   */
  function bindTrayDrops(side: 'left' | 'right', trayId: string, cardEl: HTMLElement): void {
    const trayKey = dockKey({ kind: 'tray', id: trayId, cards: [] })
    const head = cardEl.querySelector<HTMLElement>(':scope > .dock-card-head')
    const band = cardEl.querySelector<HTMLElement>(':scope > .dock-card-body > .dock-tray-body')
    if (!head || !band) return
    const leafDrag = (payload: string): boolean => {
      const src = findCardSource(payload)
      if (!src) return false
      const tab = slotOf(src.side).tabs.find((t) => t.id === src.tabId)
      const found = tab ? findDock(tab.cards, src.key) : null
      const entry = found ? found.list[found.index]! : null
      return entry !== null && isLeafEntry(entry)
    }
    if (head.dataset.dropBound !== '1') {
      head.dataset.dropBound = '1'
      bindDropTarget(head, {
        kind: 'card',
        effect: 'move',
        targetId: () => trayKey,
        accept: (id) => leafDrag(id),
        hint: () => t('ui.dock.trayDropIn'),
        mark: () => {
          head.dataset.dropInto = '1'
        },
        unmark: clearCardDropMarks,
        onDrop: (id) => {
          const src = findCardSource(id)
          if (src) moveCard(src, side, { targetId: null, place: 'end' }, trayId)
        },
      })
    }
    if (band.dataset.dropBound === '1') return
    band.dataset.dropBound = '1'
    bindDropTarget(band, {
      kind: 'card',
      effect: 'move',
      targetId: () => trayKey,
      accept: (id) => leafDrag(id),
      hint: () => t('ui.dnd.moveCard'),
      mark: (id, e) => markCardAt(band, parseCardInstanceId(id)?.key ?? id, e),
      unmark: clearCardDropMarks,
      onDrop: (id, _target, e) => {
        const src = findCardSource(id)
        if (src) moveCard(src, side, cardDrop(e, band), trayId)
      },
    })
  }

  function bindCardStack(stack: HTMLElement, side: 'left' | 'right'): void {
    bindDropTarget(stack, {
      kind: 'card',
      effect: 'move',
      targetId: () => null,
      accept: (id) => findCardSource(id) !== null,
      hint: () => t('ui.dnd.moveCard'),
      mark: (id, e) => markCardAt(stack, parseCardInstanceId(id)?.key ?? id, e),
      unmark: clearCardDropMarks,
      onDrop: (id, _target, e) => {
        const from = findCardSource(id)
        if (!from) return
        // 落点在槽里两张卡之间＝移出来：源条目哪怕住在盘里，findDock 也找得到——
        // **落点决定容器**，没有「先出盘再排序」这种两段式
        moveCard(from, side, cardDrop(e, stack))
      },
    })
    // 块载荷拖到卡片之间 ⇒ 在那张卡旁边开一张窗口卡。落在卡片**正文区**是另一层
    // 落点（编辑器三区，内层赢）：含义是移进那张卡的子树，两种含义靠悬停提示区分。
    bindDropTarget(stack, {
      kind: 'block',
      effect: 'copy',
      targetId: () => null,
      accept: (id) => deps.kb.get(id) !== undefined,
      hint: () => t('ui.dnd.pin'),
      mark: (id, e) => markCardAt(stack, id, e),
      unmark: clearCardDropMarks,
      onDrop: (id, _target, e) => openWindow(side, id, 'drop', cardDrop(e, stack)),
    })
  }

    /** 落点标记要跨两层容器清（槽直系 ＋ 盘 body ＋ 盘头的「收进去」） */
    function clearCardDropMarks(): void {
      for (const side of ['left', 'right'] as const) {
        const { stack } = deps.getSlots()[side]
        delete stack.dataset.dropEnd
      for (const el of Array.from(stack.querySelectorAll<HTMLElement>(':scope > .dock-card, :scope > .dock-tile'))) {
        delete el.dataset.dropBefore
        delete el.dataset.dropAfter
      }
      for (const head of Array.from(stack.querySelectorAll<HTMLElement>('.dock-card-head[data-drop-into]'))) {
        delete head.dataset.dropInto
      }
      for (const band of Array.from(stack.querySelectorAll<HTMLElement>('.dock-tray-body'))) {
        delete band.dataset.dropEnd
        for (const el of Array.from(band.querySelectorAll<HTMLElement>(':scope > .dock-tile'))) {
          delete el.dataset.dropBefore
          delete el.dataset.dropAfter
        }
      }
    }
  }

  /**
   * 指针落在哪个 Widget 的哪一侧（**对一个容器**：槽的直系卡，或盘 body 里的成员格）。
   *
   * 流里小卡横排、大卡整行，不能用单纯的 Y 中点：取**离指针最近的 Widget**，
   * 同一行看 X、跨行看 Y。这样小卡可以左右换位，大卡可以上下换位。
   * 盘内排序与槽内排序走的就是这同一份函数——只是容器换成 band（A18 的新口径）。
   */
  function cardDrop(e: DragEvent, container: HTMLElement): CardDrop {
    const items = Array.from(
      container.querySelectorAll<HTMLElement>(':scope > .dock-card, :scope > .dock-tile'),
    ).filter((el) => !el.hidden)
    if (items.length === 0) return { targetId: null, place: 'end' }

    let best: { el: HTMLElement; d: number } | null = null
    for (const el of items) {
      const r = el.getBoundingClientRect()
      const dx = e.clientX - (r.left + r.width / 2)
      const dy = e.clientY - (r.top + r.height / 2)
      const d = dx * dx + dy * dy
      if (!best || d < best.d) best = { el, d }
    }
    const r = best!.el.getBoundingClientRect()
    const sameRow = e.clientY >= r.top && e.clientY <= r.bottom
    const before = sameRow ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2
    return { targetId: best!.el.dataset.cardId ?? null, place: before ? 'before' : 'after' }
  }

  /** 两种载荷共用的落点指示（对 container）：离指针最近的那张卡，前/后各亮一条线（拖到自己那格不亮） */
  function markCardAt(container: HTMLElement, draggedKey: string, e: DragEvent): void {
    clearCardDropMarks()
    const at = cardDrop(e, container)
    if (at.targetId && at.targetId !== draggedKey) {
      const el = container.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(at.targetId)}"]`)
      if (el) el.dataset[at.place === 'before' ? 'dropBefore' : 'dropAfter'] = '1'
    } else if (!at.targetId) container.dataset.dropEnd = '1'
  }

  type CardSource = { side: 'left' | 'right'; tabId: string; key: string }

  /** 拖拽载荷是「哪一侧哪个 tab 的哪张卡」；只给扁平 key 会认不出第二个 tab 里的同一张卡 */
  function findCardSource(payload: string): CardSource | null {
    const src = parseCardInstanceId(payload)
    if (!src) return null
    const tab = slotOf(src.side).tabs.find((t) => t.id === src.tabId)
    return tab && findDock(tab.cards, src.key) ? src : null
  }

  /**
   * 移动一张卡（槽内排序、跨槽、移出盘、盘内排序都是这一个动作）。
   *
   * 源头按 key 找（`findDock`：顶层或盘内都找得到）；目的地由 `dstTrayId` 说——
   * `null` ＝ 顶层列表，给了 ＝ 那只盘的成员列表（**落点决定容器**，没有「进入盘模式」这种状态）。
   * 先摘再找落点：同一份列表里往后拖时，目标下标会因为自己先被摘掉而左移一格。
   * 拖拽载荷里是带 tab 的实例键（`side:tabId:key`），不是条目本身 ⇒ 反解后再搬。
   */
  function moveCard(
    from: CardSource,
    to: 'left' | 'right',
    at: CardDrop,
    dstTrayId: string | null = null,
  ): void {
    const key = from.key
    if (at.targetId === key) return
    const dock = deps.prefs().dock
    const srcTab = slotOf(from.side).tabs.find((t) => t.id === from.tabId)
    if (!srcTab) return
    const src = findDock(srcTab.cards, key)
    if (!src) return
    const entry = src.list[src.index]!
    let dst: DockEntry[]
    if (dstTrayId !== null) {
      const trayFound = findDock(tabOf(to).cards, dockKey({ kind: 'tray', id: dstTrayId, cards: [] }))
      const tray = trayFound ? trayFound.list[trayFound.index]! : null
      // 盘只收叶子（容器只收叶子，读路径的摊平／上提是兜底不是通路）
      if (!tray || tray.kind !== 'tray' || !isLeafEntry(entry)) return
      dst = tray.cards
    } else {
      dst = cardTabOf(to).cards
    }
    if (src.list !== dst && dst.some((e) => dockKey(e) === key)) return
    src.list.splice(src.index, 1)
    moveWindowFold(from.side, srcTab.id, to, tabOf(to).id, entry)
    moveCardPin(from.side, srcTab.id, to, tabOf(to).id, entry)

    let index = dst.length
    if (at.targetId) {
      const ti = dst.findIndex((e) => dockKey(e) === at.targetId)
      if (ti >= 0) index = at.place === 'before' ? ti : ti + 1
    }
    dst.splice(index, 0, entry)

    if (srcTab.solo === key) srcTab.solo = null
    if (tabOf(to).solo !== null && tabOf(to).solo !== key) tabOf(to).solo = null
    if (!deps.slotOpen(to)) {
      dock[to].open = true
      deps.noteSlotChanged(to)
      deps.applyChrome()
    }
    // 源头若是盘，搬走最后一张成员后它就空了 ⇒ 写出即解散
    dissolveIfEmpty(from.side)
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /**
   * 卡头/页签主名：块自己的显示名（单一 `blockLabel` 链）。
   * 有 title/name 的块（HTML、代码、查询…）读作者写的那一格；空标题回退类型脸。
   * 祖先路径不混进主名——窄槽先截断的是尾部标题（每张卡都该说清「我是谁」）。
   */
  function windowTitle(id: string): string {
    const b = kb.get(id)
    return b ? blockLabel(b, (bid) => kb.get(bid)) : ''
  }

  /** 卡的完整位置（祖先 / … / 自己）：只作上下文提示，不占主名宽度。 */
  function windowPath(id: string): string {
    const path = kb.pathOf(id)
    if (path.length === 0) return ''
    return path.map((b) => blockLabel(b, (bid) => kb.get(bid))).join(' / ')
  }

  /**
   * 把一个块已打开的窗口**移到它那一槽窗口组的最前**（「置顶」）。
   *
   * 置顶是一个动作不是状态：位置住在 `cards` 的序里，pin（常驻）是另一位，两者正交。
   * 窗口组从第一张块卡算起——命令小卡聚在前面，置顶不该把一张窗口插进小卡那一排。
   * 目标没有开着的窗口 ⇒ false（命令面板里这条对当前块不可用）。
   */
  function topWindow(blockId: string, onlySide?: 'left' | 'right'): boolean {
    const key = dockKey({ kind: 'block', block: blockId })
    const side =
      onlySide !== undefined
        ? slotOf(onlySide).tabs.some((t) => findDock(t.cards, key) !== null)
          ? onlySide
          : null
        : (['left', 'right'] as const).find((s) => slotOf(s).tabs.some((t) => findDock(t.cards, key) !== null)) ?? null
    if (side === null) return false

    const tab = slotOf(side).tabs.find((t) => findDock(t.cards, key) !== null)!
    const cards = tab.cards
    const i = cards.findIndex((e) => e.kind === 'block' && e.block === blockId)
    if (i < 0) return false
    const firstWindow = cards.findIndex((e) => e.kind === 'block')
    const entry = cards.splice(i, 1)[0]!
    cards.splice(firstWindow < 0 ? cards.length : firstWindow, 0, entry)
    renderDocks()
    reveal(side, blockId)
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
    return true
  }

  /**
   * 把一张**派生卡**加进槽（`calendar`／`belongs`／`trash`／`library`）。
   *
   * 每次添加都建**新实例**：`instance` 让 key 唯一，左右槽／不同 tab／同 tab
   * 都可并存且各自独立（状态、视图、关闭都按实例 key 走）。旧落盘无 instance 的条目
   * 沿用原扁平 key 读取，不迁移。
   * ✕ 只是把卡从 `cards` 里摘掉（与窗口卡同一条路），加回来走「添加卡片」画廊或面板菜单。
   * ⚠️ 与 `addDockEntry` 分开：两者落进 `cards` 的 `kind` 不同，混成一个会让
   *    「加回来的是哪一种」取决于字符串前缀。
   */
  function addDerived(side: 'left' | 'right', card: DerivedCardId): void {
    const dock = deps.prefs().dock
    const entry: DockEntry = { kind: 'derived', card, instance: uuidv7Hex() }
    const key = dockKey(entry)
    const tab = cardTabOf(side)
    tab.cards.push(entry)
    // 单卡态只盯旧目标：新加的卡要露脸才能接收 reveal/焦点，退出单卡
    tab.solo = null
    if (!deps.slotOpen(side)) {
      dock[side].open = true
      deps.noteSlotChanged(side)
      deps.applyChrome()
    }
    renderDocks()
    reveal(side, key)
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /**
   * 把一张**工具面卡**加进槽（现只有搜索）。每次添加都建新实例，与 addDerived 同一条；
   * 与 `addDerived` 分开：两者落进 `cards` 的 `kind` 不同，混成一个会让
   * 「加回来的是哪一种」取决于字符串前缀（与上面同一条理由）。
   * 加进的是**右槽还是调用方指定的槽**由调用方说——修饰键只回答「去哪」。
   */
  function addUtility(side: 'left' | 'right', face: UtilityFaceId): void {
    const dock = deps.prefs().dock
    const entry: DockEntry = { kind: 'utility', face, instance: uuidv7Hex() }
    const key = dockKey(entry)
    const tab = cardTabOf(side)
    tab.cards.push(entry)
    tab.solo = null
    if (!deps.slotOpen(side)) {
      dock[side].open = true
      deps.noteSlotChanged(side)
      deps.applyChrome()
    }
    renderDocks()
    reveal(side, key)
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /** 打开一张插件面板：已经摆着就亮出来，没有就加到右槽 */
  function openPluginPanel(plugin: string, panel: string, side: 'left' | 'right' = 'right'): void {
    const entry: DockEntry = { kind: 'plugin', plugin, panel }
    const key = dockKey(entry)
    const dock = deps.prefs().dock
    let at = side
    for (const s of ['right', 'left'] as const) {
      const tab = dock[s].tabs.find((x) => findDock(x.cards, key))
      if (!tab) continue
      dock[s].activeTab = tab.id
      at = s
    }
    if (!findDock(tabOf(at).cards, key)) {
      const tab = cardTabOf(at)
      tab.cards.push(entry)
      tab.solo = null
    } else clearSurface(at)
    if (!deps.slotOpen(at)) {
      dock[at].open = true
      deps.noteSlotChanged(at)
      deps.applyChrome()
    }
    renderDocks()
    reveal(at, key)
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /* ------------------------------------------------------------ 收纳盘 */

  /**
   * 建盘：**容器从内容里长出来**——盘插在那张小卡原来的位置，顺序感不变。
   * 不存在空盘：建盘的唯一入口就是「把这一张收进去」。
   */
  function createTrayFromTile(side: 'left' | 'right', key: string): boolean {
    const cards = cardsOf(side)
    const i = cards.findIndex((e) => dockKey(e) === key)
    if (i < 0) return false
    const entry = cards[i]!
    if (!isLeafEntry(entry)) return false
    cards.splice(i, 1)
    cards.splice(i, 0, { kind: 'tray', id: uuidv7Hex(), cards: [entry] })
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
    return true
  }

  /** 一次收完：把这一槽顶层还裸着的小卡全部收进这只盘（盘内已有的顺序不动） */
  function collectRestIntoTray(side: 'left' | 'right', trayId: string): boolean {
    const cards = cardsOf(side)
    const tray = cards.find((e) => e.kind === 'tray' && e.id === trayId)
    if (!tray || tray.kind !== 'tray') return false
    const rest = cards.filter((e) => isLeafEntry(e))
    if (rest.length === 0) return false
    tray.cards.push(...rest)
    for (const e of rest) cards.splice(cards.indexOf(e), 1)
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
    return true
  }

  /**
   * ✕＝**解散**：只摘把手，小卡留在原位（数量与顺序都不变）——关容器不许带走成员。
   * 盘头菜单里的「连同小卡移出」才是唯一后果性动作（✕ 不该是破坏性按钮）。
   */
  function dissolveTray(side: 'left' | 'right', key: string): boolean {
    const dock = deps.prefs().dock
    const tab = tabOf(side)
    const i = tab.cards.findIndex((e) => dockKey(e) === key)
    if (i < 0) return false
    const tray = tab.cards[i]!
    if (tray.kind !== 'tray') return false
    tab.cards.splice(i, 1, ...tray.cards)
    delete dock.collapsedCards[cardStateKey(tab.id, tray)]
    if (tab.solo === key) tab.solo = null
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
    return true
  }

  /** 连同小卡移出：把这一只盘和它装的小卡一起从槽里摘掉 */
  function removeTrayWithCards(side: 'left' | 'right', key: string): boolean {
    const dock = deps.prefs().dock
    const tab = tabOf(side)
    const i = tab.cards.findIndex((e) => dockKey(e) === key)
    if (i < 0) return false
    const tray = tab.cards[i]!
    if (tray.kind !== 'tray') return false
    tab.cards.splice(i, 1)
    delete dock.collapsedCards[cardStateKey(tab.id, tray)]
    if (tab.solo === key) tab.solo = null
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
    return true
  }

  /**
   * 重命名的**行内输入**：把盘头的标题位换成一只输入框，Enter／失灵点别处＝提交，
   * Esc＝取消（重画恢复原样）。点盘头仍然是开合——输入框吞掉自己的点击与按键，
   * 不让「改名打到一半」变成一次折叠。空串＝回到未命名（卡头显示「n 张小卡」）。
   *
   * 输入框是**向标题位借位**：收尾时把标题格换回去再让重画落字。卡壳是复用的
   * （见 `trayCard`），不还位的话重画就找不到 `.dock-card-title`，盘名从此再也不跟着变。
   */
  function startTrayRename(side: 'left' | 'right', trayId: string): void {
    const key = dockKey({ kind: 'tray', id: trayId, cards: [] })
    const tab = tabOf(side)
    const found = tab.cards.find((e) => e.kind === 'tray' && e.id === trayId)
    if (!found || found.kind !== 'tray') return
    const stack = deps.getSlots()[side].stack
    const titleEl = stack.querySelector<HTMLElement>(
      `.dock-card[data-card-id="${CSS.escape(key)}"] > .dock-card-head > .dock-card-title`,
    )
    if (!titleEl) return
    const input = document.createElement('input')
    input.className = 'dock-tray-rename'
    input.value = found.title ?? ''
    input.placeholder = t('ui.dock.trayRenamePlaceholder')
    input.spellcheck = false
    let done = false
    const restoreTitle = () => {
      if (input.parentElement) input.replaceWith(titleEl)
    }
    const commit = () => {
      if (done) return
      done = true
      restoreTitle()
      renameTray(side, trayId, input.value)
    }
    const cancel = () => {
      if (done) return
      done = true
      restoreTitle()
      renderDocks()
    }
    input.addEventListener('click', (e) => e.stopPropagation())
    input.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter') commit()
      else if (e.key === 'Escape') cancel()
    })
    input.addEventListener('blur', commit)
    titleEl.replaceWith(input)
    input.focus()
    input.select()
  }

  /** 重命名落盘：只改 title，key 不动（改名、换槽、收起都不换 key） */
  function renameTray(side: 'left' | 'right', trayId: string, title: string): void {
    const tab = tabOf(side)
    const found = tab.cards.find((e) => e.kind === 'tray' && e.id === trayId)
    if (!found || found.kind !== 'tray') return
    const name = title.trim()
    if (name === '') delete found.title
    else found.title = name
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /* ------------------------------------------------------------ 顶栏入口条 */

  function barLists(): BarEntryLists {
    const dock = deps.prefs().dock
    const raw = dock.topbar as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      dock.topbar = { leftTools: [], middleTools: Array.isArray(raw) ? (raw as DockEntry[]) : [], rightTools: [] }
    }
    const bar = dock.topbar
    if (!Array.isArray(bar.leftTools)) bar.leftTools = []
    if (!Array.isArray(bar.middleTools)) bar.middleTools = []
    if (!Array.isArray(bar.rightTools)) bar.rightTools = []
    return bar
  }

  function outerListOf(tray: Extract<DockEntry, { kind: 'tray' }>): DockEntry[] | null {
    const bar = barLists()
    if (bar.leftTools?.includes(tray)) return bar.leftTools
    if (bar.middleTools?.includes(tray)) return bar.middleTools
    if (bar.rightTools?.includes(tray)) return bar.rightTools
    return null
  }

  function locateBar(id: string): BarEntryLocation | null {
    return locateBarEntry(barLists(), id)
  }

  function findInBar(key: string): boolean {
    return locateBarEntry(barLists(), key) !== null
  }

  function pinItemOf(entry: DockEntry, align: BarAlign): PinBarItem | null {
    if (entry.kind !== 'cmd' && entry.kind !== 'shortcut' && entry.kind !== 'tray') return null
    const view = entryView(entry, viewDeps)
    return {
      id: dockKey(entry),
      kind: entry.kind,
      align,
      title: view.title,
      icon: view.icon,
      ...(view.missing ? { missing: true } : {}),
      ...(view.disabled ? { disabled: true } : {}),
      ...(entry.kind === 'cmd' ? { count: deps.commandCount(entry.command) } : {}),
    }
  }

  function commitBar(): void {
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
  }

  /** 历史前进/后退变化：重画入口条；槽里固定过这两条命令时顺带让槽小卡的置灰跟上 */
  function refreshHistoryState(): void {
    if (!docksRendered) return
    renderTopbarPins()
    const historyKeys: Record<string, true> = {
      'cmd:core.history/back': true,
      'cmd:core.history/forward': true,
    }
    const isHistory = (e: DockEntry): boolean => e.kind === 'cmd' && historyKeys[dockKey(e)] === true
    const hasInSlots = (['left', 'right'] as const).some((side) =>
      slotOf(side).tabs.some((tab) =>
        tab.cards.some((e) => isHistory(e) || (e.kind === 'tray' && e.cards.some(isHistory))),
      ),
    )
    if (hasInSlots) renderDocks()
  }

  /** 单段根（顶部左区/第二行中间/顶部右区）只有单段：pin-bar 给的落点一律归到对应区（组内落点保持 into 不变） */
  function singleZoneSpot(spot: PinDropSpot, zone: BarZone): BarDropSpot {
    return spot.kind === 'order' ? { ...spot, align: zone } : spot
  }

  function renderTopbarPins(): void {
    const bar = barLists()
    const leftRoot = deps.leftToolsEl()
    if (leftRoot) {
      const leftItems: PinBarItem[] = []
      for (const entry of bar.leftTools ?? []) {
        const item = pinItemOf(entry, 'left')
        if (item) leftItems.push(item)
      }
      renderPinBar(leftRoot, leftItems, {
        activate: (id, el, e) => activateBarEntry(id, el, e),
        openTray: (id, el) => openBarTray(id, el),
        menu: (id, anchor, el) => showBarMenu(id, anchor, el),
        add: (el) => openBarPicker(el),
        more: (ids, el) => openBarMore(ids, el),
        reorder: (draggedId, spot) => moveBarEntry(draggedId, singleZoneSpot(spot, 'leftTools')),
        dropCard: (payload, spot) => dropCardOnBar(payload, singleZoneSpot(spot, 'leftTools')),
      }, { split: false, add: false })
    }
    const rightRoot = deps.rightPinsEl()
    if (rightRoot) {
      const rightItems: PinBarItem[] = []
      for (const entry of bar.rightTools ?? []) {
        const item = pinItemOf(entry, 'left')
        if (item) rightItems.push(item)
      }
      renderPinBar(rightRoot, rightItems, {
        activate: (id, el, e) => activateBarEntry(id, el, e),
        openTray: (id, el) => openBarTray(id, el),
        menu: (id, anchor, el) => showBarMenu(id, anchor, el),
        add: (el) => openBarPicker(el),
        more: (ids, el) => openBarMore(ids, el),
        reorder: (draggedId, spot) => moveBarEntry(draggedId, singleZoneSpot(spot, 'rightTools')),
        dropCard: (payload, spot) => dropCardOnBar(payload, singleZoneSpot(spot, 'rightTools')),
      }, { split: false, add: true, addIcon: 'lucide:ellipsis' })
    }
    const middleRoot = deps.pinBarEl()
    if (middleRoot) {
      const middleItems: PinBarItem[] = []
      for (const entry of bar.middleTools ?? []) {
        const item = pinItemOf(entry, 'left')
        if (item) middleItems.push(item)
      }
      renderPinBar(middleRoot, middleItems, {
        activate: (id, el, e) => activateBarEntry(id, el, e),
        openTray: (id, el) => openBarTray(id, el),
        menu: (id, anchor, el) => showBarMenu(id, anchor, el),
        add: (el) => openBarPicker(el),
        more: (ids, el) => openBarMore(ids, el),
        reorder: (draggedId, spot) => moveBarEntry(draggedId, singleZoneSpot(spot, 'middleTools')),
        dropCard: (payload, spot) => dropCardOnBar(payload, singleZoneSpot(spot, 'middleTools')),
      }, { split: false, add: false })
    }
  }

  /** 从入口条摘一枚条目（顶层或组内）；组空了连组一起摘 */
  function takeBarEntry(id: string): DockEntry | null {
    return takeBarEntryFromBar(barLists(), id)
  }

  function insertIntoBar(entry: DockEntry, spot?: BarDropSpot): boolean {
    return insertBarEntry(barLists(), entry, spot)
  }

  function addBarEntry(entry: DockEntry, zone: BarZone = 'rightTools', spot?: BarDropSpot): boolean {
    if (findInBar(dockKey(entry))) return false
    return insertIntoBar(entry, spot ?? { kind: 'order', align: zone, targetId: null, place: 'after' })
  }

  /** 会弹菜单的命令在声明里收一格 `anchor`：把被点的那颗按钮的位置递过去，菜单就贴着它开 */
  function anchorArg(command: string, el: HTMLElement | null): { anchor?: Record<'left' | 'top' | 'width' | 'height', number> } {
    if (!el || !deps.getRegistry().decl(command)?.args?.anchor) return {}
    const { left, top, width, height } = el.getBoundingClientRect()
    return { anchor: { left, top, width, height } }
  }

  /** `from`＝菜单该贴的那颗按钮：从收纳盘／「更多」里点的，浮层随即关掉，贴的是打开它的那颗 */
  function activateBarEntry(id: string, from: HTMLElement | null, e?: MouseEvent): void {
    const loc = locateBar(id)
    if (!loc) return
    const entry = loc.list[loc.index]!
    if (entry.kind === 'cmd') {
      const view = entryView(entry, viewDeps)
      if (view.missing) {
        deps.toast(view.title, 'warn')
        return
      }
      if (view.disabled) return
      const place: OpenAction = e ? openActionOf(e) : 'center'
      void deps.getRegistry().invoke(entry.command, {
        ...(entry.args ?? {}),
        ...(place === 'center' ? {} : { place }),
        ...anchorArg(entry.command, from),
      }, 'topbar')
      return
    }
    if (entry.kind === 'shortcut') {
      if (!kb.get(entry.block)) {
        deps.toast(t('ui.dock.shortcutDangling'), 'warn')
        return
      }
      deps.openBlock(entry.block, e ? openActionOf(e) : 'center')
    }
  }

  function openBarTray(id: string, el: HTMLElement): void {
    const loc = locateBar(id)
    if (!loc) return
    const entry = loc.list[loc.index]!
    if (entry.kind !== 'tray') return
    const itemAlign: BarAlign = 'left'
    const items = entry.cards
      .map((c) => pinItemOf(c, itemAlign))
      .filter((x): x is PinBarItem => x !== null)
    if (items.length === 0) return
    const title = entryView(entry, viewDeps).title
    deps.layers.openPopover(
      (host) => {
        renderPinGroup(host, items, title, (childId) => {
          deps.layers.closePopover()
          activateBarEntry(childId, el)
        })
      },
      () => (el.isConnected ? el.getBoundingClientRect() : null),
      undefined,
      { el },
      'below',
    )
  }

  function moveBarEntry(draggedId: string, spot: BarDropSpot): void {
    if (!moveBarEntryInBar(barLists(), draggedId, spot)) return
    commitBar()
  }

  function dropCardOnBar(cardPayload: string, spot: BarDropSpot): void {
    const plan = planCardToBar(
      barLists(),
      { left: slotOf('left').tabs, right: slotOf('right').tabs },
      cardPayload,
      spot,
    )
    if (plan.kind === 'duplicate') {
      deps.toast(t('ui.pin.alreadyPinned'), 'info')
      return
    }
    if (plan.kind !== 'move') return
    const dock = deps.prefs().dock
    plan.found.list.splice(plan.found.index, 1)
    if (plan.tab.solo === plan.key) plan.tab.solo = null
    delete dock.collapsedCards[cardStateKey(plan.tab.id, plan.entry)]
    for (const k of dissolveEmptyTrays(plan.tab.cards)) {
      delete dock.collapsedCards[k]
      if (plan.tab.solo === k) plan.tab.solo = null
    }
    insertIntoBar(plan.entry, plan.spot ?? undefined)
    commitBar()
  }

  /** 顶部左 / 第二行中间 / 顶部右三区之间搬家：落在目标区末尾；按钮与组走同一条 */
  function moveBarEntryToZone(id: string, zone: BarZone): void {
    const loc = locateBar(id)
    if (!loc || loc.align === zone) return
    const entry = takeBarEntry(id)
    if (!entry) return
    insertIntoBar(entry, {
      kind: 'order',
      align: zone,
      targetId: null,
      place: 'after',
    })
    commitBar()
  }

  /** 右键菜单「移到左侧/中间/右侧」：只列当前区之外的另外两区（方向图标与槽移动分开，避免同菜单两个左/右混淆） */
  function zoneSwitchRows(current: BarZone): Row[] {
    const rows: Row[] = []
    if (current !== 'leftTools') rows.push({ id: 'bar-zone-leftTools', label: t('ui.pin.toLeft'), icon: 'lucide:arrow-left' })
    if (current !== 'middleTools') rows.push({ id: 'bar-zone-middleTools', label: t('ui.pin.toMiddle'), icon: 'lucide:align-center' })
    if (current !== 'rightTools') rows.push({ id: 'bar-zone-rightTools', label: t('ui.pin.toRight'), icon: 'lucide:arrow-right' })
    return rows
  }

  function moveBarEntryToSlot(id: string, side: 'left' | 'right', at: PinSlotAt | null = null): void {
    const tab = cardTabOf(side)
    const plan = planPinToSlot(barLists(), tab.cards, id, at)
    if (plan.kind === 'missing' || plan.kind === 'not-leaf') return
    if (plan.kind === 'duplicate') {
      deps.toast(t('ui.pin.alreadyInSlot'), 'info')
      return
    }
    takeBarEntry(id)
    tab.cards.splice(plan.index, 0, plan.entry)
    if (!deps.slotOpen(side)) {
      deps.prefs().dock[side].open = true
      deps.noteSlotChanged(side)
      deps.applyChrome()
    }
    commitBar()
  }

  /** 把一枚叶子入口放进槽（添加卡片选择器用；与顶栏共用同一份条目模型） */
  function addDockEntry(side: 'left' | 'right', entry: DockEntry): boolean {
    if (!isLeafEntry(entry)) return false
    const tab = cardTabOf(side)
    if (findDock(tab.cards, dockKey(entry))) return false
    const lastTile = tab.cards.reduce((at, card, i) => (card.kind === 'cmd' || card.kind === 'shortcut' ? i : at), -1)
    tab.cards.splice(lastTile + 1, 0, entry)
    if (!deps.slotOpen(side)) {
      deps.prefs().dock[side].open = true
      deps.noteSlotChanged(side)
      deps.applyChrome()
    }
    renderDocks()
    deps.scheduleDeviceSave()
    deps.scheduleBadge()
    return true
  }

  function openBarMore(hiddenIds: readonly string[], el: HTMLElement): void {
    const rows: Row[] = []
    const keys = new Map<string, string>()
    const pushEntry = (entry: DockEntry, group?: string): void => {
      const view = entryView(entry, viewDeps)
      const key = dockKey(entry)
      const id = `pin-more/${key}`
      keys.set(id, key)
      rows.push({
        id,
        label: view.title,
        ...(group ? { group } : {}),
        icon: view.icon,
        disabled: view.missing || view.disabled,
      })
    }
    for (const id of hiddenIds) {
      const loc = locateBar(id)
      if (!loc) continue
      const entry = loc.list[loc.index]!
      if (entry.kind === 'tray') {
        const group = entryView(entry, viewDeps).title
        for (const card of entry.cards) pushEntry(card, group)
      } else pushEntry(entry)
    }
    if (rows.length === 0) return
    deps.layers.openMenu({
      rows,
      anchor: el.getBoundingClientRect(),
      trigger: el,
      title: t('ui.pin.more', { n: String(hiddenIds.length) }),
      width: MENU_WIDTHS.compact,
      searchable: false,
      onPick: (row) => {
        const key = keys.get(row.id)
        if (key) activateBarEntry(key, el)
      },
    })
  }

  /** 选完入口后再问放哪一区：顶部左侧 / 第二行中间 / 顶部右侧；中间命令条自己不摆添加入口 */
  function addBarEntryWithZonePick(entry: DockEntry, trigger?: HTMLElement): void {
    const rows: Row[] = [
      { id: 'place-leftTools', label: t('ui.pin.placeLeft') },
      { id: 'place-middleTools', label: t('ui.pin.placeMiddle') },
      { id: 'place-rightTools', label: t('ui.pin.placeRight') },
    ]
    deps.layers.openMenu({
      rows,
      anchor: null,
      ...(trigger ? { trigger } : {}),
      title: t('ui.pin.placeTitle'),
      searchable: false,
      onPick: (row) => {
        const zone = row.id.slice('place-'.length) as BarZone
        if (!addBarEntry(entry, zone)) {
          deps.toast(t('ui.pin.alreadyPinned'), 'info')
          return
        }
        commitBar()
      },
    })
  }

  function openBarPicker(trigger?: HTMLElement): void {
    const rows: Row[] = []
    const add = new Map<string, DockEntry>()
    rows.push({
      id: 'pin-block/pick',
      label: t('ui.dock.pickShortcut'),
      icon: 'lucide:arrow-up-right',
      group: `palette/${t('menu.cat.widget')}`,
    })
    for (const item of pinnableEntries(deps)) {
      if (findInBar(dockKey(item.entry))) continue
      add.set(item.id, item.entry)
      rows.push({ id: item.id, label: item.title, group: item.group, icon: item.icon })
    }
    rows.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || a.label.localeCompare(b.label))
    deps.layers.openMenu({
      rows,
      anchor: null,
      ...(trigger ? { trigger } : {}),
      title: t('ui.pin.pickerTitle'),
      searchable: true,
      focusSearch: true,
      placeholder: t('ui.palette.placeholder'),
      emptyText: t('ui.pin.pickerEmpty'),
      onPick: (row) => {
        if (row.id === 'pin-block/pick') {
          deps.pickBlock((blockId) => addBarEntryWithZonePick({ kind: 'shortcut', block: blockId }, trigger))
          return
        }
        const entry = add.get(row.id)
        if (!entry) return
        addBarEntryWithZonePick(entry, trigger)
      },
    })
  }

  function renameBarTray(id: string, title: string): void {
    const loc = locateBar(id)
    if (!loc) return
    const entry = loc.list[loc.index]!
    if (entry.kind !== 'tray') return
    const name = title.trim()
    if (name === '') delete entry.title
    else entry.title = name
    commitBar()
  }

  function openBarTrayRename(id: string, el: HTMLElement): void {
    const loc = locateBar(id)
    if (!loc) return
    const entry = loc.list[loc.index]!
    if (entry.kind !== 'tray') return
    const current = entry.title ?? ''
    deps.layers.openPopover(
      (host) => {
        const input = document.createElement('input')
        input.type = 'text'
        input.className = 'ui-field pin-rename-input'
        input.value = current
        input.placeholder = t('ui.pin.trayRenamePlaceholder')
        input.setAttribute('aria-label', t('ui.pin.trayRenamePlaceholder'))
        let done = false
        const finish = (commit: boolean): void => {
          if (done) return
          done = true
          if (commit) renameBarTray(id, input.value)
          deps.layers.closePopover()
        }
        input.addEventListener('click', (e) => e.stopPropagation())
        input.addEventListener('keydown', (e) => {
          e.stopPropagation()
          if (e.key === 'Enter') {
            e.preventDefault()
            finish(true)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            finish(false)
          }
        })
        input.addEventListener('blur', () => finish(true))
        host.classList.add('pin-rename-popover')
        host.replaceChildren(input)
        window.setTimeout(() => {
          input.focus()
          input.select()
        }, 0)
      },
      () => (el.isConnected ? el.getBoundingClientRect() : null),
      undefined,
      { el },
      'below',
      { width: 240 },
    )
  }

  function showBarMenu(id: string, anchor: DOMRect, el: HTMLElement): void {
    const loc = locateBar(id)
    if (!loc) return
    const entry = loc.list[loc.index]!
    if (entry.kind === 'tray') {
      const rows: Row[] = [
        { id: 'bar-icon', label: t('ui.pin.trayIcon'), icon: 'lucide:image' },
        ...(entry.icon ? [{ id: 'bar-icon-auto', label: t('ui.pin.trayIconAuto'), icon: 'lucide:rotate-ccw' }] : []),
        { id: 'bar-rename', label: t('ui.pin.trayRename'), icon: 'lucide:pencil' },
        ...zoneSwitchRows(loc.align),
        { id: 'bar-dissolve', label: t('ui.pin.trayDissolve'), icon: 'lucide:package-open' },
        { id: 'bar-tray-remove', label: t('ui.pin.trayRemove'), icon: 'lucide:trash-2' },
      ]
      deps.layers.openMenu({
        rows,
        anchor,
        trigger: el,
        width: MENU_WIDTHS.compact,
        searchable: false,
        onPick: (row) => {
          if (row.id === 'bar-icon') {
            const current = entry.icon ?? entryView(entry, viewDeps).icon
            deps.pickIcon(anchor, current, (icon) => {
              if (icon === '') delete entry.icon
              else entry.icon = icon
              commitBar()
            }, el)
            return
          }
          if (row.id === 'bar-icon-auto') {
            delete entry.icon
            commitBar()
            return
          }
          if (row.id === 'bar-rename') {
            openBarTrayRename(id, el)
            return
          }
          if (row.id.startsWith('bar-zone-')) {
            moveBarEntryToZone(id, row.id.slice('bar-zone-'.length) as BarZone)
            return
          }
          const outer = outerListOf(entry)
          const at = outer?.indexOf(entry) ?? -1
          if (!outer || at < 0) return
          if (row.id === 'bar-dissolve') {
            outer.splice(at, 1, ...entry.cards)
            commitBar()
          } else if (row.id === 'bar-tray-remove') {
            outer.splice(at, 1)
            commitBar()
          }
        },
      })
      return
    }
    const rows: Row[] = []
    if (loc.tray) rows.push({ id: 'bar-ungroup', label: t('ui.pin.trayUngroup'), icon: 'lucide:package-open' })
    else rows.push({ id: 'bar-tray-new', label: t('ui.pin.trayCreate'), icon: 'lucide:package-plus' })
    rows.push(
      { id: 'bar-left', label: t('ui.pin.moveLeft'), icon: 'lucide:panel-left' },
      { id: 'bar-right', label: t('ui.pin.moveRight'), icon: 'lucide:panel-right' },
      ...zoneSwitchRows(loc.align),
      { id: 'bar-remove', label: t('ui.pin.remove'), icon: 'lucide:x' },
    )
    deps.layers.openMenu({
      rows,
      anchor,
      trigger: el,
      width: MENU_WIDTHS.compact,
      searchable: false,
      onPick: (row) => {
        if (row.id === 'bar-tray-new') {
          if (loc.tray || !isLeafEntry(entry)) return
          loc.list.splice(loc.index, 1, {
            kind: 'tray',
            id: uuidv7Hex(),
            cards: [entry],
          })
          commitBar()
          return
        }

        if (row.id === 'bar-ungroup') {
          if (!loc.tray) return
          const tray = loc.tray
          const outer = outerListOf(tray)
          if (!outer) return
          const at = outer.indexOf(tray)
          const from = tray.cards.findIndex((c) => dockKey(c) === id)
          if (at < 0 || from < 0) return
          const [item] = tray.cards.splice(from, 1)
          if (tray.cards.length === 0) outer.splice(at, 1, item!)
          else outer.splice(at + 1, 0, item!)
          commitBar()
          return
        }
        if (row.id === 'bar-left') {
          moveBarEntryToSlot(id, 'left')
          return
        }
        if (row.id === 'bar-right') {
          moveBarEntryToSlot(id, 'right')
          return
        }
        if (row.id.startsWith('bar-zone-')) {
          moveBarEntryToZone(id, row.id.slice('bar-zone-'.length) as BarZone)
          return
        }
        if (row.id === 'bar-remove') {
          takeBarEntry(id)
          commitBar()
        }
      },
    })
  }

  return {
    renderDocks,
    /** 名字变更：只对屏上目录卡里 id 命中的行做局部对账（不重扫目录、不重建卡） */
    relabelDocks: (ids: ReadonlySet<string>): void => {
      for (const { side, tabId, key, tree } of belongsTrees.values()) {
        if (belongsFaceVisible(side, tabId, key)) tree.relabel(ids)
      }
      // 入口条会同步量宽。非绑定块的变更交给已有的派生面刷新。
      const bar = barLists()
      const affected = (e: DockEntry): boolean =>
        (e.kind === 'shortcut' && ids.has(e.block)) ||
        (e.kind === 'cmd' && typeof e.args?.automationId === 'string' && ids.has(e.args.automationId))
      if ([bar.leftTools, bar.middleTools, bar.rightTools].some((list) => list?.some(affected))) renderTopbarPins()
    },
    openWindow,
    closeCard,
    addDockEntry,
    refreshHistoryState,
    addDerived,
    addUtility,
    openPluginPanel,
    openFullPanel,
    cardToFull,
    openAssistantDock,
    closeAssistantDock,
    assistantDockActive,
    /** 槽被关掉时等滑完再清掉系统面：不让「看不见的激活面」留到下次开槽，也不在滑走前换脸 */
    clearDockSurface: (side: 'left' | 'right'): boolean => clearDockSurfaceAfterSlide(side),
    addShortcut,
    removeShortcut,
    retargetShortcut,
    collapseToShortcut,
    restoreWindow,
    toggleFoldAll,
    topWindow,
    closeOtherWindows,
    closeAllWindows,
    /** 在已开的窗口卡里落行到某块（阅读面点摘录高亮的落点；卡不在 ⇒ false） */
    focusBlockInDock: (side: 'left' | 'right', cardBlockId: string, blockId: string): boolean =>
      windows?.[side].focusBlockInCard(cardBlockId, blockId) ?? false,
    /** 收纳盘：建盘（从一张顶层小卡长出来）／一次收完／解散／连同移出／行内重命名 */
    createTrayFromTile,
    collectRestIntoTray,
    dissolveTray,
    removeTrayWithCards,
    startTrayRename,
    /** 卡头状态/标题给窗口管理器用（窗口卡由它自己建） */
    cardStateFor,
    windowTitle,
    windowPath,
    /** 窗口管理器由装配入口在槽挂载之后创建，再交回给这一节 */
    setWindows: (next: { left: DockWindows; right: DockWindows }) => {
      windows = next
    },
  }
}
