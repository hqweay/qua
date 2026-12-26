/**
 * 文档模式的列表几何：圆点/编号是正文内容，住在正文列左缘并与段落文字对齐；
 * 列表文字从标记列后起排（一个缩进格），嵌套仍按列表祖先数缩进。
 * 折叠三角/抓手是 chrome，绝对定位，不参与正文左缘计算。
 * `.left` 留在正文流里：状态/多值图标参与占宽，正文右让不叠字。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isListStyle } from '../src/core/index.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const css = read('src/styles/blocks.css').replace(/\/\*[\s\S]*?\*\//g, '')
const dom = read('src/view/editor/block-dom.ts')

const ruleBody = (selector: string): string => {
  const at = css.indexOf(selector)
  assert.ok(at >= 0, `缺少规则：${selector}`)
  const open = css.indexOf('{', at)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

test('文档模式列表：标记列对齐段落左缘，文字落一个缩进格后，层级仍缩进', () => {
  assert.equal(isListStyle('ul'), true)
  assert.equal(isListStyle('ol'), true)
  assert.equal(isListStyle('p'), false)
  assert.equal(isListStyle('h'), false)

  assert.match(
    dom,
    /if \(!docRoot && !embedRes && isListStyle\(rowStyle\) && canSetBlockStyle\(b\)\) el\.dataset\.docList = '1'/,
    '文档模式的普通列表行才标 data-doc-list（根行/露面行/代码/图片/身份块不参与；露面行的标记由岛首行承担）',
  )

  const documentScope = ":is(#editor, .dock-window-editor)[data-presentation='document']"
  const ownRow = `${documentScope} > .sec > .blk`
  const scope = ':not([data-quote-line])'
  assert.match(
    css,
    /:is\(#editor,\s*\.dock-window-editor,\s*\.capture-editor\)\s*\{/,
    '文档编辑区共用排版 token 覆盖',
  )
  assert.match(
    ruleBody(documentScope),
    /--doc-list-marker-col:\s*var\(--ui-indent\);/,
    '文档列表标记列是显式变量（＝一个层级缩进格），不靠 marker/gap token 数值巧合凑出',
  )
  const row = `${ownRow}[data-doc-list='1']${scope}`
  assert.match(
    ruleBody(row),
    /padding-left:\s*calc\(var\(--doc-list-depth, 0\) \* var\(--ui-indent\)\);/,
    '列表行从层左缘起排（标记列由 .left 的负 margin 让出）',
  )
  assert.doesNotMatch(ruleBody(row), /column-gap/, '不靠改整行直接子间距来让位')
  const gutter = ruleBody(`${row} > .left`)
  assert.doesNotMatch(gutter, /position:\s*absolute/, '块标列留在正文流：状态/多值图标才能推着正文右让')
  assert.match(
    gutter,
    /margin-left:\s*0;[\s\S]*?margin-right:\s*calc\(var\(--doc-list-marker-col\) - var\(--ui-marker-slot\) - var\(--ui-gap-4\)\);/,
    '没有身份图标时，块标槽 + 行间距 + 负 margin 正好一个标记列',
  )
  const nonList = ruleBody(`${ownRow}${scope}`)
  assert.match(nonList, /padding-left:\s*calc\(var\(--doc-list-depth, 0\) \* var\(--ui-indent\)\);/, '非列表正文仍从层左缘起排')
  assert.match(
    ruleBody(`${ownRow}${scope} > .left`),
    /margin-left:\s*calc\(-1 \* \(var\(--ui-content-offset\) \+ var\(--ui-gutter-shift\)\)\);/,
    '非列表行块标悬挂在文字列左侧（露面宿主行同样适用）',
  )
  const mirrorBody = ruleBody(`${ownRow}[data-embed='1'] > .blk-embed-body[data-embed-body='mirror']`)
  assert.match(
    mirrorBody,
    /margin-left:\s*calc\(-1 \* \(var\(--ui-blk-gutter\) \+ var\(--ui-content-offset\)\)\);/,
    '镜像岛的 outline 根行起点左移一格，岛首行正文与文档文字列对齐、块标落进文档块标列',
  )
})
