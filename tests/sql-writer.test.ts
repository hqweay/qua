import test from 'node:test'
import assert from 'node:assert/strict'
import { checkSqlDraft, sqlCodeOf, sqlWriterSystem, writeSqlBlock, type SqlVocab } from '../src/core/ai/sql-writer.ts'
import { SQL_SKILL_TEXT } from '../src/core/fixtures/sql-skill.ts'
import { SQL_TABLES, type SqlReply, type SqlValues } from '../src/core/query/sql.ts'
import { createSqlPort } from '../src/app/wiring/sql-blocks.ts'

const vocab: SqlVocab = { tags: ['读书', '任务'], fields: [{ name: '作者', kind: 'text', options: [] }, { name: '状态', kind: 'select', options: ['在读', '读完'] }] }
const TODAY = '2026-12-27'
const OK: SqlReply = { status: 'ok', columns: ['a'], rows: [[1]], total: 1, exact: true }
const fence = (code: string, lang = 'sql') => `好的：\n\`\`\`${lang}\n${code}\n\`\`\`\n`

/** 按顺序回答的假模型；记下每一轮收到了什么 */
function stage(answers: string[], run: (sql: string, values: SqlValues) => SqlReply = () => OK) {
  const asked: string[] = []
  const systems: string[] = []
  const ran: [string, SqlValues][] = []
  return {
    asked,
    systems,
    ran,
    deps: {
      ask: async (system: string, user: string) => {
        systems.push(system)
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

test('预览是本轮全量草稿；重试前清空，过期 SQL 校验结果不再重试', async () => {
  const previews: string[] = []
  const controller = new AbortController()
  let calls = 0
  let finishRun!: (reply: SqlReply) => void
  const r = writeSqlBlock(req('x'), {
    ...stage([]).deps,
    ask: async (_system, _user, control) => {
      calls++
      control?.preview?.('SELECT')
      control?.preview?.("SELECT 1 FROM tags WHERE tag = '不存在'")
      return { ok: true, text: fence("SELECT 1 FROM tags WHERE tag = '不存在'").split('\n').slice(1, -1).join('\n'), reason: '' }
    },
    run: () => new Promise<SqlReply>((resolve) => { finishRun = resolve }),
    control: { signal: controller.signal, preview: (text) => previews.push(text) },
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  controller.abort()
  finishRun(OK)
  assert.equal((await r).status, 'cancelled')
  assert.equal(calls, 1)
  assert.deepEqual(previews, ['', 'SELECT', "SELECT 1 FROM tags WHERE tag = '不存在'", "SELECT 1 FROM tags WHERE tag = '不存在'"])
})

test('重试会清空上一轮草稿；配图 JSON 不进入主代码预览', async () => {
  const previews: string[] = []
  const schemaReply: SqlReply = { status: 'ok', columns: ['a', 'b'], rows: [], total: 0, exact: true }
  const s = stage([fence("SELECT 1 FROM tags WHERE tag = '不存在'"), fence('SELECT 1'), fence('{"kind":"bar","x":"a","y":["b"]}', 'json')], () => schemaReply)
  const r = await writeSqlBlock(req('画图'), {
    ...s.deps,
    chartView: true,
    control: { preview: (text) => previews.push(text) },
  })
  assert.equal(r.status, 'ok')
  assert.deepEqual(previews, ['', "SELECT 1 FROM tags WHERE tag = '不存在'", '', 'SELECT 1'])
  assert.equal(previews.some((text) => text.includes('"kind":"bar"')), false)
})

test('名字不存在：不会报错只会查空，所以跑之前就退回去改', async () => {
  const s = stage([fence("SELECT 1 FROM tags WHERE tag IN ('读书', '阅读')"), fence("SELECT 1 FROM tags WHERE tag = '读书'")])
  const r = await writeSqlBlock(req('读书笔记'), s.deps)
  assert.equal(r.status, 'ok')
  assert.equal(s.asked.length, 2)
  assert.match(s.asked[1]!, /sql\.unknown_tag \{"name":"阅读","all":"读书, 任务"\}/)
  assert.match(s.asked[1]!, /Current code:[\s\S]*'阅读'/, '把上一稿一起带回去')
})

test('跑出错就带着原因再来；三次不成就停，不写半成品', async () => {
  const bad: SqlReply = { status: 'error', code: 'sql', detail: 'no such column: titel' }
  const s = stage([fence('SELECT titel FROM blocks'), fence('SELECT titel FROM blocks'), fence('SELECT titel FROM blocks'), fence('SELECT 1')], () => bad)
  const r = await writeSqlBlock(req('x'), s.deps)
  assert.equal(r.status, 'gave-up')
  assert.equal(s.asked.length, 3)
  assert.match(s.asked[1]!, /sql\.runtime \{"kind":"sql","detail":"no such column: titel"\}/)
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

test('从回答里取代码：只认 SQL 源，图表 JSON 不再拼回查询', () => {
  assert.equal(sqlCodeOf(fence('SELECT 1')), 'SELECT 1')
  assert.equal(sqlCodeOf(fence('SELECT 1') + fence('{ "series": [] }', 'json')), 'SELECT 1')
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

test('检查只看真的 SQL 条件：注释和字符串里的不算', () => {
  assert.deepEqual(checkSqlDraft("SELECT 'tag = ''无''' -- tag = '无'\nFROM tags WHERE t.tag = '读书' AND f.field='作者'", vocab, TODAY, ''), [])
  assert.match(checkSqlDraft("SELECT 1 WHERE f.field = '作者名'", vocab, TODAY, '')[0]!.message, /没有「作者名」这个字段/)
})

test('AI 配图：chart 视图且有图表意图时，SQL 跑通后按结果 schema 再写语义配置', async () => {
  const schemaReply: SqlReply = { status: 'ok', columns: ['标签', '条数'], rows: [['秘密标签值', 3]], total: 1, exact: true }
  const s = stage(
    [fence('SELECT tag AS 标签, count(*) AS 条数 FROM tags GROUP BY 1'), fence('{"kind":"pie","x":"标签","y":["条数"]}', 'json')],
    () => schemaReply,
  )
  const r = await writeSqlBlock(req('按标签画成饼图'), { ...s.deps, chartView: true })
  assert.equal(r.status, 'ok')
  if (r.status === 'ok') assert.deepEqual(r.chart, { kind: 'pie', x: '标签', y: ['条数'] })
  assert.equal(s.asked.length, 2)
  assert.match(s.systems[1]!, /标签 \[category\]/)
  assert.match(s.systems[1]!, /条数 \[numeric\]/)
  assert.equal(s.asked.some((text) => text.includes('秘密标签值')), false, '结果行内容不进模型')
  assert.equal(s.systems.some((text) => text.includes('秘密标签值')), false, '结果行内容不进模型')
})

test('AI 配图：高级 echarts 与不存在的列都过不了校验，退回重写', async () => {
  const schemaReply: SqlReply = { status: 'ok', columns: ['标签', '条数'], rows: [['读书', 3]], total: 1, exact: true }
  const s = stage(
    [
      fence('SELECT 1'),
      fence('{"kind":"pie","echarts":{"series":[{"type":"pie"}]}}', 'json'),
      fence('{"kind":"pie","x":"标签","y":["不存在"]}', 'json'),
      fence('{"kind":"pie","x":"标签","y":["条数"]}', 'json'),
    ],
    () => schemaReply,
  )
  const r = await writeSqlBlock(req('画饼图'), { ...s.deps, chartView: true })
  assert.equal(r.status, 'ok')
  assert.equal(s.asked.length, 4)
  assert.match(s.asked[2]!, /chart\.ai_no_advanced/)
  assert.match(s.asked[3]!, /chart\.missing_columns \{"columns":"不存在"\}/)
})

test('AI 配图：没有图表意图或不在 chart 视图时，不额外叫模型', async () => {
  const s = stage([fence('SELECT 1')])
  const r = await writeSqlBlock(req('有多少条笔记'), { ...s.deps, chartView: true })
  assert.equal(r.status, 'ok')
  assert.equal(s.asked.length, 1)
  if (r.status === 'ok') assert.equal(r.chart, undefined)
  const t2 = stage([fence('SELECT 1')])
  const r2 = await writeSqlBlock(req('画饼图'), t2.deps)
  assert.equal(r2.status, 'ok')
  assert.equal(t2.asked.length, 1)
})

test('真实 SQL port 每次 write 固定一次模型解析，重试与配图都复用它', async () => {
  const schemaReply: SqlReply = { status: 'ok', columns: ['标签', '条数'], rows: [['读书', 3]], total: 1, exact: true }
  let factoryCalls = 0
  const askedBy: number[] = []
  const port = createSqlPort({
    bridge: { sql: async () => schemaReply },
    store: { subscribe: () => () => undefined } as never,
    flush: async () => true,
    open: () => undefined,
    layers: {} as never,
    propDefs: () => [],
    createAsk: () => {
      const selectedModel = ++factoryCalls
      let turn = 0
      return async () => {
        askedBy.push(selectedModel)
        const text = [
          fence("SELECT 1 FROM tags WHERE tag = '不存在'"),
          fence('SELECT 1'),
          fence('{"kind":"bar","x":"标签","y":["条数"]}', 'json'),
        ][turn++] ?? ''
        return { ok: true, text, reason: '' }
      }
    },
    vocab: () => vocab,
  })
  let saved = false
  const outcome = await port.write(req('画图'), {
    progress: () => undefined,
    save: (result) => ({
      ok: true,
      draft: {
        code: result.sql,
        current: () => true,
        apply: () => { saved = result.chart?.kind === 'bar' },
      },
    }),
  }, { chart: true })
  assert.equal(outcome.ok, true)
  if (outcome.ok) outcome.draft.apply()
  assert.equal(factoryCalls, 1)
  assert.deepEqual(askedBy, [1, 1, 1])
  assert.equal(saved, true)
})

test('技能正文与实现对得上：每张表都讲到，词汇进了提示词，且不再教图表/注释文法', () => {
  for (const table of SQL_TABLES) assert.match(SQL_SKILL_TEXT.body, new RegExp(`- ${table}\\(`))
  assert.match(SQL_SKILL_TEXT.body, /```sql/)
  assert.equal(SQL_SKILL_TEXT.body.includes('---'), false)
  const system = sqlWriterSystem(vocab, TODAY)
  assert.match(system, /Tags: 读书, 任务/)
  assert.match(system, /状态 \[select: 在读, 读完\]/)
})

test('SQL fenced draft 只投影查询正文，闭合整稿不残留围栏和说明', async () => {
  const previews: string[] = []
  const r = await writeSqlBlock(req('x'), {
    ...stage([]).deps,
    ask: async (_system, _user, control) => {
      control?.preview?.('Here is the query:\n```sql')
      control?.preview?.('Here is the query:\n```sql\nSELECT')
      control?.preview?.('Here is the query:\n```sql\nSELECT 1\n``')
      return { ok: true, text: 'Here is the query:\n```sql\nSELECT 1\n```\n', reason: '' }
    },
    control: { preview: (text) => previews.push(text) },
  })
  assert.equal(r.status, 'ok')
  assert.deepEqual(previews, ['', '', 'SELECT', 'SELECT 1', 'SELECT 1'])
})

test('模型失败时清空草稿；中止后忽略迟到的原始流文本', async () => {
  const failed: string[] = []
  const failure = await writeSqlBlock(req('x'), {
    ...stage([]).deps,
    ask: async (_system, _user, control) => {
      control?.preview?.('```sql\nSELECT 1')
      return { ok: false, text: 'late raw explanation', reason: 'offline' }
    },
    control: { preview: (text) => failed.push(text) },
  })
  assert.equal(failure.status, 'ai-failed')
  assert.deepEqual(failed, ['', 'SELECT 1', ''])

  const controller = new AbortController()
  const previews: string[] = []
  let finish!: (answer: { ok: boolean; text: string; reason: string }) => void
  const pending = writeSqlBlock(req('x'), {
    ...stage([]).deps,
    ask: async (_system, _user, control) => {
      assert.equal(control?.signal, controller.signal)
      control?.preview?.('```sql\nSELECT')
      return new Promise((resolve) => { finish = resolve })
    },
    control: { signal: controller.signal, preview: (text) => previews.push(text) },
  })
  controller.abort()
  finish({ ok: true, text: 'explanation\n```sql\nSELECT 1\n```', reason: '' })
  assert.equal((await pending).status, 'cancelled')
  assert.deepEqual(previews, ['', 'SELECT'])
})

test('新建图表模式在 SQL schema 就绪后配图，无关键词；图表阶段取消仍有效', async () => {
  const schemaReply: SqlReply = { status: 'ok', columns: ['标签', '条数'], rows: [['读书', 3]], total: 1, exact: true }
  const created = stage([fence('SELECT 1'), fence('{"kind":"bar","x":"标签","y":["条数"]}', 'json')], () => schemaReply)
  const result = await writeSqlBlock(req('按标签统计'), { ...created.deps, chartView: 'create' })
  assert.equal(result.status, 'ok')
  if (result.status === 'ok') assert.deepEqual(result.chart, { kind: 'bar', x: '标签', y: ['条数'] })
  assert.equal(created.asked.length, 2)

  const controller = new AbortController()
  let finishChart!: (answer: { ok: boolean; text: string; reason: string }) => void
  let askCount = 0
  const pending = writeSqlBlock(req('summary'), {
    ...created.deps,
    chartView: 'create',
    ask: async (_system, _user, control) => {
      askCount++
      if (askCount === 1) return { ok: true, text: fence('SELECT 1'), reason: '' }
      assert.equal(control?.signal, controller.signal)
      return new Promise((resolve) => { finishChart = resolve })
    },
    control: { signal: controller.signal },
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  controller.abort()
  finishChart({ ok: true, text: fence('{"kind":"bar","x":"标签","y":["条数"]}', 'json'), reason: '' })
  assert.equal((await pending).status, 'cancelled')
  assert.equal(askCount, 2)
})
