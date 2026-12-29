import test from 'node:test'
import assert from 'node:assert/strict'
import { checkWidget, widgetCodeOf, widgetQueries, writeWidget } from '../src/core/ai/html-writer.ts'
import { HTML_SKILL_TEXT } from '../src/core/fixtures/html-skill.ts'
import { isHttpUrlAddress } from '../src/core/infra/url.ts'
import { mkBlock } from '../src/core/index.ts'
import { normalizePrefs } from '../src/core/storage/prefs.ts'
import type { SqlReply } from '../src/core/query/sql.ts'
import {
  HTML_BLOCK_LANG,
  HTML_HEIGHT_PROP,
  HTML_SOURCE_PROP,
  WIDGET_API_METHODS,
  WIDGET_CHANNEL,
  WIDGET_HEIGHT_STEP,
  WIDGET_MAX_H,
  WIDGET_MAX_SOURCE,
  WIDGET_METHODS,
  WIDGET_MIN_H,
  htmlHeightAfterDrag,
  htmlHeightAfterKey,
  htmlHeightOf,
  htmlSourceOf,
  htmlTrustKey,
  injectWidgetHead,
  isHtmlHeightValue,
  isHtmlSourceValue,
  parseWidgetMessage,
  widgetHead,
  widgetHeight,
  widgetPage,
} from '../src/core/widget/widget.ts'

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

test('HTML 块说来的话：形状不对就当没听见', () => {
  assert.deepEqual(parseWidgetMessage({ type: 'call', id: 1, method: 'query', args: ['select 1', {}] }), {
    type: 'call',
    id: 1,
    method: 'query',
    args: ['select 1', {}],
  })
  assert.deepEqual(parseWidgetMessage({ type: 'call', id: 2, method: 'run', args: ['core.block/delete', { blockId: 'x' }] }), {
    type: 'call',
    id: 2,
    method: 'run',
    args: ['core.block/delete', { blockId: 'x' }],
  })
  assert.deepEqual(parseWidgetMessage({ type: 'error', message: 'x'.repeat(800) }), { type: 'error', message: 'x'.repeat(500) })
  for (const bad of [
    null,
    'x',
    {},
    { type: 'call', id: 1, method: 'write', args: [] },
    { type: 'call', id: 'a', method: 'open', args: [] },
    { type: 'call', id: 1, method: 'open', args: 'x' },
    { type: 'size', height: NaN },
    { type: 'error', message: 1 },
  ])
    assert.equal(parseWidgetMessage(bad), null)
})

test('高度夹在两头之间：报个天文数字也撑不坏页面', () => {
  assert.deepEqual([widgetHeight(1e9), widgetHeight(-5), widgetHeight(99.2)], [WIDGET_MAX_H, WIDGET_MIN_H, 100])
})

test('固定高度只收区间内的整数：缺省/坏值读作自动', () => {
  for (const ok of [WIDGET_MIN_H, 320, WIDGET_MAX_H]) assert.equal(isHtmlHeightValue(ok), true)
  for (const bad of [WIDGET_MIN_H - 1, WIDGET_MAX_H + 1, 320.5, NaN, Infinity, '320', null]) assert.equal(isHtmlHeightValue(bad), false)
  assert.equal(htmlHeightOf(mkBlock('t')), undefined)
  assert.equal(htmlHeightOf(mkBlock('t', { props: { [HTML_HEIGHT_PROP]: 360 } })), 360)
  assert.equal(htmlHeightOf(mkBlock('t', { props: { [HTML_HEIGHT_PROP]: 10 } })), undefined)
})

test('调高度：拖拽向下拉大、键盘 ↑ 收短 ↓ 拉高，Shift 加速，夹在区间内', () => {
  assert.equal(htmlHeightAfterDrag(300, 80), 380)
  assert.equal(htmlHeightAfterDrag(300, -500), WIDGET_MIN_H)
  assert.equal(htmlHeightAfterDrag(300, 99999), WIDGET_MAX_H)
  assert.equal(htmlHeightAfterKey(300, 'ArrowDown'), 300 + WIDGET_HEIGHT_STEP)
  assert.equal(htmlHeightAfterKey(300, 'ArrowUp'), 300 - WIDGET_HEIGHT_STEP)
  assert.equal(htmlHeightAfterKey(300, 'ArrowDown', true), 300 + WIDGET_HEIGHT_STEP * 4)
  assert.equal(htmlHeightAfterKey(300, 'ArrowUp', true), 300 - WIDGET_HEIGHT_STEP * 4)
  assert.equal(htmlHeightAfterKey(300, 'Enter'), null)
})

test('window.qua 的 API 目录与运行时实现一一对应', () => {
  const theme = { scheme: 'light' as const, tokens: {} }
  const html = widgetPage('', theme)
  for (const name of WIDGET_API_METHODS) {
    const leaf = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name
    assert.match(html, new RegExp(`\\b${leaf}: function`), `${name} 没在运行时里定义`)
  }
  for (const method of WIDGET_METHODS) assert.ok((WIDGET_API_METHODS as readonly string[]).includes(method), method)
})

test('页面带着外观与运行时；主题的值钻不出样式表', () => {
  const theme = { scheme: 'dark' as const, tokens: { '--ui-text': '#fff', '--x': '1}</style><script>bad()</script>' } }
  const html = widgetPage('<p>hi</p>', theme)
  assert.match(html, /color-scheme:dark;--ui-text:#fff/)
  assert.equal(html.includes('<script>bad()</script>'), false)
  assert.ok(html.endsWith('<body><p>hi</p></body></html>'))
  assert.ok(html.includes(WIDGET_CHANNEL))
  assert.ok(html.includes('window.qua'))
  assert.ok(html.includes('ResizeObserver'))
  const head = widgetHead(theme)
  assert.ok(head.includes('window.qua'))
  assert.ok(head.includes('--ui-surface'))
  const full = '<!doctype html><html><head><title>t</title></head><body><b>hi</b></body></html>'
  const injected = injectWidgetHead(full, head)
  assert.ok(injected.indexOf(head) > injected.indexOf('<head>') && injected.indexOf(head) < injected.indexOf('<title>'))
  assert.ok(injectWidgetHead('<p>x</p>', head).startsWith(head))
})

test('请求地址允许路径与查询参数，拒绝相对路径和其他协议', () => {
  for (const ok of ['https://example.com', 'https://api.example.com/items?limit=10', 'http://localhost:3000/a/b?x=1#frag'])
    assert.equal(isHttpUrlAddress(ok), true, ok)
  for (const bad of ['', '/api', 'api.example.com/items', 'https://', 'javascript:alert(1)', 'ftp://example.com/a', 'https://a b'])
    assert.equal(isHttpUrlAddress(bad), false, bad)
})

test('HTML 技能点名真实命令，并教 qua.fetch 写完整 http(s) 地址与查询参数', () => {
  assert.ok(HTML_SKILL_TEXT.body.includes('core.editor/insert-block'))
  assert.equal(HTML_SKILL_TEXT.body.includes('core.block/insert-block'), false)
  assert.ok(HTML_SKILL_TEXT.body.includes('https://api.example.com/items?limit=10'))
  assert.ok(HTML_SKILL_TEXT.body.includes('不能写 /api'))
})

test('_html 来源只有文件与网址：缺省＝代码；坏形状当代码读', () => {
  assert.equal(isHtmlSourceValue({ kind: 'file', path: '/tmp/a.html' }), true)
  assert.equal(isHtmlSourceValue({ kind: 'url', url: 'https://example.com' }), true)
  for (const bad of [null, 'x', {}, { kind: 'code' }, { kind: 'file', path: '  ' }, { kind: 'url', url: 'javascript:alert(1)' }, { kind: 'file', path: 'a\0b' }])
    assert.equal(isHtmlSourceValue(bad), false)
  assert.deepEqual(htmlSourceOf(mkBlock('t')), { kind: 'code' })
  assert.deepEqual(htmlSourceOf(mkBlock('t', { props: { [HTML_SOURCE_PROP]: { kind: 'file', path: ' /x/a.html ' } } })), { kind: 'file', path: '/x/a.html' })
  assert.deepEqual(htmlSourceOf(mkBlock('t', { props: { [HTML_SOURCE_PROP]: { kind: 'url', url: 'https://a.test/x' } } })), { kind: 'url', url: 'https://a.test/x' })
  assert.deepEqual(htmlSourceOf(mkBlock('t', { props: { [HTML_SOURCE_PROP]: { kind: 'url', url: 'nope' } } })), { kind: 'code' })
})

test('信任键按块与来源目标：代码/文件/网址各不同，换目标要重新确认', () => {
  const id = 'a'.repeat(32)
  const code = htmlTrustKey(id, { kind: 'code' })
  const file = htmlTrustKey(id, { kind: 'file', path: '/x/a.html' })
  const url = htmlTrustKey(id, { kind: 'url', url: 'https://example.com' })
  assert.equal(new Set([code, file, url]).size, 3)
  assert.notEqual(file, htmlTrustKey(id, { kind: 'file', path: '/x/b.html' }))
  assert.notEqual(url, htmlTrustKey(id, { kind: 'url', url: 'https://example.com/2' }))
  assert.notEqual(url, htmlTrustKey('b'.repeat(32), { kind: 'url', url: 'https://example.com' }))
})

test('信任名单只收非空字符串，旧数据没有这一格就是空', () => {
  const k = `${'a'.repeat(32)}|code`
  const long = 'y'.repeat(2048)
  const n = normalizePrefs({ widgetTrust: [k, '', 3, null, long, 'x'.repeat(3000)] })
  assert.deepEqual(n.widgetTrust, [k, long])
  assert.deepEqual(normalizePrefs({}).widgetTrust, [])
})

test('从回答里取页面：认自己的围栏、html 围栏、裸标签；普通话不当代码', () => {
  assert.equal(widgetCodeOf(fence('<p>1</p>')), '<p>1</p>')
  assert.equal(widgetCodeOf(fence('<p>1</p>', 'html')), '<p>1</p>')
  assert.equal(widgetCodeOf('<p>1</p>'), '<p>1</p>')
  for (const talk of ['', 'HTML 块不能保存，要不要改成查询块？', fence('npm i', 'bash')]) assert.equal(widgetCodeOf(talk), '')
})

test('联网、存储、外部库都允许；只拦把值拼进 SQL', () => {
  for (const ok of [
    '<script src="https://cdn.x/a.js"></script>',
    '<img src="https://x/a.png">',
    '<style>@import "https://x/a.css";</style>',
    '<script>fetch("/x"); localStorage.a = 1</script>',
  ])
    assert.deepEqual(checkWidget(ok), [], ok)
  assert.equal(checkWidget('<script>qua.query(`select ${x}`)</script>').length, 1)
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

test('HTML 块校验期间取消后，迟到的 SQL 结果不触发第二条查询或模型重试', async () => {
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

test('提示词里两份交付要求以 HTML 块这份收尾', async () => {
  const s = stage([fence('<p>1</p>')])
  await writeWidget({ need: 'x', code: '', error: '' }, s.deps)
  const system = s.asked[0]!.split('\n@@\n')[0]!
  assert.ok(system.endsWith(HTML_SKILL_TEXT.output))
  assert.ok(system.lastIndexOf('```sql') < system.lastIndexOf('```qua-html'))
  assert.ok(system.includes('qua.fetch'))
  assert.ok(system.includes('qua.run'))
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
  if (r.status === 'gave-up') assert.match(r.detail, /HTML 块没能加载/)
  assert.equal(runs, 0)
})
