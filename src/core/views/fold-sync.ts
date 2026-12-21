/**
 * **折叠表的跨视图同步原语**：快照、差量、把差量落进目标文档/表。
 *
 * 正文与其它表面（反链等）的共享折叠桥走 `FoldSyncPort`（实现住装配层）；
 * 侧槽块窗口卡**不接它**——每份摆放（side + tab + block）各自持一份折叠表
 * （`DockWindowFoldPort`），互不共享、也不回写正文。上下文展开是装载期的投影
 * （`unfoldForContext`），投影只活在这张卡的 Doc 上，用户真正翻的位以差量形式
 * 落回这一摆放自己的持久化表。
 */
import type { Doc, FoldState } from '../model/model.ts'
import { foldStateOf, isBodyFolded } from '../model/tree.ts'

export interface FoldSnapshot {
  folded: FoldState
  bodyFolded: FoldState
}

/** 只记真的变了的位：`true` ＝ 收起，`false` ＝ 展开（从表里删掉） */
export interface FoldDelta {
  folded: Record<string, boolean>
  bodyFolded: Record<string, boolean>
}

/** 视图与同步器之间的窄接口（实现住装配层；侧槽窗口卡不接这个口） */
export interface FoldSyncPort {
  /** 读正文此刻的折叠快照（返回拷贝，调用方可安全投影/改写） */
  read(): FoldSnapshot
  /** 提交折叠差量，由同步器落到正文并广播给其他订阅视图 */
  commit(delta: FoldDelta): void
  /** 正文或别的订阅视图改了折叠：订阅差量 */
  subscribe(listener: (delta: FoldDelta) => void): () => void
}

/**
 * 侧槽窗口卡与装配层之间的窄接口：按摆放（tab + block；侧别由装配层闭包带上）
 * 读/写该摆放自己的折叠表，不碰正文，也不广播给别的摆放。
 */
export interface DockWindowFoldPort {
  /** 读这一摆放当前的折叠快照（返回拷贝，调用方可安全投影/改写） */
  read(tabId: string | undefined, blockId: string): FoldSnapshot
  /** 用户在这张窗口卡里改了折叠：只提交差量，由装配层落到该摆放自己的表 */
  commit(tabId: string | undefined, blockId: string, delta: FoldDelta): void
}

export function foldSnapshotOf(doc: Pick<Doc, 'folded' | 'bodyFolded'>): FoldSnapshot {
  return { folded: doc.folded ?? {}, bodyFolded: doc.bodyFolded ?? {} }
}

export function cloneFoldSnapshot(snapshot: FoldSnapshot): FoldSnapshot {
  return { folded: { ...snapshot.folded }, bodyFolded: { ...snapshot.bodyFolded } }
}

/**
 * 一份文档**当前生效**的折叠快照（拷贝）：保留全部 id（含隐藏后代），
 * 但剔除聚焦根的强制展开（`focusExempt`）与只收身体的同一条豁免——
 * 新增侧栏摆放从来源编辑器复制时用这一份，根强制展开与快照里的显式展开
 * 才不会被正文的原始表覆盖。
 */
export function effectiveFoldSnapshotOf(doc: Doc): FoldSnapshot {
  const folded: FoldState = {}
  for (const [id, value] of Object.entries(foldStateOf(doc))) if (value === true) folded[id] = true
  const bodyFolded: FoldState = {}
  for (const [id, value] of Object.entries(doc.bodyFolded ?? {})) {
    if (value === true && isBodyFolded(doc, id)) bodyFolded[id] = true
  }
  return { folded, bodyFolded }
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

/** 把差量落进一份快照表（换新表对象，未涉及的键保留）；没有变化时仍返回拷贝 */
export function applyFoldDeltaToSnapshot(snapshot: FoldSnapshot, delta: FoldDelta): FoldSnapshot {
  return {
    folded: applyTable(snapshot.folded, delta.folded) ?? {},
    bodyFolded: applyTable(snapshot.bodyFolded, delta.bodyFolded) ?? {},
  }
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
