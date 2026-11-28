/**
 * 共享高亮表的判据：**一份表喂两边**。
 *
 * 编辑器（CM6 `syntaxHighlighting`）与读态（Lezer `highlightTree` 画 span）用的是
 * 同一个 `HighlightStyle`——这里钉三件事：native 与 legacy 语言都真的产出带 tag 的
 * Lezer 树（读态有 parser 可用）、没有 parser 的语言如实给 `null`（纯文本是同一投影
 * 的降级）、class 表与 CSS 逐项对账（两边漏一边就是「有色卡没颜色」或死 CSS）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loadCodeParser } from '../src/view/editor/code-island.ts'
import { CODE_HIGHLIGHT_MAX_CHARS, CODE_TOKEN_CLASSES, codeSpans, shouldHighlight } from '../src/view/editor/code-highlight.ts'

test('native 语言：parser 可用，关键字/字符串按稳定 class 出 span', async () => {
  const js = await loadCodeParser('javascript')
  assert.ok(js, 'javascript 的读态 parser 要拿得到')
  const spans = codeSpans('const a = "x"', js)
  assert.ok(
    spans.some((s) => s.cls === 'tok-kw' && s.from === 0 && s.to === 5),
    `关键字「const」应是 tok-kw：${JSON.stringify(spans)}`,
  )
  assert.ok(spans.some((s) => s.cls === 'tok-str'), '字符串应是 tok-str')
})

test('legacy 语言（StreamLanguage）同样产出带 tag 的树，读态不缺席', async () => {
  const sh = await loadCodeParser('bash')
  assert.ok(sh, 'bash 的读态 parser 要拿得到')
  const spans = codeSpans('if x == "s" # 注释', sh)
  assert.ok(spans.some((s) => s.cls === 'tok-kw'), `关键字 if：${JSON.stringify(spans)}`)
  assert.ok(spans.some((s) => s.cls === 'tok-str'))
  assert.ok(spans.some((s) => s.cls === 'tok-com'), '注释也要上色（中文注释不算裸文案）')
})

test('没有 parser 的语言如实给 null：纯文本是同一投影的降级', async () => {
  assert.equal(await loadCodeParser('plain'), null)
})

test('超长源不进同步解析（上限含端内、超出降级纯文本）', () => {
  assert.equal(shouldHighlight(''), false)
  assert.equal(shouldHighlight('x'.repeat(CODE_HIGHLIGHT_MAX_CHARS)), true)
  assert.equal(shouldHighlight('x'.repeat(CODE_HIGHLIGHT_MAX_CHARS + 1)), false)
})

test('class 表与 CSS 逐项对账：漏一边就是死 CSS 或没有颜色的色卡', () => {
  const css = readFileSync(new URL('../src/styles/blocks.css', import.meta.url), 'utf8')
  for (const cls of CODE_TOKEN_CLASSES) {
    assert.ok(new RegExp(`\\.${cls}\\s*\\{`).test(css), `.${cls} 在 blocks.css 里要有颜色规则`)
  }
  const inCss = [...css.matchAll(/\.((?:tok-[\w-]+))\s*\{/g)].map((m) => m[1])
  assert.deepEqual(
    inCss,
    [...CODE_TOKEN_CLASSES],
    'blocks.css 里的 tok-* 与共享表必须一一对应（不许多也不许少）',
  )
})
