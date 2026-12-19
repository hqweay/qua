import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('提问卡片观感契约：对齐思源轻量卡片，弱化边框/选项盒/实底主按钮，回答后收起底栏', () => {
  const css = read('src/styles/assistant-questions.css')
  const ui = read('src/ui/overlay/assistant-questions.ts')
  assert.match(css, /\.batch-question-card\s*\{[^}]*border:\s*var\(--ui-sep\)\s+solid\s+var\(--ui-border\);[^}]*background:\s*var\(--ui-surface\);/, '卡片用中性细边框，不用强调色外框')
  assert.doesNotMatch(css, /\.batch-question-card\[data-status='pending'\]\s*\{[^}]*border-color:\s*var\(--ui-accent\)/, '等待态不再整卡强调描边')
  assert.match(css, /\.batch-question-option\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/, '选项行去掉重复盒框')
  assert.match(css, /\.batch-question-card\[data-status='pending'\]\s+\.batch-question-option:hover\s*\{[^}]*background:\s*var\(--ui-bg-hover\);/, '悬停用浅底行反馈（思源式）')
  assert.match(css, /\.batch-question-option\.is-selected\s*\{[^}]*background:\s*var\(--ui-accent-soft\);/, '选中态用软强调底')
  assert.match(css, /\.batch-question-submit\s*\{[^}]*background:\s*transparent;[^}]*color:\s*var\(--ui-accent\);/, '提交用轻量文本主按钮，不用实底色块')
  assert.match(css, /\.batch-question-foot\[hidden\]\s*\{[^}]*display:\s*none;/, '底栏可收起')
  assert.match(ui, /this\.footEl\.hidden = status === 'answered'/, '已回答后收起底部操作条，仅保留回答摘要')
  assert.doesNotMatch(css, /var\(--c-/, '只用 --ui-* token')
})
