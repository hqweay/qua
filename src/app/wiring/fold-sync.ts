/**
 * **正文与侧槽窗口卡的折叠同步**：正文编辑器是唯一真相，窗口卡只镜像差量。
 *
 * 正文仍是 `mainEd.doc.folded` / `bodyFolded` 的持有者（持久化与 tab 拷贝都读它）；
 * 窗口卡不另存一份共享表，只在自己的 `Doc` 上应用同一批「哪一位翻了」的变化。
 * 这样上下文展开的临时投影仍归窗口卡自己，不会被写回正文，也不会被别的卡重放。
 */
import {
  cloneFoldSnapshot,
  diffFoldSnapshots,
  foldSnapshotOf,
  hasFoldDelta,
  type FoldDelta,
  type FoldSnapshot,
  type FoldSyncPort,
} from '../../core/index.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'

export interface FoldSync extends FoldSyncPort {
  /** 正文自己改了折叠表（或换页/切 tab 换了 doc）后调用：把差量推给所有窗口卡 */
  notifyFromMain(): void
}

export function createFoldSync(getMainEd: () => BlockEditor | undefined): FoldSync {
  const listeners = new Set<(delta: FoldDelta) => void>()
  /** 上一次对过帐的正文快照（没有窗口读时才为空；第一次读/改从正文现取） */
  let last: FoldSnapshot | null = null

  const current = (): FoldSnapshot | null => {
    const ed = getMainEd()
    return ed ? cloneFoldSnapshot(foldSnapshotOf(ed.doc)) : null
  }

  const broadcast = (delta: FoldDelta): void => {
    if (!hasFoldDelta(delta)) return
    for (const listener of [...listeners]) listener(delta)
  }

  const notifyFromMain = (): void => {
    const next = current()
    if (!next) return
    const prev = last
    last = next
    if (prev) broadcast(diffFoldSnapshots(prev, next))
  }

  return {
    read() {
      const snapshot = current() ?? { folded: {}, bodyFolded: {} }
      last = cloneFoldSnapshot(snapshot)
      return snapshot
    },
    commit(delta) {
      if (!hasFoldDelta(delta)) return
      const ed = getMainEd()
      if (!ed) return
      const before = cloneFoldSnapshot(foldSnapshotOf(ed.doc))
      if (!ed.applyExternalFoldDelta(delta)) return
      const after = cloneFoldSnapshot(foldSnapshotOf(ed.doc))
      last = after
      broadcast(diffFoldSnapshots(before, after))
      // 走正文自己的变更出口：同步落盘（设备键）与刷新，不另造第二条通知路径
      ed.emitChange('view')
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    notifyFromMain,
  }
}
