/**
 * 阅读面共用的「读到哪」报告器：只认一列可见 mark 与滚动宿主，不认页／节。
 *
 * 两件事必须只有一份答案：
 *   ① 程序化滚动（`goTo`／恢复位置）之后的安静期不算「用户读到这里」；
 *   ② 高频 scroll 用 rAF 合并，一次帧只算一次位置。
 *
 * PDF 给的是页槽，EPUB 给的是节 iframe；位置公式相同，去处（`onProgress` 订阅者）
 * 由各适配器自己注入——这里不替它们决定往哪写。
 */
import type { ReadingProgress } from '../../core/storage/prefs.ts'

export interface ProgressReporterDeps {
  host: HTMLElement
  count: () => number
  markAt: (index: number) => HTMLElement | undefined
  pages: () => number
  emit: (p: ReadingProgress) => void
}
export class ProgressReporter {
  private readonly deps: ProgressReporterDeps
  private suspended = 0
  private timer = 0
  private raf = 0

  constructor(deps: ProgressReporterDeps) {
    this.deps = deps
    deps.host.addEventListener('scroll', this.onScroll, { passive: true })
  }
  /** 程序化滚动前后调用；重复调用只延长同一个安静期 */
  suspend(ms = 320): void {
    this.suspended++
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => {
      this.suspended = 0
    }, ms)
  }

  destroy(): void {
    if (this.raf !== 0) cancelAnimationFrame(this.raf)
    window.clearTimeout(this.timer)
    this.deps.host.removeEventListener('scroll', this.onScroll)
  }

  private onScroll = (): void => {
    if (this.suspended > 0 || this.raf !== 0) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      this.report()
    })
  }

  private report(): void {
    const { host, count, markAt, pages, emit } = this.deps
    const n = count()
    if (n === 0) return
    const top = host.getBoundingClientRect().top + 4
    let idx = n - 1
    for (let i = 0; i < n; i++) {
      if ((markAt(i)?.getBoundingClientRect().bottom ?? 0) > top) {
        idx = i
        break
      }
    }
    const r = markAt(idx)?.getBoundingClientRect()
    const frac = r && r.height > 0 ? Math.min(1, Math.max(0, (top - r.top) / r.height)) : 0
    emit({ page: idx + 1, frac, pages: pages() })
  }
}
