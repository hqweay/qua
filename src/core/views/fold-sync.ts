/**
 * **折叠表的跨视图同步原语**：正文与侧槽窗口卡看同一块时，折叠态按块 id 对齐。
 *
 * 每台编辑器仍持自己的 `Doc.folded` / `Doc.bodyFolded`（行缓存按文档身份换代），
 * 这里只算两份快照之间「改了哪几位」并把差量落进目标文档。
 * 只同步用户改动的位，不整份覆盖：窗口卡的上下文展开是装载期的投影
 * （`unfoldForContext`），它不能被写回正文，也不能在另一张卡重装时吞掉正文的折叠。
 */
import type { Doc, FoldState } from '../model/model.ts'

export interface FoldSnapshot {
  folded: FoldState
  bodyFolded: FoldState
}

/** 只记真的变了的位：`true` ＝ 收起，`false` ＝ 展开（从表里删掉） */
export interface FoldDelta {
  folded: Record<string, boolean>
  bodyFolded: Record<string, boolean>
}

/** 视图与同步器之间的窄接口（实现住装配层；渲染层只认这几个方法） */
export interface FoldSyncPort {
  /** 读正文此刻的折叠快照（返回拷贝，调用方可安全投影/改写） */
  read(): FoldSnapshot
  /** 窗口卡用户改了折叠：只提交差量，由同步器落到正文并广播给其他窗口 */
  commit(delta: FoldDelta): void
  /** 正文或别的窗口改了折叠：订阅差量 */
  subscribe(listener: (delta: FoldDelta) => void): () => void
}

export function foldSnapshotOf(doc: Pick<Doc, 'folded' | 'bodyFolded'>): FoldSnapshot {
  return { folded: doc.folded ?? {}, bodyFolded: doc.bodyFolded ?? {} }
}

export function cloneFoldSnapshot(snapshot: FoldSnapshot): FoldSnapshot {
  return { folded: { ...snapshot.folded }, bodyFolded: { ...snapshot.bodyFolded } }
}

export function diffFoldSnapshots(prev: FoldSnapshot, next: FoldSnapshot): FoldDelta {
  const diffTable = (a: FoldState, b: FoldState): Record<string, boolean> => {
    const out: Record<string, boolean> = {}
    const ids = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const id of ids) {
      const before = a[id] === true
      const after = b[id] === true
      if (before !== after) out[id] = after
    }
    return out
  }
  return {
    folded: diffTable(prev.folded, next.folded),
    bodyFolded: diffTable(prev.bodyFolded, next.bodyFolded),
  }
}

export function hasFoldDelta(delta: FoldDelta): boolean {
  return Object.keys(delta.folded).length > 0 || Object.keys(delta.bodyFolded).length > 0
}

function applyTable(table: FoldState | undefined, changes: Record<string, boolean>): FoldState | undefined {
  let next = table
  for (const [id, value] of Object.entries(changes)) {
    const current = (next ?? {})[id] === true
    if (current === value) continue
    if (next === table) next = { ...(table ?? {}) }
    const target = next ?? {}
    if (value) target[id] = true
    else delete target[id]
    next = target
  }
  return next
}

/**
 * 把差量落进目标文档；只改真的变了的位，表按新对象换代（渲染缓存按身份对账）。
 * 显式收起聚焦根时清掉 `focusRootOpen`：与 `writeFold` 同一个「以这次为准」口径。
 */
export function applyFoldDeltaToDoc(doc: Doc, delta: FoldDelta): boolean {
  const folded = applyTable(doc.folded, delta.folded)
  const bodyFolded = applyTable(doc.bodyFolded, delta.bodyFolded)
  const foldedChanged = folded !== doc.folded
  const bodyChanged = bodyFolded !== doc.bodyFolded
  if (!foldedChanged && !bodyChanged) return false
  if (foldedChanged) {
    doc.folded = folded
    for (const [id, value] of Object.entries(delta.folded)) {
      if (value && doc.focusRootId === id) delete doc.focusRootOpen
    }
  }
  if (bodyChanged) {
    doc.bodyFolded = bodyFolded
    for (const [id, value] of Object.entries(delta.bodyFolded)) {
      if (value && doc.focusRootId === id) delete doc.focusRootOpen
    }
  }
  return true
}
