/**
 * Structured HTML paste only converts what the source explicitly declares.
 * Paragraphs, line breaks and unsupported tags must not silently turn into trees.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSingleAnchorHtml, parseStructuredHtml, type HtmlPasteParse } from '../src/view/editor/clipboard-html.ts'
import type { ParsedBlock, ParsedInline } from '../src/core/markdown/parse.ts'

const body = (b: ParsedBlock): string =>
  b.inline.map((it: ParsedInline) => (it.t === 'text' ? it.v : it.t === 'link' ? it.v : `((${it.id}))`)).join('')

const parsed = (html: string): HtmlPasteParse => {
  const r = parseStructuredHtml(html)
  assert.ok(r, `expected structured HTML: ${html}`)
  return r
}

test('no self-declared structure means no conversion', () => {
  assert.equal(parseStructuredHtml('<p>one</p><br><div>two</div>'), null)
  assert.equal(parseStructuredHtml('<span>plain</span>'), null)
  assert.equal(parseStructuredHtml(''), null)
})

test('lists become blocks and nested lists become children', () => {
  const r = parsed('<ul><li>one<ul><li>two</li></ul></li><li>three</li></ul>')
  assert.equal(r.blocks.length, 2)
  assert.equal(body(r.blocks[0]!), 'one')
  assert.equal(body(r.blocks[0]!.children[0]!), 'two')
  assert.equal(body(r.blocks[1]!), 'three')
})

test('省略 li 结束标签时仍按同一列表的兄弟项分块，空项不消失', () => {
  const rows = parsed('<ul><li>甲<li><li>乙</ul>').blocks
  assert.deepEqual(rows.map(body), ['甲', '', '乙'])
})

test('内层 li 只结束本层上一项，显式与省略闭合得到相同树和编号', () => {
  const short = parsed('<blockquote><ul><li>甲<ol><li>乙<li>丙</ol><li>丁</li></ul></blockquote>')
  const full = parsed('<blockquote><ul><li>甲<ol><li>乙</li><li>丙</li></ol></li><li>丁</li></ul></blockquote>')
  assert.deepEqual(short, full)
  const outer = short.blocks[0]!.children
  assert.deepEqual(outer.map(body), ['甲', '丁'])
  assert.deepEqual(outer[0]!.children.map(body), ['1. 乙', '2. 丙'])
})

test('list items retain nested structural content and its order', () => {
  const r = parsed('<ul><li>before<blockquote>quoted</blockquote>between<h3>heading</h3><pre>code</pre>after</li></ul>')
  const item = r.blocks[0]!
  assert.equal(body(item), 'before')
  assert.deepEqual(item.children.map((child) => ({ kind: child.kind, style: child.style, text: child.kind === 'fence' ? child.code : body(child) })), [
    { kind: 'quote', style: undefined, text: 'quoted' },
    { kind: undefined, style: undefined, text: 'between' },
    { kind: undefined, style: undefined, text: 'heading' },
    { kind: 'fence', style: undefined, text: 'code' },
    { kind: undefined, style: undefined, text: 'after' },
  ])
})

test('ordered lists keep their numbers in the text', () => {
  const r = parsed('<ol><li>alpha</li><li>beta</li></ol>')
  assert.deepEqual(r.blocks.map(body), ['1. alpha', '2. beta'])
})

test('headings build a section tree by level', () => {
  const r = parsed('<h2>A</h2><p>B</p><h3>C</h3><p>D</p>')
  assert.equal(r.blocks.length, 1)
  const a = r.blocks[0]!
  assert.equal(body(a), 'A')
  assert.deepEqual(a.children.map(body), ['B', 'C'])
  assert.deepEqual(a.children[1]!.children.map(body), ['D'])
})

test('quote, preformatted code and divider keep their block shapes', () => {
  const r = parsed('<blockquote><p>quoted</p><ul><li>item</li></ul></blockquote><pre><code class="language-ts">if (a &amp;&amp; b)</code></pre><hr>')
  assert.equal(r.blocks[0]!.kind, 'quote')
  assert.equal(body(r.blocks[0]!), 'quoted')
  assert.deepEqual(r.blocks[0]!.children.map(body), ['item'])
  assert.equal(r.blocks[1]!.kind, 'fence')
  assert.equal(r.blocks[1]!.code, 'if (a && b)')
  assert.equal(r.blocks[1]!.lang, 'ts')
  assert.equal(r.blocks[2]!.kind, 'divider')
})

test('引文的段落和列表保持来源顺序，列表后的尾段不并回开头', () => {
  const quote = parsed('<blockquote>甲<ul><li>乙</li></ul>丙</blockquote>').blocks[0]!
  assert.equal(body(quote), '甲')
  assert.deepEqual(quote.children.map(body), ['乙', '丙'])
  const startsWithList = parsed('<blockquote>\n<ul><li>甲</li><li>乙</li></ul>\n<p>丙</p></blockquote>').blocks[0]!
  assert.equal(body(startsWithList), '')
  assert.deepEqual(startsWithList.children.map(body), ['甲', '乙', '丙'])
})

test('引文和列表内的 div 包装不吞列表层级，空项与行内格式保留', () => {
  const quote = parsed(
    '<blockquote><div><p><strong>甲<em>乙</em></strong></p><ul><li><div>丙<ol><li>丁</li><li>戊</li></ol>己</div></li><li></li></ul><p><code>庚</code></p></div></blockquote>',
  ).blocks[0]!
  assert.deepEqual(quote.inline, [
    { t: 'text', v: '甲', marks: { bold: true } },
    { t: 'text', v: '乙', marks: { bold: true, italic: true } },
  ])
  assert.deepEqual(quote.children.map(body), ['丙', '', '庚'])
  assert.deepEqual(quote.children[0]!.children.map(body), ['1. 丁', '2. 戊', '己'])
  assert.deepEqual(quote.children[2]!.inline, [{ t: 'text', v: '庚', marks: { code: true } }])
})

test('引文内多个段落、嵌套引文和代码按顺序保留，源码缩进不生成空项', () => {
  const quote = parsed('<blockquote>\n<p>甲</p>\n<p>乙</p>\n<blockquote>丙</blockquote>\n<div><pre>丁\n戊</pre></div>\n<p>己</p>\n</blockquote>').blocks[0]!
  assert.equal(body(quote), '甲')
  assert.deepEqual(quote.children.map(b => [b.kind, b.code ?? body(b)]), [
    [undefined, '乙'], ['quote', '丙'], ['fence', '丁\n戊'], [undefined, '己'],
  ])
})

test('inline marks and http links land as runs', () => {
  const r = parsed('<ul><li><strong>bold</strong><em>italic</em><del>strike</del><code>code</code><a href="https://a.b/x">link</a></li></ul>')
  assert.deepEqual(r.blocks[0]!.inline, [
    { t: 'text', v: 'bold', marks: { bold: true } },
    { t: 'text', v: 'italic', marks: { italic: true } },
    { t: 'text', v: 'strike', marks: { strike: true } },
    { t: 'text', v: 'code', marks: { code: true } },
    { t: 'link', v: 'link', url: 'https://a.b/x' },
  ])
})

test('链接内的图片按原序贡献备用文字，保留 URL 并提示图片降级', () => {
  const url = 'https://example.test/a'
  const r = parsed(`<blockquote><a href="${url}"><img alt="甲"></a><a href="${url}">乙<span><img alt="丙&amp;丁"></span>戊</a></blockquote>`)
  assert.deepEqual(r.blocks[0]!.inline, [
    { t: 'link', v: '甲', url },
    { t: 'link', v: '乙丙&丁戊', url },
  ])
  assert.deepEqual(r.unsupported, ['image'])
})

test('paragraph breaks flatten and unsupported tags keep their text', () => {
  const r = parsed('<ul><li>one<br>two<table><tr><td>cell</td></tr></table><img alt="pic"></li></ul>')
  assert.equal(body(r.blocks[0]!), 'one two cell pic')
  assert.deepEqual(r.unsupported, ['table', 'image'])
})

test('table becomes an activated list-table container; merges keep positions', () => {
  const r = parsed(
    '<table><tr><th>A</th><th>B</th></tr><tr><td colspan="2">wide</td></tr><tr><td><strong>x</strong><br>y</td><td><p>one</p><p>two</p></td></tr></table>',
  )
  assert.equal(r.blocks.length, 1)
  const t = r.blocks[0]!
  assert.equal(t.view, 'list-table')
  assert.deepEqual(t.children.map(body), ['A', 'B'])
  assert.equal(body(t.children[0]!.children[0]!), 'wide')
  assert.equal(body(t.children[1]!.children[0]!), '', '合并的另一半留空位（位置对齐），不吞内容')
  assert.deepEqual(t.children[0]!.children[1]!.inline, [{ t: 'text', v: 'x', marks: { bold: true } }])
  assert.equal(body(t.children[0]!.children[1]!.children[0]!), 'y', '格内 <br> 落成格的子块')
  assert.equal(body(t.children[1]!.children[1]!), 'one')
  assert.equal(body(t.children[1]!.children[1]!.children[0]!), 'two', '格内 <p> 同样分行')
  assert.deepEqual(r.unsupported, ['table-merged'])
})

test('comments, scripts and non-http links do not become content', () => {
  const r = parsed('<ul><li><!-- hidden -->shown<script>wrong()</script><a href="/local">local</a></li></ul>')
  assert.equal(body(r.blocks[0]!), 'shownlocal')
})

test('parseSingleAnchorHtml：仅一枚 <a>（含 CF_HTML 头与空壳包装）才取出，其它内容/多链接不认', () => {
  assert.deepEqual(
    parseSingleAnchorHtml('<meta charset="utf-8"><a href="https://Example.com/a">Example Domain</a>'),
    { url: 'https://example.com/a', text: 'Example Domain' },
  )
  assert.deepEqual(
    parseSingleAnchorHtml(
      'Version:0.9\r\nStartHTML:0000000105\r\n<html><head><meta charset="utf-8"></head><body><!--StartFragment--><a href="https://example.com/">https://example.com/</a><!--EndFragment--></body></html>',
    ),
    { url: 'https://example.com/', text: 'https://example.com/' },
  )
  assert.deepEqual(parseSingleAnchorHtml('<p><a href="https://example.com/x"></a></p>'), {
    url: 'https://example.com/x',
    text: '',
  })
  assert.equal(parseSingleAnchorHtml('see <a href="https://example.com/x">x</a>'), null)
  assert.equal(parseSingleAnchorHtml('<a href="https://example.com/x">a</a><a href="https://example.com/y">b</a>'), null)
  assert.equal(parseSingleAnchorHtml('<a href="/local">x</a>'), null)
  assert.equal(parseSingleAnchorHtml('<ul><li><a href="https://example.com/x">x</a></li></ul>'), null)
})
