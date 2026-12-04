/**
 * **块的结构序**（纯函数，零依赖）：父先于子，兄弟按 id。
 *
 * ## 为什么需要它
 *
 * 首同步／快照要把整库拆成多个包发。收端造一块要求父先到（`applyOps` 的 `placeAt`
 * 找不到父会抛错），所以**跨包也必须父先于子**。按 id 序发不行：先建块、后建页、
 * 再把块搬进页里之后，子块 id 可能小于父块。
 *
 * ## 口径
 *
 * - `parent` 指向一个**不存在的块**（被清除）⇒ 当顶层，与 `rowsToWorkspace` 的装载
 *   口径一致；
 * - 环（A 的父是 B、B 的父是 A，AZ10 的失败形态）⇒ 按 id 当顶层补在末尾，
 *   每棵子树内部仍父先于子；
 * - 输入只需要 `(id, parent)`，不读块内容。
 *
 * 主进程执行「读 id/parent」的具名查询、调用本函数——结构判定只有这一份。
 */

export interface BlockParentRow {
  id: string
  parent: string | null
}

/** 全库的父先于子顺序（每个 id 恰好出现一次） */
export function orderBlockIds(rows: readonly BlockParentRow[]): string[] {
  const known = new Set(rows.map((r) => r.id))
  const children = new Map<string | null, string[]>()
  for (const r of rows) {
    const parent = r.parent !== null && known.has(r.parent) ? r.parent : null
    const list = children.get(parent)
    if (list) list.push(r.id)
    else children.set(parent, [r.id])
  }
  for (const list of children.values()) list.sort()

  const out: string[] = []
  const seen = new Set<string>()
  const stack: string[] = []
  const pushChildren = (id: string): void => {
    const kids = children.get(id)
    if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!)
  }

  for (const root of [...(children.get(null) ?? [])].reverse()) stack.push(root)
  while (stack.length > 0) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
    pushChildren(id)
  }

  // 环／不在任何根下的块：按 id 当顶层，子树内部仍父先于子
  const rest = rows.map((r) => r.id).sort()
  for (const id of rest) {
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
    pushChildren(id)
    while (stack.length > 0) {
      const next = stack.pop()!
      if (seen.has(next)) continue
      seen.add(next)
      out.push(next)
      pushChildren(next)
    }
  }
  return out
}

/** 结构序里一个顶层 root 的区间（`start`/`end` 是 ids 下标，含两端） */
export interface SyncRootRange {
  id: string
  start: number
  end: number
}

/**
 * **结构序里每个顶层 root 的区间**（快照按 root 分页用）。
 *
 * 判据与 `orderBlockIds` 同一条：`parent === null`，或父不在本序里（孤儿按顶层）。
 * root 的子树在 DFS 序里连续，所以区间是连续的。
 */
export function rootsOfOrder(
  ids: readonly string[],
  parentOf: (id: string) => string | null,
): SyncRootRange[] {
  const present = new Set(ids)
  const out: SyncRootRange[] = []
  let cur: SyncRootRange | null = null
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!
    const p = parentOf(id)
    if (p === null || !present.has(p)) {
      cur = { id, start: i, end: i }
      out.push(cur)
    } else if (cur) {
      cur.end = i
    }
  }
  return out
}
