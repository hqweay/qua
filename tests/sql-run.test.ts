import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkBlock, type Block, type BlockProps, type Run } from '../src/core/model/model.ts'
import { mkPropDef } from '../src/core/props/props.ts'
import { journalId } from '../src/core/identity/journal.ts'
import { workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { rebuildDerivedWrites } from '../src/core/storage/derived-rows.ts'
import { sqlErrorMessage, sqlParams, SQL_BLOCK_TEMPLATE, SQL_TABLES, type SqlReply, SQL_CHART_TEMPLATE, type SqlValues } from '../src/core/query/sql.ts'
import { sqlLookup } from '../src/core/query/sql-controls.ts'
import { splitSqlSource } from '../src/core/query/sql-source.ts'
import { applyRowWrites, readContentRows, replaceContentRows } from '../src/kernel/library/sqlite.ts'
import { PUBLIC_VIEWS } from '../src/kernel/library/public-views.ts'
import { MAX_ROWS, runUserSql } from '../src/kernel/library/sql-run.ts'
import { tempLibrary } from './temp-library.ts'

/** 用真实的写库函数造库：手写假行会和真库的编码对不上，测了等于没测 */
const { db, dir } = tempLibrary('qua-sql-')
const NOW = Date.UTC(2026, 11, 25, 4)
const forest: Block[] = []
const b = (content: string | Run[], props: BlockProps = {}, children: Block[] = []): Block =>
  ({ ...mkBlock(content, { props, created: NOW, modified: NOW }), children })
const top = (x: Block): Block => (forest.push(x), x)

const tagBook = top(b('', { _aliases: ['学习/读书'], _lists: ['tag'], _display: 'alias' }))
const tagDead = top(b('', { _aliases: ['删掉的标签'], _lists: ['tag'], _deletedAt: NOW }))
const tagNoAlias = top(b('没有别名的实例'))
const status = top(mkPropDef('状态', 'select', { _choices: [{ id: 'c1', label: '在读' }, { id: 'c2', label: '读完' }] }))
const score = top(mkPropDef('评分', 'number'))
const author = top(mkPropDef('作者', 'text'))
const project = top(mkPropDef('所属项目', 'ref'))
const deadField = top(mkPropDef('删掉的字段', 'text', { _deletedAt: NOW }))
const page = top(b('页的说明', { _aliases: ['工作/项目甲'], _lists: ['page'], _display: 'alias' }))
const deep = b('孙子')
page.children.push(b('儿子', {}, [deep]), b('删掉的儿子', { _deletedAt: NOW }, [b('跟着消失的孙子')]))
const book = top(b('围城', {
  _tags: [tagBook.id, tagDead.id, tagNoAlias.id],
  [status.id]: 'c2', [score.id]: 10, [author.id]: ['张三', '李四'], [project.id]: page.id, [deadField.id]: '残留',
}))
top(b('活着', { _tags: [tagBook.id], [score.id]: 2, [author.id]: '余华' }))
const day = top(b('', { _date: '2026-12-25' }))
day.id = journalId('2026-12-25')
const cites = b([{ id: 'r1', t: 'text', v: '在读 ' }, { id: 'r2', t: 'ref', to: page.id, label: '旧名字' }] as Run[])
day.children.push(cites)

replaceContentRows(db, workspaceToRowWrites({ blocks: forest, activeId: page.id, savedAt: NOW } as Parameters<typeof workspaceToRowWrites>[0]))
applyRowWrites(db, rebuildDerivedWrites(readContentRows(db) as Parameters<typeof rebuildDerivedWrites>[0]))
db.exec("insert into settings (key, value) values ('secret', 'do-not-leak')")

const file = join(dir, 'qua.db')
const run = (sql: string, self: string | null = null, values: SqlValues = {}): SqlReply => runUserSql(file, { sql, self, today: '2026-12-25', values })
const rows = (sql: string, self: string | null = null): unknown[][] => {
  const r = run(sql, self)
  assert.equal(r.status, 'ok', JSON.stringify(r))
  return r.status === 'ok' ? r.rows : []
}

test('公开的表名只有一份：文档常量与视图定义对齐', () => {
  assert.deepEqual(Object.keys(PUBLIC_VIEWS).sort(), [...SQL_TABLES].sort())
})

test('blocks：正文、引用、页名、日记名都是人看到的字', () => {
  assert.deepEqual(rows('select text, name from blocks where id = :本块', book.id), [['围城', '围城']])
  assert.deepEqual(rows('select text from blocks where id = :self', cites.id), [['在读 项目甲']])
  assert.deepEqual(rows('select name from blocks where id = :本页', deep.id), [['项目甲']])
  assert.deepEqual(rows('select name, text from blocks where journal_date = :今天'), [['2026-12-25', '']])
})

test('已删除的块连同它的下级、标签、字段都不出现', () => {
  assert.deepEqual(rows("select count(*) from blocks where text like '%删掉%' or text like '跟着消失%'"), [[0]])
  assert.deepEqual(rows('select tag from tags where block_id = :本块 order by tag', book.id), [['没有别名的实例'], ['读书']])
  assert.deepEqual(rows("select count(*) from fields where field = '删掉的字段'"), [[0]])
})

test('fields：选项给名字、引用给目标名、数字还是数字', () => {
  const got = Object.fromEntries(rows('select field, value from fields where block_id = :本块', book.id))
  assert.deepEqual(got, { 状态: '读完', 评分: 10, 作者: '张三、李四', 所属项目: '项目甲' })
})

test('多值字段不让平均数悄悄翻倍：fields 一块一字段一行，逐个值走 field_values', () => {
  const avg = `select avg(s.value) from tags t join fields s on s.block_id = t.block_id and s.field = '评分'
    join fields a on a.block_id = t.block_id and a.field = '作者' where t.tag = '读书'`
  assert.deepEqual(rows(avg), [[6]])
  assert.deepEqual(rows("select value from field_values where field = '作者' order by value"), [['余华'], ['张三'], ['李四']])
})

test('tree：任意深度、不含自己、不含删掉的', () => {
  assert.deepEqual(rows('select b.text from tree t join blocks b on b.id = t.block_id where t.ancestor_id = :本块 order by b.text', page.id), [['儿子'], ['孙子']])
})

test('links 只有引用：标签归属不混进来', () => {
  assert.deepEqual(rows('select from_id, kind from links where to_id = :本块 order by kind', page.id), [[cites.id, 'inline'], [book.id, 'property']])
  assert.deepEqual(rows('select count(*) from links where to_id = :本块', tagBook.id), [[0]])
})

test('插入模板不改就能跑', () => {
  assert.ok(rows(SQL_BLOCK_TEMPLATE).length > 0)
})

test('同名 CTE、不点名列的计数、临时表结构……都读不到公开表之外的东西', () => {
  const attacks = [
    ...SQL_TABLES.flatMap((n) => [
      `with ${n} as (select * from Block) select * from ${n}`,
      `with ${n} as (select name from sqlite_master) select * from ${n}`,
      `with ${n} as (select value from settings) select * from ${n}`,
    ]),
    'with recursive blocks as (select id from Block union select id from Block) select * from blocks',
    'select * from main.Block', 'select count(*) from Block', 'select count(*) from main.SETTINGS',
    'select (select count(*) from meta)', 'select exists (select 1 from settings)', 'select count(*) from sqlite_master',
    'select * from sqlite_temp_master', 'select sql from temp.sqlite_schema',
    'with blocks as (select sql from sqlite_temp_schema) select * from blocks',
    'with fields as (select ocr_text from assets) select * from fields',
    "select * from pragma_table_info('Block')", 'delete from Block', 'drop table Block', 'create temp table x (a)',
    "attach 'x.db' as z", 'pragma query_only = 0', 'select randomblob(10)', "select load_extension('x')",
  ]
  for (const sql of attacks) {
    const r = run(sql)
    assert.equal(r.status === 'error' && r.code, 'forbidden', `${sql} ⇒ ${JSON.stringify(r)}`)
  }
})

test('第二条语句不会执行，报错里不带内部名字', () => {
  assert.deepEqual(rows('select 1; delete from Block'), [[1]])
  assert.ok((db.prepare('select count(*) as n from Block').get() as { n: number }).n > 0)
  const r = run('select nope from blocks')
  assert.deepEqual(r, { status: 'error', code: 'sql', detail: 'no such column: nope' })
})

test('撑内存的查询被掐在上限，不拖垮进程', () => {
  const r = run("select printf('%.*c', 900000000, 'x')")
  assert.equal(r.status === 'error' && r.code, 'too-big', JSON.stringify(r))
})

test('放不下的结果只截画面、总数照报', () => {
  const r = run('with recursive c(x) as (select 1 union all select x + 1 from c limit 1200) select x from c')
  assert.ok(r.status === 'ok' && r.rows.length === MAX_ROWS && r.total === 1200 && r.exact)
  const huge = run('with recursive c(x) as (select 1 union all select x + 1 from c) select x from c')
  assert.ok(huge.status === 'ok' && !huge.exact && huge.total === 100_000)
})

test('索引还没建好时明说，不给一张看着正常的空表', () => {
  db.exec("update meta set value = 'pending' where key = 'derived_state'")
  assert.deepEqual(run('select * from tree'), { status: 'indexing' })
  db.exec("update meta set value = 'ready' where key = 'derived_state'")
})

test('参数只认真参数：字符串、注释、带引号的名字里的冒号不算', () => {
  assert.deepEqual(sqlParams(`select '12:30', "a:b", [c:d] -- :注释\n/* :也不是 */ from x where a = :作者 and b >= :评分起 and c = :作者 and d = 'it''s :no'`), ['作者', '评分起'])
  assert.deepEqual(run('select :作着'), { status: 'error', code: 'unknown-param', detail: '作着' })
})

test('筛选控件的值绑得进去；空＝不筛；内置参数盖不掉', () => {
  const sql = "select value from field_values where field = '作者' and (:作者 is null or value = :作者) order by value"
  const names = (v: string | null) => { const r = run(sql, null, { 作者: v }); return r.status === 'ok' ? r.rows.flat() : r }
  assert.deepEqual([names('余华'), names(null), names('没有这人')], [['余华'], ['余华', '张三', '李四'], []])
  const top = run("select value from field_values where field = '评分' and value >= :评分起", null, { 评分起: 5 })
  assert.deepEqual(top.status === 'ok' && top.rows, [[10]])
  const today = run('select :今天', null, { 今天: '1999-01-01' })
  assert.deepEqual(today.status === 'ok' && today.rows, [['2026-12-25']])
  const author = sqlLookup('作者')
  assert.deepEqual(run(author.sql, null, author.values), { status: 'ok', columns: ['value'], rows: [['余华'], ['张三'], ['李四']], total: 3, exact: true })
  assert.equal(run(sqlLookup('标签').sql).status, 'ok')
  assert.equal(run(splitSqlSource(SQL_CHART_TEMPLATE).sql).status, 'ok', '图表模板的查询部分能跑')
})

test('常见报错翻成人话，认不出的原样给', () => {
  assert.equal(sqlErrorMessage({ code: 'sql', detail: 'no such column: titel' }).id, 'ui.sql.errColumn')
  assert.equal(sqlErrorMessage({ code: 'sql', detail: 'no such table: field' }).id, 'ui.sql.errTable')
  assert.equal(sqlErrorMessage({ code: 'sql', detail: 'near "group": syntax error' }).id, 'ui.sql.errSyntax')
  assert.deepEqual(sqlErrorMessage({ code: 'sql', detail: '怪错' }), { id: 'ui.sql.errOther', params: { detail: '怪错' } })
})
