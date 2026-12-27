/** SQL 查询在 UI 与装配层之间的唯一端口：只读执行、参数候选、AI 写回、打开块 */
import type { SqlField } from '../../core/query/sql-controls.ts'
import type { SqlReply, SqlValues } from '../../core/query/sql.ts'
import type { WriteRequest } from '../../core/ai/code-writer.ts'
import type { SqlPick } from './sql-filters.ts'
import type { AskOutcome } from '../../view/editor/code-projections/ask-row.ts'

export interface SqlPort {
  run(sql: string, blockId: string, values: SqlValues): Promise<SqlReply>
  /** 叫这个名字的字段；没有、或不止一个 ⇒ null */
  fieldOf(name: string): SqlField | null
  /** 开候选菜单或日期浮层 */
  pick(p: SqlPick): void
  /** 让 AI 写或改；`save` 只在跑通之后才会被叫到（返回的是 SQL 源文本） */
  write(req: WriteRequest, on: { progress: (text: string) => void; save: (sql: string) => AskOutcome }): Promise<AskOutcome>
  /** 点一行：打开那一块 */
  open(blockId: string): void
  /** 库内容变了（已去抖）；返回退订 */
  onChange(listener: () => void): () => void
}
