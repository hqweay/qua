/**
 * SQL 块的源码分三样东西，全写在同一段文字里，所以 AI 写得出、跟着笔记同步，不另存一份：
 *
 *     -- :作者 = 鲁迅          ← 筛选的默认值（对 SQL 是注释）
 *     SELECT … WHERE :作者 …   ← 查询
 *     ---                      ← 从这一行往下是图表配置（对 SQL 也是注释）
 *     { "series": [ … ] }
 */
export interface SqlSource {
  sql: string
  /** 图表配置的 JSON 原文；没有这一段就按结果的形状画 */
  chart: string | null
  defaults: ReadonlyMap<string, string>
}

/** 后面跟着 `{` 才算图表：单独一行 `---` 仍可以是普通注释 */
const CHART_RULE = /^---[ \t]*\r?\n(?=\s*\{)/m
const DEFAULT_LINE = /^[ \t]*--[ \t]*:([\p{L}\p{N}_]+)[ \t]*=[ \t]*(.*?)[ \t]*$/gmu

export function splitSqlSource(code: string): SqlSource {
  const rule = CHART_RULE.exec(code)
  const sql = rule ? code.slice(0, rule.index) : code
  const defaults = new Map<string, string>()
  for (const m of sql.matchAll(DEFAULT_LINE)) if (m[2] !== '') defaults.set(m[1]!, m[2]!)
  return { sql, chart: rule ? code.slice(rule.index + rule[0].length).trim() : null, defaults }
}

/** 把当前的筛选写成默认值：只换开头那几行注释，查询与图表一个字不动 */
export function withSqlDefaults(code: string, values: ReadonlyMap<string, string>): string {
  const rule = CHART_RULE.exec(code)
  const end = rule ? rule.index : code.length
  const sql = code.slice(0, end).replace(new RegExp(`${DEFAULT_LINE.source}\\r?\\n?`, 'gmu'), '')
  const lines = [...values].flatMap(([name, value]) => {
    const line = value.replace(/\s+/g, ' ').trim()
    return line === '' ? [] : [`-- :${name} = ${line}\n`]
  })
  return lines.join('') + sql + code.slice(end)
}
