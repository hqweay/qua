/**
 * **SQL 查询源**的共享契约：源形状、能查的表、内置参数、回复形状。
 *
 * SQL 是查询块的一种**源**（`_query` 里与条件源二选一），不是独立的代码块语言；
 * 读态画的是查询结果，结果怎么显示由视图配置决定。真正的执行与授权在
 * `kernel/library/sql-run.ts`；这里零 DOM、零 SQLite，两端共读。
 */
import { t, type MsgId } from '../infra/msg.ts'

/** 插入时的 SQL 模板：不改也能跑出结果（最近改过的 20 条） */
export const SQL_QUERY_TEMPLATE = 'SELECT id, name, modified\nFROM blocks\nORDER BY modified DESC\nLIMIT 20'

/** 图表的模板：不改也能画出来（每个月新写了多少块）；图表配置住视图，不在这里 */
export const SQL_CHART_QUERY_TEMPLATE = `SELECT substr(created, 1, 7) AS month, count(*) AS blocks
FROM blocks
GROUP BY 1
ORDER BY 1`

/** 查询块里 SQL 源的存储形状：源是本体的，参数默认值也只是查询输入，不是视图配置 */
export interface SqlQuerySpec {
  kind: 'sql'
  sql: string
  /** 参数默认值（:名字 → 文本）；当前填的筛选值是表面状态，不在这里 */
  params?: Readonly<Record<string, string>>
}

/** 最小形状守卫：与 `isQueryBlock` 同一口径，不在这里跑 SQL 或解析参数 */
export function isSqlQuerySpec(v: unknown): v is SqlQuerySpec {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const r = v as { kind?: unknown; sql?: unknown; params?: unknown }
  if (r.kind !== 'sql' || typeof r.sql !== 'string' || r.sql.length > SQL_MAX_SOURCE) return false
  if (r.params === undefined) return true
  if (!r.params || typeof r.params !== 'object' || Array.isArray(r.params)) return false
  const entries = Object.entries(r.params as Record<string, unknown>)
  return entries.length <= SQL_MAX_VALUES && entries.every(([k, x]) => k !== '' && typeof x === 'string' && x.length <= 1000)
}

/** 规范化 SQL 源：SQL 原文保留（只裁首尾空白），参数按键排序（值已由形状守卫验过） */
export function canonicalSqlQuerySpec(raw: unknown): SqlQuerySpec | null {
  if (!isSqlQuerySpec(raw)) return null
  const sql = raw.sql.trim()
  if (sql.length > SQL_MAX_SOURCE) return null
  const out: SqlQuerySpec = { kind: 'sql', sql }
  if (raw.params) {
    const entries = Object.entries(raw.params).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    if (entries.length > 0) out.params = Object.fromEntries(entries) as Record<string, string>
  }
  return out
}

/** 用户的 SQL 看得到的全部表；定义在 `kernel/library/public-views.ts`，两边由单测对齐 */
export const SQL_TABLES = ['blocks', 'tree', 'tags', 'fields', 'field_values', 'links'] as const

/** 结果里叫这个名字的列是块 id：不画出来，用来点一行打开那一块 */
export const SQL_ID_COLUMN = 'id'

export const SQL_MAX_SOURCE = 20_000

export type SqlCell = string | number | null

/** 绑给 `:名字` 的值；`null` ＝ 这一格没填 */
export type SqlValue = string | number
export type SqlValues = Readonly<Record<string, SqlValue | null>>

export const SQL_MAX_VALUES = 40

/** 进程边界上的守卫：只放字符串、数和空过去 */
export function isSqlValues(v: unknown): v is SqlValues {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const values = Object.values(v)
  return values.length <= SQL_MAX_VALUES && values.every((x) => x === null || (typeof x === 'string' ? x.length <= 1000 : typeof x === 'number' && Number.isFinite(x)))
}

export interface SqlRequest {
  sql: string
  /** 查询写在哪一块里（`:本块`／`:本页`） */
  self: string | null
  /** 本地日期 `YYYY-MM-DD`（`:今天`） */
  today: string
  /** 筛选控件里的值；没列在这里的 `:名字` 照样报「不认识」 */
  values: SqlValues
}

export type SqlErrorCode =
  | 'sql'
  | 'forbidden'
  | 'too-big'
  | 'timeout'
  | 'unknown-param'
  | 'unavailable'

export type SqlReply =
  | {
      status: 'ok'
      columns: string[]
      rows: SqlCell[][]
      /** 命中总数；`exact:false` ＝ 数到上限就停了，实际不少于这个数 */
      total: number
      exact: boolean
    }
  | { status: 'indexing' }
  | { status: 'error'; code: SqlErrorCode; detail: string }

/**
 * SQL 里用到的参数名（去重、按出现顺序，不带前缀符号）。
 *
 * 必须先跳过字符串、带引号的标识符与注释：`'12:30'`、`-- 见 :备注` 里的冒号不是参数。
 */
export function sqlParams(sql: string): string[] {
  const out: string[] = []
  const token = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[:@$]([\p{L}\p{N}_]+)|\?\d*/gu
  for (const m of sql.matchAll(token)) {
    const name = m[1] ?? (m[0].startsWith('?') ? m[0] : undefined)
    if (name !== undefined && !out.includes(name)) out.push(name)
  }
  return out
}

/** 给模型看的稳定 SQL 错误；不随界面语言变 */
export function sqlModelError(reply: SqlReply | null | undefined): string {
  if (!reply || reply.status === 'ok') return ''
  if (reply.status === 'indexing') return 'sql.indexing'
  return `sql.error ${JSON.stringify({ kind: reply.code, detail: reply.detail })}`
}

/** SQLite 的英文报错 → 界面文案；认不出的原样给，不吞掉线索 */
export function sqlErrorMessage(e: { code: SqlErrorCode; detail: string }): { id: MsgId; params: Record<string, string> } {
  const tables = SQL_TABLES.join(', ')
  if (e.code !== 'sql') {
    const id = ({
      forbidden: 'ui.sql.errForbidden',
      'too-big': 'ui.sql.errTooBig',
      timeout: 'ui.sql.errTimeout',
      'unknown-param': 'ui.sql.errParam',
      unavailable: 'ui.sql.errUnavailable',
    } as const satisfies Record<Exclude<SqlErrorCode, 'sql'>, MsgId>)[e.code]
    return { id, params: { detail: e.detail, tables } }
  }
  const column = /^no such column: (.+)$/.exec(e.detail)
  if (column) return { id: 'ui.sql.errColumn', params: { detail: column[1]! } }
  const table = /^no such table: (.+)$/.exec(e.detail)
  if (table) return { id: 'ui.sql.errTable', params: { detail: table[1]!, tables } }
  const near = /^near "([\s\S]+)": syntax error$/.exec(e.detail)
  if (near) return { id: 'ui.sql.errSyntax', params: { detail: near[1]! } }
  return { id: 'ui.sql.errOther', params: { detail: e.detail } }
}

/** 进程边界上的回复守卫：坏形状当「不可用」，不让 `undefined` 漏到界面里 */
export function parseSqlReply(raw: unknown): SqlReply {
  const bad = (detail: string): SqlReply => ({ status: 'error', code: 'unavailable', detail })
  if (raw === null || typeof raw !== 'object') return bad('empty reply')
  const r = raw as Partial<Record<string, unknown>>
  if (r.status === 'indexing') return { status: 'indexing' }
  if (r.status === 'ok' && Array.isArray(r.columns) && Array.isArray(r.rows) && typeof r.total === 'number') {
    return raw as SqlReply
  }
  if (r.status === 'error' && typeof r.code === 'string' && typeof r.detail === 'string') return raw as SqlReply
  return bad(typeof r.error === 'string' ? r.error : String(r.status))
}

/** 计数那一句：没画全就把总数一起说，不让人把一部分当成全部 */
export function sqlCountText(reply: Extract<SqlReply, { status: 'ok' }>): string {
  const shown = reply.rows.length
  if (!reply.exact) return t('ui.sql.countOver', { shown, total: reply.total })
  if (shown < reply.total) return t('ui.sql.countPart', { shown, total: reply.total })
  return t('ui.sql.count', { total: reply.total })
}
