/**
 * 块标悬停＝抓手：点、脸、文字、色环全部让位。
 * 静息强度只经 `--marker-dot-rest` 表达；状态规则直接给点写非零 opacity，
 * 就会与 `.marker:hover::before` 同特异性竞争，靠书写顺序决定谁赢。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const css = read('../src/styles/blocks.css')

/** 逗号切选择器，但不切 `:is(a, b)` 里面的 */
function splitSelectors(raw: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of raw) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  return [...out, cur].map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s !== '')
}

const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) =>
  splitSelectors(m[1] ?? '').map((sel) => ({ sel, opacity: /(?:^|;|\s)opacity:\s*([^;]+)/.exec(m[2] ?? '')?.[1]?.trim() })),
)
const opacityOf = (sel: string): string | undefined => rules.findLast((r) => r.sel === sel && r.opacity !== undefined)?.opacity

test('悬停时点、脸、文字与色环都归零，抓手显形', () => {
  assert.equal(opacityOf('.marker:hover::before'), '0')
  assert.equal(opacityOf('.marker:hover .marker-ring'), '0')
  assert.equal(opacityOf('.marker.marker-face:hover .marker-ico'), '0')
  assert.equal(opacityOf('.marker.marker-text:hover .marker-mark'), '0')
  assert.equal(opacityOf('.marker:hover .grip'), 'var(--ui-soft)')
})

test('状态规则不直接给圆点写非零 opacity（会盖掉悬停让位）', () => {
  const dots = rules.filter((r) => /\.marker[^\s>]*::before$/.test(r.sel) && r.opacity !== undefined && r.opacity !== '0')
  assert.ok(dots.length > 0, '扫描到了圆点规则')
  assert.deepEqual(
    dots.filter((r) => !r.opacity!.startsWith('var(--marker-dot-rest')).map((r) => `${r.sel} { opacity: ${r.opacity} }`),
    [],
    '改静息强度请写 --marker-dot-rest，不要写 opacity',
  )
})

test('窗口卡的根标题按卡宽换档，不看视口宽', () => {
  assert.match(read('../src/styles/slots.css'), /\.dock-window-editor\s*\{[^}]*container:\s*qua-window \/ inline-size/)
  assert.match(css, /@container qua-window \(max-width: 400px\)\s*\{\s*\.dock-window-editor \.blk\[data-subject-root='1'\]\[data-alias='1'\]\s*\{\s*--subject-title-fs: var\(--ui-fs-lg\)/)
})
