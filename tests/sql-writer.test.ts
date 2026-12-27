import test from 'node:test'
import assert from 'node:assert/strict'
import { checkSqlDraft, sqlCodeOf, sqlWriterSystem, writeSqlBlock, type SqlVocab } from '../src/core/ai/sql-writer.ts'
import { SQL_SKILL_TEXT } from '../src/core/fixtures/sql-skill.ts'
import { CHART_SERIES, readChartOption } from '../src/core/query/sql-chart.ts'
import { splitSqlSource } from '../src/core/query/sql-source.ts'
import { SQL_TABLES, type SqlReply, type SqlValues } from '../src/core/query/sql.ts'

const vocab: SqlVocab = { tags: ['读书', '任务'], fields: [{ name: '作者', kind: 'text', options: [] }, { name: '状态', kind: 'select', options: ['在读', '读完'] }] }
const TODAY = '2026-12-27'
const OK: SqlReply = { status: 'ok', columns: ['a'], rows: [[1]], total: 1, exact: true }
const fence = (code: string, lang = 'qua-sql') => `好的：\n\`\`\`${lang}\n${code}\n\`\`\`\n`

/** 按顺序回答的假模型；记下每一轮收到了什么 */
function stage(answers: string[], run: (sql: string, values: SqlValues) => SqlReply = () => OK) {
  const asked: string[] = []
  const ran: [string, SqlValues][] = []
  return {
    asked,
    ran,
    deps: {
      ask: async (_system: string, user: string) => {
        asked.push(user)
        return { ok: true, text: answers[asked.length - 1] ?? '', reason: '' }
      },
      run: async (sql: string, values: SqlValues) => {
        ran.push([sql, values])
        return run(sql, values)
      },
      vocab,
      today: TODAY,
    },
  }
}
const req = (need: string, code = '', error = '') => ({ need, code, error })

test('一次写对就写进去；参数按没填试跑', async () => {
  const s = stage([fence("SELECT 1 FROM tags WHERE tag = '读书' AND (:作者 IS NULL OR 1)")])
  const r = await writeSqlBlock(req('读书笔记'), s.deps)
  assert.equal(r.status, 'ok')
  assert.deepEqual(s.ran[0]![1], { 作者: null })
  assert.match(s.asked[0]!, /^Request: 读书笔记$/)
})

test('名字不存在：不会报错只会查空，所以跑之前就退回去改', async () => {
  const s = stage([fence("SELECT 1 FROM tags WHERE tag IN ('读书', '阅读')"), fence("SELECT 1 FROM tags WHERE tag = '读书'")])
  const r = await writeSqlBlock(req('读书笔记'), s.deps)
  assert.equal(r.status, 'ok')
  assert.equal(s.asked.length, 2)
  assert.match(s.asked[1]!, /没有「阅读」这个标签，现有：读书, 任务/)
  assert.match(s.asked[1]!, /Current code:[\s\S]*'阅读'/, '把上一稿一起带回去')
})

test('跑出错就带着原因再来；三次不成就停，不写半成品', async () => {
  const bad: SqlReply = { status: 'error', code: 'sql', detail: 'no such column: titel' }
  const s = stage([fence('SELECT titel FROM blocks'), fence('SELECT titel FROM blocks'), fence('SELECT titel FROM blocks'), fence('SELECT 1')], () => bad)
  const r = await writeSqlBlock(req('x'), s.deps)
  assert.equal(r.status, 'gave-up')
  assert.equal(s.asked.length, 3)
  assert.match(s.asked[1]!, /没有「titel」这一列/)
})

test('没给代码＝在问话：原样给用户看；模型失败给原因', async () => {
  const s = stage(['你说的「评分」没有这个字段，要用哪个？'])
  assert.deepEqual(await writeSqlBlock(req('x'), s.deps), { status: 'reply', text: '你说的「评分」没有这个字段，要用哪个？' })
  assert.equal(s.ran.length, 0)
  const down = await writeSqlBlock(req('x'), { ...s.deps, ask: async () => ({ ok: false, text: '', reason: '没网' }) })
  assert.deepEqual(down, { status: 'ai-failed', reason: '没网' })
})

test('修错误：不用用户说话，带上现有代码和报错', async () => {
  const s = stage([fence('SELECT 1')])
  await writeSqlBlock(req('', 'SELECT titel', '没有「titel」这一列'), s.deps)
  assert.match(s.asked[0]!, /^Fix the code below[\s\S]*SELECT titel[\s\S]*It failed: 没有「titel」这一列$/)
})

test('从回答里取代码：带围栏、分成两段、裸 SQL 都认；普通话不当代码', () => {
  assert.equal(sqlCodeOf(fence('SELECT 1')), 'SELECT 1')
  assert.equal(sqlCodeOf(fence('SELECT 1', 'sql') + fence('{ "series": [] }', 'json')), 'SELECT 1\n---\n{ "series": [] }')
  assert.equal(sqlCodeOf(fence('SELECT 1\n---\n{ "series": [] }') + fence('{ "other": 1 }', 'json')), 'SELECT 1\n---\n{ "series": [] }')
  assert.equal(sqlCodeOf('WITH a AS (SELECT 1) SELECT * FROM a'), 'WITH a AS (SELECT 1) SELECT * FROM a')
  for (const talk of ['', '请问要哪个字段？', 'With pleasure, which field?', fence('npm install', 'bash')]) assert.equal(sqlCodeOf(talk), '')
})

test('写死日期：今年的才拦；用户自己说了哪年就放过，往年的固定日期不拦', () => {
  const issues = (sql: string, need = '') => checkSqlDraft(sql, vocab, TODAY, need).length
  assert.equal(issues("SELECT 1 WHERE created >= '2026-12-27'"), 1)
  assert.equal(issues("SELECT 1 WHERE created LIKE '2026-12%' OR created LIKE '2026%'"), 2)
  assert.equal(issues("SELECT 1 WHERE created >= '2025-10-01'"), 0)
  assert.equal(issues("SELECT 1 WHERE created >= '2026-05-01'", '2026-05-01 以来'), 0)
  assert.equal(issues("SELECT 1 WHERE created >= '2026-05-01'", '2026 年五一以来'), 0)
  assert.equal(issues("SELECT 1 -- '2026-12-27'\nWHERE text = '说 ''2026-12-27'' 的事' AND substr(:今天, 1, 4) = '20261'"), 0)
})

test('检查只看真的条件：注释和字符串里的不算；图表配置一起查', () => {
  assert.deepEqual(checkSqlDraft("SELECT 'tag = ''无''' -- tag = '无'\nFROM tags WHERE t.tag = '读书' AND f.field='作者'", vocab, TODAY, ''), [])
  assert.match(checkSqlDraft("SELECT 1 WHERE f.field = '作者名'", vocab, TODAY, '')[0]!, /没有「作者名」这个字段/)
  assert.match(checkSqlDraft('SELECT 1\n---\n{ "series": [{ "type": "map" }] }', vocab, TODAY, '')[0]!, /map/)
})

test('技能正文与实现对得上：每张表都讲到，示例图表能画，词汇进了提示词', () => {
  for (const table of SQL_TABLES) assert.match(SQL_SKILL_TEXT.body, new RegExp(`- ${table}\\(`))
  for (const type of CHART_SERIES) assert.match(SQL_SKILL_TEXT.body, new RegExp(`\\b${type}\\b`))
  const sample = SQL_SKILL_TEXT.body.slice(SQL_SKILL_TEXT.body.indexOf('SELECT substr(created'))
  const chart = splitSqlSource(sample).chart!.split('\n')[0]!
  assert.ok(readChartOption(chart).ok)
  const system = sqlWriterSystem(vocab, TODAY)
  assert.match(system, /Tags: 读书, 任务/)
  assert.match(system, /状态 \[select: 在读, 读完\]/)
})
