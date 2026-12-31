/**
 * 粘贴路由候选表：优先级只写一遍（引用味 ＞ 结构化 HTML ＞ 强信号 Markdown ＞ 行内 ＞ 字面），
 * 光标态与块选区态共用这份表当执行器；显式命令以 force 参与同一张表。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { blocksOfParsed, mkBlock, plainOutlineOfRoots, walkForest } from '../src/core/index.ts'
import { clipboardCandidates } from '../src/view/editor/clipboard-route.ts'
import type { ClipboardRefs } from '../src/view/editor/clipboard-flavor.ts'

const refs: ClipboardRefs = { ids: ['b1'] }
const structuredHtml = '<ul><li>one</li><li>two</li></ul>'
const strongMd = '# 标题\n正文在这里说明。\n- 甲项在这里\n- 乙项在这里\n- 丙项在这里'
const inlineText = '这是**加粗**的文字说明。'
const plainText = '普通散文第一段在这里。\n普通散文第二段在这里。'

const project = mkBlock('项目调研')
const notes = mkBlock('整理纪要')
notes.children = [mkBlock('归纳结论')]
project.children = [mkBlock('访谈用户'), notes]
const outline = plainOutlineOfRoots([project, mkBlock('执行落地')])

test('复制的纯文本大纲经外部中转后保留五行原文与深度，Tab 和 CRLF 同义', () => {
  assert.equal(outline, '项目调研\n  访谈用户\n  整理纪要\n    归纳结论\n执行落地')
  for (const text of [outline, outline.replaceAll('  ', '\t').replaceAll('\n', '\r\n') + '\r\n']) {
    const { outline: tree, grid } = clipboardCandidates({ refs: null, text })
    assert.ok(tree)
    assert.equal(grid, undefined)
    const roots = blocksOfParsed(tree.blocks, { find: () => undefined })
    const depths: number[] = []
    walkForest(roots, (_, { path }) => { depths.push(path.length - 1) })
    assert.deepEqual(depths, [0, 1, 1, 2, 0])
    assert.equal(plainOutlineOfRoots(roots), outline)
  }
})

test('仅缩进信号有歧义时逐行字面粘贴，不能交给 Markdown 合段', () => {
  for (const text of [
    '父项\n  子项',
    outline.replace('  访谈', '   访谈'),
    outline.replace('  访谈', '\t访谈'),
    outline.replace('    归纳', '      归纳'),
    outline.replace('  整理', ' \t整理'),
    outline.replace('项目调研', 'if ready:'),
    '这是一段话，\n  中间有软换行，\n  后面继续说明，\n    还没结束。\n下一段。',
    '开始记录\n  第一行正文\n  第二行正文\n  第三行正文\n回到正文',
    'def collect():\n    if ready:\n        run()\n    return result',
  ]) {
    const c = clipboardCandidates({ refs: null, text })
    assert.equal(c.outline ?? c.markdown ?? c.grid ?? c.link, undefined, text)
    assert.equal(c.inline, false, text)
  }
})

test('三行两层父子关系也能还原，英文短标题无需凑成散文句子', () => {
  for (const text of ['计划\n  调研\n    准备访谈', 'Plan\n  Research\n    Interviews', 'Plan\n  Research\n  Draft\n    Review\nShip']) {
    const { outline: tree } = clipboardCandidates({ refs: null, text })
    assert.ok(tree, text)
    assert.equal(plainOutlineOfRoots(blocksOfParsed(tree.blocks, { find: () => undefined })), text)
  }
})

test('数字和 URL 保留字面，制表符分栏仍走表格', () => {
  const text = outline.replace('归纳结论', '结论 2026 https://example.org/report')
  const c = clipboardCandidates({ refs: null, text })
  assert.ok(c.outline)
  assert.equal(plainOutlineOfRoots(blocksOfParsed(c.outline.blocks, { find: () => undefined })), text)
  const tsv = clipboardCandidates({ refs: null, text: '阶段\t负责人\n  访谈用户\t小王\n  整理纪要\t小李\n    归纳结论\t小周' })
  assert.equal(tsv.grid?.blocks[0]?.view, 'list-table')
  assert.equal(tsv.markdown, undefined)
})

test('缩进大纲不越过内部引用、结构 HTML 和显式命令', () => {
  assert.equal(clipboardCandidates({ refs, text: outline }).outline, undefined)
  const html = clipboardCandidates({ refs: null, text: outline, html: structuredHtml })
  assert.ok(html.structured)
  assert.equal(html.outline, undefined)
  assert.deepEqual(clipboardCandidates({ refs: null, text: outline }, 'plain'), { refs: null, inline: false })
  assert.equal(clipboardCandidates({ refs: null, text: outline }, 'markdown').markdown?.blocks.length, 1)
  assert.equal(clipboardCandidates({ refs: null, text: outline }).markdown, undefined)
})

test('引用味在场 ⇒ 只出 refs（其余档不算）', () => {
  const c = clipboardCandidates({ refs, text: strongMd, html: structuredHtml })
  assert.equal(c.refs, refs)
  assert.equal(c.structured, undefined)
  assert.equal(c.markdown, undefined)
  assert.equal(c.inline, false)
})

test('结构化 HTML 在场 ⇒ structured 候选在（优先于 Markdown 候选执行）', () => {
  const c = clipboardCandidates({ refs: null, text: strongMd, html: structuredHtml })
  assert.ok(c.structured && c.structured.blocks.length > 0)
  assert.ok(c.markdown, 'Markdown 候选同时算出，执行器先试 structured')
})

test('纯呈现 HTML 不算结构，落到 Markdown 候选', () => {
  const c = clipboardCandidates({ refs: null, text: strongMd, html: '<p>one</p><span>two</span>' })
  assert.equal(c.structured, undefined)
  assert.ok(c.markdown && c.markdown.blocks.length > 0)
})

test('弱信号 + 行内强记号 ⇒ 无 markdown 候选、inline 为真', () => {
  const c = clipboardCandidates({ refs: null, text: inlineText })
  assert.equal(c.markdown, undefined)
  assert.equal(c.inline, true)
})

test('行内公式 ⇒ inline 候选（不落字面）', () => {
  const c = clipboardCandidates({ refs: null, text: '结果为 $E=mc^2$。' })
  assert.equal(c.markdown, undefined)
  assert.equal(c.inline, true)
})

test('块级公式 ⇒ markdown 候选（交给 pasteParsed 落数学块）', () => {
  const c = clipboardCandidates({ refs: null, text: '$$1+1=2$$' })
  assert.equal(c.inline, false)
  assert.ok(c.markdown && c.markdown.blocks.length > 0)
})

test('纯散文 ⇒ 全空候选', () => {
  const c = clipboardCandidates({ refs: null, text: plainText })
  assert.equal(c.markdown, undefined)
  assert.equal(c.inline, false)
})

test('force plain ⇒ 一切升级关闭（refs 也不认）', () => {
  const c = clipboardCandidates({ refs, text: strongMd, html: structuredHtml }, 'plain')
  assert.deepEqual(c, { refs: null, inline: false })
})

test('force markdown ⇒ 无视 HTML 与 refs，按文本解析', () => {
  const c = clipboardCandidates({ refs, text: plainText, html: structuredHtml }, 'markdown')
  assert.equal(c.refs, null)
  assert.equal(c.structured, undefined)
  assert.ok(c.markdown && c.markdown.blocks.length > 0, '显式档对什么文本都解析')
  assert.equal(c.inline, false)
})

test('Edge 多格式复制链接：plain+html 单 <a> 文字=URL / text/uri-list → link 候选且 autoTitle', () => {
  const htmlLink = clipboardCandidates({
    refs: null,
    text: 'https://example.com/',
    html: '<html>\r\n<body>\r\n<!--StartFragment--><html><head></head><body><a href="https://example.com/">https://example.com/</a></body></html><!--EndFragment-->\r\n</body>\r\n</html>',
  })
  assert.equal(htmlLink.structured, undefined)
  assert.deepEqual(htmlLink.link, { url: 'https://example.com/', text: 'https://example.com/', autoTitle: true })
  assert.equal(htmlLink.inline, false)

  const uriOnly = clipboardCandidates({ refs: null, text: '', uriList: 'https://example.com/a\r\n' })
  assert.deepEqual(uriOnly.link, { url: 'https://example.com/a', text: '', autoTitle: true })
})

test('纯文本恰好整个 URL ⇒ 单链接候选（可自动取标题）；句中 URL 仍走文本粘贴', () => {
  const bare = clipboardCandidates({ refs: null, text: 'https://Example.com/a' })
  assert.deepEqual(bare.link, { url: 'https://example.com/a', text: 'https://Example.com/a', autoTitle: true })
  assert.equal(bare.inline, false)
  const prose = clipboardCandidates({ refs: null, text: '看 https://example.com/a 这里' })
  assert.equal(prose.link, undefined)
})

test('复制链接带作者文字：link 候选保留文字且不自动取标题；结构化 HTML 仍优先', () => {
  const custom = clipboardCandidates({
    refs: null,
    text: 'https://example.com/a',
    html: '<a href="https://example.com/a">Example Domain</a>',
  })
  assert.deepEqual(custom.link, { url: 'https://example.com/a', text: 'Example Domain', autoTitle: false })

  const structured = clipboardCandidates({
    refs: null,
    text: 'https://example.com/',
    html: '<ul><li><a href="https://example.com/">Example</a></li></ul>',
  })
  assert.ok(structured.structured)
  assert.equal(structured.link, undefined)
})
