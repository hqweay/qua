/**
 * 表形文本判据（一份，走 core/markdown/grid.ts）与粘贴路由的整段一张表触发。
 * 平表格内粘贴与大纲粘贴共用 `gridTextOf`——这里钉住它的既有行为与路由的精确谓词：
 * 整段恰好一张表才由默认 ⌘V 转表，混排里的一张表归 ⌘⌥V。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { gridTextOf, isMarkGridText, tableBlockOf } from '../src/core/markdown/grid.ts'
import { clipboardCandidates } from '../src/view/editor/clipboard-route.ts'

test('gridTextOf：Markdown 表认分隔行并丢弃它，格 trim', () => {
  assert.deepEqual(gridTextOf('| a | b |\n| --- | --- |\n| 1 | 2 |'), [
    ['a', 'b'],
    ['1', '2'],
  ])
  assert.equal(gridTextOf('| a | b |\n| 1 | 2 |'), null, '无分隔行不是表（不猜）')
})

test('gridTextOf：TSV 首行须有制表符，短行补齐到最宽', () => {
  assert.deepEqual(gridTextOf('a\tb\n1'), [
    ['a', 'b'],
    ['1', ''],
  ])
  assert.equal(gridTextOf('普通句子\n第二行'), null)
  assert.equal(gridTextOf('a\nb'), null, '单列不成表')
})

test('gridTextOf：Markdown 表按反斜线奇偶识别竖线，非管道转义原样保留', () => {
  const slash = String.fromCharCode(92)
  const table = (run: number) => `| A | B |\n| --- | --- |\n| left${slash.repeat(run)}|middle | right |`
  for (const [run, row] of [
    [1, ['left|middle', 'right']],
    [2, [`left${slash.repeat(2)}`, 'middle', 'right']],
    [3, [`left${slash.repeat(2)}|middle`, 'right']],
    [4, [`left${slash.repeat(4)}`, 'middle', 'right']],
  ] as const) {
    assert.deepEqual(gridTextOf(table(run))?.[1], row, `${run} consecutive backslashes`)
  }
  assert.deepEqual(gridTextOf('| a' + slash + '*b | c' + slash + slash + '*d |\n| --- | --- |')?.[0], [
    'a' + slash + '*b',
    'c' + slash + slash + '*d',
  ], 'non-pipe escapes stay literal')
})

test('gridTextOf：单元格左右边界的转义竖线是字面内容，TSV 仍只按 tab 分格', () => {
  const slash = String.fromCharCode(92)
  assert.deepEqual(gridTextOf(`| ${slash}|left | right${slash}||\n| --- | --- |`), [
    [`|left`, `right|`],
  ])
  assert.deepEqual(gridTextOf(`| A | B |\n| --- | --- |\n|a||\n|a${slash}|`), [
    ['A', 'B'],
    ['a', ''],
    ['a|', ''],
  ])
  assert.deepEqual(gridTextOf(`a${slash}|b\tc\n${slash}|d\te`), [
    [`a${slash}|b`, 'c'],
    [`${slash}|d`, 'e'],
  ])
})

test('tableBlockOf：超宽列丢弃并计数，短行补空块', () => {
  const cell = (v: string) => ({ inline: v === '' ? [] : [{ t: 'text' as const, v }], children: [] })
  const { block, truncated } = tableBlockOf([
    [cell('A'), cell('B')],
    [cell('1'), cell('2'), cell('extra')],
    [cell('3')],
  ])
  assert.equal(truncated, 1)
  assert.equal(block.view, 'list-table')
  assert.deepEqual(block.children.map((c) => c.children.length), [2, 2])
})

test('路由：整段 TSV 默认 ⌘V 转表；混排文本不转', () => {
  const tsv = clipboardCandidates({ refs: null, text: 'A\tB\n1\t2' })
  assert.ok(tsv.grid, '整段一张表 ⇒ grid 候选')
  assert.equal(tsv.grid!.blocks[0]!.view, 'list-table')
  const mixed = clipboardCandidates({ refs: null, text: '先说一段话。\nA\tB\n1\t2' })
  assert.equal(mixed.grid, undefined, '表混在文本里不是「整段一张表」，默认不转（⌘⌥V 走另一条）')
  const headerOnly = clipboardCandidates({ refs: null, text: 'A\tB' })
  assert.equal(headerOnly.grid, undefined, '只有表头一行不成表')
})

test('路由：整段 Markdown 表默认 ⌘V 走 parse（行内格式保住）；⌘⌥V 对 TSV 同样转表', () => {
  const md = '| **a** | b |\n| --- | --- |\n| 1 | 2 |'
  assert.ok(isMarkGridText(md))
  const c = clipboardCandidates({ refs: null, text: md })
  assert.ok(c.markdown, '纯 MD 表由 markdown 候选接住')
  assert.equal(c.markdown!.blocks[0]!.view, 'list-table')
  const escaped = clipboardCandidates({ refs: null, text: '| a | b |\n| --- | --- |\n| x\\|y | z |' })
  assert.ok(escaped.markdown, '转义管道仍由 Markdown 表候选接住')
  assert.deepEqual(escaped.markdown!.blocks[0]!.children.map((c) => c.children[0]!.inline), [
    [{ t: 'text', v: 'x|y' }],
    [{ t: 'text', v: 'z' }],
  ])
  const forced = clipboardCandidates({ refs: null, text: 'A\tB\n1\t2' }, 'markdown')
  assert.ok(forced.grid, '⌘⌥V：TSV 强制转表')
})
