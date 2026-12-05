/**
 * 目录卡行的**面内过滤与显示排序**——纯逻辑，零 DOM。
 *
 * 为什么单独成模块：过滤词与排序键是**视图状态**（住在组件实例里，切面清空），
 * 但「怎么按名字筛、怎么按名/时间排」是判据，判据要能脱离 DOM 单测。
 *
 * 两条边界（决策：目录卡封顶＋面内过滤＋平铺面排序）：
 *   · 过滤只按块名（`blockLabel`），不搜正文——那是 ⌘O 的活，不是目录卡的；
 *   · 排序只服务**平铺面**（属性／自动化）；归属树的深度是它承载的唯一结构信息，
 *     调用方不得把树行送进来排序（这里不重复校验，靠调用点纪律）。
 *
 * 行对象**原样穿过**（返回的是同一批 row 引用，只是子集／重排）：归属树里一个块
 * 因多父出现多次、各自 depth 不同，按 id 重建会把它塌成一行——这里不重建。
 */
import type { Block } from '../model/model.ts'
import type { FindBlock } from '../relations/ref.ts'
import { blockLabel } from '../relations/ref.ts'

/** 目录行的最小形状；`BelongsRow` 结构性满足，不必在这里依赖 hierarchy。 */
export interface DirectoryRowLike {
  block: Block
}

/** 平铺面的显示排序键。`default`＝索引先序，不改。 */
export type DirectorySort = 'default' | 'name' | 'time'

/** 按块名过滤当前面的行；空白词放行全部（不是「一个都不匹配」）。 */
export function filterDirectoryRows<T extends DirectoryRowLike>(
  rows: readonly T[],
  query: string,
  find?: FindBlock,
): T[] {
  const q = query.trim().toLocaleLowerCase()
  if (q === '') return rows.slice()
  return rows.filter((row) => blockLabel(row.block, find).toLocaleLowerCase().includes(q))
}

/**
 * 平铺面排序：按名用 `blockLabel`、按时间用 `created`；同值时按 id 兜底，
 * 保证次序稳定（同名块不会每次重画跳来跳去）。`default` 原样返回，不改先序。
 */
export function sortDirectoryRows<T extends DirectoryRowLike>(
  rows: readonly T[],
  sort: DirectorySort,
  find?: FindBlock,
): T[] {
  if (sort === 'default') return rows.slice()
  const out = rows.slice()
  out.sort((a, b) => {
    const cmp =
      sort === 'time'
        ? a.block.created - b.block.created
        : blockLabel(a.block, find).localeCompare(blockLabel(b.block, find))
    return cmp !== 0 ? cmp : a.block.id.localeCompare(b.block.id)
  })
  return out
}
