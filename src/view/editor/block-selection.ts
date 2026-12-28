/**
 * 块级选区：**跨块选中一段**（⌘A／Shift+↑↓／鼠标从正文外起拖）。
 *
 * 从 BlockEditor 拆出的协作对象：自有状态只有 `blockSel`／`mouseSel` 两个，
 * 其余一律经 `ed`（doc／模型选区／渲染／事务）——它没有自己的不变量，
 * 「只选可见行」「删只删最上层根」都是编辑器口径的投影，不另立第二份。
 */
import {
  blockIdsOf,
  canWriteText,
  coveredRootClears,
  flatten,
  hasBody,
  isDividerBlock,
  locate,
  plainLen,
  runShiftTarget,
  topMostBlocks,
  verticalCaretOffset,
  walkForest,
  writeBlockContent,
  type Block,
  type CoveredEnds,
  type Sel,
} from '../../core/index.ts'
import { joinPlates, plateRows } from './row-plate.ts'
import type { BlockEditor } from './editor.ts'
import { withEditMotion } from './edit-motion.ts'
import { enterCodeBody } from './code-body.ts'
import { offsetIn } from './dom-text.ts'
import { offsetAtPoint } from './hit-paint.ts'
import { rowHitById, rowHitByY, rowSelectable, type RowHost } from './row-hit.ts'
import { rowFlowEl, rowTxEl, txShown } from './row-dom.ts'
import { planBlockExpansion } from './select-all-plan.ts'
import { coverSubtrees, stepHead } from './subtree-cover.ts'

/** 块选区从哪来：Esc 退出时要还原的那一格，或跨块划字的整段（`ed.sel` 在选区态为空，别处拿不到） */
export type BlockSelOrigin = { kind: 'caret'; blockId: string; off: number } | { kind: 'text'; sel: Sel }

export interface BlockSel {
  /** 手势真正经过的行。逐块写属性（标签、颜色、类型）只落在这些行上 */
  picked: readonly string[]
  /** 画面上选中的行＝`picked` 补齐各自看得见的子树；`paintBlockSel` 按此刻的行重算 */
  ids: string[]
  anchor: string
  /** 活动端：⇧↑/⇧↓ 与拖动挪的是它。补齐子树之后它不一定在 `ids` 的边上，推不出来 */
  head?: string
  origin?: BlockSelOrigin
}

/**
 * 方向键的三种结局——把「这一键归谁」与「落点变没变」分成两件事。
 *
 * - `native`：键归浏览器。只有两种情形该给这个值——**块内**行盒移动（多行块的非边界行），
 *   以及相邻行是能落光标的正文、让浏览器按行盒跨过去（同轴跨行是它擅长的）。
 * - `moved`：落点由这里给出（落光标 / 整块选中对象行）。
 * - `stop`：到了**真边界**（没有相邻行），或这个选区形态下方向键没有定义——吞掉，原地不动。
 *
 * `stop` 不是「什么都没发生所以不算处理」的敷衍，它是一条**必需**的结局：整个编辑面是
 * 一个 contenteditable，块选区态 DOM 里又**没有** Range（选区画在行上）。把边界上的
 * 方向键放回浏览器，落点就不归我们保证了——裸 contenteditable 上实测过它会「在编辑
 * 宿主开头凭空造一个插入点」，而在这个编辑面上它今天碰巧是空操作。**空操作不是契约**：
 * 边界由模型吞掉，才谈得上「按键只走到已存在的目标」。
 */
export type AdjacentMove = 'native' | 'moved' | 'stop'

export class BlockSelection {
  blockSel: BlockSel | null = null
  mouseSel: { startId: string; startX: number; startY: number; active: boolean } | null = null
  /**
   * 原子边缘按下后的拖选锚（`caretAtAtomEdge` 已把光标落在原子边，模型 `sel` 就是锚格）。
   * 越过阈值才升级成文字选区：原子边缘是光标可达的正文位置，拖离它应是选字，
   * 不是什么都不发生；原子内部仍走块选区（见 `beginMouseSelect` 的 blockIntent）。
   */
  edgeTextDrag: { blockId: string; off: number; startX: number; startY: number; active: boolean } | null = null
  private coverageKey = ''
  /** 正文里正在按住拖出原生文字选区：薄片要等松手才铺，否则会挡在指针下 */
  private textSelecting = false
  private sheetEls: HTMLElement[] = []

  constructor(private readonly ed: BlockEditor) {}

  hasBlockSelection(): boolean {
    return this.blockSel !== null && this.blockSel.ids.length > 0
  }

  blockSelectionCount(): number {
    return this.blockSel?.ids.length ?? 0
  }

  blockSelectionIds(): string[] {
    return this.blockSel ? [...this.blockSel.ids] : []
  }

  /** 建块选区的唯一入口：正文里那条路也必须经它，来路才能被记住 */
  private enterBlockSelection(ids: readonly string[], anchor: string, origin?: BlockSelOrigin, head?: string): boolean {
    if (ids.length === 0) return false
    this.ed.clearMirrorSelection()
    this.blockSel = { picked: [...ids], ids: [...ids], anchor, origin, head }
    this.ed.sel = null
    document.getSelection()?.removeAllRanges()
    this.ed.markCaret()
    this.paintBlockSel()
    this.ed.events.selChange?.()
    return true
  }

  /** 拖拽用：选中块的**最上层根**（祖先也在选区里 ⇒ 只留祖先，避免父子被搬两次）。
   * 这是「一次搬一组」的唯一清单；派生面（查询结果/镜像）的根不在选区里，天然排除。
   */
  selectedRootIds(): string[] {
    return this.blockSelRoots().map((b) => b.id)
  }

  /** 手势经过的全部行（含父子）：逐块属性写要每一行都落，不能只留最上层根；也不扩到只是跟着父块亮起来的子块 */
  selectedRowIds(): string[] {
    return this.blockSel ? [...this.blockSel.picked] : []
  }

  /** 跨块文字选区画出来的行：结构命令带着子树走，所以父块覆盖到了，看得见的子块一起亮 */
  textCoveredIds(): string[] {
    return coverSubtrees(this.ed.rows(), this.textCoverageRowIds())
  }

  /** 跨块文字选区覆盖的全部可见块（含父子） */
  textCoverageRowIds(): string[] {
    if (this.blockSel) return []
    const sel = this.ed.sel
    if (!sel || sel.aBlock === sel.hBlock) return []
    const visible = new Set(this.visibleIds())
    return blockIdsOf(this.ed.doc, sel).filter((id) => visible.has(id))
  }

  /**
   * 跨块文字选区覆盖的**最上层可见块**：结构命令的目标与画给用户的淡底共用这一份派生。
   * 同块内选区返回空——那仍是单块缩进，不因为划了几个字就扩到别的块。
   */
  textCoverageIds(): string[] {
    return topMostBlocks(this.ed.doc, this.textCoverageRowIds()).map((b) => b.id)
  }

  inBlockSelection(id: string): boolean {
    return Boolean(this.blockSel?.ids.includes(id))
  }

  /**
   * 指针落点所属的**本编辑器**行：镜像岛里的源行不是这一屏的独立行，按宿主行算。
   * 同一源块也可能在本屏原位出现，不能拿内层 `data-block-id` 直接回查行表。
   */
  private rowIdAtPoint(x: number, y: number): string | undefined {
    const raw = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-block-id]') ?? null
    return this.ed.ownRowAtNode(raw)?.dataset.blockId || undefined
  }

  /** 这一屏里可以整块操作的可见行（折叠子树不出现；根与只读抬头照常可选） */
  private visibleIds(): string[] {
    return this.ed
      .rows()
      .filter((r) => rowSelectable(r.block))
      .map((r) => r.block.id)
  }

  /** 从已知行下标出发找下一个可选行（O(1) 起步，跳过日记日期/定义抬头等不可选行，不分配整屏数组） */
  private nextSelectableId(fromAt: number, dir: -1 | 1): string | undefined {
    const rows = this.ed.rows()
    for (let i = fromAt + dir; i >= 0 && i < rows.length; i += dir) {
      const b = rows[i]!.block
      if (rowSelectable(b)) return b.id
    }
    return undefined
  }

  /** 从 a 到 b 的可见块区间（文档序，含两端） */
  private blockRange(a: string, b: string): string[] {
    const ids = this.visibleIds()
    const i = ids.indexOf(a)
    const j = ids.indexOf(b)
    if (i < 0 || j < 0) return []
    const [lo, hi] = i <= j ? [i, j] : [j, i]
    return ids.slice(lo, hi + 1)
  }

  /**
   * **⌘A 的块档阶梯**：同级层 → 父块（连同整棵可见子树）→ 父级的同级层 → 祖父……
   * → 这一屏的全部可见行。
   *
   * 为什么带整棵子树：块就是「这一行 ＋ 它下面的内容」。只染父块那一行时，
   * 画出来的选区比删除／复制实际作用到的范围小——用户以为只选中了一行，
   * 一按删除却连子块一起没了。选区必须把爆炸半径画全。
   *
   * 为什么按包含关系升，而不是一次全选整屏：全选的爆炸半径必须由用户按出来的次数
   * 决定。下一档完全由当前选区形态派生（避免阶段位），与当前选区等价的档位
   * （如单兄弟的同级层）自动跳过，每按一次都严格扩大；已到整屏 ⇒ false，
   * 调用方仍应吞掉原生 ⌘A。
   */
  expandSelection(): boolean {
    const sel = this.blockSel
    if (!sel || sel.ids.length === 0) return false
    const action = planBlockExpansion(this.ed.rows(), sel.ids)
    if (action.kind !== 'select-blocks') return false
    return this.enterBlockSelection(action.ids, action.anchor)
  }

  /**
   * 可见行区间 a..b 里**能整块操作**的那一段。
   * 端点本身可能不可操作（日记日期／字段定义）：它在区间里，但不进选区；
   * 浏览器仍可能从那一段起选文字（只读行也是可选文本），删除时要能算出覆盖的内容行。
   */
  private rowsBetween(a: string, b: string): string[] {
    const rows = this.ed.rows()
    const i = rows.findIndex((r) => r.block.id === a)
    const j = rows.findIndex((r) => r.block.id === b)
    if (i < 0 || j < 0) return []
    const [lo, hi] = i <= j ? [i, j] : [j, i]
    return rows
      .slice(lo, hi + 1)
      .filter((r) => rowSelectable(r.block))
      .map((r) => r.block.id)
  }

  /** 全选块：与键盘、拖选共用同一份对象判据，只有不可操作投影不参与 */
  selectAllBlocks(): boolean {
    const ids = this.ed
      .rows()
      .filter((r) => rowSelectable(r.block))
      .map((r) => r.block.id)
    return this.enterBlockSelection(ids, ids[0]!)
  }

  /**
   * `Esc`：把光标所在块整块选中（块选区的键盘入口；已有块选区时由清空那条先接）。
   *
   * 与「全选块」同一份可选择性判据：只有不可操作投影排除，当前屏的根与只读抬头照常可选。
   * 不在可见行里的块也不选——块选区是「这一屏的可见行」的区间，选中看不见的行画不出来。
   */
  selectCurrentBlock(): boolean {
    if (this.blockSel) return false
    const id = this.ed.sel?.aBlock
    if (!id) return false
    const at = this.ed.rowPosition(id)
    if (at === undefined || !rowSelectable(this.ed.rows()[at]!.block)) return false
    const s = this.ed.sel!
    return this.enterBlockSelection([id], id, { kind: 'caret', blockId: s.aBlock, off: s.aOff })
  }

  /** Esc 在跨块文字选区上：换成同一批块，并记住那段字；再按 Esc 原样还回去 */
  selectBlocksFromText(): boolean {
    if (this.blockSel) return false
    const s = this.ed.sel
    if (!s || s.aBlock === s.hBlock) return false
    const ids = this.textCoverageIds()
    return this.enterBlockSelection(ids, ids[0]!, { kind: 'text', sel: { ...s } })
  }

  /** Esc 的唯一「选中块」入口：跨块划字转成同批块，否则仍是折叠光标的整块选中 */
  selectFromCurrentSelection(): boolean {
    return this.selectBlocksFromText() || this.selectCurrentBlock()
  }

  clearBlockSelection(): void {
    if (!this.blockSel) return
    this.blockSel = null
    this.paintBlockSel()
    this.ed.events.selChange?.()
  }

  /**
   * `Esc`／菜单「取消块选择」的退出：把光标还给文本，不留一个没有 Range 的空壳。
   *
   * 从光标进来的（Esc 选当前块）回到原来那一格——两个 Esc 是一组可逆动作；
   * 从拖动／⌘A 进来的没有原光标，落到首块的 0 位，与 Enter 的落点同档。
   * 这里只做显式退出的策略；鼠标另起一次选区、点空白、跳块都走 `clearBlockSelection`，
   * 它们自己会落新光标，别让「清选区」这一个入口替所有手势决定落点。
   */
  exitBlockSelection(): boolean {
    const sel = this.blockSel
    if (!sel) return false
    this.blockSel = null
    this.paintBlockSel()
    if (sel.origin?.kind === 'text') {
      this.ed.sel = { ...sel.origin.sel }
      this.ed.reprojectSel()
      return true
    }
    const at = (id: string, off: number) => {
      const b = this.ed.store.find(id) ?? locate(this.ed.doc, id)?.block
      return b ? { blockId: id, off: Math.min(off, plainLen(b.content)) } : null
    }
    const target = (sel.origin?.kind === 'caret' && at(sel.origin.blockId, sel.origin.off)) || (sel.ids[0] && at(sel.ids[0], 0))
    if (target) this.ed.placeCaretAndFocus(target.blockId, target.off)
    else this.ed.events.selChange?.()
    return true
  }

  /**
   * **可见行集合变了之后把选区收窄到还看得见的行**（折叠就是这种变化）。
   *
   * 块选区的契约是「**这一屏看得见的行**的区间」：折叠把它选中的行整行卸下之后，
   * 选区若照旧保留那些 id，用户看不见任何高亮，却会在按删除时把看不见的块一起删掉
   * ——爆炸半径与画面不一致。这里只裁剪、不改变锚（锚还在就留着，没了取首个幸存者）。
   *
   * 全部被藏起来 ⇒ 选区清空（没有「看得见」的区间可言）。
   * @returns 是否真的改过（调用方据此决定要不要重画）
   */
  pruneToVisible(): boolean {
    const sel = this.blockSel
    if (!sel) return false
    const visible = new Set(this.visibleIds())
    const ids = sel.ids.filter((id) => visible.has(id))
    if (ids.length === sel.ids.length) return false
    this.blockSel = ids.length === 0 ? null : { picked: sel.picked.filter((id) => visible.has(id)), ids, anchor: visible.has(sel.anchor) ? sel.anchor : ids[0]!, origin: sel.origin, head: sel.head !== undefined && visible.has(sel.head) ? sel.head : undefined }
    this.paintBlockSel()
    this.ed.events.selChange?.()
    return true
  }

  /** 由显式 id 建块选区：岛界交回外层时用，判据与键盘/拖选同一份可见行集合 */
  selectIds(ids: readonly string[], anchor?: string): boolean {
    const visible = new Set(this.visibleIds())
    const valid = ids.filter((id) => visible.has(id))
    if (valid.length === 0) return false
    const a = anchor && valid.includes(anchor) ? anchor : valid[0]!
    return this.enterBlockSelection(valid, a)
  }

  /** Enter：清块选区，光标落到**首个选中块**的 0 位，不建块 */
  focusFirstSelected(): boolean {
    const first = this.blockSel?.ids[0]
    if (!first) return false
    this.blockSel = null
    this.paintBlockSel()
    this.ed.placeCaret(first, 0)
    this.ed.events.selChange?.()
    return true
  }

  /**
   * `Shift+↑/↓` **只在已有块选区时**接：沿锚的另一端生长／收缩。
   *
   * 文本态一律返回 false：**文本选区永远是文本选区**（原生可跨块，⇧↑/⇧↓ 不在这里
   * 抢成块）。块选区只能从**显式入口**进入——Esc 选当前块、拖过块边界、Shift+点击、
   * ⌘A／⌘⇧A、岛界交回。在块文本首／尾自动升块会让同一条手势按起点不同长出两种
   * 选区，且反向退不回来；那不是块选区的入口。
   *
   * 移动端＝**锚块的另一端**：与文本选区同构——锚（起点）不动，⇧↑/⇧↓ 都在另一端
   * 生长与收缩。若按方向选端（过去那版），向下扩两格后再 ⇧↑ 会从锚块那端往上挪，
   * 退不回来（锚块已在首位时更是一个键按下去毫无反应）；向上扩同理。
   * 锚块落在中间不是本类会产生形状，仍按方向兜底。
   *
   * @returns 这一键归不归模型。**块选区活着时永远是 true**——包括已经扩到头：
   * 块选区态 DOM 里没有 Range，⇧↑/⇧↓ 落回浏览器就不再是「扩块选区」而是让浏览器
   * 自己找插入点（同上：落点不归我们保证）。文本态才返回 false（那才是原生文本选区的延伸）。
   */
  extendBlockSelection(dir: -1 | 1): boolean {
    if (!this.blockSel) return false
    // 同 `moveAdjacentBlock`：焦点不在光标面上就不是块选区的键（输入框里的 ⇧↑ 归它自己）
    if (!this.ed.ownsCaretSurface()) return false
    const rows = this.ed.rows()
    const { ids: selIds, anchor, head } = this.blockSel
    const movingEnd =
      head ?? (selIds[0] === anchor
        ? selIds[selIds.length - 1]
        : selIds[selIds.length - 1] === anchor
          ? selIds[0]
          : dir > 0
            ? selIds[selIds.length - 1]
            : selIds[0])
    const from = this.ed.rowPosition(anchor)
    const at = movingEnd === undefined ? undefined : this.ed.rowPosition(movingEnd)
    if (from === undefined || at === undefined) return true
    const to = stepHead(rows, from, at, dir)
    if (to === null) return true
    const id = rows[to]!.block.id
    const next = this.blockRange(anchor, id)
    if (next.length === 0) return true
    this.enterBlockSelection(next, anchor, this.blockSel?.origin, id)
    return true
  }

  /**
   * **Shift+点击收尾**（鼠标版的 `extendBlockSelection`）：把当前块选区从锚延伸到点中的那一行。
   *
   * 锚不动、区间可伸缩（点回锚所在的另一侧就从那边收）。`rowsBetween` 读点中行：端点本身
   * 不可整块操作（日期/定义行）只过滤它自己，不丢区间。给了 drag 坐标 ⇒ 同时挂拖拽续接
   * （`mouseSel` 以锚为起点，按住拖就是实时改端点，走 `updateMouseSelect` 同一条更新路）。
   *
   * @returns 是否接管了这次点击（没有块选区 / 锚不在可见行 ⇒ false，调用方照旧走文本延伸）
   */
  extendBlockSelectionTo(id: string, drag?: { x: number; y: number }): boolean {
    const sel = this.blockSel
    if (!sel) return false
    const ids = this.rowsBetween(sel.anchor, id)
    if (ids.length === 0) return false
    this.enterBlockSelection(ids, sel.anchor, sel.origin, id)
    if (drag) {
      this.mouseSel = { startId: sel.anchor, startX: drag.x, startY: drag.y, active: true }
      this.ed.container.classList.add('blocksel-drag')
    }
    this.paintBlockSel()
    this.ed.events.selChange?.()
    return true
  }

  /** 邻行的 `.tx` 是否就绪可承接程序落光标（可编辑且可见） */
  private caretSlotReady(id: string): boolean {
    const tx = rowTxEl(this.ed.blockEl(id))
    return Boolean(tx && tx.isContentEditable && txShown(tx))
  }

  /**
   * 相邻行自己能落光标 ⇒ 方向键仍归原生：可写正文行（含单块聚焦时本身作为根的
   * 可写块行）。不可写的装载根（页面别名/日记/定义/只读）与带身体的行仍由
   * `caretSlotReady`／`hasBody` 挡住，避免把方向键落进不能输入的地方。
   */
  private caretReachable(id: string): boolean {
    const loc = locate(this.ed.doc, id)
    if (!loc || hasBody(loc.block)) return false
    return this.caretSlotReady(id)
  }

  /**
   * 左右箭头在正文行首/尾跨到相邻可见行。
   *
   * 原生光标要从一行的 `.tx` 走到下一行，途中会经过导轨/折叠键这些 `contenteditable=false`
   * 的件；`selectionchange` 见到插入点离开 `.tx` 就 `reclaimCaret` 把它收回去——父行前后的
   * 那一步于是成了死键。这里按可见行直接把光标写进邻行的 `.tx`，不经过那些站位件。
   * 只在**离开当前块**的那一侧接管； Shift/选区/带身体的行都留给原生的文本语义。
   */
  moveHorizontalCaret(dir: -1 | 1): boolean {
    if (!this.ed.ownsCaretSurface() || this.blockSel) return false
    const s = this.ed.readSel()
    if (!s || s.aBlock !== s.hBlock || s.aOff !== s.hOff) return false
    const loc = locate(this.ed.doc, s.aBlock)
    if (!loc) return false
    const tx = this.ed.txEl(s.aBlock)
    if (!tx || !tx.isContentEditable || !txShown(tx)) return false
    const len = plainLen(loc.block.content)
    if (dir < 0 ? s.aOff !== 0 : s.aOff !== len) return false
    const rows = this.ed.rows()
    const at = this.ed.rowPosition(s.aBlock)
    if (at === undefined) return false
    let next: string | undefined
    for (let i = at + dir; i >= 0 && i < rows.length; i += dir) {
      if (!rows[i]!.hidden) {
        next = rows[i]!.block.id
        break
      }
    }
    if (!next) return this.ed.leaveEmbedEdge?.(dir, true) ?? false
    // 相邻行是自动镜像块时不能放给浏览器原生：原生会越过/卡进嵌套编辑岛造成来回跳动。
    if (this.ed.isLiveAutoMirrorRow(next)) {
      return this.stepToAdjacent(next, dir, true, false, true) === 'moved'
    }
    if (!this.caretReachable(next)) return false
    const target = this.ed.store.find(next) ?? locate(this.ed.doc, next)?.block
    if (!target) return false
    this.ed.placeCaret(next, dir > 0 ? 0 : plainLen(target.content))
    return true
  }

  /**
   * ↑↓ 从正文走上一枚框选对象（镜像蓝框／块选区）时的水平列：对象上没有光标可量，
   * 离开时靠它回到原来那一列。按对象 id 认领，鼠标点选的对象没有列可回。
   */
  private goal: { id: string; x: number } | null = null

  /**
   * 纵向离开分割线／框选对象到相邻普通行时的落点：按水平列落到目标行首/末视觉行。
   * 量不到落点（目标为空或不在可命中点上）时退回该方向的行缘。
   */
  private caretOffsetAtColumn(id: string, dir: -1 | 1, column = this.ed.caretRect()?.left): number {
    const loc = locate(this.ed.doc, id)
    const fallback = dir > 0 ? 0 : loc ? plainLen(loc.block.content) : 0
    const tx = rowTxEl(this.ed.blockEl(id))
    if (!tx || column === undefined) return fallback
    const range = document.createRange()
    range.selectNodeContents(tx)
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0)
    let box: DOMRect
    if (rects.length > 0) {
      const minTop = Math.min(...rects.map((r) => r.top))
      const maxBottom = Math.max(...rects.map((r) => r.bottom))
      box = (dir > 0 ? rects.find((r) => r.top === minTop) : rects.find((r) => r.bottom === maxBottom)) ?? rects[0]!
    } else {
      box = tx.getBoundingClientRect()
    }
    if (box.width === 0 && box.height === 0) return fallback
    const minLeft = rects.length > 0 ? Math.min(...rects.map((r) => r.left)) : box.left
    const maxRight = rects.length > 0 ? Math.max(...rects.map((r) => r.right)) : box.right
    const x = Math.min(Math.max(column, minLeft), maxRight)
    const y = (box.top + box.bottom) / 2
    return offsetAtPoint(tx, x, y) ?? fallback
  }

  /**
   * 折叠光标是否在目标块的首/末可见行；单行块末尾也算向上边界。
   *
   * 分割线的说明格是 flex：容器自身只有一个盒，折行后的视觉行只能从内容 Range 量。
   * 否则长说明中间那一行会被当成整块边界，↑/↓ 直接跳过块内行；单行（含 mark
   * 拆出的多个盒）与空说明仍判在边界，交回调用方离开分割线。
   */
  private caretOnEdge(id: string, dir: -1 | 1): boolean {
    const s = this.ed.readSel()
    if (!s || s.aBlock !== id || s.aBlock !== s.hBlock || s.aOff !== s.hOff) return false
    const tx = this.ed.txEl(id)
    const caret = this.ed.caretRect()
    if (!tx || !caret) return false
    const loc = locate(this.ed.doc, id)
    const divider = Boolean(loc && isDividerBlock(loc.block))
    let rects: DOMRect[]
    if (divider) {
      const range = document.createRange()
      range.selectNodeContents(tx)
      rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0)
    } else {
      rects = [...tx.getClientRects()]
    }
    if (rects.length === 0) return divider
    const edge = rects.reduce((a, b) => (dir > 0 ? (b.top > a.top ? b : a) : (b.top < a.top ? b : a)))
    return Math.abs(caret.top - edge.top) <= Math.min(8, edge.height / 2)
  }

  /**
   * 从宿主首尾边界格沿可见行走到相邻行：与普通块方向键共用同一段落点，
   * 但不把当前镜像先框选起来（边界处不重选本行，也不进入源岛内部）。
   */
  moveFromMirrorBoundary(hostId: string, dir: -1 | 1, horizontal = false): AdjacentMove {
    const at = this.ed.rowPosition(hostId)
    if (at === undefined) return 'stop'
    const next = this.nextSelectableId(at, dir)
    if (!next) return this.ed.leaveEmbedEdge?.(dir, horizontal) ? 'moved' : 'stop'
    return this.stepToAdjacent(next, dir, true, false, horizontal)
  }

  /** 方向键落到相邻可见行：`moveAdjacentBlock` 与宿主首尾边界共用这一份落点口径 */
  private stepToAdjacent(next: string, dir: -1 | 1, handOff: boolean, fromDivider: boolean, horizontal = false): AdjacentMove {
    // 自动镜像：收起或无子块时一律先选中蓝框（单元素）；展开且有子块时才进入岛内首/末可见行
    const placement = this.ed.mirrorPlacementOf(next)
    const leaving = this.ed.mirrorSel ?? this.blockSel?.ids[0]
    // ←/→ 穿过块边界应落到字串端点；只有 ↑/↓ 保持屏幕上的列。
    const enterX = horizontal ? undefined :
      leaving === undefined ? this.ed.caretRect()?.left : this.goal?.id === leaving ? this.goal.x : undefined
    this.goal = enterX === undefined ? null : { id: next, x: enterX }
    if (this.ed.isLiveAutoMirrorRow(next)) {
      if (this.ed.isMirrorAtomicRow(next)) return this.ed.selectMirrorElement(next) ? 'moved' : 'stop'
      if (placement) return placement.enterFrom(dir, enterX) ? 'moved' : 'stop'
      return 'stop'
    }
    if (placement && !placement.isCollapsed()) return placement.enterFrom(dir, enterX) ? 'moved' : 'stop'
    const reachable = this.caretReachable(next)
    const loc = locate(this.ed.doc, next)
    const forcedOffset = loc ? verticalCaretOffset(loc.block) : null
    // 分割线只有一个可写位（说明末尾）：两个方向、光标、块选区交回都落这里，不走原生也不能按方向分首尾
    if (forcedOffset !== null && this.caretSlotReady(next)) {
      if (handOff) {
        this.ed.clearMirrorSelection()
        this.blockSel = null
        this.paintBlockSel()
        this.ed.events.selChange?.()
      }
      this.ed.placeCaret(next, forcedOffset)
      return 'moved'
    }
    /**
     * 分割线内是 flex 排的多个 run 盒（加粗等 mark 会把说明拆成多个盒）：把竖向键交给
     * 浏览器时它会在同一行的盒之间逐段跳，停在 mark 边界而不离开块。离开分割线按当前
     * 水平列自己落进相邻行；普通行之间仍走原生，不改它们的列移动手感。
     */
    if (fromDivider && reachable) {
      this.ed.placeCaret(next, this.caretOffsetAtColumn(next, dir))
      return 'moved'
    }
    // 相邻行只是普通正文：浏览器的行盒移动比现算的落点更准（折行、行内原子都归它）
    if (!handOff && reachable) return 'native'
    if (handOff && reachable) {
      this.ed.clearMirrorSelection()
      this.blockSel = null
      this.paintBlockSel()
      this.ed.events.selChange?.()
      this.ed.placeCaret(next, enterX !== undefined ? this.caretOffsetAtColumn(next, dir, enterX) : dir > 0 ? 0 : (loc ? plainLen(loc.block.content) : 0))
      return 'moved'
    }
    // 正文第一行再往上是页标题（不是可落光标的行）：光标留在原地，别换成一枚整页选区
    if (!handOff && dir < 0 && loc && !hasBody(loc.block) && this.ed.rowOf(next)?.depth === 0) return 'stop'
    this.ed.clearMirrorSelection()
    this.blockSel = { picked: [next], ids: [next], anchor: next }
    this.ed.sel = null
    document.getSelection()?.removeAllRanges()
    this.ed.markCaret()
    this.paintBlockSel()
    this.ed.events.selChange?.()
    return 'moved'
  }

  /**
   * 方向键在对象与正文之间穿行：
   * - 文本边界遇到不可落光标的块 ⇒ 选中它；
   * - 已选中一个块、或从嵌套编辑岛交回，下一行是纯正文 ⇒ 退出选区并落光标；
   * - 对象之间继续穿行仍是选中态；普通正文之间动作用原生光标，不在这里接管；
   * - **真边界（没有相邻行）⇒ 吞掉这一键、原地不动**（见 `AdjacentMove`）。
   *
   * 边界只按**可见行 + DOM 行盒**判（`caretOnEdge`），不按模型的文本偏移：原生在块内
   * 走几行之后模型偏移还停在旧位置，拿它当边界会让「块内第一行」被当成边界。
   */
  moveAdjacentBlock(dir: -1 | 1, fromIsland = false): AdjacentMove {
    // 焦点不在本编辑器的光标面上（下拉、属性输入框、面板按钮）⇒ 这一键归那个控件。
    // 岛内交出（`fromIsland`）例外：那一刻焦点本来就不在外层容器上。
    if (!fromIsland && !this.ed.ownsCaretSurface()) return 'native'
    const wasSelected = this.blockSel !== null
    const wasMirror = this.ed.mirrorSel !== null
    // 多块选区：按方向键退出选区并从最顶行（↑）/最底行（↓）移向相邻可见行；
    // 已在边界时收起选区并落到边界行，避免用户被困在多块选中态里。
    // 直接查 rowPosition（O(1)）替代 visibleIds().indexOf（O(N) 扫描）。
    if (this.blockSel && this.blockSel.ids.length !== 1) {
      let minAt = Infinity
      let maxAt = -1
      let minId = ''
      let maxId = ''
      for (const id of this.blockSel.ids) {
        const at = this.ed.rowPosition(id)
        if (at === undefined) continue
        if (at < minAt) { minAt = at; minId = id }
        if (at > maxAt) { maxAt = at; maxId = id }
      }
      if (maxAt < 0) {
        this.clearBlockSelection()
        return 'stop'
      }
      const edgeAt = dir < 0 ? minAt : maxAt
      const edgeId = dir < 0 ? minId : maxId
      const next = this.nextSelectableId(edgeAt, dir)
      if (!next) {
        if (this.ed.leaveEmbedEdge?.(dir)) return 'moved'
        return this.stepToAdjacent(edgeId, dir, true, false)
      }
      return this.stepToAdjacent(next, dir, true, false)
    }
    const modelSel = this.ed.sel
    const domSel = fromIsland ? null : this.ed.readSel()
    if (!this.blockSel && !wasMirror) {
      const s = domSel ?? modelSel
      if (!s) return fromIsland ? 'stop' : 'native'
      if (!fromIsland) {
        // 跨块划选文字时（尤其邻近镜像/不可编辑节点）原生方向键容易卡住：收拢到选区首/末块
        if (s.aBlock !== s.hBlock) {
          const aAt = this.ed.rowPosition(s.aBlock)
          const hAt = this.ed.rowPosition(s.hBlock)
          if (aAt !== undefined && hAt !== undefined) {
            const targetId =
              dir < 0 ? (aAt <= hAt ? s.aBlock : s.hBlock) : aAt >= hAt ? s.aBlock : s.hBlock
            const loc = locate(this.ed.doc, targetId)
            if (this.caretReachable(targetId) && loc) {
              this.ed.placeCaret(targetId, dir < 0 ? 0 : plainLen(loc.block.content))
              return 'moved'
            }
            return this.stepToAdjacent(targetId, dir, true, false)
          }
        }
        // 同块划选文字仍交给原生收拢手感
        if (s.aOff !== s.hOff) return 'native'
        const loc = locate(this.ed.doc, s.aBlock)
        if (!loc) return 'native'
        if (!this.caretOnEdge(s.aBlock, dir)) return 'native'
        /**
         * 边界一旦成立，这一键就归模型了：`loc` 所在行不能整块操作（日记日期／字段定义
         * 抬头这类只读投影）时，上下没有**可走的目标** ⇒ 停原地。回落给原生的话，
         * 边界键的落点就是浏览器说了算（它不是按行结构走的，凭什么落哪儿不归我们）。
         */
        if (!rowSelectable(loc.block)) return 'stop'
        // ↓ 走到代码行的标题边缘：进身体的**写态**（读态不是落光标的地方——
        // 键盘不能「读」，导航进身体就是要编辑）。不是代码行／身体没挂 ⇒ 落回下一行。
        // ⚠️ 这条必须显式：身体从常驻改成按需后，浏览器不会再靠原生光标导航
        // 把选区溜进岛里（可编辑身体才在同一个编辑宿主里），不写就是「↓ 没反应」。
        if (dir > 0 && enterCodeBody(s.aBlock, this.ed)) return 'moved'
      }
    }
    const currentId = this.ed.mirrorSel ?? this.blockSel?.ids[0] ?? (fromIsland ? modelSel!.aBlock : domSel!.aBlock)
    const at = this.ed.rowPosition(currentId)
    /**
     * 当前块不在可见行里（镜像岛里的源块、装载根自己的只读抬头……）：
     * 缺席不是「第 0 行」，没有相邻行就停原地。
     */
    if (at === undefined || !rowSelectable(this.ed.rows()[at]!.block)) return 'stop'
    const next = this.nextSelectableId(at, dir)
    // 真边界：展开镜像岛先回外层邻行，其余停原地
    if (!next) return this.ed.leaveEmbedEdge?.(dir) ? 'moved' : 'stop'
    const handOff = fromIsland || wasSelected || wasMirror
    const from = this.blockSel || wasMirror ? null : locate(this.ed.doc, currentId)
    return this.stepToAdjacent(next, dir, handOff, !handOff && from !== null && isDividerBlock(from.block))
  }

  /**
   * 鼠标拖选的起点。意图由**起手位置**决定，手势中途不再改判：
   * - 正文里起手（`blockIntent=false`）：只清旧选区，选择交给浏览器原生——跨块也是文字；
   * - 正文外／原子里起手（`blockIntent=true`）：原生选区起不进这些面，直接武装块选区拖；
   * - Shift 且块选区活着：**收尾**——以锚延伸到点中行并接管这次点击（按住拖续接改端点）。
   *
   * Shift 的语义只有一句：把当前选区延伸到点中处。当前是文本（光标也算）就延伸文字，
   * 当前是整块区间就延伸块——不另设模式，`blockSel` 有没有就是全部判据。
   *
   * @returns 是否接管了这次点击（调用方据此 preventDefault 并压掉紧随的 click 导航）
   */
  beginMouseSelect(id: string, x: number, y: number, shiftKey: boolean, blockIntent = false): boolean {
    this.edgeTextDrag = null
    const loc = locate(this.ed.doc, id)
    if (!loc || !rowSelectable(loc.block)) return false
    if (shiftKey && this.blockSel) return this.extendBlockSelectionTo(id, { x, y })
    this.ed.clearMirrorSelection()
    this.clearBlockSelection()
    // 旧的原生文本选区必须先清掉：否则从选区里按下会触发浏览器的“拖拽选中文本”，
    // 后续 mousemove 变成 DnD、块选区永远起不来（本机探针复现）。
    if (!shiftKey && !blockIntent) {
      document.getSelection()?.removeAllRanges()
      this.ed.sel = null
      this.ed.markCaret()
    }
    if (!blockIntent) {
      this.textSelecting = true
      this.paintTextCoverage()
    }
    /**
     * 原子内部／左侧空白起手没有可写文本，原生选区起不进 ⇒ 同一行内拖出阈值也直接成块选区，
     * 否则「一行只有一枚引用」和左侧空带都是鼠标盲区。
     */
    this.mouseSel = shiftKey || !blockIntent ? null : { startId: id, startX: x, startY: y, active: false }
    return false
  }

  /** 原子边缘按下：把已落好的光标记成拖选锚。拖动由 `updateMouseSelect` 延伸成文字选区。 */
  armAtomEdgeTextDrag(startX: number, startY: number): void {
    const s = this.ed.sel
    this.edgeTextDrag = s ? { blockId: s.aBlock, off: s.aOff, startX, startY, active: false } : null
  }

  /** 指针位置 → 拖选焦点（块 ＋ 模型偏移）；不在本编辑器可写行 ⇒ null */
  private edgeTextFocusAt(x: number, y: number): { blockId: string; off: number } | null {
    const host: RowHost = { rows: () => this.ed.rows(), rowOf: (id) => this.ed.rowOf(id), rowEl: (id) => this.ed.blockEl(id) }
    const id = this.rowIdAtPoint(x, y) ?? rowHitByY(host, y, 'selectable')?.id
    if (!id) return null
    const b = this.ed.store.find(id) ?? locate(this.ed.doc, id)?.block
    if (!b || !rowSelectable(b) || !canWriteText(b)) return null
    const tx = rowTxEl(this.ed.blockEl(id))
    if (!tx) return null
    const len = plainLen(b.content)
    const clamp = (v: number): number => Math.max(0, Math.min(v, len))
    /**
     * 原子优先：`caretRangeFromPoint` 落在不可编辑的 label 里时，`offsetIn` 读不回
     * 原子前/后的格位（会走完整篇），按指针在盒内左右半直接取原子前/后。
     */
    for (const atom of tx.querySelectorAll<HTMLElement>('[data-atom-id]')) {
      const before = offsetIn(tx, atom, 0)
      const rects = [...atom.getClientRects()].filter((r) => r.width > 0 || r.height > 0)
      for (const r of rects) {
        if (y < r.top || y > r.bottom || x < r.left - 2 || x > r.right + 2) continue
        return { blockId: id, off: clamp(x < (r.left + r.right) / 2 ? before : before + 1) }
      }
    }
    const at = offsetAtPoint(tx, x, y)
    if (at !== null) return { blockId: id, off: clamp(at) }
    const r = tx.getBoundingClientRect()
    return { blockId: id, off: x < r.left ? 0 : len }
  }

  /** 返回 true 表示已进入块选区（事件层据此 preventDefault） */
  updateMouseSelect(x: number, y: number): boolean {
    const edge = this.edgeTextDrag
    if (edge) {
      if (!edge.active) {
        if (Math.abs(x - edge.startX) + Math.abs(y - edge.startY) <= 4) return false
        edge.active = true
        this.textSelecting = true
        this.clearBlockSelection()
        this.ed.clearMirrorSelection()
      }
      const focus = this.edgeTextFocusAt(x, y)
      if (focus) this.ed.dragTextRange({ blockId: edge.blockId, off: edge.off }, focus)
      return true
    }
    const d = this.mouseSel
    if (!d) return false
    const host: RowHost = { rows: () => this.ed.rows(), rowOf: (id) => this.ed.rowOf(id), rowEl: (id) => this.ed.blockEl(id) }
    const elId = this.rowIdAtPoint(x, y)
    // 空带起手时指针可以一直在正文列之外：没有行命中也要按纵向对应行扩展，
    // 否则拖出末行就缩回起点。
    const hit = (elId ? rowHitById(host, elId, 'selectable') : undefined) ?? rowHitByY(host, y, 'selectable')
    if (!d.active) {
      const moved = Math.abs(x - d.startX) + Math.abs(y - d.startY) > 4
      if (!moved || !hit) return false
      d.active = true
      // 超过阈值才退出镜像单元素框选；原地松手（单击）仍保留它
      this.ed.clearMirrorSelection()
      this.ed.container.classList.add('blocksel-drag')
      this.ed.sel = null
      document.getSelection()?.removeAllRanges()
    }
    const head = hit?.id ?? d.startId
    const ids = this.blockRange(d.startId, head)
    if (ids.length) {
      this.blockSel = { picked: ids, ids, anchor: d.startId, origin: this.blockSel?.origin, head }
      this.paintBlockSel()
    }
    return true
  }

  endMouseSelect(): void {
    const edge = this.edgeTextDrag
    this.edgeTextDrag = null
    const d = this.mouseSel
    this.mouseSel = null
    this.ed.container.classList.remove('blocksel-drag')
    if (edge?.active) this.ed.syncSel()
    if (d?.active) {
      this.paintBlockSel()
      this.ed.events.selChange?.()
    }
    if (this.textSelecting) {
      this.textSelecting = false
      const sel = this.ed.sel
      if (sel && sel.aBlock !== sel.hBlock) this.paintTextCoverage(true)
    }
  }

  /** 选中块的**最上层根**（祖先也在选区内 ⇒ 只留祖先，避免删父又删子） */
  private blockSelRoots(): Block[] {
    return topMostBlocks(this.ed.doc, this.blockSel?.ids ?? [])
  }

  /** 删除选中的块（一次撤销；子树随块走；section 根不删） */
  deleteSelectedBlocks(): boolean {
    this.consumeOrigin()
    return this.deleteBlocks(this.blockSel?.ids ?? [])
  }

  /** 选区这一下真正会退场的块 id（与 `deleteSelectedBlocks` 同一份 `deletionTargets` 口径） */
  selectedDeletionIds(): string[] {
    return this.deletionTargets(this.blockSel?.ids ?? []).map((b) => b.id)
  }

  /**
   * 跨块文本选区**拼不起来**时（跨父块／首块是段根）的回落：
   * 按覆盖的可见行删——那一段本来就是要没掉的，但删除必须走模型。
   * `ends` 带上选区两端偏移：覆盖到无身份的内容根（便签首行／聚焦块）时只删掉
   * 选区落在根里的那一段，不能把整行文字连同未选部分一起吞掉。
   */
  deleteCoveredRows(a: string, b: string, ends?: { startOff: number; endOff: number }): boolean {
    return this.deleteBlocks(
      this.rowsBetween(a, b),
      ends ? { startId: a, startOff: ends.startOff, endId: b, endOff: ends.endOff } : undefined,
    )
  }

  /**
   * 按「被选中的行」删除。
   *
   * **段根不删自己，只删它被选中的内容**：⌘A 升到整屏档时选区里含装载根，
   * 若照旧把根过滤掉再算最上层，整笔会落空（用户看到「全选 + 删除 = 没反应」）。
   * 其余最上层选中块连子树一起退场。
   */
  private deleteBlocks(ids: readonly string[], ends?: CoveredEnds): boolean {
    const targets = this.deletionTargets(ids)
    const rootClears = coveredRootClears(this.ed.doc, ids, ends)
    if (targets.length === 0 && rootClears.length === 0) return false
    const targetIds = new Set([...targets.map((b) => b.id), ...rootClears.map((c) => c.id)])
    const visibleBefore = this.ed.rows().filter((r) => !r.hidden)
    const firstVisible = visibleBefore.findIndex((r) => targetIds.has(r.block.id))
    const flat = flatten(this.ed.doc)
    const firstFlat = Math.min(...[...targetIds].map((id) => flat.findIndex((x) => x.id === id)))
    // 块选区态模型没有文本光标：撤销时要还回一个可落光标的点（被删范围开头附近的可写行）。
    const beforeAnchor = firstVisible >= 0 ? visibleBefore[firstVisible]?.block.id : undefined
    const undoAnchor = this.ed.writableCaretRowId(beforeAnchor)
    const undoSel: Sel | null = undoAnchor ? { aBlock: undoAnchor, aOff: 0, hBlock: undoAnchor, hOff: 0 } : null
    this.ed.beginUndoEntry(undoSel)
    withEditMotion(this.ed, () => {
      // 每棵子树逐块 `block.delete`（级联是落库实现的事，op 序列要说得清删了哪些块）
      this.ed.write((tx) => {
        for (const c of rootClears) tx.patch(c.id, (b) => writeBlockContent(b, c.content))
        for (const b of [...targets].reverse()) tx.remove(b.id)
      })
      this.ed.finishUndoEntry('structural')
      this.blockSel = null
      this.mouseSel = null
      this.edgeTextDrag = null
      this.ed.container.classList.remove('blocksel-drag')
      this.paintBlockSel()
      this.ed.renderAll()
      this.ed.settleCaretAfterDelete(firstVisible >= 0 ? firstVisible : firstFlat >= 0 ? firstFlat : 0)
      this.ed.emitChange('struct')
    })
    return true
  }

  /**
   * 删除目标：选区里的最上层块；装载根换成「它被选中的直接孩子」。
   *
   * 一趟 `walkForest` 结算，不再逐块 `locate`（⌘A 整屏档在万块文档上会把
   * 「每个选中块各爬一次父链」放大成 O(n²)）。判据只看**最近的在选区里的祖先**：
   *   · 没有 ⇒ 自己就是最上层（普通块进目标；装载根不进，交给它的孩子）；
   *   · 最近的是装载根 ⇒ 目标是根下面那一支的直接孩子；
   *   · 最近的是普通块 ⇒ 随那个祖先一起退场，不单列。
   */
  private deletionTargets(ids: readonly string[]): Block[] {
    const selected = new Set(ids)
    if (selected.size === 0) return []
    const targetIds = new Set<string>()
    walkForest(this.ed.doc.roots, (b, ctx) => {
      if (!selected.has(b.id)) return
      // `ctx.path` 含自己：只看自己之前的祖先
      let nearest = -1
      for (let i = 0; i < ctx.path.length - 1; i++) {
        if (selected.has(ctx.path[i]!.id)) nearest = i
      }
      if (nearest === -1) {
        if (ctx.parent !== null) targetIds.add(b.id)
        return
      }
      // 最近祖先就是装载根 ⇒ 删根下面那一支的直接孩子（根自己不删）
      if (nearest === 0) {
        const child = ctx.path[1]
        if (child) targetIds.add(child.id)
      }
    })
    return flatten(this.ed.doc).filter((b) => targetIds.has(b.id))
  }

  /** 结构写消费掉来路：字已经不在原处，再 Esc 不该退回一个过期选区 */
  private consumeOrigin(): void {
    if (this.blockSel?.origin) this.blockSel = { ...this.blockSel, origin: undefined }
  }

  /** 三支批量结构动作共用「只动最上层根」的归一；目标既可来自块选区，也可来自文字覆盖 */
  private rootsOf(ids: readonly string[]): string[] {
    return topMostBlocks(this.ed.doc, ids).map((b) => b.id)
  }

  /** 批量结构动作不吞划选：文字选区整段重投影，块选区照旧由 paintBlockSel 画 */
  private afterStructural(saved: Sel | null): void {
    if (saved) {
      this.ed.sel = saved
      this.ed.reprojectSel()
    } else {
      this.paintBlockSel()
    }
  }

  /**
   * 整组上移/下移一格：选区里的根必须是**同层相邻兄弟**（任务清单的常见形状）。
   * 跨父或不相邻的选区没有共同的「上一格」，拒绝而不是猜一个父——那会把块从各自的
   * 家里拽出来，是拖拽的语义。搬移复用 `moveBlocksTo` 的 run 管道（一笔事务、一次撤销）。
   */
  moveSelectedBlocks(dir: -1 | 1, ids = this.blockSel?.ids ?? []): boolean {
    this.consumeOrigin()
    const roots = this.rootsOf(ids)
    if (roots.length === 0) return false
    const target = runShiftTarget(this.ed.doc, roots, dir)
    if (!target) return false
    return this.ed.struct.moveBlocksTo(roots, target.targetId, target.zone)
  }

  /** 批量缩进（Tab）：只动最上层根，子树随块走；一笔撤销；选区保持 */
  indentSelectedBlocks(ids = this.blockSel?.ids ?? []): boolean {
    this.consumeOrigin()
    const saved = this.ed.sel
    const ok = this.ed.struct.indentMany(this.rootsOf(ids))
    if (ok) this.afterStructural(saved)
    return ok
  }

  /** 批量反缩进（Shift+Tab）：同上，逆序处理保持原有次序 */
  outdentSelectedBlocks(ids = this.blockSel?.ids ?? []): boolean {
    this.consumeOrigin()
    const saved = this.ed.sel
    const ok = this.ed.struct.outdentMany(this.rootsOf(ids))
    if (ok) this.afterStructural(saved)
    return ok
  }

  /** 选中的块 → 纯文本大纲（子树随块走；与批量条的「复制选中的块」同一份投影） */
  selectedBlocksText(): string {
    return this.ed.clip.selectedOutlineText(this.blockSelRoots().map((b) => b.id))
  }

  /** 跨块文字选区触及的**每一行** → `data-textsel-block` 淡底 + 正文列拖拽薄片；画层，不另存一份选区。
   *
   * 画的是触及行（含子行）不是命令目标：行底要铺满整行（底边与块底对齐），
   * 只画最上层根时子行只剩 `::selection` 的文字底，行底与整行右段都不着色。
   * 薄片盖整个覆盖行的正文列（与块选区薄片同一形状）：选区一确立就是这批块的块选区，
   * 拖拽不要求指针恰好落在字形上；命令目标仍是只取最上层根的 `textCoverageIds()`。
   * 薄片盒子并上同块的块下属性行：属性行也在选区底色里，只盖 `.tx` 会让落在其上的
   * 拖拽被原生文本拖走；属性区域的普通点击转发回底下控件（`forwardPropsClick`）。
   */
  paintTextCoverage(force = false): void {
    const sel = this.ed.sel
    const rows = this.textCoveredIds()
    const key = rows.join(',')
    if (!force && key === this.coverageKey) return
    this.coverageKey = key
    for (const el of this.sheetEls) el.remove()
    this.sheetEls = []
    const covered = new Set(rows)
    for (const el of this.ed.ownRowEls()) {
      const id = el.dataset.blockId
      if (id && covered.has(id)) el.dataset.textselBlock = '1'
      else delete el.dataset.textselBlock
    }
    joinPlates(this.ed.ownRowEls())
    if (this.textSelecting || this.blockSel || !sel || rows.length === 0) return
    const roots = this.textCoverageIds()
    if (roots.length === 0) return
    const dragFor = roots[0]!
    const picks: { blk: HTMLElement; id: string; tx: HTMLElement }[] = []
    for (const id of rows) {
      const blk = this.ed.blockEl(id)
      const tx = rowTxEl(blk)
      if (blk && tx) picks.push({ blk, id, tx })
    }
    const boxes = picks.map(({ blk, tx }) => this.sheetBox(blk, tx))
    picks.forEach((p, i) => {
      const box = boxes[i]!
      if (box.width === 0 || box.height === 0) return
      const sheet = document.createElement('div')
      sheet.className = 'textsel-sheet'
      sheet.draggable = true
      sheet.dataset.dragFor = dragFor
      this.placeSheet(sheet, box)
      sheet.addEventListener('click', (e) => {
        if (this.forwardPropsClick(e, sheet)) return
        const tx = rowTxEl(p.blk)
        if (tx) this.caretFromTextSheet(e, p.id, tx)
      })
      /**
       * 右键仍走系统选区菜单：薄片是 `user-select:none` 的命中层，直接命中时
       * Chromium 在主进程拿到的 selectionText/canCopy 会变空（尤其选区末行）。
       * 右键按下先让开命中，松开后再复位，左右键各走各的路。
       */
      sheet.addEventListener('mousedown', (e) => {
        if (e.button !== 2) return
        sheet.style.pointerEvents = 'none'
        window.addEventListener(
          'mouseup',
          () => {
            window.setTimeout(() => {
              sheet.style.pointerEvents = ''
            }, 0)
          },
          { capture: true, once: true },
        )
      }, true)
      p.blk.appendChild(sheet)
      this.sheetEls.push(sheet)
    })
  }

  /**
   * 选区薄片的盒子：正文列并上同块的**块下属性行**（两者同起笔列）。
   *
   * 选区底色铺满整块 `.blk`，属性行也在里面；薄片只盖 `.tx` 时指针落在属性上会：
   * ①块选区态 mousedown 被编辑岛吞掉，起不了拖；②跨块文字选区态浏览器改起原生
   * 文本拖（拖走选中的字，不是搬块）。并进来后两种选区共用一张薄片、同一条拖拽管线。
   * 不并 `.blk-props-manage`：那是可编辑表单，不是块下读投影行。
   */
  private sheetBox(blk: HTMLElement, tx: HTMLElement): { left: number; top: number; width: number; height: number } {
    // `.tx` 是行内槽：它的盒子只跟文字，薄片要盖整条正文流（行宽），否则正文右侧空白起不了拖
    const face = rowFlowEl(blk) ?? tx
    let left = face.offsetLeft
    let top = face.offsetTop
    let right = left + face.offsetWidth
    let bottom = top + face.offsetHeight
    const props = blk.querySelector<HTMLElement>(':scope > .blk-props-line')
    if (props) {
      left = Math.min(left, props.offsetLeft)
      top = Math.min(top, props.offsetTop)
      right = Math.max(right, props.offsetLeft + props.offsetWidth)
      bottom = Math.max(bottom, props.offsetTop + props.offsetHeight)
    }
    return { left, top, width: right - left, height: bottom - top }
  }

  /**
   * 薄片盖到属性行后，普通点击（没有起拖）仍归底下的属性控件：临时让开命中，
   * 向指针下那枚真实元素转发一次 click（保留修饰键与坐标）。转发过就吃掉薄片
   * 自己的「落光标」那一义；点在正文区域仍返回 false，走原路。
   */
  private forwardPropsClick(e: MouseEvent, sheet: HTMLElement): boolean {
    const blk = sheet.closest<HTMLElement>('.blk')
    const prev = sheet.style.pointerEvents
    sheet.style.pointerEvents = 'none'
    const under = document.elementFromPoint(e.clientX, e.clientY)
    sheet.style.pointerEvents = prev
    if (!blk || !under || !blk.contains(under) || !under.closest('.blk-props-line')) return false
    e.preventDefault()
    e.stopPropagation()
    under.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        view: window,
        detail: e.detail,
        clientX: e.clientX,
        clientY: e.clientY,
        button: e.button,
        buttons: e.buttons,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
      }),
    )
    return true
  }

  /** 点文字选区薄片 ＝ 退出跨块文字选区、把光标落到点到的字上（先摘薄片再量偏移） */
  private caretFromTextSheet(e: MouseEvent, id: string, tx: HTMLElement): void {
    e.preventDefault()
    e.stopPropagation()
    const loc = locate(this.ed.doc, id)
    this.ed.sel = null
    document.getSelection()?.removeAllRanges()
    this.ed.markCaret()
    this.paintTextCoverage(true)
    const off = offsetAtPoint(tx, e.clientX, e.clientY) ?? (loc ? plainLen(loc.block.content) : 0)
    tx.focus()
    this.ed.placeCaret(id, off)
    this.ed.events.selChange?.()
  }

  /** 把 `data-blocksel` 刷到当前挂载的 `.blk` 上（虚拟化下只染已挂载行） */
  /** 编辑器在每次重排收尾都要重染（渲染归编辑器，漆层归这里） */
  paintBlockSel(): void {
    if (this.blockSel) this.blockSel.ids = coverSubtrees(this.ed.rows(), this.blockSel.picked)
    this.paintTextCoverage(true)
    const sel = new Set(this.blockSel?.ids ?? [])
    /** 先只盖章、摘旧片（写），再统一量几何（读），最后建片（写）——避免逐行读写交替触发重排 */
    const picks: { blk: HTMLElement; id: string; tx: HTMLElement }[] = []
    for (const el of this.ed.ownRowEls()) {
      const id = el.dataset.blockId
      if (id && sel.has(id)) {
        el.dataset.blocksel = '1'
        const tx = rowTxEl(el)
        if (tx) picks.push({ blk: el, id, tx })
        else el.querySelector(':scope > .blocksel-sheet')?.remove()
      } else {
        delete el.dataset.blocksel
        el.querySelector(':scope > .blocksel-sheet')?.remove()
      }
    }
    const body = new Set<HTMLElement>([...sel].flatMap((id) => plateRows(this.ed, id).slice(1)))
    for (const el of this.ed.ownRowEls()) {
      if (body.has(el)) el.dataset.plateBody = '1'
      else delete el.dataset.plateBody
    }
    joinPlates(this.ed.ownRowEls())
    const boxes = picks.map(({ blk, tx }) => this.sheetBox(blk, tx))
    picks.forEach((p, i) => this.paintSheet(p.blk, p.id, boxes[i]!))
  }

  /**
   * **选区态的行内拖拽面**：正文那一行盖一片透明的 `draggable` 薄片。
   *
   * 为什么不是「把 `.tx` 自己设成 draggable」：contenteditable 里的原生文本选择优先，
   * 浏览器根本不会起拖（实测）。薄片是普通元素，能走现有的块标拖拽管线（同一份落点、
   * 同一份整组语义、原生 DnD 的跨容器与自动滚动）。
   *
   * 代价是点击也被它接住 ⇒ `click` 时自己把光标落回点到的位置（`caretFromSheet`）。
   * 盖正文列与其下的块下属性行（盒子见 `sheetBox`），不盖 gutter：块标、折叠三角
   * 照常可用；属性区域的点击转发回底下控件（`forwardPropsClick`）。
   */
  private paintSheet(
    blk: HTMLElement,
    id: string,
    box: { left: number; top: number; width: number; height: number },
  ): void {
    const old = blk.querySelector<HTMLElement>(':scope > .blocksel-sheet')
    if (box.width === 0 || box.height === 0) {
      old?.remove()
      return
    }
    let sheet = old
    if (!sheet) {
      sheet = document.createElement('div')
      sheet.className = 'blocksel-sheet'
      sheet.draggable = true
      /**
       * Shift+按下薄片 = 收尾延伸（与正文同一条规则）：锚不动、端点落到这一行，
       * 并挂拖拽续接。必须在 mousedown 接住——薄片是 `draggable`，不挡的话
       * 按住拖会先起原生拖拽；click 那一义（落光标）在下面让路。
       */
      sheet.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || !e.shiftKey) return
        if (this.extendBlockSelectionTo(id, { x: e.clientX, y: e.clientY })) {
          e.preventDefault()
          e.stopPropagation()
        }
      })
      sheet.addEventListener('click', (e) => {
        if (e.shiftKey && this.blockSel) {
          e.preventDefault()
          e.stopPropagation()
          return
        }
        const el = e.currentTarget as HTMLElement
        if (this.forwardPropsClick(e, el)) return
        const cur = el.dataset.dragFor
        if (cur) this.caretFromSheet(e, cur, el)
      })
      blk.appendChild(sheet)
    }
    sheet.dataset.dragFor = id
    this.placeSheet(sheet, box)
  }

  private placeSheet(sheet: HTMLElement, box: { left: number; top: number; width: number; height: number }): void {
    sheet.style.left = `${box.left}px`
    sheet.style.top = `${box.top}px`
    sheet.style.width = `${box.width}px`
    sheet.style.height = `${box.height}px`
  }

  /** 点选区薄片 ＝ 退出整块选区、把光标落到点到的字上（与点正文同一效果） */
  private caretFromSheet(e: MouseEvent, id: string, sheet: HTMLElement): void {
    // 用**被点的那一片**所属的行量坐标（镜像里也点得到）；光标仍落在本编辑器的那一块。
    const tx = rowTxEl(sheet.closest<HTMLElement>('.blk'))
    if (!tx) return
    e.preventDefault()
    e.stopPropagation()
    // 先收选区（薄片随之摘掉），再问坐标下的字——薄片还在时会问回它自己
    this.clearBlockSelection()
    const loc = locate(this.ed.doc, id)
    const off = offsetAtPoint(tx, e.clientX, e.clientY) ?? (loc ? plainLen(loc.block.content) : 0)
    tx.focus()
    this.ed.placeCaret(id, off)
    this.ed.events.selChange?.()
  }
}
