/**
 * **编辑岛惰性面不抢外层正文焦点**：属性管理档等 `[data-edit-island]` 子树里，
 * 非控件区域（标签图标/空白、段头垫片）被点下时，不能让浏览器把焦点交给外层
 * contenteditable 容器——否则编辑器按模型旧选区把光标投回正文，隐藏的大标题
 * 重复正文行（`data-caret`）会回弹出现又消失，行高变化就是布局抖动。
 *
 * 同时钉住：岛内可聚焦/可拖控件（输入框、按钮、嵌套编辑宿主、可拖件）仍放行默认；
 * 判断必须限定在 island.contains(control) 内（外层 `#editor` 的 contenteditable
 * 不能把整个岛都误判成"控件"），并且用 mousedown 立即压默认而不是延时补。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/view/editor/editor-events.ts', import.meta.url), 'utf8')

test('编辑岛惰性面点击压 mousedown 默认，不延时补也不误伤岛内控件与可选内容', () => {
  assert.match(src, /const ISLAND_CONTROL_SELECTOR =[\s\S]{0,300}input, textarea, select, button, a\[href\], summary, \[contenteditable\]:not\(\[contenteditable="false"\]\)/, '控件白名单：表单控件、链接、嵌套编辑宿主与可拖件')
  assert.match(
    src,
    /const island = target\.closest\(`\[\$\{EDIT_ISLAND_ATTR\}\]`\)\s*\n\s*if \(!island \|\| island === c\.closest\(`\[\$\{EDIT_ISLAND_ATTR\}\]`\)\) return/,
    '只处理落在别人的编辑岛内的 mousedown',
  )
  assert.match(
    src,
    /const control = target\.closest\(ISLAND_CONTROL_SELECTOR\)\s*\n\s*if \(control && island\.contains\(control\)\) return\s*\n\s*if \(!islandChromeAt\(target, island\)\) return\s*\n\s*e\.preventDefault\(\)/,
    '控件只在岛内含才算（外层 #editor 的 contenteditable 不算）；可划选内容不压默认，只有 chrome 才压',
  )
  assert.match(
    src,
    /const style = getComputedStyle\(el\)\s*\n\s*const select = \(style\.getPropertyValue\('user-select'\) \|\| style\.getPropertyValue\('-webkit-user-select'\)\)\.trim\(\)\s*\n\s*if \(select === 'none'\) return true\s*\n\s*if \(select === 'text' \|\| select === 'all' \|\| select === 'contain'\) return false/,
    'chrome 判据走已声明的 user-select（none 才压，text 立即放行）',
  )
  assert.doesNotMatch(
    src.slice(src.indexOf('ISLAND_CONTROL_SELECTOR'), src.indexOf('/* ── 选区')),
    /setTimeout|queueMicrotask/,
    '不能靠延时补来掩盖焦点被抢',
  )
})

test('属性管理档与属性行标成不可选 chrome，输入框/文本域保留可选', () => {
  const css = readFileSync(new URL('../src/styles/blocks.css', import.meta.url), 'utf8')
  assert.match(css, /\.blk-props-manage,\s*\n\.blk-props-line \{\s*\n\s*user-select: none;/, '属性 chrome 必须声明 user-select:none，否则惰性面压默认会误伤可选内容')
  assert.match(css, /\.blk-props-manage input,\s*\n\.blk-props-manage textarea \{\s*\n\s*user-select: text;/, '输入框/文本域要保留文本选择')
})
