/**
 * **可编辑块列**：`BlockEditor` ＋ 它该有的全套装配，收成一个组件。
 *
 * 为什么要有它：同一份配方（建编辑器 ＋ 订阅 store ＋ 焦点切换 ＋ 事件表）在每个落点
 * 各手抄一份，而其中三件事**抄漏了不报错**——
 *   · **重载路径叠了两条**：编辑器自己跟随 store，承载它的组件又防抖重载一次；
 *     两条路各自换 DOM ⇒ 按下的按钮在 `mouseup` 之前被换掉 ⇒ `click` 不派发，
 *     用户看到的是「点了没反应」；
 *   · **嵌进另一个可编辑宿主时没断链**：可编辑嵌可编辑，Chrome 把焦点交给**外层**的
 *     编辑宿主 ⇒ 里层打的字一个都不进模型；
 *   · **事件表只接一半**：右键块菜单、`#`·`@` 补全这类漏接，面板里点了就是没反应。
 * 这三条都收在这里——接第五处「渲染一列可编辑块」的人不需要知道它们。
 *
 * 「什么时候装」归组件，且**只有这一条路径**（编辑器被设成 `autoReload: false`，
 * 不再自己跟随 store）：外部变化先防抖；聚焦在本区域、指针按下、输入法组合期一律冻结
 * （换 DOM 会打断正在发生的事）；冻结欠下的那次在离开之后补上。
 * 「装什么」归消费者（`load`）：挂载区＝重查一栏、查询视图＝解冻结果、窗口＝按 id 重取。
 */
import { type Block, type BlockStore, type FoldState, isOwnEdit } from '../../core/index.ts'
import { EDIT_ISLAND_ATTR } from '../../view/editor/block-dom.ts'
import { bindPressFreeze } from '../../view/editor/editor-events.ts'
import { inputSession } from '../../view/editor/input-session.ts'
import { ReloadPolicy } from '../../view/editor/reload-policy.ts'
import { BlockEditor, type RowBodyOverrides, type Run } from '../../view/editor/editor.ts'

/** 外部变化到重载的默认防抖窗口 */
const DEBOUNCE_MS = 120

export interface EditableBlockDeps {
  /** 编辑器宿主：消费者自己的元素与类名（CSS 契约在消费者那一侧），组件把它装进岛根 */
  host: HTMLElement
  store: BlockStore
  /** 写入事务入口（装配层注入，见 `Run`）：组件原样递给编辑器 */
  write: Run
  /** 编辑器的初始 roots（窗口是「一个块一张卡」，构造时就知道；其余落点从空开始由 `load` 装） */
  initialRoots?: readonly Block[]
  /**
   * **这一份装载里，哪个根的子块不归编辑器画**（见 `Doc.viewRootId`）。
   *
   * 单块标题编辑器用它把「这一块的 children」摘掉：它们本来就画在别处（表格/正文），
   * 在浮层里再画一遍既超出格子的语义，也会让 Enter 拆出一块看不见的块。
   */
  viewRootId?: string
  /**
   * **初始「只收身体」的那张表**（`Doc.bodyFolded`）：卡片把上一次编辑里折起的身体带回来。
   *
   * 折叠是视图私有状态，但同一张卡的读态与编辑态是同一个视图——读态按这张表画
   * （图片块折了就只剩说明行），进编辑时原样交还给岛。
   */
  initialBodyFolded?: FoldState
  /**
   * **初始子树折叠表**（`Doc.folded`）：卡片把读态逐行折起的子树原样带进来。
   * 与 `initialBodyFolded` 是两根轴；两张表一起进、一起回（见 SurfaceEditor 的快照）。
   */
  initialFolded?: FoldState
  /**
   * **这一份装载的显示白名单**（默认看法的 `_defaultDisplayProps`；见 `Doc.displayProps`）。
   *
   * 只有「这一屏画的就是这一块自己的默认看法」时才给：侧槽窗口、页签身体这类
   * 单块装载。多根装载（日记流、查询命中）没有唯一拥有者，不给。
   */
  displayProps?: readonly string[]
  /**
   * **装载动作**。「什么时候装」归组件，「装什么」归这里。
   * `ed` 是当前编辑器（懒建时可能是 null——空结果不该建实例）；`ids` 是这次动过的块
   * （拿得到时），窗口用它跳过与己无关的重载。
   */
  load: (ed: BlockEditor | null, ids?: readonly string[]) => void
  /**
   * **与正文同一份事件表**（装配层的 `viewEvents`）。必给，不是可选：
   * 各接一半的漏接不报错——点引用不跳、右键没菜单、`#` 不弹补全。
   * 宿主面的身体覆写（`rowBodies`）随编辑器实例走（构造选项），不经 `wire` 转手。
   */
  wire: (ed: BlockEditor, change: (kind: string) => void) => void
  /**
   * **宿主面的身体覆写**（查询/自动化/定义体用宿主面的缓存）。
   *
   * 卡片读态与卡片里的岛是同一张卡的两个面：岛拿宿主面的缓存，身体实例跨
   * 「进编辑／退编辑」是**搬家收养**不是重建（冻结成员／stale／滚动都活着）。
   * 不给 ＝ 用编辑器自己的缓存（大纲、窗口照旧）。`codeBody` 不在这一组——
   * 写态必须经一台编辑器，代码壳永远由画它的那台编辑器自己养。
   */
  rowBodies?: RowBodyOverrides
  /** 编辑器里的编辑（`kind !== 'load'`）：落盘、刷角标 */
  onChange: (kind: string) => void
  /** 获得焦点：装配层把「活动编辑器」切过来（键位走命令层，认的是它） */
  onFocus: (ed: BlockEditor) => void
  /**
   * **块选区变了**（ids ＝ 当前可见行的整块选区；空数组＝没有块选区）。
   *
   * 与 `onChange` 分开：选区不是内容写，不该落盘/刷角标；消费者只拿它更新
   * 这一面自己的选择态（查询视图的批量条）。光标每动一次都会回调，消费者自己
   * 按集合判等去重。
   */
  onBlockSelection?: (ids: readonly string[]) => void
  /** 批量选择的选中态；点选、全选与批量动作归承载它的视图宿主 */
  rowSelection?: { has: (id: string) => boolean }
  /**
   * 结构动作能在哪一层寻址（见 `ViewOpts.structuralScope`）。
   * 反链/查询结果/镜像的根是派生的，传 `'roots'`；正文不传。
   */
  structuralScope?: 'document' | 'roots'
  /**
   * **这一台只改内容、不做结构写**（默认 false；见 `ViewOpts.noStructure`）。
   * 单块编辑面（导图节点）用：子块由外面画，这里建子块／拆块／移动／删除都会造出看不见的块。
   */
  noStructure?: boolean
  /**
   * **段根可不可以删**（默认可）。根是真实块，删除＝软删（⌘Z 可回），面随后按
   * store 重算收尾——派生行、页签身体都吃这个默认。显式关闭的只有**绑定单一块、
   * 没有重算可依赖的岛**：侧槽窗口（根是钉住的锚块，删掉窗口就没有对象）与
   * 卡片格（岛与块 id 绑定，提交路径假定块存在）。
   */
  allowRootRemove?: boolean
  /**
   * 删掉最后一段时补不补空块落点（默认补）。页签身体关掉：一段恒一页，
   * fill 会把「删这一页」变成「原地换空块」，落点由视图层回落激活页给。
   */
  rootRemoveFill?: boolean
  /**
   * 冻结判据的范围，默认＝岛根。挂载区要连 tab 条一起算「有人在这」——
   * 焦点落在 tab 按钮上时重排 tab 条，同样会把正被按的那颗换掉。
   */
  area?: HTMLElement
  /**
   * 这一列自己的滚动容器（省略 ＝ 没有自己的滚动，随外层卡片滚，全部行都挂载）。
   * 给了它，行就按视口窗口挂载——整页内容住进来的面（分屏）必须给。
   */
  scroller?: HTMLElement
  /**
   * **一屏就是这一块**（分屏副面板）：根行画大标题／封面，跟随文档排版模式，画段边插入标记。
   * 缺省是「别人屏上的一张卡」，根行只是普通一行。
   */
  focusSurface?: boolean
  /** 外部变化到重载的防抖窗口。挂载区重查更贵（要跑查询），给 200 */
  debounceMs?: number
  /**
   * 这一份装载是「某次露面的岛」时填**露面宿主块 id**：透传给编辑器，
   * 镜像宿主行操作按它认宿主；普通子块仍按源子树块操作。
   */
  embedHostId?: string
  /** 镜像岛所属的外层编辑器（宿主行住在那台 doc 里） */
  embedOwner?: BlockEditor
  /**
   * **这份装载里要不要展开露面块的身体**。默认 `true`。
   *
   * 镜像的身体本身是一份装载：它里面的露面块只画占位（深度 1 的构造性截断），
   * 否则「A 的子树里嵌了 A」会递归渲染。
   */
  embedBodies?: boolean
  /**
   * 自动镜像岛指向别名根行（页面/标签）：只收紧该根行并隐藏重复页头、工具按钮与属性摘要。
   */
  autoMirrorAliasRoot?: boolean
  /** 自动镜像岛：depth=0 源行块标只画用户显式图标，无则普通圆点（不叠标签默认 #） */
  mirrorIsland?: boolean
  /**
   * 镜像岛：源块在其他编辑器里写入时，按改动 id 直接刷新本岛已挂载行，不等防抖重载。
   * 本岛自己有焦点/组合/指针按下（活动草稿）时让路，仍由既有重载策略兜底。
   */
  liveMirror?: boolean
  /** 独立小窗：系统失焦后 DOM 仍可能保留 activeElement；结构变更不得把已删行冻住。 */
  liveWindow?: { reloadOwn: () => boolean }
  /** 露面镜像岛（镜像源块身体）：Esc 正常退出时清选中而不造块选区 */
  mirrorBody?: boolean
  /** 折叠镜像源块内 Esc：交回外层同一宿主的元素框选（展开态返回 false） */
  returnEmbedMirror?: () => boolean
  /** 展开镜像岛的普通块边界导航：越出岛交回外层摆放 */
  leaveEmbedEdge?: (dir: -1 | 1, horizontal?: boolean) => boolean
  /** 面包屑的就地展开／逐层收起（省略则事件层退回 focusBlock） */
  onExpandContext?: (ancestorId: string, rowId: string) => void
  onContextBack?: (rootId: string) => void
  /** 分段大纲的组头翻折叠（扣行重装归装配层；编辑器只报组键） */
  onGroupToggle?: (key: string, all: boolean) => void
  /**
   * **空块占位文案**（省略＝不挂占位）。
   *
   * 抬头那类落点里，这一行不是「一块空内容」而是「这个名字还是空的」。
   * ⚠️ 与虚拟化占位（`BlockEditor` 的 `placeholder()`）不是一件事。
   */
  emptyPlaceholder?: string
}

export class EditableBlock {
  /**
   * **岛根**：`contenteditable=false` ＋ `data-edit-island`。
   *
   * 两个标记各管一件事：断链（嵌进任何可编辑宿主，焦点都归里层，不打给外层）；
   * 认岛（外层编辑器按这一格判「焦点在别人的地盘上」，于是不在打字期间重排这片 DOM）。
   * `display: contents` ⇒ 不产生盒子，放进谁的布局都不改变几何。
   */
  readonly root: HTMLElement
  /** 编辑器宿主（消费者的元素，`contenteditable=true` 由 `BlockEditor` 落上） */
  readonly host: HTMLElement
  private readonly deps: EditableBlockDeps
  private readonly area: HTMLElement
  private editor: BlockEditor | null = null
  private readonly offStore: () => void
  private readonly offPointer: () => void
  /**
   * **外部变化之后要不要／什么时候重装这一栏**的那份状态机（欠账、合并、补做、指针）。
   *
   * 冻结判据在这里给：这一片只有自己一台编辑器，焦点落在区域里**任何东西**上都算
   * 「有人在这」——包括挂载区连带的 tab 条（重排 tab 条同样会把正被按的那颗换掉）。
   * 这与正文那份判据的域不同，所以各给各的，不并。
   */
  private readonly reloader: ReloadPolicy

  constructor(deps: EditableBlockDeps) {
    this.deps = deps
    this.host = deps.host
    this.root = document.createElement('div')
    this.root.className = 'editable-block'
    this.root.setAttribute(EDIT_ISLAND_ATTR, '1')
    this.root.contentEditable = 'false'
    this.root.appendChild(this.host)
    this.area = deps.area ?? this.root

    const composing = (): boolean => this.editor?.probe.isComposing === true || inputSession.isComposing
    this.reloader = new ReloadPolicy({
      frozen: () => composing() || ((!deps.liveWindow || document.hasFocus()) && (
        this.area.contains(document.activeElement) || inputSession.isAnchorInside(this.area)
      )),
      ...(deps.liveWindow ? { frozenHard: composing } : {}),
      debounceMs: deps.debounceMs ?? DEBOUNCE_MS,
      onReload: (ids) => this.deps.load(this.editor, ids),
    })

    /**
     * **唯一的重载入口**：所有外部变化都从这一条路走。自己的编辑不算外部——
     * 那一行编辑器自己已经画过，但「这一栏装谁」可能因此过期（成员判定读内容），
     * 所以仍记一笔欠的，等离开这里再补，不在打字途中重排。
     *
     * ⚠️ **结构变化不交 ids**（交 `undefined`，走消费方「拿不到 ids 按全量重取」那条路）：
     *    ids 过滤读的是**移动之后**的 doc——被移走的块已经不在本视图的子树里，
     *    过滤就把它判成「与己无关」，槽里那台就停在旧层级（真踩过：正文反缩进
     *    一个窗口卡里的子块，窗口还画着它）。正文键入照旧按 id 便宜重画。
     */
    this.offStore = deps.store.subscribe((source, ids, structural, relations) => {
      const labelSources = relations?.labelSources
      const labelTargets = relations?.labelTargets
      const ed = this.editor
      const own = ed ? isOwnEdit(source, ed) : false
      /**
       * 镜像岛：源在别的编辑器（同屏正文／左右面板）逐字写入时，按改动 id 直接刷新
       * 已挂载行，不等防抖重载；显式别名块不产生 labelTargets，不能借改名传播带过。
       * 本岛在输入/组合/指针按下时让路（活动草稿与独立折叠保持原样）。
       */
      const liveHandled = ed && !own && deps.liveMirror === true ? this.liveMirror(ids, structural === true) : null
      // EditableBlock 关闭了编辑器 autoReload：改名传播必须在此同步重画已挂载依赖行
      if (ed) {
        const handled = liveHandled?.handled
        const rest = (list: readonly string[]): readonly string[] =>
          handled && handled.size > 0 ? list.filter((id) => !handled.has(id)) : list
        if (labelSources && labelSources.length > 0) {
          const next = rest(labelSources)
          if (next.length > 0) ed.renderLabelSources(next)
        }
        if (labelTargets && labelTargets.length > 0 && (!own || this.reloader.frozen())) {
          const next = rest(labelTargets)
          if (next.length > 0) ed.renderLabelTargets(next)
        }
      }
      if (liveHandled?.complete === true) return
      // 固定记录小窗的本地正常编辑已画完；唯有绑定失效／恢复才需要重取自己这一笔。
      if (deps.liveWindow && own && !deps.liveWindow.reloadOwn()) return
      const liveStructure = deps.liveWindow !== undefined && structural === true
      this.reloader.touch(own || structural === true ? undefined : ids, liveStructure)
      if (liveStructure) queueMicrotask(() => this.reloader.flush())
    })

    /**
     * 指针按下期间不重载。绑在 document 上（捕获）：按下后拖出本区域再抬起也要放开，
     * 否则一次「按下-拖走-松手」就把这片永远冻住。放开路径（含原生拖拽收走指针的
     * `pointercancel`／`dragend`）与延迟一拍的道理见 `bindPressFreeze`。
     */
    this.offPointer = bindPressFreeze(
      () => this.reloader.setPointerDown(true),
      () => this.reloader.setPointerDown(false),
    )

    /**
     * 焦点离开这片区域：补一次欠下的重载。挂载区原来的行为是「离开必重画」，
     * 这里收成「欠了才补」——没欠的时候重画只是白做，而且重建 tab 条这类 DOM
     * 每一次都是一次风险。
     */
    this.area.addEventListener('focusout', () => {
      window.setTimeout(() => {
        if (this.area.contains(document.activeElement)) return
        const ed = this.editor
        if (ed) inputSession.end(ed)
        this.reloader.flush()
      }, 0)
    })
  }

  /** 编辑器实例（懒建时还没有）。装配层判「活动编辑器」、取写事务 source 都用它 */
  get ed(): BlockEditor | null {
    return this.editor
  }

  /**
   * 镜像岛的源写入点射刷新：本岛在输入/组合/指针按下时返回 `null`（交给重载策略保留草稿）；
   * `complete` 为真表示这批改动已全部处理，不再排防抖重载。
   */
  private liveMirror(
    ids: readonly string[] | undefined,
    structural: boolean,
  ): { handled: Set<string>; complete: boolean } | null {
    const ed = this.editor
    if (!ed) return null
    if (
      this.reloader.pointerDownNow() ||
      ed.probe.isComposing ||
      inputSession.editor === ed ||
      inputSession.isAnchorInside(this.area)
    ) {
      return null
    }
    const active = document.activeElement
    if (active instanceof Node && this.area.contains(active)) return null
    return ed.refreshMirrorLive(ids, structural)
  }

  /**
   * **同步收尾**：把当前那一行的 DOM 内容推入模型，并收一次编辑边界。
   *
   * 为什么要有这个入口：`focusout` 那条补 flush 是**延迟一拍**的（`setTimeout(0)`），
   * 而覆盖层关闭是「先 remove DOM 再还焦点」——焦点事件不保证派发，等不到那一拍。
   * 关掉一个正在编辑的浮层时，最后一笔要在这里落地，不能指望 blur。
   *
   * 幂等：正文每条 `input` 都已经同步过一次（见 `editor-events`），这里再推一遍
   * 在内容相同时是 no-op；组合期也推——模型一直是 DOM 的投影，收尾只是对齐。
   */
  flush(): void {
    const ed = this.editor
    if (!ed) return
    const id = ed.caretBlock()
    if (!id) return
    ed.syncFromDom(id, false)
    ed.commitEdit(id)
  }

  /** 建那一个编辑器；建了就一直复用（重建一次，撤销栈与选区就丢一次） */
  ensureEditor(): BlockEditor {
    if (this.editor) return this.editor
    const ed = new BlockEditor({
      container: this.host,
      blankArea: this.deps.scroller ?? this.host,
      // 记录视图：没有「视图级同级」——不画段边插入标记。删段根默认放行
      //（根是真实块，删除＝软删，面按 store 重算收尾）；绑定单一块的岛显式关闭
      allowInsertMarks: this.deps.focusSurface === true,
      ...(this.deps.focusSurface === true ? { focusSurface: true } : {}),
      ...(this.deps.rowSelection ? { rowSelection: this.deps.rowSelection } : {}),
      allowRootRemove: this.deps.allowRootRemove !== false,
      rootRemoveFill: this.deps.rootRemoveFill !== false,
      // 重载节奏归本组件（唯一一条路径），编辑器不再自己跟随 store
      autoReload: false,
      store: this.deps.store,
      write: this.deps.write,
      // 折叠态是视图私有的（在块底收起一行，不该让正文里那一块也收起来）
      doc: {
        roots: [...(this.deps.initialRoots ?? [])],
        folded: { ...(this.deps.initialFolded ?? {}) },
        ...(this.deps.initialBodyFolded !== undefined
          ? { bodyFolded: { ...this.deps.initialBodyFolded } }
          : {}),
        ...(this.deps.viewRootId ? { viewRootId: this.deps.viewRootId } : {}),
        ...(this.deps.displayProps !== undefined ? { displayProps: [...this.deps.displayProps] } : {}),
      },
      ...(this.deps.embedBodies === false ? { embedBodies: false } : {}),
      ...(this.deps.autoMirrorAliasRoot === true ? { autoMirrorAliasRoot: true } : {}),
      ...(this.deps.mirrorIsland === true ? { mirrorIsland: true } : {}),
      ...(this.deps.mirrorBody === true ? { mirrorBody: true } : {}),
      ...(this.deps.returnEmbedMirror ? { returnEmbedMirror: this.deps.returnEmbedMirror } : {}),
      ...(this.deps.embedHostId ? { embedHostId: this.deps.embedHostId } : {}),
      ...(this.deps.embedOwner ? { embedOwner: this.deps.embedOwner } : {}),
      ...(this.deps.leaveEmbedEdge ? { leaveEmbedEdge: this.deps.leaveEmbedEdge } : {}),
      ...(this.deps.structuralScope ? { structuralScope: this.deps.structuralScope } : {}),
      ...(this.deps.noStructure ? { noStructure: true } : {}),
      ...(this.deps.emptyPlaceholder !== undefined ? { emptyPlaceholder: this.deps.emptyPlaceholder } : {}),
      onExpandContext: this.deps.onExpandContext,
      onContextBack: this.deps.onContextBack,
      onGroupToggle: this.deps.onGroupToggle,
      ...(this.deps.rowBodies ? { rowBodies: this.deps.rowBodies } : {}),
    })
    this.deps.wire(ed, (kind) => {
      // `load` 是装载自己的回声，不是编辑；落盘该跳过它
      if (kind !== 'load') this.deps.onChange(kind)
    })
    /**
     * 块选区的回声：`wire` 先把 `selChange` 接到角标/菜单上，这里在它之后**包一层**——
     * 不能替换，否则正文那块「选区变了」的既有回声全丢。
     */
    if (this.deps.onBlockSelection) {
      const prev = ed.events.selChange
      const report = this.deps.onBlockSelection
      let last: string[] = []
      ed.events.selChange = () => {
        prev?.()
        const ids = ed.bsel.blockSelectionIds()
        /**
         * 只在「有块选区」或「块选区刚消失」时推。光标在正文里移动（一直空）
         * 不该清掉用行首 checkbox 建的选择——那是一次显式的批量目标，不是光标状态。
         */
        if (ids.length > 0) report(ids)
        else if (last.length > 0) report([])
        last = ids
      }
    }
    /**
     * **首帧在 `wire` 之前就画完了**（`BlockEditor` 构造函数末尾 `renderAll()`），
     * 而身体回调（图片/代码/露面）住在 `ed.events` 里 ⇒ 不补这一拍，岛里的图片块
     * 只剩说明行，直到某次重画才出现（实测：折叠一下身体才「变出来」）。
     * 岛是**按需**建的（一格/一张卡一台），多画一帧不改变量级。
     */
    ed.renderAll()
    this.host.addEventListener('focusin', (e) => {
      const target = e.target instanceof Element ? e.target : null
      const island = target?.closest(`[${EDIT_ISLAND_ATTR}]`) ?? null
      // 焦点进里层编辑岛时，焦点事件继续冒泡到外层宿主；活动编辑器归最里层那一台
      if (island && island !== this.root) return
      inputSession.start(ed)
      this.deps.onFocus(ed)
    })
    // 惰性判据：没有这一格就没有「编辑器已建」可读
    this.host.dataset.editor = '1'
    this.editor = ed
    return ed
  }

  /** 从文档里摘掉这个组件：退订、卸事件（游离容器不该继续被重画） */
  dispose(): void {
    this.offStore()
    this.offPointer()
    this.reloader.dispose()
    const ed = this.editor
    if (ed) inputSession.end(ed)
    this.editor?.dispose()
    this.editor = null
  }
}
