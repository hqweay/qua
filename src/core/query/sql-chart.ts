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
