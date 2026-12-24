/**
 * 块选区盖住哪些行（纯函数）。
 *
 * 选中一块就是选中它和它下面看得见的全部子块：删除、复制、拖动本来就带着子树走，
 * 只染父行会让人以为子块不受影响。装载根（页、天）除外——对它的操作不带子树，
 * 点一下标题也不该等于选中整页。
 */
import type { VisibleRow } from '../../core/model/tree.ts'
import { rowSelectable } from './row-hit.ts'

const pickable = (r: VisibleRow): boolean => !r.hidden && rowSelectable(r.block)

/** 补齐子树，按屏上顺序返回；不在屏上的 id 原样留在最后，由收窄那一步处理 */
export function coverSubtrees(rows: readonly VisibleRow[], ids: readonly string[]): string[] {
  const picked = new Set(ids)
  const out: string[] = []
  let under: number | null = null
  for (const r of rows) {
    if (under !== null && r.depth <= under) under = null
    const own = picked.delete(r.block.id)
    if (own || (under !== null && pickable(r))) out.push(r.block.id)
    if (own && under === null && r.depth > 0) under = r.depth
  }
  for (const id of ids) if (picked.has(id)) out.push(id)
  return out
}

/** 从第 a 行选到第 b 行，补齐子树后到哪一行为止（不含） */
function coverEnd(rows: readonly VisibleRow[], a: number, b: number): number {
  let end = Math.max(a, b) + 1
  for (let i = Math.min(a, b); i < end; i++) {
    const { depth } = rows[i]!
    if (depth === 0) continue
    while (end < rows.length && rows[end]!.depth > depth) end++
  }
  return end
}

/**
 * `⇧↑/⇧↓` 让活动端走一格：走到选区真的变了为止。活动端停在一棵已经整棵选中的子树里时，
 * 挪一行选区不会变，按了没反应。到头返回 null。
 */
export function stepHead(rows: readonly VisibleRow[], anchor: number, head: number, dir: -1 | 1): number | null {
  const lo = Math.min(anchor, head)
  const end = coverEnd(rows, anchor, head)
  for (let i = head + dir; i >= 0 && i < rows.length; i += dir) {
    if (!pickable(rows[i]!)) continue
    if (Math.min(anchor, i) !== lo || coverEnd(rows, anchor, i) !== end) return i
  }
  return null
}
