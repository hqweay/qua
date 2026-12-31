/**
 * 目录卡行的**面内过滤与显示排序**——纯逻辑，零 DOM。
 *
 * 为什么单独成模块：过滤词与排序键是**视图状态**（住在组件实例里，切面清空），
 * 但「怎么按名字筛、怎么按名/时间排」是判据，判据要能脱离 DOM 单测。
 *
 * 边界：
 *   · 过滤只按**地址**（全部别名，`matchedNameOf`）＋ 无地址时的块名（`blockLabel`），
 *     不搜正文——那是 ⌘O 的活，不是目录卡的。只认主名等于把地址当成显示名：
 *     副别名写得进去、却永远搜不到，它就不是地址了；
 *   · 排序按「**一级段**」切分后只排段首：`depth===0` 起一段，其后的 depth>0 行是它的
 *     子树、整段跟随段首搬移。归属树里深度是唯一结构信息，打乱它等于画一棵假树；
 *     排在根之间则不改任何父子关系。平铺面（属性／自动化）每行 depth=0，各自成段，
 *     自然就是全排——一个算法覆盖两种面，调用点不分叉。
 *
 * 行对象**原样穿过**（返回同一批 row 引用，只是子集／重排）：归属树里一个块
 * 因多父出现多次、各自 depth 不同，按 id 重建会把它塌成一行——这里不重建。
 */
import type { Block } from '../model/model.ts'
import type { FindBlock } from '../relations/ref.ts'
import { blockLabel } from '../relations/ref.ts'
import { matchedNameOf } from '../search/match-source.ts'
import { nameTermsMatch } from '../search/pinyin-match.ts'

/** 目录行的最小形状；`BelongsRow` 结构性满足，不必在这里依赖 hierarchy。 */
export interface DirectoryRowLike {
  block: Block
  depth: number
}

/** A bounded DOM batch plus the full filtered total used by the directory counter. */
export interface DirectoryPage<T> {
  rows: readonly T[]
  shown: number
  total: number
  hasMore: boolean
}

export function directoryPage<T>(rows: readonly T[], requested: number): DirectoryPage<T> {
  const shown = Math.min(rows.length, Math.max(0, Math.trunc(requested)))
  return { rows: rows.slice(0, shown), shown, total: rows.length, hasMore: shown < rows.length }
}

export function directoryPageBudget(requested: number, total: number, pageSize: number): number {
  const minimum = Math.max(1, Math.trunc(pageSize))
  const budget = Math.max(minimum, Math.trunc(requested))
  return Math.min(budget, Math.max(minimum, Math.trunc(total)))
}

export function directoryRowsByKey<T extends DirectoryRowLike & { parentId?: string }>(rows: readonly T[]): Map<string, T> {
  const occurrences = new Map<string, number>()
  const keyed = new Map<string, T>()
  for (const row of rows) {
    const edge = JSON.stringify([row.block.id, row.parentId])
    const n = occurrences.get(edge) ?? 0
    occurrences.set(edge, n + 1)
    keyed.set(edge + n, row)
  }
  return keyed
}

/** 显示排序键。`default`＝索引先序，不改。 */
export type DirectorySort = 'default' | 'name' | 'time'

/**
 * 按地址过滤当前面的行；空白词放行全部（不是「一个都不匹配」）。
 *
 * 命中判据与所有「按名字找块」的面同一份（`matchedNameOf`）：多词 AND 只在
 * **同一个名字**里全含（不跨别名凑词）、NFKC＋大小写折叠、命中可以落在全名
 * 的路径段上。无地址的块退回块名（`blockLabel`，有脸的块读它那张脸）——
 * 它们没有地址可丢，呈现名就是仅有的名字。
 */
export function filterDirectoryRows<T extends DirectoryRowLike>(
  rows: readonly T[],
  query: string,
  find?: FindBlock,
): T[] {
  if (query.trim() === '') return rows.slice()
  return rows.filter(
    (row) => matchedNameOf(row.block, query) !== null || nameTermsMatch(blockLabel(row.block, find), query),
  )
}

/** 一个段：段首（一级根）＋跟随它的子树行。段首为 null 是过滤后剩下的孤儿行。 */
interface RowSegment<T> {
  head: T | null
  rows: T[]
}

/** 按 `depth===0` 切段；开头的孤儿行（父被过滤掉）单独成段、留在原位。 */
function segmentRows<T extends DirectoryRowLike>(rows: readonly T[]): RowSegment<T>[] {
  const segments: RowSegment<T>[] = []
  let current: RowSegment<T> | null = null
  for (const row of rows) {
    if (row.depth === 0) {
      current = { head: row, rows: [row] }
      segments.push(current)
    } else if (current) {
      current.rows.push(row)
    } else {
      // 树开头的孤儿行：父亲已被过滤掉。合成一段留在最前，不参与排序（无根可比）。
      if (!segments.length || segments[0]!.head !== null) {
        current = { head: null, rows: [row] }
        segments.unshift(current)
      } else {
        segments[0]!.rows.push(row)
      }
    }
  }
  return segments
}

/**
 * 一级排序：切段后按段首的名字／时间排段，段内行不动。
 * 按名用 `blockLabel`、按时间用 `created`；同值时按 id 兜底，次序稳定。
 * `default` 原样返回，不改先序。
 */
export function sortDirectoryRows<T extends DirectoryRowLike>(
  rows: readonly T[],
  sort: DirectorySort,
  find?: FindBlock,
): T[] {
  if (sort === 'default') return rows.slice()
  const segments = segmentRows(rows)
  const sortable = segments.filter((s): s is RowSegment<T> & { head: T } => s.head !== null)
  sortable.sort((a, b) => {
    const cmp =
      sort === 'time'
        ? a.head.block.created - b.head.block.created
        : blockLabel(a.head.block, find).localeCompare(blockLabel(b.head.block, find))
    return cmp !== 0 ? cmp : a.head.block.id.localeCompare(b.head.block.id)
  })
  const orphans = segments.filter((s) => s.head === null)
  return [...orphans, ...sortable].flatMap((s) => s.rows)
}
