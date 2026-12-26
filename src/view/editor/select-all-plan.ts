/**
 * ⌘A 渐进全选的纯规划：当前选区形态 ＋ 这一屏可见行 → 下一档动作。
 *
 * 不存阶段位：下一档由选区本身派生（文本选区／块选区各自长什么样），
 * 点击、输入、折叠、筛选、换页自然把它重置，不会留下第二份真相。
 *
 * 阶梯（当前块 B，父 P，祖父 G……）：
 *   B 正文 → B 的同级层（含各自可见子树）→ P 子树 → P 的同级层 → G 子树 → … → 整屏。
 * 同级层只收 `rows()` 里看得见且可选的行；与当前选区相同的空转档跳过（单兄弟），
 * 每按一次只做严格包含的扩张，到顶后吞键不变。
 */
import { canWriteText } from '../../core/model/types.ts'
import { isReferenceBlock } from '../../core/views/embed.ts'
import { plainLen } from '../../core/model/runs.ts'
import { walkForest } from '../../core/model/walk.ts'
import type { Block, Doc } from '../../core/model/model.ts'
import type { Sel } from '../../core/model/selection.ts'
import type { VisibleRow } from '../../core/model/tree.ts'
import { rowSelectable } from './row-hit.ts'

export type SelectAllFocus = 'editor' | 'native'

export type SelectAllAction =
  | { kind: 'native' }
  | { kind: 'swallow' }
  | { kind: 'select-text'; blockId: string; len: number }
  | { kind: 'select-blocks'; ids: string[]; anchor: string }

export interface FocusSurfaceInfo {
  onEditorContainer: boolean
  formControl: boolean
  contentEditableHost: boolean
}

/**
 * 焦点在编辑区内的表单控件／里层可编辑宿主时，⌘A 归原生全选——
 * `editorTextFocus` 按包含关系算会把这些位置也算进来，不在这里放行就会劫持输入框。
 */
export function selectAllFocusTarget(info: FocusSurfaceInfo): SelectAllFocus {
  if (info.onEditorContainer) return 'editor'
  return info.formControl || info.contentEditableHost ? 'native' : 'editor'
}

export interface SelectAllInput {
  doc: Doc
  /** 编辑器 `rows()`：已排除折叠隐藏与筛掉的行 */
  rows: readonly VisibleRow[]
  sel: Sel | null
  /** 当前块选区的 id；没有块选区时传 null */
  blockSelectionIds: readonly string[] | null
  caretBlockId: string | null
  focus: SelectAllFocus
}

interface RowTree {
  rows: readonly VisibleRow[]
  n: number
  depth: readonly number[]
  parent: readonly number[]
  /** 子树在 rows 里的结束下标（不含） */
  end: readonly number[]
  selectable: readonly boolean[]
  selectableIds: readonly string[]
  /** prefix[i] = rows[0..i) 里可进行数 */
  prefix: readonly number[]
  indexOf: ReadonlyMap<string, number>
}

function buildRowTree(rows: readonly VisibleRow[]): RowTree {
  const n = rows.length
  const depth = Array.from({ length: n }, () => 0)
  const parent = Array.from({ length: n }, () => -1)
  const stack: number[] = []
  for (let i = 0; i < n; i++) {
    const d = rows[i]!.depth
    depth[i] = d
    stack.length = Math.min(stack.length, d)
    parent[i] = d > 0 ? (stack[d - 1] ?? -1) : -1
    stack[d] = i
  }
  const end = Array.from({ length: n }, () => n)
  const st: number[] = []
  for (let i = 0; i < n; i++) {
    while (st.length > 0 && depth[st[st.length - 1]!]! >= depth[i]!) end[st.pop()!] = i
    st.push(i)
  }
  const selectable = Array.from({ length: n }, () => false)
  const prefix = Array.from({ length: n + 1 }, () => 0)
  prefix[0] = 0
  const selectableIds: string[] = []
  const indexOf = new Map<string, number>()
  for (let i = 0; i < n; i++) {
    const row = rows[i]!
    const ok = rowSelectable(row.block)
    selectable[i] = ok
    if (ok) selectableIds.push(row.block.id)
    prefix[i + 1] = prefix[i]! + (ok ? 1 : 0)
    indexOf.set(row.block.id, i)
  }
  return { rows, n, depth, parent, end, selectable, selectableIds, prefix, indexOf }
}

function selectableSlice(tree: RowTree, lo: number, hi: number): string[] {
  return tree.selectableIds.slice(tree.prefix[lo]!, tree.prefix[hi]!)
}

function allBlocksAction(tree: RowTree): SelectAllAction {
  const ids = [...tree.selectableIds]
  return ids.length > 0 ? { kind: 'select-blocks', ids, anchor: ids[0]! } : { kind: 'swallow' }
}

function singleBlockAction(tree: RowTree, id: string): SelectAllAction {
  const idx = tree.indexOf.get(id)
  if (idx === undefined || !tree.selectable[idx]) return allBlocksAction(tree)
  return { kind: 'select-blocks', ids: [id], anchor: id }
}

/** `id` 的同级层：它的父容器的全部子块各自连同可见子树（只含可见可选行）；根层＝整屏 */
function siblingLayerAction(tree: RowTree, id: string): SelectAllAction | null {
  const idx = tree.indexOf.get(id)
  if (idx === undefined || !tree.selectable[idx]) return null
  const p = tree.parent[idx]!
  const lo = p >= 0 ? p + 1 : 0
  const hi = p >= 0 ? tree.end[p]! : tree.n
  const ids = selectableSlice(tree, lo, hi)
  return ids.length > 0 ? { kind: 'select-blocks', ids, anchor: ids[0]! } : null
}

function findBlock(doc: Doc, id: string): Block | null {
  let found: Block | null = null
  walkForest(doc.roots, (b) => {
    if (b.id !== id) return
    found = b
    return false
  })
  return found
}

function lcaIndex(tree: RowTree, a: number, b: number): number {
  let x = a
  let y = b
  while (tree.depth[x]! > tree.depth[y]!) x = tree.parent[x]!
  while (tree.depth[y]! > tree.depth[x]!) y = tree.parent[y]!
  while (x !== y) {
    if (x < 0 || y < 0) return -1
    x = tree.parent[x]!
    y = tree.parent[y]!
  }
  return x
}

/**
 * 块选区的下一档：从选中集合的最近公共祖先向上，找第一个**严格包含**当前选区
 * 的同级层或父块子树。候选顺序是 当前节点的子级层 → 自身子树（单选块跳过）→
 * 父级的同级层 → 父块子树 → …… → 整屏；与当前选区等价的候选直接跳过，避免单兄弟空转。
 */
function planBlockExpansionWith(tree: RowTree, selectedIds: readonly string[]): SelectAllAction {
  if (tree.selectableIds.length === 0 || selectedIds.length === 0) return { kind: 'swallow' }
  const positions: number[] = []
  const seen = new Set<number>()
  for (const id of selectedIds) {
    const idx = tree.indexOf.get(id)
    if (idx === undefined || !tree.selectable[idx] || seen.has(idx)) continue
    seen.add(idx)
    positions.push(idx)
  }
  if (positions.length === 0) return allBlocksAction(tree)
  if (positions.length === tree.selectableIds.length) {
    const clean =
      selectedIds.length === positions.length &&
      selectedIds.every((id) => {
        const idx = tree.indexOf.get(id)
        return idx !== undefined && tree.selectable[idx] === true
      })
    if (clean) return { kind: 'swallow' }
    const ids = positions
      .slice()
      .sort((a, b) => a - b)
      .map((p) => tree.rows[p]!.block.id)
    return { kind: 'select-blocks', ids, anchor: ids[0]! }
  }
  let min = positions[0]!
  let max = positions[0]!
  for (const p of positions) {
    if (p < min) min = p
    if (p > max) max = p
  }
  const size = positions.length
  const pick = (lo: number, hi: number, skipSingle = false): SelectAllAction | null => {
    if (lo < 0 || hi > tree.n || lo >= hi) return null
    if (skipSingle && size === 1) return null
    if (min < lo || max >= hi) return null
    if (tree.prefix[hi]! - tree.prefix[lo]! <= size) return null
    const ids = selectableSlice(tree, lo, hi)
    return { kind: 'select-blocks', ids, anchor: ids[0]! }
  }
  const root = lcaIndex(tree, min, max)
  if (root < 0) return pick(0, tree.n) ?? { kind: 'swallow' }
  const first = pick(root + 1, tree.end[root]!)
  if (first) return first
  const second = pick(root, tree.end[root]!, true)
  if (second) return second
  let p = tree.parent[root]!
  while (p >= 0) {
    const siblings = pick(p + 1, tree.end[p]!)
    if (siblings) return siblings
    const parentSubtree = pick(p, tree.end[p]!)
    if (parentSubtree) return parentSubtree
    p = tree.parent[p]!
  }
  return pick(0, tree.n) ?? { kind: 'swallow' }
}

/** 跨块文字选区：先变成覆盖行的块选区（只收可见可选行），下一按再走块阶梯 */
function planRowRange(tree: RowTree, a: string, b: string): SelectAllAction {
  const i = tree.indexOf.get(a)
  const j = tree.indexOf.get(b)
  if (i === undefined || j === undefined) return allBlocksAction(tree)
  const [lo, hi] = i <= j ? [i, j] : [j, i]
  const ids: string[] = []
  for (let k = lo; k <= hi; k++) if (tree.selectable[k]) ids.push(tree.rows[k]!.block.id)
  if (ids.length === 0) return allBlocksAction(tree)
  const anchor = ids.includes(a) ? a : ids[0]!
  return { kind: 'select-blocks', ids, anchor }
}

/** 块选区已存在时的下一档（供 BlockSelection.expandSelection 直接用） */
export function planBlockExpansion(rows: readonly VisibleRow[], selectedIds: readonly string[]): SelectAllAction {
  return planBlockExpansionWith(buildRowTree(rows), selectedIds)
}

export function planSelectAll(input: SelectAllInput): SelectAllAction {
  if (input.focus === 'native') return { kind: 'native' }
  const tree = buildRowTree(input.rows)
  if (input.blockSelectionIds !== null) return planBlockExpansionWith(tree, input.blockSelectionIds)
  const sel = input.sel
  if (sel && sel.aBlock !== sel.hBlock) return planRowRange(tree, sel.aBlock, sel.hBlock)
  const id = sel?.aBlock ?? input.caretBlockId
  if (!id) return allBlocksAction(tree)
  const block = findBlock(input.doc, id)
  if (!block) return allBlocksAction(tree)
  const len = plainLen(block.content)
  if (len > 0 && sel && sel.aBlock === id && sel.hBlock === id && sel.aOff === 0 && sel.hOff === len) {
    return siblingLayerAction(tree, id) ?? allBlocksAction(tree)
  }
  if (len === 0 || !canWriteText(block) || isReferenceBlock(block)) return singleBlockAction(tree, id)
  return { kind: 'select-text', blockId: id, len }
}
