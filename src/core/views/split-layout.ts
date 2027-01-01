/**
 * **分屏布局**：一棵小二叉树，叶子是面板、内节点是「左右」或「上下」切一刀。
 *
 * 几何一律是舞台内的比例（0..1），像素归渲染层；这里只回答「谁挨着谁、各占多少」。
 * `MAIN_PANE` 永远在树里：主面板承载唯一的主编辑器，它可以换位置，不能消失。
 */
export const MAIN_PANE = 'main'
export const SPLIT_PANES_MAX = 4

export type PaneId = string
export type SplitSide = 'left' | 'right' | 'top' | 'bottom'
export type SplitDrop = SplitSide | 'center'

export type SplitNode =
  | { kind: 'pane'; id: PaneId }
  | { kind: 'split'; dir: 'row' | 'col'; ratio: number; a: SplitNode; b: SplitNode }

export interface PaneRect {
  id: PaneId
  x: number
  y: number
  w: number
  h: number
}

/** 分隔条：`path` 指向它所属的那一刀；`from`／`span` 是这一刀管着的那段长度（拖动时换算比例用） */
export interface DividerRect {
  path: string
  dir: 'row' | 'col'
  x: number
  y: number
  length: number
  from: number
  span: number
}

const RATIO_MIN = 0.15

export const pane = (id: PaneId): SplitNode => ({ kind: 'pane', id })
export const oppositeSide = (side: SplitSide): SplitSide =>
  side === 'left' ? 'right' : side === 'right' ? 'left' : side === 'top' ? 'bottom' : 'top'

export function paneIds(node: SplitNode): PaneId[] {
  return node.kind === 'pane' ? [node.id] : [...paneIds(node.a), ...paneIds(node.b)]
}

const has = (node: SplitNode, id: PaneId): boolean => paneIds(node).includes(id)
function canAdd(root: SplitNode, id: PaneId): boolean {
  const ids = paneIds(root)
  return ids.length < SPLIT_PANES_MAX && !ids.includes(id)
}

export const mapPanes = (node: SplitNode, f: (id: PaneId) => SplitNode): SplitNode =>
  node.kind === 'pane' ? f(node.id) : { ...node, a: mapPanes(node.a, f), b: mapPanes(node.b, f) }

// 落盘的主屏仍由启动页决定。副屏只记块 id，不能保存进程内的页签或面板编号。
export function normalizeSplitLayouts(value: unknown): Record<string, SplitNode> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const entries: [string, SplitNode][] = []
  for (const [library, raw] of Object.entries(value)) {
    const ids = new Set<string>()
    const read = (v: unknown, depth: number): SplitNode | null => {
      if (!v || typeof v !== 'object' || depth >= SPLIT_PANES_MAX) return null
      const n = v as Partial<SplitNode>
      if (n.kind === 'pane') {
        if (typeof n.id !== 'string' || !n.id || ids.has(n.id)) return null
        ids.add(n.id)
        return pane(n.id)
      }
      if (n.kind !== 'split' || (n.dir !== 'row' && n.dir !== 'col') || !Number.isFinite(n.ratio)) return null
      const a = read(n.a, depth + 1)
      const b = read(n.b, depth + 1)
      if (!a || !b) return null
      return setRatio({ kind: 'split', dir: n.dir, ratio: 0.5, a, b }, '', n.ratio!)
    }
    const root = read(raw, 0)
    if (root?.kind === 'split' && ids.has(MAIN_PANE) && ids.size <= SPLIT_PANES_MAX) entries.push([library, root])
  }
  return Object.fromEntries(entries)
}

/** 同方向连着切的那几刀平分：三列就是各三分之一，不是 1/2、1/4、1/4 */
export function equalize(node: SplitNode): SplitNode {
  if (node.kind === 'pane') return node
  const a = equalize(node.a)
  const b = equalize(node.b)
  const run = (n: SplitNode): number => (n.kind === 'split' && n.dir === node.dir ? run(n.a) + run(n.b) : 1)
  return { ...node, a, b, ratio: run(a) / (run(a) + run(b)) }
}

/** 从根切，避免最右已有上下分屏时新列只占右下角。 */
export function appendPane(root: SplitNode, id: PaneId): SplitNode | null {
  if (!canAdd(root, id)) return null
  return equalize({ kind: 'split', dir: 'row', ratio: 0.5, a: root, b: pane(id) })
}

/** 在 `at` 的某一侧切出一格给 `id`；满了、`at` 不在、`id` 已在 ⇒ null */
export function splitPane(root: SplitNode, at: PaneId, side: SplitSide, id: PaneId): SplitNode | null {
  if (!canAdd(root, id) || !has(root, at)) return null
  const dir = side === 'left' || side === 'right' ? 'row' : 'col'
  const first = side === 'left' || side === 'top'
  return equalize(
    mapPanes(root, (x) =>
      x === at ? { kind: 'split', dir, ratio: 0.5, a: pane(first ? id : at), b: pane(first ? at : id) } : pane(x),
    ),
  )
}

/** 摘掉一格，兄弟顶上来；树里只剩它自己时原样返回（总得有一屏） */
export function removePane(root: SplitNode, id: PaneId): SplitNode {
  const walk = (node: SplitNode): SplitNode | null => {
    if (node.kind === 'pane') return node.id === id ? null : node
    const a = walk(node.a)
    const b = walk(node.b)
    if (a === null) return b
    if (b === null) return a
    return { ...node, a, b }
  }
  return walk(root) ?? root
}

export function swapPanes(root: SplitNode, x: PaneId, y: PaneId): SplitNode {
  return mapPanes(root, (id) => pane(id === x ? y : id === y ? x : id))
}

export function reorderPane(root: SplitNode, from: PaneId, to: PaneId, minimized?: ReadonlySet<PaneId>): SplitNode {
  const visible = paneIds(root).filter((id) => !minimized?.has(id))
  const start = visible.indexOf(from)
  const end = visible.indexOf(to)
  if (start < 0 || end < 0 || start === end) return root
  visible.splice(start, 1)
  visible.splice(end, 0, from)
  let index = 0
  return mapPanes(root, (id) => pane(minimized?.has(id) ? id : visible[index++]!))
}

export function turnPanePair(root: SplitNode, minimized: ReadonlySet<PaneId>, first?: PaneId): SplitNode | null {
  const { panes, dividers } = layoutOf(root, minimized)
  if (panes.length !== 2) return null
  const leading = panes[0]!.id
  const trailing = panes[1]!.id
  if (first !== undefined && first !== leading && first !== trailing) return null

  // 隐藏中间格后，可见边界可能属于它。沿叶序找到真正将两屏分开的那一刀。
  const turn = (node: SplitNode): SplitNode => {
    if (node.kind === 'pane') return node
    if (has(node.a, trailing)) return { ...node, a: turn(node.a) }
    if (has(node.b, leading)) return { ...node, b: turn(node.b) }
    return { ...node, dir: dividers[0]!.dir === 'row' ? 'col' : 'row', ratio: 0.5 }
  }
  const next = turn(root)
  return first === trailing ? swapPanes(next, leading, trailing) : next
}

/** 把已在屏上的 `id` 挪到 `at` 的某一侧（先摘后切，面板总数不变） */
export function movePane(root: SplitNode, id: PaneId, at: PaneId, side: SplitSide): SplitNode | null {
  return id === at || !has(root, id) ? null : splitPane(removePane(root, id), at, side, id)
}

export function setRatio(root: SplitNode, path: string, ratio: number): SplitNode {
  if (root.kind === 'pane') return root
  if (path === '') return { ...root, ratio: Math.min(1 - RATIO_MIN, Math.max(RATIO_MIN, ratio)) }
  const rest = path.slice(1)
  return path[0] === 'a' ? { ...root, a: setRatio(root.a, rest, ratio) } : { ...root, b: setRatio(root.b, rest, ratio) }
}

export function layoutOf(root: SplitNode, minimized?: ReadonlySet<PaneId>): { panes: PaneRect[]; dividers: DividerRect[] } {
  const panes: PaneRect[] = []
  const dividers: DividerRect[] = []
  const walk = (node: SplitNode, x: number, y: number, w: number, h: number, path: string): void => {
    if (node.kind === 'pane') {
      if (!minimized?.has(node.id)) panes.push({ id: node.id, x, y, w, h })
      return
    }
    // 沿同一方向只保留可见格的右界（下界），末格补齐。保留原树的分隔条，拖宽才能写回原处。
    const { dir } = node
    const row = dir === 'row'
    const cells: { node: SplitNode; path: string; after: DividerRect | null }[] = []
    const collect = (n: SplitNode, key: string, from: number, span: number, after: DividerRect | null): void => {
      if (n.kind === 'pane' || n.dir !== dir) {
        if (!minimized?.size || paneIds(n).some((id) => !minimized.has(id))) cells.push({ node: n, path: key, after })
        return
      }
      const cut = span * n.ratio
      const edge = from + cut
      collect(n.a, `${key}a`, from, cut, {
        path: key, dir, x: row ? edge : x, y: row ? y : edge, length: row ? h : w, from, span,
      })
      collect(n.b, `${key}b`, edge, span - cut, after)
    }
    let start = row ? x : y
    collect(node, path, start, row ? w : h, null)
    for (const [i, cell] of cells.entries()) {
      const d = i === cells.length - 1 ? null : cell.after
      if (d) dividers.push(d)
      const end = row ? d?.x ?? x + w : d?.y ?? y + h
      if (row) walk(cell.node, start, y, end - start, h, cell.path)
      else walk(cell.node, x, start, w, end - start, cell.path)
      start = end
    }
  }
  walk(root, 0, 0, 1, 1, '')
  return { panes, dividers }
}

/** 指针落在面板里的哪个落区：离哪条边近（四分之一以内）就是那一侧，否则是中间 */
export function dropSideAt(fx: number, fy: number): SplitDrop {
  const edges: [SplitSide, number][] = [['left', fx], ['right', 1 - fx], ['top', fy], ['bottom', 1 - fy]]
  const [side, d] = edges.reduce((best, e) => (e[1] < best[1] ? e : best))
  return d < 0.25 ? side : 'center'
}

/** 落区预览（面板内比例） */
export function dropPreview(side: SplitDrop): { x: number; y: number; w: number; h: number } {
  switch (side) {
    case 'left': return { x: 0, y: 0, w: 0.5, h: 1 }
    case 'right': return { x: 0.5, y: 0, w: 0.5, h: 1 }
    case 'top': return { x: 0, y: 0, w: 1, h: 0.5 }
    case 'bottom': return { x: 0, y: 0.5, w: 1, h: 0.5 }
    case 'center': return { x: 0, y: 0, w: 1, h: 1 }
  }
}
