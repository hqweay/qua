/**
 * 粘贴解析的判据：结构进树、字面不丢、不支持的降级成字面并提示。
 * 标题只建父子关系与 `_style:'h'`——级别不落盘，字号也不是数据。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMarkdown, type ParsedBlock, type ParsedInline } from '../src/core/markdown/parse.ts'

const body = (b: ParsedBlock): string =>
  b.inline.map((it: ParsedInline) => (it.t === 'text' ? it.v : it.t === 'link' ? it.v : `((${it.id}))`)).join('')

test('行内：粗/斜/删/代码、外链白名单、非 http(s) 留原文、引用记号', () => {
  const r = parseMarkdown('**粗** _斜_ ~~删~~ `码` [名](https://a.b/x) [内](/p) ((0123456789abcdef))')
  const b = r.blocks[0]!
  assert.deepEqual(b.inline, [
    { t: 'text', v: '粗', marks: { bold: true } },
    { t: 'text', v: ' ' },
    { t: 'text', v: '斜', marks: { italic: true } },
    { t: 'text', v: ' ' },
    { t: 'text', v: '删', marks: { strike: true } },
    { t: 'text', v: ' ' },
    { t: 'text', v: '码', marks: { code: true } },
    { t: 'text', v: ' ' },
    { t: 'link', v: '名', url: 'https://a.b/x' },
    { t: 'text', v: ' [内](/p) ' },
    { t: 'ref', id: '0123456789abcdef' },
  ])
  assert.ok(r.unsupported.includes('link'), '相对链接没有落点，降级成原文并提示')
})

test('节树：标题正文与后续内容同级为子块，子标题再下一层；标题带 h 样式', () => {
  const r = parseMarkdown('# A\n正文\n## B\n子\n# C')
  assert.equal(r.blocks.length, 2, '两个一级标题是两个根')
  const a = r.blocks[0]!
  assert.equal(body(a), 'A')
  assert.equal(a.style, 'h')
  assert.deepEqual(a.children.map(body), ['正文', 'B'])
  assert.equal(a.children[0]!.style, 'p')
  assert.equal(a.children[1]!.style, 'h')
  assert.deepEqual(a.children[1]!.children.map(body), ['子'])
  assert.equal(body(r.blocks[1]!), 'C')
})

test('节树：跳级归一，空节是叶子父块，正文空的标题也留着', () => {
  const r = parseMarkdown('# A\n### C\n## B')
  const a = r.blocks[0]!
  assert.deepEqual(a.children.map(body), ['C', 'B'])
  assert.deepEqual(a.children[0]!.children, [], 'C 没有正文就是叶子父块')
  assert.deepEqual(a.children[1]!.children, [])
})

test('列表：缩进成子块；有序列表是样式，编号不留在正文里', () => {
  const r = parseMarkdown('- 一\n  - 二\n    - 三\n- 四\n\n1. 第一\n2. 第二')
  assert.equal(r.blocks.length, 4, '空行分出两段，同级列表项是并列块')
  assert.equal(body(r.blocks[0]!), '一')
  assert.equal(r.blocks[0]!.style, 'ul')
  assert.equal(body(r.blocks[0]!.children[0]!), '二')
  assert.equal(body(r.blocks[0]!.children[0]!.children[0]!), '三')
  assert.equal(body(r.blocks[1]!), '四')
  assert.equal(body(r.blocks[2]!), '第一')
  assert.equal(r.blocks[2]!.style, 'ol')
  assert.equal(body(r.blocks[3]!), '第二')
})

test('引文、分割线与围栏：引文有类型，围栏整段代码', () => {
  const r = parseMarkdown('> 一句\n\n---\n\n```ts\nconst x = 1\n```')
  assert.equal(r.blocks[0]!.kind, 'quote')
  assert.equal(r.blocks[0]!.children.length, 1, '一句就是一个 Markdown 块')
  assert.equal(body(r.blocks[0]!.children[0]!), '一句')
  assert.equal(r.blocks[0]!.children[0]!.style, 'p')
  assert.equal(r.blocks[1]!.kind, 'divider')
  assert.equal(r.blocks[2]!.kind, 'fence')
  assert.equal(r.blocks[2]!.lang, 'ts')
  assert.deepEqual(r.unsupported, [], '围栏已有代码编辑面，不再当不支持语法')
  assert.equal(r.blocks[2]!.code, 'const x = 1')
})

test('不支持的块降级成字面并各自提示；任务项落成复选框块', () => {
  const r = parseMarkdown(
    '- [ ] 待办 **不转**\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n![图](/x.png)\n\n<div>html</div>\n\n[^1]: 脚注',
  )
  assert.deepEqual(r.unsupported, ['image', 'html', 'footnote'])
  assert.equal(r.blocks[0]!.kind, 'checkbox')
  assert.equal(r.blocks[0]!.checked, undefined, '未勾选不落重复标记')
  assert.deepEqual(r.blocks.map(body), ['待办 不转', '', '![图](/x.png)', '<div>html</div>', '[^1]: 脚注'])
  const table = r.blocks[1]!
  assert.equal(table.view, 'list-table', '表落成大纲表格容器：表头为直接子块、格为其孩子')
  assert.deepEqual(table.children.map(body), ['a', 'b'])
  assert.deepEqual(table.children.map((c) => c.children.map(body)), [['1'], ['2']])
})

test('表格：格的行内形状原样带走，短行补空块保持矩形', () => {
  const r = parseMarkdown('| **名** | 链 |\n| --- | --- |\n| [x](https://a.b) |\n| 1 | 2 |')
  const table = r.blocks[0]!
  assert.equal(table.view, 'list-table')
  assert.deepEqual(table.children[0]!.inline, [{ t: 'text', v: '名', marks: { bold: true } }])
  const firstCol = table.children[0]!
  assert.deepEqual(firstCol.children[0]!.inline, [{ t: 'link', v: 'x', url: 'https://a.b' }])
  assert.deepEqual(
    table.children[1]!.children.map(body),
    ['', '2'],
    '首数据行第二格缺席 ⇒ 补空块（位置对齐，不补会静默错行）',
  )
  assert.deepEqual(r.unsupported, [])
})
