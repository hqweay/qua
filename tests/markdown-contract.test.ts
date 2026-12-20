/**
 * **Markdown 契约**：进来什么、出去还是什么。
 *
 * 两层断言：
 *   · 实测缺陷逐条；以及旧出口（无 `_style`）的逐字节形状；
 *   · 往返不动点 `decode(encode(decode(x))) = decode(x)` 在规范例句子集上成立。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseMarkdown } from '../src/core/markdown/parse.ts'
import { decodeMarkdown, type MdInline } from '../src/core/markdown/decode.ts'
import { blocksOfParsed } from '../src/core/markdown/build.ts'
import { markdownDocumentOf, markdownInlineOf, markdownOutlineOf, markdownOutlineOfRoots } from '../src/core/markdown/render.ts'
import { blockTypeOf, mkBlock, styleOf, type Block } from '../src/core/model/model.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'
import { QUOTE_TYPE } from '../src/core/model/types.ts'
import { checklistCheckedOf, isChecklistBlock } from '../src/core/props/props.ts'

const noFind = () => undefined
const forestOf = (md: string): Block[] => blocksOfParsed(parseMarkdown(md).blocks, { find: noFind })
const forestPreservedOf = (md: string): Block[] =>
  blocksOfParsed(parseMarkdown(md, { preserveTrailingSpaces: true }).blocks, { find: noFind })
const body = (b: Block): string => plainText(b.content)

/** 块树的可比投影：样式、类型、正文语义、子块（忽略 id／时刻／标记顺序） */
const project = (b: Block): unknown => ({
  type: blockTypeOf(b),
  style: styleOf(b),
  start: b.props?._start ?? null,
  code: b.props?._code ?? null,
  lang: b.props?._lang ?? null,
  checklist: isChecklistBlock(b) ? checklistCheckedOf(b) : null,
  text: plainText(b.content),
  runs: b.content.map((r) => {
    if (r.t === 'text') return { t: 'text', v: r.v, marks: r.marks ?? null }
    if (r.t === 'link') return { t: 'link', v: r.v, url: r.url, title: r.title ?? null }
    if (r.t === 'ref') return { t: 'ref', to: r.to ?? r.label ?? null }
    return { t: 'asset', asset: r.asset }
  }),
  children: b.children.map(project),
})

const page = (name: string, children: Block[] = []): Block => {
  const b = mkBlock('', { props: { _aliases: [name], _lists: ['page'] } })
  b.children = children
  return b
}

/* ------------------------------------------------------------ 实测缺陷 */

test('下划线不是强调：snake_case 原样保留', () => {
  const f = forestOf('snake_case_name and file_name_here, a * b * c')
  assert.equal(body(f[0]!), 'snake_case_name and file_name_here, a * b * c')
  assert.ok(f[0]!.content.every((r) => r.t !== 'text' || r.marks === undefined || r.marks.italic !== true))
})

test('嵌套强调：粗体里的斜体都在', () => {
  const f = forestOf('**bold *nested* bold**')
  const runs = f[0]!.content.filter((r) => r.t === 'text')
  assert.ok(runs.some((r) => r.v === 'nested' && r.t === 'text' && r.marks?.bold && r.marks?.italic))
  assert.equal(body(f[0]!), 'bold nested bold')
})

test('硬换行是规范语法：默认并格成一个空格、记未建模的 hardbreak', () => {
  const r = parseMarkdown('line one  \nline two')
  assert.equal(r.blocks.length, 1)
  assert.equal(body(blocksOfParsed(r.blocks, { find: noFind })[0]!), 'line one line two')
  assert.ok(r.unsupported.includes('hardbreak'), '硬换行仍是未建模构造，不伪装成双空格')
})

test('默认吞行末空格：段尾、列表项与 EOF 的尾空格不进块（规范行为）', () => {
  assert.equal(body(forestOf('alpha   \n\nbeta ')[0]!), 'alpha')
  assert.equal(body(forestOf('alpha   \n\nbeta ')[1]!), 'beta')
  const items = forestOf('- one   \n- two ')
  assert.equal(body(items[0]!), 'one')
  assert.equal(body(items[1]!), 'two')
  assert.equal(body(forestOf('alpha   ')[0]!), 'alpha')
})

test('CJK 软换行的并格不补空格：默认带不带尾空格结果同形', () => {
  assert.equal(body(forestOf('你好\n世界')[0]!), '你好世界')
  assert.equal(body(forestOf('你好 \n世界')[0]!), '你好世界')
})

test('开关保真（模板字面面）：硬换行、段尾、列表项与 EOF 的行末空格都进块', () => {
  const r = parseMarkdown('line one  \nline two', { preserveTrailingSpaces: true })
  assert.equal(body(blocksOfParsed(r.blocks, { find: noFind })[0]!), 'line one  line two')
  assert.equal(r.unsupported.includes('hardbreak'), false, '空格已进正文，没有悬空的硬换行记号')
  assert.equal(body(forestPreservedOf('alpha   \n\nbeta ')[0]!), 'alpha   ')
  assert.equal(body(forestPreservedOf('alpha   \n\nbeta ')[1]!), 'beta ')
  const items = forestPreservedOf('- one   \n- two ')
  assert.equal(body(items[0]!), 'one   ')
  assert.equal(body(items[1]!), 'two ')
  assert.equal(body(forestPreservedOf('alpha   ')[0]!), 'alpha   ')
  assert.equal(body(forestPreservedOf('你好 \n世界')[0]!), '你好 世界', '模板里手敲的分隔空格不被并格规则吃掉')
})

test('视觉空块出口就是空块：空白/制表/零宽正文不落成 &#x20; 等字符引用', () => {
  const outline = (b: Block): string => markdownOutlineOfRoots([b], { find: noFind })
  for (const content of [' ', '  ', '\t', '\n', '\u200b', '\u00a0']) {
    assert.equal(outline(mkBlock(content)), '-', `空块 ${JSON.stringify(content)} 不该带出字符引用`)
    assert.equal(outline(mkBlock(content, { props: { _style: 'p' } })), '', '段落空块出口为空')
    assert.equal(outline(mkBlock(content, { props: { _style: 'h' } })), '#', '标题空块只留井号')
  }
  const bold = mkBlock([{ t: 'text', v: ' ', marks: { bold: true } }])
  assert.equal(outline(bold), '-', '只有空白加格式的块也是空块，不留空格式包层')
  assert.equal(markdownInlineOf(textRuns(' ')), '', '行内出口同一口径')
  // 行内代码是可见记号（反引号包着空格），不是空块：规范例句 `&#9;`/代码段空白仍要往返保真
  const code = mkBlock([{ t: 'text', v: ' ', marks: { code: true } }])
  assert.equal(outline(code), '- ` `')
})

test('块是一行：文本 run 里混进的换行按空格压平，不切行也不出 &#xA;', () => {
  assert.equal(markdownOutlineOfRoots([mkBlock('a\n\nb')], { find: noFind }), '- a  b')
  assert.equal(markdownOutlineOfRoots([mkBlock('a\r\nb')], { find: noFind }), '- a b')
})

test('全角有序标记粘贴进来是同一份 ol：任意数字/顿号/无空格/混写，起始数落在段首', () => {
  const f = forestOf('１．甲\n２．乙\n3、丙')
  assert.deepEqual(f.map((b) => styleOf(b)), ['ol', 'ol', 'ol'])
  assert.deepEqual(f.map(body), ['甲', '乙', '丙'])
  const g = forestOf('７．丙\n８．丁')
  assert.equal(g[0]!.props?._start, 7, '段首项的起始数照写')
  assert.equal(g[1]!.props?._start, undefined, '后续项不落起始数（派生只读段首）')
  const q = forestOf('> １．引文甲\n> ２．引文乙')[0]!
  assert.deepEqual(q.children.map((b) => styleOf(b)), ['ol', 'ol'], '引文里的全角编号同样成列')
  const j = forestOf('１。甲\n２。乙')
  assert.deepEqual(j.map((b) => styleOf(b)), ['ol', 'ol'], '句号形与点号形同一记号')
  assert.deepEqual(j.map(body), ['甲', '乙'])
})

test('全角有序标记不误吃：小数、围栏内、超 9 位原样留字面', () => {
  assert.equal(body(forestOf('价格是３．５元')[0]!), '价格是３．５元')
  assert.equal(forestOf('```\n１．code\n```')[0]!.props?._code, '１．code', '围栏内不是标记，代码原样')
  assert.equal(body(forestOf('１２３４５６７８９０．太长')[0]!), '１２３４５６７８９０．太长')
})

test('有序列表的续段与子列表都归属这一项', () => {
  const f = forestOf('1. First\n   continuation\n   - sub')
  assert.equal(f.length, 1)
  assert.equal(styleOf(f[0]!), 'ol')
  assert.equal(body(f[0]!), 'First continuation')
  assert.equal(body(f[0]!.children[0]!), 'sub')
})

test('多行引文是一个容器，不是每行一个', () => {
  const f = forestOf('> line one\n> line two')
  assert.equal(f.length, 1)
  assert.equal(blockTypeOf(f[0]!), QUOTE_TYPE)
  assert.equal(body(f[0]!.children[0]!), 'line one line two')
})

test('带标题的链接与自动链：地址不被写坏', () => {
  const f = forestOf('[docs](https://example.com/a "t") 与 <https://auto.example>')
  const links = f[0]!.content.filter((r) => r.t === 'link')
  assert.deepEqual(
    links.map((r) => (r.t === 'link' ? r.url : '')),
    ['https://example.com/a', 'https://auto.example'],
  )
  const out = markdownOutlineOfRoots(f, { find: noFind })
  assert.match(out, /\[docs\]\(<https:\/\/example\.com\/a> "t"\)/, '说明也随链接写回')
})

test('setext 标题读成标题', () => {
  const r = parseMarkdown('Title\n=====\n\nbody')
  assert.equal(r.blocks[0]!.style, 'h')
  assert.equal(r.blocks[0]!.children[0]!.style, 'p')
})

test('文档投影不把有子块的块发两遍', () => {
  const parent = mkBlock('父节')
  parent.children = [mkBlock('叶子')]
  const md = markdownDocumentOf(page('文档', [parent]))
  assert.equal(md.split('父节').length - 1, 1)
})

test('单行引文往返不再多出项目符号', () => {
  const first = forestOf('> hello')
  const out = markdownOutlineOfRoots(first, { find: noFind })
  assert.equal(out, '> hello')
  assert.equal(body(forestOf(out)[0]!.children[0]!), 'hello')
})

test('嵌套引文保持嵌套', () => {
  const f = forestOf('> outer\n> > inner')
  const inner = f[0]!.children.find((c) => blockTypeOf(c) === QUOTE_TYPE)
  assert.ok(inner, '内层引文是一个引文容器')
  assert.equal(body(inner!.children[0]!), 'inner')
})

test('旧出口形状（无 _style）不变：页标题、描述、嵌套 bullet', () => {
  const root = page('页', [(() => { const b = mkBlock('父'); b.children = [mkBlock('子')]; return b })()])
  root.content = textRuns('描述')
  assert.equal(markdownOutlineOf(root), '# 页\n描述\n\n- 父\n  - 子')
})

/* ------------------------------------------------------------ 往返 */

const CORPUS: string[] = [
  'a\n\nb',
  '**bold** and *em* and ~~del~~',
  '**bold *nested* bold**',
  '`code` and ``a`b``',
  '# Heading\n\nText',
  'Setext\n======\n\nText',
  '### Three',
  '- a\n- b\n  - c',
  '+ a\n* b',
  '1. one\n2. two',
  '3. three\n4. four',
  '- item\n\n  second paragraph',
  '> quote\n> > nested',
  '> - list in quote',
  '```ts\nconst x = 1\n```',
  '    indented code',
  '---',
  '[link](https://example.com)',
  '[ref][x]\n\n[x]: https://example.com',
  '<https://example.com>',
  '![alt](img.png)',
  '<div>html</div>',
  '| a | b |\n| --- | --- |\n| 1 | 2 |',
  '- [ ] task',
  'snake_case_name and a * b * c',
  '中文段落\n换行并格',
  'escaped \\* star & entity &amp;',
  '1. foo\n\n   - bar\n   - baz',
  'a  \nb',
  '[^1]: footnote',
  '<u>x</u> and y',
  '[x](https://example.com "title")',
  "[x](https://example.com 'single')",
  '[x](https://example.com "a (b) \\"c\\"")',
  '[x](https://example.com "line1\nline2")',
]

for (const source of CORPUS) {
  test(`往返：${JSON.stringify(source)}`, () => {
    const first = forestOf(source)
    const out = markdownOutlineOfRoots(first, { find: noFind })
    const second = forestOf(out)
    assert.deepEqual(second.map(project), first.map(project), `写出的是：${JSON.stringify(out)}`)
  })
}

/* ------------------------------------------------------------ 规范例句 */

interface SpecExample {
  markdown: string
  example: number
  section: string
}

/**
 * B 档（已登记的正常化，不是丢内容）：
 *   · HTML 先当文字：多行 HTML 的软换行并格；列表项里的 HTML 块降成段落时，
 *     「首段是行还是子块」在 Markdown 里没有区别；
 *   · 畸形链接目标（跨行、`]` 在自动链里）读成字面文字，软换行并格；
 *   · 相邻两个不同分隔符的有序列表合并（已知且暂缓的合并）。
 */
const KNOWN_B = new Set([175, 196, 302, 491, 526, 538, 615, 616, 625, 642, 643])

const SPEC = JSON.parse(
  readFileSync(new URL('./fixtures/markdown/commonmark-0.31.2.json', import.meta.url), 'utf8'),
) as SpecExample[]

test('CommonMark 652 条例句：A 档逐条往返（B 档 11 条已登记）', () => {
  const checked: number[] = []
  for (const example of SPEC) {
    if (KNOWN_B.has(example.example)) continue
    const first = forestOf(example.markdown)
    const out = markdownOutlineOfRoots(first, { find: noFind })
    const second = forestOf(out)
    assert.deepEqual(
      second.map(project),
      first.map(project),
      `例句 ${example.example}（${example.section}）写出的是：${JSON.stringify(out)}`,
    )
    checked.push(example.example)
  }
  assert.equal(checked.length, SPEC.length - KNOWN_B.size)
})

/* ------------------------------------------------------------ 链接说明（title） */

/** 从解码树里取 http(s) 链接的说明（与显示文本、地址分开） */
function httpTitlesOf(md: string): string[] {
  const out: string[] = []
  const walk = (nodes: readonly MdInline[]): void => {
    for (const node of nodes) {
      if (node.type === 'link') {
        if (/^https?:/i.test(node.url) && node.title) out.push(`${node.url}\u0000${node.title}`)
        walk(node.children as MdInline[])
      } else if (node.type === 'emphasis' || node.type === 'strong' || node.type === 'delete') {
        walk(node.children as MdInline[])
      }
    }
  }
  const visit = (nodes: readonly any[]): void => {
    for (const node of nodes) {
      if (node.type === 'paragraph' || node.type === 'heading') walk(node.children as MdInline[])
      else if (node.children) visit(node.children)
    }
  }
  visit(decodeMarkdown(md).children)
  return out
}

test('链接说明（title）进出保真：显示文本与地址之外的第三个字段', () => {
  const sources = [
    '[Apple 文档](https://developer.apple.com/documentation "Adding a Custom Font to Your App")',
    "[单引号](https://example.com 'single quoted')",
    '[括号](https://example.com/a(b) "a (b) c")',
    '[引号](https://example.com "a \\"quoted\\" b")',
    '[换行](https://example.com "line one\nline two")',
    '[汉字](https://example.com "中文说明，逗号与句号。")',
  ]
  for (const source of sources) {
    const before = httpTitlesOf(source)
    assert.ok(before.length > 0, `夹具本身要有说明：${source}`)
    const out = markdownOutlineOfRoots(forestOf(source), { find: noFind })
    assert.deepEqual(httpTitlesOf(out), before, `说明丢了：${JSON.stringify(out)}`)
  }
})
