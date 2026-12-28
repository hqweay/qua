/**
 * 侧槽里的**窗口**：一个块一张卡，卡里是那个块的真实编辑器。
 *
 * 「打开的块＝窗口」是这一层的全部含义；它不认单独的「打开清单」——
 * 清单已经变成槽的 `cards`（位置），这里只按 id 建/拆卡片。
 *
 * 三件事：
 *   1. 用 `EditableBlock` 把**共享 store 里的活块**渲染成一张卡（不是拷贝）；
 *      **根块是视图宿主时**（查询块／激活了视图的块）再挂一台 `ViewHost`——
 *      与中心段尾同一条规则，窗口不是第二种表面语义；
 *   2. 卡头显示这个块的**名字**（身份；地址与「收起上下文」在正文行首，与引用同一条机制）；
 *   3. 卡片自己的收起/单卡/常驻/拖拽由 `ui/dock.ts` 的统一卡壳提供，
 *      这里只提供 body 与关闭入口；卡内块树的折叠按**摆放**各自持久化，不读/写正文表。
 *
 * ## 上下文展开（与挂载区/查询视图同一条机制）
 *
 * 卡的 doc 永远带着**祖先链 trail**（`.blk-context`，行首）：点一格把那个祖先装成卡的根
 * ——原地看更大的子树，中心／历史／`cards` 条目都不动。展开出来的根行首有「↩ 收起上下文」，
 * **逐层退回**（内层留在栈里）。展开栈是**运行时视图状态**（不落盘、不进 `cards`）：
 * 窗口是谁由 `cards` 说，这一刻往上看了几层是视图的事——与引用展开同一条口径。
 *
 * ⚠️ **每个窗口一个编辑器实例**：一个编辑器只能排一列块，给不出「这一窗口的头/尾」。
 *    多实例共享同一个 `BlockStore`（undo 也是全局的），所以「槽里改、正文同步」。
 * ⚠️ **重画不得移动常驻卡片**：卡片是槽层的 entry，按顺序原地不动；
 *    移动一个正在编辑的 contenteditable 会丢焦点与光标（每敲一个字跳一次）。
 * ⚠️ **重载节奏在 `EditableBlock` 里**（每个窗口一份，各管各的卡：防抖、聚焦冻结、
 *    离焦补做）。正文每敲一个键都会 `touch`，每键重画整槽会让侧槽跟着抖；
 *    聚焦在某个窗口里时冻结（用户正在这里打字）。
 */
import {
  activeView,
  diffFoldSnapshots,
  effectiveFoldSnapshotOf,
  flatten,
  foldSnapshotOf,
  hasFoldDelta,
  hasQueryBody,
  hasChildrenViewBody,
  isEmbedBlock,
  isViewRoot,
  ownerDataOfBlock,
  type Block,
  type BlockStore,
  type DockWindowFoldPort,
  type FoldSnapshot,
} from '../../core/index.ts'
import { expandContexts, unfoldForContext } from '../../core/views/context-expand.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { t } from '../../core/infra/msg.ts'
import type { BlockEditor, Run } from '../../view/editor/editor.ts'
import { bindDropTarget } from '../../view/dnd.ts'
import { applyDockCardState, buildDockCard, setDockCardTitle, type DockCardState } from './dock.ts'
import { EditableBlock } from '../block-ui/editable-block.ts'
import type { ViewHost } from '../query/query-view.ts'
import type { MountArea } from '../chrome/mount-area.ts'

export interface DockWindowInstance {
  /** 实例键：同一块在不同 tab 各摆一份时区分实例（DOM/编辑器互不共享） */
  key: string
  blockId: string
  /** 所属 tab id：卡片状态与回调作用在这一叠上 */
  tabId?: string
  /** 这一份自己的滚动容器（分屏副面板给；侧槽随整槽滚动，不给） */
  scroller?: HTMLElement
}

export interface DockWindowsDeps {
  store: BlockStore
  /** 读门面：窗口按 id 解析（在不在、祖先链） */
  kb: KbClient
  /** 写入事务入口：执行者在装配层，这里只原样转给每个窗口编辑器（见 `Run`） */
  write: Run
  /** 卡头标题：这个块的显示名（单一 `blockLabel` 链；HTML 块就是 title） */
  label: (blockId: string) => string
  /** 卡头上下文提示：完整祖先路径（不占主名宽度） */
  path: (blockId: string) => string
  /** 关闭窗口（**不删块**） */
  /** 关窗回调；带 tabId 时只关该 tab 的那一份露面 */
  onClose: (blockId: string, tabId?: string) => void
  /**
   * **给窗口编辑器接上与正文同一套事件表**（装配层的 `viewEvents` 是唯一一份）。
   *
   * ⚠️ 必须整份接上：只手接几支的话，缺的那几样（右键块菜单、`#`·`@` 补全、
   *    撞名提示…）在窗口里点了就是没反应——漏接不报错。
   */
  wire: (editor: BlockEditor, change: (kind: string) => void) => void
  /** 窗口编辑器获得焦点：装配层把「活动编辑器」切过来 */
  onFocus: (editor: BlockEditor) => void
  /** 窗口被拆掉：装配层若正把 `ed` 指着它，要退回正文 */
  onDispose: (editor: BlockEditor) => void
  /** 窗口编辑器改了模型（`kind` 用来区分折叠变化与其他编辑） */
  onChange: (kind: string) => void
  /** 这一摆放自己的块窗口折叠表（按 tab+block 读/提交差量，侧别由装配层闭包带上） */
  folds: DockWindowFoldPort
  /** 这张卡的收起/单卡/拖拽状态（装配层按 prefs 现算；带 tabId 时按对应 tab） */
  cardState: (blockId: string, tabId?: string) => DockCardState
  /**
   * **根块的视图体**（与中心同一条规则：`isViewRoot(block)` ⇒ 画它的源视图）。
   *
   * 不传 ⇒ 窗口只画大纲（旧行为）；装配层传 `panels.mountBlockView(…, 'dock')`。
   * 返回 `ViewHost`：它有 `root`／`sync`／`dispose`，生命周期与这张卡一起。
   */
  mountViewRoot?: (block: Block, into: HTMLElement, source: () => BlockEditor | undefined) => ViewHost | null
  /**
   * **窗口 body 尾部的挂载区**：宿主固定＝窗口这一块（装配层造同一台组件）。
   * 不传就没有块底栏——窗口与中心段尾必须是同一解剖，这里是唯一的接缝。
   */
  mountArea: (block: Block, instanceKey: string) => MountArea
}

export class DockWindows {
  private readonly deps: DockWindowsDeps
  private readonly windows = new Map<string, {
    blockId: string
    tabId?: string
    block: EditableBlock
    card: HTMLElement
    view: ViewHost | null
    area: MountArea
    /** 行首画不画路径：分屏副面板的路径由面板抬头画，正文里不再重复 */
    ownsPath: boolean
    /** 这台编辑器上一次对过帐的折叠快照（上下文投影也在内） */
    folds: FoldSnapshot
  }>()
  /** 每个窗口实例一张上下文展开栈（按实例键：同块在不同 tab 不共享状态） */
  private readonly expandedByCard = new Map<string, Set<string>>()

  constructor(deps: DockWindowsDeps) {
    this.deps = deps
    // 窗口卡头显示块名：目标改名或依赖目标名的源块改名时，就地同步标题（不重建卡）
    deps.store.subscribe((_source, _ids, _structural, relations) => {
      const targets = relations?.labelTargets
      const sources = relations?.labelSources
      if ((!targets || targets.length === 0) && (!sources || sources.length === 0)) return
      for (const w of this.windows.values()) this.paintTitle(w.card, w.blockId)
    })
  }

  /** 卡头只显示块名；完整路径放原生提示，标题改名/内容变化都走这一处就地补。 */
  private paintTitle(card: HTMLElement, blockId: string): void {
    const title = this.deps.label(blockId)
    setDockCardTitle(card, title)
    const titleEl = card.querySelector<HTMLElement>(':scope > .dock-card-head > .dock-card-title')
    if (!titleEl) return
    const path = this.deps.path(blockId)
    const tip = path !== '' ? path : title
    if (titleEl.title !== tip) titleEl.title = tip
  }

  /**
   * 按 id 建/拆窗口；返回本槽真正要渲染的卡片（顺序由槽层决定）。
   *
   * · id 不在清单里 ⇒ 拆掉（关闭窗口）；
   * · 块已经不在库里 ⇒ 保留编辑器、但不给卡片（撤销把块恢复回来时它自己回来）；
   * · 祖先/后代都打开 ⇒ **两张都画**：窗口是显式的，重复是预期。
   */
  sync(instances: readonly (DockWindowInstance | string)[]): Map<string, HTMLElement> {
    const entries: DockWindowInstance[] = instances.map(item =>
      typeof item === 'string' ? { key: item, blockId: item } : item,
    )
    const wanted = new Set(entries.map(entry => entry.key))
    for (const key of [...this.windows.keys()]) if (!wanted.has(key)) this.dispose(key)

    const out = new Map<string, HTMLElement>()
    for (const entry of entries) {
      const block = this.deps.kb.get(entry.blockId)
      if (!block) continue
      const w = this.ensure(entry.key, entry.blockId, entry.tabId, block, entry.scroller)
      // 头＝身份（块名）：改名后跟着走（只改文本，不重建头）
      this.paintTitle(w.card, entry.blockId)
      const state = this.deps.cardState(entry.blockId, entry.tabId)
      applyDockCardState(w.card, state)
      this.applyFocusMode(entry.key, w, state.focus === true)
      out.set(entry.key, w.card)
    }
    return out
  }

  private ensure(
    instanceKey: string,
    blockId: string,
    tabId: string | undefined,
    block: Block,
    scroller?: HTMLElement,
  ): { blockId: string; block: EditableBlock; card: HTMLElement } {
    const had = this.windows.get(instanceKey)
    if (had) return had

    const host = document.createElement('div')
    host.className = 'dock-window-editor'

    /**
     * **根块是视图宿主 ⇒ 这一张卡也要画它的源视图**（与中心段尾同一条规则）。
     *
     * `viewRootId` 只在 children 源有激活视图时才设：让编辑器不把子块画一遍
     * （表格由视图体画）。查询块的 children 本来就是空的，设不设都不重复；
     * 不设是为了让根行仍按它自己的类型画。
     */
    const viewRootId = activeView(block) !== null && !isEmbedBlock(block) ? block.id : undefined
    /**
     * 默认看法的显示白名单跟着这一块的默认大纲走：窗口画的就是它自己的默认看法。
     * 有激活的非大纲视图时不给——那批 children 归视图体画，默认大纲不是这一屏的看法。
     */
    const displayProps = viewRootId ? undefined : ownerDataOfBlock(block).defaultDisplayProps
    // 初始帧就带这一摆放自己落盘的折叠态：拖入/重开/切页签各自读各自那一份
    const folds = this.deps.folds.read(tabId, blockId)

    const win = new EditableBlock({
      host,
      ...(scroller ? { scroller, focusSurface: true } : {}),
      store: this.deps.store,
      write: this.deps.write,
      // 窗口不是「真实兄弟序」：点空白不建块、删段根不删块（只是同一批块的一个视图）。
      // roots 是「一个块一张卡」，构造时就知道；此后 `load` 只按 id 重取。
      initialRoots: [block],
      initialFolded: folds.folded,
      initialBodyFolded: folds.bodyFolded,
      // 窗口的根是钉住的这一块：根不能搬（那会改到它真正的落点）；删除也显式关——
      // 岛与这块绑定，删根＝窗口失去对象，窗口的收尾是关闭不是删除
      structuralScope: 'roots',
      allowRootRemove: false,
      ...(viewRootId ? { viewRootId } : {}),
      ...(displayProps !== undefined ? { displayProps } : {}),
      load: (ed, ids) => {
        if (!ed) return
        // 与己无关的变化不重画（拿得到 ids 时）；拿不到（结构操作）按全量重取
        if (ids && !ids.some((i) => flatten(ed.doc).some((b) => b.id === i))) return
        ed.reloadFromStore()
      },
      wire: (editor, change) => this.deps.wire(editor, change),
      // 折叠是视图状态，不进事务（查询身体的收/展走行自己的 `data-folded`，编辑器画）；
      // 这一摆放自己翻的位只交差量给该摆放的持久化表，不广播给正文或其他摆放
      onChange: (kind) => {
        this.reportFolds(instanceKey, kind)
        this.deps.onChange(kind)
      },
      onFocus: (editor) => this.deps.onFocus(editor),
      // 行首 trail：普通点＝就地展开；展开根的「收起上下文」＝逐层退回（与引用同一条机制）
      onExpandContext: (ancestorId, rowId) => this.expand(instanceKey, ancestorId, rowId),
      onContextBack: (rootId) => this.collapse(instanceKey, rootId),
    })
    // 窗口建了就有编辑器（roots 构造时就知道，没有「先空着」的阶段）
    win.ensureEditor()

    /**
     * 身体 = 根行编辑器 ＋（可选）它的视图体 ＋ 段尾挂载区。三者同一张卡、同一份 store；
     * 写 source 都是这台窗口编辑器（撤销/重画落在这一张卡里）。
     *
     * **身体画在自己行下的源不走这里**（查询源、children 源激活视图：`rowHasInlineViewBody`，
     * 与正文同一条路）；窗口根宿主只接其余 children/items 源的视图根 ——
     * 再建一台就是同一块挂两台。
     */
    const body = document.createElement('div')
    body.className = 'dock-window-body'
    body.appendChild(win.root)
    const view = isViewRoot(block) && !hasQueryBody(block) && !hasChildrenViewBody(block)
      ? (this.deps.mountViewRoot?.(block, body, () => win.ed ?? undefined) ?? null)
      : null
    /**
     * 段尾挂载区排在身体最后：宿主永远是窗口这一块，不跟上下文展开的临时祖先走。
     */
    const area = this.deps.mountArea(block, instanceKey)
    body.appendChild(area.root)
    const cardState = this.deps.cardState(blockId, tabId)
    const card = buildDockCard(
      {
        id: blockId,
        title: this.deps.label(blockId),
        body,
        draggable: true,
        // 只有窗口卡有「常驻」开关：派生卡／组件卡／命令小卡是槽的家具，永远保留
        pinnable: true,
        close: { title: t('ui.dock.closeWindow'), onClick: () => this.deps.onClose(blockId, tabId) },
      },
      cardState,
    )
    card.dataset.window = '1'
    this.paintTitle(card, blockId)

    const w = {
      blockId,
      ...(tabId !== undefined ? { tabId } : {}),
      block: win,
      card,
      view,
      area,
      ownsPath: scroller === undefined,
      folds: foldSnapshotOf(win.ed!.doc),
    }
    this.windows.set(instanceKey, w)
    this.applyFocusMode(instanceKey, w, cardState.focus === true)
    // 首装载带上祖先 trail：没有展开时它只是地址，展开后才出现「收起上下文」
    this.applyPlan(instanceKey)
    return w
  }

  /** 侧槽卡片的「只看主要内容」：宿主只读，清掉上下文展开，body 的 chrome 由 CSS 收口 */
  private applyFocusMode(instanceKey: string, w: { block: EditableBlock; card: HTMLElement }, focus: boolean): void {
    w.block.ed?.setReadOnly(focus)
    if (!focus) return
    const expanded = this.expandedByCard.get(instanceKey)
    if (expanded && expanded.size > 0) {
      this.expandedByCard.delete(instanceKey)
      this.applyPlan(instanceKey)
    }
  }

  /**
   * 外部写入（同步／阅读面摘录）之后的显式刷新：侧槽窗口不是输入源，
   * 不该被自己的防抖/指针冻结挡住——否则「刚开右槽时第一次标注不刷新」。
   * 正在这片卡里打字时跳过，避免把输入中的行换掉。
   */
  reloadAll(): void {
    for (const w of this.windows.values()) {
      if (w.card.contains(document.activeElement)) continue
      w.block.ed?.reloadFromStore(false, undefined, true, true)
    }
  }

  /**
   * 作为「从窗口卡打开/拖出」的来源时，给这一侧里包含该块的窗口编辑器
   * 当前生效的折叠快照（一次性复制给新摆放；不修改本窗状态）。
   */
  foldSnapshotForBlock(blockId: string): FoldSnapshot | null {
    for (const entry of this.windows.values()) {
      const ed = entry.block.ed
      if (!ed) continue
      if (entry.blockId !== blockId && !flatten(ed.doc).some((b) => b.id === blockId)) continue
      return effectiveFoldSnapshotOf(ed.doc)
    }
    return null
  }

  /**
   * 在一张已打开的窗口卡里把光标落到某块（展开祖先、滚进视口、落地闪，最后一并落光标）。
   *
   * 卡刚建时编辑器的根行还没装载完，`landInContext` 会找不到行——按帧重试，
   * 等装载跟上（装载永远跟不上的块则静默收尾：卡已经在那儿了，不假装定位成功，
   * 也不为它新开第二条落点）。`placeCaret` 前先把上一块的编辑期交出去（与正文
   * 同一条编辑边界判据）。
   */
  focusBlockInCard(cardBlockId: string, blockId: string): boolean {
    let instanceKey = this.windows.has(cardBlockId) ? cardBlockId : null
    if (instanceKey === null) {
      let fallback: string | null = null
      for (const [key, entry] of this.windows) {
        if (entry.blockId !== cardBlockId) continue
        fallback ??= key
        if (entry.card.isConnected) {
          instanceKey = key
          break
        }
      }
      instanceKey ??= fallback
    }
    if (instanceKey === null) return false
    const w = this.windows.get(instanceKey)
    if (!w) return false
    const attempt = (left: number): void => {
      const ed = w.block.ed
      if (!ed) {
        if (left > 0) requestAnimationFrame(() => attempt(left - 1))
        return
      }
      if (!ed.landInContext(blockId)) {
        if (left > 0) requestAnimationFrame(() => attempt(left - 1))
        return
      }
      const prev = ed.sel?.aBlock ?? ed.caretBlock()
      if (prev && prev !== blockId) ed.commitEdit(prev)
      // 先聚焦容器再落光标（与诊断台 focusBlock 同一顺序）：光标落进别的编辑器还不够
      // ——点击来源（EPUB iframe）还握着焦点，不先夺回来，落好的光标会被它顶掉
      ed.focusSelf({ preventScroll: true })
      ed.focusAt(blockId, 0)
    }
    attempt(90)
    return true
  }

  /** 某一份摆放的编辑器（还没建／已拆 ⇒ null） */
  editorOf(instanceKey: string): BlockEditor | null {
    return this.windows.get(instanceKey)?.block.ed ?? null
  }

  private dispose(instanceKey: string): void {
    const w = this.windows.get(instanceKey)
    if (!w) return
    for (const ed2 of [w.block.ed, w.area.blockEditor]) if (ed2) this.deps.onDispose(ed2)
    w.view?.dispose()
    w.view?.root.remove()
    w.area.dispose()
    w.area.root.remove()
    // 编辑器订阅着 store、登记在活编辑器表里：不拆它，关掉的窗口会一直跟着每次编辑重画
    w.block.dispose()
    w.card.remove()
    this.windows.delete(instanceKey)
    this.expandedByCard.delete(instanceKey)
  }

  /** 当前实例的展开栈（懒建） */
  private expandedFor(instanceKey: string): Set<string> {
    let set = this.expandedByCard.get(instanceKey)
    if (!set) {
      set = new Set()
      this.expandedByCard.set(instanceKey, set)
    }
    return set
  }

  /** 点 trail 一格：把那个祖先装成卡的根，中心／历史／`cards` 都不动 */
  private expand(instanceKey: string, ancestorId: string, rowId: string): void {
    if (!ancestorId) return
    this.expandedFor(instanceKey).add(ancestorId)
    this.applyPlan(instanceKey, rowId || undefined)
  }

  /** 「收起上下文」：只收这一层；内层还留在栈里，下一次重算会浮出来 */
  private collapse(instanceKey: string, rootId: string): void {
    const set = this.expandedFor(instanceKey)
    if (!set.delete(rootId)) return
    this.applyPlan(instanceKey)
  }

  /**
   * 按当前展开栈重算装载根并换页（`expandContexts` 是纯函数，与挂载区/查询同一份）。
   * 过期的展开 id 在 plan 里被剪掉——「下次再出现同 id 时不该自己又展开」。
   */
  private applyPlan(instanceKey: string, focusHint?: string): void {
    const entry = this.windows.get(instanceKey)
    const ed = entry?.block.ed
    const blockId = entry?.blockId
    const block = blockId !== undefined ? this.deps.store.find(blockId) : undefined
    if (!ed || !block || blockId === undefined) return
    const trail = this.deps.kb.pathOf(blockId).slice(0, -1)
    const plan = expandContexts(
      { roots: [block], contexts: new Map([[blockId, trail]]) },
      this.expandedFor(instanceKey),
      (bid) => this.deps.kb.pathOf(bid),
      focusHint,
    )
    this.expandedByCard.set(instanceKey, plan.expanded)
    // 基准永远是这一摆放自己那份持久化表；上下文展开只清投影里的路径，不回写表
    const source = this.deps.folds.read(entry.tabId, blockId)
    const folded = unfoldForContext(source.folded, plan.covers, (bid) => this.deps.kb.pathOf(bid))
    // `loadPage` 整份换 doc ⇒ 视图让位与显示白名单要跟着重给（上一份不会自动留下）
    const viewRootId = activeView(block) !== null && !isEmbedBlock(block) ? block.id : undefined
    const displayProps = viewRootId ? undefined : ownerDataOfBlock(block).defaultDisplayProps
    ed.loadPage({
      roots: plan.roots,
      folded,
      bodyFolded: { ...source.bodyFolded },
      contexts: plan.contexts,
      expandedRoots: plan.contextRoots,
      ...(entry.ownsPath ? {} : { paths: false as const }),
      ...(viewRootId ? { viewRootId } : {}),
      ...(displayProps !== undefined ? { displayProps } : {}),
    })
    entry.folds = foldSnapshotOf(ed.doc)
    if (plan.focusId) ed.reveal(plan.focusId)
  }

  /** 这张窗口卡自己改了折叠（含结构动作顺手展开）：只把变了的位交给这一摆放的持久化表 */
  private reportFolds(instanceKey: string, kind: string): void {
    if (kind !== 'view' && kind !== 'struct') return
    const entry = this.windows.get(instanceKey)
    const ed = entry?.block.ed
    if (!entry || !ed) return
    const next = foldSnapshotOf(ed.doc)
    const delta = diffFoldSnapshots(entry.folds, next)
    entry.folds = next
    if (hasFoldDelta(delta)) this.deps.folds.commit(entry.tabId, entry.blockId, delta)
  }
}

/**
 * 整槽都是「把块打开到这里」的落点。
 *
 * 含义由这一处注入；同样的拖拽落到正文行是「移动」、落到归属树 item 是「归到它下面」。
 * 整槽不画高亮：精确落点线由 stack 绑定负责，这里只给槽头/空白区的开窗语义。
 */
export function bindWindowDrop(
  slotRoot: HTMLElement,
  accept: (id: string) => boolean,
  onDrop: (id: string) => void,
  mark: () => void,
  unmark: () => void,
): void {
  bindDropTarget(slotRoot, {
    effect: 'copy',
    // 载荷里是块 id 才接：外部拖来的文字、别处的自定义类型一律不认
    accept,
    targetId: () => null,
    hint: () => t('ui.dnd.pin'),
    mark,
    unmark,
    onDrop,
  })
}
