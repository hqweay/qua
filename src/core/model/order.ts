/**
 * **兄弟顺序键**：`ord` 是同一父块下可比较的字符串，顺序只由 `(ord, id)` 决定。
 *
 * 为什么需要它：`left` 把顺序编码成指针图，并发/重放时一个前驱可能被两条边同时指着，
 * 产生同 left、环、丢序；`ord` 把顺序编码成值，插入只改一个格，读取按字典序排。
 * 这是 Figma / Liveboards / Jira 同族的做法，不是新发明。
 *
 * 三条口径：
 *   1. **值只在同一 parent 内比较**；换父必须重新分配（旧 ord 没有跨父语义）。
 *   2. **字典序＝顺序**：`ord` 只含单字节 ASCII，比较用原生 `<`／`>`，SQL 用 `COLLATE BINARY`。
 *   3. **并发同 key 是合法的**：两个块拿到同一个 `ord` 时，`(ord, id)` 给出确定顺序；
 *      不要求全局唯一，也不要求插入时读全局计数器。
 *
 * 生成交给 `fractional-indexing`（公共领域实现，与 Figma 的键算法同族）：`generateKeyBetween` 支持
 * 任意精度、总能插到两个 key 之间；`generateNKeysBetween` 一次给一批 key，键更短。
 */
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing'
import type { Block } from './model.ts'
import { walkForest } from './walk.ts'

/** 严格位于 `prev` 与 `next` 之间的 key；`null` ＝ 该侧没有邻居 */
export function ordBetween(prev: string | null | undefined, next: string | null | undefined): string {
  return generateKeyBetween(prev ?? null, next ?? null)
}

/** 一次生成 n 个严格递增、且都位于 `prev`／`next` 之间的 key */
export function ordsBetween(
  prev: string | null | undefined,
  next: string | null | undefined,
  n: number,
): string[] {
  if (n <= 0) return []
  return generateNKeysBetween(prev ?? null, next ?? null, n)
}

/** 原生字典序比较（不要用 localeCompare：它不保证 ASCII 字典序） */
export function compareOrd(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** `ord` 是否是非空字符串（空串与缺失一样不能当顺序键） */
export function isValidOrd(ord: unknown): ord is string {
  return typeof ord === 'string' && ord.length > 0
}

/** 这一层是否已经是「每个都有非空 ord，且严格递增」 */
export function listHasOrder(list: readonly Block[]): boolean {
  let prev: string | undefined
  for (const b of list) {
    if (!isValidOrd(b.ord)) return false
    if (prev !== undefined && !(prev < b.ord)) return false
    prev = b.ord
  }
  return true
}

/**
 * 这一层是否已按 `(ord, id)` 升序排列（允许合法的并发同键）。
 * 只要全员有非空 `ord` 且顺序与 SQL `order by ord collate binary, id` 一致，
 * 在有严格间隔的槽位插入就不必重写邻居。
 */
export function listIsSortedByOrdId(list: readonly Block[]): boolean {
  let prev: Block | undefined
  for (const b of list) {
    if (!isValidOrd(b.ord)) return false
    if (prev !== undefined) {
      const po = prev.ord!
      if (po > b.ord || (po === b.ord && !(prev.id < b.id))) return false
    }
    prev = b
  }
  return true
}

/** 一次重铺中 `ord` 实际发生变化的邻居记录 */
export interface OrdChange {
  block: Block
  beforeOrd: string | undefined
}

/**
 * 把一层重新铺成严格递增的 `ord`，返回所有 `ord` 发生变化的块及旧值。
 * 调用方在事务路径里必须把这些块一并纳入 touched／rollback／ops，
 * 否则内存与盘上会出现两套 `ord` 交错。
 */
export function normalizeListChanges(list: Block[]): OrdChange[] {
  if (list.length === 0 || listHasOrder(list)) return []
  const keys = ordsBetween(null, null, list.length)
  const changed: OrdChange[] = []
  for (let i = 0; i < list.length; i++) {
    const b = list[i]!
    const next = keys[i]!
    if (b.ord !== next) {
      changed.push({ block: b, beforeOrd: b.ord })
      b.ord = next
    }
  }
  return changed
}

/**
 * 把一层重新铺成有序 ord（只在缺失／乱序时动手）。
 *
 * 这是**装载／seed／夹具**的归一化，不是每次插入的路径：正常插入用 `insertAt`，
 * 只给新块一个 key，不动邻居。归一化重铺整层，所以不要放在热写路径上。
 */
export function normalizeList(list: Block[]): void {
  normalizeListChanges(list)
}

/** 递归归一化一片森林（含每层的 children） */
export function normalizeOrds(forest: readonly Block[]): void {
  normalizeList(forest as Block[])
  walkForest(
    forest,
    (b) => {
      normalizeList(b.children)
    },
    { includeDeleted: true },
  )
}

/**
 * 归一化一棵子树的**子孙**（根自己的 ord 由落点决定，不在这里改）。
 *
 * 用于「插入一棵新子树」：根由 `insertAt` 给 key，子孙在自己的层里按序铺 key。
 */
export function normalizeSubtreeOrds(root: Block): void {
  normalizeList(root.children)
  walkForest(
    root.children,
    (b) => {
      normalizeList(b.children)
    },
    { includeDeleted: true },
  )
}

function needsNormalizeForSlot(list: readonly Block[], at: number): boolean {
  if (!listIsSortedByOrdId(list)) return true
  const prev = at > 0 ? list[at - 1]?.ord : undefined
  const next = at < list.length ? list[at]?.ord : undefined
  // 正插在两个并发同键块中间时 `generateKeyBetween(a, a)` 无解，必须重铺整层。
  return prev !== undefined && next !== undefined && !(prev < next)
}

/**
 * 在 `list` 的 `index` 处插入一块，返回因重铺而改了 `ord` 的邻居（正常路径为空数组）。
 *
 * 调用方负责先把块从旧列表摘掉（`Tx.move` 就是这么做的）；这里假定它不在 list 里。
 * 并发同键且按 `(ord, id)` 有序、并且插入槽两侧有严格间隔时，绝不重写邻居。
 */
export function insertAtWithReport(list: Block[], block: Block, index: number): OrdChange[] {
  const at = Math.max(0, Math.min(index, list.length))
  const rewritten = needsNormalizeForSlot(list, at) ? normalizeListChanges(list) : []
  const prev = at > 0 ? (list[at - 1]?.ord ?? null) : null
  const next = at < list.length ? (list[at]?.ord ?? null) : null
  block.ord = ordBetween(prev, next)
  list.splice(at, 0, block)
  return rewritten
}

/**
 * 在 `list` 的 `index` 处插入一块：只给新块一个 ord，邻居的 ord 不动。
 */
export function insertAt(list: Block[], block: Block, index: number): void {
  insertAtWithReport(list, block, index)
}

/** 一次插入多块（粘贴／合并子树）：一批 key 一次分配，键更短、顺序稳定 */
export function insertManyAt(list: Block[], blocks: readonly Block[], index: number): void {
  if (blocks.length === 0) return
  const at = Math.max(0, Math.min(index, list.length))
  if (needsNormalizeForSlot(list, at)) normalizeList(list)
  const prev = at > 0 ? (list[at - 1]?.ord ?? null) : null
  const next = at < list.length ? (list[at]?.ord ?? null) : null
  const keys = ordsBetween(prev, next, blocks.length)
  for (let i = 0; i < blocks.length; i++) blocks[i]!.ord = keys[i]!
  list.splice(at, 0, ...blocks)
}

/** 从一层摘掉一块；返回被摘的块（越界返回 undefined） */
export function removeAt(list: Block[], index: number): Block | undefined {
  if (index < 0 || index >= list.length) return undefined
  return list.splice(index, 1)[0]
}

/** 同一层内移动：先摘再按最终下标插入，只改被移块的 ord */
export function moveWithin(list: Block[], block: Block, index: number): void {
  const current = list.indexOf(block)
  if (current >= 0) list.splice(current, 1)
  insertAt(list, block, index)
}
