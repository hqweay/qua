/**
 * **让 AI 写小工具**：里面的每条 `qua.query` 先当查询块检查、试跑一遍。
 *
 * 页面本身不试跑：没经用户点「允许」的代码一行都不执行，AI 写的也一样。
 */
import { HTML_SKILL_TEXT } from '../fixtures/html-skill.ts'
import { SQL_SKILL_TEXT } from '../fixtures/sql-skill.ts'
import { HTML_BLOCK_LANG } from '../widget/widget.ts'
import { projectCodeDraft, writeCode, writeProblem, type WriteProblem, type WriteRequest, type WriteResult } from './code-writer.ts'
import { sqlLibraryNote, sqlProblems, type SqlWriterDeps } from './sql-writer.ts'
import { WIDGET_MAX_SOURCE } from '../widget/widget.ts'

export function widgetCodeOf(answer: string): string {
  const fences = [...answer.matchAll(/^[ \t]*```([\w-]*)[^\n]*\n([\s\S]*?)^[ \t]*```/gm)].map((m) => ({ lang: m[1]!.toLowerCase(), text: m[2]!.trim() }))
  const hit = fences.find((f) => f.lang === HTML_BLOCK_LANG) ?? fences.find((f) => f.lang === 'html' || f.text.startsWith('<'))
  if (hit) return hit.text
  const bare = answer.trim()
  return fences.length === 0 && /^<[a-z!]/i.test(bare) ? bare : ''
}

const QUERY = /\bqua\.query\(\s*(`(?:[^`\\]|\\.)*`|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")/g

/** 不跑就看得出的错：连不出去的、存不下来的、把值拼进 SQL 的 */
export function checkWidget(code: string): WriteProblem[] {
  const out: WriteProblem[] = []
  if (/(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\/|@import|url\(\s*["']?(?:https?:)?\/\/|\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bimport\s*\(/i.test(code)) out.push(writeProblem('widget.network', 'ui.widget.aiNet'))
  if (/\b(?:localStorage|sessionStorage|indexedDB)\b|document\.cookie/.test(code)) out.push(writeProblem('widget.storage', 'ui.widget.aiStore'))
  if ([...code.matchAll(QUERY)].some((m) => m[1]!.startsWith('`') && m[1]!.includes('${'))) out.push(writeProblem('widget.sql_splice', 'ui.widget.aiSplice'))
  return out
}

/** 页面里写死的那几条 SQL，还原成原文 */
export const widgetQueries = (code: string): string[] =>
  [...code.matchAll(QUERY)].map((m) => m[1]!.slice(1, -1).replace(/\\([\s\S])/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c)))

export function writeWidget(req: WriteRequest, deps: SqlWriterDeps): Promise<WriteResult> {
  return writeCode(req, {
    ask: deps.ask,
    control: deps.control,
    system: `${HTML_SKILL_TEXT.body}\n\n# qua.query\n${SQL_SKILL_TEXT.body}\n\n${sqlLibraryNote(deps.vocab, deps.today)}\n\n# Output\n${HTML_SKILL_TEXT.output}`,
    lang: HTML_BLOCK_LANG,
    codeOf: widgetCodeOf,
    previewOf: (answer) => projectCodeDraft(answer, HTML_BLOCK_LANG, widgetCodeOf),
    problems: async (code) => {
      if (code.length > WIDGET_MAX_SOURCE) return [writeProblem('widget.too_large', 'ui.widget.failed')]
      const issues = checkWidget(code)
      if (issues.length > 0) return issues
      for (const sql of widgetQueries(code)) {
        if (deps.control?.signal?.aborted) return []
        issues.push(...(await sqlProblems(sql, deps, req.need)))
        if (deps.control?.signal?.aborted) return []
      }
      return issues
    },
    ...(deps.onRound ? { onRound: (round) => deps.onRound?.(round, 'sql') } : {}),
  })
}
