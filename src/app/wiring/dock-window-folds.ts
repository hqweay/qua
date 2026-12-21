/**
 * 侧槽块窗口卡的**按摆放折叠表**端口：把 `DockPrefs.windowFolds` 接到 `DockWindows`。
 *
 * 摆放身份 = `cardInstanceId(side, tabId, blockId)`：同一块在左右槽/同侧不同页签
 * 各是一份摆放，读/写只碰自己那一格，不经过正文编辑器，也不广播给别的摆放。
 */
import {
  activeDockTab,
  applyFoldDeltaToSnapshot,
  cardInstanceId,
  cloneFoldSnapshot,
  hasFoldDelta,
  type DockWindowFoldPort,
  type FoldSnapshot,
} from '../../core/index.ts'
import type { Prefs } from '../../core/infra/workspace.ts'

const emptySnapshot = (): FoldSnapshot => ({ folded: {}, bodyFolded: {} })

export function createDockWindowFolds(
  side: 'left' | 'right',
  prefs: () => Prefs,
  scheduleSave: () => void,
): DockWindowFoldPort {
  const keyOf = (tabId: string | undefined, blockId: string): string =>
    cardInstanceId(side, tabId ?? activeDockTab(prefs().dock[side]).id, blockId)

  return {
    read(tabId, blockId) {
      const saved = prefs().dock.windowFolds[keyOf(tabId, blockId)]
      return saved ? cloneFoldSnapshot(saved) : emptySnapshot()
    },
    commit(tabId, blockId, delta) {
      if (!hasFoldDelta(delta)) return
      const dock = prefs().dock
      const key = keyOf(tabId, blockId)
      const next = applyFoldDeltaToSnapshot(dock.windowFolds[key] ?? emptySnapshot(), delta)
      if (Object.keys(next.folded).length === 0 && Object.keys(next.bodyFolded).length === 0) {
        delete dock.windowFolds[key]
      } else {
        dock.windowFolds[key] = next
      }
      scheduleSave()
    },
  }
}
