/**
 * 块标签 chip 三槽排布（无默认 #、三角 → 自定义图标 → 名称、流式不重叠）
 * 与块标折叠态（自定义图标不被底盘压住、底盘不施阴影、镜像复用底盘并只加外圈）契约。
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
const markerTs = readFileSync(resolve('src/view/editor/marker.ts'), 'utf8')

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

test('块标签 chip 三槽共中线：图标/三角/名称盒子中心重合，零宽文字锚住行内流基线', () => {
  const chip = ruleBody(blocksCss, '\n.tag-chip {')
  assert.match(chip, /display:\s*inline-flex/, '三槽共用一个 flex 行')
  assert.match(chip, /align-items:\s*center/, '三槽按中心对齐，不靠 vertical-align 补半档')
  assert.match(chip, /vertical-align:\s*baseline/, 'chip 在正文行内流里仍按基线对齐')
  const strut = ruleBody(blocksCss, '\n.tag-chip::before {')
  assert.match(strut, /content:\s*['"]\\200B['"]/, '零宽文字把 inline-flex 基线固定在文字上，有/无三角同基线')
  assert.match(strut, /width:\s*0/, '基线锚不占宽')
  const caretAndIco = ruleBody(blocksCss, '.tag-chip-caret,\n.tag-chip-ico')
  assert.doesNotMatch(caretAndIco, /vertical-align:\s*middle/, 'middle 会让图标盒中心比文字中心低半档')
})

test('块标折叠态：默认圆点+底盘无阴影，隐藏自定义/继承/默认图标并直取本行；镜像保留外层虚线圈', () => {
  assert.match(ruleBody(blocksCss, '\n.marker .marker-ico {'), /z-index:\s*var\(--ui-z-rail\)/, '图标层级高于底盘 --ui-z-plate')
  assert.doesNotMatch(blocksCss, /box-shadow:\s*var\(--ui-marker-fold-shadow\)/, '折叠底盘不施阴影')
  assert.doesNotMatch(tokensCss, /--ui-marker-fold-shadow:/, '阴影 token 已退役')
  const collapsedStates = String.raw`:is\(\s*\.blk\[data-collapsed='1'\],\s*\.blk\[data-body-collapsed='1'\]:not\(\[data-has-children='1'\]\)\s*\) > \.left > \.marker`
  const dotRule = new RegExp(`${collapsedStates}:not\\(:hover\\)::before\\s*\\{[^}]*display:\\s*block;[^}]*opacity:\\s*var\\(--marker-dot-rest, var\\(--ui-quiet\\)\\);`)
  assert.match(blocksCss, dotRule, '折叠态统一回默认圆点（任何身份都在这一态退场，悬停让位抓手）')
  assert.match(ruleBody(blocksCss, '\n.marker::before {'), /flex:\s*0 0 auto;/, '圆点不随槽内身份文字挤压，折叠态块标大小一致')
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

test('文字块标退到旁注档，折叠/镜像与其他块标同一形态：正圆底盘＋正圆虚线圈', () => {
  const mark = ruleBody(blocksCss, '\n.marker.marker-text .marker-mark {')
  assert.match(mark, /font-size:\s*var\(--ui-fs-2xs\)/, 'H/¶/序号块标用旁注档 11px，装得进 18px 底盘')
  assert.match(mark, /color:\s*var\(--identity-c, var\(--ui-text-secondary\)\)/, '身份色仍是涂料（不是形状）')
  const hMark = ruleBody(blocksCss, '\n.blk[data-style=\'h\'] .marker.marker-text .marker-mark {')
  assert.match(hMark, /font-weight:\s*500/, '标题块标只轻一档字重，不撑成徽章')
  // 所有块标一个形态：文字块标不关正圆底盘/外圈，也不再画贴字伪元素
  assert.doesNotMatch(blocksCss, /\.marker\.marker-text::after\s*\{[^}]*display:\s*none/, '文字块标不再关闭正圆底盘')
  assert.doesNotMatch(blocksCss, /\.marker\.marker-text \.marker-mark::(?:before|after)/, '不再有贴字淡底/虚线框伪元素')
  assert.doesNotMatch(blocksCss, /:not\(:has\(> \.marker\.marker-text\)\)::after/, '镜像正圆外圈不排除文字块标：所有块标同一形态')
  // 折叠底盘（`.marker::after`）对文字块标照常生效：选择器只按状态，不挑身份
  assert.match(blocksCss, /\.blk\[data-collapsed='1'\] > \.left > \.marker::after/, '折叠底盘按状态命中，文字块标也在内')
  assert.match(blocksCss, /\.marker::after\s*\{[^}]*background:\s*var\(--ui-marker-halo\)/, '底盘是淡灰实心圆')
  // 悬停：字让位抓手
  assert.match(blocksCss, /\.marker\.marker-text:hover \.marker-mark\s*\{[^}]*opacity:\s*0/, '悬停隐字让位抓手')
})

test('折叠态中心：普通块/标题/图片统一圆点；标题隐 H2，镜像固定画无圈 M 标记', () => {
  // 标题/段落/序号折叠时身份文字退出布局（display:none），不会占宽把圆点挤窄
  const collapsedStates = String.raw`:is\(\s*\.blk\[data-collapsed='1'\],\s*\.blk\[data-body-collapsed='1'\]:not\(\[data-has-children='1'\]\)\s*\) > \.left > \.marker`
  assert.match(blocksCss, new RegExp(`${collapsedStates} > \\.marker-mark\\s*\\{[^}]*display:\\s*none;`), '折叠的文字块标隐去 H2/¶/序号')
  assert.match(blocksCss, new RegExp(`${collapsedStates}:not\\(:hover\\)::before\\s*\\{[^}]*display:\\s*block;`), '折叠的文字块标恢复默认圆点')
  // 镜像根行折叠中心＝固定的 M（Mirror），与源块的脸无关；渲染层画元素、CSS 控显隐
  assert.match(markerTs, /o\.mirrorMark === true/, '所有镜像根行（自动/显式/页镜像）折叠时画 M')
  assert.match(markerTs, /renderIcon\(mirrorMark, 'lucide:letter-m'/, 'M 用不带圆圈的 letter-m（circle-letter-m 会自己再画一圈）')
  assert.doesNotMatch(markerTs, /renderIcon\(mirrorMark, 'lucide:circle-letter-m'/, 'M 图标不再自带圆环')
  assert.match(markerTs, /'letter-m', 'sm'\)/, 'M 走 sm 档，装进与普通块标同一个 18px 底盘/外圈')
  assert.match(renderOps, /mirrorMark:\s*this\.ed\.mirrorBody && r\.depth === 0/, '所有镜像岛根行都传 mirrorMark，不只自动镜像')
  assert.match(blockDom, /opts\.mirrorMark === true \|\| opts\.autoMirrorAliasRoot === true \? \{ mirrorMark: true \}/, '页镜像根行也进入同一 mark 通道')
  // 关键顺序：M 必须画在 markerText 的提前 return 之前——否则镜像标题块（有 H2）根本走不到 M 渲染，
  // 折叠时 H2 隐去、M 又没元素，只剩空圈（2026-12-22 真机 bug 现场）
  const mAt = markerTs.indexOf('mirrorMark.className')
  const textReturnAt = markerTs.indexOf('if (o.markerText !== undefined)')
  assert.ok(mAt >= 0 && textReturnAt >= 0 && mAt < textReturnAt, 'M 元素在 markerText 提前 return 之前创建，镜像标题块也有 M')
  assert.equal((markerTs.match(/mirrorMark\.className/g) ?? []).length, 1, 'M 元素只渲染一次，无重复')
  assert.match(blocksCss, /\.marker-mirror-mark\s*\{[^}]*opacity:\s*0[^}]*visibility:\s*hidden/, 'M 默认隐藏，展开态由脸/点/H2 说话')
  assert.match(blocksCss, /\.marker:not\(:hover\) > \.marker-mirror-mark\s*\{[^}]*opacity:\s*var\(--ui-soft\)[^}]*visibility:\s*visible/, '折叠且未悬停时显出 M（悬停让位抓手）')
  assert.match(blocksCss, /\.marker:has\(> \.marker-mirror-mark\):not\(:hover\)::before\s*\{[^}]*opacity:\s*0/, '折叠的镜像根行默认圆点让位给 M')
})
