import test from 'node:test'
import assert from 'node:assert/strict'
import { sqlCountText } from '../src/view/editor/code-projections/sql.ts'
import { sqlBarsOf, sqlCardsOf, sqlCellText, sqlColumnName, sqlTableOf } from '../src/view/editor/code-projections/sql-result.ts'
import { codeLangHasLoader } from '../src/view/editor/code-island.ts'
import { parseSqlReply, SQL_BLOCK_LANG, type SqlReply } from '../src/core/query/sql.ts'
import { visibleRowHeight, SQL_BODY_H } from '../src/view/editor/block-dom.ts'
import { mkBlock } from '../src/core/index.ts'

const ok = (columns: string[], rows: (string | number | null)[][], total = rows.length, exact = true) =>
  ({ status: 'ok', columns, rows, total, exact }) as Extract<SqlReply, { status: 'ok' }>

test('id 列当地址收起来；只查了它一列时照画，不给空表', () => {
  const t = sqlTableOf(ok(['id', '书名', '评分'], [['a', '围城', 9], ['b', '活着', null]]))
  assert.deepEqual([t.idAt, t.columns.map((c) => [c.label, c.numeric])], [0, [['书名', false], ['评分', true]]])
  assert.deepEqual(sqlTableOf(ok(['id'], [['a']])).columns.map((c) => c.label), ['id'])
})

test('全空的列不当数字列', () => {
  assert.equal(sqlTableOf(ok(['x'], [[null]])).columns[0]!.numeric, false)
})

test('列名末尾括号是单位；没起别名的表达式不算', () => {
  for (const [name, label, unit] of [['笔记总数(篇)', '笔记总数', '篇'], ['完成率（%）', '完成率', '%'], ['Done (%)', 'Done', '%']])
    assert.deepEqual(sqlColumnName(name!), { label, unit })
  for (const raw of ['count(*)', 'count(id)', 'max(评分)', 'round(avg(x), 2)', '评分', '(%)'])
    assert.deepEqual(sqlColumnName(raw), { label: raw, unit: '' })
})

test('一行全是数才画卡片；百分比并进左边那张，左边没有或已占就自成一张', () => {
  const cards = sqlCardsOf(ok(['任务(个)', '完成率(%)', '逾期率(%)'], [[250, 78, 2]]))!
  assert.deepEqual(cards.map((c) => [c.label, c.value, c.unit, c.percentLabel, c.percent]), [['任务', 250, '个', '完成率', 78], ['逾期率', 2, '%', '', 2]])
  assert.deepEqual(sqlCardsOf(ok(['完成率(%)', '进度(%)'], [[78, 5]]))!.map((c) => c.label), ['完成率', '进度'])
  assert.deepEqual(sqlCardsOf(ok(['任务', '完成率(%)'], [[0, null]]))!.map((c) => [c.value, c.percentLabel, c.percent]), [[0, '完成率', null]])
})

test('有名称、有 id、多行、全空或只画出一部分时都照表画', () => {
  for (const r of [
    ok(['名称', '数'], [['a', 1]]),
    ok(['id', '数'], [['a', 1]]),
    ok(['数'], [[1], [2]]),
    ok(['数'], [[null]]),
    ok(['数'], [[1]], 9),
    ok(['数'], []),
  ]) assert.equal(sqlCardsOf(r), null)
})

test('占比条：百分比按 100，名称＋数量按最大值；带负数、带 id、多列都不画', () => {
  const bar = (r: ReturnType<typeof ok>, at: number) => {
    const { columns } = sqlTableOf(r)
    const f = sqlBarsOf(r, columns, columns.find((c) => c.at === at)!)
    return f && r.rows.map((x) => f(x[at]!))
  }
  assert.deepEqual(bar(ok(['领域', '条数'], [['a', 40], ['b', 10], ['c', null]]), 1), [1, 0.25, 0])
  assert.deepEqual(bar(ok(['x', '完成率(%)', 'y'], [['a', 130, 1], ['b', -5, 1]]), 1), [1, 0])
  assert.equal(bar(ok(['领域', '条数'], [['a', 4], ['b', -1]]), 1), null)
  assert.equal(bar(ok(['领域', '条数'], [['a', 0], ['b', 0]]), 1), null)
  assert.equal(bar(ok(['id', '名', '数'], [['a', 'x', 1], ['b', 'y', 2]]), 2), null)
  assert.equal(bar(ok(['a', '数', '价'], [['x', 1, 1], ['y', 2, 2]]), 1), null)
})

test('格子里：时间到分钟，除不尽收短，小数不被说成 0', () => {
  assert.deepEqual(
    ['2026-12-25 14:03:11', '2026-12-25', 22 / 3, 0.00412, 2026, null, ''].map(sqlCellText),
    ['2026-12-25 14:03', '2026-12-25', '7.33', '0.00412', '2026', '–', ''],
  )
})

test('没画全时把总数一起说出来', () => {
  assert.equal(sqlCountText(ok(['x'], [[1], [2]])), '共 2 条')
  assert.equal(sqlCountText(ok(['x'], [[1]], 1200)), '已显示 1 条，共 1200 条')
  assert.equal(sqlCountText(ok(['x'], [[1]], 100_000, false)), '已显示 1 条，总数超过 100000 条')
})

test('坏回复当不可用，不漏 undefined 到界面', () => {
  for (const raw of [null, undefined, {}, { status: 'ok' }, { status: 'no-library' }, { status: 'error', error: 'x' }]) {
    const r = parseSqlReply(raw)
    assert.equal(r.status === 'error' && r.code, 'unavailable')
  }
})

test('写态有 SQL 高亮；离屏估高按结果表算，不按源码行数', () => {
  assert.equal(codeLangHasLoader(SQL_BLOCK_LANG), true)
  const row = (lang: string) =>
    visibleRowHeight(mkBlock('', { props: { _type: 'core/code', _lang: lang, _code: 'select 1' } }), 0, false, 0, 0, true)
  assert.ok(row(SQL_BLOCK_LANG) - row('sql') > SQL_BODY_H / 2)
})
