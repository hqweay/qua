/**
 * **镜像折叠视图态的宿主隔离键**：同一个库、同一份外层折叠表里，每个镜像宿主
 * 自己一份岛内折叠快照（含目标子树），首次没有记录才继承源折叠表对应子树的位。
 *
 * 为什么不直接把岛内折叠写进源块 id：镜像与源同屏时两张表会互相覆盖，且折叠是
 * 视图态、绝不能写进源块内容/属性。键带 `\u0000mirror\u0000` 前缀，外加宿主 id 与
 * `\u0000` 分隔，源块 id 不会与它撞串；同表保存另一宿主不会清掉这一宿主的位。
 */
import type { Block, FoldState } from '../model/model.ts'
import { walkForest } from '../model/walk.ts'

export const MIRROR_FOLD_PREFIX = '\u0000mirror\u0000'

/** 单个宿主在折叠表里的前缀（以 \u0000 结尾，防宿主 id 前缀误配） */
export function mirrorFoldPrefix(hostId: string): string {
  return `${MIRROR_FOLD_PREFIX}${hostId}\u0000`
}

/** 该宿主有独立快照的标记位（空快照也要能区分「已独立展开完」与「首次还没继承」） */
export function mirrorFoldMarker(hostId: string): string {
  return `${mirrorFoldPrefix(hostId)}*`
}

export function isMirrorFoldKey(key: string): boolean {
  return key.startsWith(MIRROR_FOLD_PREFIX)
}

/** 目标子树内所有存活块 id（首次继承只拷这些位；删除子树不继承） */
export function mirrorSubtreeIds(target: Block): ReadonlySet<string> {
  const ids = new Set<string>()
  walkForest([target], (b) => {
    ids.add(b.id)
  })
  return ids
}

/** 读某宿主的独立镜像折叠快照；`undefined` ＝ 还没独立记录过（该继承源折叠位） */
export function readMirrorFolded(folded: FoldState | undefined, hostId: string): FoldState | undefined {
  const table = folded ?? {}
  const prefix = mirrorFoldPrefix(hostId)
  if (table[mirrorFoldMarker(hostId)] !== true) return undefined
  const out: FoldState = {}
  for (const [k, v] of Object.entries(table)) {
    if (v === true && k.startsWith(prefix) && k !== mirrorFoldMarker(hostId)) {
      out[k.slice(prefix.length)] = true
    }
  }
  return out
}

/** 源折叠表里属于目标子树、且不是任何镜像宿主快照的位 */
export function sourceFoldedForMirror(
  folded: FoldState | undefined,
  subtree: ReadonlySet<string>,
): FoldState {
  const out: FoldState = {}
  for (const [id, v] of Object.entries(folded ?? {})) {
    if (v === true && !isMirrorFoldKey(id) && subtree.has(id)) out[id] = true
  }
  return out
}

/**
 * 首次继承源内部子项、但镜像根默认收起；已有该宿主的独立快照则原样用独立快照。
 * 默认收起只在「尚无自身记录」这一刻写进初始视图态，之后靠快照标记保持用户折展。
 */
export function inheritedMirrorFolded(
  folded: FoldState | undefined,
  hostId: string,
  subtree: ReadonlySet<string>,
  rootId?: string,
): FoldState {
  const own = readMirrorFolded(folded, hostId)
  if (own !== undefined) return own
  const out = sourceFoldedForMirror(folded, subtree)
  if (rootId !== undefined) out[rootId] = true
  return out
}

/** 把某宿主的独立镜像快照写回外层折叠表（返回新表；不动其他宿主与源的表位） */
export function withMirrorFolded(
  folded: FoldState | undefined,
  hostId: string,
  own: FoldState,
): FoldState {
  const prefix = mirrorFoldPrefix(hostId)
  const next: FoldState = { ...(folded ?? {}) }
  for (const k of Object.keys(next)) if (k.startsWith(prefix)) delete next[k]
  next[mirrorFoldMarker(hostId)] = true
  for (const [id, v] of Object.entries(own)) if (v === true) next[prefix + id] = true
  return next
}

export function sameFoldState(a: FoldState | undefined, b: FoldState | undefined): boolean {
  const ak = Object.keys(a ?? {})
  return ak.length === Object.keys(b ?? {}).length && ak.every((k) => b?.[k] === true)
}
