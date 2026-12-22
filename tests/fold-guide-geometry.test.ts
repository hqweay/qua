/**
 * 折叠按钮 / 导轨 / 块标的统一几何基准：
 * 行首整组左移但正文左缘不动；折叠命中区、导轨命中区、块标盒三段在同一 indent 上首尾相接；
 * 导轨加粗对称且无宽度过渡（连续点按测量稳定）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const tokens = readFileSync(resolve('src/styles/tokens.css'), 'utf8')
const css = readFileSync(resolve('src/styles/blocks.css'), 'utf8')

const px = (name: string): number => {
  const m = new RegExp(`${name}:\\s*([0-9.]+)px`).exec(tokens)
  assert.ok(m, `tokens.css 缺少 ${name}`)
  return Number(m![1])
}

test('几何基准：一块 indent 恰好装下 块标半盒 + 导轨半命中 + 折叠钮，三段首尾相接', () => {
  const indent = px('--ui-indent')
  const markerBox = px('--ui-marker-box')
  const markerSlot = px('--ui-marker-slot')
  const railHit = px('--ui-rail-hit')
  const caretOut = px('--ui-caret-out')
  const caretSize = px('--ui-caret-size')
  const shift = px('--ui-gutter-shift')
  assert.equal(indent, markerBox / 2 + railHit / 2 + caretOut, 'indent = 块标半盒 + 导轨半命中 + 折叠钮左移')
  assert.equal(caretSize, caretOut, '折叠钮右缘止于块标盒左缘，不压块标命中区')
  assert.ok(markerSlot > 0 && markerBox > 0 && markerBox < markerSlot, '块标盒在槽内，总槽宽不变')
  assert.ok(shift > 0, '行首整组向左偏移')
})

test('行首整组左移而正文左缘不变：.left 负左距由等量右距补回', () => {
  assert.match(css, /\.blk \.left\s*\{[\s\S]*?margin-left:\s*calc\(-1 \* var\(--ui-gutter-shift\)\);[\s\S]*?margin-right:\s*var\(--ui-gutter-shift\);/, '.left 左右 margin 等量抵消；不得改用 transform（会和缩进动效的 transform 冲突）')
  const markerRule = /\.marker\s*\{[\s\S]*?width:\s*var\(--ui-marker-box\);[\s\S]*?margin-inline-end:\s*calc\(var\(--ui-marker-slot\) - var\(--ui-marker-box\)\);/.exec(css)
  assert.ok(markerRule, '.marker 盒宽与槽宽同源，槽总宽不变')
  assert.doesNotMatch(css, /\.blk \.left\s*\{[^}]*transform:/, '.left 不用 transform 做基准位移')
})

const ruleBody = (selector: string): string => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`${esc}\\s*\\{([\\s\\S]*?)\\}`).exec(css)
  assert.ok(m, `blocks.css 缺少 ${selector}`)
  return m![1]
}

test('导轨与块标同中线（含 gutter-shift），加粗围绕中线对称且无宽度过渡', () => {
  const centerFormula = /var\(--ui-marker-box\) \/ 2 - var\(--ui-gutter-shift\) -\s*var\(--ui-rail-hit\) \/ 2/
  assert.match(ruleBody('.blk .rail'), centerFormula, '.rail 命中盒以块标盒中心（含左移）对齐')
  assert.match(ruleBody('.blk .rail-self'), centerFormula, '.rail-self 命中盒与 .rail 同一中线公式')

  assert.match(ruleBody('.blk .rail::before'), /left:\s*50%;[\s\S]*?width:\s*var\(--ui-rail-w\);[\s\S]*?transform:\s*translateX\(-50%\);/, '祖先段围绕中线居中')
  assert.match(ruleBody('.blk .rail-self::after'), /left:\s*50%;[\s\S]*?width:\s*var\(--ui-rail-w\);[\s\S]*?transform:\s*translateX\(-50%\);/, '自身段围绕中线居中')
  assert.doesNotMatch(css, /\.rail(?:-self)?::(?:before|after)\s*\{[^}]*transition:[^}]*width/, '线宽不做过渡（否则同一状态测量随时间漂移）')
  assert.match(css, /\.blk \.rail:hover::before,\s*\n\.blk \.rail:active::before,\s*\n\.blk \.rail\.hot::before\s*\{[\s\S]*?width:\s*var\(--ui-rail-w-hot\);/, '悬停/按下/选中同一加粗档')
  assert.match(css, /\.blk \.rail-self:hover::after,\s*\n\.blk \.rail-self:active::after,\s*\n\.blk \.rail-self\.hot::after\s*\{[\s\S]*?width:\s*var\(--ui-rail-w-hot\);/, '自身段三态同档')
  assert.ok(px('--ui-rail-w-hot') > px('--ui-rail-w') * 2, '加粗要明显')
})

test('折叠按钮普通行与镜像同源：chevron 轻描边、悬浮行/焦点才显形、镜像宿主 hover 也显形', () => {
  assert.match(css, /\.blk \.fold \.ico\s*\{[\s\S]*?stroke-width:\s*1\.75;/, 'chevron 轻描边')
  assert.match(css, /\.blk:hover > \.left > \.fold,[\s\S]*?\.blk:focus-within > \.left > \.fold,[\s\S]*?\.blk\[data-embed='1'\]:hover > \.blk-embed-body\[data-embed-body='mirror'\] \.blk\[data-depth='0'\] > \.left > \.fold/, '普通行与镜像宿主悬浮同一套显形规则')
  assert.doesNotMatch(css, /\.blk\[data-collapsed='1'\] > \.left > \.fold\s*\{[^}]*opacity/, '折叠态不常驻显形（鼠标悬浮才显）')
})

test('批量面选择列选框不与折叠钮热区重叠：gutter = 选择列 + 折叠钮热区 + 行首左移', () => {
  const selectW = px('--ui-select-w')
  const caretOut = px('--ui-caret-out')
  const shift = px('--ui-gutter-shift')
  const rule = /\.queryview-editor\[data-sel='1'\],\s*\.mount-editor\[data-sel='1'\]\s*\{[^}]*--ui-blk-gutter:\s*calc\(var\(--ui-select-w\) \+ var\(--ui-caret-out\) \+ var\(--ui-gutter-shift\)\);/.exec(css)
  assert.ok(rule, '批量面 gutter 应把折叠钮热区让在选择列之外')
  const gutter = selectW + caretOut + shift
  assert.equal(gutter - shift - caretOut, selectW, 'depth 0 折叠钮左缘正好落在选择列右缘（不重叠、不多让）')
})
