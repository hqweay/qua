/**
 * 让 AI 配图表：只产出语义配置，不碰 ECharts 高级选项。
 *
 * 结果 schema 来自已经试跑通过的 SQL；模型拿不到行数据或笔记正文。
 */
import { CHART_SKILL_TEXT } from '../fixtures/chart-skill.ts'
import { chartProblemsOf, readChartConfig } from '../query/sql-chart.ts'
import type { ResultSchema } from '../query/sql-schema.ts'
import { writeCode, writeProblem, type AskModel, type WriteControl, type WriteResult } from './code-writer.ts'

const CHART_INTENT = /(?:图|chart|plot|柱|折线|面积|饼|散点|环形|堆叠|横向|bar|line|area|pie|scatter|stack|horizontal)/i

/** 用户的这句话有没有图表意图；没有就走自动推断，不额外叫一次模型 */
export function chartIntent(need: string): boolean {
  return CHART_INTENT.test(need)
}

/** 从回答里取 JSON 代码块（只认 json 围栏或整段裸对象） */
export function chartJsonOf(answer: string): string {
  const fences = [...answer.matchAll(/^[ \t]*```([\w-]*)[^\n]*\n([\s\S]*?)^[ \t]*```/gm)].map((m) => ({
    lang: m[1]!.toLowerCase(),
    text: m[2]!.trim(),
  }))
  const json = fences.find((f) => f.lang === 'json') ?? fences.find((f) => f.text.startsWith('{'))
  if (json) return json.text
  const bare = answer.trim()
  return fences.length === 0 && bare.startsWith('{') && bare.endsWith('}') ? bare : ''
}

export function chartWriterSystem(schema: ResultSchema): string {
  const columns = schema.map((c) => `- ${c.name} [${c.kind}]`).join('\n')
  return `${CHART_SKILL_TEXT.header}\n\n${CHART_SKILL_TEXT.columnsHeader}\n${columns || '(none)'}\n\n${CHART_SKILL_TEXT.rules}`
}

export async function writeChartConfig(
  need: string,
  schema: ResultSchema,
  deps: { ask: AskModel; onRound?: (round: number) => void; control?: WriteControl },
): Promise<WriteResult> {
  return writeCode(
    { need, code: '', error: '' },
    {
      ask: deps.ask,
      system: chartWriterSystem(schema),
      lang: 'json',
      codeOf: chartJsonOf,
      problems: async (code) => {
        let raw: unknown
        try {
          raw = JSON.parse(code)
        } catch (e) {
          return [writeProblem('chart.invalid_json', 'ui.sql.chartJson', { detail: e instanceof Error ? e.message : '' })]
        }
        if (raw !== null && typeof raw === 'object' && !Array.isArray(raw) && 'echarts' in raw) {
          return [writeProblem('chart.ai_no_advanced', 'ui.sql.chartAiNoAdvanced')]
        }
        const read = readChartConfig(raw)
        if (!read.ok) return [writeProblem(read.code, read.id, read.params)]
        if (Object.keys(read.config).length === 0) return [writeProblem('chart.empty_config', 'ui.sql.chartConfigBad')]
        return chartProblemsOf(read.config, schema).map((p) => writeProblem(`chart.${p.code.replaceAll('-', '_')}`, p.id, p.params))
      },
      ...(deps.onRound ? { onRound: deps.onRound } : {}),
      ...(deps.control ? { control: { signal: deps.control.signal } } : {}),
    },
  )
}
