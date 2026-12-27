/**
 * SQL 块里的图表配置：一段 ECharts 的 JSON，数据由查询结果填。
 *
 * 配置来自笔记，可能是别人写的，所以按名单收：只认这几种图与这几格，不收图片地址
 * （会去联网）、链接与 HTML。没写的部分在这里补成统一的样子；写了的以写的为准。
 *
 * 颜色一律写成 `var(--ui-*)`：图画成 SVG，换亮暗只换 CSS，不用重画。
 */
import type { MsgId } from '../infra/msg.ts'
import { SQL_ID_COLUMN, type SqlCell, type SqlReply } from './sql.ts'

export const CHART_SERIES: readonly string[] = ['bar', 'line', 'pie', 'scatter']
const CHART_KEYS: readonly string[] = ['title', 'legend', 'tooltip', 'grid', 'xAxis', 'yAxis', 'series', 'color', 'animation']
/** 能带出链接、样式或 HTML 的格子：丢掉，不为它们报错 */
const DROPPED = new Set(['link', 'sublink', 'target', 'subtarget', 'renderMode', 'extraCssText', 'className', 'appendTo', 'appendToBody', '__proto__'])

export type ChartOption = Record<string, unknown>
export type ChartRead = { ok: true; option: ChartOption } | { ok: false; id: MsgId; params: Record<string, string> }

/** 基础图表类型：结构化配置只让用户选这些，ECharts 细节留在高级 option */
export const CHART_KINDS = ['bar', 'line', 'area', 'pie', 'scatter'] as const
export type ChartKind = (typeof CHART_KINDS)[number]

/** chart 视图的结构化配置；`option` 是可选的高级逃生口（存在时覆盖基础选项） */
export interface ChartConfig {
  kind?: ChartKind
  /** 类别列 / X 轴列 */
  x?: string
  /** 数值列 / Y 轴列（可多选） */
  y?: string[]
  horizontal?: boolean
  stack?: boolean
  option?: ChartOption
}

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

/** 校验一份结构化图表配置（视图配置里的逃生口）；不认的键/类型给同一句人话 */
export function readChartOptionValue(value: unknown): ChartRead {
  const raw = value
  const series = isPlain(raw) ? (Array.isArray(raw.series) ? raw.series : [raw.series]) : []
  if (!isPlain(raw) || !series.every(isPlain)) return { ok: false, id: 'ui.sql.chartSeries', params: { types: CHART_SERIES.join(', ') } }
  const type = series.find((s) => !CHART_SERIES.includes(String(s.type)))
  if (type) return { ok: false, id: 'ui.sql.chartType', params: { detail: String(type.type), types: CHART_SERIES.join(', ') } }
  const key = Object.keys(raw).find((k) => !CHART_KEYS.includes(k))
  if (key !== undefined) return { ok: false, id: 'ui.sql.chartKey', params: { detail: key, keys: CHART_KEYS.join(', ') } }
  try {
    return { ok: true, option: clean({ ...raw, series }) as ChartOption }
  } catch (e) {
    if (e instanceof Refused) return { ok: false, id: 'ui.sql.chartImage', params: { detail: e.message } }
    throw e
  }
}

/** 兼容旧的 JSON 文本入口（测试与旧模板）；新视图配置直接存对象 */
export function readChartOption(json: string): ChartRead {
  try {
    return readChartOptionValue(JSON.parse(json))
  } catch (e) {
    return { ok: false, id: 'ui.sql.chartJson', params: { detail: e instanceof Error ? e.message : '' } }
  }
}

/** 图表类型是否认识 */
export function isChartKind(v: unknown): v is ChartKind {
  return typeof v === 'string' && (CHART_KINDS as readonly string[]).includes(v)
}

/** 结构化图表配置的形状校验；高级 option 同受图表名单管 */
export function canonicalChartConfig(raw: unknown): ChartConfig | null {
  if (!isPlain(raw)) return null
  const out: ChartConfig = {}
  if (isChartKind(raw.kind)) out.kind = raw.kind
  if (typeof raw.x === 'string' && raw.x.trim() !== '') out.x = raw.x
  if (Array.isArray(raw.y)) {
    const y = [...new Set(raw.y.filter((v): v is string => typeof v === 'string' && v.trim() !== ''))]
    if (y.length > 0) out.y = y
  }
  if (raw.horizontal === true) out.horizontal = true
  if (raw.stack === true) out.stack = true
  if (raw.option !== undefined) {
    const read = readChartOptionValue(raw.option)
    if (!read.ok) return null
    out.option = read.option
  }
  return out
}

type ChartRows = Extract<SqlReply, { status: 'ok' }>

/** 没有显式配置时从结果列推出最小可用配置：第一个非数值列作类别列，数值列作序列 */
export function autoChartConfig(reply: ChartRows | null | undefined): ChartConfig {
  if (!reply || reply.status !== 'ok') return { kind: 'bar' }
  const cols = reply.columns.filter((c) => c !== SQL_ID_COLUMN)
  if (cols.length === 0) return { kind: 'bar' }
  const numeric = new Set<string>()
  for (const col of cols) {
    const at = reply.columns.indexOf(col)
    const values = reply.rows.map((r) => r[at]).filter((v) => v !== null && v !== undefined)
    if (values.length > 0 && values.every((v) => typeof v === 'number')) numeric.add(col)
  }
  const x = cols.find((c) => !numeric.has(c)) ?? cols[0]!
  const y = cols.filter((c) => c !== x && (numeric.size === 0 || numeric.has(c)))
  return { kind: 'bar', ...(x !== '' ? { x } : {}), ...(y.length > 0 ? { y } : {}) }
}

export interface CompiledChart {
  reply: ChartRows
  option: ChartOption
}

/**
 * 把结构化配置 + 查询结果编译成图表渲染器的输入。
 *
 * `option` 存在时直接接管（高级逃生口）；否则按 kind/x/y 投影结果列（保留 id 列供点击），
 * 再生成对应 series——渲染器仍走 `chartOptionOf`，不在这里拼 ECharts 细节。
 */
export function compileChartOption(config: ChartConfig | undefined, reply: ChartRows): CompiledChart {
  const auto = autoChartConfig(reply)
  const available = new Set(reply.columns.filter((c) => c !== SQL_ID_COLUMN))
  const x = config?.x && available.has(config.x) ? config.x : auto.x
  let ys = (config?.y ?? []).filter((c) => available.has(c) && c !== x)
  if (ys.length === 0) ys = (auto.y ?? []).filter((c) => c !== x && available.has(c))
  const kind = config?.kind ?? auto.kind ?? 'bar'
  const type = kind === 'area' ? 'line' : kind
  const baseSeries = (ys.length > 0 ? ys : ['']).map(() => ({
    type,
    ...(kind === 'area' ? { areaStyle: {} } : {}),
    ...(config?.stack && kind !== 'pie' && kind !== 'scatter' ? { stack: 'total' } : {}),
  }))
  const explicit = config?.x !== undefined || (config?.y !== undefined && config.y.length > 0)
  // 有高级 option 且没显式选列时保留原始列序（旧配置的 dataset 约定）；显式选列则投影给基础与高级共用
  let outReply = reply
  if (x !== undefined && ys.length > 0 && (explicit || !config?.option)) {
    const columns = [
      ...(reply.columns.includes(SQL_ID_COLUMN) ? [SQL_ID_COLUMN] : []),
      x,
      ...ys.filter((c) => c !== x),
    ]
    const indexes = columns.map((c) => reply.columns.indexOf(c))
    outReply = {
      ...reply,
      columns,
      rows: reply.rows.map((row) => indexes.map((i) => row[i] ?? null)),
    }
  }
  let option: ChartOption = { series: baseSeries }
  if (config?.horizontal && kind === 'bar') option.xAxis = { type: 'value' }
  if (config?.option) {
    const over = config.option
    const merged = fill(option, over)
    if (Array.isArray(over.series)) {
      merged.series = over.series.map((s, i) => fill(baseSeries[i] ?? {}, s))
    }
    option = merged
  }
  return { reply: outReply, option }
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
