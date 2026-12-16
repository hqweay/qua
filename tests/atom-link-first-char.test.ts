/**
 * 行首外链首字成色的回归判据：光标锚的零宽空格若与紧邻原子合塑，首字会继承锚的字色。
 *
 * 浏览器行为无法在 node 里直接复现（真机几何断言在 checks/smoke.mjs 的 T147），
 * 这里钉住阻断它的那条样式不变量，防止一次样式整理把 `unicode-bidi: isolate` 收掉。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('行首光标锚必须隔离塑形：.tx-caret-anchor 带 unicode-bidi:isolate，否则紧邻外链首字继承正文色', () => {
  const css = readFileSync(new URL('../src/styles/blocks.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/(^|\n)\.tx-caret-anchor\s*\{([^{}]*)\}/g)]
  assert.ok(rules.length > 0, 'blocks.css 里应有 .tx-caret-anchor 的基础规则')
  assert.ok(
    rules.some((m) => /unicode-bidi:\s*isolate\b/.test(m[2] ?? '')),
    '光标锚必须 unicode-bidi: isolate：否则 Chromium 会把锚里的零宽空格和后面原子的首字合塑，首字染成锚的字色',
  )
})
