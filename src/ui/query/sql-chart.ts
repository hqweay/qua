/** 把查询结果画成图：引擎按需加载，盒子宽度变了跟着变，点图形打开那一块。 */
import { chartOptionOf, type ChartOption } from '../../core/query/sql-chart.ts'
import type { SqlCell } from '../../core/query/sql.ts'
import type { SqlRows } from './sql-result.ts'

export interface SqlChart {
  readonly el: HTMLElement
  paint(reply: SqlRows, option: ChartOption): void
  dispose(): void
}

export function createSqlChart(on: { open?: (blockId: string) => void; failed: () => void }): SqlChart {
  const el = document.createElement('div')
  el.className = 'blk-sql-chart'
  let engine: ReturnType<(typeof import('./sql-chart-engine.ts'))['mountEngine']> | null = null
  let ids: SqlCell[] = []
  let disposed = false
  /** 引擎还在路上时又来了新结果：只画最后一份 */
  let next: (() => void) | null = null

  /** 画的时候盒子多宽。观察器一挂上就会先叫一次，那次没变宽，重画会把入场动画截掉 */
  let drawnWidth = 0
  const watcher = new ResizeObserver(() => {
    const width = el.clientWidth
    if (width === 0 || width === drawnWidth) return
    drawnWidth = width
    engine?.resize()
  })

  const load = async (): Promise<void> => {
    const { mountEngine } = await import('./sql-chart-engine.ts')
    if (disposed) return
    engine = mountEngine(el)
    drawnWidth = el.clientWidth
    engine.on('click', (e) => {
      const id = ids[e.dataIndex]
      if (typeof id === 'string') on.open?.(id)
    })
    watcher.observe(el)
    next?.()
  }

  return {
    el,
    paint(reply, option) {
      const first = next === null
      next = () => {
        const full = chartOptionOf(option, reply, {
          font: getComputedStyle(el).fontFamily,
          // 只认系统的「减少动态效果」：动效档位里的「克制」是默认档，意思是快，不是不动
          still: matchMedia('(prefers-reduced-motion: reduce)').matches,
        })
        ids = on.open ? full.ids : []
        el.toggleAttribute('data-open', ids.length > 0)
        engine?.setOption(full.option, { notMerge: true })
      }
      if (engine) next()
      else if (first)
        load().catch((e: unknown) => {
          console.warn('[sql] chart engine failed', e)
          if (!disposed) on.failed()
        })
    },
    dispose() {
      disposed = true
      watcher.disconnect()
      engine?.dispose()
      el.remove()
    },
  }
}
