/**
 * 浏览器复制链接的多格式剪贴板判据：HTML 单 <a>、text/uri-list、plain+html 组合。
 * 本质是地址才自动取标题；作者链接文字保留。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  clipboardLinkCandidate,
  clipboardLinkFromExtras,
  clipboardTextFallback,
  pasteLinkAnchorHtml,
  uriListUrls,
} from '../src/view/editor/clipboard-link.ts'

test('Edge 多格式 plain+html：HTML 单 <a> 文字=URL / 空文字 → 链接候选且自动取标题', () => {
  assert.deepEqual(
    clipboardLinkCandidate({
      text: 'https://example.com/',
      html: '<html>\r\n<body>\r\n<!--StartFragment--><html><head></head><body><a href="https://example.com/">https://example.com/</a></body></html><!--EndFragment-->\r\n</body>\r\n</html>',
    }),
    { url: 'https://example.com/', text: 'https://example.com/', autoTitle: true },
  )
  assert.deepEqual(
    clipboardLinkCandidate({
      text: 'https://example.com/',
      html: '<meta charset="utf-8"><a href="https://example.com/">https://example.com/</a>',
    }),
    { url: 'https://example.com/', text: 'https://example.com/', autoTitle: true },
  )
  assert.deepEqual(
    clipboardLinkCandidate({
      text: 'https://example.com/',
      html: '<a href="https://example.com/"></a>',
    }),
    { url: 'https://example.com/', text: '', autoTitle: true },
  )
  // CF_HTML 头 + 大小写不同的 URL 仍按同一地址认定
  assert.deepEqual(
    clipboardLinkCandidate({
      text: 'HTTPS://Example.com/a',
      html: 'Version:0.9\r\nStartHTML:1\r\n<html><body><!--StartFragment--><a href="HTTPS://Example.com/a">HTTPS://Example.com/a</a><!--EndFragment--></body></html>',
    }),
    { url: 'https://example.com/a', text: 'HTTPS://Example.com/a', autoTitle: true },
  )
})

test('HTML 作者自定义链接文字保留：即使 plain 是 URL 也不自动取标题', () => {
  assert.deepEqual(
    clipboardLinkCandidate({
      text: 'https://example.com/a',
      html: '<a href="https://example.com/a">Example Domain</a>',
    }),
    { url: 'https://example.com/a', text: 'Example Domain', autoTitle: false },
  )
  assert.deepEqual(
    clipboardLinkCandidate({
      text: 'Custom Label',
      html: '<span><a href="https://example.com/a">Custom Label</a></span>',
    }),
    { url: 'https://example.com/a', text: 'Custom Label', autoTitle: false },
  )
})

test('单链接图片的备用文字用作作者标题，空 alt 仍自动取标题', () => {
  const url = 'https://example.test/a'
  const candidate = (alt: string) => clipboardLinkCandidate({ text: url, html: `<a href="${url}"><img alt="${alt}"></a>` })
  assert.deepEqual(candidate('甲'), { url, text: '甲', autoTitle: false })
  assert.deepEqual(candidate(''), { url, text: '', autoTitle: true })
})

test('text/uri-list：仅 URL（含注释/CRLF）自动取标题；多枚交给文本回退按行落链', () => {
  assert.deepEqual(clipboardLinkCandidate({ text: '', uriList: 'https://Example.com/a\r\n' }), {
    url: 'https://example.com/a',
    text: '',
    autoTitle: true,
  })
  assert.deepEqual(
    clipboardLinkCandidate({ text: '', uriList: '# comment\r\nhttps://example.com/a\r\n' }),
    { url: 'https://example.com/a', text: '', autoTitle: true },
  )
  assert.deepEqual(clipboardLinkCandidate({ text: 'https://example.com/a', uriList: 'https://example.com/a' }), {
    url: 'https://example.com/a',
    text: 'https://example.com/a',
    autoTitle: true,
  })
  assert.deepEqual(uriListUrls('https://a.b/1\r\n# c\r\nhttps://a.b/2'), ['https://a.b/1', 'https://a.b/2'])
  assert.equal(clipboardLinkCandidate({ text: '', uriList: 'https://a.b/1\r\nhttps://a.b/2' }), null)
  assert.equal(
    clipboardTextFallback('', 'https://a.b/1\r\nhttps://a.b/2'),
    'https://a.b/1\nhttps://a.b/2',
  )
  assert.equal(clipboardTextFallback('keep me', 'https://a.b/1'), 'keep me')
})

test('macOS Edge 私有剪贴板：titled-hyperlink / link-preview 取出作者标题且不自动取标题', () => {
  const html = `<meta charset='utf-8'><a href="https://leay.net/">养恐龙</a>`
  const preview = '{"domain":"leay.net","title":"养恐龙","type":"website","url":"https://leay.net/"}'
  assert.deepEqual(clipboardLinkFromExtras({ html, preview }), {
    url: 'https://leay.net/',
    text: '养恐龙',
    autoTitle: false,
  })
  assert.deepEqual(clipboardLinkFromExtras({ preview }), {
    url: 'https://leay.net/',
    text: '养恐龙',
    autoTitle: false,
  })
  assert.equal(pasteLinkAnchorHtml(clipboardLinkFromExtras({ html })!), '<a href="https://leay.net/">养恐龙</a>')
  assert.equal(pasteLinkAnchorHtml(clipboardLinkFromExtras({ preview })!), '<a href="https://leay.net/">养恐龙</a>')
  assert.equal(
    pasteLinkAnchorHtml(clipboardLinkFromExtras({ preview: '{"url":"https://leay.net/","title":"<A&B>"}' })!),
    '<a href="https://leay.net/">&lt;A&amp;B&gt;</a>',
  )
  // 锚文字只是地址、预览 JSON 带同一链接的标题：用预览标题，不再回去联网取标题
  assert.deepEqual(clipboardLinkFromExtras({ html: '<a href="https://leay.net/">https://leay.net/</a>', preview }), {
    url: 'https://leay.net/',
    text: '养恐龙',
    autoTitle: false,
  })
  // 预览指向别的地址时不许把它的标题安到这枚锚上
  assert.deepEqual(
    clipboardLinkFromExtras({
      html: '<a href="https://leay.net/">https://leay.net/</a>',
      preview: '{"url":"https://other.example/","title":"别的页"}',
    }),
    { url: 'https://leay.net/', text: 'https://leay.net/', autoTitle: true },
  )
  assert.equal(clipboardLinkFromExtras(null), null)
  assert.equal(clipboardLinkFromExtras({ html: 'not html' }), null)
  assert.equal(clipboardLinkFromExtras({ preview: '{bad' }), null)
  assert.equal(clipboardLinkFromExtras({ html: '<a href="javascript:alert(1)">x</a>' }), null)
})

test('结构化 HTML / Markdown / 带 URL 的普通散文不误判为「单链接剪贴板」', () => {
  assert.equal(
    clipboardLinkCandidate({
      text: 'https://example.com/',
      html: '<ul><li><a href="https://example.com/">Example</a></li></ul>',
    }),
    null,
  )
  assert.equal(clipboardLinkCandidate({ text: '[Example](https://example.com/)' }), null)
  assert.equal(clipboardLinkCandidate({ text: '看 https://example.com/ 这里', html: '<p>看 <a href="https://example.com/">Example</a></p>' }), null)
})
