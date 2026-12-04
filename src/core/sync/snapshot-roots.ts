/**
 * **一批 op 碰到的顶层 root**（快照增量的写路径判据；纯函数，零 I/O）。
 *
 * 判据：一个改动只该让**它所在的顶层子树**的页失效。root 是结构序里
 * `parent === null`（或父已不存在，按顶层处理）的那一块。
 *
 * 新块必须在**批内**解析：一笔「建子树」里子块的父可能也是新建的，模型里还没有它。
 * 硬删/purge 的块在模型里已经没了——调用方要用**前态** lookup 调它；
 * 拿不到旧 root 时返回 `all`，让下一份快照全量重建（宁可多算，不可拼旧页）。
 */
import type { Block } from '../model/model.ts'
import type { Op } from '../kb/types.ts'

/** 只读的块与父指针（`blocks.undoLookup()` 同形） */
export interface SnapshotRootLookup {
  get(id: string): Block | undefined
  parentOf(id: string): string | null
}

/** 一个 id 的顶层 root；块不在模型里 ⇒ `null` */
function rootOfModel(id: string, lookup: SnapshotRootLookup): string | null {
  let cur = id
  for (let i = 0; i < 64; i++) {
    if (!lookup.get(cur)) return null
    const p = lookup.parentOf(cur)
    if (p === null) return cur
    cur = p
  }
  return null
}

/**
 * **按 op 批算 root**。`lookup` 应是 **applyOps 之前**的前态（purge 的旧 root 只有
 * 前态才知道）；普通编辑/新块用当前或前态都能算对（新块由 `parent` 映射兜住）。
 */
export function snapshotRootsOfOps(
  ops: readonly Op[],
  lookup: SnapshotRootLookup,
): { roots: string[]; all: boolean } {
  const newParent = new Map<string, string | null>()
  for (const op of ops) {
    if (op.e === 'block' && op.op === 'upsert' && op.value.parent !== undefined) newParent.set(op.id, op.value.parent)
  }
  const memo = new Map<string, string | null>()
  const rootOf = (id: string): string | null => {
    const hit = memo.get(id)
    if (hit !== undefined) return hit
    let r: string | null
    if (newParent.has(id)) {
      const p = newParent.get(id)!
      r = p === null ? id : rootOf(p)
    } else {
      r = rootOfModel(id, lookup)
    }
    memo.set(id, r)
    return r
  }
  const roots = new Set<string>()
  let all = false
  for (const op of ops) {
    const r = rootOf(op.e === 'block' ? op.id : op.block)
    if (r === null) all = true
    else roots.add(r)
  }
  return { roots: [...roots], all }
}

/** **按 id 批算 root**（purge 前调：这些 id 还在模型里） */
export function snapshotRootsOfIds(
  ids: readonly string[],
  lookup: SnapshotRootLookup,
): { roots: string[]; all: boolean } {
  const roots = new Set<string>()
  let all = false
  for (const id of ids) {
    const r = rootOfModel(id, lookup)
    if (r === null) all = true
    else roots.add(r)
  }
  return { roots: [...roots], all }
}
