import test from 'node:test'
import assert from 'node:assert/strict'
import { SQL_BLOCK_TEMPLATE, SQL_CHART_TEMPLATE, isSqlValues, type SqlReply } from '../src/core/query/sql.ts'
import { splitSqlSource, withSqlDefaults } from '../src/core/query/sql-source.ts'
import { sqlControlsOf, sqlValueOf, type SqlField } from '../src/core/query/sql-controls.ts'
import { chartOptionOf, readChartOption } from '../src/core/query/sql-chart.ts'

const ok = (columns: string[], rows: (string | number | null)[][]) =>
  ({ status: 'ok', columns, rows, total: rows.length, exact: true }) as Extract<SqlReply, { status: 'ok' }>
const read = (o: unknown) => readChartOption(JSON.stringify(o))
const look = { font: 'x', still: false }
/** 走一遍「读配置 → 补全」，取出要看的那几格 */
const drawn = (o: unknown, r = ok(['月', '数'], [['1', 2], ['2', 3]])): Record<string, any> => {
  const got = read(o)
  assert.ok(got.ok, JSON.stringify(got))
  return chartOptionOf(got.option, r, look).option
}

test('源码拆成查询、图表、默认值；没写的那样就没有', () => {
  assert.deepEqual(splitSqlSource(SQL_BLOCK_TEMPLATE), { sql: SQL_BLOCK_TEMPLATE, chart: null, defaults: new Map() })
  const s = splitSqlSource("-- :作者 = 鲁迅 \n--:空 =\nSELECT 1 -- :不算 = 3\n---\n{ \"series\": [] }\n")
  assert.equal(s.chart, '{ "series": [] }')
  assert.deepEqual([...s.defaults], [['作者', '鲁迅']])
  assert.ok(s.sql.endsWith('= 3\n'))
  assert.equal(splitSqlSource('SELECT 1\n---\nFROM blocks').chart, null, '后面不是 { 就是普通注释')
  assert.ok(readChartOption(splitSqlSource(SQL_CHART_TEMPLATE).chart!).ok, '插入的模板自己要能画')
})

test('存默认值只换开头几行注释，查询与图表一个字不动；反复存不堆行', () => {
  const code = 'SELECT 1\n---\n{ "series": [] }'
  const one = withSqlDefaults(code, new Map([['作者', '鲁 迅\n'], ['空', '']]))
  assert.equal(one, `-- :作者 = 鲁 迅\n${code}`)
  assert.equal(withSqlDefaults(one, new Map([['作者', '老舍']])), `-- :作者 = 老舍\n${code}`)
  assert.equal(withSqlDefaults(one, new Map()), code)
  assert.deepEqual([...splitSqlSource(one).defaults], [['作者', '鲁 迅']])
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

test('图表配置：坏在哪说清楚', () => {
  const id = (o: unknown) => { const r = read(o); return r.ok ? 'ok' : r.id }
  assert.equal(readChartOption('{ series: 1 }').ok, false)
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
