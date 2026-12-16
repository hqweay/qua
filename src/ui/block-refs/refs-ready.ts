import type { Block } from '../../core/index.ts'

/**
 * 反链候选的「齐了没有」只在这一处判：浮层先用工作集里那半截边集开面，
 * 装载完再重画一次，用户看到的就是「弹窗出来后界面刷一下」。
 *
 * 两个 hover 面（块链接预览的 Shift 反链镜、引用数徽标的反链浮层）共用这一条闸；
 * `owner()` 让每面各持一份代次，互不取消对方的在途装载。
 */
export interface RefsReadySource {
  settled: (id: string) => boolean
  /** 补装；同一 (宿主，来源) 的在途去重由装配层负责。`host` 可给不在库里的虚拟日记宿主 */
  ensure: (id: string, then: () => void, host?: Block) => void
}

export interface RefsReadyOwner {
  /**
   * 未齐时只走 `pending`，不画半截边集；齐了才走 `then`。
   * 换目标／关面之后迟到的回调作废，不认旧宿主。
   */
  whenReady: (id: string, then: () => void, pending?: () => void, host?: Block) => void
  invalidate: () => void
  dispose: () => void
}

export function createRefsReady(source: RefsReadySource): { owner: () => RefsReadyOwner } {
  return {
    owner() {
      let gen = 0
      let disposed = false
      return {
        whenReady(id, then, pending, host) {
          if (source.settled(id)) {
            then()
            return
          }
          pending?.()
          const g = ++gen
          source.ensure(id, () => {
            if (disposed || g !== gen) return
            then()
          }, host)
        },
        invalidate() {
          gen++
        },
        dispose() {
          disposed = true
          gen++
        },
      }
    },
  }
}
