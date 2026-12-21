/**
 * 块标签键盘导航：方向键逐枚选中、越界回正文、删除后下一枚；
 * 以及样式契约（强调环 / 正文 caret 隐藏 / 入场只动 transform、opacity、取时长 token、reduced-motion 降级）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { tagNavAfterRemove, tagNavStep, tagNavValidIndex } from '../src/view/editor/tag-nav-core.ts'

test('tagNavStep：逐枚前进/后退，越界标 exit（回正文）', () => {
  assert.deepEqual(tagNavStep(0, 2, 1), { kind: 'select', index: 1 })
  assert.deepEqual(tagNavStep(1, 2, 1), { kind: 'exit' })
  assert.deepEqual(tagNavStep(1, 2, -1), { kind: 'select', index: 0 })
  assert.deepEqual(tagNavStep(0, 2, -1), { kind: 'exit' })
  assert.deepEqual(tagNavStep(0, 1, 1), { kind: 'exit' })
  assert.deepEqual(tagNavStep(0, 1, -1), { kind: 'exit' })
  assert.deepEqual(tagNavStep(0, 0, 1), { kind: 'exit' }, '没有标签不进入也不挪')
  assert.deepEqual(tagNavStep(99, 3, -1), { kind: 'select', index: 1 }, '坏下标先夹回合法范围')
})

test('tagNavAfterRemove：摘中间选接替者、摘末位选前一格、摘空 exit', () => {
  assert.deepEqual(tagNavAfterRemove(0, 1), { kind: 'select', index: 0 }, '摘第一枚后下一枚补位')
  assert.deepEqual(tagNavAfterRemove(1, 1), { kind: 'select', index: 0 }, '摘最后一枚回前一格')
  assert.deepEqual(tagNavAfterRemove(2, 1), { kind: 'select', index: 0 }, '越界夹回')
  assert.deepEqual(tagNavAfterRemove(0, 0), { kind: 'exit' }, '全部摘完回正文')
  assert.equal(tagNavValidIndex(0, 2), 0)
  assert.equal(tagNavValidIndex(2, 2), null)
})

const css = readFileSync(new URL('../src/styles/blocks.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

function blockOf(selector: string): string {
  const i = css.indexOf(selector)
  assert.ok(i >= 0, `应存在规则 ${selector}`)
  const start = css.indexOf('{', i)
  const end = css.indexOf('}', start)
  return css.slice(start + 1, end)
}

test('块标签选中样式：强调环 + data-tag-nav 行隐藏正文 caret', () => {
  const selected = blockOf(".tag-chip[data-tag-selected='1']::after")
  assert.match(selected, /border:\s*2px solid var\(--ui-accent\)/)
  assert.match(selected, /animation:\s*tag-selected-in var\(--ui-dur-1\) var\(--ui-ease-out\)/)
  const caret = blockOf(".blk[data-tag-nav='1'] .tx")
  assert.match(caret, /caret-color:\s*transparent/)
})

test('标签入场/选中动效：≤300ms token、只动 transform/opacity、reduced-motion 只留淡入', () => {
  const enter = blockOf(".tag-chip[data-tag-enter='1']")
  assert.match(enter, /animation:\s*tag-chip-in var\(--ui-dur-2\) var\(--ui-ease-out\)/)
  const keyframes = css.slice(css.indexOf('@keyframes tag-chip-in'), css.indexOf('@keyframes tag-chip-in') + 260)
  assert.ok(!/transition|width|height|padding|margin|top:|left:/.test(keyframes), '入场只动 transform/opacity')
  assert.match(keyframes, /transform:/)
  assert.match(keyframes, /opacity:/)
  // 直接在全文里找 reduced-motion 段里的降级规则（不含位移/缩放，只有淡入）
  const rm = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)', css.indexOf(".tag-chip[data-tag-enter='1']")))
  assert.match(rm, /\.tag-chip\[data-tag-selected='1'\]::after,\s*\n\s*\.tag-chip\[data-tag-enter='1'\]/)
  assert.match(rm, /animation:\s*tag-chip-fade var\(--ui-dur-1\) linear both/)
  assert.ok(!/scale|translate/.test(rm.slice(0, 260)), 'reduced-motion 去掉位移与缩放')
})
