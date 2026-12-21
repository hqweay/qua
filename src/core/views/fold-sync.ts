/**
 * **折叠快照与差量原语**：每台编辑器仍持自己的 `Doc.folded` / `Doc.bodyFolded`
 * （行缓存按文档身份换代），这里只算两份快照之间「改了哪几位」并把差量落进目标表。
 *
 * 侧槽块窗口按**摆放**（side + tab + block）各自持一份折叠表，互不共享、也不回写正文；
 * 上下文展开是装载期的投影（`unfoldForContext`），投影只活在这张卡的 Doc 上，
 * 用户真正翻的位以差量形式落回这一摆放自己的持久化表。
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
