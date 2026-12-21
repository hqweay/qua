/**
 * ParsedBlock → Block 森林的构造判据：粘贴与机器接口插入共用这一份，
 * 引文／围栏／引用记号的形状在这里钉住，两条写入路径不再各拼一遍。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMarkdown } from '../src/core/markdown/parse.ts'
import { blocksOfParsed, takeoverProps } from '../src/core/markdown/build.ts'
import { rootsNodes } from '../src/core/markdown/map.ts'
import { encodeMdast } from '../src/core/markdown/encode.ts'
import { blockTypeOf, mkBlock, prop } from '../src/core/model/model.ts'
import { TODO_CHECK_PROP_ID, checklistCheckedOf, isChecklistBlock } from '../src/core/props/props.ts'
import { mathTextOf, plainText } from '../src/core/model/runs.ts'
import { ASSET_TYPE, CODE_TYPE, DIVIDER_TYPE, MATH_TYPE, QUOTE_TYPE } from '../src/core/model/types.ts'

const target = mkBlock('目标块')
const find = (id: string) => (id === target.id ? target : undefined)

test('普通树：正文与父子关系原样成块', () => {
  const { blocks: parsed } = parseMarkdown('# A\n正文\n- 一\n  - 二')
  const forest = blocksOfParsed(parsed, { find })
  assert.equal(forest.length, 1)
  assert.equal(plainText(forest[0]!.content), 'A')
  assert.deepEqual(forest[0]!.children.map((c) => plainText(c.content)), ['正文', '一'])
  assert.equal(plainText(forest[0]!.children[1]!.children[0]!.content), '二')
})

test('段落档：preserve 写 p、outline 不写 _style（标题档位不变）', () => {
  const { blocks: parsed } = parseMarkdown('# 题\n正文一段\n- 一项')
  const keep = blocksOfParsed(parsed, { find })
  assert.equal(prop(keep[0]!.children[0]!, '_style'), 'p', '缺省 preserve：段落保 p')
  const flat = blocksOfParsed(parsed, { find }, { paragraphStyle: 'outline' })
  assert.equal(prop(flat[0]!.children[0]!, '_style'), undefined, 'outline：段落落缺省块')
  assert.equal(prop(flat[0]!, '_style'), 'h', '标题档位在 outline 下不变')
})

test('接管归并：样式随首块（缺失即删），其余目标 props 保留', () => {
  const target = mkBlock('', { props: { _style: 'p', _tags: ['x'] } })
  const head = mkBlock('题', { props: { _style: 'h' } })
  assert.deepEqual(takeoverProps(target, head), { _style: 'h', _tags: ['x'] })
  const plain = mkBlock('正文一段')
  assert.deepEqual(takeoverProps(target, plain), { _tags: ['x'] }, '首块无样式 ⇒ 旧 p 不残留')
  assert.equal(takeoverProps(mkBlock(''), plain), undefined, '归并为空 ⇒ undefined（调用方删 props）')
})

test('表格容器：看法随块建成（_views+_activeView 同笔），接管归并带走看法', () => {
  const { blocks: parsed } = parseMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |')
  const forest = blocksOfParsed(parsed, { find })
  const c = forest[0]!
  const views = prop<Array<{ id: string; kind: string }>>(c, '_views')
  assert.equal(views?.length, 1)
  assert.equal(views?.[0]!.kind, 'list-table')
  assert.equal(prop(c, '_activeView'), views?.[0]!.id, '激活的是刚建的这张看法')
  const merged = takeoverProps(mkBlock(''), c)!
  assert.equal(merged['_activeView'], views?.[0]!.id, '粘到空行接管时看法不丢')
})

test('引文：抬头只带类型，引文正文落成首个子块', () => {
  const { blocks: parsed } = parseMarkdown('> 一句')
  const forest = blocksOfParsed(parsed, { find })
  const q = forest[0]!
  assert.equal(blockTypeOf(q), QUOTE_TYPE)
  assert.equal(plainText(q.content), '', '引文抬头不带正文')
  assert.equal(q.children.length, 1)
  assert.equal(plainText(q.children[0]!.content), '一句')
})

test('围栏与分割线：代码住 _code 身体槽，行正文留空', () => {
  const { blocks: parsed } = parseMarkdown('```ts\nconst x = 1\n```\n\n---')
  const forest = blocksOfParsed(parsed, { find })
  assert.equal(blockTypeOf(forest[0]!), CODE_TYPE)
  assert.deepEqual(forest[0]!.content, [])
  assert.equal(prop(forest[0]!, '_code'), 'const x = 1')
  assert.equal(prop(forest[0]!, '_lang'), 'typescript', '语言存规范 id（ts 是别名）')
  assert.equal(blockTypeOf(forest[1]!), DIVIDER_TYPE)
})

test('引用记号：目标在 ⇒ ref run 带名；不在 ⇒ 原样留文字', () => {
  const { blocks: parsed } = parseMarkdown(`看 ((${target.id})) 与 ((0123456789abcdef))`)
  const forest = blocksOfParsed(parsed, { find })
  const runs = forest[0]!.content
  const ref = runs.find((r) => r.t === 'ref')
  assert.equal(ref?.t === 'ref' ? ref.to : undefined, target.id)
  assert.match(plainText(runs), /\(\(0123456789abcdef\)\)/, '找不到的目标不消失')
})

test('行内：标记保留，句中网址成 link，代码段内的记号不解析', () => {
  const { blocks: parsed } = parseMarkdown('**粗** 见 https://a.b/x 与 `((0123456789abcdef))`')
  const forest = blocksOfParsed(parsed, { find })
  const runs = forest[0]!.content
  assert.ok(runs.some((r) => r.t === 'text' && r.marks?.bold === true), '粗体保留')
  assert.ok(runs.some((r) => r.t === 'link' && r.url === 'https://a.b/x'), '网址成原子')
  assert.ok(!runs.some((r) => r.t === 'ref'), '代码段里的 ((id)) 是字面')
  assert.match(plainText(runs), /\(\(0123456789abcdef\)\)/)
})

test('行内高亮：`==…==` 落成 bg:yellow，可与其它标记叠加，代码段内不解析', () => {
  const { blocks: parsed } = parseMarkdown('前 ==高亮== 后 **==粗高==** 与 `a==b`')
  const forest = blocksOfParsed(parsed, { find })
  const runs = forest[0]!.content
  assert.ok(runs.some((r) => r.t === 'text' && r.v === '高亮' && r.marks?.bg === 'yellow'), '高亮单独成立')
  assert.ok(
    runs.some((r) => r.t === 'text' && r.v === '粗高' && r.marks?.bold === true && r.marks?.bg === 'yellow'),
    '粗体里的高亮叠加',
  )
  assert.ok(runs.some((r) => r.t === 'text' && r.v === 'a==b' && r.marks?.code === true), '代码段里的 == 是字面')
  assert.equal(runs.some((r) => r.t === 'text' && r.v.includes('==高亮==')), false, '定界符不留在正文里')
})

test('行内高亮：空串与跨行不成立，交回普通文本', () => {
  const empty = blocksOfParsed(parseMarkdown('a ==== b').blocks, { find })
  assert.equal(plainText(empty[0]!.content), 'a ==== b')
  assert.equal(empty[0]!.content.some((r) => r.t === 'text' && r.marks?.bg), false)
  const across = blocksOfParsed(parseMarkdown('a ==x\n== b').blocks, { find })
  assert.equal(across[0]!.content.some((r) => r.t === 'text' && r.marks?.bg), false, '跨行不是高亮')
})

test('链接说明：走 run.title，不并进显示文本', () => {
  const { blocks: parsed } = parseMarkdown('[文档](https://a.b/x "说明")')
  const forest = blocksOfParsed(parsed, { find })
  const link = forest[0]!.content.find((r) => r.t === 'link')
  assert.ok(link && link.t === 'link')
  assert.equal(link.v, '文档')
  assert.equal(link.url, 'https://a.b/x')
  assert.equal(link.title, '说明')
})

test('数学：行内 $…$ 成 MathRun，块级 $$…$$ 成数学块，货币与代码段不误判', () => {
  const inline = blocksOfParsed(parseMarkdown('质能 $E=mc^2$ 结束').blocks, { find })
  const math = inline[0]!.content.find((r) => r.t === 'math')
  assert.ok(math && math.t === 'math')
  assert.equal(math.tex, 'E=mc^2')
  assert.equal(math.display, undefined)
  assert.equal(plainText(inline[0]!.content), '质能  结束')
  assert.equal(mathTextOf(inline[0]!.content), 'E=mc^2')

  const block = blocksOfParsed(parseMarkdown('$$\\frac{1}{2}$$').blocks, { find })
  assert.equal(blockTypeOf(block[0]!), MATH_TYPE)
  assert.equal(block[0]!.props?._math, '\\frac{1}{2}')
  assert.equal(block[0]!.content.length, 0, '数学块的公式住身体，不住行')

  const money = blocksOfParsed(parseMarkdown('价格 $5 和 $10').blocks, { find })
  assert.ok(!money[0]!.content.some((r) => r.t === 'math'), '货币记号不是数学')
  const code = blocksOfParsed(parseMarkdown('`$x$`').blocks, { find })
  assert.ok(!code[0]!.content.some((r) => r.t === 'math'), '代码段里的 $ 不解析')
})

test('清单项：解析去掉记号，构造带勾选槽与值，导出写回 GFM 任务标记', () => {
  const { blocks, unsupported } = parseMarkdown('- [ ] 待办\n- [x] **完成**')
  assert.deepEqual(blocks.map((b) => b.checklist), [false, true])
  assert.deepEqual(blocks.map((b) => b.inline.map((i) => (i.t === 'text' ? i.v : i.t))), [['待办'], ['完成']])
  assert.equal(unsupported.includes('task'), false)
  const forest = blocksOfParsed(blocks, { find })
  assert.equal(isChecklistBlock(forest[0]!), true)
  assert.equal(checklistCheckedOf(forest[0]!), false)
  assert.equal(checklistCheckedOf(forest[1]!), true)
  assert.equal(forest[1]!.props?.[TODO_CHECK_PROP_ID], true)
  const md = encodeMdast({ type: 'root', children: rootsNodes(forest, { find, spread: false, level: 1 }) }, true)
  assert.match(md, /\[ \] 待办/)
  assert.match(md, /\[x\] \*\*完成\*\*/)
  const back = blocksOfParsed(parseMarkdown(md).blocks, { find })
  assert.deepEqual(back.map((b) => [isChecklistBlock(b), checklistCheckedOf(b), plainText(b.content)]), [
    [true, false, '待办'],
    [true, true, '完成'],
  ])
})

test('接管归并：清单槽与勾选值随首块走，普通首块摘下旧清单槽', () => {
  const { blocks } = parseMarkdown('- [x] 已勾')
  const checked = blocksOfParsed(blocks, { find })[0]!
  const merged = takeoverProps(mkBlock(''), checked)!
  assert.equal(merged[TODO_CHECK_PROP_ID], true)
  assert.deepEqual(merged._ownProps, [TODO_CHECK_PROP_ID])
  const plain = mkBlock('普通')
  const cleared = takeoverProps(checked, plain) ?? {}
  assert.equal(cleared[TODO_CHECK_PROP_ID], undefined)
  assert.equal(cleared._ownProps, undefined)
})

test('数学块导出：带定界符的源能往返成同一形状', () => {
  const forest = blocksOfParsed(parseMarkdown('$$e^{i\\pi}+1=0$$').blocks, { find })
  const md = encodeMdast({ type: 'root', children: rootsNodes(forest, { find, spread: false, level: 1 }) }, true)
  assert.match(md, /\$\$e\^\{i\\pi\}\+1=0\$\$/)
  const back = blocksOfParsed(parseMarkdown(md).blocks, { find })
  assert.equal(blockTypeOf(back[0]!), MATH_TYPE)
  assert.equal(back[0]!.props?._math, 'e^{i\\pi}+1=0')
  assert.equal(back[0]!.content.length, 0)
})

test('显式 flavor:tag 导出 #名；显式 obj 与历史 # 指向实例都无 #；@ 普通引用仍是名字', () => {
  const target = mkBlock('实例', { props: { _tags: ['parent'] } })
  const source = mkBlock([
    { id: 'r1', t: 'ref', to: target.id, flavor: 'tag', label: '实例' },
    { t: 'text', v: ' ' },
    { id: 'r2', t: 'ref', to: target.id, flavor: '#', label: '实例' },
    { t: 'text', v: ' ' },
    { id: 'r3', t: 'ref', to: target.id, flavor: 'obj', label: '实例' },
    { t: 'text', v: ' ' },
    { id: 'r4', t: 'ref', to: target.id, label: '实例' },
  ])
  const find2 = (id: string) => [target, source].find((b) => b.id === id)
  const md = encodeMdast({ type: 'root', children: rootsNodes([source], { find: find2, spread: false, level: 1 }) }, true)
  assert.match(md, /#实例 实例 实例/)
  assert.ok(!md.includes('[[实例]]'), '@ 普通引用默认写目标名')
})

test('qua-asset:// 图片：独占一段回读成资产块（caption=alt）、混排留行内资产 run、外部链接仍字面', () => {
  const hash = 'a'.repeat(64)
  const parsed = parseMarkdown(`![封面](qua-asset://${hash})`)
  assert.equal(parsed.unsupported.includes('image'), false)
  const forest = blocksOfParsed(parsed.blocks, { find })
  assert.equal(forest.length, 1)
  assert.equal(blockTypeOf(forest[0]!), ASSET_TYPE)
  assert.equal(prop(forest[0]!, '_asset'), hash)
  assert.equal(plainText(forest[0]!.content), '封面')

  const md = encodeMdast(
    { type: 'root', children: rootsNodes(forest, { find, spread: false, level: 1 }) },
    true,
  )
  const back = blocksOfParsed(parseMarkdown(md).blocks, { find })
  assert.equal(blockTypeOf(back[0]!), ASSET_TYPE)
  assert.equal(prop(back[0]!, '_asset'), hash)
  assert.equal(plainText(back[0]!.content), '封面')

  const inline = blocksOfParsed(parseMarkdown(`前文 ![小图](qua-asset://${hash}) 后文`).blocks, { find })
  assert.notEqual(blockTypeOf(inline[0]!), ASSET_TYPE)
  const assetRun = inline[0]!.content.find((r) => r.t === 'asset')
  assert.equal(assetRun?.t, 'asset')
  if (assetRun && assetRun.t === 'asset') {
    assert.equal(assetRun.asset, hash)
    assert.equal(assetRun.label, '小图')
  }

  const ext = parseMarkdown('![远程](https://example.com/a.png)')
  assert.equal(ext.unsupported.includes('image'), true, '外部 http(s) 图不抓取，仍字面')
  const bad = parseMarkdown('![坏](qua-asset://notahash)')
  assert.equal(bad.unsupported.includes('image'), true, '非 64 位 hash 不认')
})
