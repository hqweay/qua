/**
 * SQL 图表视图：语义配置（kind / x / y / 横向 / 堆叠）是唯一契约。
 *
 * `echarts` 是显式的引擎逃生口：出现时整份接管图形，基础字段不再并存。
 * 配置可能来自笔记或 AI，所以按名单收：高级 echarts 只认这几种图与这几格，
 * 不收图片地址（会去联网）、链接与 HTML。
 *
 * 颜色一律写成 `var(--ui-*)`：图画成 SVG，换亮暗只换 CSS，不用重画。
 */
import type { MsgId } from '../infra/msg.ts'
import { SQL_ID_COLUMN, type SqlCell, type SqlReply } from './sql.ts'
import { chartSchemaOf, resultSchemaOf, type ColumnMeta, type ResultSchema } from './sql-schema.ts'

export const CHART_SERIES: readonly string[] = ['bar', 'line', 'pie', 'scatter']
const CHART_KEYS: readonly string[] = ['title', 'legend', 'tooltip', 'grid', 'xAxis', 'yAxis', 'series', 'color', 'animation']
const CONFIG_KEYS: readonly string[] = ['kind', 'x', 'y', 'horizontal', 'stack', 'echarts']
/** 能带出链接、样式或 HTML 的格子：丢掉，不为它们报错 */
const DROPPED = new Set(['link', 'sublink', 'target', 'subtarget', 'renderMode', 'extraCssText', 'className', 'appendTo', 'appendToBody', '__proto__'])

export type ChartOption = Record<string, unknown>
export type ChartRead = { ok: true; option: ChartOption } | { ok: false; code: string; id: MsgId; params: Record<string, string> }

/** 基础图表类型：结构化配置只让用户选这些，ECharts 细节留在 `echarts` */
export const CHART_KINDS = ['bar', 'line', 'area', 'pie', 'scatter'] as const
export type ChartKind = (typeof CHART_KINDS)[number]

/**
 * chart 视图的配置：语义字段与引擎逃生口二选一。
 *
 * `echarts` 在时它就是整份选项；canonical 会清掉同处的基础字段，避免两份图定义打架。
 */
export interface ChartConfig {
  kind?: ChartKind
  /** 类别列 / X 轴列 */
  x?: string
  /** 数值列 / Y 轴列（可多选） */
  y?: string[]
  horizontal?: boolean
  stack?: boolean
  /** ECharts 整份接管；存在时基础字段不再参与 */
  echarts?: ChartOption
}

export type ChartConfigRead = { ok: true; config: ChartConfig } | { ok: false; code: string; id: MsgId; params: Record<string, string> }

type Plain = Record<string, unknown>
const isPlain = (v: unknown): v is Plain => v !== null && typeof v === 'object' && !Array.isArray(v)

class Refused extends Error {}

function clean(v: unknown): unknown {
  if (typeof v === 'string') {
    if (/image:\/\/|url\s*\(/i.test(v)) throw new Refused(v)
    return v
  }
  if (Array.isArray(v)) return v.map(clean)
  if (!isPlain(v)) return v
  if ('image' in v) throw new Refused(String(v.image))
  return Object.fromEntries(Object.entries(v).filter(([k]) => !DROPPED.has(k)).map(([k, x]) => [k, clean(x)]))
}

/** 写了的以写的为准，没写的用缺省补；数组整个替换 */
function fill(base: Plain, over: unknown): Plain {
  if (!isPlain(over)) return base
  const out: Plain = { ...base }
  for (const [k, v] of Object.entries(over)) out[k] = isPlain(v) && isPlain(out[k]) ? fill(out[k], v) : v
  return out
}

/** 一格既能写一个也能写一组（`xAxis`、`grid`）：逐个补缺省 */
const fillEach = (base: Plain, over: unknown): unknown => (Array.isArray(over) ? over.map((o) => fill(base, o)) : fill(base, over))

/** 校验一份 ECharts 高级选项；不认的键/类型给同一句人话 */
export function readChartOptionValue(value: unknown): ChartRead {
  const raw = value
  const series = isPlain(raw) ? (Array.isArray(raw.series) ? raw.series : [raw.series]) : []
  if (!isPlain(raw) || !series.every(isPlain)) return { ok: false, code: 'chart.invalid_series', id: 'ui.sql.chartSeries', params: { types: CHART_SERIES.join(', ') } }
  const type = series.find((s) => !CHART_SERIES.includes(String(s.type)))
  if (type) return { ok: false, code: 'chart.invalid_type', id: 'ui.sql.chartType', params: { detail: String(type.type), types: CHART_SERIES.join(', ') } }
  const key = Object.keys(raw).find((k) => !CHART_KEYS.includes(k))
  if (key !== undefined) return { ok: false, code: 'chart.unknown_key', id: 'ui.sql.chartKey', params: { detail: key, keys: CHART_KEYS.join(', ') } }
  try {
    return { ok: true, option: clean({ ...raw, series }) as ChartOption }
  } catch (e) {
    if (e instanceof Refused) return { ok: false, code: 'chart.image_refused', id: 'ui.sql.chartImage', params: { detail: e.message } }
    throw e
  }
}

/** 图表类型是否认识 */
export function isChartKind(v: unknown): v is ChartKind {
  return typeof v === 'string' && (CHART_KINDS as readonly string[]).includes(v)
}

/** 读一份视图里的 chart 配置；结构不合法给原因，不把坏形状收进模型 */
export function readChartConfig(raw: unknown): ChartConfigRead {
  if (!isPlain(raw)) return { ok: false, code: 'chart.invalid_shape', id: 'ui.sql.chartConfigBad', params: {} }
  const unknown = Object.keys(raw).find((k) => !CONFIG_KEYS.includes(k))
  if (unknown !== undefined) return { ok: false, code: 'chart.unknown_key', id: 'ui.sql.chartKey', params: { detail: unknown, keys: CONFIG_KEYS.join(', ') } }
  if (raw.echarts !== undefined) {
    const read = readChartOptionValue(raw.echarts)
    if (!read.ok) return read
    return { ok: true, config: { echarts: read.option } }
  }
  const out: ChartConfig = {}
  if (raw.kind !== undefined) {
    if (!isChartKind(raw.kind)) return { ok: false, code: 'chart.invalid_kind', id: 'ui.sql.chartKind', params: { detail: String(raw.kind), types: CHART_KINDS.join(', ') } }
    out.kind = raw.kind
  }
  if (raw.x !== undefined) {
    if (typeof raw.x !== 'string') return { ok: false, code: 'chart.invalid_shape', id: 'ui.sql.chartConfigBad', params: {} }
    const x = raw.x.trim()
    if (x !== '') out.x = x
  }
  if (raw.y !== undefined) {
    if (!Array.isArray(raw.y) || raw.y.some((v) => typeof v !== 'string')) return { ok: false, code: 'chart.invalid_shape', id: 'ui.sql.chartConfigBad', params: {} }
    const y = [...new Set(raw.y.map((v) => v.trim()).filter((v) => v !== ''))]
    if (y.length > 0) out.y = y
  }
  if (raw.horizontal !== undefined) {
    if (typeof raw.horizontal !== 'boolean') return { ok: false, code: 'chart.invalid_shape', id: 'ui.sql.chartConfigBad', params: {} }
    if (raw.horizontal) out.horizontal = true
  }
  if (raw.stack !== undefined) {
    if (typeof raw.stack !== 'boolean') return { ok: false, code: 'chart.invalid_shape', id: 'ui.sql.chartConfigBad', params: {} }
    if (raw.stack) out.stack = true
  }
  return { ok: true, config: out }
}

/** 结构化图表配置的形状校验；高级 `echarts` 同受图表名单管 */
export function canonicalChartConfig(raw: unknown): ChartConfig | null {
  const read = readChartConfig(raw)
  return read.ok ? read.config : null
}

export type ChartProblemCode = 'missing-columns' | 'non-numeric' | 'same-column' | 'pie-one-value' | 'invalid-echarts'

export interface ChartProblem {
  code: ChartProblemCode
  id: MsgId
  params: Record<string, string>
}

type ChartRows = Extract<SqlReply, { status: 'ok' }>

/** 结果 schema 的自动图表配置：第一个类别列作类别，数值列作序列 */
export function autoChartConfigFromSchema(schema: ResultSchema): ChartConfig {
  const cols = chartSchemaOf(schema)
  if (cols.length === 0) return { kind: 'bar' }
  const numeric = cols.filter((c) => c.kind === 'numeric').map((c) => c.name)
  const unknown = cols.filter((c) => c.kind === 'unknown').map((c) => c.name)
  const x = cols.find((c) => c.kind === 'category')?.name ?? cols[0]!.name
  const pool = numeric.length > 0 ? numeric : unknown
  const y = pool.filter((name) => name !== x)
  return { kind: 'bar', ...(x !== '' ? { x } : {}), ...(y.length > 0 ? { y } : {}) }
}

export function autoChartConfig(reply: ChartRows | null | undefined): ChartConfig {
  return autoChartConfigFromSchema(resultSchemaOf(reply))
}

export interface ChartPlan {
  kind: ChartKind
  x?: string
  y: string[]
  horizontal: boolean
  stack: boolean
}

/**
 * 把用户配置与结果 schema 对成「能画的那一份」，同时把坏配置变成显式诊断。
 *
 * 没写列＝自动；写了但不合当前结果＝保留配置本身不动，渲染时给可渲染的退路并报问题。
 */
export function resolveChartConfig(config: ChartConfig | undefined, schema: ResultSchema): { plan: ChartPlan; problems: ChartProblem[] } {
  const cols = chartSchemaOf(schema)
  const kinds = new Map<string, ColumnMeta['kind']>(cols.map((c) => [c.name, c.kind]))
  const auto = autoChartConfigFromSchema(schema)
  const autoY = auto.y ?? []
  const kind: ChartKind = config?.kind ?? 'bar'
  const problems: ChartProblem[] = []
  let x: string | undefined

  if (config?.x !== undefined) {
    if (kinds.has(config.x)) x = config.x
    else problems.push({ code: 'missing-columns', id: 'ui.sql.chartMissingColumns', params: { columns: config.x } })
  }
  if (x === undefined) {
    if (kind === 'scatter') {
      const pick = cols.find((c) => (c.kind === 'numeric' || c.kind === 'unknown') && !autoY.includes(c.name)) ?? cols.find((c) => c.kind === 'numeric' || c.kind === 'unknown')
      x = pick?.name
    } else {
      x = auto.x
    }
  }

  const explicitY = config?.y !== undefined && config.y.length > 0
  let y: string[]
  if (config?.y !== undefined && config.y.length > 0) {
    const missing = [...new Set(config.y.filter((c) => !kinds.has(c)))]
    if (missing.length > 0) problems.push({ code: 'missing-columns', id: 'ui.sql.chartMissingColumns', params: { columns: missing.join(', ') } })
    y = [...new Set(config.y.filter((c) => kinds.has(c)))]
  } else {
    y = [...autoY]
  }
  if (y.length === 0) y = [...autoY]

  if (kind === 'scatter' && x !== undefined && kinds.get(x) === 'category') {
    problems.push({ code: 'non-numeric', id: 'ui.sql.chartScatterNumeric', params: {} })
    const pick = cols.find((c) => (c.kind === 'numeric' || c.kind === 'unknown') && c.name !== x && !y.includes(c.name)) ?? cols.find((c) => c.kind === 'numeric' || c.kind === 'unknown')
    if (pick !== undefined) x = pick.name
  }
  if (x !== undefined && y.includes(x)) {
    if (explicitY) problems.push({ code: 'same-column', id: 'ui.sql.chartSameColumn', params: { column: x } })
    y = y.filter((c) => c !== x)
    if (y.length === 0) y = autoY.filter((c) => c !== x)
  }
  const badY = y.filter((c) => kinds.get(c) === 'category')
  if (badY.length > 0) {
    problems.push({ code: 'non-numeric', id: 'ui.sql.chartNonNumeric', params: { columns: badY.join(', ') } })
    y = y.filter((c) => kinds.get(c) !== 'category')
    if (y.length === 0) y = autoY.filter((c) => kinds.get(c) !== 'category' && c !== x)
  }
  if (kind === 'pie') {
    if (explicitY && y.length !== 1) problems.push({ code: 'pie-one-value', id: 'ui.sql.chartPieOneValue', params: {} })
    y = y.slice(0, 1)
    if (x !== undefined && y.includes(x)) x = cols.find((c) => c.name !== y[0])?.name
  }

  return {
    plan: {
      kind,
      ...(x !== undefined ? { x } : {}),
      y,
      horizontal: kind === 'bar' && config?.horizontal === true,
      stack: (kind === 'bar' || kind === 'line' || kind === 'area') && config?.stack === true,
    },
    problems,
  }
}

/** 配置对当前结果有什么毛病；AI 写配置与设置面板预览共用这一份判据 */
export function chartProblemsOf(config: ChartConfig | undefined, schema: ResultSchema): ChartProblem[] {
  if (config?.echarts !== undefined) {
    const read = readChartOptionValue(config.echarts)
    return read.ok ? [] : [{ code: 'invalid-echarts', id: read.id, params: read.params }]
  }
  return resolveChartConfig(config, schema).problems
}

export interface CompiledChart {
  reply: ChartRows
  option: ChartOption
  problems: ChartProblem[]
}

/**
 * 把配置 + 查询结果编译成渲染器输入。
 *
 * `echarts` 在时整份接管；否则按 kind/x/y 投影结果列（保留 id 供点击）并生成 series。
 */
export function compileChartOption(
  config: ChartConfig | undefined,
  reply: ChartRows,
  schema: ResultSchema = resultSchemaOf(reply),
): CompiledChart {
  if (config?.echarts !== undefined) {
    const read = readChartOptionValue(config.echarts)
    if (read.ok) return { reply, option: read.option, problems: [] }
    const fallback = compileBasic(undefined, reply, schema)
    return { ...fallback, problems: [{ code: 'invalid-echarts', id: read.id, params: read.params }] }
  }
  return compileBasic(config, reply, schema)
}

function compileBasic(config: ChartConfig | undefined, reply: ChartRows, schema: ResultSchema): CompiledChart {
  const { plan, problems } = resolveChartConfig(config, schema)
  const type = plan.kind === 'area' ? 'line' : plan.kind
  const series = (plan.y.length > 0 ? plan.y : ['']).map(() => ({
    type,
    ...(plan.kind === 'area' ? { areaStyle: {} } : {}),
    ...(plan.stack ? { stack: 'total' } : {}),
  }))
  let outReply = reply
  if (plan.x !== undefined && plan.y.length > 0) {
    const columns = [
      ...(reply.columns.includes(SQL_ID_COLUMN) ? [SQL_ID_COLUMN] : []),
      plan.x,
      ...plan.y.filter((c) => c !== plan.x),
    ]
    const indexes = columns.map((c) => reply.columns.indexOf(c))
    outReply = {
      ...reply,
      columns,
      rows: reply.rows.map((row) => indexes.map((i) => row[i] ?? null)),
    }
  }
  const option: ChartOption = { series }
  if (plan.horizontal) option.xAxis = { type: 'value' }
  return { reply: outReply, option, problems }
}

const INK = 'var(--ui-text)'
const MUTED = 'var(--ui-text-tertiary)'
const HAIR = 'var(--ui-border-subtle)'
const SURFACE = 'var(--ui-surface)'
const PALETTE = [
  'var(--ui-chart-1)',
  'var(--ui-chart-2)',
  'var(--ui-chart-3)',
  'var(--ui-chart-4)',
  'var(--ui-chart-5)',
  'var(--ui-chart-6)',
  'var(--ui-chart-7)',
  'var(--ui-chart-8)',
]

const AXIS: Record<'category' | 'value', Plain> = {
  category: { type: 'category', axisLine: { lineStyle: { color: HAIR } }, axisTick: { show: false }, axisLabel: { color: MUTED }, splitLine: { show: false } },
  value: { type: 'value', axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: MUTED }, splitLine: { lineStyle: { color: HAIR } } },
}

/** 悬停时引擎会把颜色调亮一档，可它认不出 `var()`，调出来是空，图形就没了：关掉，靠底色带与浮窗提示 */
const STEADY: Plain = { emphasis: { disabled: true } }

function seriesOf(raw: Plain, across: boolean, crowded: boolean): Plain {
  const s = { ...raw, ...STEADY }
  if (s.type === 'bar') {
    // 堆叠的段中间没有「末端」，只留一道缝；单独的柱子圆在离基线远的那头
    const style = s.stack === undefined ? { borderRadius: across ? [0, 4, 4, 0] : [4, 4, 0, 0] } : { borderColor: SURFACE, borderWidth: 1 }
    return fill({ barMaxWidth: 24, itemStyle: style }, s)
  }
  if (s.type === 'line') {
    const ring = { borderColor: SURFACE, borderWidth: 2 }
    const line = fill({ lineStyle: { width: 2 }, symbol: 'circle', symbolSize: 8, showSymbol: !crowded, itemStyle: ring }, s)
    return isPlain(s.areaStyle) ? { ...line, areaStyle: fill({ opacity: 0.1 }, s.areaStyle) } : line
  }
  if (s.type === 'pie') {
    return fill(
      { radius: ['48%', '72%'], itemStyle: { borderColor: SURFACE, borderWidth: 2 }, label: { color: INK, alignTo: 'edge', edgeDistance: 8 }, labelLine: { lineStyle: { color: HAIR } } },
      s,
    )
  }
  return fill({ symbolSize: 9, itemStyle: { borderColor: SURFACE, borderWidth: 1 } }, s)
}

/** 配置＋结果 → 交给 ECharts 的完整配置；`ids` 与每一行对应，点图形打开那一块 */
export function chartOptionOf(
  option: ChartOption,
  reply: Extract<SqlReply, { status: 'ok' }>,
  look: { font: string; still: boolean },
): { option: ChartOption; ids: SqlCell[] } {
  const idAt = reply.columns.indexOf(SQL_ID_COLUMN)
  const strip = <T>(row: readonly T[]): T[] => row.filter((_, i) => i !== idAt)
  const series = option.series as Plain[]
  const flat = series.some((s) => s.type !== 'pie')
  const typeOf = (axis: unknown): unknown => (isPlain(axis) ? axis.type : undefined)
  // 横着的柱子：只写 `"xAxis": {"type": "value"}` 就够，另一根轴跟着换
  const across = flat && (typeOf(option.xAxis) === 'value' ? typeOf(option.yAxis) !== 'value' : typeOf(option.yAxis) === 'category')
  const points = series.every((s) => s.type === 'scatter') && typeof reply.rows[0]?.[idAt === 0 ? 1 : 0] === 'number'
  const named = flat && series.length > 1
  const head = option.title !== undefined
  const top = (head ? 32 : 8) + (named ? 28 : 8)
  const { title, legend, tooltip, grid, xAxis, yAxis, color, animation } = option
  return {
    ids: idAt < 0 ? [] : reply.rows.map((r) => r[idAt] ?? null),
    option: {
      animation: look.still ? false : (animation ?? true),
      animationDuration: 200,
      animationDurationUpdate: 200,
      textStyle: { fontFamily: look.font, color: INK },
      // 只有一组数时用正文的墨色：一种颜色不需要图例，也不抢眼
      color: color ?? (flat && !named ? [INK] : PALETTE),
      dataset: { source: [strip(reply.columns), ...reply.rows.map(strip)] },
      ...(head ? { title: fillEach({ left: 0, top: 0, textStyle: { color: INK, fontSize: 14, fontWeight: 600 }, subtextStyle: { color: MUTED } }, title) } : {}),
      ...(legend !== undefined || named
        ? { legend: fillEach({ top: head ? 28 : 0, left: 0, icon: 'roundRect', itemWidth: 10, itemHeight: 10, itemGap: 16, textStyle: { color: 'var(--ui-text-secondary)' } }, legend) }
        : {}),
      tooltip: {
        ...fill(
          {
            trigger: flat && !points ? 'axis' : 'item',
            backgroundColor: 'var(--ui-surface-raised)',
            borderColor: 'var(--ui-border)',
            borderWidth: 1,
            textStyle: { color: INK, fontSize: 12 },
            axisPointer: { type: series.some((s) => s.type === 'bar') ? 'shadow' : 'line', lineStyle: { color: MUTED }, shadowStyle: { color: 'var(--ui-bg-hover)' } },
          },
          tooltip,
        ),
        // 画在图里而不是拼 HTML：名字来自笔记，里面的标签只能是字
        renderMode: 'richText',
        confine: true,
      },
      ...(flat
        ? {
            grid: fillEach({ left: 4, right: 12, top, bottom: 4, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' }, grid),
            xAxis: fillEach(AXIS[across || points ? 'value' : 'category'], xAxis),
            yAxis: fillEach(across ? { ...AXIS.category, inverse: true } : AXIS.value, yAxis),
          }
        : {}),
      series: series.map((s) => seriesOf(s, across, reply.rows.length > 40)),
    },
  }
}
