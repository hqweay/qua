/** SQL 查询在 UI 与装配层之间的唯一端口：只读执行、参数候选、AI 写回、打开块 */
import type { ChartConfig } from '../../core/query/sql-chart.ts'
import type { SqlField } from '../../core/query/sql-controls.ts'
import type { SqlReply, SqlValues } from '../../core/query/sql.ts'
import type { WriteRequest } from '../../core/ai/code-writer.ts'
import type { SqlPick } from './sql-filters.ts'
import type { AskOutcome } from '../../view/editor/code-projections/ask-row.ts'

export interface SqlWriteSave {
  sql: string
  chart?: ChartConfig
}

export interface SqlChange {
  /** 这一次动过的块；缺省＝整库通知（换库/全量重载），不能按 id 缩小 */
  ids?: readonly string[]
  structural?: boolean
}

/** 去抖窗口内合并几次库变化：一次拿不到 id 集就不能再按 id 缩小 */
export function mergeSqlChange(prev: SqlChange | null, next: SqlChange): SqlChange {
  if (prev === null) {
    return {
      ...(next.ids !== undefined ? { ids: [...next.ids] } : {}),
      ...(next.structural === true ? { structural: true } : {}),
    }
  }
  const ids = prev.ids === undefined || next.ids === undefined ? undefined : [...new Set([...prev.ids, ...next.ids])]
  return {
    ...(ids !== undefined ? { ids } : {}),
    ...(prev.structural === true || next.structural === true ? { structural: true } : {}),
  }
}

/** 只动了自己这一块、且不是结构变化：先由 update() 对齐自己的源/视图，不当作库数据变了重查 */
export function isSelfOnlySqlChange(change: SqlChange, blockId: string): boolean {
  if (change.structural === true) return false
  if (change.ids === undefined || change.ids.length === 0) return false
  return change.ids.every((id) => id === blockId)
}

export interface SqlPort {
  run(sql: string, blockId: string, values: SqlValues): Promise<SqlReply>
  /** 叫这个名字的字段；没有、或不止一个 ⇒ null */
  fieldOf(name: string): SqlField | null
  /** 开候选菜单或日期浮层 */
  pick(p: SqlPick): void
  /** 让 AI 写或改；`save` 只在跑通之后才会被叫到，第二段配图只在 chart 视图里发生 */
  write(
    req: WriteRequest,
    on: { progress: (text: string) => void; save: (result: SqlWriteSave) => AskOutcome },
    opts?: { chart?: boolean },
  ): Promise<AskOutcome>
  /** 点一行：打开那一块 */
  open(blockId: string): void
  /** 库内容变了（已去抖）；返回退订 */
  onChange(listener: (change: SqlChange) => void): () => void
}
