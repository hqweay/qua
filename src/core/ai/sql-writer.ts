/**
 * **让 AI 写查询块**：写出来先检查、再试跑，来回在 `code-writer.ts`。
 *
 * 发给模型的只有需求、现有代码、标签名与字段名；查询结果和笔记内容不发。
 */
import { SQL_SKILL_TEXT } from '../fixtures/sql-skill.ts'
import { t } from '../infra/msg.ts'
import { sqlControlsOf } from '../query/sql-controls.ts'
import { readChartConfig, type ChartConfig } from '../query/sql-chart.ts'
import { resultSchemaOf, type ResultSchema } from '../query/sql-schema.ts'
import { sqlErrorMessage, type SqlReply, type SqlValues } from '../query/sql.ts'
import { chartIntent, writeChartConfig } from './chart-writer.ts'
import { projectCodeDraft, writeCode, writeProblem, type AskModel, type WriteControl, type WriteProblem, type WriteRequest, type WriteResult } from './code-writer.ts'

export interface SqlVocab {
  tags: readonly string[]
  fields: readonly { name: string; kind: string; options: readonly string[] }[]
}

export interface SqlWriterDeps {
  ask: AskModel
  run: (sql: string, values: SqlValues) => Promise<SqlReply>
  vocab: SqlVocab
  today: string
  /** 当前是 chart 视图：请求里带图表意图时，SQL 跑通后再让 AI 配语义图表配置 */
  chartView?: boolean | 'create'
  /** 第几轮开始了（从 1 数）；chart 是第二阶段 */
  onRound?: (round: number, phase: 'sql' | 'chart') => void
  control?: WriteControl
}

export type SqlWriteResult = Exclude<WriteResult, { status: 'ok' }> | { status: 'ok'; code: string; chart?: ChartConfig }

const MAX_TAGS = 200
const MAX_FIELDS = 120
const MAX_OPTIONS = 30

function some(items: readonly string[], max: number): string {
  if (items.length === 0) return '(none)'
  return items.slice(0, max).join(', ') + (items.length > max ? ` … (${max} of ${items.length})` : '')
}

/** 这个库里有哪些名字可用；只有名字，没有内容 */
export function sqlLibraryNote(vocab: SqlVocab, today: string): string {
  const fields = vocab.fields.map((f) => `${f.name} [${f.kind}${f.options.length > 0 ? `: ${some(f.options, MAX_OPTIONS)}` : ''}]`)
  return `## Library\nToday: ${today}\nTags: ${some(vocab.tags, MAX_TAGS)}\nFields: ${some(fields, MAX_FIELDS)}`
}

export const sqlWriterSystem = (vocab: SqlVocab, today: string): string => `${SQL_SKILL_TEXT.body}\n\n${sqlLibraryNote(vocab, today)}`

/** 回答里的 SQL；图表配置不再写回查询源（视图是另一份配置） */
export function sqlCodeOf(answer: string): string {
  const fences = [...answer.matchAll(/^[ \t]*```([\w-]*)[^\n]*\n([\s\S]*?)^[ \t]*```/gm)].map((m) => ({ lang: m[1]!.toLowerCase(), text: m[2]!.trim() }))
  const sql = fences.find((f) => f.lang === 'sql') ?? fences.find((f) => /^(?:--|select\b|with\b)/i.test(f.text))
  if (sql) return sql.text
  const bare = answer.trim()
  return fences.length === 0 && /^(?:select\b|with\s+[\w"]+(?:\s*\([^)]*\))?\s+as\b)/i.test(bare) ? bare : ''
}

/** 注释与字符串先认出来：注释里、别的字符串里长得像条件的字不算 */
const TOKEN = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*'|"(?:[^"]|"")*"|[\p{L}\p{N}_]+|[^\s]/gu
const unquote = (s: string): string => s.slice(1, -1).replaceAll("''", "'")

/** 跑之前就看得出的错：名字不存在（只会查出空结果，不报错）、把今天写死（明天就错） */
export function checkSqlDraft(code: string, vocab: SqlVocab, today: string, need: string): WriteProblem[] {
  const tokens = [...code.matchAll(TOKEN)].map((m) => m[0]).filter((x) => !x.startsWith('--') && !x.startsWith('/*'))
  const known = { tag: new Set(vocab.tags), field: new Set(vocab.fields.map((f) => f.name)) }
  const issues = new Map<string, WriteProblem>()
  const add = (problem: WriteProblem): void => {
    const key = `${problem.code}\0${JSON.stringify(problem.params ?? {})}`
    if (!issues.has(key)) issues.set(key, problem)
  }
  tokens.forEach((token, i) => {
    const column = token.toLowerCase()
    if (column !== 'tag' && column !== 'field') return
    const next = tokens[i + 1]?.toLowerCase()
    const values: string[] = []
    if (next === '=' && tokens[i + 2]?.startsWith("'")) values.push(tokens[i + 2]!)
    if (next === 'in' && tokens[i + 2] === '(')
      for (let j = i + 3; j < tokens.length && tokens[j] !== ')'; j++) if (tokens[j]!.startsWith("'")) values.push(tokens[j]!)
    for (const name of values.map(unquote))
      if (!known[column].has(name))
        add(writeProblem(column === 'tag' ? 'sql.unknown_tag' : 'sql.unknown_field', column === 'tag' ? 'ui.sql.aiNoTag' : 'ui.sql.aiNoField', { name, all: some([...known[column]], 40) }))
  })
  const year = today.slice(0, 4)
  for (const literal of tokens.filter((x) => x.startsWith("'")).map(unquote))
    if (new RegExp(`^${year}(?:$|[-%/])`).test(literal) && !need.includes(literal.replace(/[-%/]+$/, '')) && !need.includes(year))
      add(writeProblem('sql.frozen_date', 'ui.sql.aiFrozenDate', { value: literal }))
  return [...issues.values()]
}

async function tryRun(code: string, deps: SqlWriterDeps): Promise<{ problem: WriteProblem | null; schema: ResultSchema | null }> {
  if (deps.control?.signal?.aborted) return { problem: null, schema: null }
  // 控件的类型不影响试跑：全部按「没填」跑一遍
  const values = Object.fromEntries(sqlControlsOf(code, () => null).map((c) => [c.name, null]))
  const reply = await deps.run(code, values)
  if (deps.control?.signal?.aborted) return { problem: null, schema: null }
  if (reply.status === 'ok') return { problem: null, schema: resultSchemaOf(reply) }
  if (reply.status === 'indexing') return { problem: writeProblem('sql.indexing', 'ui.sql.indexing'), schema: null }
  const m = sqlErrorMessage(reply)
  const message = `${t(m.id, m.params)}${reply.code === 'sql' ? ` (${reply.detail})` : ''}`
  return {
    problem: { code: 'sql.runtime', params: { kind: reply.code, detail: reply.detail }, message },
    schema: null,
  }
}

/** 检查加试跑，一共有哪些毛病 */
export const sqlProblems = async (code: string, deps: SqlWriterDeps, need: string): Promise<WriteProblem[]> => {
  if (deps.control?.signal?.aborted) return []
  const run = await tryRun(code, deps)
  if (deps.control?.signal?.aborted) return []
  return [...checkSqlDraft(code, deps.vocab, deps.today, need), ...(run.problem ? [run.problem] : [])]
}

export async function writeSqlBlock(req: WriteRequest, deps: SqlWriterDeps): Promise<SqlWriteResult> {
  let schema: ResultSchema | null = null
  const result = await writeCode(req, {
    ask: deps.ask,
    control: deps.control,
    system: sqlWriterSystem(deps.vocab, deps.today),
    lang: 'sql',
    codeOf: sqlCodeOf,
    previewOf: (answer) => projectCodeDraft(answer, 'sql', sqlCodeOf),
    problems: async (code) => {
      const run = await tryRun(code, deps)
      if (deps.control?.signal?.aborted) return []
      if (run.schema !== null) schema = run.schema
      return [...checkSqlDraft(code, deps.vocab, deps.today, req.need), ...(run.problem ? [run.problem] : [])]
    },
    ...(deps.onRound ? { onRound: (round) => deps.onRound?.(round, 'sql') } : {}),
  })
  const shouldWriteChart = deps.chartView === 'create' || (deps.chartView === true && chartIntent(req.need))
  if (result.status !== 'ok' || !shouldWriteChart || schema === null) return result
  const chartWrite = await writeChartConfig(req.need, schema, {
    ask: deps.ask,
    ...(deps.control ? { control: deps.control } : {}),
    ...(deps.onRound ? { onRound: (round) => deps.onRound?.(round, 'chart') } : {}),
  })
  if (chartWrite.status !== 'ok') return chartWrite
  let parsed: unknown
  try {
    parsed = JSON.parse(chartWrite.code)
  } catch (e) {
    return { status: 'gave-up', detail: e instanceof Error ? e.message : '' }
  }
  const read = readChartConfig(parsed)
  if (!read.ok) return { status: 'gave-up', detail: t(read.id, read.params) }
  return { ...result, chart: read.config }
}
