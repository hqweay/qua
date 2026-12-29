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
  splitSelectors(m[1] ?? '').map((sel) => ({ sel, body: m[2] ?? '', opacity: /(?:^|;|\s)opacity:\s*([^;]+)/.exec(m[2] ?? '')?.[1]?.trim() })),
)
const opacityOf = (sel: string): string | undefined => rules.findLast((r) => r.sel === sel && r.opacity !== undefined)?.opacity
const valueOf = (sel: string, prop: string): string | undefined => {
  const rule = rules.find((r) => r.sel === sel && new RegExp(`(?:^|;|\\s)${prop}:\\s*[^;]+`).test(r.body))
  return rule ? new RegExp(`(?:^|;|\\s)${prop}:\\s*([^;]+)`).exec(rule.body)?.[1]?.trim() : undefined
}
const motionTransitionOf = (sel: string): string | undefined => rules.find((r) => r.sel === sel && /transition:[^;]*--ui-dur-tip/.test(r.body))?.body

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

test('抓手与底盘用内部 transform 轻弹，块标本体不变形', () => {
  assert.equal(valueOf('.marker .grip', 'transform'), 'scale(0.96)')
  assert.match(motionTransitionOf('.marker .grip') ?? '', /opacity var\(--ui-dur-tip\).*transform var\(--ui-dur-tip\)/)
  assert.equal(valueOf('.marker:hover .grip', 'transform'), 'scale(1.04)')
  assert.equal(valueOf('.marker:active .grip', 'transform'), 'scale(0.94)')
  assert.equal(valueOf('.marker::after', 'transform'), 'scale(0.96)')
  assert.match(motionTransitionOf('.marker::after') ?? '', /opacity var\(--ui-dur-tip\).*transform var\(--ui-dur-tip\)/)
  assert.equal(valueOf('.marker:hover::after', 'transform'), 'scale(1.04)')
  assert.equal(valueOf('.marker:active::after', 'transform'), 'scale(0.94)')
  assert.equal(valueOf('.marker', 'transform'), undefined)
  const noPreference = /@media \(prefers-reduced-motion: no-preference\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
  assert.match(noPreference, /\.marker \.grip,[\s\S]*?transform:\s*scale\(0\.96\)/)
  assert.match(noPreference, /\.marker:hover \.grip,[\s\S]*?transform:\s*scale\(1\.04\)/)
  assert.match(noPreference, /\.marker:active \.grip,[\s\S]*?transform:\s*scale\(0\.94\)/)
  const outsideNoPreference = css.replace(/@media \(prefers-reduced-motion: no-preference\)\s*\{[\s\S]*?\n\}/, '')
  assert.doesNotMatch(outsideNoPreference, /\.marker(?:\s+\.grip|::after|:hover[^,{]*|:active[^,{]*)\s*\{[^}]*transform:/s)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.marker \.grip,[\s\S]*?\.marker::after\s*\{\s*transition:\s*none;/)
})

test('窗口卡的根标题按卡宽换档，不看视口宽', () => {
  assert.match(read('../src/styles/slots.css'), /\.dock-window-editor\s*\{[^}]*container:\s*qua-window \/ inline-size/)
  assert.match(css, /@container qua-window \(max-width: 400px\)\s*\{\s*\.dock-window-editor \.blk\[data-subject-root='1'\]\[data-alias='1'\]\s*\{\s*--subject-title-fs: var\(--ui-fs-lg\)/)
})
