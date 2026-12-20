/**
 * 属性值控件（`.prop-input` 等）长在行下管理档／表格里，住在 `#editor` 内。
 * `#editor` 为隐藏原生假光标设了 `caret-color: transparent`，该属性会继承 ⇒
 * 表单控件必须显式复位，否则点进去能打字／中文输入法有选区，却看不见插入光标。
 *
 * 浏览器继承行为无法在 node 里直接复现，这里钉住阻止它的那条样式不变量。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../src/styles/blocks.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

test('#editor 内的输入控件必须复位 caret-color，否则属性编辑看不见插入光标', () => {
  const root = css.match(/(^|\n)#editor\s*\{([^{}]*)\}/)
  assert.ok(root, 'blocks.css 里应有 #editor 的基础规则')
  assert.match(root[2] ?? '', /caret-color:\s*transparent\b/, '#editor 非正文位置仍应藏掉原生假光标')

  const reset = [...css.matchAll(/(^|\n)([^{}]*#editor[^{}]*)\{([^{}]*)\}/g)].find(
    (m) => /caret-color:\s*auto\b/.test(m[3] ?? '') && /input/.test(m[2] ?? '') && /textarea/.test(m[2] ?? ''),
  )
  assert.ok(
    reset && /\[contenteditable='true'\]/.test(reset[2] ?? ''),
    '#editor 内的 input／textarea／嵌套编辑宿主必须显式把 caret-color 复位为 auto',
  )
})
