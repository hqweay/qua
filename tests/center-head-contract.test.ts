/**
 * 第二行编辑器抬头的显示范围契约：只有编辑区（块页签大纲面）显示；
 * 设置／助手／搜索／阅读／播放等非编辑面整行 hidden，也不在中心表面预留头顶距。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('非编辑面的中心表面不再为编辑器抬头预留 32px 顶距', () => {
  const center = read('src/styles/center.css')
  const reader = read('src/styles/reader.css')
  const overlays = read('src/styles/overlays.css')
  assert.match(center, /\.center-surface\s*\{[^}]*padding:\s*0\s+var\(--ui-doc-pad\)\s+var\(--ui-gap-7\);/, '通用中心表面从顶栏下直接开始')
  assert.match(center, /#center-surface\[data-face='search'\]\s*\{[^}]*padding:\s*0;/, '搜索面不预留抬头高度')
  assert.match(center, /#center-surface\[data-face='settings'\]\s*\{[^}]*padding:\s*0;/, '设置面不预留抬头高度')
  assert.match(reader, /#center-surface\[data-face='reader'\]\s*\{[^}]*padding:\s*0;/, '阅读面不预留抬头高度')
  assert.match(overlays, /#center-surface\[data-face='assistant'\]\s*\{[^}]*padding:\s*0;/, '中心助手面不预留抬头高度')
  assert.doesNotMatch(
    center + reader + overlays,
    /padding:\s*var\(--ui-topbar-btn\)\s+0\s+0|padding:\s*var\(--ui-topbar-btn\)\s+var\(--ui-doc-pad\)/,
    '非编辑面不再保留只为编辑器覆盖层让位的顶距',
  )
})

test('编辑器抬头的整行显隐由 Chrome 自持元素与同一判据驱动', () => {
  const chrome = read('src/ui/chrome/chrome.ts')
  const main = read('src/main.ts')
  assert.match(chrome, /const centerHeadEl = must\('center-head'\)/, 'Chrome 构造时自持 #center-head')
  assert.match(chrome, /centerHeadEl:\s*HTMLElement/, 'Chrome 接口暴露中心抬头元素')
  assert.match(main, /chrome\.centerHeadEl\.hidden = !visible/, '装配层按编辑区判据整行隐藏/显示')
  assert.match(main, /chrome\.centerFilterEl/, '助手入口挂载改用 Chrome 自持的过滤按钮')
  assert.match(main, /nonEditorShown: \(\) => \(splitView\?\.focusedEditor\(\) \?\? null\) === null && !editorFaceActive\(listTabs\(\)\)/, '当前屏漏斗只在编辑区可用')
  const pages = read('src/app/wiring/pages.ts')
  assert.match(pages, /face: place\.kind === 'block' \? \(folderOf\(tab\) !== null \? 'folder' : \(tab\.view\?\.face \?\? 'outline'\)\) : null/, '页签快照带上块落点当前面供判据消费')
})
