import { compileChartOption, type ChartConfig } from '../../core/query/sql-chart.ts'
import { t } from '../../core/infra/msg.ts'
import { createSqlChart, type SqlChart } from './sql-chart.ts'
import { paintSqlResult, type SqlRows } from './sql-result.ts'

const MAX_PREVIEW_ROWS = 5

export function sqlDraftPreviewRows(reply: SqlRows): SqlRows {
  return reply.rows.length <= MAX_PREVIEW_ROWS ? reply : { ...reply, rows: reply.rows.slice(0, MAX_PREVIEW_ROWS) }
}

export function paintSqlDraftPreview(host: HTMLElement, reply: SqlRows, chart?: ChartConfig): () => void {
  const note = document.createElement('div')
  note.className = 'blk-sql-note ui-ellipsis'
  note.setAttribute('role', 'status')
  const setCount = (shown: number): void => {
    note.textContent = t(reply.exact ? 'ui.sql.draftPreviewCount' : 'ui.sql.draftPreviewLowerBound', { shown, total: reply.total })
  }
  setCount(Math.min(reply.rows.length, MAX_PREVIEW_ROWS))
  const body = document.createElement('div')
  body.className = 'blk-sql-body'
  host.dataset.sqlDraftPreview = '1'
  host.replaceChildren(note, body)

  let chartView: SqlChart | null = null
  let disposed = false
  const table = (): void => {
    if (disposed) return
    setCount(Math.min(reply.rows.length, MAX_PREVIEW_ROWS))
    chartView?.dispose()
    chartView = null
    paintSqlResult(body, sqlDraftPreviewRows(reply), false)
  }
  if (chart) {
    const compiled = compileChartOption(chart, reply)
    if (compiled.problems.length === 0) {
      setCount(compiled.reply.rows.length)
      try {
        chartView = createSqlChart({ failed: table })
        body.replaceChildren(chartView.el)
        chartView.paint(compiled.reply, compiled.option)
      } catch {
        table()
      }
    } else table()
  } else table()

  return () => {
    disposed = true
    chartView?.dispose()
    chartView = null
    note.remove()
    body.remove()
    delete host.dataset.sqlDraftPreview
  }
}
