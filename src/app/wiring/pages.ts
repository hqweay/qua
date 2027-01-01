/**
 * 页装配：「当前对象」一族、导航历史、装载边界与页/日记共用的依赖面。
 *
 * `ws`／`ed`／`mainEd` 都会被整体替换或切换，一律经 getter 现取；
 * 面板分片晚于本节装配，重画入口经 `getPanels` 延迟取用。
 */
import {
  LIBRARY_ROOT_ID,
  activeView,
  aliasesOf,
  blockLabel,
  canWriteText,
  centerNavPlan,
  displayNameOf,
  FEED_TAB_ICON,
  findInForest,
  findPath,
  hasList,
  hasLiveChildren,
  iconOf,
  isEmbedBlock,
  isJournal,
  isLibraryDoc,
  isLibraryRoot,
  libraryTitleOf,
  journalDate,
  journalDateInChain,
  journalDateLabel,
  journalId,
  liveChildren,
  locate,
  mkBlock,
  mkJournalBlock,
  ownerDataOfBlock,
  cleanTabTitle,
  closedTabKey,
  closedTabsOf,
  dropClosedTab,
  isDeleted,
  pushClosedTabs,
  reorderTabIds,
  resolveTabTitle,
  sameCenterPlace,
  sameCenterView,
  surfaceRefKey,
  surfaceIconOf,
  surfaceTitleOf,
  tabIconOf,
  type TabDropPlace,
  todayISO,
  type Block,
  type CenterBodyRef,
  type CenterPlace,
  type CenterView,
  type ClosedTab,
  type DerivedCardId,
  type Doc,
  type SecLayout,
  type ShellCol,
  type SurfacePlaceState,
  type SurfaceRef,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { Registry } from '../../core/commands/index.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { Tx } from '../../core/kb/types.ts'
import type { Prefs, Workspace } from '../../core/infra/workspace.ts'
import type { App } from '../../core/infra/ports.ts'
import { MENU_WIDTHS, type Layers } from '../../ui/overlay/layers.ts'
import type { Chrome } from '../../ui/chrome/chrome.ts'
import type { BlockEditor, ViewState } from '../../view/editor/editor.ts'
import { rootsFor, rootsForMany } from '../commands/roots.ts'
import type { CiteLocator } from '../../core/relations/cite.ts'
import { whenDocLoaded } from '../doc-load.ts'
import { loadFeedWindow, type FeedGeometry } from '../feed-window.ts'
import { datePicker } from '../../ui/overlay/date-picker.ts'
import { preparePageMotion, tabMotion, type NavigationMotion } from '../../ui/motion.ts'
import { promptRefName } from './ref-name.ts'
import type { PageDeps } from '../commands-impl.ts'
import type { TxRun } from '../commands/types.ts'

const isAssistantSurface = (ref: SurfaceRef): boolean => ref.kind === 'utility' && ref.face === 'assistant'

/**
 * 分屏给页签状态层的口：页签只有一份状态，副面板只是「某张页签露在屏上的哪一格」。
 */
export interface SplitPort {
  /** 副面板占用的页签，最小化也不能重复分配 */
  hasTab: (tabId: string) => boolean
  /** 主副面板都只算未最小化的页签 */
  shown: (tabId: string) => boolean
  /** 聚焦副面板或恢复已最小化的面板 */
  focusTab: (tabId: string) => boolean
  /** 当前屏是副面板 ⇒ 它的页签 id；当前屏是主面板 ⇒ null */
  focusedTab: () => string | null
  focusMain: () => void
  /** 当前副面板换成这张页签 */
  showTab: (tabId: string, motion?: NavigationMotion) => void
  /** 副面板里的页签换了内容（跳转／前进后退）：按新的 `activeId` 重建这一格 */
  reload: (tabId: string, motion?: NavigationMotion) => void
  /** 把副面板此刻的位置收回页签状态 */
  capture: (tabId: string) => void
  /** 只收起这一格，页签留在条里 */
  release: (tabId: string) => void
  /** 主面板没有页签了：收编一格副面板，返回它的页签 id；没有副面板 ⇒ null */
  yieldToMain: () => string | null
  reset: () => void
}

export type PagesDeps = {
  /** 分屏（晚于本节装配；没有就是单屏） */
  split?: () => SplitPort | null
  kb: MemoryKb
  /** 工作集装载：按 id 装一批块（子树＋祖先链）再继续（整库模式＝同步 then） */
  loadDocThen: (ids: readonly string[], then: () => void) => void
  /** 画屏前装齐这些宿主的内置派生栏；`null` ＝ 已经齐了（同步提交，不绕微任务） */
  warmDerived: (hosts: readonly Block[]) => Promise<void> | null
  /** 调用时已发起的撤销/重做在本窗口应用完毕；同一轮返回同一 Promise，无在途返回 null。 */
  afterHistory?: () => Promise<boolean> | null
  run: <R>(fn: (tx: Tx) => R, source?: unknown) => R
  /** 命令层事务出口（装配层的 runTx）：撤销、重画、结构重载都在那一条路上 */
  commandRun: TxRun
  syncSections: () => void
  saveNow: () => void
  scheduleSave: () => void
  scheduleBadge: () => void
  /**
   * 改块自己的属性（**必然连带重画这一行**）。见实现处：那一步不是可选项。
   */
  writeProps: (blockId: string, mutate: () => void) => void
  renderDocks: () => void
  editorEl: HTMLElement
  layers: Layers
  uiCtx: () => import('../../core/index.ts').CtxKeys
  /** app 门面晚于本节装配；提示与历史回放共用的 zoomTo 经 getter 现取 */
  getApp: () => { toast: (text: string, kind?: 'info' | 'warn' | 'ok') => void; zoomTo: App['zoomTo']; nameTaken: App['nameTaken'] }
  /** 面板分片晚于本节装配：装载边界的重画经 getter 现取 */
  getPanels: () => {
    renderMounts: () => void
    refreshMountSummaries: () => void
    renderDrawer: () => void
  }
  /** 关 tab 之后：会话缓存里不再被任何打开着的 tab 引用到的段根可以释放 */
  retainMounts?: (live: ReadonlySet<string>) => void
  /** 「最近关闭」名单的读写口（设备态；落盘归装配层）与当前库 id（条目按库隔开） */
  closedTabs: { read: () => readonly ClosedTab[]; write: (next: ClosedTab[]) => void; lib: () => string }
  getWs: () => Workspace
  getEd: () => BlockEditor
  setEd: (ed: BlockEditor) => void
  getMainEd: () => BlockEditor
  getRegistry: () => Registry
  getChrome: () => Chrome
  /** 重画第二行左侧光标路径面包屑（`forceHide` ＝ 非编辑面先收起） */
  syncCrumbs: (forceHide?: boolean) => void
  prefs: () => Prefs
  /** 侧槽开合的唯一写路径（与命令/助手共用；按屏幕可见性判，已处于目标状态时 no-op） */
  setDockOpen: (side: 'left' | 'right', open: boolean) => void
  /** 把某张派生卡放回槽（关掉之后「看属性」还能把它放回来）；由装配层接到 `addDerived` */
  ensureDockCard: (side: 'left' | 'right', id: DerivedCardId) => void
  /** 在右槽打开一个块（日记的 Shift+点日期要用；不换中心、不入历史） */
  openInDock: (id: string) => void
  /** 看这一块自己的属性（日记的 ⌥+点日期要用；先物化，不改中心） */
  openPropertiesDrawer: (id: string) => void
  /** tab 条是 UI：状态变化时把「有哪些 tab／哪个活跃／叫什么」交给装配层重画 */
  onTabsChanged?: (tabs: readonly TabInfo[]) => void
  /**
   * 中心前面现在是不是一张**系统面**（null ＝ 块视图；`{kind:'newtab'}` ＝ 空白页签的起步面）。
   * 面是 tab 的一个落点（和块视图并列）；面与空白页签的身体都归表面宿主，
   * 这里只说「谁在前」；回到块落点时必须通知（编辑器重新可见）。
   */
  onSurface?: (ref: CenterBodyRef | null) => void
  /**
   * 系统面的**面内位置**（设置哪一节、搜索词、日历哪一天）：面是位置，历史点要回到
   * 离开那一刻的同一页。没有面内位置的面（回收站/卡片/助手）`capture` 答 `undefined`。
   */
  surfacePlace: {
    capture: (ref: SurfaceRef) => SurfacePlaceState | undefined
    restore: (ref: SurfaceRef, state: SurfacePlaceState) => void
  }
  /**
   * 块落点的**第二个面**：阅读面（`{blockId}`）或回到大纲（`null`）。
   *
   * 与 `onSurface` 分开：阅读面是**同一块落点的另一面**——tab 身份、doc、历史都还在，
   * 只是编辑器让位给阅读器（它不单独进历史）；系统面则是与块视图并列的另一个落点。
   */
  onReader?: (ref: { blockId: string; locator?: CiteLocator } | null) => void
  /** 视频播放层请求：导航装载完成后打开这一块的原地播放层（可带起播秒数）。 */
  onPlayer?: (ref: { blockId: string; at?: number }) => void
  /** 这张块 tab 正看着资料库的文件夹（由那一块的身份推出，不存在 tab 上）；不是就传 `null` */
  onFolder?: (id: string | null) => void
  /** 资料库的文档：下面装了东西的画成文件夹；不归资料库管 ⇒ undefined */
  libraryIcon?: (id: string) => string | undefined
  /**
   * **装载之后**的一拍（中心这一屏换好了）。
   *
   * 目前唯一的消费者是「这一屏的筛选」：它按当前对象分格，换屏之后按钮的状态与
   * 可见性都要跟着换。放在这里而不是 `onTabsChanged`：后者在 tab 集合变化时才发，
   * 同一个 tab 内换页（点链接）不会触发。
   */
  onLoaded?: () => void
}

/** 一条 tab 的显示信息（UI 只读，不改 tab 状态） */
export type TabInfo = {
  id: string
  title: string
  /** 真实块标／表面目录图标（状态层算好，UI 不按标题反推） */
  icon: string
  /** 块 tab 根块的全部地址（搜索名）：「全部页签」按副别名也要找得到 */
  names?: readonly string[]
  active: boolean
  /** 键盘所在那一屏的页签（分屏时可能不是主面板的 `active`） */
  current: boolean
  /** 此刻露在屏上（主面板或任一副面板） */
  shown: boolean
  pinned: boolean
  /** 块落点指向的块（复制/右槽打开的目标）；面落点没有根块，为 null */
  blockId: string | null
  /** 日记流落点：标题是表面名，不前缀「哪一天」 */
  feed: boolean
  /** 块落点当前面（大纲＝编辑区；阅读不是）；面落点没有面 */
  face: 'outline' | 'reader' | 'folder' | null
  /** 面落点身份（派生/工具面）；块落点没有 */
  surface?: SurfaceRef
  /** 空白页签（新页签）：没有块也没有面，尚未去任何地方 */
  blank: boolean
}

export function setupPages(deps: PagesDeps) {
  const { kb, run, syncSections, saveNow, scheduleSave, scheduleBadge, writeProps, renderDocks, layers, uiCtx } = deps

  /**
   * **导航暖装代次**：从按下目标到真正换屏之间有一段等待（派生候选补装，预算内）。
   * 期间用户又点了别处（或切了 tab）⇒ 旧那次晚到不得把新屏盖回去。
   */
  let navSeq = 0
  /** 播放请求：目标 tab 真正装载上屏后才交给播放层，免得原地贴位找不到行而缩成小窗 */
  let pendingPlay: { blockId: string; at?: number } | null = null

  /** 画屏前先装齐宿主派生栏，装齐（或预算到）再提交；并发导航只保留最后一次。 */
  function warmThen(hosts: readonly Block[], commit: () => void, settled?: (committed: boolean) => void): void {
    const seq = ++navSeq
    const wait = deps.warmDerived(hosts)
    if (wait === null) {
      commit()
      settled?.(true)
      return
    }
    void wait.then(() => {
      if (seq !== navSeq) {
        settled?.(false)
        return
      }
      commit()
      settled?.(true)
    })
  }

  function invalidateWarm(): void {
    navSeq++
  }

  /**
   * **导航历史**（中心槽的「我在哪」的先后）。与 undo/redo 是两套：
   *   · undo 管**数据**（块树/锚点/原子的快照）；
   *   · 这里管**走到哪**（打开页、点链接、zoom、面包屑、打开设置／搜索、资料库切文档
   *     都算一次导航）。
   *
   * **每个 tab 一份历史**；`nav` 是当前 tab 的那一份（tab 切换时重新指向）。
   * 左右槽显式钉住、不跟随导航，所以历史只记中心槽。
   * 回放由一份临时 `pendingReplay` 令牌标记（见 `historyGo`）：异步装载期间用户导航
   * 不会把它当成普通入栈，令牌也会在那次导航开始前作废。
   *
   * **落点有两种**：块视图或系统面（设置、搜索、卡片…）。两者都是「我在哪」：
   *   · 块落点带 `feed` 形态与离开那一刻的 `ViewState`/`anchorDate`；
   *   · 面落点带面内位置快照（设置哪一节、搜索词、日历哪一天）。
   * 「同一处」按块身份／面身份认；同处换面内位置只更新位置，不压一步历史。
   *
   * ⚠️ **同一个 id 可以有两种形态**：今天的 journal 既可能以「日记流入口」打开，
   *    也可能以「只看这一天」聚焦。历史只存 id 会把两者压成一种（回退后 feed 消失），
   *    所以每一项都带 `feed` 这个视图形态。
   * ⚠️ **每一项还带离开那一刻的 `ViewState`**：历史回放要回到当时的位置，
   *    不能读「这个视图现在的最新位置」——那会把旧历史点污染成最后一次访问的位置。
   * ⚠️ 日记流另带 `anchorDate`（离开时视口锚点所属的那一天）：回放时靠它把装载窗口
   *    重新装到那一天；不重算是因为工作集里那块可能已被淘汰。
   */
  type BlockNavPoint = { kind: 'block'; id: string; feed: boolean; state?: ViewState; anchorDate?: string }
  type SurfaceNavPoint = { kind: 'surface'; ref: SurfaceRef; state?: SurfacePlaceState }
  type NavPoint = BlockNavPoint | SurfaceNavPoint
  type TabNav = { back: NavPoint[]; forward: NavPoint[] }
  type PendingReplay = {
    id: string
    feed: boolean
    restore: { state: ViewState; focus: boolean; fallbackCaret: boolean } | null
    through: string
  }
  /** 所有页签共有的身份与显示覆盖（会话态，关掉页签即消失） */
  type TabCommon = {
    id: string
    pinned?: boolean
    /** 自定义显示名（覆盖派生默认名）；会话态，关掉这张页签即消失 */
    customTitle?: string
    /** 这个 tab 自己的前进/后退（tab 是时间线，不是并行编辑器） */
    nav: TabNav
  }
  /**
   * **一个块视图 ＝ 一份保存的视图**（不是一台并行编辑器）：
   * `doc` 是装载单位（roots／folded／contexts／expandedRoots／viewRootId），
   * `state` 是位置（视口锚＋选区），`viewStates` 是「在这个 tab 里访问过的视图 →
   * 离开时最后的位置」。
   *
   * `face` 是**这张 tab 的哪一个面在前**：大纲 ↔ 阅读。面不是新落点：身份／标题／
   * 关闭／历史全复用；块落点一变就回大纲（否则回退一步会拿阅读面盖住别的块）。
   */
  type BlockView = {
    face: 'outline' | 'reader'
    doc: Doc
    shells: readonly ShellCol[]
    layout: SecLayout
    state: ViewState
    viewStates: Map<string, ViewState>
  }
  /**
   * **一个 tab ＝ 一条浏览时间线**：当前停在哪（`place`）＋ 走过的路（`nav`）＋ 编辑器那一半（`view`）。
   *
   * 块视图与系统面都是**落点**（`CenterPlace`）：打开设置 / 搜索 / 回收站在那里发生，
   * 和打开一页、点一条引用一样进历史。`view` 是块视图那一半；停在面上时它是最后看过的
   * 块视图（编辑器原样留着，折叠与「最后位置」表不丢）。空白页签还没有 `view`。
   */
  type TabState = TabCommon & {
    place: CenterPlace
    view: BlockView | null
  }
  const emptyViewState = (): ViewState => ({ scroll: null, sel: null })
  const tabs: TabState[] = []
  let activeTabId = ''
  let tabsReady = false
  let tabSeq = 0
  /**
   * 一次性恢复请求：`setActiveId` 把「这次是返回」落在这里，`loadRoots` 取走即清。
   * 不放进公开命令参数——`ViewState` 是视图内部状态，外部调用者不该构造它。
   */
  let pendingRestore: { state: ViewState; focus: boolean; fallbackCaret: boolean } | null = null
  /** 正在装载的历史回放（令牌身份用于区分「这次就是回放」和「回放期间用户又点了别处」） */
  let pendingReplay: PendingReplay | null = null
  /** 本次装载已经恢复了位置 ⇒ 跳过调用方随后的 `focusFirstBlock`（否则会先闪到顶部） */
  let skipNextFocus = false
  const nav: { back: NavPoint[]; forward: NavPoint[] } = { back: [], forward: [] }

  /** 视口锚点块所属的日记天（不在任何一天下面 ⇒ ''） */
  function scrollAnchorDate(doc: Doc, state: ViewState): string {
    const id = state.scroll?.blockId
    if (!id) return ''
    const path = findPath(doc.roots, id)
    const b = path?.[path.length - 1]
    return b ? journalDateInChain(b, path!.slice(0, -1)) : ''
  }

  /** 一张页签记住多少步历史、多少屏的位置：够一天来回翻，又不会跟着使用时长一直涨 */
  const NAV_MAX = 200
  const pushBack = (stack: NavPoint[], point: NavPoint): void => {
    stack.push(point)
    if (stack.length > NAV_MAX) stack.splice(0, stack.length - NAV_MAX)
  }
  const rememberView = (tab: TabState, key: string, state: ViewState): void => {
    const mine = tab.view?.viewStates
    if (!mine) return
    // 先摘再放：Map 按放入先后排，最久没回去过的在最前，超了从那头丢
    mine.delete(key)
    mine.set(key, state)
    if (mine.size > NAV_MAX) mine.delete(mine.keys().next().value!)
  }
  const viewKey = (id: string, feed: boolean, viewRootId?: string): string =>
    `${feed ? 'feed' : 'block'}:${id}:${viewRootId && viewRootId !== '' ? viewRootId : 'outline'}`
  /** 这个块当前激活的非大纲视图根 id（没有就 ''）；与 `loadRoots` 的派生规则同源 */
  const activeViewRootId = (id: string): string => {
    const b = kb.get(id)
    return b && activeView(b) && !isEmbedBlock(b) ? b.id : ''
  }
  const currentTab = (): TabState | undefined => tabs.find((x) => x.id === activeTabId)
  const split = (): SplitPort | null => deps.split?.() ?? null
  const tabShown = (id: string): boolean => split()?.shown(id) ?? id === activeTabId
  /** 键盘所在那一屏的页签：没点名对象的页签命令都作用在它上 */
  const focusedTabId = (): string => split()?.focusedTab() ?? activeTabId
  const paneTab = (): TabState | null => {
    const id = split()?.focusedTab() ?? null
    return id === null ? null : tabs.find((x) => x.id === id) ?? null
  }
  const focusedHistory = (): TabNav | undefined => {
    const pane = paneTab()
    return !pane ? currentTab()?.nav : pane.place.kind === 'block' ? pane.nav : undefined
  }
  const assistantId = (): string | null =>
    tabs.find(tab => tab.place.kind === 'surface' && isAssistantSurface(tab.place.ref))?.id ?? null
  function assistantPage(purpose: 'start' | 'follow'): string | undefined {
    const pane = paneTab()
    if (pane?.place.kind === 'block') return pane.place.id
    const main = currentTab()
    if (!main || !tabShown(main.id)) return undefined
    // 新会话可取旁边可见的主屏。回到助手输入框不算换页，发送前也不能替换已选材料。
    if (purpose === 'follow' && (pane || main.place.kind !== 'block')) return undefined
    if (!isFeedView()) return deps.getWs().activeId
    const id = (pane ? deps.getMainEd() : deps.getEd()).caretBlock()
    let owner = id ? kb.get(id) : undefined
    while (owner && !isJournal(owner)) owner = kb.parentOf(owner.id)
    return owner?.id
  }
  function focusExistingAssistant(ref: SurfaceRef): boolean {
    if (!isAssistantSurface(ref)) return false
    const id = assistantId()
    if (id === null) return false
    activateTab(id)
    return true
  }
  // 同一轮历史回写后的连续按键只核对一次来处，首个按键引起的换页不能取消紧随其后的按键。
  let waitingNav: { wait: Promise<boolean>; current: () => boolean; calls: (() => boolean)[] } | null = null
  function afterHistory(run: () => boolean): boolean {
    const wait = deps.afterHistory?.()
    if (!wait) return run()
    if (waitingNav?.wait === wait && waitingNav.current()) {
      waitingNav.calls.push(run)
      return true
    }
    const seq = navSeq
    const lib = deps.closedTabs.lib()
    const tab = paneTab() ?? currentTab()
    const place = tab?.place
    const current = () => seq === navSeq && lib === deps.closedTabs.lib() && (paneTab() ?? currentTab()) === tab && tab?.place === place
    const batch = { wait, current, calls: [run] }
    waitingNav = batch
    const finish = (ok: boolean): void => {
      if (waitingNav === batch) waitingNav = null
      if (ok && current()) for (const call of batch.calls) call()
    }
    void wait.then(finish, () => finish(false))
    return true
  }

  /** 同一视图只开一张 tab 的唯一去重口径：块页签按（id，feed 形态）认视图 */
  const tabShowsView = (tab: TabState, id: string, feed: boolean): boolean =>
    tab.place.kind === 'block' && sameCenterView({ id: tab.place.id, feed: tab.place.feed }, { id, feed })
  const blockTab = (id: string): TabState | undefined => tabs.find(tab => tabShowsView(tab, id, false))

  /** 所有打开着的 tab 还留着的段根（会话缓存只许留这些） */
  function liveRootIds(): Set<string> {
    const out = new Set<string>()
    for (const t of tabs) {
      for (const r of t.view?.doc.roots ?? []) out.add(r.id)
    }
    return out
  }

  /**
   * 还被哪些面引用着（当前落点或前进/后退栈）：没人引用的面实例才拆。
   * 与「一个视图一张 tab」不同，面是位置——同一张面可以在多个 tab 的位置/历史里。
   */
  function liveSurfaceRefs(): SurfaceRef[] {
    const out: SurfaceRef[] = []
    const seen = new Set<string>()
    const add = (ref: SurfaceRef): void => {
      const key = surfaceRefKey(ref)
      if (seen.has(key)) return
      seen.add(key)
      out.push(ref)
    }
    for (const tab of tabs) {
      if (tab.place.kind === 'surface') add(tab.place.ref)
      for (const point of tab.nav.back) if (point.kind === 'surface') add(point.ref)
      for (const point of tab.nav.forward) if (point.kind === 'surface') add(point.ref)
    }
    return out
  }

  /** 看着「我的资料库」这一层的 tab：它没有正文，编辑器让位给卡片页 */
  const folderOf = (tab: TabState | null | undefined): string | null => {
    const place = tab?.place
    return place?.kind === 'block' && !place.feed && isLibraryRoot(kb.get(place.id)) ? place.id : null
  }
  /** 当前这次导航落定后，若请求播放的就是这张块 tab，就把请求交给播放层；过期请求一并丢掉 */
  function flushPlay(tab: TabState | undefined): void {
    const req = pendingPlay
    if (req === null) return
    pendingPlay = null
    const place = tab?.place
    if (place?.kind !== 'block' || place.id !== req.blockId || tab?.view?.face !== 'outline' || folderOf(tab) !== null) return
    deps.onPlayer?.({ blockId: req.blockId, ...(req.at !== undefined ? { at: req.at } : {}) })
  }

  const tabShellDate = (tab: TabState): string => {
    const place = tab.place
    if (place.kind !== 'block' || place.feed || !tab.view) return ''
    return tab.view.shells.find((c) => journalId(c.date) === place.id)?.date ?? ''
  }
  const defaultTabTitle = (tab: TabState): string => {
    const place = tab.place
    if (place.kind === 'blank') return t('ui.tabs.blankTitle')
    // 面的名字是目录里的**字典 id**（固定名）：这里取字；不在目录里才兜底
    if (place.kind === 'surface') return t(surfaceTitleOf(place.ref) ?? 'ui.page.untitled')
    // 页签是**当前落点**的名字：日记流就是「日记流」，日期是这一屏的内容，不写进标题
    if (place.feed) return t('ui.tabs.feed')
    if (place.id === LIBRARY_ROOT_ID) return t('ui.lib.root')
    const b = kb.get(place.id)
    if (isLibraryDoc(b)) return libraryTitleOf(b) || t('ui.lib.untitledDoc')
    if (b) return blockLabel(b, (id) => kb.get(id))
    const date = tabShellDate(tab)
    return date !== '' ? journalDateLabel(date) : t('ui.page.untitled')
  }
  const tabTitle = (tab: TabState): string => resolveTabTitle(tab.customTitle, defaultTabTitle(tab))
  const tabFind = (id: string) => kb.get(id)
  const tabIcon = (tab: TabState): string => {
    const place = tab.place
    if (place.kind === 'blank') return 'lucide:square-plus'
    if (place.kind === 'surface') return surfaceIconOf(place.ref) ?? 'lucide:file'
    const b = kb.get(place.id)
    if (place.feed) return FEED_TAB_ICON
    if (place.id === LIBRARY_ROOT_ID) return 'lucide:library'
    if (!b) return 'lucide:file'
    return deps.libraryIcon?.(b.id) ?? tabIconOf(b, { doc: tab.view?.doc, find: tabFind })
  }
  /** 页签最后一次叫得出名字时的样子：块被删掉之后再关页签，名单里仍写得出它是谁 */
  const lastFace = new Map<string, { title: string; icon: string }>()
  const listTabs = (): TabInfo[] =>
    tabs.map((tab) => {
      const place = tab.place
      const b = place.kind === 'block' ? kb.get(place.id) : undefined
      const names = b ? aliasesOf(b) : []
      const title = tabTitle(tab)
      const icon = tabIcon(tab)
      if (b) lastFace.set(tab.id, { title, icon })
      return {
        id: tab.id,
        title,
        icon,
        ...(names.length > 0 ? { names } : {}),
        active: tab.id === activeTabId,
        current: tab.id === focusedTabId(),
        shown: tabShown(tab.id),
        pinned: tab.pinned === true,
        blockId: place.kind === 'block' ? place.id : null,
        feed: place.kind === 'block' && place.feed,
        face: place.kind === 'block' ? (folderOf(tab) !== null ? 'folder' : (tab.view?.face ?? 'outline')) : null,
        blank: place.kind === 'blank',
        ...(place.kind === 'surface' ? { surface: place.ref } : {}),
      }
    })
  const emitTabs = (): void => {
    deps.onTabsChanged?.(listTabs())
  }
  /** 排列换了，抬头的宽度也跟着换：正文与抬头是兄弟，写在 body 上两边都认得到 */
  function layMain(mode: SecLayout): void {
    document.body.dataset.mainLayout = mode
    deps.getMainEd().setLayout(mode)
  }

  function syncNav(): void {
    const tab = currentTab()
    if (!tab) {
      nav.back = []
      nav.forward = []
      return
    }
    nav.back = tab.nav.back
    nav.forward = tab.nav.forward
  }

  /**
   * 当前中心视图是不是「日记流入口」：按 tab 的落点形态，不再靠根数（视口窗口可能只有 1 天）。
   * 面／空白页签不是块视图 ⇒ 恒 false（隐藏编辑器里的上一份文档不作数）。
   */
  function isFeedView(): boolean {
    const tab = currentTab()
    if (tab) return tab.place.kind === 'block' && tab.place.feed
    const mainEd = deps.getMainEd()
    if (!mainEd) return false
    const roots = mainEd.doc.roots
    return roots.length > 0 && roots.every((b) => isJournal(b))
  }

  /** 块视图那一半：还没有（空白起步的面落点第一次进块）就按当前编辑器造一份空壳 */
  function ensureView(tab: TabState): BlockView {
    if (tab.view) return tab.view
    const mainEd = deps.getMainEd()
    tab.view = {
      face: 'outline',
      doc: { roots: [], folded: { ...mainEd.doc.folded }, bodyFolded: { ...(mainEd.doc.bodyFolded ?? {}) } },
      shells: [],
      layout: tab.place.kind === 'block' && tab.place.feed ? deps.prefs().feedLayout : 'column',
      state: emptyViewState(),
      viewStates: new Map(),
    }
    return tab.view
  }

  /** 第一个 tab 用启动时已经装载好的那台编辑器；之后由 tab 条/命令新建。 */
  function initTabs(feedHint?: boolean): void {
    if (tabsReady) return
    const mainEd = deps.getMainEd()
    if (!mainEd) return
    tabsReady = true
    const tab: TabState = {
      id: `tab-${++tabSeq}`,
      place: { kind: 'block', id: deps.getWs().activeId || (mainEd.doc.roots[0]?.id ?? ''), feed: feedHint ?? isFeedView() },
      view: {
        face: 'outline',
        doc: mainEd.doc,
        shells: mainEd.shellCols,
        layout: mainEd.layout,
        state: mainEd.captureViewState(),
        viewStates: new Map(),
      },
      nav: { back: [], forward: [] },
    }
    tabs.push(tab)
    activeTabId = tab.id
    shown = screenOf(tab)
    syncNav()
    emitTabs()
  }

  /**
   * 保存当前 tab 的落点：块视图收 Doc／shells／layout／位置，面收面内位置。
   * 导航、切 tab、关 tab 共用这一处；空白页签没有状态可收。
   */
  function captureActive(): ViewState | null {
    const mainEd = deps.getMainEd()
    const tab = currentTab()
    if (!mainEd || !tab) return null
    if (tab.place.kind === 'surface') {
      const state = deps.surfacePlace.capture(tab.place.ref)
      if (state !== undefined) tab.place.state = state
      return null
    }
    if (tab.place.kind !== 'block' || !tab.view) return null
    const view = tab.view
    const state = mainEd.captureViewState()
    view.doc = mainEd.doc
    view.shells = mainEd.shellCols
    view.layout = mainEd.layout
    view.state = state
    rememberView(tab, viewKey(tab.place.id, tab.place.feed, mainEd.doc.viewRootId), state)
    // 离开这一屏/页签：镜像瞬态选中视觉不带去下一屏（焦点态已记进 state）
    mainEd.suspendMirrorVisuals()
    return state
  }

  /**
   * 离开这一刻的落点快照（历史点）：块视图带位置状态与日记锚日，面带面内位置。
   * 空白页签没有状态可记（它还没去过任何地方）⇒ null。
   */
  function capturePlace(tab: TabState): NavPoint | null {
    const place = tab.place
    if (place.kind === 'block') {
      const state = captureActive() ?? emptyViewState()
      const anchorDate = place.feed ? scrollAnchorDate(deps.getMainEd().doc, state) : ''
      return { kind: 'block', id: place.id, feed: place.feed, state, ...(anchorDate !== '' ? { anchorDate } : {}) }
    }
    if (place.kind === 'surface') {
      const state = deps.surfacePlace.capture(place.ref)
      return { kind: 'surface', ref: place.ref, ...(state !== undefined ? { state } : {}) }
    }
    return null
  }

  /** 让当前页签落到一张面：先回放面内位置（历史点有快照时），再交给表面宿主画 */
  function showSurface(tab: TabState, point: { ref: SurfaceRef; state?: SurfacePlaceState }): void {
    invalidateWarm()
    deps.setEd(deps.getMainEd())
    tab.place = { kind: 'surface', ref: point.ref, ...(point.state !== undefined ? { state: point.state } : {}) }
    const settleIn = prepareScreen(tab)
    if (point.state !== undefined) deps.surfacePlace.restore(point.ref, point.state)
    deps.onSurface?.(point.ref)
    deps.syncCrumbs(true)
    deps.renderDocks()
    flushPlay(undefined)
    syncNav()
    emitTabs()
    settleIn()
  }

  /** 日记流装载器要的视口与折叠态（命令层经 PageDeps 现取，不碰 DOM） */
  function feedGeometry(): FeedGeometry {
    const area = deps.getChrome().blankAreaEl
    const ed = deps.getMainEd()
    return {
      height: area.clientHeight,
      width: area.clientWidth,
      folded: ed.doc.folded,
      bodyFolded: ed.doc.bodyFolded,
    }
  }

  function feedSource() {
    return {
      entries: () => kb.journalFeedEntries(),
      load: (ids: readonly string[], then: () => void) => deps.loadDocThen(ids, then),
      get: (id: string) => kb.get(id),
      geometry: feedGeometry,
    }
  }

  /** 一个目标视图的装载单位（新 tab 用；roots 已按当前视图窗口装好） */
  function makeTabWithRoots(id: string, feed: boolean, roots: Block[], shells: readonly ShellCol[] = []): TabState | null {
    const b = kb.get(id)
    if (!b) return null
    const mainEd = deps.getMainEd()
    materializeEditableRoots(roots)
    const only = roots.length === 1 ? roots[0] : undefined
    const viewRootId = only && activeView(only) && !isEmbedBlock(only) ? only.id : ''
    const doc: Doc = {
      roots,
      // 每个 tab 自己的一份折叠表：共用一个对象会让一个 tab 的折叠串到另一个 tab
      folded: { ...mainEd.doc.folded },
      // 两层折叠表各带一份：漏了 `bodyFolded`，新 tab 里收起的身体会全部展开
      bodyFolded: { ...(mainEd.doc.bodyFolded ?? {}) },
      ...(viewRootId ? { viewRootId } : {}),
    }
    return {
      id: `tab-${++tabSeq}`,
      place: { kind: 'block', id, feed },
      view: {
        face: 'outline',
        doc,
        shells: [...shells],
        layout: feed ? deps.prefs().feedLayout : 'column',
        state: emptyViewState(),
        viewStates: new Map(),
      },
      nav: { back: [], forward: [] },
    }
  }

  /**
   * 新开一张未钉住的目标块页签：只搭骨架，根、空天格子与位置交给紧随其后的
   * `loadRoots`（命令层的 `setActiveId` 与 `loadPage` 总在同一条同步路径里）。
   * `keepId` 只给「空白页签原地转成块页签」一处用（保留那张页签的 id／格子）。
   */
  function makePendingTab(id: string, feed: boolean, keepId?: string): TabState {
    const mainEd = deps.getMainEd()
    return {
      id: keepId ?? `tab-${++tabSeq}`,
      place: { kind: 'block', id, feed },
      view: {
        face: 'outline',
        doc: {
          roots: [],
          folded: { ...mainEd.doc.folded },
          bodyFolded: { ...(mainEd.doc.bodyFolded ?? {}) },
        },
        shells: [],
        layout: feed ? deps.prefs().feedLayout : 'column',
        state: emptyViewState(),
        viewStates: new Map(),
      },
      nav: { back: [], forward: [] },
    }
  }

  /** 新开一张停在面上的页签（钉住页签分叉、重开关闭的页签用）；还没有块视图那一半 */
  function makeSurfaceTab(ref: SurfaceRef, state?: SurfacePlaceState): TabState {
    return {
      id: `tab-${++tabSeq}`,
      place: { kind: 'surface', ref, ...(state !== undefined ? { state } : {}) },
      view: null,
      nav: { back: [], forward: [] },
    }
  }

  function pushPendingTab(id: string, feed: boolean): TabState {
    const tab = makePendingTab(id, feed)
    tabs.push(tab)
    activeTabId = tab.id
    syncNav()
    // 排列归页签但不经 loadTab（目标内容由 loadRoots 装）：在装载前先落 editor 的 data-layout
    layMain(ensureView(tab).layout)
    return tab
  }

  /** 记住换屏前的落点。页签可原地换内容，不能事后从页签反查。 */
  const screenOf = (tab: TabState) => {
    const place = tab.place
    return {
      key:
        place.kind === 'blank'
          ? `${tab.id}/blank`
          : place.kind === 'surface'
            ? `${tab.id}/surface:${surfaceRefKey(place.ref)}`
            : `${tab.id}/${place.feed ? 'feed' : place.id}`,
      tabId: tab.id,
      place,
      forwardDepth: tab.nav.forward.length,
    }
  }
  let shown: ReturnType<typeof screenOf> | null = null
  // 日记流的 id 是今天，但屏上的每一天都是根，点其它天的子块也在这一屏内聚焦。
  const containsBlock = (outer: CenterView, inner: CenterView): boolean =>
    !inner.feed && kb.pathOf(inner.id).some((block) => outer.feed ? isJournal(block) : block.id === outer.id)

  function zoomMotion(from: CenterPlace, to: CenterPlace): NavigationMotion | undefined {
    if (from.kind !== 'block' || to.kind !== 'block' || sameCenterView(from, to)) return
    if (containsBlock(from, to)) return { kind: 'focus', targetId: to.id }
    if (containsBlock(to, from)) return { kind: 'return', targetId: from.id }
  }

  /** 旧视图还在屏上时采样；调用返回的闭包必须在新视图装好后同步执行。 */
  function prepareScreen(tab: TabState | null, motion?: NavigationMotion): () => void {
    if (!tab) return () => {}
    const last = shown
    const next = screenOf(tab)
    shown = next
    if (!last || last.key === next.key) return () => {}
    const mainEd = deps.getMainEd()
    const { centerSurfaceEl } = deps.getChrome()
    const play = preparePageMotion(mainEd.container, motion ?? zoomMotion(last.place, next.place) ?? {
      kind: 'arrive', direction: next.forwardDepth > last.forwardDepth ? -1 : 1,
    })
    return () => {
      if (next.place.kind === 'block' && centerSurfaceEl.hidden) play(mainEd.container)
    }
  }

  /** 把一份 tab 装载进中心（切 tab 与新 tab 共用）。块落点装编辑器；面／空白交给表面宿主 */
  function loadTab(tab: TabState, motion?: NavigationMotion): void {
    invalidateWarm()
    const mainEd = deps.getMainEd()
    const settleIn = prepareScreen(tab, motion ?? tabMotion(tabs.map((t) => t.id), shown?.tabId, tab.id))
    deps.setEd(mainEd)
    const place = tab.place
    if (place.kind !== 'block') {
      // 面／起步面：编辑器保持上一份块视图原样，身体归表面宿主；面内位置按这张 tab 记着的回放
      if (place.kind === 'surface') {
        if (place.state !== undefined) deps.surfacePlace.restore(place.ref, place.state)
        deps.onSurface?.(place.ref)
      } else {
        deps.onSurface?.({ kind: 'newtab' })
      }
      deps.syncCrumbs(true)
      deps.renderDocks()
      flushPlay(undefined)
      syncNav()
      emitTabs()
      settleIn()
      return
    }
    deps.onSurface?.(null)
    deps.getWs().activeId = place.id
    const view = ensureView(tab)
    // 某个空天壳的 tab 停着期间，那一天可能已被别处物化/恢复：跟到真实的块，别留旧壳
    if (view.doc.roots.length === 0 && view.shells.length === 1) {
      const b = kb.get(place.id)
      if (b) {
        view.doc = { ...view.doc, roots: rootsFor(b) }
        view.shells = []
        materializeEditableRoots(view.doc.roots)
      }
    }
    mainEd.loadPage(view.doc, undefined, undefined, view.shells)
    layMain(view.layout)
    view.doc = mainEd.doc
    const { renderMounts, renderDrawer } = deps.getPanels()
    // 挂载区也是这一屏的高度：先把它挂回去，再恢复滚动位（否则恢复时面板高度还没算进来）
    renderMounts()
    renderDrawer()
    mainEd.restoreViewState(view.state, { focus: true, fallbackCaret: true })
    deps.syncCrumbs()
    deps.renderDocks()
    deps.scheduleSave()
    deps.scheduleBadge()
    /**
     * 回来时这张 tab 停在哪个面：阅读面在**编辑器装载完之后**才让位
     * （编辑器构造/装载要量 DOM，隐藏着量会量成 0 宽）。
     */
    deps.onReader?.(view.face === 'reader' ? { blockId: place.id } : null)
    deps.onFolder?.(folderOf(tab))
    flushPlay(tab)
    syncNav()
    emitTabs()
    settleIn()
  }

  /** 主面板换成这张页签（不看分屏；调用方保证它没露在副面板里） */
  function switchMain(tab: TabState, motion?: NavigationMotion): void {
    captureActive()
    activeTabId = tab.id
    syncNav()
    loadTab(tab, motion)
  }

  /**
   * 用户切到一张页签：已露在某一格 ⇒ 键盘过去；当前屏是副面板且它放得下 ⇒ 就地换；
   * 其余（日记流、设置、阅读面……只有主编辑器承载得了）落主面板。
   */
  function activateTab(id: string, motion?: NavigationMotion): boolean {
    initTabs()
    const tab = tabs.find((x) => x.id === id)
    if (!tab) return false
    const s = split()
    if (s?.focusTab(id)) {
      emitTabs()
      return true
    }
    const inPane = s !== null && s.focusedTab() !== null
    if (inPane && id !== activeTabId && paneCapable(tab)) {
      s.showTab(id, motion)
      emitTabs()
      return true
    }
    s?.focusMain()
    if (id === activeTabId) {
      if (!inPane) return false
      const mainEd = deps.getMainEd()
      deps.setEd(mainEd)
      if (tab.place.kind === 'block' && tab.view?.face === 'outline') mainEd.focusSelf({ preventScroll: true })
      emitTabs()
      return true
    }
    switchMain(tab, motion)
    return true
  }

  /** 日记流、阅读与播放要主编辑器，助手可直接挂进副面板。 */
  function paneCapable(tab: TabState | undefined): boolean {
    const place = tab?.place
    if (place?.kind === 'surface') return isAssistantSurface(place.ref)
    if (!tab || !place || place.kind !== 'block' || place.feed) return false
    const view = tab.view
    if (!view || view.face !== 'outline' || view.shells.length > 0 || folderOf(tab) !== null) return false
    return !blockGone(place.id)
  }

  /** 块确实没了（删除／清除）。只是工作集里没装的不算：那种要先补读，不能当成删掉 */
  function blockGone(id: string): boolean {
    const b = kb.get(id)
    return b ? isDeleted(b) : kb.isLoaded(id)
  }

  // 日记流仍可显示其它天，锚点被删不代表整张页签失去了对象。
  function tabGone(tab: TabState | undefined): boolean {
    return tab?.place.kind === 'block' && !tab.place.feed && blockGone(tab.place.id)
  }

  /** 主面板那张刚被摘掉时的接班人：挨着原位置、且没露在副面板里的那张 */
  const nextMainTab = (at: number): TabState | undefined => {
    const free = (tab: TabState): boolean => split()?.hasTab(tab.id) !== true
    return tabs.slice(Math.min(at, Math.max(0, tabs.length - 1))).find(free) ?? tabs.slice(0, at).reverse().find(free)
  }

  /** 主面板那张刚被摘掉：有副面板就收编一格（关一屏＝少一屏），否则换上邻近的页签 */
  function refillMain(at: number): void {
    const adopted = split()?.yieldToMain() ?? null
    const next = adopted !== null ? tabs.find((tab) => tab.id === adopted) : nextMainTab(at)
    activeTabId = ''
    if (next) switchMain(next)
  }

  /** 阅读／播放只有主面板承载得了：露在副面板里的先收回来再切过去 */
  function bringToMain(id: string): void {
    const s = split()
    s?.release(id)
    s?.focusMain()
    const tab = tabs.find((x) => x.id === id)
    if (tab && id !== activeTabId) switchMain(tab)
  }

  /** 副面板里的块页签换到另一块：文档单位按新块重给，折叠表照旧跟着这张页签 */
  function retargetTab(tab: TabState, b: Block): void {
    const view = ensureView(tab)
    const roots = rootsFor(b)
    materializeEditableRoots(roots)
    const viewRootId = activeView(b) && !isEmbedBlock(b) ? b.id : ''
    tab.place = { kind: 'block', id: b.id, feed: false }
    view.doc = {
      roots,
      folded: { ...view.doc.folded },
      bodyFolded: { ...(view.doc.bodyFolded ?? {}) },
      ...(viewRootId ? { viewRootId } : {}),
    }
  }

  /** 当前屏是副面板时的导航：就在那一格里换内容（与主面板同一套去重、钉住与历史口径） */
  function navigatePane(tabId: string, id: string): void {
    if (kb.needsDoc(id)) {
      deps.loadDocThen([id], whenDocLoaded(kb, id, () => navigatePane(tabId, id)))
      return
    }
    const tab = tabs.find((x) => x.id === tabId)
    const b = kb.get(id)
    const s = split()
    if (!s || !b || !tab || tab.place.kind !== 'block') return
    const place = tab.place
    const existing = blockTab(id)
    if (existing) {
      activateTab(existing.id, zoomMotion(place, existing.place))
      return
    }
    if (tab.pinned) {
      const made = makeTabWithRoots(id, false, rootsFor(b))
      if (!made) return
      tabs.splice(tabs.indexOf(tab) + 1, 0, made)
      s.showTab(made.id, zoomMotion(place, made.place))
      emitTabs()
      return
    }
    s.capture(tabId)
    const view = ensureView(tab)
    rememberView(tab, viewKey(place.id, false, view.doc.viewRootId), view.state)
    pushBack(tab.nav.back, { kind: 'block', id: place.id, feed: false, state: view.state })
    tab.nav.forward = []
    retargetTab(tab, b)
    const next = ensureView(tab)
    next.state = (hasList(b, 'page') || isJournal(b) ? next.viewStates.get(viewKey(id, false, next.doc.viewRootId)) : undefined) ?? emptyViewState()
    s.reload(tabId, zoomMotion(place, tab.place) ?? { kind: 'arrive', direction: 1 })
    emitTabs()
  }

  /** 副面板里的前进／后退：跳过已删的块、只有主面板放得下的日记流，以及够不着的面落点 */
  function paneHistory(tab: TabState, dir: 'back' | 'forward'): boolean {
    if (tab.place.kind !== 'block') return false
    const place = tab.place
    const placeId = place.id
    const pinned = tab.pinned === true
    const from = tab.nav[dir]
    const to = tab.nav[dir === 'back' ? 'forward' : 'back']
    const stack = pinned ? [...from] : from
    let removed = false
    const skip = (): void => {
      if (pinned) stack.pop()
      else {
        from.pop()
        removed = true
      }
    }
    while (stack.length > 0) {
      const point = stack[stack.length - 1]!
      if (point.kind !== 'block' || point.feed || point.id === placeId) {
        skip()
        continue
      }
      const b = kb.get(point.id)
      if (!b) {
        if (!kb.isLoaded(point.id)) {
          if (!pinned) {
            from.pop()
            removed = true
          }
          deps.loadDocThen([point.id], () => {
            if (!tabs.includes(tab)) return
            if (!kb.isLoaded(point.id)) {
              console.warn('[doc] history target still missing; skip:', point.id)
              if (removed) emitTabs()
              return
            }
            if (!paneHistory(tab, dir) && removed) emitTabs()
          })
          return true
        }
        skip()
        continue
      }
      if (isDeleted(b)) {
        skip()
        continue
      }
      if (pinned) {
        // 钉住页签的历史只读：不开改它，目标另开一张未钉住的页签（与主面板同口径）
        const existing = tabs.find((x) => x.id !== tab.id && tabShowsView(x, point.id, false))
        if (existing) {
          activateTab(existing.id, zoomMotion(place, point))
          emitTabs()
          return true
        }
        const made = makeTabWithRoots(point.id, false, rootsFor(b))
        if (!made) return false
        ensureView(made).state = point.state ?? emptyViewState()
        const at = tabs.indexOf(tab)
        if (at < 0) return false
        tabs.splice(at + 1, 0, made)
        split()?.showTab(made.id, zoomMotion(place, point))
        emitTabs()
        return true
      }
      from.pop()
      const s = split()
      s?.capture(tab.id)
      const view = ensureView(tab)
      to.push({ kind: 'block', id: placeId, feed: false, state: view.state })
      retargetTab(tab, b)
      ensureView(tab).state = point.state ?? emptyViewState()
      s?.reload(tab.id, zoomMotion(place, point) ?? { kind: 'arrive', direction: dir === 'back' ? -1 : 1 })
      emitTabs()
      return true
    }
    if (removed) emitTabs()
    return false
  }

  /**
   * **最近关闭**：名单（去哪儿、怎么摆、视口锚点）落设备态、跨重启；历史与每屏位置只在本次会话里
   * 跟着名单活——不留 `doc`：它握着整棵子树的活块引用，关掉的页签不该继续占着内存。
   */
  type ReopenPlan = { entry: ClosedTab; prepare: (tab: TabState) => void }
  type ClosedSession = {
    nav: TabNav
    /** 块视图那一半（不含 doc）：位置、每屏位置表、布局，重开接着用 */
    view: { state: ViewState; viewStates: Map<string, ViewState>; layout: SecLayout } | null
    /** 关的时候停在面上：面内位置记着，重开落回同一页/同一个词 */
    surfaceState?: SurfacePlaceState
  }
  const closedSession = new Map<string, ClosedSession>()
  const reopening = new Map<ClosedTab, ReopenPlan>()

  // 同一视图可能在补读期间再次关闭。只有原请求还能接手原记录，不能按视图键认领新记录。
  function takeReopen(plan: ReopenPlan): boolean {
    const { entry } = plan
    if (reopening.get(entry) !== plan) return false
    reopening.delete(entry)
    return deps.closedTabs.lib() === entry.lib && deps.closedTabs.read().includes(entry)
  }

  function insertReopened(tab: TabState, entry: ClosedTab): void {
    tabs.splice(Math.min(entry.index, tabs.length), 0, tab)
    writeClosed(dropClosedTab(deps.closedTabs.read(), closedTabKey(entry)))
    activateTab(tab.id)
  }

  function rememberClosed(closed: readonly { tab: TabState; index: number }[]): void {
    const lib = deps.closedTabs.lib()
    const entries: ClosedTab[] = []
    for (const { tab, index } of closed) {
      const place = tab.place
      if (place.kind === 'blank') continue
      const blockPlace = place.kind === 'block' ? place : null
      const gone = blockPlace !== null && !kb.get(blockPlace.id)
      const face = gone ? lastFace.get(tab.id) : undefined
      lastFace.delete(tab.id)
      const view = tab.view
      const anchorDate = blockPlace?.feed && view ? scrollAnchorDate(view.doc, view.state) : ''
      const entry: ClosedTab = {
        target: place.kind === 'surface' ? { kind: 'surface', ref: place.ref } : { kind: 'block', id: place.id, feed: place.feed },
        lib,
        title: face?.title ?? tabTitle(tab),
        icon: face?.icon ?? tabIcon(tab),
        index,
        at: Date.now(),
        ...(tab.pinned ? { pinned: true as const } : {}),
        ...(tab.customTitle !== undefined ? { customTitle: tab.customTitle } : {}),
        ...(blockPlace && view?.state.scroll ? { scroll: { ...view.state.scroll } } : {}),
        ...(anchorDate !== '' ? { anchorDate } : {}),
      }
      entries.push(entry)
      closedSession.set(closedTabKey(entry), {
        nav: tab.nav,
        view: view ? { state: view.state, viewStates: view.viewStates, layout: view.layout } : null,
        ...(place.kind === 'surface' && place.state !== undefined ? { surfaceState: place.state } : {}),
      })
    }
    if (entries.length > 0) writeClosed(pushClosedTabs(deps.closedTabs.read(), entries))
  }

  function writeClosed(next: ClosedTab[]): void {
    const keep = new Set(next.map(closedTabKey))
    for (const key of [...closedSession.keys()]) if (!keep.has(key)) closedSession.delete(key)
    deps.closedTabs.write(next)
  }

  /** 本库可恢复的名单：又被打开的落点、已经删掉的块不列（撤销删除后它自己会回到名单里） */
  function listClosedTabs(): ClosedTab[] {
    return closedTabsOf(deps.closedTabs.read(), deps.closedTabs.lib()).filter(({ target }) =>
      target.kind === 'surface'
        ? !tabs.some((tab) => tab.place.kind === 'surface' && surfaceRefKey(tab.place.ref) === surfaceRefKey(target.ref))
        : !blockGone(target.id) && !tabs.some((tab) => tabShowsView(tab, target.id, target.feed)),
    )
  }

  /**
   * 重开一张关掉的页签（省略 key ＝ 最近一张），放回原来的位置。
   * 目标块已不在库里：点名要它时说一声；顺次恢复时跳过它、接着恢复上一张。
   */
  function reopenClosedTab(key?: string, onMissing?: () => void): boolean {
    initTabs()
    const named = () => key === undefined ? undefined : deps.closedTabs.read().find((x) => closedTabKey(x) === key)
    const original = named()
    return afterHistory(() => original === named() && reopenAvailable(key, onMissing))
  }

  function reopenAvailable(key?: string, onMissing?: () => void): boolean {
    const list = listClosedTabs()
    const entry = key === undefined ? list.find((x) => !reopening.has(x)) : list.find((x) => closedTabKey(x) === key)
    if (!entry) {
      if (key === undefined && list.length > 0) return true
      onMissing?.()
      return false
    }
    if (reopening.has(entry)) return true
    const session = closedSession.get(closedTabKey(entry))
    const dress = (tab: TabState): void => {
      if (entry.pinned) tab.pinned = true
      if (entry.customTitle !== undefined) tab.customTitle = entry.customTitle
    }
    /** 把关掉时的会话（历史＋位置＋每屏位置表）接到新页签上；不留 doc，块重开时现取 */
    const restoreSession = (tab: TabState): void => {
      if (!session) return
      tab.nav = session.nav
      if (!session.view) return
      if (tab.view) {
        tab.view.state = session.view.state
        tab.view.viewStates = session.view.viewStates
        tab.view.layout = session.view.layout
        return
      }
      const mainEd = deps.getMainEd()
      tab.view = {
        face: 'outline',
        doc: { roots: [], folded: { ...mainEd.doc.folded }, bodyFolded: { ...(mainEd.doc.bodyFolded ?? {}) } },
        shells: [],
        layout: session.view.layout,
        state: session.view.state,
        viewStates: session.view.viewStates,
      }
    }
    if (entry.target.kind === 'surface') {
      const made = makeSurfaceTab(entry.target.ref, session?.surfaceState)
      dress(made)
      restoreSession(made)
      insertReopened(made, entry)
      return true
    }
    const { id, feed } = entry.target
    const plan: ReopenPlan = {
      entry,
      prepare: (tab) => {
        dress(tab)
        if (session) restoreSession(tab)
        else if (entry.scroll && tab.view) tab.view.state = { scroll: { ...entry.scroll }, sel: null }
      },
    }
    const open = (): void => {
      if (blockGone(id)) {
        if (key !== undefined) deps.getApp().toast(t('ui.tabs.closedGone'), 'warn')
        else reopenAvailable(undefined, onMissing)
        return
      }
      if (!kb.needsDoc(id)) openInNewTab(id, feed, plan)
    }
    const read = (then: () => void): void => {
      reopening.set(entry, plan)
      deps.loadDocThen([id], () => { if (takeReopen(plan)) then() })
    }
    if (!kb.needsDoc(id)) open()
    else read(() => {
      // 大文档的首窗只交付根和部分子树。再订阅同一在途读取，等余窗结束；根仍缺失时不自动重试。
      if (kb.get(id) && kb.needsDoc(id)) read(open)
      else open()
    })
    return true
  }

  /** 新 tab 打开一个目标视图；同一个视图已经开着就切过去（一个视图只开一张 tab） */
  function openInNewTab(id: string, feed = false, reopen?: ReopenPlan): boolean {
    /**
     * **新 tab 也是「一屏以这一块为根」**：裸块（按 id 预取的页/标签/引用目标）
     * 的 children 还没读，直接 `makeTab` 会得到只有根行的正文。先补子树再建 tab。
     * 同一块已经在 tab 里时也走这一道：那次装载可能同样缺子树。
     */
    if (kb.needsDoc(id)) {
      deps.loadDocThen([id], whenDocLoaded(kb, id, () => void openInNewTab(id, feed, reopen)))
      return true
    }
    initTabs()
    const existing = tabs.find((tab) => tabShowsView(tab, id, feed))
    if (existing) {
      // 「已经开着、而且就是当前这张」也算打开成功：activateTab 的 false 只说明**没发生切换**，
      // 不是打开失败。装配层拿这个布尔决定要不要施加一次性效果（⌘⇧ 进宽屏），
      // 把它当失败会让「⌘⇧+点当前已开的块」静默丢掉宽屏（T277）。
      if (existing.id !== focusedTabId()) activateTab(existing.id)
      return true
    }
    const b = kb.get(id)
    if (!b) return false
    if (reopen) reopening.set(reopen.entry, reopen)
    const place = (roots: Block[], visible: readonly Block[], shells: readonly ShellCol[] = []): void => {
      warmThen(visible, () => {
        if (reopen && (!takeReopen(reopen) || blockGone(id))) return
        if (!kb.get(id)) return
        // 暖装期间可能已经被另一次打开接走：重认一次，不造第二张同目标 tab
        const dup = tabs.find((tab) => tabShowsView(tab, id, feed))
        if (dup) {
          if (dup.id !== focusedTabId()) activateTab(dup.id)
          return
        }
        const made = makeTabWithRoots(id, feed, roots, shells)
        if (!made) return
        if (reopen) {
          reopen.prepare(made)
          insertReopened(made, reopen.entry)
          return
        }
        tabs.push(made)
        activateTab(made.id)
      }, (committed) => {
        if (!committed && reopen) takeReopen(reopen)
      })
    }
    if (feed && isJournal(b)) {
      const through = reopen?.entry.anchorDate ?? ''
      loadFeedWindow(feedSource(), { anchor: todayISO(), ...(through !== '' ? { through } : {}) }, (r) => {
        const roots = rootsForMany(r.blocks.length > 0 ? r.blocks : [b])
        place(roots, r.blocks.length > 0 ? rootsForMany(r.visible) : [b], r.shells)
      })
    } else {
      const roots = rootsFor(b)
      place(roots, roots)
    }
    return true
  }

  /**
   * 钉住页签上的导航落到别的视图：目标已开在别的页签就切过去（同一视图只开一张 tab），
   * 否则另开一张未钉住的页签；当前钉住页签的文档、位置与历史原样保留。
   */
  function openTargetTabBesidePinned(id: string, feed: boolean): void {
    const existing = tabs.find((tab) => tabShowsView(tab, id, feed))
    if (existing) {
      activateTab(existing.id)
      return
    }
    // 先把钉住页签的实时位置收进它自己，再切走；否则切回来会回到上次捕获的旧位置
    captureActive()
    pushPendingTab(id, feed)
  }

  // 空白或已删的页签让位。删除命令已经选好了落点，不能用 closeTab 再按页签邻位选一次。
  function consumeVacantTab(active: TabState, existing: TabState | undefined, id: string, feed: boolean): boolean {
    const at = tabs.indexOf(active)
    if (active.place.kind !== 'blank') {
      captureActive()
      rememberClosed([{ tab: active, index: at }])
    }
    if (existing) {
      tabs.splice(at, 1)
      if (split()?.hasTab(existing.id)) {
        refillMain(at)
        activateTab(existing.id)
      } else {
        activeTabId = ''
        switchMain(existing)
      }
      return false
    }
    // 原位只复用页签 id，导航和位置表由已关的会话保管。
    tabs[at] = makePendingTab(id, feed, active.id)
    syncNav()
    return true
  }

  /**
   * 打开一张**系统面**（派生/工具面）：在当前页签里导航过去，与打开一页／点链接同一条时间线。
   *
   *   · 已经在这张面 ⇒ 无事可做（面内切页由入口先在面上施加）；
   *   · 空白页签 ⇒ 原地变成这张面（没有状态可记）；
   *   · 钉住页签 ⇒ 原页签不动，目标另开一张未钉住的页签；
   *   · 其余 ⇒ 当前位置压进后退栈、清掉前进栈，当前页签落到这张面。
   * 能不能开由目录守卫（`validSurfaceRef`）说了算；这里不再验第二遍。
   */
  function openSurfacePlace(ref: SurfaceRef): boolean {
    initTabs()
    if (focusExistingAssistant(ref)) return true
    split()?.focusMain()
    const tab = currentTab()
    if (!tab) return false
    if (tab.place.kind === 'surface' && sameCenterPlace(tab.place, { kind: 'surface', ref })) return true
    if (tab.place.kind === 'blank') {
      showSurface(tab, { ref })
      return true
    }
    if (tab.pinned === true) {
      const made = makeSurfaceTab(ref)
      tabs.push(made)
      activateTab(made.id)
      return true
    }
    // 新导航：在途的历史回放作废（旧令牌不许把晚到的块盖到这张面上）
    pendingReplay = null
    pendingRestore = null
    const point = capturePlace(tab)
    if (point) {
      pushBack(tab.nav.back, point)
      tab.nav.forward = []
    }
    showSurface(tab, { ref })
    return true
  }

  /**
   * 离开当前这张面（面自己的「关闭／收起」动作走这一条）：面是位置，离开＝回到打开它之前
   * 那一处（后退一步）；没有来路（空白页签直接变成的面）才关掉这张页签。
   */
  function leaveSurface(): boolean {
    split()?.focusMain()
    const tab = currentTab()
    if (tab?.place.kind === 'surface' && tab.nav.back.length > 0) return historyGo('back')
    return closeTab()
  }

  /**
   * `+`：开一张**空白页签**（没有块、不写库）。
   *
   * 空白页签没有状态（零滚动／光标／历史），所以全局只留一张：已开着就切过去
   * （已是当前 ⇒ 由 UI 闪一下）；从它出发的任何落地占用这一格（见 `setActiveId`／`openSurfacePlace`）。
   */
  function newTab(): boolean {
    initTabs()
    if (!deps.getMainEd()) return false
    split()?.focusMain()
    const existing = tabs.find((tab) => tab.place.kind === 'blank')
    if (existing) {
      if (existing.id !== activeTabId) activateTab(existing.id)
      return true
    }
    captureActive()
    const tab: TabState = { id: `tab-${++tabSeq}`, place: { kind: 'blank' }, view: null, nav: { back: [], forward: [] } }
    tabs.push(tab)
    activeTabId = tab.id
    syncNav()
    loadTab(tab)
    return true
  }

  /** 一张不剩时的收尾：补一张今日并保住被关那张的 id（顶栏按 id 对账，hover 中的行原地更新） */
  let fallbackSeq = 0
  function finishTabFallback(
    preserveId: string,
    id: string,
    feed: boolean,
    roots: Block[],
    shells: readonly ShellCol[] = [],
  ): boolean {
    const tab = makeTabWithRoots(id, feed, roots, shells)
    if (!tab) {
      emitTabs()
      deps.retainMounts?.(liveRootIds())
      return false
    }
    tab.id = preserveId
    tabs.push(tab)
    activeTabId = tab.id
    syncNav()
    loadTab(tab)
    deps.retainMounts?.(liveRootIds())
    return true
  }

  function lastTabFallback(preserveId: string): boolean {
    const token = ++fallbackSeq
    activeTabId = ''
    const today = journalId(todayISO())
    const id = kb.get(today) ? today : deps.getWs().activeId
    const b = kb.get(id)
    if (!b) {
      emitTabs()
      deps.retainMounts?.(liveRootIds())
      return false
    }
    const feed = isJournal(b)
    if (!feed) return finishTabFallback(preserveId, id, false, rootsFor(b))
    /**
     * 等待期间旧 tab 的 DOM 原样留在顶栏（不 emit）——换回同一张 id 时是原地更新，
     * 不会把唯一的页签拆掉再装一次；装好窗口与首屏派生栏才换屏。
     */
    loadFeedWindow(feedSource(), { anchor: todayISO() }, (r) => {
      if (token !== fallbackSeq || tabs.length > 0) return
      const roots = rootsForMany(r.blocks.length > 0 ? r.blocks : [b])
      const visible = r.blocks.length > 0 ? rootsForMany(r.visible) : [b]
      warmThen(visible, () => {
        if (token !== fallbackSeq || tabs.length > 0) return
        finishTabFallback(preserveId, id, true, roots, r.shells)
      })
    })
    return true
  }

  function closeTab(id?: string): boolean {
    initTabs()
    const target = id ?? focusedTabId()
    const idx = tabs.findIndex((x) => x.id === target)
    if (idx < 0) return false
    const wasActive = target === activeTabId
    // 屏上这张的位置还在编辑器里：先收进页签，名单才记得住它停在哪
    if (wasActive) captureActive()
    split()?.capture(target)
    rememberClosed([{ tab: tabs[idx]!, index: idx }])
    split()?.release(target)
    tabs.splice(idx, 1)
    if (tabs.length === 0) return lastTabFallback(target)
    if (wasActive) refillMain(idx)
    else emitTabs()
    deps.retainMounts?.(liveRootIds())
    return true
  }

  /**
   * 批量关闭：**一条路径**，五种关闭只差「留谁」的谓词（钉住的永远留）。
   * 一次摘除、至多一次落点切换——逐张调 closeTab 会每关一张就切一次屏，先闪后收。
   */
  function batchClose(anchorId: string | undefined, mode: 'others' | 'all' | 'left' | 'right'): boolean {
    initTabs()
    let anchorIdx = tabs.findIndex((x) => x.id === (anchorId ?? focusedTabId()))
    if (anchorIdx < 0) anchorIdx = tabs.findIndex((x) => x.id === activeTabId)
    if (anchorIdx < 0) return false
    const survivors: TabState[] = []
    tabs.forEach((tab, idx) => {
      const keep =
        tab.pinned === true ||
        (mode === 'others'
          ? idx === anchorIdx
          : mode === 'left'
            ? idx >= anchorIdx
            : mode === 'right'
              ? idx <= anchorIdx
              : false)
      if (keep) survivors.push(tab)
    })
    if (survivors.length === tabs.length) return false
    const activeSurvives = survivors.some((t) => t.id === activeTabId)
    const preserveId = tabs[anchorIdx]!.id
    if (!activeSurvives) captureActive()
    const leaving = tabs.filter((tab) => !survivors.includes(tab))
    for (const tab of leaving) split()?.capture(tab.id)
    // 位置按「从左到右一张张关」记：第 n 张关掉时左边已少了 n 张，倒着恢复才回得到原来的次序
    rememberClosed(
      tabs
        .map((tab, index) => ({ tab, index }))
        .filter(({ tab }) => !survivors.includes(tab))
        .map(({ tab, index }, n) => ({ tab, index: index - n })),
    )
    for (const tab of leaving) split()?.release(tab.id)
    tabs.splice(0, tabs.length, ...survivors)
    if (!activeSurvives) {
      if (survivors.length === 0) return lastTabFallback(preserveId)
      refillMain(anchorIdx)
    } else {
      emitTabs()
    }
    deps.retainMounts?.(liveRootIds())
    return true
  }

  /** 钉住 ⇄ 取消（位置不动，只翻旗）；批量关闭的谓词先问这面旗 */
  function togglePinTab(id?: string): boolean {
    initTabs()
    const tab = tabs.find((x) => x.id === (id ?? focusedTabId()))
    if (!tab || tab.place.kind === 'blank') return false
    tab.pinned = tab.pinned !== true
    emitTabs()
    return true
  }

  /** 给页签起自定义显示名（空串/全空白恢复默认名）；只动这张页签，不改底层块 */
  function renameTab(id: string | undefined, title: string): boolean {
    initTabs()
    const tab = tabs.find((x) => x.id === (id ?? focusedTabId()))
    if (!tab || tab.place.kind === 'blank') return false
    const cleaned = cleanTabTitle(title)
    if (cleaned === undefined) delete tab.customTitle
    else tab.customTitle = cleaned
    emitTabs()
    return true
  }

  /** 页签拖动排序：只改 `tabs` 数组这一份顺序，激活/固定/内容不动；重画时按 id 复用节点 */
  function moveTab(draggedId: string, targetId: string, place: TabDropPlace): boolean {
    const ids = tabs.map((t) => t.id)
    const next = reorderTabIds(ids, draggedId, targetId, place)
    if (next.every((id, i) => id === ids[i])) return false
    const byId = new Map(tabs.map((t) => [t.id, t] as const))
    tabs.splice(0, tabs.length, ...next.map((id) => byId.get(id)!))
    emitTabs()
    return true
  }

  function cycleTab(dir: -1 | 1): boolean {
    initTabs()
    if (tabs.length < 2) return false
    const at = tabs.findIndex((x) => x.id === focusedTabId())
    if (at < 0) return false
    const next = tabs[(at + dir + tabs.length) % tabs.length]!
    return activateTab(next.id)
  }

  function resetTabs(): void {
    split()?.reset()
    reopening.clear()
    tabs.length = 0
    activeTabId = ''
    tabsReady = false
    tabSeq = 0
    pendingRestore = null
    pendingReplay = null
    skipNextFocus = false
    nav.back = []
    nav.forward = []
    // 换库之后第一屏总是块视图：表面宿主要回到编辑器，别把旧面的身体留在中心
    deps.onSurface?.(null)
    deps.onReader?.(null)
    deps.onFolder?.(null)
    pendingPlay = null
    emitTabs()
  }


  /**
   * 「当前对象」＝ 中心槽持有的那个块（只有中心槽有这个概念）。
   *
   * ⚠️ 它**不只是页**：`journal` 也是中心槽的默认内容；zoom 之后还能是
   *   **任意深度的块**⇒ 必须在**整片森林**里找，不能只看顶层。
   */
  const activeBlock = (): Block => {
    const id = deps.getWs().activeId
    const b = kb.get(id)
    if (b) return b
    const tab = currentTab()
    const shellDate = tab ? tabShellDate(tab) : ''
    if (shellDate !== '') return mkJournalBlock(shellDate)
    return kb.roots()[0] ?? mkJournalBlock(todayISO())
  }

  /**
   * zoom 的面包屑：**派生**，不入库、不物化（不引入焦点栈）。
   * 路径含「当前对象」自己 ⇒ 去掉末尾就是祖先链。
   */
  const activeTrail = (): Block[] => {
    const path = findPath(deps.getWs().blocks, deps.getWs().activeId)
    return path ? path.slice(0, -1) : []
  }
  const activeJournalDate = (): string => {
    const b = activeBlock()
    return isJournal(b) ? journalDate(b) : ''
  }
  /** 页名 ＝ 主别名叶子（没有名字才回落到描述）；空则交给调用方做兜底文案 */
  const pageTitle = (p: Block): string => displayNameOf(p)
  /** 页图标 ＝ 指位链（`iconOf`）：显式 `_icon` 优先，缺省角色默认 file——不再各自兜一份 */
  const pageIcon = (p: Block): string => iconOf(p) ?? ''

  /**
   * **第一个可编辑的行**：journal 的首行是**只读日期**（`contenteditable=false`），
   * 不能接光标 ⇒ 取它的第一个子块。页 / 被 zoom 的块没这个问题：那一行就是页名／正文本身。
   *
   * ⚠️ 为什么抽成一处：冷启动落点、回今日、翻日、zoom 用的是**同一条**规则；
   *    写两份就会立刻分叉（实际发生过：末尾的「首屏落光标」那段还在指首行，
   *    把 `focusFirstBlock` 设好的光标又覆盖回只读日期行）。
   */
  function firstEditableRoot(first: Block | undefined): Block | null {
    if (!first) return null
    if (canWriteText(first)) return first
    const pending = [...liveChildren(first)]
    while (pending.length > 0) {
      const b = pending.shift()!
      if (canWriteText(b)) return b
      pending.unshift(...liveChildren(b))
    }
    return null
  }

  /**
   * **装载边界的可编辑保证**：被装进中心编辑器的 journal 天至少要有一个**看得见**的子块——
   * 日期行只读，没有子块就没有可落光标的地方（「打得开却打不了字」）。
   *
   * 这是**写库**，不是渲染兜底：渲染兜底会让「看到的块」与「库里的块」分叉，
   * 补的块经事务真的进库（一条 `insert`，op 里报它自己的落点）。
   * 所有装载入口共用这一个落点（`loadPage`／日记流增量／演示换库）。
   *
   * ⚠️ 判据是 `hasLiveChildren`，不是 `children.length`：删除是原位软删，块还挂在
   *    `children` 里 ⇒ 用长度判，删空过的天**永远**补不回来（打开一次也补不回来）。
   *    运行时的另一半（删除那一刻就补）在编辑器写入口，见 `BlockEditor` 的落笔格守卫。
   */
  function materializeEditableRoots(roots: readonly Block[]): void {
    for (const r of roots) {
      const mainEd = deps.getMainEd()
      if (isJournal(r) && !hasLiveChildren(r)) run((tx) => tx.insert(mkBlock(''), r.id, 0), mainEd)
    }
  }

  /**
   * 装载一屏（打开页/聚焦/翻日/切视图共用这一个落点）。
   *
   * **视图让位**：单根块若有激活的非大纲视图，正文只画这一行 —— children 由段尾的视图宿主画。
   * 判据从模型派生（`activeView`），不额外存一份「当前是不是表格」：
   * 存了就要在切视图/切页/换库三处同时维护，漏一处就是同一批子块画两遍（或一遍都不画）。
   */
  function loadRoots(roots: Block[], shells: readonly ShellCol[] = []): void {
    invalidateWarm()
    const mainEd = deps.getMainEd()
    const cur = currentTab()
    const tab = cur && cur.place.kind === 'block' ? cur : undefined
    const settleIn = prepareScreen(tab ?? null)
    const view = tab ? ensureView(tab) : null
    // 装载总是落进编辑器 ⇒ 面（若在前）让位；面不在前时这是一次幂等的空操作
    deps.onSurface?.(null)
    /**
     * 任何一次「换这一屏的内容」都回到大纲面：阅读面属于**这一本书**，不是 tab 的
     * 持久属性。漏这一步，回退一步／点链接之后会拿阅读面盖住别的块。
     */
    if (view) view.face = 'outline'
    deps.onReader?.(null)
    deps.onFolder?.(folderOf(tab))
    // 装载边界：空 journal 天在这里补首子块（经事务、一条 op）——
    // 所有「打开」命令共用的唯一归一落点，`rootsFor`／命令层只选择、不写库
    materializeEditableRoots(roots)
    const { renderMounts, renderDrawer } = deps.getPanels()
    deps.setEd(mainEd)
    const only = roots.length === 1 ? roots[0] : undefined
    const viewRootId = only && activeView(only) && !isEmbedBlock(only) ? only.id : ''
    // 折叠态是**视图**的一份：当前 tab 的那份（拿不到 tab 时退回编辑器手上的那份）
    const folded = view ? { ...view.doc.folded } : mainEd.doc.folded
    /**
     * **第二层折叠表同样要跟着装载走**：只带 `folded` 会让「只收身体」的那些行
     * 每次换页／重开都回到展开态（表在 `device` 里，读得到却没人递给编辑器）。
     */
    const bodyFolded = view ? { ...(view.doc.bodyFolded ?? {}) } : (mainEd.doc.bodyFolded ?? {})
    /**
     * **默认看法的显示白名单**（`_defaultDisplayProps`）：单根块自己的那一份。
     * 命名视图激活时它不生效——那批 children 归视图宿主画，默认大纲不是这一屏的看法。
     */
    const defaultDisplay = only && !viewRootId ? ownerDataOfBlock(only).defaultDisplayProps : undefined
    mainEd.loadPage({
      roots,
      folded,
      bodyFolded,
      ...(viewRootId ? { viewRootId } : {}),
      ...(defaultDisplay !== undefined ? { displayProps: defaultDisplay } : {}),
    }, undefined, only?.id, shells)
    if (view) {
      view.doc = mainEd.doc
      view.shells = shells
    }
    // 装载之后才建挂载区：它按**段根**建实例，而段是 `loadPage` 造出来的
    renderMounts()
    renderDrawer()
    /**
     * **返回类导航**在这里恢复位置：`pendingRestore` 由 `setActiveId`／`historyGo`
     * 在装载前放下，这里取走即清。恢复过就跳过调用方随后的 `focusFirstBlock`——
     * 否则会先闪到顶部再跳回，用户看到的是「回顶部了一下」。
     */
    const restore = pendingRestore
    pendingRestore = null
    if (restore) {
      mainEd.restoreViewState(restore.state, { focus: restore.focus, fallbackCaret: restore.fallbackCaret })
      skipNextFocus = true
      // 调用方若接着调 `focusFirstBlock`（同一条命令同步路径），它会看到这一拍；
      // 若没有调（左槽打开页），这一拍后清掉，别让标记留到下一次无关的聚焦。
      queueMicrotask(() => {
        skipNextFocus = false
      })
    } else {
      skipNextFocus = false
    }
    emitTabs()
    settleIn()
    deps.onLoaded?.()
  }

  /**
   * 页与日记**共用同一份依赖**（`PageDeps`）：两者都是「一块 ＋ 一棵子树」，
   * 只是角色不同 ——各给一套依赖就会立刻出现两条分叉的实现路径（要消灭的正是这个）。
   *
   * ⚠️ 依赖一律是**读函数**而不是值：库会被 `loadState` 整体替换，传值会拿到过期快照。
   */
  /**
   * 删除/落点判据找得到目标行的那台编辑器：镜像岛根行指向外层宿主行时，
   * 宿主住在外层编辑器的 doc 里；子块与普通行仍留在当前活动编辑器。
   */
  const editorOwning = (id: string): BlockEditor => {
    const ed = deps.getEd()
    if (locate(ed.doc, id) !== null) return ed
    const owner = ed.embedHostId === id ? ed.embedOwner : undefined
    return owner && locate(owner.doc, id) !== null ? owner : ed
  }

  const pageDeps: PageDeps = {
    kb,
    loadDocThen: deps.loadDocThen,
    feedGeometry,
    isFeedView: () => paneTab() === null && isFeedView(),
    warmThen: (hosts, commit, settled) => warmThen(hosts, commit, settled),
    // 命令层与其它命令域共用装配层唯一的 runTx：撤销条目、按 op 形状的结构重载、
    // 行重画与落盘排期都在那里；这里不再另写一份（少了结构重载时，删块只改模型、
    // 屏幕要等下次重开才变）。
    run: (fn, opts) => deps.commandRun(fn, opts),
    removeBlock: (id) => {
      // 删除：整棵子树原位标记（软删）。打标记由事务那一份实现负责（一条 op，只落操作根）。
      // ⚠️ 走 `pageDeps.run`（**带撤销条目**），不是注入的 `deps.run`——后者只跑事务、
      //    不记快照 ⇒ 删除成功但 ⌘Z 撤不回来（与 `moveBlock` 同一条坑，见下）。
      pageDeps.run((tx) => tx.remove(id))
    },
    /**
     * 摘行（机制一）：这块在**当前这一屏**里就交给编辑器删 —— 光标、空位、
     * 装载根收尾都是视图的事，命令层不该知道。摘不到（不在这一屏、或有身份的装载根）
     * 返回 false，由删除那一份换库级软删。
     */
    spliceOut: (id) => {
      const ed = editorOwning(id)
      if (locate(ed.doc, id) === null) return false
      if (ed !== deps.getEd()) deps.setEd(ed)
      return ed.struct.remove(id)
    },
    /**
     * 派生面（根＝结果集）里的**唯一根**：删除不该摘行（摘行会给它补一块空根，
     * 那块是**真落进库**的），也不该换根（换根会把中心抢过去）。判据落在**当前活动
     * 编辑器**上——删的是哪一台里的那一行，就按那一台的根算。`allowRootRemove`
     * 关掉的岛（侧槽窗口的钉锚）不在此列：那类面的收尾是关窗，不是删块。
     */
    derivedRoot: (id) => {
      const ed = editorOwning(id)
      return (
        ed.structuralScope === 'roots' &&
        ed.allowRootRemove &&
        ed.doc.roots.length === 1 &&
        ed.doc.roots[0]?.id === id
      )
    },
    /** 判据只有一份：在编辑器上（`soleDayOf` 与 `keepWritableSlots` 同源） */
    soleDayOf: (id) => editorOwning(id).soleDayOf(id),
    insertBlock: (block, parentId, index) => {
      // 与 `removeBlock` 对称的结构写入口：插一棵子树（含自带的首子块），
      // op 由事务产出——每个后代报它们自己的 parent/index，换库后行行有落点。
      // 撤销条目同上：创建与删除都必须一步撤回。
      pageDeps.run((tx) => tx.insert(block, parentId, index))
    },
    moveBlock: (blockId, parentId, index) => {
      /**
       * 一次移动 = **一条** `block.upsert{parent,index}`（`tx.move` 就是这么发的）。
       * 拆成「先删后插」会让 ⌘Z 只回一半，也会让指向这块的引用在中间那一刻指向空。
       *
       * ⚠️ 走 `pageDeps.run`（**带撤销条目**），不是注入的 `deps.run`：
       *    后者只跑事务、不记快照 ⇒ 移动能成功但 ⌘Z 撤不回来。
       *    「搬了回不去」比「搬错了」更糟，而它不会报错，只在用户按 ⌘Z 时显形。
       */
      pageDeps.run((tx) => tx.move(blockId, parentId, index))
    },
    // 打标签的落点：**当前光标那一块**（正文 vs 反链 footer 会切换 ⇒ 每次现取活动编辑器）
    caretBlockId: () => deps.getEd().focusBlockId() ?? deps.getEd().rows()[0]?.block.id ?? null,
    /**
     * 写块属性走装配层这一条路：撤销条目、索引失效、通知其他视图、重画这一行、落盘
     * 都在 `writeProps` 那一处。这里只做转发。
     *
     * ⚠️ **不要再包一层补重画**：重画是「改这一块的属性」的固有部分（那一行的
     *    别名头、身份图标、gutter 标记都由 props 派生），不是某个调用方记得要加的一步。
     *    上面那样包过一次，属性命令那条路径就漏了，表现为「加了属性、模型有了、屏幕没变」。
     */
    write: writeProps,
    activeId: () => {
      const pane = paneTab()
      return (pane && pane.place.kind === 'block' ? pane.place.id : null) ?? deps.getWs().activeId
    },
    activeJournalDate,
    setActiveId: (id, view): boolean => {
      /**
       * **记录导航历史**：只有「真的换了落点（或视图形态）」且旧块落点还在森林里才记。
       * 历史回放由 `pendingReplay` 令牌识别（不看瞬时布尔）：回放期间不再入栈，
       * 否则前进/后退会自己套自己。
       *
       * 位置状态在这里捕获（旧视图还在屏幕上）：
       *   · 历史点存**快照**（回放时要回到离开那一刻）；
       *   · 当前 tab 的 `viewStates` 也存一份（直接返回时用它最后一次的位置）。
       * 从面落点导航到块，同样把面（连同面内位置）压进后退栈。
       */
      initTabs()
      const feed = view?.feed === true
      const inPane = paneTab()
      if (inPane?.place.kind === 'block' && !feed) {
        navigatePane(inPane.id, id)
        return false
      }
      const active = currentTab()
      if (!active) return false
      if (inPane && tabShowsView(active, id, feed)) {
        activateTab(active.id)
        return false
      }
      split()?.focusMain()
      /**
       * 回放令牌只在 `id`／`feed` 都对上时消费；对不上说明用户在回放装载期间又发起了
       * 新的导航 ⇒ 旧回放作废（不然新导航会被当成回放吞掉入栈，旧恢复意图还会串过去）。
       */
      const isReplay = pendingReplay !== null && pendingReplay.id === id && pendingReplay.feed === feed
      if (pendingReplay !== null && !isReplay) {
        pendingReplay = null
        pendingRestore = null
      }
      /**
       * 中心导航的唯一落点判据（`centerNavPlan`）：
       *   · 空白或已删的页签 ⇒ 目标原地占这一格，目标已开着则收掉这一格再切过去；
       *   · 目标视图已在别的页签开着 ⇒ 切过去，当前页签原样留在后台（一个视图只有一张 tab）；
       *   · 未钉住的页签（块或面）⇒ 在当前页签里换内容或刷新；面落点进后退栈；
       *   · 当前页签被钉住且目标不是它自己 ⇒ 原页签文档/位置/历史原样不动，另开一张未钉住的页签。
       *
       * 返回 `false` ⇒ 已切到承载目标视图的既存页签：调用方的 `loadPage` 与后续刷新必须跳过，
       * 否则会把那张页签的文档/位置重新装载一遍。
       */
      const existing = tabs.find((tab) => tab.id !== activeTabId && tabShowsView(tab, id, feed))
      if (active.place.kind === 'blank' || tabGone(active)) {
        if (!consumeVacantTab(active, existing, id, feed)) return false
      } else if (existing) {
        activateTab(existing.id, zoomMotion(active.place, existing.place))
        return false
      } else {
        const plan = centerNavPlan(
          active.place.kind === 'block'
            ? { kind: 'block' as const, activeId: active.place.id, feed: active.place.feed, pinned: active.pinned === true }
            : { kind: 'surface' as const, pinned: active.pinned === true },
          { id, feed },
        )
        if (plan === 'fork') openTargetTabBesidePinned(id, feed)
      }
      const tab = currentTab()
      if (!tab) return false
      // 导航入栈（回放不入栈）：只有真的换了落点才记；旧块落点已删除就不值得退回去
      if (!isReplay) {
        const place = tab.place
        const same = place.kind === 'block' && sameCenterView({ id: place.id, feed: place.feed }, { id, feed })
        const lost = place.kind === 'block' && findInForest(deps.getWs().blocks, place.id) === undefined
        if (!same && !lost) {
          const point = capturePlace(tab)
          if (point) {
            pushBack(tab.nav.back, point)
            tab.nav.forward = []
          }
        }
      }
      /**
       * 恢复意图：
       *   · 历史回放 ⇒ 用令牌里的快照（没有快照也不读「视图最后位置」，旧行为退回首行）；
       *   · `'saved'` ＝ 回到这个视图的最后位置（面包屑／左槽页／翻日）；
       *   · `'none'`  ＝ 明确从顶部开始（新建页）。
       */
      const viewSync = tab.view
      if (isReplay) {
        pendingRestore = pendingReplay!.restore ? { ...pendingReplay!.restore } : null
        pendingReplay = null
      } else if (view?.restore === 'saved' && viewSync) {
        const saved = viewSync.viewStates.get(viewKey(id, feed, activeViewRootId(id)))
        pendingRestore = saved
          ? { state: saved, focus: view.focusRestore !== false, fallbackCaret: view.fallbackCaret === true }
          : null
      } else if (view?.restore === 'none') {
        pendingRestore = null
      }
      tab.place = { kind: 'block', id, feed }
      deps.getWs().activeId = id
      emitTabs()
      return true
    },
    // 面／空白落点不是块视图：隐藏编辑器里的上一份根不作数（否则「聚焦同一块」会早退成没反应）
    rootIds: () => {
      const inPane = paneTab()
      if (inPane) return inPane.place.kind === 'block' ? [inPane.place.id] : []
      const cur = currentTab()
      if (cur && cur.place.kind !== 'block') return []
      return deps.getMainEd().doc.roots.map((b) => b.id)
    },
    replayFeedThrough: () => pendingReplay?.through ?? '',
    // 日记流装载的视图配置：偏好只读（写入走 core.journal/feed-layout），编辑器由装配层持有
    feedLayoutPref: () => deps.prefs().feedLayout,
    applyLayout: (mode) => {
      layMain(mode)
      // 排列换了＝折叠摘要的口径也换了：只重算那一行，不重建 tab/body、不抢焦点
      deps.getPanels().refreshMountSummaries()
    },
    setShells: (cols) => {
      deps.getMainEd().setShells(cols)
    },
    shellCols: () => deps.getMainEd().shellCols,
    focusDay: (date) => {
      const mainEd = deps.getMainEd()
      const target = firstEditableRoot(mainEd.doc.roots.find((b) => b.id === journalId(date)))
      mainEd.focusSelf()
      if (target) mainEd.placeCaretAndFocus(target.id, 0)
      if (!mainEd.caretInWritableTx()) mainEd.focusFirstWritable()
    },
    loadPage: (roots, shells) => {
      loadRoots(roots, shells)
    },
    /**
     * 重装当前这一屏（根不变）。
     *
     * 用途：切视图之后**装载形状**变了 —— 有激活视图时正文只画根行、children 交给视图宿主，
     * 切回大纲又要把子树放回正文。走同一条 `loadRoots` 才不会出现「两种重装」。
     */
    reloadPage: () => {
      loadRoots(deps.getMainEd().doc.roots.slice())
    },
    flush: () => {
      syncSections()
      saveNow()
    },
    saveNow,
    scheduleSave,
    refreshList: () => renderDocks(),
    refreshTitle: () => deps.syncCrumbs(),
    focusFirstBlock: () => {
      /**
       * 本次装载已经恢复了位置 ⇒ 不要再把光标放回首块（那会先闪到顶部，
       * 并且把「只滚没点」的返回变成「光标被拽到页首」）。
       */
      if (skipNextFocus) {
        skipNextFocus = false
        return
      }
      const mainEd = deps.getMainEd()
      /**
       * 首行是**当前对象自己**（页／日记／被聚焦块都是正文第一行）。
       *
       * ⚠️ 但 **journal 的首行是只读日期**⇒ 光标落到它的**第一个子块**。
       *    否则「回今日」后光标停在一个不可编辑的行上，用户以为打不了字。
       *    page / 被 zoom 的块没这个问题：那一行就是可编辑的页名／正文本身。
       * ⚠️ **先 focus 再 placeCaret**：反过来的话 `focus()` 会把光标重置到容器开头
       *    （Contenteditable 的默认行为），实测表现为「光标停在只读的日期行上」。
       */
      if (mainEd.doc.roots.length === 0) return
      // 首块可写但可能此刻不可见（折叠/筛选/虚拟化窗口外）：按**可见可写行**落点，
      // 落不下时不把焦点丢在容器上（contenteditable 会在起始处画一条假光标）。
      mainEd.focusFirstWritable()
    },
    openInDock: (id) => deps.openInDock(id),
    openPropertiesDrawer: (id) => deps.openPropertiesDrawer(id),
    openInNewTab: (id, feed) => openInNewTab(id, feed),
    focusBlock: (blockId, offset = 0) => {
      const mainEd = deps.getMainEd()
      deps.setEd(mainEd)
      // 换块聚焦先结掉上一块的编辑期（与 `app.focusBlock` 同一条判据）
      const prev = mainEd.sel?.aBlock ?? mainEd.caretBlock()
      if (prev && prev !== blockId) mainEd.commitEdit(prev)
      mainEd.focusSelf()
      mainEd.focusAt(blockId, offset)
    },
    ensureDockCard: (side, id) => deps.ensureDockCard(side, id),
    toast: (text, kind) => deps.getApp().toast(text, kind),
    nameTaken: (id, name, holder) => deps.getApp().nameTaken(id, name, holder),
    // 后果性操作的确认框：与删除标签确认同一条会话原语（删除页/天是「带走整棵子树」的动作）
    confirm: (o) => layers.confirm(o),
    openRefPicker: (rows, onPick, title) =>
      layers.openMenu({
        rows,
        anchor: () => deps.getEd().caretRect(),
        title: title ?? t('menu.title.refPicker'),
        width: MENU_WIDTHS.standard,
        searchable: true,
        focusSearch: true,
        emptyText: t('ui.refPicker.empty'),
        onPick:
          onPick ??
          ((row, mods) => {
            /**
             * 页行按 `⇧↵` ＝ **插入并命名**：先问这一处显示什么，再带着 anchor 一次插入。
             * 同一行 `↵` 不变（普通插入），所以常用路径不多一步。
             */
            if (mods.shiftKey && row.pick?.kind === 'page') {
              const pick = row.pick
              promptRefName(layers, {
                base: pick.name,
                anchor: deps.getEd().caretRect(),
                onAdopt: (anchor) =>
                  deps.getRegistry().invoke(
                    'core.editor/insert-page-ref',
                    { pageId: pick.id, ...(anchor === '' ? {} : { anchor }) },
                    'menu',
                    uiCtx(),
                  ),
                // 选择器已经关掉；取消命名＝这次不插（与 `@` 第一段的 Esc 同一口径）
                onCancel: () => {},
              })
              return
            }
            /**
             * 行自带 `command` ＋ `args` 就分发那条命令；没带 `command` 的行
             * （页/标签引用候选）按引用插入这条走。分发而不是在调用方手写插入：
             * 命令路径里有撤销条目与重排，手写的那份只写模型不画 —— 「点了没反应」。
             */
            const args = (row.args ?? {}) as Record<string, unknown>
            deps
              .getRegistry()
              .invoke(row.command ?? 'core.editor/insert-page-ref', args, 'menu', uiCtx())
          }),
      }),
    pageTitle,
    pageIcon,
    openDatePicker: (onPick) =>
      /**
       * 自由内容浮层（不是菜单）：日历没有「一行一个候选」的形状。
       * 选中即关；`onPick` 省略 ＝ 回命令面插引用（与 `openRefPicker` 的默认分发同一条分工）。
       */
      layers.openPopover(
        (host) => {
          // 与抬头快跳同一副外壳（见 .popover.datepick-pop 的复位）：日期选择只有一个脸
          host.classList.add('datepick-pop')
          host.appendChild(
            datePicker({
              onPick: (date) => {
                layers.closePopover()
                if (onPick) {
                  onPick(date)
                  return
                }
                deps.getRegistry().invoke('core.editor/insert-date-ref', { date }, 'menu', uiCtx())
              },
            }),
          )
        },
        () => deps.getEd().caretRect(),
      ),
  }

  /**
   * 前进 / 后退：从栈里取一个**仍然存在**的落点，回到那儿。
   *   · 块落点走「聚焦到此块」那条命令（`zoomTo`）：zoom、面包屑、链接点击、历史回放
   *     必须是**同一条**换落点路径（刷新列表/标题/面包屑/落盘都在里面）；再写一份就分叉了。
   *     这里直接用 `zoomTo`（`focus-block` handler 也是转给它）是为了拿完成回调：
   *     工作集补读、暖装和日记流体窗口都可能晚于这次调用返回，回放令牌必须活到那次
   *     `setActiveId`／`loadRoots` 真正消费它（否则回放会被记成新历史、前进栈被清）。
   *   · 面落点直接在当前页签里落回去：面内位置按历史点快照回放。
   */
  function historyGo(dir: 'back' | 'forward'): boolean {
    initTabs()
    return afterHistory(() => replayHistory(dir))
  }

  function replayHistory(dir: 'back' | 'forward'): boolean {
    const inPane = paneTab()
    if (inPane) return paneHistory(inPane, dir)
    const tab = currentTab()
    if (!tab || tab.place.kind === 'blank') return false
    const from = dir === 'back' ? tab.nav.back : tab.nav.forward
    const to = dir === 'back' ? tab.nav.forward : tab.nav.back
    const pinned = tab.pinned === true
    /** 把离开的这一处快照压进反向栈（钉住页签的历史只读：不改栈） */
    const pushLeaving = (): void => {
      if (pinned) return
      const leaving = capturePlace(tab)
      if (leaving) to.push(leaving)
    }
    const replayBlock = (point: BlockNavPoint): void => {
      pushLeaving()
      /**
       * 历史点带回离开那一刻的 `state`：
       *   · 有选区 ⇒ 回放时把焦点与光标一起交回正文；
       *   · 只是浏览（`sel === null`）⇒ 只回视口，不凭空造光标，也不抢焦点。
       * 没有 `state` 的旧历史点退回旧行为（`focusFirstBlock`）。
       * `through` 是日记流回放时的锚点日：装载窗口要装到那一天，旧视口位置才在屏上。
       */
      const token: PendingReplay = {
        id: point.id,
        feed: point.feed,
        restore: point.state
          ? { state: point.state, focus: Boolean(point.state.sel) || hasMirrorFocus(point.state), fallbackCaret: false }
          : null,
        through: point.feed ? (point.anchorDate ?? '') : '',
      }
      pendingReplay = token
      pendingRestore = null
      deps.getApp().zoomTo(point.id, point.feed, undefined, () => {
        if (pendingReplay !== token) return
        // 目标无效／已有页签切走／装载失败：没有 loadRoots 消费它，别把回放意图留给下一次导航
        pendingReplay = null
        pendingRestore = null
      })
      scheduleBadge()
    }
    const replaySurface = (point: SurfaceNavPoint): void => {
      if (focusExistingAssistant(point.ref)) return
      if (pinned) {
        // 钉住页签的历史栈只读：回放出的目标另开一张未钉住的页签，自带一份空历史
        const made = makeSurfaceTab(point.ref, point.state)
        const at = tabs.indexOf(tab)
        if (at < 0) return
        tabs.splice(at + 1, 0, made)
        activateTab(made.id)
        emitTabs()
        return
      }
      pushLeaving()
      showSurface(tab, point)
      scheduleBadge()
    }
    const source = pinned ? [...from] : from
    const startingLength = from.length
    const scanHistory = (): boolean => {
      while (source.length > 0) {
        const point = source.pop()!
        if (point.kind === 'surface') {
          if (tab.place.kind === 'surface' && sameCenterPlace(tab.place, point)) continue
          replaySurface(point)
          return true
        }
        // 同 id 但形态不同（feed ↔ 单日）也是一次真实导航，不能跳过
        if (tab.place.kind === 'block' && point.id === tab.place.id && point.feed === tab.place.feed) continue
        const inForest = findInForest(deps.getWs().blocks, point.id) !== undefined
        if (!inForest && deps.kb.isLoaded(point.id)) continue // 已装载还找不到 ⇒ 真被删了：跳过，别把人送到空处
        if (!inForest) {
          // 工作集装载下「不在森林」可能是没装：先补读，再用当前导航上下文决定是否回放。
          const originPlace = tab.place
          const originNavSeq = navSeq
          if (!pinned) from.push(point)
          deps.loadDocThen([point.id], () => {
            if (navSeq !== originNavSeq || currentTab() !== tab || !tabs.includes(tab) || tab.place !== originPlace) return
            const loadedInForest = findInForest(deps.getWs().blocks, point.id) !== undefined
            if (!loadedInForest && !deps.kb.isLoaded(point.id)) {
              console.warn('[doc] history target still missing; skip:', point.id)
              return
            }
            if (!pinned) {
              if (from.at(-1) !== point) return
              from.pop()
            }
            if (!loadedInForest) {
              scanHistory()
              return
            }
            replayBlock(point)
          })
          return true
        }
        replayBlock(point)
        return true
      }
      if (from.length !== startingLength) emitTabs()
      return false
    }
    return scanHistory()
  }

  /**
   * **打开这本书的阅读面**：书 tab 没开就开、已开就切过去，然后把这张 tab 翻到第二个面。
   *
   * 与 `openInNewTab` 共用同一份去重（一个视图只开一张 tab）；面不参与去重——
   * 同一块的两张 tab 是去重要消灭的东西，面正是为此存在。
   */
  function openReader(id: string, locator?: CiteLocator): boolean {
    initTabs()
    if (kb.needsDoc(id)) {
      // 裸块（按 id 预取的页/标签/引用目标）的 children 还没读：先补子树再开
      deps.loadDocThen([id], whenDocLoaded(kb, id, () => void openReader(id, locator)))
      return true
    }
    const existing = blockTab(id)
    split()?.focusMain()
    if (existing) bringToMain(existing.id)
    else if (!openInNewTab(id, false)) return false
    const tab = currentTab()
    if (!tab || tab.place.kind !== 'block' || tab.place.id !== id) return false
    const view = ensureView(tab)
    // 进面之前先把编辑器位置收进 view：回大纲时原位恢复
    if (view.face !== 'reader') {
      captureActive()
      view.face = 'reader'
    }
    deps.onReader?.({ blockId: id, ...(locator ? { locator } : {}) })
    return true
  }

  const hasMirrorFocus = (state: ViewState): boolean =>
    Boolean((state.mirrors && Object.keys(state.mirrors).length > 0) || state.tagNav)

  /** 回大纲面（Esc／抬头返回键共用）。当前不在阅读面 ⇒ `false`（不假装成功） */
  function closeReader(): boolean {
    const tab = currentTab()
    if (!tab || tab.place.kind !== 'block' || !tab.view || tab.view.face !== 'reader') return false
    const view = tab.view
    view.face = 'outline'
    deps.onReader?.(null)
    deps.getMainEd().restoreViewState(view.state, { focus: hasMirrorFocus(view.state), fallbackCaret: false })
    return true
  }

  /**
   * **打开视频（原地播放层）**：与阅读面同一条 tab 去重。
   * 先把这块的视图装上前台；真正开层在 `flushPlay`（装载完成、行挂出来之后），
   * 否则原地贴位找不到那一行会被播放层当成滚走而缩成小窗。
   */
  function openPlayer(id: string, at?: number): boolean {
    initTabs()
    if (kb.needsDoc(id)) {
      deps.loadDocThen([id], whenDocLoaded(kb, id, () => void openPlayer(id, at)))
      return true
    }
    pendingPlay = { blockId: id, ...(at !== undefined ? { at } : {}) }
    const existing = blockTab(id)
    split()?.focusMain()
    if (existing) {
      bringToMain(existing.id)
      const tab = currentTab()
      if (tab && tab.place.kind === 'block' && tab.place.id === id) {
        if (tab.view?.face === 'reader') closeReader()
        flushPlay(tab)
      }
      return true
    }
    if (!openInNewTab(id, false)) {
      pendingPlay = null
      return false
    }
    return true
  }

  /** 当前块 tab 是不是停在阅读面（Esc 的 `when` 与诊断用） */
  function readerFaceBlock(): string | null {
    const tab = currentTab()
    return tab && tab.place.kind === 'block' && tab.view?.face === 'reader' ? tab.place.id : null
  }

  return {
    pageDeps,
    activeBlock,
    activeTrail,
    pageTitle,
    nav,
    historyGo,
    firstEditableRoot,
    materializeEditableRoots,
    // —— tab（装配层画 tab 条、命令层开/关/切换）——
    initTabs,
    isFeedView,
    feedGeometry,
    resetTabs,
    listTabs,
    activateTab,
    openInNewTab,
    /** 打开一张系统面（派生/工具面）：在当前页签里导航过去（和打开一页同一条时间线） */
    openSurfacePlace,
    /** 离开当前这张面：有来路后退一步，没有来路才关页签 */
    leaveSurface,
    /** 还被哪些面引用着（当前落点或历史栈）：表面宿主按它决定拆不拆面实例 */
    liveSurfaceRefs,
    newTab,
    closeTab,
    listClosedTabs,
    reopenClosedTab,
    closeOtherTabs: (id?: string) => batchClose(id, 'others'),
    closeAllTabs: () => batchClose(undefined, 'all'),
    closeLeftTabs: (id?: string) => batchClose(id, 'left'),
    closeRightTabs: (id?: string) => batchClose(id, 'right'),
    togglePinTab,
    renameTab,
    moveTab,
    /** 块 tab 的第二个面：打开书／回大纲／问「现在是不是阅读面」 */
    openReader,
    closeReader,
    readerFaceBlock,
    openPlayer,
    nextTab: () => cycleTab(1),
    prevTab: () => cycleTab(-1),
    canGoBack: () => (focusedHistory()?.back.length ?? 0) > 0,
    canGoForward: () => (focusedHistory()?.forward.length ?? 0) > 0,
    /** 分屏装配要的页签面（状态仍只在这里，分屏只读它、换它露在哪） */
    splitTabs: {
      mainId: () => activeTabId,
      assistantId,
      assistantPage,
      isAssistant: (id: string) => assistantId() === id,
      ensureAssistant: (): string => {
        const existing = assistantId()
        if (existing !== null) return existing
        const tab = makeSurfaceTab({ kind: 'utility', face: 'assistant' })
        tabs.push(tab)
        return tab.id
      },
      shown: tabShown,
      existingBlock: (blockId: string) => blockTab(blockId)?.id ?? null,
      restoreSide: (blockId: string): string | null => {
        const b = kb.get(blockId)
        if (!b || isDeleted(b)) return null
        const existing = blockTab(blockId)
        if (existing) return existing.id !== activeTabId && paneCapable(existing) ? existing.id : null
        const tab = makeTabWithRoots(blockId, false, rootsFor(b))
        if (!tab || !paneCapable(tab)) return null
        tabs.push(tab)
        return tab.id
      },
      ids: () => tabs.map((tab) => tab.id),
      info: (id: string): TabInfo | null => listTabs().find((tab) => tab.id === id) ?? null,
      capable: (id: string) => paneCapable(tabs.find((tab) => tab.id === id)),
      /** 以下文档读写口只对块落点有效。 */
      blockIdOf: (id: string): string | null => {
        const tab = tabs.find((x) => x.id === id)
        return tab?.place.kind === 'block' ? tab.place.id : null
      },
      docOf: (id: string): Doc | null => {
        const tab = tabs.find((x) => x.id === id)
        return tab?.place.kind === 'block' && tab.view ? tab.view.doc : null
      },
      setDoc: (id: string, doc: Doc): void => {
        const tab = tabs.find((x) => x.id === id)
        if (tab?.place.kind === 'block' && tab.view) tab.view.doc = doc
      },
      stateOf: (id: string): ViewState | null => {
        const tab = tabs.find((x) => x.id === id)
        return tab?.place.kind === 'block' && tab.view ? tab.view.state : null
      },
      setState: (id: string, state: ViewState): void => {
        const tab = tabs.find((x) => x.id === id)
        if (tab?.place.kind === 'block' && tab.view) tab.view.state = state
      },
      navOf: (id: string): TabNav | null => {
        const tab = tabs.find((x) => x.id === id)
        return tab?.place.kind === 'block' ? tab.nav : null
      },
      paneHistory: (id: string, dir: 'back' | 'forward') => {
        const tab = tabs.find((x) => x.id === id)
        return tab?.place.kind === 'block' && afterHistory(() => tabs.includes(tab) && paneHistory(tab, dir))
      },
      captureMain: () => void captureActive(),
      showInMain: (id: string) => {
        const tab = tabs.find((x) => x.id === id)
        if (tab && id !== activeTabId) switchMain(tab)
      },
      blankInMain: () => void newTab(),
      /** 块页签指向的块已经没了 */
      gone: (id: string) => tabGone(tabs.find((x) => x.id === id)),
    },
    /** 块改名/切换后 tab 标题要跟上（装配层的 change 钩子调它） */
    refreshTabs: emitTabs,
  }
}
