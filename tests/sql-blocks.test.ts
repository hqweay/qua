import test from 'node:test'
import assert from 'node:assert/strict'
import { SQL_QUERY_TEMPLATE, canonicalSqlQuerySpec, isSqlQuerySpec, isSqlValues, type SqlReply } from '../src/core/query/sql.ts'
import { sqlControlsOf, sqlValueOf, type SqlField } from '../src/core/query/sql-controls.ts'
import {
  autoChartConfig,
  autoChartConfigFromSchema,
  canonicalChartConfig,
  chartOptionOf,
  chartProblemsOf,
  compileChartOption,
  readChartConfig,
  readChartOptionValue,
} from '../src/core/query/sql-chart.ts'
import { resultSchemaOf } from '../src/core/query/sql-schema.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'
import { BINDINGS } from '../src/core/infra/bindings.ts'
import { isSelfOnlyChange, mergeChangeScopes } from '../src/core/model/change-scope.ts'

const ok = (columns: string[], rows: (string | number | null)[][]) =>
  ({ status: 'ok', columns, rows, total: rows.length, exact: true }) as Extract<SqlReply, { status: 'ok' }>
const read = (o: unknown) => readChartOptionValue(o)
const look = { font: 'x', still: false }
/** 走一遍「读配置 → 补全」，取出要看的那几格 */
const drawn = (o: unknown, r = ok(['月', '数'], [['1', 2], ['2', 3]])): Record<string, any> => {
  const got = read(o)
  assert.ok(got.ok, JSON.stringify(got))
  return chartOptionOf(got.option, r, look).option
}

test('SQL 源只有 sql + params：默认值不靠源码注释，图表配置不混进 SQL', () => {
  assert.deepEqual(canonicalSqlQuerySpec({ kind: 'sql', sql: `  ${SQL_QUERY_TEMPLATE}\n`, params: { 作者: '鲁迅', 空: '' } }), {
    kind: 'sql',
    sql: SQL_QUERY_TEMPLATE,
    params: { 空: '', 作者: '鲁迅' },
  })
  assert.equal(isSqlQuerySpec({ kind: 'sql', sql: 'select 1' }), true)
  assert.equal(isSqlQuerySpec({ where: { any: [] } }), false)
  assert.equal(canonicalSqlQuerySpec({ kind: 'sql', sql: 'select 1', params: { bad: 2 } }), null, '坏参数被写闸拒绝')
  assert.ok(readChartOptionValue({ series: [{ type: 'bar' }] }).ok)
})

test('SQL 重查过滤：只动自己那块（改标题）不重查；别的块、结构、整库通知都要重查', () => {
  assert.equal(isSelfOnlyChange({ ids: ['q1'] }, 'q1'), true)
  assert.equal(isSelfOnlyChange({ ids: ['q1'], structural: false }, 'q1'), true)
  assert.equal(isSelfOnlyChange({ ids: ['q1', 'q2'] }, 'q1'), false)
  assert.equal(isSelfOnlyChange({ ids: ['n1'] }, 'q1'), false)
  assert.equal(isSelfOnlyChange({ ids: [] }, 'q1'), false)
  assert.equal(isSelfOnlyChange({}, 'q1'), false)
  assert.equal(isSelfOnlyChange({ ids: ['q1'], structural: true }, 'q1'), false)

  let pending = mergeChangeScopes(null, { ids: ['q1'] })
  pending = mergeChangeScopes(pending, { ids: ['n1'] })
  assert.deepEqual(pending, { ids: ['q1', 'n1'] })
  pending = mergeChangeScopes(pending, { ids: ['n1'], structural: true })
  assert.deepEqual(pending, { ids: ['q1', 'n1'], structural: true })
  // 整库通知（拿不到 id）覆盖掉先前按 id 缩小的范围
  assert.deepEqual(mergeChangeScopes(pending, { structural: true }), { structural: true })
  assert.deepEqual(mergeChangeScopes({ ids: ['a'] }, { ids: ['b'], structural: false }), { ids: ['a', 'b'] })
})

test('系统属性写闸：`_query` 接受条件源与 SQL 源，仍拒坏形状', () => {
  assert.equal(systemPropViolation('_query', { where: { any: [] } }), null)
  assert.equal(systemPropViolation('_query', { kind: 'sql', sql: 'select 1' }), null)
  assert.equal(systemPropViolation('_query', { kind: 'sql', sql: 42 }), 'invalid value for system prop "_query"')
})

test('斜杠只有一个 SQL 查询入口；图表是查询块的视图，不是第二个建块入口', () => {
  const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object'
  const specOf = (b: (typeof BINDINGS)[number]) => {
    if (!record(b.args) || !record(b.args.spec)) return null
    return {
      kind: typeof b.args.spec.kind === 'string' ? b.args.spec.kind : undefined,
      sql: typeof b.args.spec.sql === 'string' ? b.args.spec.sql : undefined,
    }
  }
  const slash = BINDINGS.filter((b) => b.kind === 'slash' && b.command === 'core.query/insert' && specOf(b)?.kind === 'sql')
  assert.equal(slash.length, 1, '只有一个 SQL 查询入口')
  assert.equal(BINDINGS.some((b) => record(b.args) && b.args.view === 'chart'), false)
  const plain = slash.find((b) => specOf(b)?.sql === SQL_QUERY_TEMPLATE)
  assert.ok(plain)
  assert.equal(specOf(plain)?.kind, 'sql')
  for (const keyword of ['chart', 'echarts', 'graph', 'plot', 'ai', 'ask']) assert.ok(plain.keywords.includes(keyword))
  assert.equal(BINDINGS.some((b) => JSON.stringify(b.args ?? {}).includes('qua-sql')), false)
})

test('控件由名字推出：同名字段跟类型走，起止跟着字段，认不出给输入框', () => {
  const fields: Record<string, SqlField> = {
    状态: { kind: 'select', options: [{ value: '在读', label: '在读' }] },
    完成: { kind: 'checkbox', options: [{ value: 1, label: '是' }, { value: 0, label: '否' }] },
    评分: { kind: 'number', options: [] },
    出版: { kind: 'date', options: [] },
    作者: { kind: 'text', options: [] },
  }
  const names = ['状态', '完成', '评分', '评分起', '评分_max', '出版止', '作者', '标签', '开始日期', '日期从', '关键词', '作者起']
  const got = sqlControlsOf(`SELECT ${names.map((n) => `:${n}`).join()}, :今天, :page, '12:30', ?`, (n) => fields[n] ?? null)
  assert.deepEqual(
    got.map((c) => [c.name, c.input]),
    [['状态', 'choice'], ['完成', 'choice'], ['评分', 'number'], ['评分起', 'number'], ['评分_max', 'number'], ['出版止', 'date'], ['作者', 'lookup'], ['标签', 'lookup'], ['开始日期', 'date'], ['日期从', 'date'], ['关键词', 'text'], ['作者起', 'text']],
  )
  const value = (name: string, input: 'choice' | 'number' | 'text', text: string) => sqlValueOf({ name, input }, text, fields[name]?.options ?? [])
  assert.equal(value('完成', 'choice', '0'), 0, "0 要当数绑，'0' 与 0 在 SQL 里不相等")
  assert.deepEqual([value('评分', 'number', '8.5'), value('评分', 'number', '八'), value('关键词', 'text', ''), value('关键词', 'text', '9')], [8.5, null, null, '9'])
})

test('过进程边界的值只放字符串、数和空', () => {
  assert.ok(isSqlValues({ a: 1, b: 'x', c: null }))
  for (const bad of [undefined, null, [], { a: {} }, { a: NaN }, { a: 'x'.repeat(1001) }, Object.fromEntries(Array.from({ length: 41 }, (_, i) => [i, 1]))])
    assert.equal(isSqlValues(bad), false)
})

test('结构化图表配置：按列自动推断、编译成渲染器选项、高级 echarts 整份接管', () => {
  const r = ok(['id', '月份', '笔记', '任务'], [['a', '一月', 42, 18], ['b', '二月', 88, 35]])
  assert.deepEqual(autoChartConfig(r), { kind: 'bar', x: '月份', y: ['笔记', '任务'] })
  const bar = compileChartOption({ kind: 'bar', x: '月份', y: ['任务'], horizontal: true, stack: true }, r)
  assert.deepEqual(bar.reply.columns, ['id', '月份', '任务'])
  assert.deepEqual(bar.reply.rows, [['a', '一月', 18], ['b', '二月', 35]])
  assert.equal((bar.option.xAxis as { type?: string }).type, 'value')
  assert.equal((bar.option.series as { type: string; stack?: string }[])[0]!.type, 'bar')
  assert.equal((bar.option.series as { type: string; stack?: string }[])[0]!.stack, 'total')
  const area = compileChartOption({ kind: 'area', x: '月份', y: ['笔记', '任务'], stack: true }, r)
  assert.equal((area.option.series as { type: string; areaStyle?: object; stack?: string }[]).length, 2)
  assert.deepEqual((area.option.series as { type: string; areaStyle?: object; stack?: string }[])[0]!.areaStyle, {})
  assert.equal((area.option.series as { type: string; stack?: string }[])[0]!.type, 'line')
  const adv = compileChartOption({ echarts: { series: [{ type: 'pie' }] } }, r)
  assert.equal(adv.reply, r)
  assert.deepEqual((adv.option.series as { type: string }[])[0], { type: 'pie' })
  assert.deepEqual(adv.problems, [])
  const exclusive = compileChartOption(
    { kind: 'bar', x: '月份', y: ['任务'], stack: true, echarts: { title: { text: 't' }, series: [{ type: 'line' }] } },
    r,
  )
  assert.equal(exclusive.reply, r)
  assert.equal((exclusive.option.title as { text?: string }).text, 't')
  assert.equal((exclusive.option.series as { type: string }[])[0]!.type, 'line')
  assert.equal('xAxis' in exclusive.option, false)
  assert.deepEqual(canonicalChartConfig({ kind: 'line', x: '月份', y: ['笔记', '笔记', ''], horizontal: true }), {
    kind: 'line',
    x: '月份',
    y: ['笔记'],
    horizontal: true,
  })
  assert.deepEqual(canonicalChartConfig({ echarts: { series: [{ type: 'bar' }] }, kind: 'line', x: '月份' }), {
    echarts: { series: [{ type: 'bar' }] },
  })
  assert.equal(canonicalChartConfig({ option: { series: [{ type: 'bar' }] } }), null, '旧的 option 字段作废')
  assert.equal(canonicalChartConfig({ kind: 'line', echarts: { series: [{ type: 'map' }] } }), null)
  assert.equal(readChartConfig({ kind: 'line', y: ['a'] }).ok, true)
  assert.equal(readChartConfig({ kind: 'mountain' }).ok, false)
  assert.equal(readChartConfig({ kind: 'line', y: 'a' }).ok, false)
})

test('结果列 schema：数值 / 类别 / 未知只看可见的值，自动配置与校验共用', () => {
  const reply = ok(
    ['id', '月份', '笔记', '空', '混'],
    [['a', '一月', 42, null, 'x'], ['b', '二月', 18, null, 3]],
  )
  const schema = resultSchemaOf(reply)
  assert.deepEqual(schema, [
    { name: 'id', kind: 'category' },
    { name: '月份', kind: 'category' },
    { name: '笔记', kind: 'numeric' },
    { name: '空', kind: 'unknown' },
    { name: '混', kind: 'category' },
  ])
  assert.deepEqual(autoChartConfigFromSchema(schema), { kind: 'bar', x: '月份', y: ['笔记'] })
  assert.deepEqual(autoChartConfigFromSchema(resultSchemaOf(ok(['a', 'b'], []))), { kind: 'bar', x: 'a', y: ['b'] }, '空结果只给 unknown，不猜数值')
})

test('图表校验：无效列、饼图单值、散点数值、同列都给出诊断且仍有可渲染退路', () => {
  const r = ok(['id', '月份', '笔记', '任务'], [['a', '一月', 42, 18], ['b', '二月', 88, 35]])
  const missing = compileChartOption({ kind: 'bar', x: '不存在', y: ['任务', '也没有'] }, r)
  assert.deepEqual(missing.problems.map((p) => [p.code, p.params.columns]), [
    ['missing-columns', '不存在'],
    ['missing-columns', '也没有'],
  ])
  assert.deepEqual(missing.reply.columns, ['id', '月份', '任务'])
  const pie = compileChartOption({ kind: 'pie', x: '月份', y: ['笔记', '任务'] }, r)
  assert.deepEqual(pie.problems.map((p) => p.code), ['pie-one-value'])
  assert.equal((pie.option.series as unknown[]).length, 1)
  const autoPie = compileChartOption({ kind: 'pie' }, r)
  assert.deepEqual(autoPie.problems, [], '没写列时自动配置对饼图也只取一个值')
  assert.equal((autoPie.option.series as unknown[]).length, 1)
  const scatterX = compileChartOption({ kind: 'scatter', x: '月份', y: ['笔记'] }, r)
  assert.deepEqual(scatterX.problems.map((p) => [p.code, p.id]), [['non-numeric', 'ui.sql.chartScatterNumeric']])
  assert.deepEqual(scatterX.reply.columns, ['id', '任务', '笔记'])
  const scatterY = compileChartOption({ kind: 'scatter', x: '笔记', y: ['月份'] }, r)
  assert.deepEqual(scatterY.problems.map((p) => [p.code, p.params.columns]), [['non-numeric', '月份']])
  assert.deepEqual(scatterY.reply.columns, ['id', '笔记', '任务'])
  const same = compileChartOption({ kind: 'bar', x: '月份', y: ['月份', '任务'] }, r)
  assert.deepEqual(same.problems.map((p) => [p.code, p.params.column]), [['same-column', '月份']])
  assert.deepEqual(same.reply.columns, ['id', '月份', '任务'])
  assert.deepEqual(chartProblemsOf({ kind: 'pie', y: ['笔记', '任务'] }, resultSchemaOf(r)).map((p) => p.code), ['pie-one-value'])
  assert.deepEqual(chartProblemsOf({ kind: 'scatter', x: '月份', y: ['笔记'] }, resultSchemaOf(r)).map((p) => p.code), ['non-numeric'])
})

test('图表配置：坏在哪说清楚', () => {
  const id = (o: unknown) => { const r = read(o); return r.ok ? 'ok' : r.id }
  assert.equal(id({}), 'ui.sql.chartSeries')
  assert.equal(id([]), 'ui.sql.chartSeries')
  assert.equal(id({ series: [{ type: 'map' }] }), 'ui.sql.chartType')
  assert.equal(id({ series: [{ type: 'bar' }], toolbox: {} }), 'ui.sql.chartKey')
  assert.equal(id({ series: { type: 'bar' } }), 'ok', '只有一组时可以不写方括号')
})

test('图表配置带不进联网图片、链接和 HTML', () => {
  const img = (o: object) => { const r = read({ series: [{ type: 'bar', ...o }] }); return r.ok ? 'ok' : r.id }
  assert.equal(img({ symbol: 'image://https://x/a.png' }), 'ui.sql.chartImage')
  assert.equal(img({ label: { rich: { a: { backgroundColor: { image: 'https://x/a.png' } } } } }), 'ui.sql.chartImage')
  assert.equal(img({ itemStyle: { color: 'URL(https://x#a)' } }), 'ui.sql.chartImage')
  const o = drawn({ title: { text: 't', link: 'https://x', sublink: 'https://x' }, tooltip: { renderMode: 'html', extraCssText: 'x', className: 'x', appendTo: 'body' }, series: [{ type: 'bar' }] })
  assert.equal(JSON.stringify(o).includes('https://x'), false)
  assert.equal(o.tooltip.renderMode, 'richText')
  assert.equal('extraCssText' in o.tooltip || 'className' in o.tooltip || 'appendTo' in o.tooltip, false)
})

test('没写的补齐、写了的不动；id 列不进图，留着点开用', () => {
  const r = ok(['id', '书', '分'], [['a', '围城', 9], ['b', '活着', 8]])
  const got = read({ series: [{ type: 'bar', barMaxWidth: 60 }], yAxis: { min: 5 } })
  assert.ok(got.ok)
  const { option, ids } = chartOptionOf(got.option, r, look) as { option: Record<string, any>; ids: unknown[] }
  assert.deepEqual(ids, ['a', 'b'])
  assert.deepEqual(option.dataset.source, [['书', '分'], ['围城', 9], ['活着', 8]])
  assert.deepEqual([option.xAxis.type, option.yAxis.type, option.yAxis.min, option.series[0].barMaxWidth], ['category', 'value', 5, 60])
  assert.deepEqual(option.color, ['var(--ui-text)'], '一组数用墨色，不占系列色')
})

test('横着的柱子只写一根轴；多组才有图例；饼图没有坐标轴；散点两根都是数', () => {
  const across = drawn({ xAxis: { type: 'value' }, series: [{ type: 'bar' }] })
  assert.deepEqual([across.xAxis.type, across.yAxis.type, across.series[0].itemStyle.borderRadius], ['value', 'category', [0, 4, 4, 0]])
  const two = drawn({ series: [{ type: 'line', areaStyle: {} }, { type: 'line' }] }, ok(['月', 'a', 'b'], [['1', 1, 2]]))
  assert.equal(two.color.length, 8)
  assert.ok(two.legend)
  assert.deepEqual([two.series[0].areaStyle.opacity, two.series[1].areaStyle], [0.1, undefined])
  assert.equal(drawn({ series: [{ type: 'bar' }] }).legend, undefined)
  assert.deepEqual(drawn({ series: [{ type: 'bar', emphasis: { focus: 'series' } }] }).series[0].emphasis, { disabled: true }, '悬停高亮认不出 var()，开着图形会消失')
  const pie = drawn({ series: [{ type: 'pie' }] })
  assert.equal('xAxis' in pie, false)
  const dots = drawn({ series: [{ type: 'scatter' }] }, ok(['长', '分'], [[1, 2]]))
  assert.deepEqual([dots.xAxis.type, dots.yAxis.type, dots.tooltip.trigger], ['value', 'value', 'item'])
})

test('减少动效时图表不动', () => {
  const got = read({ animation: true, series: [{ type: 'bar' }] })
  assert.ok(got.ok)
  assert.equal(chartOptionOf(got.option, ok(['a', 'b'], [['x', 1]]), { font: 'x', still: true }).option.animation, false)
})
