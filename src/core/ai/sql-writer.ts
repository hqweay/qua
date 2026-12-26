/**
 * **让 AI 写查询块**：说需求 → 写 → 检查 → 试跑 → 出错带着原因退回去改。
 *
 * 来回由这里驱动，不指望模型自己会用工具，任何能聊天的模型都行。没跑通的代码不写进笔记。
 * 发给模型的只有需求、现有代码、标签名与字段名；查询结果和笔记内容不发。
 */
import { SQL_SKILL_TEXT } from '../fixtures/sql-skill.ts'
import { t } from '../infra/msg.ts'
import { readChartOption } from '../query/sql-chart.ts'
import { sqlControlsOf } from '../query/sql-controls.ts'
import { splitSqlSource } from '../query/sql-source.ts'
import { SQL_BLOCK_LANG, sqlErrorMessage, type SqlReply, type SqlValues } from '../query/sql.ts'

export interface SqlVocab {
  tags: readonly string[]
  fields: readonly { name: string; kind: string; options: readonly string[] }[]
}

export interface SqlWriteRequest {
  /** 用户说的话；空＝「把现在这段修好」 */
  need: string
  /** 块里现有的代码 */
  code: string
  /** 现有代码跑出来的错 */
  error: string
}

export type SqlWriteResult =
  | { status: 'ok'; code: string }
  /** 模型没给代码，而是在问或在解释 */
  | { status: 'reply'; text: string }
  | { status: 'ai-failed'; reason: string }
  | { status: 'gave-up'; detail: string }

export interface SqlWriterDeps {
  ask: (system: string, user: string) => Promise<{ ok: boolean; text: string; reason: string }>
  run: (sql: string, values: SqlValues) => Promise<SqlReply>
  vocab: SqlVocab
  today: string
  /** 第几轮开始了（从 1 数） */
  onRound?: (round: number) => void
}

const MAX_ROUNDS = 3
const MAX_TAGS = 200
const MAX_FIELDS = 120
const MAX_OPTIONS = 30

function some(items: readonly string[], max: number): string {
  if (items.length === 0) return '(none)'
  return items.slice(0, max).join(', ') + (items.length > max ? ` … (${max} of ${items.length})` : '')
}

export function sqlWriterSystem(vocab: SqlVocab, today: string): string {
  const fields = vocab.fields.map((f) => `${f.name} [${f.kind}${f.options.length > 0 ? `: ${some(f.options, MAX_OPTIONS)}` : ''}]`)
  return `${SQL_SKILL_TEXT.body}\n\n## Library\nToday: ${today}\nTags: ${some(vocab.tags, MAX_TAGS)}\nFields: ${some(fields, MAX_FIELDS)}`
}

/** 回答里的代码；SQL 与图表分成两段围栏给的，拼回一段 */
export function sqlCodeOf(answer: string): string {
  const fences = [...answer.matchAll(/^[ \t]*```([\w-]*)[^\n]*\n([\s\S]*?)^[ \t]*```/gm)].map((m) => ({ lang: m[1]!.toLowerCase(), text: m[2]!.trim() }))
  const sql = fences.find((f) => f.lang === SQL_BLOCK_LANG) ?? fences.find((f) => /^(?:--|select\b|with\b)/i.test(f.text))
  if (sql) {
    const chart = splitSqlSource(sql.text).chart === null ? fences.find((f) => f !== sql && f.text.startsWith('{')) : undefined
    return chart ? `${sql.text}\n---\n${chart.text}` : sql.text
  }
  const bare = answer.trim()
  return fences.length === 0 && /^(?:select\b|with\s+[\w"]+(?:\s*\([^)]*\))?\s+as\b)/i.test(bare) ? bare : ''
}

/** 注释与字符串先认出来：注释里、别的字符串里长得像条件的字不算 */
const TOKEN = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*'|"(?:[^"]|"")*"|[\p{L}\p{N}_]+|[^\s]/gu
const unquote = (s: string): string => s.slice(1, -1).replaceAll("''", "'")

/** 跑之前就看得出的错：名字不存在（只会查出空结果，不报错）、把今天写死（明天就错） */
export function checkSqlDraft(code: string, vocab: SqlVocab, today: string, need: string): string[] {
  const { sql, chart } = splitSqlSource(code)
  const tokens = [...sql.matchAll(TOKEN)].map((m) => m[0]).filter((x) => !x.startsWith('--') && !x.startsWith('/*'))
  const known = { tag: new Set(vocab.tags), field: new Set(vocab.fields.map((f) => f.name)) }
  const issues = new Set<string>()
  tokens.forEach((token, i) => {
    const column = token.toLowerCase()
    if (column !== 'tag' && column !== 'field') return
    const next = tokens[i + 1]?.toLowerCase()
    const values: string[] = []
    if (next === '=' && tokens[i + 2]?.startsWith("'")) values.push(tokens[i + 2]!)
    if (next === 'in' && tokens[i + 2] === '(')
      for (let j = i + 3; j < tokens.length && tokens[j] !== ')'; j++) if (tokens[j]!.startsWith("'")) values.push(tokens[j]!)
    for (const name of values.map(unquote))
      if (!known[column].has(name)) issues.add(t(column === 'tag' ? 'ui.sql.aiNoTag' : 'ui.sql.aiNoField', { name, all: some([...known[column]], 40) }))
  })
  const year = today.slice(0, 4)
  for (const literal of tokens.filter((x) => x.startsWith("'")).map(unquote))
    if (new RegExp(`^${year}(?:$|[-%/])`).test(literal) && !need.includes(literal.replace(/[-%/]+$/, '')) && !need.includes(year))
      issues.add(t('ui.sql.aiFrozenDate', { value: literal }))
  const read = chart === null ? null : readChartOption(chart)
  if (read && !read.ok) issues.add(t(read.id, read.params))
  return [...issues]
}

async function tryRun(code: string, deps: SqlWriterDeps): Promise<string> {
  const { sql } = splitSqlSource(code)
  // 控件的类型不影响试跑：全部按「没填」跑一遍
  const values = Object.fromEntries(sqlControlsOf(sql, () => null).map((c) => [c.name, null]))
  const reply = await deps.run(sql, values)
  if (reply.status !== 'error') return ''
  const m = sqlErrorMessage(reply)
  return `${t(m.id, m.params)}${reply.code === 'sql' ? ` (${reply.detail})` : ''}`
}

export async function writeSqlBlock(req: SqlWriteRequest, deps: SqlWriterDeps): Promise<SqlWriteResult> {
  const system = sqlWriterSystem(deps.vocab, deps.today)
  let draft = req.code.trim()
  let wrong = req.error
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    deps.onRound?.(round)
    const user = [
      req.need.trim() === '' ? 'Fix the code below. Keep what it is meant to show.' : `Request: ${req.need.trim()}`,
      draft === '' ? '' : `Current code:\n\`\`\`${SQL_BLOCK_LANG}\n${draft}\n\`\`\``,
      wrong === '' ? '' : `It failed: ${wrong}`,
    ].filter(Boolean).join('\n\n')
    const answer = await deps.ask(system, user)
    if (!answer.ok) return { status: 'ai-failed', reason: answer.reason }
    const code = sqlCodeOf(answer.text)
    if (code === '') return { status: 'reply', text: answer.text.trim() }
    const issues = checkSqlDraft(code, deps.vocab, deps.today, req.need)
    const failed = await tryRun(code, deps)
    if (issues.length === 0 && failed === '') return { status: 'ok', code }
    draft = code
    wrong = [...issues, failed].filter(Boolean).join('; ')
  }
  return { status: 'gave-up', detail: wrong }
}
