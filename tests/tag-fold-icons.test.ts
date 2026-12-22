/**
 * 块标签 chip 三槽排布（无默认 #、三角 → 自定义图标 → 名称、流式不重叠）
 * 与块标折叠态（自定义图标不被底盘压住、柔和阴影环、镜像复用底盘并只加外圈）契约。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const blocksCss = readFileSync(resolve('src/styles/blocks.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const tokensCss = readFileSync(resolve('src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const fieldAffordance = readFileSync(resolve('src/view/editor/field-affordance.ts'), 'utf8')
const runDom = readFileSync(resolve('src/view/editor/run-dom.ts'), 'utf8')
const renderOps = readFileSync(resolve('src/view/editor/render-ops.ts'), 'utf8')
const blockDom = readFileSync(resolve('src/view/editor/block-dom.ts'), 'utf8')

function ruleBody(css: string, selector: string): string {
  const idx = css.indexOf(selector)
  assert.ok(idx >= 0, `应存在规则 ${selector}`)
  const start = css.indexOf('{', idx)
  const end = css.indexOf('}', start)
  return css.slice(start + 1, end)
}

test('块标签 chip：无默认 #，三角 → 可选显式 _icon → 名称，且正文行内 #标签保留', () => {
  assert.doesNotMatch(blocksCss, /\.tag-chip::before\s*\{[^}]*content:\s*['"]#/, '块标签 chip（含镜像）不加默认 #')
  assert.match(runDom, /text\.textContent = kind === 'obj' \? label : `#\$\{label\}`/, '正文行内标签保留 #名')
  assert.match(fieldAffordance, /export function tagChipIcon\(tag: Block\)/, '显式图标判据集中于 field-affordance')
  assert.match(fieldAffordance, /makeTagChipEl\(tag\.id, name, tagChipColor\(tag\), tagChipIcon\(tag\)\)/, 'chip 构建传入显式图标')
  assert.match(fieldAffordance, /if \(tagHasFields\(tag\)\) chip\.prepend\(makeTagFieldsCaret/, '展开三角插在最前')
  assert.match(renderOps, /tagChipIcon\(tag\) \?\? ''/, 'tagChipsKey 包含自定义图标以便即时重画')
})

test('块标签 chip 样式：三角与图标流式排列不重叠，仅名称下划线', () => {
  const caretAndIco = ruleBody(blocksCss, '.tag-chip-caret,\n.tag-chip-ico')
  assert.match(caretAndIco, /display:\s*inline-flex/)
  assert.doesNotMatch(caretAndIco, /position:\s*absolute/)
  const caret = ruleBody(blocksCss, '.tag-chip-caret {')
  assert.doesNotMatch(caret, /position:\s*absolute/)
  const hoverLabel = ruleBody(blocksCss, '.tag-chip:hover > .tag-chip-label')
  assert.match(hoverLabel, /text-decoration:\s*underline/)
  assert.doesNotMatch(ruleBody(blocksCss, '.tag-chip:hover {'), /text-decoration:\s*underline/, '下划线只挂名称不挂三角/图标')
})

test('块标折叠态：默认圆点+底盘阴影，隐藏自定义/继承/默认图标并直取本行；镜像保留外层虚线圈', () => {
  assert.match(tokensCss, /--ui-marker-fold-shadow:\s*[^;]*color-mix\(/, 'tokens.css 定义语义 --ui-marker-fold-shadow')
  assert.match(ruleBody(blocksCss, '\n.marker .marker-ico {'), /z-index:\s*var\(--ui-z-rail\)/, '图标层级高于底盘 --ui-z-plate')
  const foldShadowRule = blocksCss.slice(
    blocksCss.indexOf('box-shadow: var(--ui-marker-fold-shadow);') - 220,
    blocksCss.indexOf('box-shadow: var(--ui-marker-fold-shadow);') + 80,
  )
  assert.match(foldShadowRule, /\.blk\[data-collapsed='1'\] > \.left > \.marker::after/, '常规/图标/投影/镜像岛折叠带阴影')
  assert.match(foldShadowRule, /\.blk\[data-body-collapsed='1'\]:not\(\[data-has-children='1'\]\) > \.left > \.marker::after/, '无子块身体折叠带阴影')
  const collapsedStates = String.raw`:is\(\s*\.blk\[data-collapsed='1'\],\s*\.blk\[data-body-collapsed='1'\]:not\(\[data-has-children='1'\]\)\s*\) > \.left > \.marker`
  const dotRule = new RegExp(`${collapsedStates}:is\\(\\.marker-face, \\.marker-query, \\.marker-schema\\):not\\(:hover\\)::before\\s*\\{[^}]*opacity:\\s*var\\(--ui-quiet\\);`)
  assert.match(blocksCss, dotRule, '折叠态恢复默认圆点（悬停让位抓手）')
  const icoHide = blocksCss.match(new RegExp(`${collapsedStates} > \\.marker-ico\\s*\\{([^}]*)\\}`))
  assert.ok(icoHide, '折叠态直取本行块标图标')
  assert.match(icoHide[1], /opacity:\s*0;/, '折叠态隐藏自定义/继承/默认身份图标')
  assert.match(icoHide[1], /visibility:\s*hidden;/, '隐藏图标不占交互（热区仍由块标本体承担）')
  assert.doesNotMatch(blocksCss, /\n\.marker\s*>\s*\.marker-ico\s*\{[^}]*opacity:\s*0/, '无折叠态不隐藏普通行图标')
  assert.doesNotMatch(blocksCss, /\.blk\[data-collapsed='1'\]\s+\.left\s*>\s*\.marker/, '折叠规则不扫后代行')
  assert.match(blockDom, /if \(folded && foldable\) el\.dataset\.collapsed = '1'/, '折叠态由行上的 data-collapsed 驱动，展开即恢复')
  assert.doesNotMatch(blocksCss, /\.blk\[data-mirror='auto'\][^{]*\.marker::before/, '镜像不覆盖普通块标 ::before')
  assert.doesNotMatch(blocksCss, /\.blk\[data-mirror='auto'\][^{]*\.marker::after/, '镜像不覆盖普通块标折叠底盘')
  assert.match(blocksCss, /\.blk-embed-body\[data-embed-body='mirror'\][\s\S]*?\.blk\[data-depth='0'\] > \.left[\s\S]*?\)::after\s*\{[^}]*border:\s*1px dashed/, '镜像唯一附加外层虚线圈')
})
