/** SQL 查询在 UI 与装配层之间的唯一端口：只读执行、参数候选、AI 写回、打开块 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import type { ChartConfig, ChartKind } from '../../core/query/sql-chart.ts'
import type { SqlField } from '../../core/query/sql-controls.ts'
import type { SqlReply, SqlValues } from '../../core/query/sql.ts'
import type { AskModel, WriteControl, WriteRequest, WriterAccess } from '../../core/ai/code-writer.ts'
import type { SqlPick } from './sql-filters.ts'
import type { AskOutcome } from '../../view/editor/code-projections/ask-row.ts'
import type { ChangeScope } from '../../core/model/change-scope.ts'

const chartLabels: Record<ChartKind, MsgId> = {
  bar: 'ui.sql.chartTypeBar',
  line: 'ui.sql.chartTypeLine',
  area: 'ui.sql.chartTypeArea',
  pie: 'ui.sql.chartTypePie',
  scatter: 'ui.sql.chartTypeScatter',
}

export function chartKindLabel(kind: ChartKind): string {
  return t(chartLabels[kind])
}

export function chartDraftLabel(chart: ChartConfig): string {
  const kind = chart.kind ? chartKindLabel(chart.kind) : t('ui.view.kind.chart')
  return [kind, chart.x, ...(chart.y ?? [])].filter(Boolean).join(' · ')
}

export interface SqlWriteSave {
  sql: string
  chart?: ChartConfig
  preview?: (host: HTMLElement) => void | (() => void)
}

export interface SqlPort {
  writer?: WriterAccess
  run(sql: string, blockId: string, values: SqlValues): Promise<SqlReply>
  /** 叫这个名字的字段；没有、或不止一个 ⇒ null */
  fieldOf(name: string): SqlField | null
  /** 开候选菜单或日期浮层 */
  pick(p: SqlPick): void
  /** 让 AI 写或改；`save` 只在跑通之后才会被叫到，第二段配图只在 chart 视图里发生 */
  write(
    req: WriteRequest,
    on: { ask?: AskModel; progress: (text: string) => void; save: (result: SqlWriteSave) => AskOutcome } & WriteControl,
    opts?: { chart?: boolean | 'create' },
  ): Promise<AskOutcome>
  /** 点一行：打开那一块 */
  open(blockId: string): void
  /** 库内容变了（已去抖）；返回退订 */
  onChange(listener: (change: ChangeScope) => void): () => void
}
