import test from 'node:test'
import assert from 'node:assert/strict'
import { sqlCountText, sqlTableOf } from '../src/view/editor/code-projections/sql.ts'
import { codeLangHasLoader } from '../src/view/editor/code-island.ts'
import { parseSqlReply, SQL_BLOCK_LANG, type SqlReply } from '../src/core/query/sql.ts'
import { visibleRowHeight, SQL_BODY_H } from '../src/view/editor/block-dom.ts'
import { mkBlock } from '../src/core/index.ts'

const ok = (columns: string[], rows: (string | number | null)[][], total = rows.length, exact = true) =>
  ({ status: 'ok', columns, rows, total, exact }) as Extract<SqlReply, { status: 'ok' }>

test('id 列当地址收起来；只查了它一列时照画，不给空表', () => {
  const t = sqlTableOf(ok(['id', '书名', '评分'], [['a', '围城', 9], ['b', '活着', null]]))
  assert.deepEqual([t.idAt, t.columns.map((c) => [c.name, c.numeric])], [0, [['书名', false], ['评分', true]]])
  assert.deepEqual(sqlTableOf(ok(['id'], [['a']])).columns.map((c) => c.name), ['id'])
})

test('全空的列不当数字列', () => {
  assert.equal(sqlTableOf(ok(['x'], [[null]])).columns[0]!.numeric, false)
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
