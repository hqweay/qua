/**
 * 空行块标的显隐判据：空内容（含只有空白／零宽字符）的普通行默认藏圆点，
 * 光标、悬停、选区、折叠与尾块由既有状态在 CSS 显露；身份/标题/引用/身体块不藏。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  CODE_TYPE,
  DIVIDER_TYPE,
  isBlankContent,
  isQuietMarkerRow,
  mkBlock,
} from '../src/core/index.ts'

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('isBlankContent：空内容与仅空白/零宽字符算视觉空；原子与可见字都算有内容', () => {
  assert.equal(isBlankContent([]), true)
  assert.equal(isBlankContent([{ t: 'text', v: ' \t\n\u3000' }]), true)
  assert.equal(isBlankContent([{ t: 'text', v: '\u200B\u200C\u200D\u2060\uFEFF' }]), true)
  assert.equal(isBlankContent([{ t: 'text', v: ' \u200B ' }]), true)
  assert.equal(isBlankContent([{ t: 'text', v: '字' }]), false)
  assert.equal(isBlankContent([{ t: 'text', v: ' \u200B字' }]), false)
  assert.equal(isBlankContent([{ id: 'a1', t: 'ref', to: 'b2' }]), false)
})

test('isQuietMarkerRow：只藏普通可写空行的默认圆点', () => {
  assert.equal(isQuietMarkerRow(mkBlock('')), true)
  assert.equal(isQuietMarkerRow(mkBlock('   ')), true)
  assert.equal(isQuietMarkerRow(mkBlock('\u200B')), true)
  assert.equal(isQuietMarkerRow(mkBlock('有内容')), false)

  // 有子块的容器在静止态也算空行；折叠环由 CSS 的 [data-collapsed] 显露
  const container = mkBlock('')
  container.children.push(mkBlock('子块'))
  assert.equal(isQuietMarkerRow(container), true)

  // 标题/编号/段落有行样式图例，块标不是默认圆点
  assert.equal(isQuietMarkerRow(mkBlock(''), { markerText: 'H2' }), false)
  assert.equal(isQuietMarkerRow(mkBlock(''), { markerText: '1.' }), false)
  assert.equal(isQuietMarkerRow(mkBlock(''), { markerText: '¶' }), false)

  // 有脸的身份图标（页/标签/引用/身体/分隔线等）不藏
  assert.equal(isQuietMarkerRow(mkBlock(''), { hasFace: true }), false)
  const page = mkBlock('', { props: { _lists: ['page'], _aliases: ['页'] } })
  assert.equal(isQuietMarkerRow(page), false)
  const journal = mkBlock('', { props: { _date: '2026-12-17' } })
  assert.equal(isQuietMarkerRow(journal), false)
  assert.equal(isQuietMarkerRow(mkBlock('', { props: { _type: DIVIDER_TYPE } })), false)
  assert.equal(isQuietMarkerRow(mkBlock('', { props: { _type: CODE_TYPE } })), false)
})

test('CSS：空行块标 opacity 0，且既有光标/悬停/选区/折叠/尾块状态会把它叫回来', () => {
  const css = read('../src/styles/blocks.css')
  assert.match(
    css,
    /\.blk\[data-marker-quiet='1'\]\s*>\s*\.left\s*>\s*\.marker\s*\{\s*opacity:\s*0;\s*\}/,
    '空行块标静息态应隐藏且保留槽位',
  )
  const restore = css.match(
    /\.blk\[data-marker-quiet='1'\]:is\(([\s\S]*?)\)\s*>\s*\.left\s*>\s*\.marker\s*\{\s*opacity:\s*1;\s*\}/,
  )?.[1]
  assert(restore, '应有一条按既有状态恢复块标可见性的规则')
  for (const state of [
    ':hover',
    ':focus-within',
    "[data-caret='1']",
    "[data-blocksel='1']",
    "[data-textsel-block='1']",
    "[data-collapsed='1']",
    "[data-tail-row='1']",
  ]) {
    assert(restore.includes(state), `显露态缺少 ${state}`)
  }
})
