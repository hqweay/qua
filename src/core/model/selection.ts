/**
 * 选区：块内/跨块的区间选择，以及「选区 ↔ 文本区间」的互转。
 */

import type { Block, Doc } from './model.ts'
import { flatten } from './tree.ts'
import { plainLen } from './runs.ts'
import { walkForest } from './walk.ts'
export interface Sel {
  aBlock: string
  aOff: number
  hBlock: string
  hOff: number
}

export interface SelRange {
  startBlock: string
  startOff: number
  endBlock: string
  endOff: number
}

/** 归一化（吃**已展平的文档序**：一趟 `flatten` 供多个派生共用） */
function normSelIn(all: readonly Block[], sel: Sel): SelRange {
  /**
   * **同一块内的选区不需要看树**：方向只由两个偏移决定。这一条在键入路径上
   * 每笔都会走到（`ctxKeys` → `marksAtSel` → `selToTextRanges`），而 `flatten(doc)`
   * 是与选区无关的全树遍历——块越多，每次按键越像「全树重算」。
   */
  if (sel.aBlock === sel.hBlock) {
    const [startOff, endOff] = sel.aOff <= sel.hOff ? [sel.aOff, sel.hOff] : [sel.hOff, sel.aOff]
    return { startBlock: sel.aBlock, startOff, endBlock: sel.hBlock, endOff }
  }
  const ai = all.findIndex((b) => b.id === sel.aBlock)
  const hi = all.findIndex((b) => b.id === sel.hBlock)
  if (ai < 0 || hi < 0) return { startBlock: sel.aBlock, startOff: sel.aOff, endBlock: sel.hBlock, endOff: sel.hOff }
  const forward = ai < hi || (ai === hi && sel.aOff <= sel.hOff)
  const S = forward ? { b: sel.aBlock, o: sel.aOff } : { b: sel.hBlock, o: sel.hOff }
  const E = forward ? { b: sel.hBlock, o: sel.hOff } : { b: sel.aBlock, o: sel.aOff }
  return { startBlock: S.b, startOff: S.o, endBlock: E.b, endOff: E.o }
}

/** 归一化为「起点在前」的形态 */
export function normSel(doc: Doc, sel: Sel): SelRange {
  // 同一块内先答，**不要先求值 `flatten(doc)`**：那样快路等于没走（键入路径每次都问）
  if (sel.aBlock === sel.hBlock) return normSelIn([], sel)
  return normSelIn(flatten(doc), sel)
}

export function isCollapsed(sel: Sel): boolean {
  return sel.aBlock === sel.hBlock && sel.aOff === sel.hOff
}

/** 选区覆盖的块 id 集合（**判据②的核心**：选区能表达「块 ID 集合」） */
export function blockIdsOf(doc: Doc, sel: Sel): string[] {
  // 塌缩选区覆盖 0 块：不必为了得出这个结论把树走一遍
  if (sel.aBlock === sel.hBlock && sel.aOff === sel.hOff) return []
  const all = flatten(doc)
  const r = normSelIn(all, sel)
  const i = all.findIndex((b) => b.id === r.startBlock)
  const j = all.findIndex((b) => b.id === r.endBlock)
  if (i < 0 || j < 0 || j < i) return []
  const same = i === j
  if (same && r.startOff === r.endOff) return []
  return all.slice(i, j + 1).map((b) => b.id)
}

/** 给一组块 id 去掉「祖先也在集合里」的后代，只留最上层根；一趟 walkForest，按文档序 */
export function topMostBlocks(doc: Doc, ids: readonly string[]): Block[] {
  const set = new Set(ids)
  const out: Block[] = []
  walkForest(doc.roots, (b, ctx) => {
    if (!set.has(b.id)) return
    for (let i = 0; i < ctx.path.length - 1; i++) if (set.has(ctx.path[i]!.id)) return
    out.push(b)
  })
  return out
}

export function fromBlockSet(doc: Doc, ids: readonly string[]): Sel | null {
  const all = flatten(doc)
  const idx = ids.map((id) => all.findIndex((b) => b.id === id)).filter((n) => n >= 0).sort((a, b) => a - b)
  if (idx.length === 0) return null
  const first = all[idx[0]!]!
  const last = all[idx[idx.length - 1]!]!
  return { aBlock: first.id, aOff: 0, hBlock: last.id, hOff: plainLen(last.content) }
}

export function selToTextRanges(doc: Doc, sel: Sel): { blockId: string; start: number; end: number }[] {
  if (sel.aBlock === sel.hBlock && sel.aOff === sel.hOff) return []
  /**
   * **一趟展平算完**：旧写法先 `normSel`（一次展平）、再 `blockIdsOf`（又一次），
   * 最后对每个 id 各来一次 `locate`（每个都是一次全树 DFS）——跨块全选时是 O(N²)。
   * 这里只展平一次，区间按同一个数组算。
   */
  const all = flatten(doc)
  const r = normSelIn(all, sel)
  const i = all.findIndex((b) => b.id === r.startBlock)
  const j = all.findIndex((b) => b.id === r.endBlock)
  if (i < 0 || j < 0 || j < i) return []
  const out: { blockId: string; start: number; end: number }[] = []
  for (let k = i; k <= j; k++) {
    const b = all[k]!
    out.push({
      blockId: b.id,
      start: b.id === r.startBlock ? r.startOff : 0,
      end: b.id === r.endBlock ? r.endOff : plainLen(b.content),
    })
  }
  return out
}

/**
 * 选区能回答的两档组目标；与具体命令参数解耦，菜单投影、命令处理与编辑器粘贴共用这一份判据。
 */
export interface SelectionLike {
  hasBlockSelection(): boolean
  inBlockSelection(id: string): boolean
  selectedRootIds(): string[]
  textCoverageIds(): string[]
  /** 块选区原始选中的可见行（带出父子）；逐块属性写用，缺省回落最上层根 */
  selectedRowIds?(): string[]
  /** 跨块文字选区覆盖的全部可见块（带出父子）；逐块属性写用，缺省回落最上层根 */
  textCoverageRowIds?(): string[]
}

export interface SelectionTargets {
  ids: string[]
  from: 'selection' | 'text'
}

/**
 * 这一调用是不是在操作「一组选中的块」：块选区（显式 blockId 在选区内时按选区）
 * → 跨块文字选区覆盖的可见块。没有 ⇒ null。
 *
 * 判据只住这里：命令 handler 的目标解析、菜单行的批量投影、编辑器的粘贴目标都问同一份，
 * 不在某一侧再写一遍「选区里有没有这块／覆盖了哪几行」。
 */
export function selectionTargetsOf(
  bsel: SelectionLike,
  blockId: string,
  opts?: { textCoverage?: boolean; allRows?: boolean },
): SelectionTargets | null {
  if (bsel.hasBlockSelection() && (blockId === '' || bsel.inBlockSelection(blockId))) {
    const ids = opts?.allRows ? (bsel.selectedRowIds?.() ?? bsel.selectedRootIds()) : bsel.selectedRootIds()
    if (ids.length > 0) return { ids, from: 'selection' }
  }
  if (opts?.textCoverage !== false) {
    const covered = opts?.allRows
      ? (bsel.textCoverageRowIds?.() ?? bsel.textCoverageIds())
      : bsel.textCoverageIds()
    if (covered.length > 0) return { ids: covered, from: 'text' }
  }
  return null
}

export function textRangesToSel(ranges: readonly { blockId: string; start: number; end: number }[]): Sel | null {
  if (ranges.length === 0) return null
  const first = ranges[0]!
  const last = ranges[ranges.length - 1]!
  return { aBlock: first.blockId, aOff: first.start, hBlock: last.blockId, hOff: last.end }
}

export function crossesBlocks(ranges: readonly { blockId: string }[]): boolean {
  return new Set(ranges.map((r) => r.blockId)).size > 1
}

/* ------------------------------------------------------------ 撤销栈 */
