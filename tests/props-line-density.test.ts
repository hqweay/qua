/**
 * **块下属性区画几行**（`belowFieldsRows`）：一行摘要 / 一栏一行。
 *
 * 为什么这个纯函数值得单独钉：它是**渲染与虚拟化估高共用的那一份判据**。
 * 两处各算一遍的症状是「可见区对了、滚动条不对」——不报错，只在滚到底部露出来。
 * 所以这里钉的是「三种输入 → 同一个行数」，实现里不许再有第二个判断。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { belowFieldsRows, constrainBelowFields, type BelowFields } from '../src/core/index.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { PROP_LINE_H, MANAGE_ROW_H, visibleRowHeight } from '../src/view/editor/block-dom.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

const fields = (n: number, pending = 0): Pick<BelowFields, 'rows' | 'pendingRows'> => ({
  rows: Array.from({ length: n }, () => ({}) as never),
  pendingRows: Array.from({ length: pending }, () => ({}) as never),
})

test('没有属性行 ⇒ 0 行（整格不画）', () => {
  assert.equal(belowFieldsRows(fields(0), 'summary'), 0)
  assert.equal(belowFieldsRows(fields(0), 'list'), 0)
  assert.equal(belowFieldsRows(undefined, 'list'), 0)
})

test('summary 档恒 1 行（多出来的收进 +N）', () => {
  assert.equal(belowFieldsRows(fields(1), 'summary'), 1)
  assert.equal(belowFieldsRows(fields(5), 'summary'), 1)
})

test('list 档＝一栏一行（行数＝有值的栏数 ＋ 待填聚合 1 行，不逐栏画空值）', () => {
  assert.equal(belowFieldsRows(fields(1), 'list'), 1)
  assert.equal(belowFieldsRows(fields(5), 'list'), 5)
  // 空值不画行：2 条待填只多 1 行聚合条数，无论有没有兄弟属性在场都同数
  assert.equal(belowFieldsRows(fields(3, 2), 'list'), 4)
  // 摘要档只多一行条数（`+N`），不因为待填而变高
  assert.equal(belowFieldsRows(fields(3, 2), 'summary'), 1)
})

test('只有待填也占行：显式要的栏没值时块下行仍在场（摘要 ＝ +N 那一行，清单 ＝ 那 1 行聚合）', () => {
  // 挂载闸与估高共用这份口径：一条有值的都没有时，整行不画就是把显式选择吞掉
  assert.equal(belowFieldsRows(fields(0, 1), 'summary'), 1)
  assert.equal(belowFieldsRows(fields(0, 3), 'summary'), 1)
  assert.equal(belowFieldsRows(fields(0, 3), 'list'), 1)
  assert.equal(belowFieldsRows(fields(0, 2), 'summary', true), 1)
})

test('constrain 按白名单下标重排（面板排的序就是行序，与表格列序同一份答案）', () => {
  const rowOf = (propId: string) => ({ propId }) as never
  const below = new Map<string, BelowFields>([
    ['b1', { rows: [rowOf('a'), rowOf('b'), rowOf('c')], pending: 2, pendingRows: [rowOf('d'), rowOf('e')] }],
  ])
  const out = constrainBelowFields(below, ['c', 'a', 'e', 'd'])
  assert.deepEqual(out.get('b1')?.rows.map((r) => r.propId), ['c', 'a'], '有值行按白名单序，不按声明序')
  assert.deepEqual(out.get('b1')?.pendingRows.map((r) => r.propId), ['e', 'd'], '待填行同样按白名单序')
  assert.equal(out.get('b1')?.pending, 2)
  // 不覆写（undefined）原样拷贝，不重排
  const raw = constrainBelowFields(below, undefined)
  assert.deepEqual(raw.get('b1')?.rows.map((r) => r.propId), ['a', 'b', 'c'])
})

test('单块就地展开：summary 档下也按一栏一行算', () => {
  assert.equal(belowFieldsRows(fields(4), 'summary', true), 4)
  // list 档下 expanded 是冗余信息，不该翻倍或变 0
  assert.equal(belowFieldsRows(fields(4), 'list', true), 4)
})

test('返回值是「行数」不是「要不要画」：0 与 1 不能混', () => {
  // 虚拟化按 `propRows * PROP_LINE_H` 累加，把「1 行」误写成「true」就会少算一行高
  assert.notEqual(belowFieldsRows(fields(1), 'summary'), 0)
  assert.equal(typeof belowFieldsRows(fields(2), 'list'), 'number')
})

test('行数直接进估高：多一行就多一份 PROP_LINE_H（虚拟化占位的唯一算法）', () => {
  const b = mkBlock('一块')
  const one = visibleRowHeight(b, 0, false, 1)
  const four = visibleRowHeight(b, 0, false, 4)
  assert.equal(four - one, 3 * PROP_LINE_H, '差 3 行就该正好差 3 个行高；不能是「有属性区」的布尔')
  assert.equal(visibleRowHeight(b, 0, false, 0), one - PROP_LINE_H, '0 行＝没有这一格')
})

test('管理档是另一档高度：一行编辑控件 ≠ 一行小字投影', () => {
  const b = mkBlock('一块')
  const one = visibleRowHeight(b, 0, false, 0, 1)
  assert.equal(one - visibleRowHeight(b, 0, false, 0), MANAGE_ROW_H, '管理档一行按自己的常数算')
  assert.notEqual(MANAGE_ROW_H, PROP_LINE_H, '两档数值不许并成一份：并了就必然有一边偏')
  assert.equal(visibleRowHeight(b, 0, false, 0, 0), visibleRowHeight(b, 0, false, 0), '0 行不占高')
})

test('list 档 CSS/DOM 契约：五列 grid+subgrid 共用列轨、冒号独占一列、值列换行左对齐、末列留 ⋯ 槽', () => {
  const css = read('src/styles/blocks.css')
  const start = css.indexOf(".blk-props-line[data-props-density='list'] {")
  const end = css.indexOf('**这一块怎么排**', start)
  assert.ok(start > 0 && end > start, 'list 档样式段存在')
  const section = css.slice(start, end)

  assert.match(
    section,
    /\.blk-props-line\[data-props-density='list'\]\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*auto auto auto minmax\(0,\s*1fr\) var\(--props-mode-slot\);[^}]*gap:\s*0;/,
    '父格五列：图标｜名｜冒号｜值 1fr｜⋯ 槽；列轨共用同一份',
  )
  assert.match(
    section,
    /\.blk-props-line\[data-props-density='list'\] \.blk-prop\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*subgrid;[^}]*min-height:\s*20px;[^}]*height:\s*auto;[^}]*line-height:\s*20px;/,
    '每行 subgrid 共用列轨；基础行高 20px 与 PROP_LINE_H 同源、多行自然长高',
  )
  assert.match(section, /\.blk-prop-ico\s*\{[^}]*height:\s*1lh;[^}]*margin-inline-end:\s*var\(--ui-gap-2\)/, '图标对齐首行并给名字留缝')
  assert.match(section, /\.blk-prop-name\s*\{[^}]*white-space:\s*nowrap;/, '属性名单行完整展开，列宽按最长名自适应')
  assert.match(section, /\.blk-prop-colon\s*\{[^}]*justify-self:\s*start;/, '冒号独占一列、各行落在同一 x')
  assert.match(
    section,
    /\.blk-prop-value\s*\{[^}]*max-width:\s*none;[^}]*margin-inline-start:\s*0;[^}]*text-align:\s*start;[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/,
    '值从统一值列左对齐起笔、长值可换行且续行回到值列',
  )
  assert.doesNotMatch(section, /margin-inline-start:\s*auto/, 'list 档不再把值甩到最右')
  assert.match(
    section,
    /\.blk-prop-more\s*\{[^}]*grid-column:\s*1 \/ -1;[^}]*height:\s*20px;/,
    '待填聚合行跨列且与值行同高 20px',
  )
  assert.doesNotMatch(section, /var\(--c-/, '只用语义 --ui-* token')

  const ts = read('src/ui/block-ui/props-line.ts')
  assert.match(ts, /colon\.className = 'blk-prop-colon'/, 'list 档行内生成冒号元素')
  assert.match(ts, /pair\.append\(ico, name, colon, value\)/, 'list 档 DOM 顺序：图标 → 名 → 冒号 → 值')
  assert.match(ts, /const pair = pairOf\(blockId, row, deps, true\)/, '只有 list 档带冒号；summary 不生成，外观不变')
})
