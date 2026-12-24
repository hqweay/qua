/**
 * 中心槽的 chrome：**光标路径面包屑 ＋ 空态提示**；tab 条住顶栏 `#center-tabs`；第二行编辑器抬头 `#center-head` 左侧住光标路径 `#crumbs-trail` 与中间命令条 `#topbar-pins`、右侧住助手入口与漏斗。
 *
 * **组件自持 DOM**：组件在构造时把自己要用的元素取一次并收起来，装配层只拿这个对象，
 * 不再出现 `document.getElementById('...')`。两个好处：
 *   1. `main.ts` 里不再有裸 DOM 引用（那是它一直降不下来的原因之一）；
 *   2. 「这块 UI 用哪些 DOM」变成**局部知识**，改组件不用翻装配层。
 *
 * ⚠️ 与 `ui/dock.ts` 的分工：dock 管**槽**（排一列块），这里管**槽里的 chrome**（页名）。
 * ⚠️ 与 `ui/block-renderers.ts` 的分工：那两者画**块**，这里画块的**外壳**。
 *
 * **两样东西都不在这里了**（都是被明确撤掉的）：
 *   · **工具栏**（2026-10-19）：作用于选区的命令改由**划选气泡**承载
 *     （`Layers.openSelectionBar`，见 `bindings.ts` 的 `selection` 段）；
 *   · **皮肤/明暗开关**（2026-10-20）：调试开关，挪进调试菜单（`main.ts`）。
 * 顶栏现在是窗口级的一层（`app/wiring/chrome.ts` 装配），不属于这个组件；
 * 它只放窗口带的入口条与状态，不放格式与调试开关。
 * ⇒ 这个组件**仍不需要任何宿主能力**（没有按钮要 invoke、没有档位要读），
 *   构造参数也随之为空。
 */
import { blockLabel, docModeOf, hasLiveChildren, openActionOf, tabIconOf, type Block, type FindBlock, type OpenAction } from '../../core/index.ts'
import { isEmptyContent } from '../../core/model/runs.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { buildCrumbTrail } from '../../view/crumb.ts'

export interface Chrome {
  /**
   * 画面包屑（第二行编辑器抬头左侧的**光标路径**；全应用只有这一条）。
   *
   * ⚠️ 面包屑是**派生**的（沿 `parentOf` 向上），不入库、不物化、没有返回栈。
   * 只画祖先链，不画当前选中块自身（正文那一行已经显示它）。
   * @param ancestors 祖先链（从根到父，不含当前块）；空 ⇒ 整条隐藏（只有当前页自身）
   * @param find 按块 id 解析引用目标（呈现摘要要现算引用的名字）；不给 ⇒ 引用退回快照名
   * @param current 当前块：不进可见路径，只留给读屏的 aria-current 位置标记
   */
  renderCrumbs: (ancestors: readonly Block[], find?: FindBlock, current?: Block | null) => void
  /**
   * 皮肤/主题**变了**之后要重画的东西。
   *
   * ⚠️ 贯通顶栏里没有主题开关（那是调试菜单的事），所以这里**没有任何 chrome 可画** ——
   * 它现在的实际作用是让调试菜单的「✓」跟着当前档位走。
   * 名字保留为「重画外观相关」，不再隐含「有一排按钮」。
   */
  renderDebugState: () => void
  /** 编辑器挂载点与它的滚动容器（装配层切页时要复位滚动） */
  editorEl: HTMLElement
  scrollEl: HTMLElement
  /**
   * **编辑区的事件监听面**＝ `#scroll`。
   *
   * 为什么不是 `editorEl`／`#doc`：两者高度都只包住内容，**最后一块之下那段空白属于
   * `#scroll`** ⇒ 点那里时事件目标根本不是它们，监听器不触发
   * （2026-10-20 探针实测：`#editor` 高 149px、`#doc` 高 173px，点 y=300..700 全命中
   * `#scroll`）。监听面放 `#scroll` ⇒ 不必为「可点」改布局高度
   * （试过给 `#editor` 加 `min-height: 100vh…`，空态会多出一条滚动条：757 > 720）。
   * ⚠️ 空白本身不建块；段边的＋与挂载区都在这一面里，插入由 `insertAtSectionEdge` 接。
   */
  blankAreaEl: HTMLElement
  /** 第二行编辑器抬头（只属于编辑区；非编辑面由装配层整行 hidden） */
  centerHeadEl: HTMLElement
  /** 第二行中间命令条（纯容器；内容由 `ui/chrome/pin-bar.ts` 画） */
  pinBarEl: HTMLElement
  /** 顶部左侧入口区容器（左槽开关之后的 `#topbar-left-tools`；内容由装配层填） */
  leftToolsEl: HTMLElement
  /** 顶部右侧入口区容器（`#topbar-right-pins`；固定命令 ＋ `…` 添加/跨区拖放由装配层填） */
  rightPinsEl: HTMLElement
  /** 顶栏里的 tab 条（纯容器；内容由 `ui/center-tabs.ts` 画） */
  centerTabsEl: HTMLElement
  /** 新建 tab 的 `+`：住在 tab 条内、始终排在最后一张 tab 右侧（无 tab 时落在条首） */
  centerTabAddEl: HTMLButtonElement
  /** 「全部页签」集合入口：多于一屏才露出，点开由装配层用 Layers 列出 */
  centerTabListEl: HTMLButtonElement
  /** 垂直页签栏（横排时隐藏） */
  tabRailEl: HTMLElement
  /** 分屏舞台与常驻的主面板 */
  centerStageEl: HTMLElement
  centerMainEl: HTMLElement
  /**
   * **这一屏的筛选漏斗**（中心列抬头右端，跟着页签走）。
   *
   * 它筛的是当前打开的这一屏（页／日记／块的大纲行），状态住装配层的会话内存
   * （按当前对象一格）——不落盘：它是「我此刻在看什么」，不是「这份内容是什么」。
   */
  centerFilterEl: HTMLButtonElement
  /**
   * **中心表面宿主**：派生/工具面的 tab 身体挂在这里，与 `#scroll` 二选一可见
   * （块 tab 的内容住编辑器，不用它）。可见性的切换归表面宿主，不归 tab 条。
   */
  centerSurfaceEl: HTMLElement
  /** 右槽的堆叠容器：窗口卡与派生卡都由装配层按 prefs 现排 */
  dockRightStackEl: HTMLElement
  /**
   * ⚠️ **块底的三段（标签页 footer／查询视图／反链 footer）不在这里了**：
   *    它们收成了「每段末尾一个挂载区」，DOM 由组件按段自建（`ui/mount-area.ts`、
   *    `ui/query-view.ts` 的 `createQueryViewEls`）。静态模板里没有它们的节点，
   *    这一层也就取不到 —— 那是「一个位置只能属于一段」的直接后果。
   */
  /** 空态提示（编辑器为空时的引导文案） */
  renderEmptyHint: (host: Block) => void
  /** 常驻告警；传 null 收起。给了 `onClose` 才画关闭键：只读这类还在生效的状态不许关掉 */
  showNotice: (text: string | null, onClose?: () => void) => void
  /**
   * **导航装载中的细线**：只在装载超过一帧（120ms）还没回来时才可见，
   * 短装载不会闪一下。它只染顶栏下缘，不占布局、不改任何按钮的可用态。
   */
  setNavPending: (on: boolean) => void
}

function must<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw new Error(`chrome: missing #${id}`)
  return el as T
}

export interface ChromeHandlers {
  /** 资料库的文档：下面装了东西的画成文件夹；不归资料库管 ⇒ undefined */
  libraryIcon?: (id: string) => string | undefined
  /** 点祖先面包屑：落点由唯一路由分流（普通＝返回；Shift＝右槽；⌘/Ctrl＝新 tab） */
  onCrumb?: (blockId: string, place: OpenAction) => void
  /** 点面包屑分隔符：展开前一块的直接子块（同级选择器，锚在分隔符上） */
  onCrumbSiblings?: (parentId: string, nextId: string, anchor: DOMRect, trigger: HTMLElement) => void
}

export interface CrumbBar {
  render: (ancestors: readonly Block[], find?: FindBlock, current?: Block | null) => void
  /** 可用宽度变了：重算渐隐与让位 */
  relayout: () => void
}

/**
 * 抬头里的一条光标路径：主屏第二行与分屏副面板的抬头同一份。
 * 主屏太窄时整条让位给同一行的命令条；副面板路径优先，只裁不藏（命令条先收，见 split.css）。
 */
export function createCrumbBar(trailEl: HTMLElement, handlers: ChromeHandlers = {}): CrumbBar {
  /**
   * 右侧入口条与路径抢宽时的最小可读宽度（DIP）：挤到更窄就整条让位（按钮优先）。
   * 抬头带反向 zoom；offsetWidth 是本地（未缩放）坐标＝物理 DIP，不受页面缩放影响。
   */
  const CRUMB_MIN_VISIBLE_WIDTH = 160
  let lastTrailSig = ''

  /**
   * 画面包屑（第二行编辑器抬头左侧的**祖先路径**）。
   * 只在有祖先时出现；祖先可点（沿用既有打开路由），当前选中块自身不进路径。
   * 先算路径签名，光标在同一块内移动/外部重画不重建 DOM；祖先文字或图标变了才重画。
   */
  function renderCrumbs(ancestors: readonly Block[], find?: FindBlock, current: Block | null = null): void {
    const show = ancestors.length > 0
    const ancestorLabels = show ? ancestors.map((b) => blockLabel(b, find)) : []
    const ancestorIcons = show ? ancestors.map((b) => handlers.libraryIcon?.(b.id) ?? tabIconOf(b, { find })) : []
    const currentLabel = show && current ? blockLabel(current, find) : ''
    const sig = show
      ? `${ancestors.map((b) => b.id).join('\u0000')}\u0001${ancestorLabels.join('\u0000')}\u0001${ancestorIcons.join('\u0000')}\u0001${current?.id ?? ''}\u0001${currentLabel}`
      : ''
    if (sig === lastTrailSig) return
    lastTrailSig = sig
    delete trailEl.dataset.fade
    delete trailEl.dataset.collapsed
    if (!show) {
      trailEl.replaceChildren()
      trailEl.hidden = true
      return
    }
    const labels = new Map<string, string>()
    for (const [i, b] of ancestors.entries()) labels.set(b.id, ancestorLabels[i]!)
    if (current) labels.set(current.id, currentLabel)
    const icons = new Map<string, string>()
    for (const [i, b] of ancestors.entries()) icons.set(b.id, ancestorIcons[i]!)
    const frag = buildCrumbTrail(
      {
        ancestors,
        ...(current ? { current } : {}),
        find,
        labelOf: (b) => labels.get(b.id) ?? blockLabel(b, find),
        iconOf: (b) => icons.get(b.id) ?? tabIconOf(b, { find }),
      },
      {
        ...(handlers.onCrumb
          ? { onCrumb: (blockId: string, e: MouseEvent) => handlers.onCrumb?.(blockId, openActionOf(e)) }
          : {}),
        ...(handlers.onCrumbSiblings ? { onSiblings: handlers.onCrumbSiblings } : {}),
      },
    )
    trailEl.replaceChildren(frag)
    trailEl.hidden = false
    syncTrailOverflow()
  }

  /**
   * 路径在第二行左侧剩余宽度里排：只吃空白，不压右侧入口条；放不下时从左边裁最老祖先，
   * 左缘渐隐；已被挤到窄于阈值且确实溢出时整条隐去（仍保布局槽，宽度回来由 ResizeObserver 恢复）。
   */
  function syncTrailOverflow(): void {
    if (trailEl.hidden) {
      delete trailEl.dataset.fade
      delete trailEl.dataset.collapsed
      return
    }
    const box = trailEl.getBoundingClientRect()
    const first = trailEl.firstElementChild
    const clipped = Boolean(first && box.width > 0 && first.getBoundingClientRect().left < box.left - 0.5)
    const yields = Boolean(trailEl.parentElement?.querySelector(':scope > #topbar-pins')) && trailEl.id === 'crumbs-trail'
    const collapsed = yields && clipped && trailEl.offsetWidth < CRUMB_MIN_VISIBLE_WIDTH
    if (collapsed) trailEl.dataset.collapsed = '1'
    else delete trailEl.dataset.collapsed
    if (clipped && !collapsed) trailEl.dataset.fade = 'start'
    else delete trailEl.dataset.fade
  }

  /** 窄到阈值以下整条让位（`display:none` 把宽度还给入口条）；空间回来时重试一次。 */
  function syncTrailLayout(): void {
    if (trailEl.hidden) return
    if (trailEl.dataset.collapsed === '1') delete trailEl.dataset.collapsed
    syncTrailOverflow()
  }

  return { render: renderCrumbs, relayout: syncTrailLayout }
}

export function createChrome(handlers: ChromeHandlers = {}): Chrome {
  // —— 自持的 DOM（装配层不再看得到它们）——
  /** 光标路径面包屑（第二行编辑器抬头左侧）：**只有这一条**，不再兼任「页名／标题」 */
  const trailEl = must('crumbs-trail')
  const scrollEl = must('scroll')
  const editorEl = must('editor')
  const topbarEl = must('topbar')
  const emptyHintEl = must('empty-hint')
  const noticeEl = must('boot-notice')
  const centerHeadEl = must('center-head')
  const pinBarEl = must('topbar-pins')
  const leftToolsEl = must('topbar-left-tools')
  const rightPinsEl = must('topbar-right-pins')
  const centerTabsEl = must('center-tabs')
  const centerTabAddEl = must<HTMLButtonElement>('center-tab-add')
  const centerTabListEl = must<HTMLButtonElement>('center-tab-list')
  const tabRailEl = must('tab-rail')
  const centerStageEl = must('center-stage')
  const centerMainEl = must('center-main')
  const centerFilterEl = must<HTMLButtonElement>('center-filter')
  const centerSurfaceEl = must('center-surface')
  const dockRightStackEl = must('dock-right-stack')

  function showNotice(text: string | null, onClose?: () => void): void {
    noticeEl.textContent = text ?? ''
    noticeEl.hidden = text === null || text === ''
    if (noticeEl.hidden || !onClose) return
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'boot-notice-close'
    close.setAttribute('aria-label', t('ui.boot.closeNotice'))
    renderIcon(close, undefined, 'x', 'sm')
    close.addEventListener('click', onClose)
    noticeEl.append(close)
  }

  const { render: renderCrumbs, relayout: syncTrailLayout } = createCrumbBar(trailEl, handlers)

  function renderEmptyHint(host: Block): void {
    const roots = host.children
    const first = roots[0]
    // 文档自己在标题与正文上带提示，不再叠一句
    const empty = docModeOf(host) !== true && roots.length <= 1 && isEmptyContent(first?.content ?? []) && (!first || !hasLiveChildren(first))
    emptyHintEl.hidden = !empty
    if (empty) emptyHintEl.innerHTML = t('ui.emptyHint')
  }

  /**
   * 顶栏里没有主题开关 ⇒ 没有按钮可画。皮肤/主题变了以后，唯一需要跟着变的是
   * **调试菜单里的勾选**，而菜单是**每次点开时重建**的（见 `main.ts` 的调试菜单）
   * ⇒ 这里没有要重画的东西。
   *
   * ⚠️ 保留这个方法而不是删掉调用点：它是一个**语义接缝**（"外观变了要通知一下"），
   *   将来如果皮肤改成能影响某处 chrome，这里就是那个落点。
   */
  function renderDebugState(): void {
    // 无 chrome 可画（顶栏不放调试开关）；皮肤与主题只影响 CSS 变量与调试菜单的勾选
  }

  if (typeof ResizeObserver !== 'undefined') {
    const trailResize = new ResizeObserver(() => syncTrailLayout())
    trailResize.observe(centerHeadEl)
    trailResize.observe(pinBarEl)
  }
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => syncTrailLayout()).observe(pinBarEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden'],
    })
  }

  return {
    renderCrumbs,
    renderDebugState,
    renderEmptyHint,
    showNotice,
    setNavPending: (on: boolean) => {
      if (on) topbarEl.dataset.navPending = '1'
      else delete topbarEl.dataset.navPending
    },
    editorEl,
    scrollEl,
    blankAreaEl: scrollEl,
    centerHeadEl,
    pinBarEl,
    leftToolsEl,
    rightPinsEl,
    centerTabsEl,
    centerTabAddEl,
    centerTabListEl,
    tabRailEl,
    centerStageEl,
    centerMainEl,
    centerFilterEl,
    centerSurfaceEl,
    dockRightStackEl,
  }
}
