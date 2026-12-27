/**
 * 查询结果列的派生类型：一次推断，自动图表、配置校验与 AI 配图共用。
 *
 * 只在能看到值时下结论；空结果或全 null 是 unknown，不猜成数值或文本。
 */
import { SQL_ID_COLUMN, type SqlReply } from './sql.ts'

export type ColumnKind = 'numeric' | 'category' | 'unknown'

export interface ColumnMeta {
  name: string
  kind: ColumnKind
}

export type ResultSchema = readonly ColumnMeta[]

export function resultSchemaOf(reply: SqlReply | null | undefined): ResultSchema {
  if (!reply || reply.status !== 'ok') return []
  return reply.columns.map((name, at) => {
    const values = reply.rows.map((row) => row[at]).filter((v) => v !== null && v !== undefined)
    const kind: ColumnKind =
      values.length === 0 ? 'unknown' : values.every((v) => typeof v === 'number') ? 'numeric' : 'category'
    return { name, kind }
  })
}

export function chartSchemaOf(schema: ResultSchema): readonly ColumnMeta[] {
  return schema.filter((column) => column.name !== SQL_ID_COLUMN)
}
