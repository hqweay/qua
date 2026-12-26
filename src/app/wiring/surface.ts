/**
 * 中心表面宿主：派生/工具面的身体住这里，与 `#scroll`（编辑器）二选一可见。
 *
 * 分工：**当前哪个落点在前**归 tab 状态层（`wiring/pages`），它经由 `show`/`hide`
 * 说话；这里只管「把当前这张面的身体画出来」与**面内位置的快照**（设置哪一节、
 * 搜索词、日历哪一天）：面是 tab 的一个落点，历史回放要落在离开那一刻的同一页。
 *
 * 身体的产地与侧槽**同一份**：派生卡的渲染分支在这里与 `wiring/docks` 各有一个
 * case，但身体构造函数共用（回收站 = `ui/dock-content` 的 `TrashCard`，两处
 * 各持一台持久实例对账）——两处各造一份渲染器就会出现两种回收站。
 * 工具面（搜索、设置）与日历是**有状态的组件**：切到别的落点只是停放（`park`），
 * 切回来还在原来那一栏、那个词、那一天；当前落点与前进/后退栈都不再引用它才真的拆（`retain`）。
 */
import { type CalendarMode, type CenterBodyRef, type SettingsSection, type SurfacePlaceState, type SurfaceRef } from '../../core/index.ts'
import type { Registry } from '../../core/commands/index.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import { TrashCard, type DockContentDeps } from '../../ui/dock/dock-content.ts'
import { CenterCalendarFace, type CenterCalendarDeps } from '../../ui/views/calendar-face.ts'
import { NewTabFace, type NewTabFaceDeps } from '../../ui/views/newtab-face.ts'
import { syncChildren } from '../../view/reconcile.ts'
import { whenDocLoaded } from '../doc-load.ts'
import { SearchFace, type SearchFaceDeps } from '../../ui/search/search-face.ts'
import { SettingsFace, type SettingsFaceDeps } from '../../ui/settings/settings-face.ts'
import { ReaderFace, type ReaderFaceDeps } from '../../ui/reader/reader-face.ts'
import type { FolderFace } from '../../ui/library/folder-face.ts'
import type { Chrome } from '../../ui/chrome/chrome.ts'
import type { CiteLocator } from '../../core/relations/cite.ts'

export interface SurfaceDeps {
  kb: MemoryKb
  getRegistry: () => Registry
  /** 恢复之后槽里的回收站卡要跟上（同一份数据的两个尺寸） */
  renderDocks: () => void
  getChrome: () => Chrome
  /** 回收站清空的确认框（`Layers.confirm`；浮层原语归装配入口，与 toast 同一条理由） */
  /** 预览展开前补齐子树（与侧槽窗口同一条通用装载口） */
  ensureDoc: (ids: readonly string[], then: () => void) => void
  confirm: (o: {
    title: string
    body: string
    confirmLabel: string
    danger: boolean
    onConfirm: () => void
  }) => void
  /** 搜索面的依赖（引擎/打开/晋升/复制——全在装配层，面自己不认识 app） */
  searchDeps: () => SearchFaceDeps
  /** 设置面的依赖（偏好/命令面/写键位——同样全在装配层） */
  settingsDeps: () => SettingsFaceDeps
  /** 阅读面的依赖（书字节/进度/摘录／回大纲——同样全在装配层） */
  readerDeps: () => ReaderFaceDeps
  /** 资料库的文件夹页（块、写入与打开全在装配层） */
  mountFolder: (folderId: string) => FolderFace
  /** 中心日历面的依赖（系统日历记录/打开/日期选择/设置入口） */
  calendarDeps: () => CenterCalendarDeps
  /** 空白页签起步面的依赖（动作表与执行全在装配层） */
  newTabDeps: () => NewTabFaceDeps
  /** 闪卡面：全应用一台，页签只是它的落脚处 */
  cards: { mount: (host: HTMLElement) => void; park: () => void; closed: () => void }
  /** 助手的单一会话视图挂到中心表面；返回值在切走/关闭表面时把视图收回隐藏位 */
  mountAssistant: (host: HTMLElement) => () => void
}

/** 中心这一刻在前的「面」：系统面、空白页签的起步面，或块落点的阅读／文件夹面 */
type CenterFace =
  | CenterBodyRef
  | { kind: 'reader'; block: string; locator?: CiteLocator }
  | { kind: 'folder'; block: string }

export function setupSurface(deps: SurfaceDeps) {
  let current: CenterFace | null = null
  /** 阅读面实例：同一本书在前期间活着；换书/回大纲就收掉（位置住设备进度，不住实例） */
  let readerFace: ReaderFace | null = null
  let readerBook = ''
  /** 文件夹页实例：同一个文件夹在前期间活着（悬停弹簧、搜索词不丢），换一个就重建 */
  let folderFace: FolderFace | null = null
  let folderBlock = ''
  /** 搜索面实例：页签开着就留着，切走时从屏上摘下（词、列表、选中都在） */
  let searchFace: SearchFace | null = null
  /** 设置面实例：同一条寿命；回来时偏好现读，停在离开时那一栏 */
  let settingsFace: SettingsFace | null = null
  /** 助手表面挂载的清理器：表面让位时把同一会话视图收回（会话本身不销毁） */
  let assistantCleanup: (() => void) | null = null
  /** 从浮层「展开为面板」带过来的词：**随打开带一次**，不做 live 双写 */
  let pendingTerm: string | null = null
  /** 设置面带过来的页名：面没开着就记着，构造时消费（同 `pendingTerm` 的一条路） */
  let pendingSettingsSection: SettingsSection | null = null
  /** 同一条路带过来的「进来就展开说明」：只有「查看更新说明」会用 */
  let pendingSettingsNotes = false
  /** 回收站面实例：与侧槽卡同一类、各自一份身体（两个宿主不能共用一个 DOM）；
   *  面内重画只 sync 对账——现造身体会让正被点的折叠钮闪烁 */
  let trashFace: TrashCard | null = null
  /** 中心日历面：页签开着就保住锚日/粒度 */
  let calendarFace: CenterCalendarFace | null = null
  /** 空白页签起步面：每次进入现造（无状态），离开即弃 */
  let newTabFace: NewTabFace | null = null
  /** 深链到快捷键页的意图（自动化卡键位格）：查询词＋目标行，随打开带一次 */
  let pendingKeysQuery: string | undefined = undefined
  let pendingKeysActionId: string | undefined = undefined
  /** 日历面的面内位置：面还没造时记着，构造那一刻消费（历史回放先于面实例存在） */
  let pendingCalendar: { date: string; mode: CalendarMode } | null = null

  const dockDeps: DockContentDeps = {
    kb: deps.kb,
    restoreBlock: (id) => {
      void deps.getRegistry().invoke('core.block/restore', { blockId: id }, 'dock')
      // 重画走 store 订阅的派生面去抖入口（apply 已宣布），不在这里补画
    },
    /** 与侧槽卡同一份依赖形状（口径是每台 TrashCard 的视图状态）；重画走 store 订阅，这里不补画 */
    purgeTrash: (ids) => {
      void deps.getRegistry().invoke('core.trash/purge', { ids: ids.join(',') }, 'dock')
    },
    onTrashScope: () => {
      deps.renderDocks()
      refreshIfShown()
    },
    loadDoc: (id, then) => deps.ensureDoc([id], whenDocLoaded(deps.kb, id, then)),
    onTrashToggled: () => {
      deps.renderDocks()
      refreshIfShown()
    },
    goJournal: () => void deps.getRegistry().invoke('core.journal/today', {}, 'surface'),
    confirm: (o) => deps.confirm(o),
  }

  /** 搜索面：页签还开着就接着用那一台；词随打开带一次，不做 live 双写 */
  function openSearchFace(): SearchFace {
    const fresh = searchFace === null
    const face = (searchFace ??= new SearchFace(deps.searchDeps()))
    const term = pendingTerm
    pendingTerm = null
    if (fresh || term !== null) face.setTerm(term ?? '')
    // Revisiting an empty search should show the latest edits, not the parked list.
    else if (!face.root.isConnected && face.term() === '') face.setTerm('')
    window.setTimeout(() => {
      // 只在它还是当前那一台时抢焦点（可能已经切走/收掉）
      if (face === searchFace) face.focusInput()
    })
    return face
  }

  /** 一张面的身体。派生卡的分支与槽渲染共用构造函数；中心接不住的卡在这里落 null ⇒ 回编辑器，不摆空面。 */
  function buildBody(ref: SurfaceRef): HTMLElement | null {
    if (ref.kind === 'derived') {
      switch (ref.card) {
        case 'trash':
          trashFace ??= new TrashCard(dockDeps)
          return trashFace.sync().body
        case 'calendar':
          if (!calendarFace) {
            calendarFace = new CenterCalendarFace(deps.calendarDeps())
            if (pendingCalendar) {
              calendarFace.restorePlace(pendingCalendar)
              pendingCalendar = null
            }
          } else calendarFace.refresh()
          return calendarFace.root
      }
      return null
    }
    // 工具面是**有状态的组件**：它自己 `mount(host)`（见 `render` 的搜索面分支）
    return null
  }

  function render(): void {
    const chrome = deps.getChrome()
    const el = chrome.centerSurfaceEl
    /** 顶栏也要认这一面：写在 body 上，样式不必从最外层用 `:has()` 反查整页 */
    const setFace = (face: string | null): void => {
      for (const [host, key] of [[el, 'face'], [document.body, 'centerFace']] as const) {
        if (face === null) delete host.dataset[key]
        else host.dataset[key] = face
      }
    }
    // 每次换面先收回上一张面的挂载：助手只是把同一会话视图挪走，不销毁会话
    assistantCleanup?.()
    assistantCleanup = null
    if (current?.kind !== 'utility' || current.face !== 'settings') settingsFace?.park()
    if (current?.kind !== 'utility' || current.face !== 'search') searchFace?.unmount()
    if (current?.kind !== 'utility' || current.face !== 'cards') deps.cards.park()
    // 离开阅读面：实例收掉（位置住设备进度，不住实例）
    if (current?.kind !== 'reader') {
      readerFace?.dispose()
      readerFace = null
      readerBook = ''
    }
    if (current?.kind !== 'folder') {
      folderFace?.dispose()
      folderFace = null
      folderBlock = ''
    }
    if (current?.kind !== 'newtab') newTabFace = null
    if (!current) {
      el.hidden = true
      el.replaceChildren()
      // 外框的「这一面要不要整面滚」由面自己说（搜索面是主从布局，左右各自滚）
      setFace(null)
      chrome.scrollEl.hidden = false
      return
    }
    /**
     * **阅读面**：块 tab 的第二个面。同一本书在前期间复用实例（不重挂文档）；
     * 换书才重建。布局属性必须先落定再挂引擎——pdf.js 的页宽来自宿主几何。
     */
    if (current.kind === 'reader') {
      if (!readerFace || readerBook !== current.block) {
        readerFace?.dispose()
        readerFace = new ReaderFace(deps.readerDeps(), current.block, current.locator)
        readerBook = current.block
        el.replaceChildren()
        setFace('reader')
        el.hidden = false
        chrome.scrollEl.hidden = true
        void readerFace.mount(el)
      } else if (current.locator) {
        // 同一本书已经在阅读面：再来一次出处 → 直接跳（点同一枚 chip 也应当重新定位/闪）
        readerFace.goTo(current.locator)
      }
      return
    }
    if (current.kind === 'folder') {
      if (!folderFace || folderBlock !== current.block) {
        folderFace?.dispose()
        folderFace = deps.mountFolder(current.block)
        folderBlock = current.block
        el.replaceChildren()
        setFace('folder')
        el.hidden = false
        chrome.scrollEl.hidden = true
        folderFace.mount(el)
      } else folderFace.sync()
      return
    }
    /**
     * **搜索面**：有状态的组件，根由它自己 `mount(host)`（不是 render 替它 append 一颗身体）。
     * 布局属性（`data-face` / `hidden`）必须**先**落定再挂编辑器——`BlockEditor` 构造时会量 DOM。
     */
    if (current.kind === 'utility' && current.face === 'search') {
      const face = openSearchFace()
      if (face.root.parentElement !== el) el.replaceChildren()
      setFace(current.face)
      el.hidden = false
      chrome.scrollEl.hidden = true
      face.mount(el)
      return
    }
    if (current.kind === 'utility' && current.face === 'cards') {
      el.dataset.face = current.face
      el.hidden = false
      chrome.scrollEl.hidden = true
      deps.cards.mount(el)
      return
    }
    if (current.kind === 'utility' && current.face === 'assistant') {
      el.replaceChildren()
      setFace(current.face)
      el.hidden = false
      chrome.scrollEl.hidden = true
      const host = document.createElement('div')
      host.className = 'assistant-face'
      el.append(host)
      assistantCleanup = deps.mountAssistant(host)
      return
    }
    /**
     * **空白页签的起步面**：无状态列表，进这一面才造；焦点不落进来，
     * 隐藏正文留着的焦点就会让方向键／回车改到看不见的行。
     */
    if (current.kind === 'newtab') {
      if (!newTabFace) newTabFace = new NewTabFace(deps.newTabDeps())
      if (newTabFace.root.parentElement !== el) el.replaceChildren(newTabFace.root)
      setFace('newtab')
      el.hidden = false
      chrome.scrollEl.hidden = true
      if (!newTabFace.root.contains(document.activeElement)) newTabFace.focus()
      return
    }
    if (current.kind === 'utility' && current.face === 'settings') {
      const face = (settingsFace ??= new SettingsFace(deps.settingsDeps()))
      if (pendingSettingsSection) {
        // 先落页名再挂载：挂载那一帧就画在目标页上，不闪一下「界面」
        face.openSection(pendingSettingsSection, {
          expandNotes: pendingSettingsNotes,
          keysQuery: pendingKeysQuery,
          keysActionId: pendingKeysActionId,
        })
        pendingSettingsSection = null
        pendingSettingsNotes = false
        pendingKeysQuery = undefined
        pendingKeysActionId = undefined
      }
      el.replaceChildren()
      setFace(current.face)
      el.hidden = false
      chrome.scrollEl.hidden = true
      face.mount(el)
      return
    }
    const body = buildBody(current)
    if (!body) {
      // 守卫挡住了不认识的面 ⇒ 回到编辑器（不摆一张空面）
      current = null
      render()
      return
    }
    // 同一具身体再画：syncChildren 同序零触碰（replaceChildren 会把已挂着的
    // 节点摘下重挂，指针下那颗折叠钮照样闪）
    syncChildren(el, [body])
    if (current.kind === 'utility') setFace(current.face)
    else setFace(null)
    el.hidden = false
    chrome.scrollEl.hidden = true
  }

  /**
   * 库变了 ⇒ 当前这张面重画。派生面身体现造最便宜；**搜索面不重跑**——
   * 它的右列是一台真编辑器，每敲一个字都是一次库变化，重跑会重排列表、打断正在输入的那一行。
   * 搜索面的「刷新」是面上的显式动作（`SearchFace.rerun`），不由库变化触发。
   */
  function refreshIfShown(): void {
    if (current === null) return
    // 阅读面：库变化只可能影响高亮（新建/删除摘录）——重画高亮，不重挂文档
    if (current.kind === 'reader') {
      readerFace?.refreshCites()
      return
    }
    // 文件夹页自己听资料库的变化（装配层去抖），这里再画就是第二遍
    if (current.kind === 'folder') return
    // 空白页签的起步动作是固定命令表：库变化不改它，更不能重画抢走焦点
    if (current.kind === 'newtab') return
    // 工具面是**有状态的组件**，库变化不重画：搜索面重跑会打断输入（重画归面上的显式动作），
    // 设置面读的是偏好不是库——内容变了它也不该动
    if (current.kind === 'utility') return
    render()
  }

  /** 显式索引维护完成后：搜索面开着就按已提交的词重跑一次（不属于库变化自动重画） */
  function refreshSearchIfShown(): void {
    if (current?.kind === 'utility' && current.face === 'search') searchFace?.refresh()
  }

  /**
   * **面内位置快照**（历史点用）：面现在停在哪儿。没有面内位置的面（回收站/卡片/助手）
   * 答 `undefined` —— 它们的位置就是面本身。
   */
  function capturePlace(ref: SurfaceRef): SurfacePlaceState | undefined {
    if (ref.kind === 'utility' && ref.face === 'settings') {
      return settingsFace ? { kind: 'settings', section: settingsFace.section() } : undefined
    }
    if (ref.kind === 'utility' && ref.face === 'search') {
      return searchFace ? { kind: 'search', term: searchFace.term() } : undefined
    }
    if (ref.kind === 'derived' && ref.card === 'calendar') {
      if (!calendarFace) return undefined
      return { kind: 'calendar', ...calendarFace.placeState() }
    }
    return undefined
  }

  /**
   * 回到离开那一刻的面内位置（历史回放／切回各页签自己的面位置）。
   * 面还没造 ⇒ 记到构造那一刻；形状与当前面不符 ⇒ 不应用（坏历史点不能把别的面串过来）。
   */
  function restorePlace(ref: SurfaceRef, state: SurfacePlaceState): void {
    if (state.kind === 'settings') {
      if (ref.kind !== 'utility' || ref.face !== 'settings') return
      if (settingsFace) settingsFace.openSection(state.section)
      else {
        pendingSettingsSection = state.section
        pendingSettingsNotes = false
        pendingKeysQuery = undefined
        pendingKeysActionId = undefined
      }
      return
    }
    if (state.kind === 'search') {
      if (ref.kind !== 'utility' || ref.face !== 'search') return
      if (searchFace) searchFace.setTerm(state.term)
      else pendingTerm = state.term
      return
    }
    if (ref.kind !== 'derived' || ref.card !== 'calendar') return
    if (calendarFace) calendarFace.restorePlace({ date: state.date, mode: state.mode })
    else pendingCalendar = { date: state.date, mode: state.mode }
  }

  return {
    /** tab 状态层说「现在前面是这张面」（null ＝ 回到块编辑器；`{kind:'reader'}` ＝ 块 tab 的阅读面） */
    show(ref: CenterFace | null): void {
      current = ref
      render()
    },
    capturePlace,
    restorePlace,
    /** 还有哪些面被引用着（当前位置或前进/后退栈）：没人引用的在这里真的拆，没提交的输入与订阅一起收掉 */
    retain(open: readonly SurfaceRef[]): void {
      const has = (test: (ref: SurfaceRef) => boolean): boolean => open.some(test)
      if (settingsFace && !has((r) => r.kind === 'utility' && r.face === 'settings')) {
        settingsFace.dispose()
        settingsFace = null
      }
      if (searchFace && !has((r) => r.kind === 'utility' && r.face === 'search')) {
        searchFace.dispose()
        searchFace = null
      }
      if (!has((r) => r.kind === 'utility' && r.face === 'cards')) deps.cards.closed()
      if (calendarFace && !has((r) => r.kind === 'derived' && r.card === 'calendar')) {
        calendarFace.dispose()
        calendarFace = null
      }
    },
    /** 浮层「展开为面板」把词带过去：在打开命令之前调，进面那一刻消费掉 */
    setPendingTerm(term: string): void {
      pendingTerm = term
    },
    /** 设置面要落哪一页：面开着就当场切，没开就记到构造那一刻 */
    requestSettingsSection(
      section: SettingsSection,
      expandNotes = false,
      intent?: { keysQuery?: string; keysActionId?: string },
    ): void {
      if (settingsFace) settingsFace.openSection(section, { expandNotes, ...intent })
      else {
        pendingSettingsSection = section
        pendingSettingsNotes = expandNotes
        pendingKeysQuery = intent?.keysQuery
        pendingKeysActionId = intent?.keysActionId
      }
    },
    /** 插件动作目录变化：只刷新快捷键清单，不拆正在使用的设置面。 */
    refreshSettingsKeys(): void { settingsFace?.refreshKeys() },
    refreshIfShown,
    refreshSearchIfShown,
    /** 现在前面是不是一张**系统面**（tab 状态层与诊断用；阅读／空白起步面不算面） */
    showing(): SurfaceRef | null {
      return current && current.kind !== 'reader' && current.kind !== 'folder' && current.kind !== 'newtab'
        ? current
        : null
    },
    /** 现在前面是不是某本书的阅读面（Esc 的 `when` 用）；不是 ⇒ `null` */
    showingReader(): string | null {
      return current?.kind === 'reader' ? current.block : null
    },
    showingFolder(): string | null {
      return current?.kind === 'folder' ? current.block : null
    },
    /** 资料库变了：正看着文件夹页就重画 */
    syncFolder(): void {
      folderFace?.sync()
    },
    /** 阅读面正在框选吗（Esc 第六层的上下文键） */
    readerRegionPicking(): boolean {
      return readerFace?.regionPicking() ?? false
    },
    /** 取消框选；真的取消了才 `true`（Esc 先退框选、再退面） */
    cancelReaderRegion(): boolean {
      return readerFace?.cancelRegion() ?? false
    },
  }
}
