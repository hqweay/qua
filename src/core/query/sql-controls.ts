/**
 * SQL 里的 `:名字` → 一个筛选控件。
 *
 * 用什么控件由名字推出，不要求在 SQL 里另外声明：与字段同名就跟着字段的类型走，
 * 认不出的给一个输入框。空＝不筛，查询自己写 `(:作者 IS NULL OR value = :作者)`。
 */
import { SQL_BOUND_SUFFIX, SQL_DATE_PARAM, SQL_PARAM_NAMES, SQL_TAG_PARAMS } from '../fixtures/sql-params.ts'
import type { PropKind } from '../props/props.ts'
import { sqlParams, type SqlValue, type SqlValues } from './sql.ts'

export interface SqlOption {
  value: SqlValue
  label: string
}

/** 字段长什么样；同名字段不止一个时说不清是哪个，当作没有 */
export interface SqlField {
  kind: PropKind
  options: readonly SqlOption[]
}

/** `lookup`：候选要到库里现查 */
export type SqlInput = 'choice' | 'lookup' | 'date' | 'number' | 'text'

export interface SqlControl {
  name: string
  input: SqlInput
}

const INPUT_OF_KIND: Record<PropKind, SqlInput> = {
  select: 'choice',
  checkbox: 'choice',
  date: 'date',
  number: 'number',
  text: 'lookup',
  ref: 'lookup',
  asset: 'text',
}

export function sqlControlsOf(sql: string, fieldOf: (name: string) => SqlField | null): SqlControl[] {
  const builtin: readonly string[] = Object.values(SQL_PARAM_NAMES).flat()
  const inputOf = (name: string): SqlInput => {
    const field = fieldOf(name)
    if (field) return INPUT_OF_KIND[field.kind]
    if (SQL_TAG_PARAMS.includes(name)) return 'lookup'
    const base = name.replace(SQL_BOUND_SUFFIX, '')
    const bound = base === name || base === '' ? null : fieldOf(base)
    if (bound?.kind === 'number' || bound?.kind === 'date') return bound.kind
    return SQL_DATE_PARAM.test(name) || SQL_DATE_PARAM.test(base) ? 'date' : 'text'
  }
  // `?`、`?1` 没有名字，长不出控件；留给执行那一端去报
  return sqlParams(sql)
    .filter((name) => !builtin.includes(name) && !name.startsWith('?'))
    .map((name) => ({ name, input: inputOf(name) }))
}

/** 候选现查的那几种，查什么 */
export function sqlLookup(name: string): { sql: string; values: SqlValues } {
  return SQL_TAG_PARAMS.includes(name)
    ? { sql: 'SELECT DISTINCT tag FROM tags ORDER BY 1', values: {} }
    : { sql: 'SELECT DISTINCT value FROM field_values WHERE field = :name AND value IS NOT NULL ORDER BY 1', values: { name } }
}

/** 控件里的字 → 绑给 SQL 的值；类型要对上，`'9'` 与 9 在 SQL 里不相等 */
export function sqlValueOf(control: SqlControl, text: string, options: readonly SqlOption[]): SqlValue | null {
  if (text === '') return null
  if (control.input === 'choice') return options.find((o) => String(o.value) === text)?.value ?? text
  if (control.input !== 'number') return text
  const n = Number(text)
  return Number.isFinite(n) ? n : null
}
