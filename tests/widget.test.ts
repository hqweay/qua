import test from 'node:test'
import assert from 'node:assert/strict'
import { checkWidget, widgetCodeOf, widgetQueries, writeWidget } from '../src/core/ai/html-writer.ts'
import { HTML_SKILL_TEXT } from '../src/core/fixtures/html-skill.ts'
import { normalizePrefs } from '../src/core/storage/prefs.ts'
import type { SqlReply } from '../src/core/query/sql.ts'
import { HTML_BLOCK_LANG, parseWidgetMessage, WIDGET_CSP, WIDGET_MAX_H, WIDGET_MAX_SOURCE, WIDGET_MIN_H, WIDGET_PARTITION, widgetHeight, widgetPage } from '../src/core/widget/widget.ts'

const OK: SqlReply = { status: 'ok', columns: ['a'], rows: [[1]], total: 1, exact: true }
const fence = (code: string, lang: string = HTML_BLOCK_LANG) => `\`\`\`${lang}\n${code}\n\`\`\``
function stage(answers: string[]) {
  const asked: string[] = []
  const ran: string[] = []
  return {
    asked,
    ran,
    deps: {
      ask: async (system: string, user: string) => {
        asked.push(`${system}\n@@\n${user}`)
        return { ok: true, text: answers[asked.length - 1] ?? '', reason: '' }
      },
      run: async (sql: string) => {
        ran.push(sql)
        return OK
      },
      vocab: { tags: ['读书'], fields: [] },
      today: '2026-12-27',
    },
  }
}

test('小工具说来的话：形状不对就当没听见', () => {
  assert.deepEqual(parseWidgetMessage({ type: 'call', id: 1, method: 'query', args: ['select 1', {}] }), { type: 'call', id: 1, method: 'query', args: ['select 1', {}] })
  for (const bad of [null, 'x', {}, { type: 'call', id: 1, method: 'write', args: [] }, { type: 'call', id: 'a', method: 'open', args: [] }, { type: 'call', id: 1, method: 'open', args: 'x' }, { type: 'size', height: NaN }, { type: 'wheel' }])
    assert.equal(parseWidgetMessage(bad), null)
})

test('高度夹在两头之间：报个天文数字也撑不坏页面', () => {
  assert.deepEqual([widgetHeight(1e9), widgetHeight(-5), widgetHeight(99.2)], [WIDGET_MAX_H, WIDGET_MIN_H, 100])
})

test('页面带着外观；主题的值钻不出样式表', () => {
  const html = widgetPage('<p>hi</p>', { scheme: 'dark', tokens: { '--ui-text': '#fff', '--x': '1}</style><script>bad()</script>' } })
  assert.match(html, /color-scheme:dark;--ui-text:#fff/)
  assert.equal(html.includes('<script>'), false)
  assert.ok(html.endsWith('<body><p>hi</p></body></html>'))
})

test('会话不落盘；规则里没有任何能联网的来源', () => {
  assert.equal(WIDGET_PARTITION.startsWith('persist:'), false)
  assert.match(WIDGET_CSP, /default-src 'none'/)
  assert.doesNotMatch(WIDGET_CSP, /https?:|\*|unsafe-eval/)
})

test('允许名单只收指纹，旧数据没有这一格就是空', () => {
  const d = 'a'.repeat(64)
  assert.deepEqual(normalizePrefs({ widgetsAllowed: [d, 'x', 3, `${d}0`] }).widgetsAllowed, [d])
  assert.deepEqual(normalizePrefs({}).widgetsAllowed, [])
})

test('从回答里取页面：认自己的围栏、html 围栏、裸标签；普通话不当代码', () => {
  assert.equal(widgetCodeOf(fence('<p>1</p>')), '<p>1</p>')
  assert.equal(widgetCodeOf(fence('<p>1</p>', 'html')), '<p>1</p>')
  assert.equal(widgetCodeOf('<p>1</p>'), '<p>1</p>')
  for (const talk of ['', '小工具不能保存，要不要改成查询块？', fence('npm i', 'bash')]) assert.equal(widgetCodeOf(talk), '')
})

test('不跑就看得出的错：联网、保存、拼 SQL', () => {
  for (const bad of ['<script src="https://cdn.x/a.js"></script>', '<img src=//x/a.png>', '<style>@import "a"</style>', '<script>fetch("/x")</script>', '<script>localStorage.a=1</script>', '<script>qua.query(`select ${x}`)</script>'])
    assert.equal(checkWidget(bad).length, 1, bad)
  assert.deepEqual(checkWidget('<a>见 https://example.com</a><script>qua.query("select 1", { a: `${x}` })</script>'), [])
})

test('页面里的 SQL 逐条检查加试跑；页面本身一行都不执行', async () => {
  assert.deepEqual(widgetQueries("qua.query('select \\'a\\'')\nawait qua.query(\n`select\n1`, {})"), ["select 'a'", 'select\n1'])
  const s = stage([fence(`<script>qua.query("select 1 from tags where tag = '阅读'")</script>`), fence(`<script>qua.query("select 1 from tags where tag = '读书'")</script>`)])
  const r = await writeWidget({ need: '看板', code: '', error: '' }, s.deps)
  assert.equal(r.status, 'ok')
  assert.match(s.asked[1]!, /sql\.unknown_tag \{"name":"阅读","all":"读书"\}/)
  assert.equal(s.ran.length, 2)
})

test('小工具校验期间取消后，迟到的 SQL 结果不触发第二条查询或模型重试', async () => {
  const controller = new AbortController()
  let finishRun!: (reply: SqlReply) => void
  let askCount = 0
  let runCount = 0
  const writing = writeWidget({ need: '看板', code: '', error: '' }, {
    ask: async () => {
      askCount++
      return { ok: true, text: fence('<script>qua.query("select 1"); qua.query("select 2")</script>'), reason: '' }
    },
    run: async () => {
      runCount++
      return new Promise<SqlReply>((resolve) => { finishRun = resolve })
    },
    vocab: { tags: ['读书'], fields: [] },
    today: '2026-12-27',
    control: { signal: controller.signal },
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  controller.abort()
  finishRun(OK)
  assert.equal((await writing).status, 'cancelled')
  assert.equal(askCount, 1)
  assert.equal(runCount, 1)
})

test('提示词里两份交付要求以小工具这份收尾', async () => {
  const s = stage([fence('<p>1</p>')])
  await writeWidget({ need: 'x', code: '', error: '' }, s.deps)
  const system = s.asked[0]!.split('\n@@\n')[0]!
  assert.ok(system.endsWith(HTML_SKILL_TEXT.output))
  assert.ok(system.lastIndexOf('```sql') < system.lastIndexOf('```qua-html'))
})

test('HTML fenced draft 只投影代码正文，闭合整稿仍按原提取器成功', async () => {
  const previews: string[] = []
  const r = await writeWidget({ need: 'x', code: '', error: '' }, {
    ...stage([]).deps,
    ask: async (_system, _user, control) => {
      control?.preview?.('A widget:\n```qua-html')
      control?.preview?.('A widget:\n```qua-html\n<div>')
      control?.preview?.('A widget:\n```qua-html\n<div></div>\n``')
      return { ok: true, text: 'A widget:\n```qua-html\n<div></div>\n```\n', reason: '' }
    },
    control: { preview: (text) => previews.push(text) },
  })
  assert.equal(r.status, 'ok')
  assert.deepEqual(previews, ['', '', '<div>', '<div></div>', '<div></div>'])
})

test('超出 HTML 源长度的模型稿不能成功返回或进入 SQL 校验', async () => {
  let runs = 0
  const tooLong = `<p>${'x'.repeat(WIDGET_MAX_SOURCE)}</p>`
  const r = await writeWidget({ need: 'x', code: '', error: '' }, {
    ask: async () => ({ ok: true, text: fence(tooLong), reason: '' }),
    run: async () => { runs++; return OK },
    vocab: { tags: ['读书'], fields: [] },
    today: '2026-12-27',
  })
  assert.equal(r.status, 'gave-up')
  if (r.status === 'gave-up') assert.match(r.detail, /小工具没能装进来，代码可能太长了/)
  assert.equal(runs, 0)
})
