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

/** 这一层是否已经是「每个都有 ord，且严格递增」 */
export function listHasOrder(list: readonly Block[]): boolean {
  let prev: string | undefined
  for (const b of list) {
    if (typeof b.ord !== 'string' || b.ord.length === 0) return false
    if (prev !== undefined && !(prev < b.ord)) return false
    prev = b.ord
  }
  return true
}

/**
 * 把一层重新铺成有序 ord（只在缺失／乱序时动手）。
 *
 * 这是**装载／seed／夹具**的归一化，不是每次插入的路径：正常插入用 `insertAt`，
 * 只给新块一个 key，不动邻居。归一化重铺整层，所以不要放在热写路径上。
 */
export function normalizeList(list: Block[]): void {
  if (list.length === 0 || listHasOrder(list)) return
  const keys = ordsBetween(null, null, list.length)
  for (let i = 0; i < list.length; i++) list[i]!.ord = keys[i]!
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

/**
 * 在 `list` 的 `index` 处插入一块：只给新块一个 ord，邻居的 ord 不动。
 *
 * 调用方负责先把块从旧列表摘掉（`Tx.move` 就是这么做的）；这里假定它不在 list 里。
 * 若 list 里已有块缺 ord／乱序，先整层归一化（装载后的旧形状兜底）。
 */
export function insertAt(list: Block[], block: Block, index: number): void {
  if (!listHasOrder(list)) normalizeList(list)
  const at = Math.max(0, Math.min(index, list.length))
  const prev = at > 0 ? (list[at - 1]?.ord ?? null) : null
  const next = at < list.length ? (list[at]?.ord ?? null) : null
  block.ord = ordBetween(prev, next)
  list.splice(at, 0, block)
}

/** 一次插入多块（粘贴／合并子树）：一批 key 一次分配，键更短、顺序稳定 */
export function insertManyAt(list: Block[], blocks: readonly Block[], index: number): void {
  if (blocks.length === 0) return
  if (!listHasOrder(list)) normalizeList(list)
  const at = Math.max(0, Math.min(index, list.length))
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
