/**
 * 块拖拽：从编辑器里拖一块、落在另一块的前/后/里。
 *
 * 从 BlockEditor 拆出的协作对象：自有状态只有 `dragId`／`dropEl`（正在拖谁、
 * 高亮落点在哪个元素），落点判定与搬移都经 `ed`——`dropMove`／`dropMoveExternal`
 * 是 core 的纯函数，落手统一走 `structuralMove` 一条路，这里不发明第二条。
 */
import { blockLabel, canonicalEmbedSourceId, locate, dropMove, dropMoveExternal, styleOf } from '../../core/index.ts'
import { currentDraggedBlockIds, currentDraggedId, currentDraggedTrashBlockId, isRefDrag, setDragBlockGroup } from '../dnd.ts'
import { DragGhost, dragGhostModel } from './drag-ghost.ts'
import { setRowsMoving } from '../row-motion.ts'
import { DragRoom, type RoomHit } from './drag-room.ts'
import { besideOf, mirrorsIn, stageOf } from './drag-stage.ts'
import type { BlockEditor } from './editor.ts'

/** 落点三态（与事件层 `showDropTarget`／`dropDrag` 的同一份形状） */
type DropZone = 'before' | 'after' | 'inside'

/**
 * 同一时刻只有一次拖拽，但起拖的编辑器、指针底下的编辑器、写结构的编辑器可以是三台
 * （正文、镜像、侧槽窗口）。让位的房间跟着**指针所在的那一屏**走，不归起拖的那一台私有。
 */
const live: {
  source: Drag | null
  /** 指针到了别的一屏：那边开的房间（开不了记 null，不必每次悬停再试） */
  guest: { stage: BlockEditor; room: DragRoom | null } | null
  marked: Drag | null
} = { source: null, guest: null, marked: null }

function roomOver(ed: BlockEditor): DragRoom | null {
  const stage = stageOf(ed)
  const own = live.source?.room ?? null
  if (own?.ed === stage) return own
  if (live.guest?.stage === stage) return live.guest.room
  if (currentDraggedId() === null && currentDraggedTrashBlockId() === null) return null
  live.guest?.room?.take(null).settle()
  live.guest = { stage, room: DragRoom.guest(stage, own?.height ?? null) }
  // 从卡片、回收站起拖的没有起拖编辑器替它收场
  window.addEventListener('dragend', closeGuest, true)
  return live.guest.room
}

function closeGuest(): void {
  window.removeEventListener('dragend', closeGuest, true)
  live.guest?.room?.take(null).settle()
  live.guest = null
}

/** 落手：两边的位移一起撤，写完结构再从画着的地方滑到新位置 */
function land(ed: BlockEditor, write: () => void): void {
  const { source, guest } = live
  const from = source?.takeRoom() ?? null
  const there = guest?.room?.take(null) ?? null
  live.guest = null
  // 滑进去的第一帧紧跟着写库：查询、派生栏的重算等行停稳，别挤在这一帧里
  setRowsMoving(land, true)
  try {
    write()
  } catch (e) {
    setRowsMoving(land, false)
    throw e
  }
  source?.end()
  // 同一块在镜像与原处各画一份：写的那台当场重排，其余的平时要等一会儿才跟上，会看见搬走的行又闪回来
  const stage = stageOf(ed)
  const others = new Set([stage, ...mirrorsIn(stage).values(), ...(source ? [source.ed, ...mirrorsIn(stageOf(source.ed)).values()] : [])])
  others.delete(ed)
  for (const other of others) other.reloadFromStore(false, undefined, true)
  const carried = from?.carried ?? (source ? { at: new Map(), ids: new Set(source.lastIds), card: source.landed } : undefined)
  from?.settle()
  there?.settle(carried)
  setRowsMoving(land, false)
}

export class Drag {
  private dragId: string | null = null
  /** 这一次拖的**整组**（多选或跨块文字覆盖时是一组最上层根；单选时只有一个） */
  private dragIds: readonly string[] = []
  private dragFromText = false
  /** 从选区里起拖：落手后这几行还选着，只有一个根时也一样 */
  private dragPicked = false
  private dropEl: HTMLElement | null = null
  private readonly ghost = new DragGhost()
  /** 行让位（弹簧）；这次拖拽不适用时为 null，落点照旧画指示线 */
  room: DragRoom | null = null
  /** 这一次搬的整组：收场之后落点那边还要认它们 */
  lastIds: readonly string[] = []
  private showGhost: ((x: number, y: number) => void) | null = null
  /** 被拖的行自己跟着指针；只留引用、或指针出了正文时换成小卡片 */
  private readonly trackOver = (e: DragEvent): void => {
    const mode = this.room === null || e.altKey ? 'ref' : this.room.covers(e.clientX, e.clientY) ? 'lift' : 'out'
    if (mode === 'lift') this.ghost.remove()
    else if (!this.ghost.shown) this.showGhost?.(e.clientX, e.clientY)
    else this.ghost.move(e.clientX, e.clientY)
    this.room?.carry(e.clientX, e.clientY, mode)
  }
  /** 预览在 window 捕获阶段就收掉，落手逻辑要晚一步才跑：先记下它停在哪 */
  landed: DOMRect | null = null
  private readonly hideOnDrop = (): void => {
    this.landed = this.ghost.rect()
    this.ghost.remove()
  }
  private readonly onWindowDragEnd = (): void => this.end()
  /**
   * 拖着滚远后起拖的行会被虚拟化摘掉，`dragend` 派给已脱离文档的节点，window 收不到。
   * 原生拖拽期间没有 pointermove，所以松着键的移动就说明拖拽已经结束。
   */
  private readonly onPointerBack = (e: PointerEvent): void => {
    if (e.buttons === 0) this.end()
  }

  constructor(readonly ed: BlockEditor) {}

  /** 指针落在哪一行：让位期间按行**最终**的位置答，动画中途的位置会让落点来回跳 */
  hit(clientX: number, clientY: number): RoomHit | null {
    return isRefDrag() ? null : (roomOver(this.ed)?.hit(clientX, clientY) ?? null)
  }

  /** 让位收场：先记下此刻画面上的位置并撤掉位移，结构写完再从那里滑到新位置 */
  takeRoom(): ReturnType<DragRoom['take']> | null {
    this.landed = this.ghost.rect() ?? this.landed
    const snap = this.room?.take(this.landed) ?? null
    this.room = null
    return snap
  }

  /** 有没有正在进行的拖拽（此刻的 DOM 选区不是插入点，reclaimCaret 据此让路） */
  get active(): boolean {
    return this.dragId !== null
  }

  /**
   * 从这一行起拖，搬的是哪几块。落点认的 id 必须取自这里的第一块：
   * 手可能按在组里的子行上，按那一行去判、去搬，就只搬走子行、把一组拆散。
   */
  rootsFor(id: string, source: 'block' | 'text' = 'block'): readonly string[] {
    // 镜像首行的块标就是镜像自己的抓手：搬的是这一处镜像，源块留在它原来的地方
    const lead = besideOf(this.ed, id)
    if (lead.ed !== this.ed) return lead.ed.drag.rootsFor(lead.id)
    const { bsel } = this.ed
    const text = source === 'text' ? bsel.textCoverageIds() : []
    if (text.length > 0) return text
    const picked = bsel.hasBlockSelection() && bsel.inBlockSelection(id) ? bsel.selectedRootIds() : []
    return picked.length > 0 ? picked : [id]
  }

  /** 这次落手要搬的整组；从别的编辑器拖来的，整组记在共用的悬停记忆里 */
  private moving(draggedId: string): readonly string[] {
    if (this.dragId !== null) return this.dragIds
    return draggedId === currentDraggedId() ? currentDraggedBlockIds() : [draggedId]
  }

  begin(id: string, source: 'block' | 'text' = 'block', origin?: { x: number; y: number; rowId?: string }): void {
    if (this.ed.embedOwner && id === this.ed.embedHostId) return this.ed.embedOwner.drag.begin(id, source, origin)
    live.source?.end()
    closeGuest()
    /**
     * **拖动多选里的一块＝拖动整组**：选区是一次显式的「这组东西」；
     * 从其中任一行的块标/薄片起拖，都不该只搬走按下的那一块。
     * 跨块文字选区的薄片同样是结构作用域：目标从 `textCoverageIds()` 派生，与中间那行
     * 的块标起拖分开（块标照旧只搬按下那块）。
     * 按下的块不在选区里 ⇒ 这是一次新的单块拖拽，先把旧选区清掉（否则屏幕上还亮着一组，
     * 实际上只搬走一块）。
     */
    const bsel = this.ed.bsel
    const roots = this.rootsFor(id, source)
    const fromText = source === 'text' && bsel.textCoverageIds().length > 0
    const grouped = fromText || (bsel.hasBlockSelection() && bsel.inBlockSelection(id))
    if (!grouped && bsel.hasBlockSelection()) bsel.clearBlockSelection()
    this.dragFromText = fromText
    this.dragPicked = grouped
    this.dragId = roots[0]!
    this.dragIds = roots
    this.lastIds = roots
    this.landed = null
    live.source = this
    // 整组语义只从这里派给悬停记忆：跨组件落点（助手材料）读同一份，不另算一次选区
    setDragBlockGroup(this.dragIds)
    this.ed.container.classList.add('dragging')
    for (const x of this.dragIds) this.ed.blockEl(x)?.classList.add('drag-src')
    const cards = dragGhostModel(this.dragIds, origin?.rowId ?? id, (blockId) => {
      const block = this.ed.store.find(blockId) ?? locate(this.ed.doc, blockId)?.block
      return block ? blockLabel(block, (x) => this.ed.store.find(x)) : ''
    })
    const from = { x: origin?.x ?? 0, y: origin?.y ?? 0 }
    this.room = DragRoom.open(this.ed, this.dragIds, from)
    this.showGhost = (x, y) => this.ghost.show(cards, x, y)
    if (this.room === null) this.showGhost(from.x, from.y)
    window.addEventListener('dragover', this.trackOver, true)
    window.addEventListener('drop', this.hideOnDrop, true)
    window.addEventListener('dragend', this.onWindowDragEnd, true)
    window.addEventListener('pointermove', this.onPointerBack, true)
  }

  showDropTarget(el: HTMLElement | null, zone: DropZone | null): void {
    if (live.marked !== this) live.marked?.unmark()
    live.marked = this
    roomOver(this.ed)?.aim(el?.dataset.blockId ?? null, zone ?? 'after', isRefDrag())
    this.setDropEl(el)
    if (!el) {
      this.ed.container.classList.add('drop-end')
      return
    }
    this.ed.container.classList.remove('drop-end')
    if (zone) el.dataset.drop = zone
  }

  /**
   * 纯收掉（不清成「空白承诺」）：`showDropTarget(null)` 的另一格语义是
   * 「落到空白处＝末尾」（`drop-end` 的 accent 线），悬停被拒绝时不能拿它当清除用——
   * 那会一边画禁行光标、一边在编辑器底部亮着「会落到末尾」的线。
   */
  clearDropTarget(): void {
    live.source?.room?.release()
    live.guest?.room?.release()
    live.marked?.unmark()
    live.marked = null
    this.unmark()
  }

  private unmark(): void {
    if (this.dropEl) delete this.dropEl.dataset.drop
    this.dropEl = null
    this.ed.container.classList.remove('drop-end')
  }

  drop(draggedId: string | null, targetId: string | null, zone: DropZone, asRef = false): void {
    land(this.ed, () => this.applyDrop(draggedId, targetId, zone, asRef))
  }

  private applyDrop(draggedId: string | null, targetId: string | null, zone: DropZone, asRef: boolean): void {
    if (!draggedId) return
    const group = [...this.moving(draggedId)]
    const id = group[0]!
    /**
     * **引用式拖拽**（悬停时按着 ⌥）：原块不动，在落点插一枚指向它的 `RefRun`。
     *
     * 落点仍走同一份判据：`dropInsertSite` 与普通拖的 `dropMove` 只差「摘不摘自己」。
     * 整组多选 ⇒ 每块一枚引用，同笔事务、一次撤销（`insertRefDrop` 里收口）。
     * 这一支**不从别的露面接**：⌥ 状态只由正文落点每次悬停刷新，别的组件起拖/悬停时不改它。
     */
    if (asRef) {
      const saved = this.dragFromText ? this.ed.sel : null
      this.end()
      const inserted = this.ed.insert.insertRefDrop(group.map((x) => canonicalEmbedSourceId(x, (y) => this.ed.store.find(y))), targetId, zone)
      if (inserted && saved) {
        this.ed.sel = saved
        this.ed.reprojectSel()
        this.ed.bsel.paintTextCoverage(true)
      }
      return
    }
    /**
     * **整组拖拽**：多选时 `dragIds` 是那一组最上层根，落手走编辑器的批量落点。
     */
    if (this.dragPicked || group.length > 1) {
      this.end()
      this.ed.struct.moveBlocksTo(group, targetId, zone)
      return
    }
    /**
     * **落点父块是段落**：先问一次「转为列表项并继续」，不静默塞进去。
     * 多块支在 `moveBlocksTo` 里有同一条闸；这里管单块（含从别的露面拖来的）。
     */
    const tgtLoc = targetId === null ? null : locate(this.ed.doc, targetId)
    const parent =
      targetId === null
        ? (this.ed.doc.roots[this.ed.doc.roots.length - 1] ?? null)
        : zone === 'inside'
          ? (tgtLoc?.block ?? null)
          : (tgtLoc?.parent ?? null)
    if (parent && styleOf(parent) === 'p') {
      this.end()
      this.ed.requestParagraphParent(parent, () => this.drop(draggedId, targetId, zone, asRef))
      return
    }
    const loc = locate(this.ed.doc, id)
    if (!loc) {
      // 别的露面拖来的块：store 现取本体，落点走跨容器口径（守卫在那边各归各位）
      const dragged = this.ed.store.find(id)
      if (!dragged) return
      const plan = dropMoveExternal(this.ed.doc, dragged, targetId, zone)
      this.end()
      this.ed.struct.structuralMove(id, plan, {
        unfoldId: zone === 'inside' ? (plan?.parentId ?? null) : null,
        caretAt: { id, off: 0 },
      })
      return
    }
    // 段根（页／天／查询记录）不是内容块：不参与拖拽。
    // 日记流的分段顺序是真实日期序，查询列表是视图序——都不是「可拖的兄弟序」。
    if (loc.parent === null) return
    /**
     * 落点只由 `dropMove` 算（空白处算「最后一个根的最后一位」）。
     * 目标若也是段根，只接受 inside —— before/after 会给它造出一个没有家的兄弟。
     */
    if (targetId) {
      const targetLoc = locate(this.ed.doc, targetId)
      if (!targetLoc || (targetLoc.parent === null && zone !== 'inside')) {
        this.end()
        return
      }
    }
    const plan = dropMove(this.ed.doc, id, targetId, zone)
    this.end()
    this.ed.struct.structuralMove(id, plan, {
      unfoldId: zone === 'inside' ? (plan?.parentId ?? null) : null,
      caretAt: { id, off: this.ed.sel?.aOff ?? 0 },
    })
  }

  /**
   * 目录行文档拖进正文：插一枚指向该文档的引用块（不搬动文档，也不查源子树结构守卫）。
   * 落到源文档自己的正文里是合法引用边；只按目标位置算落点。
   */
  dropDocRef(docRef: string | null, targetId: string | null, zone: DropZone): void {
    if (!docRef || !this.ed.store.find(docRef)) return
    land(this.ed, () => {
      this.ed.insert.insertRefDrop([docRef], targetId, zone, { external: true, allowSourceInside: true })
    })
  }

  /**
   * 回收站块拖进正文：恢复并移动到落点（单笔事务、一次撤销）。
   * 与单块拖拽共享同一道段落父块闸：段落不装子块时先问一次「转为列表项并继续」。
   */
  dropTrash(draggedId: string, targetId: string | null, zone: DropZone): void {
    if (!this.ed.struct.isTrashBlock(draggedId)) return
    const tgtLoc = targetId === null ? null : locate(this.ed.doc, targetId)
    const parent =
      targetId === null
        ? (this.ed.doc.roots[this.ed.doc.roots.length - 1] ?? null)
        : zone === 'inside'
          ? (tgtLoc?.block ?? null)
          : (tgtLoc?.parent ?? null)
    if (parent && styleOf(parent) === 'p') {
      this.ed.requestParagraphParent(parent, () => this.dropTrash(draggedId, targetId, zone))
      return
    }
    land(this.ed, () => this.ed.struct.restoreFromTrashAt(draggedId, targetId, zone))
  }

  end(): void {
    const from = this.takeRoom()
    if (live.source === this) {
      live.source = null
      closeGuest()
    }
    const ids = this.dragIds
    this.dragId = null
    this.dragIds = []
    this.dragFromText = false
    this.dragPicked = false
    this.ghost.remove()
    window.removeEventListener('dragover', this.trackOver, true)
    window.removeEventListener('drop', this.hideOnDrop, true)
    window.removeEventListener('dragend', this.onWindowDragEnd, true)
    window.removeEventListener('pointermove', this.onPointerBack, true)
    this.ed.container.classList.remove('dragging', 'drop-end')
    if (this.dropEl) delete this.dropEl.dataset.drop
    this.dropEl = null
    for (const el of Array.from(this.ed.container.querySelectorAll<HTMLElement>('.blk[data-drop]'))) delete el.dataset.drop
    for (const x of ids) this.ed.blockEl(x)?.classList.remove('drag-src')
    // 没落手就收场（Esc／拖出窗口）：原路滑回去
    from?.settle()
  }

  private setDropEl(el: HTMLElement | null): void {
    if (this.dropEl && this.dropEl !== el) delete this.dropEl.dataset.drop
    this.dropEl = el
  }
}
