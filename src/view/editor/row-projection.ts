/**
 * **可见行投影**（DOM-free）：把「这一屏画哪些行」的缓存、行索引与行位置收在一处。
 *
 * 从 `editor.ts` 抽出来的理由（判据是**缝**，不是行数）：这一块的失效键、
 * 缓存代际与读法都是自洽的一组——消费方只有编辑器的渲染路径与上下文键，
 * 生命周期跟着「装载的 Doc / 折叠态 / 树的形状」，领域语义是「可见行投影」。
 * 抽出来之后它是纯的（不碰 DOM、不碰 store 的写面），可以像 `height-index`
 * 一样直接单测失效边界，而不必起 Electron 探针。
 *
 * **五个失效轴**（每一轴的判据见下方缓存键的注释）：
 *   · 装载形状：`doc` 身份、`roots` 身份、`folded` 对象身份、`focusRoot*`、`viewRootId`；
 *   · 结构：`structureRevision`（parent/prev/exist/换库）；
 *   · 属性：`propsRevision`（`_activeView`／`_query` 决定哪一行画身体、子块让不让位）；
 *   · 内容：`revision`——**只**影响筛选结果（筛选可读正文/标签），不影响行集合；
 *   · 画不画身体：`withBody()`（`events.viewBody` 已接）。
 *
 * ⚠️ 缓存的是**数组本体**：调用方只读（`find`／`filter`／遍历），不要原地排序/增删。
 * ⚠️ 行里的 `block` 是活引用：正文改了不需要重算行，读 `.content` 自然是新值。
 * ⚠️ **`doc` / `roots` 按不可变使用**：原地 `roots.push` 不换身份 ⇒ 缓存不失效。
 *    不经事务的追加（下滚加载）必须换一份 `doc`；经事务的结构变化由 `structureRevision` 覆盖。
 */
import {
  filterVisibleRows,
  flatten,
  hasChildrenViewBody,
  passThroughRefTarget,
  pathTo,
  styleOf,
  visibleRows,
  type Block,
  type Doc,
  type RowVerdict,
  type VisibleRow,
} from '../../core/index.ts'

/** 行筛选判据（三态：keep／drop／neutral） */
export type RowVerdictFn = (block: Block, path: readonly Block[]) => RowVerdict

/**
 * 行筛选的完整形状。
 *
 * `verdict` 是命中判定；`expandRoots` 是**命中行的投影规则**：返回 true 的命中行
 * 是上下文根（传递型引用），它的子树随它一起可见。两者分开，避免把显示规则写进条件。
 */
export interface RowFilterSpec {
  verdict: RowVerdictFn
  expandRoots?: (block: Block, path: readonly Block[]) => boolean
}

/** 兼容旧调用点：纯函数就是只有 `verdict` 的 spec */
export type RowFilter = RowVerdictFn | RowFilterSpec

/**
 * **一次筛选投影的完整输入**：spec ＋ 保护集（光标链/工作集，光标链不在命中里也要留）。
 * 编辑器与导出面吃同一份：`RowProjection.rows()` 现算它，导出在调用那一刻拍下它。
 */
export interface RowFilterInput extends RowFilterSpec {
  protect?: ReadonlySet<string>
}

const EMPTY_IDS: ReadonlySet<string> = new Set()

/**
 * 展开根的**可见后代**（不含根自己）。按行数组的 depth 游标扫一遍：
 * 根以下的行加进 context，直到深度退回根这一层。显式 `drop` 仍由 `filterVisibleRows`
 * 处理——context 只是「本来不命中、因为住在传递型引用下面而当上下文」。
 */
function contextOfRoots(rows: readonly VisibleRow[], roots: ReadonlySet<string>): ReadonlySet<string> {
  if (roots.size === 0) return EMPTY_IDS
  const rootDepths = new Map<string, number>()
  for (const r of rows) if (roots.has(r.block.id)) rootDepths.set(r.block.id, r.depth)
  const out = new Set<string>()
  let active: number | null = null
  for (const r of rows) {
    if (active !== null && r.depth <= active) active = null
    if (active !== null) out.add(r.block.id)
    const d = rootDepths.get(r.block.id)
    if (d !== undefined) active = d
  }
  return out
}

/**
 * **筛选投影（纯函数）**：一份 Doc ＋ 一份筛选输入 → 可见行。
 *
 * 这就是编辑器 `rows()` 里那段逻辑抽出来后的形状——临时展开传递型命中行（不改入参 Doc）、
 * 命中行留上下文、保护集豁免、`drop` 连子树去掉。导出面与编辑器共用它，
 * 「页面展示啥」在行集合这一层就不会有第二份答案。
 *
 * `baseline` 是筛前基线（展开后、筛选前的可见行数），结果计数的分母吃它。
 */
export function projectFilteredRows(
  doc: Doc,
  filter: RowFilterInput,
  bodyHosts?: (block: Block) => boolean,
): { rows: VisibleRow[]; baseline: number } {
  const roots = new Set<string>()
  if (filter.expandRoots !== undefined) {
    for (const block of flatten(doc)) {
      if (passThroughRefTarget(block) === null) continue
      const path = pathTo(doc, block.id)
      if (!path) continue
      if (!filter.expandRoots(block, path.slice(0, -1))) continue
      roots.add(block.id)
    }
  }
  const folded =
    roots.size === 0
      ? doc.folded
      : (() => {
          const next = { ...(doc.folded ?? {}) }
          for (const id of roots) delete next[id]
          return next
        })()
  const all = visibleRows(roots.size === 0 ? doc : { ...doc, folded }, bodyHosts ? { bodyHosts } : {}).filter(
    (r) => !r.hidden,
  )
  const rows = filterVisibleRows(all, (r, path) => filter.verdict(r.block, path), filter.protect ?? EMPTY_IDS, contextOfRoots(all, roots))
  return { rows, baseline: all.length }
}

/** 只读的三个修订号（`BlockStore` 满足这个形状；测试可传哑对象） */
export interface RowRevisions {
  structureRevision: number
  propsRevision: number
  revision: number
}

export interface RowProjectionDeps {
  /** 装载的那份文档（`loadPage` 会换对象，所以传 getter） */
  doc: () => Doc
  revisions: () => RowRevisions
  /** 此刻的行筛选判据；`null` ＝ 不筛 */
  filter: () => RowFilter | null
  /**
   * 本实例的**主编辑区**此刻是否拿着焦点（`BlockEditor.ownFocus()`）。
   * 只有拿着焦点时 `caret`／`pinned` 才参与行筛选：镜头不因点进正文而消失。
   */
  focused: () => boolean
  /** 光标块（筛选时它与祖先链是编辑现场的一部分） */
  caret: () => string | null
  /**
   * **当前编辑会话的工作集**：光标块、结构动作前后的落点、刚建/刚动的块。
   * 行投影把它们当命中（连祖先链留下），但不豁免整页——未参与编辑的行照常隐藏。
   * 集合按不可变替换（新会话/新动作换新 Set），缓存的同一性才有意义。
   */
  pinned: () => ReadonlySet<string>
  /** 这一屏真会画身体吗（查询块/露面行的身体让子块行让位） */
  withBody: () => boolean
  /** 调用计数（可选；诊断面读，测试不传） */
  probe?: { rowsCalls: number; rowsAllCalls: number }
}

export class RowProjection {
  // 不用参数属性：Node 的 strip-only 模式不支持 `constructor(private x)`（单测直接跑 TS）
  private readonly deps: RowProjectionDeps

  constructor(deps: RowProjectionDeps) {
    this.deps = deps
  }

  /**
   * **当前装载的活块数**（`flatten(doc).length` 的口径：含折叠隐藏、不含软删）。
   * 角标、诊断快照、按键上下文的 `blockCount` 每次按键都读它；跟着投影换代重算一次。
   */
  get blockCount(): number {
    return this.liveBlocks
  }
  private liveBlocks = 0

  private rawCache: {
    doc: Doc
    roots: Doc['roots']
    folded: Doc['folded']
    focusRootId: string | undefined
    focusRootOpen: boolean | undefined
    viewRootId: string | undefined
    structureRev: number
    propsRev: number
    withBody: boolean
    rows: VisibleRow[]
  } | null = null

  /** 与投影同一代的行索引（`blockId → VisibleRow`） */
  private rowIndex: Map<string, VisibleRow> | null = null
  /** 与投影同一代的行位置（`blockId → 行下标`） */
  private rowPos: Map<string, number> | null = null
  /** 行位置表对应的是哪一份行数组（筛选会换数组，索引必须跟着换） */
  private rowPosFor: readonly VisibleRow[] | null = null

  private filteredCache: {
    doc: Doc
    folded: Doc['folded']
    filter: RowFilter
    caret: string | null
    pinned: ReadonlySet<string> | null
    rev: number
    /** 筛前基线（含为传递型命中行临时展开的子块）：结果计数的分母 */
    baseline: number
    rows: VisibleRow[]
  } | null = null

  /** 这一块在**当前可见行**里的下标（不在这一屏/没有行 ⇒ undefined） */
  rowPosition(id: string): number | undefined {
    return this.rowPos?.get(id)
  }

  /** 这一块此刻的**可见行**（命中行索引 O(1)；没有就现算一次并查） */
  rowOf(id: string): VisibleRow | undefined {
    // 属性/结构写入后 rowIndex 可能是上一代的（让位、depth 都变了）；先换代再读。
    this.rawRows()
    const hit = this.rowIndex?.get(id)
    if (hit) return hit
    return this.rows().find((r) => r.block.id === id)
  }

  /** 全部可见行（**不筛**）：筛选的候选与计数读它（筛过的那份会让候选自己消失） */
  rowsAll(): VisibleRow[] {
    if (this.deps.probe) this.deps.probe.rowsAllCalls++
    return this.rawRows()
  }

  /**
   * **追加根的增量投影**：只对新追加的根算可见行，已装的天不回扫。
   *
   * 前提与全量重算等价：旧根是新根的原样前缀、折叠/聚焦/视图/修订号都没变、
   * 没有筛选。新根作为独立段追加在末尾，祖先栈与段尾从 depth 0 重置；只有
   * 根级列表序号（`ol` 延续）会跨根继承——判断不了就退回全量，不猜。
   *
   * 返回新增的可见行（非 hidden）；不满足条件返回 null（调用方退回整页）。
   */
  appendRoots(prevDoc: Doc, nextDoc: Doc): VisibleRow[] | null {
    if (this.deps.filter() !== null) return null
    const c = this.rawCache
    if (c === null || c.doc !== prevDoc || c.roots !== prevDoc.roots) return null
    if (nextDoc.roots.length <= prevDoc.roots.length) return null
    for (let i = 0; i < prevDoc.roots.length; i++) {
      if (nextDoc.roots[i] !== prevDoc.roots[i]) return null
    }
    if (!this.rowIndex || !this.rowPos || this.rowPosFor !== c.rows) return null
    const revisions = this.deps.revisions()
    const withBody = this.deps.withBody()
    if (
      c.folded !== nextDoc.folded ||
      c.focusRootId !== nextDoc.focusRootId ||
      c.focusRootOpen !== nextDoc.focusRootOpen ||
      c.viewRootId !== nextDoc.viewRootId ||
      c.structureRev !== revisions.structureRevision ||
      c.propsRev !== revisions.propsRevision ||
      c.withBody !== withBody
    ) {
      return null
    }
    const prevLast = prevDoc.roots[prevDoc.roots.length - 1]
    const appended = nextDoc.roots.slice(prevDoc.roots.length)
    if ((prevLast !== undefined && styleOf(prevLast) === 'ol') || appended.some((b) => styleOf(b) === 'ol')) return null
    const sub: Doc = { ...nextDoc, roots: appended }
    const all = visibleRows(sub, { ...(withBody ? { bodyHosts: hasChildrenViewBody } : {}) })
    const added = all.filter((r) => !r.hidden)
    this.liveBlocks += withBody ? flatten(sub).length : all.length
    const rows = [...c.rows, ...added]
    const base = c.rows.length
    for (let i = 0; i < added.length; i++) {
      const r = added[i]!
      this.rowIndex.set(r.block.id, r)
      this.rowPos.set(r.block.id, base + i)
    }
    this.rawCache = { ...c, doc: nextDoc, roots: nextDoc.roots, rows }
    this.rowPosFor = rows
    this.filteredCache = null
    return added
  }

  /** 可见行（折叠的子树已排除；有筛选时只留命中行与它们的上下文） */
  rows(): VisibleRow[] {
    if (this.deps.probe) this.deps.probe.rowsCalls++
    const filter = this.deps.filter()
    if (!filter) return this.rawRows()
    const spec: RowFilterSpec = typeof filter === 'function' ? { verdict: filter } : filter
    const doc = this.deps.doc()
    /**
     * **镜头不藏编辑现场**，但也不因点进正文就整页展开。
     *
     * 保护集只有两件：光标链（正在编辑的那一行永远可见）＋ 当前编辑会话的工作集
     * （`pinned`：结构动作前后的落点、刚建/刚动的块）。未参与编辑的行照常被筛掉。
     * 这样 Enter 拆出的另一半、菜单新建的块、段边＋建的块都不会凭空消失，
     * 而用户在看筛选结果时点进一行，也不会把整页噪声放回来。
     */
    const focused = this.deps.focused()
    const caret = focused ? this.deps.caret() : null
    const pinned = focused ? this.deps.pinned() : null
    /**
     * 筛选结果也**按代复用**：判据、光标链、保护集与模型都没动过时，同一份 `all` 的
     * 筛选结果不会变。滚动/换窗会反复问 `rows()`，没有这一格就退化成每次 O(可见行)
     * （高度索引也就永远建在同一份新数组上）。
     * ⚠️ 内容改动会推 `revision`：筛选可以读正文/标签，所以它必须参与失效。
     */
    const rev = this.deps.revisions().revision
    const cached = this.filteredCache
    if (
      cached &&
      cached.doc === doc &&
      cached.folded === doc.folded &&
      cached.filter === filter &&
      cached.caret === caret &&
      cached.pinned === pinned &&
      cached.rev === rev
    ) {
      this.ensureRowPos(cached.rows)
      return cached.rows
    }
    this.rawRows()
    const { rows, baseline } = projectFilteredRows(
      doc,
      { ...spec, protect: this.protectNow() },
      this.deps.withBody() ? hasChildrenViewBody : undefined,
    )
    this.filteredCache = { doc, folded: doc.folded, filter, caret, pinned, rev, baseline, rows }
    this.ensureRowPos(rows)
    return rows
  }

  /** 此刻生效的筛选规格（提供方现读，归一成 spec 形状）；没筛 ⇒ null。导出面拍快照吃它 */
  filterSpec(): RowFilterSpec | null {
    const filter = this.deps.filter()
    if (!filter) return null
    return typeof filter === 'function' ? { verdict: filter } : filter
  }

  /**
   * **编辑现场保护集**（光标链 ＋ 当前会话工作集，仅聚焦时）：筛选不藏正在编辑的行。
   * 导出面拍快照时带上它，图里的行集合才与屏上所见一致。
   */
  protectNow(): ReadonlySet<string> {
    if (!this.deps.focused()) return EMPTY_IDS
    const protect = new Set<string>(this.deps.pinned())
    const caret = this.deps.caret()
    if (caret !== null) {
      const chain = pathTo(this.deps.doc(), caret)
      if (chain) for (const b of chain) protect.add(b.id)
      else protect.add(caret)
    }
    return protect
  }

  /**
   * 结果计数的分母：与 `rows()` 使用同一份（可能被传递型命中行临时展开过的）基线。
   * 没有筛选时就是普通可见行；有筛选时调用 `rows()` 保证基线是这一代。
   */
  baselineCount(): number {
    if (!this.deps.filter()) return this.rawRows().length
    this.rows()
    return this.filteredCache?.baseline ?? this.rawRows().length
  }

  private rawRows(): VisibleRow[] {
    const doc = this.deps.doc()
    const withBody = this.deps.withBody()
    const revisions = this.deps.revisions()
    const structureRev = revisions.structureRevision
    const propsRev = revisions.propsRevision
    const c = this.rawCache
    if (
      c !== null &&
      c.doc === doc &&
      c.roots === doc.roots &&
      c.folded === doc.folded &&
      c.focusRootId === doc.focusRootId &&
      c.focusRootOpen === doc.focusRootOpen &&
      c.viewRootId === doc.viewRootId &&
      c.structureRev === structureRev &&
      c.propsRev === propsRev &&
      c.withBody === withBody
    ) {
      return c.rows
    }
    /**
     * 活块数的口径是 `flatten(doc)`（含折叠隐藏、不含软删）。
     *
     * 没有身体宿主时，`visibleRows` 走到的节点就是 `flatten` 的全集 ⇒ 直接用它
     * 这一趟的输出长度，不再单独摊平一遍。有身体宿主时，身体子树被跳过
     * （children 由视图宿主渲染，不在正文行里）⇒ 仍需 `flatten` 补上那一段；
     * 这条分支只属于容器视图，低频。
     */
    const all = visibleRows(doc, {
      // 只有这一屏真会画身体的编辑器才让子块行让位（没有 viewBody 回调的
      // 里层编辑器——挂载区／镜像／查询结果——子块仍照常画）
      ...(withBody ? { bodyHosts: hasChildrenViewBody } : {}),
    })
    this.liveBlocks = withBody ? flatten(doc).length : all.length
    const rows = all.filter((r) => !r.hidden)
    this.rawCache = {
      doc,
      roots: doc.roots,
      folded: doc.folded,
      focusRootId: doc.focusRootId,
      focusRootOpen: doc.focusRootOpen,
      viewRootId: doc.viewRootId,
      structureRev,
      propsRev,
      withBody,
      rows,
    }
    this.rowIndex = new Map(rows.map((r) => [r.block.id, r]))
    this.ensureRowPos(rows)
    return rows
  }

  /** 让行位置表对上这一份行数组（O(N)，只在数组换代时走） */
  private ensureRowPos(rows: VisibleRow[]): void {
    if (this.rowPosFor === rows) return
    this.rowPos = new Map(rows.map((r, i) => [r.block.id, i]))
    this.rowPosFor = rows
  }
}
