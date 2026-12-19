import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderAssistantMarkdown, safeMarkdownLink } from '../src/core/ai/markdown.ts'

test('Markdown：粗体/斜体/删除线/行内代码/标题/引用/列表/换行', () => {
  const html = renderAssistantMarkdown([
    '# 标题',
    '',
    '**标签** 和 *斜体* 以及 ~~删除~~ 和 `code`',
    '',
    '> 引用',
    '',
    '- 第一项',
    '- 第二项',
    '',
    '1. 有序一',
    '2. 有序二',
    '',
    '第一行',
    '第二行',
  ].join('\n'))
  assert.match(html, /<h1>标题<\/h1>/)
  assert.match(html, /<strong>标签<\/strong>/)
  assert.match(html, /<em>斜体<\/em>/)
  assert.match(html, /<s>删除<\/s>/)
  assert.match(html, /<code>code<\/code>/)
  assert.match(html, /<blockquote>/)
  assert.match(html, /<ul>/)
  assert.match(html, /<ol>/)
  assert.match(html, /<br>/)
  assert.equal(renderAssistantMarkdown(''), '')
})

test('Markdown：GFM 表格渲染为 table/th/td，字段表不再显示原始管道符', () => {
  const html = renderAssistantMarkdown([
    '| 字段 | 值 |',
    '| --- | --- |',
    '| 状态 | 已完成 |',
    '| 时长 | 12 秒 |',
  ].join('\n'))
  assert.match(html, /<table>/)
  assert.match(html, /<thead>/)
  assert.match(html, /<th>字段<\/th>/)
  assert.match(html, /<th>值<\/th>/)
  assert.match(html, /<td>状态<\/td>/)
  assert.match(html, /<td>已完成<\/td>/)
  assert.match(html, /<td>时长<\/td>/)
  assert.doesNotMatch(html, /\| --- \|/)
})

test('Markdown：围栏代码块转义并保留语言类，未闭合围栏/粗体不抛错也不丢内容', () => {
  const fenced = renderAssistantMarkdown('```js\nconst x = "<tag>"\n```')
  assert.match(fenced, /<pre><code class="language-js">/)
  assert.match(fenced, /&lt;tag&gt;/)
  assert.doesNotMatch(fenced, /<tag>/)
  const open = renderAssistantMarkdown('```js\nconst y = 1')
  assert.match(open, /<pre><code class="language-js">/)
  assert.match(open, /const y = 1/)
  const bold = renderAssistantMarkdown('还没闭合的 **粗体')
  assert.match(bold, /\*\*粗体/)
})

test('Markdown：任务列表用可读勾选符，不依赖输入框脚本', () => {
  const html = renderAssistantMarkdown('- [ ] 待办\n- [x] 已完成')
  assert.match(html, /☐ 待办/)
  assert.match(html, /☑ 已完成/)
  assert.match(html, /<ul>/)
})

test('Markdown 消毒：原始 HTML/脚本/图片标签不注入，非法协议链接不生成 href', () => {
  const html = renderAssistantMarkdown([
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[坏链接](javascript:alert(1))',
    '[数据](data:text/html,<script>alert(1)</script>)',
    '[相对](/etc/passwd)',
    '![远程图](https://tracker.example/pixel.png)',
    '[好链接](https://example.com/a?b=1&c=2 "标题")',
    '[邮件](mailto:me@example.com)',
  ].join('\n'))
  assert.doesNotMatch(html, /<script/i)
  assert.doesNotMatch(html, /<img/i)
  assert.doesNotMatch(html, /href="javascript:/i)
  assert.doesNotMatch(html, /href="data:/i)
  assert.doesNotMatch(html, /href="\/etc\/passwd"/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(html, /href="https:\/\/example\.com\/a\?b=1&amp;c=2"/)
  assert.match(html, /target="_blank"/)
  assert.match(html, /rel="noopener noreferrer nofollow"/)
  assert.match(html, /href="mailto:me@example\.com"/)
  assert.match(html, /远程图/)
  assert.equal(safeMarkdownLink('https://example.com'), true)
  assert.equal(safeMarkdownLink('http://example.com'), true)
  assert.equal(safeMarkdownLink('mailto:a@b.c'), true)
  assert.equal(safeMarkdownLink('javascript:alert(1)'), false)
  assert.equal(safeMarkdownLink('data:text/html,x'), false)
  assert.equal(safeMarkdownLink('//evil.example/x'), false)
  assert.equal(safeMarkdownLink('https://a\nb'), false)
})
